/**
 * Revisar un conteo antes de aprobarlo (2026-12-23): lo que comparten la app y
 * el portal sin saber de pantallas. Los datos salen de `revisionDelConteo`.
 */
import { PRECIO_IMPOSIBLE, cantidadImposible, precioImposible } from './capturaPorZonas';
import { esLoteGenerico } from './unidadesInventario';
import { hoySV, mesAnioTexto } from './fecha';
import { lineaVencida } from './inventarioInicial';

/** Qué hay que hacer con un renglón. Lo que se recuenta va antes que el motivo: puede cuadrar. */
export const tareaDe = (f) => (f.por_recontar ? 'RECONTAR' : f.recuento_a_medias ? 'A_MEDIAS' : 'MOTIVO');
const ORDEN = { A_MEDIAS: 0, RECONTAR: 1, MOTIVO: 2 };
export const TAREA = {
    RECONTAR: { rotulo: 'Recontar', titulo: 'Por recontar' },
    A_MEDIAS: { rotulo: 'Falta recontar', titulo: 'Recuento a medias' },
    MOTIVO: { rotulo: 'Falta el motivo', titulo: 'Sin motivo' },
};
/** En el orden en que conviene atenderlo: `[{ ...renglón, tarea }]`. */
export const porAtenderEnOrden = (filas) => (filas ?? []).map((f) => ({ ...f, tarea: tareaDe(f) }))
    .sort((a, b) => ORDEN[a.tarea] - ORDEN[b.tarea] || String(a.producto).localeCompare(String(b.producto)) || String(a.lote ?? '').localeCompare(String(b.lote ?? '')));

export const loteDelRenglon = (f) => [String(f.presentacion ?? '').trim().replace(/blister/i, (x) => (x === x.toUpperCase() ? 'BLÍSTER' : 'blíster')), esLoteGenerico(f.lote) ? null : `Lote ${f.lote}`, f.vence ? `Vence ${mesAnioTexto(f.vence)}` : null].filter(Boolean).join(' · ');
/** Del área de vencidos, o ya vencido aunque estuviera entre lo que se vende. */
export const esVencido = (f, hoy = hoySV()) => !!f?.vencidos || lineaVencida(f, hoy);
export const conSigno = (n) => (Number(n) > 0 ? `+${n}` : String(n).replace('-', '−'));

/** Los motivos que valen para TODO lo elegido: uno de faltante no va con un sobrante. */
export const motivosPara = (motivos, filas) => (motivos ?? []).filter((m) => (filas ?? []).every((f) => m.para === 'AMBOS' || (m.para === 'FALTA') === (Number(f.diferencia) < 0)));

const s = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
/** Lo que falta para aprobar, en palabras: `[{ clave, texto }]`. */
export function loQueFalta(datos) {
    const de = (k) => (datos?.pendiente ?? []).find((p) => p.clave === k)?.cuantos ?? 0;
    const zonas = datos?.zonas_sin_terminar ?? [];
    const lista = [];
    if (zonas.length) lista.push({ clave: 'ZONAS', texto: `${s(zonas.length, 'zona', 'zonas')} sin terminar: ${zonas.join(', ')}` });
    if (de('FALTAN_LECTURAS')) lista.push({ clave: 'FALTAN_LECTURAS', texto: datos?.lectura?.detenido ? 'No se están recibiendo las últimas ventas. Avisa a Soporte.' : Number(datos?.lectura?.esperan_traslado) >= de('FALTAN_LECTURAS') ? 'Falta leer un traslado. Se actualiza solo.' : 'Revisando las últimas ventas. Se actualiza solo.' });
    if (de('POR_RECONTAR')) lista.push({ clave: 'POR_RECONTAR', texto: `${s(de('POR_RECONTAR'), 'producto se movió', 'productos se movieron')} mientras se contaba. Hay que recontar.` });
    if (de('RECUENTO_A_MEDIAS')) lista.push({ clave: 'RECUENTO_A_MEDIAS', texto: `${s(de('RECUENTO_A_MEDIAS'), 'lote', 'lotes')} por recontar de productos que ya empezaste.` });
    if (de('FALTA_MOTIVO')) lista.push({ clave: 'FALTA_MOTIVO', texto: `${s(de('FALTA_MOTIVO'), 'diferencia', 'diferencias')} sin motivo.` });
    return lista;
}
export const esperandoVentas = (datos) => (datos?.pendiente ?? []).some((p) => p.clave === 'FALTAN_LECTURAS');
export const PORQUE_NO_APRUEBA = {
    SIN_PERMISO: 'Tu cargo no aprueba conteos.',
    APROBADOR_ES_QUIEN_FINALIZO: 'Lo finalizaste tú. Lo aprueba otra persona.',
    APROBADOR_CONTO: 'Contaste o recontaste en este conteo. Lo aprueba otra persona.',
};

export const parteVacia = () => ({ cantidad: '', precio: '' });
const aPrecio = (t) => Number(String(t ?? '').replace(',', '.')) || null;
/** `{ partes }` para guardar el recuento, o `{ falta, i }`. Un renglón vacío de más no cuenta. */
export function partesDelRecuento(filas, factor) {
    const escritas = filas.map((f, i) => ({ ...f, i })).filter((f, i) => i === 0 || f.cantidad !== '' || f.precio !== '');
    const mala = escritas.find((f) => !/^\d+$/.test(String(f.cantidad)));
    if (mala) return { falta: 'Escribe cuántos hay. Si no hay, escribe 0.', i: mala.i };
    // Más de 999 puede ser de verdad aquí: según lo que diga el sistema, lo decide la base.
    const codigo = escritas.find((f) => cantidadImposible(f.cantidad, 99999));
    if (codigo) return { falta: 'Esa cantidad es demasiado grande. Revisa que no sea un código escaneado.', i: codigo.i };
    const caro = escritas.find((f) => precioImposible(f.precio));
    if (caro) return { falta: PRECIO_IMPOSIBLE, i: caro.i };
    return { partes: escritas.map((f) => ({ cantidad: Number(f.cantidad), ...(aPrecio(f.precio) && factor ? { precio: aPrecio(f.precio), precio_unidades: factor } : {}) })) };
}

/**
 * Qué hacer con un vencido. Se retira del sistema sólo lo REGISTRADO: lo que
 * sobra nunca entró, y retirarlo sacaría unidades que no existen.
 */
export function queHacerConVencido(x) {
    const n = Number(x?.registrado_unidades);
    if (x?.registrado_unidades == null || !Number.isFinite(n)) return '';
    if (n <= 0) return 'Sólo apártalo. No hay nada que retirar.';
    return `Apártalo y retira ${n} ${n === 1 ? 'unidad' : 'unidades'}.`;
}
