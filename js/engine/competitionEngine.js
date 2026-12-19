// Motor central orquestador de competición N3com.
// Punto único de entrada para los tres métodos oficiales:
//   1. Águilas Doradas  (ZONAS_SUBZONAS y TODOS_CONTRA_TODOS)
//   2. Top 16           (Top16Engine: partidos garantizados → 1.ºv16.º…8.ºv9.º → cuartos → semis → final)
//   3. Cruces           (CrucesEngine: partidos garantizados → 1.ºv4.º y 2.ºv3.º → final sin tercer puesto)

import { DataManager } from '../data/dataManager.js';
import { FormatRegistry } from './formatRegistry.js';
import { ValidationEngine } from './validationEngine.js';
import { FixtureEngine } from './fixtureEngine.js';
import { SchedulingEngine } from './schedulingEngine.js';
import { StandingsEngine } from './standingsEngine.js';
import { ResultsEngine, isMatchFinished, isOfficialMatch } from './resultsEngine.js';
import { QualificationEngine } from './qualificationEngine.js';
import { KnockoutEngine } from './knockoutEngine.js';
import { ReclassificationEngine } from './reclassificationEngine.js';
import { Top16Engine } from './top16Engine.js';
import { CrucesEngine } from './crucesEngine.js';
import { ZoneDistributionEngine } from './zoneDistributionEngine.js';

const resolveStagesForConfig = config => {
    if (config.formatId === 'TOP_16' || config.formatId === 'CRUCES') {
        return [
            {
                type: 'ZONAS',
                groupMode: 'guaranteed',
                qualificationMode: 'general_top_n',
                qualifiersTotal: config.formatId === 'CRUCES' ? 4 : 16,
                seedingMode: 'overall_rank'
            },
            {
                type: 'ELIMINATORIAS',
                thirdPlace: config.formatId === 'CRUCES' ? false : Boolean(config.thirdPlace),
                bracketStyle: 'standard'
            }
        ];
    }
    if (config.formatId === 'TODOS_CONTRA_TODOS') {
        return [
            { type: 'LIGA', vueltas: 1, qualificationMode: 'general_top_n', qualifiersTotal: config.qualifiersTotal || 4 },
            { type: 'ELIMINATORIAS', thirdPlace: Boolean(config.thirdPlace), bracketStyle: 'standard' }
        ];
    }
    if (config.formatId === 'ZONAS_SUBZONAS') {
        return [
            { type: 'ZONAS', groupMode: config.groupMode || 'round_robin', qualifiersPerZone: config.qualifiersPerZone || 2 },
            { type: 'SUBZONAS', subZoneScheme: config.subZoneScheme || 'auto' },
            { type: 'ELIMINATORIAS', thirdPlace: config.thirdPlace !== false, placementCrosses: config.placementCrosses !== false }
        ];
    }
    return [];
};

export const CompetitionEngine = {
    FormatRegistry,
    ValidationEngine,
    FixtureEngine,
    SchedulingEngine,
    StandingsEngine,
    ResultsEngine,
    QualificationEngine,
    KnockoutEngine,
    ReclassificationEngine,
    Top16Engine,
    CrucesEngine,
    ZoneDistributionEngine,

    listFormats() {
        return FormatRegistry.list();
    },

    getCategoryFormat(torneoId, categoriaId) {
        const raw = DataManager.getCategoryFormatConfig(torneoId, categoriaId);
        return FormatRegistry.resolve(raw);
    },

    setCategoryFormat(torneoId, categoriaId, formatConfig) {
        const teams = DataManager.getTeamsByTournamentAndCategory(torneoId, categoriaId);
        const zones = DataManager.getZonesByTournamentAndCategory(torneoId, categoriaId);
        const { config } = FormatRegistry.resolve(formatConfig);
        const context = {};
        if (teams.length) context.teamCount = teams.length;
        if (zones.length) context.zoneCount = zones.length;
        const validation = FormatRegistry.validate(config, context);
        if (!validation.valid) {
            throw new Error(validation.errors.join(' '));
        }
        DataManager.setCategoryFormatConfig(torneoId, categoriaId, config);
        return { config, warnings: validation.warnings };
    },

    validateCategorySetup(torneoId, categoriaId) {
        const teams = DataManager.getTeamsByTournamentAndCategory(torneoId, categoriaId);
        const zones = DataManager.getZonesByTournamentAndCategory(torneoId, categoriaId);
        const { definition, config } = this.getCategoryFormat(torneoId, categoriaId);
        const errors = [];
        const warnings = [];

        const teamCheck = ValidationEngine.validateTeamsUnique(teams);
        errors.push(...teamCheck.errors);

        const formatCheck = FormatRegistry.validate(config, { teamCount: teams.length, zoneCount: zones.length });
        errors.push(...formatCheck.errors);
        warnings.push(...formatCheck.warnings);

        const stages = resolveStagesForConfig(config);
        const needsZones = definition.requiresZones || stages[0]?.type === 'ZONAS';
        if (needsZones) {
            if (!zones.length) errors.push('Este formato requiere crear al menos una zona.');
            if (teams.some(team => !team.zonaId)) errors.push('Todos los equipos deben tener una zona asignada.');
            zones.forEach(zone => {
                const count = teams.filter(team => team.zonaId === zone.id).length;
                if (count > 0 && count < 2) errors.push(`${zone.nombre} debe tener al menos 2 equipos.`);
            });
        }

        return { valid: errors.length === 0, errors, warnings, definition, config };
    },

    buildCompetitionProposal(torneoId, categoriaId, draftConfig = null) {
        return ZoneDistributionEngine.getCategoryProposal(torneoId, categoriaId, draftConfig);
    },

    applyCompetitionProposal(torneoId, categoriaId, options = {}) {
        return ZoneDistributionEngine.applyProposalToCategory(torneoId, categoriaId, options);
    },

    generateInitialFixture(torneoId, categoriaId, options = {}) {
        return FixtureEngine.generateInitialFixture(torneoId, categoriaId, options);
    },

    confirmFixture(torneoId, categoriaId, phases = null) {
        return FixtureEngine.confirmDraftMatches(torneoId, categoriaId, phases);
    },

    scheduleTournament(torneoId) {
        return SchedulingEngine.scheduleTournament(torneoId);
    },

    recordResult(matchId, sets, options = {}) {
        DataManager.updateMatchResult(matchId, sets, options);
    },

    getStandings(torneoId, categoriaId, options = {}) {
        const { config } = this.getCategoryFormat(torneoId, categoriaId);
        const general = StandingsEngine.calculateGeneralTable(torneoId, categoriaId, options);
        const byZone = StandingsEngine.calculateZoneTables(torneoId, categoriaId, options);
        const matches = DataManager.getMatchesByTournamentAndCategory(torneoId, categoriaId);
        const hasSubZones = matches.some(match => match.phase === 'ZONA_FINAL' && match.subZoneId);
        const subZones = hasSubZones ? ReclassificationEngine.getSubZoneStandings(torneoId, categoriaId) : [];
        const finalClassification = StandingsEngine.calculateFinalClassification(torneoId, categoriaId);
        return { general, byZone, subZones, finalClassification, formatId: config.formatId };
    },

    getQualifiedTeams(torneoId, categoriaId, options = {}) {
        const { config } = this.getCategoryFormat(torneoId, categoriaId);
        if (config.formatId === 'TOP_16') {
            return Top16Engine.getQualifiedTop16(torneoId, categoriaId, {
                requireCompleted: options.requireCompleted !== false,
                standingsRules: {
                    mode: config.standingsMode || 'points_table',
                    tiebreakers: config.tiebreakers,
                    pointsSystem: config.pointsSystem
                }
            });
        }
        if (config.formatId === 'CRUCES') {
            return CrucesEngine.getQualifiedTop4(torneoId, categoriaId, {
                requireCompleted: options.requireCompleted !== false,
                standingsRules: {
                    mode: config.standingsMode || 'points_table',
                    tiebreakers: config.tiebreakers,
                    pointsSystem: config.pointsSystem
                }
            });
        }
        const stages = resolveStagesForConfig(config);
        const sourceStage = stages[0] || {};
        const sourcePhases = sourceStage.type === 'LIGA' ? ['LIGA'] : (options.sourcePhases || ['ZONAS']);
        return QualificationEngine.qualifyTeams(torneoId, categoriaId, {
            qualificationMode: options.qualificationMode ?? sourceStage.qualificationMode ?? config.qualificationMode ?? 'general_top_n',
            qualifiersTotal: options.qualifiersTotal ?? sourceStage.qualifiersTotal ?? config.qualifiersTotal,
            qualifiersPerZone: options.qualifiersPerZone ?? sourceStage.qualifiersPerZone ?? config.qualifiersPerZone ?? 2,
            bestOthers: options.bestOthers ?? sourceStage.bestOthers ?? config.bestOthers ?? 0,
            seedingMode: options.seedingMode ?? sourceStage.seedingMode ?? config.seedingMode ?? 'overall_rank',
            requireCompleted: options.requireCompleted !== false,
            sourcePhases,
            standingsRules: {
                mode: config.standingsMode || 'points_table',
                tiebreakers: config.tiebreakers,
                pointsSystem: config.pointsSystem
            }
        });
    },

    // Avanza automáticamente a la siguiente etapa prevista por el método (sub-zonas, cruces o eliminatorias).
    advanceStage(torneoId, categoriaId, options = {}) {
        const { config } = this.getCategoryFormat(torneoId, categoriaId);
        const stages = resolveStagesForConfig(config);
        const matches = DataManager.getMatchesByTournamentAndCategory(torneoId, categoriaId);

        const hasSubZones = matches.some(match => match.phase === 'ZONA_FINAL' && match.subZoneId);
        const hasKnockout = matches.some(match => KnockoutEngine.ALL_KNOCKOUT_PHASES.includes(match.phase));

        // 1. Águilas Doradas (+50 / +60): Zonas → Sub-zonas → Semifinales, puestos y Final
        if (config.formatId === 'ZONAS_SUBZONAS') {
            if (!hasSubZones) {
                const result = ReclassificationEngine.generateSubZoneMatches(torneoId, categoriaId, {
                    subZoneScheme: config.subZoneScheme || 'auto',
                    qualifiersPerZone: config.qualifiersPerZone || 2,
                    confirmImmediately: options.confirmImmediately !== false
                });
                if (options.schedule && result.created.length) {
                    try {
                        SchedulingEngine.scheduleTournament(torneoId);
                    } catch (error) {
                        result.created.forEach(m => { try { DataManager.removeMatch(m.id); } catch { /* noop */ } });
                        throw error;
                    }
                }
                return { stage: 'SUBZONAS', ...result };
            }
            if (!hasKnockout) {
                const result = ReclassificationEngine.generateChampionshipFinals(torneoId, categoriaId, {
                    thirdPlace: options.thirdPlace ?? config.thirdPlace !== false,
                    placementCrosses: options.placementCrosses ?? config.placementCrosses !== false
                });
                if (options.schedule && result.created.length) {
                    try {
                        SchedulingEngine.scheduleTournament(torneoId);
                    } catch (error) {
                        result.created.forEach(m => { try { DataManager.removeMatch(m.id); } catch { /* noop */ } });
                        throw error;
                    }
                }
                return { stage: 'ELIMINATORIAS', ...result };
            }
            return { stage: 'FINAL', created: [], alreadyExists: true };
        }

        // 2. Cruces: Partidos garantizados → 1.º vs 4.º y 2.º vs 3.º → Final (sin tercer puesto)
        if (config.formatId === 'CRUCES') {
            const state = CrucesEngine.getState(torneoId, categoriaId);
            let result;
            let stageLabel;
            if (!state.hasCrosses) {
                const qualified = CrucesEngine.getQualifiedTop4(torneoId, categoriaId, { requireCompleted: true });
                result = CrucesEngine.generateCrosses(torneoId, categoriaId, qualified);
                stageLabel = 'CRUCES';
            } else if (!state.hasFinal) {
                result = CrucesEngine.generateFinal(torneoId, categoriaId);
                stageLabel = 'FINAL';
            } else {
                if (options.schedule && state.finals.some(f => !f.fecha)) {
                    SchedulingEngine.scheduleTournament(torneoId);
                }
                const currentFinals = DataManager.getMatchesByTournamentAndCategory(torneoId, categoriaId)
                    .filter(m => m.phase === 'FINAL');
                return { stage: 'FINAL', created: [], matches: currentFinals, alreadyExists: true };
            }
            if (options.schedule && result.created.length) {
                try {
                    SchedulingEngine.scheduleTournament(torneoId);
                } catch (error) {
                    result.created.forEach(m => { try { DataManager.removeMatch(m.id); } catch { /* noop */ } });
                    throw error;
                }
            }
            return { stage: stageLabel, ...result };
        }

        // 3. Top 16: Partidos garantizados → Octavos (1v16, 2v15 ... 8v9), Cuartos, Semifinales y Final
        if (config.formatId === 'TOP_16') {
            if (!hasKnockout) {
                const result = Top16Engine.generateBracket(torneoId, categoriaId, {
                    thirdPlace: Boolean(options.thirdPlace ?? config.thirdPlace)
                });
                if (options.schedule && result.created.length) {
                    try {
                        SchedulingEngine.scheduleTournament(torneoId);
                    } catch (error) {
                        result.created.forEach(m => { try { DataManager.removeMatch(m.id); } catch { /* noop */ } });
                        throw error;
                    }
                }
                return { stage: 'TOP_16', ...result };
            }
            // Si existía un cuadro progresivo histórico con solo Octavos/Cuartos/Semis, avanza la siguiente ronda
            const hasFinal = matches.some(m => m.phase === 'FINAL');
            if (!hasFinal) {
                const result = KnockoutEngine.advanceProgressiveRound(torneoId, categoriaId, {
                    reseed: false,
                    thirdPlace: Boolean(options.thirdPlace ?? config.thirdPlace)
                });
                if (options.schedule && result.created?.length) {
                    try {
                        SchedulingEngine.scheduleTournament(torneoId);
                    } catch (error) {
                        result.created.forEach(m => { try { DataManager.removeMatch(m.id); } catch { /* noop */ } });
                        throw error;
                    }
                }
                return { stage: result.phase, ...result };
            }
            return { stage: 'FINAL', created: [], alreadyExists: true };
        }

        // 4. Águilas Doradas (+68 Zona única): Todos contra todos → Semifinales (1v4, 2v3), Final y 3.º/4.º
        const knockoutStageIndex = stages.findIndex(stage => stage.type === 'ELIMINATORIAS');
        if (knockoutStageIndex > 0 && !hasKnockout) {
            const knockoutStage = stages[knockoutStageIndex];
            const prevStage = stages[knockoutStageIndex - 1];
            const qualified = this.getQualifiedTeams(torneoId, categoriaId, {
                qualificationMode: prevStage.qualificationMode ?? config.qualificationMode ?? 'general_top_n',
                qualifiersTotal: prevStage.qualifiersTotal ?? config.qualifiersTotal,
                seedingMode: prevStage.seedingMode ?? config.seedingMode ?? 'overall_rank',
                sourcePhases: ['LIGA']
            });

            const result = KnockoutEngine.generateBracket(torneoId, categoriaId, qualified, {
                thirdPlace: Boolean(options.thirdPlace ?? knockoutStage.thirdPlace ?? config.thirdPlace)
            });
            if (options.schedule && result.created.length) {
                try {
                    SchedulingEngine.scheduleTournament(torneoId);
                } catch (error) {
                    result.created.forEach(m => { try { DataManager.removeMatch(m.id); } catch { /* noop */ } });
                    throw error;
                }
            }
            return { stage: 'ELIMINATORIAS', ...result };
        }

        if (hasKnockout) {
            return { stage: 'FINAL', created: [], alreadyExists: true };
        }

        throw new Error('Este método no contempla una etapa eliminatoria adicional.');
    },

    getCategoryStatus(torneoId, categoriaId) {
        const { definition, config } = this.getCategoryFormat(torneoId, categoriaId);
        const stages = resolveStagesForConfig(config);
        const matches = DataManager.getMatchesByTournamentAndCategory(torneoId, categoriaId);
        const official = matches.filter(isOfficialMatch);
        const finished = official.filter(isMatchFinished);
        const finalClassification = StandingsEngine.calculateFinalClassification(torneoId, categoriaId);

        return {
            formatId: config.formatId,
            formatName: definition.name,
            stages: stages.map(stage => stage.type),
            totalMatches: matches.length,
            officialMatches: official.length,
            draftMatches: matches.length - official.length,
            finishedMatches: finished.length,
            completed: Boolean(finalClassification),
            champion: finalClassification?.[0] || null
        };
    }
};
