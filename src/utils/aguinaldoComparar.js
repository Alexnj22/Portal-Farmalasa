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
        return `Proporcional · ${Number.isFinite(d) ? d.toLocaleString('es-SV', { maximumFractionDigits: 2 }) : '—'} días`;
    }
    return `${calculo.dias_del_rango ?? calculo.rango} días`;
}

/**
 * Una fila de la inspección: lo calculado por la base para una persona y, si
 * subió, lo que dice su boleta.
 *  · Con promedio de extras leído de la boleta, el monto se compara contra
 *    `calculo_con_boleta.monto_con_extras` y el total de la boleta; si no,
 *    `calculo.monto` contra el monto guardado (así lo define la base).
 *  · Días y salarios, contra lo que leyó el lector si lo leyó.
 * @param {object} esperada  fila de `aguinaldo_esperado`
 * @param {object|null} boleta  fila de `boletas_aguinaldo` (la vigente) o null
 */
export function filaDeInspeccion(esperada, boleta = null) {
    const c = esperada?.calculo ?? {};
    const conBoleta = boleta?.calculo_con_boleta ?? null;
    const leido = boleta?.leido ?? null;
    const conPromedio = conBoleta?.monto_con_extras != null && leido?.total != null;
    const calculado = conPromedio ? conBoleta.monto_con_extras : (c.monto_con_extras ?? c.monto ?? null);
    const fila = {
        employee_id: esperada?.employee_id,
        nombre: esperada?.nombre_corto ?? esperada?.nombre,
        nombre_completo: esperada?.nombre,
        codigo: esperada?.codigo,
        cargo: esperada?.cargo,
        sucursal: esperada?.sucursal,
        fecha_ingreso: esperada?.fecha_ingreso,
        antiguedad: antiguedadTexto(c.antiguedad_anios, c.antiguedad_dias),
        rango: rangoTexto(c),
        articulo: c.articulo ?? null,
        salario_mensual: c.salario_mensual ?? null,
        salario_diario: c.salario_diario ?? null,
        calculado,
        motivo: c.motivo ?? null,
        boleta: boleta ? { monto: conPromedio ? leido.total : boleta.monto, url: boleta.archivo_url, fecha_pago: boleta.fecha_pago } : null,
        estado: 'falta',
        diferencias: [],
        sinComparar: [],
    };
    if (!boleta) return fila;
    const r = compararConBoleta(
        { monto: calculado, dias: c.dias, salario_mensual: c.salario_mensual, salario_diario: c.salario_diario },
        { monto: fila.boleta.monto, dias: leido?.dias, salario_mensual: leido?.salario_mensual, salario_diario: leido?.salario_diario },
    );
    return { ...fila, estado: r.coincide ? 'coincide' : 'difiere', diferencias: r.diferencias, sinComparar: r.sinComparar };
}
