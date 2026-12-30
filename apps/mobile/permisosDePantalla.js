// Qué módulos abren cada pantalla de la app: con UNO basta. Lo lee la raíz
// (`componentes/GuardiaDePantalla.js`). Las claves son las de
// `role_permissions`, las mismas que arman el Menú y las tarjetas de Inicio.
//
// La clave es el comienzo de la ruta y gana la más larga (`nomina/aguinaldo`
// antes que `nomina`). Una pantalla que se abre desde varios módulos los lleva
// todos. Una pantalla nueva sin renglón aquí no se abre, y la prueba
// `permisosDePantalla.test.js` lo dice antes.
//
// Sin importaciones: la prueba lo lee tal cual.

/** Pantallas de cada quien, o cuyo contenido decide la base fila por fila. */
export const LIBRE = 'libre';

const EFECTIVO = ['caja_vales', 'cortes_caja'];
const RESERVAS = ['reservas', 'dash_reservas'];
const BITACORAS = ['bitacoras', 'dash_bitacoras', 'dash_recetas_pendientes'];
const FICHA_DE_CLIENTE = ['clientes', 'preventa', 'puntos'];
const PEDIR_TRASLADO = ['traslados', 'dash_traslados', 'dash_inv_search', 'requests', 'preventa', 'productos', 'inventario', 'minmax'];

export const PERMISOS_DE_PANTALLA = {
  // ── De la app y de cada persona ──
  '(tabs)': LIBRE,
  '+not-found': LIBRE,
  index: LIBRE,
  entrar: LIBRE,
  'recuperar-contrasena': LIBRE,
  foto: LIBRE,
  avisos: LIBRE, // las notificaciones propias
  notificaciones: LIBRE,
  comunicados: LIBRE,
  'leer-avisos': LIBRE,
  'pestana-rapida': LIBRE,
  'personalizar-inicio': LIBRE,
  portal: LIBRE, // el portal hace su propia revisión
  visor: LIBRE, // muestra el archivo que le pasa otra pantalla
  'mi-perfil': LIBRE,
  'mis-documentos': LIBRE,
  // Las propias y las que toca decidir: la base entrega sólo ésas.
  solicitudes: LIBRE,
  solicitud: LIBRE,
  traslado: LIBRE,
  envio: LIBRE,
  // Sólo ofrece lo que el cargo puede pedir; lo personal lo pide cualquiera.
  'nueva-solicitud': LIBRE,
  'nueva/personal': LIBRE,
  novedades: ['novedades'],

  // ── Solicitudes de la sucursal ──
  'nueva/facturas': ['dash_annulment_req'],
  'nueva/factura': ['dash_annulment_req'],
  'nueva/cambio': ['dash_annulment_req'],
  'nueva/ajuste': ['dash_inv_movement'],
  'corregir-lote': ['dash_inv_movement'],
  'nueva/minmax': ['dash_minmax_req'],
  'pedir-traslado': PEDIR_TRASLADO,

  // ── Traslados y pedidos ──
  traslados: ['traslados', 'dash_traslados'],
  'enviar-producto': ['traslados', 'gestion_stock'],
  faltantes: ['traslados', 'dash_traslados'],
  'faltante-tardio': ['traslados', 'dash_traslados'],
  retiro: ['traslados', 'dash_traslados'],
  pedidos: ['pedidos'],
  pedido: ['pedidos'],

  // ── Efectivo ──
  efectivo: EFECTIVO,
  cortes: [...EFECTIVO, 'dash_cortes_sala'],
  corte: [...EFECTIVO, 'dash_cortes_sala'],
  'hacer-corte': EFECTIVO,
  'caja-dia': EFECTIVO,
  'caja-diferencias': EFECTIVO,
  'caja-movimientos': EFECTIVO,
  'diferencia-corte': EFECTIVO,
  'asentar-diferencias': EFECTIVO,
  'corregir-movimiento': EFECTIVO,
  'reenviar-ingreso': EFECTIVO,
  'resolver-pendiente': EFECTIVO,
  'meter-dinero': EFECTIVO,
  'sacar-dinero': [...EFECTIVO, 'bolsas', 'dash_bolsas_sala'],
  'mapfre-asegurado': EFECTIVO, // un tipo de «Meter dinero»
  'pagar-bono': EFECTIVO,
  'bono-sin-confirmar': EFECTIVO,
  'abono-apartado': [...EFECTIVO, ...RESERVAS],
  bolsas: ['bolsas'],
  'bolsas-sala': ['bolsas', 'dash_bolsas_sala'],
  'finalizar-efectivo': ['bolsas'],
  'depositos-banco': ['bolsas'],
  deposito: ['bolsas'],
  'conteos-bolsas': ['bolsas'],
  'cuentas-por-cobrar': ['cuentas_por_cobrar'],
  credito: ['cuentas_por_cobrar'],
  'credito/corregir': ['cuentas_por_cobrar', ...EFECTIVO],
  'cobrar-credito': ['cuentas_por_cobrar'],

  // ── Ventas ──
  preventa: ['preventa'],
  ventas: ['ventas'],
  venta: ['ventas'],
  vendedor: ['ventas'],
  'producto-vendido': ['ventas'],
  'ventas-hoy': ['dash_sales', 'ventas'],
  'monitor-ventas': ['dash_sales', 'ventas', 'schedules'],
  'ventas-perdidas': ['ventas_perdidas'],
  cotizaciones: ['cotizaciones'],
  cotizacion: ['cotizaciones'],
  metas: ['metas'],
  'meta-sala': ['metas'],
  'meta-nueva': ['metas'],
  'meta-gasto': ['metas'],
  promociones: ['promociones'],
  promocion: ['promociones'],
  'promocion-laboratorio': ['promociones'],
  'promocion-producto': ['promociones'],
  'promocion-reactivar': ['promociones'],
  descuento: ['promociones', 'ofertas_clientes'],

  // ── Clientes ──
  clientes: ['clientes'],
  cliente: FICHA_DE_CLIENTE,
  'cliente-nuevo': FICHA_DE_CLIENTE,
  'dui-visto': [...FICHA_DE_CLIENTE, ...RESERVAS],
  mayoristas: ['mayoristas'],
  mayorista: ['mayoristas'],
  puntos: ['puntos'],
  'puntos-cliente': ['puntos', 'clientes'],
  'puntos-nivel': ['puntos'],
  'puntos-regalo': ['puntos'],
  'asignar-cuenta': ['puntos'],
  'reservas-sala': RESERVAS,
  'reservas-terminadas': RESERVAS,
  reserva: RESERVAS,
  'reserva-anticipo': [...RESERVAS, 'preventa', ...EFECTIVO], // también es un tipo de «Meter dinero»
  'reserva-saldo': [...RESERVAS, 'preventa'],
  'reserva-retirar': [...RESERVAS, 'preventa'],
  'reserva-devolucion': RESERVAS,
  'reserva-llamada': RESERVAS,
  'reserva-prorroga': RESERVAS,
  'reserva-receta': [...RESERVAS, 'recetas_app', 'ofertas_clientes'],
  'reserva-resolver': RESERVAS,
  'encargo-accion': RESERVAS,
  'ofertas-clientes': ['ofertas_clientes'],
  oferta: ['ofertas_clientes', 'promociones'],
  banner: ['ofertas_clientes'],
  frase: ['ofertas_clientes'],
  historia: ['ofertas_clientes'],
  'historia-vistas': ['ofertas_clientes'],
  preregistro: ['ofertas_clientes'],
  'chat-clientes': ['chat_clientes'],
  'reclamos-clientes': ['reclamos_clientes'],
  'encuestas-clientes': ['encuestas_clientes'],
  'encuesta-cliente': ['encuestas_clientes'],
  'encuestas-aplicar': ['encuestas_aplicar'],
  marketing: ['marketing'],
  'marketing-ajustes': ['marketing'],
  'marketing-anotar': ['marketing'],
  'marketing-duplicar': ['marketing'],
  'marketing-editar': ['marketing'],
  'marketing-pauta': ['marketing'],
  'marketing-pieza': ['marketing'],
  'marketing-solicitud': ['marketing'],
  'marketing-versiones': ['marketing'],
  galeria: ['galeria'],

  // ── Productos e inventario ──
  productos: ['productos'],
  producto: ['productos', 'inventario', 'traslados', 'minmax'],
  'producto/enriquecer-srs': ['productos'],
  'producto/precios-por-revisar': ['productos'],
  'producto/principios': ['productos'],
  'producto/revision-factor': ['productos'],
  presentaciones: ['productos'],
  rentabilidad: ['productos'],
  'fotos-productos': ['fotos_productos'],
  'consulta-precios': ['dash_consulta_precios', 'productos'],
  precio: ['dash_consulta_precios', 'productos'],
  inventario: ['inventario'],
  'inventario-inicial': ['inventario_inicial'],
  'minmax-sala': ['minmax'],
  'minmax-producto': ['minmax'],
  'minmax-cero': ['minmax'],
  'minmax-config': ['minmax'],
  'minmax-historial': ['minmax'],
  'minmax-matriz': ['minmax'],
  'minmax-motivo': ['minmax'],
  agotados: ['minmax'],
  'gestion-stock': ['gestion_stock'],
  conteos: ['conteo_inventario'],
  conteo: ['conteo_inventario'],
  'consultas-existencia': ['conteo_inventario'],
  'consulta-existencia': ['conteo_inventario'],
  laboratorios: ['laboratorios'],

  // ── Bitácoras, recetas e inyecciones ──
  bitacoras: BITACORAS,
  'bitacora-correccion': ['bitacoras', 'dash_bitacoras'],
  'bitacoras-antibioticos': ['bitacoras'],
  'bitacoras-cierre': ['bitacoras'],
  'bitacoras-config': ['bitacoras'],
  'bitacoras-lotes': ['bitacoras'],
  'bitacoras-regencia': ['bitacoras'],
  'libro-receta': ['bitacoras'],
  folio: ['bitacoras'],
  receta: ['bitacoras', 'dash_recetas_pendientes'],
  cumplimiento: ['cumplimiento'],
  'cumplimiento-registro': ['cumplimiento'],
  inyecciones: ['inyecciones'],
  'inyeccion-asignar': ['inyecciones'],
  'inyeccion-ficha': ['inyecciones'],
  'inyeccion-ml': ['inyecciones'],
  'libro-inyeccion': ['inyecciones'],
  'aplicacion-inyeccion': ['inyecciones', ...EFECTIVO],

  // ── Compras y libros ──
  compras: ['compras'],
  compra: ['compras'],
  'cargar-compra': ['cargar_compra'],
  'propuesta-compra': ['cargar_compra'],
  'facturas-compra': ['facturas_compra'],
  'factura-compra': ['facturas_compra', 'libro_compras_completo', 'cargar_compra'],
  proveedores: ['proveedores'],
  proveedor: ['proveedores'],
  'proveedores-fiscal': ['proveedores'],
  'proveedores-lote': ['proveedores'],
  'cuentas-por-pagar': ['cuentas_por_pagar'],
  'cxp-proveedor': ['cuentas_por_pagar', 'proveedores'],
  facturacion: ['facturacion'],
  'libros-iva': ['libros_iva'],
  'libro-compras-completo': ['libro_compras_completo'],
  'cierre-periodo': ['cierre_periodo'],
  'resumen-fiscal': ['resumen_fiscal'],
  'corte-z': ['corte_z'],

  // ── Personal ──
  personal: ['staff_list'],
  empleado: ['staff_list', 'monitor', 'branches'],
  'empleado/accion': ['staff_list', 'staff_detail'],
  'empleado/editar': ['staff_list', 'staff_detail'],
  'empleado/expediente': ['staff_list', 'staff_detail'],
  'empleado/historial': ['staff_list', 'staff_detail'],
  'empleado/ingreso-vacaciones': ['staff_list', 'staff_detail'],
  'empleado/practicante': ['staff_list'],
  'empleado/recontratar': ['staff_list', 'staff_detail'],
  'empleado/sancion': ['staff_list', 'staff_detail'],
  'seguro-de-vida': ['staff_list'],
  monitor: ['monitor'],
  'auditoria-de-tiempos': ['time_audit'],
  horarios: ['schedules'],
  vacaciones: ['vacation_plan'],
  nomina: ['payroll'],
  'nomina/aguinaldo': ['aguinaldo'],
  boleta: ['payroll'],
  encuesta: ['encuesta'],
  'encuesta-admin': ['encuesta_admin'],
  'encuesta-interna': ['encuesta_admin'],

  // ── Administración ──
  sucursales: ['branches'],
  sucursal: ['branches', 'bitacoras'],
  cargos: ['roles'],
  permisos: ['permissions'],
  'gestionar-avisos': ['announcements'],
  sesiones: ['sesiones'],
  'carnes-del-dia': ['carne_temporal'],
  'solicitudes-datos': ['datos_personales'],
  'solicitud-datos': ['datos_personales'],
  'incidente-datos': ['datos_personales'],
  'actualizacion-de-datos': ['sync_health'],
  mantenimiento: ['maintenance'],
  'auditoria-del-sistema': ['auditview'],
  'objetos-huerfanos': ['orphan_objects'],
  impresion: ['impresion'],
  'prueba-ios': ['ios_test'],
  reportes: ['reportes_privados'],
  reporte: ['reportes_privados'],
  torogoz: ['distribucion'],
};

// Un aviso que también le llega a quien no tiene el módulo lo lleva a lo suyo:
// «se vence tu documento» abre el Personal de quien lo administra y Mis
// documentos de los demás.
const LO_SUYO = { personal: '/mis-documentos' };

/** El renglón que manda para una pantalla (`pedido/ruta/[id]` → `pedido`). */
export function renglonDe(nombre) {
  const partes = String(nombre ?? '').split('/').filter((p) => p && !p.startsWith('['));
  if (partes.at(-1) === 'index' && partes.length > 1) partes.pop();
  for (let n = partes.length; n > 0; n -= 1) {
    const clave = partes.slice(0, n).join('/');
    if (Object.hasOwn(PERMISOS_DE_PANTALLA, clave)) return clave;
  }
  return null;
}

/** ¿Se puede abrir? `puede` es el `hasPermission` de la sesión. */
export function puedeAbrir(nombre, puede) {
  const clave = renglonDe(nombre);
  if (!clave) return false;
  const pide = PERMISOS_DE_PANTALLA[clave];
  return pide === LIBRE || pide.some((k) => puede(k));
}

/** Adónde va quien no la puede abrir: a lo suyo, o a Inicio (`null`). */
export const enSuLugar = (nombre) => LO_SUYO[renglonDe(nombre)] ?? null;
