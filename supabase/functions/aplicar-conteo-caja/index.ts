// Aplica en la caja los conteos que la corrigen (2026-11-05), de a un producto.
// Lo llama `conteo-caja-cada-minuto` (por `tick-minuto`: su fila va inactiva)
// sólo si hay algo AUTORIZADO: aprobar deja los productos por autorizar y
// `conteo_caja_autorizar` los pone en cola. El tope por minuto y el freno con
// la sucursal abierta viven en `conteo_caja_tomar`. La lógica
// de cada producto vive en `_shared/erp-ajuste-conteo.ts`.
import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders, requireInvokeSecret } from "../_shared/security.ts";
import { login } from "../_shared/erp-dte.ts";
import { sesionEn } from "../_shared/erp-traslado.ts";
import { aplicarAjusteDeConteo, type Movimiento } from "../_shared/erp-ajuste-conteo.ts";
import { esperaPorTope, FALLAS_SEGUIDAS, frenoDeInicial, leerExistencia, leerLineas, lectorPorTanda, paraComparar, SIN_LECTURA, tocaSeguir } from "../_shared/existencia-en-caja.ts";
import { presupuestoDelWorker } from "../_shared/relojDelWorker.ts";
import { conReporte } from "../_shared/errores.ts";

const PRESUPUESTO_MS = 100_000;
/** Pasado esto ya no cabe otra lectura larga: la comparación queda para el botón. */
const HASTA_COMPARAR_MS = 75_000;

/** El lector de cada conteo y ubicación, sólo de esta corrida; lee con la sesión del producto en curso. */
type Lector = { cookie: string; leer: ReturnType<typeof lectorPorTanda> };

/** Cuándo se tomó el producto que ocupa el último lugar del tope por minuto. Sin poder leerlo, no se espera. */
// deno-lint-ignore no-explicit-any
async function ultimoLugarDelTope(admin: any): Promise<string | null> {
  const { data: c, error } = await admin.from("conteo_caja_config").select("por_minuto").maybeSingle();
  if (error || !(c?.por_minuto > 0)) return null;
  const { data, error: eT } = await admin.from("conteo_caja_movimiento").select("tomado_at")
    .not("tomado_at", "is", null).order("tomado_at", { ascending: false }).range(c.por_minuto - 1, c.por_minuto - 1);
  if (eT) { console.error(`[conteo-caja] tope: ${eT.message}`); return null; }
  return data?.[0]?.tomado_at ?? null;
}

// deno-lint-ignore no-explicit-any
function frenarInicial(admin: any, cookie: string, mov: Movimiento, lectores: Map<string, Lector>) {
  const ubicacion = (mov.ubicaciones ?? []).find((u) => Boolean(u.isVencidos) === Boolean(mov.is_vencidos))?.id;
  if (!ubicacion) throw new Error("La sucursal no tiene ubicación para este producto.");
  const clave = `${mov.conteo_id}|${ubicacion}`;
  const lector: Lector = lectores.get(clave)
    ?? { cookie, leer: lectorPorTanda(() => leerExistencia(lector.cookie, mov.erp_sucursal_id!, ubicacion)) };
  lector.cookie = cookie;
  lectores.set(clave, lector);
  return frenoDeInicial({
    producto: mov.producto || `el producto ${mov.erp_product_id}`,
    erpProductId: mov.erp_product_id,
    lineas: mov.lineas,
    empezado: mov.inicial_empezo === true,
    reintento: Number(mov.intentos) > 1,
    leer: lector.leer,
    empezar: async (unidades) => {
      const { data, error } = await admin.rpc("conteo_caja_empezar_inicial", { p_conteo_id: mov.conteo_id, p_unidades: unidades });
      if (error) throw error;
      return data === true;
    },
  });
}

/**
 * El primero de un inventario inicial ya se aplicó: se relee en la caja y la
 * base decide. Igual, autoriza el resto; distinto o sin lectura, se detiene y
 * avisa. Sin las columnas de la carga sola (la base aún no las tiene) no hace nada.
 */
// deno-lint-ignore no-explicit-any
async function seguirInicial(admin: any, mov: Movimiento, estado: string) {
  const { data: z, error } = await admin.from("conteo_caja_ubicacion_en_cero").select("automatico, confirmado_at, primero_id").eq("conteo_id", mov.conteo_id).maybeSingle();
  if (error?.code === "42703") return;
  if (error) throw error;
  if (!tocaSeguir(z, mov.id)) return;
  const ubicacion = (mov.ubicaciones ?? []).find((u) => Boolean(u.isVencidos) === Boolean(mov.is_vencidos))?.id;
  let caja = null;
  if (estado === "HECHO" && ubicacion && mov.erp_sucursal_id) {
    // Sesión nueva: la de la escritura pudo quedar en otra parte.
    caja = await sesionEn(mov.erp_sucursal_id, login).then((c) => leerLineas(c, mov.erp_sucursal_id!, ubicacion, mov.erp_product_id)).catch(() => null);
  }
  const { error: eS } = await admin.rpc("conteo_caja_seguir_inicial", { p_conteo_id: mov.conteo_id, p_caja: caja });
  if (eS) throw eS;
}

/** Terminado un inventario inicial, qué no coincide con la caja. Sólo compara. */
// deno-lint-ignore no-explicit-any
async function compararInicial(admin: any, mov: Movimiento) {
  const { data: toca, error } = await admin.rpc("conteo_caja_por_comparar", { p_conteo_id: mov.conteo_id });
  if (error) throw error;
  const ubicacion = (mov.ubicaciones ?? []).find((u) => !u.isVencidos)?.id;
  if (!toca || !ubicacion || !mov.erp_sucursal_id) return;
  const cookie = await sesionEn(mov.erp_sucursal_id, login).catch(() => { throw new Error(SIN_LECTURA); });
  const hay = await leerExistencia(cookie, mov.erp_sucursal_id, ubicacion);
  const { error: eC } = await admin.rpc("conteo_caja_comparar_inicial", { p_conteo_id: mov.conteo_id, p_caja: paraComparar(hay) });
  if (eC) throw eC;
}

Deno.serve(conReporte("aplicar-conteo-caja", async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  // Nadie de afuera: lo llama el cron.
  if (!requireInvokeSecret(req, "sync")) return json({ ok: false, error: "No autorizado." }, 401);

  const admin = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
  const arranque = Date.now();
  const PRESUPUESTO = presupuestoDelWorker(arranque, PRESUPUESTO_MS, 100_000).ms;
  const hechos: { producto: string | null; estado: string }[] = [];
  const conteos = new Set<string>();
  let fallasSeguidas = 0;
  const lectores = new Map<string, Lector>();
  const iniciales = new Map<string, Movimiento>();

  try {
    while (Date.now() - arranque < PRESUPUESTO) {
      const { data: m, error } = await admin.rpc("conteo_caja_tomar");
      if (error) throw error;
      if (!m) {
        const espera = esperaPorTope(await ultimoLugarDelTope(admin), Date.now());
        if (!espera) break;
        await new Promise((seguir) => setTimeout(seguir, espera));
        continue;
      }
      const mov = m as Movimiento;
      conteos.add(mov.conteo_id);
      if (mov.inicial === true) iniciales.set(mov.conteo_id, mov);

      let r;
      let sinMover = !mov.erp_sucursal_id;
      const esInicial = mov.inicial === true && mov.sentido !== "REVERSO";
      let sinLeer = false, devolver = false;
      try {
        if (!mov.erp_sucursal_id) throw new Error("La sucursal no tiene inventario ligado.");
        // Una sesión por producto: la sucursal es estado global de la sesión y
        // el descargo abre la suya; compartirla entre escrituras es cómo una
        // termina en otra sala.
        // Sin sesión no se movió nada: es un error que se reintenta, no algo por revisar.
        const cookie = await sesionEn(mov.erp_sucursal_id, login).catch((e) => { sinMover = true; sinLeer = true; throw esInicial ? new Error(SIN_LECTURA) : e; });
        // El inventario inicial: nada se carga sobre existencia que ya estaba.
        const freno = esInicial ? await frenarInicial(admin, cookie, mov, lectores).catch((e) => { sinMover = true; throw e; }) : null;
        if (freno && !freno.sigue) {
          sinLeer = freno.lectura === true;
          devolver = freno.todo;
          r = { estado: "ERROR", lineas: mov.lineas, error: freno.error, resultado: { at: new Date().toISOString(), sin_mover: true } };
        } else r = await aplicarAjusteDeConteo(admin, cookie, mov);
      } catch (e) {
        // Se cortó antes o durante: si alguna línea quedó hecha está anotada en
        // `lineas`; si no se sabe, se marca para revisar y no se reintenta solo.
        r = { estado: sinMover ? "ERROR" : "INCIERTO", lineas: mov.lineas, error: (e as Error).message, resultado: { at: new Date().toISOString() } };
      }

      const { error: eU } = await admin.from("conteo_caja_movimiento").update({
        estado: r.estado, lineas: r.lineas, error: r.error, resultado: r.resultado,
        updated_at: new Date().toISOString(),
      }).eq("id", mov.id);
      if (eU) console.error(`[conteo-caja] no se pudo anotar ${mov.id}: ${eU.message}`);
      hechos.push({ producto: mov.producto, estado: r.estado });
      // Un tropiezo aquí no toca lo aplicado: la pantalla deja seguir a mano.
      if (esInicial && !eU) await seguirInicial(admin, mov, r.estado).catch((e) => console.error(`[conteo-caja] seguir ${mov.conteo_id}: ${(e as Error).message}`));

      // La existencia no cuadra, o la caja no contesta (ni la sesión ni la
      // lectura): lo demás vuelve a «por autorizar». Un tropiezo suelto deja en
      // error sólo su producto.
      if (esInicial) {
        fallasSeguidas = sinLeer ? fallasSeguidas + 1 : 0;
        if (devolver || fallasSeguidas >= FALLAS_SEGUIDAS) {
          fallasSeguidas = 0;
          const { error: eD } = await admin.rpc("conteo_caja_devolver_inicial", { p_conteo_id: mov.conteo_id });
          if (eD) console.error(`[conteo-caja] devolver ${mov.conteo_id}: ${eD.message}`);
        }
      }
    }

    for (const c of conteos) {
      const { error } = await admin.rpc("conteo_caja_recalcular", { p_conteo_id: c });
      if (error) console.error(`[conteo-caja] recalcular ${c}: ${error.message}`);
    }
    // Un tropiezo aquí no toca lo aplicado: en la pantalla queda «Comparar ahora».
    for (const m of iniciales.values()) {
      if (Date.now() - arranque > HASTA_COMPARAR_MS) break;
      await compararInicial(admin, m).catch((e) => console.error(`[conteo-caja] comparar ${m.conteo_id}: ${(e as Error).message}`));
    }
    return json({ ok: true, aplicados: hechos.length, hechos });
  } catch (e) {
    console.error("[conteo-caja]", (e as Error).message);
    return json({ ok: false, error: (e as Error).message, aplicados: hechos.length }, 500);
  }
}));
