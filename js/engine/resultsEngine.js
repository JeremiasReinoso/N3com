// Fuente única de verdad para validación y cálculo de resultados por sets reales de Newcom.
// Módulo puro sin dependencias de DOM ni de persistencia: funciona igual en Electron, web y Node.

export const OFFICIAL_MATCH_STATUSES = Object.freeze([
    'pendiente',
    'programado',
    'confirmado',
    'en_juego',
    'finalizado'
]);

export const OFFICIAL_MATCH_POINTS = Object.freeze({
    win20: 3,
    win21: 3,
    loss12: 2,
    loss02: 1
});

// Puntos para victoria por ausencia (walkover/ausencia)
export const FORFEIT_MATCH_POINTS = Object.freeze({
    winner: 3,
    loser: 0,
    setsWinner: 2,
    setsLoser: 0,
    pointsForWinner: 30,
    pointsAgainstWinner: 0,
    pointsForLoser: 0,
    pointsAgainstLoser: 30
});

export const isForfeitScore = (sets) => {
    if (!Array.isArray(sets) || sets.length !== 2) return false;
    const s0Local = Number(sets[0]?.puntosLocal);
    const s0Visitante = Number(sets[0]?.puntosVisitante);
    const s1Local = Number(sets[1]?.puntosLocal);
    const s1Visitante = Number(sets[1]?.puntosVisitante);
    return (
        (s0Local === 15 && s0Visitante === 0 && s1Local === 15 && s1Visitante === 0)
        || (s0Local === 0 && s0Visitante === 15 && s1Local === 0 && s1Visitante === 15)
    );
};

export const calculateMatchPoints = (setsWon, setsLost, options = {}) => {
    const won = Number(setsWon);
    const lost = Number(setsLost);
    const isForfeit = Boolean(options?.victory_by_forfeit ?? options?.victoryByForfeit ?? false);
    if (won === 2 && lost === 0) return isForfeit ? FORFEIT_MATCH_POINTS.winner : OFFICIAL_MATCH_POINTS.win20;
    if (won === 2 && lost === 1) return OFFICIAL_MATCH_POINTS.win21;
    if (won === 1 && lost === 2) return OFFICIAL_MATCH_POINTS.loss12;
    if (won === 0 && lost === 2) return isForfeit ? FORFEIT_MATCH_POINTS.loser : OFFICIAL_MATCH_POINTS.loss02;
    return 0;
};

export const isOfficialMatch = match => Boolean(
    match && (match.confirmado || OFFICIAL_MATCH_STATUSES.includes(match.estado))
);

export const isMatchFinished = match => Boolean(
    match
    && match.estado === 'finalizado'
    && Array.isArray(match.sets)
    && match.sets.length >= 2
    && match.ganadorId
);

export const normalizeSets = rawSets => {
    if (!Array.isArray(rawSets) || rawSets.length < 2 || rawSets.length > 3) {
        throw new Error('Ingrese los puntos de 2 o 3 sets.');
    }
    return rawSets.map((set, index) => {
        const puntosLocal = Number(set?.puntosLocal);
        const puntosVisitante = Number(set?.puntosVisitante);
        if (
            !Number.isInteger(puntosLocal)
            || !Number.isInteger(puntosVisitante)
            || puntosLocal < 0
            || puntosVisitante < 0
        ) {
            throw new Error(`El set ${index + 1} debe tener puntos enteros iguales o mayores a cero.`);
        }
        if (puntosLocal === puntosVisitante) {
            throw new Error(`El set ${index + 1} no puede terminar empatado.`);
        }
        return { puntosLocal, puntosVisitante };
    });
};

export const evaluateMatchSets = (rawSets, equipoLocalId, equipoVisitanteId, options = {}) => {
    const requestedForfeit = Boolean(options?.victory_by_forfeit ?? options?.victoryByForfeit ?? false);
    const sets = normalizeSets(rawSets);
    const victoryByForfeit = Boolean(requestedForfeit && isForfeitScore(sets));
    const setsLocal = sets.filter(set => set.puntosLocal > set.puntosVisitante).length;
    const setsVisitante = sets.length - setsLocal;
    const firstTwoAreSplit = sets.length === 3
        && (sets[0].puntosLocal > sets[0].puntosVisitante) !== (sets[1].puntosLocal > sets[1].puntosVisitante);
    const isTwoSetFinish = sets.length === 2 && (setsLocal === 2 || setsVisitante === 2);
    const isThreeSetFinish = sets.length === 3 && firstTwoAreSplit && (setsLocal === 2 || setsVisitante === 2);

    if (!isTwoSetFinish && !isThreeSetFinish) {
        throw new Error('El resultado debe finalizar 2-0 o 2-1. Si los primeros dos sets quedan 1-1, cargue el tercer set.');
    }

    let puntosPartidoLocal, puntosPartidoVisitante, puntosFavor, puntosContra, diferenciaPuntos;
    let ganadorId, perdedorId, score, resolvedSetsLocal, resolvedSetsVisitante;

    if (victoryByForfeit) {
        // Victoria por ausencia: ganador 3 pts, perdedor 0 pts, sets 2-0 (o 0-2 si ganó visitante), 30-0 / 0-30
        const localWon = setsLocal === 2;
        ganadorId = localWon ? equipoLocalId : equipoVisitanteId;
        perdedorId = localWon ? equipoVisitanteId : equipoLocalId;
        resolvedSetsLocal = localWon ? FORFEIT_MATCH_POINTS.setsWinner : FORFEIT_MATCH_POINTS.setsLoser;
        resolvedSetsVisitante = localWon ? FORFEIT_MATCH_POINTS.setsLoser : FORFEIT_MATCH_POINTS.setsWinner;
        score = `${resolvedSetsLocal}-${resolvedSetsVisitante}`;

        if (localWon) {
            puntosPartidoLocal = FORFEIT_MATCH_POINTS.winner;
            puntosPartidoVisitante = FORFEIT_MATCH_POINTS.loser;
            puntosFavor = FORFEIT_MATCH_POINTS.pointsForWinner;
            puntosContra = FORFEIT_MATCH_POINTS.pointsAgainstWinner;
        } else {
            puntosPartidoLocal = FORFEIT_MATCH_POINTS.loser;
            puntosPartidoVisitante = FORFEIT_MATCH_POINTS.winner;
            puntosFavor = FORFEIT_MATCH_POINTS.pointsForLoser;
            puntosContra = FORFEIT_MATCH_POINTS.pointsAgainstLoser;
        }
        diferenciaPuntos = puntosFavor - puntosContra;
    } else {
        // Partido normal
        const puntosFavorLocal = sets.reduce((total, set) => total + set.puntosLocal, 0);
        const puntosContraLocal = sets.reduce((total, set) => total + set.puntosVisitante, 0);
        const localWon = setsLocal === 2;
        ganadorId = localWon ? equipoLocalId : equipoVisitanteId;
        perdedorId = localWon ? equipoVisitanteId : equipoLocalId;
        resolvedSetsLocal = setsLocal;
        resolvedSetsVisitante = setsVisitante;
        score = `${setsLocal}-${setsVisitante}`;

        puntosPartidoLocal = calculateMatchPoints(setsLocal, setsVisitante);
        puntosPartidoVisitante = calculateMatchPoints(setsVisitante, setsLocal);
        puntosFavor = puntosFavorLocal;
        puntosContra = puntosContraLocal;
        diferenciaPuntos = puntosFavor - puntosContra;
    }

    return {
        estado: 'finalizado',
        status: 'FINALIZADO',
        sets,
        setsLocal: resolvedSetsLocal,
        setsVisitante: resolvedSetsVisitante,
        puntosPartidoLocal,
        puntosPartidoVisitante,
        puntosFavor,
        puntosContra,
        diferenciaPuntos,
        ganadorId,
        perdedorId,
        score,
        victoryByForfeit,
        victory_by_forfeit: victoryByForfeit
    };
};

export const applyMatchSets = (match, rawSets, options = {}) => {
    const evaluated = evaluateMatchSets(rawSets, match.equipoLocalId, match.equipoVisitanteId, options);
    Object.assign(match, evaluated);
    return match;
};

export const ResultsEngine = {
    OFFICIAL_MATCH_STATUSES,
    OFFICIAL_MATCH_POINTS,
    FORFEIT_MATCH_POINTS,
    isForfeitScore,
    calculateMatchPoints,
    isOfficialMatch,
    isMatchFinished,
    normalizeSets,
    evaluateMatchSets,
    applyMatchSets
};
