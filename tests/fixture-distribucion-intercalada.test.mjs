import test from 'node:test';
import assert from 'node:assert/strict';

const memory = new Map();
globalThis.localStorage = {
    getItem: key => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: key => memory.delete(key)
};

const { DataManager } = await import('../js/data/dataManager.js');
const { LogisticsService, fixtureCompare } = await import('../js/services/logistics.js');

const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const block = 30;

const buildTournament = () => {
    const tournament = DataManager.createTournament('Torneo de distribución de fixture', 1);
    DataManager.setTournamentCalendar(tournament.id, '2026-10-09', '2026-10-09', '08:00', '12:00', []);
    DataManager.setTournamentCourts(tournament.id, [
        { id: 'court_1', name: 'Cancha 1' },
        { id: 'court_2', name: 'Cancha 2' }
    ]);
    DataManager.setTournamentSchedulingSettings(tournament.id, block, 0, block);
    return tournament;
};

const addCategoryWithZone = (tournamentId, nombre, zoneName = 'Zona A') => {
    const category = DataManager.createCategory(nombre, tournamentId);
    DataManager.setCategoryPlanning(tournamentId, category.id, [
        { date: '2026-10-09', stages: ['ZONAS'] }
    ]);
    const zone = DataManager.createZone(zoneName, category.id, tournamentId);
    return { category, zone };
};

const addTeam = (tournamentId, categoryId, zoneId, nombre) => {
    const team = DataManager.createTeam(nombre, categoryId, tournamentId);
    DataManager.assignTeamToZone(team.id, zoneId);
    return team;
};

const zoneMatch = (tournamentId, category, zone, local, visitante, orden) => ({
    torneoId: tournamentId,
    categoriaId: category.id,
    zonaId: zone.id,
    phase: 'ZONAS',
    equipoLocalId: local.id,
    equipoVisitanteId: visitante.id,
    fecha: null,
    hora: null,
    cancha: null,
    orden,
    estado: 'pendiente',
    confirmado: true
});

test('fixture general: 4 categorías intercaladas, dos canchas y Águilas Doradas sin partidos consecutivos', () => {
    memory.clear();
    const tournament = buildTournament();
    const [cat40, cat50, cat60, cat68] = [['+40 Mixto', 'Zona A'], ['+50 Masculino', 'Zona B'], ['+60 Mixto', 'Zona A'], ['+68 Femenino', 'Zona B']]
        .map(([nombre, zoneName]) => addCategoryWithZone(tournament.id, nombre, zoneName));

    const aguilas = addTeam(tournament.id, cat40.category.id, cat40.zone.id, 'Águilas Doradas');
    const b = addTeam(tournament.id, cat40.category.id, cat40.zone.id, 'Equipo B');
    const c = addTeam(tournament.id, cat40.category.id, cat40.zone.id, 'Equipo C');
    const d = addTeam(tournament.id, cat40.category.id, cat40.zone.id, 'Equipo D');
    const e = addTeam(tournament.id, cat40.category.id, cat40.zone.id, 'Equipo E');

    const t50a = addTeam(tournament.id, cat50.category.id, cat50.zone.id, '50 A');
    const t50b = addTeam(tournament.id, cat50.category.id, cat50.zone.id, '50 B');
    const t50c = addTeam(tournament.id, cat50.category.id, cat50.zone.id, '50 C');
    const t50d = addTeam(tournament.id, cat50.category.id, cat50.zone.id, '50 D');

    const t60a = addTeam(tournament.id, cat60.category.id, cat60.zone.id, '60 A');
    const t60b = addTeam(tournament.id, cat60.category.id, cat60.zone.id, '60 B');
    const t60c = addTeam(tournament.id, cat60.category.id, cat60.zone.id, '60 C');
    const t60d = addTeam(tournament.id, cat60.category.id, cat60.zone.id, '60 D');

    const t68a = addTeam(tournament.id, cat68.category.id, cat68.zone.id, '68 A');
    const t68b = addTeam(tournament.id, cat68.category.id, cat68.zone.id, '68 B');
    const t68c = addTeam(tournament.id, cat68.category.id, cat68.zone.id, '68 C');
    const t68d = addTeam(tournament.id, cat68.category.id, cat68.zone.id, '68 D');

    const created = DataManager.addMatches([
        // Águilas Doradas juega dos encuentros: nunca debe quedar en bloques consecutivos.
        zoneMatch(tournament.id, cat40.category, cat40.zone, aguilas, b, 1),
        zoneMatch(tournament.id, cat40.category, cat40.zone, d, e, 2),
        zoneMatch(tournament.id, cat40.category, cat40.zone, aguilas, c, 3),
        zoneMatch(tournament.id, cat50.category, cat50.zone, t50a, t50b, 4),
        zoneMatch(tournament.id, cat50.category, cat50.zone, t50c, t50d, 5),
        zoneMatch(tournament.id, cat60.category, cat60.zone, t60a, t60b, 6),
        zoneMatch(tournament.id, cat60.category, cat60.zone, t60c, t60d, 7),
        zoneMatch(tournament.id, cat68.category, cat68.zone, t68a, t68b, 8),
        zoneMatch(tournament.id, cat68.category, cat68.zone, t68c, t68d, 9)
    ]);
    assert.equal(created.length, 9, 'No se deben crear ni duplicar partidos.');

    const result = LogisticsService.programTournament(tournament.id);
    assert.equal(result.failures.length, 0, JSON.stringify(result.failures));
    assert.equal(result.scheduled, 9, 'Todos los partidos originales deben programarse.');

    const scheduled = LogisticsService.getTournamentMatches(tournament.id).sort(fixtureCompare);
    assert.equal(scheduled.length, 9);
    assert(scheduled.every(match => match.fecha && match.hora && match.courtId && match.cancha));
    assert(scheduled.every(match => match.fecha === '2026-10-09'));
    const slots = new Set(LogisticsService.generateTimeSlots(tournament.id).map(slot => `${slot.fecha}|${slot.hora}`));
    assert(scheduled.every(match => slots.has(`${match.fecha}|${match.hora}`)), 'Horarios dentro de los bloques configurados.');

    // Ningún equipo en dos partidos simultáneos.
    scheduled.forEach((match, index) => {
        scheduled.slice(index + 1).forEach(other => {
            if (match.fecha !== other.fecha || match.hora !== other.hora) return;
            assert.notEqual(match.courtId, other.courtId, 'Misma cancha y horario.');
            const leftTeams = [match.equipoLocalId, match.equipoVisitanteId].filter(Boolean);
            const rightTeams = [other.equipoLocalId, other.equipoVisitanteId].filter(Boolean);
            assert(!leftTeams.some(id => rightTeams.includes(id)), 'Equipo en dos partidos simultáneos.');
        });
    });

    // Águilas Doradas nunca en bloques consecutivos (debe mediar al menos un bloque).
    const aguilasMatches = scheduled.filter(match => match.equipoLocalId === aguilas.id || match.equipoVisitanteId === aguilas.id);
    assert.equal(aguilasMatches.length, 2, 'Águilas Doradas debe conservar sus dos partidos originales.');
    aguilasMatches.forEach((match, index) => {
        aguilasMatches.slice(index + 1).forEach(other => {
            if (match.fecha !== other.fecha) return;
            const distance = Math.abs(minutes(match.hora) - minutes(other.hora));
            assert(distance > block, `Águilas Doradas no puede jugar bloques consecutivos: ${match.hora} y ${other.hora}.`);
        });
    });

    // Las categorías deben intercalarse: ninguna categoría en bloques consecutivos del fixture.
    const categories = scheduled.map(match => match.categoriaId);
    for (let i = 1; i < categories.length; i += 1) {
        assert.notEqual(categories[i - 1], categories[i], `Bloque de categoría consecutivo en la posición ${i}.`);
    }

    // Todos los partidos originales incluidos, sin duplicados.
    const ids = scheduled.map(match => match.id);
    assert.equal(new Set(ids).size, ids.length, 'Sin partidos duplicados.');
    assert.equal(LogisticsService.getConflicts(tournament.id).length, 0, 'Sin conflictos de programación.');
});

test('el sistema informa el conflicto cuando no existe distribución válida', () => {
    memory.clear();
    const tournament = buildTournament();
    DataManager.setTournamentCalendar(tournament.id, '2026-10-09', '2026-10-09', '08:00', '08:30', [
        { fecha: '2026-10-09', inicio: '08:00', fin: '08:30' }
    ]);
    DataManager.setTournamentCourts(tournament.id, [{ id: 'court_1', name: 'Cancha 1' }]);
    const { category, zone } = addCategoryWithZone(tournament.id, '+40 Mixto');
    const a = addTeam(tournament.id, category.id, zone.id, 'Equipo A');
    const b = addTeam(tournament.id, category.id, zone.id, 'Equipo B');
    const c = addTeam(tournament.id, category.id, zone.id, 'Equipo C');

    DataManager.addMatches([
        zoneMatch(tournament.id, category, zone, a, b, 1),
        zoneMatch(tournament.id, category, zone, a, c, 2)
    ]);

    const result = LogisticsService.programTournament(tournament.id);
    assert.equal(result.scheduled, 1, 'Sólo cabe un partido en el único bloque.');
    assert.equal(result.failures.length, 1, 'Debe informar el partido que no pudo ubicarse.');
    assert(result.failures[0].reasons.length > 0, 'Debe informar el motivo del conflicto.');
    assert.throws(() => LogisticsService.generateSchedule(tournament.id), /No se pudo completar|El fixture quedó incompleto/, 'No se debe presentar una programación inválida como correcta.');
});

test('validación detecta dos partidos consecutivos del mismo equipo aunque el descanso sea cero', () => {
    memory.clear();
    const tournament = buildTournament();
    const { category, zone } = addCategoryWithZone(tournament.id, '+40 Mixto');
    const a = addTeam(tournament.id, category.id, zone.id, 'Equipo A');
    const b = addTeam(tournament.id, category.id, zone.id, 'Equipo B');
    const c = addTeam(tournament.id, category.id, zone.id, 'Equipo C');
    const d = addTeam(tournament.id, category.id, zone.id, 'Equipo D');

    const [first, second] = DataManager.addMatches([
        { ...zoneMatch(tournament.id, category, zone, a, b, 1), fecha: '2026-10-09', hora: '08:00', courtId: 'court_1', cancha: 'Cancha 1' },
        { ...zoneMatch(tournament.id, category, zone, a, c, 2), fecha: '2026-10-09', hora: '08:30', courtId: 'court_2', cancha: 'Cancha 2' }
    ]);
    const issues = LogisticsService.getConflicts(tournament.id);
    assert(issues.some(issue => issue.type === 'consecutive' && issue.matchId === first.id),
        `Se esperaba conflicto de bloques consecutivos, obtenido: ${JSON.stringify(issues)}`);
});

test('un bloque intermedio entre partidos del mismo equipo es válido', () => {
    memory.clear();
    const tournament = buildTournament();
    const { category, zone } = addCategoryWithZone(tournament.id, '+40 Mixto');
    const a = addTeam(tournament.id, category.id, zone.id, 'Equipo A');
    const b = addTeam(tournament.id, category.id, zone.id, 'Equipo B');
    const c = addTeam(tournament.id, category.id, zone.id, 'Equipo C');
    const d = addTeam(tournament.id, category.id, zone.id, 'Equipo D');

    const created = DataManager.addMatches([
        { ...zoneMatch(tournament.id, category, zone, a, b, 1), fecha: '2026-10-09', hora: '08:00', courtId: 'court_1', cancha: 'Cancha 1' },
        { ...zoneMatch(tournament.id, category, zone, c, d, 2), fecha: '2026-10-09', hora: '08:00', courtId: 'court_2', cancha: 'Cancha 2' },
        { ...zoneMatch(tournament.id, category, zone, a, c, 3), fecha: '2026-10-09', hora: '09:00', courtId: 'court_1', cancha: 'Cancha 1' }
    ]);
    assert.equal(LogisticsService.getConflicts(tournament.id).length, 0, 'Un bloque de descanso entre partidos del mismo equipo es válido.');
    const result = LogisticsService.reorganizeFixture(tournament.id);
    assert.equal(result.failures.length, 0, JSON.stringify(result.failures));
});
