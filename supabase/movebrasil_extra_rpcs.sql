-- =================================================================================
-- MoveBrasil - RPCs usadas pelo app que não estavam versionadas nas migrations
-- (rodar DEPOIS de movebrasil_base_schema.sql e supabase/migrations/*.sql)
-- =================================================================================

-- Aceite atômico de corrida: só um motorista consegue pegar a corrida.
create or replace function movebrasil.atomic_accept_ride(p_ride_id uuid, p_driver_id uuid)
returns jsonb language plpgsql security definer
set search_path = movebrasil, public
as $$
declare r movebrasil.rides%rowtype;
begin
  select * into r from movebrasil.rides where id = p_ride_id for update;
  if not found then
    return jsonb_build_object('success', false, 'message', 'Corrida não encontrada');
  end if;
  if r.status <> 'searching' or (r.driver_id is not null and r.driver_id <> p_driver_id) then
    return jsonb_build_object('success', false, 'message', 'Corrida já aceita por outro motorista');
  end if;
  update movebrasil.rides
     set driver_id = p_driver_id, status = 'accepted', current_notified_driver_id = null
   where id = p_ride_id;
  return jsonb_build_object('success', true, 'message', 'Corrida aceita');
end $$;

-- Cancela corridas duplicadas "searching" do mesmo cliente (mantém a mais recente)
-- e corridas "searching" paradas há mais de 30 min.
create or replace function movebrasil.cleanup_duplicate_rides()
returns jsonb language plpgsql security definer
set search_path = movebrasil, public
as $$
declare n_dup int; n_old int;
begin
  if not movebrasil.is_admin() then
    raise exception 'Acesso negado' using errcode = '42501';
  end if;
  with ranked as (
    select id, row_number() over (partition by client_id order by created_at desc) rn
      from movebrasil.rides where status = 'searching'
  )
  update movebrasil.rides set status = 'cancelled'
   where id in (select id from ranked where rn > 1);
  get diagnostics n_dup = row_count;
  update movebrasil.rides set status = 'cancelled'
   where status = 'searching' and created_at < now() - interval '30 minutes';
  get diagnostics n_old = row_count;
  return jsonb_build_object('message', format('Limpeza concluída: %s duplicadas e %s antigas canceladas.', n_dup, n_old));
end $$;

-- Cartela de bingo (fallback quando o INSERT direto falha)
create or replace function movebrasil.ensure_bingo_card(target_user_id uuid)
returns movebrasil.bingo_cards language plpgsql security definer
set search_path = movebrasil, public
as $$
declare c movebrasil.bingo_cards%rowtype; nums jsonb;
begin
  select * into c from movebrasil.bingo_cards where user_id = target_user_id;
  if found then return c; end if;
  select jsonb_agg(n order by n) into nums
    from (select n from generate_series(1, 75) n order by random() limit 25) s;
  insert into movebrasil.bingo_cards (user_id, numbers) values (target_user_id, nums)
  returning * into c;
  return c;
end $$;

-- Uso de cupom (atômico, respeita estoque)
create or replace function movebrasil.increment_coupon_usage(coupon_id uuid)
returns boolean language plpgsql security definer
set search_path = movebrasil, public
as $$
begin
  update movebrasil.coupons set used_quantity = used_quantity + 1
   where id = coupon_id and is_active and used_quantity < total_quantity;
  return found;
end $$;

-- Pagamento de corrida com moedas: debita moedas do cliente e credita o
-- valor do desconto no saldo do motorista.
create or replace function movebrasil.pay_ride_with_coins(
  p_ride_id uuid, p_client_id uuid, p_driver_id uuid,
  p_coins_amount numeric, p_discount_value numeric)
returns jsonb language plpgsql security definer
set search_path = movebrasil, public
as $$
begin
  if p_coins_amount is null or p_coins_amount <= 0 then
    return jsonb_build_object('success', false, 'message', 'Quantidade inválida');
  end if;
  update movebrasil.profiles set wallet_coins = coalesce(wallet_coins,0) - p_coins_amount
   where id = p_client_id and coalesce(wallet_coins,0) >= p_coins_amount;
  if not found then
    return jsonb_build_object('success', false, 'message', 'Saldo de moedas insuficiente');
  end if;
  insert into movebrasil.wallet_transactions (user_id, type, amount_coins, description)
  values (p_client_id, 'purchase', -p_coins_amount, 'Pagamento de corrida com moedas');

  if p_driver_id is not null and coalesce(p_discount_value,0) > 0 then
    update movebrasil.profiles set financial_balance = coalesce(financial_balance,0) + p_discount_value
     where id = p_driver_id;
    insert into movebrasil.wallet_transactions (user_id, type, amount_money, description)
    values (p_driver_id, 'earning', p_discount_value, 'Corrida paga com moedas do cliente');
  end if;

  update movebrasil.rides set coins_used = p_coins_amount, discount_amount = coalesce(p_discount_value,0)
   where id = p_ride_id;
  return jsonb_build_object('success', true);
end $$;

-- Histórico de endereços (autocomplete)
create or replace function movebrasil.register_address_usage(p_address text, p_lat double precision, p_lng double precision)
returns void language plpgsql security definer
set search_path = movebrasil, public
as $$
begin
  if p_address is null or length(trim(p_address)) = 0 then return; end if;
  insert into movebrasil.address_history (address, lat, lng)
  values (trim(p_address), p_lat, p_lng)
  on conflict (address) do update
    set usage_count = movebrasil.address_history.usage_count + 1,
        lat = excluded.lat, lng = excluded.lng, last_used_at = now();
end $$;

create or replace function movebrasil.search_address_history(p_query text)
returns table(address text, lat double precision, lng double precision, p_count integer)
language sql stable security definer
set search_path = movebrasil, public
as $$
  select h.address, h.lat, h.lng, h.usage_count
    from movebrasil.address_history h
   where coalesce(p_query, '') = '' or h.address ilike '%' || p_query || '%'
   order by h.usage_count desc, h.last_used_at desc
   limit 10;
$$;

-- Token de push (FCM)
create or replace function movebrasil.register_push_token(user_id_param uuid, token_param text, platform_param text)
returns boolean language plpgsql security definer
set search_path = movebrasil, public
as $$
begin
  delete from movebrasil.push_tokens where token = token_param and user_id <> user_id_param;
  insert into movebrasil.push_tokens (user_id, token, platform, updated_at)
  values (user_id_param, token_param, platform_param, now())
  on conflict (user_id) do update
    set token = excluded.token, platform = excluded.platform, updated_at = now();
  return true;
end $$;

grant execute on all functions in schema movebrasil to anon, authenticated, service_role;
revoke execute on function movebrasil.cleanup_duplicate_rides() from anon;

-- Realtime: tabelas que o app escuta via postgres_changes
do $$
declare t text;
begin
  foreach t in array array['profiles','messages','app_settings','bingo_settings','bingo_cards',
    'banners','coupons','rides','vehicle_categories','payment_requests','wallet_transactions','broadcasts']
  loop
    begin
      execute format('alter publication supabase_realtime add table movebrasil.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;
