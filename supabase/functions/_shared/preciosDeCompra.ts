// Cómo quedan los precios de un producto cuando una compra le cambia el Regular
// (usuario, 2026-12-22). La compra sólo escribe el Regular de la presentación
// que entra: los otros precios se quedaban en el viejo (Ultra Doceplex, 11-dic)
// y Vantal spray llegó a venderse bajo el costo.
//
// Cada presentación se calcula sobre SU Regular con el porcentaje guardado. Lo
// que esta función devuelve es lo que se muestra en la revisión y lo que después
// se manda a la caja: una sola cuenta.

import { NOMBRE_LISTA, precioConDescuento, type Lista, type Presentacion, type Regla } from "./precios.ts";

/** Los cuatro que se venden además del Regular. El Premium no se usa en caja. */
export const LISTAS_DE_VENTA = ["descuento_1", "vip", "clinica", "mayoreo"] as const;

export interface ProductoDeCompra {
  product_id: number;
  nombre: string;
  presentaciones: Presentacion[];
  regla: Regla;
  /** Presentaciones que esta compra crea o vuelve a mostrar: se escriben enteras, no por la cola. */
  nuevas?: Set<number>;
  /** Precio fijo de una promoción. */
  fijo?: boolean;
  /** Los Regular que trae la compra. */
  regulares: Map<number, number>;
  /** El costo de UNA unidad en esta compra. */
  costoUnidad: number | null;
}

export interface CambioDeLista { id_presentacion: number; lista: Lista; antes: number; despues: number }

interface PrecioDeLista {
  lista: Lista; nombre: string; antes: number; despues: number;
  porcentaje: number | null; motivo: null | "sin_porcentaje" | "bajo_costo";
}

export interface PreciosTrasCompra {
  product_id: number;
  nombre: string;
  estado: "recalcula" | "sin_cambios" | "sin_porcentaje" | "promocion";
  presentaciones: {
    id_presentacion: number; descripcion: string; factor: number;
    regular_antes: number; regular: number; precios: PrecioDeLista[]; nueva?: boolean;
  }[];
  cambios: CambioDeLista[];
  avisos: string[];
}

const r2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;
const dinero = (n: number) => `$${n.toFixed(2)}`;
const distinto = (a: number, b: number) => Math.abs(a - b) > 0.00005;

export function preciosTrasCompra(p: ProductoDeCompra): PreciosTrasCompra {
  const congelado = p.fijo ? "promocion" : null;
  const conRegla = LISTAS_DE_VENTA.some((l) => p.regla[l] != null);
  const cambios: CambioDeLista[] = [];
  const avisos: string[] = [];

  // La que comparte tamaño con la que entra conserva los suyos: de ese precio
  // todavía queda producto, o nadie dijo que cambiara.
  const entran = new Set(p.presentaciones.filter((x) => p.regulares.has(x.id_presentacion)).map((x) => x.factor));
  const quieta = (x: { id_presentacion: number; factor: number }) => entran.has(x.factor) && !p.regulares.has(x.id_presentacion);

  const presentaciones = p.presentaciones.map((x) => {
    const regular = r2(p.regulares.get(x.id_presentacion) ?? x.precios.vineta);
    const costo = p.costoUnidad != null ? p.costoUnidad * (x.factor || 1) : x.costo;
    const precios = LISTAS_DE_VENTA.map((lista): PrecioDeLista => {
      const antes = p.nuevas?.has(x.id_presentacion) ? Math.min(regular, x.precios[lista]) : x.precios[lista], porcentaje = p.regla[lista] ?? null;
      const fila: PrecioDeLista = { lista, nombre: NOMBRE_LISTA[lista], antes, despues: antes, porcentaje, motivo: null };
      if (congelado || quieta(x)) return fila;
      if (porcentaje == null) return { ...fila, motivo: "sin_porcentaje" };
      // El redondeo a 5 centavos sube: nunca por encima del Regular.
      const nuevo = Math.min(regular, precioConDescuento(regular, porcentaje));
      if (costo > 0 && nuevo < costo - 0.000001) {
        avisos.push(`${x.descripcion}: ${NOMBRE_LISTA[lista]} quedaría en ${dinero(nuevo)}, bajo el costo de ${dinero(costo)}. No se cambia.`);
        return { ...fila, motivo: "bajo_costo" };
      }
      if (distinto(antes, nuevo)) cambios.push({ id_presentacion: x.id_presentacion, lista, antes, despues: nuevo });
      return { ...fila, despues: nuevo };
    });
    return { id_presentacion: x.id_presentacion, descripcion: x.descripcion, factor: x.factor, regular_antes: x.precios.vineta, regular, precios, ...(p.nuevas?.has(x.id_presentacion) ? { nueva: true } : {}) };
  });

  if (congelado === "promocion") avisos.push("Tiene el precio fijo de una promoción. Los otros precios no cambian.");
  else if (!conRegla) avisos.push("No tiene porcentajes guardados. Los otros precios se quedan como están: revísalos en Productos.");
  else {
    const faltan = LISTAS_DE_VENTA.filter((l) => p.regla[l] == null).map((l) => NOMBRE_LISTA[l]);
    if (faltan.length) avisos.push(`Sin porcentaje guardado en ${faltan.join(", ")}. Se queda como está.`);
  }

  return {
    product_id: p.product_id, nombre: p.nombre,
    estado: congelado ?? (!conRegla ? "sin_porcentaje" : cambios.length ? "recalcula" : "sin_cambios"),
    presentaciones, cambios, avisos,
  };
}
