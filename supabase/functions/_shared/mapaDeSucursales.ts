// Las sucursales con las que trabaja una función, con su acceso.
//
// Las del secreto principal salen siempre: si el segundo falta, está mal
// escrito o la base no contesta, sigue con ellas y lo anota.
import { type ErpBranchEntry, type ErpInvEntry, getErpBranchMap, getErpInvMap } from "./security.ts";
import { accesoDeCaja, accesoDeInventario, leerAccesos, unirAccesos, type Acceso } from "./accesos.ts";
import { reportarFalla } from "./errores.ts";

// deno-lint-ignore no-explicit-any
type Db = { rpc: (fn: string) => PromiseLike<{ data: any; error: { message: string } | null }> };

const SECRETO = "ERP_BRANCH_MAP_2";
const CADA_MS = 60 * 60_000;
let anotadoEl = 0;

async function anotar(problema: string) {
  console.error(`[${SECRETO}] ${problema}`);
  if (Date.now() - anotadoEl < CADA_MS) return;
  anotadoEl = Date.now();
  await reportarFalla({ funcion: "accesos", mensaje: `${SECRETO}: ${problema}` });
}

async function leer(db: Db, uso: "ventas" | "existencia"): Promise<{ lista: Acceso[]; ids: number[] }> {
  const { lista, problema } = leerAccesos(Deno.env.get(SECRETO));
  if (problema) await anotar(problema);
  try {
    const { data, error } = await db.rpc("sucursales_del_servidor");
    if (error) throw new Error(error.message);
    return { lista, ids: ((data?.[uso] ?? []) as unknown[]).map(Number) };
  } catch (e) {
    if (lista.length) await anotar(`no se pudo leer la lista de sucursales: ${(e as Error).message}`);
    return { lista, ids: [] };
  }
}

/** `solo`: si ya está en el secreto principal, no se pregunta nada más. */
export async function sucursalesConCaja(db: Db, solo?: number | null): Promise<ErpBranchEntry[]> {
  const base = getErpBranchMap();
  if (solo && base.some((e) => e.branchId === Number(solo))) return base;
  const { lista, ids } = await leer(db, "ventas");
  const { mapa, problema } = unirAccesos<ErpBranchEntry>(base, lista, ids, accesoDeCaja);
  if (problema) await anotar(problema);
  return mapa;
}

/** Lo mismo para leer existencia; aquí `solo` es el número en la caja. */
export async function sucursalesConInventario(db: Db, solo?: number | null): Promise<ErpInvEntry[]> {
  const base = getErpInvMap();
  if (solo && base.some((e) => Number(e.erpId) === Number(solo))) return base;
  const { lista, ids } = await leer(db, "existencia");
  const { mapa, problema } = unirAccesos<ErpInvEntry>(base, lista, ids, accesoDeInventario);
  if (problema) await anotar(problema);
  return mapa;
}

/** El acceso de UNA, tal como está escrito en los secretos. */
export function credencialDe(branchId: number): ErpBranchEntry | null {
  const { lista } = leerAccesos(Deno.env.get(SECRETO));
  return unirAccesos<ErpBranchEntry>(getErpBranchMap(), lista, lista.map((a) => a.branchId), accesoDeCaja).mapa.find((e) => e.branchId === branchId) ?? null;
}
