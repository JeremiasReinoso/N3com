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
    ZoneDistributionEngine,
    ReclassificationEngine,
    CourtDistributionEngine
} = await import('../js/engine/index.js');
const { LogisticsService, fixtureCompare } = await import('../js/services/logistics.js');
const { fixtureRows } = await import('../js/services/fixturePdf.js');
const { PrintService } = await import('../js/services/printService.js');
const { PHASE_LABELS } = await import('../js/views/scheduleView.js');

const decodeLatin1 = bytes => new TextDecoder('latin1').decode(bytes);
const minutes = hhmm => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

const assertValidPdf = pdfText => {
    assert(pdfText.startsWith('%PDF-1.4'), 'Debe ser un documento PDF-1.4 válido.');
    const start = Number(pdfText.slice(pdfText.lastIndexOf('startxref') + 9, pdfText.indexOf('%%EOF')).trim());
    assert.equal(pdfText.slice(start, start + 4), 'xref', 'Tabla xref válida.');
};

const deterministicSetResult = index => (
    index % 3 === 0
        ? [{ puntosLocal: 15, puntosVisitante: 10 }, { puntosLocal: 15, puntosVisitante: 12 }]
        : (index % 3 === 1
            ? [{ puntosLocal: 15, puntosVisitante: 13 }, { puntosLocal: 11, puntosVisitante: 15 }, { puntosLocal: 10, puntosVisitante: 7 }]
            : [{ puntosLocal: 10, puntosVisitante: 15 }, { puntosLocal: 12, puntosVisitante: 15 }])
);

test('Modelo +50 (referencia Águilas Doradas: 14 equipos): 4 zonas (4,4,3,3) + interzonal C-D -> Z1/Z2/Z3 -> Semis, Final y puestos 1.º al 14.º', () => {
    memory.clear();
    const tournament = DataManager.createTournament('Águilas Doradas Nacional', 3);
    const category = DataManager.createCategory('+50 Mixto', tournament.id);
    for (let i = 1; i <= 14; i += 1) {
        DataManager.createTeam(`Equipo 50-${String(i).padStart(2, '0')}`, category.id, tournament.id);
    }

    const format = {
        formatId: 'ZONAS_SUBZONAS',
        presetKey: 'AGUILAS_50',
        groupMode: 'round_robin',
        subZoneScheme: 'campeonato_estimulo_4z',
        thirdPlace: true,
        placementCrosses: true,
        autoInterzonals: true
    };

    const proposal = CompetitionEngine.buildCompetitionProposal(tournament.id, category.id, format);
    assert.deepEqual(proposal.proposedZones.map(z => z.size), [4, 4, 3, 3], 'Debe proponer Zonas A y B de 4, C y D de 3.');
    assert.equal(proposal.proposedInterzonalCount, 3, 'Debe proponer 3 cruces interzonales entre Zona C y Zona D.');

    const applied = CompetitionEngine.applyCompetitionProposal(tournament.id, category.id, {
        formatConfig: format,
        distributeTeams: true,
        shuffle: false
    });
    assert.equal(applied.zones.length, 4);
    assert.equal(applied.assignedTeams, 14);

    // Fase 1: Viernes (6 + 6 + 3 + 3 + 3 interzonales = 21 partidos -> 3 partidos exactos por cada uno de los 14 equipos)
    const p1 = CompetitionEngine.generateInitialFixture(tournament.id, category.id, { confirmImmediately: true });
    assert.equal(p1.createdCount, 21, 'Fase 1 debe generar 21 encuentros (18 intrazonales + 3 interzonales C-D).');
    assert.equal(p1.interzonalsCreated, 3);

    const teams = DataManager.getTeamsByTournamentAndCategory(tournament.id, category.id);
    teams.forEach(team => {
        const count = p1.created.filter(m => m.equipoLocalId === team.id || m.equipoVisitanteId === team.id).length;
        assert.equal(count, 3, `${team.nombre} debe disputar exactamente 3 encuentros en Fase 1.`);
    });

    p1.created.forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));

    // Fase 2: Sábado (Z1 Campeonato: 4 eq, Z2 Campeonato: 4 eq, Z3 Estímulo: 6 eq -> 6 + 6 + 15 = 27 partidos)
    const p2 = CompetitionEngine.advanceStage(tournament.id, category.id);
    assert.equal(p2.stage, 'SUBZONAS');
    assert.equal(p2.groups.length, 3);
    assert.deepEqual(p2.groups.map(g => g.teams.length), [4, 4, 6]);
    assert.equal(p2.created.length, 27);

    // Verifica composición exacta de Z1 [1A,1B,2C,2D] y Z2 [1C,1D,2A,2B]
    const zoneTables = CompetitionEngine.getStandings(tournament.id, category.id).byZone;
    assert.deepEqual(
        p2.groups[0].teams.map(t => t.id),
        [zoneTables[0].standings[0].id, zoneTables[1].standings[0].id, zoneTables[2].standings[1].id, zoneTables[3].standings[1].id]
    );
    assert.deepEqual(
        p2.groups[1].teams.map(t => t.id),
        [zoneTables[2].standings[0].id, zoneTables[3].standings[0].id, zoneTables[0].standings[1].id, zoneTables[1].standings[1].id]
    );

    p2.created.forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));

    // Fase 3: Domingo (Semi 1, Semi 2, Final, 3.º/4.º, 5.º/6.º, 7.º/8.º = 6 partidos; Z3 sin partidos adicionales)
    const p3 = CompetitionEngine.advanceStage(tournament.id, category.id);
    assert.equal(p3.stage, 'ELIMINATORIAS');
    assert.equal(p3.created.length, 6, 'Deben crearse 2 semis + Final + 3°/4° + 5°/6° + 7°/8°, sin partidos extra para Zona 3.');

    const semis = p3.created.filter(m => m.phase === 'SEMIFINAL');
    semis.forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));

    const closing = DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id)
        .filter(m => ['FINAL', 'THIRD_PLACE'].includes(m.phase));
    assert.equal(closing.length, 4);
    closing.forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));

    const standings = CompetitionEngine.getStandings(tournament.id, category.id);
    assert.equal(standings.finalClassification.length, 14, 'Clasificación final completa del 1.º al 14.º.');
    assert.equal(new Set(standings.finalClassification.map(r => r.id)).size, 14);
    const z3Table = standings.subZones.find(s => s.code === 'Z3').standings;
    assert.deepEqual(
        standings.finalClassification.slice(8).map(r => r.id),
        z3Table.map(r => r.id),
        'Los puestos 9.º al 14.º deben definirse exactamente por la tabla de la Zona 3.'
    );
});

test('Modelo +60 (referencia Águilas Doradas: 18 equipos): 3 zonas de 6 -> 6 Triangulares (Z1..Z6) -> Cruces solo Z1/Z2 y Z3..Z6 directos por tabla', () => {
    memory.clear();
    const tournament = DataManager.createTournament('Águilas Doradas +60', 5);
    const category = DataManager.createCategory('+60 Mixto', tournament.id);
    for (let i = 1; i <= 18; i += 1) {
        DataManager.createTeam(`Equipo 60-${String(i).padStart(2, '0')}`, category.id, tournament.id);
    }

    const format = {
        formatId: 'ZONAS_SUBZONAS',
        presetKey: 'AGUILAS_60',
        groupMode: 'round_robin',
        subZoneScheme: 'triangulares_3z',
        thirdPlace: true,
        placementCrosses: true
    };

    const proposal = CompetitionEngine.buildCompetitionProposal(tournament.id, category.id, format);
    assert.deepEqual(proposal.proposedZones.map(z => z.size), [6, 6, 6]);
    CompetitionEngine.applyCompetitionProposal(tournament.id, category.id, { formatConfig: format, shuffle: false });

    // Fase 1: 3 zonas de 6 = 45 partidos (5 por equipo)
    const p1 = CompetitionEngine.generateInitialFixture(tournament.id, category.id, { confirmImmediately: true });
    assert.equal(p1.createdCount, 45);
    p1.created.forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));

    // Fase 2: 6 triangulares (Z1..Z6 de 3 equipos = 18 partidos)
    const p2 = CompetitionEngine.advanceStage(tournament.id, category.id);
    assert.equal(p2.groups.length, 6);
    assert.deepEqual(p2.groups.map(g => g.teams.length), [3, 3, 3, 3, 3, 3]);
    assert.equal(p2.created.length, 18);

    const zTables = CompetitionEngine.getStandings(tournament.id, category.id).byZone;
    assert.deepEqual(p2.groups[0].teams.map(t => t.id), [zTables[0].standings[0].id, zTables[1].standings[1].id, zTables[2].standings[0].id], 'Z1: 1A, 2B, 1C');
    assert.deepEqual(p2.groups[1].teams.map(t => t.id), [zTables[0].standings[1].id, zTables[1].standings[0].id, zTables[2].standings[1].id], 'Z2: 2A, 1B, 2C');

    p2.created.forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));

    // Definiciones: SOLO Z1 y Z2 juegan Semis, Final, 3°/4° y 5°/6° (5 partidos en total; Z3..Z6 NO generan partidos extra)
    const p3 = CompetitionEngine.advanceStage(tournament.id, category.id);
    assert.equal(p3.created.length, 5, 'Solo 2 semis + Final + 3°/4° + 5°/6°; cero partidos extra para Zonas 3 a 6.');
    assert(!p3.created.some(m => m.placementRank === 7), 'En triangulares de 3 equipos no existe cruce por 7.º/8.º puesto.');

    p3.created.filter(m => m.phase === 'SEMIFINAL').forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));
    DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id)
        .filter(m => ['FINAL', 'THIRD_PLACE'].includes(m.phase))
        .forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));

    const standings = CompetitionEngine.getStandings(tournament.id, category.id);
    assert.equal(standings.finalClassification.length, 18);
    const directFromTriangulars = standings.subZones
        .filter(s => ['Z3', 'Z4', 'Z5', 'Z6'].includes(s.code))
        .flatMap(s => s.standings.map(r => r.id));
    assert.deepEqual(standings.finalClassification.slice(6).map(r => r.id), directFromTriangulars, 'Puestos 7.º al 18.º definidos directamente por tablas de Zonas 3 a 6.');
});

test('Modelo +68 con 8 equipos y con 7 equipos: Zona Única todos contra todos -> Semifinales (1v4, 2v3), Final, 3.º/4.º y resto por tabla', () => {
    for (const teamCount of [8, 7]) {
        memory.clear();
        const tournament = DataManager.createTournament(`Águilas +68 (${teamCount})`, teamCount - 1);
        const category = DataManager.createCategory('+68 Mixto', tournament.id);
        for (let i = 1; i <= teamCount; i += 1) {
            DataManager.createTeam(`Equipo 68-${i}`, category.id, tournament.id);
        }

        const format = {
            formatId: 'TODOS_CONTRA_TODOS',
            presetKey: 'AGUILAS_68',
            vueltas: 1,
            includePlayoffs: true,
            qualifiersTotal: 4,
            thirdPlace: true
        };
        CompetitionEngine.applyCompetitionProposal(tournament.id, category.id, { formatConfig: format });

        const expectedLeagueMatches = (teamCount * (teamCount - 1)) / 2;
        const p1 = CompetitionEngine.generateInitialFixture(tournament.id, category.id, { confirmImmediately: true });
        assert.equal(p1.createdCount, expectedLeagueMatches, `Con ${teamCount} equipos deben crearse ${expectedLeagueMatches} partidos reales (sin partidos ficticios).`);
        p1.created.forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));

        const generalBeforeKo = CompetitionEngine.getStandings(tournament.id, category.id).general;
        const ko = CompetitionEngine.advanceStage(tournament.id, category.id);
        assert.equal(ko.created.length, 4, 'Deben generarse exactamente 2 semifinales, tercer puesto y gran final (sin partidos para 5.º+).');

        const semis = ko.created.filter(m => m.phase === 'SEMIFINAL');
        assert.equal(semis.length, 2);
        // Verifica 1.º vs 4.º y 2.º vs 3.º
        const semiPairs = semis.map(m => [m.equipoLocalId, m.equipoVisitanteId].sort().join(':')).sort();
        const expectedPairs = [
            [generalBeforeKo[0].id, generalBeforeKo[3].id].sort().join(':'),
            [generalBeforeKo[1].id, generalBeforeKo[2].id].sort().join(':')
        ].sort();
        assert.deepEqual(semiPairs, expectedPairs, 'Semifinales deben enfrentar 1.º vs 4.º y 2.º vs 3.º.');

        semis.forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));
        DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id)
            .filter(m => ['FINAL', 'THIRD_PLACE'].includes(m.phase))
            .forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));

        const finalTable = CompetitionEngine.getStandings(tournament.id, category.id).finalClassification;
        assert.equal(finalTable.length, teamCount);
        assert.deepEqual(
            finalTable.slice(4).map(r => r.id),
            generalBeforeKo.slice(4).map(r => r.id),
            `Los equipos del 5.º al ${teamCount}.º puesto conservan sus posiciones de la Tabla General.`
        );
    }
});

test('Adaptación automática obligatoria para cantidades variables (5, 6, 7, 9, 10, 12, 13, 16, 20 equipos) sin equipos huérfanos ni partidos ficticios', () => {
    const countsToTest = [5, 6, 7, 9, 10, 12, 13, 16, 20];

    for (const count of countsToTest) {
        for (const presetKey of ['AGUILAS_50', 'AGUILAS_60']) {
            memory.clear();
            const tournament = DataManager.createTournament(`Adaptativo ${presetKey} N=${count}`, 2);
            const category = DataManager.createCategory(`Cat ${count}`, tournament.id);
            for (let i = 1; i <= count; i += 1) {
                DataManager.createTeam(`Club ${i}`, category.id, tournament.id);
            }

            const baseFormat = {
                formatId: 'ZONAS_SUBZONAS',
                presetKey,
                groupMode: 'round_robin',
                subZoneScheme: presetKey === 'AGUILAS_50' ? 'campeonato_estimulo_4z' : 'triangulares_3z',
                thirdPlace: true,
                placementCrosses: true,
                autoInterzonals: true
            };

            const applied = CompetitionEngine.applyCompetitionProposal(tournament.id, category.id, {
                formatConfig: baseFormat,
                distributeTeams: true,
                shuffle: false
            });

            if (applied.zones.length > 0) {
                const sizes = applied.zones.map(z => DataManager.getTeamsByTournamentAndCategory(tournament.id, category.id).filter(t => t.zonaId === z.id).length);
                assert(Math.max(...sizes) - Math.min(...sizes) <= 1, `Zonas desbalanceadas para N=${count}: ${sizes}`);
                assert(sizes.every(s => s >= 2), `Ninguna zona puede tener menos de 2 equipos (N=${count}): ${sizes}`);
            }

            const p1 = CompetitionEngine.generateInitialFixture(tournament.id, category.id, { confirmImmediately: true });
            assert(p1.createdCount > 0);
            p1.created.forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));

            const p2 = CompetitionEngine.advanceStage(tournament.id, category.id);
            if (p2.stage === 'SUBZONAS') {
                // Verifica que los N equipos participen en las sub-zonas cuando N >= 6 (incluyendo N=16 en 3 zonas [6,5,5]!)
                const subZoneTeamIds = p2.groups.flatMap(g => g.teams.map(t => t.id));
                assert.equal(new Set(subZoneTeamIds).size, subZoneTeamIds.length, 'Sin equipos duplicados en sub-zonas.');
                assert.equal(subZoneTeamIds.length, count, `Todos los ${count} equipos deben tener sub-zona en 2.ª fase (${presetKey}).`);
                p2.created.forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));

                const p3 = CompetitionEngine.advanceStage(tournament.id, category.id);
                p3.created.filter(m => m.phase === 'SEMIFINAL').forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));
            } else {
                p2.created.filter(m => m.phase === 'SEMIFINAL').forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));
            }

            DataManager.getMatchesByTournamentAndCategory(tournament.id, category.id)
                .filter(m => ['FINAL', 'THIRD_PLACE'].includes(m.phase) && m.estado !== 'finalizado')
                .forEach((m, idx) => CompetitionEngine.recordResult(m.id, deterministicSetResult(idx)));

            const finalStanding = CompetitionEngine.getStandings(tournament.id, category.id).finalClassification;
            assert.equal(finalStanding.length, count, `Clasificación final completa para ${count} equipos en ${presetKey}.`);
        }
    }
});

test('Motor Inteligente de Fixture: solver reordena callejones sin salida, respeta días/categorías, evita consecutivos y reparte 23 partidos en 4 canchas (6,6,6,5)', () => {
    memory.clear();

    // 1. Prueba del Solver con Reordenamiento (caso donde un algoritmo codicioso quedaría bloqueado)
    {
        const tSolver = DataManager.createTournament('Solver Backtracking', 1);
        DataManager.setTournamentCalendar(tSolver.id, '2026-10-09', '2026-10-09', '08:00', '10:00', []); // Exactamente 4 bloques de 30 min en 1 cancha
        DataManager.setTournamentCourts(tSolver.id, [{ id: 'c1', name: 'Cancha 1' }]);
        DataManager.setTournamentSchedulingSettings(tSolver.id, 30, 0, 30);

        const cat = DataManager.createCategory('+50 Mixto', tSolver.id);
        const zone = DataManager.createZone('Zona A', cat.id, tSolver.id);
        const [aguilas, b, c, d, e, f, g] = ['Águilas Doradas', 'Club B', 'Club C', 'Club D', 'Club E', 'Club F', 'Club G'].map(name => {
            const team = DataManager.createTeam(name, cat.id, tSolver.id);
            DataManager.assignTeamToZone(team.id, zone.id);
            return team;
        });

        // Si se asignaran en orden 1..4 codiciosamente: 08:00 C-D, 08:30 E-F, 09:00 Águilas-B -> 09:30 Águilas-G fallaría por consecutivo!
        // El solver inteligente debe reordenar ubicando los 4 encuentros sin eliminar ninguno y sin consecutivos.
        const added = DataManager.addMatches([
            { torneoId: tSolver.id, categoriaId: cat.id, zonaId: zone.id, phase: 'ZONAS', equipoLocalId: c.id, equipoVisitanteId: d.id, orden: 1, estado: 'pendiente', confirmado: true },
            { torneoId: tSolver.id, categoriaId: cat.id, zonaId: zone.id, phase: 'ZONAS', equipoLocalId: e.id, equipoVisitanteId: f.id, orden: 2, estado: 'pendiente', confirmado: true },
            { torneoId: tSolver.id, categoriaId: cat.id, zonaId: zone.id, phase: 'ZONAS', equipoLocalId: aguilas.id, equipoVisitanteId: b.id, orden: 3, estado: 'pendiente', confirmado: true },
            { torneoId: tSolver.id, categoriaId: cat.id, zonaId: zone.id, phase: 'ZONAS', equipoLocalId: aguilas.id, equipoVisitanteId: g.id, orden: 4, estado: 'pendiente', confirmado: true }
        ]);

        const res = LogisticsService.programTournament(tSolver.id);
        assert.equal(res.failures.length, 0, `El solver debía resolver el bloqueo reordenando: ${JSON.stringify(res.failures)}`);
        assert.equal(res.scheduled, 4);
        assert.equal(LogisticsService.getConflicts(tSolver.id).length, 0);

        const agMatches = LogisticsService.getTournamentMatches(tSolver.id)
            .filter(m => m.equipoLocalId === aguilas.id || m.equipoVisitanteId === aguilas.id)
            .sort(fixtureCompare);
        assert.equal(agMatches.length, 2);
        assert(minutes(agMatches[1].hora) - minutes(agMatches[0].hora) >= 60, 'Águilas Doradas debe tener al menos un partido intermedio.');
        assert.equal(LogisticsService.getTournamentMatches(tSolver.id).length, added.length, 'Integridad total de partidos.');
    }

    // 2. Prueba de 23 partidos en 4 canchas -> distribución automática 6, 6, 6, 5 + Matriz de Días/Categorías + Baja de cancha
    {
        const t23 = DataManager.createTournament('Distribución 23 en 4', 1);
        DataManager.setTournamentCalendar(t23.id, '2026-10-09', '2026-10-10', '08:00', '16:00', []);
        DataManager.setTournamentCourts(t23.id, [
            { id: 'c1', name: 'Cancha 1' },
            { id: 'c2', name: 'Cancha 2' },
            { id: 'c3', name: 'Cancha 3' },
            { id: 'c4', name: 'Cancha 4' }
        ]);
        DataManager.setTournamentSchedulingSettings(t23.id, 30, 0, 30);

        const [cat50, cat60, cat68] = DataManager.createCategories(['+50 Mixto', '+60 Mixto', '+68 Mixto'], t23.id);

        // Matriz de días: Viernes (2026-10-09) solo +50 y +60; Sábado (2026-10-10) solo +68!
        DataManager.setTournamentDayCategories(t23.id, {
            '2026-10-09': [cat50.id, cat60.id],
            '2026-10-10': [cat68.id]
        });

        const createIndependentMatches = (cat, count) => {
            const z = DataManager.createZone('Zona A', cat.id, t23.id);
            const list = [];
            for (let i = 0; i < count; i += 1) {
                const tA = DataManager.createTeam(`${cat.nombre} L${i}`, cat.id, t23.id);
                const tB = DataManager.createTeam(`${cat.nombre} V${i}`, cat.id, t23.id);
                DataManager.assignTeamToZone(tA.id, z.id);
                DataManager.assignTeamToZone(tB.id, z.id);
                list.push({
                    torneoId: t23.id,
                    categoriaId: cat.id,
                    zonaId: z.id,
                    phase: 'ZONAS',
                    equipoLocalId: tA.id,
                    equipoVisitanteId: tB.id,
                    orden: i + 1,
                    estado: 'pendiente',
                    confirmado: true
                });
            }
            return DataManager.addMatches(list);
        };

        createIndependentMatches(cat50, 9);
        createIndependentMatches(cat60, 8);
        createIndependentMatches(cat68, 6); // Total = 23 partidos

        const prog = LogisticsService.programTournament(t23.id);
        assert.equal(prog.failures.length, 0);
        assert.equal(prog.scheduled, 23);

        const summary = LogisticsService.getCourtDistributionSummary(t23.id);
        assert.deepEqual(
            summary.courts.map(c => c.assigned).sort((a, b) => b - a),
            [6, 6, 6, 5],
            `23 partidos en 4 canchas deben repartirse 6, 6, 6, 5; obtenido: ${JSON.stringify(summary.courts)}`
        );

        // Verifica respeto estricto de días configurados
        const allScheduled = LogisticsService.getTournamentMatches(t23.id);
        assert(allScheduled.filter(m => m.categoriaId === cat68.id).every(m => m.fecha === '2026-10-10'), '+68 solo debe jugar el sábado.');
        assert(allScheduled.filter(m => m.categoriaId !== cat68.id).every(m => m.fecha === '2026-10-09'), '+50 y +60 solo deben jugar el viernes.');

        // Verifica que el viernes +50 y +60 estén intercaladas y no agrupadas en bloque
        const fridayBySlot = Map.groupBy(allScheduled.filter(m => m.fecha === '2026-10-09'), m => m.hora);
        const fullSlots = [...fridayBySlot.values()].filter(list => list.length === 4);
        assert(fullSlots.length >= 3);
        fullSlots.forEach(list => assert.equal(new Set(list.map(m => m.categoriaId)).size, 2, 'Cada bloque lleno debe mezclar +50 y +60.'));

        // Si Cancha 4 deja de estar disponible, reorganiza automáticamente en 8, 8, 7 entre Canchas 1..3
        DataManager.setTournamentCourts(t23.id, [
            { id: 'c1', name: 'Cancha 1', active: true },
            { id: 'c2', name: 'Cancha 2', active: true },
            { id: 'c3', name: 'Cancha 3', active: true },
            { id: 'c4', name: 'Cancha 4', active: false }
        ]);
        const reorg = LogisticsService.reorganizeFixture(t23.id);
        assert.equal(reorg.failures.length, 0);
        const afterDisable = LogisticsService.getCourtDistributionSummary(t23.id);
        assert.equal(afterDisable.courts.find(c => c.courtId === 'c4').assigned, 0, 'Cancha inactiva no debe recibir partidos pendientes.');
        assert.deepEqual(
            afterDisable.courts.filter(c => c.active).map(c => c.assigned).sort((a, b) => b - a),
            [8, 8, 7],
            'Al deshabilitar 1 cancha, los 23 partidos se reparten 8, 8, 7 entre las 3 activas.'
        );
    }
});

test('Impresión A4 (PDF completo, por cancha, por categoría, por jornada y por zona) y Persistencia completa', () => {
    memory.clear();
    const tournament = DataManager.createTournament('Copa Sur Impresión y Persistencia', 3, {
        organizacion: 'Asociación Patagónica de Newcom'
    });
    DataManager.setTournamentCalendar(tournament.id, '2026-10-09', '2026-10-10', '08:00', '18:00', []);
    DataManager.setTournamentCourts(tournament.id, [
        { id: 'c1', name: 'Cancha 1' },
        { id: 'c2', name: 'Cancha 2' }
    ]);
    DataManager.setTournamentSchedulingSettings(tournament.id, 30, 0, 30);

    const [cat50, cat60] = DataManager.createCategories(['+50 Mixto', '+60 Mixto'], tournament.id);
    // Genera suficientes equipos para probar paginación multipágina A4 (> 20 partidos en un día)
    [cat50, cat60].forEach(cat => {
        for (let i = 1; i <= 8; i += 1) DataManager.createTeam(`${cat.nombre} Eq${i}`, cat.id, tournament.id);
        CompetitionEngine.applyCompetitionProposal(tournament.id, cat.id, {
            formatConfig: { formatId: 'ZONAS_ELIMINATORIAS', groupMode: 'round_robin', qualificationMode: 'per_zone', qualifiersPerZone: 2 },
            distributeTeams: true,
            shuffle: false
        });
        CompetitionEngine.generateInitialFixture(tournament.id, cat.id, { confirmImmediately: true });
    });

    const prog = LogisticsService.programTournament(tournament.id);
    assert.equal(prog.failures.length, 0);

    const ctx = PrintService.collectTournamentPrintContext(tournament.id, PHASE_LABELS);
    assert.equal(ctx.rows.length, 24);

    // 1. PDF Completo multipágina A4
    const fullPages = PrintService.buildPrintablePages(tournament, ctx.rows, { mode: 'full', showTime: true });
    assert(fullPages.length >= 2, '24 partidos en una jornada deben paginarse en al menos 2 hojas A4 legibles sin cortar filas.');
    assert.equal(fullPages.reduce((sum, p) => sum + p.rows.length, 0), 24, 'La paginación A4 debe conservar los 24 partidos exactos.');
    const fullPdf = decodeLatin1(PrintService.buildScheduleSheetPdf(tournament, ctx.rows, { mode: 'full', showTime: true }));
    assertValidPdf(fullPdf);
    assert(fullPdf.includes('Página 1 de') && fullPdf.includes('Página 2 de'));

    // 2. PDF por Cancha
    const courtPdf = decodeLatin1(PrintService.buildScheduleSheetPdf(tournament, ctx.rows, { mode: 'court', filterValue: 'Cancha 1', showTime: true }));
    assertValidPdf(courtPdf);
    assert(courtPdf.includes('Planilla de Cancha 1'));

    // 3. PDF por Categoría
    const catPdf = decodeLatin1(PrintService.buildScheduleSheetPdf(tournament, ctx.rows, { mode: 'category', filterValue: cat50.id, showTime: true }));
    assertValidPdf(catPdf);
    assert(catPdf.includes('+50 Mixto'));
    assert(!catPdf.includes('+60 Mixto Eq1'), 'El PDF de +50 Mixto no debe incluir equipos de +60 Mixto.');

    // 4. PDF por Jornada
    const dayPdf = decodeLatin1(PrintService.buildScheduleSheetPdf(tournament, ctx.rows, { mode: 'day', filterValue: '2026-10-09', showTime: true }));
    assertValidPdf(dayPdf);
    assert(dayPdf.includes('Viernes 09 de octubre de 2026'));

    // 5. PDF por Zona
    const firstZone = ctx.zones[0];
    const zonePdf = decodeLatin1(PrintService.buildScheduleSheetPdf(tournament, ctx.rows, { mode: 'zone', filterValue: firstZone.value, showTime: true }));
    assertValidPdf(zonePdf);

    // 6. Persistencia: guardar, exportar respaldo, limpiar memoria, restaurar y verificar integridad
    const backup = DataManager.exportBackupSnapshot(tournament.id);
    const rawSaved = memory.get('newcom_data');
    assert(rawSaved && rawSaved.length > 100);

    memory.clear();
    assert.equal(DataManager.getTournaments().length, 0);

    DataManager.importBackupSnapshot(backup, { mode: 'replace' });
    assert.equal(DataManager.getTournaments().length, 1);
    assert.equal(DataManager.getCategoriesByTournament(tournament.id).length, 2);
    assert.equal(LogisticsService.getTournamentMatches(tournament.id).length, 24);
    assert.equal(LogisticsService.getConflicts(tournament.id).length, 0, 'Al reabrir el torneo persistido no debe haber conflictos ni pérdida de horarios/canchas.');
});
