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

/**
 * Cuánto halo tiene la foto, de 0 a 1: la fracción del contorno visible que es
 * clara Y bastante más clara que lo que tiene justo adentro. Así el filo de una
 * caja blanca no cuenta (adentro también es blanco) y un filo blanco alrededor
 * de algo con color sí. Sin transparencia (un JPG con el fondo pegado) vale 1.
 * Medido el 2026-12-08 sobre 1,298 fotos: mediana 0.05; arriba de 0.5 todas
 * tenían un filo blanco a la vista. Lo usa la revisión para ordenar.
 */
const VISIBLE = 160;    // alfa desde el que un píxel cuenta como contorno
const MAS_CLARO = 30;   // cuánto más claro que su interior para ser halo

function erosionar(m, w, h) {
    const r = new Uint8Array(m.length);
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const p = y * w + x;
            r[p] = m[p] & m[p - 1] & m[p + 1] & m[p - w] & m[p + w];
        }
    }
    return r;
}

export function medirHalo({ data, width: w, height: h }) {
    const n = w * h;
    const m = new Uint8Array(n);
    const lum = new Float32Array(n);
    let alguno = false;
    for (let p = 0; p < n; p++) {
        const i = p * 4;
        m[p] = data[i + 3] >= VISIBLE ? 1 : 0;
        if (!m[p]) alguno = true;
        lum[p] = (data[i] + data[i + 1] + data[i + 2]) / 3;
    }
    if (!alguno) return 1;
    const e1 = erosionar(m, w, h);
    let dentro = e1;
    for (let k = 0; k < 3; k++) dentro = erosionar(dentro, w, h);
    // Sumas acumuladas para el promedio del interior en una ventana de 9×9.
    const W = w + 1;
    const sl = new Float64Array(W * (h + 1));
    const sc = new Float64Array(W * (h + 1));
    for (let y = 0; y < h; y++) {
        let fl = 0, fc = 0;
        for (let x = 0; x < w; x++) {
            const p = y * w + x;
            if (dentro[p]) { fl += lum[p]; fc++; }
            sl[(y + 1) * W + x + 1] = sl[y * W + x + 1] + fl;
            sc[(y + 1) * W + x + 1] = sc[y * W + x + 1] + fc;
        }
    }
    const R = 4;
    let validos = 0, halo = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const p = y * w + x;
            if (!m[p] || e1[p]) continue;
            const x0 = Math.max(0, x - R), x1 = Math.min(w, x + R + 1);
            const y0 = Math.max(0, y - R), y1 = Math.min(h, y + R + 1);
            const c = sc[y1 * W + x1] - sc[y0 * W + x1] - sc[y1 * W + x0] + sc[y0 * W + x0];
            if (c < 2) continue;
            const s = sl[y1 * W + x1] - sl[y0 * W + x1] - sl[y1 * W + x0] + sl[y0 * W + x0];
            validos++;
            const i = p * 4;
            if (Math.min(data[i], data[i + 1], data[i + 2]) >= CLARO && lum[p] - s / c > MAS_CLARO) halo++;
        }
    }
    return validos ? halo / validos : 0;
}
