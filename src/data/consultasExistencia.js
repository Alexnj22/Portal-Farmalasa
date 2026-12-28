import { supabase } from '../supabaseClient';
import { solicitudDeAjuste, OPERACIONES_AJUSTE } from '../utils/ajusteInventario';
import { ERP_UBICACION_POR_SUCURSAL, ordenarSucursales } from '../constants/erp';
import { insertMovimientoInventario } from './inventoryMovements';
import { nuevoUuid } from '../utils/distribucionComercial';

/**
 * Consultas de existencia (Conteo de inventario → Consultas, 2026-10-29).
 *
 * Alguien le pregunta a una o varias salas «¿cuánto tenés de este producto?».
 * La sala cuenta SIN ver el sistema, por presentación (y por lote si el
 * producto es regulado). La base compara en unidades contra la existencia viva:
 * si no cuadra pide UN reconteo sin decir hacia dónde; si el reconteo tampoco
 * cuadra queda DESCUADRE, y lo ajusta sólo quien aprueba inventario. El
 * resumen de cada consulta le llega a Talento Humano y a Supervisión.
 *
 * Todo pasa por funciones de la base (`consulta_existencia_*`): ni el número
 * del sistema ni la diferencia viajan al navegador mientras la sala cuenta.
 */

// Los códigos que lanzan las funciones, dichos para quien está en sala.
const MENSAJES = {
    SIN_PERMISO:            'No tienes permiso para esto.',
    SIN_SALAS:              'Elige al menos una sucursal.',
    PRODUCTO_NO_ENCONTRADO: 'No se encontró el producto.',
    YA_PEDIDA:              'Esas sucursales ya tienen este producto pendiente de contar.',
    NO_ENCONTRADA:          'La consulta ya no existe.',
    FUERA_DE_ALCANCE:       'Esta consulta es de otra sucursal.',
    YA_CONTADA:             'Esta consulta ya se contó.',
    CONTEO_INVALIDO:        'Revisa el conteo: cantidades enteras y, si el producto lo pide, el lote y la fecha de vencimiento.',
    SIN_DESCUADRE:          'Esta sucursal ya no tiene un descuadre pendiente.',
    NOTA_REQUERIDA:         'Escribe por qué no se ajusta.',
    SIN_SOLICITUD:          'No se creó ninguna solicitud de ajuste.',
    SIN_PRODUCTOS:          'No hay productos para pedir.',
    DEMASIADOS_PRODUCTOS:   'Son demasiados productos para un solo pedido (hasta 300).',
    CONTEO_NO_ENCONTRADO:   'No se encontró el conteo.',
    MOTIVO_REQUERIDO:       'Escribe por qué se pide otro conteo.',
};

function conMensaje(error) {
    if (!error) return null;
    const codigo = Object.keys(MENSAJES).find(k => String(error.message ?? '').includes(k));
    return codigo ? { ...error, message: MENSAJES[codigo], codigo } : error;
}

export async function fetchConsultasExistencia() {
    const { data, error } = await supabase.rpc('consultas_existencia_lista');
    const filas = /** @type {any[]} */ (Array.isArray(data) ? data : []);
    return { data: filas.map((c) => ({ ...c, salas: ordenarSucursales(c.salas, (s) => s.sala) })), error: conMensaje(error) };
}

/** Las salas con inventario (son siete: no hace falta paginar). */
export async function fetchSalasConInventario() {
    const { data, error } = await supabase.from('erp_sucursal_map')
        .select('erp_sucursal_id, branch_id, nombre, es_bodega');
    return { data: ordenarSucursales(data), error };
}

/** `salas`: los `erp_sucursal_id` a los que se pregunta. */
export async function crearConsultaExistencia({ producto, salas, motivo = null, origen = 'manual' }) {
    const { data, error } = await supabase.rpc('consulta_existencia_crear', {
        p_producto: producto, p_salas: salas, p_motivo: motivo, p_origen: origen,
    });
    return { data, error: conMensaje(error) };
}

/**
 * Varios productos en UNA solicitud (2026-11-30): cada producto sigue siendo una
 * consulta normal, pero cada sucursal recibe un solo aviso y el resumen sale
 * una vez, cuando todo el grupo terminó. Con `conteo` y sin `productos`, la
 * base elige los productos con diferencia de ese conteo.
 */
export async function crearGrupoDeConsultas({ salas, productos = null, motivo = null, urgente = false, conteo = null }) {
    const { data, error } = await supabase.rpc('consulta_existencia_crear_grupo', {
        p_salas: salas, p_productos: productos, p_motivo: motivo, p_urgente: urgente, p_conteo: conteo,
    });
    return { data, error: conMensaje(error) };
}

/** Los pedidos de varios productos de los últimos 60 días, con su avance. */
export async function fetchGruposDeConsultas() {
    const { data, error } = await supabase.rpc('consultas_existencia_grupos_lista');
    return { data: Array.isArray(data) ? data : [], error: conMensaje(error) };
}

/**
 * El informe de un pedido: por producto, la diferencia del conteo de origen, lo
 * que contó cada sucursal, qué parece haber pasado y los ajustes aplicados.
 */
export async function fetchInformeDeGrupo(grupo) {
    const { data, error } = await supabase.rpc('consulta_existencia_grupo_informe', { p_grupo: grupo });
    const informe = /** @type {any} */ (data);
    return {
        data: informe ? { ...informe, productos: (informe.productos ?? []).map((p) => ({ ...p, salas: ordenarSucursales(p.salas, (s) => s.sala) })) } : informe,
        error: conMensaje(error),
    };
}

/** Qué parece haber pasado con un producto del informe, dicho para quien lo lee. */
export const VEREDICTOS = {
    pendiente: { texto: 'Falta que cuenten', variant: 'neutral' },
    cruce:     { texto: 'Cruce',             variant: 'warning' },
    no_salio:  { texto: 'No salió de Bodega', variant: 'warning' },
    bodega:    { texto: 'Diferencia de Bodega', variant: 'danger' },
    cuadra:    { texto: 'Cuadra',            variant: 'success' },
    revisar:   { texto: 'Revisar',           variant: 'danger' },
};

/** La frase del veredicto, con las sucursales que lo explican. */
export function explicarVeredicto(p) {
    switch (p?.veredicto) {
        case 'cruce':
            return `Lo que falta en Bodega está en ${p.salas_sobran}${p.coincide ? ', y cuadra completo' : ', pero no cuadra completo'}.`;
        case 'no_salio':
            return `Sobra en Bodega y falta en ${p.salas_faltan}: se registró el envío y no salió${p.coincide ? '. Cuadra completo' : ''}.`;
        case 'bodega':
            return 'Las sucursales cuadran: la diferencia es solo de Bodega.';
        case 'cuadra':
            return 'Cuadra en todas las sucursales.';
        case 'revisar':
            return 'La diferencia de las sucursales no explica la de Bodega.';
        default:
            return 'Todavía no cuentan todas las sucursales.';
    }
}

/** El producto, sus presentaciones y —si es regulado— sus lotes. Sin cantidades. */
export async function fetchParaContar(id) {
    const { data, error } = await supabase.rpc('consulta_existencia_para_contar', { p_id: id });
    return { data, error: conMensaje(error) };
}

/** `conteo`: [{ tipo, factor, cantidad, lote?, vence? }]. */
export async function contarExistencia(id, conteo) {
    const { data, error } = await supabase.rpc('consulta_existencia_contar', { p_id: id, p_conteo: conteo });
    return { data, error: conMensaje(error) };
}

/** Las líneas del ajuste, recalculadas contra la existencia de ahora. */
export async function fetchAjusteDeConsulta(id) {
    const { data, error } = await supabase.rpc('consulta_existencia_ajuste', { p_id: id });
    return { data, error: conMensaje(error) };
}

export async function resolverConsulta(id, { estado, solicitudes = [], nota = null }) {
    const { error } = await supabase.rpc('consulta_existencia_resolver', {
        p_id: id, p_estado: estado, p_solicitudes: solicitudes, p_nota: nota,
    });
    return { error: conMensaje(error) };
}

/** Los estados de una sucursal que YA contó: a ésas se les puede pedir otro conteo. */
export const ESTADOS_YA_CONTADOS = ['CUADRA', 'DESCUADRE', 'AJUSTADA', 'SIN_AJUSTE'];

/** Las sucursales de una consulta a las que se les puede pedir otro conteo. */
export function salasParaOtroConteo(salas) {
    return (salas ?? []).filter(s => ESTADOS_YA_CONTADOS.includes(s.estado));
}

/**
 * «Pedir otro conteo» (2026-12-10), por sucursal o a todas las que ya
 * contaron: por si se ingresó por error. Un descuadre se cierra sin ajuste
 * con el motivo y se abre otra consulta a esas sucursales, que reciben el
 * aviso. Permiso: el de Ajustar. `salas`: los `id` de las filas por sucursal.
 */
export async function pedirOtroConteo(salas, motivo) {
    const { data, error } = await supabase.rpc('consulta_existencia_pedir_otro_conteo', {
        p_salas: salas, p_motivo: motivo,
    });
    return { data, error: conMensaje(error) };
}

/** «faltan 1 caja y 2 blister» / «sobran 3 blister» / «cuadra». */
/**
 * Las consultas de un mismo producto como una sola: por sala vale la ÚLTIMA,
 * porque un reconteo pedido aparte reemplaza al anterior. La lista llega de la
 * más nueva a la más vieja. Cada sala lleva su `consulta` (para ajustarla).
 */
export function agruparPorProducto(consultas) {
    const m = new Map();
    for (const c of consultas ?? []) {
        let g = m.get(c.erp_product_id);
        if (!g) {
            g = { erp_product_id: c.erp_product_id, nombre: c.nombre, ultima: c, primera: c,
                pedidos: 0, abierta: false, porSala: new Map() };
            m.set(c.erp_product_id, g);
        }
        g.pedidos += 1;
        g.primera = c;
        if (!c.cerrada_at) g.abierta = true;
        for (const s of c.salas ?? []) {
            if (!g.porSala.has(s.erp_sucursal_id)) g.porSala.set(s.erp_sucursal_id, { ...s, consulta: c });
        }
    }
    return [...m.values()].map(({ porSala, ...g }) => ({
        ...g, salas: ordenarSucursales(porSala.values(), (s) => s.sala),
    }));
}

/**
 * Qué hizo «Revisión de factor» con una sala de la consulta (2026-11-05: la
 * consulta seguía en «Descuadre» con su botón Ajustar sobre una existencia ya
 * corregida). `sala.correccion` lo trae `consultas_existencia_lista`: la
 * corrección posterior al conteo, en unidades con signo (carga +, descarte −),
 * en la misma escala que `diferencia`.
 *
 *   'cubierta'   el descuadre se corrigió entero: no hay nada que ajustar.
 *   'parcial'    se corrigió una parte; `resto` es lo que falta (con signo).
 *   'sin_conteo' se corrigió antes de que la sala contara; el conteo lo confirma.
 */
export function efectoDeCorreccion(sala) {
    const c = sala?.correccion;
    if (!c) return null;
    const unidades = Number(c.unidades) || 0;
    if (sala.estado === 'PENDIENTE' || sala.estado === 'RECONTAR') return { tipo: 'sin_conteo', at: c.at, unidades };
    if (sala.estado !== 'DESCUADRE') return null;
    const resto = (sala.diferencia ?? 0) - unidades;
    return { tipo: resto === 0 ? 'cubierta' : 'parcial', at: c.at, unidades, resto };
}

/**
 * «1 caja», «4 blister», «15 unidades»; sin nada en el estante, «nada». El
 * texto lo arma la base (`unidades_en_presentaciones`, con su plural); sin él,
 * las unidades con su palabra —antes salía el número suelto—.
 */
export function enPresentaciones(texto, unidades) {
    if (texto && texto !== '0') return texto;
    const n = Math.abs(Number(unidades) || 0);
    if (!n) return 'nada';
    return `${n} ${n === 1 ? 'unidad' : 'unidades'}`;
}

export function textoDeDiferencia(sala) {
    if (sala?.diferencia == null) return null;
    if (sala.diferencia === 0) return 'cuadra';
    return `${sala.diferencia < 0 ? 'faltan' : 'sobran'} ${sala.texto ?? Math.abs(sala.diferencia)}`;
}

/**
 * Crea las solicitudes que corrigen un descuadre: una CARGA con lo que sobra
 * en el estante y un DESCARTE con lo que falta. En un regulado puede haber las
 * dos (un lote de más y otro de menos). Devuelve los ids, en el orden creado.
 */
export async function pedirAjusteDeConsulta({ consulta, sala, ajuste, usuarioId, aprobador, vence = null }) {
    const ids = [];
    for (const sentido of ['carga', 'descarte']) {
        const lineas = (ajuste?.lineas ?? []).filter(l => l.sentido === sentido);
        if (!lineas.length) continue;
        const carga = sentido === 'carga';
        const op = OPERACIONES_AJUSTE.find(o => o.key === (carga ? 'CARGA' : 'DESCARTE'));
        const causa = `Consulta de existencia: la sucursal contó ${ajuste.contado} unidades y el sistema decía `
            + `${ajuste.sistema} (${textoDeDiferencia(sala)}). Se contó dos veces.`;
        const payload = solicitudDeAjuste({
            op,
            motivo: carga ? undefined : 'DESCUADRE',
            causa,
            lineas: lineas.map(l => ({
                erp_product_id: consulta.erp_product_id,
                descripcion:    consulta.nombre,
                tipo:           l.tipo,
                factor:         l.factor,
                cantidad:       l.cantidad,
                lote:           l.lote,
                // Un conteo anterior al 30-oct no trae fecha: la pone quien
                // ajusta (la caja rechaza una carga de perecedero sin ella).
                vence:          l.vence ?? (carga ? vence : null),
                existencia:     l.existencia,
            })),
            usuarioId,
            aprobador,
            sala: {
                branchId:       sala.branch_id,
                nombre:         sala.sala,
                erpSucursalId:  sala.erp_sucursal_id,
                erpUbicacionId: ERP_UBICACION_POR_SUCURSAL[sala.erp_sucursal_id] ?? null,
            },
        });
        // `nuevoUuid`: en la app (Hermes) `crypto.randomUUID` no existe.
        const id = nuevoUuid();
        payload.id = id;
        Object.assign(payload.metadata, { consulta_existencia: { consulta_id: consulta.id, sala_id: sala.id, sentido } });
        const { error } = await insertMovimientoInventario(payload, { lineas: lineas.length, consulta_existencia: true, sentido });
        if (error) return { ids, error };
        ids.push(id);
    }
    return { ids, error: null };
}

/** ¿El ajuste carga un perecedero sin fecha? Entonces la pide antes. */
export const ajusteNecesitaVence = (ajuste) => !!ajuste?.perecedero
    && (ajuste?.lineas ?? []).some(l => l.sentido === 'carga' && !l.vence);
