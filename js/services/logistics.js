import { DataManager } from '../data/dataManager.js';
import { isAllowedSpecialCross } from './specialCrosses.js';
import { RestEngine } from '../engine/restEngine.js';
import { CourtDistributionEngine } from '../engine/courtDistributionEngine.js';
import { IntelligentFixtureEngine } from '../engine/intelligentFixtureEngine.js';
import { ConflictAssistantEngine } from '../engine/conflictAssistantEngine.js';
import { buildZoneCourtAssignments } from '../engine/zoneCourtEngine.js';

const logisticsMinutesFromTime = time => {
    const [hour, minute] = String(time).split(':').map(Number);
    return hour * 60 + minute;
};
const timeFromMinutes = minutes => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const logisticsTimeBlocksForDay = (tournamentId, day) => {
    const settings = DataManager.getTournamentSchedulingSettings(tournamentId);
    if (!day?.fecha || !/^\d{2}:\d{2}$/.test(day.inicio || '') || !/^\d{2}:\d{2}$/.test(day.fin || '')) return [];
    const start = logisticsMinutesFromTime(day.inicio);
    const end = logisticsMinutesFromTime(day.fin);
    const slotInterval = settings.slotInterval || settings.blockDuration;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start >= end || slotInterval < 1 || settings.blockDuration < 1) return [];
    const blocks = [];
    for (let minute = start; minute + settings.blockDuration <= end; minute += slotInterval) blocks.push(timeFromMinutes(minute));
    return blocks;
};
const logisticsPhaseFor = match => match.phase || 'ZONAS';
const logisticsIsOfficial = match => match.confirmado || ['pendiente', 'programado', 'confirmado', 'en_juego', 'finalizado'].includes(match.estado);
const logisticsTeamsOverlap = (left, right) => [left.equipoLocalId, left.equipoVisitanteId].filter(Boolean)
    .some(id => [right.equipoLocalId, right.equipoVisitanteId].filter(Boolean).includes(id));
const logisticsCourtKey = match => match.courtId || match.cancha;
const phaseOrder = { ZONAS: 1, LIGA: 1, ZONA_FINAL: 2, TOP_32: 2, TOP_16: 3, TOP_8: 4, TOP_4: 5, SEMIFINAL: 5, THIRD_PLACE: 6, FINAL: 7 };
const logisticsIssue = (match, type, message) => ({ matchId: match.id, type, message });

const logisticsAllowedDates = (tournamentId, match) => {
    const calendar = DataManager.getCalendarDates(tournamentId)
        .filter(date => DataManager.isCategoryEnabledOnDate(tournamentId, match.categoriaId, date));
    const planning = DataManager.getCategoryPlanning(tournamentId, match.categoriaId);
    const phase = logisticsPhaseFor(match);
    if (!planning) {
        if (calendar.length > 1 && ['SEMIFINAL', 'THIRD_PLACE', 'FINAL', 'ZONA_FINAL'].includes(phase)) return [calendar.at(-1), ...calendar.slice(0, -1)];
        return calendar;
    }
    const planned = DataManager.getPlanningDatesForStage(tournamentId, match.categoriaId, phase);
    return calendar.filter(date => planned.includes(date));
};

// La disponibilidad se calcula sobre el fixture completo, nunca por categoría.
// Esto permite ordenar primero los partidos que tienen menos alternativas y
// reservarles el recurso global antes de ocupar slots más flexibles.
const logisticsCandidateCapacity = (tournamentId, match, days, courts) => {
    const dates = logisticsAllowedDates(tournamentId, match);
    return dates.reduce((total, date) => {
        const day = days.find(item => item.fecha === date);
        return total + (day ? logisticsTimeBlocksForDay(tournamentId, day).length : 0) * courts.length;
    }, 0);
};

// Devuelve qué regla impide ocupar ese bloque. Se usa tanto para aceptar una
// asignación como para explicarle al organizador por qué no se pudo programar.
const logisticsSlotIssues = (candidate, scheduled, settings, restByCategory = null) => {
    const issues = { court: false, team: false, rest: false, consecutive: false };
    const start = logisticsMinutesFromTime(candidate.hora);
    const end = start + settings.blockDuration;
    const candidateRest = restByCategory ? (restByCategory.get(candidate.categoriaId) || 0) : DataManager.getCategoryRestBlocks(candidate.categoriaId);
    const slotInterval = settings.slotInterval || settings.blockDuration;
    for (const other of scheduled) {
        if (candidate.fecha !== other.fecha || !other.hora) continue;
        const otherStart = logisticsMinutesFromTime(other.hora);
        const otherEnd = otherStart + settings.blockDuration;
        const overlaps = start < otherEnd && otherStart < end;
        if (overlaps && logisticsCourtKey(candidate) === logisticsCourtKey(other)) { issues.court = true; continue; }
        if (overlaps && logisticsTeamsOverlap(candidate, other)) { issues.team = true; continue; }
        if (!logisticsTeamsOverlap(candidate, other)) continue;
        const otherRest = restByCategory ? (restByCategory.get(other.categoriaId) || 0) : DataManager.getCategoryRestBlocks(other.categoriaId);
        const rest = Math.max(candidateRest, otherRest);
        if (rest > 0 && Math.abs(start - otherStart) < slotInterval * (rest + 1)) issues.rest = true;
        // Regla universal del fixture: un equipo no disputa dos bloques
        // consecutivos, incluso cuando su categoría no configure descanso.
        // Debe mediar al menos un bloque (y por tanto un partido intermedio en
        // el fixture general) entre dos apariciones del mismo equipo.
        if (Math.abs(start - otherStart) === slotInterval) issues.consecutive = true;
    }
    return issues;
};

const logisticsSlotIsValid = (candidate, scheduled, settings, restByCategory = null) => !Object.values(logisticsSlotIssues(candidate, scheduled, settings, restByCategory)).some(Boolean);

const distributionDifference = loads => {
    const values = [...loads.values()];
    return values.length ? Math.max(...values) - Math.min(...values) : 0;
};

// Puntaje determinista de una agenda. El orden de los términos es deliberado:
// una cancha equilibrada nunca puede compensar un conflicto deportivo.
const scheduleScore = (matches, courts) => {
    const loads = new Map(courts.map(court => [court.id, 0]));
    const byDay = new Map();
    matches.forEach(match => {
        const court = courts.find(item => item.id === match.courtId || item.name === match.cancha);
        if (court) loads.set(court.id, loads.get(court.id) + 1);
        const key = `${match.fecha}|${match.hora}`;
        const slot = byDay.get(key) || new Set();
        if (court) slot.add(court.id);
        byDay.set(key, slot);
    });
    const imbalance = distributionDifference(loads);
    const slotSpread = [...byDay.values()].reduce((total, used) => total + Math.abs(courts.length - used.size), 0);
    return { conflicts: 0, imbalance, slotSpread, byCourt: Object.fromEntries(loads) };
};

export const fixtureCompare = (left, right) => String(left.fecha || '9999-99-99').localeCompare(String(right.fecha || '9999-99-99'))
    || String(left.hora || '99:99').localeCompare(String(right.hora || '99:99'))
    || String(left.cancha || '').localeCompare(String(right.cancha || ''), 'es', { numeric: true })
    || Number(left.orden || Number.MAX_SAFE_INTEGER) - Number(right.orden || Number.MAX_SAFE_INTEGER);

export const LogisticsService = {
    // Cancha obligatoria por zona (todas las categorías comparten Zona A → Cancha 1, B → 2 …) y regla
    // especial de interzonales. Devuelve Map<matchId, court> sólo para partidos con regla de cancha.
    getZoneCourtAssignments(tournamentId, matches, courts) {
        const categories = DataManager.getCategoriesByTournament(tournamentId);
        return buildZoneCourtAssignments({
            matches,
            courts,
            categoryOrder: categories.map(cat => cat.id),
            teams: categories.flatMap(cat => DataManager.getTeamsByTournamentAndCategory(tournamentId, cat.id)),
            zones: categories.flatMap(cat => DataManager.getZonesByTournamentAndCategory(tournamentId, cat.id))
        });
    },

    // Completa la asignación persistida de todos los partidos que forman parte
    // del fixture. Es deliberadamente global: las categorías comparten las
    // mismas canchas y ninguna pantalla debe inventar una asignación propia.
    ensureAllMatchesHaveCourts(tournamentId, { includeDrafts = false } = {}) {
        const allCourts = DataManager.getTournamentCourts(tournamentId);
        const activeCourts = DataManager.getActiveTournamentCourts(tournamentId);
        const courts = activeCourts.length ? activeCourts : allCourts;
        const matches = this.getTournamentMatches(tournamentId)
            .filter(match => includeDrafts || logisticsIsOfficial(match));
        if (!matches.length) return { matches, updated: 0 };
        if (!allCourts.length) throw new Error(`No se pudieron asignar las canchas a todos los partidos. Se detectaron ${matches.length} partidos sin cancha. Revisá la configuración logística del torneo.`);

        const allCourtIds = new Set(allCourts.map(court => court.id));
        const allCourtNames = new Map(allCourts.map(court => [court.name, court.id]));
        const bySlot = new Map();
        const loadsByDate = new Map();
        const updates = [];
        const ordered = [...matches].sort(fixtureCompare);
        const dateKey = match => match.fecha || '__sin_fecha__';
        const slotKey = match => `${dateKey(match)}|${match.hora || '__sin_hora__'}`;
        const loadsFor = date => {
            if (!loadsByDate.has(date)) loadsByDate.set(date, new Map(allCourts.map(court => [court.id, 0])));
            return loadsByDate.get(date);
        };
        const usedFor = key => {
            if (!bySlot.has(key)) bySlot.set(key, new Set());
            return bySlot.get(key);
        };
        const configuredCourt = match => allCourtIds.has(match.courtId)
            ? allCourts.find(court => court.id === match.courtId)
            : allCourts.find(court => court.id === allCourtNames.get(match.cancha));

        ordered.forEach(match => {
            const existingCourt = configuredCourt(match);
            if (existingCourt) {
                loadsFor(dateKey(match)).set(existingCourt.id, loadsFor(dateKey(match)).get(existingCourt.id) + 1);
                usedFor(slotKey(match)).add(existingCourt.id);
                if (match.courtId !== existingCourt.id || match.cancha !== existingCourt.name) updates.push({ ...match, courtId: existingCourt.id, cancha: existingCourt.name });
                return;
            }

            const date = dateKey(match);
            const loads = loadsFor(date);
            const used = usedFor(slotKey(match));
            const available = courts.filter(court => !used.has(court.id));
            // Prefer una cancha libre en el mismo bloque. Si los datos ya
            // contienen más partidos simultáneos que canchas, el fallback
            // sigue asignando una cancha válida y deja el conflicto visible
            // para validateSchedule, sin perder el partido.
            const candidates = available.length ? available : courts;
            const court = [...candidates].sort((left, right) => loads.get(left.id) - loads.get(right.id)
                || left.name.localeCompare(right.name, 'es', { numeric: true }))[0];
            loads.set(court.id, loads.get(court.id) + 1);
            used.add(court.id);
            updates.push({ ...match, courtId: court.id, cancha: court.name });
        });

        if (updates.length) DataManager.updateMatches(updates);
        const normalized = this.getTournamentMatches(tournamentId)
            .filter(match => includeDrafts || logisticsIsOfficial(match));
        const missing = normalized.filter(match => !configuredCourt(match));
        if (missing.length) throw new Error(`No se pudieron asignar las canchas a todos los partidos. Se detectaron ${missing.length} partidos sin cancha. Revisá la configuración logística del torneo.`);
        return { matches: normalized, updated: updates.length };
    },

    getTournamentMatches(tournamentId) {
        return DataManager.getCategoriesByTournament(tournamentId)
            .flatMap(category => DataManager.getMatchesByTournamentAndCategory(tournamentId, category.id));
    },

    // Etiqueta visible de un partido para mensajes de logística y conflictos.
    getMatchLabel(tournamentId, match) {
        const category = DataManager.getCategory(match.categoriaId);
        const teams = DataManager.getTeamsByTournamentAndCategory(tournamentId, match.categoriaId);
        const teamName = id => teams.find(team => team.id === id)?.nombre || 'Equipo sin nombre';
        return `${category?.nombre || 'Sin categoría'}: ${teamName(match.equipoLocalId)} vs ${teamName(match.equipoVisitanteId)}`;
    },

    generateTimeBlocks(tournamentId, day) {
        const settings = DataManager.getTournamentSchedulingSettings(tournamentId);
        if (!day?.fecha || !/^\d{2}:\d{2}$/.test(day.inicio || '') || !/^\d{2}:\d{2}$/.test(day.fin || '')) return [];
        const start = logisticsMinutesFromTime(day.inicio);
        const end = logisticsMinutesFromTime(day.fin);
        const blocks = [];
        const slotInterval = settings.slotInterval || settings.blockDuration;
        if (!Number.isInteger(start) || !Number.isInteger(end) || start >= end || slotInterval < 1 || settings.blockDuration < 1) return blocks;
        for (let minute = start; minute + settings.blockDuration <= end; minute += slotInterval) {
            blocks.push(timeFromMinutes(minute));
        }
        return blocks;
    },

    // Única fuente de slots: calendario por fecha + configuración logística
    // global del torneo. Nunca se generan horas fuera de este conjunto.
    generateTimeSlots(tournamentId) {
        return DataManager.getDaySchedules(tournamentId).flatMap(day => this.generateTimeBlocks(tournamentId, day).map(hora => ({ fecha: day.fecha, hora })));
    },

    getGeneralFixture(tournamentId, { includeDrafts = false } = {}) {
        return this.ensureAllMatchesHaveCourts(tournamentId, { includeDrafts }).matches.sort(fixtureCompare);
    },

    // Explica qué regla bloqueó cada partido que no pudo colocarse. El
    // organizador necesita saber si fue cancha, equipo, descanso o jornada.
    explainFailure(tournamentId, match, dates, days, courts, scheduled, settings) {
        if (!dates.length) return ['jornada no habilitada o etapa no planificada'];
        const counts = { court: 0, team: 0, rest: 0, consecutive: 0 };
        let candidates = 0;
        for (const date of dates) {
            const day = days.find(item => item.fecha === date);
            if (!day) continue;
            for (const hora of this.generateTimeBlocks(tournamentId, day)) {
                for (const court of courts) {
                    candidates += 1;
                    const issues = logisticsSlotIssues({ ...match, fecha: date, hora, courtId: court.id, cancha: court.name }, scheduled, settings);
                    if (issues.court) counts.court += 1;
                    if (issues.team) counts.team += 1;
                    if (issues.rest) counts.rest += 1;
                    if (issues.consecutive) counts.consecutive += 1;
                }
            }
        }
        if (!candidates) return ['la jornada no tiene bloques horarios disponibles'];
        const labels = {
            court: 'todas las canchas ocupadas en ese bloque',
            team: 'los equipos ya tienen un partido en ese horario',
            rest: 'descanso insuficiente entre partidos del mismo equipo',
            consecutive: 'el equipo ya disputa un partido en el bloque anterior o posterior'
        };
        const totalBlock = Object.keys(counts).filter(key => counts[key] === candidates);
        const reasons = totalBlock.length ? totalBlock : Object.keys(counts).filter(key => counts[key] > 0);
        return reasons.length ? reasons.map(key => labels[key]) : ['no se encontró una combinación válida de cancha y horario'];
    },

    programTournament(tournamentId) {
        const allCourts = DataManager.getTournamentCourts(tournamentId);
        const courts = DataManager.getActiveTournamentCourts(tournamentId);
        const days = DataManager.getDaySchedules(tournamentId);
        if (!days.length) throw new Error('Configurá al menos una jornada en Calendario antes de programar.');
        if (!allCourts.length || !courts.length) throw new Error('Configurá al menos una cancha disponible para el torneo.');
        const settings = DataManager.getTournamentSchedulingSettings(tournamentId);
        const categories = DataManager.getCategoriesByTournament(tournamentId);
        const catMap = new Map(categories.map(cat => [cat.id, cat]));
        const restByCategory = new Map(categories.map(cat => [cat.id, Math.max(0, Number(cat.minimumRestBlocks || 0))]));
        const blocksByDate = new Map(days.map(day => [day.fecha, this.generateTimeBlocks(tournamentId, day)]));
        const all = this.getTournamentMatches(tournamentId).filter(logisticsIsOfficial);
        const activeCourtIds = new Set(courts.map(c => c.id));
        const activeCourtNames = new Set(courts.map(c => c.name));
        const isOnActiveCourt = match => activeCourtIds.has(match.courtId) || activeCourtNames.has(match.cancha);
        const occupied = all.filter(match => match.fecha && match.hora && match.cancha && (match.estado === 'finalizado' || isOnActiveCourt(match)));
        const pending = all.filter(match => match.estado !== 'finalizado' && (!match.fecha || !match.hora || !match.cancha || !isOnActiveCourt(match)));

        const zoneCourts = this.getZoneCourtAssignments(tournamentId, all, courts);

        const solved = IntelligentFixtureEngine.solveSchedule({
            pendingMatches: pending,
            fixedMatches: occupied,
            courts,
            blocksByDate,
            allowedDatesForMatch: match => logisticsAllowedDates(tournamentId, match),
            getCategoryMeta: catId => catMap.get(catId),
            settings,
            restByCategory,
            preferredCourtForMatch: match => zoneCourts.get(match.id)?.id || null
        });

        const failures = solved.unplaced.map(match => ({
            matchId: match.id,
            label: this.getMatchLabel(tournamentId, match),
            reasons: this.explainFailure(tournamentId, match, logisticsAllowedDates(tournamentId, match), days, courts, solved.placed, settings)
        }));

        if (solved.updates.length) DataManager.updateMatches(solved.updates);
        return { scheduled: solved.updates.length, failures };
    },

    // Reasigna únicamente la propiedad cancha (moviendo también partidos pendientes fuera de canchas inactivas).
    // Fecha, hora, equipos, fases, resultados y partidos finalizados permanecen intactos.
    reorganizeCourts(tournamentId) {
        const allCourts = DataManager.getTournamentCourts(tournamentId);
        const courts = DataManager.getActiveTournamentCourts(tournamentId);
        if (!allCourts.length || !courts.length) throw new Error('Configurá al menos una cancha activa para el torneo.');
        const settings = DataManager.getTournamentSchedulingSettings(tournamentId);
        const fixture = this.getGeneralFixture(tournamentId).filter(match => match.fecha && match.hora);
        const movable = fixture.filter(match => match.estado !== 'finalizado');
        const fixed = fixture.filter(match => match.estado === 'finalizado');
        const resolveCourtId = match => allCourts.find(item => item.id === match.courtId || item.name === match.cancha)?.id || null;
        const fixedLoads = new Map(courts.map(court => [court.id, 0]));
        const loads = new Map(courts.map(court => [court.id, 0]));
        const occupiedIntervals = [];
        fixed.forEach(match => {
            const courtId = resolveCourtId(match);
            if (!courtId) return;
            if (loads.has(courtId)) {
                loads.set(courtId, loads.get(courtId) + 1);
                fixedLoads.set(courtId, fixedLoads.get(courtId) + 1);
            }
            const start = logisticsMinutesFromTime(match.hora);
            occupiedIntervals.push({ fecha: match.fecha, start, end: start + settings.blockDuration, courtId });
        });
        const quotas = CourtDistributionEngine.calculateTargetCourtQuotas(fixture.length, courts, fixedLoads);
        const targetQuotaMap = new Map(quotas.map(q => [q.courtId, q.target]));
        const zoneCourts = this.getZoneCourtAssignments(tournamentId, fixture, courts);
        const preferredIdOf = match => zoneCourts.get(match.id)?.id || null;

        const workingMovable = movable.map(match => ({ ...match }));
        workingMovable.sort(fixtureCompare).forEach(match => {
            const start = logisticsMinutesFromTime(match.hora);
            const end = start + settings.blockDuration;
            const busyCourts = new Set(occupiedIntervals
                .filter(item => item.fecha === match.fecha && start < item.end && item.start < end)
                .map(item => item.courtId));
            const availableCourts = courts.filter(item => !busyCourts.has(item.id));
            const court = CourtDistributionEngine.rankCourtsForAssignment(
                availableCourts,
                loads,
                targetQuotaMap,
                preferredIdOf(match)
            )[0];
            if (!court) return;
            occupiedIntervals.push({ fecha: match.fecha, start, end, courtId: court.id });
            loads.set(court.id, loads.get(court.id) + 1);
            match.courtId = court.id;
            match.cancha = court.name;
        });

        const combined = [...fixed.map(m => ({ ...m })), ...workingMovable];
        CourtDistributionEngine.rebalanceCourtAssignments({
            matches: combined,
            movableIds: new Set(workingMovable.map(m => m.id)),
            courts,
            targetQuotaMap,
            preferredCourtForMatch: preferredIdOf,
            blockDuration: settings.blockDuration
        });

        const originalById = new Map(movable.map(m => [m.id, m]));
        const updates = workingMovable.filter(match => {
            const prev = originalById.get(match.id);
            return !prev || prev.courtId !== match.courtId || prev.cancha !== match.cancha;
        });
        if (updates.length) DataManager.updateMatches(updates);
        const validation = this.validateSchedule(tournamentId);
        return { updated: updates.length, validation, score: scheduleScore(this.getGeneralFixture(tournamentId), courts) };
    },

    // Regenera horas y canchas desde la fuente de partidos, sin reconstruir
    // enfrentamientos ni tocar resultados. Los partidos finalizados conservan
    // su asignación; los demás vuelven a ocupar los slots válidos.
    reorganizeFixture(tournamentId) {
        const before = this.getTournamentMatches(tournamentId);
        const reset = before.filter(match => logisticsIsOfficial(match) && match.estado !== 'finalizado')
            .map(match => ({ ...match, fecha: null, hora: null, courtId: null, cancha: null }));
        if (reset.length) DataManager.updateMatches(reset);
        try {
            const scheduled = this.generateSchedule(tournamentId);
            return { ...scheduled, score: scheduleScore(this.getGeneralFixture(tournamentId), DataManager.getTournamentCourts(tournamentId)) };
        } catch (error) {
            if (reset.length) DataManager.restoreMatches(before);
            throw error;
        }
    },

    scoreSchedule(tournamentId) {
        const courts = DataManager.getTournamentCourts(tournamentId);
        return scheduleScore(this.getGeneralFixture(tournamentId), courts);
    },

    validateSchedule(tournamentId) {
        const courts = DataManager.getTournamentCourts(tournamentId);
        const courtIds = new Set(courts.map(court => court.id));
        const courtNames = new Map(courts.map(court => [court.name, court.id]));
        const days = DataManager.getDaySchedules(tournamentId);
        const slots = new Set(this.generateTimeSlots(tournamentId).map(slot => `${slot.fecha}|${slot.hora}`));
        const matches = this.getTournamentMatches(tournamentId).filter(logisticsIsOfficial);
        const issues = [];
        const scheduled = [];
        const seenMatchIds = new Set();
        const seenPairings = new Map();
        matches.forEach(match => {
            const label = this.getMatchLabel(tournamentId, match);
            if (seenMatchIds.has(match.id)) {
                issues.push(logisticsIssue(match, 'duplicate', `${label}: partido duplicado con el mismo identificador (${match.id}).`));
                return;
            }
            seenMatchIds.add(match.id);
            if (match.equipoLocalId && match.equipoVisitanteId && !match.revancha) {
                const phaseKey = match.phase || 'ZONAS';
                const scopeKey = ['ZONAS', 'LIGA', 'ZONA_FINAL'].includes(phaseKey)
                    ? (match.subZoneId || match.zonaId || '')
                    : String(match.placementRank || match.llaveIndex || '');
                const pairKey = [match.categoriaId, phaseKey, scopeKey, ...[String(match.equipoLocalId), String(match.equipoVisitanteId)].sort()].join(':');
                const previousMatch = seenPairings.get(pairKey);
                if (previousMatch && !previousMatch.revancha) {
                    issues.push({ type: 'duplicate', matchId: match.id, otherId: previousMatch.id, message: `${label}: enfrentamiento duplicado en la misma etapa.` });
                } else {
                    seenPairings.set(pairKey, match);
                }
            }
            if (!DataManager.getCategory(match.categoriaId) || DataManager.getCategory(match.categoriaId)?.torneoId !== tournamentId || match.torneoId !== tournamentId) {
                issues.push(logisticsIssue(match, 'category', `${label}: la categoría no pertenece al torneo.`));
            }
            if (!match.phase) issues.push(logisticsIssue(match, 'phase', `${label}: falta la fase deportiva.`));
            if (!match.fecha) { issues.push(logisticsIssue(match, 'no-date', `${label}: falta indicar el día del partido.`)); return; }
            if (!match.hora) { issues.push(logisticsIssue(match, 'no-time', `${label}: falta indicar el horario.`)); return; }
            if (!match.courtId && !match.cancha) { issues.push(logisticsIssue(match, 'no-court', `${label}: falta asignar una cancha.`)); return; }
            const courtId = courtIds.has(match.courtId) ? match.courtId : courtNames.get(match.cancha);
            if (!courtId) { issues.push(logisticsIssue(match, 'invalid-court', `${label}: la cancha no existe en la configuración logística global.`)); return; }
            const courtObj = courts.find(c => c.id === courtId);
            if (courtObj && courtObj.active === false && match.estado !== 'finalizado') {
                issues.push(logisticsIssue(match, 'invalid-court', `${label}: ${courtObj.name} está marcada como fuera de servicio. Reorganizá las canchas.`));
            }
            if (!slots.has(`${match.fecha}|${match.hora}`)) issues.push(logisticsIssue(match, 'invalid-time', `${label}: ${match.fecha} ${match.hora} no es un slot válido del calendario.`));
            if (!logisticsAllowedDates(tournamentId, match).includes(match.fecha)) issues.push(logisticsIssue(match, 'planning', `${label}: la fase no está habilitada para esa fecha.`));
            const local = match.equipoLocalId && DataManager.getTeamsByTournamentAndCategory(tournamentId, match.categoriaId).find(team => team.id === match.equipoLocalId);
            const visitante = match.equipoVisitanteId && DataManager.getTeamsByTournamentAndCategory(tournamentId, match.categoriaId).find(team => team.id === match.equipoVisitanteId);
            if (match.phase === 'ZONAS' && (!local || !visitante || !match.zonaId || local.zonaId !== match.zonaId || visitante.zonaId !== match.zonaId)
                && !isAllowedSpecialCross({ match, category: DataManager.getCategory(match.categoriaId), teams: DataManager.getTeamsByTournamentAndCategory(tournamentId, match.categoriaId), zones: DataManager.getZonesByTournamentAndCategory(tournamentId, match.categoriaId) })) issues.push(logisticsIssue(match, 'sports-integrity', `${label}: los equipos no pertenecen a la misma zona.`));
            scheduled.push({ ...match, courtId });
        });
        scheduled.forEach((match, index) => scheduled.slice(index + 1).forEach(other => {
            if (match.fecha !== other.fecha) return;
            const distance = Math.abs(logisticsMinutesFromTime(match.hora) - logisticsMinutesFromTime(other.hora));
            if (distance < DataManager.getTournamentSchedulingSettings(tournamentId).blockDuration && match.courtId === other.courtId) {
                issues.push({ type: 'court', matchId: match.id, otherId: other.id, message: `${match.cancha || match.courtId} ya está ocupada a las ${match.hora}: ${this.getMatchLabel(tournamentId, match)} y ${this.getMatchLabel(tournamentId, other)}.` });
            }
            if (distance < DataManager.getTournamentSchedulingSettings(tournamentId).blockDuration && logisticsTeamsOverlap(match, other)) {
                issues.push({ type: 'team', matchId: match.id, otherId: other.id, message: `Un equipo tiene partidos superpuestos: ${this.getMatchLabel(tournamentId, match)} / ${this.getMatchLabel(tournamentId, other)}.` });
            } else if (logisticsTeamsOverlap(match, other)) {
                const rest = Math.max(DataManager.getCategoryRestBlocks(match.categoriaId), DataManager.getCategoryRestBlocks(other.categoriaId));
                const settings = DataManager.getTournamentSchedulingSettings(tournamentId);
                const slotInterval = settings.slotInterval || settings.blockDuration;
                if (rest > 0 && distance < slotInterval * (rest + 1)) {
                    issues.push({ type: 'rest', matchId: match.id, otherId: other.id, message: `Descanso insuficiente: ${this.getMatchLabel(tournamentId, match)} necesita ${rest} bloque${rest === 1 ? '' : 's'} libre${rest === 1 ? '' : 's'}.` });
                }
                // Ningún equipo disputa dos bloques consecutivos en el fixture general,
                // independientemente del descanso configurado por categoría.
                if (distance === slotInterval) {
                    issues.push({ type: 'consecutive', matchId: match.id, otherId: other.id, message: `Bloques consecutivos del mismo equipo: ${this.getMatchLabel(tournamentId, match)} y ${this.getMatchLabel(tournamentId, other)}.` });
                }
            }
        }));
        const activeCourts = DataManager.getActiveTournamentCourts(tournamentId);
        const loads = new Map(courts.map(court => [court.id, 0]));
        scheduled.forEach(match => loads.set(match.courtId, (loads.get(match.courtId) || 0) + 1));
        const activeValues = activeCourts.map(c => loads.get(c.id) || 0);
        const distribution = {
            byCourt: Object.fromEntries(courts.map(court => [court.id, loads.get(court.id)])),
            difference: activeValues.length ? Math.max(...activeValues) - Math.min(...activeValues) : 0
        };
        const totalCapacity = days.reduce((sum, day) => sum + this.generateTimeBlocks(tournamentId, day).length, 0) * activeCourts.length;
        const fixedLoads = activeCourts.map(court => scheduled.filter(match => match.estado === 'finalizado' && match.courtId === court.id).length);
        const movableCount = scheduled.filter(match => match.estado !== 'finalizado').length;
        const simulated = [...fixedLoads];
        for (let step = 0; step < movableCount && simulated.length; step += 1) {
            const minIndex = simulated.indexOf(Math.min(...simulated));
            simulated[minIndex] += 1;
        }
        const allowedDiff = simulated.length ? Math.max(1, Math.max(...simulated) - Math.min(...simulated)) : 1;
        if (scheduled.length === matches.length && totalCapacity >= matches.length) {
            if (simulated.length && Math.min(...simulated) > 0) {
                const unusedCourts = activeCourts.filter(court => (loads.get(court.id) || 0) === 0);
                if (unusedCourts.length) {
                    issues.push({
                        type: 'unused-court',
                        message: `Existen canchas disponibles sin utilizar (${unusedCourts.map(c => c.name).join(', ')}): ${JSON.stringify(distribution.byCourt)}.`
                    });
                }
            }
            if (distribution.difference > allowedDiff) {
                issues.push({ type: 'distribution', message: `La distribución de partidos entre canchas no es equilibrada: ${JSON.stringify(distribution.byCourt)}.` });
            }
        }
        return { valid: issues.length === 0 && scheduled.length === matches.length, issues, distribution, matches: scheduled };
    },

    // Punto único de entrada para generar y validar la agenda completa.
    generateSchedule(tournamentId) {
        const before = this.getTournamentMatches(tournamentId);
        const result = this.programTournament(tournamentId);
        if (result.failures.length) {
            if (result.scheduled) DataManager.restoreMatches(before);
            const detail = result.failures.map(item => `${item.label}: ${item.reasons.join(' / ')}`).join('\n');
            throw new Error(`No se pudo completar la programación automática.\n${detail}`);
        }
        const validation = this.validateSchedule(tournamentId);
        if (!validation.valid) {
            if (result.scheduled) DataManager.restoreMatches(before);
            throw new Error(`El fixture quedó incompleto o tiene conflictos:\n${validation.issues.map(issue => issue.message).join('\n')}`);
        }
        return { ...result, validation };
    },

    getConflicts(tournamentId) {
        return this.validateSchedule(tournamentId).issues;
    },

    getCourtDistributionSummary(tournamentId) {
        const courts = DataManager.getTournamentCourts(tournamentId);
        const matches = this.getTournamentMatches(tournamentId).filter(logisticsIsOfficial);
        return CourtDistributionEngine.summarizeCourtDistribution(matches, courts);
    },

    getAssistantDiagnosis(tournamentId, failures = []) {
        const validation = this.validateSchedule(tournamentId);
        const days = DataManager.getDaySchedules(tournamentId);
        const activeCourts = DataManager.getActiveTournamentCourts(tournamentId);
        const matches = this.getTournamentMatches(tournamentId).filter(logisticsIsOfficial);
        return ConflictAssistantEngine.buildConflictDiagnosis({
            failures,
            issues: validation.issues,
            totalMatches: matches.length,
            activeCourts,
            days,
            blocksPerDay: days.map(d => this.generateTimeBlocks(tournamentId, d).length)
        });
    }
};
