/**
 * La pantalla del teléfono: tomar la foto y mandarla.
 *
 * ── Por qué no pide iniciar sesión ──────────────────────────────────────────
 *
 * Quien escanea el QR puede no tener el portal abierto en ese teléfono, y
 * pedirle usuario y contraseña con la cámara esperando mata justo la fluidez
 * que esto viene a dar. La llave es el código del QR: vive cinco minutos, sirve
 * una vez, y lo único que consigue quien lo robe es meter una imagen en un
 * formulario que una persona está mirando y todavía no guardó.
 *
 * ── Una pantalla, un botón ──────────────────────────────────────────────────
 *
 * Sin menú, sin barra lateral, sin nada que tocar por error. Quien llega acá
 * llegó a hacer una cosa. Y cada estado DICE lo que pasa: «comprobando»,
 * «tomá la foto», «mandando», «lista». Un botón que no acusa recibo en un
 * teléfono es indistinguible de uno roto.
 *
 * ── Un escaneo, VARIAS hojas ────────────────────────────────────────────────
 *
 * *«es incómodo ir subiendo foto por foto: un solo escáner de QR, y desde el
 * teléfono dar en agregar otra foto; al finalizar sube todas convertido en un
 * PDF»* (usuario, 2026-08-30). Un currículum con sus atestados son ocho hojas,
 * y con el flujo viejo eran ocho códigos QR, ocho escaneos y ocho esperas.
 *
 * Las hojas se juntan ACÁ y se mandan de una sola vez al final, así que el
 * secreto sigue siendo de un solo uso: no hubo que tocar ni el esquema ni el
 * circuito. Lo único que cambió es que ahora el archivo que sube puede ser un
 * PDF.
 *
 * Con UNA sola hoja se manda el JPEG, no un PDF de una página: envolverla le
 * quitaría la vista previa y el «Ajustar» del editor en la computadora sin
 * darle nada a cambio.
 */
import React, { Suspense, lazy, useState, useEffect, useRef } from 'react';
import { useParams } from 'react-router-dom';
import { Camera, CheckCircle2, AlertTriangle, ChevronDown, ChevronUp, Image as ImageIcon, Plus, QrCode, Send, X } from 'lucide-react';
import { capturaVigente, mandarFoto, mandarTexto } from '@nucleo/data/capturaDesdeElTelefono';
import { PROPS_CAMARA } from '@nucleo/utils/capturaDeFoto';
import Button from '../components/common/Button';

// Elegir una foto ya tomada. Sin `capture` y sin el comodín `image/*`: así la
// WebView de la app abre la galería y no la cámara (ver `capturaDeFoto.js`).
// Sin HEIC a propósito: al no aceptarlo, iOS convierte la foto a JPEG, que es
// lo que el editor sabe abrir.
const ACCEPT_GALERIA = 'image/jpeg,image/png,image/webp';
import Badge from '../components/common/Badge';
import { LoadingState } from '../components/common/StateViews';

import { mensajeAmigable } from '@nucleo/utils/errorMessages';
/* ── El teléfono también AJUSTA, no sólo dispara ────────────────────────────
 *
 * Hasta hoy esta pantalla mandaba la foto tal cual y todo el arreglo pasaba en
 * la computadora. Pero quien tiene el documento en la mano es quien está acá:
 * ve si salió torcida, si le faltó una esquina, si quedó oscura — y tenía que
 * mandarla mal igual y avisarle a otra persona. El usuario lo pidió así: «si el
 * editor es desde el teléfono también, no sólo tomarla si no ahí mismo
 * ajustarla».
 *
 * Es el MISMO editor de la computadora, no una versión chica: un segundo
 * recortador para el teléfono se desincroniza del primero, que es la lección de
 * las dos copias del carné. Va diferido porque quien vuelve a tomar la foto
 * porque salió movida no necesita bajarlo dos veces.
 */
const EditorDeDocumento = lazy(() => import('../components/common/EditorDeDocumento'));
// Sólo en modo `qr`: arrastra `@zxing` y prende la cámara en vivo.
const LectorDeCodigo = lazy(() => import('../components/common/LectorDeCodigo'));

export default function CapturaDeFotoView() {
    const { secreto } = useParams();
    const [estado, setEstado] = useState('comprobando');   // comprobando · listo · mandando · hecho · error
    const [motivo, setMotivo] = useState('');
    const [para, setPara] = useState('');
    const [vista, setVista] = useState(null);
    /* `qr` = la computadora no quiere una foto sino el TEXTO de un código (el
       carné digital de dependiente: se guarda su enlace). Ahí esta pantalla
       abre el lector en vivo y manda lo leído — una foto reducida de un QR
       casi nunca se deja leer del otro lado. */
    const [modo, setModo] = useState('foto');
    const [leyendo, setLeyendo] = useState(false);
    // ¿Hay cámara en vivo? Se pregunta una vez: no cambia mientras la página vive.
    const [enVivo] = useState(() => (typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia));
    const esAndroid = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent || '');
    /* `dui` = las DOS caras del DUI de una sola vez (pedido del usuario,
       2026-10-13: «que pregunte si es el frente o reverso, que se pueda subir
       de un solo ambos, y no 1 y 1»). Cada cara tiene su casilla con nombre,
       y se mandan unidas en una imagen: el lector del DUI lee un archivo con
       las dos caras igual que dos sueltos. */
    const [caras, setCaras] = useState({ frente: null, reverso: null });   // { file, vista }
    /* `dos_caras` es lo mismo para los demás documentos de dos caras (las
       licencias, los carnés de junta, ISSS, AFP — 2026-10-23). `documento` es
       el nombre que escribió la computadora: sin él, esta pantalla no sabría
       qué papel está pidiendo. */
    const [documento, setDocumento] = useState('');
    /* QUÉ pide la computadora y CUÁNTAS caben (2026-11-17). Antes todo era
       «un documento de varias hojas»: el retrato del empleado entraba al editor
       de papel, la foto de un producto se recortaba como una boleta y, donde
       sólo cabe una imagen, se podía juntar un PDF que del otro lado se
       rechazaba con el código ya gastado.
       · `clase` — `documento` abre el editor de papel; `retrato` y `libre`
         mandan la foto tal cual (la computadora tiene su propio editor).
       · `forma` — la forma del papel (`dui`, `boleta`, `receta`…): el
         recuadro nace con ella.
       · `varias` — si se pueden juntar hojas en un PDF. */
    const [clase, setClase] = useState('documento');
    const [forma, setForma] = useState(null);
    const [varias, setVarias] = useState(true);
    const esPapel = clase === 'documento';
    /* Sólo las formas que el editor conoce: una que no está en `DOCS` (p. ej.
       `comprobante`) le cae a `receta`, que es más angosta que una hoja. */
    const formaDelEditor = ['dui', 'boleta', 'receta'].includes(forma) ? forma : 'documento';
    const dosCaras = modo === 'dui' || modo === 'dos_caras';
    const [caraPorAjustar, setCaraPorAjustar] = useState(null);           // { cara, file }
    /* Las hojas ya confirmadas, en orden. Se juntan acá y se mandan de una sola
       vez: por eso el secreto sigue siendo de un uso. */
    const [hojas, setHojas] = useState([]);   // [{ file, vista }]
    // La foto recién tomada, esperando que la persona la ajuste o la mande.
    const [porAjustar, setPorAjustar] = useState(null);
    // Dónde está el papel dentro de esa foto, según la lectura.
    const [sugerido, setSugerido] = useState(null);
    const [buscando, setBuscando] = useState(false);
    // Para no escribir estado después de que la pantalla se fue.
    const vivoRef = useRef(true);
    useEffect(() => () => { vivoRef.current = false; }, []);

    useEffect(() => {
        let vivo = true;
        (async () => {
            const r = await capturaVigente(secreto);
            if (!vivo) return;
            if (!r?.ok) {
                setEstado('error');
                setMotivo('Este código ya se usó o venció. Pide uno nuevo en la computadora.');
                return;
            }
            setPara(r.para || '');
            // El lector NO se abre solo: en Android, pedir la cámara sin que la
            // persona haya tocado nada puede quedar bloqueado. Se abre al tocar.
            if (r.modo === 'qr' || r.modo === 'dui' || r.modo === 'dos_caras') setModo(r.modo);
            setDocumento(r.documento || '');
            setClase(r.clase || 'documento');
            setForma(r.forma || null);
            setVarias(r.varias !== false);
            setEstado('listo');
        })();
        return () => { vivo = false; };
    }, [secreto]);

    /** Junta lo que haya y lo manda: una hoja va como foto, varias como PDF. */
    const enviar = async () => {
        if (!hojas.length) return;
        // La vista previa se pinta ANTES de mandar: en una red lenta, esos
        // segundos sin nada en pantalla se leen como que no pasó nada.
        setVista(hojas[0].vista);
        setEstado('mandando');
        try {
            let archivo = hojas[0].file;
            if (hojas.length > 1) {
                /* Cada hoja se reduce ANTES de entrar al PDF, y no después:
                   un PDF ya armado no se puede achicar, y ocho fotos de cámara
                   sin reducir pasan de largo el tope de 6 MB de la subida. Es
                   el mismo reductor que usa la foto suelta —1600 px al 85%—,
                   así que las dos rutas producen la misma calidad. */
                const [{ hojasEnPdf }, { hojaReducida }] = await Promise.all([
                    import('@nucleo/utils/hojasEnPdf'),
                    import('@nucleo/data/capturaDesdeElTelefono'),
                ]);
                const chicas = [];
                for (const h of hojas) chicas.push(await hojaReducida(h.file));
                archivo = await hojasEnPdf(chicas, 'documento');
            }
            const r = await mandarFoto(secreto, archivo);
            if (r.ok) { setEstado('hecho'); return; }
            setEstado('error');
            setMotivo(r.motivo);
        } catch (e) {
            /* Armar el PDF puede fallar por memoria con muchas hojas grandes, y
               ahí lo que NO se puede hacer es quedarse en «mandando» para
               siempre: las hojas siguen en pantalla y se puede reintentar o
               quitar alguna. */
            setEstado('error');
            setMotivo(mensajeAmigable(e, 'No se pudieron unir las fotos. Quita alguna e intenta de nuevo.'));
        }
    };

    /** Sube o baja una hoja un lugar. El orden de la lista ES el del PDF. */
    const moverHoja = (i, paso) => setHojas(prev => {
        const j = i + paso;
        if (j < 0 || j >= prev.length) return prev;
        const copia = [...prev];
        [copia[i], copia[j]] = [copia[j], copia[i]];
        return copia;
    });

    const quitarHoja = (i) => setHojas(prev => {
        const fuera = prev[i];
        if (fuera?.vista) URL.revokeObjectURL(fuera.vista);
        return prev.filter((_, j) => j !== i);
    });

    /* No se manda sola: se abre el editor. Mandarla y ADEMÁS ofrecer ajustarla
     * sería mandar dos veces la misma foto, y quien la tomó torcida no quiere
     * que la torcida llegue igual. Si no hay nada que arreglar, el editor se
     * confirma con un toque. */
    /* ── Las esquinas se buscan también acá ────────────────────────────────
     *
     * Hasta el 2026-08-29 el editor del teléfono abría con su recuadro de
     * siempre —un margen del 8%— y había que marcar las cuatro esquinas a mano
     * SIEMPRE. No es que la detección fallara: no se le preguntaba a nadie. La
     * ayuda vivía en `FileField`, o sea en la computadora, que es justo donde
     * las fotos vienen mejor encuadradas.
     *
     * La pregunta va con el secreto del QR, porque esta página no tiene sesión.
     * Y si no contesta —sin red, secreto vencido, una foto sin ningún papel— el
     * editor abre igual: una ayuda que se cae no puede impedir mandar la foto.
     */
    /** Suma la hoja, o la REEMPLAZA si aquí cabe una sola. */
    const sumarHoja = (file) => setHojas(prev => {
        const nueva = { file, vista: URL.createObjectURL(file) };
        if (varias) return [...prev, nueva];
        prev.forEach(h => h.vista && URL.revokeObjectURL(h.vista));
        return [nueva];
    });

    const tomar = (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        /* Un retrato o una foto libre NO es un papel: sin editor de esquinas.
           Va a la lista tal cual y se manda desde ahí. */
        if (!esPapel) { e.target.value = ''; sumarHoja(file); return; }
        setPorAjustar(file);
        setSugerido(null);
        setBuscando(true);
        import('@nucleo/data/recorteSugerido')
            .then(m => m.buscarEsquinas(file, { secretoDeCaptura: secreto, tipo: forma || undefined }))
            .then(r => { if (vivoRef.current) setSugerido(r); })
            .catch(() => {})
            .finally(() => { if (vivoRef.current) setBuscando(false); });
        // El `input` se limpia para que volver a elegir el MISMO archivo
        // dispare el evento otra vez: sin esto, cancelar el editor y reintentar
        // con la misma foto no hace nada.
        e.target.value = '';
    };

    return (
        <div className="min-h-[100dvh] flex flex-col items-center justify-center gap-6 px-6 py-10
                        pt-[max(2.5rem,var(--sa-top))] pb-[max(2.5rem,var(--sa-bottom))]">
            <div className="text-center">
                {/* «Foto para el expediente» era de cuando esta pantalla servía
                    a un solo módulo. Hoy también manda la boleta de un movimiento
                    de caja, y ahí el rótulo decía algo falso — quien lo lee
                    encima de una boleta de CAESS piensa que se equivocó de
                    código. El rótulo describe lo que la pantalla HACE, que es lo
                    único cierto en todos los casos. */}
                <p className="text-caption font-black uppercase tracking-widest text-content-3">
                    {modo === 'qr' ? 'Código QR desde el teléfono' : modo === 'dui' ? 'DUI desde el teléfono'
                        : modo === 'dos_caras' ? 'Dos caras desde el teléfono' : 'Foto desde el teléfono'}
                </p>
                {para && <p className="text-display-sm font-black text-content mt-1">{para}</p>}
                {modo === 'dos_caras' && documento && (
                    <p className="text-body-sm font-bold text-content-2 mt-1 first-letter:uppercase">{documento}</p>
                )}
            </div>

            {vista && (
                <img src={vista} alt="" className="w-40 h-40 rounded-3xl object-cover shadow-[var(--shadow-glass-3)]" />
            )}

            {estado === 'comprobando' && (
                <LoadingState variant="inline" label="Comprobando el código…" />
            )}

            {estado === 'listo' && modo === 'qr' && (
                <div className="flex flex-col items-center gap-3 text-center max-w-xs">
                    {/* ── Sin cámara en vivo, el camino es la FOTO ─────────────
                        En Android el enlace del QR suele abrirse dentro del
                        navegador de la app de cámara o de Google Lens, y ese
                        navegador no da cámara en vivo: el botón «Escanear» sólo
                        llevaba a un error (reportado dos veces, 2026-10-13/14).
                        Ahí ni se ofrece: la foto con la cámara del sistema
                        funciona en todos lados, se lee AQUÍ y viaja el enlace. */}
                    {enVivo ? (
                        <>
                            <p className="text-caption text-content-3 font-medium leading-snug">
                                Apunta la cámara al código QR. Lo que lea aparece solo en la computadora.
                            </p>
                            <Button icon={QrCode} onClick={() => setLeyendo(true)}>
                                Escanear el código
                            </Button>
                        </>
                    ) : (
                        <p className="text-caption text-content-3 font-medium leading-snug">
                            Toma una foto del código QR, de cerca y nítida. El enlace aparece en la computadora.
                        </p>
                    )}
                    <label className={enVivo
                        ? `inline-flex items-center gap-2 min-h-[var(--tap-min)] px-4 rounded-btn
                           text-body-sm font-bold text-content-2 cursor-pointer active:scale-[0.97]`
                        : `inline-flex items-center justify-center gap-2 min-h-[var(--tap-min)] px-5 rounded-btn
                           bg-brand text-white text-body-sm font-black cursor-pointer active:scale-[0.97]`}>
                        <Camera size={16} strokeWidth={2.5} />
                        {enVivo ? 'Si no abre: tomar una foto del código' : 'Tomar foto del código'}
                        <input type="file" {...PROPS_CAMARA} className="sr-only" onChange={async (e) => {
                            const file = e.target.files?.[0];
                            e.target.value = '';
                            if (!file) return;
                            setEstado('mandando');
                            try {
                                const { leerQrDeFoto } = await import('@plataforma/leerQrDeFoto');
                                const texto = await leerQrDeFoto(file);
                                if (!texto) {
                                    setEstado('error');
                                    setMotivo('No se leyó ningún código en la foto. Acércate al QR, que salga nítido y sin reflejo, y vuelve a intentar.');
                                    return;
                                }
                                const r = await mandarTexto(secreto, texto);
                                if (r.ok) { setEstado('hecho'); return; }
                                setEstado('error');
                                setMotivo(r.motivo);
                            } catch (err) {
                                // Sin esto, una foto que no abre deja la pantalla
                                // en «Mandando…» para siempre.
                                setEstado('error');
                                setMotivo(mensajeAmigable(err, 'No se pudo leer la foto. Intenta de nuevo.'));
                            }
                        }} />
                    </label>
                    {/* En Android, la otra salida: abrir esta misma página en
                        Chrome, que sí da cámara en vivo. `intent://` es la forma
                        de pedírselo al sistema desde otro navegador. */}
                    {!enVivo && esAndroid && (
                        <a href={`intent://${window.location.host}${window.location.pathname}#Intent;scheme=https;package=com.android.chrome;end`}
                            className="text-micro font-black text-brand-text underline min-h-[var(--tap-min)] inline-flex items-center">
                            O abrir esta página en Chrome
                        </a>
                    )}
                </div>
            )}

            {leyendo && (
                <Suspense fallback={null}>
                    <LectorDeCodigo
                        abierto
                        formatos="qr"
                        titulo="Escanear el código QR"
                        onCerrar={() => setLeyendo(false)}
                        onLeer={async (texto) => {
                            setLeyendo(false);
                            setEstado('mandando');
                            const r = await mandarTexto(secreto, texto);
                            if (r.ok) { setEstado('hecho'); return; }
                            setEstado('error');
                            setMotivo(r.motivo);
                        }}
                    />
                </Suspense>
            )}

            {estado === 'listo' && dosCaras && (
                <div className="w-full max-w-xs flex flex-col gap-3">
                    {[{ cara: 'frente', rotulo: 'Frente', ayuda: modo === 'dui' ? 'El lado de la foto y el número' : 'El lado principal' },
                      { cara: 'reverso', rotulo: 'Reverso', ayuda: modo === 'dui' ? 'El lado de la dirección' : 'El otro lado' }].map(({ cara, rotulo, ayuda }) => (
                        <label key={cara} data-surface="card"
                            className="p-3 flex items-center gap-3 cursor-pointer active:scale-[0.98] min-h-[var(--tap-min)]">
                            {caras[cara]?.vista ? (
                                <img src={caras[cara].vista} alt="" className="w-20 h-12 rounded-lg object-cover shrink-0" />
                            ) : (
                                <div className="w-20 h-12 rounded-lg bg-surface-card-hover flex items-center justify-center shrink-0">
                                    <Camera size={18} className="text-content-3" />
                                </div>
                            )}
                            <div className="flex-1 min-w-0">
                                <p className="text-body-sm font-black text-content">{rotulo}</p>
                                <p className="text-micro text-content-3 font-medium">
                                    {caras[cara] ? 'Toca para tomarla de nuevo' : ayuda}
                                </p>
                            </div>
                            {caras[cara] && <CheckCircle2 size={18} className="text-success shrink-0" strokeWidth={2.5} />}
                            <input type="file" {...PROPS_CAMARA} className="sr-only" onChange={(e) => {
                                const file = e.target.files?.[0];
                                e.target.value = '';
                                if (file) setCaraPorAjustar({ cara, file });
                            }} />
                        </label>
                    ))}
                    {/* Las dos caras también desde la galería: va fuera de las
                        tarjetas porque un `label` no puede llevar otro adentro. */}
                    <div className="flex gap-2">
                        {['frente', 'reverso'].map((cara) => (
                            <label key={cara}
                                className="flex-1 flex items-center justify-center gap-1.5 min-h-[var(--tap-min)] rounded-2xl cursor-pointer
                                           border border-border-card bg-surface-card-hover text-content text-caption font-bold
                                           active:scale-[0.97] transition-transform">
                                <ImageIcon size={14} strokeWidth={2.5} />
                                {cara === 'frente' ? 'Frente' : 'Reverso'} de la galería
                                <input type="file" accept={ACCEPT_GALERIA} className="sr-only" onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    e.target.value = '';
                                    if (file) setCaraPorAjustar({ cara, file });
                                }} />
                            </label>
                        ))}
                    </div>
                    <Button icon={Send} disabled={!caras.frente || !caras.reverso} onClick={async () => {
                        setEstado('mandando');
                        try {
                            const unidas = await unirCaras(caras.frente.file, caras.reverso.file,
                                modo === 'dui' ? 'dui.jpg' : 'documento.jpg');
                            const r = await mandarFoto(secreto, unidas);
                            if (r.ok) { setEstado('hecho'); return; }
                            setEstado('error');
                            setMotivo(r.motivo);
                        } catch (e) {
                            setEstado('error');
                            setMotivo(mensajeAmigable(e, 'No se pudieron unir las dos caras. Intenta de nuevo.'));
                        }
                    }}>
                        {caras.frente && caras.reverso ? 'Mandar las dos caras' : 'Toma las dos caras'}
                    </Button>
                </div>
            )}

            {caraPorAjustar && (
                <Suspense fallback={<LoadingState variant="inline" label="Abriendo el editor…" />}>
                    <EditorDeDocumento
                        tipo={modo === 'dui' ? 'dui' : 'documento'}
                        file={caraPorAjustar.file}
                        onCancel={() => setCaraPorAjustar(null)}
                        onConfirm={(listo) => {
                            const { cara } = caraPorAjustar;
                            setCaraPorAjustar(null);
                            setCaras(prev => {
                                if (prev[cara]?.vista) URL.revokeObjectURL(prev[cara].vista);
                                return { ...prev, [cara]: { file: listo, vista: URL.createObjectURL(listo) } };
                            });
                        }}
                    />
                </Suspense>
            )}

            {estado === 'listo' && modo === 'foto' && (
                <>
                    {/* ── Las hojas confirmadas, en una LISTA vertical ────────
                        Y vertical a propósito, no la tira horizontal que había:
                        el usuario pidió poder moverlas y ordenarlas antes de
                        mandar, y ordenar es lo que decide el orden del PDF.

                        Tres motivos para el cambio de forma:

                        · De arriba abajo se lee como se lee el PDF. En una tira
                          horizontal «subir» y «bajar» no significan nada, y
                          «izquierda/derecha» se confunde con el desplazamiento
                          de la propia tira.
                        · Los controles entran a 44 pt de verdad. En una
                          miniatura de 80 px había que apilar quitar, subir y
                          bajar sobre la imagen, y ahí ninguno es un blanco de
                          dedo honesto.
                        · Con la tira había que DESPLAZARLA para ver la hoja 6 —
                          y desplazar con el mismo dedo con el que se arrastra es
                          justo el gesto que se pelea consigo mismo.

                        Se movió con botones y no arrastrando: arrastrar dentro
                        de una lista que además se desplaza necesita distinguir
                        «muevo la hoja» de «muevo la lista» por la dirección o
                        por un mantener-presionado, y eso falla en la mano de
                        alguien apurado. Dos flechas no fallan, y el caso real es
                        corregir un par que quedó al revés, no reordenar ocho. */}
                    {hojas.length > 0 && (
                        <div className="w-full max-w-xs">
                            <p className="text-caption font-black uppercase tracking-widest text-content-3 mb-2">
                                {hojas.length === 1 ? '1 foto lista' : `${hojas.length} fotos · en este orden`}
                            </p>
                            <div className="flex flex-col gap-2 max-h-[38dvh] overflow-y-auto pr-0.5">
                                {hojas.map((h, i) => (
                                    <div key={h.vista} data-surface="card"
                                        className="flex items-center gap-2 p-2 rounded-2xl">
                                        <Badge variant="neutral" size="sm" className="shrink-0">{i + 1}</Badge>
                                        <img src={h.vista} alt=""
                                            className="w-11 h-14 shrink-0 object-cover rounded-lg
                                                       shadow-[var(--shadow-glass-2)]" />
                                        <span className="flex-1 min-w-0" />
                                        {/* Las flechas de los extremos se
                                            DESHABILITAN en vez de esconderse: si
                                            aparecieran y desaparecieran, los
                                            botones de las otras filas se
                                            correrían de lugar entre toque y
                                            toque. */}
                                        <Button variant="ghost" size="sm" icon={ChevronUp} iconOnly
                                            title={`Subir la hoja ${i + 1}`}
                                            disabled={i === 0} onClick={() => moverHoja(i, -1)} />
                                        <Button variant="ghost" size="sm" icon={ChevronDown} iconOnly
                                            title={`Bajar la hoja ${i + 1}`}
                                            disabled={i === hojas.length - 1} onClick={() => moverHoja(i, 1)} />
                                        <Button variant="ghost" size="sm" icon={X} iconOnly tone="danger"
                                            title={`Quitar la hoja ${i + 1}`}
                                            onClick={() => quitarHoja(i)} />
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Sin fotos el botón es la pantalla; con fotos se hace
                        secundario y la acción principal pasa a ser mandar.

                        Dice «foto» y no «hoja»: una hoja es de un documento de
                        varias páginas, y esto también manda la boleta de un
                        movimiento de caja, que es una sola. El rótulo tiene que
                        valer para las dos cosas. */}
                    <label htmlFor="captura-foto"
                        className={hojas.length === 0
                            ? `flex flex-col items-center justify-center gap-3 w-full max-w-xs
                               min-h-[var(--tap-min)] py-8 rounded-3xl cursor-pointer
                               bg-brand text-white font-black text-body-lg
                               active:scale-[0.97] transition-transform`
                            : `flex items-center justify-center gap-2 w-full max-w-xs
                               min-h-[var(--tap-min)] py-3 rounded-2xl cursor-pointer
                               border border-border-card bg-surface-card-hover
                               text-content font-black text-body
                               active:scale-[0.97] transition-transform`}>
                        {hojas.length === 0
                            ? <><Camera size={32} strokeWidth={2.5} />Tomar la foto</>
                            : varias
                                ? <><Plus size={18} strokeWidth={3} />Agregar otra foto</>
                                : <><Camera size={18} strokeWidth={2.5} />Tomar otra</>}
                    </label>
                    <input id="captura-foto" type="file" {...PROPS_CAMARA} className="hidden" onChange={tomar} />
                    {/* La galería, al lado de la cámara (2026-10-31): la foto
                        puede estar ya tomada. Este input va SIN `capture` y con
                        la lista fina a propósito — con `capture` + `image/*` la
                        WebView abre directo la cámara (ver `capturaDeFoto.js`),
                        y la lista fina además hace que iOS convierta el HEIC. */}
                    <label htmlFor="captura-galeria"
                        className="flex items-center justify-center gap-2 w-full max-w-xs
                                   min-h-[var(--tap-min)] py-3 rounded-2xl cursor-pointer
                                   border border-border-card bg-surface-card-hover
                                   text-content font-black text-body
                                   active:scale-[0.97] transition-transform">
                        <ImageIcon size={18} strokeWidth={2.5} />Elegir de la galería
                    </label>
                    <input id="captura-galeria" type="file" accept={ACCEPT_GALERIA} className="hidden" onChange={tomar} />

                    {hojas.length > 0 && (
                        <button type="button" onClick={enviar}
                            className="flex items-center justify-center gap-2 w-full max-w-xs
                                       min-h-[var(--tap-min)] py-4 rounded-3xl
                                       bg-brand text-white font-black text-body-lg
                                       active:scale-[0.97] transition-transform">
                            <Send size={20} strokeWidth={2.5} />
                            {hojas.length === 1 ? 'Mandar la foto' : `Mandar las ${hojas.length} fotos`}
                        </button>
                    )}

                    {/* El pie decía «Agrega las hojas que falten, o mándala
                        así. Se va a ver sola en la computadora.» y el usuario lo
                        marcó: no se entendía. Metía tres ideas en dos frases
                        —que se pueden sumar más, que se puede mandar ya, y que
                        del otro lado no hay que hacer nada— y la última quedaba
                        como un «se va a ver sola» sin sujeto claro.

                        Ahora es una idea por frase, y la de la computadora se
                        dice entera: aparece SOLA, o sea que no hay que volver a
                        la computadora a buscarla. Eso es lo que a alguien con el
                        teléfono en la mano le hace falta saber. */}
                    <p className="text-caption text-content-3 font-medium text-center max-w-xs leading-snug">
                        {hojas.length === 0
                            ? (esPapel
                                ? (varias
                                    ? 'Puedes recortarla y enderezarla aquí mismo. Si son varias, las vas agregando y se mandan todas juntas.'
                                    : 'Puedes recortarla y enderezarla aquí mismo.')
                                : 'Aparece sola en la computadora.')
                            : (hojas.length === 1
                                ? (varias
                                    ? 'Puedes agregar más fotos o mandar esta ya. Aparece sola en la computadora.'
                                    : 'Mándala o toma otra. Aparece sola en la computadora.')
                                : 'Se mandan juntas. Acomódalas con las flechas antes de mandar.')}
                    </p>
                </>
            )}

            {estado === 'mandando' && (
                <LoadingState variant="inline" label={modo === 'qr' ? 'Mandando el código…' : dosCaras ? 'Mandando las dos caras…'
                    : hojas.length > 1 ? `Mandando las ${hojas.length} fotos…` : 'Mandando la foto…'} />
            )}

            {estado === 'hecho' && (
                <div className="flex flex-col items-center gap-2 text-center">
                    <CheckCircle2 size={40} className="text-success" strokeWidth={2.5} />
                    <p className="text-body-lg font-black text-content">Lista</p>
                    <p className="text-caption text-content-3 font-medium max-w-xs leading-snug">
                        Ya está en la computadora. Puedes cerrar esta pantalla.
                    </p>
                </div>
            )}

            {porAjustar && (
                <Suspense fallback={<LoadingState variant="inline" label="Abriendo el editor…" />}>
                    <EditorDeDocumento
                        tipo={formaDelEditor}
                        file={porAjustar}
                        analizando={buscando && !sugerido}
                        recuadro={sugerido?.recuadro || null}
                        giroSugerido={sugerido?.giro || 0}
                        esquinas={sugerido?.esquinas || null}
                        onCancel={() => { setPorAjustar(null); setSugerido(null); }}
                        /* Confirmar NO manda: suma la hoja y devuelve a la
                           pantalla, que es lo que permite seguir agregando. */
                        onConfirm={(listo) => {
                            setPorAjustar(null); setSugerido(null);
                            sumarHoja(listo);
                        }}
                    />
                </Suspense>
            )}

            {estado === 'error' && (
                <div className="flex flex-col items-center gap-3 text-center">
                    <AlertTriangle size={36} className="text-danger" strokeWidth={2.5} />
                    <p className="text-body font-bold text-danger-text max-w-xs leading-snug">{motivo}</p>
                    {/* Reintentar sólo tiene sentido si el código sigue vivo. Si
                        venció, el botón prometería algo que no puede cumplir.

                        Y las hojas NO se borran al fallar: reintentar tiene que
                        ser volver a mandar lo que ya se armó, no volver a
                        fotografiar ocho papeles. */}
                    {!/venció|usó/.test(motivo) && (
                        <Button variant="secondary" onClick={() => { setEstado('listo'); setVista(null); }}>
                            Intentar de nuevo
                        </Button>
                    )}
                </div>
            )}
        </div>
    );
}

/**
 * Las dos caras en UNA imagen: frente arriba, reverso abajo, sobre blanco.
 *
 * Así viajan por el mismo canal de una foto —un archivo, un secreto— y del otro
 * lado entran como «DUI en un solo archivo», que `leer-dui` ya lee. Mandarlas
 * como dos archivos habría pedido un segundo buzón por captura.
 */
async function unirCaras(frente, reverso, nombre = 'dui.jpg') {
    const abrir = (file) => new Promise((ok, mal) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); ok(img); };
        img.onerror = () => { URL.revokeObjectURL(url); mal(new Error('No se pudo abrir una de las fotos.')); };
        img.src = url;
    });
    const [a, b] = await Promise.all([abrir(frente), abrir(reverso)]);
    const ancho = Math.max(a.naturalWidth, b.naturalWidth);
    const hueco = Math.round(ancho * 0.04);
    const lienzo = document.createElement('canvas');
    lienzo.width = ancho;
    lienzo.height = a.naturalHeight + hueco + b.naturalHeight;
    const ctx = lienzo.getContext('2d');
    // El papel no tiene tema: el fondo de la imagen es blanco siempre.
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, lienzo.width, lienzo.height);
    ctx.drawImage(a, Math.round((ancho - a.naturalWidth) / 2), 0);
    ctx.drawImage(b, Math.round((ancho - b.naturalWidth) / 2), a.naturalHeight + hueco);
    const blob = await new Promise(ok => lienzo.toBlob(ok, 'image/jpeg', 0.9));
    if (!blob) throw new Error('No se pudieron unir las dos caras.');
    return new File([blob], nombre, { type: 'image/jpeg' });
}
