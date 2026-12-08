// Fondo blanco liso: la mitad de las fotos del catálogo son cajas sobre blanco
// (2026-12-08). El modelo de quitar fondo se equivoca justo ahí: confunde la
// caja blanca con el fondo y la muerde. El lote del 2026-12-07 lo resolvió
// quitando sólo el blanco CONECTADO al borde, que nunca toca el interior del
// producto. El editor combina las dos cosas: un píxel se queda si el modelo lo
// ve como producto O si no es blanco pegado al borde. Medido el 2026-12-08
// con 12 cajas blancas y el modelo completo: solo, el modelo deja las cajas
// semitransparentes (se ven grises sobre negro); combinado, quedan enteras. Lo que sobra de halo lo
// pela «Limpiar borde».
//
// Sin navegador: reciben un ImageData ({ data, width, height }).

const BLANCO = 240;   // canal mínimo para contar como fondo blanco

const TOLERANCIA = 60;   // suma de diferencias por canal para «es del color del fondo»

/**
 * El color del fondo (mediana del contorno) y si es liso: ≥ 85% del contorno a
 * menos de `TOLERANCIA` de ese color. Sirve igual para blanco, gris o negro
 * (2026-12-08: una caja de Fixim sobre gris claro salía cortada, porque el
 * fondo liso se borraba por color, sin el modelo, y el lado blanco de la caja
 * caía con el fondo).
 */
export function fondoDelBorde({ data, width: w, height: h }) {
    const idx = [];
    for (let x = 0; x < w; x++) idx.push(x * 4, ((h - 1) * w + x) * 4);
    for (let y = 1; y < h - 1; y++) idx.push(y * w * 4, (y * w + w - 1) * 4);
    const med = (k) => { const v = idx.map((i) => data[i + k]).sort((a, b) => a - b); return v[v.length >> 1]; };
    const color = [med(0), med(1), med(2)];
    let cerca = 0;
    for (const i of idx) {
        if (data[i + 3] > 0 && Math.abs(data[i] - color[0]) + Math.abs(data[i + 1] - color[1]) + Math.abs(data[i + 2] - color[2]) <= TOLERANCIA) cerca++;
    }
    return { color, liso: idx.length > 0 && cerca / idx.length >= 0.85 };
}

/** ¿El contorno de la foto es blanco liso? */
export function esFondoBlanco(img) {
    const { color, liso } = fondoDelBorde(img);
    return liso && Math.min(...color) >= BLANCO;
}

/**
 * 1 = se queda, 0 = conectado al borde y del color del fondo. Sin `color`,
 * el fondo es el blanco (canal mínimo ≥ 240).
 */
export function mascaraSinBlancoDelBorde({ data, width: w, height: h }, color = null) {
    const queda = new Uint8Array(w * h).fill(1);
    const blanco = color
        ? (p) => { const i = p * 4; return Math.abs(data[i] - color[0]) + Math.abs(data[i + 1] - color[1]) + Math.abs(data[i + 2] - color[2]) <= TOLERANCIA; }
        : (p) => { const i = p * 4; return Math.min(data[i], data[i + 1], data[i + 2]) >= BLANCO; };
    const pila = [];
    const empuja = (p) => { if (queda[p] && blanco(p)) { queda[p] = 0; pila.push(p); } };
    for (let x = 0; x < w; x++) { empuja(x); empuja((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { empuja(y * w); empuja(y * w + w - 1); }
    while (pila.length) {
        const p = pila.pop();
        const x = p % w;
        if (x > 0) empuja(p - 1);
        if (x < w - 1) empuja(p + 1);
        if (p >= w) empuja(p - w);
        if (p < w * (h - 1)) empuja(p + w);
    }
    return queda;
}

/**
 * Combina el recorte del modelo con la máscara del fondo: alfa final =
 * máximo de los dos. `recorte` es el resultado del modelo (se modifica), con
 * el mismo tamaño que `original`. `color` = el del fondo liso (null = blanco).
 * Devuelve cuántos píxeles recuperó.
 */
export function combinarConFondoBlanco(recorte, original, color = null) {
    const queda = mascaraSinBlancoDelBorde(original, color);
    const r = recorte.data, o = original.data;
    let recuperados = 0;
    for (let p = 0; p < queda.length; p++) {
        const i = p * 4;
        // Lo pegado al borde conserva lo que dijo el modelo: si el filo de una
        // caja blanca se funde con el fondo, el modelo lo salva.
        if (queda[p] && r[i + 3] < 255) {
            if (r[i + 3] < 128) recuperados++;
            r[i] = o[i]; r[i + 1] = o[i + 1]; r[i + 2] = o[i + 2]; r[i + 3] = 255;
        }
    }
    return recuperados;
}
