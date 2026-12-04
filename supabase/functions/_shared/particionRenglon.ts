// Partir un renglón de la factura en varios productos (2026-11-09).
//
// Diszasa factura «PACK OFF FAMILY 60 OZ + OFF SPRAY 177ML» en UN renglón y
// son DOS productos del inventario; «2 PACK OFF CREMA» es uno que se separa.
// La regla se aprende por (proveedor, su código) en `compra_renglon_particion`.
//
// El renglón se convierte en varios ANTES de armar nada, y esto lo corren las
// dos funciones que leen la factura: `leer-dte-json` (lo que se ve) y
// `cargar-compra-erp` (lo que se manda). Las decisiones de la pantalla viajan
// POR POSICIÓN, así que las dos tienen que ver exactamente la misma lista: de
// ahí la `firma`, que `cargar-compra-erp` compara antes de armar.

import { nombreLimpio } from "./loteVencimiento.ts";
import { expandirLotes } from "./lotesEnRenglon.ts";

export type ParteRegla = { product_id: number; unidades: number; porcentaje: number };
export type ReglaParticion = {
  llave: string; document_id: number | null; partes: ParteRegla[];
  descripcion?: string | null; precio?: number | string | null;
};
export type PackPorConfirmar = {
  partes: ParteRegla[]; cambios: ("codigo" | "descripcion" | "precio")[]; precio_antes: number | null;
  propuesta: ParteRegla[] | null;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const r6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** La de ESTA factura le gana a la que se recuerda; sin partes = se deja entero. */
export function reglaQueManda(reglas: ReglaParticion[], llave: string, documentId: number | null): ReglaParticion | null {
  const deLlave = reglas.filter((r) => r.llave === llave);
  return (documentId != null ? deLlave.find((r) => r.document_id === documentId) : null)
    ?? deLlave.find((r) => r.document_id == null) ?? null;
}

/** Diszasa manda «130170|7411200607136»: su código y el de barras. Null en otra forma. */
const codigoBase = (llave: string) => llave.match(/^(\d+)\|\d+$/)?.[1] ?? null;
const soloTexto = (t: unknown) => String(t ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");

/** «2PACK», «2 PACK», «2PK», «PACK»… en la descripción de Diszasa. `unidades`:
 *  cuántas trae si es un solo producto; null si son varios («A + B») o no lo dice. */
export function packEnLaDescripcion(descripcion: unknown): { unidades: number | null } | null {
  const t = String(descripcion ?? "");
  const m = t.match(/(?:^|\s)(\d{1,2})?\s*(?:PACK|PK)(?=\s|$)/i);
  if (!m) return null;
  const n = Number(m[1]);
  return { unidades: !t.includes("+") && n >= 2 ? n : null };
}

/** Las unidades que tocan por el precio nuevo: el pack de 6+6 a $44.07 que viene
 *  a $64.86 trae 9+9. Null si no da parejo o no cambia. */
function unidadesPorPrecio(partes: ParteRegla[], antes: number, ahora: number): ParteRegla[] | null {
  const k = ahora / antes;
  const nuevas = partes.map((p) => ({ ...p, unidades: Math.round(p.unidades * k) }));
  const parejo = nuevas.every((p, i) => p.unidades >= 1 && Math.abs(p.unidades - partes[i].unidades * k) <= 0.25);
  return parejo && nuevas.some((p, i) => p.unidades !== partes[i].unidades) ? nuevas : null;
}

/**
 * ¿La regla recordada vale para ESTE renglón, o hay que preguntar? (2026-12-04)
 * Sólo Diszasa: los packs de otros proveedores se venden enteros (Neurobion 3
 * Pack, Pedialyte). Le cambia el código de barras al mismo pack, y con el MISMO
 * código y la misma descripción lo mandó de 3+3, de 6+6 y de 9+9: ahí sólo el
 * precio lo delata. Con algo distinto no se separa solo: la pantalla pregunta y
 * la carga se frena. Un pack sin decidir (`nuevo`) también pregunta.
 * Null = no hay nada que preguntar.
 */
export function packPorConfirmar(
  it: any, llave: string, reglas: ReglaParticion[], documentId: number | null,
): { cambio: PackPorConfirmar } | { nuevo: { unidades: number | null } } | null {
  const base = codigoBase(llave);
  if (!base) return null;
  // Lo decidido para esta factura no se discute.
  if (documentId != null && reglas.some((r) => r.llave === llave && r.document_id === documentId)) return null;
  const generales = reglas.filter((r) => r.document_id == null);
  const exacta = generales.find((r) => r.llave === llave);
  const regla = exacta ?? generales.find((r) => codigoBase(r.llave) === base);
  const otraDescripcion = !!regla?.descripcion && soloTexto(regla.descripcion) !== soloTexto(it?.descripcion);
  // Sin regla, o «se vende así» de otra descripción: si es un pack, se pregunta.
  if (!regla?.partes?.length) {
    const pack = regla && !otraDescripcion ? null : packEnLaDescripcion(it?.descripcion);
    return pack ? { nuevo: pack } : null;
  }
  const antes = Number(regla.precio) > 0 ? Number(regla.precio) : null;
  const ahora = Number(it?.precioUni);
  const cambios: PackPorConfirmar["cambios"] = [];
  if (!exacta) cambios.push("codigo");
  if (otraDescripcion) cambios.push("descripcion");
  if (antes != null && Math.abs(ahora - antes) / antes > 0.05) cambios.push("precio");
  if (!cambios.length) return null;
  return { cambio: {
    partes: regla.partes, cambios, precio_antes: antes,
    propuesta: antes != null && cambios.includes("precio") ? unidadesPorPrecio(regla.partes, antes, ahora) : null,
  } };
}

/** Reparte un monto en centavos; el último se queda con el redondeo, para que
 *  la suma sea exactamente lo que cobró el proveedor. */
function repartirCentavos(monto: number, partes: ParteRegla[]): number[] {
  let queda = r2(monto);
  return partes.map((p, k) => {
    if (k === partes.length - 1) return r2(queda);
    const v = r2(monto * p.porcentaje / 100);
    queda = r2(queda - v);
    return v;
  });
}

export function partirRenglon(it: any, partes: ParteRegla[], llave: string): any[] {
  const cant = Number(it?.cantidad);
  const reparto = (campo: string) => repartirCentavos(Number(it?.[campo] ?? 0), partes);
  const gravada = reparto("ventaGravada"), exenta = reparto("ventaExenta"), noSuj = reparto("ventaNoSuj");
  const descu = reparto("montoDescu"), iva = reparto("ivaItem");
  return partes.map((p, k) => ({
    ...it,
    cantidad: r6(cant * p.unidades),
    precioUni: r6(Number(it?.precioUni ?? 0) * (p.porcentaje / 100) / p.unidades),
    ventaGravada: gravada[k], ventaExenta: exenta[k], ventaNoSuj: noSuj[k],
    montoDescu: descu[k], ivaItem: iva[k],
    _parte: { product_id: p.product_id, unidades: p.unidades, porcentaje: p.porcentaje, indice: k + 1, total: partes.length, llave, cantidad_factura: cant, precio_factura: Number(it?.precioUni ?? 0) },
  }));
}

/** Pura: `llaves[i]` es la llave del diccionario del renglón i. */
export function expandirRenglones(
  items: any[], llaves: (string | null)[], reglas: ReglaParticion[], documentId: number | null,
): { items: any[]; firma: string } {
  const salida: any[] = [];
  const aplicadas: string[] = [];
  items.forEach((it, i) => {
    const llave = llaves[i];
    const duda = llave && Number(it?.cantidad) > 0 ? packPorConfirmar(it, llave, reglas, documentId) : null;
    if (duda) { salida.push({ ...it, ...("nuevo" in duda ? { _packNuevo: duda.nuevo } : { _packPorConfirmar: duda.cambio }) }); return; }
    const regla = llave ? reglaQueManda(reglas, llave, documentId) : null;
    if (!regla?.partes?.length || !(Number(it?.cantidad) > 0)) { salida.push(it); return; }
    salida.push(...partirRenglon(it, regla.partes, llave!));
    aplicadas.push(`${i}:${llave}:${regla.partes.map((p) => `${p.product_id}x${p.unidades}@${p.porcentaje}`).join(",")}`);
  });
  return { items: salida, firma: aplicadas.join(";") };
}

/** Une dos firmas sin dejar un `;` colgando. */
const unirFirmas = (a: string, b: string) => [a, b].filter(Boolean).join("|");

/** Parte por lote (lo que dice el propio documento), lee las reglas del
 *  proveedor y expande. Sin nada que partir, devuelve lo mismo. */
export async function aplicarParticiones(
  admin: any, crudos: any[], emisorNit: string, documentId: number | null,
): Promise<{ items: any[]; firma: string }> {
  // Primero los lotes: sale del texto de la factura, así que es igual en las
  // dos funciones. Entra en la firma para que una pantalla abierta ANTES de
  // partirse no mande decisiones corridas de posición.
  const { items, firma: firmaLotes } = expandirLotes(crudos);
  const { data, error } = await admin.from("compra_renglon_particion")
    .select("llave, document_id, partes, descripcion, precio").eq("emisor_nit", emisorNit)
    .order("updated_at", { ascending: false });
  if (error) throw error;
  const reglas = (data ?? []) as ReglaParticion[];
  const hayPorNombre = reglas.some((r) => r.llave.startsWith("#"));
  const llaves = await Promise.all(items.map(async (it) => {
    const codigo = String(it?.codigo ?? "").trim();
    if (codigo) return codigo;
    if (!hayPorNombre) return null;
    const { data: k, error: e } = await admin.rpc("compra_llave_de_renglon", {
      p_codigo: null, p_texto: nombreLimpio(String(it?.descripcion ?? "")),
    });
    if (e) throw e;
    return (k ?? null) as string | null;
  }));
  const r = expandirRenglones(items, llaves, reglas, documentId);
  return { items: r.items, firma: unirFirmas(firmaLotes, r.firma) };
}
