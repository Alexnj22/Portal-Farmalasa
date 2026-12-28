// Un paquete (ZIP) a la hoja de compartir: los archivos `{ name, texto }` que
// arma el núcleo, comprimidos con `fflate` —el portal usa `client-zip`, que
// necesita las secuencias del navegador—. Es una salida de datos: se anota con
// `registrarEgreso` sólo cuando el archivo se entregó.
import { strToU8, zipSync } from 'fflate';
import { registrarEgreso } from '@nucleo/data/egreso';
import { compartirContenido, nombreDeArchivo } from '../compartirArchivo';

export async function compartirZip({ entradas, nombre, modulo, detalle = {} }) {
  const zip = zipSync(Object.fromEntries(entradas.map((e) => [e.name, strToU8(e.texto)])));
  const archivo = nombreDeArchivo(nombre);
  if (!(await compartirContenido(archivo, zip))) return false;
  registrarEgreso(modulo, { formato: 'zip', filas: entradas.length, detalle: { archivo, via: 'app', ...detalle } });
  return true;
}
