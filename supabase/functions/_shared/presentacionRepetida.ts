// Cuándo dos presentaciones de un producto son la MISMA: el mismo número de
// tipo, las mismas unidades, el mismo código de barras y TODOS los precios
// iguales, las dos visibles.
//
// Un producto con dos precios de venta tiene dos presentaciones, y es lo normal
// (regla del usuario, 2026-12-22): PANADOL SINUSITIS tiene dos cajas de 24 con
// precios distintos y las dos se venden. No se avisa, no se frena ni se oculta.

import type { Ficha } from "./erp-regulado.ts";

type Pres = Ficha["presentaciones"][number];

const unidades = (p: Pres) => Number(String(p.unidad ?? "").replace(/[^0-9.]/g, "")) || 0;
/** «7410031493116.00» es el mismo código mal escrito; «0» es no tener. */
export const codigoLimpio = (bar: unknown) => { const b = String(bar ?? "").trim().replace(/\.0+$/, ""); return b === "0" ? "" : b; };
const codigo = (p: Pres) => codigoLimpio(p.bar);

/** Los 7, con sus cuatro decimales. Un precio que no se pudo leer nunca es igual. */
export const mismosPrecios = (a: (string | number)[], b: (string | number)[]) =>
  a.length > 0 && a.length === b.length && a.every((x, k) => Math.abs(parseFloat(String(x)) - parseFloat(String(b[k]))) < 0.00005);

export const sonLaMisma = (a: Pres, b: Pres) =>
  a.id_pp === b.id_pp && unidades(a) === unidades(b) && codigo(a) === codigo(b) && mismosPrecios(a.precios, b.precios);

/** Las otras visibles que son la misma que `idPrp`. */
export function gemelasVisibles(f: Ficha, idPrp: string): Pres[] {
  const esta = f.presentaciones.find((p) => p.exis && p.id_prp === idPrp);
  return esta ? f.presentaciones.filter((p) => p !== esta && p.exis && !p.oculta && sonLaMisma(p, esta)) : [];
}

/** ¿Tiene la ficha alguna repetida visible? Devuelve una por grupo. */
export function repetidasVisibles(f: Ficha): Pres[] {
  const visibles = f.presentaciones.filter((p) => p.exis && !p.oculta);
  return visibles.filter((p, i) =>
    visibles.findIndex((x) => sonLaMisma(x, p)) === i && visibles.some((x, j) => j > i && sonLaMisma(x, p)));
}

const LISTAS = ["vineta", "descuento_1", "vip", "clinica", "mayoreo", "premium", "precio_7"];

export interface Candidata { product_id: number; nombre: string; tipo: number; unidades: number; cuantas: number }

/**
 * Lo que el catálogo deja sospechar: el mismo número de tipo, las mismas
 * unidades y los mismos precios, más de una vez y activas. El catálogo no trae el código de barras,
 * así que cada sospecha se confirma leyendo la ficha.
 */
export function sospechosasDelCatalogo(
  // deno-lint-ignore no-explicit-any
  productos: any[],
): Candidata[] {
  const out: Candidata[] = [];
  for (const p of productos) {
    if (p?.activo === false) continue;
    const grupos = new Map<string, Candidata>();
    for (const x of p?.presentaciones ?? []) {
      if (x?.activo === false) continue;
      const precios = x.lista_precios?.[0]?.precios?.[0] ?? {};
      const k = [x.id_presentacion, Number(x.factor), ...LISTAS.map((l) => Number(precios[l] ?? NaN).toFixed(4))].join("|");
      const g = grupos.get(k);
      if (g) g.cuantas++;
      else grupos.set(k, { product_id: Number(p.id), nombre: String(p.nombre ?? ""), tipo: Number(x.id_presentacion), unidades: Number(x.factor), cuantas: 1 });
    }
    out.push(...[...grupos.values()].filter((g) => g.cuantas > 1));
  }
  return out;
}

/** La marca de una sospecha ya revisada. Una tercera repetida cambia `cuantas`. */
export const marcaDe = (c: Candidata) => `${c.product_id}:${c.tipo}:${c.unidades}:${c.cuantas}`;
