// Motor de Distribución Automática y Equilibrada de Canchas.
// Calcula automáticamente cuántos partidos corresponden a cada cancha disponible
// (ej.: 23 partidos en 4 canchas -> 6, 6, 6 y 5 partidos) sin requerir carga manual de cupos,
// contemplando canchas activas/inactivas y partidos ya finalizados.

export const calculateTargetCourtQuotas = (totalMatches, courts = [], fixedLoadsByCourtId = new Map()) => {
    const activeCourts = (courts || []).filter(court => court.active !== false);
    const pool = activeCourts.length ? activeCourts : (courts || []);
    if (!pool.length) return [];

    const total = Math.max(0, Math.floor(Number(totalMatches) || 0));
    const fixedSum = pool.reduce((acc, court) => acc + Math.max(0, Number(fixedLoadsByCourtId.get(court.id) || 0)), 0);
    const movable = Math.max(0, total - fixedSum);

    const loads = pool.map(court => ({
        courtId: court.id,
        name: court.name,
        fixed: Math.max(0, Number(fixedLoadsByCourtId.get(court.id) || 0)),
        target: Math.max(0, Number(fixedLoadsByCourtId.get(court.id) || 0))
    }));

    for (let step = 0; step < movable; step += 1) {
        let bestIdx = 0;
        for (let idx = 1; idx < loads.length; idx += 1) {
            if (loads[idx].target < loads[bestIdx].target) {
                bestIdx = idx;
            }
        }
        loads[bestIdx].target += 1;
    }

    return loads;
};

// Ordena las canchas candidatas priorizando siempre la de menor carga acumulada,
// garantizando diferencia <= 1 en todo momento (ej. 23 partidos / 4 canchas -> 6, 6, 6 y 5).
export const rankCourtsForAssignment = (courts, currentLoads) => {
    return [...courts].sort((left, right) => {
        const loadL = Number(currentLoads.get(left.id) || 0);
        const loadR = Number(currentLoads.get(right.id) || 0);
        return loadL - loadR || String(left.name || '').localeCompare(String(right.name || ''), 'es', { numeric: true });
    });
};

// Genera un resumen legible de carga actual vs cuota ideal por cancha para mostrar en la interfaz.
export const summarizeCourtDistribution = (matches = [], courts = []) => {
    const activeCourts = (courts || []).filter(court => court.active !== false);
    const fixedMap = new Map();
    const actualMap = new Map((courts || []).map(court => [court.id, 0]));

    (matches || []).forEach(match => {
        const court = (courts || []).find(c => c.id === match.courtId || c.name === match.cancha);
        if (!court) return;
        actualMap.set(court.id, (actualMap.get(court.id) || 0) + 1);
        if (match.estado === 'finalizado') {
            fixedMap.set(court.id, (fixedMap.get(court.id) || 0) + 1);
        }
    });

    const quotas = calculateTargetCourtQuotas(matches.length, activeCourts, fixedMap);
    const quotaById = new Map(quotas.map(q => [q.courtId, q.target]));

    const items = (courts || []).map(court => ({
        courtId: court.id,
        name: court.name,
        active: court.active !== false,
        assigned: actualMap.get(court.id) || 0,
        target: court.active === false ? (fixedMap.get(court.id) || 0) : (quotaById.get(court.id) ?? 0)
    }));

    const activeCounts = items.filter(i => i.active).map(i => i.assigned);
    const difference = activeCounts.length ? Math.max(...activeCounts) - Math.min(...activeCounts) : 0;

    return {
        totalMatches: matches.length,
        activeCourtCount: activeCourts.length,
        totalCourtCount: courts.length,
        difference,
        balanced: difference <= 1,
        courts: items
    };
};

export const CourtDistributionEngine = {
    calculateTargetCourtQuotas,
    rankCourtsForAssignment,
    summarizeCourtDistribution
};
