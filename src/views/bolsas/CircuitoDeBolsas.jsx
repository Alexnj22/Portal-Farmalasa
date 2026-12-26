import React, { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import {
    AlertTriangle, Banknote, CalendarDays, CheckCircle2, ChevronDown, ChevronUp, HandCoins,
    Image as ImageIcon, Inbox, Landmark, Package, Printer, RefreshCw, Scale, Send, ShieldCheck,
} from 'lucide-react';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import Checkbox from '../../components/common/Checkbox';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import OjoDeTarjeta from '../../components/common/OjoDeTarjeta';
import Notice from '../../components/common/Notice';
import PortalInput from '../../components/common/PortalInput';
import FileField from '../../components/common/FileField';
import ConfirmModal from '../../components/common/ConfirmModal';
import { EmptyState, LoadingState } from '../../components/common/StateViews';
import {
    confirmarConteo, desmarcarConteoBolsa, fetchBolsas, fetchBolsasConDiferencia,
    fetchConteos, fetchInvariante, fetchPersonasDeBolsas, fetchPorDepositar, fetchSaldos,
    marcarConteoBolsa,
    recibirBolsas, resolverDiferenciaBolsa, subirComprobante,
} from '@nucleo/data/bolsas';
import { clickable } from '@nucleo/utils/clickable';
import { getSignedFileUrl } from '@nucleo/utils/storageFiles';
import { tokenMatch } from '@nucleo/utils/searchUtils';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { useAuth } from '@nucleo/context/AuthContext';
import useCerrarBolsa from '@nucleo/hooks/useCerrarBolsa';
import { useNowTick } from '@nucleo/hooks/useNowTick';
import { useRefrescoEnVivo } from '@nucleo/hooks/useRefrescoEnVivo';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { rangoDeDias } from './etapas';
import { DIAS_DE_ALARMA_BOLSA, laMasVieja, rotuloDeCaja } from '@nucleo/utils/bolsasTexto';
import { useToastStore } from '@nucleo/store/toastStore';
import { diferenciaDeBolsa, saldoDeBolsa, rotuloDeVia } from '@nucleo/utils/bolsasReparto';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { hora12, fechaHora12 } from '@nucleo/utils/hora';
import { diasEntre, fechaTexto, hoySV } from '@nucleo/utils/fecha';

import TituloDeSeccion from '../../components/common/TituloDeSeccion';
/* El detalle se baja al ABRIR una bolsa, no al entrar a la pestaña: arrastra el
 * motor de impresion y el visor de archivos firmados, y la lista se ve entera
 * sin tocar nada. Mismo criterio que `CorteDetalleModal` en la baldosa del
 * Inicio, y lo obliga el gate de bundle: importado de forma estática, la vista
 * pasaba de 72 a 75 kB y su tope es 72. */
const DetalleDeBolsa = lazy(() => import('../../components/bolsas/DetalleDeBolsa'));

const EntregaDeBolsas = lazy(() => import('../../components/bolsas/EntregaDeBolsas'));

/* Y el depósito al banco: sólo hace falta al cerrar el día, después de haber
 * confirmado un conteo. */
const DepositoAlBanco = lazy(() => import('../../components/bolsas/DepositoAlBanco'));

/* Y el archivo de los depósitos: arrastra `DataTable`, y sólo se mira cuando
 * alguien va a cuadrar contra el banco. */
const DepositosAlBanco = lazy(() => import('../../components/bolsas/DepositosAlBanco'));

/* Y el archivo de los conteos: la misma `DataTable`, así que comparten chunk en
 * cuanto se abre cualquiera de los dos. */
const ConteosDeBolsas = lazy(() => import('../../components/bolsas/ConteosDeBolsas'));
// «Todas» carga su propia consulta (por fecha del corte, todos los estados).
const TodasLasBolsas = lazy(() => import('./TodasLasBolsas'));

/* El editor de la foto se baja al ELEGIR el archivo, no al abrir la pantalla:
 * la enorme mayoría de los conteos no adjunta nada. Es el mismo canónico y el
 * mismo motivo que en `SalidaDeBolsa`. */
const EditorDeDocumento = lazy(() => import('../../components/common/EditorDeDocumento'));

/* Y la foto ampliada del respaldo: sólo al apretar «Ver el respaldo», que de
 * todos modos espera a firmar la dirección (2026-10-24). */
const PhotoLightbox = lazy(() => import('../../components/common/PhotoLightbox'));

/**
 * El proceso entero de una bolsa de efectivo, una etapa por vez.
 *
 * Pedido del usuario (2026-08-15): «el widget es para acceder fácil, pero debe
 * haber una vista donde se haga todo el proceso, donde cuando se cuente el
 * dinero en admin se ponga que todo bien». Esto es esa vista. Vivió como
 * pestaña de Cortes de caja hasta el 2026-08-24, y hoy es su propio módulo —
 * el porqué está en `BolsasView`.
 *
 * ── Las etapas eran cuatro bloques apilados; hoy son PESTAÑAS ───────────────
 * «me estoy perdiendo en los pasos, al tener tantos, me pierdo y no sé dónde
 * está qué» (usuario, 2026-08-24).
 *
 * Hasta ese día las cuatro etapas se dibujaban una debajo de la otra, en el
 * orden en que pasan las cosas, con el argumento de que verlas en fila explica
 * el circuito sin que nadie lo enseñe. El argumento era bueno y el resultado
 * fue otro: con los dos avisos de arriba, las diferencias sin resolver, las
 * cuatro etapas y el archivo de depósitos, la pantalla llegó a OCHO bloques
 * apilados —tres de ellos plegados— y encontrar algo pasó a ser scrollear y
 * abrir. Un diseño que hay que recorrer entero para saber qué hay no explica
 * nada: esconde.
 *
 * La etapa activa vive en la DIRECCIÓN (`usePestanaEnUrl`, en `BolsasView`) y
 * el precio de esconder las otras tres lo paga el CONTADOR de cada píldora:
 * la fila dice «En la sala 3 · Esperando 0 · Por contar 5 · Finalizadas 12»
 * sin abrir ninguna. Sin ese número la separación sería justamente el defecto
 * que este circuito no puede tener —una bolsa trabada seis días detrás de una
 * pestaña que nadie abre—, y por eso el contador se construyó ANTES de partir
 * la pantalla, no después.
 *
 * Y por eso el buscador filtra las CUATRO etapas y no sólo la abierta: al
 * escribir un folio, los contadores dicen en qué pestaña cayó. Ésa es la otra
 * mitad de «no sé dónde está qué» — la primera es cuánto trabajo hay en cada
 * paso, la segunda es dónde quedó ESTA bolsa.
 *
 * ── Y las tres firmas son de tres personas ──────────────────────────────────
 * La sala entrega, administración acusa recibo, administración cuenta. El
 * servidor rechaza que quien entregó firme la recepción — dos confirmaciones de
 * la misma persona no son un control, son dos clics.
 *
 * ── El período recorta TODO, y lo que esconde lo dice ───────────────────────
 * Hasta el 2026-08-20 las tres etapas pendientes lo ignoraban: la idea era que
 * una bolsa de seis días es justamente la que hay que ver. El efecto real fue
 * otro — mover las fechas no cambiaba nada en pantalla, y el usuario lo reportó
 * dos veces («no tiene sentido que el filtro de fecha sea hoy», y después «al
 * moverme entre fechas, aún así me muestra siempre las pendientes»). Un filtro
 * que no filtra enseña a desconfiar del que sí.
 *
 * Hoy recorta las cuatro etapas, y lo que el rango deja afuera sale en un aviso
 * con un botón que estira el período hasta la pendiente más vieja. Esconder una
 * bolsa pendiente sólo es aceptable si la pantalla dice que la escondió.
 *
 * ── Las acciones viven en la píldora, y son las de la ETAPA abierta ─────────
 * «los botones de sacar dinero, entregar dinero, deben estar en el filterpill»
 * (usuario, 2026-08-17). Es §17 al pie de la letra: `FilterBar` lleva los
 * filtros de la vista **y sus acciones**. Estaban colgados de la etapa «En la
 * sala», que además las escondía al hacer scroll. De esos dos hoy queda uno:
 * sacar dinero se mudó entero a Efectivo el 3-sep (ver el comentario de
 * `acciones`).
 *
 * La píldora la dibuja `BolsasView` —una por vista—, así que este motor las
 * PUBLICA por `onAcciones` y sigue siendo dueño de sus diálogos. Al revés (que
 * el padre supiera cuántas bolsas hay en la sala para poder deshabilitarlas)
 * habría que cargar las bolsas dos veces.
 *
 * Cambian con la pestaña porque el trabajo cambia con la pestaña: en la sala se
 * saca y se entrega, en «Finalizadas» se deposita al banco. Una píldora con las
 * cuatro acciones de las cuatro etapas ofrecería en cada pantalla tres botones
 * que no son de ahí.
 *
 * ── Y los montos, detrás de `bolsas_ver_montos` ─────────────────────────────
 * «los totales de dinero no los deben ver los dependientes, solo quien tenga
 * permisos» (mismo día). Mismo canon que `facturacion_ver_montos`. Sin el
 * permiso la pantalla dice cuántas bolsas, de qué día y con qué folio —todo lo
 * que hace falta para moverlas— y ni una cifra.
 */

const fechaCorta = (f) => (f ? fechaTexto(f, {
    day: 'numeric', month: 'short' }) : '');
const selloDeTiempo = (iso) => (iso ? fechaHora12(iso, { day: '2-digit', month: 'short' }) : '');
// Las iniciales de respaldo las resuelve `AvatarConEstado` con
// `shortEmployeeName`, el mismo respaldo del resto del portal.
const fechaLarga = (f) => (f ? fechaTexto(f, {
    day: 'numeric', month: 'long' }) : '');
const diasDesde = (f) => Math.max(0, diasEntre(f, hoySV()));

// El umbral es del núcleo: la app pinta la misma alarma.
const DIAS_DE_ALARMA = DIAS_DE_ALARMA_BOLSA;


/* ── El día SIEMPRE dice su fecha ───────────────────────────────────────────
 *
 * «que salga siempre la fecha, no ayer. para hoy que ponga en subtexto la
 * fecha» (usuario, 2026-08-26).
 *
 * «Ayer» era cierto el día que se escribió y falso cualquier otro. Quien cuenta
 * el dinero lo hace con el sobre en la mano, y el sobre dice una FECHA: leer
 * «Ayer» en la pantalla obliga a una resta mental para saber si es ese sobre o
 * el otro. Y la palabra se pudre sola — la pantalla queda abierta cruzando la
 * medianoche y sigue diciendo «Ayer» sobre el día de antes de ayer, sin que
 * nada falle ni nadie se entere.
 *
 * «Hoy» se queda porque no COMPITE con la fecha: se dice además de ella, con la
 * fecha de subtexto. Es el único rótulo relativo que no puede envejecer mal, y
 * es el que contesta la pregunta que sí se hace («¿esto es de la tanda de hoy?»).
 *
 * Es el MISMO rótulo que usa el diálogo de entrega — dos formas distintas de
 * nombrar el mismo día en dos pantallas del mismo circuito obligan a traducir
 * mentalmente. */
const esHoy = (fecha) => fecha === hoySV();
const rotularDia = (fecha) => (esHoy(fecha) ? 'Hoy' : fechaCorta(fecha));
const subrotuloDia = (fecha) => (esHoy(fecha) ? fechaCorta(fecha) : null);

/* ── Qué se ve plegado dentro de «Finalizadas», y por qué se recuerda ───────
 *
 * «que las secciones sean plegables, asi solo se ve lo que mas interesa. por
 * ejemplo contadas no lo necesito ver» (usuario, 2026-08-24).
 *
 * Ese pedido lo cumplían los chevrones cuando las cuatro etapas vivían
 * apiladas. Desde que son pestañas lo cumple la pestaña —abrir una es cerrar
 * las otras tres— y lo único que sigue compartiendo pantalla con otra cosa es
 * lo que hay dentro de «Finalizadas»: el archivo de bolsas contadas y el
 * archivo de depósitos al banco.
 *
 * Ahí el plegado sigue valiendo, y con un cambio: **«Contadas» ya no arranca
 * cerrada**. Antes lo hacía porque nadie entraba a la pantalla a mirar el
 * archivo; ahora, quien abre la pestaña «Finalizadas» entró a eso. Los
 * depósitos sí siguen cerrados: son la otra pregunta, la de cuadrar contra el
 * banco, y sólo se abre cuando toca.
 *
 * Se guarda en el navegador y NO en la dirección, a diferencia de la pestaña
 * activa (`usePestanaEnUrl`). Son dos cosas distintas: la pestaña es a dónde
 * fuiste —se comparte con un enlace y se pierde al recargar—, y esto es cómo te
 * gusta ver la pantalla, que es de esta persona y de este equipo. Pegarlo a la
 * URL obligaría a que un enlace compartido impusiera el gusto de quien lo mandó.
 *
 * Cada lectura y cada escritura va en `try`: en una ventana privada, o con el
 * navegador configurado para bloquear datos de sitio, el acceso LANZA — y una
 * pantalla de dinero no se puede quedar en blanco por una preferencia.
 */
/* La clave cambió de nombre al entrar «Conteos» (2026-08-26). No es un detalle:
 * el default nuevo —«Contadas» cerrada— sólo lo estrena quien no tiene todavía
 * una preferencia guardada, y todo el que ya usó la pantalla la tiene. Con la
 * clave vieja, el cambio no lo habría visto justamente quien lo pidió. */
const CLAVE_PLEGADO = 'bolsas:etapas-cerradas-v2';

/* «Contadas» pasa a arrancar CERRADA, y es la mitad del pedido de estructura:
 * «el filtro no puede ser por conteos? así como los depósitos de banco? así se
 * ve más ordenado y más estructurado todo» (usuario, 2026-08-26).
 *
 * Lo que se abre primero ahora es «Conteos» —una fila por tanda firmada, con su
 * cuadre y sus firmas—, y la lista de las 122 bolsas de a una pasa a ser el
 * detalle, que es el orden en que se pregunta: primero «¿qué se contó?» y sólo
 * después «¿cuál de todas?». Dejar las dos abiertas habría agregado una lista
 * sin sacar la otra, que es lo contrario de ordenar. */
const CERRADAS_LA_PRIMERA_VEZ = ['contadas', 'depositos'];

function usePlegado() {
    const [cerradas, setCerradas] = useState(() => {
        try {
            const guardado = localStorage.getItem(CLAVE_PLEGADO);
            if (guardado) return new Set(JSON.parse(guardado));
        } catch { /* sin almacenamiento: se usa el default y no se guarda */ }
        return new Set(CERRADAS_LA_PRIMERA_VEZ);
    });

    const guardar = (n) => {
        try { localStorage.setItem(CLAVE_PLEGADO, JSON.stringify([...n])); } catch { /* ídem */ }
        return n;
    };

    const alternar = useCallback((clave) => setCerradas((s) => {
        const n = new Set(s);
        if (n.has(clave)) n.delete(clave); else n.add(clave);
        return guardar(n);
    }), []);

    /* Ya no hay «abrir a la fuerza»: lo usaba la recepción para que las bolsas
     * que acababan de pasar a «Por contar» no aterrizaran dentro de una sección
     * cerrada, y eso hoy lo resuelve el cambio de pestaña. */
    return { cerradas, alternar };
}

// Una sola referencia vacía: devolver `[]` en cada render haría que el carril de
// la vista se creyera cambiado siempre.
const VACIO = [];

// `monto_inicial` es lo que se guardó; el SALDO es lo que debe haber en billetes
// hoy. Desde que se puede sacar dinero de una bolsa, sumar lo guardado sería
// decir que hay plata que ya no está — y eso es justo lo que hacía el
// `?? b.monto_inicial` que esta línea tenía hasta el 2026-09-03. Ahora sale del
// canónico: ver `saldoDeBolsa`, que explica por qué lo desconocido vale cero.
const saldoDe = saldoDeBolsa;
const suma = (lista) => lista.reduce((a, b) => a + saldoDe(b), 0);
/* El conteo contra el que se mide, en las DOS ventanas donde existe: la tanda
 * ya firmada (`contado`) y la que se está contando (`conteo_marcado`). Al
 * confirmar, `conteo_marcado` se vacía y `contado` toma su valor, así que nunca
 * hay dos a la vez y el `??` no elige entre números que compitan. */
const diferenciaDe = diferenciaDeBolsa;   // núcleo (`bolsasReparto`), la misma de la app

/**
 * Una bolsa, con lo que hay que saber de ella en cualquier etapa.
 *
 * ── La cifra es lo primero que se lee ──────────────────────────────────────
 * «los montos los veo pequenos, mejorala ux, que sea mas moderno, con la
 * informacion mas a la vista» (usuario, 2026-08-26).
 *
 * Estaba en `text-label` —11px, el MISMO tamaño que el folio— arrimada a la
 * esquina, y encima repetida abajo por el pie («Debe haber $180.57»). O sea que
 * el número contra el que se cuenta el dinero, que es la razón de ser de esta
 * pantalla, era el texto más chico de la tarjeta y estaba dos veces.
 *
 * Ahora es `text-title` —20px, casi el doble— con su rótulo arriba en
 * versalitas, y es lo único grande de la tarjeta. El pie dejó de repetirla, así
 * que la tarjeta además quedó MÁS corta que antes: los botones subieron al
 * renglón de la gente en vez de ocupar uno propio.
 *
 * El rótulo lo pone la etapa (`rotuloMonto`) porque el mismo número significa
 * cosas distintas según dónde esté: en la sala es lo que hay guardado, en «Por
 * contar» es contra lo que se cuenta, y en el archivo es lo que debía haber.
 * Sin rótulo, una cifra grande y sola invita a leerla como «lo contado».
 *
 * La sala dejó de ir junto al folio, y se pasa sólo donde hace falta. Dentro de
 * una etapa el encabezado del grupo la dice siempre —y el folio empieza con sus
 * iniciales—, así que ahí era la tercera vez en la misma pantalla; ese lugar es
 * el que le dejó sitio al folio para crecer. En «Diferencias por resolver», que
 * es una lista suelta sin encabezado de sala, sí se pasa, y va al renglón de
 * contexto con la fecha y la caja, que es donde vive lo demás que ubica.
 */
function Bolsa({ bolsa, sala, rotuloMonto = 'En la bolsa', personas, seleccionada, onSeleccionar, children, alarma, onAbrir, verMontos }) {
    const dias = diasDesde(bolsa.fecha);
    /* ── Quién, y QUÉ hizo ──────────────────────────────────────────────────
     * Era una cadena de `||` sobre cuatro columnas que pintaba una cara sin
     * decir de qué. Mientras el circuito entero lo hacía una persona daba
     * igual; desde que recibir, contar y depositar los pueden hacer tres,
     * miente:
     *
     *   «yo lo puedo recibir, pero no conté yo ni deposité yo»
     *   (usuario, 2026-08-26)
     *
     * Y `conteo_marcado_por` —quien acaba de contarla, que es el dato más
     * fresco que tiene la bolsa— ni siquiera estaba en la cadena: una bolsa
     * contada por otro seguía mostrando al que la recibió.
     *
     * Ahora sale el ÚLTIMO acto y va con su verbo. Un nombre solo no dice
     * nada; «Contó Carlos» sobre una bolsa que uno recibió es exactamente la
     * distinción que se pidió. */
    const firma = ((f) => f('Contó', bolsa.conteo_marcado_por) || f('Contó', bolsa.contado_por)
        || f('Recibió', bolsa.recibida_por) || f('Entregó', bolsa.entregada_por)
        || f('Guardó', bolsa.cerrada_por)
    )((verbo, id) => (id && personas.get(id) ? { verbo, quien: personas.get(id) } : null));
    const quien = firma?.quien;
    const vales = Number(bolsa.vales || 0);
    // El renglón de abajo no se dibuja vacío: sin etiquetas, sin firma y sin
    // pie sería una caja de altura cero que igual se cobra su `gap`.
    const hayMeta = vales > 0 || (alarma && dias >= DIAS_DE_ALARMA)
        || (!bolsa.etiqueta_impresa_at && bolsa.estado === 'ABIERTA') || quien || children;
    return (
        <div data-surface="card" className="flex flex-col gap-2 p-3 group"
            {...(onAbrir ? clickable(() => onAbrir(bolsa), { label: `Ver el detalle de la bolsa ${bolsa.folio}` }) : {})}>
            <div className="flex items-start gap-2">
                {/* `Checkbox` y no la casilla nativa: la nativa se pinta con el
                    color del sistema operativo e ignora los cuatro temas
                    (DESIGN.md §15.4, «reemplaza a `<input type="checkbox">`
                    siempre»). Frena el clic porque la tarjeta entera abre el
                    detalle. */}
                {onSeleccionar && (
                    <span className="mt-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                            size="sm"
                            checked={seleccionada}
                            onChange={() => onSeleccionar(bolsa.id)}
                            aria-label={`Elegir la bolsa ${bolsa.folio}`}
                        />
                    </span>
                )}
                <div className="min-w-0 flex-1">
                    <div className="text-body-lg font-black text-content truncate">{bolsa.folio}</div>
                    <div className="text-caption text-content-3 truncate tabular-nums">
                        {sala ? `${sala} · ` : ''}
                        Corte del {fechaCorta(bolsa.fecha)} · {hora12(bolsa.hora)}
                        {bolsa.caja ? ` · ${rotuloDeCaja(bolsa.caja)}` : ''}
                    </div>
                </div>
                {/* La cifra es el SALDO: lo que debe haber en billetes hoy.
                    Cuando salió dinero, lo guardado va abajo —si sólo se
                    mostrara el monto inicial, la pantalla prometería plata que
                    ya no está adentro—. Sin `bolsas_ver_montos` no hay cifra ni
                    rótulo: queda el ojo, que es lo que dice que la tarjeta se
                    abre. El ojo va arriba a la derecha como en todas
                    (`OjoDeTarjeta`), o sea a la altura del rótulo. */}
                <div className="flex items-start gap-1.5 shrink-0">
                    {verMontos && (
                        <div className="text-right">
                            <div className="text-micro font-black uppercase tracking-widest text-content-3 whitespace-nowrap">
                                {rotuloMonto}
                            </div>
                            <div className="text-title font-black tabular-nums text-content leading-none mt-1">
                                {formatMoney(saldoDe(bolsa))}
                            </div>
                            {vales > 0 && (
                                <div className="text-caption text-content-3 tabular-nums mt-1 whitespace-nowrap">
                                    de {formatMoney(bolsa.monto_inicial)} guardados
                                </div>
                            )}
                        </div>
                    )}
                    {onAbrir && <OjoDeTarjeta size={14} className="mt-0.5" />}
                </div>
            </div>

            {hayMeta && (
            <div className="flex items-center gap-x-2 gap-y-1.5 flex-wrap">
                {vales > 0 && (
                    <Badge variant="info" size="sm">
                        {bolsa.salidas} {Number(bolsa.salidas) === 1 ? 'vale' : 'vales'}
                        {verMontos ? ` · ${formatMoney(bolsa.vales)}` : ''}
                    </Badge>
                )}
                {alarma && dias >= DIAS_DE_ALARMA && (
                    <Badge variant="danger" size="sm" dot>{dias} días en la sucursal</Badge>
                )}
                {!bolsa.etiqueta_impresa_at && bolsa.estado === 'ABIERTA' && (
                    <Badge variant="warning" size="sm">Sin etiqueta</Badge>
                )}
                {quien && (
                    <span className="flex items-center gap-1.5 min-w-0">
                        <AvatarConEstado emp={quien} px={20} marco="" />
                        <span className="text-caption text-content-3 truncate">
                            {firma.verbo} {shortEmployeeName(quien)}
                        </span>
                    </span>
                )}
                {/* Frena el clic: la tarjeta abre el detalle, y un boton de
                    adentro no puede abrirlo ademas de hacer lo suyo. */}
                {children && (
                    <span className="contents" onClick={(e) => e.stopPropagation()}>{children}</span>
                )}
            </div>
            )}
        </div>
    );
}

/** El conteo de UNA bolsa: cuadra de un toque, o se escribe lo que se contó. */
/* Acá NO va ninguna cifra que la tarjeta ya diga.
 *
 * Este pie repetía «Debe haber $180.57 · 1 vale por $400.00 adentro» debajo de
 * una tarjeta que mostraba $180.57 arriba a la derecha y el vale como etiqueta.
 * Se escribió porque la cifra de la tarjeta era chiquita y estaba sola, o sea
 * que el arreglo fue decir el mismo número otra vez en vez de agrandarlo. Hoy
 * la tarjeta lo dice a 20px, con su rótulo y con lo guardado debajo, así que el
 * pie se queda con lo único que es suyo: los dos botones.
 *
 * Ganancia que no se ve al leerlo: sin ese texto los botones entran en el
 * renglón de las etiquetas y la gente, y la tarjeta pierde un renglón entero
 * —treinta bolsas, treinta renglones menos de scroll—.
 *
 * Ya contada, el pie dice el VEREDICTO. Y el monto contado sólo cuando NO
 * cuadra: si cuadró, «se contaron $703.11» repite palabra por palabra la cifra
 * grande de arriba, que es de dónde salía el problema.
 *
 * Va detrás de `bolsas_ver_montos` como toda cifra de esta pantalla. Jefe/a de
 * Compras cuenta dinero y no ve montos: es una decisión vieja del usuario, no un
 * descuido, y esto no la cambia. */
function Conteo({ bolsa, ocupado, ocupadoDesmarcar, ocupadoResolver,
    onContar, onDesmarcar, onResolver, puedeResolver, verMontos, salaId, userId }) {
    const [abierto, setAbierto] = useState(false);
    const [resolviendo, setResolviendo] = useState(false);
    const [porRecontar, setPorRecontar] = useState(false);
    const [valor, setValor] = useState('');

    /* Lo escrito, ya interpretado. Se calcula en el render y no al guardar
     * porque la DIFERENCIA se muestra mientras se escribe: quien cuenta ve
     * «Faltan $400.00» antes de apretar nada, que es cuando todavía puede
     * recontar. Antes el número se anotaba a ciegas y la diferencia recién
     * aparecía después, con la bolsa ya marcada. */
    const n = Number(String(valor).replace(',', '.'));
    const valido = valor !== '' && Number.isFinite(n) && n >= 0;
    const dif = valido ? Math.round((n - saldoDe(bolsa)) * 100) / 100 : null;
    const cuadraLoEscrito = dif !== null && Math.abs(dif) < 0.01;

    /* ── Contar CERO sobre una bolsa que tenía dinero ───────────────────────
     *
     * Casi nunca es un conteo: es un retiro que no se registró. Medido en la
     * auditoría del 2026-08-26 — una bolsa entera de $1,044.66 anotada en $0.00
     * y saldada con «Retiró Don Rutilio la totalidad del corte», sin foto. Once
     * más de la misma familia dicen «se entregaron $X en concepto de remesas»:
     * efectivo que salió por fuera y se explicó al contar, hasta una semana
     * después.
     *
     * El circuito ya tiene el camino correcto —Efectivo → «Sacar efectivo», que
     * baja el saldo esperado y deja su vale—. Si se usa, esas bolsas CUADRAN: no
     * hay diferencia que justificar porque lo esperado ya es menos.
     *
     * Pregunta una vez y NO bloquea. Un candado acá se saltea escribiendo un
     * centavo, y de paso rompe el caso legítimo —la bolsa que de verdad vino
     * vacía—; lo que hace falta es que quien cuenta se acuerde de que existe la
     * otra puerta, en el momento en que la tiene delante. Ver
     * [[feedback_una_verificacion_que_traba_la_accion_no_se_hace]].
     *
     * El aviso NO dice el monto: sin `bolsas_ver_montos` sería revelar por la
     * puerta de atrás la cifra que el permiso esconde. */
    const [confirmandoCero, setConfirmandoCero] = useState(false);
    const cuentaCeroConSaldo = valido && n === 0 && saldoDe(bolsa) >= 0.01;

    const cerrar = () => { setAbierto(false); setValor(''); setConfirmandoCero(false); };
    // Se cierra cuando la base CONTESTA bien: si rechaza («lo que debe haber
    // cambió…»), el monto escrito se queda en el campo para corregirlo.
    const guardar = async () => {
        if (!valido || ocupado) return;
        if (cuentaCeroConSaldo && !confirmandoCero) { setConfirmandoCero(true); return; }
        const ok = await onContar(bolsa, n);
        if (ok !== false) cerrar();
    };

    /* Enter anota, Escape cancela (usuario, 2026-08-26: «mejora el input, que al
     * dar enter se guarde»). Contar treinta bolsas con el teclado numérico y
     * tener que soltarlo para buscar el botón es la fricción que hace que se
     * cuente en papel y se transcriba después.
     *
     * `preventDefault` en Enter porque el campo puede estar dentro de un
     * formulario y un Enter suelto lo enviaría. */
    const alTeclear = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); guardar(); }
        else if (e.key === 'Escape') { e.preventDefault(); cerrar(); }
    };

    /* ── Ya contada, pero todavía no cerrada ────────────────────────────────
     * La bolsa se queda acá con su monto escrito hasta que se confirme la tanda.
     * Se muestra el resultado —cuadró, o cuánto faltó/sobró— y el camino de
     * vuelta: mientras el conteo no esté confirmado, contar de nuevo es gratis.
     * Ése es justamente el punto de haberlo separado en dos pasos. */
    /* ── Ya contada, todavía sin confirmar ──────────────────────────────────
     * Y desde el 2026-08-26 también se puede SALDAR desde acá: «que permita
     * hacerlo también antes de confirmar, así mientras se cuenta posiblemente
     * se resuelve» (usuario).
     *
     * Antes la causa había que anotarla una pestaña más allá y un paso después,
     * con la tanda ya firmada. Quien cuenta encuentra la causa EN EL MOMENTO
     * —el vale que estaba suelto, el cambio de la otra caja—, y hacerla esperar
     * es cómo se pierde.
     *
     * Y es SEGURO, que era la objeción: `confirmar_conteo` recalcula la
     * diferencia contra el saldo del momento, pero las tres funciones que mueven
     * el saldo exigen `estado = 'ABIERTA'` — una bolsa que ya está en
     * administración lo tiene congelado. Lo único que puede cambiarla es volver
     * a contar, y por eso `desmarcar_conteo_bolsa` borra la causa anotada. */
    if (bolsa.conteo_marcado != null) {
        const dif = Math.round((Number(bolsa.conteo_marcado) - saldoDe(bolsa)) * 100) / 100;
        const cuadra = Math.abs(dif) < 0.01;
        const resuelta = !!bolsa.dif_at;
        return (
            <>
                {cuadra
                    ? <Badge variant="success" size="sm" icon={CheckCircle2}>Cuadró</Badge>
                    : (
                        // `whitespace-nowrap`: una cifra no se separa de su rótulo
                        // ni de su signo. «mira el de diferencia, sale cortado»
                        // (usuario, 2026-08-26) — dentro de la píldora el «−» se
                        // iba a un renglón y el monto al de abajo, y se leía como
                        // dos cosas. Va acá y no en `Badge`: hay píldoras del
                        // portal con frases enteras adentro que SÍ deben envolver.
                        <Badge variant={dif < 0 ? 'danger' : 'warning'} size="sm" dot
                            className="whitespace-nowrap">
                            {`${dif < 0 ? 'Faltó' : 'Sobró'}${verMontos ? ` ${formatMoney(Math.abs(dif))}` : ''}`}
                        </Badge>
                    )}
                {!cuadra && verMontos && (
                    <span className="text-caption text-content-2 tabular-nums">
                        Se contaron <b className="text-content">{formatMoney(bolsa.conteo_marcado)}</b>
                    </span>
                )}
                {resuelta && <Badge variant="neutral" size="sm">{rotuloDeVia(bolsa.dif_via)}</Badge>}
                <div className="flex items-center justify-end gap-1.5 shrink-0 ml-auto">
                    {!cuadra && !resuelta && puedeResolver && !resolviendo && (
                        <Button variant="secondary" size="sm" icon={Scale}
                            onClick={() => setResolviendo(true)}>
                            Anotar la causa
                        </Button>
                    )}
                    {/* Volver a contar BORRA lo anotado, y por eso PREGUNTA
                        («al dar en contar de nuevo, que de una confirmación,
                        diciendo que se borrará el monto confirmado»). No es un
                        botón peligroso por el estado —contar de nuevo es gratis
                        a propósito— sino por lo que se lleva puesto: el monto
                        contado y, desde que la causa se puede anotar acá, también
                        la causa y su foto. Nada de eso se recupera. */}
                    <Button variant="ghost" size="sm" loading={ocupadoDesmarcar}
                        onClick={() => setPorRecontar(true)}>
                        Contar de nuevo
                    </Button>
                </div>
                <ConfirmModal
                    isOpen={porRecontar}
                    onClose={() => setPorRecontar(false)}
                    onConfirm={() => { setPorRecontar(false); setResolviendo(false); onDesmarcar(bolsa); }}
                    title={`¿Volver a contar ${bolsa.folio}?`}
                    message={[
                        verMontos
                            ? `Se borra el conteo de ${formatMoney(bolsa.conteo_marcado)} y la bolsa vuelve a quedar sin contar.`
                            : 'Se borra el conteo y la bolsa vuelve a quedar sin contar.',
                        resuelta ? 'También se borra la causa anotada y su foto de respaldo.' : '',
                    ].filter(Boolean).join(' ')}
                    confirmText="Volver a contar"
                    cancelText="Dejarlo como está"
                    isProcessing={ocupadoDesmarcar}
                />
                {resuelta && (bolsa.dif_causa || bolsa.dif_foto_url) && (
                    <span className="flex items-center gap-2 w-full min-w-0">
                        {bolsa.dif_causa && (
                            <span className="text-caption text-content-3 truncate">{bolsa.dif_causa}</span>
                        )}
                        <VerRespaldo url={bolsa.dif_foto_url} />
                    </span>
                )}
                {!cuadra && !resuelta && resolviendo && (
                    <Resolver bolsa={bolsa} ocupado={ocupadoResolver} onResolver={onResolver}
                        onCancelar={() => setResolviendo(false)}
                        salaId={salaId} userId={userId} />
                )}
            </>
        );
    }

    if (!abierto) {
        return (
            <div className="flex items-center justify-end gap-1.5 shrink-0 ml-auto">
                <Button variant="secondary" size="sm" icon={Scale} onClick={() => setAbierto(true)}>
                    No cuadra
                </Button>
                {/* El camino de un toque es el que va a usarse en casi todas, así
                    que es el botón primario y manda el monto que la pantalla
                    mostró — el servidor lo recalcula y rechaza si cambió.

                    Y ese monto es el SALDO, nunca `monto_inicial`. Mandaba el
                    inicial, y en una bolsa con vales adentro los dos no son lo
                    mismo: «Cuadra» escribía como contado el dinero que se
                    guardó, contra un esperado que ya tenía restado lo que
                    salió. O sea que apretar el botón que dice que todo está
                    bien registraba un SOBRANTE del tamaño de los vales, y
                    disparaba el aviso «Sobró dinero en una bolsa» a la sala.
                    Medido el 2026-08-24: S3-1086 va a contarse con $625.48
                    guardados y $31.67 adentro — el botón habría inventado
                    $593.81 de sobrante. */}
                <Button variant="primary" size="sm" icon={CheckCircle2} loading={ocupado}
                    onClick={() => onContar(bolsa, saldoDe(bolsa))}>
                    Cuadra
                </Button>
            </div>
        );
    }

    return (
        <div className="flex items-center gap-2 flex-wrap w-full">
            {/* El «(debía haber $650.25)» se fue: la tarjeta lo dice arriba a
                20px con su rótulo. Repetirlo al lado del campo era la misma
                cifra tres veces en la misma tarjeta. */}
            <span className="text-caption text-content-2 shrink-0">Se contaron</span>
            <PortalInput
                compact
                autoFocus
                prefix="$"
                name={`contado-${bolsa.id}`}
                aria-label={`Cuánto se contó en la bolsa ${bolsa.folio}`}
                inputMode="decimal" maskType="DECIMAL"
                value={valor}
                onChange={(e) => { setValor(e.target.value); setConfirmandoCero(false); }}
                onKeyDown={alTeclear}
                /* Sin `bolsas_ver_montos` el marcador de posición NO puede ser
                   lo que debe haber: sería decir la cifra que el permiso
                   esconde, en el único sitio donde nadie la buscaría. */
                placeholder={verMontos ? String(saldoDe(bolsa)) : '0.00'}
                className="w-32"
                inputClassName="tabular-nums"
            />
            {/* La diferencia mientras se escribe. Va detrás del permiso por lo
                mismo que el marcador: «Faltan $400.00» dice cuánto debía haber
                con una resta. */}
            {verMontos && dif !== null && (
                cuadraLoEscrito
                    ? <Badge variant="success" size="sm" icon={CheckCircle2}>Cuadra</Badge>
                    : (
                        <Badge variant={dif < 0 ? 'danger' : 'warning'} size="sm" dot
                            className="whitespace-nowrap">
                            {`${dif < 0 ? 'Faltan' : 'Sobran'} ${formatMoney(Math.abs(dif))}`}
                        </Badge>
                    )
            )}
            <div className="flex items-center gap-1.5 ml-auto">
                <Button variant="ghost" size="sm" onClick={cerrar}>
                    Cancelar
                </Button>
                <Button variant={confirmandoCero ? 'secondary' : 'primary'} size="sm"
                    loading={ocupado} disabled={!valido} onClick={guardar}>
                    {confirmandoCero ? 'Sí, vino vacía' : 'Anotar'}
                </Button>
            </div>

            {confirmandoCero && (
                <Notice variant="warning" icon={AlertTriangle} bloque className="w-full">
                    <span className="font-bold">Anotar cero dice que la bolsa vino vacía</span>
                    <span className="block mt-1 font-normal text-content-2">
                        Si alguien sacó ese efectivo, regístralo en Efectivo → «Sacar efectivo»
                        con su vale. Así el conteo cuadra. Si lo anotas aquí, queda una
                        diferencia que hay que explicar.
                    </span>
                </Notice>
            )}
        </div>
    );
}

/**
 * Ver la foto de respaldo de una diferencia.
 *
 * El bucket es PRIVADO y lo que se guarda es la URL en formato público, que
 * sirve de identificador y NO para mirar (regla 10 de CLAUDE.md: la firmada
 * expira, así que no se puede guardar). Por eso el botón firma en el momento —
 * no es un `<a href>`—, y es también el motivo de que exista un estado de
 * «firmando»: hay un viaje al servidor entre el toque y la imagen.
 */
function VerRespaldo({ url, etiqueta = 'Ver el respaldo' }) {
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
                {fallo ? 'No se pudo abrir' : etiqueta}
            </Button>
            {ampliada && (
                <Suspense fallback={null}>
                    <PhotoLightbox src={ampliada} alt="Respaldo de la diferencia"
                        onClose={() => setAmpliada(null)} />
                </Suspense>
            )}
        </>
    );
}

/* Cómo se saldó la diferencia. Vivía escrito a mano en el pie de «Contadas»;
 * desde que también se resuelve mientras se cuenta, lo dicen dos sitios. */
// `rotuloDeVia` vive en el núcleo (`bolsasReparto`): también lo usa la app.

/**
 * Resolver la diferencia de una bolsa contada.
 *
 * Sirve en las DOS ventanas desde el 2026-08-26 («que permita hacerlo también
 * antes de confirmar, así mientras se cuenta posiblemente se resuelve»): con la
 * bolsa todavía en «Por contar» y con la tanda ya firmada, en «Contadas». No
 * cambió nada acá adentro — lo que se generalizó es `diferenciaDe`, que ahora
 * mide contra el conteo que haya.
 */
function Resolver({ bolsa, ocupado, onResolver, onCancelar, salaId, userId }) {
    const [causa, setCausa] = useState('');
    // La foto YA recortada y lista para subir; y la recién elegida, en camino al
    // editor. Son dos estados porque entre una y otra hay un paso que se puede
    // cancelar, y ahí no tiene que quedar foto a medias.
    const [foto, setFoto] = useState(null);
    const [porEditar, setPorEditar] = useState(null);
    const [subiendo, setSubiendo] = useState(false);
    const [errorFoto, setErrorFoto] = useState('');
    const dif = diferenciaDe(bolsa);
    const falta = dif < 0;
    const listo = !!causa.trim() && !subiendo && !ocupado;

    /* La foto se sube ACÁ y no en el llamador porque es lo que convierte un
     * `File` del navegador en la URL que la base guarda. Si falla, no se
     * resuelve nada: saldar una diferencia diciendo que hay respaldo cuando el
     * respaldo no llegó es peor que no adjuntarlo. */
    const saldar = async (via) => {
        if (!listo) return;
        let url = null;
        if (foto) {
            setSubiendo(true);
            setErrorFoto('');
            try {
                url = await subirComprobante(foto, { salaId, userId });
            } catch (e) {
                setSubiendo(false);
                setErrorFoto(mensajeAmigable(e, 'No se pudo subir la foto. Intenta de nuevo.'));
                return;
            }
            setSubiendo(false);
        }
        onResolver(bolsa, via, causa, url);
    };

    /* Escape cierra, igual que en el campo del conteo. Es la salida que faltaba
     * («cómo cierro el texto si me equivoqué y no hay causa aún»): el bloque se
     * abría y no había forma de volver atrás sin escribir algo. */
    const alTeclear = (e) => {
        if (e.key === 'Escape' && onCancelar) { e.preventDefault(); onCancelar(); }
        else if (e.key === 'Enter' && listo) { e.preventDefault(); saldar(falta ? 'REPONE' : 'RETIRA'); }
    };

    return (
        <div className="flex items-center gap-2 flex-wrap w-full">
            <PortalInput
                compact
                autoFocus={!!onCancelar}
                name={`causa-${bolsa.id}`}
                aria-label={`Por qué ${falta ? 'faltó' : 'sobró'} en la bolsa ${bolsa.folio}`}
                value={causa} onChange={(e) => setCausa(e.target.value)}
                onKeyDown={alTeclear}
                placeholder={falta ? 'Por qué faltó y qué se hizo…' : 'Por qué sobró y qué se hizo…'}
                className="flex-1 min-w-[10rem]"
            />
            <div className="flex items-center gap-1.5 ml-auto">
                {onCancelar && (
                    <Button variant="ghost" size="sm" onClick={onCancelar}>Cancelar</Button>
                )}
                <Button variant="secondary" size="sm" disabled={!listo} loading={ocupado || subiendo}
                    onClick={() => saldar('JUSTIFICA')}>
                    Justificar
                </Button>
                <Button variant="primary" size="sm" disabled={!listo} loading={ocupado || subiendo}
                    onClick={() => saldar(falta ? 'REPONE' : 'RETIRA')}>
                    {falta ? 'Repuesto' : 'Retirado'}
                </Button>
            </div>

            {/* El respaldo. Una diferencia de efectivo se explica con papel —el
                vale que apareció, la boleta del depósito que repone el faltante—
                y hasta hoy ese papel quedaba fuera del portal, o sea en ninguna
                parte auditable.

                `FileField` y no un `<input type="file">` suelto: es el canónico
                de §15.9, y trae su límite de tamaño. Va en `neutral` porque es
                opcional: la caja ámbar de «pendiente» sobre algo que no frena se
                lee como un error que no lo es. */}
            <div className="w-full">
                <FileField
                    /* Sin el editor de `FileField`: esta pantalla abre el suyo, con el
                    tipo de papel que sabe que va a recibir. Que lo abriera también
                    el canónico serían DOS editores encadenados sobre la misma
                    foto. El QR del teléfono sí queda. */
                    conEditor={false}
                    label="Foto de respaldo (opcional)"
                    accept="image/*"
                    maxSizeMB={10}
                    file={foto}
                    /* `yaPreparado` = vino del teléfono, donde ya se recortó y se
                       enderezó: abrir el editor otra vez es pedir dos veces el
                       mismo trabajo. Ver el contrato de `onChange` en `FileField`. */
                    onChange={(f, { yaPreparado } = {}) => {
                        setErrorFoto('');
                        if (!f) { setFoto(null); return; }
                        if (yaPreparado) { setFoto(f); return; }
                        setPorEditar(f);
                    }}
                    emptyState="neutral"
                    hint="El vale, la boleta del depósito o lo que respalde la causa. Antes de guardarla vas a poder recortarla."
                />
                {errorFoto && (
                    <p className="text-caption text-danger-text mt-1">{errorFoto}</p>
                )}
            </div>

            {/* La foto pasa por el editor antes de guardarse, igual que la del
                comprobante de una salida. Cancelar el editor NO deja foto: no se
                guarda a medias lo que se pidió preparar. */}
            {porEditar && (
                <Suspense fallback={null}>
                    <EditorDeDocumento
                        tipo="boleta"
                        file={porEditar}
                        onCancel={() => setPorEditar(null)}
                        onConfirm={(lista) => { setFoto(lista); setPorEditar(null); }}
                    />
                </Suspense>
            )}
        </div>
    );
}

/* ── Sólo se habla cuando la pantalla dejó de ponerse al día ────────────────
 *
 * «si estamos 2 o 3 personas contando, debo actualizar para ver cuáles faltan»
 * (usuario, 2026-08-31). Eso lo arregló el refresco automático. La primera
 * versión de esto agregaba además un rótulo permanente —«Se actualiza solo ·
 * hace 2 min»— con su botón, para poder CREERLE.
 *
 * El usuario lo sacó el 2026-09-02: «si es realtime no se actualiza sola ante
 * un cambio? no necesito saber hace cuanto se actualizo ni actualizar porque
 * pasara solo». Y tiene razón sobre el caso normal: un letrero que dice lo que
 * ya se ve pasar es ruido, y un botón para hacer lo que la pantalla hace sola
 * invita a apretarlo por las dudas.
 *
 * Pero la mitad que ese rótulo cubría es real y no se puede tirar con él: lo
 * que llega por el socket llega **sólo mientras el socket está vivo**, y una
 * pantalla congelada se ve exactamente igual que una al día. La salida es que
 * el aviso aparezca CUANDO PASA y no siempre: mientras la pantalla se pone al
 * día —por el canal o por el reloj de 60 s— no se dibuja nada; recién si nada
 * la refrescó en TRES minutos aparece el aviso con su botón.
 *
 * Con la red viva y la pestaña a la vista eso no pasa nunca (el reloj sólo
 * corre con la pestaña visible, y al volver cobra lo que se saltó). Aparece en
 * los dos casos donde de verdad hay algo que decir: la red caída —`cargar` no
 * atrapa el error, así que `leidoEn` se queda quieto— y la pestaña que estuvo
 * dormida y todavía no completó la primera lectura de vuelta.
 *
 * Y se calla con un diálogo abierto, porque ahí la pausa es a propósito
 * (`activo: false`): avisar de algo que uno mismo decidió es una alarma falsa.
 */
// Cuánto puede quedarse quieta la pantalla antes de que valga la pena decirlo.
// Tres veces el reloj de 60 s: un ciclo perdido puede ser cualquier cosa, tres
// seguidos ya no.
const VIEJA_MS = 3 * 60_000;
const haceCuanto = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    if (s < 15) return 'recién';
    if (s < 60) return `hace ${s} s`;
    const min = Math.round(s / 60);
    if (min < 60) return `hace ${min} min`;
    const h = Math.round(min / 60);
    return `hace ${h} h`;
};

function Frescura({ leidoEn, refrescando, pausado, onRecargar }) {
    /* El reloj vive ACÁ dentro y no en la vista: un tic en el componente de
     * arriba redibujaría las cuarenta tarjetas —con sus campos de conteo a
     * medio escribir— para mover dos palabras. */
    const ahora = useNowTick(10_000);
    // El `return null` va DESPUÉS del hook: sacarlo arriba cambiaría la
    // cantidad de hooks entre renders.
    if (pausado || ahora - leidoEn < VIEJA_MS) return null;
    return (
        <div className="flex items-center justify-end gap-1.5 px-1">
            <span className="text-caption text-warning-text tabular-nums">
                {refrescando
                    ? 'Actualizando…'
                    : `Puede estar desactualizado · ${haceCuanto(ahora - leidoEn)}`}
            </span>
            <Button variant="ghost" size="xs" icon={RefreshCw}
                loading={refrescando} onClick={onRecargar}>
                Actualizar
            </Button>
        </div>
    );
}

/**
 * Una etapa del circuito, con su total y su acción de conjunto.
 *
 * ── Y separada POR SALA, como los cortes (2026-08-20) ───────────────────────
 * «No está separado por sucursal, así como los cortes» (usuario). Ordenarlas por
 * sala no alcanzaba: en una rejilla de dos columnas, 56 bolsas seguidas se leen
 * como una sola lista y el cambio de sala pasa entre dos tarjetas sin que nada
 * lo marque. Es el mismo encabezado en versalitas que usa `CortesView` para sus
 * grupos, y por el mismo motivo: entregar, recibir y contar se hacen POR SALA.
 *
 * El encabezado sale igual con una sola sala. Repetirlo no cuesta nada y saber
 * de qué sala es lo que se está mirando nunca sobra — que es justo lo que se
 * pierde cuando alguien deja filtrada una sala y se olvida.
 */
function Etapa({ icon: Icon, titulo, ayuda, grupos, total, montoTotal, rotuloTotal, accion, accionDeGrupo,
    elegidasDe, vacio, verMontos, plegada = false, onPlegar }) {
    /* El desglose por día de TODA la etapa: junta los días de las seis salas.
     * Del más reciente al más viejo, que es como se pregunta («¿y lo de hoy?»).
     * Es una vuelta sobre lo que ya está agrupado, no una consulta más. */
    const porFecha = new Map();
    for (const g of grupos) {
        for (const d of (g.dias ?? [])) {
            if (!porFecha.has(d.fecha)) porFecha.set(d.fecha, { fecha: d.fecha, lista: [] });
            porFecha.get(d.fecha).lista.push(...d.lista);
        }
    }
    const resumenPorDia = [...porFecha.values()]
        .sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));

    return (
        <section className="space-y-2">
            {/* El encabezado ENTERO pliega, y el conteo se queda visible al
                cerrar: es lo que hace que una sección cerrada siga informando —
                «Contadas · 12 bolsas» sin las doce tarjetas. Si el número
                desapareciera con el contenido, cerrar sería esconder.

                Pero sólo pliega SI HAY con qué compartir la pantalla. Desde que
                las etapas son pestañas, las tres pendientes son lo único que
                hay en la suya: un chevron ahí no ahorra nada y, peor, dibuja un
                control que promete esconder lo único que se vino a ver. Sin
                `onPlegar` el encabezado es un título y no un botón — y no un
                botón deshabilitado, que sería un blanco de dedo de 44px que no
                hace nada (§15.8). */}
            <div className="flex items-baseline justify-between gap-3 px-1 flex-wrap">
                <TituloDeSeccion nivel="tarjeta">
                    {onPlegar ? (
                        <button type="button" onClick={onPlegar} aria-expanded={!plegada}
                            className="flex items-center gap-2 min-h-[var(--tap-min)] text-left
                                       hover:text-content-2 transition-colors">
                            {plegada ? <ChevronDown size={14} className="text-content-3 shrink-0" />
                                : <ChevronUp size={14} className="text-content-3 shrink-0" />}
                            <Icon size={15} className="text-content-3" />
                            {titulo}
                        </button>
                    ) : (
                        <span className="flex items-center gap-2 text-left">
                            <Icon size={15} className="text-content-3" />
                            {titulo}
                        </span>
                    )}
                </TituloDeSeccion>
                {/* Los TRES totales de la pantalla, de mayor a menor: éste es el
                    de la etapa entera. Va con más peso que su cuenta de bolsas
                    porque es la cifra contra la que se cuadra el trabajo del
                    día — el número de bolsas dice cuánto falta hacer, el monto
                    dice cuánto dinero hay en juego. */}
                <span className="text-caption text-content-3 tabular-nums">
                    {total} {total === 1 ? 'bolsa' : 'bolsas'}
                    {verMontos && total > 0 && (
                        <> · <b className="text-label font-bold text-content">{formatMoney(montoTotal)}</b>
                            {/* `rotuloTotal` sólo donde hace falta, que es donde
                                DOS totales conviven en la misma pantalla. En
                                «Finalizadas» el encabezado de Contadas decía
                                $73,400.53 y el de Conteos $67,613.73 —las mismas
                                123 bolsas— sin que ninguno dijera qué era cuál.
                                La resta es exactamente $5,786.80, o sea lo que
                                salió de las bolsas y se justificó: las dos
                                cifras cuentan la misma historia y no había cómo
                                verlo. En las otras tres pestañas no hay con qué
                                confundirlo, así que ahí no se rotula. */}
                            {rotuloTotal ? <> {rotuloTotal}</> : null}</>
                    )}
                </span>
            </div>
            {!plegada && ayuda && <p className="text-caption text-content-3 px-1">{ayuda}</p>}

            {/* ── La franja de totales ────────────────────────────────────────
                «aun no veo tan claro la informacion, se ve pequeno, no tiene
                peso, no veo la venta diaria total y la venta del total de las
                bolsas» (usuario, 2026-08-24).

                Los números ESTABAN —en el encabezado, en el de cada sala, en el
                de cada día— y los tres vivían en texto de 11px, gris, alineado a
                la derecha. Un dato que hay que buscar no está puesto: quien
                cuenta dinero necesita leer de un vistazo cuánto tiene que
                cuadrar, y eso no se lee en una nota al pie.

                Acá va el total de la etapa a 26px y el desglose por día a 18px,
                los dos en negrita y con cifras alineadas. El desglose es de la
                ETAPA entera, no de una sala: es la pregunta de quien tiene las
                bolsas de todas las salas sobre la mesa.

                Sin `bolsas_ver_montos` no hay franja — no es que se muestre
                vacía: sin cifras no queda nada que mostrar. */}
            {!plegada && verMontos && total > 0 && (
                <div data-surface="card"
                    className="flex flex-wrap items-end justify-between gap-x-10 gap-y-4 px-4 py-3">
                    <div>
                        <div className="text-display font-black tabular-nums text-content leading-none">
                            {formatMoney(montoTotal)}
                        </div>
                        <div className="text-caption text-content-2 mt-1.5">
                            en {total} {total === 1 ? 'bolsa' : 'bolsas'}
                        </div>
                    </div>
                    {resumenPorDia.length > 1 && (
                        <div className="flex flex-wrap gap-x-8 gap-y-3">
                            {resumenPorDia.map((d) => (
                                <div key={d.fecha}>
                                    <div className="text-micro font-black uppercase tracking-widest text-content-3">
                                        {rotularDia(d.fecha)}
                                    </div>
                                    {/* Bajo «HOY» va su fecha, que es lo que dice
                                        el sobre. Los otros días ya SON la fecha,
                                        así que ahí no hay nada que agregar. */}
                                    {subrotuloDia(d.fecha) && (
                                        <div className="text-micro text-content-3 tabular-nums">
                                            {subrotuloDia(d.fecha)}
                                        </div>
                                    )}
                                    <div className="text-title-sm font-bold tabular-nums text-content mt-0.5">
                                        {formatMoney(suma(d.lista))}
                                    </div>
                                    <div className="text-micro text-content-3 tabular-nums">
                                        {d.lista.length} {d.lista.length === 1 ? 'bolsa' : 'bolsas'}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>
            )}
            {!plegada && accion}
            {plegada ? null : total === 0
                ? <EmptyState linea icon={Icon} title={vacio} />
                : grupos.map((g) => {
                    /* Lo elegido DENTRO de esta sala. El encabezado de la sala y
                       su botón hablan de lo que se va a hacer, no de lo que la
                       sala mandó: quien recibe tiene seis bolsas en la mano,
                       marca seis, y necesita leer «6 de 10 · $x» ahí mismo, al
                       lado de las casillas.
                       Sin esto el botón decía «Recibir las 10» con las seis
                       marcadas al lado —y recibía las diez—, así que recibir
                       parcialmente era imposible por el único control que se ve
                       junto a la sala. */
                    const elegidasAca = elegidasDe?.(g.lista) ?? VACIO;
                    const parcial = elegidasAca.length > 0 && elegidasAca.length < g.lista.length;
                    const enJuego = parcial ? elegidasAca : g.lista;
                    return (
                    <div key={g.branchId} className="space-y-1.5">
                        {/* La acción de grupo va en el encabezado de la sala
                            porque recibir se hace POR SALA: llega el recolector
                            con las de Salud 3 y se acusan todas juntas. Marcar
                            casilla por casilla existe para el caso en que
                            faltó alguna, que es el raro. */}
                        <div className="flex items-baseline justify-between gap-3 px-1">
                            <h4 className="text-caption font-black uppercase tracking-widest text-content-2">
                                {g.nombre}
                            </h4>
                            <span className="flex items-baseline gap-2 shrink-0">
                                {/* El segundo de los tres totales: el de la sucursal.
                                    Baja un escalón de peso respecto al de la etapa y
                                    sube uno respecto al del día, para que la jerarquía
                                    se lea sin leer los rótulos.
                                    Con una selección parcial dice las DOS cifras
                                    —«6 de 10»— porque sola, la de la selección se
                                    lee como si la sala hubiera mandado seis. */}
                                <span className="text-caption text-content-3 tabular-nums shrink-0">
                                    {parcial
                                        ? `${enJuego.length} de ${g.lista.length} bolsas`
                                        : `${g.lista.length} ${g.lista.length === 1 ? 'bolsa' : 'bolsas'}`}
                                    {verMontos && (
                                        <> · <b className="text-body-xl font-bold text-content">{formatMoney(suma(enJuego))}</b></>
                                    )}
                                </span>
                                {accionDeGrupo?.(g, enJuego, parcial)}
                            </span>
                        </div>
                        {/* Un renglón por día, con lo suyo. El día sale igual con
                            uno solo: saber de qué día es lo que se está contando
                            nunca sobra, y es lo primero que se pregunta quien
                            tiene la bolsa en la mano. */}
                        {(g.dias ?? [{ fecha: null, lista: g.lista }]).map((d) => {
                            /* El día sigue a la sala: si arriba dice «6 de 10»,
                               los renglones de abajo tienen que sumar esas seis.
                               Que uno cuente lo elegido y el otro lo mandado
                               deja dos cifras que no cierran entre sí, y quien
                               cuadra dinero contra el papel no sabe cuál mirar. */
                            const elegidasDelDia = parcial ? elegidasDe?.(d.lista) ?? VACIO : d.lista;
                            return (
                            <div key={d.fecha ?? 'todo'} className="space-y-1.5">
                                {d.fecha && (
                                    <div className="flex items-baseline justify-between gap-3 px-1">
                                        <span className="min-w-0">
                                            <span className="text-subtitle font-bold text-content-2">
                                                {rotularDia(d.fecha)}
                                            </span>
                                            {subrotuloDia(d.fecha) && (
                                                <span className="text-caption text-content-3 tabular-nums">
                                                    {' '}· {subrotuloDia(d.fecha)}
                                                </span>
                                            )}
                                        </span>
                                        {/* Con un solo día su cuenta sería la de la sala,
                                            palabra por palabra, así que ahí se calla: repetir
                                            la misma cifra dos renglones seguidos enseña a no
                                            leer ninguna de las dos. Cuando SÍ dice algo
                                            distinto, se dice con tamaño de leerse. */}
                                        {(g.dias?.length ?? 1) > 1 && (
                                            <span className="text-caption text-content-3 tabular-nums shrink-0">
                                                {parcial
                                                    ? `${elegidasDelDia.length} de ${d.lista.length} bolsas`
                                                    : `${d.lista.length} ${d.lista.length === 1 ? 'bolsa' : 'bolsas'}`}
                                                {verMontos && (
                                                    <> · <b className="font-bold text-content-2">{formatMoney(suma(elegidasDelDia))}</b></>
                                                )}
                                            </span>
                                        )}
                                    </div>
                                )}
                                <div className="grid gap-2 grid-cols-1 xl:grid-cols-2">
                                    {d.lista.map((b) => b.nodo)}
                                </div>
                            </div>
                            );
                        })}
                    </div>
                    );
                })}
        </section>
    );
}

export default function CircuitoDeBolsas({
    etapa = 'sala', busqueda = '',
    desde, hasta, sala, nombreSala, soloSinResolver = false,
    onAcciones, onMetricas, onConteos, onAmpliarPeriodo, onIrAEtapa,
    conteoId = '', onTandas,
    filtroTodas = '', onFiltroTodas, onMetricasTodas, onOpcionesTodas,
}) {
    // `user` es para la RUTA de la foto de respaldo en el bucket, nada más: la
    // firma de quién resolvió la pone el servidor con `auth_employee_id()`.
    const { hasPermission, getScope, user } = useAuth();
    /* ── La sala ve SU etapa; el resto del circuito es de administración ──
     *
     * «para las salas de venta, solo debe salir en la sala, nada mas. las demas
     * secciones son para los que tienen alcance todos» (usuario, 2026-08-24).
     *
     * Las otras tres etapas describen trabajo que la sala no hace y no puede
     * hacer: confirmar la recepción y contar el dinero exigen `bolsas_conteo`,
     * que ningún cargo de sala tiene. Dibujárselas era mostrarle tres bloques
     * de sólo lectura sobre el efectivo de las otras cinco salas, y enterrar el
     * único que sí es suyo debajo de ellos.
     *
     * El alcance sale de `bolsas` y no de un cargo escrito acá: los cuatro
     * cargos de sala están en `BRANCH` y los cuatro de administración en `ALL`,
     * y el día que se cree un cargo nuevo la pantalla lo acompaña sola.
     * Terminal idéntico al de `auth_module_scope()` en la base. */
    const alcanceTodos = getScope('bolsas') === 'ALL';
    const puedeEntregar = hasPermission('bolsas', 'can_edit');
    const puedeContar = hasPermission('bolsas_conteo', 'can_edit');
    const verMontos = hasPermission('bolsas_ver_montos');
    const verCards = hasPermission('bolsas_ver_cards');
    const showToast = useToastStore((s) => s.showToast);
    const empleados = useStaff((st) => st.employees);

    const [bolsas, setBolsas] = useState([]);
    /* Las diferencias sin resolver vienen APARTE y sin fechas: son lo único que
     * no puede depender del período (ver `fetchBolsasConDiferencia`), y para una
     * sala son lo único que vuelve después de entregar. */
    const [diferencias, setDiferencias] = useState([]);
    /* Lo contado y todavía sin llevar al banco. Viene SIN rango, como las
     * diferencias: efectivo confirmado que no se depositó es un pendiente,
     * y un pendiente no puede desaparecer por mover unas fechas. */
    const [porDepositar, setPorDepositar] = useState([]);
    /* Las TANDAS de conteo del período. Se cargan acá y no dentro de
     * `ConteosDeBolsas` porque las necesitan DOS: la sección que las lista y la
     * ranura de la píldora que filtra por una. Si cada una pidiera lo suyo, la
     * ranura quedaría vacía con la sección plegada — o sea, un filtro sin
     * opciones justo cuando más se busca. */
    const [tandas, setTandas] = useState([]);
    /* ── El invariante: Σ bolsas del día == declarado del último corte ──────
     * Es lo ÚNICO que detecta el caso peor del circuito —efectivo contado en la
     * sala que nunca llegó a una bolsa—, porque un corte que cuadra no dice
     * nada sobre si el dinero se guardó.
     *
     * Estuvo escrito y SIN CONSUMIDOR hasta el 2026-08-26: la función, su RPC y
     * sus permisos existían, y no lo llamaba ninguna pantalla. Un control sin
     * puerta no falla — simplemente no está, y nadie se entera. */
    const [invariante, setInvariante] = useState([]);
    const [depositando, setDepositando] = useState(false);
    // Sube al registrar un depósito: «Depósitos» tiene su propia lectura y sin
    // esto el depósito recién hecho no aparecía hasta recargar la página.
    const [versionDepositos, setVersionDepositos] = useState(0);
    const { cerradas, alternar: plegar } = usePlegado();
    /* El instante de la última lectura. «Entregada hace más de un día» se mide
     * contra ESTO y no contra `Date.now()` en el render: leer el reloj mientras
     * se dibuja hace que dos renders del mismo estado den resultados distintos
     * (`react-hooks/purity`). Y además es más honesto — la antigüedad es contra
     * los datos que hay en pantalla, que son los de esta lectura. */
    const [leidoEn, setLeidoEn] = useState(() => Date.now());
    const [personas, setPersonas] = useState(() => new Map());
    const [cargando, setCargando] = useState(true);
    /* Distinto de `cargando`: éste NO tapa la pantalla, sólo lo dice arriba.
       Es la única señal de que la lectura de fondo está en curso — sin ella,
       apretar «Actualizar» no acusa recibo y se aprieta dos veces. */
    const [refrescando, setRefrescando] = useState(false);
    // La última lectura falló. Se conserva lo que ya estaba en pantalla: una
    // lista vacía por un tropiezo de red se lee como «no hay bolsas», y en el
    // refresco de fondo además desmontaba el monto que alguien estaba escribiendo.
    const [falloCarga, setFalloCarga] = useState(false);
    // Dos lecturas que no frenan la pantalla, pero su vacío no puede mentir.
    const [tandasNoCargo, setTandasNoCargo] = useState(false);
    const [difNoCargo, setDifNoCargo] = useState(false);
    const [porDepositarNoCargo, setPorDepositarNoCargo] = useState(false);
    const [invarNoCargo, setInvarNoCargo] = useState(false);
    const [elegidas, setElegidas] = useState(() => new Set());
    const [ocupado, setOcupado] = useState(null);
    // `true` = la sucursal única de la lista; un id = la sucursal del grupo
    // donde se tocó «Entregar» (con alcance de todas hay varias).
    const [entregando, setEntregando] = useState(false);
    // Qué bolsa está abierta en el detalle: es donde viven la foto del
    // comprobante, la bitácora y las dos anulaciones.
    const [abierta, setAbierta] = useState(null);

    // El rango, dicho en la pantalla. La píldora ya lo muestra, pero arriba y
    // fuera de la sección que recorta: quien mira «Contadas» y la ve corta
    // necesita leer ahí mismo hasta dónde llega. Un solo día se dice «del 20 de
    // agosto», no «del 20 al 20».
    const rangoEnPalabras = useMemo(() => (desde === hasta
        ? `del ${fechaLarga(desde)}`
        : `del ${fechaLarga(desde)} al ${fechaLarga(hasta)}`), [desde, hasta]);

    const { imprimir } = useCerrarBolsa({ nombreSala, origen: 'modulo' });
    const nombrePersona = useMemo(() => {
        const m = new Map();
        for (const e of empleados || []) m.set(e.id, e.name);
        return m;
    }, [empleados]);

    /* `silencioso` = volver a bajar los datos SIN borrar la pantalla.
     *
     * `setCargando(true)` reemplaza la vista entera por «Buscando las bolsas»,
     * y eso está bien la primera vez y al mover el período —lo que se va a
     * mostrar es otra cosa—. Después de una acción es lo contrario: el
     * contenido es casi el mismo, y borrarlo devuelve el scroll al tope y hace
     * parpadear todo. Contando bolsa por bolsa, eso pasaba en CADA toque. */
    /* Gana la lectura MÁS NUEVA, no la que termina última. Tres caminos
     * recargan —la acción, el aviso en vivo y el reloj— y pueden cruzarse:
     * una lectura que salió antes de confirmar y vuelve después pintaba la
     * bolsa en su etapa vieja, y la pantalla parecía no haberse enterado
     * («hay que actualizar para ver el cambio», usuario, 2026-10-29). */
    const lecturaRef = useRef(0);
    const cargar = useCallback(async ({ silencioso = false } = {}) => {
        const esta = ++lecturaRef.current;
        const vigente = () => esta === lecturaRef.current;
        if (!silencioso) setCargando(true);
        setRefrescando(true);
        // Las pendientes se BAJAN todas y se recortan acá; las contadas ya vienen
        // del período, **por la fecha en que se CONTARON** — filtrarlas por la
        // fecha del corte hacía que una bolsa vieja recién contada desapareciera
        // de la pantalla al firmarla.
        //
        // Se bajan todas y no sólo las del rango porque el aviso de «hay N
        // pendientes fuera de estas fechas» necesita saber que existen: son las
        // que el filtro esconde, y esconderlas sin decirlo es justo lo que no
        // puede pasar con dinero esperando en una sala.
        // Las seis en UNA tanda de red. `fetchPorDepositar` corría suelto
        // después del `Promise.all` sin depender de nada, o sea un viaje de ida
        // y vuelta de más en cada carga Y en cada acción — y contar bolsa por
        // bolsa recarga en silencio treinta veces seguidas.
        const [vivas, contadas, conDif, lasTandas, paraBanco, invar] = await Promise.all([
            fetchBolsas({ estados: ['ABIERTA', 'ENTREGADA', 'RECIBIDA'] }),
            fetchBolsas({ desde, hasta, estados: ['CONTADA'], porFechaDeConteo: true }),
            fetchBolsasConDiferencia(),
            fetchConteos({ desde, hasta }),
            fetchPorDepositar(),
            fetchInvariante({ desde, hasta }),
        ]);
        if (!vigente()) return;
        const fallar = () => {
            setFalloCarga(true);
            setCargando(false);
            setRefrescando(false);
        };
        if (vivas == null || contadas == null) { fallar(); return; }
        setTandasNoCargo(lasTandas === null);
        setDifNoCargo(conDif == null);
        setPorDepositarNoCargo(paraBanco == null);
        setTandas(lasTandas || []);
        setInvarNoCargo(invar === null);
        setInvariante(invar || []);
        // Una diferencia puede estar además dentro del rango: se deduplica por
        // id para no dibujar la misma bolsa dos veces en «Contadas».
        const vistas = new Set((contadas || []).map((b) => b.id));
        const todas = [...(vivas || []), ...(contadas || []),
            ...(conDif || []).filter((b) => !vistas.has(b.id))];
        // El saldo va pegado a la bolsa desde el principio: si llegara después,
        // la pantalla mostraría por un instante el monto guardado como si fuera
        // el efectivo que hay adentro.
        const saldos = await fetchSaldos(todas.map((b) => b.id));
        if (!vigente()) return;
        // Sin saldos cada bolsa se pintaría en $0.00: mejor quedarse con lo anterior.
        if (saldos == null) { fallar(); return; }
        setFalloCarga(false);
        setBolsas(todas.map((b) => ({ ...b, ...(saldos?.get(b.id) || {}) })));
        setDiferencias((conDif || []).map((b) => ({ ...b, ...(saldos?.get(b.id) || {}) })));
        setPorDepositar(paraBanco || []);
        setLeidoEn(Date.now());
        setCargando(false);
        setRefrescando(false);
        // `conteo_marcado_por` faltaba, y es la firma que más se mira: la de
        // quien está contando AHORA. Sin ella su nombre no llegaba al padrón y
        // la tarjeta caía al acto anterior — o sea, mostraba al que recibió.
        const firmas = todas.flatMap((b) => [b.cerrada_por, b.entregada_por, b.recibida_por,
            b.conteo_marcado_por, b.contado_por, b.dif_por]);
        const gente = await fetchPersonasDeBolsas(firmas);
        if (!vigente()) return;
        setPersonas(new Map(gente.map((p) => [p.id, p])));
    }, [desde, hasta]);

    useEffect(() => { cargar(); }, [cargar]); // eslint-disable-line react-hooks/set-state-in-effect -- carga al entrar y al mover el período

    const deLaSala = useMemo(
        () => (sala ? bolsas.filter((b) => String(b.branch_id) === String(sala)) : bolsas),
        [bolsas, sala],
    );

    /* ── El buscador recorta las CUATRO etapas, no la abierta ───────────────
     *
     * Es la mitad del pedido que las pestañas solas no cubren: «no sé dónde
     * está qué» es dos preguntas, y la segunda es dónde quedó ESTA bolsa. Al
     * filtrar las cuatro, el contador de cada píldora contesta en cuál cayó —
     * escribir un folio deja la fila en «En la sala 0 · Esperando 1 · Por
     * contar 0 · Finalizadas 0» y el trabajo de buscar ya está hecho.
     *
     * Filtrar sólo la etapa abierta habría sido peor que no tener buscador:
     * daría cero resultados sobre una bolsa que existe, y quien lo lea concluye
     * que la bolsa no está en el sistema.
     *
     * Va por `tokenMatch` —el canónico de §24— sobre lo que alguien tiene a
     * mano cuando pregunta por una bolsa: el folio de la etiqueta pegada, la
     * sala, el día, la caja, el monto y quién la firmó. El nombre sale del
     * padrón de empleados y no del `Map` de `personas`, que llega DESPUÉS de la
     * primera pintada: buscar por un nombre y no encontrarlo durante un segundo
     * es la clase de resultado que enseña a desconfiar del buscador. */
    const coincide = useCallback((b) => {
        if (!busqueda.trim()) return true;
        return tokenMatch(busqueda,
            b.folio, nombreSala[b.branch_id], b.fecha, rotularDia(b.fecha), b.hora, b.caja,
            String(b.monto_inicial ?? ''), String(b.saldo ?? ''), String(b.contado ?? ''),
            nombrePersona.get(b.cerrada_por), nombrePersona.get(b.entregada_por),
            nombrePersona.get(b.recibida_por), nombrePersona.get(b.contado_por),
            nombrePersona.get(b.conteo_marcado_por));
    }, [busqueda, nombreSala, nombrePersona]);

    /* Con alcance de una sala la pantalla es UNA etapa, así que todo lo que se
     * cuenta —el vacío, lo que el rango dejó afuera, el aviso— se cuenta sobre
     * las bolsas que están en la sala y nada más. Filtrar sólo al dibujar
     * dejaría a un dependiente leyendo «3 bolsas pendientes quedaron fuera de
     * estas fechas» sin ninguna sección donde pudieran aparecer. */
    const delAlcance = useMemo(
        () => (alcanceTodos ? deLaSala : deLaSala.filter((b) => b.estado === 'ABIERTA'))
            .filter(coincide),
        [deLaSala, alcanceTodos, coincide],
    );

    // ── El período recorta TODA la pantalla, también lo pendiente ────────────
    //
    // Hasta el 2026-08-20 sólo recortaba el archivo de las contadas: las tres
    // etapas pendientes lo ignoraban a propósito —una bolsa que lleva seis días
    // esperando es la que hay que ver— y el resultado fue que mover las fechas
    // no cambiaba nada en pantalla. «Al moverme entre fechas, aún así me muestra
    // siempre las pendientes» (usuario, 2026-08-20). Un filtro que no filtra es
    // peor que no tenerlo: enseña a desconfiar del que sí filtra.
    //
    // Lo que protegía el diseño viejo se conserva de otra forma, y mejor: lo que
    // el rango deja afuera se DICE, con un botón que lo trae. Antes no se decía
    // nada porque no había nada que decir; ahora el aviso es la única razón por
    // la que esconder una bolsa pendiente es aceptable.
    const enRango = useCallback(
        (b) => String(b.fecha) >= String(desde) && String(b.fecha) <= String(hasta),
        [desde, hasta],
    );

    const pendientesFuera = useMemo(
        () => delAlcance.filter((b) => b.estado !== 'CONTADA' && !enRango(b)),
        [delAlcance, enRango],
    );

    const enPantalla = useMemo(
        () => delAlcance.filter((b) => b.estado === 'CONTADA' || enRango(b)),
        [delAlcance, enRango],
    );

    // La fecha de la pendiente más vieja que quedó afuera: es hasta dónde tiene
    // que estirarse el período para que el aviso deje de tener razón.
    // El rango no trajo NADA. Con las cuatro etapas dibujadas eso son cuatro
    // encabezados, cuatro líneas de ayuda y cuatro cajas de «no hay» apiladas —
    // media pantalla explicando un vacío. Se dice una vez.
    // Las diferencias sin resolver se dibujan aparte y sin período, así que
    // una pantalla con diferencias NO está vacía: decir «sin bolsas en estas
    // fechas» arriba de una bolsa que falta cuadrar es contradecirse.
    /* Las diferencias ya NO cuentan acá: desde que tienen su propia pestaña
     * (2026-08-26) no se dibujan dentro de ésta, así que dejarlas en la cuenta
     * escondía el vacío del período sobre una pantalla que sí estaba vacía. */
    const vacioTotal = enPantalla.length === 0;

    const masViejaFuera = useMemo(
        () => pendientesFuera.reduce((min, b) => (min && min <= b.fecha ? min : b.fecha), null),
        [pendientesFuera],
    );

    // Primero por SUCURSAL y después por fecha (pedido del usuario, 2026-08-20).
    // Ordenadas sólo por fecha, las bolsas de las seis salas quedaban intercaladas
    // —una de Salud 1, una de Salud 4, otra de Salud 1— y quien mira una etapa
    // mira una sala: entregar, recibir y contar se hacen por sala, no por día.
    // Se ordena por el NOMBRE de la sala y no por su id: el id no es el orden que
    // ve nadie.
    const porEstado = useCallback(
        (e) => enPantalla.filter((b) => b.estado === e)
            .sort((a, b) => String(nombreSala[a.branch_id] || '').localeCompare(String(nombreSala[b.branch_id] || ''), 'es')
                || String(a.fecha).localeCompare(String(b.fecha))
                || String(a.hora).localeCompare(String(b.hora))),
        [enPantalla, nombreSala],
    );

    const enSala     = useMemo(() => porEstado('ABIERTA'), [porEstado]);
    const enCamino   = useMemo(() => porEstado('ENTREGADA'), [porEstado]);
    const porContar  = useMemo(() => porEstado('RECIBIDA'), [porEstado]);
    // Las contadas van igual por sala, pero de la más reciente a la más vieja
    // DENTRO de cada una: es un archivo, y de un archivo se mira el final.
    // (`.reverse()` sobre la lista entera invertía también el orden de las salas.)
    const contadas   = useMemo(() => porEstado('CONTADA')
        .sort((a, b) => String(nombreSala[a.branch_id] || '').localeCompare(String(nombreSala[b.branch_id] || ''), 'es')
            || String(b.fecha).localeCompare(String(a.fecha))
            || String(b.hora).localeCompare(String(a.hora))),
        [porEstado, nombreSala]);

    /* Sale del servidor y NO de `contadas`, que viene recortada por el período:
     * una diferencia sin resolver de hace tres semanas desaparecía de la tarjeta
     * por dejar el rango en «Hoy», y es justo la que más hay que ver. El filtro
     * de sala es el mismo de la vista; el de alcance lo puso ya la policy. */
    const sinResolver = useMemo(
        () => (sala ? diferencias.filter((b) => String(b.branch_id) === String(sala)) : diferencias)
            .filter(coincide),
        [diferencias, sala, coincide],
    );

    /* Los días en que lo declarado en el corte NO llegó entero a una bolsa. El
     * `descuadre` lo calcula el servidor; acá sólo se recorta por la sala que
     * la pantalla esté mirando, igual que todo lo demás. */
    const diasQueNoCuadran = useMemo(
        () => (sala ? invariante.filter((d) => String(d.branch_id) === String(sala)) : invariante)
            .filter((d) => Math.abs(Number(d.descuadre || 0)) >= 0.01),
        [invariante, sala],
    );

    /* ¿Ninguno de esos días llegó a abrir una bolsa? El aviso lo tiene que
     * DECIR, y es una frase distinta.
     *
     * El texto original hablaba siempre de «menos efectivo guardado» y remataba
     * con «faltan $909.84 de $909.84 declarados» — o sea, el mismo número dos
     * veces, que es como se lee «falta TODO» cuando en realidad no se guardó
     * nada. Reportado el 2026-08-26: «no entiendo el error». Y el cuerpo era
     * directamente falso: decía «las bolsas también cuadraron» sobre días que no
     * tienen ni una bolsa.
     *
     * Los dos casos son problemas distintos. Con bolsas de menos, la caja
     * guardó parte y hay que buscar el resto; con CERO bolsas, el corte se
     * confirmó y el circuito nunca supo de ese dinero — que es el modo en que
     * arrancó el sistema el 15 y 16 de agosto en tres salas. */
    const ningunaBolsa = useMemo(
        () => diasQueNoCuadran.length > 0 && diasQueNoCuadran.every((d) => Number(d.bolsas) === 0),
        [diasQueNoCuadran],
    );

    /* Y el SIGNO del descuadre, que hasta el 2026-09-02 se tiraba con un
     * `Math.abs` y el aviso decía «faltan» siempre.
     *
     * No era teórico: ese día la corrección de una bolsa dejó el descuadre en
     * +$119.38 —o sea que las bolsas guardaban MÁS de lo que declaró el corte— y
     * la pantalla anunció «faltan $119.38». Un aviso que dice lo contrario de lo
     * que pasa manda a buscar dinero que está, y de paso esconde el caso que sí
     * hay que mirar: guardar de más es que algo se contó dos veces.
     *
     * Son TRES frases y no dos porque el conjunto puede ser mixto, y ahí ninguna
     * de las dos sirve: se nombra el hecho —no cuadran— y el detalle de cada día
     * lo dice renglón por renglón. */
    const deMenos = useMemo(
        () => diasQueNoCuadran.filter((d) => Number(d.descuadre) < 0),
        [diasQueNoCuadran],
    );
    const soloDeMas   = diasQueNoCuadran.length > 0 && deMenos.length === 0;
    const soloDeMenos = diasQueNoCuadran.length > 0 && deMenos.length === diasQueNoCuadran.length;

    // Las que además quedaron fuera del rango: el aviso no puede decir «están
    // abajo, en Contadas» sobre una bolsa que el período no dibuja.
    /* Las que ya se contaron y esperan el cierre, y las que faltan. El botón de
     * confirmar sale de acá: mientras haya alguna sin contar lo dice, pero no
     * bloquea — puede faltar una sala que no llegó, y lo ya contado no tiene por
     * qué quedar en el aire por eso. */
    const marcadas = useMemo(
        () => porContar.filter((b) => b.conteo_marcado != null),
        [porContar],
    );
    const sinMarcar = useMemo(
        () => porContar.filter((b) => b.conteo_marcado == null),
        [porContar],
    );
    // Las contadas que NO cuadran. No frenan el cierre —una diferencia se
    // resuelve después, no antes— pero quien va a confirmar tiene que saber
    // cuántas van a salir con una explicación pendiente.
    const descuadradas = useMemo(
        () => marcadas.filter((b) => Math.abs(Number(b.conteo_marcado) - saldoDe(b)) >= 0.01),
        [marcadas],
    );
    // Y de ésas, las que todavía no tienen causa anotada. Desde que se puede
    // saldar sin confirmar, «no cuadra» y «no se sabe por qué» dejaron de ser
    // lo mismo: la primera es un hecho del dinero, la segunda es trabajo
    // pendiente, y sólo la segunda hay que empujarla.
    const sinCausa = useMemo(() => descuadradas.filter((b) => !b.dif_at), [descuadradas]);

    /* El cuadre de la TANDA, antes de firmarla.
     *
     * «al contar todo lo pendiente, dónde me dice las diferencias, el total
     * esperado, el total actual?» (usuario, 2026-08-26). Los dos números YA
     * estaban en pantalla y a diez centímetros uno del otro —$23,967.10 en la
     * franja de totales, $19,374.86 dentro del botón— y nada decía cuál era
     * cuál ni los restaba. La cifra que hace falta para decidir si se firma
     * («faltan $4,592.24») no la calculaba nadie.
     *
     * ⚠ El esperado sale de `marcadas`, NO de `porContar`. La franja de arriba
     * suma las 43 de la etapa; el botón suma sólo las contadas. Mientras estén
     * todas contadas son el mismo conjunto, pero con una sala que no llegó
     * dejan de serlo y la resta compararía 43 esperadas contra 41 contadas —
     * una diferencia inventada, del tamaño de las que faltan. Es el mismo error
     * de denominador que ya costó un tablero. */
    const cuadreDeLaTanda = useMemo(() => {
        const esperado = suma(marcadas);
        const contado = marcadas.reduce((a, b) => a + Number(b.conteo_marcado || 0), 0);
        return {
            esperado,
            contado,
            diferencia: Math.round((contado - esperado) * 100) / 100,
        };
    }, [marcadas]);

    const sinResolverFuera = useMemo(
        () => sinResolver.filter((b) => !enRango(b)),
        [sinResolver, enRango],
    );

    /* Lo que dibuja «Contadas»: el archivo del período, o sólo lo que falta
     * resolver.
     *
     * «en las finalizadas, no veo las pendientes por diferencia, ¿cómo las
     * filtro?» (usuario, 2026-08-26). La baldosa decía «11 sin cuadrar» y el
     * aviso mandaba a «Finalizadas», donde las once quedaban repartidas entre
     * las 97 — cada una con su insignia, pero sin nada que las juntara. La
     * sección «Diferencias por resolver» existía y sólo se dibujaba para una
     * SALA (`!alcanceTodos`), así que administración nunca la veía.
     *
     * Con el filtro puesto se muestra `sinResolver` y NO un recorte de
     * `contadas`: esa lista viene de su propia consulta y no la acota el
     * período, que es justamente lo que hace falta — una diferencia no se
     * esconde por mover unas fechas, y el aviso de la etapa ya lo promete. */
    /* Y desde el 2026-08-26 se puede recortar por TANDA. «el filtro no puede ser
     * por conteos?» (usuario) era la ranura de la píldora, no la tabla: elegir
     * CNT-260826-1 deja en pantalla sus 43 bolsas en vez de las 122 del mes.
     *
     * Recorta `contadas` y NO `sinResolver`: esa lista viene de otra consulta
     * —sin período, para que una diferencia no se esconda— y sus filas no
     * traen la tanda. Por eso la vista apaga un filtro al prender el otro: son
     * dos cortes distintos de la misma lista, y prendidos a la vez uno de los
     * dos no haría nada sin decirlo. */
    const archivo = useMemo(
        () => (soloSinResolver ? sinResolver
            : (conteoId ? contadas.filter((b) => String(b.conteo_id) === String(conteoId)) : contadas)),
        [soloSinResolver, sinResolver, contadas, conteoId],
    );

    // Entregadas hace más de un día y todavía sin recibir. Se mide contra
    // `entregada_at` —cuándo salió de la sala— y no contra la fecha del corte:
    // una bolsa vieja entregada hace diez minutos no tiene nada de malo.
    const enCaminoViejas = useMemo(
        () => enCamino.filter((b) => b.entregada_at
            && leidoEn - Date.parse(b.entregada_at) > 24 * 3600_000),
        [enCamino, leidoEn],
    );

    const alternar = useCallback((id) => setElegidas((s) => {
        const n = new Set(s);
        if (n.has(id)) n.delete(id); else n.add(id);
        return n;
    }), []);

    const elegidasDe = useCallback(
        (lista) => lista.filter((b) => elegidas.has(b.id)),
        [elegidas],
    );

    /**
     * El plomería de toda acción: ocupado, error, aviso y refresco.
     *
     * `recargar: false` es para las acciones que YA saben qué cambió. Los RPC
     * de conteo devuelven `RETURNS public.bolsas`, o sea la fila entera y
     * fresca: volver a bajar las bolsas después es pedirle al servidor algo que
     * ya está en la mano, y encima cuatro viajes (las vivas, las contadas, las
     * de diferencia, los saldos y la gente). Esas acciones pasan `conLaFila`
     * para pegar lo que volvió, y no recargan nada.
     */
    const correr = useCallback(async (clave, fn, exito, { recargar = true, conLaFila } = {}) => {
        setOcupado(clave);
        const { data, error } = await fn();
        setOcupado(null);
        if (error) {
            showToast?.('No se pudo guardar', mensajeAmigable(error, 'Vuelve a intentar en un momento.'), 'error');
            return false;
        }
        showToast?.(exito, '', 'success');
        setElegidas(new Set());
        conLaFila?.(data);
        if (recargar) cargar({ silencioso: true });
        return true;
    }, [showToast, cargar]);

    /* Pega en su sitio la fila que devolvió el RPC, sin bajar nada.
     *
     * Se SUPERPONE (`{ ...b, ...fila }`) y no reemplaza: `saldo`, `vales` y
     * `salidas` no son columnas de `bolsas` —salen de `get_bolsas_saldos` y se
     * pegan al cargar—, así que reemplazar la fila las borraría y `saldoDe`
     * caería a `monto_inicial`. En una bolsa con vales adentro esos dos números
     * son distintos, que es exactamente el error que costó el sobrante
     * inventado de v2.743.x. */
    const parchar = useCallback((fila) => {
        if (!fila?.id) return;
        setBolsas((prev) => prev.map((b) => (b.id === fila.id ? { ...b, ...fila } : b)));
    }, []);

    /* `cargar` NO se pasa pelada a un hijo: ahora recibe opciones, así que el
     * argumento con que el hijo llame al callback decidiría si la pantalla se
     * borra. Envuelta, la decisión se queda acá. */
    const recargarEnSilencio = useCallback(() => { cargar({ silencioso: true }); }, [cargar]);

    /* ── La pantalla se pone al día sola ────────────────────────────────────
     *
     * «en el conteo de bolsas de efectivo, debe actualizarse solo, si estamos 2
     * o 3 personas contando, debo actualizar para ver cuáles faltan» (usuario,
     * 2026-08-31).
     *
     * Es la pantalla del portal donde más manos hay sobre las mismas filas al
     * mismo tiempo: una sala entrega mientras administración recibe, y el
     * conteo se reparte entre dos o tres personas con las bolsas sobre la mesa.
     * Sin esto, cada pestaña sólo veía lo que había hecho ELLA — y el modo de
     * falla no es una pantalla en blanco sino una lista de pendientes que ya no
     * es cierta: dos personas cuentan la misma bolsa y ninguna se entera hasta
     * que una de las dos aprieta «volver a contar» sobre el trabajo de la otra.
     *
     * Va en las CUATRO etapas y no sólo en «Por contar», porque el problema es
     * del circuito: entregar y recibir también se hacen entre varios, y las
     * cuentas de las píldoras salen de las mismas listas.
     *
     * Se PAUSA con un diálogo abierto. Los cuatro —el detalle de una bolsa, el
     * depósito, la entrega y la salida de dinero— muestran cifras sobre las que
     * alguien está decidiendo, y cambiárselas por debajo mientras decide es cómo
     * se termina firmando otra cosa de la que se leyó. Lo que se saltó se cobra
     * al cerrar el diálogo.
     *
     * `ocupado` NO pausa a propósito: `correr` ya recarga al terminar cada
     * acción, así que sumarlo acá sólo agregaría una segunda lectura por acto.
     * Y el conteo a medio escribir no se pierde — el campo vive dentro de
     * `Conteo`, que conserva su estado porque la tarjeta se reconcilia por
     * `key={b.id}` y la lectura silenciosa no desmonta nada.
     *
     * ── Una sola tabla, y alcanza (migración 20260831190802) ────────────────
     * `bolsas` entró a la publicación de realtime, así que el cambio llega en
     * cuanto pasa. No hace falta publicar además `bolsas_movimientos`: las trece
     * funciones que mueven el circuito escriben en `bolsas` —doce con UPDATE,
     * `cerrar_bolsa_de_corte` con INSERT—, incluida `registrar_salida_de_bolsa`,
     * que toca `updated_at` a propósito aunque el monto viva en los movimientos.
     * La única que no la toca es `anular_salida_de_bolsa`, y ésa la hace quien
     * tiene el diálogo abierto: su propia pantalla se recarga igual, y para las
     * demás queda el reloj.
     *
     * Y el reloj NO se apaga por tener realtime: baja a 60 s y pasa a ser la
     * red. Lo que llega por el socket llega sólo mientras el socket está vivo, y
     * una pestaña que estuvo suspendida vuelve mostrando lo de antes **con cara
     * de estar al día** — que es peor que no tener realtime. */
    /* Un solo booleano para las dos cosas, y a propósito: el refresco se pausa
     * con un diálogo abierto, y el aviso de «puede estar desactualizado» tiene
     * que callarse EXACTAMENTE en ese mismo rato. Con dos expresiones separadas
     * el día que alguien agregue un quinto diálogo se arregla una sola, y la
     * pantalla avisaría de una pausa que ella misma pidió. */
    const refrescoActivo = !abierta && !depositando && !entregando;

    useRefrescoEnVivo(recargarEnSilencio, {
        tabla: 'bolsas',
        ms: 60_000,
        activo: refrescoActivo,
    });

    /**
     * Entregar NO imprime nada (usuario, 2026-08-24: «al enviar las bolsas de
     * efectivo, imprime un ticket, eso no debe de pasar. ya queda registrado»).
     *
     * Hasta acá salía un comprobante para que lo firmaran la sala y quien se
     * lleva el dinero. El papel no agregaba nada: la entrega ya queda con su
     * folio, su hora y las DOS personas —quien entregó y quien retiró, ésta
     * identificada por su carné contra el servidor—, y la recepción la firma
     * después administración. Un papel más no prueba nada que el registro no
     * pruebe mejor, y obliga a la sala a tener ticketera para poder entregar.
     *
     * Los papeles que SÍ siguen: la etiqueta de afuera de la bolsa y el vale de
     * adentro. Esos dos viven en el mundo físico —se pegan y se guardan dentro
     * de la bolsa— y son contra lo que administración cuenta.
     */
    const trasLaEntrega = recargarEnSilencio;

    /* Confirmar la recepción MUEVE la bolsa de pestaña: sale de «Esperando
     * recepción» y aparece en «Por contar». Sin llevar a quien apretó, el botón
     * se ve como que las bolsas se borraron — la etapa de origen se queda vacía
     * y lo que pasó está en otra pantalla.
     *
     * Con las etapas apiladas esto era abrir la sección y hacer scroll; con
     * pestañas es cambiar de pestaña, que además deja la dirección apuntando a
     * donde quedó el trabajo. El aviso lo dice igual, porque quien mira el
     * teléfono puede no ver moverse la fila de arriba.
     *
     * ── Pero SÓLO cuando no queda nada esperando ────────────────────────────
     * «al momento de confirmar recepcion, que no me lleve a conteo, a no ser
     * que le de en confirmar todas» (usuario, 2026-08-26).
     *
     * El argumento de arriba vale para el caso que lo escribió —recibir todo—,
     * y se cae solo en el que existe desde que se puede recibir de menos:
     * quedan seis de Salud 1 y las tres de Salud 3, y la pestaña se cambia
     * igual. Ahí no hay ninguna etapa vacía que explicar; hay trabajo a medio
     * hacer del que se saca a quien lo está haciendo, y volver cuesta un toque
     * más y perder el scroll.
     *
     * O sea que la regla no es «recibir lleva a contar» sino «llevar a contar
     * cuando acá ya no queda nada que hacer» — que es lo mismo el día que se
     * recibe todo, y lo contrario el día que se recibe una parte. Se mide
     * contra lo que la pantalla muestra (`enCamino`, ya recortado por período y
     * búsqueda), que es contra lo que también cuenta el botón de «todas». */
    const recibir = useCallback(async (lista) => {
        const quedanEsperando = enCamino.length - lista.length;
        const ok = await correr('recibir',
            () => recibirBolsas(lista.map((b) => b.id)),
            lista.length === 1
                ? 'Recepción confirmada · ya está en «Por contar»'
                : `Recepción de ${lista.length} bolsas confirmada · ya están en «Por contar»`);
        if (!ok) return;
        if (quedanEsperando <= 0) onIrAEtapa?.('contar');
    }, [correr, onIrAEtapa, enCamino]);

    /* Contar una bolsa la MARCA. La bolsa se queda en «Por contar» con su monto
     * escrito hasta que se confirma la tanda entera — «debe pasar hasta que se
     * confirme todo el conteo» (usuario, 2026-08-24).
     *
     * `correr` limpia la selección al terminar, y acá no hay ninguna que limpiar:
     * marcar no usa casillas. No molesta, pero por eso el aviso dice qué queda
     * pendiente y no «listo».
     *
     * ── Y NO recarga la pantalla ────────────────────────────────────────────
     * «al dar en cuadra, por que actualiza? hace que pierda el flujo y
     * eficiencia» (usuario, 2026-08-26).
     *
     * Cada toque bajaba TODO otra vez —las vivas, las contadas, las de
     * diferencia, los saldos, la gente— y encima con `setCargando(true)`, o sea
     * borrando la vista y devolviendo el scroll al tope. Contar es la acción
     * más repetida del circuito: una tanda de treinta bolsas eran treinta
     * pantallas en blanco y ~150 viajes al servidor, y después de cada uno hay
     * que volver a encontrar dónde se estaba.
     *
     * Y no hacía falta ninguno: marcar cambia TRES columnas de UNA bolsa, no le
     * mueve el estado —sigue en «Por contar»— ni crea diferencias ni toca los
     * depósitos, y el RPC devuelve la fila ya escrita. Se pega y listo. Lo que
     * sí recarga es confirmar la tanda, que ahí sí cambia de estado, escribe
     * las diferencias y avisa a las salas. */
    const contar = useCallback((bolsa, monto) => correr(`contar-${bolsa.id}`,
        () => marcarConteoBolsa(bolsa.id, monto, saldoDe(bolsa)),
        Math.abs(monto - saldoDe(bolsa)) < 0.01
            ? `${bolsa.folio} cuadró · falta confirmar el conteo`
            : `${bolsa.folio} anotada · falta confirmar el conteo`,
        { recargar: false, conLaFila: parchar }), [correr, parchar]);

    const desmarcar = useCallback((bolsa) => correr(`desmarcar-${bolsa.id}`,
        () => desmarcarConteoBolsa(bolsa.id),
        `${bolsa.folio} vuelve a estar sin contar`,
        { recargar: false, conLaFila: parchar }), [correr, parchar]);

    /* El cierre de la tanda: acá pasa todo lo que antes pasaba bolsa por bolsa
     * —el cambio de estado, la bitácora y el aviso a cada sala—. Después de esto
     * ya no se puede corregir un conteo, sólo resolver su diferencia. */
    const confirmar = useCallback(async (marcadas) => {
        const ok = await correr('confirmar-conteo',
            () => confirmarConteo(marcadas.map((b) => b.id)),
            marcadas.length === 1
                ? 'Conteo confirmado · 1 bolsa cerrada'
                : `Conteo confirmado · ${marcadas.length} bolsas cerradas`);
        if (!ok) return;
        onIrAEtapa?.('finalizadas');
    }, [correr, onIrAEtapa]);

    const resolver = useCallback((bolsa, via, causa, fotoUrl) => correr(`resolver-${bolsa.id}`,
        () => resolverDiferenciaBolsa(bolsa.id, via, causa, fotoUrl),
        `${bolsa.folio} · ${rotuloDeVia(via).toLowerCase()}`,
        // Se pega la fila que vuelve para que la tarjeta cambie al instante, y
        // ADEMÁS se recarga: «Diferencias por resolver» sale de otra consulta
        // (`get_bolsas_con_diferencia`) y sin recargar seguiría mostrando una
        // bolsa que ya se saldó.
        { conLaFila: parchar }), [correr, parchar]);

    // Arma los nodos y los reparte por sala, conservando el orden que ya traía la
    // lista (sala, y dentro de la sala por fecha): un `Map` mantiene el orden de
    // inserción, así que no hace falta volver a ordenar los grupos.
    const conNodo = useCallback((lista, extra) => {
        const porSala = new Map();
        for (const b of lista) {
            const nodo = (
                <Bolsa
                    key={b.id} bolsa={b} personas={personas}
                    rotuloMonto={extra?.rotuloMonto}
                    seleccionada={elegidas.has(b.id)}
                    onSeleccionar={extra?.elegible ? alternar : null}
                    alarma={extra?.alarma}
                    onAbrir={setAbierta}
                    verMontos={verMontos}
                >
                    {extra?.pie?.(b)}
                </Bolsa>
            );
            if (!porSala.has(b.branch_id)) porSala.set(b.branch_id, []);
            porSala.get(b.branch_id).push({ ...b, nodo });
        }
        /* Y dentro de cada sala, por DÍA.
         *
         * «que aparezca cuanto es por dia, y el total de la sucursal y el total
         * del conteo» (usuario, 2026-08-24). Los dos totales de arriba ya
         * estaban; el que faltaba es el del día, y es el que se usa: a
         * administración le llegan las bolsas en tandas por día, y lo que se
         * cuadra contra el papel es «lo del martes».
         *
         * Es el mismo corte que usa el diálogo de entrega, que pregunta por
         * DÍAS y no por bolsas — o sea que la sala manda por día y ahora
         * administración cuenta por día. El `Map` conserva el orden que ya
         * traía la lista (la etapa la ordenó antes), así que no se reordena. */
        return [...porSala.entries()].map(([branchId, sub]) => {
            const porDia = new Map();
            for (const b of sub) {
                if (!porDia.has(b.fecha)) porDia.set(b.fecha, []);
                porDia.get(b.fecha).push(b);
            }
            return {
                branchId,
                nombre: nombreSala[branchId] || `Sucursal ${branchId}`,
                lista: sub,
                dias: [...porDia.entries()].map(([fecha, deEseDia]) => ({ fecha, lista: deEseDia })),
            };
        });
    }, [nombreSala, personas, elegidas, alternar, setAbierta, verMontos]);

    // ── La acción, publicada a la píldora de la vista ──────────────────────
    // No depende de haber marcado bolsas: la entrega pregunta por DÍAS, que es
    // como la sala piensa lo que se lleva.
    //
    // Es de la etapa «En la sala» y por eso sólo sale ahí: entregar una bolsa
    // que ya salió de la sala no es una operación que exista, y ofrecerla desde
    // «Por contar» sería un botón que abre un diálogo con la lista vacía.
    //
    // ⚠️ **«Sacar dinero» ya NO vive acá** (pedido del usuario, 3-sep: «todo
    // debe pasar desde efectivo»). Y no es sólo orden: el diálogo abierto desde
    // esta pantalla iba DERECHO a las bolsas, saltándose el cajón. Desde
    // Efectivo el mismo componente recibe `onSalidaDeCaja`, así que primero
    // busca en el cajón —la regla de `la_salida_sale_primero_del_cajon`— y
    // además la salida queda anotada como vale en la caja, que es lo que hace
    // que el corte deje de esperar ese dinero. Sacándolo desde acá, ese vale no
    // se anotaba: es la cadena que dejó a S2-1229 con una etiqueta de $957.55
    // sobre $497.55 reales el 2-sep.
    //
    // Las otras tres etapas no publican acciones a la píldora, y es deliberado:
    // confirmar la recepción, confirmar el conteo y depositar al banco llevan
    // pegado un NÚMERO —cuántas bolsas y cuánto dinero— que es la mitad de la
    // decisión. Ese número no cabe en una píldora que además tiene que mostrar
    // los filtros, así que esos tres botones se quedan junto a la cifra que
    // están confirmando. Un botón de dinero sin su monto al lado se aprieta a
    // ciegas.
    /* Lo que se ofrece al ENTREGAR no lleva el recorte del período ni del
     * buscador: las bolsas más viejas —las de alarma— son justo las que hay que
     * poder entregar, y con un folio escrito el diálogo ofrecía un pedazo sin
     * decirlo. Y una entrega es de UNA sucursal (`entregar_bolsas` lo exige):
     * con alcance de todas y sin sucursal elegida, el diálogo mezclaba las seis
     * y la base lo rechazaba recién después de escanear el carné. */
    const paraEntregar = useMemo(
        () => deLaSala.filter((b) => b.estado === 'ABIERTA'),
        [deLaSala],
    );
    const salasParaEntregar = useMemo(
        () => new Set(paraEntregar.map((b) => b.branch_id)).size,
        [paraEntregar],
    );
    const aEntregar = useMemo(
        () => (entregando && entregando !== true
            ? paraEntregar.filter((b) => String(b.branch_id) === String(entregando))
            : paraEntregar),
        [paraEntregar, entregando],
    );
    const acciones = useMemo(() => (puedeEntregar && etapa === 'sala' ? [
        {
            key: 'entregar', icon: Send,
            label: salasParaEntregar > 1 ? 'Entregar: elige la sucursal abajo' : 'Entregar dinero',
            rotulo: 'Entregar',
            variant: 'primary', disabled: !paraEntregar.length || salasParaEntregar > 1,
            onClick: () => setEntregando(true),
        },
    ] : VACIO), [puedeEntregar, etapa, paraEntregar.length, salasParaEntregar, setEntregando]);

    // ── El número de cada pestaña, publicado a la píldora del header ───────
    //
    // El contador es el PRECIO de haber partido la pantalla en pestañas: una
    // pestaña cerrada esconde lo suyo, y en un circuito de efectivo lo escondido
    // es dinero parado. Con el número, la fila entera se lee sin abrir nada —
    // que es lo que las cuatro etapas apiladas hacían y lo que no se podía
    // perder al separarlas.
    //
    // Cuenta lo que la pestaña VA A MOSTRAR, filtros incluidos: el mismo período
    // y el mismo buscador que recortan el cuerpo. Un contador que contara el
    // total mandaría a una pestaña que va a salir vacía, que es peor que no
    // tener contador.
    //
    // «Esperando recepción» se pone en rojo cuando hay alguna de más de un día:
    // es el estado más riesgoso del circuito —el dinero no está ni en la sala ni
    // en administración— y es el único cuyo problema no se ve entrando a la
    // pestaña, porque adentro esas bolsas se ven igual que las de hace diez
    // minutos. `Contador` devuelve `null` en cero, así que las pestañas al día
    // no dibujan nada.
    const conteos = useMemo(() => ({
        sala: enSala.length,
        /* SIEMPRE en rojo cuando hay alguna: una diferencia sin causa es lo
           único de esta pantalla que no puede esperar a que alguien pase. Y no
           lleva el recorte del período —salen todas— así que el contador tampoco
           puede depender de las fechas. */
        diferencias: sinResolver.length,
        camino: enCamino.length,
        contar: porContar.length,
        // Lo que la pestaña VA a mostrar, también con la tanda o «Sin resolver».
        finalizadas: archivo.length,
        tonos: {
            camino: enCaminoViejas.length ? 'danger' : undefined,
            diferencias: sinResolver.length ? 'danger' : undefined,
        },
    }), [enSala.length, sinResolver.length, enCamino.length, porContar.length,
        archivo.length, enCaminoViejas.length]);

    useEffect(() => { onConteos?.(conteos); }, [conteos, onConteos]);

    /* Las tandas suben para llenar la ranura de la píldora, que vive en la
     * vista. Sube el par `{value,label}` ya armado y no las filas: la vista no
     * tiene por qué saber cómo se lee una tanda, y el rótulo se escribe una
     * sola vez. */
    const opcionesDeTanda = useMemo(() => tandas.map((t) => ({
        value: String(t.id),
        label: t.folio,
        /* El rango de DÍAS va en el rótulo porque es lo que se pregunta al
         * elegir: «ahí debo poder ver de qué fecha a qué fecha son los conteos,
         * para tener una idea» (usuario, 2026-08-26). El folio no lo dice
         * —`CNT-260826-1` es el día en que se FIRMÓ, no el de las bolsas— así
         * que sin esto hay que abrir cada uno para saber cuál se busca.
         *
         * Va de `sublabel` y no pegado al folio: en una ranura de 220px una
         * sola línea con folio, rango y cuenta se corta justo donde empieza a
         * informar. `LiquidSelect` lo dibuja en segundo renglón y lo busca. */
        sublabel: `${rangoDeDias(t.dia_desde, t.dia_hasta)} · ${t.cuantas} ${Number(t.cuantas) === 1 ? 'bolsa' : 'bolsas'}`,
    })), [tandas]);
    useEffect(() => { onTandas?.(opcionesDeTanda); }, [opcionesDeTanda, onTandas]);
    useEffect(() => () => onTandas?.(VACIO), [onTandas]);

    // ── El carril, publicado a la píldora de la vista ──────────────────────
    // «necesita cards la vista» (usuario, 2026-08-20).
    //
    // ── Y desde el 24-ago NO repiten los números de las pestañas ───────────
    // Las cuatro tarjetas eran «En la sala · En camino · Por contar · Sin
    // resolver», o sea el desglose por etapa. Con las etapas convertidas en
    // pestañas —cada una con su contador— ese carril pasó a decir por segunda
    // vez lo que ya dice la fila de arriba, y §17.0 lo nombra: «un carril que
    // es un desglose por categoría disfrazado de métricas» contesta UNA sola
    // pregunta dibujada como cuatro. Su lugar ya es la navegación.
    //
    // Lo que queda son las TRES cifras que ninguna pestaña contesta, porque
    // cruzan las cuatro:
    //
    //   · cuánto dinero está fuera de administración (sala + camino), que es la
    //     exposición real del circuito y vive repartida en dos pestañas;
    //   · cuántos días lleva la más vieja, que es la alarma — y hasta hoy sólo
    //     se veía entrando a la etapa donde estuviera;
    //   · cuánto quedó sin cuadrar.
    //
    // Son TRES y no cuatro, y el cuarto se cayó midiendo. «Al banco» —lo contado
    // y sin depositar— salía cortado y, sobre todo, ya vive con más peso del
    // que una tarjeta le puede dar: encabeza la pestaña «Finalizadas» a 26px y
    // con su botón al lado. Repetirlo acá costaba ancho a los otros tres.
    //
    // El ancho es la razón concreta y se midió el 2026-08-24: el piso de una
    // tarjeta son 148px (§17.0) y ahí caben ~8 caracteres, así que `$1,224.50`
    // salía `$1,224.` con puntos suspensivos y además un escalón tipográfico
    // más chico que sus vecinas — la fila quedaba despareja. Con tres, cada una
    // llega a 184px a 1512 y el monto se lee entero. Es §17.0 al pie de la
    // letra: «cuántas tarjetas hay lo fija la vista, nunca el dato».
    //
    // Los rótulos son cortos a propósito, y se midieron: el piso de una tarjeta
    // son 148px (§17.0) y ahí entran unos 12 caracteres. «En circulación» (14)
    // salía «En circulaci…» y «Sin depositar» (13) salía «Sin deposita…» — o sea
    // que el rótulo dejaba de nombrar la métrica, que es lo único que hace. Hoy
    // son «Sin recibir» y «Al banco», y el matiz vive en el `sub`, que es
    // exactamente para lo que existe.
    //
    // No filtran al tocarlas, y por eso van sin `onClick`: la etapa ya es la
    // pestaña, y ninguna de estas cuatro cifras ES una etapa — «En circulación»
    // vive en dos a la vez. Una tarjeta que llevara a un sitio parcial diría
    // menos que el número que ya muestra.
    //
    // Los montos siguen a `bolsas_ver_montos` y NO a `bolsas_ver_cards`: son dos
    // preguntas distintas —ver el resumen y ver cuánta plata hay—, y con una
    // sola llave el carril se habría llevado los montos a quien no los ve. Sin
    // montos cada tarjeta cae a su CUENTA, que sigue contestando lo suyo.
    const metricas = useMemo(() => {
        if (!verCards) return VACIO;
        const cifra = (lista) => (verMontos ? formatMoney(suma(lista)) : String(lista.length));
        const cuantas = (n) => `${n} ${n === 1 ? 'bolsa' : 'bolsas'}`;

        const enCirculacion = [...enSala, ...enCamino];
        // La más vieja de lo que sigue pendiente, mirando las TRES etapas: la
        // antigüedad se cuenta desde la fecha del corte, que es cuando ese
        // efectivo dejó de estar en la caja.
        const pendientes = [...enSala, ...enCamino, ...porContar];
        // La regla es del núcleo (`laMasVieja`): la app nativa dice la misma.
        const { bolsa: masVieja, dias: diasMasVieja } = laMasVieja(pendientes);

        return [
            { clave: 'circulacion', icon: HandCoins, label: 'Sin recibir',
              value: cifra(enCirculacion),
              sub: enCirculacion.length
                  ? `${enCirculacion.length} en sucursal o en camino`
                  : 'todo recibido',
              iconBg: 'bg-brand/10', iconCls: 'text-brand-text' },
            { clave: 'masVieja', icon: CalendarDays, label: 'La más vieja',
              value: masVieja ? `${diasMasVieja} d` : '—',
              sub: masVieja
                  ? `${nombreSala[masVieja.branch_id] || 'sin sucursal'} · ${rotularDia(masVieja.fecha)}`
                  : 'sin pendientes',
              iconBg: diasMasVieja >= DIAS_DE_ALARMA ? 'bg-danger/10' : 'bg-surface-card-hover',
              iconCls: diasMasVieja >= DIAS_DE_ALARMA ? 'text-danger-text' : 'text-content-3',
              valueCls: diasMasVieja >= DIAS_DE_ALARMA ? 'text-danger-text' : 'text-content' },
            { clave: 'sinResolver', icon: Scale, label: 'Sin resolver',
              // La ÚNICA baldosa que lleva a algún lado. Las otras tres no son
              // una etapa —«En circulación» vive en dos a la vez— pero ésta sí
              // es una pregunta con respuesta: «cuáles son». Sin esto, el número
              // decía 11 y no había forma de llegar a las 11.
              accionable: sinResolver.length > 0,
              cuantas: sinResolver.length,
              value: verMontos && sinResolver.length
                  ? formatMoney(sinResolver.reduce((a, b) => a + Math.abs(diferenciaDe(b) ?? 0), 0))
                  : String(sinResolver.length),
              sub: sinResolver.length ? `${cuantas(sinResolver.length)} sin cuadrar` : 'todo cuadrado',
              iconBg: sinResolver.length ? 'bg-danger/10' : 'bg-success/10',
              iconCls: sinResolver.length ? 'text-danger-text' : 'text-success-text',
              valueCls: sinResolver.length ? 'text-danger-text' : 'text-success-text' },
            /* La CUARTA, y la que faltaba: el efectivo que se contó en la sala
               y nunca llegó a una bolsa. Es el caso peor del circuito y hasta
               hoy no lo miraba nadie — la función existía sin pantalla.

               Dice los días que NO cuadran, no los que sí: el servidor devuelve
               los dos para poder distinguir «todo bien» de «no cargó», y esa
               distinción se ve en el subtexto («N días revisados»), no en la
               cifra. Una baldosa que dice 0 sobre una lista vacía y sobre una
               lista sana se lee igual, y una de las dos es un problema. */
            { clave: 'invariante', icon: ShieldCheck, label: 'El corte y su bolsa',
              value: invarNoCargo ? '—' : String(diasQueNoCuadran.length),
              sub: invarNoCargo ? 'no se pudo leer' : invariante.length
                  ? (diasQueNoCuadran.length
                      ? `${cuantas(diasQueNoCuadran.length)} sin guardar · ${invariante.length} revisados`
                      : `${invariante.length} ${invariante.length === 1 ? 'día revisado' : 'días revisados'}`)
                  : 'sin días que revisar',
              iconBg: invarNoCargo ? undefined : diasQueNoCuadran.length ? 'bg-danger/10' : 'bg-success/10',
              iconCls: invarNoCargo ? undefined : diasQueNoCuadran.length ? 'text-danger-text' : 'text-success-text',
              valueCls: invarNoCargo ? 'text-content-3' : diasQueNoCuadran.length ? 'text-danger-text' : 'text-success-text' },
        ];
    }, [verCards, verMontos, enSala, enCamino, porContar, sinResolver, nombreSala,
        invariante, diasQueNoCuadran, invarNoCargo]);

    // Sin bolsas leídas no hay tarjetas: «$0.00, todo recibido» sería mentira.
    const sinLeer = falloCarga && !bolsas.length;
    useEffect(() => { onMetricas?.(sinLeer ? VACIO : metricas); }, [metricas, onMetricas, sinLeer]);
    useEffect(() => () => onMetricas?.(VACIO), [onMetricas]);

    useEffect(() => { onAcciones?.(acciones); }, [acciones, onAcciones]);
    // Al salir de la pestaña la píldora tiene que quedar sin ellas: son acciones
    // de Bolsas, no de la vista.
    useEffect(() => () => onAcciones?.([]), [onAcciones]);

    if (cargando) return <LoadingState label="Buscando las bolsas" />;

    const elegidasEnCamino = elegidasDe(enCamino);
    const gruposEnCamino = new Set(enCamino.map((b) => b.branch_id)).size;
    // Cuántas SALAS toca lo elegido. Es lo que decide si el botón de arriba
    // aporta algo: con una sola sala el de su encabezado ya hace exactamente
    // eso, y al lado de las casillas.
    const salasElegidasEnCamino = new Set(elegidasEnCamino.map((b) => b.branch_id)).size;

    return (
        <div className="space-y-6">
            {/* Normalmente no dibuja NADA: la pantalla se pone al día sola y
                decirlo era ruido. Sólo habla si nada la refrescó en tres
                minutos —red caída, pestaña que estuvo dormida—, que es el único
                caso donde una lista congelada se ve igual que una al día. */}
            <Frescura leidoEn={leidoEn} refrescando={refrescando}
                pausado={!refrescoActivo} onRecargar={recargarEnSilencio} />

            {falloCarga && (
                <Notice variant="danger" icon={AlertTriangle}
                    action={(
                        <Button variant="secondary" size="sm" loading={refrescando}
                            onClick={recargarEnSilencio}>
                            Reintentar
                        </Button>
                    )}>
                    No se pudieron cargar las bolsas.{bolsas.length ? ' Lo que ves puede no estar al día.' : ''}
                </Notice>
            )}

            {difNoCargo && !falloCarga && etapa !== 'diferencias' && (
                <Notice variant="danger" icon={AlertTriangle}
                    action={(
                        <Button variant="secondary" size="sm" loading={refrescando}
                            onClick={recargarEnSilencio}>
                            Reintentar
                        </Button>
                    )}>
                    No se pudieron leer las bolsas con diferencia.
                </Notice>
            )}

            {/* ── El corte que cuadró y su dinero que no llegó ────────────────
                El caso PEOR del circuito, y el único que ninguna otra cifra de
                la pantalla puede delatar: un corte confirmado dice que había
                $X en efectivo, y las bolsas de ese día suman menos. El corte
                cuadró, la bolsa cuadró, y falta plata.

                Va arriba de todo y en las cuatro etapas porque no pertenece a
                ninguna: el hueco está entre la caja y la bolsa, o sea antes de
                que empiece cualquiera de ellas.

                Nombra los días uno por uno. La baldosa dice cuántos son, y una
                cifra sin forma de llegar a lo que cuenta es la mitad de un
                aviso — es la lección de «Sin resolver», que decía 11 y no había
                manera de ver las 11.

                Va con `bloque` porque son siete renglones: sin eso el radio del
                aviso es el de un botón, que en el tema Liquid vale 9999px, y la
                caja sale como un óvalo con las esquinas comiéndose el texto. Ver
                el encabezado de `Notice`. */}
            {diasQueNoCuadran.length > 0 && (
                <Notice variant="danger" icon={AlertTriangle} bloque>
                    <span className="font-bold">
                        {ningunaBolsa
                            ? (diasQueNoCuadran.length === 1
                                ? 'Un día cerró sin guardar nada del efectivo que declaró el corte'
                                : `${diasQueNoCuadran.length} días cerraron sin guardar nada del efectivo que declaró el corte`)
                            : soloDeMas
                                ? (diasQueNoCuadran.length === 1
                                    ? 'Un día cerró con más efectivo guardado del que declaró el corte'
                                    : `${diasQueNoCuadran.length} días cerraron con más efectivo guardado del que declaró el corte`)
                                : soloDeMenos
                                    ? (diasQueNoCuadran.length === 1
                                        ? 'Un día cerró con menos efectivo guardado del que declaró el corte'
                                        : `${diasQueNoCuadran.length} días cerraron con menos efectivo guardado del que declaró el corte`)
                                    : `${diasQueNoCuadran.length} días no cuadran entre lo que declaró el corte y lo que se guardó`}
                    </span>
                    <span className="block mt-1 font-normal text-content-2">
                        {ningunaBolsa
                            ? `Esos días se confirmó el corte y no se abrió ninguna bolsa. Averigua qué
                               se hizo con ese dinero en la sucursal.`
                            : soloDeMas
                                ? `El corte y las bolsas cuadraron, pero se guardó de más. Suele ser el mismo
                                   efectivo contado dos veces. Revisa las bolsas de esa sucursal antes de que salgan.`
                                : `El corte y las bolsas cuadraron, pero se guardó menos. Revisa la caja de esa sucursal.`}
                    </span>
                    <span className="block mt-2.5 border-t border-danger/20 pt-2 space-y-1">
                        {diasQueNoCuadran.map((d) => {
                            const sinBolsa = Number(d.bolsas) === 0;
                            return (
                                <span key={`${d.branch_id}-${d.fecha}`}
                                    className="flex items-baseline justify-between gap-3 text-caption font-normal text-content-2">
                                    <span className="min-w-0 truncate">
                                        {nombreSala[d.branch_id] || 'Sucursal'} · {rotularDia(d.fecha)}
                                    </span>
                                    <span className="shrink-0 tabular-nums">
                                        {verMontos
                                            ? (sinBolsa
                                                ? `${formatMoney(d.declarado)} sin guardar · ninguna bolsa`
                                                : `${Number(d.descuadre) > 0 ? 'sobran' : 'faltan'} ${formatMoney(Math.abs(Number(d.descuadre)))} de ${formatMoney(d.declarado)} · ${d.bolsas} ${Number(d.bolsas) === 1 ? 'bolsa' : 'bolsas'}`)
                                            : (sinBolsa
                                                ? 'ninguna bolsa'
                                                : `${d.bolsas} ${Number(d.bolsas) === 1 ? 'bolsa' : 'bolsas'} guardadas`)}
                                    </span>
                                </span>
                            );
                        })}
                    </span>
                </Notice>
            )}

            {/* Lo que el rango dejó afuera se DICE. Es la contraparte de que el
                período ahora recorte también lo pendiente: sin este aviso, una
                bolsa que lleva tres semanas en una sala desaparecería de la
                pantalla por mover unas fechas, y nada en pantalla lo delataría —
                que es exactamente el modo en que este circuito puede perder
                dinero sin un error. El botón trae el rango hasta la más vieja. */}
            {/* El aviso va en el `action` del canónico —texto a la izquierda,
                botón a la derecha— y no con el botón metido en el cuerpo, que es
                como salió primero: una caja del ancho de la pantalla, casi vacía,
                con el botón colgando en su propio renglón. «Ese aviso nada que
                ver, se ve súper mal» (usuario, 2026-08-20).

                Y sólo sale cuando además HAY algo en pantalla. Si el rango no
                trae nada, lo dice el vacío de abajo: dos textos diciendo lo mismo
                sobre una pantalla en blanco es de lo que se quejaba. */}
            {pendientesFuera.length > 0 && !vacioTotal && etapa !== 'todas' && (
                <Notice variant="warning" icon={AlertTriangle}
                    action={onAmpliarPeriodo && masViejaFuera ? (
                        <Button variant="secondary" size="sm" icon={CalendarDays}
                            onClick={() => onAmpliarPeriodo(masViejaFuera)}>
                            Ver todas
                        </Button>
                    ) : null}>
                    {pendientesFuera.length === 1 ? 'Una bolsa pendiente' : `${pendientesFuera.length} bolsas pendientes`}
                    {verMontos && ` por ${formatMoney(suma(pendientesFuera))}`}
                    {' '}quedaron fuera de estas fechas y siguen esperando.
                </Notice>
            )}

            {/* Una diferencia sin cuadrar es lo ÚNICO que sale en las cuatro
                pestañas, y es a propósito: vive en «Finalizadas», o sea en la
                que menos se abre, y es la que no puede esperar a que alguien
                pase por ahí. Un aviso que sólo aparece donde ya estás mirando
                no avisa nada.

                El botón lleva a la pestaña donde están. Antes abría la sección
                plegada y hacía scroll; hoy cambia de pestaña, que además deja la
                dirección apuntando ahí — se puede pasar el enlace. Y no sale en
                «Finalizadas», donde el botón llevaría al sitio donde ya se
                está. */}
            {alcanceTodos && sinResolver.length > 0 && etapa !== 'finalizadas'
                && etapa !== 'diferencias' && (
                <Notice variant="danger" icon={AlertTriangle}
                    action={(
                        <Button variant="secondary" size="sm" icon={Scale}
                            onClick={() => onIrAEtapa?.('diferencias')}>
                            Ver
                        </Button>
                    )}>
                    <span className="font-bold">
                        {sinResolver.length === 1
                            ? 'Hay una bolsa contada que no cuadró y sigue sin resolver'
                            : `Hay ${sinResolver.length} bolsas contadas que no cuadraron y siguen sin resolver`}
                    </span>
                    <span className="block mt-0.5 font-normal text-content-2">
                        Están en «Diferencias».
                    </span>
                </Notice>
            )}

            {/* ── La pestaña «Diferencias»: la sala CONTESTA ─────────────────
                «al entregarlos ya no es responsabilidad de la sala, solo que les
                aparezca si se reporta una diferencia encontrada en alguna bolsa
                de efectivo, para buscar solucion» (usuario, 2026-08-24), y el
                2026-08-26: «ellos deben de poder justificar esa diferencia, que
                llegue notificación con la opción de contestar y explicar. y en
                las bolsas de efectivo que tengan un apartado de esto».

                ── Lo que faltaba NO era el permiso ni el aviso ────────────────
                Los dos existían y estaban bien. `confirmar_conteo` le avisa a la
                sala desde el 15-ago, con el folio y cuánto faltó; y
                `resolver_diferencia_bolsa` acepta a quien tenga `bolsas` con
                `can_edit` sobre una bolsa de SU sucursal, que es exactamente lo
                que tienen los cuatro cargos de sala.

                Lo que fallaba era el DESTINO. El aviso apuntaba a
                `/bolsas?tab=finalizadas`, y esa pestaña es `soloAdmin`: la sala
                tocaba la notificación y caía en «En la sala», donde su bolsa ya
                no está porque se contó hace días. Y acá abajo, esta misma lista
                estaba metida dentro de esa pestaña, sin contador y sin botón —
                el comentario viejo decía «sin botón de resolver: eso lo decide
                quien contó», que es la línea que el usuario corrigió.

                Hoy es su propia pestaña, con su contador en rojo, y el aviso
                apunta ahí.

                ── El monto se ve aunque falte `bolsas_ver_montos` ────────────
                Deliberado, y ya era así antes de la pestaña: ese permiso esconde
                cuánto efectivo hay en juego —para no publicar el dinero en
                sala—, no cuánto falta en la bolsa propia. Buscar $8 y buscar
                $600 son dos búsquedas distintas. Lo que sigue sin verse es el
                saldo de la bolsa, que es lo que el permiso protege. */}
            {etapa === 'diferencias' && (
                sinResolver.length === 0 ? (
                    <EmptyState fallo={falloCarga || difNoCargo} icon={Scale} title="Sin diferencias por resolver"
                        subtitle={alcanceTodos
                            ? 'Cuando una tanda deje una diferencia sin causa anotada, aparece aquí.'
                            : 'Si una bolsa de la sucursal no cuadra al contarla, aparece aquí y te llega un aviso.'} />
                ) : (
                <section className="space-y-2">
                    <div className="flex items-baseline justify-between gap-3 px-1 flex-wrap">
                        <TituloDeSeccion nivel="tarjeta" className="flex items-center gap-2">
                            <Scale size={15} className="text-danger-text" />
                            Diferencias por resolver
                        </TituloDeSeccion>
                        <span className="text-caption text-content-3 tabular-nums">
                            {sinResolver.length} {sinResolver.length === 1 ? 'bolsa' : 'bolsas'}
                        </span>
                    </div>
                    <p className="text-caption text-content-3 px-1">
                        {alcanceTodos
                            ? 'Bolsas que se contaron y no cuadraron, y todavía no tienen causa anotada. Salen TODAS, sin importar el período.'
                            : 'Estas bolsas se contaron y el dinero no coincidió. Anota qué pasó.'}
                    </p>
                    <div className="grid gap-2 grid-cols-1 xl:grid-cols-2">
                        {sinResolver.map((b) => {
                            const dif = diferenciaDe(b);
                            return (
                                <Bolsa key={b.id} bolsa={b} sala={nombreSala[b.branch_id]}
                                    rotuloMonto="Debía haber"
                                    personas={personas} onAbrir={setAbierta} verMontos={verMontos}>
                                    <Badge variant={dif < 0 ? 'danger' : 'warning'} size="sm" dot
                                        className="whitespace-nowrap">
                                        {`${dif < 0 ? 'Faltó' : 'Sobró'} ${formatMoney(Math.abs(dif))}`}
                                    </Badge>
                                    <span className="text-caption text-content-3">
                                        Contada el {selloDeTiempo(b.contado_at)}
                                    </span>
                                    {(puedeContar || puedeEntregar) && (
                                        <Resolver bolsa={b} ocupado={ocupado === `resolver-${b.id}`}
                                            onResolver={resolver}
                                            salaId={b.branch_id} userId={user?.id} />
                                    )}
                                </Bolsa>
                            );
                        })}
                    </div>
                </section>
                )
            )}

            {/* La pestaña «Diferencias» ya se dibujó entera arriba —con su propio
                vacío— así que acá se corta: el vacío del período hablaría de
                bolsas que esa pestaña ni mira, porque las diferencias salen sin
                importar el rango. */}
            {/* «Todas» se dibuja entera aparte: su propia consulta, su propia
                tabla y su propio vacío. */}
            {etapa === 'todas' && alcanceTodos && (
                <Suspense fallback={<LoadingState label="Buscando las bolsas" />}>
                    <TodasLasBolsas desde={desde} hasta={hasta} sala={sala} busqueda={busqueda}
                        nombreSala={nombreSala} verMontos={verMontos} onAbrir={setAbierta}
                        version={leidoEn} filtro={filtroTodas} onFiltro={onFiltroTodas}
                        onMetricas={onMetricasTodas} onOpciones={onOpcionesTodas} />
                </Suspense>
            )}

            {etapa === 'diferencias' || etapa === 'todas' || (falloCarga && !bolsas.length) ? null : vacioTotal ? (
                <EmptyState
                    icon={Package}
                    title="Sin bolsas en estas fechas"
                    subtitle={pendientesFuera.length
                        ? `${pendientesFuera.length === 1 ? 'La bolsa pendiente que hay está' : `Las ${pendientesFuera.length} bolsas pendientes que hay están`} fuera del rango${verMontos ? ` y suman ${formatMoney(suma(pendientesFuera))}` : ''}.`
                        : alcanceTodos
                            ? 'Ninguna sucursal guardó efectivo en este período.'
                            : 'Esta sucursal no guardó efectivo en este período.'}
                    action={onAmpliarPeriodo && masViejaFuera ? (
                        <Button variant="secondary" icon={CalendarDays}
                            onClick={() => onAmpliarPeriodo(masViejaFuera)}>
                            Ver todas las pendientes
                        </Button>
                    ) : null}
                />
            ) : (<>
            {/* ── 1. En la sala ─────────────────────────────────────────── */}
            {etapa === 'sala' && (
            <Etapa
                icon={Package}
                titulo="En la sucursal"
                ayuda="Nacen solas al confirmar el corte. La etiqueta se imprime aquí y se pega a la bolsa."
                grupos={conNodo(enSala, {
                    // Sin casilla: entregar dejó de elegirse bolsa por bolsa
                    // —el diálogo pregunta por DÍAS— y una casilla que ya no
                    // manda a ningún lado es adorno, no control.
                    alarma: true,
                    pie: (b) => (
                        <div className="flex items-center justify-end gap-1.5 shrink-0 ml-auto">
                            <Button variant="secondary" size="sm" icon={Printer}
                                loading={ocupado === `imprimir-${b.id}`}
                                onClick={async () => {
                                    setOcupado(`imprimir-${b.id}`);
                                    try {
                                        await imprimir(b, { cerradaPor: nombrePersona.get(b.cerrada_por) });
                                    } catch (err) {
                                        showToast?.('No se pudo imprimir', mensajeAmigable(err, 'Vuelve a intentar en un momento.'), 'error');
                                    } finally {
                                        setOcupado(null);
                                        cargar({ silencioso: true });
                                    }
                                }}>
                                {b.etiqueta_impresa_at ? 'Reimprimir' : 'Imprimir etiqueta'}
                            </Button>
                        </div>
                    ),
                })}
                total={enSala.length} montoTotal={suma(enSala)}
                accionDeGrupo={puedeEntregar && salasParaEntregar > 1 ? (g) => (
                    <Button variant="secondary" size="sm" icon={Send}
                        onClick={() => setEntregando(g.branchId)}>
                        Entregar
                    </Button>
                ) : null}
                verMontos={verMontos}
                vacio={pendientesFuera.length ? "Sin efectivo esperando en las sucursales en estas fechas" : "Sin efectivo esperando en las sucursales"}
            />
            )}

            {/* Las tres etapas siguientes son de ADMINISTRACIÓN: confirmar la
                recepción y contar el dinero exigen `bolsas_conteo`, y el archivo
                de contadas es de las seis salas. Con alcance de una sala la
                pantalla termina en «En la sala». */}
            {alcanceTodos && (<>
            {etapa === 'camino' && (<>
            {/* ── 2. Esperando recepción ──────────────────────────────────
                Es el estado MÁS riesgoso del circuito —la bolsa no está en la
                sala ni en administración, la tiene una persona en el camino— y
                era el único sin alarma: la de los 4 días sólo mira las que están
                en la sala. Una bolsa entregada que nunca llegó se veía igual que
                una entregada hace diez minutos. */}
            {alcanceTodos && enCaminoViejas.length > 0 && (
                <Notice variant="warning" icon={AlertTriangle}>
                    <span className="font-bold">
                        {enCaminoViejas.length === 1
                            ? 'Una bolsa lleva más de un día entregada y sin recibir'
                            : `${enCaminoViejas.length} bolsas llevan más de un día entregadas y sin recibir`}
                    </span>
                    <span className="block mt-0.5 font-normal text-content-2">
                        {verMontos && `Suman ${formatMoney(suma(enCaminoViejas))}. `}
                        Ese dinero ya salió de la sucursal y nadie ha confirmado que llegó.
                    </span>
                </Notice>
            )}

            <Etapa
                icon={Send}
                titulo="Esperando recepción"
                ayuda="Ya salieron de la sucursal. Confirma cuántas llegaron. El dinero se cuenta después."
                grupos={conNodo(enCamino, { elegible: puedeContar })}
                total={enCamino.length} montoTotal={suma(enCamino)}
                /* Tres caminos, del más usado al más raro (usuario, 2026-08-24:
                   «recibir todo de un solo tambien»):
                     · llegó todo → un botón;
                     · llegó lo de una sala → el botón de su encabezado;
                     · faltó alguna → las casillas, que es el caso excepcional.
                   El de «todo» sólo sale cuando hay más de una sala: con una
                   sola sería el mismo botón dos veces.
                   Y por lo mismo, desde que el botón de la sala obedece a las
                   casillas, el de arriba sólo sale cuando lo elegido cruza dos
                   salas: si todo lo marcado es de Salud 1, el de su encabezado
                   ya dice «Recibir las 6» y repetirlo arriba es el mismo botón
                   dos veces, uno de ellos lejos de las casillas que lo mandan. */
                accion={puedeContar && ((elegidasEnCamino.length > 0 && salasElegidasEnCamino > 1) ? (
                    <Button variant="primary" size="sm" icon={Inbox} loading={ocupado === 'recibir'}
                        onClick={() => recibir(elegidasEnCamino)}>
                        Confirmar recepción de {elegidasEnCamino.length}
                        {verMontos ? ` · ${formatMoney(suma(elegidasEnCamino))}` : ''}
                    </Button>
                ) : (elegidasEnCamino.length === 0 && enCamino.length > 0 && gruposEnCamino > 1 && (
                    <Button variant="primary" size="sm" icon={Inbox} loading={ocupado === 'recibir'}
                        onClick={() => recibir(enCamino)}>
                        Confirmar las {enCamino.length} que llegaron
                    </Button>
                )))}
                /* Y el botón de la sala recibe LO ELEGIDO cuando hay algo
                   elegido ahí: es el control que está al lado de las casillas,
                   así que es el que tiene que obedecerlas. */
                accionDeGrupo={puedeContar ? (g, enJuego, parcial) => (
                    <Button variant="secondary" size="sm" icon={Inbox}
                        loading={ocupado === 'recibir'}
                        onClick={() => recibir(enJuego)}>
                        {enJuego.length === 1
                            ? (parcial ? 'Recibir la elegida' : 'Recibir')
                            : `Recibir las ${enJuego.length}`}
                    </Button>
                ) : null}
                elegidasDe={puedeContar ? elegidasDe : null}
                verMontos={verMontos}
                vacio={pendientesFuera.length ? "Nada en camino en estas fechas" : "Nada en camino"}
            />
            </>)}

            {/* ── 3. Por contar ─────────────────────────────────────────── */}
            {etapa === 'contar' && (
            <Etapa
                icon={Banknote}
                titulo="Por contar"
                ayuda="Cuenta sucursal por sucursal y día por día. Nada se cierra hasta que confirmes el conteo. Antes puedes contar de nuevo."
                /* El cuadre de la tanda, no un botón suelto. Las tres cifras
                   van juntas y en el orden en que se leen —lo que debía haber,
                   lo que se contó, la resta— porque separadas obligan a
                   restarlas de memoria justo antes de firmar. Sin
                   `bolsas_ver_montos` no hay cifras y queda el botón, que es lo
                   que esa decisión vieja del usuario ya implicaba. */
                accion={puedeContar && marcadas.length > 0 && (
                    <>
                    <div data-surface="card" className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 px-4 py-3">
                        {verMontos && (
                            <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
                                <div>
                                    <div className="text-micro font-black uppercase tracking-widest text-content-3">
                                        Debía haber
                                    </div>
                                    <div className="text-title font-bold tabular-nums text-content-2 leading-none mt-1">
                                        {formatMoney(cuadreDeLaTanda.esperado)}
                                    </div>
                                </div>
                                <div>
                                    <div className="text-micro font-black uppercase tracking-widest text-content-3">
                                        Se contó
                                    </div>
                                    <div className="text-display font-black tabular-nums text-content leading-none mt-1">
                                        {formatMoney(cuadreDeLaTanda.contado)}
                                    </div>
                                    <div className="text-caption text-content-2 mt-1.5">
                                        en {marcadas.length} {marcadas.length === 1 ? 'bolsa' : 'bolsas'}
                                    </div>
                                </div>
                                <div>
                                    <div className="text-micro font-black uppercase tracking-widest text-content-3">
                                        Diferencia
                                    </div>
                                    {/* El cero se dice «Cuadra» y no «$0.00»: quien
                                        mira esto quiere una respuesta, no una cifra
                                        que hay que interpretar. */}
                                    {Math.abs(cuadreDeLaTanda.diferencia) < 0.01 ? (
                                        <div className="text-title font-black text-success-text leading-none mt-1">
                                            Cuadra
                                        </div>
                                    ) : (
                                        <div className={`text-title font-black tabular-nums leading-none mt-1 whitespace-nowrap
                                            ${cuadreDeLaTanda.diferencia < 0 ? 'text-danger-text' : 'text-warning-text'}`}>
                                            {`${cuadreDeLaTanda.diferencia < 0 ? '−' : '+'}${formatMoney(Math.abs(cuadreDeLaTanda.diferencia))}`}
                                        </div>
                                    )}
                                    {descuadradas.length > 0 && (
                                        <div className="text-caption text-content-2 mt-1.5">
                                            {descuadradas.length === 1
                                                ? '1 bolsa no cuadra'
                                                : `${descuadradas.length} bolsas no cuadran`}
                                            {sinCausa.length > 0 && descuadradas.length > sinCausa.length
                                                && ` · ${sinCausa.length} sin causa`}
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                        {/* El botón va SOLO a la derecha, siempre en el mismo
                            sitio. Los avisos vivían pegados a su costado y eso
                            está mal por dos motivos: corren el botón de lugar
                            según cuántos haya —o sea que su posición depende del
                            estado de los datos—, y un párrafo suelto al lado de
                            una acción no es el canónico de aviso del portal.
                            Ahora bajan a un `Notice`, que es donde el portal
                            pone lo que hay que saber antes de apretar. */}
                        <Button variant="primary" size="sm" icon={ShieldCheck}
                            className="ml-auto"
                            loading={ocupado === 'confirmar-conteo'}
                            onClick={() => confirmar(marcadas)}>
                            Confirmar el conteo · {marcadas.length}
                            {marcadas.length === 1 ? ' bolsa' : ' bolsas'}
                        </Button>
                    </div>
                    {/* Los dos avisos, en un solo `Notice`. Van juntos porque
                        son la misma pregunta —«¿qué me llevo por delante si
                        confirmo ahora?»— y separados en dos cajas se leen como
                        dos problemas distintos.

                        El tono lo decide lo que falta: si hay bolsas sin contar
                        se cierra una tanda incompleta y eso es una advertencia;
                        si sólo faltan causas, es información — la causa se puede
                        anotar después, en «Contadas», y nada se pierde. */}
                    {(sinMarcar.length > 0 || sinCausa.length > 0) && (
                        <Notice
                            variant={sinMarcar.length > 0 ? 'warning' : 'info'}
                            icon={sinMarcar.length > 0 ? AlertTriangle : Scale}
                        >
                            {sinMarcar.length > 0 && (
                                <span className="block">
                                    <b className="font-bold">
                                        {sinMarcar.length === 1
                                            ? 'Queda 1 bolsa sin contar'
                                            : `Quedan ${sinMarcar.length} bolsas sin contar`}
                                    </b>
                                    {' '}· solo se cierran las contadas.
                                </span>
                            )}
                            {sinCausa.length > 0 && (
                                <span className="block mt-0.5 font-normal text-content-2">
                                    {sinCausa.length === 1
                                        ? 'Una bolsa no cuadra y todavía no tiene causa anotada.'
                                        : `${sinCausa.length} bolsas no cuadran y todavía no tienen causa anotada.`}
                                    {' '}Puedes anotarla aquí antes de confirmar, con su foto si hace falta.
                                </span>
                            )}
                        </Notice>
                    )}
                    </>
                )}
                grupos={conNodo(porContar, {
                    rotuloMonto: 'Debe haber',
                    pie: (b) => (puedeContar ? (
                        <Conteo bolsa={b}
                            ocupado={ocupado === `contar-${b.id}`}
                            ocupadoDesmarcar={ocupado === `desmarcar-${b.id}`}
                            ocupadoResolver={ocupado === `resolver-${b.id}`}
                            onContar={contar} onDesmarcar={desmarcar} onResolver={resolver}
                            puedeResolver={puedeContar || puedeEntregar}
                            salaId={b.branch_id} userId={user?.id}
                            verMontos={verMontos} />
                    ) : null),
                })}
                total={porContar.length} montoTotal={suma(porContar)}
                verMontos={verMontos}
                vacio={pendientesFuera.length ? "Nada pendiente de contar en estas fechas" : "Nada pendiente de contar"}
            />
            )}

            {/* ── FINALIZADAS: el depósito, el archivo y los depósitos ─────
                Es la única pestaña que lleva más de un bloque, y por eso es la
                única donde el plegado sigue existiendo: acá sí hay algo con qué
                compartir la pantalla. */}
            {etapa === 'finalizadas' && (<>

            {/* ── El depósito al banco ─────────────────────────────────────
                Lo que sigue después de confirmar un conteo, y por eso va DESPUÉS
                de «Por contar» y antes del archivo: es trabajo pendiente, no
                historia.

                No se dibuja como etapa porque no lo es — las bolsas ya están
                contadas y siguen en «Contadas». Esto es la decisión de cuánto de
                todo eso se lleva al banco hoy.

                Viene sin rango a propósito: efectivo confirmado que nadie
                depositó es un pendiente, y un pendiente no puede desaparecer por
                mover unas fechas. */}
            {puedeContar && porDepositarNoCargo && !falloCarga && (
                <Notice variant="danger" icon={AlertTriangle}
                    action={(
                        <Button variant="secondary" size="sm" loading={refrescando}
                            onClick={recargarEnSilencio}>
                            Reintentar
                        </Button>
                    )}>
                    No se pudo leer el efectivo contado y sin cerrar.
                </Notice>
            )}
            {puedeContar && porDepositar.length > 0 && (
                <div data-surface="card" className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 px-4 py-3">
                    <div>
                        <div className="text-micro font-black uppercase tracking-widest text-content-3">
                            Contado y sin cerrar
                        </div>
                        {verMontos ? (
                            <div className="text-display font-black tabular-nums text-content leading-none mt-1">
                                {formatMoney(porDepositar.reduce((a, b) => a + Number(b.contado || 0), 0))}
                            </div>
                        ) : (
                            <div className="text-display font-black tabular-nums text-content leading-none mt-1">
                                {porDepositar.length}
                            </div>
                        )}
                        <div className="text-caption text-content-2 mt-1.5">
                            en {porDepositar.length} {porDepositar.length === 1 ? 'bolsa' : 'bolsas'}
                        </div>
                    </div>
                    {/* «Finalizar» y no «Depósito al banco»: desde el
                        2026-08-26 el efectivo contado tiene DOS salidas —al
                        banco, o entregado en mano a administración— y el botón
                        que nombra una sola de ellas es el que dejaba una bolsa
                        atrapada en «pendiente» cuando alguien ya se había
                        llevado el dinero. */}
                    <Button variant="primary" size="sm" icon={Landmark}
                        onClick={() => setDepositando(true)}>
                        Finalizar el efectivo
                    </Button>
                </div>
            )}

            {/* ── El archivo de los CONTEOS ────────────────────────────────
                Va ANTES de «Contadas» y arranca abierto, porque es la pregunta
                que se hace primero: qué tandas se firmaron, con qué cuadre y
                quién las contó. La lista bolsa por bolsa quedó abajo como el
                detalle, que es lo que era.

                Detrás de `bolsas_ver_montos` va la sección ENTERA y no sólo las
                cifras, igual que los depósitos: «CNT-260826-1 · 43 bolsas» sin
                montos no contesta ninguna de las preguntas por las que existe. */}
            {verMontos && (
                <Suspense fallback={null}>
                    <ConteosDeBolsas lista={tandas} cargando={cargando} error={tandasNoCargo}
                        conteoId={conteoId}
                        plegada={cerradas.has('conteos')}
                        onPlegar={() => plegar('conteos')} />
                </Suspense>
            )}

            {/* ── 4. Contadas ───────────────────────────────────────────── */}
            <Etapa
                icon={soloSinResolver ? Scale : ShieldCheck}
                /* Con el filtro puesto la sección deja de ser el archivo, así
                   que deja de llamarse así: decir «Contadas» sobre once bolsas
                   elegidas por otra cosa sería el rótulo mintiendo sobre lo que
                   hay debajo. Y la ayuda avisa lo que más importa — que ahí
                   NO manda el período. */
                titulo={soloSinResolver ? 'Diferencias por resolver' : 'Contadas'}
                ayuda={soloSinResolver
                    ? 'Contadas que no cuadraron y siguen sin resolver. Salen todas, de cualquier fecha. Anota qué pasó en cada una.'
                    : `El historial ${rangoEnPalabras}, por la fecha en que se contaron.${
                        sinResolverFuera.length
                            ? ` Además ${sinResolverFuera.length === 1 ? 'sale una bolsa sin resolver de fuera' : `salen ${sinResolverFuera.length} bolsas sin resolver de fuera`} de estas fechas.`
                            : ''}`}
                grupos={conNodo(archivo, {
                    rotuloMonto: 'Debía haber',
                    pie: (b) => {
                        const dif = diferenciaDe(b);
                        const cuadra = Math.abs(dif ?? 0) < 0.01;
                        return (
                            <>
                                {cuadra
                                    ? <Badge variant="success" size="sm" icon={CheckCircle2}>Cuadró</Badge>
                                    : (
                                        <Badge variant={dif < 0 ? 'danger' : 'warning'} size="sm" dot
                                            className="whitespace-nowrap">
                                            {`${dif < 0 ? 'Faltó' : 'Sobró'}${verMontos ? ` ${formatMoney(Math.abs(dif))}` : ''}`}
                                        </Badge>
                                    )}
                                {b.dif_at && (
                                    <Badge variant="neutral" size="sm">{rotuloDeVia(b.dif_via)}</Badge>
                                )}
                                {!cuadra && !b.dif_at && (puedeContar || puedeEntregar) && (
                                    <Resolver bolsa={b} ocupado={ocupado === `resolver-${b.id}`}
                                        onResolver={resolver}
                                        salaId={b.branch_id} userId={user?.id} />
                                )}
                                {(b.dif_causa || b.dif_foto_url) && (
                                    <span className="flex items-center gap-2 w-full min-w-0">
                                        {b.dif_causa && (
                                            <span className="text-caption text-content-3 truncate">
                                                {b.dif_causa} · {selloDeTiempo(b.dif_at)}
                                            </span>
                                        )}
                                        <VerRespaldo url={b.dif_foto_url} />
                                    </span>
                                )}
                            </>
                        );
                    },
                })}
                total={archivo.length} montoTotal={suma(archivo)} rotuloTotal="debía haber"
                verMontos={verMontos}
                plegada={cerradas.has('contadas')} onPlegar={() => plegar('contadas')}
                vacio={soloSinResolver ? 'Todas las contadas están resueltas' : 'Sin bolsas contadas en estas fechas'}
            />

            {/* ── El archivo de los depósitos ──────────────────────────────
                Va al final y ARRANCA CERRADO. «Contadas» dejó de arrancar así
                el 2026-08-24 —quien abre esta pestaña vino a ver el archivo— y
                esto no: es la OTRA pregunta, la de cuadrar contra el banco, y
                sólo se abre cuando toca hacerla.

                Detrás de `bolsas_ver_montos` va la sección ENTERA y no sólo las
                cifras: «DEP-260824-1, 8 bolsas» sin montos no contesta ninguna
                de las preguntas por las que existe. */}
            {verMontos && (
                <Suspense fallback={null}>
                    <DepositosAlBanco key={versionDepositos} desde={desde} hasta={hasta} nombreSala={nombreSala}
                        plegada={cerradas.has('depositos')}
                        onPlegar={() => plegar('depositos')} />
                </Suspense>
            )}

            </>)}

            </>)}

            </>)}

            {abierta && (
                <Suspense fallback={null}>
                    <DetalleDeBolsa
                        bolsa={abierta}
                        sala={abierta ? nombreSala[abierta.branch_id] : ''}
                        // Quién GUARDÓ el dinero, no quién está mirando: al
                        // anular un vale la etiqueta se reimprime desde ahí
                        // adentro, y sin esto el «Guardo» del papel nuevo
                        // saldría con el nombre de quien anuló.
                        cerradaPor={nombrePersona.get(abierta.cerrada_por)}
                        onClose={() => setAbierta(null)}
                        onCambio={recargarEnSilencio}
                    />
                </Suspense>
            )}

            {depositando && (
                <Suspense fallback={null}>
                    <DepositoAlBanco
                        abierto={depositando}
                        bolsas={porDepositar}
                        personas={empleados}
                        onClose={() => setDepositando(false)}
                        onHecho={() => { recargarEnSilencio(); setVersionDepositos((v) => v + 1); }}
                    />
                </Suspense>
            )}

            {entregando && (
                <Suspense fallback={null}>
                    <EntregaDeBolsas
                        abierto={!!entregando}
                        bolsas={aEntregar}
                        saldoDe={saldoDe}
                        verMontos={verMontos}
                        nombreSala={aEntregar.length ? nombreSala[aEntregar[0].branch_id] : ''}
                        onClose={() => setEntregando(false)}
                        onHecho={trasLaEntrega}
                    />
                </Suspense>
            )}

        </div>
    );
}
