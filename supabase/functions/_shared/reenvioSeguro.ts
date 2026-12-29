import { secretoDeCircuito } from "./security.ts";

/**
 * ¿Se puede armar OTRA preventa por una que ya no está en la caja? (2026-12-25)
 *
 * Que haya salido de la lista no dice si la cobraron o la borraron: la factura
 * entra al portal con la lectura de cada minuto (medido en 3,000 ventas: 31 s la
 * mitad, 68 s la que más se acerca al peor caso). Buscarla antes de esa lectura
 * y no hallarla no prueba nada, y crear otra es cobrar la venta dos veces.
 *
 * Por eso se pide una lectura AQUÍ, que por fuerza empieza después de haber
 * visto que ya no estaba, y sólo si termina bien se le cree a que no hay
 * factura. Una lectura que ya venía corriendo no cuenta: pudo leer la lista
 * antes del cobro. Ante cualquier duda, no.
 */
export const NO_SE_SABE_SI_LA_COBRARON = "Todavía no se sabe si la cobraron. Espera un minuto.";

export type Lectura = { branchId: number; fini: string; ffin: string };
type Respuesta = { puede: true } | { puede: false; motivo: string };

const diaSV = (ms: number) => new Date(ms - 6 * 3600_000).toISOString().slice(0, 10);

/**
 * Lee las facturas de UNA sucursal y espera a que termine. `true` sólo si la
 * respuesta dice que esa sucursal se leyó y trajo facturas: con cero no se
 * distingue «no hubo ventas» de «el listado vino vacío». Nunca lanza.
 */
export async function leerFacturas({ branchId, fini, ffin }: Lectura): Promise<boolean> {
  const secreto = secretoDeCircuito("sync");
  if (!secreto) { console.error("[reenvioSeguro] falta SYNC_INVOKE_SECRET"); return false; }
  try {
    const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/sync-dte-sales`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secreto}` },
      body: JSON.stringify({ branchId, fini, ffin }),
      signal: AbortSignal.timeout(45_000),
    });
    if (!r.ok) { console.error(`[reenvioSeguro] leer ${branchId}: HTTP ${r.status}`); return false; }
    const j = await r.json();
    const suya = (Array.isArray(j?.results) ? j.results : [])
      .find((x: { branchId?: unknown }) => Number(x?.branchId) === branchId);
    const bien = Boolean(suya) && !suya.error && Number(suya.total) > 0;
    if (!bien) console.error(`[reenvioSeguro] leer ${branchId}: ${suya?.error ?? `total ${suya?.total ?? "sin dato"}`}`);
    return bien;
  } catch (e) {
    console.error(`[reenvioSeguro] leer ${branchId}: ${(e as Error).message}`);
    return false;
  }
}

/**
 * Se llama DESPUÉS de comprobar que la preventa ya no está en la caja.
 * `fechas`: cuándo se creó y cuándo se envió. Manda la más vieja, porque la de
 * envío cambia con cada corrección; y se lee desde el día anterior, por si la
 * caja factura con la fecha en que se abrió.
 */
export async function sePuedeReenviar(
  // deno-lint-ignore no-explicit-any
  admin: any, p: { branchId: number; externoId: string; fechas: (string | null)[] },
  leer: (l: Lectura) => Promise<boolean> = leerFacturas,
): Promise<Respuesta> {
  const facturada = async (): Promise<boolean | null> => {
    const { data, error } = await admin.from("sales_invoices").select("id")
      .eq("erp_invoice_id", p.externoId).eq("branch_id", p.branchId).limit(1);
    if (error) { console.error("[reenvioSeguro] buscar la factura:", error.message); return null; }
    return Array.isArray(data) ? data.length > 0 : null;
  };
  const no = { puede: false as const, motivo: NO_SE_SABE_SI_LA_COBRARON };
  const si = { puede: false as const, motivo: "Esa preventa ya se facturó. En un momento sale como facturada." };

  const antes = await facturada();
  if (antes === null) return no;
  if (antes) return si;

  const desde = Math.min(...p.fechas.map((f) => Date.parse(f ?? "")).filter(Number.isFinite));
  if (!Number.isFinite(desde)) { console.error("[reenvioSeguro] la preventa no dice de cuándo es"); return no; }
  const leida = await leer({ branchId: p.branchId, fini: diaSV(desde - 24 * 3600_000), ffin: diaSV(Date.now()) })
    .catch(() => false);
  if (leida !== true) return no;

  const despues = await facturada();
  if (despues === null) return no;
  return despues ? si : { puede: true };
}
