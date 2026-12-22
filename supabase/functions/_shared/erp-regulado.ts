// La casilla «regulado» (lleva lote) de la ficha de un producto en el sistema.
//
// Traducción de `scripts/erp/regulado-masivo.mjs`, que es el original y donde
// está explicado el porqué de cada campo. Lo esencial:
//
// - El sistema NO tiene un «cambiar sólo regulado»: `senddata()` de
//   `funciones_producto.js` manda la ficha COMPLETA (presentaciones con sus 7
//   precios y costo, descuentos, proveedor, categoría, casillas). Así que se
//   arma el mismo sobre desde la ficha recién leída, con un solo cambio.
// - Después de guardar se RELEE y se compara campo por campo contra la foto de
//   antes. Una diferencia que no sea `regulado` lanza: es la señal de que el
//   sobre no reproduce bien el formulario, y seguir sería pisar precios.
//
// Si se cambia el sobre acá, cambiarlo también en el script (y al revés).

import { BASE, pedir } from "./erp-dte.ts";

export const EDITAR = `${BASE}/editar_producto.php`;

const des = (s: string | null | undefined) => String(s ?? "")
  .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
const attr = (tag: string, nombre: string) => {
  const m = new RegExp(`\\b${nombre}=(["'])([\\s\\S]*?)\\1`).exec(tag);
  return m ? des(m[2]) : null;
};
const inputPorId = (html: string, id: string) =>
  new RegExp(`<input\\b[^>]*\\bid=["']${id}["'][^>]*>`).exec(html)?.[0] ?? null;
const valor = (html: string, id: string) => attr(inputPorId(html, id) ?? "", "value") ?? "";
const marcado = (html: string, id: string) => /\bchecked\b/.test(inputPorId(html, id) ?? "");
function seleccion(html: string, id: string) {
  const m = new RegExp(`<select[^>]*\\bid=["']${id}["'][^>]*>([\\s\\S]*?)</select>`).exec(html);
  if (!m) return { value: "", label: "" };
  const o = /<option[^>]*value=["']?([^"'>\s]*)["']?[^>]*\bselected\b[^>]*>([^<]*)/.exec(m[1]);
  // Sin `selected`, jQuery `.val()` devuelve la PRIMERA opción.
  const p = o ?? /<option[^>]*value=["']?([^"'>\s]*)["']?[^>]*>([^<]*)/.exec(m[1]);
  return p ? { value: p[1], label: des(p[2]).trim() } : { value: "", label: "" };
}
const celda = (fila: string, clase: string) => {
  const m = new RegExp(`<td[^>]*class=['"][^'"]*\\b${clase}\\b[^'"]*['"][^>]*>([\\s\\S]*?)</td>`).exec(fila);
  return m ? des(m[1]) : "";
};

export interface Ficha {
  id: number;
  nombre: string; barcode: string; marca: string; composicion: string;
  proveedor: { value: string; label: string };
  categoria: { value: string; label: string };
  laboratorio: { value: string; label: string };
  exento: boolean; perecedero: boolean; activo: boolean; decimal: boolean;
  regulado: boolean; antibiotico: boolean;
  presentaciones: {
    exis: boolean; id_prp: string; id_pp: string; des: string; unidad: string;
    costo: string; bar: string; precios: string[]; oculta: boolean;
  }[];
  descuentos: string[];
  conUbi: boolean;
}

export function leerFicha(id: number, html: string): Ficha {
  if (!inputPorId(html, "descripcion")) throw new Error(`No se pudieron leer los datos del producto ${id}.`);
  const idEnFicha = valor(html, "id_producto").trim();
  if (idEnFicha !== String(id)) throw new Error(`Se pidió el producto ${id} y llegó el ${idEnFicha}.`);

  const tabla = /id=["']presentacion_table["'][^>]*>([\s\S]*?)<\/tbody>/.exec(html)?.[1] ?? "";
  const presentaciones = tabla.split(/<tr\b/i).slice(1).map((tr) => {
    const fila = "<tr" + tr;
    return {
      exis: /^<tr[^>]*class=['"]exis['"]/.test(fila),
      id_prp: attr(/<input[^>]*class=['"]id_pres_prod['"][^>]*>/.exec(fila)?.[0] ?? "", "value") ?? "0",
      id_pp: attr(/<input[^>]*class=['"]presentacion['"][^>]*>/.exec(fila)?.[0] ?? "", "value") ?? "",
      des: celda(fila, "descripcion_p"),
      unidad: celda(fila, "unidad_p"),
      costo: celda(fila, "costo"),
      bar: celda(fila, "bar"),
      precios: [0, 1, 2, 3, 4, 5, 6].map((k) => celda(fila, `precio${k}`)),
      oculta: /fa-eye-slash/.test(fila),
    };
  });
  const descuentos = [0, 1, 2, 3, 4, 5, 6].map((k) =>
    attr(new RegExp(`<input[^>]*class=["'][^"']*\\bdesc${k}\\b[^"']*["'][^>]*>`).exec(html)?.[0] ?? "", "value") ?? "0");
  const comp = /<textarea[^>]*\bid=["']composicion["'][^>]*>([\s\S]*?)<\/textarea>/.exec(html)?.[1] ?? "";
  const conUbi = /\bid=["']ubi["']/.test(html) || /\bid=["']minimo["']/.test(html);

  return {
    id, nombre: valor(html, "descripcion"), barcode: valor(html, "barcode"), marca: valor(html, "marca"),
    composicion: des(comp),
    proveedor: seleccion(html, "proveedor"), categoria: seleccion(html, "id_categoria"),
    laboratorio: seleccion(html, "id_laboratorio"),
    exento: marcado(html, "exento"), perecedero: marcado(html, "perecedero"), activo: marcado(html, "activo"),
    decimal: marcado(html, "decimal"), regulado: marcado(html, "regulado"), antibiotico: marcado(html, "antibiotico"),
    presentaciones, descuentos, conUbi,
  };
}

/** El mismo sobre que arma `senddata()` con process=edited. */
export function sobreDeEdicion(f: Ficha, regulado: boolean): URLSearchParams {
  const casilla = (b: boolean) => (b ? "1" : "undefined");
  const num = (t: string) => (Number.isNaN(parseFloat(t)) ? 0 : t);
  const lista = f.presentaciones.map((p) =>
    [p.id_pp, p.des, p.unidad, 0, p.exis ? p.id_prp : 0, p.costo, p.bar,
      p.precios.map((x) => `${num(x)}#`).join("")].join(",") + ";").join("");
  const s = new URLSearchParams({
    process: "edited", id_producto: String(f.id), barcode: f.barcode, descripcion: f.nombre,
    exento: casilla(f.exento), proveedor: f.proveedor.value, id_categoria: f.categoria.value,
    perecedero: casilla(f.perecedero), lista,
    marca: f.marca, minimo: "undefined", cuantos: String(f.presentaciones.length),
    estado: f.activo ? "1" : "0", decimals: casilla(f.decimal), composicion: f.composicion,
    id_laboratorio: f.laboratorio.value, json_arr: "[]",
    regulado: regulado ? "1" : "0", antibiotico: f.antibiotico ? "1" : "0",
  });
  f.descuentos.forEach((d, i) => s.append(`desc${i}`, String(Number.isNaN(parseFloat(d)) ? 0 : parseFloat(d))));
  return s;
}

/** Todo lo que NO debe cambiar al tocar la casilla, en texto comparable. */
const huella = (f: Ficha) => JSON.stringify({ ...f, regulado: undefined });

export async function leerFichaDe(
  cookie: string, id: number, opts: { timeoutMs?: number; reintentos?: number } = {},
): Promise<Ficha> {
  return leerFicha(id, await pedir(cookie, `${EDITAR}?id_producto=${id}`, undefined,
    { ...opts, extra: { Referer: `${BASE}/admin_producto.php` } }));
}

/**
 * Pone «regulado» en `valor` y lo VERIFICA releyendo la ficha. Lanza si el
 * sistema no lo aceptó o si la ficha quedó distinta en otra cosa. Devuelve la
 * ficha de antes (para poder restaurarla con la misma huella).
 */
export async function cambiarRegulado(cookie: string, id: number, valor: boolean): Promise<Ficha> {
  const antes = await leerFichaDe(cookie, id);
  if (antes.regulado === valor) return antes;
  if (antes.conUbi) throw new Error(`Los datos del producto ${id} traen campos que el portal no conoce.`);
  if (!antes.presentaciones.length) throw new Error(`El producto ${id} no tiene presentaciones.`);

  let resp = "";
  try {
    // Una escritura: un solo intento. Si la conexión se cae, se averigua releyendo.
    resp = await pedir(cookie, EDITAR, sobreDeEdicion(antes, valor),
      { extra: { Referer: `${BASE}/admin_producto.php` }, reintentos: 1 });
  } catch { /* se decide abajo con la relectura */ }
  let j: { typeinfo?: string; msg?: string } | null = null;
  try { j = JSON.parse(resp); } catch { /* idem */ }

  const despues = await leerFichaDe(cookie, id);
  if (despues.regulado !== valor)
    throw new Error(`El sistema no cambió el control de lote de ${antes.nombre}: ${(j?.msg ?? resp.slice(0, 160)) || "sin respuesta"}`);
  if (huella(despues) !== huella(antes))
    throw new Error(`Los datos de ${antes.nombre} quedaron distintos al cambiar el control de lote.`);
  return antes;
}

/**
 * Pone el COSTO de una presentación que hoy no tiene (2026-11-16).
 *
 * Nació con MINART AM (id 5312): el producto se creó con costo 0 y el sistema
 * rechaza cualquier carga a costo cero («El costo para el producto ID '5312'
 * no es válido»), así que la solicitud no se podía aprobar desde el portal.
 *
 * Mismo sobre y misma verificación que `cambiarRegulado`, con dos frenos
 * propios:
 *  - **Sólo llena un costo vacío.** Si la presentación ya tiene costo > 0 se
 *    niega: corregir un costo existente es una decisión de precios, no un
 *    trámite para destrabar una carga.
 *  - Los precios NO se tocan. Los «precios automáticos» de la ficha los
 *    recalcula el navegador del sistema, no el servidor
 *    (`reference_precios_automaticos_del_erp`): mandar los mismos precios con
 *    otro costo deja los precios como estaban. La huella lo comprueba.
 */
export async function fijarCosto(cookie: string, id: number, idPrp: string, costo: number): Promise<Ficha> {
  if (!(costo > 0)) throw new Error("El costo tiene que ser mayor que cero.");
  const antes = await leerFichaDe(cookie, id);
  if (antes.conUbi) throw new Error(`Los datos del producto ${id} traen campos que el portal no conoce.`);
  const k = antes.presentaciones.findIndex((p) => p.exis && p.id_prp === idPrp);
  if (k < 0) throw new Error(`La presentación ${idPrp} no está en los datos de ${antes.nombre}.`);
  const actual = parseFloat(antes.presentaciones[k].costo);
  if (actual > 0)
    throw new Error(`${antes.nombre} ya tiene costo (${antes.presentaciones[k].costo}); no se cambia desde aquí.`);

  const texto = costo.toFixed(4);
  const nueva: Ficha = {
    ...antes,
    presentaciones: antes.presentaciones.map((p, i) => (i === k ? { ...p, costo: texto } : p)),
  };

  let resp = "";
  try {
    resp = await pedir(cookie, EDITAR, sobreDeEdicion(nueva, antes.regulado),
      { extra: { Referer: `${BASE}/admin_producto.php` }, reintentos: 1 });
  } catch { /* se decide abajo con la relectura */ }
  let j: { typeinfo?: string; msg?: string } | null = null;
  try { j = JSON.parse(resp); } catch { /* idem */ }

  const despues = await leerFichaDe(cookie, id);
  const quedo = despues.presentaciones.find((p) => p.id_prp === idPrp);
  if (!quedo || Math.abs(parseFloat(quedo.costo) - costo) > 0.00005)
    throw new Error(`El sistema no guardó el costo de ${antes.nombre}: ${(j?.msg ?? resp.slice(0, 160)) || "sin respuesta"}`);
  // Todo lo demás, idéntico: la ficha releída con el costo de antes en esa
  // presentación tiene que dar la misma huella que la de antes.
  const sinCosto = (f: Ficha) => JSON.stringify({
    ...f, presentaciones: f.presentaciones.map((p) => (p.id_prp === idPrp ? { ...p, costo: "" } : p)),
  });
  if (sinCosto(despues) !== sinCosto(antes))
    throw new Error(`Los datos de ${antes.nombre} quedaron distintos en algo más que el costo.`);
  return despues;
}

/**
 * Habilita un producto deshabilitado (casilla «activo» de la ficha), y lo
 * VERIFICA releyendo (2026-11-16). Para destrabar una carga pendiente: el
 * sistema contesta «no pertenece a ningún producto» a todo lo deshabilitado.
 * Sólo habilita; nunca deshabilita. Lo demás de la ficha queda idéntico.
 */
export async function habilitarProducto(cookie: string, id: number): Promise<Ficha> {
  const antes = await leerFichaDe(cookie, id);
  if (antes.activo) return antes;
  if (antes.conUbi) throw new Error(`Los datos del producto ${id} traen campos que el portal no conoce.`);
  if (!antes.presentaciones.length) throw new Error(`El producto ${id} no tiene presentaciones.`);

  let resp = "";
  try {
    resp = await pedir(cookie, EDITAR, sobreDeEdicion({ ...antes, activo: true }, antes.regulado),
      { extra: { Referer: `${BASE}/admin_producto.php` }, reintentos: 1 });
  } catch { /* se decide abajo con la relectura */ }
  let j: { typeinfo?: string; msg?: string } | null = null;
  try { j = JSON.parse(resp); } catch { /* idem */ }

  const despues = await leerFichaDe(cookie, id);
  if (!despues.activo)
    throw new Error(`El sistema no habilitó ${antes.nombre}: ${(j?.msg ?? resp.slice(0, 160)) || "sin respuesta"}`);
  const sinActivo = (f: Ficha) => JSON.stringify({ ...f, activo: undefined });
  if (sinActivo(despues) !== sinActivo(antes))
    throw new Error(`Los datos de ${antes.nombre} quedaron distintos en algo más que la habilitación.`);
  return despues;
}

/**
 * Pone la VIÑETA (precio0) de una presentación y lo VERIFICA releyendo
 * (2026-11-16). Para los cobros con monto de la preventa (COMISIONES POR
 * SERVICIO DE CORRESPONSAL): el monto del mes es su precio. Mismo sobre y
 * misma verificación que `fijarCosto`: todo lo demás tiene que quedar igual.
 * Los otros precios no se recalculan (los «precios automáticos» los hace el
 * navegador del sistema, no el servidor).
 */
export async function fijarVineta(
  cookie: string, id: number, idPrp: string, precio: number, opc: { aunqueSeaIgual?: boolean } = {},
): Promise<Ficha> {
  if (!(precio > 0) || precio > 99999.99) throw new Error("El monto va de $0.01 a $99,999.99.");
  const antes = await leerFichaDe(cookie, id);
  if (antes.conUbi) throw new Error(`Los datos del producto ${id} traen campos que el portal no conoce.`);
  const k = antes.presentaciones.findIndex((p) => p.exis && p.id_prp === idPrp);
  if (k < 0) throw new Error(`La presentación ${idPrp} no está en los datos de ${antes.nombre}.`);
  if (antes.presentaciones[k].oculta) throw new Error(`La presentación de ${antes.nombre} está oculta.`);
  // Igual que ya está: no se escribe. `aunqueSeaIgual` manda el sobre igual —
  // es la prueba de que el sobre reproduce la ficha sin cambiar nada.
  if (!opc.aunqueSeaIgual && Math.abs(parseFloat(antes.presentaciones[k].precios[0]) - precio) < 0.00005) return antes;

  const texto = precio.toFixed(4);
  const nueva: Ficha = {
    ...antes,
    presentaciones: antes.presentaciones.map((p, i) =>
      (i === k ? { ...p, precios: p.precios.map((x, j) => (j === 0 ? texto : x)) } : p)),
  };

  let resp = "";
  try {
    resp = await pedir(cookie, EDITAR, sobreDeEdicion(nueva, antes.regulado),
      { extra: { Referer: `${BASE}/admin_producto.php` }, reintentos: 1 });
  } catch { /* se decide abajo con la relectura */ }
  let j: { typeinfo?: string; msg?: string } | null = null;
  try { j = JSON.parse(resp); } catch { /* idem */ }

  const despues = await leerFichaDe(cookie, id);
  const quedo = despues.presentaciones.find((p) => p.id_prp === idPrp);
  if (!quedo || Math.abs(parseFloat(quedo.precios[0]) - precio) > 0.00005)
    throw new Error(`El sistema no guardó el precio de ${antes.nombre}: ${(j?.msg ?? resp.slice(0, 160)) || "sin respuesta"}`);
  const sinVineta = (f: Ficha) => JSON.stringify({
    ...f, presentaciones: f.presentaciones.map((p) => (p.id_prp === idPrp ? { ...p, precios: ["", ...p.precios.slice(1)] } : p)),
  });
  if (sinVineta(despues) !== sinVineta(antes))
    throw new Error(`Los datos de ${antes.nombre} quedaron distintos en algo más que el precio.`);
  return despues;
}

/** Un cambio de precios de una presentación. `antes` son los precios que tenía
 *  cuando se pidió: hacen falta sólo si hay más de una visible del mismo tipo. */
export interface CambioDePrecios { idPp: number; precios: (number | null)[]; antes?: (number | null)[]; /** La fila exacta de la ficha, si se conoce. */ idPrp?: string }

/**
 * A qué filas de la ficha va un cambio (2026-12-21). Las OCULTAS no cuentan: con
 * una repetida ya oculta, el cambio fallaba igual (PANADOL SINUSITIS).
 *
 * Con una sola visible de ese tipo, va a ésa. Con varias, a las que hoy tienen
 * el precio que el cambio dice que tenían, en TODAS las listas que cambia: así
 * BUSCAPINA (dos códigos de barras, el mismo precio) cambia en las dos, y de dos
 * cajas con precios distintos cambia sólo la que se quiso cambiar. Sólo si
 * ninguna tiene el de antes vale la que ya quedó con el precio nuevo: es el
 * reintento de una escritura que sí entró. Si no calza ninguna, lanza y no se
 * escribe nada.
 */
export function filasDelCambio(f: Ficha, c: CambioDePrecios): number[] {
  const visibles = f.presentaciones.map((p, i) => ({ p, i }))
    .filter(({ p }) => p.exis && !p.oculta && Number(p.id_pp) === c.idPp);
  if (!visibles.length)
    throw new Error(`${f.nombre}: la presentación ${c.idPp} no está visible en los datos del producto.`);
  if (c.idPrp != null) {
    const esa = visibles.find(({ p }) => p.id_prp === c.idPrp);
    if (!esa) throw new Error(`${f.nombre}: esa presentación no está visible en los datos del producto.`);
    return [esa.i];
  }
  if (visibles.length === 1) return [visibles[0].i];

  const igual = (texto: string, v: number | null | undefined) =>
    v != null && Math.abs(parseFloat(texto) - v) < 0.005;
  const cambia = c.precios.flatMap((v, k) => (v == null ? [] : [k]));
  const conElDeAntes = !cambia.length ? [] : visibles.filter(({ p }) =>
    cambia.every((k) => igual(p.precios[k], c.antes?.[k])));
  const calzan = conElDeAntes.length || !cambia.length ? conElDeAntes : visibles.filter(({ p }) =>
    cambia.every((k) => igual(p.precios[k], c.antes?.[k]) || igual(p.precios[k], c.precios[k])));
  if (!calzan.length)
    throw new Error(`${f.nombre}: hay ${visibles.length} presentaciones visibles del mismo tipo y ninguna tiene el precio que se iba a cambiar. No se cambió nada.`);
  return calzan.map(({ i }) => i);
}

/**
 * Pone los precios de UNA O VARIAS presentaciones de un producto en una sola
 * escritura, y lo VERIFICA releyendo (2026-12-07, precios desde el portal).
 *
 * `idPp` es la presentación del catálogo (`product_precios.id_presentacion`),
 * no la fila de la ficha: qué filas son lo decide `filasDelCambio`. `precios` va en
 * el orden de la ficha (precio0…precio6 = Regular, Público, Preferente,
 * Mayoreo, Mayoreo Plus, Premium, Precio 7); un `null` deja ese precio como
 * está. Mismo sobre y misma verificación que `fijarVineta`: todo lo que no se
 * pidió cambiar tiene que quedar idéntico, o lanza.
 *
 * `descuentos` (opcional, 7 valores en el orden `desc0`…`desc6`) son los % de
 * «Precios automáticos» de la ficha; `null` deja el que tiene. Se escriben para
 * que el ERP y el portal digan lo mismo: el ERP no recalcula nada al guardar
 * (lo hace su navegador), así que mandarlos no mueve ningún precio.
 */
export async function fijarPreciosDeProducto(
  cookie: string, id: number,
  cambios: CambioDePrecios[],
  descuentos: (number | null)[] = [],
): Promise<Ficha> {
  const tocaDescuentos = descuentos.some((d) => d != null);
  if (!cambios.length && !tocaDescuentos) throw new Error("No hay precios que cambiar.");
  for (const d of descuentos)
    if (d != null && (!(d >= 0) || d >= 100)) throw new Error(`Descuento fuera de rango: ${d}.`);
  const antes = await leerFichaDe(cookie, id);
  if (antes.conUbi) throw new Error(`Los datos del producto ${id} traen campos que el portal no conoce.`);

  const filas = new Map<number, number>();   // índice de la fila → índice del cambio
  cambios.forEach((c, ci) => {
    if (c.precios.length !== 7) throw new Error("Van los 7 precios (null = sin cambio).");
    for (const v of c.precios)
      if (v != null && (!(v >= 0) || v > 99999.99)) throw new Error(`Precio fuera de rango: ${v}.`);
    for (const i of filasDelCambio(antes, c)) filas.set(i, ci);
  });

  const nueva: Ficha = {
    ...antes,
    presentaciones: antes.presentaciones.map((p, i) => {
      const ci = filas.get(i);
      if (ci === undefined) return p;
      return { ...p, precios: p.precios.map((x, j) => (cambios[ci].precios[j] == null ? x : cambios[ci].precios[j]!.toFixed(4))) };
    }),
    descuentos: antes.descuentos.map((x, k) => (descuentos[k] == null ? x : String(descuentos[k]))),
  };

  let resp = "";
  try {
    resp = await pedir(cookie, EDITAR, sobreDeEdicion(nueva, antes.regulado),
      { extra: { Referer: `${BASE}/admin_producto.php` }, reintentos: 1 });
  } catch { /* se decide abajo con la relectura */ }
  let j: { typeinfo?: string; msg?: string } | null = null;
  try { j = JSON.parse(resp); } catch { /* idem */ }

  const despues = await leerFichaDe(cookie, id);
  for (const [i, ci] of filas) {
    const quedo = despues.presentaciones[i];
    cambios[ci].precios.forEach((v, k) => {
      if (v != null && (!quedo || Math.abs(parseFloat(quedo.precios[k]) - v) > 0.00005))
        throw new Error(`El sistema no guardó los precios de ${antes.nombre}: ${(j?.msg ?? resp.slice(0, 160)) || "sin respuesta"}`);
    });
  }
  descuentos.forEach((d, k) => {
    if (d != null && Math.abs(parseFloat(despues.descuentos[k]) - d) > 0.00005)
      throw new Error(`El sistema no guardó los descuentos de ${antes.nombre}: ${(j?.msg ?? resp.slice(0, 160)) || "sin respuesta"}`);
  });
  const sinLosPedidos = (f: Ficha) => JSON.stringify({
    ...f,
    descuentos: f.descuentos.map((x, k) => (descuentos[k] == null ? x : "")),
    presentaciones: f.presentaciones.map((p, i) => {
      const ci = filas.get(i);
      return ci === undefined ? p : { ...p, precios: p.precios.map((x, k) => (cambios[ci].precios[k] == null ? x : "")) };
    }),
  });
  if (sinLosPedidos(despues) !== sinLosPedidos(antes))
    throw new Error(`Los datos de ${antes.nombre} quedaron distintos en algo más que los precios.`);
  return despues;
}
