import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useMotionValue, useTransform } from 'framer-motion';
import { ArrowLeft, ArrowRight, CheckCircle2, FlaskConical, Package, PencilLine, SkipForward, Undo2 } from 'lucide-react';
import Button from '../../components/common/Button';
import Badge from '../../components/common/Badge';
import Notice from '../../components/common/Notice';
import FotoMiniatura from '../../components/common/FotoMiniatura';
import { EmptyState, SkeletonText } from '../../components/common/StateViews';
import useCoarsePointer from '../../plataforma/useCoarsePointer';
import { useMotionConfig } from '../../plataforma/useMotionConfig';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { formatQty } from '@nucleo/utils/formatNumber';
import { PRINCIPIO_PRESETS } from '@nucleo/utils/edicionDeProducto';
import { normalizarConcentracion, normalizarPrincipio } from '@nucleo/utils/concentracion';
import { confirmarRevision, fetchColaDeCarga, fetchColaDeRevision, fetchMismoPrincipio } from '@nucleo/data/fotosProductos';

// ═══════════════════════════════════════════════════════════════════════════
// Revisar lo completado (2026-12-07) — una tarjeta por producto.
//
// Pedido del usuario: en «Completados», pasar uno por uno y decir «este está
// bien» o abrirlo para corregir, y saber cuáles quedaron confirmados.
//
// La foto del catálogo es JPG (sin transparencia): se guarda SOBRE BLANCO, y
// la app de clientes la pinta siempre dentro de una tarjeta blanca
// (`apps/clientes/componentes/FotoProducto.js`), también en modo oscuro. La
// primera versión la ponía sobre negro pelado y el blanco del JPG se leía como
// un defecto: el usuario mandó a corregir una foto que estaba bien
// (2026-12-07). Ahora se muestra como la ve el cliente; lo que delata un
// problema es un recuadro gris o crema DENTRO del blanco.
//
// La foto y el principio activo sirven para buscar alternativas, confirmar en
// sala que el producto es el correcto, y para las apps (sobre todo la de
// clientes). Por eso la tarjeta muestra también la copia chica —la que pintan
// las listas y la app— y los otros productos con el MISMO principio activo:
// si la molécula quedó mal escrita, el producto no sale como alternativa.
//
// La confirmación vale para lo que había al confirmar: si alguien lo vuelve a
// guardar, el producto vuelve a «por revisar» (`cola_revision_carga`).
//
// Teclado: → se ve bien · ← corregir · ↓ después. En el teléfono, deslizar.
// ═══════════════════════════════════════════════════════════════════════════

const avisar = (titulo, texto, tipo = 'error') => useToastStore.getState().showToast(titulo, texto, tipo);
const UMBRAL = 120;   // px de arrastre para decidir

// Una foto JPG no tiene transparencia: el fondo blanco quedó pegado. Desde el
// 2026-12-07 se guardan en WebP/PNG, y el lote de esa noche le quitó el blanco
// a las que pudo; las que no, siguen en JPG y se corrigen a mano.
const conFondoPegado = (url) => typeof url === 'string' && /\.jpe?g(\?|$)/i.test(url);

export default function RevisarCompletados({ puedeEditar, onCorregir, recienGuardado }) {
    const esTactil = useCoarsePointer();
    const m = useMotionConfig();
    const [cola, setCola] = useState(null);
    const [cuentas, setCuentas] = useState({ pendientes: 0, confirmados: 0 });
    const [anteriores, setAnteriores] = useState([]);    // los ya decididos en esta visita, para volver
    const [direccion, setDireccion] = useState(0);
    const [enviando, setEnviando] = useState(false);
    const saltados = useRef(new Set());

    const cargar = useCallback(async () => {
        try {
            const r = await fetchColaDeRevision({ limite: 30, saltar: [...saltados.current] });
            setCuentas({ pendientes: r.pendientes, confirmados: r.confirmados });
            setCola((prev) => {
                // Lo que ya está en pantalla se queda primero (no salta la tarjeta actual).
                const actual = prev?.[0];
                const resto = r.filas.filter((f) => f.id !== actual?.id);
                return actual && !saltados.current.has(actual.id) ? [actual, ...resto] : resto;
            });
        } catch (err) {
            setCola((prev) => prev ?? []);
            avisar('Revisar completados', mensajeAmigable(err));
        }
    }, []);
    useEffect(() => { cargar(); }, [cargar]);

    // Volvió de corregir: la tarjeta de ese producto, releída, va primero para confirmarla.
    useEffect(() => {
        if (!recienGuardado) return;
        let vivo = true;
        fetchColaDeCarga({ ids: [recienGuardado], limite: 1 }).then(([fila]) => {
            if (!vivo || !fila) return;
            setCola((prev) => [fila, ...(prev || []).filter((f) => f.id !== fila.id)]);
            cargar();
        }).catch((err) => console.error('RevisarCompletados: no se pudo releer el producto', err));
        return () => { vivo = false; };
    }, [recienGuardado]); // eslint-disable-line react-hooks/exhaustive-deps

    const actual = cola?.[0] ?? null;

    const quitarActual = (dir) => {
        setDireccion(dir);
        setAnteriores((prev) => [actual, ...prev].slice(0, 20));
        setCola((prev) => {
            const resto = (prev || []).slice(1);
            if (resto.length < 5) setTimeout(cargar, 0);
            return resto;
        });
    };

    const bien = async () => {
        if (!actual || enviando || !puedeEditar) return;
        setEnviando(true);
        try {
            await confirmarRevision(actual.id, { producto: actual.nombre });
            setCuentas((c) => ({ pendientes: Math.max(0, c.pendientes - 1), confirmados: c.confirmados + 1 }));
            quitarActual(1);
        } catch (err) {
            avisar('No se pudo confirmar', mensajeAmigable(err));
        } finally {
            setEnviando(false);
        }
    };
    const corregir = () => { if (actual && puedeEditar) onCorregir(actual); };
    const despues = () => {
        if (!actual) return;
        saltados.current.add(actual.id);
        quitarActual(0);
    };
    const volver = () => {
        const [prev, ...resto] = anteriores;
        if (!prev) return;
        saltados.current.delete(prev.id);
        setDireccion(0);
        setAnteriores(resto);
        setCola((c) => [prev, ...(c || []).filter((f) => f.id !== prev.id)]);
    };

    // Las flechas del teclado, mientras no se esté escribiendo en un campo.
    const teclas = useRef({});
    teclas.current = { bien, corregir, despues };
    useEffect(() => {
        const alTeclear = (e) => {
            const t = e.target;
            if (t?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.key === 'ArrowRight') { e.preventDefault(); teclas.current.bien(); }
            else if (e.key === 'ArrowLeft') { e.preventDefault(); teclas.current.corregir(); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); teclas.current.despues(); }
        };
        document.addEventListener('keydown', alTeclear);
        return () => document.removeEventListener('keydown', alTeclear);
    }, []);

    const total = cuentas.pendientes + cuentas.confirmados;
    const pct = total ? Math.round((cuentas.confirmados / total) * 100) : 0;

    return (
        <section className="space-y-3">
            <div data-surface="card" className="p-3 md:p-4 space-y-2">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                    <p className="text-label font-semibold text-content-2">
                        {`${formatQty(cuentas.pendientes)} por revisar · ${formatQty(cuentas.confirmados)} confirmados`}
                    </p>
                    {anteriores.length > 0 && (
                        <Button variant="ghost" size="sm" icon={Undo2} onClick={volver}>Volver al anterior</Button>
                    )}
                </div>
                <div className="h-1.5 rounded-full bg-surface-card-hover overflow-hidden" role="progressbar"
                    aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Confirmados">
                    <div className="h-full bg-success rounded-full transition-[width] duration-[var(--dur-lento)]" style={{ width: `${pct}%` }} />
                </div>
            </div>

            {!puedeEditar && (
                <Notice variant="warning">Puedes ver los productos, pero no tienes permiso para confirmarlos ni corregirlos.</Notice>
            )}

            {cola == null ? (
                <div data-surface="card" className="p-5"><SkeletonText lines={8} /></div>
            ) : !actual ? (
                <div data-surface="card" className="p-5">
                    <EmptyState icon={CheckCircle2} title="Sin productos por revisar"
                        subtitle={saltados.current.size
                            ? `Dejaste ${saltados.current.size} para después.`
                            : 'Todo lo completado está confirmado.'}
                        action={saltados.current.size ? (
                            <Button variant="secondary" onClick={() => { saltados.current = new Set(); setCola(null); cargar(); }}>
                                Ver los que dejé para después
                            </Button>
                        ) : null} />
                </div>
            ) : (
                <div className="relative">
                    <AnimatePresence mode="popLayout" initial={false} custom={direccion}>
                        <TarjetaDeRevision key={actual.id} producto={actual} direccion={direccion} m={m}
                            puedeEditar={puedeEditar} esTactil={esTactil} enviando={enviando}
                            onBien={bien} onCorregir={corregir} onDespues={despues} />
                    </AnimatePresence>
                </div>
            )}
        </section>
    );
}

// ── Una tarjeta: arrastrable a la derecha (bien) o a la izquierda (corregir) ──
const TarjetaDeRevision = React.forwardRef(function TarjetaDeRevision(
    { producto, direccion, m, puedeEditar, esTactil, enviando, onBien, onCorregir, onDespues }, ref,
) {
    const x = useMotionValue(0);
    const giro = useTransform(x, [-300, 0, 300], m.decorative ? [-6, 0, 6] : [0, 0, 0]);
    const tonoBien = useTransform(x, [0, UMBRAL], [0, 1]);
    const tonoCorregir = useTransform(x, [-UMBRAL, 0], [1, 0]);
    const arrastrable = puedeEditar && m.level !== 'reduced';

    return (
        <motion.article ref={ref} data-surface="card" className="relative p-4 md:p-5 space-y-4 touch-pan-y"
            style={{ x, rotate: giro }}
            drag={arrastrable ? 'x' : false} dragSnapToOrigin dragElastic={0.6}
            onDragEnd={(_, info) => {
                if (info.offset.x > UMBRAL) onBien();
                else if (info.offset.x < -UMBRAL) onCorregir();
            }}
            initial={m.level === 'reduced' ? false : { opacity: 0, scale: 0.97 }}
            animate={{ opacity: 1, scale: 1, transition: m.spring }}
            exit={m.level === 'reduced'
                ? { opacity: 0, transition: { duration: 0 } }
                : { opacity: 0, x: direccion * 360, transition: { duration: m.duration || 0.2 } }}>

            {arrastrable && (
                <>
                    <motion.span style={{ opacity: tonoBien }} aria-hidden
                        className="pointer-events-none absolute top-4 left-4 z-tabs">
                        <Badge tone="solid" variant="success" icon={CheckCircle2}>Se ve bien</Badge>
                    </motion.span>
                    <motion.span style={{ opacity: tonoCorregir }} aria-hidden
                        className="pointer-events-none absolute top-4 right-4 z-tabs">
                        <Badge tone="solid" variant="warning" icon={PencilLine}>Corregir</Badge>
                    </motion.span>
                </>
            )}

            <header className="min-w-0">
                <h2 className="text-title font-bold text-content leading-tight">{producto.nombre}</h2>
                <p className="text-caption text-content-3 mt-0.5">
                    {[producto.laboratorio, producto.codigo_barras && `Código ${producto.codigo_barras}`].filter(Boolean).join(' · ') || 'Sin laboratorio'}
                </p>
            </header>

            <FotoEnDosFondos src={producto.foto_url} nombre={producto.nombre} />

            {conFondoPegado(producto.foto_url) && (
                <Notice variant="warning" compact>
                    Esta foto todavía tiene el fondo blanco pegado. Ábrela con Corregir, usa «Quitar fondo» y guárdala.
                </Notice>
            )}

            <Principios producto={producto} />

            <MismoPrincipio producto={producto} />

            <footer className="grid grid-cols-3 gap-2 pt-1">
                <Button variant="secondary" icon={esTactil ? PencilLine : ArrowLeft} onClick={onCorregir}
                    disabled={!puedeEditar || enviando} title="Abrirlo para cambiar la foto o el principio activo (←)">
                    Corregir
                </Button>
                <Button variant="ghost" icon={SkipForward} onClick={onDespues} disabled={enviando} title="Dejarlo para después (↓)">
                    Después
                </Button>
                <Button variant="primary" icon={esTactil ? CheckCircle2 : ArrowRight} loading={enviando}
                    onClick={onBien} disabled={!puedeEditar} title="Confirmar que la foto y el principio están bien (→)">
                    Se ve bien
                </Button>
            </footer>
            {!esTactil && puedeEditar && (
                <p className="text-micro text-content-3 text-center">→ se ve bien · ← corregir · ↓ después</p>
            )}
            {esTactil && puedeEditar && (
                <p className="text-micro text-content-3 text-center">Desliza a la derecha si se ve bien, a la izquierda para corregir.</p>
            )}
        </motion.article>
    );
});

// ── La foto sobre blanco y como la ve el cliente en modo oscuro ──────────────
// Los fondos son FIJOS a propósito (excepción en design-gate): lo que se
// revisa es cómo queda la foto donde se usa, no sobre el tema de quien mira.
export function FotoEnDosFondos({ src, nombre, compacta = false }) {
    const alto = compacta ? 'h-36' : 'h-56 md:h-72';
    if (!src) {
        return (
            <div className={`flex flex-col items-center justify-center gap-2 rounded-[var(--card-radius)] bg-surface-card-hover text-content-3 ${alto}`}>
                <Package size={32} />
                <span className="text-caption">Sin foto</span>
            </div>
        );
    }
    const foto = (alt) => <img src={src} alt={alt} className="max-h-full max-w-full object-contain" draggable={false} />;
    return (
        <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
                <figure className="space-y-1 min-w-0">
                    <div className={`bg-white ${alto} rounded-[var(--card-radius)] border border-divider flex items-center justify-center p-3 overflow-hidden`}>
                        {foto(`${nombre} sobre blanco`)}
                    </div>
                    <figcaption className="text-micro text-content-3">Sobre blanco</figcaption>
                </figure>
                <figure className="space-y-1 min-w-0">
                    <div className={`bg-black ${alto} rounded-[var(--card-radius)] border border-divider flex items-center justify-center p-3 overflow-hidden`}>
                        <div className="bg-white h-full w-full rounded-2xl flex items-center justify-center p-2.5 overflow-hidden">
                            {foto(`${nombre} en la app de clientes con modo oscuro`)}
                        </div>
                    </div>
                    <figcaption className="text-micro text-content-3">En la app, modo oscuro</figcaption>
                </figure>
            </div>
            {!compacta && (
                <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-micro text-content-3">Miniatura de listas y de la app:</span>
                    <span className="bg-black rounded-lg p-1.5">
                        <span className="block bg-white rounded-md p-1">
                            <FotoMiniatura src={src} lado={44} alt="" className="object-contain" />
                        </span>
                    </span>
                    <span className="text-micro text-content-3">Si se nota un recuadro gris dentro del blanco, corrígela.</span>
                </div>
            )}
        </div>
    );
}

function Principios({ producto }) {
    const lista = producto.principios || [];
    const preset = lista.length === 1 && PRINCIPIO_PRESETS.includes(lista[0].nombre) ? lista[0].nombre : null;
    return (
        <div className="space-y-1.5">
            <p className="text-label font-semibold text-content-2 flex items-center gap-1.5"><FlaskConical size={14} /> Principio activo</p>
            {preset ? (
                <Badge variant="neutral">{preset}</Badge>
            ) : lista.length ? (
                <div className="flex flex-wrap gap-1.5">
                    {lista.map((p, i) => (
                        <Badge key={`${p.nombre}-${i}`} variant="chart-3">
                            {[normalizarPrincipio(p.nombre), normalizarConcentracion(p.concentracion)].filter(Boolean).join(' ')}
                        </Badge>
                    ))}
                </div>
            ) : producto.principio_activo ? (
                <Badge variant="chart-3">{producto.principio_activo}</Badge>
            ) : (
                <Badge variant="warning">Sin principio activo</Badge>
            )}
        </div>
    );
}

// Con qué otros productos queda agrupado: las alternativas que se ofrecen.
function MismoPrincipio({ producto }) {
    const [estado, setEstado] = useState(null);
    useEffect(() => {
        let vivo = true;
        fetchMismoPrincipio(producto.id, producto.principio_activo)
            .then((r) => { if (vivo) setEstado(r); })
            .catch((err) => { if (vivo) setEstado({ filas: [], total: 0, error: mensajeAmigable(err) }); });
        return () => { vivo = false; };
    }, [producto.id, producto.principio_activo]);

    const texto = (producto.principio_activo || '').trim();
    if (!texto || PRINCIPIO_PRESETS.includes(texto)) return null;
    return (
        <div className="space-y-1.5 pt-3 border-t border-divider">
            <p className="text-label font-semibold text-content-2">
                {estado == null ? 'Alternativas con el mismo principio…'
                    : estado.total ? `Alternativas con el mismo principio (${formatQty(estado.total)})`
                        : 'Ningún otro producto tiene este mismo principio activo'}
            </p>
            {estado?.error && <p className="text-caption text-warning-text">{estado.error}</p>}
            {estado?.filas?.length > 0 && (
                <ul className="flex flex-wrap gap-1.5">
                    {estado.filas.map((f) => (
                        <li key={f.id} className="flex items-center gap-1.5 rounded-lg bg-surface-card-hover px-1.5 py-1 max-w-[16rem]">
                            {f.foto_url
                                ? <FotoMiniatura src={f.foto_url} lado={24} alt="" className="rounded object-contain" />
                                : <Package size={16} className="text-content-3 shrink-0" />}
                            <span className="text-caption text-content truncate">{f.nombre}</span>
                        </li>
                    ))}
                </ul>
            )}
            {estado && !estado.total && (
                <p className="text-micro text-content-3">Si debería tener alternativas, revisa cómo está escrito el principio.</p>
            )}
        </div>
    );
}
