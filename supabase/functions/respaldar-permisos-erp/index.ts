// Respaldo de los permisos de cada usuario del sistema de origen, antes del
// 1 de enero (2026-12-19, aprobado por el usuario: «si. asi ante cualquier cosa
// los dejas igual.»).
//
// SÓLO LEE. Entra con la cuenta que ya usan las otras funciones (login, que
// ya hacen todas) y después sólo GET. Nunca guarda claves, hashes ni el
// expresscode: todo campo de contraseña o código se descarta ANTES de salir de
// esta función. Restaurar es otra cosa y necesita su propio sí.
//
// Modos (ADMIN_INVOKE_SECRET, se corre a mano):
//   { explorar: true }          la lista de usuarios: forma de la página.
//   { explorar: true, url: "x" } una página del mismo sistema (ruta relativa .php).
//   { probar: <id> }            un usuario, como en el respaldo, sin guardar.
//   { respaldar: true }         recorre usuario por usuario (2 s de pausa, para
//                               con el primer error) y guarda una tanda en
//                               `erp_permisos_respaldo`. Sólo GET.
//
// Va con --no-verify-jwt: no la llama el navegador.

import { requireInvokeSecret } from "../_shared/security.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { login } from "../_shared/erp-dte.ts";
import { ERP_RAIZ } from "../_shared/erpBase.ts";

const BASE = `${ERP_RAIZ}`;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

// Lo que nunca sale: valores de campos de clave/código y cualquier hash.
// `pwwd`/`ussr` (2026-12-21): la pantalla de anulación trae la contraseña y el
// usuario del MH en campos ocultos con nombres abreviados; `pwd` no calzaba con
// «pwwd». Todo campo OCULTO pierde su valor: lo que se mira aquí es la forma.
const SENSIBLE = /clave|pass|pw+d|us+r|express|hash|token|codigo_?acceso|pin|secret/i;
export function sinSecretos(html: string): string {
  return html
    // <input ... name="clave" value="..."> → sin value
    .replace(/<input\b[^>]*>/gi, (tag) =>
      (SENSIBLE.test(tag) || /type\s*=\s*["']?(password|hidden)/i.test(tag)) ? tag.replace(/\svalue\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, ' value=""') : tag)
    // <textarea id="tok">…</textarea> y cualquier JWT o «Bearer …» suelto
    .replace(/(<textarea\b[^>]*>)[\s\S]*?(<\/textarea>)/gi, "$1$2")
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[token]")
    .replace(/Bearer\s+\S+/gi, "Bearer [token]")
    // cadenas con forma de hash (32+ hex, bcrypt)
    .replace(/\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}/g, "[hash]")
    .replace(/\b[a-f0-9]{32,}\b/gi, "[hash]");
}

async function get(cookie: string, ruta: string): Promise<{ status: number; html: string }> {
  const res = await fetch(`${BASE}/${ruta}`, {
    headers: { Cookie: cookie, "User-Agent": "Mozilla/5.0", Referer: `${BASE}/dashboard.php` },
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  return { status: res.status, html: await res.text() };
}

const texto = (h: string) => h.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

// Cada control de un formulario: nombre, tipo, valor y si está marcado. Los
// sensibles salen sin valor (ya los vació `sinSecretos`).
const attr = (tag: string, n: string) => (tag.match(new RegExp(`\\s${n}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i")) ?? [])
  .slice(2).find((x) => x !== undefined) ?? null;
export function campos(html: string) {
  const out: { tag: string; name: string | null; id: string | null; type: string | null; value: string | null; checked: boolean }[] = [];
  for (const m of html.matchAll(/<(input|select|textarea)\b[^>]*>/gi)) {
    const tag = m[0];
    const name = attr(tag, "name");
    const sensible = SENSIBLE.test(name ?? "") || /password/i.test(attr(tag, "type") ?? "");
    out.push({ tag: m[1].toLowerCase(), name, id: attr(tag, "id"), type: attr(tag, "type"),
      value: sensible ? null : attr(tag, "value"), checked: /\schecked\b/i.test(tag) });
  }
  return out;
}

// La opción elegida de un <select name="x">: valor y texto.
export function elegida(html: string, name: string): { valor: string | null; texto: string } | null {
  const m = html.match(new RegExp(`<select\\b[^>]*name\\s*=\\s*["']?${name}["']?[^>]*>([\\s\\S]*?)</select>`, "i"));
  if (!m) return null;
  const op = [...m[1].matchAll(/<option\b([^>]*)>([^<]*)/gi)].find((o) => /\sselected\b/i.test(o[1]));
  if (!op) return { valor: null, texto: "" };
  return { valor: attr(`<option${op[1]}>`, "value"), texto: op[2].trim() };
}

// Cada casilla de permiso con su rótulo: el texto que la sigue hasta la próxima.
export function permisosDe(html: string) {
  const out: { id: string; rotulo: string; marcado: boolean }[] = [];
  const re = /<input\b[^>]*name\s*=\s*["']?myCheckboxes["']?[^>]*>/gi;
  const ms = [...html.matchAll(re)];
  ms.forEach((m, i) => {
    const fin = i + 1 < ms.length ? ms[i + 1].index! : Math.min(html.length, m.index! + m[0].length + 400);
    // El rótulo es el texto hasta la primera etiqueta que cierra (</label>,
    // </td>…): lo que viene después es el título de la sección siguiente.
    const tramo = html.slice(m.index! + m[0].length, fin);
    const cierre = tramo.search(/<\/(label|td|li|div|p|span)>/i);
    const rotulo = texto(cierre >= 0 ? tramo.slice(0, cierre) : tramo).slice(0, 120);
    out.push({ id: String(attr(m[0], "value")), rotulo, marcado: /\schecked\b/i.test(m[0]) });
  });
  return out;
}

const pausa = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function leerUsuario(cookie: string, tanda: string, id: number): Promise<Record<string, unknown>> {
      const p = await get(cookie, `permiso_usuario.php?id_usuario=${id}`);
      if (p.status !== 200) return { error: `permisos de ${id}: ${p.status}` };
      await pausa(2000);
      const e = await get(cookie, `editar_usuario.php?id_usuario=${id}`);
      if (e.status !== 200) return { error: `datos de ${id}: ${e.status}` };
      const hp = sinSecretos(p.html), he = sinSecretos(e.html);
      const permisos = permisosDe(hp);
      if (!permisos.length) return { error: `el usuario ${id} no trajo casillas: la página cambió` };
      const cp = campos(hp).filter((c) => c.name !== "myCheckboxes");
      const ce = campos(he);
      const val = (cs: ReturnType<typeof campos>, n: string) => cs.find((c) => c.name === n)?.value ?? null;
      return {
        tanda, id_usuario_erp: id,
        nombre: val(cp, "nombre"), usuario: val(cp, "usuario"),
        administrador: cp.find((c) => c.name === "admi")?.checked ?? null,
        precio: elegida(hp, "precio")?.valor ?? null,
        empleado_erp: elegida(he, "id_empleado"),
        // Lo demás de las dos pantallas, sin lo sensible (ya sin valor) ni botones.
        controles: [...cp, ...ce].filter((c) => !SENSIBLE.test(c.name ?? "") && c.type !== "password" && c.type !== "submit"),
        permisos,
      };
}

async function respaldar(tanda: string): Promise<Record<string, unknown>> {
    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const cookie = await login();
    const lista = await get(cookie, "admin_usuarios.php");
    if (lista.status !== 200) return { status: 502,  error: `la lista contestó ${lista.status}` };
    const ids = [...new Set([...lista.html.matchAll(/permiso_usuario\.php\?id_usuario=(\d+)/g)].map((m) => Number(m[1])))];
    if (!ids.length) return { status: 502,  error: "la lista no trajo usuarios" };
    const filas: Record<string, unknown>[] = [];
    for (const id of ids) {
      const fila = await leerUsuario(cookie, tanda, id);
      if ("error" in fila) return { status: 502, ...fila, leidos: filas.length, tanda: null };
      filas.push(fila);
      await pausa(2000);
    }
    // Todo o nada: una tanda a medias no sirve para restaurar.
    const { error } = await admin.from("erp_permisos_respaldo").insert(filas);
    if (error) return { status: 500,  error: `guardar: ${error.message}` };
    return { status: 200,  tanda, usuarios: filas.length,
      marcados: filas.reduce((s, f) => s + (f.permisos as { marcado: boolean }[]).filter((x) => x.marcado).length, 0) };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "método no permitido" });
  if (!requireInvokeSecret(req)) return json(401, { error: "no autorizado" });
  let cuerpo: any;
  try { cuerpo = await req.json(); } catch { return json(400, { error: "cuerpo inválido" }); }

  if (cuerpo?.explorar === true) {
    const ruta = typeof cuerpo.url === "string" ? cuerpo.url : "admin_usuarios.php";
    if (!/^[a-z0-9_]+\.php(\?[a-z0-9_=&%-]*)?$/i.test(ruta)) return json(400, { error: "url inválida" });
    const cookie = await login();
    const r = await get(cookie, ruta);
    if (r.status !== 200) return json(502, { error: `el sistema contestó ${r.status}`, ruta });
    const limpio = sinSecretos(r.html);
    const cuerpoHtml = limpio.replace(/^[\s\S]*?<div[^>]*id=["']page-wrapper["'][^>]*>/i, "");
    return json(200, {
      ruta,
      bytes: r.html.length,
      titulo: (limpio.match(/<title>([^<]*)/i) ?? [])[1] ?? null,
      enlaces: [...new Set([...cuerpoHtml.matchAll(/(?:href|action)\s*=\s*["']([^"'#]+\.php[^"']*)["']/gi)].map((m) => m[1]))].slice(0, 80),
      llamadas: [...new Set([...cuerpoHtml.matchAll(/onclick\s*=\s*["']([^"']{0,160})["']/gi)].map((m) => m[1]))].slice(0, 40),
      ajax: [...new Set([...limpio.matchAll(/url\s*:\s*["']([^"']+)["']/gi)].map((m) => m[1]))].slice(0, 40),
      campos: campos(cuerpoHtml).slice(0, 400),
      texto: texto(cuerpoHtml).slice(0, 6000),
    });
  }
  if (Number.isInteger(cuerpo?.probar)) {
    // Un usuario, leído igual que en el respaldo, SIN guardar.
    return json(200, await leerUsuario(await login(), "prueba", cuerpo.probar));
  }
  if (cuerpo?.respaldar === true) {
    // Son ~17 usuarios × 2 páginas con pausa: pasa el límite de una respuesta.
    // Responde 202 con la tanda y sigue; el resultado queda en los logs y en la
    // tabla (todo o nada).
    const tanda = crypto.randomUUID();
    // @ts-ignore EdgeRuntime existe en el runtime de Supabase
    EdgeRuntime.waitUntil(respaldar(tanda).then((r) => console.log("[respaldar-permisos-erp]", JSON.stringify(r)))
      .catch((e) => console.error("[respaldar-permisos-erp] falló:", (e as Error).message)));
    return json(202, { tanda, en_curso: true });
  }
  return json(400, { error: "modo desconocido" });
});
