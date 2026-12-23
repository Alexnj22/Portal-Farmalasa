// Bloque 6.A — capa de datos, entidad "customers". Extraído de
// WidgetAnnulmentRequest.jsx (ClientChangeForm): búsqueda server-side
// sobre el listado completo de clientes (23K+ filas) por tokens —
// cada token hace OR sobre search_name/nit/dui/phone/erp_id.
import { supabase } from '../supabaseClient';
import { anotar } from './audit';
import { mensajeAmigable } from '../utils/errorMessages';

/**
 * Buscar clientes con la regla del portal (`busqueda_clientes` en la base:
 * nombre, NIT, DUI, NRC, teléfonos, correo y código, con respaldo aproximado).
 * Devuelve `{ data, error, aproximado }` con las filas en orden de relevancia.
 * docs/planes-cerrados/PLAN-BUSQUEDA-UNIFICADA-2026-09-25.md.
 *
 * Reemplaza a `searchCustomersByTokens` (un `.or()` de `ilike` por palabra) y a
 * `searchCustomersByName` de cotizaciones (la frase entera, sin quitar tildes).
 */
export async function buscarClientes(texto, { select = 'id, name, nit, dui, phone, erp_id', limite = 30 } = {}) {
    const q = String(texto ?? '').trim();
    if (!q) return { data: [], error: null, aproximado: false };
    const { data: r, error } = await supabase.rpc('buscar_clientes_ids', { p_q: q, p_limite: limite });
    if (error) return { data: null, error, aproximado: false };
    const ids = (r?.ids ?? []).map(Number);
    if (!ids.length) return { data: [], error: null, aproximado: false };
    const { data, error: e2 } = await supabase.from('customers').select(select).in('id', ids);
    if (e2) return { data: null, error: e2, aproximado: false };
    const pos = new Map(ids.map((id, i) => [id, i]));
    const filas = [...(data ?? [])].sort((a, b) => pos.get(Number(a.id)) - pos.get(Number(b.id)));
    return { data: filas, error: null, aproximado: !!r?.aproximado };
}

// ── Módulo de Clientes ───────────────────────────────────────────────────────
//
// Todo pasa por RPC y **nada se filtra en el navegador**: son 24,502 fichas y
// PostgREST corta en 1000 sin avisar, así que un `select()` acá traería el 4%
// del catálogo y la vista mostraría números falsos con toda naturalidad.
// Filtrar, ordenar y paginar viven en `get_customers_page`.

/** Una página de la lista. Devuelve `{ total, rows }` — `total` es el conteo del
 *  filtro completo, no el de la página, que es lo que necesita el paginador. */
export async function fetchCustomersPage({
    search, categoria, departamento, municipio, ficha, erp,
    actividad, revisar, mostrador, sort, dir, page = 1, pageSize = 25,
} = {}) {
    const { data, error } = await supabase.rpc('get_customers_page', {
        p_search:       search || null,
        p_categoria:    categoria || null,
        p_departamento: departamento || null,
        p_municipio:    municipio || null,
        p_ficha:        ficha || null,
        p_erp:          erp || null,
        p_actividad:    actividad || null,
        p_revisar:      revisar || null,
        p_mostrador:    mostrador || null,
        p_sort:         sort || 'nombre',
        p_dir:          dir || 'asc',
        p_limit:        pageSize,
        p_offset:       (page - 1) * pageSize,
    });
    if (error) throw error;
    return { total: data?.total ?? 0, rows: data?.rows ?? [], aproximado: !!data?.aproximado };
}

/**
 * El programa y el nivel de Puntos Salud de HOY de las fichas de una página
 * (`clientes_niveles`, 2026-11-15). Devuelve `{ [id]: { programa, rango,
 * nivel, nivel_nombre, compra_12m } }`. `programa` es 'socio', 'mayorista',
 * 'empresa', 'fuera' o 'mostrador'; sólo los dos primeros traen nivel.
 * La base acepta hasta 200 ids: la página nunca pasa de 100.
 */
export async function fetchNivelesDeClientes(ids) {
    const lista = [...new Set((ids || []).filter((x) => x != null))];
    if (!lista.length) return {};
    const { data, error } = await supabase.rpc('clientes_niveles', { p_ids: lista });
    if (error) throw error;
    const filas = /** @type {Array<{ id: number } & Record<string, any>>} */ (data || []);
    return Object.fromEntries(filas.map((r) => [r.id, r]));
}

export async function fetchCustomersStats() {
    const { data, error } = await supabase.rpc('get_customers_stats');
    if (error) throw error;
    if (data?.error) throw new Error(data.error);
    return data || {};
}

/** Ficha + actividad + últimas 12 facturas + bitácora, en una sola llamada. */
export async function fetchCustomerDetail(id) {
    const { data, error } = await supabase.rpc('get_customer_detail', { p_id: id });
    if (error) throw error;
    if (data?.error) throw new Error(data.error);
    return data || {};
}

/**
 * A nombre de quién pide crédito fiscal desde la app de clientes. Sólo hay fila
 * si el contribuyente es OTRA persona o empresa; sin fila, vale su propia ficha.
 */
export async function fetchCreditoFiscalDeLaApp(id) {
    // Los tipos de la base la traen cuando la tabla llegue a producción (`tipos:base`).
    const base = /** @type {any} */ (supabase);
    const { data, error } = await base.from('app_cliente_contribuyente')
        .select('nombre, nit, nrc, giro, direccion, departamento, municipio, distrito, updated_at')
        .eq('customer_id', id).maybeSingle();
    if (error) throw error;
    return data ? { ...data, lugar: [data.distrito, data.municipio, data.departamento].filter(Boolean).join(', ') } : null;
}

// El servidor devuelve códigos, no prosa, para que el mensaje se escriba una
// sola vez y del lado que sabe redactarlo (§34.8: qué pasó y qué hacer).
const ERRORES = {
    FORBIDDEN:                    'No tienes permiso para editar clientes.',
    NO_EXISTE:                    'Ese cliente ya no existe. Recarga la lista.',
    ES_MOSTRADOR:                 'Es un cliente genérico del mostrador. No lleva datos fiscales.',
    NOMBRE_VACIO:                 'El nombre no puede quedar vacío.',
    NOMBRE_DUPLICADO:             'Ya existe otro cliente con ese nombre. Búscalo y edita ese.',
    CATEGORIA_INVALIDA:           'Esa categoría no es una de las seis válidas.',
    RETENCION_INVALIDA:           'La retención va de 0 a 100.',
    GEO_INCOHERENTE:              'El departamento, el municipio y el distrito no se corresponden.',
    DUI_INVALIDO:                 'El DUI no pasa el dígito verificador. Revisa los números.',
    NIT_INVALIDO:                 'El NIT no pasa el dígito verificador. Revisa los números.',
    GIRO_INVALIDO:                'El giro no está en el catálogo de actividades del MH. Elígelo de la lista.',
    TELEFONO_INVALIDO:            'El teléfono debe tener 8 dígitos, o 503 + 8.',
    REQUIERE_CONFIRMACION_FISCAL: 'Son datos que se declaran al MH. Confirma el cambio.',
    NOMBRE_INCOMPLETO:            'Escribe nombre y apellido.',
    NOMBRE_DE_OTRA_PERSONA:       'Ya hay un cliente con ese nombre y otro DUI. Búscalo. Si es la misma persona, corrige sus datos; si no, agrega el segundo apellido.',
    DUI_POR_CONFIRMAR:            'Este cliente se registró en la app y falta ver su DUI. Confírmalo con «DUI visto».',
    FALTA_DOCUMENTO:              'Falta el documento: DUI o NIT (pasaporte si es extranjero).',
};

/** El código crudo del RPC, para que la vista pueda reaccionar a uno puntual
 *  (`REQUIERE_CONFIRMACION_FISCAL` abre el diálogo en vez de mostrar un error). */
export function codigoDeError(err) {
    const msg = err?.message || '';
    return Object.keys(ERRORES).find(c => msg.includes(c)) || null;
}

export function mensajeDeError(err) {
    return ERRORES[codigoDeError(err)] || mensajeAmigable(err, 'No se pudo guardar. Intenta de nuevo.');
}

/**
 * Guarda la ficha. **Es el único camino de escritura** — `customers` no tiene
 * policy de UPDATE, así que no hay forma de escribirla salteándose este RPC, ni
 * desde acá ni desde ningún otro lado.
 *
 * Solo viajan los campos que vienen en `campos`: el RPC conserva lo que no
 * recibe. Es deliberado y es lo contrario de lo que hace el ERP, cuyo POST
 * parcial BORRA lo que no se le manda.
 *
 * Anota su propia entrada en la bitácora (D3, 2026-09-28): cualquier cliente
 * que la llame la deja. `contexto` son los datos legibles (el nombre).
 */
export async function updateCustomerFiscal(id, campos, { confirmarFiscal = false } = {}, contexto = {}) {
    const { data, error } = await supabase.rpc('update_customer_fiscal', {
        p_id: id,
        p_campos: campos,
        p_confirmar_fiscal: confirmarFiscal,
    });
    if (error) throw error;
    anotar('CLIENTES_EDITAR_FICHA', id, { ...contexto, campos: Object.keys(campos || {}) });
    return data;
}

/**
 * Manda al ERP lo que se acaba de guardar. **No se espera antes de dar por
 * guardada la ficha**: el guardado en el portal ya terminó y fue exitoso, y el
 * ERP es un servidor de terceros que puede tardar (medido: una lectura suya
 * tardó más de 300 s el 2026-08-01). Hacer esperar a la persona por eso sería
 * castigarla por la lentitud de otro.
 *
 * Si falla, no se pierde nada: la entrada de `customers_changelog` queda con
 * `erp_synced_at IS NULL`, o sea protegida contra el espejo y en la cola. La
 * recoge el próximo guardado o `empujar_al_erp.py`. Por eso esta función NUNCA
 * lanza: el resultado es informativo.
 *
 * La excepción es que el ERP se mueva primero: ahí el espejo cierra la entrada
 * con `descartado_at` y la bitácora lo muestra como "Descartado" en vez de
 * "Sin enviar al ERP". Es un estado final — ya no se reintenta.
 */
/**
 * Por qué no se aplicó, en palabras de la sala. La respuesta trae a veces un
 * motivo técnico (un secreto que falta, un error de red) que no le sirve a
 * nadie en pantalla y nombra la tubería (regla de CLAUDE.md: la pantalla habla
 * del portal). El rechazo del sistema de la caja —«el DUI no es válido»— sí se
 * muestra tal cual: es sobre el dato.
 */
export function motivoSinAplicar(r) {
    if (r?.rechazo) return r.rechazo;
    return 'Quedó guardado en el portal y se aplica solo en unos minutos.';
}

/**
 * La ficha que nace en la caja (2026-10-28): para cobrar una inyección traída
 * el cliente tiene que tener ficha, y si no la tiene se crea ahí mismo. Pide
 * nombre y apellido más teléfono o DUI. Si ya existía —mismo DUI, o mismo
 * nombre— devuelve ésa con `existente: true` en vez de duplicarla.
 * @returns {Promise<{ id: number, name: string, dui: string|null, phone: string|null, existente: boolean }>}
 */
export async function crearClienteDeMostrador({ nombre, dui = '', telefono = '' }) {
    const { data, error } = await supabase.rpc('cliente_crear_de_mostrador', {
        p_nombre: nombre, p_dui: dui || null, p_telefono: telefono || null,
    });
    if (error) throw error;
    return /** @type {any} */ (data);
}

export async function pushClienteAlErp(id) {
    try {
        const { data, error } = await supabase.functions.invoke('push-cliente-erp', {
            body: { customer_id: id },
        });
        if (error) return { empujado: false, error: error.message };
        return data || { empujado: false, error: 'sin respuesta' };
    } catch (e) {
        return { empujado: false, error: e?.message || String(e) };
    }
}

// ── Alta de clientes nuevos (2026-11-15) ────────────────────────────────────
//
// Los clientes nacen en el portal y el portal les da el número de la caja.
// docs/PLAN-CLIENTES-SOLO-DESDE-EL-PORTAL-2026-11-15.md.

/**
 * Crea la ficha. Si la persona ya existía —mismo DUI, mismo NIT o mismo
 * nombre— devuelve ésa con `existente: true` en vez de duplicarla.
 * @returns {Promise<{ id: number, name: string, existente: boolean, por?: 'dui'|'nit'|'nombre' }>}
 */
export async function crearCliente(campos) {
    const { data, error } = await supabase.rpc('cliente_crear', { p_campos: campos });
    if (error) throw error;
    const r = /** @type {any} */ (data);
    anotar(r?.existente ? 'CLIENTES_CREAR_YA_EXISTIA' : 'CLIENTES_CREAR', r?.id, { name: r?.name, por: r?.por });
    return r;
}

/**
 * Le pide a la caja el número de la ficha. NUNCA lanza: si la caja no contesta,
 * la ficha queda en la cola y se reintenta sola cada pocos minutos.
 * @returns {Promise<{ hecho: boolean, erp_id?: string, como?: string, error?: string, revisar?: boolean, motivo?: string }>}
 */
export async function altaClienteEnCaja(id) {
    try {
        const { data, error } = await supabase.functions.invoke('alta-cliente-erp', { body: { customer_id: id } });
        if (error) return { hecho: false, error: error.message };
        return data || { hecho: false, error: 'sin respuesta' };
    } catch (e) {
        return { hecho: false, error: e?.message || String(e) };
    }
}

/** Cuántas fichas no tienen número todavía y cuáles necesitan a una persona. */
export async function fetchAltasPendientes() {
    const { data, error } = await supabase.rpc('clientes_alta_erp_resumen');
    if (error) throw error;
    const r = /** @type {any} */ (data);
    return { sinNumero: r?.sin_numero ?? 0, revisar: r?.revisar ?? 0, porRevisar: r?.por_revisar ?? [] };
}

/** «Reintentar» (`crear=false`) o «Crear de todas formas» (`crear=true`). */
export async function reintentarAlta(id, crear = false, contexto = {}) {
    const { error } = await supabase.rpc('clientes_alta_erp_reintentar', { p_customer_id: id, p_crear: crear });
    if (error) throw error;
    anotar(crear ? 'CLIENTES_ALTA_CREAR_IGUAL' : 'CLIENTES_ALTA_REINTENTAR', id, contexto);
    return altaClienteEnCaja(id);
}

// ── Por revisar ──────────────────────────────────────────────────────────────
//
// Fichas que la migración de clientes NO tocó y que necesitan una decisión de
// persona. Viven en `clientes_por_revisar` porque la mayoría **no existe en
// `customers`**: son fichas que no se crearon para no duplicar un cliente que
// ya está. Sin tabla propia no habría fila a la que apuntar.

/** Las pendientes, con el conteo de cada familia para las píldoras.
 *  `familia`: 'congelado' (fiscales) | 'repetido' (nombre/DUI/NIT ya usados). */
export async function fetchClientesPorRevisar({ familia, page = 1, pageSize = 50 } = {}) {
    const { data, error } = await supabase.rpc('get_clientes_por_revisar', {
        p_familia: familia || null,
        p_limit:   pageSize,
        p_offset:  (page - 1) * pageSize,
    });
    if (error) throw error;
    return {
        total:     data?.total     ?? 0,
        congelado: data?.congelado ?? 0,
        repetido:  data?.repetido  ?? 0,
        rows:      data?.filas     ?? [],
    };
}

/** "Ya lo miré, no hay nada que hacer." Se anota para que la lista no vuelva a
 *  mostrarlo — una decisión que no se anota se vuelve a tomar. */
export async function descartarClientePorRevisar(id, deshacer = false, contexto = {}) {
    const { error } = await supabase.rpc('descartar_cliente_por_revisar', {
        p_id: id, p_deshacer: deshacer,
    });
    if (error) throw error;
    anotar(deshacer ? 'CLIENTES_REVISAR_DESHACER' : 'CLIENTES_REVISAR_DESCARTAR', id, contexto);
}
