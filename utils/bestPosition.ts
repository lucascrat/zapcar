// Melhor leitura de GPS em poucos segundos.
//
// A primeira resposta do GPS costuma ser a pior (vem de antena/Wi-Fi, com
// centenas de metros de margem). Aqui acompanhamos as leituras por até
// `maxWaitMs` e ficamos com a mais precisa, parando antes se alguma chegar a
// `targetM` metros. Leituras intermediárias vão para `onProgress`, para a
// tela já mostrar algo enquanto a precisão melhora.
export function getBestPosition(opts: {
    targetM?: number;
    maxWaitMs?: number;
    onProgress?: (pos: GeolocationPosition) => void;
} = {}): Promise<GeolocationPosition> {
    const targetM = opts.targetM ?? 30;
    const maxWaitMs = opts.maxWaitMs ?? 8000;

    return new Promise((resolve, reject) => {
        if (!navigator.geolocation) { reject(new Error('Sem GPS')); return; }
        let best: GeolocationPosition | null = null;
        let done = false;
        let watchId: number | null = null;

        const finish = (err?: GeolocationPositionError) => {
            if (done) return;
            done = true;
            if (watchId !== null) navigator.geolocation.clearWatch(watchId);
            clearTimeout(timer);
            if (best) resolve(best); else reject(err || new Error('Sem leitura do GPS'));
        };
        const timer = setTimeout(() => finish(), maxWaitMs);

        watchId = navigator.geolocation.watchPosition(
            (pos) => {
                if (done) return;
                if (!best || (pos.coords.accuracy || 9999) < (best.coords.accuracy || 9999)) {
                    best = pos;
                    opts.onProgress?.(pos);
                }
                if ((pos.coords.accuracy || 9999) <= targetM) finish();
            },
            (err) => { if (err.code === 1 || best) finish(err); },
            { enableHighAccuracy: true, maximumAge: 0, timeout: maxWaitMs + 2000 },
        );
    });
}
