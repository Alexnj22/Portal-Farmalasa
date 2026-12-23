/**
 * La lista impresa de aguinaldo — la MISMA hoja en el portal y en la app.
 * Lleva lo calculado y lo de la boleta lado a lado, como la pantalla.
 * Papel: sólo negro, sin fondos ni tokens del tema.
 */
import { formatMoney } from './formatNumber';
import { fechaTexto } from './fecha';

const html = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fecha = (f) => (f ? fechaTexto(f, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const dinero = (v) => (v == null ? '' : formatMoney(Number(v)));
const ESTADO = { falta: 'Falta', coincide: 'Coincide', difiere: 'No coincide', no_lleva: 'No lleva' };

/**
 * @param {{ anio: number, filas: object[], conBoleta: number, total: number, corte?: string, conSalario?: boolean, titulo?: string, conPeriodo?: boolean }} p
 *   `filas` en la forma de `filaDeInspeccion` (utils/aguinaldoComparar).
 * @returns {string} documento HTML completo
 */
export function documentoDeAguinaldo({ anio, filas, conBoleta, total, corte = null, conSalario = true, titulo = 'Aguinaldo', conPeriodo = false }) {
    const cuerpo = (filas || []).map((f) => {
        const dif = f.estado === 'no_lleva' ? `. ${f.motivo ?? ''}` : f.diferencias?.length ? ` (${f.diferencias.map((d) => d.texto.toLowerCase()).join(', ')})` : '';
        return `<tr><td>${html(f.nombre_completo ?? f.nombre)}</td><td>${html(f.sucursal)}</td><td>${html(fecha(f.fecha_ingreso))}</td>`
            + (conPeriodo ? `<td>${html(f.periodo)}</td>` : `<td>${html(f.antiguedad)}</td><td>${html(f.rango)}</td>`)
            + (conSalario ? `<td class="n">${html(dinero(f.salario_mensual))}</td><td class="n">${html(dinero(f.salario_diario))}</td>` : '')
            + `<td class="n">${html(dinero(f.calculado))}</td>`
            + `<td class="n">${html(dinero(f.boleta?.monto))}</td><td>${html(ESTADO[f.estado] ?? '')}${html(dif)}</td></tr>`;
    }).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>${html(titulo)} ${anio}</title><style>
@page{size:landscape}body{font-family:-apple-system,system-ui,sans-serif;color:#000;margin:24px}h1{font-size:18px;margin:0 0 4px}p{margin:0 0 16px;font-size:12px}
table{width:100%;border-collapse:collapse;font-size:11px}th,td{border-bottom:1px solid #000;padding:5px 4px;text-align:left;vertical-align:top}.n{text-align:right;font-variant-numeric:tabular-nums}
</style></head><body><h1>${html(titulo)} ${anio}</h1><p>${conBoleta} de ${total} empleados activos con boleta firmada.${corte ? ` ${conPeriodo ? 'Días' : 'Antigüedad'} al ${html(fecha(corte))}.` : ''}</p>
<table><thead><tr><th>Empleado</th><th>Sucursal</th><th>Ingreso</th>${conPeriodo ? '<th>Días</th>' : '<th>Antigüedad</th><th>Rango</th>'}${conSalario ? '<th class="n">Salario mensual</th><th class="n">Salario diario</th>' : ''}<th class="n">Calculado</th><th class="n">Boleta</th><th>Estado</th></tr></thead><tbody>${cuerpo}</tbody></table></body></html>`;
}
