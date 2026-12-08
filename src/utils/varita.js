// Varita del retoque de fotos (2026-12-08): un clic sobre un resto de fondo
// borra todo lo CONECTADO que se parece al color tocado. Para lo blanco suelto
// que el pincel tarda en barrer. Conectado en 4 direcciones, y la comparación es
// contra el color del primer píxel (no contra el vecino): así no «camina» por
// un degradado hasta comerse el producto.
//
// Sin navegador: recibe y modifica un ImageData; devuelve cuántos borró.

export function varita(imagen, x0, y0, { tolerancia = 30 } = {}) {
    const { data, width: w, height: h } = imagen;
    x0 = Math.floor(x0); y0 = Math.floor(y0);
    if (x0 < 0 || y0 < 0 || x0 >= w || y0 >= h) return 0;
    const s = (y0 * w + x0) * 4;
    if (data[s + 3] === 0) return 0;
    const r0 = data[s], g0 = data[s + 1], b0 = data[s + 2];
    const visto = new Uint8Array(w * h);
    const pila = [y0 * w + x0];
    visto[pila[0]] = 1;
    let n = 0;
    const parecido = (p) => {
        const i = p * 4;
        return data[i + 3] > 0
            && Math.abs(data[i] - r0) <= tolerancia
            && Math.abs(data[i + 1] - g0) <= tolerancia
            && Math.abs(data[i + 2] - b0) <= tolerancia;
    };
    const empuja = (p) => { if (!visto[p]) { visto[p] = 1; if (parecido(p)) pila.push(p); } };
    while (pila.length) {
        const p = pila.pop();
        data[p * 4 + 3] = 0;
        n++;
        const x = p % w;
        if (x > 0) empuja(p - 1);
        if (x < w - 1) empuja(p + 1);
        if (p >= w) empuja(p - w);
        if (p < w * (h - 1)) empuja(p + w);
    }
    return n;
}
