// El inventario inicial comprueba la existencia antes de cargar (2026-12-24).
//
// La carga suma lo contado. Si antes entró una compra o un traslado, esas
// unidades ya están en la caja Y en lo contado, y entrarían dos veces. El
// portal puede ir atrasado, así que se lee la caja en vivo, dos veces: al autorizar
// (`autorizar-conteo-inicial`) y antes de cada producto (`aplicar-conteo-caja`).
//
// Se lee el reporte entero, una vez por tanda (`lectorPorTanda`), y no la fila
// de cada producto: leído en la caja el 2026-12-24, un producto con lote que no
// está en la ubicación contesta 500 y vacío, y uno que no existe contesta 0.
//
// Lo que el mismo conteo ya cargó no es existencia anterior: la ubicación
// entera se exige en cero sólo hasta la primera carga (`empezo_at`, en la base),
// y después cada producto se compara contra lo que este conteo movió de él.
import { BASE, conReintento } from "./erp-dte.ts";

const REPORTE = `${BASE}/reporte_inventario_json.php`;

export const CON_PRODUCTO = "Esta sucursal ya tiene producto en la caja. Avisa a Soporte.";
export const SIN_LECTURA = "No se pudo leer la existencia en la caja. No se cargó nada. Intenta otra vez.";

/** Unidades base por producto; sólo los que tienen algo. */
export type Existencia = Map<number, number>;

/**
 * El reporte de una ubicación. Puro. `null` = no se entiende, que NUNCA es
 * «en cero»: una sesión vencida o una respuesta a medias tampoco traen filas.
 */
export function existenciaDelReporte(payload: unknown): Existencia | null {
  const filas = (payload as { inventario?: unknown } | null)?.inventario;
  if (!Array.isArray(filas)) return null;
  const r: Existencia = new Map();
  for (const p of filas as Record<string, unknown>[]) {
    const id = Number(p?.id_producto);
    if (!Number.isInteger(id) || id <= 0 || !Array.isArray(p?.detalles)) return null;
    for (const d of p.detalles as Record<string, unknown>[]) {
      const texto = String(d?.cantidad ?? "").trim();
      const n = Number(texto);
      if (!texto || !Number.isFinite(n)) return null;
      const f = Number(String(d?.detalle ?? "").match(/^\s*1\s*[xX]\s*(\d+)\s*$/)?.[1] ?? 1) || 1;
      // En valor absoluto: +5 en un lote y −5 en otro no es cero.
      if (n) r.set(id, (r.get(id) ?? 0) + Math.abs(n) * f);
    }
  }
  return r;
}

/** Lo de un producto en la ubicación, por lote y vencimiento, en unidades base. */
export type LineaEnCaja = { lote: string; vence: string | null; unidades: number };

/**
 * Las líneas de un producto en el reporte, con su signo. Puro. `null` = no se
 * entiende. Un producto que no sale en un reporte entero sí es «nada»: `[]`.
 */
export function lineasDelReporte(payload: unknown, erpProductId: number): LineaEnCaja[] | null {
  if (!existenciaDelReporte(payload)) return null;
  const r: LineaEnCaja[] = [];
  for (const p of (payload as { inventario: Record<string, unknown>[] }).inventario) {
    if (Number(p.id_producto) !== erpProductId) continue;
    for (const d of p.detalles as Record<string, unknown>[]) {
      const n = Number(String(d.cantidad).trim());
      if (!n) continue;
      const f = Number(String(d.detalle ?? "").match(/^\s*1\s*[xX]\s*(\d+)\s*$/)?.[1] ?? 1) || 1;
      const vence = String(d.fecha_vencimiento ?? "").slice(0, 10);
      r.push({ lote: String(d.lote ?? "").trim(), vence: /^\d{4}-\d{2}-\d{2}$/.test(vence) && vence !== "0000-00-00" ? vence : null, unidades: n * f });
    }
  }
  return r;
}

/** El cuerpo de la respuesta, sólo si es un 200 que se entiende. Puro. */
export const existenciaDeLaRespuesta = (status: number, cuerpo: string): Existencia | null => deLaRespuesta(status, cuerpo, existenciaDelReporte);
function deLaRespuesta<T>(status: number, cuerpo: string, traducir: (payload: unknown) => T | null): T | null {
  if (status !== 200) return null;
  try { return traducir(JSON.parse(cuerpo)); } catch { return null; }
}

/**
 * Lo que hay ahora en la caja. Lanza si no se pudo leer, SIEMPRE con el mismo
 * texto: la respuesta trae los datos de la sucursal y no va a ningún error ni
 * registro. `cookie`: sesión abierta en esa sucursal.
 */
export const leerExistencia = (cookie: string, erpSucursal: number, erpUbicacion: number): Promise<Existencia> =>
  leerReporte(cookie, erpSucursal, erpUbicacion, existenciaDelReporte);

/** Lo mismo, las líneas de un solo producto. */
export const leerLineas = (cookie: string, erpSucursal: number, erpUbicacion: number, erpProductId: number): Promise<LineaEnCaja[]> =>
  leerReporte(cookie, erpSucursal, erpUbicacion, (p) => lineasDelReporte(p, erpProductId));

async function leerReporte<T>(cookie: string, erpSucursal: number, erpUbicacion: number, traducir: (payload: unknown) => T | null): Promise<T> {
  try {
    return await conReintento(async () => {
      const res = await fetch(`${REPORTE}?id_ubicacion=${erpUbicacion}&id_sucursal=${erpSucursal}`, {
        headers: { Cookie: cookie, "User-Agent": "Mozilla/5.0", "X-Requested-With": "XMLHttpRequest", Referer: `${BASE}/dashboard.php` },
        redirect: "manual",
        signal: AbortSignal.timeout(45_000),
      });
      const r = deLaRespuesta(res.status, await res.text(), traducir);
      if (!r) throw new Error(SIN_LECTURA);
      return r;
    }, 2);
  } catch { throw new Error(SIN_LECTURA); }
}

export const totalDe = (e: Existencia) => [...e.values()].reduce((a, n) => a + n, 0);

/** Lo leído, como lo recibe `conteo_caja_comparar_inicial`. */
export const paraComparar = (e: Existencia): Record<string, number> => Object.fromEntries(e);

/**
 * ¿Toca seguir solo? Es la carga que empezó sola, sin confirmar, y el producto
 * que se acaba de aplicar es el primero. Puro.
 */
export const tocaSeguir = (z: { automatico?: boolean; confirmado_at?: string | null; primero_id?: string | null } | null, movimientoId: string): boolean =>
  z?.automatico === true && !z.confirmado_at && z.primero_id === movimientoId;

/** Lo que este conteo ya cargó de un producto. Puro. */
export function yaCargado(lineas: { unidades: number; hecho?: boolean; movido?: number }[]): number {
  return lineas.reduce((n, l) => n + (l.hecho ? Math.max(0, Number(l.movido ?? l.unidades) || 0) : 0), 0);
}

/** Lo que vale una lectura para los productos siguientes de la misma tanda. */
export const VALE_MS = 60_000;

/**
 * El reporte, compartido por la tanda: unos 20 productos por lectura en vez de
 * uno. Sirve viejo porque se compara cada producto con lo SUYO, y en una tanda
 * cada producto sale una vez. Un reintento pide `fresca`: lo que quedó en duda
 * pudo entrar hace un momento. Una lectura fallida no se guarda.
 */
export function lectorPorTanda(leer: () => Promise<Existencia>, ahora: () => number = Date.now) {
  let guardada: { en: number; datos: Existencia } | null = null;
  return async (fresca = false): Promise<Existencia> => {
    if (!fresca && guardada && ahora() - guardada.en < VALE_MS) return guardada.datos;
    guardada = null;
    const en = ahora();
    const datos = await leer();
    guardada = { en, datos };
    return datos;
  };
}

/** Lecturas fallidas seguidas, ya empezada la carga, para dejar de intentar. */
export const FALLAS_SEGUIDAS = 5;

/** `todo`: el problema es de la ubicación entera. `lectura`: no se pudo leer. */
export type Freno = { sigue: true } | { sigue: false; todo: boolean; lectura?: boolean; error: string };

/**
 * ¿Se puede cargar este producto del inventario inicial?
 * `empezado`: la base ya anotó la primera carga. Si no, `empezar` la marca y
 * dice si se puede seguir; si otra corrida la marcó mientras tanto, contesta
 * que sí aunque aquí se haya leído lo suyo.
 */
export async function frenoDeInicial(o: {
  producto: string;
  erpProductId: number;
  lineas: { unidades: number; hecho?: boolean; movido?: number }[];
  empezado: boolean;
  /** Ya se intentó antes: no vale una lectura de hace un rato. */
  reintento?: boolean;
  leer: (fresca: boolean) => Promise<Existencia>;
  empezar: (unidades: number) => Promise<boolean>;
}): Promise<Freno> {
  let hay: Existencia;
  // Antes de la primera carga, siempre recién leída.
  try { hay = await o.leer(!o.empezado || o.reintento === true); }
  catch { return { sigue: false, todo: !o.empezado, lectura: true, error: SIN_LECTURA }; }
  if (!o.empezado && !await o.empezar(totalDe(hay))) return { sigue: false, todo: true, error: CON_PRODUCTO };
  const deMas = (hay.get(o.erpProductId) ?? 0) - yaCargado(o.lineas);
  if (deMas > 0) {
    return { sigue: false, todo: false,
      error: `La caja ya tiene ${deMas} unidades de ${o.producto} que no cargó este conteo. No se cargó nada. Avisa a Soporte.` };
  }
  return { sigue: true };
}

/** Lo más que se espera por un lugar en el tope: más que eso, lo toma la pasada siguiente. */
const ESPERA_MAXIMA_MS = 5_000;

/**
 * Cuánto falta para que el tope por minuto deje tomar otro, o 0 si no toca
 * esperar. El tope mira los últimos 60 s: sin esto, una pasada que arranca medio
 * segundo antes que la anterior lo encuentra lleno y pierde su minuto entero.
 * `limite` es cuándo se tomó el que ocupa el último lugar del tope.
 */
export function esperaPorTope(limite: string | null | undefined, ahora: number): number {
  const falta = limite ? Date.parse(limite) + 60_000 - ahora : 0;
  return falta > 0 && falta <= ESPERA_MAXIMA_MS ? falta + 50 : 0;
}
