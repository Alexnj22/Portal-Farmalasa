import React, { useCallback, useEffect, useMemo, useState, lazy, Suspense, useRef } from 'react';
import AvisoDeFalta from '../common/AvisoDeFalta';
import { irAlCampo } from '../../plataforma/irAlCampo';
import useBorrador from '@nucleo/hooks/useBorrador';
import { AlertTriangle, ArrowLeft, ArrowRight, HandCoins, Package, ScanLine } from 'lucide-react';
import Button from '../common/Button';
import Checkbox from '../common/Checkbox';
import FileField from '../common/FileField';
import IdentidadDeQuienRetira from './IdentidadDeQuienRetira';
import LiquidModal from '../common/LiquidModal';
import LiquidSelect from '../common/LiquidSelect';
import Notice from '../common/Notice';
import AvisoDeBorrador from '../common/AvisoDeBorrador';
import PortalInput from '../common/PortalInput';
import PortalTextarea from '../common/PortalTextarea';
import {
    boletaYaRegistrada, diaDeLaClave, fetchConceptosDeOtroLado, fetchEntidadesDeSalida,
    fetchTiposDeMovimiento, fetchTiposDeSalida, fetchTrasladosPorPagar,
    guardarLecturaDeBoleta, leerBoleta, mandarALaCaja, registrarSalida, subirComprobanteOEncolar,
} from '@nucleo/data/bolsas';
import { TIPOS_OTRO, detalleSuficiente, vaEnOtroLado } from '@nucleo/utils/conceptoDeOtroLado';
import { avisoDeSentido, faltaEnMotivo, motivosDe, notaSinComprobante } from '@nucleo/utils/sinComprobante';
import { disponibles, elegirOrigen, totalDisponible } from '@nucleo/utils/bolsasReparto';
import {
    avisoDeLaFoto as avisoDeLaFotoSalida, fechaCorta, juntarConY, loQuePoneLaFoto,
    problemaDeLaBoleta as problemaDeLaBoletaSalida, problemaDeLaFoto as problemaDeLaFotoSalida,
    textoDeLoCorregido, textoDeLoTomado,
} from '@nucleo/utils/salidaDeCaja';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import {
    TEXTO_DE_OTRA_CAJA, avisoDeSalida, esDeOtraCaja, esDeOtroDia, esSinConfirmar, motivoDeSalida, noSalio, nuevaClaveDeEnvio, textoPendiente,
} from '@nucleo/utils/salidaSinConfirmar';
import { useSalidasSinConfirmar } from '@nucleo/hooks/useSalidasSinConfirmar';
import { useAuth } from '@nucleo/context/AuthContext';
import { useToastStore } from '@nucleo/store/toastStore';
import { hora12 } from '@nucleo/utils/hora';
import { fechaTexto, hoySV } from '@nucleo/utils/fecha';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';

/* El editor de la foto se baja al elegir el archivo, no al abrir el formulario:
 * arrastra el canónico de recorte, y la mayoría de las salidas del día no piden
 * foto (`bolsas_tipos_salida.foto = 'NO'`). */
const EditorDeDocumento = lazy(() => import('../common/EditorDeDocumento'));

/**
 * Sacar efectivo — el «Entrega de remesas» que pidió el usuario, y hoy toda
 * salida de dinero de la sala.
 *
 * ── El portal elige de dónde sale, no la persona ───────────────────────────
 * **La prioridad es el CAJÓN** (regla del usuario, 2026-09-02): si la caja
 * tiene el efectivo, de ahí sale y se le anota su vale; si no lo tiene, sale de
 * las bolsas con la regla vieja — **la más vieja que alcance sola**—. Se
 * muestra cuál eligió y cuánto va a quedarle, porque el papel que va a entrar a
 * esa bolsa dice exactamente eso. Sólo combina cuando ninguna alcanza, y
 * entonces lo avisa: dos vales en dos bolsas no es lo mismo que uno. La cuenta
 * vive en `utils/bolsasReparto` para poder probarla.
 *
 * Lo que trajo la inversión: OTR-1060 de Salud 3, **$3.37** de un pago sacados
 * de la bolsa S3-1216 —del día anterior— con el cajón lleno de las ventas de la
 * mañana. Hasta ese día el botón de Mi caja ni ofrecía el cajón mientras la
 * sala tuviera una bolsa abierta.
 *
 * ── Un diálogo y no dos ────────────────────────────────────────────────────
 * Antes había otro cuadro para «anotar una salida de caja», con su propio
 * catálogo de motivos. Con el origen decidiéndose por el MONTO, dos formularios
 * son dos respuestas a la misma pregunta: el mismo pago a proveedor se llamaba
 * distinto según de dónde saliera la plata. Hoy el catálogo es uno
 * (`bolsas_tipos_salida`) y cada motivo lleva `caja_tipo`, que dice en qué
 * movimiento de caja se convierte cuando sale del cajón.
 *
 * ── El formulario sale del CATÁLOGO ────────────────────────────────────────
 * Qué campos exige cada motivo son datos (`bolsas_tipos_salida`), no `if`s
 * escritos acá: una remesa pide remesadora, boleta y foto; un anticipo no pide
 * ninguno. Escrito a mano, un motivo nuevo aparecería en la base y no en la
 * pantalla.
 *
 * Y desde el 2026-08-17 **las opciones de ese campo también** salen de una tabla
 * (`bolsas_entidades`): las ocho remesadoras con las que trabaja la sala. Un
 * campo libre recibía la misma remesadora escrita de tres formas y después no
 * había con qué agruparlas. El motivo que no tiene lista —«Pago a proveedor»—
 * sigue siendo un campo libre: lo decide el catálogo, no un `if` acá.
 *
 * ── La foto tiene TRES estados, no dos (2026-08-19) ────────────────────────
 * `bolsas_tipos_salida.foto` es `NO` / `OPCIONAL` / `OBLIGATORIA`. Con un
 * booleano, «pago a proveedor» no se podía registrar: exigía una foto que a
 * veces no existe —«a veces no deja el DTE»— y quitarle la exigencia habría
 * dejado también las que sí llegan sin dónde ponerlas. Lo mismo con una compra
 * urgente: cuando el efectivo sale de la bolsa, la compra todavía no se hizo.
 *
 * ── Quien retira el efectivo se IDENTIFICA en un paso propio ───────────────
 * El bloque es `IdentidadDeQuienRetira`, el MISMO de la entrega del efectivo,
 * por pedido del usuario: «debe salir como sale en entrega de efectivo, el
 * lector o usuario / contraseña». Antes acá había un desplegable con la nómina
 * y un campo de contraseña — la pregunta contestada dos veces, porque el carné
 * ya dice de quién es.
 *
 * Y va en un **segundo paso**, no debajo del formulario, por una razón concreta:
 * el detector del lector es un `keydown` global que no cancela la tecla, así que
 * una ráfaga con el foco puesto en «detalle» escribiría el carné dentro del
 * `<textarea>`, a la vista. En el paso de identidad no hay ningún campo de
 * texto. De paso, la pantalla queda igual que la de la entrega.
 *
 * No todos los motivos lo piden. Una remesa no: quien recibe es el cliente y lo
 * identifica la boleta del POS. Un pago a proveedor tampoco, y eso lo decidió el
 * usuario el 2026-08-19 — «quien se lleva el efectivo no debe salir, porque no
 * es de la empresa»: el cobrador no tiene cuenta en el portal, así que pedirle
 * carné era pedir algo que no existe.
 */

/* Las reglas del formulario —qué frena la foto, qué se avisa, la boleta
 * repetida, lo que la foto corrige y cómo se dice— viven en el núcleo
 * (`utils/salidaDeCaja.js`) desde el 2026-11-19: la app del teléfono las usa
 * igual, con las mismas palabras. */

/**
 * @param sala           de qué sucursal es esta salida. Hasta ahora salía de la
 *                       primera bolsa, y con el cajón como origen puede no
 *                       haber ninguna.
 * @param efectivoEnCaja lo que hay en BILLETES en el cajón, o `null` si no se
 *                       pudo medir. Lo calcula el servidor (`operar-caja`,
 *                       acción `estado`) y no la pantalla. `null` manda a las
 *                       bolsas, que es la falla segura.
 * @param onSalidaDeCaja cómo se anota una salida del cajón. Sin ella el cajón
 *                       no se ofrece — las pantallas que no operan la caja
 *                       siguen sacando de las bolsas, como siempre.
 */
/** Un tipo de la caja cuyas reglas sólo aplica `operar-caja` (sucursales,
 * monto fijo, traslados que liga) sale siempre del cajón, nunca de una bolsa. */
function soloDeLaCaja(c) {
    return !!c && (c.monto_fijo != null || !!c.liga_traslados || !!c.sucursales?.length);
}

export default function SalidaDeBolsa({
    abierto, bolsas, saldos, sala = null, efectivoEnCaja = null,
    onSalidaDeCaja = null, diaCaja = null, onClose, onHecho,
}) {
    const { user } = useAuth();
    const showToast = useToastStore((s) => s.showToast);

    const [tipos, setTipos] = useState([]);
    const [entidades, setEntidades] = useState([]);
    const [tipo, setTipo] = useState('');
    // Los traslados que paga el vale (tipos con `liga_traslados`).
    const [traslados, setTraslados] = useState([]);
    const [monto, setMonto] = useState('');
    const [entidad, setEntidad] = useState('');
    const [boleta, setBoleta] = useState('');
    const [nota, setNota] = useState('');
    const [foto, setFoto] = useState(null);
    // La foto recién elegida, en camino al editor. Ver la nota del `FileField`.
    const [porEditar, setPorEditar] = useState(null);
    /* Dónde está el papel dentro de esa foto, para que el editor abra ya
     * encuadrado.
     *
     * Sale de `buscarEsquinas`, que mira primero los PÍXELES —gratis, 5 a 13 ms
     * y menos del 1% de desvío— y sólo le pregunta al modelo si el umbral no
     * puede decidir. Hasta el 2026-09-17 lo contestaba la lectura de la boleta:
     * costaba una llamada ENTERA al lector sobre la foto cruda, y encima erraba
     * entre el 10% y el 15% en cada esquina (medido el 2026-08-29, ver el
     * encabezado de `plataforma/detectarPapel`). */
    const [sugerido, setSugerido] = useState(null);
    /* Cuál es la foto que está esperando su recuadro. Alguien puede cancelar y
     * elegir otra mientras la pregunta viaja, y aplicar el recuadro de la
     * anterior es recortar por donde no va. */
    const fotoParaRecortar = useRef(null);
    // Qué dijo el lector de la foto: `{ leido, coincide, veredicto }` cuando
    // contestó, `{ error }` cuando no se pudo preguntar, `null` mientras lee.
    const [lectura, setLectura] = useState(null);
    const [leyendo, setLeyendo] = useState(false);
    /* Qué campos puso la FOTO y no la persona. Sirve para dos cosas: decirlo en
     * pantalla —nadie confía en un campo que se llenó solo si no sabe de dónde
     * salió— y para no volver a pisarlos si se elige otra foto. */
    const [deLaFoto, setDeLaFoto] = useState([]);
    // Lo que la foto CAMBIÓ sobre algo ya escrito. Aparte de `deLaFoto`
    // porque son dos hechos distintos: uno llena un hueco y el otro corrige
    // a una persona, y sólo el segundo hay que decirlo.
    const [pisadosPorLaFoto, setPisadosPorLaFoto] = useState([]);
    /* Con qué operación choca el número de boleta, si choca con alguna. */
    const [repetida, setRepetida] = useState([]);
    // 'FORMULARIO' → 'IDENTIDAD'. El segundo paso sólo existe para los motivos
    // que piden receptor.
    const [paso, setPaso] = useState('FORMULARIO');
    const [persona, setPersona] = useState(null);
    const [vale, setVale] = useState(null);
    const [guardando, setGuardando] = useState(false);
    // El cerrojo SÍNCRONO: `guardando` se enciende en el próximo render, y en
    // ese hueco un doble toque arranca dos envíos. Ver `unaSolaVez`.
    const guardandoRef = useRef(false);
    const [error, setError] = useState(null);
    const avisoDeError = useRef(null);
    // Al registrar, el botón se apaga y el foco se pierde. Vuelve al aviso, no
    // al botón: un Enter de más no puede sacar dinero otra vez.
    useEffect(() => {
        if (error && document.activeElement === document.body) avisoDeError.current?.focus();
    }, [error]);
    /* ── Las reglas del cajón (auditoría 2026-10-21) ────────────────────────
     *
     * El catálogo de la caja dice qué tipo pide comprobante o autorización
     * (`sin_comprobante_autoriza`), y la lista de conceptos dice qué no va en
     * «Otro». Las dos son las MISMAS que usa el servidor; acá sólo avisan. */
    const [tiposCaja, setTiposCaja] = useState([]);
    /* Si los catálogos se pudieron leer. Un catálogo activo vacío no existe: vacío = falló.
     * Sin esto, la lista de motivos quedaba vacía sin decir nada (los motivos
     * con `caja_tipo` no se ofrecen sin su tipo). */
    const [catalogoCaja, setCatalogoCaja] = useState('cargando');
    const leerCatalogoCaja = useCallback(() => {
        setCatalogoCaja('cargando');
        Promise.all([fetchTiposDeMovimiento(), fetchTiposDeSalida(), fetchEntidadesDeSalida()]).then(([x, t, ent]) => {
            setTiposCaja(x || []);
            setTipos(t || []);
            setEntidades(ent || []);
            setCatalogoCaja(x?.length && t?.length && ent ? 'listo' : 'fallo');
        });
    }, []);
    const [conceptos, setConceptos] = useState([]);
    const [motivoSinFoto, setMotivoSinFoto] = useState('');
    // El porqué se ELIGE (2026-12-05, `utils/sinComprobante`); el texto es el detalle.
    const [motivoCodigo, setMotivoCodigo] = useState('');
    const [sentidoConfirmado, setSentidoConfirmado] = useState(null);
    /* La clave de ESTE envío, una para todos sus reintentos: si la respuesta se
     * pierde y se vuelve a mandar, el servidor contesta con la salida que ya
     * escribió en vez de sacar el dinero dos veces. Hasta el 2026-10-21 la
     * salida del cajón no la mandaba: 0 de 506 la tenían. Nace al abrir.
     *
     * Y viaja en el BORRADOR (2026-12-21): cerrar y volver a abrir el diálogo
     * sobre la misma salida, reponiéndolo, la vuelve a mandar con la misma
     * clave. Una clave nueva es, para el servidor, otra salida. */
    const [claveDeEnvio, setClaveDeEnvio] = useState(null);
    /* El día de caja de esta salida. Viaja con la clave en el borrador: recargar
     * al día siguiente no la vuelve de hoy (Revisión, 2026-12-21). */
    const [dia, setDia] = useState(null);
    const estrenarClave = useCallback((d = null) => { setClaveDeEnvio(nuevaClaveDeEnvio()); setDia(d); }, []);
    // El primero que se supo: si la caja cambia de día con esto abierto, sigue siendo el de antes.
    if (abierto && !dia && diaCaja) setDia(diaCaja);

    /* ── La salida a medio escribir se guarda sola ───────────────────────────
     *
     * Registrar una salida es elegir el motivo, escribir el monto, la entidad,
     * el número de boleta y una nota — y cada motivo pide lo suyo. La sesión de
     * los cargos de sala se cierra sola a los 5 minutos, así que un formulario a
     * medio llenar se perdía entero.
     *
     * **La foto NO entra.** Es un `File` sin subir: no se serializa, y guardar
     * su nombre sin el contenido prometería un comprobante que al recuperar no
     * está — justo el dato que administración usa para dar la salida por buena.
     * Tampoco entra la LECTURA de esa foto, que se deriva de ella.
     *
     * El paso tampoco se guarda: se vuelve a «FORMULARIO» a propósito. Reponer
     * a alguien en la pantalla de confirmación sobre datos que no revisó en esta
     * sesión es pedirle que confirme a ciegas un movimiento de dinero. */
    const { recuperado, cuando, descartar } = useBorrador(
        'salida_de_bolsa', { tipo, monto, entidad, boleta, nota, clave: claveDeEnvio, dia }, { activo: abierto },
    );

    /* ── El borrador se OFRECE, no se repone solo ──────────────────────────
     *
     * Reportado por el usuario (2026-09-02): «¿por qué la salida de efectivo se
     * selecciona en esa opción al entrar?». El diálogo abría con «Gasto o
     * compra» ya elegido.
     *
     * Y lo contradecía este mismo archivo, doce líneas más abajo: «El motivo NO
     * viene elegido de fábrica… un motivo preseleccionado se registra sin
     * mirarlo». La regla estaba escrita y el borrador la rompía en silencio —
     * reponía el motivo de una salida que alguien empezó y abandonó, sin decir
     * de dónde salía.
     *
     * `AvisoDeBorrador` es el canónico y ya existía. Con la hora, que es lo que
     * permite contestar: lo que decide a una persona no es «hay un borrador»,
     * es «hay uno de hace diez minutos».
     *
     * Y acá pesa más que en un alta común: lo que se repone no es un nombre a
     * medio escribir, es el MOTIVO por el que sale dinero. */
    const [ofrecerBorrador, setOfrecerBorrador] = useState(false);
    const visto = useRef(false);
    useEffect(() => {
        if (!abierto) { visto.current = false; setOfrecerBorrador(false); return; }
        if (visto.current) return;
        visto.current = true;
        // Sólo se ofrece si trae ALGO. Un borrador vacío —el que guarda el
        // formulario recién abierto— no es trabajo de nadie.
        // La clave sola no es trabajo de nadie: siempre está.
        setOfrecerBorrador(!!recuperado && Object.entries(recuperado).some(
            ([k, v]) => k !== 'clave' && k !== 'dia' && String(v ?? '').trim() !== '',
        ));
    }, [abierto, recuperado]);

    const reponerBorrador = useCallback(() => {
        if (recuperado?.tipo) setTipo(recuperado.tipo);
        if (recuperado?.monto) setMonto(recuperado.monto);
        if (recuperado?.entidad) setEntidad(recuperado.entidad);
        if (recuperado?.boleta) setBoleta(recuperado.boleta);
        if (recuperado?.nota) setNota(recuperado.nota);
        if (recuperado?.clave) setClaveDeEnvio(recuperado.clave);
        if (recuperado?.dia) setDia(recuperado.dia);
        setOfrecerBorrador(false);
    }, [recuperado]);

    const tirarBorrador = useCallback(() => {
        descartar();
        setOfrecerBorrador(false);
    }, [descartar]);

    useEffect(() => {
        if (!abierto) return;
        // El motivo NO viene elegido de fábrica. Elegirlo por alguien mostraba
        // «Remesadora», «Número de boleta» y «Foto del comprobante» sobre una
        // decisión que nadie tomó —la más común no es la única—, y un motivo
        // preseleccionado se registra sin mirarlo. El panel se arma DESPUÉS de
        // la selección: hasta que no hay motivo, no hay campos de motivo.
        leerCatalogoCaja();
        fetchConceptosDeOtroLado().then(setConceptos);
        estrenarClave();

        // ── El motor de impresión se baja ANTES de escribir ─────────────────
        // Los dos papeles se arman con `import()` y eso los deja atados a un
        // chunk del servidor. Tras un despliegue, el chunk con el hash viejo ya
        // no existe: el `import()` falla, `main.jsx` recarga la página para
        // tomar el bundle nuevo, y la recarga pasa JUSTO DESPUÉS de registrar la
        // salida — el dinero queda escrito y ni el vale ni la etiqueta salen.
        // Pasó el 17-ago-2026 con la remesa REM-1000: el portal se recargó un
        // segundo después de escribir y la bolsa se quedó sin su vale adentro.
        // Bajarlo al ABRIR el diálogo no evita el chunk muerto —eso no se puede
        // desde acá—, lo adelanta a un momento en que recargar no cuesta nada.
        import('@nucleo/utils/ticketPrint').catch(() => {});
        import('@nucleo/utils/bolsaComprobante').catch(() => {});
    }, [abierto, leerCatalogoCaja, estrenarClave]);

    // Al cerrar se olvida TODO, y el vale el primero: es un permiso de un solo
    // uso que vive 5 minutos. El motivo también: si sobrevive, la próxima
    // apertura muestra los campos de la salida anterior y vuelve a ser una
    // decisión que nadie tomó.
    useEffect(() => {
        if (abierto) return;
        setTipo(''); setMonto(''); setEntidad(''); setBoleta(''); setNota(''); setFoto(null);
        setDeLaFoto([]); setRepetida([]); setMotivoSinFoto('');
        setPaso('FORMULARIO'); setPersona(null); setVale(null); setError(null);
    }, [abierto]);

    /* El catálogo llega COMPLETO —los motivos apagados también, para que las
     * salidas viejas puedan seguir diciendo qué fueron— así que acá se exige
     * `activo`: un borrador guardado antes de que un motivo se retirara volvería
     * con él puesto y dejaría registrar por una casilla que ya no se ofrece.
     * Pasó a existir el 2-sep, cuando «Remesa» se apagó a favor de «POS
     * Promerica» con borradores de remesa a medio escribir en los teléfonos. */
    /* Los que se OFRECEN. Aparte del catálogo completo por lo mismo de arriba.
     *
     * Un tipo de la caja con reglas propias —sucursales, monto fijo, traslados
     * que liga: el «Traslado entre sucursales», 2026-12-19— sólo lo aplica
     * `operar-caja`, así que sale SIEMPRE del cajón (`soloDeLaCaja`): sin
     * cajón en esta pantalla no se ofrece, y con `sucursales` sólo en ésas. El
     * servidor frena igual. */
    const ofrecidos = useMemo(() => tipos.filter((x) => {
        if (!x.activo) return false;
        if (!x.caja_tipo) return true;
        /* Cerrado: si el tipo de la caja no llegó (todavía cargando, o la
         * lectura falló y devolvió vacío), el motivo NO se ofrece. Abierto,
         * el traslado salía como un retiro común: monto libre y de una bolsa. */
        const c = tiposCaja.find((y) => y.codigo === x.caja_tipo);
        if (!c) return false;
        if (soloDeLaCaja(c) && !onSalidaDeCaja) return false;
        return !c.sucursales?.length || c.sucursales.map(Number).includes(Number(sala));
    }), [tipos, tiposCaja, sala, onSalidaDeCaja]);
    /* El motivo elegido sale de lo OFRECIDO, no del catálogo: un borrador
     * repuesto con «Traslado entre sucursales» mientras su tipo de la caja no
     * llegó quedaría con sus reglas apagadas (monto libre, de una bolsa). */
    const t = useMemo(
        () => ofrecidos.find((x) => x.codigo === tipo) || null,
        [ofrecidos, tipo],
    );

    /** Las opciones del campo «entidad» de ESTE motivo. Vacío = campo libre. */
    const opciones = useMemo(
        () => entidades.filter((e) => e.tipo === tipo).map((e) => ({ value: e.nombre, label: e.nombre })),
        [entidades, tipo],
    );

    // Cambiar de motivo VACÍA la entidad. Sin esto, elegir «Remesa · RIA» y
    // corregir a «Pago a proveedor» dejaba a RIA escrita como proveedor: el
    // campo se llama igual en los dos, pero el dato no es el mismo. Y suelta la
    // identidad comprobada por lo mismo: el vale se emitió para la operación que
    // se estaba armando, no para otra. Va en el manejador y no en un efecto
    // sobre `tipo`: los dos cambian a la vez y son la misma decisión de quien
    // usa la pantalla.
    /* Cambiar de motivo borra TODO lo que dependía del motivo anterior.
     *
     * La entidad y la identidad ya se limpiaban. La foto no, y desde que la
     * foto llena el monto y el número eso dejó de ser un descuido menor: elegir
     * «Remesa», fotografiar la boleta y después cambiar a «Gasto» dejaba en el
     * formulario el monto y el número de una boleta que ya no pertenece a esta
     * salida — y el vale se habría impreso con ellos. Lo que la foto trajo se va
     * con la foto. */
    const elegirMotivo = useCallback((codigo) => {
        setTipo(codigo); setEntidad(''); setPersona(null); setVale(null);
        setFoto(null); setPorEditar(null); setLectura(null);
        setBoleta(''); setRepetida([]); setTraslados([]);
        // El monto y la nota, sólo si los había puesto la foto: lo escrito a
        // mano es una decisión de la persona y sobrevive al cambio de motivo,
        // como siempre.
        setDeLaFoto((puestos) => {
            if (puestos.includes('el monto')) setMonto('');
            if (puestos.includes('de qué fue')) setNota('');
            return [];
        });
    }, []);

    // El tipo de la caja en que se convierte este motivo, con sus reglas.
    const tipoCaja = useMemo(
        () => tiposCaja.find((c) => c.codigo === t?.caja_tipo) || null,
        [tiposCaja, t],
    );
    // Sale siempre del cajón: sin bolsas en la lista, `elegirOrigen` no las usa.
    const soloCaja = soloDeLaCaja(tipoCaja);
    // Monto fijo del tipo ($1 por viaje en el traslado): no se escribe.
    const montoFijo = tipoCaja?.monto_fijo != null ? Number(tipoCaja.monto_fijo) : null;
    const lista = useMemo(
        () => (soloCaja ? [] : disponibles(bolsas, saldos)),
        [bolsas, saldos, soloCaja],
    );

    /* Los traslados que paga este vale: opcional, cero, uno o varios, de los
     * que salen de esta sucursal o llegan a ella (el juez acepta sólo ésos).
     * Se leen al elegir el motivo (`para` dice de cuál es la lectura) y la
     * elección se vacía al cambiarlo (`elegirMotivo`). */
    const ligaTraslados = !!tipoCaja?.liga_traslados;
    const [lecturaTraslados, setLecturaTraslados] = useState({ para: null, data: [], error: null });
    useEffect(() => {
        if (!ligaTraslados) return undefined;
        let vivo = true;
        fetchTrasladosPorPagar().then(({ data, error }) => {
            if (!vivo) return;
            const deAqui = (data ?? []).filter((x) => !sala
                || Number(x.origen_id) === Number(sala) || Number(x.destino_id) === Number(sala));
            setLecturaTraslados({ para: tipo, data: deAqui, error });
        });
        return () => { vivo = false; };
    }, [ligaTraslados, tipo, sala]);
    const cargandoTraslados = ligaTraslados && lecturaTraslados.para !== tipo;
    const alternarTraslado = (id, si) => setTraslados((xs) => (si ? [...new Set([...xs, id])] : xs.filter((x) => x !== id)));

    /* ── Cuándo la FOTO viene antes que los datos ───────────────────────────
     *
     * Reportado el 2026-08-21 mirando el formulario de una remesa: «¿por qué
     * sigue pidiendo la boleta y el monto? Normalmente sólo debe pedir
     * remesadora y foto, los demás datos los obtiene de la foto».
     *
     * Tenía razón y el orden estaba al revés: el formulario pedía a mano
     * —«Falta cuánto»— justo los dos datos que la foto iba a contestar sola. Un
     * campo obligatorio antes del papel que lo contiene es pedir dos veces lo
     * mismo, y encima frenaba el botón antes de dejar elegir la foto.
     *
     * Manda la foto cuando el motivo la exige Y pide número de boleta — o sea,
     * cuando hay un comprobante impreso con esos datos adentro. Sale del
     * catálogo (`bolsas_tipos_salida`) y no de un `if (tipo === 'REMESA')`: el
     * día que otro motivo pida boleta con foto obligatoria, se comporta igual
     * sin tocar esto. Hoy es sólo la remesa.
     */
    const laFotoManda = t?.foto === 'OBLIGATORIA' && !!t?.pide_boleta;

    /* Si ya se puede mostrar lo que la foto tenía que traer.
     *
     * `lectura` deja de ser null en cuanto el servidor contesta, HAYA PODIDO
     * leer o no. Las dos cosas abren los campos, y por el mismo motivo: si leyó,
     * aparecen con el dato puesto para confirmarlo; si no pudo, aparecen vacíos
     * para escribirlo. Eso es la mitad «si tiene dudas, que sí pida esos datos»
     * del pedido — la persona nunca queda sin forma de registrar la salida. */
    const datosALaVista = !laFotoManda || !!lectura;

    /* De qué sala es esta salida. La numeración de las boletas es por sucursal,
     * así que sin esto no hay contra qué comparar. Sale de las bolsas que se
     * están mirando —todas las de este diálogo son de la misma sala— y no de la
     * elección, que todavía no existe cuando alguien está escribiendo. */
    const salaId = sala ?? bolsas?.[0]?.branch_id ?? null;

    /* Las salidas que la caja no confirmó: las de la sucursal, las anote quien
     * las anote, y la de este equipo (`useSalidasSinConfirmar`). Mientras quede
     * una no se anota otra: la siguiente podría ser la misma, y saldría dos
     * veces. Una de un día ya cerrado sólo se revisa, y no frena. */
    const [confirmando, setConfirmando] = useState(null);
    const {
        pendientes, bloquea: hayPorConfirmar, fallo: falloPendientes, noSeGuardo, quitar: quitarPendiente,
        guardar: guardarPendiente, olvidar: olvidarPendiente, apartar: apartarPendiente, releer: releerPendientes,
    } = useSalidasSinConfirmar(salaId, {
        activo: !!abierto, pausa: guardando || !!confirmando,
        alResolver: (destino, reg) => {
            if (destino.estado === 'no_salio') {
                estrenarClave();
                setError('La caja no aceptó la salida: no salió dinero. Vuelve a anotarla.');
                return;
            }
            if (destino.estado === 'anulada') {
                showToast?.('Esa salida se anuló', `${formatMoney(reg.monto)}. Revísala en los movimientos de hoy antes de anotar otra.`, 'info', 8000);
                return;
            }
            if (destino.estado !== 'confirmada') return;
            showToast?.('Salida confirmada', `${reg.bolsa ? reg.bolsa.operacion.folio : 'De la caja'} · ${formatMoney(reg.monto)}`, 'success');
            // El vale de una mixta sale al confirmarse, no antes.
            if (reg.bolsa) onHecho?.(reg.bolsa.operacion, reg.bolsa.repartos);
        },
    });
    /* El campo VACÍO no es un monto — y hay que decirlo, porque `Number('')` es
     * **0** y no `NaN`.
     *
     * Con la foto mandando, el campo está vacío justo cuando se elige la foto:
     * ese 0 viajaba como «lo que se espera que diga la boleta», el servidor
     * comparaba los $100.00 del papel contra 0 y devolvía MONTO_NO_COINCIDE —
     * que FRENA el registro—. Y para cuando el aviso se pintaba, la misma
     * lectura ya había escrito el 100 en el campo, así que el cartel rojo decía
     * la frase imposible que reportó el usuario el 2026-08-21: «la boleta dice
     * $100.00 y la salida es de $100.00». O sea que toda remesa que se leyera
     * bien quedaba trabada, y el motivo no se podía deducir de lo que se veía.
     *
     * `NaN` es lo correcto acá y no un 0 de cortesía: «no hay monto escrito» no
     * es «hay un monto y vale cero». `falta` ya exige `n > 0` y `elegirBolsas`
     * recibe 0 cuando no es finito, así que el resto no cambia. */
    const n = montoFijo ?? (String(monto).trim() === '' ? NaN : Number(String(monto).trim().replace(',', '.')));
    /* De dónde sale: el CAJÓN primero, las bolsas después. El paso —en cuánto
     * se reparte— lo dispara el MONTO y no el motivo: $2,000 sale en billetes
     * redondos y las monedas se quedan donde estaban, $125.75 sale exacto. Ver
     * la cabecera de `utils/bolsasReparto`.
     *
     * `puedeElCajon` sale del catálogo (`caja_tipo`) y de que esta pantalla
     * sepa anotarle a la caja. Las dos condiciones son necesarias: el módulo de
     * Bolsas y la baldosa del Inicio muestran las bolsas de VARIAS salas y no
     * operan ninguna caja, así que ahí el cajón no es un origen posible. */
    const eleccion = useMemo(
        () => elegirOrigen({
            efectivoEnCaja: onSalidaDeCaja ? efectivoEnCaja : null,
            puedeElCajon: !!t?.caja_tipo,
            lista,
            monto: Number.isFinite(n) ? n : 0,
        }),
        [lista, n, t, efectivoEnCaja, onSalidaDeCaja],
    );
    const delCajon = eleccion.origen === 'CAJA';
    const esOtro = TIPOS_OTRO.includes(t?.caja_tipo);
    // Sin foto en un tipo que la pide como prueba: sale igual —del cajón o de
    // una bolsa— y queda pendiente de autorización (2026-10-22).
    const pideComprobante = !!tipoCaja?.sin_comprobante_autoriza;
    const sinComprobante = pideComprobante && !foto;
    // ¿La nota suena a dinero que entra? Sólo en «Otro» y sin comprobante.
    const avisoSentido = (esOtro || sinComprobante) ? avisoDeSentido('SALIDA', `${nota} ${motivoSinFoto}`) : null;
    // Bolsa primero y el cajón el resto (2026-10-02). Ver `elegirOrigen`.
    const mixta = eleccion.origen === 'MIXTO';
    /* Si el cajón siquiera se consultó. Distinto de `delCajon`: acá la pregunta
     * es «¿esta pantalla podía sacarlo de la caja?», y sirve para que el aviso
     * de «no alcanza» no mienta por omisión en las dos pantallas que ni miran
     * el cajón. */
    const puedeSalirDelCajon = !!onSalidaDeCaja && !!t?.caja_tipo && efectivoEnCaja != null;

    /**
     * Al elegir la foto: primero se LEE, después se abre el editor.
     *
     * En ese orden porque la misma lectura devuelve el recuadro del papel, y el
     * editor abre con ese recorte ya puesto — la persona lo confirma en vez de
     * encuadrar a mano. Si la lectura falla, el editor abre igual y sin recorte
     * sugerido: no poder leer no puede impedir preparar la foto.
     *
     * Se lee la foto CRUDA, antes de recortar: es la que tiene el recuadro que
     * hay que devolver, y recortar primero volvería el recuadro un sinsentido.
     */
    const alElegirFoto = useCallback(async (f, { yaPreparado = false } = {}) => {
        if (!f) { setFoto(null); setLectura(null); setDeLaFoto([]); setPisadosPorLaFoto([]); setSugerido(null); return; }

        /* ── La foto CRUDA no se lee: va derecho al editor ───────────────────
         *
         * Hasta el 2026-09-17 se leía DOS veces: una acá, sobre la foto cruda,
         * y otra cuando volvía del editor ya recortada. Y la segunda pisaba a
         * la primera —`setMonto`/`setBoleta` se aplican siempre—, así que la
         * primera lectura no decidía nada: sólo pagaba.
         *
         * Medido: 101 operaciones guardadas en septiembre contra ~1,100
         * lecturas. La segunda llamada es la que manda, y es la que mira la
         * imagen mejor —recortada y enderezada—, así que la que sobra es ésta.
         *
         * Lo único que la cruda aportaba era el RECUADRO para abrir el editor,
         * y eso ahora lo contesta `buscarEsquinas` mirando los píxeles: gratis,
         * instantáneo y más preciso que el modelo.
         *
         * Efecto de lado que se agradece: el editor abre YA. Antes había que
         * esperar la lectura entera —unos 11 segundos— antes de ver la foto,
         * con alguien enfrente del mostrador.
         *
         * ⚠️ La premisa de arriba estaba MAL, y costó la boleta 018762 de Salud
         * 4 el mismo 17-sep: lo que salía del editor NO se leía —su `onConfirm`
         * sólo hacía `setFoto`—, así que la cruda era la ÚNICA lectura de toda
         * foto tomada con la cámara o elegida del disco. Quitarla dejó sin leer
         * a todas menos las del QR: el formulario quedaba en «Falta cuánto» sin
         * campo donde escribirlo, porque el monto sólo aparece cuando hay
         * lectura. Hoy la lectura la dispara el `onConfirm` del editor, que
         * vuelve a entrar acá con `yaPreparado`.
         *
         * Y la foto anterior se va ENTERA: ella, su lectura y lo que puso en el
         * formulario. Si su monto se quedara, viajaría como «lo esperado» a la
         * lectura de la foto nueva —el papel se estaría comparando contra otro
         * papel— y, mientras la nueva se lee, el botón quedaba habilitado con
         * la foto vieja sin lectura. Cancelar el editor deja el campo vacío,
         * como ya decía la nota del `EditorDeDocumento`. */
        if (!yaPreparado) {
            setFoto(null);
            setLectura(null);
            setDeLaFoto((puestos) => {
                if (puestos.includes('el monto')) setMonto('');
                if (puestos.includes('el número')) setBoleta('');
                if (puestos.includes('de qué fue')) setNota('');
                return [];
            });
            setPisadosPorLaFoto([]);
            setSugerido(null);
            setPorEditar(f);
            fotoParaRecortar.current = f;
            (async () => {
                try {
                    const { buscarEsquinas } = await import('@nucleo/data/recorteSugerido');
                    const r = await buscarEsquinas(f);
                    if (fotoParaRecortar.current === f && r) setSugerido(r);
                } catch { /* sin recuadro: el editor abre como siempre */ }
            })();
            return;
        }

        setLeyendo(true);
        setLectura(null);
        /* El motivo NO viaja como esperado, y desde el 2-sep es a propósito.
         *
         * Hasta ese día se mandaba `tipo: 'REMESA'` para que la boleta
         * CONFIRMARA la casilla elegida. Con «POS Promerica» esa pregunta ya no
         * existe: el motivo es el aparato y la operación —remesa, retiro,
         * depósito— la DICE el papel, así que no hay contra qué confirmar. Lo
         * que el lector devuelva en `tipo_operacion` es el dato, no el juez. */
        const r = await leerBoleta(f, {
            entidad: entidad.trim() || null,
            numeroBoleta: boleta.trim() || null,
            monto: Number.isFinite(n) ? n : null,
        });
        setLeyendo(false);
        setLectura(r);

        /* ── Lo que la boleta dice, escrito en el formulario ────────────────
         *
         * Pedido del usuario (2026-08-21): «que se autoguarde esos datos, que
         * no necesite digitar por el usuario a no ser que no se distinga
         * bien». La foto ya viaja para verificarse, así que los datos ya están
         * leídos: hacerlos escribir a mano es pedir dos veces lo mismo.
         *
         * Sólo se llena lo que está VACÍO. Un campo que la persona escribió no
         * se pisa nunca — si difiere de la boleta, eso es justamente lo que el
         * veredicto tiene que decir, y pisarlo haría que coincidieran siempre
         * y la verificación dejaría de verificar nada.
         *
         * Y lo que no se pudo leer se queda vacío: ahí sí hay que digitarlo,
         * que es la mitad «a no ser que no se distinga bien» del pedido. */
        /* El papel GANA (2026-08-29) y lo que pisa se DICE; la entidad sólo si
         * el papel dice que es remesa y está en la lista; «de qué fue» sólo
         * donde el papel manda. La regla entera, con su historia, está en
         * `loQuePoneLaFoto` (núcleo): la app la usa igual. */
        const { campos, puestos, pisados } = loQuePoneLaFoto(r, {
            monto, boleta, nota, entidad,
            opciones: opciones.map((o) => o.value),
            etiquetaEntidad: t?.etiqueta_entidad, laFotoManda,
        });
        if (campos.monto != null) setMonto(campos.monto);
        if (campos.boleta != null) setBoleta(campos.boleta);
        if (campos.entidad != null) setEntidad(campos.entidad);
        if (campos.nota != null) setNota(campos.nota);
        setDeLaFoto(puestos);
        setPisadosPorLaFoto(pisados);

        /* Acá sólo llega lo que YA está preparado —salió del editor, o vino del
         * teléfono, donde ya se recortó y se enderezó—, así que se adjunta y
         * listo: volver a abrir el editor es pedir dos veces el mismo trabajo
         * sobre una foto que alguien ya cuadró (lo reportó el usuario el
         * 2026-09-03). Ver el contrato de `onChange` en `FileField`. */
        setFoto(f);
    }, [entidad, boleta, monto, nota, n, opciones, t, laFotoManda]);

    /**
     * Qué pasa con lo que dijo el lector, dicho en una frase.
     *
     * Devuelve `null` cuando no hay nada que decir. Los tres casos son
     * distintos y la pantalla los separa: la boleta no cuadra (se arregla
     * sacando otra foto o corrigiendo el dato), no se pudo leer (se arregla
     * reintentando), o todo bien.
     */
    const problemaDeLaFoto = useMemo(
        () => (foto ? problemaDeLaFotoSalida(lectura, { monto: n, boleta, entidad }) : null),
        [foto, lectura, n, boleta, entidad],
    );

    /* Si el servidor llegó a comparar ALGO contra lo escrito.
     *
     * `coincide.X` viene en `null` cuando el campo iba vacío: no es «no
     * coincide», es «no había contra qué». Sin esto, un formulario en blanco
     * más una foto daba veredicto OK y el cartel verde afirmaba una
     * verificación que nunca ocurrió. */
    const seComparoAlgo = useMemo(
        () => Object.values(lectura?.coincide || {}).some((v) => v === true),
        [lectura],
    );

    /* Qué de lo que la foto tenía que traer sigue vacío.
     *
     * Se calcula sobre los CAMPOS y no sobre lo que devolvió el lector: da igual
     * si el modelo no lo vio, si la lectura falló entera o si alguien lo borró
     * — el hecho que importa es que ese dato no está y hay que escribirlo. */
    const faltaLeer = useMemo(() => {
        if (!laFotoManda || !lectura) return [];
        return [
            !monto.trim() && 'el monto',
            !boleta.trim() && 'el número',
            !nota.trim() && 'de qué fue',
        ].filter(Boolean);
    }, [laFotoManda, lectura, monto, boleta, nota]);

    // Lo que el bloqueo le dice a la lista de «qué falta».
    const bloqueoDeLaFoto = problemaDeLaFoto?.bloquea ? problemaDeLaFoto.texto : null;

    /* El aviso que NO frena: la boleta no nombra a la entidad elegida.
     *
     * Va en su propia variable y no dentro de `problemaDeLaFoto` a propósito:
     * los dos se pintan igual —un aviso bajo el campo de la foto— pero uno
     * detiene el guardado y el otro no, y mezclarlos es exactamente cómo se
     * pierde esa diferencia la próxima vez que alguien toque este bloque. */
    const avisoDeLaFoto = useMemo(() => {
        if (!foto) return null;

        /* Acá vivía el aviso de «el papel habla de otra cosa que el motivo
         * elegido». Se fue con el motivo que lo hacía posible: mientras existió
         * «Remesa», elegirla era afirmar qué operación era y el papel podía
         * contradecirla. «POS Promerica» no afirma ninguna —nombra el aparato—
         * así que ya no hay dos respuestas que enfrentar, y el servidor ya no
         * recibe `esperado.tipo`. Lo que el papel dice sobre la operación se ve
         * escrito en «Qué fue», que es donde sirve. */
        return avisoDeLaFotoSalida(lectura, { monto: n, boleta, entidad });
    }, [foto, lectura, n, boleta, entidad]);

    /* ── ¿Esta boleta ya se registró en esta sala? ───────────────────────────
     *
     * Pedido del usuario (2026-08-21): «se debe validar que sea correcta, que
     * no se repita (lleva numeracion por sucursal)».
     *
     * Se pregunta mientras se escribe y no al guardar, porque el número puede
     * venir de la foto: enterarse al apretar el botón obligaría a rehacer el
     * formulario entero. La garantía dura NO es esto —es el índice único
     * `bolsas_oper_boleta_unica`, que también gana la carrera de dos personas
     * registrando a la vez—; esto es lo que permite DECIRLO con folio y monto,
     * que un error de restricción no puede.
     *
     * El pequeño retardo evita preguntar por cada tecla de un número que se
     * está escribiendo: `0`, `00`, `000`… son seis consultas para una boleta.
     */
    useEffect(() => {
        const num = boleta.trim();
        if (!num || !salaId) { setRepetida([]); return; }
        let vivo = true;
        const id = setTimeout(() => {
            boletaYaRegistrada(salaId, num).then((filas) => {
                if (vivo) setRepetida(filas);
            });
        }, 400);
        return () => { vivo = false; clearTimeout(id); };
    }, [boleta, salaId]);

    /**
     * Qué pasa si el número ya está usado. Dos desenlaces, y no son el mismo.
     *
     * Mismo tipo y misma entidad es **la misma boleta**: registrarla otra vez
     * sacaría el dinero dos veces por una sola operación, así que frena. Y
     * frena acá además de en la base porque un error de índice único no se le
     * puede mostrar a nadie: no dice cuál era ni de cuánto.
     *
     * Otra entidad es otra cosa: cada red de remesas lleva su propio
     * correlativo y dos pueden dar el mismo número el mismo día sin que nadie
     * se equivoque. Eso se avisa y quien registra decide — frenarlo sería
     * repetir el bug de la entidad que se arregló hoy, esta vez desde el otro
     * lado.
     */
    const problemaDeLaBoleta = useMemo(
        () => problemaDeLaBoletaSalida(repetida, { tipo, entidad }),
        [repetida, tipo, entidad],
    );

    /** Lo que falta ANTES de identificar a nadie. */
    const faltaEnElFormulario = useMemo(() => {
        if (!t) return 'Falta el motivo.';
        /* Con la foto mandando, lo primero que falta es la foto — y antes, a
         * quién se le entregó, que es lo único que el papel no dice. Pedir
         * «Falta cuánto» acá arriba era pedir a mano justo lo que la foto trae,
         * y frenaba el botón antes de dejar elegirla. */
        if (laFotoManda) {
            /* La entidad sólo si la contesta una PERSONA. Con
             * `entidad_la_dice_el_papel` no hay campo que llenar —la remesadora
             * sale de la boleta— y exigirla dejaría trabado todo lo que no es
             * una remesa: un retiro de efectivo no tiene remesadora ninguna.
             * Y sin la guarda de `etiqueta_entidad`, un motivo sin rótulo
             * lanzaba acá al leer `.toLowerCase()` de `null`. */
            if (t.etiqueta_entidad && !t.entidad_la_dice_el_papel && !entidad.trim()) {
                return `Falta ${t.etiqueta_entidad.toLowerCase()}.`;
            }
            // La foto nueva se adjunta recién cuando el lector contesta: mientras
            // tanto el campo está vacío, y decir «falta la foto» sobre una que
            // se está revisando la contradice.
            if (leyendo) return 'Revisando la boleta…';
            if (!foto) return 'Falta la foto del comprobante.';
            /* Con la foto mandando, una foto SIN LECTURA no alcanza.
             *
             * Pasó con la boleta 018762 (Salud 4, 17-sep): el monto, el número y
             * «qué fue» volvieron de un borrador —que es por navegador, no por
             * persona: los había dejado otra sesión en esa computadora—, la foto
             * nueva no se leyó, y la salida se registró sin que nada cotejara el
             * papel. La regla del 2026-08-20 —«sin una boleta que cuadre, no se
             * registra»— vivía en `bloqueoDeLaFoto`, que sólo mira una lectura
             * que EXISTE: sin lectura no había qué bloquear. */
            if (!lectura) return 'La foto no se revisó: vuelve a elegirla.';
        }
        if (!Number.isFinite(n) || n <= 0) return 'Falta cuánto.';
        // Un tipo que sale sólo de la caja no mira las bolsas: no se nombran.
        if (!eleccion.alcanza && soloCaja) return 'Sale de la caja, y en la caja no alcanza.';
        if (!eleccion.alcanza) {
            /* Con la regla del paso activa el techo BAJA, y decir el total a
             * secas dejaría un botón trabado sobre un número que sí alcanza:
             * cinco bolsas con $2,466.25 sólo entregan $2,450 en billetes de
             * $10. `eleccion.disponible` ya viene medido bajo la regla que rige
             * este monto, así que la frase no puede contradecir al reparto. */
            /* El paso sale de `eleccion` y NO de `t.multiplo`. Esa columna es
             * por motivo y sólo la tiene «Cambio por monedas»: desde que el
             * paso lo dispara el monto (1-sep), una remesa de $500 anunciaba
             * «En billetes de $0.00». */
            /* Desde que la caja pone el resto (2-oct), «no alcanza» con el cajón
             * a la vista quiere decir que ni JUNTOS alcanzan — y hay que
             * decirlo: la frase vieja hablaba sólo de las bolsas y se leía como
             * si el problema fueran las monedas. */
            if (eleccion.redondo) {
                return `${puedeSalirDelCajon ? 'Ni sumando la caja alcanza. ' : ''}`
                     + `En billetes de ${formatMoney(eleccion.paso)} la sucursal tiene `
                     + `${formatMoney(eleccion.disponible)}: no alcanza. `
                     + `Los ${formatMoney(totalDisponible(lista) - eleccion.disponible)} `
                     + 'que faltan son monedas y se quedan en las bolsas.';
            }
            // No se dice cuánto hay en el cajón: el conteo a ciegas del corte
            // es todo el control, y esta pantalla no puede ser la puerta de al
            // lado por donde se sabe el número (regla del usuario, 1-sep).
            return `${puedeSalirDelCajon ? 'Ni sumando la caja alcanza: en' : 'En'} `
                 + `la sucursal hay ${formatMoney(totalDisponible(lista))} en bolsas${puedeSalirDelCajon ? '.' : ': no alcanza.'}`;
        }
        if (t.etiqueta_entidad && !t.entidad_la_dice_el_papel && !entidad.trim()) {
            return `Falta ${t.etiqueta_entidad.toLowerCase()}.`;
        }
        if (t.pide_boleta && !boleta.trim()) return 'Falta el número de boleta.';
        if (t.foto === 'OBLIGATORIA' && !foto) return 'Falta la foto del comprobante.';
        /* «Otro» dice de qué fue, y si es algo que tiene su propio motivo no
         * se deja anotar acá (decisión del usuario, 2026-10-21). */
        if (esOtro && !detalleSuficiente(nota)) return 'En «Otro» escribe de qué fue, con detalle.';
        if (esOtro) {
            const aviso = vaEnOtroLado(conceptos, 'SALIDA', nota);
            if (aviso) return aviso;
        }
        if (sinComprobante && faltaEnMotivo('SALIDA', motivoCodigo, motivoSinFoto)) {
            return `Sin foto del comprobante: ${faltaEnMotivo('SALIDA', motivoCodigo, motivoSinFoto).toLowerCase()}`;
        }
        // Lo escrito suena a dinero que ENTRA: se confirma antes de sacarlo.
        if (avisoSentido && sentidoConfirmado !== nota.trim()) return 'Confirma que el dinero sale.';
        // Decisión del usuario (2026-08-20): sin una boleta que cuadre, no se
        // registra. Va acá y no en un aviso aparte para que sea la MISMA lista
        // que ya frena el botón — un segundo camino para frenar se olvida de
        // frenar el día que alguien agrega un paso.
        if (bloqueoDeLaFoto) return bloqueoDeLaFoto;
        // Y una boleta que ya se registró no se registra de nuevo: sacaría el
        // dinero dos veces por una sola operación.
        if (problemaDeLaBoleta?.bloquea) return problemaDeLaBoleta.texto;
        return null;
    }, [t, n, eleccion, lista, entidad, boleta, foto, bloqueoDeLaFoto, problemaDeLaBoleta,
        laFotoManda, puedeSalirDelCajon, lectura, leyendo, esOtro, nota, conceptos,
        sinComprobante, motivoSinFoto, motivoCodigo, avisoSentido, sentidoConfirmado, soloCaja]);

    const faltaDeIdentidad = 'Falta identificar a quien se lo lleva.';
    const falta = useMemo(() => {
        if (hayPorConfirmar) return 'Hay una salida confirmándose con la caja. Espera a que termine.';
        if (faltaEnElFormulario) return faltaEnElFormulario;
        if (t?.pide_receptor && (!persona || !vale)) return faltaDeIdentidad;
        return null;
    }, [hayPorConfirmar, faltaEnElFormulario, t, persona, vale]);

    // A qué campo pertenece lo que falta, para que el aviso del pie lleve
    // hasta él (2026-11-14). Se deduce del texto porque las frases nacen
    // arriba, en este mismo archivo; las que no tienen un control (la foto, la
    // persona) devuelven null y el aviso queda como texto.
    const campoDeLaFalta = (() => {
        if (!falta || falta === faltaDeIdentidad) return null;
        if (t?.etiqueta_entidad && falta === `Falta ${t.etiqueta_entidad.toLowerCase()}.`) return 'entidad';
        if (falta === 'Falta cuánto.' || /alcanza/.test(falta)) return 'monto';
        if (falta === 'Falta el número de boleta.' || falta === problemaDeLaBoleta?.texto) return 'boleta';
        if (/^En «Otro»/.test(falta) || (esOtro && falta === vaEnOtroLado(conceptos, 'SALIDA', nota))) return 'nota';
        if (/^Sin foto del comprobante/.test(falta)) return motivoCodigo ? 'motivoSinFoto' : 'motivoCual';
        if (falta === 'Confirma que el dinero sale.') return 'sentido';
        return null;
    })();

    const alIdentificar = useCallback(({ persona: p, vale: v }) => {
        setPersona(p);
        setVale(v);
    }, []);

    /** Vuelve a la espera de identidad: el vale de antes ya no sirve para nada. */
    const olvidarLaIdentidad = useCallback(() => {
        setPersona(null);
        setVale(null);
    }, []);

    // Volver a corregir el formulario suelta la identidad. El vale prueba que
    // esa persona estuvo acá llevándose ESTO; si el monto o el motivo cambian,
    // ya no prueba lo mismo. Además vive 5 minutos, así que reusarlo tras una
    // corrección larga fallaría igual, pero recién al guardar.
    const volverAlFormulario = useCallback(() => {
        setPaso('FORMULARIO');
        setPersona(null);
        setVale(null);
        setError(null);
    }, []);

    const guardar = useCallback(async () => {
        if (falta || guardando || guardandoRef.current) return;
        guardandoRef.current = true;
        setGuardando(true);
        setError(null);
        try {
            let fotoUrl = null;
            // La foto que no sube no frena la salida (2026-11-03): queda en
            // este equipo y se sube sola — ver `data/fotosEnEspera`.
            let fotoPendiente = false;
            const avisarFotoPendiente = () => {
                if (fotoPendiente) showToast?.('La foto se sube sola', 'Se anotó igual: la foto quedó en este equipo y se sube sola cuando el servicio responda. No hace falta repetir nada.', 'warning');
            };
            if (foto) {
                ({ url: fotoUrl, pendiente: fotoPendiente } = await subirComprobanteOEncolar(foto, {
                    // `salaId` primero: con el cajón como origen no hay ninguna
                    // bolsa de la que deducir la sucursal.
                    salaId: salaId
                        ?? (eleccion.repartos[0]
                            && bolsas.find((b) => b.id === eleccion.repartos[0].bolsa_id)?.branch_id),
                    userId: user?.id,
                }));
            }

            /* ── Sale del CAJÓN: es un movimiento de la caja, no de una bolsa ──
             *
             * Otro camino de escritura y a propósito: el dinero del cajón le
             * pertenece al turno abierto, así que la salida se le anota AHÍ —el
             * corte de la noche la va a esperar como vale— y no hay ninguna
             * bolsa que descontar ni etiqueta que reimprimir. El comprobante lo
             * imprime quien nos pasó `onSalidaDeCaja`, que es la pantalla que
             * ya sabe imprimir los movimientos de su caja. */
            /* La entidad va al papel SÓLO si la contestó una persona.
             *
             * Cuando la dice el papel, la nota ya la nombra —«Remesa MONEY GRAM
             * WS»— y repetirla daría «POS Promerica · MONEYGRAM · Remesa MONEY
             * GRAM WS» sobre un campo de 50 caracteres que recorta por la
             * derecha: el concepto perdería justo la parte que dice qué fue.
             * La remesadora no se pierde — se guarda en su columna, sale impresa
             * en el vale y viaja como `recibe` al movimiento de la caja. */
            const entidadDicha = t.entidad_la_dice_el_papel ? '' : entidad.trim();

            if (delCajon) {
                const datosCaja = {
                    monto: n,
                    tipo: t.caja_tipo,
                    // Cómo se llama el motivo en el PAPEL. Viaja porque el
                    // comprobante lo arma quien escribe, y del otro lado el
                    // catálogo es otro: `caja_tipos_movimiento` tiene su propia
                    // etiqueta y no tiene por qué decir lo mismo.
                    etiqueta: t.etiqueta,
                    // Del otro lado no hay motivo, sólo un campo de texto de 50:
                    // el rótulo va adelante para que el papel siga diciendo qué
                    // fue. Es la misma regla del diálogo de movimientos.
                    concepto: [t.etiqueta, entidadDicha, nota.trim()]
                        .filter(Boolean).join(' · ').slice(0, 50),
                    detalle: [entidadDicha, nota.trim()].filter(Boolean).join(' · '),
                    // El texto ENTERO para la base: `concepto` va recortado a
                    // 50 y sin esto la cola se perdía (vacío en las 506).
                    conceptoCompleto: [t.etiqueta, entidadDicha, nota.trim()]
                        .filter(Boolean).join(' · '),
                    clave: claveDeEnvio, diaCaja: dia,
                    motivoSinComprobante: sinComprobante ? notaSinComprobante('SALIDA', motivoCodigo, motivoSinFoto) : '',
                    boleta: boleta.trim() || null,
                    fotoUrl,
                    recibidoPor: t.pide_receptor ? persona?.id : null,
                    vale: t.pide_receptor ? vale : null,
                    ...(ligaTraslados && traslados.length ? { traslados } : {}),
                    // Sin carné no hay a quién atribuirlo: el receptor no es de
                    // la casa (un cliente, un cobrador) y el campo del otro lado
                    // es texto. Se manda la entidad cuando la hay.
                    recibe: t.pide_receptor ? '' : entidad.trim(),
                    persona: t.pide_receptor ? persona : null,
                    /* Lo que el lector contestó, para que del otro lado quede el
                     * rastro y la marca de si el papel respalda ese monto.
                     *
                     * Faltaba, y el hueco no era menor: las SALIDAS son el caso
                     * que costó la corrección de la boleta 018540 —una remesa—,
                     * así que `monto_origen` se estaba escribiendo sólo para las
                     * entradas y era justo el lado que no importaba. Sin esto,
                     * `operar-caja` no tiene con qué derivarla y guarda `null`,
                     * que se lee igual que «monto confirmado». */
                    lectura,
                };
                const diaDeHoy = hoySV();
                const r = await onSalidaDeCaja(datosCaja);
                /* La caja no confirmó: no se sabe si salió. Se guarda para
                 * confirmarla con la MISMA clave y no se invita a repetir. */
                if (esSinConfirmar(r)) {
                    const registro = { clave: claveDeEnvio, dia: diaDeHoy, monto: n, etiqueta: t.etiqueta, caja: { ...datosCaja, diaCaja: diaDeLaClave(claveDeEnvio) }, bolsa: null, motivo: r?.motivo || null };
                    guardarPendiente(registro);
                    releerPendientes();
                    descartar();
                    setError(avisoDeSalida(r?.motivo));
                    return;
                }
                if (!r?.ok) {
                    // `no_salio`: esa clave ya quedó anulada en el servidor. Se
                    // estrena otra (también en el borrador): si no, reintentar
                    // con la vieja da 409 para siempre (Revisión, 2026-12-21).
                    if (r?.noFueHoy) { descartar(); showToast?.('No se mandó', r.error, 'warning', 10000); onClose?.(); return; }
                    estrenarClave(r?.diaCaja);
                    if (t.pide_receptor) olvidarLaIdentidad();
                    // `error` puede venir vacío a propósito: quien escribe ya
                    // mostró el motivo. Repetirlo en rojo acá diría lo mismo
                    // dos veces con dos redacciones.
                    //
                    // Lo que faltaba no era decirlo dos veces sino que el aviso
                    // durara lo que cuesta leerlo: desde el 2026-09-03 un toast
                    // de error vive 10 s y no 3.5 (ver `toastStore`).
                    setError(r?.error || null);
                    return;
                }
                descartar();
                showToast?.('Salida registrada', `De la caja · ${formatMoney(n)}`, 'success');
                avisarFotoPendiente();
                onClose?.();
                return;
            }

            const { data, error: err } = await registrarSalida({
                tipo: t.codigo,
                // En una mixta la bolsa registra SU parte: el servidor exige que
                // los repartos sumen exactamente el monto.
                monto: mixta ? eleccion.deBolsas : n,
                repartos: eleccion.repartos.map(({ bolsa_id, monto: m }) => ({ bolsa_id, monto: m })),
                entidad, numeroBoleta: boleta, fotoUrl, nota,
                recibidoPor: t.pide_receptor ? persona?.id : null,
                vale: t.pide_receptor ? vale : null,
                motivoSinComprobante: sinComprobante ? notaSinComprobante('SALIDA', motivoCodigo, motivoSinFoto) : '',
            });
            if (err) {
                // El vale se gasta en el servidor y vive 5 minutos: si algo
                // falló, el que había ya no vale y hay que volver a escanear.
                if (t.pide_receptor) olvidarLaIdentidad();
                setError(mensajeAmigable(err, 'Vuelve a intentar en un momento.'));
                return;
            }

            // El rastro de la revisión, para que administración pueda ver POR
            // QUÉ el portal dio por buena esa boleta. Falla en silencio a
            // propósito: es auditoría, y la salida ya ocurrió en la realidad.
            if (lectura && !lectura.error) guardarLecturaDeBoleta(data.id, lectura);

            /* ── La parte del cajón de una salida mixta ─────────────────────
             *
             * Va DESPUÉS de la bolsa y ligada a ella (`operacionBolsa`): el
             * servidor hereda de la operación quién retira —el vale de
             * identidad ya se gastó— y la anulación de una arrastra a la otra.
             *
             * Si la caja no la acepta, la parte de la bolsa se ANULA: una
             * salida a medias dejaría $130 descontados de la bolsa por una
             * remesa que no se entregó. Y no imprime su propio comprobante: el
             * vale de la bolsa es el único papel y dice de dónde salió cada
             * parte. */
            if (mixta) {
                const datosCaja = {
                    monto: eleccion.delCajon,
                    tipo: t.caja_tipo,
                    etiqueta: t.etiqueta,
                    concepto: [t.etiqueta, data.folio, entidadDicha, nota.trim()]
                        .filter(Boolean).join(' · ').slice(0, 50),
                    conceptoCompleto: [t.etiqueta, `resto de ${data.folio}`, entidadDicha, nota.trim()]
                        .filter(Boolean).join(' · '),
                    boleta: boleta.trim() || null,
                    fotoUrl,
                    recibe: t.pide_receptor ? '' : entidad.trim(),
                    operacionBolsa: data.id,
                    clave: claveDeEnvio, diaCaja: dia,
                };
                const diaDeHoy = hoySV();
                const r = await onSalidaDeCaja(datosCaja);
                /* No se sabe si la caja escribió su parte: la de la bolsa NO
                 * se anula (sería sacar de la caja sin descontarlo de ningún
                 * lado) y no se dice «No se sacó nada». Se guarda para
                 * confirmarla con la misma clave; el vale sale al confirmar. */
                if (esSinConfirmar(r)) {
                    const registro = { clave: claveDeEnvio, dia: diaDeHoy, monto: n, etiqueta: t.etiqueta, caja: { ...datosCaja, diaCaja: diaDeLaClave(claveDeEnvio) },
                        bolsa: { operacion: data, repartos: eleccion.repartos }, motivo: r?.motivo || null };
                    guardarPendiente(registro);
                    releerPendientes();
                    descartar();
                    setError(avisoDeSalida(r?.motivo, data.folio));
                    return;
                }
                if (!r?.ok) {
                    if (r?.noFueHoy) { descartar(); showToast?.('No se mandó', r.error, 'warning', 10000); onClose?.(); return; }
                    estrenarClave(r?.diaCaja);
                    if (t.pide_receptor) olvidarLaIdentidad();
                    // La bolsa ya la anuló el servidor en la misma operación;
                    // si no pudo, su texto lo dice (`bolsa_sin_anular`).
                    setError(r?.error || 'La caja no aceptó la salida: no salió dinero. Vuelve a anotarla.');
                    return;
                }
            }

            // El dinero ya salió: el borrador se descarta ACÁ, antes de cerrar.
            descartar();
            showToast?.('Salida registrada', mixta
                ? `${data.folio} · ${formatMoney(eleccion.deBolsas)} de la bolsa y ${formatMoney(eleccion.delCajon)} de la caja`
                : `${data.folio} · ${formatMoney(n)}`, 'success');
            avisarFotoPendiente();
            onHecho?.(data, eleccion.repartos);
            onClose?.();
        } catch (e) {
            if (t?.pide_receptor) olvidarLaIdentidad();
            setError(mensajeAmigable(e, 'No se pudo registrar.'));
        } finally {
            guardandoRef.current = false;
            setGuardando(false);
        }
    }, [falta, guardando, foto, eleccion, bolsas, user, t, n, entidad, boleta, nota,
        persona, vale, lectura, olvidarLaIdentidad, showToast, onHecho, onClose, descartar, ligaTraslados, traslados,
        delCajon, mixta, onSalidaDeCaja, salaId, sinComprobante, motivoSinFoto, motivoCodigo, claveDeEnvio, dia, estrenarClave,
        guardarPendiente, releerPendientes]);

    /* ── Confirmar con la caja la salida que quedó sin confirmar ────────────
     * El servidor la confirma solo; esto es para no esperarlo. La de este equipo
     * se vuelve a mandar con la MISMA clave (el servidor la liga o la manda una
     * vez); la que anotó otro equipo, por su número. */
    const confirmarConLaCaja = useCallback(async (p) => {
        const reg = p.registro;
        if (confirmando || (reg && !onSalidaDeCaja)) return;
        // Una de otro día no se vuelve a mandar: entraría en la caja de hoy. Si
        // el servidor la tiene, él sabe de qué día es; si no, sólo se pregunta.
        const deOtroDia = !!reg && esDeOtroDia(reg);
        setConfirmando(p.clave);
        setError(null);
        try {
            if (deOtroDia && !p.enElServidor) { await releerPendientes(); return; }
            if (!reg || deOtroDia) {
                const r = await mandarALaCaja({ sala: salaId, movimiento: p.movimiento });
                if (r?.error) setError(noSalio(r) ? mensajeAmigable(r.error) : avisoDeSalida(motivoDeSalida(r.error), p.folio));
                else showToast?.('Salida confirmada', p.folio ? `Imprime el vale ${p.folio} desde el detalle de la bolsa.` : `De la caja · ${formatMoney(p.monto)}`, 'success');
                await releerPendientes();
                return;
            }
            const r = await onSalidaDeCaja({ ...reg.caja, preguntarDia: false });
            if (r?.ok) {
                olvidarPendiente();
                if (reg.bolsa) {
                    showToast?.('Salida confirmada', `${reg.bolsa.operacion.folio} · ${formatMoney(reg.monto)}`, 'success');
                    onHecho?.(reg.bolsa.operacion, reg.bolsa.repartos);
                }
                onClose?.();
                return;
            }
            if (esSinConfirmar(r)) {
                const motivo = r?.motivo || reg.motivo || null;
                guardarPendiente({ ...reg, motivo });
                setError(avisoDeSalida(motivo, reg.bolsa?.operacion.folio));
                return;
            }
            // De la caja de otro día: el dinero pudo salir aquel día. No se olvida.
            if (esDeOtraCaja(r)) {
                if (apartarPendiente({ ...reg, bolsaAnulada: !!reg.bolsa && r.bolsaAnulada === true })) estrenarClave();
                setError(TEXTO_DE_OTRA_CAJA);
                return;
            }
            // La caja la rechazó: no salió. Se olvida y se estrena clave. Si era
            // mixta, la bolsa ya la anuló el servidor (o su texto dice que no pudo).
            olvidarPendiente();
            estrenarClave();
            setError(r?.error || 'La caja no aceptó la salida: no salió dinero. Vuelve a anotarla.');
        } catch (e) {
            setError(mensajeAmigable(e, 'No se pudo confirmar. Vuelve a intentar en un momento.'));
        } finally {
            setConfirmando(null);
        }
    }, [onSalidaDeCaja, confirmando, salaId, showToast, onHecho, onClose, guardarPendiente, olvidarPendiente, apartarPendiente, estrenarClave, releerPendientes]);

    const enIdentidad = paso === 'IDENTIDAD' && !!t?.pide_receptor;

    /* De dónde sale. Se muestra y no sólo se calcula: el papel que va a entrar a
       esa bolsa dice justamente esto.

       El folio no alcanza para saber CUÁL es sobre la mesa: las bolsas de una
       sala se distinguen por el corte del que nacieron, y eso —día y hora— es lo
       que dice la etiqueta pegada afuera. Pedido del usuario el 2026-08-17. */
    /* ── Los campos que cambian de lugar según quién manda ──────────────────
     *
     * Armados acá y no en el `return` porque el ORDEN depende del motivo: en una
     * remesa la foto va antes que el monto y el número —los trae ella—, y en los
     * demás motivos el monto va primero como siempre. Escribirlos dos veces en
     * las dos ramas es cómo terminan siendo dos campos que se parecen y se
     * comportan distinto. */

    /* Un dato que trajo la boleta: se muestra, no se pide.
     *
     * Misma caja que «Sale de» —el otro bloque de la pantalla que informa en vez
     * de preguntar— para que se lea de un vistazo cuál de los dos es: lo que hay
     * que decidir tiene casilla, lo que el papel ya dijo tiene tarjeta.
     *
     * Y NO se puede escribir encima. Regla del usuario, 2026-08-21: «la única
     * forma en que no quede informativo es si la foto no logra distinguir el
     * monto o boleta». El papel es la verdad de una remesa; si lo que muestra no
     * es lo que dice la boleta, lo que hay que corregir es la FOTO —volver a
     * elegirla vuelve a leer y vuelve a decidir estos campos—, no el número.
     * Una casilla encima del dato leído invita justo a lo contrario: escribir un
     * monto que el comprobante no respalda. */
    const datoDeLaBoleta = (etiqueta, valor) => (
        <div data-surface="card" className="p-3">
            <span className="text-caption font-black uppercase tracking-widest text-content-3 block">
                {etiqueta}
            </span>
            <span className="text-body-lg font-bold tabular-nums text-content truncate block">
                {valor}
            </span>
        </div>
    );

    /* Qué campos los pone la foto. La regla vale para TODO motivo con foto y no
     * sólo para la remesa: si el dato salió del papel, salió del papel. Lo que
     * la lectura NO pudo distinguir no entra acá —se queda en casilla vacía—,
     * que es el único caso en que estos dos campos se escriben a mano. */
    const montoLoTrajoLaFoto = deLaFoto.includes('el monto');
    const boletaLoTrajoLaFoto = deLaFoto.includes('el número');

    /* `maskType="DECIMAL"` y no `type="number"`: el separador decimal del campo
     * nativo lo pone el idioma de CADA computadora, así que el mismo portal
     * aceptaba el punto en una caja y sólo la coma en la otra — y la tecla
     * rechazada no avisa, se pierde. En dinero eso es un monto equivocado. La
     * máscara acepta las dos y deja siempre punto. */
    const campoMontoEscrito = montoFijo != null ? datoDeLaBoleta('Cuánto (fijo)', formatMoney(montoFijo))
        : montoLoTrajoLaFoto ? datoDeLaBoleta('Cuánto', formatMoney(n)) : (
        <PortalInput
            label="Cuánto" name="monto" inputMode="decimal"
            maskType="DECIMAL" icon={HandCoins}
            value={monto} onChange={(e) => setMonto(e.target.value)}
            placeholder="0.00" inputClassName="tabular-nums"
        />
    );
    /* Con un tipo que liga traslados, la lista va debajo del monto: es parte
     * de cuánto se paga (un viaje, aunque lleve varios). */
    const campoMonto = !ligaTraslados ? campoMontoEscrito : (
        <div className="flex flex-col gap-3 sm:col-span-2">
            {campoMontoEscrito}
            <div data-campo="traslados" className="flex flex-col gap-2">
                <span className="text-caption font-black uppercase tracking-widest text-content-3 ml-1 block">
                    Traslados que lleva (opcional)
                </span>
                <p className="m-0 text-body-sm text-content-3">
                    {`Es ${formatMoney(montoFijo ?? 1)} por viaje, aunque lleve varios.`}
                </p>
                {cargandoTraslados ? <div className="skeleton h-11 rounded-xl" />
                    : lecturaTraslados.error ? <Notice variant="warning" compact>{`${lecturaTraslados.error} Puedes registrarlo sin elegir traslados.`}</Notice>
                    : lecturaTraslados.data.length === 0 ? <p className="m-0 text-body-sm text-content-3">No hay traslados aprobados por pagar.</p>
                    : lecturaTraslados.data.map((x) => (
                        <Checkbox key={x.id} checked={traslados.includes(x.id)}
                            onChange={(v) => alternarTraslado(x.id, !!v)}
                            label={`${x.origen} → ${x.destino}`}
                            description={[
                                x.unidades != null ? `${x.unidades} ${Number(x.unidades) === 1 ? 'producto' : 'productos'}` : null,
                                x.aprobado ? `aprobado ${fechaTexto(x.aprobado, { day: 'numeric', month: 'short' })}` : null,
                            ].filter(Boolean).join(' · ')} />
                    ))}
            </div>
        </div>
    );

    /* Si el campo tiene lista propia —las remesadoras—, es un desplegable: así
     * lo que se guarda coincide con el catálogo por construcción y no por cómo
     * lo escribió cada quien. */
    /* El campo sólo cuando lo contesta una PERSONA. Con
     * `entidad_la_dice_el_papel` la lista sigue existiendo —es contra lo que se
     * normaliza «MONEY GRAM WS» a «MONEYGRAM»— pero no se pregunta: la
     * remesadora sale de la boleta, y en un retiro no hay ninguna. */
    const campoEntidad = t?.etiqueta_entidad && !t?.entidad_la_dice_el_papel && (opciones.length ? (
        <div>
            <span className="text-caption font-black uppercase tracking-widest text-content-3 ml-1 mb-1.5 block">
                {t.etiqueta_entidad}
            </span>
            <LiquidSelect
                value={entidad} onChange={setEntidad}
                options={opciones}
                placeholder="Elegir…" ariaLabel={t.etiqueta_entidad}
            />
        </div>
    ) : (
        <PortalInput
            label={t.etiqueta_entidad} name="entidad"
            value={entidad} onChange={(e) => setEntidad(e.target.value)}
            placeholder="A quién se le paga"
        />
    ));

    const campoBoleta = t?.pide_boleta && (
        <div className="space-y-2">
            {/* El aviso de abajo NO se mueve con el campo: la boleta repetida
                frena el registro, y esconderlo al mostrar el número como dato
                dejaría sin explicación un botón trabado. */}
            {boletaLoTrajoLaFoto ? datoDeLaBoleta('Número de boleta', boleta) : (
                <PortalInput
                    label="Número de boleta" name="boleta"
                    value={boleta} onChange={(e) => setBoleta(e.target.value)}
                    placeholder={laFotoManda ? 'Lo trae la boleta' : 'El de la boleta del POS'}
                />
            )}
            {/* Va pegado al campo del número y no arriba con el error general:
                habla de ESTE campo, y un aviso lejos del control que lo causa se
                lee como un problema de otra cosa. */}
            {problemaDeLaBoleta && (
                <Notice variant={problemaDeLaBoleta.tono} compact icon={AlertTriangle}>
                    {problemaDeLaBoleta.texto}
                </Notice>
            )}
        </div>
    );

    /* Del cajón: una sola línea, y dice qué va a pasar del otro lado.
     *
     * NO lleva cuánto queda en la caja —a diferencia de la bolsa, que sí lo
     * dice— porque ese número es la respuesta del conteo a ciegas del corte, y
     * decirlo acá sería entregarlo por la puerta de al lado (regla del usuario,
     * 1-sep). Lo que sí hay que decir es que la caja se entera: sin eso, quien
     * lo registra no tiene cómo saber que el corte de la noche no le va a
     * marcar un faltante. */
    const saleDelCajon = delCajon && Number.isFinite(n) && n > 0 && (
        <div data-surface="card" className="p-3 space-y-1">
            <span className="text-caption font-black uppercase tracking-widest text-content-3">
                Sale de
            </span>
            <div className="flex items-baseline justify-between gap-2">
                <span className="text-label text-content truncate">
                    La caja
                    <span className="text-caption text-content-3">
                        {' '}· queda anotado como vale del turno
                    </span>
                </span>
                <span className="text-label font-bold tabular-nums text-content shrink-0">
                    {formatMoney(n)}
                </span>
            </div>
            <p className="text-caption text-content-3 pt-1">
                Ninguna bolsa se abre. El efectivo sale de la caja.
            </p>
        </div>
    );

    const saleDeUnaBolsa = eleccion.repartos.length > 0 && (
        <div data-surface="card" className="p-3 space-y-1.5">
            <span className="text-caption font-black uppercase tracking-widest text-content-3">
                Sale de
            </span>
            {eleccion.repartos.map((r) => {
                const b = lista.find((x) => x.id === r.bolsa_id);
                return (
                    <div key={r.bolsa_id} className="flex items-baseline justify-between gap-2">
                        <span className="text-label text-content truncate">
                            {r.folio}
                            <span className="text-caption text-content-3">
                                {b ? ` · corte del ${fechaCorta(b.fecha)} ${hora12(b.hora)}` : ''}
                                {' '}· quedan {formatMoney((b?.saldo || 0) - r.monto)}
                            </span>
                        </span>
                        <span className="text-label font-bold tabular-nums text-content shrink-0">
                            {formatMoney(r.monto)}
                        </span>
                    </div>
                );
            })}
            {/* La parte del cajón de una mixta. No dice cuánto QUEDA en la
                caja: el conteo a ciegas del corte es todo el control (1-sep). */}
            {mixta && (
                <div className="flex items-baseline justify-between gap-2">
                    <span className="text-label text-content truncate">
                        La caja
                        <span className="text-caption text-content-3">
                            {' '}· el resto, anotado como vale del turno
                        </span>
                    </span>
                    <span className="text-label font-bold tabular-nums text-content shrink-0">
                        {formatMoney(eleccion.delCajon)}
                    </span>
                </div>
            )}
            {mixta && (
                <p className="text-caption text-content-3 pt-1">
                    La bolsa no alcanzaba sola: la caja pone lo que falta. Sale un solo
                    vale que dice cuánto salió de cada lado.
                </p>
            )}
            {eleccion.combinada && !mixta && (
                <p className="text-caption text-warning-text pt-1">
                    Ninguna bolsa alcanzaba sola: van a salir {eleccion.repartos.length} vales,
                    uno para cada bolsa.
                </p>
            )}
            {/* Por qué a una bolsa le quedan $3.85 y no cero. Sin decirlo, el
                reparto se lee como una cuenta que no cerró — y es al revés: es
                la regla haciendo su trabajo. */}
            {eleccion.redondo && (
                <p className="text-caption text-content-3 pt-1">
                    Salen billetes de {formatMoney(eleccion.paso)}: las monedas se quedan
                    en cada bolsa.
                </p>
            )}
        </div>
    );

    /* Qué va al lado del MOTIVO, y si va algo.
     *
     * Con la foto mandando iba la remesadora —el único dato que el papel no
     * decía—. Desde que la dice, «POS Promerica» no tiene nada que preguntar
     * ahí: sin esta variable el motivo se quedaba en media rejilla con una
     * columna vacía al lado, y una casilla que no existe se lee como una que no
     * cargó. */
    const acompanaAlMotivo = t ? (laFotoManda ? campoEntidad : campoMonto) : null;

    /* UN solo bloque «Sale de», y el que corresponda. Se resuelve acá y no en
       cada uno de los tres sitios donde se dibuja: tres condiciones para la
       misma pregunta es cómo dos de ellas se quedan viejas. */
    const saleDe = delCajon ? saleDelCajon : saleDeUnaBolsa;

    /* El título dice la VERDAD de esta pantalla, y no es la misma en las tres.
     *
     * Desde Mi caja el origen lo decide el monto —cajón primero, bolsas
     * después—, así que el papel es «Sacar efectivo». Desde el módulo de Bolsas
     * y desde la baldosa del Inicio el cajón no es un origen posible: las dos
     * muestran bolsas de VARIAS salas y no operan ninguna caja, así que ahí
     * sigue siendo «Sacar dinero de una bolsa». Un título que prometiera elegir
     * el origen donde no se puede elegir sería peor que el viejo. */
    const titulo = onSalidaDeCaja ? 'Sacar efectivo' : 'Sacar dinero de una bolsa';

    return (
        <LiquidModal open={!!abierto} onClose={guardando ? undefined : onClose}
            maxWidth="max-w-lg" className="h-fit" ariaLabel={titulo}>
            <LiquidModal.Header titulo={titulo}
                subtitulo={enIdentidad
                    ? `${t.etiqueta} · ${formatMoney(n)}`
                    : lista.length
                        ? `${lista.length} ${lista.length === 1 ? 'bolsa' : 'bolsas'} en la sucursal · ${formatMoney(totalDisponible(lista))}`
                        : 'Sin bolsas con efectivo en la sucursal'}
                onClose={guardando ? undefined : onClose} />

            <LiquidModal.Body className="space-y-4">
                {pendientes.map((p) => (
                    <Notice key={p.clave} variant={p.estado === 'dia_cerrado' ? 'info' : 'warning'} icon={AlertTriangle}>
                        <span className="flex flex-col gap-2" aria-live="polite">
                            <span>{textoPendiente(p, formatMoney, p.quien?.nombre ? shortEmployeeName(p.quien.nombre) : '')}</span>
                            {p.estado === 'dia_cerrado' ? (p.enElServidor ? null : (
                                <span>
                                    <Button variant="secondary" size="sm" disabled={guardando} onClick={async () => {
                                        if (!await quitarPendiente(p)) setError('No se pudo quitar. Vuelve a intentar en un momento.');
                                    }}>
                                        Ya la revisé
                                    </Button>
                                </span>
                            )) : onSalidaDeCaja ? (
                                <span>
                                    <Button variant="secondary" size="sm" loading={confirmando === p.clave}
                                        disabled={!!confirmando || guardando} onClick={() => confirmarConLaCaja(p)}>
                                        Confirmar con la caja
                                    </Button>
                                </span>
                            ) : p.enElServidor ? null : <span>Confírmala desde Mi caja.</span>}
                        </span>
                    </Notice>
                ))}
                {noSeGuardo && (
                    <Notice variant="warning" icon={AlertTriangle}>Este equipo no pudo guardar la salida. No cierres esta página hasta que se confirme.</Notice>
                )}
                {falloPendientes && (
                    <Notice variant="info">No se pudo revisar si hay salidas sin confirmar. Míralo en la lista de hoy antes de anotar otra.</Notice>
                )}
                {/* ── Paso 2: quién se lleva el efectivo ──────────────────────
                    Sólo esto en pantalla, y a propósito: el lector es un
                    `keydown` global y no cancela la tecla, así que mientras
                    espera un carné no puede haber ningún campo de texto
                    dibujado. Arriba queda el resumen de lo que se está por
                    sacar, que es lo que la persona firma. */}
                {enIdentidad ? (
                    <>
                        {saleDe}
                        <IdentidadDeQuienRetira
                            activo={!!abierto && !guardando}
                            persona={persona}
                            onIdentificada={alIdentificar}
                            onOlvidar={olvidarLaIdentidad}
                            bloqueado={guardando}
                        />
                    </>
                ) : (
                    <>
                        {!lista.length && (
                            <Notice variant="info" icon={Package}>
                                <span className="font-bold">No hay de dónde sacar</span>
                                <span className="block mt-0.5 font-normal text-content-2">
                                    Las bolsas nacen al confirmar un corte. Si el efectivo ya se entregó,
                                    el dinero para la remesa sale de la caja.
                                </span>
                            </Notice>
                        )}

                        {/* El motivo va PRIMERO porque gobierna el resto del panel:
                            de él dependen la remesadora, la boleta, la foto y si hay
                            que identificar a alguien. Leerlo después de rellenar
                            campos que él mismo decide es leerlo al revés. */}
                        {/* El MOTIVO manda y va primero; qué lo acompaña a su
                            derecha depende de él. Cuando la foto manda, el
                            monto todavía no se conoce —lo trae la boleta—, así
                            que al lado va la remesadora, que es el único dato
                            que el papel no dice.

                            Y mientras NO hay motivo, va solo y a lo ancho.
                            Reportado el 2026-08-21: «si no se ha puesto el
                            motivo, que no ponga los inputs, ya que no tiene
                            sentido». Tenía razón —el propio comentario de abajo
                            dice «sin motivo elegido no se pinta ninguno» y el
                            monto y el detalle se habían quedado fuera de esa
                            regla—: un «Cuánto» sobre una decisión que nadie
                            tomó pide un número para una salida que todavía no
                            se sabe qué es, y el motivo puede cambiar cuánto se
                            puede sacar y de qué bolsa. */}
                        {/* ── El borrador se OFRECE ──────────────────────────
                            Va acá, arriba del motivo, porque el motivo es el
                            campo que el borrador llenaba en silencio y el aviso
                            tiene que estar donde se mira la consecuencia. Ver
                            el bloque de `ofrecerBorrador`. */}
                        {ofrecerBorrador && (
                            <AvisoDeBorrador cuando={cuando}
                                onRecuperar={reponerBorrador} onDescartar={tirarBorrador} />
                        )}

                        <div className={acompanaAlMotivo ? 'grid grid-cols-1 sm:grid-cols-2 gap-3' : ''}>
                            <div>
                                <span className="text-caption font-black uppercase tracking-widest text-content-3 ml-1 mb-1.5 block">
                                    Motivo
                                </span>
                                {/* `clearLabel` explícito: el default de
                                    `LiquidSelect` es «Todos», que sirve para
                                    filtrar una lista y no significa nada sobre
                                    el motivo de una salida de dinero — abrir el
                                    desplegable ofrecía «Todos» arriba de
                                    «Remesa» y «Gasto o compra». Lo dice el
                                    propio componente en su contrato: en un
                                    formulario de datos va otra palabra. */}
                                {catalogoCaja === 'fallo' && (
                                    <Notice variant="warning" compact>
                                        <span className="flex flex-wrap items-center justify-between gap-2">
                                            <span>No se pudieron leer los motivos. Vuelve a intentarlo.</span>
                                            <Button variant="secondary" size="sm" onClick={leerCatalogoCaja}>Reintentar</Button>
                                        </span>
                                    </Notice>
                                )}
                                <LiquidSelect
                                    value={tipo} onChange={elegirMotivo}
                                    options={ofrecidos.map((x) => ({ value: x.codigo, label: x.etiqueta }))}
                                    placeholder="Elegir…" clearLabel="Sin elegir"
                                    ariaLabel="Motivo de la salida"
                                />
                            </div>
                            {acompanaAlMotivo}
                        </div>

                        {/* Lo que hay que saber de ESTE motivo, dicho por el
                            catálogo (`bolsas_tipos_salida.leyenda`) y no por un
                            `if` sobre el código. Hoy es «El dinero queda en sala
                            de ventas», que es lo único que distingue un cambio
                            por monedas de un retiro: el efectivo no sale de la
                            empresa, cambia de forma. Va arriba del reparto
                            porque explica qué se está registrando, y se imprime
                            en el vale que se archiva con los comprobantes. */}
                        {t?.leyenda && (
                            <Notice variant="info" compact icon={HandCoins}>
                                {t.leyenda}
                            </Notice>
                        )}

                        {/* `t &&` no es de más: sin motivo `laFotoManda` es
                            false, así que sin esto el bloque quedaba dependiendo
                            de que `eleccion` esté vacía en vez de decir la
                            regla. */}
                        {!!t && !laFotoManda && saleDe}

                        {/* ── De acá abajo, todo lo pide el MOTIVO ─────────────
                            Sin motivo elegido no se pinta ninguno: la remesadora es
                            de una remesa, no del formulario. Cuál aparece y cómo se
                            rotula sale del catálogo (`bolsas_tipos_salida`), no de
                            `if`s acá.

                            Y si el campo tiene lista propia —las remesadoras—, es un
                            desplegable: así lo que se guarda coincide con el catálogo
                            por construcción y no por cómo lo escribió cada quien. */}
                        {/* Con la foto mandando, la remesadora ya salió arriba
                            junto al motivo. */}
                        {!laFotoManda && campoEntidad}
                        {!laFotoManda && campoBoleta}
                        {/* `FileField` y no un `<input type="file">` suelto: el canónico
                            de §15.9. Las dos excepciones vivas son selectores de foto
                            donde el disparador ES la imagen (avatar, foto de producto) —
                            acá el adjunto es una fila más del formulario, que es
                            exactamente el caso que el canónico resuelve, con su límite
                            de tamaño y su estado de «falta y es error».

                            Cuando es opcional se dice EN el rótulo y la caja va en
                            neutro: la caja ámbar de «pendiente» sobre algo que no
                            frena se lee como un error que no lo es. */}
                        {/* La foto pasa por el EDITOR antes de guardarse
                            (2026-08-20). Hasta ese día entraba tal cual salía del
                            teléfono: el mostrador, la caja registradora y media
                            estantería alrededor de una boleta que ocupaba un
                            tercio del cuadro, y sin ninguna vista previa para
                            darse cuenta. El usuario lo pidió mirando una:
                            «que sólo se guarde la boleta, que detectes y
                            recortes el papel», «mostrar vista previa y ajustar».

                            El editor es el mismo canónico de las recetas de
                            bitácoras, con el perfil `boleta`: recorte, enderezado,
                            «Aclarada» —que es lo que hace legible una boleta
                            térmica— y un tamaño único de salida. Si alguien
                            cancela el editor, no queda foto: no se guarda a
                            medias lo que se pidió preparar. */}
                        {t?.foto !== 'NO' && !!t && (
                            <FileField
                                /* Sin el editor de `FileField`: esta pantalla abre el suyo, con el
                                tipo de papel que sabe que va a recibir. Que lo abriera también
                                el canónico serían DOS editores encadenados sobre la misma
                                foto. El QR del teléfono sí queda. */
                                conEditor={false}
                                label={t.foto === 'OPCIONAL'
                                    ? 'Foto del comprobante (opcional)'
                                    : 'Foto del comprobante'}
                                accept="image/*"
                                maxSizeMB={10}
                                file={foto}
                                onChange={alElegirFoto}
                                emptyState={t.foto === 'OPCIONAL' ? 'neutral' : 'pending'}
                                hint={t.foto === 'OPCIONAL'
                                    ? 'Si te dieron comprobante, adjúntalo. Antes de guardarlo vas a poder recortarlo.'
                                    : laFotoManda
                                        ? 'La boleta que imprimió el POS. De ahí salen el monto y el número; antes de guardarla vas a poder recortarla.'
                                        : 'La boleta que imprimió el POS. Antes de guardarla vas a poder recortarla.'}
                            />
                        )}

                        {/* Qué dijo el lector. Va pegado al campo de la foto y
                            no arriba con el error general: habla de ESTA foto, y
                            un aviso lejos del control que lo causa se lee como
                            un problema de otra cosa. */}
                        {leyendo && (
                            <Notice variant="info" compact icon={ScanLine}>
                                Revisando la boleta…
                            </Notice>
                        )}
                        {!leyendo && problemaDeLaFoto && (
                            <Notice variant={problemaDeLaFoto.tono} compact icon={AlertTriangle}>
                                {problemaDeLaFoto.texto}
                            </Notice>
                        )}
                        {!leyendo && avisoDeLaFoto && (
                            <Notice variant={avisoDeLaFoto.tono} compact icon={AlertTriangle}>
                                {avisoDeLaFoto.texto}
                            </Notice>
                        )}
                        {/* Qué campos llenó la foto. Un campo que se llena solo
                            y no dice de dónde salió no se revisa: o se cree sin
                            mirar, o se desconfía y se vuelve a escribir. */}
                        {!leyendo && pisadosPorLaFoto.length > 0 && (
                            <Notice variant="warning" compact icon={AlertTriangle}>
                                {textoDeLoCorregido(pisadosPorLaFoto)}
                            </Notice>
                        )}
                        {!leyendo && deLaFoto.length > 0 && (
                            <Notice variant="info" compact icon={ScanLine}>
                                {textoDeLoTomado(deLaFoto)}
                            </Notice>
                        )}

                        {/* ── Lo que trajo la boleta, para confirmarlo ────────
                            Aparecen DESPUÉS de la foto y sólo cuando el lector
                            ya contestó: si leyó, vienen con el dato puesto; si
                            no pudo, vienen vacíos para escribirlo.

                            Lo que la foto trajo se muestra como DATO y no como
                            casilla (usuario, 2026-08-21: «¿no debería quedar como
                            informativo nada más?»): pedir que se revise algo que
                            ya está decidido invita a pisarlo sin querer, y esto
                            es el monto de una salida de dinero.

                            Lo único que viene en casilla es lo que la foto NO
                            pudo distinguir (usuario, 2026-08-21) — y entonces la
                            casilla sale vacía, con su aviso. Corregir un dato
                            leído es volver a tomar la foto: la boleta es la
                            verdad de una remesa, y un número escrito encima del
                            papel es justo lo que la revisión existe para
                            impedir. */}
                        {laFotoManda && datosALaVista && (
                            <>
                                {/* Lo que la boleta no dejó leer se dice, no se
                                    deja adivinar por un campo vacío: «si tiene
                                    dudas, que sí pida esos datos». */}
                                {!leyendo && faltaLeer.length > 0 && (
                                    <Notice variant="warning" compact icon={AlertTriangle}>
                                        {`La boleta no dejó leer ${juntarConY(faltaLeer)}. `
                                         + `${faltaLeer.length === 1 ? 'Escríbelo' : 'Escríbelos'} a mano.`}
                                    </Notice>
                                )}
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    {campoMonto}
                                    {campoBoleta}
                                </div>
                                {saleDe}
                            </>
                        )}
                        {/* El «todo bien» sólo cuando de verdad se comparó y
                            de verdad coincidió.
                              · con el aviso de la entidad puesto, este cartel
                                diría lo contrario del que está justo encima;
                              · y con campos llenados por la foto no hubo nada
                                que comparar — el servidor no compara contra un
                                campo vacío—, así que decir «coincide con lo que
                                escribiste» sería afirmar una verificación que
                                no ocurrió. Ese caso ya tiene su propio aviso,
                                el que pide revisarlos. */}
                        {!leyendo && foto && lectura?.veredicto === 'OK' && !avisoDeLaFoto
                            && deLaFoto.length === 0 && seComparoAlgo && (
                            <Notice variant="success" compact icon={ScanLine}>
                                La boleta coincide con lo que escribiste.
                            </Notice>
                        )}

                        {porEditar && (
                            <Suspense fallback={null}>
                                <EditorDeDocumento
                                    tipo="boleta"
                                    file={porEditar}
                                    recuadro={sugerido?.recuadro || null}
                                    esquinas={sugerido?.esquinas || null}
                                    giroSugerido={sugerido?.giro || 0}
                                    onCancel={() => setPorEditar(null)}
                                    /* Lo que sale del editor SE LEE: es la
                                       única lectura de una foto tomada acá
                                       (ver la nota de `alElegirFoto`). Sin
                                       esto la foto se adjuntaba muda y el
                                       formulario quedaba sin salida. */
                                    onConfirm={(lista) => {
                                        setPorEditar(null);
                                        alElegirFoto(lista, { yaPreparado: true });
                                    }}
                                />
                            </Suspense>
                        )}

                        {/* El detalle también espera al motivo: es una nota
                            SOBRE la salida, y sin motivo todavía no hay salida
                            de la que anotar nada. Y cuando la foto manda espera
                            además a la foto, por lo mismo que el monto y el
                            número: es ella quien lo contesta.

                            Ahí cambia de rótulo y deja de ser opcional en el
                            texto —«Qué fue»—: en «POS Promerica» el motivo
                            nombra el APARATO, así que esta línea es lo único que
                            dice si fue una remesa, un retiro o un depósito. Sigue
                            siendo un campo abierto a propósito: el monto y el
                            número los coteja el servidor contra el papel y por
                            eso quedan cerrados, pero esto es una frase derivada
                            y hay que poder agregarle lo que el papel no dice. */}
                        {!!t && (!laFotoManda || datosALaVista) && (
                            <PortalTextarea
                                label={laFotoManda ? 'Qué fue' : esOtro ? 'De qué fue' : 'Detalle (opcional)'}
                                name="nota" rows={2}
                                value={nota} onChange={(e) => setNota(e.target.value)}
                                placeholder={laFotoManda
                                    ? 'Lo dice la boleta: remesa, retiro de efectivo…'
                                    : esOtro
                                        ? 'Qué se pagó, a quién y quién lo autorizó'
                                        : 'Cualquier cosa que ayude a entenderlo después'}
                            />
                        )}
                        {!!t && avisoSentido && (
                            <div data-campo="sentido">
                                <Notice variant={sentidoConfirmado === nota.trim() ? 'info' : 'warning'} compact>
                                    <span className="flex flex-wrap items-center justify-between gap-2">
                                        <span>{sentidoConfirmado === nota.trim() ? 'Confirmaste que sale de la caja.' : avisoSentido}</span>
                                        {sentidoConfirmado !== nota.trim() && (
                                            <Button variant="secondary" size="sm" onClick={() => setSentidoConfirmado(nota.trim())}>Sí, es una salida</Button>
                                        )}
                                    </span>
                                </Notice>
                            </div>
                        )}

                        {/* Sin comprobante sale igual y queda pendiente de
                            autorización: del cajón desde el 2026-10-21, de una
                            bolsa desde el 2026-10-22 («sigue opcional con
                            aprobación de solicitud»). */}
                        {!!t && sinComprobante && (
                            <>
                                <Notice variant="warning" compact>
                                    Sin foto del comprobante, esta salida queda pendiente de autorización.
                                </Notice>
                                <div data-campo="motivoCual">
                                    <span className="text-caption font-black uppercase tracking-widest text-content-3 ml-1 mb-1.5 block">Por qué no hay comprobante</span>
                                    <LiquidSelect name="motivoCual" ariaLabel="Por qué no hay comprobante" placeholder="Elige el motivo"
                                        value={motivoCodigo} onChange={setMotivoCodigo} clearable={false}
                                        options={motivosDe('SALIDA').map((m) => ({ value: m.codigo, label: m.texto }))} />
                                </div>
                                {motivoCodigo && (
                                    <PortalTextarea
                                        label={motivosDe('SALIDA').find((m) => m.codigo === motivoCodigo)?.detalle ? 'Cuéntalo' : 'Algo más (opcional)'}
                                        name="motivoSinFoto" rows={2}
                                        value={motivoSinFoto} onChange={(e) => setMotivoSinFoto(e.target.value)}
                                        placeholder="Ej.: el proveedor manda la factura mañana"
                                    />
                                )}
                            </>
                        )}
                    </>
                )}
            </LiquidModal.Body>

            <LiquidModal.Footer>
                <div className="flex items-center justify-between gap-3 w-full flex-wrap">
                    {/* El motivo va en el pie, junto al botón: al final del
                        formulario quedaba bajo el borde a 1024×768. */}
                    {error && (
                        <div ref={avisoDeError} tabIndex={-1} className="basis-full rounded-card">
                            <Notice variant="danger" icon={AlertTriangle} role="alert">{error}</Notice>
                        </div>
                    )}
                    {/* Lo que falta: completo (antes se cortaba) y, si tiene
                        campo, lleva hasta él. */}
                    {falta ? <AvisoDeFalta motivo={falta} onIr={campoDeLaFalta ? () => irAlCampo(campoDeLaFalta) : null} /> : (
                    <span className="text-caption text-content-3 min-w-0 truncate">
                        {(delCajon
                            ? 'Sale el comprobante de la caja para archivar'
                            : mixta
                                ? 'Sale un vale para archivar y la etiqueta nueva de la bolsa'
                                : eleccion.repartos.length > 1
                                ? `Sale un vale para archivar y ${eleccion.repartos.length} etiquetas nuevas`
                                : 'Sale un vale para archivar y la etiqueta nueva de la bolsa')}
                    </span>)}
                    <div className="flex items-center gap-2 ml-auto">
                        {enIdentidad ? (
                            <Button variant="ghost" icon={ArrowLeft} onClick={volverAlFormulario}
                                disabled={guardando}>
                                Volver
                            </Button>
                        ) : (
                            <Button variant="ghost" onClick={onClose} disabled={guardando}>Cancelar</Button>
                        )}
                        {/* Un motivo que pide receptor no se registra desde el
                            formulario: primero se identifica a quien se lo lleva.
                            El botón lo dice, en vez de quedar apagado sin
                            explicar qué falta. */}
                        {t?.pide_receptor && !enIdentidad ? (
                            <Button variant="primary" icon={ArrowRight}
                                disabled={!!faltaEnElFormulario}
                                onClick={() => { setError(null); setPaso('IDENTIDAD'); }}>
                                Continuar
                            </Button>
                        ) : (
                            <Button variant="primary" icon={HandCoins} loading={guardando}
                                disabled={!!falta} onClick={guardar}>
                                Registrar e imprimir
                            </Button>
                        )}
                    </div>
                </div>
            </LiquidModal.Footer>
        </LiquidModal>
    );
}
