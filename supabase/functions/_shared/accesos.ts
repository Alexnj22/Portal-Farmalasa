// Los accesos por sucursal se leen de dos secretos: el principal y el segundo.
// El principal manda: nada de lo que diga el segundo puede cambiarlo.
//
// Pura: sin red ni Deno, para poder probarla.

export interface Entrada { branchId: number; erpId: number; username: string; password: string }
export interface EntradaInv { erpId: number; username: string; password: string; ubicaciones: { id: number; isVencidos: boolean }[] }
export interface Acceso extends Entrada { inventario?: { username: string; password: string } }

const texto = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const numero = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0;

/** Lee el segundo secreto. `problema` es para el aviso y nunca lleva un valor del secreto. */
export function leerAccesos(crudo: string | undefined): { lista: Acceso[]; problema: string | null } {
  if (!texto(crudo)) return { lista: [], problema: null };
  let filas: unknown;
  try { filas = JSON.parse(crudo); } catch { return { lista: [], problema: "no es un JSON válido" }; }
  if (!Array.isArray(filas)) return { lista: [], problema: "tiene que ser una lista" };
  const lista: Acceso[] = [];
  let malas = 0;
  for (const f of filas as Record<string, unknown>[]) {
    const inv = f?.inventario as Record<string, unknown> | undefined;
    const bien = f && typeof f === "object" && numero(f.branchId) && numero(f.erpId) && texto(f.username) && texto(f.password)
      && (inv === undefined || (inv !== null && texto(inv.username) && texto(inv.password)))
      && !lista.some((x) => x.branchId === f.branchId || x.erpId === f.erpId);
    if (bien) lista.push(f as unknown as Acceso); else malas++;
  }
  return { lista, problema: malas ? `${malas} fila(s) incompletas o repetidas` : null };
}

/** `base` intacta y primero, más las de `accesos` que estén en `ids`. La que repita un número de `base` se descarta. */
export function unirAccesos<T extends { erpId: number; branchId?: number }>(
  base: T[], accesos: Acceso[], ids: number[], armar: (a: Acceso) => T,
): { mapa: T[]; problema: string | null } {
  const chocan = accesos.filter((a) => base.some((b) => b.erpId === a.erpId || (b.branchId !== undefined && b.branchId === a.branchId)));
  const buenas = accesos.filter((a) => !chocan.includes(a));
  const faltan = ids.filter((id) => !buenas.some((a) => a.branchId === id));
  const problema = chocan.length ? "repite una sucursal del principal; se ignoró"
    : faltan.length ? `falta el acceso de ${faltan.length} sucursal(es)` : null;
  return { mapa: [...base, ...buenas.filter((a) => ids.includes(a.branchId)).map(armar)], problema };
}

export const accesoDeCaja = (a: Acceso): Entrada => ({ branchId: a.branchId, erpId: a.erpId, username: a.username, password: a.password });
export const accesoDeInventario = (a: Acceso): EntradaInv => ({
  erpId: a.erpId, username: a.inventario?.username ?? a.username, password: a.inventario?.password ?? a.password, ubicaciones: [],
});
