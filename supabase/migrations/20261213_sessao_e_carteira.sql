-- =================================================================================
-- CORRECAO COMPLETA DA CARTEIRA: sessao por usuario + operacoes de dinheiro no banco
-- APLICAR NO: Supabase Dashboard -> SQL Editor -> Run   (depois de 20261212_emergencia_saldo.sql)
--
-- Problema: cliente e motorista nao tem login de verdade no Supabase (todos chegam
-- como `anon`), entao o banco nao sabia QUEM estava pedindo saque, ganhando moeda,
-- comprando na loja ou ativando plano - bastava saber o id de alguem.
--
-- Solucao: no login/cadastro o banco entrega um token de sessao aleatorio (so o
-- hash fica salvo). Toda operacao de dinheiro passa a ser uma RPC que recebe esse
-- token, descobre o usuario a partir dele e faz tudo numa transacao so. As escritas
-- diretas em saldo, moedas, assinatura, chave PIX e historico ficam bloqueadas.
--
-- QUEBRA o APK/site antigo nessas funcoes (saque, moedas, loja, plano, pagar com
-- moedas): publicar o app novo junto. Login, corridas e chat continuam funcionando.
-- =================================================================================
begin;

-- ---------------------------------------------------------------------------------
-- 0. Higiene: ninguem do lado do app precisa de TRUNCATE/TRIGGER/REFERENCES
-- ---------------------------------------------------------------------------------
revoke truncate, trigger, references on all tables in schema chegoja from anon, authenticated;
alter table chegoja.efi_payments enable row level security;   -- so service_role (Edge Function)

alter table chegoja.efi_payments add column if not exists consumed_at timestamptz;

-- Pagamentos ja aprovados foram tratados pelo fluxo antigo: marca como usados
-- para nao serem resgatados de novo.
update chegoja.efi_payments set consumed_at = coalesce(updated_at, created_at)
 where status = 'approved' and consumed_at is null;

-- Bonus de cupom pro motorista continua MANUAL (admin lanca pelo painel): as
-- corridas sao editaveis por qualquer visitante, entao o banco nao tem como
-- provar que uma corrida com cupom aconteceu de verdade.


-- ---------------------------------------------------------------------------------
-- 1. Sessoes
-- ---------------------------------------------------------------------------------
create table if not exists chegoja.app_sessions (
  token_hash   text primary key,
  user_id      uuid not null references chegoja.profiles(id) on delete cascade,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at   timestamptz not null default now() + interval '180 days'
);
create index if not exists app_sessions_user_idx on chegoja.app_sessions(user_id);
alter table chegoja.app_sessions enable row level security;   -- sem policies: invisivel
revoke all on chegoja.app_sessions from anon, authenticated;

create or replace function chegoja._issue_session(p_user_id uuid)
returns text language plpgsql security definer set search_path = chegoja, public as $fn$
declare
  v_token text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  delete from chegoja.app_sessions where user_id = p_user_id and expires_at < now();
  insert into chegoja.app_sessions (token_hash, user_id)
  values (encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), p_user_id);
  return v_token;
end $fn$;

-- Erro 28000 = o app entende como "sessao expirada" e pede login de novo.
create or replace function chegoja._session_user(p_token text)
returns uuid language plpgsql security definer set search_path = chegoja, public as $fn$
declare v_user uuid;
begin
  if p_token is null or length(p_token) < 32 then
    raise exception 'Sessão inválida. Entre novamente no app.' using errcode = '28000';
  end if;
  update chegoja.app_sessions
     set last_used_at = now(), expires_at = now() + interval '180 days'
   where token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
     and expires_at > now()
   returning user_id into v_user;
  if v_user is null then
    raise exception 'Sessão expirada. Entre novamente no app.' using errcode = '28000';
  end if;
  return v_user;
end $fn$;

revoke all on function chegoja._issue_session(uuid) from public, anon, authenticated;
revoke all on function chegoja._session_user(text) from public, anon, authenticated;

create or replace function chegoja._safe_profile(p_user_id uuid)
returns jsonb language sql stable security definer set search_path = chegoja, public as $fn$
  select to_jsonb(p) - 'password' from chegoja.profiles p where p.id = p_user_id;
$fn$;
revoke all on function chegoja._safe_profile(uuid) from public, anon, authenticated;


-- ---------------------------------------------------------------------------------
-- 2. Entrar / cadastrar devolvendo sessao
-- ---------------------------------------------------------------------------------
-- Exige senha: verify_login aceita conta SEM senha (todo cliente) so com o nome
-- de usuario, o que daria sessao de qualquer cliente a quem soubesse o nome.
-- Cliente entra por client_enter (telefone).
create or replace function chegoja.login_session(p_identifier text, p_password text default null, p_role text default null)
returns jsonb language plpgsql security definer set search_path = chegoja, public as $fn$
declare v jsonb;
begin
  if coalesce(p_password, '') = '' then return null; end if;
  v := chegoja.verify_login(p_identifier, p_password, p_role);
  if v is null then return null; end if;
  return v || jsonb_build_object('session_token', chegoja._issue_session((v->>'id')::uuid));
end $fn$;

-- Cliente entra so com nome + telefone (decisao de produto). Antes, o cadastro
-- de cliente devolvia QUALQUER perfil com aquele telefone, inclusive motorista
-- com senha - agora so devolve conta de cliente sem senha.
create or replace function chegoja.client_enter(p_username text, p_phone text, p_avatar_url text default null)
returns jsonb language plpgsql security definer set search_path = chegoja, public as $fn$
declare
  v_phone text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  v_name  text := trim(coalesce(p_username, ''));
  v_prof  chegoja.profiles;
begin
  if length(v_phone) < 10 then
    return jsonb_build_object('error', 'Telefone inválido.');
  end if;

  -- 94% dos clientes tem o telefone salvo formatado "(11) 99999-9999": compara
  -- so os digitos. Havendo duplicados, fica a conta com mais moedas (depois a mais antiga).
  select * into v_prof from chegoja.profiles
   where regexp_replace(coalesce(phone, ''), '\D', '', 'g') = v_phone
   order by (role = 'client' and password is null) desc, coalesce(wallet_coins, 0) desc, created_at
   limit 1;
  if found then
    if v_prof.role <> 'client' or v_prof.password is not null then
      return jsonb_build_object('error', 'Este telefone já pertence a outra conta. Entre pela opção correta.');
    end if;
  else
    if v_name = '' then
      return jsonb_build_object('error', 'Informe seu nome.');
    end if;
    insert into chegoja.profiles (username, phone, role, status, is_approved, avatar_url)
    values (v_name, trim(p_phone), 'client', 'available', false,
            coalesce(p_avatar_url, 'https://ui-avatars.com/api/?name=' || v_name))
    returning * into v_prof;
  end if;

  return (to_jsonb(v_prof) - 'password') || jsonb_build_object('session_token', chegoja._issue_session(v_prof.id));
end $fn$;

create or replace function chegoja.register_driver_session(
  p_username text, p_phone text, p_password text,
  p_vehicle_type text default 'car', p_vehicle_model text default null,
  p_vehicle_plate text default null, p_vehicle_color text default null,
  p_avatar_url text default null, p_doc_cnh_url text default null,
  p_doc_address_proof_url text default null, p_work_city text default null)
-- extensions no search_path: register_driver usa crypt()/gen_salt() sem schema.
-- p_password chega EM TEXTO (como no login): register_driver grava bcrypt e o
-- verify_login converte para sha256$ no primeiro acesso. Antes o app mandava o
-- hash sha256$ ja pronto, e o bcrypt desse hash nunca batia com a senha digitada.
returns jsonb language plpgsql security definer set search_path = chegoja, public, extensions as $fn$
declare v_prof chegoja.profiles;
begin
  if length(coalesce(p_password, '')) < 4 then
    raise exception 'Senha muito curta.';
  end if;
  v_prof := chegoja.register_driver(p_username, p_phone, p_password, p_vehicle_type, p_vehicle_model,
                                    p_vehicle_plate, p_vehicle_color, p_avatar_url, p_doc_cnh_url,
                                    p_doc_address_proof_url, p_work_city);
  return (to_jsonb(v_prof) - 'password') || jsonb_build_object('session_token', chegoja._issue_session(v_prof.id));
end $fn$;

create or replace function chegoja.end_session(p_session text)
returns void language sql security definer set search_path = chegoja, public as $fn$
  delete from chegoja.app_sessions where token_hash = encode(sha256(convert_to(coalesce(p_session, ''), 'UTF8')), 'hex');
$fn$;


-- ---------------------------------------------------------------------------------
-- 3. Campos de dinheiro/identidade so mudam pelo servidor ou por admin
--    (substitui a versao da migration de emergencia, cobrindo mais colunas)
-- ---------------------------------------------------------------------------------
create or replace function chegoja.guard_profile_sensitive()
returns trigger language plpgsql as $fn$
begin
  if current_user in ('anon', 'authenticated') and not chegoja.is_admin() then
    if tg_op = 'INSERT' then
      if coalesce(new.financial_balance, 0) <> 0 or coalesce(new.wallet_coins, 0) <> 0
         or new.subscription_expires_at is not null then
        raise exception 'saldo e assinatura só podem ser alterados pelo servidor' using errcode = '42501';
      end if;
    elsif new.financial_balance is distinct from old.financial_balance
       or new.wallet_coins is distinct from old.wallet_coins
       or new.subscription_expires_at is distinct from old.subscription_expires_at
       or new.password is distinct from old.password
       or new.pix_key is distinct from old.pix_key
       or new.cpf is distinct from old.cpf then
      raise exception 'saldo, moedas, assinatura, senha e dados de saque só podem ser alterados pelo servidor'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $fn$;

-- Corridas continuam editaveis pelo app (status, preco...), mas o marcador de
-- pagamento com moedas so muda pela RPC abaixo.
create or replace function chegoja.guard_ride_payment()
returns trigger language plpgsql as $fn$
begin
  if current_user in ('anon', 'authenticated') and not chegoja.is_admin() then
    if tg_op = 'INSERT' then
      if coalesce(new.coins_used, 0) <> 0 then
        raise exception 'campo de pagamento protegido' using errcode = '42501';
      end if;
    elsif new.coins_used is distinct from old.coins_used then
      raise exception 'campo de pagamento protegido' using errcode = '42501';
    end if;
  end if;
  return new;
end $fn$;

drop trigger if exists trg_guard_ride_payment on chegoja.rides;
create trigger trg_guard_ride_payment
  before insert or update on chegoja.rides
  for each row execute function chegoja.guard_ride_payment();

create or replace function chegoja.update_payout_info(
  p_session text, p_pix_key text default null, p_cpf text default null,
  p_full_name text default null, p_whatsapp text default null)
returns jsonb language plpgsql security definer set search_path = chegoja, public as $fn$
declare v_user uuid := chegoja._session_user(p_session);
begin
  update chegoja.profiles
     set pix_key   = coalesce(nullif(trim(p_pix_key), ''), pix_key),
         cpf       = coalesce(nullif(regexp_replace(coalesce(p_cpf, ''), '\D', '', 'g'), ''), cpf),
         full_name = coalesce(nullif(trim(p_full_name), ''), full_name),
         whatsapp  = coalesce(nullif(trim(p_whatsapp), ''), whatsapp),
         updated_at = now()
   where id = v_user;
  return chegoja._safe_profile(v_user);
end $fn$;


-- ---------------------------------------------------------------------------------
-- 4. Saque: usuario e chave PIX vem da sessao/perfil, nunca do app
-- ---------------------------------------------------------------------------------
create or replace function chegoja.request_payout_session(
  p_session text, p_type text, p_amount_money numeric, p_amount_coins integer)
returns jsonb language plpgsql security definer set search_path = chegoja, public as $fn$
declare
  v_user  uuid := chegoja._session_user(p_session);
  v_pix   text;
  v_role  text;
  v_value numeric;
  v_money numeric := p_amount_money;
begin
  select pix_key, role into v_pix, v_role from chegoja.profiles where id = v_user;
  if coalesce(trim(v_pix), '') = '' then
    return jsonb_build_object('ok', false, 'message', 'Cadastre sua chave PIX antes de pedir o saque.');
  end if;
  if p_type = 'driver_payout' and v_role <> 'driver' then
    return jsonb_build_object('ok', false, 'message', 'Apenas motoristas podem sacar saldo.');
  end if;
  if p_type = 'client_withdrawal' then
    select coin_value_brl into v_value from chegoja.app_settings limit 1;
    v_money := round(coalesce(p_amount_coins, 0) * coalesce(v_value, 0), 2);
  end if;
  return chegoja.request_payout(v_user, p_type, v_money, coalesce(p_amount_coins, 0), v_pix);
end $fn$;

revoke execute on function chegoja.request_payout(uuid, text, numeric, integer, text) from public, anon, authenticated;


-- ---------------------------------------------------------------------------------
-- 5. Moedas
-- ---------------------------------------------------------------------------------
create or replace function chegoja.earn_video_coin(p_session text)
returns jsonb language plpgsql security definer set search_path = chegoja, public as $fn$
declare
  v_user  uuid := chegoja._session_user(p_session);
  v_last  timestamptz;
  v_today int;
  v_coins int;
begin
  perform 1 from chegoja.profiles where id = v_user for update;   -- serializa por usuario

  select max(created_at),
         count(*) filter (where created_at >= date_trunc('day', now()))
    into v_last, v_today
    from chegoja.wallet_transactions
   where user_id = v_user and type = 'earning' and description = 'Vídeo Premiado';

  if v_last is not null and v_last > now() - interval '10 minutes' then
    return jsonb_build_object('ok', false, 'message', 'Aguarde para assistir outro vídeo premiado.',
      'wait_seconds', ceil(extract(epoch from (v_last + interval '10 minutes' - now())))::int);
  end if;
  if v_today >= 20 then
    return jsonb_build_object('ok', false, 'message', 'Limite diário de vídeos premiados atingido.');
  end if;

  update chegoja.profiles set wallet_coins = coalesce(wallet_coins, 0) + 1
   where id = v_user returning wallet_coins into v_coins;
  insert into chegoja.wallet_transactions (user_id, type, amount_coins, amount_money, description)
  values (v_user, 'earning', 1, 0, 'Vídeo Premiado');
  return jsonb_build_object('ok', true, 'coins', v_coins);
end $fn$;

create or replace function chegoja.buy_with_coins(p_session text, p_product_id uuid)
returns jsonb language plpgsql security definer set search_path = chegoja, public as $fn$
declare
  v_user  uuid := chegoja._session_user(p_session);
  v_prod  chegoja.store_products;
  v_coins int;
begin
  select * into v_prod from chegoja.store_products where id = p_product_id for update;
  if not found or not coalesce(v_prod.active, false) then
    return jsonb_build_object('ok', false, 'message', 'Produto não disponível no momento.');
  end if;
  if coalesce(v_prod.stock, 0) <= 0 then
    return jsonb_build_object('ok', false, 'message', 'Produto esgotado!');
  end if;
  if coalesce(v_prod.price_coins, 0) <= 0 then
    return jsonb_build_object('ok', false, 'message', 'Este produto não pode ser resgatado com moedas.');
  end if;

  update chegoja.profiles set wallet_coins = wallet_coins - v_prod.price_coins
   where id = v_user and coalesce(wallet_coins, 0) >= v_prod.price_coins
   returning wallet_coins into v_coins;
  if v_coins is null then
    return jsonb_build_object('ok', false, 'message', 'Moedas insuficientes!');
  end if;

  update chegoja.store_products set stock = stock - 1 where id = v_prod.id;
  insert into chegoja.wallet_transactions (user_id, type, amount_coins, amount_money, description)
  values (v_user, 'purchase', -v_prod.price_coins, 0, 'Compra (Moedas): ' || v_prod.name);
  insert into chegoja.store_orders (user_id, product_id, status, payment_method, amount_coins, amount_money)
  values (v_user, v_prod.id, 'pending', 'coins', v_prod.price_coins, 0);

  return jsonb_build_object('ok', true, 'coins', v_coins,
    'message', 'Resgate realizado com sucesso! Verifique seu histórico.');
end $fn$;

-- Pagamento de corrida com moedas: o valor da moeda vem de app_settings, nao do app.
create or replace function chegoja.pay_ride_with_coins_session(p_session text, p_ride_id uuid, p_coins integer)
returns jsonb language plpgsql security definer set search_path = chegoja, public as $fn$
declare
  v_user     uuid := chegoja._session_user(p_session);
  v_ride     chegoja.rides;
  v_value    numeric;
  v_price    numeric;
  v_discount numeric;
  v_coins    int;
begin
  select * into v_ride from chegoja.rides where id = p_ride_id for update;
  if not found or v_ride.client_id is distinct from v_user then
    return jsonb_build_object('ok', false, 'message', 'Corrida não encontrada.');
  end if;
  if v_ride.status in ('cancelled', 'searching') or v_ride.driver_id is null then
    return jsonb_build_object('ok', false, 'message', 'Só dá para pagar com moedas uma corrida aceita por um motorista.');
  end if;

  select coin_value_brl into v_value from chegoja.app_settings limit 1;
  if coalesce(v_value, 0) <= 0 then
    return jsonb_build_object('ok', false, 'message', 'Pagamento com moedas indisponível.');
  end if;

  v_price    := greatest(coalesce(v_ride.estimated_price, 0), 0);

  -- Ja pago: devolve o mesmo resultado (o app pode reabrir a tela de pagamento
  -- sem cobrar de novo nem mostrar o preco cheio).
  if coalesce(v_ride.coins_used, 0) > 0 then
    v_discount := least(v_price, round(v_ride.coins_used * v_value, 2));
    return jsonb_build_object('ok', true, 'already_paid', true, 'coins_used', v_ride.coins_used,
                              'discount', v_discount, 'remaining', v_price - v_discount);
  end if;

  v_discount := least(v_price, round(greatest(coalesce(p_coins, 0), 0) * v_value, 2));
  v_coins    := ceil(v_discount / v_value)::int;
  if v_coins <= 0 then
    return jsonb_build_object('ok', false, 'message', 'Quantidade de moedas inválida.');
  end if;

  update chegoja.profiles set wallet_coins = wallet_coins - v_coins
   where id = v_user and coalesce(wallet_coins, 0) >= v_coins;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Saldo de moedas insuficiente.');
  end if;
  insert into chegoja.wallet_transactions (user_id, type, amount_coins, amount_money, description)
  values (v_user, 'purchase', -v_coins, 0, 'Pagamento de corrida com moedas');

  update chegoja.profiles set financial_balance = coalesce(financial_balance, 0) + v_discount
   where id = v_ride.driver_id;
  insert into chegoja.wallet_transactions (user_id, type, amount_coins, amount_money, description)
  values (v_ride.driver_id, 'earning', 0, v_discount, 'Corrida paga com moedas do cliente');

  update chegoja.rides set coins_used = v_coins where id = v_ride.id;

  return jsonb_build_object('ok', true, 'coins_used', v_coins, 'discount', v_discount,
                            'remaining', v_price - v_discount);
end $fn$;


-- ---------------------------------------------------------------------------------
-- 6. Cupom
-- ---------------------------------------------------------------------------------
-- Remove a funcao de bonus automatico caso uma versao anterior deste script tenha rodado.
drop function if exists chegoja.claim_coupon_bonus(text, uuid);

-- Uso de cupom nao passa mais do total criado pelo admin.
create or replace function chegoja.increment_coupon_usage(coupon_id uuid)
returns void language plpgsql security definer set search_path = chegoja, public as $fn$
begin
  update chegoja.coupons c set used_quantity = c.used_quantity + 1
   where c.id = increment_coupon_usage.coupon_id
     and c.used_quantity < c.total_quantity;
end $fn$;


-- ---------------------------------------------------------------------------------
-- 7. Plano do motorista e compra paga na loja: so com pagamento aprovado na Efi
-- ---------------------------------------------------------------------------------
create or replace function chegoja.activate_paid_plan(p_session text, p_plan_id text)
returns jsonb language plpgsql security definer set search_path = chegoja, public as $fn$
declare
  v_user    uuid := chegoja._session_user(p_session);
  v_plan    chegoja.driver_plans;
  v_pay     chegoja.efi_payments;
  v_expires timestamptz;
begin
  select * into v_plan from chegoja.driver_plans where id = p_plan_id;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Plano inválido.');
  end if;

  select * into v_pay from chegoja.efi_payments
   where plan_id = p_plan_id and status = 'approved' and consumed_at is null
     and (user_id = v_user
          or reference like 'plan-' || v_user::text || '-%'
          or reference like 'sub-' || v_user::text || '-%')
   order by created_at desc limit 1
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Pagamento não encontrado ou ainda não aprovado.');
  end if;
  if coalesce(v_pay.amount, 0) < v_plan.price - 0.01 then
    return jsonb_build_object('ok', false, 'message', 'O valor pago não confere com o plano.');
  end if;

  update chegoja.efi_payments set consumed_at = now() where id = v_pay.id;
  update chegoja.profiles
     set subscription_expires_at = greatest(coalesce(subscription_expires_at, now()), now())
                                   + make_interval(days => v_plan.days)
   where id = v_user
   returning subscription_expires_at into v_expires;
  insert into chegoja.wallet_transactions (user_id, type, amount_coins, amount_money, description)
  values (v_user, 'purchase', 0, v_plan.price, 'Assinatura: Plano ' || v_plan.title);

  return jsonb_build_object('ok', true, 'subscription_expires_at', v_expires);
end $fn$;

create or replace function chegoja.register_paid_order(p_session text, p_product_id uuid, p_method text default 'pix')
returns jsonb language plpgsql security definer set search_path = chegoja, public as $fn$
declare
  v_user uuid := chegoja._session_user(p_session);
  v_prod chegoja.store_products;
  v_pay  chegoja.efi_payments;
begin
  select * into v_prod from chegoja.store_products where id = p_product_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Produto não encontrado.');
  end if;

  select * into v_pay from chegoja.efi_payments
   where product_id = p_product_id::text and status = 'approved' and consumed_at is null
     and (user_id = v_user or reference like 'prod-' || v_user::text || '-%')
   order by created_at desc limit 1
   for update;
  if not found then
    return jsonb_build_object('ok', false, 'message', 'Pagamento não encontrado ou ainda não aprovado.');
  end if;
  if coalesce(v_pay.amount, 0) < coalesce(v_prod.price_brl, 0) - 0.01 then
    return jsonb_build_object('ok', false, 'message', 'O valor pago não confere com o produto. Fale com o suporte.');
  end if;

  update chegoja.efi_payments set consumed_at = now() where id = v_pay.id;
  update chegoja.store_products set stock = greatest(coalesce(stock, 0) - 1, 0) where id = v_prod.id;
  insert into chegoja.wallet_transactions (user_id, type, amount_coins, amount_money, description)
  values (v_user, 'purchase', 0, v_pay.amount,
          'Compra via ' || upper(case when p_method = 'card' then 'card' else 'pix' end) || ': ' || v_prod.name);
  insert into chegoja.store_orders (user_id, product_id, status, payment_method, amount_coins, amount_money)
  values (v_user, v_prod.id, 'pending', case when p_method = 'card' then 'card' else 'pix' end, 0, v_pay.amount);

  return jsonb_build_object('ok', true, 'message', 'Pagamento confirmado! Seu pedido foi registrado.');
end $fn$;


-- ---------------------------------------------------------------------------------
-- 8. Leitura do proprio historico (as tabelas deixam de ser publicas)
-- ---------------------------------------------------------------------------------
-- (plpgsql com variavel: em SQL puro a sessao seria validada uma vez por linha)
create or replace function chegoja.my_wallet_transactions(p_session text, p_limit int default 100)
returns setof chegoja.wallet_transactions language plpgsql security definer set search_path = chegoja, public as $fn$
declare v_user uuid := chegoja._session_user(p_session);
begin
  return query select * from chegoja.wallet_transactions
   where user_id = v_user
   order by created_at desc limit least(greatest(coalesce(p_limit, 100), 1), 500);
end $fn$;

create or replace function chegoja.my_payment_requests(p_session text)
returns setof chegoja.payment_requests language plpgsql security definer set search_path = chegoja, public as $fn$
declare v_user uuid := chegoja._session_user(p_session);
begin
  return query select * from chegoja.payment_requests where user_id = v_user order by created_at desc;
end $fn$;

create or replace function chegoja.my_store_orders(p_session text)
returns jsonb language plpgsql security definer set search_path = chegoja, public as $fn$
declare v_user uuid := chegoja._session_user(p_session);
begin
  return (select coalesce(jsonb_agg(to_jsonb(o) || jsonb_build_object('product', to_jsonb(sp)) order by o.created_at desc), '[]'::jsonb)
            from chegoja.store_orders o
            left join chegoja.store_products sp on sp.id = o.product_id
           where o.user_id = v_user);
end $fn$;

create or replace function chegoja.my_profile(p_session text)
returns jsonb language plpgsql security definer set search_path = chegoja, public as $fn$
declare v_user uuid := chegoja._session_user(p_session);
begin
  return chegoja._safe_profile(v_user);
end $fn$;

-- wallet_transactions: so admin le/escreve direto (as RPCs acima gravam como dono)
drop policy if exists wallet_transactions_insert on chegoja.wallet_transactions;
drop policy if exists wallet_transactions_read on chegoja.wallet_transactions;
drop policy if exists wallet_transactions_admin_all on chegoja.wallet_transactions;
create policy wallet_transactions_admin_all on chegoja.wallet_transactions
  for all using (chegoja.is_admin()) with check (chegoja.is_admin());
revoke insert, update, delete on chegoja.wallet_transactions from anon;

-- store_orders: idem (e agora o admin consegue marcar como entregue)
drop policy if exists store_orders_insert on chegoja.store_orders;
drop policy if exists store_orders_read on chegoja.store_orders;
drop policy if exists store_orders_admin_all on chegoja.store_orders;
create policy store_orders_admin_all on chegoja.store_orders
  for all using (chegoja.is_admin()) with check (chegoja.is_admin());
revoke insert, update, delete on chegoja.store_orders from anon;

-- payment_requests: lista com chave PIX de todo mundo deixa de ser publica
drop policy if exists payment_requests_read on chegoja.payment_requests;
drop policy if exists payment_requests_admin_read on chegoja.payment_requests;
create policy payment_requests_admin_read on chegoja.payment_requests
  for select using (chegoja.is_admin());
revoke update, delete on chegoja.payment_requests from anon;


-- ---------------------------------------------------------------------------------
-- 9. Funcoes que estavam abertas para qualquer visitante
-- ---------------------------------------------------------------------------------
create or replace function chegoja.increment_coins(user_id_param uuid, amount_param integer)
returns integer language plpgsql security definer set search_path = chegoja, public as $fn$
declare new_coins int;
begin
  if coalesce(auth.role(), '') <> 'service_role' and not chegoja.is_admin() then
    raise exception 'sem permissao' using errcode = '42501';
  end if;
  update chegoja.profiles set wallet_coins = coalesce(wallet_coins, 0) + amount_param
   where id = user_id_param returning wallet_coins into new_coins;
  return new_coins;
end $fn$;
revoke execute on function chegoja.increment_coins(uuid, integer) from public, anon;
grant execute on function chegoja.increment_coins(uuid, integer) to authenticated, service_role;

create or replace function chegoja.cleanup_duplicate_rides()
returns json language plpgsql security definer set search_path = chegoja, public as $fn$
declare affected_rows integer;
begin
  if not chegoja.is_admin() then
    raise exception 'sem permissao' using errcode = '42501';
  end if;
  with duplicates as (
    select id from (
      select id, row_number() over (partition by client_id order by created_at desc) as rnum
        from chegoja.rides where status = 'searching'
    ) t where t.rnum > 1
  )
  update chegoja.rides set status = 'cancelled', updated_at = now()
   where id in (select id from duplicates);
  get diagnostics affected_rows = row_count;
  return json_build_object('success', true, 'cleaned_count', affected_rows);
end $fn$;

-- Lista de tokens de notificacao: so a Edge Function send-notification (service_role)
revoke execute on function chegoja.get_push_tokens(text, uuid, double precision, double precision, double precision) from public, anon, authenticated;
grant execute on function chegoja.get_push_tokens(text, uuid, double precision, double precision, double precision) to service_role;

-- Sem uso no app (sorteio de bingo direto, logins/hash antigos)
revoke execute on function chegoja.draw_random_bingo_number() from public, anon, authenticated;
revoke execute on function chegoja.append_bingo_number(integer) from public, anon, authenticated;
revoke execute on function chegoja.secure_login(text, text) from public, anon, authenticated;
revoke execute on function chegoja.hash_password(text) from public, anon, authenticated;
revoke execute on function chegoja.verify_password(text, text) from public, anon, authenticated;
revoke execute on function chegoja.get_driver_performance_report(timestamptz) from public, anon;


-- ---------------------------------------------------------------------------------
-- 10. Permissoes das funcoes novas
-- ---------------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'login_session(text, text, text)',
    'client_enter(text, text, text)',
    'register_driver_session(text, text, text, text, text, text, text, text, text, text, text)',
    'end_session(text)',
    'update_payout_info(text, text, text, text, text)',
    'request_payout_session(text, text, numeric, integer)',
    'earn_video_coin(text)',
    'buy_with_coins(text, uuid)',
    'pay_ride_with_coins_session(text, uuid, integer)',
    'activate_paid_plan(text, text)',
    'register_paid_order(text, uuid, text)',
    'my_wallet_transactions(text, integer)',
    'my_payment_requests(text)',
    'my_store_orders(text)',
    'my_profile(text)'
  ] loop
    execute format('revoke all on function chegoja.%s from public', f);
    execute format('grant execute on function chegoja.%s to anon, authenticated', f);
  end loop;
end $$;

-- Cadastro de motorista e de cliente agora so pelas RPCs com sessao.
revoke execute on function chegoja.register_driver(text, text, text, text, text, text, text, text, text, text, text) from public, anon, authenticated;

commit;
