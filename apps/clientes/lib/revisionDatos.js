// Qué le falta o qué está mal en los datos de una persona (2026-12-22, pedido
// del usuario: «no valida que el DUI sea válido»). Sí se revisaba, pero el botón
// quedaba apagado sin decir por qué. Lo usan Unirme, Reservar sin cuenta y
// Entrar: el mismo texto para el mismo error.
import { duiValido } from './fiscal';
import { telefonoValido } from './formato';
import { nombreLimpio, nombreSirve } from './reservaInvitada';

const digitos = (v) => String(v ?? '').replace(/\D/g, '');

export function errorDeDui(v) {
  const n = digitos(v).length;
  if (!n) return 'Escribe tu DUI.';
  if (n < 9) return 'Tu DUI tiene 9 números.';
  return duiValido(v) ? null : 'Ese DUI no es válido. Revísalo.';
}

export function errorDeTelefono(v) {
  const n = digitos(v).length;
  if (!n) return 'Escribe tu teléfono.';
  if (n < 8) return 'Tu teléfono tiene 8 números.';
  return telefonoValido(v) ? null : 'Revisa tu teléfono: empieza con 2, 6 o 7.';
}

/** El correo es opcional: vacío está bien. */
export const errorDeCorreo = (v) => (!String(v ?? '').trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v).trim()) ? null : 'Revisa tu correo.');

const errorDeNombre = (v, vacio) => {
  const s = nombreLimpio(v);
  if (!s) return vacio;
  if (/\d/.test(s)) return 'Escríbelo sin números.';
  return nombreSirve(s) ? null : 'Escríbelo completo.';
};

/** `{ campo: texto }` de lo que falta o está mal; vacío si todo está bien. */
export function erroresDePersona(f) {
  const e = {
    nombres: errorDeNombre(f?.nombres, 'Escribe tus nombres.'),
    apellidos: errorDeNombre(f?.apellidos, 'Escribe aquí tus apellidos.'),
    documento: errorDeDui(f?.documento),
    telefono: errorDeTelefono(f?.telefono),
  };
  return Object.fromEntries(Object.entries(e).filter(([, v]) => v));
}

/** ¿Se avisa ya, mientras escribe? Sólo cuando el número está completo y no sirve. */
export const seVeMal = (campo, v) => (campo === 'documento' ? digitos(v).length === 9 : campo === 'telefono' ? digitos(v).length === 8 : false);

// «de la Cruz», «de los Ángeles», «del Carmen»: van con la palabra que sigue.
const PARTICULAS = new Set(['de', 'del', 'la', 'las', 'los', 'y', 'san', 'santa']);
function partes(texto) {
  const out = [];
  let junta = '';
  for (const p of nombreLimpio(texto).split(' ').filter(Boolean)) {
    junta = junta ? `${junta} ${p}` : p;
    if (!PARTICULAS.has(p.toLowerCase())) { out.push(junta); junta = ''; }
  }
  if (junta) out.push(junta);
  return out;
}

/** ¿Escribió nombre y apellido juntos en «Nombres»? */
export const nombreJunto = (f) => !nombreLimpio(f?.apellidos) && partes(f?.nombres).length >= 2;

/**
 * Las formas de separarlo que se le ofrecen a la persona, que es quien decide:
 * con tres palabras hay dos posibles; con dos no se sabe («Ana María»).
 */
export function comoSepararlo(f) {
  if (!nombreJunto(f)) return [];
  const p = partes(f.nombres);
  const en = (i) => ({ nombres: p.slice(0, i).join(' '), apellidos: p.slice(i).join(' ') });
  if (p.length === 3) return [en(1), en(2)];
  if (p.length === 4) return [en(2)];
  return [];
}
