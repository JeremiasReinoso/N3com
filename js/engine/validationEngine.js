// Motor de validación central para los tres métodos oficiales de competencia (Águilas Doradas, Top 16 y Cruces),
// equipos, fixtures y cuadros eliminatorios.

import { isMatchFinished } from './resultsEngine.js';

export const SUPPORTED_FORMATS = Object.freeze([
    'TOP_16',             // Método Top 16
    'CRUCES',             // Método Cruces
    'ZONAS_SUBZONAS',     // Método Águilas Doradas (+50 / +60)
    'TODOS_CONTRA_TODOS'  // Método Águilas Doradas (+68 / adaptación zona única)
]);

const LEGACY_ALIASES = Object.freeze({
    ZONAS_ELIMINATORIAS: 'TOP_16'
});

export const SUPPORTED_STANDINGS_MODES = Object.freeze(['wins', 'points_table', 'legacy_pf']);

const isPositiveInt = value => Number.isInteger(Number(value)) && Number(value) >= 1;

export const validateTeamsUnique = teams => {
    const errors = [];
    if (!Array.isArray(teams)) return { valid: false, errors: ['La lista de equipos no es válida.'] };
    const seenIds = new Set();
    const seenNames = new Set();
    teams.forEach(team => {
        if (!team?.id) errors.push('Existe un equipo sin identificador.');
        else if (seenIds.has(team.id)) errors.push(`Equipo duplicado por ID: ${team.id}.`);
        else seenIds.add(team.id);

        const normalizedName = String(team?.nombre || '').trim().toLocaleLowerCase('es');
        if (!normalizedName) errors.push('Existe un equipo sin nombre.');
        else if (seenNames.has(normalizedName)) errors.push(`Nombre de equipo duplicado: ${team.nombre}.`);
        else seenNames.add(normalizedName);
    });
    return { valid: errors.length === 0, errors };
};

export const validateFormatConfig = (config, context = {}) => {
    const errors = [];
    const warnings = [];
    if (!config || typeof config !== 'object') {
        return { valid: false, errors: ['Debe especificar una configuración de método válida.'], warnings };
    }

    const rawId = String(config.formatId || config.format || 'TOP_16').trim().toUpperCase();
    const formatId = LEGACY_ALIASES[rawId] || rawId;
    if (!SUPPORTED_FORMATS.includes(formatId)) {
        errors.push(`Método de competencia retirado o no reconocido: "${rawId}".`);
        return { valid: false, errors, warnings };
    }

    const teamCount = context.teamCount !== undefined ? Number(context.teamCount) : null;
    const zoneCount = context.zoneCount !== undefined ? Number(context.zoneCount) : null;
    const strictTeams = Boolean(context.strictTeamCount);

    if (config.standingsMode && !SUPPORTED_STANDINGS_MODES.includes(config.standingsMode)) {
        errors.push(`Modo de clasificación no reconocido: "${config.standingsMode}".`);
    }
    if (config.guaranteedMatches !== undefined && config.guaranteedMatches !== null && !isPositiveInt(config.guaranteedMatches)) {
        errors.push('La cantidad de partidos garantizados debe ser un número entero mayor o igual a 1.');
    }

    if (formatId === 'TOP_16') {
        if (zoneCount !== null && zoneCount < 1) {
            errors.push('Top 16 requiere al menos una zona para disputar los partidos garantizados.');
        }
        if (teamCount !== null && teamCount < 16) {
            const msg = `Top 16 requiere al menos 16 equipos clasificados para generar los octavos de final (actualmente hay ${teamCount}).`;
            if (strictTeams) errors.push(msg);
            else warnings.push(msg);
        }
    }

    if (formatId === 'CRUCES') {
        if (config.thirdPlace === true) {
            errors.push('El método Cruces no contempla partido por el tercer puesto.');
        }
        if (zoneCount !== null && zoneCount < 1) {
            errors.push('Cruces requiere al menos una zona para disputar los partidos garantizados.');
        }
        if (teamCount !== null && teamCount < 4) {
            const msg = `Cruces requiere al menos 4 equipos en la categoría para enfrentar 1.º vs 4.º y 2.º vs 3.º (actualmente hay ${teamCount}).`;
            if (strictTeams) errors.push(msg);
            else warnings.push(msg);
        }
    }

    if (formatId === 'TODOS_CONTRA_TODOS') {
        if (teamCount !== null && teamCount < 2) {
            errors.push('El modelo de zona única de Águilas Doradas requiere al menos 2 equipos.');
        }
    }

    if (formatId === 'ZONAS_SUBZONAS') {
        if (zoneCount !== null && zoneCount < 2) {
            errors.push('Águilas Doradas con sub-zonas requiere crear al menos 2 zonas iniciales.');
        }
        if (teamCount !== null && teamCount < 4) {
            errors.push('Se necesitan al menos 4 equipos para disputar Águilas Doradas con sub-zonas.');
        }
    }

    return { valid: errors.length === 0, errors, warnings };
};

export const validateFixtureIntegrity = (matches, teams, options = {}) => {
    const errors = [];
    const teamIds = new Set((teams || []).map(team => team.id));
    const pairs = new Map();
    const roundsTeams = new Map();
    const allowReplays = Boolean(options.allowReplays);

    (matches || []).forEach(match => {
        const localId = match.equipoLocalId;
        const awayId = match.equipoVisitanteId;
        const isBracket = ['TOP_32', 'TOP_16', 'TOP_8', 'TOP_4', 'SEMIFINAL', 'THIRD_PLACE', 'FINAL'].includes(match.phase);

        if (!isBracket && (!localId || !awayId)) {
            errors.push(`El partido ${match.id || '(sin id)'} no tiene ambos equipos asignados.`);
            return;
        }
        if (localId && awayId && localId === awayId) {
            errors.push(`Un equipo no puede enfrentarse contra sí mismo (${localId}).`);
        }
        if (localId && teamIds.size && !teamIds.has(localId)) {
            errors.push(`El equipo local ${localId} no pertenece a esta categoría.`);
        }
        if (awayId && teamIds.size && !teamIds.has(awayId)) {
            errors.push(`El equipo visitante ${awayId} no pertenece a esta categoría.`);
        }
        if (!isBracket && localId && awayId) {
            const key = `${match.phase || 'ZONAS'}:${match.zonaId || ''}:${[localId, awayId].sort().join(':')}`;
            if (pairs.has(key) && !match.revancha && !allowReplays) {
                errors.push(`Enfrentamiento duplicado detectado (${localId} vs ${awayId}).`);
            }
            pairs.set(key, match);
        }
        if (Number.isInteger(match.ronda) && localId && awayId) {
            const roundKey = `${match.phase || 'ZONAS'}:${match.zonaId || ''}:${match.ronda}`;
            const used = roundsTeams.get(roundKey) || new Set();
            if (used.has(localId) || used.has(awayId)) {
                errors.push(`Un equipo aparece dos veces en la ronda ${match.ronda}.`);
            }
            used.add(localId);
            used.add(awayId);
            roundsTeams.set(roundKey, used);
        }
    });

    return { valid: errors.length === 0, errors };
};

export const validateBracketIntegrity = (matches, options = {}) => {
    const errors = [];
    const byPhase = new Map();
    (matches || []).forEach(match => {
        const list = byPhase.get(match.phase) || [];
        list.push(match);
        byPhase.set(match.phase, list);
    });

    byPhase.forEach((phaseMatches, phase) => {
        const seenTeams = new Set();
        phaseMatches.forEach(match => {
            if (match.equipoLocalId && match.equipoVisitanteId && match.equipoLocalId === match.equipoVisitanteId) {
                errors.push(`${phase}: cruce inválido de un equipo contra sí mismo.`);
            }
            [match.equipoLocalId, match.equipoVisitanteId].filter(Boolean).forEach(teamId => {
                if (seenTeams.has(teamId)) errors.push(`${phase}: el equipo ${teamId} aparece repetido en la misma ronda.`);
                seenTeams.add(teamId);
            });
            if (isMatchFinished(match) && ![match.equipoLocalId, match.equipoVisitanteId].includes(match.ganadorId)) {
                errors.push(`${phase}: el ganador registrado no corresponde a ninguno de los participantes del partido.`);
            }
        });
    });

    if (options.validTeamIds) {
        const validSet = new Set(options.validTeamIds);
        (matches || []).forEach(match => {
            [match.equipoLocalId, match.equipoVisitanteId].filter(Boolean).forEach(id => {
                if (!validSet.has(id)) errors.push(`El cuadro incluye un equipo no clasificado (${id}).`);
            });
        });
    }

    return { valid: errors.length === 0, errors };
};

export const ValidationEngine = {
    SUPPORTED_FORMATS,
    SUPPORTED_STANDINGS_MODES,
    validateTeamsUnique,
    validateFormatConfig,
    validateFixtureIntegrity,
    validateBracketIntegrity
};
