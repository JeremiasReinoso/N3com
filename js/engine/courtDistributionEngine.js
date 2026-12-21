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

// Ordena las canchas candidatas combinando equilibrio estricto de cuotas con la cancha de referencia
// por zona. Ninguna cancha supera su cuota ideal mientras otra cancha disponible esté por debajo de la suya,
// garantizando diferencia <= 1 (ej. 37 partidos / 5 canchas -> 8, 8, 7, 7 y 7) y uso de todas las canchas.
export const rankCourtsForAssignment = (courts, currentLoads, targetQuotaMap = null, preferredCourtId = null) => {
    if (!Array.isArray(courts) || courts.length <= 1) return [...(courts || [])];
    const getLoad = court => Number(currentLoads?.get(court.id) || 0);
    const getTarget = court => (targetQuotaMap && targetQuotaMap.has(court.id))
        ? Number(targetQuotaMap.get(court.id))
        : Infinity;
    const minLoad = Math.min(...courts.map(getLoad));

    return [...courts].sort((left, right) => {
        const loadL = getLoad(left);
        const loadR = getLoad(right);
        const underL = loadL < getTarget(left);
        const underR = loadR < getTarget(right);

        // 1. Priorizar siempre las canchas que todavía no alcanzaron su cuota objetivo.
        if (underL !== underR) return underL ? -1 : 1;

        // 2. Si ambas están bajo su cuota, respetar la cancha de referencia de la zona siempre que
        //    no se adelante en más de 1 partido respecto de la cancha menos utilizada.
        if (preferredCourtId && underL && underR) {
            const prefL = left.id === preferredCourtId && loadL <= minLoad + 1;
            const prefR = right.id === preferredCourtId && loadR <= minLoad + 1;
            if (prefL !== prefR) return prefL ? -1 : 1;
        }

        // 3. Menor carga acumulada; a igualdad de carga, cancha de referencia de la zona y orden natural.
        if (loadL !== loadR) return loadL - loadR;
        if (preferredCourtId) {
            const isPrefL = left.id === preferredCourtId;
            const isPrefR = right.id === preferredCourtId;
            if (isPrefL !== isPrefR) return isPrefL ? -1 : 1;
        }
        return String(left.name || '').localeCompare(String(right.name || ''), 'es', { numeric: true });
    });
};

const minutesFromClock = time => {
    const [hour, minute] = String(time || '00:00').split(':').map(Number);
    return hour * 60 + minute;
};

const fixtureOrderCompare = (left, right) => String(left.fecha || '9999-99-99').localeCompare(String(right.fecha || '9999-99-99'))
    || String(left.hora || '99:99').localeCompare(String(right.hora || '99:99'))
    || String(left.cancha || '').localeCompare(String(right.cancha || ''), 'es', { numeric: true })
    || Number(left.orden || Number.MAX_SAFE_INTEGER) - Number(right.orden || Number.MAX_SAFE_INTEGER);

const countAdjacentSameCategory = matches => {
    const ordered = [...matches].filter(m => m.fecha && m.hora).sort(fixtureOrderCompare);
    let repeats = 0;
    for (let i = 1; i < ordered.length; i += 1) {
        if (ordered[i - 1].categoriaId && ordered[i - 1].categoriaId === ordered[i].categoriaId) {
            repeats += 1;
        }
    }
    return repeats;
};

// Rebalancea únicamente la asignación de canchas conservando intactos fecha, hora, equipos y descansos.
// Paso A: garantiza diferencia <= 1 (o la mínima permitida por partidos finalizados) mediante traslados
//         en el mismo bloque horario (1 o 2 pasos) hacia canchas subutilizadas libres en ese horario.
// Paso B: dentro de un mismo bloque (fecha, hora), intercambia canchas entre dos partidos si mejora la
//         coincidencia con su cancha de referencia por zona sin alterar las cargas ni el intercalado.
export const rebalanceCourtAssignments = ({
    matches = [],
    movableIds = new Set(),
    courts = [],
    targetQuotaMap = null,
    preferredCourtForMatch = null,
    blockDuration = 30
}) => {
    const usableCourts = (courts || []).filter(c => c.active !== false);
    if (usableCourts.length <= 1 || !matches.length) return matches;

    const courtById = new Map(usableCourts.map(c => [c.id, c]));
    const courtByName = new Map(usableCourts.map(c => [c.name, c]));
    const resolveCourtId = match => (courtById.has(match.courtId) ? match.courtId : (courtByName.get(match.cancha)?.id || null));
    const duration = Math.max(1, Number(blockDuration || 30));
    const prefOf = match => (preferredCourtForMatch ? preferredCourtForMatch(match) : null);

    const loads = new Map(usableCourts.map(c => [c.id, 0]));
    matches.forEach(match => {
        const cId = resolveCourtId(match);
        if (cId && loads.has(cId)) loads.set(cId, loads.get(cId) + 1);
    });

    const isCourtFreeAt = (courtId, fecha, start, end, ignoreIds) => {
        for (const other of matches) {
            if (ignoreIds.has(other.id) || other.fecha !== fecha || !other.hora) continue;
            if (resolveCourtId(other) !== courtId) continue;
            const otherStart = minutesFromClock(other.hora);
            const otherEnd = otherStart + duration;
            if (start < otherEnd && otherStart < end) return false;
        }
        return true;
    };

    const getTarget = courtId => (targetQuotaMap && targetQuotaMap.has(courtId))
        ? Number(targetQuotaMap.get(courtId))
        : null;

    const needsTransfer = (highId, lowId) => {
        const highLoad = loads.get(highId) || 0;
        const lowLoad = loads.get(lowId) || 0;
        if (highLoad - lowLoad > 1) return true;
        const highTarget = getTarget(highId);
        const lowTarget = getTarget(lowId);
        if (highTarget !== null && lowTarget !== null && highLoad > highTarget && lowLoad < lowTarget) return true;
        return false;
    };

    // Paso A: traslado de partidos desde canchas sobrecargadas hacia canchas subutilizadas libres en ese horario.
    const maxIterations = matches.length * usableCourts.length + 8;
    for (let iter = 0; iter < maxIterations; iter += 1) {
        const pairs = [];
        for (const high of usableCourts) {
            for (const low of usableCourts) {
                if (high.id === low.id) continue;
                if (needsTransfer(high.id, low.id)) {
                    pairs.push({ high, low, gap: (loads.get(high.id) || 0) - (loads.get(low.id) || 0) });
                }
            }
        }
        if (!pairs.length) break;
        pairs.sort((a, b) => b.gap - a.gap);

        let moved = false;
        for (const { high, low } of pairs) {
            const candidates = matches.filter(m => (
                movableIds.has(m.id)
                && m.fecha
                && m.hora
                && resolveCourtId(m) === high.id
            ));

            let bestChoice = null;
            let bestChoiceScore = Infinity;

            for (const candidate of candidates) {
                const start = minutesFromClock(candidate.hora);
                const end = start + duration;
                if (!isCourtFreeAt(low.id, candidate.fecha, start, end, new Set([candidate.id]))) continue;

                const pref = prefOf(candidate);
                const zoneScore = pref === low.id ? 0 : (pref && pref === high.id ? 2 : 1);
                const prevCourtId = candidate.courtId;
                const prevCancha = candidate.cancha;
                candidate.courtId = low.id;
                candidate.cancha = low.name;
                const repeatPenalty = countAdjacentSameCategory(matches);
                candidate.courtId = prevCourtId;
                candidate.cancha = prevCancha;

                const score = repeatPenalty * 100 + zoneScore * 10 - start / 1440;
                if (score < bestChoiceScore) {
                    bestChoiceScore = score;
                    bestChoice = candidate;
                }
            }

            if (bestChoice) {
                bestChoice.courtId = low.id;
                bestChoice.cancha = low.name;
                loads.set(high.id, (loads.get(high.id) || 0) - 1);
                loads.set(low.id, (loads.get(low.id) || 0) + 1);
                moved = true;
                break;
            }

            // Camino de 2 pasos: high -> mid en t1 y mid -> low en t2
            for (const mid of usableCourts) {
                if (mid.id === high.id || mid.id === low.id) continue;
                const step1 = candidates.find(m => {
                    const s = minutesFromClock(m.hora);
                    return isCourtFreeAt(mid.id, m.fecha, s, s + duration, new Set([m.id]));
                });
                if (!step1) continue;
                const step2 = matches.find(m => {
                    if (!movableIds.has(m.id) || m.id === step1.id || !m.fecha || !m.hora || resolveCourtId(m) !== mid.id) return false;
                    const s = minutesFromClock(m.hora);
                    return isCourtFreeAt(low.id, m.fecha, s, s + duration, new Set([m.id, step1.id]));
                });
                if (step2) {
                    step1.courtId = mid.id;
                    step1.cancha = mid.name;
                    step2.courtId = low.id;
                    step2.cancha = low.name;
                    loads.set(high.id, (loads.get(high.id) || 0) - 1);
                    loads.set(low.id, (loads.get(low.id) || 0) + 1);
                    moved = true;
                    break;
                }
            }
            if (moved) break;
        }
        if (!moved) break;
    }

    // Paso B: alineación intra-bloque con la cancha de referencia por zona (no altera cargas ni horarios).
    if (preferredCourtForMatch) {
        const bySlot = new Map();
        matches.forEach(match => {
            if (!movableIds.has(match.id) || !match.fecha || !match.hora) return;
            const key = `${match.fecha}|${match.hora}`;
            const list = bySlot.get(key) || [];
            list.push(match);
            bySlot.set(key, list);
        });

        let baselineRepeats = countAdjacentSameCategory(matches);
        for (const slotMatches of bySlot.values()) {
            if (slotMatches.length < 2) continue;
            let swappedInSlot = true;
            while (swappedInSlot) {
                swappedInSlot = false;
                for (let i = 0; i < slotMatches.length; i += 1) {
                    for (let j = i + 1; j < slotMatches.length; j += 1) {
                        const m1 = slotMatches[i];
                        const m2 = slotMatches[j];
                        const c1 = courtById.get(resolveCourtId(m1));
                        const c2 = courtById.get(resolveCourtId(m2));
                        if (!c1 || !c2 || c1.id === c2.id) continue;

                        const p1 = prefOf(m1);
                        const p2 = prefOf(m2);
                        const currentHits = (p1 === c1.id ? 1 : 0) + (p2 === c2.id ? 1 : 0);
                        const swappedHits = (p1 === c2.id ? 1 : 0) + (p2 === c1.id ? 1 : 0);
                        if (swappedHits <= currentHits) continue;

                        const start = minutesFromClock(m1.hora);
                        const end = start + duration;
                        const ignore = new Set([m1.id, m2.id]);
                        if (!isCourtFreeAt(c2.id, m1.fecha, start, end, ignore) || !isCourtFreeAt(c1.id, m2.fecha, start, end, ignore)) continue;

                        m1.courtId = c2.id; m1.cancha = c2.name;
                        m2.courtId = c1.id; m2.cancha = c1.name;
                        const nextRepeats = countAdjacentSameCategory(matches);
                        if (nextRepeats <= baselineRepeats) {
                            baselineRepeats = nextRepeats;
                            swappedInSlot = true;
                        } else {
                            m1.courtId = c1.id; m1.cancha = c1.name;
                            m2.courtId = c2.id; m2.cancha = c2.name;
                        }
                    }
                }
            }
        }
    }

    return matches;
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
    rebalanceCourtAssignments,
    summarizeCourtDistribution
};
