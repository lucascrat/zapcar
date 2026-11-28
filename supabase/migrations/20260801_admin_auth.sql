-- =================================================================================
-- Autenticação real de administrador (Supabase Auth) + fechamento de brechas
-- APLICADO EM PRODUÇÃO em 2026-08-01 (projeto qyagfghcnzenvbhbtsvd)
-- =================================================================================
-- Contexto: até aqui o "admin" era validado só no navegador (VITE_ADMIN_USERNAME /
-- VITE_ADMIN_PASSWORD embutidos no bundle). Para o banco, toda requisição chegava
-- como a role `anon`, cuja chave é pública. Resultado: não havia como distinguir
-- admin de qualquer visitante no nível do banco.
--
-- Cliente e motorista CONTINUAM sem autenticação (entram só com nome + telefone).
-- Essa facilidade é intencional; a autenticação forte vale apenas para o admin.
--
-- NOTA IMPORTANTE sobre a role `authenticated`:
--   Existem 604 contas legadas em auth.users (criadas entre 2026-01 e 2026-05),
--   todas com senha, e-mail confirmado e histórico de login. Por isso "estar
--   autenticado" NÃO é sinônimo de "ser admin", e nenhuma permissão sensível é
--   concedida à role `authenticated`. A autorização passa sempre por
--   movebrasil.is_admin(), que checa participação em movebrasil.admin_users.
-- =================================================================================


-- ---------------------------------------------------------------------------------
-- 1. Quem é administrador
-- ---------------------------------------------------------------------------------
-- Tabela separada de `profiles` de propósito: os perfis existentes têm ids próprios
-- referenciados por chaves estrangeiras (rides, messages...). Trocar o id de um
-- perfil para casar com auth.uid() seria arriscado; a ligação é feita aqui.
create table if not exists movebrasil.admin_users (
    user_id    uuid primary key references auth.users(id) on delete cascade,
    note       text,
    created_at timestamptz not null default now()
);

alter table movebrasil.admin_users enable row level security;
-- Sem policies: a tabela fica invisível via PostgREST (anon e authenticated).
-- Só as funções SECURITY DEFINER abaixo conseguem lê-la.


-- ---------------------------------------------------------------------------------
-- 2. Helper de autorização
-- ---------------------------------------------------------------------------------
create or replace function movebrasil.is_admin()
returns boolean language sql stable security definer
set search_path = movebrasil, public
as $fn$
    select exists (select 1 from movebrasil.admin_users where user_id = auth.uid());
$fn$;

revoke execute on function movebrasil.is_admin() from public;
grant  execute on function movebrasil.is_admin() to anon, authenticated;


-- ---------------------------------------------------------------------------------
-- 3. driver_plans: leitura pública, escrita só de admin
-- ---------------------------------------------------------------------------------
-- A policy de leitura já existia com o nome `driver_plans_read` (SELECT / public /
-- using true) e foi mantida: a tela de assinatura lista os planos antes de login.
drop policy if exists "driver_plans_admin_write" on movebrasil.driver_plans;
create policy "driver_plans_admin_write"
    on movebrasil.driver_plans for all
    using (movebrasil.is_admin()) with check (movebrasil.is_admin());


-- ---------------------------------------------------------------------------------
-- 4. Proteger a RPC admin_delete_user
-- ---------------------------------------------------------------------------------
-- Antes: SECURITY DEFINER com ACL padrão (pública) e nenhuma validação — qualquer
-- pessoa que lesse o JS do app conseguia apagar qualquer usuário do sistema.
-- Agora: guarda explícita no topo. O corpo original foi preservado integralmente.
create or replace function movebrasil.admin_delete_user(user_id_param uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'movebrasil'
as $function$
BEGIN
  IF NOT movebrasil.is_admin() THEN
    RAISE EXCEPTION 'Acesso negado: apenas administradores podem remover usuarios.'
      USING ERRCODE = '42501';
  END IF;

  UPDATE movebrasil.rides SET driver_id = NULL WHERE driver_id = user_id_param;
  UPDATE movebrasil.rides SET client_id = NULL WHERE client_id = user_id_param;

  DELETE FROM movebrasil.messages WHERE sender_id = user_id_param OR receiver_id = user_id_param;
  DELETE FROM movebrasil.wallet_transactions WHERE user_id = user_id_param;
  DELETE FROM movebrasil.payment_requests WHERE user_id = user_id_param;
  DELETE FROM movebrasil.store_orders WHERE user_id = user_id_param;
  DELETE FROM movebrasil.bingo_cards WHERE user_id = user_id_param;
  DELETE FROM movebrasil.push_tokens WHERE user_id = user_id_param;

  UPDATE movebrasil.notifications SET target_user_id = NULL WHERE target_user_id = user_id_param;
  UPDATE movebrasil.notifications SET sent_by = NULL WHERE sent_by = user_id_param;

  DELETE FROM movebrasil.subscriptions WHERE user_id = user_id_param;
  DELETE FROM movebrasil.profiles WHERE id = user_id_param;
  DELETE FROM auth.users WHERE id = user_id_param;
END;
$function$;


-- ---------------------------------------------------------------------------------
-- 5. Registrar o administrador  <<< PENDENTE
-- ---------------------------------------------------------------------------------
-- Primeiro crie a conta em Authentication > Users > Add user (Auto Confirm User).
-- Depois rode, trocando o e-mail:
--
-- insert into movebrasil.admin_users (user_id, note)
-- select id, 'admin principal' from auth.users where email = 'SEU-EMAIL-AQUI'
-- on conflict (user_id) do nothing;


-- ---------------------------------------------------------------------------------
-- Verificação (com a chave anon pública, via PostgREST)
-- ---------------------------------------------------------------------------------
--   rpc/admin_delete_user  -> 42501 "Acesso negado..."          (bloqueado)
--   GET  driver_plans      -> 200                                (liberado)
--   POST driver_plans      -> 42501 violates RLS policy          (bloqueado)
