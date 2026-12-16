import test from 'node:test';
import assert from 'node:assert/strict';

const memory = new Map();
globalThis.localStorage = {
    getItem: key => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, String(value)),
    removeItem: key => memory.delete(key)
};

const {
    A4_LANDSCAPE_PT,
    MIN_LEGIBLE_COURT_FONT_PT,
    buildFixturePdf,
    computeCourtPageLayout,
    pdfPrimitives
} = await import('../js/services/fixturePdf.js');
const { PrintService } = await import('../js/services/printService.js');

const decode = bytes => new TextDecoder('latin1').decode(bytes);

const assertValidPdfXref = pdf => {
    assert(pdf.startsWith('%PDF-1.4'), 'Encabezado PDF-1.4 válido.');
    const start = Number(pdf.slice(pdf.lastIndexOf('startxref') + 9, pdf.indexOf('%%EOF')).trim());
    assert.equal(pdf.slice(start, start + 4), 'xref', 'Tabla xref válida.');
    const entries = pdf.slice(start).split('trailer')[0].split('\n').slice(2).filter(line => /^\d{10} \d{5} n/.test(line));
    assert(entries.length > 0);
    entries.forEach((entry, idx) => {
        const offset = Number(entry.slice(0, 10));
        const expected = `${idx + 1} 0 obj`;
        assert.equal(pdf.slice(offset, offset + expected.length), expected);
    });
};

const extractPageStreams = pdf => [...pdf.matchAll(/stream\n([\s\S]*?)\nendstream/g)].map(m => m[1]);
const countPdfPages = pdf => (pdf.match(/\/Type \/Page \/Parent/g) || []).length;

// Audita geométricamente todas las primitivas dibujadas en un stream PDF para comprobar:
// 1. Ningún rectángulo, línea ni texto queda fuera de los márgenes físicos de la hoja A4.
// 2. Todos los tamaños de fuente son legibles (>= MIN_LEGIBLE_COURT_FONT_PT).
const assertStreamWithinBounds = (stream, { minMarginX = 17.5, minMarginY = 11.5 } = {}) => {
    const maxX = A4_LANDSCAPE_PT.width - minMarginX + 0.5;
    const maxY = A4_LANDSCAPE_PT.height - minMarginY + 0.5;

    // 1. Rectángulos: "x y w h re"
    for (const match of stream.matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+re\b/g)) {
        const [, xStr, yStr, wStr, hStr] = match;
        const x = Number(xStr);
        const y = Number(yStr);
        const w = Number(wStr);
        const h = Number(hStr);
        assert(x >= minMarginX - 0.5 && x + w <= maxX, `Rectángulo fuera de margen horizontal: x=${x}, w=${w}`);
        assert(y >= minMarginY - 0.5 && y + h <= maxY, `Rectángulo fuera de margen vertical: y=${y}, h=${h}`);
    }

    // 2. Segmentos: "x1 y1 m x2 y2 l"
    for (const match of stream.matchAll(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+m\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+l\b/g)) {
        const coords = match.slice(1, 5).map(Number);
        assert(coords[0] >= minMarginX - 0.5 && coords[0] <= maxX);
        assert(coords[2] >= minMarginX - 0.5 && coords[2] <= maxX);
        assert(coords[1] >= minMarginY - 0.5 && coords[1] <= maxY);
        assert(coords[3] >= minMarginY - 0.5 && coords[3] <= maxY);
    }

    // 3. Bloques de texto: "BT /F1|F2 size Tf x y Td (text) Tj ET"
    let textCount = 0;
    for (const match of stream.matchAll(/BT\s+\/(F[12])\s+(\d+(?:\.\d+)?)\s+Tf\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Td\s+\(((?:\\.|[^\\)])*)\)\s+Tj\s+ET/g)) {
        textCount += 1;
        const [, fontTag, sizeStr, xStr, yStr, rawText] = match;
        const size = Number(sizeStr);
        const x = Number(xStr);
        const y = Number(yStr);
        const unescaped = rawText.replace(/\\([\\()])/g, '$1');
        const bold = fontTag === 'F2';
        const width = pdfPrimitives.measureTextWidth(unescaped, size, bold);

        assert(size >= MIN_LEGIBLE_COURT_FONT_PT, `Texto con fuente ilegible (${size} pt < ${MIN_LEGIBLE_COURT_FONT_PT} pt): "${unescaped}"`);
        assert(x >= minMarginX - 0.5, `Texto fuera del margen izquierdo (x=${x}): "${unescaped}"`);
        assert(x + width <= maxX + 1.5, `Texto desborda margen derecho (x+w=${(x + width).toFixed(2)} > ${maxX}): "${unescaped}"`);
        assert(y >= minMarginY - 0.5 && y + size * 0.85 <= maxY + 1.0, `Texto fuera de márgenes verticales (y=${y}, size=${size}): "${unescaped}"`);
    }
    assert(textCount > 0, 'La página debe contener textos renderizados.');
};

const makeCourtMatches = (courtName, count, startDayOffset = 0) => {
    const categories = [
        { age: '+40', mod: 'Mixto', full: '+40 Mixto' },
        { age: '+50', mod: 'Femenino', full: '+50 Femenino' },
        { age: '+60', mod: 'Mixto', full: '+60 Mixto' },
        { age: '+68', mod: 'Masculino', full: '+68 Masculino' }
    ];
    return Array.from({ length: count }, (_, idx) => {
        const cat = categories[idx % categories.length];
        const dayNum = 9 + startDayOffset + Math.floor(idx / 10); // cruza múltiples días cuando count > 10
        const slot = idx % 10;
        const totalMinutes = 8 * 60 + slot * 40;
        const hh = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
        const mm = String(totalMinutes % 60).padStart(2, '0');
        return {
            id: `${courtName.replace(/\s+/g, '_')}_m_${idx + 1}`,
            fecha: `2026-10-${String(dayNum).padStart(2, '0')}`,
            hora: `${hh}:${mm}`,
            horaInicio: slot === 0 ? `${hh}:${mm}` : '',
            cancha: courtName,
            orden: idx + 1,
            categoryId: `cat_${idx % categories.length}`,
            categoryName: cat.full,
            categoryAge: cat.age,
            modality: cat.mod,
            phase: idx % 5 === 4 ? 'SEMIFINAL' : 'ZONAS',
            phaseLabel: idx % 5 === 4 ? 'Semifinales · Top 4' : 'Fase de zonas',
            zoneName: idx % 5 === 4 ? '' : `Zona ${String.fromCharCode(65 + (idx % 3))}`,
            teamA: `${courtName} Equipo Local ${idx + 1}`,
            teamB: `${courtName} Equipo Visitante ${idx + 1}`,
            status: 'Confirmado'
        };
    });
};

const tournament = {
    id: 'torneo_pdf_canchas',
    nombre: 'Torneo Nacional Copa N3com',
    organizacion: 'Asociación Argentina de Newcom',
    startDate: '2026-10-09',
    endDate: '2026-10-11'
};

test('Pruebas individuales obligatorias: una cancha con 3, 8, 12 y 20 partidos ocupa exactamente 1 hoja A4 legible y sin desbordes', () => {
    const layoutsByCount = new Map();

    for (const matchCount of [3, 8, 12, 20]) {
        const rows = makeCourtMatches('Cancha 1', matchCount);

        // 1. Verificación en buildFixturePdf (PDF principal por cancha)
        const pdfBytes = buildFixturePdf(tournament, rows, 'FIXTURE POR CANCHA', { showTime: true });
        const pdf = decode(pdfBytes);
        assertValidPdfXref(pdf);
        assert.equal(countPdfPages(pdf), 1, `Una cancha con ${matchCount} partidos debe ocupar exactamente 1 página.`);
        const streams = extractPageStreams(pdf);
        assert.equal(streams.length, 1);
        assert(streams[0].includes('(Página 1 de 1)') || pdf.includes('1 de 1'));
        assertStreamWithinBounds(streams[0]);

        // Comprueba que todos los partidos aparecen sin omisiones, duplicados ni pérdida de orden
        let lastPos = -1;
        rows.forEach((row, idx) => {
            const label = `${row.teamA}  vs  ${row.teamB}`;
            const pos = streams[0].indexOf(label);
            assert(pos > -1, `Falta el partido #${idx + 1} (${label}) en cancha de ${matchCount} partidos.`);
            assert(pos > lastPos, `El partido #${idx + 1} no respetó el orden original de programación.`);
            lastPos = pos;
            assert(streams[0].includes(`(${row.hora})`), `Debe conservar el horario ${row.hora}.`);
            assert(streams[0].includes(`(${row.categoryAge})`), `Debe conservar la categoría ${row.categoryAge}.`);
        });
        assert.equal((streams[0].match(/  vs  /g) || []).length, matchCount, 'Sin partidos duplicados.');

        const layout = computeCourtPageLayout({ tournament, courtName: 'Cancha 1', rows, options: { showTime: true } });
        layoutsByCount.set(matchCount, layout);

        // 2. Verificación en PrintService (Planillas A4 / Imprimir -> Modo por cancha)
        const a4Pages = PrintService.buildPrintablePages(tournament, rows, { mode: 'court', showTime: true });
        assert.equal(a4Pages.length, 1, `Planilla A4 por cancha con ${matchCount} partidos debe generar exactamente 1 hoja.`);
        assert.equal(a4Pages[0].rows.length, matchCount);
        const sheetPdf = decode(PrintService.buildScheduleSheetPdf(tournament, rows, { mode: 'court', showTime: true }));
        assertValidPdfXref(sheetPdf);
        assert.equal(countPdfPages(sheetPdf), 1, `PDF de planilla de mesa con ${matchCount} partidos debe tener 1 sola página.`);
        const sheetStreams = extractPageStreams(sheetPdf);
        assertStreamWithinBounds(sheetStreams[0]);
    }

    // Comprobación de adaptación proporcional:
    // Con pocos partidos (3) la fuente, los márgenes y la altura de fila son más amplios que con 8, 12 y 20 partidos.
    const l3 = layoutsByCount.get(3);
    const l8 = layoutsByCount.get(8);
    const l12 = layoutsByCount.get(12);
    const l20 = layoutsByCount.get(20);

    assert(l3.fontSize >= 11.5, `Con 3 partidos la letra debe ser cómoda (>=11.5 pt), obtenido: ${l3.fontSize}`);
    assert(l3.fontSize > l8.fontSize && l8.fontSize > l12.fontSize && l12.fontSize > l20.fontSize,
        `La tipografía debe escalar proporcionalmente: 3(${l3.fontSize}) > 8(${l8.fontSize}) > 12(${l12.fontSize}) > 20(${l20.fontSize})`);
    assert(l3.rowHeights[0] > l8.rowHeights[0] && l8.rowHeights[0] > l12.rowHeights[0] && l12.rowHeights[0] > l20.rowHeights[0],
        'La altura y separación entre filas debe reducirse proporcionalmente al crecer la cantidad de partidos.');
    assert(l3.marginX > l20.marginX && l3.marginTop > l20.marginTop,
        'Los márgenes deben optimizarse proporcionalmente cuando hay muchos partidos.');
});

test('Prueba multicancha con distintas cargas (3, 8, 12 y 20 partidos): UNA CANCHA = UNA HOJA DEL PDF sin mezclar ni dividir canchas', () => {
    const c1 = makeCourtMatches('Cancha 1', 3, 0);
    const c2 = makeCourtMatches('Cancha 2', 8, 0);
    const c3 = makeCourtMatches('Cancha 3', 12, 0);
    const c4 = makeCourtMatches('Cancha 4', 20, 0);

    // Mezcla la entrada como en el fixture general intercalado para verificar agrupación por cancha y orden interno
    const allRows = [...c4, ...c2, ...c1, ...c3];

    // 1. PDF principal del fixture
    const pdf = decode(buildFixturePdf(tournament, allRows));
    assertValidPdfXref(pdf);
    assert.equal(countPdfPages(pdf), 4, '4 canchas con 3, 8, 12 y 20 partidos deben producir exactamente 4 páginas.');

    const streams = extractPageStreams(pdf);
    assert.equal(streams.length, 4);

    const expectedByPage = [
        { name: 'Cancha 1', count: 3 },
        { name: 'Cancha 2', count: 8 },
        { name: 'Cancha 3', count: 12 },
        { name: 'Cancha 4', count: 20 }
    ];

    expectedByPage.forEach((expected, pageIdx) => {
        const stream = streams[pageIdx];
        assertStreamWithinBounds(stream);
        assert(stream.includes(`(${expected.name})`), `Página ${pageIdx + 1} debe corresponder a ${expected.name}.`);
        expectedByPage.filter((_, idx) => idx !== pageIdx).forEach(other => {
            assert(!stream.includes(`(${other.name})`), `Página de ${expected.name} no debe mezclar partidos de ${other.name}.`);
        });
        assert.equal(
            (stream.match(/  vs  /g) || []).length,
            expected.count,
            `${expected.name} debe incluir exactamente sus ${expected.count} partidos en su única hoja.`
        );
    });

    // 2. Planillas A4 / Imprimir en modo 'court'
    const a4Pages = PrintService.buildPrintablePages(tournament, allRows, { mode: 'court', showTime: true });
    assert.equal(a4Pages.length, 4, 'Planillas A4 en modo cancha también debe producir exactamente 4 hojas.');
    assert.deepEqual(a4Pages.map(p => p.rows.length), [3, 8, 12, 20]);
    // La hoja de 3 partidos no reduce innecesariamente su letra por culpa de la cancha de 20 partidos
    assert(a4Pages[0].layout.fontSize > a4Pages[3].layout.fontSize);

    const a4Pdf = decode(PrintService.buildScheduleSheetPdf(tournament, allRows, { mode: 'court', showTime: true }));
    assertValidPdfXref(a4Pdf);
    assert.equal(countPdfPages(a4Pdf), 4);
    extractPageStreams(a4Pdf).forEach(stream => assertStreamWithinBounds(stream));

    const htmlPreview = PrintService.renderA4SheetsHtml(a4Pages);
    assert.equal((htmlPreview.match(/class="a4-preview-sheet is-court-single-sheet"/g) || []).length, 4);
});

test('Limitación física de legibilidad: informa explícitamente el problema ante una cantidad extraordinaria de partidos en vez de dividir en varias páginas', () => {
    const extraordinaryRows = makeCourtMatches('Cancha 1', 90);

    assert.throws(
        () => buildFixturePdf(tournament, extraordinaryRows),
        err => err?.code === 'PDF_COURT_LEGIBILITY_LIMIT' && /legibilidad/i.test(err.message) && /Cancha 1/.test(err.message),
        'buildFixturePdf debe informar la limitación física de legibilidad sin dividir silenciosamente en varias hojas.'
    );

    assert.throws(
        () => PrintService.buildScheduleSheetPdf(tournament, extraordinaryRows, { mode: 'court', showTime: true }),
        err => err?.code === 'PDF_COURT_LEGIBILITY_LIMIT' && /legibilidad/i.test(err.message),
        'PrintService en modo cancha debe informar la limitación física de legibilidad sin paginar en múltiples hojas.'
    );
});
