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
//
// La edad la calcula la BASE, nunca el reloj del equipo (Revisión): con la hora
// atrasada, un ingreso ya terminado contaba como en curso durante todo el atraso.
const TOMADA_S = 3 * 60;
const ENTRE_DOS_S = 5;

/** @param {any} ultima `{ estado, hace_s }`, de `ingreso_en_curso_de_la_sala`. */
export function estaIngresando(ultima) {
    const hace = ultima?.hace_s;
    if (typeof hace !== 'number' || !Number.isFinite(hace)) return false;
    if (ultima.estado === 'recibiendo') return hace < TOMADA_S;
    if (ultima.estado === 'recibida') return hace < ENTRE_DOS_S;
    return false;
}
