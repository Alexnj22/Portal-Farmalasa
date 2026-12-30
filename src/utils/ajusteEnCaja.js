// Las reglas de pantalla del ajuste en la caja (2026-12-23), una sola vez para
// el portal y la app. Aprobar un conteo no cambia la caja: deja los productos
// por autorizar, y desde ahí se autoriza, se reintenta, se cierra o se
// revierte. La base decide siempre; esto sólo evita ofrecer lo que va a negar.
import { formatMoney, formatQty } from './formatNumber';
import { lineaVencida } from './inventarioInicial';

export const MOTIVO_MINIMO = 5;

const ESTADO = {
    POR_AUTORIZAR: { label: 'Por autorizar', variant: 'warning' },
    PENDIENTE: { label: 'En cola', variant: 'neutral' },
    APLICANDO: { label: 'Aplicando', variant: 'info' },
    HECHO: { label: 'Aplicado', variant: 'success' },
    ERROR: { label: 'Falló', variant: 'danger' },
    INCIERTO: { label: 'Por revisar', variant: 'warning' },
    OMITIDO: { label: 'No se ajustó', variant: 'danger' },
    DESCARTADO: { label: 'Cerrado sin aplicar', variant: 'neutral' },
};
const DE_REVERSO = { HECHO: 'Revertido', PENDIENTE: 'Reversión en cola', APLICANDO: 'Revirtiendo', ERROR: 'Falló la reversión', INCIERTO: 'Reversión por revisar', DESCARTADO: 'Reversión cerrada' };

const esReverso = (m) => m?.sentido === 'REVERSO';
export const estadoEnCaja = (m) => ({
    label: (esReverso(m) && DE_REVERSO[m.estado]) || ESTADO[m?.estado]?.label || 'Sin estado',
    variant: ESTADO[m?.estado]?.variant ?? 'neutral',
});

export const productos = (n) => `${formatQty(n)} ${Number(n) === 1 ? 'producto' : 'productos'}`;
export const unidades = (n) => `${formatQty(n)} ${Number(n) === 1 ? 'unidad' : 'unidades'}`;

/** Lo que entra y sale, en unidades, de una lista de movimientos. `soloFalta`: sin lo ya hecho. */
export function totalesDe(movs, { soloFalta = false } = {}) {
    let entran = 0; let salen = 0;
    for (const m of movs ?? []) {
        for (const l of m.lineas ?? []) {
            if (soloFalta && l.hecho) continue;
            const u = Number(l.unidades) || 0;
            if (u > 0) entran += u; else salen -= u;
        }
    }
    return { productos: (movs ?? []).length, entran, salen };
}

/**
 * Lo que vale lo que entra y lo que sale. `valor` viene por línea, con signo, y
 * sólo a quien puede ver montos: sin él, null (no se muestra dinero). Una línea
 * con `valor` null (sin costo, o corregida al aplicar) se cuenta en `sinCosto`, nunca como $0.
 */
export function dineroDe(movs) {
    let entra = 0; let sale = 0; let sinCosto = 0; let vino = false;
    for (const m of movs ?? []) {
        for (const l of m.lineas ?? []) {
            if (l.valor === undefined || !Number(l.unidades)) continue;
            vino = true;
            if (l.valor === null) sinCosto += 1;
            else if (Number(l.valor) >= 0) entra += Number(l.valor); else sale -= Number(l.valor);
        }
    }
    return vino ? { entra, sale, sinCosto } : null;
}

/** «Un lote no tiene valor y no se suma.» Si todos tienen, ''. */
export function textoSinValor(d) {
    if (!d?.sinCosto) return '';
    return d.sinCosto === 1 ? 'Un lote no tiene valor y no se suma.' : `${formatQty(d.sinCosto)} lotes no tienen valor y no se suman.`;
}

/** «Vale $12.40 lo que entra y $3.00 lo que sale.» Sin dinero que mostrar, ''. */
export function textoDeDinero(d) {
    if (!d) return '';
    return [`Vale ${formatMoney(d.entra)} lo que entra y ${formatMoney(d.sale)} lo que sale.`, textoSinValor(d)].filter(Boolean).join(' ');
}

/** El valor de un lote, con el mismo menos que las cantidades. */
export const valorDelLote = (v) => (v == null ? 'Sin valor' : formatMoney(v).replace('-', '−'));

/** ¿Es un lote que ya venció, fuera del área de vencidos? */
export const loteYaVencido = (m, l, hoy) => !m?.is_vencidos && lineaVencida(l, hoy);

/**
 * Lo vencido que sobra no entra a la venta: la base lo quita del plan y lo deja
 * en `vencidosPorApartar`. Con esa lista se dice por qué falta; '' si no hay.
 */
export function avisoDeVencidos(lista) {
    const n = (lista ?? []).filter((x) => Number(x.no_entran_unidades) > 0).length;
    if (!n) return '';
    return n === 1 ? 'Un lote vencido que sobra no entra a la venta. Apártalo.' : `${formatQty(n)} lotes vencidos que sobran no entran a la venta. Apártalos.`;
}

/** Cómo quedó un lote, para los productos que no terminaron bien. */
export function estadoDeLinea(l) {
    if (l?.incierto) return 'no se sabe si se aplicó';
    if (l?.hecho) return 'aplicado';
    return l?.error || 'sin aplicar';
}

const GRUPO = {
    POR_AUTORIZAR: 'falta', PENDIENTE: 'cola', APLICANDO: 'cola',
    ERROR: 'problema', INCIERTO: 'problema', OMITIDO: 'problema', HECHO: 'hecho', DESCARTADO: 'cerrado',
};
export const GRUPOS = [
    { value: 'todos', label: 'Todos' },
    { value: 'problema', label: 'Con problema' },
    { value: 'falta', label: 'Por autorizar' },
    { value: 'cola', label: 'En cola' },
    { value: 'hecho', label: 'Aplicados' },
    { value: 'cerrado', label: 'Cerrados' },
];
export const grupoDe = (m) => GRUPO[m?.estado] ?? 'problema';

/**
 * En qué va el ajuste. `fase`: 'nada' (no hubo diferencias) · 'autorizar' ·
 * 'aplicando' · 'problemas' · 'listo'. Manda lo que sigue moviéndose.
 */
export function avanceEnCaja(movs = []) {
    const cuenta = { falta: 0, cola: 0, problema: 0, hecho: 0, cerrado: 0 };
    for (const m of movs) cuenta[grupoDe(m)] += 1;
    // El avance es de lo que se mandó a la caja: ni lo que falta autorizar ni
    // lo que se cerró sin aplicar.
    const mandados = cuenta.cola + cuenta.hecho + movs.filter((m) => m.estado === 'ERROR' || m.estado === 'INCIERTO').length;
    const fase = !movs.length ? 'nada' : cuenta.falta ? 'autorizar' : cuenta.cola ? 'aplicando' : cuenta.problema ? 'problemas' : 'listo';
    return { ...cuenta, total: movs.length, mandados, terminados: mandados - cuenta.cola, fase,
        revertidos: movs.filter((m) => esReverso(m) && m.estado === 'HECHO').length };
}

/** «unos 6 minutos», al tope por minuto de la base. */
export function cuantoTarda(cuantos, porMinuto) {
    const min = Math.ceil(Number(cuantos) / Math.max(1, Number(porMinuto) || 1));
    if (min <= 1) return 'cerca de un minuto';
    if (min < 60) return `unos ${min} minutos`;
    const h = Math.floor(min / 60); const r = min % 60;
    return `unas ${h} h${r ? ` ${r} min` : ''}`;
}

const mismoProducto = (a, b) => a.erp_product_id === b.erp_product_id && a.is_vencidos === b.is_vencidos;
const CERRABLES = new Set(['POR_AUTORIZAR', 'PENDIENTE', 'ERROR', 'INCIERTO']);

/**
 * Qué se puede hacer con un producto. `aviso` explica por qué no se ofrece algo.
 *   medidos — productos que otro conteo midió después (`medidos_despues`)
 */
export function accionesDe(m, movs, medidos = []) {
    const medido = medidos.includes(m.erp_product_id) && CERRABLES.has(m.estado);
    const yaRevertido = !esReverso(m) && movs.some((r) => esReverso(r) && mismoProducto(r, m));
    const fallo = m.estado === 'ERROR' || m.estado === 'INCIERTO';
    const enCola = movs.some((x) => x.estado === 'PENDIENTE' || x.estado === 'APLICANDO');
    const movio = (m.lineas ?? []).some((l) => l.hecho && Number(l.movido) !== 0);
    // Igual que la base: con una línea en duda, o hecha sin anotar cuánto, no se revierte.
    const enDuda = (m.lineas ?? []).some((l) => l.incierto || (l.hecho && (l.movido ?? '') === ''));
    let aviso = null;
    if (medido) aviso = 'Otro conteo más nuevo ya midió este producto. Ciérralo sin aplicar.';
    else if (fallo && yaRevertido) aviso = 'Este producto ya se revirtió. No se puede reintentar.';
    else if (m.estado === 'INCIERTO') aviso = 'Puede haberse aplicado una parte. Revisa los movimientos del producto antes de reintentar.';
    else if (enDuda && !fallo && !esReverso(m) && !yaRevertido) aviso = 'No se sabe con exactitud cuánto se movió. No se puede revertir desde aquí.';
    return {
        reintentar: fallo && !yaRevertido && !medido,
        cerrar: CERRABLES.has(m.estado),
        // De uno por revisar no se sabe cuánto se movió: la base no lo revierte.
        revertir: !esReverso(m) && !yaRevertido && !enCola && movio && !enDuda && ['HECHO', 'ERROR', 'DESCARTADO'].includes(m.estado),
        aviso,
    };
}

/**
 * Lo que de verdad toca un cierre. La base cierra por producto, así que se
 * lleva también su otra área (normal y vencidos). Sin lista: sólo lo que falta.
 */
export function loQueSeCierra(movs, ids = null) {
    if (!ids) return movs.filter((m) => m.estado === 'POR_AUTORIZAR' || m.estado === 'PENDIENTE');
    const s = new Set(ids);
    return movs.filter((m) => s.has(m.erp_product_id) && CERRABLES.has(m.estado));
}

/** La lista de `conteo_caja_revertir`, separada en lo que se puede y lo que no. */
export function planDeReversion(lista = [], elegidos = null) {
    const puede = lista.filter((p) => p.puede);
    const marcados = elegidos ? puede.filter((p) => elegidos.has(p.producto_id)) : puede;
    return { puede, noPuede: lista.filter((p) => !p.puede), marcados,
        ids: [...new Set(marcados.map((p) => p.producto_id))], totales: totalesDe(marcados) };
}

export const TIPO_DE_HISTORIA = { APLICAR: 'Autorizó', DESCARTAR: 'Cerró sin aplicar', REVERTIR: 'Revirtió' };

/**
 * El primer producto de un inventario inicial (`resumen.inicial`; nulo en los
 * demás conteos): se carga uno solo, alguien lo ve bien en la caja y recién ahí
 * se autoriza el resto. `accion`: 'autorizar' · 'confirmar' · null.
 */
const PRIMERO = {
    FALTA: { accion: 'autorizar', texto: 'Primero se carga un solo producto. El resto espera hasta que alguien lo vea bien en la caja.' },
    EN_COLA: { accion: null, texto: 'Se está cargando el primer producto. Tarda cerca de un minuto.' },
    CON_PROBLEMA: { accion: null, texto: 'El primer producto tuvo un problema. Revísalo en la lista. El resto sigue bloqueado.' },
    POR_CONFIRMAR: { accion: 'confirmar', texto: 'Ya se cargó el primer producto. Míralo en la caja: existencia, lote y vencimiento. El resto sigue bloqueado hasta que lo confirmes.' },
};
/** Por qué no siguió sola la carga (`inicial.detenido.motivo`). */
const DETENIDO = {
    NO_COINCIDE: 'No quedó igual en la caja. El resto no se cargó.',
    SIN_LECTURA: 'No se pudo leer en la caja. El resto no se cargó.',
    HAY_UN_CONTEO_MAS_NUEVO: 'Un conteo más nuevo ya midió productos de éste. Ciérralos sin aplicar y compara otra vez.',
};
/** «Lote L1, vence 08/28: contado 20 · en la caja 10», una por lote distinto. */
const diferencias = (detenido) => (detenido?.distintos ?? []).map((d) => {
    const vence = d.vence ? `vence ${d.vence.slice(5, 7)}/${d.vence.slice(2, 4)}` : '';
    const cual = [d.lote && `Lote ${d.lote}`, vence].filter(Boolean).join(', ');
    return `${cual ? `${cual}: contado` : 'Contado'} ${formatQty(d.contado)} · en la caja ${formatQty(d.caja)}`;
});
/**
 * `automatico`: el portal compara el primero y sigue solo. `accion: 'comparar'`:
 * se detuvo; se compara otra vez o se confirma a mano. `mirando`: todavía compara.
 */
export function primeroDelInicial(inicial, movs = []) {
    let p = PRIMERO[inicial?.estado];
    if (p && inicial.automatico && inicial.estado === 'POR_CONFIRMAR') {
        const d = inicial.detenido;
        p = d
            ? { accion: 'comparar', texto: DETENIDO[d.motivo] ?? 'La carga se detuvo en el primer producto. El resto no se cargó.', detalles: diferencias(d) }
            : { accion: null, mirando: true, texto: 'Ya se cargó el primer producto. Se está comparando con la caja. Si quedó igual, sigue sola.' };
    }
    if (!p) return null;
    const mov = movs.find((m) => m.id === inicial.movimiento_id) ?? null;
    // Sin nada por cargar ni cargándose no hay primero que pedir.
    if (inicial.estado === 'FALTA' && !mov) return null;
    return { ...p, estado: inicial.estado, mov };
}

/** ¿Este producto espera a que cierre la sucursal? El primero de un inventario inicial, no. */
export const esperaElCierre = (resumen, mov) => !!resumen?.abierta_ahora
    && !(mov && mov.id === resumen.inicial?.movimiento_id && ['EN_COLA', 'CON_PROBLEMA'].includes(resumen.inicial.estado));

/** Nadie lo confirmó: el sistema comparó el primero y siguió solo. null si fue una persona. */
export const primeroSinPersona = (inicial) => (inicial?.confirmado_at && !inicial.confirmado_por ? 'El primer producto quedó bien y la carga siguió sola.' : null);

/** Lo que dice la comparación con la caja al terminar. `null`: todavía no toca. */
export function comparacionDelInicial(inicial) {
    if (!inicial?.por_comparar) return null;
    const lista = inicial.distintos ?? [];
    if (!inicial.comparado_at) return { hecha: false, lista: [], texto: 'Falta comparar la caja con lo contado.' };
    return {
        hecha: true, lista,
        texto: lista.length
            ? `${productos(lista.length)} no ${lista.length === 1 ? 'coincide' : 'coinciden'} con la caja. Aquí no se corrige nada: revísalos.`
            : `La caja quedó como se contó. ${productos(inicial.comparados)} ${Number(inicial.comparados) === 1 ? 'comparado' : 'comparados'}.`,
    };
}
/** «Contado 7 · En la caja 14». El revertido lo dice: falta cargarlo a mano. */
export const textoDeDistinto = (d) => `${Number(d.contado) ? `Contado ${formatQty(d.contado)}` : 'No se contó'} · En la caja ${formatQty(d.caja)}${d.revertido ? ' · Se revirtió' : ''}`;
