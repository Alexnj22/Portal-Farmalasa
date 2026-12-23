// Los asuetos de un año, para el plan de vacaciones. Misma regla que
// `asuetos_de_sucursales(fecha)` en la base: el nacional vale para todos, la
// fiesta patronal sólo en las sucursales de `branch_ids`.

export interface FilaDeAsueto {
  holiday_date: string;
  name: string;
  type: string;
  is_recurring: boolean | null;
  branch_ids: number[] | null;
}

export interface AsuetoDelAnio {
  fecha: string;
  nombre: string;
  /** `null` = nacional, vale para todos. */
  sucursales: number[] | null;
}

const esBisiesto = (anio: number) => (anio % 4 === 0 && anio % 100 !== 0) || anio % 400 === 0;

/**
 * Los de cada año se guardan una sola vez, con la fecha del primero: se llevan
 * al año pedido. Un 29 de febrero no existe en un año que no es bisiesto. Si el
 * mismo día sale dos veces, gana la fila escrita para ese año, y un nacional
 * deja de más a la fiesta patronal.
 */
export function asuetosDelAnio(filas: FilaDeAsueto[], anio: number): AsuetoDelAnio[] {
  const delAnio = filas.flatMap((f) => {
    const guardada = String(f.holiday_date).slice(0, 10);
    const propia = guardada.startsWith(`${anio}-`);
    if (!propia && !f.is_recurring) return [];
    const diaDelAnio = guardada.slice(5);
    if (diaDelAnio === "02-29" && !esBisiesto(anio)) return [];
    return [{ f, propia, fecha: `${anio}-${diaDelAnio}` }];
  }).sort((a, b) => Number(b.propia) - Number(a.propia));

  const nacionales = new Map<string, AsuetoDelAnio>();
  for (const { f, fecha } of delAnio) {
    if (f.type === "NATIONAL" && !nacionales.has(fecha)) nacionales.set(fecha, { fecha, nombre: f.name, sucursales: null });
  }
  const locales: AsuetoDelAnio[] = [];
  for (const { f, fecha } of delAnio) {
    if (f.type === "NATIONAL" || nacionales.has(fecha)) continue;
    const yaPuestas = locales.filter((l) => l.fecha === fecha).flatMap((l) => l.sucursales ?? []);
    const sucursales = (f.branch_ids ?? []).map(Number).filter((id) => !yaPuestas.includes(id));
    if (sucursales.length) locales.push({ fecha, nombre: f.name, sucursales });
  }
  return [...nacionales.values(), ...locales].sort((a, b) => a.fecha.localeCompare(b.fecha));
}

/** Lee los asuetos del año. Lanza si no se pudieron leer o si no hay ninguno. */
export async function leerAsuetosDelAnio(
  // deno-lint-ignore no-explicit-any
  supabase: { from: (tabla: string) => any },
  anio: number,
): Promise<AsuetoDelAnio[]> {
  const { data, error } = await supabase
    .from("holidays")
    .select("holiday_date, name, type, is_recurring, branch_ids")
    .or(`is_recurring.is.true,and(holiday_date.gte.${anio}-01-01,holiday_date.lte.${anio}-12-31)`)
    .limit(500);
  if (error) throw new Error(`No se pudieron leer los feriados de ${anio}: ${error.message}`);
  const asuetos = asuetosDelAnio(data ?? [], anio);
  if (!asuetos.length) throw new Error(`No hay feriados registrados para ${anio}. Revisa Horarios → Feriados.`);
  return asuetos;
}

/** El texto para el plan: la fiesta patronal dice de qué sucursales es. */
export function textoDeAsuetos(asuetos: AsuetoDelAnio[], sucursales: Record<string, string>) {
  const nacionales = asuetos.filter((a) => !a.sucursales).map((a) => `${a.fecha} - ${a.nombre}`);
  const locales = asuetos.filter((a) => a.sucursales).map((a) =>
    `${a.fecha} - ${a.nombre}. Sólo para: ${a.sucursales!.map((id) => sucursales[String(id)] || `sucursal ${id}`).join(", ")}`);
  return { nacionales: nacionales.join("\n"), locales: locales.join("\n") };
}
