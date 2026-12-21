// ─── esperar-impresion — la caja espera el aviso en vez de preguntar ─────────
//
// Diseño: docs/… «Impresión sin sondeo» v2 (2026-12-21, APTO de Revisión).
// La llama el agente de la caja con su `device + token` (no hay persona, por
// eso va con --no-verify-jwt y valida acá). Contesta `{hay, modo}`:
//   hay: true  → hay algo reclamable; la caja lo saca con `reclamar_impresion`.
//   hay: false → pasó la espera sin nada; la caja vuelve a llamar.
//   modo: 'sondeo' → el interruptor está apagado: la caja sigue escalonada.
//
// Orden que evita perder un ticket: suscribirse → esperar SUBSCRIBED → recién
// entonces preguntar si hay algo → esperar el aviso. Un ticket que entra entre
// la pregunta y la espera ya tiene a quién avisarle.
import { createClient } from "npm:@supabase/supabase-js@2";

const ESPERA_MS = 50_000;
const SUSCRIPCION_MS = 3_000;
const MIRAR_CADA_MS = 5_000;   // si Realtime no se arma: mirar la cola

const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Sólo POST." }, 405);
  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "Cuerpo inválido." }, 400); }
  const device = String(body.device ?? ""), token = String(body.token ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(device) || !/^[0-9a-f-]{36}$/i.test(token)) return json({ error: "Caja no reconocida." }, 401);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });
  const estado = async () => {
    const { data, error } = await admin.rpc("impresion_esperar_estado", {
      p_device: device, p_token: token,
      p_version: body.version ? String(body.version).slice(0, 12) : null,
      p_canal: body.canal ? String(body.canal).slice(0, 80) : null,
    });
    if (error) return { error };
    return { data: data as { branch_id: number; modo: string; hay: boolean } };
  };

  // Primero validar (y latir): sin caja válida no se abre ningún canal.
  const primero = await estado();
  if (primero.error) {
    const desconocida = /Caja no reconocida/.test(primero.error.message);
    if (!desconocida) console.error("[esperar-impresion] estado:", primero.error.message);
    return json({ error: desconocida ? "Caja no reconocida." : "No se pudo leer la cola." }, desconocida ? 401 : 503);
  }
  const { branch_id, modo } = primero.data!;
  if (modo !== "espera") return json({ hay: primero.data!.hay, modo: "sondeo" });

  let avisar: (() => void) | null = null;
  const aviso = new Promise<void>((r) => { avisar = r; });
  const canal = admin.channel(`impresion:${branch_id}`, { config: { private: true } })
    .on("broadcast", { event: "hay" }, () => avisar?.());
  const suscrito = await new Promise<boolean>((r) => {
    const t = setTimeout(() => r(false), SUSCRIPCION_MS);
    canal.subscribe((s) => { if (s === "SUBSCRIBED") { clearTimeout(t); r(true); } });
  });

  let reloj: ReturnType<typeof setTimeout> | undefined;
  try {
    // Con la suscripción armada (o sin ella), se mira la cola UNA vez antes de esperar.
    const ahora = await estado();
    if (ahora.error) return json({ error: "No se pudo leer la cola." }, 503);
    if (ahora.data!.hay) return json({ hay: true, modo: "espera" });

    const fin = Date.now() + ESPERA_MS;
    if (suscrito) {
      const hubo = await Promise.race([aviso.then(() => true), new Promise<boolean>((r) => { reloj = setTimeout(() => r(false), ESPERA_MS); })]);
      return json({ hay: hubo, modo: "espera" });
    }
    // Sin Realtime: peor, pero sirve. Mirar la cola cada 5 s hasta el final.
    // El tipo de llave (JWT o sb_secret), nunca la llave: si un día Realtime
    // rechaza el canal privado por la llave, esto lo dice en el registro.
    const llave = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "").startsWith("eyJ") ? "jwt" : "sb_secret";
    console.warn(`[esperar-impresion] sin suscripción (llave ${llave}), mirando la cola`);
    while (Date.now() < fin) {
      await new Promise((r) => setTimeout(r, MIRAR_CADA_MS));
      const m = await estado();
      if (m.error) return json({ error: "No se pudo leer la cola." }, 503);
      if (m.data!.hay) return json({ hay: true, modo: "espera" });
    }
    return json({ hay: false, modo: "espera" });
  } finally {
    if (reloj) clearTimeout(reloj);
    // Cerrar el canal no cambia la respuesta, pero si falla se anota: un canal
    // que queda abierto por llamada se nota en Realtime.
    const cerrado = await admin.removeChannel(canal).catch((e: Error) => e.message);
    if (cerrado !== "ok") console.warn("[esperar-impresion] removeChannel:", cerrado);
  }
});
