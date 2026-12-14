// Leitura do token do Mapbox (Vercel/Vite)
// Se a variável existir (Produção), usa ela. Se não, usa o valor hardcoded (Desenvolvimento/Demo).
export const MAPBOX_TOKEN = (import.meta as any).env?.VITE_MAPBOX_TOKEN
    || 'pk.eyJ1IjoiaG9sYW5kYWNyYXQiLCJhIjoiY21xN2hmaWxlMDNnZDJxb2pvOHFtYzE2dCJ9.q5pgDjzi32wiGrHBZ6jCUw';

export interface GeocodeResult {
    address: string;
    lng: number;
    lat: number;
}

export interface DirectionsResult {
    geometry: GeoJSON.LineString;
    distanceMeters: number;
    durationSeconds: number;
}

export interface DirectionsStep {
    instruction: string;
    distanceMeters: number;
    maneuverType: string;
    endLocation: { lat: number; lng: number };
}

export interface DirectionsWithStepsResult extends DirectionsResult {
    steps: DirectionsStep[];
    boundsCoordinates: [number, number][];
}

// Busca de endereços e lugares (autocomplete)
// Raio (em graus, ~0,45° ≈ 50 km) da busca "perto de mim". O proximity do
// Mapbox é só uma preferência: com nomes comuns ("Igreja Batista", "Detran")
// ele trazia resultados de outros estados. Buscamos primeiro numa caixa em
// volta do cliente e só caímos para o Brasil inteiro se nada aparecer ali.
const NEARBY_BBOX_DEG = 0.45;

// Geocoding v5: bom para ruas e números ("Rua Juarez Távora 132").
async function searchAddresses(query: string, proximity?: [number, number], bbox?: string): Promise<GeocodeResult[]> {
    const params = new URLSearchParams({ access_token: MAPBOX_TOKEN, country: 'br', language: 'pt', limit: '5' });
    if (proximity) params.set('proximity', `${proximity[0]},${proximity[1]}`);
    if (bbox) params.set('bbox', bbox);
    try {
        const response = await fetch(`https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(query)}.json?${params.toString()}`);
        if (!response.ok) return [];
        const data = await response.json();
        return (data.features || []).map((feature: any) => ({
            address: feature.place_name as string,
            lng: feature.center[0] as number,
            lat: feature.center[1] as number,
        }));
    } catch {
        return [];
    }
}

// Search Box: conhece lugares pelo nome (Detran, farmácias, igrejas, UPA...),
// que o geocoding v5 quase não tem em cidades do interior.
async function searchPlaces(query: string, proximity?: [number, number], bbox?: string): Promise<GeocodeResult[]> {
    const params = new URLSearchParams({ access_token: MAPBOX_TOKEN, q: query, country: 'br', language: 'pt', limit: '6', auto_complete: 'true', types: 'poi,address,street,neighborhood,place' });
    if (proximity) params.set('proximity', `${proximity[0]},${proximity[1]}`);
    if (bbox) params.set('bbox', bbox);
    try {
        const response = await fetch(`https://api.mapbox.com/search/searchbox/v1/forward?${params.toString()}`);
        if (!response.ok) return [];
        const data = await response.json();
        return (data.features || [])
            .filter((f: any) => Array.isArray(f.geometry?.coordinates))
            .map((f: any) => {
                const p = f.properties || {};
                const place = p.full_address || p.place_formatted || '';
                return {
                    address: p.name && place && !place.startsWith(p.name) ? `${p.name}, ${place}` : (place || p.name || ''),
                    lng: f.geometry.coordinates[0] as number,
                    lat: f.geometry.coordinates[1] as number,
                };
            });
    } catch {
        return [];
    }
}

// Junta lugares + endereços, sem repetir o mesmo ponto/nome.
function mergeResults(lists: GeocodeResult[][]): GeocodeResult[] {
    const seen = new Set<string>();
    const out: GeocodeResult[] = [];
    for (const r of lists.flat()) {
        if (!r.address || !Number.isFinite(r.lat) || !Number.isFinite(r.lng)) continue;
        const key = r.address.split(',')[0].trim().toLowerCase();
        const near = out.some((o) => Math.abs(o.lat - r.lat) + Math.abs(o.lng - r.lng) < 0.0005 && o.address.split(',')[0].trim().toLowerCase() === key);
        if (near || seen.has(r.address)) continue;
        seen.add(r.address);
        out.push(r);
    }
    return out;
}

// Tira acentos e caixa para comparar "farmacia" com "Farmácia".
const normalize = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Primeiro o que tem no nome o que o cliente digitou (ex.: "DETRAN - Crateús"
// antes de "Detrás do posto"), depois o mais perto.
function rankResults(items: GeocodeResult[], query: string, proximity: [number, number]): GeocodeResult[] {
    const words = normalize(query).split(/\s+/).filter(Boolean);
    const matches = (r: GeocodeResult) => {
        const name = normalize(r.address.split(',')[0]);
        return words.every((w) => name.includes(w)) ? 0 : 1;
    };
    return sortByDistance(items, proximity)
        .map((r, i) => ({ r, i, m: matches(r) }))
        .sort((a, b) => a.m - b.m || a.i - b.i)
        .map((x) => x.r);
}

export async function geocodeForward(query: string, proximity?: [number, number]): Promise<GeocodeResult[]> {
    if (!query || query.trim().length < 3) return [];
    const q = query.trim();
    const hasProximity = !!proximity && Number.isFinite(proximity[0]) && Number.isFinite(proximity[1]);

    if (hasProximity) {
        const [lng, lat] = proximity!;
        const d = NEARBY_BBOX_DEG;
        const bbox = `${lng - d},${lat - d},${lng + d},${lat + d}`;
        const nearby = mergeResults(await Promise.all([searchPlaces(q, proximity, bbox), searchAddresses(q, proximity, bbox)]));
        if (nearby.length > 0) return rankResults(nearby, q, proximity!).slice(0, 6);
    }

    const all = mergeResults(await Promise.all([searchPlaces(q, proximity), searchAddresses(q, proximity)]));
    return (hasProximity ? rankResults(all, q, proximity!) : all).slice(0, 6);
}
// Distância aproximada (graus, com correção da longitude) - só para ordenar.
export function sortByDistance<T extends { lat: number; lng: number }>(items: T[], proximity: [number, number]): T[] {
    const [lng0, lat0] = proximity;
    const k = Math.cos((lat0 * Math.PI) / 180);
    const dist = (p: T) => Math.hypot((p.lng - lng0) * k, p.lat - lat0);
    return [...items].sort((a, b) => dist(a) - dist(b));
}

// Está a até ~50 km do ponto? (mesma caixa usada na busca "perto de mim")
export function isNearby(p: { lat: number; lng: number }, proximity: [number, number]): boolean {
    return Math.abs(p.lng - proximity[0]) <= NEARBY_BBOX_DEG && Math.abs(p.lat - proximity[1]) <= NEARBY_BBOX_DEG;
}

// Geocodificação reversa (coordenadas -> endereço)
export async function geocodeReverse(lng: number, lat: number): Promise<string | null> {
    const params = new URLSearchParams({
        access_token: MAPBOX_TOKEN,
        language: 'pt',
        limit: '1',
    });

    const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${lng},${lat}.json?${params.toString()}`;
    const response = await fetch(url);
    if (!response.ok) return null;

    const data = await response.json();
    const feature = data.features?.[0];
    const name: string | undefined = feature?.place_name;
    if (!name) return null;
    // Número "interpolado" é uma estimativa entre duas casas: melhor mostrar só
    // a rua do que um número errado.
    const estimated = ['interpolated', 'street'].includes(feature.properties?.accuracy);
    return estimated && feature.address ? name.replace(`${feature.text} ${feature.address}`, feature.text) : name;
}

// Rota entre dois pontos (distância, duração e geometria)
export async function getDirections(
    origin: [number, number],
    destination: [number, number]
): Promise<DirectionsResult | null> {
    const params = new URLSearchParams({
        access_token: MAPBOX_TOKEN,
        geometries: 'geojson',
        overview: 'full',
    });

    const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${origin[0]},${origin[1]};${destination[0]},${destination[1]}?${params.toString()}`;
    const response = await fetch(url);
    if (!response.ok) return null;

    const data = await response.json();
    const route = data.routes?.[0];
    if (!route) return null;

    return {
        geometry: route.geometry,
        distanceMeters: route.distance,
        durationSeconds: route.duration,
    };
}

// Rota com passo-a-passo (turn-by-turn), usada para navegação ativa
export async function getDirectionsWithSteps(
    origin: [number, number],
    destination: [number, number]
): Promise<DirectionsWithStepsResult | null> {
    const params = new URLSearchParams({
        access_token: MAPBOX_TOKEN,
        geometries: 'geojson',
        overview: 'full',
        steps: 'true',
        language: 'pt',
    });

    const url = `https://api.mapbox.com/directions/v5/mapbox/driving/${origin[0]},${origin[1]};${destination[0]},${destination[1]}?${params.toString()}`;
    const response = await fetch(url);
    if (!response.ok) return null;

    const data = await response.json();
    const route = data.routes?.[0];
    if (!route) return null;

    const steps: DirectionsStep[] = (route.legs?.[0]?.steps || []).map((s: any) => ({
        instruction: s.maneuver?.instruction || '',
        distanceMeters: s.distance || 0,
        maneuverType: s.maneuver?.type || '',
        endLocation: { lat: s.maneuver?.location?.[1], lng: s.maneuver?.location?.[0] },
    }));

    return {
        geometry: route.geometry,
        distanceMeters: route.distance,
        durationSeconds: route.duration,
        steps,
        boundsCoordinates: route.geometry.coordinates,
    };
}
