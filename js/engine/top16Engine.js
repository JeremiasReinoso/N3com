// Motor oficial del método TOP 16.
// 1. Verifica finalización completa de la etapa de partidos garantizados.
// 2. Obtiene la tabla general oficial (StandingsEngine) y valida que existan al menos 16 equipos reales.
// 3. Genera los 8 octavos de final exactos:
//      1.º vs 16.º, 2.º vs 15.º, 3.º vs 14.º, 4.º vs 13.º,
//      5.º vs 12.º, 6.º vs 11.º, 7.º vs 10.º, 8.º vs 9.º.
// 4. Enlaza Cuartos de final, Semifinales y Final mediante sourceMatchIds para que los ganadores
//    avancen automáticamente a la siguiente instancia al cargarse cada resultado.

import { DataManager } from '../data/dataManager.js';
import { StandingsEngine } from './standingsEngine.js';
import { isMatchFinished, isOfficialMatch } from './resultsEngine.js';

export const TOP16_OCTAVOS_PAIRS = Object.freeze([
    [1, 16],
    [2, 15],
    [3, 14],
    [4, 13],
    [5, 12],
    [6, 11],
    [7, 10],
    [8, 9]
]);

// Ramas de cuartos de final a partir del índice (0..7) de TOP16_OCTAVOS_PAIRS:
// (1v16) vs (8v9), (4v13) vs (5v12), (2v15) vs (7v10), (3v14) vs (6v11).
const QUARTERFINAL_OCTAVO_INDEX_PAIRS = Object.freeze([
    [0, 7],
    [3, 4],
    [1, 6],
    [2, 5]
]);

export const verifyGuaranteedStageCompleted = (torneoId, categoriaId, { requiredMatches = null } = {}) => {
    const tournament = DataManager.getTournament(torneoId);
    const category = DataManager.getCategory(categoriaId);
    const teams = DataManager.getTeamsByTournamentAndCategory(torneoId, categoriaId);
    const allMatches = DataManager.getMatchesByTournamentAndCategory(torneoId, categoriaId);
    const groupMatches = allMatches.filter(m => m.phase === 'ZONAS' || m.interzonal || m.tipo === 'cruce_especial');

    const drafts = groupMatches.filter(m => !isOfficialMatch(m));
    if (drafts.length > 0) {
        return {
            ok: false,
            mensaje: `Hay ${drafts.length} partido${drafts.length === 1 ? '' : 's'} en borrador sin confirmar en la etapa inicial.`
        };
    }

    const official = groupMatches.filter(isOfficialMatch);
    if (!official.length) {
        return {
            ok: false,
            mensaje: 'Aún no se generaron ni confirmaron los partidos garantizados.'
        };
    }

    const pending = official.filter(m => !isMatchFinished(m));
    if (pending.length > 0) {
        return {
            ok: false,
            mensaje: `Faltan ${pending.length} partido${pending.length === 1 ? '' : 's'} por finalizar en la etapa de partidos garantizados.`
        };
    }

    const required = Number(
        requiredMatches
        ?? category?.formatConfig?.guaranteedMatches
        ?? tournament?.partidos_asegurados
        ?? 1
    );
    if (Number.isInteger(required) && required >= 1 && teams.length > 0) {
        const incomplete = teams.filter(team => {
            const played = official.filter(m => m.equipoLocalId === team.id || m.equipoVisitanteId === team.id).length;
            return played < required;
        });
        if (incomplete.length > 0) {
            return {
                ok: false,
                mensaje: `Faltan partidos garantizados para: ${incomplete.map(t => t.nombre).join(', ')}.`
            };
        }
    }

    return { ok: true, total: official.length, finished: official.length, pending: 0, mensaje: 'Etapa de partidos garantizados completada.' };
};

export const Top16Engine = {
    TOP16_OCTAVOS_PAIRS,
    verifyGuaranteedStageCompleted,

    getQualifiedTop16(torneoId, categoriaId, { requireCompleted = true, standingsRules = {} } = {}) {
        if (requireCompleted) {
            const check = verifyGuaranteedStageCompleted(torneoId, categoriaId);
            if (!check.ok) throw new Error(check.mensaje);
        }
        const general = StandingsEngine.calculateGeneralTable(torneoId, categoriaId, {
            ...standingsRules,
            phases: ['ZONAS']
        });
        if (general.length < 16) {
            throw new Error(`No se puede generar el Top 16: se necesitan al menos 16 equipos clasificados y la categoría tiene ${general.length}.`);
        }
        return general.slice(0, 16).map((row, idx) => ({
            ...row,
            overallRank: idx + 1,
            seed: idx + 1,
            qualificationSource: `Top 16 (#${idx + 1})`
        }));
    },

    generateBracket(torneoId, categoriaId, options = {}) {
        const existing = DataManager.getMatchesByTournamentAndCategory(torneoId, categoriaId)
            .filter(m => ['TOP_16', 'TOP_8', 'SEMIFINAL', 'THIRD_PLACE', 'FINAL'].includes(m.phase));
        if (existing.length > 0) {
            return { created: [], matches: existing, alreadyExists: true };
        }

        const category = DataManager.getCategory(categoriaId);
        const standingsMode = category?.formatConfig?.standingsMode || 'points_table';
        const qualified = this.getQualifiedTop16(torneoId, categoriaId, {
            requireCompleted: options.requireCompleted !== false,
            standingsRules: {
                mode: standingsMode,
                tiebreakers: category?.formatConfig?.tiebreakers,
                pointsSystem: category?.formatConfig?.pointsSystem
            }
        });

        const createdAll = [];
        try {
            // 1. Octavos de final: 1.º vs 16.º, 2.º vs 15.º ... 8.º vs 9.º
            const octavosPayload = TOP16_OCTAVOS_PAIRS.map(([seedA, seedB], index) => ({
                torneoId,
                categoriaId,
                zonaId: null,
                phase: 'TOP_16',
                tipo: 'top_16',
                nombreEtapa: `Octavos de final ${index + 1} (${seedA}.º vs ${seedB}.º)`,
                bracketKey: `TOP_16_${index + 1}`,
                equipoLocalId: qualified[seedA - 1].id,
                equipoVisitanteId: qualified[seedB - 1].id,
                seedLocal: seedA,
                seedVisitante: seedB,
                sourceMatchIds: [],
                sourceLoserMatchIds: [],
                fecha: null,
                hora: null,
                cancha: null,
                orden: index + 1,
                estado: 'pendiente',
                confirmado: true
            }));
            const octavos = DataManager.addMatches(octavosPayload);
            createdAll.push(...octavos);

            // 2. Cuartos de final (los ganadores de octavos avanzan automáticamente)
            const cuartosPayload = QUARTERFINAL_OCTAVO_INDEX_PAIRS.map(([idxLeft, idxRight], index) => ({
                torneoId,
                categoriaId,
                zonaId: null,
                phase: 'TOP_8',
                tipo: 'top_8',
                nombreEtapa: `Cuartos de final ${index + 1}`,
                bracketKey: `TOP_8_${index + 1}`,
                equipoLocalId: null,
                equipoVisitanteId: null,
                seedLocal: null,
                seedVisitante: null,
                sourceMatchIds: [octavos[idxLeft].id, octavos[idxRight].id],
                sourceLoserMatchIds: [],
                fecha: null,
                hora: null,
                cancha: null,
                orden: index + 1,
                estado: 'pendiente',
                confirmado: true
            }));
            const cuartos = DataManager.addMatches(cuartosPayload);
            createdAll.push(...cuartos);

            // 3. Semifinales
            const semisPayload = [[0, 1], [2, 3]].map(([qLeft, qRight], index) => ({
                torneoId,
                categoriaId,
                zonaId: null,
                phase: 'SEMIFINAL',
                tipo: 'semifinal',
                nombreEtapa: `Semifinal ${index + 1}`,
                bracketKey: `SEMIFINAL_${index + 1}`,
                equipoLocalId: null,
                equipoVisitanteId: null,
                seedLocal: null,
                seedVisitante: null,
                sourceMatchIds: [cuartos[qLeft].id, cuartos[qRight].id],
                sourceLoserMatchIds: [],
                fecha: null,
                hora: null,
                cancha: null,
                orden: index + 1,
                estado: 'pendiente',
                confirmado: true
            }));
            const semis = DataManager.addMatches(semisPayload);
            createdAll.push(...semis);

            // 4. Tercer puesto opcional (solo si fue solicitado explícitamente) y Final
            const closingPayload = [];
            if (options.thirdPlace) {
                closingPayload.push({
                    torneoId,
                    categoriaId,
                    zonaId: null,
                    phase: 'THIRD_PLACE',
                    tipo: 'tercer_puesto',
                    nombreEtapa: 'Tercer puesto',
                    bracketKey: 'THIRD_PLACE_1',
                    equipoLocalId: null,
                    equipoVisitanteId: null,
                    seedLocal: null,
                    seedVisitante: null,
                    sourceMatchIds: [],
                    sourceLoserMatchIds: [semis[0].id, semis[1].id],
                    fecha: null,
                    hora: null,
                    cancha: null,
                    orden: 1,
                    estado: 'pendiente',
                    confirmado: true
                });
            }
            closingPayload.push({
                torneoId,
                categoriaId,
                zonaId: null,
                phase: 'FINAL',
                tipo: 'final',
                nombreEtapa: 'Final',
                bracketKey: 'FINAL_1',
                equipoLocalId: null,
                equipoVisitanteId: null,
                seedLocal: null,
                seedVisitante: null,
                sourceMatchIds: [semis[0].id, semis[1].id],
                sourceLoserMatchIds: [],
                fecha: null,
                hora: null,
                cancha: null,
                orden: 1,
                estado: 'pendiente',
                confirmado: true
            });
            createdAll.push(...DataManager.addMatches(closingPayload));
        } catch (error) {
            createdAll.forEach(m => { try { DataManager.removeMatch(m.id); } catch { /* noop */ } });
            throw error;
        }

        return {
            created: createdAll,
            matches: createdAll,
            qualified,
            alreadyExists: false
        };
    }
};
