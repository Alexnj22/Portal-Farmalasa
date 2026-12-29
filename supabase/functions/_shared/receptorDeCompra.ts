// ¿El documento de Hacienda está a nombre de la empresa?
//
// El contribuyente es una persona natural: un proveedor puede emitirle con su
// NIT o con su DUI, y los dos valen. Los dos salen de la sesión con la que se
// hizo la consulta, nunca de un número escrito aquí.

const digitos = (v: unknown) => String(v ?? "").replace(/\D/g, "");

/** Un DUI tiene 9 dígitos; guardado como número pierde el cero inicial. */
const comoDui = (d: string) => (d.length === 8 ? `0${d}` : d);

export function esReceptorPropio(
  receptor: unknown,
  sesion: { nit: unknown; usuario: unknown },
): boolean {
  const r = digitos(receptor);
  if (!r) return false;
  if (r === digitos(sesion.nit)) return true;
  const dui = comoDui(digitos(sesion.usuario));
  return dui.length === 9 && comoDui(r) === dui;
}
