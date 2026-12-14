
import React, { useState, useEffect, useRef } from 'react';
import { brl } from '../utils/format';
import { summarizeRides } from '../utils/driverEarnings';
import { UserProfile, AppSettings, DriverStatus, Message } from '../types';
import { fetchAppSettings, updateDriverStatus, fetchAdminContact, fetchMessages, subscribeToMessages, markMessagesAsRead, fetchOnlineDrivers, fetchDriverHistory, uploadFile, updateUserProfile } from '../services/supabaseClient';
import { acceptRideSequential, rejectRideSequential } from '../services/sequentialNotifications';
import { AdMobService } from '../services/adMobService';
import { AppMap } from './AppMap';
import { ChatWindow } from './ChatWindow';
import { DeleteAccountModal } from './DeleteAccountModal';
import { DriverHistory, DriverHistoryTab } from './DriverHistory';
import { DriverRewardsScreen } from './DriverRewardsScreen';
import { soundService } from '../services/soundService';
import { calculateCategoryPrice } from '../services/pricing';
import { useVehicleCategories } from '../src/contexts/VehicleCategoriesContext';

interface DriverDashboardProps {
    currentUser: UserProfile;
    onOpenProfile: (tab?: 'profile' | 'pix' | 'withdraw') => void;
    onOpenPlans: () => void;
    onOpenBingo: () => void;
    onOpenCalculator: () => void;
    onLogout: () => void;
    onUpdateUser: (user: UserProfile) => void;
}

export const DriverDashboard: React.FC<DriverDashboardProps> = ({
    currentUser,
    onOpenProfile,
    onOpenPlans,
    onOpenBingo,
    onOpenCalculator,
    onLogout,
    onUpdateUser
}) => {
    const [settings, setSettings] = useState<AppSettings | null>(null);
    const { categories: vehicleCategories, categoryAt } = useVehicleCategories();
    const [showMenu, setShowMenu] = useState(false);
    const [showDeleteAccount, setShowDeleteAccount] = useState(false);
    const [showChat, setShowChat] = useState(false);
    const [showHistory, setShowHistory] = useState(false);
    const [showRewards, setShowRewards] = useState(false);
    const [chatContact, setChatContact] = useState<UserProfile | null>(null);
    const [messages, setMessages] = useState<Message[]>([]);
    const [unreadChatCount, setUnreadChatCount] = useState(0);
    const showChatRef = useRef(false);
    useEffect(() => { showChatRef.current = showChat; }, [showChat]);

    // Bloqueio por falta de foto de perfil: perfil sem foto não pode usar o app.
    const [uploadingRequiredPhoto, setUploadingRequiredPhoto] = useState(false);
    const requiredPhotoInputRef = useRef<HTMLInputElement>(null);
    const missingProfilePhoto = !currentUser.avatar_url || currentUser.avatar_url.includes('ui-avatars.com');

    // Aviso de PIX não cadastrado (não bloqueia o app, só lembra 1x por sessão)
    const [showPixReminder, setShowPixReminder] = useState(false);
    useEffect(() => {
        if (!currentUser.pix_key && !missingProfilePhoto) {
            setShowPixReminder(true);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const handleRequiredPhotoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        setUploadingRequiredPhoto(true);
        try {
            const url = await uploadFile(file, 'images');
            if (!url) {
                alert('Erro ao enviar a foto. Tente novamente.');
                return;
            }
            const success = await updateUserProfile(currentUser.id, { avatar_url: url });
            if (success) {
                onUpdateUser({ ...currentUser, avatar_url: url });
            } else {
                alert('Erro ao salvar a foto. Tente novamente.');
            }
        } catch (err) {
            console.error('[RequiredPhoto] Erro:', err);
            alert('Erro ao enviar a foto. Tente novamente.');
        } finally {
            setUploadingRequiredPhoto(false);
        }
    };

    // Taximeter States
    const [taximeterActive, setTaximeterActive] = useState(false);
    const [taximeterRunning, setTaximeterRunning] = useState(false);
    const [elapsedTime, setElapsedTime] = useState(0);
    const [distance, setDistance] = useState(0);
    const [fare, setFare] = useState(0);
    const [lastPos, setLastPos] = useState<{ lat: number, lng: number } | null>(null);

    // GPS
    const [driverLocation, setDriverLocation] = useState<{ lat: number, lng: number } | null>(() =>
        currentUser.lat && currentUser.lng ? { lat: currentUser.lat, lng: currentUser.lng } : null
    );
    const [onlineDrivers, setOnlineDrivers] = useState<UserProfile[]>([]);

    const watchIdRef = useRef<number | null>(null);
    const timerRef = useRef<any>(null);
    const gpsRef = useRef<number | null>(null);

    // Day earnings (mock - would come from backend in production)
    const [historyTab, setHistoryTab] = useState<DriverHistoryTab>('rides');
    const [today, setToday] = useState({ rides: 0, coupons: 0 });
    // Taxímetro não gera corrida no banco: guarda o total do dia no aparelho.
    const taximeterKey = `chegoja_taximetro_${currentUser.id}_${new Date().toLocaleDateString('en-CA')}`;
    const [taximeterToday, setTaximeterToday] = useState(() => Number(localStorage.getItem(taximeterKey) || 0));

    useEffect(() => {
        const load = async () => {
            const start = new Date(); start.setHours(0, 0, 0, 0);
            const end = new Date(); end.setHours(23, 59, 59, 999);
            const summary = summarizeRides(await fetchDriverHistory(currentUser.id, start, end));
            setToday({ rides: summary.rides, coupons: summary.coupons });
        };
        load();
        const timer = setInterval(load, 30000);
        return () => clearInterval(timer);
    }, [currentUser.id]);

    useEffect(() => {
        fetchAppSettings().then(setSettings);
        let unsubChat: (() => void) | undefined;
        let gone = false;
        loadAdminContact().then(cleanup => { if (gone) cleanup?.(); else unsubChat = cleanup; });
        startGpsWatcher();
        fetchOnlineDrivers().then(drivers => {
            setOnlineDrivers(drivers.filter(d => d.id !== currentUser.id));
        });

        return () => {
            gone = true;
            if (gpsRef.current) navigator.geolocation.clearWatch(gpsRef.current);
            unsubChat?.();
        };
    }, []);

    // Abre o chat de suporte ao tocar na notificação push de nova mensagem
    // (disparado pelo pushService quando o usuário toca a notificação do sistema).
    useEffect(() => {
        const handleOpenChat = () => {
            setShowChat(true);
            setShowMenu(false);
            if (chatContact) markMessagesAsRead(currentUser.id, chatContact.id);
            setUnreadChatCount(0);
        };
        window.addEventListener('openChat', handleOpenChat);
        return () => window.removeEventListener('openChat', handleOpenChat);
    }, [chatContact, currentUser.id]);

    const [gpsError, setGpsError] = useState<string | null>(null);

    const startGpsWatcher = () => {
        if ('geolocation' in navigator) {
            gpsRef.current = navigator.geolocation.watchPosition(
                (pos) => {
                    setDriverLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude });
                    if (gpsError) setGpsError(null); // Limpar erro quando GPS funcionar
                },
                (err) => {
                    console.warn('[GPS] Erro:', err.code, err.message);
                    const errorMessages: Record<number, string> = {
                        1: 'Permissão de localização negada. Ative o GPS nas configurações.',
                        2: 'GPS indisponível. Verifique se o GPS está ativado.',
                        3: 'Tempo esgotado ao obter localização. Tente em área aberta.'
                    };
                    setGpsError(errorMessages[err.code] || 'Erro desconhecido no GPS.');
                    if (window.Android?.showToast) {
                        window.Android.showToast(errorMessages[err.code] || 'Erro no GPS');
                    }
                },
                { enableHighAccuracy: true, maximumAge: 5000 }
            );
        } else {
            setGpsError('Seu navegador não suporta geolocalização.');
        }
    };

    const loadAdminContact = async () => {
        const admin = await fetchAdminContact();
        if (admin) {
            setChatContact(admin);
            const msgs = await fetchMessages(currentUser.id, admin.id);
            setMessages(msgs);
            setUnreadChatCount(msgs.filter(m => m.receiver_id === currentUser.id && !m.is_read).length);

            // Notificação em tempo real: se o admin responder com o chat fechado,
            // o motorista precisa saber sem precisar abrir o menu pra checar.
            const seen = new Set(msgs.map(m => m.id));
            const sub = subscribeToMessages(currentUser.id, (newMsg) => {
                if (newMsg.sender_id !== admin.id && newMsg.receiver_id !== admin.id) return;

                // Atualização de mensagem já conhecida (ex.: lida): só atualiza, sem contar de novo.
                const isNew = !seen.has(newMsg.id);
                seen.add(newMsg.id);
                setMessages(prev => {
                    const i = prev.findIndex(m => m.id === newMsg.id);
                    if (i === -1) return [...prev, newMsg];
                    const copy = [...prev];
                    copy[i] = { ...copy[i], ...newMsg };
                    return copy;
                });

                const isReply = newMsg.receiver_id === currentUser.id;
                if (isReply && isNew) {
                    if (showChatRef.current) {
                        markMessagesAsRead(currentUser.id, admin.id);
                    } else {
                        setUnreadChatCount(prev => prev + 1);
                        soundService.playMessageAlert();
                    }
                }
            });

            return () => sub.unsubscribe();
        }
    };

    // Timer for Taximeter
    useEffect(() => {
        if (taximeterRunning) {
            timerRef.current = setInterval(() => {
                setElapsedTime(prev => prev + 1);
            }, 1000);
        } else {
            if (timerRef.current) clearInterval(timerRef.current);
        }
        return () => {
            if (timerRef.current) clearInterval(timerRef.current);
        };
    }, [taximeterRunning]);

    // GPS for Taximeter distance
    useEffect(() => {
        if (taximeterRunning && 'geolocation' in navigator) {
            watchIdRef.current = navigator.geolocation.watchPosition(
                (position) => {
                    const { latitude, longitude, speed } = position.coords;
                    if (lastPos) {
                        const dist = calculateDistance(lastPos.lat, lastPos.lng, latitude, longitude);
                        if ((speed && speed > 1) || dist > 0.010) {
                            setDistance(prev => prev + dist);
                        }
                    }
                    setLastPos({ lat: latitude, lng: longitude });
                },
                (err) => console.warn("GPS Error", err),
                { enableHighAccuracy: true, maximumAge: 0 }
            );
        } else {
            if (watchIdRef.current !== null) {
                navigator.geolocation.clearWatch(watchIdRef.current);
            }
            setLastPos(null);
        }
        return () => {
            if (watchIdRef.current !== null) navigator.geolocation.clearWatch(watchIdRef.current);
        };
    }, [taximeterRunning, lastPos]);

    // AdMob Banner Handling
    useEffect(() => {
        if (!taximeterActive) {
            AdMobService.showBanner();
        } else {
            AdMobService.hideBanner();
        }

        return () => {
            AdMobService.hideBanner();
        };
    }, [taximeterActive]);

    // Fare Calculation via services/pricing.ts (fonte única - ver comentário
    // em Taximeter.tsx sobre o bug que essa troca corrige).
    useEffect(() => {
        if (!settings) return;
        const category = categoryAt(currentUser.vehicle_type || 'car', currentUser.lat, currentUser.lng);
        if (!category) return;

        const timeInMin = elapsedTime / 60;
        const { price } = calculateCategoryPrice(category, distance, timeInMin, new Date(), {
            nightStartTime: settings.night_start_time,
            nightEndTime: settings.night_end_time,
            dawnStartTime: settings.dawn_start_time,
            dawnEndTime: settings.dawn_end_time,
        });
        setFare(price);
    }, [elapsedTime, distance, settings, currentUser.vehicle_type, vehicleCategories, categoryAt]);

    const calculateDistance = (lat1: number, lon1: number, lat2: number, lon2: number) => {
        const R = 6371;
        const dLat = (lat2 - lat1) * Math.PI / 180;
        const dLon = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return R * c;
    };

    const formatTime = (sec: number) => {
        const h = Math.floor(sec / 3600);
        const m = Math.floor((sec % 3600) / 60);
        const s = sec % 60;
        return `${h > 0 ? h + ':' : ''}${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
    };

    const handleStatusToggle = async () => {
        if (!currentUser.is_approved) return;
        const newStatus = currentUser.status === DriverStatus.AVAILABLE
            ? DriverStatus.BUSY
            : DriverStatus.AVAILABLE;

        const success = await updateDriverStatus(currentUser.id, newStatus);
        if (success) {
            const updated = { ...currentUser, status: newStatus };
            onUpdateUser(updated);

            // Banner visibility based on status
            if (newStatus === DriverStatus.AVAILABLE) {
                // When available/online, we might want to hide it to favor the map
                // but usually banners are kept unless in ride.
                // Keeping original logic that user had (hide when online, show when offline)
                AdMobService.hideBanner();
            } else {
                AdMobService.showBanner();
            }
        }
    };

    const handlePanicButton = async () => {
        // Tocar som de alerta
        soundService.playReceived();

        // Enviar alerta para a central via banco de dados
        try {
            const { supabase } = await import('../services/supabaseClient');
            await supabase.from('broadcasts').insert({
                title: 'ALERTA DE PÂNICO',
                message: `Motorista ${currentUser.username} acionou botão de pânico! Localização: ${driverLocation?.lat?.toFixed(6)}, ${driverLocation?.lng?.toFixed(6)}`,
                target_role: 'admin'
            });

            if (window.Android?.showToast) {
                window.Android.showToast('Alerta de pânico enviado para a central!');
            }
        } catch (err) {
            console.error('[Panic] Erro ao enviar alerta:', err);
            if (window.Android?.showToast) {
                window.Android.showToast('Erro ao enviar alerta. Ligue 190.');
            }
        }

        console.log('[PANIC] Botão de pânico acionado', {
            driver: currentUser.id,
            location: driverLocation,
            timestamp: new Date().toISOString()
        });
    };

    const handleStartTaximeter = () => {
        setTaximeterActive(true);
        setTaximeterRunning(true);
        setElapsedTime(0);
        setDistance(0);
        if (settings) {
            setFare(currentUser.vehicle_type === 'motorcycle' ? settings.moto_base_price : settings.car_base_price);
        }
    };

    const handleStopTaximeter = () => {
        setTaximeterRunning(false);
    };

    const handleFinishRide = () => {
        setTaximeterActive(false);
        setTaximeterRunning(false);
        const total = taximeterToday + fare;
        setTaximeterToday(total);
        localStorage.setItem(taximeterKey, String(total));
        setElapsedTime(0);
        setDistance(0);
        setFare(0);
    };

    const isOnline = currentUser.status === DriverStatus.AVAILABLE;

    return (
        <div className="h-[100dvh] w-full flex flex-col bg-slate-50 relative overflow-hidden">
            {/* BLOQUEIO: perfil sem foto de rosto não pode usar o app */}
            {missingProfilePhoto && (
                <div className="fixed inset-0 z-[500] bg-white flex flex-col items-center justify-center px-6 text-center">
                    <input
                        type="file"
                        ref={requiredPhotoInputRef}
                        className="hidden"
                        accept="image/*"
                        onChange={handleRequiredPhotoChange}
                    />
                    <div className="w-24 h-24 rounded-full bg-red-500/10 border-2 border-red-500/40 flex items-center justify-center mb-6">
                        <span className="material-icons text-red-400 text-5xl">no_accounts</span>
                    </div>
                    <h2 className="text-slate-900 text-xl font-black mb-2">Foto de perfil obrigatória</h2>
                    <p className="text-slate-600 text-sm max-w-xs mb-1">
                        Por favor, coloque sua foto do rosto. Perfis sem foto ficam bloqueados e não podem ficar online nem receber corridas.
                    </p>
                    <p className="text-gray-500 text-xs max-w-xs mb-8">
                        Escolha uma foto sua recente, com o rosto bem visível.
                    </p>
                    <button
                        onClick={() => requiredPhotoInputRef.current?.click()}
                        disabled={uploadingRequiredPhoto}
                        className="w-full max-w-xs h-14 bg-whatsapp-green text-black font-black uppercase tracking-wide rounded-2xl shadow-lg flex items-center justify-center gap-2 active:scale-95 transition disabled:opacity-60"
                    >
                        {uploadingRequiredPhoto ? (
                            <span className="w-5 h-5 border-2 border-black/30 border-t-black rounded-full animate-spin" />
                        ) : (
                            <>
                                <span className="material-icons">add_a_photo</span>
                                Enviar minha foto
                            </>
                        )}
                    </button>
                </div>
            )}

            {/* AVISO: PIX não cadastrado (não bloqueia, só lembra) */}
            {!missingProfilePhoto && showPixReminder && (
                <div className="fixed inset-0 z-[490] bg-black/80 flex items-center justify-center px-6">
                    <div className="w-full max-w-xs bg-white rounded-2xl p-6 text-center shadow-2xl">
                        <div className="w-16 h-16 rounded-full bg-teal-500/10 border-2 border-teal-500/40 flex items-center justify-center mx-auto mb-4">
                            <span className="material-icons text-teal-400 text-3xl">pix</span>
                        </div>
                        <h3 className="text-slate-900 font-black text-lg mb-2">Cadastre sua chave PIX</h3>
                        <p className="text-slate-600 text-sm mb-6">
                            Você ainda não tem uma chave PIX cadastrada. Cadastre agora para poder receber seus pagamentos e saques.
                        </p>
                        <button
                            onClick={() => { setShowPixReminder(false); onOpenProfile('pix'); }}
                            className="w-full h-12 bg-teal-500 text-white font-black uppercase tracking-wide rounded-xl active:scale-95 transition mb-2"
                        >
                            Cadastrar PIX
                        </button>
                        <button
                            onClick={() => setShowPixReminder(false)}
                            className="w-full h-10 text-gray-400 text-sm font-semibold"
                        >
                            Depois
                        </button>
                    </div>
                </div>
            )}

            {/* History Overlay */}
            {showHistory && (
                <DriverHistory
                    currentUser={currentUser} initialTab={historyTab}
                    onClose={() => setShowHistory(false)}
                />
            )}

            {/* Chat Overlay */}
            {showChat && chatContact && (
                <div className="absolute inset-0 z-[100] bg-slate-50">
                    <div className="h-full flex flex-col">
                        <div className="h-14 px-4 flex items-center gap-3 bg-white border-b border-slate-200 shrink-0">
                            <button onClick={() => setShowChat(false)} className="text-slate-600">
                                <span className="material-icons">arrow_back</span>
                            </button>
                            <img src={chatContact.avatar_url || 'https://via.placeholder.com/40'} className="w-10 h-10 rounded-full" />
                            <div>
                                <p className="text-slate-900 font-bold">{chatContact.username}</p>
                                <p className="text-xs text-slate-500">Suporte</p>
                            </div>
                        </div>
                        <div className="flex-1 overflow-hidden">
                            <ChatWindow
                                currentUser={currentUser}
                                chatPartner={chatContact}
                                messages={messages}
                                onSendMessage={(msg) => setMessages(p => [...p, msg])}
                            />
                        </div>
                    </div>
                </div>
            )}

            {/* Header - Earnings Display */}
            <div className="shrink-0 bg-white px-4 py-2.5 flex items-center justify-between border-b border-slate-200 shadow-sm z-20">
                <div className="flex items-center gap-3">
                    <div className="relative" onClick={() => onOpenProfile()}>
                        <img
                            src={currentUser.avatar_url || 'https://via.placeholder.com/40'}
                            className="w-11 h-11 rounded-full border-2 border-green-500/50 object-cover cursor-pointer"
                        />
                        <span className={`absolute -bottom-0.5 -right-0.5 w-4 h-4 rounded-full border-2 border-white ${isOnline ? 'bg-green-500' : 'bg-gray-500'}`}></span>
                    </div>
                    <div onClick={() => { setHistoryTab('rides'); setShowHistory(true); }}>
                        <p className="text-slate-500 text-[11px] font-semibold">Corridas hoje</p>
                        <p className="text-xl md:text-2xl font-black text-emerald-600">R$ {brl(today.rides + taximeterToday)}</p>
                    </div>
                    <div className="pl-3 border-l border-slate-200" onClick={() => { setHistoryTab('coupons'); setShowHistory(true); }}>
                        <p className="text-slate-500 text-[11px] font-semibold">Cupons hoje</p>
                        <p className="text-xl md:text-2xl font-black text-amber-600">R$ {brl(today.coupons)}</p>
                    </div>
                </div>
                <button
                    onClick={() => setShowMenu(!showMenu)}
                    className="relative w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center text-slate-700 active:scale-95 transition"
                >
                    <span className="material-icons">menu</span>
                    {unreadChatCount > 0 && (
                        <span className="absolute top-0 right-0 w-3 h-3 rounded-full bg-red-500 border-2 border-white animate-pulse"></span>
                    )}
                </button>
            </div>

            {/* Menu: painel de tela inteira. Cabeçalho e "Sair" fixos; o meio rola
                se a tela for pequena, então nada fica para fora. */}
            {showMenu && (
                <div className="fixed inset-0 z-[70] bg-slate-50 flex flex-col animate-fade-in">
                    <div className="shrink-0 bg-white border-b border-slate-200 px-4 py-3 flex items-center gap-3">
                        <img
                            src={currentUser.avatar_url || 'https://via.placeholder.com/56'}
                            className="w-12 h-12 rounded-full object-cover border border-slate-200"
                        />
                        <div className="flex-1 min-w-0">
                            <p className="text-slate-900 font-bold text-lg leading-tight truncate">{currentUser.username || 'Motorista'}</p>
                            <p className={`text-xs font-semibold flex items-center gap-1.5 ${isOnline ? 'text-emerald-600' : 'text-slate-500'}`}>
                                <span className={`w-2 h-2 rounded-full ${isOnline ? 'bg-emerald-500' : 'bg-slate-400'}`}></span>
                                {isOnline ? 'Disponível' : 'Offline'}
                            </p>
                        </div>
                        <button
                            onClick={() => setShowMenu(false)}
                            aria-label="Fechar menu"
                            className="w-10 h-10 rounded-full bg-slate-100 text-slate-600 flex items-center justify-center active:scale-95"
                        >
                            <span className="material-icons">close</span>
                        </button>
                    </div>

                    <div className="flex-1 min-h-0 overflow-y-auto p-4">
                        <div className="grid grid-cols-2 gap-3">
                            {([
                                {
                                    icon: 'chat', label: 'Suporte', tint: 'bg-emerald-50 text-emerald-600', badge: unreadChatCount,
                                    action: () => {
                                        setShowChat(true);
                                        if (chatContact) markMessagesAsRead(currentUser.id, chatContact.id);
                                        setUnreadChatCount(0);
                                    }
                                },
                                { icon: 'history', label: 'Meus ganhos', tint: 'bg-orange-50 text-orange-600', action: () => { setHistoryTab('rides'); setShowHistory(true); } },
                                { icon: 'account_balance_wallet', label: 'Meus dados e PIX', tint: 'bg-teal-50 text-teal-600', action: () => onOpenProfile() },
                                { icon: 'workspace_premium', label: 'Meus planos', tint: 'bg-amber-50 text-amber-600', action: () => onOpenPlans() },
                                { icon: 'calculate', label: 'Simular corrida', tint: 'bg-sky-50 text-sky-600', action: () => onOpenCalculator() },
                                { icon: 'emoji_events', label: 'Ranking', tint: 'bg-yellow-50 text-yellow-600', action: () => setShowRewards(true) },
                                { icon: 'casino', label: 'Bingo', tint: 'bg-pink-50 text-pink-600', action: () => onOpenBingo() },
                                { icon: 'notifications_active', label: 'Ativar sons', tint: 'bg-indigo-50 text-indigo-600', action: () => soundService.requestPermission() },
                            ] as { icon: string; label: string; tint: string; badge?: number; action: () => void }[]).map(item => (
                                <button
                                    key={item.label}
                                    onClick={() => { item.action(); setShowMenu(false); }}
                                    className="relative bg-white border border-slate-200 rounded-2xl p-4 flex flex-col items-start gap-3 text-left shadow-sm active:scale-[0.97] transition"
                                >
                                    <span className={`w-11 h-11 rounded-xl flex items-center justify-center ${item.tint}`}>
                                        <span className="material-icons">{item.icon}</span>
                                    </span>
                                    <span className="text-slate-800 font-semibold text-sm leading-tight">{item.label}</span>
                                    {!!item.badge && (
                                        <span className="absolute top-3 right-3 min-w-[20px] h-5 px-1 rounded-full bg-red-500 text-white text-[11px] font-bold flex items-center justify-center">
                                            {item.badge > 9 ? '9+' : item.badge}
                                        </span>
                                    )}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="shrink-0 bg-white border-t border-slate-200 p-3 pb-safe">
                        <button
                            onClick={onLogout}
                            className="w-full h-12 rounded-xl text-red-600 font-semibold text-sm flex items-center justify-center gap-2 active:bg-red-50"
                        >
                            <span className="material-icons text-lg">logout</span>
                            Sair da conta
                        </button>
                        <button
                            onClick={() => { setShowMenu(false); setShowDeleteAccount(true); }}
                            className="w-full h-9 rounded-xl text-slate-400 font-medium text-xs flex items-center justify-center gap-1 active:bg-slate-50"
                        >
                            <span className="material-icons text-sm">delete_forever</span>
                            Excluir minha conta
                        </button>
                    </div>
                </div>
            )}

            {showDeleteAccount && (
                <DeleteAccountModal isDriver onClose={() => setShowDeleteAccount(false)} onDeleted={onLogout} />
            )}

            {/* Map */}
            <div className="flex-1 relative">
                <AppMap
                    drivers={onlineDrivers}
                    userLocation={driverLocation || undefined}
                    followCamera={true}
                    settings={settings}
                    userVehicleType={currentUser.vehicle_type}
                />

                {/* Floating Status Toggle */}
                <div className="absolute bottom-10 left-1/2 -translate-x-1/2 z-10 whitespace-nowrap">
                    <button
                        onClick={handleStatusToggle}
                        disabled={!currentUser.is_approved}
                        className={`px-4 md:px-6 py-2 md:py-2.5 rounded-full text-sm font-bold shadow-xl transition-all flex items-center gap-2 ${!currentUser.is_approved
                            ? 'bg-gray-600 text-gray-400 cursor-not-allowed'
                            : isOnline
                                ? 'bg-green-500 text-white hover:bg-green-400'
                                : 'bg-white text-slate-700 border border-slate-200'
                            }`}
                    >
                        <span className={`w-2.5 h-2.5 rounded-full ${isOnline ? 'bg-white animate-pulse' : 'bg-slate-400'}`}></span>
                        {isOnline ? 'Você está Online' : 'Você está Offline'}
                    </button>
                </div>

                {/* Panic Button - Always visible, but quiet until pressed */}
                <button
                    onClick={handlePanicButton}
                    className="absolute top-3 md:top-4 right-3 md:right-4 z-10 w-11 h-11 md:w-12 md:h-12 rounded-full bg-white text-red-600 border border-slate-200 active:bg-red-600 active:text-white shadow-lg flex items-center justify-center active:scale-95 transition-colors"
                    title="Botão do Pânico"
                >
                    <span className="material-icons text-lg md:text-xl">warning</span>
                </button>

                {/* Taximeter FAB - Start Ride */}
                {!taximeterActive && (
                    <div className="absolute bottom-32 right-4 z-[40] flex flex-col items-center gap-2">
                        <span className={`text-[10px] font-black px-2 py-0.5 rounded-full uppercase tracking-tighter ${isOnline ? 'bg-accent-500 text-accent-ink' : 'bg-white text-slate-500 shadow'}`}>
                            Taxímetro
                        </span>
                        <button
                            onClick={handleStartTaximeter}
                            disabled={!isOnline}
                            className={`w-16 h-16 rounded-2xl flex items-center justify-center shadow-[0_10px_30px_rgba(0,0,0,0.5)] transition-all active:scale-90 ${isOnline
                                ? 'bg-gradient-to-br from-accent-600 to-accent-500 text-white border border-white/20'
                                : 'bg-white text-slate-300 cursor-not-allowed border border-slate-200'
                                }`}
                        >
                            <span className="material-icons text-3xl">local_taxi</span>
                        </button>
                    </div>
                )}
            </div>

            {/* Taximeter Section - Aggressively tightened for small screens */}
            {taximeterActive ? (
                <div className="shrink-0 bg-white border-t border-slate-200 p-2 pb-safe z-[50] shadow-[0_-8px_24px_rgba(15,23,42,0.08)]">
                    <div className="bg-slate-50 rounded-xl border border-slate-200 overflow-hidden mb-2">
                        <div className="bg-accent-50 py-1 flex justify-center border-b border-slate-200">
                            <span className="text-[9px] text-accent-600 uppercase tracking-widest font-black flex items-center gap-1">
                                <span className="material-icons text-[10px] text-yellow-500 animate-pulse">local_taxi</span>
                                Taxímetro Ativo
                            </span>
                        </div>

                        <div className="p-3 text-center">
                            <p className="text-gray-500 text-[8px] uppercase tracking-widest font-bold mb-0.5">Valor da Corrida</p>
                            <div className="flex items-center justify-center gap-1.5">
                                <span className="text-green-500 text-xl font-black">R$</span>
                                <span className="text-4xl font-black text-slate-900 tracking-tighter">
                                    {fare.toFixed(2)}
                                </span>
                            </div>

                            <div className="flex justify-center gap-6 mt-2 pt-2 border-t border-slate-200">
                                <div className="flex flex-col items-center">
                                    <p className="text-gray-500 text-[8px] uppercase font-black tracking-widest">KM</p>
                                    <p className="text-lg text-teal-600 font-black">{distance.toFixed(2)}</p>
                                </div>
                                <div className="bg-slate-200 h-8 w-[1px]"></div>
                                <div className="flex flex-col items-center">
                                    <p className="text-gray-500 text-[8px] uppercase font-black tracking-widest">Tempo</p>
                                    <p className="text-lg text-amber-600 font-black">{formatTime(elapsedTime)}</p>
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Taximeter Controls - Smaller Buttons */}
                    <div className="flex gap-2">
                        {taximeterRunning ? (
                            <button
                                onClick={handleStopTaximeter}
                                className="flex-1 bg-yellow-500 text-black font-black py-3 rounded-xl flex items-center justify-center gap-2 shadow-xl active:scale-95 transition text-xs uppercase tracking-widest"
                            >
                                <span className="material-icons text-lg">pause</span>
                                Pausar
                            </button>
                        ) : (
                            <button
                                onClick={() => setTaximeterRunning(true)}
                                className="flex-1 bg-green-500 text-white font-black py-3 rounded-xl flex items-center justify-center gap-2 shadow-xl active:scale-95 transition text-xs uppercase tracking-widest"
                            >
                                <span className="material-icons text-lg">play_arrow</span>
                                Iniciar
                            </button>
                        )}
                        <button
                            onClick={handleFinishRide}
                            className="flex-1 bg-accent-500 text-accent-ink font-black py-3 rounded-xl flex items-center justify-center gap-2 shadow-xl active:scale-95 transition text-xs uppercase tracking-widest"
                        >
                            <span className="material-icons text-lg">check_circle</span>
                            Finalizar
                        </button>
                    </div>
                </div>
            ) : (
                /* Empty space for AdMob Banner at the bottom */
                <div className={`shrink-0 pb-safe z-10 ${isOnline ? '' : 'h-[50px]'}`}>
                    {/* The banner will be positioned here by AdMobService.showBanner */}
                </div>
            )}

            {/* ── Tela de Premiações ────────────────────────── */}
            {showRewards && (
                <DriverRewardsScreen
                    currentUser={currentUser}
                    onClose={() => setShowRewards(false)}
                />
            )}
        </div>
    );
};

// ========================================
// 🆕 FUNÇÕES AUXILIARES PARA SISTEMA SEQUENCIAL
// ========================================

/**
 * Aceitar corrida usando sistema sequencial
 * Use esta função quando o motorista aceitar uma corrida
 */
export const handleAcceptRideSequential = async (
    rideId: string,
    driverId: string,
    onSuccess?: () => void,
    onError?: (error: string) => void
): Promise<boolean> => {
    try {
        console.log(`[DriverDashboard] Motorista ${driverId} aceitando corrida ${rideId}`);

        const success = await acceptRideSequential(rideId, driverId);

        if (success) {
            console.log('[DriverDashboard] ✅ Corrida aceita com sucesso!');
            soundService.playSent(); // Som de sucesso
            onSuccess?.();
            return true;
        } else {
            console.error('[DriverDashboard] ❌ Falha ao aceitar corrida');
            onError?.('Não foi possível aceitar a corrida. Outro motorista pode tê-la aceitado.');
            return false;
        }
    } catch (error: any) {
        console.error('[DriverDashboard] Exception ao aceitar:', error);
        onError?.(error.message || 'Erro desconhecido');
        return false;
    }
};

/**
 * Rejeitar corrida usando sistema sequencial
 * Próximo motorista será notificado automaticamente
 */
export const handleRejectRideSequential = async (
    rideId: string,
    driverId: string,
    onSuccess?: () => void,
    onError?: (error: string) => void
): Promise<boolean> => {
    try {
        console.log(`[DriverDashboard] Motorista ${driverId} rejeitando corrida ${rideId}`);

        const success = await rejectRideSequential(rideId, driverId);

        if (success) {
            console.log('[DriverDashboard] ✅ Corrida rejeitada. Próximo motorista será notificado.');
            soundService.stopRingtone(); // Som de recusa (para toque)
            onSuccess?.();
            return true;
        } else {
            console.error('[DriverDashboard] ❌ Falha ao rejeitar corrida');
            onError?.('Não foi possível rejeitar a corrida.');
            return false;
        }
    } catch (error: any) {
        console.error('[DriverDashboard] Exception ao rejeitar:', error);
        onError?.(error.message || 'Erro desconhecido');
        return false;
    }
};
