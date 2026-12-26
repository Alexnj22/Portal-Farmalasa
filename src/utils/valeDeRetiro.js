/**
 * Lo que se retira en una misma factura, sumado (2026-12-26).
 *
 * El cliente que viene por dos encargos pagados en efectivo se lleva una sola
 * factura: el vale que saca de la caja lo que ya había dejado es UNO, por la
 * suma. Portal y app marcan aquí qué va junto; con uno solo todo da igual que
 * antes. Cada parte es lo que contesta `apartado_para_retirar`.
 */
const centavos = (n) => Math.round(Number(n ?? 0) * 100);

/** `{ reserva_id }` o `{ encargo_id }` de una parte. */
export const refDeRetiro = (x) => (x.tipo === 'encargo' ? { encargo_id: x.id } : { reserva_id: x.id });
/** Una reserva y un encargo pueden tener el mismo número. */
export const claveDeRetiro = (x) => `${x.tipo}-${x.id}`;

export function sumaDelRetiro(principal, juntos = []) {
    const todos = principal ? [principal, ...juntos] : [];
    const suma = (campo) => todos.reduce((s, x) => s + centavos(x[campo]), 0) / 100;
    return {
        cuantos: todos.length,
        total: suma('total'), pagado: suma('pagado'), saldo: suma('saldo'),
        efectivo: suma('efectivo'), devolver: suma('a_devolver'),
        codigos: todos.map((x) => x.codigo).join(', '),
    };
}

/** Lo que viaja a la caja. Con uno solo, la referencia de siempre. */
export function aplicarDelRetiro(referencia, juntos = []) {
    return juntos.length ? { ...referencia, otros: juntos.map(refDeRetiro) } : referencia;
}
