// El papel del informe de trazabilidad (2026-12-02): carta, vertical.
//
// Copia la forma del informe que el usuario aprobó a mano (DICLO K, 2026-11-17):
// 1 datos · 2 recepción · 3 ubicación y movimientos (o el registro del erróneo)
// · 4 bitácora con resumen y día por día · 5 conclusión. **Sin firmas** — el
// usuario las pidió quitar.
//
// Ningún significado depende de un fondo (ver `bitacoraPapel.js`): Chrome no
// imprime fondos por defecto. El morado va en texto y en REGLAS, que siempre
// salen; el tinte de los títulos se pide con `print-color-adjust` y, si no
// sale, el papel se lee igual. Función pura: devuelve HTML.
import { EMPRESA } from '../constants/empresa';
import { fechaNumerica } from './fecha';
import { hora12 } from './hora';
import { formatMoney } from './formatNumber';
import {
    cantidadConPresentacion, nitConGuiones, nombreDeEmpresa, nombreDelDocumento, nombrePropio, nrcConGuion,
} from './trazabilidad';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fila = (k, v) => `<tr><td>${esc(k)}</td><td>${v === null || v === undefined || v === '' ? '—' : v}</td></tr>`;
const MORADO = '#95199a';

const CSS = `
@page { size: letter; margin: 16mm 14mm 16mm 14mm; }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { font-family: -apple-system, "Helvetica Neue", Arial, sans-serif; color:#1d1d1f; font-size:10pt; margin:0; }
header { display:flex; justify-content:space-between; align-items:flex-end; border-bottom:2px solid ${MORADO}; padding-bottom:8px; margin-bottom:14px; }
header img { height:34px; }
header .empresa { font-weight:800; color:${MORADO}; font-size:12pt; }
header .meta { text-align:right; font-size:9pt; color:#555; }
h1 { font-size:16pt; margin:0 0 2px; color:${MORADO}; }
.sub { color:#555; margin:0 0 14px; }
h2 { font-size:11.5pt; margin:12px 0 5px; padding:4px 8px; background:#f3e8f4; color:#6b1170; border-left:4px solid ${MORADO}; }
table { width:100%; border-collapse:collapse; }
.kv td { padding:2.5px 8px; border-bottom:1px solid #e3e3e3; vertical-align:top; }
.kv td:first-child { width:34%; color:#555; }
.kv td:last-child { font-weight:600; }
.grid th { color:#6b1170; font-weight:700; font-size:9pt; padding:5px 6px; text-align:left; border-bottom:1.5pt solid ${MORADO}; }
.grid td { padding:3.5px 6px; border-bottom:1px solid #e6e6e6; font-size:9pt; }
.grid .n { text-align:right; font-variant-numeric:tabular-nums; }
.grid .ok { color:#2e7d32; font-weight:600; }
.grid .mal { color:#b3261e; font-weight:700; }
.grid tr.nota td { color:#777; font-style:italic; }
.grid tr.falta td { color:#b3261e; }
thead { display:table-header-group; }
tr { page-break-inside:avoid; }
.resumen { display:flex; gap:8px; margin:6px 0 4px; }
.resumen div { flex:1; border:1px solid #e0d0e2; border-radius:6px; padding:6px 8px; }
.resumen b { display:block; font-size:13pt; color:#6b1170; }
.resumen span { font-size:8.5pt; color:#555; }
.obs { font-size:9.5pt; margin:4px 0; padding-left:16px; }
.obs li { margin:3px 0; }
.pie { font-size:8.5pt; color:#555; margin:4px 0 0; }
footer { margin-top:16px; font-size:8pt; color:#888; text-align:center; }
`;

function seccionMovimientos(r) {
    const filas = [];
    const ingreso = r.recepcion?.fecha || r.desde;
    filas.push([fechaNumerica(ingreso), `Ingreso por compra (${esc(nombreDeEmpresa(r.documento?.emisor_nombre || r.recepcion?.proveedor || ''))})`, esc(r.sucursal), esc(cantidadRecibida(r))]);
    for (const x of r.repartos) {
        filas.push([fechaNumerica(x.enviado_at), `Reparto a sucursal${x.traslado ? ` (n.º ${esc(x.traslado)})` : ''}`, esc(x.sucursal), esc(cantidadConPresentacion(x.paquetes, '', x.unidad))]);
    }
    for (const t of r.traslados) {
        filas.push([fechaNumerica(t.fecha), `Traslado n.º ${esc(t.traslado)}`, esc(t.destino || `Sucursal ${t.destino_erp}`), esc(cantidadConPresentacion(t.cantidad, t.presentacion, t.unidad))]);
    }
    for (const v of r.ventas) {
        filas.push([fechaNumerica(v.fecha), 'Venta', esc(v.sucursal), esc(cantidadConPresentacion(v.cantidad, v.presentacion))]);
    }
    filas.sort((a, b) => a[0].split('/').reverse().join('').localeCompare(b[0].split('/').reverse().join('')));
    if (!r.repartos.length && !r.traslados.length && !r.ventas.length) {
        filas.push([`${fechaNumerica(ingreso, { anio: false })} al ${fechaNumerica(r.hoy)}`, 'Sin traslados a sucursales ni ventas', esc(r.sucursal), '—']);
    }
    if (r.existencia.length) {
        for (const e of r.existencia) {
            filas.push([fechaNumerica(r.hoy), `Existencia actual${e.vencidos ? ' (vencidos)' : ''}`, esc(e.sucursal), esc(cantidadConPresentacion(e.cantidad, e.presentacion, e.factor))]);
        }
    } else {
        filas.push([fechaNumerica(r.hoy), 'Existencia actual', '—', '0']);
    }
    const nota = r.traslados.length
        ? '<p class="pie">Los traslados son del producto: el sistema no guarda el lote de cada traslado.</p>'
        : (!r.repartos.length && !r.ventas.length && r.existencia.length
            ? `<p class="pie">El producto no ha salido de ${esc(r.sucursal)} desde su ingreso. Toda su permanencia está cubierta por la bitácora de la sección 4.</p>`
            : '');
    return `
<h2>3. Ubicación y movimientos</h2>
<table class="grid">
<thead><tr><th>Fecha</th><th>Movimiento</th><th>Lugar</th><th class="n">Cantidad</th></tr></thead>
<tbody>${filas.map((f) => `<tr><td>${f[0]}</td><td>${f[1]}</td><td>${f[2]}</td><td class="n">${f[3]}</td></tr>`).join('')}</tbody></table>${nota}`;
}

function seccionErroneo(r) {
    const e = r.erroneo;
    const u = Number(e.unidades) || 1;
    const unidades = `${u} ${u === 1 ? 'unidad' : 'unidades'}`;
    const filas = [
        [fechaNumerica(r.documento?.fecha_emision || r.desde), `Llega con la compra a ${esc(nombreDeEmpresa(r.documento?.emisor_nombre || ''))}`, esc(r.sucursal), unidades],
        [fechaNumerica(e.marcado_at), 'Ingreso a inventario como producto erróneo', esc(r.sucursal), unidades],
    ];
    if (e.en_vencidos_at) filas.push([fechaNumerica(e.en_vencidos_at), `Traslado a vencidos y devoluciones${e.traslado ? ` (n.º ${esc(e.traslado)})` : ''}`, `${esc(r.sucursal)} · vencidos`, unidades]);
    if (e.nota_credito) filas.push([fechaNumerica(e.nota_credito.fecha), `Nota de crédito ${esc(e.nota_credito.numero)}`, '—', formatMoney(e.nota_credito.total)]);
    if (e.estado === 'en_vencidos') {
        filas.push([`${fechaNumerica(e.en_vencidos_at || e.marcado_at, { anio: false })} al ${fechaNumerica(r.hoy)}`, 'Sin ventas ni traslados a sucursales', `${esc(r.sucursal)} · vencidos`, '—']);
        filas.push([fechaNumerica(r.hoy), 'Existencia actual', `${esc(r.sucursal)} · vencidos`, unidades]);
    }
    return `
<h2>3. Producto erróneo: registro y resguardo</h2>
<table class="kv">
${fila('Marcado como producto erróneo', `${fechaNumerica(e.marcado_at)}, ${hora12(e.marcado_at)}${e.marcado_por ? `, por ${esc(nombrePropio(e.marcado_por))}` : ''}, al cargar la compra`)}
${fila('Motivo', esc(e.motivo || e.nota || 'No se anotó el motivo'))}
${fila('Destino', e.en_vencidos_at ? `Área de vencidos y devoluciones de ${esc(r.sucursal)}${e.traslado ? ` (traslado n.º ${esc(e.traslado)})` : ''}` : esc(r.sucursal))}
${fila('Nota de crédito del proveedor', e.nota_credito ? `${esc(e.nota_credito.numero)} · ${fechaNumerica(e.nota_credito.fecha)} · ${formatMoney(e.nota_credito.total)}` : 'Pendiente')}
</table>
<table class="grid" style="margin-top:8px">
<thead><tr><th>Fecha</th><th>Movimiento</th><th>Lugar</th><th class="n">Cantidad</th></tr></thead>
<tbody>${filas.map((f) => `<tr><td>${f[0]}</td><td>${f[1]}</td><td>${f[2]}</td><td class="n">${f[3]}</td></tr>`).join('')}</tbody></table>
<p class="pie">El producto no estuvo disponible para la venta. Su permanencia está cubierta por la bitácora de la sección 4.</p>`;
}

function cantidadRecibida(r) {
    if (r.erroneo) {
        const u = Number(r.erroneo.unidades) || 1;
        return `${u} ${u === 1 ? 'unidad' : 'unidades'}`;
    }
    const linea = r.renglonCarga?.linea;
    if (linea?.cant && r.renglonCarga?.presentacion_nombre) {
        const unidades = Number(r.item?.cantidad);
        return `${linea.cant} ${r.renglonCarga.presentacion_nombre.toLowerCase()}${unidades ? ` · ${unidades} unidades` : ''}`;
    }
    return r.item?.cantidad != null ? `${Number(r.item.cantidad)} unidades` : '—';
}

function costo(r) {
    if (r.erroneo) {
        return `${formatMoney(r.erroneo.costo_unitario)} la unidad, sin IVA${r.descuentoPct ? ` (descuento ${r.descuentoPct} %)` : ''}`;
    }
    const linea = r.renglonCarga?.linea;
    if (linea?.compra && r.renglonCarga?.presentacion_nombre) {
        return `${formatMoney(linea.compra)} por ${r.renglonCarga.presentacion_nombre.toLowerCase()}, sin IVA${r.descuentoPct ? ` (descuento ${r.descuentoPct} %)` : ''}`;
    }
    return r.item?.precio_unitario != null ? `${formatMoney(r.item.precio_unitario)} por unidad, sin IVA` : '—';
}

function seccionBitacora(r) {
    if (!r.area || !r.bitacora) {
        return `<h2>4. Bitácora de temperatura y humedad</h2><p class="pie">La sucursal no tiene áreas de bitácora con temperatura.</p>`;
    }
    const a = r.area;
    const s = r.bitacora.resumen;
    const humedad = a.mide_humedad;
    const filas = r.bitacora.filas.map((f) => {
        if (f.tipo === 'nota') return `<tr class="nota${f.falta ? ' falta' : ''}"><td>${esc(f.rotulo)}</td><td colspan="${humedad ? 6 : 5}">${esc(f.texto)}</td></tr>`;
        return `<tr><td>${esc(f.rotulo)}</td><td>${esc(f.franja)}</td><td>${esc(f.hora)}${f.tarde ? ' *' : ''}</td><td class="n">${f.temperatura === null ? '—' : `${f.temperatura.toFixed(1)} °C`}</td>${humedad ? `<td class="n">${f.humedad === null ? '—' : `${f.humedad} %`}</td>` : ''}<td class="${f.fuera ? 'mal' : 'ok'}">${f.fuera ? '▲ Fuera' : 'Dentro'}</td><td>${esc(f.por)}</td></tr>`;
    }).join('\n');
    const calibracion = a.calibrado_el || a.calibrado_hasta
        ? fila('Calibración', `${a.calibrado_el ? `Calibrado el ${fechaNumerica(a.calibrado_el)}` : ''}${a.calibrado_el && a.calibrado_hasta ? ' · ' : ''}${a.calibrado_hasta ? `vigente hasta ${fechaNumerica(a.calibrado_hasta)}` : ''}`)
        : '';
    const hayTarde = r.bitacora.filas.some((f) => f.tarde);
    return `
<h2>4. Bitácora de temperatura${humedad ? ' y humedad' : ''} · Área ${esc(a.nombre)}</h2>
<table class="kv">
${fila('Instrumento', esc(a.instrumento || 'No indicado'))}
${calibracion}
${fila('Límite de temperatura', esc(r.limite))}
${fila('Horario de lectura', esc(r.horarioDeLectura))}
${fila('Período', `${fechaNumerica(r.desde)} al ${fechaNumerica(r.hoy)}`)}
</table>
<div class="resumen">
  <div><b>${s.lecturas}</b><span>lecturas registradas</span></div>
  <div><b>${s.fuera}</b><span>fuera de rango</span></div>
  <div><b>${s.tMin ?? '—'} – ${s.tMax ?? '—'} °C</b><span>mínima – máxima</span></div>
  <div><b>${s.tProm ?? '—'} °C</b><span>promedio</span></div>
  ${humedad ? `<div><b>${s.hMin ?? '—'} – ${s.hMax ?? '—'} %</b><span>humedad relativa</span></div>` : ''}
</div>
<table class="grid" style="margin-top:8px">
<thead><tr><th>Día</th><th>Franja</th><th>Hora</th><th class="n">Temp.</th>${humedad ? '<th class="n">Humedad</th>' : ''}<th>Rango</th><th>Registró</th></tr></thead>
<tbody>
${filas}
</tbody></table>
${hayTarde ? '<p class="pie">* Lectura anotada fuera de su horario.</p>' : ''}`;
}

/**
 * El HTML imprimible del informe.
 * @param {object} r lo que devuelve `armarInforme`
 * @param {{ logo?: {dataUrl:string}|null }} [op]
 */
export function htmlDelInforme(r, { logo = null } = {}) {
    if (!r) return '';
    const doc = r.documento;
    const marca = logo?.dataUrl
        ? `<img src="${logo.dataUrl}" alt="${esc(EMPRESA.razonSocial)}">`
        : `<div class="empresa">${esc(EMPRESA.razonSocial)}</div>`;
    const sub = [
        r.lote ? `Lote <b>${esc(r.lote)}</b>` : 'Lote sin número',
        r.vence ? `Vence <b>${fechaNumerica(r.vence)}</b>` : null,
        r.erroneo ? 'Producto erróneo de proveedor' : null,
        esc(r.sucursal),
    ].filter(Boolean).join(' · ');

    const datos = r.erroneo ? `
${fila('Producto recibido', esc(r.descripcionProveedor || r.nombreProducto))}
${fila('Código del proveedor', esc(r.codigoProveedor))}
${fila('Registro en inventario', `PRODUCTO ERRÓNEO DE PROVEEDOR (código interno ${esc(r.productoId)})`)}
${fila('Lote', esc(r.lote))}
${fila('Vencimiento', r.vence ? `${fechaNumerica(r.vence)}${r.venceDeFactura ? ' (según factura del proveedor)' : ''}` : '')}
${r.area ? fila('Condición de almacenamiento', esc(`${r.limite} (límite del área ${r.area.nombre})`)) : ''}` : `
${fila('Producto', esc(r.nombreCatalogo || r.nombreProducto))}
${fila('Código interno', esc(r.productoId))}
${r.descripcionProveedor ? fila('Descripción del proveedor', `${esc(r.descripcionProveedor)}${r.codigoProveedor ? ` · código ${esc(r.codigoProveedor)}` : ''}`) : ''}
${r.principioActivo ? fila('Principio activo', esc(r.principioActivo)) : ''}
${r.presentacion ? fila('Presentación', esc(r.presentacion)) : ''}
${fila('Lote', esc(r.lote))}
${fila('Vencimiento', r.vence ? `${fechaNumerica(r.vence)}${r.venceDeFactura ? ' (según factura del proveedor)' : ''}` : '')}
${r.area ? fila('Condición de almacenamiento', esc(`${r.limite} (límite del área ${r.area.nombre})`)) : ''}`;

    const recepcion = `
${fila('Proveedor', esc(nombreDeEmpresa(doc?.emisor_nombre || r.recepcion?.proveedor || '')))}
${doc ? fila('NIT / NRC del proveedor', `${esc(nitConGuiones(doc.emisor_nit))} / ${esc(nrcConGuion(doc.emisor_nrc))}`) : ''}
${fila('Documento', esc(nombreDelDocumento(doc?.tipo_dte, r.recepcion?.documento_tipo)))}
${doc?.numero_control ? fila('Número de control', esc(doc.numero_control)) : ''}
${doc?.codigo_generacion ? fila('Código de generación', esc(doc.codigo_generacion)) : (r.recepcion?.documento_numero ? fila('Número de documento', esc(r.recepcion.documento_numero)) : '')}
${doc?.sello ? fila('Sello de recepción MH', esc(doc.sello)) : ''}
${doc?.fecha_emision ? fila('Fecha de emisión', `${fechaNumerica(doc.fecha_emision)}${doc.recibido_at ? ` (documento recibido ${hora12(doc.recibido_at)})` : ''}`) : ''}
${fila('Fecha de ingreso a inventario', r.carga?.creada_at ? `${fechaNumerica(r.carga.creada_at)}, ${hora12(r.carga.creada_at)}` : fechaNumerica(r.recepcion?.fecha))}
${fila('Recibió y cargó', r.carga?.por ? esc(nombrePropio(r.carga.por)) : 'Sin dato')}
${fila('Lugar de recepción', `${esc(r.sucursal)}${r.direccion && !r.direccion.toLowerCase().startsWith(r.sucursal.toLowerCase()) ? ` · ${esc(r.direccion)}` : (r.direccion ? ` · ${esc(r.direccion.slice(r.sucursal.length).replace(/^[\s,·]+/, ''))}` : '')}`)}
${fila('Cantidad recibida', esc(cantidadRecibida(r)))}
${fila('Costo', esc(costo(r)))}
${doc?.total != null ? fila('Total del documento', `${formatMoney(doc.total)}${r.carga?.renglones ? ` (${r.carga.renglones} productos` : ' ('}${doc.iva != null ? `${r.carga?.renglones ? '; ' : ''}IVA ${formatMoney(doc.iva)}` : ''})`) : ''}`;

    return `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<title>Trazabilidad ${esc(r.nombreProducto)}${r.lote ? ` - Lote ${esc(r.lote)}` : ''}</title>
<style>${CSS}</style></head><body>
<header>
  ${marca}
  <div class="meta">Informe de trazabilidad de producto<br>Emitido el ${fechaNumerica(r.hoy)}</div>
</header>
<h1>${esc(r.nombreProducto)}</h1>
<p class="sub">${sub}</p>
<h2>1. Datos del producto</h2>
<table class="kv">${datos}
</table>
<h2>2. Recepción</h2>
<table class="kv">${recepcion}
</table>
${r.erroneo ? seccionErroneo(r) : seccionMovimientos(r)}
${seccionBitacora(r)}
<h2>5. Conclusión</h2>
<ul class="obs">${r.conclusiones.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
<footer>Informe generado desde el portal de ${esc(EMPRESA.razonSocial)} · ${fechaNumerica(r.hoy)}</footer>
</body></html>`;
}
