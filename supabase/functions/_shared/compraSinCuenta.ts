// ─── Comprar sin cuenta (2026-12-21): lo que `app-clientes` le dice a la app ─
//
// Sólo traduce. El precio, el total, la clave de envío y el pago los decide la
// base (`app_precios_invitado`, `invitado_*`); acá no se recalcula nada. Va
// aparte para poder probarlo (tests/unit/compraSinCuenta.test.js): son los
// números y los estados con los que una persona decide si paga.

/** Una fila de `app_precios_invitado`. */
export type PrecioInvitado = {
  product_id: number; factor: number; precio_vip: number | null;
  precio_publico: number; lleva: number | null; vendible: boolean;
};

/** `lleva` sólo cuando es promoción. `precio_publico` null = no se vende sin cuenta. */
export const publicoDe = (q?: PrecioInvitado) => ({
  precio_publico: q?.vendible ? Number(q.precio_publico) : null,
  ...(q?.vendible && q.lleva ? { lleva: Number(q.lleva) } : {}),
});

/** En las listas va el de la presentación mayor, la misma de `precio`. */
export function conPublico<T extends { id: number | string }>(productos: T[], precios: PrecioInvitado[]) {
  const mayor = new Map<number, PrecioInvitado>();
  for (const q of precios) if (q.factor > (mayor.get(q.product_id)?.factor ?? 0)) mayor.set(q.product_id, q);
  return productos.map((x) => ({ ...x, ...publicoDe(mayor.get(Number(x.id))) }));
}

/** Los precios del carrito, uno por renglón pedido y en su mismo orden. */
export const preciosDelCarrito = (pedidos: { id: number; factor: number }[], precios: PrecioInvitado[]) =>
  pedidos.map((x) => {
    const q = precios.find((y) => y.product_id === x.id && y.factor === x.factor);
    return { product_id: x.id, factor: x.factor, ...publicoDe(q), precio_vip: q?.precio_vip ?? null };
  });

// Las del reglamento v2 para quien compra SIN CUENTA (2026-12-21): paga antes,
// no hay a quién avisarle y no puede cancelar desde la app. Es la misma regla,
// dicha para su caso; el reglamento no cambia.
export const TERMINOS_RESERVA_INVITADO = {
  version: "2026-11-15.sin-cuenta",
  titulo: "Así funciona tu reserva",
  puntos: [
    "Pagas en línea y retiras en la sucursal que elegiste. Tu reserva se crea cuando se confirma el pago.",
    "La sucursal tiene 24 horas para prepararla. Mira en Mis reservas cuándo está lista: desde ese momento tienes 90 días para retirarla.",
    "Si la sucursal no tiene el producto, lo trae de otra sucursal o de la bodega, y el plazo para prepararla se detiene mientras llega.",
    "Con el pago, el precio queda fijo.",
    "Si no la retiras a tiempo, el producto vuelve a la venta y lo que pagaste queda como saldo a favor por un año, para usarlo en cualquier sucursal.",
    "Para cancelarla, ve a la sucursal con tu DUI. Lo que pagaste queda como saldo a favor.",
    "Los productos bajo receta necesitan una cuenta: regístrate para reservarlos.",
    "Si no puedes ir tú, comparte el código de tu reserva con alguien de confianza: quien lo presente en la sucursal puede retirarla. Como el código basta para retirarla, no lo publiques.",
    "El reglamento completo de reservas y encargos especiales está en todas las sucursales.",
  ],
};

/** La app manda la VERSIÓN que la persona leyó. Otra versión, o un `true`
 *  suelto, no sirve: hay que leer y aceptar las vigentes. */
export const aceptoLasCondiciones = (enviado: unknown) => enviado === TERMINOS_RESERVA_INVITADO.version;

export type Enlace = { url: string; prueba: boolean };

/** Lo que se contesta al reservar. `rechazada` sale SÓLO si la base la rechazó:
 *  una respuesta que no se entiende lanza, y la app la trata como duda. */
// deno-lint-ignore no-explicit-any
export function respuestaAlReservar(r: any, pago: Enlace | null) {
  if (r?.estado === "rechazada") return { ok: false, rechazada: true, motivo: r.motivo, mensaje: r.mensaje };
  if ((r?.estado !== "creada" && r?.estado !== "anterior") || !r.token) throw new Error("invitado_reserva_crear: respuesta inesperada");
  return { ok: true, token: r.token, pedido: r.pedido, total: Number(r.total), pago, ...(r.estado === "anterior" ? { anterior: true } : {}) };
}

/** El enlace vive 30 minutos en n1co; con 35 ya no se puede pagar y se revisa. */
export const MINUTOS_ENLACE = 30;
export const MINUTOS_PARA_REVISAR = 35;

/** Qué hacer con una reserva sin pagar, según lo que contestó el cobro.
 *  `orden` null = nunca hubo enlace, así que nadie pudo pagarla. Una orden sin
 *  estado no es una respuesta: se espera, nunca se vence a ciegas. */
export function alRevisarElPago(orden: { pagada: boolean; estado: string } | null): "confirmar" | "vencer" | "esperar" {
  if (!orden) return "vencer";
  if (orden.pagada) return "confirmar";
  return orden.estado ? "vencer" : "esperar";
}

/** La reserva como la ve quien trae su token: sin datos de la persona. */
// deno-lint-ignore no-explicit-any
export const reservaParaLaApp = (r: any, sala: string | null | undefined, pagoUrl: string | null) => ({
  estado: r.estado, codigo: r.codigo ?? null, sala: sala ?? null, productos: r.productos, total: Number(r.total), vence_at: r.vence_at,
  pago_url: r.estado === "por_pagar" ? pagoUrl : null,
  // Con código ya nació pagada: si vence es por no retirarla, no por el pago.
  pago_vencido: r.estado === "vencida" && !r.codigo,
  // El enlace ya no sirve y todavía no se sabe si se pagó.
  pago_por_confirmar: r.estado === "por_pagar" && Number(r.pago?.minutos ?? 0) >= MINUTOS_ENLACE,
});
