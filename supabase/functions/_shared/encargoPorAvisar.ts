// «Tu encargo ya llegó» se avisa sólo cuando LLEGA: por la hora en que quedó
// listo, no por el último cambio de la fila. Una corrección de la sucursal que lo
// devuelve a «listo», una prórroga o un abono también tocan la fila, y al
// cliente no le ha pasado nada.
export const encargoPorAvisar = (e: { estado: string; listo_at?: string | null }, ahora: number): boolean =>
  e.estado !== "listo" || (!!e.listo_at && Date.parse(e.listo_at) >= ahora - 2 * 3600_000);
