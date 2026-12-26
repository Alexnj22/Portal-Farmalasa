import { mensajeAmigable } from './errorMessages';
/**
 * Las reglas de una propuesta de MIN·MAX — las mismas que vigila la base.
 *
 * Viven en su propio archivo por dos motivos. El chico: exportarlas desde
 * `WidgetMinMaxRequest.jsx`, que exporta componentes, rompe el recargado en
 * caliente y el lint lo marca. El grande: son la MITAD de una regla que también
 * está escrita en Postgres —`mmcr_pair_valid` y `mmcr_reason_required`—, y una
 * regla partida en dos idiomas se separa sola si nadie la puede ver junta ni
 * probar aparte. `tests/unit/minmaxSolicitud.test.js` corre exactamente los
 * mismos casos que se corrieron contra la tabla real antes de aplicarla.
 */

/**
 * El par válido: o el MIN es 0 y el MAX no pasa de 1 —el producto retirado, o el
 * «traelo sólo si lo piden»— o el MIN es al menos 1 y el MAX lo supera.
 *
 * Es `mmcr_pair_valid` al pie de la letra. La pantalla pedía `MAX > MIN` a
 * secas, que es MÁS estricto que la base: dejaba fuera el 0 · 0 que la tabla sí
 * acepta, así que retirar un producto era imposible desde el widget y se
 * terminaba pidiendo 0 · 1 —que no es lo mismo: manda a comprar una unidad—.
 * Reportado el 2026-08-13.
 */
export function parMinMaxValido(min, max) {
    if (min == null || max == null || Number.isNaN(min) || Number.isNaN(max)) return false;
    return min === 0 ? max >= 0 && max <= 1 : min >= 1 && max > min;
}

/**
 * Para la reposición, «—» y «0» son el MISMO número.
 *
 * El pedido entra por `minmax_eff_max(...) > 0` (`get_pedido_preview`), y esa
 * función coalesce los NULL a 0: un producto sin par publicado y uno publicado
 * en 0 · 0 son indistinguibles ahí. La pantalla los dibuja distinto —«—» contra
 * «0»— y eso hizo creer que pasar de uno al otro era un ajuste.
 */
const comoNumero = (v) => v ?? 0;

/**
 * ¿Este ajuste deja la sala exactamente como está?
 *
 * Reportado el 2026-08-14: de las 5 propuestas pendientes de Salud 2, CUATRO
 * pedían 0 · 0 sobre un producto que ya no se reponía —tres de ellas desde
 * «— · —»—. Ninguna cambiaba nada, todas gastaban la atención de quien aprueba,
 * y la del producto oculto ni siquiera se podía aprobar.
 *
 * Es la mitad en el navegador de `mmcr_solicitud_con_efecto` (migración
 * 20260814142852), con una diferencia deliberada: acá se compara contra el par
 * que el formulario tiene a la vista, y allá contra el que está guardado. Si
 * los dos no coinciden —formulario viejo—, manda el de la base.
 */
export function ajusteSinCambio(actual, pedidoMin, pedidoMax) {
    if (!parMinMaxValido(pedidoMin, pedidoMax)) return false;
    return comoNumero(actual?.min) === pedidoMin && comoNumero(actual?.max) === pedidoMax;
}

/**
 * Por qué este par no sirve con la regla de envío de Bodega, con su sugerencia;
 * `null` si sirve. Es el MAX el que manda: la sala se repone hasta ahí, así que
 * un MAX menor a lo que Bodega envía pide algo que no le puede llegar. El 0 · 0
 * queda libre porque apaga el producto: no pide nada.
 */
export function avisoDeEnvioMinMax(minimo, pedidoMin, pedidoMax) {
    if (!minimo?.unidades || !parMinMaxValido(pedidoMin, pedidoMax)) return null;
    if ((pedidoMin === 0 && pedidoMax === 0) || pedidoMax >= minimo.unidades) return null;
    const n = minimo.unidades;
    return `Bodega envía este producto de a ${minimo.texto} (${n} ${n === 1 ? 'unidad' : 'unidades'}). Con Máx ${pedidoMax} no le llegaría a la sucursal. Sugerencia: pon Máx ${n} o más. Si ya no debe reponerse, deja Mín 0 y Máx 0.`;
}

/** No se pudieron leer las ventas ni la existencia: no es que no haya. */
export const AVISO_VENTAS_SIN_LEER = 'No se pudieron leer las ventas ni la existencia de este producto.';

/**
 * La última venta, dicha de las dos formas que hacen falta a la vez: la fecha
 * —para poder ir a buscarla— y hace cuánto —que es lo que uno decide leyendo—.
 *
 * «20 ene 2026» solo obliga a restar de cabeza; «hace 7 meses» solo no se puede
 * verificar contra nada. Juntas: «20 ene 2026 · hace 7 meses».
 *
 * El `T12:00:00` no es decorativo: la columna es `date` y `new Date('2026-01-20')`
 * se interpreta como medianoche UTC, que en El Salvador (UTC−6) es el 19 a las
 * 18:00 — la pantalla mostraría el día anterior.
 */
export function fmtUltimaVenta(fechaISO) {
    if (!fechaISO) return 'Nunca';
    const d = new Date(`${String(fechaISO).slice(0, 10)}T12:00:00`);
    if (Number.isNaN(d.getTime())) return 'Nunca';
    const fecha = d.toLocaleDateString('es-SV', { day: 'numeric', month: 'short', year: 'numeric' });
    const dias = Math.floor((Date.now() - d.getTime()) / 86400000);
    const rel = dias <= 0 ? 'hoy'
        : dias === 1 ? 'ayer'
        : dias < 30 ? `hace ${dias} días`
        : (() => { const m = Math.round(dias / 30.44); return `hace ${m} ${m === 1 ? 'mes' : 'meses'}`; })();
    return `${fecha} · ${rel}`;
}

/** Cuántas veces más grande. Un decimal alcanza: «7.1×» ya dice todo. */
const veces = (pedido, hoy) => (pedido / hoy).toLocaleString('es-SV', { maximumFractionDigits: 1 });

/** Un salto de este tamaño ya no se explica solo. */
export const SALTO_QUE_EXIGE_MOTIVO = 3;

/**
 * Por qué ESTE ajuste no puede ir sin motivo. Devuelve la lista de razones,
 * lista para mostrar; vacía significa que el motivo es opcional.
 *
 * Las tres son la misma idea: el número propuesto no se entiende mirándolo.
 *
 *  1. **Cero.** Es la única propuesta que APAGA el producto —deja de entrar en
 *     los pedidos de esa sala— y no hay forma de deducir por qué desde el
 *     número. Quien lo apruebe necesita leerlo.
 *  2. **Triplicar.** Pasar de 24 a 150 mueve plata de verdad en inventario, y el
 *     historial de ventas que la pantalla muestra al lado casi nunca lo
 *     respalda solo: las cuatro propuestas que hay en la tabla lo dicen en el
 *     motivo («por más rotación», «cliente disminuyó compra»).
 *  3. **Empezar de cero.** Si hoy no hay MIN·MAX, cualquier número es un
 *     estreno: no hay contra qué compararlo, así que el motivo ES la
 *     justificación entera. Incluye el caso «todavía no tiene parámetros en
 *     esta sucursal», donde `actual` viene en null.
 *
 * Bajar un número NO exige motivo por sí solo: la mitad de la razón de esta
 * pantalla es corregir un máximo inflado, y cobrarle un texto a cada corrección
 * hacia abajo es cobrarle a lo que uno quiere que pase. El 0 · 0 es la
 * excepción, y es excepción porque apaga, no porque baje.
 *
 * @param {{min: number|null, max: number|null}|null} actual  el MIN·MAX de hoy
 * @param {number|null} pedidoMin
 * @param {number|null} pedidoMax
 */
export function motivosQueExigenExplicacion(actual, pedidoMin, pedidoMax) {
    if (!parMinMaxValido(pedidoMin, pedidoMax)) return [];
    if (pedidoMin === 0 && pedidoMax === 0) {
        return ['Se deja en cero: el producto deja de reponerse.'];
    }
    if (actual?.min == null || actual?.max == null) {
        return ['El producto todavía no tiene Mín y Máx en esta sucursal.'];
    }
    const motivos = [];
    /** @type {[string, number, number][]} */
    const lados = [['Mín', actual.min, pedidoMin], ['Máx', actual.max, pedidoMax]];
    for (const [rotulo, hoy, pedido] of lados) {
        if (!pedido) continue;                        // dejar un lado en 0 no es un salto
        if (hoy === 0) motivos.push(`El ${rotulo} de hoy es 0 y se propone ${pedido}.`);
        else if (pedido >= hoy * SALTO_QUE_EXIGE_MOTIVO) {
            motivos.push(`El ${rotulo} propuesto (${pedido}) es ${veces(pedido, hoy)}× el de hoy (${hoy}).`);
        }
    }
    return motivos;
}

/**
 * La solicitud lista para `insertMinMaxChangeRequest`. Estaba escrita dentro
 * de `WidgetMinMaxRequest.jsx`; se mudó acá el 2026-09-30 con la app.
 * `actual` = `{ min, max, sales6m }` (de `effectiveMinMaxPair`) y `ventas` =
 * el contexto de `fetchMinMaxContextoVenta`, retratos del momento en que se
 * propuso. `requested_by` es el CORREO: así lo guarda y lo busca la tabla.
 */
export function solicitudDeMinMax({ producto, erpSucursalId, actual, ventas, min, max, motivo, usuario }) {
    return {
        erp_product_id:       producto.id,
        erp_sucursal_id:      Number(erpSucursalId),
        product_name:         producto.nombre,
        current_min:          actual?.min ?? null,
        current_max:          actual?.max ?? null,
        current_sales_6m:     actual?.sales6m ?? null,
        current_sales_mes:    ventas?.unidadesMes ?? null,
        current_ultima_venta: ventas?.ultimaVenta ?? null,
        current_existencia:   ventas?.existencia ?? null,
        requested_min:        min,
        requested_max:        max,
        reason:               String(motivo ?? '').trim() || null,
        requested_by:         usuario?.email ?? '',
        requested_by_id:      usuario?.id ?? null,
        requested_by_name:    usuario?.name ?? null,
    };
}

/**
 * Lo que dice la base cuando rechaza una solicitud de Min/Max, en palabras.
 * @param {string|{ message?: string }} [error]
 * @param {string} [sala]
 */
export function mensajeDeMinMax(error = '', sala = 'la sucursal') {
    // Recibe el error o su texto: dos pantallas le pasan el objeto entero.
    const msg = typeof error === 'string' ? error : String(error?.message ?? '');
    if (msg.includes('row-level security')) return 'No tienes permiso para crear solicitudes de Ajuste de Mín/Máx.';
    if (msg.includes('mmcr_reason_required')) return 'Este ajuste necesita un motivo.';
    if (msg.includes('mmcr_pair_valid')) return 'Ese par de Mín y Máx no es válido.';
    if (msg.includes('MMCR_PRODUCTO_OCULTO')) return `Este producto está oculto en ${sala}. Primero hay que mostrarlo de nuevo en Mín/Máx.`;
    if (msg.includes('MMCR_SIN_CAMBIO')) return `${sala} ya está así. Esta solicitud no cambiaría nada.`;
    if (msg.includes('MMCR_BODEGA')) return 'Bodega no admite estas solicitudes. Su Mín y su Máx salen de la suma de las sucursales.';
    return mensajeAmigable(msg || null, 'No se pudo enviar la solicitud.');
}

// ── La presentación de referencia (2026-10-09), portal y app ────────────────

/** Las presentaciones del producto tal como las lee el formulario (factor y tipo). */
export const presentacionesDelProducto = (filas = []) => (filas || [])
    .map((r) => ({ tipo: r.presentaciones?.tipo, factor: r.factor, descripcion: r.descripcion }))
    .filter((p) => p.factor);

/** La «caja» más grande (factor > 1), para decir cuántas unidades trae. */
export function presentacionDominante(pres) {
    const uniq = [...new Map((pres || []).map((p) => [p.factor, p])).values()];
    return uniq.filter((p) => p.factor > 1).sort((a, b) => b.factor - a.factor)[0] || null;
}

/** «≈ N CAJA» para un valor en unidades (hacia arriba: la caja no se parte). */
export function equivalenteEnCajas(unidades, pres) {
    const d = presentacionDominante(pres);
    const n = Number(unidades);
    if (!d || !n) return null;
    return `≈ ${Math.ceil(n / d.factor)} ${(d.tipo || 'caja').trim()}`;
}
