import React, { useState, useEffect } from 'react';
import { AppPaymentRequest, WalletTransaction } from '../../../types';
import {
    fetchPaymentRequests,
    updatePaymentRequestStatus,
    fetchAllWalletTransactions,
    adminForcePayout,
    checkPayoutStatus,
    fetchEfiBalance,
    fetchAppSettings
} from '../../../services/supabaseClient';
import { Card, Button, Badge } from '../../components/shared';
import { formatPixKeyForDisplay, getPixKeyTypeLabel } from '../../../utils/pixKey';

export const AdminWalletsView: React.FC = () => {
    const [requests, setRequests] = useState<AppPaymentRequest[]>([]);
    const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
    const [loading, setLoading] = useState(true);
    const [filter, setFilter] = useState<'all' | 'pending' | 'paid' | 'rejected'>('pending');
    const [processingId, setProcessingId] = useState<string | null>(null);
    const [efiBalance, setEfiBalance] = useState<{ total?: number; blocked?: number; error?: string } | null>(null);
    // Enquanto o Pix Envio da Efí não está liberado, o pagamento é manual: o
    // botão ⚡ (enviar pelo app) só aparece quando o admin liga o automático.
    const [autoPayoutOn, setAutoPayoutOn] = useState(false);

    useEffect(() => {
        loadData();
    }, []);

    const loadData = async () => {
        setLoading(true);
        try {
            const [reqs, txs] = await Promise.all([
                fetchPaymentRequests(),
                fetchAllWalletTransactions()
            ]);
            setRequests(reqs);
            setTransactions(txs as any);
            fetchAppSettings().then(s => setAutoPayoutOn(s.auto_payout_enabled === true)).catch(() => {});
            if (reqs.some(r => (r as any).efi_e2e_id)) fetchEfiBalance().then(setEfiBalance);

            // Saques que a Efí devolveu como EM_PROCESSAMENTO ficam 'pending' com
            // e2eId: consulta o status atual e, se já concluiu/recusou, o próprio
            // check_payout atualiza o pedido no banco - aí recarregamos.
            const processing = reqs.filter(r => r.status === 'pending' && r.type === 'driver_payout' && (r as any).efi_e2e_id);
            if (processing.length > 0) {
                const results = await Promise.all(processing.map(r => checkPayoutStatus(r.id)));
                if (results.some(s => s === 'paid' || s === 'rejected')) {
                    const fresh = await fetchPaymentRequests();
                    setRequests(fresh);
                }
            }
        } catch (error) {
            console.error("Erro ao carregar dados financeiros:", error);
        }
        setLoading(false);
    };

    const handleForcePayout = async (id: string) => {
        if (!window.confirm('Enviar o PIX deste saque agora, direto pela Efí?\nEssa ação transfere o dinheiro na hora.')) return;
        setProcessingId(id);
        try {
            const res = await adminForcePayout(id);
            if (res.ok) {
                alert(res.status === 'paid' ? 'PIX enviado! Saque pago.' : 'PIX em processamento - deve concluir em instantes.');
            } else {
                alert('Não foi possível enviar o PIX: ' + (res.message || 'erro desconhecido.'));
            }
            await loadData();
        } catch (error) {
            alert("Erro inesperado ao enviar o PIX.");
        }
        setProcessingId(null);
    };

    const handleStatusUpdate = async (id: string, status: 'paid' | 'rejected') => {
        const req = requests.find(r => r.id === id);
        let note = '';
        if (status === 'rejected') {
            note = prompt("Motivo da rejeição (o motorista vê isso):") || "";
            if (!note) return;
        } else {
            const chave = req ? formatPixKeyForDisplay(req.pix_key) : '';
            const ok = window.confirm(
                `Confirmar que você JÁ ENVIOU o PIX de R$ ${(req?.amount_money || 0).toFixed(2)}` +
                (chave ? ` para ${chave}` : '') + '?\n\n' +
                'O motorista vai receber a notificação "Saque pago". Só confirme depois de fazer a transferência.'
            );
            if (!ok) return;
        }

        setProcessingId(id);
        try {
            const success = await updatePaymentRequestStatus(id, status, note);
            if (success) {
                alert(status === 'paid'
                    ? 'Marcado como pago. O motorista foi notificado.'
                    : 'Saque rejeitado e valor estornado. O motorista foi notificado.');
                await loadData();
            } else {
                alert("Erro ao atualizar status.");
            }
        } catch (error) {
            alert("Erro inesperado.");
        }
        setProcessingId(null);
    };

    const filteredRequests = requests.filter(r => filter === 'all' || r.status === filter);

    const stats = {
        pending: requests.filter(r => r.status === 'pending').length,
        totalAmountPending: requests
            .filter(r => r.status === 'pending')
            .reduce((acc, r) => acc + (r.amount_money || 0), 0),
        paidToday: requests
            .filter(r => r.status === 'paid' && new Date(r.updated_at).toDateString() === new Date().toDateString())
            .reduce((acc, r) => acc + (r.amount_money || 0), 0)
    };

    if (loading) {
        return <div className="admin-loading">Carregando dados financeiros...</div>;
    }

    return (
        <div className="space-y-6">
            <div className="flex items-center justify-between">
                <div>
                    <h2 className="text-2xl font-bold text-white">Financeiro / Saques</h2>
                    <p className="text-sm text-gray-400 mt-1">Gerencie solicitações de pagamento e histórico</p>
                </div>
                <Button variant="secondary" onClick={loadData}>
                    <span className="material-icons">refresh</span>
                    Atualizar
                </Button>
            </div>

            {/* Saldo da conta Efí - é de lá que o PIX de saque sai. Sem saldo, o
                envio é aceito e depois volta como NAO_REALIZADO. */}
            {efiBalance && !efiBalance.error && (
                <div className={`rounded-lg border p-4 flex items-center justify-between ${(efiBalance.total || 0) <= 0
                    ? 'border-red-500/40 bg-red-500/10'
                    : 'border-white/10 bg-white/5'}`}>
                    <div className="flex items-center gap-3">
                        <span className={`material-icons ${(efiBalance.total || 0) <= 0 ? 'text-red-400' : 'text-green-400'}`}>
                            account_balance
                        </span>
                        <div>
                            <p className="text-sm font-semibold text-white">Saldo na conta Efí</p>
                            <p className="text-xs text-gray-400">
                                {(efiBalance.total || 0) <= 0
                                    ? 'Sem saldo o PIX de saque não sai - a Efí aceita e depois recusa.'
                                    : 'Disponível para pagar os saques automáticos.'}
                            </p>
                        </div>
                    </div>
                    <span className={`text-xl font-bold ${(efiBalance.total || 0) <= 0 ? 'text-red-400' : 'text-green-400'}`}>
                        R$ {(efiBalance.total || 0).toFixed(2)}
                    </span>
                </div>
            )}

            {/* Stats Summary */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <Card className="admin-stat-card">
                    <div className="flex flex-col">
                        <span className="text-gray-400 text-sm uppercase tracking-wider">Pendentes</span>
                        <span className="text-3xl font-bold text-yellow-500">{stats.pending}</span>
                    </div>
                    <span className="material-icons text-yellow-500/20" style={{ fontSize: '48px' }}>pending</span>
                </Card>
                <Card className="admin-stat-card">
                    <div className="flex flex-col">
                        <span className="text-gray-400 text-sm uppercase tracking-wider">Total Pendente</span>
                        <span className="text-3xl font-bold text-white">R$ {stats.totalAmountPending.toFixed(2)}</span>
                    </div>
                    <span className="material-icons text-blue-500/20" style={{ fontSize: '48px' }}>payments</span>
                </Card>
                <Card className="admin-stat-card">
                    <div className="flex flex-col">
                        <span className="text-gray-400 text-sm uppercase tracking-wider">Pago Hoje</span>
                        <span className="text-3xl font-bold text-green-500">R$ {stats.paidToday.toFixed(2)}</span>
                    </div>
                    <span className="material-icons text-green-500/20" style={{ fontSize: '48px' }}>check_circle</span>
                </Card>
            </div>

            <div className="grid grid-cols-1 2xl:grid-cols-3 gap-6">
                {/* Withdrawal Requests */}
                <div className="2xl:col-span-2 space-y-4">
                    <Card>
                        <div className="admin-card-header flex items-center justify-between">
                            <h3 className="admin-card-title">Solicitações de Saque</h3>
                            <div className="admin-tabs admin-tabs-sm">
                                <button
                                    className={`admin-tab ${filter === 'pending' ? 'active' : ''}`}
                                    onClick={() => setFilter('pending')}
                                >
                                    Pendentes
                                </button>
                                <button
                                    className={`admin-tab ${filter === 'paid' ? 'active' : ''}`}
                                    onClick={() => setFilter('paid')}
                                >
                                    Pagos
                                </button>
                                <button
                                    className={`admin-tab ${filter === 'rejected' ? 'active' : ''}`}
                                    onClick={() => setFilter('rejected')}
                                >
                                    Rejeitados
                                </button>
                                <button
                                    className={`admin-tab ${filter === 'all' ? 'active' : ''}`}
                                    onClick={() => setFilter('all')}
                                >
                                    Todos
                                </button>
                            </div>
                        </div>
                        <div className="admin-table-wrapper">
                            <table className="admin-table">
                                <thead>
                                    <tr>
                                        <th>Usuário</th>
                                        <th>Tipo</th>
                                        <th>Valor</th>
                                        <th>PIX</th>
                                        <th>Data</th>
                                        <th>Status</th>
                                        <th className="sticky right-0 bg-[#1f2c33]">Ações</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {filteredRequests.length === 0 ? (
                                        <tr>
                                            <td colSpan={7} className="text-center py-8 text-gray-500">
                                                Nenhuma solicitação encontrada
                                            </td>
                                        </tr>
                                    ) : (
                                        filteredRequests.map(req => (
                                            <tr key={req.id}>
                                                <td>
                                                    <div className="flex items-center gap-2">
                                                        <div className="admin-avatar-sm">
                                                            {req.user?.username?.charAt(0) || 'U'}
                                                        </div>
                                                        <div>
                                                            <div className="font-medium text-white">{req.user?.username || 'Desconhecido'}</div>
                                                            <div className="flex items-center gap-1">
                                                                <div className="text-xs text-gray-500 font-mono">{req.id.slice(0, 8)}...</div>
                                                                <button onClick={() => { navigator.clipboard.writeText(req.id); alert('ID Copiado!'); }} className="text-gray-600 hover:text-gray-400">
                                                                    <span className="material-icons" style={{ fontSize: '10px' }}>content_copy</span>
                                                                </button>
                                                            </div>
                                                        </div>
                                                    </div>
                                                </td>
                                                <td>
                                                    <Badge variant={req.type === 'driver_payout' ? 'info' : 'warning'}>
                                                        {req.type === 'driver_payout' ? 'Motorista' : 'Cliente'}
                                                    </Badge>
                                                </td>
                                                <td>
                                                    <div className="font-bold text-white">
                                                        R$ {(req.amount_money || 0).toFixed(2)}
                                                    </div>
                                                    {req.amount_coins > 0 && (
                                                        <div className="text-xs text-yellow-500">
                                                            {req.amount_coins} moedas
                                                        </div>
                                                    )}
                                                </td>
                                                <td>
                                                    <div
                                                        className="text-xs font-mono bg-gray-800 p-1 rounded border border-gray-700 max-w-[150px] truncate"
                                                        title={req.pix_key}
                                                    >
                                                        {formatPixKeyForDisplay(req.pix_key)}
                                                    </div>
                                                    <div className="text-[9px] text-gray-500 uppercase font-bold mt-0.5">
                                                        {getPixKeyTypeLabel(req.pix_key)}
                                                    </div>
                                                </td>
                                                <td>
                                                    <div className="text-xs">
                                                        {new Date(req.created_at).toLocaleDateString()}<br />
                                                        {new Date(req.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                    </div>
                                                </td>
                                                <td>
                                                    <div className="flex flex-col gap-1">
                                                        <Badge variant={
                                                            req.status === 'paid' ? 'success' :
                                                                req.status === 'pending' ? 'warning' : 'danger'
                                                        }>
                                                            {req.status === 'paid' ? 'Pago' :
                                                                req.status === 'pending' ? 'Pendente' : 'Rejeitado'}
                                                        </Badge>
                                                        {req.auto && (
                                                            <span className="text-[9px] px-1.5 py-0.5 rounded-full bg-blue-500/15 text-blue-400 font-bold uppercase w-fit">
                                                                Automático
                                                            </span>
                                                        )}
                                                        {req.status === 'pending' && (req as any).efi_e2e_id && (
                                                            <span className="text-[9px] text-blue-400">PIX em processamento</span>
                                                        )}
                                                        {req.payout_error && (
                                                            <span className="text-[9px] text-red-400 max-w-[120px] truncate" title={req.payout_error}>
                                                                {req.payout_error}
                                                            </span>
                                                        )}
                                                    </div>
                                                </td>
                                                <td className="sticky right-0 bg-[#1f2c33]">
                                                    {req.status === 'pending' && (
                                                        <div className="flex gap-2 items-center">
                                                            {autoPayoutOn && req.type === 'driver_payout' && (
                                                                <button
                                                                    className="admin-action-btn info"
                                                                    title="Enviar o PIX agora pela Efí (automático)"
                                                                    onClick={() => handleForcePayout(req.id)}
                                                                    disabled={!!processingId}
                                                                >
                                                                    <span className="material-icons">bolt</span>
                                                                </button>
                                                            )}
                                                            <button
                                                                className="px-2.5 py-1.5 rounded-lg bg-green-600 hover:bg-green-500 text-white text-xs font-bold flex items-center gap-1 disabled:opacity-50"
                                                                title="Já enviei o PIX na mão - confirmar e notificar o motorista"
                                                                onClick={() => handleStatusUpdate(req.id, 'paid')}
                                                                disabled={!!processingId}
                                                            >
                                                                <span className="material-icons" style={{ fontSize: 16 }}>check</span>
                                                                Já paguei
                                                            </button>
                                                            <button
                                                                className="admin-action-btn danger"
                                                                title="Rejeitar e estornar (o motorista é notificado com o motivo)"
                                                                onClick={() => handleStatusUpdate(req.id, 'rejected')}
                                                                disabled={!!processingId}
                                                            >
                                                                <span className="material-icons">close</span>
                                                            </button>
                                                        </div>
                                                    )}
                                                    {req.status !== 'pending' && req.admin_note && (
                                                        <div className="text-[10px] text-gray-500 italic max-w-[100px] truncate" title={req.admin_note}>
                                                            Obs: {req.admin_note}
                                                        </div>
                                                    )}
                                                </td>
                                            </tr>
                                        ))
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </Card>
                </div>

                {/* Recent Transactions */}
                <div className="space-y-4">
                    <Card>
                        <div className="admin-card-header">
                            <h3 className="admin-card-title">Últimas Transações</h3>
                        </div>
                        <div className="admin-card-body p-0">
                            <div className="divide-y divide-gray-800">
                                {transactions.slice(0, 15).map(tx => (
                                    <div key={tx.id} className="p-3 hover:bg-white/5 transition-colors">
                                        <div className="flex justify-between items-start mb-1">
                                            <span className="text-xs font-semibold text-white">
                                                {(tx as any).user?.username || 'Sistema'}
                                            </span>
                                            <div className="flex items-center gap-2">
                                                <span className="text-[10px] text-gray-500">
                                                    {new Date(tx.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                                                </span>
                                                <button onClick={() => { navigator.clipboard.writeText(tx.id); alert('ID Copiado!'); }} className="text-gray-600 hover:text-gray-400">
                                                    <span className="material-icons" style={{ fontSize: '10px' }}>content_copy</span>
                                                </button>
                                            </div>
                                        </div>
                                        <p className="text-[11px] text-gray-400 line-clamp-1">{tx.description}</p>
                                        <div className="flex justify-between items-center mt-1">
                                            <div className="flex gap-2">
                                                {tx.amount_money !== 0 && (
                                                    <span className={`text-[11px] font-bold ${tx.amount_money > 0 ? 'text-green-500' : 'text-red-500'}`}>
                                                        {tx.amount_money > 0 ? '+' : ''}R$ {tx.amount_money.toFixed(2)}
                                                    </span>
                                                )}
                                                {tx.amount_coins !== 0 && (
                                                    <span className={`text-[11px] font-bold ${tx.amount_coins > 0 ? 'text-yellow-500' : 'text-orange-500'}`}>
                                                        {tx.amount_coins > 0 ? '+' : ''}{tx.amount_coins} moedas
                                                    </span>
                                                )}
                                            </div>
                                            <span className="text-[9px] uppercase tracking-tighter text-gray-600 font-bold">{tx.type}</span>
                                        </div>
                                    </div>
                                ))}
                            </div>
                            <div className="p-3 text-center border-t border-gray-800">
                                <button className="text-xs text-primary hover:underline" onClick={() => loadData()}>
                                    Ver todas as transações
                                </button>
                            </div>
                        </div>
                    </Card>
                </div>
            </div>
        </div>
    );
};

export default AdminWalletsView;
