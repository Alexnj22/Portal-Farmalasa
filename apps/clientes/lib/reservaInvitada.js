// Las reglas de una reserva sin cuenta (2026-12-21), sin nada del teléfono:
// se prueban solas (tests/unit/reservaInvitada.test.js).

/** Un nombre como se guarda: sin espacios de sobra. */
export const nombreLimpio = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

/** ¿Sirve como nombres (o como apellidos)? Al menos dos letras y ningún número. */
export const nombreSirve = (v) => {
  const s = nombreLimpio(v);
  return (s.match(/\p{L}/gu) ?? []).length >= 2 && !/\d/.test(s);
};

/** Lo pagado de una reserva que no se retira (reglamento de reservas, cláusula 8). */
export const SALDO_SIN_RETIRAR = 'Si no la retiras a tiempo, lo pagado queda como saldo a favor por 1 año.';
const USAR_SALDO = 'queda como saldo a favor por 1 año. Úsalo en cualquier sucursal con tu DUI o tu teléfono.';

const ESTADOS = {
  por_pagar: { titulo: 'Falta el pago', detalle: 'Tu reserva se confirma al pagar.', codigo: false, pagable: true },
  pagada: { titulo: 'Reserva pagada', detalle: 'La sucursal la está preparando.', codigo: true },
  lista: { titulo: 'Lista para retirar', detalle: 'Presenta este código en la sucursal.', codigo: true },
  retirada: { titulo: 'Retirada', detalle: 'Ya retiraste esta reserva.', cerrada: true },
  cancelada: { titulo: 'Cancelada', detalle: `Esta reserva se canceló. Si la pagaste, lo pagado ${USAR_SALDO}`, cerrada: true },
  vencida: { titulo: 'Vencida', detalle: `Se terminó el plazo para retirarla. Si la pagaste, lo pagado ${USAR_SALDO}`, cerrada: true },
};

/**
 * Cómo se muestra una reserva. Un estado que esta versión no conoce no se
 * inventa: se dice que se consulte, y el código se muestra si vino.
 */
export function comoSeMuestra(reserva) {
  const e = ESTADOS[reserva?.estado];
  if (!e) return { titulo: 'Reserva', detalle: 'Consulta el estado en la sucursal.', codigo: !!reserva?.codigo, pagable: false, cerrada: false };
  return { pagable: false, cerrada: false, ...e, codigo: e.codigo === true && !!reserva.codigo };
}

/**
 * La que todavía se puede pagar, o la que no se ha podido leer (quizá ya está
 * pagada). Mientras haya una no se crea otra: sería pagar dos veces. Sólo deja
 * de contar si el servidor dice que ese pago venció (`pago_vencido`).
 */
export const sinResolver = (lista) => (lista ?? []).find((x) => !x.reserva || (x.reserva.estado === 'por_pagar' && x.reserva.pago_vencido !== true)) ?? null;

/** Qué productos y cuántos, en corto: dice si el carrito sigue siendo esa compra. */
export function huellaDeItems(items) {
  const s = (items ?? []).map((x) => `${x.id}:${Number(x.factor) || 1}:${x.cantidad}`).sort().join(',');
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  return `${(items ?? []).length}-${h.toString(36)}`;
}

const YA_PAGADA = new Set(['pagada', 'lista', 'retirada']);
/** ¿Hay que vaciar el carrito? Sí, si una de éstas ya se pagó y el carrito sigue siendo esa compra. */
export const carritoYaPagado = (lista, items) => !!items?.length
  && (lista ?? []).some((x) => x.compra && YA_PAGADA.has(x.reserva?.estado) && x.compra === huellaDeItems(items));

/** Las que todavía importan: ni retiradas ni cerradas. */
export const vivas = (lista) => (lista ?? []).filter((x) => !comoSeMuestra(x.reserva).cerrada);
