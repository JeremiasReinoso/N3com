import { AppState } from '../core/state.js';
import { DataManager, PLANNING_STAGES } from '../data/dataManager.js';
import { PLANNING_STAGE_DEFINITIONS } from '../domain/tournamentStages.js';
import { goToTournament } from '../core/tournamentRoute.js';
import { showToast } from '../ui/feedback.js';

export const PLANNING_STAGE_OPTIONS = PLANNING_STAGE_DEFINITIONS
    .filter(({ id }) => id !== PLANNING_STAGES.TOP_4)
    .map(({ id, label }) => [id, label]);

const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
}[character]));

const capFirst = str => (str ? str[0].toUpperCase() + str.slice(1) : '');
const formatShortDay = date => {
    const d = new Date(`${date}T12:00:00`);
    const weekday = capFirst(new Intl.DateTimeFormat('es-AR', { weekday: 'long' }).format(d));
    return `${weekday} ${d.getDate()}`;
};
const formatDay = date => new Intl.DateTimeFormat('es-AR', { weekday: 'long', day: '2-digit', month: 'long' })
    .format(new Date(`${date}T12:00:00`));

const isOfficial = match => match.confirmado || ['pendiente', 'programado', 'finalizado'].includes(match.estado);
const matchesStage = (match, stages) => stages.some(stage => (
    stage === PLANNING_STAGES.GUARANTEED ? (match.phase === 'ZONAS' || match.phase === 'LIGA')
        : stage === PLANNING_STAGES.ZONES ? (match.phase === 'ZONAS' || match.phase === 'LIGA')
            : stage === PLANNING_STAGES.SECOND_PHASE ? match.phase === 'ZONA_FINAL'
                : stage === PLANNING_STAGES.FINAL ? (match.phase === 'FINAL' || match.phase === 'THIRD_PLACE')
                    : match.phase === stage
));
const dayStatus = (stages, matches) => {
    if (!stages.length) return ['unconfigured', 'No juega este día'];
    const relevant = matches.filter(match => matchesStage(match, stages));
    if (!relevant.length || relevant.some(match => !isOfficial(match))) return ['pending', 'Emparejamientos pendientes'];
    if (relevant.every(match => match.estado === 'finalizado')) return ['closed', 'Fixture confirmado'];
    if (relevant.every(isOfficial)) return ['confirmed', 'Fixture confirmado'];
    return ['configured', 'Configurada'];
};

export const initPlanningView = () => {
    const view = document.getElementById('view-planificacion');
    let tournamentId;
    try { tournamentId = AppState.getTournament(); } catch { tournamentId = null; }
    const tournament = tournamentId ? DataManager.getTournament(tournamentId) : null;
    if (!tournament) {
        view.innerHTML = '<div class="empty-state"><strong>Elegí un torneo</strong><p>Seleccioná un torneo desde Mis torneos para configurar sus días de competencia.</p></div>';
        return;
    }

    const categories = DataManager.getCategoriesByTournament(tournamentId);
    let categoryId = AppState.getCategory();
    if (categories.length && !categories.some(c => c.id === categoryId)) {
        categoryId = categories[0].id;
        AppState.setCategory(categoryId);
    }
    const category = categoryId ? DataManager.getCategory(categoryId) : null;
    if (!categories.length || !category) {
        view.innerHTML = `
            <div class="empty-state">
                <strong>Primero creá las categorías</strong>
                <p>Agregá las categorías participantes en la pestaña Equipos para asignar qué días juega cada una.</p>
                <button type="button" class="btn-primary" id="btn-planning-go-teams">Ir a Equipos</button>
            </div>`;
        view.querySelector('#btn-planning-go-teams')?.addEventListener('click', () => goToTournament(tournamentId, 'equipos'));
        return;
    }

    const dates = DataManager.getCalendarDates(tournamentId);
    if (!dates.length) {
        view.innerHTML = `
            <div class="planning-heading page-header">
                <div class="page-header-main">
                    <span class="eyebrow page-eyebrow">DÍAS Y CATEGORÍAS · ${escapeHtml(tournament.nombre.toUpperCase())}</span>
                    <h1>Configuración de días de competencia</h1>
                    <p>Activá qué categorías participan cada día y distribuí sus fases. Guardar no crea ni borra partidos.</p>
                </div>
            </div>
            <div class="empty-state">
                <strong>Primero definí los días del torneo</strong>
                <p>Configurá el período de juego (viernes, sábado, domingo u otros días) en Calendario para habilitar las jornadas.</p>
                <button type="button" class="btn-primary" id="btn-planning-go-calendar">Configurar calendario</button>
            </div>`;
        view.querySelector('#btn-planning-go-calendar')?.addEventListener('click', () => goToTournament(tournamentId, 'calendario'));
        return;
    }

    const matrix = DataManager.getDayCategoryMatrix(tournamentId);
    const planning = DataManager.getCategoryPlanning(tournamentId, categoryId);
    const byDate = new Map((planning?.days || []).map(day => [day.date, day.stages]));
    const matches = DataManager.getMatchesByTournamentAndCategory(tournamentId, categoryId);
    const unavailableDays = (planning?.days || []).filter(day => !dates.includes(day.date) && day.stages.length);

    view.innerHTML = `
        <div class="planning-heading page-header">
            <div class="page-header-main">
                <span class="eyebrow page-eyebrow">PLANIFICACIÓN POR CATEGORÍA · ${escapeHtml(category.nombre.toUpperCase())}</span>
                <h1>Días de competencia y etapas</h1>
                <p>Seleccioná qué categorías juegan cada jornada y cómo se reparten sus fases. Guardar no crea ni borra partidos.</p>
            </div>
            <div class="page-header-actions">
                <button id="btn-open-calendar-from-plan" class="btn-secondary" type="button">Fechas y horarios</button>
                <button id="configure-next-day" class="btn-secondary" type="button">+ Configurar jornada</button>
            </div>
        </div>

        <section class="form-card panel-control day-category-matrix-card" aria-label="Categorías habilitadas por día">
            <div class="form-title">
                <div>
                    <span class="page-eyebrow">MATRIZ DEL TORNEO</span>
                    <h3>Categorías habilitadas por día</h3>
                    <p>Activá o desactivá qué categorías compiten en cada jornada. El generador de fixtures solo mezclará las categorías activas de ese día.</p>
                </div>
                <span class="chip-pill chip-blue">${dates.length} JORNADA${dates.length === 1 ? '' : 'S'}</span>
            </div>
            <form id="day-categories-matrix-form">
                <div class="planning-days">
                    ${matrix.days.map(day => {
                        const activeCount = day.categories.filter(c => c.enabled).length;
                        return `
                            <fieldset class="planning-day" data-matrix-date="${escapeHtml(day.date)}">
                                <legend>
                                    <span>${escapeHtml(formatShortDay(day.date))}</span>
                                    <small>${escapeHtml(day.date.split('-').reverse().join('/'))}</small>
                                </legend>
                                <span class="planning-status ${activeCount ? 'confirmed' : 'unconfigured'}">${activeCount} de ${categories.length} categoría${categories.length === 1 ? '' : 's'}</span>
                                <div class="planning-stage-grid">
                                    ${day.categories.map(catEntry => `
                                        <label class="planning-stage">
                                            <input type="checkbox" name="matrix_${escapeHtml(day.date)}" value="${escapeHtml(catEntry.categoryId)}" ${catEntry.enabled ? 'checked' : ''}>
                                            <span>${escapeHtml(catEntry.nombre)}</span>
                                        </label>`).join('')}
                                </div>
                            </fieldset>`;
                    }).join('')}
                </div>
                <div class="planning-actions" style="margin-top: 14px;">
                    <button class="btn-primary" type="submit">Guardar categorías por día</button>
                </div>
            </form>
        </section>

        <section class="form-card panel-control" aria-label="Distribución de fases por día">
            <div class="form-title">
                <div>
                    <span class="page-eyebrow">DETALLE DE ETAPAS · ${escapeHtml(category.nombre.toUpperCase())}</span>
                    <h3>Fases de ${escapeHtml(category.nombre)} en cada jornada</h3>
                    <p>Podés repartir la Fase de zonas, la Segunda fase (Sub-zonas) y las Semifinales/Finales en distintos días.</p>
                </div>
            </div>

            ${categories.length > 1 ? `
                <div class="category-chips-bar" style="margin-bottom: 16px;" role="tablist" aria-label="Seleccionar categoría a planificar">
                    ${categories.map(cat => `
                        <button type="button" class="category-pill ${cat.id === categoryId ? 'active' : ''} planning-cat-switch" data-cat-id="${escapeHtml(cat.id)}">
                            <strong>${escapeHtml(cat.nombre)}</strong>
                        </button>`).join('')}
                </div>
            ` : ''}

            ${unavailableDays.length ? `<div class="planning-warning"><strong>Atención:</strong> hay jornadas fuera del calendario actual (${unavailableDays.map(day => formatDay(day.date)).join(', ')}). Se conservarán sin modificar hasta que vuelvas a habilitar esas fechas.</div>` : ''}

            <form id="category-planning-form">
                <div class="planning-days">${dates.map(date => {
                    const enabledOnDay = DataManager.isCategoryEnabledOnDate(tournamentId, categoryId, date);
                    const stages = enabledOnDay ? (byDate.get(date) || []) : [];
                    const [statusClass, statusLabel] = dayStatus(stages, matches.filter(match => match.fecha === date));
                    return `
                        <fieldset class="planning-day" data-date="${escapeHtml(date)}">
                            <legend>
                                <span>${escapeHtml(formatShortDay(date))}</span>
                                <small>${escapeHtml(date.split('-').reverse().join('/'))}</small>
                            </legend>
                            <span class="planning-status ${statusClass}">${escapeHtml(statusLabel)}</span>
                            <div class="planning-stage-grid">
                                ${PLANNING_STAGE_OPTIONS.map(([value, label]) => `
                                    <label class="planning-stage">
                                        <input type="checkbox" name="${escapeHtml(date)}" value="${escapeHtml(value)}" ${stages.includes(value) ? 'checked' : ''}>
                                        <span>${escapeHtml(label)}</span>
                                    </label>`).join('')}
                            </div>
                        </fieldset>`;
                }).join('')}</div>
                <div class="planning-actions">
                    <button class="btn-primary" type="submit">Guardar etapas de ${escapeHtml(category.nombre)}</button>
                </div>
            </form>
        </section>`;

    view.querySelector('#btn-open-calendar-from-plan')?.addEventListener('click', () => {
        goToTournament(tournamentId, 'calendario');
    });

    view.querySelectorAll('.planning-cat-switch').forEach(btn => btn.addEventListener('click', () => {
        AppState.setCategory(btn.dataset.catId);
        initPlanningView();
    }));

    const focusDay = fieldset => {
        fieldset?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        fieldset?.querySelector('input')?.focus();
        fieldset?.classList.add('is-editing');
    };
    view.querySelector('#configure-next-day').addEventListener('click', () => {
        const stageDays = [...view.querySelectorAll('#category-planning-form .planning-day')];
        focusDay(stageDays.find(day => !day.querySelector('input:checked')) || stageDays[0]);
    });

    view.querySelector('#day-categories-matrix-form').addEventListener('submit', event => {
        event.preventDefault();
        try {
            const enabledByDate = {};
            dates.forEach(date => {
                enabledByDate[date] = [...view.querySelectorAll(`input[name="matrix_${date}"]:checked`)].map(input => input.value);
            });
            DataManager.setTournamentDayCategories(tournamentId, enabledByDate);
            showToast('Categorías habilitadas por día actualizadas.', { type: 'success' });
            initPlanningView();
        } catch (error) {
            showToast(error.message, { type: 'error' });
        }
    });

    view.querySelector('#category-planning-form').addEventListener('submit', event => {
        event.preventDefault();
        try {
            const days = dates.map(date => ({
                date,
                stages: [...view.querySelectorAll(`#category-planning-form input[name="${date}"]:checked`)].map(input => input.value)
            }));
            unavailableDays.forEach(day => days.push(day));
            DataManager.setCategoryPlanning(tournamentId, categoryId, days);
            showToast(`Planificación de ${category.nombre} guardada.`, { type: 'success' });
            initPlanningView();
        } catch (error) {
            showToast(error.message, { type: 'error' });
        }
    });
};
