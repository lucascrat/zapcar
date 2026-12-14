-- Cadastro de motorista falhava sempre: o formulário não tinha campo de
-- telefone, o app omitia p_phone e o PostgREST não achava a função (p_phone não
-- tinha valor padrão). O default conserta também os apps já instalados.
-- Além disso, o nome só precisa ser único entre MOTORISTAS (o login do
-- motorista já filtra por role); um cliente com o mesmo nome bloqueava.

create or replace function chegoja.register_driver_session(
    p_username text, p_phone text default null, p_password text default null,
    p_vehicle_type text default 'car', p_vehicle_model text default null,
    p_vehicle_plate text default null, p_vehicle_color text default null,
    p_avatar_url text default null, p_doc_cnh_url text default null,
    p_doc_address_proof_url text default null, p_work_city text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'chegoja', 'public', 'extensions'
as $$
declare v_prof chegoja.profiles;
begin
    if length(coalesce(p_password, '')) < 4 then
        raise exception 'Senha muito curta. Use pelo menos 4 caracteres.';
    end if;
    if exists (select 1 from chegoja.profiles
                where lower(btrim(username)) = lower(btrim(p_username)) and role = 'driver') then
        raise exception 'Já existe um motorista com esse nome. Use o nome completo.';
    end if;
    insert into chegoja.profiles (username, phone, password, role, status, is_approved,
        vehicle_type, vehicle_model, vehicle_plate, vehicle_color, avatar_url,
        doc_cnh_url, doc_address_proof_url, work_city)
    values (btrim(p_username), nullif(btrim(p_phone), ''), crypt(p_password, gen_salt('bf', 10)),
        'driver', 'offline', false, p_vehicle_type, p_vehicle_model, p_vehicle_plate,
        p_vehicle_color, p_avatar_url, p_doc_cnh_url, p_doc_address_proof_url, p_work_city)
    returning * into v_prof;
    return (to_jsonb(v_prof) - 'password') || jsonb_build_object('session_token', chegoja._issue_session(v_prof.id));
end $$;
