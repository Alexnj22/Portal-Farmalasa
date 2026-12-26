import React, { useState, useEffect, useMemo, useRef } from 'react';
import { ArrowLeftRight, CalendarClock, Hash, PackageCheck, Printer, Truck } from 'lucide-react';
import { Trayecto, PildoraEspera } from './PiezasTraslado';
import Button from '../../components/common/Button';
import Badge from '../../components/common/Badge';
import LiquidSelect from '../../components/common/LiquidSelect';
import PortalInput from '../../components/common/PortalInput';
import PortalTextarea from '../../components/common/PortalTextarea';
import {
    MOTIVOS_RECHAZO, despacharTraslado, recibirTraslado, rechazarTraslado,
    fetchDisponibilidadTraslado, fetchExigenciasDe, fetchLotesDeSalaEnUnidades,
} from '@nucleo/data/traslados';
import { esLoteGenerico, rotuloDeLote } from '@nucleo/utils/unidadesInventario';
import { loQueSeManda, nombreDeLinea, paquetesQueSalen, sugerenciaDeRechazo } from '@nucleo/utils/decisionTraslado';
import { cuentaDeLote, fmtCuando, fmtFechaLarga, resumenItems, lotesPedidos, loQueLlego, loQueNoSalio, metaDelEnvio, piezasDe, renglonesDe } from '@nucleo/utils/trasladoTexto';
import DeclararFaltantes from './DeclararFaltantes';
import { desdeHace, cuantoTardo } from '@nucleo/utils/movimientoTexto';
import { ChipPersona, FichaPersona } from '../solicitudes/PersonasSolicitud';
import ModalShell from '../../components/common/ModalShell';
import CuerpoDialogo from '../../components/common/CuerpoDialogo';
import OjoDeTarjeta from '../../components/common/OjoDeTarjeta';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { useAuth } from '@nucleo/context/AuthContext';
import { buscadorDePersonas } from '@nucleo/utils/movimientoTexto';
import { imprimirTicketDeTraslado, reimprimirTicketDeTraslado, loQueVaEnLaBolsa, loQueViajo } from '@nucleo/utils/imprimirTraslado';
import LoteDeLaCaja from './LoteDeLaCaja';
import VariosLotesDeLaCaja from './VariosLotesDeLaCaja';
import ElegirLoteDeEnvio from './ElegirLoteDeEnvio';
import CajaEnUnidades from './CajaEnUnidades';
import { opcionesDeLote, pedidosQueNoEstan, eleccionEfectiva, venceMasCortoQueLoPedido, correccionDeCaja, motivoDeCorreccionEnTraslado } from '@nucleo/utils/loteDeEnvio';
import { corregirLoteEnSala } from '@nucleo/data/inventoryMovements';
import Notice from '../../components/common/Notice';
import AvisoDeFalta from '../../components/common/AvisoDeFalta';
import { irAlCampo } from '../../plataforma/irAlCampo';
import { hoySV } from '@nucleo/utils/fecha';
import { hora12 } from '@nucleo/utils/hora';
import { LOTE_DE_CAJA_VACIO, FILA_DE_VARIOS_LOTES, faltaEnVariosLotes, variosLotesParaEnviar } from '@nucleo/utils/loteDeCaja';

import { mensajeAmigable } from '@nucleo/utils/errorMessages';
/* Cuántos lotes entran en la TARJETA. El resto se lee en el detalle: con la
 * rejilla igualando alturas, un traslado de doce lotes estira a todas las demás
 * y empuja el botón fuera de la pantalla. Dos es lo que cabe sin que la tarjeta
 * con lotes y la que no los tiene se vean de dos familias distintas. */
const LOTES_EN_TARJETA = 2;

// Las filas de un traslado, en un solo lugar.
//
// Vivían dentro de `WidgetTransferRequests`. Al nacer la vista `/traslados`
// hacían falta en los dos sitios, y la salida fácil —copiarlas— es la que
// termina con dos filas que se parecen y se comportan distinto: la del widget
// preguntando la disponibilidad antes de despachar y la de la vista no, o al
// revés. El envase cambia (modal angosto contra vista ancha); lo que la fila
// DICE y lo que la fila HACE, no.

/** El recorrido, siempre en el mismo sentido: de dónde sale → a dónde va. */
export function Recorrido({ meta, className = '' }) {
    return (
        <span className={`truncate ${className}`}>
            {meta?.origen_branch_name ?? 'La otra sucursal'} → {meta?.branch_name ?? 'destino'}
        </span>
    );
}

/* Un lote en una línea de chips: el número (es lo que se coteja contra la caja),
 * el vencimiento y cuántas unidades. Antes era «GENERICO · 01 feb 29 — 30
 * unidades» en tinta terciaria de 9 px. */
function ChipsDeLote({ lote: l }) {
    const generico = esLoteGenerico(l.lote);
    return (
        <span className="flex flex-wrap items-center gap-1 text-micro font-bold text-content-2">
            <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 ring-1 ring-inset ${
                generico ? 'bg-warning/10 ring-warning/30 text-warning-text' : 'bg-surface-input ring-divider text-content'
            }`}>
                <Hash size={10} strokeWidth={2.5} className="shrink-0 text-content-3" />
                <span className={generico ? '' : 'font-mono'}>{rotuloDeLote(l.lote)}</span>
            </span>
            {/* La fecha de un GENERICO no es de ninguna caja: no se muestra. */}
            {l.vence && !generico && (
                <span className="inline-flex items-center gap-1 rounded-md bg-surface-input px-1.5 py-0.5 ring-1 ring-inset ring-divider">
                    <CalendarClock size={10} strokeWidth={2.5} className="shrink-0 text-content-3" />
                    {fmtFechaLarga(l.vence)}
                </span>
            )}
            <span className="tabular-nums text-content-3">
                {cuentaDeLote(l.unidades, l)}
            </span>
        </span>
    );
}

/* El lote dentro de un renglón de texto. El número es lo que se coteja contra
 * la caja, así que va en tinta principal y no en la terciaria del resto; y la
 * existencia sin lote asignado se dice como tal, en ámbar, sin su fecha —la de
 * un GENERICO no es de ninguna caja—. */
function LoteEnLinea({ lote, vence }) {
    if (esLoteGenerico(lote))
        return <span className="min-w-0 truncate font-bold text-warning-text">{rotuloDeLote(lote)}</span>;
    return (
        <span className="min-w-0 truncate">
            <span className="font-mono font-bold text-content">{rotuloDeLote(lote)}</span>
            {vence && <span className="text-content-2"> · vence {fmtFechaLarga(vence)}</span>}
        </span>
    );
}

/* ─── Qué trae la caja, renglón por renglón ───────────────────────────────────
 *
 * Los lotes se mostraban APLANADOS —`lotesPedidos` los saca de todos los
 * renglones y los junta— y con un solo producto eso alcanza: el nombre está
 * arriba. Con varios, no. Reportado sobre el traslado de 5 productos del 20-ago:
 * «sólo dice la cantidad de productos y los lotes, pero no veo el listado de
 * productos para confirmar que todo está bien».
 *
 * Y no era sólo un dato que faltaba: dos de esos cinco eran «BRONCODINE FLUX»
 * —uno jarabe de 120 ml y otro gotas de 30 ml—, así que la lista sin nombres se
 * podía cotejar contra el producto equivocado y darla por buena. Un lote sin su
 * producto no es una verificación, es una coincidencia.
 *
 * @param tope Cuántos productos caben antes de resumir el resto. `null` = todos,
 *             que es el detalle. La TARJETA sí lo topa: la rejilla iguala
 *             alturas, y un traslado largo estira a todas las demás y empuja el
 *             botón fuera de la pantalla.
 */
function ListaRenglones({ renglones, tope = null }) {
    const visibles = tope == null ? renglones : renglones.slice(0, tope);
    const deMas    = renglones.length - visibles.length;
    return (
        <div className="flex flex-col gap-1.5">
            {visibles.map(r => (
                <div key={r.idx} className="min-w-0">
                    {/* El nombre a la izquierda y la cuenta a la derecha: es la
                        línea que se lee contra lo que hay en la caja. */}
                    <p className="flex items-baseline justify-between gap-2 text-label font-semibold text-content">
                        <span className="min-w-0 truncate" title={r.nombre}>{r.nombre}</span>
                        <span className="shrink-0 tabular-nums text-content-2">
                            {r.cantidad} {r.presentacion}
                        </span>
                    </p>
                    {/* Sus lotes, SANGRADOS: así se leen como parte del producto
                        de arriba y no como un renglón más de la lista. */}
                    {r.lotes.map((l, i) => (
                        <p key={i} className="pl-3 flex items-baseline justify-between gap-2 text-micro font-semibold text-content-3">
                            <LoteEnLinea lote={l.lote} vence={l.vence} />
                            <span className="shrink-0 tabular-nums">
                                {cuentaDeLote(l.unidades, r)}
                            </span>
                        </p>
                    ))}
                </div>
            ))}
            {deMas > 0 && (
                <p className="text-micro font-bold text-brand-text">
                    +{deMas} {deMas === 1 ? 'producto más' : 'productos más'}
                </p>
            )}
        </div>
    );
}

/* ─── La decisión: confirmar y enviar, o no poder ─────────────────────────────
 *
 * Aparte de la fila desde el 2026-08-15, cuando la decisión del traslado se
 * mudó a Solicitudes —que es donde se contestan las otras cuatro familias— y
 * dejó de tener un solo hogar. Lo que se comparte es esto y no la fila entera:
 * el modal ya dibuja arriba qué se pide, quién lo pide y de dónde a dónde va,
 * así que meterle la fila completa habría repetido esos tres datos dentro de su
 * propio detalle.
 *
 * Lo que este bloque sabe y no se puede perder al copiarlo —por eso no se
 * copia—: que la existencia se relee AL ABRIR y no al apretar, que sin
 * existencia la única salida es rechazar con el motivo ya elegido, que la
 * sugerencia se arma con el dato fresco y viaja en el aviso, y que «Otro» sin
 * texto no es un motivo.
 */
// `paquetesQueSalen`, `nombreDeLinea`, `loQueSeManda` y `sugerenciaDeRechazo`
// viven en `utils/decisionTraslado.js` desde que la app contesta traslados:
// escritas dos veces, una mandaría una cantidad distinta sobre el mismo pedido.
const nombreDe = nombreDeLinea;

export function DecisionTraslado({ fila, onHecho }) {
    /* La sala y el nombre se SACAN de acá, no se reciben como props.
     *
     * Este componente lo montan tres pantallas —la tarjeta de Solicitudes, la
     * campana y la fila de Traslados— y una prop que hace falta para imprimir
     * sería una prop que dos de las tres se olvidan: el ticket saldría en la
     * caja equivocada, o sin decir quién pidió, y en ninguno de los dos casos
     * falla nada visible. Es [[feedback_una_prop_opt_in_es_una_prop_olvidada]]
     * aplicado antes de cometerlo: `miBranch` ya se pasa así a `FilaPorConfirmar`
     * y allá SÍ es opcional, porque allá sólo decide un rótulo.
     *
     * `miBranch` es la sala de quien está mirando, o sea de quien despacha, o
     * sea donde está la bolsa. Cuando una sala cubre a otra que está cerrada,
     * el que confirma es el de la sala que cubre — así que sale correcta por
     * construcción, sin tener que mirar `por_respaldo`. */
    const { user } = useAuth();
    const employees = useStaff(s => s.employees);
    const meta = fila.metadata ?? {};
    const miBranch = user?.branchId ?? user?.branch_id ?? null;
    const quienPide = useMemo(
        () => buscadorDePersonas(employees)(fila.employee_id)?.name ?? null,
        [employees, fila.employee_id],
    );

    const [modo,     setModo]     = useState(null);   // null | 'rechazo'
    /* Arranca VACÍO, no en el primer motivo de la lista.
     *
     * Venía `MOTIVOS_RECHAZO[0]`, o sea «Producto ya encargado» ya elegido, y
     * eso convertía el motivo en un trámite: se apretaba Rechazar sin tocar el
     * desplegable y la base lo aceptaba porque el valor estaba. Medido sobre
     * los rechazos reales del 11 al 18 de agosto: **6 de 8 decían exactamente
     * ese primer motivo**. No es que el producto estuviera encargado seis
     * veces; es que nadie lo eligió.
     *
     * Es el mismo arreglo que las bolsas de efectivo (v2.657.7): un motivo que
     * viene de fábrica no es un motivo, es un valor por defecto disfrazado de
     * decisión. Pedido del usuario, 2026-08-18. */
    const [motivo,   setMotivo]   = useState(null);
    const [texto,    setTexto]    = useState('');
    const [ocupado,  setOcupado]  = useState(false);
    const [error,    setError]    = useState('');
    const [disp,     setDisp]     = useState(null);   // null = todavía no se sabe
    /* Cuántos paquetes sale de cada renglón, por índice y como texto —es lo que
     * hay en la casilla—. Arranca en lo MÁXIMO que se puede mandar, que con
     * existencia de sobra es lo pedido y con existencia corta es lo que hay:
     * así la casilla ya trae la respuesta y sólo se toca para cambiarla. */
    const [cuantos,  setCuantos]  = useState({});
    /* Por qué no sale todo. Obligatorio en cuanto se manda de menos: es lo
     * único que le va a explicar a quien pidió por qué le llegan 2 de 3. */
    const [porQue,   setPorQue]   = useState('');

    // Los renglones tal como se guardaron. De acá salen la presentación y la
    // cantidad PEDIDA; la disponibilidad trae lo que hay. Son dos fuentes y no
    // una porque lo pedido no cambia y lo que hay sí.
    const items = useMemo(
        () => (Array.isArray(fila.metadata?.items) ? fila.metadata.items : []),
        [fila.metadata],
    );

    // Se pregunta al abrir y no al apretar: entre que alguien pide y alguien
    // contesta, la sala pudo vender lo último que le quedaba —o habérselo
    // enviado a otra sala que pidió antes—. Sin esto, quien confirma se entera
    // recién cuando el sistema le rebota el despacho.
    useEffect(() => {
        let cancelado = false;
        fetchDisponibilidadTraslado(fila.id).then(r => {
            if (cancelado || r.error) return;
            const d = r.disponibilidad;
            setDisp(d);

            const lin = Array.isArray(d?.lineas) ? d.lineas : [];
            setCuantos(Object.fromEntries(
                lin.map(l => [l.idx, String(paquetesQueSalen(l, items[l.idx]))]),
            ));

            // Si no queda NADA que mandar, la única salida honesta es rechazar
            // — y con el motivo que corresponde ya elegido, para no hacer buscar
            // lo que el portal ya sabe. Se decide acá, donde llega la respuesta,
            // y no en un efecto que vigile `disp`: es la misma decisión y un
            // solo sitio.
            if (lin.length > 0 && lin.every(l => paquetesQueSalen(l, items[l.idx]) === 0)) {
                setModo('rechazo');
                setMotivo('Sin existencia en físico');
            }
        });
        return () => { cancelado = true; };
    }, [fila.id, items]);

    const lineas = useMemo(() => (Array.isArray(disp?.lineas) ? disp.lineas : []), [disp]);

    /* ── El lote de la caja, para lo que sale SIN lote asignado (2026-11-05) ──
     *
     * En un producto regulado, la existencia sin lote asignado («GENERICO» en
     * el sistema) no puede viajar así: de la sala sale una caja con su lote
     * impreso, y quien despacha es quien la tiene en la mano. Se le pide el
     * lote y el vencimiento, y el servidor se los asigna a ESAS unidades antes
     * de despachar — sin tocar ningún otro lote.
     *
     * Se pregunta ANTES cuando la solicitud ya reservó existencia sin lote; y
     * si el servidor descubre otra (`FALTA_LOTE_DE_GENERICO`), la lista se
     * reemplaza por la suya, que es la autoridad. */
    const conGenerico = useMemo(() => items
        .map((it, posicion) => ({
            posicion, producto: it?.descripcion ?? `Producto ${it?.erp_product_id}`,
            erp: Number(it?.erp_product_id),
            unidades: (Array.isArray(it?.lotes) ? it.lotes : [])
                .filter(l => esLoteGenerico(l?.lote))
                .reduce((s, l) => s + (Number(l?.unidades) || 0), 0),
        }))
        .filter(x => x.unidades > 0), [items]);
    const [regulados,       setRegulados]       = useState(null);   // Set de erp_product_id
    const [perecederos,     setPerecederos]     = useState(null);   // Set: perecedero SIN control de lote
    const [faltaVenceSrv,   setFaltaVenceSrv]   = useState(null);   // la lista del servidor (FALTA_VENCE)
    const [venceCaja,       setVenceCaja]       = useState({});     // { [posicion]: valor de LoteDeLaCaja soloVence }
    const [sinLoteServidor, setSinLoteServidor] = useState(null);   // la lista del servidor, si la dio
    const [loteCaja,        setLoteCaja]        = useState({});     // { [posicion]: valor de LoteDeLaCaja }
    // La caja que viene de varios lotes (2026-11-16): { [posicion]: filas de
    // VariosLotesDeLaCaja }. Si está, reemplaza al lote único de esa posición.
    const [variosLotes,     setVariosLotes]     = useState({});
    // Regulados de TODA la solicitud: también hacen falta para saber si el
    // lote pedido está en la sala (ver «el lote que sale», abajo).
    const erpsDeItems = useMemo(
        () => [...new Set(items.map(it => Number(it?.erp_product_id)).filter(Boolean))], [items]);
    useEffect(() => {
        if (erpsDeItems.length === 0) return undefined;
        let cancelado = false;
        fetchExigenciasDe(erpsDeItems).then(m => {
            if (cancelado) return;
            setRegulados(new Set([...m].filter(([, e]) => e.regulado).map(([id]) => id)));
            setPerecederos(new Set([...m].filter(([, e]) => e.perecedero && !e.regulado).map(([id]) => id)));
        });
        return () => { cancelado = true; };
    }, [erpsDeItems]);
    // [{ posicion, producto, unidades }]
    const sinLote = sinLoteServidor ?? (regulados ? conGenerico.filter(x => regulados.has(x.erp)) : []);

    const [lotesSala,      setLotesSala]      = useState({});          // { [erp]: lotesEnUnidades | null }
    const [eleccion,       setEleccion]       = useState({});          // { [posicion]: { lote, vence, sinAsignar } }
    const [cambiando,      setCambiando]      = useState(() => new Set());
    /* La caja trae un lote que no está en la sala (2026-11-30): { [posicion]:
     * valor de LoteDeLaCaja }. Al enviar se corrige el inventario y sale ése.
     * `corregidos` guarda lo ya corregido, para no repetirlo en un reintento. */
    const [cajaOtro,       setCajaOtro]       = useState({});
    const [corregidos,     setCorregidos]     = useState({});          // { [posicion]: { lote, vence } }
    /* Una caja que ningún lote completa sale en unidades base (2026-11-05): el
     * servidor la ofrece (`CAJA_EN_UNIDADES`) y quien despacha la confirma. */
    const [cajaEnUnidades, setCajaEnUnidades] = useState([]);
    const [aceptaUnidades, setAceptaUnidades] = useState(() => new Set());
    const [noEstaServidor, setNoEstaServidor] = useState(null);        // { [posicion]: { pedidos, opciones } }
    const origenErp = Number(disp?.origen?.erp_sucursal_id) || null;
    // Del área de la que sale: el Área de Vencidos de Bodega es otro estante.
    const origenVencidos = fila?.metadata?.origen_vencidos === true;

    /* La propuesta por vencimiento corto (2026-11-05): si el lote que sale
     * vence antes que el pedido y dentro de 6 meses, el servidor no despacha:
     * se lo pregunta a la sala que pidió. Mientras está pendiente o después de
     * aceptada, la tarjeta vuelve a mostrar ESE lote elegido, para que lo que
     * se envíe sea exactamente lo que se aceptó. */
    const [propuestaLocal, setPropuestaLocal] = useState(null);
    const propuesta = propuestaLocal ?? fila?.metadata?.propuesta_lote ?? null;
    const propVigente = propuesta && ['pendiente', 'aceptada'].includes(propuesta.estado) ? propuesta : null;
    const dePropuesta = (pos) => propVigente?.lineas?.find(p => Number(p.posicion) === pos) ?? null;
    const salaQuePide = fila?.metadata?.branch_name ?? 'la sucursal que pidió';
    const horaSola = propuesta?.propuesta_at
        ? hora12(new Date(new Date(propuesta.propuesta_at).getTime() + 3 * 3600_000))
        : null;
    useEffect(() => {
        if (!origenErp || (!regulados?.size && !perecederos?.size)) return undefined;
        let cancelado = false;
        // Los perecederos también: si su existencia no tiene fecha, se pide la
        // de la caja (2026-11-13).
        [...(regulados ?? []), ...(perecederos ?? [])].forEach(erp => {
            fetchLotesDeSalaEnUnidades(erp, origenErp, { vencidos: origenVencidos })
                .then(l => { if (!cancelado) setLotesSala(m => ({ ...m, [erp]: l })); });
        });
        return () => { cancelado = true; };
    }, [origenErp, origenVencidos, regulados, perecederos]);

    /* Todavía no se sabe qué hay: o está viajando la respuesta, o no se pudo
     * preguntar. En los dos casos la tarjeta se comporta como antes de que esto
     * existiera —se manda lo pedido y decide el servidor—, que es lo único
     * honesto: dejar el botón apagado por una consulta que falló sería impedir
     * despachar por un dato que es una ayuda, no la autoridad. */
    const sinDatos = lineas.length === 0;

    const pedidoDe = (idx) => Number(items[idx]?.cantidad) || 0;
    const maxDe    = (l)   => paquetesQueSalen(l, items[l.idx]);
    const saleDe   = (idx) => {
        const n = Math.floor(Number(cuantos[idx]));
        return Number.isFinite(n) && n > 0 ? n : 0;
    };

    // Lo que va a viajar. Índices con su cantidad, nunca los renglones.
    const { aceptadas, hayQueMandar, recortado, nadaEnFisico } = loQueSeManda(lineas, items, cuantos);

    /* ── El lote que sale, cuando el pedido no está (2026-11-05) ─────────────
     * «Si me solicitan un producto con un lote/vence y no lo tengo, que lo
     * pueda modificar, pero confirmando que no envíe otro sólo por enviar».
     * Cada renglón regulado compara lo pedido contra los lotes de ESTA sala;
     * si no está, el despacho espera a que se elija cuál sale. Con una sola
     * opción viene elegida; con varias, hay que tocarla. «Cambiar lote» abre
     * lo mismo a mano (el sistema lo marca pero no está en el estante). Si el
     * servidor —que lee el sistema y no el espejo— dice otra cosa, manda él. */
    const lineasLote = items.map((it, pos) => {
        const erp = Number(it?.erp_product_id);
        if (!regulados?.has(erp)) return null;
        const factor = Number(it?.factor) || 1;
        const paquetes = sinDatos ? pedidoDe(pos) : (aceptadas.find(a => a.i === pos)?.cantidad ?? 0);
        if (!paquetes) return null;
        const sala = lotesSala[erp];            // undefined = leyendo · null = no se pudo
        const srv = noEstaServidor?.[pos];
        const opciones = srv?.opciones ?? (sala ? opcionesDeLote(sala, paquetes, factor) : null);
        const pedidosNo = srv?.pedidos ?? (sala ? pedidosQueNoEstan(it, sala, paquetes, factor) : []);
        const dp = dePropuesta(pos);
        const abierto = pedidosNo.length > 0 || cambiando.has(pos) || Boolean(dp);
        const desdePropuesta = dp
            ? (dp.sin_asignar ? { lote: 'GENERICO', vence: '', sinAsignar: true }
                              : { lote: dp.lote, vence: dp.vence, sinAsignar: false })
            : null;
        return {
            pos, erp, factor, paquetes, opciones, pedidosNo, abierto, dp,
            producto: it?.descripcion ?? `Producto ${erp}`,
            valor: abierto ? eleccionEfectiva(eleccion[pos] ?? desdePropuesta, opciones) : null,
        };
    }).filter(Boolean);
    const conEleccion = new Map(lineasLote.filter(x => x.abierto && x.valor).map(x => [x.pos, x]));
    // ¿Lo elegido vence antes que lo pedido? Se avisa ANTES de apretar.
    const hoy = hoySV();
    const venceDeEleccion = (x) => (x.valor?.sinAsignar ? loteCaja[x.pos]?.envio?.vence
        : (cajaOtro[x.pos]?.envio?.vence ?? x.valor?.vence));
    const cortosAhora = lineasLote.filter(x => x.abierto && x.valor
        && venceMasCortoQueLoPedido(venceDeEleccion(x), items[x.pos], hoy));
    // Esperando respuesta y sin haber cambiado nada: apretar sólo repetiría la pregunta.
    const esperandoRespuesta = propuesta?.estado === 'pendiente' && Object.keys(eleccion).length === 0;

    // El lote de la caja sólo para los renglones que salen: uno recortado a
    // cero no lleva caja. Y si se eligió un lote para el renglón, manda esa
    // elección: un lote real no pide caja; «sin lote asignado», sí.
    const pidenLote = [
        ...sinLote.filter(x => !conEleccion.has(x.posicion)
            && (sinDatos || !recortado || aceptadas.some(a => a.i === x.posicion))),
        ...[...conEleccion.values()].filter(x => x.valor.sinAsignar).map(x => ({
            posicion: x.pos, producto: x.producto, unidades: x.paquetes * x.factor, erp: x.erp,
        })),
    ];
    /* El vencimiento de la caja, para un perecedero SIN control de lote cuya
     * existencia en la sala no tiene fecha (2026-11-13). Si el servidor —que
     * lee el sistema— dice otra cosa (`FALTA_VENCE`), manda su lista. */
    const pidenVence = (faltaVenceSrv ?? items.map((it, posicion) => {
        const erp = Number(it?.erp_product_id);
        if (!perecederos?.has(erp)) return null;
        const sala = lotesSala[erp];
        if (!Array.isArray(sala) || sala.some(l => String(l?.vence || '').trim())) return null;
        return { posicion, producto: it?.descripcion ?? `Producto ${erp}`, erp,
            unidades: (Number(it?.cantidad) || 0) * (Number(it?.factor) || 1) };
    }).filter(Boolean)).filter(x => sinDatos || !recortado || aceptadas.some(a => a.i === x.posicion));

    // A quién más pedirle: la cuenta vive en `utils/decisionTraslado`.
    const sugerencia = sugerenciaDeRechazo(lineas, items);

    const confirmar = async () => {
        setError(''); setOcupado(true);
        /* Lo que la caja trae distinto, se corrige ANTES de despachar: el
         * servidor lee los lotes del sistema, así que en cuanto la corrección
         * entra el lote de la caja ya está para salir. Una por renglón; la que
         * falla frena el envío y dice por qué. */
        const elegidos = new Map([...conEleccion.values()].map(x => [x.pos, { lote: x.valor.lote, vence: x.valor.vence }]));
        for (const x of conEleccion.values()) {
            const c = correccionDeCaja(x.valor, cajaOtro[x.pos]?.envio, x.paquetes * x.factor);
            if (!c) continue;
            const { resultado, error: e } = await corregirLoteEnSala({
                erpSucursalId: origenErp, erpProductId: x.erp, descripcion: x.producto,
                lote: c.lote, vence: c.vence, unidades: c.unidades,
                loteNuevo: c.loteNuevo, venceNuevo: c.venceNuevo,
                motivo: motivoDeCorreccionEnTraslado(meta.branch_name, c.loteNuevo),
            });
            if (e) {
                setOcupado(false);
                setError(`${x.producto}: no se pudo poner el lote de la caja. ${e}`);
                return;
            }
            const nuevo = { lote: resultado?.lote ?? c.loteNuevo, vence: String(resultado?.vence ?? c.venceNuevo).slice(0, 10) };
            elegidos.set(x.pos, nuevo);
            setCorregidos(m => ({ ...m, [x.pos]: nuevo }));
            setEleccion(m => ({ ...m, [x.pos]: { ...nuevo, sinAsignar: false } }));
            setCajaOtro(m => { const n = { ...m }; delete n[x.pos]; return n; });
        }
        const r = await despacharTraslado(
            fila.id,
            recortado ? porQue.trim() : '',
            // `null` es «sale todo lo pedido»: el camino normal hace exactamente
            // el mismo viaje que antes de que existiera el despacho parcial.
            recortado ? aceptadas : null,
            pidenLote.flatMap(x => (variosLotes[x.posicion]
                ? variosLotesParaEnviar(x.posicion, variosLotes[x.posicion])
                : [{ posicion: x.posicion, ...loteCaja[x.posicion].envio }])),
            [...elegidos].map(([posicion, v]) => ({ posicion, lote: v.lote, vence: v.vence })),
            [...aceptaUnidades],
            pidenVence.map(x => ({ posicion: x.posicion, vence: venceCaja[x.posicion].envio.vence })),
        );
        setOcupado(false);
        if (!r?.ok) {
            // El servidor encontró existencia sin lote que la pantalla no
            // conocía: se piden ésos, con lo que ya se haya escrito.
            if (r?.codigo === 'FALTA_LOTE_DE_GENERICO' && Array.isArray(r.lineas)) {
                setSinLoteServidor(r.lineas.map(x => ({
                    posicion: x.posicion, producto: x.producto, unidades: x.unidades,
                    erp: Number(items[x.posicion]?.erp_product_id),
                })));
            }
            if (r?.codigo === 'FALTA_VENCE' && Array.isArray(r.lineas)) {
                setFaltaVenceSrv(r.lineas.map(x => ({
                    posicion: x.posicion, producto: x.producto, unidades: x.unidades,
                    erp: Number(items[x.posicion]?.erp_product_id),
                })));
            }
            // Ningún lote completa la presentación: se ofrece en unidades.
            if (r?.codigo === 'CAJA_EN_UNIDADES' && Array.isArray(r.lineas)) {
                setCajaEnUnidades(r.lineas);
                setError('');
                return;
            }
            // Vence antes que lo pedido: se le preguntó a la sala que pidió.
            if (['PROPUESTA_ENVIADA', 'PROPUESTA_PENDIENTE', 'PROPUESTA_RECHAZADA'].includes(r?.codigo) && r.propuesta) {
                setPropuestaLocal(r.propuesta);
                setEleccion({});
                setError(r.codigo === 'PROPUESTA_RECHAZADA' ? r.error : '');
                return;
            }
            // El lote pedido no está según el SISTEMA (el espejo pudo decir que
            // sí): se pregunta con las opciones que da el servidor.
            if (r?.codigo === 'LOTE_PEDIDO_NO_ESTA' && Array.isArray(r.lineas)) {
                setNoEstaServidor(Object.fromEntries(r.lineas.map(x => {
                    const f = Number(items[x.posicion]?.factor) || 1;
                    return [x.posicion, {
                        pedidos: x.pedidos ?? [],
                        opciones: (x.disponibles ?? []).map(d => ({
                            lote: d.lote, vence: d.vence, unidades: Number(d.paquetes) * f,
                            sinAsignar: esLoteGenerico(d.lote),
                        })),
                    }];
                })));
            }
            setError(r?.error ?? 'No se pudo despachar.');
            return;
        }

        /* El ticket que va pegado a la bolsa, y que reemplaza al tirro escrito a
         * mano. Sale DESPUÉS del despacho y no antes, por dos motivos: lleva el
         * número del traslado, que recién existe cuando el movimiento entró; y
         * un papel impreso sobre un despacho que después falla manda una bolsa
         * que nadie va a poder recibir.
         *
         * No se espera y no puede fallar el despacho —`imprimirTicketDeTraslado`
         * no lanza—: para acá el producto YA se movió, así que un problema de
         * papel no puede mostrarse como si la operación no hubiera salido. Si el
         * papel no sale, se dice aparte y se reimprime desde la tarjeta.
         *
         * La caja es la de QUIEN DESPACHA (`miBranch`), no la sala dueña del
         * producto: cuando una sala cubre a otra que está cerrada, la bolsa está
         * en su mostrador y es ahí donde tiene que salir el papel. */
        imprimirTicketDeTraslado({
            sala: miBranch,
            familia: 'solicitud',
            aplicado: r.aplicado,
            origen: meta.origen_branch_name,
            destino: meta.branch_name,
            pide: quienPide,
            // Lo que SALIÓ, con el lote y el vence que de verdad viajan (el
            // despacho puede cambiar el lote pedido). Sin detalle, lo pedido.
            items: r.aplicado?.detalle?.length
                ? loQueViajo(r.aplicado.detalle, items)
                : loQueVaEnLaBolsa(items, recortado ? aceptadas : []),
        }).then((res) => {
            if (!res?.ok) setError(`Se envió, pero el ticket no salió: ${res?.detalle ?? 'sin detalle'}`);
        // El `catch` NO sobra aunque `imprimirTicketDeTraslado` prometa no
        // lanzar: sin él, el día que esa promesa deje de cumplirse —o que este
        // mismo `then` reviente— queda una rejection sin dueño, que en el
        // navegador es un error de consola que nadie mira y acá lo destapó la
        // prueba del papel muerto. La promesa que no se espera se protege en su
        // sitio, no en la confianza de que el otro lado se porte bien.
        }).catch((e) => {
            console.error('ticket de traslado:', e);
            setError('Se envió, pero el ticket no salió.');
        });

        // Con el desenlace: quien lo abrió desde un aviso necesita saber en qué
        // terminó para apagar el botón con el rótulo correcto. Las listas que ya
        // lo usaban recargan entero y lo ignoran.
        onHecho('APPROVED');
    };

    const rechazar = async () => {
        setError(''); setOcupado(true);
        const { error: e } = await rechazarTraslado(fila.id, motivo, texto, sugerencia);
        setOcupado(false);
        if (e) { setError(mensajeAmigable(e, 'No se pudo rechazar.')); return; }
        // La bitácora la anota `rechazarTraslado` (capa de datos).
        onHecho('REJECTED');
    };

    // Sin motivo no hay rechazo, y «Otro» sin texto no explica nada: es el
    // motivo vacío con otro nombre. Las dos cosas las rechaza la base igual —se
    // avisan acá para no gastar el viaje— y las dos son la misma regla: quien
    // rechaza tiene que decir por qué.
    const faltaParaRechazar = !motivo ? { texto: 'Elige el motivo.', campo: 'motivoRechazo' }
        : motivo === 'Otro' && !texto.trim() ? { texto: 'Escribe el motivo.', campo: 'textoRechazo' }
        : null;
    const puedeRechazar = faltaParaRechazar === null;

    // Y la misma regla del otro lado: mandar de menos también hay que explicarlo.
    // El servidor lo exige igual; acá se avisa para no gastar el viaje.
    //
    // Lo que falta, UNO y en orden, con el campo donde se arregla (2026-11-14):
    // el botón se enciende exactamente cuando esto da null. Es la misma cuenta
    // que antes era un `&&` de cinco condiciones —`lotesCompletos` son las tres
    // primeras—, partida para poder decir cuál.
    const faltaParaConfirmar = (() => {
        for (const x of pidenLote) {
            if (!variosLotes[x.posicion]) continue;
            const falta = faltaEnVariosLotes(variosLotes[x.posicion], x.unidades);
            if (falta) return { texto: `${x.producto}: ${falta}`, campo: `loteCaja-${x.posicion}` };
        }
        const sinCaja = pidenLote.find(x => !variosLotes[x.posicion] && !loteCaja[x.posicion]?.envio);
        if (sinCaja) return { texto: `Copia el lote y el vencimiento de la caja de ${sinCaja.producto}.`, campo: `loteCaja-${sinCaja.posicion}` };
        const sinElegir = lineasLote.find(x => x.abierto && !x.valor);
        if (sinElegir) return { texto: `Elige el lote que sale de ${sinElegir.producto}.`, campo: `loteSale-${sinElegir.pos}` };
        const sinCajaOtro = lineasLote.find(x => x.abierto && x.valor && !x.valor.sinAsignar && cajaOtro[x.pos] && !cajaOtro[x.pos].envio);
        if (sinCajaOtro) return { texto: `Copia el lote y el vencimiento de la caja de ${sinCajaOtro.producto}.`, campo: `loteSale-${sinCajaOtro.pos}` };
        const sinVence = pidenVence.find(x => !venceCaja[x.posicion]?.envio);
        if (sinVence) return { texto: `Copia el vencimiento de la caja de ${sinVence.producto}.`, campo: `venceCaja-${sinVence.posicion}` };
        if (esperandoRespuesta) return { texto: `Espera la respuesta de ${salaQuePide} o cambia el lote.`, campo: null };
        const sinAceptar = cajaEnUnidades.find(c => !aceptaUnidades.has(c.posicion));
        if (sinAceptar) return { texto: `Decide si ${sinAceptar.producto ?? 'el producto'} sale en unidades.`, campo: `cajaUnidades-${sinAceptar.posicion}` };
        if (!sinDatos) {
            if (!hayQueMandar) return { texto: 'Pon cuántos envías de al menos un producto.', campo: nadaEnFisico ? null : 'cuantosEnvias' };
            if (recortado && !porQue.trim()) return { texto: 'Escribe por qué no sale todo.', campo: 'porQueNoSaleTodo' };
        }
        return null;
    })();
    const puedeConfirmar = faltaParaConfirmar === null;

    /* La tarjeta se repite en una lista (Solicitudes, la campana): el campo se
     * busca dentro de ESTA, no en todo el documento. */
    const raizRef = useRef(null);
    const irA = (campo) => (campo ? () => irAlCampo(campo, raizRef.current ?? undefined) : null);

    return (
        <div ref={raizRef} className="flex flex-col gap-2">
            {/* Por qué te aparece un traslado de una sucursal que no es la tuya.
                Sin esta línea, quien lo ve tiene que adivinar si es un error.

                Lo dice el SERVIDOR —`respaldo` sale de la misma función que
                autoriza el despacho—, no una cuenta del navegador: así el
                aviso no puede prometer algo que después el despacho rebote. Y
                sólo viene cuando de verdad estás cubriendo a esa sala en este
                momento; en el caso normal la clave no existe y acá no se pinta
                nada. */}
            {disp?.respaldo && (
                <p className="text-micro font-semibold text-brand-text leading-snug">
                    {disp.respaldo.sala} está cerrada: lo despachas tú por ellos, y mañana
                    les llega el aviso de lo que salió.
                </p>
            )}

            {/* Lo que la sala tiene AHORA, no cuando se lo pidieron — y ya con
                lo que salió y todavía no aparece en el conteo descontado. */}
            {nadaEnFisico && (
                <p className="text-micro font-semibold text-danger-text leading-snug">
                    Ya no puedes enviarlo: quedan {lineas[0]?.unidades ?? 0}
                    {(lineas[0]?.en_vuelo ?? 0) > 0
                        && ` (${lineas[0].en_vuelo} ya salieron y todavía no se descuentan)`}.
                    {sugerencia && ` ${sugerencia}.`}
                </p>
            )}

            {/* ── Cuánto sale de cada renglón ─────────────────────────────────
                Reportado así: «me solicitan 3 pero solo puedo mandar 2 porque ya
                vendí 1 ahorita, ¿puedo modificar la cantidad a enviar?».

                La casilla viene puesta en lo máximo que se puede mandar, así que
                el caso normal —sale todo— se sigue despachando de un botón sin
                tocar nada. Bajarla es la excepción, y entonces pide el motivo.

                No aparece cuando ya no queda nada en físico: ahí no hay ninguna
                cantidad que elegir y la única salida es rechazar. */}
            {!nadaEnFisico && !sinDatos && (
                <ul className="flex flex-col gap-1.5">
                    {lineas.map(l => {
                        const pedido = pedidoDe(l.idx);
                        const max    = maxDe(l);
                        const sale   = Math.min(saleDe(l.idx), pedido);
                        const factor = Number(items[l.idx]?.factor) || 1;
                        const queda  = (l.unidades ?? 0) - sale * factor;
                        return (
                            <li key={l.idx} className="flex items-center gap-2"
                                data-campo={l.idx === lineas[0]?.idx ? 'cuantosEnvias' : undefined}>
                                {/* La casilla va PRIMERO para que el renglón se
                                    lea como una frase: «[2] de 3 UNIDAD ·
                                    alcanza para 2». Con el número a la derecha
                                    hay que leerlo al revés. */}
                                <div className="w-16 shrink-0">
                                    <PortalInput
                                        type="number"
                                        min="0"
                                        max={String(pedido)}
                                        value={cuantos[l.idx] ?? ''}
                                        onChange={e => setCuantos(c => ({ ...c, [l.idx]: e.target.value }))}
                                        aria-label={`Cuántos envías de ${nombreDe(l, items)}`}
                                    />
                                </div>
                                <div className="flex-1 min-w-0">
                                    {/* El nombre sólo cuando hay más de uno: con
                                        un renglón la tarjeta ya lo dice arriba, y
                                        repetirlo es ruido en el caso normal. */}
                                    {lineas.length > 1 && (
                                        <p className="text-micro font-semibold text-content leading-snug truncate">
                                            {nombreDe(l, items)}
                                        </p>
                                    )}
                                    <p className="text-micro text-content-3 leading-snug">
                                        de {pedido} {items[l.idx]?.presentacion_tipo ?? ''}
                                        {max < pedido && ` · alcanza para ${max}`}
                                    </p>
                                    {/* El mínimo INFORMA, no impide: que la sala
                                        quede en cero es decisión de quien
                                        despacha. Decisión del usuario,
                                        2026-08-06. */}
                                    {sale > 0 && (l.minimo ?? 0) > 0 && queda < l.minimo && (
                                        <p className="text-micro font-semibold text-warning-text leading-snug">
                                            Te quedas en {queda} y tu mínimo es {l.minimo}.
                                        </p>
                                    )}
                                    {/* A mano: el sistema dice que el lote está y
                                        en el estante no. Abre la misma elección. */}
                                    {modo !== 'rechazo' && lineasLote.some(x => x.pos === l.idx && !x.abierto) && (
                                        <Button size="sm" variant="ghost"
                                            onClick={() => setCambiando(c => new Set(c).add(l.idx))}>
                                            Cambiar lote
                                        </Button>
                                    )}
                                </div>
                            </li>
                        );
                    })}
                </ul>
            )}

            {/* ── La propuesta a la sucursal que pidió ──────────────────────────── */}
            {modo !== 'rechazo' && propuesta?.estado === 'pendiente' && (
                <Notice variant="warning">
                    Le preguntamos a {salaQuePide} si acepta el lote que vence antes.
                    {horaSola && ` Si nadie contesta, se acepta solo a las ${horaSola}.`}
                    {' '}Si cambias el lote, se le vuelve a preguntar.
                </Notice>
            )}
            {modo !== 'rechazo' && propuesta?.estado === 'aceptada' && (
                <Notice variant="success">
                    {propuesta.auto
                        ? `${salaQuePide} no contestó en 3 horas, así que el lote se aceptó solo. Ya puedes enviarlo.`
                        : `${salaQuePide} aceptó el lote. Ya puedes enviarlo.`}
                </Notice>
            )}
            {modo !== 'rechazo' && propuesta?.estado === 'rechazada' && (
                <Notice variant="danger">
                    {salaQuePide} no aceptó el lote que vence antes. Elige otro o rechaza la solicitud.
                </Notice>
            )}
            {modo !== 'rechazo' && cortosAhora.length > 0 && propuesta?.estado !== 'aceptada' && (
                <p className="text-micro font-semibold text-warning-text leading-snug">
                    {cortosAhora.length === 1 ? 'El lote elegido vence' : 'Los lotes elegidos vencen'} antes que
                    lo pedido y dentro de 6 meses: al confirmar se le pregunta a {salaQuePide} antes de enviarlo.
                </p>
            )}

            {/* ── La caja que sale en unidades ─────────────────────────────── */}
            {modo !== 'rechazo' && cajaEnUnidades.map(c => (
                <div key={c.posicion} data-campo={`cajaUnidades-${c.posicion}`}>
                    <CajaEnUnidades linea={c} aceptada={aceptaUnidades.has(c.posicion)}
                        onAceptar={(si) => setAceptaUnidades(prev => {
                            const n = new Set(prev);
                            if (si) n.add(c.posicion); else n.delete(c.posicion);
                            return n;
                        })} />
                </div>
            ))}

            {/* ── El lote que sale, cuando el pedido no está o se cambia ──── */}
            {modo !== 'rechazo' && lineasLote.filter(x => x.abierto).map(x => (
                <div key={x.pos} data-campo={`loteSale-${x.pos}`}>
                    <ElegirLoteDeEnvio
                        producto={lineasLote.length > 1 || items.length > 1 ? x.producto : null}
                        pedidos={x.pedidosNo} opciones={x.opciones} valor={x.valor}
                        onElegir={v => setEleccion(e => ({ ...e, [x.pos]: v }))}
                        erpProductId={x.erp} nombreProducto={x.producto} unidades={x.paquetes * x.factor}
                        caja={cajaOtro[x.pos] ?? null} corregido={corregidos[x.pos] ?? null}
                        onCaja={origenErp ? v => setCajaOtro(m => {
                            const n = { ...m };
                            if (v) n[x.pos] = v; else delete n[x.pos];
                            return n;
                        }) : null}
                        onCerrar={x.pedidosNo.length || corregidos[x.pos] ? null : () => {
                            setCambiando(c => { const n = new Set(c); n.delete(x.pos); return n; });
                            setEleccion(e => { const n = { ...e }; delete n[x.pos]; return n; });
                            setCajaOtro(m => { const n = { ...m }; delete n[x.pos]; return n; });
                        }}
                    />
                </div>
            ))}

            {/* ── Sin lote asignado: el lote lo dice la caja ──────────────────
                Ámbar y con borde: es lo único de la tarjeta que hay que leer EN
                la caja y no en la pantalla. */}
            {modo !== 'rechazo' && pidenLote.length > 0 && (
                <div className="flex flex-col gap-2 rounded-lg border border-warning/30 bg-warning/10 px-2.5 py-2">
                    <p className="text-micro font-bold text-warning-text leading-snug">
                        {pidenLote.length === 1
                            ? 'Esto no tiene lote asignado. Copia el lote y el vencimiento que trae la caja:'
                            : 'Estos productos no tienen lote asignado. Copia el lote y el vencimiento de cada caja:'}
                    </p>
                    {pidenLote.map(x => (
                        <div key={x.posicion} className="flex flex-col gap-1" data-campo={`loteCaja-${x.posicion}`}>
                            <p className="text-micro font-semibold text-content leading-snug">
                                {x.producto}
                                <span className="text-content-3"> · {x.unidades} {x.unidades === 1 ? 'unidad' : 'unidades'}</span>
                            </p>
                            {variosLotes[x.posicion] ? (
                                <VariosLotesDeLaCaja
                                    erpProductId={x.erp} producto={x.producto} total={x.unidades}
                                    filas={variosLotes[x.posicion]}
                                    onChange={filas => setVariosLotes(c => ({ ...c, [x.posicion]: filas }))}
                                    onUnSoloLote={() => setVariosLotes(c => { const resto = { ...c }; delete resto[x.posicion]; return resto; })}
                                />
                            ) : (
                                <>
                                    <LoteDeLaCaja
                                        erpProductId={x.erp} producto={x.producto}
                                        valor={loteCaja[x.posicion]
                                            ?? (dePropuesta(x.posicion)?.sin_asignar
                                                ? { lote: dePropuesta(x.posicion).lote, vence: String(dePropuesta(x.posicion).vence).slice(0, 7) }
                                                : LOTE_DE_CAJA_VACIO)}
                                        onChange={v => setLoteCaja(c => ({ ...c, [x.posicion]: v }))}
                                    />
                                    {/* Una caja que no es de un solo lote: se escribe cada uno con sus unidades
                                        y sale en unidades, un renglón por lote. */}
                                    {x.unidades > 1 && (
                                        <button type="button"
                                            onClick={() => setVariosLotes(c => ({ ...c, [x.posicion]: [FILA_DE_VARIOS_LOTES(), FILA_DE_VARIOS_LOTES()] }))}
                                            className="self-start min-h-[var(--tap-min)] text-micro font-bold text-brand-text underline underline-offset-2 active:scale-[0.97]">
                                            La caja trae más de un lote
                                        </button>
                                    )}
                                </>
                            )}
                        </div>
                    ))}
                </div>
            )}

            {/* ── Sin vencimiento: lo dice la caja (2026-11-13) ── */}
            {modo !== 'rechazo' && pidenVence.length > 0 && (
                <div className="flex flex-col gap-2 rounded-lg border border-warning/30 bg-warning/10 px-2.5 py-2">
                    <p className="text-micro font-bold text-warning-text leading-snug">
                        {pidenVence.length === 1
                            ? 'Esto no tiene vencimiento registrado. Copia el que trae la caja:'
                            : 'Estos productos no tienen vencimiento registrado. Copia el de cada caja:'}
                    </p>
                    {pidenVence.map(x => (
                        <div key={x.posicion} className="flex flex-col gap-1" data-campo={`venceCaja-${x.posicion}`}>
                            <p className="text-micro font-semibold text-content leading-snug">
                                {x.producto}
                                <span className="text-content-3"> · {x.unidades} {x.unidades === 1 ? 'unidad' : 'unidades'}</span>
                            </p>
                            <LoteDeLaCaja
                                soloVence erpProductId={x.erp} producto={x.producto}
                                valor={venceCaja[x.posicion] ?? LOTE_DE_CAJA_VACIO}
                                onChange={v => setVenceCaja(c => ({ ...c, [x.posicion]: v }))}
                            />
                        </div>
                    ))}
                </div>
            )}

            {/* Mandar de menos hay que explicarlo: es lo único que va a llegarle
                a quien pidió junto con la caja incompleta. */}
            {recortado && (
                <PortalTextarea
                    name="porQueNoSaleTodo"
                    value={porQue}
                    onChange={e => setPorQue(e.target.value)}
                    rows={2}
                    placeholder="¿Por qué no sale todo?"
                />
            )}

            {error && <Notice variant="danger">{error}</Notice>}

            {modo !== 'rechazo' ? (
                <div className="flex flex-col gap-1">
                    <div className="flex gap-2">
                        <Button size="sm" loading={ocupado} disabled={!puedeConfirmar} onClick={confirmar}>
                            {ocupado ? 'Enviando...' : recortado ? 'Enviar lo que hay' : 'Confirmar y enviar'}
                        </Button>
                        <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => setModo('rechazo')}>
                            No puedo
                        </Button>
                    </div>
                    {/* Por qué «Confirmar» está apagado, y un toque lleva al campo. */}
                    {!ocupado && faltaParaConfirmar && (
                        <AvisoDeFalta motivo={faltaParaConfirmar.texto} onIr={irA(faltaParaConfirmar.campo)} />
                    )}
                </div>
            ) : (
                <div className="flex flex-col gap-2">
                    <div data-campo="motivoRechazo">
                    <LiquidSelect
                        value={motivo}
                        onChange={v => setMotivo(v ?? null)}
                        options={MOTIVOS_RECHAZO.map(m => ({ value: m, label: m }))}
                        placeholder="Motivo..."
                        clearable={false}
                    />
                    </div>
                    {/* La sugerencia se muestra acá y además viaja en el aviso:
                        quien pidió no tiene por qué volver a buscar dónde hay. */}
                    {sugerencia && (
                        <p className="text-micro text-content-3 leading-snug px-1">
                            Se le va a sugerir: {sugerencia}
                        </p>
                    )}
                    <PortalTextarea
                        name="textoRechazo"
                        value={texto}
                        onChange={e => setTexto(e.target.value)}
                        rows={2}
                        placeholder={motivo === 'Otro' ? 'Escribe el motivo' : 'Algo más que agregar (opcional)'}
                    />
                    <div className="flex gap-2">
                        <Button size="sm" variant="destructive" loading={ocupado} disabled={!puedeRechazar} onClick={rechazar}>
                            Rechazar
                        </Button>
                        {/* Sin «Volver» cuando ya no queda nada: no hay a dónde
                            volver — confirmar sería prometer lo que no está. */}
                        {!nadaEnFisico && (
                            <Button size="sm" variant="ghost" disabled={ocupado} onClick={() => setModo(null)}>
                                Volver
                            </Button>
                        )}
                    </div>
                    {!ocupado && faltaParaRechazar && (
                        <AvisoDeFalta motivo={faltaParaRechazar.texto} onIr={irA(faltaParaRechazar.campo)} />
                    )}
                </div>
            )}
        </div>
    );
}

/* ─── Una solicitud, con sus dos respuestas ───────────────────────────────────
 *
 * La tarjeta del widget del tablero: qué se pide, quién lo pide, y debajo la
 * decisión. En Solicitudes esos tres primeros datos ya los pinta el detalle, así
 * que allá se usa `DecisionTraslado` a secas.
 *
 * @param miBranch La sala de quien mira. Sirve para UNA cosa: saber si el
 *                 producto sale de acá o de otra sala. Desde v2.657.0 esta
 *                 lista puede traer las dos —una sala cubre a otra mientras
 *                 está cerrada— y hasta entonces el origen no hacía falta
 *                 decirlo porque siempre era el mismo. Opcional: sin él la
 *                 tarjeta se ve como antes en vez de afirmar lo que no sabe.
 */
export function FilaPorConfirmar({ fila, nombrePor, onHecho, miBranch = null }) {
    const meta = fila.metadata ?? {};

    /* De dónde sale el producto, cuando NO es de esta sala.
     *
     * Sale del metadata de la solicitud, que es un hecho —quién despacha lo
     * decide el servidor, y eso ya se dice adentro de la decisión—. Acá sólo se
     * nombra la sala de la que va a salir el producto, que es lo que cambia lo
     * que hay que ir a buscar y de qué estante.
     *
     * Píldora y no color de tarjeta: en esta familia **el color está reservado
     * al estado** —pendiente, aprobada, rechazada— y el tipo se dice por ícono
     * y por nombre. Es la decisión de la auditoría de tema, escrita en
     * `TarjetaSolicitud`: nueve tintes compitiendo ya la habían roto una vez. */
    const origenId = Number(meta.origen_branch_id ?? 0);
    const deOtraSala = Boolean(miBranch) && origenId > 0 && origenId !== Number(miBranch);
    const renglones = renglonesDe(meta);

    return (
        <div data-surface="card" className="px-3 py-2.5 flex flex-col gap-2">
            <div className="flex items-start gap-2">
                <ArrowLeftRight size={13} className="text-brand-text shrink-0 mt-0.5" strokeWidth={2.5} />
                <div className="flex-1 min-w-0">
                    <p className="text-label font-black text-content leading-tight">
                        {resumenItems(meta)}
                    </p>
                    {deOtraSala && (
                        <div className="mt-1">
                            <Badge variant="warning" size="sm">
                                Sale de {meta.origen_branch_name ?? 'otra sucursal'}
                            </Badge>
                        </div>
                    )}
                    {/* Lo que pidieron, con sus lotes. Va ACÁ —bajo lo que se
                        pide y antes de quién lo pide— porque es parte de qué se
                        pide, no del contexto.

                        Con VARIOS productos, por producto: el renglón de arriba
                        dice «3 productos · 3 unidades», y tres lotes sueltos
                        debajo no dicen de cuál es cada uno — que es justo lo que
                        el despachador tiene que ir a buscar al estante. Las
                        casillas de la decisión traen el nombre para decidir
                        cuánto sale; el lote a buscar está acá, junto al suyo. */}
                    {renglones.length > 1 ? (
                        <div className="mt-1">
                            <ListaRenglones renglones={renglones} />
                        </div>
                    ) : lotesPedidos(meta).length > 0 && (
                        <div className="mt-1 flex flex-col gap-0.5">
                            {lotesPedidos(meta).map((l, i) => (
                                <p key={i} className="flex items-baseline justify-between gap-2 text-micro text-content-2 font-semibold">
                                    <LoteEnLinea lote={l.lote} vence={l.vence} />
                                    <span className="shrink-0 tabular-nums">
                                        {cuentaDeLote(l.unidades, l)}
                                    </span>
                                </p>
                            ))}
                        </div>
                    )}
                    <p className="text-micro text-content-3 mt-0.5 truncate">
                        {nombrePor(fila.employee_id)} · {meta.branch_name ?? 'otra sucursal'} · {fmtCuando(fila.created_at)}
                    </p>
                    {fila.note && (
                        <p className="text-micro text-content-2 mt-1 leading-snug">{fila.note}</p>
                    )}
                </div>
            </div>
            <DecisionTraslado fila={fila} onHecho={onHecho} />
        </div>
    );
}

/* ─── Lo que pedí y ya salió ──────────────────────────────────────────────────
 *
 * Rehecha el 2026-08-17 sobre la geometría de `RequestCard` —`px-4 py-3.5`,
 * `gap-2.5`, y el pie separado por su propia línea—, que es la tarjeta canónica
 * del portal para «un asunto y qué hacer con él». Antes era una versión más
 * chica y escrita aparte, y se notaba: la misma cosa contada con otro ritmo.
 *
 * Cuatro cosas que estaban mal y por qué importan:
 *
 *  1. **El botón ocupaba el ancho entero.** No estaba pedido: el contenedor es
 *     `flex-col`, que estira a sus hijos, así que en un monitor el botón medía
 *     1.700 px para una acción de una sala. Hoy va en el pie y sólo se estira en
 *     el teléfono, donde eso SÍ es el canon (§32).
 *  2. **El nombre del producto iba detrás de la cuenta.** «6 UNIDAD · CREMA…»
 *     empieza por el dato que se repite en todas las filas; lo que distingue una
 *     de otra es el nombre, y quedaba desplazado. Se invirtió: el nombre es el
 *     ancla y la cuenta es una insignia.
 *  3. **El recorrido estaba en tinta terciaria, del tamaño más chico y pegado a
 *     la hora.** Es el dato que dice si el traslado es tuyo — con alcance de
 *     todas las salas la lista mezcla siete.
 *  4. **No se veía cuánto llevaba en camino**, sólo la hora de salida. Un
 *     traslado parado tres días se leía igual que uno de hace diez minutos, y
 *     esta lista existe justamente porque había 20 parados, el más viejo de más
 *     de una semana.
 *
 * Y muestra los lotes, que sólo salían del lado de quien despacha. Quien recibe
 * es quien tiene la caja en la mano: es el único que puede comprobar que el lote
 * que llegó es el que se pidió.
 *
 * @param ahora      El reloj de `useNowTick`, para «hace 20 min». Opcional: sin
 *                   él la tarjeta muestra la hora de salida y nada más, en vez
 *                   de un número congelado en el último render.
 * @param personaPor Resuelve un id de empleado a su FILA —con foto y cargo—,
 *                   cayendo al mapa de personas escondidas. Opcional: sin él la
 *                   tarjeta no inventa el circuito, simplemente no lo dibuja.
 */
export function FilaPorRecibir({ fila, onHecho, ahora = null, personaPor = null }) {
    const [ocupado, setOcupado] = useState(false);
    const [error,   setError]   = useState('');
    const [abierto, setAbierto] = useState(false);
    /* Lo que la sala dice que NO venía en la bolsa. Vive acá y no en el modal
     * porque quien lo manda es `recibir`, que también vive acá: con el estado
     * adentro del modal, cerrarlo perdería lo escrito sin decir nada. */
    const [faltaron, setFaltaron] = useState([]);
    // Y lo que vino DE MÁS (2026-11-12): mismo lugar, mismo motivo.
    const [sobraron, setSobraron] = useState([]);
    const meta   = fila.metadata ?? {};
    // La bolsa ya salió: lo que se coteja es lo que VIAJA, no lo que se pidió
    // (ver `metaDelEnvio` — un despacho incompleto pintaba los cinco productos).
    const envio  = metaDelEnvio(meta);
    const piezas = piezasDe(envio);
    const lotes  = lotesPedidos(envio);
    const renglones = renglonesDe(envio);
    const noSalio = loQueNoSalio(meta);
    const lotesDeMas = Math.max(0, lotes.length - LOTES_EN_TARJETA);

    // Salió cuando se despachó, que es lo que `updated_at` guarda en esta etapa.
    const salio  = fila.updated_at ?? fila.created_at;
    const espera = desdeHace(salio, ahora);
    // Más de un día en camino ya no es «en camino»: es un traslado trabado. Se
    // tiñe solo para que la cola se lea sin contar horas — mismo recurso que la
    // espera larga de `RequestCard`.
    const trabado = Boolean(ahora) && (ahora - new Date(salio).getTime()) > 86400000;

    /* Las PERSONAS, no sus nombres: `ChipPersona` necesita la fila entera para
     * poner la cara. El id se comprueba acá para que una fila vieja sin
     * despachante no dibuje el rótulo «Envió» sobre un vacío. */
    const quienPidio = personaPor ? personaPor(fila.employee_id) : null;
    const quienEnvio = personaPor ? personaPor(fila.approver_id) : null;

    const recibir = async () => {
        setError(''); setOcupado(true);
        const r = await recibirTraslado(fila.id, faltaron, sobraron);
        setOcupado(false);
        if (!r?.ok) { setError(r?.error ?? 'No se pudo recibir.'); return; }
        /* El faltante NO puede tumbar la recepción: el producto ya entró al
         * inventario. Que no se haya podido anotar se dice, y no se calla — es
         * lo único que manda a alguien a buscar la caja hoy. Lo mismo con lo
         * que vino de más: entró la bolsa, y lo de más se dice aparte. */
        const aparte = [r?.faltante_error, r?.sobrante_error, r?.sobrante?.ok === false ? r.sobrante.error : null]
            .filter(Boolean);
        if (aparte.length) { setFaltaron([]); setSobraron([]); setError(aparte.join(' · ')); return; }
        setFaltaron([]);
        setSobraron([]);
        onHecho();
    };

    /* `h-full` + el `mt-auto` del pie: en la rejilla de la vista las tarjetas
     * miden lo mismo de alto aunque una traiga lotes y la otra no, y el botón de
     * todas queda a la misma altura. Sin esto cada una se encoge a su contenido
     * y la fila se ve rota — reportado: «las cards deben medir lo mismo de
     * alto». Suelta (en el widget del tablero) `h-full` no hace nada. */
    return (
      <>
        <div data-surface="card" className="group px-4 py-3.5 flex flex-col gap-2.5 h-full">
            {/* La cara de la tarjeta ABRE el detalle, y la acción se queda
                afuera. `data-filo="ceder"` es lo que hace que el destello del
                canto corra el rectángulo de la TARJETA y no el del botón: sin
                él, el filo cortaba la tarjeta justo encima del pie (§5.bis). */}
            {/* `min-h-[var(--tap-min)]`: la cara de la tarjeta medía **308×40**
                con un solo renglón de contenido —el ancho sobra, el alto queda
                4px por debajo de los 44 del blanco de dedo (§32)—, y es lo que
                abre el detalle del traslado. Lo encontró el barrido móvil al
                cubrir esta ruta por primera vez. En escritorio `--tap-min` vale
                0 y no cambia nada.

                `active:scale-[0.99]`: y no acusaba el toque. En el teléfono no
                hay cursor ni realce de hover, así que el acuse ES la única señal
                de que el toque entró — y son **23 tarjetas** en esta lista, o
                sea la lista entera. Lo levantó la corrida ACOSTADO. */}
            <button type="button" data-filo="ceder" onClick={() => setAbierto(true)}
                className="text-left flex items-start gap-3.5 w-full min-h-[var(--tap-min)] active:scale-[0.99]"
                aria-label={`Ver el detalle de ${piezas?.nombre ?? 'este traslado'}`}>
                {/* ── El ANCLA: cuánto viene ────────────────────────────────
                    Acá había un camión de 16px en un disco. Decía «esto es un
                    traslado» —que ya lo dice el encabezado de la sección— y no
                    decía nada más; mientras tanto la cantidad viajaba como una
                    píldora gris del mismo peso que el resto, o sea que la
                    tarjeta no tenía un solo punto de entrada para la mirada.
                    Reportado así: «no se le ve peso a nada».

                    El número manda porque es lo que hay que cotejar contra la
                    caja que uno tiene enfrente, y de paso hace de estado: se
                    tiñe cuando el traslado lleva más de un día parado. */}
                <span className={`shrink-0 w-[3.25rem] rounded-xl px-1 py-1.5 flex flex-col items-center justify-center
                                  ring-1 ring-inset ${trabado ? 'bg-danger/10 ring-danger/25' : 'bg-warning/10 ring-warning/20'}`}>
                    <span className={`text-title-sm font-black leading-none tabular-nums ${trabado ? 'text-danger-text' : 'text-warning-text'}`}>
                        {piezas?.numero ?? '—'}
                    </span>
                    <span className={`mt-1 text-micro font-black uppercase tracking-wider leading-none text-center
                                      ${trabado ? 'text-danger-text/80' : 'text-warning-text/80'}`}>
                        {piezas?.unidad ?? ''}
                    </span>
                </span>

                <div className="flex-1 min-w-0">
                    {/* El ancla: qué es. `line-clamp-2` y no `truncate` porque
                        los nombres de producto se distinguen por el final
                        —presentación y laboratorio— y cortarlos en una línea
                        deja dos filas idénticas.

                        `min-h` de dos renglones: la rejilla iguala alturas, así
                        que un nombre de dos líneas al lado de uno de una dejaba
                        a la corta con un hueco. Reservar el alto acá lo reparte
                        parejo en vez de acumularlo abajo. */}
                    {/* Sin `min-h` de dos renglones: reservaba el alto de un
                        nombre largo en TODAS, y en las de un renglón dejaba un
                        hueco entre el nombre y la ruta. La rejilla ya iguala las
                        tarjetas de una fila y el `mt-auto` del pie alinea los
                        botones, así que la reserva no compraba nada. */}
                    <p className="text-body font-black text-content leading-snug line-clamp-2"
                        title={piezas?.nombre ?? resumenItems(meta)}>
                        {piezas?.nombre ?? resumenItems(meta)}
                    </p>

                    {/* De dónde a dónde. Las salas en tinta plena y la flecha
                        apagada: el recorrido son dos NOMBRES, y pintarlo todo
                        del mismo gris lo convertía en una cadena de texto que
                        había que leer entera para saber si el traslado era
                        tuyo. Va SIEMPRE: con alcance de todas las sucursales
                        esta lista mezcla las siete. */}
                    <Trayecto desde={meta?.origen_branch_name} hasta={meta?.branch_name} className="mt-2" />

                    {/* Qué trae la caja. Quien recibe es el único que puede
                        comprobarlo — pero en la tarjeta va TOPADO: un traslado
                        de doce renglones empujaba el botón fuera de la pantalla
                        y estiraba a todas las demás, porque la rejilla iguala
                        alturas. El resto se lee entero en el detalle.

                        Con VARIOS productos, el ancla es el producto y los
                        lotes cuelgan de él: arriba la tarjeta dice «5
                        productos», y cinco lotes sueltos debajo no dicen cuál
                        es de cuál. Con uno solo el nombre ya está arriba y van
                        los lotes a secas, como siempre. */}
                    {noSalio.length > 0 && (
                        <p className="mt-1.5 text-micro font-bold text-warning-text">
                            Salió incompleto · {noSalio.length} {noSalio.length === 1 ? 'producto no viene' : 'productos no vienen'} como se pidió
                        </p>
                    )}
                    {renglones.length > 1 ? (
                        <div className="mt-1.5">
                            <ListaRenglones renglones={renglones} tope={LOTES_EN_TARJETA} />
                        </div>
                    ) : lotes.length > 0 && (
                        <div className="mt-2 flex flex-col gap-1">
                            {lotes.slice(0, LOTES_EN_TARJETA).map((l, i) => (
                                <ChipsDeLote key={i} lote={l} />
                            ))}
                            {lotesDeMas > 0 && (
                                <p className="text-micro font-bold text-brand-text">
                                    +{lotesDeMas} {lotesDeMas === 1 ? 'lote más' : 'lotes más'}
                                </p>
                            )}
                        </div>
                    )}
                </div>

                <OjoDeTarjeta className="self-start mt-1" />
            </button>

            {error && <Notice variant="danger">{error}</Notice>}

            {/* El pie, como en `RequestCard`: a la izquierda cuándo salió y
                cuánto lleva, a la derecha qué se hace con eso. El botón sólo se
                estira en el teléfono. */}
            {/* ── El pie: desde cuándo, entre quiénes, y qué se hace ──────
                Antes eran dos renglones apilados a la izquierda con el botón al
                costado, y los rótulos «PIDIÓ» y «ENVIÓ» en versalitas negras
                competían con el nombre del producto. Son contexto, no titular.

                Lo que SÍ sube de peso es la espera: en una cola cuyo motivo de
                existir es que hay traslados parados —veinte, el más viejo de más
                de una semana— «hace 4 días» es lo que decide si hay que ir a
                buscar la caja hoy. */}
            {/* ── El pie, en UNA línea: espera, caras y la acción ─────────
                El botón era una barra sólida de ancho completo en cada
                tarjeta: con cuatro en pantalla eran cuatro franjas azules que
                pesaban más que el producto, y el canon lo dice (§Button ·
                `soft`): un sólido grita, y varios juntos compiten. Ahora es
                `soft` y `sm`, a la derecha, como las acciones de las demás
                tarjetas del portal. En el teléfono baja a su renglón y ocupa
                el ancho — ahí sí es el blanco de dedo (§32). */}
            <div className="mt-auto pt-2.5 border-t border-divider flex flex-wrap items-center gap-x-3 gap-y-2.5">
                    <PildoraEspera trabado={trabado}
                        texto={espera ? `${espera} en camino` : `Salió ${fmtCuando(salio)}`} />

                    {/* Las caras, sin rótulo: la flecha entre las dos ya dice
                        quién pidió y quién despachó, en el mismo sentido en que
                        se lee el recorrido de arriba. El nombre entero vive en
                        el detalle. */}
                    {/* `role="img"` + `aria-label` y no `title`: las dos caras
                        con la flecha son un DIBUJO del circuito, no prosa con
                        ayuda al pasar el ratón — y un `title` en un span no
                        interactivo no llega al lector de pantalla ni al
                        teléfono, que es donde más se usa esta lista (§15.10). */}
                    {(quienPidio || quienEnvio) && (
                        <span className="flex items-center gap-1.5 min-w-0 justify-end ml-auto sm:ml-0" role="img"
                            aria-label={[quienEnvio && `Envió ${quienEnvio.name}`,
                                         quienPidio && `pidió ${quienPidio.name}`].filter(Boolean).join(', ')}>
                            {quienEnvio && <ChipPersona persona={quienEnvio} soloFoto />}
                            {quienPidio && quienEnvio && (
                                <span className="text-content-3 text-micro shrink-0">→</span>
                            )}
                            {quienPidio && <ChipPersona persona={quienPidio} soloFoto />}
                        </span>
                    )}

                <Button size="sm" tone="success" soft icon={PackageCheck} loading={ocupado} disabled={ocupado}
                    onClick={recibir} className="w-full sm:w-auto sm:ml-auto">
                    {ocupado ? 'Recibiendo…'
                        : (faltaron.length ? 'Recibir y anotar faltante'
                            : sobraron.length ? 'Recibir y avisar lo de más' : 'Recibir')}
                </Button>
            </div>
        </div>

        {abierto && (
            <ModalTraslado fila={fila} piezas={piezas} lotes={lotes} salio={salio}
                quienPidio={quienPidio} quienEnvio={quienEnvio} ahora={ahora}
                faltaron={faltaron} onFaltaron={setFaltaron}
                sobraron={sobraron} onSobraron={setSobraron}
                ocupado={ocupado} error={error} onRecibir={recibir}
                onCerrar={() => setAbierto(false)} />
        )}
      </>
    );
}

/* ─── El detalle de un traslado en camino ─────────────────────────────────────
 *
 * Existe porque los lotes no caben. La tarjeta los topa en dos —un traslado de
 * doce empujaba el botón fuera de la pantalla, y como la rejilla iguala
 * alturas, estiraba también a todas las demás—; acá van todos, con su
 * vencimiento y sus unidades, que es lo que hay que cotejar contra la caja que
 * uno tiene en la mano.
 *
 * Y de paso contesta lo que la tarjeta sólo insinúa: las horas exactas de las
 * dos puntas del circuito, con `FichaPersona`, que es el mismo bloque con que
 * Solicitudes muestra quién pidió y quién resolvió.
 *
 * Recibir se puede desde acá también. No es una segunda forma de hacerlo: es el
 * MISMO `recibir` de la tarjeta, pasado por prop — copiarlo habría creado dos
 * caminos que se separan en cuanto alguien toque uno.
 */
function ModalTraslado({ fila, piezas, lotes, salio, quienPidio, quienEnvio, ahora,
                         faltaron = [], onFaltaron = null,
                         sobraron = [], onSobraron = null,
                         ocupado, error, onRecibir, onCerrar }) {
    const meta = fila.metadata ?? {};
    const renglones = renglonesDe(metaDelEnvio(meta));
    const noSalio = loQueNoSalio(meta);
    const motivoParcial = meta?.erp_traslado?.parcial?.motivo || fila.approver_note || '';
    const { user } = useAuth();
    const [imprimiendo, setImprimiendo] = useState(false);
    const [avisoPapel, setAvisoPapel] = useState('');

    /* Volver a sacar el MISMO papel, y nada más (pedido del usuario: «solo debe
     * poder imprimir»). No anula el anterior ni deja marca: lo que se está
     * arreglando es una impresora, no un hecho del negocio — un ticket que no
     * salió legible no cambia nada de lo que pasó con el producto.
     *
     * La caja es la de QUIEN REIMPRIME, no la del despacho: el papel lo levanta
     * quien aprieta el botón. */
    const volverAImprimir = async () => {
        setImprimiendo(true); setAvisoPapel('');
        const r = await reimprimirTicketDeTraslado({
            metadata: meta,
            pide: quienPidio?.name ?? null,
            sala: user?.branchId ?? user?.branch_id ?? null,
        });
        setImprimiendo(false);
        setAvisoPapel(r?.ok
            // `ok` significa RECIBIDO por la caja, nunca «salió papel»: la
            // respuesta del programa de la caja es opaca y prometer en pantalla
            // lo que no se sabe es peor que no decir nada.
            ? 'El ticket se mandó a la impresora.'
            : `No se pudo imprimir: ${r?.detalle ?? 'sin detalle'}`);
    };

    return (
        <ModalShell open onClose={() => !ocupado && onCerrar()} maxWidthClass="max-w-lg"
            zClass="z-toast" closeOnEsc={!ocupado} surface={null}
            ariaLabel={`Traslado de ${piezas?.nombre ?? 'un producto'}`}>
            <CuerpoDialogo
                titulo={piezas?.nombre ?? resumenItems(meta)}
                subtitulo={[piezas?.cuenta, `Salió ${fmtCuando(salio)}`].filter(Boolean).join(' · ')}
                icono={Truck}
                tono="warning"
                anchoEscritorio="max-w-lg"
                pie={<>
                    {/* El rótulo cambia con lo que se declaró: apretar «Ya
                        llegó, recibir» habiendo escrito que faltaron dos es el
                        botón contradiciendo al formulario de arriba. */}
                    <Button icon={PackageCheck} loading={ocupado} disabled={ocupado} onClick={onRecibir}>
                        {ocupado ? 'Recibiendo…'
                            : (faltaron.length ? 'Recibir y anotar lo que faltó'
                                : sobraron.length ? 'Recibir y avisar lo de más' : 'Ya llegó, recibir')}
                    </Button>
                    {/* Sólo con número: sin él no hay código de barras, así que
                        el papel no sería el mismo — y ese traslado se confirma a
                        mano, que es lo que ya decía el ticket original. */}
                    {meta?.erp_traslado?.id_traslado && (
                        <Button variant="secondary" icon={Printer} loading={imprimiendo}
                            disabled={ocupado || imprimiendo} onClick={volverAImprimir}>
                            {imprimiendo ? 'Imprimiendo…' : 'Imprimir el ticket'}
                        </Button>
                    )}
                    <Button variant="secondary" disabled={ocupado} onClick={onCerrar}>Cerrar</Button>
                </>}>
                <div className="flex flex-col gap-3 text-left">
                    <div className="flex items-center justify-center gap-2 text-body-sm font-bold text-content-2">
                        <Recorrido meta={meta} />
                    </div>

                    {/* Lo que trae la caja, en su propia superficie: es la lista
                        que se coteja renglón por renglón contra lo que llegó.

                        Con VARIOS productos va por producto, con sus lotes
                        adentro — antes iban los lotes sueltos y no se sabía cuál
                        era de cuál (ver `ListaRenglones`). Con uno solo el
                        nombre ya está en el título del modal, así que repetirlo
                        sería decir dos veces lo mismo: ahí van los lotes a
                        secas, como siempre. */}
                    {renglones.length > 1 ? (
                        <div data-surface="card" className="px-3 py-2.5">
                            <p className="text-micro font-black uppercase tracking-widest text-content-3 mb-1.5">
                                {noSalio.length
                                    ? `Los ${renglones.length} productos que vienen`
                                    : `Los ${renglones.length} productos que se pidieron`}
                            </p>
                            <ListaRenglones renglones={renglones} />
                        </div>
                    ) : lotes.length > 0 && (
                        <div data-surface="card" className="px-3 py-2.5">
                            <p className="text-micro font-black uppercase tracking-widest text-content-3 mb-1.5">
                                {noSalio.length
                                    ? (lotes.length === 1 ? 'El lote que viene' : `Los ${lotes.length} lotes que vienen`)
                                    : (lotes.length === 1 ? 'El lote que se pidió' : `Los ${lotes.length} lotes que se pidieron`)}
                            </p>
                            <div className="flex flex-col gap-1">
                                {lotes.map((l, i) => (
                                    <p key={i} className="flex items-baseline justify-between gap-2 text-label text-content-2 font-semibold">
                                        <LoteEnLinea lote={l.lote} vence={l.vence} />
                                        <span className="shrink-0 tabular-nums">
                                            {cuentaDeLote(l.unidades, l)}
                                        </span>
                                    </p>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* ── Lo que se pidió y no viene ───────────────────────
                        Aparte y con su motivo: quien despachó ya dijo que no
                        sale, así que no es un faltante para declarar ni una
                        caja que salir a buscar. */}
                    {noSalio.length > 0 && (
                        <div data-surface="card" className="px-3 py-2.5">
                            <p className="text-micro font-black uppercase tracking-widest text-warning-text mb-1.5">
                                {noSalio.length === 1 ? 'Se pidió y no viene' : 'Se pidieron y no vienen'}
                            </p>
                            <div className="flex flex-col gap-1">
                                {noSalio.map(r => (
                                    <p key={r.idx} className="flex items-baseline justify-between gap-2 text-label font-semibold text-content-2">
                                        <span className="min-w-0 truncate" title={r.nombre}>{r.nombre}</span>
                                        <span className="shrink-0 tabular-nums text-content-3">
                                            {r.salio} de {r.pedida} {r.presentacion}
                                        </span>
                                    </p>
                                ))}
                            </div>
                            {motivoParcial && (
                                <p className="mt-2 text-label text-content-2 leading-snug">{motivoParcial}</p>
                            )}
                        </div>
                    )}

                    {/* ── Y si al abrir la caja falta algo ──────────────────
                        Va acá, junto a la lista contra la que se cotejó, y no
                        en la tarjeta: la tarjeta es el camino rápido —la bolsa
                        llegó completa, que es el caso normal— y un formulario
                        sobre el camino normal es un formulario que se aprende a
                        saltear. Se abre a propósito, que es exactamente lo que
                        quiere decir «vi de menos». */}
                    {onFaltaron && (
                        <DeclararFaltantes
                            items={loQueLlego(meta)}
                            valor={faltaron}
                            onCambio={onFaltaron}
                            deshabilitado={ocupado}
                            origen={meta?.origen_branch_name}
                        />
                    )}
                    {/* Y lo que vino de más (2026-11-12): se descuenta de la
                        sala de origen y se suma a ésta al recibir. */}
                    {onSobraron && (
                        <DeclararFaltantes
                            modo="sobrante"
                            items={loQueLlego(meta)}
                            valor={sobraron}
                            onCambio={onSobraron}
                            deshabilitado={ocupado}
                            origen={meta?.origen_branch_name}
                        />
                    )}

                    {fila.note && (
                        <p className="text-label text-content-2 leading-snug">{fila.note}</p>
                    )}

                    {/* Las dos puntas, con hora. En la tarjeta sólo caben los
                        nombres; acá se ve cuándo pidió y cuándo salió, que es
                        lo que contesta «¿por qué tarda?». */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <FichaPersona rotulo="Pidió" persona={quienPidio} vacio="Sin registro"
                            cuando={fila.created_at} apunte={desdeHace(fila.created_at, ahora)} />
                        <FichaPersona rotulo="Envió" persona={quienEnvio} vacio="Sin registro"
                            cuando={salio} apunte={cuantoTardo(fila.created_at, salio)} tono="warning" />
                    </div>

                    {avisoPapel && (
                        <p className="text-label text-content-2 font-medium">{avisoPapel}</p>
                    )}
                    {error && <Notice variant="danger">{error}</Notice>}
                </div>
            </CuerpoDialogo>
        </ModalShell>
    );
}

// La fila de historial vivía acá y se retiró el 2026-08-07: el historial es una
// lista de REGISTROS y va en `DataTable` (§32), que da la tabla en escritorio,
// las fichas en el teléfono y el vacío, los tres de una. Reportado sobre la
// primera versión de la vista: «no es canónico, dónde están las cards».
// Lo que queda acá son las dos filas de ACCIÓN, que sí son tarjetas porque
// llevan un formulario adentro.
