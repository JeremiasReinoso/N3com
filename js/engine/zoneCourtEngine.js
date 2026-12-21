// Motor de referencia de canchas por ZONA (independiente de la categoría).
//   Zona A → Cancha 1, Zona B → Cancha 2, Zona C → Cancha 3 … (cíclico si hay más zonas que canchas).
//   Interzonales (equipos de zonas reales distintas) → referencia repartida en orden de canchas (1, 2, 3 …).
//   Sub-zonas de 2.ª fase (Z1, Z2 …) → cancha de referencia por número de sub-zona.
//   Eliminatorias y partidos sin zona → sin preferencia inicial.
// La cancha devuelta actúa como criterio de referencia inicial para ordenar la asignación, nunca como
// bloqueo rígido: el motor de distribución reparte equitativamente entre TODAS las canchas disponibles.
// Módulo puro: no toca persistencia, resultados ni enfrentamientos.

const GROUP_PHASES = new Set(['ZONAS', 'LIGA']);

// Posición dinámica de una zona: "Zona A"/"A" → 0, "Zona 3" → 2; otros nombres → orden alfabético.
export const zoneOrderIndex = (zoneName, allZoneNames = []) => {
    const clean = String(zoneName || '').trim();
    const token = clean.match(/(?:^|\s)([A-Za-z]|\d+)$/)?.[1];
    if (token) {
        if (/^\d+$/.test(token)) return Math.max(0, Number(token) - 1);
        return token.toUpperCase().charCodeAt(0) - 65;
    }
    const sorted = [...new Set(allZoneNames.map(name => String(name || '').trim()))]
        .sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
    return Math.max(0, sorted.indexOf(clean));
};

// Un partido es interzonal si es de fase de grupos y las zonas REALES de ambos equipos difieren.
export const isInterzonalMatch = (match, teamsById) => {
    if (!GROUP_PHASES.has(match.phase || 'ZONAS')) return false;
    const local = teamsById.get(match.equipoLocalId);
    const visitante = teamsById.get(match.equipoVisitanteId);
    if (!local?.zonaId || !visitante?.zonaId) return false;
    return local.zonaId !== visitante.zonaId;
};

// Devuelve Map<matchId, court> solo para los partidos que tienen regla de cancha.
// `courts`: canchas activas en el orden configurado. `matches`: conjunto a programar.
export const buildZoneCourtAssignments = ({ matches = [], teams = [], zones = [], courts = [], categoryOrder = [] }) => {
    const result = new Map();
    if (!courts.length) return result;
    const teamsById = new Map(teams.map(team => [team.id, team]));
    const zonesById = new Map(zones.map(zone => [zone.id, zone]));
    const zoneNames = zones.map(zone => zone.nombre);
    const courtAt = index => courts[((index % courts.length) + courts.length) % courts.length];
    const catRank = id => { const i = categoryOrder.indexOf(id); return i < 0 ? 9999 : i; };

    const interzonals = [];
    matches.forEach(match => {
        const phase = match.phase || 'ZONAS';
        if (phase === 'ZONA_FINAL' && match.subZoneCode) {
            const n = Number(String(match.subZoneCode).replace(/\D/g, ''));
            if (n >= 1) result.set(match.id, courtAt(n - 1));
            return;
        }
        if (!GROUP_PHASES.has(phase)) return;
        if (isInterzonalMatch(match, teamsById)) { interzonals.push(match); return; }
        const local = teamsById.get(match.equipoLocalId);
        const zone = zonesById.get(local?.zonaId);
        if (zone) result.set(match.id, courtAt(zoneOrderIndex(zone.nombre, zoneNames)));
    });

    // El reparto de interzonales se reinicia en cada conjunto: 1.º → Cancha 1, 2.º → Cancha 2, …
    interzonals
        .sort((a, b) => catRank(a.categoriaId) - catRank(b.categoriaId)
            || Number(a.orden || Number.MAX_SAFE_INTEGER) - Number(b.orden || Number.MAX_SAFE_INTEGER)
            || String(a.id).localeCompare(String(b.id)))
        .forEach((match, index) => result.set(match.id, courtAt(index)));

    return result;
};

export const ZoneCourtEngine = { zoneOrderIndex, isInterzonalMatch, buildZoneCourtAssignments };
