import React, { useState, useEffect } from 'react';
import { brl } from '../utils/format';
import { Ride, UserProfile } from '../types';
import { fetchDriverHistory } from '../services/supabaseClient';
import { summarizeRides, rideValue } from '../utils/driverEarnings';

export type DriverHistoryTab = 'rides' | 'coupons';

interface DriverHistoryProps {
    currentUser: UserProfile;
    initialTab?: DriverHistoryTab;
    onClose: () => void;
}

const PERIODS = [
    { key: 'today', label: 'Hoje' },
    { key: 'week', label: 'Semana' },
    { key: 'month', label: 'Mês' },
] as const;

export const DriverHistory: React.FC<DriverHistoryProps> = ({ currentUser, initialTab = 'rides', onClose }) => {
    const [tab, setTab] = useState<DriverHistoryTab>(initialTab);
    const [period, setPeriod] = useState<'today' | 'week' | 'month'>('today');
    const [rides, setRides] = useState<Ride[]>([]);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        let cancelled = false;
        const load = async () => {
            setLoading(true);
            const start = new Date();
            start.setHours(0, 0, 0, 0);
            if (period === 'week') {
                const day = start.getDay();
                start.setDate(start.getDate() - day + (day === 0 ? -6 : 1)); // semana começa na segunda
            } else if (period === 'month') {
                start.setDate(1);
            }
            const end = new Date();
            end.setHours(23, 59, 59, 999);

            const history = await fetchDriverHistory(currentUser.id, start, end);
            if (cancelled) return;
            setRides(history);
            setLoading(false);
        };
        load();
        return () => { cancelled = true; };
    }, [currentUser.id, period]);

    const summary = summarizeRides(rides);
    const couponRides = rides.filter(r => r.status === 'finished' && Number(r.discount_amount || 0) > 0);
    const list = tab === 'coupons' ? couponRides : rides;

    return (
        <div className="fixed inset-0 z-50 bg-slate-50 flex flex-col animate-fade-in">
            <div className="bg-white border-b border-slate-200 shrink-0">
                <div className="p-4 pb-2 flex items-center gap-4">
                    <button onClick={onClose} aria-label="Voltar" className="text-slate-600">
                        <span className="material-icons">arrow_back</span>
                    </button>
                    <h2 className="text-slate-900 font-bold text-lg">Meus ganhos</h2>
                </div>
                <div className="flex px-4">
                    {([['rides', 'Corridas'], ['coupons', 'Cupons']] as const).map(([key, label]) => (
                        <button
                            key={key}
                            onClick={() => setTab(key)}
                            className={`flex-1 py-3 text-sm font-bold border-b-2 transition ${tab === key
                                ? (key === 'coupons' ? 'border-amber-500 text-amber-600' : 'border-emerald-600 text-emerald-700')
                                : 'border-transparent text-slate-500'}`}
                        >
                            {label}
                        </button>
                    ))}
                </div>
            </div>

            <div className="p-4 pb-3 flex gap-2 shrink-0">
                {PERIODS.map(p => (
                    <button
                        key={p.key}
                        onClick={() => setPeriod(p.key)}
                        className={`flex-1 py-2 rounded-full text-sm font-bold transition ${period === p.key
                            ? 'bg-slate-800 text-white'
                            : 'bg-white text-slate-600 border border-slate-200'}`}
                    >
                        {p.label}
                    </button>
                ))}
            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar px-4 space-y-3 pb-24">
                {tab === 'rides' ? (
                    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4">
                        <p className="text-xs text-slate-500">Valor das suas corridas</p>
                        <p className="text-3xl font-black text-emerald-600">R$ {brl(summary.rides)}</p>
                        <div className="flex justify-between mt-3 pt-3 border-t border-slate-100 text-sm">
                            <span className="text-slate-500">{summary.count} corrida{summary.count !== 1 ? 's' : ''}</span>
                            <span className="text-slate-700">Em dinheiro: <b>R$ {brl(summary.cash)}</b></span>
                        </div>
                    </div>
                ) : (
                    <div className="bg-amber-50 rounded-2xl border border-amber-200 p-4">
                        <p className="text-xs text-amber-800">Cupons usados pelos seus clientes</p>
                        <p className="text-3xl font-black text-amber-600">R$ {brl(summary.coupons)}</p>
                        <p className="text-xs text-amber-800 mt-2">
                            {couponRides.length} corrida{couponRides.length !== 1 ? 's' : ''} com cupom. O app repõe esse valor:
                            a central lança o bônus na sua carteira.
                        </p>
                        <p className="text-sm text-slate-700 mt-3 pt-3 border-t border-amber-200">
                            Saldo atual da carteira: <b>R$ {brl(currentUser.financial_balance || 0)}</b>
                        </p>
                    </div>
                )}

                {loading ? (
                    <div className="text-center py-10 text-slate-500">
                        <span className="material-icons animate-spin text-3xl mb-2">refresh</span>
                        <p>Carregando...</p>
                    </div>
                ) : list.length === 0 ? (
                    <div className="text-center py-10 text-slate-400">
                        <span className="material-icons text-4xl mb-2">{tab === 'coupons' ? 'confirmation_number' : 'history'}</span>
                        <p>{tab === 'coupons' ? 'Nenhum cupom neste período.' : 'Nenhuma corrida neste período.'}</p>
                    </div>
                ) : (
                    list.map(ride => (
                        <div key={ride.id} className="bg-white shadow-sm p-3 rounded-xl border border-slate-200 flex flex-col gap-2">
                            <div className="flex justify-between items-start">
                                <div>
                                    <p className="text-xs text-slate-500">
                                        {new Date(ride.created_at || '').toLocaleDateString('pt-BR')} • {new Date(ride.created_at || '').toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                                    </p>
                                    <p className={`text-xs font-bold uppercase mt-1 ${ride.status === 'finished' ? 'text-emerald-600' : ride.status === 'cancelled' ? 'text-red-600' : 'text-sky-600'}`}>
                                        {ride.status === 'finished' ? 'Finalizada' : ride.status === 'cancelled' ? 'Cancelada' : 'Em andamento'}
                                    </p>
                                </div>
                                <div className="text-right">
                                    {tab === 'coupons' ? (
                                        <>
                                            <p className="text-amber-600 font-bold">+ R$ {brl(Number(ride.discount_amount))}</p>
                                            <p className="text-[11px] text-slate-500">corrida: R$ {brl(rideValue(ride))}</p>
                                        </>
                                    ) : (
                                        <>
                                            <p className="text-emerald-600 font-bold">R$ {brl(rideValue(ride))}</p>
                                            {Number(ride.discount_amount || 0) > 0 && (
                                                <p className="text-amber-600 text-xs font-bold">+ R$ {brl(Number(ride.discount_amount))} cupom</p>
                                            )}
                                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 uppercase">
                                                {ride.payment_method === 'cash' ? 'Dinheiro' : ride.payment_method === 'coins' ? 'Moedas' : 'App/Pix'}
                                            </span>
                                        </>
                                    )}
                                </div>
                            </div>

                            <div className="relative pl-4 border-l border-slate-300 space-y-2 mt-1">
                                <div>
                                    <div className="absolute -left-1.5 top-1 w-3 h-3 rounded-full bg-green-500"></div>
                                    <p className="text-xs text-slate-700 line-clamp-1">{ride.origin_address}</p>
                                </div>
                                <div>
                                    <div className="absolute -left-1.5 top-7 w-3 h-3 rounded-full bg-red-500"></div>
                                    <p className="text-xs text-slate-700 line-clamp-1">{ride.destination_address}</p>
                                </div>
                            </div>
                        </div>
                    ))
                )}
            </div>
        </div>
    );
};
