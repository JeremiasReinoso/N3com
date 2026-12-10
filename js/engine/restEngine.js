// Motor de Descansos y Prohibición Global de Partidos Consecutivos.
// Evalúa simultáneamente todas las categorías y canchas del torneo para garantizar que:
// 1. Ningún equipo dispute dos encuentros superpuestos.
// 2. Ningún equipo dispute dos bloques consecutivos (siempre media al menos un bloque/partido intermedio).
// 3. Se respeten los bloques adicionales de descanso configurados por categoría.

export const minutesFromTimeStr = time => {
    const [hour, minute] = String(time || '').split(':').map(Number);
    return hour * 60 + minute;
};

export const matchTeamIds = match => [match?.equipoLocalId, match?.equipoVisitanteId].filter(Boolean);

export const teamsShareParticipant = (left, right) => {
    const leftIds = matchTeamIds(left);
    if (!leftIds.length) return false;
    const rightIds = matchTeamIds(right);
    return leftIds.some(id => rightIds.includes(id));
};

export const sharedTeamIds = (left, right) => {
    const rightSet = new Set(matchTeamIds(right));
    return matchTeamIds(left).filter(id => rightSet.has(id));
};

// Evalúa si ubicar `candidate` frente a los partidos ya `scheduled` viola cancha, simultaneidad,
// bloques consecutivos o descanso mínimo de categoría.
export const evaluateCandidateSlotIssues = (candidate, scheduled, settings, restByCategory = new Map()) => {
    const issues = { court: false, team: false, rest: false, consecutive: false };
    if (!candidate?.hora || !candidate?.fecha) return issues;

    const blockDuration = Number(settings?.blockDuration || settings?.duracionPartido || 30);
    const slotInterval = Number(settings?.slotInterval || blockDuration);
    const start = minutesFromTimeStr(candidate.hora);
    const end = start + blockDuration;
    const candidateRest = Math.max(0, Number(restByCategory.get(candidate.categoriaId) || 0));
    const candidateCourt = candidate.courtId || candidate.cancha;

    for (const other of scheduled) {
        if (other.id === candidate.id) continue;
        if (candidate.fecha !== other.fecha || !other.hora) continue;

        const otherStart = minutesFromTimeStr(other.hora);
        const otherEnd = otherStart + blockDuration;
        const overlaps = start < otherEnd && otherStart < end;
        const otherCourt = other.courtId || other.cancha;

        if (overlaps && candidateCourt && otherCourt && candidateCourt === otherCourt) {
            issues.court = true;
            continue;
        }
        if (overlaps && teamsShareParticipant(candidate, other)) {
            issues.team = true;
            continue;
        }
        if (!teamsShareParticipant(candidate, other)) continue;

        const distance = Math.abs(start - otherStart);
        const otherRest = Math.max(0, Number(restByCategory.get(other.categoriaId) || 0));
        const requiredRest = Math.max(candidateRest, otherRest);

        if (requiredRest > 0 && distance < slotInterval * (requiredRest + 1)) {
            issues.rest = true;
        }
        // Regla obligatoria universal: prohibido jugar dos bloques consecutivos aunque el descanso configurado sea 0.
        if (distance > 0 && distance <= slotInterval) {
            issues.consecutive = true;
        }
    }

    return issues;
};

export const isCandidateSlotValid = (candidate, scheduled, settings, restByCategory = new Map()) => (
    !Object.values(evaluateCandidateSlotIssues(candidate, scheduled, settings, restByCategory)).some(Boolean)
);

// Calcula una métrica de equidad de descanso para elegir el mejor bloque cuando hay varias opciones válidas.
// Premia descansos razonables y evita concentrar innecesariamente todos los partidos de un equipo pegados al mínimo.
export const scoreTeamRestBalance = (candidate, scheduled, settings) => {
    const blockDuration = Number(settings?.blockDuration || 30);
    const slotInterval = Number(settings?.slotInterval || blockDuration);
    const start = minutesFromTimeStr(candidate.hora);
    const ids = matchTeamIds(candidate);
    if (!ids.length) return 0;

    let minGapBlocks = Infinity;
    for (const other of scheduled) {
        if (other.id === candidate.id || other.fecha !== candidate.fecha || !other.hora) continue;
        if (!teamsShareParticipant(candidate, other)) continue;
        const gap = Math.abs(start - minutesFromTimeStr(other.hora)) / Math.max(1, slotInterval);
        if (gap < minGapBlocks) minGapBlocks = gap;
    }
    if (!Number.isFinite(minGapBlocks)) return 0;
    // Gap ideal entre 2 y 4 bloques; penaliza levemente distancias muy extremas o justo en el límite
    if (minGapBlocks >= 2 && minGapBlocks <= 4) return 2;
    if (minGapBlocks > 4 && minGapBlocks <= 7) return 1;
    return 0;
};

export const RestEngine = {
    minutesFromTimeStr,
    matchTeamIds,
    teamsShareParticipant,
    sharedTeamIds,
    evaluateCandidateSlotIssues,
    isCandidateSlotValid,
    scoreTeamRestBalance
};
