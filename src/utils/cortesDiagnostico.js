// Cortes de caja — la diferencia por tramo y las pistas de revisión.
//
// Vive fuera de la vista a propósito: es la parte que decide si a alguien se le
// señala un faltante, y tiene que poder mirarse (y corregirse) sin abrir un
// componente de 400 líneas.

import { conSigno, formatMoney } from './formatNumber';
import { diaSV } from './fecha';
import { tokenMatch } from './searchUtils';

const CENTAVO = 0.005;
const redondear = (n) => Math.round(n * 100) / 100;
const num = (v) => (v == null ? null : Number(v));
/** El signo explícito importa: en caja, «3.39» y «+3.39» no dicen lo mismo. */
/** Para meter el concepto de un movimiento en un título sin partirlo en tres. */
const corto = (s, max = 26) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/**
 * Un corte que NO contó efectivo: el papel lo dice y no hay diferencia que sacar.
 *
 * ── El caso, medido ────────────────────────────────────────────────────────
 * Salud 4, 2-sep 13:09 (corte 14393), nueve minutos después del de las 13:00 y
 * con las mismas cifras del día. Su tiquete termina así:
 *
 *     TOTAL CAJA $:   230.85
 *     EFECTIVO  $:      0.00
 *     EXACTO FELICIDADES $:  0.00
 *
 * O sea: no se contó nada, y el origen igual lo dio por exacto. El portal en
 * cambio hacía su resta —0 − 319.10— y anunciaba un **faltante de $319.10**,
 * con un botón al lado que ofrecía cobrárselo a alguien. Nadie contó cero y
 * perdió la caja del día: no se contó, que es otra cosa.
 *
 * ── Por qué las tres condiciones ───────────────────────────────────────────
 * `declarado = 0` solo no alcanza: una caja realmente vacía también da cero, y
 * ahí el origen SÍ marca el faltante — silenciarlo taparía una alarma buena.
 * Las tres juntas dicen exactamente una cosa: el origen esperaba dinero ese día
 * (`tk_total_caja > 0`), no se contó nada, y el origen **igual lo dio por
 * exacto**. Sobre los 493 cortes capturados eso pasa una vez, y es éste.
 *
 * ── Es la misma falla del 31-ago, un paso más adentro ──────────────────────
 * Aquella vez el corte hecho desde el portal salió tipo **X** porque el
 * desplegable del origen trae X marcado. Acá el tipo salió bien y lo que viajó
 * en su valor por defecto fue el MONTO — la comprobación de
 * `hacer-corte-caja` acepta `efectivo >= 0`, o sea que un cero pasa. Ver
 * [[feedback_reenviar_un_formulario_tal_cual_manda_sus_valores_por_defecto]].
 */
export const noContoEfectivo = (corte) => corte?.tipo === 'C'
    && (num(corte?.total_declarado) ?? 0) === 0
    && (num(corte?.diferencia_erp) ?? 0) === 0
    && (num(corte?.tk_total_caja) ?? 0) > 0;

/**
 * Los cortes de caja son ACUMULATIVOS dentro del día: el de la noche contiene
 * al de la mañana. Entonces la diferencia que importa —la que señala un turno—
 * no es la del corte, es cuánto se movió DESDE el corte anterior.
 *
 * Regla del usuario (2026-08-14): «si en el primer corte confirmado hay
 * diferencia de +$0.25, en el de la noche como mínimo debe haber +$0.25; si no
 * pasa eso, entonces faltan $0.25 en el corte de la noche».
 *
 * ── SÓLO UN CONFIRMADO CORRE LA BASE (usuario, 2026-08-14) ──────────────────
 * La frase de arriba dice «el primer corte CONFIRMADO», y esa palabra es la
 * regla entera: arrastrar una diferencia que nadie firmó le cobra al corte
 * siguiente algo que todavía no es un hecho.
 *
 * Importa porque el sistema de origen no anula cortes: cuando la sala encuentra
 * el error, REHACE el corte. Así que un corte repetido —mismo efectivo, misma
 * venta— es la corrección del anterior, no un tramo nuevo. Corriendo la base
 * con el pendiente, el portal le restaba al bueno la diferencia del que vino a
 * reemplazar, e inventaba un faltante igual y opuesto.
 *
 * Salud 5, 14-ago, el caso que lo destapó: 12:36 declaró $230.07 contra
 * $228.82 esperados —el cobro de crédito de $1.25 no estaba registrado— y
 * sobraba $1.25. Lo registraron y rehicieron el corte: 12:40, mismo efectivo,
 * misma venta, exacto. El portal mostraba «FALTANTE −$1.25» (0.00 − 1.25) sobre
 * un corte que cuadra, y con el botón de confirmarlo al lado. Midiendo contra
 * el último CONFIRMADO —ninguno ese día— los dos dicen lo suyo: +$1.25 y
 * exacto, que es lo mismo que el aviso que la sala lee hace años.
 *
 * Verificado sobre los 35 cortes capturados: enderezaba 6 de los 8 tramos
 * inventados (Salud 5, Salud 3 ×1, Salud 1 ×1, Salud 2, La Popular ×2). Los 2
 * que quedan son de Salud 1 del 13-ago y NO son un defecto del cálculo: el
 * corte de las 19:52 se confirmó estando mal (declaró $834.28 con la caja en
 * $1,456.00) y un confirmado sí corre la base. Se arregla reabriendo esa
 * decisión, no acá.
 *
 * Los DESCARTADOS no cuentan ni como base ni como tramo: un conteo mal hecho no
 * puede desplazar la referencia de los que vienen después.
 *
 * @param {Array} cortesDeLaSala ordenados por hora ascendente
 */
export function conTramo(cortesDeLaSala) {
    let previa = 0;
    /* ── Lo que ya tiene causa (2026-11-27) ─────────────────────────────────
     * `explicado_causa` lo sella la base por corte (suma con signo de sus
     * causas). `tramo` y `acumulado` siguen siendo el dinero del cajón —sobre
     * eso se resuelve—, pero lo que se MUESTRA es `cifra` (el tramo sin lo
     * explicado), y `acumuladoSinCausa` / `arrastre` / `aportes` descuentan lo
     * explicado en los confirmados anteriores. Salud 2, 26-nov: +$11.85 con
     * $4.95 explicados se lee +$6.90 en Cortes, el Inicio, Bolsas y la app.
     * Mismo criterio que `corte_explicado_hasta` en la base. */
    let explicadoPrevio = 0;
    /* Los cortes confirmados que YA movieron el acumulado del día, con su hora.
     *
     * Existe por un reporte del usuario (2026-09-04): el corte de las 19:02 de
     * La Popular mostraba **$0.00** y el día seguía cargando **+$0.80**. El
     * $0.00 es correcto —ese tramo no movió nada— pero leído solo dice «acá
     * cuadró todo», y lo que pasa es que el sobrante ya estaba contado antes.
     * Sin esta lista, la tarjeta no tiene cómo nombrar de dónde viene.
     *
     * Se guardan los APORTES y no sólo el total porque «viene de un corte» y
     * «viene de tres» son dos frases distintas, y nombrar uno cuando fueron
     * tres es peor que no nombrar ninguno. */
    const aportes = [];
    return cortesDeLaSala.map((c) => {
        // Un corte sin conteo no es un tramo NI corre la base: no midió nada, así
        // que no puede desplazar la referencia de los que vienen después. Mismo
        // criterio que un descartado.
        if (c.tipo !== 'C' || c.estado === 'DESCARTADO' || noContoEfectivo(c)) {
            return { ...c, tramo: null, cifra: null, explicado: 0, acumulado: null, fuente: null, arrastre: 0, aportes: [], encadenado: false };
        }
        // La acumulada sale de `diferenciaDelCorte`, no de `diferencia_erp`: el
        // corte manda. Las dos son acumulativas del día, así que restarlas sigue
        // dando el tramo.
        const { valor: dif, fuente, esperado } = diferenciaDelCorte(c);
        const tramo = redondear(dif - previa);
        // El arrastre es lo que este corte ENCONTRÓ, no lo que dejó: se toma
        // antes de correr la base, y la lista se copia antes de que este corte
        // se agregue a ella. Con la copia después, una tarjeta se nombraría a
        // sí misma como origen de su propio arrastre.
        const arrastreBruto = redondear(previa);
        const arrastre = redondear(previa - explicadoPrevio);
        const heredados = aportes.slice();
        // Lo explicado de ESTE corte, con el signo de su tramo y sin pasarse.
        const sello = Number(c.explicado_causa) || 0;
        const explicado = Math.abs(sello) < 0.005 || Math.abs(tramo) < 0.005 ? 0
            : Math.sign(tramo) * Math.min(Math.abs(sello), Math.abs(tramo));
        const cifra = redondear(tramo - explicado);
        // Sólo una decisión firmada mueve la referencia. Ver el bloque de
        // arriba: con el pendiente corriéndola, un corte rehecho le restaba al
        // bueno la diferencia del que vino a reemplazar.
        const acumuladoSinCausa = redondear(dif - explicadoPrevio - explicado);
        if (c.estado === 'CONFIRMADO') {
            if (Math.abs(cifra) >= 0.01) aportes.push({ hora: c.hora, tramo: cifra });
            previa = dif;
            explicadoPrevio = redondear(explicadoPrevio + explicado);
        }
        return {
            ...c, tramo, cifra, explicado, acumulado: dif, acumuladoSinCausa, fuente, esperadoUsado: esperado,
            arrastre, aportes: heredados,
            // Se mide contra un corte anterior (el rótulo «desde el corte
            // anterior»): lo decide el arrastre de verdad, no el descontado.
            encadenado: Math.abs(arrastreBruto) >= 0.005,
        };
    });
}

/**
 * La base contra la que se mide un corte: la diferencia acumulada del último
 * corte CONFIRMADO del día anterior a él. Es el `previa` de `conTramo`, dicho
 * para UN corte — el que se acaba de hacer o el que se está por imprimir.
 *
 * Existe por un reporte del usuario (2026-10-05): La Popular, 27-sep. El corte
 * de las 19:07 salió en Mi caja y en el papel con **+$0.55** —la acumulada del
 * día— y en Cortes con **−$0.05** —lo que se movió desde el de las 13:04, que ya
 * había firmado +$0.60—. El mismo corte con dos cifras, y la que importa es la
 * del tramo («el importante es la diferencia del turno»). Calculada acá con la
 * misma regla de `conTramo` —sólo un confirmado corre la base, un descartado o
 * un corte sin conteo no— para que el diálogo, el papel y la tarjeta no puedan
 * decir tres cosas distintas.
 *
 * @param {Array} cortesDelDia  filas de `cortes_caja` de la sala y el día
 * @param {object} [o]
 * @param {string} [o.hora]       sólo cuentan los de antes de esta hora; sin
 *   ella, todos (el corte recién hecho todavía no llegó a la tabla)
 * @param {*} [o.excluirId]       el propio corte, si ya está en la lista
 * @returns {{ valor: number, hora: string|null, explicado: number }} `valor: 0` si no hay ninguno
 */
export function acumuladoAntesDe(cortesDelDia, { hora = null, excluirId = null } = {}) {
    const previos = (cortesDelDia || [])
        .filter((c) => c.tipo === 'C' && c.estado === 'CONFIRMADO' && !noContoEfectivo(c))
        .filter((c) => excluirId == null || String(c.id) !== String(excluirId))
        .filter((c) => !hora || String(c.hora) < String(hora))
        .sort((a, b) => String(a.hora).localeCompare(String(b.hora)));
    const ultimo = previos[previos.length - 1];
    if (!ultimo) return { valor: 0, hora: null, explicado: 0 };
    // Lo que ya tiene causa en esos confirmados (2026-11-27): no cambia el
    // tramo —el dinero es el que es—, sólo la acumulada que se MUESTRA.
    const explicado = redondear(previos.reduce((a, c) => a + (Number(c.explicado_causa) || 0), 0));
    return { valor: diferenciaDelCorte(ultimo).valor ?? 0, hora: ultimo.hora, explicado };
}

/**
 * Le agrega a un resultado (`conLaCuentaBuena` o `resultadoDeLaFila`) la
 * diferencia del TRAMO. `diferencia` sigue siendo la acumulada del día —es la
 * que imprime el sistema de la caja— y `tramo` la de este corte.
 */
export function conTramoDelCorte(r, previo) {
    if (!r?.ok || r.diferencia == null || !previo) return r;
    return {
        ...r,
        tramo: redondear(r.diferencia - (previo.valor || 0)),
        // La acumulada del día sin lo que ya tiene causa: la que se muestra.
        acumuladoSinCausa: redondear(r.diferencia - (previo.explicado || 0)),
        previo,
    };
}

/** El día de El Salvador de un instante. La fecha de un movimiento es la de la
 *  SALA, no la del reloj de quien mira. */
const diaDeSala = (iso) => (iso
    ? diaSV(iso)
    : null);

/** El concepto con el que el sistema de la caja anota un cobro de crédito. Es
 *  idéntico en los 112 medidos — no lleva ni el cliente ni el número. */
const ES_ABONO = /ABONO A CREDITO/i;

/**
 * Cada cobro de crédito del portal, junto al renglón que el sistema de la caja
 * anotó por él.
 *
 * ── Por qué hay que emparejarlos y no basta con listar los dos ─────────────
 * Son el MISMO dinero contado dos veces. Un cobro en efectivo de $17.90 entra
 * al cajón, y el sistema de la caja lo anota como `POR ABONO A CREDITO $17.90`;
 * puestos uno debajo del otro, la pantalla dice que se cobró $35.80. En una
 * lista de dinero eso no es un detalle de presentación.
 *
 * Y hacen falta los dos lados: el renglón de la caja tiene el número de
 * movimiento y su historia —se editó, se borró—, y el del portal tiene lo que
 * allá no existe: el cliente, el crédito, la forma de pago y quién cobró.
 * Emparejados, la fila dice las dos cosas.
 *
 * ── Se cruza por MONTO, porque es lo único que hay ─────────────────────────
 * El concepto es la misma cadena en todos, así que no distingue uno de otro; y
 * el id del abono no tiene nada que ver con el del movimiento (medido: abonos
 * ~2.800, movimientos ~43.900). Queda el monto, que es el mismo cruce que ya
 * hace `hacer-corte-caja` para avisar si un cobro que no es efectivo se le
 * coló al cajón.
 *
 * Uno a uno y por orden de hora: dos cobros del mismo monto el mismo día se
 * reparten los dos renglones en vez de pelearse por el primero. Cuál de los dos
 * se lleva cuál es indistinguible —el origen no guarda nada que los separe— y
 * por eso da igual, mientras cada renglón se use una sola vez.
 *
 * ── Lo que queda suelto es información, no un error ────────────────────────
 * Un cobro con tarjeta o transferencia **no entra al cajón**, así que el
 * sistema de la caja no lo anota nunca: queda suelto siempre, y está bien. Uno
 * en efectivo que quede suelto es otra cosa —o la captura todavía no pasó, o
 * allá no se anotó— y por eso `sueltos` distingue las dos formas en vez de
 * devolver una sola bolsa.
 *
 * @param {Array} movimientos filas de `cortes_caja_movimientos`
 * @param {Array} cobros      filas de `creditos_abonos_portal`
 * @param {Function} esEfectivo  cómo se decide si un cobro entró al cajón
 * @returns {{ porMovimiento: Map<number, object>, sueltos: Array }}
 *   `porMovimiento` va por `id` del movimiento. `sueltos` son los cobros sin
 *   renglón, cada uno con `entroAlCajon` para que quien pinte no tenga que
 *   volver a decidirlo.
 */
export function emparejarCobrosConMovimientos(movimientos, cobros, esEfectivo) {
    const porMovimiento = new Map();
    const sueltos = [];

    // Los renglones de abono, agrupados por sala y día. Los ya usados salen del
    // grupo: es lo que garantiza el uno a uno.
    const candidatos = new Map();
    for (const m of movimientos || []) {
        if (!ES_ABONO.test(String(m.concepto ?? ''))) continue;
        const clave = `${m.branch_id}:${m.fecha}`;
        if (!candidatos.has(clave)) candidatos.set(clave, []);
        candidatos.get(clave).push(m);
    }

    // De la más vieja a la más nueva: el reparto tiene que dar lo mismo sin
    // importar en qué orden vino la lista.
    const enOrden = [...(cobros || [])].sort(
        (a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')),
    );

    for (const c of enOrden) {
        const entroAlCajon = esEfectivo ? !!esEfectivo(c) : true;
        // Un cobro anulado no movió dinero: emparejarlo le colgaría el cliente
        // equivocado a un renglón que sí lo movió.
        const grupo = c.anulado_at
            ? null
            : candidatos.get(`${c.branch_id}:${diaDeSala(c.created_at)}`);
        const i = (grupo || []).findIndex(
            (m) => Math.abs(Number(m.monto) - Number(c.monto)) < 0.005,
        );
        if (i >= 0) {
            const [mov] = grupo.splice(i, 1);
            porMovimiento.set(mov.id, { ...c, entroAlCajon });
        } else {
            sueltos.push({ ...c, entroAlCajon });
        }
    }

    return { porMovimiento, sueltos };
}

// `repartoDeUnaSalida` vive en su propio archivo: la importa `data/bolsas`, y
// mientras vivía acá el trozo compartido arrastraba ESTE módulo entero (1,466
// líneas de diagnóstico de cortes) a Bolsas y a la campana. Se re-exporta para
// que nada de lo que la pide desde acá cambie.
export { repartoDeUnaSalida } from './repartoDeSalida';

/**
 * Los movimientos del día, repartidos POR CORTE.
 *
 * Pedido del usuario (2026-09-02) sobre la lista de Mi caja: «¿por qué aquí no
 * se separan los movimientos por el corte, para saber cuáles ya fueron
 * registrados y cuáles están pendientes?».
 *
 * Es el modelo correcto y la lista no lo mostraba: un día es una SERIE de
 * cortes, y cada movimiento pertenece al tramo entre dos. Lo que hace falta
 * saber antes de contar no es qué pasó hoy —eso es la lista entera— sino qué
 * pasó DESDE EL ÚLTIMO CORTE, que es lo único que el próximo va a medir.
 *
 * ── La línea la marca un corte CONFIRMADO, no cualquiera ──────────────────
 * Un descartado no contó nada: su conteo se tiró, y el tramo que abarcaba sigue
 * abierto para el que venga. Es el mismo criterio que `conTramo` usa para la
 * diferencia, y **tiene que ser el mismo**: si acá la línea se corriera con un
 * descartado, la pantalla diría «ya registrado» sobre un movimiento que el
 * próximo corte todavía va a medir — y eso es justo lo que alguien mira para
 * decidir si su conteo debería cuadrar.
 *
 * El cierre del día (Z) sí cierra, aunque nazca pendiente y muera pendiente:
 * después de él no queda nada por medir.
 *
 * ── Se comparan INSTANTES, no horas ──────────────────────────────────────
 * `cortes_caja.hora` es una hora sin zona y `registrado_at` un instante. Con las
 * horas sueltas, un día de caja que cruce la medianoche pondría un movimiento de
 * las 00:10 antes de un corte de las 23:59. El instante se arma con la FECHA del
 * propio corte, que es la que sabe de qué día es esa hora.
 *
 * @param {Array} lineas  movimientos con `cuando` (ISO) — en cualquier orden
 * @param {Array} cortes  filas de `cortes_caja` del día
 * @returns {Array} `[{ corte, lineas }]` de lo más nuevo a lo más viejo.
 *   `corte: null` es el primer grupo: lo que todavía no contó nadie. Los grupos
 *   vacíos no salen.
 */
export function repartirPorCorte(lineas, cortes) {
    const marcas = (cortes || [])
        .filter((c) => (c.tipo === 'C' && c.estado === 'CONFIRMADO') || c.tipo === 'Z')
        .map((c) => ({
            id: c.id,
            tipo: c.tipo,
            hora: String(c.hora || '').slice(0, 5),
            en: Date.parse(`${c.fecha}T${c.hora}-06:00`),
            /* A QUIÉN se le entregó la caja al confirmarlo. Confirmar es lo que
             * convierte el conteo en una bolsa de efectivo, así que es el mismo
             * acto: el encabezado del tramo es el único sitio de «Hoy» donde ese
             * nombre puede salir pegado a lo que ese corte contó.
             *
             * Sale de `cortes_caja`; con `CAMPOS_RESUMEN` esas dos columnas no
             * viajan y quedan en `null` — la ausencia, que es la verdad, y no
             * un nombre inventado. */
            recibe: c.recibe?.name || null,
            entrega: c.entrega || null,
        }))
        .filter((c) => Number.isFinite(c.en))
        // De la más nueva a la más vieja: la lista se lee así.
        .sort((a, b) => b.en - a.en);

    const salida = [{ corte: null, lineas: [] }];
    for (const m of marcas) salida.push({ corte: m, lineas: [] });

    for (const l of lineas || []) {
        const en = Date.parse(l?.cuando);
        /* El primer corte POSTERIOR al movimiento es el que lo contó. `marcas`
         * va de nueva a vieja, así que se recorre desde el final —de la más
         * vieja a la más nueva— y se corta en la primera que ya lo abarca.
         *
         * `<=` y no `<`: un movimiento anotado en el mismo segundo que el corte
         * ya estaba cuando el sistema de la caja armó su cuenta. Al revés
         * quedaría como pendiente y aparecería de más en el corte siguiente. */
        let i = 0;
        for (let k = marcas.length - 1; k >= 0; k -= 1) {
            if (Number.isFinite(en) && en <= marcas[k].en) { i = k + 1; break; }
        }
        salida[i].lineas.push(l);
    }
    return salida.filter((g) => g.lineas.length > 0);
}

/**
 * LA CADENA DE MANOS POR LAS QUE PASÓ LA CAJA EN EL DÍA.
 *
 * Un día de sala no tiene una entrega: tiene tantas como cortes confirmados.
 * Salud 3 llegó a SIETE turnos en un día. Dibujar sólo la última contestaría
 * «quién la tiene» y perdería por dónde pasó, que es lo que una diferencia
 * obliga a reconstruir después.
 *
 * Devuelve los NODOS de la cadena —personas, y huecos donde nadie recibió—
 * listos para pintar con una flecha entre uno y el siguiente. El último nodo es
 * quien tiene la caja ahora.
 *
 * ── El salto: la cadena puede NO ser continua, y eso es un dato ───────────
 * Que el corte de las 4 se lo entregue A a B no obliga a que el de las 7 lo
 * haga B. Puede cortarlo C —porque B salió, porque entró otro turno, porque el
 * corte se hizo desde la pantalla de la caja—. Encadenar a la fuerza dibujaría
 * `B → C` sobre un traspaso que nadie hizo, que es exactamente la clase de
 * afirmación falsa que no da error y nadie puede notar.
 *
 * Cuando el que entrega no es el que recibió antes, el nodo nuevo va marcado
 * con `salto: true` y la pantalla dibuja una separación en vez de una flecha.
 *
 * @param {Array} cortes  filas del día, EN ORDEN, ya filtradas a las que
 *   tienen desenlace de entrega (`RECIBIDO` o `SIN_ENTREGA`). `CIERRE` y
 *   `SIN_HORARIO` no entran: el primero es el último corte del día —no hay a
 *   quién entregarle— y el segundo es el instrumento diciendo que no pudo
 *   medir. Ninguno es una entrega que faltó.
 * @returns {Array} `[{ id, name, hora, hueco, motivo, salto }]`
 */
export function cadenaDeEntregas(cortes) {
    const nodos = [];
    for (const c of cortes || []) {
        // Quien ENTREGA es quien tenía la caja: el que hizo el corte. Sin fila
        // del portal —el corte se hizo desde la pantalla de la caja— el único
        // nombre que hay es el de quien lo confirmó.
        const dio = c.employee_id
            ? { id: c.employee_id, name: c.hizo?.name || '' }
            : (c.resuelto_por ? { id: c.resuelto_por, name: '' } : null);
        const ultimo = nodos[nodos.length - 1];

        if (dio && (!ultimo || String(ultimo.id) !== String(dio.id))) {
            nodos.push({ ...dio, hora: null, salto: !!ultimo });
        }

        if (c.entrega === 'RECIBIDO' && c.recibido_por) {
            nodos.push({
                id: c.recibido_por,
                name: c.recibe?.name || '',
                hora: String(c.hora || '').slice(0, 5),
                salto: false,
            });
        } else {
            nodos.push({
                id: null, name: '', hueco: true,
                motivo: c.sin_entrega_motivo || '',
                hora: String(c.hora || '').slice(0, 5),
                salto: false,
            });
        }
    }
    return nodos;
}

/**
 * `conTramo` aplicado a una lista MEZCLADA de salas y de días.
 *
 * El tramo se mide POR SALA Y POR DÍA: los cortes son acumulativos dentro del
 * día y arrancan de cero cada mañana, así que meter dos días en la misma serie
 * restaría el cierre de ayer contra el primero de hoy y daría un tramo enorme e
 * inventado. Lo mismo mezclando salas.
 *
 * Vive acá y no en la vista porque el módulo y el widget del Inicio lo hacían
 * cada uno por su cuenta —el widget agrupaba sólo por sala, que era correcto
 * mientras sólo miraba HOY y dejó de serlo al abrirle la ventana a los
 * pendientes de días anteriores—. Dos pantallas que calculan por su cuenta
 * terminan diciendo cosas distintas del mismo corte, y acá eso significa
 * señalarle un faltante a alguien por una resta que la otra pantalla no hace.
 */
export function conTramoPorSalaYDia(cortes) {
    const grupos = new Map();
    for (const c of cortes || []) {
        const k = `${c.branch_id}|${c.fecha}`;
        if (!grupos.has(k)) grupos.set(k, []);
        grupos.get(k).push(c);
    }
    const out = [];
    for (const lista of grupos.values()) {
        // Desempate por `id`, igual que `corte_tramo` en el servidor. Sin él,
        // dos cortes de la misma hora quedan en un orden que decide el motor de
        // JavaScript, y el tramo de los dos sale de una resta distinta a la que
        // hace la base — que es la que manda al firmar. El sistema de origen no
        // anula cortes: los REHACE, a veces dentro del mismo minuto.
        out.push(...conTramo([...lista].sort(
            (a, b) => String(a.hora).localeCompare(String(b.hora)) || (a.id - b.id),
        )));
    }
    return out;
}

/**
 * Cómo le fue a un período: cuántos cortes cuadraron, cuántos sobraron y
 * cuántos faltaron, más cuántos siguen sin confirmar.
 *
 * Cuenta CORTES, no días, y sólo los de caja (`tipo === 'C'`): el cierre del día
 * no es un conteo. Los descartados salen del reparto por severidad —un conteo
 * mal hecho no es ni un sobrante ni un faltante— pero se cuentan aparte para que
 * el total no mienta por omisión.
 *
 * @param {Array} cortesConTramo ya pasados por `conTramoPorSalaYDia`
 */
export function resumenDeCortes(cortesConTramo) {
    const r = {
        vivos: 0, cuadrados: 0, exceso: 0, faltante: 0,
        pendientes: 0, confirmados: 0, descartados: 0, sinConteo: 0,
    };
    for (const c of cortesConTramo || []) {
        if (c.tipo !== 'C') continue;
        if (c.estado === 'DESCARTADO') { r.descartados += 1; continue; }
        // Uno que no contó efectivo no es ni cuadrado ni descuadrado: no midió.
        // Contarlo entre los cuadrados —que es lo que hacía, porque su tramo es
        // null y `severidad(null)` da 'ok'— sube el porcentaje del mes con un
        // corte que nadie hizo.
        if (noContoEfectivo(c)) { r.sinConteo += 1; continue; }
        r.vivos += 1;
        if (c.estado === 'PENDIENTE') r.pendientes += 1; else r.confirmados += 1;
        const s = severidad(c.tramo);
        if (s === 'ok') r.cuadrados += 1;
        else if (s === 'sobra') r.exceso += 1;
        else r.faltante += 1;
    }
    return r;
}

/**
 * Los cortes que deja ver la lista de Cortes con sus filtros: sala, estado,
 * diferencia y búsqueda. Vive acá porque la lista del portal y la de la app
 * tienen que dejar pasar EXACTAMENTE los mismos.
 *
 * Una lectura (X) o un cierre (Z) no contaron dinero: con un filtro de estado
 * o de diferencia puesto no entran — su `estado` nace PENDIENTE y se quedaría
 * para siempre en «Sin confirmar» sin botón que lo saque. La búsqueda va por
 * quien CORTÓ (`hizo`) y no por el nombre de la cuenta de la sala.
 *
 * @param cortesConTramo ya pasados por `conTramoPorSalaYDia`
 * @param nombreSala `{ [branch_id]: nombre }`
 */
export function filtrarCortes(cortesConTramo, {
    sala = '', estado = 'TODOS', diferencia = 'TODAS', busqueda = '', nombreSala = {},
} = {}) {
    return (cortesConTramo || []).filter((c) => {
        if (sala && String(c.branch_id) !== String(sala)) return false;
        if (c.tipo !== 'C') {
            if (estado !== 'TODOS' || diferencia !== 'TODAS') return false;
        } else {
            if (estado !== 'TODOS' && c.estado !== estado) return false;
            if (diferencia !== 'TODAS' && severidad(c.tramo) !== diferencia) return false;
        }
        if (!String(busqueda || '').trim()) return true;
        return tokenMatch(busqueda,
            nombreSala[c.branch_id], c.hizo?.name, c.fecha, c.hora,
            String(c.total_declarado ?? ''), String(c.tramo ?? ''),
            String(c.erp_corte_id ?? ''), c.motivo_descarte);
    });
}

/**
 * El estado de la sala en el día: la diferencia del último corte vivo.
 *
 * El conteo se llama `cantidad` y NO `cortes` porque este objeto se mezcla con
 * el de la sala, que sí lleva la lista en `cortes`. Se llamaba igual, el spread
 * quedó después, y el número pisó al array: la vista reventó con
 * «cortes.map is not a function». Un nombre que describe el contenido —una
 * cantidad es un número— no se presta a esa colisión.
 */
export function estadoDelDia(cortesDeLaSala) {
    const vivos = cortesDeLaSala.filter((c) => c.tipo === 'C' && c.estado !== 'DESCARTADO');
    const ultimo = vivos[vivos.length - 1];
    return {
        acumulado: ultimo ? (ultimo.acumulado ?? diferenciaDelCorte(ultimo).valor) : 0,
        cantidad: vivos.length,
        pendientes: vivos.filter((c) => c.estado === 'PENDIENTE').length,
        cierre: cortesDeLaSala.find((c) => c.tipo === 'Z') || null,
    };
}

/**
 * El origen produce DOS diferencias por corte, con dos fórmulas distintas:
 *
 *   1. La que guarda  → `total_declarado − esperado`, con el `esperado` que
 *      calcula el servidor al abrir el formulario del corte.
 *   2. La del ticket   → `total_declarado − TOTAL CAJA`, donde
 *      `TOTAL CAJA = ingresos + venta − vales + cobros de crédito`.
 *
 * ── DÓNDE ESTÁ EL ERROR, medido sobre los 24 cortes del 13-ago ──────────────
 * El desvío entre las dos es SIEMPRE un múltiplo entero exacto de los cobros de
 * crédito de esa sala, y las salas sin cobros de crédito (Salud 2, 4 y 5)
 * coinciden al centavo en todos sus cortes:
 *
 *     Salud 2 · 4 · 5   sin cobros    → desvío 0.00 en los 10 cortes
 *     Salud 1           cobros  4.60  → −1×, −1×, −1×, 0, 0, 0, 0
 *     La Popular        cobros  9.20  → +1×, +3×, +3×
 *     Salud 3           cobros 54.65  → −1×, −1×, +4×, +4×   (los $218.60)
 *
 * O sea: **el `esperado` del origen cuenta mal los cobros de crédito**, un
 * número entero de veces de más o de menos. El ticket los cuenta una sola vez,
 * y su cuenta cierra contra los movimientos del día — verificado en Salud 3:
 * ingresos $1,041.39, abonos $54.65 y vales $704.09 salen exactos de la tabla
 * de movimientos, y dan su TOTAL CAJA de $1,538.35.
 *
 * ── EL TICKET NO DERIVA ────────────────────────────────────────────────────
 * Lo di por sentado y era falso. Se comprobó pidiendo dos tickets del 13-ago de
 * nuevo al día siguiente: devolvieron exactamente los mismos importes que se
 * habían guardado. Ingresos, venta y vales son la foto del corte —varían corte
 * a corte dentro del mismo día— así que un corte leído tarde vale igual que uno
 * leído al minuto. Por eso NO hay que recapturar nada del 13-ago.
 *
 * (El único matiz: los cobros de crédito del ticket son el total del día, no la
 * foto. En un corte temprano puede aparecer un cobro que entró después. Para el
 * corte definitivo —el que se confirma— ya pasaron todos, así que no estorba.)
 */
export function contraste(corte) {
    // Sin conteo no hay dos cifras que contrastar, y restar contra un cero que
    // nadie escribió inventa un faltante del tamaño de la caja del día.
    if (noContoEfectivo(corte)) return null;
    const declarado = num(corte?.total_declarado);
    const totalCaja = num(corte?.tk_total_caja);
    const difErp = num(corte?.diferencia_erp);
    if (declarado == null || totalCaja == null || difErp == null) return null;

    /* ── Cuánto contó el comprobante de cobros de crédito: DERIVADO ────────
     *
     * `tk_cobros_credito` es un renglón sacado del papel con una expresión
     * regular, y el papel a veces no lo imprime. Su ausencia se lee igual que
     * un cero, y las dos cosas no significan lo mismo.
     *
     * La suma del comprobante sí lo dice sin ambigüedad, porque cierra siempre:
     * `subtotal − vales + cobros = total_caja`, verificado al centavo en los
     * **493 cortes** capturados. Despejando, `cobros = total_caja − subtotal +
     * vales`, y ese número no puede quedar en cero porque el origen le cambie
     * el nombre a la línea — que es exactamente el modo de falla que importa,
     * porque un cero de más acá inventa un faltante del tamaño de los cobros
     * del día. */
    const subtotal = num(corte?.tk_subtotal);
    const vales = num(corte?.tk_vales);
    const cobros = (subtotal != null && vales != null)
        ? redondear(totalCaja - subtotal + vales)
        : (num(corte?.tk_cobros_credito) ?? 0);

    /* ── El efectivo que entró al cajón y el comprobante NO contó ──────────
     *
     * Cobrar un crédito desde el portal mete efectivo en la caja, pero el
     * origen lo registra sólo como movimiento del día: no lo suma a INGRESOS
     * ni a la línea COBROS CREDITO. O sea que el esperado del comprobante nace
     * corto, y el conteo de la sala aparece como un sobrante que nadie hizo.
     *
     * Medido el 2026-09-02 en Salud 4, el primer día que hubo cobros desde el
     * portal: el comprobante esperaba $230.85, en el cajón había además $88.25
     * de dos cobros en efectivo (10:03 y 12:39, los dos ANTES del conteo), se
     * contaron $309.25. El portal anunciaba **+$78.40 de sobrante** cuando lo
     * que había era un **faltante de $9.85**.
     *
     * `cobros_portal_efectivo` lo sella un trigger en la fila del corte: la
     * hora es lo que permite saber si el cobro ya había entrado cuando se
     * contó, y los movimientos del origen no la traen. Suponerla ya costó un
     * sobrante inventado de $66.01 (corte 14378 de Salud 3).
     *
     * Se resta lo que el comprobante YA contó para no sumarlo dos veces, y el
     * piso en cero es deliberado: si el comprobante contó MÁS que el portal,
     * son cobros hechos en la pantalla de la caja —que el portal no ve— y no
     * un hallazgo. */
    const enCaja = num(corte?.cobros_portal_efectivo) ?? 0;
    const sinContar = Math.max(0, redondear(enCaja - cobros));

    /* ── Lo que el comprobante cuenta y se cobró en un corte ANTERIOR ──────
     *
     * Una venta (o un ingreso, o un vale) anotada un día después de que su
     * efectivo entró, y ligada a la causa de la diferencia de aquel día
     * (2026-11-27, Salud 2: +$11.85 el 26-nov por una venta que se facturó el
     * 27). El comprobante de hoy la suma a lo esperado, pero el dinero está en
     * la bolsa de aquel día: sin restarla, hoy sale un faltante que no existe.
     * Con signo —un vale va al revés— y sellado en la fila por un trigger
     * (`efectivo_otro_corte`), igual que los cobros del portal. */
    const deOtroCorte = num(corte?.efectivo_otro_corte) ?? 0;
    const esperado = redondear(totalCaja + sinContar - deOtroCorte);

    const difTicket = redondear(declarado - esperado);
    // Lo que NO explica nadie. `sinContar` y `deOtroCorte` salen de la resta
    // porque ya están explicados —son la corrección, no un descuadre—: sin
    // sacarlos, corregir un corte lo dejaría marcado como «hay plata sin
    // explicar» para siempre.
    const brecha = redondear(difErp - difTicket - sinContar + deOtroCorte);

    // Cuántas veces el cobro de crédito explica la brecha. Entero → es el
    // defecto conocido del origen y no hay nada que investigar en la sala.
    const veces = cobros && Math.abs(cobros) >= 0.01 ? brecha / cobros : null;
    const porCobrosCredito = veces != null && Math.abs(veces - Math.round(veces)) < 0.001;

    return {
        difErp,
        difTicket,
        brecha,
        cobros,
        // Lo que el comprobante dejó fuera y el portal le suma al esperado.
        sinContar,
        // Lo que el comprobante cuenta y está en un corte anterior: el portal
        // se lo resta al esperado.
        deOtroCorte,
        // El esperado que MANDA: el del comprobante más lo que no contó.
        esperado,
        vecesElCobro: porCobrosCredito ? Math.round(veces) : null,
        porCobrosCredito,
        enDisputa: Math.abs(brecha) >= 0.01,
    };
}

/**
 * La cifra que lleva la franja de un corte en la serie de movimientos.
 *
 * Sale de `diferenciaDelCorte` y de nada más. La franja leía `diferencia_erp`
 * —lo que dijo el origen— y entre el 14-ago y el 2-sep el origen le sumaba al
 * esperado múltiplos de los cobros de crédito. Medido: el corte 161 de Salud 3
 * (17-ago) pintaba **−$970.39** —cuatro veces los $242.60 de cobros— sobre un
 * corte que cuadró (+$0.01); el 270 (20-ago), −$499.50 sobre +$1.30.
 *
 * `sin-conteo` no es `cuadra`: un corte que no contó el efectivo no cuadró, no
 * se midió.
 */
export function cifraDeLaFranja(corte) {
    const { valor } = diferenciaDelCorte(corte);
    if (valor == null) return { valor: null, estado: 'sin-conteo' };
    if (Math.abs(valor) < 0.005) return { valor: 0, estado: 'cuadra' };
    return { valor, estado: valor > 0 ? 'sobra' : 'falta' };
}

/**
 * La diferencia que MANDA: la del corte.
 *
 * Regla del usuario (2026-08-14): «el corte de caja trae toda la info; para lo
 * que sirven los movimientos de caja es para validar ante una diferencia». Y la
 * medición le da la razón — la del ticket es la que cierra contra los
 * movimientos; la guardada cuenta mal los cobros de crédito. Es además la que
 * la sala viene leyendo hace años en el aviso de Telegram, que se calculaba así.
 *
 * Sin fecha de vencimiento y sin mirar el desfase: el ticket es una foto, no se
 * recalcula. Si no hubiera ticket se cae a la guardada, que es todo lo que
 * queda.
 */
export function diferenciaDelCorte(corte) {
    // `valor: null` y no 0: «no se contó» no es «cuadró». Un cero acá lo dejaba
    // listo para confirmar de un clic, que es peor que el faltante inventado.
    if (noContoEfectivo(corte)) {
        return { valor: null, fuente: 'sin-conteo', esperado: num(corte?.tk_total_caja) };
    }
    const c = contraste(corte);
    if (!c) {
        return { valor: num(corte?.diferencia_erp) ?? 0, fuente: 'guardada', esperado: num(corte?.esperado) };
    }
    /* ── EL TIQUETE SIEMPRE GANA, y está medido (2026-09-01) ──────────────
     *
     * Había una excepción: con `brecha = +1×` los cobros de crédito se usaba la
     * cifra del formulario, leyendo esa firma como «el tiquete sumó cobros del
     * DÍA a un corte hecho ANTES de que entraran». Se quitó, y con datos.
     *
     * **Sobre 485 cortes con todas las líneas del tiquete:**
     *
     *   la suma del tiquete cierra sola      485 / 485   (100%)
     *   el formulario coincide con ella      373
     *   el formulario se aparta              112         (23%)
     *
     * O sea: `subtotal − vales + cobros = total_caja` **nunca** falla, y el
     * `total_corte` del formulario falla en uno de cada cuatro cortes.
     *
     * Y la premisa de la excepción es falsa. Si el tiquete imprimiera el total
     * del DÍA, `tk_cobros_credito` sería igual en todos los cortes de una misma
     * jornada; **crece 40 veces sobre 371 pares consecutivos**, así que reporta
     * lo que YA entró. Un tiquete no puede adelantarse a un cobro que no ocurrió.
     *
     * El «testigo independiente» que sostenía la excepción —el aviso de Telegram
     * del 13-ago— se arma con el número del FORMULARIO, o sea el mismo origen
     * que decía tener razón. No era independiente: era circular.
     *
     * Lo destapó el corte 14378 de Salud 3: tiquete $1,146.46 (su propia suma),
     * contado $1,146.37 —**−$0.09**— y la excepción devolvió **+$66.01**, un
     * sobrante inexistente. Y el intento de arreglarla mirando si era el último
     * del día tampoco servía: un corte de media mañana con la misma firma habría
     * fallado igual. La pregunta del usuario fue exactamente ésa.
     *
     * Sin excepción no hay caso que distinguir: la cifra sale de la suma que
     * cierra siempre. */
    return { valor: c.difTicket, fuente: 'ticket', esperado: c.esperado };
}

/** Las formas de pago de un abono que SÍ entran al cajón. Sólo una, pero se
 *  escribe como conjunto porque la pregunta es «¿entró en efectivo?» y no
 *  «¿es transferencia?»: el día que aparezca una forma nueva, lo seguro es que
 *  NO sea efectivo hasta que alguien lo decida. */
const FORMAS_EN_EFECTIVO = new Set(['efectivo']);
/** Se exporta porque la pantalla necesita el MISMO criterio para decidir qué
 *  renglón marcar. Escrito dos veces, el día que se agregue una forma una de
 *  las dos copias se queda vieja y el número deja de coincidir con la lista. */
export const entroEnEfectivo = (a) => FORMAS_EN_EFECTIVO.has(String(a?.forma || '').trim().toLowerCase());

/**
 * A qué corte pertenece cada cobro de crédito — con la hora, no por deducción.
 *
 * ── Por qué existe ─────────────────────────────────────────────────────────
 * La línea «COBROS CREDITO» del comprobante es UN número del día, y el sistema
 * de la caja publica sus movimientos sin hora. Con eso, un corte que no cuadra
 * por esa línea no se puede investigar: sólo se puede suponer si el cobro entró
 * antes o después de contar el efectivo. Suponerlo ya costó caro — el corte
 * 14378 de Salud 3 marcó **+$66.01** de sobrante inexistente porque una regla
 * intentaba adivinar justamente eso.
 *
 * Desde que el abono se hace en el portal la hora es un dato. Acá se usa para
 * partir el día en los que ya habían entrado cuando se contó y los que no.
 *
 * ── Lo que esta cuenta NO puede afirmar ────────────────────────────────────
 * Son los cobros hechos DESDE EL PORTAL. Los que se cargan en la pantalla de la
 * caja no están, así que **`hasta < cobros` no es un hallazgo**: es la parte que
 * todavía no pasa por acá. Al revés sí lo es: registrar más de lo que el
 * comprobante cuenta significa que algo entró después de contar, o que el
 * comprobante no lo sumó.
 *
 * ── El efectivo, aparte ────────────────────────────────────────────────────
 * Un abono por transferencia, tarjeta o cheque no entra al cajón (regla del
 * usuario: «sólo entra en efectivo, los otros no, es como pago con tarjeta»).
 * Por eso `enCaja` —y no `hasta`— es lo que se compara contra el comprobante, y
 * `noEfectivo` queda como dato informativo: se cobró, pero no por la caja.
 *
 * ── Y el comprobante NO cuenta el efectivo del portal ──────────────────────
 * Acá decía lo contrario, escrito el 2026-09-02 por la mañana: «el origen ya
 * distingue, sólo el efectivo llega a la línea COBROS CREDITO y al efectivo
 * esperado; no hay nada que descontar». La medición que lo sostenía era
 * correcta —de los tres cobros de esa mañana en Salud 4, el de efectivo
 * aparecía como movimiento y los dos por transferencia no— pero la conclusión
 * no se seguía de ella: **aparecer en la lista de movimientos no es lo mismo
 * que entrar en el esperado**.
 *
 * Lo destapó el corte de las 13:00 de ese mismo día, con un cobro de $79.70 a
 * las 12:39 que hizo grande lo que con $8.55 no se notaba:
 *
 *     INGRESOS del comprobante        $  6.00   ← los seis de $1.00, y nada más
 *     movimientos «POR ABONO A CREDITO» $ 88.25   ← $8.55 + $79.70, en el cajón
 *     línea COBROS CREDITO             ausente
 *
 * O sea que los dos cobros en efectivo no estaban en ninguno de los dos
 * términos de `TOTAL CAJA = INGRESOS + VENTA − VALES + COBROS`. El portal
 * anunciaba **+$78.40 de sobrante** sobre un **faltante de $9.85**.
 *
 * Verificado sobre los 493 cortes capturados: `tk_ingresos` nunca incluye los
 * abonos (111 de 112 sala-días medidos), y donde la línea existe recoge
 * exactamente los movimientos de abono vivos (45 de 48). El único sala-día de
 * toda la historia donde queda efectivo sin contar es ése.
 *
 * La corrección vive en `contraste`, que le suma al esperado lo que el
 * comprobante dejó fuera. Acá sólo se informa.
 *
 * @param {object} corte   el corte, con `hora` y `tk_cobros_credito`
 * @param {Array}  abonos  los del día de esa sala, de `fetchAbonosDelDia`
 */
export function cobrosDeCredito(corte, abonos = []) {
    // Derivado de la suma del comprobante, no del renglón parseado: ver
    // `contraste`. Sin esto, un comprobante sin la línea daba `cobros: null` y
    // la reconciliación entera se apagaba justo en el caso que hay que mirar.
    const c = contraste(corte);
    const cobros = c ? c.cobros : num(corte?.tk_cobros_credito);
    const hora = String(corte?.hora || '');
    // Un abono anulado no entró: no cuenta ni antes ni después. Se deja fuera
    // acá y no en la consulta para poder listarlo si algún día hace falta.
    const vivos = (abonos || []).filter((a) => !a.anulado);

    const antes = [];
    const despues = [];
    for (const a of vivos) {
        // Las dos horas son de la misma zona y con el mismo formato `HH:MM:SS`,
        // así que comparar el texto ordena igual que comparar el reloj — y no
        // hay que fabricar dos `Date` para saber cuál vino primero.
        (String(a.hora || '') <= hora ? antes : despues).push(a);
    }

    const suma = (l) => redondear(l.reduce((s, a) => s + (num(a.monto) ?? 0), 0));
    const hasta = suma(antes);
    const enCaja = suma(antes.filter(entroEnEfectivo));

    return {
        antes,
        despues,
        // Todo lo cobrado hasta esta hora, entrara al cajón o no.
        hasta,
        // Lo que SÍ entró al cajón. Es lo único comparable contra el
        // comprobante — ver el bloque de arriba: el origen ya deja fuera lo que
        // no fue efectivo, así que compararlo contra `hasta` denunciaría una
        // brecha en cada corte donde alguien pagó por transferencia.
        enCaja,
        // Se cobró, pero no por la caja. Informativo: NO se descuenta de nada.
        noEfectivo: redondear(hasta - enCaja),
        cobros,
        // Lo que el comprobante dejó fuera y el portal le suma al esperado.
        sinContar: c?.sinContar ?? 0,
        // Lo que el comprobante cuenta y está en un corte anterior (con signo:
        // positivo se resta del esperado, negativo —un vale— se suma).
        deOtroCorte: c?.deOtroCorte ?? 0,
        // Positiva = el portal registró más efectivo del que el comprobante
        // contó (algo entró después de contar, o no se sumó).
        // Negativa = hay cobros que no pasaron por el portal (no es un defecto).
        brecha: cobros == null ? null : redondear(enCaja - cobros),
        cuadra: cobros != null && Math.abs(redondear(enCaja - cobros)) < CENTAVO,
    };
}

/**
 * Por qué la cifra que se muestra no es la que guardó el sistema — en palabras.
 *
 * Antes esto salía como «El sistema dice +$0.75; acá se usa −$53.90», que además
 * de incomprensible estaba al revés cuando la buena era la guardada: el texto
 * daba por hecho que siempre se usaba la del ticket. Ahora se arma desde
 * `diferenciaDelCorte`, que es quien decide, así que no puede contradecirla.
 *
 * Devuelve `null` cuando no hay nada que explicar, y `alerta` para distinguir
 * la nota al pie del aviso de verdad. NO devuelve un color: la vista decide
 * cómo pintarlo, y así el día que cambie la paleta no hay que tocar acá.
 */
export function notaDeCifra(corte) {
    const c = contraste(corte);
    if (!c) return null;

    /* Lo que el comprobante dejó fuera se explica solo: no es un aviso, es la
     * corrección. Va antes del `enDisputa` porque después de aplicarla las dos
     * cifras del origen ya NO coinciden por construcción, y sin esta nota la
     * pantalla diría «hay plata sin explicar» justamente sobre la plata que
     * acaba de explicar. */
    if (!c.enDisputa && c.sinContar >= 0.01) {
        return {
            alerta: false,
            titulo: 'Los cobros de crédito ya están sumados',
            /* La última frase es la que faltaba, y su ausencia costó una
             * consulta del usuario sobre el corte de las 14:18 de Salud 1 del
             * 5-sep: el cobro fue de $4.60 y el sobrante que quedó DESPUÉS de
             * corregir también, así que la nota se leyó como «el sobrante es
             * el cobro». No nombra la cifra a propósito — el encabezado muestra
             * el TRAMO y acá se conoce el ACUMULADO, que no siempre son el
             * mismo número (ver la nota de `porCobrosCredito` más abajo). Lo
             * único que hay que entender es que lo que se ve YA viene
             * corregido. */
            detalle: `Entraron ${formatMoney(c.sinContar)} en efectivo y están en la caja, así que se sumaron a lo que debía haber: ${formatMoney(c.esperado)}. La diferencia que se muestra ya los tiene en cuenta.`,
        };
    }

    /* Lo mismo con lo que se cobró en un corte anterior (2026-11-27): es la
     * corrección, no un aviso. Sin la nota, el esperado de la pantalla no
     * coincide con el del comprobante y nadie sabe por qué. */
    if (!c.enDisputa && Math.abs(c.deOtroCorte) >= 0.01) {
        const monto = formatMoney(Math.abs(c.deOtroCorte));
        return {
            alerta: false,
            titulo: 'Hay dinero que está en otro corte',
            detalle: c.deOtroCorte > 0
                ? `${monto} de lo anotado hoy se cobró en un corte anterior y está en su bolsa. Se restó de lo que debía haber: ${formatMoney(c.esperado)}.`
                : `Un vale de ${monto} se pagó con dinero de un corte anterior. Se sumó a lo que debía haber: ${formatMoney(c.esperado)}.`,
        };
    }

    if (!c.enDisputa) return null;
    /* Acá `contraste` existe (sin él se salió arriba), y con contraste
     * `diferenciaDelCorte` siempre contesta con la cifra del tiquete: la
     * excepción que devolvía la del formulario se quitó en v2.931.1. Por eso no
     * hay rama «se cortó antes de los cobros de crédito» — describía esa regla
     * y ya no se podía alcanzar. */
    const { valor } = diferenciaDelCorte(corte);
    const cobros = formatMoney(Math.abs(c.cobros ?? 0));

    // Ojo con lo que se nombra: `valor` es el ACUMULADO del día hasta este
    // corte, y el título del modal muestra el TRAMO. Llamar «la diferencia de
    // este corte» al acumulado ponía dos números distintos con el mismo rótulo
    // en la misma pantalla — el usuario lo leyó y no se entendía.
    if (c.porCobrosCredito) {
        const veces = Math.abs(c.vecesElCobro);
        return {
            alerta: false,
            titulo: 'Los cobros de crédito se contaron de más',
            detalle: `La otra cifra dice ${conSigno(c.difErp)} porque suma ${cobros} ${veces} ${veces === 1 ? 'vez' : 'veces'} de más. Fue un error al sumarlos. La cifra buena es ${conSigno(valor)}, la que dan las ventas y los movimientos del día.`,
        };
    }
    return {
        // La ÚNICA que cambia lo que hay que hacer: hay plata sin explicar y no
        // conviene firmar. Por eso es la única que la vista pinta como aviso.
        alerta: true,
        titulo: 'Revisa los movimientos del día',
        detalle: `Hay dos cifras (${conSigno(c.difErp)} y ${conSigno(c.difTicket)}) y ${formatMoney(Math.abs(c.brecha))} sin explicar. No des por bueno un faltante así.`,
    };
}

/**
 * El cierre del día (Z) desglosado por forma de pago.
 *
 * Su monto NO es efectivo: es **todo lo vendido**, con la tarjeta y el crédito
 * adentro. El detalle lo mostraba con los mismos rótulos que un corte de caja
 * —«Debía haber en caja», «Se contó»— y eso era literalmente falso: en La
 * Popular del 13-ago decía que se contaron $1,678.83 cuando en la caja hubo
 * $1,602.88. Lo levantó el usuario mirando la pantalla.
 *
 * ── EL DESGLOSE SALE DE LAS FACTURAS, NO DEL TIQUETE ───────────────────────
 * El tiquete Z lista al pie los pagos con tarjeta y las ventas al crédito, y
 * nada más. Derivar el efectivo como `total − tarjeta − crédito` funciona…
 * hasta que aparece una forma de pago que el tiquete no imprime.
 *
 * Y aparece. **Salud 2 del 13-ago cobró $2.20 por transferencia**: el desglose
 * derivado del tiquete decía $1,411.25 de efectivo cuando entraron $1,409.05.
 * Esos mismos $2.20 los había visto antes como «descuadre contra el último
 * corte» y los expliqué como ventas posteriores al conteo. No lo eran, y la
 * explicación cómoda tapó el dato — ver
 * `feedback_el_residuo_sin_explicar_delata_el_diagnostico`.
 *
 * Por eso el desglose sale de `sales_invoices.tipo_pago`, que es una fuente
 * INDEPENDIENTE del tiquete y trae TODAS las formas, incluidas las que el
 * tiquete no nombra. Verificado sobre el 13-ago en las 6 salas: el `efectivo`
 * coincide al centavo con el `VENTA` del último corte de cada sala, y la suma
 * de todas las formas con el total del Z.
 *
 * Ni la tarjeta ni el crédito entran a la caja: la tarjeta se cobra por el POS
 * y el crédito recién entra cuando el cliente paga, y ahí aparece como cobro de
 * crédito en un corte posterior. La transferencia tampoco.
 *
 * @param corte  el cierre (para el total y el respaldo del tiquete)
 * @param ventas filas de `get_ventas_por_forma_de_pago` de ESA sala y ese día
 */
export function desgloseDelCierre(corte, ventas = null) {
    const total = num(corte?.total_declarado) ?? 0;

    // Sin las facturas se cae al tiquete, que es lo único que había antes. Da
    // el mismo número salvo que ese día haya una forma que el tiquete no lista
    // —y entonces el efectivo sale de más—, así que el llamador avisa con
    // `derivado` que la cifra es la mejor disponible y no la medida.
    if (!ventas?.length) {
        const tarjeta = num(corte?.tk_tarjeta) ?? 0;
        const credito = num(corte?.tk_credito) ?? 0;
        return {
            total,
            efectivo: redondear(total - tarjeta - credito),
            formas: [
                { tipo: 'tarjeta', total: tarjeta },
                { tipo: 'credito', total: credito },
            ].filter((f) => Math.abs(f.total) >= 0.01),
            derivado: true,
        };
    }

    const suma = (t) => ventas
        .filter((v) => String(v.tipo_pago).toLowerCase() === t)
        .reduce((a, v) => a + (num(v.total) ?? 0), 0);

    // Todo lo que NO es efectivo, tal como venga: si mañana el origen agrega
    // una forma nueva, aparece sola en la lista en vez de desaparecer dentro
    // del efectivo. Es exactamente lo que falló con la transferencia.
    const formas = ventas
        .filter((v) => String(v.tipo_pago).toLowerCase() !== 'efectivo')
        .map((v) => ({ tipo: String(v.tipo_pago), total: redondear(num(v.total) ?? 0) }))
        .filter((f) => Math.abs(f.total) >= 0.01)
        .sort((a, b) => b.total - a.total);

    return {
        total: redondear(ventas.reduce((a, v) => a + (num(v.total) ?? 0), 0)) || total,
        efectivo: redondear(suma('efectivo')),
        formas,
        derivado: false,
    };
}

/**
 * Las formas de pago del día que el comprobante NO nombra.
 *
 * El tiquete imprime dos secciones y sólo dos —«PAGOS CON TARJETA» y «VENTAS AL
 * CREDITO»—, verificado en los 42 capturados. Todo lo demás cobra, entra al
 * total del cierre y **no aparece en ningún renglón del papel**.
 *
 * No es teórico: `transferencia` lleva 469 documentos y $19,685 en 15 meses, y
 * Salud 3 cobró $206.41 así en un solo día. `cheque` (3) y `bitcoin` (2) son
 * anecdóticos pero existen.
 *
 * Importa por dos cosas. Una, que quien busca el descuadre desde el papel no
 * puede saber que ese dinero existió. Y dos, el cheque: el formulario del corte
 * tiene su casilla y la diferencia se calcula como
 * `(efectivo + tarjeta + cheque) − esperado`, pero la venta con cheque NO está
 * en `VENTA` — así que anotarlo ahí produce un **sobrante igual al cheque**.
 * En los 30 cortes capturados esas casillas van en cero (el declarado nunca
 * incluye la tarjeta), pero no hay ningún cheque en la ventana para comprobarlo.
 */
export function formasFueraDelComprobante(ventas) {
    const ENELPAPEL = new Set(['efectivo', 'tarjeta', 'credito', 'crédito']);
    return (ventas || [])
        .filter((v) => !ENELPAPEL.has(String(v.tipo_pago).toLowerCase()))
        .map((v) => ({ tipo: String(v.tipo_pago), total: redondear(num(v.total) ?? 0) }))
        .filter((f) => Math.abs(f.total) >= 0.01)
        .sort((a, b) => b.total - a.total);
}

/**
 * Reparte un total entre `n` personas sin perder ni inventar centavos: el resto
 * se lo llevan las primeras.
 *
 * Vive acá y no en el componente porque es aritmética de dinero y hay que poder
 * probarla: dividir $1.25 entre dos da 0.63 y 0.62. Redondear cada parte por su
 * cuenta da dos de 0.63 —que suman 1.26— o dos de 0.62 —que suman 1.24—, y el
 * servidor rechaza el reparto que no cierra exacto. Un centavo de más es una
 * persona pagando lo que no debe.
 */
export function repartirEnPartes(total, n) {
    if (n <= 0) return [];
    const c = Math.abs(Math.round(Number(total || 0) * 100));
    const base = Math.floor(c / n);
    const resto = c - base * n;
    return Array.from({ length: n }, (_, i) => (base + (i < resto ? 1 : 0)) / 100);
}

/** 'ok' | 'sobra' | 'falta' — la forma, no sólo el color. */
export function severidad(monto) {
    const n = num(monto) ?? 0;
    if (Math.abs(n) < 0.01) return 'ok';
    return n < 0 ? 'falta' : 'sobra';
}

/**
 * LA REGLA de cuándo alcanza un clic: un corte que cuadra al centavo se
 * confirma de una; uno con diferencia abre el detalle y se firma después de
 * ver cuánto es, de dónde sale la cifra y qué revisar.
 *
 * Vive acá —una sola línea, un solo sitio— porque la aplican `TarjetaCorte` (el
 * módulo y la baldosa del Inicio) y la campana. Escrita en dos lados, el día
 * que se desincronice va a significar que desde una pantalla se puede dar por
 * bueno un faltante sin verlo.
 */
export const seConfirmaDeUnClic = (corte) => corte?.tramo != null
    && severidad(corte.tramo) === 'ok';

/**
 * Qué revisar cuando un tramo no cuadra.
 *
 * La primera pista es la más útil y la más barata: cuando la diferencia es un
 * múltiplo exacto de un movimiento que YA existe en el día, casi siempre es que
 * falta registrar otro igual. Salió sola de los datos del 13-ago en La Popular
 * —diferencia $13.80, con dos «POR ABONO A CREDITO» de $4.60 anotados: 3 × 4.60—
 * y es una hipótesis para confirmar en la sala, no un veredicto.
 *
 * ── Sin `tono`: el ORDEN es la jerarquía ───────────────────────────────────
 * Cada pista salía con su severidad y la pantalla la pintaba, así que un corte
 * con cuatro pistas mostraba cuatro cajas de color —rojo, ámbar, ámbar, azul—
 * que competían con la cifra y entre ellas. Ninguna es un veredicto: son
 * hipótesis para ir a mirar. Se devuelven ORDENADAS por cuán barato es
 * descartarlas y la vista las numera, que dice lo mismo sin gastar un color.
 * Reportado por el usuario (2026-08-14): «siento que hay demasiados colores».
 *
 * @param {object} corte      corte ya pasado por `conTramo`
 * @param {Array}  movimientos movimientos de caja de ESA sala en ese día
 * @param {Array}  invisibles  formas de pago que el comprobante no nombra
 */
export function sugerenciasDeCorte(corte, movimientos = [], invisibles = [], cobrosDelDia = null) {
    const out = [];

    // Antes que cualquier pista: si las dos fórmulas del origen no coinciden,
    // ninguna cifra de este corte sirve para señalar a nadie. Va primero
    // porque es la única sugerencia que cambia lo que se debe HACER.
    const tramo = corte?.tramo;
    if (tramo == null || Math.abs(tramo) < 0.01) return out;

    const objetivo = Math.abs(tramo);
    const falta = tramo < 0;

    // ── 0. Una forma de pago que el comprobante no nombra ───────────────────
    // Va PRIMERO porque es la única pista que no se puede encontrar mirando el
    // papel: el tiquete no imprime transferencias ni cheques, así que quien
    // busca el descuadre no sabe siquiera que ese cobro existió.
    //
    // Sólo para sobrantes, y eso es deliberado. Estas formas no entran a la
    // caja, así que confundirlas con efectivo hace que SOBRE dinero declarado,
    // nunca que falte. Ofrecerla ante un faltante mandaría a buscar donde no es.
    if (!falta) {
        for (const f of invisibles) {
            if (Math.abs(Math.abs(f.total) - objetivo) > CENTAVO) continue;
            out.push({
                titulo: `El sobrante es igual a ${formatMoney(Math.abs(f.total))} de ${f.tipo}`,
                detalle: `Ese cobro no pasa por la caja. Si se contó como efectivo en el corte, ahí está el sobrante.`,
            });
        }
    }

    // ── 0-bis. NO hay pista por los cobros de crédito del portal ────────────
    // Acá vivió una, escrita el 2-sep: «el faltante es igual a $X de cobros que
    // no entraron en efectivo». La hipótesis era que el comprobante contaba
    // como efectivo un cobro por transferencia, y eso sigue siendo falso: el
    // comprobante no cuenta NINGÚN cobro del portal, ni el de transferencia ni
    // el de efectivo.
    //
    // Y por eso tampoco hace falta una pista para el de efectivo: no es algo
    // que haya que ir a mirar a la caja, es un término que le faltaba al
    // esperado, y `contraste` se lo suma. Una pista sobre algo ya corregido le
    // quita el turno a las que sí mandan a buscar.
    //
    // Se deja escrito y no se borra en silencio: la pista es plausible, alguien
    // la va a volver a proponer, y lo que la descarta es una medición. El
    // detalle está en `cobrosDeCredito`.

    // ── 1. ¿La diferencia es N veces un movimiento conocido? ────────────────
    const porMonto = new Map();
    for (const m of movimientos) {
        const v = Math.abs(num(m.monto) ?? 0);
        // Debajo de $1 el múltiplo deja de ser señal: con centavos cualquier
        // cifra "calza" con algo y la pista se vuelve ruido.
        if (v < 1) continue;
        const clave = v.toFixed(2);
        const y = porMonto.get(clave);
        if (y) { y.veces += 1; } else { porMonto.set(clave, { monto: v, veces: 1, concepto: m.concepto }); }
    }

    const multiplos = [];
    for (const { monto, veces, concepto } of porMonto.values()) {
        const n = objetivo / monto;
        const entero = Math.round(n);
        if (entero < 1 || entero > 6) continue;
        /* La tolerancia va en DÓLARES, no en la razón. Con `|n − entero|` el
         * margen crece con la cifra: sobre $319.10, medio centésimo de razón
         * son **40 centavos**, y así el corte de las 13:09 de Salud 4 ofrecía
         * «la diferencia es 4 × $79.70» cuando 4 × 79.70 = $318.80. Mandaba a
         * buscar un movimiento que no existe, y el número ni siquiera cerraba
         * — una pista que no suma es peor que ninguna: se va a mirar, no se
         * encuentra, y la próxima ya no se lee. */
        if (Math.abs(objetivo - entero * monto) > CENTAVO) continue;
        multiplos.push({ monto, veces, concepto, entero });
    }
    // 1× primero (coincidencia exacta con un movimiento) y, a igual cantidad de
    // veces, el monto más grande: es el que menos se repite por casualidad.
    multiplos.sort((a, b) => a.entero - b.entero || b.monto - a.monto);

    for (const m of multiplos.slice(0, 2)) {
        const concepto = m.concepto || 'sin concepto';
        out.push({
            // El título dice qué HACER y el detalle por qué. En el múltiplo el
            // concepto entra en el título —es lo que hay que ir a buscar— pero
            // recortado: hay conceptos largos y ahí el título se parte en tres
            // renglones y tapa la acción.
            titulo: m.entero === 1
                ? `Revisa el movimiento de ${formatMoney(m.monto)}`
                : `Busca otro «${corto(concepto)}» de ${formatMoney(m.monto)} sin anotar`,
            detalle: m.entero === 1
                ? `«${concepto}» es justo la diferencia. Si está anotado de más o de menos, cuadra.`
                : `La diferencia es ${m.entero} × ${formatMoney(m.monto)}, y hoy hay ${m.veces === 1 ? 'uno' : m.veces}. Con uno más, cuadra.`,
        });
    }

    // ── 2. La tarjeta, que es el número que se teclea ───────────────────────
    const tarjeta = num(corte.tk_tarjeta);
    if (tarjeta != null && tarjeta > 0) {
        out.push({
            titulo: 'Suma los vouchers de tarjeta',
            detalle: `Se anotaron ${formatMoney(tarjeta)}. Si los vouchers suman menos, ahí está el faltante.`,
        });
    }

    // ── 3. Vales: la salida de dinero que deja papel ────────────────────────
    const salidas = movimientos.filter((m) => m.tipo === 'SALIDA');
    if (salidas.length) {
        const total = salidas.reduce((a, m) => a + (num(m.monto) ?? 0), 0);
        out.push({
            titulo: salidas.length === 1
                ? `Busca el vale por ${formatMoney(total)}`
                : `Busca los ${salidas.length} vales por ${formatMoney(total)}`,
            detalle: 'Un vale sin su papel en la caja se ve igual que un faltante.',
        });
    }

    // ── 4. Cobros de crédito: entra efectivo sin documento de venta ─────────
    // Se calla cuando el detalle ya los explica: si TODOS se cobraron desde el
    // portal, en efectivo, y suman lo mismo que el comprobante, no queda nada
    // que ir a revisar — y una pista que manda a mirar algo ya resuelto le
    // quita el turno a las que sí valen. Antes se ofrecía siempre, porque hasta
    // ahora esa línea era un número sin detrás.
    // `noEfectivo` NO entra en la condición: el comprobante tampoco lo cuenta
    // (medido, ver `cobrosDeCredito`), así que un cobro por transferencia no
    // deja nada sin explicar. Lo que importa es que el efectivo cuadre y que no
    // haya entrado ninguno después de contar.
    const yaExplicados = !!cobrosDelDia?.cuadra && cobrosDelDia.despues.length === 0;
    const cobros = num(corte.tk_cobros_credito);
    if (cobros != null && cobros > 0 && !yaExplicados) {
        out.push({
            titulo: `Revisa los ${formatMoney(cobros)} de cobros de crédito`,
            detalle: 'Es dinero que entra sin venta. Si no llegó a la caja, falta.',
        });
    }

    // ── 5. Ingresos varios (recibos que se cobran en el mostrador) ──────────
    const entradas = movimientos.filter((m) => m.tipo === 'ENTRADA');
    if (falta && entradas.length >= 5) {
        const total = entradas.reduce((a, m) => a + (num(m.monto) ?? 0), 0);
        out.push({
            titulo: `Revisa los ${entradas.length} ingresos de caja por ${formatMoney(total)}`,
            detalle: 'Un recibo cobrado y no anotado se ve igual que un faltante.',
        });
    }

    // ── 6. Devoluciones y retención, cuando existen ─────────────────────────
    const devol = num(corte.tk_devoluciones);
    if (devol != null && devol > 0) {
        out.push({
            titulo: `Revisa las devoluciones por ${formatMoney(devol)}`,
            detalle: 'Ese dinero tuvo que salir de esta caja y quedar documentado.',
        });
    }

    return out;
}

/**
 * La cuenta del corte recién hecho, resuelta por el MISMO juez que la tabla.
 *
 * `hacer-corte-caja` devuelve las dos cuentas sin elegir: la del formulario del
 * origen —que arrastra su defecto conocido, sumar los cobros de crédito un
 * número entero de veces de más— y las piezas del tiquete. Quién gana lo decide
 * `diferenciaDelCorte`, que es la función con la que se lee la tabla de cortes
 * desde el 13-ago, se contrastó contra un testigo independiente (el aviso de
 * sala) y conoce el único caso en que la buena es la del formulario: un corte
 * hecho ANTES de que entraran los cobros del día, donde el tiquete suma uno que
 * a esa hora no existía.
 *
 * Va en el portal y no en la edge function por eso mismo: el corte recién
 * hecho no puede contarse distinto que el mismo corte mirado mañana en la
 * tabla. Dos jueces para la misma pregunta es cómo se llega a dos números.
 *
 * Y vive en ESTE archivo, pegada a `contraste`, no en la vista que la usa. La
 * traducción «respuesta de la edge function → fila de `cortes_caja`» es la
 * mitad frágil del asunto: estuvo en `MiCajaView` y se quedó con cinco de las
 * ocho columnas que el juez lee, así que el juez era el mismo y las piezas no.
 * Al agregar una columna a `contraste`, se agrega acá — a dos funciones de
 * distancia, no a dos archivos.
 *
 * Sin tiquete no hay qué comparar y queda la del formulario, que es todo lo que
 * hay — el papel lo declara.
 */
export function conLaCuentaBuena(r) {
    if (!r?.ok || !r?.tiquete?.total_caja) return r;
    /* La forma que espera el canónico: es una fila de `cortes_caja`.
     *
     * ⚠️ **Van TODAS las columnas que el canónico lee, no las que parecen
     * bastar.** Faltaban tres —`tk_subtotal`, `tk_vales` y
     * `cobros_portal_efectivo`— y el modo de falla no fue un error: `contraste`
     * las leyó como ausentes, dio por cero el efectivo de cobros de crédito que
     * el comprobante no cuenta, y el papel salió con la cuenta SIN corregir.
     * Medido en el corte 14399 de Salud 4 (2-sep): el papel imprimió **+$88.40**
     * y la tarjeta —ya con la fila sellada por el trigger— decía **+$0.15**.
     * Dos números para el mismo corte, y el equivocado es el que queda en papel.
     *
     * O sea que «el mismo juez» no alcanza si no se le dan las mismas piezas.
     * Al agregar una columna a `contraste`, agregarla también acá. */
    const comoCorte = {
        total_declarado: r.contado,
        esperado: r.esperado,
        diferencia_erp: r.diferencia,
        tk_total_caja: r.tiquete.total_caja,
        tk_subtotal: r.tiquete.subtotal,
        tk_vales: r.tiquete.vales,
        tk_cobros_credito: r.tiquete.cobros_credito,
        cobros_portal_efectivo: r.cobros_portal_efectivo,
        efectivo_otro_corte: r.efectivo_otro_corte,
    };
    const d = diferenciaDelCorte(comoCorte);
    return {
        ...r,
        esperado: d.esperado, diferencia: d.valor, fuente: d.fuente,
        // Por qué este número y no el que guardó el sistema. `null` cuando no
        // hay nada que explicar, y entonces el papel no dice nada.
        nota: notaDeCifra(comoCorte),
        segun_el_sistema: { esperado: r.esperado, diferencia: r.diferencia },
    };
}

/**
 * El camino de vuelta: una FILA de `cortes_caja` con la forma que espera el
 * papel del corte (`construirComprobanteDeCorte`).
 *
 * ── Por qué hace falta ─────────────────────────────────────────────────────
 * El papel del corte se armaba con la respuesta de `hacer-corte-caja`, que vive
 * en la memoria de la pestaña que apretó «Hacer corte». O sea que sólo Mi caja
 * podía imprimirlo, y sólo en esa sesión — pero un corte se CONFIRMA desde
 * cuatro pantallas, y la etiqueta de la bolsa ya salía en las cuatro.
 *
 * Medido en La Popular el 4-sep (corte 14467): se confirmó desde el módulo, la
 * etiqueta salió y el comprobante no. Lo apretaron TRES veces —12:59, 13:00 y
 * 13:09— y lo único que se gastó fueron tres etiquetas: `bolsas.etiqueta_version`
 * quedó en 3. Regla del usuario (4-sep): «corte confirmado significa papel de
 * corte también, así que debe imprimir ambos en ambos casos».
 *
 * ── Por qué las líneas salen de las COLUMNAS y las formas del TEXTO ────────
 * No es una preferencia: es lo que cada dato permite.
 *
 * Las ocho líneas de la cuenta ya están parseadas en la fila, una por columna,
 * y `sync-cortes-caja` las saca del MISMO texto con las mismas expresiones que
 * `hacer-corte-caja`. Reproducir acá esa lectura sería un tercer parser de lo
 * mismo. Comprobado sobre los **557 cortes tipo C con tiquete guardado**: la
 * columna está en `null` exactamente cuando el tiquete no trae la línea — 0
 * discrepancias en las ocho, y también en `caja_erp`.
 *
 * Las formas que no pasan por la caja NO se pueden reconstruir así, y el motivo
 * es justo el defecto que el portal ya pagó: la fila tiene `tk_tarjeta` y
 * `tk_credito`, dos columnas fijas, y armar el papel con ellas volvería a
 * escribir a mano la lista de formas — una que el origen empiece a imprimir
 * mañana no saldría como cero, desaparecería. Así que se leen del texto COMO
 * VENGAN, con el mismo recorrido de bloques de `leerTiquete`.
 *
 * El corte del texto —lo que viene DESPUÉS de la línea DIFERENCIA, o de EXACTO
 * cuando cuadró— se verificó antes de confiar en él: de los 557 tipo C, **557
 * traen una de las dos anclas**. Los 127 que no la traen son Z y X, que no
 * cuentan efectivo y no se confirman nunca (0 confirmados).
 *
 * ── Lo que este camino NO puede saber ──────────────────────────────────────
 * El bloque del vale. `hacer-corte-caja` devuelve el vale que acaba de escribir
 * y la fila no guarda a qué corte terminó perteneciendo, así que el papel armado
 * desde la fila no lleva esa nota. No cambia ninguna cifra —el dinero ya está en
 * la línea «(-) Vales» de la cuenta—: es la explicación de cómo llegó ahí.
 *
 * Y `cobros_portal_efectivo` viaja como venga, sin `?? 0`: en la fila la columna
 * es NOT NULL con default 0 —la sella un trigger— así que un cero de ahí es un
 * cero medido y no un dato que no se pudo leer. Taparlo con un operador de dos
 * caracteres es lo que convierte un «no sé» en un «no hubo».
 */
export function resultadoDeLaFila(corte) {
    if (!corte) return null;
    const d = diferenciaDelCorte(corte);

    /* Las líneas, en el orden del tiquete y con los rótulos del papel. Una
     * línea en `null` no viene en el tiquete y una en cero no dice nada — salvo
     * la venta, que en cero SÍ informa: es la caja que no vendió. Es la misma
     * regla de `agregar()` en `hacer-corte-caja`, dicha sobre las columnas. */
    const lineas = [];
    const agregar = (rotulo, valor, siCero = false) => {
        const v = num(valor);
        if (v === null || (v === 0 && !siCero)) return;
        lineas.push({ rotulo, monto: v });
    };
    agregar('Saldo inicial', corte.tk_saldo_inicial);
    agregar('Saldo caja chica', corte.tk_saldo_caja_chica);
    agregar('(+) Ingresos', corte.tk_ingresos);
    agregar('(+) Venta', corte.tk_venta, true);
    agregar('(-) Vales', corte.tk_vales);
    agregar('(+) Cobros credito', corte.tk_cobros_credito);
    agregar('(-) Retencion', corte.tk_retencion);
    agregar('(-) Devoluciones', corte.tk_devoluciones);

    return {
        ok: true,
        id_corte: corte.erp_corte_id,
        contado: num(corte.total_declarado),
        esperado: d.esperado,
        diferencia: d.valor,
        fuente: d.fuente,
        cobros_portal_efectivo: num(corte.cobros_portal_efectivo),
        // Sin la columna en la consulta queda `undefined` (no se pidió), que no es
        // `null` (no se pudo leer): el papel sólo avisa del segundo.
        efectivo_otro_corte: corte.efectivo_otro_corte === undefined ? undefined : num(corte.efectivo_otro_corte),
        tiquete: {
            empleado: corte.empleado_texto || null,
            caja: corte.caja_erp ?? null,
            turno: corte.turno ?? null,
            total_caja: num(corte.tk_total_caja),
            subtotal: num(corte.tk_subtotal),
            vales: num(corte.tk_vales),
            cobros_credito: num(corte.tk_cobros_credito),
            lineas,
            formas: formasDelTiquete(corte.ticket),
        },
    };
}

/**
 * Las formas de pago que el tiquete lista al final, COMO VENGAN.
 *
 * Traducción literal del recorrido de `leerTiquete` (`hacer-corte-caja`), que es
 * el que viene armando este bloque para todos los cortes hechos desde el portal.
 * La forma del papel es: después de la línea DIFERENCIA vienen bloques, y cada
 * uno es un encabezado sin número, sus renglones de detalle, y un `TOTAL <monto>`
 * que lo cierra. Del detalle no se toma nada: el origen lista transacción por
 * transacción y cada renglón dice «COF» y un monto — el mismo rótulo repetido.
 *
 * Cambiar una de las dos exige cambiar la otra: son la misma lectura del mismo
 * papel, y el día que diverjan el comprobante del corte recién hecho y el del
 * mismo corte confirmado desde el módulo dejarían de ser el mismo documento.
 */
export function formasDelTiquete(texto) {
    const t = String(texto || '');
    const cola = t.split(/DIFERENCIA\s*\$:[^\n]*\n/i)[1]
        ?? t.split(/EXACTO[^\n]*\n/i)[1] ?? '';
    const formas = [];
    let titulo = null;
    for (const cruda of cola.split('\n')) {
        const l = cruda.trim();
        if (!l) continue;
        const total = l.match(/^TOTAL\s+([\d.,-]+)$/i);
        if (total && titulo) {
            const n = Number(total[1].replace(/,/g, ''));
            if (Number.isFinite(n) && n !== 0) {
                // Como viene, sólo con la primera en mayúscula: el rótulo es del
                // origen y traducirlo acá sería una segunda lista que mantener.
                formas.push({
                    rotulo: titulo.charAt(0) + titulo.slice(1).toLowerCase(),
                    monto: n,
                });
            }
            titulo = null;
        } else if (!/\d/.test(l)) {
            titulo = l;               // encabezado de bloque: no trae número
        }
    }
    return formas;
}
