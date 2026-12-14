-- =================================================================================
-- Grants de EXECUTE que faltavam em 2 funções antigas (register_driver,
-- pay_ride_with_coins) - aplicado direto em produção em 2026-12-14
-- (projeto qyagfghcnzenvbhbtsvd, via Management API). Este arquivo é só o
-- registro do que foi rodado.
--
-- CONTEXTO IMPORTANTE: investigando o erro "O servidor não respondeu ao
-- cadastro" no cadastro de motorista, achei que chegoja.register_driver
-- estava sem EXECUTE pra anon/authenticated. Apliquei o GRANT abaixo, mas
-- depois percebi que o app JÁ NÃO USA MAIS essa função diretamente - desde
-- a migration 20261213_sessao_e_carteira.sql o cadastro passou a chamar
-- chegoja.register_driver_session (que só chama register_driver por dentro,
-- como SECURITY DEFINER - não precisa de GRANT próprio pra isso) e o login
-- usa chegoja.login_session. Conferi as duas e ambas já tinham EXECUTE
-- correto pra anon/authenticated. O mesmo vale pra pay_ride_with_coins: o
-- app usa pay_ride_with_coins_session agora (components/.../carteira), que
-- também já tinha o grant certo.
--
-- Ou seja: os 2 GRANTs abaixo são inofensivos (só destravam funções antigas
-- que ainda existem no banco mas não são mais chamadas pelo app atual) e
-- NÃO foram a causa real do bug. Mantive a migration só pra não deixar
-- "solto" algo que já rodei em produção, mas a causa real e a correção de
-- verdade estão documentadas em services/supabaseClient.ts (upload dos 3
-- documentos em paralelo em vez de sequencial) e components/LoginFlow.tsx
-- (timeout do cadastro subiu de 15s pra 60s) - ver commit que acompanha
-- este arquivo. Essa parte só entra em produção na próxima versão do app
-- publicada (é código do bundle, não do banco).
-- =================================================================================

GRANT EXECUTE ON FUNCTION chegoja.register_driver(
  text, text, text, text, text, text, text, text, text, text, text
) TO anon, authenticated;

GRANT EXECUTE ON FUNCTION chegoja.pay_ride_with_coins(
  uuid, numeric, integer
) TO anon, authenticated;
