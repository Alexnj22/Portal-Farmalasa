/**
 * Las reglas de PEDIR un ajuste de inventario (cargar o descargar producto de
 * la sala). Vivían privadas en `WidgetInventoryMovement.jsx` y se mudaron acá
 * el 2026-09-30, cuando la app estrenó su propio formulario: escritas dos
 * veces, la primera que cambiara dejaría a una pidiendo lo que la otra no.
 * Puras: no conocen ni React ni el navegador. Los íconos van por NOMBRE.
 */
import { esLoteGenerico, unidadesEnSala } from './unidadesInventario';
import { ERP_UBICACION_POR_SUCURSAL, ERP_UBICACION_VENCIDOS_POR_SUCURSAL } from '../constants/erp';

const ERP_BODEGA = 6;

export const OPERACIONES_AJUSTE = [
    { key: 'VENCIMIENTO',     movimiento: 'DESCARTE', icono: 'CalendarX2',    tono: 'peligro',
      label: 'Descargar por vencimiento',     desc: 'Producto vencido que se retira de la sucursal' },
    { key: 'DESCARTE',        movimiento: 'DESCARTE', icono: 'Trash2',        tono: 'aviso',
      label: 'Descargar por descarte',        desc: 'Producto que se retira sin estar vencido' },
    { key: 'PRODUCTO DAÑADO', movimiento: 'DESCARTE', icono: 'AlertTriangle', tono: 'dano',
      label: 'Descargar por daño',            desc: 'Producto roto, golpeado o inservible' },
    { key: 'CONSUMO INTERNO', movimiento: 'DESCARTE', icono: 'Stethoscope',   tono: 'interno',
      label: 'Descargar por consumo interno', desc: 'Usado en inyecciones, curaciones o la sucursal' },
    { key: 'CARGA',           movimiento: 'CARGA',    icono: 'PackagePlus',   tono: 'exito',
      label: 'Cargar producto',               desc: 'Ingresar existencia que no entró por compra' },
    // (2026-12-11, usuario) Bodega le devuelve producto al proveedor y la nota
    // de crédito llega hasta dos meses después. Sale ya del inventario —así no
    // se ofrece en los traslados ni descuadra el conteo— y queda esperando su
    // nota (`compra_entrega_proveedor`): cuando llega, la nota lo reconoce y no
    // saca nada más. En el sistema sale como DESCARTE (`subtipo`).
    { key: 'ENTREGA PROVEEDOR', subtipo: 'DESCARTE', movimiento: 'DESCARTE', icono: 'Truck', tono: 'marca', soloBodega: true,
      label: 'Entregar al proveedor',         desc: 'Sale ya y espera la nota de crédito del proveedor' },
];

/** Las operaciones que ofrece una sucursal: «Entregar al proveedor» sólo en Bodega. */
export const operacionesDeAjuste = (erpSucursalId) =>
    OPERACIONES_AJUSTE.filter((o) => !o.soloBodega || Number(erpSucursalId) === ERP_BODEGA);

/** Si la operación pide el proveedor al que se entrega. */
export const pideProveedor = (opKey) => opKey === 'ENTREGA PROVEEDOR';

export const MOTIVOS_AJUSTE = {
    'DESCARTE': [
        { value: 'CRUCE',       label: 'Cruce de producto' },
        { value: 'DESCUADRE',   label: 'Descuadre de inventario' },
        { value: 'MAL_ESTADO',  label: 'Llegó en mal estado' },
        { value: 'DEVOLUCION',  label: 'Devolución al proveedor' },
        { value: 'RETIRO',      label: 'Retiro sanitario' },
        { value: 'OTRO',        label: 'Otro' },
    ],
    'CONSUMO INTERNO': [
        { value: 'ENFERMERIA',  label: 'Enfermería — inyecciones' },
        { value: 'CURACIONES',  label: 'Curaciones' },
        { value: 'INSUMO',      label: 'Insumo de la sucursal' },
        { value: 'MUESTRA',     label: 'Muestra o demostración' },
        { value: 'PERSONAL',    label: 'Uso del personal' },
        { value: 'OTRO',        label: 'Otro' },
    ],
};

// Un descuadre no se fotografía, y pedirla ahí sería un trámite vacío.
// Vencimiento entró el 2026-10-29 (usuario): quien aprueba está en otra sala y
// la fecha impresa en el empaque es lo único que prueba que venció. Ese mismo
// día, el descarte «Llegó en mal estado»: es un daño con otro nombre, y sin la
// foto era el atajo para no tomarla.
// Cada caso dice QUÉ tiene que verse en la foto: el rótulo y el aviso de que
// falta salen de acá para el portal y la app.
const FOTO_DANO = {
    titulo: 'Foto del daño', alt: 'Daño', app: 'Fotos del producto dañado (obligatorio)',
    falta: 'Falta la foto: es lo único que quien aprueba puede mirar para saber que el producto está dañado.',
};
const FOTO_DE_AJUSTE = {
    'PRODUCTO DAÑADO': FOTO_DANO,
    'VENCIMIENTO': {
        titulo: 'Foto del vencimiento', alt: 'Vencimiento', app: 'Fotos de la fecha de vencimiento (obligatorio)',
        falta: 'Falta la foto: que se vea la fecha de vencimiento impresa en el empaque.',
    },
};
const FOTO_POR_MOTIVO = {
    'DESCARTE': { 'MAL_ESTADO': FOTO_DANO },
};

// Bodega descarta por vencimiento con la HOJA DEL PROVEEDOR, no con la foto
// del empaque (usuario, 2026-12-02: «que no pida foto desde bodega por
// vencimiento, sino que anexe la hoja del proveedor. Siempre por foto»).
const FOTO_HOJA_PROVEEDOR = {
    titulo: 'Foto de la hoja del proveedor', alt: 'Hoja del proveedor',
    app: 'Foto de la hoja del proveedor (obligatorio)',
    falta: 'Falta la foto de la hoja del proveedor.',
};

/**
 * Los textos de la foto si esta operación —y este motivo— la exigen; si no,
 * `null`. `erpSucursalId` decide el caso de Bodega por vencimiento.
 * @param {string} opKey
 * @param {string} [motivo]
 * @param {{ erpSucursalId?: number|string|null }} [op]
 */
export function fotoDeAjuste(opKey, motivo, { erpSucursalId } = {}) {
    if (opKey === 'VENCIMIENTO' && Number(erpSucursalId) === ERP_BODEGA) return FOTO_HOJA_PROVEEDOR;
    return FOTO_DE_AJUSTE[opKey] ?? FOTO_POR_MOTIVO[opKey]?.[motivo] ?? null;
}

/** Si la sucursal tiene área de vencidos (de donde también se puede descartar). */
export const tieneAreaDeVencidos = (erpSucursalId) =>
    ERP_UBICACION_VENCIDOS_POR_SUCURSAL[Number(erpSucursalId)] != null;

/**
 * La ubicación de la que sale (o a la que entra) un ajuste. Un descarte desde
 * el área de vencidos sale de la ubicación de vencidos; todo lo demás, de la de
 * operación. `null` si no se conoce: el formulario no deja enviar.
 */
export function ubicacionDeAjuste(erpSucursalId, { desdeVencidos = false } = {}) {
    const erp = Number(erpSucursalId);
    return (desdeVencidos
        ? ERP_UBICACION_VENCIDOS_POR_SUCURSAL[erp]
        : ERP_UBICACION_POR_SUCURSAL[erp]) ?? null;
}
export const BUCKET_EVIDENCIA = 'inventario-evidencia';
export const MAX_FOTOS_AJUSTE = 3;

/**
 * Lo que le falta a una línea para poder enviarse. Una sola definición para
 * el compositor (¿se habilita «Agregar»?) y el banco (¿qué está incompleto?).
 *
 * `llevaLote` tiene TRES valores en una carga y el tercero no es un detalle:
 * `null` es «todavía no se sabe». En una carga «no se sabe» EXIGE el lote
 * (`!== false`): pedirlo de más cuesta un campo; no pedirlo cuesta una
 * solicitud que el sistema rechaza recién después de aprobada, con el
 * producto ya contado (pasó el 2026-08-12 con AVAMYS). En un descargo el lote
 * se elige de los que la sala tiene: si no hay ninguno, `llevaLote` es `false`.
 */
export function problemasDeLinea(l, { llevaLote, esCarga, esPerecedero }) {
    const problemas = [];
    if (!(Number(l.cantidad) > 0)) problemas.push('cantidad');
    if (!esCarga && excedeLaExistencia(l)) problemas.push('sin existencia');
    const loteObligatorio = esCarga ? llevaLote !== false : llevaLote === true;
    if (loteObligatorio && !String(l.lote ?? '').trim()) problemas.push('lote');
    // El vencimiento de una carga es MES y año (2026-11-13): viaja como día 1.
    if (esCarga && (loteObligatorio || esPerecedero) && !/^\d{4}-\d{2}-\d{2}$/.test(String(l.vence ?? '').trim()))
        problemas.push('vence');
    // Al DESCARGAR, lo que no trae lote o fecha lo dice la caja (2026-11-13).
    const pide = cajaQuePide(l, { esCarga });
    if (pide && !l.caja?.envio) problemas.push(pide === 'lote' ? 'lote de la caja' : 'vence de la caja');
    // «La caja trae otro lote» abierto y sin copiar (2026-11-30).
    if (l.otroLote && !l.otroLote.envio && puedeTraerOtroLote(l, { esCarga })) problemas.push('lote de la caja');
    return problemas;
}

/**
 * ¿Ofrecer «La caja trae otro lote» al DESCARGAR? (2026-11-30, pedido del
 * usuario: «si quiero hacer descarte y no corresponde el lote»). Sólo con un
 * lote registrado elegido de un regulado: lo «sin lote asignado» ya pide la
 * caja por su lado (`cajaQuePide`). Al enviar, el tramo se corrige en el
 * inventario (`corregirLotesDeCaja`) y la solicitud sale con el lote de la caja.
 */
export function puedeTraerOtroLote(l, { esCarga, desdeVencidos = false }) {
    // Desde el área de vencidos no: la corrección del lote actúa sobre la
    // existencia de operación, no sobre esa área.
    return !esCarga && !desdeVencidos && Boolean(l?.exige?.regulado) && Boolean(String(l?.lote ?? '').trim()) && !esLoteGenerico(l.lote);
}

/**
 * Qué hay que copiar de la caja al DESCARGAR (2026-11-13, decisión del
 * usuario: todo movimiento sin lote o sin vencimiento lo pide):
 *  · un regulado que sale de lo «sin lote asignado» → lote y vencimiento
 *    (`'lote'`); el servidor se los asigna a esas unidades antes de descargar;
 *  · un perecedero SIN control de lote cuya existencia en la sala no tiene
 *    fecha → el vencimiento (`'vence'`), que queda anotado.
 * Lee `l.exige` ({ regulado, perecedero }) y `l.conVence` (la sala tiene
 * alguna fila con fecha), que la línea trae desde que se abrió.
 * @returns {'lote'|'vence'|null}
 */
export function cajaQuePide(l, { esCarga }) {
    if (esCarga || !l?.exige) return null;
    if (l.exige.regulado) return esLoteGenerico(l.lote) ? 'lote' : null;
    if (l.exige.perecedero && l.conVence === false) return 'vence';
    return null;
}

/**
 * La opción «Sin lote asignado» para descargar un regulado: la existencia
 * GENERICO no es un lote, pero de ella también se descarta, y entonces se pide
 * el lote de la caja. `sinLote` son sus unidades (de `fetchLotesDeProducto`).
 */
export function lotesParaDescargar(lotes, { regulado, sinLote }) {
    const reales = Array.isArray(lotes) ? lotes : [];
    return regulado && Number(sinLote) > 0
        ? [...reales, { lote: 'GENERICO', vence: null, sinAsignar: true, unidades: Number(sinLote) }]
        : reales;
}

// `unidadesEnSala` vive en `unidadesInventario` desde el 2026-10-24 y se
// re-exporta acá: la lee `data/inventoryMovements`, y por ella el Inicio
// arrastraba entero este archivo de reglas de ajuste (1.2 kB gzip) para una
// baldosa que sólo cuenta lotes por vencer.
export { unidadesEnSala };

/**
 * ¿La línea pide más de lo que hay? Con `unidadesEnSala` se compara en unidades
 * (`cantidad × factor`): antes se comparaba la cantidad de la línea, en
 * UNIDADES, contra la de una fila en CAJAS, y descargar 3 unidades de 2 cajas
 * ×30 daba «sin existencia · hay 2». `existencia` a secas queda para quien ya
 * la manda en la misma presentación que la línea (la corrección de factor).
 */
function excedeLaExistencia(l) {
    const cant = Number(l.cantidad);
    const disponibles = unidadesDisponibles(l);
    if (disponibles != null) return cant * (Number(l.factor) || 1) > disponibles;
    return l.existencia != null && cant > Number(l.existencia);
}

/**
 * Las unidades de las que puede salir la línea: las del LOTE elegido si se
 * sabe (`unidadesDelLote`, lo pone el formulario al elegirlo), y si no las de
 * la sala. Nace el 2026-11-30: un descarte de 3 cajas del lote 55137A en
 * Salud 3 pasaba porque la sala tenía 3 —una en cada uno de tres lotes— y el
 * servidor lo frenaba recién al aprobarlo. Un lote nuevo (carga) no tiene tope.
 */
function unidadesDisponibles(l) {
    const sala = l.unidadesEnSala != null ? Number(l.unidadesEnSala) : null;
    const lote = !l.loteNuevo && l.unidadesDelLote != null && String(l.lote ?? '').trim()
        ? Number(l.unidadesDelLote) : null;
    if (sala == null) return lote;
    if (lote == null) return sala;
    return Math.min(sala, lote);
}

/**
 * Reparte un descarte que no cabe en el lote elegido entre los demás lotes de
 * la sala (2026-11-30, pedido del usuario: «si pongo 3, me selecciona los 3
 * lotes y me los muestra»). Primero el lote que se eligió, después los otros
 * del que vence antes al que vence después. Sólo lotes REALES: lo «sin lote
 * asignado» pide el lote de la caja y no se puede proponer solo.
 *
 * No se aplica solo: el formulario lo PROPONE y la persona lo confirma, porque
 * el lote dice qué cajas salen de verdad.
 *
 * @param yaUsados  claves `lote|vence` que ya van en la solicitud para este
 *                  producto (no se repiten).
 * @returns `[{ lote, vence, cantidad, unidadesDelLote }]` (dos o más partes),
 *          o `null` si no hace falta repartir o los lotes no alcanzan.
 */
export function repartirEnLotes(l, opciones, { yaUsados = [] } = {}) {
    const factor = Number(l?.factor) || 1;
    const pedida = Number(l?.cantidad);
    if (!(pedida > 0) || l?.loteNuevo) return null;
    const clave = x => `${x.lote}|${x.vence ?? ''}`;
    const usados = new Set(yaUsados);
    const elegido = String(l.lote ?? '').trim() ? `${l.lote}|${l.vence ?? ''}` : null;
    const reales = (opciones ?? [])
        .filter(x => !x.sinAsignar && !esLoteGenerico(x.lote) && Number(x.unidades) > 0)
        .filter(x => clave(x) === elegido || !usados.has(clave(x)));
    const orden = [
        ...reales.filter(x => clave(x) === elegido),
        ...reales.filter(x => clave(x) !== elegido)
            .sort((a, b) => String(a.vence ?? '9999').localeCompare(String(b.vence ?? '9999'))),
    ];
    const partes = [];
    let falta = pedida;
    for (const x of orden) {
        const cabe = Math.floor(Number(x.unidades) / factor);
        if (cabe <= 0) continue;
        const n = Math.min(cabe, falta);
        partes.push({ lote: x.lote, vence: x.vence ?? '', cantidad: n, unidadesDelLote: Number(x.unidades) });
        falta -= n;
        if (falta === 0) break;
    }
    return falta === 0 && partes.length > 1 ? partes : null;
}

/** El tope de la línea en SU presentación, o `null` si no se sabe. */
export function topeDeLinea(l) {
    const disponibles = unidadesDisponibles(l);
    if (disponibles != null) return Math.floor(disponibles / (Number(l.factor) || 1));
    return l.existencia ?? null;
}

/**
 * Si el producto lleva control de lote. `null` = no se sabe todavía.
 * Al DESCARGAR la respuesta es si la sala tiene algún lote; al CARGAR es una
 * propiedad del producto (`products.regulado`).
 */
export function llevaControlDeLote(linea, { esCarga, lotes }) {
    // Un regulado lleva lote aunque la sala sólo tenga lo sin lote asignado:
    // entonces se elige «Sin lote asignado» y se pide el de la caja.
    if (!esCarga) return (lotes ?? []).length > 0 || linea?.exige?.regulado === true;
    return linea?.regulado ?? null;
}

/**
 * ¿Hace falta escribir la causa? SIEMPRE: la exige la base
 * (`validar_solicitud_movimiento_inventario`: «la solicitud necesita una
 * causa») porque es lo que va al concepto del movimiento y queda en el kardex.
 *
 * Hasta el 2026-09-30 el portal la pedía sólo sin lista de motivos o con
 * «Otro», así que elegir un motivo y dejarla vacía llegaba al servidor y
 * rebotaba. Lo encontró la prueba de la app. El motivo de la lista NO la
 * reemplaza: dice de qué tipo fue, la causa dice qué pasó.
 */
// La entrega al proveedor escribe su propia causa (a quién se entregó).
export const causaObligatoria = (opKey) => !pideProveedor(opKey);

/**
 * La solicitud lista para `insertMovimientoInventario`. `lineas` son las del
 * compositor: `{ erp_product_id, descripcion, tipo, factor, cantidad, lote,
 * vence, existencia }`. A Supervisión le avisa la base, no quien llama.
 */
export function solicitudDeAjuste({ op, motivo, causa, evidencia = [], lineas, usuarioId, sala, aprobador, desdeVencidos = false, proveedor = null }) {
    const esCarga = op.movimiento === 'CARGA';
    const items = lineas.map(l => ({
        erp_product_id:    l.erp_product_id,
        descripcion:       l.descripcion,
        presentacion_tipo: l.tipo,
        factor:            l.factor,
        cantidad:          Number(l.cantidad),
        lote:              String(l.lote ?? '').trim() || null,
        numero_lote:       String(l.lote ?? '').trim() || null,
        vence:             String(l.vence ?? '').trim() || null,
        existencia:        l.unidadesEnSala ?? l.existencia,
        // Lo que se copió de la caja (2026-11-13): ver `cajaQuePide`.
        ...(l.caja?.envio ? {
            caja_lote:  l.caja.envio.lote || null,
            caja_vence: l.caja.envio.vence,
        } : {}),
    }));
    const motivos = MOTIVOS_AJUSTE[op.key];
    const entrega = pideProveedor(op.key) && proveedor?.nit
        ? { nit: proveedor.nit, nombre: proveedor.nombre ?? null } : null;
    const escrita = String(causa ?? '').trim();
    const razon = entrega
        ? [`Entrega al proveedor ${entrega.nombre ?? entrega.nit}`, escrita].filter(Boolean).join(' - ')
        : escrita;
    return {
        employee_id: usuarioId,
        approver_id: aprobador?.id ?? null,
        type: esCarga ? 'INVENTORY_LOAD_REQUEST' : 'INVENTORY_DISCARD_REQUEST',
        status: 'PENDING',
        note: razon,
        metadata: {
            movimiento: op.movimiento,
            subtipo: esCarga ? undefined : (op.subtipo ?? op.key),
            reason: razon,
            ...(entrega ? { entrega_proveedor: entrega } : {}),
            motivo: motivo || undefined,
            motivo_label: entrega ? 'Entrega al proveedor' : motivos?.find(m => m.value === motivo)?.label,
            evidencia_urls: evidencia.length ? evidencia : undefined,
            branch_id: sala.branchId,
            branch_name: sala.nombre,
            erp_sucursal_id: sala.erpSucursalId,
            erp_ubicacion_id: sala.erpUbicacionId,
            // Sale del área de vencidos (sólo un descarte de Bodega): quien aprueba lo ve.
            ...(desdeVencidos && !esCarga ? { origen_vencidos: true } : {}),
            items,
            total_unidades: items.reduce((s, i) => s + (Number(i.cantidad) || 0), 0),
            notified_employee_id: aprobador?.id ?? null,
            notified_employee: aprobador?.name ?? 'Sin aprobador asignado',
        },
    };
}
