import React, { useState } from 'react';
import { deleteMyAccount } from '../services/supabaseClient';

interface DeleteAccountModalProps {
    isDriver?: boolean;
    onClose: () => void;
    /** Chamado depois que a conta foi excluída: deve sair do app. */
    onDeleted: () => void;
}

/** Tela de confirmação de "Excluir minha conta" (exigência do Google Play). */
export const DeleteAccountModal: React.FC<DeleteAccountModalProps> = ({ isDriver, onClose, onDeleted }) => {
    const [word, setWord] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [done, setDone] = useState(false);
    const ready = word.trim().toUpperCase() === 'EXCLUIR';

    const confirm = async () => {
        if (!ready || busy) return;
        setBusy(true);
        setError('');
        const res = await deleteMyAccount(word);
        setBusy(false);
        if (res.success) setDone(true);
        else setError(res.message);
    };

    return (
        <div className="fixed inset-0 z-[9999] bg-black/60 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={busy || done ? undefined : onClose}>
            <div
                className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))] max-h-[90vh] overflow-y-auto text-slate-800"
                onClick={e => e.stopPropagation()}
            >
                {done ? (
                    <div className="text-center py-4">
                        <span className="material-icons text-5xl text-green-600">check_circle</span>
                        <h2 className="text-xl font-extrabold mt-2">Conta excluída</h2>
                        <p className="text-sm text-slate-600 mt-2">
                            Seus dados pessoais foram apagados. Obrigado por ter usado o ChegoJá.
                        </p>
                        <button onClick={onDeleted} className="mt-6 w-full h-12 rounded-xl bg-slate-900 text-white font-bold">
                            Fechar
                        </button>
                    </div>
                ) : (
                    <>
                        <div className="flex items-center gap-3">
                            <span className="w-11 h-11 rounded-xl bg-red-50 text-red-600 flex items-center justify-center">
                                <span className="material-icons">delete_forever</span>
                            </span>
                            <h2 className="text-lg font-extrabold">Excluir minha conta</h2>
                        </div>

                        <p className="text-sm text-slate-600 mt-4">Isso não pode ser desfeito. Serão apagados:</p>
                        <ul className="text-sm text-slate-700 mt-2 space-y-1 list-disc pl-5">
                            <li>nome, telefone, e-mail, senha, CPF e chave PIX;</li>
                            <li>foto, endereço e localização;</li>
                            <li>mensagens do chat e do suporte;</li>
                            {isDriver && <li>dados do veículo e documentos enviados;</li>}
                            <li>moedas, cupons e cartelas de bingo.</li>
                        </ul>
                        <p className="text-xs text-slate-500 mt-3">
                            Por lei, guardamos por 5 anos o histórico de corridas e pagamentos, sem seus dados pessoais.{' '}
                            <a href="https://chegoja.app/excluir-conta" target="_blank" rel="noreferrer" className="text-green-700 font-semibold underline">
                                Saiba mais
                            </a>
                        </p>
                        {isDriver && (
                            <p className="text-xs text-amber-700 bg-amber-50 rounded-lg p-2 mt-3">
                                Faça o saque do seu saldo antes. Contas com saldo ou saque pendente não podem ser excluídas.
                            </p>
                        )}

                        <label className="block text-sm font-semibold mt-5">
                            Para confirmar, digite <span className="text-red-600">EXCLUIR</span>
                        </label>
                        <input
                            value={word}
                            onChange={e => setWord(e.target.value)}
                            autoCapitalize="characters"
                            autoComplete="off"
                            className="mt-2 w-full h-12 rounded-xl border border-slate-300 px-4 text-base bg-white text-slate-900 outline-none focus:border-red-500"
                            placeholder="EXCLUIR"
                        />

                        {error && <p className="text-sm text-red-600 mt-3">{error}</p>}

                        <div className="flex gap-3 mt-5">
                            <button onClick={onClose} disabled={busy} className="flex-1 h-12 rounded-xl border border-slate-300 font-bold text-slate-700">
                                Cancelar
                            </button>
                            <button
                                onClick={confirm}
                                disabled={!ready || busy}
                                className="flex-1 h-12 rounded-xl bg-red-600 text-white font-bold disabled:opacity-40"
                            >
                                {busy ? 'Excluindo...' : 'Excluir conta'}
                            </button>
                        </div>
                    </>
                )}
            </div>
        </div>
    );
};
