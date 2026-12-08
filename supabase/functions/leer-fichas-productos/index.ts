// Lee la ficha completa de productos y guarda su copia en el portal
// (`producto_ficha` y `producto_presentaciones`, ver `_shared/ficha-copia.ts`).
// Paso 1 de docs/PLAN-PRESENTACIONES-VINETAS-Y-PRECIOS-2026-12-07.md: la copia
// del catálogo no distingue dos presentaciones del mismo tipo ni trae el código
// de cada una; la ficha sí.
//
//   { product_ids?: number[], cuantos?: number }
// Sin ids lee las que nunca se leyeron y después las leídas hace más tiempo
// (`fichas_por_leer`). Una sola petición por producto, de a una (no en
// paralelo), y se corta a los 110 s devolviendo lo que quedó pendiente.
//
// ADMIN_INVOKE_SECRET, --no-verify-jwt: no la llama el navegador.

import { createClient } from "npm:@supabase/supabase-js@2";
import { requireInvokeSecret } from "../_shared/security.ts";
import { login as entrarAlSistema } from "../_shared/erp-dte.ts";
import { leerFichaDe } from "../_shared/erp-regulado.ts";
import { guardarCopiaDeFicha } from "../_shared/ficha-copia.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "método no permitido" });
  if (!requireInvokeSecret(req)) return json(401, { error: "no autorizado" });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  let cuerpo: any = {};
  try { cuerpo = await req.json(); } catch { /* sin cuerpo: usa los de por defecto */ }

  const { data: conectado, error: errCon } = await admin.rpc("erp_conectado", { p_circuito: "catalogo" });
  if (errCon) return json(500, { error: `leer el interruptor: ${errCon.message}` });
  if (conectado === false) return json(200, { omitido: "el catálogo está desconectado del sistema" });

  let ids: number[] = (Array.isArray(cuerpo?.product_ids) ? cuerpo.product_ids : [])
    .map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, 200);
  if (!ids.length) {
    const cuantos = Math.min(Math.max(Number(cuerpo?.cuantos) || 40, 1), 200);
    const { data, error } = await admin.rpc("fichas_por_leer", { p_n: cuantos });
    if (error) return json(500, { error: `fichas_por_leer: ${error.message}` });
    ids = (data ?? []) as number[];
  }

  const inicio = Date.now();
  const cookie = await entrarAlSistema();
  let leidas = 0, cambios = 0;
  const fallos: { id: number; error: string }[] = [];
  const pendientes: number[] = [];
  for (const id of ids) {
    if (Date.now() - inicio > 110_000) { pendientes.push(id); continue; }
    try {
      const f = await leerFichaDe(cookie, id);
      cambios += await guardarCopiaDeFicha(admin, f);
      leidas++;
    } catch (e) {
      fallos.push({ id, error: (e as Error).message.slice(0, 200) });
    }
  }
  return json(200, { leidas, cambios, fallos, pendientes, ms: Date.now() - inicio });
});
