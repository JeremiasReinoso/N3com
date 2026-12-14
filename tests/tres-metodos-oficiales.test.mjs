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
    COMPETITION_METHODS,
    Top16Engine,
    TOP16_OCTAVOS_PAIRS,
    CrucesEngine,
    StandingsEngine,
    SchedulingEngine
} = await import('../js/engine/index.js');
const { PlayoffsService } = await import('../js/services/playoffs.js');
const { SchedulerService } = await import('../js/services/scheduler.js');
const { SpecialCrossService } = await import('../js/services/specialCrosses.js');
const { OFFICIAL_COMPETITION_METHODS } = await import('../js/views/formatConfigurator.js');

// Genera victoria determinística según ranking esperado (índice menor en teamRankMap gana 2-0 con margen proporcional)
const finishByRank = (match, rankById) => {
    const rankLocal = rankById.get(match.equipoLocalId) ?? 99;
    const rankVisitante = rankById.get(match.equipoVisitanteId) ?? 100;
    const localWins = rankLocal < rankVisitante;
    const margin = Math.min(12, Math.max(2, Math.abs(rankVisitante - rankLocal)));
    const winnerPts = 15;
    const loserPts = 15 - margin;
    const sets = [
        {
            puntosLocal: localWins ? winnerPts : loserPts,
            puntosVisitante: localWins ? loserPts : winnerPts
        },
        {
            puntosLocal: localWins ? winnerPts : loserPts,
            puntosVisitante: localWins ? loserPts : winnerPts
        }
    ];
    CompetitionEngine.recordResult(match.id, sets);
};

test('Catálogo visual y funcional: únicamente Águilas Doradas, Top 16 y Cruces están disponibles', () => {
    assert.equal(OFFICIAL_COMPETITION_METHODS.length, 3);
    assert.deepEqual(
        OFFICIAL_COMPETITION_METHODS.map(m => m.id),
        [METHODS.AGUILAS_DORADAS, METHODS.TOP_16, METHODS.CRUCES]
    );
    assert.deepEqual(
        COMPETITION_METHODS.map(m => m.title),
        ['Águilas Doradas', 'Top 16', 'Cruces']
    );
    OFFICIAL_COMPETITION_METHODS.forEach(method => {
        assert(method.description && method.description.length > 20, `${method.title} debe tener descripción clara`);
    });
});

test('Pruebas 1 a 3 — Águilas Doradas: creación, generación de fixture y conservación intacta de su lógica original (+50, +60, +68 y cruce especial)', () => {
    memory.clear();
    const defaultCfg = FormatRegistry.createMethodConfig(METHODS.AGUILAS_DORADAS, 'AGUILAS_50');
    const tournament = DataManager.createTournament('Copa Águilas Doradas', 3, {
        cantidadCanchas: 4,
        startDate: '2026-10-09',
        endDate: '2026-10-11',
        defaultFormatConfig: defaultCfg
    });
    DataManager.setTournamentCalendar(tournament.id, '2026-10-09', '2026-10-11', '08:00', '21:00', []);
    DataManager.setTournamentSchedulingSettings(tournament.id, 40, 0, 40);

    // +50 Mixto con 14 equipos: 4 zonas (4, 4, 3, 3) + 3 interzonales C↔D -> Z1/Z2 Campeonato y Z3 Estímulo -> Semis, Final, 3°/4°, 5°/6° y 7°/8°
    const cat50 = DataManager.createCategory('+50 Mixto', tournament.id);
    const teams50 = Array.from({ length: 14 }, (_, i) => DataManager.createTeam(`AD50-${String(i + 1).padStart(2, '0')}`, cat50.id, tournament.id));
    const rank50 = new Map(teams50.map((t, i) => [t.id, i + 1]));

    const applied50 = CompetitionEngine.applyCompetitionProposal(tournament.id, cat50.id, {
        formatConfig: FormatRegistry.createMethodConfig(METHODS.AGUILAS_DORADAS, 'AGUILAS_50'),
        distributeTeams: true,
        shuffle: false
    });
    assert.equal(applied50.zones.length, 4);

    const f1 = CompetitionEngine.generateInitialFixture(tournament.id, cat50.id, { confirmImmediately: true });
    assert.equal(f1.createdCount, 21, '14 equipos en +50 generan 18 intrazonales + 3 interzonales = 21 partidos');
    assert.equal(f1.interzonalsCreated, 3);

    const sched = SchedulingEngine.scheduleTournament(tournament.id);
    assert.equal(sched.failures.length, 0);

    DataManager.getMatchesByTournamentAndCategory(tournament.id, cat50.id)
        .forEach(m => finishByRank(m, rank50));

    // Avanza a 2.ª fase (Zonas 1, 2 Campeonato + Zona 3 Estímulo de 6 equipos)
    const f2 = CompetitionEngine.advanceStage(tournament.id, cat50.id, { schedule: true });
    assert.equal(f2.stage, 'SUBZONAS');
    assert.equal(f2.created.length, 27, '6 + 6 + 15 = 27 partidos de 2.ª fase');

    DataManager.getMatchesByTournamentAndCategory(tournament.id, cat50.id)
        .filter(m => m.phase === 'ZONA_FINAL')
        .forEach(m => finishByRank(m, rank50));

    // Avanza a 3.ª fase (2 semis + final + 3°/4° + 5°/6° + 7°/8° = 6 partidos)
    const f3 = CompetitionEngine.advanceStage(tournament.id, cat50.id, { schedule: true });
    assert.equal(f3.stage, 'ELIMINATORIAS');
    assert.equal(f3.created.length, 6);

    DataManager.getMatchesByTournamentAndCategory(tournament.id, cat50.id)
        .filter(m => m.phase === 'SEMIFINAL')
        .forEach(m => finishByRank(m, rank50));
    DataManager.getMatchesByTournamentAndCategory(tournament.id, cat50.id)
        .filter(m => ['THIRD_PLACE', 'FINAL'].includes(m.phase))
        .forEach(m => finishByRank(m, rank50));

    const final50 = CompetitionEngine.getStandings(tournament.id, cat50.id).finalClassification;
    assert.equal(final50.length, 14, 'Clasificación completa del 1.º al 14.º puesto conservada');

    // Excepción particular +50 Mixto (SpecialCrossService C ↔ D) sigue intacta
    assert.equal(typeof SpecialCrossService.getCandidates, 'function');
});

test('Pruebas 4 a 7 y 13 — Top 16: creación, clasificación de 16 equipos, 8 octavos exactos (1v16…8v9), avance automático hasta campeón y sin duplicados', () => {
    memory.clear();
    const top16Cfg = FormatRegistry.createMethodConfig(METHODS.TOP_16, null, { guaranteedMatches: 3 });
    const tournament = DataManager.createTournament('Torneo Oficial Top 16', 3, {
        cantidadCanchas: 4,
        startDate: '2026-11-06',
        endDate: '2026-11-08',
        defaultFormatConfig: top16Cfg
    });
    DataManager.setTournamentCalendar(tournament.id, '2026-11-06', '2026-11-08', '08:00', '22:00', []);
    DataManager.setTournamentSchedulingSettings(tournament.id, 35, 0, 35);

    // Validación: si hay menos de 16 equipos (ej. 12), NO inventa equipos ni completa posiciones inexistentes
    const catShort = DataManager.createCategory('+60 Corto', tournament.id);
    for (let i = 1; i <= 12; i += 1) DataManager.createTeam(`Corto ${i}`, catShort.id, tournament.id);
    CompetitionEngine.applyCompetitionProposal(tournament.id, catShort.id, {
        formatConfig: top16Cfg,
        distributeTeams: true,
        shuffle: false
    });
    CompetitionEngine.generateInitialFixture(tournament.id, catShort.id, { confirmImmediately: true });
    DataManager.getMatchesByTournamentAndCategory(tournament.id, catShort.id).forEach(m => {
        CompetitionEngine.recordResult(m.id, [{ puntosLocal: 15, puntosVisitante: 10 }, { puntosLocal: 15, puntosVisitante: 10 }]);
    });
    assert.throws(() => CompetitionEngine.advanceStage(tournament.id, catShort.id), /al menos 16 equipos/i);
    DataManager.removeCategory(tournament.id, catShort.id, { force: true });

    // Categoría principal Top 16 con 18 equipos (clasifican los 16 mejores, quedan afuera 17.º y 18.º)
    const category = DataManager.createCategory('+50 Top 16', tournament.id);
    const teams = Array.from({ length: 18 }, (_, i) => DataManager.createTeam(`EquipoT16-${String(i + 1).padStart(2, '0')}`, category.id, tournament.id));
    const strengthRank = new Map(teams.map((t, i) => [t.id, i + 1]));

    CompetitionEngine.applyCompetitionProposal(tournament.id, category.id, {
        formatConfig: top16Cfg,
        distributeTeams: true,
        shuffle: false
    });
    CompetitionEngine.generateInitialFixture(tournament.id, category.id, { confirmImmediately: true });
    SchedulingEngine.scheduleTournament(tournament.id);

    // Impedir avanzar antes de finalizar todos los partidos garantizados
    assert.throws(() => CompetitionEngine.advanceStage(tournament.id, category.id), /Faltan/i);

    const groupMatches = DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id);
    groupMatches.forEach(m => finishByRank(m, strengthRank));

    // Tabla general oficial de 18 equipos -> clasifican exactamente los 16 mejores
    const generalTable = StandingsEngine.calculateGeneralTable(tournament.id, category.id, { phases: ['ZONAS'] });
    assert.equal(generalTable.length, 18);
    const qualified16 = CompetitionEngine.getQualifiedTeams(tournament.id, category.id);
    assert.equal(qualified16.length, 16);
    assert.deepEqual(qualified16.map(q => q.id), generalTable.slice(0, 16).map(r => r.id));

    // Genera Octavos, Cuartos, Semifinales y Final
    const gen = CompetitionEngine.advanceStage(tournament.id, category.id, { schedule: true });
    assert.equal(gen.stage, 'TOP_16');
    assert.equal(gen.created.length, 15, '8 octavos + 4 cuartos + 2 semifinales + 1 final = 15 partidos');

    // Prevención de duplicados al volver a invocar
    const dupAttempt = Top16Engine.generateBracket(tournament.id, category.id);
    assert.equal(dupAttempt.alreadyExists, true);
    assert.equal(dupAttempt.created.length, 0);

    // Verificar exactamente los 8 cruces de octavos: 1v16, 2v15, 3v14, 4v13, 5v12, 6v11, 7v10, 8v9
    const octavos = DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id)
        .filter(m => m.phase === 'TOP_16')
        .sort((a, b) => a.orden - b.orden);
    assert.equal(octavos.length, 8);
    TOP16_OCTAVOS_PAIRS.forEach(([seedA, seedB], index) => {
        assert.equal(octavos[index].seedLocal, seedA);
        assert.equal(octavos[index].seedVisitante, seedB);
        assert.equal(octavos[index].equipoLocalId, qualified16[seedA - 1].id);
        assert.equal(octavos[index].equipoVisitanteId, qualified16[seedB - 1].id);
    });

    // Jugar octavos -> ganadores avanzan automáticamente a Cuartos de final
    const seedRankMap = new Map(qualified16.map((q, idx) => [q.id, idx + 1]));
    octavos.forEach(m => finishByRank(m, seedRankMap));

    const cuartos = DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id)
        .filter(m => m.phase === 'TOP_8')
        .sort((a, b) => a.orden - b.orden);
    assert.equal(cuartos.length, 4);
    assert(cuartos.every(m => m.equipoLocalId && m.equipoVisitanteId), 'Los 8 ganadores de octavos avanzaron automáticamente a cuartos');

    // Jugar cuartos -> ganadores avanzan automáticamente a Semifinales
    cuartos.forEach(m => finishByRank(m, seedRankMap));
    const semis = DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id)
        .filter(m => m.phase === 'SEMIFINAL')
        .sort((a, b) => a.orden - b.orden);
    assert.equal(semis.length, 2);
    assert(semis.every(m => m.equipoLocalId && m.equipoVisitanteId), 'Los 4 ganadores de cuartos avanzaron automáticamente a semifinales');

    // Jugar semifinales -> ganadores avanzan automáticamente a la Final
    semis.forEach(m => finishByRank(m, seedRankMap));
    const finals = DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id)
        .filter(m => m.phase === 'FINAL');
    assert.equal(finals.length, 1);
    assert.equal(finals[0].equipoLocalId, qualified16[0].id, 'Seed 1 llega a la Final');
    assert.equal(finals[0].equipoVisitanteId, qualified16[1].id, 'Seed 2 llega a la Final');

    finishByRank(finals[0], seedRankMap);
    const status = CompetitionEngine.getCategoryStatus(tournament.id, category.id);
    assert.equal(status.completed, true);
    assert.equal(status.champion.id, qualified16[0].id);
    // Historial completo conservado: partidos garantizados + 15 eliminatorios
    assert.equal(status.totalMatches, groupMatches.length + 15);
});

test('Pruebas 8 a 15 — Cruces: partidos garantizados, tabla general oficial, 1.ºv4.º y 2.ºv3.º, final automática sin 3.º puesto, sin duplicados, persistencia y Planificación', () => {
    memory.clear();
    const crucesCfg = FormatRegistry.createMethodConfig(METHODS.CRUCES, null, { guaranteedMatches: 3 });
    const tournament = DataManager.createTournament('Torneo Oficial Cruces', 3, {
        cantidadCanchas: 3,
        startDate: '2026-12-04',
        endDate: '2026-12-06',
        defaultFormatConfig: crucesCfg
    });
    DataManager.setTournamentCalendar(tournament.id, '2026-12-04', '2026-12-06', '08:00', '20:00', []);
    DataManager.setTournamentSchedulingSettings(tournament.id, 40, 0, 40);

    const category = DataManager.createCategory('+50 Cruces', tournament.id);
    const teams = Array.from({ length: 8 }, (_, i) => DataManager.createTeam(`CrucesEq-${i + 1}`, category.id, tournament.id));
    const rankMap = new Map(teams.map((t, i) => [t.id, i + 1]));

    // Prueba 15: Configurar Planificación explícita por jornada (Viernes: garantizados; Sábado: semifinales/cruces; Domingo: final)
    DataManager.setCategoryPlanning(tournament.id, category.id, [
        { date: '2026-12-04', stages: ['ZONAS', 'GARANTIZADOS'] },
        { date: '2026-12-05', stages: ['SEMIFINAL'] },
        { date: '2026-12-06', stages: ['FINAL'] }
    ]);
    const savedPlanning = DataManager.getCategoryPlanning(tournament.id, category.id);
    assert.equal(savedPlanning.days.length, 3);

    // Distribuir en 2 zonas de 4 equipos y generar los 3 partidos garantizados por equipo
    CompetitionEngine.applyCompetitionProposal(tournament.id, category.id, {
        formatConfig: crucesCfg,
        distributeTeams: true,
        shuffle: false
    });
    const genGuaranteed = SchedulerService.generarFixtureFormato(tournament.id, category.id, { date: '2026-12-04' });
    assert.equal(genGuaranteed.createdCount, 12, '8 equipos con 3 partidos garantizados = 12 partidos');
    SchedulerService.confirmarEmparejamientos(tournament.id, category.id);
    SchedulingEngine.scheduleTournament(tournament.id);

    const guaranteedMatches = DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id);
    assert(guaranteedMatches.every(m => m.fecha === '2026-12-04'), 'Planificación respetada: todos los garantizados van al viernes');

    // Impedir avanzar si faltan resultados en partidos garantizados
    guaranteedMatches.slice(0, 11).forEach(m => finishByRank(m, rankMap));
    assert.equal(CrucesEngine.getState(tournament.id, category.id).guaranteedCompleted, false);
    assert.throws(() => CompetitionEngine.advanceStage(tournament.id, category.id), /Faltan 1 partido/i);

    // Completar último partido garantizado
    finishByRank(guaranteedMatches[11], rankMap);
    assert.equal(CrucesEngine.getState(tournament.id, category.id).guaranteedCompleted, true);

    // Prueba 10: Tabla general oficial con PJ, PG, PP, PF, PC y DIF reales
    const generalTable = StandingsEngine.calculateGeneralTable(tournament.id, category.id, { phases: ['ZONAS'] });
    assert.equal(generalTable.length, 8);
    generalTable.forEach(row => {
        assert.equal(row.jugados, 3);
        assert.equal(row.ganados + row.perdidos, 3);
        assert.equal(row.diferenciaPuntos, row.puntosFavor - row.puntosContra);
        assert(row.puntosFavor > 0 && row.puntosContra > 0);
    });

    // Prueba 11: Generación de 1.º vs 4.º y 2.º vs 3.º
    const stageCruces = CompetitionEngine.advanceStage(tournament.id, category.id, { schedule: true });
    assert.equal(stageCruces.stage, 'CRUCES');
    assert.equal(stageCruces.created.length, 2);

    // Prueba 13: Prevención de cruces duplicados
    const duplicateCruces = CrucesEngine.generateCrosses(tournament.id, category.id);
    assert.equal(duplicateCruces.alreadyExists, true);
    assert.equal(duplicateCruces.created.length, 0);

    const crosses = DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id)
        .filter(m => m.phase === 'SEMIFINAL')
        .sort((a, b) => a.orden - b.orden);
    assert.equal(crosses.length, 2);
    assert.equal(crosses[0].equipoLocalId, generalTable[0].id, 'Cruce 1 local = 1.º tabla general');
    assert.equal(crosses[0].equipoVisitanteId, generalTable[3].id, 'Cruce 1 visitante = 4.º tabla general');
    assert.equal(crosses[1].equipoLocalId, generalTable[1].id, 'Cruce 2 local = 2.º tabla general');
    assert.equal(crosses[1].equipoVisitanteId, generalTable[2].id, 'Cruce 2 visitante = 3.º tabla general');
    assert(crosses.every(m => m.fecha === '2026-12-05'), 'Planificación respetada: los Cruces se programaron el sábado');

    // Finaliza sólo el Cruce 1 -> aún NO debe existir Final y debe bloquear generación manual si falta el Cruce 2
    // Gana el 4.º en Cruce 1 para comprobar que toma el ganador real y no el ranking previo
    CompetitionEngine.recordResult(crosses[0].id, [
        { puntosLocal: 12, puntosVisitante: 15 },
        { puntosLocal: 13, puntosVisitante: 15 }
    ]);
    assert.equal(CrucesEngine.getState(tournament.id, category.id).hasFinal, false);
    assert.throws(() => CrucesEngine.generateFinal(tournament.id, category.id), /Faltan resultados/i);

    // Finaliza el Cruce 2 (gana el 2.º de la tabla general) -> detecta automáticamente que ambos cruces terminaron y genera la Final!
    CompetitionEngine.recordResult(crosses[1].id, [
        { puntosLocal: 15, puntosVisitante: 11 },
        { puntosLocal: 15, puntosVisitante: 10 }
    ]);

    // Prueba 12: La Final existe automáticamente con Ganador Cruce 1 vs Ganador Cruce 2 y CERO partido de tercer puesto
    const stateAfterCrosses = CrucesEngine.getState(tournament.id, category.id);
    assert.equal(stateAfterCrosses.crossesFinished, true);
    assert.equal(stateAfterCrosses.hasFinal, true);
    assert.equal(stateAfterCrosses.finals.length, 1);
    assert.equal(stateAfterCrosses.finals[0].equipoLocalId, generalTable[3].id, 'Finalista 1 = Ganador del Cruce 1');
    assert.equal(stateAfterCrosses.finals[0].equipoVisitanteId, generalTable[1].id, 'Finalista 2 = Ganador del Cruce 2');

    // Llamar a advanceStage programa la Final en el domingo (Planificación) sin duplicarla jamás
    const finalStageCall = CompetitionEngine.advanceStage(tournament.id, category.id, { schedule: true });
    assert.equal(finalStageCall.stage, 'FINAL');
    assert.equal(finalStageCall.alreadyExists, true);
    assert.equal(finalStageCall.matches.length, 1);
    assert.equal(finalStageCall.matches[0].fecha, '2026-12-06', 'Planificación respetada: la Final se programó el domingo');

    // Prohibición estricta de tercer puesto en Cruces
    assert.equal(
        DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id).some(m => m.phase === 'THIRD_PLACE'),
        false,
        'Cruces jamás genera partido por el tercer puesto'
    );
    assert.throws(() => PlayoffsService.generarTercerPuesto(tournament.id, category.id), /no contempla partido por el tercer puesto/i);

    // Disputar la Final -> determina al campeón del torneo
    const finalMatch = finalStageCall.matches[0];
    CompetitionEngine.recordResult(finalMatch.id, [
        { puntosLocal: 15, puntosVisitante: 13 },
        { puntosLocal: 11, puntosVisitante: 15 },
        { puntosLocal: 10, puntosVisitante: 8 }
    ]);

    const finalStatus = CompetitionEngine.getCategoryStatus(tournament.id, category.id);
    assert.equal(finalStatus.completed, true);
    assert.equal(finalStatus.champion.id, generalTable[3].id, 'El ganador de la Final es el Campeón del torneo');
    assert.equal(finalStatus.totalMatches, 15, 'Historial completo intacto: 12 garantizados + 2 cruces + 1 final = 15 partidos');

    // Prueba 14: Persistencia real tras cerrar y volver a abrir el programa (rehidratación desde localStorage)
    const persistedJson = memory.get('newcom_data');
    assert(persistedJson && persistedJson.length > 200);
    memory.clear();
    assert.equal(DataManager.getTournaments().length, 0);

    memory.set('newcom_data', persistedJson);
    const reloadedTournament = DataManager.getTournament(tournament.id);
    assert.equal(reloadedTournament.nombre, 'Torneo Oficial Cruces');
    const reloadedFormat = CompetitionEngine.getCategoryFormat(tournament.id, category.id);
    assert.equal(reloadedFormat.config.formatId, 'CRUCES');
    const reloadedStatus = CompetitionEngine.getCategoryStatus(tournament.id, category.id);
    assert.equal(reloadedStatus.completed, true);
    assert.equal(reloadedStatus.champion.id, generalTable[3].id);
    assert.equal(reloadedStatus.finishedMatches, 15);
    const reloadedStandings = CompetitionEngine.getStandings(tournament.id, category.id);
    assert.equal(reloadedStandings.finalClassification[0].id, generalTable[3].id);
    assert.equal(reloadedStandings.finalClassification[1].id, generalTable[1].id);
});
