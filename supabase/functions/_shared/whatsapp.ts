// ─── WhatsApp: el código para entrar desde un teléfono nuevo ────────────────
//
// 2026-11-11. Lo usa `app-clientes` (acción `entrar`). Se manda con la API
// oficial de WhatsApp Business (Cloud API de Meta) y una plantilla de
// AUTENTICACIÓN, que es la única categoría que Meta deja usar para códigos:
// lleva el código en el cuerpo y en el botón «Copiar código».
//
// Docs: https://developers.facebook.com/docs/whatsapp/business-management-api/authentication-templates
//
// Secretos de la función (sin los tres, `whatsappListo()` es falso y la app
// entra como siempre, sin código):
//   WHATSAPP_TOKEN      token permanente de un usuario del sistema con
//                       `whatsapp_business_messaging`.
//   WHATSAPP_PHONE_ID   el «Phone number ID» del número que envía.
//   WHATSAPP_PLANTILLA  el nombre de la plantilla de autenticación aprobada
//                       (idioma `es`, con botón de copiar código).

// v21.0 se retira el 21 de enero de 2027. v27.0 es del 4 de noviembre de 2026 y
// manda el código igual. Meta retira cada versión unos dos años después.
const VERSION_API = "v27.0";

export const whatsappListo = () =>
  !!(Deno.env.get("WHATSAPP_TOKEN") && Deno.env.get("WHATSAPP_PHONE_ID") && Deno.env.get("WHATSAPP_PLANTILLA"));

/** ¿Ese número puede recibir WhatsApp? Los fijos de El Salvador (empiezan con
 *  2) no: no se intenta mandar a un número que nunca lo va a recibir. */
export const recibeWhatsapp = (tel8: string) => /^[67]\d{7}$/.test(tel8);

/** Manda el código. Lanza sólo si es seguro que no salió: faltan las llaves o
 *  Meta lo rechazó. `dudoso` = Meta no contestó a tiempo o falló de su lado: el
 *  mensaje puede llegar después, y se paga. El código tiene que seguir
 *  sirviendo y contar para los topes (2026-12-25). */
export async function enviarCodigoWhatsapp(tel8: string, codigo: string): Promise<"enviado" | "dudoso"> {
  const token = Deno.env.get("WHATSAPP_TOKEN");
  const phoneId = Deno.env.get("WHATSAPP_PHONE_ID");
  const plantilla = Deno.env.get("WHATSAPP_PLANTILLA");
  if (!token || !phoneId || !plantilla) throw new Error("whatsapp: faltan secretos");
  let r: Response;
  try {
    r = await fetch(`https://graph.facebook.com/${VERSION_API}/${phoneId}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: `503${tel8}`,
        type: "template",
        template: {
          name: plantilla,
          language: { code: "es" },
          components: [
            { type: "body", parameters: [{ type: "text", text: codigo }] },
            { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: codigo }] },
          ],
        },
      }),
      // Meta lento no puede dejar al cliente esperando en la pantalla de entrar.
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    console.error("codigo-whatsapp: Meta no contestó, el código sigue sirviendo:", (e as Error).message);
    return "dudoso";
  }
  if (r.ok) return "enviado";
  const texto = await r.text().catch(() => "");
  const falla = `whatsapp ${r.status}: ${texto.slice(0, 300)}`;
  if (r.status >= 500 || r.status === 408) {
    console.error("codigo-whatsapp: Meta falló, el código sigue sirviendo:", falla);
    return "dudoso";
  }
  throw new Error(falla);
}

/** Seis dígitos al azar, con el generador criptográfico (nunca Math.random). */
export function codigoNuevo(): string {
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return String(n).padStart(6, "0");
}
