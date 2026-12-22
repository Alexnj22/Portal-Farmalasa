// Las condiciones de la compra sin cuenta se aceptan UNA vez por teléfono
// (decisión del usuario, 2026-12-22). Se guarda la versión aceptada; si el
// servidor publica otra, se enseñan de nuevo. La clave es propia: no son las
// mismas condiciones que las de reservar con cuenta. No se borra al cerrar
// sesión. En la web, SecureStore guarda en el navegador (entrada.web.js).
import * as SecureStore from 'expo-secure-store';

export const CLAVE_CONDICIONES = 'puntos_salud_terminos_sin_cuenta';

/** ¿Este teléfono ya aceptó ESTA versión? Si no se puede leer, se enseñan. */
export async function yaAcepto(version) {
  if (!version) return false;
  try { return (await SecureStore.getItemAsync(CLAVE_CONDICIONES)) === String(version); } catch { return false; }
}

/** Si no se pudo guardar, la compra sigue: la próxima vez se enseñan otra vez. */
export const recordarAceptadas = async (version) => {
  try { await SecureStore.setItemAsync(CLAVE_CONDICIONES, String(version)); } catch { /* se enseñan otra vez */ }
};
