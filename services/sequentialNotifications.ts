/**
 * Sistema de Notificação Sequencial (rodízio de motoristas)
 *
 * O rodízio roda no SERVIDOR (migração 20261214_despacho_no_servidor.sql):
 *   - chegoja.dispatch_ride(id)          oferece a corrida ao motorista mais
 *                                        próximo disponível (raio de 15 km);
 *   - chegoja.reject_ride_offer(id, m)   recusa -> próximo na hora;
 *   - chegoja.dispatch_pending_rides()   pg_cron a cada 5 s: quem não respondeu
 *                                        em 30 s perde a vez, ciclo recomeça
 *                                        quando todos foram chamados, corrida
 *                                        sem motorista há 30 min é encerrada.
 * A push para o motorista sai do próprio banco (pg_net -> send-notification).
 *
 * Antes esse código rodava em JavaScript em todo celular aberto, inclusive de
 * clientes, para corridas dos outros. Aqui ficam só chamadas finas às RPCs.
 */

import { supabase } from './supabaseClient';

type DispatchResult = { ok?: boolean; reason?: string; driver_id?: string; distance_km?: number };

/**
 * Pede ao servidor para oferecer a corrida ao próximo motorista agora (usado
 * logo após criar a corrida, para não esperar o ciclo de 5 s).
 */
export const notifyNextDriver = async (rideId: string): Promise<{
    success: boolean;
    driver_id?: string;
    message?: string;
}> => {
    try {
        const { data, error } = await supabase.rpc('dispatch_ride', { p_ride_id: rideId });
        if (error) {
            console.warn('[Sequential] dispatch_ride falhou (o servidor tenta de novo em 5 s):', error);
            return { success: false, message: error.message };
        }
        const result = (data || {}) as DispatchResult;
        if (result.ok) {
            console.log(`[Sequential] Motorista ${result.driver_id} chamado (${result.distance_km} km)`);
        } else {
            console.log(`[Sequential] Sem motorista agora (${result.reason}) - o servidor continua tentando`);
        }
        return { success: !!result.ok, driver_id: result.driver_id, message: result.reason };
    } catch (error: any) {
        console.error('[Sequential] Exception:', error);
        return { success: false, message: error.message };
    }
};

/**
 * Aceitar corrida (motorista) - Versão sequencial
 */
export const acceptRideSequential = async (rideId: string, driverId: string): Promise<boolean> => {
    try {
        // Usar RPC atômica com SELECT FOR UPDATE para evitar race conditions
        const { data, error } = await supabase.rpc('atomic_accept_ride', {
            p_ride_id: rideId,
            p_driver_id: driverId
        });

        if (error) {
            console.error('[acceptRide] RPC error:', error);
            return false;
        }

        const result = data as { success: boolean; message: string };

        if (!result?.success) {
            console.warn(`[acceptRide] Falha atômica: ${result?.message || 'Corrida já aceita por outro motorista'}`);
            return false;
        }

        console.log(`[acceptRide] ✅ Ride ${rideId} accepted atomically by driver ${driverId}`);
        return true;
    } catch (error: any) {
        console.error('[acceptRide] Exception:', error);
        return false;
    }
};

/**
 * Rejeitar corrida (motorista): o servidor registra a recusa e já chama o
 * próximo motorista.
 */
export const rejectRideSequential = async (rideId: string, driverId: string): Promise<boolean> => {
    try {
        const { data, error } = await supabase.rpc('reject_ride_offer', { p_ride_id: rideId, p_driver_id: driverId });
        if (error) {
            console.error('[rejectRide] RPC error:', error);
            return false;
        }
        const result = (data || {}) as DispatchResult;
        // 'missing'/'not_searching' = a corrida já foi aceita/cancelada: a recusa não importa mais.
        return result.reason !== 'missing';
    } catch (error: any) {
        console.error('[rejectRide] Exception:', error);
        return false;
    }
};
