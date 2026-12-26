// El código de WhatsApp: leerlo de lo que se escribe o se pega, y decir qué pasó
// con él (2026-12-25). Las reglas son del servidor (`app-clientes`): seis
// números, diez minutos y cinco intentos; aquí sólo se cuentan.

export const DURA_SEGUNDOS = 600;
const INTENTOS = 5;

/**
 * Los seis números de lo que se escribió o se pegó. Un mensaje entero también
 * sirve: se toma el grupo de seis («123456», «123 456», «123-456») y no los
 * otros números que traiga.
 */
export function soloElCodigo(texto) {
  const v = String(texto ?? '');
  const junto = v.match(/(?:^|\D)(\d{3})[\s-]?(\d{3})(?!\d)/);
  return junto ? junto[1] + junto[2] : v.replace(/\D/g, '').slice(0, 6);
}

/** «0:42», «9:05». */
export function enMinutos(segundos) {
  const s = Math.max(0, Math.ceil(segundos));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * Qué se le dice a la persona cuando el código no pasó. `fallos` son los de este
 * código, sin contar éste. `otro`: ya no sirve y hay que pedir uno nuevo.
 * `malo`: el código no era; lo escrito se borra.
 */
export function queTieneElCodigo(r, { fallos = 0, vencido = false } = {}) {
  if (r?.motivo === 'codigo_vencido') {
    const texto = vencido ? 'El código venció. Pide otro.'
      : fallos >= INTENTOS - 1 ? 'Demasiados intentos con este código. Pide otro.' : 'Ese código ya no sirve. Pide otro.';
    return { texto, otro: true, malo: true };
  }
  if (r?.motivo === 'codigo') return { texto: 'Ese código no es. Revisa el mensaje de WhatsApp.', otro: false, malo: true };
  return { texto: r?.mensaje ?? 'No se pudo comprobar el código. Intenta de nuevo.', otro: false, malo: false };
}
