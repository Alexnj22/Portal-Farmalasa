/**
 * Un PDF, página por página, para verlo completo dentro de un aviso
 * (2026-12-19). pdfjs se carga recién al abrir un PDF (regla de librerías
 * pesadas); este archivo se importa diferido desde `DocumentoDelAviso`.
 */
// Estático a propósito: `?url` trae sólo la DIRECCIÓN del worker (ver
// `aguinaldoComprobantesPdf.js`).
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

let pdfjsPromise = null;
function getPdfjs() {
    if (!pdfjsPromise) {
        pdfjsPromise = import('pdfjs-dist')
            .then((lib) => {
                const pdfjsLib = lib.default?.getDocument ? lib.default : lib;
                pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
                return pdfjsLib;
            })
            .catch((err) => { pdfjsPromise = null; throw err; });
    }
    return pdfjsPromise;
}

/**
 * @param {string} url  firmada
 * @returns {Promise<{ paginas: number, pintar: (n: number, canvas: HTMLCanvasElement, ancho: number) => () => void, cerrar: () => void }>}
 */
export async function abrirPdf(url) {
    const pdfjs = await getPdfjs();
    const carga = pdfjs.getDocument({ url });
    const doc = await carga.promise;
    return {
        paginas: doc.numPages,
        // Devuelve una función para cancelar: dos pintadas a la vez sobre el
        // mismo lienzo lo dejan al revés (pasa con el doble efecto de React).
        pintar(n, canvas, ancho) {
            let tarea = null;
            let cancelada = false;
            const hecho = this._pintar(n, canvas, ancho, () => cancelada, (t) => { tarea = t; if (cancelada) t.cancel(); });
            hecho.catch(() => {});
            return () => { cancelada = true; tarea?.cancel(); };
        },
        async _pintar(n, canvas, ancho, cancelada, alEmpezar) {
            const pagina = await doc.getPage(n);
            // Cancelada mientras esperaba la página: no tocar el lienzo, que ya
            // es de la pintada nueva (al redimensionar, lo borraría).
            if (cancelada()) return;
            const base = pagina.getViewport({ scale: 1 });
            const densidad = Math.min(2, globalThis.devicePixelRatio || 1);
            const vp = pagina.getViewport({ scale: (ancho / base.width) * densidad });
            canvas.width = Math.floor(vp.width);
            canvas.height = Math.floor(vp.height);
            canvas.style.width = `${Math.floor(vp.width / densidad)}px`;
            canvas.style.height = `${Math.floor(vp.height / densidad)}px`;
            const ctx = canvas.getContext('2d');
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.fillStyle = 'white'; // el papel no tiene tema
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            const tarea = pagina.render({ canvasContext: ctx, viewport: vp });
            alEmpezar(tarea);
            await tarea.promise;
        },
        // En pdfjs 6 se cierra la carga, no el documento.
        cerrar() { Promise.resolve(carga.destroy?.()).catch(() => {}); },
    };
}
