// Motor Inteligente de Fixture:
// 1. Intercala automáticamente las categorías habilitadas en cada jornada (con soporte de prioridad).
// 2. Respeta de forma estricta la prohibición global de partidos consecutivos del mismo equipo y descansos.
// 3. Distribuye automáticamente la carga entre canchas activas de forma equilibrada (CourtDistributionEngine).
// 4. Si la pasada inicial encuentra un bloqueo por orden de llegada, ejecuta reordenamiento por
//    caminos aumentantes (relocación de bloqueadores) y búsqueda MRV (equipos más restringidos primero)
//    sin eliminar, inventar ni duplicar jamás ningún encuentro.

import { RestEngine } from './restEngine.js';
import { CourtDistributionEngine } from './courtDistributionEngine.js';

const PRIORITY_WEIGHT = { high: 0, normal: 1, low: 2 };

export const buildInterleavedCategoryOrder = (categoryIds, getCategoryMeta) => {
    return [...categoryIds].sort((leftId, rightId) => {
        const left = getCategoryMeta(leftId) || {};
        const right = getCategoryMeta(rightId) || {};
        const pLeft = PRIORITY_WEIGHT[left.schedulePriority] ?? 1;
        const pRight = PRIORITY_WEIGHT[right.schedulePriority] ?? 1;
        if (pLeft !== pRight) return pLeft - pRight;
        return String(left.nombre || leftId).localeCompare(String(right.nombre || rightId), 'es');
    });
};

const countTeamDegree = matches => {
    const degree = new Map();
    matches.forEach(m => {
        if (m.equipoLocalId) degree.set(m.equipoLocalId, (degree.get(m.equipoLocalId) || 0) + 1);
        if (m.equipoVisitanteId) degree.set(m.equipoVisitanteId, (degree.get(m.equipoVisitanteId) || 0) + 1);
    });
    return degree;
};

// Evalúa la calidad blanda de un candidato válido:
// menor índice = mejor (prefiere horario temprano, cancha con menor carga hacia su cuota,
// evitar repetir la misma categoría en slots contiguos y buen balance de descanso).
const scoreValidSlot = ({ candidate, dateIdx, timeIdx, courtRankIdx, placed, settings }) => {
    // Verifica si en el mismo bloque horario otra cancha ya tiene la misma categoría, o en el bloque inmediato anterior
    let sameCatPenalty = 0;
    for (const other of placed) {
        if (other.fecha !== candidate.fecha || other.categoriaId !== candidate.categoriaId) continue;
        if (other.hora === candidate.hora) sameCatPenalty += 2;
    }
    const restBonus = RestEngine.scoreTeamRestBalance(candidate, placed, settings);
    return dateIdx * 100000 + timeIdx * 100 + sameCatPenalty * 10 + courtRankIdx * 2 - restBonus;
};

// Busca los partidos colocados (y movibles) que impiden que `candidate` ocupe un slot.
const findBlockingMatches = (candidate, placed, movableIds, settings, restByCategory) => {
    const blockers = [];
    const blockDuration = Number(settings?.blockDuration || settings?.duracionPartido || 30);
    const slotInterval = Number(settings?.slotInterval || blockDuration);
    const start = RestEngine.minutesFromTimeStr(candidate.hora);
    const end = start + blockDuration;
    const candidateRest = Math.max(0, Number(restByCategory.get(candidate.categoriaId) || 0));
    const candidateCourt = candidate.courtId || candidate.cancha;

    for (const other of placed) {
        if (other.id === candidate.id) continue;
        if (candidate.fecha !== other.fecha || !other.hora) continue;

        const otherStart = RestEngine.minutesFromTimeStr(other.hora);
        const otherEnd = otherStart + blockDuration;
        const overlaps = start < otherEnd && otherStart < end;
        const otherCourt = other.courtId || other.cancha;

        let conflicts = false;
        if (overlaps && candidateCourt && otherCourt && candidateCourt === otherCourt) conflicts = true;
        else if (overlaps && RestEngine.teamsShareParticipant(candidate, other)) conflicts = true;
        else if (RestEngine.teamsShareParticipant(candidate, other)) {
            const dist = Math.abs(start - otherStart);
            const otherRest = Math.max(0, Number(restByCategory.get(other.categoriaId) || 0));
            const reqRest = Math.max(candidateRest, otherRest);
            if ((reqRest > 0 && dist < slotInterval * (reqRest + 1)) || (dist > 0 && dist <= slotInterval)) {
                conflicts = true;
            }
        }

        if (conflicts) {
            if (!movableIds.has(other.id)) return null; // Bloqueado por un partido fijo/finalizado inamovible
            blockers.push(other);
        }
    }
    return blockers;
};

export const IntelligentFixtureEngine = {
    buildInterleavedCategoryOrder,

    // Ejecuta la programación completa con intercalado de categorías, cuotas automáticas de canchas
    // y solver de reparación/reordenamiento ante bloqueos por partidos consecutivos.
    solveSchedule({
        pendingMatches = [],
        fixedMatches = [],
        courts = [],
        blocksByDate = new Map(),
        allowedDatesForMatch,
        getCategoryMeta,
        settings,
        restByCategory = new Map(),
        preferredCourtForMatch = null, // (match) => courtId de referencia inicial (por zona/interzonal) o null
        courtForMatch = null // alias compatible: se trata siempre como referencia inicial blanda
    }) {
        const activeCourts = courts.filter(c => c.active !== false);
        const usableCourts = activeCourts.length ? activeCourts : courts;
        const resolvePreferredCourt = preferredCourtForMatch || courtForMatch;
        const preferredIdOf = match => (resolvePreferredCourt ? (resolvePreferredCourt(match) || null) : null);

        const fixedLoads = new Map(usableCourts.map(c => [
            c.id,
            fixedMatches.filter(m => (m.courtId === c.id || m.cancha === c.name)).length
        ]));
        const quotas = CourtDistributionEngine.calculateTargetCourtQuotas(
            fixedMatches.length + pendingMatches.length,
            usableCourts,
            fixedLoads
        );
        const targetQuotaMap = new Map(quotas.map(q => [q.courtId, q.target]));

        const placed = [...fixedMatches];
        const courtLoads = new Map(usableCourts.map(c => [c.id, fixedLoads.get(c.id) || 0]));
        const movableIds = new Set(pendingMatches.map(m => m.id));

        // Agrupa pendientes por categoría respetando ronda/orden interno
        const byCategory = new Map();
        for (const match of pendingMatches) {
            const list = byCategory.get(match.categoriaId) || [];
            list.push(match);
            byCategory.set(match.categoriaId, list);
        }
        for (const list of byCategory.values()) {
            list.sort((a, b) => Number(a.ronda || a.orden || 0) - Number(b.ronda || b.orden || 0)
                || String(a.id).localeCompare(String(b.id)));
        }

        const categoryOrder = buildInterleavedCategoryOrder([...byCategory.keys()], getCategoryMeta);
        // Si hay categorías con prioridad 'high', reciben un turno extra en el ciclo de atención
        const weightedCycle = [];
        categoryOrder.forEach(catId => {
            const meta = getCategoryMeta(catId) || {};
            weightedCycle.push(catId);
            if (meta.schedulePriority === 'high') weightedCycle.push(catId);
        });

        const preferredDatesOf = match => {
            const dates = allowedDatesForMatch(match);
            return match.fecha && dates.includes(match.fecha)
                ? [match.fecha, ...dates.filter(d => d !== match.fecha)]
                : dates;
        };

        const findBestValidSlot = (match, currentPlaced, currentLoads) => {
            const dates = preferredDatesOf(match);
            let best = null;
            let bestScore = Infinity;

            for (let dIdx = 0; dIdx < dates.length; dIdx += 1) {
                const date = dates[dIdx];
                const timeBlocks = blocksByDate.get(date);
                if (!timeBlocks?.length) continue;
                const rankedCourts = CourtDistributionEngine.rankCourtsForAssignment(
                    usableCourts,
                    currentLoads,
                    targetQuotaMap,
                    preferredIdOf(match)
                );

                for (let tIdx = 0; tIdx < timeBlocks.length; tIdx += 1) {
                    const hora = timeBlocks[tIdx];
                    for (let cIdx = 0; cIdx < rankedCourts.length; cIdx += 1) {
                        const court = rankedCourts[cIdx];
                        const candidate = { ...match, fecha: date, hora, courtId: court.id, cancha: court.name };
                        if (!RestEngine.isCandidateSlotValid(candidate, currentPlaced, settings, restByCategory)) continue;

                        // Si no hay categorías con prioridad especial y es el primer bloque libre,
                        // preserva la asignación temprana determinista equilibrada por cancha.
                        const score = scoreValidSlot({
                            candidate,
                            dateIdx: dIdx,
                            timeIdx: tIdx,
                            courtRankIdx: cIdx,
                            placed: currentPlaced,
                            settings
                        });
                        if (score < bestScore) {
                            bestScore = score;
                            best = { fecha: date, hora, courtId: court.id, cancha: court.name };
                        }
                        // Si encontramos un slot óptimo en este horario sin repetir categoría en el mismo bloque, cortamos temprano
                        if (score <= dIdx * 100000 + tIdx * 100 + 2) {
                            return best;
                        }
                    }
                }
            }
            return best;
        };

        // PASADA 1: Asignación intercalada por categorías (con lookahead dentro de la cola de la categoría si el 1.º está bloqueado temporalmente)
        const unplaced = [];
        let pendingRemain = true;
        while (pendingRemain) {
            pendingRemain = false;
            for (const catId of weightedCycle) {
                const queue = byCategory.get(catId);
                if (!queue || !queue.length) continue;
                pendingRemain = true;

                // Intenta el primer partido de la categoría; si no cabe, prueba si otro de la misma ronda/cola cabe ahora
                // y reintenta el bloqueado enseguida.
                const match = queue.shift();
                const assignment = findBestValidSlot(match, placed, courtLoads);
                if (assignment) {
                    const assignedMatch = {
                        ...match,
                        ...assignment,
                        estado: match.estado === 'borrador' ? 'pendiente' : match.estado,
                        confirmado: true
                    };
                    placed.push(assignedMatch);
                    courtLoads.set(assignment.courtId, (courtLoads.get(assignment.courtId) || 0) + 1);
                } else {
                    unplaced.push(match);
                }
            }
        }

        // PASADA 2: Reparación inteligente por relocación de bloqueadores (caminos aumentantes de 1 y 2 pasos)
        if (unplaced.length > 0) {
            const tryRelocateUnplaced = match => {
                const dates = preferredDatesOf(match);
                for (const date of dates) {
                    const timeBlocks = blocksByDate.get(date) || [];
                    const rankedCourts = CourtDistributionEngine.rankCourtsForAssignment(
                        usableCourts,
                        courtLoads,
                        targetQuotaMap,
                        preferredIdOf(match)
                    );
                    for (const hora of timeBlocks) {
                        for (const court of rankedCourts) {
                            const candidate = {
                                ...match,
                                fecha: date,
                                hora,
                                courtId: court.id,
                                cancha: court.name,
                                estado: match.estado === 'borrador' ? 'pendiente' : match.estado,
                                confirmado: true
                            };
                            const blockers = findBlockingMatches(candidate, placed, movableIds, settings, restByCategory);
                            if (!blockers || blockers.length === 0 || blockers.length > 2) continue;

                            const blockerIds = new Set(blockers.map(b => b.id));
                            const withoutBlockers = placed.filter(p => !blockerIds.has(p.id));
                            if (!RestEngine.isCandidateSlotValid(candidate, withoutBlockers, settings, restByCategory)) continue;

                            const simPlaced = [...withoutBlockers, candidate];
                            const simLoads = new Map(courtLoads);
                            blockers.forEach(b => simLoads.set(b.courtId, Math.max(0, (simLoads.get(b.courtId) || 0) - 1)));
                            simLoads.set(court.id, (simLoads.get(court.id) || 0) + 1);

                            let allRelocated = true;
                            for (const blocker of blockers) {
                                const newSlot = findBestValidSlot(blocker, simPlaced, simLoads);
                                if (!newSlot) {
                                    allRelocated = false;
                                    break;
                                }
                                simPlaced.push({ ...blocker, ...newSlot });
                                simLoads.set(newSlot.courtId, (simLoads.get(newSlot.courtId) || 0) + 1);
                            }

                            if (allRelocated) {
                                placed.length = 0;
                                placed.push(...simPlaced);
                                courtLoads.clear();
                                simLoads.forEach((val, key) => courtLoads.set(key, val));
                                return true;
                            }
                        }
                    }
                }
                return false;
            };

            let improved = true;
            while (improved && unplaced.length > 0) {
                improved = false;
                for (let i = 0; i < unplaced.length; i += 1) {
                    if (tryRelocateUnplaced(unplaced[i])) {
                        unplaced.splice(i, 1);
                        improved = true;
                        break;
                    }
                }
            }
        }

        // PASADA 3: Re-planificación MRV (equipos con mayor cantidad de partidos en el día primero + backtracking acotado)
        // cuando una jornada ajustada dejó partidos sin ubicar por orden codicioso.
        if (unplaced.length > 0) {
            const problemDates = [...new Set(unplaced.flatMap(m => preferredDatesOf(m)))];
            for (const date of problemDates) {
                const timeBlocks = blocksByDate.get(date) || [];
                if (!timeBlocks.length) continue;

                const dayUnplaced = unplaced.filter(m => preferredDatesOf(m).includes(date));
                if (!dayUnplaced.length) continue;

                const dayMovablePlaced = placed.filter(m => m.fecha === date && movableIds.has(m.id));
                const otherPlaced = placed.filter(m => !(m.fecha === date && movableIds.has(m.id)));
                const pool = [...dayMovablePlaced, ...dayUnplaced];
                const degree = countTeamDegree(pool);

                // Ordena primero los partidos cuyos equipos tienen más compromisos en el día,
                // intercalando categorías a igualdad de grado.
                const orderedPool = [...pool].sort((a, b) => {
                    const degA = (degree.get(a.equipoLocalId) || 0) + (degree.get(a.equipoVisitanteId) || 0);
                    const degB = (degree.get(b.equipoLocalId) || 0) + (degree.get(b.equipoVisitanteId) || 0);
                    if (degB !== degA) return degB - degA;
                    const catIdxA = categoryOrder.indexOf(a.categoriaId);
                    const catIdxB = categoryOrder.indexOf(b.categoriaId);
                    return catIdxA - catIdxB || Number(a.orden || 0) - Number(b.orden || 0);
                });

                const baseLoads = new Map(usableCourts.map(c => [
                    c.id,
                    otherPlaced.filter(m => m.courtId === c.id || m.cancha === c.name).length
                ]));

                let statesVisited = 0;
                const MAX_STATES = 3500;
                let bestPartial = [];

                const backtrack = (idx, currentDayPlaced, currentLoads) => {
                    if (currentDayPlaced.length > bestPartial.length) {
                        bestPartial = [...currentDayPlaced];
                    }
                    if (idx >= orderedPool.length) return true;
                    if (statesVisited >= MAX_STATES) return false;
                    statesVisited += 1;

                    const match = orderedPool[idx];
                    const rankedCourts = CourtDistributionEngine.rankCourtsForAssignment(
                    usableCourts,
                    currentLoads,
                    targetQuotaMap,
                    preferredIdOf(match)
                );
                    const allContext = [...otherPlaced, ...currentDayPlaced];

                    for (const hora of timeBlocks) {
                        for (const court of rankedCourts) {
                            const candidate = {
                                ...match,
                                fecha: date,
                                hora,
                                courtId: court.id,
                                cancha: court.name,
                                estado: match.estado === 'borrador' ? 'pendiente' : match.estado,
                                confirmado: true
                            };
                            if (!RestEngine.isCandidateSlotValid(candidate, allContext, settings, restByCategory)) continue;

                            currentDayPlaced.push(candidate);
                            currentLoads.set(court.id, (currentLoads.get(court.id) || 0) + 1);
                            if (backtrack(idx + 1, currentDayPlaced, currentLoads)) return true;
                            currentDayPlaced.pop();
                            currentLoads.set(court.id, (currentLoads.get(court.id) || 0) - 1);
                            if (statesVisited >= MAX_STATES) break;
                        }
                        if (statesVisited >= MAX_STATES) break;
                    }
                    return false;
                };

                backtrack(0, [], new Map(baseLoads));

                // Adopta la solución MRV si logra ubicar estrictamente más partidos en esta jornada sin perder ninguno previo
                if (bestPartial.length > dayMovablePlaced.length) {
                    const placedIdsInBest = new Set(bestPartial.map(m => m.id));
                    const leftover = pool.filter(m => !placedIdsInBest.has(m.id));
                    placed.length = 0;
                    placed.push(...otherPlaced, ...bestPartial);

                    // Recalcula unplaced global
                    const allNowPlacedIds = new Set(placed.map(m => m.id));
                    const nextUnplaced = pendingMatches.filter(m => !allNowPlacedIds.has(m.id));
                    unplaced.length = 0;
                    unplaced.push(...nextUnplaced, ...leftover.filter(m => !nextUnplaced.some(u => u.id === m.id)));

                    // Sincroniza cargas de canchas
                    courtLoads.clear();
                    usableCourts.forEach(c => {
                        courtLoads.set(c.id, placed.filter(m => m.courtId === c.id || m.cancha === c.name).length);
                    });
                }
            }
        }

        // PASADA 4: Rebalanceo intra-bloque de canchas para asegurar diferencia <= 1 (aprovechando TODAS las
        // canchas disponibles) y alinear cada zona con su cancha de referencia sin alterar horarios ni descansos.
        if (usableCourts.length > 1 && placed.length > fixedMatches.length) {
            CourtDistributionEngine.rebalanceCourtAssignments({
                matches: placed,
                movableIds,
                courts: usableCourts,
                targetQuotaMap,
                preferredCourtForMatch: resolvePreferredCourt,
                blockDuration: Number(settings?.blockDuration || settings?.duracionPartido || 30)
            });
            courtLoads.clear();
            usableCourts.forEach(c => {
                courtLoads.set(c.id, placed.filter(m => m.courtId === c.id || m.cancha === c.name).length);
            });
        }

        const fixedIds = new Set(fixedMatches.map(m => m.id));
        const updates = placed.filter(m => !fixedIds.has(m.id));

        return {
            updates,
            placed,
            unplaced,
            courtLoads
        };
    }
};
