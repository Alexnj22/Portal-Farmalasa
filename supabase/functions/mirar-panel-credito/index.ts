// ¿La caja muestra la tabla de abonos cuando un crédito NO tiene abonos?
// (2026-12-21, paso 0 de la publicación del paquete de caja.)
//
// El cobro lee esa tabla antes de abonar y, si no viene, se detiene. Falta saber
// si un crédito sin abonos la trae vacía o no la trae.
//
//   { branch_id, credito }   → UN crédito por llamada
//
// SÓLO LEE: entra, fija la sucursal de su propia sesión y pide la página. No
// abona, no guarda nada en el portal, y no devuelve ni anota nada del cliente
// (`_shared/panelDeCredito.ts`).
//
// Se corre a mano con el secreto del circuito «sync», con --no-verify-jwt.

import { getErpBranchMap, requireInvokeSecret } from "../_shared/security.ts";
import { abrirSala, ABONO_URL, getCortesCreds, getSessionCookie } from "../_shared/creditos.ts";
import { formaDelPanel } from "../_shared/panelDeCredito.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { ok: false, error: "método no permitido" });
  if (!requireInvokeSecret(req, "sync")) return json(401, { ok: false, error: "no autorizado" });
  const body = await req.json().catch(() => ({}));
  const credito = String(body?.credito ?? "");
  const sala = getErpBranchMap().find((e) => e.branchId === Number(body?.branch_id));
  if (!/^\d{1,9}$/.test(credito) || !sala) return json(400, { ok: false, error: "Van branch_id y credito." });

  try {
    const { username, password } = getCortesCreds();
    const cookie = await getSessionCookie(username, password);
    await abrirSala(cookie, sala.erpId);
    const resp = await fetch(`${ABONO_URL}?id_credito=${credito}`, {
      headers: { Cookie: cookie, "X-Requested-With": "XMLHttpRequest" },
      signal: AbortSignal.timeout(30_000),
    });
    const html = await resp.text();
    return json(200, { ok: true, http: resp.status, redirigida: resp.redirected, ...formaDelPanel(html, credito) });
  } catch (e) {
    console.error("[mirar-panel-credito]", (e as Error)?.message ?? e);
    return json(502, { ok: false, error: "No se pudo leer la caja." });
  }
});
