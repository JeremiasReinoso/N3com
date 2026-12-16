import test from 'node:test';
import assert from 'node:assert/strict';

const memory = new Map();
globalThis.localStorage = {
    getItem: key => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: key => memory.delete(key)
};

const { DataManager } = await import('../js/data/dataManager.js');
const {
    CompetitionEngine,
    FormatRegistry,
    COMPETITION_METHODS,
    METHODS,
    RoundRobinEngine,
    KnockoutEngine,
    StandingsEngine,
    ValidationEngine
} = await import('../js/engine/index.js');

const win20 = (a = 15, b = 10) => [
    { puntosLocal: a, puntosVisitante: b },
    { puntosLocal: a, puntosVisitante: b }
];

const setupBase = (name, teamCount, { courts = 2, guaranteed = 3, start = '2026-11-01', end = '2026-11-03' } = {}) => {
    memory.clear();
    const tournament = DataManager.createTournament(name, guaranteed);
    DataManager.setTournamentCalendar(tournament.id, start, end, '08:00', '22:00', []);
    DataManager.setTournamentCourtCount(tournament.id, courts);
    DataManager.setTournamentSchedulingSettings(tournament.id, 30, 0, 30);
    const category = DataManager.createCategory('+50 Mixto', tournament.id);
    const teams = Array.from({ length: teamCount }, (_, i) => DataManager.createTeam(`Equipo ${i + 1}`, category.id, tournament.id));
    return { tournament, category, teams };
};

test('RoundRobinEngine: Método del Círculo exacto para 3, 4, 5, 6, 8, 10, 12, 16 y 20 equipos', () => {
    for (const n of [3, 4, 5, 6, 8, 10, 12, 16, 20]) {
        const teams = Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}`, nombre: `Equipo ${i + 1}` }));
        const rr = RoundRobinEngine.generateRoundRobin(teams);
        const expectedMatches = (n * (n - 1)) / 2;
        const expectedRounds = n % 2 === 0 ? n - 1 : n;

        assert.equal(rr.totalMatches, expectedMatches, `N=${n} debe tener ${expectedMatches} partidos`);
        assert.equal(rr.totalRounds, expectedRounds, `N=${n} debe tener exactamente ${expectedRounds} rondas óptimas`);
        assert.equal(rr.hasByes, n % 2 === 1);

        const pairs = new Set();
        const byeCounts = new Map(teams.map(t => [t.id, 0]));
        rr.rounds.forEach(round => {
            const playedInRound = new Set();
            round.matches.forEach(match => {
                assert.notEqual(match.local.id, match.visitante.id);
                assert(!playedInRound.has(match.local.id), `N=${n} ronda ${round.round}: equipo local repetido`);
                assert(!playedInRound.has(match.visitante.id), `N=${n} ronda ${round.round}: equipo visitante repetido`);
                playedInRound.add(match.local.id);
                playedInRound.add(match.visitante.id);
                const key = [match.local.id, match.visitante.id].sort().join(':');
                assert(!pairs.has(key), `N=${n}: cruce repetido ${key}`);
                pairs.add(key);
            });
            if (n % 2 === 1) {
                assert.equal(round.byes.length, 1);
                assert(!playedInRound.has(round.byes[0].id));
                byeCounts.set(round.byes[0].id, byeCounts.get(round.byes[0].id) + 1);
            } else {
                assert.equal(round.byes.length, 0);
            }
        });
        assert.equal(pairs.size, expectedMatches);
        if (n % 2 === 1) {
            assert([...byeCounts.values()].every(count => count === 1), `N=${n}: cada equipo debe descansar exactamente 1 vez`);
        }
        assert(Object.values(rr.matchesPerTeam).every(count => count === n - 1));
    }
});

test('KnockoutEngine: cuadros válidos con byes reales (sin partidos ficticios) para 3, 5, 6, 8, 10, 12, 16 y 20 equipos', () => {
    for (const n of [3, 5, 6, 8, 10, 12, 16, 20]) {
        const teams = Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}`, nombre: `Seed ${i + 1}`, seed: i + 1 }));
        const plan = KnockoutEngine.buildBracketPlan(teams, { thirdPlace: n >= 4 });
        const expectedMainMatches = n - 1;
        const mainMatches = plan.matches.filter(m => m.phase !== 'THIRD_PLACE');
        assert.equal(mainMatches.length, expectedMainMatches, `N=${n} debe crear exactamente ${expectedMainMatches} partidos reales`);
        assert.equal(plan.byeCount, KnockoutEngine.nextPowerOfTwo(n) - n);
        mainMatches.forEach(match => {
            if (match.equipoLocalId && match.equipoVisitanteId) {
                assert.notEqual(match.equipoLocalId, match.equipoVisitanteId);
            }
        });
        if (n >= 4) assert(plan.thirdPlaceMatch, `N=${n} con thirdPlace debe incluir partido por 3.º puesto`);
        else assert.equal(plan.thirdPlaceMatch, null, 'Con 3 equipos no existen dos semifinales para 3.º puesto');
    }
});

test('FormatRegistry y ValidationEngine: expone exclusivamente los 3 métodos oficiales y retira formatos antiguos', () => {
    assert.deepEqual(
        COMPETITION_METHODS.map(m => m.id),
        [METHODS.AGUILAS_DORADAS, METHODS.TOP_16, METHODS.CRUCES]
    );
    assert.deepEqual(
        COMPETITION_METHODS.map(m => m.title),
        ['Águilas Doradas', 'Top 16', 'Cruces']
    );

    // Ningún método antiguo es válido para ejecutarse
    for (const retired of ['ZONAS_ZONA_FINAL', 'ELIMINACION_DIRECTA', 'LIGA_RONDAS', 'PERSONALIZADO', 'TODOS_CONTRA_TODOS_PURO']) {
        assert.equal(ValidationEngine.validateFormatConfig({ formatId: retired }).valid, false, `${retired} debe rechazarse`);
        assert.equal(FormatRegistry.validate({ formatId: retired }).valid, false, `${retired} no debe estar registrado`);
        // Datos históricos viejos se normalizan de forma segura a TOP_16 sin ejecutar código retirado
        assert.equal(FormatRegistry.resolve({ formatId: retired }).config.formatId, 'TOP_16');
    }

    // Cruces prohíbe partido por tercer puesto
    assert.equal(ValidationEngine.validateFormatConfig({ formatId: 'CRUCES', thirdPlace: true }).valid, false);
});

test('Método oficial Águilas Doradas (Modelo +68 Zona única + Semifinales): todos contra todos, 1v4 y 2v3, 3.º puesto y podio', () => {
    const { tournament, category } = setupBase('Águilas +68', 5);
    const cfg = FormatRegistry.createMethodConfig(METHODS.AGUILAS_DORADAS, 'AGUILAS_68');
    CompetitionEngine.setCategoryFormat(tournament.id, category.id, cfg);

    const fixture = CompetitionEngine.generateInitialFixture(tournament.id, category.id);
    assert.equal(fixture.createdCount, 10);
    assert.equal(fixture.hasByes, true);
    CompetitionEngine.confirmFixture(tournament.id, category.id);
    CompetitionEngine.scheduleTournament(tournament.id);

    DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id)
        .forEach(m => CompetitionEngine.recordResult(m.id, win20()));

    const playoffs = CompetitionEngine.advanceStage(tournament.id, category.id, { schedule: true });
    assert.equal(playoffs.created.length, 4, '2 semis + 1 final + 1 tercer puesto');

    const semis = DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id).filter(m => m.phase === 'SEMIFINAL');
    semis.forEach(m => CompetitionEngine.recordResult(m.id, win20(15, 11)));

    const afterSemis = DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id);
    const finalMatch = afterSemis.find(m => m.phase === 'FINAL');
    const thirdMatch = afterSemis.find(m => m.phase === 'THIRD_PLACE');
    CompetitionEngine.recordResult(thirdMatch.id, win20(15, 9));
    CompetitionEngine.recordResult(finalMatch.id, win20(15, 13));

    const status = CompetitionEngine.getCategoryStatus(tournament.id, category.id);
    assert.equal(status.completed, true);
    assert.equal(status.champion.id, finalMatch.equipoLocalId);
});

test('StandingsEngine: desempate por mini-tabla en empate triple y puntuación oficial Newcom (2-0: 3/1, 2-1: 3/2)', () => {
    const teams = [
        { id: 'a', nombre: 'Alfa' },
        { id: 'b', nombre: 'Beta' },
        { id: 'c', nombre: 'Gamma' }
    ];
    const matches = [
        {
            equipoLocalId: 'a', equipoVisitanteId: 'c', estado: 'finalizado',
            sets: [{ puntosLocal: 15, puntosVisitante: 10 }, { puntosLocal: 15, puntosVisitante: 10 }],
            setsLocal: 2, setsVisitante: 0, ganadorId: 'a'
        },
        {
            equipoLocalId: 'b', equipoVisitanteId: 'a', estado: 'finalizado',
            sets: [{ puntosLocal: 15, puntosVisitante: 13 }, { puntosLocal: 13, puntosVisitante: 15 }, { puntosLocal: 15, puntosVisitante: 13 }],
            setsLocal: 2, setsVisitante: 1, ganadorId: 'b'
        },
        {
            equipoLocalId: 'c', equipoVisitanteId: 'b', estado: 'finalizado',
            sets: [{ puntosLocal: 15, puntosVisitante: 13 }, { puntosLocal: 13, puntosVisitante: 15 }, { puntosLocal: 15, puntosVisitante: 13 }],
            setsLocal: 2, setsVisitante: 1, ganadorId: 'c'
        }
    ];
    // a: 3 (gana 2-0 a c) + 2 (pierde 1-2 con b) = 5 pts (SF 3, SC 2, difSets +1)
    // b: 3 (gana 2-1 a a) + 2 (pierde 1-2 con c) = 5 pts (SF 3, SC 3, difSets 0)
    // c: 1 (pierde 0-2 con a) + 3 (gana 2-1 a b) = 4 pts (SF 2, SC 3, difSets -1)
    const officialTable = StandingsEngine.calculateTable(teams, matches, { mode: 'points_table' });
    assert.deepEqual(officialTable.map(r => [r.id, r.puntosTabla]), [['a', 5], ['b', 5], ['c', 4]]);
});
