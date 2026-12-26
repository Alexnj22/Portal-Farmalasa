// El código de WhatsApp: leerlo de lo que se escribe o se pega, y decir qué pasó
// con él (2026-12-25). Las reglas son del servidor (`app-clientes`): seis
// números, diez minutos y cinco intentos; aquí sólo se cuentan.

export const DURA_SEGUNDOS = 600;
const INTENTOS = 5;

// Un grupo de seis que no sea parte de otro número: «123456», «123 456»,
// «123-456». Un DUI, un teléfono o un NIT no tienen ninguno.
const GRUPO = /(?:^|[^\d-])(\d{3})[\s-]?(\d{3})(?!\d|-\d)/;

/** El código dentro de lo que se pegó (vale el mensaje entero), o `null` si no hay ninguno. */
export function codigoPegado(texto) {
  const m = String(texto ?? '').match(GRUPO);
  return m ? m[1] + m[2] : null;
}

/**
 * Qué queda en las casillas cuando el campo pasa de `antes` a `texto`. De uno en
 * uno es escribir. Si entra de golpe es pegar o la sugerencia del teléfono, y ahí
 * sólo vale un código: `null` si no lo hay, para no gastar un intento con un DUI.
 */
export function leerCampo(texto, antes = '') {
  const v = String(texto ?? '');
  if (v.length - antes.length <= 1 || /^\d{0,5}$/.test(v)) return v.replace(/\D/g, '').slice(0, 6);
  return codigoPegado(v.startsWith(antes) ? v.slice(antes.length) : v) ?? codigoPegado(v);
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
