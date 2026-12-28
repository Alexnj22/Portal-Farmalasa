// Las descargas del histórico de sólo consulta.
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
