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
    SchedulingEngine,
    ValidationEngine
} = await import('../js/engine/index.js');
const { fixtureRows, buildFixturePdf, buildFixtureXlsx } = await import('../js/services/fixturePdf.js');
const { buildStandingsPdf, buildStandingsCsv, buildResultsPdf, buildResultsCsv } = await import('../js/services/reportsExport.js');

const decode = bytes => new TextDecoder('latin1').decode(bytes);
const assertValidPdf = bytes => {
    const pdf = decode(bytes);
    assert(pdf.startsWith('%PDF-1.4'));
    const start = Number(pdf.slice(pdf.lastIndexOf('startxref') + 9, pdf.indexOf('%%EOF')).trim());
    assert.equal(pdf.slice(start, start + 4), 'xref');
    const entries = pdf.slice(start).split('trailer')[0].split('\n').slice(2).filter(line => /^\d{10} \d{5} n/.test(line));
    assert(entries.length > 0);
    entries.forEach((entry, index) => {
        const offset = Number(entry.slice(0, 10));
        const expected = `${index + 1} 0 obj`;
        assert.equal(pdf.slice(offset, offset + expected.length), expected);
    });
    return pdf;
};

const scoreWin = (a = 15, b = 12, c = 15, d = 5) => [
    { puntosLocal: a, puntosVisitante: b },
    { puntosLocal: c, puntosVisitante: d }
];

test('QA integral: torneo multicategoría con los 3 métodos oficiales compartiendo 3 canchas, descansos y exportaciones', () => {
    memory.clear();
    const tournament = DataManager.createTournament('Abierto Nacional Newcom', 2, {
        organizacion: 'Federación Argentina de Newcom',
        cantidadCanchas: 3,
        startDate: '2026-11-10',
        endDate: '2026-11-13',
        branding: { brandName: 'FAN Oficial' }
    });
    DataManager.setTournamentSchedulingSettings(tournament.id, 30, 5, 30);

    const [catAguilas50, catAguilas68, catTop16, catCruces] = DataManager.createCategories(
        ['+50 Mixto', '+68 Femenino', '+40 Mixto', '+60 Mixto'],
        tournament.id
    );
    DataManager.setCategoryRestBlocks(tournament.id, catAguilas50.id, 0);
    DataManager.setCategoryRestBlocks(tournament.id, catAguilas68.id, 1);
    DataManager.setCategoryRestBlocks(tournament.id, catTop16.id, 0);
    DataManager.setCategoryRestBlocks(tournament.id, catCruces.id, 1);

    // 1. Águilas Doradas (+50 con 8 equipos en 2 zonas)
    for (let i = 1; i <= 8; i += 1) DataManager.createTeam(`A${i}`, catAguilas50.id, tournament.id);
    CompetitionEngine.applyCompetitionProposal(tournament.id, catAguilas50.id, {
        formatConfig: FormatRegistry.createMethodConfig(METHODS.AGUILAS_DORADAS, 'AGUILAS_50'),
        distributeTeams: true,
        shuffle: false
    });

    // 2. Águilas Doradas (+68 Zona única con 5 equipos impar)
    for (let i = 1; i <= 5; i += 1) DataManager.createTeam(`B${i}`, catAguilas68.id, tournament.id);
    CompetitionEngine.setCategoryFormat(
        tournament.id,
        catAguilas68.id,
        FormatRegistry.createMethodConfig(METHODS.AGUILAS_DORADAS, 'AGUILAS_68')
    );

    // 3. Top 16 (16 equipos en 4 zonas de 4, 2 partidos garantizados)
    for (let i = 1; i <= 16; i += 1) DataManager.createTeam(`T${i}`, catTop16.id, tournament.id);
    CompetitionEngine.applyCompetitionProposal(tournament.id, catTop16.id, {
        formatConfig: FormatRegistry.createMethodConfig(METHODS.TOP_16, null, { guaranteedMatches: 2 }),
        distributeTeams: true,
        shuffle: false
    });

    // 4. Cruces (6 equipos en 2 zonas de 3, 2 partidos garantizados)
    for (let i = 1; i <= 6; i += 1) DataManager.createTeam(`C${i}`, catCruces.id, tournament.id);
    CompetitionEngine.applyCompetitionProposal(tournament.id, catCruces.id, {
        formatConfig: FormatRegistry.createMethodConfig(METHODS.CRUCES, null, { guaranteedMatches: 2 }),
        distributeTeams: true,
        shuffle: false
    });

    [catAguilas50, catAguilas68, catTop16, catCruces].forEach(cat => {
        CompetitionEngine.generateInitialFixture(tournament.id, cat.id, { confirmImmediately: true });
        const matches = DataManager.getMatchesByTournamentAndCategory(tournament.id, cat.id);
        const teams = DataManager.getTeamsByTournamentAndCategory(tournament.id, cat.id);
        assert.equal(ValidationEngine.validateFixtureIntegrity(matches, teams, { allowReplays: true }).valid, true);
    });

    const scheduled = SchedulingEngine.scheduleTournament(tournament.id);
    assert.equal(scheduled.failures.length, 0);
    assert.equal(SchedulingEngine.getConflicts(tournament.id).length, 0);

    // Verificar exactamente cero colisiones de cancha y equipo en todo el torneo
    const allScheduled = SchedulingEngine.getGeneralFixture(tournament.id);
    assert(allScheduled.length >= 40);
    allScheduled.forEach((m, i) => allScheduled.slice(i + 1).forEach(o => {
        if (m.fecha !== o.fecha || m.hora !== o.hora) return;
        assert.notEqual(m.courtId, o.courtId, 'Nunca dos partidos en la misma cancha y horario');
        const leftTeams = [m.equipoLocalId, m.equipoVisitanteId].filter(Boolean);
        const rightTeams = [o.equipoLocalId, o.equipoVisitanteId].filter(Boolean);
        assert(!leftTeams.some(id => rightTeams.includes(id)), 'Nunca un equipo en dos partidos simultáneos');
    }));

    // Reprogramación manual en conflicto rechaza
    const target = allScheduled[0];
    const simultaneous = allScheduled.find(m => m.id !== target.id && m.fecha === target.fecha && m.hora === target.hora);
    assert(simultaneous);
    assert.throws(() => SchedulingEngine.rescheduleMatch(tournament.id, simultaneous.id, { courtId: target.courtId }), /ocupada/i);

    // Cargar resultados reales de sets (15-12, 15-5 -> PF 30, PC 17, DIF +13) y verificar exportaciones
    const catBMatches = DataManager.getMatchesByTournamentAndCategory(tournament.id, catAguilas68.id);
    catBMatches.forEach(m => CompetitionEngine.recordResult(m.id, scoreWin(15, 12, 15, 5)));
    const catBStandings = CompetitionEngine.getStandings(tournament.id, catAguilas68.id);
    assert.equal(catBStandings.general.reduce((s, r) => s + r.puntosFavor, 0), catBMatches.length * (30 + 17));
    assert.equal(catBStandings.general.reduce((s, r) => s + r.diferenciaPuntos, 0), 0);

    const categories = DataManager.getCategoriesByTournament(tournament.id);
    const allTeams = categories.flatMap(c => DataManager.getTeamsByTournamentAndCategory(tournament.id, c.id));
    const allZones = categories.flatMap(c => DataManager.getZonesByTournamentAndCategory(tournament.id, c.id));
    const phaseLabels = { ZONAS: 'Zonas', LIGA: 'Todos contra todos', ZONA_FINAL: 'Segunda fase', TOP_16: 'Octavos', TOP_8: 'Cuartos', SEMIFINAL: 'Semifinales', THIRD_PLACE: 'Tercer puesto', FINAL: 'Final' };

    const updatedAll = SchedulingEngine.getGeneralFixture(tournament.id);
    const fullRows = fixtureRows({ matches: updatedAll, categories, teams: allTeams, zones: allZones, phaseLabels });
    const fullPdf = assertValidPdf(buildFixturePdf(tournament, fullRows, 'TODAS LAS JORNADAS'));
    assert(fullPdf.includes('Abierto Nacional Newcom'));
    assert(fullPdf.includes('Federación Argentina de Newcom'));

    const catBRows = fixtureRows({ matches: updatedAll, categories, teams: allTeams, zones: allZones, phaseLabels, filters: { categoryId: catAguilas68.id } });
    assert.equal(catBRows.length, catBMatches.length);
    const catBPdf = assertValidPdf(buildFixturePdf(tournament, catBRows, 'CATEGORIA: +68 FEMENINO'));
    assert(catBPdf.includes('(+68)') && catBPdf.includes('(Femenino)') && catBPdf.includes('(Todos contra todos)'));

    const xlsx = buildFixtureXlsx({ tournament, rows: fullRows, courts: DataManager.getTournamentCourts(tournament.id) });
    assert(xlsx.length > 500 && xlsx[0] === 0x50 && xlsx[1] === 0x4b, 'XLSX debe ser un archivo ZIP válido');

    const standingsPdf = assertValidPdf(buildStandingsPdf({
        tournament,
        category: catAguilas68,
        formatLabel: 'Águilas Doradas · Modelo +68',
        sections: [{ title: 'Tabla General', rows: catBStandings.general }]
    }));
    assert(standingsPdf.includes('TABLA DE POSICIONES'));
    assert(standingsPdf.includes('B1'));
    const standingsCsv = buildStandingsCsv({ sections: [{ title: 'Tabla General', rows: catBStandings.general }] });
    assert(standingsCsv.includes('"SF";"SC";"PF";"PC";"DIF"'));

    const resultsPdf = assertValidPdf(buildResultsPdf({
        tournament,
        category: catAguilas68,
        formatLabel: 'Águilas Doradas · Modelo +68',
        matches: DataManager.getMatchesByTournamentAndCategory(tournament.id, catAguilas68.id),
        teams: DataManager.getTeamsByTournamentAndCategory(tournament.id, catAguilas68.id),
        zones: [],
        phaseLabels
    }));
    assert(resultsPdf.includes('REPORTE DE RESULTADOS'));
    assert(resultsPdf.includes('S1:15-12 S2:15-5'));
    const resultsCsv = buildResultsCsv({
        matches: DataManager.getMatchesByTournamentAndCategory(tournament.id, catAguilas68.id),
        teams: DataManager.getTeamsByTournamentAndCategory(tournament.id, catAguilas68.id),
        zones: [],
        phaseLabels
    });
    assert(resultsCsv.includes('"15-12";"15-5"'));
});

test('QA integral: CRUD completo (equipos, zonas, categorías, torneo) y respaldo JSON merge/replace', () => {
    memory.clear();
    const t = DataManager.createTournament('Copa Original', 2, { organizacion: 'Club Sur' });
    DataManager.updateTournament(t.id, { nombre: 'Copa Editada', organizacion: 'Asociación Sur', edition: 'asociacion' });
    assert.equal(DataManager.getTournament(t.id).nombre, 'Copa Editada');

    const cat = DataManager.createCategory('+70 Recreativo', t.id);
    const z1 = DataManager.createZone('Zona Norte', cat.id, t.id);
    assert.throws(() => DataManager.createZone('zona norte', cat.id, t.id), /ya existe una zona/i);
    DataManager.updateZone(z1.id, { nombre: 'Zona A' });

    const team1 = DataManager.createTeam('Cóndores', cat.id, t.id);
    const team2 = DataManager.createTeam('Águilas', cat.id, t.id);
    DataManager.updateTeam(team1.id, { nombre: 'Cóndores Sur' });
    assert.equal(DataManager.getTeamsByCategory(cat.id).find(x => x.id === team1.id).nombre, 'Cóndores Sur');

    DataManager.assignTeamToZone(team1.id, z1.id);
    DataManager.unassignTeamFromZone(team1.id);
    assert.equal(DataManager.getTeamsByCategory(cat.id).find(x => x.id === team1.id).zonaId, null);

    const backup = DataManager.exportBackupSnapshot(t.id);
    assert.equal(backup.schema, 'n3com-backup');
    assert.equal(backup.data.tournaments.length, 1);

    DataManager.removeTeam(team2.id);
    assert.equal(DataManager.getTeamsByCategory(cat.id).length, 1);
    DataManager.removeZone(z1.id);
    assert.equal(DataManager.getZonesByCategory(cat.id).length, 0);
    DataManager.removeCategory(t.id, cat.id);
    assert.equal(DataManager.getCategoriesByTournament(t.id).length, 0);

    const restored = DataManager.importBackupSnapshot(JSON.stringify(backup), { mode: 'replace' });
    assert.equal(restored.importedTournaments, 1);
    assert.equal(DataManager.getTeamsByCategory(cat.id).length, 2);

    const mergedAgain = DataManager.importBackupSnapshot(backup, { mode: 'merge' });
    assert.equal(mergedAgain.importedTournaments, 0);
    assert.equal(mergedAgain.skippedTournaments, 1);

    assert.throws(() => DataManager.importBackupSnapshot({ invalid: true }), /no tiene una estructura N3com válida/i);
});
