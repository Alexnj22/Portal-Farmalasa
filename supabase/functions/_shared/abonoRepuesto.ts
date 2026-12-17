/**
 * ¿Ya entró el abono que reemplaza a uno borrado? (2026-12-17)
 *
 * Una corrección de abono BORRA el viejo en la caja y pone uno nuevo. Si el
 * nuevo falla o no contesta, se reintenta (`sync-creditos`, cada 10 minutos).
 * Pero un intento puede haber entrado sin contestar —la caja tarda más que el
 * plazo de la petición—, y abonar otra vez sería cobrarle de menos al crédito.
 *
 * Por eso se guarda la lista de abonos que la caja tenía JUSTO después de
 * borrar el viejo (`ids_tras_borrar`), y el reemplazo es cualquier abono FUERA
 * de esa lista con el mismo monto. Sin imports: lo prueba vitest.
 */
export interface AbonoVisto {
  erp_id: string | null;
  monto: number;
}

export function abonoRepuesto<T extends AbonoVisto>(
  idsTrasBorrar: readonly string[], ahora: readonly T[], monto: number,
): T | null {
  const previos = new Set((idsTrasBorrar ?? []).map(String));
  return ahora.find((a) => a.erp_id != null && !previos.has(String(a.erp_id))
    && Math.abs(Number(a.monto) - Number(monto)) < 0.005) ?? null;
}
