/**
 * La lista impresa de boletas de aguinaldo — la MISMA hoja en el portal y en
 * la app. Papel: sólo negro, sin fondos ni tokens del tema.
 */
import { formatMoney } from './formatNumber';
import { fechaTexto } from './fecha';

const html = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fecha = (f) => (f ? fechaTexto(f, { day: 'numeric', month: 'short', year: 'numeric' }) : '');

/**
 * @param {{ anio: number, filas: Array<{ nombre: string, sucursal: string, monto: number, fecha_pago?: string }>, conBoleta: number, total: number }} p
 * @returns {string} documento HTML completo
 */
export function documentoDeAguinaldo({ anio, filas, conBoleta, total }) {
    const cuerpo = (filas || []).map((f) => `<tr><td>${html(f.nombre)}</td><td>${html(f.sucursal)}</td><td class="n">${html(formatMoney(Number(f.monto)))}</td><td>${html(fecha(f.fecha_pago))}</td></tr>`).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>Aguinaldo ${anio}</title><style>
body{font-family:-apple-system,system-ui,sans-serif;color:#000;margin:24px}h1{font-size:18px;margin:0 0 4px}p{margin:0 0 16px;font-size:12px}
table{width:100%;border-collapse:collapse;font-size:12px}th,td{border-bottom:1px solid #000;padding:6px 4px;text-align:left}.n{text-align:right;font-variant-numeric:tabular-nums}
</style></head><body><h1>Boletas de aguinaldo ${anio}</h1><p>${conBoleta} de ${total} empleados activos con boleta firmada.</p>
<table><thead><tr><th>Empleado</th><th>Sucursal</th><th class="n">Monto</th><th>Fecha de pago</th></tr></thead><tbody>${cuerpo}</tbody></table></body></html>`;
}
