import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Message, UserProfile, UserRole } from '../types';
import { sendMessage, generateUUID, markMessagesAsRead, fetchMessages } from '../services/supabaseClient';

/** De quanto em quanto tempo a conversa aberta é conferida no banco (rede de segurança do tempo real). */
const CHAT_SYNC_MS = 4000;
import { soundService } from '../services/soundService';
import { sendNotification } from '../services/notificationSender';

interface ChatWindowProps {
  currentUser: UserProfile;
  chatPartner: UserProfile | null;
  messages: Message[];
  onSendMessage: (msg: Message) => void;
  onBack?: () => void;
}

export const ChatWindow: React.FC<ChatWindowProps> = ({ currentUser, chatPartner, messages, onSendMessage, onBack }) => {
  const [inputText, setInputText] = useState('');
  const [failedIds, setFailedIds] = useState<Set<string>>(new Set());
  const [sendingIds, setSendingIds] = useState<Set<string>>(new Set());
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const partnerId = chatPartner?.id;

  // Só as mensagens DESTA conversa, sem repetidas (tempo real + conferência
  // podem trazer a mesma), em ordem de envio.
  const conversation = useMemo(() => {
    if (!partnerId) return [];
    const byId = new Map<string, Message>();
    for (const m of messages) {
      const mine = m.sender_id === currentUser.id && m.receiver_id === partnerId;
      const theirs = m.sender_id === partnerId && m.receiver_id === currentUser.id;
      if (mine || theirs) byId.set(m.id, { ...byId.get(m.id), ...m });
    }
    return Array.from(byId.values()).sort((a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  }, [messages, partnerId, currentUser.id]);

  // Referência sempre atual para a conferência periódica não precisar reiniciar.
  const knownIdsRef = useRef<Set<string>>(new Set());
  knownIdsRef.current = new Set(conversation.map(m => m.id));
  const onSendRef = useRef(onSendMessage);
  onSendRef.current = onSendMessage;

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  useEffect(() => {
    scrollToBottom();
    // Mark messages as read if they are from the partner and unread
    if (partnerId && conversation.some(m => m.sender_id === partnerId && !m.is_read)) {
      markMessagesAsRead(currentUser.id, partnerId);
    }
  }, [conversation.length, partnerId, currentUser.id]);

  // Rede de segurança: com a conversa aberta, confere o banco a cada poucos
  // segundos e ao voltar para o app. Se o tempo real perder alguma mensagem
  // (conexão caiu, celular em segundo plano), ela aparece sem atualizar a página.
  useEffect(() => {
    if (!partnerId) return;
    let stopped = false;
    let busy = false;
    const sync = async () => {
      if (stopped || busy || document.visibilityState === 'hidden') return;
      busy = true;
      try {
        const list = await fetchMessages(currentUser.id, partnerId);
        if (stopped) return;
        for (const m of list) {
          if (!knownIdsRef.current.has(m.id)) {
            knownIdsRef.current.add(m.id);
            onSendRef.current(m);
          }
        }
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(sync, CHAT_SYNC_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') sync(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', sync);
    window.addEventListener('focus', sync);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', sync);
      window.removeEventListener('focus', sync);
    };
  }, [partnerId, currentUser.id]);

  const deliver = async (msg: Message) => {
    setSendingIds(prev => new Set(prev).add(msg.id));
    setFailedIds(prev => { const n = new Set(prev); n.delete(msg.id); return n; });
    let ok = false;
    try {
      ok = !!(await sendMessage(msg));
    } catch (e) {
      console.error("Failed to send message to DB", e);
    }
    setSendingIds(prev => { const n = new Set(prev); n.delete(msg.id); return n; });
    if (!ok) setFailedIds(prev => new Set(prev).add(msg.id));
    return ok;
  };

  const handleSendText = async () => {
    if (!inputText.trim() || !chatPartner) return;

    const textToSend = inputText.trim();

    const newMessage: Message = {
      id: generateUUID(),
      sender_id: currentUser.id,
      receiver_id: chatPartner.id,
      content: textToSend,
      media_type: 'text',
      created_at: new Date().toISOString(),
      is_read: false
    };

    onSendMessage(newMessage);
    soundService.playSent(); // Play Sound
    setInputText('');
    scrollToBottom();

    if (!(await deliver(newMessage))) return;

    // Notificação push (FCM) - garante que o destinatário veja a mensagem na
    // tela do celular (barra de notificações/tela bloqueada) mesmo com o app
    // minimizado ou fechado, igual às notificações de corrida/aprovação.
    const senderLabel = currentUser.role === UserRole.ADMIN ? 'Suporte ChegoJá' : (currentUser.username || 'Nova mensagem');
    sendNotification(
      senderLabel,
      textToSend.length > 120 ? `${textToSend.slice(0, 117)}...` : textToSend,
      'user',
      {
        targetUserId: chatPartner.id,
        sound: 'default',
        data: { type: 'chat_message', sender_id: currentUser.id }
      }
    ).catch(e => console.error('[ChatWindow] Falha ao enviar push da mensagem:', e));
  };

  if (!chatPartner) return null;

  return (
    <div className="flex-1 flex flex-col h-full bg-gray-50 relative max-h-screen">

      {/* HEADER */}
      <div className="bg-white px-4 py-3 flex items-center shadow-sm z-10 sticky top-0 border-b border-gray-200">
        {onBack && (
          <button
            onClick={onBack}
            className="mr-3 text-gray-600 hover:text-gray-900 transition-colors p-1"
          >
            <span className="material-icons text-2xl">arrow_back</span>
          </button>
        )}

        <div className="relative">
          <img src={chatPartner.avatar_url || 'https://via.placeholder.com/40'} className="w-10 h-10 rounded-full mr-3 object-cover shadow-sm border border-gray-100" alt="Avatar" />
        </div>
        <div className="flex flex-col flex-1">
          <h3 className="font-bold text-gray-900 text-[16px] leading-tight">{chatPartner.username}</h3>
          <span className="text-xs text-gray-500 font-medium">
            {chatPartner.role === UserRole.DRIVER
              ? `${chatPartner.vehicle_model || 'Veículo'} • ${chatPartner.vehicle_plate || ''}`
              : 'Passageiro'}
          </span>
        </div>
      </div>

      {/* MESSAGES AREA */}
      <div className="flex-1 overflow-y-auto p-4 bg-gray-50 scrollbar-thin flex flex-col gap-3">
        {conversation.map((msg) => {
          const isMe = msg.sender_id === currentUser.id;
          const failed = isMe && failedIds.has(msg.id);
          const sending = isMe && sendingIds.has(msg.id);

          return (
            <div key={msg.id} className={`flex w-full ${isMe ? 'justify-end' : 'justify-start'}`}>
              <div className={`max-w-[75%] px-4 py-2.5 rounded-2xl relative shadow-sm text-[15px]
                ${isMe
                  ? 'bg-black text-white rounded-tr-sm'
                  : 'bg-white text-gray-800 rounded-tl-sm border border-gray-100'
                }`}>

                {/* Mantendo renderização básica de mídia pra evitar erro em histórico antigo */}
                {msg.media_type === 'image' && msg.media_url && (
                  <img src={msg.media_url} alt="anexo" className="max-w-full rounded-lg mb-1" />
                )}

                {msg.content && <p className="leading-snug break-words">{msg.content}</p>}

                <span className={`text-[10px] mt-1 font-medium flex items-center justify-end gap-1 ${isMe ? 'text-gray-300' : 'text-gray-500'}`}>
                  <span className="opacity-60">{new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                  {isMe && !failed && (
                    <span className="material-icons text-[13px] leading-none opacity-80">
                      {sending ? 'schedule' : msg.is_read ? 'done_all' : 'done'}
                    </span>
                  )}
                </span>
              </div>
              {failed && (
                <button
                  onClick={() => deliver(msg)}
                  className="self-end ml-1 mb-1 text-[11px] font-bold text-red-600 flex items-center gap-0.5"
                >
                  <span className="material-icons text-sm">error</span>
                  Não enviada · tentar de novo
                </button>
              )}
            </div>
          );
        })}
        <div ref={messagesEndRef} className="h-2" />
      </div>

      {/* INPUT AREA */}
      <div className="p-3 bg-white border-t border-gray-200 justify-end items-end sticky bottom-0 z-10 w-full flex gap-2 pb-safe">
        <div className="flex-1 bg-gray-100 rounded-full flex items-center px-4 py-1.5 focus-within:ring-2 ring-black/10 transition-shadow">
          <input
            type="text"
            className="flex-1 bg-transparent border-none outline-none text-gray-900 placeholder-gray-500 py-2.5 text-[15px] w-full"
            placeholder="Digite sua mensagem..."
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSendText()}
          />
        </div>
        <button
          onClick={handleSendText}
          disabled={!inputText.trim()}
          className="w-12 h-12 rounded-full bg-black text-white flex items-center justify-center hover:bg-gray-800 disabled:opacity-40 disabled:hover:bg-black transition-all shadow-md shrink-0 active:scale-95"
        >
          <span className="material-icons ml-1 text-xl">send</span>
        </button>
      </div>

    </div>
  );
};
