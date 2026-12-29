// Contar un producto en varias presentaciones a la vez (2026-12-28): «2 cajas y
// 3 blísteres del mismo lote» son dos líneas, cada una con su clave.
import { normalizar } from './busqueda';
import { pluralDePresentacion } from './conteoDeInventario';
import { formatQty } from './formatNumber';

const igual = (a, b) => normalizar(String(a ?? '').trim()) === normalizar(String(b ?? '').trim());

export const nombreDePresentacion = ({ presentacion, label, factor }) => {
    const n = String(presentacion ?? label ?? 'unidad').toLowerCase();
    return Number(factor) > 1 ? `${n} × ${factor}` : n;
};

/** «2 cajas × 100», «1 unidad». */
export const cantidadDePresentacion = (cantidad, p) => {
    if (Number(cantidad) === 1) return `1 ${nombreDePresentacion(p)}`;
    const n = pluralDePresentacion(p.presentacion ?? p.label);
    return `${formatQty(cantidad)} ${n}${Number(p.factor) > 1 ? ` × ${p.factor}` : ''}`;
};

/** «2 caja × 100 y 3 blíster × 10». */
export const textoDeLoContado = (lineas) => lineas.map((l) => `${l.cantidad} ${nombreDePresentacion(l)}`).join(' y ');

/** Cuántas unidades suman las cantidades escritas (`{ [value]: '2' }`). */
export const unidadesContadas = (presentaciones, cantidades) =>
    (presentaciones ?? []).reduce((s, p) => s + (Number(cantidades?.[p.value]) || 0) * Number(p.factor || 1), 0);

/** De la más grande a la más chica: así se cuenta un estante. */
export const deMayorAMenor = (presentaciones) => [...(presentaciones ?? [])].sort((a, b) => b.factor - a.factor);

/**
 * Una línea por presentación con cantidad. `base`: lo común (código, producto,
 * lote, vence…). `clave(value)`: la clave fija de esa presentación. La viñeta va
 * sólo en la suya (`precioDe`); los costos son por unidad y los lleva una sola.
 */
export function lineasPorPresentacion({ presentaciones, cantidades, clave, base, precioDe, vineta = null, costo = 0, costoNuestro = 0 }) {
    return (presentaciones ?? []).filter((p) => Number(cantidades?.[p.value]) > 0).map((p, i) => ({
        ...base, clave: clave(p.value), presentacion: p.label, factor: p.factor, cantidad: Number(cantidades[p.value]),
        vineta: p.value === precioDe ? vineta : null, costo: i ? 0 : costo, costoNuestro: i ? 0 : costoNuestro,
    }));
}

/** Las que ya se contaron en esta misma hoja con la misma presentación, lote y vencimiento. */
export const repetidasEnLaHoja = (lineas, contadas) => lineas.filter((l) => (contadas ?? []).some((c) =>
    igual(c.presentacion, l.presentacion) && Number(c.factor) === Number(l.factor) && igual(c.lote, l.lote) && (c.vence ?? null) === (l.vence ?? null)));

/** No tiene presentación de una unidad: lo suelto no se puede contar. */
export const sinUnidadSuelta = (presentaciones) => !!presentaciones?.length && !presentaciones.some((p) => Number(p.factor) === 1);
