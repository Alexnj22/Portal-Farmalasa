/**
 * Lo que el cliente ya pagó en su reserva y todavía no entra a cada crédito
 * (2026-12-26). Entra solo en unos minutos: mientras tanto no se le cobra.
 * Si no se puede leer, lanza: sin saberlo no se cobra.
 */
// deno-lint-ignore no-explicit-any
export async function pagadoSinAbonar(db: any, sala: number, creditos: string[]): Promise<Map<string, number>> {
  const { data, error } = await db.rpc("creditos_pagado_sin_abonar", { p_branch: sala, p_creditos: creditos });
  if (error) throw new Error(`leyendo lo pagado sin abonar: ${error.message}`);
  return new Map(((data ?? []) as { credito_erp: string; pagado: number }[]).map((x) => [String(x.credito_erp), Number(x.pagado)]));
}
