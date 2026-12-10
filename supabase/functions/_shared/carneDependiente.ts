// El vencimiento del carné DIGITAL de dependiente de farmacia (2026-12-10).
//
// El QR del Consejo lleva a una dirección del estilo
// `https://expedientes.srs.gob.sv/carnets/dependientes/<n°>` que devuelve un
// PDF de una hoja (TCPDF) con el texto:
//
//     <nombre> <documento> JULIO 2025 JULIO 2027 <n°> Acredita a: …
//     EXPEDICIÓN EXPIRACIÓN …
//
// Las dos fechas son MES y AÑO, sin día. El carné vale todo el mes de
// expiración, así que el vencimiento es el ÚLTIMO día de ese mes. De las fechas
// que aparecen, la de expiración es la más tardía: no se depende del orden del
// texto, que el extractor puede cambiar.
//
// El sitio es del gobierno: se lee sólo al escanear el QR y en el barrido
// mensual, una dirección a la vez y con plazo. Nunca en un bucle sin freno.

const MESES = ['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO',
  'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];

// Misma regla que `src/utils/carneDeDependiente.js` y el CHECK de la base.
const DEL_CSSP = /^https:\/\/([a-z0-9-]+\.)*srs\.gob\.sv\/./i;
export const esCarneDelConsejo = (url: string) => DEL_CSSP.test(String(url || '').trim());

const ultimoDia = (anio: number, mes: number) => {
  const d = new Date(Date.UTC(anio, mes, 0)).getUTCDate(); // mes 1-12 → día 0 del siguiente
  return `${anio}-${String(mes).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};

export interface FechasDelCarne { expedicion: string | null; vence: string | null }

/** Del texto del PDF, la expedición (primer día) y el vencimiento (último día del mes). */
export function fechasDelTextoDelCarne(texto: string): FechasDelCarne {
  const limpio = String(texto || '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/SETIEMBRE/g, 'SEPTIEMBRE');
  const re = new RegExp(`\\b(${MESES.join('|')})\\s+(\\d{4})\\b`, 'g');
  const fechas: Array<{ anio: number; mes: number }> = [];
  for (const m of limpio.matchAll(re)) {
    const anio = Number(m[2]);
    if (anio < 2000 || anio > 2100) continue;
    fechas.push({ anio, mes: MESES.indexOf(m[1]) + 1 });
  }
  if (!fechas.length) return { expedicion: null, vence: null };
  fechas.sort((a, b) => a.anio - b.anio || a.mes - b.mes);
  const p = fechas[0];
  const u = fechas[fechas.length - 1];
  // Con una sola fecha no se sabe si es la expedición o la expiración: no se
  // inventa el vencimiento.
  if (fechas.length < 2) return { expedicion: null, vence: null };
  return {
    expedicion: `${p.anio}-${String(p.mes).padStart(2, '0')}-01`,
    vence: ultimoDia(u.anio, u.mes),
  };
}

// La lectura del PDF (fetch + unpdf) vive en `leer-carne-dependiente`: este
// archivo queda puro para que lo prueben las pruebas del portal.
