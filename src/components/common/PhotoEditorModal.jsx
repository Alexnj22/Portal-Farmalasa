import React, { useState, useCallback, useRef, useEffect } from 'react';
import Button from './Button';
import SegmentedControl from './SegmentedControl';
import Cropper from 'react-easy-crop';
import ModalShell from './ModalShell';
import useMediaQuery from '../../plataforma/useMediaQuery';
import { encuadrarProducto, medirFoto, quitarFondo } from '../../plataforma/fotoDeProducto';
import { revisarCalidad } from '@nucleo/utils/calidadDeFoto';
import { limpiarBorde } from '@nucleo/utils/limpiarBorde';
import { varita } from '@nucleo/utils/varita';
import Notice from './Notice';
import ComponerFotos from './ComponerFotos';
import {
    X, ZoomIn, ZoomOut, Scissors, Loader2, Check, Focus, ImageOff,
    RotateCcw, RotateCw, Eraser, Paintbrush, ChevronLeft, Plus, Minus, Layers, Undo2, Sparkles,
} from 'lucide-react';

// ── Canvas helpers ─────────────────────────────────────────────────────────────

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload  = () => resolve(img);
        img.onerror = reject;
        img.src = src;
    });
}

// `transparente` (2026-12-07): la foto del catálogo conserva la transparencia
// de «Quitar fondo». Antes este paso pintaba blanco y guardaba JPG, así que lo
// que se veía transparente al editar quedaba con el blanco pegado y sobre un
// fondo oscuro salía un recuadro. Sale en PNG (sin pérdida): quien la sube
// la achica y la pasa a WebP (`fotoDeCatalogo`).
async function getCroppedBlob(imageSrc, cropPx, rotation = 0, { transparente = false } = {}) {
    const img = await loadImage(imageSrc);
    const rad = (rotation * Math.PI) / 180;
    const cos = Math.abs(Math.cos(rad));
    const sin = Math.abs(Math.sin(rad));
    const bBoxW = Math.round(cos * img.width  + sin * img.height);
    const bBoxH = Math.round(sin * img.width  + cos * img.height);

    const rotCanvas = document.createElement('canvas');
    rotCanvas.width  = bBoxW;
    rotCanvas.height = bBoxH;
    const rotCtx = rotCanvas.getContext('2d');
    rotCtx.translate(bBoxW / 2, bBoxH / 2);
    rotCtx.rotate(rad);
    rotCtx.translate(-img.width / 2, -img.height / 2);
    rotCtx.drawImage(img, 0, 0);

    const canvas = document.createElement('canvas');
    canvas.width  = cropPx.width;
    canvas.height = cropPx.height;
    const ctx = canvas.getContext('2d');
    if (!transparente) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(rotCanvas, cropPx.x, cropPx.y, cropPx.width, cropPx.height, 0, 0, cropPx.width, cropPx.height);

    return new Promise((resolve, reject) =>
        canvas.toBlob(b => b ? resolve(b) : reject(new Error('toBlob failed')),
            transparente ? 'image/png' : 'image/jpeg', transparente ? undefined : 0.88)
    );
}

// Read EXIF orientation from JPEG bytes (first 64 KB only)
function readExifRotation(file) {
    return new Promise(resolve => {
        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                const view = new DataView(e.target.result);
                if (view.getUint16(0, false) !== 0xFFD8) { resolve(0); return; }
                let offset = 2;
                while (offset + 4 < view.byteLength) {
                    const marker = view.getUint16(offset, false);
                    offset += 2;
                    if (marker === 0xFFE1) {
                        if (view.getUint32(offset + 2, false) !== 0x45786966) { offset += view.getUint16(offset, false); continue; }
                        const tiff   = offset + 8;
                        const little = view.getUint16(tiff, false) === 0x4949;
                        const ifd0   = tiff + view.getUint32(tiff + 4, little);
                        const count  = view.getUint16(ifd0, little);
                        for (let i = 0; i < count; i++) {
                            const ent = ifd0 + 2 + i * 12;
                            if (view.getUint16(ent, little) === 0x0112) {
                                const o = view.getUint16(ent + 8, little);
                                resolve({ 1: 0, 3: 180, 6: 90, 8: 270 }[o] ?? 0);
                                return;
                            }
                        }
                        resolve(0); return;
                    } else {
                        if (marker < 0xFF00) break;
                        offset += view.getUint16(offset, false);
                    }
                }
                resolve(0);
            } catch { resolve(0); }
        };
        reader.onerror = () => resolve(0);
        reader.readAsArrayBuffer(file.slice(0, 65536));
    });
}

// ── Constants ──────────────────────────────────────────────────────────────────

const CHECKER = {
    backgroundImage: 'repeating-conic-gradient(#d0d0d0 0% 25%, #f8f8f8 0% 50%)',
    backgroundSize: '18px 18px',
};

const ZOOM_LEVELS = [1, 1.5, 2, 3, 4, 6];
const ZOOM_MIN = ZOOM_LEVELS[0];
const ZOOM_MAX = ZOOM_LEVELS[ZOOM_LEVELS.length - 1];
const zoomAcotado = (z) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));

// Fondo de la vista previa (2026-12-08). Sobre cuadros un halo blanco casi no
// se nota; sobre negro salta a la vista, y la app de clientes tiene modo
// oscuro. Por eso arranca en negro. Colores FIJOS: es la foto, no el tema.
const FONDOS = {
    negro:   { label: 'Negro',  style: { backgroundColor: '#000' } },
    blanco:  { label: 'Blanco', style: { backgroundColor: '#fff' } },
    cuadros: { label: 'Cuadros', style: CHECKER },
    // Sólo en el retoque: el original en rojo debajo, para ver qué se borró.
    borrado: { label: 'Lo borrado', style: { backgroundColor: '#000' }, soloRetoque: true },
};
const MAX_DESHACER = 25;

// ── Cursor preview ─────────────────────────────────────────────────────────────
// Renders the brush shape at the cursor position as an overlay on the canvas.
// Positioned in display pixels relative to the canvas element's top-left.

function BrushCursor({ pos, shape, size, type }) {
    const color = type === 'erase' ? 'rgba(239,68,68,0.85)' : 'rgba(0,82,204,0.85)';
    const fill  = type === 'erase' ? 'rgba(239,68,68,0.10)' : 'rgba(0,82,204,0.10)';
    const base  = { position: 'absolute', left: pos.x, top: pos.y, transform: 'translate(-50%,-50%)', pointerEvents: 'none', zIndex: 20, border: `1.5px solid ${color}`, backgroundColor: fill };

    let extra;
    if (shape === 'round') extra = { width: size * 2, height: size * 2, borderRadius: '50%' };
    else if (shape === 'h')  extra = { width: size * 4, height: size, borderRadius: 3 };
    else                     extra = { width: size, height: size * 4, borderRadius: 3 };

    return <div style={{ ...base, ...extra }} />;
}

// ── PhotoEditorModal ───────────────────────────────────────────────────────────

// `producto` (2026-10-30): la foto va al catálogo y sale en la app de
// clientes. Mide la imagen al abrirla y NO deja guardar una miniatura o una
// imagen vacía; ofrece «Encuadrar» (centra el producto con margen parejo) y lo
// hace solo después de quitar el fondo.
export default function PhotoEditorModal({ file, onConfirm, onCancel, producto = false, redondo = false }) {
    // Arriba de todo: hay `return` tempranos más abajo y un hook no puede quedar
    // detrás de uno.
    const enTactil = useMediaQuery('(hover: none)');
    const originalUrl    = useRef(null);
    const brushCanvasRef = useRef(null);
    const isDrawingRef   = useRef(false);

    // Crop mode state
    const [imageSrc, setImageSrc]     = useState(null);
    const [crop, setCrop]             = useState({ x: 0, y: 0 });
    const [zoom, setZoom]             = useState(1);
    const [cropPx, setCropPx]         = useState(null);
    const [rotation, setRotation]     = useState(0);

    // Background removal state
    const [bgRemoving, setBgRemoving] = useState(false);
    const [descarga, setDescarga]     = useState(null);     // 0..1 mientras baja el modelo, o null
    const [bgRemoved, setBgRemoved]   = useState(false);
    const [bgError, setBgError]       = useState(null);     // texto del motivo, o null
    // Calidad de la imagen ORIGINAL: el recorte no le agrega píxeles.
    const [calidad, setCalidad]       = useState(null);     // problemas de revisarCalidad, o null mientras mide
    const [medidas, setMedidas]       = useState(null);
    const [roto, setRoto]             = useState(false);    // el navegador no la pudo abrir
    const [encuadrando, setEncuadrando] = useState(false);
    const [sinProducto, setSinProducto] = useState(false);
    const [autoPaso, setAutoPaso]     = useState(null);     // 'limpiar' | 'fondo' | null
    const autoRef = useRef(null);

    // Brush mode state
    const [brushMode, setBrushMode]   = useState(false);
    const [brushType, setBrushType]   = useState('erase');  // 'erase' | 'restore'
    const [brushShape, setBrushShape] = useState('round');  // 'round' | 'h' | 'v'
    const [brushSize, setBrushSize]   = useState(24);
    const [brushZoom, setBrushZoom]   = useState(1);
    const [fondoVista, setFondoVista] = useState('negro');
    const [pasos, setPasos]           = useState(0);        // cuántos se pueden deshacer
    const [limpiezaVacia, setLimpiezaVacia] = useState(false);
    const historialRef = useRef([]);                        // ImageData antes de cada trazo
    const [herramienta, setHerramienta] = useState('pincel'); // 'pincel' | 'rectas' | 'varita'
    const [suavidad, setSuavidad]     = useState(35);       // 0 = filo duro, 100 = todo degradado
    const [tolerancia, setTolerancia] = useState(30);       // varita: cuánto se puede alejar del color tocado
    const [puntos, setPuntos]         = useState([]);       // rectas: esquinas en píxeles del lienzo
    const [moviendo, setMoviendo]     = useState(false);    // Espacio sostenido
    const [origenUrl, setOrigenUrl]   = useState(null);     // la foto antes de quitar el fondo, para «Lo borrado»
    const origenRef    = useRef(null);                      // lienzo con el original al tamaño del retoque
    const selloRef     = useRef(null);
    const ultimoRef    = useRef(null);
    const espacioRef   = useRef(false);
    const arrastreRef  = useRef(null);
    const anclaRef     = useRef(null);
    const brushAreaRef = useRef(null);
    const [baseScale, setBaseScale]   = useState(1);        // scale so image fits 340px at zoom=1
    const [canvasDims, setCanvasDims] = useState({ w: 0, h: 0 });
    const [cursorPos, setCursorPos]   = useState(null);     // {x,y} relative to canvas el, display px

    const [confirming, setConfirming] = useState(false);
    // Varias fotos en una (la caja y el blíster): `ComponerFotos` arranca con la actual.
    const [componiendo, setComponiendo] = useState(false);

    // ── File load + EXIF ───────────────────────────────────────────────────────
    useEffect(() => {
        const url = URL.createObjectURL(file);
        originalUrl.current = url;
        setImageSrc(url);
        readExifRotation(file).then(deg => { if (deg) setRotation(deg); });
        let vivo = true;
        medirFoto(url)
            .then((m) => {
                if (!vivo) return;
                setMedidas(m);
                const problemas = revisarCalidad(m);
                setCalidad(problemas);
                // Automático en el catálogo: ya transparente, sólo se encuadra.
                // Si no, corre el modelo (con fondo liso, combinado con el color
                // del fondo) y después se encuadra. Hasta el 2026-12-08 el fondo
                // liso se borraba por color sin el modelo, y el lado blanco de
                // una caja sobre gris se iba con el fondo. Una imagen que no se
                // va a poder guardar no gasta el modelo.
                if (producto && !problemas.some((p) => p.bloquea)) {
                    autoRef.current = m.yaTransparente ? 'limpiar' : 'fondo';
                    setAutoPaso(autoRef.current);
                }
            })
            .catch(() => { if (vivo) setRoto(true); });
        return () => { vivo = false; URL.revokeObjectURL(url); };
    }, [file, producto]);

    // La foto CON fondo, alineada con la actual: de ahí copia «Restaurar».
    // Empieza siendo la original; `encuadrar` la corta igual que a la imagen.
    const baseRef = useRef(null);
    const terminarComposicion = (url) => {
        setImageSrc(prev => { if (prev !== originalUrl.current) URL.revokeObjectURL(prev); return url; });
        // «Restaurar» copia de la base alineada con la imagen: después de
        // componer, la base es la composición misma.
        if (baseRef.current && baseRef.current !== originalUrl.current) URL.revokeObjectURL(baseRef.current);
        baseRef.current = url;
        setRotation(0); setCrop({ x: 0, y: 0 }); setZoom(1);
        setComponiendo(false);
    };

    // Init brush canvas whenever entering brush mode
    useEffect(() => {
        if (!brushMode || !brushCanvasRef.current || !imageSrc) return;
        const canvas = brushCanvasRef.current;
        setBrushZoom(1);
        setCursorPos(null);
        const img = new Image();
        img.onload = () => {
            canvas.width  = img.naturalWidth;
            canvas.height = img.naturalHeight;
            // Scale so the image fits within the 340px canvas area at zoom=1
            const scale = (img.naturalWidth > 0 && img.naturalHeight > 0)
                ? Math.min(340 / img.naturalWidth, 340 / img.naturalHeight)
                : 1;
            setBaseScale(scale);
            setCanvasDims({ w: img.naturalWidth, h: img.naturalHeight });
            const ctx = canvas.getContext('2d');
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, 0, 0);
            historialRef.current = [];
            setPasos(0);
            setLimpiezaVacia(false);
            setPuntos([]);
            // El original (antes de quitar el fondo) al tamaño del lienzo: de
            // ahí copia «Restaurar» y es lo que muestra «Lo borrado».
            const fuente = baseRef.current || originalUrl.current;
            setOrigenUrl(fuente);
            origenRef.current = null;
            const o = new Image();
            o.onload = () => {
                const oc = document.createElement('canvas');
                oc.width = canvas.width; oc.height = canvas.height;
                oc.getContext('2d').drawImage(o, 0, 0, oc.width, oc.height);
                origenRef.current = oc;
            };
            o.src = fuente;
        };
        img.src = imageSrc;
    }, [brushMode]); // eslint-disable-line react-hooks/exhaustive-deps

    const onCropComplete = useCallback((_, pixels) => setCropPx(pixels), []);

    // ── Rotation ───────────────────────────────────────────────────────────────
    const rotateLeft  = () => { setRotation(r => (r - 90 + 360) % 360); setCrop({ x: 0, y: 0 }); setZoom(1); };
    const rotateRight = () => { setRotation(r => (r + 90) % 360);       setCrop({ x: 0, y: 0 }); setZoom(1); };

    // ── Encuadrar: el producto centrado con margen parejo ──────────────────────
    const encuadrar = async (src = imageSrc, limpiarFondo = false) => {
        setEncuadrando(true);
        setSinProducto(false);
        try {
            const hecho = await encuadrarProducto(src, { limpiarFondo, base: baseRef.current || originalUrl.current, circulo: redondo });
            if (!hecho) { setSinProducto(true); return; }
            const { url } = hecho;
            if (baseRef.current && baseRef.current !== originalUrl.current) URL.revokeObjectURL(baseRef.current);
            baseRef.current = hecho.base;
            setImageSrc(prev => { if (prev !== originalUrl.current) URL.revokeObjectURL(prev); return url; });
            // Limpiar un fondo plano ES quitar el fondo: se marca, así el botón
            // dice «Fondo eliminado» y no invita a correr el modelo encima.
            if (limpiarFondo) setBgRemoved(true);
            setCrop({ x: 0, y: 0 });
            setZoom(1);
        } catch (err) {
            console.error('PhotoEditorModal: encuadrar falló', err);
            setSinProducto(true);
        } finally {
            setEncuadrando(false);
        }
    };

    // ── Remove background ──────────────────────────────────────────────────────
    const handleRemoveBg = async (src = imageSrc) => {
        if (bgRemoving || bgRemoved) return;
        setBgRemoving(true);
        setBgError(null);
        try {
            setDescarga(null);
            const resultBlob = await quitarFondo(src, { alProgreso: (p) => setDescarga(p < 0.999 ? p : null) });
            const newUrl = URL.createObjectURL(resultBlob);
            setImageSrc(prev => { if (prev !== originalUrl.current) URL.revokeObjectURL(prev); return newUrl; });
            setBgRemoved(true);
            setCrop({ x: 0, y: 0 });
            setZoom(1);
            if (producto) await encuadrar(newUrl);
        } catch (err) {
            console.error('PhotoEditorModal: quitar fondo falló', err);
            setBgError(navigator.onLine === false
                ? 'Sin conexión. La primera vez necesita internet.'
                : err?.message === 'tardo'
                ? 'Tardó demasiado en esta computadora. Usa «Encuadrar producto» o una foto con fondo liso.'
                : 'No se pudo quitar el fondo en este navegador. Prueba «Encuadrar» o usa una foto con fondo blanco.');
        } finally {
            setBgRemoving(false);
            setDescarga(null);
        }
    };

    // Corre el paso automático una vez, cuando ya están declaradas las acciones.
    useEffect(() => {
        if (!autoPaso) return;
        setAutoPaso(null);
        if (autoPaso === 'limpiar') encuadrar(originalUrl.current, true);
        else handleRemoveBg(originalUrl.current);
    }, [autoPaso]); // eslint-disable-line react-hooks/exhaustive-deps

    // ── Reset to original ──────────────────────────────────────────────────────
    const handleReset = () => {
        if (imageSrc !== originalUrl.current) URL.revokeObjectURL(imageSrc);
        if (baseRef.current && baseRef.current !== originalUrl.current) URL.revokeObjectURL(baseRef.current);
        baseRef.current = null;
        setImageSrc(originalUrl.current);
        setBgRemoved(false);
        setBgError(null);
        setSinProducto(false);
        autoRef.current = null;
        setBrushMode(false);
        setBrushZoom(1); setBaseScale(1); setCursorPos(null);
        setCrop({ x: 0, y: 0 });
        setZoom(1);
        setRotation(0);
    };

    // ── Brush drawing ──────────────────────────────────────────────────────────
    // brushSize is in display pixels; r converts it to canvas pixels via scale.
    // Pasa un evento a coordenadas del lienzo (píxeles de la imagen).
    const aLienzo = useCallback((e) => {
        const canvas = brushCanvasRef.current;
        if (!canvas) return null;
        const rect    = canvas.getBoundingClientRect();
        const t       = e.touches?.[0] ?? e.changedTouches?.[0];
        const clientX = t ? t.clientX : e.clientX;
        const clientY = t ? t.clientY : e.clientY;
        const scaleX  = canvas.width  / rect.width;
        const scaleY  = canvas.height / rect.height;
        return { x: (clientX - rect.left) * scaleX, y: (clientY - rect.top) * scaleY, escala: (scaleX + scaleY) / 2 };
    }, []);

    // Un sello del pincel en (x, y). Redondo con borde suave (`suavidad`);
    // las rectas van duras a propósito: son para filos rectos.
    const sello = useCallback((ctx, x, y, r) => {
        const original = origenRef.current;
        if (brushShape === 'round' && suavidad > 0) {
            const g = ctx.createRadialGradient(x, y, r * (1 - suavidad / 100), x, y, r);
            g.addColorStop(0, 'rgba(0,0,0,1)');
            g.addColorStop(1, 'rgba(0,0,0,0)');
            if (brushType === 'erase') {
                ctx.save();
                ctx.globalCompositeOperation = 'destination-out';
                ctx.fillStyle = g;
                ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
                ctx.restore();
            } else if (original) {
                // Restaurar suave: el pedazo del original, recortado con el
                // mismo degradado, encima de lo que hay.
                const lado = Math.max(1, Math.ceil(r * 2));
                const tmp = selloRef.current || (selloRef.current = document.createElement('canvas'));
                tmp.width = lado; tmp.height = lado;
                const t = tmp.getContext('2d');
                t.drawImage(original, x - r, y - r, lado, lado, 0, 0, lado, lado);
                t.globalCompositeOperation = 'destination-in';
                const g2 = t.createRadialGradient(r, r, r * (1 - suavidad / 100), r, r, r);
                g2.addColorStop(0, 'rgba(0,0,0,1)');
                g2.addColorStop(1, 'rgba(0,0,0,0)');
                t.fillStyle = g2;
                t.fillRect(0, 0, lado, lado);
                ctx.drawImage(tmp, x - r, y - r);
            }
            return;
        }
        ctx.save();
        ctx.beginPath();
        if (brushShape === 'round') ctx.arc(x, y, r, 0, Math.PI * 2);
        else if (brushShape === 'h') ctx.rect(x - r * 2, y - r * 0.5, r * 4, r);
        else ctx.rect(x - r * 0.5, y - r * 2, r, r * 4);
        if (brushType === 'erase') {
            ctx.globalCompositeOperation = 'destination-out';
            ctx.fillStyle = 'rgba(0,0,0,1)';
            ctx.fill();
        } else if (original) {
            ctx.clip();
            ctx.drawImage(original, 0, 0);
        }
        ctx.restore();
    }, [brushType, brushShape, suavidad]);

    // El trazo une el punto anterior con el actual: el mouse no avisa cada
    // píxel, y un trazo rápido dejaba huecos entre sello y sello.
    const drawBrush = useCallback((e) => {
        const canvas = brushCanvasRef.current;
        const p = aLienzo(e);
        if (!canvas || !p) return;
        const r = brushSize * p.escala;
        const ctx = canvas.getContext('2d');
        const prev = ultimoRef.current;
        const paso = Math.max(1, r * (brushShape === 'round' ? 0.25 : 0.15));
        if (prev) {
            const d = Math.hypot(p.x - prev.x, p.y - prev.y);
            const n = Math.floor(d / paso);
            for (let i = 1; i <= n; i++) sello(ctx, prev.x + ((p.x - prev.x) * i) / n, prev.y + ((p.y - prev.y) * i) / n, r);
            if (n === 0) return;   // muy cerca del anterior: no se acumula
        } else {
            sello(ctx, p.x, p.y, r);
        }
        ultimoRef.current = { x: p.x, y: p.y };
    }, [aLienzo, brushSize, brushShape, sello]);

    // Guarda el lienzo antes de cambiarlo, para «Deshacer».
    const guardarPaso = useCallback(() => {
        const canvas = brushCanvasRef.current;
        if (!canvas || !canvas.width) return;
        const h = historialRef.current;
        h.push(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height));
        if (h.length > MAX_DESHACER) h.shift();
        setPasos(h.length);
    }, []);

    const deshacer = useCallback(() => {
        const canvas = brushCanvasRef.current;
        const previo = historialRef.current.pop();
        if (canvas && previo) canvas.getContext('2d').putImageData(previo, 0, 0);
        setPasos(historialRef.current.length);
        setLimpiezaVacia(false);
    }, []);

    const limpiarElBorde = () => {
        const canvas = brushCanvasRef.current;
        if (!canvas || !canvas.width) return;
        const ctx = canvas.getContext('2d');
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        guardarPaso();
        const n = limpiarBorde(img);
        if (n) ctx.putImageData(img, 0, 0);
        else { historialRef.current.pop(); setPasos(historialRef.current.length); }
        setLimpiezaVacia(n === 0);
    };

    // Rectas: borra afuera o adentro de la figura marcada con clics.
    const borrarFigura = (lado) => {
        const canvas = brushCanvasRef.current;
        if (!canvas || puntos.length < 3) return;
        guardarPaso();
        const ctx = canvas.getContext('2d');
        ctx.save();
        ctx.globalCompositeOperation = lado === 'afuera' ? 'destination-in' : 'destination-out';
        ctx.beginPath();
        puntos.forEach((q, i) => (i ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
        ctx.closePath();
        ctx.fillStyle = 'rgba(0,0,0,1)';
        ctx.fill();
        ctx.restore();
        setPuntos([]);
    };

    const usarVarita = (p) => {
        const canvas = brushCanvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        guardarPaso();
        const n = varita(img, p.x, p.y, { tolerancia });
        if (n) ctx.putImageData(img, 0, 0);
        else { historialRef.current.pop(); setPasos(historialRef.current.length); }
    };

    const onBrushStart = useCallback((e) => {
        e.preventDefault();
        const cont = brushAreaRef.current;
        if ((espacioRef.current || e.button === 1) && cont && !e.touches) {
            arrastreRef.current = { x: e.clientX, y: e.clientY, l: cont.scrollLeft, t: cont.scrollTop };
            return;
        }
        const p = aLienzo(e);
        if (!p) return;
        setLimpiezaVacia(false);
        if (herramienta === 'rectas') { setPuntos((ps) => [...ps, { x: p.x, y: p.y }]); return; }
        if (herramienta === 'varita') { usarVarita(p); return; }
        guardarPaso();
        isDrawingRef.current = true;
        ultimoRef.current = null;
        drawBrush(e);
    }, [aLienzo, drawBrush, guardarPaso, herramienta, tolerancia]); // eslint-disable-line react-hooks/exhaustive-deps

    const onBrushMove = useCallback((e) => {
        e.preventDefault();
        const arr = arrastreRef.current;
        const cont = brushAreaRef.current;
        if (arr && cont) {
            cont.scrollLeft = arr.l - (e.clientX - arr.x);
            cont.scrollTop  = arr.t - (e.clientY - arr.y);
            return;
        }
        // Update live cursor position for preview
        const canvas = brushCanvasRef.current;
        if (canvas) {
            const rect    = canvas.getBoundingClientRect();
            const clientX = e.touches ? e.touches[0].clientX : e.clientX;
            const clientY = e.touches ? e.touches[0].clientY : e.clientY;
            setCursorPos({ x: clientX - rect.left, y: clientY - rect.top });
        }
        if (!isDrawingRef.current) return;
        drawBrush(e);
    }, [drawBrush]);

    const onBrushEnd   = useCallback(() => { isDrawingRef.current = false; ultimoRef.current = null; arrastreRef.current = null; }, []);
    const onBrushLeave = useCallback(() => { isDrawingRef.current = false; ultimoRef.current = null; arrastreRef.current = null; setCursorPos(null); }, []);

    // ── Brush zoom ─────────────────────────────────────────────────────────────
    // `ancla`: el punto bajo el mouse (fracción del lienzo) queda bajo el mouse
    // después de acercar con la rueda.
    // Los botones saltan al nivel siguiente; el pellizco es continuo.
    const cambiarZoom = useCallback((dir, ancla = null) => {
        setBrushZoom((z) => {
            const sig = dir > 0 ? ZOOM_LEVELS.find((l) => l > z + 0.01) : [...ZOOM_LEVELS].reverse().find((l) => l < z - 0.01);
            const n = sig ?? z;
            if (n !== z) anclaRef.current = ancla;
            return n;
        });
        setCursorPos(null);
    }, []);
    const handleZoomIn  = () => cambiarZoom(1);
    const handleZoomOut = () => cambiarZoom(-1);

    // Después de cambiar el zoom, mueve el área para que el ancla siga bajo el mouse.
    useEffect(() => {
        const a = anclaRef.current;
        const cont = brushAreaRef.current;
        const canvas = brushCanvasRef.current;
        anclaRef.current = null;
        if (!a || !cont || !canvas) return;
        const rect = canvas.getBoundingClientRect();
        const cr = cont.getBoundingClientRect();
        cont.scrollLeft += (rect.left + a.fx * rect.width) - (cr.left + a.mx);
        cont.scrollTop  += (rect.top + a.fy * rect.height) - (cr.top + a.my);
    }, [brushZoom]);

    // Dos dedos en el panel táctil = mover (el desplazamiento normal del área).
    // Pellizcar llega como rueda con Ctrl, y ⌘/Ctrl + rueda también: eso es
    // zoom, continuo y hacia el punto bajo el mouse. Antes toda rueda hacía zoom
    // por niveles, y el pellizco saltaba de 1× a 4× y de vuelta (2026-12-08).
    useEffect(() => {
        const cont = brushAreaRef.current;
        if (!brushMode || !cont) return undefined;
        const alGirar = (e) => {
            if (!e.ctrlKey && !e.metaKey) return;
            e.preventDefault();
            const canvas = brushCanvasRef.current;
            if (!canvas) return;
            const rect = canvas.getBoundingClientRect();
            const cr = cont.getBoundingClientRect();
            const ancla = {
                fx: (e.clientX - rect.left) / rect.width, fy: (e.clientY - rect.top) / rect.height,
                mx: e.clientX - cr.left, my: e.clientY - cr.top,
            };
            const factor = Math.exp(-Math.max(-50, Math.min(50, e.deltaY)) * 0.01);
            setBrushZoom((z) => {
                const n = zoomAcotado(z * factor);
                if (n !== z) anclaRef.current = ancla;
                return n;
            });
            setCursorPos(null);
        };
        // Safari no manda la rueda con Ctrl al pellizcar: manda gestos.
        let base = 1;
        const gInicio = (e) => { e.preventDefault(); base = 1; };
        const gCambio = (e) => {
            e.preventDefault();
            const f = e.scale / base;
            base = e.scale;
            setBrushZoom((z) => zoomAcotado(z * f));
            setCursorPos(null);
        };
        cont.addEventListener('wheel', alGirar, { passive: false });
        cont.addEventListener('gesturestart', gInicio);
        cont.addEventListener('gesturechange', gCambio);
        return () => {
            cont.removeEventListener('wheel', alGirar);
            cont.removeEventListener('gesturestart', gInicio);
            cont.removeEventListener('gesturechange', gCambio);
        };
    }, [brushMode]);

    // Atajos del retoque: ⌘Z / Ctrl+Z deshace, [ y ] cambian el tamaño,
    // Espacio sostenido + arrastrar mueve, Retroceso quita el último punto.
    useEffect(() => {
        if (!brushMode) return undefined;
        const abajo = (e) => {
            if (e.target instanceof HTMLElement && e.target.closest('input, textarea, [contenteditable="true"]')) return;
            if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); deshacer(); return; }
            if (e.key === '[') { setBrushSize((s) => Math.max(6, s - 4)); return; }
            if (e.key === ']') { setBrushSize((s) => Math.min(60, s + 4)); return; }
            if (e.key === 'Backspace') { setPuntos((ps) => ps.slice(0, -1)); return; }
            if (e.code === 'Space') { e.preventDefault(); if (!espacioRef.current) { espacioRef.current = true; setMoviendo(true); } }
        };
        const arriba = (e) => { if (e.code === 'Space') { espacioRef.current = false; arrastreRef.current = null; setMoviendo(false); } };
        window.addEventListener('keydown', abajo);
        window.addEventListener('keyup', arriba);
        return () => { window.removeEventListener('keydown', abajo); window.removeEventListener('keyup', arriba); };
    }, [brushMode, deshacer]);

    // ── Exit brush mode (commit canvas → new imageSrc) ─────────────────────────
    const exitBrushMode = () => {
        const canvas = brushCanvasRef.current;
        setBrushZoom(1); setBaseScale(1); setCursorPos(null);
        if (!canvas) { setBrushMode(false); return; }
        canvas.toBlob(blob => {
            if (blob) {
                const newUrl = URL.createObjectURL(blob);
                setImageSrc(prev => { if (prev !== originalUrl.current) URL.revokeObjectURL(prev); return newUrl; });
            }
            setBrushMode(false);
        }, 'image/png', 1);
    };

    // ── Confirm final crop ─────────────────────────────────────────────────────
    const handleConfirm = async () => {
        if (!cropPx || confirming) return;
        setConfirming(true);
        try {
            const blob = await getCroppedBlob(imageSrc, cropPx, rotation, { transparente: producto });
            onConfirm(blob);
        } catch {
            setConfirming(false);
        }
    };

    if (!imageSrc) return null;

    const bloquea = producto && calidad?.some((p) => p.bloquea);

    // Afuera del retoque, «Lo borrado» no existe: cae a negro.
    const fondoFuera = FONDOS[fondoVista].soloRetoque ? 'negro' : fondoVista;
    const selectorDeFondo = (
        <div className="flex items-center gap-2">
            <span className="text-caption font-bold text-content-3 shrink-0">Fondo</span>
            <SegmentedControl size="sm" label="Fondo para revisar el recorte" value={brushMode ? fondoVista : fondoFuera}
                onChange={(v) => v && setFondoVista(v)}
                options={Object.entries(FONDOS).filter(([, f]) => brushMode || !f.soloRetoque).map(([value, f]) => ({ value, label: f.label }))} />
        </div>
    );

    if (roto) {
        return (
            <ModalShell open onClose={onCancel} maxWidthClass="max-w-md" zClass="z-confirm" ariaLabel="La imagen no se pudo abrir">
                <div className="p-6 flex flex-col items-center text-center gap-3">
                    <ImageOff size={28} className="text-danger-text" />
                    <p className="text-body-lg font-black text-content">La imagen no se pudo abrir</p>
                    <p className="text-body-sm text-content-2">
                        El archivo está dañado o no es una imagen. Si la copiaste de internet, ábrela en su página y copia la imagen grande, no la miniatura.
                    </p>
                    <Button variant="secondary" onClick={onCancel}>Cerrar</Button>
                </div>
            </ModalShell>
        );
    }

    // ── Canvas CSS dimensions ──
    // baseScale shrinks the canvas so it fits 340px at zoom=1.
    // brushZoom multiplies from that base. Canvas pixel size never changes (only CSS size).
    const cW = canvasDims.w ? Math.round(canvasDims.w * baseScale * brushZoom) : undefined;
    const cH = canvasDims.h ? Math.round(canvasDims.h * baseScale * brushZoom) : undefined;

    // 2026-07-29: montaba su propio portal sin `role="dialog"`, sin
    // `aria-modal` y sin Escape. Pasa a `ModalShell` como los demás, con una
    // diferencia deliberada: `closeOnBackdrop={false}`. Acá un clic afuera
    // tiraría un recorte a medias sin preguntar, y el modal ya tiene dos
    // salidas explícitas (la X del encabezado y "Cancelar").
    return (
        // ── En el teléfono, PANTALLA COMPLETA (2026-07-30) ────────────────
        // No es una hoja y no debería serlo: recortar necesita ÁREA. Cuanto más
        // grande la foto, más preciso el gesto de encuadre, y una hoja le quita
        // la mitad de la pantalla justo a lo único que importa acá. Es el caso
        // donde el canónico de hoja sería peor, no mejor — pero el panel de
        // escritorio metido en un teléfono tampoco servía.
        //
        // `hojaEnTactil={false}` evita la conversión a hoja, y `max-w-none` con
        // `h-dvh` toma la pantalla. En escritorio se queda como estaba.
        <ModalShell
            open
            onClose={onCancel}
            maxWidthClass={enTactil ? 'max-w-none' : 'max-w-md'}
            hojaEnTactil={false}
            zClass="z-confirm"
            closeOnBackdrop={false}
            panelClassName={`flex flex-col overflow-hidden ${enTactil ? 'h-dvh' : ''}`}
            ariaLabel={brushMode ? 'Retocar fondo' : 'Editar foto'}
        >
            <>

                {/* ── Header ── */}
                <div className={`flex items-center justify-between px-5 border-b border-divider shrink-0
                    ${enTactil ? 'pt-[max(16px,var(--sa-top))] pb-4' : 'py-4'}`}>
                    <div>
                        <p className="text-body-lg font-black text-content">
                            {componiendo ? 'Varias fotos' : brushMode ? 'Retocar fondo' : 'Editar foto'}
                        </p>
                        <p className="text-label text-content-3 mt-0.5">
                            {componiendo
                                ? 'Agrega fotos encima, muévelas y cambia su tamaño'
                                : brushMode
                                ? 'Revisa el borde sobre negro. Limpia el borde y repasa con el pincel.'
                                : medidas ? `Original ${medidas.ancho}×${medidas.alto} px · ajusta el encuadre` : 'Ajusta el encuadre y aplica ediciones'}
                        </p>
                    </div>
                    <Button variant="secondary" size="sm" onClick={componiendo ? () => setComponiendo(false) : brushMode ? exitBrushMode : onCancel}>{brushMode || componiendo ? <ChevronLeft size={16} strokeWidth={2.5} /> : <X size={16} strokeWidth={2.5} />}</Button>
                </div>

                {componiendo ? (
                    <ComponerFotos base={imageSrc} producto={producto}
                        onListo={terminarComposicion} onCancelar={() => setComponiendo(false)} />
                ) : (<>
                {/* ── Canvas / Crop area ── */}
                <div
                    ref={brushMode ? brushAreaRef : undefined}
                    className="relative shrink-0"
                    style={{
                        height: 340,
                        overflow: brushMode ? 'auto' : 'hidden',
                        ...(brushMode ? FONDOS[fondoVista].style : {}),
                    }}
                >
                    {brushMode ? (
                        /* Scrollable brush canvas with zoom */
                        <div style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            minWidth: '100%',
                            minHeight: '100%',
                            width: 'max-content',
                            height: 'max-content',
                        }}>
                            {/* Canvas wrapper — position:relative anchors the cursor preview */}
                            {/* `overflow: hidden`: la vista previa del pincel (hasta 4× su
                                tamaño) se salía del lienzo y agrandaba el área con scroll —
                                al bajar el pincel aparecía la barra y la imagen saltaba. */}
                            <div style={{ position: 'relative', lineHeight: 0, overflow: 'hidden' }}>
                                {fondoVista === 'borrado' && origenUrl && (
                                    <>
                                        <img src={origenUrl} alt="" draggable={false}
                                            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 0.6, pointerEvents: 'none' }} />
                                        {/* El rojo sólo donde el original tenía algo: si ya venía
                                            sin fondo, lo transparente no cuenta como «borrado». */}
                                        <div style={{
                                            position: 'absolute', inset: 0, backgroundColor: 'rgba(239,68,68,0.55)', pointerEvents: 'none',
                                            maskImage: `url("${origenUrl}")`, maskSize: '100% 100%',
                                            WebkitMaskImage: `url("${origenUrl}")`, WebkitMaskSize: '100% 100%',
                                        }} />
                                    </>
                                )}
                                <canvas
                                    ref={brushCanvasRef}
                                    style={{
                                        position: 'relative',
                                        display: 'block',
                                        cursor: moviendo ? 'grab' : herramienta === 'pincel' ? 'none' : 'crosshair',
                                        touchAction: 'none',
                                        ...(cW ? { width: cW, height: cH, maxWidth: 'none' }
                                              : { maxWidth: '100%', maxHeight: 340 }),
                                    }}
                                    onMouseDown={onBrushStart}
                                    onMouseMove={onBrushMove}
                                    onMouseUp={onBrushEnd}
                                    onMouseLeave={onBrushLeave}
                                    onTouchStart={onBrushStart}
                                    onTouchMove={onBrushMove}
                                    onTouchEnd={onBrushEnd}
                                />
                                {herramienta === 'rectas' && puntos.length > 0 && canvasDims.w > 0 && (
                                    <svg viewBox={`0 0 ${canvasDims.w} ${canvasDims.h}`} preserveAspectRatio="none"
                                        style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
                                        <polygon points={puntos.map((q) => `${q.x},${q.y}`).join(' ')}
                                            fill="rgba(0,82,204,0.15)" stroke="#2f80ff" strokeWidth={2}
                                            vectorEffect="non-scaling-stroke" strokeDasharray="6 4" />
                                        {puntos.map((q, i) => (
                                            <circle key={i} cx={q.x} cy={q.y} r={5 / (baseScale * brushZoom || 1)}
                                                fill={i === 0 ? '#2f80ff' : '#fff'} stroke="#2f80ff" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                                        ))}
                                    </svg>
                                )}
                                {cursorPos && herramienta === 'pincel' && !moviendo && (
                                    <BrushCursor
                                        pos={cursorPos}
                                        shape={brushShape}
                                        size={brushSize}
                                        type={brushType}
                                    />
                                )}
                            </div>
                        </div>
                    ) : (
                        <>
                            <div
                                // Sin fondo se ve sobre el cuadriculado: desde el 2026-12-07
                                // la foto del catálogo se guarda transparente, así que
                                // esto es lo que queda (antes se pintaba blanco).
                                className={`absolute inset-0 ${bgRemoved ? '' : 'bg-[#111]'}`}
                                style={bgRemoved ? FONDOS[fondoFuera].style : undefined}
                            />
                            <Cropper
                                image={imageSrc}
                                crop={crop}
                                zoom={zoom}
                                rotation={rotation}
                                aspect={1}
                                cropShape={redondo ? 'round' : 'rect'}
                                onCropChange={setCrop}
                                onZoomChange={setZoom}
                                onCropComplete={onCropComplete}
                                style={{ containerStyle: { background: 'transparent' } }}
                            />
                        </>
                    )}
                </div>

                {/* ── Controls ── */}
                <div className="px-5 py-4 flex flex-col gap-3 shrink-0">
                    {brushMode ? (
                        <>
                            {/* Fondo + Limpiar borde + Deshacer (2026-12-08) */}
                            <div className="flex items-center gap-2 flex-wrap">
                                {selectorDeFondo}
                                <div className="ml-auto flex items-center gap-2">
                                    <Button variant="secondary" size="sm" icon={Sparkles} onClick={limpiarElBorde}
                                        title="Quita el halo blanco o gris pegado al contorno. Puedes apretarlo más de una vez.">
                                        Limpiar borde
                                    </Button>
                                    <Button variant="secondary" size="sm" icon={Undo2} disabled={!pasos} onClick={deshacer}>Deshacer</Button>
                                </div>
                            </div>
                            {limpiezaVacia && (
                                <p className="text-caption text-content-3">El borde ya está limpio. Lo que quede, bórralo con el pincel.</p>
                            )}

                            {/* Herramienta + Listo (2026-12-08) */}
                            <div className="flex items-center gap-2">
                                <SegmentedControl size="sm" label="Herramienta de retoque" value={herramienta}
                                    onChange={(v) => { if (v) { setHerramienta(v); setPuntos([]); } }}
                                    options={[
                                        { value: 'pincel', label: 'Pincel' },
                                        { value: 'rectas', label: 'Rectas' },
                                        { value: 'varita', label: 'Varita' },
                                    ]} />
                                <Button tone="success" icon={Check} onClick={exitBrushMode} className="ml-auto">Listo</Button>
                            </div>

                            {herramienta === 'pincel' && (<>
                            {/* Borrar / Restaurar */}
                            <div className="flex items-center gap-2">
                                <div className="flex rounded-2xl border border-divider p-0.5 gap-0.5">
                                    <button
                                        onClick={() => setBrushType('erase')}
                                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-label font-bold transition-all ${
                                            brushType === 'erase' ? 'bg-chart-8-solid text-white' : 'text-content-3 hover:text-content-2'
                                        }`}>
                                        <Eraser size={11} strokeWidth={2} /> Borrar
                                    </button>
                                    <button
                                        onClick={() => setBrushType('restore')}
                                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-label font-bold transition-all ${
                                            brushType === 'restore' ? 'bg-brand text-white' : 'text-content-3 hover:text-content-2'
                                        }`}>
                                        <Paintbrush size={11} strokeWidth={2} /> Restaurar
                                    </button>
                                </div>
                            </div>

                            {/* Row 2: Brush shape + Zoom */}
                            <div className="flex items-center gap-3">

                                {/* Shape selector */}
                                <span className="text-caption font-bold text-content-3 shrink-0">Forma</span>
                                <div className="flex rounded-xl border border-divider p-0.5 gap-0.5">
                                    {/* Round */}
                                    <button
                                        onClick={() => setBrushShape('round')}
                                        title="Redonda"
                                        className={`w-8 h-7 flex items-center justify-center rounded-lg transition-all ${
                                            brushShape === 'round' ? 'bg-chart-8-solid text-white' : 'text-content-3 hover:text-content-2'
                                        }`}>
                                        <span style={{
                                            display: 'inline-block', width: 9, height: 9,
                                            borderRadius: '50%', background: 'currentColor',
                                        }} />
                                    </button>
                                    {/* Horizontal */}
                                    <button
                                        onClick={() => setBrushShape('h')}
                                        title="Recta horizontal"
                                        className={`w-8 h-7 flex items-center justify-center rounded-lg transition-all ${
                                            brushShape === 'h' ? 'bg-chart-8-solid text-white' : 'text-content-3 hover:text-content-2'
                                        }`}>
                                        <span style={{
                                            display: 'inline-block', width: 16, height: 3,
                                            background: 'currentColor', borderRadius: 1.5,
                                        }} />
                                    </button>
                                    {/* Vertical */}
                                    <button
                                        onClick={() => setBrushShape('v')}
                                        title="Recta vertical"
                                        className={`w-8 h-7 flex items-center justify-center rounded-lg transition-all ${
                                            brushShape === 'v' ? 'bg-chart-8-solid text-white' : 'text-content-3 hover:text-content-2'
                                        }`}>
                                        <span style={{
                                            display: 'inline-block', width: 3, height: 16,
                                            background: 'currentColor', borderRadius: 1.5,
                                        }} />
                                    </button>
                                </div>

                                {/* Zoom */}
                                <div className="ml-auto flex items-center gap-1">
                                    <span className="text-caption font-bold text-content-3 shrink-0 mr-1">Zoom</span>
                                    <Button variant="secondary" size="xs" icon={Minus} disabled={brushZoom <= ZOOM_MIN + 0.01} iconOnly onClick={handleZoomOut} />
                                    <span className="text-label font-black text-content-2 w-8 text-center tabular-nums">
                                        {Number(brushZoom.toFixed(1))}×
                                    </span>
                                    <Button variant="secondary" size="xs" icon={Plus} disabled={brushZoom >= ZOOM_MAX - 0.01} iconOnly onClick={handleZoomIn} />
                                </div>
                            </div>

                            {/* Row 3: Brush size slider */}
                            <div className="flex items-center gap-3">
                                <span className="shrink-0 rounded-full bg-content-3 block" style={{ width: 6, height: 6 }} />
                                <input
                                    type="range" min={6} max={60} step={1}
                                    value={brushSize}
                                    onChange={e => setBrushSize(Number(e.target.value))}
                                    className="flex-1 accent-brand cursor-pointer"
                                />
                                <span
                                    className="shrink-0 rounded-full bg-content-3 block"
                                    style={{ width: Math.max(8, brushSize * 0.5), height: Math.max(8, brushSize * 0.5) }}
                                />
                            </div>

                            {/* Suavidad del borde (sólo la forma redonda) */}
                            <div className="flex items-center gap-3">
                                <span className="text-caption font-bold text-content-3 shrink-0 w-16">Suavidad</span>
                                <input
                                    type="range" min={0} max={100} step={5}
                                    value={suavidad}
                                    disabled={brushShape !== 'round'}
                                    aria-label="Suavidad del borde del pincel"
                                    onChange={e => setSuavidad(Number(e.target.value))}
                                    className="flex-1 accent-brand cursor-pointer disabled:opacity-40"
                                />
                                <span className="text-caption text-content-3 w-12 text-right tabular-nums">{brushShape === 'round' ? `${suavidad}%` : 'Recta'}</span>
                            </div>
                            </>)}

                            {herramienta === 'rectas' && (
                                <div className="flex flex-col gap-2">
                                    <p className="text-caption text-content-3">
                                        {puntos.length < 3
                                            ? 'Haz clic en cada esquina del producto. Con 3 o más puntos puedes borrar.'
                                            : `${puntos.length} puntos. Borra lo de afuera o lo de adentro.`}
                                    </p>
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <Button size="sm" tone="danger" disabled={puntos.length < 3} onClick={() => borrarFigura('afuera')}>Borrar afuera</Button>
                                        <Button size="sm" variant="secondary" disabled={puntos.length < 3} onClick={() => borrarFigura('adentro')}>Borrar adentro</Button>
                                        <Button size="sm" variant="ghost" disabled={!puntos.length} onClick={() => setPuntos((ps) => ps.slice(0, -1))}>Quitar último</Button>
                                        <Button size="sm" variant="ghost" disabled={!puntos.length} onClick={() => setPuntos([])}>Empezar de nuevo</Button>
                                    </div>
                                </div>
                            )}

                            {herramienta === 'varita' && (
                                <div className="flex flex-col gap-2">
                                    <p className="text-caption text-content-3">Haz clic en un resto de fondo: borra todo lo pegado que tenga ese color.</p>
                                    <div className="flex items-center gap-3">
                                        <span className="text-caption font-bold text-content-3 shrink-0 w-16">Tolerancia</span>
                                        <input
                                            type="range" min={5} max={80} step={5}
                                            value={tolerancia}
                                            aria-label="Tolerancia de la varita"
                                            onChange={e => setTolerancia(Number(e.target.value))}
                                            className="flex-1 accent-brand cursor-pointer"
                                        />
                                        <span className="text-caption text-content-3 w-8 text-right tabular-nums">{tolerancia}</span>
                                    </div>
                                </div>
                            )}

                            {herramienta !== 'pincel' && (
                                <div className="flex items-center gap-1 justify-end">
                                    <span className="text-caption font-bold text-content-3 shrink-0 mr-1">Zoom</span>
                                    <Button variant="secondary" size="xs" icon={Minus} disabled={brushZoom <= ZOOM_MIN + 0.01} iconOnly onClick={handleZoomOut} />
                                    <span className="text-label font-black text-content-2 w-8 text-center tabular-nums">{Number(brushZoom.toFixed(1))}×</span>
                                    <Button variant="secondary" size="xs" icon={Plus} disabled={brushZoom >= ZOOM_MAX - 0.01} iconOnly onClick={handleZoomIn} />
                                </div>
                            )}

                            <p className="text-micro text-content-3 hidden md:block">
                                Dos dedos: mover · Pellizcar o ⌘ + rueda: zoom · ⌘Z: deshacer · [ ]: tamaño del pincel
                            </p>
                        </>
                    ) : (
                        <>
                            {/* Zoom slider */}
                            <div className="flex items-center gap-2.5">
                                <ZoomOut size={13} className="text-content-3 shrink-0" />
                                <input
                                    type="range" min={1} max={3} step={0.01}
                                    value={zoom}
                                    onChange={e => setZoom(Number(e.target.value))}
                                    className="flex-1 accent-brand cursor-pointer"
                                />
                                <ZoomIn size={13} className="text-content-3 shrink-0" />
                            </div>

                            {/* Rotation */}
                            <div className="flex items-center gap-2">
                                <span className="text-caption font-bold text-content-3 shrink-0">Rotar</span>
                                <Button variant="secondary" icon={RotateCcw} onClick={rotateLeft}>90° izq</Button>
                                <Button variant="secondary" icon={RotateCw} onClick={rotateRight}>90° der</Button>
                                {rotation !== 0 && (
                                    <span className="ml-auto text-caption font-bold text-brand-text">{rotation}°</span>
                                )}
                            </div>

                            {bgRemoved && selectorDeFondo}

                            {/* Background removal */}
                            <div className="flex gap-2">
                                <button
                                    onClick={() => handleRemoveBg()}
                                    disabled={bgRemoving || bgRemoved}
                                    className={`flex-1 flex items-center justify-center gap-2 py-2.5 rounded-2xl text-body-sm font-bold transition-all border ${
                                        bgRemoved
                                            ? 'bg-success/10 text-success border-success/30 cursor-default'
                                            : bgRemoving
                                                ? 'bg-surface-card-hover text-content-3 border-divider cursor-wait'
                                                : bgError
                                                    ? 'bg-danger/10 text-danger border-danger/30 hover:bg-danger/20'
                                                    : 'bg-surface-card-hover text-content-2 border-divider hover:bg-chart-3/10 hover:text-chart-3-text hover:border-chart-3/30'
                                    }`}>
                                    {bgRemoving
                                        ? <><Loader2 size={13} className="animate-spin" /> Procesando…</>
                                        : bgRemoved
                                            ? <><Check size={13} /> Fondo eliminado</>
                                            : bgError
                                                ? 'Reintentar quitar fondo'
                                                : <><Scissors size={13} /> Quitar fondo</>}
                                </button>

                                {/* En el catálogo, siempre: borrar a mano también sirve
                                    cuando el fondo no se pudo quitar solo. */}
                                {(bgRemoved || producto) && (
                                    <Button tone="chart-3" icon={Paintbrush} disabled={bgRemoving || encuadrando} title="Retocar bordes del fondo con pincel" onClick={() => setBrushMode(true)}>Retocar</Button>
                                )}

                                {bgRemoved && (
                                    <Button variant="secondary" icon={RotateCcw} title="Restaurar imagen original" iconOnly onClick={handleReset} />
                                )}
                            </div>

                            {/* La caja y el blíster en una sola foto. */}
                            <Button variant="secondary" icon={Layers} disabled={bgRemoving || encuadrando}
                                title="Agregar otra foto encima: moverla y cambiarle el tamaño" onClick={() => setComponiendo(true)}>
                                Agregar otra foto
                            </Button>

                            {producto && (
                                <Button variant="secondary" icon={encuadrando ? Loader2 : Focus} disabled={encuadrando || bgRemoving}
                                    title="Recorta el producto y lo centra con el mismo margen que las demás fotos" onClick={() => encuadrar(imageSrc, !bgRemoved && !!medidas?.fondoPlano)}>
                                    {encuadrando ? 'Encuadrando…' : 'Encuadrar producto'}
                                </Button>
                            )}
                            {bgError && <Notice variant="danger" compact>{bgError}</Notice>}
                            {sinProducto && <Notice variant="warning" compact>No se distingue el producto del fondo. Encuádralo a mano con el zoom.</Notice>}
                            {producto && calidad?.map((p) => (
                                <Notice key={p.clave} variant={p.bloquea ? 'danger' : 'warning'} compact>{p.texto}</Notice>
                            ))}

                            {bgRemoving && (descarga != null ? (
                                <div className="space-y-1 -mt-1" role="status">
                                    <div className="h-1.5 rounded-full bg-surface-card-hover overflow-hidden">
                                        <div className="h-full bg-brand transition-[width] duration-[var(--dur-base)]" style={{ width: `${Math.round(descarga * 100)}%` }} />
                                    </div>
                                    <p className="text-caption text-content-3 text-center">
                                        Preparando la herramienta: {Math.round(descarga * 100)}%. Sólo la primera vez en esta computadora.
                                    </p>
                                </div>
                            ) : (
                                <p className="text-caption text-content-3 text-center -mt-1" role="status">
                                    Quitando el fondo…
                                </p>
                            ))}
                        </>
                    )}
                </div>

                {/* ── Footer — only in crop mode ── */}
                {!brushMode && (
                    <div className="flex items-center justify-end gap-2 px-5 py-4 border-t border-divider shrink-0">
                        <Button variant="secondary" onClick={onCancel}>Cancelar</Button>
                        <Button disabled={confirming || !cropPx || bloquea} onClick={handleConfirm}>{confirming
                                ? <><Loader2 size={12} className="animate-spin" /> Guardando…</>
                                : 'Guardar foto'}</Button>
                    </div>
                )}
                </>)}
            </>
        </ModalShell>
    );
}
