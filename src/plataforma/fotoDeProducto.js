// Medir y encuadrar la foto de un producto, con un lienzo (2026-10-30).
// La decisión de qué es «muy pequeña» vive en `utils/calidadDeFoto.js`; acá
// sólo se mide y se dibuja.

import { fondoDelBorde, combinarConFondoBlanco } from '@nucleo/utils/fondoBlanco';
import { limpiarBorde, medirHalo } from '@nucleo/utils/limpiarBorde';

function cargar(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => (img.naturalWidth && img.naturalHeight ? resolve(img) : reject(new Error('vacia')));
        img.onerror = () => reject(new Error('ilegible'));
        img.src = src;
    });
}

/**
 * `{ ancho, alto, nitidez, contraste }` de la imagen. Nitidez = varianza del
 * laplaciano sobre la imagen reducida a 256 px de lado mayor (así el número no
 * depende del tamaño); contraste = desviación estándar del brillo.
 * Lanza `Error('ilegible')` si el navegador no la puede abrir.
 */
export async function medirFoto(src) {
    const img = await cargar(src);
    const escala = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(3, Math.round(img.naturalWidth * escala));
    const h = Math.max(3, Math.round(img.naturalHeight * escala));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;
    const gris = new Float32Array(w * h);
    let suma = 0;
    for (let i = 0; i < w * h; i++) {
        gris[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
        suma += gris[i];
    }
    const media = suma / (w * h);
    let var0 = 0;
    for (let i = 0; i < w * h; i++) var0 += (gris[i] - media) ** 2;
    // Laplaciano 4-vecinos. Las zonas planas (el fondo blanco) dan 0 y bajan el
    // promedio aunque el producto esté nítido: se mide sólo donde hay detalle.
    const lap = [];
    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const i = y * w + x;
            const v = 4 * gris[i] - gris[i - 1] - gris[i + 1] - gris[i - w] - gris[i + w];
            const local = Math.abs(gris[i] - gris[i - 1]) + Math.abs(gris[i] - gris[i - w]);
            if (local > 2 || Math.abs(v) > 2) lap.push(v);
        }
    }
    let nitidez = null;
    if (lap.length > 50) {
        const m = lap.reduce((a, b) => a + b, 0) / lap.length;
        nitidez = lap.reduce((a, b) => a + (b - m) ** 2, 0) / lap.length;
    }
    // ¿El fondo ya es blanco? (borde claro y parejo: la típica foto de catálogo)
    const borde = [];
    for (let x = 0; x < w; x++) borde.push(gris[x], gris[(h - 1) * w + x]);
    for (let y = 0; y < h; y++) borde.push(gris[y * w], gris[y * w + w - 1]);
    const mb = borde.reduce((a, b) => a + b, 0) / borde.length;
    const db = Math.sqrt(borde.reduce((a, b) => a + (b - mb) ** 2, 0) / borde.length);
    // ¿Transparente en los bordes? Se mira aparte, sin el blanco de abajo.
    const ca = document.createElement('canvas');
    ca.width = w; ca.height = h;
    const actx = ca.getContext('2d', { willReadFrequently: true });
    actx.drawImage(img, 0, 0, w, h);
    const a = actx.getImageData(0, 0, w, h).data;
    let transparentes = 0;
    for (let x = 0; x < w; x++) { if (a[x * 4 + 3] < 250) transparentes++; if (a[((h - 1) * w + x) * 4 + 3] < 250) transparentes++; }
    return {
        ancho: img.naturalWidth, alto: img.naturalHeight, nitidez,
        contraste: Math.sqrt(var0 / (w * h)),
        fondoBlanco: mb > 235 && db < 10,
        // Fondo de UN color (blanco, negro, gris…) o ya transparente: se limpia
        // al instante con `encuadrarProducto`, sin el modelo.
        fondoPlano: db < 10 || transparentes > w * 0.5,
        // Ya sin fondo: basta encuadrar. Un fondo liso, en cambio, pasa por el
        // modelo combinado con su color (ver `quitarFondo`, 2026-12-08).
        yaTransparente: transparentes > w * 0.5,
    };
}

/**
 * Devuelve `{ url, base }` (o `null`): `base` es `opciones.base` cortada igual.
 *
 * Recorta el producto y lo centra en un cuadrado con margen parejo: todas las
 * fotos del catálogo quedan del mismo tamaño aparente en la app.
 *
 * Si la imagen tiene transparencia (ya se le quitó el fondo) el producto es lo
 * opaco; si no, es lo que se distingue del color de los bordes — que en una
 * foto de catálogo bajada de internet casi siempre es blanco. Devuelve un
 * `blob:` PNG (conserva la transparencia para poder seguir retocando), o
 * `null` si no encontró un producto que recortar.
 */
export async function encuadrarProducto(src, { margen = 0.08, ladoMaximo = 1600, limpiarFondo = false, base = null, circulo = false } = {}) {
    const img = await cargar(src);
    const escala = Math.min(1, ladoMaximo / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.round(img.naturalWidth * escala);
    const h = Math.round(img.naturalHeight * escala);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const d = ctx.getImageData(0, 0, w, h).data;

    let conAlfa = false;
    for (let i = 3; i < d.length; i += 4 * 7) { if (d[i] < 250) { conAlfa = true; break; } }
    const datos = conAlfa ? null : ctx.getImageData(0, 0, w, h);

    // Color de fondo: la mediana de los píxeles del borde.
    const borde = [];
    for (let x = 0; x < w; x += 2) { borde.push(x * 4, ((h - 1) * w + x) * 4); }
    for (let y = 0; y < h; y += 2) { borde.push(y * w * 4, (y * w + w - 1) * 4); }
    const mediana = (k) => { const v = borde.map((i) => d[i + k]).sort((a, b) => a - b); return v[v.length >> 1]; };
    const fondo = [mediana(0), mediana(1), mediana(2)];

    // Fondo de un solo color → transparente, rellenando DESDE LOS BORDES: lo
    // que es del color del fondo pero queda adentro del producto (el blanco de
    // una caja) no se toca, porque el relleno no llega.
    if (!conAlfa && limpiarFondo) {
        const dd = datos.data;
        const cerca = (i) => Math.abs(dd[i] - fondo[0]) + Math.abs(dd[i + 1] - fondo[1]) + Math.abs(dd[i + 2] - fondo[2]) <= 60;
        const visto = new Uint8Array(w * h);
        const pila = new Int32Array(w * h);
        let tope = 0;
        const empujar = (p) => { if (!visto[p] && cerca(p * 4)) { visto[p] = 1; pila[tope++] = p; } };
        for (let x = 0; x < w; x++) { empujar(x); empujar((h - 1) * w + x); }
        for (let y = 0; y < h; y++) { empujar(y * w); empujar(y * w + w - 1); }
        while (tope) {
            const p = pila[--tope];
            dd[p * 4 + 3] = 0;
            const x = p % w;
            if (x > 0) empujar(p - 1);
            if (x < w - 1) empujar(p + 1);
            if (p >= w) empujar(p - w);
            if (p < w * (h - 1)) empujar(p + w);
        }
        ctx.putImageData(datos, 0, 0);
        conAlfa = true;
        d.set(dd);
    }

    const esProducto = (i) => (conAlfa
        ? d[i + 3] > 24
        : Math.abs(d[i] - fondo[0]) + Math.abs(d[i + 1] - fondo[1]) + Math.abs(d[i + 2] - fondo[2]) > 48);

    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (esProducto((y * w + x) * 4)) {
                if (x < x0) x0 = x; if (x > x1) x1 = x;
                if (y < y0) y0 = y; if (y > y1) y1 = y;
            }
        }
    }
    if (x1 < 0) return null;
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    // Un «producto» que ocupa casi toda la imagen es una foto sin fondo
    // distinguible (una mesa, una mano): recortarla no mejora nada.
    if (!conAlfa && bw * bh > 0.97 * w * h) return null;

    // En un círculo lo que toca el borde son las esquinas: manda la diagonal.
    const lado = Math.round((circulo ? Math.hypot(bw, bh) : Math.max(bw, bh)) / (1 - 2 * margen));
    const out = document.createElement('canvas');
    out.width = lado; out.height = lado;
    const octx = out.getContext('2d');
    if (!conAlfa) {
        octx.fillStyle = `rgb(${fondo[0]},${fondo[1]},${fondo[2]})`;
        octx.fillRect(0, 0, lado, lado);
    }
    octx.drawImage(c, x0, y0, bw, bh, Math.round((lado - bw) / 2), Math.round((lado - bh) / 2), bw, bh);
    const blob = await new Promise((resolve) => out.toBlob(resolve, 'image/png'));
    if (!blob) return null;

    // La foto CON fondo, cortada en el MISMO lugar: es de donde copia el pincel
    // «Restaurar». Sin esto copiaba la original sin encuadrar y pintaba corrido.
    let urlBase = null;
    if (base) {
        const bi = await cargar(base);
        const bc = document.createElement('canvas');
        bc.width = lado; bc.height = lado;
        const bctx = bc.getContext('2d');
        bctx.fillStyle = 'white';
        bctx.fillRect(0, 0, lado, lado);
        // `base` tiene las mismas medidas que `src`: se escala igual.
        const k = w / bi.naturalWidth;
        bctx.drawImage(bi, x0 / k, y0 / k, bw / k, bh / k, Math.round((lado - bw) / 2), Math.round((lado - bh) / 2), bw, bh);
        const bb = await new Promise((resolve) => bc.toBlob(resolve, 'image/png'));
        urlBase = bb ? URL.createObjectURL(bb) : null;
    }
    return { url: URL.createObjectURL(blob), base: urlBase };
}

// ── Quitar el fondo con el modelo (@imgly), en un worker ─────────────────────
// Ver `fondoWorker.js`: en la página la CSP del portal lo bloquea, a propósito.
// El modelo `isnet_fp16` (ver `fondoWorker.js`), en CPU. Tope de 90 s SIN
// NOTICIAS: cada aviso de avance de la descarga vuelve a contar, así una
// conexión lenta no corta una descarga que sigue avanzando.
const TOPE_MS = 90_000;
let trabajador = null;
let siguiente = 0;
const pendientes = new Map();

function elTrabajador() {
    if (!trabajador) {
        trabajador = new Worker(new URL('./fondoWorker.js', import.meta.url), { type: 'module' });
        trabajador.onmessage = ({ data }) => {
            const p = pendientes.get(data.id);
            if (!p) return;
            if (data.progreso != null) {
                clearTimeout(p.reloj);
                p.reloj = setTimeout(p.vencer, TOPE_MS);
                p.alProgreso?.(data.progreso);
                return;
            }
            pendientes.delete(data.id);
            clearTimeout(p.reloj);
            if (data.ok) p.resolve(data.blob ?? null); else p.reject(new Error(data.error || 'fallo'));
        };
        trabajador.onerror = (e) => {
            // Un worker que no arrancó no contesta nunca: se rechaza todo lo
            // pendiente y el próximo pedido crea uno nuevo.
            for (const [, p] of pendientes) { clearTimeout(p.reloj); p.reject(new Error(e.message || 'worker')); }
            pendientes.clear();
            trabajador = null;
        };
    }
    return trabajador;
}

function pedir(mensaje, alProgreso = null) {
    const id = ++siguiente;
    return new Promise((resolve, reject) => {
        const vencer = () => { pendientes.delete(id); reject(new Error('tardo')); };
        const reloj = setTimeout(vencer, TOPE_MS);
        pendientes.set(id, { resolve, reject, reloj, vencer, alProgreso });
        elTrabajador().postMessage({ id, ...mensaje });
    });
}

/**
 * `src` (URL o blob:) → Blob PNG sin fondo. `alProgreso(0..1)` recibe el
 * avance de la descarga del modelo (sólo la primera vez en la computadora).
 */
export async function quitarFondo(src, { alProgreso = null } = {}) {
    // Por un lienzo y no por `fetch(src)`: la CSP del portal no deja leer
    // `blob:` con fetch (connect-src), y no hace falta abrirla para esto.
    const img = await cargar(src);
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    const blob = await new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('lienzo'))), 'image/png'));
    const recorte = await pedir({ tipo: 'quitar', blob }, alProgreso);
    // Foto sobre fondo liso (blanco, gris, negro): se combina con lo de ese
    // color pegado al borde, para que una caja no salga mordida ni
    // semitransparente (ver `fondoBlanco.js`).
    const original = c.getContext('2d').getImageData(0, 0, c.width, c.height);
    const fondo = fondoDelBorde(original);
    if (!recorte || !fondo.liso) return recorte;
    const ri = await cargar(URL.createObjectURL(recorte));
    if (ri.naturalWidth !== c.width || ri.naturalHeight !== c.height) return recorte;
    const rc = document.createElement('canvas');
    rc.width = c.width; rc.height = c.height;
    const rctx = rc.getContext('2d');
    rctx.drawImage(ri, 0, 0);
    URL.revokeObjectURL(ri.src);
    const datos = rctx.getImageData(0, 0, rc.width, rc.height);
    combinarConFondoBlanco(datos, original, fondo.color);
    limpiarBorde(datos, { pasadas: 1 });
    rctx.putImageData(datos, 0, 0);
    return new Promise((resolve) => rc.toBlob((b) => resolve(b || recorte), 'image/png'));
}

let precargado = null;
export function precargarQuitarFondo() {
    if (!precargado) {
        precargado = pedir({ tipo: 'precargar' })
            .catch((err) => { precargado = null; console.warn('precargarQuitarFondo', err); });
    }
    return precargado;
}

/**
 * Cuánto halo claro tiene una foto (0 a 1), medido a 600 px de lado mayor
 * para que sea rápido. Ver `medirHalo`. Si no se puede leer, null.
 */
export async function medirHaloDeFoto(blob) {
    try {
        const url = URL.createObjectURL(blob);
        const img = await cargar(url).finally(() => URL.revokeObjectURL(url));
        const k = Math.min(1, 600 / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * k));
        c.height = Math.max(1, Math.round(img.naturalHeight * k));
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, c.width, c.height);
        return medirHalo(ctx.getImageData(0, 0, c.width, c.height));
    } catch {
        return null;
    }
}
