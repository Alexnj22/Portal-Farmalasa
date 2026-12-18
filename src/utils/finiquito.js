/**
 * El desglose de un finiquito, del lado de quien lo revisa (Personal → baja y
 * Nómina → Aguinaldo). Usuario, 2026-12-18: «que lo lea, siempre de ahora en
 * adelante». La lectura (`leer-finiquito`) propone; la persona corrige y
 * confirma (`confirmar_finiquito`). Lo que vale es lo confirmado.
 *
 * Núcleo: lo usan el portal y la app. Los montos se editan como TEXTO (lo que
 * la persona escribe) y se vuelven número sólo al confirmar: un rubro vacío es
 * «el papel no lo dice» (null), no cero.
 */

/** Los rubros con nombre propio, en el orden del papel. La clave es la del lector y la de la base. */
export const RUBROS_FINIQUITO = [
    { clave: 'salario_pendiente', texto: 'Salario pendiente' },
    { clave: 'vacaciones', texto: 'Vacaciones' },
    { clave: 'aguinaldo', texto: 'Aguinaldo' },
    { clave: 'quincena25', texto: 'Quincena 25' },
    { clave: 'indemnizacion', texto: 'Indemnización' },
    { clave: 'prestacion_renuncia', texto: 'Prestación por renuncia' },
];

const aTexto = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? '' : Number(v).toFixed(2));

/** Un monto escrito → número (dos decimales) o null si está vacío; NaN si no es un monto. */
export function montoDe(texto) {
    const t = String(texto ?? '').trim().replace(/[$,\s]/g, '');
    if (!t) return null;
    const n = Number(t);
    return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : NaN;
}

/** Lo que devolvió el lector → lo que la persona edita. */
export function borradorDeFiniquito(leido) {
    const l = leido ?? {};
    const lista = (v) => (Array.isArray(v) ? v : []).map((x) => ({ concepto: String(x?.concepto ?? ''), monto: aTexto(x?.monto) }));
    return {
        nombre: l.nombre ?? '',
        fecha_pago: l.fecha_pago ?? '',
        rubros: Object.fromEntries(RUBROS_FINIQUITO.map((r) => [r.clave, aTexto(l[r.clave])])),
        otros: lista(l.otros),
        descuentos: lista(l.descuentos),
        total: aTexto(l.total),
        es_finiquito: l.es_finiquito !== false,
    };
}

/** Ingresos menos descuentos, con lo que esté escrito (lo vacío no suma). */
export function sumaDeFiniquito(b) {
    const n = (t) => { const v = montoDe(t); return Number.isFinite(v) ? v : 0; };
    const ingresos = RUBROS_FINIQUITO.reduce((s, r) => s + n(b.rubros[r.clave]), 0) + b.otros.reduce((s, x) => s + n(x.monto), 0);
    const descuentos = b.descuentos.reduce((s, x) => s + n(x.monto), 0);
    return Math.round((ingresos - descuentos) * 100) / 100;
}

/** Dos montos iguales al centavo. Con alguno vacío no se juzga (null). */
export function cuadran(a, b) {
    if (a == null || b == null || !Number.isFinite(Number(a)) || !Number.isFinite(Number(b))) return null;
    return Math.abs(Number(a) - Number(b)) < 0.005;
}

/** Qué impide confirmar, dicho para la persona; null si se puede. */
export function problemaDeFiniquito(b) {
    for (const r of RUBROS_FINIQUITO) if (Number.isNaN(montoDe(b.rubros[r.clave]))) return `${r.texto}: escribe un monto válido.`;
    for (const [lista, nombre] of [[b.otros, 'Otros ingresos'], [b.descuentos, 'Descuentos']]) {
        for (const x of lista) {
            const m = montoDe(x.monto);
            if (!x.concepto.trim() && m == null) continue;
            if (!x.concepto.trim()) return `${nombre}: falta el concepto.`;
            if (m == null || Number.isNaN(m)) return `${nombre}: escribe el monto de «${x.concepto.trim()}».`;
        }
    }
    const total = montoDe(b.total);
    if (total == null || Number.isNaN(total)) return 'Escribe el total que recibió.';
    return null;
}

/** Lo que se confirma: las claves de la lectura, con números o null. El nombre va
 *  como `nombre_en_documento`, que es la clave que lee `confirmar_finiquito`. */
export function rubrosDeFiniquito(b) {
    const lista = (v) => v.filter((x) => x.concepto.trim() && montoDe(x.monto) != null)
        .map((x) => ({ concepto: x.concepto.trim(), monto: montoDe(x.monto) }));
    return {
        nombre_en_documento: b.nombre.trim() || null,
        fecha_pago: b.fecha_pago || null,
        ...Object.fromEntries(RUBROS_FINIQUITO.map((r) => [r.clave, montoDe(b.rubros[r.clave])])),
        otros: lista(b.otros),
        descuentos: lista(b.descuentos),
        total: montoDe(b.total),
        es_finiquito: true,
    };
}
