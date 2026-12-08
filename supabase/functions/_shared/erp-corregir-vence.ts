// Corregir el vencimiento de un perecedero SIN control de lote (2026-11-27).
//
// ── Por qué existe ────────────────────────────────────────────────────────
// «Corregir lote o vencimiento» sólo aceptaba productos con control de lote, y
// el usuario lo reclamó con NUT CLUB SUPER MIX: perecedero, sin lote, 96 u. en
// Bodega con vencimiento 05/2026, y la pantalla decía «no lleva control de
// lote». Un producto así no tiene número que corregir, pero sí fechas.
//
// ── Cómo guarda la fecha el sistema de la caja ────────────────────────────
// Sin lotes en la pantalla (`lotes_select` vacío, `data-regulado='0'`), pero
// el reporte de inventario lo separa por fecha: cada carga con otra fecha abre
// un renglón GENERICO aparte (204 de 522 existencias perecederas sin lote
// tenían más de una fecha el 2026-11-27).
//
// ── Lo que se midió (2026-11-27, Bodega, SUPER MIX, con permiso) ──────────
// Carga de 1 u. con 2027-11 → quedó 96 @ 2026-05 + 1 @ 2027-11. Descargo de
// 1 u. (sin lote, el sistema elige) → salió de 2026-05: 95 + 1. O sea, el
// descargo NO deja elegir la fecha: descuenta primero la más próxima. Se
// revirtió (descargo de 96 + carga de 96 @ 2026-05).
//
// ── Por eso, el orden es el inverso al de los lotes ───────────────────────
//   1. DESCARGO de N unidades (el sistema las toma de la fecha más próxima).
//   2. Se relee: si no salieron todas de la fecha que se corrige, se devuelven
//      a la fecha de donde salieron y se avisa. Nada queda cambiado.
//   3. CARGA de N unidades con la fecha correcta.
// Cargar primero fallaría si la fecha correcta es MÁS PRÓXIMA que la mala: el
// descargo saldría justo de lo recién cargado. Si el paso 3 se corta, faltan
// unidades y se dice cuántas y con qué fecha cargarlas.
//
// ── Cualquier fecha, no sólo la más próxima (2026-12-08) ──────────────────
// Hasta ese día sólo se podía corregir la fecha más próxima. Bodega no pudo
// ponerle fecha a 33 KISS CHOCOLATE sin vencimiento porque tenía 200 u. con
// 05/2027: el descargo salió de las de 05/2027 (seis intentos, todos
// devueltos). Medido así: lo SIN fecha va DESPUÉS de todas las fechas. El
// usuario: «se debe poder seleccionar cuál se quiere corregir».
// Entonces el descargo se agranda con lo que el sistema toma ANTES de la fecha
// elegida (`delante`), y en el paso 3 eso vuelve a entrar con SU fecha. La
// relectura del paso 2 exige que haya bajado exactamente eso; si no, se
// devuelve todo. Lo que vuelve entra por la presentación de uno: una bolsa
// x50 que estaba delante queda como 50 unidades (el total no cambia).
import { BASE, pedir, leerRespuesta } from "./erp-dte.ts";
import { descartarUnaLinea, conceptoDe } from "./erp-descarte.ts";
import { resolverPresentacion, traerFila } from "./erp-traslado.ts";

const INGRESO = `${BASE}/ingreso_inventario.php`;
const REPORTE = `${BASE}/reporte_inventario_json.php`;

const dia = (s: string | null | undefined) => {
  const d = String(s ?? "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !d.startsWith("0000") ? d : "";
};
const mesAnio = (d: string) => (d ? `${d.slice(5, 7)}/${d.slice(0, 4)}` : "sin vencimiento");

function hoySV(): string {
  return new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Existencia por fecha: { 'AAAA-MM-DD' | '' (sin fecha): unidades }. */
export type PorFecha = Record<string, number>;

export type ResultadoVence =
  | { ok: true; lote: string; vence: string; unidades: number; concepto: string; avisos: string[] }
  | { ok: false; codigo: string; error: string; descuadre?: string };

/** El vencimiento escrito: AAAA-MM-DD válido y futuro. */
export function validarVenceEscrito(vence: unknown): { ok: true; vence: string } | { ok: false; error: string } {
  const v = dia(String(vence ?? ""));
  if (!v || Number.isNaN(Date.parse(`${v}T12:00:00Z`))) return { ok: false, error: "Falta el vencimiento, o no es una fecha." };
  if (v <= hoySV()) return { ok: false, error: `El vencimiento ${mesAnio(v)} ya pasó.` };
  return { ok: true, vence: v };
}

/**
 * Lo que se pide, revisado antes de tocar nada. Puro, para anclarlo en
 * pruebas. Devuelve `delante`: lo que el sistema descuenta antes de llegar a
 * la fecha elegida (las fechas más próximas y, para lo sin fecha, todas), que
 * se saca y se vuelve a cargar con su misma fecha.
 */
export function revisarVenceSinLote(opc: {
  filas: PorFecha; venceViejo: string | null; unidades: number; venceNuevo: string;
}): { ok: true; delante: PorFecha } | { ok: false; codigo: string; error: string } {
  const viejo = dia(opc.venceViejo);
  const n = opc.unidades;
  if (!Number.isInteger(n) || n <= 0) return { ok: false, codigo: "SIN_UNIDADES", error: "Indica cuántas unidades se corrigen." };
  if (viejo === opc.venceNuevo) return { ok: false, codigo: "SIN_CAMBIO", error: "Es el mismo vencimiento: no hay nada que corregir." };
  const hay = Number(opc.filas[viejo] ?? 0);
  if (hay <= 0) return { ok: false, codigo: "FECHA_NO_EXISTE", error: `Ya no hay existencia con vencimiento ${mesAnio(viejo)}.` };
  if (n > hay) return { ok: false, codigo: "NO_ALCANZA", error: `Con vencimiento ${mesAnio(viejo)} hay ${hay} unidades y se piden ${n}.` };
  const delante: PorFecha = {};
  for (const f of Object.keys(opc.filas)) {
    const u = Number(opc.filas[f]) || 0;
    if (f && u > 0 && (!viejo || f < viejo)) delante[f] = u;
  }
  return { ok: true, delante };
}

/** Cuánto bajó cada fecha entre dos lecturas (sólo las que bajaron). */
export function bajasEntre(antes: PorFecha, despues: PorFecha): PorFecha {
  const out: PorFecha = {};
  for (const f of Object.keys(antes)) {
    const b = Number(antes[f] ?? 0) - Number(despues[f] ?? 0);
    if (b > 0) out[f] = b;
  }
  return out;
}

/**
 * Las fechas de un producto en el reporte, en UNIDADES BASE: cada fila del
 * reporte viene en su presentación («CAJA 1x100»: `cantidad` 3 son 300), así que
 * se multiplica por el factor del `detalle`. Hasta el 2026-12-01 se sumaba la
 * cantidad cruda, y el conteo total de Bodega reacomodó fechas mezclando cajas
 * con unidades en 12 productos (jeringas, curas, condones): el total quedó bien
 * de casualidad —se sacaba y se cargaba el mismo número— pero las fechas no.
 */
export function porFechaDelReporte(payload: unknown, erpProductId: number): PorFecha {
  const factorDe = (detalle: unknown): number => {
    const n = Number(String(detalle ?? "").match(/^\s*1\s*[xX]\s*(\d+)\s*$/)?.[1] ?? 1);
    return Number.isFinite(n) && n > 0 ? n : 1;
  };
  const filas = (payload as { inventario?: unknown })?.inventario;
  const p = (Array.isArray(filas) ? filas as Record<string, unknown>[] : [])
    .find((x) => Number(x?.id_producto) === erpProductId);
  const out: PorFecha = {};
  for (const d of (Array.isArray(p?.detalles) ? p.detalles as Record<string, unknown>[] : [])) {
    const f = dia(String(d?.fecha_vencimiento ?? ""));
    out[f] = (out[f] ?? 0) + (Number(d?.cantidad) || 0) * factorDe(d?.detalle);
  }
  return out;
}

/** Las fechas del producto en la ubicación, desde el reporte de inventario, en unidades base. */
export async function leerPorFecha(cookie: string, erpSucursal: number, erpUbicacion: number, erpProductId: number): Promise<PorFecha> {
  const crudo = await pedir(cookie, `${REPORTE}?id_ubicacion=${erpUbicacion}&id_sucursal=${erpSucursal}`, undefined, { timeoutMs: 60_000 });
  let j: unknown;
  try { j = JSON.parse(crudo); } catch { throw new Error("No se pudo leer el inventario de la sucursal."); }
  return porFechaDelReporte(j, erpProductId);
}

/**
 * Una carga sin lote con su fecha, en unidades (la presentación de uno). La
 * usa el conteo que reemplaza las fechas (`erp-ajuste-conteo.ts`). Una sola
 * vez: una carga reenviada tras un corte carga dos veces.
 */
export async function cargarConFecha(opc: {
  cookie: string; erpProductId: number; erpUbicacion: number;
  pres: { id: string | number; costo: string | number; precio: string | number };
  unidades: number; fecha: string; concepto: string;
}): Promise<{ ok: boolean; msg?: string }> {
  const o = opc;
  return leerRespuesta(await pedir(o.cookie, INGRESO, new URLSearchParams({
    process: "insert",
    datos: [o.erpProductId, o.pres.costo, o.pres.precio, o.unidades, "1", o.fecha || "NULL", o.pres.id, ""].join("|") + "#",
    cuantos: "1",
    total: (Number(o.pres.costo || 0) * o.unidades).toFixed(4),
    fecha: hoySV(),
    concepto: o.concepto,
    destino: String(o.erpUbicacion),
  }), { extra: { Referer: INGRESO }, reintentos: 1 }));
}

export async function corregirVenceSinLote(opc: {
  cookie: string;
  erpSucursal: number;
  erpUbicacion: number;
  erpProductId: number;
  descripcion: string;
  venceViejo: string | null;
  unidades: number;
  venceNuevo: string;
  referencia: string;
}): Promise<ResultadoVence> {
  const o = opc;
  const nombre = o.descripcion || `el producto ${o.erpProductId}`;
  const v = validarVenceEscrito(o.venceNuevo);
  if (!v.ok) return { ok: false, codigo: "VENCE_INVALIDO", error: v.error };
  const venceNuevo = v.vence, viejo = dia(o.venceViejo);

  const fila = await traerFila(o.cookie, o.erpProductId, o.erpUbicacion);
  if (!fila.encontrado) return { ok: false, codigo: "SIN_EXISTENCIA", error: `${nombre} no tiene existencia en esta sucursal.` };
  if (fila.regulado) return { ok: false, codigo: "LLEVA_LOTE", error: `${nombre} lleva control de lote: escribe el lote de la caja.` };
  const pres = await resolverPresentacion(o.cookie, fila, "UNIDAD", 1, { porFactor: true });
  if (!pres) return { ok: false, codigo: "SIN_PRESENTACION_DE_UNO", error: `${nombre} no tiene presentación de una unidad.` };

  const antes = await leerPorFecha(o.cookie, o.erpSucursal, o.erpUbicacion, o.erpProductId);
  const rev = revisarVenceSinLote({ filas: antes, venceViejo: viejo, unidades: o.unidades, venceNuevo });
  if (!rev.ok) return { ...rev, error: `${nombre}: ${rev.error}` };
  const delante = rev.delante;
  const deDelante = Object.values(delante).reduce((a, b) => a + b, 0);
  const total = deDelante + o.unidades;

  const concepto = conceptoDe([`CORRIGE VENCE ${viejo || "SIN FECHA"} A ${venceNuevo}`, o.referencia]);
  const cargar = async (n: number, fecha: string, conc: string) => leerRespuesta(await pedir(o.cookie, INGRESO, new URLSearchParams({
    process: "insert",
    datos: [o.erpProductId, pres.costo, pres.precio, n, "1", fecha || "NULL", pres.id, ""].join("|") + "#",
    cuantos: "1",
    total: (Number(pres.costo || 0) * n).toFixed(4),
    fecha: hoySV(),
    concepto: conc,
    destino: String(o.erpUbicacion),
    // Una sola vez: una carga reenviada tras un corte carga dos veces.
  }), { extra: { Referer: INGRESO }, reintentos: 1 }));

  // ── 1. El descargo: lo de delante y, detrás, lo que se corrige ──────────
  const desc = await descartarUnaLinea({
    erpSucursal: o.erpSucursal, erpUbicacion: o.erpUbicacion,
    linea: { erp_product_id: o.erpProductId, presentacion_tipo: "", factor: 1, cantidad: total, descripcion: nombre },
    concepto, iden: "DESCARTE",
  });
  if (!desc.ok) {
    if (desc.codigo === "INCIERTO")
      return {
        ok: false, codigo: "DESCARGO_INCIERTO", error: `${nombre}: ${desc.error}`,
        descuadre: `No se sabe si salieron ${total} unidades de ${nombre}. Revisar el kardex antes de reintentar.`,
      };
    return { ok: false, codigo: "DESCARGO_RECHAZADO", error: `${nombre}: ${desc.error} (no se cambió nada).` };
  }

  // ── 2. ¿Salió exactamente lo esperado? ──────────────────────────────────
  const medio = await leerPorFecha(o.cookie, o.erpSucursal, o.erpUbicacion, o.erpProductId);
  const bajas = bajasEntre(antes, medio);
  const esperado: PorFecha = { ...delante, [viejo]: o.unidades };
  const fechas = Object.keys(bajas);
  const comoSeEsperaba = fechas.length === Object.keys(esperado).length
    && fechas.every((f) => bajas[f] === esperado[f]);
  if (!comoSeEsperaba) {
    const fallidas: string[] = [];
    for (const f of fechas) {
      const r = await cargar(bajas[f], f, conceptoDe([`DESHACE CORRECCION VENCE ${venceNuevo}`, o.referencia]));
      if (!r.ok) fallidas.push(`${bajas[f]} u. con vencimiento ${mesAnio(f)}`);
    }
    const error = `${nombre}: el sistema no descontó la fecha ${mesAnio(viejo)}. No se cambió nada.`;
    return fallidas.length
      ? { ok: false, codigo: "FECHA_EQUIVOCADA", error, descuadre: `Faltan por devolver ${fallidas.join(" y ")} de ${nombre}.` }
      : { ok: false, codigo: "FECHA_EQUIVOCADA", error };
  }

  // ── 3. Las cargas: lo de delante con su fecha, lo corregido con la nueva ─
  const cargas: PorFecha = { ...delante };
  cargas[venceNuevo] = (cargas[venceNuevo] ?? 0) + o.unidades;
  const msgs: string[] = [];
  for (const f of Object.keys(cargas)) {
    const r = await cargar(cargas[f], f, f === venceNuevo ? concepto
      : conceptoDe([`DEVUELVE VENCE ${f} (CORRIGE ${viejo || "SIN FECHA"})`, o.referencia]));
    if (r.msg) msgs.push(r.msg);
  }
  const despues = await leerPorFecha(o.cookie, o.erpSucursal, o.erpUbicacion, o.erpProductId);
  const faltan = Object.keys(cargas)
    .map((f) => ({ f, falta: cargas[f] - Math.max(0, Number(despues[f] ?? 0) - Number(medio[f] ?? 0)) }))
    .filter((x) => x.falta > 0);
  if (faltan.length)
    return {
      ok: false, codigo: "CARGA_INCOMPLETA",
      error: `${nombre}: no entró toda la existencia${msgs.length ? `: ${msgs[0]}` : ""}.`,
      descuadre: `Faltan por cargar ${faltan.map((x) => `${x.falta} u. con vencimiento ${mesAnio(x.f)}`).join(" y ")} de ${nombre}.`,
    };
  return { ok: true, lote: "", vence: venceNuevo, unidades: o.unidades, concepto, avisos: [] };
}
