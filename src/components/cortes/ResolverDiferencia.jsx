import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, Ban, CheckCircle2, HandCoins, Image as ImageIcon, Printer, Receipt, ShieldCheck, X } from 'lucide-react';
import AbonosDeDiferencia from './AbonosDeDiferencia';
import Badge from '../common/Badge';
import Button from '../common/Button';
import AvatarConEstado from '../common/AvatarConEstado';
import Checkbox from '../common/Checkbox';
import FirmaConFoto from './FirmaConFoto';
import FileField from '../common/FileField';
import LiquidSelect from '../common/LiquidSelect';
import Notice from '../common/Notice';
import PhotoLightbox from '../common/PhotoLightbox';
import PortalInput from '../common/PortalInput';
import PortalTextarea from '../common/PortalTextarea';
import SearchInput from '../common/SearchInput';
import SegmentedControl from '../common/SegmentedControl';
import { fetchDocumentosParaExplicar, fetchMapfreDeCorte, fetchTurnoDelCorte, subirEvidenciaDeDiferencia } from '@nucleo/data/cortes';
import {
    claveDeDocumento, cuandoDeDocumento, filtrarDocumentos, repartirEnDocumentos, rotuloDeDocumento,
} from '@nucleo/utils/documentosDeDiferencia';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { hora12 } from '@nucleo/utils/hora';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { getSignedFileUrl } from '@nucleo/utils/storageFiles';
import { clearDraft, loadDraft, saveDraft } from '@nucleo/utils/draftUtils';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { repartirEnPartes, severidad } from '@nucleo/utils/cortesDiagnostico';
import { cuentaDeResolucion, pendienteDe, propuestaDeResponsables, VIA_LARGO } from '@nucleo/utils/diferenciasDeCaja';
import { hastaElTope } from '@nucleo/utils/hastaElTope';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { useAuth } from '@nucleo/context/AuthContext';
import useResolverDiferencia from '@nucleo/hooks/useResolverDiferencia';
import { fechaHora12 } from '@nucleo/utils/hora';

/**
 * Qué se hizo con el faltante o el sobrante de un corte.
 *
 * Lo pidió el usuario (2026-08-14): «si un corte tiene sobrante / faltante, se
 * debe poder editar... si se abre para agregar faltante, debe decir confirmar
 * faltante para reponer el dinero, al darle, imprime un ticket como ingreso de
 * dinero por faltante del día tal».
 *
 * ── Tres caminos, y el signo decide cuáles se ofrecen ──────────────────────
 * Un faltante se REPONE (entra dinero) y un sobrante se RETIRA (sale). Ofrecer
 * los dos siempre sería dejar que alguien «retire» un faltante, que no quiere
 * decir nada; el servidor además lo rechaza. El tercero —JUSTIFICA— existe
 * porque a veces la causa apareció y ya está corregida en el sistema, y forzar
 * un movimiento de dinero ahí inventaría un descuadre nuevo.
 *
 * ── Por qué el reparto se muestra y no sólo se calcula ─────────────────────
 * «Quedarán registrados los del turno, ahí se puede seleccionar o quitar si uno
 * no aportó» (usuario). O sea que la lista es una propuesta, no un hecho: se
 * reparte en partes iguales al marcar y desmarcar, pero cada monto es editable
 * y lo que falta o sobra para llegar al total se ve mientras se escribe. Un
 * reparto que no suma exacto deja a alguien debiendo un centavo que no está en
 * ningún lado, y el servidor lo rechaza — mejor verlo antes de apretar.
 *
 * ── 2026-09-25: dos caminos claros, y el faltante sin causa se ABONA ───────
 * «Si encontré causa, qué pasó y cómo lo valido. Si no encontré causa, que
 * pueda seleccionar los responsables —por defecto quienes hicieron ventas en
 * el rango de ese corte— y que se pueda abonar, individual o total» (usuario).
 *
 *   · «Se encontró la causa» exige comprobante: el número del documento que se
 *     corrigió o una foto. El servidor rechaza sin ninguno de los dos.
 *   · «No se encontró la causa» asigna responsables. Ya no significa que el
 *     dinero entró: entra por abonos (`AbonosDeDiferencia`), parciales y en
 *     días distintos. Por eso asignar no imprime nada.
 *   · La propuesta de responsables sale de quién VENDIÓ en el tramo del corte
 *     (`sales_invoices.cod_vendedor`), no de la sala entera: el turno sigue
 *     sin encenderse y proponer a todos obligaba a adivinar.
 *
 * ── 2026-09-29: una causa puede explicar PARTE ─────────────────────────────
 * «¿Qué pasa si encontré causa pero no del total? Imagina que de eso, solo $20
 * se encontró causa» (usuario). El corte puede tener varias resoluciones: las
 * causas, cada una por lo que explica («Cuánto explica esta causa», vacío =
 * todo), y a lo sumo una de responsables por exactamente lo que quedó. Lo que
 * falta cubrir sale de `pendienteDe` —el mismo cálculo que la pestaña de
 * Diferencias— y el servidor rechaza cualquier suma que pase del tramo.
 */

function VerFoto({ url }) {
    const [firmando, setFirmando] = useState(false);
    const [ampliada, setAmpliada] = useState(null);
    const [fallo, setFallo] = useState(false);
    if (!url) return null;
    const abrir = async () => {
        setFirmando(true); setFallo(false);
        try {
            const firmada = await getSignedFileUrl(url);
            if (firmada) setAmpliada(firmada); else setFallo(true);
        } catch { setFallo(true); }
        setFirmando(false);
    };
    return (
        <>
            <Button variant="ghost" size="sm" icon={ImageIcon} loading={firmando} onClick={abrir}>
                {fallo ? 'No se pudo abrir' : 'Ver la foto'}
            </Button>
            <PhotoLightbox src={ampliada} alt="Comprobante de la causa" onClose={() => setAmpliada(null)} />
        </>
    );
}


const aMonto = (c) => Math.round(c) / 100;

const selloDeTiempo = (iso) => (iso ? fechaHora12(iso) : '');

/**
 * Una resolución ya guardada: se muestra, se reimprime, se anula. Un corte
 * puede tener varias (2026-09-29), así que cada una lleva su propio estado de
 * «anulando».
 *
 * `bajoMovimiento`: es una causa y el resto ya tiene responsables. El servidor
 * no deja anularla —dejaría un hueco que ninguna vía puede llenar—, así que el
 * botón no se ofrece y se dice por qué.
 */
function ResolucionHecha({ corte, diferencia, nombreSala, puedeResolver, origen, onCambio, bajoMovimiento }) {
    const { anular, imprimir, ocupado } = useResolverDiferencia({ nombreSala, origen });
    const [motivoAnular, setMotivoAnular] = useState('');
    const [anulando, setAnulando] = useState(false);
    const personas = useMemo(() => diferencia.personas || [], [diferencia.personas]);

    const confirmarAnular = useCallback(async () => {
        const ok = await anular(corte, diferencia, motivoAnular);
        if (ok) { setAnulando(false); setMotivoAnular(''); onCambio?.(); }
    }, [anular, corte, diferencia, motivoAnular, onCambio]);

    const reimprimir = useCallback(() => {
        imprimir(corte, diferencia, personas.map((p) => ({ nombre: p.nombre, monto: p.monto })));
    }, [imprimir, corte, diferencia, personas]);

    const conAbonos = (diferencia.abonos || []).some((a) => !a.anulada_at);

    return (
        <div data-surface="card" className="p-3 space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
                <Badge variant="success" size="sm" icon={ShieldCheck}>
                    {VIA_LARGO[diferencia.via] || 'Resuelta'}
                </Badge>
                <span className="text-label font-bold text-content tabular-nums">
                    {formatMoney(Math.abs(Number(diferencia.monto)))}
                </span>
                {diferencia.asentado_at && (
                    <Badge variant="info" size="sm">Registrado {diferencia.asentado_ref}</Badge>
                )}
                {!diferencia.asentado_at && diferencia.via === 'RETIRA' && (
                    <Badge variant="warning" size="sm" dot>Falta registrarlo en la caja</Badge>
                )}
            </div>

            <div className="text-caption text-content-2">{diferencia.causa}</div>

            {(diferencia.evidencia_ref || diferencia.evidencia_foto_url) && (
                <div className="flex items-center gap-2 flex-wrap">
                    {diferencia.evidencia_ref && (
                        <span className="text-caption text-content-2">
                            Comprobante: <span className="font-bold">{diferencia.evidencia_ref}</span>
                        </span>
                    )}
                    <VerFoto url={diferencia.evidencia_foto_url} />
                </div>
            )}

            {diferencia.via === 'RETIRA' && personas.length > 0 && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption">
                    {personas.map((p) => (
                        <span key={p.persona_id ?? p.employee_id} className="inline-flex items-center gap-1">
                            <FirmaConFoto id={p.employee_id} nombre={p.nombre} />
                            <span className="tabular-nums text-content-3">{formatMoney(Math.abs(Number(p.monto)))}</span>
                        </span>
                    ))}
                </div>
            )}

            <div className="flex flex-wrap items-center gap-x-1.5 text-caption text-content-3">
                {diferencia.registrado_nombre
                    ? <FirmaConFoto id={diferencia.registrado_por} nombre={diferencia.registrado_nombre} accion="Resolvió" />
                    : 'Sin registrar quién'}
                <span>· {selloDeTiempo(diferencia.registrado_at)}</span>
                {diferencia.via === 'RETIRA' && (diferencia.impreso_at ? ' · comprobante impreso' : ' · sin imprimir')}
            </div>

            {diferencia.via === 'REPONE' && (
                <AbonosDeDiferencia
                    corte={corte}
                    diferencia={diferencia}
                    nombreSala={nombreSala}
                    puedeResolver={puedeResolver}
                    origen={origen}
                    onCambio={onCambio}
                />
            )}

            {anulando ? (
                <div className="space-y-2">
                    <PortalTextarea
                        label="Por qué se anula"
                        name={`motivo-anular-${diferencia.id}`}
                        value={motivoAnular}
                        onChange={(e) => setMotivoAnular(e.target.value)}
                        rows={2}
                        placeholder="Qué estaba mal en esta resolución"
                    />
                    <div className="flex items-center justify-end gap-1.5">
                        <Button variant="ghost" size="sm" onClick={() => setAnulando(false)} disabled={ocupado}>
                            Volver
                        </Button>
                        <Button variant="destructive" size="sm" loading={ocupado}
                            disabled={!motivoAnular.trim()} onClick={confirmarAnular}>
                            Anular
                        </Button>
                    </div>
                </div>
            ) : puedeResolver && (
                <div className="flex items-center justify-end gap-1.5 flex-wrap">
                    {bajoMovimiento && (
                        <span className="text-caption text-content-3 mr-auto">
                            Para anular esta causa, primero anula la resolución del resto.
                        </span>
                    )}
                    {diferencia.via === 'RETIRA' && (
                        <Button variant="secondary" size="sm" icon={Printer} onClick={reimprimir} loading={ocupado}>
                            Imprimir comprobante
                        </Button>
                    )}
                    {/* Ya registrada en el sistema significa que el dinero se
                        movió allá: anularla acá dejaría las dos cuentas
                        distintas, y el servidor la rechaza. Con abonos vivos
                        también: primero se anulan los abonos, porque ese
                        dinero ya entró. */}
                    {!diferencia.asentado_at && !conAbonos && !bajoMovimiento && (
                        <Button variant="ghost" size="sm" icon={Ban} onClick={() => setAnulando(true)}>
                            Anular
                        </Button>
                    )}
                </div>
            )}
        </div>
    );
}

export default function ResolverDiferencia({
    corte,
    nombreSala = {},
    diferencias = [],      // las resoluciones vivas del corte (con sus personas)
    puedeResolver = false,
    origen = 'modulo',
    onCambio,              // se llama tras guardar o anular, para recargar
}) {
    const { user } = useAuth();
    const { resolver, explicar, ocupado } = useResolverDiferencia({ nombreSala, origen });
    // Borrador por corte (`gate:borradores`): la sesión de sala se cierra sola
    // a los 5 minutos, y la causa y el número del comprobante se escriben
    // mientras se busca el papel. La foto no se guarda: es un archivo.
    const claveBorrador = corte?.id ? `corte_dif_${corte.id}` : null;
    const [borrador] = useState(() => (claveBorrador ? loadDraft(claveBorrador) : null));
    const [evidenciaRef, setEvidenciaRef] = useState(() => borrador?.evidenciaRef || '');
    const [foto, setFoto] = useState(null);
    const [subiendo, setSubiendo] = useState(false);
    const [errorFoto, setErrorFoto] = useState('');

    const tramo = Number(corte?.tramo ?? 0);
    const sev = severidad(tramo);
    const falta = tramo < 0;

    // Sin preseleccionar. La vía llegaba marcada según el signo, y eso hizo que
    // el sobrante de $50 de Salud 5 del 31-ago se guardara como RETIRA con una
    // causa que decía, literalmente, «ya se encontró la causa»: el portal le
    // pidió después un VALE por dinero que nadie iba a sacar del cajón. Escribir
    // la causa y guardar sin tocar el segmentado mandaba el default — «no lo
    // toco» y «lo mando como viene» son lo mismo, y las dos opciones significan
    // cosas muy distintas para el dinero. Ahora hay que elegir.
    const [via, setVia] = useState(() => borrador?.via || null);
    const [causa, setCausa] = useState(() => borrador?.causa || '');
    // Cuánto explica la causa. Vacío = todo lo que queda; se escribe un número
    // menor cuando el comprobante no cubre el total (usuario, 2026-09-29).
    const [montoCausa, setMontoCausa] = useState(() => borrador?.montoCausa ?? '');
    const [candidatos, setCandidatos] = useState([]);
    const [marcadas, setMarcadas] = useState(() => new Set());
    const [montos, setMontos] = useState(() => new Map());
    const [abriendo, setAbriendo] = useState(() => !!(borrador?.via || borrador?.causa));
    // El pago de Mapfre cobrado sin anotar (usuario, 2026-11-07, Salud 5 del
    // 6-nov). Cobrarlo en la caja al día siguiente sumaba el monto al esperado
    // de HOY sin que el dinero estuviera en el cajón —está en la bolsa del día
    // del corte— y fabricaba un faltante. Ligado a la causa, la factura queda
    // cobrada en el día en que entró el dinero y ya no se ofrece para cobrar.
    const [mapfreId, setMapfreId] = useState('');
    // La venta, el ingreso o el vale que se anotó DESPUÉS (2026-11-27, Salud 2:
    // +$11.85 por una venta que se facturó al día siguiente). Ligado, lo que
    // explica deja de contar en lo esperado de su día y el dinero se queda en
    // la bolsa donde está: nadie lo mueve a mano.
    const [docs, setDocs] = useState(null);
    const [errorDocs, setErrorDocs] = useState('');
    const [buscarDoc, setBuscarDoc] = useState('');
    const [elegidos, setElegidos] = useState([]);
    const [facturasMapfre, setFacturasMapfre] = useState(null);
    const [errorMapfre, setErrorMapfre] = useState('');

    const corteId = corte?.id ?? null;

    // Lo que ya está resuelto y lo que queda. Desde el 2026-09-29 una causa
    // puede explicar sólo una parte, así que el formulario trabaja sobre lo
    // que QUEDA, no sobre el tramo.
    const vivas = useMemo(() => (diferencias || []).filter((d) => d && d.via && !d.anulada_at), [diferencias]);
    const pendiente = pendienteDe({ tramo, diferencias: vivas });
    const parcial = vivas.length > 0 && pendiente > 0;
    const hayMovimiento = vivas.some((d) => d.via !== 'JUSTIFICA');

    useEffect(() => {
        if (!claveBorrador || !abriendo) return;
        if (via || causa.trim() || evidenciaRef.trim() || String(montoCausa).trim()) {
            saveDraft(claveBorrador, { via, causa, evidenciaRef, montoCausa });
        }
    }, [claveBorrador, abriendo, via, causa, evidenciaRef, montoCausa]);

    // Los candidatos a aportar. Se piden al abrir el formulario y no con el
    // corte: sólo hacen falta si alguien va a reponer.
    // La preselección se hace UNA vez por corte. El efecto se vuelve a correr
    // solo —`user` cambia de identidad cuando se re-firma la foto o se
    // recargan los permisos, y alternar la vía también lo dispara— y cada
    // vuelta pisaba lo que la persona había desmarcado: Salud 2 del 24-sep se
    // guardó con las cinco que vendieron sobre tres elegidas, sin aviso.
    const preseleccionDe = useRef(null);
    const [turnoSinLeer, setTurnoSinLeer] = useState(false);
    const [intentoTurno, setIntentoTurno] = useState(0);
    const userId = user?.id ?? null;
    useEffect(() => {
        if (!abriendo) { preseleccionDe.current = null; return; }
        if (!corteId || via !== 'REPONE') return;
        let vivo = true;
        fetchTurnoDelCorte(corteId).then((filas) => {
            if (!vivo) return;
            setTurnoSinLeer(filas === null);
            if (filas === null) return;
            setCandidatos(filas);
            if (preseleccionDe.current === corteId) return;
            preseleccionDe.current = corteId;
            // Preselección (usuario, 2026-09-25): quienes VENDIERON en el tramo
            // de este corte. Si nadie vendió —o las ventas todavía no llegaron—
            // cae a los del turno y a quien tiene la sesión, que era la regla de
            // antes. Nunca la sala entera: eso sería inventar responsables.
            setMarcadas(new Set(propuestaDeResponsables(filas, userId)));
        });
        return () => { vivo = false; };
    }, [abriendo, corteId, via, userId, intentoTurno]);

    // El reparto se rehace al cambiar quiénes aportan o lo que queda por
    // cubrir. Va en render y no en un efecto —el proyecto prohíbe `setState`
    // dentro de `useEffect`— usando el patrón de «reaccionar a un cambio»: se
    // compara con la clave anterior.
    const clave = `${pendiente}|${[...marcadas].sort().join('|')}`;
    const [clavePrevia, setClavePrevia] = useState(clave);
    if (clave !== clavePrevia) {
        setClavePrevia(clave);
        const ids = [...marcadas];
        const partes = repartirEnPartes(pendiente, ids.length);
        setMontos(new Map(ids.map((id, i) => [id, partes[i]])));
    }

    // Las facturas se piden al abrir la explicación de un SOBRANTE: un pago que
    // entró sin anotarse sólo deja dinero de más.
    useEffect(() => {
        if (!abriendo || !corteId || via !== 'JUSTIFICA' || falta) return;
        let vivo = true;
        fetchMapfreDeCorte(corteId)
            .then((f) => { if (vivo) { setFacturasMapfre(f); setErrorMapfre(''); } })
            .catch((e) => { if (vivo) { setFacturasMapfre([]); setErrorMapfre(mensajeAmigable(e)); } });
        return () => { vivo = false; };
    }, [abriendo, corteId, via, falta]);
    const mapfre = (facturasMapfre || []).find((f) => String(f.id) === mapfreId) || null;

    // Los documentos anotados después se piden al abrir la explicación, igual
    // que las facturas de Mapfre. Sirven para los dos signos: con sobrante
    // vienen ventas e ingresos; con faltante, vales.
    useEffect(() => {
        if (!abriendo || !corteId || via !== 'JUSTIFICA') return;
        let vivo = true;
        fetchDocumentosParaExplicar(corteId)
            .then((d) => { if (vivo) { setDocs(d.documentos); setErrorDocs(''); } })
            .catch((e) => { if (vivo) { setDocs([]); setErrorDocs(mensajeAmigable(e)); } });
        return () => { vivo = false; };
    }, [abriendo, corteId, via]);
    const conDocumentos = via === 'JUSTIFICA' && elegidos.length > 0;
    const reparto = repartirEnDocumentos(elegidos, pendiente);
    const alternarDoc = useCallback((doc) => {
        setElegidos((prev) => (prev.some((d) => claveDeDocumento(d) === claveDeDocumento(doc))
            ? prev.filter((d) => claveDeDocumento(d) !== claveDeDocumento(doc))
            : [...prev, doc]));
    }, []);
    const numeroDeFactura = (f) => String(f?.correlativo ?? '').split('_')[0].replace(/^0+/, '') || '—';

    // La cuenta (objetivo, lo que explica la causa, lo que falta repartir y el
    // freno del botón) es la del núcleo: la misma que usa la app. La factura de
    // Mapfre ES el comprobante: el servidor guarda su número si no hay otro.
    const cuenta = cuentaDeResolucion({
        via, pendiente, montoCausa, causa,
        evidenciaRef: evidenciaRef.trim() || (mapfre ? `Mapfre Fac ${numeroDeFactura(mapfre)}` : ''),
        conFoto: !!foto,
        aportes: [...marcadas].map((id) => montos.get(id) ?? 0),
    });
    const { objetivo, restan } = cuenta;

    // Lo que explica la causa: vacío = todo lo que queda. Nunca más que eso:
    // un número mayor se lleva al tope al escribirlo (usuario, 2026-09-29:
    // «si se escribe un valor mayor que se ponga el max permitido»), y acá
    // también, por si lo que queda bajó con el borrador ya escrito.
    const { explica, explicaInvalido } = cuenta;
    const escribirMontoCausa = (valor) => setMontoCausa(hastaElTope(valor, aMonto(objetivo)).valor);
    const quedaTrasCausa = via === 'JUSTIFICA' && !explicaInvalido ? objetivo - explica : 0;

    const alternar = useCallback((id) => {
        setMarcadas((prev) => {
            const s = new Set(prev);
            if (s.has(id)) s.delete(id); else s.add(id);
            return s;
        });
    }, []);

    // Nadie responde por más de lo que queda sin causa: se lleva al tope.
    const cambiarMonto = useCallback((id, valor) => {
        const v = hastaElTope(valor, pendiente).valor;
        setMontos((prev) => new Map(prev).set(id, v === '' ? '' : Number(v)));
    }, [pendiente]);

    const cerrarFormulario = useCallback(() => {
        if (claveBorrador) clearDraft(claveBorrador);
        setAbriendo(false); setVia(null); setCausa(''); setEvidenciaRef(''); setFoto(null); setMontoCausa('');
        setMapfreId('');
        setElegidos([]); setBuscarDoc('');
    }, [claveBorrador]);

    const guardar = useCallback(async () => {
        // Con documentos elegidos, la causa la escribe el servidor si nadie la
        // escribió y el comprobante es el propio documento.
        if (conDocumentos) {
            const r = await explicar(corte, {
                montoVisto: tramo,
                documentos: elegidos.map((d) => ({ tipo: d.tipo, id: d.id })),
                causa: causa.trim() || null,
            });
            if (r) {
                cerrarFormulario();
                onCambio?.();
            }
            return;
        }
        const ids = [...marcadas];
        const personas = via === 'REPONE'
            ? ids.map((id) => ({
                employee_id: id,
                monto: Number(montos.get(id) ?? 0),
                del_turno: !!candidatos.find((c) => c.id === id)?.del_turno,
            }))
            : [];
        const nombres = personas.map((p) => ({
            nombre: candidatos.find((c) => c.id === p.employee_id)?.name || '',
            monto: p.monto,
        }));
        // La foto se sube ANTES de resolver: la URL es parte de la resolución.
        // Si la subida falla no se resuelve — una causa encontrada sin su
        // respaldo es justo lo que el servidor rechaza.
        let evidenciaFoto = null;
        if (via === 'JUSTIFICA' && foto) {
            setSubiendo(true); setErrorFoto('');
            try {
                evidenciaFoto = await subirEvidenciaDeDiferencia(foto, { salaId: corte?.branch_id, userId: user?.id });
            } catch (e) {
                setErrorFoto(mensajeAmigable(e, 'No se pudo subir la foto.'));
                setSubiendo(false);
                return;
            }
            setSubiendo(false);
        }
        const r = await resolver(corte, {
            via, causa, montoVisto: tramo,
            // La causa cubre lo que dice; la vía de dinero, todo lo que queda.
            monto: via === 'JUSTIFICA' ? aMonto(explica) : pendiente,
            personas, nombres,
            evidenciaRef: via === 'JUSTIFICA' ? evidenciaRef.trim() : null,
            evidenciaFoto,
            mapfreInvoiceId: via === 'JUSTIFICA' && mapfre ? mapfre.id : null,
        });
        if (r) {
            cerrarFormulario();
            onCambio?.();
        }
    }, [marcadas, via, montos, candidatos, resolver, corte, causa, tramo, onCambio, foto, evidenciaRef, user,
        explica, pendiente, cerrarFormulario, mapfre, conDocumentos, explicar, elegidos]);

    const hechas = vivas.map((d) => (
        <ResolucionHecha
            key={d.id}
            corte={corte}
            diferencia={d}
            nombreSala={nombreSala}
            puedeResolver={puedeResolver}
            origen={origen}
            onCambio={onCambio}
            bajoMovimiento={d.via === 'JUSTIFICA' && hayMovimiento}
        />
    ));

    // Lo que queda, dicho en una línea cuando ya hay algo resuelto.
    const notaDelResto = parcial && (
        <p className="text-caption text-content-2 px-1">
            <span className="font-bold tabular-nums">{formatMoney(pendiente)}</span>
            {falta
                ? ' siguen sin causa: se explican con otro comprobante o se asignan responsables.'
                : ' siguen sin causa y quedan en el acumulado de la sucursal.'}
        </p>
    );

    const sinNadaMas = pendiente <= 0 || sev === 'ok' || !puedeResolver || corte?.estado === 'DESCARTADO';
    if (sinNadaMas) {
        if (!vivas.length) return null;
        return <div className="space-y-2">{hechas}{notaDelResto}</div>;
    }

    // ── Lo que queda sin resolver ───────────────────────────────────────────
    // Un SOBRANTE no se resuelve: se acumula en la sala para el inventario
    // (usuario, 2026-09-25). Lo único que se puede hacer con él es explicarlo
    // con comprobante, y así sale del acumulado. Ya no existe «se retira».
    if (!abriendo) {
        return (
            <div className="space-y-2">
                {hechas}
                {!falta ? (
                    <div className="space-y-1.5">
                        <p className="text-caption text-content-3">
                            {parcial
                                ? `Quedan ${formatMoney(pendiente)} en el acumulado de la sucursal. Si tienen causa, explícala y salen del acumulado.`
                                : 'Queda en el acumulado de la sucursal. Si tiene causa, explícala y sale del acumulado.'}
                        </p>
                        <Button variant="ghost" size="sm" icon={ShieldCheck} className="w-full"
                            onClick={() => { setVia('JUSTIFICA'); setAbriendo(true); }}>
                            {parcial ? 'Explicar otra parte' : 'Tiene causa: explicarlo'}
                        </Button>
                    </div>
                ) : (
                    <>
                        {notaDelResto}
                        <Button variant="secondary" icon={HandCoins} onClick={() => setAbriendo(true)} className="w-full">
                            {parcial
                                ? `Resolver lo que queda: ${formatMoney(pendiente)}`
                                : `Resolver el faltante de ${formatMoney(pendiente)}`}
                        </Button>
                    </>
                )}
            </div>
        );
    }

    const opciones = [{ value: 'JUSTIFICA', label: 'Se encontró la causa' }, { value: 'REPONE', label: 'No se encontró' }];
    const { faltaComprobante } = cuenta;

    return (
        <div className="space-y-2">
            {hechas}
            <div data-surface="card" className="p-3 space-y-3">
                <div className="flex items-baseline justify-between gap-3 flex-wrap">
                    <span className="text-caption font-black uppercase tracking-widest text-content-3">
                        {parcial
                            ? (falta ? 'Resolver lo que queda' : 'Explicar lo que queda')
                            : (falta ? 'Resolver el faltante' : 'Explicar el sobrante')}
                    </span>
                    <span className="text-body font-bold tabular-nums text-content">
                        {formatMoney(pendiente)}
                    </span>
                </div>

                {falta && (
                    <SegmentedControl
                        label="Qué se hizo"
                        value={via}
                        onChange={setVia}
                        options={opciones}
                    />
                )}

                {via === 'JUSTIFICA' && (
                    <DocumentosAnotadosDespues
                        docs={docs}
                        error={errorDocs}
                        falta={falta}
                        buscar={buscarDoc}
                        onBuscar={setBuscarDoc}
                        elegidos={elegidos}
                        onAlternar={alternarDoc}
                        reparto={reparto}
                        fechaDelCorte={corte?.fecha}
                    />
                )}

                {via && (
                    <PortalTextarea
                        label={via === 'JUSTIFICA' ? (conDocumentos ? 'Qué pasó (opcional)' : 'Qué pasó') : via === 'REPONE' ? 'Qué se revisó' : 'Causa'}
                        name="causa"
                        value={causa}
                        onChange={(e) => setCausa(e.target.value)}
                        rows={2}
                        placeholder={conDocumentos
                            ? (falta ? 'Ej.: el vale se anotó al día siguiente' : 'Ej.: se vendió y se facturó al día siguiente')
                            : via === 'JUSTIFICA'
                            ? (falta ? 'Ej.: se cobró en efectivo una venta que se registró con tarjeta' : 'De dónde salió el dinero de más')
                            : via === 'REPONE'
                                ? 'Qué se revisó sin encontrar la causa'
                                : 'Por qué se retira el sobrante'}
                    />
                )}

                {via === 'JUSTIFICA' && !conDocumentos && (
                    <div className="space-y-2">
                        {!falta && facturasMapfre?.length > 0 && (
                            <LiquidSelect
                                label="¿Fue un pago de Mapfre que no se anotó?"
                                placeholder="No, es otra causa"
                                value={mapfreId}
                                onChange={(v) => setMapfreId(v ? String(v) : '')}
                                options={facturasMapfre.map((f) => ({
                                    value: String(f.id),
                                    label: `Fac ${numeroDeFactura(f)} · ${formatMoney(Number(f.asegurado))}`,
                                    sublabel: `${fechaNumerica(f.fecha, { anio: false })} · ${hora12(f.hora)}`,
                                }))}
                            />
                        )}
                        {errorMapfre && !falta && (
                            <Notice variant="warning">No se pudieron leer las facturas de Mapfre: {errorMapfre}</Notice>
                        )}
                        {mapfre && (
                            <Notice variant="info">
                                <span className="font-bold">
                                    La Fac {numeroDeFactura(mapfre)} queda cobrada en este corte
                                </span>
                                <span className="block mt-0.5 font-normal text-content-2">
                                    El asegurado pagó {formatMoney(Number(mapfre.asegurado))} y ese dinero ya está en
                                    este corte. No se cobra otra vez. Si la causa explica otro monto, escríbelo abajo.
                                </span>
                            </Notice>
                        )}
                        {/* Cuánto explica: una causa puede no cubrir todo
                            (usuario, 2026-09-29). Vacío = todo lo que queda. */}
                        <PortalInput
                            label="Cuánto explica esta causa"
                            name="monto-causa"
                            inputMode="decimal"
                            maskType="DECIMAL"
                            prefix="$"
                            value={montoCausa}
                            onChange={(e) => escribirMontoCausa(e.target.value)}
                            placeholder={aMonto(objetivo).toFixed(2)}
                            hasError={explicaInvalido}
                            errorMessage={explicaInvalido ? 'Tiene que ser mayor que cero.' : undefined}
                            helperText={quedaTrasCausa > 0
                                ? (falta
                                    ? `Quedan ${formatMoney(aMonto(quedaTrasCausa))} sin causa. Después se explican o se asignan responsables.`
                                    : `Quedan ${formatMoney(aMonto(quedaTrasCausa))} en el acumulado de la sucursal.`)
                                : `Hasta ${formatMoney(aMonto(objetivo))}. Si el comprobante explica solo una parte, escribe cuánto.`}
                        />
                        <PortalInput
                            label="Número del comprobante corregido"
                            name="evidencia-ref"
                            value={evidenciaRef}
                            onChange={(e) => setEvidenciaRef(e.target.value)}
                            placeholder="Ingreso, vale, factura o recibo"
                        />
                        <FileField
                            label="Foto del comprobante"
                            accept="image/*"
                            maxSizeMB={10}
                            file={foto}
                            onChange={(f) => { setErrorFoto(''); setFoto(f || null); }}
                            emptyState="neutral"
                            tipoDeDocumento="comprobante"
                            hint="El comprobante que muestra la causa. Basta con el número o con la foto."
                        />
                        {errorFoto && <Notice variant="danger">{errorFoto}</Notice>}
                        {faltaComprobante && !mapfre && (
                            <p className="text-caption text-content-3">
                                Para dar la causa por encontrada hace falta el número del comprobante o una foto.
                            </p>
                        )}
                    </div>
                )}

                {via === 'REPONE' && (
                    <div className="space-y-2">
                        <div className="flex items-baseline justify-between gap-2">
                            <span className="text-caption font-black uppercase tracking-widest text-content-3">
                                Quién responde
                            </span>
                            <span className={`text-caption tabular-nums ${restan === 0 ? 'text-success-text' : 'text-danger-text'}`}>
                                {restan === 0
                                    ? 'Suma exacto'
                                    : restan > 0
                                        ? `Faltan ${formatMoney(aMonto(restan))}`
                                        : `Sobran ${formatMoney(aMonto(-restan))}`}
                            </span>
                        </div>

                        {turnoSinLeer && (
                            <Notice variant="danger" action={<Button variant="secondary" size="sm" onClick={() => setIntentoTurno((n) => n + 1)}>Volver a intentar</Button>}>
                                No se pudo leer quién estaba en el turno.
                            </Notice>
                        )}
                        {!candidatos.length && !turnoSinLeer && (
                            <div className="text-caption text-content-3">Cargando la sucursal…</div>
                        )}

                        {candidatos.map((c) => {
                            const marcada = marcadas.has(c.id);
                            return (
                                <div key={c.id} className="flex items-center gap-2">
                                    <AvatarConEstado
                                        emp={c} px={36} mostrarChip={false}
                                        className={`transition-opacity ${marcada ? '' : 'opacity-50'}`}
                                        marco={marcada ? 'border-2 border-danger' : 'border border-border-card'}
                                    />
                                    <div className="min-w-0 flex-1">
                                        <Checkbox
                                            name={`aporta-${c.id}`}
                                            checked={marcada}
                                            onChange={() => alternar(c.id)}
                                            label={shortEmployeeName(c.name)}
                                            description={Number(c.ventas) > 0
                                                ? `${c.ventas} ${Number(c.ventas) === 1 ? 'venta' : 'ventas'} en este corte`
                                                : c.del_turno ? 'Del turno' : 'Sin ventas en este corte'}
                                        />
                                    </div>
                                    {marcada && (
                                        <div className="w-28 shrink-0">
                                            <PortalInput
                                                name={`monto-${c.id}`}
                                                inputMode="decimal"
                                                maskType="DECIMAL"
                                                prefix="$"
                                                aria-label={`Cuánto le toca a ${shortEmployeeName(c.name)}`}
                                                value={montos.get(c.id) ?? ''}
                                                onChange={(e) => cambiarMonto(c.id, e.target.value)}
                                            />
                                        </div>
                                    )}
                                </div>
                            );
                        })}

                        {candidatos.length > 0 && (
                            <p className="text-caption text-content-3">
                                {candidatos.some((c) => Number(c.ventas) > 0)
                                    ? 'Vienen marcados quienes vendieron entre el corte anterior y este. Quita o agrega según corresponda.'
                                    : 'Nadie tiene ventas registradas en este tramo todavía: marca a quienes responden.'}
                            </p>
                        )}
                    </div>
                )}

                {via === 'REPONE' && (
                    <Notice variant="info">
                        <span className="font-bold">Al guardar, cada responsable queda con su saldo</span>
                        <span className="block mt-0.5 font-normal text-content-2">
                            Después se abona por persona o todo junto, en uno o varios días. Cada abono imprime su comprobante. Es una reposición voluntaria. Nunca se descuenta del salario.
                        </span>
                    </Notice>
                )}

                <div className="flex items-center justify-end gap-1.5">
                    <Button variant="ghost" size="sm" disabled={ocupado} onClick={cerrarFormulario}>
                        Volver
                    </Button>
                    <Button
                        variant="primary"
                        size="sm"
                        loading={ocupado || subiendo}
                        disabled={conDocumentos
                            ? reparto.sobran.length > 0
                            : (!via || !causa.trim() || faltaComprobante || explicaInvalido
                                || (via === 'REPONE' && (restan !== 0 || !marcadas.size)))}
                        onClick={guardar}
                    >
                        {via === 'REPONE' ? 'Asignar responsables' : 'Guardar'}
                    </Button>
                </div>
            </div>
        </div>
    );
}

/**
 * La venta, el ingreso o el vale que se anotó DESPUÉS (2026-11-27).
 *
 * Con sobrante la base ofrece ventas e ingresos en efectivo de los 7 días que
 * siguen al corte; con faltante, vales. Cada uno explica lo que trae o lo que
 * queda, en el orden en que se eligieron — la misma cuenta que va a hacer la
 * base (`repartirEnDocumentos`).
 *
 * No se lista nada hasta que se escribe (usuario, 2026-11-27: «no muestres
 * nada, mejor que se busque»): una sala vende cientos de facturas en una
 * semana y la lista entera se veía desordenada. Lo elegido queda arriba como
 * tarjeta, con lo que explica cada uno.
 */
const MAX_RESULTADOS = 8;
const ICONO_DOC = { VENTA: Receipt, INGRESO: ArrowDownLeft, VALE: ArrowUpRight };
function DocumentosAnotadosDespues({ docs, error, falta, buscar, onBuscar, elegidos, onAlternar, reparto, fechaDelCorte }) {
    const marcadas = useMemo(() => new Set(elegidos.map(claveDeDocumento)), [elegidos]);
    const consulta = buscar.trim();
    const resultados = useMemo(() => {
        if (!consulta) return [];
        return filtrarDocumentos(docs || [], consulta).resultados
            .filter((d) => !marcadas.has(claveDeDocumento(d)));
    }, [docs, consulta, marcadas]);

    if (docs == null) {
        return <p className="text-caption text-content-3">Cargando…</p>;
    }
    if (error) {
        return <Notice variant="warning">No se pudo leer lo anotado después: {error}</Notice>;
    }
    if (!docs.length) return null;

    const explicaDe = new Map(reparto.partes.map((p) => [claveDeDocumento(p.doc), p.explica]));
    const sobra = new Set(reparto.sobran.map(claveDeDocumento));
    const diaCorte = fechaNumerica(fechaDelCorte, { anio: false });
    const queBusca = falta ? 'el vale' : 'la factura o el ingreso';
    const elegir = (d) => { onAlternar(d); onBuscar(''); };

    return (
        <section data-surface="card" className="space-y-2.5 p-3">
            <div className="space-y-0.5">
                <h4 className="text-body-sm font-bold text-content">
                    {falta ? '¿El vale se anotó después?' : '¿Se facturó después?'}
                </h4>
                <p className="text-caption text-content-3">
                    Busca {queBusca} por número o monto. El dinero no se mueve de su bolsa.
                </p>
            </div>

            {elegidos.length > 0 && (
                <ul className="space-y-1.5">
                    {elegidos.map((d) => {
                        const k = claveDeDocumento(d);
                        const Icono = ICONO_DOC[d.tipo] || Receipt;
                        const explica = explicaDe.get(k);
                        const parcial = explica != null && Math.abs(explica - Number(d.monto)) >= 0.005;
                        const sobraEste = sobra.has(k);
                        return (
                            <li key={k}
                                className={`flex items-center gap-3 rounded-lg border px-3 py-2 ${sobraEste
                                    ? 'border-warning/40 bg-warning/10'
                                    : 'border-success/30 bg-success/10'}`}>
                                <Icono size={18} aria-hidden="true"
                                    className={sobraEste ? 'text-warning-text shrink-0' : 'text-success-text shrink-0'} />
                                <div className="min-w-0 flex-1">
                                    <span className="block text-body-sm font-semibold text-content truncate">
                                        {rotuloDeDocumento(d)}
                                    </span>
                                    <span className="block text-caption text-content-3 truncate">
                                        {sobraEste ? 'Ya no hace falta: quítalo' : [cuandoDeDocumento(d), d.detalle].filter(Boolean).join(' · ')}
                                    </span>
                                </div>
                                <div className="text-right shrink-0">
                                    <span className="block text-body-sm font-bold text-content tabular-nums">
                                        {formatMoney(parcial ? explica : d.monto)}
                                    </span>
                                    {parcial && (
                                        <span className="block text-caption text-content-3 tabular-nums">
                                            de {formatMoney(d.monto)}
                                        </span>
                                    )}
                                </div>
                                <button type="button" onClick={() => onAlternar(d)}
                                    aria-label={`Quitar ${rotuloDeDocumento(d)}`}
                                    className="-mr-1 grid place-items-center size-[var(--tap-min)] rounded-full text-content-3 hover:text-content hover:bg-surface-card-hover active:scale-[0.97]">
                                    <X size={16} />
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}

            {reparto.queda > 0.005 && (
                <div className="space-y-1.5">
                    <SearchInput value={buscar} onChange={onBuscar}
                        placeholder={elegidos.length ? 'Agregar otro: número o monto' : 'Número o monto'}
                        ariaLabel={`Buscar ${queBusca}`} />
                    {consulta && resultados.length > 0 && (
                        <ul className="rounded-lg border border-border-card divide-y divide-border-card overflow-hidden">
                            {resultados.slice(0, MAX_RESULTADOS).map((d) => {
                                const Icono = ICONO_DOC[d.tipo] || Receipt;
                                return (
                                    <li key={claveDeDocumento(d)}>
                                        <button type="button" onClick={() => elegir(d)}
                                            className="w-full flex items-center gap-3 text-left px-3 py-2 min-h-[var(--tap-min)] hover:bg-surface-card-hover active:scale-[0.99]">
                                            <Icono size={16} aria-hidden="true" className="text-content-3 shrink-0" />
                                            <span className="min-w-0 flex-1">
                                                <span className="block text-body-sm font-semibold text-content truncate">{rotuloDeDocumento(d)}</span>
                                                <span className="block text-caption text-content-3 truncate">
                                                    {[cuandoDeDocumento(d), d.detalle].filter(Boolean).join(' · ')}
                                                </span>
                                            </span>
                                            <span className="text-body-sm font-semibold text-content tabular-nums shrink-0">{formatMoney(d.monto)}</span>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                    {consulta && resultados.length > MAX_RESULTADOS && (
                        <p className="text-caption text-content-3">Hay {resultados.length - MAX_RESULTADOS} más. Escribe más del número.</p>
                    )}
                    {consulta && resultados.length === 0 && (
                        <p className="text-caption text-content-3">
                            Nada con «{consulta}». Escribe el número completo o el monto: se busca en lo cobrado en efectivo en los 7 días después del {diaCorte}.
                        </p>
                    )}
                </div>
            )}

            {elegidos.length > 0 && !reparto.sobran.length && (
                <div className="flex items-start gap-2 rounded-lg bg-surface-tab-track px-3 py-2">
                    <CheckCircle2 size={16} aria-hidden="true"
                        className={`mt-0.5 shrink-0 ${reparto.queda > 0.005 ? 'text-content-3' : 'text-success-text'}`} />
                    <p className="text-caption text-content-2">
                        <span className="font-bold text-content tabular-nums">
                            {reparto.queda > 0.005
                                ? `Explica ${formatMoney(reparto.explica)}. Quedan ${formatMoney(reparto.queda)}.`
                                : `Explica toda la diferencia: ${formatMoney(reparto.explica)}.`}
                        </span>{' '}
                        {falta
                            ? `Ese dinero salió de la caja del ${diaCorte}. Nadie lo tiene que reponer.`
                            : `Ese dinero se queda en la bolsa del ${diaCorte}.`}
                    </p>
                </div>
            )}
        </section>
    );
}
