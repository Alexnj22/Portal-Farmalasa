import React, { useCallback, useState, lazy, Suspense } from 'react';
import { Camera, PackageCheck, PackageX, ScanLine } from 'lucide-react';
import ModalShell from '../../components/common/ModalShell';
import CuerpoDialogo from '../../components/common/CuerpoDialogo';
import Button from '../../components/common/Button';
import Notice from '../../components/common/Notice';
import { SkeletonText } from '../../components/common/StateViews';
import useCapturaDeCarne from '../../plataforma/useCapturaDeCarne';
import { fetchTrasladoPorCodigo, recibirTraslado } from '@nucleo/data/traslados';
import { textoSobrantePorConfirmar } from '@nucleo/data/envios';
import { fetchBolsaAjena, reportarBolsaPorError } from '@nucleo/data/rutaBolsas';
import DeclararFaltantes from './DeclararFaltantes';
import { declararFaltanteTardio, HORAS_PARA_DECLARAR_TARDE, renglonesDeLaBolsa as renglonesDeLaBolsaDe, sePuedeDeclararTarde } from '@nucleo/data/faltantes';
import { FilaEnvioPorDecidir } from './FilasEnvio';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { fmtCuando } from '@nucleo/utils/trasladoTexto';
import LecturaQueNoEntro from './LecturaQueNoEntro';

// La cámara pesa y sólo hace falta si alguien la pide: el camino normal es el
// lector de la sala, que teclea. Regla de las librerías pesadas de CLAUDE.md.
const LectorDeCodigo = lazy(() => import('../../components/common/LectorDeCodigo'));

/**
 * Confirmar que la bolsa llegó, escaneando el ticket que trae pegado.
 *
 * Reemplaza a la firma a lápiz que traía el papel hasta v2.730.3. Una firma no
 * se puede consultar después, no dice a qué hora llegó y —lo que importa acá—
 * no puede avisar que ese traslado YA se había confirmado.
 *
 * ── Los cuatro desenlaces, y por qué ninguno es un error genérico ──────────
 * Lo que se escanea es papel que alguien tiene en la mano, así que «no se pudo»
 * no sirve: hay que decir QUÉ es lo que hay en la mano.
 *
 *   · **Es una bolsa mía y falta recibirla** → se muestra qué trae y se confirma.
 *   · **Ya la recibieron** → se dice quién y cuándo. No es un fallo: es la
 *     respuesta que se vino a buscar, y por eso se pinta en verde y no en rojo.
 *   · **El código es de un pedido de Bodega** → el número de traslado es UNA
 *     sola secuencia compartida, así que un papel de pedido escanea igual de
 *     bien. Decirlo evita el callejón de «ese código no existe» sobre algo que
 *     sí existe.
 *   · **No aparece** → puede ser que no exista o que sea de otra sala; el RLS no
 *     deja distinguirlo y el mensaje dice las dos cosas en vez de afirmar una.
 *
 * ── Dos lectores, un solo camino ──────────────────────────────────────────
 * El de la sala teclea (`useCapturaDeCarne` lo separa de una persona por la
 * velocidad) y la cámara es el respaldo para quien escanea parado junto a las
 * bolsas. Los dos entregan el mismo texto a `buscar`, así que hay un solo
 * detector que corregir.
 *
 * A diferencia del carné, **acá un código tecleado SÍ vale**: el número no está
 * escrito en ninguna parte del papel —va sólo adentro de las barras— así que
 * nadie puede teclearlo de memoria, y no hay presencia que probar.
 */
/**
 * ¿Queda plazo para anotar un faltante sobre una bolsa YA recibida?
 *
 * El corte se calcula acá ADEMÁS de en el servidor, que es la autoridad:
 * ofrecer un botón que el servidor va a rechazar es peor que no ofrecerlo —
 * quien lo aprieta ya contó la caja y se lleva un «no» sobre algo que hizo bien.
 *
 * Cuándo se cerró la recepción no es lo mismo en las dos familias: la solicitud
 * lo guarda en un solo momento; el envío se decide renglón por renglón, así que
 * es el ÚLTIMO — cuando se terminó de mirar la caja.
 */
const dentroDelPlazo = (t) => sePuedeDeclararTarde(t);

export default function ConfirmarPorCodigo({ abierto, onCerrar, onHecho }) {
    const [buscando, setBuscando] = useState(false);
    const [ocupado,  setOcupado]  = useState(false);
    const [error,    setError]    = useState('');
    const [hallado,  setHallado]  = useState(null);
    const [conCamara, setConCamara] = useState(false);
    const [listo,    setListo]    = useState(null);   // el que se acaba de recibir
    // Lo que la sala dice que NO venía en la bolsa. Vacío es el camino normal.
    const [faltaron, setFaltaron] = useState([]);
    // Lo que vino DE MÁS (2026-11-12): viaja con la recepción, como el faltante.
    const [sobraron, setSobraron] = useState([]);
    // Y lo mismo, pero sobre una bolsa que YA se recibió. Va aparte porque no
    // viaja con la recepción: es su propia escritura, con su propio plazo.
    const [tarde,    setTarde]    = useState([]);
    /* Si la bolsa ya se recibió, ¿queda plazo para anotar lo que faltó?
     *
     * Se resuelve AL LEER el código y no en cada render: `Date.now()` durante el
     * render es una llamada impura —el linter la corta— y además el valor no
     * tiene por qué cambiar mientras alguien mira la misma pantalla. */
    const [puedeTarde, setPuedeTarde] = useState(false);
    // La bolsa de OTRA sala que llegó acá (2026-11-12): para quién es y si ya
    // se reportó. Sólo se pregunta cuando el ticket no es visible para la sala.
    const [ajena, setAjena] = useState(null);

    const buscar = useCallback(async (codigo) => {
        setBuscando(true); setError(''); setHallado(null); setListo(null); setFaltaron([]); setSobraron([]); setTarde([]); setPuedeTarde(false); setAjena(null);
        const { traslado, error: e } = await fetchTrasladoPorCodigo(codigo);
        if (e) { setBuscando(false); setError(mensajeAmigable(e, 'No se pudo leer ese código.')); return; }
        const invisible = !traslado?.es_de_un_pedido && (traslado?.es_un_envio ? !traslado.envio_bolsa : !traslado?.id);
        if (invisible) {
            const { bolsa } = await fetchBolsaAjena(codigo);
            if (bolsa && !bolsa.es_para_esta_sala) setAjena({ ...bolsa, leido: String(codigo) });
        }
        setBuscando(false);
        setHallado(traslado);
        setPuedeTarde(dentroDelPlazo(traslado));
    }, []);

    // La captura global de teclas sólo existe mientras el diálogo está abierto y
    // no hay nada que confirmar: con una bolsa ya en pantalla, un escaneo nuevo
    // la reemplazaría sin que nadie lo pidiera.
    //
    // `aceptarTecleado` + `sinEnter`: acá el candado de velocidad no protege
    // nada —el número no está impreso en el papel, así que no hay memoria que
    // valga— y en cambio TIRABA la lectura de todo lector que no manda Enter, o
    // que teclea con un hueco de más de 80ms entre caracteres. En las dos
    // formas el diálogo se quedaba en «Esperando el código del ticket» sin
    // decir nada, y la cámara del teléfono leía el mismo papel a la primera.
    const { teclas, diagnostico, eventos } = useCapturaDeCarne(
        abierto && !hallado && !listo && !conCamara, buscar,
        { aceptarTecleado: true, sinEnter: true },
    );

    /* Se limpia AL CERRAR, y se ajusta durante el render y no en un efecto.
     *
     * Un efecto que llama a `setState` provoca un render en cascada —lo marca
     * `react-hooks/set-state-in-effect`— y acá no hace falta: React documenta
     * este patrón justamente para «reiniciar cuando una prop cambia». Sin la
     * limpieza, volver a abrir el diálogo mostraría la bolsa del escaneo
     * anterior como si fuera la que se acaba de leer, que es la peor confusión
     * posible en una pantalla que confirma llegadas. */
    const [estabaAbierto, setEstabaAbierto] = useState(abierto);
    if (abierto !== estabaAbierto) {
        setEstabaAbierto(abierto);
        if (!abierto) { setHallado(null); setListo(null); setError(''); setConCamara(false); setFaltaron([]); setSobraron([]); setTarde([]); setPuedeTarde(false); setAjena(null); }
    }

    const reportarAjena = async () => {
        if (!ajena) return;
        setOcupado(true); setError('');
        const r = await reportarBolsaPorError(ajena.leido);
        setOcupado(false);
        if (!r?.ok) { setError(r?.error ?? 'No se pudo reportar.'); return; }
        setAjena({ ...ajena, ya_reportada_aqui: true });
    };

    const confirmar = async () => {
        if (!hallado?.id) return;
        setOcupado(true); setError('');
        const r = await recibirTraslado(hallado.id, faltaron, sobraron);
        setOcupado(false);
        if (!r?.ok) {
            // El servidor tiene la última palabra y sabe decir que ya se recibió
            // —`YA_RECIBIDO`—, que es distinto de un fallo: entre que se escaneó
            // y se apretó, alguien más pudo haberla recibido.
            if (r?.codigo === 'YA_RECIBIDO') {
                setHallado({ ...hallado, ya_recibido: true });
                setError('');
                return;
            }
            setError(r?.error ?? 'No se pudo confirmar la llegada.');
            return;
        }
        // El faltante NO puede tumbar la recepción: el producto ya entró. Se dice
        // aparte, que es lo único honesto — la caja llegó y lo que faltó quedó
        // sin anotar, y esas dos cosas hay que poder verlas juntas.
        const aparte = [r?.faltante_error, r?.sobrante_error, r?.sobrante?.ok === false ? r.sobrante.error : null]
            .filter(Boolean);
        if (aparte.length) setError(aparte.join(' · '));
        setListo({ ...hallado, faltaron: faltaron.length, sobraron: r?.sobrante?.ok ? sobraron.length : 0, origenSobrante: r?.sobrante?.origen ?? null });
        setHallado(null);
        setFaltaron([]);
        setSobraron([]);
        onHecho?.();
    };

    /* ── Anotarlo cuando la bolsa ya se recibió ────────────────────────────
     *
     * Es el caso real: se aprieta «ya llegó» y se cuenta después. El papel está
     * en la mano —por eso vive acá, en el escaneo— y el plazo lo decide el
     * servidor: la pantalla no repite el número de horas, sólo muestra lo que
     * conteste si se pasó. */
    const anotarTarde = async () => {
        const id = hallado?.id ?? hallado?.envio_bolsa?.id;
        if (!id || !tarde.length) return;
        setOcupado(true); setError('');
        const r = await declararFaltanteTardio(id, tarde);
        setOcupado(false);
        if (!r.ok) { setError(r.error ?? 'No se pudo anotar lo que faltó.'); return; }
        setListo({ origen: hallado?.origen ?? hallado?.envio_bolsa?.origen_branch_name, faltaron: r.declarados });
        setHallado(null); setTarde([]);
        onHecho?.();
    };

    // Los renglones sobre los que se declara, en la forma que espera
    // `DeclararFaltantes`: la POSICIÓN es la clave, no el lugar en la lista.
    const renglonesDeLaBolsa = renglonesDeLaBolsaDe(hallado);

    if (!abierto) return null;

    return (
        <ModalShell open onClose={() => !ocupado && onCerrar()} maxWidthClass="max-w-lg"
            closeOnEsc={!ocupado} surface={null} ariaLabel="Recibir traslado escaneando el ticket">
            <CuerpoDialogo
                titulo="Recibir traslado"
                subtitulo="Pasa el lector por el código del ticket del paquete"
                icono={ScanLine}
                anchoEscritorio="max-w-lg"
                pie={<>
                    {hallado?.id && !hallado.ya_recibido && !hallado.es_un_envio && (
                        /* El rótulo cambia con lo que se declaró, y no es
                           cosmético: apretar «Sí, llegó completa» habiendo
                           escrito que faltaron dos es el botón contradiciendo
                           al formulario de arriba. */
                        <Button icon={PackageCheck} loading={ocupado} disabled={ocupado} onClick={confirmar}>
                            {ocupado ? 'Confirmando…'
                                : (faltaron.length ? 'Recibir y anotar lo que faltó'
                                    : sobraron.length ? 'Recibir y avisar lo de más' : 'Sí, llegó completa')}
                        </Button>
                    )}
                    {puedeTarde && tarde.length > 0 && (
                        <Button icon={PackageX} loading={ocupado} disabled={ocupado} onClick={anotarTarde}>
                            {ocupado ? 'Anotando…' : 'Anotar lo que faltó'}
                        </Button>
                    )}
                    {(hallado || listo) && !ocupado && (
                        <Button variant="secondary" onClick={() => { setHallado(null); setListo(null); setError(''); setFaltaron([]); setSobraron([]); setTarde([]); setPuedeTarde(false); setAjena(null); }}>
                            Escanear otro
                        </Button>
                    )}
                    <Button variant="secondary" disabled={ocupado} onClick={onCerrar}>Cerrar</Button>
                </>}>
                <div className="flex flex-col gap-3 text-left">
                    {error && <Notice variant="danger">{error}</Notice>}

                    {listo && (
                        <Notice variant={listo.faltaron ? 'warning' : 'success'}>
                            Confirmada la llegada de {listo.origen ?? 'la otra sucursal'}.
                            {listo.faltaron
                                ? ` Quedó anotado que faltaron ${listo.faltaron} ${listo.faltaron === 1 ? 'producto' : 'productos'}.`
                                  + ` Ya le avisamos a ${listo.origen ?? 'la otra sucursal'}.`
                                : ' Escanea el siguiente paquete cuando quieras.'}
                            {listo.sobraron
                                ? ` ${textoSobrantePorConfirmar(listo.origenSobrante ?? listo.origen)}`
                                : ''}
                        </Notice>
                    )}

                    {buscando && <SkeletonText lines={3} />}

                    {!hallado && !listo && !buscando && (
                        <div className="flex flex-col items-center gap-3 py-4">
                            <div className="relative w-16 h-16 rounded-2xl bg-chart-1/10 border-2 border-chart-1/30 flex items-center justify-center">
                                <div className="absolute inset-0 rounded-2xl border-2 border-chart-1 pointer-events-none animate-pulse" />
                                <ScanLine size={28} className="text-chart-1-text" />
                            </div>
                            <p className="text-body-sm text-content-2 text-center">
                                {teclas > 0 ? 'Leyendo…' : 'Esperando el código del ticket'}
                            </p>
                            {/* ── Qué mandó el lector, cuando no alcanzó ───────
                                Si esta caja se dibuja, la última ráfaga NO se
                                entregó — una que se entrega deja `hallado` y
                                este bloque no se pinta. Y sin decirlo, «el
                                lector no funciona» y «el lector no manda nada»
                                se ven idénticos, que son dos problemas con dos
                                arreglos distintos y en dos sitios distintos. */}
                            <LecturaQueNoEntro d={diagnostico} eventos={eventos} />
                            <Button variant="secondary" icon={Camera} onClick={() => setConCamara(true)}>
                                Usar la cámara
                            </Button>
                        </div>
                    )}

                    {/* ── La bolsa de un ENVÍO ─────────────────────────────
                        No se recibe de un botón: nadie la pidió, así que se
                        decide producto por producto —me la quedo, la devuelvo,
                        o no llegó—. La pantalla que hace eso ya existe y es la
                        misma de la lista: reusarla es lo que evita dos
                        decisiones que se parecen y se comportan distinto. */}
                    {hallado?.es_un_envio && hallado.envio_bolsa
                        && (hallado.envio_bolsa.lineas ?? []).some(l => l?.estado === 'enviada') && (
                        <FilaEnvioPorDecidir
                            envio={hallado.envio_bolsa}
                            onHecho={() => { setListo({ origen: hallado.envio_bolsa.origen_branch_name }); setHallado(null); onHecho?.(); }}
                        />
                    )}
                    {/* La bolsa de un envío que YA se contestó. Sin esta rama la
                        tarjeta de decidir se pintaba vacía y con el botón
                        apagado: un callejón sin salida sobre un papel que sí
                        existe. Dice en qué terminó y, si queda plazo, deja
                        anotar lo que faltó. */}
                    {hallado?.es_un_envio && hallado.envio_bolsa
                        && !(hallado.envio_bolsa.lineas ?? []).some(l => l?.estado === 'enviada') && (
                        <div data-surface="card" className="px-3 py-2.5 flex flex-col gap-2">
                            <p className="text-body-sm font-bold text-content-1">
                                {hallado.envio_bolsa.origen_branch_name ?? 'La otra sucursal'}
                                {' → '}{hallado.envio_bolsa.branch_name ?? 'esta sucursal'}
                            </p>
                            <Notice variant="success">Este paquete ya se contestó.</Notice>
                            <ul className="flex flex-col gap-1">
                                {(hallado.envio_bolsa.lineas ?? []).map(l => (
                                    <li key={l.posicion} className="flex justify-between gap-3 text-body-sm">
                                        <span className="text-content-2">{l?.descripcion ?? 'Sin nombre'}</span>
                                        <span className="font-bold text-content-1">{l?.cantidad}</span>
                                    </li>
                                ))}
                            </ul>
                            {puedeTarde && (
                                <DeclararFaltantes
                                    items={renglonesDeLaBolsa}
                                    valor={tarde}
                                    onCambio={setTarde}
                                    deshabilitado={ocupado}
                                    origen={hallado.envio_bolsa.origen_branch_name}
                                />
                            )}
                        </div>
                    )}
                    {ajena && (
                        <div data-surface="card" className="px-3 py-2.5 flex flex-col gap-2">
                            <p className="text-body-sm font-bold text-content-1">
                                Este paquete es para {ajena.destino ?? 'otra sucursal'}, no para tu sucursal
                            </p>
                            <p className="text-micro text-content-3">
                                Ticket {ajena.codigo} · sale de {ajena.origen ?? 'otra sucursal'}
                            </p>
                            {ajena.ya_reportada_aqui ? (
                                <Notice variant="success">
                                    Ya quedó anotado que está aquí. Bodega y quien lo entregó ya saben. La próxima ruta lo lleva a {ajena.destino ?? 'su sucursal'}.
                                </Notice>
                            ) : (
                                <>
                                    <p className="text-body-sm text-content-2">
                                        Si lo dejaron aquí, repórtalo. Avisamos a Bodega y a quien lo entregó, y la próxima ruta lo lleva a su sucursal.
                                    </p>
                                    <Button variant="secondary" disabled={ocupado} loading={ocupado} onClick={reportarAjena}>
                                        Llegó aquí por error
                                    </Button>
                                </>
                            )}
                        </div>
                    )}

                    {!ajena && hallado?.es_un_envio && !hallado.envio_bolsa && (
                        <Notice variant="danger">
                            Ese ticket es de un paquete de otras sucursales. No lo puedes ver.
                        </Notice>
                    )}

                    {!ajena && hallado && !hallado.id && !hallado.es_un_envio && (
                        <Notice variant={hallado.es_de_un_pedido ? 'warning' : 'danger'}>
                            {hallado.es_de_un_pedido
                                ? 'Ese ticket es de un pedido de Bodega. Se recibe desde Pedidos.'
                                : 'No encontramos ese ticket. Puede ser de otra sucursal, o el código no se leyó bien.'}
                        </Notice>
                    )}

                    {hallado?.id && !hallado.es_un_envio && (
                        <div data-surface="card" className="px-3 py-2.5 flex flex-col gap-2">
                            <p className="text-body-sm font-bold text-content-1">
                                {hallado.origen ?? 'La otra sucursal'} → {hallado.destino ?? 'esta sucursal'}
                            </p>
                            <p className="text-micro text-content-3">
                                Envió {hallado.envio ?? 'alguien'} · Salió {fmtCuando(hallado.despachado_at)}
                            </p>
                            <ul className="flex flex-col gap-1">
                                {(hallado.items ?? []).map((it, i) => (
                                    <li key={i} className="flex justify-between gap-3 text-body-sm">
                                        <span className="text-content-2">{it?.descripcion ?? 'Sin nombre'}</span>
                                        <span className="font-bold text-content-1">{it?.cantidad}</span>
                                    </li>
                                ))}
                            </ul>
                            {hallado.ya_recibido && (
                                <Notice variant="success">
                                    Este paquete ya se había confirmado
                                    {hallado.recibio ? `, lo recibió ${hallado.recibio}` : ''}
                                    {hallado.recibido_at ? ` ${fmtCuando(hallado.recibido_at)}` : ''}.
                                </Notice>
                            )}
                            {!hallado.ya_recibido && (
                                <DeclararFaltantes
                                    items={renglonesDeLaBolsa}
                                    valor={faltaron}
                                    onCambio={setFaltaron}
                                    deshabilitado={ocupado}
                                    origen={hallado.origen}
                                />
                            )}
                            {!hallado.ya_recibido && (
                                <DeclararFaltantes
                                    modo="sobrante"
                                    items={renglonesDeLaBolsa}
                                    valor={sobraron}
                                    onCambio={setSobraron}
                                    deshabilitado={ocupado}
                                    origen={hallado.origen}
                                />
                            )}
                            {/* Ya recibida, pero todavía en plazo: el caso real
                                es contar después de apretar «ya llegó». Sin
                                esto, quien lo descubre diez minutos más tarde no
                                tiene dónde decirlo y el hueco vuelve a ser
                                invisible. */}
                            {hallado.ya_recibido && puedeTarde && (
                                <DeclararFaltantes
                                    items={renglonesDeLaBolsa}
                                    valor={tarde}
                                    onCambio={setTarde}
                                    deshabilitado={ocupado}
                                    origen={hallado.origen}
                                />
                            )}
                        </div>
                    )}
                </div>
            </CuerpoDialogo>

            {conCamara && (
                <Suspense fallback={null}>
                    <LectorDeCodigo
                        abierto
                        titulo="Escanear el ticket del paquete"
                        onCerrar={() => setConCamara(false)}
                        onLeer={(v) => { setConCamara(false); buscar(v); }}
                    />
                </Suspense>
            )}
        </ModalShell>
    );
}
