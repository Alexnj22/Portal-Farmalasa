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

/** Qué hacer con una reserva sin pagar, según lo que dijo n1co de su orden.
 *  `orden` null = nunca hubo enlace, así que nadie pudo pagarla. */
export const alRevisarElPago = (orden: { pagada: boolean } | null): "confirmar" | "vencer" => orden?.pagada ? "confirmar" : "vencer";

/** La reserva como la ve quien trae su token: sin datos de la persona. */
// deno-lint-ignore no-explicit-any
export const reservaParaLaApp = (r: any, sala: string | null | undefined, pagoUrl: string | null) => ({
  estado: r.estado, codigo: r.codigo ?? null, sala: sala ?? null, productos: r.productos, total: Number(r.total), vence_at: r.vence_at,
  pago_url: r.estado === "por_pagar" ? pagoUrl : null,
  // Con código ya nació pagada: si vence es por no retirarla, no por el pago.
  pago_vencido: r.estado === "vencida" && !r.codigo,
});
