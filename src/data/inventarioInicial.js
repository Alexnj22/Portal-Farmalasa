import { fetchLotesConocidosDeProducto } from './traslados';
import { supabase } from '../supabaseClient';
import { fetchAllRows } from '../utils/supabaseUtils';
import { buscarProductos } from './busquedaProductos';
import { fetchProductPresentacionesForConteo } from './conteoInventario';
import { esErrorDeRed } from './distribucionSinSenal';
import { avanceDeLaCarga, codigoParaComparar, factorDeLoConocido, presentacionesParaContar, productosPorCompletar, srsValido, ultimasSinRepetir } from '../utils/inventarioInicial';
import { ordenarSucursales } from '../constants/erp';

// ═══════════════════════════════════════════════════════════════════════════
// El inventario inicial de una sucursal (2026-12-15). Se cuenta en el portal,
// producto por producto, y vive aquí hasta que se aprueba. Todo lo escriben
// las funciones `inventario_inicial_*` de la base, que deciden los permisos;
// la pantalla sólo esconde lo que la base dice que no se puede.
// Ninguna función de este archivo lanza: devuelven `{ …, error }`.
// ═══════════════════════════════════════════════════════════════════════════

const CANTIDAD_IMPOSIBLE = 'Esa cantidad es demasiado grande. Revisa que no sea un código escaneado. Si de verdad hay más de 999, anótalo en partes.';
const ERRORES = {
    SIN_PERMISO: 'No tienes permiso para esto.',
    INVENTARIO_CERRADO: 'Este inventario ya se cerró.',
    CANTIDAD_IMPOSIBLE,
    // Un código de 12 o 13 dígitos ni siquiera cabe en el número: la base lo dice con otro error.
    'out of range for type integer': CANTIDAD_IMPOSIBLE,
    VENCE_FUERA_DE_RANGO: 'Revisa el vencimiento: la fecha no es posible.',
    PRODUCTO_NO_ENCONTRADO: 'No se encontró el producto.',
    PRESENTACION_REQUERIDA: 'Elige la presentación.',
    VINETA_NO_VALIDA: 'Revisa la viñeta: tiene que ser mayor que cero.',
    LOTE_REQUERIDO: 'Este producto lleva lote: escribe el que trae la caja.',
    VENCE_REQUERIDO: 'Este producto vence: escribe la fecha.',
    LINEA_NO_SE_PUEDE_CAMBIAR: 'Ese producto ya no se puede cambiar.',
    SRS_NO_VALIDO: 'No se pudo guardar el registro de la SRS.',
    LINEA_NO_SE_PUEDE_ANULAR: 'Ese producto ya no se puede quitar.',
    INVENTARIO_SIN_CERRAR: 'Cierra el inventario antes de aprobarlo.',
    INVENTARIO_VACIO: 'Este inventario no tiene productos.',
    APROBADOR_ES_QUIEN_FINALIZO: 'Lo cerraste tú: lo aprueba otra persona.',
    APROBADOR_CONTO: 'Contaste en este inventario: lo aprueba otra persona.',
    SUCURSAL_SIN_PREPARAR: 'No se encontró la ubicación de la sucursal en la caja. Avisa a Soporte.',
    SUCURSAL_CON_EXISTENCIA: 'La sucursal ya tiene existencia. El inventario inicial sólo se aprueba con la sucursal en cero.',
    SUCURSAL_NO_VALIDA: 'Esa sucursal no se puede elegir.',
    SUCURSAL_YA_TIENE_INVENTARIO: 'Esa sucursal ya tiene otro inventario inicial.',
    INVENTARIO_NO_EXISTE: 'No se encontró el inventario.',
    INVENTARIO_APROBADO: 'Este inventario ya se aprobó: no se puede cambiar.',
    CONTEO_POR_APLICAR_EN_SUCURSAL: 'La sucursal tiene un conteo sin terminar. Ciérralo primero.',
    AJUSTE_CON_PRODUCTOS_POR_RESOLVER: 'Hay productos que no se podrían guardar así como están. Revísalos antes de aprobar.',
};
// Cada teléfono lo dice a su manera: iOS «Network request failed», Android
// «fetch failed: …UnknownHostException: Unable to resolve host».
const DE_RED = /fetch failed|unable to resolve|unknownhost|econn|etimedout|socket|timed? ?out|connection|internet|offline/i;
// El portal contestó, pero no pudo atender: la base reiniciando u ocupada, un
// 502, 503 o 504 (que llegan como una página, sin código) o la sesión por
// renovarse. No es culpa de lo escrito: se reintenta igual que sin señal.
const DE_PASO = /bad gateway|gateway time-?out|service unavailable|temporarily unavailable|upstream|<html|<!doctype|starting up|shutting down|recovery mode|JWT expired/i;
/** ¿Es una falla de paso del servidor? Una regla de la base (`P0001`) nunca lo es. */
export function esFallaDePaso(e) {
    if (!e || typeof e !== 'object') return false;
    const codigo = String(e.code ?? '');
    if (codigo) return /^(08|40P|40001|53|55P|57)/.test(codigo) || /^PGRST(00|30)/.test(codigo) || (/^5\d\d$/.test(codigo));
    const m = String(e.message ?? '').trim();
    return !m || DE_PASO.test(m);
}
/** ¿No se pudo hablar con el servidor? Un error de la base trae su código; uno de red, no. */
export const esFallaDeRed = (e) => !!e && typeof e === 'object' && ((!e.code && (esErrorDeRed(e) || DE_RED.test(String(e.message ?? '')))) || esFallaDePaso(e));
/** El error de la base, en palabras. */
export function mensajeDeInventarioInicial(error) {
    if (esFallaDePaso(error)) return 'El portal no responde. Intenta de nuevo en un momento.';
    if (esFallaDeRed(error)) return 'Sin señal. Revisa la conexión e intenta de nuevo.';
    const m = String(error?.message ?? error ?? '');
    const clave = Object.keys(ERRORES).find((k) => m.includes(k));
    if (clave) return ERRORES[clave];
    // Lo que nadie escribió para la pantalla (un error en inglés) va al registro, no a la persona.
    if (m) console.error('[inventario inicial]', m);
    return m ? 'Algo falló. Intenta de nuevo o avisa a Soporte.' : 'No se pudo guardar.';
}
const PLAZO_DE_BUSQUEDA = 7000;
// Lo que se ve y lo que pide el conteo de cada producto.
const COLUMNAS = 'id, nombre, codigo_barras, regulado, perecedero, foto_url, laboratorios(nombre)';
const fallo = (error) => (error ? mensajeDeInventarioInicial(error) : null);

/** Los inventarios que puedo ver (abiertos primero). `{ inventarios, error }`. */
export async function listarInventariosIniciales() {
    const { data, error } = await supabase.from('inventario_inicial')
        .select('id, nombre, estado, branch_id, created_at, cerrado_at, cerrado_por, aprobado_at, conteo_id')
        .order('created_at', { ascending: false });
    return { inventarios: data ?? [], error: fallo(error), deRed: esFallaDeRed(error) };
}

/** Abrir uno nuevo; la sucursal se puede poner después. `{ id, error }`. */
export async function abrirInventarioInicial(nombre, sucursalId = null) {
    const { data, error } = await supabase.rpc('inventario_inicial_abrir', { p_nombre: nombre, ...(sucursalId ? { p_branch_id: sucursalId } : {}) });
    return { id: data ?? null, error: fallo(error) };
}

/**
 * Las sucursales que puede llevar: en cero y sin otro inventario inicial, más
 * la que ya tiene éste. `lista` = false: se puede elegir, pero no aprobar aún.
 * `{ sucursales: [{ id, nombre, lista }], error }`.
 */
export async function sucursalesDeInventarioInicial(inventarioId = null) {
    const { data, error } = await supabase.rpc('inventario_inicial_sucursales', { p_id: inventarioId });
    return { sucursales: ordenarSucursales(/** @type {any} */ (data)), error: fallo(error) };
}

/** Ponerle (o cambiarle) la sucursal, abierto o cerrado. `{ error }`. */
export async function ponerSucursalDeInventarioInicial(inventarioId, sucursalId) {
    const { error } = await supabase.rpc('inventario_inicial_poner_sucursal', { p_id: inventarioId, p_branch_id: sucursalId });
    return { error: fallo(error) };
}

/**
 * Qué puedo hacer, según la base (la misma guarda que las funciones de
 * escribir). Si la lectura no existe o falla, todo en falso: la falla segura.
 */
export async function permisosDeInventarioInicial(inventarioId = null) {
    const nada = {
        puede_contar: false, puede_crear_producto: false, puede_cambiar_precio: false, puede_resolver: false,
        puede_ver_costos: false, puede_cerrar: false, puede_aprobar: false, guarda_vineta: false, guarda_srs: false,
        aprueba_quien_conto: false, carga_sola: false,
    };
    const { data, error } = await supabase.rpc('inventario_inicial_permisos', { p_id: inventarioId });
    if (error || !data) return { permisos: nada, error: fallo(error), deRed: esFallaDeRed(error) };
    return { permisos: { ...nada, .../** @type {any} */ (data) }, error: null };
}

/**
 * Buscar por código o por nombre en el mismo campo. El código va EXACTO
 * (`inventario_inicial_codigo`, también los códigos de más); el nombre, con la
 * regla única de búsqueda. `{ porCodigo, porNombre, aproximado, error }`.
 */
export async function buscarParaInventarioInicial(texto) {
    const q = String(texto ?? '').trim();
    if (!q) return { porCodigo: [], porNombre: [], aproximado: false, error: null };
    // Sin señal la petición puede quedarse colgada sin dar error (Android, probado
    // 65 s): la cámara y el buscador esperarían para siempre. Pasado el plazo es
    // «sin señal», y se puede contar e identificar después.
    let reloj;
    const r = await Promise.race([buscar(q), new Promise((ok) => {
        reloj = setTimeout(() => ok({ porCodigo: [], porNombre: [], aproximado: false, error: mensajeDeInventarioInicial({ message: 'timeout' }), deRed: true }), PLAZO_DE_BUSQUEDA);
    })]);
    clearTimeout(reloj);
    return r;
}

async function buscar(q) {
    const pareceCodigo = /^[0-9A-Za-z-]{4,}$/.test(q) && /\d/.test(q);
    const [c, n] = await Promise.all([
        pareceCodigo ? supabase.rpc('inventario_inicial_codigo', { p_codigo: q }) : Promise.resolve({ data: [], error: null }),
        buscarProductos(q, /** @type {any} */ ({ select: COLUMNAS, limite: 20, conLaboratorio: true })),
    ]);
    const error = c.error || n.error;
    const nombres = n.data ?? [];
    let porCodigo = /** @type {any[]} */ (c.data ?? []);
    // El código devuelve lo mínimo: la foto y el laboratorio se completan aparte.
    if (porCodigo.length) {
        const { data, error: sinFoto } = await supabase.from('products').select(COLUMNAS).in('id', porCodigo.map((p) => p.id));
        // Sin foto se puede contar igual: el producto ya se encontró.
        if (sinFoto) console.error('[inventario inicial] datos del código', sinFoto);
        porCodigo = porCodigo.map((p) => ({ ...p, ...(data ?? []).find((x) => x.id === p.id) }));
    }
    return { porCodigo, porNombre: nombres, aproximado: !!n.aproximado, error: fallo(error), deRed: esFallaDeRed(error) };
}

/** Un producto por id, con lo que pide el conteo. `{ producto, error }`. */
export async function productoParaInventarioInicial(id) {
    const { data, error } = await supabase.from('products')
        .select(COLUMNAS).eq('id', id).maybeSingle();
    return { producto: data ?? null, error: fallo(error) };
}

/** Presentaciones activas de un producto: `[{ value, label, factor, ids }]`, de la más chica a la más grande. */
export async function presentacionesParaInventarioInicial(productId) {
    const { data, error } = await fetchProductPresentacionesForConteo(productId);
    if (error) return { presentaciones: [], error: fallo(error) };
    return { presentaciones: presentacionesParaContar(data), error: null };
}

const LIGAS_CON_COSTO = ['segura', 'equivalente', 'probable'];

/** La sucursal del inventario, o null. */
async function sucursalDelInventario(inventarioId) {
    const { data, error } = await supabase.from('inventario_inicial').select('branch_id').eq('id', inventarioId).maybeSingle();
    if (error) throw error;
    return data?.branch_id ?? null;
}

/**
 * El costo por unidad ya guardado de cada producto. Sólo le llega a quien ve costos. LANZA si no se pudo leer. `Map(id → costo)`.
 */
async function costosGuardados(inventarioId, ids) {
    const sucursal = ids.length ? await sucursalDelInventario(inventarioId) : null;
    const de = new Map();
    if (!sucursal) return de;
    // De a 200: los ids viajan en la dirección. Cada tanda se pagina.
    for (let i = 0; i < ids.length; i += 200) {
        const filas = await fetchAllRows(() => /** @type {any} */ (supabase).from('historico_productos')
            .select('id, product_id, costo, factor, estado, vigente').eq('branch_id', sucursal).in('product_id', ids.slice(i, i + 200)).in('estado', LIGAS_CON_COSTO)
            .gt('costo', 0).gt('factor', 0).order('id'), { completo: true });
        if (filas == null) throw new Error('No se pudieron leer los costos.');
        const orden = (f) => (f.vigente ? 0 : 10) + LIGAS_CON_COSTO.indexOf(f.estado);
        for (const f of [...filas].sort((a, b) => orden(a) - orden(b))) {
            if (!de.has(f.product_id)) de.set(f.product_id, Math.round((Number(f.costo) / Number(f.factor)) * 1e6) / 1e6);
        }
    }
    return de;
}

/** Los costos de un producto en este inventario: lo escrito y lo ya guardado. LANZA si no se pudo leer. */
async function costosDelProducto(inventarioId, productId) {
    const [escrito, guardados] = await Promise.all([
        supabase.from('inventario_inicial_costos').select('costo_unidad, costo_nuestro').eq('inventario_id', inventarioId).eq('product_id', productId).maybeSingle(),
        costosGuardados(inventarioId, [productId]),
    ]);
    if (escrito.error) throw escrito.error;
    const suyo = Number(escrito.data?.costo_unidad) || 0;
    return { suCosto: suyo || guardados.get(productId) || null, suCostoAnotado: suyo > 0, costoEscrito: Number(escrito.data?.costo_nuestro) || null };
}

/**
 * El nombre y el costo ya guardados de un código, para no escribirlos al crear el producto. Nunca frena: sin datos, null.
 */
export async function loQueYaSeSabeDelCodigo(inventarioId, codigo) {
    const c = codigoParaComparar(codigo);
    if (!c || !inventarioId) return null;
    try {
        const sucursal = await sucursalDelInventario(inventarioId);
        if (!sucursal) return null;
        const { data, error } = await /** @type {any} */ (supabase).from('historico_productos').select('nombre, costo')
            .eq('branch_id', sucursal).eq('codigo_norm', c).order('vigente', { ascending: false }).order('id').limit(1);
        if (error) throw error;
        return data?.[0] ? { nombre: data[0].nombre, costo: Number(data[0].costo) > 0 ? Number(data[0].costo) : null } : null;
    } catch (e) {
        console.error('[inventario inicial] lo que ya se sabe del código', e);
        return null;
    }
}

/**
 * Lo que ya sabemos de un producto, para no escribirlo: sus lotes con
 * vencimiento y viñeta (los de las compras y los que están en las sucursales)
 * y el precio de hoy de cada presentación; `conCostos`, también nuestro costo.
 * Nunca frena el conteo: sin datos, se escribe a mano. `{ lotes, precios }`.
 */
export async function loConocidoDelProducto(productId, { conCostos = false, inventarioId = null } = {}) {
    const [l, i, p, c] = await Promise.all([
        supabase.from('lotes').select('lote, vence, vineta, vineta_unidades').eq('product_id', productId).order('id', { ascending: false }).limit(60),
        fetchLotesConocidosDeProducto(productId),
        // El costo no se lee de la tabla: lo da su función, sólo a quien puede verlo.
        conCostos
            ? supabase.rpc('get_precios_con_costo', { p_product_ids: [productId], p_solo_activos: true })
            : supabase.from('product_precios').select('id_presentacion, factor, vineta').eq('product_id', productId).eq('activo', true).limit(30),
        conCostos && inventarioId ? costosDelProducto(inventarioId, productId).catch((e) => { console.error('[inventario inicial] costos', e); return null; }) : null,
    ]);
    if (l.error) console.error('[inventario inicial] lotes conocidos', l.error);
    if (p.error) console.error('[inventario inicial] precios', p.error);
    return { lotes: [...(l.data ?? []), ...i.map((x) => ({ lote: x.lote, vence: x.vence ?? x.fecha }))], precios: p.data ?? [], ...c, costosLeidos: !!c && !p.error };
}

/**
 * Anotar un producto contado. `clave` la pone la pantalla (un uuid por
 * anotación): reintentar con la misma no cuenta dos veces. `{ id, error }`.
 */
export async function anotarEnInventarioInicial(inventarioId, l) {
    const { data, error } = await supabase.rpc('inventario_inicial_anotar', {
        p_id: inventarioId, p_clave: l.clave, p_codigo: l.codigo || null, p_product_id: l.productId ?? null,
        p_descripcion: l.descripcion || null, p_presentacion: l.presentacion || null, p_factor: l.factor ?? 1,
        p_lote: l.lote || null, p_vence: l.vence || null, p_cantidad: l.cantidad,
        ...(Number(l.vineta) > 0 ? { p_vineta: Number(l.vineta) } : {}),
        // Un registro mal armado haría rechazar el conteo entero: se queda fuera.
        ...(srsValido(l.srs) ? { p_srs: l.srs } : {}),
        ...(typeof l.confirmado === 'boolean' ? { p_confirmado: l.confirmado } : {}),
    });
    // `deRed`: no llegó al servidor (sin señal). Lo distingue la cola del teléfono.
    return { id: data ?? null, error: fallo(error), deRed: esFallaDeRed(error), contesto: esFallaDePaso(error) };
}

/**
 * Varias líneas seguidas, sin cola (la página). `{ guardadas, rechazadas, sinSenal, avisos }`.
 * `intentos` (Map por clave) recuerda lo que se mandó y no se supo si entró: si
 * después se cambió, primero se aclara aquélla y la nueva la reemplaza. Sin eso
 * la base devolvería la de antes y el cambio se perdería. Una rechazada vuelve
 * con `mandada`: la clave con que salió, por si sí quedó en la base.
 */
export async function anotarVarias(inventarioId, lineas, intentos, nuevaClave) {
    const out = { guardadas: [], rechazadas: [], sinSenal: false, avisos: [] };
    const igual = (a, b) => ['presentacion', 'factor', 'lote', 'vence', 'cantidad', 'vineta'].every((k) => (a[k] ?? null) === (b[k] ?? null));
    for (const l of lineas) {
        const antes = intentos.get(l.clave);
        let va = antes ?? l;
        if (antes && !igual(antes, l)) {
            const r0 = await anotarEnInventarioInicial(inventarioId, antes);
            if (r0.deRed) { out.rechazadas.push({ ...l, error: r0.error, mandada: antes.clave }); continue; }
            va = { ...l, clave: nuevaClave(), reemplaza: [...new Set([...antes.reemplaza, ...l.reemplaza, ...(r0.id ? [r0.id] : [])])] };
        }
        const r = await anotarEnInventarioInicial(inventarioId, va);
        if (r.error) {
            // Si hubo una de antes, también se recuerda al rechazarla: `va` lleva a cuál reemplaza.
            if (r.deRed || antes) intentos.set(l.clave, va); else intentos.delete(l.clave);
            out.rechazadas.push({ ...l, error: r.error, mandada: va.clave }); continue;
        }
        intentos.delete(l.clave);
        for (const id of va.reemplaza) {
            const a = await anularEnInventarioInicial(id);
            if (a.error && !a.yaNoEsta) out.avisos.push(`Quedó también lo de antes: ${a.error}`);
        }
        if (l.productId && (l.costo > 0 || l.costoNuestro > 0)) {
            const c = await ponerCostoDeInventarioInicial(inventarioId, l.productId, l.costo, l.costoNuestro || null);
            if (c.error) out.avisos.push(`El costo no se guardó: ${c.error}`);
        }
        out.guardadas.push(l);
    }
    return out;
}

/** Quitar un producto mal contado (queda quién y cuándo). */
export async function anularEnInventarioInicial(lineaId) {
    const { error } = await supabase.rpc('inventario_inicial_anular', { p_linea: lineaId });
    // `yaNoEsta`: anularla otra vez (un reintento) no es un problema.
    return { error: fallo(error), deRed: esFallaDeRed(error), contesto: esFallaDePaso(error), yaNoEsta: String(error?.message ?? '').includes('LINEA_NO_SE_PUEDE_ANULAR') };
}

const columnasDeLinea = ({ conVineta, conSrs }) => `${conVineta ? 'vineta, ' : ''}${conSrs ? 'srs_resultado, srs_registro, srs_nombre, srs_consultado_at, ' : ''}id, codigo, product_id, descripcion, presentacion, factor, lote, vence, cantidad, confirmado, contado_por, created_at, products(nombre, codigo_barras, regulado, perecedero, foto_url, laboratorios(nombre))`;
const contadas = (inventarioId, guarda) => /** @type {any} */ (supabase).from('inventario_inicial_lineas')
    .select(columnasDeLinea(guarda)).eq('inventario_id', inventarioId).is('anulada_at', null).order('id', { ascending: false });

/**
 * TODO lo contado, más reciente primero (sin lo anulado): sólo para «Revisar».
 * `guarda` = `{ conVineta, conSrs }`. `{ lineas, error }`.
 */
export async function lineasDeInventarioInicial(inventarioId, guarda = {}) {
    // Un inventario completo pasa de mil productos: se pagina (techo de PostgREST).
    const data = await fetchAllRows(() => contadas(inventarioId, guarda));
    if (data == null) return { lineas: [], error: 'No se pudo leer lo contado.' };
    return { lineas: data, error: null };
}

/**
 * Marcar que el producto se creó desde este conteo. Repetirla no falla.
 * `reintentar`: no llegó, así que conviene volver a mandarla.
 */
export async function marcarCreadoEnInventarioInicial(inventarioId, productId) {
    const { error } = await /** @type {any} */ (supabase).rpc('inventario_inicial_producto_creado', { p_id: inventarioId, p_product_id: productId });
    return { error: fallo(error), reintentar: !!error && !Object.keys(ERRORES).concat('PRODUCTO_NO_ES_NUEVO', 'PRODUCTO_DE_OTRO_INVENTARIO').some((k) => String(error.message).includes(k)) };
}

/** Los ids de los productos creados desde este conteo. `{ nuevos, error }`. */
export async function nuevosDeInventarioInicial(inventarioId) {
    const data = await fetchAllRows(() => /** @type {any} */ (supabase).from('inventario_inicial_productos_nuevos')
        .select('product_id').eq('inventario_id', inventarioId).order('product_id'));
    return { nuevos: new Set((data ?? []).map((x) => x.product_id)), error: data == null ? 'No se pudieron leer los productos nuevos.' : null };
}

/**
 * Lo que «Contar» muestra después de cada guardado, sin bajar el inventario
 * entero: las 5 últimas de la persona, las 10 últimas de todos (sin repetir) y
 * los totales. `{ mias, todas, resumen, error, deRed }`.
 */
export async function ultimasDeInventarioInicial(inventarioId, employeeId, guarda = {}) {
    const [m, t, r] = await Promise.all([
        contadas(inventarioId, guarda).eq('contado_por', employeeId).limit(5),
        contadas(inventarioId, guarda).limit(15),
        /** @type {any} */ (supabase).rpc('inventario_inicial_resumen', { p_id: inventarioId }),
    ]);
    // Sin los totales se cuenta igual; sin las listas no se ve lo recién contado.
    if (r.error) console.error('[inventario inicial] totales', r.error);
    const error = m.error || t.error;
    const s = r.data;
    return {
        mias: m.data ?? [], todas: ultimasSinRepetir(m.data, t.data),
        resumen: s ? { ...s, pendientes: s.sin_producto + s.sin_lote + s.sin_vence } : null,
        error: fallo(error), deRed: esFallaDeRed(error),
    };
}

/** Guardar (o quitar, con null) lo que dijo la SRS de una línea ya contada. `{ cuantas, error }`. */
export async function ponerSrsDeInventarioInicial(lineaId, srs) {
    const { data, error } = await /** @type {any} */ (supabase).rpc('inventario_inicial_poner_srs', { p_linea: lineaId, p_srs: srsValido(srs) });
    return { cuantas: data ?? 0, error: fallo(error) };
}

/** Ligar a un producto todo lo contado sin producto con ese código (o esa línea). `{ cuantas, error }`. */
export async function resolverEnInventarioInicial(inventarioId, { codigo = null, lineaId = null, productId, presentacion, factor }) {
    const { data, error } = await supabase.rpc('inventario_inicial_resolver', {
        p_id: inventarioId, p_codigo: codigo, p_linea: lineaId, p_product_id: productId, p_presentacion: presentacion, p_factor: factor,
    });
    return { cuantas: data ?? 0, error: fallo(error) };
}

/** Los costos por unidad de un producto, escritos a mano: el de ellos y, si no lo teníamos, el nuestro. */
export async function ponerCostoDeInventarioInicial(inventarioId, productId, costoUnidad, costoNuestro = null) {
    const { error } = await supabase.rpc('inventario_inicial_poner_costos', {
        p_id: inventarioId, p_filas: [{ product_id: productId, ...(Number(costoUnidad) > 0 ? { costo_unidad: Number(costoUnidad) } : {}), ...(Number(costoNuestro) > 0 ? { costo_nuestro: Number(costoNuestro) } : {}) }], p_origen: 'mano',
    });
    return { error: fallo(error), deRed: esFallaDeRed(error), contesto: esFallaDePaso(error) };
}

/** Su costo contra el nuestro, por unidad. `{ filas, error }`. */
export async function compararCostosDeInventarioInicial(inventarioId) {
    const { data, error } = await supabase.rpc('inventario_inicial_comparar', { p_id: inventarioId });
    return { filas: data ?? [], error: fallo(error) };
}

/**
 * Un código que no estaba queda como otro código del producto contado, para que
 * el siguiente lo encuentre. No toca el principal ni se lo quita a otro producto.
 * `{ codigoId, ya, motivo, de, error }`; `codigoId` sirve para «Deshacer».
 */
export async function agregarCodigoAlContar(inventarioId, productId, codigo) {
    const { data, error } = await /** @type {any} */ (supabase).rpc('inventario_inicial_agregar_codigo', { p_id: inventarioId, p_product_id: productId, p_codigo: codigo });
    const r = /** @type {any} */ (data);
    return { codigoId: r?.codigo_id ?? null, ya: !!r?.ya, motivo: r?.motivo ?? null, de: r?.de ?? null, error: fallo(error) };
}

/** «Deshacer»: `{ quitado, error }`. Sólo el que agregó esa misma persona. */
export async function quitarCodigoAlContar(inventarioId, codigoId) {
    const { data, error } = await /** @type {any} */ (supabase).rpc('inventario_inicial_quitar_codigo', { p_id: inventarioId, p_codigo_id: codigoId });
    return { quitado: data === true, error: fallo(error) };
}

/**
 * Un código que no está en el catálogo, pero del que ya se sabe algo:
 * `{ producto }` si es de uno nuestro, `{ conocidoId, nombre, costo }` si falta
 * crearlo, o null. Nunca frena: sin datos se busca por el nombre, como siempre.
 */
export async function conocidoPorCodigo(inventarioId, codigo) {
    const { data, error } = await /** @type {any} */ (supabase).rpc('inventario_inicial_conocido', { p_id: inventarioId, p_codigo: codigo });
    if (error) { console.error('[inventario inicial] lo que ya se sabe del código', error); return null; }
    const r = /** @type {any} */ (data);
    if (r?.producto) return { producto: r.producto };
    return r?.conocido_id ? { conocidoId: r.conocido_id, nombre: r.nombre, costo: Number(r.costo) || null } : null;
}

/** El producto recién creado queda unido a lo que ya se sabía de su código. No frena: `{ ligado, error }`. */
export async function ligarLoConocido(inventarioId, conocidoId, productId, factor = null) {
    const { data, error } = await /** @type {any} */ (supabase).rpc('inventario_inicial_ligar_conocido', { p_id: inventarioId, p_conocido_id: conocidoId, p_product_id: productId, ...(factor > 0 ? { p_factor: factor } : {}) });
    if (error) console.error('[inventario inicial] ligar lo conocido', error);
    return { ligado: data === true, error: fallo(error) };
}

/** Después de crear un producto desde el conteo: si de su código ya se sabía algo, queda unido. Nunca frena. */
export async function ligarProductoCreado(inventarioId, codigo, productId, presentaciones) {
    const c = codigo ? await conocidoPorCodigo(inventarioId, codigo) : null;
    return c?.conocidoId ? ligarLoConocido(inventarioId, c.conocidoId, productId, factorDeLoConocido(presentaciones)) : { ligado: false, error: null };
}

/** Productos, unidades y costo total. Sólo para quien ve costos. `{ totales: { productos, unidades, costo, sinCosto }, error }`. */
export async function totalesDeInventarioInicial(inventarioId) {
    const { data, error } = await /** @type {any} */ (supabase).rpc('inventario_inicial_totales', { p_id: inventarioId });
    const r = /** @type {any} */ (data);
    return { totales: r ? { productos: Number(r.productos), unidades: Number(r.unidades), costo: Number(r.costo), sinCosto: Number(r.sin_costo) } : null, error: fallo(error) };
}

/** En qué va la carga de un inventario aprobado (`conteo_id` del inventario): `{ avance, error, dePaso }`; `dePaso`: vale la pena volver a intentar. */
export async function cargaDeInventarioInicial(conteoId) {
    const { data, error } = await supabase.rpc('conteo_caja_resumen', { p_conteo_id: conteoId });
    return { avance: data ? avanceDeLaCarga(data) : null, error: fallo(error), dePaso: esFallaDeRed(error) };
}

/** Los productos sin costo, también después de aprobar: `{ productos: [{ id, nombre, codigo, unidades }], error }`. */
export async function sinCostoEnInventarioInicial(inventarioId) {
    const { data, error } = await /** @type {any} */ (supabase).rpc('inventario_inicial_sin_costo', { p_id: inventarioId });
    return { productos: (/** @type {any[]} */ (data) ?? []).map((x) => ({ id: x.product_id, nombre: x.nombre, codigo: x.codigo, unidades: Number(x.unidades) })), error: fallo(error) };
}

/**
 * Lo contado sin costo o sin descuentos, para avisar antes de cerrar. Sólo lee.
 * `{ productos, error }`: con error no se sabe, y no es lo mismo que «nada».
 */
export async function porCompletarEnInventarioInicial(inventarioId) {
    const { filas, error } = await compararCostosDeInventarioInicial(inventarioId);
    if (error) return { productos: [], error };
    const ids = /** @type {any[]} */ (filas).map((f) => f.product_id), tandas = [];
    // De a 200: los ids viajan en la dirección. Cada tanda se pagina.
    for (let i = 0; i < ids.length; i += 200) tandas.push(ids.slice(i, i + 200));
    const precios = await Promise.all(tandas.map((t) => fetchAllRows(() => supabase.from('product_precios')
        .select('id, product_id, id_presentacion, descripcion, factor, vineta, descuento_1, vip, clinica, mayoreo, presentaciones(tipo)').eq('activo', true).in('product_id', t).order('id'), { completo: true })));
    if (precios.some((p) => p == null)) return { productos: [], error: 'No se pudieron leer los precios.' };
    return { productos: productosPorCompletar(filas, precios.flat()), error: null };
}

/**
 * Cerrar: ya no se cuenta. No lanza si falta algo: devuelve `falta`
 * `{ sin_producto, regulado_sin_lote, sin_vence, lineas: [ids] }` para llevar
 * a esos renglones. `{ ok, falta, error }`.
 */
export async function cerrarInventarioInicial(inventarioId) {
    const { data, error } = await supabase.rpc('inventario_inicial_cerrar', { p_id: inventarioId });
    if (error) return { ok: false, falta: null, error: fallo(error) };
    const r = /** @type {any} */ (data);
    return { ok: !!r?.ok, falta: r?.falta ?? null, error: null };
}

/** Volver a abrir lo cerrado, para seguir contando. */
export async function reabrirInventarioInicial(inventarioId) {
    const { error } = await supabase.rpc('inventario_inicial_reabrir', { p_id: inventarioId });
    return { error: fallo(error) };
}

/** Quiénes cuentan este inventario: `{ ids, error }`. */
export async function equipoDeInventarioInicial(inventarioId) {
    const { data, error } = await supabase.from('inventario_inicial_equipo').select('employee_id').eq('inventario_id', inventarioId);
    return { ids: (data ?? []).map((r) => r.employee_id), error: fallo(error) };
}

/** Reemplazar el equipo entero (sólo quien dirige). */
export async function ponerEquipoDeInventarioInicial(inventarioId, empleados) {
    const { error } = await supabase.rpc('inventario_inicial_poner_equipo', { p_id: inventarioId, p_empleados: empleados });
    return { error: fallo(error) };
}

/** Aprueba el inventario cerrado y manda la existencia: `{ conteoId, error }`. Aprobar dos veces no repite nada. */
export async function aprobarInventarioInicial(inventarioId, nota = null) {
    const { data, error } = await supabase.rpc('inventario_inicial_aprobar', { p_id: inventarioId, p_nota: nota });
    return { conteoId: /** @type {any} */ (data)?.conteo_id ?? null, error: fallo(error), deRed: esFallaDeRed(error) };
}
