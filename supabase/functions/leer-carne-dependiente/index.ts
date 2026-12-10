// leer-carne-dependiente — el vencimiento del carné DIGITAL de dependiente de
// farmacia, leído de la ficha del Consejo (2026-12-10, pedido del usuario).
//
// Dos caminos:
//  · Navegador / app (sesión de un empleado con `staff_list` can_edit):
//    `{ url }` → `{ vence, expedicion }`. No escribe: la fecha se guarda con la
//    ficha, como cualquier otro dato del formulario.
//  · Cron mensual (secreto del circuito `sync`): `{ accion: "barrido" }`. Relee
//    cada carné vigente que no se leyó en 20 días —la ficha del Consejo se
//    actualiza sola cuando la persona reacredita, con la MISMA dirección— y
//    escribe `carne_dependiente_vence` sólo si cambió.
//
// El sitio es del gobierno: una dirección a la vez, con pausa, con plazo, y el
// barrido se corta con el primer 403/429 (memoria
// `feedback_sitio_externo_avisar_riesgo_de_bloqueo`).
//
// OJO AL REDESPLEGAR: va con `--no-verify-jwt` porque el cron no tiene sesión;
// el camino del navegador valida la sesión con `requireActiveEmployeeUser`.
import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser, requireInvokeSecret } from "../_shared/security.ts";
import { esCarneDelConsejo, fechasDelTextoDelCarne, type FechasDelCarne } from "../_shared/carneDependiente.ts";

const json = (req: Request, status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });

class Bloqueo extends Error {}

let unpdfPromise: Promise<typeof import("npm:unpdf@1.6.2")> | null = null;
const unpdf = () => {
  if (!unpdfPromise) unpdfPromise = import("npm:unpdf@1.6.2").catch((e) => { unpdfPromise = null; throw e; });
  return unpdfPromise;
};

async function leer(url: string): Promise<FechasDelCarne> {
  if (!esCarneDelConsejo(url)) throw new Error("La dirección no es un carné del Consejo.");
  const r = await fetch(url.trim(), { signal: AbortSignal.timeout(20_000), headers: { Accept: "application/pdf" } });
  if (r.status === 403 || r.status === 429) throw new Bloqueo(`El Consejo respondió ${r.status}.`);
  if (!r.ok) throw new Error(`El Consejo respondió ${r.status}.`);
  if (!/pdf/i.test(r.headers.get("content-type") || "")) throw new Error("La ficha del Consejo no devolvió un PDF.");
  const { getDocumentProxy, extractText } = await unpdf();
  const pdf = await getDocumentProxy(new Uint8Array(await r.arrayBuffer()));
  const { text } = await extractText(pdf, { mergePages: true });
  return fechasDelTextoDelCarne(Array.isArray(text) ? text.join(" ") : String(text || ""));
}

const POR_PASADA = 60;
const PAUSA_MS = 1_500;
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: getCorsHeaders(req) });
  if (req.method !== "POST") return json(req, 405, { error: "método no permitido" });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let cuerpo: any;
  try { cuerpo = await req.json(); } catch { return json(req, 400, { error: "cuerpo inválido" }); }

  try {
    if (cuerpo?.accion === "barrido") {
      if (!requireInvokeSecret(req, "sync")) return json(req, 401, { error: "sin credenciales" });
      const hace20 = new Date(Date.now() - 20 * 86_400_000).toISOString();
      const { data, error } = await admin.from("employees")
        .select("id, carne_dependiente_url, carne_dependiente_vence")
        .neq("status", "INACTIVO").not("carne_dependiente_url", "is", null)
        .or(`carne_dependiente_leido_el.is.null,carne_dependiente_leido_el.lt.${hace20}`)
        .order("carne_dependiente_leido_el", { ascending: true, nullsFirst: true })
        .limit(POR_PASADA);
      if (error) throw new Error(`leer las fichas: ${error.message}`);
      const inicio = Date.now();
      let leidos = 0, cambiados = 0, fallidos = 0, cortado: string | null = null;
      for (const e of data ?? []) {
        if (Date.now() - inicio > 120_000) break;   // el techo de la función es 150 s
        if (leidos || fallidos) await dormir(PAUSA_MS);
        try {
          const f = await leer(e.carne_dependiente_url as string);
          leidos++;
          const patch: Record<string, unknown> = { carne_dependiente_leido_el: new Date().toISOString() };
          if (f.vence && f.vence !== e.carne_dependiente_vence) { patch.carne_dependiente_vence = f.vence; cambiados++; }
          const { error: errUp } = await admin.from("employees").update(patch).eq("id", e.id);
          if (errUp) throw new Error(`guardar ${e.id}: ${errUp.message}`);
        } catch (err) {
          if (err instanceof Bloqueo) { cortado = err.message; break; }
          fallidos++;
          console.error("leer-carne-dependiente barrido", e.id, String(err));
        }
      }
      return json(req, cortado ? 503 : 200, { leidos, cambiados, fallidos, pendientes: (data ?? []).length - leidos - fallidos, cortado });
    }

    const empleado = await requireActiveEmployeeUser(req, admin);
    if (!empleado) return json(req, 401, { error: "Sesión inválida o empleado inactivo" });
    const permiso = await permisoDeModulo(admin, empleado.id, "staff_list", "can_edit");
    if (permiso.roto) return json(req, 503, { error: permiso.roto });
    if (!permiso.puede) return json(req, 403, { error: "No tienes permiso para editar fichas de personal." });
    const url = String(cuerpo?.url || "").trim();
    if (!esCarneDelConsejo(url)) return json(req, 400, { error: "Ese enlace no es un carné del Consejo." });
    const f = await leer(url);
    return json(req, 200, f);
  } catch (err) {
    console.error("leer-carne-dependiente", String(err));
    return json(req, 502, { error: "No se pudo leer el carné. Escribe la fecha a mano." });
  }
});
