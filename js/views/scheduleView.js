import { AppState } from '../core/state.js';
import { escapeHtml } from '../core/escapeHtml.js';
import { DataManager } from '../data/dataManager.js';
import { SchedulerService } from '../services/scheduler.js';
import { LogisticsService, fixtureCompare } from '../services/logistics.js';
import { downloadFixturePdf, downloadFixtureCsv, downloadFixtureSpreadsheet, fixtureRows } from '../services/fixturePdf.js';
import { PrintService } from '../services/printService.js';
import { SpecialCrossService } from '../services/specialCrosses.js';
import { CompetitionEngine, FixtureEngine } from '../engine/index.js';
import { formatLabelFor } from './formatConfigurator.js';
import { confirmDialog, showToast } from '../ui/feedback.js';

let lastSchedulingFailures = [];

const isOfficialMatch = match => match.confirmado || ['pendiente', 'programado', 'confirmado', 'en_juego', 'finalizado'].includes(match.estado);
export const PHASE_LABELS = {
    ZONAS: 'Fase de zonas',
    LIGA: 'Todos contra todos / Liga',
    ZONA_FINAL: 'Segunda fase · Sub-zonas',
    TOP_32: 'Top 32',
    TOP_16: 'Top 16',
    TOP_8: 'Top 8 / Cuartos',
    TOP_4: 'Top 4',
    SEMIFINAL: 'Semifinales · Top 4',
    THIRD_PLACE: 'Definición de puestos',
    FINAL: 'Final'
};
const STATUS_LABELS = {
    borrador: 'Sin programar',
    pendiente: 'Confirmado',
    programado: 'Confirmado',
    confirmado: 'Confirmado',
    en_juego: 'En juego',
    finalizado: 'Finalizado'
};
export const CONFLICT_LABELS = {
    court: 'Conflictos de cancha',
    team: 'Conflictos de equipos simultáneos',
    consecutive: 'Partidos consecutivos del mismo equipo',
    rest: 'Descanso insuficiente',
    planning: 'Jornada o categoría no habilitada',
    'no-date': 'Partidos sin día',
    'no-time': 'Partidos sin horario',
    'no-court': 'Partidos sin cancha',
    unscheduled: 'Partidos sin programar',
    'invalid-court': 'Cancha fuera de servicio o inválida',
    'invalid-time': 'Horario fuera de jornada',
    category: 'Categoría inválida',
    phase: 'Fase inválida',
    'sports-integrity': 'Integridad deportiva',
    distribution: 'Distribución de canchas'
};

const capFirst = str => (str ? str[0].toUpperCase() + str.slice(1) : '');
const formatDay = date => (date ? capFirst(new Intl.DateTimeFormat('es-AR', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${date}T12:00:00`))) : 'Sin fecha asignada');
const formatDayChip = date => {
    if (!date) return 'Sin fecha';
    const d = new Date(`${date}T12:00:00`);
    const weekday = capFirst(new Intl.DateTimeFormat('es-AR', { weekday: 'long' }).format(d));
    return `${weekday} ${d.getDate()}`;
};

const matchPhase = match => match.phase || 'ZONAS';
const categoryParts = category => {
    const name = category?.nombre || 'Sin categoría';
    const age = category?.edad || name.match(/\+\s*\d+/)?.[0]?.replace(/\s/g, '') || name;
    const modality = category?.modalidad || name.match(/femenino|masculino|mixto/i)?.[0] || '';
    return { age, modality: modality ? modality[0].toUpperCase() + modality.slice(1).toLowerCase() : '', name };
};

export const filterFixtureMatches = (matches, filters = {}) => matches.filter(match => (
    (!filters.date || match.fecha === filters.date)
    && (!filters.categoryId || match.categoriaId === filters.categoryId)
    && (!filters.modality || filters.modality === categoryParts(filters.categories?.find(category => category.id === match.categoriaId)).modality)
    && (!filters.phase || matchPhase(match) === filters.phase)
    && (!filters.zoneId || match.zonaId === filters.zoneId || match.subZoneId === filters.zoneId)
    && (!filters.court || match.cancha === filters.court || match.courtId === filters.court)
    && (!filters.status || match.estado === filters.status)
));
const option = (value, label, selected = false) => `<option value="${escapeHtml(value)}" ${selected ? 'selected' : ''}>${escapeHtml(label)}</option>`;

export const initScheduleView = () => {
    let tournamentId;
    try { tournamentId = AppState.getTournament(); } catch { tournamentId = null; }
    const view = document.getElementById('view-programacion');
    const tournament = tournamentId ? DataManager.getTournament(tournamentId) : null;
    if (!tournament) {
        view.innerHTML = '<div class="empty-state"><strong>Elegí un torneo</strong><p>Seleccioná un torneo desde Mis torneos para ver su programación.</p></div>';
        return;
    }

    const categories = DataManager.getCategoriesByTournament(tournamentId);
    let activeCategoryId = AppState.getCategory();
    if (categories.length && !categories.some(c => c.id === activeCategoryId)) {
        activeCategoryId = categories[0].id;
        AppState.setCategory(activeCategoryId);
    }
    const activeCategory = activeCategoryId ? DataManager.getCategory(activeCategoryId) : null;
    if (!activeCategory || activeCategory.torneoId !== tournamentId) {
        view.innerHTML = `
            <div class="page-header">
                <div class="page-header-main">
                    <span class="page-eyebrow">PROGRAMACIÓN</span>
                    <h1>Fixture general</h1>
                    <p>Primero creá al menos una categoría y cargá sus equipos.</p>
                </div>
            </div>
            <div class="empty-state">
                <strong>Todavía no hay categorías creadas</strong>
                <p>Definí las categorías y cargá los equipos en la pestaña Equipos para generar el fixture.</p>
            </div>`;
        return;
    }

    const allTeams = categories.flatMap(category => DataManager.getTeamsByTournamentAndCategory(tournamentId, category.id));
    const allZones = categories.flatMap(category => DataManager.getZonesByTournamentAndCategory(tournamentId, category.id));
    const allMatches = LogisticsService.getTournamentMatches(tournamentId);
    const activeMatches = allMatches.filter(match => match.categoriaId === activeCategoryId);
    const drafts = activeMatches.filter(match => !isOfficialMatch(match));
    let official;
    try { official = LogisticsService.getGeneralFixture(tournamentId).filter(isOfficialMatch); }
    catch { official = allMatches.filter(isOfficialMatch).sort(fixtureCompare); }
    const activeTeams = allTeams.filter(team => team.categoriaId === activeCategoryId);
    const calendarDates = DataManager.getCalendarDates(tournamentId);
    const planning = DataManager.getCategoryPlanning(tournamentId, activeCategoryId);
    const enabledDatesForCat = calendarDates.filter(date => DataManager.isCategoryEnabledOnDate(tournamentId, activeCategoryId, date));
    const planningDays = planning?.days?.filter(day => enabledDatesForCat.includes(day.date))
        || enabledDatesForCat.map(date => ({ date, stages: [] }));
    const courts = DataManager.getTournamentCourts(tournamentId);
    const activeCourts = DataManager.getActiveTournamentCourts(tournamentId);
    const courtSummary = LogisticsService.getCourtDistributionSummary(tournamentId);
    const settings = DataManager.getTournamentSchedulingSettings(tournamentId);
    const daySchedules = DataManager.getDaySchedules(tournamentId);
    const previewBlocks = daySchedules.length ? LogisticsService.generateTimeBlocks(tournamentId, daySchedules[0]) : [];
    const firstBlocks = previewBlocks.length ? `${previewBlocks.slice(0, 6).join(', ')}${previewBlocks.length > 6 ? '…' : ''}` : 'primero guardá una jornada en Calendario';
    const conflicts = LogisticsService.getConflicts(tournamentId);
    const diagnosis = LogisticsService.getAssistantDiagnosis(tournamentId, lastSchedulingFailures);
    const conflictGroups = Map.groupBy(conflicts, issue => issue.type);
    const teamName = id => allTeams.find(team => team.id === id)?.nombre || 'Equipo no disponible';
    const category = id => categories.find(item => item.id === id);
    const zoneName = id => allZones.find(zone => zone.id === id)?.nombre || '';
    const activeTeamOptions = selected => activeTeams.map(team => option(team.id, team.nombre, team.id === selected)).join('');
    const courtOptions = selected => activeCourts.map(court => option(court.id, court.name, court.id === selected || court.name === selected)).join('');
    const dateOptions = selected => `${selected && !calendarDates.includes(selected) ? option(selected, `${formatDay(selected)} · fuera del calendario`, true) : ''}${calendarDates.map(date => option(date, formatDay(date), date === selected)).join('')}`;
    const stageSummary = day => (day.stages?.length ? day.stages.map(stage => PHASE_LABELS[stage] || (stage === 'GARANTIZADOS' ? 'Partidos garantizados' : stage)).join(' · ') : 'Habilitada');
    const modalities = [...new Set(categories.map(item => categoryParts(item).modality).filter(Boolean))];
    const activeFormat = CompetitionEngine.getCategoryFormat(tournamentId, activeCategoryId);
    const activeRounds = FixtureEngine.getRoundsOverview(tournamentId, activeCategoryId, activeFormat.config.formatId === 'TODOS_CONTRA_TODOS' ? 'LIGA' : null);
    const roundsWithByes = activeRounds.filter(item => item.byes.length > 0 && item.matches.length > 0 && ['LIGA', 'ZONA_FINAL'].includes(item.matches[0]?.phase));
    const roundsByeSummary = roundsWithByes.length
        ? `<div class="rounds-bye-summary helper-text" style="margin:8px 0;"><strong>Descansos por ronda (${escapeHtml(activeCategory.nombre)}):</strong> ${roundsWithByes.map(item => `<span>R${item.round}: ${escapeHtml(item.byes.map(t => t.nombre).join(', '))}</span>`).join(' · ')}</div>`
        : '';
    const specialCrosses = SpecialCrossService.getCandidates(tournamentId, activeCategoryId);
    const specialTeamOption = team => `<option value="${escapeHtml(team.id)}"${team.missing ? '' : ' disabled'}>${escapeHtml(`${team.nombre} — ${team.matches}/${team.required} partidos${team.missing ? ` · faltan ${team.missing}` : ' · completo'}`)}</option>`;
    const specialCrossMarkup = specialCrosses?.available ? `<section class="special-crosses panel-control" aria-label="Cruces especiales de +50 Mixto"><div class="form-title"><div><h3>Cruces especiales — +50 Mixto</h3><p>Algunos equipos de Zona C y Zona D necesitan completar partidos garantizados. Elegí manualmente los enfrentamientos que querés sumar.</p></div><span class="calendar-chip">SOLO C ↔ D</span></div><div class="special-cross-status"><div><h4>Zona C</h4><ul>${specialCrosses.zones[0].teams.map(team => `<li><strong>${escapeHtml(team.nombre)}</strong><span>${team.matches}/${team.required} partidos${team.missing ? ` · faltan ${team.missing}` : ' · completo'}</span></li>`).join('')}</ul></div><strong class="special-cross-vs">VS</strong><div><h4>Zona D</h4><ul>${specialCrosses.zones[1].teams.map(team => `<li><strong>${escapeHtml(team.nombre)}</strong><span>${team.matches}/${team.required} partidos${team.missing ? ` · faltan ${team.missing}` : ' · completo'}</span></li>`).join('')}</ul></div></div><form id="special-cross-form" class="form-grid"><label class="form-field">Equipo Zona C<select name="local" required><option value="">Seleccionar</option>${specialCrosses.zones[0].teams.map(team => specialTeamOption(team)).join('')}</select></label><label class="form-field">Equipo Zona D<select name="visitante" required><option value="">Seleccionar</option>${specialCrosses.zones[1].teams.map(team => specialTeamOption(team)).join('')}</select></label><button class="btn-secondary" type="submit">Crear enfrentamiento</button></form></section>` : '';

    const hasAssistantAlerts = conflicts.length > 0 || lastSchedulingFailures.length > 0;
    const opsOpenByDefault = official.length === 0 || drafts.length > 0 || hasAssistantAlerts;
    const defaultHeaderDate = calendarDates.length ? formatDay(calendarDates[0]) : 'Todas las jornadas';

    // Numeración global correlativa de cada partido oficial
    const matchNumberMap = new Map(official.map((m, idx) => [m.id, idx + 1]));

    view.innerHTML = `
        <div class="fixture-heading page-header">
            <div class="page-header-main">
                <span class="eyebrow page-eyebrow">PROGRAMACIÓN</span>
                <h1>Fixture general</h1>
                <p id="fixture-header-subtitle">${escapeHtml(defaultHeaderDate)} · ${official.length} partido${official.length === 1 ? '' : 's'} · ${activeCourts.length} cancha${activeCourts.length === 1 ? '' : 's'} activa${activeCourts.length === 1 ? '' : 's'}</p>
            </div>
            <div class="page-header-actions fixture-export-actions">
                <button id="btn-toggle-fixture-filters" class="btn-secondary" type="button" aria-expanded="false">Filtrar</button>
                <button id="btn-toggle-schedule-ops" class="btn-secondary" type="button" aria-expanded="${opsOpenByDefault}">Armar y programar</button>
                <button id="btn-open-a4-preview-top" class="btn-secondary" type="button">Planillas A4 / Imprimir</button>
                <button id="export-fixture-full" class="btn-primary" type="button">Exportar PDF</button>
            </div>
        </div>

        ${official.length > 0 ? `
            <div class="court-balance-strip" aria-label="Distribución automática de partidos por cancha">
                <span class="court-balance-label">REPARTO AUTOMÁTICO DE CANCHAS:</span>
                <div class="court-balance-pills">
                    ${courtSummary.courts.map(c => `
                        <span class="court-balance-pill ${c.active ? '' : 'is-inactive'}">
                            <strong>${escapeHtml(c.name)}</strong>: ${c.assigned} partido${c.assigned === 1 ? '' : 's'}${c.active ? '' : ' (fuera de servicio)'}
                        </span>`).join('')}
                </div>
                <span class="chip-pill ${courtSummary.balanced ? 'chip-green' : 'chip-amber'}">${courtSummary.balanced ? 'EQUILIBRADO' : 'REORGANIZAR'}</span>
            </div>
        ` : ''}

        <details id="schedule-ops-drawer" class="collapsible-panel schedule-ops-drawer" ${opsOpenByDefault ? 'open' : 'hidden'}>
            <summary>
                <span>Motor inteligente de fixture, canchas y descansos</span>
                <span class="chip-pill ${hasAssistantAlerts ? 'chip-amber' : 'chip-green'}">${hasAssistantAlerts ? `${conflicts.length + lastSchedulingFailures.length} ALERTA${(conflicts.length + lastSchedulingFailures.length) === 1 ? '' : 'S'}` : 'LISTO'}</span>
            </summary>
            <div class="collapsible-body">
                ${categories.length > 1 ? `
                    <div class="category-chips-bar" style="margin-bottom: 16px;" aria-label="Categoría para generar emparejamientos">
                        ${categories.map(cat => `<button type="button" class="category-pill ${cat.id === activeCategoryId ? 'active' : ''} schedule-cat-switch" data-cat-id="${escapeHtml(cat.id)}"><strong>${escapeHtml(cat.nombre)}</strong></button>`).join('')}
                    </div>
                ` : ''}

                <section class="schedule-conflicts ${hasAssistantAlerts ? 'has-conflicts' : ''}" aria-live="polite">
                    <div>
                        <h3>Asistente de validación</h3>
                        <p>${escapeHtml(diagnosis.headline)}</p>
                    </div>
                    <div class="conflict-groups">
                        ${lastSchedulingFailures.length ? `
                            <div class="conflict-group" style="margin-bottom:10px;">
                                <strong>Encuentros que requieren ajuste (${lastSchedulingFailures.length})</strong>
                                <ul>${lastSchedulingFailures.slice(0, 5).map(f => `<li>${escapeHtml(f.label)} — ${escapeHtml(f.reasons.join(' · '))}</li>`).join('')}</ul>
                            </div>` : ''}
                        ${conflicts.length ? `<ul>${[...conflictGroups].map(([type, items]) => `<li class="conflict-group"><strong>${escapeHtml(CONFLICT_LABELS[type] || type)} (${items.length})</strong><ul>${items.slice(0, 4).map(issue => `<li>${escapeHtml(issue.message)}</li>`).join('')}${items.length > 4 ? `<li class="conflict-more">+${items.length - 4} situación(es) más…</li>` : ''}</ul></li>`).join('')}</ul>` : ''}
                        ${diagnosis.suggestions.length ? `
                            <div class="assistant-suggestions">
                                <strong>Alternativas sugeridas por el sistema:</strong>
                                <ul>${diagnosis.suggestions.map(s => `<li>${escapeHtml(s)}</li>`).join('')}</ul>
                            </div>` : (!hasAssistantAlerts ? '<p>Categorías intercaladas, sin partidos consecutivos del mismo equipo y carga equilibrada entre canchas.</p>' : '')}
                    </div>
                    <span class="match-status ${hasAssistantAlerts ? 'pending' : 'finished'}">${hasAssistantAlerts ? 'REVISAR' : 'VALIDADO'}</span>
                </section>

                <section class="pairing-context panel-control">
                    <div class="form-title">
                        <div>
                            <h3>Generación de encuentros — ${escapeHtml(activeCategory.nombre)}</h3>
                            <p>Modalidad: <strong>${escapeHtml(formatLabelFor(activeFormat.config))}</strong>. Podés generar por categoría o armar y mezclar todo el torneo en 1 clic.</p>
                        </div>
                        <span class="calendar-chip">${planning ? 'PLANIFICADA' : 'HABILITADA'}</span>
                    </div>
                    <div class="pairing-day-selector">
                        <label class="form-field">Jornada inicial sugerida
                            <select id="pairing-day">${planningDays.length ? planningDays.map(day => option(day.date, `${formatDay(day.date)} — ${stageSummary(day)}`)).join('') : option('', 'Sin jornadas habilitadas para esta categoría')}</select>
                        </label>
                        <div id="pairing-day-context" class="pairing-day-context"></div>
                    </div>
                    ${roundsByeSummary}
                    <div class="form-actions">
                        <button id="btn-generar-emparejamientos" class="btn-secondary" type="button">1. Generar cruces (${escapeHtml(activeCategory.nombre)})</button>
                        <button id="btn-confirmar-emparejamientos" class="btn-secondary" type="button" ${drafts.length ? '' : 'disabled'}>2. Confirmar borradores (${drafts.length})</button>
                        <button id="btn-generar-todo-torneo" class="btn-primary" type="button">Generar y mezclar todas las categorías</button>
                        <button id="btn-generar-programacion" class="btn-primary" type="button">Programar partidos confirmados</button>
                        <button id="btn-reorganizar-canchas" class="btn-secondary" type="button">Reorganizar canchas</button>
                        <button id="btn-reorganizar-fixture" class="btn-secondary" type="button">Reorganizar fixture completo</button>
                    </div>
                    <details class="schedule-editor" style="margin-top: 12px;">
                        <summary>+ Crear partido manual</summary>
                        <form id="manual-group-match-form">
                            <div class="form-grid">
                                <label class="form-field">Etapa<select name="phase"><option value="ZONAS">Fase de zonas</option><option value="LIGA">Todos contra todos / Liga</option><option value="ZONA_FINAL">Segunda fase · Sub-zonas</option></select></label>
                                <label class="form-field">Equipo A<select name="local" required><option value="">Seleccionar</option>${activeTeamOptions('')}</select></label>
                                <label class="form-field">Equipo B<select name="visitante" required><option value="">Seleccionar</option>${activeTeamOptions('')}</select></label>
                                <label class="form-field">Fecha<select name="fecha" required>${dateOptions(planningDays[0]?.date)}</select></label>
                                <label class="form-field">Hora<input name="hora" type="time" required></label>
                                <label class="form-field">Cancha<select name="courtId" required><option value="">Seleccionar</option>${courtOptions('')}</select></label>
                                <label class="form-field">Orden<input name="orden" type="number" min="1"></label>
                            </div>
                            <div class="form-actions" style="margin-top: 12px;">
                                <button class="btn-secondary" type="submit">Crear partido manual</button>
                            </div>
                        </form>
                    </details>
                </section>

                ${specialCrossMarkup}

                <section class="fixture-preview panel-control">
                    <div class="form-title">
                        <div>
                            <h3>Previsualización de borradores (${escapeHtml(activeCategory.nombre)})</h3>
                            <p>Revisalos y confirmalos para incluirlos en el fixture oficial.</p>
                        </div>
                        <span class="calendar-chip">${drafts.length} BORRADORES</span>
                    </div>
                    <div class="draft-fixture-list">${drafts.length ? drafts.map(match => `<div class="draft-fixture-row"><span>${escapeHtml(formatDay(match.fecha))} · ${escapeHtml(zoneName(match.zonaId) || match.nombreEtapa || PHASE_LABELS[matchPhase(match)] || '')}${match.ronda ? ` · R${match.ronda}` : ''}</span><strong>${escapeHtml(teamName(match.equipoLocalId))} <span class="vs-sep">vs</span> ${escapeHtml(teamName(match.equipoVisitanteId))}</strong><button type="button" class="eliminar-borrador btn-secondary btn-sm" data-id="${escapeHtml(match.id)}">Quitar</button></div>`).join('') : '<div class="empty-state compact">No hay emparejamientos en borrador en esta categoría.</div>'}</div>
                </section>

                <details class="schedule-editor">
                    <summary>Canchas disponibles, descansos y prioridad de categorías (${activeCourts.length}/${courts.length} canchas activas)</summary>
                    <div class="schedule-global-config" style="padding: 14px;">
                        <form id="court-config-form">
                            <p class="helper-text" style="margin-bottom:10px;">El sistema calcula automáticamente cuántos partidos asigna a cada cancha activa sin pedir cupos manuales. Si una cancha deja de estar disponible, desmarcala y reorganizá.</p>
                            <div class="court-config-list">${courts.map(court => `
                                <div class="court-config-row">
                                    <label class="form-field">Nombre de cancha
                                        <input data-court-id="${escapeHtml(court.id)}" type="text" value="${escapeHtml(court.name)}" required maxlength="40">
                                    </label>
                                    <label class="license-toggle" style="align-self:end;min-height:42px;">
                                        <input type="checkbox" data-court-active="${escapeHtml(court.id)}" ${court.active !== false ? 'checked' : ''}> Activa
                                    </label>
                                    <button class="remove-court btn-secondary" data-court-id="${escapeHtml(court.id)}" type="button">Quitar</button>
                                </div>`).join('')}</div>
                            <div class="form-actions"><button id="add-court" class="btn-secondary" type="button">+ Agregar cancha</button><button class="btn-primary" type="submit">Guardar canchas</button></div>
                        </form>
                        <div class="logistics-source-summary"><strong>Bloques horarios</strong><p class="helper-text">Duración ${settings.blockDuration} min por bloque, paso ${settings.slotInterval} min (${escapeHtml(firstBlocks)}). Siempre se exige al menos 1 bloque intermedio entre dos partidos del mismo equipo.</p></div>
                        <form id="block-config-form">
                            <fieldset class="rest-rules">
                                <legend>Descanso extra y prioridad de programación por categoría</legend>
                                <p class="helper-text">El descanso mínimo obligatorio de 1 partido intermedio siempre está activo. Acá podés sumar bloques extra o ajustar prioridad.</p>
                                <div class="rest-rules-list">${categories.map(item => {
                                    const prio = DataManager.getCategoryPriority(item.id);
                                    return `
                                        <div class="rest-rule-card">
                                            <strong>${escapeHtml(item.nombre)}</strong>
                                            <label class="form-field rest-rule">Bloques extra
                                                <input type="number" min="0" max="20" data-rest-category="${escapeHtml(item.id)}" value="${DataManager.getCategoryRestBlocks(item.id)}" required>
                                            </label>
                                            <label class="form-field">Prioridad
                                                <select data-priority-category="${escapeHtml(item.id)}">
                                                    <option value="high" ${prio === 'high' ? 'selected' : ''}>Alta (turnos tempranos)</option>
                                                    <option value="normal" ${prio === 'normal' ? 'selected' : ''}>Normal (equilibrada)</option>
                                                    <option value="low" ${prio === 'low' ? 'selected' : ''}>Baja (turnos posteriores)</option>
                                                </select>
                                            </label>
                                        </div>`;
                                }).join('')}</div>
                            </fieldset>
                            <div class="form-actions"><button class="btn-primary" type="submit">Guardar reglas y prioridades</button></div>
                        </form>
                    </div>
                </details>
            </div>
        </details>

        <div class="fixture-day-chips-bar" aria-label="Selector rápido de jornada y cancha">
            <div class="fixture-day-chips" role="tablist" aria-label="Días del torneo">
                ${calendarDates.length > 1 ? '<button type="button" class="day-chip-btn active" data-day-chip="">Todas</button>' : ''}
                ${calendarDates.map((date, idx) => `<button type="button" class="day-chip-btn ${calendarDates.length === 1 && idx === 0 ? 'active' : ''}" data-day-chip="${escapeHtml(date)}">${escapeHtml(formatDayChip(date))}</button>`).join('')}
            </div>
            <div class="fixture-court-quick">
                <select id="quick-court-select" aria-label="Filtrar por cancha">
                    <option value="">Todas las canchas</option>
                    ${courts.map(court => option(court.id, court.name)).join('')}
                </select>
            </div>
        </div>

        <section class="fixture-board" aria-label="Fixture general del torneo">
            <div id="fixture-filters-drawer" class="fixture-filters-drawer" hidden>
                <div class="fixture-filters">
                    <label>Día<select id="fixture-filter-date"><option value="">Todos los días</option>${calendarDates.map(date => option(date, formatDay(date))).join('')}<option value="__none">Sin fecha</option></select></label>
                    <label>Categoría<select id="fixture-filter-category"><option value="">Todas</option>${categories.map(item => option(item.id, item.nombre)).join('')}</select></label>
                    <label>Modalidad<select id="fixture-filter-modality"><option value="">Todas</option>${modalities.map(value => option(value, value)).join('')}</select></label>
                    <label>Etapa<select id="fixture-filter-phase"><option value="">Todas</option>${Object.entries(PHASE_LABELS).map(([value, label]) => option(value, label)).join('')}</select></label>
                    <label>Zona<select id="fixture-filter-zone"><option value="">Todas</option>${allZones.map(zone => option(zone.id, `${category(zone.categoriaId)?.nombre} · ${zone.nombre}`)).join('')}</select></label>
                    <label>Cancha<select id="fixture-filter-court"><option value="">Todas</option>${courts.map(court => option(court.id, court.name)).join('')}</select></label>
                    <label>Estado<select id="fixture-filter-status"><option value="">Todos</option>${[...new Set(official.map(match => match.estado))].map(value => option(value, STATUS_LABELS[value] || value)).join('')}</select></label>
                    <button id="clear-fixture-filters" class="btn-secondary" type="button">Limpiar filtros</button>
                </div>
                <div class="fixture-view-toggle">
                    <div class="form-actions">
                        <button class="btn-secondary btn-sm active" data-view-mode="day" type="button">Por día</button>
                        <button class="btn-secondary btn-sm" data-view-mode="court" type="button">Por cancha</button>
                        <label class="license-toggle"><input id="fixture-only-start-time" type="checkbox"> Solo hora de inicio por cancha</label>
                    </div>
                    <div class="fixture-export-actions">
                        <button id="export-fixture-spreadsheet" class="btn-secondary btn-sm" type="button">Excel (.xlsx)</button>
                        <button id="export-fixture-csv" class="btn-secondary btn-sm" type="button">CSV</button>
                        <button id="export-fixture-category" class="btn-secondary btn-sm" type="button">PDF categoría</button>
                        <button id="export-fixture-day" class="btn-secondary btn-sm" type="button">PDF jornada</button>
                        <button id="export-fixture-court" class="btn-secondary btn-sm" type="button">PDF cancha</button>
                        <button id="export-fixture-zone" class="btn-secondary btn-sm" type="button">PDF zona</button>
                        <button id="print-fixture" class="btn-primary btn-sm" type="button">Vista previa A4 / Imprimir</button>
                    </div>
                </div>
            </div>

            <div id="fixture-list" class="fixture-list" aria-live="polite"></div>
        </section>`;

    const opsDrawer = view.querySelector('#schedule-ops-drawer');
    const opsBtn = view.querySelector('#btn-toggle-schedule-ops');
    opsBtn?.addEventListener('click', () => {
        if (!opsDrawer) return;
        const willOpen = opsDrawer.hidden || !opsDrawer.open;
        opsDrawer.hidden = !willOpen;
        opsDrawer.open = willOpen;
        opsBtn.setAttribute('aria-expanded', String(willOpen));
    });

    const filtersDrawer = view.querySelector('#fixture-filters-drawer');
    const filtersBtn = view.querySelector('#btn-toggle-fixture-filters');
    filtersBtn?.addEventListener('click', () => {
        if (!filtersDrawer) return;
        const willOpen = filtersDrawer.hidden;
        filtersDrawer.hidden = !willOpen;
        filtersBtn.setAttribute('aria-expanded', String(willOpen));
    });

    view.querySelectorAll('.schedule-cat-switch').forEach(btn => btn.addEventListener('click', () => {
        AppState.setCategory(btn.dataset.catId);
        initScheduleView();
    }));

    const selectedPairingDay = () => view.querySelector('#pairing-day')?.value || '';
    const renderPairingContext = () => {
        const date = selectedPairingDay();
        const day = planningDays.find(item => item.date === date);
        const hasZoneStage = !planning || day?.stages?.some(stage => ['ZONAS', 'GARANTIZADOS'].includes(stage));
        view.querySelector('#pairing-day-context').innerHTML = date
            ? `<strong>${escapeHtml(formatDay(date))}</strong><span>${escapeHtml(stageSummary(day || { stages: [] }))}</span>`
            : '<strong>Sin jornadas activas</strong><span>Habilitá la categoría en Días y categorías.</span>';
        view.querySelector('#btn-generar-emparejamientos').disabled = !date || !hasZoneStage;
    };

    const editor = match => (match.estado === 'finalizado' ? '' : `<details class="schedule-editor"><summary>Reprogramar</summary><form class="schedule-match-form" data-id="${escapeHtml(match.id)}"><div class="form-grid"><label class="form-field">Día<select name="fecha" required>${dateOptions(match.fecha)}</select></label><label class="form-field">Hora<input name="hora" type="time" value="${escapeHtml(match.hora || '')}" required></label><label class="form-field">Cancha<select name="courtId" required>${courtOptions(match.courtId || match.cancha)}</select></label><label class="form-field">Orden<input name="orden" type="number" min="1" value="${escapeHtml(match.orden || '')}"></label></div><div class="form-actions" style="margin-top:10px;"><button class="btn-primary btn-sm" type="submit">Guardar horario</button><button class="eliminar-partido btn-secondary btn-sm" type="button" data-id="${escapeHtml(match.id)}">Eliminar partido</button></div></form></details>`);

    const card = (match, visibleHora = '') => {
        const parts = categoryParts(category(match.categoriaId));
        const finished = match.estado === 'finalizado';
        const num = matchNumberMap.get(match.id);
        const stageText = match.zonaId
            ? zoneName(match.zonaId)
            : (match.subZoneName || match.nombreEtapa || PHASE_LABELS[matchPhase(match)] || matchPhase(match));
        const timeDisplay = num ? `#${num}${visibleHora ? ` · ${visibleHora}` : ''}` : (visibleHora || '—');
        return `<article class="fixture-match ${finished ? 'is-finished' : ''}" data-match-id="${escapeHtml(match.id)}">
            <div class="fixture-cell fixture-cell-time"><strong>${escapeHtml(timeDisplay)}</strong></div>
            <div class="fixture-cell fixture-cell-court"><strong>${escapeHtml(match.cancha || 'Sin cancha')}</strong></div>
            <div class="fixture-cell fixture-cell-category"><strong class="fixture-cat-chip" title="${escapeHtml(parts.name)}">${escapeHtml(parts.age)}</strong></div>
            <div class="fixture-cell fixture-cell-stage"><span>${escapeHtml(stageText)}</span></div>
            <div class="fixture-cell fixture-cell-teams"><div class="fixture-teams-inline"><strong>${escapeHtml(teamName(match.equipoLocalId))}</strong> <span class="vs-sep">vs</span> <strong>${escapeHtml(teamName(match.equipoVisitanteId))}</strong></div></div>
            <div class="fixture-cell fixture-cell-status">
                <span class="status-dot-label ${finished ? 'is-green' : 'is-yellow'}">${escapeHtml(STATUS_LABELS[match.estado] || match.estado)}</span>
                ${finished && match.score ? `<span class="fixture-cell-note">${escapeHtml(match.score)}</span>` : ''}
            </div>
            ${editor(match)}
        </article>`;
    };

    let viewMode = 'day';
    const currentFilters = () => ({
        date: view.querySelector('#fixture-filter-date').value === '__none' ? '' : view.querySelector('#fixture-filter-date').value,
        categoryId: view.querySelector('#fixture-filter-category').value,
        modality: view.querySelector('#fixture-filter-modality').value,
        phase: view.querySelector('#fixture-filter-phase').value,
        zoneId: view.querySelector('#fixture-filter-zone').value,
        court: view.querySelector('#fixture-filter-court').value,
        status: view.querySelector('#fixture-filter-status').value,
        categories
    });

    const syncQuickControls = () => {
        const selectedDate = view.querySelector('#fixture-filter-date').value;
        view.querySelectorAll('[data-day-chip]').forEach(chip => {
            const chipVal = chip.dataset.dayChip || '';
            const active = calendarDates.length === 1
                ? (!selectedDate || selectedDate === chipVal)
                : selectedDate === chipVal;
            chip.classList.toggle('active', active);
        });
        const quickCourt = view.querySelector('#quick-court-select');
        const filterCourt = view.querySelector('#fixture-filter-court');
        if (quickCourt && filterCourt && quickCourt.value !== filterCourt.value) {
            quickCourt.value = filterCourt.value;
        }
    };

    const bindEditors = () => {
        view.querySelectorAll('.schedule-match-form').forEach(form => form.addEventListener('submit', event => {
            event.preventDefault();
            try {
                const current = allMatches.find(match => match.id === form.dataset.id);
                const values = new FormData(form);
                const court = courts.find(item => item.id === values.get('courtId'));
                DataManager.updateMatches([{
                    ...current,
                    fecha: values.get('fecha'),
                    hora: values.get('hora'),
                    courtId: court.id,
                    cancha: court.name,
                    orden: values.get('orden') ? Number(values.get('orden')) : null
                }]);
                showToast('Horario y cancha actualizados.', { type: 'success' });
                initScheduleView();
            } catch (error) {
                showToast(error.message, { type: 'error' });
            }
        }));
        view.querySelectorAll('.eliminar-partido').forEach(button => button.addEventListener('click', async () => {
            const ok = await confirmDialog({
                title: '¿Eliminar este partido pendiente?',
                message: 'El encuentro se quitará del fixture. Los partidos finalizados nunca se modifican.',
                confirmLabel: 'Eliminar partido',
                danger: true
            });
            if (!ok) return;
            try {
                DataManager.removeMatch(button.dataset.id);
                showToast('Partido eliminado.', { type: 'info' });
                initScheduleView();
            } catch (error) {
                showToast(error.message, { type: 'error' });
            }
        }));
    };

    const onlyStartTime = () => Boolean(view.querySelector('#fixture-only-start-time')?.checked);

    const renderFixture = () => {
        syncQuickControls();
        const rawDate = view.querySelector('#fixture-filter-date').value;
        let visible = filterFixtureMatches(official, currentFilters());
        if (rawDate === '__none') visible = visible.filter(match => !match.fecha);

        const headerSub = view.querySelector('#fixture-header-subtitle');
        if (headerSub) {
            const labelDate = rawDate && rawDate !== '__none'
                ? formatDay(rawDate)
                : (calendarDates.length === 1 ? formatDay(calendarDates[0]) : 'Todas las jornadas');
            headerSub.textContent = `${labelDate} · ${visible.length} partido${visible.length === 1 ? '' : 's'} · ${activeCourts.length} cancha${activeCourts.length === 1 ? '' : 's'} activa${activeCourts.length === 1 ? '' : 's'}`;
        }

        const startOnly = onlyStartTime();
        const groups = viewMode === 'court'
            ? Map.groupBy(visible, match => match.courtId || match.cancha || '')
            : Map.groupBy(visible, match => match.fecha || '');
        const groupEntries = [...groups.entries()];
        const hideSingleDayHeader = viewMode === 'day' && groupEntries.length === 1 && Boolean(rawDate);

        view.querySelector('#fixture-list').innerHTML = visible.length ? groupEntries.map(([key, matches]) => {
            const ordered = matches.sort(fixtureCompare);
            const firstCourtDate = new Set();
            const rows = ordered.map(match => {
                const courtDateKey = `${match.fecha || ''}|${match.courtId || match.cancha || ''}`;
                const visibleHora = startOnly ? (firstCourtDate.has(courtDateKey) ? '' : (match.hora || '')) : (match.hora || '');
                firstCourtDate.add(courtDateKey);
                return card(match, visibleHora);
            }).join('');
            return `
                <section class="fixture-day">
                    <header class="fixture-day-header ${hideSingleDayHeader ? 'is-single-group' : ''}">
                        <div>
                            <span>${viewMode === 'court' ? 'CANCHA' : 'JORNADA'}</span>
                            <h4>${escapeHtml(viewMode === 'court' ? (courts.find(item => item.id === key)?.name || key || 'Sin cancha') : formatDay(key))}</h4>
                        </div>
                        <strong>${matches.length} partido${matches.length === 1 ? '' : 's'}</strong>
                    </header>
                    <div class="fixture-table-scroll">
                        <div class="fixture-table" role="table">
                            <div class="fixture-table-head" role="row">
                                <span>${startOnly ? 'Nº · INICIO' : 'Nº · HORA'}</span>
                                <span>CANCHA</span>
                                <span>CATEGORÍA</span>
                                <span>ETAPA · ZONA</span>
                                <span>PARTIDO</span>
                                <span>ESTADO</span>
                            </div>
                            ${rows}
                        </div>
                    </div>
                </section>`;
        }).join('') : `
            <div class="empty-state">
                <strong>${official.length ? 'No hay partidos que coincidan con estos filtros' : 'Todavía no hay partidos confirmados en el fixture'}</strong>
                <p>${official.length ? 'Probá limpiando los filtros o eligiendo otra jornada.' : 'Usá el panel "Armar y programar" para generar los encuentros y mezclar las categorías.'}</p>
            </div>`;
        bindEditors();
    };

    const exportRows = filters => fixtureRows({
        matches: official,
        categories: categories.map(item => ({
            ...item,
            categoryAge: categoryParts(item).age,
            modality: categoryParts(item).modality,
            edad: categoryParts(item).age,
            modalidad: categoryParts(item).modality
        })),
        teams: allTeams,
        zones: allZones,
        phaseLabels: PHASE_LABELS,
        filters
    });

    view.querySelector('#pairing-day')?.addEventListener('change', renderPairingContext);
    renderPairingContext();

    view.querySelectorAll('[data-day-chip]').forEach(chip => chip.addEventListener('click', () => {
        const targetDate = chip.dataset.dayChip || '';
        const select = view.querySelector('#fixture-filter-date');
        if (select) {
            select.value = select.value === targetDate && calendarDates.length > 1 ? '' : targetDate;
            renderFixture();
        }
    }));

    view.querySelector('#quick-court-select')?.addEventListener('change', event => {
        const filterCourt = view.querySelector('#fixture-filter-court');
        if (filterCourt) {
            filterCourt.value = event.currentTarget.value;
            renderFixture();
        }
    });

    view.querySelector('#court-config-form').addEventListener('submit', event => {
        event.preventDefault();
        try {
            const nextCourts = courts.map(court => ({
                ...court,
                name: view.querySelector(`[data-court-id="${court.id}"]`).value,
                active: Boolean(view.querySelector(`[data-court-active="${court.id}"]`)?.checked)
            }));
            if (!nextCourts.some(c => c.active)) {
                showToast('Debés mantener al menos una cancha activa para programar partidos.', { type: 'error' });
                return;
            }
            DataManager.setTournamentCourts(tournamentId, nextCourts);
            showToast('Configuración de canchas guardada.', { type: 'success' });
            initScheduleView();
        } catch (error) { showToast(error.message, { type: 'error' }); }
    });
    view.querySelector('#add-court').addEventListener('click', () => {
        try {
            DataManager.setTournamentCourts(tournamentId, [...courts, { id: `court_${Date.now()}`, name: `Cancha ${courts.length + 1}`, active: true }]);
            showToast('Cancha agregada.', { type: 'success' });
            initScheduleView();
        } catch (error) { showToast(error.message, { type: 'error' }); }
    });
    view.querySelectorAll('.remove-court').forEach(button => button.addEventListener('click', () => {
        if (courts.length === 1) {
            showToast('El torneo debe conservar al menos una cancha.', { type: 'warning' });
            return;
        }
        try {
            DataManager.setTournamentCourts(tournamentId, courts.filter(court => court.id !== button.dataset.courtId));
            showToast('Cancha eliminada.', { type: 'info' });
            initScheduleView();
        } catch (error) { showToast(error.message, { type: 'error' }); }
    }));
    view.querySelector('#block-config-form').addEventListener('submit', event => {
        event.preventDefault();
        try {
            view.querySelectorAll('[data-rest-category]').forEach(input => DataManager.setCategoryRestBlocks(tournamentId, input.dataset.restCategory, input.value));
            view.querySelectorAll('[data-priority-category]').forEach(sel => DataManager.setCategoryPriority(tournamentId, sel.dataset.priorityCategory, sel.value));
            showToast('Reglas de descanso y prioridades actualizadas.', { type: 'success' });
            initScheduleView();
        } catch (error) { showToast(error.message, { type: 'error' }); }
    });
    view.querySelectorAll('.eliminar-borrador').forEach(button => button.addEventListener('click', () => {
        try { DataManager.removeMatch(button.dataset.id); initScheduleView(); }
        catch (error) { showToast(error.message, { type: 'error' }); }
    }));
    view.querySelector('#btn-generar-emparejamientos').addEventListener('click', () => {
        try {
            const result = SchedulerService.generarFixtureFormato(tournamentId, activeCategoryId, { date: selectedPairingDay() });
            const warn = result.warnings?.length ? ` (${result.warnings.join(' ')})` : '';
            showToast(`${result.createdCount} emparejamiento${result.createdCount === 1 ? '' : 's'} generado${result.createdCount === 1 ? '' : 's'}.${warn}`, { type: 'success' });
            initScheduleView();
        } catch (error) { showToast(error.message, { type: 'error' }); }
    });
    view.querySelector('#special-cross-form')?.addEventListener('submit', event => {
        event.preventDefault();
        try {
            const values = new FormData(event.currentTarget);
            SpecialCrossService.create(tournamentId, activeCategoryId, values.get('local'), values.get('visitante'));
            showToast('Cruce especial creado.', { type: 'success' });
            initScheduleView();
        } catch (error) { showToast(error.message, { type: 'error' }); }
    });
    view.querySelector('#btn-confirmar-emparejamientos').addEventListener('click', () => {
        try {
            const count = SchedulerService.confirmarEmparejamientos(tournamentId, activeCategoryId);
            showToast(`${count} partido${count === 1 ? '' : 's'} confirmado${count === 1 ? '' : 's'}.`, { type: 'success' });
            initScheduleView();
        } catch (error) { showToast(error.message, { type: 'error' }); }
    });

    // Genera, confirma y programa automáticamente todas las categorías listas en 1 clic
    view.querySelector('#btn-generar-todo-torneo')?.addEventListener('click', () => {
        try {
            if (!calendarDates.length) {
                showToast('Primero configurá las fechas y horarios del torneo en Calendario.', { type: 'warning' });
                return;
            }
            let totalCreated = 0;
            const skipped = [];
            categories.forEach(cat => {
                const catTeams = DataManager.getTeamsByTournamentAndCategory(tournamentId, cat.id);
                if (catTeams.length < 2) return;
                const existingCatMatches = DataManager.getMatchesByTournamentAndCategory(tournamentId, cat.id);
                if (!existingCatMatches.length) {
                    try {
                        const res = SchedulerService.generarFixtureFormato(tournamentId, cat.id, {});
                        totalCreated += res.createdCount || 0;
                    } catch (err) {
                        skipped.push(`${cat.nombre}: ${err.message}`);
                        return;
                    }
                }
                try {
                    SchedulerService.confirmarEmparejamientos(tournamentId, cat.id);
                } catch (err) {
                    skipped.push(`${cat.nombre}: ${err.message}`);
                }
            });

            const prog = LogisticsService.programTournament(tournamentId);
            lastSchedulingFailures = prog.failures || [];
            if (lastSchedulingFailures.length) {
                showToast(`Se programaron ${prog.scheduled} encuentros y quedaron ${lastSchedulingFailures.length} con conflicto de capacidad/descanso. Revisá las alternativas del asistente.`, { type: 'warning', duration: 6000 });
            } else if (skipped.length) {
                showToast(`Programación parcial (${prog.scheduled} partidos). Revisá: ${skipped.join(' | ')}`, { type: 'warning', duration: 6000 });
            } else {
                showToast(`Fixture inteligente completado: ${prog.scheduled || official.length} encuentros intercalados y distribuidos en ${activeCourts.length} cancha(s).`, { type: 'success' });
            }
            initScheduleView();
        } catch (error) {
            showToast(error.message, { type: 'error' });
        }
    });

    view.querySelector('#btn-generar-programacion').addEventListener('click', () => {
        const before = LogisticsService.getTournamentMatches(tournamentId);
        try {
            const result = LogisticsService.programTournament(tournamentId);
            if (result.failures.length) {
                lastSchedulingFailures = result.failures;
                DataManager.restoreMatches(before);
                showToast(`Se detectaron ${result.failures.length} encuentro(s) sin bloque válido. El asistente muestra el motivo y cómo resolverlo.`, { type: 'warning', duration: 6000 });
                initScheduleView();
                return;
            }
            lastSchedulingFailures = [];
            showToast(`${result.scheduled} partido(s) programado(s) y validados sin conflictos.`, { type: 'success' });
            initScheduleView();
        } catch (error) { showToast(error.message, { type: 'error' }); }
    });
    view.querySelector('#btn-reorganizar-canchas').addEventListener('click', () => {
        try {
            const result = LogisticsService.reorganizeCourts(tournamentId);
            lastSchedulingFailures = [];
            if (!result.validation.valid) {
                showToast('Se reasignaron canchas, pero persisten alertas. Revisá el panel del asistente.', { type: 'warning' });
            } else {
                showToast(`Distribución de canchas equilibrada (${result.updated} ajuste${result.updated === 1 ? '' : 's'}).`, { type: 'success' });
            }
            initScheduleView();
        } catch (error) { showToast(error.message, { type: 'error' }); }
    });
    view.querySelector('#btn-reorganizar-fixture').addEventListener('click', async () => {
        const ok = await confirmDialog({
            title: 'Reorganizar fixture completo',
            message: 'Se recalcularán horarios y canchas de todos los partidos pendientes, mezclando categorías y respetando descansos. Los partidos finalizados no se tocan. ¿Continuar?',
            confirmLabel: 'Reorganizar ahora'
        });
        if (!ok) return;
        try {
            const result = LogisticsService.reorganizeFixture(tournamentId);
            lastSchedulingFailures = [];
            showToast(`${result.scheduled} partido(s) reprogramado(s) y validados.`, { type: 'success' });
            initScheduleView();
        } catch (error) {
            showToast(error.message, { type: 'error', duration: 6000 });
            initScheduleView();
        }
    });
    view.querySelector('#manual-group-match-form').addEventListener('submit', event => {
        event.preventDefault();
        try {
            const values = new FormData(event.currentTarget);
            const phase = values.get('phase') || 'ZONAS';
            const local = activeTeams.find(team => team.id === values.get('local'));
            const court = courts.find(item => item.id === values.get('courtId'));
            DataManager.createManualMatch({
                torneoId: tournamentId,
                categoriaId: activeCategoryId,
                zonaId: phase === 'ZONAS' ? local?.zonaId : null,
                tipo: phase === 'ZONAS' ? 'fase_zonas' : phase.toLowerCase(),
                phase,
                equipoLocalId: values.get('local'),
                equipoVisitanteId: values.get('visitante'),
                fecha: values.get('fecha'),
                hora: values.get('hora'),
                courtId: court.id,
                cancha: court.name,
                orden: values.get('orden') ? Number(values.get('orden')) : null,
                estado: 'programado'
            });
            showToast('Partido manual creado.', { type: 'success' });
            initScheduleView();
        } catch (error) { showToast(error.message, { type: 'error' }); }
    });
    view.querySelectorAll('.fixture-filters select').forEach(select => select.addEventListener('change', renderFixture));
    view.querySelector('#fixture-only-start-time')?.addEventListener('change', renderFixture);
    view.querySelector('#clear-fixture-filters').addEventListener('click', () => {
        view.querySelectorAll('.fixture-filters select').forEach(select => { select.value = ''; });
        renderFixture();
    });
    view.querySelectorAll('[data-view-mode]').forEach(button => button.addEventListener('click', () => {
        viewMode = button.dataset.viewMode;
        view.querySelectorAll('[data-view-mode]').forEach(item => item.classList.toggle('active', item === button));
        renderFixture();
    }));

    const openPrintModal = (mode = 'full', filterValue = '') => {
        PrintService.openFixturePrintPreviewModal(tournamentId, {
            mode,
            filterValue,
            phaseLabels: PHASE_LABELS
        });
    };

    view.querySelector('#btn-open-a4-preview-top')?.addEventListener('click', () => openPrintModal('full'));
    view.querySelector('#print-fixture')?.addEventListener('click', () => openPrintModal('full'));

    view.querySelector('#export-fixture-full').addEventListener('click', () => {
        try {
            downloadFixturePdf(tournament, exportRows({}), 'completo', 'TODAS LAS JORNADAS DEL TORNEO', { onlyStartTime: onlyStartTime() });
        } catch (error) {
            showToast(error.message, { type: 'error', duration: 6000 });
        }
    });
    view.querySelector('#export-fixture-spreadsheet').addEventListener('click', () => downloadFixtureSpreadsheet(tournament, exportRows({}), courts, { onlyStartTime: onlyStartTime() }));
    view.querySelector('#export-fixture-csv')?.addEventListener('click', () => downloadFixtureCsv(tournament, exportRows({}), 'completo'));
    view.querySelector('#export-fixture-category')?.addEventListener('click', () => {
        const selectedCatId = view.querySelector('#fixture-filter-category').value || activeCategoryId;
        openPrintModal('category', selectedCatId);
    });
    view.querySelector('#export-fixture-day').addEventListener('click', () => {
        const date = view.querySelector('#fixture-filter-date').value;
        openPrintModal('day', date && date !== '__none' ? date : '');
    });
    view.querySelector('#export-fixture-court').addEventListener('click', () => {
        const courtId = view.querySelector('#fixture-filter-court').value;
        const court = courts.find(item => item.id === courtId);
        openPrintModal('court', court?.name || '');
    });
    view.querySelector('#export-fixture-zone')?.addEventListener('click', () => {
        const zId = view.querySelector('#fixture-filter-zone').value;
        openPrintModal('zone', zId || '');
    });

    renderFixture();
};
