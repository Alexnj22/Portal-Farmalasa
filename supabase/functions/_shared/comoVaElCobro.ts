// En qué va el cobro de una preventa, leído ANTES de decidir nada (2026-12-25,
// revisión). Hasta que la lectura termine no se sabe: un fallo aquí nunca puede
// contestar «no se cobró», porque un toque anterior sí pudo cobrarla.
import type { CodigoDeCobro } from "./cobroGuardado.ts";

type Fila = Record<string, any>;
export type ComoVa = {
  codigo: CodigoDeCobro; error: string | null;
  pv: Fila | null;
  /** El cobro del portal, si empezó. */
  fila: Fila | null;
  /** Sin cobro del portal, pero la cobraron en la caja. */
  enLaCaja: Fila | null;
};

/**
 * ¿La caja ya facturó esta preventa? Es la misma venta: la factura llega con el
 * número de la preventa. Sólo cuenta la que vale como venta, igual que
 * `venta_valida` en la base; `anulada` = se leyó y ninguna vale.
 */
export async function facturaDeLaCaja(admin: any, pv: Fila): Promise<{ factura: Fila | null; anulada: boolean; error: string | null }> {
  if (!pv.externo_id) return { factura: null, anulada: false, error: null };
  const { data, error } = await admin.from("sales_invoices").select("id, estado, total")
    .eq("erp_invoice_id", String(pv.externo_id)).eq("branch_id", Number(pv.branch_id)).limit(5);
  if (error) return { factura: null, anulada: false, error: "No se pudo revisar si se facturó en la caja." };
  const factura = (data ?? []).find((f: Fila) => f.estado === "FINALIZADA") ?? null;
  return { factura, anulada: !factura && (data ?? []).length > 0, error: null };
}

export async function comoVaElCobro(admin: any, id: number): Promise<ComoVa> {
  const nada: ComoVa = { codigo: "NO_SE_SABE", error: null, pv: null, fila: null, enLaCaja: null };
  const { data: fila, error: eC } = await admin.from("cobro_kiosco_cobros").select("*").eq("preventa_id", id).maybeSingle();
  if (eC) return { ...nada, error: "No se pudo leer el cobro." };
  const { data: pv, error: ePv } = await admin.from("preventas")
    .select("id, branch_id, estado, sistema, origen, externo_id, externo_ref, total, customer_id, venta, destino, updated_at").eq("id", id).maybeSingle();
  if (ePv) return { ...nada, fila, error: "No se pudo leer la preventa." };
  if (fila) return { ...nada, codigo: fila.estado === "guardada" ? "GUARDADA" : "NO_SE_SABE", pv, fila };
  if (!pv) return { ...nada, codigo: "NO_SE_COBRO" };
  const { factura, anulada, error } = await facturaDeLaCaja(admin, pv);
  if (factura || (pv.estado === "facturada" && !anulada)) return { ...nada, pv, enLaCaja: cobradaEnLaCaja(pv, factura) };
  if (error) return { ...nada, pv, error };
  return { ...nada, codigo: "NO_SE_COBRO", pv };
}

/** Lo que se le contesta a la pantalla de una venta que cobró la caja. */
export const cobradaEnLaCaja = (pv: Fila, factura: Fila | null) => ({
  ya_cobrada: true, en_la_caja: true, referencia: pv.externo_ref ?? null,
  total: Number(factura?.total ?? pv.total ?? 0), ticket: null, copago: null,
});
