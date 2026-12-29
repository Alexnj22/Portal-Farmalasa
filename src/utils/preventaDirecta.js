// ═══════════════════════════════════════════════════════════════════════════
// La vista Preventa (2026-11-16): lo que la pantalla calcula sin preguntarle a
// nadie. El precio NO se calcula acá: lo decide la base (`preventa_cotizar`)
// según el cliente, y la base lo vuelve a calcular antes de mandar a caja.
// ═══════════════════════════════════════════════════════════════════════════

import { ETIQUETA_CAMPO, esContribuyente } from './clienteValidacion.js';
import { formatMoney } from './formatNumber.js';

/** El nombre de cada lista de precio (las claves son columnas de `product_precios`). */
export const NOMBRE_DE_LISTA = {
    vineta: 'Regular',
    descuento_1: 'Público',
    vip: 'Preferente',
    clinica: 'Mayoreo',
    mayoreo: 'Mayoreo Plus',
};

/** Las listas, de la más alta a la más baja (el orden en que se ofrecen). */
export const ORDEN_DE_LISTAS = ['vineta', 'descuento_1', 'vip', 'clinica', 'mayoreo'];

/** Cómo paga el cliente. El crédito exige un cliente con datos. */
export const PAGOS = [
    { value: 'contado', label: 'Efectivo' },
    { value: 'tarjeta', label: 'Tarjeta' },
    { value: 'transferencia', label: 'Transferencia' },
    { value: 'credito', label: 'Crédito' },
    { value: 'cheque', label: 'Cheque' },
];

/** Lo que le falta a un cliente para emitirle crédito fiscal, como rótulos. */
export const CAMPOS_CCF = ['nit', 'nrc', 'giro', 'direccion'];
export function faltanParaCcf(cliente) {
    if (!cliente) return ['Cliente'];
    const faltan = CAMPOS_CCF.filter((c) => !String(cliente[c] ?? '').trim()).map((c) => ETIQUETA_CAMPO[c] ?? c);
    if (!esContribuyente(cliente.categoria)) faltan.unshift('Categoría contribuyente');
    return faltan;
}

/**
 * Las listas con precio de una presentación, para elegir viendo el monto.
 * Con `tope` (la lista que le toca al cliente ahí), sólo esa y las más altas:
 * un precio más bajo no se ofrece (usuario, 2026-11-16) y la base tampoco lo
 * respeta.
 */
export function opcionesDePrecio(precios, tope = null) {
    const hasta = tope && ORDEN_DE_LISTAS.includes(tope) ? ORDEN_DE_LISTAS.indexOf(tope) : ORDEN_DE_LISTAS.length - 1;
    return ORDEN_DE_LISTAS
        .filter((k, i) => i <= hasta && Number(precios?.[k]) > 0)
        .map((k) => ({ lista: k, nombre: NOMBRE_DE_LISTA[k], precio: Number(precios[k]) }));
}

export const nombreDeLista = (k) => NOMBRE_DE_LISTA[k] ?? 'Regular';

/** Por qué le toca esa lista al cliente, en una frase corta. */
export function porQueEsaLista(lista, generico) {
    if (generico) return 'Cliente frecuente o sin datos: precio Público.';
    if (lista === 'mayoreo') return 'Mayoreo Plus: mayorista Plus o empleado.';
    if (lista === 'clinica') return 'Cliente mayorista: precio Mayoreo.';
    return 'Cliente con datos: precio Preferente.';
}

export const MAX_PRODUCTOS = 30;

/** Un producto nuevo en la venta: 1 de la presentación más chica, salvo que se diga otra. */
export function lineaNueva(producto, factor = 1) {
    return {
        producto_id: Number(producto.id), nombre: producto.nombre ?? '', factor: Number(factor) || 1, cantidad: 1, lista: null,
        foto_url: producto.foto_url ?? null,
    };
}

/** Lo que viaja a la base: producto, presentación (y su viñeta, si se eligió), cantidad y la lista autorizada. */
export const lineasParaCotizar = (lineas) => (lineas ?? []).map((l) => ({
    producto_id: l.producto_id, factor: l.factor, cantidad: Number(l.cantidad) || 0,
    ...(l.lista ? { lista: l.lista } : {}),
    ...(l.presentacion ? { presentacion: l.presentacion } : {}),
    ...(l.monto != null && l.monto !== '' && Number(l.monto) > 0 ? { monto: Math.round(Number(l.monto) * 100) / 100 } : {}),
}));

/**
 * Las opciones de presentación de una línea (2026-11-16). Dos con las mismas
 * unidades son dos viñetas del mismo empaque (CAJA $10.61 y CAJA $10.65): se
 * muestran las dos con su viñeta y el valor lleva el id para distinguirlas.
 * `leer(valor)` devuelve el cambio para la línea: `{ factor, presentacion }`.
 */
export function opcionesDePresentacion(fila, linea) {
    // Dos filas con las mismas unidades Y la misma viñeta son la misma opción:
    // se muestra una sola (2026-11-16, CARDIOZAR FORTE: CAJA $33.00 dos veces).
    const vistas = new Set();
    const lista = (fila?.presentaciones ?? []).filter((p) => {
        const k = `${p.factor}|${Number(p.vineta ?? 0).toFixed(2)}`;
        if (vistas.has(k)) return false;
        vistas.add(k);
        return true;
    });
    if (!lista.length) {
        const v = String(linea.factor);
        return { options: [{ value: v, label: fila ? 'Sin precio' : '…' }], value: v, leer: () => ({}) };
    }
    const cuantas = new Map();
    for (const p of lista) cuantas.set(p.factor, (cuantas.get(p.factor) ?? 0) + 1);
    const doble = (f) => (cuantas.get(f) ?? 0) > 1;
    const options = lista.map((p) => ({
        value: doble(p.factor) ? `${p.factor}:${p.id_presentacion}` : String(p.factor),
        // Corto, para que el precio se vea en el campo cerrado (antes «CAJA · viñeta 4.55» se cortaba).
        label: doble(p.factor) ? `${p.tipo} ${formatMoney(Number(p.vineta))}` : p.tipo,
    }));
    const f = Number(linea.factor) || 1;
    const value = doble(f) ? `${f}:${linea.presentacion ?? fila?.id_presentacion ?? lista.find((p) => p.factor === f)?.id_presentacion}` : String(f);
    const leer = (v) => {
        const [fa, id] = String(v ?? '').split(':');
        return { factor: Number(fa) || 1, presentacion: id ? Number(id) : null };
    };
    return { options, value, leer };
}

/** Agrega un producto; si ya está en esa presentación, le suma 1. */
export function agregarLinea(lineas, producto, factor = 1) {
    const i = lineas.findIndex((l) => l.producto_id === Number(producto.id) && l.factor === (Number(factor) || 1));
    if (i >= 0) return lineas.map((l, j) => (j === i ? { ...l, cantidad: Math.min(999, (Number(l.cantidad) || 0) + 1) } : l));
    if (lineas.length >= MAX_PRODUCTOS) return lineas;
    return [...lineas, lineaNueva(producto, factor)];
}

const centavos = (v) => Math.round(Number(v || 0) * 100) / 100;

/**
 * Agregar con su cantidad: lo de una compra pasada entra como se compró
 * (usuario, 2026-11-19: «agregué esas 50 y la preventa me puso 1»). Si el
 * producto ya está en esa presentación, suma. Tope 999 como a mano.
 */
export function agregarConCantidad(lineas, producto, factor = 1, cantidad = 1) {
    const f = Number(factor) || 1;
    const n = Math.max(1, Math.round(Number(cantidad) || 1));
    const i = lineas.findIndex((l) => l.producto_id === Number(producto.id) && l.factor === f);
    if (i >= 0) return lineas.map((l, j) => (j === i ? { ...l, cantidad: Math.min(999, (Number(l.cantidad) || 0) + n) } : l));
    if (lineas.length >= MAX_PRODUCTOS) return lineas;
    return [...lineas, { ...lineaNueva(producto, f), cantidad: Math.min(999, n) }];
}

/**
 * El desglose de un crédito fiscal (o de un cliente que retiene) ANTES de
 * enviar, como lo hace la caja con una preventa: cada producto sin IVA a 2
 * decimales, el descuento de puntos restado de esa suma, IVA 13 % sobre ella y
 * la retención del cliente desde $100. Es lo que se espera: la cifra final la
 * da la caja al cobrar. null = consumidor final sin retención (no hay nada que
 * desglosar).
 */
export function desgloseDeVenta({ lineas, documento, retencionPct, descuento = 0 }) {
    const ccf = documento === 'credito_fiscal';
    const pct = Number(retencionPct) || 0;
    if (!ccf && pct <= 0) return null;
    const conIva = (lineas ?? []).reduce((t, l) => t + Number(l.subtotal || 0), 0) - Number(descuento || 0);
    const sumas = ccf
        ? centavos((lineas ?? []).reduce((t, l) => t + centavos(Number(l.subtotal || 0) / 1.13), 0) - Number(descuento || 0))
        : centavos(conIva);
    const iva = ccf ? centavos(sumas * 0.13) : 0;
    const base = ccf ? sumas : sumas / 1.13;
    const retencion = pct > 0 && sumas >= 100 ? centavos(base * (pct / 100)) : 0;
    return { sumas, iva, retencion, total: centavos(sumas + iva - retencion), ccf };
}


/** Los totales de una cotización: lo que cobra, lo que costaría a precio Regular y lo que se ahorra. */
export function totalesDe(cotizacion) {
    const filas = cotizacion?.lineas ?? [];
    const total = centavos(filas.reduce((t, l) => t + Number(l.subtotal || 0), 0));
    const regular = centavos(filas.reduce((t, l) => t + Number(l.precio_regular || 0) * Number(l.cantidad || 0), 0));
    return {
        total, regular, ahorro: centavos(Math.max(0, regular - total)),
        productos: filas.length,
        unidades: filas.reduce((t, l) => t + Number(l.cantidad || 0) * Number(l.factor || 1), 0),
        conError: filas.filter((l) => l.error).length,
    };
}

/**
 * Lo que falta para poder mandar, UNO y en orden, con el campo donde se
 * arregla. null = se puede mandar. La base lo vuelve a revisar todo.
 */
export function faltaParaEnviar({ lineas, cotizacion, cotizando, documento, pago, puntos = 0, infoCliente = null }) {
    if (!(lineas ?? []).length) return { texto: 'Agrega al menos un producto.', campo: 'buscarProducto' };
    if (cotizando || !cotizacion) return { texto: 'Revisando precios y existencia…', campo: null };
    const mala = (cotizacion.lineas ?? []).find((l) => l.error);
    if (mala) return { texto: `${mala.nombre ?? 'Un producto'}: ${mala.error}`, campo: `linea-${mala.producto_id}-${mala.factor}` };
    const cobro = (cotizacion.lineas ?? []).find((l) => l.cobro_con_monto);
    if (cobro && documento !== 'credito_fiscal') return { texto: `${cobro.nombre ?? 'Este cobro'} va con crédito fiscal.`, campo: null };
    if (documento === 'credito_fiscal') {
        const f = faltanParaCcf(cotizacion.cliente);
        if (f.length) return { texto: `Para crédito fiscal le falta al cliente: ${f.join(', ')}.`, campo: 'cliente' };
    }
    if (pago === 'credito' && (cotizacion.generico || !cotizacion.cliente))
        return { texto: 'El crédito necesita un cliente con sus datos.', campo: 'cliente' };
    const p = faltaEnPuntos({ puntos, info: infoCliente, total: totalesDe(cotizacion).total });
    if (p) return { texto: p, campo: 'puntos' };
    return null;
}

/**
 * Cobrada desde el portal y todavía sin su factura (2026-12-17): sigue «viva»
 * hasta que el cierre la liga a la factura (`preventas_cerrar_facturadas`),
 * pero ya no está esperando en caja. `cobrada_at` lo da `preventas_de_sala`.
 */
export const cobradaSinFactura = (p) => p?.estado === 'viva' && Boolean(p?.cobrada_at);

/** ¿Sigue esperando en caja? Viva y sin cobrar. */
export const esperaEnCaja = (p) => p?.estado === 'viva' && !p?.cobrada_at;

/** La caja no contestó: pudo haber llegado. Lo escribe `preventa-caja`. */
export const sinConfirmar = (p) => p?.estado === 'fallida' && /^Sin confirmar/.test(p.error ?? '');

/** Por qué quedó así, para la pantalla: «Sin confirmar» ya lo dice la etiqueta. */
export const motivoDePreventa = (p) => (p?.error ?? '').replace(/^Sin confirmar: (.)/, (_, x) => x.toUpperCase());

/** El estado de una preventa en la lista, como se lee en la sucursal. */
export function estadoDePreventa(p) {
    if (cobradaSinFactura(p)) return { texto: 'Cobrada', tono: 'success' };
    switch (p?.estado) {
        case 'viva': return { texto: 'En caja', tono: 'info' };
        case 'facturada': return { texto: 'Facturada', tono: 'success' };
        case 'enviando': return { texto: 'Enviando…', tono: 'neutral' };
        case 'fallida': if (sinConfirmar(p)) return { texto: 'Sin confirmar', tono: 'warning' };
            return { texto: 'No llegó a caja', tono: 'danger' };
        case 'sin_enlace': return { texto: 'En caja sin número', tono: 'warning' };
        case 'descartada': return { texto: 'Anulada', tono: 'neutral' };
        default: return { texto: p?.estado ?? '—', tono: 'neutral' };
    }
}

/**
 * Lo que se cobró distinto de lo prometido (2026-11-16), una línea por
 * producto. Lo arma la base al cerrar la preventa con su factura
 * (`preventa_cobro_distinto`). Sin diferencias, lista vacía.
 */
export function diferenciasDelCobro(cd) {
    const $ = (v) => '$' + (Math.round(Number(v || 0) * 100) / 100).toFixed(2);
    const u = (v) => `${Number(v)} ${Number(v) === 1 ? 'unidad' : 'unidades'}`;
    return (cd?.productos ?? []).map((x) => {
        const nombre = String(x.nombre ?? 'Producto');
        switch (x.tipo) {
            case 'precio': return { nombre, texto: `se prometió a ${$(x.prometido)} y se cobró ${$(x.cobrado)}`, alerta: true };
            case 'cantidad': return { nombre, texto: `se prometieron ${u(x.unidades_prometidas)} y se cobraron ${u(x.unidades_cobradas)}`, alerta: true };
            case 'quitado': return { nombre, texto: 'no se cobró', alerta: true };
            default: return { nombre, texto: `se agregó en caja (${$(x.cobrado)})`, alerta: false };
        }
    });
}

/** ¿Se puede corregir o anular? Sólo mientras está en caja sin facturar (o si no llegó). */
export const sePuedeCorregir = (p) => esperaEnCaja(p);
export const sePuedeAnular = (p) => !cobradaSinFactura(p) && ['viva', 'fallida', 'sin_enlace'].includes(p?.estado);

/** De una preventa guardada a las líneas del editor, para corregirla o repetirla. */
export function lineasDeVenta(venta) {
    return (venta?.renglones ?? []).map((r) => ({
        producto_id: Number(r.producto_id), nombre: String(r.nombre ?? ''),
        factor: Number(r.factor) || 1, cantidad: Number(r.cantidad) || 1,
        // El precio autorizado y la viñeta elegida siguen al corregir o repetir.
        lista: r.lista_autorizada ?? null,
        ...(r.id_presentacion != null ? { presentacion: Number(r.id_presentacion) } : {}),
        lote: r.lote?.nombre ? { lote: r.lote.nombre, vence: r.lote.vence ?? null } : null,
        ...(r.cobro_con_monto && r.precio != null ? { monto: Number(r.precio).toFixed(2) } : {}),
    }));
}

/**
 * El monto de un cobro con monto (2026-11-16): neto + IVA. Acepta el correo
 * pegado tal cual («El Valor Neto es: $345.29 / El IVA es: $44.89 …») o un
 * número. Devuelve `{ monto, neto, iva }` con el monto en texto de 2
 * decimales, o null si no se entiende.
 */
export function montoDelCorreo(texto) {
    const t = String(texto ?? '');
    const leer = (re) => {
        const m = re.exec(t);
        return m ? Number(m[1].replace(/,/g, '')) : null;
    };
    const neto = leer(/valor\s+neto[^$\d]*\$?\s*([\d,]+(?:\.\d{1,2})?)/i);
    const iva = leer(/(?:^|[^n])\biva\s+es[^$\d]*\$?\s*([\d,]+(?:\.\d{1,2})?)/im);
    if (neto != null && iva != null) {
        return { monto: (Math.round((neto + iva) * 100) / 100).toFixed(2), neto, iva };
    }
    const solo = t.trim().replace(/[$\s,]/g, '');
    if (/^\d{1,5}(\.\d{1,2})?$/.test(solo)) return { monto: Number(solo).toFixed(2), neto: null, iva: null };
    return null;
}

/** Cómo se llama el programa del cliente en pantalla. */
export const NOMBRE_DE_PROGRAMA = {
    socio: 'Socio Puntos Salud',
    mayorista: 'Cliente mayorista',
    empresa: 'Empresa',
    fuera: 'Fuera del programa de puntos',
    mostrador: 'Cliente de mostrador',
};

/** El descuento en dólares de unos puntos ($0.01 por punto, como en caja). */
export const descuentoDePuntos = (puntos, valor = 0.01) => Math.round((Number(puntos) || 0) * valor * 100) / 100;

/**
 * Por qué no se pueden canjear esos puntos, o null. `info` es la ficha de
 * `preventa_cliente` (con `puntos` y `minimo_a_pagar`). La base lo vuelve a
 * revisar contando lo que apartaron otras preventas.
 */
export function faltaEnPuntos({ puntos, info, total }) {
    const n = Math.trunc(Number(puntos) || 0);
    if (n <= 0) return null;
    const p = info?.puntos;
    if (!p) return 'Elige un cliente para canjear puntos.';
    if (!p.puede_canjear) return 'Este cliente no puede canjear puntos.';
    if (n < p.minimo_canje) return `Se canjean como mínimo ${p.minimo_canje} puntos.`;
    if (n > p.tope) return `Se canjean como máximo ${p.tope} puntos por venta.`;
    if (n > p.disponibles) return `El cliente tiene ${p.disponibles} puntos disponibles.`;
    const minimo = Number(info?.minimo_a_pagar ?? 0.05);
    if (Number(total) - descuentoDePuntos(n, p.valor) < minimo)
        return `Con ese canje la venta queda bajo el mínimo a pagar (${formatMoney(minimo)}).`;
    return null;
}

/** Los puntos que se pueden usar como máximo en esta venta. */
export function maximoDePuntos(info, total) {
    const p = info?.puntos;
    if (!p?.puede_canjear) return 0;
    const minimo = Number(info?.minimo_a_pagar ?? 0.05);
    const porTotal = Math.floor(((Number(total) || 0) - minimo) / (p.valor || 0.01) + 1e-9);
    return Math.max(0, Math.min(p.disponibles, p.tope, porTotal));
}

/** «A, B y C»: con la «y», se lee como una frase. */
const enFrase = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} y ${xs.at(-1)}` : xs[0] ?? '');

/**
 * Reparte lo que falta (en unidades) entre las otras sucursales, empezando por
 * la que más tiene y sin pedirle a ninguna más de lo que tiene (2026-11-23).
 * `otras` viene de `preventa_cotizar`, ya ordenada de mayor a menor. Devuelve
 * `{ reparto: [{ sucursal, branch_id, erp_sucursal_id, unidades }], faltan,
 * enOtras }`: `faltan` es lo que ni sumando todas se cubre; `enOtras`, lo que
 * tienen todas juntas. Si no alcanza, el reparto lleva todo lo que hay.
 */
export function repartirLoQueFalta(otras, falta) {
    const lista = [...(otras ?? [])]
        .map((o) => ({ ...o, disponibles: Math.max(0, Math.floor(Number(o.disponibles) || 0)) }))
        .filter((o) => o.disponibles > 0)
        .sort((a, b) => b.disponibles - a.disponibles);
    const enOtras = lista.reduce((s, o) => s + o.disponibles, 0);
    let resta = Math.max(0, Math.floor(Number(falta) || 0));
    const reparto = [];
    for (const o of lista) {
        if (resta <= 0) break;
        const toma = Math.min(o.disponibles, resta);
        reparto.push({ sucursal: o.sucursal, branch_id: o.branch_id ?? null, erp_sucursal_id: o.erp_sucursal_id ?? null, unidades: toma });
        resta -= toma;
    }
    return { reparto, faltan: resta, enOtras };
}

/**
 * Todo lo que impide enviar, no sólo lo primero, y cada cosa con cómo
 * resolverla (2026-11-16, usuario: «los avisos deben dar sugerencias de cómo
 * solventar, no sólo el error»). Cada problema:
 *   { clave, titulo, ayuda, campo, linea?, acciones: [{ id, label, valor? }] }
 * Las acciones son IDS: la pantalla decide qué hace cada una y esconde las
 * que el usuario no puede usar (apartar, editar el cliente).
 */
export function problemasDeVenta({ lineas, cotizacion, documento, pago, puntos = 0, infoCliente = null, hayCliente = false, copago = null }) {
    const out = [];
    if (!(lineas ?? []).length) {
        out.push({ clave: 'vacia', titulo: 'Agrega al menos un producto.', ayuda: 'Búscalo por nombre o escanea el código (F3).',
            campo: 'buscarProducto', acciones: [{ id: 'buscar', label: 'Buscar producto' }] });
        return out;
    }
    if (!cotizacion) return out;
    for (const l of cotizacion.lineas ?? []) {
        if (!l.error) continue;
        const linea = `${l.producto_id}-${l.factor}`;
        const base = { clave: `linea-${linea}`, linea, campo: `linea-${linea}` };
        const nombre = l.nombre ?? 'Un producto';
        const pide = Number(l.cantidad ?? 0) * Number(l.factor ?? 1);
        if (/^Hay /.test(l.error)) {
            const factor = Number(l.factor || 1);
            const alcanza = Math.floor(Number(l.existencia ?? 0) / factor);
            const hay = Number(l.existencia ?? 0);
            // Lo que falta después de dejar lo que alcanza, en unidades, y quién
            // lo cubre (2026-11-23). Antes decía «pide el resto a…» sin mirar si
            // esas sucursales tenían lo que faltaba: BETASERC, 10 pedidos y 1
            // aquí, mandaba a dos sucursales con 1 cada una.
            const falta = pide - alcanza * factor;
            const { reparto, faltan, enOtras } = repartirLoQueFalta(l.otras, falta);
            const conOtras = reparto.length > 0;
            const cubre = conOtras && faltan === 0;
            const cuanto = factor === 1 ? `${falta}` : `${falta} u.`;
            const deQuien = enFrase(reparto.map((r) => `${r.sucursal} (${r.unidades} u.)`));
            let ayuda;
            if (cubre) {
                ayuda = alcanza > 0
                    ? `Deja ${alcanza} y pide ${cuanto} a ${deQuien}, o apártalo para el cliente.`
                    : `Pide ${cuanto} a ${deQuien}, o apártalo para el cliente.`;
            } else if (conOtras) {
                ayuda = `${hay > 0 ? `Sólo hay ${hay} aquí` : 'No hay aquí'} y ${enOtras} en otras sucursales; faltan ${faltan}. `
                    + 'Pide lo que hay o apártalo como encargo.';
            } else {
                ayuda = alcanza > 0 ? `Deja ${alcanza}, o apártalo para el cliente.`
                    : 'No hay en ninguna sucursal. Apártalo como encargo o quítalo.';
            }
            out.push({ ...base, tipo: 'existencia',
                titulo: hay > 0 ? `${nombre}: sólo hay ${hay} y pides ${pide}.` : `${nombre}: no hay en esta sucursal.`,
                ayuda,
                reparto,
                acciones: [
                    ...(alcanza > 0 ? [{ id: 'ajustar', label: `Dejar ${alcanza}`, valor: alcanza }] : []),
                    // El pedido abre ya repartido: una sucursal por renglón.
                    ...(conOtras ? [{ id: 'otras', label: reparto.length > 1 ? 'Pedir a otras sucursales' : 'Pedir a otra sucursal', valor: reparto }] : []),
                    { id: 'apartar', label: 'Apartar' },
                    { id: 'quitar', label: 'Quitar' },
                ] });
        } else if (l.cobro_con_monto && /monto/i.test(l.error)) {
            out.push({ ...base, tipo: 'precio', titulo: `${nombre}: escribe el monto.`,
                ayuda: 'Neto más IVA. Puedes pegar el correo en la casilla.', acciones: [{ id: 'quitar', label: 'Quitar' }] });
        } else if (/cantidad/i.test(l.error)) {
            out.push({ ...base, tipo: 'cantidad', titulo: `${nombre}: escribe una cantidad.`, ayuda: 'Va de 1 a 999.',
                acciones: [{ id: 'ajustar', label: 'Poner 1', valor: 1 }, { id: 'quitar', label: 'Quitar' }] });
        } else if (/precio/i.test(l.error) && !(l.presentaciones ?? []).length) {
            // Ninguna presentación tiene precio: un servicio o un producto que
            // no se vende en sala (p. ej. comisiones de corresponsal).
            out.push({ ...base, tipo: 'precio', titulo: `${nombre}: no tiene precio de venta.`,
                ayuda: 'No se vende por preventa. Quítalo de la venta.', acciones: [{ id: 'quitar', label: 'Quitar' }] });
        } else if (/precio/i.test(l.error)) {
            out.push({ ...base, tipo: 'precio', titulo: `${nombre}: esa presentación no tiene precio.`,
                ayuda: 'Elige otra presentación o quítalo.', acciones: [{ id: 'quitar', label: 'Quitar' }] });
        } else {
            out.push({ ...base, tipo: 'producto', titulo: `${nombre}: ${l.error}`, ayuda: 'No se puede vender. Quítalo de la venta.',
                acciones: [{ id: 'quitar', label: 'Quitar' }] });
        }
    }
    const cobro = (cotizacion?.lineas ?? []).find((l) => l.cobro_con_monto);
    if (cobro && documento !== 'credito_fiscal') {
        out.push({ clave: 'cobro-ccf', campo: 'documento', titulo: `${cobro.nombre ?? 'Este cobro'} va con crédito fiscal.`,
            ayuda: 'Elige Crédito fiscal y un cliente con NIT y NRC.', acciones: [{ id: 'ccf', label: 'Crédito fiscal' }] });
    }
    if (documento === 'credito_fiscal') {
        const f = faltanParaCcf(hayCliente ? cotizacion.cliente : null);
        if (f.length) out.push({ clave: 'ccf', campo: 'cliente',
            titulo: hayCliente ? `Para crédito fiscal faltan: ${f.join(', ')}.` : 'El crédito fiscal necesita un cliente.',
            ayuda: hayCliente ? 'Complétalos en los datos del cliente o emite Factura.' : 'Busca al cliente (F4) o emite Factura.',
            acciones: [hayCliente ? { id: 'editar', label: 'Completar datos' } : { id: 'cliente', label: 'Buscar cliente' },
                { id: 'factura', label: 'Cambiar a Factura' }] });
    }
    if (pago === 'credito' && (!hayCliente || cotizacion.generico)) {
        out.push({ clave: 'credito', campo: 'cliente', titulo: 'El pago al crédito necesita un cliente con datos.',
            ayuda: 'Busca al cliente (F4) o cambia el tipo de pago.',
            acciones: [{ id: 'cliente', label: 'Buscar cliente' }, { id: 'contado', label: 'Cambiar a Efectivo' }] });
    }
    // Copago de un convenio (Mapfre, 2026-12-11): la venta lleva al asegurado
    // (una ficha del listado) y su número de gestión.
    if (copago) {
        if (!copago.asegurado) out.push({ clave: 'asegurado', campo: 'asegurado',
            titulo: copago.pideGestion === false ? 'Elige a quién se le vende.' : 'Elige al asegurado.',
            ayuda: 'Búscalo en el listado de clientes. Si no está, regístralo primero.', acciones: [] });
        if (copago.pideGestion !== false && !limpiarGestion(copago.gestion)) out.push({ clave: 'gestion', campo: 'gestion', titulo: 'Escribe el número de gestión.',
            ayuda: 'Está en la orden de Mapfre, o léela con la cámara.', acciones: [] });
    }
    const p = faltaEnPuntos({ puntos, info: infoCliente, total: totalesDe(cotizacion).total });
    if (p) {
        const max = maximoDePuntos(infoCliente, totalesDe(cotizacion).total);
        const min = Number(infoCliente?.puntos?.minimo_canje ?? 0);
        out.push({ clave: 'puntos', campo: 'puntos', titulo: p,
            ayuda: max >= min && max > 0 ? `Puede usar hasta ${max} en esta venta.` : 'En esta venta no alcanza para canjear.',
            acciones: [...(max >= min && max > 0 ? [{ id: 'puntos', label: `Usar ${max}`, valor: max }] : []),
                { id: 'puntos', label: 'No canjear', valor: 0 }] });
    }
    return out;
}

/** Los datos que le faltan a la ficha y que caja o Hacienda terminan pidiendo. */
export function datosQueFaltan(info) {
    if (!info || info.generico || info.programa === 'mostrador') return [];
    const v = (k) => String(info[k] ?? '').trim();
    // Lo mismo que pide la ficha al crearlo (2026-11-16, usuario: «el editor
    // pide todo aunque sea consumidor»): a un consumidor, teléfono y DUI o NIT;
    // correo y dirección sólo al contribuyente.
    const fiscal = esContribuyente(info.categoria);
    return [
        !v('phone') && 'Teléfono',
        !v('dui') && !v('nit') && 'DUI o NIT',
        fiscal && !v('email') && 'Correo',
        fiscal && !v('direccion') && 'Dirección',
    ].filter(Boolean);
}

/** El comprobante de una venta pasada, como lo lee la sucursal. */
export function nombreDeComprobante(tipo) {
    return { COF: 'Factura', CCF: 'Crédito fiscal', TIK: 'Ticket', NC: 'Nota de crédito' }[tipo] ?? tipo ?? '';
}

/**
 * De qué lotes sale lo que se pide (2026-11-16, usuario: «¿cómo sé qué lote
 * sacar?»). `lotes` viene de `preventa_lotes` ya en el orden en que caja los
 * usa (GENERICO primero, después el que vence antes); se toma de cada uno lo
 * que tiene hasta completar `unidades`. Cada lote vuelve con `toma`.
 */
export function lotesQueSalen(lotes, unidades) {
    let falta = Math.max(0, Number(unidades) || 0);
    return (lotes ?? []).map((l) => {
        const toma = Math.min(falta, Number(l.unidades) || 0);
        falta -= toma;
        return { ...l, toma };
    });
}

/** `2026-08-01` → `08/2026`. */
export const mesDeVencimiento = (fecha) => (/^\d{4}-\d{2}/.test(fecha ?? '') ? `${fecha.slice(5, 7)}/${fecha.slice(0, 4)}` : '—');

/** Vence en menos de 90 días contados desde `hoy` (`YYYY-MM-DD`). */
export function vencePronto(fecha, hoy) {
    if (!fecha || !hoy) return false;
    return (+new Date(`${fecha}T00:00:00Z`) - +new Date(`${hoy}T00:00:00Z`)) / 86400000 < 90;
}

/**
 * Qué marcar en la ficha al tocar «Completar»: con crédito fiscal, lo que
 * pide el CCF (y la categoría); si no, los datos importantes que faltan.
 */
export function queCompletar(documento, cliente) {
    if (!cliente) return null;
    const fiscal = esContribuyente(cliente.categoria);
    if (documento === 'credito_fiscal') {
        // A un consumidor no se le marcan NIT, NRC y giro: primero cambia la
        // categoría, y ahí aparecen sus campos (como al crearlo).
        return { campos: fiscal ? CAMPOS_CCF : [], motivo: 'Para el crédito fiscal falta', rotulo: 'Lo pide el crédito fiscal', categoria: fiscal ? null : 'Contribuyente' };
    }
    const v = (k) => String(cliente[k] ?? '').trim();
    const campos = ['phone', ...(!v('dui') && !v('nit') ? ['dui'] : []), ...(fiscal ? ['email', 'direccion'] : [])];
    return { campos, motivo: 'Para esta venta falta', rotulo: 'Falta' };
}

/** El mismo lote: nombre y vencimiento. */
export const mismoLote = (a, b) => Boolean(a && b) && a.lote === b.lote && (a.vence ?? null) === (b.vence ?? null);

/**
 * Cómo sale de los lotes lo que se pide, igual que lo arma caja
 * (`repartirCajaEnUnidades` en _shared/preventaCaja.ts): primero
 * presentaciones ENTERAS de cada lote, en orden; lo que ningún lote completa
 * se arma en unidades de varios lotes, al precio de la presentación. Con
 * `elegido` (`{lote, vence}`) ese lote va primero.
 *
 * Devuelve `{ lotes: [{lote, vence, unidades, enteras, sueltas}], armada, faltan }`.
 */
export function planDeLotes(lotes, cantidad, factor, elegido = null) {
    const f = Math.max(1, Number(factor) || 1);
    let orden = [...(lotes ?? [])];
    const i = elegido ? orden.findIndex((l) => mismoLote(l, elegido)) : -1;
    if (i > 0) orden = [orden[i], ...orden.slice(0, i), ...orden.slice(i + 1)];
    let faltan = Math.max(0, Number(cantidad) || 0);
    const plan = orden.map((l) => {
        const enteras = Math.min(Math.floor((Number(l.unidades) || 0) / f), faltan);
        faltan -= enteras;
        return { ...l, enteras, sueltas: 0 };
    });
    let armada = false;
    if (faltan > 0 && f > 1) {
        let unidades = faltan * f;
        const total = plan.reduce((t, l) => t + (Number(l.unidades) || 0) - l.enteras * f, 0);
        if (total >= unidades) {
            for (const l of plan) {
                const toma = Math.min((Number(l.unidades) || 0) - l.enteras * f, unidades);
                l.sueltas = toma; unidades -= toma;
            }
            faltan = 0; armada = true;
        }
    }
    return { lotes: plan, armada, faltan };
}

/** Lo que viaja a caja: lo de cotizar más el lote elegido, si hay. */
export const lineasParaEnviar = (lineas) => (lineas ?? []).map((l) => ({
    ...lineasParaCotizar([l])[0],
    ...(l.lote ? { lote: { nombre: l.lote.lote, vence: l.lote.vence ?? null } } : {}),
}));

/**
 * El copago de un convenio (Mapfre, 2026-12-11): el % que paga el asegurado
 * sobre el total al precio del convenio. Lo mismo que calcula la base
 * (`preventa_directa_preparar`), en centavos para no arrastrar decimales.
 * `0` si el cliente no tiene copago.
 */
export function copagoDe(pct, total) {
    const p = Number(pct);
    if (!(p > 0)) return 0;
    return Math.round(Math.round(Number(total || 0) * 100) * p / 100) / 100;
}

/**
 * Lo que cubre un convenio con tope por factura (Diócesis, 2026-12-11): hasta
 * `tope`, nunca más que el total. Lo mismo que `preventa_directa_preparar`.
 */
export function cubreDe(tope, total) {
    const t = Math.round(Number(tope || 0) * 100);
    if (!(t > 0)) return 0;
    return Math.min(t, Math.round(Number(total || 0) * 100)) / 100;
}

/** La nota de la venta a un convenio con beneficiario: «Diócesis · <nombre>». */
export function notaDeBeneficiario({ convenio, asegurado, nota = '' }) {
    return [convenio, asegurado?.name, nota].filter(Boolean).join(' · ').slice(0, 60);
}

/** El número de gestión sin espacios y en mayúsculas, como lo deja el lector. */
export function limpiarGestion(g) {
    return String(g ?? '').replace(/\s+/g, '').toUpperCase().slice(0, 30);
}

/** La nota de la venta a un convenio: la caja encuentra la gestión por ella. */
export function notaDeCopago({ gestion, asegurado, nota = '' }) {
    return [`Mapfre ${limpiarGestion(gestion)}`, asegurado?.name, nota].filter(Boolean).join(' · ').slice(0, 60);
}
