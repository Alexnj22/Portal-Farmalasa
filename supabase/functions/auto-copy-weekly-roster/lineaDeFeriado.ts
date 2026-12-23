export type Feriado = {
  cae: string;
  name: string;
  type: string;
  municipality?: string | null;
  branch_ids?: (number | string)[] | null;
};

/** El renglón del aviso. Una fiesta patronal (`LOCAL`) dice siempre dónde es: a
 *  secas se leería como asueto de todas las sucursales. */
export function lineaDeFeriado(h: Feriado, sucursales: Map<number, string>): string {
  const linea = `• ${h.cae}: ${h.name}`;
  if (h.type !== 'LOCAL') return linea;
  const nombres = (h.branch_ids || []).map(id => sucursales.get(Number(id))).filter(Boolean);
  if (nombres.length > 0) return `${linea}, sólo en ${nombres.join(', ')}`;
  return h.municipality
    ? `${linea}, sólo en ${h.municipality}`
    : `${linea}, sólo en algunas sucursales`;
}
