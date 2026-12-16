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
    METHODS,
    ResultsEngine,
    StandingsEngine,
    ReclassificationEngine,
    Top16Engine,
    CrucesEngine
} = await import('../js/engine/index.js');

test('Puntuación oficial: Victoria 2-0 (3/1), Victoria 2-1 (3/2), Derrota 0-2 (1), Derrota 1-2 (2) y preservación estricta de PF, PC y DIF', () => {
    // 1. Victoria 2-0 (Local gana 2-0: 15-11, 15-9 -> Local 3 pts partido, Visitante 1 pt partido; PF=30, PC=20, DIF=+10)
    const evalWin20 = ResultsEngine.evaluateMatchSets(
        [{ puntosLocal: 15, puntosVisitante: 11 }, { puntosLocal: 15, puntosVisitante: 9 }],
        'eq_local',
        'eq_visit'
    );
    assert.equal(evalWin20.score, '2-0');
    assert.equal(evalWin20.ganadorId, 'eq_local');
    assert.equal(evalWin20.perdedorId, 'eq_visit');
    assert.equal(evalWin20.puntosPartidoLocal, 3, 'Ganador 2-0 recibe 3 puntos de partido');
    assert.equal(evalWin20.puntosPartidoVisitante, 1, 'Perdedor 0-2 recibe 1 punto de partido');
    assert.equal(evalWin20.puntosFavor, 30, 'PF son puntos reales de sets');
    assert.equal(evalWin20.puntosContra, 20, 'PC son puntos reales de sets');
    assert.equal(evalWin20.diferenciaPuntos, 10, 'DIF = PF - PC');

    // 2. Victoria 2-1 (Local gana 2-1: 15-13, 12-15, 10-8 -> Local 3 pts partido, Visitante 2 pts partido; PF=37, PC=36, DIF=+1)
    const evalWin21 = ResultsEngine.evaluateMatchSets(
        [
            { puntosLocal: 15, puntosVisitante: 13 },
            { puntosLocal: 12, puntosVisitante: 15 },
            { puntosLocal: 10, puntosVisitante: 8 }
        ],
        'eq_local',
        'eq_visit'
    );
    assert.equal(evalWin21.score, '2-1');
    assert.equal(evalWin21.ganadorId, 'eq_local');
    assert.equal(evalWin21.puntosPartidoLocal, 3, 'Ganador 2-1 SIEMPRE recibe 3 puntos de partido');
    assert.equal(evalWin21.puntosPartidoVisitante, 2, 'Perdedor 1-2 recibe 2 puntos de partido');
    assert.equal(evalWin21.puntosFavor, 37);
    assert.equal(evalWin21.puntosContra, 36);
    assert.equal(evalWin21.diferenciaPuntos, 1);

    // 3. Derrota 0-2 como local (Visitante gana 0-2: 8-15, 10-15 -> Local 1 pt, Visitante 3 pts)
    const evalLoss02 = ResultsEngine.evaluateMatchSets(
        [{ puntosLocal: 8, puntosVisitante: 15 }, { puntosLocal: 10, puntosVisitante: 15 }],
        'eq_local',
        'eq_visit'
    );
    assert.equal(evalLoss02.score, '0-2');
    assert.equal(evalLoss02.ganadorId, 'eq_visit');
    assert.equal(evalLoss02.puntosPartidoLocal, 1);
    assert.equal(evalLoss02.puntosPartidoVisitante, 3);
    assert.equal(evalLoss02.puntosFavor, 18);
    assert.equal(evalLoss02.puntosContra, 30);
    assert.equal(evalLoss02.diferenciaPuntos, -12);

    // 4. Derrota 1-2 como local (Visitante gana 1-2: 15-10, 11-15, 7-10 -> Local 2 pts, Visitante 3 pts)
    const evalLoss12 = ResultsEngine.evaluateMatchSets(
        [
            { puntosLocal: 15, puntosVisitante: 10 },
            { puntosLocal: 11, puntosVisitante: 15 },
            { puntosLocal: 7, puntosVisitante: 10 }
        ],
        'eq_local',
        'eq_visit'
    );
    assert.equal(evalLoss12.score, '1-2');
    assert.equal(evalLoss12.ganadorId, 'eq_visit');
    assert.equal(evalLoss12.puntosPartidoLocal, 2);
    assert.equal(evalLoss12.puntosPartidoVisitante, 3);
    assert.equal(evalLoss12.puntosFavor, 33);
    assert.equal(evalLoss12.puntosContra, 35);
    assert.equal(evalLoss12.diferenciaPuntos, -2);
});

test('Tabla de posiciones, Tabla General, Interzonales y Clasificación a Cruces (Top 4) con la puntuación oficial 3/1 y 3/2', () => {
    memory.clear();
    const cfg = FormatRegistry.createMethodConfig(METHODS.CRUCES, null, { guaranteedMatches: 3 });
    const tournament = DataManager.createTournament('Torneo Puntuación Cruces', 3, { defaultFormatConfig: cfg });
    const category = DataManager.createCategory('+50 Mixto', tournament.id);
    CompetitionEngine.setCategoryFormat(tournament.id, category.id, cfg);

    // 2 zonas de 3 equipos (6 equipos) + 3 partidos interzonales -> todos juegan exactamente 3 partidos
    const zA = DataManager.createZone('Zona A', category.id, tournament.id);
    const zB = DataManager.createZone('Zona B', category.id, tournament.id);
    const [a1, a2, a3] = ['A1', 'A2', 'A3'].map(n => {
        const t = DataManager.createTeam(n, category.id, tournament.id);
        DataManager.assignTeamToZone(t.id, zA.id);
        return t;
    });
    const [b1, b2, b3] = ['B1', 'B2', 'B3'].map(n => {
        const t = DataManager.createTeam(n, category.id, tournament.id);
        DataManager.assignTeamToZone(t.id, zB.id);
        return t;
    });

    const intra = DataManager.addMatches([
        // Zona A
        { torneoId: tournament.id, categoriaId: category.id, zonaId: zA.id, phase: 'ZONAS', equipoLocalId: a1.id, equipoVisitanteId: a2.id, confirmado: true, estado: 'pendiente' },
        { torneoId: tournament.id, categoriaId: category.id, zonaId: zA.id, phase: 'ZONAS', equipoLocalId: a1.id, equipoVisitanteId: a3.id, confirmado: true, estado: 'pendiente' },
        { torneoId: tournament.id, categoriaId: category.id, zonaId: zA.id, phase: 'ZONAS', equipoLocalId: a2.id, equipoVisitanteId: a3.id, confirmado: true, estado: 'pendiente' },
        // Zona B
        { torneoId: tournament.id, categoriaId: category.id, zonaId: zB.id, phase: 'ZONAS', equipoLocalId: b1.id, equipoVisitanteId: b2.id, confirmado: true, estado: 'pendiente' },
        { torneoId: tournament.id, categoriaId: category.id, zonaId: zB.id, phase: 'ZONAS', equipoLocalId: b1.id, equipoVisitanteId: b3.id, confirmado: true, estado: 'pendiente' },
        { torneoId: tournament.id, categoriaId: category.id, zonaId: zB.id, phase: 'ZONAS', equipoLocalId: b2.id, equipoVisitanteId: b3.id, confirmado: true, estado: 'pendiente' }
    ]);
    const inter1 = ReclassificationEngine.createInterzonalMatch(tournament.id, category.id, a1.id, b1.id, { confirmImmediately: true });
    const inter2 = ReclassificationEngine.createInterzonalMatch(tournament.id, category.id, a2.id, b2.id, { confirmImmediately: true });
    const inter3 = ReclassificationEngine.createInterzonalMatch(tournament.id, category.id, a3.id, b3.id, { confirmImmediately: true });

    // Zona A:
    // A1 vence 2-0 a A2 (A1 +3, A2 +1)
    CompetitionEngine.recordResult(intra[0].id, [{ puntosLocal: 15, puntosVisitante: 10 }, { puntosLocal: 15, puntosVisitante: 10 }]);
    // A1 vence 2-1 a A3 (A1 +3, A3 +2)
    CompetitionEngine.recordResult(intra[1].id, [{ puntosLocal: 15, puntosVisitante: 13 }, { puntosLocal: 13, puntosVisitante: 15 }, { puntosLocal: 10, puntosVisitante: 8 }]);
    // A3 pierde 1-2 con A2 -> A2 vence 2-1 a A3 (A2 +3, A3 +2)
    CompetitionEngine.recordResult(intra[2].id, [{ puntosLocal: 15, puntosVisitante: 12 }, { puntosLocal: 12, puntosVisitante: 15 }, { puntosLocal: 10, puntosVisitante: 8 }]);

    // Zona B:
    // B1 vence 2-0 a B2 (B1 +3, B2 +1)
    CompetitionEngine.recordResult(intra[3].id, [{ puntosLocal: 15, puntosVisitante: 8 }, { puntosLocal: 15, puntosVisitante: 9 }]);
    // B1 vence 2-0 a B3 (B1 +3, B3 +1)
    CompetitionEngine.recordResult(intra[4].id, [{ puntosLocal: 15, puntosVisitante: 7 }, { puntosLocal: 15, puntosVisitante: 6 }]);
    // B2 vence 2-0 a B3 (B2 +3, B3 +1)
    CompetitionEngine.recordResult(intra[5].id, [{ puntosLocal: 15, puntosVisitante: 11 }, { puntosLocal: 15, puntosVisitante: 11 }]);

    // Interzonales:
    // A1 vence 2-1 a B1 (A1: 3+3+3=9 PTS, 3 PG; B1: 3+3+2=8 PTS, 2 PG, 1 PP)
    CompetitionEngine.recordResult(inter1.id, [{ puntosLocal: 15, puntosVisitante: 14 }, { puntosLocal: 14, puntosVisitante: 15 }, { puntosLocal: 10, puntosVisitante: 9 }]);
    // B2 pierde 0-2 con A2? No: hagamos que B2 pierda 0-2 con A2 -> A2: 1+3+3=7 PTS (2 PG, 1 PP); B2: 1+3+1=5 PTS (1 PG, 2 PP)
    CompetitionEngine.recordResult(inter2.id, [{ puntosLocal: 15, puntosVisitante: 9 }, { puntosLocal: 15, puntosVisitante: 9 }]);
    // A3 pierde 1-2 con B3? No: si A3 pierde 1-2 con B3 -> A3: 2+2+2 = 6 PTS (0 PG, 3 PP todas 1-2!) vs B2: 5 PTS (1 PG, 2 PP 0-2)!
    CompetitionEngine.recordResult(inter3.id, [{ puntosLocal: 15, puntosVisitante: 12 }, { puntosLocal: 12, puntosVisitante: 15 }, { puntosLocal: 8, puntosVisitante: 10 }]);
    // B3 tiene: 1 + 1 + 3 = 5 PTS (1 PG, 2 PP)

    const standings = CompetitionEngine.getStandings(tournament.id, category.id);
    const general = standings.general;

    assert.equal(general.length, 6);
    general.forEach(row => {
        assert.equal(row.jugados, 3, `${row.nombre} debe registrar sus 3 partidos (incluyendo el interzonal)`);
        assert.equal(row.ganados + row.perdidos, 3);
        assert.equal(row.diferenciaPuntos, row.puntosFavor - row.puntosContra);
    });

    const ptsById = Object.fromEntries(general.map(r => [r.nombre, r.puntosTabla]));
    assert.deepEqual(ptsById, {
        A1: 9, // 2-0 (3) + 2-1 (3) + 2-1 (3)
        B1: 8, // 2-0 (3) + 2-0 (3) + 1-2 (2)
        A2: 7, // 0-2 (1) + 2-1 (3) + 2-0 (3)
        A3: 6, // 1-2 (2) + 1-2 (2) + 1-2 (2) -> 6 puntos pese a 0 PG
        B2: 5, // 0-2 (1) + 2-0 (3) + 0-2 (1) -> 5 puntos con 1 PG
        B3: 5  // 0-2 (1) + 0-2 (1) + 2-1 (3) -> 5 puntos con 1 PG
    });

    // Verifica que A3 (6 PTS) supera a B2 y B3 (5 PTS) tanto en Tabla General como en Clasificación a Cruces (Top 4)!
    assert.deepEqual(general.slice(0, 4).map(r => r.nombre), ['A1', 'B1', 'A2', 'A3']);

    const top4 = CrucesEngine.getQualifiedTop4(tournament.id, category.id);
    assert.deepEqual(top4.map(r => r.nombre), ['A1', 'B1', 'A2', 'A3']);

    const crosses = CrucesEngine.generateCrosses(tournament.id, category.id);
    assert.equal(crosses.created.length, 2);
    // Cruce 1: 1.º (A1) vs 4.º (A3); Cruce 2: 2.º (B1) vs 3.º (A2)
    assert.equal(crosses.created[0].equipoLocalId, a1.id);
    assert.equal(crosses.created[0].equipoVisitanteId, a3.id);
    assert.equal(crosses.created[1].equipoLocalId, b1.id);
    assert.equal(crosses.created[1].equipoVisitanteId, a2.id);
});

test('Clasificación Top 16 con nueva puntuación oficial (3/1 y 3/2) e interzonales contabilizados en Tabla General', () => {
    memory.clear();
    const cfg = FormatRegistry.createMethodConfig(METHODS.TOP_16, null, { guaranteedMatches: 3 });
    const tournament = DataManager.createTournament('Torneo Puntuación Top 16', 3, { defaultFormatConfig: cfg });
    const category = DataManager.createCategory('+40 Mixto', tournament.id);

    const teams = Array.from({ length: 18 }, (_, idx) => DataManager.createTeam(`Club-${String(idx + 1).padStart(2, '0')}`, category.id, tournament.id));
    // 3 zonas de 4 y 2 zonas de 3 (4, 4, 4, 3, 3 = 18 equipos) + 3 interzonales entre Zona D y Zona E -> los 18 equipos juegan 3 partidos exactos!
    const zones = ['Zona A', 'Zona B', 'Zona C', 'Zona D', 'Zona E'].map(name => DataManager.createZone(name, category.id, tournament.id));
    const sizes = [4, 4, 4, 3, 3];
    let cursor = 0;
    sizes.forEach((sz, zIdx) => {
        for (let k = 0; k < sz; k += 1) {
            DataManager.assignTeamToZone(teams[cursor].id, zones[zIdx].id);
            cursor += 1;
        }
    });
    CompetitionEngine.setCategoryFormat(tournament.id, category.id, cfg);
    CompetitionEngine.generateInitialFixture(tournament.id, category.id, {
        groupMode: 'round_robin',
        includeInterzonals: true,
        confirmImmediately: true
    });

    const matches = DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id);
    assert.equal(matches.length, 27, '6+6+6+3+3 intrazonales + 3 interzonales = 27 partidos (3 por equipo)');

    // Alterna resultados 2-0 y 2-1 para ejercitar ambos puntajes de ganador (3) y perdedor (1 o 2)
    matches.forEach((match, idx) => {
        const sets = idx % 2 === 0
            ? [{ puntosLocal: 15, puntosVisitante: 11 }, { puntosLocal: 15, puntosVisitante: 9 }]
            : [{ puntosLocal: 15, puntosVisitante: 13 }, { puntosLocal: 12, puntosVisitante: 15 }, { puntosLocal: 10, puntosVisitante: 7 }];
        CompetitionEngine.recordResult(match.id, sets);
    });

    const general = StandingsEngine.calculateGeneralTable(tournament.id, category.id, { phases: ['ZONAS'] });
    assert.equal(general.length, 18);
    general.forEach(row => {
        assert.equal(row.jugados, 3, `${row.nombre} debe tener 3 PJ exactos en tabla general`);
        assert(row.puntosTabla >= 3 && row.puntosTabla <= 9);
    });

    const qualified = Top16Engine.getQualifiedTop16(tournament.id, category.id);
    assert.equal(qualified.length, 16);
    assert.deepEqual(qualified.map(q => q.id), general.slice(0, 16).map(r => r.id));
});

test('Compatibilidad histórica: recalcula automáticamente puntos acumulados de partidos guardados con la puntuación anterior sin alterar sets ni PF/PC/DIF', () => {
    memory.clear();
    // Simula un snapshot histórico guardado con:
    // - formatConfig antiguo (standingsMode: 'wins' sin scoringRuleVersion y pointsSystem FEVA 3-2-1-0)
    // - partidos finalizados con sets originales y sin puntosPartidoLocal/Visitante (o con valores viejos)
    const originalSetsM1 = [{ puntosLocal: 15, puntosVisitante: 13 }, { puntosLocal: 13, puntosVisitante: 15 }, { puntosLocal: 10, puntosVisitante: 8 }];
    const originalSetsM2 = [{ puntosLocal: 15, puntosVisitante: 7 }, { puntosLocal: 15, puntosVisitante: 9 }];

    const historicalSnapshot = {
        tournaments: [{
            id: 'torneo_hist',
            nombre: 'Torneo Histórico',
            partidos_asegurados: 2,
            cantidadCanchas: 2,
            defaultFormatConfig: {
                formatId: 'CRUCES',
                standingsMode: 'wins',
                pointsSystem: { win20: 3, win21: 2, loss12: 1, loss02: 0 }
            }
        }],
        categories: [{
            id: 'cat_hist',
            nombre: '+50 Mixto',
            torneoId: 'torneo_hist',
            formatConfig: {
                formatId: 'CRUCES',
                standingsMode: 'wins',
                pointsSystem: { win20: 3, win21: 2, loss12: 1, loss02: 0 }
            }
        }],
        zones: [{ id: 'zona_a', nombre: 'Zona A', categoriaId: 'cat_hist', torneoId: 'torneo_hist' }],
        teams: [
            { id: 't1', nombre: 'Histórico 1', categoriaId: 'cat_hist', torneoId: 'torneo_hist', zonaId: 'zona_a' },
            { id: 't2', nombre: 'Histórico 2', categoriaId: 'cat_hist', torneoId: 'torneo_hist', zonaId: 'zona_a' },
            { id: 't3', nombre: 'Histórico 3', categoriaId: 'cat_hist', torneoId: 'torneo_hist', zonaId: 'zona_a' }
        ],
        matches: [
            {
                id: 'm_hist_1',
                torneoId: 'torneo_hist',
                categoriaId: 'cat_hist',
                zonaId: 'zona_a',
                phase: 'ZONAS',
                equipoLocalId: 't1',
                equipoVisitanteId: 't2',
                estado: 'finalizado',
                confirmado: true,
                sets: structuredClone(originalSetsM1),
                setsLocal: 2,
                setsVisitante: 1,
                ganadorId: 't1',
                puntosLocal: 2,
                puntosVisitante: 1
            },
            {
                id: 'm_hist_2',
                torneoId: 'torneo_hist',
                categoriaId: 'cat_hist',
                zonaId: 'zona_a',
                phase: 'ZONAS',
                equipoLocalId: 't2',
                equipoVisitanteId: 't3',
                estado: 'finalizado',
                confirmado: true,
                sets: structuredClone(originalSetsM2),
                setsLocal: 2,
                setsVisitante: 0,
                ganadorId: 't2',
                puntosLocal: 3,
                puntosVisitante: 0
            }
        ],
        calendar: []
    };

    memory.set('newcom_data', JSON.stringify(historicalSnapshot));

    const reloadedMatches = DataManager.getMatchesByTournamentAndCategory('torneo_hist', 'cat_hist');
    const m1 = reloadedMatches.find(m => m.id === 'm_hist_1');
    const m2 = reloadedMatches.find(m => m.id === 'm_hist_2');

    // Los resultados originales de sets quedan 100% intactos
    assert.deepEqual(m1.sets, originalSetsM1);
    assert.deepEqual(m2.sets, originalSetsM2);
    // Los puntos de partido se recalcularon con la regla oficial (2-1 -> 3 y 2; 2-0 -> 3 y 1)
    assert.equal(m1.puntosPartidoLocal, 3);
    assert.equal(m1.puntosPartidoVisitante, 2);
    assert.equal(m2.puntosPartidoLocal, 3);
    assert.equal(m2.puntosPartidoVisitante, 1);

    // Tabla recalculada sin alterar PF, PC ni DIF:
    // t2: perdió 1-2 (2 pts) + ganó 2-0 (3 pts) = 5 PTS | PF = (13+15+8) + (15+15) = 36 + 30 = 66, PC = (15+13+10) + (7+9) = 38 + 16 = 54, DIF = +12
    // t1: ganó 2-1 (3 pts) = 3 PTS | PF = 38, PC = 36, DIF = +2
    // t3: perdió 0-2 (1 pt) = 1 PT | PF = 16, PC = 30, DIF = -14
    const general = CompetitionEngine.getStandings('torneo_hist', 'cat_hist').general;
    assert.deepEqual(general.map(r => [r.id, r.puntosTabla, r.ganados, r.perdidos, r.puntosFavor, r.puntosContra, r.diferenciaPuntos]), [
        ['t2', 5, 1, 1, 66, 54, 12],
        ['t1', 3, 1, 0, 38, 36, 2],
        ['t3', 1, 0, 1, 16, 30, -14]
    ]);
});
