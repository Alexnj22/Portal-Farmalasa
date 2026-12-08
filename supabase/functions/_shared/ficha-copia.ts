// La copia de una ficha en el portal: lo que la copia del catálogo no trae
// (`producto_ficha`: marca, uso, exento, fracción, proveedor) y cada
// presentación con SU clave (`producto_presentaciones`, vía
// `guardar_copia_presentaciones`, que escribe sólo lo que cambió).
// La usan `ficha-producto` (cada vez que lee o escribe) y `leer-fichas-productos`.

import type { ClienteAdmin } from "./security.ts";
import type { Ficha } from "./erp-regulado.ts";

const n = (s: string) => {
  const x = Number(String(s ?? "").replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(x) ? x : null;
};

export function presentacionesDeFicha(f: Ficha) {
  return f.presentaciones.filter((p) => p.exis && /^\d+$/.test(p.id_prp) && p.id_prp !== "0").map((p) => ({
    id_prp: p.id_prp, id_presentacion: Number(p.id_pp), descripcion: p.des.trim(),
    unidades: n(p.unidad) ?? 1, costo: n(p.costo), barcode: p.bar.trim(),
    precios: p.precios.map((x) => n(x) ?? 0), oculta: p.oculta,
  }));
}

/** Guarda la copia. Lanza si la base rechaza: quien llama decide si eso frena. */
export async function guardarCopiaDeFicha(admin: ClienteAdmin, f: Ficha): Promise<number> {
  const { error: e1 } = await admin.from("producto_ficha").upsert({
    product_id: f.id, marca: f.marca || null, composicion: f.composicion || null, exento: f.exento,
    venta_decimal: f.decimal, proveedor_erp: f.proveedor.value || null, proveedor_nombre: f.proveedor.label || null,
    categoria_erp: f.categoria.value || null, leido_el: new Date().toISOString(),
  });
  if (e1) throw new Error(`producto_ficha: ${e1.message}`);
  const { data, error: e2 } = await admin.rpc("guardar_copia_presentaciones", {
    p_product_id: f.id, p_filas: presentacionesDeFicha(f),
  });
  if (e2) throw new Error(`producto_presentaciones: ${e2.message}`);
  return Number(data ?? 0);
}
