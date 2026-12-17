// Lo PURO del ticket: sin maquetador, sin códigos, sin envío a la caja.
//
// Vivía en `ticketPrint.js` (~8 kB gzip) y los armadores de tickets lo
// importaban por estas dos líneas: eso metía la ticketera entera en el chunk de
// cada pantalla que los usa (Revisión R21, 2026-12-17). `ticketPrint.js` las
// reexporta, así que su API no cambia.

const dosDigitos = (n) => String(n).padStart(2, '0');

// Papel: día/mes/año y hora de 24, como el resto del rollo.
export const fechaHora = (d) => `${dosDigitos(d.getDate())}/${dosDigitos(d.getMonth() + 1)}/${d.getFullYear()}`
    + ` ${dosDigitos(d.getHours())}:${dosDigitos(d.getMinutes())}`;

export const limpiarValorDeBarras = (valor) =>
    String(valor ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
