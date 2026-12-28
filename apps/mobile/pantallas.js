import { router } from 'expo-router';

// Qué pantallas del portal ya son NATIVAS en la app, por su ruta del portal.
// Las demás se abren como el portal dentro de la app, con la misma sesión
// (estrategia mixta, decisión del usuario del 2026-09-28): todas abren desde
// el primer día y cada pantalla nativa que se agrega acá reemplaza a la web.
// El orden sale de cuánta gente distinta usa cada una (bitácora de acciones,
// 30 días al 2026-09-28): bitácoras 34, traslados 36, efectivo 34, pedidos 23.
// Módulos que la app NO muestra (ni en el Menú ni en Buscar), aunque el cargo
// los tenga: siguen en el portal. Clima organizacional y Encuestas internas
// (2026-11-12, usuario: «lo vamos a ocultar de la app»).
export const FUERA_DE_LA_APP = new Set(['encuesta', 'encuesta_admin']);

export const PANTALLAS_DE_LA_APP = {
  '/inicio': true,             // es la pestaña Inicio (los grupos de expo-router no cuentan en la ruta)
  '/chat-clientes': true, // la bandeja y cada conversación (`chat-clientes/[id]`), en vivo
  '/mayoristas': true, // Clientes Mayoristas: solicitudes, candidatos, mayoristas e historial; la ficha decide
  '/reclamos-clientes': true, // reclamos de clientes en sala: registrar, plazo de diez días hábiles y responder
  '/cargar-compra': true, // las facturas sin cargar y la compra armada
  '/impresion': true, // prueba de impresión y las cajas de las salas
  '/objetos-huerfanos': true,
  '/prueba-ios': true, // diagnóstico del teléfono
  '/mis-avisos': '/comunicados', // los comunicados (Sin leer / Leídos); las notificaciones son la pestaña `/avisos`
  '/my-announcements': '/comunicados', // la ruta vieja que llevaron los push de avisos hasta 2026-12-08: sin esto abría el portal web
  '/bitacoras': true,
  '/traslados': true,
  '/ventas-hoy': true,   // no existe en el portal: es la pantalla nativa de «Ventas de hoy»
  '/pedidos': true,       // la sala (llegada y conteo) y Bodega (generar, preparar, despachar, rutas, anular una sala)
  '/clientes': true,      // la lista, la ficha (ver y editar), el alta y «Sin número»
  '/minmax': '/minmax-producto', // la ficha de un producto en todas las salas; la revisión de la sala es `minmax-sala`
  '/caja': '/efectivo',     // Efectivo: hoy, y desde ahí cortes, diferencias y movimientos
  '/cortes': true,        // confirmar y descartar cortes (y entregar la caja) en el teléfono
  '/bolsas-sala': true,   // no existe en el portal: las bolsas de la sala (el widget); `/bolsas` sigue siendo el módulo completo
  '/monitor-ventas': true, // el «Monitor de ventas» del portal es un modal; en la app, su pantalla
  '/ventas': true,         // la lista de facturas con sus cifras; tocar una abre la venta
  '/cuentas-por-cobrar': true, // la cartera, la ficha de un crédito y el cobro
  '/avisos': '/gestionar-avisos', // OJO: la pestaña de la app `/avisos` son MIS avisos; esto es gestionarlos
  '/facturacion': true, // las colas: sin sello de Hacienda, observaciones y anuladas
  '/resumen-fiscal': true, // el movimiento de IVA del mes, renglón por renglón
  '/cierre-periodo': true, // la cadena del remanente; cerrar y reabrir
  '/libro-compras-completo': true, // qué se compró y qué es declarable, con su CSV
  '/libros-iva': true, // cada libro del mes, su detalle y las descargas
  '/cargos': true, // el organigrama como lista, y editar
  '/permisos': true, // qué puede cada cargo, módulo por módulo, y cambiarlos
  '/sesiones': true, // conexiones abiertas: cerrarlas y bloquear
  '/carnes-del-dia': true, // carnés de papel vivos: anularlos e imprimir
  '/encuesta-admin': true, // las encuestas internas y sus puntajes por persona
  '/encuestas-clientes': true, // lista y resultados (NPS, temas, sucursales, comentarios)
  '/encuestas-aplicar': true, // entrevistar a un cliente desde el teléfono, y el modo tablet (la encuesta pública a pantalla completa)
  '/marketing': true, // el mes de contenido, las piezas con sus diseños y las solicitudes
  '/galeria': true, // el material liberado para las salas, listo para compartir
  '/solicitudes-datos': true, // las solicitudes de datos personales: plazos, búsqueda, respuesta e impresión
  '/actualizacion-de-datos': true, // el estado de cada dato que se actualiza solo
  '/mantenimiento': true, // frenos de mercadería y candados de módulo, con confirmación
  '/auditoria-del-sistema': true, // la bitácora del sistema y su CSV
  '/notificaciones': true, // el historial: leídas y quitadas, con la misma tarjeta
  '/ofertas-clientes': true, // ofertas de Puntos Salud y pre-registros
  '/reservas': '/reservas-sala', // las reservas de la sala: apartar, retirar, recetas y saldos a favor (la misma del widget)
  '/torogoz': true, // la distribuidora: su menú y sus secciones (`/torogoz/<seccion>`)
  '/encuesta': true, // resultados del clima: índice, bloques, preguntas y comentarios
  '/preventa': true, // vender desde el teléfono: cliente, productos con lote y precio, cobro y enviar a caja; y las preventas de la sucursal
  '/novedades': true, // lo nuevo por cargo (con la animación de cada una); quien edita, «Quién las vio» y la prueba de Android
  '/nomina': true, // la quincena por sala y la boleta de cada persona
  '/nomina/aguinaldo': true, // las boletas de aguinaldo firmadas: subir, quién falta y la lista
  '/auditoria-de-tiempos': true, // día y quincena: marcas, faltas, tardanza; corregir, revisar, aprobar, cerrar y turnos extra
  '/monitor': true, // quién trabaja, está en pausa o no ha marcado, ahora; y quién llegó tarde
  '/promociones': true, // vigentes, el detalle con lo vendido por sala, el descuento, quién paga, el reparto y Rebajas
  '/cotizaciones': true, // la lista y el detalle; crear, editar e imprimir
  '/compras': true, // las compras del mes, su detalle con lote y vencimiento, y por producto
  '/sucursales': true, // por tipo: abierta ahora, horario, gente y alertas; la ficha, editar, expediente e historial
  '/proveedores': true, // el directorio, la ficha (con lo que se le debe) y clasificar
  '/laboratorios': true, // dónde está cada laboratorio en la sala, y corregirlo; la política de vencimiento
  '/cuentas-por-pagar': true, // lo que se debe por proveedor, registrar un pago y aprobar/anular
  '/metas': true, // el tablero del mes por sala, bono, confirmación e histórico
  '/cumplimiento': true, // tablero, vencimientos, registros (crear, cerrar, anular, imprimir el papel) y acreditaciones
  '/inyecciones': true, // por cobrar, pendientes, bitácora (con el libro del CSSP) y ajustes
  '/facturas-compra': true, // los documentos del mes; la ficha con productos, PDF, paquete ZIP, revisión y vincular
  '/reportes': true, // los reportes sueltos de administración; tocar uno lo abre
  '/corte-z': true, // el Gran Z mensual con su cotejo y el PDF
  '/puntos': true, // resumen, consulta del saldo, avisos, cuentas y traspasos
  '/bolsas': true, // el circuito de administración: recibir, contar y confirmar (la sala va a /bolsas-sala)
  '/inventario-inicial': true, // contar el inventario completo de una sucursal con la cámara; sin señal guarda en el teléfono
  '/gestion-stock': true, // sin venta por destino y vendidos sin Min/Max (pedir o aplicar)
  '/ventas-perdidas': true, // ver, marcar listo y reportar desde el mostrador
  '/conteo-inventario': '/conteos', // contar en el teléfono, con lote y vencimiento reales
  '/productos': true,      // el catálogo para consultar; la ficha trae existencias y precios
  '/fotos-productos': true, // la cola para completar foto y principio activo, con la cámara
  '/vacaciones': true,     // el plan del año mes por mes; asignar y aprobar
  '/horarios': true,       // la semana de la sala día por día, y editarla
  '/mis-documentos': true, // el expediente propio y los papeles de las solicitudes
  '/mi-perfil': true,      // la ficha propia: datos, horario, vacaciones, historial y editar contacto
  '/inventario': true,     // lo de una sala producto por producto; tocar uno abre su ficha nativa
  '/personal': true,       // el directorio por sala; la ficha de una persona es /empleado/[id]
  '/solicitudes': true,
  // Los dos ámbitos del portal son una sola bandeja en la app.
  '/solicitudes-personales': '/solicitudes',
  '/requests-personales': '/solicitudes',
  '/my-requests': '/solicitudes',
};

// La pantalla nativa de una ruta del portal: la misma ruta, otra, o ninguna.
const nativaDe = (ruta) => {
  const v = PANTALLAS_DE_LA_APP[ruta];
  return v === true ? ruta : (v || null);
};

// Abrir un módulo del menú: su pantalla nativa si ya la tiene, o el portal
// dentro de la app si todavía no.
export function abrirModulo(m) {
  router.push(nativaDe(m.path) ?? { pathname: '/portal', params: { ruta: m.path, nombre: m.label } });
}

// Las otras rutas del portal que llevan `?solicitud=<id>` (los avisos de la base
// usan `/requests-personales`).
const NOMBRAN_UNA = new Set(['/requests', '/requests-personales', '/my-requests', '/mis-documentos']);

// Adónde lleva una dirección del portal (la de un aviso, con su `?solicitud=…`,
// o un enlace del portal abierto en el teléfono): la pantalla nativa si la ruta
// ya la tiene, si no el portal en esa dirección exacta, que ya sabe abrir la
// solicitud que nombra. Devuelve un destino del router (texto u objeto).
export function destinoDeRuta(url) {
  const ruta = '/' + (url.split(/[?#]/)[0].split('/')[1] || '');
  // `/solicitudes?solicitud=…` nombra UNA: se abre ésa, no la bandeja.
  const una = ruta.startsWith('/solicitudes') || NOMBRAN_UNA.has(ruta) ? url.match(/[?&]solicitud=([^&#]+)/) : null;
  if (una) return { pathname: '/solicitud/[id]', params: { id: String(decodeURIComponent(una[1])) } };
  // Torogoz: `/torogoz/<seccion>` (y `/torogoz/venta/<id>`) es la misma ruta nativa.
  if (url.startsWith('/torogoz/')) return url;
  // Una persona (`/personal/empleado/<id>` o `/personal?empleado=<id>`): su
  // ficha nativa, no el directorio entero.
  const persona = url.match(/^\/personal\/empleado\/([^/?#]+)/) || (ruta === '/personal' ? url.match(/[?&]empleado=([^&#]+)/) : null);
  if (persona) return { pathname: '/empleado/[id]', params: { id: decodeURIComponent(persona[1]) } };
  // Un reporte suelto de administración, por su enlace.
  const reporte = url.match(/^\/reporte\/([^/?#]+)/);
  if (reporte) return { pathname: '/reporte/[clave]', params: { clave: decodeURIComponent(reporte[1]) } };
  // La pantalla nativa recibe la misma dirección con sus parámetros
  // (`/ventas-hoy?sala=3` abre esa sala).
  const nativa = nativaDe(ruta);
  return nativa ? nativa + url.slice(ruta.length) : { pathname: '/portal', params: { ruta: url } };
}

export function abrirRuta(url) {
  router.push(destinoDeRuta(url));
}

// Un destino del router escrito como dirección: lo que pide `+native-intent`.
export function destinoComoTexto(d) {
  if (typeof d === 'string') return d;
  const { pathname, params = {} } = d;
  const usados = new Set();
  const camino = pathname.replace(/\[(\w+)\]/g, (_, k) => { usados.add(k); return encodeURIComponent(String(params[k])); });
  const resto = Object.entries(params).filter(([k]) => !usados.has(k));
  return resto.length ? `${camino}?${resto.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&')}` : camino;
}

// Los tipos que tienen pantalla propia (contestar con cantidades, recibir).
// Se abren DIRECTO: pasar por `solicitud/[id]` y reemplazarla al cargar
// tumbaba la app en Android (2026-12-08, «ScreenStackFragment added into a
// non-stack container»: la barra se actualizaba sobre la pantalla que salía).
export const PANTALLA_PROPIA = {
  INVENTORY_TRANSFER_REQUEST: '/traslado/[id]',
  INVENTORY_TRANSFER_PUSH: '/envio/[id]',
};

// Una solicitud nombrada por un aviso: la pantalla nativa donde se decide.
// `tipo`, si se sabe, manda los traslados a su pantalla sin escala.
export function abrirSolicitud(id, tipo) {
  const propia = PANTALLA_PROPIA[tipo];
  router.push({ pathname: propia ?? '/solicitud/[id]', params: { id: String(id) } });
}
