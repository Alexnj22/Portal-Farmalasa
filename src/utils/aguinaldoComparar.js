/**
 * Lo calculado contra lo que dice la boleta. Lo calculado lo pone la base
 * (`aguinaldo_esperado`): esta pieza no recalcula nada, sólo compara y dice
 * en qué difieren. La comparten el portal y la app.
 *
 * Dinero: se compara al centavo (lo que firma el empleado es al centavo).
 * Un dato que la boleta no trae no es una diferencia: es «no se pudo
 * comparar», y se dice aparte para no dar por bueno lo que nadie miró.
 */

const CENTAVO = 0.005;

const CAMPOS = [
    { key: 'monto', texto: 'Monto', dinero: true },
    { key: 'dias', texto: 'Días', dinero: false },
    { key: 'salario_mensual', texto: 'Salario mensual', dinero: true },
    { key: 'salario_diario', texto: 'Salario diario', dinero: true },
];

const numero = (v) => {
    if (v == null || v === '') return null;
    const n = Number(String(v).replace(/[$,\s]/g, ''));
    return Number.isFinite(n) ? n : null;
};

/**
 * @param {object} esperado  { monto, dias, salario_mensual, salario_diario }
 * @param {object} boleta    lo mismo, como lo leyó o lo escribió la persona
 * @returns {{ diferencias: Array<{key,texto,esperado,boleta,dinero}>, sinComparar: string[], coincide: boolean }}
 */
export function compararConBoleta(esperado, boleta) {
    const diferencias = [];
    const sinComparar = [];
    for (const c of CAMPOS) {
        const e = numero(esperado?.[c.key]);
        if (e == null) continue; // la base no lo calculó: no hay contra qué
        const b = numero(boleta?.[c.key]);
        if (b == null) { sinComparar.push(c.texto); continue; }
        const distinto = c.dinero ? Math.abs(e - b) > CENTAVO : e !== b;
        if (distinto) diferencias.push({ key: c.key, texto: c.texto, esperado: e, boleta: b, dinero: c.dinero });
    }
    return { diferencias, sinComparar, coincide: diferencias.length === 0 };
}

/** «3 años, 45 días» / «200 días». */
export function antiguedadTexto(anios, dias) {
    if (anios == null && dias == null) return null; // sin cálculo no hay antigüedad: no es «0 días»
    const a = Number(anios) || 0;
    const d = Number(dias) || 0;
    const partes = [];
    if (a) partes.push(`${a} ${a === 1 ? 'año' : 'años'}`);
    if (d || !a) partes.push(`${d} ${d === 1 ? 'día' : 'días'}`);
    return partes.join(', ');
}

/** «Proporcional · 7.3973 días» / «15 días». El artículo va aparte. */
export function rangoTexto(calculo) {
    if (!calculo?.rango) return null;
    if (calculo.rango === 'proporcional') {
        const d = Number(calculo.dias);
        return `Proporcional, ${Number.isFinite(d) ? d.toLocaleString('es-SV', { maximumFractionDigits: 2 }) : '—'} días`;
    }
    return `${calculo.dias_del_rango ?? calculo.rango} días`;
}

/**
 * Una fila de la inspección: lo calculado por la base para una persona y, si
 * subió, lo que dice su boleta.
 *  · Lo calculado: `calculo_con_boleta.monto_con_extras` si la boleta trajo
 *    promedio de extras; si no, `calculo.monto`.
 *  · Lo de la boleta: su `total` leído; si no lo dice, el monto guardado.
 *    (Así lo define la base, 2026-12-18.)
 *  · Días y salarios, contra lo que leyó el lector si lo leyó.
 * @param {object} esperada  fila de `aguinaldo_esperado`
 * @param {object|null} boleta  fila de `boletas_aguinaldo` (la vigente) o null
 */
export function filaDeInspeccion(esperada, boleta = null) {
    const c = esperada?.calculo ?? {};
    const conBoleta = boleta?.calculo_con_boleta ?? null;
    const leido = boleta?.leido ?? null;
    const calculado = conBoleta?.monto_con_extras ?? c.monto ?? null;
    const fila = {
        employee_id: esperada?.employee_id,
        nombre: esperada?.nombre_corto ?? esperada?.nombre,
        nombre_completo: esperada?.nombre,
        codigo: esperada?.codigo,
        cargo: esperada?.cargo,
        branch_id: esperada?.branch_id ?? null,
        sucursal: esperada?.sucursal,
        fecha_ingreso: esperada?.fecha_ingreso,
        // El cálculo usa el ingreso; el contrato distinto es sólo un dato (34 de 47).
        contrato_desde: esperada?.ingreso_y_contrato_distintos ? esperada?.inicio_de_contrato ?? null : null,
        antiguedad: antiguedadTexto(c.antiguedad_anios, c.antiguedad_dias),
        rango: rangoTexto(c),
        // Quincena 25: no tiene rango; cuenta días del año.
        periodo: diasDelAnioTexto(c),
        articulo: c.articulo ?? null,
        salario_mensual: c.salario_mensual ?? null,
        salario_diario: c.salario_diario ?? null,
        calculado,
        motivo: c.motivo ?? null,
        boleta: boleta ? { monto: leido?.total ?? boleta.monto, url: boleta.archivo_url, fecha_pago: boleta.fecha_pago } : null,
        // La base dice que no le toca (contrato por servicios): no falta su boleta.
        estado: c.no_lleva ? 'no_lleva' : 'falta',
        diferencias: [],
        sinComparar: [],
    };
    if (!boleta) return fila;
    // Subieron una boleta de algo que no le toca: se señala, no se da por buena.
    if (c.no_lleva) return { ...fila, estado: 'difiere', diferencias: [{ key: 'no_lleva', texto: 'No lleva esta prestación', esperado: null, boleta: null, dinero: true, sinCifras: true }] };

    // La base ya comparó (`cuadra`, tolerancia de un centavo): se usa eso, no
    // una segunda comparación aquí. null = no se pudo comparar, nunca «no
    // coincide». Sin permiso de Salario las cifras no viajan; la marca sí.
    if (boleta.cuadra) {
        const q = boleta.cuadra;
        const diferencias = [];
        const sinComparar = [];
        const anotar = (ok, d) => { if (ok === false) diferencias.push(d); else if (ok == null) sinComparar.push(d.texto); };
        anotar(q.total, { key: 'monto', texto: 'Monto', esperado: calculado, boleta: fila.boleta.monto, dinero: true });
        anotar(q.dias, { key: 'dias', texto: 'Días', esperado: c.dias ?? null, boleta: leido?.dias ?? null, dinero: false });
        if ('salario_mensual' in c) {
            anotar(q.salario_mensual, { key: 'salario_mensual', texto: 'Salario mensual', esperado: c.salario_mensual, boleta: leido?.salario_mensual ?? null, dinero: true });
            anotar(q.salario_diario, { key: 'salario_diario', texto: 'Salario diario', esperado: c.salario_diario, boleta: leido?.salario_diario ?? null, dinero: true });
        } else if (boleta.salario_coincide === false) {
            diferencias.push({ key: 'salario', texto: 'Salario', esperado: null, boleta: null, dinero: true, sinCifras: true });
        }
        return { ...fila, estado: diferencias.length ? 'difiere' : 'coincide', diferencias, sinComparar };
    }

    // Sin `cuadra` (una boleta vieja o la base aún sin esa clave): se compara aquí.
    const r = compararConBoleta(
        { monto: calculado, dias: c.dias, salario_mensual: c.salario_mensual, salario_diario: c.salario_diario },
        { monto: fila.boleta.monto, dias: leido?.dias, salario_mensual: leido?.salario_mensual, salario_diario: leido?.salario_diario },
    );
    /** @type {{ key: string, texto: string, esperado: any, boleta: any, dinero: boolean, sinCifras?: boolean }[]} */
    const diferencias = [...r.diferencias];
    if (!('salario_mensual' in c) && boleta.salario_coincide === false) {
        diferencias.push({ key: 'salario', texto: 'Salario', esperado: null, boleta: null, dinero: true, sinCifras: true });
    }
    const sinComparar = r.sinComparar.filter((t) => !(!('salario_mensual' in c) && /^Salario/.test(t)));
    return { ...fila, estado: diferencias.length ? 'difiere' : 'coincide', diferencias, sinComparar };
}

/**
 * Los dos pagos de ley que viven en la misma pantalla (2026-12-19): el
 * aguinaldo (diciembre) y la Quincena 25 (D. L. 499, enero). Mismas boletas,
 * otro `concepto`. `anio` es el año del PAGO: la Quincena 25 de 2027 cuenta
 * los días del 15 de enero de 2026 al 14 de enero de 2027.
 */
export const PAGOS_DE_LEY = {
    aguinaldo: { concepto: 'aguinaldo', titulo: 'Aguinaldo', anio: 2026, auditoria: 'AGUINALDO', minuscula: 'aguinaldo' },
    quincena25: { concepto: 'quincena25', titulo: 'Quincena 25', anio: 2027, auditoria: 'QUINCENA25', minuscula: 'Quincena 25' },
};
export const pagoDeLey = (concepto) => PAGOS_DE_LEY[concepto] ?? PAGOS_DE_LEY.aguinaldo;

/** Lo que dice el finiquito de una salida, sea cual sea el pago. */
export const salidaDelPago = (f, concepto) => ({
    monto: f?.[`${concepto}_monto`] ?? null,
    estado: f?.[`${concepto}_estado`] ?? null,
});

/** Los días que cuenta la Quincena 25: «Completa, 365 días» o «120 de 365 días». */
export function diasDelAnioTexto(calculo) {
    if (calculo?.dias == null || calculo?.dias_del_anio == null) return null;
    return calculo.completa ? `Completa, ${calculo.dias_del_anio} días` : `${calculo.dias} de ${calculo.dias_del_anio} días`;
}
