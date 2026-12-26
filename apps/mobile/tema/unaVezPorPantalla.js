// Dice si es la primera vez que se ve esta `navigation`.
//
// Se anota aparte y no como una propiedad de ella: la de una pantalla anidada
// copia las propiedades de la de afuera, así que las pestañas aparecían como ya
// atendidas y su lupa nunca recibía el color (visto el 2026-12-26: negra sobre
// negro al pasar a oscuro con la app abierta).
export function unaVezPorPantalla() {
  const vistas = new WeakSet();
  return (navigation) => {
    if (!navigation || vistas.has(navigation)) return false;
    vistas.add(navigation);
    return true;
  };
}
