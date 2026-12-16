// Motor oficial e independiente del método CRUCES.
//   Etapa 1: Partidos garantizados del torneo (fase de zonas).
//   Etapa 2: Tabla general oficial (StandingsEngine, sin inventar ni duplicar posiciones).
//   Etapa 3: Dos cruces eliminatorios:
//              - Cruce 1: 1.º de la tabla general vs 4.º de la tabla general.
//              - Cruce 2: 2.º de la tabla general vs 3.º de la tabla general.
//   Etapa 4: Final entre Ganador del Cruce 1 vs Ganador del Cruce 2.
//   IMPORTANTE: Este método NO contempla partido por el tercer puesto.

import { DataManager } from '../data/dataManager.js';
import { StandingsEngine } from './standingsEngine.js';
import { isMatchFinished } from './resultsEngine.js';
import { verifyGuaranteedStageCompleted } from './top16Engine.js';

const getCrossMatches = (torneoId, categoriaId) => DataManager
    .getMatchesByTournamentAndCategory(torneoId, categoriaId)
    .filter(match => match.phase === 'SEMIFINAL')
    .sort((left, right) => Number(left.orden || 0) - Number(right.orden || 0));

const getFinalMatches = (torneoId, categoriaId) => DataManager
    .getMatchesByTournamentAndCategory(torneoId, categoriaId)
    .filter(match => match.phase === 'FINAL');

export const CrucesEngine = {
    verifyGuaranteedStageCompleted,

    getState(torneoId, categoriaId) {
        const guaranteed = verifyGuaranteedStageCompleted(torneoId, categoriaId);
        const crosses = getCrossMatches(torneoId, categoriaId);
        const finals = getFinalMatches(torneoId, categoriaId);
        const crossesFinished = crosses.length === 2 && crosses.every(m => isMatchFinished(m) && Boolean(m.ganadorId));
        const finalFinished = finals.length === 1 && isMatchFinished(finals[0]) && Boolean(finals[0].ganadorId);
        return {
            guaranteedCompleted: guaranteed.ok,
            guaranteedMessage: guaranteed.mensaje,
            hasCrosses: crosses.length > 0,
            crosses,
            crossesFinished,
            hasFinal: finals.length > 0,
            finals,
            finalFinished
        };
    },

    getQualifiedTop4(torneoId, categoriaId, { requireCompleted = true, standingsRules = {} } = {}) {
        if (requireCompleted) {
            const check = verifyGuaranteedStageCompleted(torneoId, categoriaId);
            if (!check.ok) throw new Error(check.mensaje);
        }
        const category = DataManager.getCategory(categoriaId);
        const standingsMode = standingsRules.mode || category?.formatConfig?.standingsMode || 'points_table';
        const general = StandingsEngine.calculateGeneralTable(torneoId, categoriaId, {
            mode: standingsMode,
            tiebreakers: standingsRules.tiebreakers || category?.formatConfig?.tiebreakers,
            pointsSystem: standingsRules.pointsSystem || category?.formatConfig?.pointsSystem,
            phases: ['ZONAS']
        });
        if (general.length < 4) {
            throw new Error(`No se pueden generar los Cruces: se necesitan al menos 4 equipos en la tabla general y hay ${general.length}.`);
        }
        const top4 = general.slice(0, 4).map((row, idx) => ({
            ...row,
            overallRank: idx + 1,
            seed: idx + 1,
            qualificationSource: `Tabla general (#${idx + 1})`
        }));
        if (new Set(top4.map(t => t.id)).size !== 4) {
            throw new Error('La tabla general contiene equipos duplicados.');
        }
        return top4;
    },

    // Etapa 3: Genera automáticamente 1.º vs 4.º y 2.º vs 3.º sin duplicar encuentros.
    generateCrosses(torneoId, categoriaId, preQualified = null) {
        const existing = getCrossMatches(torneoId, categoriaId);
        if (existing.length > 0) {
            return { created: [], matches: existing, alreadyExists: true };
        }

        const qualified = Array.isArray(preQualified) && preQualified.length >= 4
            ? preQualified.slice(0, 4)
            : this.getQualifiedTop4(torneoId, categoriaId, { requireCompleted: true });

        if (new Set(qualified.map(t => t.id)).size !== 4) {
            throw new Error('Los 4 clasificados a Cruces deben ser equipos distintos.');
        }

        const [first, second, third, fourth] = qualified;
        const base = {
            torneoId,
            categoriaId,
            zonaId: null,
            phase: 'SEMIFINAL',
            tipo: 'semifinal',
            estado: 'pendiente',
            confirmado: true,
            fecha: null,
            hora: null,
            cancha: null
        };
        const created = DataManager.addMatches([
            {
                ...base,
                nombreEtapa: 'Cruce 1 (1.º vs 4.º)',
                bracketKey: 'CRUCE_1',
                orden: 1,
                equipoLocalId: first.id,
                equipoVisitanteId: fourth.id,
                seedLocal: 1,
                seedVisitante: 4
            },
            {
                ...base,
                nombreEtapa: 'Cruce 2 (2.º vs 3.º)',
                bracketKey: 'CRUCE_2',
                orden: 2,
                equipoLocalId: second.id,
                equipoVisitanteId: third.id,
                seedLocal: 2,
                seedVisitante: 3
            }
        ]);

        return { created, matches: created, qualified, alreadyExists: false };
    },

    // Etapa 4: Genera la Final (Ganador Cruce 1 vs Ganador Cruce 2). Impide avanzar si faltan resultados y jamás crea 3.º puesto.
    generateFinal(torneoId, categoriaId) {
        const existingFinals = getFinalMatches(torneoId, categoriaId);
        if (existingFinals.length > 0) {
            return { created: [], matches: existingFinals, alreadyExists: true };
        }

        const crosses = getCrossMatches(torneoId, categoriaId);
        if (crosses.length !== 2) {
            throw new Error('Primero debés generar los dos cruces (1.º vs 4.º y 2.º vs 3.º).');
        }
        if (crosses.some(match => !isMatchFinished(match) || !match.ganadorId)) {
            throw new Error('Faltan resultados: deben finalizar ambos cruces antes de generar la final.');
        }

        const [cross1, cross2] = crosses;
        if (cross1.ganadorId === cross2.ganadorId) {
            throw new Error('Los dos cruces registran el mismo equipo ganador.');
        }

        const created = DataManager.addMatches([{
            torneoId,
            categoriaId,
            zonaId: null,
            phase: 'FINAL',
            tipo: 'final',
            nombreEtapa: 'Final (Ganador Cruce 1 vs Ganador Cruce 2)',
            bracketKey: 'FINAL',
            orden: 1,
            equipoLocalId: cross1.ganadorId,
            equipoVisitanteId: cross2.ganadorId,
            seedLocal: cross1.ganadorId === cross1.equipoLocalId ? cross1.seedLocal : cross1.seedVisitante,
            seedVisitante: cross2.ganadorId === cross2.equipoLocalId ? cross2.seedLocal : cross2.seedVisitante,
            sourceMatchIds: [cross1.id, cross2.id],
            sourceLoserMatchIds: [],
            estado: 'pendiente',
            confirmado: true,
            fecha: null,
            hora: null,
            cancha: null
        }]);

        return { created, matches: created, alreadyExists: false };
    },

    // Si ambos cruces ya terminaron y la final aún no existe, la crea automáticamente.
    autoGenerateFinalIfReady(torneoId, categoriaId) {
        const state = this.getState(torneoId, categoriaId);
        if (state.crossesFinished && !state.hasFinal) {
            return this.generateFinal(torneoId, categoriaId);
        }
        return null;
    }
};
