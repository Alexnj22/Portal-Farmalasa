import { QUIEN_RESUELVE } from '../constants/solicitudModulos';
import { hora12 } from './hora';
import { fechaTexto } from './fecha';
import { loQueNoSalio } from './trasladoTexto';
import { shortEmployeeName } from './nameUtils';
import { formatMoney } from './formatNumber';

// Cómo se lee una solicitud que MUEVE PRODUCTO: carga, descarte y traslado.
//
// Aparte del componente porque son funciones puras y ese archivo exporta
// componentes: mezclarlos rompe el fast refresh de Vite. Mismo reparto que
// `utils/trasladoTexto.js`, que es el hermano mayor de este archivo.
//
// ── Por qué existe ─────────────────────────────────────────────────────────
// Hasta el 2026-08-10 la Bandeja de Aprobaciones no tenía UN SOLO bloque para
// estos tres tipos. La solicitud llegaba con el producto, la cantidad, la
// existencia, el lote, el motivo con nombre y hasta las fotos guardadas — y lo
// único que se pintaba era el texto libre. Quien aprobaba un descarte veía
// «inyectorio» y nada más, así que decidía a ciegas sobre existencias que no se
// pueden devolver con un clic.

/** Los tres tipos que sacan o meten producto de verdad. */
export const TIPOS_MOVIMIENTO = new Set([
    'INVENTORY_LOAD_REQUEST',
    'INVENTORY_DISCARD_REQUEST',
    'INVENTORY_TRANSFER_REQUEST',
]);

export const esMovimiento = (type) => TIPOS_MOVIMIENTO.has(type);

/** Las líneas del movimiento. Nunca devuelve algo que no sea un array. */
export const lineasDe = (meta) => (Array.isArray(meta?.items) ? meta.items : []);

/**
 * ¿La metadata trae el despacho de un traslado? Entonces las líneas se leen
 * como lo que SALIÓ («No salió», «Salieron 2 de 5»), no como lo que entró.
 */
export const esDespachoDeTraslado = (meta) =>
    Array.isArray(meta?.erp_traslado?.detalle) && meta.erp_traslado.detalle.length > 0;

/**
 * Las líneas que el aprobador dejó afuera, por índice.
 *
 * Se guarda el ÍNDICE dentro de `items` y no una copia de la línea: la línea ya
 * está ahí y duplicarla es garantizar que las dos copias se separen. El motivo
 * viaja al lado porque es lo único que la línea original no puede tener.
 */
export const rechazadasDe = (meta) => {
    const lista = Array.isArray(meta?.lineas_rechazadas) ? meta.lineas_rechazadas : [];
    // Un traslado no escribe `lineas_rechazadas`: lo que no salió se lee del
    // despacho (`erp_traslado.detalle`). Sin esto la solicitud de un despacho
    // incompleto listaba los cinco productos sin decir cuáles no viajaron.
    if (lista.length === 0 && esDespachoDeTraslado(meta)) {
        const motivo = String(meta?.erp_traslado?.parcial?.motivo ?? '').trim() || 'Sin motivo';
        return new Map(loQueNoSalio(meta).filter(r => r.salio === 0).map(r => [r.idx, motivo]));
    }
    return new Map(lista
        .filter(r => Number.isInteger(r?.i))
        .map(r => [r.i, String(r.motivo ?? '').trim() || 'Sin motivo']));
};

/**
 * Las líneas que entraron con MENOS cantidad de la pedida, por índice → cuánto
 * entró.
 *
 * Es la otra mitad de la decisión por línea: no alcanza con quitar renglones
 * enteros, porque lo normal es que de las 4 unidades pedidas entren 2. Quitar la
 * línea completa por no poder ajustar la cantidad obligaba a rechazar y pedir de
 * nuevo — que es justo lo que esto viene a evitar.
 */
export const ajustadasDe = (meta) => {
    const lista = Array.isArray(meta?.lineas_ajustadas) ? meta.lineas_ajustadas : [];
    if (lista.length === 0 && esDespachoDeTraslado(meta)) {
        return new Map(loQueNoSalio(meta).filter(r => r.salio > 0).map(r => [r.idx, r.salio]));
    }
    return new Map(lista
        .filter(a => Number.isInteger(a?.i) && Number.isFinite(Number(a?.aplicada)))
        .map(a => [a.i, Number(a.aplicada)]));
};

/**
 * Una aprobación PARCIAL — entró parte y el resto quedó rechazado con su motivo.
 *
 * No es un quinto estado: `approval_requests.status` sólo admite cuatro y
 * agregarle uno obligaría a revisar cada consumidor que hoy hace `=== 'APPROVED'`
 * (la Bandeja, Mis Solicitudes, la baldosa del tablero, las tres pestañas de
 * Traslados). La solicitud SÍ quedó aprobada y cerrada; lo parcial es un matiz
 * de esa aprobación y por eso vive en su metadata.
 */
export const esParcial = (req) =>
    req?.status === 'APPROVED'
    && (rechazadasDe(req?.metadata).size > 0 || ajustadasDe(req?.metadata).size > 0);

/** Cuántas unidades suman las líneas dadas. */
export const unidadesDe = (items) =>
    items.reduce((t, i) => t + (Number(i?.cantidad) || 0), 0);

const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;

/**
 * Lo que se pide, en una línea. Con un solo producto entra el nombre —que es el
 * caso normal— y con varios se dice cuántos, para no cortar tres nombres a la
 * mitad.
 */
export function resumenMovimiento(meta) {
    const items = lineasDe(meta);
    if (items.length === 0) return 'Sin detalle';
    if (items.length === 1) {
        const i = items[0];
        return `${i.cantidad} ${i.presentacion_tipo ?? 'u'} · ${i.descripcion ?? `#${i.erp_product_id}`}`;
    }
    const unidades = Number(meta?.total_unidades) || unidadesDe(items);
    return `${plural(items.length, 'producto', 'productos')} · ${plural(unidades, 'unidad', 'unidades')}`;
}

/**
 * El encabezado del movimiento: por qué y dónde.
 *
 * `motivo_label` es el rótulo legible («Enfermería — inyecciones») y `motivo` el
 * código con el que se agrupa. Se muestra el rótulo y se cae al código sólo si
 * el rótulo no está, que es lo que pasa con las solicitudes viejas.
 */
export function contextoMovimiento(meta) {
    return {
        motivo:  meta?.motivo_label || meta?.motivo || meta?.subtipo || null,
        sala:    meta?.branch_name || null,
        origen:  meta?.origen_branch_name || null,
        unidades: Number(meta?.total_unidades) || unidadesDe(lineasDe(meta)),
    };
}

/** El texto sobre el que se busca una solicitud de movimiento. */
export function textoBuscableMovimiento(req) {
    const m = req?.metadata ?? {};
    return [
        ...lineasDe(m).map(i => i.descripcion ?? ''),
        m.branch_name ?? '', m.origen_branch_name ?? '',
        m.motivo_label ?? '', m.subtipo ?? '', req?.note ?? '',
    ].join(' ');
}

/* ── Fechas, para las tres pantallas de solicitudes ───────────────────────── */
// Viven acá y no junto a la tarjeta porque son puras: un archivo que exporta
// componentes Y funciones rompe el fast refresh de Vite, que es la misma razón
// por la que este archivo existe.
export const fmtDiaMes = (iso) => !iso ? '—'
    : fechaTexto(iso, { day: '2-digit', month: 'short' });

const tramo = (desde, hasta) => `${fmtDiaMes(desde)}${hasta && hasta !== desde ? ` – ${fmtDiaMes(hasta)}` : ''}`;

/**
 * Lo que distingue una solicitud PERSONAL de otra, en una línea: qué días, con
 * quién o cuánto. La misma en la tarjeta del portal y en la de la app.
 * `miId`: a la otra persona del cambio de turno no se le repite su nombre.
 */
export function resumenDePersonal(req, miId = null) {
    const m = typeof req?.metadata === 'object' && req.metadata ? req.metadata : {};
    switch (req?.type) {
        case 'VACATION': return m.startDate ? tramo(m.startDate, m.endDate) : '';
        case 'VACATION_CHANGE': return m.requested_start ? `Pide del ${tramo(m.requested_start, m.requested_end)}` : '';
        case 'DISABILITY': {
            if (!m.startDate) return '';
            const dias = Number(m.days) || (m.endDate
                ? Math.max(1, Math.round((Date.parse(`${m.endDate}T00:00:00`) - Date.parse(`${m.startDate}T00:00:00`)) / 86400000) + 1) : 0);
            return `${tramo(m.startDate, m.endDate)}${dias ? ` · ${dias} día${dias === 1 ? '' : 's'}` : ''}`;
        }
        case 'PERMIT': {
            const dias = [...(m.permissionDates || [])].sort();
            if (!dias.length) return '';
            return dias.length <= 3 ? dias.map(fmtDiaMes).join(', ') : `${dias.length} días, desde ${fmtDiaMes(dias[0])}`;
        }
        case 'SHIFT_CHANGE': {
            const conOtra = m.targetEmployeeName && !(miId && String(m.targetEmployeeId) === String(miId));
            return [conOtra && `Con ${shortEmployeeName({ name: m.targetEmployeeName })}`, m.date && fmtDiaMes(m.date)].filter(Boolean).join(' · ');
        }
        case 'ADVANCE': return m.amount ? formatMoney(Number(m.amount)) : '';
        case 'OVERTIME': return [m.date && fmtDiaMes(m.date), m.hours && `${m.hours} h`].filter(Boolean).join(' · ');
        case 'CERTIFICATE': return ({ LABORAL: 'Laboral', SALARIO: 'Salario', BANCARIA: 'Bancaria' })[m.certificateType] || m.certificateType || '';
        default: return '';
    }
}

export const fmtDateFull = (iso) => !iso ? '—'
    : fechaTexto(iso, { day: '2-digit', month: 'short', year: 'numeric' });

/* ── La hora ──────────────────────────────────────────────────────────────
 *
 * Faltaba en las tres pantallas, y es la mitad del dato: una solicitud de
 * descarte de las 8 de la mañana y una de las 9 de la noche no se leen igual, y
 * «11 ago 2026» en las dos las hacía indistinguibles. La base la guarda desde
 * siempre (`created_at` es timestamptz); nadie la mostraba.
 */
export const fmtHora = (iso) => !iso ? '' : hora12(iso);

export const fmtFechaHora = (iso) => !iso ? '—' : `${fmtDateFull(iso)}, ${fmtHora(iso)}`;

/**
 * «hace 5 min» / «hace 3 h» / «hace 2 d».
 *
 * `ahora` es OBLIGATORIO y no un `Date.now()` por defecto: leer el reloj durante
 * el render es una llamada impura que el compilador de React rechaza, y además
 * congelaría el valor hasta el siguiente re-render. Quien la llama lo saca de
 * `useNowTick`, que es el que hace latir el número.
 */
export const desdeHace = (iso, ahora) => {
    if (!iso || !ahora) return '';
    const ms = ahora - new Date(iso).getTime();
    if (!Number.isFinite(ms)) return '';
    const min = Math.floor(ms / 60000);
    if (min < 1)  return 'recién';
    if (min < 60) return `hace ${min} min`;
    const horas = Math.floor(min / 60);
    if (horas < 24) return `hace ${horas} h`;
    const dias = Math.floor(horas / 24);
    if (dias < 30) return `hace ${dias} ${dias === 1 ? 'día' : 'días'}`;
    const meses = Math.floor(dias / 30);
    return `hace ${meses} ${meses === 1 ? 'mes' : 'meses'}`;
};

/**
 * Cuánto tardó en resolverse, para ponerlo al lado de la hora de la decisión.
 *
 * «tardó 17 h» y no «en 17 h»: al lado del «hace 17 h» de quien pidió, «en 17 h»
 * se leía como una hora FUTURA —reportado el 29-oct-2026 sobre un traslado
 * despachado esa misma mañana: «no entiendo»—.
 */
export const cuantoTardo = (desde, hasta) => {
    if (!desde || !hasta) return '';
    const ms = new Date(hasta).getTime() - new Date(desde).getTime();
    if (!Number.isFinite(ms) || ms < 0) return '';
    const min = Math.floor(ms / 60000);
    if (min < 1)  return 'al momento';
    if (min < 60) return `tardó ${min} min`;
    const horas = Math.floor(min / 60);
    if (horas < 24) return `tardó ${horas} h`;
    const dias = Math.floor(horas / 24);
    return `tardó ${dias} ${dias === 1 ? 'día' : 'días'}`;
};

/* ── Quién es quién ────────────────────────────────────────────────────────
 *
 * Las dos personas de una solicitud llegan de dos fuentes que no siempre traen
 * lo mismo: `fetchRequests` las hidrata con foto y cargo, pero la campana abre
 * el detalle desde una lectura suelta que sólo tiene los ids. Por eso se cae al
 * maestro de personal antes de rendirse — y por eso esto está escrito UNA vez.
 */
export const personasDe = (req, empleadosPorId) => {
    const buscar = (obj, id) => {
        const delMaestro = id ? empleadosPorId?.get(String(id)) : null;
        // El maestro gana cuando el objeto de la solicitud no trae foto: son la
        // misma persona y ahí está la cara.
        if (delMaestro && (!obj || (!obj.photo && !obj.photo_url))) return delMaestro;
        return obj ?? delMaestro ?? null;
    };
    return {
        solicitante: buscar(req?.employee, req?.employee_id ?? req?.employee?.id),
        aprobador:   buscar(req?.approver, req?.approver_id ?? req?.approver?.id),
    };
};

/**
 * La SALA que tiene que contestar un traslado pendiente — o `null`.
 *
 * Un traslado no lo espera una persona: lo espera la sala que tiene el
 * producto. Desde v2.656.7 lo confirma cualquiera de esa sala que tenga el
 * permiso, así que el nombre que se mostraba —`approver_id`, el primero de la
 * lista de destinatarios— era uno cualquiera de varios y hacía creer que sólo
 * esa persona podía. Fue literalmente lo que se reportó mirando la tarjeta.
 *
 * `origen_branch_id` es la sala que ENTREGA y `branch_id` la que pidió; la que
 * espera es la primera. El nombre viene guardado en el metadata desde que se
 * creó la solicitud, así que no hace falta cruzar contra el padrón de salas.
 *
 * Sólo mientras está PENDIENTE. Una vez decidida, `approver_id` deja de ser un
 * destinatario y pasa a ser quien realmente la resolvió —lo firma el trigger
 * `firmar_quien_decide` con `auth_employee_id()`, en la base y no en el
 * navegador— y ahí el nombre y la cara son el dato. Los rechazos anteriores al
 * 2026-08-26 conservan el primer destinatario: nadie guardó al actor.
 */
export const salaQueEspera = (req) => {
    if (req?.type !== 'INVENTORY_TRANSFER_REQUEST' || req?.status !== 'PENDING') return null;
    const meta = (typeof req.metadata === 'object' && req.metadata) ? req.metadata : {};
    return meta.origen_branch_name?.trim() || null;
};

/**
 * El ÁREA que decide una solicitud pendiente — o `null` si va un nombre.
 *
 * `approver_id` es el primer destinatario del AVISO, no el dueño de la
 * decisión: la resuelve cualquiera que tenga el permiso del módulo. Pintarlo
 * con su cara se lee como que hay que esperar a esa persona —y si está de
 * vacaciones, como que no hay a quién recurrir—. Fue lo que se reportó dos
 * veces: «¿por qué dice que espera a Carlos Renderos?» (3-sep, las del dinero)
 * y «si varios tienen activado confirmar este tipo de solicitud, ¿por qué
 * siempre dice Edwin?» (4-sep, anulación de factura).
 *
 * Se nombra el área **sólo cuando hay más de uno**: con un solo aprobador,
 * nombrarlo es el dato útil, se sabe a quién ir a buscar. El número lo escribe
 * el trigger que los busca (`metadata.aprobadores_n`) porque el navegador no
 * puede contarlos — `puede_aprobar_modulo` mira permisos que esta pantalla no
 * lee. **Sin el dato se asume que son varios**: nombrar a alguien que no es el
 * único es el error caro; decir el área de más sólo pierde una cara.
 *
 * Sólo mientras está PENDIENTE. Ya resuelta, `aprobador` es quien de verdad la
 * firmó —lo escribe `firmar_quien_decide` con `auth_employee_id()`— y ésa sí es
 * una persona concreta, con su cara y su hora.
 *
 * `metadata` a veces llega como TEXTO —según por dónde entró la fila— y
 * `'{"a":1}'.aprobadores_n` es `undefined` sin quejarse: sin el `JSON.parse` se
 * diría el área siempre, que es el default seguro pero no lo que se pidió.
 */
export const areaQueDecide = (req) => {
    if (req?.status !== 'PENDING') return null;
    const area = QUIEN_RESUELVE[req.type];
    if (!area) return null;
    const meta = typeof req.metadata === 'string'
        ? (() => { try { return JSON.parse(req.metadata); } catch { return {}; } })()
        : (req.metadata ?? {});
    const cuantos = Number(meta?.aprobadores_n);
    return (!Number.isFinite(cuantos) || cuantos > 1) ? area : null;
};

/**
 * De qué sucursal es una persona — el NOMBRE, resuelto de donde esté.
 *
 * Hay dos orígenes para la misma persona y no traen lo mismo: las que resuelve
 * `resolverPersonasDeSolicitudes` pasan por `ponerleCara`, que les cruza el
 * `branch_id` contra el catálogo y les deja `branch_name`; las del maestro de
 * personal llegan de `employees_safe` con `branch_id` **y sin nombre de sala**.
 *
 * Por eso la ficha mostraba la sucursal de unas personas y de otras no, en la
 * misma pantalla y sin ninguna diferencia visible que lo explicara. El cruce se
 * hace acá, una vez, en lugar de en cada pantalla que dibuja una ficha.
 */
export const salaDePersona = (persona, branches) => {
    if (!persona) return null;
    if (persona.branch_name) return persona.branch_name;
    if (persona.branch?.name) return persona.branch.name;
    const id = persona.branch_id ?? persona.branchId;
    if (id == null || id === '') return null;
    return (branches ?? []).find(b => String(b.id) === String(id))?.name ?? null;
};

// Vive aparte para que una lista no baje todo este archivo por ella.
export { buscadorDePersonas } from './buscadorDePersonas';

/**
 * Cuándo se resolvió.
 *
 * **`updated_at` no es la hora de la decisión: es la del ÚLTIMO retoque de la
 * fila.** Cualquier cosa que le pase a la solicitud después de decidirla lo
 * mueve —recibir el traslado, anotar que a quien se avisó no se quedó, cerrarla
 * el barrido—, y la ficha de «Aprobó» quedaba sellada con esa hora nueva. O sea
 * que la firma de una persona mostraba el momento en que actuó OTRA.
 *
 * Y no era un caso raro. Medido en producción el 2026-08-31: `approvals` está
 * VACÍO en las 788 solicitudes de la tabla —nadie lo escribió nunca— y
 * `decided_at` no existe como columna, así que las dos ramas de arriba caían
 * siempre al respaldo. De los 635 traslados despachados, **416 (el 65%)
 * mostraban una hora equivocada**, con un desfase de hasta 118.8 horas: casi
 * cinco días entre lo que decía la pantalla y lo que había pasado.
 *
 * La corrección no inventa un dato: usa el que ya estaba escrito por el acto que
 * cerró la solicitud. Un traslado deja `erp_traslado.at` al despacharlo —que en
 * un traslado ES la aprobación: se aprueba despachando—, los tipos que se
 * aplican afuera dejan `erp_aplicado.at`, y un envío marca su paso con
 * `decidido_at`. `updated_at` queda de último y sólo para lo que no dejó ninguna
 * marca propia: un rechazo, una cancelación.
 *
 * Mientras está pendiente no hay nada que decir: devolver `updated_at` ahí sería
 * llamar «decisión» a cualquier retoque de la fila.
 */
export const cuandoSeDecidio = (req) => {
    if (!req || req.status === 'PENDING') return null;
    const ultima = Array.isArray(req.approvals) && req.approvals.length
        ? req.approvals[req.approvals.length - 1]?.approvedAt
        : null;
    const meta = (typeof req.metadata === 'object' && req.metadata) ? req.metadata : {};
    const alCerrarse = meta.erp_traslado?.at ?? meta.erp_aplicado?.at ?? meta.decidido_at ?? null;
    return ultima ?? req.decided_at ?? alCerrarse ?? req.updated_at ?? null;
};

/**
 * Por qué se rechazó una solicitud, mire quien la mire.
 *
 * **El motivo vive en DOS campos según el tipo**, y ése era el problema: un
 * traslado lo guarda en `metadata.rejection_reason` —lo elige de una lista que
 * la base valida— y los demás lo escriben libre en `approver_note`. Cada
 * pantalla miraba uno solo, así que la mitad de los rechazos no mostraba motivo
 * en ninguna parte. Medido el 2026-08-18 sobre los 11 rechazos reales: **6 no
 * tenían `approver_note`** —eran traslados, con su motivo bien guardado del
 * otro lado— y el detalle no pintaba nada. Un rechazo sin motivo a la vista
 * obliga a preguntar por WhatsApp qué pasó.
 *
 * Los dos campos NO son alternativas: en un traslado pueden venir los dos, y
 * entonces el elegido es el titular y lo escrito es la aclaración. Se devuelven
 * separados para que quien pinta decida —la tarjeta muestra una línea, el
 * detalle las dos— en vez de recibir una cadena ya armada que no puede partir.
 *
 * `null` cuando la solicitud no está rechazada o no dejó rastro. Que eso sea
 * posible es deuda vieja: hoy las dos puertas exigen motivo, pero las filas de
 * antes ya están escritas y no se inventa uno.
 */
export const motivoDeRechazo = (req) => {
    if (!req || req.status !== 'REJECTED') return null;
    const meta = (typeof req.metadata === 'object' && req.metadata) ? req.metadata : {};
    const elegido = String(meta.rejection_reason ?? '').trim();
    const escrito = String(req.approver_note ?? '').trim();
    // «Otro» no es un motivo: es el rótulo de que el motivo está escrito abajo.
    // Mostrarlo como titular diría literalmente «Rechazada: otro».
    const titular = elegido && elegido !== 'Otro' ? elegido : '';
    if (!titular && !escrito) return null;
    return { titular: titular || null, detalle: escrito || null };
};

/** El motivo en UNA línea, para donde no entra más — la tarjeta. */
export const motivoDeRechazoCorto = (req) => {
    const m = motivoDeRechazo(req);
    if (!m) return null;
    return [m.titular, m.detalle].filter(Boolean).join(' — ');
};
