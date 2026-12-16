// Registro oficial de métodos de competencia de N3com.
// Existen únicamente tres métodos oficiales:
//   1. Águilas Doradas  (modelos +50, +60 y +68; motores ZONAS_SUBZONAS y TODOS_CONTRA_TODOS)
//   2. Top 16           (partidos garantizados → tabla general → octavos 1.ºv16.º…8.ºv9.º, cuartos, semis y final)
//   3. Cruces           (partidos garantizados → tabla general → 1.ºv4.º y 2.ºv3.º → final entre ganadores, sin 3.º puesto)
// Cualquier configuración histórica de métodos retirados se normaliza de forma segura a Top 16 al leerse.

import { ValidationEngine } from './validationEngine.js';

const registry = new Map();

export const METHODS = Object.freeze({
    AGUILAS_DORADAS: 'AGUILAS_DORADAS',
    TOP_16: 'TOP_16',
    CRUCES: 'CRUCES'
});

export const BUILTIN_FORMATS = Object.freeze({
    TOP_16: 'TOP_16',
    CRUCES: 'CRUCES',
    ZONAS_SUBZONAS: 'ZONAS_SUBZONAS',
    TODOS_CONTRA_TODOS: 'TODOS_CONTRA_TODOS'
});

const LEGACY_FORMAT_ALIASES = Object.freeze({
    ZONAS_ELIMINATORIAS: BUILTIN_FORMATS.TOP_16
});

const DEFAULT_DEFINITIONS = [
    {
        id: BUILTIN_FORMATS.TOP_16,
        code: 'T',
        method: METHODS.TOP_16,
        name: 'Top 16',
        shortDescription: 'Partidos garantizados → tabla general → los 16 mejores disputan octavos (1.º vs 16.º al 8.º vs 9.º), cuartos, semifinales y final.',
        requiresZones: true,
        supportsPlayoffs: true,
        initialPhase: 'ZONAS',
        defaultConfig: {
            formatId: BUILTIN_FORMATS.TOP_16,
            presetKey: 'TOP_16',
            groupMode: 'guaranteed',
            qualificationMode: 'general_top_n',
            qualifiersTotal: 16,
            seedingMode: 'overall_rank',
            bracketStyle: 'standard',
            thirdPlace: false,
            standingsMode: 'points_table',
            scoringRuleVersion: 2
        }
    },
    {
        id: BUILTIN_FORMATS.CRUCES,
        code: 'C',
        method: METHODS.CRUCES,
        name: 'Cruces',
        shortDescription: 'Partidos garantizados → tabla general → 1.º vs 4.º y 2.º vs 3.º → final entre los ganadores. Sin tercer puesto.',
        requiresZones: true,
        supportsPlayoffs: true,
        initialPhase: 'ZONAS',
        defaultConfig: {
            formatId: BUILTIN_FORMATS.CRUCES,
            presetKey: 'CRUCES',
            groupMode: 'guaranteed',
            qualificationMode: 'general_top_n',
            qualifiersTotal: 4,
            seedingMode: 'overall_rank',
            bracketStyle: 'standard',
            thirdPlace: false,
            standingsMode: 'points_table',
            scoringRuleVersion: 2
        }
    },
    {
        id: BUILTIN_FORMATS.ZONAS_SUBZONAS,
        code: 'A',
        method: METHODS.AGUILAS_DORADAS,
        name: 'Águilas Doradas',
        shortDescription: 'Modelos +50 (Campeonato y Estímulo) y +60 (Triangulares por puesto): zonas iniciales, sub-zonas de reclasificación y cruces finales.',
        requiresZones: true,
        supportsPlayoffs: true,
        initialPhase: 'ZONAS',
        defaultConfig: {
            formatId: BUILTIN_FORMATS.ZONAS_SUBZONAS,
            presetKey: 'AGUILAS_50',
            groupMode: 'round_robin',
            subZoneScheme: 'auto',
            qualifiersPerZone: 2,
            thirdPlace: true,
            placementCrosses: true,
            autoInterzonals: true,
            standingsMode: 'points_table',
            scoringRuleVersion: 2
        }
    },
    {
        id: BUILTIN_FORMATS.TODOS_CONTRA_TODOS,
        code: 'A',
        method: METHODS.AGUILAS_DORADAS,
        name: 'Águilas Doradas · Zona única',
        shortDescription: 'Modelo +68 de Águilas Doradas: zona única todos contra todos, semifinales (1.º vs 4.º y 2.º vs 3.º), final y 3.º/4.º puesto.',
        requiresZones: false,
        supportsPlayoffs: true,
        initialPhase: 'LIGA',
        defaultConfig: {
            formatId: BUILTIN_FORMATS.TODOS_CONTRA_TODOS,
            presetKey: 'AGUILAS_68',
            vueltas: 1,
            includePlayoffs: true,
            qualifiersTotal: 4,
            thirdPlace: true,
            standingsMode: 'points_table',
            scoringRuleVersion: 2
        }
    }
];

// Catálogo único visible en la interfaz: exclusivamente los 3 métodos oficiales.
export const COMPETITION_METHODS = Object.freeze([
    {
        id: METHODS.AGUILAS_DORADAS,
        title: 'Águilas Doradas',
        description: 'Sistema oficial por fases y reclasificación (+50 Campeonato y Estímulo, +60 Triangulares por puesto y +68 Zona única con semifinales).',
        models: Object.freeze([
            {
                key: 'AGUILAS_50',
                title: 'Modelo +50 · Campeonato y Estímulo',
                subtitle: 'Zonas equilibradas + interzonal → Zonas 1 y 2 Campeonato y Zona 3 Estímulo → Semifinales, Final y puestos.'
            },
            {
                key: 'AGUILAS_60',
                title: 'Modelo +60 · Triangulares por puesto',
                subtitle: '3 zonas todos contra todos → Sub-zonas Z1 a Z6 por puesto → Semifinales y Final entre Zonas 1 y 2.'
            },
            {
                key: 'AGUILAS_68',
                title: 'Modelo +68 · Zona única + Semifinales',
                subtitle: 'Zona única todos contra todos → Semifinales (1.º vs 4.º y 2.º vs 3.º), Final y 3.º/4.º; 5.º+ por tabla.'
            }
        ])
    },
    {
        id: METHODS.TOP_16,
        title: 'Top 16',
        description: 'Partidos garantizados → tabla general oficial → clasifican los 16 mejores a octavos (1.º vs 16.º al 8.º vs 9.º), cuartos, semifinales y final.',
        models: Object.freeze([])
    },
    {
        id: METHODS.CRUCES,
        title: 'Cruces',
        description: 'Partidos garantizados → tabla general oficial → dos cruces eliminatorios (1.º vs 4.º y 2.º vs 3.º) y final entre los ganadores, sin tercer puesto.',
        models: Object.freeze([])
    }
]);

const AGUILAS_MODEL_BUILDERS = Object.freeze({
    AGUILAS_50: () => ({
        formatId: BUILTIN_FORMATS.ZONAS_SUBZONAS,
        presetKey: 'AGUILAS_50',
        groupMode: 'round_robin',
        subZoneScheme: 'campeonato_estimulo_4z',
        qualifiersPerZone: 2,
        thirdPlace: true,
        placementCrosses: true,
        autoInterzonals: true
    }),
    AGUILAS_60: () => ({
        formatId: BUILTIN_FORMATS.ZONAS_SUBZONAS,
        presetKey: 'AGUILAS_60',
        groupMode: 'round_robin',
        subZoneScheme: 'triangulares_3z',
        qualifiersPerZone: 2,
        thirdPlace: true,
        placementCrosses: true,
        autoInterzonals: true
    }),
    AGUILAS_68: () => ({
        formatId: BUILTIN_FORMATS.TODOS_CONTRA_TODOS,
        presetKey: 'AGUILAS_68',
        vueltas: 1,
        includePlayoffs: true,
        qualifiersTotal: 4,
        thirdPlace: true
    })
});

export const methodOf = config => {
    const rawId = String(config?.formatId || '').toUpperCase();
    const formatId = LEGACY_FORMAT_ALIASES[rawId] || rawId;
    if (formatId === BUILTIN_FORMATS.ZONAS_SUBZONAS || formatId === BUILTIN_FORMATS.TODOS_CONTRA_TODOS) {
        return METHODS.AGUILAS_DORADAS;
    }
    if (formatId === BUILTIN_FORMATS.CRUCES) {
        return METHODS.CRUCES;
    }
    return METHODS.TOP_16;
};

const sanitizeConfig = (definition, rawConfig) => {
    const merged = {
        ...structuredClone(definition.defaultConfig),
        ...(rawConfig || {}),
        formatId: definition.id
    };
    delete merged.stages;
    delete merged.carryOverMode;
    delete merged.finalVueltas;
    delete merged.maxRounds;

    if (definition.id === BUILTIN_FORMATS.TOP_16) {
        Object.assign(merged, {
            presetKey: 'TOP_16',
            groupMode: 'guaranteed',
            qualificationMode: 'general_top_n',
            qualifiersTotal: 16,
            seedingMode: 'overall_rank',
            thirdPlace: Boolean(rawConfig?.thirdPlace ?? false)
        });
    } else if (definition.id === BUILTIN_FORMATS.CRUCES) {
        Object.assign(merged, {
            presetKey: 'CRUCES',
            groupMode: 'guaranteed',
            qualificationMode: 'general_top_n',
            qualifiersTotal: 4,
            seedingMode: 'overall_rank',
            thirdPlace: false
        });
    } else if (definition.id === BUILTIN_FORMATS.TODOS_CONTRA_TODOS) {
        const q = Number(rawConfig?.qualifiersTotal);
        Object.assign(merged, {
            presetKey: merged.presetKey || 'AGUILAS_68',
            vueltas: 1,
            includePlayoffs: true,
            qualifiersTotal: Number.isInteger(q) && q >= 2 ? q : 4
        });
    }
    return merged;
};

const normalizeFormatKey = rawId => {
    const key = String(rawId || '').trim().toUpperCase();
    return LEGACY_FORMAT_ALIASES[key] || key;
};

export const FormatRegistry = {
    BUILTIN_FORMATS,
    METHODS,
    COMPETITION_METHODS,

    register(definition) {
        if (!definition?.id || typeof definition.id !== 'string') {
            throw new Error('La definición del método debe incluir un identificador válido.');
        }
        const id = definition.id.trim().toUpperCase();
        registry.set(id, Object.freeze({ ...definition, id }));
        return registry.get(id);
    },

    has(formatId) {
        return registry.has(normalizeFormatKey(formatId));
    },

    get(formatId) {
        return registry.get(normalizeFormatKey(formatId)) || null;
    },

    list() {
        return [...registry.values()];
    },

    methodOf,

    createMethodConfig(methodId, modelKey = null, overrides = {}) {
        const cleanMethod = String(methodId || '').trim().toUpperCase();
        if (cleanMethod === METHODS.AGUILAS_DORADAS) {
            const builder = AGUILAS_MODEL_BUILDERS[modelKey || 'AGUILAS_50'];
            if (!builder) throw new Error('Elegí uno de los modelos de Águilas Doradas: +50, +60 o +68.');
            return this.resolve({ ...builder(), ...overrides }).config;
        }
        if (cleanMethod === METHODS.CRUCES) {
            return this.createConfig(BUILTIN_FORMATS.CRUCES, overrides);
        }
        if (cleanMethod === METHODS.TOP_16) {
            return this.createConfig(BUILTIN_FORMATS.TOP_16, overrides);
        }
        throw new Error(`Método de competencia no reconocido: "${methodId}".`);
    },

    createConfig(formatId, overrides = {}) {
        const definition = this.get(formatId);
        if (!definition) throw new Error(`Método de competencia no registrado: "${formatId}".`);
        return sanitizeConfig(definition, overrides);
    },

    resolve(rawConfig) {
        const requestedKey = normalizeFormatKey(rawConfig?.formatId || rawConfig?.format);
        const requested = registry.get(requestedKey) || null;
        // Ningún método antiguo retirado puede ejecutarse: si un dato viejo lo trae, se normaliza a Top 16.
        const definition = requested || registry.get(BUILTIN_FORMATS.TOP_16);
        const config = sanitizeConfig(definition, requested ? rawConfig : {
            standingsMode: rawConfig?.standingsMode,
            guaranteedMatches: rawConfig?.guaranteedMatches
        });
        return { definition, config };
    },

    validate(config, context = {}) {
        const rawKey = normalizeFormatKey(config?.formatId || config?.format);
        const definition = registry.get(rawKey);
        if (!definition) {
            return { valid: false, errors: [`Método de competencia no disponible: "${config?.formatId || config?.format}".`], warnings: [] };
        }
        if (typeof definition.validate === 'function') {
            return definition.validate({ ...config, formatId: definition.id }, context);
        }
        return ValidationEngine.validateFormatConfig({ ...config, formatId: definition.id }, context);
    }
};

DEFAULT_DEFINITIONS.forEach(definition => FormatRegistry.register(definition));
