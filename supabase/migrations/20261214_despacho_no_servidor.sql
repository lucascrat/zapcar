-- Despacho de corridas no servidor
--
-- Antes, o rodízio de motoristas (oferecer ao mais próximo, passar para o
-- próximo quando ele recusa ou não responde em 30 s, recomeçar o ciclo) rodava
-- em JavaScript em TODO celular com o app aberto, inclusive de clientes, para
-- corridas dos outros. Se ninguém estivesse com o app aberto, a corrida parava;
-- com vários abertos, vários celulares disputavam a mesma corrida.
--
-- Agora:
--   * chegoja.dispatch_ride(id)        oferece a corrida ao próximo motorista
--   * chegoja.reject_ride_offer(id, m) motorista recusou -> próximo na hora
--   * chegoja.dispatch_pending_rides() roda a cada 5 s (pg_cron) para todas
--   * corridas sem motorista há mais de 30 min são encerradas (status
--     'cancelled'); havia corridas de meses atrás ainda "procurando".
--
-- A notificação push sai do próprio banco (pg_net) chamando a Edge Function
-- send-notification. URL e chave pública (anon) ficam no Vault:
--   chegoja_supabase_url, chegoja_anon_key  (criados fora deste arquivo).

create extension if not exists pg_net with schema extensions;

-- Raio e idade máxima da localização: mesmos valores do app.
create or replace function chegoja.dispatch_ride(p_ride_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = chegoja, public, extensions
as $$
declare
    r            chegoja.rides%rowtype;
    v_attempts   jsonb;
    v_ignored    uuid[];
    v_tried      uuid[];
    v_timeout    int;
    v_driver_id  uuid;
    v_driver_km  double precision;
    v_url        text;
    v_key        text;
    c_radius_km  constant double precision := 15;
    c_max_age    constant interval := interval '5 minutes';
    c_expire     constant interval := interval '30 minutes';
begin
    -- Trava a corrida; se outro processo já está nela, deixa para ele.
    select * into r from chegoja.rides where id = p_ride_id for update skip locked;
    if not found then
        return jsonb_build_object('ok', false, 'reason', 'locked_or_missing');
    end if;

    if r.status <> 'searching' then
        return jsonb_build_object('ok', false, 'reason', 'not_searching');
    end if;

    -- Corridas direcionadas ou em modo "todos veem" não entram no rodízio.
    if r.driver_id is not null or coalesce(r.is_broadcast, false) then
        return jsonb_build_object('ok', false, 'reason', 'not_sequential');
    end if;

    -- Ninguém aceitou em 30 min: encerra (o cliente já desistiu há muito).
    if r.created_at < now() - c_expire then
        update chegoja.rides
           set status = 'cancelled', current_notified_driver_id = null, notification_sent_at = null
         where id = r.id;
        return jsonb_build_object('ok', false, 'reason', 'expired');
    end if;

    v_attempts := coalesce(r.notification_attempts, '[]'::jsonb);
    v_ignored  := coalesce(r.ignored_drivers, '{}'::uuid[]);
    v_timeout  := coalesce(r.notification_timeout_seconds, 30);

    -- Motorista da vez ainda dentro do prazo: espera.
    if r.current_notified_driver_id is not null and r.notification_sent_at is not null then
        if now() - r.notification_sent_at < make_interval(secs => v_timeout) then
            return jsonb_build_object('ok', false, 'reason', 'waiting', 'driver_id', r.current_notified_driver_id);
        end if;
        -- Não respondeu: registra e passa para o próximo.
        v_attempts := v_attempts || jsonb_build_array(jsonb_build_object(
            'driver_id', r.current_notified_driver_id,
            'notified_at', r.notification_sent_at,
            'response', 'timeout',
            'responded_at', now()));
        if not (r.current_notified_driver_id = any(v_ignored)) then
            v_ignored := v_ignored || r.current_notified_driver_id;
        end if;
    end if;

    select coalesce(array_agg((a->>'driver_id')::uuid), '{}'::uuid[])
      into v_tried
      from jsonb_array_elements(v_attempts) a
     where a ? 'driver_id';

    -- Motorista disponível, aprovado, com GPS recente, do tipo pedido, que
    -- ainda não foi chamado neste ciclo - o mais perto primeiro.
    select p.id, d.km
      into v_driver_id, v_driver_km
      from chegoja.profiles p
      cross join lateral (
          select 6371 * acos(least(1.0, greatest(-1.0,
                 cos(radians(r.origin_lat)) * cos(radians(p.lat)) * cos(radians(p.lng) - radians(r.origin_lng)) +
                 sin(radians(r.origin_lat)) * sin(radians(p.lat))))) as km
      ) d
     where p.role = 'driver'
       and p.status = 'available'
       and p.is_approved = true
       and p.lat is not null and p.lng is not null
       and p.location_updated_at > now() - c_max_age
       and (r.vehicle_type is null or p.vehicle_type = r.vehicle_type)
       and not (p.id = any(v_tried))
       and d.km <= c_radius_km
     order by d.km
     limit 1;

    if v_driver_id is null then
        -- Já chamou todo mundo (ou ninguém online): recomeça o ciclo para
        -- tentar de novo, sem cancelar - quem cancela é o cliente. Só grava se
        -- houver algo a limpar, para não disparar atualização a cada 5 s.
        if jsonb_array_length(v_attempts) > 0 or r.current_notified_driver_id is not null then
            update chegoja.rides
               set notification_attempts = '[]'::jsonb,
                   ignored_drivers = '{}'::uuid[],
                   current_notified_driver_id = null,
                   notification_sent_at = null
             where id = r.id;
        end if;
        return jsonb_build_object('ok', false, 'reason', 'no_driver');
    end if;

    update chegoja.rides
       set notification_attempts = v_attempts,
           ignored_drivers = v_ignored,
           current_notified_driver_id = v_driver_id,
           notification_sent_at = now(),
           last_driver_offered_at = now()
     where id = r.id;

    -- Push para o motorista (o app também recebe pelo realtime; a push serve
    -- para quando o app está fechado). Falha aqui não desfaz o despacho.
    begin
        select decrypted_secret into v_url from vault.decrypted_secrets where name = 'chegoja_supabase_url';
        select decrypted_secret into v_key from vault.decrypted_secrets where name = 'chegoja_anon_key';
        if v_url is not null and v_key is not null
           and exists (select 1 from chegoja.push_tokens t where t.user_id = v_driver_id) then
            perform net.http_post(
                url := v_url || '/functions/v1/send-notification',
                headers := jsonb_build_object('Content-Type', 'application/json',
                                              'Authorization', 'Bearer ' || v_key,
                                              'apikey', v_key),
                body := jsonb_build_object(
                    'title', '🚗 Nova Corrida Disponível!',
                    'body', 'Origem: ' || left(coalesce(r.origin_address, 'ver no app'), 50) || '...',
                    'data', jsonb_build_object('type', 'new_ride', 'ride_id', r.id),
                    'targetType', 'user',
                    'targetUserId', v_driver_id,
                    'sound', 'ubb',
                    'location', jsonb_build_object('lat', r.origin_lat, 'lng', r.origin_lng)
                )
            );
        end if;
    exception when others then
        raise warning 'dispatch_ride: push falhou para %: %', v_driver_id, sqlerrm;
    end;

    return jsonb_build_object('ok', true, 'driver_id', v_driver_id, 'distance_km', round(v_driver_km::numeric, 2));
end;
$$;

-- Motorista recusou a oferta: registra e chama o próximo na hora.
create or replace function chegoja.reject_ride_offer(p_ride_id uuid, p_driver_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = chegoja, public
as $$
declare
    r chegoja.rides%rowtype;
begin
    select * into r from chegoja.rides where id = p_ride_id for update;
    if not found then
        return jsonb_build_object('ok', false, 'reason', 'missing');
    end if;
    if r.status <> 'searching' then
        return jsonb_build_object('ok', false, 'reason', 'not_searching');
    end if;

    update chegoja.rides
       set notification_attempts = coalesce(notification_attempts, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
               'driver_id', p_driver_id,
               'notified_at', coalesce(notification_sent_at, now()),
               'response', 'rejected',
               'responded_at', now())),
           ignored_drivers = case when p_driver_id = any(coalesce(ignored_drivers, '{}'::uuid[]))
                                  then ignored_drivers
                                  else coalesce(ignored_drivers, '{}'::uuid[]) || p_driver_id end,
           current_notified_driver_id = case when current_notified_driver_id = p_driver_id then null else current_notified_driver_id end,
           notification_sent_at = case when current_notified_driver_id = p_driver_id then null else notification_sent_at end
     where id = p_ride_id;

    return chegoja.dispatch_ride(p_ride_id);
end;
$$;

-- Passa por todas as corridas procurando motorista (pg_cron, a cada 5 s).
create or replace function chegoja.dispatch_pending_rides()
returns int
language plpgsql
security definer
set search_path = chegoja, public
as $$
declare
    v_id uuid;
    v_n  int := 0;
begin
    for v_id in
        select id from chegoja.rides
         where status = 'searching'
           and driver_id is null
           and not coalesce(is_broadcast, false)
         order by created_at
    loop
        begin
            perform chegoja.dispatch_ride(v_id);
            v_n := v_n + 1;
        exception when others then
            raise warning 'dispatch_pending_rides: corrida %: %', v_id, sqlerrm;
        end;
    end loop;
    return v_n;
end;
$$;

revoke all on function chegoja.dispatch_pending_rides() from public, anon, authenticated;
grant execute on function chegoja.dispatch_ride(uuid) to anon, authenticated;
grant execute on function chegoja.reject_ride_offer(uuid, uuid) to anon, authenticated;

-- Agenda (pg_cron 1.5+ aceita intervalo em segundos).
select cron.unschedule(jobid) from cron.job where jobname = 'dispatch_pending_rides';
select cron.schedule('dispatch_pending_rides', '5 seconds', $$select chegoja.dispatch_pending_rides();$$);
