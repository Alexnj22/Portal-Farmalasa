// Las reglas de una reserva sin cuenta (2026-12-21), sin nada del teléfono:
// se prueban solas (tests/unit/reservaInvitada.test.js).

/** Un nombre como se guarda: sin espacios de sobra. */
export const nombreLimpio = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

/** ¿Sirve como nombres (o como apellidos)? Al menos dos letras y ningún número. */
export const nombreSirve = (v) => {
  const s = nombreLimpio(v);
  return (s.match(/\p{L}/gu) ?? []).length >= 2 && !/\d/.test(s);
};

/**
 * El nombre de un 2x1 trae una nota para la sucursal: «… · 2x1: entregar 2 por
 * cada una». El cliente lee lo suyo: «… · 2x1, llevas 2».
 */
export const nombreParaElCliente = (nombre, cantidad = 1) => String(nombre ?? '')
  .replace(/\s*·\s*(\d+)x1: entregar\b.*$/, (_, n) => ` · ${n}x1, llevas ${Number(n) * Math.max(1, Number(cantidad) || 1)}`);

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
  // El pago venció: ya no se paga y se puede quitar, pero se sigue releyendo
  // (no es `cerrada`) por si un pago tardío entró.
  if (reserva?.estado === 'por_pagar' && reserva.pago_vencido === true) {
    return { titulo: 'El pago venció', detalle: 'No se cobró nada. Haz tu reserva de nuevo desde el Carrito.', codigo: false, pagable: false, cerrada: false, quitable: true };
  }
  // El enlace ya no sirve y el cobro no ha contestado: no se sabe si se pagó.
  // Ni «Pagar» ni «no se cobró»: cualquiera de las dos puede salir cara.
  if (reserva?.estado === 'por_pagar' && reserva.pago_por_confirmar === true) {
    return { titulo: 'Confirmando tu pago', detalle: 'Todavía no sabemos si el pago entró. No pagues otra vez. Desliza hacia abajo para actualizar.', codigo: false, pagable: false, cerrada: false, quitable: false };
  }
  if (!e) return { titulo: 'Reserva', detalle: 'Consulta el estado en la sucursal.', codigo: !!reserva?.codigo, pagable: false, cerrada: false };
  return { pagable: false, cerrada: false, quitable: e.cerrada === true, ...e, codigo: e.codigo === true && !!reserva.codigo };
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

// El precio de quien compra sin cuenta (2026-12-21, decisión del usuario): el
// Público (`precio_publico`), no el Regular (`precio`). Un producto con 2x1 se
// compra sólo como promoción: `precio_publico` es lo que cuesta la promoción,
// `lleva` cuántos trae, y una unidad del carrito es una promoción. Un servidor
// que no los manda deja el precio de siempre.
const montoValido = (v) => (v != null && Number(v) > 0 ? Number(v) : null);
export const precioSinCuenta = (x) => montoValido(x?.precio_publico) ?? Number(x?.precio ?? 0);
/** `precio_publico` null: el servidor dice que sin cuenta no se vende. Sin el campo, no dice nada. */
export const noSeVendeSinCuenta = (x) => x?.precio_publico === null;
export const llevaSinCuenta = (x) => (montoValido(x?.precio_publico) != null && Number(x?.lleva) > 1 ? Number(x.lleva) : 1);

const llaveDePrecio = (x) => `${x.product_id ?? x.id}|${Number(x.factor) || 1}`;

/**
 * El carrito con los precios de hoy (los manda `invitado_existencias`). Al que
 * cambió se le deja `cambio` ({ precio, lleva } de antes) para avisar. El que
 * no viene se queda como estaba; el que viene con precio null dejó de venderse
 * sin cuenta, y el carrito lo dice.
 */
export function conPreciosDeHoy(items, precios) {
  const hoy = new Map((Array.isArray(precios) ? precios : []).map((p) => [llaveDePrecio(p), p]));
  let cambiaron = false;
  const nuevos = (items ?? []).map((x) => {
    const p = hoy.get(llaveDePrecio(x));
    if (noSeVendeSinCuenta(p)) {
      if (!noSeVendeSinCuenta(x)) cambiaron = true;
      const { cambio: _viejo, ...y } = x;
      return { ...y, precio_publico: null, lleva: null };
    }
    if (!p || montoValido(p.precio_publico) == null) return x;
    const y = { ...x, precio_publico: Number(p.precio_publico), lleva: Number(p.lleva) > 1 ? Number(p.lleva) : null, ...(p.precio_vip !== undefined ? { precio_vip: p.precio_vip } : null) };
    // Volvió a venderse: no hay un precio de antes con qué comparar.
    if (noSeVendeSinCuenta(x)) return y;
    const antes = { precio: precioSinCuenta(x), lleva: llevaSinCuenta(x) };
    if (Math.abs(antes.precio - precioSinCuenta(y)) < 0.005 && antes.lleva === llevaSinCuenta(y)) return y;
    cambiaron = true;
    return { ...y, cambio: antes };
  });
  return { items: nuevos, cambiaron };
}
