/**
 * Arma y descarga el PDF de comprobantes de aguinaldo por sucursal — la parte
 * del NAVEGADOR. El modelo y la hoja salen del núcleo
 * (`utils/aguinaldoComprobantes.js`); aquí se bajan los archivos FIRMADOS
 * (nunca la URL cruda: el bucket es privado), cada foto se pasa a JPEG de
 * 1600 px de ancho como mucho —con 40 boletas el PDF no puede pesar lo que
 * pesan 40 fotos del teléfono— y cada página de una boleta en PDF se dibuja
 * con pdfjs como imagen.
 *
 * pdfmake y pdfjs entran por `await import()` (regla de librerías pesadas).
 */
import { getSignedFileUrl } from '@nucleo/utils/storageFiles';
import { documentoDeComprobantes, archivosDe, esPdf } from '@nucleo/utils/aguinaldoComprobantes';
import { abrirImagen, lienzoReducido } from '@plataforma/imagenes';
import { descargarPdf } from '@plataforma/descargas';
// Estático a propósito: `?url` trae sólo la DIRECCIÓN del worker (una cadena),
// no la librería. Por `import()` dinámico, el servidor de desarrollo devuelve
// el módulo del worker y pdfjs lo rechaza («Invalid workerSrc type»).
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

const ANCHO_MAX = 1600;
const CALIDAD = 0.8;

let pdfMakePromise = null;
function getPdfMake() {
    if (!pdfMakePromise) {
        pdfMakePromise = Promise.all([import('pdfmake/build/pdfmake'), import('pdfmake/build/vfs_fonts')])
            .then(([mk, fonts]) => {
                const pdfMake = mk.default || mk;
                pdfMake.addVirtualFileSystem(fonts.default || fonts);
                return pdfMake;
            })
            .catch((err) => { pdfMakePromise = null; throw err; });
    }
    return pdfMakePromise;
}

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

const comoPagina = (canvas) => ({ dataUrl: canvas.toDataURL('image/jpeg', CALIDAD), ancho: canvas.width, alto: canvas.height });

async function paginasDeFoto(blob) {
    const img = await abrirImagen(blob, 'La foto de la boleta no se pudo leer.');
    return [comoPagina(lienzoReducido(img, { anchoMaximo: ANCHO_MAX, suavizado: 'high' }))];
}

async function paginasDePdf(blob) {
    const pdfjs = await getPdfjs();
    const tarea = pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) });
    const doc = await tarea.promise;
    const soltar = () => { tarea.destroy?.(); };
    const paginas = [];
    try {
        for (let n = 1; n <= doc.numPages; n++) {
            const page = await doc.getPage(n);
            const base = page.getViewport({ scale: 1 });
            const viewport = page.getViewport({ scale: Math.min(3, ANCHO_MAX / base.width) });
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(viewport.width);
            canvas.height = Math.round(viewport.height);
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = 'white'; // el papel no tiene tema
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvasContext: ctx, viewport }).promise;
            paginas.push(comoPagina(canvas));
            page.cleanup();
        }
    } catch (err) {
        // Quien llama lo anota en la hoja de esa boleta y lo cuenta en el aviso final.
        soltar();
        throw err;
    }
    soltar();
    return paginas;
}

/**
 * @param {object} p
 * @param {number} p.anio
 * @param {object[]} p.secciones  de `seccionesDeComprobantes`
 * @param {string} p.nombre  del archivo, sin extensión
 * @param {(hechos: number, total: number) => void} [p.onAvance]
 * @returns {Promise<{ fallidas: number }>}
 */
export async function descargarComprobantesDeAguinaldo({ anio, secciones, nombre, onAvance, titulo = 'Aguinaldo' }) {
    const archivos = archivosDe(secciones);
    const pdfMakeListo = getPdfMake();
    const paginas = new Map();
    let fallidas = 0;
    onAvance?.(0, archivos.length);
    // De a uno: 40 fotos a la vez en memoria tumban una pestaña en una
    // computadora de sucursal.
    for (const [i, a] of archivos.entries()) {
        try {
            const firmada = await getSignedFileUrl(a.url);
            if (!firmada) throw new Error('sin firma');
            const r = await fetch(firmada);
            if (!r.ok) throw new Error(`HTTP ${r.status}`);
            const blob = await r.blob();
            const pdf = esPdf(a.url) || blob.type === 'application/pdf';
            paginas.set(a.id, { paginas: pdf ? await paginasDePdf(blob) : await paginasDeFoto(blob) });
        } catch (err) {
            // Queda en la consola para Soporte; en la hoja, la boleta dice que no abrió.
            console.warn('[aguinaldo] boleta que no se pudo incrustar', a.id, err);
            fallidas += 1;
            paginas.set(a.id, { paginas: [], error: 'No se pudo abrir la boleta. Ábrela desde la lista.' });
        }
        onAvance?.(i + 1, archivos.length);
    }
    const pdfMake = await pdfMakeListo;
    await descargarPdf(pdfMake.createPdf(documentoDeComprobantes({ anio, secciones, paginas, titulo })), `${nombre}.pdf`);
    return { fallidas };
}
