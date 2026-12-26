// El papel de un conteo en HTML, para el teléfono (`expo-print` → AirPrint o
// compartir PDF): la hoja para contar (ciega si el conteo lo es), el reporte
// de resultados y la hoja de ajuste partida en faltantes y sobrantes. El
// contenido sale de `conteoPapel` —el mismo del PDF del portal—; cambia la
// letra, no los números. Papel: sólo negro, sin fondos.
import { fechaTexto } from './fecha';
import { formatMoney } from './formatNumber';
import { loteDelRenglon } from './revisionConteo';
import { cifrasDelConteo, textoDeMontos } from './conteoDeInventario';
import {
    FUENTE_LABEL, SCOPE_LABEL, avisoDeConteoParcial, esAjuste, esSimple, firmasDelReporte, ordenarParaDigitar, ordenarRenglonesDeConteo, reporteEnOrden,
    totalesDelConteo, valorAjuste,
} from './conteoPapel';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const n = (v) => (v === null || v === undefined ? '—' : String(v));

const ESTILO = `<style>
@page { margin: 24pt; }
body { font-family: -apple-system, Helvetica, Arial, sans-serif; color: black; font-size: 8.5pt; }
.cab { display: flex; justify-content: space-between; border-bottom: 1.5pt solid black; padding-bottom: 4pt; margin-bottom: 6pt; }
.der { text-align: right; } h1 { font-size: 12pt; margin: 0; } h2 { font-size: 10pt; margin: 10pt 0 4pt; }
table { width: 100%; border-collapse: collapse; }
th { text-align: left; font-size: 7.5pt; border-bottom: 1pt solid black; padding: 2pt; }
td { border-bottom: 0.5pt solid black; padding: 3pt 2pt; vertical-align: top; }
td.n { text-align: right; font-variant-numeric: tabular-nums; } td.caja { width: 40pt; }
.lab { font-weight: 700; padding-top: 6pt; border-bottom: 1pt solid black; }
.rx { font-size: 6pt; border: 0.75pt solid black; padding: 0 2pt; } .nota { margin-top: 6pt; font-weight: 700; }
.pie { margin-top: 18pt; display: flex; gap: 40pt; } .pie div { flex: 1; border-top: 1pt solid black; padding-top: 3pt; font-size: 8pt; }
</style>`;

function cabecera(conteo, subtitulo) {
    return `<div class="cab"><div><h1>CONTEO DE INVENTARIO</h1><div>${esc(subtitulo)}</div></div>
<div class="der"><b>${esc(conteo?.branches?.name || 'Sucursal')}</b><br/>Alcance: ${esc(SCOPE_LABEL[conteo?.scope_type] || conteo?.scope_type || '')}
${esSimple(conteo) ? '<br/>Detalle: solo cantidades' : ''}${FUENTE_LABEL[conteo?.fuente_sistema] ? `<br/>${esc(FUENTE_LABEL[conteo.fuente_sistema])}` : ''}
<br/>${esc(fechaTexto(conteo?.created_at, { day: '2-digit', month: 'long', year: 'numeric' }))}</div></div>`;
}

const producto = (i) => `${esc(i.product_nombre)}${i.es_antibiotico ? ' <span class="rx">BAJO RECETA</span>' : ''}`;
const vence = (i) => (i.fecha_vencimiento ? esc(fechaTexto(i.fecha_vencimiento, { month: 'short', year: '2-digit' })) : '—');

/**
 * La hoja compacta: DOS productos por renglón, página apaisada y sin la columna
 * «Nota» —la única que no hace falta para contar—, como la del portal
 * (`printHojaConteo` con `compacta`). Los pares se arman DENTRO de cada
 * laboratorio, nunca cruzándolo: si no, la banda mentiría sobre media fila.
 */
function hojaCompactaHtml(conteo, items, { ciego, simple }) {
    const una = simple
        ? ['Producto', 'Presentación', ...(ciego ? [] : ['Sistema']), 'Físico']
        : ['Producto', 'Lote', 'Vence', ...(ciego ? [] : ['Sistema']), 'Físico'];
    const cols = [...una, ...una];
    const celdasDe = (i) => {
        if (!i) return una.map(() => '<td></td>').join('');
        const c = simple ? [producto(i), esc(i.presentacion || '—')] : [producto(i), esc(i.lote || '—'), vence(i)];
        if (!ciego) c.push(`<span>${n(i.sistema_cantidad)}</span>`);
        return `${c.map((x, k) => `<td${k === c.length - 1 && !ciego ? ' class="n"' : ''}>${x}</td>`).join('')}<td class="caja"></td>`;
    };
    const porLab = [];
    for (const i of ordenarRenglonesDeConteo(items)) {
        const ult = porLab[porLab.length - 1];
        if (ult && ult.lab === i.laboratorio_nombre) ult.items.push(i);
        else porLab.push({ lab: i.laboratorio_nombre, items: [i] });
    }
    const filas = porLab.map(({ lab, items: its }) => {
        let html = `<tr><td class="lab" colspan="${cols.length}">${esc(lab || 'Sin laboratorio')}</td></tr>`;
        for (let k = 0; k < its.length; k += 2) html += `<tr>${celdasDe(its[k])}${celdasDe(its[k + 1])}</tr>`;
        return html;
    }).join('');
    const estilo = ESTILO.replace('@page { margin: 24pt; }', '@page { size: letter landscape; margin: 20pt; }');
    return `<!doctype html><html><head><meta charset="utf-8"/>${estilo}</head><body>${cabecera(conteo, ciego ? 'Hoja compacta para contar (sin existencia del sistema)' : 'Hoja compacta para contar')}
<table><thead><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${filas}</tbody></table>
<div class="pie"><div>Contó</div><div>Revisó</div></div></body></html>`;
}

/** La hoja para contar a mano: con «Sistema» sólo si el conteo no es ciego. */
export function hojaDeConteoHtml(conteo, items = [], { ciego = false, compacta = false } = {}) {
    const simple = esSimple(conteo);
    if (compacta) return hojaCompactaHtml(conteo, items, { ciego, simple });
    const cols = simple
        ? ['Producto', 'Presentación', ...(ciego ? [] : ['Sistema']), 'Físico', 'Nota']
        : ['Producto', 'Lote', 'Vence', ...(ciego ? [] : ['Sistema']), 'Físico', 'Nota'];
    let lab = null;
    const filas = ordenarRenglonesDeConteo(items).map(i => {
        const banda = i.laboratorio_nombre !== lab ? `<tr><td class="lab" colspan="${cols.length}">${esc((lab = i.laboratorio_nombre) || 'Sin laboratorio')}</td></tr>` : '';
        const celdas = simple
            ? [producto(i), esc(i.presentacion || '—')]
            : [producto(i), esc(i.lote || '—'), vence(i)];
        if (!ciego) celdas.push(`<span>${n(i.sistema_cantidad)}</span>`);
        return `${banda}<tr>${celdas.map((c, k) => `<td${k === celdas.length - 1 && !ciego ? ' class="n"' : ''}>${c}</td>`).join('')}<td class="caja"></td><td class="caja"></td></tr>`;
    }).join('');
    return `<!doctype html><html><head><meta charset="utf-8"/>${ESTILO}</head><body>${cabecera(conteo, ciego ? 'Hoja para contar (sin existencia del sistema)' : 'Hoja para contar')}
<table><thead><tr>${cols.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${filas}</tbody></table>
<div class="pie"><div>Contó</div><div>Revisó</div></div></body></html>`;
}

/** El reporte de resultados: sistema, físico, diferencia y valor, con los totales. */
export function resultadosDeConteoHtml(conteo, items = []) {
    const simple = esSimple(conteo);
    const t = totalesDelConteo(items);
    // Por producto (2026-11-07): lo que sólo cambió de lote va aparte.
    const k = cifrasDelConteo(conteo);
    const montos = textoDeMontos(conteo, formatMoney);
    const filas = ordenarRenglonesDeConteo(items).map(i => `<tr><td>${producto(i)}</td><td>${esc(simple ? (i.presentacion || '—') : (i.lote || '—'))}</td>
<td class="n">${n(i.sistema_cantidad)}</td><td class="n">${i.estado_item === 'PENDIENTE' ? 'sin contar' : n(i.fisico_cantidad)}</td>
<td class="n">${n(i.diferencia)}</td><td class="n">${valorAjuste(i) != null && i.diferencia ? esc(formatMoney(valorAjuste(i))) : ''}</td><td>${esc(i.nota || '')}</td></tr>`).join('');
    const aviso = avisoDeConteoParcial(conteo);
    return `<!doctype html><html><head><meta charset="utf-8"/>${ESTILO}</head><body>${cabecera(conteo, 'Resultados del conteo')}
<table><thead><tr><th>Producto</th><th>${simple ? 'Presentación' : 'Lote'}</th><th>Sistema</th><th>Físico</th><th>Dif.</th><th>Valor</th><th>Nota</th></tr></thead><tbody>${filas}</tbody></table>
<p class="nota">${t.items} ítems · ${k.porProducto ? `${k.conDiferencia} producto(s) con diferencia` : `${t.conDiferencia} con diferencia`}${k.renglonesReacomodo > 0 ? ` · ${k.renglonesReacomodo} producto(s) sólo cambian de lote` : ''} · ${t.noUbicados} no ubicados · ${t.sinContar} sin contar${montos ? ` · ${esc(montos)}` : ''}</p>
${aviso ? `<p class="nota">${esc(aviso)}</p>` : ''}<div class="pie"><div>Contó</div><div>Aprobó</div></div></body></html>`;
}

/** La hoja de ajuste: faltantes y sobrantes por separado, por código. */
export function ajusteDeConteoHtml(conteo, items = []) {
    const simple = esSimple(conteo);
    const ajustes = ordenarParaDigitar(items.filter(esAjuste));
    const seccion = (titulo, lista) => (lista.length ? `<h2>${titulo} · ${lista.length}</h2><table><thead><tr><th>Código</th><th>Producto</th><th>Presentación</th>
${simple ? '' : '<th>Lote</th><th>Vence</th>'}<th>Sistema</th><th>Físico</th><th>Ajuste</th><th>Valor</th></tr></thead><tbody>
${lista.map(i => `<tr><td>${esc(i.erp_product_id)}</td><td>${producto(i)}</td><td>${esc(i.presentacion || '—')}${i.is_vencidos ? ' · ÁREA VENCIDOS' : ''}${i.es_agregado_manual ? (simple ? ' · ALTA' : ' · ALTA DE LOTE') : ''}</td>
${simple ? '' : `<td>${esc(i.lote || '—')}</td><td>${vence(i)}</td>`}<td class="n">${n(i.sistema_cantidad)}</td><td class="n">${n(i.fisico_cantidad)}</td><td class="n"><b>${n(i.diferencia)}</b></td>
<td class="n">${valorAjuste(i) != null ? esc(formatMoney(valorAjuste(i))) : ''}</td></tr>`).join('')}</tbody></table>` : '');
    const cuerpo = ajustes.length
        ? seccion('FALTANTES (salida)', ajustes.filter(i => i.diferencia < 0)) + seccion('SOBRANTES (entrada)', ajustes.filter(i => i.diferencia > 0))
        : '<p class="nota">Este conteo no arrojó diferencias: no hay ajuste que aplicar.</p>';
    return `<!doctype html><html><head><meta charset="utf-8"/>${ESTILO}</head><body><div class="cab"><div><h1>AJUSTE DE INVENTARIO</h1><div>Para aplicar en la caja. El portal no cambia las existencias.</div></div>
<div class="der"><b>${esc(conteo?.branches?.name || 'Sucursal')}</b></div></div>${cuerpo}<div class="pie"><div>Aplicó</div><div>Revisó</div></div></body></html>`;
}

/** El reporte completo: quién contó, zonas, precios y motivos. El mismo del PDF del portal. */
export function reporteDeConteoHtml(r) {
    const { conDiferencia, iguales } = reporteEnOrden(r);
    const c = r.conteo;
    const conValor = c.faltante != null;
    // Un conteo hecho en la lista no tiene zonas: la columna saldría vacía.
    const conZona = (r.productos ?? []).some((p) => p.zonas);
    const tabla = (filas, conMotivo) => `<table><thead><tr><th>Producto</th>${conZona ? '<th>Zona</th>' : ''}<th>Sistema</th><th>Físico</th><th>Dif.</th>${conMotivo ? `${conValor ? '<th>Valor</th>' : ''}<th>Motivo</th>` : ''}<th>Contó</th></tr></thead><tbody>
${filas.map((p) => `<tr><td><b>${esc(p.producto)}</b><br/>${esc([loteDelRenglon(p), p.vencidos ? 'Área de vencidos' : null, p.precios].filter(Boolean).join(' · '))}</td>${conZona ? `<td>${esc(p.zonas)}</td>` : ''}
<td class="n">${n(p.existencia)}</td><td class="n">${n(p.contado)}</td><td class="n"><b>${n(p.diferencia)}</b></td>${conMotivo ? `${conValor ? `<td class="n">${p.valor != null ? esc(formatMoney(p.valor)) : ''}</td>` : ''}<td>${esc([p.motivo, p.motivo_nota].filter(Boolean).join('. '))}</td>` : ''}
<td>${esc([p.conto, p.reconto ? `Recontó ${p.reconto}` : null].filter(Boolean).join('. '))}</td></tr>`).join('')}</tbody></table>`;
    const estilo = ESTILO.replace('@page { margin: 24pt; }', '@page { size: letter landscape; margin: 24pt; } tr { page-break-inside: avoid; } h2 { page-break-after: avoid; }');
    const dato = (k, v) => `<div><b>${esc(k)}:</b> ${esc(v)}</div>`;
    return `<!doctype html><html><head><meta charset="utf-8"/>${estilo}</head><body><h1>Reporte del conteo</h1><div>${esc(c.sucursal)}</div><br/>
${firmasDelReporte(r).map(([k, v]) => dato(k, v)).join('')}${c.nota ? dato('Nota', c.nota) : ''}${conValor ? dato('Faltante', formatMoney(c.faltante)) + dato('Sobrante', formatMoney(c.sobrante)) : ''}
${(r.zonas ?? []).length ? `<h2>Zonas</h2>${r.zonas.map((z) => dato(z.nombre, z.personas || 'Sin personas')).join('')}` : ''}
<h2>Con diferencia: ${conDiferencia.length}</h2>${conDiferencia.length ? tabla(conDiferencia, true) : ''}<h2>Cuadraron: ${iguales.length}</h2>${iguales.length ? tabla(iguales, false) : ''}
<div class="pie"><div>Contado por</div><div>Aprobado por</div></div></body></html>`;
}
