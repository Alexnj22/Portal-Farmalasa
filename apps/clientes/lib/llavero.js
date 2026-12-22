// Lo secreto de una compra sin cuenta (2026-12-21): en el llavero del teléfono,
// nunca en `almacen`. En el navegador no hay llavero; ahí sólo va lo que hace
// falta para no perder un pago, y nunca el código para retirar.
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

export const HAY_LLAVERO = Platform.OS !== 'web';

/**
 * `{ ok: true, valor }` con lo guardado (`null` si no hay nada), o `{ ok: false }`
 * si no se pudo leer. No es lo mismo: escribir encima de lo que no se pudo leer
 * borra las reservas ya pagadas (Revisión, 2026-12-21).
 */
export async function leerSecreto(clave) {
  try { return { ok: true, valor: JSON.parse((HAY_LLAVERO ? await SecureStore.getItemAsync(clave) : localStorage.getItem(clave)) ?? 'null') }; } catch { return { ok: false, valor: null }; }
}

/** Con `null` lo borra. Devuelve si quedó hecho: quien va a cobrar necesita saberlo. */
export async function guardarSecreto(clave, valor) {
  try {
    if (valor == null) { if (HAY_LLAVERO) await SecureStore.deleteItemAsync(clave); else localStorage.removeItem(clave); return true; }
    const v = JSON.stringify(valor);
    if (HAY_LLAVERO) await SecureStore.setItemAsync(clave, v); else localStorage.setItem(clave, v);
    return true;
  } catch { return false; }
}
