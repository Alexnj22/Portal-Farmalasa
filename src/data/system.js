// Bloque 6.A — capa de datos, entidad "system" (eventos RRHH, roles,
// avisos, turnos, asuetos, rosters). Extraído de systemSlice.js: 34
// llamadas supabase.from() fuera de fetchBoot (fetchBoot/bootStatus
// quedan intactos — son alcance de 6.B, no de este bloque). 4 pares de
// sitios eran duplicados literales (update genérico de employees,
// insert de employee_documents, update de metadata de employee_events,
// toggle de is_active en shifts) y quedan en una sola función cada uno.
import { supabase } from '../supabaseClient';
import { subirArchivo } from '../utils/storageFiles';

// ── Eventos de empleado (RRHH) ───────────────────────────────────────────────

export function fetchOverlappingEvents(employeeId, type, excludeEventId) {
    let q = supabase.from('employee_events').select('date, metadata').eq('employee_id', employeeId).eq('type', type);
    if (excludeEventId) q = q.neq('id', excludeEventId);
    return q;
}

export function insertEmployeeEvent(dbPayload) {
    return supabase.from('employee_events').insert([dbPayload]).select().single();
}

export function fetchEmployeeEventForCancel(eventId) {
    return supabase.from('employee_events').select('type, metadata, employee_id').eq('id', eventId).single();
}

export function fetchEmployeeEventRow(eventId) {
    return supabase.from('employee_events').select('*').eq('id', eventId).single();
}

export function fetchEmployeeEventMetadata(eventId) {
    return supabase.from('employee_events').select('metadata').eq('id', eventId).single();
}

export function updateEmployeeEventMetadata(eventId, metadata) {
    return supabase.from('employee_events').update({ metadata }).eq('id', eventId);
}

// ── Expediente de empleado (aplicar/revertir cambios de un evento) ─────────

// Va contra `employees_safe` y no contra la tabla: `select('*')` sobre
// `employees` ya no compila del lado del servidor —`code` y `kiosk_pin` dejaron
// de ser legibles con la sesión del usuario— y la vista es exactamente el resto
// de las columnas. Ver `fetchCredenciales` en `data/employees.js`.
export function fetchEmployeeById(employeeId) {
    return supabase.from('employees_safe').select('*').eq('id', employeeId).single();
}

export function updateEmployeeFields(employeeId, patch) {
    return supabase.from('employees').update(patch).eq('id', employeeId);
}

export function deleteEmployeeBranches(employeeId) {
    return supabase.from('employee_branches').delete().eq('employee_id', employeeId);
}

export function insertEmployeeBranches(rows) {
    return supabase.from('employee_branches').insert(rows);
}

export function insertEmployeeDocument(row) {
    return supabase.from('employee_documents').insert([row]).select().single();
}

// ── Roles ────────────────────────────────────────────────────────────────────

export function insertRole(payload) {
    return supabase.from('roles').insert([payload]).select().single();
}

export function updateRoleRow(roleId, payload) {
    return supabase.from('roles').update(payload).eq('id', roleId).select().single();
}

export function deleteRoleRow(roleId) {
    return supabase.from('roles').delete().eq('id', roleId);
}

// ── Avisos ───────────────────────────────────────────────────────────────────

export function insertAnnouncement(payload) {
    return supabase.from('announcements').insert([payload]).select().single();
}

export function updateAnnouncementFull(id, patch) {
    return supabase.from('announcements').update(patch).eq('id', id).select().single();
}

export function updateAnnouncementFields(id, patch) {
    return supabase.from('announcements').update(patch).eq('id', id);
}

// Marcar un aviso como leído NO va por `updateAnnouncementFields`: la policy
// `announcements_update` exige `announcements/can_edit`, que tienen 4 de 46
// personas. Para el resto el UPDATE no tocaba ninguna fila y PostgREST
// devolvía 204 SIN error, así que el portal lo daba por hecho. La función
// resuelve la ficha con `auth_employee_id()` y comprueba la audiencia, que es
// el candado correcto: quien puede VER el aviso puede marcarlo.
export function marcarAvisoLeido(announcementId) {
    return supabase.rpc('marcar_aviso_leido', { p_announcement_id: announcementId });
}

/**
 * Sube una foto para un aviso al bucket privado `avisos` y devuelve su RUTA
 * (`<employee_id>/<uuid>.<ext>`), que es lo que va en el bloque `imagen` del
 * contenido —no la URL—. Acepta un `File` del navegador o el `{ name, body,
 * contentType }` de la app. La base deja subir sólo a la carpeta propia y sólo
 * con permiso de editar avisos.
 */
/** Un UUID v4 sin `crypto.randomUUID`, que la app (Hermes) no tiene. La base exige
 *  `<uuid>/<uuid>.<ext>` en la ruta de cada foto (`aviso_contenido_valido`): con el
 *  nombre de respaldo anterior la foto subía y el aviso no se podía publicar. */
function uuidV4() {
    const b = new Uint8Array(16);
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(b);
    else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export async function subirFotoDeAviso(employeeId, archivo) {
    const tipo = archivo?.type || archivo?.contentType || '';
    const ext = tipo === 'image/png' ? 'png' : tipo === 'image/webp' ? 'webp' : 'jpg';
    const uuid = globalThis.crypto?.randomUUID?.() ?? uuidV4();
    const ruta = `${employeeId}/${uuid}.${ext}`;
    const url = await subirArchivo('avisos', ruta, archivo?.body ?? archivo, { contentType: tipo || 'image/jpeg' });
    if (!url) throw new Error('La subida no devolvió una URL.');
    return ruta;
}

/**
 * Sube un documento del aviso (2026-12-19): el original y, si tiene, su vista
 * legible en JSON (`utils/vistaDeDocumento.js`). Misma carpeta que las fotos;
 * al guardar el aviso, la base agrega las dos rutas a `imagenes` y la regla
 * del bucket las abre a quien ve el aviso.
 * @param {string|number} employeeId
 * @param {Blob & { body?: any }} archivo  un archivo del navegador, o `{ body }` en la app
 * @param {{ ext: string, mime: string, vista?: object|null }} tipo
 * @returns {Promise<{ ruta: string, vista: string|null }>}
 */
export async function subirDocumentoDeAviso(employeeId, archivo, { ext, mime, vista = null }) {
    const nuevo = () => globalThis.crypto?.randomUUID?.() ?? uuidV4();
    const ruta = `${employeeId}/${nuevo()}.${ext}`;
    const url = await subirArchivo('avisos', ruta, archivo?.body ?? archivo, { contentType: mime });
    if (!url) throw new Error('La subida no devolvió una URL.');
    if (!vista) return { ruta, vista: null };
    const rutaVista = `${employeeId}/${nuevo()}.json`;
    // Como texto: sirve igual en el navegador y en la app (sin `Blob`).
    const urlVista = await subirArchivo('avisos', rutaVista, JSON.stringify(vista), { contentType: 'application/json' });
    if (!urlVista) throw new Error('La subida no devolvió una URL.');
    return { ruta, vista: rutaVista };
}

/** La vista legible de un documento del aviso (el JSON que se subió con él). */
export async function leerVistaDeDocumento(rutaVista) {
    const vista = JSON.parse(await leerDelAviso(rutaVista));
    if (vista?.formato !== 1) throw new Error('La vista del documento no se pudo leer.');
    return vista;
}

/** Una URL firmada para ver (`descargar` = el nombre con que se baja) un archivo del aviso. */
export async function urlDeDocumentoDeAviso(ruta, descargar = null) {
    const { data, error } = await supabase.storage.from('avisos')
        .createSignedUrl(ruta, 600, descargar ? { download: descargar } : undefined);
    if (error) throw error;
    return data.signedUrl;
}

/** El texto de un .txt del aviso, tal cual. */
export function leerTextoDeDocumento(ruta) {
    return leerDelAviso(ruta);
}

// Por URL firmada y `fetch`: igual en el navegador y en la app (en la app un
// `Blob` no tiene `.text()`).
async function leerDelAviso(ruta) {
    const url = await urlDeDocumentoDeAviso(ruta);
    const r = await fetch(url);
    if (!r.ok) throw new Error('No se pudo abrir el documento.');
    return r.text();
}

/** Los avisos fijos sin leer de quien llama (la app los pide al abrir y al volver). */
export function leerMisAvisosFijos() {
    return supabase.rpc('mis_avisos_fijos');
}

export function deleteAnnouncementRow(id) {
    return supabase.from('announcements').delete().eq('id', id);
}

// ── Turnos (catálogo) ────────────────────────────────────────────────────────

export function insertShift(payload) {
    return supabase.from('shifts').insert([payload]).select().single();
}

export function deleteShiftRow(id) {
    return supabase.from('shifts').delete().eq('id', id);
}

export function updateShiftRow(id, patch) {
    return supabase.from('shifts').update(patch).eq('id', id).select().single();
}



export function setShiftActive(id, isActive) {
    return supabase.from('shifts').update({ is_active: isActive }).eq('id', id);
}

// ── Asuetos ──────────────────────────────────────────────────────────────────

export function insertHoliday(payload) {
    return supabase.from('holidays').insert([payload]).select().single();
}

export function updateHolidayRow(id, patch) {
    return supabase.from('holidays').update(patch).eq('id', id).select().single();
}

/** ¿Quien está en sesión puede quitar feriados? Sólo Talento Humano; lo decide la base. */
export async function puedeQuitarFeriados() {
    const { data, error } = await supabase.rpc('puede_quitar_feriados');
    if (error) throw error;
    return data === true;
}

/** Lo que hay que saber antes de quitarlo: base legal, personas y si ya se usó. */
export async function feriadoPorQuitar(id) {
    const { data, error } = await supabase.rpc('feriado_por_quitar', { p_id: id });
    if (error) throw error;
    return data;
}

/** Cambia la fecha, el tipo, las sucursales o si se repite, con el mismo freno que quitarlo. */
export function cambiarFeriado(id, fila, motivo) {
    return supabase.rpc('cambiar_feriado', {
        p_id: id, p_motivo: motivo, p_fecha: fila.holiday_date, p_nombre: fila.name, p_tipo: fila.type,
        p_municipio: fila.municipality, p_sucursales: fila.branch_ids ?? null, p_se_repite: fila.is_recurring,
    });
}

/** Lo quita y lo anota en la bitácora, en una sola operación. */
export function quitarFeriado(id, motivo) {
    return supabase.rpc('quitar_feriado', { p_id: id, p_motivo: motivo });
}

// ── Rosters semanales ────────────────────────────────────────────────────────


// Escribe el roster COMPLETO de una semana. Lo usan el intercambio de turnos y
// el cambio de horario aprobados. Para una celda suelta va
// `guardarDiaDeHorario` de `data/schedules.js`, que escribe un día y no pisa
// los otros ni toca el estado de publicación.
export function upsertWeeklyRoster(payload) {
    return supabase.from('employee_rosters').upsert(payload, { onConflict: 'employee_id, week_start_date' });
}




export function updateEmployeeRosterById(rosterId, patch) {
    return supabase.from('employee_rosters').update(patch).eq('id', rosterId);
}

// ── Sucursales (fetchKioskBoot — función independiente, no toca bootStatus) ─

export function fetchBranchesBasic() {
    return supabase.from('branches').select('id, name').order('name');
}

/** Las filas de sucursales para `registrarSucursales` (`constants/erp.js`). */
export async function leerSucursalesDelPortal() {
    const { data, error } = await supabase.rpc(/** @type {any} */ ('sucursales_del_portal'));
    return { data: /** @type {any} */ (data) ?? null, error };
}

// `fetchBranchesFull` se retiró el 2026-08-31. Tenía un solo llamador —el
// respaldo de `fetchKioskBoot`— y ése corre SIN sesión: desde que `anon` tiene
// permiso sólo sobre `id` y `name`, un `select('*')` ahí devuelve *permission
// denied*. Quien necesite la fila entera ya la trae `fetchBoot`, que corre
// autenticado.
