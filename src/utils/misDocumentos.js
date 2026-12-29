/**
 * «Mis documentos»: los papeles del expediente de la persona y los que viajan
 * con sus solicitudes (incapacidades, constancias, permisos), en UNA lista con
 * sus pestañas y su filtro. Vivía dentro de
 * `views/employee/EmployeeDocumentsView.jsx`; se mudó el 2026-10-02 para que la
 * app del teléfono muestre la misma lista.
 */
import { tokenMatch } from './searchUtils';
import { deQuienEs, masNuevaPrimero, ordenarCola, paraQuien } from './bandejaDeSolicitudes';
import { TIPOS_PERSONALES } from './solicitudPersonal';
import { grupoDeCategoria, nombreDeDocumento } from './documentosDelExpediente';

export const ROTULO_TIPO_DOC = {
    DISABILITY: 'Incapacidad', CERTIFICATE: 'Constancia', VACATION: 'Vacaciones',
    PERMIT: 'Permiso', EXPEDIENTE: 'Del expediente', SHIFT_CHANGE: 'Cambio de turno',
};
export const ESTADO_DOC = {
    EN_EXPEDIENTE: 'En tu expediente', APPROVED: 'Aprobada', PENDING: 'Pendiente',
    REJECTED: 'Rechazada', CANCELLED: 'Cancelada',
};
export const ROTULO_CONSTANCIA = { LABORAL: 'Constancia Laboral', SALARIO: 'Constancia de Salario', BANCARIA: 'Constancia Bancaria' };
export const PESTANAS_DOCS = [
    { key: 'ALL', label: 'Todos' }, { key: 'EXPEDIENTE', label: 'Del expediente' },
    { key: 'DISABILITY', label: 'Incapacidades' }, { key: 'CERTIFICATE', label: 'Constancias' },
    { key: 'PERMIT', label: 'Permisos' },
    { key: 'SOLICITUDES', label: 'Mis solicitudes' }, // lo que uno pidió y lo que espera su respuesta
];

const leerMeta = (m) => (typeof m === 'object' && m ? m : (() => { try { return JSON.parse(m); } catch { return {}; } })());

/** Las solicitudes propias que traen un documento (o son una constancia). */
export function solicitudesConDocumento(filas = []) {
    return filas.map((r) => ({ ...r, meta: leerMeta(r.metadata) }))
        .filter((r) => r.meta?.docUrl || r.type === 'CERTIFICATE');
}

/** Los documentos del expediente (`employee_documents` de la ficha), como filas de la lista. */
export function documentosDelExpediente(empleado) {
    return (empleado?.employee_documents || [])
        .filter((d) => d?.url)
        .map((d, i) => ({
            id: `expediente-${i}`, type: 'EXPEDIENTE', status: 'EN_EXPEDIENTE', note: null,
            created_at: d.uploaded_at || d.issue_date || empleado?.hire_date || new Date().toISOString(),
            meta: {
                docUrl: d.url, nombre: nombreDeDocumento(d), categoria: d.category || null,
                docName: d.file_name || null, issueDate: d.issue_date || null, expiryDate: d.expiry_date || null,
                versiones: Array.isArray(d.historial) ? d.historial.length : 0,
            },
        }));
}

const SIEMPRE = new Set(['ALL', 'SOLICITUDES']);
/** Cuántos hay por pestaña; una sin documentos no se muestra (salvo «Todos» y «Mis solicitudes»).
 *  La de «Mis solicitudes» cuenta las que esperan la respuesta de uno. */
export function pestanasDeDocumentos(todos, porContestar = 0) {
    const cuenta = (k) => (k === 'ALL' ? todos.length : k === 'SOLICITUDES' ? porContestar : todos.filter((d) => d.type === k).length);
    return PESTANAS_DOCS.map((t) => ({ ...t, cuenta: cuenta(t.key) })).filter((t) => t.cuenta > 0 || SIEMPRE.has(t.key));
}

/**
 * Las solicitudes de «Mis documentos»: las personales que pidió `miId` y los
 * cambios de turno que esperan su respuesta. Nada más, aunque la lista traiga
 * otras (quien aprueba recibe también las que le toca decidir).
 */
export function misSolicitudes(filas, miId) {
    const yo = String(miId ?? '');
    if (!yo) return { porContestar: [], mias: [] };
    const personales = (filas || []).filter((r) => TIPOS_PERSONALES.includes(r.type) || r.type === 'VACATION_CHANGE');
    return {
        porContestar: ordenarCola(personales.filter((r) => r.type === 'SHIFT_CHANGE' && r.status === 'PENDING'
            && Number(r.current_level ?? 1) === 1 && paraQuien(r) === yo && deQuienEs(r) !== yo)),
        // La última que pidió, arriba: es la que viene a buscar.
        mias: personales.filter((r) => deQuienEs(r) === yo).sort(masNuevaPrimero),
    };
}

/** El filtro: pestaña, estado, rango de fechas y búsqueda. */
export function filtrarDocumentos(todos, { pestana = 'ALL', estado = '', desde = '', hasta = '', busqueda = '' } = {}) {
    let lista = todos;
    if (pestana !== 'ALL') lista = lista.filter((d) => d.type === pestana);
    if (estado) lista = lista.filter((d) => d.status === estado);
    if (desde) lista = lista.filter((d) => String(d.created_at).slice(0, 10) >= desde);
    if (hasta) lista = lista.filter((d) => String(d.created_at).slice(0, 10) <= hasta);
    if (String(busqueda).trim()) {
        lista = lista.filter((d) => tokenMatch(busqueda, d.note, d.approver_note, ROTULO_TIPO_DOC[d.type],
            d.meta?.nombre, grupoDeCategoria(d.meta?.categoria), d.meta?.docName, ROTULO_CONSTANCIA[d.meta?.certificateType]));
    }
    return lista;
}

/**
 * Los datos de la ficha de un documento, en el orden en que se preguntan:
 * vigencia o período, días, guardado o solicitado, emitido, vence y versiones
 * anteriores. Lista y no JSX para que la ficha de una incapacidad y la de un DUI
 * tengan la misma forma: lo que falta no deja hueco, deja una celda menos. El
 * portal y la app arman la ficha con esto.
 *
 * `fmtDate` da formato a un día de calendario y `fmtInstante` a un instante
 * (`created_at`). `vence` es `getExpiryBadge(expiryDate)` o null; el `tono` de
 * «Vence» sale de ahí.
 */
export function datosDelDocumento(doc, { fmtDate, fmtInstante, vence = null }) {
    const delExpediente = doc?.type === 'EXPEDIENTE';
    const meta = doc?.meta || {};
    const datos = [];
    if (meta.startDate) {
        datos.push({ rotulo: delExpediente ? 'Vigencia' : 'Período', valor: `${fmtDate(meta.startDate)}${meta.endDate ? ` — ${fmtDate(meta.endDate)}` : ''}` });
    }
    if (meta.permissionDates?.length) {
        datos.push({ rotulo: 'Días', valor: `${meta.permissionDates.length} día${meta.permissionDates.length !== 1 ? 's' : ''}` });
    }
    datos.push({ rotulo: delExpediente ? 'Guardado' : 'Solicitado', valor: fmtInstante(doc.created_at) });
    if (meta.issueDate) datos.push({ rotulo: 'Emitido', valor: fmtDate(meta.issueDate) });
    if (meta.expiryDate) datos.push({ rotulo: 'Vence', valor: fmtDate(meta.expiryDate), tono: vence ? vence.variant : null });
    if (meta.versiones > 0) datos.push({ rotulo: 'Anteriores', valor: `${meta.versiones} versi${meta.versiones === 1 ? 'ón' : 'ones'}` });
    return datos;
}
