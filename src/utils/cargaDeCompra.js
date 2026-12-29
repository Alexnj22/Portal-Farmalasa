// Las reglas puras de «Cargar compra» (2026-11-19): cómo se arma lo que la
// persona ajusta en cada renglón, qué viaja al revisar y al cargar, y los
// avisos que salen de la revisión. Vivían dentro de la vista del portal
// (`PropuestaDeCompra.jsx`, `CargarCompraView.jsx`); acá las leen la vista y la
// app del personal, así las dos mandan EXACTAMENTE lo mismo.
//
// Nada de esto lee ni escribe: son cuentas sobre la propuesta (`fetchPropuesta`)
// y la revisión (`simularCarga`).
import { formatMoney } from './formatNumber';
import { calcMargin, marginLabel } from './preciosDeProducto';
import { costoConIva, MARGEN_BAJO } from './costoConIva';

// Lo que la persona ajustó en un renglón: unidades por cada una del proveedor,
// lote y vencimiento. Arranca con lo que trae la propuesta.
export const ajusteInicial = (r) => ({
    factor: String(r.factor_proveedor ?? 1),
    // Lo que propuso la factura cuando se escribió el borrador (ver `conBorrador`).
    propuesto: String(r.factor_proveedor ?? 1),
    lote: r.lote ?? '',
    vence: r.vence ? r.vence.slice(0, 7) : '',
    // La factura ya dice los lotes y cuántas trae cada uno (VIJOSA, COFARSAL):
    // el primero va en Lote/Vence y los demás salen escritos.
    ...(otrosLotesDeLaFactura(r, r.factor_proveedor ?? 1) ? { otrosLotes: otrosLotesDeLaFactura(r, r.factor_proveedor ?? 1) } : {}),
    venta: '',   // viñeta nueva leída en la caja; vacío = la que ya tiene Bodega
    llegaron: '', // «Llegaron menos»: vacío = llegó todo
    // Flete / servicio: entra en la misma compra como servicio, sin producto
    // ni inventario. Viene marcado si la descripción lo dice o ya se apartó.
    servicio: r.servicio_sugerido === true,
    // Lo que se propuso al escribir el borrador (ver `conBorrador`).
    servicioPropuesto: r.servicio_sugerido === true,
});

/**
 * ¿Va como flete / servicio algo que no lo parece? Un servicio no entra al
 * inventario: 137 micropore de Montreal se cobraron y no sumaron existencia
 * (2026-12-07). No frena: avisa en el renglón y al cargar. Mismas palabras que
 * `esFleteOServicio` de `_shared/compraSobre.ts`.
 */
const PARECE_SERVICIO = /(^|[^a-záéíóúñ])(fletes?|transporte|acarreo|encomienda|env[ií]o|servicios?|express|aeroflash)(?![a-záéíóúñ])/i;
export const servicioDudoso = (r, aj) => aj?.servicio === true && !aj?.erroneo
    && !PARECE_SERVICIO.test(String(r?.descripcion ?? ''));

// El borrador vuelve, pero NO le gana a la propuesta en lo que la persona no
// tocó (2026-11-05). BRANDSTAR se abrió cuando el lector todavía no entendía
// «FECHA VENC.» y el precio no corregía la caja: el borrador guardó vence
// vacío y factor 1, y después del arreglo la pantalla los seguía restaurando.
// Vacío en el borrador = no se escribió nada → manda lo leído ahora. El factor
// sólo lo cambia «Cantidad a cargar» (que deja `cargar`): sin `cargar`, nadie
// lo tocó.
export const conBorrador = (inicial, guardado) => {
    if (!guardado) return inicial;
    const r = { ...inicial, ...guardado };
    if (!guardado.lote) r.lote = inicial.lote;
    if (!guardado.vence) r.vence = inicial.vence;
    // Lo tecleado en «Cantidad a cargar» vale contra la MISMA propuesta. Si la
    // propuesta cambió desde entonces —el lector aprendió algo—, manda la
    // nueva (2026-12-02): «40 DOCENAS» de Erica del Carmen se había probado
    // con 1, y tras el arreglo la pantalla seguía restaurando ese 1. Un
    // borrador de antes de este campo no sabe qué se le propuso: manda la
    // propuesta.
    if (guardado.cargar == null || guardado.propuesto !== inicial.propuesto) {
        r.factor = inicial.factor;
        r.propuesto = inicial.propuesto;
        delete r.cargar;
    }
    // La marca que puso el portal (no la persona) sigue a la propuesta nueva.
    if (guardado.servicio == null || guardado.servicioPropuesto !== inicial.servicioPropuesto) {
        r.servicio = inicial.servicio;
        r.servicioPropuesto = inicial.servicioPropuesto;
    }
    return r;
};

// La bonificación del pedido (Steiner, 2026-12-03). El pedido impreso dice 1,200
// y 108 de promocional, pero la factura puede traer menos o nada. La propuesta
// trae `bonificacion_sugerida` cuando falta, y quien recibe responde:
// `completa`, `pendiente` (cuántas recibió), `ninguna` (toda por llegar) o `no`
// (este pedido no la da: no entra nada).
export const BONIF_VACIA = { estado: '', total: null, recibidas: '', vence: '', otros: [] };
export const BONIF_OPCIONES = [
    { value: 'completa', label: 'Llegó completa' },
    { value: 'pendiente', label: 'Llegó una parte' },
    { value: 'ninguna', label: 'No llegó' },
    { value: 'no', label: 'Este pedido no la da' },
];
export const totalDeBonificacion = (s, b) => b?.total ?? String((s?.trae ?? 0) + (s?.falta ?? 0));
const entero = (v) => (/^\d+$/.test(String(v ?? '')) ? Number(v) : null);
/** De lo que la factura no trae, cuántas se recibieron: las que llevan vencimiento. */
export function unidadesRecibidas(s, b) {
    if (b?.estado !== 'completa' && b?.estado !== 'pendiente') return 0;
    const n = entero(b.estado === 'completa' ? totalDeBonificacion(s, b) : b.recibidas);
    return Math.max((n ?? 0) - (Number(s?.trae) || 0), 0);
}

/**
 * Lo recibido, en uno o varios vencimientos. El primero (`vence`) se queda con el
 * resto de las unidades, así siempre cuadra con lo que llegó.
 * @param {number} unidades
 * @param {{ vence?: string, otros?: any[] }} [b]
 */
export function vencesDeLoRecibido(unidades, { vence, otros = [] } = {}) {
    const mal = (falta) => ({ falta, filas: [], resto: null });
    if (!(unidades > 0)) return { falta: null, filas: [], resto: 0 };
    const us = otros.map(o => entero(o.unidades));
    if (us.some(x => !x)) return mal('Escribe las unidades de cada vencimiento.');
    const resto = unidades - us.reduce((a, x) => a + x, 0);
    if (resto <= 0) return mal(`Los otros vencimientos suman ${unidades - resto} y llegaron ${unidades}.`);
    const filas = [{ unidades: resto, vence }, ...otros.map((o, k) => ({ unidades: us[k], vence: o.vence }))];
    if (filas.some(x => !/^\d{4}-\d{2}$/.test(x.vence ?? ''))) return { falta: 'Escribe cuándo vence lo que llegó.', filas: [], resto };
    return { falta: null, filas, resto };
}

/** `falta`: qué responder antes de cargar. `carga`: lo que viaja (null = nada que agregar). */
export function bonificacionDeCarga(s, b) {
    const nada = { falta: null, carga: null };
    if (!s?.product_id || b?.estado === 'no') return nada;
    if (!b?.estado) return { falta: 'Di si la bonificación llegó completa.', carga: null };
    const trae = Number(s.trae) || 0, total = entero(totalDeBonificacion(s, b));
    if (!total || total < trae) return { falta: 'Revisa las unidades del pedido.', carga: null };
    let llegaron = b.estado === 'ninguna' ? 0 : null;
    if (b.estado === 'pendiente') {
        const r = entero(b.recibidas);
        if (r == null || r >= total) return { falta: `Escribe cuántas recibiste, menos de ${total}.`, carga: null };
        // Las de la factura son su propio renglón: ahí se dice si faltó alguna.
        if (r < trae) return { falta: `La factura ya trae ${trae}. Si recibiste menos, escribe ${trae} aquí y marca el resto en «Llegaron menos» de ese producto.`, carga: null };
        llegaron = r - trae;
    }
    if (total === trae) return nada;
    // Lo que no ha llegado toma un vencimiento automático; el bueno se pone al recibirlo.
    const v = vencesDeLoRecibido(llegaron ?? total - trae, b);
    if (v.falta) return { falta: v.falta, carga: null };
    return { falta: null, carga: {
        product_id: Number(s.product_id), unidades: total - trae, llegaron,
        codigo_proveedor: s.codigo_proveedor ?? null, descripcion: s.descripcion ?? s.producto ?? '', recibidos: v.filas,
    } };
}
export const textoDeBonificacion = (s) =>
    `Por cada ${s.por} unidades dan ${s.regalo} de ${s.producto}. La factura ${s.trae > 0 ? `trae ${s.trae}` : 'no las trae'}. ¿Llegó completa la bonificación?`;

// ¿Este renglón lleva lote? Sólo un producto regulado (Electrolit no).
export const llevaLote = (r, elegido = null) =>
    (elegido && elegido.product_id !== r?.producto_id ? elegido.regulado : r?.regulado) !== false;

// La viñeta que tiene hoy Bodega para la presentación con que entraría: la de
// la revisión si ya se revisó, si no la de la propuesta (misma regla que el
// servidor: la presentación del tamaño del factor, si no la de 1).
export const vinetaActual = (r, aj, sim, lista) => {
    if (sim?.venta_anterior > 0) return Number(sim.venta_anterior);
    const f = Number(aj?.factor) || 1;
    const l = lista ?? r.vinetas ?? [];
    const v = (l.find(x => x.factor === f) ?? l.find(x => x.factor === 1))?.vineta;
    return Number(v) > 0 ? Number(v) : null;
};

// Las presentaciones del catálogo, sin la copia de factor 0, de menor a mayor.
export const presDelCatalogo = (lista) => [...new Map((lista ?? []).filter(x => Number(x.factor) > 0).map(x => [Number(x.factor), x])).values()]
    .sort((a, b) => a.factor - b.factor);
export const nombrePres = (x) => `${x.nombre ?? (x.factor > 1 ? 'CAJA' : 'UNIDAD')} (${x.factor})`;

// El nombre del producto con el tamaño nuevo, si lo nombra una sola vez
// («RINOKEM PLUS X 100 CAPSULAS» → «… X 120 CAPSULAS»). Una medida no cuenta.
const MEDIDA = String.raw`(?!\s*(?:[.,]\d|%|(?:ML|CC|L|LT|LTS|G|GR|GRS|MG|MCG|KG|OZ|UI)\b))`;
export const nombreConTamano = (nombre, tam) => {
    const re = new RegExp(String.raw`\bX\s*(\d{1,3})\b` + MEDIDA, 'gi');
    const m = [...String(nombre ?? '').matchAll(re)];
    if (m.length !== 1 || Number(m[0][1]) === tam) return null;
    return String(nombre).replace(m[0][0], `X ${tam}`).replace(/\s+/g, ' ').trim();
};

// ¿Este tamaño se puede aprender sin preguntar? Si Bodega vende esa
// presentación, o si es lo que dice la factura. Si no —140 en RINOKEM, 2 en
// MEBEZOL (2026-11-06)—, una confirmación de pasada no lo vuelve regla.
export const tamanoAprendible = (factor, lista, r) => {
    const f = Number(factor);
    if (!(f > 1)) return true;
    return presDelCatalogo(lista).some(x => x.factor === f) || f === Number(r?.tamano_factura);
};

// Al múltiplo de 5 centavos de arriba: así se ponen las viñetas.
export const subirA5 = (n) => Math.ceil(Math.round(n * 100) / 5) * 5 / 100;

// Las unidades que entran con un factor dado, y la línea de ayuda debajo del
// campo: de dónde salió y cómo se reparte en lo que factura el proveedor.
export const cargarDe = (r, factor) => {
    const n = Number(r.cantidad) * Number(factor || 1);
    return Number.isFinite(n) ? String(Math.round(n * 1000) / 1000) : '';
};
/**
 * El proveedor factura suelto lo que Bodega vende en paquete (Helios, 100
 * tabletas = 10 blísteres): factor 1/k. Gemelo de `fraccionDePaquete` en
 * `supabase/functions/_shared/compraSobre.ts` —la misma regla, porque el
 * servidor rechaza lo que ésta no deje pasar—. Pide el costo de antes de la
 * unidad de Bodega (`costo_unidad_antes`) y el del proveedor (`costo_neto`):
 * sin ellos no se distingue de un faltante y no pasa.
 */
export function fraccionDePaquete(factor, cantidad, costoProveedor, costoAntesUno) {
    const f = Number(factor), cant = Number(cantidad), costo = Number(costoProveedor), antes = Number(costoAntesUno);
    if (!(f > 0 && f < 1 && cant > 0 && costo > 0 && antes > 0)) return null;
    const k = Math.round(1 / f);
    if (k < 2 || Math.abs(1 / f - k) > 1e-6) return null;
    if (Math.abs(cant / k - Math.round(cant / k)) > 1e-6) return null;
    const razon = (costo * k) / antes;
    return razon >= 0.65 && razon <= 1.35 ? k : null;
}
export const fraccionDelRenglon = (r, factor) => fraccionDePaquete(factor, r?.cantidad, r?.costo_neto, r?.costo_unidad_antes);

export const cargarAyuda = (r, aj) => {
    const cant = Number(r.cantidad), f = Number(aj.factor);
    if (!(f > 0)) return 'Escribe cuántas unidades entran en total.';
    const k = fraccionDelRenglon(r, f);
    if (k) return `Cada ${k} de la factura hacen 1 de Bodega.`;
    if (!Number.isInteger(Math.round(f * 1000) / 1000)) {
        const abajo = Math.floor(f) * cant, arriba = Math.ceil(f) * cant;
        return `${aj.cargar ?? cargarDe(r, f)} no se reparte entre las ${cant} de la factura (saldrían ${Math.round(f * 100) / 100} por cada una). `
            + `Tiene que ser múltiplo de ${cant}: ${abajo > 0 ? `${abajo} o ` : ''}${arriba}.`;
    }
    // Lo normal no se dice: con el rótulo denso la ayuda va al lado del título
    // y se cortaba («60 DE LA I»). Cómo entra lo dice la fila de abajo.
    return null;
};

/**
 * La persona escribe las UNIDADES que entran; lo que viaja es el factor
 * (unidades por cada una que factura el proveedor). Devuelve el ajuste nuevo.
 */
export const conCarga = (aj, r, valor) => {
    const limpio = String(valor).replace(/[^\d]/g, '');
    const n = Number(limpio), cant = Number(r.cantidad);
    if (!(n > 0 && cant > 0)) return { ...aj, cargar: limpio };
    const factor = n / cant;
    // Los lotes que dictó la factura vienen en unidades de la factura: con otro
    // factor cambian sus unidades. Los que la persona escribió no se tocan.
    const otrosLotes = Array.isArray(aj.otrosLotes)
        ? aj.otrosLotes.map(l => (l.de_factura != null ? { ...l, unidades: String(Math.round(l.de_factura * factor)) } : l))
        : aj.otrosLotes;
    return { ...aj, cargar: limpio, factor: String(factor), ...(otrosLotes ? { otrosLotes } : {}) };
};

// Producto nuevo desde un renglón: el nombre y el código de barras que trae la
// descripción de la factura.
// El nombre de un producto nuevo: sin el lote ni el vencimiento que algunos
// proveedores pegan al final, aunque venga pegado («CAPSULASLOTE: …»). Si la
// descripción trae «|», primero se descartan las partes que son sólo marcas
// («(R)», «(R) (A)», menos de 4 letras): lo común es «PRODUCTO | (R)». Si
// quedan dos o más es «LABORATORIO|PRODUCTO» y el nombre es lo de después
// (tomar lo de antes dejó productos llamados «BAYER», usuario 2026-12-19); si
// queda una, ésa.
const letrasDe = (t) => (String(t ?? '').normalize('NFD').match(/[A-Za-z]/g) ?? []).length;
const esSoloMarca = (t) => /^(\([A-Za-z]\)\s*)+$/.test(t) || letrasDe(t) < 4;
export const nombreDelRenglon = (t) => {
    const partes = String(t ?? '').split(/\\r|\\n|[\r\n]/)[0].split(/\s*lote\s*:/i)[0]
        .split('|').map((x) => x.trim()).filter(Boolean);
    const utiles = partes.filter((x) => !esSoloMarca(x));
    const nombre = utiles.length > 1 ? utiles.slice(1).join(' ') : (utiles[0] ?? partes[0] ?? '');
    return nombre.replace(/\s+/g, ' ').trim().toUpperCase();
};
const normalNombre = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ').trim();
/**
 * El nombre no puede ser el del laboratorio ni el del proveedor.
 * @param {string} nombre
 * @param {{ laboratorio?: string, proveedor?: string }} [op]
 */
export function problemaDelNombre(nombre, { laboratorio, proveedor } = {}) {
    const n = normalNombre(nombre);
    if (!n) return 'Escribe el nombre del producto.';
    if (letrasDe(n) < 4) return 'Escribe el nombre completo del producto.';
    if (laboratorio && n === normalNombre(laboratorio)) return 'Ése es el laboratorio. Escribe el nombre del producto.';
    if (proveedor && n === normalNombre(proveedor)) return 'Ése es el proveedor. Escribe el nombre del producto.';
    return null;
}
// Lo que no cambia el producto: el empaque y las palabras de enlace.
const EMPAQUE = new Set(['BOTE', 'FRASCO', 'CAJA', 'BLISTER', 'SOBRE', 'TUBO', 'X', 'DE', 'CON', 'EN', 'Y', 'POR']);
/**
 * ¿El parecido es el MISMO producto? Las mismas palabras EN EL MISMO ORDEN, sin
 * contar el empaque: «Cardioaspirina x 30 Tabletas» = «Cardioaspirina Bote x 30
 * Tabletas», pero «500 MG X 100» ≠ «100 MG X 500». Avisa antes de un duplicado.
 */
export function pareceElMismoProducto(a, b) {
    const tokens = (t) => normalNombre(t).split(' ').filter((w) => w && !EMPAQUE.has(w));
    const ta = tokens(a); const tb = tokens(b);
    return ta.length > 0 && ta.length === tb.length && ta.every((w, i) => w === tb[i]);
}
/**
 * Lo que el proveedor pega en la descripción después del nombre: «Lote: 05628
 * Cant.: 70. Fecha Exp.: 01/05/2031», con o sin salto antes (a veces llega
 * pegado: «CAPSULASLOTE: …»). Cada campo es `null` si no viene.
 */
export function detalleDelRenglon(t) {
    const s = String(t ?? '');
    const lote = /lote\s*:\s*([^\s,;]+)/i.exec(s)?.[1]?.replace(/[.]$/, '') ?? null;
    const cantidad = /cant(?:idad)?\.?\s*:\s*([\d.,]+)/i.exec(s)?.[1]?.replace(/[.,]$/, '') ?? null;
    const vence = /(?:fecha\s*)?(?:exp|venc\w*)\.?\s*:\s*([\d/.-]+)/i.exec(s)?.[1]?.replace(/[.]$/, '') ?? null;
    return { lote, cantidad, vence };
}
// Los precios del alta, contra el Regular (usuario, 2026-12-19: «no me permite
// editar los % de descuento»). Cada nivel se edita por precio o por %, y el otro
// se deriva: `{ valor, por: 'precio' | 'pct' }`.
export const pctContraRegular = (precio, regular) => (Number(regular) > 0 && Number(precio) > 0
    ? Math.round((1 - Number(precio) / Number(regular)) * 1000) / 10 : null);
// Al múltiplo de 5 centavos de arriba, como el sistema y la pantalla de precios
// (usuario, 2026-12-22: «estamos con múltiplos de 5»; antes daba $27.98).
// Sin pasar del Regular: con $31.08 y 0 % daba $31.10 y no dejaba crear. Un %
// negativo sí queda por encima, para que `problemaDelNivel` lo diga.
export const precioConPct = (regular, pct) => {
    if (!(Number(regular) > 0) || pct === '' || pct == null || !Number.isFinite(Number(pct))) return null;
    const precio = subirA5(Number(regular) * (1 - Number(pct) / 100));
    return Number(pct) >= 0 ? Math.min(Number(regular), precio) : precio;
};
/** El precio y el % de un nivel, con lo que se tecleó y el Regular de ahora. */
export function nivelDelAlta(nivel, regular) {
    if (!nivel) return { precio: null, pct: null };
    if (nivel.por === 'pct') return { precio: precioConPct(regular, nivel.valor), pct: nivel.valor === '' ? null : Number(nivel.valor) };
    const precio = nivel.valor === '' ? null : Number(nivel.valor);
    return { precio, pct: pctContraRegular(precio, regular) };
}
/** Qué tiene mal un nivel. Vacío o en 0 vale: esa lista no se usa. */
export function problemaDelNivel(nivel, regular) {
    const { precio, pct } = nivelDelAlta(nivel, regular);
    if (precio == null || precio === 0) return null;
    if (precio < 0 || pct >= 100) return 'No puede quedar en negativo.';
    if (Number(regular) > 0 && precio > Number(regular) + 0.004) return 'Más caro que el Regular.';
    return null;
}
/**
 * Los 7 precios y los 7 % que se mandan al crear. Regular primero; los niveles
 * editados salen de lo tecleado, y los que no se editan (Premium y el séptimo,
 * que casi siempre es $0.01 en el catálogo) siguen al Regular en la proporción
 * que traía la propuesta.
 */
export function preciosDelAlta({ regular, niveles, propuesta, descuentosModelo }) {
    if (!Array.isArray(propuesta) || !(Number(regular) > 0)) return { precios: null, descuentos: null };
    const precios = propuesta.map((p, k) => {
        if (k === 0) return Number(regular);
        // Sin tocar, sigue al Regular en la misma proporción que en la propuesta:
        // copiarlo tal cual dejaba el Premium viejo al cambiar el Regular (se
        // creaba barato, o mayor que el Regular). El $0.01 se queda.
        if (!niveles?.[k]) {
            const v = Number(p) || 0;
            return v > 0.05 && Number(propuesta[0]) > 0 ? Math.min(Number(regular), subirA5(v / Number(propuesta[0]) * Number(regular))) : v;
        }
        const v = nivelDelAlta(niveles[k], regular).precio;
        return v > 0 ? v : 0;
    });
    const descuentos = precios.map((p, k) => {
        if (k === 0 || !niveles?.[k]) return Number(descuentosModelo?.[k]) || 0;
        const d = pctContraRegular(p, regular);
        return d > 0 && d < 100 ? d : 0;
    });
    return { precios, descuentos };
}
// La unidad lleva hasta 4 códigos: el sistema de origen pone cada uno en un
// tipo «UNIDAD» distinto y no hay más (Funciones, 2026-12-19).
export const MAX_CODIGOS = 4;
/** Un código de barras que se puede agregar: de 8 a 14 dígitos y que no esté ya. */
export function problemaDelCodigo(codigo, lista = []) {
    const c = String(codigo ?? '').trim();
    if (!/^\d{8,14}$/.test(c)) return 'Son de 8 a 14 dígitos.';
    if (lista.includes(c)) return 'Ya está en la lista.';
    if (lista.length >= MAX_CODIGOS) return `Son ${MAX_CODIGOS} como máximo.`;
    return null;
}

// ── Otras presentaciones del alta (usuario, 2026-12-19: «si se venderá en otra
// presentación, blíster, unidad, y de cuánto viene el factor») ──
export const MAX_PRESENTACIONES = 6;
const r2c = (n) => Math.round(n * 100) / 100;
/**
 * Los 7 precios de una presentación de `unidades` unidades. Sin nada tecleado,
 * `null`: la función los calcula (precio de la unidad × factor). Con el Regular
 * o un nivel tecleado, los demás niveles toman el mismo % de la unidad; Premium
 * y el séptimo se multiplican, salvo los de $0.01 o $0, que se quedan.
 */
export function preciosDePresentacion(p, preciosUnidad) {
    if (!p || !Array.isArray(preciosUnidad) || !(preciosUnidad[0] > 0)) return null;
    const editado = (p.regular ?? '') !== '' || (p.niveles && Object.keys(p.niveles).length > 0);
    if (!editado) return null;
    const n = Number(p.unidades) || 0;
    const reg = (p.regular ?? '') !== '' ? Number(p.regular) : r2c(preciosUnidad[0] * n);
    return preciosUnidad.map((u, k) => {
        if (k === 0) return reg;
        if (k <= 4) {
            if (p.niveles?.[k]) { const v = nivelDelAlta(p.niveles[k], reg).precio; return v > 0 ? v : 0; }
            return u > 0 ? precioConPct(reg, pctContraRegular(u, preciosUnidad[0])) : 0;
        }
        // Premium y el séptimo siguen al Regular de ESTA presentación en la
        // proporción de la unidad (multiplicar quedaba por encima de un Regular
        // tecleado más bajo, y la función frena). El simbólico se queda.
        return u <= 0.05 ? u : precioConPct(reg, pctContraRegular(u, preciosUnidad[0]));
    });
}
/** Lo que se ve de una presentación (aunque no se haya tecleado nada). */
export const preciosVistosDePresentacion = (p, preciosUnidad) => preciosDePresentacion(p, preciosUnidad)
    ?? (Array.isArray(preciosUnidad) && Number(p?.unidades) > 0
        ? preciosUnidad.map((u) => (u <= 0.05 ? u : r2c(u * Number(p.unidades)))) : null);
/** Qué tiene mal una presentación, mirando a las otras y a los códigos de la unidad. */
export function problemaDePresentacion(p, todas = [], codigosUnidad = []) {
    if (!p?.idPp) return 'Elige el tipo.';
    const n = Number(p.unidades);
    if (!Number.isInteger(n) || n < 2) return 'El factor es un número entero de 2 en adelante.';
    const otras = todas.filter((x) => x !== p);
    if (otras.some((x) => String(x.idPp) === String(p.idPp))) return 'Ese tipo ya está.';
    if (otras.some((x) => Number(x.unidades) === n)) return 'Ese factor ya está.';
    const c = String(p.barcode ?? '').trim();
    if (c) {
        if (!/^\d{8,14}$/.test(c)) return 'El código son de 8 a 14 dígitos.';
        if (codigosUnidad.includes(c) || otras.some((x) => String(x.barcode ?? '').trim() === c)) return 'Ese código ya está.';
    }
    return null;
}
/** Lo que se manda a la función: `[{ idPp, unidades, barcode?, precios? }]`. */
export const presentacionesParaEnviar = (lista, preciosUnidad) => (lista ?? []).map((p) => {
    const precios = preciosDePresentacion(p, preciosUnidad);
    const c = String(p.barcode ?? '').trim();
    return { idPp: Number(p.idPp), unidades: Number(p.unidades), ...(c ? { barcode: c } : {}), ...(precios ? { precios } : {}) };
});

// Lo que dice la factura de un renglón, para leerlo: algunos proveedores meten
// el lote y el vencimiento en la descripción, separados por un «\r» que llega
// ESCRITO (barra y r) o como salto real. El lote y el vence ya tienen su campo:
// aquí se corta antes, y el «LAB|NOMBRE» se lee con un punto medio.
export const textoDelRenglon = (t) => String(t ?? '')
    .split(/\\r|\\n|[\r\n]/)[0]
    .split(/\s*lote\s*:/i)[0]
    .split('|').map(x => x.trim()).filter(Boolean).join(' · ')
    .replace(/\s+/g, ' ').trim();
export const barrasDelRenglon = (t) => /\b(\d{12,14})\b/.exec(String(t ?? ''))?.[1] ?? '';

/** Qué renglones trae el documento, para no aplicar un borrador a otros. */
export const huellaDe = (renglones) => (renglones ?? []).map(r => [r.codigo_proveedor, r.descripcion, r.cantidad].join('|')).join('\n');

/** La llave de un renglón: la del diccionario (código del proveedor, o `#`+nombre
 *  si no trae), o su posición si ni eso hay. */
export const claveDe = (r, i) => r.llave || r.codigo_proveedor || `@${i}`;

/** `{ branchId: '12' }` tecleado → `{ branchId: 12 }` sin vacíos, o null. */
export function aRepartir(reparto) {
    if (!reparto) return null;
    // `por`: cuántas unidades trae cada una de lo que se escribió (CAJA 20 →
    // 2 cajas son 40). Al servidor viaja siempre en unidades.
    const por = Number(reparto.por) || 1;
    const limpio = Object.fromEntries(Object.entries(reparto).filter(([b]) => b !== 'por')
        .map(([b, v]) => /** @type {[string, number]} */ ([b, Number(v) * por])).filter(([, n]) => n > 0));
    return Object.keys(limpio).length ? limpio : null;
}

/**
 * «A vencidos» (Bodega, 2026-11-05): el producto es el correcto, entra con su
 * nombre, y todas o algunas unidades pasan al área de vencidos de Bodega al
 * cargar. El motivo es obligatorio.
 */
export const MOTIVOS_VENCIDOS = [
    { value: 'devolucion', label: 'Se devuelve al proveedor' },
    { value: 'corto_vencimiento', label: 'Corto vencimiento' },
    { value: 'danado', label: 'Dañado' },
    { value: 'lote_no_coincide', label: 'El lote no coincide' },
    { value: 'otro', label: 'Otro' },
];

/** Las unidades que entran de un renglón (lo escrito, o cantidad × factor). */
export const unidadesQueEntran = (r, aj) => Number(aj.cargar ?? cargarDe(r, aj.factor)) || 0;
/** Las que se pueden enviar o mandar a vencidos: las que llegaron, si faltó. */
export const unidadesQueLlegaron = (r, aj) => (aj.llegaron !== '' && aj.llegaron != null
    ? Math.min(Number(aj.llegaron), unidadesQueEntran(r, aj))
    : unidadesQueEntran(r, aj));

/**
 * Varios lotes en un renglón (2026-11-24, VIROGRIP de Vijosa: dos lotes y la
 * factura dice uno). El primer lote es el de los campos Lote/Vence de siempre;
 * los demás viven en `aj.otrosLotes` = [{ lote, vence, unidades }]. El primero
 * se queda con el RESTO de las unidades, así la cantidad total cuadra por
 * construcción con la factura.
 */
const mesValido = (v) => /^\d{4}-\d{2}$/.test(v ?? '');
// Un erróneo o un servicio entra en un solo lote, aunque queden lotes escritos.
export const hayVariosLotes = (aj) => !aj?.erroneo && !aj?.servicio && Array.isArray(aj?.otrosLotes) && aj.otrosLotes.length > 0;
export const LOTE_VACIO = { lote: '', vence: '', unidades: '', venta: '' };
// Sólo cuando el documento NO trae lote o vence (usuario, 2026-11-24): si el
// proveedor los manda, la factura ya dice qué lote es y no se parte a mano.
export const puedeLlevarVariosLotes = (r) => !(r?.lote && r?.vence) || (r?.lotes_factura?.length ?? 0) > 1;

/**
 * Los lotes 2.° en adelante que trae escritos la factura, en unidades que
 * entran (cantidad de la factura × factor), o null. `de_factura` guarda la
 * cantidad de la factura para recalcular si cambia el factor; se suelta en
 * cuanto la persona escribe las unidades a mano (`cambiarOtroLote`).
 */
export function otrosLotesDeLaFactura(r, factor) {
    const ls = r?.lotes_factura;
    if (!Array.isArray(ls) || ls.length < 2) return null;
    const f = Number(factor) || 1;
    return ls.slice(1).map(l => ({
        lote: l.lote ?? '', vence: l.vence ? String(l.vence).slice(0, 7) : '',
        unidades: String(Math.round(Number(l.cantidad) * f)), de_factura: Number(l.cantidad),
    }));
}

/** Cambia el lote `k` de `otrosLotes`. Las unidades escritas a mano mandan. */
export const cambiarOtroLote = (lotes, k, cambio) => lotes.map((l, j) => {
    if (j !== k) return l;
    const n = { ...l, ...cambio };
    if ('unidades' in cambio) delete n.de_factura;
    return n;
});

/** Los lotes del renglón con sus unidades, o null si es uno solo. */
export function lotesDelRenglon(r, aj) {
    if (!hayVariosLotes(aj) || !puedeLlevarVariosLotes(r)) return null;
    // Cada lote lleva su viñeta (2026-12-08): vacía = la del renglón.
    const otros = aj.otrosLotes.map(l => ({ lote: l.lote ?? '', vence: l.vence ?? '', unidades: Number(l.unidades) || 0, venta: l.venta ?? '' }));
    const resto = unidadesQueEntran(r, aj) - otros.reduce((a, l) => a + l.unidades, 0);
    return [{ lote: aj.lote ?? '', vence: aj.vence ?? '', unidades: resto, venta: aj.venta ?? '' }, ...otros];
}

/** Qué está mal en los lotes, o null. Las unidades de cada lote, enteras y > 0. */
export function problemaDeLotes(r, aj) {
    const lotes = lotesDelRenglon(r, aj);
    if (!lotes) return null;
    const malo = aj.otrosLotes.findIndex(l => !/^\d+$/.test(String(l.unidades ?? '')) || Number(l.unidades) <= 0);
    if (malo >= 0) return `Escribe cuántas unidades trae el lote ${malo + 2}.`;
    const vinetaMala = aj.otrosLotes.findIndex(l => String(l.venta ?? '') !== '' && !(Number(l.venta) > 0));
    if (vinetaMala >= 0) return `La viñeta del lote ${vinetaMala + 2} no es un precio.`;
    const total = unidadesQueEntran(r, aj);
    if (lotes[0].unidades <= 0) return `Los otros lotes suman ${total - lotes[0].unidades} y entran ${total}. Al primer lote no le queda nada.`;
    return null;
}

/** Con qué se eligió la presentación: si cambia algo de esto, se vuelve a preguntar. */
export const paraQueSeElige = (aj, productId) => [productId, Number(aj?.factor) || 1, Number(aj?.venta) || 0].join('|');
const eleccionVigente = (aj, productId) => (aj?.presentacion?.para === paraQueSeElige(aj, productId) ? aj.presentacion : null);

/**
 * La decisión de UN renglón tal como viaja a la revisión y al envío. Lo que se
 * revisa y lo que se manda es esta misma forma: la función se niega si cambió.
 * `productId`: el producto que se mandaría (nunca un parecido sin confirmar).
 * `r`: el renglón de la propuesta (hace falta para repartir los lotes).
 */
export const decisionDeRenglon = (aj, productId, r = null) => ({
    product_id: aj?.servicio ? null : productId,
    servicio: aj?.servicio === true,
    factor: Number(aj?.factor) || 1,
    lote: aj?.lote || null,
    // El campo de mes emite el texto mientras no está completo: eso no viaja.
    vence: /^\d{4}-\d{2}$/.test(aj?.vence ?? '') ? aj.vence : null,
    venta: Number(aj?.venta) > 0 ? Number(aj.venta) : null,
    // Una elección vale para el producto, el tamaño y el Regular con que se hizo.
    presentacion: eleccionVigente(aj, productId)?.id ?? null,
    quedan: eleccionVigente(aj, productId)?.quedan ?? null,
    llegaron: aj?.llegaron !== '' && aj?.llegaron != null ? Number(aj.llegaron) : null,
    erroneo: aj?.erroneo === true,
    vencidos: aj?.vencidos ? {
        unidades: aj.vencidos.modo === 'algunas' ? (Number(aj.vencidos.unidades) || 0) : null,
        motivo: aj.vencidos.motivo || null,
        detalle: aj.vencidos.motivo === 'otro' ? (aj.vencidos.detalle || '').trim() : null,
    } : null,
    reparto: aRepartir(aj?.reparto),
    ...(r && lotesDelRenglon(r, aj) ? {
        lotes: lotesDelRenglon(r, aj).map(l => ({
            lote: l.lote || null, vence: mesValido(l.vence) ? l.vence : null, unidades: l.unidades,
            venta: Number(l.venta) > 0 ? Number(l.venta) : null,
        })),
    } : {}),
});

/** Lo que se guarda al elegir una presentación (`id`) o al contestar si queda de un precio. */
export function conEleccion(aj, productId, { id = null, precio = null, queda = null }) {
    const para = paraQueSeElige(aj, productId);
    if (id != null) return { para, id };
    return { para, quedan: { ...(eleccionVigente(aj, productId)?.quedan ?? {}), [Number(precio).toFixed(2)]: queda } };
}

/**
 * En qué presentación entra el renglón, cuando hay varias del mismo tamaño o la
 * compra trae otro Regular (2026-12-22). Lo decide el servidor y lo trae la
 * revisión; aquí sólo se arma para mostrarlo. Null = no hay nada que elegir.
 */
export function entraEn(sim) {
    const e = sim?.eleccion;
    if (!e) return null;
    const pregunta = e.como === 'pregunta';
    const nueva = Number(sim.linea?.venta);
    const crea = sim.linea?.id_presentacion === 'NUEVA';
    const opciones = (e.opciones ?? []).map(o => ({
        value: String(o.id),
        label: `${o.nombre} · ${o.precio > 0 ? formatMoney(o.precio) : 'sin precio'}${o.queda !== 'queda' ? '' : o.unidades > 0 ? ` · quedan ${o.unidades}` : ' · todavía queda'}`,
    }));
    // Una oculta que se va a mostrar no viene entre las visibles.
    if (e.como === 'muestra') opciones.push({ value: String(sim.linea.id_presentacion), label: `Mostrar la oculta · ${formatMoney(nueva)}` });
    if (crea || (nueva > 0 && !(e.opciones ?? []).some(o => Math.abs(Number(o.precio) - nueva) < 0.005))) {
        opciones.push({ value: 'NUEVA', label: `Crear otra · ${formatMoney(nueva)}` });
    }
    return { pregunta: pregunta ? e.pregunta : null, motivo: e.motivo, opciones, valor: pregunta ? '' : String(sim.linea?.id_presentacion ?? '') };
}

/** Los vencimientos que viajan en una decisión (uno por lote). */
export const vencesDeDecision = (x) => (Array.isArray(x?.lotes) ? x.lotes.map(l => l.vence) : [x?.vence]).filter(Boolean);

/**
 * El producto que se mandaría por renglón: lo elegido en pantalla, o lo que
 * llegó por código de barras o por el diccionario. Un parecido NUNCA viaja sin
 * confirmar (acierta 91.5 %), ni un aprendido con concentración o tamaño
 * distinto (`numeros_distintos`).
 */
export const productoDelRenglon = (r, elegido) => elegido?.product_id
    ?? (['codigo_barras', 'aprendido'].includes(r.match_origen) && !r.numeros_distintos?.length ? r.producto_id : null);

/**
 * ¿Es un código de barras y no un lote? Sólo dígitos, 12 a 14, con el dígito
 * de control de un GTIN. Gemelo de `esCodigoDeBarras` en
 * `supabase/functions/_shared/loteVencimiento.ts` (allá frena la carga; acá lo
 * avisa antes de mandarla). Ver la historia allá.
 */
export function loteEsCodigoDeBarras(lote) {
    const d = String(lote ?? '').trim();
    if (!/^\d{12,14}$/.test(d)) return false;
    let suma = 0;
    for (let i = d.length - 2, peso = 3; i >= 0; i--, peso = 4 - peso) suma += Number(d[i]) * peso;
    return (10 - (suma % 10)) % 10 === Number(d[d.length - 1]);
}

/**
 * La pregunta de un pack (`packPorConfirmar`, sólo Diszasa): uno sin decidir, o
 * uno que cambió desde la última vez. `si` guarda `partes`; `no` abre la
 * separación. Null si no hay nada que preguntar.
 */
export function preguntaDePack(r) {
    const limpias = (l) => l.map(x => ({ product_id: x.product_id, unidades: x.unidades, porcentaje: x.porcentaje }));
    if (r?.pack_nuevo) {
        const n = r.pack_nuevo.unidades;
        return {
            titulo: '¿Este pack se separa o se vende así?',
            texto: n ? `Si se separa, entran ${Number(r.cantidad) * n} a ${formatMoney(Number(r.costo) / n)} cada una. Si se vende así, entran ${r.cantidad} a ${formatMoney(r.costo)}.`
                : 'Si se separa, di qué productos trae.',
            partes: [], guardar: 'Se vende así', separar: 'Se separa',
        };
    }
    const k = r?.pack_por_confirmar;
    if (!k) return null;
    const lista = (l) => l.map(x => `${x.unidades} de ${x.producto ?? 'un producto'}`).join(' y ');
    const cambio = k.cambios.includes('precio')
        ? `El precio cambió: antes ${formatMoney(k.precio_antes)}, ahora ${formatMoney(r.costo)}.`
        : k.cambios.includes('descripcion') ? 'La descripción cambió.' : 'El código de barras cambió.';
    return {
        titulo: k.propuesta ? `¿Ahora trae ${lista(k.propuesta)}?` : '¿Sigue trayendo lo mismo?',
        texto: `La última vez cada uno traía ${lista(k.partes)}. ${cambio}`,
        partes: limpias(k.propuesta ?? k.partes),
        guardar: k.propuesta ? 'Sí, trae eso' : 'Sí, trae lo mismo', separar: 'No, trae otra cosa',
    };
}

/**
 * Cuántas unidades de cada producto trae un pack, por lo que cuestan sueltos. Un
 * pack sale un poco más barato: se redondea hacia arriba. Probado con las facturas
 * de Diszasa de 3+3, 6+6 y 9+9. Null si falta un costo o no hay nada que separar.
 */
export function unidadesPorCosto(precioPack, costos) {
    if (!costos.length || !(precioPack > 0) || costos.some(c => !(c > 0))) return null;
    const n = Math.ceil(precioPack / costos.reduce((a, c) => a + c, 0) - 0.15);
    return n >= (costos.length === 1 ? 2 : 1) ? n : null;
}

/** Con qué abre «Separar en productos» un pack por decidir. */
export function filasDePack(r) {
    const fila = (id, nombre, unidades, porcentaje) => ({ producto: id ? { id, nombre } : null, unidades: String(unidades), porcentaje: String(porcentaje) });
    const k = r?.pack_por_confirmar;
    if (k) return (k.propuesta ?? k.partes).map(x => fila(x.product_id, x.producto, x.unidades, x.porcentaje));
    return r?.pack_nuevo?.unidades ? [fila(r.producto_id, r.producto, r.pack_nuevo.unidades, 100)] : [];
}

/** Qué le falta a un renglón para quedar completo (el aviso de arriba). */
export const faltaDelRenglon = (r, aj, confirmado, elegido = null) => {
    if (aj?.servicio) return { sin_producto: false, a_confirmar: false, sin_lote: false, lote_codigo_barras: false, sin_vencimiento: false, lotes_sin_cuadrar: false };
    const otros = lotesDelRenglon(r, aj) ? aj.otrosLotes : [];
    return {
        sin_producto: !r.producto_id && !confirmado,
        a_confirmar: ((!!r.pack_por_confirmar || !!r.pack_nuevo) && !aj?.erroneo) || (!!r.producto_id && !r.seguro && !confirmado),
        sin_lote: llevaLote(r, elegido) && (!aj?.lote || otros.some(l => !l.lote)),
        lote_codigo_barras: loteEsCodigoDeBarras(aj?.lote) || otros.some(l => loteEsCodigoDeBarras(l.lote)),
        sin_vencimiento: !mesValido(aj?.vence) || otros.some(l => !mesValido(l.vence)),
        lotes_sin_cuadrar: !!problemaDeLotes(r, aj),
    };
};

/**
 * El costo que trae ESTA factura contra el que tiene Bodega, y el margen con el
 * precio de venta. Sale de una fila de la revisión (`linea.compra` ya lleva el
 * descuento y el reparto de regalos). Null si la fila no es un producto.
 */
export function costoDeLaRevision(x) {
    if (!x?.linea || x.linea.bandera !== 'PRODUCTO') return null;
    const nuevo = Number(x.linea.compra), antes = x.costo_anterior, venta = Number(x.linea.venta);
    // Los precios de venta llevan IVA: el margen y el cambio se miran con el
    // costo también con IVA. El de antes es el del catálogo, siempre sin IVA.
    const exento = Number(x.linea.exento) === 1;
    const nuevoConIva = costoConIva(nuevo, { exento, ivaIncluido: !!x.iva_incluido });
    const antesConIva = costoConIva(antes, { exento });
    const cambio = antesConIva && nuevoConIva != null ? (nuevoConIva - antesConIva) / antesConIva * 100 : null;
    const margen = calcMargin(venta, nuevoConIva);
    const ventaAntes = x.venta_anterior ?? null;
    const mAntes = calcMargin(ventaAntes, antesConIva);
    // El costo sube y el Regular no se movió. Se informa y nada más: el Regular
    // es el precio impreso en la caja y nunca se propone subirlo (usuario,
    // 2026-12-29: «no me puede sugerir subir el precio de viñeta»).
    const sube = cambio != null && cambio >= 0.5 && mAntes != null && Math.abs(venta - ventaAntes) < 0.005;
    return {
        // El de antes en la misma base que el nuevo: si la factura trae el IVA
        // incluido, el del catálogo se muestra también con IVA.
        nuevo, antes, antesIgual: x.iva_incluido ? antesConIva : antes,
        nuevoConIva, antesConIva, venta, cambio, margen, alerta: marginLabel(margen, MARGEN_BAJO), ventaAntes,
        margenAntes: mAntes,
        sube,
    };
}

/**
 * El borrador del alta de un producto, listo para abrirlo. Uno guardado antes
 * del 2026-12-29 trae un Regular CALCULADO: se vacía, porque el Regular es el
 * precio impreso en la caja y lo escribe la persona (`escrito`). Y uno más viejo
 * trae un solo código: pasa a la lista.
 */
export function borradorDelAlta(borrador, vacio) {
    const f = borrador?.f ? { ...borrador.f, precio: borrador.escrito ? (borrador.f.precio ?? '') : '' } : vacio;
    return { ...f, barras: f.barras ?? (f.barcode ? [f.barcode] : []) };
}

/** El margen del alta, en %, con el costo con IVA. `tipoDte`: el del documento. */
export function margenDelAlta(costo, regular, { exento = false, tipoDte = null } = {}) {
    const m = calcMargin(regular, costoConIva(costo, { exento, ivaIncluido: !!tipoDte && tipoDte !== '03' }));
    return m == null ? null : Math.round(m);
}

/** Lo que dice el aviso cuando sube el costo y el Regular sigue igual, en tres
 *  partes: la del margen lleva color sólo si queda bajo (`alerta`). */
export function textoDeCostoQueSube(c) {
    if (!c?.sube) return null;
    const pct = (n) => `${Math.round(n)} %`;
    // A un exento no se le suma nada: decir «con IVA» sería falso.
    const seSumo = c.nuevoConIva > c.nuevo || c.antesConIva > c.antes;
    return {
        costo: `El costo ${seSumo ? 'con IVA ' : ''}sube ${c.cambio.toFixed(1)} %, de ${formatMoney(c.antesConIva)} a ${formatMoney(c.nuevoConIva)}.`,
        margen: `El margen pasa de ${pct(c.margenAntes)} a ${pct(c.margen)}.`,
        cierre: 'Si la caja trae otro precio impreso, escríbelo en Regular.',
        alerta: c.alerta,
    };
}

// Si el costo nuevo es un múltiplo entero (×2 o más) del de antes, lo más
// probable es que la caja del proveedor traiga otra cantidad de unidades:
// 50 «CAJA X 10» cargadas como 50 unidades dejan cada una 10 veces más cara.
export function cantidadSospechosa(sim, costo) {
    const antes = Number(costo?.antes), nuevo = Number(costo?.nuevo);
    if (!(antes > 0 && nuevo > 0)) return null;
    const sube = nuevo > antes;
    const razon = sube ? nuevo / antes : antes / nuevo;
    const veces = Math.round(razon);
    if (veces < 2 || Math.abs(razon - veces) / veces > 0.12) return null;
    const unidades = sube ? sim.existencias * veces : sim.existencias / veces;
    return Number.isInteger(unidades) && unidades > 0 ? { veces, sube, unidades } : null;
}

// Una nota de crédito del proveedor por el mismo total que la factura.
export const pareceAnulada = (f, pista) => !!pista?.nota_credito
    && Math.abs(Number(pista.nota_credito.total) - Number(f.monto_total)) <= 0.02;

/** El doc que abre la carga, armado desde la fila de una factura en papel. */
export const docDePapel = (m) => ({
    manual_id: m.id, emisor_nombre: m.proveedor_nombre, emisor_nit: m.proveedor_nit,
    fecha_emision: m.fecha_emision, monto_total: m.total,
});

/** La suma de una factura en papel, para compararla con el total del papel. En
 *  crédito fiscal el importe va sin IVA: se le suma el 13 % a lo gravado. */
export function sumaDeFacturaEnPapel(f) {
    const suma = (f.renglones ?? []).reduce((a, r) => {
        const m = Number(r.importe) || 0;
        return { gravado: a.gravado + (r.exento ? 0 : m), exento: a.exento + (r.exento ? m : 0) };
    }, { gravado: 0, exento: 0 });
    const estimado = Math.round(((f.tipo_doc === 'CCF' ? suma.gravado * 1.13 : suma.gravado) + suma.exento) * 100) / 100;
    const total = Number(f.total) || 0;
    return { estimado, total, descuadre: total > 0 && estimado > 0 && Math.abs(estimado - total) > 0.05 };
}

/**
 * Los lotes de una fila del registro de compras. Un producto que entró en
 * varios lotes trae el desglose en `lotes` ([{lote, vence, unidades}]); si no,
 * el lote y el vencimiento de la fila son los únicos (`unidades: null`).
 */
export function lotesDelRegistro(f) {
    if (Array.isArray(f?.lotes) && f.lotes.length > 1) return f.lotes;
    return [{ lote: f?.lote ?? null, vence: f?.vence ?? null, unidades: null }];
}

/** Las dos columnas `Lote` y `Vence` del CSV del registro, con el desglose. */
export function lotesDelRegistroParaCsv(f) {
    const ls = lotesDelRegistro(f);
    return [
        ls.map(l => (l.lote ?? '') + (l.unidades != null ? ` (${l.unidades} u.)` : '')).join(' / '),
        ls.map(l => l.vence ?? '').join(' / '),
    ];
}

/**
 * Aviso de viñetas que conviven (2026-12-08). Al cargar un producto con una
 * viñeta distinta a la de lotes que ya están en existencia, dice cuánto hay a
 * cada precio, cuándo vence, y cuál se vende primero: el que vence antes, sin
 * importar el precio (la regla de la preventa).
 * `lotes`: de `lotes_en_existencia_json` (viñeta del empaque + sus unidades).
 * `venta`: la viñeta que se está cargando, de la presentación de `factor` unidades.
 * `vence`: 'AAAA-MM' del lote que se carga, si ya se escribió.
 * Devuelve { lineas: string[], cierre: string } o null si no hay otro precio.
 * @param {any[]} lotes
 * @param {{ venta?: number|string, factor?: number|string, vence?: string }} [op]
 */
export function avisoDeVinetas(lotes, { venta, factor, vence } = {}) {
    const nueva = Number(venta), f = Number(factor) || 1;
    if (!(nueva > 0) || !Array.isArray(lotes) || !lotes.length) return null;
    const mes = (v) => (v ? `${String(v).slice(5, 7)}/${String(v).slice(0, 4)}` : null);
    const grupos = new Map();
    for (const l of lotes) {
        const v = Number(l.vineta), u = Number(l.vineta_unidades), ex = Number(l.existencia) || 0;
        if (!(v > 0) || !(u > 0) || ex <= 0) continue;
        const precio = Math.round((v / u) * f * 100) / 100;
        if (Math.abs(precio - nueva) < 0.005) continue;
        const g = grupos.get(precio) ?? { precio, unidades: 0, vence: null };
        g.unidades += ex;
        const lv = l.vence ? String(l.vence).slice(0, 7) : null;
        if (lv && (!g.vence || lv < g.vence)) g.vence = lv;
        grupos.set(precio, g);
    }
    if (!grupos.size) return null;
    const lista = [...grupos.values()].sort((a, b) => (a.vence ?? '9999').localeCompare(b.vence ?? '9999'));
    const lineas = lista.map(g => `En existencia: ${g.unidades} u. a ${formatMoney(g.precio)}${g.vence ? ` · vence ${mes(g.vence)}` : ''}`);
    const propio = /^\d{4}-\d{2}$/.test(vence ?? '') ? vence : null;
    lineas.push(`Este lote: ${formatMoney(nueva)}${propio ? ` · vence ${mes(propio)}` : ''}`);
    const primero = lista[0];
    let cierre = 'Primero se vende el que vence antes.';
    if (propio && primero.vence) {
        cierre = propio < primero.vence
            ? `Primero se vende este lote de ${formatMoney(nueva)}: vence antes.`
            : `Primero se vende el de ${formatMoney(primero.precio)}: vence antes.`;
    }
    return { lineas, cierre };
}

/* ── Notas de crédito automáticas (2026-12-10) ─────────────────────────────── */

/** «5058» de «DTE-05-M001P001-000000000005058». */
export function numeroDeNota(numeroControl) {
    const t = String(numeroControl ?? '');
    return t.split('-').pop().replace(/^0+/, '') || t;
}

/** «1 unidad», «15 unidades». */
export const unidadesTexto = (n) => `${Number(n)} ${Number(n) === 1 ? 'unidad' : 'unidades'}`;

/** Qué le falta a un producto pendiente de una nota, en una frase. */
/**
 * El aviso guardado de un producto que espera su salida, para leerlo
 * (2026-12-11): «la compra no se pudo comprobar en el estante» no decía qué
 * hacer, y el error del sistema traía la descripción cruda de la factura
 * («GENOMMA LAB|NEXT…\\rLote: 25L097 Cant.: 2. Fecha Exp.: …»).
 */
export function avisoDeSalida(t) {
    const x = String(t ?? '').trim();
    if (!x) return '';
    if (/no se pudo comprobar en el estante/i.test(x))
        return 'No consta en vencidos: sácalo del estante, o pásalo a vencidos y vuelve a abrir la nota.';
    return x.replace(/(?:\\r|[\r\n])\s*Lote:.*?Fecha Exp\.?:\s*[\d/]+/gi, '')
        .replace(/\b[A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ &.]*\|/g, '').replace(/\s+/g, ' ').trim();
}

export function pendienteDeNota(r) {
    if (r?.erroneo_id && r.erroneo_estado === 'sin_verificar') return 'Falta comprobar si salió.';
    if (r?.erroneo_id && r.erroneo_estado === 'con_nota') return avisoDeSalida(r.erroneo_nota) || 'Ligado a la nota: falta darle salida.';
    if (r?.erroneo_extra_id && r.erroneo_estado === 'salio' && r.extra_estado !== 'salio')
        return avisoDeSalida(r.extra_nota) || `Salió una parte: faltan ${r.completa}.`;
    if (r?.erroneo_id) return 'Ligado a la nota: falta pasarlo a vencidos.';
    return r?.motivo || 'Para revisar.';
}

/** El rótulo del estado de una nota: «Parcial: 9 de 13 productos resueltos». */
export function estadoDeNota(n) {
    if (n?.estado === 'fallida') return 'No se pudo procesar';
    if (n?.estado === 'procesando' || n?.estado === 'saliendo') return 'Saliendo…';
    if (Number(n?.resueltos) === Number(n?.total)) return `Completa · ${n.total} de ${n.total}`;
    return `Parcial: ${Number(n?.resueltos) || 0} de ${Number(n?.total) || 0} productos resueltos`;
}

/** Los productos erróneos sugeridos para un renglón pendiente. */
export const sugeridosDeNota = (r) => {
    const ids = (r?.sugeridos ?? []).map(Number);
    return (r?.candidatos ?? []).filter((c) => ids.includes(Number(c.id)));
};


/* ── La revisión de una nota de crédito (2026-12-10) ─────────────────────────
 * «Procesar» abre la nota como una carga: cada producto con lo que dice la
 * nota, sus unidades y el producto de vencidos con el que se cruza. Lo que no
 * cuadra exacto se define ahí mismo, y la nota se procesa cuando todo está
 * definido. Lo usan el portal y la app.
 */
const YA_DEFINIDO = ['auto', 'manual', 'faltante', 'entregado'];

/** La fecha corta de una entrega al proveedor: «12/10». */
const diaYMes = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
    return m ? `${m[3]}/${m[2]}` : '';
};

/**
 * Lo que Bodega ya le entregó al proveedor y espera esta nota (2026-12-11):
 * salió del inventario con «Entregar al proveedor», así que elegirlo no saca
 * nada más.
 */
const opcionesDeEntrega = (r) => (r?.entregas ?? []).map((en) => ({
    clave: `n:${en.id}`, accion: 'entrega', erroneoId: Number(en.id), unidades: 0,
    texto: `Ya se entregó el ${diaYMes(en.entregado_at)} · ${unidadesTexto(en.unidades)}`,
    detalle: en.lote ? `Lote ${en.lote}` : '',
}));

/** Las unidades que acredita un producto de la nota: las suyas, o su cantidad por el factor con que se cruzó. */
export const unidadesDeLaNota = (r) => Number(r?.unidades)
    || (Number(r?.cant) * (Number(r?.candidatos?.[0]?.factor) || 1)) || 0;

/** Lo que sale de un registro ya ligado: nunca más de lo que acredita la nota (dos productos pueden compartirlo). */
const unidadesLigadas = (r, c) => Math.min(Number(c?.unidades) || 0, unidadesDeLaNota(r) || Infinity);

/** Lo ligado a la nota que no consta en vencidos: el producto, o la parte que lo completa. */
function sinUbicar(r) {
    if (r?.erroneo_extra_id && r.extra_estado === 'con_nota' && r.extra_en_vencidos === false && !r.extra_del_estante)
        return { id: Number(r.erroneo_extra_id), unidades: Number(r.completa) || 0 };
    if (!r?.erroneo_id || r.erroneo_estado !== 'con_nota' || r.erroneo_en_vencidos !== false || r.erroneo_del_estante) return null;
    const c = (r.candidatos ?? []).find((x) => Number(x.id) === Number(r.erroneo_id));
    return { id: Number(r.erroneo_id), unidades: unidadesLigadas(r, c) || unidadesDeLaNota(r) };
}

/** De dónde puede salir lo que no consta en vencidos: de vencidos si ya está ahí; si no, del estante. */
function opcionDeUbicar(r, existencias) {
    const p = sinUbicar(r);
    const ex = p && existencias?.[p.id];
    if (!ex) return null;
    const base = { clave: `s:${p.id}`, accion: 'ubicar', erroneoId: p.id, unidades: p.unidades };
    if (Number(ex.libre) >= p.unidades) return { ...base, desde: 'vencidos', delEstante: 0,
        texto: `Sacar ${unidadesTexto(p.unidades)}`, detalle: `en vencidos ya hay ${Number(ex.vencidos)}` };
    if (Number(ex.estante) >= p.unidades) return { ...base, desde: 'estante', delEstante: p.unidades,
        texto: `Sacar ${unidadesTexto(p.unidades)} del estante`, detalle: `en el estante hay ${Number(ex.estante)}` };
    return null;
}

/** El lote escrito en la descripción («…Lote: H25G419 Cant.: 14…») cuando el campo vino vacío. */
const loteDeLaDescripcion = (t) => (/lote:\s*([^\s]+?)\.?(?:\s|$)/i.exec(String(t ?? ''))?.[1] ?? '');

/**
 * Las opciones de un producto que hay que definir: `n:<id>` (ya entregado), `e:<id>`, 'vencidos' o 'faltante'.
 * `ocupado` es `{ [id]: unidades }` que ya eligieron OTROS productos de la misma
 * nota sobre ese mismo registro (dos renglones de Lactulax contra las 4 del lote).
 * `existencias` es `{ [id]: { vencidos, libre, estante, volvieron } }`.
 */
export function opcionesDeRenglon(r, ocupado = {}, existencias = {}) {
    if (YA_DEFINIDO.includes(r?.como)) return [];
    const sug = sugeridosDeNota(r);
    const cands = sug.length ? sug : (r?.candidatos ?? []);
    // La nota saca lo que ella acredita (2026-12-11): si lo marcado pasa sus
    // unidades, la base lo parte y el resto se queda esperando su nota.
    const deLaNota = unidadesDeLaNota(r);
    // El botón dice lo que SALE, no lo que hay: «Sacar 2 de 14», nunca «14
    // unidades» cuando salen 2 (2026-12-11, lo confundía).
    const op = [...opcionesDeEntrega(r), ...cands.flatMap((c) => {
        const hay = Math.max(0, (Number(c.unidades) || 0) - (Number(ocupado[c.id]) || 0));
        if (hay <= 0) return [];
        const parte = deLaNota > 0 && hay > deLaNota;
        const sale = parte ? deLaNota : hay;
        const lote = c.lote || loteDeLaDescripcion(c.descripcion) || '—';
        // Hay menos marcado que en la nota (usuario, 2026-12-12: «si la nota dice
        // 3, debe sacar 3 … o confirmar que no estén ya los 3 ahí»). Si lo que
        // falta ya está en vencidos, sale de ahí; si no, se ofrece el estante.
        const ex = existencias?.[c.id];
        const falta = deLaNota - hay;
        const desde = ex && Number(ex.libre) >= falta ? 'vencidos' : 'estante';
        const alcanza = desde === 'vencidos' || !ex || Number(ex.estante) >= falta;
        const completar = falta > 0 && alcanza && c.estado !== 'por_mover' && (Number(ocupado[c.id]) || 0) === 0 ? [{
            clave: `c:${c.id}`, accion: 'erroneo_completar', erroneoId: Number(c.id), unidades: deLaNota, desde,
            delEstante: desde === 'estante' ? falta : 0,
            texto: desde === 'vencidos' ? `Sacar ${unidadesTexto(deLaNota)} · lote ${lote}`
                : `Sacar ${deLaNota}: ${hay} de vencidos y ${falta} del estante · lote ${lote}`,
            detalle: [c.factura ? `Factura ${numeroDeNota(c.factura)}` : null,
                desde === 'vencidos' ? `en vencidos ya hay ${Number(ex.vencidos)}` : ex ? `en el estante hay ${Number(ex.estante)}` : null].filter(Boolean).join(' · '),
        }] : [];
        const volvieron = parte && Number(ex?.volvieron) === hay - deLaNota;
        return [...completar, {
        clave: `e:${c.id}`, accion: 'erroneo', erroneoId: Number(c.id), unidades: sale,
        texto: parte ? `Sacar ${sale} de ${hay} · lote ${lote}`
            : deLaNota > hay ? `Sacar sólo las ${hay} de vencidos (la nota dice ${deLaNota}) · lote ${lote}`
            : `Sacar ${unidadesTexto(sale)} · lote ${lote}`,
        detalle: [c.factura ? `Factura ${numeroDeNota(c.factura)}` : null, c.estado === 'por_mover' ? 'todavía no está en vencidos' : null,
            volvieron ? `las otras ${hay - deLaNota} ya volvieron al estante` : parte ? `quedan ${hay - deLaNota} en vencidos` : null].filter(Boolean).join(' · '),
        }];
    })];
    if (r?.como === 'vencidos') op.push({
        clave: 'vencidos', accion: 'vencidos', unidades: Number(r.unidades) || 0,
        texto: `Desde vencidos · ${unidadesTexto(r.unidades)}`,
        detalle: r.compra_numero ? `Factura ${numeroDeNota(r.compra_numero)}` : '',
    });
    // Lo que sigue en Bodega como existencia buena no «falta»: la nota se
    // registra y no sale nada.
    op.push({ clave: 'faltante', accion: 'faltante', unidades: 0, detalle: '',
        texto: r?.como === 'en_bodega' ? 'Ya salió o no sale: sólo registrar la nota' : 'No sacar nada (faltante)' });
    return op;
}

/** Con qué se cruza un producto ya definido, en una frase. */
function cruceDeRenglon(r) {
    if (r?.como === 'entregado') {
        const en = (r.entregas ?? []).find((x) => Number(x.id) === Number(r.entrega_id));
        return en ? `Se entregó el ${diaYMes(en.entregado_at)} · ${unidadesTexto(en.unidades)}` : 'Ya se le entregó al proveedor';
    }
    const c = (r?.candidatos ?? []).find((x) => Number(x.id) === Number(r?.erroneo_id));
    // Partido: salen las de la nota y el resto se quedó en vencidos.
    const de = r?.partido_de != null && (r?.candidatos ?? []).find((x) => Number(x.id) === Number(r.partido_de));
    if (de) return [de.factura ? `Factura ${numeroDeNota(de.factura)}` : null, `lote ${de.lote || loteDeLaDescripcion(de.descripcion) || '—'}`,
        `${unidadesTexto(unidadesDeLaNota(r))} de ${Number(de.unidades) || 0}`, Number(r.volvieron) > 0 ? `${r.volvieron} ya volvieron al estante` : r.quedan != null ? `quedan ${unidadesTexto(r.quedan)} en vencidos` : null].filter(Boolean).join(' · ');
    if (c) return [c.factura ? `Factura ${numeroDeNota(c.factura)}` : null, `lote ${c.lote || loteDeLaDescripcion(c.descripcion) || '—'}`, unidadesTexto(unidadesLigadas(r, c) + (Number(r.completa) || 0)),
        r.extra_del_estante ? `${r.completa} del estante` : null].filter(Boolean).join(' · ');
    if (r?.desde_vencidos) return `Desde vencidos · lote ${r.lote || '—'} · ${unidadesTexto(r.unidades)}`;
    return '';
}

/**
 * La percepción del 1% que el proveedor suma al total (2026-12-11). Una nota de
 * COFARSAL de $1,660.82 decía «no cuadra» por $14.60: era la percepción, que
 * entra en el total y no en los productos. El documento la trae, pero la nota
 * guardada sólo tiene total e IVA, así que se reconoce: lo que sobra es el 1%
 * de la suma (con hasta tres centavos de redondeo) y la suma pasa de $100, que
 * es desde donde se percibe. Cualquier otra diferencia sigue sin cuadrar.
 */
export function percepcionDeNota(nota, suma) {
    const base = Math.round((Number(suma) || 0) * 100) / 100;
    const sobra = Math.round(((Number(nota?.monto_total) || 0) - (Number(nota?.total_iva) || 0) - base) * 100) / 100;
    if (base < 100 || sobra <= 0) return 0;
    return Math.abs(sobra - Math.round(base) / 100) <= 0.03 ? sobra : 0;
}

/** La nota cuadra si el total es la suma más el IVA, y la percepción si la trae. */
export function cuadraLaNota(nota, suma) {
    const base = Math.round((Number(suma) || 0) * 100) / 100;
    const sobra = (Number(nota?.monto_total) || 0) - (Number(nota?.total_iva) || 0) - base;
    return Math.abs(sobra) < 0.01 || percepcionDeNota(nota, base) > 0;
}

/**
 * La revisión entera: un renglón por producto y el resumen.
 * `decisiones` es `{ [item]: clave }` (`null` = se quitó la elección) y
 * `existencias` lo que hay en vencidos y en el estante, sólo antes de procesar. Cada renglón sale con `estado`:
 * 'cuadra' (sale solo), 'elige' (falta definir), 'definido' (ya elegido),
 * 'salio', 'faltante' o 'espera' (ligado, falta su salida).
 */
export function revisionDeNota(renglones, decisiones = {}, existencias = null) {
    // Lo que cada producto ya eligió de un mismo registro de vencidos, para que
    // el otro producto vea lo que QUEDA y no lo mismo dos veces.
    const toma = (renglones ?? []).map((r) => {
        const id = /^[ec]:(\d+)$/.exec(String(decisiones[r.item] ?? ''))?.[1];
        if (!id) return null;
        const c = (r.candidatos ?? []).find((x) => String(x.id) === id);
        const nota = unidadesDeLaNota(r);
        return { id, u: Math.min(Number(c?.unidades) || 0, nota > 0 ? nota : Infinity) };
    });
    const filas = (renglones ?? []).map((r, i) => {
        const ocupado = {};
        toma.forEach((t, j) => { if (t && j !== i) ocupado[t.id] = (ocupado[t.id] ?? 0) + t.u; });
        const opciones = opcionesDeRenglon(r, ocupado, existencias ?? {});
        // Ligado y sin constar en vencidos: si ya está ahí, sale solo (se puede
        // quitar, `null`); del estante, sólo si la persona lo elige.
        const ubicar = opcionDeUbicar(r, existencias);
        if (ubicar) opciones.push(ubicar);
        const clave = decisiones[r.item] === undefined && ubicar?.desde === 'vencidos' ? ubicar.clave : decisiones[r.item];
        const elegida = opciones.find((o) => o.clave === clave) ?? null;
        const cand = (r.candidatos ?? []).find((x) => Number(x.id) === Number(r.erroneo_id));
        const unidades = cand ? unidadesLigadas(r, cand) + (Number(r.completa) || 0) : unidadesDeLaNota(r);
        // Con lo que completa del estante, salió cuando salieron las dos partes.
        const falta = r.erroneo_extra_id && r.extra_estado && r.extra_estado !== 'salio';
        let estado;
        if (r.como === 'faltante') estado = 'faltante';
        else if (r.como === 'entregado') estado = 'entregado';
        else if (r.erroneo_estado === 'salio' && !falta) estado = 'salio';
        else if (r.erroneo_estado === 'salio') estado = elegida ? 'definido' : 'espera';
        else if (YA_DEFINIDO.includes(r.como)) estado = elegida?.accion === 'ubicar' ? 'definido' : r.erroneo_estado ? 'espera' : 'cuadra';
        else estado = elegida ? 'definido' : 'elige';
        // Lo ya entregado salió antes: la nota no saca nada más.
        const saleAhora = estado === 'cuadra' ? unidades
            : estado === 'espera' ? (sinUbicar(r) ? 0 : unidades)
            : estado === 'definido' ? elegida.unidades : 0;
        const delEstante = estado === 'definido' ? Number(elegida.delEstante) || 0 : 0;
        return { r, opciones, elegida, unidades, estado, saleAhora, delEstante, cruce: cruceDeRenglon(r) };
    });
    const listos = filas.filter((f) => f.estado !== 'elige').length;
    return {
        filas,
        total: filas.length,
        listos,
        suma: Math.round(filas.reduce((s, f) => s + (Number(f.r.monto) || 0), 0) * 100) / 100,
        unidadesQueSalen: filas.reduce((s, f) => s + f.saleAhora, 0),
        /** De esas, las que salen del estante y no de vencidos. */
        unidadesDelEstante: filas.reduce((s, f) => s + f.delEstante, 0),
        puedeProcesar: filas.length > 0 && listos === filas.length,
        /** La suma de los productos va sin IVA: se compara con el total menos el IVA y la percepción. */
        cuadra: (nota) => cuadraLaNota(nota, filas.reduce((s, f) => s + (Number(f.r.monto) || 0), 0)),
        /** La percepción que trae el total de la nota (0 si no trae). */
        percepcion: (nota) => percepcionDeNota(nota, filas.reduce((s, f) => s + (Number(f.r.monto) || 0), 0)),
        decisiones: filas.filter((f) => f.estado === 'definido')
            .map((f) => ({ item: Number(f.r.item), accion: f.elegida.accion, erroneo_id: f.elegida.erroneoId ?? null,
                ...(f.elegida.desde ? { desde: f.elegida.desde } : {}) })),
    };
}

/** «2 unidades de Bodega de vencidos y 1 del estante»: de dónde sale lo de la nota. */
export function deDondeSale(v) {
    const est = Number(v?.unidadesDelEstante) || 0;
    const venc = (Number(v?.unidadesQueSalen) || 0) - est;
    if (!est) return `${unidadesTexto(venc)} de Bodega de vencidos`;
    if (!venc) return `${unidadesTexto(est)} del estante de Bodega`;
    return `${unidadesTexto(venc)} de Bodega de vencidos y ${est} del estante`;
}

/** Días sin nota tras los que una entrega al proveedor se reclama. */
export const DIAS_ENTREGA_SIN_NOTA = 60;

/** Una entrega al proveedor que espera nota, en una línea. */
export const textoDeEntrega = (e) => [
    e?.lote ? `Lote ${e.lote}` : null, unidadesTexto(e?.unidades),
    `entregado hace ${Number(e?.dias) || 0} ${Number(e?.dias) === 1 ? 'día' : 'días'}`,
].filter(Boolean).join(' · ');

/** El rótulo del estado de un producto en la revisión. */
export const ESTADO_DE_RENGLON = {
    cuadra: 'Cuadra', elige: 'Elige', definido: 'Definido', salio: 'Salió', faltante: 'Faltante', espera: 'Falta su salida',
    entregado: 'Ya entregado',
};

/** La frase para confirmar la carga, o '' si no hay ninguno dudoso. */
export const avisoDeServicios = (renglones, ajustes) => {
    const d = (renglones ?? []).filter((r, i) => servicioDudoso(r, ajustes?.[i]));
    if (!d.length) return '';
    return `Esto va como servicio y no suma existencia: ${d.map(r => `${textoDelRenglon(r.descripcion)} (${Number(r.cantidad)})`).join(', ')}. Si es un producto, cancela y toca «Es un producto».`;
};
