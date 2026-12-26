// precios-catalogo — los precios se cambian en el PORTAL (2026-12-07).
//
// Fase 1 del portal como sistema único. Decisiones del usuario:
//   - Las listas van por laboratorio o por producto (el producto gana); la
//     regla y la validación viven en `_shared/precios.ts`.
//   - Ningún precio deja pérdida: lo que queda bajo el costo NO se guarda.
//   - Lo cambian directo quienes tienen `productos_editar_precios` (jefe de
//     compras y logística y los cuatro cargos de administración).
//   - «Se empieza usando el portal y migra del portal al ERP, así como
//     clientes»: cada cambio entra a `precio_cambios` (la cola) y se escribe
//     en el ERP en el momento; lo que falle lo levanta el cron
//     `empujar-precios-erp`. El espejo `product_precios` se toca recién cuando
//     el ERP lo aceptó — así el sync de productos nunca revierte un precio del
//     portal. Con `erp_conectado('catalogo') = false` (la 3.0) el portal
//     escribe directo y no le habla al ERP.
//
// Acciones (POST):
//   { accion: "ver", product_id }                       → presentaciones, reglas, pendientes
//   { accion: "vista_previa", product_id, cambios }     → cómo quedaría, sin guardar
//   { accion: "guardar", product_id, cambios }          → guarda y escribe en el ERP
//       cambios: [{ id_presentacion, regular?, manuales?: { vip: 1.5, … } }]
//       regla_producto?: { descuento_1: 10, vip: null, … } — el % de descuento
//         sobre el Regular de ESTE producto. Con él, la vista previa calcula con
//         esa regla y `guardar` la guarda junto con los precios (2026-12-07:
//         «lo que se pone no es el precio sino el % de descuento sobre la
//         viñeta»).
//       costo_unidad?: el costo por unidad que se está escribiendo, para comparar
//         si el producto no lo tiene en el catálogo. No se guarda aquí.
//   { accion: "regla", laboratorio_id | product_id, regla, aplicar }
//       → sin `aplicar`, cuántos productos cambian y cuáles se saltan por
//         pérdida; con `aplicar`, guarda la regla y los precios.
//   { accion: "comparar", product_ids }                 → la ficha del ERP contra
//         el espejo, sólo lectura (para verificar el orden de los precios)
//   { accion: "drenar" } + secreto del circuito sync     → el cron
//
// OJO AL REDESPLEGAR: va con `--no-verify-jwt` porque el cron manda el
// secreto del circuito, que no es un JWT. La función valida la sesión sola.

import { createClient } from "npm:@supabase/supabase-js@2";
import { type ClienteAdmin, getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser, requireInvokeSecret } from "../_shared/security.ts";
import { login as entrarAlSistema } from "../_shared/erp-dte.ts";
import { fijarPreciosDeProducto, leerFichaDe } from "../_shared/erp-regulado.ts";
import {
  bloquea, calcularPrecios, completarCostos, LISTAS, LISTAS_CON_REGLA, type Lista, type Precios, type Presentacion,
  type Regla, reglaDesdeErp, reglaEfectiva, revisarPrecios, validarRegla,
} from "../_shared/precios.ts";

type Admin = ClienteAdmin;

const json = (req: Request, status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
  });

class ErrorUsuario extends Error {
  constructor(msg: string, readonly status = 400) { super(msg); }
}

/** Productos que se escriben en el ERP en la misma llamada; el resto, el cron. */
const EN_EL_MOMENTO = 5;
/** Productos por pasada del cron (≈3 peticiones al ERP cada uno). */
const POR_PASADA = 25;
const MAX_INTENTOS = 10;

// ── Lectura ─────────────────────────────────────────────────────────────────

interface Fila extends Presentacion { activo: boolean; raw: Record<string, unknown> }

const num = (x: unknown) => (x == null ? 0 : Number(x));
const preciosDe = (r: any): Precios =>
  Object.fromEntries(LISTAS.map((l) => [l, num(r[l])])) as Precios;

/**
 * El costo por unidad anotado al contar un inventario inicial (el último), para
 * el producto que no lo tiene en el catálogo. Nuestro costo primero; si no, el
 * de quien vende, como en `inventario_inicial_comparar`.
 */
async function costoAnotado(admin: Admin, productId: number): Promise<number | null> {
  const { data, error } = await admin.from("inventario_inicial_costos").select("costo_unidad, costo_nuestro")
    .eq("product_id", productId).order("updated_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(`leer el costo anotado: ${error.message}`);
  return num(data?.costo_nuestro) || num(data?.costo_unidad) || null;
}

/** Las presentaciones activas, con su costo completo para comparar. `costoEscrito`: el que se está poniendo. */
async function presentacionesDe(admin: Admin, productId: number, costoEscrito?: number | null): Promise<Fila[]> {
  const { data, error } = await admin.from("product_precios")
    .select("product_id, id_presentacion, descripcion, factor, activo, costo, vineta, descuento_1, vip, clinica, mayoreo, premium, precio_7")
    .eq("product_id", productId).eq("activo", true).order("factor").order("id_presentacion");
  if (error) throw new Error(`leer presentaciones: ${error.message}`);
  const filas: Fila[] = (data ?? []).map((r: any) => ({
    id_presentacion: r.id_presentacion, descripcion: r.descripcion ?? `Presentación ${r.id_presentacion}`,
    factor: num(r.factor), costo: num(r.costo), precios: preciosDe(r), activo: r.activo, raw: r,
  }));
  // `raw` conserva lo del catálogo: el costo completado sólo sirve para comparar.
  if (filas.every((p) => p.costo > 0)) return filas;
  if (num(costoEscrito) > 0) return completarCostos(filas, costoEscrito);
  return completarCostos(filas, filas.some((p) => p.costo > 0) ? null : await costoAnotado(admin, productId));
}

const reglaDeFila = (r: any): Regla | null =>
  r ? Object.fromEntries(LISTAS_CON_REGLA.map((l) => [l, r[l] == null ? null : Number(r[l])])) as Regla : null;

async function reglasDe(admin: Admin, productId: number) {
  const { data: p, error } = await admin.from("products").select("id, nombre, laboratorio_id, activo").eq("id", productId).maybeSingle();
  if (error) throw new Error(`leer producto: ${error.message}`);
  if (!p) throw new ErrorUsuario("El producto no existe.", 404);
  const { data: rs, error: e2 } = await admin.from("precio_reglas")
    .select("laboratorio_id, product_id, descuento_1, vip, clinica, mayoreo, premium")
    .or(`product_id.eq.${productId}${p.laboratorio_id ? `,laboratorio_id.eq.${p.laboratorio_id}` : ""}`);
  if (e2) throw new Error(`leer reglas: ${e2.message}`);
  const deProducto = reglaDeFila(rs?.find((r: any) => r.product_id === productId));
  const deLaboratorio = reglaDeFila(rs?.find((r: any) => r.laboratorio_id != null));
  return { producto: p, deProducto, deLaboratorio, efectiva: reglaEfectiva(deProducto, deLaboratorio) };
}

/** Los porcentajes que manda la pantalla: vacío o null = sin regla en esa lista. */
function leerRegla(obj: any): Regla {
  const regla: Regla = Object.fromEntries(LISTAS_CON_REGLA.map((l) => {
    const v = obj?.[l];
    return [l, v === "" || v == null ? null : Number(v)];
  }));
  const errores = validarRegla(regla);
  if (errores.length) throw new ErrorUsuario(errores.join(" "));
  return regla;
}

const mismaRegla = (a: Regla | null, b: Regla | null) =>
  LISTAS_CON_REGLA.every((l) => (a?.[l] ?? null) === (b?.[l] ?? null));

/**
 * Guarda la regla de un laboratorio o de un producto; todas vacías = se quita.
 *
 * Se cambia EN SU LUGAR, nunca borrar y volver a crear. El historial
 * (`precio_reglas_anotar`) firma con `actualizado_por` porque aquí escribe el
 * servidor sin sesión. Borrar y crear dejaba el «quitar» firmado por el editor
 * ANTERIOR, y una excepción ya confirmada volvía por revisar, sin motivo y con
 * otro id. Antes de quitar se firma la fila: así el «quitar» lleva a quien quitó.
 */
// ── Precio fijo de una promoción (Revisión H1, 2026-12-21) ─────────────────
// Mientras una promoción tiene fijo el precio de un producto, la base rechaza
// cualquier cambio suyo que no venga de la promoción. Se mira ANTES de guardar
// nada: si no, el primero con precio fijo cortaba el ciclo y la regla quedaba
// guardada a medias.
const MOTIVO_PRECIO_FIJO = "Tiene el precio fijo de una promoción. Se puede cambiar cuando la promoción termine.";
async function conPrecioFijo(admin: Admin, pids: number[]): Promise<Set<number>> {
  const candidatos = new Set<number>();
  // Pocos renglones abiertos por producto: 200 ids nunca traen 1000 filas.
  for (let i = 0; i < pids.length; i += 200) {
    const { data, error } = await admin.from("promocion_renglon").select("erp_product_id")
      .eq("estado", "abierto").in("erp_product_id", pids.slice(i, i + 200));
    if (error) throw new Error(`leyendo las promociones abiertas: ${error.message}`);
    for (const r of data ?? []) candidatos.add(Number(r.erp_product_id));
  }
  const fijos = new Set<number>();
  await Promise.all([...candidatos].map(async (pid) => {
    const { data, error } = await admin.rpc("promocion_precio_fijo_vigente", { p_product_id: pid });
    if (error) throw new Error(`mirando el precio fijo de ${pid}: ${error.message}`);
    if (data != null) fijos.add(pid);
  }));
  return fijos;
}

async function guardarRegla(admin: Admin, clave: { laboratorio_id: number } | { product_id: number }, regla: Regla, empleadoId: string) {
  const { data: actual, error: eL } = await admin.from("precio_reglas").select("id").match(clave).maybeSingle();
  if (eL) throw new Error(`leer la regla: ${eL.message}`);
  const vacia = LISTAS_CON_REGLA.every((l) => regla[l] == null);
  if (vacia) {
    if (!actual) return;
    const { error: eF } = await admin.from("precio_reglas").update({ actualizado_por: empleadoId }).eq("id", actual.id);
    if (eF) throw new Error(`firmar la regla antes de quitarla: ${eF.message}`);
    const { error: eD } = await admin.from("precio_reglas").delete().eq("id", actual.id);
    if (eD) throw new Error(`quitar la regla: ${eD.message}`);
    return;
  }
  if (actual) {
    const { error: eU } = await admin.from("precio_reglas")
      .update({ ...regla, actualizado_por: empleadoId, updated_at: new Date().toISOString() }).eq("id", actual.id);
    if (eU) throw new Error(`guardar la regla: ${eU.message}`);
    return;
  }
  const { error: eR } = await admin.from("precio_reglas").insert({ ...clave, ...regla, actualizado_por: empleadoId });
  if (eR) throw new Error(`guardar la regla: ${eR.message}`);
}

// ── Calcular ────────────────────────────────────────────────────────────────

interface Cambio { id_presentacion: number; regular?: number; manuales?: Partial<Precios> }

function calcular(pres: Fila[], regla: Regla, cambios: Cambio[]) {
  const porId = new Map(cambios.map((c) => [Number(c.id_presentacion), c]));
  for (const c of cambios)
    if (!pres.some((p) => p.id_presentacion === Number(c.id_presentacion)))
      throw new ErrorUsuario(`La presentación ${c.id_presentacion} no está activa en este producto.`);
  const nuevas: Presentacion[] = pres.map((p) => {
    const c = porId.get(p.id_presentacion);
    // Sin cambio pedido, la presentación igual se recalcula con la regla: así
    // una regla nueva alcanza a todas las presentaciones del producto.
    const regular = c?.regular != null ? Number(c.regular) : p.precios.vineta;
    if (!(regular >= 0) || regular > 99999.99) throw new ErrorUsuario("El precio va de $0.01 a $99,999.99.");
    const manuales = Object.fromEntries(Object.entries(c?.manuales ?? {})
      .filter(([l]) => (LISTAS as readonly string[]).includes(l) && l !== "vineta")
      .map(([l, v]) => [l, Math.round(Number(v) * 100) / 100])) as Partial<Precios>;
    return { ...p, precios: calcularPrecios(regular, regla, p.precios, manuales) };
  });
  const hallazgos = revisarPrecios(nuevas);
  const diferencias: { id_presentacion: number; lista: Lista; antes: number; despues: number }[] = [];
  nuevas.forEach((n, i) => {
    for (const l of LISTAS) {
      const a = pres[i].precios[l], d = n.precios[l];
      if (Math.abs(a - d) > 0.00005) diferencias.push({ id_presentacion: n.id_presentacion, lista: l, antes: a, despues: d });
    }
  });
  return {
    presentaciones: nuevas.map((n, i) => ({
      id_presentacion: n.id_presentacion, descripcion: n.descripcion, factor: n.factor, costo: n.costo,
      antes: pres[i].precios, despues: n.precios,
    })),
    hallazgos, diferencias, bloquea: bloquea(hallazgos),
  };
}

// ── Guardar y escribir en el ERP ────────────────────────────────────────────

async function erpConectado(admin: Admin): Promise<boolean> {
  const { data, error } = await admin.rpc("erp_conectado", { p_circuito: "catalogo" });
  if (error) throw new Error(`leer el interruptor: ${error.message}`);
  return data !== false;
}

/** Copia al espejo los precios ya aceptados (por el ERP, o por el portal tras la 3.0). */
async function alEspejo(admin: Admin, productId: number, valores: Map<number, Partial<Precios>>) {
  const pres = await presentacionesDe(admin, productId);
  const filas = pres.filter((p) => valores.has(p.id_presentacion))
    .map((p) => ({ ...p.raw, ...valores.get(p.id_presentacion) }));
  if (!filas.length) return;
  const { error } = await admin.rpc("upsert_product_precios_batch", { p_rows: filas });
  if (error) throw new Error(`actualizar el catálogo: ${error.message}`);
}

async function registrar(
  admin: Admin, productId: number, difs: { id_presentacion: number; lista: Lista; antes: number; despues: number }[],
  origen: string, lote: string, empleadoId: string, conectado: boolean,
) {
  if (!difs.length) return;
  const { error } = await admin.from("precio_cambios").insert(difs.map((d) => ({
    product_id: productId, id_presentacion: d.id_presentacion, lista: d.lista, antes: d.antes, despues: d.despues,
    origen, lote, empleado_id: empleadoId, erp_aplica: conectado,
  })));
  if (error) throw new Error(`guardar el cambio: ${error.message}`);
  if (!conectado) {
    const v = new Map<number, Partial<Precios>>();
    for (const d of difs) v.set(d.id_presentacion, { ...(v.get(d.id_presentacion) ?? {}), [d.lista]: d.despues });
    await alEspejo(admin, productId, v);
  }
}

/**
 * Escribe en el ERP lo pendiente de UN producto: el último valor de cada
 * lista de cada presentación, en una sola edición de la ficha. Si sale bien,
 * marca las filas y copia al espejo; si no, suma el intento y guarda el error.
 */
/** Un precio que no entró a la caja en 10 intentos queda detenido: se avisa a
 *  quien edita precios (Revisión, 2026-12-21). Antes se detenía en silencio. */
async function avisarPrecioDetenido(admin: Admin, productId: number, motivo: string) {
  const { data: perm, error: eP } = await admin.from("role_permissions").select("role_id")
    .eq("module_key", "productos_editar_precios").eq("can_edit", true);
  if (eP) throw eP;
  const ids = (perm ?? []).map((p: any) => p.role_id);
  if (!ids.length) return;
  const { data: gente, error: eG } = await admin.from("employees").select("id")
    .eq("status", "ACTIVO").or(`role_id.in.(${ids.join(",")}),secondary_role_id.in.(${ids.join(",")})`)
    .or("tipo_ficha.is.null,tipo_ficha.eq.empleado");
  if (eG) throw eG;
  if (!gente?.length) return;
  const { data: prod, error: eN } = await admin.from("products").select("nombre").eq("id", productId).maybeSingle();
  if (eN) throw eN;
  const { error } = await admin.rpc("notify_employees", {
    p_recipients: gente.map((e: any) => e.id), p_type: "PRECIO_DETENIDO",
    p_title: "Un precio no llegó a la caja",
    p_body: `${prod?.nombre ?? `Producto ${productId}`}: se intentó 10 veces y no entró. ${motivo}`.slice(0, 240),
    p_link: "/productos", p_metadata: { origen: "precios-catalogo", product_id: productId }, p_push: true,
  });
  if (error) throw error;
}

async function empujarProducto(admin: Admin, cookie: string, productId: number, soloDescuentos = false) {
  const { data: pend, error } = await admin.from("precio_cambios")
    .select("id, id_presentacion, lista, antes, despues, erp_intentos")
    .eq("product_id", productId).eq("erp_aplica", true).is("erp_enviado_at", null).order("id");
  if (error) throw new Error(`leer la cola: ${error.message}`);
  if (!pend?.length && !soloDescuentos) return { product_id: productId, enviado: false, motivo: "nada pendiente" };

  // Los % de la regla que aplica viajan con los precios, a los «Precios
  // automáticos» de la ficha (desc1…desc5): así el ERP dice lo mismo que el
  // portal. Una lista sin regla deja el % que el ERP tenga.
  //
  // Con el precio fijo de una promoción, los % van en 0 (si no, la caja
  // vuelve a calcular las otras listas), y al restaurarla vuelven los de la
  // foto. Lo decide la base: `promocion_descuentos_a_poner`.
  const { efectiva } = await reglasDe(admin, productId);
  const { data: dePromo, error: eDp } = await admin.rpc("promocion_descuentos_a_poner", { p_product_id: productId });
  if (eDp) throw new Error(`leer los % de la promoción: ${eDp.message}`);
  const descuentos: (number | null)[] = Array.isArray(dePromo)
    ? dePromo.map((x: unknown) => (x == null || String(x).trim() === "" ? null : Number(x)))
    : [null, ...LISTAS_CON_REGLA.map((l) => efectiva[l] ?? null), null];

  const ultimo = new Map<number, Partial<Record<Lista, number>>>();
  // Lo que la caja tiene hoy es el `antes` del PRIMER cambio sin enviar de cada
  // lista (van por id): con dos presentaciones visibles del mismo tipo, dice cuál es.
  const previo = new Map<number, Partial<Record<Lista, number | null>>>();
  for (const r of pend as any[]) {
    ultimo.set(r.id_presentacion, { ...(ultimo.get(r.id_presentacion) ?? {}), [r.lista]: Number(r.despues) });
    previo.set(r.id_presentacion, { [r.lista]: r.antes == null ? null : Number(r.antes), ...(previo.get(r.id_presentacion) ?? {}) });
  }
  const ids = (pend as any[]).map((r) => r.id);
  try {
    await fijarPreciosDeProducto(cookie, productId, [...ultimo].map(([idPp, v]) => ({
      idPp, precios: LISTAS.map((l) => (v[l] == null ? null : v[l]!)),
      antes: LISTAS.map((l) => previo.get(idPp)?.[l] ?? null),
    })), descuentos);
  } catch (e) {
    const msg = String((e as Error)?.message ?? e).slice(0, 500);
    // Suma un intento a cada fila pendiente (son pocas y van por id).
    for (const r of pend as any[]) {
      const { error: eU } = await admin.from("precio_cambios")
        .update({ erp_error: msg, erp_intentos: Number(r.erp_intentos) + 1 }).eq("id", r.id);
      if (eU) throw new Error(`anotar el error: ${eU.message}`);
    }
    // El último intento: el cron ya no lo vuelve a mandar. Se avisa una vez.
    if ((pend as any[]).some((r) => Number(r.erp_intentos) + 1 === MAX_INTENTOS)) {
      try { await avisarPrecioDetenido(admin, productId, msg); }
      catch (eA) { console.error(`[precios-catalogo] aviso del precio detenido ${productId}: ${(eA as Error)?.message ?? eA}`); }
    }
    return { product_id: productId, enviado: false, error: msg };
  }
  const { error: eM } = await admin.from("precio_cambios")
    .update({ erp_enviado_at: new Date().toISOString(), erp_error: null }).in("id", ids);
  if (eM) throw new Error(`marcar enviado: ${eM.message}`);
  await alEspejo(admin, productId, ultimo as Map<number, Partial<Precios>>);
  return { product_id: productId, enviado: true };
}

// ── Reglas ──────────────────────────────────────────────────────────────────

/** Los productos activos de un laboratorio, paginados (el techo es 1000). */
async function productosDeLaboratorio(admin: Admin, lab: number): Promise<number[]> {
  const ids: number[] = [];
  for (let desde = 0; ; desde += 1000) {
    const { data, error } = await admin.from("products").select("id")
      .eq("laboratorio_id", lab).eq("activo", true).order("id").range(desde, desde + 999);
    if (error) throw new Error(`leer productos del laboratorio: ${error.message}`);
    ids.push(...(data ?? []).map((r: any) => r.id));
    if ((data ?? []).length < 1000) return ids;
  }
}

/** La ficha del ERP junto al espejo, sólo lectura. */
async function comparar(admin: Admin, productIds: unknown) {
  const ids: number[] = (Array.isArray(productIds) ? productIds : []).map(Number).filter(Number.isInteger).slice(0, 10);
  const cookie = await entrarAlSistema();
  const out = [];
  for (const id of ids) {
    const [ficha, pres] = await Promise.all([leerFichaDe(cookie, id), presentacionesDe(admin, id)]);
    out.push({
      id, nombre: ficha.nombre, descuentos: ficha.descuentos,
      ficha: ficha.presentaciones.map((p) => ({ id_pp: p.id_pp, des: p.des, unidad: p.unidad, exis: p.exis, oculta: p.oculta, costo: p.costo, precios: p.precios })),
      portal: pres.map((p) => ({ id_presentacion: p.id_presentacion, descripcion: p.descripcion, factor: p.factor, costo: p.costo, precios: p.precios })),
    });
  }
  return { productos: out };
}

// ── Entrada ─────────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: getCorsHeaders(req) });
  if (req.method !== "POST") return json(req, 405, { error: "método no permitido" });

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let cuerpo: any;
  try { cuerpo = await req.json(); } catch { return json(req, 400, { error: "cuerpo inválido" }); }

  try {
    // El cron: drena la cola. Sólo con el secreto de su circuito.
    if (cuerpo?.accion === "drenar") {
      if (!requireInvokeSecret(req, "sync")) return json(req, 401, { error: "sin credenciales" });
      if (!(await erpConectado(admin))) return json(req, 200, { drenaje: false, motivo: "el ERP está cortado" });
      const { data, error } = await admin.from("precio_cambios").select("product_id")
        .eq("erp_aplica", true).is("erp_enviado_at", null).lt("erp_intentos", MAX_INTENTOS).order("id").limit(500);
      if (error) throw new Error(`leer la cola: ${error.message}`);
      const productos = [...new Set((data ?? []).map((r: any) => r.product_id as number))].slice(0, POR_PASADA);
      if (!productos.length) return json(req, 200, { drenaje: true, procesados: 0 });
      const cookie = await entrarAlSistema();
      const inicio = Date.now();
      const resultados = [];
      for (const p of productos) {
        if (Date.now() - inicio > 110_000) break;   // el techo de la función es 150 s
        resultados.push(await empujarProducto(admin, cookie, p));
      }
      return json(req, 200, { drenaje: true, procesados: resultados.length, resultados });
    }

    // El precio sigue al lote (2026-12-08): la viñeta más cara que se retuvo
    // al cargar sube cuando se acaba la existencia más barata. La regla del
    // producto recalcula las listas y todo va por la cola, como un cambio a
    // mano, firmado por quien cargó la compra. Si alguien cambió el precio
    // antes, la subida se cancela (`precios_por_lote_pendientes`).
    if (cuerpo?.accion === "subir_por_lote") {
      if (!requireInvokeSecret(req, "sync")) return json(req, 401, { error: "sin credenciales" });
      const { data: pend, error } = await admin.rpc("precios_por_lote_pendientes");
      if (error) throw new Error(`leer los lotes retenidos: ${error.message}`);
      const conectado = await erpConectado(admin);
      const resultados = [];
      let cookie: string | null = null;
      const inicio = Date.now();
      for (const p of (pend ?? []) as any[]) {
        if (Date.now() - inicio > 110_000) break;
        const resolver = async (regular: number | null) => {
          const { error: eR } = await admin.rpc("precios_por_lote_resuelto", {
            p_lote_ids: p.lote_ids, p_product_id: p.product_id, p_id_presentacion: p.id_presentacion, p_regular: regular,
          });
          if (eR) throw new Error(`soltar los lotes: ${eR.message}`);
        };
        if (p.accion === "cancelar") {
          await resolver(null);
          resultados.push({ product_id: p.product_id, accion: "cancelar", precio_hoy: p.precio_hoy, retenido: p.precio_retenido });
          continue;
        }
        const [pres, reglas] = await Promise.all([presentacionesDe(admin, p.product_id), reglasDe(admin, p.product_id)]);
        if (!pres.some((x) => x.id_presentacion === Number(p.id_presentacion))) {
          await resolver(null);
          resultados.push({ product_id: p.product_id, accion: "cancelar", motivo: "presentación inactiva" });
          continue;
        }
        const r = calcular(pres, reglas.efectiva, [{ id_presentacion: Number(p.id_presentacion), regular: Number(p.regular) }]);
        // Sólo lo que toca a esa presentación: la regla no reescribe las demás aquí.
        const difs = r.diferencias.filter((d) => d.id_presentacion === Number(p.id_presentacion));
        const bloqueo = r.hallazgos.find((h) => h.nivel === "bloquea" && h.id_presentacion === Number(p.id_presentacion));
        if (bloqueo) {
          // Queda retenido: subir dejaría una lista bajo el costo. Se ve en el registro.
          resultados.push({ product_id: p.product_id, accion: "espera", motivo: bloqueo.mensaje });
          continue;
        }
        await registrar(admin, p.product_id, difs, "lote", crypto.randomUUID(), p.empleado_id, conectado);
        let erp = null;
        if (conectado && difs.length) {
          cookie ??= await entrarAlSistema();
          erp = await empujarProducto(admin, cookie, p.product_id);
        }
        await resolver(Number(p.regular));
        resultados.push({ product_id: p.product_id, accion: "subir", regular: p.regular, erp });
      }
      return json(req, 200, { procesados: resultados.length, resultados });
    }

    // Sólo lectura: también con el secreto, para verificar sin una sesión.
    const porSecreto = cuerpo?.accion === "comparar" && requireInvokeSecret(req, "sync");
    const empleado = porSecreto ? null : await requireActiveEmployeeUser(req, admin);
    if (porSecreto) return json(req, 200, await comparar(admin, cuerpo.product_ids));
    if (!empleado) return json(req, 401, { error: "Sesión inválida o empleado inactivo" });
    // Ver y probar es de quien ve; guardar precios o una regla, de quien edita.
    const escribe = cuerpo?.accion === "guardar" || cuerpo?.accion === "regla";
    const permiso = await permisoDeModulo(admin, empleado.id, "productos_editar_precios", escribe ? "can_edit" : "can_view");
    if (permiso.roto) return json(req, 503, { error: permiso.roto });
    if (!permiso.puede) return json(req, 403, { error: "No tienes permiso para cambiar precios." });

    const productId = Number(cuerpo?.product_id);

    if (cuerpo?.accion === "ver") {
      // Mientras el ERP siga conectado, los % del producto son los de su ficha
      // («Precios automáticos»): la pantalla arranca con ésos. Si no se pueden
      // leer, se sigue con los del portal y se dice.
      const conectado = await erpConectado(admin);
      let reglaSistema: Regla | null = null;
      let avisoSistema: string | null = null;
      if (conectado && Number.isInteger(productId)) {
        try {
          reglaSistema = reglaDesdeErp((await leerFichaDe(await entrarAlSistema(), productId)).descuentos);
        } catch (e) {
          console.error("precios-catalogo ver: ficha", e);
          avisoSistema = "No se pudieron leer los descuentos guardados de este producto. Se muestran los del portal.";
        }
      }
      const [pres, reglas, pend] = await Promise.all([
        presentacionesDe(admin, productId), reglasDe(admin, productId),
        admin.from("precio_cambios").select("id_presentacion, lista, despues, erp_intentos, erp_error, created_at")
          .eq("product_id", productId).eq("erp_aplica", true).is("erp_enviado_at", null).order("id"),
      ]);
      if (pend.error) throw new Error(`leer pendientes: ${pend.error.message}`);
      return json(req, 200, {
        producto: reglas.producto, presentaciones: pres.map(({ raw: _r, ...p }) => p),
        regla: { producto: reglas.deProducto, laboratorio: reglas.deLaboratorio, efectiva: reglas.efectiva },
        pendientes: pend.data, hallazgos: revisarPrecios(pres), erp_conectado: conectado,
        regla_sistema: reglaSistema, aviso_sistema: avisoSistema,
      });
    }

    if (cuerpo?.accion === "vista_previa" || cuerpo?.accion === "guardar") {
      if (!Number.isInteger(productId)) throw new ErrorUsuario("Falta el producto.");
      const cambios: Cambio[] = Array.isArray(cuerpo.cambios) ? cuerpo.cambios : [];
      const escrito = cuerpo.costo_unidad == null || cuerpo.costo_unidad === "" ? null : Number(cuerpo.costo_unidad);
      if (escrito != null && !(escrito > 0)) throw new ErrorUsuario("El costo no es válido.");
      const [pres, reglas] = await Promise.all([presentacionesDe(admin, productId, escrito), reglasDe(admin, productId)]);
      if (!pres.length) throw new ErrorUsuario("El producto no tiene presentaciones activas.");
      // La regla del producto que se está escribiendo, si la pantalla la manda.
      const reglaProducto = cuerpo.regla_producto !== undefined ? leerRegla(cuerpo.regla_producto) : reglas.deProducto;
      const reglaCambia = cuerpo.regla_producto !== undefined && !mismaRegla(reglaProducto, reglas.deProducto);
      const r = calcular(pres, reglaEfectiva(reglaProducto, reglas.deLaboratorio), cambios);
      if (cuerpo.accion === "vista_previa") return json(req, 200, { ...r, regla_cambia: reglaCambia });
      if (r.bloquea) return json(req, 422, { error: "Hay precios que dejan pérdida. Corrígelos antes de guardar.", ...r });
      if ((await conPrecioFijo(admin, [productId])).size) return json(req, 409, { error: MOTIVO_PRECIO_FIJO, precio_fijo: true });
      if (!r.diferencias.length && !reglaCambia) return json(req, 200, { ...r, guardado: false, mensaje: "No hay cambios." });
      if (reglaCambia) await guardarRegla(admin, { product_id: productId }, reglaProducto ?? {}, empleado.id);
      const conectado = await erpConectado(admin);
      await registrar(admin, productId, r.diferencias, reglaCambia ? "regla_producto" : "manual", crypto.randomUUID(), empleado.id, conectado);
      const erp = conectado ? await empujarProducto(admin, await entrarAlSistema(), productId, reglaCambia && !r.diferencias.length) : null;
      return json(req, 200, { ...r, guardado: true, erp });
    }

    if (cuerpo?.accion === "regla") {
      const lab = cuerpo.laboratorio_id != null ? Number(cuerpo.laboratorio_id) : null;
      const prod = cuerpo.product_id != null ? productId : null;
      if ((lab == null) === (prod == null)) throw new ErrorUsuario("La regla es de un laboratorio o de un producto.");
      const regla = leerRegla(cuerpo.regla);

      const productos = lab != null ? await productosDeLaboratorio(admin, lab) : [prod!];
      const fijos = await conPrecioFijo(admin, productos);
      // De un producto solo: no se guarda nada. De un laboratorio: se salta.
      if (prod != null && fijos.size) return json(req, 409, { error: MOTIVO_PRECIO_FIJO, precio_fijo: true });
      // Cómo quedaría cada producto con la regla nueva puesta en su lugar.
      const resultado = { cambian: 0, sin_cambio: 0, saltados: [] as { product_id: number; nombre: string; motivo: string }[], ejemplos: [] as unknown[] };
      const aGuardar: { product_id: number; difs: any[] }[] = [];
      for (const pid of productos) {
        const [pres, reglas] = await Promise.all([presentacionesDe(admin, pid), reglasDe(admin, pid)]);
        if (!pres.length) continue;
        if (fijos.has(pid)) {
          resultado.saltados.push({ product_id: pid, nombre: reglas.producto.nombre, motivo: MOTIVO_PRECIO_FIJO });
          continue;
        }
        const efectiva = lab != null ? reglaEfectiva(reglas.deProducto, regla) : reglaEfectiva(regla, reglas.deLaboratorio);
        const r = calcular(pres, efectiva, []);
        if (r.bloquea) {
          resultado.saltados.push({ product_id: pid, nombre: reglas.producto.nombre, motivo: r.hallazgos.find((h) => h.nivel === "bloquea")!.mensaje });
          continue;
        }
        if (!r.diferencias.length) { resultado.sin_cambio += 1; continue; }
        resultado.cambian += 1;
        if (resultado.ejemplos.length < 5) resultado.ejemplos.push({ product_id: pid, nombre: reglas.producto.nombre, presentaciones: r.presentaciones });
        aGuardar.push({ product_id: pid, difs: r.diferencias });
      }
      if (!cuerpo.aplicar) return json(req, 200, { ...resultado, productos: productos.length });

      await guardarRegla(admin, lab != null ? { laboratorio_id: lab } : { product_id: prod! }, regla, empleado.id);
      const conectado = await erpConectado(admin);
      const lote = crypto.randomUUID();
      for (const g of aGuardar)
        await registrar(admin, g.product_id, g.difs, lab != null ? "regla_laboratorio" : "regla_producto", lote, empleado.id, conectado);
      let enviados: unknown[] = [];
      if (conectado && aGuardar.length) {
        const cookie = await entrarAlSistema();
        for (const g of aGuardar.slice(0, EN_EL_MOMENTO)) enviados.push(await empujarProducto(admin, cookie, g.product_id));
      } else enviados = [];
      return json(req, 200, {
        ...resultado, productos: productos.length, guardado: true,
        en_cola: conectado ? Math.max(0, aGuardar.length - EN_EL_MOMENTO) : 0, erp: enviados,
      });
    }

    if (cuerpo?.accion === "comparar") return json(req, 200, await comparar(admin, cuerpo.product_ids));

    return json(req, 400, { error: "acción desconocida" });
  } catch (e) {
    if (e instanceof ErrorUsuario) return json(req, e.status, { error: e.message });
    console.error("precios-catalogo:", e);
    return json(req, 500, { error: String((e as Error)?.message ?? e) });
  }
});
