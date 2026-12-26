/** «1 factura», «3 facturas». `n` puede venir ya con formato («1,204»). */
export const plural = (n, uno, varios) => `${n} ${Number(n) === 1 ? uno : varios}`;
