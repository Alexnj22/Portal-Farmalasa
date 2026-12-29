import React, { useState, useEffect, memo } from 'react';
import { recordatorioDeAnticipo } from '@nucleo/utils/decisionDeSolicitud';
import { useAuth } from '@nucleo/context/AuthContext';
import Notice from '../../components/common/Notice';
import {
    ArrowLeftRight, Stethoscope, FileImage, AlertTriangle, CalendarDays,
    Banknote, FileCheck2, Ban, CreditCard, Receipt, CheckCircle2,
    PackagePlus, Trash2, Minus, Plus, BarChart2, Clock, PackageX,
} from 'lucide-react';
import Badge from '../../components/common/Badge';
import Checkbox from '../../components/common/Checkbox';
// Las fotos guardadas viven en `components/common/EvidenciaFotos`: el envío por
// avería necesita las mismas, y una segunda copia se habría separado de ésta.
import EvidenciaFotos from '../../components/common/EvidenciaFotos';
import { formatMoney } from '@nucleo/utils/formatNumber';
import {
    lineasDe, rechazadasDe, ajustadasDe, esDespachoDeTraslado, unidadesDe, contextoMovimiento, fmtFechaHora,
    motivoDeRechazo, cuantoTardo,
} from '@nucleo/utils/movimientoTexto';
import { CaraPersona, ChipPersona, BloquePersonas } from './PersonasSolicitud';
import LaVenta from './VentaDeSolicitud';
import PuntosDelCambio from './PuntosDelCambio';
import FaltaAntesDeAprobar from './FaltaAntesDeAprobar';
import HorariosDelCambio from './HorariosDelCambio';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { ajusteSinCambio, fmtUltimaVenta } from '@nucleo/utils/minmaxSolicitud';
import { fechaTexto } from '@nucleo/utils/fecha';
import { openStoredFile } from '@nucleo/utils/storageFiles';
import { AVISO_DE_CHOQUE } from '@nucleo/utils/planDeVacaciones';
import { lotesPorRenglon } from '@nucleo/utils/trasladoTexto';
import LotesConFuente from '../../components/common/LotesConFuente';
import { fetchContextoDeSolicitudMinMax } from '@nucleo/data/minmaxRequests';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import { useStaffStore } from '@nucleo/store/staffStore';
import {
    leerMeses, leerPresentaciones, leerDespacho, maxNoAlcanzaParaDespachar,
} from '@nucleo/utils/avisosDeOperacion';

// El detalle de una solicitud, en UN solo lugar.
//
// ── Por qué existe ─────────────────────────────────────────────────────────
// Estaba escrito dos veces y las dos copias ya se habían separado: `RequestsView`
// (quien aprueba) tenía bloque para 10 tipos y `EmployeeRequestsView` (quien
// pide) sólo para 2. Y a NINGUNA de las dos le habían agregado los tres tipos
// que mueven producto — carga, descarte y traslado—, así que la solicitud
// llegaba con el producto, la cantidad, la existencia, el lote, el motivo con
// nombre y hasta las fotos guardadas, y lo único que se pintaba era el texto
// libre. Quien aprobaba un descarte veía «inyectorio» y decidía a ciegas sobre
// existencias que no se devuelven con un clic.
//
// Con un solo archivo, agregar un tipo nuevo lo agrega en los dos lados. Que es
// justo lo que no pasó las últimas tres veces.

// `DE_LEGAJO_AJENO` vivía acá: la lista de solicitudes que no hablan del
// expediente de quien las manda —una factura, una existencia— y a las que por
// eso no se les mostraba el código de empleado. Se fue con esa línea el
// 2026-08-17, cuando el código dejó de poder leerse desde el navegador; sin el
// único `if` que la consultaba era una lista que no decidía nada.

const fmtDate = (iso) => !iso ? '—' : fechaTexto(iso, { day: '2-digit', month: 'short' });
// `fmtDateFull` vivía acá y lo usaba el recuadro de la factura que reemplazó
// `LaVenta`, que trae su propio formato con hora.

// El ID con el que se ubica la venta. Sale de la solicitud (`erp_invoice_id`) o
// de lo que quedó registrado al aplicarla. NUNCA cae al id interno del portal:
// son dos numeraciones distintas y mostrarlas bajo la misma etiqueta manda a
// buscar la venta equivocada.
const idDeVenta = (meta) => meta?.erp_invoice_id ?? meta?.erp_aplicado?.erp_invoice_id ?? null;

const IdVenta = ({ meta }) => {
    const id = idDeVenta(meta);
    if (!id) return null;
    return <p className="text-caption text-content-3 font-mono mt-0.5">ID de venta {id}</p>;
};

/* ─── La cara de una persona ──────────────────────────────────────────────── */
/**
 * Foto y nombre. **El código no se muestra** — decisión del usuario, 2026-08-10:
 * «con el cambio de vendedor no quiero el código, quiero las fotos y nombre».
 *
 * La persona se resuelve en el store por id (el vendedor nuevo lo trae) o por
 * código (el actual sólo trae el código): así la foto sale FIRMADA y con su aro,
 * como en todo el portal (2026-11-05). La `photo_url` guardada es la cruda de un
 * bucket privado y sólo sirve de respaldo si la persona ya no está en el store.
 */
function usePersonaDeSolicitud({ id, code, photo, nombre }) {
    const emp = useStaffStore(s => (s.employees || []).find(e =>
        (id != null && String(e.id) === String(id)) || (code != null && String(e.code) === String(code))));
    return emp || { id: id ?? null, name: nombre, photo_url: photo };
}

/** Una persona en una tarjeta de «antes → después». */
const Persona = ({ id, code, photo, nombre, vacio = 'Sin asignar' }) => {
    const emp = usePersonaDeSolicitud({ id, code, photo, nombre });
    return (
    <div className="flex items-center gap-2 mt-1">
        <AvatarConEstado emp={emp} px={36} />
        <p className="text-label font-black text-content-2 leading-tight min-w-0 break-words">
            {nombre || vacio}
        </p>
    </div>
    );
};

/* ─── Rótulo de sección ───────────────────────────────────────────────────── */
const Rotulo = ({ children }) => (
    <p className="text-micro font-black uppercase tracking-widest text-content-2 mb-1">{children}</p>
);

const Caja = ({ children, tono = 'card', className = '' }) => {
    const fondo = tono === 'card'
        ? 'bg-surface-card border-border-card'
        : 'bg-surface-card-hover border-divider';
    return <div className={`px-3 py-2.5 rounded-2xl border ${fondo} ${className}`}>{children}</div>;
};

/* ─── Las líneas de un movimiento ─────────────────────────────────────────── */
/**
 * Producto, cantidad, existencia, lote y vencimiento — una fila por línea.
 *
 * En modo decisión cada fila lleva su casilla: es lo que permite aprobar unas y
 * rechazar otras sin obligar a quien pidió a mandar todo de nuevo.
 *
 * `existencia` es la que HABÍA cuando se pidió, no la de ahora, y por eso se
 * rotula «había». Decir «quedan» sería prometer un número que el sistema no
 * volvió a mirar.
 */
/* El SIGNO del renglón, que no es lo mismo que el tipo de solicitud.
 *
 * Era `esCarga`, un booleano: `+` para la carga y `−` para todo lo demás. En un
 * TRASLADO ese `−` es falso —reportado por el usuario: «los montos tienen una
 * `-` antes, parece como que si es `-` el producto»—: un traslado no descuenta
 * nada, mueve. Las 24 unidades que salen de Salud 3 son las mismas 24 que
 * entran a Salud 5, y el encabezado de arriba ya dice el recorrido.
 *
 * El signo se reserva para lo que de verdad cambia el total del inventario: `+`
 * la carga, `−` el descarte. Cuando no hay signo, el número queda igual — es la
 * cantidad, no un saldo. */
const SIGNO_POR_TIPO = {
    INVENTORY_LOAD_REQUEST:     '+',
    INVENTORY_DISCARD_REQUEST:  '−',
    INVENTORY_TRANSFER_REQUEST: '',
};


export const LineasMovimiento = memo(({
    meta, seleccion, onToggle, onCantidad, cantidades, rechazadas, ajustadas, signo = '',
}) => {
    const items = lineasDe(meta);
    if (items.length === 0) {
        return (
            <Caja tono="hover">
                <p className="text-caption text-content-2 font-medium">Esta solicitud no tiene productos.</p>
            </Caja>
        );
    }

    const decidiendo = typeof onToggle === 'function';
    // El lote de cada renglón — trazabilidad. En un traslado sale del
    // despacho, del apartado o del pedido, en ese orden (`lotesPorRenglon`).
    const lotesDe = lotesPorRenglon(meta);
    // Un traslado despachado habla de lo que SALIÓ; una carga, de lo que entró.
    const salida = esDespachoDeTraslado(meta);

    return (
        /* SIN `overflow-hidden` (2026-08-28). No había nada que recortar —los
           renglones no tienen fondo propio, sólo un filete entre ellos— y en
           cambio recortaba lo que la tarjeta dibuja FUERA de su caja de relleno:
           el bloom del canto vivo (`::after` con tres `drop-shadow`) y el halo
           de su sombra. Lo que quedaba era una línea blanca dura al pasar el
           mouse, sin resplandor, que se lee como un borde cortado.
           Reportado con captura: «corrige las sombras, parece hidden». */
        <div data-surface="card">
            {items.map((it, i) => {
                const motivoRechazo = rechazadas?.get(i);
                const marcada  = decidiendo ? seleccion?.has(i) : !motivoRechazo;
                const pedida   = Number(it.cantidad) || 0;
                // La cantidad que se va a aplicar: la que el aprobador dejó, o
                // la pedida. Nunca puede superar a la pedida — aprobar MÁS de lo
                // que alguien pidió no es aprobar, es otra solicitud.
                const actual   = decidiendo ? (cantidades?.get(i) ?? pedida) : (ajustadas?.get(i) ?? pedida);
                const recortada = actual !== pedida;
                const unidad   = it.presentacion_tipo ?? 'u';

                return (
                    <div key={i}
                        className={`px-3 py-2.5 ${i > 0 ? 'border-t border-divider' : ''}
                                    ${motivoRechazo || (decidiendo && !marcada) ? 'opacity-55' : ''}`}>
                        <div className="flex items-start gap-2.5">
                            {decidiendo && (
                                <div className="pt-0.5 shrink-0">
                                    <Checkbox size="sm" checked={Boolean(marcada)}
                                        onChange={() => onToggle(i)} name={`linea-${i}`} />
                                </div>
                            )}

                            <div className="flex-1 min-w-0">
                                <p className={`text-label font-bold text-content-2 leading-tight
                                               ${motivoRechazo ? 'line-through' : ''}`}>
                                    {it.descripcion ?? `Producto #${it.erp_product_id}`}
                                </p>
                                <p className="text-micro text-content-3 mt-0.5">
                                    {!decidiendo && `${actual} ${unidad}`}
                                    {!decidiendo && Number.isFinite(Number(it.existencia)) && ' · '}
                                    {Number.isFinite(Number(it.existencia)) && `había ${it.existencia}`}
                                </p>
                                {lotesDe.has(i) ? (
                                    <LotesConFuente lotes={lotesDe.get(i)} />
                                ) : (it.lote || it.numero_lote || it.vence) && (
                                    <LotesConFuente lotes={[{
                                        lote: it.lote || it.numero_lote || null, vence: it.vence ?? null, fuente: 'linea',
                                    }]} />
                                )}
                                {motivoRechazo && (
                                    <p className="text-micro font-semibold text-danger-text mt-1">
                                        {salida ? 'No salió' : 'No entró'} — {motivoRechazo}
                                    </p>
                                )}
                                {!decidiendo && recortada && !motivoRechazo && (
                                    <p className="text-micro font-semibold text-warning-text mt-1">
                                        {salida ? 'Salieron' : 'Entraron'} {actual} de las {pedida} que se pidieron
                                    </p>
                                )}
                            </div>

                            {!decidiendo && (
                                <Badge variant={signo === '+' ? 'success' : 'neutral'} size="sm" uppercase={false}
                                    className="shrink-0 mt-0.5">
                                    {motivoRechazo ? '—' : `${signo}${actual}`}
                                </Badge>
                            )}
                        </div>

                        {/* Cuánto de esa línea entra. Pedido del usuario: no
                            alcanzaba con quitar renglones enteros —«quitar unos,
                            o modificar unos»—, porque lo normal es que de las 4
                            que se pidieron entren 2. El tope es lo pedido. */}
                        {decidiendo && marcada && typeof onCantidad === 'function' && (
                            <div className="flex items-center gap-2 mt-2 ml-7">
                                <button type="button" aria-label="Quitar uno"
                                    disabled={actual <= 1}
                                    onClick={() => onCantidad(i, actual - 1)}
                                    className="w-11 h-11 rounded-xl border border-border-card bg-surface-card
                                               flex items-center justify-center text-content-2
                                               disabled:opacity-40 active:scale-[0.97]
                                               transition-transform duration-[var(--dur-fast)]">
                                    <Minus size={15} strokeWidth={2.5} />
                                </button>
                                <div className="min-w-[92px] text-center">
                                    <p className="text-body font-black text-content leading-none">{actual}</p>
                                    <p className="text-micro text-content-3 mt-0.5">{unidad}</p>
                                </div>
                                <button type="button" aria-label="Agregar uno"
                                    disabled={actual >= pedida}
                                    onClick={() => onCantidad(i, actual + 1)}
                                    className="w-11 h-11 rounded-xl border border-border-card bg-surface-card
                                               flex items-center justify-center text-content-2
                                               disabled:opacity-40 active:scale-[0.97]
                                               transition-transform duration-[var(--dur-fast)]">
                                    <Plus size={15} strokeWidth={2.5} />
                                </button>
                                {recortada && (
                                    <span className="text-micro text-warning-text font-semibold">
                                        pidió {pedida}
                                    </span>
                                )}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
});
LineasMovimiento.displayName = 'LineasMovimiento';

/* ─── Encabezado de un movimiento: por qué y dónde ────────────────────────── */
const CabeceraMovimiento = ({ req, meta, unidadesAplicadas = null }) => {
    const { motivo, sala, origen, unidades } = contextoMovimiento(meta);
    const esTraslado = req.type === 'INVENTORY_TRANSFER_REQUEST';
    const esCarga    = req.type === 'INVENTORY_LOAD_REQUEST';
    const Icono      = esTraslado ? ArrowLeftRight : esCarga ? PackagePlus : Trash2;

    // El total de arriba tiene que seguir a lo que se está decidiendo. Si dice
    // «9 unidades» mientras abajo se dejaron 5, el número más grande de la
    // pantalla es el único que miente.
    const vivo    = unidadesAplicadas ?? unidades;
    const cambió  = unidadesAplicadas !== null && unidadesAplicadas !== unidades;

    return (
        <Caja tono="hover">
            <div className="flex items-start gap-2">
                <Icono size={14} className="text-content-2 shrink-0 mt-0.5" strokeWidth={2} />
                <div className="flex-1 min-w-0">
                    <Rotulo>{esTraslado ? 'Recorrido' : esCarga ? 'Se carga en' : 'Se descarga de'}</Rotulo>
                    <p className="text-body-sm font-bold text-content-2">
                        {esTraslado ? `${origen ?? 'Otra sucursal'} → ${sala ?? 'destino'}` : (sala ?? 'Sin sucursal')}
                        {/* Un descarte de Bodega que sale de su área de vencidos. */}
                        {!esTraslado && !esCarga && meta?.origen_vencidos === true && ' · Área de vencidos'}
                    </p>
                    {motivo && <p className="text-caption text-content-2 mt-0.5">{motivo}</p>}
                </div>
                <div className="text-right shrink-0">
                    <p className={`text-body font-black ${cambió ? 'text-warning-text' : 'text-content-2'}`}>{vivo}</p>
                    <p className="text-micro text-content-3">
                        {cambió ? `de ${unidades}` : (vivo === 1 ? 'unidad' : 'unidades')}
                    </p>
                </div>
            </div>
        </Caja>
    );
};

/* ─── Quién firmó un acto guardado en `metadata` ──────────────────────────── */
/**
 * Cara y nombre. **Nunca el nombre solo.**
 *
 * Regla del usuario, dicha mirando este mismo modal: *«no veo aplicada la regla
 * de siempre poner foto a la par del nombre»*. Las dos fichas de arriba la
 * cumplían; los bloques del despacho y la recepción escribían el `by_name`
 * guardado como texto plano, porque es lo único que se lee de un vistazo en el
 * `metadata`. Es la misma regla que trajo `BloquePersonas` al detalle: un nombre
 * sin cara obliga a leer, y una cara se reconoce.
 *
 * **La foto sale del `by`, que es un id, NO del `by_name`.** Cruzar por texto
 * acá sería el error de [[un rótulo no es una clave]] con la excusa de que
 * «total, es sólo una foto»: dos personas con nombres parecidos pondrían la cara
 * de la otra, y eso no es un adorno mal puesto — es afirmar que la firma es de
 * alguien que no la hizo. Verificado en producción el 2026-08-31: los **40** ids
 * distintos que aparecen en `by` (despacho, recepción y aplicado) están los 40
 * en `employees`, así que no hay nada que ganar cruzando por nombre.
 *
 * Si el id no resuelve —una ficha borrada, un Map a medio hidratar— cae al
 * `by_name` como texto antes que a un hueco: perder la foto es un problema,
 * perder el nombre es perder la firma.
 */
const Firmante = ({ acto, employeesById }) => {
    const persona = acto?.by ? employeesById?.get(String(acto.by)) : null;
    if (persona) return <ChipPersona persona={persona} />;
    if (acto?.by_name) return <span className="text-caption font-bold text-content-2">{acto.by_name}</span>;
    return null;
};

/* ─── Lo que se completó desde la solicitud (2026-11-16) ──────────────────── */
/**
 * Quien decide puede completar el lote o el vencimiento que le faltaba a un
 * renglón (`FaltaAntesDeAprobar`). La solicitud deja de decir sólo lo que su
 * solicitante pidió, así que se muestra qué se agregó y quién: la firma, con
 * su cara.
 */
const CorreccionesDeLaCarga = ({ meta, employeesById }) => {
    const lista = Array.isArray(meta?.correcciones) ? meta.correcciones : [];
    if (lista.length === 0) return null;
    const items = lineasDe(meta);
    return (
        <Caja tono="hover" className="space-y-1.5">
            <Rotulo>Datos agregados al revisar</Rotulo>
            {lista.map((c, k) => (
                <div key={k} className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                    <p className="text-caption text-content-2 font-semibold">
                        {items[c.i]?.descripcion ?? `Producto ${c.i + 1}`}
                        {' · '}{c.campo === 'lote' ? `lote ${c.despues}` : `vence ${String(c.despues).slice(0, 7)}`}
                        {' · por'}
                    </p>
                    <Firmante acto={c} employeesById={employeesById} />
                </div>
            ))}
        </Caja>
    );
};

/* ─── Constancia de lo que se aplicó ──────────────────────────────────────── */
//
// Sin esto, aprobar y que el cambio ocurra fuera del portal se ve igual que
// aprobar y que no ocurra nada.
//
// Tenía UNA sola forma —la de facturación, con `campo`/`de`/`a`— y a un
// movimiento de inventario lo pintaba como «— → —», porque su constancia no
// tiene esos campos sino líneas, unidades y costo. Ahora cada familia se lee
// con la suya.
const BloqueAplicado = ({ req, aplicado, employeesById }) => {
    if (!aplicado) return null;
    const esMovimiento = req.type?.startsWith('INVENTORY_');

    /* En un traslado, «Aplicado» decía la mitad de la verdad. El acto que este
       bloque describe es el DESPACHO —la sala que tiene el producto lo saca y lo
       manda—, y abajo hay un segundo bloque para el acto de recibirlo. Con las
       dos cajas rotuladas igual, la primera parecía el resumen de todo y quien
       la firmaba parecía el único que había tocado la bolsa. */
    const origen = (typeof req.metadata === 'object' && req.metadata)
        ? req.metadata.origen_branch_name : null;
    const rotulo = req.type === 'INVENTORY_TRANSFER_REQUEST'
        ? (origen ? `Despachado desde ${origen}` : 'Despachado')
        : 'Aplicado';

    return (
        <Caja tono="hover" className="space-y-1">
            <Rotulo>{rotulo}</Rotulo>
            {/* `flex-wrap` y no una sola línea de texto: la cara es un elemento,
                no una palabra, así que el renglón tiene que poder cortarse antes
                de ella en una pantalla angosta en vez de empujarla afuera. */}
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <p className="text-label font-bold text-content">
                    {esMovimiento ? (
                        <>
                            {aplicado.lineas ?? 0} {aplicado.lineas === 1 ? 'producto' : 'productos'}
                            {' · '}{aplicado.unidades ?? 0} {aplicado.unidades === 1 ? 'unidad' : 'unidades'}
                            {Number.isFinite(Number(aplicado.total)) && ` · ${formatMoney(aplicado.total)}`}
                        </>
                    ) : (
                        aplicado.campo === 'anulacion'
                            ? (aplicado.solventado_internamente
                                ? 'Factura anulada en la caja'
                                : 'Factura anulada')
                            : `${aplicado.de || '—'} → ${aplicado.a || '—'}`
                    )}
                    {(aplicado.by || aplicado.by_name) && ' · por'}
                </p>
                <Firmante acto={aplicado} employeesById={employeesById} />
            </div>
            {/* Lo que hay que hacer AHORA, y por eso no va con los avisos: un
                aviso se puede leer y seguir de largo. Acá, si nadie vuelve a
                facturar, la venta queda sin ningún documento que la respalde —
                que es peor que el error que se vino a corregir. */}
            {aplicado.instruccion && (
                <div className="px-3 py-2.5 rounded-2xl bg-warning/10 border border-warning/30">
                    <p className="text-micro font-black uppercase tracking-widest text-warning mb-1">Falta hacer</p>
                    <p className="text-body-sm text-warning-text font-bold leading-relaxed">{aplicado.instruccion}</p>
                </div>
            )}
            {aplicado.hacienda?.sello && (
                <p className="text-micro text-content-3 font-mono break-all">
                    Sello de Hacienda: {aplicado.hacienda.sello}
                </p>
            )}
            {aplicado.concepto_recortado && (
                <p className="text-micro text-content-3">El motivo se guardó más corto.</p>
            )}
            {/* Lo que se apartó de lo pedido sin llegar a frenarlo — casi
                siempre, que el lote que salió no es el que se había apartado.
                No frena nada, y por eso mismo hay que poder leerlo: si no se
                muestra acá, no se muestra en ninguna parte. */}
            {Array.isArray(aplicado.avisos) && aplicado.avisos.length > 0 && (
                <ul className="text-micro text-warning-text font-medium leading-snug space-y-0.5">
                    {aplicado.avisos.map((a, i) => <li key={i}>{a}</li>)}
                </ul>
            )}
        </Caja>
    );
};

/* ─── Y quién lo recibió del otro lado ────────────────────────────────────── */
/**
 * Un traslado tiene TRES actos y la pantalla mostraba dos: quien lo pidió, quien
 * lo despachó… y quien abrió la bolsa en la sala de destino.
 *
 * El tercero estaba guardado desde el día uno —`metadata.erp_recibido`, con
 * nombre, hora y lo que entró— y no lo pintaba NINGUNA pantalla del portal. El
 * único sitio donde asomaba era volver a escanear el código de la bolsa, que
 * contesta «esa bolsa ya se recibió, la recibió X»: o sea que para saber quién
 * había aceptado un traslado en su sala había que ir a preguntar por WhatsApp.
 * Medido en producción el 2026-08-31: **622 de los 666 traslados tenían ese dato
 * escrito y ninguno lo mostraba.** Es el mismo defecto que el motivo del rechazo
 * que vivía en `metadata.rejection_reason` — el dato estaba, la pantalla no.
 *
 * **`by_name` en `null` no es un hueco**: es el barrido nocturno cerrando una
 * solicitud que el sistema ya tenía recibida por su cuenta
 * (`cerrar_traslado_ya_recibido` escribe `via: 'sistema'` y deja la firma vacía
 * A PROPÓSITO). Ahí no se pone un nombre cualquiera —sería justo lo contrario de
 * lo que este bloque viene a arreglar—: se dice que se cerró solo, y
 * se muestra el aviso que explica que la hora es la del barrido y no la de la
 * entrada.
 */
const BloqueRecibido = ({ req, recibido, despachado, employeesById }) => {
    if (!recibido) return null;
    const meta = (typeof req.metadata === 'object' && req.metadata) ? req.metadata : {};
    const destino = meta.branch_name;
    const cerroElPortal = !recibido.by_name;
    const tardanza = cuantoTardo(despachado?.at, recibido.at);

    /* Medido en producción: 2 de las 622 recepciones no traen estos números —
       las que cerró el barrido, que no carga nada y por eso no tiene qué contar.
       Hoy llegan con la clave AUSENTE, y `Number(undefined)` es NaN, o sea que
       un chequeo perezoso alcanzaría… hasta el día que llegue un `null`
       explícito, porque `Number(null)` es **0** y la caja diría «0 productos · 0
       unidades». Eso no es un hueco: es una afirmación, y falsa. El `== null`
       cubre las dos formas del mismo «no hay dato», y lo ancla una prueba. */
    const numero = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
    const lineas   = numero(recibido.lineas);
    const unidades = numero(recibido.unidades);
    const total    = numero(recibido.total);

    return (
        <Caja tono="hover" className="space-y-1">
            <Rotulo>{destino ? `Recibido en ${destino}` : 'Recibido'}</Rotulo>
            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                <p className="text-label font-bold text-content">
                    {lineas != null && <>{lineas} {lineas === 1 ? 'producto' : 'productos'}{' · '}</>}
                    {unidades != null && <>{unidades} {unidades === 1 ? 'unidad' : 'unidades'}{' · '}</>}
                    {total != null && <>{formatMoney(total)}{' · '}</>}
                    {/* Sin firma no va una cara vacía: lo cerró el portal, y
                        decirlo con un disco gris al lado se leería como una foto
                        que no cargó. */}
                    {cerroElPortal ? 'se cerró solo' : 'por'}
                </p>
                {!cerroElPortal && <Firmante acto={recibido} employeesById={employeesById} />}
            </div>
            {/* La hora, siempre. Es la respuesta a «¿cuándo llegó?», y el tiempo
                que pasó desde el despacho es lo que dice si la bolsa estuvo un
                día dando vueltas — que es exactamente lo que nadie podía ver. */}
            <p className="text-micro text-content-3 tabular-nums">
                {fmtFechaHora(recibido.at)}{tardanza ? ` · ${tardanza} desde el despacho` : ''}
            </p>
            {/* `msg` es la respuesta del sistema al cargar el movimiento, y sólo
                se muestra cuando la carga NO la hizo el portal (`via: sistema`).
                Un «Hecho!» no le dice nada a nadie; lo del barrido sí, porque
                explica por qué la hora es la de la revisión y no la de la
                entrada. La condición es `via` y no «falta la firma»: de las dos
                filas así, una tiene nombre y la otra no, y las dos necesitan la
                explicación.

                Lo que NO se lee acá es el faltante: `erp_recibido` no lo guarda
                —la respuesta de la recepción sí trae `faltantes`, pero eso viaja
                al navegador y no a la fila, verificado en prod: 0 solicitudes
                con esa clave—. Vive en `bolsa_faltante`, con su propia pantalla.
                Pintar `recibido.faltantes` sería una línea que nunca aparece, y
                una que nunca aparece se lee como «no faltó nada». */}
            {recibido.via === 'sistema' && recibido.msg && (
                <p className="text-micro text-content-3 leading-snug">{recibido.msg}</p>
            )}
        </Caja>
    );
};

/* ─── El bloque que depende del tipo ──────────────────────────────────────── */
/* ─── Ventas y presentaciones de un ajuste de MIN·MAX ────────────────────
 * Lo mismo que la tarjeta de la campana (usuario, 26-sep: «aquí no modificaste
 * eso, no me sale el factor, ni las mejoras de la notificación»): la venta de
 * los 6 meses cerrados y la del último, la presentación base, en qué se
 * despacha y con qué factor, y el aviso cuando el MAX no llega a una unidad de
 * despacho. Se pide al abrir —`contexto_de_solicitud_minmax`, la misma función
 * que llena el aviso—, así que sirve también para las solicitudes viejas.
 *
 * Mientras llega, o si falla, las cifras que la solicitud guardó siguen ahí y
 * lo que falta va como «—», nunca como 0. */
const MESES_CORTOS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const cifra = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v).toLocaleString('es-SV') : '—');

function RecordatorioDeAnticipo({ req }) {
    const { user } = useAuth();
    const texto = recordatorioDeAnticipo(req, user?.id);
    return texto ? <Notice variant="info">{texto}</Notice> : null;
}

function ContextoMinMax({ meta, rechazada }) {
    const [ctx, setCtx] = useState(null);
    useEffect(() => {
        if (!meta.erp_product_id) return undefined;
        let vivo = true;
        fetchContextoDeSolicitudMinMax(meta.erp_product_id, meta.erp_sucursal_id)
            .then((d) => { if (vivo) setCtx(d); });
        return () => { vivo = false; };
    }, [meta.erp_product_id, meta.erp_sucursal_id]);

    const meses = leerMeses(ctx?.ventas_meses);
    const despacho = leerDespacho(ctx?.despacho);
    const lista = leerPresentaciones(ctx?.presentaciones, despacho);
    const base = lista[0] ?? null;
    const total6 = meses.length ? meses.reduce((s, m) => s + m.unidades, 0) : meta.ventas_6m;
    const ultimo = meses[meses.length - 1] ?? null;
    const nombreUltimo = ultimo ? MESES_CORTOS[Number(ultimo.ym.slice(5, 7)) - 1] : null;
    // Si la base es también lo que se despacha, una sola caja.
    const desp = despacho && despacho.unidades !== base?.factor ? despacho : null;
    const noAlcanza = !rechazada && maxNoAlcanzaParaDespachar({
        despacho, maxNuevo: meta.max_pedido == null || meta.max_pedido === '' ? null : Number(meta.max_pedido),
    });

    return (
        <>
            <div className="grid grid-cols-2 gap-2">
                <Caja>
                    <Rotulo>Vendidas en 6 meses</Rotulo>
                    <p className="text-body font-black text-content-2 tabular-nums">{cifra(total6)}</p>
                </Caja>
                <Caja>
                    <Rotulo>Último mes{nombreUltimo ? ` · ${nombreUltimo}` : ''}</Rotulo>
                    <p className="text-body font-black text-content-2 tabular-nums">{cifra(ultimo?.unidades)}</p>
                </Caja>
            </div>
            <div className="grid grid-cols-2 gap-2">
                <Caja>
                    <Rotulo>Vendidas este mes</Rotulo>
                    <p className="text-body font-black text-content-2 tabular-nums">{cifra(meta.ventas_mes)}</p>
                </Caja>
                <Caja>
                    <Rotulo>En la sucursal</Rotulo>
                    <p className="text-body font-black text-content-2 tabular-nums">
                        {meta.existencia != null && Number.isFinite(Number(meta.existencia))
                            ? `${cifra(meta.existencia)} und` : '—'}
                    </p>
                </Caja>
            </div>
            <Caja>
                <Rotulo>Última venta</Rotulo>
                <p className={`text-body-sm font-black leading-tight ${meta.ultima_venta ? 'text-content-2' : 'text-content-3'}`}>
                    {meta.ultima_venta ? fmtUltimaVenta(meta.ultima_venta) : '—'}
                </p>
            </Caja>
            {(base || despacho) && (desp ? (
                <div className="grid grid-cols-2 gap-2">
                    <Caja>
                        <Rotulo>Base</Rotulo>
                        <p className="text-body-sm font-black text-content-2 break-words">{base?.tipo ?? '—'}</p>
                        {base && <p className="text-caption font-semibold text-content-3 mt-0.5">factor {cifra(base.factor)}</p>}
                    </Caja>
                    <Caja>
                        <Rotulo>Despacho</Rotulo>
                        <p className="text-body-sm font-black text-content-2 break-words">{desp.etiqueta}</p>
                        <p className="text-caption font-semibold text-content-3 mt-0.5">
                            {desp.multiplo > 1
                                ? `${desp.multiplo} × ${cifra(desp.factor)} = ${cifra(desp.unidades)} u.`
                                : `factor ${cifra(desp.factor)}`}
                        </p>
                    </Caja>
                </div>
            ) : (
                <Caja>
                    <Rotulo>Base y despacho</Rotulo>
                    <p className="text-body-sm font-black text-content-2 break-words">{base?.tipo ?? despacho?.etiqueta}</p>
                    <p className="text-caption font-semibold text-content-3 mt-0.5">
                        factor {cifra(base?.factor ?? despacho?.factor ?? 1)}
                    </p>
                </Caja>
            ))}
            {lista.length > 1 && (
                <Caja>
                    <Rotulo>Presentaciones</Rotulo>
                    <div className="flex flex-wrap gap-1.5">
                        {lista.map((pr) => (
                            <Badge key={`${pr.tipo}-${pr.factor}`} variant="neutral">
                                {pr.tipo} ×{cifra(pr.factor)}
                            </Badge>
                        ))}
                    </div>
                </Caja>
            )}
            {noAlcanza && (
                <div className="px-3 py-2.5 rounded-2xl border border-danger/30 bg-danger/10 flex items-start gap-2">
                    <PackageX size={14} className="text-danger-text shrink-0 mt-0.5" strokeWidth={2} />
                    <p className="text-caption text-danger-text font-semibold leading-snug break-words">
                        MAX {cifra(meta.max_pedido)} es menos de lo que se despacha
                        ({despacho.etiqueta}, {cifra(despacho.unidades)} u.): el pedido no mandará nada.
                    </p>
                </div>
            )}
        </>
    );
}

export const BloquePorTipo = ({ req, meta, seleccion, onToggle, onCantidad, cantidades, employeesById, enCampana = false, onPuede }) => {
    const t = req.type;

    /* Los tres que mueven producto de verdad. */
    if (t === 'INVENTORY_LOAD_REQUEST' || t === 'INVENTORY_DISCARD_REQUEST' || t === 'INVENTORY_TRANSFER_REQUEST') {
        // Las unidades que de verdad van a entrar, mientras se decide.
        const deLinea = (l, i) => cantidades?.get(i) ?? (Number(l?.cantidad) || 0);
        // Ya decidida, un despacho incompleto dice cuánto salió: «4 de 24».
        const rech = rechazadasDe(meta), ajus = ajustadasDe(meta);
        const yaDecidida = (rech.size > 0 || ajus.size > 0)
            ? unidadesDe(lineasDe(meta).map((l, i) => ({
                cantidad: rech.has(i) ? 0 : (ajus.get(i) ?? l?.cantidad),
            })))
            : null;
        const aplicadas = seleccion
            ? [...seleccion].reduce((s, i) => s + deLinea(lineasDe(meta)[i], i), 0)
            : (cantidades
                ? lineasDe(meta).reduce((s, l, i) => s + deLinea(l, i), 0)
                : yaDecidida);
        return (
            <div className="space-y-2">
                <CabeceraMovimiento req={req} meta={meta} unidadesAplicadas={aplicadas} />
                <LineasMovimiento meta={meta} seleccion={seleccion} onToggle={onToggle}
                    onCantidad={onCantidad} cantidades={cantidades}
                    rechazadas={rech} ajustadas={ajus}
                    signo={SIGNO_POR_TIPO[t] ?? ''} />
                {/* Sólo a quien decide una carga pendiente: el sistema la
                    rechaza ENTERA si a un renglón le falta un dato. */}
                {t === 'INVENTORY_LOAD_REQUEST' && req.status === 'PENDING' && typeof onToggle === 'function' && (
                    <FaltaAntesDeAprobar req={req} meta={meta} />
                )}
                <CorreccionesDeLaCarga meta={meta} employeesById={employeesById} />
                <EvidenciaFotos urls={meta.evidencia_urls} />
            </div>
        );
    }

    /* Min/Max — vive en otra tabla y se muestra acá igual que el resto. */
    if (t === 'MINMAX_CHANGE_REQUEST') {
        const baja = Number(meta.min_pedido) < Number(meta.min_actual);
        // «— · —» y «0 · 0» son el mismo número para la reposición: el pedido
        // entra por MAX > 0, y ahí el «—» vale 0. Desde el 2026-08-14 el
        // formulario y el disparador `trg_mmcr_solicitud_con_efecto` cortan las
        // propuestas así, pero las que ya estaban pendientes siguen acá y no
        // pueden decir «deja de reponerse»: hace rato que no se repone.
        //
        // El par de HOY sale de lo que la solicitud guardó al crearse, o sea el
        // retrato del momento — es lo único que este detalle tiene a mano, y
        // alcanza para no afirmar una consecuencia que no existe.
        const aprobada  = req?.status === 'APPROVED';
        const rechazada = req?.status === 'REJECTED';
        const nOnull = v => (v === null || v === undefined || v === '' ? null : Number(v));
        const sinCambio = ajusteSinCambio(
            { min: nOnull(meta.min_actual), max: nOnull(meta.max_actual) },
            nOnull(meta.min_pedido), nOnull(meta.max_pedido));
        return (
            <div className="space-y-2">
                <Caja tono="hover">
                    <div className="flex items-start gap-2">
                        <BarChart2 size={14} className="text-content-2 shrink-0 mt-0.5" strokeWidth={2} />
                        <div className="flex-1 min-w-0">
                            <Rotulo>Producto</Rotulo>
                            <p className="text-body-sm font-bold text-content-2 leading-tight">
                                {meta.producto ?? `#${meta.erp_product_id}`}
                            </p>
                            {meta.branch_name && <p className="text-caption text-content-2 mt-0.5">{meta.branch_name}</p>}
                        </div>
                    </div>
                </Caja>
                {/* «Se pide» sólo es cierto mientras nadie contestó. Sobre una
                    solicitud ya aprobada —que es como se la mira la mayor parte
                    del tiempo, porque quedan en la bandeja— decía que se está
                    pidiendo algo que ya se aplicó. **Nuevo** vale en los tres
                    estados. Pedido del usuario, 2026-08-14.

                    Y su pareja cambia con el estado: aprobada, lo de la
                    izquierda ya no es «Hoy» —hoy la sala está en el otro par—
                    sino lo que había ANTES. Rechazada no cambió nada, así que
                    ahí «Hoy» sigue siendo verdad. */}
                <div className="grid grid-cols-2 gap-2">
                    <Caja>
                        <Rotulo>{aprobada ? 'Antes' : 'Hoy'}</Rotulo>
                        <p className="text-body-sm font-black text-content-2">
                            MIN {meta.min_actual ?? '—'} · MAX {meta.max_actual ?? '—'}
                        </p>
                    </Caja>
                    <Caja tono="hover">
                        <Rotulo>Nuevo</Rotulo>
                        <p className={`text-body-sm font-black ${baja ? 'text-warning-text' : 'text-content-2'}`}>
                            MIN {meta.min_pedido ?? '—'} · MAX {meta.max_pedido ?? '—'}
                        </p>
                    </Caja>
                </div>
                {/* Los dos avisos hablan de una CONSECUENCIA, así que no tienen
                    nada que decir sobre una solicitud rechazada: ahí no pasó
                    nada. Y sobre una aprobada hablan en pasado — «aprobado
                    esto, el producto no vuelve a entrar» sobre algo aprobado
                    ayer anuncia como futuro lo que ya ocurrió. */}
                {sinCambio && !rechazada && (
                    <div className="px-3 py-2.5 rounded-2xl border border-warning/30 bg-warning/10">
                        <p className="text-caption text-warning-text font-semibold leading-snug">
                            {aprobada ? 'No cambió nada: ' : 'Aprobarlo no cambia nada: '}
                            {meta.branch_name || 'la sucursal'} {aprobada ? 'ya estaba' : 'ya está'}
                            {nOnull(meta.min_actual) === null ? ' sin MIN ni MAX' : ` en MIN ${meta.min_actual} · MAX ${meta.max_actual}`},
                            que es lo mismo que {aprobada ? 'se pidió' : 'se pide'}.
                        </p>
                    </div>
                )}
                {/* El 0 · 0 no es «un número más chico»: apaga la reposición.
                    Quien aprueba lo tiene que leer, no deducirlo de dos ceros. */}
                {!sinCambio && !rechazada && Number(meta.min_pedido) === 0 && Number(meta.max_pedido) === 0 && (
                    <div className="px-3 py-2.5 rounded-2xl border border-warning/30 bg-warning/10">
                        <p className="text-caption text-warning-text font-semibold leading-snug">
                            {aprobada
                                ? <>Dejó de reponerse: el producto ya no entra en los pedidos
                                    de {meta.branch_name || 'la sucursal'} hasta que alguien le fije un MIN y un MAX.</>
                                : <>Deja de reponerse: aprobado esto, el producto no vuelve a entrar en los
                                    pedidos de {meta.branch_name || 'la sucursal'} hasta que alguien le fije un MIN y un MAX.</>}
                        </p>
                    </div>
                )}
                {/* Las cifras que dicen si el producto está vivo, y en qué se
                    despacha. Sueltas no alcanzan: 26 en seis meses puede ser 26
                    el mes pasado o 26 con la última venta en enero. */}
                <ContextoMinMax meta={meta} rechazada={rechazada} />
            </div>
        );
    }

    if (t === 'SHIFT_CHANGE') {
        return (
            <div className="space-y-2">
                {(meta.targetEmployeeName || meta.date) && (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-2xl bg-chart-3/10 border border-chart-3/30">
                        <ArrowLeftRight size={12} className="text-chart-3-text flex-shrink-0" strokeWidth={2} />
                        <div className="flex flex-wrap items-center gap-2">
                            {meta.targetEmployeeName && <span className="text-body-sm font-bold text-chart-3-text">↔ {meta.targetEmployeeName}</span>}
                            {meta.date && <span className="text-label text-chart-3-text">{fechaTexto(meta.date, { weekday: 'long', day: '2-digit', month: 'long' })}</span>}
                        </div>
                    </div>
                )}
                <HorariosDelCambio req={req} meta={meta} onPuede={onPuede} />
            </div>
        );
    }

    if (t === 'DISABILITY') {
        return (
            <div className="space-y-2">
                {meta.startDate && (
                    <div className="flex items-center gap-2 px-3 py-2.5 rounded-2xl bg-danger/10 border border-danger/30">
                        <Stethoscope size={13} className="text-danger flex-shrink-0" strokeWidth={2} />
                        <div>
                            <p className="text-caption font-black uppercase tracking-widest text-danger mb-0.5">Período</p>
                            <p className="text-body font-bold text-danger-text">
                                {fmtDate(meta.startDate)}{meta.endDate && meta.endDate !== meta.startDate ? ` — ${fmtDate(meta.endDate)}` : ''}
                                {meta.days && <span className="text-danger font-medium ml-1.5">· {meta.days}d</span>}
                            </p>
                            {Number(meta.days) > 3 && <p className="text-caption text-content-2 font-black mt-0.5">Requiere boleta ISSS</p>}
                        </div>
                    </div>
                )}
                {meta.docUrl ? (
                    <a href={meta.docUrl} onClick={(e) => { e.preventDefault(); openStoredFile(meta.docUrl); }}
                        className="flex items-center gap-2 px-3 py-2 rounded-2xl bg-surface-card-hover border border-border-card text-label font-bold text-content-2 hover:text-brand-text transition-all">
                        <FileImage size={12} strokeWidth={2} />{meta.docName || 'Ver certificado adjunto'}
                    </a>
                ) : (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-2xl bg-surface-card-hover border border-divider">
                        <AlertTriangle size={11} className="text-warning flex-shrink-0" strokeWidth={2} />
                        <p className="text-caption text-content-2 font-medium">Sin certificado adjunto.</p>
                    </div>
                )}
            </div>
        );
    }

    if (t === 'VACATION_CHANGE' && meta.requested_start) {
        return (
            <div className="space-y-2">
                <div className="px-3 py-2 rounded-2xl bg-success/10 border border-success/30">
                    <p className="text-caption font-black uppercase tracking-widest text-success mb-0.5">Fecha que pide</p>
                    <p className="text-body-sm font-bold text-success-text">{fmtDate(meta.requested_start)} — {fmtDate(meta.requested_end)}</p>
                </div>
                <Caja tono="hover">
                    <Rotulo>Fecha de antes</Rotulo>
                    <p className="text-body-sm font-bold text-content-2">{fmtDate(meta.current_start)} — {fmtDate(meta.current_end)}</p>
                </Caja>
                {meta.choca && req.status === 'PENDING' && (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-2xl bg-warning/10 border border-warning/30">
                        <AlertTriangle size={12} className="text-warning flex-shrink-0" strokeWidth={2} />
                        <p className="text-label text-warning-text font-bold">{AVISO_DE_CHOQUE}</p>
                    </div>
                )}
            </div>
        );
    }

    if (t === 'VACATION' && meta.startDate) {
        return (
            <div className="flex items-center gap-2 px-3 py-2 rounded-2xl bg-success/10 border border-success/30">
                <CalendarDays size={13} className="text-success flex-shrink-0" strokeWidth={2} />
                <div>
                    <p className="text-caption font-black uppercase tracking-widest text-success mb-0.5">Período</p>
                    <p className="text-body-sm font-bold text-success-text">
                        {fmtDate(meta.startDate)}{meta.endDate && meta.endDate !== meta.startDate ? ` — ${fmtDate(meta.endDate)}` : ''}
                    </p>
                </div>
            </div>
        );
    }

    if (t === 'PERMIT' && (meta.permissionDates || []).length > 0) {
        return (
            <div className="px-3 py-2.5 rounded-2xl bg-success/10 border border-success/30">
                <p className="text-caption font-black uppercase tracking-widest text-success-text mb-2">Días de Permiso</p>
                <div className="flex flex-wrap gap-1.5">
                    {meta.permissionDates.map(d => (
                        <Badge key={d} variant="success" uppercase={false}>{fechaTexto(d, { weekday: 'short', day: '2-digit', month: 'short' })}</Badge>
                    ))}
                </div>
            </div>
        );
    }

    /* Horas Extra. El formulario pide la fecha Y cuántas horas desde la fusión
     * de «Mis Solicitudes» (v2.557.0) — pero acá no había rama, así que el dato
     * se guardaba y no se pintaba: quien aprueba abría la solicitud y sólo veía
     * el motivo. Capturar el número que define la solicitud y no mostrarlo deja
     * el defecto exactamente donde estaba. */
    if (t === 'OVERTIME' && (meta.date || meta.hours)) {
        return (
            <Caja tono="hover" className="flex items-center gap-2">
                <Clock size={13} className="text-content-2 flex-shrink-0" strokeWidth={2} />
                <div>
                    <Rotulo>Horas extra</Rotulo>
                    <p className="text-body font-black text-content-2">
                        {meta.hours ? `${meta.hours} h` : 'Sin especificar'}
                    </p>
                    {meta.date && (
                        <p className="text-caption text-content-2">
                            {fechaTexto(meta.date, { weekday: 'long', day: '2-digit', month: 'long' })}
                        </p>
                    )}
                </div>
            </Caja>
        );
    }

    if (t === 'ADVANCE' && meta.amount) {
        return (
            <div className="space-y-2">
                <Caja tono="hover" className="flex items-center gap-2">
                    <Banknote size={13} className="text-content-2 flex-shrink-0" strokeWidth={2} />
                    <div>
                        <Rotulo>Monto solicitado</Rotulo>
                        <p className="text-body font-black text-content-2">${Number(meta.amount).toLocaleString('es-SV')}</p>
                    </div>
                </Caja>
                <RecordatorioDeAnticipo req={req} />
            </div>
        );
    }

    if (t === 'CERTIFICATE' && meta.certificateType) {
        return (
            <Caja tono="hover" className="flex items-center gap-2">
                <FileCheck2 size={13} className="text-content-2 flex-shrink-0" strokeWidth={2} />
                <div>
                    <Rotulo>Tipo</Rotulo>
                    <p className="text-body-sm font-bold text-content-2">
                        {{ LABORAL: 'Constancia Laboral', SALARIO: 'Constancia de Salario', BANCARIA: 'Constancia Bancaria' }[meta.certificateType] || meta.certificateType}
                    </p>
                </div>
            </Caja>
        );
    }

    /* ── Las cuatro de facturación ─────────────────────────────────────────
     * Todas hablan de la MISMA venta, así que todas abren con ella entera
     * —cliente, quién atendió, forma de pago, sello, productos— y después
     * dicen qué se pide cambiar. Antes cada una mostraba cuatro datos sueltos
     * (correlativo, total, fecha) y con eso no se decide nada. */
    if (t === 'ANNULMENT_REQUEST' && meta.correlativo) {
        return (
            <div className="space-y-2">
                <LaVenta meta={meta} employeesById={employeesById} compacta={enCampana} />
                {meta.reason && !enCampana && (
                    <Caja>
                        <Rotulo>Motivo de anulación</Rotulo>
                        <p className="text-label font-bold text-content-2">{meta.reason}</p>
                    </Caja>
                )}
                <IdVenta meta={meta} />
            </div>
        );
    }

    if (t === 'PAYMENT_CHANGE_REQUEST' && meta.correlativo) {
        return (
            <div className="space-y-2">
                <LaVenta meta={meta} employeesById={employeesById} compacta={enCampana} />
                {!enCampana && <div className="grid grid-cols-2 gap-2">
                    <Caja>
                        <Rotulo>Pago actual</Rotulo>
                        <p className="text-body-sm font-black text-content-2 capitalize">{meta.current_pago || '—'}</p>
                    </Caja>
                    <Caja tono="hover">
                        <Rotulo>Cambiar a</Rotulo>
                        <p className="text-body-sm font-black text-content-2 capitalize">{meta.new_pago || '—'}</p>
                    </Caja>
                </div>}
                <IdVenta meta={meta} />
            </div>
        );
    }

    if (t === 'VENDOR_CHANGE_REQUEST' && meta.correlativo) {
        return (
            <div className="space-y-2">
                <LaVenta meta={meta} employeesById={employeesById} compacta={enCampana} />
                <div className="grid grid-cols-2 gap-2">
                    <Caja>
                        <Rotulo>Atendió</Rotulo>
                        <Persona code={meta.current_vendor_code} photo={meta.current_vendor_photo} nombre={meta.current_vendor_name}
                            vacio="Sin vendedor" />
                    </Caja>
                    <Caja tono="hover">
                        <Rotulo>Pasa a</Rotulo>
                        <Persona id={meta.new_vendor_id} photo={meta.new_vendor_photo} nombre={meta.new_vendor_name} />
                    </Caja>
                </div>
                <IdVenta meta={meta} />
            </div>
        );
    }

    if (t === 'CLIENT_CHANGE_REQUEST' && meta.correlativo) {
        return (
            <div className="space-y-2">
                <LaVenta meta={meta} employeesById={employeesById} compacta={enCampana} />
                <div className="grid grid-cols-2 gap-2">
                    <Caja>
                        <Rotulo>Cliente actual</Rotulo>
                        <p className="text-label font-black text-content-2 leading-tight">{meta.current_cliente || 'Sin nombre'}</p>
                    </Caja>
                    <Caja tono="hover">
                        <Rotulo>Cambiar a</Rotulo>
                        <p className="text-label font-black text-content-2 leading-tight">{meta.new_client_name}</p>
                        {(meta.new_client_nit || meta.new_client_dui) && (
                            <p className="text-micro text-content-3 font-mono mt-0.5">{meta.new_client_nit ? `NIT ${meta.new_client_nit}` : `DUI ${meta.new_client_dui}`}</p>
                        )}
                    </Caja>
                </div>
                {/* Los puntos van con el cliente: se ve ANTES de aprobar. */}
                <PuntosDelCambio invoiceId={meta.invoice_id} customerNuevo={meta.new_client_id}
                    aplicado={meta.erp_aplicado?.puntos} />
                <IdVenta meta={meta} />
            </div>
        );
    }

    /* ── Las tres del dinero: la caja y los abonos ─────────────────────────
     *
     * No tenían bloque hasta el 2026-09-03 y caían al genérico, que pinta la
     * nota y nada más. Sobre un descarte eso ya era malo; acá se decide sobre
     * dinero YA MOVIDO —aprobar una corrección borra una línea de la caja del
     * día, y rechazar un abono lo deshace y le devuelve el saldo al crédito—,
     * así que decidir sin ver el monto es decidir a ciegas.
     *
     * Van juntas y no repartidas por familia porque las tres contestan la misma
     * pregunta —¿sobre qué plata es y qué se le quiere hacer?— y separarlas
     * sería tres copias del mismo `Antes → Después`. */
    if (t === 'CAJA_MOVIMIENTO_CHANGE' || t === 'ABONO_CREDITO_CHANGE') {
        const anula = meta.que === 'ANULAR';
        const esAbono = t === 'ABONO_CREDITO_CHANGE';
        return (
            <div className="space-y-2">
                <Caja tono="hover">
                    <div className="flex items-start gap-2">
                        <Banknote size={14} className="text-content-2 shrink-0 mt-0.5" strokeWidth={2} />
                        <div className="flex-1 min-w-0">
                            <Rotulo>{esAbono ? 'Abono a un crédito' : 'Movimiento de caja'}</Rotulo>
                            <p className="text-body-sm font-bold text-content-2 leading-tight">
                                {esAbono
                                    ? (meta.cliente || `Crédito ${meta.credito_erp ?? '—'}`)
                                    : (meta.concepto || 'Sin concepto')}
                            </p>
                            {esAbono && meta.credito_erp && (
                                <p className="text-micro text-content-3 mt-0.5 tabular-nums">
                                    Crédito {meta.credito_erp}
                                </p>
                            )}
                        </div>
                    </div>
                </Caja>

                {/* Qué se pide hacerle. «Anular» no es un cambio de valor, así
                    que no se dibuja como un par: mostrar «$18.50 → —» se lee
                    como que queda en cero, y lo que queda es NADA. */}
                {anula ? (
                    <Caja>
                        <Rotulo>Se pide anularlo</Rotulo>
                        <p className="text-body-sm font-black text-content-2 tabular-nums">
                            {formatMoney(meta.monto_actual)}
                            <span className="text-micro font-black text-content-3 ml-1.5 uppercase tracking-widest">
                                {esAbono ? 'vuelve al saldo del crédito'
                                    : (meta.forma_actual && meta.forma_actual !== 'EFECTIVO')
                                        ? 'no afecta la caja porque no fue en efectivo'
                                        : 'sale de la caja del día'}
                            </span>
                        </p>
                    </Caja>
                ) : (
                    <div className="grid grid-cols-2 gap-2">
                        <Caja>
                            <Rotulo>{meta.que === 'FORMA' ? 'Forma actual' : 'Monto actual'}</Rotulo>
                            <p className="text-body-sm font-black text-content-2 tabular-nums">
                                {meta.que === 'FORMA'
                                    ? (meta.forma_actual || '—')
                                    : formatMoney(meta.monto_actual)}
                            </p>
                        </Caja>
                        <Caja tono="hover">
                            <Rotulo>Cambiar a</Rotulo>
                            <p className="text-body-sm font-black text-content-2 tabular-nums">
                                {meta.que === 'FORMA'
                                    ? (meta.forma_nueva || '—')
                                    : formatMoney(meta.monto_nuevo)}
                            </p>
                            {meta.documento_nuevo && (
                                <p className="text-micro text-content-3 font-mono mt-0.5">{meta.documento_nuevo}</p>
                            )}
                        </Caja>
                    </div>
                )}

                {/* Cambiar cómo se pagó mueve dinero del esperado: se dice
                    hacia dónde, porque es lo que quien decide está firmando. */}
                {!esAbono && meta.que === 'FORMA' && (
                    <p className="text-micro text-content-3 leading-snug px-1">
                        {meta.forma_nueva === 'EFECTIVO'
                            ? 'Si lo apruebas, este monto se suma a la caja del día. El dinero tiene que estar en la caja.'
                            : meta.forma_actual === 'EFECTIVO'
                                ? 'Si lo apruebas, este monto sale de la caja del día.'
                                : 'No cambia la caja. Solo cambia el comprobante.'}
                    </p>
                )}

                {/* Corregir un abono es BORRARLO y volver a hacerlo: el origen
                    abona y borra, no edita. Se dice acá porque cambia qué
                    esperar del historial, no sólo el número. */}
                {esAbono && !anula && (
                    <p className="text-micro text-content-3 leading-snug px-1">
                        Se corrige quitando el abono y volviéndolo a hacer, así que
                        el crédito va a mostrar los dos movimientos.
                    </p>
                )}

                <EvidenciaFotos urls={[meta.comprobante_url, meta.foto_nueva].filter(Boolean).length
                    ? [meta.comprobante_url, meta.foto_nueva].filter(Boolean) : null} />
            </div>
        );
    }

    /* ── Un ingreso con tarjeta o transferencia sin comprobante ───────────
     *
     * Se decide sobre dinero que no está en ningún cajón: lo único que hay es
     * lo que la sala dice. Así que se muestra todo lo que dijo —cuánto, cómo,
     * de qué y por qué no hay papel— y, si es un reenvío, por qué se rechazó
     * antes: sin eso quien decide no sabe qué prueba nueva tiene que buscar. */
    if (t === 'CAJA_INGRESO_AUTORIZACION') {
        // Desde 2026-10-21 también efectivo: «Otro», el gasto y el pago a
        // proveedor sin foto salen o entran y quedan esperando esto.
        const forma = meta.forma_pago === 'TRANSFERENCIA' ? 'Por transferencia'
            : meta.forma_pago === 'TARJETA' ? 'Con tarjeta' : 'En efectivo';
        return (
            <div className="space-y-2">
                <Caja tono="hover">
                    <div className="flex items-start gap-2">
                        <Banknote size={14} className="text-content-2 shrink-0 mt-0.5" strokeWidth={2} />
                        <div className="flex-1 min-w-0">
                            <Rotulo>{meta.sentido === 'SALIDA' ? 'Salida sin comprobante' : 'Ingreso sin comprobante'}</Rotulo>
                            <p className="text-body-sm font-bold text-content-2 leading-tight">
                                {meta.detalle || meta.concepto || 'Sin concepto'}
                            </p>
                            <p className="text-micro text-content-3 mt-0.5">
                                {forma}{meta.fecha ? ` · ${fechaTexto(meta.fecha)}` : ''}
                                {meta.numero_boleta ? ` · comprobante ${meta.numero_boleta}` : ''}
                            </p>
                        </div>
                        {/* Con su signo: de un vistazo se ve si sale o entra (2026-12-05). */}
                        <span className={`text-body font-black tabular-nums ${meta.sentido === 'SALIDA' ? 'text-danger-text' : 'text-success-text'}`}>
                            {meta.sentido === 'SALIDA' ? '−' : '+'}{formatMoney(meta.monto)}
                        </span>
                    </div>
                </Caja>
                {meta.reenvio && meta.rechazo_anterior && (
                    <Caja>
                        <Rotulo>Se envía otra vez. La primera vez no se aprobó porque</Rotulo>
                        <p className="text-body-sm text-content-2 leading-snug">{meta.rechazo_anterior}</p>
                    </Caja>
                )}
                {/* La frase sigue al sentido (2026-12-05): una salida en efectivo
                    decía «este dinero no entra a la caja, apruébalo si llegó»,
                    que es la frase de un ingreso con tarjeta. */}
                <p className="text-micro text-content-3 leading-snug px-1">
                    {meta.sentido === 'SALIDA'
                        ? 'El dinero ya salió. Apruébalo si la salida está bien. Si la rechazas, se anula y el dinero vuelve a contar donde estaba.'
                        : `${meta.forma_pago === 'TRANSFERENCIA' || meta.forma_pago === 'TARJETA'
                            ? 'Este dinero no entra a la caja.' : 'Este dinero entró a la caja sin comprobante.'} Apruébalo si el dinero sí llegó. Si no, recházalo y escribe qué prueba falta para que la sucursal lo mande de nuevo.`}
                </p>
                <EvidenciaFotos urls={meta.foto_url ? [meta.foto_url] : null} />
            </div>
        );
    }

    /* ── Un descuento de Distribución ─────────────────────────────────────
     *
     * Quien decide necesita ver, renglón por renglón, a qué precio iba, cuánto
     * se pide y qué porcentaje es — y el tope de la empresa, que es contra lo
     * que se está pidiendo la excepción. Los montos llevan IVA: es lo que paga
     * el cliente. Aprobar lo aplica a la venta; rechazar la deja sin él. */
    if (t === 'DIST_DESCUENTO') {
        const renglones = Array.isArray(meta.renglones) ? meta.renglones : [];
        return (
            <div className="space-y-2">
                <Caja tono="hover">
                    <Rotulo>La venta</Rotulo>
                    <p className="text-body-sm font-bold text-content-2 leading-tight">{meta.cliente || 'Sin nombre'}</p>
                    <p className="text-label font-black text-content-2 tabular-nums mt-0.5">
                        Descuento pedido: {formatMoney(meta.total)}
                    </p>
                    {meta.tope_pct != null && (
                        <p className="text-micro text-content-3 mt-0.5">Tope de la empresa: {Number(meta.tope_pct)}% por producto</p>
                    )}
                </Caja>
                {renglones.length > 0 && (
                    <Caja>
                        <Rotulo>{renglones.length === 1 ? 'El producto' : `Los ${renglones.length} productos`}</Rotulo>
                        <div className="space-y-1 mt-1">
                            {renglones.map((r, i) => (
                                <div key={i} className="flex items-start justify-between gap-2 py-1 border-b border-divider last:border-0">
                                    <div className="min-w-0">
                                        <p className="text-label font-bold text-content-2 leading-tight">{r?.descripcion}</p>
                                        <p className="text-micro text-content-3 tabular-nums">
                                            {Number(r?.cantidad)} × {formatMoney(r?.precio)} con IVA
                                        </p>
                                    </div>
                                    <div className="text-right shrink-0">
                                        <p className="text-label font-black text-content-2 tabular-nums">−{formatMoney(r?.descuento)}</p>
                                        {r?.pct != null && <p className="text-micro text-content-3 tabular-nums">{Number(r.pct)}%</p>}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </Caja>
                )}
            </div>
        );
    }

    /* ── Invalidar un documento sellado de Distribución (auditoría H3) ─────
     *
     * El vendedor ya no invalida solo: lo pide. Quien decide ve qué documento,
     * de quién, y qué pasa con el dinero si aprueba — el efectivo sale de la
     * caja del vendedor y lo demás queda a favor del cliente. */
    if (t === 'DIST_INVALIDACION') {
        const corrige = meta.accion === 'corregir';
        return (
            <div className="space-y-2">
                <Caja tono="hover">
                    <Rotulo>{corrige ? 'Corregir el documento' : 'Deshacer la venta'}</Rotulo>
                    <p className="text-body-sm font-bold text-content-2 leading-tight">{meta.cliente || 'Sin nombre'}</p>
                    <p className="text-micro text-content-3 mt-0.5">
                        {meta.tipo_documento === '03' ? 'Crédito Fiscal' : 'Factura'} {meta.numero_control}
                    </p>
                    <p className="text-label font-black text-content-2 tabular-nums mt-0.5">Total: {formatMoney(meta.total)}</p>
                </Caja>
                <Caja>
                    <Rotulo>Si se aprueba</Rotulo>
                    {corrige ? (
                        <p className="text-micro text-content-3 mt-1">
                            Se abre una venta nueva con lo mismo; al facturarla, este documento se invalida ante Hacienda con tu nombre.
                            {Number(meta.abonado) > 0 ? ` Lo abonado (${formatMoney(meta.abonado)}) pasa a la cuenta nueva.` : ''}
                        </p>
                    ) : (
                        <div className="space-y-1 mt-1">
                            <p className="text-micro text-content-3 tabular-nums">Efectivo que se le devuelve: <span className="font-black text-content-2">{formatMoney(meta.devolver_efectivo ?? 0)}</span></p>
                            <p className="text-micro text-content-3 tabular-nums">Queda a favor del cliente: <span className="font-black text-content-2">{formatMoney(meta.a_favor ?? 0)}</span></p>
                        </div>
                    )}
                </Caja>
            </div>
        );
    }

    /* ── Un abono que espera confirmación ──────────────────────────────────
     *
     * Se resuelve CRÉDITO POR CRÉDITO —«se debe poder confirmar individualmente
     * si van más de 1 cuenta a abonar, si se rechaza 1 o más con motivo»
     * (usuario, 2026-09-02)—, así que cada renglón lleva su casilla igual que
     * las líneas de un movimiento. Y el aviso de arriba dice lo que la casilla
     * no puede: destildarla no es «no aprobar», es DESHACER ese abono en la
     * caja y devolverle el saldo al crédito. */
    if (t === 'ABONO_APROBACION') {
        const renglones = Array.isArray(meta.creditos) ? meta.creditos : [];
        const resuelto = renglones.some(r => r?.decision);
        return (
            <div className="space-y-2">
                <Caja tono="hover">
                    <div className="flex items-start gap-2">
                        <Banknote size={14} className="text-content-2 shrink-0 mt-0.5" strokeWidth={2} />
                        <div className="flex-1 min-w-0">
                            <Rotulo>El pago</Rotulo>
                            <p className="text-body-sm font-bold text-content-2 leading-tight">
                                {meta.cliente || 'Sin nombre'}
                            </p>
                            <p className="text-label font-black text-content-2 tabular-nums mt-0.5">
                                {formatMoney(meta.monto)}
                                {meta.forma && (
                                    <span className="text-micro font-black text-content-3 ml-1.5 uppercase tracking-widest">
                                        {meta.forma}
                                    </span>
                                )}
                            </p>
                            {/* Si ya entró o si está esperando cambia TODO lo que
                                quien decide tiene que pensar, y no se deduce de
                                ningún otro dato de la ficha. */}
                            <p className="text-micro text-content-3 mt-0.5">
                                {meta.ya_aplicado
                                    ? 'Ya aplicado en la caja'
                                    : 'Todavía sin aplicar'}
                            </p>
                            {meta.detalle && (
                                <p className="text-micro text-content-3 font-mono mt-0.5">{meta.detalle}</p>
                            )}
                        </div>
                    </div>
                </Caja>

                {renglones.length > 0 && (
                    <Caja>
                        <Rotulo>
                            {renglones.length === 1 ? 'El crédito que cubre' : `Los ${renglones.length} créditos que cubre`}
                        </Rotulo>
                        <div className="space-y-1 mt-1">
                            {renglones.map((r, i) => {
                                const devuelto = r?.decision === 'RECHAZADO';
                                const marcado = seleccion ? seleccion.has(i) : !devuelto;
                                return (
                                    <div key={`${r?.credito ?? i}`}
                                        className="flex items-start gap-2 py-1 border-b border-divider last:border-0">
                                        {onToggle && (
                                            <Checkbox checked={marcado} onChange={() => onToggle(i)}
                                                ariaLabel={`Confirmar el crédito ${r?.credito ?? i + 1}`} />
                                        )}
                                        <div className="flex-1 min-w-0">
                                            <p className={`text-label font-bold leading-tight ${devuelto ? 'text-content-3 line-through' : 'text-content-2'}`}>
                                                Crédito {r?.credito ?? '—'}
                                            </p>
                                            {r?.fecha && (
                                                <p className="text-micro text-content-3 tabular-nums">{r.fecha}</p>
                                            )}
                                            {devuelto && r?.motivo && (
                                                <p className="text-micro text-danger-text leading-snug mt-0.5">{r.motivo}</p>
                                            )}
                                        </div>
                                        <p className={`text-label font-black tabular-nums shrink-0 ${devuelto ? 'text-content-3 line-through' : 'text-content-2'}`}>
                                            {formatMoney(r?.monto)}
                                        </p>
                                        {/* Ya resuelto: se dice qué pasó con cada uno.
                                            Un renglón devuelto y uno confirmado se ven
                                            iguales sin esto, y son lo contrario. */}
                                        {resuelto && !onToggle && (
                                            <Badge variant={devuelto ? 'danger' : 'success'}>
                                                {devuelto
                                                    ? (r?.deshecho === false ? 'Falta quitarlo'
                                                        : meta.ya_aplicado ? 'Devuelto' : 'Sin cobrar')
                                                    : 'Abonado'}
                                            </Badge>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </Caja>
                )}

                {/* Qué pasa al confirmar, y son DOS cosas distintas según cuándo
                    se creó la solicitud. Desde el 2026-09-03 el cobro espera SIN
                    aplicarse, así que confirmar es abonar de verdad y dejar un
                    crédito sin marcar no devuelve nada — nunca se le quitó. Las
                    de antes (`ya_aplicado`) sí tenían el abono adentro. Decir la
                    frase equivocada manda a buscar un movimiento que no existe,
                    o peor: hace creer que el crédito ya está cobrado. */}
                {onToggle && (
                    <p className="text-micro text-content-3 leading-snug px-1">
                        {meta.ya_aplicado
                            ? 'El dinero ya entró. Si dejas un crédito sin marcar, se le devuelve '
                              + 'al cliente y su saldo vuelve a subir.'
                            : 'Todavía no se aplica. Lo que marques se abona ahora. '
                              + 'Lo que dejes sin marcar queda sin cobrar.'}
                    </p>
                )}

                <EvidenciaFotos urls={meta.comprobante_url ? [meta.comprobante_url] : null} />
            </div>
        );
    }

    return null;
};

/* ─── El detalle completo ─────────────────────────────────────────────────── */
/**
 * Todo lo que se sabe de una solicitud: su bloque de tipo, el motivo de quien la
 * pidió, la constancia de lo aplicado, la nota de quien decidió y el historial.
 *
 * `seleccion`/`onToggle` sólo se pasan cuando se está DECIDIENDO por línea; sin
 * ellos el detalle es de lectura y las líneas se ven sin casillas.
 */
/* `enCampana` (24-sep): desplegada dentro de la campana, la tarjeta de arriba
 * ya dice quién la pide, la venta —fecha, monto, documento, pago, cliente— y
 * el motivo. Acá se muestra sólo lo que falta: quién atendió, Hacienda, el
 * estado y los productos. En la bandeja y en el historial no cambia nada. */
export default function DetalleSolicitud({ req, employeesById, seleccion, onToggle, onCantidad, cantidades, enCampana = false, onPuede }) {
    const meta = (typeof req.metadata === 'object' && req.metadata) ? req.metadata : {};
    const isRejected = req.status === 'REJECTED';
    const motivoRechazo = motivoDeRechazo(req);

    const personaDelNivel = (ap) => (ap.approverId ? employeesById?.get(String(ap.approverId)) : null) ?? null;

    return (
        <div className="space-y-2.5 text-left">
            {/* Quién y cuándo, antes que el qué. */}
            {!enCampana && <BloquePersonas req={req} empleadosPorId={employeesById} />}

            <BloquePorTipo req={req} meta={meta} seleccion={seleccion} onToggle={onToggle}
                onCantidad={onCantidad} cantidades={cantidades} employeesById={employeesById}
                enCampana={enCampana} onPuede={onPuede} />

            <BloqueAplicado req={req} aplicado={meta.erp_aplicado ?? meta.erp_traslado}
                employeesById={employeesById} />

            <BloqueRecibido req={req} recibido={meta.erp_recibido} despachado={meta.erp_traslado}
                employeesById={employeesById} />

            {req.note && !enCampana && (
                <div>
                    <Rotulo>{req.type === 'CAJA_INGRESO_AUTORIZACION' ? 'Por qué no hay comprobante' : 'Motivo de quien la envió'}</Rotulo>
                    <p data-surface="card" className="text-body-sm text-content-2 p-3 leading-relaxed">{req.note}</p>
                </div>
            )}

            {/* El motivo del rechazo sale de `motivoDeRechazo`, que mira los DOS
                campos. Acá se leía sólo `approver_note`, y un traslado guarda su
                motivo en `metadata.rejection_reason` con el texto libre
                OPCIONAL: medido el 2026-08-18, 6 de los 11 rechazos no tenían
                `approver_note`, así que este bloque no se pintaba y el motivo
                —que estaba guardado— no se veía en ninguna pantalla. */}
            {motivoRechazo && (
                <div className="px-3 py-2.5 rounded-2xl bg-danger/10 border border-danger/30">
                    <p className="text-micro font-black uppercase tracking-widest text-danger mb-1">Motivo de rechazo</p>
                    {motivoRechazo.titular && (
                        <p className="text-body-sm text-danger-text font-bold leading-relaxed">{motivoRechazo.titular}</p>
                    )}
                    {/* El texto escrito a mano es la aclaración del motivo
                        elegido, no otro motivo: va debajo y con menos peso. */}
                    {motivoRechazo.detalle && (
                        <p className="text-body-sm text-danger-text font-medium leading-relaxed">{motivoRechazo.detalle}</p>
                    )}
                </div>
            )}

            {!isRejected && req.approver_note && (
                <div className="px-3 py-2.5 rounded-2xl bg-success/10 border border-success/30">
                    <p className="text-micro font-black uppercase tracking-widest text-success mb-1">Nota de quien decidió</p>
                    <p className="text-body-sm text-success-text font-medium leading-relaxed">{req.approver_note}</p>
                </div>
            )}

            {/* El historial sólo tiene algo que agregar cuando hubo MÁS de un
                nivel: con uno solo repite, palabra por palabra, la ficha de
                quien decidió que está arriba. */}
            {req.approvals?.length > 1 && (
                <div className="space-y-1.5">
                    <Rotulo>Historial</Rotulo>
                    {req.approvals.map((ap, i) => {
                        const quien = personaDelNivel(ap);
                        return (
                            <div key={i} className="flex items-start gap-2 bg-success/10 border border-success/30 rounded-2xl p-2.5">
                                {quien
                                    ? <CaraPersona persona={quien} px={28} className="mt-0.5" />
                                    : <CheckCircle2 size={12} className="text-success mt-0.5 flex-shrink-0" strokeWidth={2.5} />}
                                <div className="min-w-0">
                                    <p className="text-label font-black text-success-text">
                                        {quien ? `${shortEmployeeName(quien)}${quien.role ? ` · ${quien.role}` : ''}` : `Nivel ${ap.level}`}
                                    </p>
                                    <p className="text-micro text-content-3 mt-0.5">{fmtFechaHora(ap.approvedAt)}</p>
                                    {ap.approverNote && <p className="text-caption text-content-2 mt-0.5 italic">&ldquo;{ap.approverNote}&rdquo;</p>}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {/* Acá se mostraba el CÓDIGO de empleado de quien pidió. Se retiró
                el 2026-08-17: desde que ese código es la contraseña del carné,
                la base no se lo deja leer a nadie salvo al servicio —
                `authenticated` no tiene SELECT sobre esa columna— así que la
                línea no podía tener dato. Peor: pedirla hacía fallar la
                consulta ENTERA de las personas de la solicitud (ver
                `COLUMNAS_PERSONA` en `requestsSlice`), o sea que el precio de
                un número que nunca se pintaba lo pagaban el nombre y la cara.
                Si algún día hace falta ubicar a alguien en su legajo, el camino
                es su ficha de personal, no esta pantalla. */}
        </div>
    );
}
