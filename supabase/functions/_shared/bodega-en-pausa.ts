// El freno de Bodega (2026-12-01).
//
// Pedido del usuario antes de aplicar en la caja el conteo total de Bodega:
// «bloqueemos todo ingreso, egreso, solicitud traslado de bodega». Los
// pedidos, devoluciones, sobrantes y anulaciones ya tenían su interruptor en
// `traslado_interruptor`, y Cargar compra el suyo en `compra_pausa`. Faltaban
// los caminos que no tenían ninguno: cargas y descartes, traslados entre
// sucursales, el envío de producto y la corrección de lote.
//
// Es una fila más de `traslado_interruptor` (accion = 'bodega') para que se
// vea y se cambie desde Mantenimiento, junto a los otros frenos. Frena sólo lo
// que toca Bodega: si ninguna de las sucursales del movimiento es Bodega, pasa.
//
// Falla segura: si no se puede leer el interruptor o el registro de salas, no
// se escribe. Escribir sin saber si alguien pausó es justo lo que el freno
// existe para impedir (mismo criterio que `compra_pausa` en cargar-compra-erp).

// deno-lint-ignore no-explicit-any
type Admin = { from: (t: string) => any };

/**
 * Devuelve el mensaje para la persona si el movimiento toca Bodega y Bodega
 * está en pausa (o si no se pudo comprobar); `null` si puede seguir.
 */
export async function bodegaEnPausa(admin: Admin, erpSucursales: Array<number | null | undefined>): Promise<string | null> {
  const ids = erpSucursales.map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (!ids.length) return null;

  const { data: freno, error: eF } = await admin
    .from("traslado_interruptor").select("pausado, motivo").eq("accion", "bodega").maybeSingle();
  if (eF) return "No se pudo comprobar si Bodega está en pausa. Intenta de nuevo.";
  if (!freno?.pausado) return null;

  const { data: bodegas, error: eB } = await admin
    .from("erp_sucursal_map").select("erp_sucursal_id").eq("es_bodega", true);
  if (eB) return "No se pudo comprobar si Bodega está en pausa. Intenta de nuevo.";
  const deBodega = new Set((bodegas ?? []).map((b: { erp_sucursal_id: number }) => Number(b.erp_sucursal_id)));
  if (!ids.some((id) => deBodega.has(id))) return null;

  return `Bodega está en pausa: no se puede mover su existencia${freno.motivo ? `. ${freno.motivo}` : "."}`;
}
