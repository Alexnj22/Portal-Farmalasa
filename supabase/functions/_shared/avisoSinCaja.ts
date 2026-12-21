/* ── El aviso de «esto no llegó a la caja» (Revisión, 2026-12-21) ─────────
 *
 * Lo dicen dos: el freno del corte (`hacer-corte-caja`) y el aviso a
 * supervisión cuando el cierre automático no pudo cerrar
 * (`cierre-automatico-caja`). Escrito una vez para que digan lo mismo, y
 * corto: la pantalla cambia un mensaje de más de 240 caracteres por uno
 * genérico, y ése no dice qué movimiento es ni dónde se resuelve.
 *
 * Cada tipo dice dónde se resuelve: un ingreso o una salida, en Mi caja con
 * el botón que se ve ahí; un pago de bono, en Bonos de promoción.
 */
export type PendienteDeCaja = { id: number; tipo: string; monto: number | string; concepto: string | null; clave_envio?: string | null };

export const TOPE_AVISO = 240;

const esBono = (m: PendienteDeCaja) => String(m.clave_envio ?? "").startsWith("bono-");

export function avisoSinCaja(lista: PendienteDeCaja[], cuando: "corte" | "dia"): string {
  if (!lista.length) return "";
  const bonos = lista.filter(esBono);
  const resto = lista.filter((m) => !esBono(m));
  const ingresos = resto.filter((m) => m.tipo === "ENTRADA");
  const salidas = resto.filter((m) => m.tipo !== "ENTRADA");
  const n = lista.length;

  const uno = (m: PendienteDeCaja) => esBono(m) ? ["Un pago de bono", "pagos de bono"]
    : m.tipo === "ENTRADA" ? ["Un ingreso en efectivo", "ingresos en efectivo"] : ["Una salida", "salidas"];
  const todosIguales = lista.every((m) => uno(m)[0] === uno(lista[0])[0]);
  const nombre = todosIguales ? uno(lista[0]) : ["Un movimiento", "movimientos"];
  const que = n === 1 ? `${nombre[0]} no llegó a la caja` : `${n} ${nombre[1]} no llegaron a la caja`;

  const pasos: string[] = [];
  if (ingresos.length || salidas.length) {
    const boton = !salidas.length ? "«Mandarlo a la caja»" : !ingresos.length ? "«Mandarla a la caja»" : "«Mandar a la caja» en cada uno";
    pasos.push(`en Mi caja aprieta ${boton}`);
  }
  if (bonos.length) pasos.push(`${bonos.length === 1 ? "el bono se resuelve" : "los bonos se resuelven"} en Bonos de promoción`);
  const fin = cuando === "dia" ? "cerrar el día" : "hacer el corte";
  const hacer = pasos.join(" y ");
  const cola = `${hacer.charAt(0).toUpperCase()}${hacer.slice(1)} antes de ${fin}.`;

  const primero = lista[0];
  const mas = n > 1 ? ` y ${n - 1} más` : "";
  for (const largo of [40, 24, 12]) {
    const concepto = String(primero.concepto ?? "").trim().slice(0, largo);
    const cual = `$${Number(primero.monto).toFixed(2)}${concepto ? ` ${concepto}` : ""}${mas}`;
    const texto = `${que} (${cual}). ${cola}`;
    if (texto.length <= TOPE_AVISO) return texto;
  }
  return `${que}. ${cola}`.slice(0, TOPE_AVISO);
}
