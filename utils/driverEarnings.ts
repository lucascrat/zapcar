import { Ride } from '../types';

/**
 * Separa o que o motorista ganhou nas corridas do que vem de cupons.
 *
 * - rides:   valor das corridas (o que o cliente pagou em dinheiro, PIX ou moedas).
 * - coupons: descontos de cupom usados pelos clientes. O app repõe ao motorista
 *            (a central lança o bônus na carteira).
 * - cash:    parte das corridas recebida em dinheiro, na mão.
 *
 * estimated_price já vem com o cupom descontado. Em corrida paga (em parte) com
 * moedas, final_price guarda só o que faltou em dinheiro; por isso o valor da
 * corrida é o estimated_price.
 */
export function summarizeRides(history: Ride[]) {
    let rides = 0;
    let coupons = 0;
    let cash = 0;
    let count = 0;

    history.forEach(ride => {
        if (ride.status !== 'finished') return;
        count += 1;
        rides += rideValue(ride);
        coupons += Number(ride.discount_amount || 0);
        if (ride.payment_method === 'cash') cash += Number(ride.final_price ?? ride.estimated_price ?? 0);
    });

    return { rides, coupons, cash, count };
}

export function rideValue(ride: Ride): number {
    const usedCoins = Number((ride as any).coins_used || 0) > 0;
    return Number((usedCoins ? ride.estimated_price : ride.final_price ?? ride.estimated_price) || 0);
}
