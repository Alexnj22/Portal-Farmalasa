/**
 * El cobro de una preventa en la caja de hoy — la parte PURA (2026-11-17).
 *
 * La caja cobra en dos pasos que hoy arma su pantalla (`venta.js`):
 *   1. `process=insert` (F2 Pagar, `senddata`): guarda la factura con los
 *      productos que la preventa ya trae, la apertura, el turno y la caja.
 *   2. `process=imprimir_fact` (Enter en «Efectivo», `imprimev`): la finaliza
 *      con el efectivo recibido.
 * Levantado del código de la pantalla tras un cobro real de prueba (Salud 4,
 * factura 415125): `docs/COBRO-EN-LA-CAJA-COMO-LO-HACE-EL-SISTEMA-2026-11-17.md`.
 *
 * Esto sólo LEE lo que devuelve la caja y ARMA lo que hay que mandarle; quien
 * habla con ella es `supabase/functions/_shared/preventaCaja.ts`. Sin red ni
 * navegador, para poder enfrentarlo con la pantalla de la caja en una prueba.
 *
 * Sólo consumidor final y ticket. Crédito fiscal y clientes que retienen
 * llevan IVA y retención calculados aparte (`setTotals`): eso se cobra en la
 * caja hasta medirlo.
 */

const num = (s) => {
    const n = Number(String(s ?? '').replace(/,/g, ''));
    return Number.isFinite(n) ? n : 0;
};
const r2 = (v) => Math.round(v * 100) / 100;
const f2 = (v) => r2(v).toFixed(2);

/** Las etiquetas de apertura de un trozo de HTML, con sus atributos leídos. */
function etiquetas(html, nombre) {
    const re = new RegExp(`<${nombre}\\b([^>]*)>`, 'gi');
    return [...html.matchAll(re)].map((m) => ({ attrs: leerAtributos(m[1]), fin: m.index + m[0].length, inicio: m.index }));
}

import { formatMoney } from './formatNumber.js';
import { motivoDePosEscrito } from './posDeTarjeta.js';

/** `a="x" b='y' c=z d` → { a:'x', b:'y', c:'z', d:'' }. Tolera las comillas escapadas del JSON. */
export function leerAtributos(s) {
    const limpio = String(s).replace(/\\(["'])/g, '$1');
    const out = {};
    for (const m of limpio.matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
        out[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? '';
    }
    return out;
}

/** El valor de un `<input id=…>` dentro de una fila. */
function valorDe(tr, id) {
    const e = etiquetas(tr, 'input').find((t) => t.attrs.id === id);
    return e ? (e.attrs.value ?? '') : null;
}

/** La lista desplegable (etiqueta select) cuya clase incluye `clase`, con su opción elegida. */
function elegidaDe(tr, clase) {
    const sel = etiquetas(tr, 'select').find((t) => String(t.attrs.class ?? '').split(/\s+/).includes(clase));
    if (!sel) return null;
    const cierre = tr.indexOf('</select', sel.fin);
    const cuerpo = tr.slice(sel.fin, cierre < 0 ? undefined : cierre);
    const opciones = etiquetas(cuerpo, 'option').map((o) => o.attrs);
    // Como el navegador: la marcada `selected`, y si ninguna, la primera.
    return opciones.find((o) => 'selected' in o) ?? opciones[0] ?? null;
}

/**
 * Los productos de una preventa, leídos de la `lista` que devuelve
 * `cargar_data`, con los mismos campos que arma `senddata` por fila.
 * Las filas con cantidad 0 o sin precio se marcan (`invalida`): la pantalla de
 * la caja las rechaza («Seleccione al menos un producto»).
 */
export function leerRenglonesDeLista(lista) {
    const html = String(lista ?? '');
    const filas = [];
    const re = /<tr\b([^>]*)>([\s\S]*?)<\/tr>/gi;
    for (const m of html.matchAll(re)) {
        const attrsTr = leerAtributos(m[1]);
        const tr = m[2];
        const primera = tr.match(/<td\b[^>]*>([\s\S]*?)<\/td>/i)?.[1] ?? '';
        // Sin recortar: la pantalla lo manda con sus espacios (`td:eq(0)).text()`).
        const id = primera.replace(/<[^>]*>/g, '');
        const precio = elegidaDe(tr, 'sel_r');
        const fila = {
            id_detalle: attrsTr.id_detalle ?? '',
            id,
            precio: valorDe(tr, 'precio_venta') ?? '',
            cantidad: num(valorDe(tr, 'cant')),
            unidades: valorDe(tr, 'unidades') ?? '',
            subtotal: valorDe(tr, 'subtotal_fin') ?? '',
            id_presentacion: elegidaDe(tr, 'sel')?.value ?? '',
            exento: valorDe(tr, 'exento') ?? '0',
            id_lote: Number.parseInt(elegidaDe(tr, 'lote-select')?.value ?? '', 10) || 0,
            precio_seleccionado: precio?.['data-key-precio'] ?? '',
            id_promo: valorDe(tr, 'id_promo') ?? '',
            descuento_promo: valorDe(tr, 'descuento_promo') ?? '',
            descuento_tipo: valorDe(tr, 'descuento_tipo') ?? '',
        };
        fila.invalida = !(fila.cantidad > 0 && fila.precio);
        filas.push(fila);
    }
    return filas;
}

/**
 * Los totales como `totalColumns` + `setTotals` de la pantalla de la caja
 * (releídos el 2026-11-18), para los tres documentos:
 *   · crédito fiscal: los subtotales de la preventa ya vienen sin IVA; IVA =
 *     gravado × 13 % redondeado a 2; si el cliente retiene, retención = gravado × su porcentaje;
 *   · consumidor final y ticket: los precios ya traen el IVA (no se suma); si el
 *     cliente retiene, retención = gravado ÷ 1.13 × su porcentaje.
 * La retención sólo corre desde `monto_retencion` (100 en la caja) y sólo con
 * «retiene 1»: al cargar el cliente la caja pone en 0 el porcentaje del 10.
 * Total = gravado + exento + IVA − retención, redondeado a 4 y mostrado a 2.
 * Enfrentado con facturas reales (CCF 410964, COF 414169: al centavo).
 *
 * `imp`: { tipo, iva, retiene, porc_retencion, monto_retencion }. Sin él, un
 * consumidor final sin retención (lo que se cobraba antes).
 */
export function totalesDeCobro(renglones, imp = {}) {
    let gravado = 0, exento = 0, descuento = 0, hayGravado = false, hayExento = false;
    for (const r of renglones) {
        const sub = num(r.subtotal);
        if (String(r.id).trim() === '-999') { gravado -= sub; descuento += sub; continue; }
        if (Number.parseInt(r.exento, 10) === 0) { gravado += sub; hayGravado = true; } else { exento += sub; hayExento = true; }
    }
    const tipo = String(imp.tipo ?? 'COF');
    const tasa = imp.iva == null || imp.iva === '' ? 0.13 : num(imp.iva);
    const porc = num(imp.porc_retencion);
    const desde = imp.monto_retencion == null || imp.monto_retencion === '' ? 100 : num(imp.monto_retencion);
    const retiene = String(imp.retiene ?? '').trim() === '1' && gravado >= desde;
    const iva = tipo === 'CCF' ? r2(gravado * tasa) : 0;
    const retencion = !retiene ? 0 : tipo === 'CCF' ? gravado * porc : (gravado / 1.13) * porc;
    const total = Math.round((gravado + exento + iva - retencion) * 10000) / 10000;
    return {
        gravado: r2(gravado), exento: r2(exento), iva, gravado_iva: r2(gravado + iva), retencion: r2(retencion), percepcion: 0,
        total: r2(total), descuento: r2(descuento), items: renglones.length, mixto: hayGravado && hayExento,
    };
}

/** Qué impide cobrar esta preventa desde el portal, o null. La forma de pago la juzga `problemaDelPago`. */
export function motivoParaNoCobrar({ renglones, tipo_documento, totales }) {
    if (!renglones?.length) return 'La preventa no tiene productos.';
    if (renglones.some((r) => r.invalida)) return 'Hay un producto sin cantidad o sin precio. Corrígelo antes de cobrar.';
    if (!['COF', 'CCF', 'TIK'].includes(String(tipo_documento))) return 'La preventa no dice qué documento lleva.';
    // La pantalla de la caja suma mal una venta con productos exentos y gravados
    // juntos (arrastra el subtotal de la fila anterior): no se cobra hasta medirla.
    if (totales?.mixto) return 'Tiene productos exentos y gravados juntos. Avísale a Soporte antes de cobrarla.';
    return null;
}

/** Unidades por producto (o producto y lote), sin el renglón del descuento (-999). */
function unidadesPor(filas, clave) {
    const m = new Map();
    for (const r of filas ?? []) {
        if (Number(r.id ?? r.producto_id) === -999) continue;
        const k = clave(r);
        m.set(k, Math.round(((m.get(k) ?? 0) + num(r.cantidad) * (num(r.unidades ?? r.factor) || 1)) * 1000) / 1000);
    }
    return m;
}
const mismasUnidades = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

/**
 * ¿Lo que tiene la CAJA es la venta que guardó el portal? (2026-12-23.) Un
 * cambio que la caja guardó sin contestar deja al portal con la venta vieja, y
 * con el mismo total se cobraba otra cosa: otro cliente, lote o producto.
 *
 * `cabecera` y `renglones`: lo leído de `cargar_data`. `venta`: `preventas.venta`.
 * `enviados`: los renglones que se mandaron (`destino.renglones`), que dicen el
 * lote; sin ellos no se compara. Las cantidades van en unidades: una caja puede
 * salir suelta de varios lotes. Devuelve qué tiene distinto, o null.
 * @param {{ cabecera: any, renglones: any[], venta: any, enviados?: any[] | null }} p
 * @returns {string | null}
 */
export function diferenciaConLaCaja({ cabecera, renglones, venta, enviados = null }) {
    const cliente = String(cabecera?.id_cliente ?? '').trim();
    const generico = cliente === '' || cliente === '-1';
    if (cliente !== String(venta?.cliente?.id ?? '').trim() && !(generico && venta?.cliente?.generico)) return 'otro cliente';
    if ((String(cabecera?.tipo_documento) === 'CCF') !== (venta?.documento === 'credito_fiscal')) return 'otro comprobante';
    const deProducto = (r) => String(Number(r.id ?? r.producto_id));
    if (!mismasUnidades(unidadesPor(renglones, deProducto), unidadesPor(venta?.renglones, deProducto))) return 'otros productos o cantidades';
    const deLote = (r) => `${deProducto(r)}|${Number(r.id_lote) || 0}`;
    if (enviados?.length && !mismasUnidades(unidadesPor(renglones, deLote), unidadesPor(enviados, deLote))) return 'otro lote';
    return null;
}

// ── Las formas de pago (2026-11-18) ─────────────────────────────────────────
// Las seis de la caja (`#con_pago` en `venta.php`), con el código que espera
// `credito`. En la caja todo lo que no es efectivo lleva un texto libre en
// «datos extra»; el kiosco pide cada dato por separado y lo arma siempre igual.
export const CODIGO_DE_PAGO = { contado: '0', credito: '1', tarjeta: '2', cheque: '3', bitcoin: '4', transferencia: '5' };

const limpio = (s) => String(s ?? '').trim();

/** Lo mínimo que se cobra con tarjeta (usuario, 2026-12-11). */
export const MINIMO_TARJETA = 5;

/**
 * Qué le falta a la forma de pago para cobrar, o null.
 * @param {{ pago: string, detalle?: { terminal?: string, escrito?: string|boolean, boleta?: string, banco?: string, referencia?: string, numero?: string, ultimos4?: string, autorizacion?: string },
 *   total: number|string, efectivo?: number|string, clienteGenerico?: boolean }} cobro
 */
export function problemaDelPago({ pago, detalle = {}, total, efectivo, clienteGenerico }) {
    if (!(pago in CODIGO_DE_PAGO)) return 'Elige la forma de pago.';
    if (pago === 'contado' && !(Number(efectivo) >= Number(total))) return 'El efectivo no alcanza para el total.';
    if (pago === 'tarjeta') {
        if (Number(total) < MINIMO_TARJETA) return `Con tarjeta el mínimo es ${formatMoney(MINIMO_TARJETA)}.`;
        const malEscrito = detalle.escrito ? motivoDePosEscrito(limpio(detalle.terminal), detalle.escrito) : null;
        if (malEscrito) return malEscrito;
        if (!limpio(detalle.terminal)) return 'Elige el POS con que se pagó.';
        if (!/^\d{1,12}$/.test(limpio(detalle.boleta))) return 'Escribe el número de boleta del POS.';
        // Del voucher, para cuadrar con la liquidación del banco (usuario, 2026-12-11).
        if (!/^\d{4}$/.test(limpio(detalle.ultimos4))) return 'Escribe los últimos 4 dígitos de la tarjeta.';
        if (!/^[A-Za-z0-9]{4,8}$/.test(limpio(detalle.autorizacion))) return 'Escribe el número de autorización del voucher.';
    }
    if (pago === 'transferencia' && (!limpio(detalle.banco) || !limpio(detalle.referencia))) return 'Escribe el banco y la referencia de la transferencia.';
    if (pago === 'cheque' && (!limpio(detalle.banco) || !limpio(detalle.numero))) return 'Escribe el banco y el número del cheque.';
    if (pago === 'bitcoin' && !limpio(detalle.referencia)) return 'Escribe la referencia del pago.';
    if (pago === 'credito' && clienteGenerico) return 'Para dar crédito, elige un cliente con nombre.';
    return null;
}

/**
 * Lo que falta, para el botón de cobrar: ahí caben unas 26 letras. Una frase más
 * larga se corta por los dos lados, así que el botón lleva un texto corto y la
 * frase entera (`explica`) va encima.
 */
export function faltaEnElBoton(falta) {
    const texto = limpio(falta);
    if (!texto) return { boton: '', explica: null };
    if (texto.length <= 26) return { boton: texto.replace(/\.$/, ''), explica: null };
    return { boton: /elige un cliente/i.test(texto) ? 'Elige un cliente' : 'Revisa el pago', explica: texto };
}

const centavos = (v) => Math.round((Number(v) || 0) * 100);

/**
 * Cómo se reparte un pago mixto (contrato con Funciones, 2026-12-11). La caja
 * acepta una forma de pago por venta: el mixto sale a crédito y cada forma se
 * abona en el acto. A lo sumo un renglón «credito», sin monto: se lleva el
 * resto. Sin él, el EFECTIVO es lo que el cliente entrega: se abona lo que
 * falta para el total y lo demás es vuelto (compra 18, 8 con tarjeta, entrega
 * 20 → abona 10, vuelto 10). Devuelve `{ partes, pagado, credito, vuelto }`
 * con los montos YA aplicados: eso es lo que va al servidor.
 */
export function repartirMixto(partes = [], total) {
    const tot = centavos(total);
    const conCredito = partes.some((x) => x.pago === 'credito');
    const otros = partes.filter((x) => x.pago !== 'credito' && x.pago !== 'contado').reduce((s, x) => s + centavos(x.monto), 0);
    let vuelto = 0;
    const salida = partes.map((x) => {
        if (x.pago === 'credito') return { pago: 'credito', detalle: {} };
        if (x.pago !== 'contado' || conCredito) return { pago: x.pago, monto: centavos(x.monto) / 100, detalle: x.detalle ?? {} };
        const recibido = centavos(x.monto);
        const aplicado = Math.max(0, Math.min(recibido, tot - otros));
        vuelto = recibido - aplicado;
        return { pago: 'contado', monto: aplicado / 100, detalle: { ...(x.detalle ?? {}), recibido: recibido / 100, vuelto: vuelto / 100 } };
    });
    const pagado = salida.filter((x) => x.pago !== 'credito').reduce((s, x) => s + centavos(x.monto), 0);
    return { partes: salida, pagado: pagado / 100, credito: conCredito ? Math.max(0, tot - pagado) / 100 : 0, vuelto: vuelto / 100 };
}

/**
 * Qué le falta a un pago mixto para cobrar, o null. Sin crédito, lo pagado
 * cubre el total exacto (el efectivo de más es vuelto); con crédito, más de 0
 * y menos que el total. Siempre exige cliente con nombre y nada vencido.
 * @param {{ partes: { pago: string, monto?: number|string, detalle?: object }[], total: number|string,
 *   clienteGenerico?: boolean, vencido?: number }} cobro
 */
export function problemaDelMixto({ partes = [], total, clienteGenerico, vencido = 0 }) {
    if (clienteGenerico) return 'Para el pago mixto, elige un cliente con nombre.';
    if (Number(vencido) > 0) return 'El cliente tiene crédito vencido: cóbralo con una sola forma.';
    const creditos = partes.filter((x) => x.pago === 'credito');
    if (creditos.length > 1) return 'Deja un solo renglón de crédito.';
    const pagos = partes.filter((x) => x.pago !== 'credito');
    if (!pagos.length) return 'Escribe cuánto se pagó con cada forma.';
    if (new Set(pagos.map((x) => x.pago)).size !== pagos.length) return 'No repitas una forma de pago.';
    if (pagos.some((x) => !(Number(x.monto) > 0))) return 'Escribe cuánto se pagó con cada forma.';
    for (const x of pagos) {
        if (x.pago === 'contado') continue;
        const falta = problemaDelPago({ pago: x.pago, detalle: x.detalle ?? {}, total: x.monto });
        if (falta) return falta;
    }
    const tot = centavos(total);
    const otros = pagos.filter((x) => x.pago !== 'contado').reduce((s, x) => s + centavos(x.monto), 0);
    const efectivo = pagos.filter((x) => x.pago === 'contado').reduce((s, x) => s + centavos(x.monto), 0);
    if (creditos.length) {
        const suma = otros + efectivo;
        return suma > 0 && suma < tot ? null : 'Lo pagado tiene que ser menos que el total: el resto queda a crédito.';
    }
    if (!efectivo) return otros === tot ? null : otros < tot ? 'Lo pagado no llega al total.' : 'Lo pagado pasa del total.';
    if (otros >= tot) return 'Con las otras formas ya se cubre el total: quita el efectivo o baja un monto.';
    return otros + efectivo < tot ? 'Lo pagado no llega al total.' : null;
}

/** Lo que va en «datos extra» de la caja: los datos del pago en un texto ordenado. */
export function datosExtrasDelPago(pago, detalle = {}) {
    const d = (k) => limpio(detalle[k]).replace(/\s+/g, ' ');
    switch (pago) {
        case 'tarjeta': return [`TARJETA POS ${d('terminal')} BOLETA ${d('boleta')}`,
            d('ultimos4') && `TARJ ${d('ultimos4')}`, d('autorizacion') && `AUT ${d('autorizacion').toUpperCase()}`].filter(Boolean).join(' ');
        case 'transferencia': return `TRANSFERENCIA ${d('banco')} REF ${d('referencia')}`;
        case 'cheque': return `CHEQUE ${d('banco')} NUM ${d('numero')}`;
        case 'bitcoin': return `BITCOIN REF ${d('referencia')}`;
        default: return '';
    }
}

/** El cuerpo de `process=insert`, en el orden y con los nombres de `senddata`. */
export function armarGuardado({ renglones, cabecera, caja, impuestos = {} }) {
    const t = totalesDeCobro(renglones, { ...impuestos, tipo: cabecera.tipo_documento });
    const aplica = renglones.some((r) => ['precio', 'precio1', 'precio2'].includes(r.precio_seleccionado)) ? 1 : 0;
    const json = renglones.map((x) => { const r = { ...x }; delete r.invalida; return JSON.stringify(r); }).join(',');
    return {
        process: 'insert', cuantos: String(renglones.length), fecha_movimiento: caja.fecha,
        id_cliente: String(cabecera.id_cliente), total: f2(t.total),
        id_vendedor: String(cabecera.id_empleado ?? ''), json_arr: `[${json}]`,
        retencion: f2(t.retencion), total_percepcion: '0.00', iva: f2(t.iva), items: String(t.items),
        subtotal: f2(t.gravado_iva), sumas: f2(t.gravado), venta_exenta: f2(t.exento), suma_gravada: f2(t.gravado),
        tipo_impresion: String(cabecera.tipo_documento), id_factura: String(cabecera.id_factura),
        id_apertura: String(caja.id_apertura), turno: String(caja.turno), caja: String(caja.caja),
        credito: String(cabecera.credito), codvende: String(cabecera.codvende ?? ''),
        datos_extras: String(cabecera.datos_extras ?? ''), medico: String(cabecera.id_medico && cabecera.id_medico !== '0' ? cabecera.id_medico : ''),
        totalDescuento: String(t.descuento), aplica_farmalasa: String(aplica),
    };
}

/**
 * El cuerpo de `process=imprimir_fact` (finalizar con el efectivo), como `imprimev`.
 *
 * `guardado` es la respuesta de `process=insert`. Lo que la pantalla pone en sus
 * campos al guardar (releído en `venta.js` el 2026-11-18):
 *   · consumidor final y crédito fiscal: nombre y dirección del cliente
 *     (`#nomcli`, `#dircli`); el número del documento (`#numdoc`) queda vacío;
 *   · ticket: el número (`#numdoc` = `ultimo`) y nada del cliente.
 * Y `numero_factura_consumidor` es `#numdoc` salvo en ticket, que va vacío.
 */
export function armarFinalizado({ cabecera, guardado, caja, efectivo }) {
    const tik = String(cabecera.tipo_documento) === 'TIK';
    const numdoc = tik ? String(guardado.ultimo ?? '') : '';
    return {
        process: 'imprimir_fact', numero_doc: numdoc,
        tipo_impresion: String(cabecera.tipo_documento), num_doc_fact: String(guardado.id_factura ?? cabecera.id_factura),
        numero_factura_consumidor: tik ? '' : numdoc, fecha_fact: String(caja.fecha_fact ?? ''),
        // El crédito fiscal lleva además el NIT y el NRC que devolvió la caja al guardar.
        ...(String(cabecera.tipo_documento) === 'CCF' ? { nit: String(guardado.nit ?? ''), nrc: String(guardado.nrc ?? '') } : {}),
        direccion: tik ? '' : String(guardado.direccion ?? ''), nombreape: tik ? '' : String(guardado.nombre ?? ''),
        id_cliente: String(cabecera.id_cliente), efectivo: String(efectivo),
    };
}

/** Los campos ocultos de `venta.php` que dicen qué caja está abierta. null si no hay turno. */
export function leerCajaAbierta(html) {
    const inputs = etiquetas(String(html ?? ''), 'input').map((t) => t.attrs);
    const v = (id) => inputs.find((a) => a.id === id)?.value ?? '';
    const caja = { fecha: v('fecha'), fecha_fact: v('fecha_fact'), id_apertura: v('id_apertura'), turno: v('turno'), caja: v('caja'),
        // Los impuestos de la pantalla (campos ocultos): IVA y desde cuánto se retiene.
        iva: v('porc_iva') || '0.13', monto_retencion: v('monto_retencion1') || '100' };
    return caja.id_apertura && caja.fecha ? caja : null;
}

/** El cliente que trae la preventa: la opción elegida de `select_cliente`. */
export function clienteDePreventa(selectCliente) {
    const opciones = etiquetas(String(selectCliente ?? ''), 'option').map((o) => o.attrs);
    const o = opciones.find((a) => 'selected' in a) ?? opciones[0];
    return o?.value ?? '';
}
