-- =================================================================================
-- EMERGENCIA: fecha a alteracao de saldo em R$ e de senha por qualquer visitante.
-- APLICAR NO: Supabase Dashboard -> SQL Editor -> Run
--
-- NAO resolve sozinho: request_payout continua sem conferir quem pede o saque.
-- Por isso este script DESLIGA o saque automatico; mantenha assim ate a
-- correcao completa (para religar: Configuracoes -> Saque Automatico no painel).
--
-- Efeito colateral conhecido: o bonus de cupom deixa de ser creditado ao
-- motorista pelo app (lancar manualmente no painel ate a correcao completa).
-- =================================================================================
begin;

-- 1. Saldo em R$ e senha so mudam pelo servidor ou por admin.
--    (SECURITY INVOKER de proposito: dentro de RPC security definer, current_user
--    e o dono da funcao, entao verify_login e request_payout continuam gravando.)
create or replace function chegoja.guard_profile_sensitive()
returns trigger language plpgsql as $fn$
begin
  if current_user in ('anon', 'authenticated') and not chegoja.is_admin() then
    if tg_op = 'INSERT' then
      if coalesce(new.financial_balance, 0) <> 0 then
        raise exception 'saldo so pode ser alterado pelo servidor' using errcode = '42501';
      end if;
    elsif new.financial_balance is distinct from old.financial_balance
       or new.password is distinct from old.password then
      raise exception 'saldo e senha so podem ser alterados pelo servidor' using errcode = '42501';
    end if;
  end if;
  return new;
end $fn$;

drop trigger if exists trg_guard_profile_sensitive on chegoja.profiles;
create trigger trg_guard_profile_sensitive
  before insert or update on chegoja.profiles
  for each row execute function chegoja.guard_profile_sensitive();

-- 2. Credito e debito de saldo: so admin ou Edge Function (service_role).
create or replace function chegoja.increment_financial_balance(user_id_param uuid, amount_param numeric)
returns numeric language plpgsql security definer set search_path = chegoja, public as $fn$
declare new_balance numeric;
begin
  if coalesce(auth.role(), '') <> 'service_role' and not chegoja.is_admin() then
    raise exception 'sem permissao' using errcode = '42501';
  end if;
  update chegoja.profiles
     set financial_balance = coalesce(financial_balance, 0) + amount_param
   where id = user_id_param
   returning financial_balance into new_balance;
  return new_balance;
end $fn$;

create or replace function chegoja.decrement_financial_balance_if_available(user_id_param uuid, amount_param numeric)
returns boolean language plpgsql security definer set search_path = chegoja, public as $fn$
begin
  if coalesce(auth.role(), '') <> 'service_role' and not chegoja.is_admin() then
    raise exception 'sem permissao' using errcode = '42501';
  end if;
  update chegoja.profiles
     set financial_balance = financial_balance - amount_param
   where id = user_id_param and amount_param > 0 and financial_balance >= amount_param;
  return found;
end $fn$;

revoke execute on function chegoja.increment_financial_balance(uuid, numeric) from public, anon;
revoke execute on function chegoja.decrement_financial_balance_if_available(uuid, numeric) from public, anon;
grant execute on function chegoja.increment_financial_balance(uuid, numeric) to authenticated, service_role;
grant execute on function chegoja.decrement_financial_balance_if_available(uuid, numeric) to authenticated, service_role;

-- 3. pay_ride_with_coins: o app chama com parametros que nao existem em producao
--    (ja falha hoje), e a versao de producao aceita o valor do desconto de quem chama.
revoke execute on function chegoja.pay_ride_with_coins from public, anon, authenticated;

-- 4. Saques voltam a ser aprovados por um admin.
update chegoja.app_settings set auto_payout_enabled = false where auto_payout_enabled;

commit;
