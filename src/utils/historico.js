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
