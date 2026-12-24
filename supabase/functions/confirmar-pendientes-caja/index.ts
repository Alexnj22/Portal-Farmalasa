// Lo que quedó «no se sabe» con la caja se confirma solo (decisión del
// usuario, 2026-12-21): «Lo incierto se resuelve SOLO… pregunta a la caja…
// si está, confirma; si seguro no está, lo suelta… si no contesta, reintenta
// al minuto siguiente. Nunca reenvía sin preguntar antes.»
//
// La llama el tick de cada minuto (`confirmar-pendientes-caja` en
// cron_tick_minuto) SÓLO cuando `caja_hay_por_confirmar()` dice que hay algo:
// sin pendientes, cero peticiones.
//
// Qué mira, y por qué no hay ambigüedad:
//   · Cobro del kiosco y solventación: el id de la venta (`externo_id`) lo
//     pone la caja al crear la preventa, ANTES de cobrar. Es el mismo
//     `erp_invoice_id` que trae el sync de ventas. Entonces:
//       - la venta está en ventas            → se cobró: se confirma;
//       - sigue viva como preventa en la caja → no se finalizó: se suelta al
//         paso de antes, para que la persona la vuelva a cobrar;
//       - ni una ni otra, o la caja no contesta → se espera al minuto
//         siguiente (puede estar facturada y el sync todavía no la trajo).
//     Un cobro mixto con abonos no se confirma solo: los abonos los hace el
//     cobro, y confirmarlo acá los saltaría.
//   · A los 30 min sin decidir: aviso al jefe de sucursal y a Soporte, una vez.
//     Desde ahí lo resuelve administración a mano (`donde = 'resolver'` en el
//     juez `caja_dinero_sin_confirmar`).
//
// NUNCA escribe en la caja: sólo lee la lista de preventas y la base.
//
//   · El copago de Mapfre de una venta ya cobrada (2026-12-24): cuando llega la
//     factura le pide a `operar-caja` que lo anote. Lo escribe ella, una sola
//     vez; acá sólo se dice qué preventa (`copago_mapfre_tomar`/`_cerrar`).
import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders, requireInvokeSecret, secretoDeCircuito } from "../_shared/security.ts";
import { getCortesCreds } from "../_shared/creditos.ts";
import { preventaVivaEnLaCaja, sesionDeCaja } from "../_shared/preventaCaja.ts";
import { conReporte } from "../_shared/errores.ts";

const PRESUPUESTO_MS = 100_000;
const MIN_QUIETO = 3 * 60_000;       // un cobro en curso de verdad no se toca
const AVISO_A_LOS = 30 * 60_000;
// Pasado el aviso se pregunta cada 10 min y no cada minuto. Los mismos 32 min
// de `caja_hay_por_confirmar()`: se mueven juntos.
const CADA_MINUTO_HASTA = 32 * 60_000;

// deno-lint-ignore no-explicit-any
type Admin = any;
type Fila = Record<string, any>;
type Veredicto = "cobrada" | "no_cobrada" | "no_se_sabe";

Deno.serve(conReporte("confirmar-pendientes-caja", async (req) => {
  const cors = getCorsHeaders(req);
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, error: "Método no permitido." }, 405);
  if (!requireInvokeSecret(req, "sync")) return json({ ok: false, error: "No autorizado." }, 401);

  const admin: Admin = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
  const arranque = Date.now();
  const copagos = await anotarCopagos(admin, arranque);
  const quieto = new Date(arranque - MIN_QUIETO).toISOString();
  // Pasado un día ya no se pregunta a la caja cada minuto: es de administración.
  const tope = new Date(arranque - 24 * 3600_000).toISOString();

  const [kio, sol] = await Promise.all([
    admin.from("cobro_kiosco_cobros").select("preventa_id, branch_id, externo_id, estado, respuestas, detalle, numero, created_at, updated_at")
      .in("estado", ["cobrando", "finalizando", "incierta"]).lt("updated_at", quieto).gt("updated_at", tope).order("updated_at").limit(50),
    admin.from("solventaciones").select("id, branch_id, externo_id, estado, respuestas, numero, created_at, updated_at")
      .in("estado", ["cobrando", "incierta"]).not("externo_id", "is", null).lt("updated_at", quieto).gt("updated_at", tope).order("updated_at").limit(50),
  ]);
  if (kio.error) throw new Error(`leer los cobros: ${kio.error.message}`);
  if (sol.error) throw new Error(`leer las solventaciones: ${sol.error.message}`);

  const toca = (f: Fila) => arranque - Date.parse(f.updated_at) < CADA_MINUTO_HASTA || new Date(arranque).getUTCMinutes() % 10 === 0;
  const pendientes = [
    ...(kio.data ?? []).map((f: Fila) => ({ tipo: "kiosco" as const, f })),
    ...(sol.data ?? []).map((f: Fila) => ({ tipo: "solventacion" as const, f })),
  ].filter((p) => toca(p.f));
  if (!pendientes.length) return json({ ok: true, revisados: 0, copagos });

  // Una sesión de la caja por sucursal, y sólo si hace falta.
  const { data: mapa, error: eMapa } = await admin.from("erp_sucursal_map")
    .select("branch_id, erp_sucursal_id").eq("es_bodega", false);
  if (eMapa) throw new Error(`leer las sucursales: ${eMapa.message}`);
  const salaDeCaja = new Map<number, number>((mapa ?? []).map((m: Fila) => [Number(m.branch_id), Number(m.erp_sucursal_id)]));
  const sesiones = new Map<number, Awaited<ReturnType<typeof sesionDeCaja>> | null>();
  const sesion = async (branch: number) => {
    if (!sesiones.has(branch)) {
      const erp = salaDeCaja.get(branch);
      try {
        const { username, password } = getCortesCreds();
        sesiones.set(branch, erp ? await sesionDeCaja(username, password, erp) : null);
      } catch (e) {
        console.error(`[confirmar-pendientes-caja] sala ${branch}: sin sesión: ${(e as Error).message}`);
        sesiones.set(branch, null);
      }
    }
    return sesiones.get(branch) ?? null;
  };

  const resultados: Fila[] = [];
  for (const p of pendientes) {
    if (Date.now() - arranque > PRESUPUESTO_MS) break;
    const f = p.f;
    const branch = Number(f.branch_id);
    let veredicto: Veredicto = "no_se_sabe";
    let correlativo: string | null = null;
    let porque = "";
    try {
      // 1) ¿Está en ventas? Es el dato más firme: la caja ya la facturó.
      const { data: venta, error: eV } = await admin.from("sales_invoices").select("id, correlativo, estado")
        .eq("erp_invoice_id", String(f.externo_id)).eq("branch_id", branch).limit(1);
      if (eV) throw new Error(`leer ventas: ${eV.message}`);
      let valida = false;
      if (venta?.length) {
        const { data: v, error: eVal } = await admin.rpc("venta_valida", { p_estado: venta[0].estado });
        if (eVal) throw new Error(`revisar la venta: ${eVal.message}`);
        valida = v === true;
      }
      if (venta?.length && !valida) {
        // Una venta anulada no prueba un cobro: lo decide administración.
        porque = `la venta está ${String(venta[0].estado ?? "").toLowerCase() || "sin estado"} en ventas`;
      } else if (venta?.length) {
        veredicto = "cobrada"; correlativo = venta[0].correlativo ?? null; porque = "la venta está en ventas";
      } else {
        // 2) ¿Sigue viva como preventa en la caja? Entonces no se finalizó.
        const http = await sesion(branch);
        if (!http) { porque = "sin sesión de la caja"; }
        else {
          const viva = await preventaVivaEnLaCaja(http, String(f.externo_id), null);
          if (viva.viva) { veredicto = "no_cobrada"; porque = "sigue como preventa en la caja"; }
          else porque = viva.motivo;
        }
      }
    } catch (e) {
      porque = `la caja no contestó: ${(e as Error).message}`.slice(0, 200);
    }

    const r = await aplicar(admin, p.tipo, f, veredicto, correlativo, porque);
    resultados.push({ tipo: p.tipo, id: p.tipo === "kiosco" ? f.preventa_id : f.id, veredicto, hecho: r, porque });
    if (r === "esperando" && arranque - Date.parse(f.updated_at) > AVISO_A_LOS) {
      await avisarUnaVez(admin, p.tipo, f, porque);
    }
  }
  return json({ ok: true, revisados: resultados.length, resultados, copagos });
}));

/**
 * Los copagos de Mapfre cuya factura ya llegó. En orden y sin insistir: un corte
 * al pedirlo deja la fila apartada, y `copago_mapfre_por_anotar` la revisa a los
 * 7 minutos contra lo que quedó escrito. Un fallo acá no frena lo demás.
 */
async function anotarCopagos(admin: Admin, arranque: number): Promise<Fila[]> {
  const { data, error } = await admin.rpc("copago_mapfre_por_anotar");
  if (error) { console.error(`[confirmar-pendientes-caja] copagos: ${error.message}`); return []; }
  const hechos: Fila[] = [];
  for (const p of (Array.isArray(data) ? data : []) as Fila[]) {
    if (Date.now() - arranque > PRESUPUESTO_MS / 2) break;
    let r: Fila | null = null;
    try {
      const resp = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/operar-caja`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}`,
          "x-cierre-automatico": secretoDeCircuito("fiscal") ?? "",
        },
        body: JSON.stringify({ accion: "ingreso", tipo: "MAPFRE", automatico: true, preventa_id: p.preventa_id }),
        signal: AbortSignal.timeout(45_000),
      });
      r = await resp.json();
    } catch (e) {
      // Puede seguir corriendo: no se suelta.
      console.error(`[confirmar-pendientes-caja] copago ${p.preventa_id}: ${(e as Error).message}`);
      hechos.push({ preventa_id: p.preventa_id, quedo: "sin_respuesta" });
      continue;
    }
    if (r?.sin_tomar) { hechos.push({ preventa_id: p.preventa_id, quedo: r.estado ?? "pendiente", porque: r.error }); continue; }
    const { data: quedo, error: eC } = await admin.rpc("copago_mapfre_cerrar", { p_preventa: p.preventa_id, p_aviso: r?.ok ? null : String(r?.error ?? "") || null });
    if (eC) console.error(`[confirmar-pendientes-caja] cerrar copago ${p.preventa_id}: ${eC.message}`);
    hechos.push({ preventa_id: p.preventa_id, quedo: quedo ?? null, porque: r?.error ?? null });
  }
  return hechos;
}

/** Lo que se escribe en la base según lo que dijo la caja. Nunca en la caja. */
async function aplicar(admin: Admin, tipo: "kiosco" | "solventacion", f: Fila, v: Veredicto, correlativo: string | null, porque: string) {
  const ahora = new Date().toISOString();
  const guardada = Boolean(f.respuestas?.guardado);
  const tabla = tipo === "kiosco" ? "cobro_kiosco_cobros" : "solventaciones";
  const clave = tipo === "kiosco" ? "preventa_id" : "id";
  const id = tipo === "kiosco" ? f.preventa_id : f.id;
  const anotarAuditoria = async (accion: string, detalle: Fila) => {
    const { error } = await admin.from("audit_logs").insert({
      action: accion, target_id: String(id), source: "SYSTEM", severity: "INFO",
      details: { tipo, estado_antes: f.estado, porque, ...detalle },
    });
    if (error) console.error(`[confirmar-pendientes-caja] audit ${tipo} ${id}: ${error.message}`);
  };

  if (v === "cobrada") {
    const mixtoConAbonos = tipo === "kiosco" && Array.isArray(f.detalle?.mixto)
      && (f.detalle.mixto as Fila[]).some((x) => x.pago !== "credito");
    if (mixtoConAbonos) return "esperando";   // los abonos los hace el cobro, no esto
    const { data, error } = await admin.from(tabla)
      .update({ estado: "finalizada", numero: f.numero ?? correlativo, error: null, updated_at: ahora })
      .eq(clave, id).eq("estado", f.estado).select(clave);
    if (error) throw new Error(`confirmar ${tipo} ${id}: ${error.message}`);
    if (data?.length) await anotarAuditoria("CAJA_PENDIENTE_CONFIRMADO", { correlativo });
    return data?.length ? "confirmada" : "cambio_en_el_medio";
  }
  if (v === "no_cobrada") {
    // Se vuelve al paso de antes del que no se supo: con la venta guardada,
    // a «guardada» (falta finalizar); sin guardar, el kiosco suelta el
    // candado (como cuando la caja dice que no) y la solventación vuelve a
    // «en_caja». La persona la cobra otra vez; esto no reenvía nada.
    let q;
    if (guardada) q = admin.from(tabla).update({ estado: "guardada", error: `Revisado en la caja: ${porque}.`, updated_at: ahora });
    else if (tipo === "kiosco") q = admin.from(tabla).delete();
    else q = admin.from(tabla).update({ estado: "en_caja", error: `Revisado en la caja: ${porque}.`, updated_at: ahora });
    const { data, error } = await q.eq(clave, id).eq("estado", f.estado).select(clave);
    if (error) throw new Error(`soltar ${tipo} ${id}: ${error.message}`);
    if (data?.length) await anotarAuditoria("CAJA_PENDIENTE_SOLTADO", { vuelve_a: guardada ? "guardada" : tipo === "kiosco" ? "sin_cobro" : "en_caja" });
    return data?.length ? "soltada" : "cambio_en_el_medio";
  }
  const { error } = await admin.from(tabla).update({ error: `No se pudo confirmar todavía: ${porque}.`.slice(0, 300) })
    .eq(clave, id).eq("estado", f.estado);
  if (error) console.error(`[confirmar-pendientes-caja] anotar ${tipo} ${id}: ${error.message}`);
  return "esperando";
}

/** Una sola vez por fila: lo dice audit_logs. */
async function avisarUnaVez(admin: Admin, tipo: string, f: Fila, porque: string) {
  const id = String(tipo === "kiosco" ? f.preventa_id : f.id);
  const { data: ya, error: eYa } = await admin.from("audit_logs").select("id")
    .eq("action", "CAJA_PENDIENTE_AVISADO").eq("target_id", id).contains("details", { tipo }).limit(1);
  if (eYa) { console.error(`[confirmar-pendientes-caja] leer avisos: ${eYa.message}`); return; }
  if (ya?.length) return;
  const { data: dest, error: eD } = await admin.rpc("destinatarios_de_cortes", { p_branch_id: Number(f.branch_id) });
  if (eD) console.error(`[confirmar-pendientes-caja] destinatarios: ${eD.message}`);
  // Soporte = la misma lista que recibe los errores del portal, no una aparte.
  const { data: soporte, error: eS } = await admin.from("errores_destinatarios").select("employee_id");
  if (eS) console.error(`[confirmar-pendientes-caja] soporte: ${eS.message}`);
  const a = [...new Set([...(Array.isArray(dest) ? dest : []), ...(soporte ?? []).map((e: Fila) => e.employee_id)])];
  if (!a.length) return;
  const que = tipo === "kiosco" ? "Un cobro del kiosco" : "Una solventación";
  const { error } = await admin.rpc("notify_employees", {
    p_recipients: a, p_type: "CAJA_PENDIENTE",
    p_title: `${que} no se pudo confirmar con la caja`,
    p_body: `${que} lleva 30 minutos sin poder confirmarse con la caja. Revísalo en la caja; administración lo resuelve en Efectivo.`,
    p_link: "/caja", p_metadata: { origen: "confirmar-pendientes-caja", tipo, id, porque }, p_push: true,
    p_branch_id: Number(f.branch_id),
  });
  if (error) { console.error(`[confirmar-pendientes-caja] aviso: ${error.message}`); return; }
  const { error: eA } = await admin.from("audit_logs").insert({
    action: "CAJA_PENDIENTE_AVISADO", target_id: id, source: "SYSTEM", severity: "WARNING",
    details: { tipo, porque, destinatarios: a.length },
  });
  if (eA) console.error(`[confirmar-pendientes-caja] audit aviso: ${eA.message}`);
}
