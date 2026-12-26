// supabase/functions/recuperar-contrasena/index.ts
//
// «¿Olvidaste tu contraseña?» de la app del personal (2026-11-17, pedido del
// usuario: «que aparezca olvidé la contraseña … si es automático mejor», y
// «algo que sea gratis»).
//
// Sin sesión (la persona no puede entrar), así que va con `--no-verify-jwt` y
// se cuida sola. Dos acciones:
//
//  · `pedir` { usuario }
//      - Con correo válido en la ficha: un código de 6 dígitos al correo
//        (Resend, ya pagado por el plan gratuito). Se guarda SÓLO su hash,
//        vence en 15 minutos y aguanta 5 intentos. El código NUNCA vuelve en
//        la respuesta: quien sabe el usuario de otro no puede entrar con él.
//      - Sin correo: aviso con push a Talento Humano, Administrador y
//        Supervisor/a de Ventas (el usuario sacó al Gerente General). Lo
//        resuelven desde la ficha con «Restablecer contraseña», que da la
//        temporal de un solo uso y ya respeta el rango (`set-employee-password`).
//  · `canjear` { reto, codigo, nueva }
//      - Comprueba el código y pone la contraseña nueva. La app entra después
//        con ella como con cualquier otra.
//
// A todos se les contesta lo mismo (2026-12-25), exista o no el usuario y tenga
// o no correo: la pantalla dice qué revisar si el código no llega.
//
// Frenos, todos en la base: 15 llamadas por conexión cada 10 minutos; 3 pedidos
// por usuario y conexión cada 15 minutos; 5 intentos por código, y 10 códigos
// malos o 20 correos al día por persona. Al llegar, el correo se cierra ese día
// y se avisa a quien restablece. La contraseña de siempre sigue entrando.
import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders } from "../_shared/security.ts";
import { conexionDe } from "../_shared/origen.ts";

const MINUTOS_VIGENCIA = 15;
// Quién recibe el aviso cuando no hay correo: Administrador (3), Talento
// Humano (11) y Supervisor/a de Ventas (13). Gerente General (2) no, por
// decisión del usuario (2026-11-17).
const CARGOS_QUE_AVISAN = [3, 11, 13];

async function sha256(texto: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function codigoNuevo(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(n).padStart(6, "0");
}

/** Las mismas reglas que `problemaDeContrasenaNueva` del núcleo. */
function problemaDeClave(c: string): string | null {
  if (c.length < 8) return "La contraseña debe tener al menos 8 caracteres.";
  if (!/[A-Z]/.test(c)) return "La contraseña debe tener al menos una mayúscula.";
  if (!/[0-9]/.test(c)) return "La contraseña debe tener al menos un número.";
  return null;
}

/** Auth contesta en inglés: nada de eso llega a la pantalla. */
function errorDeAuthEnEspanol(m: string): string {
  if (/known to be weak|easy to guess|pwned|leaked/i.test(m)) return "Esa contraseña es muy conocida y no es segura. Elige otra.";
  if (/weak|should (contain|be at least)|characters/i.test(m)) return "La contraseña es muy débil. Mínimo 8 caracteres, con una mayúscula y un número.";
  if (/same_password|different from the old/i.test(m)) return "La contraseña nueva tiene que ser distinta de la anterior.";
  return "No se pudo guardar la contraseña. Intenta de nuevo.";
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

function correoHtml(nombre: string, codigo: string): string {
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f5f7;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#1d2433">
<table role="presentation" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:12px;padding:24px" width="100%"><tr><td>
<p style="margin:0 0 4px;font-size:13px;color:#5b6675">Portal Farmasalud</p>
<h1 style="margin:0 0 16px;font-size:20px">Tu código para cambiar la contraseña</h1>
<p style="margin:0 0 16px;font-size:14px">Hola, ${esc(nombre)}. Escribe este código en la app:</p>
<p style="margin:0 0 16px;font-size:34px;font-weight:700;letter-spacing:8px;font-family:monospace">${codigo}</p>
<p style="margin:0 0 8px;font-size:13px;color:#5b6675">Vence en ${MINUTOS_VIGENCIA} minutos y sirve una sola vez.</p>
<p style="margin:16px 0 0;font-size:12px;color:#8a94a3">Si no lo pediste, ignora este correo. Tu contraseña no cambia.</p>
</td></tr></table></body></html>`;
}

// deno-lint-ignore no-explicit-any
type Admin = any;

/** Aviso con push a quien restablece contraseñas, uno por persona y hora. */
async function avisarQueLaRestablezcan(admin: Admin, empId: string, nombre: string | null) {
  const checkKey = `recuperar_clave:${empId}:${new Date().toISOString().slice(0, 13)}`;
  const { data: ya, error: eYa } = await admin.from("notifications").select("id").eq("metadata->>check_key", checkKey).limit(1);
  if (eYa) throw eYa;
  if (ya?.length) return;
  const { data: quienes, error: eQ } = await admin.from("employees").select("id")
    .eq("status", "ACTIVO").in("role_id", CARGOS_QUE_AVISAN).neq("id", empId);
  if (eQ) throw eQ;
  const destinatarios = (quienes ?? []).map((q: { id: string }) => q.id);
  if (!destinatarios.length) return;
  const { error: eN } = await admin.rpc("notify_employees", {
    p_recipients: destinatarios,
    p_type: "RECUPERAR_CONTRASENA",
    p_title: "Olvidó su contraseña",
    p_body: `${nombre ?? "Alguien"} pide una contraseña nueva. Restablécela desde su perfil y entrégale la temporal.`,
    p_link: `/personal/empleado/${empId}`,
    p_metadata: { check_key: checkKey, employee_id: empId },
    p_push: true,
  });
  if (eN) throw eN;
}

/** Manda el código. Si no sale, el código deja de servir y se avisa. */
async function mandarCorreo(admin: Admin, p: { reto: string; codigo: string; empId: string; nombre: string | null; correo: string; llave: string; remitente: string }) {
  const primerNombre = String(p.nombre ?? "").trim().split(/\s+/)[0] || "";
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${p.llave}`, "Content-Type": "application/json", "Idempotency-Key": `clave-${p.reto}` },
    body: JSON.stringify({
      from: p.remitente, to: [p.correo],
      subject: `Tu código es ${p.codigo} — Portal Farmasalud`,
      html: correoHtml(primerNombre, p.codigo),
    }),
    signal: AbortSignal.timeout(20_000),
  }).catch((e) => ({ ok: false, status: 0, text: () => Promise.resolve((e as Error).message) }) as unknown as Response);
  if (r.ok) return;
  console.error(`recuperar: el correo no salió (${r.status}): ${(await r.text()).slice(0, 300)}`);
  const { error } = await admin.from("recuperaciones_de_clave").update({ canal: "aviso" }).eq("id", p.reto);
  if (error) console.error("recuperar: no se cerró el código sin enviar:", error.message);
  await avisarQueLaRestablezcan(admin, p.empId, p.nombre);
}

/** Sigue después de contestar: así la respuesta tarda lo mismo para todos. */
function porDetras(q: Promise<void>) {
  const seguro = q.catch((e) => console.error("recuperar: por detrás:", (e as Error)?.message ?? e));
  // deno-lint-ignore no-explicit-any
  (globalThis as any).EdgeRuntime?.waitUntil?.(seguro);
}

Deno.serve(async (req: Request) => {
  const cors = { ...getCorsHeaders(req), "Access-Control-Allow-Methods": "POST, OPTIONS" };
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ ok: false, mensaje: "Método no permitido." }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "");
  const ip = conexionDe(req.headers) ?? "sin-ip";

  // El tope por conexión se lleva en la base, en una sola llamada: el mismo de
  // la entrada con carné, con su propia cuenta. Si no contesta, no se sigue.
  const { data: lugar, error: eTope } = await admin.rpc("login_intento_reservar", { p_ip: `recuperar:${ip}`, p_tope_red: false });
  if (eTope) {
    console.error("recuperar: el tope no respondió:", eTope.message);
    return json({ ok: false, mensaje: "No se pudo ahora. Intenta en un momento." }, 503);
  }
  if (lugar == null) return json({ ok: false, mensaje: "Demasiados intentos. Espera unos minutos." }, 429);

  try {
    const body = await req.json().catch(() => ({}));
    const accion = body?.accion;

    // ══════════════════════════════════════════════════════════════════
    if (accion === "pedir") {
      const usuario = typeof body?.usuario === "string" ? body.usuario.toLowerCase().trim() : "";
      if (!usuario) return json({ ok: false, mensaje: "Escribe tu usuario." });

      const llave = Deno.env.get("RESEND_API_KEY");
      const remitente = Deno.env.get("CORREO_REMITENTE_CLIENTES") ?? Deno.env.get("CORREO_REMITENTE");
      const reto = crypto.randomUUID();
      const codigo = codigoNuevo();
      const { data: p, error: eP } = await admin.rpc("recuperar_clave_pedir", {
        p_usuario: usuario, p_conexion: ip, p_reto: reto, p_hash: await sha256(`${reto}:${codigo}`),
        p_minutos: MINUTOS_VIGENCIA, p_hay_correo: !!(llave && remitente),
      });
      if (eP) throw eP;
      if (p?.que === "espera") return json({ ok: false, mensaje: "Ya pediste varios códigos. Espera unos minutos." }, 429);
      if (p?.que === "correo") porDetras(mandarCorreo(admin, { reto, codigo, empId: p.employee_id, nombre: p.nombre, correo: p.correo, llave: llave!, remitente: remitente! }));
      if (p?.que === "aviso") porDetras(avisarQueLaRestablezcan(admin, p.employee_id, p.nombre));
      return json({ ok: true, canal: "correo", reto, correo: "tu correo", minutos: MINUTOS_VIGENCIA });
    }

    // ══════════════════════════════════════════════════════════════════
    if (accion === "canjear") {
      const reto = typeof body?.reto === "string" ? body.reto : "";
      const codigo = typeof body?.codigo === "string" ? body.codigo.replace(/\D/g, "") : "";
      const nueva = typeof body?.nueva === "string" ? body.nueva : "";
      if (!/^[0-9a-f-]{36}$/i.test(reto) || codigo.length !== 6) return json({ ok: false, mensaje: "Escribe los 6 números del código." });
      const problema = problemaDeClave(nueva);
      if (problema) return json({ ok: false, mensaje: problema });

      const { data: i, error: eI } = await admin.rpc("recuperar_clave_intento", { p_reto: reto, p_hash: await sha256(`${reto}:${codigo}`) });
      if (eI) throw eI;
      if (i?.r === "no") return json({ ok: false, mensaje: `El código no coincide. Te quedan ${i.quedan} intento${i.quedan === 1 ? "" : "s"}.` });
      if (i?.r !== "ok") return json({ ok: false, mensaje: "Ese código ya no sirve. Pide uno nuevo.", vencido: true });
      const emp = { id: i.employee_id as string, name: i.nombre as string | null };

      const { data: cuenta, error: eA } = await admin.auth.admin.getUserById(emp.id);
      if (eA) throw eA;
      const meta = (cuenta.user?.user_metadata ?? {}) as Record<string, unknown>;

      // Igual que `set-employee-password`: el permiso de la guardia
      // (`definitiva` = deja pasar UNA escritura) en su propia llamada, antes.
      const { error: ePerm } = await admin.auth.admin.updateUserById(emp.id, { app_metadata: { cambio_de_clave: "definitiva" } });
      if (ePerm) throw ePerm;
      const { error: eUpd } = await admin.auth.admin.updateUserById(emp.id, {
        password: nueva, user_metadata: { ...meta, must_change_password: false },
      });
      if (eUpd) {
        const { error: eRet } = await admin.auth.admin.updateUserById(emp.id, { app_metadata: { cambio_de_clave: null } });
        if (eRet) console.error("recuperar: no se retiró el permiso:", eRet.message);
        console.error("recuperar: updateUser:", eUpd.message);
        return json({ ok: false, mensaje: errorDeAuthEnEspanol(eUpd.message) });
      }

      // Usado éste, y muertos los demás vivos de la misma persona.
      const sello = new Date().toISOString();
      const { error: eU } = await admin.from("recuperaciones_de_clave").update({ usada_at: sello })
        .eq("employee_id", emp.id).is("usada_at", null);
      if (eU) console.error("recuperar: no se marcó usado:", eU.message);

      const { error: eLog } = await admin.from("audit_logs").insert({
        action: "CLAVE_RECUPERADA_POR_CORREO", target_id: emp.id, user_id: emp.id, user_name: emp.name ?? null,
        source: "SYSTEM", severity: "WARNING", details: { ip },
      });
      if (eLog) console.error("recuperar: audit_logs:", eLog.message);
      return json({ ok: true });
    }

    return json({ ok: false, mensaje: "Acción desconocida." }, 400);
  } catch (e) {
    console.error("recuperar-contrasena:", (e as Error)?.message ?? e);
    return json({ ok: false, mensaje: "No se pudo completar. Intenta de nuevo en un momento." }, 500);
  }
});
