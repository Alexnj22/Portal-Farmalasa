// supabase/functions/disable-employee-auth/index.ts
// Desactiva (ban) o reactiva las cuentas Auth de un empleado:
// 1) la cuenta principal username@farmalasa.app (id = employees.id)
// 2) las cuentas ligadas a su ficha (`employee_auth_accounts`)
// 3) el carné de papel del día
// Se invoca en la baja (TERMINATION), la recontratación (REHIRE), la cancelación
// de una baja, y desde el cron apply-scheduled-employee-events (vía ADMIN_INVOKE_SECRET).

import { createClient } from "npm:@supabase/supabase-js@2";
import { anotarAccionDeCuenta, permisoDeModulo, puedeTocarCuentaDe, requireActiveEmployeeUser } from "../_shared/security.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

// Las cuentas de carné más viejas se buscan por este correo: no todas quedaron
// ligadas a su ficha.
async function kioskPinFromCode(code: string): Promise<string | null> {
  try {
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
    const b64 = btoa(String.fromCharCode(...new Uint8Array(hash)));
    return b64.replace(/[^A-Za-z0-9]/g, "").toUpperCase().substring(0, 8);
  } catch {
    return null;
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "METHOD_NOT_ALLOWED" });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ ok: false, error: "MISSING_AUTH_HEADER" });
    const token = authHeader.replace("Bearer ", "").trim();

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    if (!supabaseUrl || !serviceKey) return json({ ok: false, error: "MISSING_ENV" });

    const admin = createClient(supabaseUrl, serviceKey);

    // Dos vías de autorización: ADMIN_INVOKE_SECRET (cron / interno) o JWT de
    // usuario con permisos (staff_list -> can_edit, igual que
    // set-employee-password).
    //
    // Hasta el 2026-08-24 la segunda vía leía el permiso de
    // `caller.user_metadata`, que lo escribe el propio navegador. Cualquier
    // cuenta activa podía declararse `SUPERADMIN` y desactivarle la cuenta a
    // quien quisiera. El JWT dice QUIÉN sos —eso lo firma Supabase—; el permiso
    // lo resuelve la base. Fase 0 de
    // docs/planes-cerrados/PLAN-BLINDAJE-ANTE-TERCEROS-2026-08-13.md.
    const adminSecret = Deno.env.get("SYNC_INVOKE_SECRET");
    let allowed = !!adminSecret && token === adminSecret;
    // La FICHA de quien llama (`employees.id`), no su cuenta de `auth.users`.
    // Ver abajo, en CANNOT_DISABLE_SELF, por qué la diferencia importa acá.
    let caller: { id: string; name: string; code: string } | null = null;

    if (!allowed) {
      caller = await requireActiveEmployeeUser(req, admin);
      if (!caller) return json({ ok: false, error: "INVALID_TOKEN" });

      const permiso = await permisoDeModulo(admin, caller.id, "staff_list", "can_edit");
      // «No se pudo averiguar» no es «no podés»: lo primero se reintenta, lo
      // segundo es una decisión. Contestar lo segundo cuando pasó lo primero
      // manda a la persona por el camino equivocado y esconde la falla real.
      if (permiso.roto) return json({ ok: false, error: "PERMISSION_CHECK_FAILED", details: permiso.roto });
      if (!permiso.puede) return json({ ok: false, error: "INSUFFICIENT_PERMISSIONS" });
    }

    const body = await req.json().catch(() => ({}));
    const employeeId = body?.employeeId ? String(body.employeeId) : "";
    const action = body?.action === "enable" ? "enable" : "disable";
    if (!employeeId) return json({ ok: false, error: "MISSING_FIELDS" });

    // Y este freno recién ahora funciona de verdad. Antes `caller` era el
    // usuario de `auth.users` y `employeeId` es la FICHA, y para 33 de las 42
    // personas que usan el portal esos dos ids NO son el mismo valor: entran por
    // una cuenta `*@staff.local` ligada en `employee_auth_accounts`. O sea que
    // la comparación daba `false` casi siempre y el candado contra
    // desactivarse a uno mismo no cerraba para casi nadie. `caller.id` ahora ES
    // la ficha, resuelta igual que `auth_employee_id()` en la base.
    if (action === "disable" && caller && caller.id === employeeId)
      return json({ ok: false, error: "CANNOT_DISABLE_SELF" });

    // No se bloquea —ni se desbloquea— la cuenta de un cargo de rango mayor
    // (2026-10-14). El cron entra con el secreto y no tiene `caller`: aplica
    // una baja que alguien con permiso ya decidió.
    if (caller) {
      const alcance = await puedeTocarCuentaDe(admin, caller.id, employeeId);
      if (alcance.roto) return json({ ok: false, error: "PERMISSION_CHECK_FAILED", details: alcance.roto });
      if (!alcance.puede) return json({ ok: false, error: "INSUFFICIENT_PERMISSIONS", details: "No puedes cambiar el acceso de un cargo superior al tuyo." });
    }

    const banDuration = action === "disable" ? "876000h" : "none";
    const adminHeaders = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };

    const revokeSessions = async (userId: string) => {
      // Best-effort: revocar los refresh tokens activos (GoTrue admin logout)
      try {
        await fetch(`${supabaseUrl}/auth/v1/admin/users/${userId}/logout`, {
          method: "POST",
          headers: adminHeaders,
        });
      } catch { /* no bloquea la baja */ }
    };

    // 1. Cuenta principal (username@farmalasa.app, id = employees.id)
    let touched = 0;
    const { data: existing, error: errExisting } = await admin.auth.admin.getUserById(employeeId);
    // «No existe» es una respuesta (404); cualquier otro error NO: leído como
    // «no hay cuenta», la baja seguía sin bloquear a nadie.
    if (errExisting && errExisting.status !== 404)
      return json({ ok: false, error: "AUTH_LOOKUP_ERROR", details: errExisting.message });
    if (existing?.user) {
      const { error: updErr } = await admin.auth.admin.updateUserById(employeeId, { ban_duration: banDuration });
      if (updErr) return json({ ok: false, error: "AUTH_UPDATE_ERROR", details: updErr.message });
      if (action === "disable") await revokeSessions(employeeId);
      touched++;
    }

    // 2. Cuentas de carné/kiosco @staff.local. Cada fallo se ANOTA (2026-10-14):
    // antes el `catch {}` se tragaba el bloque entero y un bloqueo que no entró
    // se contaba igual en `touched`, o sea que la respuesta decía «bloqueada»
    // sobre una cuenta que seguía abierta.
    const fallidas: string[] = [];
    const { data: empRows, error: empErr } = await admin.from("employees").select("code, kiosk_pin").eq("id", employeeId).limit(1);
    if (empErr) fallidas.push(`ficha: ${empErr.message}`);
    const code = empRows?.[0]?.code?.trim();
    const pin = empRows?.[0]?.kiosk_pin?.trim();
    const { data: vigente, error: errVigente } = await admin.rpc("carne_cuenta", { p_employee_id: employeeId });
    if (errVigente && errVigente.code !== "PGRST202") fallidas.push(`cuenta del carné: ${errVigente.message}`);

    // Al cerrar, TODAS las ligadas a la ficha más las viejas por su correo. Al
    // reabrir, sólo la del carné vigente: las de carnés anteriores y la
    // `<número>@staff.local` se quedan cerradas.
    const cuentas = new Map<string, string>(); // uid → cómo se nombra en un aviso
    if (action === "disable") {
      const { data: ligadas, error: errLigadas } = await admin.from("employee_auth_accounts")
        .select("auth_user_id").eq("employee_id", employeeId);
      if (errLigadas) fallidas.push(`cuentas ligadas: ${errLigadas.message}`);
      for (const l of (ligadas ?? []) as { auth_user_id: string }[]) {
        if (l.auth_user_id === employeeId) continue;
        // La del carné de papel la apaga el paso 3. Bloqueada aquí, el papel
        // que se le imprima al volver no abriría: emitirlo no quita el bloqueo.
        const { data: suya, error: errSuya } = await admin.auth.admin.getUserById(l.auth_user_id);
        if (errSuya?.status === 404) continue;
        if (errSuya) { fallidas.push(`cuenta ligada: ${errSuya.message}`); continue; }
        if (suya?.user?.email?.startsWith("carne-")) continue;
        cuentas.set(l.auth_user_id, "cuenta ligada");
      }
    }
    const derivado = code ? await kioskPinFromCode(code) : null;
    const correos = action === "disable"
      ? [vigente as string | null, code && `${code.toLowerCase()}@staff.local`, pin && `${pin.toLowerCase()}@staff.local`, derivado && `${derivado.toLowerCase()}@staff.local`]
      : [(vigente as string | null) ?? (pin ? `${pin.toLowerCase()}@staff.local` : null)];
    for (const correo of new Set(correos.filter(Boolean) as string[])) {
      const { data: uid, error: errUid } = await admin.rpc("cuenta_de_carne_temporal", { p_email: correo });
      if (errUid) { fallidas.push(`cuenta de carné: ${errUid.message}`); continue; }
      if (!uid || cuentas.has(uid as string)) continue;
      // Un correo viejo puede ser hoy de otra persona: sólo se toca si no está
      // ligado a nadie más.
      const { data: deQuien, error: errDeQuien } = await admin.from("employee_auth_accounts")
        .select("employee_id").eq("auth_user_id", uid as string).maybeSingle();
      if (errDeQuien) { fallidas.push(`cuenta de carné: ${errDeQuien.message}`); continue; }
      if (deQuien && deQuien.employee_id !== employeeId) continue;
      cuentas.set(uid as string, "cuenta de carné");
    }

    for (const [uid, nombre] of cuentas) {
      try {
        const { error: banErr } = await admin.auth.admin.updateUserById(uid, { ban_duration: banDuration });
        if (banErr) { fallidas.push(`${nombre}: ${banErr.message}`); continue; }
        if (action === "disable") await revokeSessions(uid);
        touched++;
      } catch (e) {
        fallidas.push(`${nombre}: ${String((e as Error)?.message ?? e)}`);
      }
    }

    // 3. El carné de PAPEL del día (2026-10-14). Vale hasta medianoche y su
    // cuenta (`carne-<id>@staff.local`) no la tocaba la baja: quien se iba con
    // el papel en el bolsillo seguía entrando el resto del día.
    if (action === "disable") {
      const { data: papeles, error: papErr } = await admin.from("carnes_temporales")
        .update({ anulado_el: new Date().toISOString() })
        .eq("employee_id", employeeId).is("anulado_el", null)
        .select("auth_user_id");
      if (papErr) fallidas.push(`carné de papel: ${papErr.message}`);
      for (const p of (papeles ?? []) as { auth_user_id: string | null }[]) {
        if (!p.auth_user_id) continue;
        const { error: apErr } = await admin.rpc("apagar_cuenta_de_carne_temporal", { p_auth_user_id: p.auth_user_id });
        if (apErr) fallidas.push(`carné de papel: ${apErr.message}`);
        else touched++;
      }
    }

    if (caller) {
      await anotarAccionDeCuenta(admin, caller, action === "disable" ? "ACCESO_CERRADO" : "ACCESO_REABIERTO", employeeId,
        { cuentas: touched, fallidas }, fallidas.length ? "CRITICAL" : "WARNING");
    }
    if (fallidas.length) return json({ ok: false, error: "PARCIAL", details: fallidas.join(" · "), accounts: touched });
    if (touched === 0) return json({ ok: true, skipped: "NO_AUTH_USER" });
    return json({ ok: true, action, accounts: touched });
  } catch (e) {
    return json({ ok: false, error: "UNHANDLED", details: String((e as Error)?.message ?? e) });
  }
});
