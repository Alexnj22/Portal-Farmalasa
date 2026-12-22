// Un identificador ALEATORIO de este teléfono, para contar vistas de quien usa
// la app sin cuenta (2026-10-06). No sale de ningún dato del teléfono ni de la
// persona: se inventa la primera vez y se guarda acá.
// Desde el 2026-11-11 también reconoce el teléfono al ENTRAR: el servidor
// pide el código por WhatsApp sólo a un id que ese cliente nunca usó
// (componentes/PasoCodigoWhatsapp.js). Por eso vive en SecureStore, y desde el
// 2026-12-21 los nuevos salen del generador seguro del sistema: adivinar uno
// sería pasar por un teléfono conocido. Los ya guardados se conservan.
import * as SecureStore from 'expo-secure-store';
import { idSeguroCorto } from './idSeguro';

const CLAVE = 'puntos_salud_dispositivo';
let cache = null;

export async function idDispositivo() {
  if (cache) return cache;
  let v = null;
  // Si no se pudo LEER, puede haber uno guardado: no se escribe encima.
  let seLeyo = true;
  try { v = await SecureStore.getItemAsync(CLAVE); } catch { seLeyo = false; }
  if (!v) {
    // Sin el generador, ninguno: el servidor lo trata como teléfono nuevo.
    try { v = idSeguroCorto(); } catch { return null; }
    if (seLeyo) await SecureStore.setItemAsync(CLAVE, v).catch(() => {});
  }
  cache = v;
  return v;
}
