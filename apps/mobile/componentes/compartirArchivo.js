// Un archivo a la hoja de compartir del sistema: el ÚNICO camino de la app para
// que salga un CSV, un PDF, un ZIP, un JSON o una imagen.
//
// Por qué existe (2026-12-27): `Share.share({ url })` de React Native sólo
// manda el archivo en iOS. En Android ignora `url`: salía el título suelto, sin
// archivo, y como ahí siempre contesta «compartido», quedaba anotada una salida
// que no ocurrió. En Android va `expo-sharing`, que sí entrega el archivo.
//
// Devuelve `true` cuando el archivo se entregó, para que quien llama anote la
// salida DESPUÉS. iOS dice si se compartió o se canceló; Android no lo dice:
// ahí `true` es que se entregó a la hoja y ésta se cerró.
// Lo vigila `gate:app-compartir`.
import { Platform, Share } from 'react-native';
import * as Sharing from 'expo-sharing';
import { File, Paths } from 'expo-file-system';

const TIPOS = {
  csv: 'text/csv', pdf: 'application/pdf', zip: 'application/zip', json: 'application/json', png: 'image/png',
};
const LARGO = 100;

/** Un nombre que cualquier teléfono acepta, sin perder la extensión. */
export function nombreDeArchivo(nombre) {
  const limpio = String(nombre || 'documento').replace(/[\\/:*?"<>|\n\r]+/g, '-').replace(/\s+/g, ' ').trim();
  const [, base, ext] = limpio.match(/^(.*?)(\.[a-z0-9]{2,4})?$/i);
  return `${base.slice(0, LARGO).trim() || 'documento'}${ext || ''}`;
}

/** Escribe el archivo con su nombre (texto o bytes), listo para compartir. */
export function archivoTemporal(nombre, contenido, opciones) {
  const f = new File(Paths.cache, nombreDeArchivo(nombre));
  if (f.exists) f.delete();
  f.create();
  f.write(contenido, opciones);
  return f;
}

/** Comparte un archivo que ya está en el teléfono. */
export async function compartirArchivo(uri) {
  try {
    const nombre = decodeURIComponent(String(uri).split('/').pop());
    if (Platform.OS === 'ios') {
      const r = await Share.share({ url: uri, title: nombre });
      return r.action === Share.sharedAction;
    }
    const mimeType = TIPOS[nombre.split('.').pop().toLowerCase()];
    await Sharing.shareAsync(uri, { ...(mimeType ? { mimeType } : {}), dialogTitle: nombre });
    return true;
  } catch (e) {
    console.warn('[compartir]', e?.message);
    throw new Error('No se pudo compartir el archivo. Intenta de nuevo.', { cause: e });
  }
}

/** Lo escribe y lo comparte: el caso de casi todos. */
export const compartirContenido = (nombre, contenido, opciones) => compartirArchivo(archivoTemporal(nombre, contenido, opciones).uri);
