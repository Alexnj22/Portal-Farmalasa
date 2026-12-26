import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Ban, Banknote, Check, Image, Inbox, Landmark, Package, Printer, Send } from 'lucide-react';
import Badge from '../common/Badge';
import AvatarConEstado from '../common/AvatarConEstado';
import Button from '../common/Button';
import LiquidModal from '../common/LiquidModal';
import Notice from '../common/Notice';
import PromptModal from '../common/PromptModal';
import { SkeletonText } from '../common/StateViews';
import PhotoLightbox from '../common/PhotoLightbox';
import {
    anularBolsa, anularLaSalidaDeBolsa, fetchDiferenciaDeUnCorte, fetchEstadosDeDiferenciaDeCortes, fetchEventosDeBolsa, fetchSalidasDeBolsa,
} from '@nucleo/data/bolsas';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { getSignedFileUrl } from '@nucleo/utils/storageFiles';
import useCerrarBolsa from '@nucleo/hooks/useCerrarBolsa';
import { useAuth } from '@nucleo/context/AuthContext';
import { useToastStore } from '@nucleo/store/toastStore';
import { hora12, fechaHora12 } from '@nucleo/utils/hora';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { ACCION_DE_BOLSA, COMO_SE_IDENTIFICO, rotuloDeCaja } from '@nucleo/utils/bolsasTexto';
import { contadoDeBolsa } from '@nucleo/utils/bolsasReparto';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { ESTADO_DIFERENCIA_ROTULO, VIA_LARGO } from '@nucleo/utils/diferenciasDeCaja';

/**
 * Todo lo que le pasó a una bolsa, y las dos correcciones que existen.
 *
 * Nació de la auditoría previa a probar en sala (2026-08-15), que encontró tres
 * cosas escritas y sin camino en la pantalla:
 *
 * 1. **La foto del comprobante se subía y no se podía ver.** O sea que
 *    administración recibía una bolsa con un vale de $500 respaldado por una
 *    boleta que nadie podía abrir desde el portal: la mitad del control escrita
 *    y la otra mitad invisible.
 * 2. **Anular una bolsa no tenía botón.** Desde que la bolsa nace sola al
 *    confirmar el corte, anularla es la ÚNICA corrección posible — sin eso, una
 *    bolsa creada por un corte que no correspondía se quedaba para siempre.
 * 3. **La bitácora tampoco.** Las columnas de la bolsa guardan la última
 *    decisión; quién hizo qué y cuándo sólo vive en `bolsas_eventos`.
 *
 * Las dos anulaciones exigen motivo y sólo valen mientras la bolsa siga en la
 * sala: una vez entregada el dinero lo tiene otro, y la corrección es del
 * conteo, no de acá. Eso lo rechaza el servidor; la pantalla no ofrece el botón.
 *
 * **Corregir un vale es anularlo y volver a registrarlo — editarlo no existe, y
 * es a propósito** (decisión del usuario, 2026-08-19). El monto, el motivo, la
 * entidad y el número de boleta salen IMPRESOS en el vale que está dentro de la
 * bolsa, y ese papel es el que administración lee: editarlos dejaría la pantalla
 * diciendo una cosa y el papel otra, sin nada que lo delate.
 *
 * Y por lo mismo, **anular un vale reimprime la etiqueta de afuera**: el saldo
 * cambió en ese instante, así que la que está pegada pasó a decir un efectivo
 * que ya no es —de menos, que es el peor lado: administración cuenta contra ese
 * número—. Es el mismo cierre que ya hacía una salida (`imprimirTrasLaSalida`)
 * y que acá faltaba.
 */

const selloDeTiempo = (iso) => (iso ? fechaHora12(iso) : '');

/** dd/mm/aaaa: la fecha del corte llega como `2026-08-15` y así se leía en
 *  pantalla. Se arma a mano y no con `Date` para que el huso no la corra un día. */
const fechaCorta = (f) => fechaNumerica(f, { vacio: '' });

// Los rótulos de cómo se identificó y de cada acción de la bitácora viven en
// el núcleo (`bolsasTexto`): la app nativa pinta la misma bitácora.
const COMO = COMO_SE_IDENTIFICO;

// Las iniciales de respaldo se fueron con el avatar suelto: hoy las resuelve
// `AvatarConEstado` con `shortEmployeeName`, el mismo respaldo del resto
// del portal.

const ACCION = ACCION_DE_BOLSA;

/* ── El recorrido de la bolsa, en cinco pasos ────────────────────────────────
 * «que se vea moderno, útil, informativo» (usuario, 2026-11-17). La bitácora
 * dice TODO, pero para saber «¿dónde está y quién la tuvo?» había que leerla
 * entera. Los pasos lo dicen de un vistazo; la bitácora queda debajo. */
const PASOS = [
    { accion: 'CREAR',     label: 'Guardada',   icon: Package,  at: 'cerrada_at' },
    { accion: 'ENTREGAR',  label: 'Entregada',  icon: Send,     at: 'entregada_at' },
    { accion: 'RECIBIR',   label: 'Recibida',   icon: Inbox,    at: 'recibida_at' },
    { accion: 'CONTAR',    label: 'Contada',    icon: Banknote, at: 'contado_at' },
    { accion: 'DEPOSITAR', label: 'Depositada', icon: Landmark, at: null },
];

const ESTADO = {
    ABIERTA:   { label: 'En la sucursal',      variant: 'info' },
    ENTREGADA: { label: 'Esperando recepción', variant: 'warning' },
    RECIBIDA:  { label: 'Por contar',          variant: 'warning' },
    CONTADA:   { label: 'Contada',             variant: 'success' },
    ANULADA:   { label: 'Anulada',             variant: 'neutral' },
};

const fechaHoraCorta = (iso) => (iso ? fechaHora12(iso, { day: 'numeric', month: 'short' }) : '');

/** Una diferencia con su nombre: Faltó / Sobró / Cuadró, con color. */
function Diferencia({ titulo, ayuda, valor, vacio, cargando = false, estado = null }) {
    const sinDato = valor === undefined;
    const hay = typeof valor === 'number';
    const cuadra = hay && Math.abs(valor) < 0.01;
    // Resuelta = ya se sabe qué pasó: deja de pintarse como faltante.
    // `acumulado` es un sobrante que queda para el inventario: tampoco es pendiente.
    const resuelta = estado?.label === ESTADO_DIFERENCIA_ROTULO.resuelto.label
        || estado?.label === ESTADO_DIFERENCIA_ROTULO.acumulado.label;
    const tono = !hay || cuadra ? (cuadra ? 'text-success-text' : 'text-content-3')
        : resuelta ? 'text-content-2' : valor < 0 ? 'text-danger-text' : 'text-warning-text';
    return (
        <div data-surface="card" className="px-3 py-2.5 min-w-0">
            <div className="text-caption font-black uppercase tracking-widest text-content-3 truncate">{titulo}</div>
            <div className={`text-body-xl font-bold tabular-nums ${tono}`}>
                {cargando ? '…' : sinDato ? 'Sin dato' : !hay ? vacio
                    : cuadra ? 'Cuadró' : `${valor < 0 ? 'Faltó' : 'Sobró'} ${formatMoney(Math.abs(valor))}`}
            </div>
            {estado && hay && !cuadra && (
                <Badge variant={estado.variant} size="sm" dot className="mt-1">{estado.label}</Badge>
            )}
            <div className="text-caption text-content-3 mt-1">{ayuda}</div>
        </div>
    );
}

/** Una cifra del resumen: rótulo chico arriba, número grande abajo. */
function Cifra({ label, valor, tono = 'text-content', fuerte = false, nota }) {
    return (
        <div data-surface="card" className="px-3 py-2.5 min-w-0">
            <div className="text-caption font-black uppercase tracking-widest text-content-3 truncate">{label}</div>
            <div className={`tabular-nums truncate ${fuerte ? 'text-title font-black' : 'text-body-xl font-bold'} ${tono}`}>{valor}</div>
            {nota && <div className="text-caption text-content-3 truncate">{nota}</div>}
        </div>
    );
}

export default function DetalleDeBolsa({ bolsa, sala, cerradaPor, onClose, onCambio }) {
    const { hasPermission } = useAuth();
    const puedeEditar = hasPermission('bolsas', 'can_edit');
    const showToast = useToastStore((s) => s.showToast);

    const [salidas, setSalidas] = useState([]);
    const [eventos, setEventos] = useState([]);
    // La diferencia del CORTE que creó la bolsa —faltante o sobrante de la caja—,
    // que no es la del conteo. `undefined` = no se pudo leer.
    const [difCorte, setDifCorte] = useState(null);
    const [estadoCorte, setEstadoCorte] = useState(null);
    const [estadoSinLeer, setEstadoSinLeer] = useState(false);
    const [sinLeer, setSinLeer] = useState(null); // 'salidas' | 'eventos' | null
    const [cargando, setCargando] = useState(true);
    const [ocupado, setOcupado] = useState(null);
    // Qué se está anulando: la bolsa entera, o una salida concreta.
    const [anulando, setAnulando] = useState(null);

    /**
     * El comprobante se ve ACÁ, no en otra pestaña.
     *
     * Hasta el 2026-08-20 el botón llamaba a `openStoredFile`, que abre una
     * pestaña nueva: el usuario perdía el detalle de la bolsa —la bitácora, los
     * vales, el saldo— justo cuando lo estaba comparando contra la foto, y
     * volver significaba cerrar la pestaña y buscar la bolsa otra vez. «que se
     * vea ahí mismo en el modal, no que abra otra pestaña».
     *
     * La URL guardada es un identificador, no algo que se pueda pintar: el
     * bucket `payment-proofs` es privado y hay que firmarla. Se firma al
     * apretar y no al abrir el detalle — una bolsa puede traer varios vales, y
     * firmar todas las fotos por si acaso es pedir enlaces que nadie va a ver.
     */
    const [foto, setFoto] = useState(null);   // { id, url } | { id, error }
    const [firmando, setFirmando] = useState(null);
    // La misma foto, a pantalla completa. `PhotoLightbox` es el canónico.
    const [ampliada, setAmpliada] = useState(null);
    const verComprobante = useCallback(async (mov) => {
        if (foto?.id === mov.movimiento_id) { setFoto(null); return; }
        setFirmando(mov.movimiento_id);
        try {
            const url = await getSignedFileUrl(mov.foto_url);
            setFoto(url ? { id: mov.movimiento_id, url } : { id: mov.movimiento_id, error: true });
        } catch {
            setFoto({ id: mov.movimiento_id, error: true });
        }
        setFirmando(null);
    }, [foto]);

    const cargar = useCallback(async () => {
        if (!bolsa) return;
        setCargando(true);
        const [s, e, dc, est] = await Promise.all([
            fetchSalidasDeBolsa(bolsa.id),
            fetchEventosDeBolsa(bolsa.id),
            fetchDiferenciaDeUnCorte({ corteId: bolsa.corte_id, branchId: bolsa.branch_id, fecha: bolsa.fecha }),
            bolsa.corte_id ? fetchEstadosDeDiferenciaDeCortes({ desde: bolsa.fecha, hasta: bolsa.fecha }) : null,
        ]);
        setSinLeer(!s ? 'salidas' : !e ? 'eventos' : null);
        setSalidas(s || []); setEventos(e || []); setDifCorte(dc);
        setEstadoCorte(est?.get(bolsa.corte_id) || null);   // { estado, resoluciones }
        setEstadoSinLeer(!!bolsa.corte_id && est === null);
        setCargando(false);
    }, [bolsa]);

    useEffect(() => { cargar(); }, [cargar]); // eslint-disable-line react-hooks/set-state-in-effect -- carga al abrir

    // El hook quiere el mapa sucursal→nombre y acá se conoce una sola: la de
    // esta bolsa. Se arma con ella en vez de pedir el mapa entero.
    const nombreSala = useMemo(
        () => (bolsa ? { [bolsa.branch_id]: sala || '' } : {}),
        [bolsa, sala],
    );
    const { imprimirValeDeOperacion, reimprimirEtiqueta } = useCerrarBolsa({ nombreSala, origen: 'detalle' });

    /**
     * El vale de la salida — el que se archiva con los comprobantes.
     *
     * Existe porque el papel se imprime desde el navegador después de escribir
     * la salida, y ahí hay mil formas de que no salga: la computadora sin
     * ticketera, la caja apagada, la pestaña que se recarga en el medio —el
     * 17-ago-2026 la bolsa S5-1003 se quedó sin su vale por esto último—. Sin
     * un botón, un papel perdido no se recupera: la bolsa viaja con dinero de
     * menos y nada adentro que lo explique.
     *
     * El saldo que sale impreso es el de DESPUÉS de ese vale, no el de hoy: es
     * lo que decía el papel original y lo que hace que dos vales de la misma
     * bolsa se puedan leer en orden. Esa cuenta se hacía acá y desde el
     * 2026-08-28 la hace el servidor (`get_operacion_de_bolsa`), que es donde
     * tiene que estar: el vale es de la OPERACIÓN, y sus otras bolsas esta
     * pantalla no las tiene — sólo ve las salidas de la suya.
     *
     * Por eso el papel que sale de acá es el mismo que salió al registrar, con
     * sus cuatro renglones, y no un vale recortado a esta bolsa. Reimprimir
     * desde cualquiera de las líneas de la operación da exactamente el mismo
     * documento.
     */
    const reimprimirVale = useCallback(async (mov) => {
        setOcupado(`vale-${mov.movimiento_id}`);
        await imprimirValeDeOperacion(mov.operacion_id, bolsa.branch_id);
        setOcupado(null);
        cargar();
    }, [bolsa, imprimirValeDeOperacion, cargar]);

    const confirmarAnulacion = useCallback(async (motivo) => {
        if (!anulando || !motivo?.trim()) return;
        const eraBolsa = anulando.tipo === 'bolsa';
        setOcupado('anular');

        /* ── Una salida que también sacó de la CAJA se anula entera ─────────
         *
         * «si se anula se anula de ambas» (usuario, 2026-10-02). Borrar el
         * movimiento de la caja pasa por una corrección aprobada, así que la
         * anulación de las dos partes va por ahí: se pide, y al aprobarse
         * `operar-caja` borra la parte del cajón y anula la de la bolsa. El
         * servidor también lo frena (`anular_salida_de_bolsa`); esto es para
         * que el camino sea pedirla y no un error. */
        // La regla —una salida que también sacó de la caja se PIDE corregir en
        // vez de anularse— es del núcleo (`anularLaSalidaDeBolsa`): la app la usa igual.
        const r = eraBolsa ? await anularBolsa(bolsa.id, motivo) : await anularLaSalidaDeBolsa(anulando.operacionId, motivo);
        if (r?.pedida) {
            setOcupado(null);
            showToast?.('Anulación pedida',
                `Esta salida también sacó ${formatMoney(r.monto)} de la caja: al aprobarse se anulan las dos partes.`,
                'success');
            setAnulando(null);
            return;
        }
        const error = r?.error;
        if (error) {
            setOcupado(null);
            showToast?.(eraBolsa ? 'No se pudo anular' : 'No se pudo anular ni pedir', mensajeAmigable(error, 'Vuelve a intentar en un momento.'), 'error');
            return;
        }
        showToast?.(eraBolsa ? 'Bolsa anulada' : 'Salida anulada', '', 'success');
        setAnulando(null);
        // Anular un vale devuelve ese dinero al saldo, así que la etiqueta
        // pegada afuera dejó de ser cierta en este mismo instante. Una bolsa
        // ANULADA no lleva etiqueta: ahí no hay nada que reimprimir.
        if (!eraBolsa) await reimprimirEtiqueta(bolsa, cerradaPor);
        setOcupado(null);
        onCambio?.();
        if (eraBolsa) onClose?.(); else cargar();
    }, [anulando, bolsa, cerradaPor, showToast, onCambio, onClose, cargar, reimprimirEtiqueta]);

    if (!bolsa) return null;

    const enLaSala = bolsa.estado === 'ABIERTA';
    const vivas = salidas.filter((s) => !s.anulado_at);
    const saldo = Number(bolsa.monto_inicial || 0) + vivas.reduce((a, s) => a + Number(s.monto || 0), 0);
    const salio = Math.abs(saldo - Number(bolsa.monto_inicial || 0));
    const contado = bolsa.estado === 'CONTADA' ? contadoDeBolsa(bolsa) : null;
    const noSeSabe = sinLeer === 'salidas'; // sin las salidas, el saldo sería inventado
    const dif = contado == null || noSeSabe ? null : Math.round((Number(contado) - saldo) * 100) / 100;
    const estado = ESTADO[bolsa.estado] || { label: bolsa.estado, variant: 'neutral' };

    // El último evento de cada paso: quién y cuándo. La bitácora viene de la
    // más nueva a la más vieja, así que el primero que aparece es el vigente.
    const ultimoDe = (accion) => eventos.find((e) => e.accion === accion);
    const pasos = PASOS.map((p) => {
        const ev = ultimoDe(p.accion);
        const at = ev?.created_at || (p.at ? bolsa[p.at] : null);
        return { ...p, hecho: !!at || (p.accion === 'DEPOSITAR' && !!bolsa.deposito_id), at, quien: ev?.nombre };
    });
    const actual = pasos.findIndex((p) => !p.hecho);

    return (
        <>
            <LiquidModal open={!!bolsa} onClose={onClose} maxWidth="max-w-2xl"
                ariaLabel={`Detalle de la bolsa ${bolsa.folio}`}>
                <LiquidModal.Header titulo={`${sala || 'Bolsa'} · ${fechaCorta(bolsa.fecha)}`} onClose={onClose}
                    subtitulo={[`Corte de las ${hora12(bolsa.hora)}`, rotuloDeCaja(bolsa.caja)].filter(Boolean).join(' · ')} />

                <LiquidModal.Body className="space-y-5">
                    <div className="flex items-center gap-2 flex-wrap">
                        <Badge variant={estado.variant} dot>{estado.label}</Badge>
                    </div>

                    {/* ── Las cifras ──────────────────────────────────────── */}
                    <div className={`grid gap-2 ${contado != null ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
                        <Cifra label="Se guardó" valor={formatMoney(bolsa.monto_inicial)} />
                        <Cifra label="Salidas" valor={noSeSabe ? '—' : vivas.length ? `−${formatMoney(salio)}` : formatMoney(0)}
                            nota={noSeSabe ? 'No se pudo leer' : vivas.length ? `${vivas.length} ${vivas.length === 1 ? 'vale' : 'vales'}` : 'Sin salidas'} />
                        <Cifra label="Debe haber" valor={noSeSabe ? '—' : formatMoney(saldo)} fuerte />
                        {contado != null && (
                            <Cifra label="Se contó" valor={formatMoney(contado)} fuerte
                                tono={dif == null ? 'text-content' : Math.abs(dif) < 0.01 ? 'text-success-text' : bolsa.dif_at ? 'text-content' : dif < 0 ? 'text-danger-text' : 'text-warning-text'} />
                        )}
                    </div>

                    {/* ── Dos diferencias que NO son la misma ─────────────────
                        «una cosa es diferencia del corte, y otra diferencia del
                        conteo» (usuario, 2026-11-17). El corte compara lo que la
                        caja contó contra el tiquete; el conteo, lo que había en
                        la bolsa contra lo que debía haber. */}
                    <div className="grid grid-cols-2 gap-2">
                        <Diferencia titulo="Diferencia del corte"
                            ayuda="Lo contado en la caja contra lo que dice el corte"
                            valor={bolsa.corte_id ? difCorte : null}
                            vacio={bolsa.corte_id ? 'Sin conteo en el corte' : 'Sin corte'} cargando={cargando}
                            estado={estadoCorte ? ESTADO_DIFERENCIA_ROTULO[estadoCorte.estado] : null} />
                        <Diferencia titulo="Diferencia del conteo"
                            ayuda="Lo que había en la bolsa contra lo que debía haber"
                            valor={dif}
                            vacio={noSeSabe ? 'No se pudo leer' : bolsa.estado === 'ANULADA' ? 'Anulada' : 'Todavía no se cuenta'}
                            estado={bolsa.dif_at ? ESTADO_DIFERENCIA_ROTULO.resuelto : ESTADO_DIFERENCIA_ROTULO.sin_resolver} />
                    </div>

                    {sinLeer && !cargando && (
                        <Notice variant="danger" bloque>
                            <div className="flex items-center justify-between gap-3 flex-wrap">
                                <span>{noSeSabe ? 'No se pudo leer lo que salió de esta bolsa.' : 'No se pudo leer el historial de esta bolsa.'}</span>
                                <Button variant="secondary" size="sm" onClick={cargar}>Volver a intentar</Button>
                            </div>
                        </Notice>
                    )}
                    {Math.abs(difCorte || 0) >= 0.01 && estadoSinLeer && (
                        <Notice variant="danger" bloque>
                            <div className="flex items-center justify-between gap-3 flex-wrap">
                                <span>No se pudo leer si la diferencia del corte ya se resolvió.</span>
                                <Button variant="secondary" size="sm" onClick={cargar} loading={cargando}>Volver a intentar</Button>
                            </div>
                        </Notice>
                    )}

                    {/* «si está resuelto … que diga aquí qué pasó» (usuario, 2026-11-17) */}
                    {Math.abs(difCorte || 0) >= 0.01 && estadoCorte?.resoluciones?.length > 0 && (
                        <div data-surface="card" className="px-3 py-2.5 space-y-2">
                            <div className="text-caption font-black uppercase tracking-widest text-content-3">Qué pasó con el corte</div>
                            {estadoCorte.resoluciones.map((r) => (
                                <div key={r.id} className="text-body-sm text-content">
                                    <div className="font-bold">
                                        {VIA_LARGO[r.via] || 'Resuelto'}
                                        {r.monto != null && <span className="tabular-nums text-content-2"> · {formatMoney(Math.abs(Number(r.monto)))}</span>}
                                    </div>
                                    {r.causa && <div className="text-content-2">{r.causa}</div>}
                                    <div className="text-caption text-content-3">
                                        {[r.evidencia_ref && `Respaldo: ${r.evidencia_ref}`,
                                            r.registrado_nombre && `Lo resolvió ${shortEmployeeName(r.registrado_nombre)}`,
                                            r.registrado_at && fechaHoraCorta(r.registrado_at)].filter(Boolean).join(' · ')}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}

                    {bolsa.dif_causa && (
                        <Notice variant={bolsa.dif_at ? 'info' : 'warning'} compact>
                            <b className="font-bold">Por qué no cuadró el conteo:</b> {bolsa.dif_causa}
                        </Notice>
                    )}

                    {/* ── El recorrido ────────────────────────────────────── */}
                    {bolsa.estado !== 'ANULADA' && (
                        <ol className="grid grid-cols-5 gap-1" aria-label="Recorrido de la bolsa">
                            {pasos.map((p, i) => {
                                const Icono = p.icon;
                                const esActual = i === actual;
                                return (
                                    <li key={p.accion} className="relative flex flex-col items-center text-center min-w-0">
                                        {i > 0 && (
                                            <span aria-hidden className={`absolute top-4 right-1/2 w-full h-0.5 -translate-y-1/2
                                                ${p.hecho ? 'bg-brand' : 'bg-divider'}`} />
                                        )}
                                        <span className={`relative z-base grid place-items-center size-8 rounded-full border-2
                                            ${p.hecho ? 'bg-brand border-brand text-white'
                                                : esActual ? 'bg-surface-modal border-brand text-brand-text'
                                                    : 'bg-surface-modal border-divider text-content-3'}`}>
                                            {p.hecho ? <Check size={15} strokeWidth={3} /> : <Icono size={14} />}
                                        </span>
                                        <span className={`mt-1.5 text-caption font-bold truncate max-w-full
                                            ${p.hecho || esActual ? 'text-content' : 'text-content-3'}`}>{p.label}</span>
                                        <span className="text-caption text-content-3 truncate max-w-full tabular-nums">
                                            {p.at ? fechaHoraCorta(p.at) : esActual ? 'Pendiente' : ''}
                                        </span>
                                        {p.quien && (
                                            <span className="hidden sm:block text-caption text-content-3 truncate max-w-full">
                                                {shortEmployeeName(p.quien)}
                                            </span>
                                        )}
                                    </li>
                                );
                            })}
                        </ol>
                    )}

                    {cargando && <SkeletonText lines={3} />}

                    {/* ── Lo que salió (sólo si salió algo) ───────────────── */}
                    {!cargando && salidas.length > 0 && (
                        <section className="space-y-2">
                            <h4 className="text-caption font-black uppercase tracking-widest text-content-3">
                                Salidas de esta bolsa
                            </h4>
                            {salidas.map((s) => (
                                <div key={s.movimiento_id} data-surface="card"
                                    className={`p-3 space-y-1.5 ${s.anulado_at ? 'opacity-55' : ''}`}>
                                    <div className="flex items-start justify-between gap-2">
                                        <div className="min-w-0">
                                            <div className="text-label font-bold text-content truncate">
                                                {s.etiqueta}
                                            </div>
                                            <div className="text-caption text-content-3 truncate">
                                                {s.vale_folio} · {selloDeTiempo(s.registrado_at)}
                                            </div>
                                        </div>
                                        <span className={`text-label font-bold tabular-nums shrink-0
                                            ${s.anulado_at ? 'line-through text-content-3' : 'text-content'}`}>
                                            {formatMoney(s.monto)}
                                        </span>
                                    </div>

                                    <div className="flex items-center gap-x-2 gap-y-1.5 flex-wrap">
                                        {s.anulado_at && <Badge variant="neutral" size="sm" icon={Ban}>Anulada</Badge>}
                                        {/* El vale es el papel que respalda el faltante DENTRO de
                                            la bolsa. Que no haya salido no se veía en ninguna
                                            pantalla: la bolsa viajaba con dinero de menos y nada
                                            adentro que lo explicara. */}
                                        {!s.anulado_at && !s.impreso_at && (
                                            <Badge variant="warning" size="sm" icon={Printer}>Vale sin imprimir</Badge>
                                        )}
                                        {s.entidad && <Badge variant="neutral" size="sm">{s.entidad}</Badge>}
                                        {s.numero_boleta && (
                                            <Badge variant="neutral" size="sm">Boleta {s.numero_boleta}</Badge>
                                        )}
                                        {s.recibido_nombre && (
                                            <span className="text-caption text-content-3 truncate">
                                                Lo recibió {s.recibido_nombre}
                                                {s.recibido_metodo ? ` (${COMO[s.recibido_metodo] || 'identificado'})` : ''}
                                            </span>
                                        )}
                                    </div>

                                    {s.nota && (
                                        <p className="text-caption text-content-3">{s.nota}</p>
                                    )}

                                    <div className="flex items-center gap-1.5 flex-wrap">
                                        {/* La foto del comprobante: el bucket es privado, así que
                                            se firma — la URL guardada es un identificador, no algo
                                            que se pueda pintar tal cual. Se abre ACÁ ADENTRO; el
                                            porqué está arriba, en `verComprobante`. */}
                                        {s.foto_url && (
                                            <Button variant="secondary" size="sm" icon={Image}
                                                loading={firmando === s.movimiento_id}
                                                onClick={() => verComprobante(s)}>
                                                {foto?.id === s.movimiento_id
                                                    ? 'Ocultar el comprobante'
                                                    : 'Ver el comprobante'}
                                            </Button>
                                        )}
                                        {/* Se puede volver a sacar aunque la bolsa ya no esté en
                                            la sala: el papel que falta se le entrega a quien la
                                            tenga. Anular, en cambio, sí exige que esté acá. */}
                                        {!s.anulado_at && (
                                            <Button variant="secondary" size="sm" icon={Printer}
                                                loading={ocupado === `vale-${s.movimiento_id}`}
                                                onClick={() => reimprimirVale(s)}>
                                                {s.impreso_at ? 'Reimprimir el vale' : 'Imprimir el vale'}
                                            </Button>
                                        )}
                                        {puedeEditar && enLaSala && !s.anulado_at && (
                                            <Button variant="ghost" size="sm" icon={Ban}
                                                onClick={() => setAnulando({
                                                    tipo: 'salida', operacionId: s.operacion_id, folio: s.vale_folio,
                                                })}>
                                                Anular
                                            </Button>
                                        )}
                                    </div>

                                    {/* Un toque sobre la foto la abre a pantalla completa: acá
                                        entra dentro del ancho del panel, y un número de boleta
                                        escrito a mano no siempre se lee a ese tamaño. */}
                                    {foto?.id === s.movimiento_id && (
                                        foto.error ? (
                                            <Notice variant="warning" icon={Image}>
                                                No se pudo abrir el comprobante. Vuelve a intentar en un momento.
                                            </Notice>
                                        ) : (
                                            <button type="button" onClick={() => setAmpliada(foto.url)}
                                                aria-label={`Ampliar el comprobante del vale ${s.vale_folio || ''}`}
                                                className="block w-full overflow-hidden rounded-2xl border border-divider">
                                                <img src={foto.url} alt={`Comprobante del vale ${s.vale_folio || ''}`}
                                                    className="block w-full max-h-[22rem] object-contain bg-surface-card-hover" />
                                            </button>
                                        )
                                    )}
                                </div>
                            ))}
                        </section>
                    )}

                    {/* ── El historial, como línea de tiempo ──────────────── */}
                    {!cargando && eventos.length > 0 && (
                        <section className="space-y-2">
                            <h4 className="text-caption font-black uppercase tracking-widest text-content-3">
                                Historial
                            </h4>
                            {/* El texto ENVUELVE, no se corta: el pedazo que dice CÓMO se
                                probó la identidad es la mitad del control. Y la cara va
                                delante del nombre, siempre. */}
                            <ol className="relative">
                                {eventos.map((ev, i) => (
                                    <li key={ev.id} className="relative flex gap-3 pb-4 last:pb-0">
                                        {i < eventos.length - 1 && (
                                            <span aria-hidden className="absolute left-[13px] top-7 bottom-0 w-px bg-divider" />
                                        )}
                                        <span className="relative z-base shrink-0">
                                            {ev.nombre ? (
                                                <AvatarConEstado emp={{ id: ev.employee_id, name: ev.nombre, photo: ev.photo_url }}
                                                    px={28} marco="" />
                                            ) : (
                                                <span className="grid place-items-center size-7 rounded-full bg-surface-card-hover text-content-3">
                                                    <Package size={13} />
                                                </span>
                                            )}
                                        </span>
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-baseline justify-between gap-3">
                                                <span className="text-label text-content min-w-0">
                                                    <b className="font-bold">{ACCION[ev.accion] || ev.accion}</b>
                                                    {ev.nombre && <span className="text-content-2"> · {shortEmployeeName(ev.nombre)}</span>}
                                                </span>
                                                <span className="text-caption text-content-3 tabular-nums shrink-0">
                                                    {fechaHoraCorta(ev.created_at)}
                                                </span>
                                            </div>
                                            {(ev.motivo || ev.nota) && (
                                                <p className="text-caption text-content-3 mt-0.5">{ev.motivo || ev.nota}</p>
                                            )}
                                        </div>
                                    </li>
                                ))}
                            </ol>
                        </section>
                    )}

                    {!enLaSala && bolsa.estado !== 'ANULADA' && (
                        <p className="flex items-center gap-1.5 text-caption text-content-3">
                            <Ban size={13} className="shrink-0" />
                            Ya salió de la sucursal: aquí no se corrige. Si no cuadra, se resuelve en el conteo.
                        </p>
                    )}
                </LiquidModal.Body>

                <LiquidModal.Footer>
                    <div className="flex items-center justify-between gap-2 w-full flex-wrap">
                        {/* Anular la bolsa es la ÚNICA corrección desde que nace
                            sola al confirmar el corte. Exige motivo y queda en la
                            bitácora — no se borra: su etiqueta ya salió impresa. */}
                        {puedeEditar && enLaSala && (
                            <Button variant="ghost" size="sm" icon={Ban}
                                onClick={() => setAnulando({ tipo: 'bolsa', folio: bolsa.folio })}>
                                Anular la bolsa
                            </Button>
                        )}
                        <Button variant="secondary" className="ml-auto" onClick={onClose}>Cerrar</Button>
                    </div>
                </LiquidModal.Footer>
            </LiquidModal>

            <PhotoLightbox src={ampliada} alt="Comprobante de la salida"
                onClose={() => setAmpliada(null)} />

            <PromptModal
                isOpen={!!anulando}
                onClose={() => setAnulando(null)}
                onConfirm={confirmarAnulacion}
                isProcessing={ocupado === 'anular'}
                required
                title={anulando?.tipo === 'bolsa'
                    ? `Anular la bolsa ${anulando?.folio}`
                    : `Anular el vale ${anulando?.folio}`}
                message={anulando?.tipo === 'bolsa'
                    ? 'La bolsa deja de contar y su etiqueta ya no vale. Queda en la bitácora quién la anuló y por qué.'
                    : 'El dinero vuelve al saldo de la bolsa y la etiqueta nueva sale sola. El vale anulado queda con los comprobantes, marcado.'}
                placeholder="Por qué se anula…"
                confirmText="Anular"
            />
        </>
    );
}
