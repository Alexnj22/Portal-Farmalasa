// El histórico de sólo consulta: sus descargas y las cuentas de Mín/Máx.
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

/** Qué decir de una fila de Mín/Máx, o `null`. */
export function notaDeMinMax(f) {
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
