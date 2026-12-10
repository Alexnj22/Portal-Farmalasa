// Los lotes bloqueados (paso 7a de lotes, 2026-12-08): un lote bloqueado no se
// vende ni se traslada, salvo de vuelta a Bodega (un retiro o un vencido tiene
// que poder volver). Lo leen `preventa-caja`, `aplicar-traslado-inventario` y
// `trasladar-pedido-erp`.
//
// Se leen TODOS de una vez: son pocos (sólo los bloqueados) y así no hace falta
// la lista de productos. Si la lectura falla, lanza: sin saber qué está
// bloqueado no se despacha (la falla segura).
import { loteNormal } from "./preventaCaja.ts";

export type Bloqueados = Map<number, Set<string>>;

// deno-lint-ignore no-explicit-any
export async function leerLotesBloqueados(admin: any): Promise<Bloqueados> {
  const { data, error } = await admin.from("lotes").select("product_id, lote").not("bloqueado_at", "is", null);
  if (error) throw new Error(`No se pudieron revisar los lotes bloqueados: ${error.message}`);
  const mapa: Bloqueados = new Map();
  for (const l of data ?? []) {
    const s = mapa.get(Number(l.product_id)) ?? new Set<string>();
    s.add(loteNormal(String(l.lote)));
    mapa.set(Number(l.product_id), s);
  }
  return mapa;
}

/**
 * Los lotes del sistema de origen que se pueden despachar: sin los bloqueados.
 * Devuelve también los números que se quitaron, para decirlo en el error.
 */
export function quitarBloqueados<T extends { numero: string }>(
  lotes: T[], productId: number, bloqueados: Bloqueados | null,
): { lotes: T[]; quitados: string[] } {
  const b = bloqueados?.get(Number(productId));
  if (!b || b.size === 0) return { lotes, quitados: [] };
  const quitados: string[] = [];
  const quedan = lotes.filter((l) => {
    const fuera = b.has(loteNormal(l.numero)) && loteNormal(l.numero) !== "INICIAL";
    if (fuera) quitados.push(l.numero.trim());
    return !fuera;
  });
  return { lotes: quedan, quitados: [...new Set(quitados)] };
}

/** «el lote X está bloqueado» / «los lotes X, Y están bloqueados». */
export function textoBloqueados(quitados: string[]): string {
  if (!quitados.length) return "";
  return quitados.length === 1
    ? ` El lote ${quitados[0]} está bloqueado.`
    : ` Los lotes ${quitados.join(", ")} están bloqueados.`;
}
