// Bloque 6.A — capa de datos, entidad "employees" (expediente RRHH,
// asistencia). Extraído de employeeSlice.js: 20 llamadas supabase.from()
// (los supabase.storage.from() de subida de archivos quedan fuera —
// acceso a bucket, no a tabla). employee_branches/employee_events/
// employee_rosters ya tienen funciones equivalentes en data/system.js
// (Bloque 6.A, systemSlice.js) — se reutilizan en vez de duplicar.
// Lo escrito sobre este módulo:
// `docs/PERSONAL-EL-EXPEDIENTE-Y-LO-QUE-NO-SE-PUBLICA-2026-08-24.md` — qué salió
// de `employees_safe` y por qué (el código de carné ES la contraseña; 47 de 47
// podían leerlo), por qué `RETURNING` enumera columnas, y por qué sin permiso el
// salario devuelve vacío en vez de error.
import { supabase } from '../supabaseClient';
import { anotar } from './audit';
import { diaSV, sumarDias } from '../utils/fecha';
import { fetchAllRows } from '../utils/supabaseUtils';

// ── Catálogo educativo/médico (upsert best-effort, ignora duplicados) ──────

export function upsertEducationCatalogEntries(rows) {
    return supabase.from('education_catalog_entries').upsert(rows, { onConflict: 'category,value', ignoreDuplicates: true });
}

// ── Quién hizo algo, cuando no es de tu sucursal ────────────────────────────
//
// El padrón que carga el arranque viene RECORTADO a la sucursal propia para
// quien no tiene «ver» en Personal (`scopeToMyBranch` en `systemSlice`), y eso
// está bien: una sala no navega los expedientes de las demás. Pero el efecto
// colateral es que **quien preparó tu pedido en bodega no existe en tu mapa de
// empleados**, así que la línea de tiempo pintaba la hora y dejaba el nombre y
// la cara en blanco — no por falta de permiso, sino porque nadie los trajo.
//
// Esto trae SÓLO a las personas que ya aparecen nombradas en registros que el
// usuario tiene delante, y sólo su identidad pública: nombre y foto. No es el
// padrón: es resolver un `id` que la pantalla ya está mostrando.
export function fetchEmployeesPublicByIds(ids) {
    return supabase.from('employees_safe')
        .select('id, name, first_names, last_names, photo_url')
        .in('id', ids);
}

// ── Expediente de empleado ───────────────────────────────────────────────────

// `RETURNING` enumera las columnas a propósito, y NO puede volver a ser `*`.
//
// Desde que `code` y `kiosk_pin` dejaron de ser legibles con la sesión del
// usuario (son la credencial del carné, y el carné es la contraseña del
// portal), un `.select()` sin argumentos pide `*` y el servidor responde
// «permission denied for column code» — o sea que guardar un empleado fallaría
// entero. Se listan los campos que el llamador realmente usa después.
//
// Una sola cadena literal y no una suma: con `+` TypeScript la ve como `string`
// a secas, el parser de columnas de supabase-js no la puede leer y la fila que
// vuelve queda tipada como error (`GenericStringError`) — o sea, sin contrato.
const DEVUELVE = 'id, name, branch_id, role_id, secondary_role_id, photo_url, status';

/**
 * Le suma a la fila recién guardada sus dos datos personales, que salen de
 * `employees_safe` y no de la tabla. La ficha YA se guardó: si la relectura
 * falla, vale lo que se acaba de enviar.
 */
async function conLoPersonal({ data, error }, enviado) {
    if (error || !data) return { data: null, error };
    const { data: p, error: e } = await supabase.from('employees_safe')
        .select('employee_documents, education_level').eq('id', data.id).maybeSingle();
    if (e) console.warn('employees: relectura de lo guardado:', e.message);
    return {
        data: {
            ...data,
            employee_documents: p?.employee_documents ?? enviado?.employee_documents ?? null,
            education_level: p?.education_level ?? enviado?.education_level ?? null,
        },
        error: null,
    };
}

export async function insertEmployee(dbPayload) {
    return conLoPersonal(await supabase.from('employees').insert([dbPayload]).select(DEVUELVE).single(), dbPayload);
}

export function updateEmployee(employeeId, patch) {
    return supabase.from('employees').update(patch).eq('id', employeeId);
}

/**
 * La lista de documentos de una persona tal como está HOY en la base. Quien
 * cambia un documento parte de aquí y no de la copia en memoria: la app guardó
 * el reverso de un carné sobre una lista vieja y borró el frente que se había
 * subido 13 s antes (2026-12-10). Lanza si la lectura falla: escribir sobre
 * una lista que no se pudo leer es justo lo que se quiere evitar.
 */
export async function fetchEmployeeDocuments(employeeId) {
    const { data, error } = await supabase.from('employees_safe').select('employee_documents').eq('id', employeeId).single();
    if (error) throw error;
    return Array.isArray(data?.employee_documents) ? data.employee_documents : [];
}

export async function updateEmployeeReturning(employeeId, patch) {
    return conLoPersonal(await supabase.from('employees').update(patch).eq('id', employeeId).select(DEVUELVE).single(), patch);
}

/**
 * El código de carné y el PIN de quienes administran personal.
 *
 * Van por RPC y no con la fila porque **el código de carné es la contraseña del
 * portal**: `login()` hace `signInWithPassword(password: code)`. Publicarlo en
 * `employees_safe` significaba que cualquier empleado con sesión podía leer el
 * de todos —medido: 47 de 47— y entrar como cualquiera.
 *
 * La compuerta es la misma que ya gobierna editar un empleado
 * (`staff_list.can_edit`), así que ver un código es ahora una llamada explícita
 * y no un efecto de traer la fila.
 */
export async function fetchCredenciales(ids, { lanzar = false } = {}) {
    const unicos = [...new Set((ids || []).filter(Boolean))];
    if (!unicos.length) return new Map();
    const { data, error } = await supabase.rpc('get_employee_credenciales', { p_ids: unicos });
    if (error) { console.error('employees: fetchCredenciales failed:', error.message); if (lanzar) throw error; return new Map(); }
    return new Map((data || []).map((r) => [r.employee_id, r]));
}

/**
 * Los datos de dinero de un empleado: sueldo base, banco y número de cuenta.
 *
 * Van por RPC y no con la fila por el MISMO motivo que el código de carné:
 * `employees_safe` los publicaba a cualquiera que pudiera leer la vista, y el
 * módulo `staff_salary` —que la pantalla de Permisos deja prender y apagar— no
 * gateaba nada. Era una llave sin cerradura.
 *
 * **Sin la llave devuelve VACÍO, no error.** Es deliberado: quien no puede ver
 * salarios abre el expediente igual y ve un guión donde va el monto. Lanzar
 * convertiría «no te toca» en «se rompió», que es peor y además le dice al
 * navegador que ahí hay algo.
 *
 * Se piden TODOS de una en el arranque y no de a uno: Nómina calcula la
 * planilla sobre la lista completa, así que pedirlos por expediente obligaría a
 * una llamada por persona justo cuando más se necesitan juntos.
 */
export async function fetchSalarios(ids, { lanzar = false } = {}) {
    const unicos = [...new Set((ids || []).filter(Boolean))];
    if (!unicos.length) return new Map();
    const { data, error } = await supabase.rpc('get_employee_salarios', { p_ids: unicos });
    if (error) { console.error('employees: fetchSalarios failed:', error.message); if (lanzar) throw error; return new Map(); }
    return new Map((data || []).map((r) => [r.employee_id, r]));
}

/**
 * La identidad previsional: DUI, documento alterno, ISSS y AFP.
 *
 * Salieron de `employees_safe` el 2026-08-24 por el mismo motivo que el sueldo y
 * que el código de carné, pero con una diferencia que conviene tener presente:
 * ahí la protección existía por una coincidencia de configuración —los cuatro
 * cargos que abren un expediente eran los cuatro que tenían la llave—. Acá no
 * había coincidencia que valga. La policy de `employees` deja que **cualquier
 * sesión** lea las filas que no son de un superusuario, y el recorte por
 * sucursal lo hace el NAVEGADOR: el documento de identidad de las 47 personas
 * viajaba a cualquiera que abriera la consola.
 *
 * **Sin la llave devuelve lo PROPIO, no vacío.** Es la diferencia con
 * `fetchSalarios`: «Mi perfil» muestra el documento de uno mismo, y esconderle a
 * alguien su propio DUI no protege a nadie — rompe una pantalla. El servidor
 * resuelve las dos cosas en la misma consulta.
 */
export async function fetchIdentidades(ids, { lanzar = false } = {}) {
    const unicos = [...new Set((ids || []).filter(Boolean))];
    if (!unicos.length) return new Map();
    const { data, error } = await supabase.rpc('get_employee_identidad', { p_ids: unicos });
    if (error) { console.error('employees: fetchIdentidades failed:', error.message); if (lanzar) throw error; return new Map(); }
    return new Map((data || []).map((r) => [r.employee_id, r]));
}

/**
 * El gemelo de ESCRITURA de las dos anteriores.
 *
 * Hasta el 2026-09-03 la lectura de la ficha estaba partida en tres llaves y la
 * escritura era una sola: `staff_list.can_edit` alcanzaba para cambiarle a
 * cualquiera el sueldo y la cuenta donde se le deposita, **sin poder verlos**.
 * Hoy `authenticated` no tiene INSERT ni UPDATE sobre esas diez columnas y esta
 * función es el único camino.
 *
 * **Lanza y no devuelve vacío**, al revés que las de lectura. Ahí el silencio
 * muestra menos; acá sería un guardado falso — la pantalla diría «guardado»
 * sobre una ficha intacta, que es la familia de
 * `feedback_sin_policy_de_update_el_write_devuelve_cero`. Por eso el error sube.
 *
 * Es UNA llamada y no tres —una por llave— porque así o entran las dos tandas o
 * no entra ninguna: con tres, el sueldo puede guardarse y la identidad fallar, y
 * la ficha queda escrita por la mitad sin que acá se sepa cuál mitad.
 */
export async function guardarDatosProtegidos(employeeId, patch) {
    if (!employeeId || !patch || !Object.keys(patch).length) return;
    const { error } = await supabase.rpc('guardar_datos_protegidos_de_empleado', {
        p_id: employeeId, p_patch: patch,
    });
    if (error) throw error;
}

/**
 * ¿Este DUI está libre?
 *
 * Misma historia que el carné: la comprobación cruzaba contra el padrón que el
 * navegador ya tenía, y sin `dui` ahí no encontraría **nunca** un choque. No
 * fallaría al comprobar: guardaría, y recién ahí saltaría el índice único de la
 * base con un error de Postgres en pantalla.
 *
 * Devuelve `null` si no se pudo preguntar. Quien la llama distingue los tres
 * casos: `false` bloquea, `true` deja pasar, `null` deja seguir — porque la red
 * caída no puede impedir dar de alta a alguien, y el índice único de la base
 * sigue ahí como última palabra.
 */
export async function duiDisponible(dui, excluirId = null) {
    const { data, error } = await supabase.rpc('dui_disponible', {
        p_dui: String(dui || ''), p_excluir: excluirId,
    });
    if (error) { console.error('employees: duiDisponible failed:', error.message); return null; }
    return data;
}

/**
 * ¿Este código de carné está libre?
 *
 * La comprobación vivía en el navegador, cruzando contra la lista de empleados
 * ya cargada. Sin `code` en esa lista no encontraría nunca un choque —y un
 * choque sin detectar son dos personas con la misma contraseña—, así que la
 * pregunta la contesta el servidor sin devolver de quién es.
 */
export async function codigoDeCarneLibre(codigo, excluirId = null) {
    const { data, error } = await supabase.rpc('carne_disponible', {
        p_code: String(codigo || ''), p_excluir: excluirId,
    });
    if (error) { console.error('employees: codigoDeCarneLibre failed:', error.message); return null; }
    return data;
}

// ── EmployeeDetailView.jsx (timeline, VIEW employee_timeline) ───────────────

export function fetchEmployeeTimeline(employeeId) {
    return supabase.from('employee_timeline').select('*')
        .eq('employee_id', employeeId).order('event_date', { ascending: false });
}

// ── EmployeeFormModal.jsx ────────────────────────────────────────────────────

export function fetchEducationCatalogEntries() {
    return supabase.from('education_catalog_entries').select('category, value').order('value');
}

export function fetchLastTerminationEvent(employeeId) {
    return supabase.from('employee_events').select('date')
        .eq('employee_id', employeeId).eq('type', 'TERMINATION')
        .order('date', { ascending: false }).limit(1);
}

// ── Roster (lectura puntual — el upsert usa upsertWeeklyRoster de data/system) ─

export function fetchEmployeeRosterSchedule(employeeId, weekStart) {
    return supabase.from('employee_rosters').select('schedule_data')
        .eq('employee_id', employeeId).eq('week_start_date', weekStart).maybeSingle();
}

// ── Eventos (fire-and-forget — sin .select(), a diferencia de
// insertEmployeeEvent de data/system que sí devuelve la fila) ──────────────

export function insertEmployeeEventRaw(payload) {
    return supabase.from('employee_events').insert([payload]);
}

/** Igual, pero devuelve el id de la fila (`{ data: { id } }`): el contrato nuevo amarra su fin de contrato. */
export function insertEmployeeEventConId(payload) {
    return supabase.from('employee_events').insert([payload]).select('id').single();
}

// ── Asistencia ────────────────────────────────────────────────────────────

// Paginada (auditoría 2026-10-21): era un `select('*')` sin `range` ni orden,
// y con 14 o 62 días de la red entera el techo de 1000 filas cortaba en
// silencio — la gente salía ausente o sin salida. Con `completo: true`, una
// página que falla devuelve error en vez de una lista a medias.
export async function fetchAttendanceSince(sinceIso) {
    const filas = await fetchAllRows(() => supabase.from('attendance').select('*')
        .gte('timestamp', sinceIso).order('timestamp').order('id'), { completo: true });
    if (!filas) return { data: null, error: new Error('No se pudieron leer todas las marcaciones.') };
    return { data: filas, error: null };
}

/** Las que entraron después de la última leída. Por `id` y no por hora: usa la
 *  clave primaria, así que cuesta lo mismo con cien marcas que con cien mil, y
 *  trae también la que un quiosco sin internet manda tarde. */
export async function fetchMarcasDespuesDe(ultimoId, desdeIso) {
    const filas = await fetchAllRows(() => supabase.from('attendance').select('*')
        .gt('id', ultimoId).gte('timestamp', desdeIso).order('id'), { completo: true });
    if (!filas) return { data: null, error: new Error('No se pudieron leer las marcas nuevas.') };
    return { data: filas, error: null };
}

/**
 * Quiénes marcaron cada día entre `desde` y `hasta` (AAAA-MM-DD, días de El
 * Salvador): `{ 'AAAA-MM-DD': Set(employee_id) }`. Es lo que necesita
 * «Asistencia de la semana» para ir a semanas anteriores: la copia del store
 * sólo trae los últimos días. Una semana de toda la red pasa de 1000
 * marcaciones, así que se pagina (`fetchAllRows`); devuelve null si falla.
 */
export async function fetchPresentesPorDia(desde, hasta) {
    // El día de El Salvador empieza a las 06:00 UTC (UTC−6, sin horario de verano).
    const filas = await fetchAllRows(() => supabase.from('attendance').select('id, employee_id, timestamp')
        .gte('timestamp', `${desde}T06:00:00Z`).lt('timestamp', `${sumarDias(hasta, 1)}T06:00:00Z`).order('id'), { completo: true });
    if (!filas) return null;
    const porDia = {};
    for (const a of filas) {
        const dia = diaSV(a.timestamp);
        (porDia[dia] ??= new Set()).add(String(a.employee_id));
    }
    return porDia;
}

/**
 * Insertar una marcación. Si es un marcaje MANUAL de auditoría
 * (`details.manualAudit`), se anota `ATTENDANCE_PUNCH_MANUAL_ADDED` (D3,
 * 2026-09-28): es alguien escribiendo una hora de trabajo ajena, y la entrada
 * tiene que existir la cargue quien la cargue. Las marcaciones del kiosco no
 * llevan esa marca y no se anotan acá.
 */
export async function insertAttendancePunch(payload) {
    const res = await supabase.from('attendance').insert([payload]).select().single();
    if (!res?.error && payload?.details?.manualAudit) {
        anotar('ATTENDANCE_PUNCH_MANUAL_ADDED', payload.employee_id != null ? String(payload.employee_id) : null, {
            employeeId: payload.employee_id,
            date: payload.timestamp ? diaSV(payload.timestamp) : null,
            type: payload.type,
            reason: payload.details.reason ?? null,
        });
    }
    return res;
}

export function deleteAttendancePunch(punchId) {
    return supabase.from('attendance').delete().eq('id', punchId);
}

export function fetchAttendancePunchDetails(punchId) {
    return supabase.from('attendance').select('details').eq('id', punchId).single();
}

export function updateAttendancePunch(punchId, patch) {
    return supabase.from('attendance').update(patch).eq('id', punchId);
}

// Cerrar o reabrir la cuenta de acceso de una persona, MIRANDO la respuesta.
// `functions.invoke` no rechaza la promesa cuando la función falla: devuelve
// `{ error }` o el cuerpo `{ ok: false }`. Con un `.catch` y nada más, una baja
// podía dejar la cuenta abierta y una recontratación dejarla cerrada, y nadie
// se enteraba. El cambio en la ficha ya está hecho a esta altura, así que el
// mensaje lo dice.
export async function cuentaDeAcceso(employeeId, action) {
    const { data, error } = await supabase.functions.invoke('disable-employee-auth', {
        body: { employeeId, action },
    });
    if (error || data?.ok === false) {
        const motivo = error?.message || data?.error || 'sin respuesta';
        throw Object.assign(new Error(action === 'disable'
            ? `La baja quedó registrada, pero no se pudo cerrar su acceso al portal (${motivo}). Avisa a Soporte.`
            : `El cambio quedó registrado, pero no se pudo reabrir su acceso al portal (${motivo}). Avisa a Soporte.`), { userFacing: true });
    }
}

// ── Al ENLAZAR un alta con una ficha que ya existe ──────────────────────────
//
// Trae los doce campos que el padrón no publica (DUI y su expedición, el
// documento alterno, ISSS, AFP, sueldo, banco, cuenta, código y PIN): sin
// ellos, guardar el enlace los escribiría en blanco sobre la persona. Ver
// `utils/fichaDelEmpleado.js` (vive acá desde el 2026-10-15: lo usan el portal
// y la app).
//
// LANZA si alguna lectura falla (2026-10-14). Antes cada una caía a un `Map`
// vacío, y «no pude leer» se veía igual que «no tiene»: el formulario quedaba
// con el sueldo, la cuenta y el ISSS en blanco y el código aleatorio, y
// guardar escribía ESO sobre la ficha existente. Quien llama marca la ficha
// como cargada sólo cuando esto vuelve bien, y hasta entonces no se guarda.
export async function traerLoQueFaltaDeLaFicha(id) {
    if (!id) return {};
    const [ident, sal, cred] = await Promise.all([
        fetchIdentidades([id], { lanzar: true }),
        fetchSalarios([id], { lanzar: true }),
        fetchCredenciales([id], { lanzar: true }),
    ]);
    const i = ident.get(id) || {};
    const s = sal.get(id) || {};
    const c = cred.get(id) || {};
    const fuera = {
        dui: i.dui, alt_identity_document: i.alt_identity_document,
        isss_number: i.isss_number, afp_number: i.afp_number,
        dui_lugar_expedicion: i.dui_lugar_expedicion,
        dui_fecha_expedicion: i.dui_fecha_expedicion,
        dui_fecha_vencimiento: i.dui_fecha_vencimiento,
        base_salary: s.base_salary, bank_name: s.bank_name, account_number: s.account_number,
        code: c.code, kiosk_pin: c.kiosk_pin,
    };
    // Un `null` no se propone: dejaría el campo vacío igual y además pisaría lo
    // que alguien acabe de escribir mientras esto viajaba por la red.
    return Object.fromEntries(Object.entries(fuera).filter(([, v]) => v !== null && v !== undefined && v !== ''));
}

/**
 * La última baja de cada persona: motivo, fecha y la sucursal y el cargo que
 * tenía. Hace falta porque la baja BORRA `branch_id` y `role_id` de la ficha
 * (para que no cuente en ninguna sala), y el listado quedaba agrupando a toda
 * la gente dada de baja bajo «Sin sucursal asignada» con el aviso de «falta
 * elegirles una sede» (2026-11-11). Lo que tenía vive en `previousValues` del
 * evento, que es lo mismo que usa la reversión.
 *
 * Paginada aunque hoy sean pocas: el historial no se purga. Sin permiso para
 * leer eventos ajenos devuelve lo que el RLS deje, y la tarjeta cae a «Inactivo».
 */
export async function fetchUltimasBajas() {
    const filas = await fetchAllRows(() => supabase.from('employee_events')
        // El cierre (finiquito, devolución, ISSS/AFP, constancia, carta) para
        // el aviso «bajas con el cierre pendiente» (2026-11-14). Sólo las
        // claves, no el `metadata` entero: lleva la liquidación y las notas.
        .select('id, employee_id, date, motivo:metadata->>terminationReason, estado:metadata->>status, sucursal:metadata->previousValues->>branch_id, cargo:metadata->previousValues->>role_id, '
            + 'hasFiniquito:metadata->hasFiniquito, entregoActivos:metadata->entregoActivos, activosDevueltos:metadata->activosDevueltos, '
            + 'avisoIsssAfp:metadata->avisoIsssAfp, constanciaEntregada:metadata->constanciaEntregada, cartaEntregada:metadata->cartaEntregada, '
            + 'porContratoNuevo:metadata->porContratoNuevo')
        .eq('type', 'TERMINATION').order('id'));
    return filas || [];
}

/**
 * Cambia si la persona marca asistencia. `desde` en `null` = siempre. La base
 * comprueba el permiso, firma y anota. Devuelve `{ data, error }`.
 */
export function ponerMarcaAsistencia(empleadoId, { marca, motivo = null, desde = null }) {
    return supabase.rpc('poner_marca_asistencia', { p_empleado: empleadoId, p_marca: marca, p_motivo: motivo, p_desde: desde });
}

/**
 * Marca o desmarca al propietario, y si sale en la planilla. La base pide el
 * permiso de editar salarios, firma y anota. Devuelve `{ data, error }`.
 */
export function marcarPropietario(empleadoId, { propietario, enPlanilla = false }) {
    return supabase.rpc('marcar_propietario', { p_empleado: empleadoId, p_propietario: propietario, p_en_planilla: enPlanilla });
}
