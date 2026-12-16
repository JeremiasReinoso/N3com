// Módulo Integrado de Impresión y Planillas A4 de Programación (Etapa 8).
// Soporta vista previa interactiva A4, impresión directa en A4 sin cortes de partidos
// y exportación a PDF A4 multipágina por:
// 1. Fixture completo · 2. Día · 3. Cancha · 4. Categoría · 5. Zona.

import { escapeHtml } from '../core/escapeHtml.js';
import { DataManager } from '../data/dataManager.js';
import { LogisticsService, fixtureCompare } from './logistics.js';
import { A4_LANDSCAPE_PT, MIN_LEGIBLE_COURT_FONT_PT, fixtureRows, pdfPrimitives } from './fixturePdf.js';
import { openModal, showToast } from '../ui/feedback.js';

const {
    asciiSlug,
    fmtNum,
    formatJornadaDate,
    measureTextWidth,
    wrapText,
    drawText
} = pdfPrimitives;

const COLOR_NAVY = '0.121569 0.227451 0.372549';
const COLOR_GRAY = '0.38 0.42 0.48';
const COLOR_ZEBRA = '0.945 0.96 0.98';
const COLOR_GRID = '0.74 0.78 0.85';
const COLOR_BLACK = '0.07 0.09 0.13';

const shortDayLabel = isoDate => {
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return 'Sin fecha';
    const full = formatJornadaDate(isoDate);
    // Ej: "Viernes 09 de octubre de 2026" -> "Viernes 09/10"
    const weekday = full.split(' ')[0] || '';
    const [, m, d] = isoDate.split('-');
    return `${weekday} ${d}/${m}`;
};

const stageOrZoneLabel = row => {
    const base = row.phaseLabel || 'Fase de zonas';
    if (!row.zoneName) return base;
    if (row.zoneName === base || String(row.zoneName).toLowerCase().includes('zona')) {
        return base === 'Fase de zonas' ? row.zoneName : `${base} · ${row.zoneName}`;
    }
    return `${base} · ${row.zoneName}`;
};

const scaleProportionalWidths = (baseWidths, targetTotal) => {
    const baseSum = baseWidths.reduce((s, w) => s + w, 0);
    const scaled = baseWidths.map(w => Math.floor((w * targetTotal) / baseSum));
    const diff = Math.round(targetTotal - scaled.reduce((s, w) => s + w, 0));
    scaled[scaled.length - 1] += diff;
    return scaled;
};

const fitHeaderTextSize = (text, maxWidth, preferredSize, minSize, bold = false) => {
    let size = preferredSize;
    while (size > minSize && measureTextWidth(text, size, bold) > maxWidth) {
        size = Math.max(minSize, Number((size - 0.25).toFixed(2)));
    }
    return size;
};

const preferredCourtSheetFontSize = count => {
    if (count <= 4) return 11.2;
    if (count <= 8) return 10.4;
    if (count <= 12) return 9.7;
    if (count <= 16) return 9.2;
    if (count <= 22) return 8.7;
    if (count <= 30) return 7.9;
    return Math.max(MIN_LEGIBLE_COURT_FONT_PT, Number((238 / count).toFixed(2)));
};

// Construye una única página A4 horizontal adaptativa para una cancha (UNA CANCHA = UNA HOJA).
const buildAdaptiveSingleCourtPage = ({ tournament, section, showTime }) => {
    const pageW = A4_LANDSCAPE_PT.width;
    const pageH = A4_LANDSCAPE_PT.height;
    const count = section.rows.length;
    const density = count <= 4 ? 0 : Math.min(1, (count - 4) / 36);

    const marginX = Number((28 - 10 * density).toFixed(2));
    const marginTop = Number((26 - 11 * density).toFixed(2));
    const marginBottom = Number((20 - 8 * density).toFixed(2));
    const tableWidth = Number((pageW - marginX * 2).toFixed(2));
    const tableLeft = marginX;
    const tableRight = Number((tableLeft + tableWidth).toFixed(2));

    const tournamentName = tournament?.nombre || 'Torneo de Newcom';
    const organization = tournament?.organizacion || tournament?.branding?.brandName || '';
    const orgLine = [tournamentName.toUpperCase(), organization].filter(Boolean).join('  ·  ');

    const badgeFontSize = Number((9 - 1.2 * density).toFixed(2));
    const badgeW = section.badge ? measureTextWidth(section.badge, badgeFontSize, true) + 18 : 0;
    const maxTitleW = Math.max(240, tableWidth - (badgeW ? badgeW + 12 : 0));

    const orgFontSize = fitHeaderTextSize(orgLine, maxTitleW, Number((9 - 1.5 * density).toFixed(2)), 6.5, true);
    const titleFontSize = fitHeaderTextSize(section.title, maxTitleW, Number((18 - 4.5 * density).toFixed(2)), 10, true);
    const subLine = `${section.dateLabel}  ·  ${count} encuentro${count === 1 ? '' : 's'} en esta hoja`;
    const subFontSize = fitHeaderTextSize(subLine, tableWidth, Number((10 - 2.0 * density).toFixed(2)), 6.8, false);
    const footerFontSize = Number((8.2 - 0.8 * density).toFixed(2));

    const orgY = Number((pageH - marginTop - orgFontSize * 0.8).toFixed(2));
    const titleY = Number((orgY - titleFontSize - (4.5 - 2.0 * density)).toFixed(2));
    const subY = Number((titleY - subFontSize - (4.5 - 2.0 * density)).toFixed(2));
    const tableTop = Number((subY - (9.0 - 4.5 * density)).toFixed(2));

    const footerY = marginBottom;
    const minTableBottom = Number((footerY + footerFontSize + (10 - 4.5 * density)).toFixed(2));
    const maxTableHeight = Number((tableTop - minTableBottom).toFixed(2));

    const maxHeaderH = count <= 6 ? 27 : (count <= 14 ? 24 : 20);
    const headerH = Number(Math.max(13.5, Math.min(maxHeaderH, maxTableHeight / (Math.max(1, count) + 1.2))).toFixed(2));
    const bodyTop = Number((tableTop - headerH).toFixed(2));
    const availableBodyHeight = Number((bodyTop - minTableBottom).toFixed(2));

    const baseWeights = showTime
        ? [34, 72, 46, 68, 74, 136, 178, 178]
        : [36, 80, 74, 80, 146, 185, 185];
    const colWidths = scaleProportionalWidths(baseWeights, tableWidth);

    const startFs = preferredCourtSheetFontSize(Math.max(1, count));
    let chosen = null;

    for (let fs = startFs; fs >= MIN_LEGIBLE_COURT_FONT_PT - 0.001; fs = Number((fs - 0.25).toFixed(2))) {
        const fontSize = Math.max(MIN_LEGIBLE_COURT_FONT_PT, Number(fs.toFixed(2)));
        const headerFontSize = Number(Math.min(10, Math.max(6.8, Math.min(fontSize + 0.2, headerH * 0.56))).toFixed(2));
        const cellPadX = Number(Math.max(3.2, Math.min(6.0, fontSize * 0.52)).toFixed(2));
        const minCellPadY = Number(Math.max(1.2, Math.min(5.5, (fontSize - 4.3) * 0.6)).toFixed(2));
        const lineStep = fontSize * (fontSize >= 9.5 ? 1.16 : (fontSize >= 7.8 ? 1.12 : 1.08));

        const preparedRows = section.rows.map((row, localIdx) => {
            const displayOrder = localIdx + 1;
            const padW = cellPadX * 2;
            const cells = showTime
                ? [
                    [String(displayOrder)],
                    wrapText(row.dayShort, colWidths[1] - padW, fontSize, false),
                    [row.timeText],
                    wrapText(row.courtText, colWidths[3] - padW, fontSize, true),
                    wrapText(row.categoryFull, colWidths[4] - padW, fontSize, true),
                    wrapText(row.stageText, colWidths[5] - padW, fontSize, false),
                    wrapText(row.teamA, colWidths[6] - padW - 2, fontSize, true),
                    wrapText(row.teamB, colWidths[7] - padW - 2, fontSize, true)
                ]
                : [
                    [String(displayOrder)],
                    wrapText(row.dayShort, colWidths[1] - padW, fontSize, false),
                    wrapText(row.courtText, colWidths[2] - padW, fontSize, true),
                    wrapText(row.categoryFull, colWidths[3] - padW, fontSize, true),
                    wrapText(row.stageText, colWidths[4] - padW, fontSize, false),
                    wrapText(row.teamA, colWidths[5] - padW - 2, fontSize, true),
                    wrapText(row.teamB, colWidths[6] - padW - 2, fontSize, true)
                ];
            const maxLines = Math.max(...cells.map(c => c.length));
            const minNeededH = maxLines * lineStep + minCellPadY * 2;
            return { ...row, displayOrder, wrappedCells: cells, maxLines, minNeededH };
        });

        const totalMinNeeded = preparedRows.reduce((sum, r) => sum + r.minNeededH, 0);
        if (totalMinNeeded <= availableBodyHeight + 0.01) {
            chosen = {
                fontSize,
                headerFontSize,
                cellPadX,
                minCellPadY,
                lineStep,
                preparedRows,
                totalMinNeeded
            };
            break;
        }
        if (fontSize <= MIN_LEGIBLE_COURT_FONT_PT) break;
    }

    if (!chosen) {
        const courtTitle = section.courtName || section.title;
        const err = new Error(
            `Limitación física de legibilidad: "${courtTitle}" tiene ${count} partidos asignados y no pueden incluirse en una única hoja A4 manteniendo un tamaño de texto legible (>= ${MIN_LEGIBLE_COURT_FONT_PT} pt). Reducí la carga de esa cancha o filtrá el fixture.`
        );
        err.code = 'PDF_COURT_LEGIBILITY_LIMIT';
        err.courtName = courtTitle;
        err.matchCount = count;
        throw err;
    }

    const slack = count > 0 ? Math.max(0, availableBodyHeight - chosen.totalMinNeeded) : 0;
    const maxExtraPerRow = count <= 2 ? 72 : (count <= 4 ? 66 : Number.POSITIVE_INFINITY);
    const extraPerRow = count > 0 ? Math.min(maxExtraPerRow, slack / count) : 0;
    const finalRows = chosen.preparedRows.map(r => ({
        ...r,
        rowHeight: Number((r.minNeededH + extraPerRow).toFixed(4))
    }));

    return {
        ...section,
        rows: finalRows,
        showTime,
        colWidths,
        isSinglePageCourt: true,
        layout: {
            pageW,
            pageH,
            marginX,
            marginTop,
            marginBottom,
            tableWidth,
            tableLeft,
            tableRight,
            orgY,
            orgFontSize,
            titleY,
            titleFontSize,
            subY,
            subFontSize,
            badgeFontSize,
            tableTop,
            headerH,
            headerFontSize: chosen.headerFontSize,
            bodyTop,
            footerY,
            footerFontSize,
            fontSize: chosen.fontSize,
            cellPadX: chosen.cellPadX,
            cellPadY: Number((chosen.minCellPadY + extraPerRow / 2).toFixed(2)),
            lineStep: chosen.lineStep
        }
    };
};

// Construye secciones y páginas A4 reales garantizando que ningún partido quede cortado entre páginas.
export const buildPrintablePages = (tournament, rawRows = [], options = {}) => {
    const mode = options.mode || 'full'; // 'full' | 'day' | 'court' | 'category' | 'zone'
    const filterValue = options.filterValue || '';
    const showTime = options.showTime !== false;

    const numbered = [...rawRows].sort(fixtureCompare).map((row, idx) => ({
        ...row,
        matchNumber: row.matchNumber || (idx + 1),
        dayShort: shortDayLabel(row.fecha),
        dayLong: formatJornadaDate(row.fecha) || 'Jornada a confirmar',
        stageText: stageOrZoneLabel(row),
        categoryFull: [row.categoryAge, row.modality].filter(Boolean).join(' ') || row.categoryName || 'Sin categoría',
        courtText: row.cancha || 'A asignar',
        timeText: row.hora || '—'
    }));

    const filtered = numbered.filter(row => {
        if (!filterValue) return true;
        if (mode === 'day') return (row.fecha || '__none') === filterValue;
        if (mode === 'court') return row.cancha === filterValue;
        if (mode === 'category') return row.categoryId === filterValue || row.categoryName === filterValue;
        if (mode === 'zone') return (row.zoneId || row.zoneName || row.stageText) === filterValue;
        return true;
    });

    // Agrupa según el modo elegido manteniendo separación clara entre jornadas
    const sections = [];
    const pushGroupedByDay = (baseTitle, badgeText, subset) => {
        const dates = [...new Set(subset.map(r => r.fecha || ''))].sort();
        if (dates.length <= 1) {
            sections.push({
                title: baseTitle,
                badge: badgeText,
                dateLabel: dates[0] ? formatJornadaDate(dates[0]) : 'Todas las jornadas',
                rows: subset
            });
            return;
        }
        dates.forEach(date => {
            const daySubset = subset.filter(r => (r.fecha || '') === date);
            if (daySubset.length) {
                sections.push({
                    title: baseTitle,
                    badge: badgeText,
                    dateLabel: date ? formatJornadaDate(date) : 'Sin fecha asignada',
                    rows: daySubset
                });
            }
        });
    };

    if (mode === 'court') {
        // Regla estricta: UNA CANCHA = UNA HOJA DEL PDF.
        // Incluye todos los partidos de cada cancha en una sola página respetando su orden de programación.
        const courts = [...new Set(filtered.map(r => r.courtText))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
        courts.forEach(cName => {
            const courtSubset = filtered.filter(r => r.courtText === cName);
            const dates = [...new Set(courtSubset.map(r => r.fecha || '').filter(Boolean))].sort();
            const dateLabel = dates.length === 1
                ? formatJornadaDate(dates[0])
                : (dates.length > 1
                    ? `${formatJornadaDate(dates[0])} al ${formatJornadaDate(dates.at(-1))}`
                    : 'Todas las jornadas');
            sections.push({
                title: `Planilla de ${cName}`,
                badge: cName.toUpperCase(),
                dateLabel,
                courtName: cName,
                isSinglePageCourt: true,
                rows: courtSubset
            });
        });
    } else if (mode === 'category') {
        const cats = [...new Set(filtered.map(r => r.categoryName))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
        cats.forEach(catName => {
            pushGroupedByDay(`Categoría ${catName}`, catName.toUpperCase(), filtered.filter(r => r.categoryName === catName));
        });
    } else if (mode === 'zone') {
        const zones = [...new Set(filtered.map(r => r.zoneName || r.stageText))].sort((a, b) => a.localeCompare(b, 'es', { numeric: true }));
        zones.forEach(zLabel => {
            const sub = filtered.filter(r => (r.zoneName || r.stageText) === zLabel);
            const catPrefix = [...new Set(sub.map(r => r.categoryFull))].join(' / ');
            pushGroupedByDay(`${catPrefix} · ${zLabel}`, zLabel.toUpperCase(), sub);
        });
    } else {
        // 'full' o 'day': separa claramente cada jornada en hojas nuevas para evitar mezclar días en papel
        const dates = [...new Set(filtered.map(r => r.fecha || ''))].sort();
        dates.forEach(date => {
            const daySubset = filtered.filter(r => (r.fecha || '') === date);
            const dLabel = date ? formatJornadaDate(date) : 'Partidos pendientes de fecha';
            sections.push({
                title: mode === 'day' ? dLabel : 'Programación Oficial del Torneo',
                badge: mode === 'day' ? 'JORNADA' : 'FIXTURE GENERAL',
                dateLabel: dLabel,
                rows: daySubset
            });
        });
    }

    if (!sections.length) {
        sections.push({
            title: mode === 'court' ? `Planilla de ${filterValue || 'Cancha 1'}` : 'Programación del Torneo',
            badge: mode === 'court' ? String(filterValue || 'CANCHA 1').toUpperCase() : 'SIN PARTIDOS',
            dateLabel: 'No hay encuentros para la selección actual',
            courtName: mode === 'court' ? (filterValue || 'Cancha 1') : '',
            isSinglePageCourt: mode === 'court',
            rows: []
        });
    }

    // En modo 'court': cada cancha genera exactamente UNA página adaptativa (sin saltos automáticos por cantidad).
    // En los demás modos ('full', 'day', 'category', 'zone'): pagina en hojas A4 horizontales sin cortar filas.
    const fontSize = 9.2;
    const lineStep = fontSize * 1.18;
    const maxBodyHeightPt = 418; // A4 horizontal con encabezado institucional y pie de página
    const colWidths = showTime
        ? [36, 78, 48, 72, 74, 134, 172, 172] // 786 pt: Nº, Día, Hora, Cancha, Categoría, Zona/Fase, Local, Visitante
        : [38, 86, 78, 80, 144, 180, 180];    // 786 pt sin columna Hora

    const pages = [];
    sections.forEach(section => {
        if (section.isSinglePageCourt) {
            pages.push(buildAdaptiveSingleCourtPage({ tournament, section, showTime }));
            return;
        }
        if (!section.rows.length) {
            pages.push({ ...section, rows: [], showTime, colWidths });
            return;
        }
        let currentRows = [];
        let usedHeight = 0;

        section.rows.forEach((row, localIdx) => {
            const displayOrder = mode === 'court' ? (localIdx + 1) : row.matchNumber;
            const cells = showTime
                ? [
                    [String(displayOrder)],
                    wrapText(row.dayShort, colWidths[1] - 10, fontSize, false),
                    [row.timeText],
                    wrapText(row.courtText, colWidths[3] - 10, fontSize, true),
                    wrapText(row.categoryFull, colWidths[4] - 10, fontSize, true),
                    wrapText(row.stageText, colWidths[5] - 10, fontSize, false),
                    wrapText(row.teamA, colWidths[6] - 12, fontSize, true),
                    wrapText(row.teamB, colWidths[7] - 12, fontSize, true)
                ]
                : [
                    [String(displayOrder)],
                    wrapText(row.dayShort, colWidths[1] - 10, fontSize, false),
                    wrapText(row.courtText, colWidths[2] - 10, fontSize, true),
                    wrapText(row.categoryFull, colWidths[3] - 10, fontSize, true),
                    wrapText(row.stageText, colWidths[4] - 10, fontSize, false),
                    wrapText(row.teamA, colWidths[5] - 12, fontSize, true),
                    wrapText(row.teamB, colWidths[6] - 12, fontSize, true)
                ];
            const maxLines = Math.max(...cells.map(c => c.length));
            const rowHeight = Math.max(22, maxLines * lineStep + 9);

            if (currentRows.length > 0 && usedHeight + rowHeight > maxBodyHeightPt) {
                pages.push({ ...section, rows: currentRows, showTime, colWidths });
                currentRows = [];
                usedHeight = 0;
            }
            currentRows.push({ ...row, displayOrder, wrappedCells: cells, rowHeight });
            usedHeight += rowHeight;
        });

        if (currentRows.length > 0) {
            pages.push({ ...section, rows: currentRows, showTime, colWidths });
        }
    });

    return pages.map((p, idx) => ({
        ...p,
        pageNumber: idx + 1,
        totalPages: pages.length,
        tournamentName: tournament?.nombre || 'Torneo de Newcom',
        organization: tournament?.organizacion || tournament?.branding?.brandName || ''
    }));
};

const renderPdfPageStream = page => {
    const L = page.layout;
    const pageW = L?.pageW ?? 841.89;
    const tableWidth = L?.tableWidth ?? 786;
    const tableLeft = L?.tableLeft ?? ((pageW - tableWidth) / 2);
    const tableRight = L?.tableRight ?? (tableLeft + tableWidth);
    const orgY = L?.orgY ?? 556;
    const orgFontSize = L?.orgFontSize ?? 9;
    const titleY = L?.titleY ?? 536;
    const titleFontSize = L?.titleFontSize ?? 17;
    const subY = L?.subY ?? 520;
    const subFontSize = L?.subFontSize ?? 10;
    const badgeFontSize = L?.badgeFontSize ?? 9;
    const tableTop = L?.tableTop ?? 496;
    const headerH = L?.headerH ?? 24;
    const headerFontSize = L?.headerFontSize ?? 9.2;
    const bodyTop = L?.bodyTop ?? (tableTop - headerH);
    const footerY = L?.footerY ?? 20;
    const footerFontSize = L?.footerFontSize ?? 8;
    const fontSize = L?.fontSize ?? 9.2;
    const lineStep = L?.lineStep ?? (fontSize * 1.18);
    const cellPad = L?.cellPadX ?? 5;

    const commands = [];

    // Encabezado institucional A4
    const orgLine = [page.tournamentName.toUpperCase(), page.organization].filter(Boolean).join('  ·  ');
    commands.push(`${COLOR_GRAY} rg`, drawText(tableLeft, orgY, orgFontSize, orgLine, true));
    commands.push(`${COLOR_NAVY} rg`, drawText(tableLeft, titleY, titleFontSize, page.title, true));
    commands.push(`${COLOR_GRAY} rg`, drawText(tableLeft, subY, subFontSize, `${page.dateLabel}  ·  ${page.rows.length} encuentro${page.rows.length === 1 ? '' : 's'} en esta hoja`, false));

    // Badge derecho superior
    if (page.badge) {
        const badgeH = Math.max(16, Math.round(badgeFontSize * 2.1));
        const badgeW = measureTextWidth(page.badge, badgeFontSize, true) + 18;
        const badgeX = tableRight - badgeW;
        const badgeY = titleY - 4;
        commands.push(`${COLOR_ZEBRA} rg`, `${fmtNum(badgeX)} ${fmtNum(badgeY)} ${fmtNum(badgeW)} ${fmtNum(badgeH)} re f`);
        commands.push(`${COLOR_NAVY} RG`, '0.6 w', `${fmtNum(badgeX)} ${fmtNum(badgeY)} ${fmtNum(badgeW)} ${fmtNum(badgeH)} re S`);
        const badgeTextY = badgeY + (badgeH - badgeFontSize * 0.78) / 2;
        commands.push(`${COLOR_NAVY} rg`, drawText(badgeX + 9, badgeTextY, badgeFontSize, page.badge, true));
    }

    // Encabezado de tabla
    const headers = page.showTime
        ? [
            { label: 'Nº', align: 'center' },
            { label: 'Día', align: 'center' },
            { label: 'Hora', align: 'center' },
            { label: 'Cancha', align: 'center' },
            { label: 'Categoría', align: 'center' },
            { label: 'Zona / Fase', align: 'left' },
            { label: 'Equipo Local', align: 'left' },
            { label: 'Equipo Visitante', align: 'left' }
        ]
        : [
            { label: 'Nº', align: 'center' },
            { label: 'Día', align: 'center' },
            { label: 'Cancha', align: 'center' },
            { label: 'Categoría', align: 'center' },
            { label: 'Zona / Fase', align: 'left' },
            { label: 'Equipo Local', align: 'left' },
            { label: 'Equipo Visitante', align: 'left' }
        ];

    const colX = [tableLeft];
    page.colWidths.forEach(w => colX.push(colX.at(-1) + w));

    commands.push(`${COLOR_NAVY} rg`, `${fmtNum(tableLeft)} ${fmtNum(bodyTop)} ${fmtNum(tableWidth)} ${fmtNum(headerH)} re f`);
    commands.push('1 1 1 rg');
    const headerBaselineY = bodyTop + (headerH - headerFontSize * 0.78) / 2;
    headers.forEach((h, idx) => {
        const w = page.colWidths[idx];
        const x = h.align === 'center'
            ? colX[idx] + (w - measureTextWidth(h.label, headerFontSize, true)) / 2
            : colX[idx] + cellPad;
        commands.push(drawText(x, headerBaselineY, headerFontSize, h.label, true));
    });

    let cursorY = bodyTop;
    if (!page.rows.length) {
        const emptyH = 56;
        commands.push('1 1 1 rg', `${fmtNum(tableLeft)} ${fmtNum(bodyTop - emptyH)} ${fmtNum(tableWidth)} ${fmtNum(emptyH)} re f`);
        const msg = 'No hay partidos programados para los filtros seleccionados.';
        const mx = tableLeft + (tableWidth - measureTextWidth(msg, 10, false)) / 2;
        commands.push(`${COLOR_GRAY} rg`, drawText(mx, bodyTop - 32, 10, msg, false));
        cursorY = bodyTop - emptyH;
    } else {
        page.rows.forEach((row, rIdx) => {
            const rowH = row.rowHeight;
            const yBottom = cursorY - rowH;
            const fill = rIdx % 2 === 1 ? COLOR_ZEBRA : '1 1 1';
            commands.push(`${fill} rg`, `${fmtNum(tableLeft)} ${fmtNum(yBottom)} ${fmtNum(tableWidth)} ${fmtNum(rowH)} re f`);

            row.wrappedCells.forEach((lines, cIdx) => {
                const isBold = page.showTime
                    ? (cIdx === 0 || cIdx === 3 || cIdx === 4 || cIdx === 6 || cIdx === 7)
                    : (cIdx === 0 || cIdx === 2 || cIdx === 3 || cIdx === 5 || cIdx === 6);
                const isMuted = page.showTime ? (cIdx === 1 || cIdx === 5) : (cIdx === 1 || cIdx === 4);
                const align = headers[cIdx].align;
                const visualCap = fontSize * 0.78;
                const totalTextH = visualCap + (lines.length - 1) * lineStep;
                const firstBaseline = yBottom + (rowH + totalTextH) / 2 - visualCap;

                commands.push(`${isMuted ? COLOR_GRAY : COLOR_BLACK} rg`);
                lines.forEach((txt, lIdx) => {
                    const y = firstBaseline - lIdx * lineStep;
                    const x = align === 'center'
                        ? colX[cIdx] + (page.colWidths[cIdx] - measureTextWidth(txt, fontSize, isBold)) / 2
                        : colX[cIdx] + cellPad;
                    commands.push(drawText(x, y, fontSize, txt, isBold));
                });
            });

            cursorY = yBottom;
        });
    }

    const tableBottom = cursorY;
    const totalDrawnH = tableTop - tableBottom;

    // Líneas de grilla y borde exterior nítido
    commands.push('q', '1 J', '1 j', `${COLOR_GRID} RG`, '0.35 w');
    let lineY = bodyTop;
    commands.push(`${fmtNum(tableLeft)} ${fmtNum(lineY)} m ${fmtNum(tableRight)} ${fmtNum(lineY)} l S`);
    for (let i = 0; i < page.rows.length - 1; i += 1) {
        lineY -= page.rows[i].rowHeight;
        commands.push(`${fmtNum(tableLeft)} ${fmtNum(lineY)} m ${fmtNum(tableRight)} ${fmtNum(lineY)} l S`);
    }
    for (let c = 1; c < colX.length - 1; c += 1) {
        commands.push(`${fmtNum(colX[c])} ${fmtNum(tableBottom)} m ${fmtNum(colX[c])} ${fmtNum(tableTop)} l S`);
    }
    commands.push(`${COLOR_NAVY} RG`, '0.8 w');
    commands.push(`${fmtNum(tableLeft)} ${fmtNum(tableBottom)} ${fmtNum(tableWidth)} ${fmtNum(totalDrawnH)} re S`, 'Q');

    // Pie de página A4
    const leftFooter = `N3com Torneos · Planilla oficial A4`;
    const rightFooter = `Página ${page.pageNumber} de ${page.totalPages}`;
    commands.push(`${COLOR_GRAY} rg`, drawText(tableLeft, footerY, footerFontSize, leftFooter, false));
    commands.push(`${COLOR_GRAY} rg`, drawText(tableRight - measureTextWidth(rightFooter, footerFontSize, false), footerY, footerFontSize, rightFooter, false));

    return commands.join('\n');
};

// Genera los bytes PDF-1.4 A4 multipágina para cualquiera de los 5 modos de planilla.
export const buildScheduleSheetPdf = (tournament, rawRows = [], options = {}) => {
    const pages = buildPrintablePages(tournament, rawRows, options);
    const objects = [];
    const add = value => { objects.push(value); return objects.length; };
    const catalogId = add('');
    const pagesId = add('');
    const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const boldId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    const pageIds = [];

    pages.forEach(page => {
        const stream = renderPdfPageStream(page);
        const contentId = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
        pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 841.89 595.28] /Resources << /Font << /F1 ${fontId} 0 R /F2 ${boldId} 0 R >> >> /Contents ${contentId} 0 R >>`));
    });

    objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    objects.forEach((object, index) => {
        offsets.push(pdf.length);
        pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n `).join('\n')}\n`;
    pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return new Uint8Array([...pdf].map(ch => ch.charCodeAt(0) & 0xff));
};

export const downloadScheduleSheetPdf = (tournament, rawRows = [], options = {}) => {
    const bytes = buildScheduleSheetPdf(tournament, rawRows, options);
    const modeSlug = asciiSlug(options.mode || 'completo');
    const targetSlug = options.filterLabel ? `-${asciiSlug(options.filterLabel)}` : '';
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `planilla-${asciiSlug(tournament?.nombre)}-${modeSlug}${targetSlug}.pdf`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
};

// Renderiza las hojas A4 en HTML para la Vista Previa interactiva y para la impresión A4 nativa sin cortes.
export const renderA4SheetsHtml = pages => pages.map(page => {
    const L = page.layout;
    const sheetClass = page.isSinglePageCourt ? 'a4-preview-sheet is-court-single-sheet' : 'a4-preview-sheet';
    const sheetStyle = L
        ? ` style="--a4-table-fs:${fmtNum(L.fontSize)}pt;--a4-th-fs:${fmtNum(L.headerFontSize)}pt;--a4-pad-y:${fmtNum(Math.min(10, Math.max(1.2, L.cellPadY * 0.72)))}pt;--a4-pad-x:${fmtNum(L.cellPadX)}pt;--a4-title-fs:${fmtNum(L.titleFontSize)}pt;--a4-sub-fs:${fmtNum(L.subFontSize)}pt;"`
        : '';
    return `
    <article class="${sheetClass}"${sheetStyle}>
        <header class="a4-sheet-header">
            <div>
                <span class="a4-sheet-org">${escapeHtml([page.tournamentName, page.organization].filter(Boolean).join(' · '))}</span>
                <h4>${escapeHtml(page.title)}</h4>
                <p>${escapeHtml(page.dateLabel)} · ${page.rows.length} encuentro${page.rows.length === 1 ? '' : 's'}</p>
            </div>
            <span class="a4-sheet-badge">${escapeHtml(page.badge)}</span>
        </header>
        <table class="a4-sheet-table">
            <thead>
                <tr>
                    <th class="a4-col-center">Nº</th>
                    <th class="a4-col-center">Día</th>
                    ${page.showTime ? '<th class="a4-col-center">Hora</th>' : ''}
                    <th class="a4-col-center">Cancha</th>
                    <th class="a4-col-center">Categoría</th>
                    <th>Zona / Fase</th>
                    <th>Equipo Local</th>
                    <th>Equipo Visitante</th>
                </tr>
            </thead>
            <tbody>
                ${page.rows.length ? page.rows.map(row => `
                    <tr>
                        <td class="a4-col-center a4-col-strong">${row.displayOrder}</td>
                        <td class="a4-col-center a4-col-muted">${escapeHtml(row.dayShort)}</td>
                        ${page.showTime ? `<td class="a4-col-center">${escapeHtml(row.timeText)}</td>` : ''}
                        <td class="a4-col-center a4-col-strong">${escapeHtml(row.courtText)}</td>
                        <td class="a4-col-center a4-col-strong">${escapeHtml(row.categoryFull)}</td>
                        <td class="a4-col-muted">${escapeHtml(row.stageText)}</td>
                        <td class="a4-col-strong">${escapeHtml(row.teamA)}</td>
                        <td class="a4-col-strong">${escapeHtml(row.teamB)}</td>
                    </tr>`).join('') : `<tr><td colspan="${page.showTime ? 8 : 7}" class="a4-empty-row">No hay partidos programados para esta selección.</td></tr>`}
            </tbody>
        </table>
        <footer class="a4-sheet-footer">
            <span>N3com Torneos · Planilla oficial A4</span>
            <span>Página ${page.pageNumber} de ${page.totalPages}</span>
        </footer>
    </article>`;
}).join('');

// Imprime directamente en A4 montando un contenedor dedicado temporal de impresión sobre el documento actual
// (100% compatible con CSP script-src 'self' y Electron, sin scripts inline ni popups bloqueados).
export const triggerDirectA4Print = pages => {
    let host = document.getElementById('n3com-a4-print-root');
    if (!host) {
        host = document.createElement('div');
        host.id = 'n3com-a4-print-root';
        host.className = 'n3com-a4-print-root';
        document.body.appendChild(host);
    }
    host.innerHTML = renderA4SheetsHtml(pages);
    document.body.classList.add('is-printing-a4-sheets');

    const cleanup = () => {
        document.body.classList.remove('is-printing-a4-sheets');
        host.innerHTML = '';
        window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    setTimeout(cleanup, 1500);
};

// Recolecta todos los partidos oficiales del torneo listos para el módulo de impresión.
export const collectTournamentPrintContext = (tournamentId, phaseLabels = {}) => {
    const tournament = DataManager.getTournament(tournamentId);
    const categories = DataManager.getCategoriesByTournament(tournamentId);
    const courts = DataManager.getTournamentCourts(tournamentId);
    const dates = DataManager.getCalendarDates(tournamentId);
    const allTeams = categories.flatMap(cat => DataManager.getTeamsByTournamentAndCategory(tournamentId, cat.id));
    const allZones = categories.flatMap(cat => DataManager.getZonesByTournamentAndCategory(tournamentId, cat.id));
    const isOfficial = m => m.confirmado || ['pendiente', 'programado', 'confirmado', 'en_juego', 'finalizado'].includes(m.estado);

    let official;
    try { official = LogisticsService.getGeneralFixture(tournamentId).filter(isOfficial); }
    catch { official = LogisticsService.getTournamentMatches(tournamentId).filter(isOfficial).sort(fixtureCompare); }

    const rows = fixtureRows({
        matches: official,
        categories,
        teams: allTeams,
        zones: allZones,
        phaseLabels,
        filters: {}
    });

    // Descubre también sub-zonas de 2.ª fase presentes en los partidos
    const zoneOptions = [
        ...allZones.map(z => {
            const cat = categories.find(c => c.id === z.categoriaId);
            return { value: z.id, label: `${cat?.nombre || ''} · ${z.nombre}` };
        }),
        ...[...new Map(
            official
                .filter(m => m.subZoneId && m.subZoneName)
                .map(m => {
                    const cat = categories.find(c => c.id === m.categoriaId);
                    return [m.subZoneId, { value: m.subZoneId, label: `${cat?.nombre || ''} · ${m.subZoneName}` }];
                })
        ).values()]
    ];

    return { tournament, categories, courts, dates, zones: zoneOptions, rows };
};

// Abre el Modal de Vista Previa e Impresión A4 Integrada (Etapa 8).
export const openFixturePrintPreviewModal = (tournamentId, initialOptions = {}) => {
    const ctx = collectTournamentPrintContext(tournamentId, initialOptions.phaseLabels || {});
    if (!ctx.tournament) return;

    const hasAnyConfiguredTime = ctx.rows.some(r => Boolean(r.hora));
    let state = {
        mode: initialOptions.mode || 'full',
        filterValue: initialOptions.filterValue || '',
        showTime: initialOptions.showTime !== undefined ? Boolean(initialOptions.showTime) : hasAnyConfiguredTime
    };

    openModal({
        title: 'Impresión y exportación de planillas A4',
        subtitle: 'Revisá la vista previa A4 antes de imprimir para llevar a cancha o descargar en PDF.',
        size: 'xl',
        bodyHtml: `
            <div class="print-preview-workspace">
                <div class="print-preview-toolbar">
                    <label class="form-field">Modo de planilla
                        <select id="pp-mode-select">
                            <option value="full">1. Fixture completo (por jornada)</option>
                            <option value="day">2. Por día de competencia</option>
                            <option value="court">3. Por cancha (planillas de mesa)</option>
                            <option value="category">4. Por categoría</option>
                            <option value="zone">5. Por zona / sub-zona</option>
                        </select>
                    </label>
                    <label class="form-field" id="pp-subfilter-wrap">Filtro específico
                        <select id="pp-subfilter-select"></select>
                    </label>
                    <label class="license-toggle" style="align-self:end;min-height:42px;">
                        <input type="checkbox" id="pp-show-time" ${state.showTime ? 'checked' : ''}>
                        Incluir columna de horario
                    </label>
                    <div class="print-preview-actions">
                        <button type="button" id="pp-btn-print" class="btn-secondary">Imprimir A4</button>
                        <button type="button" id="pp-btn-pdf" class="btn-primary">Exportar PDF A4</button>
                    </div>
                </div>
                <div class="print-preview-meta" id="pp-meta-bar"></div>
                <div class="a4-preview-stage" id="pp-sheets-stage" aria-live="polite"></div>
            </div>`,
        onMount: dialog => {
            const modeSelect = dialog.querySelector('#pp-mode-select');
            const subWrap = dialog.querySelector('#pp-subfilter-wrap');
            const subSelect = dialog.querySelector('#pp-subfilter-select');
            const timeCheck = dialog.querySelector('#pp-show-time');
            const metaBar = dialog.querySelector('#pp-meta-bar');
            const stage = dialog.querySelector('#pp-sheets-stage');

            modeSelect.value = state.mode;

            const populateSubOptions = () => {
                let items = [];
                if (state.mode === 'day') {
                    items = [['', 'Todos los días (en hojas separadas)'], ...ctx.dates.map(d => [d, formatJornadaDate(d)])];
                } else if (state.mode === 'court') {
                    items = [['', 'Todas las canchas (en hojas separadas)'], ...ctx.courts.map(c => [c.name, c.name])];
                } else if (state.mode === 'category') {
                    items = [['', 'Todas las categorías (en hojas separadas)'], ...ctx.categories.map(c => [c.id, c.nombre])];
                } else if (state.mode === 'zone') {
                    items = [['', 'Todas las zonas (en hojas separadas)'], ...ctx.zones.map(z => [z.value, z.label])];
                }
                subWrap.hidden = state.mode === 'full';
                if (state.mode === 'full') {
                    state.filterValue = '';
                    subSelect.innerHTML = '';
                    return;
                }
                if (!items.some(([val]) => val === state.filterValue)) {
                    state.filterValue = '';
                }
                subSelect.innerHTML = items
                    .map(([val, label]) => `<option value="${escapeHtml(val)}" ${val === state.filterValue ? 'selected' : ''}>${escapeHtml(label)}</option>`)
                    .join('');
            };

            let currentPages = [];
            const printBtn = dialog.querySelector('#pp-btn-print');
            const pdfBtn = dialog.querySelector('#pp-btn-pdf');
            const refreshPreview = () => {
                try {
                    currentPages = buildPrintablePages(ctx.tournament, ctx.rows, state);
                    const totalShown = currentPages.reduce((sum, p) => sum + p.rows.length, 0);
                    if (printBtn) printBtn.disabled = false;
                    if (pdfBtn) pdfBtn.disabled = false;
                    metaBar.innerHTML = `
                        <span><strong>${currentPages.length}</strong> página${currentPages.length === 1 ? '' : 's'} A4 lista${currentPages.length === 1 ? '' : 's'}</span>
                        <span><strong>${totalShown}</strong> partido${totalShown === 1 ? '' : 's'} incluido${totalShown === 1 ? '' : 's'}</span>
                        <span>${state.mode === 'court' ? 'Una cancha = una hoja A4' : 'Sin cortes de encuentros entre páginas'}</span>`;
                    stage.innerHTML = renderA4SheetsHtml(currentPages);
                } catch (error) {
                    currentPages = [];
                    if (printBtn) printBtn.disabled = true;
                    if (pdfBtn) pdfBtn.disabled = true;
                    metaBar.innerHTML = '<span><strong>Limitación física de legibilidad</strong></span>';
                    stage.innerHTML = `<div class="planning-warning" role="alert" style="margin:12px;">${escapeHtml(error.message)}</div>`;
                }
            };

            populateSubOptions();
            refreshPreview();

            modeSelect.addEventListener('change', () => {
                state.mode = modeSelect.value;
                state.filterValue = '';
                populateSubOptions();
                refreshPreview();
            });
            subSelect.addEventListener('change', () => {
                state.filterValue = subSelect.value;
                refreshPreview();
            });
            timeCheck.addEventListener('change', () => {
                state.showTime = timeCheck.checked;
                refreshPreview();
            });

            dialog.querySelector('#pp-btn-pdf').addEventListener('click', () => {
                try {
                    const selectedText = subSelect.selectedOptions?.[0]?.textContent || '';
                    downloadScheduleSheetPdf(ctx.tournament, ctx.rows, {
                        ...state,
                        filterLabel: state.filterValue ? selectedText : ''
                    });
                    showToast('Planilla PDF A4 exportada.', { type: 'success' });
                } catch (error) {
                    showToast(error.message, { type: 'error', duration: 6000 });
                }
            });

            dialog.querySelector('#pp-btn-print').addEventListener('click', () => {
                triggerDirectA4Print(currentPages);
            });
        }
    });
};

export const PrintService = {
    buildPrintablePages,
    buildScheduleSheetPdf,
    downloadScheduleSheetPdf,
    renderA4SheetsHtml,
    triggerDirectA4Print,
    collectTournamentPrintContext,
    openFixturePrintPreviewModal
};
