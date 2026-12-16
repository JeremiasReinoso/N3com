import { escapeHtml } from '../core/escapeHtml.js';
import { DataManager } from '../data/dataManager.js';
import {
    CompetitionEngine,
    FormatRegistry,
    METHODS,
    COMPETITION_METHODS,
    methodOf,
    ValidationEngine,
    ZoneDistributionEngine
} from '../engine/index.js';
import { confirmDialog, showToast } from '../ui/feedback.js';
import { icon } from '../ui/icons.js';

const STANDINGS_MODE_OPTIONS = [
    ['points_table', 'Puntuación oficial Newcom (2-0: 3 y 1 pt · 2-1: 3 y 2 pts · PTS → PG → DIF Sets → DIF → PF)'],
    ['wins', 'Por partidos ganados (PG → DIF Sets → DIF Puntos → PF)'],
    ['legacy_pf', 'Histórico por puntos a favor (PF → DIF Puntos → PG)']
];

export const OFFICIAL_COMPETITION_METHODS = COMPETITION_METHODS;

export const formatLabelFor = rawConfig => {
    const { config } = FormatRegistry.resolve(rawConfig);
    const activeMethod = methodOf(config);

    if (activeMethod === METHODS.AGUILAS_DORADAS) {
        if (config.formatId === 'TODOS_CONTRA_TODOS' || config.presetKey === 'AGUILAS_68') {
            return 'Águilas Doradas · Modelo +68 (Zona única + Semifinales)';
        }
        if (config.subZoneScheme === 'triangulares_3z' || config.presetKey === 'AGUILAS_60') {
            return 'Águilas Doradas · Modelo +60 (Triangulares por puesto)';
        }
        if (config.subZoneScheme === 'campeonato_estimulo_4z' || config.presetKey === 'AGUILAS_50') {
            return 'Águilas Doradas · Modelo +50 (Campeonato y Estímulo)';
        }
        return 'Águilas Doradas';
    }

    if (activeMethod === METHODS.CRUCES) {
        const g = Number(config.guaranteedMatches || 3);
        return `Cruces (${g} garantizados → 1.ºv4.º y 2.ºv3.º → Final)`;
    }

    const g = Number(config.guaranteedMatches || 3);
    return `Top 16 (${g} garantizados → Octavos a Final)`;
};

const renderOptionList = (items, selected) => items
    .map(([value, label]) => `<option value="${escapeHtml(value)}" ${value === selected ? 'selected' : ''}>${escapeHtml(label)}</option>`)
    .join('');

const resolveAguilasModelKey = config => {
    if (config.formatId === 'TODOS_CONTRA_TODOS' || config.presetKey === 'AGUILAS_68') return 'AGUILAS_68';
    if (config.subZoneScheme === 'triangulares_3z' || config.presetKey === 'AGUILAS_60') return 'AGUILAS_60';
    return 'AGUILAS_50';
};

export const mountCategoryFormatConfigurator = ({ container, tournamentId, categoryId, teamCount, zoneCount, onSaved }) => {
    if (!container) return;
    const tournament = DataManager.getTournament(tournamentId);
    const defaultGuaranteed = Number(tournament?.partidos_asegurados || 3);
    let draft = structuredClone(CompetitionEngine.getCategoryFormat(tournamentId, categoryId).config);

    const render = () => {
        const liveTeams = DataManager.getTeamsByTournamentAndCategory(tournamentId, categoryId);
        const liveZones = DataManager.getZonesByTournamentAndCategory(tournamentId, categoryId);
        const activeMethod = methodOf(draft);
        const activeAguilasModel = resolveAguilasModelKey(draft);
        const aguilasDefinition = COMPETITION_METHODS.find(item => item.id === METHODS.AGUILAS_DORADAS);

        const proposal = ZoneDistributionEngine.buildCompetitionProposal({
            teams: liveTeams,
            zones: liveZones,
            formatConfig: draft
        });
        const effectiveDraft = proposal.canApplyDirectly ? proposal.effectiveConfig : draft;
        const validation = ValidationEngine.validateFormatConfig(effectiveDraft, {
            ...(liveTeams.length ? { teamCount: liveTeams.length } : (teamCount ? { teamCount } : {})),
            ...(proposal.proposedZones.length ? { zoneCount: proposal.proposedZones.length } : (zoneCount ? { zoneCount } : {}))
        });

        const proposalMarkup = proposal.teamCount >= 2 ? `
            <div class="adaptive-proposal-card" role="region" aria-label="Propuesta de competencia">
                <div class="adaptive-proposal-head">
                    <div>
                        <span class="page-eyebrow">ESTRUCTURA DE COMPETENCIA · ${proposal.teamCount} EQUIPOS INSCRIPTOS</span>
                        <h4>Etapas previstas para esta categoría</h4>
                    </div>
                    <div class="adaptive-proposal-badges">
                        <span class="chip-pill chip-blue">${proposal.totalTournamentMatches} PARTIDOS TOTALES</span>
                        <span class="chip-pill chip-green">${proposal.minMatchesPerTeam === proposal.maxMatchesPerTeam ? `${proposal.minMatchesPerTeam} PJ/EQUIPO` : `${proposal.minMatchesPerTeam} A ${proposal.maxMatchesPerTeam} PJ/EQUIPO`}</span>
                    </div>
                </div>
                ${proposal.adaptations.length ? `
                    <ul class="adaptive-proposal-notes">
                        ${proposal.adaptations.map(note => `<li>${escapeHtml(note)}</li>`).join('')}
                    </ul>` : ''}
                <div class="adaptive-phases-grid">
                    ${proposal.phasesSummary.map(ph => `
                        <div class="adaptive-phase-item">
                            <strong>${escapeHtml(ph.title)}</strong>
                            <p>${escapeHtml(ph.detail)}</p>
                            <small>${ph.matches} encuentro${ph.matches === 1 ? '' : 's'}</small>
                        </div>`).join('')}
                </div>
            </div>` : `
            <div class="planning-notice">
                Tenés ${proposal.teamCount} equipo${proposal.teamCount === 1 ? '' : 's'} cargado${proposal.teamCount === 1 ? '' : 's'}. Apenas sumes los equipos de la categoría, el sistema mostrará el detalle de zonas y etapas.
            </div>`;

        const statusMarkup = !validation.valid
            ? `<div class="planning-warning" role="alert"><strong>Revisá esta configuración:</strong> ${escapeHtml(validation.errors.join(' '))}</div>`
            : (validation.warnings.length
                ? `<div class="planning-notice">${escapeHtml(validation.warnings.join(' '))}</div>`
                : `<p class="helper-text">${icon('checkCircle', { size: 15 })} Método listo y validado: <strong>${escapeHtml(formatLabelFor(effectiveDraft))}</strong>.</p>`);

        container.innerHTML = `
            <section class="form-card panel-control format-configurator" aria-label="Método de competencia de la categoría">
                <div class="form-title">
                    <div>
                        <h3>Método de competencia</h3>
                        <p>Elegí uno de los tres métodos oficiales del sistema para esta categoría.</p>
                    </div>
                    <span class="calendar-chip">${escapeHtml(formatLabelFor(draft))}</span>
                </div>

                <div class="preset-grid" role="radiogroup" aria-label="Métodos oficiales de competencia">
                    ${COMPETITION_METHODS.map(method => {
                        const isSelected = activeMethod === method.id;
                        return `<button type="button" class="preset-card ${isSelected ? 'active' : ''}" data-method-id="${escapeHtml(method.id)}" role="radio" aria-checked="${isSelected ? 'true' : 'false'}">
                            <strong>${escapeHtml(method.title)}</strong>
                            <small>${escapeHtml(method.description)}</small>
                        </button>`;
                    }).join('')}
                </div>

                <form id="category-format-form" class="format-config-form">
                    ${activeMethod === METHODS.AGUILAS_DORADAS ? `
                        <div class="form-grid">
                            <label class="form-field">Modelo de categoría Águilas Doradas
                                <select id="cfg-aguilas-model">
                                    ${(aguilasDefinition?.models || []).map(model => `
                                        <option value="${escapeHtml(model.key)}" ${model.key === activeAguilasModel ? 'selected' : ''}>${escapeHtml(model.title)}</option>
                                    `).join('')}
                                </select>
                            </label>
                        </div>
                    ` : ''}

                    ${activeMethod === METHODS.TOP_16 ? `
                        <div class="form-grid">
                            <label class="form-field">Partidos garantizados (Etapa 1)
                                <input id="cfg-guaranteed" type="number" min="1" max="20" value="${Number(draft.guaranteedMatches || defaultGuaranteed)}">
                            </label>
                        </div>
                        <p class="helper-text">Etapa 2: Tabla general oficial → clasifican los 16 mejores a Octavos (1.º vs 16.º al 8.º vs 9.º), Cuartos, Semifinales y Final.</p>
                    ` : ''}

                    ${activeMethod === METHODS.CRUCES ? `
                        <div class="form-grid">
                            <label class="form-field">Partidos garantizados (Etapa 1)
                                <input id="cfg-guaranteed" type="number" min="1" max="20" value="${Number(draft.guaranteedMatches || defaultGuaranteed)}">
                            </label>
                        </div>
                        <p class="helper-text">Etapa 2: Tabla general oficial → Etapa 3: Cruce 1 (1.º vs 4.º) y Cruce 2 (2.º vs 3.º) → Etapa 4: Final entre ambos ganadores. <strong>Sin partido por el tercer puesto.</strong></p>
                    ` : ''}

                    <details class="schedule-editor">
                        <summary>Criterio oficial de tabla de posiciones</summary>
                        <div class="form-grid" style="padding: 8px 14px 14px;">
                            <label class="form-field">Ordenamiento oficial
                                <select id="cfg-standings-mode">
                                    ${renderOptionList(STANDINGS_MODE_OPTIONS, draft.standingsMode || 'points_table')}
                                </select>
                            </label>
                        </div>
                    </details>

                    ${proposalMarkup}
                    ${statusMarkup}
                    <div class="form-actions">
                        <button class="btn-secondary" type="submit" ${validation.valid ? '' : 'disabled'}>Guardar método</button>
                        ${proposal.canApplyDirectly ? `<button class="btn-primary" type="button" id="btn-apply-full-proposal" ${validation.valid ? '' : 'disabled'}>Confirmar y armar zonas (${proposal.proposedZones.length ? `${proposal.proposedZones.length} zonas` : 'Zona única'})</button>` : ''}
                    </div>
                </form>
            </section>`;

        const form = container.querySelector('#category-format-form');
        const syncAndRender = updater => {
            updater();
            render();
        };

        container.querySelectorAll('[data-method-id]').forEach(btn => btn.addEventListener('click', () => syncAndRender(() => {
            const nextMethod = btn.dataset.methodId;
            const prevStandings = draft.standingsMode || 'points_table';
            const prevGuaranteed = Number(draft.guaranteedMatches || defaultGuaranteed);
            if (nextMethod === METHODS.AGUILAS_DORADAS) {
                draft = FormatRegistry.createMethodConfig(METHODS.AGUILAS_DORADAS, 'AGUILAS_50', { standingsMode: prevStandings });
            } else if (nextMethod === METHODS.CRUCES) {
                draft = FormatRegistry.createMethodConfig(METHODS.CRUCES, null, {
                    guaranteedMatches: prevGuaranteed,
                    standingsMode: prevStandings
                });
            } else {
                draft = FormatRegistry.createMethodConfig(METHODS.TOP_16, null, {
                    guaranteedMatches: prevGuaranteed,
                    standingsMode: prevStandings
                });
            }
        })));

        form.querySelector('#cfg-aguilas-model')?.addEventListener('change', event => syncAndRender(() => {
            const modelKey = event.currentTarget.value;
            const prevStandings = draft.standingsMode || 'points_table';
            draft = FormatRegistry.createMethodConfig(METHODS.AGUILAS_DORADAS, modelKey, { standingsMode: prevStandings });
        }));

        form.querySelector('#cfg-guaranteed')?.addEventListener('change', event => syncAndRender(() => {
            const value = Math.max(1, Number(event.currentTarget.value || defaultGuaranteed));
            draft.guaranteedMatches = value;
        }));

        form.querySelector('#cfg-standings-mode')?.addEventListener('change', event => syncAndRender(() => {
            draft.standingsMode = event.currentTarget.value;
        }));

        form.addEventListener('submit', event => {
            event.preventDefault();
            try {
                CompetitionEngine.setCategoryFormat(tournamentId, categoryId, effectiveDraft);
                showToast('Método de competencia guardado para esta categoría.', { type: 'success' });
                onSaved?.();
            } catch (error) {
                showToast(error.message, { type: 'error' });
            }
        });

        form.querySelector('#btn-apply-full-proposal')?.addEventListener('click', async () => {
            const existingMatches = DataManager.getMatchesByTournamentAndCategory(tournamentId, categoryId);
            if (existingMatches.length > 0) {
                const ok = await confirmDialog({
                    title: 'Confirmar nueva distribución propuesta',
                    message: 'Ya existen emparejamientos pendientes en esta categoría. Al aplicar la nueva propuesta se actualizarán las zonas y se limpiarán los borradores pendientes (no hay partidos finalizados). ¿Confirmás?',
                    confirmLabel: 'Confirmar y distribuir'
                });
                if (!ok) return;
            }
            try {
                const applied = CompetitionEngine.applyCompetitionProposal(tournamentId, categoryId, {
                    formatConfig: draft,
                    distributeTeams: true,
                    shuffle: true
                });
                showToast(
                    applied.zones.length
                        ? `Propuesta aplicada: ${applied.zones.length} zonas equilibradas con ${applied.assignedTeams} equipos.`
                        : 'Propuesta aplicada: modalidad de Zona Única lista para programar.',
                    { type: 'success' }
                );
                onSaved?.();
            } catch (error) {
                showToast(error.message, { type: 'error' });
            }
        });
    };

    render();
};
