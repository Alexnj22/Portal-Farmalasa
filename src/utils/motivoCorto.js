// Vive aparte y sin imports a propósito: «Ya cobraron» de Aguinaldo sólo necesita
// estos rótulos, y traerlos de `bajaLegal.js` sumaba todo ese archivo a la vista.

// El motivo de una baja, corto: el rótulo legal completo («Despido SIN
// responsabilidad») no cabe en una píldora ni en una celda. Lo usan la tarjeta
// de Personal y «Ya cobraron» de Aguinaldo.
export const MOTIVO_CORTO = Object.freeze({
    RENUNCIA: 'Renuncia',
    DESPIDO_SIN_RESPONSABILIDAD: 'Despido justificado',
    DESPIDO_CON_RESPONSABILIDAD: 'Despido con indemnización',
    ABANDONO: 'Abandono',
    VENCIMIENTO_PLAZO: 'Fin de contrato',
});
/** El motivo corto de una baja; un código que no conoce sale tal cual, nunca vacío. */
export const motivoCorto = (codigo) => (codigo ? MOTIVO_CORTO[codigo] ?? codigo : '—');
