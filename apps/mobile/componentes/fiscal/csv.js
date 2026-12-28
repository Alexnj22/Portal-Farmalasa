// Un CSV a la hoja de compartir: el MISMO texto que descarga el portal
// (`buildCsvText`, núcleo: separador `;`, BOM y CRLF, que es lo que abre bien
// Excel y lo que compara el anexo), con su nombre. Es una salida de datos: se
// anota con `registrarEgreso` sólo cuando el archivo se entregó.
import { buildCsvText } from '@nucleo/utils/csvExport';
import { registrarEgreso } from '@nucleo/data/egreso';
import { compartirContenido, nombreDeArchivo } from '../compartirArchivo';

export const compartirCsv = ({ headers, rows, ...resto }) => compartirCsvArmado({ ...resto, texto: buildCsvText(headers, rows), filas: Array.isArray(rows) ? rows.length : null });

/** Un CSV que ya viene armado (el de un reporte suelto). */
export async function compartirCsvArmado({ texto, filas, nombre, modulo, detalle = {} }) {
  const archivo = nombreDeArchivo(`${nombre}.csv`);
  if (!(await compartirContenido(archivo, texto))) return false;
  registrarEgreso(modulo, { formato: 'csv', filas, detalle: { archivo, via: 'app', ...detalle } });
  return true;
}
