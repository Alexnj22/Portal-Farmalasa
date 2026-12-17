/**
 * ¿Ya entró el abono que reemplaza a uno borrado? (2026-12-17)
 *
 * Una corrección de abono BORRA el viejo en la caja y pone uno nuevo. Si el
 * nuevo falla o no contesta, se reintenta (`sync-creditos`, cada 10 minutos).
 * Pero un intento puede haber entrado sin contestar —la caja tarda más que el
 * plazo de la petición—, y abonar otra vez sería cobrarle de menos al crédito.
 *
 * Por eso se guarda la lista de abonos que la caja tenía JUSTO después de
 * borrar el viejo (`ids_tras_borrar`), y el reemplazo es un abono FUERA de esa
 * lista con el mismo monto, la misma forma y, si lo hay, el mismo documento.
 *
 * ⚠️ Los créditos se pagan en cuotas IGUALES (revisión del 2026-12-17). Con
 * sólo el monto, la cuota siguiente que el cliente pagara mientras tanto se
 * tomaba por la reposición, el abono borrado no volvía nunca y el cliente
 * quedaba debiendo una cuota de más. Por eso:
 *   - un abono que el portal ya anotó como OTRO cobro (`conocidos`) no cuenta;
 *   - si quedan dos o más candidatos, no se decide: `dudoso`. Ni se da por
 *     repuesto ni se vuelve a abonar; lo resuelve una persona.
 * Sin imports: lo prueba vitest.
 */
export interface AbonoVisto {
  erp_id: string | null;
  monto: number;
  forma?: string | null;
  documento?: string | null;
}

export interface Buscado {
  monto: number;
  forma: string;
  documento?: string | null;
}

export type Repuesto<T> = { abono: T } | { dudoso: T[] } | null;

const doc = (s: unknown) => String(s ?? "").replace(/\s+/g, "").toUpperCase();

export function abonoRepuesto<T extends AbonoVisto>(
  idsTrasBorrar: readonly string[], ahora: readonly T[], buscado: Buscado,
  conocidos: Iterable<string> = [],
): Repuesto<T> {
  const previos = new Set((idsTrasBorrar ?? []).map(String));
  const ajenos = new Set([...conocidos].map(String));
  const d = doc(buscado.documento);
  const candidatos = ahora.filter((a) => a.erp_id != null
    && !previos.has(String(a.erp_id)) && !ajenos.has(String(a.erp_id))
    && Math.abs(Number(a.monto) - Number(buscado.monto)) < 0.005
    && String(a.forma ?? "").toUpperCase() === String(buscado.forma ?? "").toUpperCase()
    && (!d || doc(a.documento) === d));
  if (candidatos.length === 1) return { abono: candidatos[0] };
  if (candidatos.length > 1) return { dudoso: candidatos };
  return null;
}
