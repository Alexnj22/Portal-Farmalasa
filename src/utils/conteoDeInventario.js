/**
 * La regla de un conteo de inventario que se aplica al guardar un renglón y al
 * mostrar un conteo. Vivía dentro de `views/inventario/ConteoDetailView.jsx` y
 * `views/ConteoInventarioView.jsx`; se mudó el 2026-10-02 para que la app del
 * teléfono cuente con la MISMA regla.
 */

/** El alcance de un conteo, en palabras. */
export const ALCANCE_CONTEO = { TOTAL: 'Total', LABORATORIO: 'Por laboratorio', BAJO_RECETA: 'Bajo Receta', MANUAL: 'Manual', CICLICO: 'Cíclico del mes' };

export const ESTADO_CONTEO = { BORRADOR: 'Borrador', EN_PROGRESO: 'En progreso', FINALIZADO: 'Finalizado', CERRADO: 'Cerrado' };

/** Los filtros de la lista de productos. Los de diferencia y no ubicados sólo existen si el rol ve el sistema. */
export const FILTROS_CONTEO = [
    { key: 'TODOS', label: 'Todos' },
    { key: 'PENDIENTES', label: 'Pendientes' },
    { key: 'DIFERENCIA', label: 'Con diferencia', soloConSistema: true },
    { key: 'SIN_UBICAR', label: 'No ubicados', soloConSistema: true },
    // Productos con algún lote recontado. Sólo existe con el conteo finalizado.
    { key: 'RECONTADOS', label: 'Recontados', soloEnRevision: true },
    // Con diferencia y todavía sin cerrar en el recuento (2026-11-28): lo que
    // queda por hacer. «Con diferencia» sigue mostrando también lo ya cerrado.
    { key: 'POR_RECONTAR', label: 'Por recontar', soloConSistema: true, soloEnRevision: true },
];

/** Un conteo se puede contar mientras está en borrador o en progreso. */
export const conteoEditable = (conteo) => !!conteo && ['BORRADOR', 'EN_PROGRESO'].includes(conteo.status);

/** La cantidad física es un entero de 0 o más (o vacía, que deshace el conteo del renglón). */
export function cantidadValida(valor) {
    if (valor === '' || valor === null || valor === undefined) return true;
    const n = Number(valor);
    return Number.isInteger(n) && n >= 0;
}

/**
 * Lo que se le manda a `guardar_conteo_item`: vacío deja el renglón PENDIENTE,
 * un número lo da por CONTADO. «No ubicado» es otra acción: físico 0 y
 * SIN_UBICAR, para que no se confunda con «conté cero».
 */
export function guardadoDelRenglon(valor, nota = '') {
    const fisico = valor === '' || valor === null || valor === undefined ? null : Number(valor);
    return { fisicoCantidad: fisico, nota: String(nota || '').trim() || null, estadoItem: fisico !== null ? 'CONTADO' : 'PENDIENTE' };
}
export const noUbicado = (nota = '') => ({ fisicoCantidad: 0, nota: String(nota || '').trim() || null, estadoItem: 'SIN_UBICAR' });

// ── La lista de conteos: resumen, focos y valor (2026-10-06) ────────────────
// Vivía en `ConteoInventarioView`. La app nativa muestra las mismas tarjetas:
// escritas dos veces, «Sin ajustar» podría contar distinto en cada pantalla.

/**
 * Un conteo CERRADO con diferencias y sin ajuste registrado es trabajo a
 * medias: la diferencia está medida y firmada, pero el stock del sistema sigue
 * mintiendo.
 */
export const faltaAjusteDelConteo = (c) => {
    if (!c || c.status !== 'CERRADO') return false;
    // El que ajusta el inventario se aplica solo: le falta ajuste sólo si algún
    // producto no se pudo aplicar (2026-11-06). Sin esto figuraba «sin ajustar»
    // para siempre, porque nadie registra a mano un ajuste que ya hizo el portal.
    if (c.aplica_en_caja) return c.caja_estado === 'CON_PENDIENTES';
    return c.total_diferencias > 0 && !c.ajuste_erp_aplicado;
};

/** Los focos de la lista (las tarjetas que filtran). */
export const FOCOS_CONTEO = {
    ABIERTOS:    (c) => ['BORRADOR', 'EN_PROGRESO'].includes(c.status),
    POR_APROBAR: (c) => c.status === 'FINALIZADO',
    SIN_AJUSTE:  faltaAjusteDelConteo,
};

/** Las cuatro tarjetas: Conteos, Abiertos, Por aprobar, Sin ajustar. */
export function resumenDeConteos(conteos) {
    const base = conteos ?? [];
    return {
        total:      base.length,
        abiertos:   base.filter(FOCOS_CONTEO.ABIERTOS).length,
        porAprobar: base.filter(FOCOS_CONTEO.POR_APROBAR).length,
        sinAjuste:  base.filter(FOCOS_CONTEO.SIN_AJUSTE).length,
    };
}

/**
 * Las cifras de un conteo contadas POR PRODUCTO (2026-11-07). Lo que sólo
 * cambió de lote —sale de «sin lote» y entra en su lote real— no es una
 * diferencia ni un faltante: el producto cuadra. La base sella
 * `productos_con_diferencia`, `renglones_reacomodo` y `valor_reacomodado`
 * (`conteo_cifras_por_producto`); el faltante neto es el faltante menos lo
 * que sólo cambió de lote, y lo mismo el sobrante. Un conteo sellado antes de
 * que existieran cae a las cifras por renglón.
 *
 * Los montos quedan `null` sin «Ver el valorizado»: no se inventa un $0.00.
 */
export function cifrasDelConteo(c) {
    const reacomodado = Number(c?.valor_reacomodado) || 0;
    const neto = (v) => (v == null ? null : Math.max((Number(v) || 0) - reacomodado, 0));
    const porProducto = c?.productos_con_diferencia != null;
    return {
        porProducto,
        conDiferencia: porProducto ? c.productos_con_diferencia : (c?.total_diferencias ?? null),
        renglonesReacomodo: Number(c?.renglones_reacomodo) || 0,
        faltante: neto(c?.valor_faltante),
        sobrante: neto(c?.valor_sobrante),
        reacomodado,
    };
}

/** «3 productos con diferencia · 10 renglones sólo cambian de lote». */
export function textoDeDiferencias(c) {
    const k = cifrasDelConteo(c);
    if (k.conDiferencia == null) return '';
    const n = k.conDiferencia;
    const base = k.porProducto
        ? `${n} producto${n === 1 ? '' : 's'} con diferencia`
        : `${n} diferencia(s)`;
    const r = k.renglonesReacomodo;
    return r > 0 ? `${base} · ${r} producto${r === 1 ? '' : 's'} sólo cambi${r === 1 ? 'a' : 'an'} de lote` : base;
}

/** «faltante $X · sobrante $Y · $Z sólo cambia de lote», o '' sin permiso. */
export function textoDeMontos(c, formatMoney) {
    const k = cifrasDelConteo(c);
    if (k.faltante == null) return '';
    const partes = [`faltante ${formatMoney(k.faltante)}`, `sobrante ${formatMoney(k.sobrante ?? 0)}`];
    if (k.reacomodado > 0) partes.push(`${formatMoney(k.reacomodado)} sólo cambia de lote`);
    return partes.join(' · ');
}

/** Sobrante menos faltante, en dinero: negativo = se perdió producto. */
export const valorNetoDelConteo = (c) => (Number(c?.valor_sobrante) || 0) - (Number(c?.valor_faltante) || 0);

/** Qué pasó en cada fila del historial de un renglón (columna `evento`). */
export const EVENTO_DE_CONTEO = {
    CAPTURA:  { label: 'Capturó',           variante: 'success' },
    EDICION:  { label: 'Editó',             variante: 'warning' },
    BORRADO:  { label: 'Borró la cantidad', variante: 'danger'  },
    RECUENTO: { label: 'Recontó',           variante: 'chart-1' },
    LOTE:     { label: 'Corrigió el lote',  variante: 'chart-9' },
    CIERRE:   { label: 'Cerró sin ubicar',  variante: 'neutral' },
};

// ── Crear un conteo (portal y app) ──────────────────────────────────────────
// Vivía en `NuevoConteoModal`. Tres ejes independientes —qué se cuenta, con
// cuánto detalle y contra qué existencia— y el filtro que viaja al servidor.

export const ALCANCES_DE_CONTEO = [
    // Lo elige el portal y se guarda como selección manual.
    { value: 'CORTO', label: 'Corto, sugerido' },
    { value: 'CICLICO', label: 'Cíclico del mes' },
    { value: 'TOTAL', label: 'Todo el inventario' },
    { value: 'LABORATORIO', label: 'Por laboratorio' },
    { value: 'BAJO_RECETA', label: 'Bajo Receta' },
    { value: 'MANUAL', label: 'Selección manual' },
];
export const MODOS_DE_CONTEO = [
    { value: 'LOTE', label: 'Por lote y vencimiento' },
    { value: 'SIMPLE', label: 'Solo cantidades' },
];
export const FUENTES_DE_CONTEO = [
    { value: 'HOJA', label: 'Según la hoja' },
    { value: 'VIVO', label: 'En vivo' },
];
export const TAMANO_CICLICO_DEFAULT = 200;
export const SEGMENTO_DE_MUESTRA_LABEL = {
    BAJO_RECETA: 'Antibióticos', A: 'Clase A', B: 'Clase B', C: 'Clase C / sin clasificar',
};
export const SEGMENTO_DE_MUESTRA_ORDEN = ['BAJO_RECETA', 'A', 'B', 'C'];

/**
 * Lo que se le manda a `crear_conteo_inventario` además de sala, modo y
 * fuente, y qué falta para poder crearlo. `productos` = la selección manual.
 */
export function pedidoDeConteo({ scopeType, laboratorioId, tamano, productos = [] }) {
    const tam = parseInt(tamano, 10);
    const falta = scopeType === 'LABORATORIO' && !laboratorioId ? 'Elige el laboratorio.'
        : scopeType === 'CORTO' && !productos.length ? 'No hay productos sugeridos para contar.'
        : scopeType === 'MANUAL' && !productos.length ? 'Agrega al menos un producto.'
            : scopeType === 'CICLICO' && (!Number.isInteger(tam) || tam < 1) ? 'Indica cuántos productos.'
                : null;
    return {
        falta,
        scopeType: scopeType === 'CORTO' ? 'MANUAL' : scopeType,
        scopeFilter: scopeType === 'LABORATORIO' ? { laboratorio_id: parseInt(laboratorioId, 10) }
            : scopeType === 'CICLICO' ? { tamano: tam } : null,
        erpProductIds: ['MANUAL', 'CORTO'].includes(scopeType) ? productos.map((p) => p.id) : null,
    };
}

// ── En qué se cuenta un renglón, y qué pide cada producto (2026-11-06) ──────
// Auditoría del conteo que ajusta el inventario: el renglón decía «CAJA» y
// nada más, y en el inventario conviven 3,258 «CAJA 1x1» con 273 «CAJA 1x100».
// Contar pastillas donde se esperaban cajas se multiplica por 100 al ajustar.

const PLURAL_DE = { UNIDAD: 'unidades', BLISTER: 'blísteres', SOBRE: 'sobres', LATA: 'latas' };

/** Cuántas unidades trae la presentación del renglón (`factor`, o el «1xN» del detalle). */
export function factorDelRenglon(item) {
    const f = Number(item?.factor);
    if (Number.isInteger(f) && f > 0) return f;
    const m = String(item?.detalle ?? '').match(/^\s*1\s*[xX]\s*(\d+)\s*$/);
    return m ? Number(m[1]) : null;
}

/** «CAJA», «BLISTER X 10» → «cajas», «blísteres». */
export function pluralDePresentacion(presentacion) {
    const base = String(presentacion ?? '').trim().toUpperCase().replace(/\s*X\s*\d+.*$/, '').trim();
    if (!base) return 'unidades';
    if (PLURAL_DE[base]) return PLURAL_DE[base];
    const minus = base.toLowerCase();
    if (/[aeiouáéíóú]$/.test(minus)) return `${minus}s`;
    if (minus.endsWith('z')) return `${minus.slice(0, -1)}ces`;
    return `${minus}es`;
}

/**
 * En qué se cuenta un renglón, dicho para quien está frente al estante:
 * «Cajas de 100», «Blísteres de 10», «Unidades». `nombre` es el plural suelto,
 * para el campo («¿cuántas cajas?»).
 */
export function unidadDeConteo(item) {
    const nombre = pluralDePresentacion(item?.presentacion);
    const factor = factorDelRenglon(item);
    const Nombre = nombre.charAt(0).toUpperCase() + nombre.slice(1);
    const texto = factor && factor > 1 && nombre !== 'unidades' ? `${Nombre} de ${factor}` : Nombre;
    return { nombre, factor, texto };
}

/**
 * Los totales de un producto a partir de sus renglones, con el mismo criterio
 * que `get_conteo_products_page`: si algún grupo mezcla paquetes y unidades,
 * todo el producto se suma en unidades (`factor`). `diferencia` es null si el
 * conteo es ciego para quien lo mira o si no se contó nada.
 */
export function totalesDelProducto(lines = []) {
    const mixto = lines.some((l) => l.grupo_mixto);
    const mult = (l) => (mixto ? (Number(l.factor) || 1) : 1);
    const contadas = lines.filter((l) => l.fisico_cantidad != null);
    const ciego = lines.some((l) => l.ver_sistema === false);
    return {
        item_count: lines.length,
        contados_count: lines.filter((l) => l.estado_item !== 'PENDIENTE').length,
        diferencia_total: ciego || !contadas.length ? null
            : contadas.reduce((t, l) => t + (Number(l.diferencia) || 0) * mult(l), 0),
    };
}

/**
 * Qué dice la píldora de un producto en la lista del conteo (2026-11-16, Bodega:
 * «3/3 ¿qué es? ¿no debería decir si hay diferencia?»). Mientras falten
 * renglones, cuántos faltan; contado entero, si cuadra o cuánto sobra o falta.
 * En un conteo ciego la diferencia no viaja: sólo «Contado».
 */
export function estadoDelProducto({ item_count = 0, contados_count = 0, diferencia_total = null } = {}) {
    const faltan = Math.max(0, Number(item_count) - Number(contados_count));
    // Con algún lote contado, lo vacío cuenta como 0 (2026-11-28): no «falta».
    if (faltan > 0 && Number(contados_count) > 0) return { texto: `${contados_count} de ${item_count} · vacío = 0`, tono: 'pendiente' };
    if (faltan > 0) return { texto: `Faltan ${faltan}`, tono: 'pendiente' };
    if (diferencia_total == null) return { texto: 'Contado', tono: 'ok' };
    const d = Number(diferencia_total);
    if (d === 0) return { texto: 'Cuadra', tono: 'ok' };
    return d > 0 ? { texto: `+${d}`, tono: 'sobra' } : { texto: `${d}`, tono: 'falta' };
}

/**
 * El vencimiento se anota por mes y año (las cajas lo traen así): «05/27» o
 * «0527» → '2027-05-01'. Devuelve null si todavía no es una fecha completa o
 * el mes no existe. `aTexto` hace el camino de vuelta para precargar el campo.
 */
export function venceDeMesAno(texto) {
    const d = String(texto ?? '').replace(/\D/g, '');
    if (d.length !== 4 && d.length !== 6) return null;
    const mes = Number(d.slice(0, 2));
    const ano = d.length === 4 ? 2000 + Number(d.slice(2)) : Number(d.slice(2));
    if (mes < 1 || mes > 12 || ano < 2000 || ano > 2099) return null;
    return `${ano}-${String(mes).padStart(2, '0')}-01`;
}
export function mesAnoDeVence(fecha) {
    const m = String(fecha ?? '').match(/^(\d{4})-(\d{2})/);
    return m ? `${m[2]}/${m[1].slice(2)}` : '';
}
/** Lo que se escribe en el campo, con la barra puesta sola: «052» → «05/2». */
export function formatoMesAno(texto) {
    const d = String(texto ?? '').replace(/\D/g, '').slice(0, 4);
    return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
}

/** «Sin lote asignado»: vacío o GENERICO. */
export const esLoteGenerico = (lote) => {
    const t = String(lote ?? '').trim();
    return !t || /^gen[eé]rico$/i.test(t);
};

/**
 * Qué pide el producto al agregarlo o corregirlo en un conteo por lote. La
 * misma regla la aplica la base (`agregar_item_conteo`): el lote sólo si el
 * producto lo lleva, y el vencimiento si lo lleva o si es perecedero.
 */
export const reglaDeLoteYVence = (producto) => ({
    pideLote: !!producto?.regulado,
    pideVence: !!producto?.regulado || !!producto?.perecedero,
});

/**
 * Lo que pide el producto, dicho en la lista del conteo (2026-11-16, Bodega:
 * «debe verse claro»). Sin `regulado`/`perecedero` (datos viejos) no dice nada.
 */
export function rotuloDeLoQuePide(producto) {
    if (producto?.regulado == null && producto?.perecedero == null) return null;
    const { pideLote, pideVence } = reglaDeLoteYVence(producto);
    return pideLote ? 'Pide lote y vence' : pideVence ? 'Pide solo vence' : 'Solo cantidad';
}

/**
 * Lo que le falta a un renglón según su producto: «Falta lote» si es regulado
 * y sigue sin lote; «Falta vence» si lo pide y no lo tiene. `null` si está
 * completo o no se sabe qué pide.
 */
export function faltaDelRenglon(item, producto) {
    if (producto?.regulado == null && producto?.perecedero == null) return null;
    const { pideLote, pideVence } = reglaDeLoteYVence(producto);
    if (pideLote && esLoteGenerico(item?.lote)) return 'Falta lote';
    if (pideVence && !item?.fecha_vencimiento) return 'Falta vence';
    return null;
}

/**
 * Una línea del plan de ajuste, en palabras. Primero en lo que se CONTÓ
 * —«+3 cajas · lote L1 (vence 02/2028) · 30 unidades»— y las unidades al
 * final, porque son lo que se mueve en la caja. Sólo en unidades, 3 cajas de
 * 10 salían «+30» y la sala lo leyó como un error (Salud 4, 2026-11-06). Una
 * línea sin `en_presentacion` (planes viejos) sigue en unidades.
 */
export function rotuloDeAjuste(linea) {
    const u = Number(linea?.unidades) || 0;
    const signo = (n) => (n > 0 ? '+' : '−');
    const unidades = (n) => `${signo(n)}${Math.abs(n)} ${n === 1 || n === -1 ? 'unidad' : 'unidades'}`;
    const lote = esLoteGenerico(linea?.lote) ? 'sin lote asignado' : `lote ${linea.lote}`;
    const [a, m] = String(linea?.vence ?? '').split('-');
    const vence = a && m ? ` (vence ${m}/${a})` : '';
    const pres = (linea?.en_presentacion ?? []).filter((p) => Number(p?.cantidad));
    if (!pres.length) return `${unidades(u)} · ${lote}${vence}`;
    const contado = pres.map((p) => {
        const n = Number(p.cantidad);
        const plural = pluralDePresentacion(p.presentacion);
        const nombre = Math.abs(n) === 1 ? String(p.presentacion ?? '').trim().toLowerCase().replace(/\s*x\s*\d+.*$/, '').replace(/^blister$/, 'blíster') || 'unidad' : plural;
        return `${signo(n)}${Math.abs(n)} ${nombre}`;
    }).join(', ');
    const suma = pres.reduce((t, p) => t + Number(p.cantidad), 0);
    const enUnidades = pres.length > 1 || suma !== u ? ` · ${unidades(u)}` : '';
    return `${contado} · ${lote}${vence}${enUnidades}`;
}

/** Los motivos por los que un producto no se puede ajustar, en el orden en que se resuelven. */
export const PROBLEMA_DE_AJUSTE = {
    A_MEDIO_CONTAR: 'A medio contar',
    SOBRA_SIN_LOTE: 'Sobra sin lote',
    FALTA_VENCE: 'Falta vencimiento',
    SIN_FACTOR: 'Presentación sin contenido',
    VENTA_CERCA: 'Venta al contar',
    LOTE_ENTRO_DESPUES: 'Lote que entró después',
    LOTE_PARECIDO: 'Lote parecido',
};

/**
 * Avance de los regulados que siguen con existencia «sin lote» (2026-11-06),
 * sumado sobre las sucursales que devuelve `get_regulados_sin_lote` (todas, o
 * sólo `branchId`). `limpios` es el porcentaje de regulados que ya tienen toda
 * su existencia en un lote: el número que sube conteo a conteo.
 */
export function avanceSinLote(sucursales, branchId = null) {
    const filas = (sucursales ?? []).filter((s) => !branchId || String(s.branch_id) === String(branchId));
    const regulados = filas.reduce((n, s) => n + (Number(s.regulados) || 0), 0);
    const sinLote = filas.reduce((n, s) => n + (Number(s.sin_lote) || 0), 0);
    const limpios = regulados ? Math.floor(((regulados - sinLote) / regulados) * 100) : 100;
    return { regulados, sinLote, limpios, sucursal: filas.length === 1 ? filas[0].sucursal : null };
}


/** Clave de un lote para compararlos: lote en mayúsculas (vacío = sin lote) + vence. */
const claveDeLote = (lote, vence) => `${esLoteGenerico(lote) ? '' : String(lote).trim().toUpperCase()}|${vence || ''}`;

/**
 * Qué hace «Lote y vence» sobre un renglón del sistema en un conteo que ajusta
 * el inventario (2026-11-06). Pedido del usuario: «si no tiene lote deben salir
 * los campos a llenar; si tiene, deben salir para confirmar o editarlos». Y
 * después de probarlo en Salud 4: una caja de Alerkem «sin lote» eran DOS lotes
 * (3 + 2), y hubo que abrir la ventana dos veces y adivinar cuántas «quedaban».
 * Por eso son VARIOS lotes en una sola pasada.
 *
 * La etiqueta de un renglón del sistema no se reescribe —es una existencia de
 * la caja y el ajuste se mide contra ella (`editar_lote_conteo_item` lo
 * rechaza)—, así que cada lote anotado:
 *   - si es el MISMO lote y vence del renglón → su cantidad va al renglón;
 *   - si ya es otro renglón del conteo (`hermanos`) → su cantidad va a ése;
 *   - si no → renglón nuevo con esa cantidad.
 * El renglón original queda con lo que le tocó (0 si nada): para uno «sin lote»
 * es `sinLote`, lo que de verdad no trae lote impreso.
 *
 * Devuelve `{ error, campo }` con el texto para la persona y dónde se arregla
 * (`sinLote`, `lote-<i>`, `vence-<i>`, `cantidad-<i>`; 2026-11-14), o
 * `{ original, aHermanos: [{ id, cantidad }], nuevos: [{ lote, vence, cantidad }] }`.
 * @param {{ item: any, lotes?: any[], sinLote?: number|string|null, hermanos?: any[], regla?: { pideLote: boolean, pideVence: boolean } }} p
 */
export function planDeLotesReales({ item, lotes = [], sinLote = 0, hermanos = [], regla = { pideLote: true, pideVence: true } }) {
    const entero = (v) => {
        if (v === '' || v === null || v === undefined) return null;
        const n = Number(v);
        return Number.isInteger(n) && n >= 0 ? n : null;
    };
    const original = esLoteGenerico(item?.lote);
    const claveOriginal = claveDeLote(item?.lote, item?.fecha_vencimiento || null);
    let enOriginal = 0;
    if (original) {
        // Vacío = 0 (2026-11-30, pedido del usuario: obligar a escribir el 0
        // estorbaba en web y app). Es la misma regla del recuento, que cierra
        // como 0 lo que queda vacío. Lo que sí se rechaza es un número inválido.
        const vacio = sinLote === '' || sinLote === null || sinLote === undefined;
        const resto = vacio ? 0 : entero(sinLote);
        if (resto == null) return { error: 'Escribe cuántas no traen lote impreso (0 o más).', campo: 'sinLote' };
        enOriginal = resto;
    }
    const vistos = new Set();
    const aHermanos = [];
    const nuevos = [];
    for (const [i, l] of lotes.entries()) {
        const n = lotes.length > 1 ? ` (lote ${i + 1})` : '';
        const lote = String(l?.lote ?? '').trim().toUpperCase();
        const vence = l?.vence || null;
        const cant = entero(l?.cantidad);
        if (regla.pideLote && (!lote || esLoteGenerico(lote))) return { error: `Escribe el lote impreso en la caja${n}.`, campo: `lote-${i}` };
        if (regla.pideVence && !vence) return { error: `Pon el mes y año de vencimiento${n}.`, campo: `vence-${i}` };
        if (cant == null) return { error: `Escribe cuántas hay${n} (0 o más).`, campo: `cantidad-${i}` };
        const clave = claveDeLote(regla.pideLote ? lote : null, vence);
        if (vistos.has(clave)) return { error: `Ese lote y vencimiento está dos veces${n}.`, campo: regla.pideLote ? `lote-${i}` : `vence-${i}` };
        vistos.add(clave);
        if (clave === claveOriginal) { enOriginal += cant; continue; }
        // Un lote del otro estante no es hermano: bodega y área de vencidos
        // son existencias distintas en la caja.
        const hermano = hermanos.find((h) => h.id !== item?.id && !!h.is_vencidos === !!item?.is_vencidos
            && claveDeLote(h.lote, h.fecha_vencimiento || null) === clave);
        if (hermano) aHermanos.push({ id: hermano.id, cantidad: cant });
        else nuevos.push({ lote: regla.pideLote ? lote : null, vence, cantidad: cant });
    }
    return { original: enOriginal, aHermanos, nuevos };
}

/**
 * Recuento (2026-11-28): una fila sin existencia hoy y sin nada contado sólo
 * estorba (en Bodega eran 222 «Sin lote» que quedaron en 0 cuando a esa
 * mercadería se le puso su lote). Se pliegan en una línea que se abre; al
 * cerrar el producto cuentan como 0 igual que antes. Si todas están vacías,
 * se muestran todas. Lo usan el portal y la app.
 */
export const filaVaciaDelRecuento = (l) => !Number(l?.sistema_cantidad) && !Number(l?.fisico_cantidad) && !Number(l?.fisico_primer_conteo);
export function partirFilasVacias(lines, recuento, abiertas) {
    if (!recuento || abiertas || !lines?.length) return { ver: lines, vacias: 0 };
    const vacias = lines.filter(filaVaciaDelRecuento).length;
    if (!vacias || vacias === lines.length) return { ver: lines, vacias: 0 };
    return { ver: lines.filter((l) => !filaVaciaDelRecuento(l)), vacias };
}
export const rotuloFilasVacias = (n) => `${n} ${n === 1 ? 'fila' : 'filas'} sin existencia ni conteo · Ver`;

// ── Lote escrito contra los lotes del sistema (2026-11-28) ─────────────────
// En Bodega, de 948 lotes escritos a mano, 27 diferían de uno del sistema en
// una letra de más o de menos —casi siempre la «L» del lote impreso
// (SVF11391 / LSVF11391)—. Al aprobar, cada uno crea un lote que no existe.
// Gemelo de `conteo_lote_a_una_letra` en la base: una letra CAMBIADA no cuenta
// (101436 / 101437 son lotes vecinos, no un error).
const normLote = (l) => String(l ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function aUnaLetra(a, b) {
    if (Math.abs(a.length - b.length) !== 1) return false;
    const [largo, corto] = a.length > b.length ? [a, b] : [b, a];
    for (let k = 0; k < largo.length; k++) if (largo.slice(0, k) + largo.slice(k + 1) === corto) return true;
    return false;
}
/** Los lotes con nombre de las filas del sistema (no las agregadas a mano), sin repetir. */
export function lotesDelSistema(filas) {
    const vistos = new Map();
    for (const f of filas ?? []) {
        if (f?.es_agregado_manual || esLoteGenerico(f?.lote)) continue;
        const k = normLote(f.lote);
        if (k && !vistos.has(k)) vistos.set(k, f.lote);
    }
    return [...vistos.values()];
}
/**
 * El lote del sistema que el escrito parece querer decir, o null. Igual sin
 * guiones ni espacios pero escrito distinto, o a una letra de más o de menos.
 */
export function loteParecido(escrito, conocidos) {
    const a = normLote(escrito);
    if (a.length < 4) return null;
    for (const c of conocidos ?? []) {
        const b = normLote(c);
        if (b === a) return String(c) === String(escrito).trim().toUpperCase() ? null : c;
    }
    return (conocidos ?? []).find((c) => aUnaLetra(a, normLote(c))) ?? null;
}
