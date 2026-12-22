// La ficha COMPLETA de un producto en el ERP: editar cualquier dato, agregar u
// ocultar presentaciones y dar de alta un producto con todas sus
// presentaciones (2026-12-07, `docs/PLAN-FICHA-DE-PRODUCTO-2026-12-07.md`).
//
// Mismo principio que `erp-regulado.ts`, del que reusa el lector y el sobre:
//   - El ERP no tiene edición parcial: `process=edited` manda la ficha entera.
//     Se arma desde la ficha recién leída con sólo lo pedido cambiado.
//   - Después de escribir se RELEE y se compara campo por campo contra lo que
//     se quiso dejar. Cualquier diferencia lanza: es la señal de que el sobre
//     no reproduce bien el formulario, y seguir sería pisar datos.
//   - Nunca se BORRA una presentación (`borrar_presentacion` es permanente y
//     arrastra el historial): se oculta.

import { BASE, pedir } from "./erp-dte.ts";
import { EDITAR, type Ficha, leerFichaDe, sobreDeEdicion } from "./erp-regulado.ts";
import { codigoLimpio, gemelasVisibles, mismosPrecios } from "./presentacionRepetida.ts";

const AGREGAR = `${BASE}/agregar_producto.php`;
const REFERER = { extra: { Referer: `${BASE}/admin_producto.php` } };

export interface Opcion { value: string; label: string }

const des = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");

/** Las opciones de un <select> del formulario, sin «Seleccione». */
export function opcionesDe(html: string, id: string): Opcion[] {
  const m = new RegExp(`<select[^>]*\\bid=["']${id}["'][^>]*>([\\s\\S]*?)</select>`).exec(html);
  if (!m) return [];
  return [...m[1].matchAll(/<option[^>]*value=["']?([^"'>\s]*)["']?[^>]*>([^<]*)/g)]
    .map((o) => ({ value: o[1], label: des(o[2]).trim() }))
    .filter((o) => o.value !== "" && o.value !== "0" && !/^seleccione/i.test(o.label));
}

/** Los catálogos del formulario: proveedores, laboratorios, categorías y tipos de presentación. */
export async function opcionesDeFicha(cookie: string) {
  const html = await pedir(cookie, AGREGAR, undefined, REFERER);
  const r = {
    proveedores: opcionesDe(html, "proveedor"),
    laboratorios: opcionesDe(html, "id_laboratorio"),
    categorias: opcionesDe(html, "id_categoria"),
    presentaciones: opcionesDe(html, "id_presentacion"),
  };
  if (!r.laboratorios.length || !r.presentaciones.length) throw new Error("No se pudieron leer las listas del formulario de productos.");
  return r;
}

// ── Validación de lo que viaja en el sobre ─────────────────────────────────
// La lista de presentaciones va como texto separado por «,», «;» y «#»: un
// texto con esos caracteres corre las columnas y guarda otra cosa.

const PROHIBIDOS = /[,;#]/;
export function textoSeguro(campo: string, v: string, max = 120) {
  const t = String(v ?? "").trim();
  if (PROHIBIDOS.test(t)) throw new Error(`${campo}: no puede llevar «,», «;» ni «#».`);
  if (t.length > max) throw new Error(`${campo}: máximo ${max} caracteres.`);
  return t;
}
export function codigoSeguro(v: string) {
  const t = String(v ?? "").trim();
  if (t && !/^[0-9A-Za-z-]{4,30}$/.test(t)) throw new Error(`Código de barras inválido: «${t}».`);
  return t;
}

// ── Comparar lo que se quiso dejar con lo que quedó ────────────────────────

const n4 = (x: string) => { const v = parseFloat(x); return Number.isFinite(v) ? v.toFixed(4) : "0.0000"; };
const txt = (x: string) => String(x ?? "").replace(/\s+/g, " ").trim().toUpperCase();

/** La ficha en una forma comparable: números a 4 decimales, textos sin espacios de más. */
export function comparable(f: Ficha) {
  return JSON.stringify({
    nombre: txt(f.nombre), barcode: txt(f.barcode), marca: txt(f.marca), composicion: txt(f.composicion),
    proveedor: f.proveedor.value, categoria: f.categoria.value, laboratorio: f.laboratorio.value,
    exento: f.exento, perecedero: f.perecedero, activo: f.activo, decimal: f.decimal,
    regulado: f.regulado, antibiotico: f.antibiotico,
    descuentos: f.descuentos.map(n4),
    presentaciones: f.presentaciones.map((p) => ({
      exis: p.exis, id_prp: p.id_prp, id_pp: p.id_pp, des: txt(p.des), unidad: n4(p.unidad),
      costo: n4(p.costo), bar: txt(p.bar), precios: p.precios.map(n4), oculta: p.oculta,
    })),
  });
}

function diferencias(a: Ficha, b: Ficha): string[] {
  const x = JSON.parse(comparable(a)), y = JSON.parse(comparable(b));
  const out: string[] = [];
  for (const k of Object.keys(x)) if (JSON.stringify(x[k]) !== JSON.stringify(y[k])) out.push(k);
  return out;
}

/**
 * Cambia la ficha de un producto: `cambiar` recibe una copia de la ficha
 * recién leída y devuelve cómo tiene que quedar. Se escribe, se relee, y lo
 * releído tiene que ser IGUAL a lo pedido. Devuelve `{ antes, despues }`.
 */
export async function editarFicha(
  cookie: string, id: number, cambiar: (f: Ficha) => Ficha,
): Promise<{ antes: Ficha; despues: Ficha }> {
  const antes = await leerFichaDe(cookie, id);
  if (antes.conUbi) throw new Error(`Los datos del producto ${id} traen campos que el portal no conoce.`);
  if (!antes.presentaciones.length) throw new Error(`El producto ${id} no tiene presentaciones.`);
  const nueva = cambiar(structuredClone(antes));
  if (nueva.id !== antes.id) throw new Error("No se puede cambiar el número del producto.");
  if (nueva.presentaciones.length !== antes.presentaciones.length)
    throw new Error("Las presentaciones se agregan u ocultan aparte.");
  textoSeguro("Nombre", nueva.nombre); textoSeguro("Marca", nueva.marca, 60);
  codigoSeguro(nueva.barcode);
  nueva.presentaciones.forEach((p) => { textoSeguro("Descripción de la presentación", p.des, 40); codigoSeguro(p.bar); });
  if (nueva.nombre.trim().length < 4) throw new Error("El nombre es muy corto.");
  if (!nueva.laboratorio.value) throw new Error("Falta el laboratorio.");

  if (comparable(nueva) === comparable(antes)) return { antes, despues: antes };

  let resp = "";
  try {
    resp = await pedir(cookie, EDITAR, sobreDeEdicion(nueva, nueva.regulado), { ...REFERER, reintentos: 1 });
  } catch { /* se decide con la relectura */ }
  let j: { typeinfo?: string; msg?: string } | null = null;
  try { j = JSON.parse(resp); } catch { /* idem */ }

  const despues = await leerFichaDe(cookie, id);
  const dif = diferencias(nueva, despues);
  if (dif.length) {
    const que = dif.join(", ");
    throw new Error(`Los datos de ${antes.nombre} no quedaron como se pidió (${que}): ${(j?.msg ?? resp.slice(0, 160)) || "sin respuesta"}`);
  }
  return { antes, despues };
}

interface Tipo { erp_id: number; nombre_erp: string }

/**
 * Con qué número entra una presentación. La caja repite varios tipos con el mismo
 * nombre («UNIDAD» es 1, 102, 108 y 230): si el pedido ya está en uso, la segunda
 * toma otro del mismo nombre. Así el catálogo y los cambios de precio distinguen
 * las dos. `null` = no queda otro: el portal guarda una sola por número, así que
 * con el repetido una taparía a la otra. No se escribe.
 */
export function numeroLibre(idPp: number, usados: number[], tipos: Tipo[]): number | null {
  if (!usados.includes(idPp)) return idPp;
  const nombre = tipos.find((t) => t.erp_id === idPp)?.nombre_erp;
  return tipos.filter((t) => nombre && t.nombre_erp === nombre && !usados.includes(t.erp_id))
    .map((t) => t.erp_id).sort((a, b) => a - b)[0] ?? null;
}
const sinNumero = (nombre: string) => `Este producto no puede llevar otra presentación «${nombre}». Elige otro tipo o avisa a Soporte.`;

/**
 * Los números de las presentaciones de un producto nuevo, y lo que impide
 * crearlo: dos idénticas (tipo, unidades, código y precios) o un tipo sin otro
 * número libre.
 */
export function numerarAlta<T extends { idPp: number; unidades: number; barcode: string; precios: number[] }>(
  pres: T[], tipos: Tipo[],
): { presentaciones: T[]; problemas: string[] } {
  const usados: number[] = [], problemas: string[] = [];
  const nombreDe = (n: number) => tipos.find((t) => t.erp_id === n)?.nombre_erp ?? `#${n}`;
  const presentaciones = pres.map((p, i) => {
    if (pres.slice(0, i).some((x) => nombreDe(x.idPp) === nombreDe(p.idPp) && x.unidades === p.unidades
      && codigoLimpio(x.barcode) === codigoLimpio(p.barcode) && mismosPrecios(x.precios, p.precios)))
      problemas.push("Hay dos presentaciones iguales con los mismos precios.");
    const idPp = numeroLibre(p.idPp, usados, tipos);
    if (idPp == null) { problemas.push(sinNumero(nombreDe(p.idPp))); return p; }
    usados.push(idPp);
    return { ...p, idPp };
  });
  return { presentaciones, problemas: [...new Set(problemas)] };
}

/**
 * Agrega una presentación a un producto existente (`process=add_pre`), con
 * su costo y código. Los precios se ponen después con `fijarPreciosDeProducto`,
 * en la fila `idPrp` que devuelve. Un producto puede tener dos presentaciones
 * iguales con precios distintos (regla del usuario, 2026-12-22): sólo se niega
 * si `precios` y el código son los mismos que los de una que ya está.
 */
export async function agregarPresentacion(
  cookie: string, id: number,
  p: { idPp: number; descripcion: string; unidades: number; costo: number; barcode?: string },
  preciosDe: (f: Ficha) => number[],
  tipos: Tipo[] = [],
): Promise<{ ficha: Ficha; idPp: number; idPrp: string; precios: number[] }> {
  const antes = await leerFichaDe(cookie, id);
  const precios = preciosDe(antes);
  const bar = codigoSeguro(p.barcode ?? "");
  const nombreDe = (n: number) => tipos.find((t) => t.erp_id === n)?.nombre_erp ?? `#${n}`;
  const igual = antes.presentaciones.filter((x) => x.exis && nombreDe(Number(x.id_pp)) === nombreDe(p.idPp)
    && Number(x.unidad) === p.unidades && codigoLimpio(x.bar) === codigoLimpio(bar) && mismosPrecios(x.precios.slice(0, 6), precios.slice(0, 6)));
  if (igual.length && igual.every((x) => x.oculta))
    throw new Error(`${antes.nombre} ya tiene esa presentación con los mismos precios, pero está oculta. Muéstrala.`);
  if (igual.length)
    throw new Error(`${antes.nombre} ya tiene esa presentación con los mismos precios.`);
  const idPp = numeroLibre(p.idPp, antes.presentaciones.filter((x) => x.exis).map((x) => Number(x.id_pp)), tipos);
  if (idPp == null) throw new Error(sinNumero(nombreDe(p.idPp)));
  const des = textoSeguro("Descripción", p.descripcion, 40);
  if (!(p.unidades > 0) || !Number.isInteger(p.unidades)) throw new Error("Las unidades van en números enteros mayores que cero.");
  if (!(p.costo >= 0)) throw new Error("El costo no puede ser negativo.");

  let resp = "";
  try {
    resp = await pedir(cookie, EDITAR, new URLSearchParams({
      process: "add_pre", id_producto: String(id), presentacion: String(idPp),
      descripcion: des, unidad: String(p.unidades), costo: p.costo.toFixed(4), barcode: bar,
    }), { ...REFERER, reintentos: 1 });
  } catch { /* relectura */ }
  const despues = await leerFichaDe(cookie, id);
  const habia = new Set(antes.presentaciones.map((x) => x.id_prp));
  const nueva = despues.presentaciones.filter((x) => x.exis && Number(x.id_pp) === idPp && !habia.has(x.id_prp));
  if (nueva.length !== 1)
    throw new Error(`El sistema no agregó la presentación a ${antes.nombre}: ${resp.slice(0, 160) || "sin respuesta"}`);
  // Lo de antes, intacto.
  const sinLaNueva = { ...despues, presentaciones: despues.presentaciones.filter((x) => x !== nueva[0]) };
  if (comparable(sinLaNueva) !== comparable(antes))
    throw new Error(`Al agregar la presentación, los datos de ${antes.nombre} cambiaron en algo más.`);
  return { ficha: despues, idPp, idPrp: nueva[0].id_prp, precios };
}

/** Oculta (o vuelve a mostrar) una presentación. `idPrp` es la fila de la ficha.
 *  No deja mostrar una que tiene otra idéntica a la vista, precios incluidos. */
export async function ocultarPresentacion(cookie: string, id: number, idPrp: string, ocultar: boolean): Promise<Ficha> {
  const antes = await leerFichaDe(cookie, id);
  const k = antes.presentaciones.findIndex((x) => x.exis && x.id_prp === idPrp);
  if (k < 0) throw new Error("Esa presentación no está en los datos del producto.");
  if (antes.presentaciones[k].oculta === ocultar) return antes;
  if (ocultar && antes.presentaciones.filter((x) => x.exis && !x.oculta).length <= 1)
    throw new Error("No se puede ocultar la única presentación visible: el producto quedaría sin presentación.");
  if (!ocultar && gemelasVisibles(antes, idPrp).length)
    throw new Error(`${antes.nombre} ya tiene otra presentación igual a la vista. Oculta esa primero.`);
  await pedir(cookie, EDITAR, new URLSearchParams({ process: ocultar ? "deactive" : "active", id_pres: idPrp }),
    { ...REFERER, reintentos: 1 }).catch(() => "");
  const despues = await leerFichaDe(cookie, id);
  if (despues.presentaciones[k]?.oculta !== ocultar)
    throw new Error(`El sistema no ${ocultar ? "ocultó" : "mostró"} la presentación.`);
  return despues;
}

export interface PresentacionNueva {
  idPp: number; descripcion: string; unidades: number; costo: number; barcode: string;
  precios: number[]; // los 7, en el orden de la ficha
}

export interface ProductoNuevo {
  nombre: string; barcode: string; marca: string; composicion: string;
  proveedor: string; categoria: string; laboratorio: string;
  exento: boolean; perecedero: boolean; decimal: boolean; regulado: boolean; antibiotico: boolean;
  descuentos: (number | null)[]; // desc0…desc6
  presentaciones: PresentacionNueva[];
}

/** El sobre de alta (`process=insert`), igual al que arma `senddata()`. */
export function sobreDeAlta(n: ProductoNuevo): URLSearchParams {
  if (!n.presentaciones.length) throw new Error("Agrega al menos una presentación.");
  const vistas = new Set<number>();
  const lista = n.presentaciones.map((p) => {
    if (p.precios.length !== 7) throw new Error("Van los 7 precios.");
    // Dos del mismo tipo llevan números distintos: los pone `numerarAlta`.
    if (vistas.has(p.idPp)) throw new Error("Hay dos presentaciones con el mismo número de tipo.");
    vistas.add(p.idPp);
    if (!(p.unidades > 0) || !Number.isInteger(p.unidades)) throw new Error("Las unidades van en enteros mayores que cero.");
    return [p.idPp, textoSeguro("Descripción", p.descripcion, 40), p.unidades, 0, 0, p.costo.toFixed(4),
      codigoSeguro(p.barcode), p.precios.map((x) => `${(x ?? 0).toFixed(4)}#`).join("")].join(",") + ";";
  }).join("");
  const casilla = (b: boolean) => (b ? "1" : "undefined");
  const s = new URLSearchParams({
    process: "insert", id_producto: "0", barcode: codigoSeguro(n.barcode), descripcion: textoSeguro("Nombre", n.nombre),
    exento: casilla(n.exento), proveedor: n.proveedor, id_categoria: n.categoria,
    perecedero: casilla(n.perecedero), lista, marca: textoSeguro("Marca", n.marca, 60), minimo: "undefined",
    cuantos: String(n.presentaciones.length), estado: "undefined", decimals: casilla(n.decimal),
    composicion: String(n.composicion ?? "").trim(), id_laboratorio: n.laboratorio, json_arr: "[]",
    regulado: n.regulado ? "1" : "0", antibiotico: n.antibiotico ? "1" : "0",
  });
  for (let i = 0; i < 7; i++) s.append(`desc${i}`, String(n.descuentos[i] ?? 0));
  return s;
}

/**
 * Da de alta un producto con todas sus presentaciones y lo verifica releyendo.
 * Devuelve `{ id, ficha }`; si el ERP lo creó pero no cuadra, lanza con el
 * número para que quien llama lo deje anotado (no se vuelve a crear).
 */
export async function crearProductoCompleto(cookie: string, n: ProductoNuevo): Promise<{ id: number; ficha: Ficha }> {
  const sobre = sobreDeAlta(n);
  const texto = await pedir(cookie, AGREGAR, sobre, { extra: { Referer: AGREGAR }, reintentos: 1 });
  let j: { typeinfo?: string; msg?: string; id_producto?: string | number } | null = null;
  try { j = JSON.parse(texto); } catch { /* abajo */ }
  if (!j || String(j.typeinfo).toLowerCase() !== "success")
    throw new Error(`El sistema no creó el producto: ${(j?.msg ?? texto.slice(0, 200)) || "sin respuesta"}`);
  const id = Number(j.id_producto);
  if (!Number.isInteger(id) || id <= 0) throw new ErrorCreadoSinVerificar(0, `Sin número de producto: ${texto.slice(0, 200)}`);
  const ficha = await leerFichaDe(await Promise.resolve(cookie), id);
  const visibles = ficha.presentaciones.filter((p) => p.exis);
  if (txt(ficha.nombre) !== txt(n.nombre) || visibles.length !== n.presentaciones.length)
    throw new ErrorCreadoSinVerificar(id, "Se creó, pero los datos no coinciden con lo pedido.");
  return { id, ficha };
}

export class ErrorCreadoSinVerificar extends Error {
  constructor(readonly id: number, msg: string) { super(msg); }
}
