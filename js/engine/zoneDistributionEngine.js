// Motor de Distribución Adaptativa de Zonas, Interzonales y Propuestas de Competencia.
// Principio fundamental: El sistema se adapta a la cantidad REAL de equipos inscriptos
// sin inventar equipos ni partidos ficticios y permitiendo revisión previa del organizador.

import { DataManager } from '../data/dataManager.js';
import { FormatRegistry } from './formatRegistry.js';

const pairKey = (a, b) => [String(a), String(b)].sort().join(':');
const zoneLetter = idx => (idx < 26 ? String.fromCharCode(65 + idx) : `${idx + 1}`);

// Calcula tamaños de zona lo más parejos posible: diferencia máxima <= 1 equipo entre zonas.
export const computeBalancedZoneSizes = (teamCount, zoneCount) => {
    const n = Math.max(0, Math.floor(Number(teamCount) || 0));
    const z = Math.max(0, Math.floor(Number(zoneCount) || 0));
    if (n === 0 || z === 0) return [];
    const safeZones = Math.min(z, Math.max(1, Math.floor(n / 2)));
    const base = Math.floor(n / safeZones);
    const extra = n % safeZones;
    return Array.from({ length: safeZones }, (_, idx) => (idx < extra ? base + 1 : base));
};

// Determina la cantidad óptima de zonas según la cantidad real de equipos y el modelo elegido.
export const recommendZoneCount = (teamCount, rawConfig = {}) => {
    const n = Math.max(0, Math.floor(Number(teamCount) || 0));
    const { config } = FormatRegistry.resolve(rawConfig);
    const formatId = config.formatId;
    const preset = config.presetKey || '';
    const scheme = config.subZoneScheme || 'auto';

    if (['TODOS_CONTRA_TODOS', 'LIGA_RONDAS', 'ELIMINACION_DIRECTA'].includes(formatId)) {
        return 0;
    }
    if (n < 4) {
        return n >= 2 ? 1 : 0;
    }

    // Modelo +50 (4 zonas -> Campeonato Z1/Z2 + Estímulo Z3)
    if (preset === 'AGUILAS_50' || scheme === 'campeonato_estimulo_4z') {
        if (n < 6) return 1; // Se adapta a Zona Única + Definición
        if (n <= 8) return 2; // 2 zonas (ej. 3+3, 4+3, 4+4) -> Z1 Campeonato + Z2 Estímulo
        if (n <= 11) return 3; // 3 zonas de 3-4 equipos para evitar zonas de 2 o equipo suelto en 2.ª fase
        return 4; // 12+ equipos -> 4 zonas equilibradas (ej. 14 -> 4,4,3,3)
    }

    // Modelo +60 (3 zonas -> Triangulares por puesto Z1..Z6)
    if (preset === 'AGUILAS_60' || scheme === 'triangulares_3z') {
        if (n < 6) return 1;
        if (n <= 8) return 2;
        return 3; // 9+ equipos -> 3 zonas equilibradas (ej. 18 -> 6,6,6; 16 -> 6,5,5; 15 -> 5,5,5)
    }

    if (formatId === 'ZONAS_SUBZONAS') {
        if (n < 6) return 1;
        if (n <= 8) return 2;
        if (n === 9 || n === 15 || n === 18) return 3;
        if (n <= 11) return 3;
        if (n <= 16) return 4;
        if (n <= 19) return 3;
        return 4;
    }

    // Zonas + Eliminatorias / Zonas + Zona Final
    const minPerZone = config.qualificationMode === 'per_zone'
        ? Math.max(2, Number(config.qualifiersPerZone || 2))
        : 2;
    const maxAllowedZones = Math.max(1, Math.floor(n / minPerZone));

    let ideal;
    if (n <= 5) ideal = 1;
    else if (n <= 8) ideal = 2;
    else if (n <= 11) ideal = 3;
    else if (n <= 16) ideal = 4;
    else ideal = Math.max(3, Math.round(n / 4));

    return Math.min(ideal, maxAllowedZones);
};

// Planifica cruces interzonales automáticos entre zonas de menor tamaño para minimizar
// o eliminar la diferencia de partidos jugados en la Fase 1 (ej. Zonas C y D de 3 equipos frente a A y B de 4).
export const planInterzonalPairings = (zonesWithTeams, existingMatches = []) => {
    const validZones = (zonesWithTeams || []).filter(entry => Array.isArray(entry.teams) && entry.teams.length >= 2);
    if (validZones.length < 2) {
        return { pairings: [], maxIntraMatches: 0, minMatchesAfter: 0, maxMatchesAfter: 0 };
    }

    const maxSize = Math.max(...validZones.map(entry => entry.teams.length));
    const targetMatches = maxSize - 1;

    const existingPairs = new Set();
    const extraCountByTeam = new Map();
    (existingMatches || []).forEach(match => {
        if (!match.equipoLocalId || !match.equipoVisitanteId) return;
        if (match.phase === 'ZONAS' || match.interzonal || match.tipo === 'cruce_especial') {
            existingPairs.add(pairKey(match.equipoLocalId, match.equipoVisitanteId));
            if (match.interzonal || match.tipo === 'cruce_especial') {
                extraCountByTeam.set(match.equipoLocalId, (extraCountByTeam.get(match.equipoLocalId) || 0) + 1);
                extraCountByTeam.set(match.equipoVisitanteId, (extraCountByTeam.get(match.equipoVisitanteId) || 0) + 1);
            }
        }
    });

    const deficitByTeam = new Map();
    const zoneByTeam = new Map();
    const teamById = new Map();
    const smallerZones = [];

    validZones.forEach(entry => {
        const intra = entry.teams.length - 1;
        if (intra < targetMatches) smallerZones.push(entry);
        entry.teams.forEach(team => {
            const currentTotal = intra + (extraCountByTeam.get(team.id) || 0);
            const deficit = Math.max(0, targetMatches - currentTotal);
            deficitByTeam.set(team.id, deficit);
            zoneByTeam.set(team.id, entry.zone);
            teamById.set(team.id, team);
        });
    });

    const pairings = [];
    if (smallerZones.length < 2) {
        const totals = validZones.flatMap(entry => entry.teams.map(t => (entry.teams.length - 1) + (extraCountByTeam.get(t.id) || 0)));
        return {
            pairings,
            maxIntraMatches: targetMatches,
            minMatchesAfter: Math.min(...totals),
            maxMatchesAfter: Math.max(...totals)
        };
    }

    // Caso simétrico de 2 zonas menores del mismo tamaño (ej. 4,4,3,3 -> C1vD1, C2vD2, C3vD3; o 6,5,5 -> B1vC1..B5vC5)
    if (smallerZones.length === 2 && smallerZones[0].teams.length === smallerZones[1].teams.length) {
        const [zLeft, zRight] = smallerZones;
        for (let i = 0; i < zLeft.teams.length; i += 1) {
            const local = zLeft.teams[i];
            if ((deficitByTeam.get(local.id) || 0) <= 0) continue;
            const candidate = zRight.teams.find((t, idx) => (
                idx >= i
                && (deficitByTeam.get(t.id) || 0) > 0
                && !existingPairs.has(pairKey(local.id, t.id))
            )) || zRight.teams.find(t => (
                (deficitByTeam.get(t.id) || 0) > 0
                && !existingPairs.has(pairKey(local.id, t.id))
            ));
            if (candidate) {
                existingPairs.add(pairKey(local.id, candidate.id));
                deficitByTeam.set(local.id, deficitByTeam.get(local.id) - 1);
                deficitByTeam.set(candidate.id, deficitByTeam.get(candidate.id) - 1);
                pairings.push({
                    local,
                    visitante: candidate,
                    localZone: zLeft.zone,
                    visitanteZone: zRight.zone
                });
            }
        }
    } else {
        // Caso general para 3+ zonas menores (ej. 13 equipos en 4 zonas [4,3,3,3]):
        // empareja circularmente equipos con mayor déficit de zonas distintas.
        let progress = true;
        while (progress) {
            progress = false;
            const candidates = [...deficitByTeam.entries()]
                .filter(([, def]) => def > 0)
                .sort((a, b) => b[1] - a[1]);
            if (candidates.length < 2) break;

            for (let i = 0; i < candidates.length; i += 1) {
                const [idA] = candidates[i];
                const zoneA = zoneByTeam.get(idA);
                const partnerEntry = candidates.slice(i + 1).find(([idB]) => (
                    zoneByTeam.get(idB)?.id !== zoneA?.id
                    && !existingPairs.has(pairKey(idA, idB))
                ));
                if (partnerEntry) {
                    const [idB] = partnerEntry;
                    existingPairs.add(pairKey(idA, idB));
                    deficitByTeam.set(idA, deficitByTeam.get(idA) - 1);
                    deficitByTeam.set(idB, deficitByTeam.get(idB) - 1);
                    pairings.push({
                        local: teamById.get(idA),
                        visitante: teamById.get(idB),
                        localZone: zoneA,
                        visitanteZone: zoneByTeam.get(idB)
                    });
                    progress = true;
                    break;
                }
            }
        }
    }

    const addedByTeam = new Map();
    pairings.forEach(p => {
        addedByTeam.set(p.local.id, (addedByTeam.get(p.local.id) || 0) + 1);
        addedByTeam.set(p.visitante.id, (addedByTeam.get(p.visitante.id) || 0) + 1);
    });
    const finalCounts = validZones.flatMap(entry => entry.teams.map(t => (
        (entry.teams.length - 1) + (extraCountByTeam.get(t.id) || 0) + (addedByTeam.get(t.id) || 0)
    )));

    return {
        pairings,
        maxIntraMatches: targetMatches,
        minMatchesAfter: Math.min(...finalCounts),
        maxMatchesAfter: Math.max(...finalCounts)
    };
};

// Estima la cantidad de partidos de una distribución todos contra todos.
const rrMatchCount = n => (n >= 2 ? (n * (n - 1)) / 2 : 0);

// Construye una propuesta completa y coherente para que el organizador la revise y confirme
// antes de aplicarla sobre la categoría.
export const buildCompetitionProposal = ({ teams = [], zones = [], formatConfig = {} } = {}) => {
    const n = Array.isArray(teams) ? teams.length : Math.max(0, Number(teams) || 0);
    const { config: baseConfig } = FormatRegistry.resolve(formatConfig);
    const effectiveConfig = structuredClone(baseConfig);
    const adaptations = [];
    const phasesSummary = [];

    if (n < 2) {
        return {
            teamCount: n,
            canApplyDirectly: false,
            effectiveConfig,
            proposedZones: [],
            proposedInterzonalCount: 0,
            interzonalNote: '',
            adaptations: ['Cargá al menos 2 equipos en la categoría para calcular la propuesta de competencia.'],
            phasesSummary: [],
            totalTournamentMatches: 0,
            minMatchesPerTeam: 0,
            maxMatchesPerTeam: 0
        };
    }

    // 1. Adaptación automática si hay pocos equipos para un formato de múltiples sub-zonas
    if (effectiveConfig.formatId === 'ZONAS_SUBZONAS' && n < 6) {
        const adaptedQualifiers = n >= 4 ? 4 : 2;
        adaptations.push(`Con ${n} equipos no es posible armar múltiples zonas con Ronda Campeonato y Estímulo sin dejar zonas vacías. Se propone Zona Única todos contra todos + ${adaptedQualifiers === 4 ? 'Semifinales y Final' : 'Final directa'}.`);
        Object.assign(effectiveConfig, FormatRegistry.createConfig('TODOS_CONTRA_TODOS', {
            presetKey: baseConfig.presetKey,
            vueltas: 1,
            includePlayoffs: true,
            qualifiersTotal: adaptedQualifiers,
            thirdPlace: n >= 4,
            standingsMode: baseConfig.standingsMode || 'wins'
        }));
    }

    // 2. Adaptación de clasificados en Liga / Todos contra Todos (ej. Modelo +68 con 3 equipos o 7 equipos)
    if (['TODOS_CONTRA_TODOS', 'LIGA_RONDAS'].includes(effectiveConfig.formatId)) {
        const vueltas = Math.max(1, Number(effectiveConfig.vueltas || 1));
        if (effectiveConfig.includePlayoffs) {
            const requestedQ = Number(effectiveConfig.qualifiersTotal || 4);
            if (requestedQ > n) {
                const adaptedQ = n >= 4 ? 4 : 2;
                effectiveConfig.qualifiersTotal = adaptedQ;
                if (n < 4) effectiveConfig.thirdPlace = false;
                adaptations.push(`Se adaptó el corte clasificatorio de Top ${requestedQ} a Top ${adaptedQ} para ajustarse a los ${n} equipos inscriptos.`);
            } else if (n % 2 === 1) {
                adaptations.push(`Con ${n} equipos (cantidad impar), la Zona Única se disputa en ${n * vueltas} fechas con 1 equipo libre real por ronda (${(n - 1) * vueltas} partidos por equipo).`);
            }
            if (n >= 11) {
                adaptations.push(`Aviso organizativo: una Zona Única de ${n} equipos requiere ${rrMatchCount(n) * vueltas} partidos en la fase inicial. Si disponés de pocas horas de cancha, podés optar por un modelo en zonas.`);
            }
        }

        const p1Matches = rrMatchCount(n) * vueltas;
        const p1PerTeam = (n - 1) * vueltas;
        phasesSummary.push({
            phase: 1,
            title: 'Fase 1 · Zona Única (Todos contra todos)',
            detail: `${n} equipos en tabla general (${p1PerTeam} partido${p1PerTeam === 1 ? '' : 's'} por equipo).`,
            matches: p1Matches
        });

        let p2Matches = 0;
        let maxExtra = 0;
        if (effectiveConfig.includePlayoffs) {
            const q = Number(effectiveConfig.qualifiersTotal || 4);
            const hasThird = Boolean(effectiveConfig.thirdPlace) && q >= 4;
            if (q === 4) {
                p2Matches = 2 + 1 + (hasThird ? 1 : 0);
                maxExtra = 2;
                phasesSummary.push({
                    phase: 2,
                    title: 'Definiciones · Semifinales y Final',
                    detail: `Semifinales (1.º vs 4.º y 2.º vs 3.º), Gran Final${hasThird ? ' y 3.º/4.º puesto' : ''}.${n > 4 ? ` Los puestos 5.º al ${n}.º quedan definidos directamente por la Tabla General sin partidos extra.` : ''}`,
                    matches: p2Matches
                });
            } else if (q === 2) {
                p2Matches = 1;
                maxExtra = 1;
                phasesSummary.push({
                    phase: 2,
                    title: 'Definición · Gran Final',
                    detail: `1.º vs 2.º de la Tabla General.${n > 2 ? ` Puestos 3.º al ${n}.º directos por tabla.` : ''}`,
                    matches: 1
                });
            } else {
                p2Matches = (q - 1) + (hasThird ? 1 : 0);
                maxExtra = Math.ceil(Math.log2(q));
                phasesSummary.push({
                    phase: 2,
                    title: `Definiciones · Cuadro Top ${q}`,
                    detail: `Eliminación directa entre los ${q} mejores de la Tabla General.`,
                    matches: p2Matches
                });
            }
        }

        return {
            teamCount: n,
            canApplyDirectly: true,
            effectiveConfig,
            proposedZones: [],
            proposedInterzonalCount: 0,
            interzonalNote: '',
            adaptations,
            phasesSummary,
            totalTournamentMatches: p1Matches + p2Matches,
            minMatchesPerTeam: p1PerTeam,
            maxMatchesPerTeam: p1PerTeam + maxExtra
        };
    }

    // 3. Eliminación directa pura
    if (effectiveConfig.formatId === 'ELIMINACION_DIRECTA') {
        const hasThird = Boolean(effectiveConfig.thirdPlace) && n >= 4;
        const koMatches = (n - 1) + (hasThird ? 1 : 0);
        const rounds = Math.ceil(Math.log2(n));
        const byes = Math.pow(2, rounds) - n;
        if (byes > 0) {
            adaptations.push(`Cuadro adaptativo de ${n} equipos: los ${byes} mejores preclasificados avanzan con descanso (bye) en primera ronda, sin partidos ficticios.`);
        }
        phasesSummary.push({
            phase: 1,
            title: 'Cuadro de Eliminación Directa',
            detail: `${n} equipos en llave directa${hasThird ? ' con partido por 3.º y 4.º puesto' : ''}.`,
            matches: koMatches
        });
        return {
            teamCount: n,
            canApplyDirectly: true,
            effectiveConfig,
            proposedZones: [],
            proposedInterzonalCount: 0,
            interzonalNote: '',
            adaptations,
            phasesSummary,
            totalTournamentMatches: koMatches,
            minMatchesPerTeam: 1,
            maxMatchesPerTeam: rounds
        };
    }

    // 4. Formatos con Fase de Zonas (ZONAS_SUBZONAS, ZONAS_ELIMINATORIAS, ZONAS_ZONA_FINAL, PERSONALIZADO)
    const desiredZoneCount = recommendZoneCount(n, effectiveConfig);
    const zoneSizes = computeBalancedZoneSizes(n, desiredZoneCount);
    const proposedZones = zoneSizes.map((size, idx) => ({
        name: zones[idx]?.nombre || `Zona ${zoneLetter(idx)}`,
        size
    }));

    // Cálculo de partidos de Fase 1 e interzonales niveladores
    const maxSize = Math.max(...zoneSizes);
    const minSize = Math.min(...zoneSizes);
    const isRoundRobinGroups = (effectiveConfig.groupMode || 'round_robin') === 'round_robin';
    let p1IntraMatches = 0;
    let proposedInterzonalCount = 0;
    let interzonalNote = '';
    let p1MinPerTeam = 0;
    let p1MaxPerTeam = 0;

    if (isRoundRobinGroups) {
        p1IntraMatches = zoneSizes.reduce((acc, s) => acc + rrMatchCount(s), 0);
        if (maxSize !== minSize) {
            const smallZones = proposedZones.filter(z => z.size < maxSize);
            if (smallZones.length >= 2) {
                const totalSmallTeams = smallZones.reduce((acc, z) => acc + z.size, 0);
                proposedInterzonalCount = Math.floor(totalSmallTeams / 2);
                const smallNames = smallZones.map(z => z.name).join(' y ');
                interzonalNote = `${proposedInterzonalCount} cruce${proposedInterzonalCount === 1 ? '' : 's'} interzonal${proposedInterzonalCount === 1 ? '' : 'es'} entre ${smallNames} para igualar encuentros en Fase 1.`;
                p1MaxPerTeam = maxSize - 1;
                p1MinPerTeam = totalSmallTeams % 2 === 0 ? maxSize - 1 : maxSize - 2;
            } else {
                interzonalNote = `${smallZones[0].name} tiene ${minSize} equipos (${minSize - 1} pj) y las demás ${maxSize} equipos (${maxSize - 1} pj).`;
                p1MinPerTeam = minSize - 1;
                p1MaxPerTeam = maxSize - 1;
            }
        } else {
            p1MinPerTeam = maxSize - 1;
            p1MaxPerTeam = maxSize - 1;
        }
    } else {
        const g = Math.max(1, Number(effectiveConfig.guaranteedMatches || 3));
        p1IntraMatches = zoneSizes.reduce((acc, s) => acc + Math.ceil((s * Math.min(g, Math.max(1, s - 1))) / 2), 0);
        p1MinPerTeam = Math.min(g, minSize - 1);
        p1MaxPerTeam = Math.min(g, maxSize - 1);
    }

    phasesSummary.push({
        phase: 1,
        title: `Fase 1 · ${proposedZones.length} zona${proposedZones.length === 1 ? '' : 's'} (${proposedZones.map(z => `${z.name}: ${z.size}`).join(' · ')})`,
        detail: `${isRoundRobinGroups ? 'Todos contra todos en cada zona' : `${effectiveConfig.guaranteedMatches || 3} partidos garantizados`}${interzonalNote ? ` + ${interzonalNote}` : ''}`,
        matches: p1IntraMatches + proposedInterzonalCount
    });

    // Adaptaciones y resumen de Fase 2 y Fase 3 según formato
    if (effectiveConfig.formatId === 'ZONAS_SUBZONAS') {
        const zCount = proposedZones.length;
        const requestedScheme = effectiveConfig.subZoneScheme || 'auto';
        let effectiveScheme = requestedScheme;

        if (requestedScheme === 'campeonato_estimulo_4z' && zCount !== 4) {
            effectiveScheme = zCount === 3 ? 'triangulares_3z' : 'general_split';
            effectiveConfig.subZoneScheme = 'auto';
            adaptations.push(`Modelo +50 adaptado a ${n} equipos: se utilizan ${zCount} zonas iniciales (${zoneSizes.join(', ')}) para garantizar que todas las zonas y sub-zonas tengan competencia real.`);
        } else if (requestedScheme === 'triangulares_3z' && zCount !== 3) {
            effectiveScheme = 'general_split';
            effectiveConfig.subZoneScheme = 'auto';
            adaptations.push(`Modelo +60 adaptado a ${n} equipos: se utilizan ${zCount} zonas iniciales (${zoneSizes.join(', ')}) con reclasificación en Campeonato y Estímulo.`);
        } else if (effectiveScheme === 'auto') {
            effectiveScheme = zCount === 4 ? 'campeonato_estimulo_4z' : (zCount === 3 ? 'triangulares_3z' : 'general_split');
        }

        // Simula los tamaños de sub-zonas para informar con exactitud al organizador
        const mockZoneTables = proposedZones.map((z, idx) => ({
            zone: { id: `z_${idx}`, nombre: z.name },
            standings: Array.from({ length: z.size }, (_, r) => ({ id: `t_${idx}_${r}`, nombre: `Eq ${idx}_${r}` }))
        }));

        let p2Matches = 0;
        let p2MinPerTeam = 99;
        let p2MaxPerTeam = 0;
        let champZonesCount = 0;
        let champZoneSize = 0;
        let subZoneDescriptions = [];

        if (effectiveScheme === 'campeonato_estimulo_4z' && zCount === 4) {
            champZonesCount = 2;
            champZoneSize = 4;
            const rem = n - 8;
            p2Matches = rrMatchCount(4) * 2;
            p2MinPerTeam = 3;
            p2MaxPerTeam = 3;
            subZoneDescriptions = ['Zona 1 Campeonato (4 eq)', 'Zona 2 Campeonato (4 eq)'];
            if (rem >= 2 && rem <= 7) {
                p2Matches += rrMatchCount(rem);
                p2MinPerTeam = Math.min(p2MinPerTeam, rem - 1);
                p2MaxPerTeam = Math.max(p2MaxPerTeam, rem - 1);
                subZoneDescriptions.push(`Zona 3 Estímulo (${rem} eq, puestos 9.º al ${n}.º)`);
            } else if (rem >= 8) {
                // Subdivide estímulo por niveles de puesto
                let left = rem;
                let zIdx = 3;
                while (left > 0) {
                    const chunk = left <= 7 && left !== 5 ? (left >= 4 ? Math.min(4, left) : left) : 4;
                    const take = (left - chunk === 1) ? left : chunk;
                    p2Matches += rrMatchCount(take);
                    p2MinPerTeam = Math.min(p2MinPerTeam, take - 1);
                    p2MaxPerTeam = Math.max(p2MaxPerTeam, take - 1);
                    subZoneDescriptions.push(`Zona ${zIdx} Estímulo (${take} eq)`);
                    left -= take;
                    zIdx += 1;
                }
            }
            if (n !== 14) {
                adaptations.push(`Adaptación automática (+50) para ${n} equipos: Fase 1 en 4 zonas (${zoneSizes.join(', ')})${proposedInterzonalCount ? ` con ${proposedInterzonalCount} interzonales` : ''} → ${subZoneDescriptions.join(' + ')}.`);
            }
        } else if (effectiveScheme === 'triangulares_3z' && zCount === 3) {
            champZonesCount = 2;
            champZoneSize = 3;
            p2Matches = rrMatchCount(3) * 2;
            p2MinPerTeam = 2;
            p2MaxPerTeam = 2;
            subZoneDescriptions = ['Zona 1 Campeonato (3 eq)', 'Zona 2 Campeonato (3 eq)'];

            const tierSizes = [];
            for (let r = 2; r < maxSize; r += 1) {
                const countAtRank = mockZoneTables.filter(zt => zt.standings.length > r).length;
                if (countAtRank >= 2) {
                    tierSizes.push(countAtRank);
                } else if (countAtRank === 1 && tierSizes.length > 0) {
                    tierSizes[tierSizes.length - 1] += 1;
                    adaptations.push(`Como las 3 zonas tienen tamaños (${zoneSizes.join(', ')}), el último equipo de la zona de ${maxSize} se integra a la última sub-zona estímulo (4 equipos) para que nadie quede sin jugar la 2.ª fase.`);
                }
            }
            tierSizes.forEach((sz, idx) => {
                p2Matches += rrMatchCount(sz);
                p2MinPerTeam = Math.min(p2MinPerTeam, sz - 1);
                p2MaxPerTeam = Math.max(p2MaxPerTeam, sz - 1);
                subZoneDescriptions.push(`Zona ${idx + 3} (${sz} eq)`);
            });
            if (n !== 18 && !adaptations.length) {
                adaptations.push(`Adaptación automática (+60) para ${n} equipos: 3 zonas (${zoneSizes.join(', ')})${proposedInterzonalCount ? ` con ${proposedInterzonalCount} interzonales` : ''} → ${subZoneDescriptions.length} sub-zonas por puesto.`);
            }
        } else {
            // general_split (ej. 2 zonas -> Z1 Campeonato de 4 + Z2 Estímulo)
            const topCount = Math.min(n, zCount * 2);
            const rem = n - topCount;
            champZonesCount = topCount >= 6 ? 2 : 1;
            champZoneSize = champZonesCount === 2 ? Math.ceil(topCount / 2) : topCount;
            p2Matches = champZonesCount === 2
                ? rrMatchCount(Math.ceil(topCount / 2)) + rrMatchCount(Math.floor(topCount / 2))
                : rrMatchCount(topCount);
            p2MinPerTeam = Math.max(1, champZoneSize - 1);
            p2MaxPerTeam = Math.max(1, champZoneSize - 1);
            subZoneDescriptions = champZonesCount === 2
                ? ['Zona 1 Campeonato', 'Zona 2 Campeonato']
                : [`Zona Campeonato (${topCount} eq)`];
            if (rem >= 2) {
                p2Matches += rrMatchCount(rem);
                p2MinPerTeam = Math.min(p2MinPerTeam, rem - 1);
                p2MaxPerTeam = Math.max(p2MaxPerTeam, rem - 1);
                subZoneDescriptions.push(`Zona Estímulo (${rem} eq)`);
            }
        }

        phasesSummary.push({
            phase: 2,
            title: 'Fase 2 · Reclasificación en Sub-zonas (Todos contra todos)',
            detail: subZoneDescriptions.join(' · '),
            matches: p2Matches
        });

        const includeThird = effectiveConfig.thirdPlace !== false;
        const includePlacements = effectiveConfig.placementCrosses !== false;
        let p3Matches = 2 + 1 + (includeThird ? 1 : 0); // Semis + Final + 3°/4°
        let placementDesc = `Semifinales, Gran Final${includeThird ? ' y 3.º/4.º puesto' : ''}`;
        if (champZonesCount === 2 && includePlacements) {
            if (champZoneSize >= 3) {
                p3Matches += 1;
                placementDesc += ' + cruce 5.º/6.º puesto (3.º Z1 vs 3.º Z2)';
            }
            if (champZoneSize >= 4) {
                p3Matches += 1;
                placementDesc += ' + cruce 7.º/8.º puesto (4.º Z1 vs 4.º Z2)';
            }
        }
        placementDesc += '. Las sub-zonas Estímulo definen posiciones directamente por su tabla sin partidos extra.';

        phasesSummary.push({
            phase: 3,
            title: 'Fase 3 · Semifinales y Definición de Puestos',
            detail: placementDesc,
            matches: p3Matches
        });

        const p1Total = p1IntraMatches + proposedInterzonalCount;
        return {
            teamCount: n,
            canApplyDirectly: true,
            effectiveConfig,
            proposedZones,
            proposedInterzonalCount,
            interzonalNote,
            adaptations,
            phasesSummary,
            totalTournamentMatches: p1Total + p2Matches + p3Matches,
            minMatchesPerTeam: p1MinPerTeam + (p2MinPerTeam === 99 ? 0 : p2MinPerTeam),
            maxMatchesPerTeam: p1MaxPerTeam + p2MaxPerTeam + 2
        };
    }

    // ZONAS_ELIMINATORIAS
    if (effectiveConfig.formatId === 'ZONAS_ELIMINATORIAS') {
        let advancing;
        if ((effectiveConfig.qualificationMode || 'general_top_n') === 'per_zone') {
            let qpz = Math.max(1, Number(effectiveConfig.qualifiersPerZone || 2));
            if (qpz > minSize) {
                qpz = minSize;
                effectiveConfig.qualifiersPerZone = qpz;
                adaptations.push(`Se ajustaron los clasificados por zona a ${qpz} según el tamaño de las zonas (${minSize} equipos).`);
            }
            const maxExtra = Math.max(0, n - proposedZones.length * qpz);
            if (Number(effectiveConfig.bestOthers || 0) > maxExtra) {
                effectiveConfig.bestOthers = maxExtra;
            }
            advancing = proposedZones.length * qpz + Number(effectiveConfig.bestOthers || 0);
        } else {
            const requested = Number(effectiveConfig.qualifiersTotal || 8);
            if (requested > n) {
                effectiveConfig.qualifiersTotal = n;
                adaptations.push(`Se adaptó el cuadro eliminatorio de Top ${requested} a los ${n} equipos reales (con descansos automáticos para los mejores clasificados, sin partidos ficticios).`);
            }
            advancing = Number(effectiveConfig.qualifiersTotal || n);
        }
        const hasThird = Boolean(effectiveConfig.thirdPlace) && advancing >= 4;
        const koMatches = Math.max(1, advancing - 1) + (hasThird ? 1 : 0);
        const koRounds = Math.ceil(Math.log2(Math.max(2, advancing)));
        phasesSummary.push({
            phase: 2,
            title: `Fase 2 · Eliminatorias (${advancing} clasificados)`,
            detail: `Cuadro eliminatorio directo hasta Campeón${hasThird ? ' con 3.º y 4.º puesto' : ''}.`,
            matches: koMatches
        });
        return {
            teamCount: n,
            canApplyDirectly: true,
            effectiveConfig,
            proposedZones,
            proposedInterzonalCount,
            interzonalNote,
            adaptations,
            phasesSummary,
            totalTournamentMatches: p1IntraMatches + proposedInterzonalCount + koMatches,
            minMatchesPerTeam: p1MinPerTeam,
            maxMatchesPerTeam: p1MaxPerTeam + koRounds
        };
    }

    // ZONAS_ZONA_FINAL o PERSONALIZADO
    let extraMatches = 0;
    if (effectiveConfig.formatId === 'ZONAS_ZONA_FINAL') {
        if ((effectiveConfig.qualificationMode || 'per_zone') === 'per_zone') {
            if (Number(effectiveConfig.qualifiersPerZone || 2) > minSize) {
                effectiveConfig.qualifiersPerZone = minSize;
            }
        } else if (Number(effectiveConfig.qualifiersTotal || 4) > n) {
            effectiveConfig.qualifiersTotal = n;
        }
        const adv = (effectiveConfig.qualificationMode || 'per_zone') === 'per_zone'
            ? Math.min(n, proposedZones.length * Number(effectiveConfig.qualifiersPerZone || 2) + Number(effectiveConfig.bestOthers || 0))
            : Math.min(n, Number(effectiveConfig.qualifiersTotal || 4));
        extraMatches = rrMatchCount(adv) * Number(effectiveConfig.finalVueltas || 1);
        phasesSummary.push({
            phase: 2,
            title: `Fase 2 · Zona Final (${adv} clasificados)`,
            detail: `Todos contra todos por el título (${effectiveConfig.carryOverMode === 'carry_over' ? 'conserva resultados previos' : 'arranca en 0 puntos'}).`,
            matches: extraMatches
        });
    }

    return {
        teamCount: n,
        canApplyDirectly: true,
        effectiveConfig,
        proposedZones,
        proposedInterzonalCount,
        interzonalNote,
        adaptations,
        phasesSummary,
        totalTournamentMatches: p1IntraMatches + proposedInterzonalCount + extraMatches,
        minMatchesPerTeam: p1MinPerTeam,
        maxMatchesPerTeam: p1MaxPerTeam + (extraMatches ? 3 : 0)
    };
};

export const ZoneDistributionEngine = {
    computeBalancedZoneSizes,
    recommendZoneCount,
    planInterzonalPairings,
    buildCompetitionProposal,

    // Obtiene la propuesta adaptativa leyendo los equipos, zonas y formato actuales de la categoría.
    getCategoryProposal(torneoId, categoriaId, draftFormatConfig = null) {
        const teams = DataManager.getTeamsByTournamentAndCategory(torneoId, categoriaId);
        const zones = DataManager.getZonesByTournamentAndCategory(torneoId, categoriaId);
        const rawFormat = draftFormatConfig || DataManager.getCategoryFormatConfig(torneoId, categoriaId);
        return buildCompetitionProposal({ teams, zones, formatConfig: rawFormat });
    },

    // Aplica bajo confirmación explícita del organizador la estructura de zonas propuesta
    // (creando/ajustando zonas sin destruir partidos finalizados y repartiendo equipos equilibradamente).
    applyProposalToCategory(torneoId, categoriaId, options = {}) {
        const teams = DataManager.getTeamsByTournamentAndCategory(torneoId, categoriaId);
        const existingZones = DataManager.getZonesByTournamentAndCategory(torneoId, categoriaId);
        const existingMatches = DataManager.getMatchesByTournamentAndCategory(torneoId, categoriaId);
        if (existingMatches.some(m => m.estado === 'finalizado')) {
            throw new Error('No se puede redistribuir la estructura de zonas porque la categoría ya tiene partidos finalizados.');
        }

        const proposal = this.getCategoryProposal(torneoId, categoriaId, options.formatConfig || null);
        if (!proposal.canApplyDirectly) {
            throw new Error(proposal.adaptations[0] || 'No hay suficientes equipos para aplicar la propuesta.');
        }

        // Guarda la configuración adaptada del formato
        DataManager.setCategoryFormatConfig(torneoId, categoriaId, proposal.effectiveConfig);

        const targetCount = proposal.proposedZones.length;
        // Si el formato adaptado no utiliza zonas (ej. Zona Única +68), limpia zonas vacías/previas sin resultados
        if (targetCount === 0) {
            existingMatches.forEach(m => DataManager.removeMatch(m.id));
            existingZones.forEach(z => DataManager.removeZone(z.id));
            return { proposal, zones: [], assignedTeams: teams.length };
        }

        // Si ya había partidos pendientes de una estructura anterior y cambia la distribución, los limpia si se autoriza
        if (options.resetPendingMatches !== false && existingMatches.length > 0) {
            existingMatches.forEach(m => DataManager.removeMatch(m.id));
        }

        // Ajusta cantidad de zonas conservando las existentes en orden
        let currentZones = DataManager.getZonesByTournamentAndCategory(torneoId, categoriaId);
        while (currentZones.length > targetCount) {
            const toRemove = currentZones.pop();
            DataManager.removeZone(toRemove.id);
        }
        const existingNames = new Set(currentZones.map(z => z.nombre.trim().toLocaleLowerCase('es')));
        let letterIdx = 0;
        while (currentZones.length < targetCount) {
            let candidate = `Zona ${zoneLetter(letterIdx)}`;
            while (existingNames.has(candidate.toLocaleLowerCase('es'))) {
                letterIdx += 1;
                candidate = `Zona ${zoneLetter(letterIdx)}`;
            }
            existingNames.add(candidate.toLocaleLowerCase('es'));
            currentZones.push(DataManager.createZone(candidate, categoriaId, torneoId));
            letterIdx += 1;
        }

        currentZones = DataManager.getZonesByTournamentAndCategory(torneoId, categoriaId);

        // Distribuye equipos respetando exactamente los tamaños equilibrados propuestos [4,4,3,3], [6,6,6], etc.
        if (options.distributeTeams !== false) {
            const freshTeams = DataManager.getTeamsByTournamentAndCategory(torneoId, categoriaId);
            const sizes = proposal.proposedZones.map(z => z.size);

            // Respeta cabezas de serie fijas en su zona; el resto se reparte para calzar los cupos exactos
            const lockedTeamIds = new Set(currentZones.map(z => z.liderEquipoId).filter(Boolean));
            freshTeams.forEach(team => {
                if (!lockedTeamIds.has(team.id) && team.zonaId) {
                    const zIdx = currentZones.findIndex(z => z.id === team.zonaId);
                    const countInZone = DataManager.getTeamsByTournamentAndCategory(torneoId, categoriaId)
                        .filter(t => t.zonaId === team.zonaId).length;
                    if (zIdx === -1 || countInZone > sizes[zIdx]) {
                        DataManager.unassignTeamFromZone(team.id);
                    }
                }
            });

            const afterTrim = DataManager.getTeamsByTournamentAndCategory(torneoId, categoriaId);
            const free = afterTrim.filter(t => !t.zonaId);
            if (options.shuffle) {
                for (let i = free.length - 1; i > 0; i -= 1) {
                    const j = Math.floor(Math.random() * (i + 1));
                    [free[i], free[j]] = [free[j], free[i]];
                }
            }

            let cursor = 0;
            currentZones.forEach((zone, idx) => {
                const targetSize = sizes[idx] || 0;
                let count = DataManager.getTeamsByTournamentAndCategory(torneoId, categoriaId)
                    .filter(t => t.zonaId === zone.id).length;
                while (count < targetSize && cursor < free.length) {
                    DataManager.assignTeamToZone(free[cursor].id, zone.id);
                    cursor += 1;
                    count += 1;
                }
            });
        }

        return {
            proposal,
            zones: DataManager.getZonesByTournamentAndCategory(torneoId, categoriaId),
            assignedTeams: DataManager.getTeamsByTournamentAndCategory(torneoId, categoriaId).filter(t => t.zonaId).length
        };
    }
};
