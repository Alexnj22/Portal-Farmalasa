// Escribe «para qué sirve» cada combinación de principios activos (ola de la
// venta, 16; usuario 2026-12-12). Sólo BORRADOR (`principio_descripciones`):
// nada se muestra hasta que alguien con `productos_editar_datos` lo aprueba
// (`descripcion_decidir`). La clave sale de `principio_clave` en la base.
//
//   { cuantos?: number (≤1000, 200 por defecto), lote?: number (≤60, 40) }
// Se corta a los 110 s y dice cuántas faltan: se vuelve a llamar hasta 0.
//
// x-cron-secret, --no-verify-jwt: la corre el servidor, no el navegador.

import { createClient } from "npm:@supabase/supabase-js@2";
import { checkCronSecret } from "../_shared/security.ts";
import { callGemini } from "../_shared/gemini.ts";

// Gemini: `ANTHROPIC_API_KEY` no está en los secretos del proyecto (2026-12-12).
const MODELO = "gemini-2.5-flash";
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface Clave { clave: string; ejemplos: string[] }

function instrucciones(claves: Clave[]): string {
  return `Eres químico farmacéutico de una cadena de farmacias de El Salvador. Para cada principio activo (o combinación), escribe para qué sirve, para que quien vende se lo explique al cliente.

Reglas:
- Español, tú, frases cortas y directas. Una o dos frases, máximo 220 caracteres.
- Di el uso principal aprobado. Sin dosis, sin marcas, sin promesas de curación.
- Si es una combinación, di el uso de la combinación, no de cada uno.
- Si es venta bajo receta o tiene riesgos importantes, no lo menciones: eso lo marca el portal aparte.
- Si no reconoces el principio activo, responde texto vacío "" para ese número.

Principios activos (número | principio activo | productos de ejemplo):
${claves.map((c, i) => `${i + 1} | ${c.clave} | ${(c.ejemplos ?? []).join("; ")}`).join("\n")}

Responde SÓLO un arreglo JSON, un objeto por número:
[{"n": 1, "texto": "Calma el dolor leve o moderado, baja la fiebre y reduce la inflamación."}]`;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "método no permitido" });
  if (!checkCronSecret(req)) return json(401, { error: "no autorizado" });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  let cuerpo: { cuantos?: number; lote?: number } = {};
  try { cuerpo = await req.json(); } catch { /* sin cuerpo: valores por defecto */ }
  const cuantos = Math.min(Math.max(Number(cuerpo.cuantos) || 200, 1), 1000);
  const lote = Math.min(Math.max(Number(cuerpo.lote) || 40, 5), 60);

  const { data: lista, error: eLista } = await admin.rpc("descripciones_por_escribir", { p_n: cuantos });
  if (eLista) return json(500, { error: `claves: ${eLista.message}` });
  const claves = (lista ?? []) as Clave[];

  const inicio = Date.now();
  let enviadas = 0, guardadas = 0;
  const fallos: string[] = [];
  for (let i = 0; i < claves.length; i += lote) {
    if (Date.now() - inicio > 110_000) break;
    const parte = claves.slice(i, i + lote);
    try {
      const texto = await callGemini({
        prompt: instrucciones(parte), model: MODELO, jsonOutput: true, temperature: 0.2, thinkingBudget: 0, timeoutMs: 90_000,
      });
      const filas = JSON.parse(texto.replace(/```json/gi, "").replace(/```/g, "").trim());
      if (!Array.isArray(filas)) throw new Error("la respuesta no es un arreglo");
      // Se empareja por NÚMERO: las claves largas (multivitamínicos) el modelo
      // no las copia igual, y se guarda siempre la clave NUESTRA.
      const propias = filas
        .map((f: { n?: number; texto?: string }) => ({ clave: parte[Number(f?.n) - 1]?.clave, texto: f?.texto }))
        .filter((f: { clave?: string }) => !!f.clave);
      if (!propias.length) throw new Error(`ninguna respuesta coincide; vino: ${JSON.stringify(filas).slice(0, 150)}`);
      const { data: n, error } = await admin.rpc("descripciones_guardar", { p_filas: propias, p_modelo: MODELO });
      if (error) throw new Error(`guardar: ${error.message}`);
      guardadas += Number(n ?? 0);
      enviadas += parte.length;
    } catch (e) {
      fallos.push(`${parte[0]?.clave} … ${parte[parte.length - 1]?.clave}: ${(e as Error).message.slice(0, 200)}`);
    }
  }
  const { data: resto, error: eResto } = await admin.rpc("descripciones_por_escribir", { p_n: 1000 });
  if (eResto) fallos.push(`contar lo que falta: ${eResto.message}`);
  return json(200, { enviadas, guardadas, fallos, faltan: Array.isArray(resto) ? resto.length : null, ms: Date.now() - inicio });
});
