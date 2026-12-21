// ─── Dónde vive el sistema de la caja ───────────────────────────────────────
//
// Un solo lugar para la dirección. En producción NO hay variable y queda la
// real. En el entorno de pruebas `ERP_BASE_URL` apunta a `erp-simulado` (la caja
// de mentira para simular un día entero, 2026-12-21, «si» del usuario).
//
// Doble freno: aunque alguien ponga la variable en producción, se ignora — la
// dirección sólo se cambia fuera del proyecto de producción.

const REAL = "https://clientesdte3.oss.com.sv";
const PROD_REF = "sacecdkdmsdvgqnrsett";

// `globalThis.Deno?` y no `Deno` a secas: este archivo también lo importan las
// pruebas de vitest (por los `_shared/erp-*.ts`), donde `Deno` no existe y la
// importación lanzaba. Sin Deno no hay variables: queda la real.
const variable = (k: string): string =>
  (globalThis as { Deno?: { env: { get(k: string): string | undefined } } }).Deno?.env.get(k) ?? "";

function origen(): string {
  const pedido = variable("ERP_BASE_URL").trim().replace(/\/+$/, "");
  const proyecto = variable("SUPABASE_URL").trim();
  // Falla cerrada: sin saber en qué proyecto corre, o si es producción, la real.
  if (!pedido || !proyecto || proyecto.includes(PROD_REF)) return REAL;
  return pedido;
}

/** `https://host` — sin barra final. */
export const ERP_ORIGEN = origen();
/** `https://host/farma_salud` — sin barra final. */
export const ERP_RAIZ = `${ERP_ORIGEN}/farma_salud`;
