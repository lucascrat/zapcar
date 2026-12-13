// GPS nativo no Android.
//
// O WebView usa o GPS "de navegador" (navigator.geolocation): menos preciso,
// demora para fixar e o Android pausa quando o app vai para segundo plano.
// Aqui, no app nativo, trocamos navigator.geolocation pelo plugin oficial do
// Capacitor, que usa o Fused Location do Google Play Services (o mesmo GPS dos
// apps nativos). Como a troca é feita num lugar só, todas as telas que já usam
// navigator.geolocation passam a usar o GPS nativo sem mudar nada nelas.
//
// Para o motorista, há também o rastreamento em segundo plano: um serviço
// nativo com aviso fixo na barra ("você está online") que continua enviando a
// posição com a tela desligada ou com outro app aberto.
import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import { SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SCHEMA } from '../constants';
import { Geolocation } from '@capacitor/geolocation';
import type { BackgroundGeolocationPlugin, Location as BgLocation } from '@capacitor-community/background-geolocation';

const BackgroundGeolocation = registerPlugin<BackgroundGeolocationPlugin>('BackgroundGeolocation');

export const isNativeApp = () => Capacitor.isNativePlatform();

type Success = (pos: GeolocationPosition) => void;
type Failure = ((err: GeolocationPositionError) => void) | null | undefined;

function toPosition(p: { coords: any; timestamp: number }): GeolocationPosition {
    const c = p.coords || {};
    const coords = {
        latitude: c.latitude,
        longitude: c.longitude,
        accuracy: c.accuracy ?? 0,
        altitude: c.altitude ?? null,
        altitudeAccuracy: c.altitudeAccuracy ?? null,
        heading: Number.isFinite(c.heading) ? c.heading : null,
        speed: Number.isFinite(c.speed) ? c.speed : null,
        toJSON() { return { ...this }; },
    };
    return { coords, timestamp: p.timestamp || Date.now(), toJSON() { return { coords, timestamp: this.timestamp }; } } as unknown as GeolocationPosition;
}

function toError(e: any): GeolocationPositionError {
    const msg = String(e?.message || e || 'Erro no GPS');
    // 1 = permissão negada, 2 = indisponível (GPS desligado), 3 = tempo esgotado
    const code = /denied|permission/i.test(msg) ? 1 : /timeout|timed out/i.test(msg) ? 3 : 2;
    return { code, message: msg, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError;
}

function toOptions(o?: PositionOptions) {
    return {
        enableHighAccuracy: o?.enableHighAccuracy ?? true,
        timeout: o?.timeout ?? 20000,
        maximumAge: o?.maximumAge ?? 0,
    };
}

let installed = false;

// Troca navigator.geolocation pelo GPS nativo (só no app Android/iOS).
export function installNativeGeolocation() {
    if (installed || !isNativeApp() || typeof navigator === 'undefined') return;
    installed = true;

    let nextId = 1;
    const watches = new Map<number, Promise<string | null>>();

    const nativeGeo: Geolocation = {
        getCurrentPosition(success: Success, failure?: Failure, options?: PositionOptions) {
            Geolocation.getCurrentPosition(toOptions(options))
                .then((p) => success(toPosition(p)))
                .catch((e) => failure?.(toError(e)));
        },
        watchPosition(success: Success, failure?: Failure, options?: PositionOptions): number {
            const id = nextId++;
            const callbackId = Geolocation.watchPosition(toOptions(options), (p, err) => {
                if (err) failure?.(toError(err));
                else if (p) success(toPosition(p));
            }).catch((e) => {
                failure?.(toError(e));
                return null;
            });
            watches.set(id, callbackId);
            return id;
        },
        clearWatch(id: number) {
            const callbackId = watches.get(id);
            if (!callbackId) return;
            watches.delete(id);
            callbackId.then((cid) => { if (cid) Geolocation.clearWatch({ id: cid }); }).catch(() => { /* já parado */ });
        },
    };

    try {
        Object.defineProperty(navigator, 'geolocation', { value: nativeGeo, configurable: true });
        console.log('[GPS] Usando GPS nativo (Fused Location).');
    } catch (e) {
        console.warn('[GPS] Não foi possível trocar para o GPS nativo, usando o do navegador.', e);
    }
}

// ---------------------------------------------------------------------------
// Envio da posição por HTTP nativo
// ---------------------------------------------------------------------------
// Depois de ~5 min em segundo plano o Android estrangula as requisições feitas
// pelo WebView (fetch), e a posição parava de chegar ao servidor. O
// CapacitorHttp envia pela camada nativa, que não sofre isso.
export async function sendDriverLocationNative(userId: string, lat: number, lng: number): Promise<boolean> {
    try {
        const res = await CapacitorHttp.patch({
            url: `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}`,
            headers: {
                apikey: SUPABASE_ANON_KEY,
                Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
                'Content-Type': 'application/json',
                'Content-Profile': SUPABASE_SCHEMA,
                Prefer: 'return=minimal',
            },
            data: { lat, lng },
        });
        return res.status >= 200 && res.status < 300;
    } catch (e) {
        console.warn('[GPS] Falha ao enviar a posição:', e);
        return false;
    }
}

// ---------------------------------------------------------------------------
// Rastreamento do motorista em segundo plano
// ---------------------------------------------------------------------------
let bgWatcherId: string | null = null;
let bgStarting: Promise<void> | null = null;

export function isBackgroundTrackingActive() {
    return bgWatcherId !== null;
}

// Liga o serviço nativo com aviso fixo. onLocation recebe cada posição nova
// (inclusive com a tela desligada). Retorna false fora do app nativo.
export async function startDriverBackgroundTracking(onLocation: (lat: number, lng: number, extra: { accuracy?: number; speed?: number | null; bearing?: number | null }) => void): Promise<boolean> {
    if (!isNativeApp()) return false;
    if (bgWatcherId) return true;
    if (bgStarting) { await bgStarting; return bgWatcherId !== null; }

    bgStarting = (async () => {
        try {
            bgWatcherId = await BackgroundGeolocation.addWatcher(
                {
                    backgroundTitle: 'ChegoJá — você está online',
                    backgroundMessage: 'Recebendo corridas. Toque para abrir o app.',
                    requestPermissions: true,
                    stale: false,
                    // 0 = envia mesmo parado. Com filtro de distância, motorista
                    // esperando corrida no ponto não mandava posição e, após
                    // 5 min, era marcado offline pelo servidor. Quem recebe
                    // (App.tsx) já limita o envio a um a cada ~8 s.
                    distanceFilter: 0,
                },
                (location?: BgLocation, error?: any) => {
                    if (error) {
                        if (error.code === 'NOT_AUTHORIZED') {
                            console.warn('[GPS] Motorista negou a localização em segundo plano.');
                        } else {
                            console.warn('[GPS] Erro no rastreamento em segundo plano:', error);
                        }
                        return;
                    }
                    if (location && Number.isFinite(location.latitude) && Number.isFinite(location.longitude)) {
                        onLocation(location.latitude, location.longitude, {
                            accuracy: location.accuracy,
                            speed: location.speed,
                            bearing: location.bearing,
                        });
                    }
                }
            );
            console.log('[GPS] Rastreamento em segundo plano ligado.');
        } catch (e) {
            console.warn('[GPS] Não foi possível ligar o rastreamento em segundo plano:', e);
            bgWatcherId = null;
        } finally {
            bgStarting = null;
        }
    })();
    await bgStarting;
    return bgWatcherId !== null;
}

export async function stopDriverBackgroundTracking() {
    if (bgStarting) await bgStarting;
    if (!bgWatcherId) return;
    const id = bgWatcherId;
    bgWatcherId = null;
    try {
        await BackgroundGeolocation.removeWatcher({ id });
        console.log('[GPS] Rastreamento em segundo plano desligado.');
    } catch (e) {
        console.warn('[GPS] Falha ao desligar o rastreamento em segundo plano:', e);
    }
}

// Abre as configurações do app (para o motorista liberar "Permitir o tempo todo").
export function openAppSettings() {
    if (!isNativeApp()) return;
    BackgroundGeolocation.openSettings().catch(() => { /* ignore */ });
}
