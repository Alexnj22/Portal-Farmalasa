// ─── pagos-en-linea: anular un pago de n1co desde el portal ────────────────
//
// Nació el 2026-11-30 (pedido del usuario: la lista de transacciones en el
// portal, para admin, con la opción de anular). La LISTA no pasa por acá: la
// lee la pantalla con `pagos_en_linea_listar`. Esta función sólo devuelve,
// porque devolver habla con n1co con credenciales que el navegador no puede
// tener.
//
// Permiso: `pagos_en_linea` `can_edit` (hoy Gerente General y Administrador).
// Módulo de red: no recibe sala.
//
// Orden de los pasos, y por qué:
//   1. `pago_en_linea_devolucion_tomar` decide si se puede (ni devuelto, ni
//      abonado a créditos, ni entregado) y marca la fila: dos clics no
//      devuelven dos veces.
//   2. n1co devuelve.
//   3. `pago_en_linea_devolucion_cerrar` deja el pago devuelto y cancela sus
//      reservas sin saldo a favor. Si n1co dijo que no, se suelta la fila.
//      Si n1co no contestó, la fila QUEDA tomada (2 minutos) y se avisa que se
//      revise en el panel de n1co: no se sabe si devolvió.
import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser } from "../_shared/security.ts";
import { devolverOrden } from "../_shared/n1co.ts";

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (cuerpo: unknown, status = 200) =>
    new Response(JSON.stringify(cuerpo), { status, headers: { ...cors, "content-type": "application/json" } });
  if (req.method !== "POST") return json({ ok: false, error: "Método no permitido." }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const quien = await requireActiveEmployeeUser(req, admin);
  if (!quien) return json({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);
  const permiso = await permisoDeModulo(admin, quien.id, "pagos_en_linea", "can_edit");
  if (permiso.roto) return json({ ok: false, error: permiso.roto }, 503);
  if (!permiso.puede) return json({ ok: false, error: "No tienes permiso para anular pagos en línea." }, 403);

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  if (body.accion !== "anular") return json({ ok: false, error: "Acción desconocida." }, 400);
  const pagoId = Number(body.pago_id);
  const motivo = String(body.motivo ?? "").trim();
  if (!Number.isInteger(pagoId) || pagoId <= 0) return json({ ok: false, error: "Falta qué pago anular." }, 400);
  if (motivo.length < 3 || motivo.length > 300) return json({ ok: false, error: "Escribe el motivo (de 3 a 300 letras)." }, 400);

  const { data: tomado, error: errT } = await admin.rpc("pago_en_linea_devolucion_tomar", { p_pago_id: pagoId });
  if (errT) return json({ ok: false, error: errT.message }, 503);
  if (!tomado?.ok) return json({ ok: false, error: tomado?.error ?? "No se puede anular." }, 409);

  let dev;
  try {
    dev = await devolverOrden(Number(tomado.orden), motivo);
  } catch (e) {
    console.error("pagos-en-linea: n1co no contestó la devolución:", (e as Error)?.message ?? e);
    return json({ ok: false, error: "No hubo respuesta de la pasarela. Revisa en el panel de n1co si se devolvió antes de intentar de nuevo." }, 504);
  }
  if (!dev.ok) {
    const { error: errS } = await admin.rpc("pago_en_linea_devolucion_soltar", { p_pago_id: pagoId });
    if (errS) console.error("pagos-en-linea: no se soltó la fila:", errS.message);
    console.error("pagos-en-linea: n1co rechazó la devolución:", JSON.stringify(dev.crudo).slice(0, 500));
    return json({ ok: false, error: `La pasarela no la aceptó: ${dev.mensaje}` }, 409);
  }

  const { data: cerrado, error: errC } = await admin.rpc("pago_en_linea_devolucion_cerrar", {
    p_pago_id: pagoId, p_employee: quien.id, p_motivo: motivo, p_respuesta: dev.crudo,
  });
  if (errC || !cerrado?.ok) {
    // El dinero YA se devolvió: que no se pierda. Queda en los registros con todo.
    console.error("pagos-en-linea: DEVUELTO en n1co pero no se anotó:", pagoId, errC?.message ?? cerrado?.error, JSON.stringify(dev.crudo));
    return json({ ok: true, aviso: "Se devolvió, pero no se pudo anotar en el portal. Avisa a Soporte.", monto: dev.monto }, 200);
  }
  return json({ ok: true, monto: dev.monto ?? Number(tomado.monto), reservas: cerrado.reservas ?? [] });
});
