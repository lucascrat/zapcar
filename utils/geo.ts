// Distância em linha reta (fórmula de Haversine), em km.
export function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
    const toRad = (d: number) => (d * Math.PI) / 180;
    const dLat = toRad(bLat - aLat);
    const dLng = toRad(bLng - aLng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Raio de atendimento: o motorista só recebe chamadas a até esta distância
// do ponto de partida. Igual ao do despacho no servidor (dispatch_ride).
export const DISPATCH_RADIUS_KM = 15;

// Padroniza o nome da cidade digitado no cadastro: tira espaços extras e a
// sigla do estado no fim ("Crateús CE", "Crateús - CE", "Crateús/CE").
export function cleanCityName(raw?: string | null): string {
    if (!raw) return '';
    let s = raw.replace(/\s+/g, ' ').trim();
    s = s.replace(/\s*[-/,]?\s*\b(AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)$/i, '').trim();
    return s
        .toLowerCase()
        .replace(/(^|\s)(\p{L})/gu, (_m, sp, ch) => sp + ch.toUpperCase())
        .replace(/\b(De|Da|Do|Das|Dos|E)\b/g, (w) => w.toLowerCase());
}

// Chave para agrupar a mesma cidade escrita de jeitos diferentes
// ("Crateús", "Crateus", "CRATEÚS CE").
export function cityKey(raw?: string | null): string {
    return cleanCityName(raw).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}
