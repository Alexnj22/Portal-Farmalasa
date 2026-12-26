// «Mis datos» de la app de clientes (2026-12-22): lo que se contesta cuando no
// se guarda, y cómo se muestran el documento y el teléfono.

const no = (motivo: string, mensaje: string) => ({ ok: false as const, motivo, mensaje });

/** Códigos por WhatsApp que una cuenta puede pedir en un día para cambiar su número. */
export const CODIGOS_DE_CAMBIO_AL_DIA = 5;

/** Por el motivo que devuelve la base. Lo que la app recibe es `motivo` y `mensaje`. */
export const DATOS_NO: Record<string, { ok: false; motivo: string; mensaje: string }> = {
  sin_ficha: no("sin_ficha", "Tu registro todavía está pendiente. Podrás cambiar tus datos cuando esté listo."),
  sin_sesion: no("sin_sesion", "Entra otra vez para cambiar tus datos."),
  dui_por_confirmar: no("dui_por_confirmar", "Muestra tu DUI en cualquiera de nuestras sucursales para usar esto."),
  muchos_intentos: no("muchos_intentos", "Demasiados intentos. Espera una hora."),
  limite: no("limite", "Cambiaste tu número hace poco. Si necesitas otro cambio, pídelo en una sucursal."),
  limite_nacimiento: no("limite", "Ya corregiste tu fecha este año. Si está mal, pide el cambio en una sucursal con tu DUI."),
  datos: no("datos", "Revisa lo que escribiste."),
  nit: no("datos", "Revisa el NIT: hay un número mal escrito."),
  nit_no_es_tu_dui: no("datos", "Ese NIT de 9 números no es tu DUI. Revísalo."),
  giro: no("datos", "Elige tu actividad económica de la lista."),
  distrito: no("distrito", "Elige tu departamento, municipio y distrito."),
  en_otra_cuenta: no("en_otra_cuenta", "Ese NIT o NRC ya está en otra cuenta. Pide en una sucursal que lo revisen."),
  no_coinciden: no("no_coinciden", "Los dos números no son iguales."),
  mismo_numero: no("mismo_numero", "Ya entras con ese número."),
  numero_no_sirve: no("numero_no_sirve", "Ese número no sirve para entrar a tu cuenta. Usa otro."),
  sin_documento: no("limite", "Para cambiar tu número, ve a una sucursal con tu documento."),
  sin_codigo: no("no_enviado", "No pudimos mandarte el código por WhatsApp. Intenta en un rato."),
  muchos_codigos: no("muchos_intentos", "Ya te mandamos varios códigos hoy. Intenta mañana o escríbenos: con gusto te ayudamos."),
  tope_origen: no("muchos_intentos", "Ahora no podemos mandarte el código. Intenta en una hora o escríbenos: con gusto te ayudamos."),
  codigo: no("codigo", "Ese código no es. Revisa el mensaje de WhatsApp."),
  codigo_incompleto: no("codigo", "Escribe los 6 números del mensaje."),
  codigo_vencido: no("codigo_vencido", "Ese código ya no sirve. Pide otro."),
};

/** «••••-1234». Null si no hay teléfono. */
export function enmascararTel(tel: unknown): string | null {
  const d = String(tel ?? "").replace(/\D/g, "");
  return d.length >= 8 ? `••••-${d.slice(-4)}` : null;
}

/** «••••••12-3»: los tres últimos, con el guion del DUI. Null si no hay documento. */
export function enmascararDoc(doc: unknown): string | null {
  const d = String(doc ?? "").replace(/[^A-Za-z0-9]/g, "");
  if (d.length < 7) return null;
  return `${"•".repeat(d.length - 3)}${d.slice(-3, -1)}-${d.slice(-1)}`;
}
