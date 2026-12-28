// El histórico de sólo consulta: sus descargas, el Mín/Máx y lo que se liga.
import { ERP_NAMES } from '../constants/erp';
import { filtrar } from './busqueda';
import { hora12 } from './hora';

const dinero = (n) => Number(n || 0).toFixed(2);

export const csvDeVentasHistoricas = (filas) => ({
    headers: ['Fecha', 'Hora', 'Número', 'Vendedor', 'Total'],
    rows: filas.map((v) => [v.fecha, v.hora ? hora12(v.hora) : '', v.numero, v.vendedor || '', dinero(v.total)]),
});

export const csvDeVendedoresHistoricos = (filas) => ({
    headers: ['Vendedor', 'Facturas', 'Total', 'Ticket promedio'],
    rows: filas.map((v) => [v.nombre, v.ventas, dinero(v.total), dinero(v.ventas ? v.total / v.ventas : 0)]),
});

export const csvDeProductosHistoricos = (filas) => ({
    headers: ['Producto', 'Código de barras', 'Laboratorio', 'Facturas', 'Unidades', 'Total'],
    rows: filas.map((p) => [p.nombre, p.codigo || '', p.laboratorio || '', p.ventas, p.unidades, dinero(p.total)]),
});

export const csvDeComprasHistoricas = (filas) => ({
    headers: ['Fecha', 'Número', 'Proveedor', 'Productos', 'Total'],
    rows: filas.map((c) => [c.fecha, c.compra, c.proveedor || '', c.productos, dinero(c.total)]),
});

export const csvDeProductosComprados = (filas) => ({
    headers: ['Producto', 'Código de barras', 'Último proveedor', 'Primera compra', 'Última compra', 'Veces comprado', 'Unidades', 'Costo promedio', 'Último costo'],
    rows: filas.map((p) => [p.nombre, p.codigo || '', p.proveedor || '', p.primera, p.ultima, p.veces, p.unidades, p.costo_promedio ?? '', p.ultimo_costo ?? '']),
});

/** Todas las páginas de una lectura, para el archivo. Lanza si una falla. */
export async function todasLasFilas(leer, cuantas, tope = 500) {
    const filas = [];
    for (let salto = 0; salto < cuantas; salto += tope) {
        const { data, error } = await leer(tope, salto);
        if (error) throw error;
        filas.push(...data.filas);
    }
    return filas;
}

// ── Mín/Máx ─────────────────────────────────────────────────────────────────
/** Se vende bien en 4 sucursales o más. */
export const esRecomendado = (f) => Number(f.sucursales) >= 4;

export const LISTAS_DE_MINMAX = [
    { value: 'si',      label: 'Los tenemos',            va: (f) => f.origen !== 'referencia' && !!f.product_id },
    { value: 'no',      label: 'No los tenemos',         va: (f) => f.origen !== 'referencia' && !f.product_id },
    { value: 'agregar', label: 'Agregar de los nuestros', va: (f) => f.origen === 'referencia' },
];

/** Las tres listas. A lo que no tenemos se le suma su último proveedor y su última compra. */
export function listasDeMinMax(filas, productos) {
    const porId = new Map((productos || []).map((p) => [p.id, p]));
    const [si, no, agregar] = LISTAS_DE_MINMAX.map((l) => (filas || []).filter(l.va));
    return {
        si,
        no: no.map((f) => {
            const p = porId.get(f.producto_id);
            return { ...f, codigo: p?.codigo, proveedor: p?.proveedor, ultima_compra: p?.ultima_compra };
        }),
        agregar: [...agregar].sort((a, b) => Number(esRecomendado(b)) - Number(esRecomendado(a))),
    };
}

/** Lo que coincide con lo escrito. `por`: el nombre del histórico, si la coincidencia salió de ahí. */
export function buscarEnMinMax(filas, texto) {
    if (!texto) return filas;
    const todas = filtrar(texto, filas, (f) => [f.nombre, f.anteriores, f.laboratorio, f.codigo, f.proveedor]).resultados;
    const aLaVista = new Set(filtrar(texto, filas, (f) => [f.nombre, f.laboratorio, f.codigo, f.proveedor]).resultados.map((f) => f.id));
    return todas.map((f) => (f.anteriores && !aLaVista.has(f.id) ? { ...f, por: f.anteriores } : f));
}

/** Redondeado por fila, para que la suma de la pantalla sea la del archivo. */
export const costoDelMaximo = (f) => Math.round((Number(f.max) || 0) * (Number(f.costo) || 0) * 100) / 100;
export const sucursalDeReferencia = (f) => ERP_NAMES[f.referencia] || '';

/** En cuántas de las nuestras se vende bien. */
export const dondeSeVende = (f) => `${f.sucursales} ${Number(f.sucursales) === 1 ? 'sucursal' : 'sucursales'}`;

/** Qué decir de una fila de Mín/Máx, o `null`. */
export function notaDeMinMax(f) {
    if (f.revisar) return 'Cambió: revísalo';
    if (f.max_corregido != null) return 'Corregido a mano';
    if (f.origen === 'referencia') return null;
    if (f.max_calc == null) return 'Pocas ventas para calcularlo';
    return f.agotado ? 'Estaba agotado: se calculó con los días que hubo' : null;
}

const comoEn = (f) => [sucursalDeReferencia(f), f.min_referencia ?? '', f.max_referencia ?? ''];
const COLUMNAS_DE_MINMAX = {
    si: [['Número', (f) => f.product_id], ['Laboratorio', (f) => f.laboratorio || ''], ['Unidades al mes', (f) => f.unidades_mes ?? ''], ['Venta al mes', (f) => f.venta_mes ?? ''],
        ['Mín/Máx como en', (f) => comoEn(f)[0]], ['Mínimo ahí', (f) => comoEn(f)[1]], ['Máximo ahí', (f) => comoEn(f)[2]]],
    no: [['Código de barras', (f) => f.codigo || ''], ['Unidades al mes', (f) => f.unidades_mes ?? ''], ['Venta al mes', (f) => f.venta_mes ?? ''],
        ['Último proveedor', (f) => f.proveedor || ''], ['Última compra', (f) => f.ultima_compra || ''], ['Por confirmar', (f) => (f.estado === 'por_confirmar' ? 'Sí' : '')]],
    agregar: [['Número', (f) => f.product_id], ['Laboratorio', (f) => f.laboratorio || ''], ['Mín/Máx como en', (f) => comoEn(f)[0]], ['Sucursales donde se vende bien', (f) => f.sucursales ?? ''],
        ['Recomendado', (f) => (esRecomendado(f) ? 'Sí' : '')]],
};

export function csvDeMinMaxHistorico(filas, lista) {
    const cols = [['Producto', (f) => f.nombre], ...COLUMNAS_DE_MINMAX[lista], ['Mínimo', (f) => f.min ?? ''], ['Máximo', (f) => f.max ?? ''],
        ['Costo', (f) => f.costo ?? ''], ['Costo del máximo', (f) => dinero(costoDelMaximo(f))], ['Nota', (f) => notaDeMinMax(f) || '']];
    return { headers: cols.map((c) => c[0]), rows: filas.map((f) => cols.map((c) => c[1](f))) };
}

// ── Lo que se liga con el catálogo ──────────────────────────────────────────
export const ESTADOS_DE_LIGA = {
    segura:        { label: 'Es el mismo',    tono: 'success' },
    probable:      { label: 'Probable',       tono: 'info' },
    equivalente:   { label: 'Vale igual para el Mín/Máx', tono: 'info' },
    por_confirmar: { label: 'Por confirmar',  tono: 'warning' },
    sin_producto:    { label: 'Sin producto',   tono: 'neutral' },
};

/** Lo que falta confirmar, y lo ya ligado por si hay que corregirlo. */
export const GRUPOS_POR_CONFIRMAR = [
    { value: 'por_confirmar', label: 'Por confirmar', estados: ['por_confirmar'] },
    { value: 'probable',      label: 'Probables',     estados: ['probable'] },
    { value: 'ligados',       label: 'Ya ligados',    estados: ['segura', 'equivalente'] },
];

/** `con`: sólo lo que tuvo venta en los últimos seis meses. */
export function productosPorLigar(filas, { estados, con, texto }) {
    const base = (filas || []).filter((f) => estados.includes(f.estado) && (con !== 'con' || Number(f.venta_mes) > 0));
    return texto ? filtrar(texto, base, (f) => [f.nombre, f.producto, f.codigo, f.proveedor, f.laboratorio]).resultados : base;
}

export const GRUPOS_POR_AGREGAR = [
    { value: 'agregar',      label: 'Por agregar',       va: (f) => f.origen === 'referencia' },
    { value: 'recomendados', label: 'Recomendados',      va: (f) => f.origen === 'referencia' && esRecomendado(f) },
    { value: 'sin_numero',   label: 'Sin Mín/Máx',       va: (f) => f.origen === 'ventas' && !!f.product_id && f.max == null },
    { value: 'revisar',      label: 'Por revisar',       va: (f) => f.revisar },
    { value: 'corregidos',   label: 'Corregidos a mano', va: (f) => f.max_corregido != null },
];

export function porAgregar(filas, { grupo, texto }) {
    const g = GRUPOS_POR_AGREGAR.find((x) => x.value === grupo) || GRUPOS_POR_AGREGAR[0];
    const base = (filas || []).filter(g.va);
    return texto ? filtrar(texto, base, (f) => [f.nombre, f.anteriores, f.laboratorio]).resultados : base;
}

// ── La unidad ───────────────────────────────────────────────────────────────
// `factor` es cuántas unidades del catálogo hay en una de éste. Una caja que el
// catálogo lleva por tableta trae 30; una tableta suelta de lo que lleva por
// caja es 1 de 30.
export function unidadDeFactor(factor) {
    const k = Number(factor);
    // Sin dato no se supone nada: se elige antes de guardar.
    if (!(k > 0)) return { modo: '', cuantas: '' };
    if (Math.abs(k - 1) < 1e-9) return { modo: 'igual', cuantas: '' };
    return k > 1 ? { modo: 'varias', cuantas: String(+k.toFixed(4)) } : { modo: 'parte', cuantas: String(+(1 / k).toFixed(4)) };
}

/** El factor que dice la pantalla, o `null` si falta el número. */
export function factorDeUnidad({ modo, cuantas }) {
    if (modo === 'igual') return 1;
    if (!modo) return null;
    const n = Number(String(cuantas).replace(',', '.'));
    if (!(n > 1) || n > 10000) return null;
    return modo === 'varias' ? n : 1 / n;
}

export function textoDeUnidad(factor) {
    const u = unidadDeFactor(factor);
    if (!(Number(factor) > 0)) return 'Falta la unidad';
    if (u.modo === 'igual') return 'Misma unidad';
    return u.modo === 'varias' ? `Trae ${u.cuantas} unidades` : `Es 1 de ${u.cuantas}`;
}

export const csvDeProductosPorLigar = (filas) => ({
    headers: ['Producto', 'Código de barras', 'Estado', 'Producto del catálogo', 'Número', 'Laboratorio', 'Unidad', 'Unidades al mes', 'Venta al mes',
        'Última venta', 'Costo', 'Precio', 'Último proveedor', 'Última compra'],
    rows: filas.map((f) => {
        const ligado = f.estado !== 'sin_producto';
        return [f.nombre, f.codigo || '', ESTADOS_DE_LIGA[f.estado]?.label || '', ligado ? f.producto || '' : '', ligado ? f.product_id ?? '' : '', ligado ? f.laboratorio || '' : '',
            ligado && f.product_id ? textoDeUnidad(f.factor) : '', f.unidades_mes, f.venta_mes, f.ultima_venta || '', f.costo ?? '', f.precio ?? '', f.proveedor || '', f.ultima_compra || ''];
    }),
});

/** Quiénes vendieron, y desde y hasta cuándo. Primero quien vendió más recientemente. */
export function vendedoresDelHistorico(filas, texto) {
    const lista = (filas || []).map((v) => {
        const fechas = v.dias.map((d) => d.fecha).sort();
        return { id: v.id, nombre: v.nombre, primera: fechas[0], ultima: fechas[fechas.length - 1] };
    }).sort((a, b) => b.ultima.localeCompare(a.ultima) || a.nombre.localeCompare(b.nombre, 'es'));
    return texto ? filtrar(texto, lista, (v) => [v.nombre], { orden: 'original' }).resultados : lista;
}
