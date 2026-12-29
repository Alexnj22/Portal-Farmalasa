/**
 * Los comprobantes de aguinaldo por sucursal en un PDF (2026-12-18, usuario:
 * «necesito un botón para generar un pdf con los comprobantes por sucursal»).
 *
 * Por cada sucursal: una portada (año, fecha, cuántos tienen boleta, la lista
 * con cargo, fecha de pago y monto, y el total), después UNA hoja por boleta
 * firmada —la imagen ajustada a la hoja carta, o cada página del PDF— con el
 * nombre en el pie, y al final quién no tiene boleta.
 *
 * Aquí sólo el modelo y la definición del documento (pdfmake); bajar los
 * archivos firmados, comprimir las fotos y pasar un PDF a imágenes es del
 * navegador (`plataforma/aguinaldoComprobantesPdf.js`). Papel: sólo negro.
 * Sin salarios: la portada no lleva ninguno, tenga o no el permiso quien lo arma.
 */
import { formatMoney } from './formatNumber';
import { fechaTexto } from './fecha';
import { ordenDeSala } from '../constants/erp';

const fecha = (f) => (f ? fechaTexto(f, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
export const esPdf = (url) => /\.pdf(\?|$)/i.test(String(url || ''));

/**
 * Agrupa las filas (forma de `filaDeInspeccion` + `branch_id`) por sucursal.
 * @param {object[]} filas
 * @param {string|number|'todas'} sucursal  el id, o 'todas'
 * @returns {{ id: string, nombre: string, conBoleta: object[], sinBoleta: object[], total: number }[]}
 */
export function seccionesDeComprobantes(filas, sucursal) {
    const porId = new Map();
    for (const f of filas || []) {
        if (f.estado === 'no_lleva') continue; // no le toca: no es una boleta que falte
        const id = String(f.branch_id ?? 'sin');
        if (sucursal !== 'todas' && id !== String(sucursal)) continue;
        if (!porId.has(id)) porId.set(id, { id, nombre: f.sucursal || 'Sin sucursal', conBoleta: [], sinBoleta: [], total: 0 });
        const s = porId.get(id);
        if (f.boleta?.url) { s.conBoleta.push(f); s.total += Number(f.boleta.monto) || 0; } else s.sinBoleta.push(f);
    }
    const nombre = (x) => String(x.nombre_completo ?? x.nombre ?? '');
    return [...porId.values()]
        .map((s) => ({ ...s, conBoleta: s.conBoleta.sort((a, b) => nombre(a).localeCompare(nombre(b))), sinBoleta: s.sinBoleta.sort((a, b) => nombre(a).localeCompare(nombre(b))) }))
        .sort((a, b) => ordenDeSala(a.nombre) - ordenDeSala(b.nombre));
}

/** Cuántos archivos hay que bajar (para el avance). */
export const archivosDe = (secciones) => secciones.flatMap((s) => s.conBoleta.map((f) => ({ id: String(f.employee_id), url: f.boleta.url })));

// Carta en puntos, márgenes de 36.
const ANCHO = 612 - 72;
const ALTO_UTIL = 792 - 72 - 28; // deja lugar al pie

const celda = (text, extra = {}) => ({ text: String(text ?? ''), fontSize: 9, ...extra });

/**
 * La definición de pdfmake.
 * @param {object} p
 * @param {number} p.anio
 * @param {ReturnType<typeof seccionesDeComprobantes>} p.secciones
 * @param {Map<string, { paginas: { dataUrl: string, ancho: number, alto: number }[], error?: string }>} p.paginas
 *   por employee_id: las imágenes ya listas de su boleta (una por página)
 * @param {Date} [p.ahora]
 * @param {string} [p.titulo]
 */
export function documentoDeComprobantes({ anio, secciones, paginas, ahora = new Date(), titulo = 'Aguinaldo' }) {
    const content = [];
    secciones.forEach((s, i) => {
        const total = s.conBoleta.length + s.sinBoleta.length;
        content.push(
            { text: `${titulo} ${anio}`, fontSize: 18, bold: true, ...(i ? { pageBreak: 'before' } : {}) },
            { text: s.nombre, fontSize: 14, bold: true, margin: [0, 2, 0, 2] },
            { text: `Generado el ${fecha(ahora)} · ${s.conBoleta.length} de ${total} empleados con boleta`, fontSize: 10, margin: [0, 0, 0, 12] },
            {
                table: {
                    headerRows: 1, widths: ['*', '*', 'auto', 'auto'],
                    body: [
                        [celda('Empleado', { bold: true }), celda('Cargo', { bold: true }), celda('Fecha de pago', { bold: true }), celda('Monto', { bold: true, alignment: 'right' })],
                        ...s.conBoleta.map((f) => [celda(f.nombre_completo ?? f.nombre), celda(f.cargo ?? '—'), celda(fecha(f.boleta.fecha_pago)), celda(formatMoney(Number(f.boleta.monto) || 0), { alignment: 'right' })]),
                        [celda('Total', { bold: true }), celda(''), celda(''), celda(formatMoney(s.total), { bold: true, alignment: 'right' })],
                    ],
                },
                layout: 'lightHorizontalLines',
            },
        );
        for (const f of s.conBoleta) {
            const nombre = f.nombre_completo ?? f.nombre;
            const p = paginas.get(String(f.employee_id));
            if (!p?.paginas?.length) {
                content.push({ text: [{ text: `${nombre}: `, bold: true }, p?.error || 'No se pudo abrir la boleta.'], fontSize: 11, pageBreak: 'before' });
                continue;
            }
            p.paginas.forEach((pg, n) => {
                // Ajustada a la hoja sin deformarla.
                const escala = Math.min(ANCHO / pg.ancho, ALTO_UTIL / pg.alto);
                content.push(
                    { image: pg.dataUrl, width: pg.ancho * escala, height: pg.alto * escala, alignment: 'center', pageBreak: 'before' },
                    { text: p.paginas.length > 1 ? `${nombre} · ${s.nombre} · página ${n + 1} de ${p.paginas.length}` : `${nombre} · ${s.nombre}`, fontSize: 9, alignment: 'center', margin: [0, 6, 0, 0] },
                );
            });
        }
        content.push(
            { text: `Sin boleta · ${s.nombre}`, fontSize: 14, bold: true, pageBreak: 'before', margin: [0, 0, 0, 8] },
            s.sinBoleta.length
                ? { table: { headerRows: 1, widths: ['*', '*'], body: [[celda('Empleado', { bold: true }), celda('Cargo', { bold: true })], ...s.sinBoleta.map((f) => [celda(f.nombre_completo ?? f.nombre), celda(f.cargo ?? '—')])] }, layout: 'lightHorizontalLines' }
                : { text: 'Todos tienen su boleta.', fontSize: 10 },
        );
    });
    return {
        pageSize: 'LETTER',
        pageMargins: [36, 36, 36, 36],
        info: { title: `${titulo} ${anio}` },
        defaultStyle: { font: 'Roboto', color: 'black' }, // el papel no tiene tema
        content,
    };
}

const html = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/**
 * La misma hoja en HTML, para la app (que la pasa a PDF con el sistema). Las
 * fotos van por su URL FIRMADA; una boleta en PDF no se puede pintar dentro de
 * un HTML, así que su hoja dice que se abre desde la lista.
 * @param {{ anio: number, secciones: object[], firmadas: Map<string, string|null>, ahora?: Date, titulo?: string }} p
 */
export function htmlDeComprobantes({ anio, secciones, firmadas, ahora = new Date(), titulo = 'Aguinaldo' }) {
    const hoja = 'page-break-before:always;break-before:page';
    const partes = secciones.map((s, i) => {
        const tot = s.conBoleta.length + s.sinBoleta.length;
        const filas = s.conBoleta.map((f) => `<tr><td>${html(f.nombre_completo ?? f.nombre)}</td><td>${html(f.cargo ?? '—')}</td><td>${html(fecha(f.boleta.fecha_pago))}</td><td class="n">${html(formatMoney(Number(f.boleta.monto) || 0))}</td></tr>`).join('');
        const portada = `<section style="${i ? hoja : ''}"><h1>${html(titulo)} ${anio}</h1><h2>${html(s.nombre)}</h2>`
            + `<p>Generado el ${html(fecha(ahora))} · ${s.conBoleta.length} de ${tot} empleados con boleta</p>`
            + `<table><thead><tr><th>Empleado</th><th>Cargo</th><th>Fecha de pago</th><th class="n">Monto</th></tr></thead><tbody>${filas}`
            + `<tr><th>Total</th><td></td><td></td><th class="n">${html(formatMoney(s.total))}</th></tr></tbody></table></section>`;
        const boletas = s.conBoleta.map((f) => {
            const nombre = `${html(f.nombre_completo ?? f.nombre)} · ${html(s.nombre)}`;
            const url = firmadas.get(String(f.employee_id));
            const cuerpo = esPdf(f.boleta.url)
                ? '<p>Esta boleta es un PDF: ábrela desde la lista.</p>'
                : url ? `<img src="${html(url)}" alt="">` : '<p>No se pudo abrir la boleta. Ábrela desde la lista.</p>';
            return `<section class="boleta" style="${hoja}">${cuerpo}<p class="pie">${nombre}</p></section>`;
        }).join('');
        const sin = `<section style="${hoja}"><h2>Sin boleta · ${html(s.nombre)}</h2>`
            + (s.sinBoleta.length ? `<table><thead><tr><th>Empleado</th><th>Cargo</th></tr></thead><tbody>${s.sinBoleta.map((f) => `<tr><td>${html(f.nombre_completo ?? f.nombre)}</td><td>${html(f.cargo ?? '—')}</td></tr>`).join('')}</tbody></table>` : '<p>Todos tienen su boleta.</p>')
            + '</section>';
        return portada + boletas + sin;
    }).join('');
    return `<!doctype html><html><head><meta charset="utf-8"><title>${html(titulo)} ${anio}</title><style>
@page{size:letter;margin:0.5in}body{font-family:-apple-system,system-ui,sans-serif;color:#000;margin:0}h1{font-size:20px;margin:0}h2{font-size:16px;margin:4px 0}p{font-size:12px;margin:0 0 12px}
table{width:100%;border-collapse:collapse;font-size:11px}th,td{border-bottom:1px solid #000;padding:5px 4px;text-align:left}.n{text-align:right}
.boleta{display:flex;flex-direction:column;align-items:center;height:9.6in}.boleta img{max-width:100%;max-height:9.2in;object-fit:contain}.pie{font-size:10px;margin-top:6px;text-align:center}
</style></head><body>${partes}</body></html>`;
}
