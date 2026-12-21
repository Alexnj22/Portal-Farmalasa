// ¿El ingreso al inventario de una sala está corriendo AHORA? (2026-12-21)
//
// Andy, La Popular: confirmó 178 productos, y mientras entraban la tarjeta decía
// «sin ingresar» con su «Reintentar». Lo tocó tres veces. La tarjeta sólo sabía
// que estaba entrando en la pestaña que lo había mandado: desde otro equipo, o
// al recargar, no.
//
// La corrida toma los productos de a uno, así que alcanza con mirar el ÚLTIMO que
// se movió: si está «recibiendo», alguien lo tiene tomado; si acaba de quedar
// «recibida», la corrida está entre uno y el siguiente (medido: menos de 1 s).
//
// Los plazos importan. Una corrida que se corta deja su producto en «recibiendo»
// y sólo otro intento lo rescata: sin plazo, la tarjeta diría «Se está
// ingresando…» para siempre y escondería el único botón que lo arregla. Uno vivo
// tarda hasta unos 90 s.
const TOMADA_MS = 3 * 60_000;
const ENTRE_DOS_MS = 5_000;

/** @param {{ estado?: string, updated_at?: string } | null | undefined} ultima */
export function estaIngresando(ultima, ahora = Date.now()) {
    const cuando = Date.parse(ultima?.updated_at ?? '');
    if (!Number.isFinite(cuando)) return false;
    const hace = ahora - cuando;
    if (ultima.estado === 'recibiendo') return hace < TOMADA_MS;
    if (ultima.estado === 'recibida') return hace < ENTRE_DOS_MS;
    return false;
}
