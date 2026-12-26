// Aplicar en la caja las diferencias de un conteo que la corrige (2026-11-05).
//
// Pedido del usuario: un tipo de inventario que, al aprobarse, «modifique y
// cambie» la existencia —en particular la que no tiene lote asignado—, primero
// en Bodega y después en cada sala. Decidido: asignar Y ajustar.
//
// ── Por qué diferencias y no una foto ─────────────────────────────────────
// `ajuste_inventario.php` declara la cantidad real de cada lote y deja en 0 el
// que no se llena: aplicada después de aprobar, deshace toda venta hecha entre
// el conteo y la aprobación. El conteo en vivo guarda lo que el sistema decía
// en el momento en que se contó cada renglón, así que su diferencia es lo que
// de verdad sobra o falta, y eso es lo que se mueve:
//   · lo que sobra de un lote → una CARGA con su lote y vencimiento;
//   · lo que falta de un lote → un DESCARGO de ese lote.
// Lo sin lote asignado que se contó con su lote real es exactamente las dos
// cosas: falta en GENERICO y sobra en el lote nuevo.
//
// ── Orden ────────────────────────────────────────────────────────────────
// Primero las cargas y después los descargos, igual que la asignación del lote
// de la caja: si algo se corta en el medio, es mejor que sobre a que falte.
// Cada línea anota si ya se hizo, para que un reintento no la repita.
import { BASE, pedir, leerRespuesta } from "./erp-dte.ts";
import { descartarUnaLinea } from "./erp-descarte.ts";
import { esLoteGenerico, resolverPresentacion, traerFila, type Fila } from "./erp-traslado.ts";
import { fechaRegistradaQueChoca, validarLoteEscrito } from "./erp-asignar-lote.ts";
import { cargarConFecha, leerPorFecha, type PorFecha } from "./erp-corregir-vence.ts";

const INGRESO = `${BASE}/ingreso_inventario.php`;
const norm = (s: string) => String(s ?? "").replace(/\s+/g, " ").trim().toUpperCase();
const dia = (s: string | null | undefined) => String(s ?? "").slice(0, 10);

function hoySV(): string {
  return new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

type PresDeCarga = { id: string; costo: string; precio: string; unidad: string };

/**
 * La presentación con la que se carga (2026-12-01). Puro, para anclarlo.
 * La de una unidad si existe; si no, la más chica que divida exacto cada
 * cantidad (ASMONT sólo tiene «BOLSA X 30» y «CAJA X 90»: 30 unidades entran
 * como 1 bolsa). Si ninguna divide, null: cargar redondeando movería otra
 * cantidad.
 */
export function elegirPresentacionDeCarga(opciones: PresDeCarga[], cantidades: number[]): PresDeCarga | null {
  const validas = opciones.filter((o) => Number(o.unidad) > 0);
  const uno = validas.find((o) => Number(o.unidad) === 1);
  if (uno) return uno;
  return validas
    .filter((o) => cantidades.every((n) => Number.isInteger(n / Number(o.unidad))))
    .sort((a, b) => Number(a.unidad) - Number(b.unidad))[0] ?? null;
}

/**
 * Con qué presentación cargar. Primero la fila de la ubicación (la de
 * siempre); si el producto no está en la ubicación —Bodega vendió lo que
 * quedaba entre el conteo y la aprobación— la fila llega SIN presentaciones,
 * y se le preguntan a la pantalla de cargas, que las da aunque no haya
 * existencia. Medido en el conteo total de Bodega del 2026-12-01: 72 productos
 * frenados con «no tiene presentación de una unidad» por esto.
 */
async function presentacionDeCarga(
  cookie: string, f: Fila, erpProductId: number, cantidades: number[],
): Promise<PresDeCarga | null> {
  const enFila = await resolverPresentacion(cookie, f, "UNIDAD", 1, { porFactor: true });
  if (enFila) return enFila;
  let sel = "";
  try {
    const j = JSON.parse(await pedir(cookie, INGRESO, new URLSearchParams({
      process: "consultar_stock", tipo: "D", id_producto: String(erpProductId),
    }), { extra: { Referer: INGRESO } }));
    sel = String(j?.select ?? "");
  } catch { return null; }
  const opciones: PresDeCarga[] = [];
  for (const m of sel.matchAll(/<option value='(\d+)'>[^<]*</g)) {
    try {
      const jp = JSON.parse(await pedir(cookie, INGRESO, new URLSearchParams({
        process: "getpresentacion", id_presentacion: m[1],
      }), { extra: { Referer: INGRESO } }));
      if (Number(jp?.unidad) > 0) opciones.push({ id: m[1], costo: String(jp.costo ?? 0), precio: String(jp.precio ?? 0), unidad: String(jp.unidad) });
    } catch { /* la siguiente */ }
  }
  return elegirPresentacionDeCarga(opciones, cantidades);
}

export interface LineaDeAjuste {
  lote: string;
  vence: string | null;
  /** + entra, − sale; en unidades base. */
  unidades: number;
  factor_desconocido?: boolean;
  /**
   * Quien contó confirmó esa fecha aunque el número ya exista con otra (2026-12-01:
   * VAGINSOL 039825 está en físico con dos fechas). Salta SÓLO el freno de
   * «lote ya registrado con otra fecha».
   */
  fecha_confirmada?: boolean;
  hecho?: boolean;
  /** Lo que de verdad se movió, con signo. Sin esto no se puede revertir solo. */
  movido?: number;
  incierto?: boolean;
  error?: string | null;
}

export interface Plan {
  /** `is`: las líneas que ese movimiento salda (sin lote pueden ser varias). */
  cargas: { is: number[]; lote: string; vence: string; unidades: number }[];
  descargos: { is: number[]; lote: string; unidades: number }[];
  rechazos: { i: number; error: string }[];
  /** Líneas que se compensan entre sí: no hay nada que mover. */
  saldadas: number[];
}

/**
 * Qué se hace con cada línea, sin tocar nada. Puro, para poder anclarlo.
 * `regulado`: el producto lleva lote; si no, todo va sin lote.
 * `exigeVence`: el producto es perecedero —una carga sin fecha la rechaza la
 * caja—.
 *
 * Sin lote, las líneas (que sólo se distinguen por la fecha) se SUMAN en un
 * movimiento (2026-11-06): con una carga por línea, la relectura no podía
 * repartir lo que subió entre dos cargas iguales y el producto quedaba en
 * «revisar» aunque hubiera entrado bien; y +3 en una fecha con −3 en otra
 * cargaba y descargaba lo mismo.
 */
export function planDelAjuste(lineas: LineaDeAjuste[], regulado: boolean, exigeVence = false): Plan {
  const plan: Plan = { cargas: [], descargos: [], rechazos: [], saldadas: [] };
  if (!regulado) {
    const vivas = lineas.map((l, i) => ({ l, i })).filter(({ l }) => !l.hecho && Number(l.unidades));
    if (!vivas.length) return plan;
    // Una presentación sin contenido conocido arruina la suma entera.
    if (vivas.some(({ l }) => l.factor_desconocido)) {
      for (const { i } of vivas) plan.rechazos.push({ i, error: "No se sabe cuántas unidades trae una de sus presentaciones: se ajusta a mano." });
      return plan;
    }
    const is = vivas.map(({ i }) => i);
    const neto = vivas.reduce((n, { l }) => n + Number(l.unidades), 0);
    if (neto === 0) { plan.saldadas.push(...is); return plan; }
    if (neto < 0) { plan.descargos.push({ is, lote: "", unidades: -neto }); return plan; }
    // La fecha de lo que entra: la de la línea que más sobra.
    const vence = vivas.filter(({ l }) => Number(l.unidades) > 0 && dia(l.vence))
      .sort((a, b) => Number(b.l.unidades) - Number(a.l.unidades))[0]?.l.vence;
    if (exigeVence && !dia(vence)) {
      for (const i of is) plan.rechazos.push({ i, error: `Sobran ${neto} unidades sin vencimiento: no se pueden cargar.` });
      return plan;
    }
    plan.cargas.push({ is, lote: "", vence: dia(vence), unidades: neto });
    return plan;
  }
  lineas.forEach((l, i) => {
    if (l.hecho || !Number(l.unidades)) return;
    if (l.factor_desconocido) {
      plan.rechazos.push({ i, error: "No se sabe cuántas unidades trae esa presentación: se ajusta a mano." });
      return;
    }
    const lote = regulado ? norm(l.lote) : "";
    const u = Number(l.unidades);
    if (u < 0) {
      // Un regulado sin número no se puede descargar: sin lote, el descargo
      // elegiría cualquiera.
      if (regulado && !lote) { plan.rechazos.push({ i, error: `Faltan ${-u} unidades de un producto sin lote. Ajústalo a mano.` }); return; }
      plan.descargos.push({ is: [i], lote, unidades: -u });
      return;
    }
    if (!lote || esLoteGenerico(lote)) {
      plan.rechazos.push({ i, error: `Hay ${u} unidades sin lote de más: no se cargan sin lote. Cuéntalas en su lote.` });
      return;
    }
    if (!dia(l.vence)) {
      plan.rechazos.push({ i, error: `El lote ${lote} no tiene vencimiento: no se puede cargar.` });
      return;
    }
    plan.cargas.push({ is: [i], lote, vence: dia(l.vence), unidades: u });
  });
  return plan;
}

// ── Con lote: lo que ya salió después del conteo (2026-11-30) ──────────────
// Medido en el conteo total de Bodega: en 193 productos con lote, lo que había
// que descargar de un lote era más de lo que ese lote tenía al aprobar (unas
// 2,800 unidades). Entre el conteo y la aprobación salieron traslados, y el
// sistema los descontó del lote que TENÍA (casi siempre «sin lote» o el lote
// con L), no de las cajas que el conteo encontró. Como las cargas van primero,
// entraban enteras y el descargo se rechazaba: el producto quedaba con todo lo
// contado MÁS lo que el descargo no pudo sacar (AMOXICILINA 500 MK: 15,960
// contra 7,830).
//
// Decidido por el usuario: «supón que sale lo que vence primero». Así:
//   1. De cada lote se descarga lo que tiene HOY, no más.
//   2. Lo que faltó es lo que ya salió: se resta de las cargas, empezando por
//      la que vence primero (de donde sale una venta o un traslado).
//   3. Si salió más de lo que hay por cargar, el producto no se toca y se
//      recuenta: el conteo ya no describe el estante.
// El total siempre queda igual al estante; el reparto entre lotes supone FEFO.

/** Lo que tiene hoy cada lote del sistema, por número normalizado. */
export function stockPorLote(lotes: { numero: string; stock: number }[]): Record<string, number> {
  const r: Record<string, number> = {};
  for (const l of lotes) {
    const k = esLoteGenerico(l.numero) ? "GENERICO" : norm(l.numero);
    r[k] = (r[k] ?? 0) + Number(l.stock || 0);
  }
  return r;
}

/**
 * Ajusta el plan de un producto con lote a lo que hay hoy. Puro.
 * `hoy`: unidades base por lote (`stockPorLote`).
 * Devuelve el plan corregido, cuánto ya había salido, y las líneas que quedan
 * saldadas (nada que mover); o un error si salió más de lo que se puede cubrir.
 */
export function descontarLoQueYaSalio(plan: Plan, hoy: Record<string, number>):
  { ok: true; plan: Plan; yaSalio: number; saldadas: number[] } | { ok: false; yaSalio: number; error: string } {
  const disponible = { ...hoy };
  let yaSalio = 0;
  const saldadas: number[] = [];
  const descargos: Plan["descargos"] = [];
  for (const d of plan.descargos) {
    const k = esLoteGenerico(d.lote) ? "GENERICO" : norm(d.lote);
    const hay = Math.max(0, disponible[k] ?? 0);
    const sale = Math.min(d.unidades, hay);
    disponible[k] = hay - sale;
    yaSalio += d.unidades - sale;
    if (sale > 0) descargos.push({ ...d, unidades: sale });
    else saldadas.push(...d.is);
  }
  if (!yaSalio) return { ok: true, plan, yaSalio: 0, saldadas: [] };

  const porCargar = plan.cargas.reduce((n, c) => n + c.unidades, 0);
  if (yaSalio > porCargar) {
    return { ok: false, yaSalio,
      error: `Desde el conteo salieron ${yaSalio} unidades más de las que se pueden cubrir: vuelve a contarlo.` };
  }
  // Lo que ya salió, de lo que vence primero.
  let deuda = yaSalio;
  const orden = plan.cargas.map((c, k) => ({ c, k })).sort((a, b) => a.c.vence.localeCompare(b.c.vence) || a.k - b.k);
  const queda = new Map<number, number>();
  for (const { c, k } of orden) {
    const toma = Math.min(deuda, c.unidades);
    deuda -= toma;
    queda.set(k, c.unidades - toma);
  }
  const cargas: Plan["cargas"] = [];
  plan.cargas.forEach((c, k) => {
    const u = queda.get(k) ?? c.unidades;
    if (u > 0) cargas.push({ ...c, unidades: u });
    else saldadas.push(...c.is);
  });
  return { ok: true, yaSalio, saldadas, plan: { ...plan, cargas, descargos } };
}

// ── Perecedero sin lote: se reemplazan las fechas (2026-11-28) ─────────────
// Pedido del usuario: «¿por qué no lo haces así como el ajuste de inventario
// que se puede cambiar el vence? … que exija que si sólo es el vence confirme
// todas las unidades». Sin lote, la caja no deja elegir de qué fecha sale un
// descargo (siempre la más próxima, medido en `erp-corregir-vence.ts`), así
// que sumar las líneas —lo de arriba— dejaba la fecha mal.
//
// El conteo ya garantiza el producto completo (lo vacío cuenta como 0), y eso
// permite:
//   1. Sacar TODA la existencia del producto en esa ubicación: así no importa
//      de qué fecha la tome la caja.
//   2. Cargar cada fecha con lo que tiene que quedar.
// Lo que tiene que quedar es lo que hay AHORA más la diferencia de cada fecha:
// así lo vendido entre el conteo y la aprobación no se deshace. Si se vendió de
// una fecha que el conteo dijo que no existía, esa venta sale de las fechas más
// próximas, que es de donde sale una venta.

/** ¿Este producto va por reemplazo de fechas? Perecedero sin lote, con fechas que suben y otras que bajan. */
export function vaPorReemplazoDeFechas(lineas: LineaDeAjuste[], regulado: boolean, exigeVence: boolean): boolean {
  if (regulado || !exigeVence) return false;
  const vivas = lineas.filter((l) => !l.hecho && Number(l.unidades));
  if (!vivas.length || vivas.some((l) => l.factor_desconocido)) return false;
  return vivas.some((l) => Number(l.unidades) > 0) && vivas.some((l) => Number(l.unidades) < 0);
}

/**
 * Lo que tiene que quedar por fecha. Puro, para anclarlo en pruebas.
 * `ahora`: la existencia por fecha leída de la caja ('' = sin fecha).
 */
export function fechasDelReemplazo(ahora: PorFecha, lineas: LineaDeAjuste[]):
  { ok: true; sacar: number; destino: PorFecha; absorbido?: number } | { ok: false; error: string } {
  const destino: PorFecha = {};
  for (const [f, n] of Object.entries(ahora)) if (Number(n)) destino[dia(f)] = (destino[dia(f)] ?? 0) + Number(n);
  const sacar = Object.values(destino).reduce((a, n) => a + n, 0);
  // El conteo anota el mes (AAAA-MM-01) y la caja puede tener el día: se
  // cruzan por mes, y si la caja ya tiene ese mes se usa su fecha.
  const mes = (d: string) => d.slice(0, 7);
  for (const l of lineas) {
    if (l.hecho || !Number(l.unidades)) continue;
    const v = dia(l.vence);
    const f = v ? (Object.keys(destino).find((k) => k && mes(k) === mes(v)) ?? v) : "";
    destino[f] = (destino[f] ?? 0) + Number(l.unidades);
  }
  // Lo vendido de una fecha que no estaba: de las más próximas (lo sin fecha, al final).
  let deuda = 0;
  for (const f of Object.keys(destino)) if (destino[f] < 0) { deuda += -destino[f]; destino[f] = 0; }
  const absorbido = deuda;
  const orden = Object.keys(destino).sort((a, b) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b)));
  for (const f of orden) {
    if (!deuda) break;
    const toma = Math.min(deuda, destino[f]);
    destino[f] -= toma;
    deuda -= toma;
  }
  if (deuda > 0) return { ok: false, error: `Desde el conteo salieron ${deuda} unidades más de las contadas: vuelve a contarlo.` };
  for (const f of Object.keys(destino)) if (!destino[f]) delete destino[f];
  if (destino[""]) return { ok: false, error: `Quedarían ${destino[""]} unidades sin vencimiento: no se pueden cargar.` };
  // Sólo si pasó: vendido de una fecha que no estaba, descontado de otra.
  return { ok: true, sacar, destino, ...(absorbido ? { absorbido } : {}) };
}

const mesAnio = (d: string) => (d ? `${d.slice(5, 7)}/${d.slice(0, 4)}` : "sin vencimiento");

/** Sacar todo y cargar por fecha. Devuelve null si no aplica y sigue el camino de siempre. */
async function reemplazarFechas(
  cookie: string, m: Movimiento, ubic: number, f: Fila, lineas: LineaDeAjuste[], concepto: string, nombre: string,
): Promise<ResultadoAjuste | null> {
  const at = new Date().toISOString();
  let ahora: PorFecha;
  try { ahora = await leerPorFecha(cookie, m.erp_sucursal_id!, ubic, m.erp_product_id); }
  catch (e) { return { estado: "ERROR", lineas, error: `No se pudieron leer las fechas de ${nombre}: ${(e as Error).message}`, resultado: { at } }; }
  const calc = fechasDelReemplazo(ahora, lineas);
  // Sin un destino sano no se reemplaza: sigue la suma de siempre y queda anotado.
  if (!calc.ok) return null;
  if (m.sentido === "REVERSO" && calc.absorbido) return { estado: "ERROR", lineas, error: yaNoAlcanza(nombre), resultado: { at, sin_mover: true } };
  // Las cargas por fecha van en la presentación de una unidad. Sin ella no se
  // reemplaza: sigue la suma de siempre.
  const base = await resolverPresentacion(cookie, f, "UNIDAD", 1, { porFactor: true });
  if (!base) return null;
  const resultado: Record<string, unknown> = { at, concepto, regulado: false, reemplazo: { antes: ahora, destino: calc.destino } };
  const todas = (cambio: Partial<LineaDeAjuste>) => { for (const l of lineas) if (Number(l.unidades)) Object.assign(l, cambio); };
  const porCargar = Object.entries(calc.destino);
  const queCargar = (lista: [string, number][]) => lista.map(([fe, n]) => `${n} u. con vencimiento ${mesAnio(fe)}`).join(", ");

  // 1. Sacar todo.
  if (calc.sacar > 0) {
    const d = await descartarUnaLinea({
      erpSucursal: m.erp_sucursal_id!, erpUbicacion: ubic,
      linea: { erp_product_id: m.erp_product_id, presentacion_tipo: "", factor: 1, cantidad: calc.sacar, descripcion: nombre, lote: null },
      concepto, iden: "DESCARTE",
    });
    if (!d.ok) {
      if (d.codigo === "INCIERTO") {
        // Hechas, para que un reintento no vuelva a sacar: se revisa a mano.
        todas({ hecho: true, incierto: true, error: d.error });
        return { estado: "INCIERTO", lineas, resultado,
          error: `No se sabe si salieron las ${calc.sacar} unidades de ${nombre}. Revisa el kardex: si salieron, carga ${queCargar(porCargar)}.` };
      }
      return { estado: "ERROR", lineas, resultado, error: `No salió la existencia de ${nombre}: ${d.error} (no se cambió nada).` };
    }
    (resultado.reemplazo as Record<string, unknown>).descargo = d.aplicado;
  }

  // 2. Cargar cada fecha.
  const fallidas: [string, number][] = [];
  for (const [fe, n] of porCargar) {
    try {
      const r = await cargarConFecha({ cookie, erpProductId: m.erp_product_id, erpUbicacion: ubic, pres: base, unidades: n, fecha: fe, concepto });
      if (!r.ok) fallidas.push([fe, n]);
    } catch { fallidas.push([fe, n]); }
  }

  // 3. Lo que manda es la existencia releída.
  let despues: PorFecha | null = null;
  try { despues = await leerPorFecha(cookie, m.erp_sucursal_id!, ubic, m.erp_product_id); } catch { despues = null; }
  (resultado.reemplazo as Record<string, unknown>).despues = despues;
  const faltan = despues
    ? porCargar.filter(([fe, n]) => Number(despues![fe] ?? 0) < n).map(([fe, n]) => [fe, n - Number(despues![fe] ?? 0)] as [string, number])
    : porCargar;
  // Más de lo que tenía que quedar: el descargo no sacó todo (o entró algo en el medio).
  const sobra = despues
    ? Object.values(despues).reduce((a, n) => a + Number(n || 0), 0) - porCargar.reduce((a, [, n]) => a + n, 0)
    : 0;
  if (despues && !faltan.length && sobra > 0) {
    todas({ hecho: true, incierto: true });
    return { estado: "INCIERTO", lineas, resultado,
      error: `${nombre} quedó con ${sobra} unidades de más que lo contado: revisa el kardex.` };
  }
  // Ya salió todo: nada se reintenta solo, lo que falte se carga a mano.
  if (!despues || faltan.length) {
    todas({ hecho: true, incierto: true });
    return { estado: "INCIERTO", lineas, resultado,
      error: despues
        ? `Salió la existencia de ${nombre} y faltan por cargar ${queCargar(faltan)}.`
        : `No se pudo releer ${nombre} después de cargar: revisa que tenga ${queCargar(porCargar)}.` };
  }
  todas({ hecho: true });
  // Si una venta se absorbió en otra fecha, no se sabe cuánto fue de cada línea.
  if (!calc.absorbido) for (const l of lineas) l.movido = Number(l.unidades) || 0;
  return { estado: "HECHO", lineas, error: null, resultado };
}

const yaNoAlcanza = (nombre: string) => `Ya no hay existencia suficiente de ${nombre} para revertirlo. No se movió nada.`;

/**
 * Un reverso saca exactamente lo que se cargó o no saca nada: nunca se
 * completa con otro lote. Puro. Devuelve qué falta, o null si alcanza.
 */
export function faltaParaRevertir(plan: Plan, hoy: { porLote: Record<string, number>; total: number }, regulado: boolean): string | null {
  const pide: Record<string, number> = {};
  for (const d of plan.descargos) {
    const k = !regulado ? "" : esLoteGenerico(d.lote) ? "GENERICO" : norm(d.lote);
    pide[k] = (pide[k] ?? 0) + d.unidades;
  }
  const falta = Object.entries(pide).filter(([k, n]) => (regulado ? hoy.porLote[k] ?? 0 : hoy.total) < n)
    .map(([k, n]) => `${k ? `lote ${k}: ` : ""}hay ${Math.max(0, regulado ? hoy.porLote[k] ?? 0 : hoy.total)} y hay que sacar ${n}`);
  return falta.length ? falta.join(" · ") : null;
}

export interface Movimiento {
  id: string;
  /** REVERSO: deshace lo que este conteo movió. */
  sentido?: "AJUSTE" | "REVERSO";
  /** Es la carga de un inventario inicial (`_shared/existencia-en-caja.ts`). */
  inicial?: boolean;
  /** Y ya se cargó algo de él. */
  inicial_empezo?: boolean;
  intentos?: number;
  conteo_id: string;
  erp_product_id: number;
  is_vencidos: boolean;
  lineas: LineaDeAjuste[];
  producto: string | null;
  sala: string | null;
  erp_sucursal_id: number | null;
  /** El producto exige fecha de vencimiento (perecedero o con lote). */
  perecedero?: boolean;
  ubicaciones: { id: number; isVencidos?: boolean }[] | null;
}

export interface ResultadoAjuste {
  estado: "HECHO" | "ERROR" | "INCIERTO";
  lineas: LineaDeAjuste[];
  error: string | null;
  resultado: Record<string, unknown>;
}

/** Aplica un producto. `cookie` es una sesión YA abierta en su sucursal. */
export async function aplicarAjusteDeConteo(
  // deno-lint-ignore no-explicit-any
  sb: any, cookie: string, m: Movimiento,
): Promise<ResultadoAjuste> {
  const lineas: LineaDeAjuste[] = m.lineas.map((l) => ({ ...l, error: null }));
  const nombre = m.producto || `el producto ${m.erp_product_id}`;
  const fallo = (error: string): ResultadoAjuste =>
    ({ estado: "ERROR", lineas, error, resultado: { at: new Date().toISOString() } });

  const ubic = (m.ubicaciones ?? []).find((u) => Boolean(u.isVencidos) === Boolean(m.is_vencidos))?.id;
  if (!m.erp_sucursal_id || !ubic) return fallo("La sucursal no tiene ubicación para este producto.");

  const reverso = m.sentido === "REVERSO";
  const concepto = `${reverso ? "REVERSO " : ""}CONTEO ${m.conteo_id.slice(0, 8).toUpperCase()} ${norm(m.sala ?? "")}`.slice(0, 120);
  let f: Fila;
  try { f = await traerFila(cookie, m.erp_product_id, ubic); }
  catch (e) { return fallo(`No se pudo leer ${nombre}: ${(e as Error).message}`); }
  // Un producto que no está en la ubicación llega sin el <select> de lotes, y
  // la fila dice «no regulado» aunque lo sea: un regulado se trataría como sin
  // lote. Lo dice el catálogo.
  if (!f.encontrado) {
    const { data, error } = await sb.from("products").select("regulado").eq("id", m.erp_product_id).maybeSingle();
    if (error) return fallo(`No se pudo leer si ${nombre} lleva lote: ${error.message}`);
    f = { ...f, regulado: Boolean(data?.regulado) };
  }

  // Perecedero sin lote con fechas cambiadas: sacar todo y cargar por fecha.
  if (vaPorReemplazoDeFechas(lineas, f.regulado, Boolean(m.perecedero))) {
    const r = await reemplazarFechas(cookie, m, ubic, f, lineas, concepto, nombre);
    if (r) return r;
  }

  let plan = planDelAjuste(lineas, f.regulado, Boolean(m.perecedero));
  for (const r of plan.rechazos) lineas[r.i].error = r.error;
  for (const i of plan.saldadas) Object.assign(lineas[i], { hecho: true, movido: 0 });
  const marcar = (is: number[], cambio: Partial<LineaDeAjuste>) => { for (const i of is) Object.assign(lineas[i], cambio); };
  // Sin lote, varias líneas se saldan con un movimiento: va anotado en una sola.
  const hecha = (is: number[], n: number) => is.forEach((i, k) => Object.assign(lineas[i], { hecho: true, movido: k ? 0 : n }));
  const resultado: Record<string, unknown> = { at: new Date().toISOString(), concepto, regulado: f.regulado };

  // Con lote: lo que salió después del conteo se descuenta antes de mover nada.
  // Las líneas que quedan saldadas por eso se marcan hechas SÓLO cuando las
  // cargas entraron: si el producto se frena o una carga falla, un reintento
  // tiene que volver a calcularlas con la existencia de ese momento (marcadas
  // antes, la carga absorbida se perdía o se descontaba dos veces).
  let saldadasPorSalida: number[] = [];
  if (reverso) {
    let total = 0;
    if (!f.regulado && plan.descargos.length) {
      // `f.existencia` es sólo la del primer renglón: sin lote se suma por fecha.
      try { total = Object.values(await leerPorFecha(cookie, m.erp_sucursal_id, ubic, m.erp_product_id)).reduce((a, n) => a + Number(n || 0), 0); }
      catch (e) { return fallo(`No se pudo leer la existencia de ${nombre}: ${(e as Error).message}`); }
    }
    const falta = faltaParaRevertir(plan, { porLote: stockPorLote(f.lotes), total }, f.regulado);
    if (falta) {
      const e = `${yaNoAlcanza(nombre)} (${falta})`;
      for (const l of lineas) if (Number(l.unidades) && !l.hecho) l.error = e;
      return { estado: "ERROR", lineas, error: e, resultado: { ...resultado, sin_mover: true } };
    }
  } else if (f.regulado && plan.descargos.length) {
    const aj = descontarLoQueYaSalio(plan, stockPorLote(f.lotes));
    if (!aj.ok) {
      for (const l of lineas) if (Number(l.unidades) && !l.hecho) l.error = aj.error;
      return { estado: "ERROR", lineas, error: aj.error, resultado: { ...resultado, ya_salio: aj.yaSalio } };
    }
    if (aj.yaSalio) {
      plan = aj.plan;
      saldadasPorSalida = aj.saldadas;
      resultado.ya_salio = aj.yaSalio;
    }
  }

  // ── 0. Nada a medias (2026-11-30) ──────────────────────────────────────
  // Si una carga no puede entrar (vencimiento pasado, lote ya registrado con
  // otra fecha, sin presentación de una unidad) o el plan rechazó una línea,
  // el producto NO se toca: antes la carga se saltaba y el descargo igual
  // salía, y el producto perdía esas unidades (21 productos del conteo total
  // de Bodega, p. ej. TORASEMIDA con vence 24/11/2026).
  // Una sola presentación para cargas Y descargos: si el producto no tiene la
  // de 1, las dos van en la misma que divide exacto. Hasta el 2026-12-01 la
  // carga entraba en «CAJA X 60» y el descargo pedía la de 1 —que no existe—:
  // 12 productos quedaron con la carga dentro y el descargo afuera.
  const cantidades = [...plan.cargas, ...plan.descargos].map((x) => x.unidades);
  const base = cantidades.length ? await presentacionDeCarga(cookie, f, m.erp_product_id, cantidades) : null;
  const factorMov = Number(base?.unidad || 1);
  const lineaDeDescargo = (d: { lote: string; unidades: number }) => ({
    erp_product_id: m.erp_product_id, presentacion_tipo: "", factor: factorMov, cantidad: d.unidades / factorMov,
    descripcion: nombre, lote: f.regulado ? (d.lote || null) : null,
  });
  const trabas: string[] = plan.rechazos.map((r) => r.error);
  if (plan.cargas.length && !base) {
    const e = `${nombre} no tiene una presentación con la que cargar esas unidades.`;
    for (const c of plan.cargas) marcar(c.is, { error: e });
    trabas.push(e);
  }
  if (base && f.regulado) {
    for (const c of plan.cargas) {
      const existe = f.lotes.some((x) => norm(x.numero) === c.lote && dia(x.vence) === c.vence);
      if (existe) continue;
      const v = validarLoteEscrito(c.lote, c.vence, { aceptarVencido: Boolean(m.is_vencidos) });
      let e: string | null = v.ok ? null : v.error;
      const confirmada = c.is.some((i) => lineas[i]?.fecha_confirmada);
      if (v.ok && !confirmada) {
        try {
          const choca = await fechaRegistradaQueChoca(sb, m.erp_product_id, v.lote, v.vence);
          if (choca) e = `El lote ${c.lote} ya está registrado con vencimiento ${choca}.`;
        } catch (err) { e = (err as Error).message; }
      }
      if (e) { marcar(c.is, { error: e }); trabas.push(e); }
    }
  }
  // Antes de cargar, que cada descargo pueda salir: una carga hecha con su
  // descargo rechazado deja unidades de más.
  if (!trabas.length && plan.cargas.length) {
    for (const d of plan.descargos) {
      const r = await descartarUnaLinea({
        erpSucursal: m.erp_sucursal_id, erpUbicacion: ubic, linea: lineaDeDescargo(d), concepto, iden: "DESCARTE", soloRevisar: true,
      });
      if (!r.ok) { marcar(d.is, { error: r.error }); trabas.push(r.error); }
    }
  }
  if (trabas.length) {
    for (const l of lineas) if (Number(l.unidades) && !l.hecho && !l.error) l.error = "No se movió nada de este producto: primero corrige lo marcado.";
    return { estado: "ERROR", lineas, resultado: { ...resultado, sin_mover: true },
      error: `No se movió nada de ${nombre}: ${[...new Set(trabas)].join(" · ")}` };
  }

  // ── 1. Cargas ──────────────────────────────────────────────────────────
  let cargasCompletas = true;
  if (plan.cargas.length && base) {
    {
      const validas = plan.cargas;
      if (validas.length) {
        const previo = (c: { lote: string; vence: string }, fila: Fila) => f.regulado
          ? fila.lotes.filter((x) => norm(x.numero) === c.lote && dia(x.vence) === c.vence)
            .reduce((n, x) => n + Number(x.stock || 0), 0)
          : Number(fila.existencia || 0);
        const antes = validas.map((c) => previo(c, f));
        // La cantidad va en la presentación elegida (de 1, o la que divide exacto).
        const enPres = (c: { unidades: number }) => c.unidades / Number(base.unidad || 1);
        const crudo = await pedir(cookie, INGRESO, new URLSearchParams({
          process: "insert",
          datos: validas.map((c) => [m.erp_product_id, base.costo, base.precio, enPres(c), base.unidad,
            c.vence, base.id, f.regulado ? c.lote : ""].join("|")).join("#") + "#",
          cuantos: String(validas.length),
          total: validas.reduce((s, c) => s + Number(base.costo || 0) * enPres(c), 0).toFixed(4),
          fecha: hoySV(),
          concepto,
          destino: String(ubic),
        }), { extra: { Referer: INGRESO }, reintentos: 1 });
        const resp = leerRespuesta(crudo);
        // Lo que manda es la existencia releída: el sistema contesta 200 aunque
        // rechace, y a veces algo ilegible aunque haya entrado.
        let despues: Fila | null = null;
        try { despues = await traerFila(cookie, m.erp_product_id, ubic); } catch { despues = null; }
        // Sin lote hay a lo sumo UNA carga (el plan las suma), así que la
        // existencia releída siempre se le puede atribuir entera.
        validas.forEach((c, k) => {
          // Sin fila de producto tampoco se sabe: un producto con lote que la
          // ubicación no tiene contesta 500 y vacío (leído el 2026-12-24).
          if (!despues?.encontrado) { marcar(c.is, { incierto: true, error: "No se pudo releer la existencia: revisar." }); return; }
          const subio = previo(c, despues) - antes[k];
          if (subio >= c.unidades) { hecha(c.is, c.unidades); return; }
          if (subio > 0) {
            marcar(c.is, { incierto: true, error: `La carga del lote ${c.lote || "—"} no se pudo comprobar completa (subió ${subio} de ${c.unidades}).` });
            return;
          }
          marcar(c.is, { error: `El sistema no aceptó la carga: ${resp.msg || "sin detalle"}` });
        });
        cargasCompletas = validas.every((c) => lineas[c.is[0]]?.hecho);
        resultado.carga = { msg: resp.msg, renglones: validas.length };
      }
    }
  }

  if (cargasCompletas) for (const i of saldadasPorSalida) Object.assign(lineas[i], { hecho: true, movido: 0 });

  // ── 2. Descargos, de a un lote ─────────────────────────────────────────
  const descargos: unknown[] = [];
  // Si una carga no entró completa, no se descarga: mejor que sobre (y quede
  // marcado) a que falte.
  if (!cargasCompletas) {
    for (const d of plan.descargos) marcar(d.is, { error: "No se descargó: una carga de este producto no entró completa. Revisa y reintenta." });
  }
  for (const d of cargasCompletas ? plan.descargos : []) {
    const r = await descartarUnaLinea({
      erpSucursal: m.erp_sucursal_id, erpUbicacion: ubic, linea: lineaDeDescargo(d), concepto, iden: "DESCARTE",
    });
    if (r.ok) { hecha(d.is, -d.unidades); descargos.push(r.aplicado); continue; }
    marcar(d.is, { error: r.error, ...(r.codigo === "INCIERTO" ? { incierto: true } : {}) });
  }
  if (descargos.length) resultado.descargos = descargos;

  const pendientes = lineas.filter((l) => Number(l.unidades) && !l.hecho);
  const estado = pendientes.some((l) => l.incierto) ? "INCIERTO" : pendientes.length ? "ERROR" : "HECHO";
  const error = pendientes.length
    ? pendientes.map((l) => `${l.lote || "sin lote"}: ${l.error ?? "no se aplicó"}`).join(" · ")
    : null;
  return { estado, lineas, error, resultado };
}
