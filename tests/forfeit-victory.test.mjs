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
const { StandingsEngine } = await import('../js/engine/standingsEngine.js');
const { evaluateMatchSets, FORFEIT_MATCH_POINTS, isForfeitScore } = await import('../js/engine/resultsEngine.js');

const createTestSetup = () => {
    memory.clear();
    const tournament = DataManager.createTournament('Torneo Test Ausencia', 1);
    DataManager.setTournamentCalendar(tournament.id, '2026-10-09', '2026-10-09', '08:00', '20:00', []);
    const category = DataManager.createCategory('+50 Mixto', tournament.id);
    const zone = DataManager.createZone('Zona A', category.id, tournament.id);
    const teams = ['A', 'B', 'C', 'D'].map(name => {
        const team = DataManager.createTeam(name, category.id, tournament.id);
        DataManager.assignTeamToZone(team.id, zone.id);
        return team;
    });
    return { tournament, category, zone, teams };
};

test('ResultsEngine: isForfeitScore detecta 15-0, 15-0', () => {
    const sets1 = [{ puntosLocal: 15, puntosVisitante: 0 }, { puntosLocal: 15, puntosVisitante: 0 }];
    const sets2 = [{ puntosLocal: 0, puntosVisitante: 15 }, { puntosLocal: 0, puntosVisitante: 15 }];
    const sets3 = [{ puntosLocal: 15, puntosVisitante: 10 }, { puntosLocal: 15, puntosVisitante: 5 }];
    const sets4 = [{ puntosLocal: 15, puntosVisitante: 0 }, { puntosLocal: 15, puntosVisitante: 10 }];
    
    assert.equal(isForfeitScore(sets1), true, '15-0, 15-0 local gana');
    assert.equal(isForfeitScore(sets2), true, '0-15, 0-15 visitante gana');
    assert.equal(isForfeitScore(sets3), false, 'Partido normal 15-10, 15-5');
    assert.equal(isForfeitScore(sets4), false, 'Solo primer set 15-0');
});

test('ResultsEngine: evaluateMatchSets con victoryByForfeit=true calcula puntos correctos', () => {
    const localId = 'team-local';
    const visitorId = 'team-visitor';
    
    // Local gana por ausencia
    const resultLocalWin = evaluateMatchSets(
        [{ puntosLocal: 15, puntosVisitante: 0 }, { puntosLocal: 15, puntosVisitante: 0 }],
        localId, visitorId, { victoryByForfeit: true }
    );
    
    assert.equal(resultLocalWin.victoryByForfeit, true);
    assert.equal(resultLocalWin.ganadorId, localId);
    assert.equal(resultLocalWin.perdedorId, visitorId);
    assert.equal(resultLocalWin.score, '2-0');
    assert.equal(resultLocalWin.setsLocal, 2);
    assert.equal(resultLocalWin.setsVisitante, 0);
    assert.equal(resultLocalWin.puntosPartidoLocal, FORFEIT_MATCH_POINTS.winner); // 3
    assert.equal(resultLocalWin.puntosPartidoVisitante, FORFEIT_MATCH_POINTS.loser); // 0
    assert.equal(resultLocalWin.puntosFavor, FORFEIT_MATCH_POINTS.pointsForWinner); // 30
    assert.equal(resultLocalWin.puntosContra, FORFEIT_MATCH_POINTS.pointsAgainstWinner); // 0
    assert.equal(resultLocalWin.diferenciaPuntos, 30);
    
    // Visitante gana por ausencia
    const resultVisitorWin = evaluateMatchSets(
        [{ puntosLocal: 0, puntosVisitante: 15 }, { puntosLocal: 0, puntosVisitante: 15 }],
        localId, visitorId, { victoryByForfeit: true }
    );
    
    assert.equal(resultVisitorWin.ganadorId, visitorId);
    assert.equal(resultVisitorWin.perdedorId, localId);
    assert.equal(resultVisitorWin.puntosPartidoLocal, FORFEIT_MATCH_POINTS.loser); // 0
    assert.equal(resultVisitorWin.puntosPartidoVisitante, FORFEIT_MATCH_POINTS.winner); // 3
    assert.equal(resultVisitorWin.puntosFavor, FORFEIT_MATCH_POINTS.pointsForLoser); // 0
    assert.equal(resultVisitorWin.puntosContra, FORFEIT_MATCH_POINTS.pointsAgainstLoser); // 30
    assert.equal(resultVisitorWin.diferenciaPuntos, -30);
});

test('ResultsEngine: evaluateMatchSets sin forfeit calcula puntos normales', () => {
    const localId = 'team-local';
    const visitorId = 'team-visitor';
    
    // Partido normal 2-0 (15-0, 15-0) PERO sin forfeit
    const result = evaluateMatchSets(
        [{ puntosLocal: 15, puntosVisitante: 0 }, { puntosLocal: 15, puntosVisitante: 0 }],
        localId, visitorId, { victoryByForfeit: false }
    );
    
    assert.equal(result.victoryByForfeit, false);
    assert.equal(result.ganadorId, localId);
    assert.equal(result.puntosPartidoLocal, 3); // win20 = 3
    assert.equal(result.puntosPartidoVisitante, 1); // loss02 = 1
    assert.equal(result.puntosFavor, 30);
    assert.equal(result.puntosContra, 0);
    assert.equal(result.diferenciaPuntos, 30);
});

test('StandingsEngine: Victoria por ausencia da 3 pts al ganador y 0 al perdedor', () => {
    const { tournament, category, zone, teams } = createTestSetup();
    const [a, b, c, d] = teams;
    
    // Crear partido A vs B
    const [match] = DataManager.addMatches([{
        torneoId: tournament.id,
        categoriaId: category.id,
        zonaId: zone.id,
        phase: 'ZONAS',
        equipoLocalId: a.id,
        equipoVisitanteId: b.id,
        estado: 'pendiente',
        confirmado: true
    }]);
    
    // Registrar victoria por ausencia de A sobre B
    CompetitionEngine.recordResult(match.id, [
        { puntosLocal: 15, puntosVisitante: 0 },
        { puntosLocal: 15, puntosVisitante: 0 }
    ], { victoryByForfeit: true });
    
    const standings = StandingsEngine.calculateGeneralTable(tournament.id, category.id);
    const teamA = standings.find(t => t.id === a.id);
    const teamB = standings.find(t => t.id === b.id);
    
    // Equipo A (ganador por ausencia)
    assert.equal(teamA.jugados, 1);
    assert.equal(teamA.ganados, 1);
    assert.equal(teamA.perdidos, 0);
    assert.equal(teamA.puntosTabla, 3);
    assert.equal(teamA.puntosFavor, 30);
    assert.equal(teamA.puntosContra, 0);
    assert.equal(teamA.diferenciaPuntos, 30);
    assert.equal(teamA.setsFavor, 2);
    assert.equal(teamA.setsContra, 0);
    
    // Equipo B (perdedor por ausencia)
    assert.equal(teamB.jugados, 1);
    assert.equal(teamB.ganados, 0);
    assert.equal(teamB.perdidos, 1);
    assert.equal(teamB.puntosTabla, 0);
    assert.equal(teamB.puntosFavor, 0);
    assert.equal(teamB.puntosContra, 30);
    assert.equal(teamB.diferenciaPuntos, -30);
    assert.equal(teamB.setsFavor, 0);
    assert.equal(teamB.setsContra, 2);
});

test('StandingsEngine: Partido normal 2-0 da 3 pts al ganador y 1 al perdedor', () => {
    const { tournament, category, zone, teams } = createTestSetup();
    const [a, b, c, d] = teams;
    
    const [match] = DataManager.addMatches([{
        torneoId: tournament.id,
        categoriaId: category.id,
        zonaId: zone.id,
        phase: 'ZONAS',
        equipoLocalId: a.id,
        equipoVisitanteId: b.id,
        estado: 'pendiente',
        confirmado: true
    }]);
    
    // Partido normal 2-0 (15-0, 15-0) SIN forfeit
    CompetitionEngine.recordResult(match.id, [
        { puntosLocal: 15, puntosVisitante: 0 },
        { puntosLocal: 15, puntosVisitante: 0 }
    ], { victoryByForfeit: false });
    
    const standings = StandingsEngine.calculateGeneralTable(tournament.id, category.id);
    const teamA = standings.find(t => t.id === a.id);
    const teamB = standings.find(t => t.id === b.id);
    
    // Equipo A (ganador normal)
    assert.equal(teamA.puntosTabla, 3);
    assert.equal(teamA.puntosFavor, 30);
    assert.equal(teamA.puntosContra, 0);
    
    // Equipo B (perdedor normal 2-0) -> 1 punto
    assert.equal(teamB.puntosTabla, 1);
    assert.equal(teamB.puntosFavor, 0);
    assert.equal(teamB.puntosContra, 30);
});

test('StandingsEngine: Edición de resultado normal a ausencia recalcula correctamente', () => {
    const { tournament, category, zone, teams } = createTestSetup();
    const [a, b, c, d] = teams;
    
    const [match] = DataManager.addMatches([{
        torneoId: tournament.id,
        categoriaId: category.id,
        zonaId: zone.id,
        phase: 'ZONAS',
        equipoLocalId: a.id,
        equipoVisitanteId: b.id,
        estado: 'pendiente',
        confirmado: true
    }]);
    
    // Primero: partido normal 2-0
    CompetitionEngine.recordResult(match.id, [
        { puntosLocal: 15, puntosVisitante: 10 },
        { puntosLocal: 15, puntosVisitante: 8 }
    ], { victoryByForfeit: false });
    
    let standings = StandingsEngine.calculateGeneralTable(tournament.id, category.id);
    let teamA = standings.find(t => t.id === a.id);
    let teamB = standings.find(t => t.id === b.id);
    
    assert.equal(teamA.puntosTabla, 3);
    assert.equal(teamA.puntosFavor, 30);
    assert.equal(teamA.puntosContra, 18);
    assert.equal(teamB.puntosTabla, 1);
    assert.equal(teamB.puntosFavor, 18);
    assert.equal(teamB.puntosContra, 30);
    
    // Editar: cambiar a victoria por ausencia
    CompetitionEngine.recordResult(match.id, [
        { puntosLocal: 15, puntosVisitante: 0 },
        { puntosLocal: 15, puntosVisitante: 0 }
    ], { victoryByForfeit: true });
    
    standings = StandingsEngine.calculateGeneralTable(tournament.id, category.id);
    teamA = standings.find(t => t.id === a.id);
    teamB = standings.find(t => t.id === b.id);
    
    // Ahora debe ser ausencia
    assert.equal(teamA.puntosTabla, 3);
    assert.equal(teamA.puntosFavor, 30);
    assert.equal(teamA.puntosContra, 0);
    assert.equal(teamB.puntosTabla, 0);
    assert.equal(teamB.puntosFavor, 0);
    assert.equal(teamB.puntosContra, 30);
});

test('StandingsEngine: Edición de ausencia a partido normal recalcula correctamente', () => {
    const { tournament, category, zone, teams } = createTestSetup();
    const [a, b, c, d] = teams;
    
    const [match] = DataManager.addMatches([{
        torneoId: tournament.id,
        categoriaId: category.id,
        zonaId: zone.id,
        phase: 'ZONAS',
        equipoLocalId: a.id,
        equipoVisitanteId: b.id,
        estado: 'pendiente',
        confirmado: true
    }]);
    
    // Primero: victoria por ausencia
    CompetitionEngine.recordResult(match.id, [
        { puntosLocal: 15, puntosVisitante: 0 },
        { puntosLocal: 15, puntosVisitante: 0 }
    ], { victoryByForfeit: true });
    
    let standings = StandingsEngine.calculateGeneralTable(tournament.id, category.id);
    let teamA = standings.find(t => t.id === a.id);
    let teamB = standings.find(t => t.id === b.id);
    
    assert.equal(teamA.puntosTabla, 3);
    assert.equal(teamA.puntosFavor, 30);
    assert.equal(teamA.puntosContra, 0);
    assert.equal(teamB.puntosTabla, 0);
    assert.equal(teamB.puntosFavor, 0);
    assert.equal(teamB.puntosContra, 30);
    
    // Editar: cambiar a partido normal 2-1
    CompetitionEngine.recordResult(match.id, [
        { puntosLocal: 15, puntosVisitante: 12 },
        { puntosLocal: 12, puntosVisitante: 15 },
        { puntosLocal: 10, puntosVisitante: 8 }
    ], { victoryByForfeit: false });
    
    standings = StandingsEngine.calculateGeneralTable(tournament.id, category.id);
    teamA = standings.find(t => t.id === a.id);
    teamB = standings.find(t => t.id === b.id);
    
    // Ahora debe ser partido normal 2-1
    assert.equal(teamA.puntosTabla, 3); // win21 = 3
    assert.equal(teamA.puntosFavor, 37); // 15+12+10
    assert.equal(teamA.puntosContra, 35); // 12+15+8
    assert.equal(teamB.puntosTabla, 2); // loss12 = 2
    assert.equal(teamB.puntosFavor, 35);
    assert.equal(teamB.puntosContra, 37);
});

test('DataManager: victoryByForfeit persiste después de cerrar y reabrir', () => {
    const { tournament, category, zone, teams } = createTestSetup();
    const [a, b, c, d] = teams;
    
    const [match] = DataManager.addMatches([{
        torneoId: tournament.id,
        categoriaId: category.id,
        zonaId: zone.id,
        phase: 'ZONAS',
        equipoLocalId: a.id,
        equipoVisitanteId: b.id,
        estado: 'pendiente',
        confirmado: true
    }]);
    
    CompetitionEngine.recordResult(match.id, [
        { puntosLocal: 15, puntosVisitante: 0 },
        { puntosLocal: 15, puntosVisitante: 0 }
    ], { victoryByForfeit: true });
    
    // Verificar que el flag se guardó
    const savedMatch = DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id).find(m => m.id === match.id);
    assert.equal(savedMatch.victoryByForfeit, true, 'El flag victoryByForfeit debe persistir');
    assert.equal(savedMatch.setsLocal, 2);
    assert.equal(savedMatch.setsVisitante, 0);
    assert.equal(savedMatch.puntosPartidoLocal, 3);
    assert.equal(savedMatch.puntosPartidoVisitante, 0);
    
    // Simular cierre y reapertura (recargar desde localStorage)
    const reloadedMatch = DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id).find(m => m.id === match.id);
    assert.equal(reloadedMatch.victoryByForfeit, true, 'El flag victoryByForfeit debe persistir tras recarga');
});

test('StandingsEngine: Partido 2-1 (normal) calcula puntos correctamente', () => {
    const { tournament, category, zone, teams } = createTestSetup();
    const [a, b, c, d] = teams;
    
    const [match] = DataManager.addMatches([{
        torneoId: tournament.id,
        categoriaId: category.id,
        zonaId: zone.id,
        phase: 'ZONAS',
        equipoLocalId: a.id,
        equipoVisitanteId: b.id,
        estado: 'pendiente',
        confirmado: true
    }]);
    
    CompetitionEngine.recordResult(match.id, [
        { puntosLocal: 15, puntosVisitante: 12 },
        { puntosLocal: 12, puntosVisitante: 15 },
        { puntosLocal: 10, puntosVisitante: 8 }
    ], { victoryByForfeit: false });
    
    const standings = StandingsEngine.calculateGeneralTable(tournament.id, category.id);
    const teamA = standings.find(t => t.id === a.id);
    const teamB = standings.find(t => t.id === b.id);
    
    // A gana 2-1
    assert.equal(teamA.ganados, 1);
    assert.equal(teamA.perdidos, 0);
    assert.equal(teamA.puntosTabla, 3); // win21 = 3
    assert.equal(teamA.puntosFavor, 37);
    assert.equal(teamA.puntosContra, 35);
    assert.equal(teamA.diferenciaPuntos, 2);
    
    // B pierde 1-2
    assert.equal(teamB.ganados, 0);
    assert.equal(teamB.perdidos, 1);
    assert.equal(teamB.puntosTabla, 2); // loss12 = 2
    assert.equal(teamB.puntosFavor, 35);
    assert.equal(teamB.puntosContra, 37);
    assert.equal(teamB.diferenciaPuntos, -2);
});

test('StandingsEngine: Partido 1-2 (visitante gana) calcula puntos correctamente', () => {
    const { tournament, category, zone, teams } = createTestSetup();
    const [a, b, c, d] = teams;
    
    const [match] = DataManager.addMatches([{
        torneoId: tournament.id,
        categoriaId: category.id,
        zonaId: zone.id,
        phase: 'ZONAS',
        equipoLocalId: a.id,
        equipoVisitanteId: b.id,
        estado: 'pendiente',
        confirmado: true
    }]);
    
    CompetitionEngine.recordResult(match.id, [
        { puntosLocal: 15, puntosVisitante: 12 },
        { puntosLocal: 12, puntosVisitante: 15 },
        { puntosLocal: 8, puntosVisitante: 10 }
    ], { victoryByForfeit: false });
    
    const standings = StandingsEngine.calculateGeneralTable(tournament.id, category.id);
    const teamA = standings.find(t => t.id === a.id);
    const teamB = standings.find(t => t.id === b.id);
    
    // A pierde 1-2
    assert.equal(teamA.ganados, 0);
    assert.equal(teamA.perdidos, 1);
    assert.equal(teamA.puntosTabla, 2); // loss12 = 2
    assert.equal(teamA.puntosFavor, 35);
    assert.equal(teamA.puntosContra, 37);
    
    // B gana 2-1
    assert.equal(teamB.ganados, 1);
    assert.equal(teamB.perdidos, 0);
    assert.equal(teamB.puntosTabla, 3); // win21 = 3
    assert.equal(teamB.puntosFavor, 37);
    assert.equal(teamB.puntosContra, 35);
});
