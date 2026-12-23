/**
 * Una letra sola contesta; una que llega dentro de una ráfaga, no. Un lector de
 * códigos escribe todo en milésimas: sin esto, un lote con «S» o «N» contestaría
 * una pregunta sin que nadie lo decida.
 * Devuelve la función que recibe cada tecla; llama a `alElegir(tecla)` cuando
 * pasó `espera` sin otra tecla antes ni después.
 */
export function teclaSuelta(teclas, alElegir, espera = 150) {
    let ultima = -Infinity, reloj = null;
    return (tecla, ahora = Date.now()) => {
        const enRafaga = ahora - ultima < espera;
        ultima = ahora;
        clearTimeout(reloj);
        const k = String(tecla).toLowerCase();
        if (enRafaga || !teclas.includes(k)) return;
        reloj = setTimeout(() => alElegir(k), espera);
    };
}
