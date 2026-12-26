// Desde qué conexión llega un pedido, para los topes por conexión.
//
// `cf-connecting-ip` lo pone Cloudflare: quien intenta mandarlo recibe un 403 y
// no llega a la función (comprobado el 2026-12-25). `x-forwarded-for` no se usa.

/** La conexión, o null si no se sabe. En IPv6 vale la red (/64): dentro de ella
 *  un mismo equipo cambia de dirección cuando quiere. */
export function conexionDe(headers: Headers): string | null {
  const ip = (headers.get("cf-connecting-ip") ?? "").trim().toLowerCase();
  const v4 = ip.replace(/^::ffff:/, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) return v4;
  if (!/^[0-9a-f:]+$/.test(ip) || !ip.includes(":")) return null;
  const [antes, despues] = ip.split("::");
  const a = antes ? antes.split(":") : [];
  const b = despues ? despues.split(":") : [];
  const partes = despues === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill("0"), ...b];
  if (partes.length !== 8) return null;
  return partes.slice(0, 4).map((p) => p.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

/** Lo que se guarda: una huella con llave, nunca la dirección. */
export async function huellaDeConexion(headers: Headers, llave: string): Promise<string | null> {
  const c = conexionDe(headers);
  if (!c || !llave) return null;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(llave), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const f = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`conexion:${c}`));
  return [...new Uint8Array(f)].map((x) => x.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
