// Oculta las presentaciones REPETIDAS de un producto: dos o más visibles con el
// mismo tipo (por nombre), las mismas unidades, el mismo costo, los mismos 7 precios y la
// misma descripción (2026-12-07, lo pidió el usuario: «si tiene el mismo tipo,
// precio, y todo, ocultalos»). Dos presentaciones iguales con distinto Regular
// NO son repetidas: son viñetas distintas y se quedan.
//
// Herramienta que se corre a mano (ADMIN_INVOKE_SECRET), por tandas:
//   { product_ids: number[], aplicar?: boolean }   máx. 40 por llamada
// Sin `aplicar` sólo dice qué haría. Con `aplicar`:
//   - relee la ficha EN VIVO de cada producto (la copia puede estar vieja) y
//     decide sobre lo que lee, nunca sobre la copia;
//   - de cada grupo se queda la que tiene código de barras, y si ninguna o
//     todas lo tienen igual, la más vieja (id menor). Si dos tienen códigos
//     DISTINTOS el grupo no se toca: no son «todo igual»;
//   - oculta (nunca borra) con `ocultarPresentacion`, que relee después y
//     lanza si no quedó oculta, y nunca deja al producto sin presentación;
//   - firma en audit_logs. La copia la pone al día sync-products (10 min).
// Correrla dos veces no hace nada la segunda: lo ya oculto no está visible.
//
// Con algún precio distinto NO es repetida: es otra presentación y se queda
// (regla del usuario, 2026-12-22). Vale también para la de abajo.
//
// Una sola, elegida por su número (2026-12-21):
//   { product_id, id_prp, precios: [7], motivo, aplicar?: boolean }
// `precios` son los que tiene hoy la que se va a ocultar: si la ficha en vivo no
// dice lo mismo, no se toca. Tiene que quedar otra igual a la vista.
//
// Va con --no-verify-jwt: no la llama el navegador.

import { createClient } from "npm:@supabase/supabase-js@2";
import { requireInvokeSecret } from "../_shared/security.ts";
import { login as entrarAlSistema } from "../_shared/erp-dte.ts";
import { type Ficha, leerFichaDe } from "../_shared/erp-regulado.ts";
import { ocultarPresentacion } from "../_shared/erp-ficha.ts";
import { gemelasVisibles } from "../_shared/presentacionRepetida.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const num = (s: string) => {
  const n = Number(String(s ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : NaN;
};

type Pres = Ficha["presentaciones"][number];

// El tipo se compara por el del catálogo del portal, no por id: el del sistema
// de origen tiene «CAJA» cuatro veces y «CAJA X 30 TAB», «LATA X 850 G»…
let tipos = new Map<string, string>();
let canonicos = new Set<string>();
const tipoDe = (idPp: string) => tipos.get(idPp) ?? `#${idPp}`;

const clave = (p: Pres) => [
  tipoDe(p.id_pp),
  num(p.unidad),
  num(p.costo).toFixed(4),
  p.precios.map((x) => num(x).toFixed(4)).join("|"),
  p.des.toUpperCase().replace(/\s+/g, ""),
].join("~");

interface Plan { id_prp: string; queda: string; tipo: string; des: string }

function planDe(f: Ficha): { ocultar: Plan[]; saltados: string[] } {
  const visibles = f.presentaciones.filter((p) => p.exis && !p.oculta && p.id_prp !== "0");
  const grupos = new Map<string, Pres[]>();
  for (const p of visibles) {
    if ([num(p.unidad), num(p.costo), ...p.precios.map(num)].some(Number.isNaN)) continue;
    const k = clave(p);
    grupos.set(k, [...(grupos.get(k) ?? []), p]);
  }
  const ocultar: Plan[] = [];
  const saltados: string[] = [];
  for (const g of grupos.values()) {
    if (g.length < 2) continue;
    // «7410031493116.00» es el mismo código mal escrito: se compara sin el «.00»
    // y, de quedarse una, se queda la que lo tiene bien escrito.
    const limpio = (b: string) => b.trim().replace(/\.0+$/, "");
    const tiene = (p: Pres) => { const b = limpio(p.bar); return !!b && b !== "0"; };
    const codigos = new Set(g.map((p) => limpio(p.bar)).filter((b) => b && b !== "0"));
    if (codigos.size > 1) { saltados.push(`${g[0].des}: códigos distintos (${[...codigos].join(", ")})`); continue; }
    const orden = [...g].sort((a, b) =>
      (tiene(b) ? 1 : 0) - (tiene(a) ? 1 : 0)
      || (/\.0+$/.test(a.bar.trim()) ? 1 : 0) - (/\.0+$/.test(b.bar.trim()) ? 1 : 0)
      || (canonicos.has(b.id_pp) ? 1 : 0) - (canonicos.has(a.id_pp) ? 1 : 0)
      || Number(a.id_prp) - Number(b.id_prp));
    const queda = orden[0];
    for (const p of orden.slice(1)) ocultar.push({ id_prp: p.id_prp, queda: queda.id_prp, tipo: tipoDe(p.id_pp), des: p.des });
  }
  return { ocultar, saltados };
}

// deno-lint-ignore no-explicit-any
async function ocultarUna(admin: any, cookie: string, c: any, aplicar: boolean) {
  const id = Number(c.product_id), idPrp = String(c.id_prp), motivo = String(c.motivo ?? "").trim();
  const precios: number[] = Array.isArray(c.precios) ? c.precios.map(Number) : [];
  if (!Number.isInteger(id) || id <= 0 || !/^[1-9]\d*$/.test(idPrp)) return json(400, { error: "van product_id e id_prp" });
  if (precios.length !== 7 || precios.some(Number.isNaN)) return json(400, { error: "van los 7 precios de hoy" });
  if (motivo.length < 10) return json(400, { error: "va el motivo" });
  const f = await leerFichaDe(cookie, id);
  const esta = f.presentaciones.find((p) => p.exis && p.id_prp === idPrp);
  if (!esta) return json(404, { error: "esa presentación no está en el producto" });
  if (esta.oculta) return json(200, { aplicar, ya_estaba: true });
  if (esta.precios.some((x, k) => Math.abs(num(x) - precios[k]) >= 0.005 || Number.isNaN(num(x))))
    return json(409, { error: "los precios de hoy no son los que se pidieron: no se tocó nada", hoy: esta.precios });
  const quedan = gemelasVisibles(f, idPrp).map((p) => p.id_prp);
  if (!quedan.length) return json(409, { error: "no hay otra igual a la vista, con los mismos precios: no se tocó nada" });
  if (!aplicar) return json(200, { aplicar, ocultaria: idPrp, quedan });
  await ocultarPresentacion(cookie, id, idPrp, true);
  const { error } = await admin.from("audit_logs").insert({
    action: "PRESENTACION_REPETIDA_OCULTA", target_id: String(id), user_id: null,
    user_name: "Limpieza de presentaciones repetidas", source: "ADMIN_PANEL", severity: "INFO",
    details: { producto: f.nombre, ocultas: [{ id_prp: idPrp, queda: quedan[0], des: esta.des, precios: esta.precios }], motivo },
  });
  // Ya está oculta: que el registro falle se dice, no se calla.
  return json(200, { aplicar, oculta: idPrp, quedan, sin_registro: error ? error.message : undefined });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "método no permitido" });
  if (!requireInvokeSecret(req)) return json(401, { error: "no autorizado" });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  let cuerpo: any;
  try { cuerpo = await req.json(); } catch { return json(400, { error: "cuerpo inválido" }); }
  const ids: number[] = (Array.isArray(cuerpo?.product_ids) ? cuerpo.product_ids : [])
    .map(Number).filter((n: number) => Number.isInteger(n) && n > 0);
  const una = cuerpo?.id_prp != null;
  if (!una && (!ids.length || ids.length > 40)) return json(400, { error: "product_ids: entre 1 y 40" });
  const aplicar = cuerpo?.aplicar === true;

  const { data: conectado, error: errCon } = await admin.rpc("erp_conectado", { p_circuito: "catalogo" });
  if (errCon) return json(500, { error: `leer el interruptor: ${errCon.message}` });
  if (conectado === false) return json(409, { error: "el catálogo está desconectado del sistema" });

  if (una) {
    try { return await ocultarUna(admin, await entrarAlSistema(), cuerpo, aplicar); }
    catch (e) { return json(502, { error: (e as Error).message }); }
  }

  // Desde 2026-12-08 el tipo es el del catálogo del portal (`presentacion_tipos`):
  // «LATA X 850 G» y «LATA» son la misma Lata. De cada grupo se queda, a igual
  // código, la que usa el id del tipo con que el portal escribe (`erp_id`).
  const { data: cat, error: errCat } = await admin.from("presentacion_tipo_erp")
    .select("erp_id, presentacion_tipos!inner(nombre, erp_id)");
  if (errCat) return json(500, { error: `leer los tipos: ${errCat.message}` });
  tipos = new Map((cat ?? []).map((t: any) => [String(t.erp_id), String(t.presentacion_tipos.nombre)]));
  canonicos = new Set((cat ?? []).map((t: any) => String(t.presentacion_tipos.erp_id)));

  const inicio = Date.now();
  const cookie = await entrarAlSistema();
  const resultados: unknown[] = [];
  const pendientes: number[] = [];

  for (const id of ids) {
    if (Date.now() - inicio > 110_000) { pendientes.push(id); continue; }
    try {
      const f = await leerFichaDe(cookie, id);
      const { ocultar, saltados } = planDe(f);
      if (!aplicar || !ocultar.length) { resultados.push({ id, nombre: f.nombre, ocultaria: ocultar, saltados }); continue; }
      const hechas: Plan[] = [];
      let fallo: string | null = null;
      for (const p of ocultar) {
        try {
          await ocultarPresentacion(cookie, id, p.id_prp, true);
          hechas.push(p);
          // La copia (`product_precios`) no se toca acá: su `id` no es el del
          // sistema, y sync-products la pone al día cada 10 minutos.
        } catch (e) { fallo = (e as Error).message; break; }
      }
      if (hechas.length) {
        const { error } = await admin.from("audit_logs").insert({
          action: "PRESENTACION_REPETIDA_OCULTA", target_id: String(id), user_id: null,
          user_name: "Limpieza de presentaciones repetidas", source: "ADMIN_PANEL", severity: "INFO",
          details: { producto: f.nombre, ocultas: hechas, motivo: "mismo tipo, unidades, costo, precios y descripción" },
        });
        if (error) console.error("[ocultar-repetidas] audit_logs:", error.message);
      }
      resultados.push({ id, nombre: f.nombre, ocultas: hechas, saltados, fallo });
    } catch (e) {
      resultados.push({ id, fallo: (e as Error).message });
    }
  }
  return json(200, { aplicar, resultados, pendientes });
});
