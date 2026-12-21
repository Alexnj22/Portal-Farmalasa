// Lo escrito sobre este módulo:
//   · `docs/RESOLUCION-DIFERENCIAS-PEDIDOS.md`  — qué pasa cuando lo despachado
//     no coincide con lo recibido: la sala propone, bodega contesta, supervisión
//     desempata. Diseñado entero; parte construido.
//   · `docs/planes-cerrados/INCIDENTE-RECEPCION-2026-08-14.md`  — la recepción de La Popular,
//     escrita el mismo día. Es el modo de falla real de esta capa.
// Bloque 6.A — capa de datos, entidad "pedidos". Extraído de
// TabPedidos.jsx: 45 llamadas supabase.from() distintas, consolidadas
// en funciones nombradas por forma de query real (varias eran
// duplicados literales — ej. 5 lookups idénticos de la sucursal de
// bodega — y quedan en una sola función acá). Extracción mecánica:
// mismo query/filtro exacto que tenía cada sitio, sin cambiar
// comportamiento. Los dos fetch que hacían paginación manual con un
// while-loop (pedido_items, pedido_item_eventos) ahora usan
// fetchAllRows (utils/supabaseUtils.js), el helper que ya existe en el
// proyecto para esto.
import { estaIngresando } from '../utils/ingresoDePedido';
import { supabase } from '../supabaseClient';
import { marcarRastreoDeFondo as marcarRastreoEnPlataforma, hayRastreoDeFondo as hayRastreoEnPlataforma } from '@plataforma/rastreoRuta';
import { fetchAllRows } from '../utils/supabaseUtils';
import { anotar, conBitacora } from './audit';

// ── Sucursal / ERP lookups ──────────────────────────────────────────────────

export function fetchEmployeeBranchId(userId) {
    return supabase.from('employees').select('branch_id').eq('id', userId).maybeSingle();
}

export function fetchSucursalIdForBranch(branchId) {
    return supabase.from('erp_sucursal_map').select('erp_sucursal_id').eq('branch_id', branchId).eq('es_bodega', false).maybeSingle();
}

// La sucursal de una sala no cambia mientras el portal está abierto, y el
// tablero la preguntaba cada vez que se montaba (cada cambio de pestaña). Se
// guarda sólo la respuesta BUENA: un fallo de red no se queda pegado.
const sucursalDeSala = new Map();
export async function sucursalDeLaSala(branchId) {
    if (branchId == null) return { data: null, error: null };
    if (sucursalDeSala.has(branchId)) return { data: sucursalDeSala.get(branchId), error: null };
    const { data, error } = await fetchSucursalIdForBranch(branchId);
    if (!error && data) sucursalDeSala.set(branchId, data);
    return { data, error };
}

// ── pedidoPrint.js (direcciones para el encabezado del PDF de despacho) ────

export function fetchErpSucursalAddressMap() {
    return supabase.from('erp_sucursal_map').select('erp_sucursal_id, branches(address)');
}

export function fetchBranchNamesForSucursales(sucIds) {
    return supabase.from('erp_sucursal_map').select('erp_sucursal_id, branch:branches!inner(name)').in('erp_sucursal_id', sucIds);
}

// ── Apoyo (personal de refuerzo) ────────────────────────────────────────────

export function fetchApoyoForPedidos(pedidoIds, sucId) {
    let q = supabase.from('pedido_apoyo')
        .select('pedido_id, erp_sucursal_id, employee_id, tipo, employees(name, first_names, last_names, photo_url)')
        .in('pedido_id', pedidoIds);
    if (sucId) q = q.eq('erp_sucursal_id', sucId);
    return q;
}

export function fetchApoyoForPedido(pedidoId, sucId) {
    let q = supabase.from('pedido_apoyo')
        .select('id, employee_id, tipo, employees(name, first_names, last_names, photo_url)')
        .eq('pedido_id', pedidoId);
    if (sucId) q = q.eq('erp_sucursal_id', sucId);
    return q;
}

// ApoioScanModal.jsx — «¿de quién es este carné?»
//
// Lo contesta el SERVIDOR. Antes filtraba `employees` por `code`, y filtrar por
// una columna exige poder leerla: desde que el código de carné es un secreto
// —es la contraseña del portal— esa consulta ya no compila.
//
// El cambio no es sólo mecánico. Un buscador de códigos es un **oráculo**: con
// códigos de 3 a 5 dígitos, quien pregunte cien mil veces reconstruye la tabla
// entera y esconder la columna no habría servido de nada. Por eso
// `identificar_por_carne` sólo contesta por gente de la sala de quien pregunta
// —que es lo que este flujo necesita, el carné está físicamente ahí—, registra
// cada intento en `intentos_identidad` y corta a los 20 fallos en 15 minutos.
export async function fetchEmployeeByKioskPin(code) {
    const { data, error } = await supabase.rpc('identificar_por_carne', {
        p_valor: String(code || '').trim(),
    });
    return { data: data?.[0] ?? null, error };
}

export function upsertPedidoApoyo(payload) {
    return conBitacora(
        supabase.from('pedido_apoyo').upsert(payload, { onConflict: 'pedido_id,erp_sucursal_id,employee_id,tipo' }),
        'PEDIDO_APOYO_REGISTRADO', payload?.pedido_id,
        { sucursal_id: payload?.erp_sucursal_id, employee_id: payload?.employee_id });
}

// ── Rutas ────────────────────────────────────────────────────────────────────

export function fetchActiveRutas(todayStartIso) {
    return supabase.from('rutas')
        .select(`id, numero, conductor_id, conductor_nombre, status, salida_at, vuelta_base_at,
                 ruta_pedidos(id, pedido_id, erp_sucursal_id, orden_entrega, entregado_at, entregado_por)`)
        .or(`status.in.(pendiente,en_ruta),and(status.eq.completada,created_at.gte.${todayStartIso})`)
        .order('created_at', { ascending: false });
}

// La entrega de cada parada, sin depender de que su ruta siga activa.
// `fetchActiveRutas` sólo trae las rutas pendientes, en curso, o completadas
// HOY —es la que alimenta el mapa en vivo—, así que al día siguiente el paso
// «Entregado» de la tarjeta se quedaba en blanco aunque el conductor lo hubiera
// marcado: el dato estaba en la base y la pantalla lo buscaba en el sitio
// equivocado. Visto el 2026-08-15 con el pedido #114, entregado a las 20:53 del
// día anterior. Va por (pedido, sucursal) porque un pedido con varias sucursales
// tiene una parada por cada una.
//
// Va por RPC y no leyendo `ruta_pedidos`: esa tabla exige permiso del módulo de
// Rutas, así que quien sólo trabaja pedidos seguía viendo el paso vacío, y
// dárselo le abriría una pestaña que no le toca. `get_pedido_entregas` autoriza
// con el mismo permiso con el que ya ve el pedido.
//
// El array se parte en tandas de 1000: PostgREST corta la RESPUESTA en 1000
// filas sin avisar, y con ≤1000 ids adentro la respuesta no puede pasarse.
export async function fetchEntregasDePedidos(pedidoIds) {
    const ids = pedidoIds ?? [];
    const tandas = [];
    for (let i = 0; i < ids.length; i += 1000) tandas.push(ids.slice(i, i + 1000));
    const res = await Promise.all(tandas.map(t => supabase.rpc('get_pedido_entregas', { p_pedido_ids: t })));
    const fallo = res.find(r => r.error);
    return { data: res.flatMap(r => r.data ?? []), error: fallo?.error ?? null };
}

export function fetchRutaLocations(rutaIds) {
    return supabase.from('ruta_locations').select('ruta_id, updated_at').in('ruta_id', rutaIds);
}

// ── Un solo escritor de GPS por ruta ─────────────────────────────────────────
// El tablero de pedidos rastrea en segundo plano al conductor de una ruta en
// curso (`usePedidosData`), y el mapa de la ruta, abierto, también escribía su
// posición: el mismo teléfono mandaba dos `upsert` por intervalo a la misma
// fila, y cada uno es un aviso de Realtime para todos los que miran. Mientras el
// rastreo de fondo esté activo para una ruta, el mapa sólo LEE.
//
// Vive acá (y no en el hook) porque el mapa también se abre desde Rutas de
// entrega, que no monta el tablero: importar el hook para leer una bandera
// arrastraría el tablero entero a esa pestaña.
//
// El estado vive en UN solo lugar, `@plataforma/rastreoRuta` —el mapa lo lee
// de ahí—; esto sólo adapta el orden de argumentos que usa el hook.
export function marcarRastreoDeFondo(rutaId, activo) {
    if (rutaId == null) return;
    marcarRastreoEnPlataforma(activo, String(rutaId));
}
/** ¿El rastreo de fondo ya escribe la posición de esta ruta? Si sí, el mapa no escribe. */
export function hayRastreoDeFondo(rutaId) {
    return rutaId != null && hayRastreoEnPlataforma(String(rutaId));
}

export function upsertRutaLocation(rutaId, lat, lng) {
    return supabase.from('ruta_locations')
        .upsert({ ruta_id: rutaId, lat, lng, updated_at: new Date().toISOString() }, { onConflict: 'ruta_id' });
}

export function fetchRutaLocationSingle(rutaId) {
    return supabase.from('ruta_locations').select('lat, lng, updated_at').eq('ruta_id', rutaId).maybeSingle();
}

// ── Escrituras de ruta: "no pasó nada" tiene que doler ──────────────────────
// Un UPDATE que RLS frena NO falla. PostgREST responde 204 sin filas y
// supabase-js entrega `{ data: null, error: null }` — byte por byte lo mismo que
// el éxito. Las dos policies (`rutas_update`, `ruta_pedidos_update`) exigen
// `can_edit` sobre `pedidos_tab_rutas`, así que a quien sólo tenía «ver» el
// botón le giraba, se apagaba, la ruta seguía igual… y encima quedaba una
// entrada en la bitácora afirmando que había arrancado, porque el
// `appendAuditLog` viene después del `if (error)` que nunca se cumplía.
//
// Pidiendo el `RETURNING` (`.select('id')`) se puede contar lo que de veras
// cambió, y "cero filas" pasa a ser un error de verdad. El arreglo va acá y no
// en cada pantalla a propósito: los cinco llamadores ya miraban `error`, así que
// lo heredan sin tocar una línea — y el que se escriba mañana también.
//
// Compromiso conocido: el `RETURNING` pasa por la policy de SELECT, que además
// de `can_view` pide scope `ALL` o una parada en la sucursal propia. Si alguien
// pudiera escribir una ruta que no puede leer, diríamos "no se pudo" sobre una
// escritura que sí ocurrió. Falla del lado seguro —y hoy no alcanza a nadie: no
// se ve la ruta, no se ve el botón— mientras que el silencio de antes era del
// lado caro.
const MSG_RUTA_SIN_EFECTO = 'No se pudo guardar el cambio en la ruta. Puede que ya no tengas permiso para gestionar rutas: vuelve a iniciar sesión. Si sigue igual, consulta con un supervisor o administrador.';

// El mecanismo, ya sin nombre de ruta: pide el `RETURNING` y trata "cero
// filas" como el fallo que es. Lo comparten las rutas y la recepción — ver
// `escrituraDeRecepcion` más abajo, que nació del mismo silencio.
async function escrituraQueDebeTocarFilas(builder, mensaje) {
    const { data, error } = await builder.select('id');
    if (error) return { data: null, error };
    if (!data?.length) return { data: null, error: new Error(mensaje) };
    return { data, error: null };
}

function escrituraDeRuta(builder) {
    return escrituraQueDebeTocarFilas(builder, MSG_RUTA_SIN_EFECTO);
}

// ── Y lo mismo en la recepción, que costó un pedido entero ──────────────────
// El 2026-08-14 en La Popular: a los cargos de sala se les había apagado
// «Gestionar» en Pedidos, así que RLS frenaba cada UPDATE de la recepción y
// devolvía exactamente lo que devuelve el éxito. La pantalla dio la llegada
// por confirmada, escribió en la bitácora y le avisó a bodega; en la base no
// quedó ni la llegada ni una sola caja. Quien recibía volvía a contar las
// mismas cajas sin entender por qué reaparecían.
//
// La lección es que la red de las rutas se escribió para las rutas y nadie la
// llevó al camino de al lado. Por eso ahora el mecanismo está aparte y las dos
// puertas lo usan. De la recepción hoy sólo queda `guardarPaginasDeSala`: el
// resto se mudó a funciones de la base (2026-10-09).
const MSG_RECEPCION_SIN_EFECTO = 'No se pudo guardar el avance de la recepción. Puede que ya no tengas permiso para gestionar pedidos: vuelve a iniciar sesión. Si sigue igual, consulta con un supervisor o administrador.';

function escrituraDeRecepcion(builder) {
    return escrituraQueDebeTocarFilas(builder, MSG_RECEPCION_SIN_EFECTO);
}

// Cambio de estado a secas, SIN bitácora: es la pieza de `iniciarRuta`,
// `completarRuta` y `completarRutaRecienCreada`, que son las que anotan. Una
// pantalla no la llama directo.
export function updateRutaStatus(rutaId, patch) {
    return escrituraDeRuta(supabase.from('rutas').update(patch).eq('id', rutaId));
}

// La bitácora la anota la capa de datos (D3 del núcleo portable): la tarjeta
// de Rutas y la de Pedidos arrancaban y cerraban la ruta con la misma
// escritura y cada una anotaba por su cuenta.
export function iniciarRuta(rutaId, contexto = {}) {
    return conBitacora(
        updateRutaStatus(rutaId, { status: 'en_ruta', salida_at: new Date().toISOString() }),
        'RUTA_INICIADA', rutaId, { ...contexto });
}

/**
 * Lo que la creación de una ruta escribe en el MISMO clic, después de
 * `crearRuta` (que ya anota `RUTA_CREADA`): arrancarla si sale ahora y guardar
 * los encargos extra. Arrancarla es la misma salida que `iniciarRuta` y se
 * anota igual (`RUTA_INICIADA`); si sólo se guardan encargos,
 * `RUTA_ENCARGOS_GUARDADOS`. Sin nada que escribir no toca la base.
 */
export function completarRutaRecienCreada(rutaId, { saleAhora = false, visitas = [] } = {}, contexto = {}) {
    const patch = {
        ...(saleAhora ? { status: 'en_ruta', salida_at: new Date().toISOString() } : {}),
        ...(visitas.length > 0 ? { visitas } : {}),
    };
    if (Object.keys(patch).length === 0) return Promise.resolve({ data: null, error: null });
    return conBitacora(updateRutaStatus(rutaId, patch),
        saleAhora ? 'RUTA_INICIADA' : 'RUTA_ENCARGOS_GUARDADOS', rutaId,
        { ...contexto, al_crear: true, encargos: visitas.length || undefined });
}

export function completarRuta(rutaId, contexto = {}) {
    return conBitacora(
        updateRutaStatus(rutaId, { status: 'completada', vuelta_base_at: new Date().toISOString() }),
        'RUTA_COMPLETADA', rutaId, { ...contexto });
}

// `pos` = `{ lat, lng }` del teléfono al entregar (o null): queda en la parada
// y en las bolsas de traslado de esa sala, que se entregan con ella (disparador
// `ruta_entregar_bolsas_de_parada`).
export function updateRutaPedidoEntregado(stopId, userId, contexto = {}, pos = null) {
    const donde = pos?.lat != null && pos?.lng != null ? { entregado_lat: pos.lat, entregado_lng: pos.lng } : {};
    return conBitacora(escrituraDeRuta(
        supabase.from('ruta_pedidos')
            .update({ entregado_at: new Date().toISOString(), entregado_por: userId, ...donde })
            .eq('id', stopId)
    ), 'RUTA_PARADA_ENTREGADA', stopId, { ...contexto });
}

// Extraído de TabRutas.jsx (5 de sus 7 sitios reutilizan funciones ya
// definidas arriba: updateRutaStatus, updateRutaPedidoEntregado,
// fetchBranchNamesForSucursales, fetchBranchIdForSucursal).
//
// Dos consultas y no una (2026-10-08). Con un solo `.limit(50)` sobre todas,
// una ruta ACTIVA vieja —pendiente o con alerta desde hace días— quedaba detrás
// de 50 completadas más nuevas y desaparecía de la pestaña sin que nadie la
// hubiera cerrado. Las activas van todas (paginadas: el tope de 1000 de
// PostgREST no avisa) y de las completadas, las 50 más recientes.
const RUTAS_SELECT = `
    id, numero, conductor_id, conductor_nombre, status,
    salida_at, vuelta_base_at, distancia_total_m, duracion_estimada_min, created_at,
    ruta_pedidos (
      id, pedido_id, erp_sucursal_id, orden_entrega,
      distancia_desde_anterior_m, duracion_desde_anterior_min,
      entregado_at, entregado_por, confirmado_suc_at, discrepancia, firma_sala_at
    )
`;
export async function fetchRutasConParadas() {
    const [activas, completadas] = await Promise.all([
        fetchAllRows(() => supabase.from('rutas').select(RUTAS_SELECT)
            .in('status', ['pendiente', 'en_ruta', 'con_alerta'])
            .order('created_at', { ascending: false }).order('id'), { completo: true }),
        supabase.from('rutas').select(RUTAS_SELECT)
            .eq('status', 'completada')
            .order('created_at', { ascending: false })
            .limit(50),
    ]);
    if (activas === null) return { data: null, error: new Error('No se pudieron leer las rutas activas.') };
    if (completadas.error) return { data: null, error: completadas.error };
    const data = [...activas, ...(completadas.data ?? [])]
        .sort((a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')));
    return { data, error: null };
}

/** Una sola ruta con sus paradas, por id (el mapa abierto y el detalle de la app). */
export function fetchRutaConParadas(rutaId) {
    return supabase.from('rutas').select(RUTAS_SELECT).eq('id', rutaId).maybeSingle();
}

export function fetchPedidoNumerosByIds(pedidoIds) {
    return supabase.from('pedidos').select('id, numero').in('id', pedidoIds);
}

// ── pedido_items ─────────────────────────────────────────────────────────────

const ITEMS_SELECT = `
    id, erp_sucursal_id, erp_product_id, cantidad_asignada, cantidad_enviada, cantidad_recibida,
    status, nota_diferencia, error_tipo, received_at, received_by, lotes_asignados, agotamiento,
    sin_stock, revision_minmax, falta_caja, caja_especial, es_extra,
    factor, dispatch_tipo, dispatch_factor, dispatch_multiplo,
    max_qty_snapshot, stock_packs_snapshot,
    resolucion_status, resolucion_tipo, resolucion_nota, caja_devolucion,
    resuelto_por, resuelto_at, confirmado_suc_por, confirmado_suc_at,
    rechazado_por, rechazado_at, nota_rechazo,
    products ( nombre, es_antibiotico, laboratorios ( nombre ), product_precios ( factor, activo, descripcion, presentaciones!id_presentacion ( tipo ) ), dispatch_rules ( dispatch_label ) ),
    presentaciones!erp_presentacion_id ( tipo )
`;

// Pedidos con >1000 items existen en producción — paginado con fetchAllRows
// (antes era un while-loop manual duplicado con el de pedido_item_eventos).
//
// `completo: true`: si falla CUALQUIER página devuelve `null`, no la mitad. Con
// estos renglones se cuentan las cajas al finalizar y se arma el PDF; una lista
// a medias se veía igual que una entera y FINALIZAR guardaba cero cajas
// especiales sobre un pedido que las tenía (2026-10-08).
export function fetchPedidoItemsAll(pedidoId, sucFilter) {
    return fetchAllRows(() => {
        let q = supabase.from('pedido_items').select(ITEMS_SELECT).eq('pedido_id', pedidoId);
        if (sucFilter) q = q.eq('erp_sucursal_id', sucFilter);
        // Orden FIJO: sin él, entre una página y la siguiente la base puede
        // devolver las filas en otro orden y un pedido de más de 1000 renglones
        // carga filas repetidas y le faltan otras, sin error (2026-10-07).
        return q.order('id');
    }, { completo: true });
}

export function fetchPedidoItemEventosAll(pedidoId, sucFilter) {
    return fetchAllRows(() => {
        let q = supabase.from('pedido_item_eventos')
            .select('id, pedido_item_id, tipo, resolucion_tipo, nota, hecho_por, created_at')
            // `id` desempata: dos eventos del mismo instante podían cambiar de
            // página entre una lectura y la siguiente (el mismo defecto que ya
            // se corrigió arriba en los renglones).
            .eq('pedido_id', pedidoId).order('created_at', { ascending: true }).order('id');
        if (sucFilter) q = q.eq('erp_sucursal_id', sucFilter);
        return q;
    }, { completo: true });
}

/**
 * Si el producto lleva etiqueta de despacho propia (la «CAJA» de Electrolit).
 *
 * Vive acá y no repetido en cada vista porque la forma del dato **no es la que
 * parece**: `dispatch_rules.erp_product_id` es UNIQUE, así que PostgREST trata
 * el embed como uno-a-uno y devuelve un OBJETO, no un arreglo. El código hacía
 * `dispatch_rules?.[0]?.dispatch_label` —indexar un objeto— y daba `undefined`
 * siempre: medido sobre un pedido real, **0 de 378 filas** lo derivaron bien.
 *
 * La consecuencia no era cosmética: `isAdicional()` nunca reconocía las cajas
 * de Electrolit, así que se colaban dentro de las hojas numeradas en vez de ir
 * al bloque aparte del PDF. Lo destapó generar un pedido de Salud 3 con 11
 * hojas — el de Salud 5 no lo mostró porque sus Electrolit no tenían existencia.
 *
 * Acepta las dos formas a propósito: si algún día se cae la restricción única,
 * PostgREST pasaría a devolver arreglo y esto seguiría funcionando.
 */
export function tieneEtiquetaDeDespacho(row) {
    const reglas = row?.products?.dispatch_rules;
    const label = Array.isArray(reglas) ? reglas[0]?.dispatch_label : reglas?.dispatch_label;
    return !!label;
}

// ── Confirmación de lo que sale, y su verificación contra el sistema ────────
//
// Al finalizar hay que decir qué se envía de verdad: puede salir menos que lo
// asignado, más, o nada. Lo normal es que salga lo asignado, así que sólo
// viajan las EXCEPCIONES — pedirle a alguien que confirme 476 productos uno por
// uno es pedirle que apriete "sí" 476 veces, que no confirma nada.
//
// `ajustes`: [{ pedido_item_id, cantidad_enviada, motivo }]
export function confirmarEnvioPedido(pedidoId, sucId, ajustes = []) {
    return supabase.rpc('confirmar_envio_pedido', {
        p_pedido_id: pedidoId, p_sucursal_id: sucId, p_ajustes: ajustes,
    });
}

/**
 * Verifica el pedido contra el sistema SIN escribir nada, y devuelve el id de
 * la corrida. Tarda ~40 s para una sucursal grande, así que responde enseguida
 * y sigue trabajando por su cuenta: el resultado se lee después con
 * `fetchTrasladoErp`.
 *
 * Se dispara al ABRIR el modal de finalizar, no al llegar a la pantalla de
 * confirmación: mientras quien despacha cuenta cajas y reparte páginas, la
 * verificación ya viene corriendo y llega hecha.
 */
export async function lanzarSimulacroTraslado(pedidoId, sucId) {
    const { data, error } = await supabase.functions.invoke('trasladar-pedido-erp', {
        body: { pedido_id: pedidoId, erp_sucursal_id: sucId, simulacro: true, background: true },
    });
    if (error) {
        // El motivo real viaja en el cuerpo; sin leerlo todo fallo se ve como un
        // "non-2xx status code" indistinguible.
        try {
            const cuerpo = await error.context?.json?.();
            if (cuerpo) return { trasladoId: null, error: cuerpo.error ?? 'No se pudo verificar.' };
        } catch { /* el cuerpo no era JSON */ }
        return { trasladoId: null, error: error.message ?? 'No se pudo verificar.' };
    }
    return { trasladoId: data?.traslado_id ?? null, error: null };
}

export function fetchTrasladoErp(id) {
    return supabase.from('pedido_traslado_erp')
        .select('id, estado, productos, lineas, hallazgos, ms_total, error_msg')
        .eq('id', id).maybeSingle();
}

/**
 * Saca el pedido de bodega en el sistema: un traslado por producto.
 *
 * Se dispara al finalizar y no bloquea nada — responde enseguida y sigue en
 * segundo plano, porque 900 productos no entran en una respuesta. El avance
 * vive en `pedido_traslado_erp` y el detalle en `pedido_traslado_linea`.
 *
 * Se niega si las hojas guardadas no son las del PDF impreso: el traslado lleva
 * el número de hoja adentro y una hoja equivocada es peor que ninguna.
 */
export async function despacharTrasladoPedido(pedidoId, sucId) {
    const { data, error } = await supabase.functions.invoke('trasladar-pedido-erp', {
        body: {
            pedido_id: pedidoId, erp_sucursal_id: sucId,
            accion: 'enviar', simulacro: false, background: true,
        },
    });
    if (error) {
        try {
            const cuerpo = await error.context?.json?.();
            if (cuerpo) return { ok: false, error: cuerpo.error ?? 'No se pudo despachar.', codigo: cuerpo.codigo };
        } catch { /* el cuerpo no era JSON */ }
        return { ok: false, error: error.message ?? 'No se pudo despachar.' };
    }
    return { ok: true, ...data };
}

/**
 * «No reenviar»: bodega decide que unas cajas especiales que la sala reportó
 * como no llegadas ya no se mandan.
 *
 * Si el producto salió en un traslado, la función lo ANULA en el sistema —que
 * devuelve la existencia a Bodega— y sólo después lo cierra en el portal. Si
 * no salió, sólo lo cierra. Van las etiquetas de TODAS las cajas del producto:
 * uno que viajó en dos cajas y del que llegó una se rechaza (`PARCIAL`), porque
 * anular su traslado regresaría también la que la sala tiene.
 *
 * Nunca lanza: devuelve `{ ok, error?, codigo? }`.
 */
export async function noReenviarEspeciales(pedidoId, sucId, labels) {
    try {
        const { data, error } = await supabase.functions.invoke('no-reenviar-pedido-erp', {
            body: { pedido_id: pedidoId, erp_sucursal_id: sucId, labels, simulacro: false },
        });
        if (!error) return data ?? { ok: false, error: 'El servidor no devolvió respuesta.' };
        try {
            const cuerpo = await error.context?.json?.();
            if (cuerpo) return cuerpo;
        } catch { /* el cuerpo no era JSON */ }
        return { ok: false, error: error.message ?? 'No se pudo cancelar el reenvío.' };
    } catch (e) {
        return { ok: false, error: e?.message ?? String(e) };
    }
}

/**
 * Vuelve a mandar desde Bodega los productos del pedido que NUNCA salieron
 * —su renglón quedó en error sin traslado—. Sólo Bodega: la función lo exige.
 * Espera el resultado (son pocos renglones) para que la recepción que sigue
 * encuentre los traslados ya creados.
 *
 * Nunca lanza: `{ ok, codigo?, error?, en_esta_corrida?, fallidas? }`.
 * `NADA_QUE_REENVIAR` no es un fallo: no había nada sin salir.
 */
export async function reenviarNoSalidos(pedidoId, sucId) {
    try {
        const { data, error } = await supabase.functions.invoke('trasladar-pedido-erp', {
            body: {
                pedido_id: pedidoId, erp_sucursal_id: sucId,
                accion: 'enviar', simulacro: false, background: false, reenviar: true,
            },
        });
        if (!error) return { ok: true, ...data };
        try {
            const cuerpo = await error.context?.json?.();
            if (cuerpo) return { ok: false, error: cuerpo.error ?? 'No se pudo reenviar.', codigo: cuerpo.codigo };
        } catch { /* el cuerpo no era JSON */ }
        return { ok: false, error: error.message ?? 'No se pudo reenviar.' };
    } catch (e) {
        return { ok: false, error: e?.message ?? String(e) };
    }
}

/**
 * Ingresa en la sucursal lo que ya salió de bodega.
 *
 * `hoja` recibe una hoja entera; `itemIds` recibe productos sueltos —el que la
 * sala va a vender antes de terminar de contar la caja—. Como cada producto
 * viaja en su propio traslado, cualquiera de las dos formas recibe traslados
 * COMPLETOS: no depende de que el sistema soporte recepción parcial, que no la
 * soporta.
 *
 * `enSegundoPlano` decide QUIÉN espera, y la respuesta cambia con él:
 *
 *   · sin él (por omisión) se espera el resultado completo — `recibidas`,
 *     `pedidas`, `completo` y los fallos. Es lo que necesita quien recibe UN
 *     producto para venderlo ya: sin saber si entró, no puede facturarlo.
 *   · con él vuelve un `{ ok: true, en_segundo_plano: true, pedidas }` en cuanto
 *     el encargo queda tomado, y el trabajo sigue del lado del servidor. Es para
 *     confirmar una hoja o el pedido entero: 35 productos son 18-45 s medidos, y
 *     la sala no tiene por qué mirar la pantalla mientras tanto. El resultado se
 *     lee después en la tarjeta del pedido («en el inventario» / «sin ingresar»).
 *
 * Que el trabajo siga aunque la sala pierda el internet no es un accidente: la
 * función corre en el servidor, no en el navegador. Lo único que se pierde es la
 * respuesta.
 */
export async function recibirTrasladoPedido(pedidoId, sucId, { hoja = null, itemIds = [], enSegundoPlano = false } = {}) {
    const { data, error } = await supabase.functions.invoke('trasladar-pedido-erp', {
        body: {
            pedido_id: pedidoId, erp_sucursal_id: sucId, accion: 'recibir',
            ...(hoja != null ? { hoja } : {}),
            ...(itemIds.length ? { pedido_item_ids: itemIds } : {}),
            ...(enSegundoPlano ? { background: true } : {}),
        },
    });
    if (error) {
        try {
            const cuerpo = await error.context?.json?.();
            if (cuerpo) return { ok: false, error: cuerpo.error ?? 'No se pudo recibir.', codigo: cuerpo.codigo, ...cuerpo };
        } catch { /* el cuerpo no era JSON */ }
        return { ok: false, error: error.message ?? 'No se pudo recibir.' };
    }
    return { ok: true, ...data };
}

/**
 * El estado del traslado de VARIOS pedidos, en una sola consulta.
 *
 * Una por tarjeta serían N viajes para pintar un badge. Se filtra al despacho
 * real —el simulacro es diagnóstico y no es lo que la tarjeta cuenta—.
 */
//
// Hay UNA fila por intento, no por sala: un despacho que falló y se reintentó
// deja dos. Sin orden, la que ganaba en el tablero era la que la base devolviera
// última, y una sala ya despachada podía mostrar «no salió» del intento viejo.
// Van del más viejo al más nuevo para que, al indexarlas por sala, gane el
// último intento.
export function fetchTrasladosDePedidos(pedidoIds) {
    return supabase.from('pedido_traslado_erp')
        .select('pedido_id, erp_sucursal_id, estado, lineas, productos, hallazgos, error_msg, created_at')
        .in('pedido_id', pedidoIds)
        .eq('modo', 'real').eq('paso', 'enviar')
        .order('created_at', { ascending: true }).order('id');
}

/**
 * ¿Lo que la sala dio por recibido está en el inventario?
 *
 * Confirmar una recepción escribe en dos sitios y el segundo —el que mueve
 * existencias— puede fallar solo, a propósito: un tropiezo del otro lado no
 * puede deshacer un conteo que ya se guardó. O sea que «lo conté y NO entró»
 * existe por diseño, y es el único estado que deja a la sala sin poder
 * facturar. Esto es lo que le permite a la tarjeta decirlo.
 *
 * Una llamada para las N tarjetas: devuelve una fila por (pedido, sucursal), no
 * una por renglón, así que no se acerca al corte de 1000.
 */
export function fetchResumenIngresoPedidos(pedidoIds) {
    return supabase.rpc('resumen_ingreso_pedidos', { p_pedido_ids: pedidoIds });
}

/**
 * Qué renglón no entró al inventario y por qué: producto, cantidad y el motivo
 * que dejó el intento. El resumen de arriba sólo cuenta, y «1 sin ingresar»
 * sin nombre vivió seis semanas en #135 y #136 sin que nadie supiera qué era.
 * Mismo criterio que `sin_ingresar`, así que lista y número no discrepan.
 */
export function fetchDetalleSinIngresar(pedidoIds) {
    return supabase.rpc('detalle_sin_ingresar', { p_pedido_ids: pedidoIds });
}

/**
 * Los renglones que hay que reintentar, para mandarlos EXPLÍCITOS.
 *
 * Sin lista, la recepción toma todo lo pendiente de la sucursal — y ahí
 * entrarían al inventario renglones que la sala todavía no contó, que es el
 * defecto inverso al que se está arreglando.
 */
export async function fetchItemsSinIngresar(pedidoId, sucId) {
    const { data, error } = await supabase.rpc('items_sin_ingresar', {
        p_pedido_id: pedidoId, p_sucursal_id: sucId,
    });
    return { itemIds: data ?? [], error };
}

/**
 * ¿Está entrando al inventario ahora mismo lo de esta sala? Lee UNA fila —el
 * último producto que se movió—, del pedido y la sucursal. Si no se pudo leer,
 * `ingresando` es false y va el `error`: la tarjeta queda como antes.
 */
export async function fetchIngresoEnCurso(pedidoId, sucId) {
    const { data, error } = await supabase.from('pedido_traslado_linea')
        .select('estado, updated_at')
        .eq('pedido_id', pedidoId).eq('erp_sucursal_id', sucId)
        .in('estado', ['recibiendo', 'recibida'])
        .order('updated_at', { ascending: false }).limit(1).maybeSingle();
    if (error) console.error('fetchIngresoEnCurso:', error.message);
    return { ingresando: !error && estaIngresando(data), error };
}

/** El avance del traslado de una sucursal, por estado y por hoja. */
export async function fetchResumenTraslado(pedidoId, sucId) {
    const { data, error } = await supabase.rpc('resumen_traslado_pedido', {
        p_pedido_id: pedidoId, p_sucursal_id: sucId,
    });
    return { resumen: data ?? null, error };
}

// ── pedido_sucursal_status ──────────────────────────────────────────────────
// Lectura genérica (mismo par pedido_id, erp_sucursal_id; cambian las columnas)
// y la única escritura directa que queda: `paginas`.

export function fetchPedidoSucursalStatus(pedidoId, sucId, columns) {
    return supabase.from('pedido_sucursal_status').select(/** @type {'*'} */ (columns))
        .eq('pedido_id', pedidoId).eq('erp_sucursal_id', sucId).maybeSingle();
}

// La ÚNICA columna de la sala que el navegador puede escribir directo
// (2026-10-09, migración `columnas_del_navegador_fase_2`): las hojas tal como
// se imprimieron. Todo lo demás de `pedido_sucursal_status` y de `pedido_items`
// va por las funciones de un paso (`pasosDelPedido`, `llegadaDePedido`,
// `recepcion`). Por eso no recibe un patch: un setter genérico invitaba a
// mandar otra columna, que hoy daría «permission denied».
//
// Se anota (`PEDIDO_HOJAS_GUARDADAS`): son las hojas con las que la sala va a
// contar y recibir, y sin ellas el traslado no sale — si un pedido aparece con
// hojas distintas a las impresas, la bitácora dice cuándo y quién las fijó.
export function guardarPaginasDeSala(pedidoId, sucId, paginas) {
    return conBitacora(escrituraDeRecepcion(
        supabase.from('pedido_sucursal_status').update({ paginas })
            .eq('pedido_id', pedidoId).eq('erp_sucursal_id', sucId)
    ), 'PEDIDO_HOJAS_GUARDADAS', pedidoId, {
        sucursal: sucId,
        hojas: Array.isArray(paginas) ? paginas.length : null,
    });
}

// ── Pausas / asistencia ──────────────────────────────────────────────────────

export function fetchPausaHistorial(pedidoId, sucId) {
    return supabase.from('pedido_pausa_historial').select('razon').eq('pedido_id', pedidoId).eq('erp_sucursal_id', sucId);
}

export function fetchAttendancePunches(employeeId, sinceIso) {
    return supabase.from('attendance').select('type, timestamp')
        .eq('employee_id', employeeId).in('type', ['OUT_LUNCH', 'IN_LUNCH'])
        .gte('timestamp', sinceIso).order('timestamp', { ascending: false }).limit(10);
}

// ── TabGenerar.jsx (6 sitios) ─────────────────────────────────────────────────

export function fetchActiveEmployeesBasic() {
    return supabase.from('employees').select('id, first_names, last_names').eq('status', 'ACTIVO');
}

export function fetchPedidoNumero(pedidoId) {
    return supabase.from('pedidos').select('numero').eq('id', pedidoId).single();
}

export function fetchPedidoIdsSinceExcluding(monthStartIso, excludeId) {
    return supabase.from('pedidos').select('id').gte('created_at', monthStartIso).neq('id', excludeId);
}

export function fetchPedidoSucursalStatusForPedidos(pedidoIds, sucIds) {
    return supabase.from('pedido_sucursal_status').select('erp_sucursal_id')
        .in('pedido_id', pedidoIds).in('erp_sucursal_id', sucIds);
}

// `dispatch_rules(dispatch_label)` no es decorativo: junto con `caja_especial`
// es lo que `isAdicional()` mira para separar el bloque "CAJAS ADICIONALES" del
// PDF de la tabla numerada. Sin traerlo, la captura de hojas metía las cajas de
// Electrolit dentro de las hojas numeradas y las que se guardaban dejaban de
// ser las que se imprimieron (auditoría 2026-08-11).
//
// Y va paginado por el mismo motivo: acá se decide qué producto cae en qué
// hoja, así que un corte silencioso a las 1000 filas no daría un error — daría
// hojas incompletas, que es el mismo defecto por otra puerta. Hoy la sucursal
// más grande ronda las 520 filas, pero el margen no es una garantía.
// Devuelve el array directo (no `{ data }`), como todo lo que pasa por el helper.
export function fetchPedidoItemsForPrintCapture(pedidoId, sucId) {
    return fetchAllRows(() => supabase.from('pedido_items')
        .select('id, factor, dispatch_factor, dispatch_tipo, cantidad_asignada, lotes_asignados, sin_stock, caja_especial, products(nombre, es_antibiotico, laboratorios(nombre), dispatch_rules(dispatch_label))')
        .eq('pedido_id', pedidoId).eq('erp_sucursal_id', sucId).gt('cantidad_asignada', 0)
        // Orden fijo para que la paginación no repita ni pierda renglones.
        .order('id'));
}

// ── CrearRutaModal.jsx (6 sitios — 2 de ellos reutilizan updateRutaStatus y
// fetchBranchIdForSucursal ya definidos arriba) ─────────────────────────────

export function fetchEmployeeDriverInfo(userId) {
    return supabase.from('employees').select('first_names, last_names, photo_url').eq('id', userId).maybeSingle();
}

export function fetchPedidosDisponiblesParaRuta() {
    return supabase.from('pedidos').select('id, numero')
        .in('status', ['confirmado', 'enviado', 'parcial']).order('numero');
}

// Las salas que se pueden poner en una ruta NUEVA: preparadas, que no
// salieron en ninguna ruta y que no llegaron (2026-10-07).
//
// Antes traía TODA sala finalizada de la historia y el modal sólo cruzaba
// contra los pedidos abiertos, así que ofrecía salas que ya iban en otra
// ruta, ya entregadas o ya recibidas: medido en producción ese día, el modal
// ofrecía 3 y sólo 1 se podía despachar. Regla del usuario: *«si el pedido ya
// se fue en una ruta, está entregado o recibido, no debe poderse agregar en
// otra ruta»*.
//
// Y sin acotar por pedido leía las 186 filas finalizadas de la historia, que
// al pasar de 1000 se habrían truncado en silencio (CLAUDE.md, límite de
// PostgREST). Acotado a los pedidos abiertos son unas pocas: siete salas como
// mucho por pedido.
// Los reenvíos de cajas faltantes que esperan ruta (2026-10-07): ciclos de
// `reenvios_historial` sin `sent_at`. Salen ARRIBA en «Nueva ruta», ya
// marcados — regla del usuario: el reenvío va en otra ruta y como prioridad.
//
// Se filtra en la base por contención (`@> [{"sent_at": null}]`), así que
// llegan sólo las salas con algo pendiente, de pedidos de cualquier estado:
// un pedido «completado» puede deber una caja. Y se descartan los ciclos que
// ya están en una ruta que todavía no salió, para no ofrecerlos dos veces.
export async function fetchReenviosPorDespachar() {
    const { data, error } = await supabase.from('pedido_sucursal_status')
        .select('pedido_id, erp_sucursal_id, reenvios_historial, pedidos!inner(numero, status)')
        // `.contains()` con un arreglo lo manda como arreglo de Postgres
        // (`{…}`) y sobre `jsonb` falla: «invalid input syntax for type json».
        .filter('reenvios_historial', 'cs', JSON.stringify([{ sent_at: null }]))
        .neq('pedidos.status', 'anulado');
    if (error) return { data: null, error };
    const filas = data ?? [];
    if (!filas.length) return { data: [], error: null };
    const { data: enRuta, error: e2 } = await supabase.from('ruta_pedidos')
        .select('pedido_id, erp_sucursal_id, reenvio_ciclo')
        .in('pedido_id', [...new Set(filas.map(f => f.pedido_id))])
        .not('reenvio_ciclo', 'is', null);
    if (e2) return { data: null, error: e2 };
    const tomados = new Set((enRuta ?? []).map(r => `${r.pedido_id}__${r.erp_sucursal_id}__r${r.reenvio_ciclo}`));
    const out = [];
    for (const f of filas) {
        for (const c of /** @type {any[]} */ (Array.isArray(f.reenvios_historial) ? f.reenvios_historial : [])) {
            if (!c || c.sent_at || c.arrived_at) continue;
            const key = `${f.pedido_id}__${f.erp_sucursal_id}__r${c.ciclo}`;
            if (tomados.has(key)) continue;
            out.push({
                key, pedido_id: f.pedido_id, erp_sucursal_id: f.erp_sucursal_id, numero: f.pedidos?.numero,
                reenvio_ciclo: c.ciclo, cajas: c.cajas ?? [], electrolits: c.electrolits ?? 0, especiales: c.especiales ?? [],
            });
        }
    }
    return { data: out, error: null };
}

export async function fetchSalasListasParaRuta(pedidoIds) {
    const ids = [...new Set(pedidoIds ?? [])];
    if (!ids.length) return { data: [], error: null };
    const [pss, enRuta] = await Promise.all([
        supabase.from('pedido_sucursal_status')
            .select('pedido_id, erp_sucursal_id, total_cajas, cajas_electrolit, cajas_especiales, finalizado_at')
            .in('pedido_id', ids)
            .not('finalizado_at', 'is', null)
            .is('llegada_fisica_at', null)
            .is('recibido_erp_at', null),
        supabase.from('ruta_pedidos').select('pedido_id, erp_sucursal_id').in('pedido_id', ids),
    ]);
    if (pss.error)    return { data: null, error: pss.error };
    if (enRuta.error) return { data: null, error: enRuta.error };
    const yaSalieron = new Set((enRuta.data ?? []).map(r => `${r.pedido_id}__${r.erp_sucursal_id}`));
    return { data: (pss.data ?? []).filter(r => !yaSalieron.has(`${r.pedido_id}__${r.erp_sucursal_id}`)), error: null };
}

export function fetchSucursalesConCoords() {
    return supabase.from('erp_sucursal_map')
        .select('erp_sucursal_id, es_bodega, branch:branches!inner(settings, name)')
        .order('erp_sucursal_id');
}

// ── Llamadas que vivían en las pantallas (F3 del núcleo portable) ──────────
// Reciben los parámetros de la función tal cual y devuelven `{ data, error }`.

/** Crea una ruta de reparto con sus paradas; devuelve su id. */
export async function crearRuta(params) {
    const res = await supabase.rpc('crear_ruta', params);
    if (!res.error) anotar('RUTA_CREADA', res.data, {
        conductor: params?.p_conductor_nombre,
        paradas:   (params?.p_paradas || []).length,
    });
    return res;
}

/** Lo que necesita cada sala antes de generar un pedido (`p_sucursal_ids`). */
export const fetchTableroParaGenerarPedido = (params) => supabase.rpc('get_pedido_generar_dashboard', params);

/** La vista previa del pedido para las salas elegidas. */
export const fetchVistaPreviaDePedido = (params) => supabase.rpc('get_pedido_preview', params);

/** Confirma un pedido con sus renglones; devuelve su id. */
export async function confirmarPedido(params, contexto = {}) {
    const res = await supabase.rpc('confirm_pedido', params);
    if (!res.error) {
        const pedidoId = res.data;
        const detalles = (numero) => ({
            sucursales:  params?.p_sucursal_ids ?? [],
            items_count: (params?.p_items || []).length,
            numero,
            ...contexto,
        });
        // El número se lee aparte y por detrás: la anotación no demora la
        // respuesta, y sin número igual queda la entrada.
        fetchPedidoNumero(pedidoId)
            .then(({ data }) => anotar('GENERAR_PEDIDO', pedidoId, detalles(data?.numero)))
            .catch(() => anotar('GENERAR_PEDIDO', pedidoId, detalles(undefined)));
    }
    return res;
}

/** Asigna los códigos de cada sala dentro de un pedido. */
export const iniciarCodigosDeSucursalesDelPedido = (params) => supabase.rpc('init_pedido_sucursal_codigos', params);

/** Los indicadores de pedidos en un rango (`p_desde`, `p_hasta`). */
export const fetchIndicadoresDePedidos = (params) => supabase.rpc('get_pedido_kpis', params);

/** Por qué se pausaron los pedidos en un rango (`p_desde`, `p_hasta`). */
export const fetchRazonesDePausa = (params) => supabase.rpc('get_pausa_razones_stats', params);

// ── Las consultas del tablero de pedidos (F3 del núcleo portable) ───────────
// Vivían dentro de `usePedidosData.js`. Reciben los parámetros tal cual.

/** Los pedidos en curso, con su estado por sala. */
export const fetchPedidosEnCurso = () => supabase.rpc('get_pedidos_en_curso');

/** Cuántos renglones tiene cada pedido y en qué estado (`p_pedido_ids`). */
export const fetchResumenDeRenglonesPorPedido = (params) => supabase.rpc('get_pedido_item_stats', params);

/** Mueve la etapa de un pedido en una sala (preparación, envío, llegada…). */
export const avanzarEtapaDePedidoEnSala = (params) => supabase.rpc('update_pedido_sucursal_lifecycle', params);

/** Anula un pedido. */
export const anularPedido = (params) => supabase.rpc('anular_pedido', params);

/** Anula sólo la parte de UNA sala (sin iniciar); las demás salas siguen. */
export const anularPedidoDeSala = (params) => supabase.rpc('anular_pedido_sucursal', params);

/** Resuelve la novedad de un renglón de pedido. */
export const resolverRenglonDePedido = (params) => supabase.rpc('resolve_pedido_item', params);

/** El estado de una ruta de reparto ('pendiente' | 'en_ruta' | 'completada'); lo usa el rastreo de fondo de la app. */
export const fetchEstadoDeRuta = (rutaId) => supabase.from('rutas').select('status').eq('id', rutaId).maybeSingle();


/**
 * La ruta de reparto que esta persona tiene EN CURSO ahora (la más reciente),
 * o null. La usa la app al abrir y al volver al frente: si la ruta se inició en
 * el portal, el teléfono de quien conduce empieza a marcar sin tener que abrir
 * su pantalla. Una sola fila.
 */
export const fetchRutaEnCursoDeConductor = (empleadoId) => supabase.from('rutas')
    .select('id')
    .eq('conductor_id', empleadoId)
    .eq('status', 'en_ruta')
    .order('salida_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();

// La dirección de cada sala que lleva el encabezado del papel del pedido
// ({ erp_sucursal_id → address }). La usan las dos imprentas —el portal y el
// teléfono— para que el papel salga igual. Nunca lanza: sin direcciones el
// papel sale igual, con el encabezado sin dirección (y se avisa en consola).
export async function leerDireccionesDeSalas() {
    try {
        const { data, error } = await fetchErpSucursalAddressMap();
        if (error) console.error('leerDireccionesDeSalas:', error.message);
        const mapa = {};
        for (const r of data ?? []) mapa[r.erp_sucursal_id] = r.branches?.address ?? '';
        return mapa;
    } catch { return {}; }
}
