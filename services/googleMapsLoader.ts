// Carrega o script do Google Maps JavaScript API uma única vez e decide,
// no boot do app, se o provedor de mapas/geocodificação será 'google' ou
// 'mapbox' (fallback automático caso o Google falhe/demore para carregar).
import { GOOGLE_MAPS_API_KEY } from '../constants';

export type MapProvider = 'google' | 'mapbox';

declare global {
    interface Window {
        __chegojaGmapsCallback__?: () => void;
        gm_authFailure?: () => void;
    }
}

let providerPromise: Promise<MapProvider> | null = null;

// O Google pode carregar o script e só depois recusar a chave (cobrança
// desativada, chave inválida ou restrita): nesse caso chama gm_authFailure e
// mostra "Esta página não carregou o Google Maps corretamente". Guardamos a
// falha por algumas horas para as próximas aberturas irem direto ao Mapbox,
// sem esperar o Google - e voltarem a tentar o Google depois desse prazo.
const GMAPS_FAIL_KEY = 'chegoja_gmaps_fail_until_v2';
const GMAPS_FAIL_TTL_MS = 6 * 60 * 60 * 1000;
// Tempo, depois do script carregar, para o Google confirmar a chave.
const GMAPS_AUTH_GRACE_MS = 3000;

function googleRecentlyFailed(): boolean {
    try {
        return Number(localStorage.getItem(GMAPS_FAIL_KEY) || 0) > Date.now();
    } catch {
        return false;
    }
}

function rememberGoogleFailure() {
    try {
        localStorage.setItem(GMAPS_FAIL_KEY, String(Date.now() + GMAPS_FAIL_TTL_MS));
    } catch { /* sem localStorage: só vale para esta abertura */ }
}

const GMAPS_ERROR_RE = /MapError|BillingNotEnabled|ApiNotActivated|InvalidKey|RefererNotAllowed|ApiTargetBlocked|ExpiredKey|MissingKey/i;

function probeGoogleMap(done: (ok: boolean) => void) {
    let failed = false;
    const origError = console.error;
    const origWarn = console.warn;
    const watch = (orig: (...a: any[]) => void) => (...args: any[]) => {
        if (args.some((a) => GMAPS_ERROR_RE.test(String(a)))) failed = true;
        orig.apply(console, args);
    };
    console.error = watch(origError);
    console.warn = watch(origWarn);
    const prevAuthFailure = window.gm_authFailure;
    window.gm_authFailure = () => { failed = true; };

    const div = document.createElement('div');
    div.style.cssText = 'position:fixed;left:-2000px;top:0;width:64px;height:64px;visibility:hidden;pointer-events:none;';
    document.body.appendChild(div);
    try {
        new google.maps.Map(div, { center: { lat: -3.73, lng: -38.52 }, zoom: 12, disableDefaultUI: true });
    } catch {
        failed = true;
    }

    setTimeout(() => {
        console.error = origError;
        console.warn = origWarn;
        window.gm_authFailure = prevAuthFailure;
        div.remove();
        done(!failed);
    }, GMAPS_AUTH_GRACE_MS);
}

export function initMapProvider(apiKey: string, timeoutMs = 8000): Promise<MapProvider> {
    if (providerPromise) return providerPromise;

    providerPromise = new Promise<MapProvider>((resolve) => {
        if (!apiKey) {
            resolve('mapbox');
            return;
        }

        if (googleRecentlyFailed()) {
            console.warn('[googleMapsLoader] Google Maps recusou a chave há pouco, usando Mapbox.');
            resolve('mapbox');
            return;
        }

        if (typeof window !== 'undefined' && (window as any).google?.maps?.places) {
            resolve('google');
            return;
        }

        let settled = false;
        const finish = (provider: MapProvider) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            resolve(provider);
        };

        const timeout = setTimeout(() => {
            console.warn('[googleMapsLoader] Timeout ao carregar Google Maps, usando Mapbox como fallback.');
            finish('mapbox');
        }, timeoutMs);

        window.gm_authFailure = () => {
            console.warn('[googleMapsLoader] Google Maps recusou a chave (cobrança/chave), usando Mapbox.');
            rememberGoogleFailure();
            finish('mapbox');
        };

        window.__chegojaGmapsCallback__ = () => {
            // Script carregou, mas o Google só valida a chave/cobrança quando um
            // mapa é criado - e, sem cobrança, só avisa no console
            // (BillingNotEnabledMapError), sem chamar gm_authFailure. Por isso
            // criamos um mapa de teste escondido e escutamos o console por um
            // instante antes de escolher o Google.
            clearTimeout(timeout);
            probeGoogleMap((ok) => {
                if (!ok) {
                    console.warn('[googleMapsLoader] Google Maps recusou o mapa de teste, usando Mapbox.');
                    rememberGoogleFailure();
                }
                finish(ok ? 'google' : 'mapbox');
            });
        };

        const script = document.createElement('script');
        script.async = true;
        script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&libraries=places&language=pt-BR&region=BR&loading=async&callback=__chegojaGmapsCallback__`;
        script.onerror = () => {
            console.warn('[googleMapsLoader] Erro ao carregar script do Google Maps, usando Mapbox como fallback.');
            finish('mapbox');
        };
        document.head.appendChild(script);
    });

    return providerPromise;
}

// Acesso defensivo para código que roda antes do boot chamar initMapProvider
// diretamente (não deveria acontecer normalmente, mas evita crash).
export function getMapProviderPromise(): Promise<MapProvider> {
    if (!providerPromise) {
        console.warn('[googleMapsLoader] getMapProviderPromise chamado antes de initMapProvider.');
        return initMapProvider(GOOGLE_MAPS_API_KEY);
    }
    return providerPromise;
}
