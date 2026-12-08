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

/** ¿El contorno de la foto es blanco liso? (≥ 85% de los píxeles del borde) */
export function esFondoBlanco({ data, width: w, height: h }) {
    let blancos = 0, total = 0;
    const mira = (x, y) => {
        const i = (y * w + x) * 4;
        total++;
        if (data[i + 3] > 0 && Math.min(data[i], data[i + 1], data[i + 2]) >= BLANCO) blancos++;
    };
    for (let x = 0; x < w; x++) { mira(x, 0); mira(x, h - 1); }
    for (let y = 1; y < h - 1; y++) { mira(0, y); mira(w - 1, y); }
    return total > 0 && blancos / total >= 0.85;
}

/** 1 = se queda, 0 = blanco conectado al borde. */
export function mascaraSinBlancoDelBorde({ data, width: w, height: h }) {
    const queda = new Uint8Array(w * h).fill(1);
    const blanco = (p) => { const i = p * 4; return Math.min(data[i], data[i + 1], data[i + 2]) >= BLANCO; };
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
 * Combina el recorte del modelo con la máscara del blanco: alfa final =
 * máximo de los dos. `recorte` es el resultado del modelo (se modifica), con
 * el mismo tamaño que `original`. Devuelve cuántos píxeles recuperó.
 */
export function combinarConFondoBlanco(recorte, original) {
    const queda = mascaraSinBlancoDelBorde(original);
    const r = recorte.data, o = original.data;
    let recuperados = 0;
    for (let p = 0; p < queda.length; p++) {
        const i = p * 4;
        // Lo blanco pegado al borde conserva lo que dijo el modelo: si el
        // filo de una caja blanca se funde con el fondo, el modelo lo salva.
        if (queda[p] && r[i + 3] < 255) {
            if (r[i + 3] < 128) recuperados++;
            r[i] = o[i]; r[i + 1] = o[i + 1]; r[i + 2] = o[i + 2]; r[i + 3] = 255;
        }
    }
    return recuperados;
}
