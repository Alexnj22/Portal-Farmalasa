// Los 262 distritos en una sola lista para elegir uno (2026-12-21): la persona
// busca el suyo y de él salen municipio y departamento. Los códigos son los del
// Ministerio de Hacienda y NO son únicos en el país: viajan siempre los tres.
import { GEO_MH } from '@nucleo/data/geoCodigosMH';

export const plano = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

export const DISTRITOS = GEO_MH.flatMap((d) => d.municipios.flatMap((m) => m.distritos.map(([codigo, nombre]) => ({
  id: `${d.codigo}-${m.codigo}-${codigo}`, nombre, donde: `${m.nombre}, ${d.nombre}`,
  departamento: d.codigo, municipio: m.codigo, distrito: codigo, buscar: plano(`${nombre} ${m.nombre} ${d.nombre}`),
})))).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es') || a.donde.localeCompare(b.donde, 'es'));

/** Todas las palabras escritas, en cualquier orden. Primero los que empiezan así. */
export function buscarDistritos(texto) {
  const palabras = plano(texto).split(/\s+/).filter(Boolean);
  if (!palabras.length) return DISTRITOS;
  const inicio = palabras.join(' ');
  const hallados = DISTRITOS.filter((x) => palabras.every((p) => x.buscar.includes(p)));
  const empieza = (x) => (plano(x.nombre).startsWith(inicio) ? 0 : 1);
  return hallados.sort((a, b) => empieza(a) - empieza(b));
}
