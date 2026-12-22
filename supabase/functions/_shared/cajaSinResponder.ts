/**
 * La caja no contestó ni para entrar: ¿el ingreso se anota «en espera» o no?
 * (Integración y Revisión, 2026-12-21)
 *
 * Se anota sólo si el espejo tiene la apertura de HOY. Con la de ayer todavía
 * «abierta» (se captura cada hora) no se puede saber de qué día es, y anotarlo
 * con fecha de ayer lo mete en un corte que ya pasó.
 *
 * En ese caso no se escribe NINGUNA fila: nada salió hacia la caja, no hay nada
 * que frene el corte ni que `confirmar-pendientes-caja` recoja. Lo reintenta la
 * PERSONA con la misma clave (`reintenta: "persona"`).
 */
export type FilaDeLaClave = {
  id: number; anulado_at?: string | null; erp_movimiento_id?: number | null; forma_pago?: string | null;
} | null;

export type SinResponder =
  | { que: "esperar"; aper: string; dia: string }
  | { que: "contestar"; status: number; cuerpo: Record<string, unknown> };

export function cajaSinResponder(x: {
  fila: FilaDeLaClave; errFila: boolean;
  apertura: { erp_apertura_id?: number | string | null; abierta_el?: string | null } | null; errApertura: boolean;
  hoy: string; avisoEnEspera: string;
}): SinResponder {
  const dia = String(x.apertura?.abierta_el ?? "").slice(0, 10);
  if (!x.errApertura && x.apertura?.erp_apertura_id && dia === x.hoy) {
    return { que: "esperar", aper: String(x.apertura.erp_apertura_id), dia };
  }
  // No se pudo buscar la clave: no se puede jurar que no haya nada anotado.
  if (x.errFila) {
    return { que: "contestar", status: 503, cuerpo: { ok: false, sin_confirmar: true,
      error: "No se pudo revisar si ya estaba anotado. No lo repitas como otro: vuelve a intentarlo en un minuto." } };
  }
  const f = x.fila;
  if (f && !f.anulado_at) {
    const enEspera = !f.erp_movimiento_id && String(f.forma_pago ?? "EFECTIVO") === "EFECTIVO";
    return { que: "contestar", status: 200, cuerpo: { ok: true, repetido: true, movimiento_del_portal: f.id,
      movimiento_en_caja: f.erp_movimiento_id ?? null, ...(enEspera ? { en_espera: true, aviso: x.avisoEnEspera } : {}) } };
  }
  return { que: "contestar", status: 503, cuerpo: { ok: false, codigo: "caja_no_contesta", no_salio: true, reintenta: "persona",
    error: "La caja no respondió y no se anotó nada. Lo que escribiste sigue aquí: espera un minuto y vuelve a guardarlo." } };
}
