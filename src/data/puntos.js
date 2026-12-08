import { supabase } from '../supabaseClient';
import { anotar } from './audit';
import { subirArchivo } from '../utils/storageFiles';
import { hoySV } from '../utils/fecha';

/**
 * Los puntos, del lado del portal.
 *
 * ── Dónde vive cada cosa, y por qué no en el mismo lugar ────────────────────
 * El ESTADO de puntos de cada venta (acumulado, pendiente, devuelto, por
 * revisar, sin enviar) vive en Postgres, en `puntos_enviados.estado_puntos`, y
 * viaja en la misma consulta que la lista de ventas. Se copió el 2026-08-29
 * porque el usuario pidió poder FILTRAR por él: la lista se pagina en el
 * servidor, así que un filtro que vive en otra base no se puede aplicar.
 *
 * El SALDO y los MOVIMIENTOS de un cliente NO se copian: se piden de a un
 * cliente cuando alguien abre su panel. Copiar 124,000 movimientos para
 * mostrarlos de a uno sería trabajo por nada.
 *
 * La copia del estado se mantiene en la corrida del cron que ya se conecta cada
 * minuto, y cada fila lleva `visto_at` — sin esa fecha, «pendiente» y «todavía
 * no lo miré» se leen igual.
 *
 * ── No LANZA ────────────────────────────────────────────────────────────────
 * Son datos de apoyo: la ficha del cliente tiene que seguir funcionando aunque
 * el otro sistema no conteste. Devuelve vacío con el motivo y lo deja en
 * consola. Es la misma decisión que `registrarEgreso`.
 *
 * ── ESTE ARCHIVO ES LA COSTURA, y es a propósito ────────────────────────────
 * Los puntos van a pasar a ser parte del portal (decisión del usuario,
 * 2026-08-29). Cuando eso pase, la base de destino deja de existir como sistema
 * aparte y todo esto sale de Postgres.
 *
 * Para que esa mudanza sea barata, NADA de la forma del otro sistema cruza esta
 * línea: las pantallas reciben `acumulado`/`pendiente`/`devuelto`, que son
 * palabras del negocio, y nunca `aplicado = 1`, ni `TicketFactura`, ni un
 * `idCliente` de allá. El día que los puntos vivan acá se reescribe la función
 * de abajo y la columna generada de la base — y ni la lista de ventas ni la
 * ficha del cliente se enteran.
 *
 * Si alguna vez hace falta un campo nuevo, se traduce ACÁ. Meterlo crudo en una
 * pantalla es lo que convertiría una mudanza de un archivo en una de veinte.
 */

/* Acá vivía `fetchEstadoDePuntos`, que pedía el estado de las ventas de la
 * página. Se quitó el 2026-08-29: ese estado se espejó en Postgres para poder
 * FILTRAR la lista, y desde entonces viaja en la MISMA consulta que las ventas
 * (`puntos_enviados(estado_puntos)` en `COLUMNAS_LISTA`). Mantener las dos era
 * una llamada de más por página y la misma regla escrita dos veces. */

/* Acá vivía `fetchPuntosDeCliente`, que pedía a `puntos-consulta` el saldo
 * para el panel de la ficha del cliente. El panel se fue el 2026-09-25 a la vista
 * «Puntos» (pedido del usuario) y ahí el cliente se lee del libro del portal
 * con `fetchPuntosCliente`, que también trae el historial migrado. */

/**
 * Cómo se dice cada estado en pantalla.
 *
 * Los rótulos hablan del NEGOCIO y nunca del otro sistema: «Acumulados», no
 * «aplicado = 1». Y «Sin enviar» en vez de «no sincronizada» — quien lo lee no
 * tiene por qué saber que hay dos bases de datos.
 */
// ── El código de acceso a «Mis puntos» ──────────────────────────────────────
//
// Tres llamadas y no una, y la separación es el punto: `estado` dice SI hay
// código y desde cuándo —eso se puede mostrar sin más—, mientras que VER el
// código es un acto aparte que queda anotado en la bitácora con quién y cuándo.
//
// Si fueran una sola, abrir la ficha de cualquier cliente registraría que
// alguien miró su llave, y la bitácora dejaría de distinguir a quien la
// consultó de quien sólo pasó por ahí.

/** ¿Tiene código, desde cuándo, cuántas veces se le emitió? Sin el código. */
export async function estadoCodigoAcceso(customerId) {
    const { data, error } = await supabase.rpc('puntos_codigo_estado', { p_customer_id: customerId });
    if (error) throw new Error(error.message);
    return data;
}

/** El código, en claro. **Queda anotado en la bitácora.** */
export async function verCodigoAcceso(customerId) {
    const { data, error } = await supabase.rpc('puntos_codigo_ver', { p_customer_id: customerId });
    if (error) throw new Error(error.message);
    return data?.codigo ?? null;
}

/**
 * Emite uno nuevo. Si ya tenía, el anterior **deja de servir en el acto** — es
 * lo que hace útil el reemitir cuando alguien pierde su papel.
 */
export async function emitirCodigoAcceso(customerId) {
    const { data, error } = await supabase.rpc('puntos_codigo_emitir', { p_customer_id: customerId });
    if (error) throw new Error(error.message);
    return data;
}

/**
 * La sala donde trabaja HOY quien está usando el portal.
 *
 * Hoy contesta siempre la sucursal de la ficha, porque los horarios todavía no
 * dicen la del día. El día que la digan —el contrato de claves está escrito en
 * `empleado_sala_de_hoy`— esta misma llamada devuelve la otra, y quien va de
 * apoyo a otra sala imprime ahí sin que nadie toque este archivo.
 *
 * Se resuelve en la BASE y no acá: el horario es de quien lo publica, no del
 * navegador, y un `user.branchId` guardado en la sesión se queda viejo apenas
 * alguien cambia de sala.
 */
export async function salaDeHoy() {
    const { data, error } = await supabase.rpc('empleado_sala_de_hoy');
    if (error) throw new Error(error.message);
    return data ?? null;
}

export const ROTULO_PUNTOS = {
    /* Desde el 1-oct-2026 los puntos se acreditan solos, sin presentar el
       ticket: «Acumulados» dice que están en la cuenta, no CÓMO llegaron.
       «Pendientes» sólo existe en ventas anteriores a esa fecha. */
    acumulado:   { label: 'Acumulados', variante: 'success', ayuda: 'Los puntos de esta venta están en la cuenta del cliente.' },
    pendiente:   { label: 'Pendientes', variante: 'neutral', ayuda: 'Venta anterior al 1 de octubre de 2026 cuyo ticket no se presentó.' },
    /* «Retirados» y «Devueltos» decían lo mismo hasta el 2026-08-29 y NO son lo
       mismo. Se separaron porque el usuario vio «Devueltos» en ventas anuladas y
       preguntó si se le habían quitado puntos a alguien que nunca los canjeó. No
       —las 796 eran retiros— pero la pantalla daba a entender que sí. */
    retirado:    { label: 'Retirados',  variante: 'neutral', ayuda: 'La venta se anuló y sus puntos nunca se canjearon: el ticket dejó de ser canjeable. Ningún cliente perdió puntos.' },
    devuelto:    { label: 'Devueltos',  variante: 'warning', ayuda: 'La venta se anuló con los puntos YA entregados: se le restaron al cliente.' },
    por_revisar: { label: 'Por revisar', variante: 'danger', ayuda: 'La venta se anuló con los puntos ya entregados y no se pudieron quitar solos.' },
    /* «No acumula» NO es «retirado». La venta ocurrió y está bien; lo que no
       acumula es la ficha —un convenio, una empresa—. Con un solo rótulo, dentro
       de un año alguien leería «anuladas» sobre 61 ventas que nunca se anularon,
       y no tendría cómo saber que la conclusión estaba mal. */
    no_acumula:  { label: 'No acumula',  variante: 'neutral', ayuda: 'La compra es de un convenio o de una empresa, así que no acumula puntos. La venta es correcta.' },
    /* La clave sigue siendo `sin_enviar` porque la escribe la base; el rótulo
       ya no habla de «enviar», que era la tubería y no el negocio. */
    sin_enviar:  { label: 'Sin puntos', variante: 'neutral', ayuda: 'Esta venta no cumple las condiciones para acumular puntos.' },
};

/**
 * Las opciones del filtro, DERIVADAS de los mismos rótulos.
 *
 * No se escriben a mano: una lista paralela a la que pinta las insignias se
 * desincroniza el día que se agrega un estado, y el filtro ofrecería algo que la
 * columna nombra distinto. Es la regla de CLAUDE.md sobre catálogos escritos a
 * mano, en su versión chica — y el orden es el de la vida de una venta: primero
 * lo resuelto, después lo que espera, al final lo que hay que mirar.
 */
export const OPCIONES_FILTRO_PUNTOS = [
    { value: '', label: 'Todos los puntos' },
    ...['acumulado', 'pendiente', 'retirado', 'devuelto', 'por_revisar', 'no_acumula', 'sin_enviar']
        .map(k => ({ value: k, label: ROTULO_PUNTOS[k].label })),
];

// ── La vista «Puntos» ───────────────────────────────────────────────────────
//
// Las cuatro lecturas y la única escritura de la vista. Todas pasan por
// funciones de la base que comprueban el permiso del módulo `puntos` ADENTRO
// (migración 20260925194023): el libro tiene RLS de `clientes`, y quien opera
// el programa no tiene por qué tener además ese otro módulo.
//
// Éstas SÍ lanzan: son la pantalla
// entera, no un dato de apoyo en una ficha, y un vacío silencioso se leería
// como «no hay nada que revisar».

async function rpc(nombre, args = {}) {
    const { data, error } = await supabase.rpc(nombre, args);
    if (error) throw error;
    return data;
}

/** ¿Funciona el programa? Configuración, arranque, libro, hoy, mes, salas y vencimientos. */
export const fetchResumenDePuntos = () => rpc('puntos_panel_resumen');

/** Canjes que el cliente no tenía cómo pagar y anulaciones con puntos ya gastados (60 días). */
export const fetchAvisosDePuntos = () => rpc('puntos_panel_avisos');

/** Cuentas del sistema anterior que no pasaron solas, con su motivo. */
export const fetchCuentasPorAsignar = () => rpc('puntos_panel_pendientes');

/**
 * Fichas que podrían ser de una cuenta pendiente. Sólo SUGIERE: por teléfono y
 * nombre parecido, o por lo que se escriba en `busqueda`. Nada se une solo.
 */
export const fetchFichasCandidatas = (idCliente, busqueda = null) =>
    rpc('puntos_panel_candidatas', { p_id_cliente: idCliente, p_busqueda: busqueda || null });

/**
 * Pasa una cuenta del sistema anterior a una ficha, con todo su historial.
 * `simular` (por defecto) devuelve las dos lado a lado sin escribir. La firma
 * la pone la base con la sesión de quien asigna, nunca el navegador.
 */
// La asignación de verdad (no la simulación) anota su propia entrada en la
// bitácora (D3, 2026-09-28): cualquier cliente que la llame la deja.
export const asignarCuentaAnterior = async ({ idCliente, customerId, nota, simular = true }) => {
    const r = await rpc('puntos_panel_asignar', {
        p_id_cliente: idCliente, p_customer_id: customerId, p_nota: nota, p_simular: simular,
    });
    if (!simular && r?.ok) {
        anotar('ASIGNAR_CUENTA_PUNTOS', customerId, { cuenta_anterior: idCliente, puntos: r.puntos, nota });
    }
    return r;
};

/** Por qué una cuenta no pasó sola, dicho para quien atiende el reclamo. */
export const QUE_HACER_POR_MOTIVO = {
    'ningún cliente del portal tiene ese DUI':
        'Busca al cliente por nombre o teléfono. Si no existe, créalo en caja con su DUI.',
    'DUI mal escrito en el sistema anterior':
        'El DUI de la cuenta vieja no es válido. Confírmalo con el documento de identidad del cliente antes de asignar.',
    'el DUI está en varios clientes del portal':
        'Hay clientes repetidos con ese DUI. Elige el correcto o fusiónalos primero.',
    'el mismo DUI está en varias cuentas del sistema anterior':
        'El cliente tenía dos cuentas. Puedes asignar las dos al mismo cliente.',
    'sin DUI':
        'La cuenta vieja no tiene documento de identidad. Confirma quién es por nombre y teléfono.',
};

// ── La pestaña Consulta ─────────────────────────────────────────────────────

/** Acumulado y canjeado por día, los últimos `dias` (7–120). */
export const fetchSerieDePuntos = (dias = 30) => rpc('puntos_panel_serie', { p_dias: dias });

/**
 * La pestaña Resumen: cuánto se les debe a los clientes, el mes contra el
 * anterior al mismo día, quiénes ya pueden canjear y los que más tienen.
 */
export const fetchTableroDePuntos = () => rpc('puntos_panel_tablero');

/**
 * Todos los clientes, con o sin puntos (los que no tienen cuenta salen en 0),
 * del mayor saldo al menor. Pagina en la base (son ~28,500): devuelve
 * `{ total, filas }`.
 */
// El orden va a la base: la lista pagina ahí, y ordenar en el navegador
// ordenaría sólo la página visible.
export const fetchClientesConPuntos = ({ busqueda = null, limite = 25, desde = 0, orden = 'saldo', dir = 'desc' } = {}) =>
    rpc('puntos_panel_clientes', {
        p_busqueda: busqueda || null, p_limite: limite, p_desde: desde, p_orden: orden, p_dir: dir,
    });

/**
 * Dar (`puntos` > 0) o quitar (< 0) puntos a mano. Exige el permiso
 * `puntos_ajustar` y el motivo, y rechaza dejar la cuenta en negativo: las tres
 * cosas las vuelve a comprobar la base.
 */
// Anota su propia entrada en la bitácora (D3, 2026-09-28). `contexto` son los
// datos legibles (el nombre del cliente); la acción es fija.
export const ajustarPuntos = async ({ customerId, puntos, motivo, nota = null }, contexto = {}) => {
    const r = await rpc('puntos_ajustar', { p_customer_id: customerId, p_puntos: puntos, p_motivo: motivo, p_nota: nota || null });
    anotar('PUNTOS_AJUSTE', customerId, { ...contexto, puntos, motivo, nota: nota?.trim() || null, saldo: r?.saldo });
    return r;
};

/**
 * El control de los cupones de regalo (2026-11-30): por promoción, su código,
 * la ventana en que se puede canjear y cuántos se canjearon, con los puntos
 * dados, usados, vencidos y vigentes. Los canjea el cliente en la app
 * (`puntos_canjear_codigo`); aquí sólo se cuentan. Permiso `puntos`.
 */
export const fetchCanjesDePromociones = async () => {
    const r = await rpc('puntos_promocion_canjes');
    return Array.isArray(r) ? r : [];
};

/**
 * Unir la cuenta de `origen` a la de `destino`: la misma persona con dos fichas
 * (2026-10-15). Todo el libro de `origen` pasa a `destino` con sus fechas, y lo
 * que se le venda después a `origen` también cae en `destino`. Las fichas no se
 * tocan. Con `simular` contesta qué pasaría sin escribir nada. Mismo permiso
 * que el ajuste (`puntos_ajustar`); la base lo vuelve a exigir.
 */
export const fusionarCuentasDePuntos = async ({ origen, destino, nota = null, simular = true }, contexto = {}) => {
    const r = await rpc('puntos_fusionar_cuentas', {
        p_origen: origen, p_destino: destino, p_nota: nota?.trim() || null, p_simular: simular,
    });
    if (!simular) {
        anotar('PUNTOS_FUSION', destino, {
            ...contexto, origen, destino, nota: nota?.trim() || null,
            saldo_origen: r?.origen?.saldo, saldo_final: r?.saldo_final,
        });
    }
    return r;
};

/** Las uniones donde participa un cliente: si su cuenta se unió a otra, o si recibió otras. */
export async function fetchUnionesDeCuenta(customerId) {
    const { data, error } = await supabase.from('puntos_fusion')
        .select('id, created_at, origen, destino, origen_nombre, destino_nombre, saldo_origen')
        .or(`origen.eq.${customerId},destino.eq.${customerId}`)
        .order('created_at', { ascending: false })
        .limit(50);
    if (error) throw error;
    return data ?? [];
}

/**
 * Las compras anuladas después de canjear sus puntos que tienen al cliente en
 * observación (Reglamento v2, cláusula 8.2). Sólo las abiertas: el cliente está
 * en observación mientras quede alguna. Las abre la base sola.
 */
export async function fetchObservacionDeCliente(customerId) {
    const { data, error } = await supabase.from('puntos_observacion')
        .select('id, created_at, invoice_id, sucursal, motivo, no_recuperados')
        .eq('customer_id', customerId)
        .is('cerrada_at', null)
        .order('created_at', { ascending: false })
        .limit(50);
    if (error) throw error;
    return data ?? [];
}

/**
 * Si la ficha es de una persona natural o jurídica (Reglamento v2, cláusula
 * 2.2: desde el 15-nov sólo la natural acumula). La base la prellena sola por
 * el nombre; `tipo_persona_revisar` es el nombre de negocio que falta decidir,
 * y `tipo_persona_manual_at` dice que ya lo decidió una persona.
 */
export async function fetchTipoDePersona(customerId) {
    const { data, error } = await supabase.from('customers')
        .select('tipo_persona, tipo_persona_revisar, tipo_persona_manual_at')
        .eq('id', customerId)
        .maybeSingle();
    if (error) throw error;
    return data;
}

/** Decide a mano el tipo de persona: desde ahí la regla automática ya no la toca. */
export const guardarTipoDePersona = async ({ customerId, tipo }, contexto = {}) => {
    const r = await rpc('cliente_tipo_persona_guardar', { p_customer_id: customerId, p_tipo: tipo });
    anotar('CLIENTE_TIPO_PERSONA', customerId, { ...contexto, tipo });
    return r;
};

/** Cierra la observación del cliente (todas sus compras abiertas), con la nota de qué se revisó. */
export const cerrarObservacion = async ({ customerId, nota }, contexto = {}) => {
    const n = await rpc('puntos_observacion_cerrar', { p_customer_id: customerId, p_nota: nota });
    anotar('PUNTOS_OBSERVACION_CERRADA', customerId, { ...contexto, nota: nota?.trim() || null, casos: n });
    return n;
};

/** Todo de un cliente: ficha, cuenta (saldo, vencimientos, movimientos) y cuentas viejas asignadas. */
export const fetchPuntosCliente = (customerId) => rpc('puntos_panel_cliente', { p_customer_id: customerId });

// ── Escanear la tarjeta del cliente (2026-10-15) ───────────────────────────
//
// Dos lecturas: RESOLVER lo que leyó el lector (código, QR, DUI o teléfono) y
// traer el EXPEDIENTE de una ficha. Separadas porque un teléfono puede ser de
// dos fichas y la persona tiene que elegir: la base devuelve candidatos y no
// «el primero». Las dos exigen `puntos_tab_consulta` adentro; créditos e
// inyecciones, además, el permiso de su propia pantalla (vienen `null` si no).

/**
 * `entrada` es lo que devolvió `leerEntradaDeTarjeta` (`valor`). Devuelve
 * `{ modo, clientes: [{ customer_id, nombre, dui, telefono }] }`.
 */
export const buscarClientePorTarjeta = (entrada) => rpc('cliente_por_tarjeta', { p_entrada: entrada });

/**
 * Todo lo de un cliente para atenderlo: identidad, marcas (empleado,
 * mayorista, convenio), puntos y nivel, la app, reservas, encargos,
 * tratamientos, créditos, inyecciones por aplicar y últimas compras.
 *
 * Mirar el expediente de una persona es mirar sus datos: queda anotado con
 * quién, a quién y cómo se llegó (`como`: codigo / dui / telefono). Se anota
 * acá y no en cada pantalla, así el portal y la app no pueden olvidarlo.
 */
export const fetchExpedienteDelCliente = async (customerId, { como = null, nombre = null } = {}) => {
    const r = await rpc('cliente_expediente', { p_customer_id: customerId });
    if (r) anotar('CLIENTES_ESCANEO', String(customerId), { nombre: r.cliente?.nombre ?? nombre, como });
    return r;
};

/**
 * Qué pasaría con los puntos si una venta cambia de cliente: cuántos se le
 * quitan al actual, cuántos ya gastó y cuántos recibe el nuevo. Es la MISMA
 * función que hace el traspaso al aprobar la solicitud, en modo consulta.
 */
export const fetchPuntosDelCambioDeCliente = (invoiceId, customerNuevo) =>
    rpc('puntos_cambio_de_cliente', { p_invoice_id: invoiceId, p_customer_nuevo: customerNuevo, p_aplicar: false });

/** Traspasos de puntos de un cambio de cliente que no terminaron (más los resueltos de la semana). */
export const fetchCambiosPendientes = () => rpc('puntos_cambios_pendientes');

/** Vuelve a intentar un traspaso pendiente. Contesta `{ ok, error? }`: un fallo no lanza. */
export const reintentarCambioDeCliente = async (solicitudId, contexto = {}) => {
    const r = await rpc('puntos_cambio_reintentar', { p_solicitud: solicitudId });
    anotar('PUNTOS_TRASPASO_REINTENTO', solicitudId, { ...contexto, ok: !!r?.ok, error: r?.error ?? null });
    return r;
};

/** Cierra un traspaso que se resolvió a mano (con un ajuste de puntos). Exige escribir qué se hizo. */
export const marcarCambioResueltoAMano = async (solicitudId, nota, contexto = {}) => {
    const r = await rpc('puntos_cambio_resuelto_a_mano', { p_solicitud: solicitudId, p_nota: nota });
    anotar('PUNTOS_TRASPASO_A_MANO', solicitudId, { ...contexto, nota: nota?.trim() || null });
    return r;
};

// ── Pestaña «Niveles» (2026-10-19) ─────────────────────────────────────────
//
// Todo lo que el programa promete por nivel, el raspable, el tope del mes y
// los beneficios del Cliente Mayorista se cambian desde el portal. Las tres
// escrituras van por funciones de la base que validan (la escalera, los
// premios sólo en puntos, el raspable sólo en los dos niveles más altos) y
// anotan el historial en `puntos_config_historial`; además se anota en la
// bitácora del portal, como toda acción de usuario. Permiso:
// `puntos_tab_niveles` (ver y editar), que la base vuelve a exigir.

/** Configuración, niveles, rangos de mayoreo, lo dado este mes en raspables y el historial. */
export const fetchPanelDeNiveles = () => rpc('puntos_niveles_panel');

/** Cambiar un nivel. `cambios` lleva sólo los campos que cambian. */
export const guardarNivelDePuntos = async (clave, cambios, nota = null) => {
    const r = await rpc('puntos_nivel_guardar', { p_clave: clave, p_cambios: cambios, p_nota: nota?.trim() || null });
    if (r?.cambio) anotar('PUNTOS_NIVEL_CAMBIO', clave, { cambios, nota: nota?.trim() || null });
    return r;
};

/** Cambiar el cumpleaños o el raspable de un rango de Cliente Mayorista. */
export const guardarRangoMayoreoDePuntos = async (clave, cambios, nota = null) => {
    const r = await rpc('puntos_mayoreo_guardar', { p_clave: clave, p_cambios: cambios, p_nota: nota?.trim() || null });
    if (r?.cambio) anotar('PUNTOS_MAYOREO_CAMBIO', clave, { cambios, nota: nota?.trim() || null });
    return r;
};

/**
 * El tope del raspable en dólares (`raspable_presupuesto_usd`, `null` = sin
 * tope). Los interruptores ya no existen: los niveles y los beneficios del
 * Cliente Mayorista rigen desde `reglas_v2_desde()` (2026-10-24).
 */
export const guardarConfigDePuntos = async (cambios, nota = null) => {
    const r = await rpc('puntos_config_guardar', { p_cambios: cambios, p_nota: nota?.trim() || null });
    if (r?.cambio) anotar('PUNTOS_CONFIG_CAMBIO', 'puntos_config', { cambios, nota: nota?.trim() || null });
    return r;
};

// ── Premios del raspable que no son puntos, y los regalos promocionales ─────
// (2026-10-19). Un premio que sale en el raspable puede ser un PRODUCTO del
// inventario —se entrega en la sala y se descarta en el sistema de la caja— o
// un regalo PROMOCIONAL, que lleva su propio inventario por sucursal y llega
// por envíos desde Bodega. La base decide quién puede qué
// (`promocionales_puede_administrar` / `promocionales_puede_en_sala`).

/** Catálogo de promocionales con sus existencias por sala y los envíos en camino. */
export const fetchPromocionales = () => rpc('promocionales_panel');

/** Crear (`id` null) o editar un promocional. */
export const guardarPromocional = async ({ id = null, nombre, descripcion = null, costo = null, fotoUrl = null, activo = true }) => {
    const nuevo = await rpc('promocional_guardar', {
        p_id: id, p_nombre: nombre, p_descripcion: descripcion, p_costo: costo, p_foto_url: fotoUrl, p_activo: activo,
    });
    anotar(id ? 'PROMOCIONAL_EDITADO' : 'PROMOCIONAL_CREADO', String(nuevo), { nombre, costo, activo });
    return nuevo;
};

/** Entrada (positivo) o ajuste (negativo, con motivo) de lo que hay en una sala. */
export const ajustarPromocional = async (id, sala, delta, nota = null) => {
    const queda = await rpc('promocional_ajustar', { p_id: id, p_branch: sala, p_delta: delta, p_nota: nota?.trim() || null });
    anotar('PROMOCIONAL_AJUSTE', String(id), { sala, delta, nota: nota?.trim() || null, queda });
    return queda;
};

/** Mandar promocionales de una sala a otra. Salen ya; llegan al confirmarse. */
export const enviarPromocional = async (id, desde, hacia, cantidad) => {
    const envio = await rpc('promocional_enviar', { p_id: id, p_desde: desde, p_hacia: hacia, p_cantidad: cantidad });
    anotar('PROMOCIONAL_ENVIO', String(envio), { promocional: id, desde, hacia, cantidad });
    return envio;
};

/** La sala de destino confirma que el envío llegó. */
export const recibirPromocional = async (envio) => {
    const queda = await rpc('promocional_recibir', { p_envio: envio });
    anotar('PROMOCIONAL_RECIBIDO', String(envio), { queda });
    return queda;
};

/** Apartar un regalo para el cliente en una sala que SÍ tiene (2026-10-20). */
export const apartarPremio = async (id, sala) => {
    const r = await rpc('puntos_premio_apartar', { p_id: id, p_branch: sala });
    anotar('PUNTOS_PREMIO_APARTADO', String(id), { sala });
    return r;
};

/** Pedir un regalo para esta sala: se aparta solo cuando llegue el envío. */
export const pedirPremio = async (id, sala) => {
    const r = await rpc('puntos_premio_pedir', { p_id: id, p_branch: sala });
    anotar('PUNTOS_PREMIO_PEDIDO', String(id), { sala });
    return r;
};

/** Los premios por entregar de una sala (`sala` null = todas, sólo administración). */
export const fetchPremiosPorEntregar = (sala, buscar = null, incluirEntregados = false) =>
    rpc('puntos_premios_lista', { p_branch: sala ?? null, p_buscar: buscar?.trim() || null, p_incluir_entregados: incluirEntregados });

/**
 * Entregar un premio. Un producto se descarta en el sistema de la caja; un
 * promocional baja de la sala. Lanza con el motivo del servidor.
 */
export async function entregarPremio(id, sala = null) {
    const { data, error } = await supabase.functions.invoke('entregar-premio', { body: { premio_id: id, sala } });
    if (error) {
        let motivo = error;
        try {
            const cuerpo = await error?.context?.json?.();
            if (cuerpo?.error) motivo = new Error(cuerpo.error);
        } catch { /* la respuesta no era JSON */ }
        throw motivo;
    }
    if (!data?.ok) throw new Error(data?.error || 'No se pudo entregar el premio.');
    anotar('PUNTOS_PREMIO_ENTREGADO', data.premio?.codigo ?? String(id), { premio: data.premio, erp: data.erp ?? null });
    return data;
}

// ── Doble punto por receta médica (2026-12-08) ──────────────────────────────
//
// Un médico entrega recetarios con un desprendible. La caja elige la venta de
// HOY de la lista de su sucursal y sube la foto de la receta con el
// desprendible; la base da tantos puntos extra como dio la compra. Las reglas
// (una vez por venta, sólo hoy, la venta con puntos) las decide
// `puntos_receta_asignar`; aquí sólo se llama. Si la venta se anula, el extra
// se quita solo con la anulación.

/** El bucket privado de las fotos del desprendible. */
export const BUCKET_RECETARIO = 'recetario-medico';

/**
 * Sube la foto de la receta con el desprendible. La ruta lleva sucursal y mes (una carpeta
 * plana con miles de fotos no se puede revisar). Devuelve la URL formato-public:
 * es el identificador que se guarda; `openStoredFile` la firma al mostrarla.
 */
// En la app llega un ArrayBuffer, que no trae nombre ni tipo: van en `nombre`/`tipo`.
export async function subirFotoDeDesprendible(archivo, branchId, { nombre = archivo?.name, tipo = archivo?.type } = {}) {
    const ext = (nombre?.split('.').pop() || 'jpg').toLowerCase();
    const path = `${branchId ?? 'sin-sala'}/${hoySV().slice(0, 7)}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    return subirArchivo(BUCKET_RECETARIO, path, archivo, { contentType: tipo });
}

/**
 * Los médicos con convenio de recetario, activos, por nombre, con la sucursal
 * donde vale cada uno (`branch_id` null = todas; por ahora La Popular).
 */
export async function fetchRecetarios() {
    const { data, error } = await supabase.from('puntos_recetario')
        .select('id, nombre, branch_id, sucursal:branches(name)').eq('activo', true).order('nombre');
    if (error) throw error;
    return (data ?? []).map((r) => ({ id: r.id, nombre: r.nombre, branch_id: r.branch_id, sucursal: r.sucursal?.name ?? null }));
}

/** Las ventas de hoy de una sucursal (sin ella, la de quien pregunta), la más nueva primero. */
export const fetchVentasParaReceta = (branchId = null) => rpc('puntos_receta_ventas', { p_branch_id: branchId });

/** Las recetas asignadas en el rango, la más nueva primero. */
export const fetchRecetasMedicas = (desde, hasta) =>
    rpc('puntos_receta_lista', { p_desde: desde, p_hasta: hasta });

/** Da el doble punto. `fotoUrl` es la URL formato-public del bucket. */
export const asignarRecetaMedica = async ({ invoiceId, recetarioId, fotoUrl }, contexto = {}) => {
    const r = await rpc('puntos_receta_asignar', {
        p_invoice_id: invoiceId, p_recetario_id: recetarioId, p_foto_url: fotoUrl,
    });
    anotar('PUNTOS_RECETA_MEDICA', String(invoiceId), { ...contexto, puntos: r?.puntos, saldo: r?.saldo });
    return r;
};
