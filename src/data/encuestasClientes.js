import { supabase } from '../supabaseClient';
import { anotar } from './audit';
import { signPhotosDeep } from '../utils/storageFiles';
import { ordenarSucursales } from '../constants/erp';

/**
 * Encuestas a clientes — migración `encuestas_clientes_base`.
 *
 * El diseño (nombre, cuestionario, canales, fechas, sucursales) se escribe
 * directo: el RLS exige el permiso de diseñar y un trigger rechaza cualquier
 * cambio fuera de borrador. Lo que mueve el CICLO —enviar, aprobar, publicar,
 * cerrar, duplicar— va por RPC, que firma y deja el historial.
 *
 * Ninguna lista se acerca a 1000 filas: son decenas de encuestas al año.
 */

const sinError = ({ data, error }) => {
    if (error) throw error;
    return data;
};

const CAMPOS_DISENO = [
    'nombre', 'objetivo', 'cuestionario', 'canales', 'alcance', 'meta_total', 'fecha_inicio', 'fecha_fin',
    'incentivo_tipo', 'incentivo_puntos', 'incentivo_descripcion', 'texto_consentimiento',
    'mensaje_bienvenida', 'mensaje_cierre', 'zonas_campo',
];

// ── Catálogos ──────────────────────────────────────────────────────────────

/** Las sucursales donde se atiende clientes (no bodega ni administración). */
export async function fetchSalas() {
    const data = sinError(await supabase.from('branches').select('id, name').eq('type', 'FARMACIA'));
    return ordenarSucursales(data);
}

export async function fetchDimensiones() {
    return sinError(await supabase.from('encuesta_cliente_dimensiones')
        .select('clave, nombre, descripcion, color, activo, orden').order('orden')) || [];
}

export async function guardarDimension(dim, nueva) {
    const fila = { nombre: dim.nombre.trim(), descripcion: dim.descripcion?.trim() || null, activo: dim.activo !== false };
    const q = nueva
        ? supabase.from('encuesta_cliente_dimensiones').insert({ ...fila, clave: dim.clave, orden: dim.orden ?? 99 }).select().single()
        : supabase.from('encuesta_cliente_dimensiones').update(fila).eq('clave', dim.clave).select().single();
    const data = sinError(await q);
    anotar(nueva ? 'ENCUESTA_CLIENTE_DIMENSION_CREAR' : 'ENCUESTA_CLIENTE_DIMENSION_EDITAR', data.clave, fila);
    return data;
}

/** Tickets de los últimos 30 días por sucursal, para sugerir la muestra. */
export async function fetchPoblacion() {
    const data = sinError(await supabase.rpc('encuesta_cliente_poblacion'));
    return Object.fromEntries((data || []).map((r) => [r.branch_id, r.tickets]));
}

// ── Encuestas ──────────────────────────────────────────────────────────────

const LISTA_SELECT = 'id, nombre, objetivo, es_plantilla, estado, version, origen_id, canales, alcance, meta_total, '
    + 'fecha_inicio, fecha_fin, incentivo_tipo, incentivo_puntos, created_by, created_at, updated_at, '
    + 'enviada_at, aprobada_at, publicada_at, cerrada_at, cuestionario, zonas_campo, sucursales:encuesta_cliente_sucursales(branch_id, meta)';

export async function fetchEncuestas() {
    return sinError(await supabase.from('encuestas_cliente').select(LISTA_SELECT)
        .order('updated_at', { ascending: false })) || [];
}

export async function fetchEncuesta(id) {
    return sinError(await supabase.from('encuestas_cliente')
        .select('*, sucursales:encuesta_cliente_sucursales(branch_id, meta, token, token_tablet)').eq('id', id).maybeSingle());
}

export async function fetchEventos(id) {
    return sinError(await supabase.from('encuesta_cliente_eventos')
        .select('id, tipo, comentario, autor_id, created_at').eq('encuesta_id', id).order('created_at', { ascending: false })) || [];
}

/** Lo que falta para poder enviarla a revisión. Vacío = lista. */
export async function fetchProblemas(id) {
    return sinError(await supabase.rpc('encuesta_cliente_problemas', { p_id: id })) || [];
}

export async function crearEncuesta({ nombre, es_plantilla = false }) {
    const data = sinError(await supabase.from('encuestas_cliente')
        .insert({ nombre: nombre.trim(), es_plantilla }).select('id').single());
    anotar('ENCUESTA_CLIENTE_CREAR', data.id, { nombre, es_plantilla });
    return data.id;
}

/**
 * Guarda el diseño. El constructor lo llama solo, unos instantes después de
 * cada cambio: por eso no se anota cada vez en la bitácora (sería una entrada
 * por tecla) — el historial que importa es el del ciclo.
 */
export async function guardarDiseno(id, cambios) {
    // Sin bitácora a propósito (exención en scripts/auditoria-barrido.mjs): es
    // el autoguardado en cada pausa al teclear; lo que se audita es el ciclo.
    const fila = {};
    for (const k of CAMPOS_DISENO) if (k in cambios) fila[k] = cambios[k];
    if (!Object.keys(fila).length) return null;
    return sinError(await supabase.from('encuestas_cliente').update(fila).eq('id', id).select('id, updated_at').single());
}

/**
 * Deja las sucursales exactamente como `lista` ([{ branch_id, meta }]). Se
 * actualizan las que siguen —no se borran y recrean— para que el QR de cada
 * una conserve su token.
 */
export async function guardarSucursales(id, lista, actuales) {
    const quedan = new Set(lista.map((s) => s.branch_id));
    const habia = new Map((actuales || []).map((s) => [s.branch_id, s]));
    const quitar = [...habia.keys()].filter((b) => !quedan.has(b));
    const nuevas = lista.filter((s) => !habia.has(s.branch_id));
    const cambian = lista.filter((s) => habia.has(s.branch_id) && (habia.get(s.branch_id).meta ?? null) !== (s.meta ?? null));
    if (quitar.length) {
        sinError(await supabase.from('encuesta_cliente_sucursales').delete().eq('encuesta_id', id).in('branch_id', quitar));
    }
    if (nuevas.length) {
        sinError(await supabase.from('encuesta_cliente_sucursales')
            .insert(nuevas.map((s) => ({ encuesta_id: id, branch_id: s.branch_id, meta: s.meta ?? null }))));
    }
    for (const s of cambian) {
        sinError(await supabase.from('encuesta_cliente_sucursales').update({ meta: s.meta ?? null })
            .eq('encuesta_id', id).eq('branch_id', s.branch_id));
    }
    if (quitar.length || nuevas.length || cambian.length) {
        anotar('ENCUESTA_CLIENTE_SUCURSALES', id, {
            quitadas: quitar, agregadas: nuevas.map((s) => s.branch_id), metas: cambian.map((s) => [s.branch_id, s.meta ?? null]),
        });
    }
}

/**
 * La fila de guardado de las sucursales de una encuesta, para el portal y la
 * app. Cada cambio espera `retardo` ms (la meta se escribe tecla por tecla) y
 * los guardados salen DE A UNO, cada uno comparando contra lo que dejó el
 * anterior. Antes salían en paralelo contra la misma foto: escribir «120»
 * podía dejar 12 en la base —la meta que cierra sola la encuesta— y marcar dos
 * sucursales rápido insertaba la misma fila dos veces.
 *
 * `vaciar()` guarda ya lo pendiente y resuelve `true` si quedó guardado.
 *
 * @param {string} id
 * @param {{ retardo?: number, alEstado?: (e: string) => void, alGuardar?: () => void, alFallar?: (err: unknown) => void }} [opciones]
 */
export function filaDeSucursales(id, { retardo = 600, alEstado, alGuardar, alFallar } = {}) {
    let guardadas = [];
    let ultima = null;
    let temporizador = null;
    let cadena = Promise.resolve(true);
    const vaciar = () => {
        clearTimeout(temporizador);
        temporizador = null;
        cadena = cadena.then(async () => {
            if (!ultima) return true;
            const lista = ultima;
            ultima = null;
            alEstado?.('guardando');
            try {
                await guardarSucursales(id, lista, guardadas);
                guardadas = lista;
                alEstado?.(ultima ? 'pendiente' : 'listo');
                alGuardar?.();
                return true;
            } catch (err) {
                alEstado?.('error');
                alFallar?.(err);
                return false;
            }
        });
        return cadena;
    };
    return {
        /** Lo que hay en la base (al cargar o recargar la encuesta). */
        reiniciar(lista) { guardadas = lista || []; ultima = null; clearTimeout(temporizador); },
        cambiar(lista) {
            ultima = lista;
            alEstado?.('pendiente');
            clearTimeout(temporizador);
            temporizador = setTimeout(vaciar, retardo);
        },
        vaciar,
        guardadas: () => guardadas,
    };
}

export async function borrarEncuesta(id, nombre) {
    const data = sinError(await supabase.from('encuestas_cliente').delete().eq('id', id).select('id'));
    // Sin policy que lo permita (no es borrador) el delete devuelve cero filas
    // sin error: se dice, no se celebra.
    if (!data?.length) throw new Error('Sólo se puede borrar un borrador.');
    anotar('ENCUESTA_CLIENTE_BORRAR', id, { nombre });
}

// ── El ciclo ───────────────────────────────────────────────────────────────

const ciclo = (fn, accion) => async (id, args = {}) => {
    const data = sinError(await supabase.rpc(fn, { p_id: id, ...args }));
    anotar(accion, String(data?.id || id), args);
    return data;
};

export const enviarARevision = (id, nota) =>
    ciclo('encuesta_cliente_enviar', 'ENCUESTA_CLIENTE_ENVIAR')(id, { p_nota: nota || null });
export const revisarEncuesta = (id, decision, comentario) =>
    ciclo('encuesta_cliente_revisar', decision === 'aprobar' ? 'ENCUESTA_CLIENTE_APROBAR' : 'ENCUESTA_CLIENTE_RECHAZAR')(
        id, { p_decision: decision, p_comentario: comentario || null });
export const publicarEncuesta = (id) => ciclo('encuesta_cliente_publicar', 'ENCUESTA_CLIENTE_PUBLICAR')(id);
export const cerrarEncuesta = (id, motivo) =>
    ciclo('encuesta_cliente_cerrar', 'ENCUESTA_CLIENTE_CERRAR')(id, { p_motivo: motivo || null });
export const archivarEncuesta = (id) => ciclo('encuesta_cliente_archivar', 'ENCUESTA_CLIENTE_ARCHIVAR')(id);

/** Duplica y devuelve el id de la copia (un borrador nuevo). */
export async function duplicarEncuesta(id, comoPlantilla = false) {
    const nuevo = sinError(await supabase.rpc('encuesta_cliente_duplicar', { p_id: id, p_como_plantilla: comoPlantilla }));
    anotar('ENCUESTA_CLIENTE_DUPLICAR', nuevo, { origen: id, plantilla: comoPlantilla });
    return nuevo;
}

// ── Personas (para el historial) ───────────────────────────────────────────

export async function fetchPersonas(ids) {
    const unicos = [...new Set((ids || []).filter(Boolean))];
    if (!unicos.length) return {};
    const data = sinError(await supabase.from('employees_safe').select('id, name, photo_url').in('id', unicos));
    const firmadas = await signPhotosDeep(data || []);
    return Object.fromEntries((firmadas || []).map((e) => [e.id, { ...e, photo: e.photo || e.photo_url }]));
}

// ── Captura (fase 2) ───────────────────────────────────────────────────────
//
// Las respuestas sólo entran por funciones de la base, que validan contra el
// cuestionario aprobado. El error que lanzan ya viene en palabras del cliente
// («Ese teléfono ya respondió esta encuesta este mes»), así que se pasa tal cual.

const SIN_RED = /failed to fetch|load failed|networkerror|network request failed/i;

/**
 * El error en palabras de quien lo lee. Sin red, postgrest-js arma
 * «TypeError: Failed to fetch» (o «Load failed» en Safari): eso no se le
 * muestra a un cliente.
 */
export const mensajeDe = (error) => {
    const crudo = String(error?.message || error || '');
    if (SIN_RED.test(crudo)) return new Error('Sin conexión. Revisa el internet e intenta de nuevo.');
    return new Error((crudo || 'No se pudo enviar').replace(/^.*?:\s(?=[A-ZÁÉÍÓÚ¡¿])/, ''));
};

/**
 * Una referencia por respuesta, que viaja con cada intento de enviarla: si la
 * red se corta DESPUÉS de que entró, reintentar devuelve la misma en vez de
 * guardar otra.
 */
export const nuevaReferencia = () => (globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = Math.floor(Math.random() * 16);
        return (c === 'x' ? r : ((r % 4) + 8)).toString(16);
    }));

/** La encuesta de un QR, sin sesión. `{ estado: 'abierta' | 'cerrada' | 'aun_no' | 'no_disponible' | 'no_existe', … }` */
export async function fetchEncuestaPublica(token) {
    const { data, error } = await supabase.rpc('encuesta_publica', { p_token: token });
    if (error) throw mensajeDe(error);
    return data;
}

/**
 * Responder desde el QR o la tablet, sin sesión. Si es tablet o QR lo decide
 * la base por el token (la tablet tiene el suyo): el navegador no lo elige.
 */
export async function responderEncuestaPublica(token, { respuestas, contacto, dispositivo, segundos, referencia }) {
    const { data, error } = await supabase.rpc('encuesta_publica_responder', {
        p_token: token, p_respuestas: respuestas, p_contacto: contacto || null,
        p_dispositivo: dispositivo, p_duracion: segundos ?? null, p_ref: referencia || null,
    });
    if (error) throw mensajeDe(error);
    return data;
}

/** Las encuestas que se pueden aplicar hoy, con sus sucursales y avance. */
export async function fetchParaAplicar() {
    return sinError(await supabase.rpc('encuestas_para_aplicar')) || [];
}

/** Guardar una entrevista. Quien entrevista lo firma la base. */
export async function guardarEntrevista(encuestaId, branchId, { respuestas, contacto, segundos, referencia }) {
    const { data, error } = await supabase.rpc('encuesta_cliente_entrevistar', {
        p_id: encuestaId, p_branch: branchId, p_respuestas: respuestas,
        p_contacto: contacto || null, p_duracion: segundos ?? null, p_ref: referencia || null,
    });
    if (error) throw mensajeDe(error);
    const r = /** @type {{ id?: string, repetida?: boolean } | null} */ (data);
    if (!r?.repetida) anotar('ENCUESTA_CLIENTE_ENTREVISTA', r?.id, { encuesta: encuestaId, sucursal: branchId });
    return data;
}

/**
 * Guardar una entrevista de CAMPO: sin sucursal, con dónde se hizo.
 * `ubicacion` = { lugar?, lat?, lng?, precision?, zona? } — la base exige el
 * lugar o las coordenadas, y la zona si la encuesta tiene zonas.
 */
export async function guardarEntrevistaCampo(encuestaId, ubicacion, { respuestas, contacto, segundos, referencia }) {
    const { data, error } = await supabase.rpc('encuesta_cliente_entrevistar_campo', {
        p_id: encuestaId, p_respuestas: respuestas, p_ubicacion: ubicacion || {},
        p_contacto: contacto || null, p_duracion: segundos ?? null, p_ref: referencia || null,
    });
    if (error) throw mensajeDe(error);
    const r = /** @type {{ id?: string, repetida?: boolean } | null} */ (data);
    if (!r?.repetida) anotar('ENCUESTA_CLIENTE_ENTREVISTA', r?.id, { encuesta: encuestaId, campo: ubicacion?.lugar || true, zona: ubicacion?.zona || null });
    return data;
}

/** Dónde se hicieron las de campo: los puntos del mapa y el resumen por lugar. */
export async function fetchUbicaciones(id) {
    return sinError(await supabase.rpc('encuesta_cliente_ubicaciones', { p_id: id })) || { puntos: [], por_lugar: [] };
}

/** Avance de una encuesta: total, por sucursal (con su token), por canal y por día. */
export async function fetchAvance(id) {
    return sinError(await supabase.rpc('encuesta_cliente_avance', { p_id: id }));
}

// ── Incentivos (fase 3) ────────────────────────────────────────────────────

/** Los incentivos de una encuesta, con el contacto de la respuesta. */
export async function fetchIncentivos(id) {
    return sinError(await supabase.rpc('encuesta_cliente_incentivos_de', { p_id: id })) || [];
}

/** Quien entrevista confirma que entregó la muestra médica. */
export async function marcarMuestraEntregada(respuestaId) {
    const { data, error } = await supabase.rpc('encuesta_cliente_muestra_entregada', { p_respuesta: respuestaId });
    if (error) throw mensajeDe(error);
    anotar('ENCUESTA_CLIENTE_MUESTRA_ENTREGADA', respuestaId, {});
    return data;
}

/** Asignar a mano la ficha de unos puntos pendientes (se acreditan en el acto). */
export async function asignarIncentivo(incentivoId, customerId) {
    const { data, error } = await supabase.rpc('encuesta_cliente_asignar_incentivo', { p_inc: incentivoId, p_customer: customerId });
    if (error) throw mensajeDe(error);
    const r = /** @type {{ estado?: string } | null} */ (data);
    anotar('ENCUESTA_CLIENTE_PUNTOS_ASIGNADOS', incentivoId, { customer_id: customerId, estado: r?.estado });
    return data;
}

// ── Resultados (fase 4) ────────────────────────────────────────────────────
//
// Todo se cuenta en la base y llega como un solo objeto: las respuestas crecen
// sin techo y PostgREST corta en 1000 sin avisar.

/** NPS, dimensiones, distribución por pregunta, por sucursal y por canal. */
// `filtros`: lo que arma `filtrosParaLaBase` (fechas, entrevistador, zona,
// una respuesta); `null` = sin filtro. El filtro lo aplica la base.
export async function fetchResultados(id, branchId = null, filtros = null) {
    return sinError(await supabase.rpc('encuesta_cliente_resultados', { p_id: id, p_branch: branchId, p_filtros: filtros }));
}

/** Las respuestas abiertas, las 400 más recientes. */
export async function fetchComentarios(id, branchId = null, filtros = null) {
    return sinError(await supabase.rpc('encuesta_cliente_comentarios', { p_id: id, p_branch: branchId, p_filtros: filtros })) || [];
}

/** Las rondas de la misma encuesta (versiones publicadas), con su NPS. */
export async function fetchRondas(id) {
    return sinError(await supabase.rpc('encuesta_cliente_rondas', { p_id: id })) || [];
}

/** Una fila por respuesta, para el CSV. */
export async function fetchRespuestasParaExportar(id, branchId = null, filtros = null) {
    return sinError(await supabase.rpc('encuesta_cliente_respuestas_para_exportar', { p_id: id, p_branch: branchId, p_filtros: filtros })) || [];
}

/** El resumen de IA guardado y cuántos comentarios nuevos entraron desde entonces. */
export async function fetchResumen(id, branchId = null) {
    return sinError(await supabase.rpc('encuesta_cliente_resumen', { p_id: id, p_branch: branchId }));
}

/** La lectura de Saly de los resultados guardada, y cuántas respuestas entraron desde entonces. */
export async function fetchLectura(id, branchId = null) {
    return sinError(await supabase.rpc('encuesta_cliente_lectura', { p_id: id, p_branch: branchId }));
}

/** Guarda la lectura para todos. `respuestasN`: cuántas respuestas leyó Saly. */
export async function guardarLectura(id, branchId, texto, respuestasN) {
    return sinError(await supabase.rpc('encuesta_cliente_guardar_lectura', {
        p_id: id, p_branch: branchId, p_texto: texto, p_respuestas_n: respuestasN,
    }));
}

/** Guarda el resumen para que todos lo vean sin volver a llamar a la IA. */
export async function guardarResumen(id, branchId, texto, hasta) {
    return sinError(await supabase.rpc('encuesta_cliente_guardar_resumen', {
        p_id: id, p_branch: branchId, p_texto: texto, p_hasta: hasta,
    }));
}

/** Los lugares de campo ya usados por todo el equipo, para sugerirlos (ver `utils/lugaresDeCampo.js`). */
export async function fetchLugaresDeCampo() {
    return sinError(await supabase.rpc('encuesta_cliente_lugares_de_campo')) || [];
}
