// Quitar el fondo FUERA de la página (2026-10-30).
//
// `@imgly/background-removal` arma código con `new Function` (ndarray) y baja
// su motor como `blob:`. Dejarlo correr en la página exigía `unsafe-eval` en la
// CSP de TODO el portal. En un worker, la CSP que manda es la de ESTE archivo
// —`vercel.json` le pone una propia, más abierta— y la del portal queda
// estricta. Medido en Chromium y WebKit con las dos CSP de producción: anda;
// en la página, falla en los dos.
import { preload, removeBackground } from '@imgly/background-removal';

// Modelo `isnet_fp16` (88 MB la primera vez; después queda en caché). El
// completo (`isnet`, 176 MB) se probó el 2026-12-08 y la primera descarga tardó
// minutos sin avisar nada: el editor parecía colgado. fp16 recorta igual con la
// mitad del peso. Sigue en CPU: con WebGPU se colgó sin error.
//
// Avisa el avance de la descarga: `{ id, progreso: 0..1 }`.
let actual = null;
const partes = new Map();
const CONFIG = {
    model: 'isnet_fp16', device: 'cpu', output: { format: 'image/png', quality: 1 },
    progress: (clave, hecho, total) => {
        if (actual == null || !String(clave).startsWith('fetch:') || !total) return;
        partes.set(clave, [hecho, total]);
        let h = 0, t = 0;
        for (const [a, b] of partes.values()) { h += a; t += b; }
        self.postMessage({ id: actual, progreso: t ? h / t : 0 });
    },
};

self.onmessage = async ({ data }) => {
    const { id, tipo, blob } = data;
    actual = id;
    try {
        if (tipo === 'precargar') { await preload(CONFIG); self.postMessage({ id, ok: true }); return; }
        const out = await removeBackground(blob, CONFIG);
        self.postMessage({ id, ok: true, blob: out });
    } catch (err) {
        self.postMessage({ id, ok: false, error: String(err?.message || err).slice(0, 300) });
    }
};
