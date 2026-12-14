-- Exclusão de conta pelo próprio app (exigência do Google Play).
--
-- delete_my_account_session(sessão, 'EXCLUIR'):
--   * só a própria pessoa (sessão válida) e nunca um administrador;
--   * recusa com corrida em andamento, saque pendente ou saldo em dinheiro;
--   * apaga: chat (e as fotos/áudios enviados), sessões, notificações push,
--     cartelas de bingo, histórico de status, foto de perfil e documentos;
--   * o cadastro vira "Conta excluída" (role 'deleted'), sem nome, telefone,
--     e-mail, senha, CPF, PIX, endereço, veículo nem localização;
--   * ficam, sem dados pessoais no cadastro, só os registros que a lei exige:
--     corridas, pagamentos, saques e transações (ver /excluir-conta).

alter table chegoja.profiles add column if not exists deleted_at timestamptz;

alter table chegoja.profiles drop constraint if exists profiles_role_check;
alter table chegoja.profiles add constraint profiles_role_check
    check (role = any (array['client', 'driver', 'admin', 'deleted']));

-- Caminho do arquivo no bucket a partir da URL pública do Supabase.
create or replace function chegoja._storage_path(p_url text, out bucket text, out name text)
language sql immutable as $$
    select (regexp_match(p_url, '/storage/v1/object/public/([^/]+)/([^?]+)'))[1],
           (regexp_match(p_url, '/storage/v1/object/public/([^/]+)/([^?]+)'))[2]
$$;

create or replace function chegoja.delete_my_account_session(p_session text, p_confirm text)
returns jsonb
language plpgsql
security definer
set search_path to 'chegoja', 'public'
as $$
declare
    v_user  uuid := chegoja._session_user(p_session);
    p       chegoja.profiles%rowtype;
    v_urls  text[];
    v_files int := 0;
begin
    if upper(btrim(coalesce(p_confirm, ''))) <> 'EXCLUIR' then
        return jsonb_build_object('ok', false, 'message', 'Digite EXCLUIR para confirmar.');
    end if;

    select * into p from chegoja.profiles where id = v_user for update;
    if not found or p.role = 'deleted' then
        return jsonb_build_object('ok', false, 'message', 'Conta não encontrada.');
    end if;
    if p.role = 'admin' or exists (select 1 from chegoja.admin_users a where a.user_id = v_user) then
        return jsonb_build_object('ok', false, 'message', 'Contas de administrador não podem ser excluídas pelo app.');
    end if;
    if exists (select 1 from chegoja.rides r
                where (r.client_id = v_user or r.driver_id = v_user)
                  and r.status not in ('finished', 'cancelled')) then
        return jsonb_build_object('ok', false, 'message', 'Você tem uma corrida em andamento. Finalize ou cancele antes de excluir a conta.');
    end if;
    if exists (select 1 from chegoja.payment_requests pr where pr.user_id = v_user and pr.status = 'pending') then
        return jsonb_build_object('ok', false, 'message', 'Você tem um saque pendente. Aguarde ele ser concluído antes de excluir a conta.');
    end if;
    if coalesce(p.financial_balance, 0) > 0 then
        return jsonb_build_object('ok', false, 'message',
            format('Você ainda tem R$ %s de saldo. Faça o saque antes de excluir a conta.',
                   replace(to_char(p.financial_balance, 'FM999990.00'), '.', ',')));
    end if;

    -- Arquivos da pessoa: foto, documentos e mídias que ela enviou no chat.
    select array_agg(u) into v_urls from (
        select unnest(array[p.avatar_url, p.doc_cnh_url, p.doc_address_proof_url]) u
        union all
        select m.media_url from chegoja.messages m where m.sender_id = v_user and m.media_url is not null
    ) x where u is not null;

    if v_urls is not null then
        perform set_config('storage.allow_delete_query', 'true', true);
        delete from storage.objects o
         using (select (chegoja._storage_path(u)).* from unnest(v_urls) u) f
         where f.bucket is not null and o.bucket_id = f.bucket and o.name = f.name;
        get diagnostics v_files = row_count;
        perform set_config('storage.allow_delete_query', 'false', true);
    end if;

    delete from chegoja.messages where sender_id = v_user or receiver_id = v_user;
    delete from chegoja.bingo_cards where user_id = v_user;
    delete from chegoja.notifications where target_user_id = v_user;
    delete from chegoja.push_tokens where user_id = v_user;
    delete from chegoja.app_sessions where user_id = v_user;

    update chegoja.profiles set
        role = 'deleted',
        deleted_at = now(),
        username = 'Conta excluída',
        full_name = null, phone = null, whatsapp = null, email = null, password = null,
        cpf = null, pix_key = null, avatar_url = null,
        address_street = null, address_number = null, address_neighborhood = null,
        address_city = null, address_zip = null, work_city = null,
        doc_cnh_url = null, doc_address_proof_url = null,
        vehicle_model = null, vehicle_plate = null, vehicle_color = null,
        lat = null, lng = null, location_updated_at = null,
        status = 'offline', is_approved = false, is_pip_active = false,
        wallet_coins = 0, unread_count = 0,
        updated_at = now()
     where id = v_user;

    -- Depois do update: o gatilho de status registra um evento que também sai.
    delete from chegoja.driver_status_events where driver_id = v_user;

    return jsonb_build_object('ok', true, 'files_removed', v_files);
end $$;

revoke all on function chegoja.delete_my_account_session(text, text) from public;
grant execute on function chegoja.delete_my_account_session(text, text) to anon, authenticated;
revoke all on function chegoja._storage_path(text) from public, anon, authenticated;
