// «Limpiar borde» del retoque de fotos (2026-12-08).
//
// Al quitar el fondo queda un halo: píxeles blancos o gris claro pegados al
// contorno (el resto del fondo, el reflejo bajo un tubo). Sobre cuadros casi no
// se nota; sobre negro se ve como un filo blanco mal cortado. Esto pela el
// contorno de afuera hacia adentro: en cada pasada, todo píxel visible que toca
// uno transparente y es claro y sin color se vuelve transparente. Un píxel con
// color (el verde de una caja, el texto) frena el pelado, así que el producto no
// se come; un empaque blanco pierde a lo sumo `pasadas` píxeles de filo.
//
// Recibe y modifica un ImageData ({ data, width, height }); devuelve cuántos
// píxeles quitó. Sin navegador: se prueba en tests/unit/limpiarBorde.test.js.

const CLARO = 200;      // canal mínimo para contar como blanco/gris claro
const SIN_COLOR = 28;   // máx − mín de los canales: por encima tiene color

export function limpiarBorde(imagen, { pasadas = 2 } = {}) {
    const { data, width: w, height: h } = imagen;
    let quitados = 0;
    for (let p = 0; p < pasadas; p++) {
        const borrar = [];
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = (y * w + x) * 4;
                if (data[i + 3] === 0) continue;
                const toca = x === 0 || y === 0 || x === w - 1 || y === h - 1
                    || data[i - 4 + 3] === 0 || data[i + 4 + 3] === 0
                    || data[i - w * 4 + 3] === 0 || data[i + w * 4 + 3] === 0;
                if (!toca) continue;
                const r = data[i], g = data[i + 1], b = data[i + 2];
                const min = Math.min(r, g, b), max = Math.max(r, g, b);
                // Semitransparente también cae: es el difuminado del halo.
                if ((min >= CLARO && max - min <= SIN_COLOR) || data[i + 3] < 96) borrar.push(i);
            }
        }
        if (!borrar.length) break;
        for (const i of borrar) data[i + 3] = 0;
        quitados += borrar.length;
    }
    return quitados;
}
