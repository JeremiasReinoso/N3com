import test from 'node:test';
import assert from 'node:assert/strict';

const memory = new Map();
globalThis.localStorage = {
    getItem: key => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: key => memory.delete(key)
};

const { DataManager } = await import('../js/data/dataManager.js');
const { CompetitionEngine } = await import('../js/engine/competitionEngine.js');
const { LogisticsService, fixtureCompare } = await import('../js/services/logistics.js');
const { SchedulerService } = await import('../js/services/scheduler.js');

const minutesOf = hora => {
    const [h, m] = String(hora).split(':').map(Number);
    return h * 60 + m;
};

const setupCourts = (tournamentId, count) => {
    const courts = Array.from({ length: count }, (_, idx) => ({
        id: `court_${idx + 1}`,
        name: `Cancha ${idx + 1}`,
        active: true
    }));
    DataManager.setTournamentCourts(tournamentId, courts);
    return courts;
};

const addRoundRobinZone = (tournamentId, categoryId, zoneName, teamCount, startOrder = 1) => {
    const zone = DataManager.createZone(zoneName, categoryId, tournamentId);
    const teams = Array.from({ length: teamCount }, (_, idx) => {
        const team = DataManager.createTeam(`${categoryId.slice(-4)}_${zoneName}_${idx + 1}`, categoryId, tournamentId);
        DataManager.assignTeamToZone(team.id, zone.id);
        return team;
    });
    const rawMatches = [];
    let order = startOrder;
    for (let i = 0; i < teams.length; i += 1) {
        for (let j = i + 1; j < teams.length; j += 1) {
            rawMatches.push({
                torneoId: tournamentId,
                categoriaId: categoryId,
                zonaId: zone.id,
                phase: 'ZONAS',
                tipo: 'fase_zonas',
                equipoLocalId: teams[i].id,
                equipoVisitanteId: teams[j].id,
                orden: order,
                estado: 'pendiente',
                confirmado: true
            });
            order += 1;
        }
    }
    const created = DataManager.addMatches(rawMatches);
    return { zone, teams, matches: created, nextOrder: order };
};

const assertValidAndBalancedFixture = (tournamentId, expectedMatchCount, expectedCourtCount) => {
    const validation = LogisticsService.validateSchedule(tournamentId);
    assert.equal(validation.valid, true, `Fixture inválido: ${JSON.stringify(validation.issues)}`);
    assert.equal(validation.issues.length, 0);

    const scheduled = LogisticsService.getGeneralFixture(tournamentId);
    assert.equal(scheduled.length, expectedMatchCount, 'No se deben eliminar ni duplicar partidos.');
    assert.equal(new Set(scheduled.map(m => m.id)).size, expectedMatchCount, 'IDs de partidos únicos.');
    assert(scheduled.every(m => m.fecha && m.hora && m.courtId && m.cancha), 'Todos los partidos deben tener fecha, hora y cancha.');

    const counts = Object.values(validation.distribution.byCourt);
    assert.equal(counts.length, expectedCourtCount);
    if (expectedMatchCount >= expectedCourtCount) {
        assert(counts.every(c => c > 0), `Ninguna cancha disponible debe quedar sin usar: ${JSON.stringify(validation.distribution.byCourt)}`);
    }
    const maxLoad = Math.max(...counts);
    const minLoad = Math.min(...counts);
    assert(maxLoad - minLoad <= 1, `Diferencia máxima entre canchas debe ser <= 1, obtenido ${maxLoad - minLoad}: ${JSON.stringify(validation.distribution.byCourt)}`);

    const settings = DataManager.getTournamentSchedulingSettings(tournamentId);
    const slotInterval = settings.slotInterval || settings.blockDuration;

    // Verificar ausencia total de superposiciones de cancha/equipo y respeto de descansos / no consecutivos
    for (let i = 0; i < scheduled.length; i += 1) {
        for (let j = i + 1; j < scheduled.length; j += 1) {
            const left = scheduled[i];
            const right = scheduled[j];
            if (left.fecha !== right.fecha) continue;
            const dist = Math.abs(minutesOf(left.hora) - minutesOf(right.hora));
            if (dist < settings.blockDuration) {
                assert.notEqual(left.courtId, right.courtId, `Superposición en ${left.cancha} a las ${left.hora}`);
            }
            const shareTeam = [left.equipoLocalId, left.equipoVisitanteId].some(id => (
                id && [right.equipoLocalId, right.equipoVisitanteId].includes(id)
            ));
            if (shareTeam) {
                assert(dist >= settings.blockDuration, `Equipo con dos partidos simultáneos a las ${left.hora}`);
                assert.notEqual(dist, slotInterval, `Equipo con dos bloques consecutivos (${left.hora} y ${right.hora})`);
                const reqRest = Math.max(
                    DataManager.getCategoryRestBlocks(left.categoriaId),
                    DataManager.getCategoryRestBlocks(right.categoriaId)
                );
                if (reqRest > 0) {
                    assert(dist >= slotInterval * (reqRest + 1), `Descanso insuficiente (${dist} min) para equipo entre ${left.hora} y ${right.hora}`);
                }
            }
        }
    }

    return { validation, scheduled, counts };
};

test('Ejemplo oficial: 37 partidos en 5 canchas se distribuyen exactamente 8, 8, 7, 7 y 7', () => {
    memory.clear();
    const tournament = DataManager.createTournament('Torneo 37 en 5', 1);
    DataManager.setTournamentCalendar(tournament.id, '2026-10-09', '2026-10-10', '08:00', '20:00', []);
    setupCourts(tournament.id, 5);
    DataManager.setTournamentSchedulingSettings(tournament.id, 30, 0, 30);

    const cat = DataManager.createCategory('+50 Mixto', tournament.id);
    // 5 zonas de 4 equipos (5 * 6 = 30 partidos) + 1 zona extra / partidos adicionales = 37 partidos reales sin repetir cruces
    // Zonas A, B, C con 5 equipos (3 * 10 = 30), Zona D con 4 equipos (6) y 1 interzonal C-D = 37 partidos!
    const zA = addRoundRobinZone(tournament.id, cat.id, 'Zona A', 5, 1);
    const zB = addRoundRobinZone(tournament.id, cat.id, 'Zona B', 5, zA.nextOrder);
    const zC = addRoundRobinZone(tournament.id, cat.id, 'Zona C', 5, zB.nextOrder);
    const zD = addRoundRobinZone(tournament.id, cat.id, 'Zona D', 4, zC.nextOrder);
    DataManager.addMatches([{
        torneoId: tournament.id,
        categoriaId: cat.id,
        zonaId: zC.zone.id,
        phase: 'ZONAS',
        tipo: 'cruce_especial',
        interzonal: true,
        equipoLocalId: zC.teams[0].id,
        equipoVisitanteId: zD.teams[0].id,
        orden: zD.nextOrder,
        estado: 'pendiente',
        confirmado: true
    }]);

    LogisticsService.generateSchedule(tournament.id);
    const { counts } = assertValidAndBalancedFixture(tournament.id, 37, 5);
    assert.deepEqual([...counts].sort((a, b) => b - a), [8, 8, 7, 7, 7]);
});

test('Caso A: 3 zonas y 3 canchas — equilibrio exacto, referencia por zona y respeto de descansos', () => {
    memory.clear();
    const tournament = DataManager.createTournament('Caso A - 3 Zonas 3 Canchas', 1);
    DataManager.setTournamentCalendar(tournament.id, '2026-10-09', '2026-10-09', '08:00', '20:00', []);
    setupCourts(tournament.id, 3);
    DataManager.setTournamentSchedulingSettings(tournament.id, 30, 5, 35);

    const cat = DataManager.createCategory('+50 Mixto', tournament.id);
    const zA = addRoundRobinZone(tournament.id, cat.id, 'Zona A', 4, 1);
    const zB = addRoundRobinZone(tournament.id, cat.id, 'Zona B', 4, zA.nextOrder);
    const zC = addRoundRobinZone(tournament.id, cat.id, 'Zona C', 4, zB.nextOrder);

    LogisticsService.generateSchedule(tournament.id);
    const { counts, scheduled } = assertValidAndBalancedFixture(tournament.id, 18, 3);
    assert.deepEqual(counts, [6, 6, 6]);

    // Con 3 zonas iguales y 3 canchas, cada zona conserva naturalmente su cancha de referencia
    assert(scheduled.filter(m => m.zonaId === zA.zone.id).every(m => m.cancha === 'Cancha 1'));
    assert(scheduled.filter(m => m.zonaId === zB.zone.id).every(m => m.cancha === 'Cancha 2'));
    assert(scheduled.filter(m => m.zonaId === zC.zone.id).every(m => m.cancha === 'Cancha 3'));
});

test('Caso B: 3 zonas y 5 canchas — las 5 canchas trabajan equitativamente (ninguna queda ociosa)', () => {
    memory.clear();
    const tournament = DataManager.createTournament('Caso B - 3 Zonas 5 Canchas', 1);
    DataManager.setTournamentCalendar(tournament.id, '2026-10-09', '2026-10-09', '08:00', '20:00', []);
    setupCourts(tournament.id, 5);
    DataManager.setTournamentSchedulingSettings(tournament.id, 30, 0, 30);

    const cat = DataManager.createCategory('+40 Mixto', tournament.id);
    // 3 zonas de 5 equipos = 30 partidos -> 6 partidos exactos en cada una de las 5 canchas
    const zA = addRoundRobinZone(tournament.id, cat.id, 'Zona A', 5, 1);
    const zB = addRoundRobinZone(tournament.id, cat.id, 'Zona B', 5, zA.nextOrder);
    addRoundRobinZone(tournament.id, cat.id, 'Zona C', 5, zB.nextOrder);

    LogisticsService.generateSchedule(tournament.id);
    const { counts } = assertValidAndBalancedFixture(tournament.id, 30, 5);
    assert.deepEqual(counts, [6, 6, 6, 6, 6]);
});

test('Caso C: 5 zonas y 3 canchas — las zonas adicionales se reparten equitativamente entre las 3 canchas', () => {
    memory.clear();
    const tournament = DataManager.createTournament('Caso C - 5 Zonas 3 Canchas', 1);
    DataManager.setTournamentCalendar(tournament.id, '2026-10-09', '2026-10-10', '08:00', '20:00', []);
    setupCourts(tournament.id, 3);
    DataManager.setTournamentSchedulingSettings(tournament.id, 30, 0, 30);

    const cat = DataManager.createCategory('+60 Mixto', tournament.id);
    // 5 zonas de 4 equipos = 30 partidos -> 10 partidos en cada una de las 3 canchas
    let order = 1;
    for (const name of ['Zona A', 'Zona B', 'Zona C', 'Zona D', 'Zona E']) {
        const res = addRoundRobinZone(tournament.id, cat.id, name, 4, order);
        order = res.nextOrder;
    }

    LogisticsService.generateSchedule(tournament.id);
    const { counts } = assertValidAndBalancedFixture(tournament.id, 30, 3);
    assert.deepEqual(counts, [10, 10, 10]);
});

test('Caso D: 4 zonas y 4 canchas — equilibrio total incluso con zonas de distinto tamaño', () => {
    memory.clear();
    const tournament = DataManager.createTournament('Caso D - 4 Zonas 4 Canchas', 1);
    DataManager.setTournamentCalendar(tournament.id, '2026-10-09', '2026-10-09', '08:00', '21:00', []);
    setupCourts(tournament.id, 4);
    DataManager.setTournamentSchedulingSettings(tournament.id, 30, 0, 30);

    const cat = DataManager.createCategory('+50 Femenino', tournament.id);
    // Zonas A y B de 5 equipos (10 c/u = 20) y Zonas C y D de 4 equipos (6 c/u = 12) -> 32 partidos en 4 canchas = 8, 8, 8, 8
    const zA = addRoundRobinZone(tournament.id, cat.id, 'Zona A', 5, 1);
    const zB = addRoundRobinZone(tournament.id, cat.id, 'Zona B', 5, zA.nextOrder);
    const zC = addRoundRobinZone(tournament.id, cat.id, 'Zona C', 4, zB.nextOrder);
    addRoundRobinZone(tournament.id, cat.id, 'Zona D', 4, zC.nextOrder);

    LogisticsService.generateSchedule(tournament.id);
    const { counts } = assertValidAndBalancedFixture(tournament.id, 32, 4);
    assert.deepEqual(counts, [8, 8, 8, 8]);
});

test('Caso E: Múltiples categorías (Femenino, Masculino y Mixto), zonas asimétricas, interzonales, descansos y partidos garantizados', () => {
    memory.clear();
    const tournament = DataManager.createTournament('Caso E - Multicategoría Integral', 3);
    DataManager.setTournamentCalendar(tournament.id, '2026-10-09', '2026-10-11', '08:00', '20:00', []);
    setupCourts(tournament.id, 5);
    DataManager.setTournamentSchedulingSettings(tournament.id, 35, 5, 40);

    // 1. +50 Mixto (Águilas Doradas: 14 equipos en Zonas A:4, B:4, C:3, D:3 + 3 partidos interzonales C-D = 21 partidos)
    const cat50Mixto = DataManager.createCategory({ nombre: '+50 Mixto', edad: '+50', modalidad: 'Mixto', minimumRestBlocks: 1 }, tournament.id);
    CompetitionEngine.configureCategoryFormat(cat50Mixto.id, { formatId: 'AGUILAS_DORADAS' });
    const z50A = DataManager.createZone('A', cat50Mixto.id, tournament.id);
    const z50B = DataManager.createZone('B', cat50Mixto.id, tournament.id);
    const z50C = DataManager.createZone('C', cat50Mixto.id, tournament.id);
    const z50D = DataManager.createZone('D', cat50Mixto.id, tournament.id);
    [
        [z50A, 4, '50M_A'],
        [z50B, 4, '50M_B'],
        [z50C, 3, '50M_C'],
        [z50D, 3, '50M_D']
    ].forEach(([zone, qty, prefix]) => {
        for (let i = 1; i <= qty; i += 1) {
            const t = DataManager.createTeam(`${prefix}${i}`, cat50Mixto.id, tournament.id);
            DataManager.assignTeamToZone(t.id, zone.id);
        }
    });

    // 2. +40 Femenino (2 zonas asimétricas: Zona A de 5 equipos = 10 partidos, Zona B de 4 equipos = 6 partidos -> 16 partidos)
    const cat40Fem = DataManager.createCategory({ nombre: '+40 Femenino', edad: '+40', modalidad: 'Femenino', minimumRestBlocks: 1 }, tournament.id);
    const fA = addRoundRobinZone(tournament.id, cat40Fem.id, 'Zona A', 5, 1);
    addRoundRobinZone(tournament.id, cat40Fem.id, 'Zona B', 4, fA.nextOrder);

    // 3. +60 Masculino (3 zonas de 4 equipos = 18 partidos)
    const cat60Masc = DataManager.createCategory({ nombre: '+60 Masculino', edad: '+60', modalidad: 'Masculino', minimumRestBlocks: 1 }, tournament.id);
    const mA = addRoundRobinZone(tournament.id, cat60Masc.id, 'Zona A', 4, 1);
    const mB = addRoundRobinZone(tournament.id, cat60Masc.id, 'Zona B', 4, mA.nextOrder);
    addRoundRobinZone(tournament.id, cat60Masc.id, 'Zona C', 4, mB.nextOrder);

    // Generar fixture oficial con interzonales en +50 Mixto y conservar partidos garantizados
    CompetitionEngine.generateInitialFixture(tournament.id, cat50Mixto.id, { confirm: true, schedule: false });
    const mixtoMatches = DataManager.getMatchesByTournamentAndCategory(tournament.id, cat50Mixto.id);
    assert.equal(mixtoMatches.length, 21, '+50 Mixto debe generar 18 zonales + 3 interzonales = 21 partidos');
    assert.equal(mixtoMatches.filter(m => m.interzonal || m.tipo === 'cruce_especial').length, 3, 'Debe conservar los 3 partidos interzonales');
    assert.equal(SchedulerService.verificarPartidosAsegurados(tournament.id, cat50Mixto.id, true).ok, true);

    // Total global = 21 (+50 Mixto) + 16 (+40 Femenino) + 18 (+60 Masculino) = 55 partidos en 5 canchas -> [11, 11, 11, 11, 11]
    LogisticsService.generateSchedule(tournament.id);
    const { counts } = assertValidAndBalancedFixture(tournament.id, 55, 5);
    assert.deepEqual(counts, [11, 11, 11, 11, 11]);
    assert.equal(SchedulerService.verificarPartidosAsegurados(tournament.id, cat50Mixto.id, true).ok, true);
});

test('Validación previa a confirmar el fixture detecta canchas sin usar y desequilibrios de carga', () => {
    memory.clear();
    const tournament = DataManager.createTournament('Validación de Canchas', 1);
    DataManager.setTournamentCalendar(tournament.id, '2026-10-09', '2026-10-09', '08:00', '18:00', []);
    setupCourts(tournament.id, 4);
    DataManager.setTournamentSchedulingSettings(tournament.id, 30, 0, 30);

    const cat = DataManager.createCategory('+50 Mixto', tournament.id);
    addRoundRobinZone(tournament.id, cat.id, 'Zona A', 4, 1); // 6 partidos

    LogisticsService.generateSchedule(tournament.id);
    assertValidAndBalancedFixture(tournament.id, 6, 4); // [2, 2, 1, 1]

    // Forzar manualmente que todos vayan a Cancha 1 dejando Canchas 2, 3 y 4 vacías (en horarios distintos para no chocar)
    const times = ['08:00', '09:00', '10:00', '11:00', '12:00', '13:00'];
    const degraded = LogisticsService.getTournamentMatches(tournament.id).map((m, idx) => ({
        ...m,
        fecha: '2026-10-09',
        hora: times[idx],
        courtId: 'court_1',
        cancha: 'Cancha 1'
    }));
    DataManager.updateMatches(degraded);

    const invalidCheck = LogisticsService.validateSchedule(tournament.id);
    assert.equal(invalidCheck.valid, false);
    assert(invalidCheck.issues.some(i => i.type === 'unused-court'), 'Debe detectar canchas disponibles sin utilizar.');
    assert(invalidCheck.issues.some(i => i.type === 'distribution'), 'Debe detectar desequilibrio entre canchas.');

    // Reorganizar únicamente las canchas corrige el desequilibrio sin alterar los horarios
    const fixed = LogisticsService.reorganizeCourts(tournament.id);
    assert.equal(fixed.validation.valid, true);
    assert.deepEqual(
        Object.values(fixed.validation.distribution.byCourt).sort((a, b) => b - a),
        [2, 2, 1, 1]
    );
});
