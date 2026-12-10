// Asistente Inteligente de Validación y Solución de Conflictos.
// Traduce restricciones deportivas y logísticas en mensajes comprensibles para organizadores
// y propone alternativas accionables sin modificar jamás los datos originales sin autorización.

export const buildConflictDiagnosis = ({
    failures = [],
    issues = [],
    totalMatches = 0,
    activeCourts = [],
    days = [],
    blocksPerDay = []
} = {}) => {
    const suggestions = new Set();
    const friendlyMessages = [];

    const totalSlots = blocksPerDay.reduce((sum, count) => sum + count, 0) * Math.max(1, activeCourts.length);

    if (failures.length > 0) {
        const hasCourtCap = failures.some(f => f.reasons?.some(r => /canchas ocupadas|bloques horarios/i.test(r)));
        const hasConsecutiveOrRest = failures.some(f => f.reasons?.some(r => /bloque anterior|consecutivo|descanso|horario/i.test(r)));
        const hasPlanning = failures.some(f => f.reasons?.some(r => /jornada no habilitada|etapa no planificada/i.test(r)));

        if (hasCourtCap || totalMatches > totalSlots) {
            suggestions.add(`Ampliar la franja horaria de juego en Calendario (actualmente hay capacidad para ${totalSlots} partidos y se requieren ${totalMatches}).`);
            suggestions.add('Habilitar una cancha adicional o reactivar canchas deshabilitadas.');
        }
        if (hasConsecutiveOrRest) {
            suggestions.add('Extender entre 30 y 60 minutos el horario de la jornada para dar margen a los descansos obligatorios entre partidos del mismo equipo.');
            if (days.length > 1) {
                suggestions.add('Distribuir parte de las etapas de la categoría en otra jornada desde "Días y categorías".');
            }
        }
        if (hasPlanning) {
            suggestions.add('Revisar la sección "Días y categorías" para activar la categoría y la etapa correspondiente en al menos una jornada.');
        }

        failures.forEach(f => {
            friendlyMessages.push(`${f.label}: ${f.reasons.join(' · ')}.`);
        });
    }

    if (issues.length > 0) {
        const types = new Set(issues.map(i => i.type));
        if (types.has('consecutive')) {
            suggestions.add('Usá "Reorganizar fixture completo" para que el motor reordene los encuentros dejando al menos un partido intermedio de descanso.');
        }
        if (types.has('rest')) {
            suggestions.add('Reorganizá el fixture automáticamente o reducí los bloques extra de descanso de la categoría si la jornada es corta.');
        }
        if (types.has('court') || types.has('team')) {
            suggestions.add('Usá "Reorganizar canchas" o "Reorganizar fixture completo" para eliminar superposiciones de cancha u horario.');
        }
        if (types.has('no-date') || types.has('no-time') || types.has('no-court')) {
            suggestions.add('Presioná "Programar todos los partidos" para asignar automáticamente día, horario y cancha equilibrada.');
        }
        if (types.has('planning')) {
            suggestions.add('Habilitá la categoría o etapa en esa fecha desde "Días y categorías", o reprogramá el encuentro a un día habilitado.');
        }
        if (types.has('distribution')) {
            suggestions.add('Presioná "Reorganizar canchas" para equilibrar automáticamente la cantidad de partidos por cancha.');
        }
    }

    const headline = (failures.length === 0 && issues.length === 0)
        ? 'Programación validada: todos los partidos respetan descansos, mezcla de categorías y distribución equilibrada de canchas.'
        : 'No fue posible organizar todos los encuentros respetando las restricciones actuales o existen alertas pendientes.';

    return {
        ok: failures.length === 0 && issues.length === 0,
        headline,
        failureCount: failures.length,
        issueCount: issues.length,
        details: friendlyMessages,
        suggestions: [...suggestions]
    };
};

export const ConflictAssistantEngine = {
    buildConflictDiagnosis
};
