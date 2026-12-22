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
): Promise<{ sospechosas: number; revisadas: number; avisadas: number }> {
  const todas = sospechosasDelCatalogo(productos);
  const r = { sospechosas: todas.length, revisadas: 0, avisadas: 0 };
  if (!todas.length) return r;

  // Las más nuevas primero: el número de producto crece. El tope de 200 evita
  // una dirección enorme; hoy son dos.
  const lista = todas.sort((a, b) => b.product_id - a.product_id).slice(0, 200);
  const { data: vistas, error } = await admin.from("audit_logs").select("target_id")
    .eq("action", ACCION).in("target_id", lista.map(marcaDe))
    .gte("created_at", new Date(Date.now() - 30 * 86_400_000).toISOString()).limit(900);
  if (error) throw new Error(`leer lo ya revisado: ${error.message}`);
  const ya = new Set((vistas ?? []).map((v: { target_id: string }) => v.target_id));
  const nuevas = lista.filter((c) => !ya.has(marcaDe(c))).slice(0, TOPE);
  if (!nuevas.length) return r;

  const cookie = await entrarAlSistema();
  const avisados = new Set<number>();
  for (const c of nuevas) {
    const ficha = await leerFichaDe(cookie, c.product_id);
    const repetida = repetidasVisibles(ficha).some((p) => Number(p.id_pp) === c.tipo);
    // Primero la marca: si se avisara antes y la marca fallara, avisaría cada 10 minutos.
    const { data: fila, error: eA } = await admin.from("audit_logs").insert({
      action: ACCION, target_id: marcaDe(c), user_id: null, user_name: "Sincronización del catálogo",
      source: "SYSTEM", severity: repetida ? "WARNING" : "INFO",
      details: { product_id: c.product_id, producto: ficha.nombre, unidades: c.unidades, cuantas: c.cuantas, repetida },
    }).select("id").single();
    if (eA) throw new Error(`anotar lo revisado: ${eA.message}`);
    r.revisadas++;
    if (!repetida || avisados.has(c.product_id)) continue;
    try {
      const gente = await quienesEditanPrecios(admin);
      if (!gente.length) throw new Error("nadie edita precios");
      const { error: eN } = await admin.rpc("notify_employees", {
        p_recipients: gente, p_type: "PRESENTACION_REPETIDA", p_title: "Un producto tiene una presentación repetida",
        p_body: `${ficha.nombre}: hay ${c.cuantas} iguales de ${c.unidades} ${c.unidades === 1 ? "unidad" : "unidades"}. Oculta la que no se usa.`.slice(0, 240),
        p_link: "/productos", p_metadata: { origen: "sync-products", product_id: c.product_id }, p_push: true,
      });
      if (eN) throw new Error(eN.message);
      avisados.add(c.product_id);
      r.avisadas++;
    } catch (e) {
      // Sin aviso no queda como vista: la próxima corrida lo vuelve a intentar.
      const { error: eD } = await admin.from("audit_logs").delete().eq("id", fila.id);
      if (eD) console.error("[repetidas] quitar la marca:", eD.message);
      throw e;
    }
  }
  return r;
}
