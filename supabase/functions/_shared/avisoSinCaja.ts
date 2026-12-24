/* ── El aviso de «esto no está confirmado en la caja» (2026-12-21) ────────
 *
 * Lo dicen dos: el freno del corte (`hacer-corte-caja`) y el aviso a
 * supervisión cuando el cierre automático no pudo cerrar
 * (`cierre-automatico-caja`). Escrito una vez para que digan lo mismo, y
 * corto: la pantalla cambia un mensaje de más de 240 caracteres por uno
 * genérico, y ése no dice qué movimiento es ni dónde se resuelve.
 *
 * Recibe las filas del juez `caja_dinero_sin_confirmar`: `clase` dice qué es y
 * `donde`, en qué pantalla se resuelve.
 */
export type PendienteDeCaja = {
  id: number | string; tipo: string; monto: number | string | null; concepto: string | null;
  clave_envio?: string | null; clase?: string; donde?: string;
};

export const TOPE_AVISO = 240;

const dondeDe = (m: PendienteDeCaja) => m.donde
  ?? (String(m.clave_envio ?? "").startsWith("bono-") ? "bonos" : "mi_caja");

const NOMBRES: Record<string, [string, string]> = {
  correccion: ["Un paso a efectivo", "pasos a efectivo"],
  cobro_credito: ["Un cobro de crédito", "cobros de crédito"],
  abono_por_reponer: ["Un abono de crédito", "abonos de crédito"],
  cobro_mostrador: ["Un cobro", "cobros"],
  abonos_mostrador: ["Un cobro", "cobros"],
  copago_mapfre: ["Un copago de Mapfre", "copagos de Mapfre"],
  solventacion: ["Una solventación", "solventaciones"],
};
function nombreDe(m: PendienteDeCaja): [string, string] {
  const otro = NOMBRES[m.clase ?? "movimiento"];
  if (otro) return otro;
  if (dondeDe(m) === "bonos") return ["Un pago de bono", "pagos de bono"];
  return m.tipo === "ENTRADA" ? ["Un ingreso en efectivo", "ingresos en efectivo"] : ["Una salida", "salidas"];
}

const PASOS: Record<string, string> = {
  solicitudes: "termina la corrección en Solicitudes",
  cuentas_por_cobrar: "revisa el crédito en Cuentas por cobrar",
  cobro: "termina el cobro",
  ventas: "termina la solventación en Ventas",
  pago_mapfre: "anótalo en Mi caja, Pago de Mapfre",
  automatico: "espera unos minutos, se confirma solo",
  resolver: "administración lo resuelve en Efectivo",
};

export function avisoSinCaja(lista: PendienteDeCaja[], cuando: "corte" | "dia"): string {
  if (!lista.length) return "";
  const n = lista.length;
  const enMiCaja = lista.filter((m) => dondeDe(m) === "mi_caja");
  const bonos = lista.filter((m) => dondeDe(m) === "bonos");
  const soloMovimientos = enMiCaja.length + bonos.length === n;

  const todosIguales = lista.every((m) => nombreDe(m)[0] === nombreDe(lista[0])[0]);
  const nombre = todosIguales ? nombreDe(lista[0]) : ["Un movimiento", "movimientos"];
  const que = soloMovimientos
    ? (n === 1 ? `${nombre[0]} no llegó a la caja` : `${n} ${nombre[1]} no llegaron a la caja`)
    : (n === 1 ? `${nombre[0]} está sin confirmar en la caja` : `${n} ${nombre[1]} están sin confirmar en la caja`);

  const pasos: string[] = [];
  if (enMiCaja.length) {
    const ingresos = enMiCaja.some((m) => m.tipo === "ENTRADA"), salidas = enMiCaja.some((m) => m.tipo !== "ENTRADA");
    const boton = !salidas ? "«Mandarlo a la caja»" : !ingresos ? "«Mandarla a la caja»" : "«Mandar a la caja» en cada uno";
    pasos.push(`en Mi caja aprieta ${boton}`);
  }
  if (bonos.length) pasos.push(`${bonos.length === 1 ? "el bono se resuelve" : "los bonos se resuelven"} en Bonos de promoción`);
  for (const [donde, paso] of Object.entries(PASOS)) if (lista.some((m) => m.donde === donde)) pasos.push(paso);

  const fin = cuando === "dia" ? "cerrar el día" : "hacer el corte";
  const primero = lista[0];
  const mas = n > 1 ? ` y ${n - 1} más` : "";
  // Primero se acorta el concepto; si aun así no cabe, se dicen menos pasos.
  for (let k = pasos.length; k >= 1; k--) {
    const hacer = pasos.slice(0, k).join(" y ") + (k < pasos.length ? ", y revisa el resto" : "");
    const cola = `${hacer.charAt(0).toUpperCase()}${hacer.slice(1)} antes de ${fin}.`;
    for (const largo of [40, 24, 12]) {
      const partes = [primero.monto == null ? "" : `$${Number(primero.monto).toFixed(2)}`,
                      String(primero.concepto ?? "").trim().slice(0, largo)].filter(Boolean);
      const cual = `${partes.join(" ")}${mas}`.trim();
      const texto = `${que}${cual ? ` (${cual})` : ""}. ${cola}`;
      if (texto.length <= TOPE_AVISO) return texto;
    }
  }
  return `${que}. Revísalo antes de ${fin}.`.slice(0, TOPE_AVISO);
}
