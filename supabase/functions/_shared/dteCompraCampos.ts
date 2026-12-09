// Los campos que se derivan del JSON de un DTE de compra al archivarlo en
// `purchase_dte_documents`. Viven acá desde el 2026-12-09 porque los usan DOS
// caminos de entrada: el correo (`sync-purchase-emails`) y la consulta al
// Ministerio de Hacienda (`traer-compra-de-hacienda`). Si cada uno los
// calculara a su manera, el mismo documento quedaría distinto según por dónde
// llegó — y `total_iva` ya tuvo ese bug una vez (ver abajo).

export const BUCKET_COMPRAS = "purchase-dte";

/** URL formato-public del bucket (regla del proyecto: nunca una firmada). */
export function urlDeCompra(path: string): string {
  const base = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "");
  return `${base}/storage/v1/object/public/${BUCKET_COMPRAS}/${path}`;
}

// Bug real 2026-07-23: total_iva se leía de resumen.totalIva, campo que NO
// existe en el esquema real del Ministerio de Hacienda — confirmado
// inspeccionando un CCF real (657B07BB...): resumen no tiene totalIva, el
// IVA vive dentro de resumen.tributos[] como {codigo: "20", valor: N}
// (código 20 = IVA en el catálogo de tributos de Hacienda). Resultado: 513
// de 516 documentos de julio 2026 tenían total_iva en NULL. Se prueba
// resumen.totalIva primero por si algún proveedor sí lo trae directo, y se
// cae a sumar tributos código 20.
export function extractTotalIva(json: any): number | null {
  const direct = json?.resumen?.totalIva;
  if (typeof direct === "number" && direct > 0) return direct;
  const tributos = json?.resumen?.tributos;
  if (!Array.isArray(tributos)) return null;
  const iva = tributos
    .filter((t: any) => t?.codigo === "20")
    .reduce((sum: number, t: any) => sum + (Number(t?.valor) || 0), 0);
  return iva > 0 ? iva : null;
}

// Fase 4 (PLAN-MEJORAS-DTE-PROVEEDORES-2026-07.md): concatena las
// descripciones (+ código, si existe) de cuerpoDocumento[] para permitir
// buscar por contenido del ítem. Únicas, unidas con " | ", tope ~8KB.
const ITEMS_TEXT_MAX_BYTES = 8 * 1024;

export function extractItemsText(json: any): string | null {
  const items = json?.cuerpoDocumento;
  if (!Array.isArray(items) || items.length === 0) return null;
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const it of items) {
    const desc = String(it?.descripcion ?? "").trim();
    if (!desc || seen.has(desc)) continue;
    seen.add(desc);
    parts.push(it?.codigo ? `${it.codigo} ${desc}` : desc);
  }
  if (parts.length === 0) return null;
  let text = parts.join(" | ");
  if (text.length > ITEMS_TEXT_MAX_BYTES) text = text.slice(0, ITEMS_TEXT_MAX_BYTES);
  return text;
}
