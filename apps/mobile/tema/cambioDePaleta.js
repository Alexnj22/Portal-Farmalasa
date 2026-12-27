// ¿Cambió la paleta del sistema entre dos lecturas (`{ light, dark }`)?
//
// Sólo se compara lo que ya se había leído. La paleta oscura no se lee mientras
// la app está en claro; compararla con «nada» daba un cambio que no existía y,
// la primera vez que la app volvía al frente, todas las pantallas abiertas se
// montaban de nuevo: el buscador dejaba de filtrar y lo escrito se perdía
// (visto el 2026-12-26).
export function cambioDePaleta(antes, ahora) {
  return ['light', 'dark'].some((k) => antes[k]
    && (antes[k].primary !== ahora[k]?.primary || antes[k].surface !== ahora[k]?.surface));
}
