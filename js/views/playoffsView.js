import { AppState } from '../core/state.js';
import { escapeHtml } from '../core/escapeHtml.js';
import { DataManager } from '../data/dataManager.js';
import { PlayoffsService } from '../services/playoffs.js';
import {
    CompetitionEngine,
    CrucesEngine,
    KnockoutEngine,
    QualificationEngine,
    Top16Engine
} from '../engine/index.js';
import { formatLabelFor } from './formatConfigurator.js';
import { showToast } from '../ui/feedback.js';

const PHASE_LABELS = {
    ZONA_FINAL: 'SEGUNDA FASE · SUB-ZONAS',
    TOP_32: 'DIECISEISAVOS DE FINAL',
    TOP_16: 'OCTAVOS DE FINAL',
    TOP_8: 'CUARTOS DE FINAL',
    SEMIFINAL: 'SEMIFINALES',
    THIRD_PLACE: 'DEFINICIÓN DE PUESTOS',
    FINAL: 'GRAN FINAL'
};
const ORDERED_STAGE_PHASES = ['ZONA_FINAL', 'TOP_32', 'TOP_16', 'TOP_8', 'SEMIFINAL', 'THIRD_PLACE', 'FINAL'];

const nameOf = (teams, id) => teams.find(team => team.id === id)?.nombre || 'Por definir';
const sourceLabel = (sourceId, matches, isLoser = false, isCruces = false) => {
    if (!sourceId) return 'Por definir';
    const sourceMatch = matches.find(item => item.id === sourceId);
    if (!sourceMatch) return 'Por definir';
    if (isCruces && sourceMatch.phase === 'SEMIFINAL') {
        return `Ganador Cruce ${sourceMatch.orden || 1}`;
    }
    const stage = { TOP_32: 'Top 32', TOP_16: 'Octavos', TOP_8: 'Cuartos', SEMIFINAL: 'Semifinal' }[sourceMatch.phase] || sourceMatch.phase;
    return `${isLoser ? 'Perdedor' : 'Ganador'} ${stage} ${sourceMatch.orden || 1}`;
};
const participant = (match, side, teams, matches, isCruces = false) => {
    if (match[side]) return nameOf(teams, match[side]);
    const slot = side === 'equipoLocalId' ? 0 : 1;
    if (match.sourceLoserMatchIds?.[slot]) return sourceLabel(match.sourceLoserMatchIds[slot], matches, true, isCruces);
    return sourceLabel(match.sourceMatchIds?.[slot], matches, false, isCruces);
};

const formatScoreDash = score => String(score || '').replace('-', '–');

const renderMatchMeta = match => {
    const bits = [
        match.nombreEtapa || '',
        match.hora || match.fecha || 'Horario a definir',
        match.cancha || ''
    ].filter(Boolean);
    return bits.join(' · ');
};

const renderBracketCard = (match, teams, matches, isFinal = false, isCruces = false) => {
    const finished = match.estado === 'finalizado';
    return `
        <article class="bracket-card ${isFinal ? 'is-final-card' : ''}">
            <span class="bracket-card-meta">${escapeHtml(renderMatchMeta(match))}</span>
            <div class="bracket-card-teams">
                <strong>${escapeHtml(participant(match, 'equipoLocalId', teams, matches, isCruces))}</strong>
                <span class="vs-sep">vs</span>
                <strong>${escapeHtml(participant(match, 'equipoVisitanteId', teams, matches, isCruces))}</strong>
            </div>
            <span class="bracket-card-score ${finished ? '' : 'is-pending'}">${finished ? escapeHtml(formatScoreDash(match.score)) : 'Pendiente'}</span>
        </article>`;
};

export function initPlayoffsView() {
    let tournamentId;
    try { tournamentId = AppState.getTournament(); } catch { tournamentId = null; }
    const container = document.getElementById('eliminatorias-list');
    const controls = document.querySelector('#view-eliminatorias .panel-control');
    const categoryId = AppState.getCategory();
    if (!tournamentId || !categoryId) {
        controls.innerHTML = '';
        container.innerHTML = '<div class="empty-state"><strong>Elegí una categoría</strong><p>Seleccioná un torneo y una categoría desde Equipos para ver sus fases finales y eliminatorias.</p></div>';
        return;
    }

    const category = DataManager.getCategory(categoryId);
    const teams = DataManager.getTeamsByTournamentAndCategory(tournamentId, categoryId);
    const { config } = CompetitionEngine.getCategoryFormat(tournamentId, categoryId);
    const isSubZonesFormat = config.formatId === 'ZONAS_SUBZONAS';
    const isTop16 = config.formatId === 'TOP_16';
    const isCruces = config.formatId === 'CRUCES';

    let generationWarning = '';

    // En Cruces: si ambos cruces ya terminaron y la final aún no fue creada, la genera automáticamente.
    if (isCruces) {
        try {
            const autoCreated = CrucesEngine.autoGenerateFinalIfReady(tournamentId, categoryId);
            if (autoCreated?.created?.length && DataManager.getDaySchedules(tournamentId).length > 0) {
                try { CompetitionEngine.scheduleTournament(tournamentId); } catch { /* el usuario asignará horario en Programación */ }
            }
        } catch (error) {
            generationWarning = error?.message || '';
        }
    }

    const allMatches = DataManager.getMatchesByTournamentAndCategory(tournamentId, categoryId);
    const stageMatches = allMatches.filter(match => ORDERED_STAGE_PHASES.includes(match.phase));
    const hasKnockout = stageMatches.some(match => KnockoutEngine.ALL_KNOCKOUT_PHASES.includes(match.phase));
    const hasSubZones = stageMatches.some(match => match.phase === 'ZONA_FINAL' && match.subZoneId);

    // En Top 16 progresivo histórico (cuando sólo se creó TOP_16 sin pre-enlazar TOP_8), avanza automáticamente al terminar cada ronda.
    if (isTop16 && hasKnockout && teams.length >= 16) {
        const hasPrelinkedTop8 = stageMatches.some(m => m.phase === 'TOP_8');
        if (!hasPrelinkedTop8) {
            try {
                let current = DataManager.getMatchesByTournamentAndCategory(tournamentId, categoryId);
                const done = phase => current.filter(m => m.phase === phase).length > 0 && current.filter(m => m.phase === phase).every(m => m.estado === 'finalizado');
                if (done('TOP_16') && !current.some(m => m.phase === 'TOP_8')) PlayoffsService.generarTop8(tournamentId, categoryId);
                current = DataManager.getMatchesByTournamentAndCategory(tournamentId, categoryId);
                if (done('TOP_8') && !current.some(m => m.phase === 'SEMIFINAL')) PlayoffsService.generarTop4(tournamentId, categoryId);
                current = DataManager.getMatchesByTournamentAndCategory(tournamentId, categoryId);
                if (done('SEMIFINAL') && !current.some(m => m.phase === 'FINAL')) PlayoffsService.generarFinal(tournamentId, categoryId);
            } catch (error) {
                generationWarning = error?.message || 'No se pudo avanzar automáticamente la siguiente ronda.';
            }
        }
    }

    const catStatus = CompetitionEngine.getCategoryStatus(tournamentId, categoryId);
    const updatedMatches = DataManager.getMatchesByTournamentAndCategory(tournamentId, categoryId)
        .filter(match => ORDERED_STAGE_PHASES.includes(match.phase));

    let actionLabel = '';
    let canAdvance = false;
    let subtitleStatus = '';

    if (isSubZonesFormat) {
        const sourceProgress = QualificationEngine.isSourceStageCompleted(tournamentId, categoryId, ['ZONAS']);
        const champSubMatches = updatedMatches.filter(m => m.phase === 'ZONA_FINAL' && m.subZoneId && (m.subZoneTier || 'campeonato') === 'campeonato');
        const champSubCompleted = champSubMatches.length > 0 && champSubMatches.every(m => m.estado === 'finalizado');
        if (!hasSubZones) {
            actionLabel = 'Generar 2.ª Fase (Sub-zonas)';
            canAdvance = sourceProgress.ok;
            subtitleStatus = sourceProgress.ok ? 'Fase inicial completada · Listo para Sub-zonas' : sourceProgress.mensaje;
        } else if (!hasKnockout) {
            actionLabel = 'Generar Semifinales y Cruces de Puestos';
            canAdvance = champSubCompleted;
            const pendingChamp = champSubMatches.filter(m => m.estado !== 'finalizado').length;
            subtitleStatus = pendingChamp === 0
                ? 'Zonas Campeonato finalizadas · Listo para generar Semifinales y Cruces'
                : `2.ª Fase en juego · Faltan ${pendingChamp} partido${pendingChamp === 1 ? '' : 's'} en Zonas Campeonato`;
        } else {
            subtitleStatus = catStatus.completed ? 'Competencia finalizada' : 'Definiciones en juego';
        }
    } else if (isCruces) {
        const crucesState = CrucesEngine.getState(tournamentId, categoryId);
        if (!crucesState.hasCrosses) {
            actionLabel = 'Generar Cruces (1.º vs 4.º y 2.º vs 3.º)';
            if (teams.length < 4) {
                canAdvance = false;
                subtitleStatus = `Se necesitan al menos 4 equipos en la tabla general (hay ${teams.length}).`;
            } else {
                canAdvance = crucesState.guaranteedCompleted;
                subtitleStatus = crucesState.guaranteedCompleted
                    ? 'Partidos garantizados finalizados · Listo para generar Cruces'
                    : crucesState.guaranteedMessage;
            }
        } else if (!crucesState.hasFinal) {
            actionLabel = 'Generar Final';
            canAdvance = crucesState.crossesFinished;
            const pendingCrosses = crucesState.crosses.filter(m => m.estado !== 'finalizado').length;
            subtitleStatus = pendingCrosses === 0
                ? 'Cruces finalizados · Listo para disputar la Final'
                : `Cruces en juego · Falta${pendingCrosses === 1 ? '' : 'n'} ${pendingCrosses} cruce${pendingCrosses === 1 ? '' : 's'} por finalizar`;
        } else {
            subtitleStatus = crucesState.finalFinished ? 'Final completada · Sin tercer puesto' : 'Final generada (Ganador Cruce 1 vs Ganador Cruce 2) · Sin tercer puesto';
        }
    } else if (isTop16) {
        const guaranteedCheck = Top16Engine.verifyGuaranteedStageCompleted(tournamentId, categoryId);
        if (!hasKnockout) {
            actionLabel = 'Generar Octavos de final (Top 16)';
            if (teams.length < 16) {
                canAdvance = false;
                subtitleStatus = `Se necesitan al menos 16 equipos clasificados (actualmente hay ${teams.length}).`;
            } else {
                canAdvance = guaranteedCheck.ok;
                subtitleStatus = guaranteedCheck.ok
                    ? 'Partidos garantizados completados · 16 clasificados listos para Octavos'
                    : guaranteedCheck.mensaje;
            }
        } else if (!updatedMatches.some(m => m.phase === 'FINAL')) {
            actionLabel = 'Generar siguiente ronda';
            canAdvance = true;
            subtitleStatus = 'Cuadro Top 16 en disputa';
        } else {
            subtitleStatus = catStatus.completed ? 'Top 16 finalizado' : 'Cuadro Top 16 en disputa · Avance automático de ganadores';
        }
    } else {
        // Águilas Doradas Modelo +68 (TODOS_CONTRA_TODOS con semifinales y 3.º puesto)
        const sourceProgress = QualificationEngine.isSourceStageCompleted(tournamentId, categoryId, ['LIGA']);
        if (!hasKnockout) {
            actionLabel = 'Generar Semifinales y Final';
            canAdvance = sourceProgress.ok;
            subtitleStatus = sourceProgress.ok ? 'Zona única completada · Listo para Semifinales' : sourceProgress.mensaje;
        } else {
            subtitleStatus = catStatus.completed ? 'Competencia finalizada' : 'Semifinales y Final en disputa';
        }
    }

    const semisFinished = updatedMatches.filter(m => m.phase === 'SEMIFINAL').length === 2
        && updatedMatches.filter(m => m.phase === 'SEMIFINAL').every(m => m.estado === 'finalizado');
    // IMPORTANTE: Cruces NO contempla partido por el tercer puesto.
    const canGenerateThird = !isCruces && !isSubZonesFormat && semisFinished && !updatedMatches.some(m => m.phase === 'THIRD_PLACE');

    controls.innerHTML = `
        <div class="page-header" style="margin-bottom:0;">
            <div class="page-header-main">
                <span class="page-eyebrow">FASES FINALES · ${escapeHtml(category.nombre.toUpperCase())}</span>
                <h1>${isSubZonesFormat ? 'Sub-zonas y definiciones' : (isCruces ? 'Cruces y Final' : 'Cuadro final')}</h1>
                <p>${escapeHtml(formatLabelFor(config))} · ${escapeHtml(subtitleStatus)}</p>
            </div>
            <div class="page-header-actions">
                ${catStatus.champion ? `<span class="chip-pill chip-green">Campeón: ${escapeHtml(catStatus.champion.nombre)}</span>` : ''}
                ${canGenerateThird ? '<button id="btn-generar-tercer-puesto" class="btn-secondary" type="button">+ Tercer puesto</button>' : ''}
                ${actionLabel ? `<button id="btn-avanzar-etapa" class="btn-primary" type="button" ${canAdvance ? '' : 'disabled'}>${escapeHtml(actionLabel)}</button>` : ''}
            </div>
        </div>
        ${generationWarning ? `<div class="planning-warning" role="alert" style="margin-top:16px;">${escapeHtml(generationWarning)}</div>` : ''}`;

    if (!updatedMatches.length) {
        const emptyHelp = isSubZonesFormat
            ? 'Completá los resultados de las zonas iniciales (e interzonales si los hubiera) y presioná "Generar 2.ª Fase (Sub-zonas)".'
            : (isCruces
                ? 'Completá los partidos garantizados para habilitar la generación de Cruce 1 (1.º vs 4.º) y Cruce 2 (2.º vs 3.º).'
                : (isTop16
                    ? 'Completá los partidos garantizados con al menos 16 equipos para generar los 8 octavos de final (1.º vs 16.º al 8.º vs 9.º).'
                    : 'Completá la tabla general para generar Semifinales y Final.'));
        container.innerHTML = `
            <div class="empty-state">
                <strong>Todavía no se generó la siguiente instancia</strong>
                <p>${escapeHtml(emptyHelp)}</p>
            </div>`;
    } else {
        const sectionsOut = [];

        const earlyPhases = ['TOP_32', 'TOP_16', 'TOP_8'].filter(phase => updatedMatches.some(m => m.phase === phase));
        const semis = updatedMatches.filter(m => m.phase === 'SEMIFINAL');
        const thirdOnly = isCruces ? [] : updatedMatches.filter(m => m.phase === 'THIRD_PLACE' && (!m.placementRank || m.placementRank === 3));
        const extraPlacements = isCruces ? [] : updatedMatches
            .filter(m => m.phase === 'THIRD_PLACE' && Number(m.placementRank) >= 5)
            .sort((a, b) => Number(a.placementRank) - Number(b.placementRank));
        const finals = updatedMatches.filter(m => m.phase === 'FINAL');

        const columnsMarkup = [];
        earlyPhases.forEach(phase => {
            const items = updatedMatches.filter(m => m.phase === phase);
            columnsMarkup.push(`
                <section class="bracket-col" aria-label="${escapeHtml(PHASE_LABELS[phase])}">
                    <div class="bracket-col-block">
                        <h3 class="bracket-col-title">${escapeHtml(PHASE_LABELS[phase])}</h3>
                        <div class="bracket-cards-stack">
                            ${items.map(m => renderBracketCard(m, teams, updatedMatches, false, isCruces)).join('')}
                        </div>
                    </div>
                </section>`);
        });

        if (semis.length || thirdOnly.length || extraPlacements.length) {
            const semisHeading = isCruces ? 'CRUCES (1.º VS 4.º · 2.º VS 3.º)' : 'SEMIFINALES';
            columnsMarkup.push(`
                <section class="bracket-col" aria-label="${escapeHtml(semisHeading)}">
                    ${semis.length ? `
                        <div class="bracket-col-block">
                            <h3 class="bracket-col-title">${escapeHtml(semisHeading)}</h3>
                            <div class="bracket-cards-stack">
                                ${semis.map(m => renderBracketCard(m, teams, updatedMatches, false, isCruces)).join('')}
                            </div>
                        </div>
                    ` : ''}
                    ${thirdOnly.length ? `
                        <div class="bracket-col-block">
                            <h3 class="bracket-col-title">TERCER PUESTO</h3>
                            <div class="bracket-cards-stack">
                                ${thirdOnly.map(m => renderBracketCard(m, teams, updatedMatches, false, isCruces)).join('')}
                            </div>
                        </div>
                    ` : ''}
                    ${extraPlacements.length ? `
                        <div class="bracket-col-block">
                            <h3 class="bracket-col-title">CRUCES 5.º AL 8.º PUESTO</h3>
                            <div class="bracket-cards-stack">
                                ${extraPlacements.map(m => renderBracketCard(m, teams, updatedMatches, false, isCruces)).join('')}
                            </div>
                        </div>
                    ` : ''}
                </section>`);
        }

        if (finals.length) {
            columnsMarkup.push(`
                <section class="bracket-col" aria-label="Final">
                    <div class="bracket-col-block">
                        <h3 class="bracket-col-title is-final">FINAL</h3>
                        <div class="bracket-cards-stack">
                            ${finals.map(m => renderBracketCard(m, teams, updatedMatches, true, isCruces)).join('')}
                        </div>
                    </div>
                </section>`);
        }

        if (columnsMarkup.length) {
            const boardClass = columnsMarkup.length >= 4 ? 'bracket-board cols-4' : 'bracket-board';
            sectionsOut.push(`<div class="${boardClass}">${columnsMarkup.join('')}</div>`);
        }

        const subZoneMatches = updatedMatches.filter(m => m.phase === 'ZONA_FINAL' && m.subZoneId);
        if (subZoneMatches.length) {
            const bySub = Map.groupBy(subZoneMatches, m => m.subZoneId);
            const subCards = [...bySub.entries()].map(([, list]) => {
                const sample = list[0];
                const isChamp = (sample.subZoneTier || 'campeonato') === 'campeonato';
                const doneCount = list.filter(m => m.estado === 'finalizado').length;
                return `
                    <article class="zone-card" style="padding:16px;">
                        <header style="padding:0 0 12px 0;margin-bottom:12px;border-bottom:1px solid var(--border-subtle);">
                            <div class="zone-card-title-group">
                                <h3>${escapeHtml(sample.subZoneName || sample.subZoneCode || 'Sub-zona')}</h3>
                                <span>${doneCount} de ${list.length} partidos jugados</span>
                            </div>
                            <span class="chip-pill ${isChamp ? 'chip-blue' : 'chip-green'}">${isChamp ? 'CAMPEONATO' : 'DEFINE POR TABLA'}</span>
                        </header>
                        <div class="bracket-cards-stack">
                            ${list.map(m => renderBracketCard(m, teams, updatedMatches, false, isCruces)).join('')}
                        </div>
                    </article>`;
            }).join('');

            sectionsOut.push(`
                <section style="margin-top:${columnsMarkup.length ? '24px' : '0'};" aria-label="Partidos de Segunda Fase">
                    <span class="page-eyebrow" style="display:block;margin-bottom:12px;">SEGUNDA FASE · RECLASIFICACIÓN POR SUB-ZONAS</span>
                    <div class="zones-grid">${subCards}</div>
                </section>`);
        }

        container.innerHTML = sectionsOut.join('');
    }

    controls.querySelector('#btn-avanzar-etapa')?.addEventListener('click', () => {
        try {
            const hasCalendar = DataManager.getDaySchedules(tournamentId).length > 0;
            const result = CompetitionEngine.advanceStage(tournamentId, categoryId, { schedule: false });
            if (hasCalendar && result.created?.length) {
                try {
                    CompetitionEngine.scheduleTournament(tournamentId);
                } catch {
                    showToast('Instancia generada. Asigná o revisá horarios en Programación.', { type: 'warning' });
                    initPlayoffsView();
                    return;
                }
            }
            const stageNames = {
                SUBZONAS: 'Segunda Fase (Sub-zonas)',
                CRUCES: 'Cruces (1.º vs 4.º y 2.º vs 3.º)',
                FINAL: 'Final',
                TOP_16: 'Cuadro Top 16'
            };
            showToast(`Se generaron ${result.created?.length || 0} encuentros de ${stageNames[result.stage] || 'Eliminatorias'}.`, { type: 'success' });
            initPlayoffsView();
        } catch (error) {
            showToast(error.message, { type: 'error' });
        }
    });

    controls.querySelector('#btn-generar-tercer-puesto')?.addEventListener('click', () => {
        try {
            PlayoffsService.generarTercerPuesto(tournamentId, categoryId);
            showToast('Partido por el tercer puesto generado.', { type: 'success' });
            initPlayoffsView();
        } catch (error) {
            showToast(error.message, { type: 'error' });
        }
    });
}
