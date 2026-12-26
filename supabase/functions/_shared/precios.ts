// Las listas de precio de un producto: cómo se calculan y qué no se permite.
//
// Decisiones del usuario (2026-12-07):
//   - Las listas NO son un porcentaje fijo para todo el catálogo: van por
//     LABORATORIO o por PRODUCTO. El del producto gana sobre el del
//     laboratorio; sin ninguno, la lista se escribe a mano.
//   - Ningún precio puede dejar pérdida: toda lista va en o sobre el costo.
//   - Los cambios los hacen directo el jefe de logística y la administración.
//
// Un solo lugar para la regla: la pantalla pide la vista previa al servidor
// (que usa este archivo) en vez de tener una copia en el navegador.
//
// El «Precio 7» queda fuera de la regla y de la validación: vale $0.01 en
// 6,648 de 6,848 presentaciones (medido el 2026-12-07) y no se sabe para qué
// se usa. Se conserva como esté hasta que el usuario lo defina.
//
// El «Premium» tampoco se revisa (2026-12-07): «en caja llega hasta Mayoreo
// Plus» y «no se usará en la 2.0». Está en $0 o bajo el costo en cientos de
// productos, y revisarlo impedía guardar cualquier cambio en esos productos.

export const LISTAS = ["vineta", "descuento_1", "vip", "clinica", "mayoreo", "premium", "precio_7"] as const;
export type Lista = typeof LISTAS[number];

/** Las que se calculan desde el Regular con un porcentaje. */
export const LISTAS_CON_REGLA = ["descuento_1", "vip", "clinica", "mayoreo", "premium"] as const;
export type ListaConRegla = typeof LISTAS_CON_REGLA[number];

/** Los nombres que ve el personal (los mismos de `src/utils/preciosDeProducto.js`). */
export const NOMBRE_LISTA: Record<Lista, string> = {
  vineta: "Regular",
  descuento_1: "Público",
  vip: "Preferente",
  clinica: "Mayoreo",
  mayoreo: "Mayoreo Plus",
  premium: "Premium",
  precio_7: "Precio 7",
};

/** Porcentaje DEBAJO del Regular para cada lista (15 = 15% menos). */
export type Regla = Partial<Record<ListaConRegla, number | null>>;

export type Precios = Record<Lista, number>;

export interface Presentacion {
  id_presentacion: number;
  descripcion: string;
  factor: number;
  costo: number;
  precios: Precios;
}

/** La regla que aplica: lista por lista, la del producto y si no, la del laboratorio. */
export function reglaEfectiva(deProducto: Regla | null, deLaboratorio: Regla | null): Regla {
  const r: Regla = {};
  for (const l of LISTAS_CON_REGLA) {
    const p = deProducto?.[l];
    const lab = deLaboratorio?.[l];
    r[l] = p != null ? p : lab != null ? lab : null;
  }
  return r;
}

const r2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;

/**
 * El precio de una lista con su porcentaje, redondeado COMO EL ERP: al centavo
 * y después hacia arriba al siguiente múltiplo de $0.05. Medido el 2026-12-07
 * en 9 fichas («Precios automáticos (base precio de viñeta)»), p. ej.
 * 43.48 − 18% = 35.6536 → 35.65 (al centavo primero; sin ese paso daría 35.70)
 * y 4.78 − 12% = 4.2064 → 4.25. Así lo que calcula el portal coincide con lo
 * que ya tiene el catálogo y no aparecen diferencias de centavos.
 */
export function precioConDescuento(regular: number, pct: number): number {
  const centavos = Math.round(r2(regular * (1 - pct / 100)) * 100);
  return Math.ceil(centavos / 5) * 5 / 100;
}

/**
 * Los porcentajes de la ficha del ERP (`desc1`…`desc5`) como regla. En el ERP
 * el 0 quiere decir «no calcular»: esa lista no tiene regla.
 */
export function reglaDesdeErp(descuentos: string[]): Regla {
  const r: Regla = {};
  LISTAS_CON_REGLA.forEach((l, i) => {
    const v = parseFloat(descuentos[i + 1] ?? "");
    r[l] = Number.isFinite(v) && v > 0 && v < 100 ? v : null;
  });
  return r;
}

export function validarRegla(r: Regla): string[] {
  const e: string[] = [];
  for (const l of LISTAS_CON_REGLA) {
    const v = r[l];
    if (v == null) continue;
    if (!Number.isFinite(v) || v < 0 || v >= 100) e.push(`${NOMBRE_LISTA[l]}: el porcentaje va de 0 a 99.99.`);
  }
  return e;
}

/**
 * Los 7 precios de una presentación con un Regular nuevo (o el mismo) y la
 * regla: cada lista con porcentaje se calcula; la que no tiene, queda como
 * estaba (o como la escribió quien edita, en `manuales`).
 */
export function calcularPrecios(
  regular: number,
  regla: Regla,
  actuales: Precios,
  manuales: Partial<Precios> = {},
): Precios {
  const out = { ...actuales, ...manuales, vineta: r2(regular) } as Precios;
  for (const l of LISTAS_CON_REGLA) {
    const pct = regla[l];
    if (pct != null) out[l] = precioConDescuento(regular, pct);
  }
  return out;
}

/**
 * El costo de cada presentación, completo para comparar. A la que no lo tiene se
 * le pone el que se conoce: el que se está escribiendo (`costoUnidad`) o el de
 * otra presentación del mismo producto, por su factor. Sin esto, un producto sin
 * costo en el catálogo dejaba guardar cualquier precio (Revisión, 2026-12-26).
 * El costo que ya tiene la presentación no se cambia.
 */
export function completarCostos<T extends { factor: number; costo: number }>(pres: T[], costoUnidad?: number | null): T[] {
  const otra = pres.find((p) => p.costo > 0 && p.factor > 0);
  const unidad = Number(costoUnidad) > 0 ? Number(costoUnidad) : otra ? otra.costo / otra.factor : 0;
  if (!(unidad > 0)) return pres;
  return pres.map((p) => (p.costo > 0 ? p : { ...p, costo: Math.round(unidad * (p.factor > 0 ? p.factor : 1) * 10000) / 10000 }));
}

export interface Hallazgo {
  id_presentacion: number;
  lista?: Lista;
  /** `bloquea`: no se guarda. `avisa`: se guarda, pero se muestra. */
  nivel: "bloquea" | "avisa";
  mensaje: string;
}

/** Margen bajo el que se avisa (sobre el precio de venta). */
export const MARGEN_MINIMO_AVISO = 0.10;

/**
 * Lo que no se permite y lo que conviene mirar en los precios de un producto.
 *   - bloquea: Regular en cero; una lista por debajo del costo (pérdida).
 *   - avisa:   margen menor al 10%; una presentación grande que sale más cara
 *              que comprar sus unidades sueltas.
 */
export function revisarPrecios(pres: Presentacion[]): Hallazgo[] {
  const h: Hallazgo[] = [];
  for (const p of pres) {
    if (!(p.precios.vineta > 0)) {
      h.push({ id_presentacion: p.id_presentacion, lista: "vineta", nivel: "bloquea", mensaje: `${p.descripcion}: el precio Regular no puede ir en cero.` });
      continue;
    }
    for (const l of LISTAS) {
      if (l === "precio_7" || l === "premium") continue;
      const v = p.precios[l];
      if (p.costo > 0 && v < p.costo - 0.000001) {
        h.push({
          id_presentacion: p.id_presentacion, lista: l, nivel: "bloquea",
          mensaje: `${p.descripcion}: ${NOMBRE_LISTA[l]} ($${v.toFixed(2)}) queda debajo del costo ($${p.costo.toFixed(2)}).`,
        });
      } else if (p.costo > 0 && v > 0 && (v - p.costo) / v < MARGEN_MINIMO_AVISO) {
        h.push({
          id_presentacion: p.id_presentacion, lista: l, nivel: "avisa",
          mensaje: `${p.descripcion}: ${NOMBRE_LISTA[l]} deja menos del 10% de margen.`,
        });
      }
    }
  }
  // La presentación grande contra la de una unidad del mismo producto.
  const unidad = pres.find((p) => p.factor === 1 && p.precios.vineta > 0);
  if (unidad) {
    for (const p of pres) {
      if (p.factor <= 1 || !(p.precios.vineta > 0)) continue;
      const sueltas = r2(unidad.precios.vineta * p.factor);
      if (p.precios.vineta > sueltas + 0.005) {
        h.push({
          id_presentacion: p.id_presentacion, lista: "vineta", nivel: "avisa",
          mensaje: `${p.descripcion} ($${p.precios.vineta.toFixed(2)}) sale más cara que ${p.factor} unidades sueltas ($${sueltas.toFixed(2)}).`,
        });
      }
    }
  }
  return h;
}

export const bloquea = (h: Hallazgo[]) => h.some((x) => x.nivel === "bloquea");
