/**
 * El costo CON IVA: lo único que se puede comparar con un precio de venta.
 *
 * El catálogo y las líneas de una compra con crédito fiscal guardan el costo
 * NETO; el Regular y las demás listas llevan IVA. Restarlos tal cual inflaba el
 * margen y dejaba pasar precios bajo el costo (corregido el 2026-12-29).
 *
 * Es el ÚNICO sitio del factor para el portal, la app y las funciones. Dos
 * casos no lo suman: el producto exento, y el costo que ya trae IVA porque se
 * compró con factura de consumidor final o a un sujeto excluido.
 */
export const TASA_IVA = 0.13;

/** «Margen bajo»: menos de este %, con el costo con IVA (usuario, 2026-12-29:
 *  «si. el 10 esta bien.»). El único sitio del número. */
export const MARGEN_BAJO = 10;

export const factorDeIva = ({ exento = false, ivaIncluido = false } = {}) => (exento || ivaIncluido ? 1 : 1 + TASA_IVA);

/** `null` si no hay costo: sin costo no hay margen que mostrar. */
export function costoConIva(costo, datos) {
    const c = Number(costo);
    return c > 0 ? c * factorDeIva(datos) : null;
}

/** ¿El costo de este documento ya trae IVA? Sólo el crédito fiscal lo separa. */
export const documentoConIvaIncluido = (tipoDoc) => !!tipoDoc && tipoDoc !== 'CCF';
