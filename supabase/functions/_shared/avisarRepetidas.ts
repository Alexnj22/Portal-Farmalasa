// Una presentación repetida hecha directo en la caja se avisa sola (2026-12-21,
// el usuario: «busca la forma de corregir eso para que no vuelva a pasar»).
//
// `sync-products` ya recibe el catálogo entero cada 10 minutos: buscar las
// sospechosas no cuesta ninguna petición. Sólo una sospecha NUEVA lee su ficha
// para confirmar el código de barras. Queda anotada en `audit_logs` y no se
// vuelve a mirar en 30 días: un aviso por producto, no uno cada 10 minutos.

import type { ClienteAdmin } from "./security.ts";
import { login as entrarAlSistema } from "./erp-dte.ts";
import { leerFichaDe } from "./erp-regulado.ts";
import { marcaDe, repetidasVisibles, sospechosasDelCatalogo } from "./presentacionRepetida.ts";

const ACCION = "PRESENTACION_REPETIDA_VISTA";
/** Fichas por corrida. Lo demás queda para la siguiente. */
const TOPE = 5;
/** Con la caja lenta esto no puede comerse la corrida: 18 s para todo, un solo
 *  intento de 5 s por ficha, y 2 s aparte para quitar una marca sin aviso. */
const TOTAL_MS = 18_000;
const POR_LECTURA_MS = 5_000;

async function conPlazo<T>(que: PromiseLike<T>, ms: number, cual: string): Promise<T> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      que,
      new Promise<never>((_, no) => { reloj = setTimeout(() => no(new Error(`${cual}: no contestó a tiempo`)), Math.max(ms, 1)); }),
    ]);
  } finally { clearTimeout(reloj); }
}

async function quienesEditanPrecios(admin: ClienteAdmin): Promise<string[]> {
  const { data: perm, error: eP } = await admin.from("role_permissions").select("role_id")
    .eq("module_key", "productos_editar_precios").eq("can_edit", true);
  if (eP) throw new Error(`permisos: ${eP.message}`);
  const cargos = (perm ?? []).map((p: { role_id: number }) => p.role_id);
  if (!cargos.length) return [];
  const { data, error } = await admin.from("employees").select("id")
    .eq("status", "ACTIVO").or(`role_id.in.(${cargos.join(",")}),secondary_role_id.in.(${cargos.join(",")})`)
    .or("tipo_ficha.is.null,tipo_ficha.eq.empleado");
  if (error) throw new Error(`personal: ${error.message}`);
  return (data ?? []).map((e: { id: string }) => e.id);
}

export async function avisarRepetidas(
  admin: ClienteAdmin,
  // deno-lint-ignore no-explicit-any
  productos: any[],
): Promise<{ sospechosas: number; revisadas: number; avisadas: number; fallidas: number }> {
  const todas = sospechosasDelCatalogo(productos);
  const r = { sospechosas: todas.length, revisadas: 0, avisadas: 0, fallidas: 0 };
  if (!todas.length) return r;
  const fin = Date.now() + TOTAL_MS;
  const queda = () => fin - Date.now();

  // Las más nuevas primero: el número de producto crece. El tope de 200 evita
  // una dirección enorme; hoy son dos.
  const lista = todas.sort((a, b) => b.product_id - a.product_id).slice(0, 200);
  const { data: vistas, error } = await conPlazo(admin.from("audit_logs").select("target_id")
    .eq("action", ACCION).in("target_id", lista.map(marcaDe))
    .gte("created_at", new Date(Date.now() - 30 * 86_400_000).toISOString()).limit(900), queda(), "lo ya revisado");
  if (error) throw new Error(`leer lo ya revisado: ${error.message}`);
  const ya = new Set((vistas ?? []).map((v: { target_id: string }) => v.target_id));
  const pendientes = lista.filter((c) => !ya.has(marcaDe(c)));
  if (!pendientes.length) return r;
  // Cada corrida empieza una más adelante: unas fichas que siempre fallan no
  // pueden ocupar los cinco lugares para siempre.
  const desde = Math.floor(Date.now() / 600_000) % pendientes.length;
  const nuevas = [...pendientes.slice(desde), ...pendientes.slice(0, desde)].slice(0, TOPE);

  const plazo = () => Math.min(POR_LECTURA_MS, queda());
  const cookie = await conPlazo(entrarAlSistema(plazo()), plazo(), "la sesión");
  const avisados = new Set<number>();
  for (const c of nuevas) {
    if (queda() <= 0) break;
    try {
      const ms = plazo();
      const ficha = await conPlazo(leerFichaDe(cookie, c.product_id, { timeoutMs: ms, reintentos: 1 }), ms, "la ficha");
      const repetida = repetidasVisibles(ficha).some((p) => Number(p.id_pp) === c.tipo);
      // Primero la marca: si se avisara antes y la marca fallara, avisaría cada 10 minutos.
      const { data: fila, error: eA } = await conPlazo(admin.from("audit_logs").insert({
        action: ACCION, target_id: marcaDe(c), user_id: null, user_name: "Sincronización del catálogo",
        source: "SYSTEM", severity: repetida ? "WARNING" : "INFO",
        details: { product_id: c.product_id, producto: ficha.nombre, unidades: c.unidades, cuantas: c.cuantas, repetida },
      }).select("id").single(), queda(), "anotar lo revisado");
      if (eA) throw new Error(`anotar lo revisado: ${eA.message}`);
      r.revisadas++;
      if (!repetida || avisados.has(c.product_id)) continue;
      try {
        const gente = await conPlazo(quienesEditanPrecios(admin), queda(), "quién edita precios");
        if (!gente.length) throw new Error("nadie edita precios");
        const { error: eN } = await conPlazo(admin.rpc("notify_employees", {
          p_recipients: gente, p_type: "PRESENTACION_REPETIDA", p_title: "Un producto tiene una presentación repetida",
          p_body: `${ficha.nombre}: hay ${c.cuantas} iguales de ${c.unidades} ${c.unidades === 1 ? "unidad" : "unidades"}. Oculta la que no se usa.`.slice(0, 240),
          p_link: "/productos", p_metadata: { origen: "sync-products", product_id: c.product_id }, p_push: true,
        }), queda(), "el aviso");
        if (eN) throw new Error(eN.message);
        avisados.add(c.product_id);
        r.avisadas++;
      } catch (e) {
        // Sin aviso no queda como vista: otra corrida lo vuelve a intentar.
        r.revisadas--;
        const { error: eD } = await conPlazo(admin.from("audit_logs").delete().eq("id", fila.id), 2_000, "quitar la marca");
        if (eD) console.error("[repetidas] quitar la marca:", eD.message);
        throw e;
      }
    } catch (e) {
      // Una que falla no frena a las demás: se intenta en otra corrida.
      r.fallidas++;
      console.error(`[repetidas] producto ${c.product_id}:`, (e as Error)?.message ?? e);
    }
  }
  return r;
}
