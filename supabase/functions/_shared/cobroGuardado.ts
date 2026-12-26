// Lo que decide el cobro del mostrador sin tocar la base ni la caja (2026-12-24):
// si el reintento trae otra forma de pago, qué copago de Mapfre se acepta y qué
// se le manda a `operar-caja` para anotarlo. Sin dependencias: lo prueban los
// tests con Node.
import type { Abono } from "./abonoDeVenta.ts";

type Datos = Record<string, unknown>;
type Fila = Record<string, any>;

/** Los códigos con que «cobrar» dice en qué quedó la venta. Sólo NO_SE_COBRO asegura que no. */
export type CodigoDeCobro = "NO_SE_COBRO" | "EN_CURSO" | "NO_SE_SABE" | "GUARDADA" | "GUARDADA_CON_OTRA_FORMA";

// Lo que identifica cada forma. El efectivo recibido no: se puede corregir.
const CLAVES: Record<string, string[]> = {
  tarjeta: ["terminal", "boleta"], transferencia: ["banco", "referencia"], cheque: ["banco", "numero"],
};
const texto = (v: unknown) => String(v ?? "").trim().toUpperCase();
const huella = (pago: string, d: Datos | undefined, monto?: unknown) =>
  [pago, ...(CLAVES[pago] ?? []).map((k) => texto(d?.[k])), monto === undefined ? "" : Math.round(Number(monto) * 100)].join("|");

const huellaDe = (pago: string, detalle: Datos | undefined, mixto: Abono[] | null) => mixto
  ? mixto.map((x) => huella(x.pago, x.detalle as Datos, x.pago === "credito" ? 0 : x.monto)).sort().join("&")
  : huella(pago, detalle);

/** ¿El reintento trae otra forma de pago, u otros datos de la misma, que la guardada? */
export function esOtraForma(fila: Fila, pedido: { pago: string; detalle: Datos; mixto: Abono[] | null }) {
  const guardado = Array.isArray(fila.detalle?.mixto) ? fila.detalle.mixto as Abono[] : null;
  if (Boolean(guardado) !== Boolean(pedido.mixto)) return true;
  return huellaDe(String(fila.pago ?? "contado"), fila.detalle, guardado) !== huellaDe(pedido.pago, pedido.detalle, pedido.mixto);
}

/**
 * ¿El reintento trae el copago del asegurado de otra forma que el guardado? Al
 * terminar vale el guardado, así que se avisa. Una pantalla vieja no lo manda:
 * no se juzga.
 */
export function esOtroCopago(fila: Fila, pedido: unknown) {
  if (!pedido || typeof pedido !== "object") return false;
  const p = pedido as Datos, g = (fila.copago ?? {}) as Datos;
  const de = (forma: unknown, monto: unknown, boleta: unknown) =>
    [texto(forma), Math.round(Number(monto ?? 0) * 100), texto(forma) === "EFECTIVO" ? "" : texto(boleta)].join("|");
  return de(g.forma_pago, g.monto, g.boleta) !== de(p.formaPago, p.monto, p.boleta);
}

/** Con qué quedó guardada, para decirlo en pantalla. Sin foto ni lectura del voucher. */
export function guardadaCon(fila: Fila) {
  const c = fila.copago as Datos | null | undefined;
  const copago = c && Number(c.monto) > 0
    ? { copago: { monto: Number(c.monto), forma_pago: c.forma_pago ?? null, ...(texto(c.boleta) ? { boleta: String(c.boleta) } : {}) } } : {};
  return { ...formaGuardada(fila), ...copago };
}

function formaGuardada(fila: Fila) {
  const datos = (d: Datos | undefined) => Object.fromEntries(["terminal", "boleta", "banco", "referencia", "numero"]
    .filter((k) => texto(d?.[k])).map((k) => [k, String(d![k])]));
  const total = Number(fila.total ?? 0);
  if (Array.isArray(fila.detalle?.mixto)) {
    return { pago: "mixto", total, mixto: (fila.detalle.mixto as Abono[]).map((x) => ({ pago: x.pago, monto: Number(x.monto ?? 0), ...datos(x.detalle as Datos) })) };
  }
  return { pago: String(fila.pago ?? "contado"), total, ...datos(fila.detalle) };
}

// ── El copago de Mapfre ─────────────────────────────────────────────────────
const FORMAS = ["EFECTIVO", "TARJETA", "TRANSFERENCIA"];

/**
 * El copago que se guarda con el cobro. Lo que dice la VENTA manda: el monto y el
 * asegurado de la pantalla sólo se comparan. `base` es la carpeta de comprobantes
 * de esta sucursal. Sin copago en la venta, null. Una pantalla vieja no lo manda:
 * queda en «falta», que es anotarlo a mano.
 */
export function copagoDelCobro(venta: Fila | null | undefined, pedido: unknown, base: string):
  { copago: Datos | null; estado: "pendiente" | "falta" | null; error?: undefined } | { error: string } {
  const monto = Math.round(Number(venta?.copago?.monto ?? 0) * 100) / 100;
  const asegurado = Number(venta?.asegurado?.id) || null;
  if (!(monto > 0)) {
    return pedido ? { error: "Esta venta no lleva copago. No se cobró. Ábrela otra vez y revísala." } : { copago: null, estado: null };
  }
  if (!pedido || typeof pedido !== "object") return { copago: { asegurado_id: asegurado, monto }, estado: "falta" };
  const p = pedido as Datos;
  if (Math.round(Number(p.monto) * 100) !== Math.round(monto * 100)) return { error: `El copago de esta venta es $${monto.toFixed(2)}. No se cobró. Revísalo.` };
  if (!asegurado || (p.asegurado_id != null && Number(p.asegurado_id) !== asegurado)) return { error: "El asegurado no es el de la venta. No se cobró. Ábrela otra vez y revísala." };
  const forma = String(p.formaPago ?? "").toUpperCase();
  if (!FORMAS.includes(forma)) return { error: "Elige cómo pagó el asegurado." };
  const out: Datos = { asegurado_id: asegurado, monto, forma_pago: forma };
  if (forma === "EFECTIVO") return { copago: out, estado: "pendiente" };
  // Misma regla que `estadoDeFormaDePago` y que `operar-caja`.
  const f = p.foto_url;
  if (f != null && f !== "" && !(typeof f === "string" && f.length < 300 && f.startsWith(base) && !f.includes(".."))) return { error: "La foto del comprobante no es válida." };
  const foto = f ? String(f) : null;
  const total = p.comprobanteTotal == null || p.comprobanteTotal === "" ? null : Number(p.comprobanteTotal);
  if (total != null && !(total >= monto - 0.004)) return { error: "El copago no puede pasar del total del comprobante." };
  const boleta = String(p.boleta ?? "").trim().slice(0, 40) || null;
  const motivo = String(p.motivoSinComprobante ?? "").trim().slice(0, 300);
  if ((!foto || !boleta || total == null) && motivo.length < 5) return { error: "Al comprobante del copago le faltan datos." };
  return { estado: "pendiente", copago: { ...out, foto_url: foto, comprobante_total: total, boleta,
    lectura: foto && p.lectura && typeof p.lectura === "object" ? p.lectura : null, motivo_sin_comprobante: motivo } };
}

/** Lo que se le contesta a la pantalla sobre el copago. */
export function copagoEnRespuesta(fila: Fila) {
  if (!fila.copago || !fila.copago_estado || fila.copago_estado === "sin_cobro") return null;
  return { estado: fila.copago_estado === "anotando" ? "pendiente" : fila.copago_estado,
    monto: Number(fila.copago.monto ?? 0), forma_pago: fila.copago.forma_pago ?? null, aviso: fila.copago_aviso ?? null };
}

/** El ingreso que `operar-caja` escribe: TODO de la fila apartada, nada de quien llama. */
export function ingresoDelCopago(t: Fila): Datos {
  const c = (t.copago ?? {}) as Datos;
  return {
    accion: "ingreso", automatico: true, tipo: "MAPFRE", sala: Number(t.branch_id), dia_caja: String(t.dia),
    concepto: "Pago de asegurado Mapfre", monto: Number(c.monto), clave_envio: String(t.clave),
    mapfre: { invoice_id: Number(t.invoice_id), customer_id: Number(c.asegurado_id) },
    forma_pago: String(c.forma_pago ?? "EFECTIVO"), foto_url: c.foto_url ?? null, comprobante_total: c.comprobante_total ?? null,
    boleta: c.boleta ?? null, lectura: c.lectura ?? null, motivo_sin_comprobante: c.motivo_sin_comprobante ?? "",
  };
}
