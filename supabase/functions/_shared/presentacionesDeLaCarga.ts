// Una presentación por precio al cargar una compra: junta los datos, aplica lo
// que decide `elegirPresentacion` y, al mandar, crea o muestra la presentación.
// Sale junto con `presentacionDeLaCompra.ts` cuando se venda sólo desde el portal.
import type { Decision, LineaSobre, Problema } from "./compraSobre.ts";
import { agregarPresentacion, numeroLibre, ocultarPresentacion } from "./erp-ficha.ts";
import { fijarPreciosDeProducto } from "./erp-regulado.ts";
import { guardarCopiaDeFicha } from "./ficha-copia.ts";
import { LISTAS } from "./precios.ts";
import type { PreciosTrasCompra } from "./preciosDeCompra.ts";
import { elegirPresentacion, ID_NUEVA, type LoteEnExistencia } from "./presentacionDeLaCompra.ts";

/** Los lotes con existencia de un producto, leídos una vez por factura. */
export function lectorDeLotes(admin: any) {
  const memoria = new Map<number, LoteEnExistencia[] | null>();
  return async (id: number) => {
    if (!memoria.has(id)) {
      const { data, error } = await admin.rpc("lotes_en_existencia_json", { p_product_ids: [id] });
      if (error) console.error("[presentacionesDeLaCarga] lotes en existencia:", error.message);
      memoria.set(id, error ? null : (data ?? []) as LoteEnExistencia[]);
    }
    return memoria.get(id)!;
  };
}

type DecisionDeProducto = Extract<Decision, { tipo: "producto" }>;

/** Junta los datos de `elegirPresentacion` y aplica lo que diga al renglón. */
export async function presentacionPara(
  admin: any, dec: DecisionDeProducto, linea: LineaSobre, dijo: { presentacion?: string | null; quedan?: Record<string, boolean> | null } | null,
  lotesDe: (id: number) => Promise<LoteEnExistencia[] | null>,
): Promise<{ dec: DecisionDeProducto; eleccion: Record<string, unknown> | null; problema?: string }> {
  const p = dec.producto, unidad = Number(linea.unidad), base = p.presentaciones.find((x) => x.id === linea.id_presentacion);
  if (!base) return { dec, eleccion: null };
  const vineta = Number(dec.venta) > 0 ? Math.round(Number(dec.venta) * 100) / 100 : null;
  const visibles = p.presentaciones.filter((x) => x.unidad === unidad);
  // Lo común: no trae precio nuevo y hay una sola. No se lee nada.
  if (visibles.length === 1 && (vineta == null || Math.abs(vineta - base.precio) < 0.005)) return { dec, eleccion: null };
  const cambia = vineta != null && !visibles.some((x) => Math.abs(x.precio - vineta) < 0.005);
  let ocultas: { id: string; unidad: number; precio: number; oculta: true }[] = [];
  const ajenas = new Set<string>();
  if (cambia) {
    // Con el precio fijo de una promoción no se reparte nada: decide la promoción.
    const { data: fijo, error: eF } = await admin.rpc("promocion_precio_fijo_vigente", { p_product_id: p.id });
    if (eF) throw eF;
    if (fijo != null) return { dec, eleccion: null };
    const { data, error } = await admin.from("producto_presentaciones").select("id_prp, unidades, codigo, precios, oculta")
      .eq("product_id", p.id).eq("unidades", unidad).eq("en_sistema", true).limit(200);
    if (error) throw error;
    const deBase = (data ?? []).find((x: any) => String(x.id_prp) === base.id), codigo = deBase?.codigo ?? null;
    // Sólo las de su mismo código de barras: otra puede ser otro empaque.
    if (deBase) for (const x of data ?? []) if ((x.codigo ?? null) !== codigo) ajenas.add(String(x.id_prp));
    ocultas = (data ?? []).filter((x: any) => x.oculta && (x.codigo ?? null) === codigo)
      .map((x: any) => ({ id: String(x.id_prp), unidad, precio: Number(x.precios?.[0]) || 0, oculta: true as const }));
  }
  const e = elegirPresentacion({
    candidatas: [...visibles.map((c) => ({ ...c, ajena: ajenas.has(c.id) })), ...ocultas], base: base.id, vineta, pedida: dijo?.presentacion == null ? null : String(dijo.presentacion), quedan: dijo?.quedan ?? null,
    lotes: vineta == null ? [] : await lotesDe(p.id),
  });
  // Una visible sin precio (la caja la creó y no le quedaron, o nunca los tuvo)
  // pide los siete antes de mandar: si no, vendería con cuatro precios en $0.
  const sinPrecio = vineta != null && visibles.some((c) => c.id === e.id && !(c.precio > 0));
  const preparar = e.como === "crea" ? "crear" : e.como === "muestra" ? "mostrar" : sinPrecio ? "precios" : null;
  const modelo = sinPrecio ? visibles.find((c) => c.precio > 0 && !ajenas.has(c.id)) ?? base : base;
  const eleccion = { como: e.como, motivo: e.motivo, opciones: e.opciones, pregunta: e.pregunta ?? null, base: modelo.id, preparar };
  if (e.id == null) return { dec, eleccion, problema: e.motivo };
  // Lo que entra ya cuenta para los renglones que siguen de este producto.
  if (vineta != null) (await lotesDe(p.id))?.push({ existencia: Number(linea.cant) * unidad, vineta, vineta_unidades: unidad, vineta_confirmada: true });
  const producto = preparar ? { ...p, presentaciones: [...p.presentaciones.filter((c) => c.id !== e.id), { ...modelo, id: e.id }] } : p;
  return { dec: { ...dec, producto, presentacion: e.id }, eleccion };
}

/** Dos renglones no pueden dejarle dos Regular a la misma presentación. */
export function unSoloRegular(detalle: any[], erroneo: number): Problema[] {
  const visto = new Map<string, number>(), salida: Problema[] = [];
  for (const x of detalle) {
    const l = x?.linea;
    if (l?.bandera !== "PRODUCTO" || l.id_presentacion === ID_NUEVA || Number(l.id_producto) === erroneo) continue;
    const k = `${l.id_producto}|${l.id_presentacion}`, v = Number(l.venta), antes = visto.get(k);
    if (antes == null) visto.set(k, v);
    else if (Math.abs(antes - v) >= 0.005) {
      salida.push({ renglon: x.renglon, texto: `«${x.descripcion}» entra dos veces en la misma presentación con distinto Regular ($${antes.toFixed(2)} y $${v.toFixed(2)}). Escribe el Regular en los dos o elige otra presentación.` });
    }
  }
  return salida;
}

export interface PorPreparar {
  accion: "crear" | "mostrar" | "precios"; product_id: number; id_prp: string; tipo: number; descripcion: string;
  unidades: number; costo: number; codigo: string; regular: number; precios: number[];
}

/** Lo que hay que crear o mostrar antes de mandar, con sus siete precios. */
export async function presentacionesPorPreparar(admin: any, detalle: any[], precios: PreciosTrasCompra[]): Promise<{ preparar: PorPreparar[]; problemas: Problema[] }> {
  const preparar: PorPreparar[] = [], problemas: Problema[] = [];
  const pide = detalle.filter((x) => x?.linea && x.eleccion?.preparar);
  if (!pide.length) return { preparar, problemas };
  const ids = [...new Set(pide.map((x) => Number(x.linea.id_producto)))];
  const [filas, tipos] = await Promise.all([
    admin.from("producto_presentaciones").select("product_id, id_prp, tipo_erp, descripcion, unidades, codigo, precios").in("product_id", ids).eq("en_sistema", true).limit(900),
    admin.from("presentacion_tipo_erp").select("erp_id, nombre_erp").limit(900),
  ]);
  for (const r of [filas, tipos]) if (r.error) throw r.error;
  for (const x of pide) {
    const id = Number(x.linea.id_producto), regular = Number(x.linea.venta), unidades = Number(x.linea.unidad), accion = x.eleccion.preparar;
    if (preparar.some((q) => q.product_id === id && q.unidades === unidades && q.regular === regular)) continue;
    const suyas = (filas.data ?? []).filter((f: any) => f.product_id === id);
    const de = suyas.find((f: any) => String(f.id_prp) === x.eleccion.base);
    const calc = precios.find((q) => q.product_id === id)?.presentaciones.find((q) => q.nueva && q.regular === regular && q.factor === unidades);
    const falla = (texto: string) => problemas.push({ renglon: x.renglon, texto: `«${x.descripcion}»: ${texto}` });
    if (!de || !calc) { falla("no se pudieron leer sus presentaciones. Revisa la carga de nuevo."); continue; }
    let tipo = Number(de.tipo_erp);
    if (accion === "crear") {
      const ya = [...suyas.map((f: any) => Number(f.tipo_erp)), ...preparar.filter((q) => q.product_id === id && q.accion === "crear").map((q) => q.tipo)];
      const libre = numeroLibre(Number(de.tipo_erp), ya, tipos.data ?? []);
      if (libre == null) { falla("ya no admite otra presentación de este tipo. Elige una de las que tiene."); continue; }
      tipo = libre;
    }
    const lista = new Map(calc.precios.map((q) => [q.lista as string, q.despues]));
    preparar.push({
      accion, product_id: id, id_prp: x.linea.id_presentacion, tipo, descripcion: String(de.descripcion ?? ""),
      unidades, costo: Number(x.linea.compra) || 0, codigo: String(de.codigo ?? ""), regular,
      // Premium y Precio 7 no se usan: van como en la de su tamaño.
      precios: LISTAS.map((l, k) => l === "vineta" ? regular : lista.get(l) ?? (Number(de.precios?.[k]) || 0)),
    });
  }
  return { preparar, problemas };
}

/** Crea o muestra cada presentación y pone su número en la línea, el reparto y el registro. */
export async function prepararPresentaciones(admin: any, x: { cookie: string; sobre: Record<string, unknown>; revision: any; lineas: LineaSobre[] }) {
  const { data: tipos, error } = await admin.from("presentacion_tipo_erp").select("erp_id, nombre_erp").limit(900);
  if (error) throw new Error(error.message);
  for (const p of x.revision.preparar as PorPreparar[]) {
    let idPp = p.tipo, idPrp = p.id_prp;
    if (p.accion !== "crear") {
      // Con «precios» ya está a la vista: sólo se lee.
      const f = await ocultarPresentacion(x.cookie, p.product_id, idPrp, false);
      idPp = Number(f.presentaciones.find((q) => q.id_prp === idPrp)?.id_pp);
    } else {
      const r = await agregarPresentacion(x.cookie, p.product_id, {
        idPp: p.tipo, descripcion: p.descripcion, unidades: p.unidades, costo: p.costo, barcode: p.codigo,
      }, () => p.precios, tipos ?? []);
      idPp = r.idPp; idPrp = r.idPrp;
    }
    const copiar = (ficha: Awaited<ReturnType<typeof fijarPreciosDeProducto>>) => guardarCopiaDeFicha(admin, ficha)
      .catch((e) => console.error("[presentacionesDeLaCarga] copia de la presentación:", e?.message ?? e));
    const ponerPrecios = () => fijarPreciosDeProducto(x.cookie, p.product_id, [{ idPp, idPrp, precios: p.precios }]);
    try {
      await copiar(await ponerPrecios().catch(ponerPrecios));
    } catch (e) {
      // A la vista y sin sus precios se vendería mal: se oculta, y la copia
      // guarda que existe para que el reintento la muestre en vez de crear otra.
      if (p.accion !== "precios") {
        await ocultarPresentacion(x.cookie, p.product_id, idPrp, true).then(copiar)
          .catch((e2) => console.error("[presentacionesDeLaCarga] quedó a la vista y sin precios:", p.product_id, idPrp, e2?.message ?? e2));
      }
      throw e;
    }
    if (idPrp === p.id_prp) continue;
    const suya = (l: any, producto: unknown, unidad: unknown) => l?.id_presentacion === p.id_prp && Number(producto) === p.product_id
      && Number(unidad) === p.unidades && Math.abs(Number(l.venta) - p.regular) < 0.005;
    const lineas = JSON.parse(String(x.sobre.json_arr)) as LineaSobre[];
    for (const l of [...lineas, ...x.lineas, ...(x.revision.renglones ?? []).map((q: any) => q.linea)]) {
      if (l && suya(l, l.id_producto, l.unidad)) l.id_presentacion = idPrp;
    }
    for (const l of x.revision.reparto ?? []) if (suya(l, l.erp_product_id, l.unidad)) l.id_presentacion = idPrp;
    x.sobre.json_arr = JSON.stringify(lineas);
    p.id_prp = idPrp;
  }
}

/** Ninguna línea puede salir con el número de mentira. */
export const quedaSinNumero = (sobre: Record<string, unknown>) =>
  (JSON.parse(String(sobre.json_arr ?? "[]")) as LineaSobre[]).some((l) => l.id_presentacion === ID_NUEVA);
