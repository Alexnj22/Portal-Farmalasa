import React, { forwardRef, useRef } from 'react';
import { ArrowLeft, X } from 'lucide-react';
import Button from './Button';
import AsaHoja from './AsaHoja';
import ModalShell from './ModalShell';
import { useArrastreHoja } from './arrastreHoja';
import { usePanelLateral } from '@nucleo/hooks/useLayoutCompacto';
import useMediaQuery from '../../plataforma/useMediaQuery';

/**
 * Standard glass modal shell for the portal.
 *
 * Usage:
 *   <LiquidModal open={isOpen} onClose={onClose} maxWidth="max-w-md">
 *     <LiquidModal.Header titulo="…" subtitulo="…" icono={Icono} onClose={onClose} />
 *     <LiquidModal.Body>…content…</LiquidModal.Body>
 *     <LiquidModal.Footer>…action buttons…</LiquidModal.Footer>
 *   </LiquidModal>
 *
 * Props (root):
 *   open      – controlled visibility (default true for inline-rendered modals)
 *   onClose   – called on Escape or backdrop click
 *   maxWidth  – Tailwind max-w-* class (default: max-w-sm)
 *   zClass    – z-index override (default: ModalShell default z-modal)
 *   className – extra classes on the card. **Ya NO hace falta pasarle un
 *               `max-h-*`**: el tope lo pone este canónico (ver abajo). Si se
 *               pasa uno igual, gana el del llamador.
 *   ariaLabel – accessible name announced by screen readers (pass the
 *               modal's actual title — without it every LiquidModal in the
 *               app announces as the generic ModalShell default)
 *   soloConBoton – default false. En true sólo cierran los botones del modal:
 *               ni el clic afuera, ni Escape, ni arrastrar el asa. Es para
 *               formularios largos (la ficha de empleado) donde un clic de
 *               más tira todo lo escrito.
 *
 * ── En táctil es una HOJA (2026-07-30) ────────────────────────────────────
 * `ModalShell` ya la hace entrar desde abajo. Acá se le da la anatomía que le
 * corresponde: asa, esquinas rectas contra el filo, alto tope de 88dvh y el pie
 * con los botones APILADOS a ancho completo y su área segura.
 *
 * No se reescribe sobre `HojaMovil` porque este canónico es de composición
 * —`Header`/`Body`/`Footer` con JSX arbitrario de cada consumidor— y `HojaMovil`
 * es de props. Convertirlo obligaría a reescribir los 6 llamadores; darle la
 * anatomía por dentro los cubre a todos sin tocar ninguno. Las dos formas
 * producen la misma hoja.
 *
 * ── El TOPE DE ALTO lo pone el canónico (2026-08-15) ──────────────────────
 * Reportado así: *«los modales no se ven bien en todos los monitores, se salen
 * verticalmente por lo que no se puede confirmar»*, sobre Rutas.
 *
 * En táctil el tope existía desde siempre (`max-h-[88dvh]`). En ESCRITORIO no
 * había ninguno: la tarjeta crecía con su contenido, `ModalShell` la centra en
 * un `fixed inset-0` **sin scroll propio**, y lo que sobraba del viewport se
 * salía por arriba y por abajo. El pie —donde vive «Confirmar»— era lo primero
 * en irse, así que el modal quedaba imposible de completar. En un monitor alto
 * no se nota; en un portátil de 768px, sí. Por eso «no en todos los monitores».
 *
 * La anatomía para scrollear YA estaba bien —`Header` es `flex-none`, `Body` es
 * `flex-1 overflow-y-auto`, `Footer` es `flex-none shrink-0`—, pero un `flex-1`
 * dentro de un contenedor sin alto máximo no tiene contra qué encogerse: nunca
 * desborda, así que nunca scrollea. Faltaba el techo, nada más.
 *
 * **Y era una prop opt-in**, que es una prop olvidada: el JSDoc lo sugería
 * («e.g. max-h-[90vh] h-fit») y lo pasaban 11 de 20 usos, con CINCO valores
 * distintos (85vh · 85dvh · 88vh · 88dvh · 90vh). Los 9 que no lo pasaban
 * incluían `UnifiedModal`, o sea casi todos los formularios del portal. Una
 * decisión que se toma llamador por llamador se toma distinto en cada llamador.
 */

// El tope de escritorio. `dvh` y no `vh` por lo mismo que en táctil: es la
// unidad que descuenta el cromo del navegador, y en escritorio vale igual.
const TOPE_ALTO = 'max-h-[88dvh]';
export default function LiquidModal({
    open = true,
    onClose,
    maxWidth  = 'max-w-sm',
    zClass,
    className = '',
    ariaLabel,
    soloConBoton = false,
    // `deCostado` (2026-12-07): en escritorio el panel entra por la DERECHA, a
    // alto completo y con el ancho de `maxWidth`, y la lista queda a la vista.
    // Para un expediente que se recorre (el producto del catálogo), no para un
    // formulario. En táctil no cambia nada: sigue siendo hoja.
    deCostado = false,
    children,
}) {
    const enTactil = useMediaQuery('(hover: none)');
    // Acostado, `ModalShell` ancla el panel al costado. El cuerpo tiene que
    // enterarse o sigue calculando su alto contra `88dvh` dentro de un panel que
    // ya mide 100%, y pone el radio en un borde que no está a la vista.
    const ladoPedido = deCostado && !enTactil;
    const lateral = usePanelLateral() || ladoPedido;
    // ── El asa ARRASTRA, también acá ──────────────────────────────────────
    // Era decorativa: `AsaHoja` se rendeaba sin las props del gesto, así que
    // TODOS los modales de este canónico —y por él pasa `UnifiedModal`, o sea
    // casi todos los formularios— dibujaban un asa que prometía "esto se cierra
    // arrastrando" y después no cumplía. Reportado.
    //
    // `alCerrar` sale de la prop y no de `EstadoDialogoCtx`: el proveedor vive
    // DENTRO de `ModalShell`, así que un `useContext` acá arriba leería el valor
    // por defecto. `onClose` ya es exactamente lo mismo y está a mano.
    const hojaRef = useRef(null);
    const sinMovimiento = useMediaQuery('(prefers-reduced-motion: reduce)');
    const gesto = useArrastreHoja({
        refPanel: hojaRef,
        alCerrar: onClose,
        activo: enTactil && !sinMovimiento && !!onClose && !soloConBoton,
    });
    // El tope es UNO y lo pone el canónico — no se compone con el del llamador.
    // Se intentó respetar el que pasara cada uno y no se puede: dos `max-h-*`
    // sobre el mismo elemento tienen la misma especificidad, así que quién manda
    // lo decide el orden en que Tailwind los emitió en la hoja, que no es algo
    // que se pueda leer desde acá. Los 11 valores escritos a mano se retiraron
    // en el mismo commit (eran cinco números distintos para una sola idea).
    const topeCanonico = TOPE_ALTO;
    return (
        <ModalShell
            open={open}
            onClose={onClose}
            maxWidthClass={maxWidth}
            align={ladoPedido ? 'side' : undefined}
            zClass={zClass}
            ariaLabel={ariaLabel}
            closeOnBackdrop={!soloConBoton}
            closeOnEsc={!soloConBoton}
            // ── `surface={null}`: DOS vidrios apilados (2026-08-07) ───────────
            // `ModalShell` declara `data-surface="modal"` por defecto y la hoja
            // de acá abajo lo declara otra vez. Dos capas del mismo material no
            // suman: MULTIPLICAN lo que dejan pasar. Con el token en 0.51, dos
            // apiladas dan 1 − 0.49² ≈ 0.76, así que el modal se veía casi
            // opaco y el desenfoque del fondo apenas se leía — reportado como
            // «les falta el elemento glass».
            //
            // Es exactamente para lo que existe la prop, y `DataTable`,
            // `PromptModal`, `CuerpoDialogo` y `BarraFlotante` ya la pasaban:
            // el único que se lo había olvidado era este canónico, o sea el que
            // usan casi todos los formularios del portal. En los dos temas
            // Solid no se notaba (ahí `--surface-modal` es opaco por diseño),
            // que es por qué sobrevivió tanto.
            surface={null}
        >
            <div
                ref={hojaRef}
                // `data-hoja` le dice a `ModalShell` que no la parchee: el parche
                // es para los cuerpos heredados, y acá la anatomía ya es de hoja.
                data-hoja={enTactil ? 'true' : undefined}
                data-surface="modal"
                className={`w-full flex flex-col overflow-hidden relative
                    ${lateral
                        // Acostado la hoja entra de COSTADO: alto completo y el
                        // radio en el borde izquierdo, que es el único a la
                        // vista. Sin esto el cuerpo seguía calculando su alto
                        // contra `88dvh` dentro de un panel que ya mide 100%, y
                        // el radio quedaba arriba en un panel sin borde arriba.
                        ? 'h-full rounded-l-modal rounded-r-none!'
                        : enTactil
                            // Sin `zoom-in`: una hoja sube, no aparece creciendo. Y
                            // `rounded-b-none!` con importancia porque el radio lo fija
                            // `[data-surface="modal"]`, selector de atributo que le gana
                            // por orden de hoja.
                            ? `${topeCanonico} rounded-t-modal rounded-b-none!`
                            : `${topeCanonico} animate-in fade-in zoom-in-[0.98] slide-in-from-bottom-2 duration-[var(--dur-slow)] ease-[var(--ease-spring)]`}
                    ${lateral
                        // `pl-5` reserva el carril del asa. Sin él, el contenido
                        // se dibuja ENCIMA —los dos llevan `z-base` y gana el que
                        // va después en el DOM—, así que el dedo tocaba el
                        // formulario en vez del asa y el arrastre no arrancaba
                        // nunca. Medido: el `pointerdown` aterrizaba en el cuerpo.
                        // Y `pr` para el área segura, que acostado se come ~59px.
                        ? (ladoPedido ? className : 'pl-6 pr-[var(--sa-right)]')
                        : className}`}
            >
                {enTactil && !soloConBoton && (
                    // El asa acompaña al borde por el que entró: acostada se para
                    // y se corre a la izquierda, igual que en `HojaMovil`.
                    <AsaHoja vertical={lateral} {...gesto}
                        className={lateral
                            ? 'absolute left-0 top-1/2 -translate-y-1/2 z-base'
                            : 'mt-3 -mb-1 relative z-base'} />
                )}
                {/* §21 · La capa extra de escarcha se RETIRÓ (2026-08-06). El
                    contenedor ya es `data-surface="modal"`, así que esta capa pintaba
                    `rgba(255,255,255,0.5)` y un segundo `backdrop-filter` ENCIMA del
                    material del tema: el panel nunca llegaba a la opacidad que dice
                    su token. Al cablear §5 y bajar `--surface-modal` a 0.51 el
                    número quedó inerte —el modal seguía viéndose cerca de 0.76— y
                    eso no coincidía con el mockup sobre el que se confirmó.
                    Es el mismo caso que las tarjetas del tablero: vidrio a mano que
                    precede a la superficie canónica y que nadie retiró al llegar
                    ésta. Su propio comentario ya contaba que en oscuro ese blanco
                    al 50% lavaba la tarjeta a lavanda. */}
                {/* ── Acostado, el pie se DESPLAZA con el cuerpo (2026-10-26) ──
                    Con el teléfono acostado el panel mide lo que mide la pantalla
                    (390px en un iPhone 13, 342 de viewport en WebKit), y cabecera
                    + pie fijos se llevaban casi todo: en «Agregar meta» quedaban
                    102px de formulario —30% del alto— y en diálogos de tres
                    acciones ~40px. Compactar el pie no alcanza cuando la cabecera
                    es propia del llamador (la mayoría no usa `Header`).

                    Así que acostado TODO el contenido scrollea como una página:
                    este envoltorio es el que desplaza, cada hijo toma su alto de
                    contenido (`shrink-0`) y deja de scrollear por su cuenta
                    (`overflow-visible!`, que hace falta porque un `flex-1
                    overflow-y-auto` con `shrink-0` tiene `min-height: 0` y
                    colapsaría a cero). El pie queda al final del recorrido, que
                    es donde se llega después de llenar el formulario.

                    De pie y en escritorio es `display: contents`: no genera caja,
                    los hijos siguen siendo ítems flex de la hoja y nada cambia.
                    Es el MISMO elemento en las dos formas a propósito: si se
                    envolviera sólo acostado, girar el teléfono cambiaría la forma
                    del árbol y React remontaría el formulario con lo escrito.
                    El asa queda AFUERA, así que no se va con el scroll. */}
                <div data-parte="desplazable"
                    className={lateral
                        ? 'flex-1 min-h-0 overflow-y-auto overscroll-contain flex flex-col [&>*]:shrink-0 [&>*]:overflow-visible!'
                        : 'contents'}>
                    {children}
                </div>
            </div>
        </ModalShell>
    );
}

// El color del ícono del encabezado, de la paleta cerrada (§6.0).
const TONO_DEL_ICONO = {
    brand: 'text-brand-text',
    success: 'text-success-text',
    warning: 'text-warning-text',
    danger: 'text-danger-text',
    neutral: 'text-content-3',
};

/**
 * Header section — bg-transparent so the glass blur shows through.
 *
 * ── La ANATOMÍA del encabezado es del canónico (2026-10-29) ──────────────
 * Hasta acá esto era una ranura vacía: cada uno de los 105 consumidores
 * escribía a mano su ícono, su título, su subtítulo y su ✕, y salían cinco
 * tamaños de título y cuatro de ícono. Pedido del usuario: «nada debe estar a
 * mano, todo debe ser canónico». Con `titulo`, el encabezado se dibuja solo:
 *
 *   <LiquidModal.Header icono={Clock} tono="brand" titulo="Horarios"
 *       subtitulo="Sucursal: La Popular" onClose={cerrar} />
 *
 *   icono      componente de lucide; va en su baldosa
 *   avatar     un nodo que ocupa el lugar del ícono (la cara de una persona)
 *   tono       brand · success · warning · danger · neutral
 *   compacto   en el teléfono guarda la baldosa y trunca (fichas largas)
 *   acciones   botones a la derecha del título, antes de la ✕
 *   onVolver   flecha a la izquierda (un paso atrás dentro del modal)
 *   enfocarCierre  el foco inicial va a la ✕ (en el teléfono evita que la
 *              hoja abra scrolleada hasta el primer campo)
 *   children   lo que va DEBAJO del título (pasos, pestañas)
 *
 * Sin ninguna de esas props se comporta como antes —ranura libre—, así los consumidores
 * que todavía la usan así no cambian hasta que se migren.
 */
LiquidModal.Header = function LiquidModalHeader({
    children, className = '',
    titulo, subtitulo, icono: Icono, avatar, tono = 'neutral', onClose, compacto = false, acciones, enfocarCierre = false, onVolver,
}) {
    // Acostado el alto es lo escaso (ver el pie): la cabecera pierde relleno
    // vertical, no contenido. 20px → 12px arriba y abajo.
    const lateral = usePanelLateral();
    // Ranura libre sólo si NO se pasó ninguna pieza de la anatomía. Mirar si
    // `titulo` tiene texto no alcanza: un título que llega vacío mientras carga
    // (`cliente?.nombre`) tiraba el encabezado entero —✕ incluida— a la ranura.
    const ranuraLibre = titulo === undefined && subtitulo === undefined && !Icono && !avatar && !onClose && !acciones && !onVolver;
    if (ranuraLibre) {
        return (
            <div data-parte="cabecera" className={`flex-none bg-transparent px-6 ${lateral ? 'py-3' : 'py-5'} border-b border-divider shrink-0 relative z-base ${className}`}>
                {children}
            </div>
        );
    }
    const marca = avatar ?? (Icono ? (
        <span aria-hidden="true" className={`w-12 h-12 flex items-center justify-center rounded-2xl shrink-0 border border-border-card bg-surface-card-hover ${TONO_DEL_ICONO[tono] || TONO_DEL_ICONO.neutral}`}>
            <Icono size={22} strokeWidth={2.5} />
        </span>
    ) : null);
    return (
        <div data-parte="cabecera" className={`flex-none bg-transparent border-b border-divider shrink-0 relative z-base flex flex-col
            ${compacto ? 'px-5 py-3.5 gap-3 md:px-10 md:py-6 md:gap-4' : `px-6 md:px-10 ${lateral ? 'py-3' : 'py-6'} gap-4`} ${className}`}>
            <div className="flex justify-between items-center gap-3">
                <div className="flex items-center gap-4 min-w-0">
                    {onVolver && <Button variant="ghost" icon={ArrowLeft} iconOnly aria-label="Volver" onClick={onVolver} />}
                    {marca && <div className={compacto ? 'hidden sm:flex' : 'flex'}>{marca}</div>}
                    <div className="min-w-0">
                        {/* `text-title-sm` y sentence case (§7, §34.4): las
                            mayúsculas espaciadas son de los rótulos, no de los
                            títulos. */}
                        <h3 className={`text-title-sm font-black text-content tracking-tight leading-snug ${compacto ? 'truncate' : ''}`}>{titulo}</h3>
                        {subtitulo && <p className={`text-label font-medium text-content-3 mt-0.5 ${compacto ? 'truncate' : ''}`}>{subtitulo}</p>}
                    </div>
                </div>
                {(acciones || onClose) && (
                    <div className="flex items-center gap-2 shrink-0">
                        {acciones}
                        {onClose && <Button variant="ghost" icon={X} iconOnly aria-label="Cerrar" onClick={onClose} autoFocus={enfocarCierre} />}
                    </div>
                )}
            </div>
            {children}
        </div>
    );
};

/**
 * Scrollable body section — transparent so the glass blur shows through.
 */
// `ref` llega al contenedor que scrollea (quien necesite subir al tope o
// medir), y `relleno={false}` lo deja sin padding para el llamador que pinta su
// propio interior — p. ej. un visor de documento que ocupa todo el cuerpo.
LiquidModal.Body = forwardRef(function LiquidModalBody({ children, className = '', relleno = true }, ref) {
    return (
        <div ref={ref} data-parte="cuerpo" className={`relative z-base ${relleno ? 'px-6 py-5' : ''} flex-1 overflow-y-auto overscroll-contain ${className}`}>
            {children}
        </div>
    );
});

/**
 * Footer section — la zona de acciones.
 *
 * La forma de escritorio es la que **4 de los 6 consumidores ya tenían escrita a
 * mano**, carácter por carácter: `flex-none px-6 md:px-10 py-5 border-t flex
 * justify-between items-center`. El canónico existía y casi nadie lo usaba, así
 * que se adopta la forma real en vez de imponer otra y romperlos.
 */
LiquidModal.Footer = function LiquidModalFooter({ children, className = '' }) {
    // En táctil los botones se APILAN a ancho completo. En fila se reparten los
    // 390px del teléfono y quedan dos blancos apretados; apilados son dos
    // objetivos enteros, que es lo que el pulgar acierta sin mirar. Y el pie
    // toca el filo de la pantalla, así que se reserva el área segura.
    //
    // `flex-col-reverse` y no `flex-col`: en escritorio la acción principal va a
    // la DERECHA, así que es la última del DOM. Apilando en orden natural quedaba
    // abajo del todo —el peor sitio, contra el filo— y "Cancelar" arriba. Al
    // invertir, "la de más a la derecha" se convierte en "la de más arriba", que
    // es la misma jerarquía leída de otra manera.
    //
    // ── ACOSTADO el pie va en FILA (2026-10-26) ─────────────────────────────
    // Apilar es la respuesta para la pantalla angosta, y acostado la pantalla
    // no es angosta: es BAJA. Un iPhone 13 acostado mide 390px de alto y el
    // panel lateral los usa todos; dos botones apilados más su relleno y el
    // área segura se comían ~130px, la cabecera otros ~90, y al cuerpo —el
    // formulario— le quedaba una rendija (medido: ~40px en los diálogos de tres
    // acciones). En fila el pie es UNA altura de dedo y el panel lateral tiene
    // ancho de sobra para dos o tres botones (47% de 844, tope 420px); si no
    // caben, `flex-wrap` los baja a una segunda fila en vez de cortarlos.
    // `--tap-min` sigue valiendo 44px (es `pointer: coarse`), así que el blanco
    // de dedo no se achica: lo que se recorta es el relleno.
    //
    // Se decide con `usePanelLateral` y no con otra consulta: es la misma
    // condición que pone el panel de costado, así que pie y panel no pueden
    // discrepar.
    const enTactil = useMediaQuery('(hover: none)');
    const lateral = usePanelLateral();
    return (
        <div data-parte="pie" className={`flex-none border-t border-divider relative z-base shrink-0
            ${lateral
                ? 'flex flex-wrap justify-between items-center gap-2 px-4 pt-2 pb-[max(8px,var(--sa-bottom))] [&_button]:min-h-[var(--tap-min)]'
                : enTactil
                    ? 'flex flex-col-reverse gap-2 px-4 pt-3 pb-[max(16px,var(--sa-bottom))] [&>*]:w-full [&_button]:w-full'
                    : 'bg-transparent px-6 md:px-10 py-5 flex justify-between items-center'}
            ${className}`}>
            {children}
        </div>
    );
};
