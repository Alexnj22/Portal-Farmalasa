// Qué tarjetas lleva el carrusel de la Tienda (2026-12-21): primero los banners
// del portal y después las ofertas que no tengan ya el suyo. Antes era uno u
// otro, y un solo banner vigente escondía todas las demás ofertas. Sin imports:
// lo prueba tests/unit/promosTienda.test.js.
const MAX_OFERTAS = 8;

/**
 * `banners`: lo que contesta `banners` (null mientras no llega).
 * `ofertas`: lo que contesta `ofertas`/`ofertas_publicas`.
 */
export function tarjetasDePromos(banners, ofertas) {
  const conBanner = new Set((banners ?? []).filter((b) => b.oferta_id).map((b) => String(b.oferta_id)));
  return [
    ...(banners ?? []).map((b) => ({
      clave: `banner-${b.id}`, titulo: b.titulo, imagen: b.imagen, imagen_clave: b.imagen_clave,
      etiqueta: null, mostrarTitulo: b.titulo_visible === true, esArteDeOferta: false,
      destino: b.oferta_id ? `/oferta/${b.oferta_id}` : b.enlace,
    })),
    ...(ofertas ?? []).filter((o) => o.disponible !== false && !conBanner.has(String(o.id))).slice(0, MAX_OFERTAS)
      .map((o) => ({
        clave: `oferta-${o.id}`, titulo: o.titulo, imagen: o.imagen, imagen_clave: o.imagen_clave, acento: o.acento,
        // El arte de una oferta ya dice el nombre, el 2x1 y el precio: el título
        // encima tapaba la caja. Sólo va cuando no hay imagen.
        etiqueta: o.etiqueta, mostrarTitulo: !o.imagen, esArteDeOferta: !!o.imagen,
        destino: `/oferta/${o.id}`,
      })),
  ];
}
