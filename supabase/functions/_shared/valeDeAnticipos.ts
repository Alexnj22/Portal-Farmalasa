// El vale que aplica uno o varios anticipos en efectivo a su factura
// (2026-12-26). Una factura, un solo vale: el cliente que retira dos encargos
// en la misma compra ya no deja dos movimientos en la caja.
//
// Quién puede ir junto lo decide la base (`apartados_reclamar_vale`, en una
// sola operación); esto lee lo que mandó la pantalla y arma el texto.

export type RefDeRetiro = { reserva_id?: number; encargo_id?: number; saldo_uso_id?: number };
type Otro = { reserva_id: number } | { encargo_id: number };
// deno-lint-ignore no-explicit-any
type Leido = Record<string, any>;

/** Tope: el detalle del vale guarda 500 letras. */
const MAXIMO = 12;

const clave = (r: RefDeRetiro) => r.reserva_id ? `r${r.reserva_id}` : r.encargo_id ? `e${r.encargo_id}` : `s${r.saldo_uso_id}`;

/** Lo que va además de lo principal: sin repetidos y sin lo principal. */
export function leerOtrosDelVale(principal: RefDeRetiro, crudo: unknown): { otros: Otro[] } | { error: string } {
  if (crudo == null) return { otros: [] };
  if (!Array.isArray(crudo)) return { error: "Falta qué se retira." };
  const otros: Otro[] = [];
  const vistos = new Set([clave(principal)]);
  for (const x of crudo) {
    const r = Number((x as RefDeRetiro)?.reserva_id), e = Number((x as RefDeRetiro)?.encargo_id);
    const ref = Number.isInteger(r) && r > 0 ? { reserva_id: r } : Number.isInteger(e) && e > 0 ? { encargo_id: e } : null;
    if (!ref) return { error: "Falta qué se retira." };
    if (vistos.has(clave(ref))) continue;
    vistos.add(clave(ref));
    otros.push(ref);
  }
  if (otros.length && principal.saldo_uso_id) return { error: "Un saldo a favor va en su propio vale." };
  if (otros.length >= MAXIMO) return { error: `En un vale van hasta ${MAXIMO}.` };
  return { otros };
}

/** Por qué algo no puede ir en el vale de `principal`, o `null` si va. */
export function noVaEnElVale(o: Leido, principal: Leido): string | null {
  if (String(o.customer_id) !== String(principal.customer_id)) return `${o.codigo} es de otro cliente.`;
  if (o.aplicado) return `El anticipo de ${o.codigo} ya se aplicó.`;
  if (!o.listo) return `${o.codigo} todavía no está listo para retirar.`;
  if (o.prueba || Number(o.otras_formas) > 0.004 || Number(o.en_linea) > 0.004 || !(Number(o.efectivo) > 0.004)) {
    return `${o.codigo} no se pagó todo en efectivo: va aparte.`;
  }
  return null;
}

/** `corto` viaja a la caja (50 letras); `texto` es el detalle entero. Con uno
 *  solo, los dos son lo de siempre. */
export function textoDelVale(todos: Leido[]): { corto: string; texto: string } {
  const cliente = todos[0]?.cliente ?? "";
  if (todos.length === 1) {
    const texto = `Aplica anticipo ${todos[0].codigo} a su factura · ${cliente}`;
    return { corto: texto, texto };
  }
  const largo = Math.max(12, Math.floor((420 - String(cliente).length) / todos.length) - 14);
  return {
    corto: `Aplica anticipos ${todos.map((x) => x.codigo).join(" ")} · ${cliente}`,
    texto: `Aplica anticipos ${todos.map((x) => `${x.codigo} ${String(x.producto ?? "").slice(0, largo).trim()}`).join(" · ")} · ${cliente}`,
  };
}

/** ¿Es el vale de más de un anticipo? Lo anota la base al reclamarlos. */
export function valeDeVarios(mov: Leido): boolean {
  const p = mov?.apartado_previo;
  return p?.modo === "vale" && Array.isArray(p.partes) && p.partes.length > 1;
}

/** El vale que pide la base sola: la reserva principal y las demás de su
 *  factura, sin repetir. `null` si algo no es un número. */
export function reservasDelVale(principal: number, crudo: unknown): number[] | null {
  const ids = [...new Set([principal, ...(Array.isArray(crudo) ? crudo.map(Number) : [])])];
  return ids.every((i) => Number.isInteger(i) && i > 0) ? ids : null;
}

/** TODAS tienen que ser de esa preventa, ya facturada en esa sucursal. */
export function sonDeEsaPreventa(pv: Leido, reservas: Leido[], ids: number[], sala: number): boolean {
  const suyas = (pv.reservas_ids ?? []).map(Number);
  return pv.estado === "facturada" && Number(pv.branch_id) === sala && reservas.length === ids.length
    && reservas.every((r) => ids.includes(Number(r.id)) && suyas.includes(Number(r.id))
      && Number(r.preventa_id) === Number(pv.id) && Number(r.branch_id) === sala);
}
