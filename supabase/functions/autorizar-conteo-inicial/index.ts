// Autoriza la carga de un inventario inicial (2026-12-24): lee la ubicación en
// la caja y comprueba la existencia. Lo llama el NAVEGADOR y la app, así que
// se despliega CON verificación de JWT.
//
// No decide quién puede: pregunta COMO la persona (`conteo_caja_ubicacion_inicial`
// y `conteo_caja_autorizar`, las dos con `conteo_caja_puerta`). La base no
// autoriza un inventario inicial sin la lectura que se anota aquí, así que
// llamarla directo no salta el freno. No escribe en la caja.
//
// `primero`: el producto que se carga solo y se revisa antes que el resto.
// `comparar`: no autoriza nada; lee la caja y anota qué no coincide.
// `seguir`: la carga se detuvo en el primero; se relee y la base decide si sigue.
import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/security.ts";
import { login } from "../_shared/erp-dte.ts";
import { sesionEn } from "../_shared/erp-traslado.ts";
import { type Existencia, leerExistencia, leerLineas, paraComparar, totalDe } from "../_shared/existencia-en-caja.ts";
import { conReporte } from "../_shared/errores.ts";

Deno.serve(conReporte("autorizar-conteo-inicial", async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const comoEl = createClient(url, Deno.env.get("SUPABASE_ANON_KEY") ?? "", {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { conteo_id, productos, entran, salen, aunque_abierta, primero, comparar, seguir } = await req.json().catch(() => ({}));
  if (!conteo_id) return json({ ok: false, error: "CONTEO_NO_ENCONTRADO" }, 400);

  const { data: u, error: eU } = await comoEl.rpc("conteo_caja_ubicacion_inicial", { p_conteo_id: conteo_id });
  if (eU) return json({ ok: false, error: eU.message }, 403);
  if (!u?.erp_sucursal_id || !u?.ubicacion) return json({ ok: false, error: "SUCURSAL_SIN_PREPARAR" }, 409);

  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
  if (seguir === true) {
    const { data: z, error: eZ } = await admin.from("conteo_caja_ubicacion_en_cero").select("primero_id").eq("conteo_id", conteo_id).maybeSingle();
    if (eZ) throw eZ;
    if (!z?.primero_id) return json({ ok: false, motivo: "NO_TOCA" });
    const { data: m, error: eM } = await admin.from("conteo_caja_movimiento").select("erp_product_id").eq("id", z.primero_id).single();
    if (eM) throw eM;
    // Sin lectura va nulo: la base lo anota y no sigue.
    const caja = await sesionEn(Number(u.erp_sucursal_id), login)
      .then((c) => leerLineas(c, Number(u.erp_sucursal_id), Number(u.ubicacion), Number(m.erp_product_id))).catch(() => null);
    const { data: r, error: eS } = await admin.rpc("conteo_caja_seguir_inicial", { p_conteo_id: conteo_id, p_caja: caja });
    return eS ? json({ ok: false, error: eS.message }, 409) : json(r);
  }

  let hay: Existencia;
  try {
    const cookie = await sesionEn(Number(u.erp_sucursal_id), login);
    hay = await leerExistencia(cookie, Number(u.erp_sucursal_id), Number(u.ubicacion));
  } catch {
    // Sin el detalle: el error de la caja puede traer datos de la sucursal.
    console.error(`[conteo-inicial] ${conteo_id}: no se pudo leer la ubicación`);
    return json({ ok: false, error: "NO_SE_PUDO_LEER_LA_CAJA" }, 502);
  }

  if (comparar === true) {
    const { data: distintos, error: eC } = await admin.rpc("conteo_caja_comparar_inicial", { p_conteo_id: conteo_id, p_caja: paraComparar(hay) });
    return eC ? json({ ok: false, error: eC.message }, 409) : json({ ok: true, distintos });
  }

  const { data: enCero, error: eL } = await admin.rpc("conteo_caja_anotar_lectura", { p_conteo_id: conteo_id, p_unidades: totalDe(hay) });
  if (eL) throw eL;
  if (!enCero) return json({ ok: false, error: "SUCURSAL_CON_PRODUCTO_EN_CAJA" }, 409);

  const { data, error } = primero
    ? await comoEl.rpc("conteo_caja_autorizar_primero", { p_conteo_id: conteo_id, p_movimiento_id: primero })
    : await comoEl.rpc("conteo_caja_autorizar", {
      p_conteo_id: conteo_id, p_productos: productos, p_entran: entran, p_salen: salen, p_aunque_abierta: aunque_abierta === true,
    });
  if (error) return json({ ok: false, error: error.message }, 409);
  return json(data);
}));
