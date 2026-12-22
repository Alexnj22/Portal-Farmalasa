// Informe de trazabilidad de un producto (2026-12-02).
//
// De dónde vino un lote, dónde estuvo y en qué condiciones, para una auditoría.
// Nació a mano dos veces (DICLO K el 2026-11-17 y el Frenaler forte jarabe, un
// producto erróneo de proveedor, el 2026-12-02) y el usuario pidió poder
// generarlo desde el portal. Los datos los arma la base en UN objeto
// (`trazabilidad_informe`); acá vive todo lo que se DEDUCE de ellos, sin
// navegador, para poder probarlo: leer el renglón de la factura, el día a día
// de la bitácora (qué faltó y por qué) y las conclusiones.
//
// Trampas que ya costaron un informe:
// - En `items_text` cada renglón es `código flag|cant|lote|vence|desc%| | | |DESCRIPCIÓN`:
//   la descripción va AL FINAL de sus campos. Leerlo al revés asigna el lote del
//   renglón vecino.
// - `purchase_receipts` guarda el vencimiento truncado al día 1 del mes; la
//   factura trae el día exacto. Se usa el de la factura y se dice.
// - El producto erróneo entra al inventario como el genérico 5307 con lote
//   GENERICO: su lote y vencimiento reales sólo están en la factura.
import { diaDe, fechaNumerica, sumarDias } from './fecha';
import { hora12 } from './hora';

const DIAS_CORTOS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const DIAS_LARGOS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

/** El día (SV) de un instante ISO. */
const fechaDelInstante = (iso) => diaDe(iso);
const primeraMinuscula = (t) => (t ? t[0].toLowerCase() + t.slice(1) : t);
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

/** `dd/mm/aaaa` → `aaaa-mm-dd`, o null. */
function isoDeFactura(texto) {
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(texto ?? '').trim());
    return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

/**
 * Un renglón de la factura del proveedor, tal como lo guarda la carga
 * (`false|1.00|02023|12/04/2028|18.00| | | |Frenaler forte 60ml x 1 fco jbe`).
 * Un renglón con varios lotes trae los valores separados por salto de línea.
 * @returns {{cantidad:number|null, lotes:string[], vences:string[], descuentoPct:number|null, descripcion:string}|null}
 */
export function leerRenglonDeFactura(texto) {
    if (typeof texto !== 'string' || !texto.includes('|')) return null;
    const campos = texto.split('|');
    if (campos.length < 9) return null;
    const partir = (v) => String(v ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
    const cantidades = partir(campos[1]).map(Number).filter((n) => !Number.isNaN(n));
    return {
        cantidad: cantidades.length ? cantidades.reduce((s, n) => s + n, 0) : null,
        lotes: partir(campos[2]),
        vences: partir(campos[3]).map(isoDeFactura).filter(Boolean),
        descuentoPct: num(campos[4]),
        descripcion: campos.slice(8).join('|').trim(),
    };
}

/**
 * Los renglones de `items_text` con su código de proveedor.
 * @returns {Array<{codigo:string, texto:string}>}
 */
export function renglonesDeFactura(itemsText) {
    if (typeof itemsText !== 'string' || !itemsText) return [];
    const re = /(?:^|\s\|\s)(\S+)\s((?:true|false)\|[\s\S]*?)(?=\s\|\s\S+\s(?:true|false)\||$)/g;
    const out = [];
    let m;
    while ((m = re.exec(itemsText)) !== null) out.push({ codigo: m[1], texto: m[2] });
    return out;
}

/**
 * El renglón de la factura que corresponde a este lote (o a este código).
 * @param {string} itemsText
 * @param {{ lote?: string, codigo?: string }} [op]
 */
export function buscarRenglon(itemsText, { lote, codigo } = {}) {
    const rs = renglonesDeFactura(itemsText);
    const porCodigo = codigo ? rs.find((r) => r.codigo === codigo) : null;
    if (porCodigo) return { codigo: porCodigo.codigo, ...leerRenglonDeFactura(porCodigo.texto) };
    if (!lote) return null;
    const l = String(lote).trim().toUpperCase();
    for (const r of rs) {
        const leido = leerRenglonDeFactura(r.texto);
        if (leido?.lotes.some((x) => x.toUpperCase() === l || x.replace(/\s+/g, '-').toUpperCase() === l)) {
            return { codigo: r.codigo, ...leido };
        }
    }
    return null;
}

/** `0614-250507-107-8` a partir de los 14 dígitos. */
export function nitConGuiones(nit) {
    const d = String(nit ?? '').replace(/\D/g, '');
    return d.length === 14 ? `${d.slice(0, 4)}-${d.slice(4, 10)}-${d.slice(10, 13)}-${d.slice(13)}` : (nit || '');
}

/** `180227-3` a partir del NRC sin guion. */
export function nrcConGuion(nrc) {
    const d = String(nrc ?? '').replace(/\D/g, '');
    return d.length > 1 ? `${d.slice(0, -1)}-${d.slice(-1)}` : (nrc || '');
}

const TIPOS_DTE = {
    '01': 'Factura electrónica',
    '03': 'Comprobante de Crédito Fiscal electrónico',
    '05': 'Nota de crédito electrónica',
    '14': 'Factura de sujeto excluido electrónica',
};
export const nombreDelDocumento = (tipo, respaldo) => TIPOS_DTE[tipo] || respaldo || 'Documento de compra';

/** «JOSUE ALEJANDRO GUEVARA MEJIA» → «Josue Alejandro Guevara Mejia» (en papel va el nombre completo). */
export function nombrePropio(nombre) {
    return String(nombre ?? '').toLowerCase().replace(/(^|[\s-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase()).trim();
}

/** «LETERAGO, S.A. DE C.V.» → «Leterago, S.A. de C.V.». */
export function nombreDeEmpresa(nombre) {
    return nombrePropio(nombre)
        .replace(/\bS\.\s?a\.\s?de\s?c\.\s?v\./i, 'S.A. de C.V.')
        .replace(/\bS\.\s?a\.(?=\s|$)/i, 'S.A.');
}

/** El día de la semana (0 = domingo) de un `aaaa-mm-dd`. */
const diaDeLaSemana = (iso) => new Date(`${iso}T12:00:00Z`).getUTCDay();

/** `08:00` → minutos. */
const minutos = (hhmm) => {
    const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm ?? ''));
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};

/** ¿La sucursal está abierta a la hora en que empieza esta franja ese día? */
function franjaAplica(horario, dow, franja) {
    const h = horario?.[String(dow)];
    if (!h) return true; // sin horario cargado: se exige
    if (!h.isOpen) return false;
    const fin = minutos(h.end);
    const ini = minutos(franja.desde);
    return fin === null || ini === null || ini < fin;
}

/**
 * El día a día de UNA área de bitácora entre `desde` y `hoy`. Distingue «no
 * había que leer» (domingo, feriado, sábado por la tarde) de «nadie leyó»: un
 * informe que sólo lista lo anotado no se puede auditar.
 *
 * @param {object} area      la de `trazabilidad_informe().areas[i]`
 * @param {object} contexto  { desde, hoy, minutoActual, horario, feriados }
 * @returns {{ filas: object[], resumen: object }}
 */
export function diasDeBitacora(area, { desde, hoy, minutoActual = 24 * 60, horario = null, feriados = [] }) {
    const franjas = Array.isArray(area?.franjas) ? area.franjas : [];
    const dias = Array.isArray(area?.dias_semana) ? area.dias_semana : [1, 2, 3, 4, 5, 6];
    const etiqueta = Object.fromEntries(franjas.map((f) => [f.clave, f.label]));
    const feriado = Object.fromEntries((feriados || []).map((f) => [f.fecha, f.nombre]));
    const lecturas = Array.isArray(area?.lecturas) ? area.lecturas : [];
    const porDia = new Map();
    for (const l of lecturas) {
        if (!porDia.has(l.fecha)) porDia.set(l.fecha, []);
        porDia.get(l.fecha).push(l);
    }

    const filas = [];
    const faltas = [];
    const cerrados = [];
    if (!desde || !hoy || desde > hoy) return { filas, resumen: resumenDe(lecturas, faltas, cerrados) };

    for (let d = desde; d <= hoy; d = sumarDias(d, 1)) {
        const dow = diaDeLaSemana(d);
        const rotulo = `${DIAS_CORTOS[dow]} ${fechaNumerica(d)}`;
        const delDia = porDia.get(d) || [];
        const abre = dias.includes(dow) && !feriado[d];

        for (const f of franjas) {
            const l = delDia.find((x) => x.franja === f.clave);
            if (l) {
                const fueraDeHora = Boolean(l.tarde) || (l.registrado_at && fechaDelInstante(l.registrado_at) !== d);
                filas.push({
                    tipo: 'lectura', dia: d, rotulo, franja: etiqueta[f.clave] || f.clave,
                    hora: fueraDeHora && fechaDelInstante(l.registrado_at) !== d
                        ? `${fechaNumerica(fechaDelInstante(l.registrado_at), { anio: false })} ${hora12(l.registrado_at)}`
                        : hora12(l.registrado_at),
                    tarde: fueraDeHora,
                    temperatura: num(l.temperatura), humedad: num(l.humedad),
                    fuera: Boolean(l.fuera_de_rango), accion: l.accion_correctiva || null,
                    por: nombrePropio(l.por),
                });
                continue;
            }
            if (!abre) continue;
            if (!franjaAplica(horario, dow, f)) continue;
            if (d === hoy && minutoActual < (minutos(f.hasta) ?? 24 * 60)) {
                filas.push({ tipo: 'nota', dia: d, rotulo, texto: `${etiqueta[f.clave] || f.clave}: pendiente a la hora de emitir este informe` });
                continue;
            }
            faltas.push({ dia: d, franja: etiqueta[f.clave] || f.clave });
            filas.push({ tipo: 'nota', dia: d, rotulo, falta: true, texto: `${etiqueta[f.clave] || f.clave}: sin lectura registrada` });
        }

        if (!abre && delDia.length === 0) {
            const texto = feriado[d]
                ? `Feriado (${feriado[d]})`
                : `${DIAS_LARGOS[dow][0].toUpperCase()}${DIAS_LARGOS[dow].slice(1)}: la sucursal no abre`;
            cerrados.push({ dia: d, texto });
            filas.push({ tipo: 'nota', dia: d, rotulo, texto });
        }
    }
    return { filas, resumen: resumenDe(lecturas.filter((l) => l.fecha >= desde && l.fecha <= hoy), faltas, cerrados) };
}

function resumenDe(lecturas, faltas, cerrados) {
    const ts = lecturas.map((l) => num(l.temperatura)).filter((n) => n !== null);
    const hs = lecturas.map((l) => num(l.humedad)).filter((n) => n !== null);
    const redondear = (n) => Math.round(n * 10) / 10;
    return {
        lecturas: lecturas.length,
        fuera: lecturas.filter((l) => l.fuera_de_rango).length,
        tMin: ts.length ? Math.min(...ts) : null,
        tMax: ts.length ? Math.max(...ts) : null,
        tProm: ts.length ? redondear(ts.reduce((s, n) => s + n, 0) / ts.length) : null,
        hMin: hs.length ? Math.min(...hs) : null,
        hMax: hs.length ? Math.max(...hs) : null,
        faltas,
        cerrados,
    };
}

/** El horario de lectura en una línea: «Mañana 8:00 a. m.–10:00 a. m. · Tarde … (sábado sólo mañana; domingo cerrado)». */
export function horarioDeLectura(area, horario) {
    const franjas = Array.isArray(area?.franjas) ? area.franjas : [];
    const base = franjas.map((f) => `${f.label} ${hora12(f.desde)}–${hora12(f.hasta)}`).join(' · ');
    const dias = Array.isArray(area?.dias_semana) ? area.dias_semana : [1, 2, 3, 4, 5, 6];
    const notas = [];
    for (let dow = 1; dow <= 7; dow += 1) {
        const d = dow % 7;
        if (!dias.includes(d) || horario?.[String(d)]?.isOpen === false) {
            notas.push(`${DIAS_LARGOS[d]} cerrado`);
            continue;
        }
        const aplican = franjas.filter((f) => franjaAplica(horario, d, f));
        if (aplican.length && aplican.length < franjas.length) {
            notas.push(`${DIAS_LARGOS[d]} sólo ${aplican.map((f) => f.label.toLowerCase()).join(' y ')}`);
        }
    }
    return notas.length ? `${base} (${notas.join('; ')})` : base;
}

/** El límite de temperatura en texto. */
export function limiteDeTemperatura(area) {
    const min = num(area?.temp_min);
    const max = num(area?.temp_max);
    if (min !== null && max !== null) return `Entre ${min} °C y ${max} °C`;
    if (max !== null) return `Máximo ${max} °C`;
    if (min !== null) return `Mínimo ${min} °C`;
    return 'Sin límite cargado';
}

/** Cantidad con su presentación: «1 caja (100)», «6 blister (60 unidades)». */
export function cantidadConPresentacion(cantidad, presentacion, factor = 1) {
    const c = num(cantidad);
    if (c === null) return '—';
    const p = String(presentacion ?? '').trim().toLowerCase();
    const f = num(factor) || 1;
    const n = Number.isInteger(c) ? c : Number(c.toFixed(3));
    return `${n}${p ? ` ${p}` : ''}${f > 1 ? ` (${n * f} unidades)` : ''}`;
}

/**
 * Todo lo que el papel y la pantalla necesitan, ya decidido.
 * @param {object} inf lo que devuelve `trazabilidad_informe`
 * @param {{ areaId?: number, minutoActual?: number }} [op]
 */
export function armarInforme(inf, { areaId = null, minutoActual = 24 * 60 } = {}) {
    if (!inf) return null;
    const erroneo = inf.tipo === 'erroneo' ? inf.erroneo : null;
    const renglonCarga = inf.carga?.renglon || null;
    const textoRenglon = erroneo?.descripcion || renglonCarga?.descripcion || null;
    const deLaCarga = leerRenglonDeFactura(textoRenglon);
    /** @type {(ReturnType<typeof leerRenglonDeFactura> & { codigo?: string }) | null} */
    const deLaFactura = deLaCarga
        || buscarRenglon(inf.documento?.items_text, { lote: inf.item?.lote, codigo: erroneo?.codigo_proveedor || renglonCarga?.codigo_proveedor });
    const codigoProveedor = erroneo?.codigo_proveedor || renglonCarga?.codigo_proveedor || deLaFactura?.codigo || null;

    const lote = deLaFactura?.lotes?.[0] || inf.item?.lote || null;
    const venceFactura = deLaFactura?.vences?.[0] || null;
    const vence = venceFactura || inf.item?.vence || null;

    const nombreProducto = erroneo
        ? (deLaFactura?.descripcion || 'Producto erróneo de proveedor')
        : (inf.producto?.nombre || inf.item?.descripcion || 'Producto');

    const areas = Array.isArray(inf.areas) ? inf.areas : [];
    const area = areas.find((a) => a.id === areaId) || areas[0] || null;
    const bitacora = area
        ? diasDeBitacora(area, {
            desde: inf.desde, hoy: inf.hoy, minutoActual,
            horario: inf.sucursal?.horario, feriados: inf.feriados,
        })
        : null;

    const sucursal = inf.sucursal?.nombre || 'la sucursal';
    const repartos = inf.repartos || [];
    const traslados = inf.traslados || [];
    const ventas = inf.ventas || [];
    const existencia = inf.existencia || [];

    return {
        tipo: inf.tipo,
        hoy: inf.hoy,
        desde: inf.desde,
        nombreProducto,
        nombreCatalogo: inf.producto?.nombre || null,
        productoId: inf.producto?.id ?? null,
        principioActivo: inf.producto?.principio_activo || null,
        descripcionProveedor: deLaFactura?.descripcion || null,
        codigoProveedor,
        presentacion: renglonCarga?.presentacion_nombre || null,
        lote,
        vence,
        venceDeFactura: Boolean(venceFactura),
        sucursal,
        direccion: inf.sucursal?.direccion || null,
        documento: inf.documento,
        recepcion: inf.recepcion,
        item: inf.item,
        carga: inf.carga,
        renglonCarga,
        descuentoPct: deLaFactura?.descuentoPct ?? null,
        erroneo,
        repartos, traslados, ventas, existencia,
        areas,
        area,
        bitacora,
        horarioDeLectura: area ? horarioDeLectura(area, inf.sucursal?.horario) : null,
        limite: area ? limiteDeTemperatura(area) : null,
        conclusiones: conclusiones({ inf, erroneo, lote, sucursal, area, bitacora, repartos, traslados, ventas, existencia }),
        avisos: avisos({ inf, area, bitacora, venceFactura, lote }),
    };
}

const proveedorDe = (inf) => nombreDeEmpresa(inf.documento?.emisor_nombre || inf.recepcion?.proveedor || 'el proveedor');

function conclusiones({ inf, erroneo, lote, sucursal, area, bitacora, repartos, traslados, ventas, existencia }) {
    const out = [];
    const proveedor = proveedorDe(inf);
    const respaldo = inf.documento?.sello ? ', con documento electrónico sellado por el Ministerio de Hacienda' : '';
    const fecha = fechaNumerica(inf.recepcion?.fecha || inf.desde);
    if (erroneo) {
        out.push(`El ${fechaNumerica(inf.documento?.fecha_emision || inf.desde)} ${proveedor} facturó y envió ${num(erroneo.unidades) ?? 1} ${num(erroneo.unidades) === 1 ? 'unidad' : 'unidades'} de este producto${lote ? `, lote ${lote}` : ''}${respaldo}.`);
        out.push(`Al cargar la compra, el ${fechaNumerica(erroneo.marcado_at)}, se registró como producto erróneo de proveedor${erroneo.en_vencidos_at ? ` y se trasladó al área de vencidos y devoluciones de ${sucursal}` : ''}.`);
        if (erroneo.nota_credito) out.push(`El proveedor emitió la nota de crédito ${erroneo.nota_credito.numero} el ${fechaNumerica(erroneo.nota_credito.fecha)}.`);
        else if (erroneo.estado === 'en_vencidos') out.push('Desde entonces permanece ahí, sin ventas ni traslados, en espera de la nota de crédito del proveedor.');
    } else {
        out.push(`El lote ${lote || 'sin número'} ingresó el ${fecha} por compra a ${proveedor}${respaldo}.`);
        const sinMovimiento = !repartos.length && !traslados.length && !ventas.length;
        if (sinMovimiento && existencia.length) out.push(`Desde su ingreso permanece en ${sucursal}, sin traslados ni ventas.`);
        else if (sinMovimiento) out.push(`No hay traslados ni ventas registrados de este lote, y a la fecha no queda existencia.`);
        else {
            const partes = [];
            if (repartos.length) partes.push(`se repartió a ${[...new Set(repartos.map((r) => r.sucursal))].join(', ')}`);
            if (traslados.length) partes.push(`hubo ${traslados.length} ${traslados.length === 1 ? 'traslado' : 'traslados'} del producto`);
            if (ventas.length) partes.push(`se vendió en ${[...new Set(ventas.map((v) => v.sucursal))].join(', ')}`);
            out.push(`Después del ingreso ${partes.join('; ')}.`);
        }
    }
    if (area && bitacora) {
        const r = bitacora.resumen;
        if (!r.lecturas) out.push(`No hay lecturas de ${area.nombre} en el período.`);
        else if (!r.fuera) out.push(`Todas las lecturas del período estuvieron dentro del límite (${primeraMinuscula(limiteDeTemperatura(area))}). La máxima fue ${r.tMax} °C.`);
        else out.push(`${r.fuera} de ${r.lecturas} lecturas estuvieron fuera de rango. La máxima fue ${r.tMax} °C.`);
        const cerrados = r.cerrados.map((c) => fechaNumerica(c.dia));
        if (cerrados.length || r.faltas.length) {
            const a = cerrados.length ? `Los días sin lectura (${cerrados.join(', ')}) son días en que la sucursal no abre.` : '';
            const b = r.faltas.length
                ? `${r.faltas.length === 1 ? 'Falta una lectura en día hábil' : `Faltan ${r.faltas.length} lecturas en días hábiles`}: ${r.faltas.map((f) => `${f.franja.toLowerCase()} del ${fechaNumerica(f.dia)}`).join(', ')}.`
                : 'No faltan lecturas en días hábiles.';
            out.push([a, b].filter(Boolean).join(' '));
        }
    }
    return out;
}

/** Lo que quien emite tiene que revisar antes de entregar el informe. Va en pantalla, no en el papel. */
function avisos({ inf, area, bitacora, venceFactura, lote }) {
    const out = [];
    if (!inf.carga?.por) out.push('No hay dato de quién recibió: la compra no se cargó desde el portal.');
    if (inf.tipo === 'erroneo' && !inf.erroneo?.motivo) out.push('El producto erróneo no tiene motivo anotado.');
    if (!lote) out.push('No se encontró el lote en la factura.');
    if (!venceFactura && inf.item?.vence) out.push('El vencimiento es el del inventario (día 1 del mes): no se encontró en la factura.');
    if (!inf.documento) out.push('No se encontró el documento electrónico de la compra.');
    if (!area) out.push('La sucursal no tiene áreas de bitácora con temperatura.');
    else if (!area.calibrado_el && !area.calibrado_hasta) out.push(`El instrumento de ${area.nombre} no tiene la calibración cargada.`);
    if (bitacora?.resumen.faltas.length) out.push(`Hay ${bitacora.resumen.faltas.length} ${bitacora.resumen.faltas.length === 1 ? 'lectura faltante' : 'lecturas faltantes'} en días hábiles.`);
    if (bitacora?.filas.some((f) => f.tarde)) out.push('Hay lecturas anotadas fuera de su horario: van marcadas con *.');
    if ((inf.traslados || []).length && inf.tipo !== 'erroneo') out.push('Los traslados son del producto: el sistema no guarda el lote de cada traslado.');
    return out;
}
