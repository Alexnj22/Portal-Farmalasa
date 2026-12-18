/**
 * Una fila de `announcements` → el aviso del store. Antes estaba escrito tres
 * veces en `systemSlice` (la carga, el canal en vivo y el arranque del
 * marcador), y una columna nueva había que acordarse de agregarla en los tres.
 */
export function avisoDeLaBase(a) {
    return {
        id: a.id,
        title: a.title,
        message: a.message,
        targetType: a.target_type,
        targetValue: a.target_value,
        priority: a.priority || 'NORMAL',
        date: a.created_at,
        readBy: a.read_by || [],
        prevReadBy: a.prev_read_by || [],
        // null = lo generó el sistema (una notificación con forma de aviso); undefined = la consulta no lo trajo.
        createdBy: a.created_by,
        isArchived: a.is_archived,
        editedAt: a.edited_at,
        scheduledFor: a.scheduled_for,
        metadata: a.metadata || null,
        // Formato y fijo (2026-12-18). Sin la columna (un arranque viejo) el
        // aviso es fijo: así era todo aviso antes de existir la opción.
        fijo: a.fijo !== false,
        contenido: Array.isArray(a.contenido) ? a.contenido : null,
        imagenes: Array.isArray(a.imagenes) ? a.imagenes : [],
    };
}
