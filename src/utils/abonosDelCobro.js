/**
 * Lo que hay que decir de los abonos de un cobro mixto del kiosco (2026-12-21).
 *
 * Antes la pantalla sólo miraba los abonos con `ok: false`, y daba por hecho
 * que `abonos` era una lista. Se le escapaban tres casos:
 *
 * - `abonos` como OBJETO: lo dejaban las corridas que murieron a la mitad (el
 *   progreso, no el resultado). `.some` lanzaba y la pantalla de «Venta
 *   cobrada» no salía.
 * - Un abono con `ok: true` que trae `error` o `sin_bitacora`: entró al
 *   crédito, pero no quedó anotado en el portal (no suma en el corte) o el
 *   saldo no cuadra. Hay que avisarlo igual.
 * - `abonos_sin_aplicar`: la corrida no terminó; de uno no se sabe si entró y
 *   los siguientes no se intentaron. Cada uno trae su frase.
 *
 * - `abonos_aplicandose` (o un abono con `en_curso`): otra corrida todavía los
 *   está aplicando. Se dice eso y NADA de «abónalo»: abonar a mano ahora sería
 *   cobrarlo dos veces.
 *
 * Devuelve las frases, una por renglón. Vacío si no hay nada que decir.
 */
export function avisosDeAbonos(cobro, dinero) {
    const crudo = cobro?.abonos;
    if (cobro?.abonosAplicandose || (Array.isArray(crudo) && crudo.some((a) => a?.en_curso))) {
        return ['Los abonos se están aplicando. Espera un minuto y revisa.'];
    }
    if (crudo == null) return [];
    if (!Array.isArray(crudo)) {
        return ['No se sabe cómo quedaron los abonos de esta venta. Revísalos en Cuentas por cobrar antes de abonar.'];
    }
    const avisos = [];
    const sinAbonar = crudo.filter((a) => a && !a.ok);
    if (sinAbonar.length) {
        const suma = sinAbonar.reduce((s, a) => s + (Number(a.monto) || 0), 0);
        avisos.push(`Quedó a crédito ${dinero(suma)} sin abonar.`);
        sinAbonar.forEach((a) => avisos.push(`${dinero(Number(a.monto) || 0)}: ${a.error || 'Abónalo desde Cuentas por cobrar.'}`));
    }
    crudo.filter((a) => a?.ok && (a.error || a.sin_bitacora)).forEach((a) => {
        avisos.push(`${dinero(Number(a.monto) || 0)}: ${a.error || 'El abono entró, pero no quedó anotado en el portal y no va a sumar en el corte. Avísale a Soporte.'}`);
    });
    if (cobro.abonosSinAplicar && !sinAbonar.length) {
        avisos.push('El cobro no terminó de abonar. Revisa los abonos en Cuentas por cobrar antes de abonar.');
    }
    return avisos;
}
