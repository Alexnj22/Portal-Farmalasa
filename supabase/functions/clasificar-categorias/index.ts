// Propone la categoría de cada producto sin categoría (ola de la venta, 11;
// usuario 2026-12-12). La categoría (`products.tipo_medicamento`) decide el
// canje de puntos y alimenta la venta cruzada.
//
// Sólo escribe el BORRADOR (`producto_categoria_propuestas`): nada cambia en
// el producto hasta que alguien con `productos_editar_datos` lo aprueba
// (`categoria_propuesta_decidir`). Las categorías salen de la tabla
// `product_categories`, nunca de una lista escrita aquí. Los productos que ya
// tienen categoría no se mandan.
//
//   { cuantos?: number (≤1000, 300 por defecto), lote?: number (≤80, 60) }
// Se corta a los 110 s y dice cuántos faltan: se vuelve a llamar hasta 0.
//
// x-cron-secret, --no-verify-jwt: la corre el servidor, no el navegador.

import { createClient } from "npm:@supabase/supabase-js@2";
import { checkCronSecret } from "../_shared/security.ts";
import { callGemini } from "../_shared/gemini.ts";

// Gemini y no Claude: `ANTHROPIC_API_KEY` no está en los secretos del proyecto
// (2026-12-12) y `GEMINI_API_KEY` sí. Clasificar por nombre no necesita
// pensar: presupuesto de pensamiento 0.
const MODELO = "gemini-2.5-flash";
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface Producto { id: number; nombre: string; principio_activo: string | null; laboratorio: string | null }
interface Categoria { id: number; nombre: string; canjea_puntos: boolean }

function instrucciones(cats: Categoria[], productos: Producto[]): string {
  return `Eres químico farmacéutico de una cadena de farmacias de El Salvador. Clasifica cada producto en UNA categoría de la lista, por su nombre comercial y su principio activo.

Categorías (id: nombre):
${cats.map((c) => `${c.id}: ${c.nombre}`).join("\n")}

Reglas:
- Usa sólo ids de la lista.
- Un medicamento va por su uso principal (p. ej. un antigripal con acetaminofén va en Antigripales; una crema con betametasona y clotrimazol, en Dermatológicos).
- Alimentos, golosinas, bebidas y helados van en Conveniencia.
- Si dudas, elige la más probable y baja la confianza.

Productos (id | nombre | principio activo | laboratorio):
${productos.map((p) => `${p.id} | ${p.nombre} | ${p.principio_activo ?? "-"} | ${p.laboratorio ?? "-"}`).join("\n")}

Responde SÓLO un arreglo JSON, un objeto por producto, sin texto alrededor:
[{"id": 123, "categoria_id": 9, "confianza": 0.9, "motivo": "máximo 80 caracteres"}]`;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "método no permitido" });
  if (!checkCronSecret(req)) return json(401, { error: "no autorizado" });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  let cuerpo: { cuantos?: number; lote?: number } = {};
  try { cuerpo = await req.json(); } catch { /* sin cuerpo: valores por defecto */ }
  const cuantos = Math.min(Math.max(Number(cuerpo.cuantos) || 300, 1), 1000);
  const lote = Math.min(Math.max(Number(cuerpo.lote) || 60, 5), 80);

  const { data: cats, error: eCat } = await admin.from("product_categories").select("id, nombre, canjea_puntos").order("id");
  if (eCat) return json(500, { error: `categorías: ${eCat.message}` });
  const { data: lista, error: eProd } = await admin.rpc("categoria_por_clasificar", { p_n: cuantos });
  if (eProd) return json(500, { error: `productos: ${eProd.message}` });
  const productos = (lista ?? []) as Producto[];

  const inicio = Date.now();
  let enviados = 0, guardadas = 0;
  const fallos: string[] = [];
  for (let i = 0; i < productos.length; i += lote) {
    if (Date.now() - inicio > 110_000) break;
    const parte = productos.slice(i, i + lote);
    try {
      const texto = await callGemini({
        prompt: instrucciones(cats as Categoria[], parte), model: MODELO, jsonOutput: true,
        temperature: 0, thinkingBudget: 0, timeoutMs: 90_000,
      });
      const propuestas = JSON.parse(texto.replace(/```json/gi, "").replace(/```/g, "").trim());
      if (!Array.isArray(propuestas)) throw new Error("la respuesta no es un arreglo");
      const { data: n, error } = await admin.rpc("categoria_propuestas_guardar", { p_propuestas: propuestas, p_modelo: MODELO });
      if (error) throw new Error(`guardar: ${error.message}`);
      guardadas += Number(n ?? 0);
      enviados += parte.length;
    } catch (e) {
      fallos.push(`productos ${parte[0]?.id}–${parte[parte.length - 1]?.id}: ${(e as Error).message.slice(0, 200)}`);
    }
  }
  const { data: resto, error: eResto } = await admin.rpc("categoria_por_clasificar", { p_n: 1000 });
  if (eResto) fallos.push(`contar lo que falta: ${eResto.message}`);
  return json(200, { enviados, guardadas, fallos, faltan: Array.isArray(resto) ? resto.length : null, ms: Date.now() - inicio });
});
