-- Chat: o app marca mensagens como lidas (markMessagesAsRead), mas o papel
-- anon/authenticated não tinha UPDATE em chegoja.messages - a chamada falhava e
-- os contadores de "não lidas" nunca zeravam. Libera só a coluna is_read.
grant update (is_read) on chegoja.messages to anon, authenticated;
