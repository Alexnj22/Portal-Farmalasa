
export const SUCURSALES = [5, 1, 2, 3, 4, 7];

export const ERP_NAMES = {
    1: 'Salud 1', 2: 'Salud 2', 3: 'Salud 3',
    4: 'Salud 4', 5: 'La Popular', 6: 'Bodega', 7: 'Salud 5',
};

/** La sucursal del sistema de origen que es la Bodega. */
export const ERP_BODEGA = 6;

/** Administración no está en el sistema de origen: se reconoce por su id. */
const BRANCH_ADMINISTRACION = 32;

/** branch_id del portal → sucursal del sistema de origen. */
export const BRANCH_A_ERP = { 2: 5, 4: 1, 25: 2, 27: 3, 28: 4, 29: 7, 30: 6 };

/**
 * La ubicación con la que se mueve el inventario de cada sucursal. Leída del
 * propio sistema el 2026-08-06 y no adivinada: son numeraciones distintas de
 * las de sucursal, y la equivocada apunta a otro almacén sin dar error.
 * Bodega tiene dos (1 BODEGA, 2 BODEGA DE VENCIDOS); acá va la de operación,
 * porque la de vencidos es a donde llega lo descartado, no de donde sale.
 */
export const ERP_UBICACION_POR_SUCURSAL = { 1: 3, 2: 4, 3: 5, 4: 6, 5: 7, 6: 1, 7: 8 };

/**
 * El ÁREA DE VENCIDOS de las sucursales que la tienen (espejo de
 * `erp_sucursal_map.inv_ubicaciones` con `isVencidos: true`). Hoy sólo Bodega.
 * Desde el 2026-12-02 un descarte de Bodega puede salir de ahí: lo vencido se
 * aparta primero en esa área y después se descarta desde ella.
 */
export const ERP_UBICACION_VENCIDOS_POR_SUCURSAL = { 6: 2 };

/**
 * El código corto con que cada sala se nombra donde no cabe el nombre: el
 * código del pedido impreso en la hoja de despacho (`03-120826-2-S5`) y la
 * clave del traslado en el kardex (`P102-S5-H1-I71445`).
 *
 * **La autoridad es `erp_sucursal_map.codigo` en la base** —con CHECK de forma
 * y UNIQUE—, que es de donde lo lee `planificar_traslado_pedido` al armar la
 * clave. Esto es el espejo para el frontend, igual que `ERP_NAMES` y
 * `BRANCH_A_ERP`. Si se agrega una sala hay que tocar los dos.
 *
 * Ojo con lo que NO es: el número de la sala. `erp_sucursal_id` y el nombre se
 * separan justo en las tres últimas, así que armarlo con el id da «S7» para
 * Salud 5 y —peor— «S5» para La Popular, que se lee como otra sala que sí
 * existe. Ver la memoria `la numeración de sala del ERP no es su nombre`.
 */
export const ERP_CODIGOS = { 1: 'S1', 2: 'S2', 3: 'S3', 4: 'S4', 5: 'PO', 6: 'BO', 7: 'S5' };

// Las cuatro constantes de arriba vivían dentro de `DashboardView` —
// `MM_ERP_NAMES`, `MM_ERP_ORDER`, `MM_BRANCH_TO_ERP`,
// `ERP_UBICACION_POR_SUCURSAL`— porque hasta el 2026-08-11 sus únicos
// consumidores eran las baldosas del tablero. Ese día «Solicitudes de
// Sucursal» estrenó el botón «Nueva solicitud», que abre los MISMOS
// formularios y necesita los MISMOS mapas: copiarlos allá habría dejado dos
// listas a mano que se desincronizan a la primera sucursal nueva. Y
// `MM_ERP_NAMES` ya era, carácter por carácter, una segunda copia de
// `ERP_NAMES` — se fue con la mudanza.
//
// Aquella mudanza dejó una copia atrás: `pedidoPrint.js` tenía sus propios
// `ERP_NAMES_DEFAULT`, `SUCURSALES_ORDER` y `SUCURSAL_CODES`. Se descubrió el
// 2026-08-12 justo al definir la clave del traslado — se estaba por inventar un
// cuarto código de sala sin saber que el módulo que imprime la hoja de despacho
// ya tenía el suyo, idéntico. Se mudaron acá el mismo día.

const valorDeSala = (sala) => (sala && typeof sala === 'object' ? (sala.name ?? sala.nombre ?? sala.id) : sala);

/**
 * EL ORDEN DE LAS SUCURSALES, y el único sitio donde se decide (regla del
 * usuario, 2026-12-28: «el orden debe salir bodega siempre abajo»): La Popular,
 * Salud 1, 2, 3…, cualquier otra, Bodega, Administración, Externos y lo que no
 * tiene sucursal.
 *
 * Es una regla y no una lista escrita: `tests/unit/ordenDeSucursales.test.js`
 * falla si alguien escribe otra a mano. No es el reparto de Pedidos
 * (`SUCURSALES`, `orden_despacho`): ése decide a quién le toca primero lo que
 * no alcanza.
 *
 * Su gemela en la base es `public.orden_de_sucursal(text)`: si cambia una,
 * cambia la otra.
 *
 * Recibe el id del portal, el nombre o la fila de la sucursal.
 */
export const ordenDeSala = (sala) => {
    const valor = valorDeSala(sala);
    if (valor == null || valor === '') return 9999;
    const esId = !Number.isNaN(Number(valor));
    if (esId && Number(valor) === BRANCH_ADMINISTRACION) return 950;
    const nombre = String(esId ? (ERP_NAMES[BRANCH_A_ERP[Number(valor)]] ?? '') : valor).toLowerCase();
    if (nombre.includes('popular')) return 0;
    const salud = /^salud (\d+)/.exec(nombre);
    if (salud) return Number(salud[1]);
    if (nombre.startsWith('bodega')) return 900;
    if (nombre.startsWith('admin')) return 950;
    if (nombre.includes('externo')) return 960;
    if (nombre.startsWith('sin ')) return 9999;
    return 500;
};

/**
 * Una copia de `lista` en ese orden. `leer` saca de cada fila el id, el nombre
 * o la sucursal. Dos que no están en la regla se ordenan entre sí por su
 * nombre; las filas de una misma sucursal conservan el orden que traían.
 */
export const ordenarSucursales = (lista, leer = (x) => x) =>
    [...(lista || [])].sort((a, b) => ordenDeSala(leer(a)) - ordenDeSala(leer(b))
        || String(valorDeSala(leer(a)) ?? '').localeCompare(String(valorDeSala(leer(b)) ?? ''), 'es', { numeric: true }));

/** Las sucursales por su número del sistema de origen, en el mismo orden. */
export const ERP_ORDEN = ordenarSucursales(Object.keys(ERP_NAMES).map(Number), (id) => ERP_NAMES[id]);

/**
 * Las sucursales que venden, por su id del portal: todas las del sistema de
 * origen menos Bodega, que no vende y no tiene meta.
 */
export const SALAS_VENTA = ordenarSucursales(Object.keys(BRANCH_A_ERP).map(Number).filter((id) => BRANCH_A_ERP[id] !== ERP_BODEGA));

/** Compara dos números del sistema de origen por ese orden; el desconocido, antes de Bodega. */
export const porOrdenErp = (a, b) => ordenDeSala(ERP_NAMES[a] ?? 'otra') - ordenDeSala(ERP_NAMES[b] ?? 'otra');

// ── La lista de la base ──────────────────────────────────────────────────────
// `registrarSucursales` pone al día estas mismas listas, en el sitio: nunca se
// reemplazan. Una lista derivada se calcula al pintar, no al cargar el archivo.
const FIJAS = new Set(Object.keys(ERP_NAMES).map(Number));
const BRANCH_FIJAS = new Set(Object.keys(BRANCH_A_ERP).map(Number));
const bloqueos = new Map();
let filasPuestas = [];

const quitar = (lista, valor) => { const i = lista.indexOf(valor); if (i >= 0) lista.splice(i, 1); };

const valida = (f) => {
    const [branchId, erp] = [Number(f?.branch_id), Number(f?.erp)];
    return Number.isInteger(branchId) && branchId > 0 && Number.isInteger(erp) && erp > 0
        && !FIJAS.has(erp) && !BRANCH_FIJAS.has(branchId) && branchId !== BRANCH_ADMINISTRACION && !!f?.nombre;
};

/**
 * Pone al día las listas con las `filas` de la base. Se puede llamar las veces
 * que haga falta. Las escritas arriba mandan. Devuelve `true` si algo cambió.
 *
 * Cada fila: `{ branch_id, erp, nombre, codigo, ubicacion, en_pedidos, vende,
 * pedido_bloqueado }`.
 */
export const registrarSucursales = (filas) => {
    const buenas = (filas || []).filter(valida);
    if (JSON.stringify(buenas) === JSON.stringify(filasPuestas)) return false;
    for (const f of filasPuestas) {
        const [branchId, erp] = [Number(f.branch_id), Number(f.erp)];
        delete ERP_NAMES[erp]; delete ERP_CODIGOS[erp]; delete ERP_UBICACION_POR_SUCURSAL[erp]; delete BRANCH_A_ERP[branchId];
        [SUCURSALES, ERP_ORDEN].forEach((l) => quitar(l, erp));
        quitar(SALAS_VENTA, branchId);
    }
    bloqueos.clear();
    for (const f of buenas) {
        const [branchId, erp] = [Number(f.branch_id), Number(f.erp)];
        ERP_NAMES[erp] = f.nombre;
        BRANCH_A_ERP[branchId] = erp;
        if (f.codigo) ERP_CODIGOS[erp] = f.codigo;
        if (f.ubicacion) ERP_UBICACION_POR_SUCURSAL[erp] = Number(f.ubicacion);
        if (f.en_pedidos) SUCURSALES.push(erp);
        if (f.pedido_bloqueado) bloqueos.set(erp, f.pedido_bloqueado);
        ERP_ORDEN.push(erp);
        if (f.vende) SALAS_VENTA.push(branchId);
    }
    ERP_ORDEN.splice(0, ERP_ORDEN.length, ...ordenarSucursales(ERP_ORDEN, (id) => ERP_NAMES[id]));
    SALAS_VENTA.splice(0, SALAS_VENTA.length, ...ordenarSucursales(SALAS_VENTA));
    filasPuestas = buenas;
    return true;
};

/** El motivo por el que no recibe pedidos, en una frase; `null` si los recibe. */
export const bloqueoDePedido = (erp) => bloqueos.get(Number(erp)) ?? null;
