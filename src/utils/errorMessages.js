// ─────────────────────────────────────────────────────────────────────────────
// Traductor canónico de errores → mensaje para una persona.
//
// Por qué existe: el 2026-08-01 un usuario vio este toast, tal cual, en
// producción:
//
//     Sync fallido · Suc. 1
//     sync_inventory_batch: <!DOCTYPE html>
//     <!--[if lt IE 7]> <html class="no-js ie6 oldie" lang="en-US"> ...
//
// O sea: el nombre de una función de Postgres, seguido de la página HTML de
// error que devolvió el ERP, empujado por Realtime a TODOS los usuarios
// autenticados y además a una notificación del sistema operativo
// (`useSyncMonitor`). No era un caso raro: había 58 toasts repartidos en 24
// archivos mostrando el `.message` crudo del error, cada uno una puerta abierta
// a lo mismo.
//
// La regla del portal es que el usuario NUNCA ve texto técnico. Este archivo es
// el único lugar donde se decide qué es "texto técnico" y con qué se reemplaza.
//
// El diseño tiene tres capas, a propósito:
//   1. `mensajeAmigable()` — se llama en cada sitio que muestra un error.
//   2. El guardia dentro de `showToast` (store/toastStore.js) — atrapa lo que
//      se escriba mañana sin pasar por acá.
//   3. La categoría `error-crudo` de `npm run gate:design` — falla el build.
// Una regla que solo vive en prosa se rompe; ésta vive en las tres.
// ─────────────────────────────────────────────────────────────────────────────

import { TEXTO_DE_RED, esErrorDeConexion } from './errorDeRed';

// El texto lo pidió el usuario (2026-12-21), al ver en Cargar compra el error en
// inglés de PostgREST durante el cuelgue de la base: «para un usuario normal
// solo decir que algo falló».
export const MENSAJE_GENERICO = 'Algo falló. Intenta de nuevo en un momento.';

// ── Quién se entera ─────────────────────────────────────────────────────────
// La persona ve la frase amable; el texto real tiene que llegar a alguien que
// lo pueda arreglar. El núcleo no sabe cómo mandarlo (no conoce al navegador
// ni a la base): la plataforma registra el reportero al arrancar. Nunca lanza
// y no repite el mismo texto antes de un minuto — hay pantallas que traducen
// el error en cada pintada.
let reportero = null;
const reportadoHace = new Map();
export function ponerReportero(fn) { reportero = typeof fn === 'function' ? fn : null; }
function reportar(err, crudo) {
    if (!reportero) return;
    const ahora = Date.now();
    if (ahora - (reportadoHace.get(crudo) ?? 0) < 60_000) return;
    reportadoHace.set(crudo, ahora);
    if (reportadoHace.size > 200) reportadoHace.clear();
    try { Promise.resolve(reportero({ crudo, codigo: err?.code ?? null, status: err?.status ?? err?.context?.status ?? null })).catch(() => {}); } catch { /* nunca lanza */ }
}

// ── Qué cuenta como "texto técnico" ─────────────────────────────────────────
// La detección es por FORMA, no por diccionario: un diccionario de mensajes
// conocidos siempre llega tarde al mensaje nuevo. Si el texto tiene la forma de
// algo que escribió una máquina para otra máquina, no se muestra.
const MARCAS_TECNICAS = [
    // Identificadores snake_case: `sync_inventory_batch`, `product_stock_params`,
    // `psp_draft_pair_valid`. Es la marca que delató el incidente. Se exige que
    // el tramo previo al `_` no sea una palabra española suelta con guion bajo
    // (no existen en la copy del portal), así que cualquier match es un símbolo.
    /\b[a-z][a-z0-9]*_[a-z0-9_]+\b/,
    // Payloads: HTML del ERP/Cloudflare, JSON crudo, XML de Hacienda.
    /<!DOCTYPE|<html|<\/?[a-z]+>|^\s*[[{]"/i,
    // Códigos de error de la plataforma. El SQLSTATE (`23505: `, `P0001: `)
    // exige un dígito y mayúsculas: con `/i` y sin dígito, cualquier palabra
    // de cinco letras antes de dos puntos contaba como código — «antes de
    // hacer el corte: puede ser…» tapó el motivo de las preventas y Salud 2
    // vio el genérico nueve veces (2026-10-28).
    /\bPGRST\d+\b|\b(?=[0-9A-Z]*\d)(?=[0-9A-Z]*[A-Z])[0-9A-Z]{5}\b:\s/,
    /\bSQLSTATE\b|\berror code\b/i,
    // Prosa de Postgres / PostgREST / supabase-js. Toda en inglés: el portal no
    // muestra inglés a nadie, así que estas frases no pueden ser copy legítima.
    /\b(constraint|relation|column|schema cache|violates|duplicate key|syntax error|permission denied|null value in|does not exist|invalid input syntax|out of range|deadlock detected|could not find|unexpected token|failed to fetch|network ?error|internal server error)\b/i,
    // La frase que supabase-js pone en TODO rechazo de una edge function:
    // «Edge Function returned a non-2xx status code». Pasaba el filtro —no es
    // snake_case, no es un código, no está en la lista de arriba— y llegó a la
    // pantalla de Salud 3 el 2-sep tapando el motivo real, que viajaba en el
    // cuerpo. La cura de fondo es leer ese cuerpo (`motivoDelServidor`); esto
    // es la red para el sitio que mañana se olvide de hacerlo.
    /\bnon-2xx\b|\bedge function\b/i,
    // Rastros de stack y rutas de archivo.
    /\bat [A-Za-z$_][\w$.]*\s*\(|\.(js|jsx|ts|tsx|mjs):\d+|\bstack\b|\bTypeError\b|\bReferenceError\b/,
    // Lo que lanza el teléfono: el nombre de una excepción (`UnexpectedException`,
    // `java.net.UnknownHostException`) o su archivo. La frase de iOS viene en
    // español, así que buscar inglés no la atrapaba (2026-12-28).
    /[a-z](Exception|Error)\b|\.(swift|kt|java|m|mm):\d+|\bfetch failed\b/,
    // URLs y hosts: nunca van en un mensaje al usuario.
    /https?:\/\/|\b[a-z0-9-]+\.(supabase\.co|com|net|org)\b/i,
];

// Las usa `esTextoTecnico`, después de las marcas.
const CODIGO_SOLO = /^(?=.{4,}$)[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$/;
const MARCA_ESPANOL = /[áéíóúüñ¿¡]|\b(no|el|la|los|las|de|del|sin|falta|faltan|ya|hay|al|en|se|que|un|una|por|para|con|es)\b/i;
// Con dos de éstas es inglés aunque lleve un «no» o un «con» que también son
// español («There is no route…»). Sin preposiciones: van en nombres de producto.
const INGLES_SEGURO = /\b(the|is|was|were|not|could|cannot|failed|unable|there|must|been|please|occurred|expected)\b/gi;
const PALABRA_INGLESA = /\b(the|not|is|could|failed|invalid|missing|returned|found|allowed|error|request|object|function|read|load)\b/i;

/**
 * ¿Este texto se puede mostrar tal cual? Un mensaje que escribió el portal
 * (`'Selecciona una sucursal para continuar.'`) pasa; uno que escribió Postgres,
 * el ERP o el navegador, no.
 */
export function esTextoTecnico(texto) {
    if (!texto || typeof texto !== 'string') return true;
    const t = texto.trim();
    if (!t) return true;
    // Un mensaje larguísimo es un volcado, no una frase. El toast igual lo
    // cortaría a la mitad de una etiqueta HTML.
    if (t.length > 240) return true;
    if (MARCAS_TECNICAS.some(re => re.test(t))) return true;
    // Un texto que es SÓLO un código en mayúsculas (`UNAUTHORIZED`, `DB_ERROR`,
    // `MISSING_FIELDS`) lo escribió una máquina. Los códigos que sí tienen
    // traducción (`FACTURA_ANULADA`, `META_*`) los atrapan antes las REGLAS.
    if (CODIGO_SOLO.test(t)) return true;
    // Inglés: ninguna marca del español y alguna palabra inglesa común.
    // Revisión lo midió contra 6298 mensajes del portal: 0 falsos positivos.
    if (!MARCA_ESPANOL.test(t) && PALABRA_INGLESA.test(t)) return true;
    if ((t.match(INGLES_SEGURO) ?? []).length >= 2) return true;
    return false;
}

// ── Traducciones conocidas ──────────────────────────────────────────────────
// Solo para las causas que un usuario puede entender o accionar. El resto cae
// al genérico: es mejor un mensaje vago que uno que expone la base de datos.
//
// El orden importa: lo específico primero. Los `CHECK` del par MIN/MAX y los
// errores de bloqueo de módulo van arriba porque son los que una persona
// provoca escribiendo, y son los únicos donde el detalle ayuda a corregir.
/** @type {[RegExp, string, string[]?][]} */
const REGLAS = [
    // — Lo que se buscó ya no está —
    // `.single()` sobre una fila que se borró (o que el RLS no deja ver) da
    // PGRST116 «Cannot coerce the result to a single JSON object». Pasa al
    // abrir desde un aviso una solicitud que ya se decidió o se borró
    // (2026-10-12, Avisos): el texto crudo no le dice nada a nadie.
    [/PGRST116|Cannot coerce the result to a single JSON object|JSON object requested|rows returned/i, 'Ya no está disponible: puede que alguien ya la haya resuelto o borrado.'],
    // — Contraseñas (Supabase Auth) —
    // Auth contesta en inglés. «known to be weak» es la protección de
    // contraseñas filtradas (la clave aparece en listas públicas): salió en
    // la app al elegir la contraseña nueva (2026-11-17). Nada en inglés.
    [/known to be weak|easy to guess|pwned|leaked/i, 'Esa contraseña es muy conocida y no es segura. Elige otra.'],
    [/weak_password|Password should (contain|be at least)|at least \d+ characters/i, 'La contraseña es muy débil. Mínimo 8 caracteres, con una mayúscula y un número.'],
    [/same_password|should be different from the old/i, 'La contraseña nueva tiene que ser distinta de la anterior.'],
    // — Solicitudes de facturación —
    // Las levanta el trigger `validar_solicitud_facturacion` y el índice
    // parcial de una-pendiente-por-factura. Van primero porque son estados
    // legítimos del flujo, no fallas: quien los ve tiene que entender qué pasó
    // sin leer un error de Postgres.
    [/FACTURA_ANULADA/i,
        'Esa factura ya está anulada. No se le pueden pedir cambios.'],
    [/PAGO_A_CREDITO_NO/i,
        'Una venta emitida no se puede pasar a crédito. Hay que anularla y volver a facturarla.'],
    // La sala ya sacó su cierre del día: no hay caja abierta de dónde descontar
    // el efectivo que se devuelve. NO es un callejón sin salida —mañana la sala
    // abre y la anulación entra—, así que el mensaje dice cuándo volver y no
    // sólo que no se puede. Un «no se puede» a secas se lee como definitivo.
    [/CAJA_CERRADA/i,
        'Esa sucursal ya hizo su cierre del día y no hay caja de dónde descontar. Para anularla, espera a mañana o a que la sucursal abra caja.'],
    [/approval_requests_una_pendiente_por_factura|una_pendiente_por_factura/i,
        'Esa factura ya tiene una solicitud pendiente. Espera a que se resuelva.'],
    [/FACTURA_NO_EXISTE/i,
        'Esa factura ya no está en el portal. Actualiza la lista.'],
    [/SOLICITUD_SIN_FACTURA/i,
        'La solicitud no quedó ligada a una factura. Vuelve a intentarlo.'],

    // — Sesión —
    [/JWT expired|token (is )?expired|refresh_token_not_found|invalid refresh token|session_not_found|session from session_id claim/i,
        'Tu sesión expiró. Vuelve a iniciar sesión para continuar.'],
    // Los códigos de sesión de las edge functions viajan solos y en inglés.
    [/^UNAUTHORIZED$|\bUnauthorized\b|INVALID_TOKEN|MISSING_AUTH_HEADER/,
        'Tu sesión ya no es válida. Vuelve a iniciar sesión.'],
    [/not authenticated|no authorization|jwt|bad_jwt/i,
        'Tu sesión ya no es válida. Vuelve a iniciar sesión.', ['401']],

    // — Permisos —
    [/row-level security|permission denied|insufficient_privilege|must be owner/i,
        'No tienes permiso para hacer esto. Consulta con un supervisor o administrador.'],

    // — Metas: el flujo de confirmación —
    // Van ANTES del genérico porque son estados del flujo, no fallas: quien los
    // ve necesita saber qué hacer a continuación, y el texto crudo del servidor
    // trae `confirmada_supervisor` adentro, que `esTextoTecnico` descarta.
    [/META_EN_APROBACION/i,
        'Esta meta ya fue confirmada y espera al gerente. Si hay que cambiarle el monto, el gerente tiene que devolverla primero.'],
    [/META_YA_OFICIAL/i,
        'Esta meta ya está aprobada y la sucursal está trabajando para cumplirla. Para corregirla, el gerente tiene que devolverla.'],
    [/META_NO_EXISTE/i, 'Esa meta ya no existe. Recarga la pantalla.'],
    [/ESTADO_INVALIDO/i, 'Esa meta cambió de estado mientras la tenías abierta. Recarga la pantalla.'],
    [/AUTORIZANTE_INVALIDO/i,
        'Quien autoriza tiene que ser un gerente activo, y no puedes registrarte a ti mismo.'],
    [/NOTA_REQUERIDA/i, 'Falta escribir el motivo.'],
    [/SUCURSAL_INVALIDA/i, 'Esa sucursal no lleva meta de venta.'],
    [/MONTO_INVALIDO/i, 'El monto tiene que ser mayor que cero.'],
    [/MES_INVALIDO/i, 'Ese mes no es válido.'],
    [/SIN_EMPLEADO/i, 'No se pudo identificar tu usuario. Cierra sesión y vuelve a entrar.'],

    // — Mantenimiento y bloqueos de módulo —
    [/MODULE_LOCKED/i, 'El módulo está en mantenimiento: por ahora es solo lectura.'],
    [/ALREADY_LOCKED/i, 'Ese módulo ya está bloqueado por otra persona.'],
    [/UNKNOWN_MODULE/i, 'Ese módulo no existe.'],
    [/NO_EMPLOYEE/i, 'No se pudo identificar tu usuario. Cierra sesión y vuelve a entrar.'],
    // `PERMISSION_DENIED` lo lanzan 24 funciones —pedidos, rutas, min/max,
    // inventario, metas— y solo `lock_module`/`unlock_module` tienen que ver con
    // bloquear un módulo. El mensaje decía «no podés bloquear o liberar este
    // módulo» a las otras 22: no significaba nada en su contexto.
    // `FORBIDDEN` viaja igual de crudo y no lo atrapa `esTextoTecnico` (es una
    // sola palabra en mayúsculas, sin `:` detrás): lo lanzan, entre otras,
    // `identificar_por_carne` y `get_kiosk_auth_code`.
    // Unir o corregir a quien se registró en la app sin que nadie vea su DUI (2026-12-22).
    [/DUI_POR_CONFIRMAR/, 'Falta ver el DUI de este cliente. Ábrelo en Clientes y confirma con «DUI visto».'],
    [/PERMISSION_DENIED|FORBIDDEN/i, 'No tienes permiso para hacer esto. Consulta con un supervisor o administrador.'],
    // `guardar_carga_producto` (2026-10-31): la toma del producto venció y otra
    // persona lo abrió; guardar encima pisaría lo suyo.
    [/TOMADO_POR_OTRO/, 'Otra persona abrió este producto mientras lo tenías y lo está trabajando: no se guardó para no pisar lo suyo. Ábrelo de nuevo cuando lo suelte.'],
    // La ficha de quien pidió anonimizar sus datos no se edita: se reactiva
    // primero (Solicitudes sobre datos → Anonimizados). Lo lanza
    // `update_customer_fiscal` desde el 2026-10-26.
    [/CLIENTE_ANONIMIZADO/, 'Esta persona pidió anonimizar sus datos y no se pueden editar. Si volvió, reactívala en Solicitudes sobre datos.'],
    // `BRANCH_SCOPE_DENIED` = tiene el permiso, pero de UNA sala, y lo pedido es
    // de otra o es de Bodega. Lo lanzan MIN·MAX y, desde el 2026-10-02, los
    // pedidos (sólo Bodega crea y despacha; la sala recibe lo suyo). Con la
    // forma `CÓDIGO: texto` caía al genérico, que no dice por qué.
    [/BRANCH_SCOPE_DENIED/i, 'Tu permiso es solo para tu sucursal: esto le corresponde a Bodega o a otra sucursal.'],
    // — Pasos del pedido en una sola transacción (2026-10-08) —
    // Los YA_… casi siempre son un doble clic y la pantalla los toma como
    // éxito; si alguno llega hasta acá es porque otra persona se adelantó.
    [/NO_INICIADO/, 'Esa sucursal todavía no empezó a prepararse. No se puede finalizar.'],
    [/YA_FINALIZADO/, 'Esa sucursal ya estaba finalizada. Recarga la pantalla.'],
    [/YA_CONFIRMADA/, 'La llegada de esa sucursal ya se había confirmado. Recarga la pantalla.'],
    [/YA_CONFIRMADO/, 'La llegada de ese reenvío ya se había confirmado. Recarga la pantalla.'],
    [/PAGINA_ITEMS_REQUERIDO/, 'No se pudo saber qué productos venían en las cajas que faltan. Intenta de nuevo.'],
    [/INVALID: el reenvío no lleva nada/, 'Marca al menos una caja, Electrolit o caja especial para reenviar.'],
    [/INVALID: falta la fecha de entrega/, 'Falta la fecha de entrega.'],
    [/NOT_FOUND: esa sucursal no tiene ese pedido/, 'Esa sucursal ya no tiene ese pedido. Recarga la pantalla.'],
    [/NOT_FOUND: el reenvío \d+ no existe/, 'Ese reenvío ya no existe. Recarga la pantalla.'],
    // `ACCION_INVALIDA` lo lanza `set_traslado_interruptor` cuando la llave del
    // freno no existe. Salía CRUDO a la pantalla: los dos frenos del sobrante
    // se veían en Mantenimiento y morían así al accionarlos, del 18 al 21-ago.
    // La causa ya está cerrada, pero el código nunca debe llegar al usuario.
    [/ACCION_INVALIDA/i, 'Ese interruptor ya no existe. Recarga la pantalla.'],

    // — Liquidación mensual de bonos —
    [/LIQUIDACION_APROBADA/i,
        'Ese mes ya está aprobado y sus números están congelados. Para cambiarlo hay que reabrirlo primero.'],
    [/LIQUIDACION_VACIA/i,
        'Esa hoja no tiene ni un concepto. Hay que calcularla antes de aprobarla.'],
    [/FALTA_METAS/i,
        'Para armar la liquidación hay que ver las metas de todas las sucursales, y tu cargo no tiene ese alcance. Consulta con un supervisor o administrador.'],
    // Los dos siguientes NO son culpa de quien aprieta el botón: el primero es
    // un permiso que se movió, el segundo un cambio en cómo Metas resuelve la
    // sala. Los dos frenan ANTES de escribir, así que nada quedó a medias.
    [/META_ILEGIBLE/i,
        'No se pudo leer el bono de meta de una de las sucursales. No se guardó nada. Avisa a Soporte.'],
    [/META_DE_OTRA_SALA/i,
        'El bono de meta llegó con la sucursal equivocada. La liquidación se detuvo sin guardar nada. Avisa a Soporte.'],
    // — Pago de bonos en la caja (H20) —
    // `EN_CURSO` lo lanzan también los pedidos con otro sentido: por eso se
    // ata a la frase del bono y no al código solo.
    [/\bSIN_CONFIRMAR:/,
        'La caja no confirmó la salida de este bono y no se sabe si el efectivo salió. '
        + 'No lo repitas: revisa en la caja y resuélvelo desde «Sin confirmar».'],
    [/EN_CURSO: ese pago se está registrando/,
        'Ese pago se está registrando en la caja. Espera unos minutos antes de volver a intentarlo.'],
    [/YA_PAGADO/, 'Ese bono ya se pagó. Recarga la lista.'],
    [/NO_PENDIENTE: ese pago/, 'Ese pago ya se resolvió. Recarga la lista.'],
    [/BONO_NO_RESERVADO|BONO_SIN_RESERVA/,
        'Ese bono ya no está por pagar. Recarga la lista.'],
    [/BONO_OTRA_PERSONA/, 'El efectivo lo tiene que recibir la persona que ganó el bono.'],
    [/BONO_OTRO_MONTO/, 'El monto del bono cambió. Recarga la lista y vuelve a pagarlo.'],
    [/BONO_SIN_JEFATURA/, 'El bono lo paga el jefe de sucursal.'],
    [/BONO_SIN_RECEPTOR/, 'Falta identificar a quien recibe el efectivo.'],
    [/BONO_OTRA_CAJA/, 'El bono se paga desde la caja de su sucursal.'],
    [/MOTIVO_REQUERIDO/i,
        'Falta escribir el motivo.'],

    // — Promociones —
    // Los códigos de este módulo llegaban CRUDOS a la pantalla: ni el prefijo
    // en mayúsculas con guiones bajos ni la prosa que lo sigue disparan
    // `esTextoTecnico`, así que «REPARTO_NO_CUADRA: el reparto sumaría…» se
    // mostraba tal cual. El texto de la función queda como está —le sirve a
    // quien depura— y acá se dice lo mismo en palabras del portal.
    [/UMBRAL_NO_SUBE/i,
        'Un nivel más alto tiene que pedir más venta que el anterior. Revisa los umbrales de esa sucursal.'],
    [/NIVEL_INEXISTENTE/i,
        'Hay un umbral escrito para un nivel que no existe. Agrega el nivel o borra ese umbral.'],
    [/SIN_NIVELES/i, 'La promoción necesita al menos un nivel con su monto.'],
    [/SIN_UMBRALES/i, 'Falta decir cuánto tiene que vender cada sucursal.'],
    [/SIN_LABORATORIOS/i, 'Elige al menos un laboratorio.'],
    [/MES_CERRADO/i,
        'Ese mes ya cerró y sus números están congelados. No se puede cambiar lo que ya se pagó.'],
    [/OTRO_TIPO/i, 'Esa promoción es de otro tipo. Recarga la pantalla.'],
    [/REPARTO_NO_CUADRA/i,
        'Lo repartido entre las sucursales no suma el lote. Ajusta las cantidades para que cuadren.'],
    [/REPARTO_SIN_LOTE/i,
        'Estás repartiendo unidades sin un lote que las respalde. Escribe el lote primero.'],
    [/LOTE_AGOTADO/i,
        'Ese lote ya se vendió entero. Extender la fecha no agrega producto.'],
    [/LOTE_INVALIDO/i,
        'El lote tiene que ser un número mayor que cero. Déjalo vacío si todavía no se sabe.'],
    [/FALTA_QUIEN_PAGA/i,
        'Si el producto paga bono, hay que decir si lo cancela la empresa o un proveedor.'],
    [/FALTA_EL_PROVEEDOR/i, 'Lo paga un proveedor: falta decir cuál.'],
    [/RENGLON_CERRADO/i,
        'Ese producto ya terminó su promoción. Sus montos no se tocan.'],
    [/YA_FINALIZADA/i,
        'Esa promoción ya terminó. Para que vuelva a contar, reactívala desde Histórico.'],
    [/NADA_QUE_REABRIR/i,
        'Todos sus productos cerraron porque se vendió el lote: no hay nada que reabrir. Duplícala para empezar otra.'],
    [/FECHA_PASADA/i, 'La fecha de fin tiene que ser hoy o una fecha posterior.'],
    [/ES_DE_LABORATORIO/i,
        'Una promoción por laboratorio vive por mes: para el mes siguiente se duplica.'],
    [/DEMASIADOS_PRODUCTOS/i, 'Una promoción admite hasta 50 productos.'],
    [/PRODUCTO_INEXISTENTE/i, 'Uno de los productos ya no está en el portal. Recarga la pantalla.'],
    [/SIN_PRODUCTOS/i, 'Una promoción sin productos no cuenta nada. Agrega al menos uno.'],
    [/FECHA_REQUERIDA/i, 'Falta decir hasta cuándo.'],
    [/FECHA_INVALIDA/i, 'La fecha de fin no puede ser anterior a la de inicio.'],
    [/NOMBRE_REQUERIDO/i, 'Falta el nombre.'],
    // `NO_EXISTE` lo lanzan varias funciones sobre cosas distintas —promoción,
    // renglón, excedente—, así que el mensaje no nombra ninguna: decir «esa
    // promoción» cuando era un renglón manda a mirar donde no está.
    [/NO_EXISTE\b/i, 'Eso ya no existe. Recarga la pantalla.'],

    // — Reglas de negocio MIN/MAX (F1.2/F1.3) —
    [/psp_draft_pair_valid|chk_min_lt_max|psp_calc_max_gte_min|mmcr_pair_valid/i,
        'Mín y Máx no forman un par válido. Con Mín 1 o más, el Máx debe ser mayor. Con Mín 0, el Máx solo puede ser 0 o 1.'],

    // — Conexión y tiempo —
    // PostgREST sin base (PGRST002, «Could not query the database for the
    // schema cache. Retrying.»): es la base caída o saturada, no un esquema
    // roto. Salió así, en inglés, en Cargar compra el 2026-12-21.
    [/PGRST002|could not query the database|connection pool|too many connections|remaining connection slots/i,
        'El sistema está ocupado. Intenta de nuevo en un momento.'],
    [/statement timeout|canceling statement|query timeout/i,
        'La consulta tardó demasiado. Intenta de nuevo en un momento.', ['57014']],
    [/signal timed out|timeout|timed out|aborted|ETIMEDOUT/i,
        'La operación tardó demasiado. Revisa tu conexión e intenta de nuevo.'],
    [new RegExp(`${TEXTO_DE_RED.source}|network|offline`, 'i'),
        'No se pudo conectar. Revisa el internet de este equipo e intenta de nuevo.'],
    [/bad gateway|service unavailable|gateway timeout/i,
        'El servidor no está respondiendo. Intenta de nuevo en unos minutos.', ['502', '503', '504']],

    // — Integridad de datos —
    // El vale de caja va ANTES del genérico de arriba: «ya existe un registro»
    // no dice ni qué registro ni qué hacer, y acá la salida es concreta. Pasó
    // el 2-sep en Salud 3 y el aviso mandó a mirar el corte, no el vale.
    [/caja_vales_portal_abierto_unico/i,
        'Esta sucursal ya tiene un vale de caja abierto de un corte anterior. '
        + 'Avisa a Soporte para cerrarlo antes de volver a cortar.'],
    [/^SIN_PERMISO$/, 'No tienes permiso para hacer esto.'],
    [/UNIDAD_REQUERIDA/, 'Escribe cuántas unidades trae.'],
    [/MINMAX_NO_VALIDO/, 'Revisa el mínimo y el máximo.'],
    [/duplicate key|unique constraint/i, 'Ya existe un registro con esos datos.', ['23505']],
    [/foreign key constraint/i, 'No se puede completar: hay otros registros que dependen de este.', ['23503']],
    // Los campos que la persona tiene que llenar los valida el formulario
    // ANTES de mandar, señalando cuál. Un NOT NULL que llega hasta la base es
    // un dato que el portal debió poner y no puso: decir «falta llenar un
    // campo» mandaba a buscar algo que no existe (alta de empleado, 22-oct).
    [/not-null constraint|null value in column/i,
        'No se pudo guardar por un error del sistema. '
        + 'Lo escrito sigue en pantalla. Avisa a Soporte.', ['23502']],
    // Antes que la genérica: el contenido de un aviso lo arma el editor, así que
    // si la base lo rechaza la persona sólo puede tocar las fotos y las marcas.
    [/announcements_contenido_valido/i, 'No se pudo guardar el formato del aviso. Revisa las fotos y las marcas de color.'],
    [/check constraint/i, 'Uno de los valores está fuera del rango permitido.', ['23514']],
    [/invalid input syntax|22P02|out of range/i, 'Uno de los valores tiene un formato incorrecto.', ['22003']],

    // — Esquema roto: nunca es culpa del usuario, así que nunca se le nombra —
    [/does not exist|schema cache|PGRST202|undefined_function|undefined_table|undefined_column/i,
        'Esta función no está disponible en este momento. Avisa a Soporte.'],

    // — Fallas internas de una edge function: no hay nada que la persona pueda hacer —
    [/^(INTERNAL|UNHANDLED\w*|DB_ERROR)$/, MENSAJE_GENERICO],

    // — Archivos —
    [/payload too large|file too large|exceeded the maximum/i,
        'El archivo es demasiado grande.', ['413']],
    [/mime type|not allowed|invalid_mime/i, 'Ese tipo de archivo no está permitido.'],
];

/**
 * Convierte cualquier error en un mensaje que se le puede mostrar a una persona.
 *
 * Acepta lo que sea: un Error, el `error` de supabase-js, un string, null.
 * Si el texto ya es copy del portal (español, sin marcas técnicas), lo devuelve
 * intacto — muchos `throw new Error('Selecciona una sucursal…')` del proyecto
 * dependen de eso y son buenos mensajes.
 *
 * El error crudo SIEMPRE se manda a la consola: lo que el usuario no debe ver,
 * quien depura sí lo necesita.
 *
 * @param {any} err            Error, objeto de supabase-js, o string.
 * @param {string} [fallback]  Mensaje si no hay traducción conocida.
 */
export function mensajeAmigable(err, fallback = MENSAJE_GENERICO) {
    if (err == null) return fallback;

    const crudo = typeof err === 'string'
        ? err
        : [err.message, err.details, err.hint, err.error_description,
            // Un código sólo de dígitos NO entra al texto que se compara: las
            // frases propias llevan montos y números de documento, y «Faltan
            // $413.20» se leía como «archivo demasiado grande» (Revisión,
            // 2026-12-21). Esos códigos se comparan aparte, contra `code` y
            // `status`, en el tercer elemento de cada regla.
            /^\d+$/.test(String(err.code ?? '')) ? null : err.code]
            .filter(Boolean).join(' · ');
    const codigos = typeof err === 'string' ? [] : [err.code, err.status, err.context?.status]
        .filter((c) => c != null && c !== '').map(String);

    if (!crudo && !codigos.length) return fallback;

    // Un error marcado `userFacing` lo escribió el portal PARA una persona
    // (`Object.assign(new Error('…'), { userFacing: true })`): se muestra tal
    // cual, sin pasar por las REGLAS — una frase propia que nombre «tiempo» o
    // «red» no tiene que cambiarse por la traducción de otra cosa. Sigue
    // pasando por `esTextoTecnico` (largo y marcas): la marca dice quién
    // escribió la frase, no que lo que lleva interpolado sea presentable.
    const marcado = /** @type {{ userFacing?: boolean, message?: unknown }} */ (err);
    if (marcado.userFacing === true && typeof marcado.message === 'string'
        && !esTextoTecnico(marcado.message)) {
        return marcado.message.trim();
    }

    // Se registra siempre que se traduce: es el único rastro que queda del texto
    // real una vez que la UI lo reemplaza.
    if (typeof console !== 'undefined') console.error('[error crudo]', err);
    reportar(err, crudo);

    // Dos pasadas: primero TODAS las reglas de texto, después los códigos. Un
    // código nunca le gana a una regla de texto más específica (Revisión,
    // 2026-12-21: un RLS de almacenamiento con status 403 salía como «sesión
    // vencida»). El 403 no está en ninguna lista: es «sin permiso», y lo dice
    // el texto que viene con él.
    for (const [re, amigable] of REGLAS) {
        if (re.test(crudo)) return amigable;
    }
    const porSuCodigo = REGLAS.find(([, , porCodigo]) => porCodigo?.some((c) => codigos.includes(c)));
    if (porSuCodigo) return porSuCodigo[1];

    // Sin traducción conocida: si el texto es presentable, se muestra; si tiene
    // forma de volcado técnico, se cambia por el genérico.
    //
    // Lo que se MUESTRA es sólo el mensaje, no la tira que se armó para
    // comparar. Los dos usos son distintos y hasta ahora se confundían: las
    // REGLAS de arriba necesitan el `code` adentro (matchean `23505`, `22P02`),
    // pero un `RAISE EXCEPTION` de Postgres trae siempre `code: 'P0001'`, así
    // que toda frase escrita para una persona salía a pantalla con un « · P0001»
    // pegado atrás — el código no dice nada y ninguna regla lo atrapa (necesita
    // dos puntos detrás para contar como técnico). Se compara con todo; se
    // muestra el mensaje.
    const visible = typeof err === 'string'
        ? err
        : (err.message || err.error_description || crudo);
    return esTextoTecnico(visible) ? fallback : visible.trim();
}

/**
 * Para el `setError(x?.message ?? '')` de siempre: sin error, lo que la
 * pantalla usaba para «nada» (`null` o `''`); con error, la frase amable.
 * `mensajeAmigable(null)` devuelve el genérico, así que reemplazarlo a ciegas
 * mostraría un error donde no lo hay.
 */
export function mensajeSiHay(err, siNoHay = null) {
    return err == null || err === '' ? siNoHay : mensajeAmigable(err);
}

/**
 * Para un formulario que se queda abierto con lo escrito: si lo que falló fue la
 * conexión, dice que no se perdió nada. El resto, como `mensajeAmigable`.
 */
export function mensajeAlGuardar(err, fallback = MENSAJE_GENERICO) {
    const frase = mensajeAmigable(err, fallback);
    return esErrorDeConexion(err) ? 'Sin internet. Lo que escribiste sigue aquí; inténtalo de nuevo.' : frase;
}

/**
 * La red de seguridad de una pieza que pinta un texto que le pasaron: una frase
 * del portal sale igual; lo técnico o en inglés se cambia, y el original le
 * llega a Soporte. El largo no se juzga: hay avisos propios de más de 240 letras.
 */
export function textoLegible(texto) {
    if (typeof texto !== 'string' || !texto.trim() || !esTextoTecnico(texto.slice(0, 240))) return texto;
    return mensajeAmigable(texto);
}

/**
 * Igual que `mensajeAmigable`, pero para errores que el portal lanza con un
 * prefijo de protocolo (`HEADCOUNT_LIMIT: …`, `OVERLAP_ERROR: …`). El texto
 * después del prefijo ya es copy escrita a mano y se respeta.
 */
export function mensajeConPrefijo(err, prefijo, fallback = MENSAJE_GENERICO) {
    const crudo = typeof err === 'string' ? err : (err?.message || '');
    if (crudo.startsWith(prefijo)) {
        const resto = crudo.slice(prefijo.length).replace(/^[:\s]+/, '').trim();
        if (resto && !esTextoTecnico(resto)) return resto;
    }
    return mensajeAmigable(err, fallback);
}
