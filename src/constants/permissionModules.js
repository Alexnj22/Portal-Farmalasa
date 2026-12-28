// Registro de módulos para permisos: grupo → módulos con etiqueta CLARA,
// descripción de una línea, ícono y sus sub-permisos.
//
// ── El campo `sub:` y por qué cada entrada lleva `tipo` ────────────────────
// Hasta la auditoría del 2026-08-03 esto se llamaba `tabs:` y ahí adentro
// convivían dos cosas distintas: pestañas de verdad (`ventas_tab_ventas`) y
// capacidades que no son pestañas (`minmax_ver_costos` gatea columnas de costo,
// `conteo_ver_sistema` rompe el conteo ciego, `facturas_compra_descargar` gatea
// la descarga). La pantalla las mostraba todas bajo el rótulo "Pestañas", que
// para la mitad era mentira — y el peor caso, `productos_tab_catalogo_costos`,
// se llamaba `tab` y gateaba una columna.
//
// Ahora `sub` es la lista de sub-permisos y cada uno declara qué es:
//     tipo: 'tab' → una pestaña de la vista
//     tipo: 'cap' → una capacidad (descargar, ver montos, ver costos, abrir)
// La pantalla de Permisos las pinta en dos bloques separados. El canon de
// nombres vive en docs/planes-cerrados/AUDITORIA-PERMISOS-2026-08-03.md §7-bis: la clave
// empieza SIEMPRE por la del módulo, y `_tab_` es solo para pestañas.
//
// Vivía dentro de PermissionsView.jsx. Se extrajo el 2026-07-29 para que la vista
// de Mantenimiento muestre los mismos nombres — a pedido del usuario, "el nombre
// de los módulos debe ser claro, como en permisos". El registro de AppLayout
// (constants/moduleMap.js) tiene etiquetas de MENÚ, que son más cortas y a veces
// ambiguas fuera de su grupo: ahí `staff_list` es "Listado" y acá es "Listado de
// Personal"; `staff_detail` no está en el menú y acá es "Expediente completo".
import { tematicaDe } from './dashboardTabs';

const GRUPOS_CRUDOS = [
    {
        group: 'Autogestión',
        color: 'text-success-text',
        modules: [
            // `emp_requests` («Mis Solicitudes») se fue el 2026-08-11: era la
            // segunda llave de la misma puerta. Quien sólo manda las suyas hoy
            // lleva `requests_personales` con alcance «sólo míos» — una fila
            // en esta pantalla en vez de dos que se contradicen.
            { key: 'emp_announcements', label: 'Mis avisos',          desc: 'Recibir y leer comunicados internos dirigidos al empleado',  icono: 'Bell',          hasApprove: false },
            // (2026-11-16) Lo nuevo del portal y la app, con cómo se hace.
            { key: 'novedades',         label: 'Novedades',           desc: 'Ver lo nuevo del portal y la app, con una animación o foto de cómo se hace cada cosa, y dejar el correo de Android para la prueba de la app del personal. Editar = ver la lista de correos de la prueba y marcarlos como agregados en Google Play', icono: 'Megaphone', hasApprove: false },
            { key: 'emp_profile',       label: 'Mi perfil',           desc: 'Ver y actualizar datos personales propios',                  icono: 'User',          hasApprove: false },
            { key: 'emp_documents',     label: 'Mis documentos',      desc: 'Consultar documentos personales: incapacidades, constancias, etc.', icono: 'FolderOpen', hasApprove: false },
        ],
    },
    {
        group: 'Personal',
        color: 'text-chart-3-text',
        modules: [
            { key: 'staff_list',   label: 'Listado de personal',    desc: 'Ver y buscar empleados, datos básicos y estado',            icono: 'User',          hasApprove: false, hasScope: true, sub: [
                { key: 'staff_list_descargar', label: 'Descargar el listado (CSV)', tipo: 'cap' },
            ]},
            { key: 'staff_detail', label: 'Expediente completo',    desc: 'Perfil, historial, eventos y documentos del empleado',      icono: 'User',          hasApprove: false, hasScope: true },
            { key: 'staff_salary', label: 'Salarios e ingresos',    desc: 'Información salarial y ajustes de nómina (datos sensibles)',icono: 'User',          hasApprove: false, hasScope: true },
        ],
    },
    {
        group: 'Asistencia',
        color: 'text-warning',
        modules: [
            { key: 'monitor',      label: 'Monitor en tiempo real', desc: 'Monitoreo en vivo de marcaciones y asistencia activa',      icono: 'Monitor',       hasApprove: false, hasScope: true },
            { key: 'time_audit',   label: 'Auditoría de tiempos',   desc: 'Revisión y corrección de marcaciones históricas',           icono: 'AlertTriangle', hasApprove: false, hasScope: true, sub: [
                { key: 'time_audit_descargar', label: 'Descargar las marcaciones (CSV)', tipo: 'cap' },
            ]},
        ],
    },
    {
        group: 'Operaciones',
        color: 'text-chart-1-text',
        modules: [
            { key: 'schedules',    label: 'Horarios y turnos',      desc: 'Creación y asignación de horarios semanales',               icono: 'Calendar',      hasApprove: false, hasScope: true, sub: [
                { key: 'schedules_tab_calendar', label: 'Calendario',         tipo: 'tab' },
                { key: 'schedules_tab_shifts',   label: 'Catálogo de turnos', tipo: 'tab' },
                { key: 'schedules_tab_holidays', label: 'Feriados',           tipo: 'tab' },
            ]},
            // ── Las solicitudes se partieron en dos el 2026-08-10 ────────────
            // `approval_requests` guarda dos cosas que no se parecen: las que
            // hablan de la SALA (existencia y facturas) y las que hablan de una
            // PERSONA (vacaciones, incapacidad, anticipo). Con un solo módulo,
            // abrirle el centro a la sala —pedido del usuario: «toda la
            // sucursal debe poder ver las solicitudes»— le habría abierto de
            // arrastre quién está incapacitado y quién pidió adelanto.
            //
            // El corte lo hace `es_solicitud_operativa()` en Postgres, y las
            // policies de `approval_requests` piden un módulo u otro según de
            // qué lado caiga el tipo. Un tipo nuevo sin clasificar cae en
            // PERSONAL, que es el lado cerrado.
            { key: 'requests',     label: 'Solicitudes de sucursal', desc: 'El centro de solicitudes de la sucursal: descartes y cargas de inventario, traslados, Mín/Máx y cambios a facturación. Ver = estar al día de lo que pidió la sucursal y cómo se resolvió; Aprobar = decidirlas', icono: 'ClipboardList', hasApprove: true,  hasScope: true },
            // ── Las cuatro familias de «decidir» de la bandeja de sucursal ──
            // Aprobar dejó de ser un solo interruptor en v2.576.0: «Ver» sigue
            // siendo uno —abrir la bandeja, arriba— pero DECIDIR se reparte,
            // para poder delegar una parte sin entregar el resto.
            //
            // Estos dos son sólo un permiso de decisión: no abren ninguna
            // pantalla propia, por eso llevan `soloAprobar` y la tarjeta no
            // dibuja Ver ni Editar. Traslados y Min/Max completan el cuadro
            // desde sus propios módulos —no se duplican acá a propósito: el
            // mismo permiso escrito dos veces se contradice en cuanto alguien
            // toca uno solo.
            { key: 'requests_facturacion', label: 'Decidir: facturación', desc: 'Resolver las solicitudes que tocan una factura ya emitida: anularla, cambiarle la forma de pago, el vendedor o el cliente', icono: 'Receipt', hasApprove: true, hasScope: true, soloAprobar: true, familiaDe: 'requests', enTarjetaAparte: true },
            { key: 'requests_inventario',  label: 'Decidir: inventario',  desc: 'Resolver las solicitudes de carga y de descarte de existencia: son las que mueven el inventario de la sucursal', icono: 'PackageMinus', hasApprove: true, hasScope: true, soloAprobar: true, familiaDe: 'requests', enTarjetaAparte: true },
            { key: 'requests_minmax',      label: 'Decidir: Mín/Máx',     desc: 'Resolver las solicitudes de ajuste de mínimo y máximo. Publicar cambios de Mín/Máx está en su propio módulo', icono: 'BarChart2', hasApprove: true, hasScope: true, soloAprobar: true, familiaDe: 'requests', enTarjetaAparte: true },
            { key: 'requests_caja',        label: 'Decidir: caja',        desc: 'Resolver los pedidos de anular o corregir el monto de un movimiento de caja ya anotado. Quien lo anotó no puede deshacerlo: un movimiento ya contado es dinero', icono: 'Wallet', hasApprove: true, hasScope: true, soloAprobar: true, familiaDe: 'requests', enTarjetaAparte: true },
            /* Módulo aparte de `requests_caja` y no una capacidad suya, por pedido
             * del usuario (2-sep): «para asignarle a otras personas también el
             * permiso». Son dos públicos — quien corrige un vale del cajón no es
             * necesariamente quien decide sobre la cartera de créditos—, y con un
             * solo interruptor dar uno regala el otro. */
            { key: 'requests_cuentas_por_cobrar', label: 'Decidir: cuentas por cobrar', desc: 'Resolver los pedidos de anular o corregir un abono ya cobrado. Quien lo cobró no puede deshacerlo: un abono aplicado es dinero. Corregirlo se aplica borrando el abono y volviendo a hacerlo, que es lo único que el sistema de la caja permite', icono: 'HandCoins', hasApprove: true, hasScope: true, soloAprobar: true, familiaDe: 'requests', enTarjetaAparte: true },
            { key: 'requests_personales', label: 'Solicitudes personales', desc: 'Las que hablan de una persona y no de la sucursal: vacaciones, permiso, incapacidad, anticipo salarial y constancias. Ver aquí es ver datos sensibles de otras personas', icono: 'Palmtree', hasApprove: true, hasScope: true },
            // Módulo aparte de `requests` a propósito: acá `can_approve` habilita
            // confirmar un traslado de la propia sala y NADA más. Metido dentro de
            // Solicitudes, dárselo a una jefatura de sala le entregaría de arrastre
            // las vacaciones y los anticipos de su gente.
            // La descripción decía sólo «Confirmar el envío…», que era cierto
            // cuando el módulo era únicamente la baldosa del tablero. Desde que
            // tiene vista propia (`/traslados`, 2026-08-07) también abre el
            // historial, y buscarlo en esta pantalla por «vista» o «historial»
            // no daba nada — reportado así: «¿no está en permisos?».
            { key: 'traslados',    label: 'Traslados entre sucursales',  desc: 'Abrir la vista de traslados, con lo que está en camino y el historial con sus motivos. Confirmar el traslado de producto que otra sucursal pide',  icono: 'Truck',         hasApprove: true,  hasScope: true },
            { key: 'vacation_plan',label: 'Plan de vacaciones',     desc: 'Planificación anual de períodos vacacionales',              icono: 'Palmtree',      hasApprove: false, hasScope: true },
            { key: 'payroll',      label: 'Nómina',                 desc: 'Generación, edición y aprobación de planillas quincenales',  icono: 'DollarSign',    hasApprove: true,  hasScope: true, sub: [
                // La boleta y la planilla impresas se llevan el salario de cada
                // empleado en papel. Es la descarga más sensible del portal.
                { key: 'payroll_descargar', label: 'Imprimir boletas y planilla', tipo: 'cap' },
            ]},
            // Módulo aparte de `payroll` por decisión del usuario (2026-12-18): las
            // boletas de aguinaldo firmadas las cargan sólo Talento Humano y
            // Supervisión, y `payroll` con editar lo tienen otros cargos. El
            // alcance lo lee la base (`aguinaldo_alcance`): «Toda la red» ve
            // todas; «Sucursal», las de la gente de su sucursal.
            { key: 'aguinaldo',    label: 'Aguinaldo',              desc: 'Ver las boletas de aguinaldo firmadas. Con editar, cargarlas al expediente de cada persona',  icono: 'Gift',          hasApprove: false, hasScope: true },
        ],
    },
    {
        group: 'Comercial',
        color: 'text-success',
        modules: [
            // Sin `_ver_montos` a propósito (canon §7-bis): en Ventas el monto ES
            // la vista — esconder los $ deja una pantalla sin sentido.
            // Lo que sí se puede separar es el RESUMEN del período: las tarjetas
            // de arriba (total vendido, ticket promedio, utilidad, margen) son el
            // consolidado de la sala, y se puede querer que alguien trabaje la
            // lista factura por factura sin ver el acumulado. Gatea las tarjetas
            // de las tres pestañas, no las columnas de la tabla.
            { key: 'ventas',        label: 'Ventas',        desc: 'Anulaciones en tiempo real, ranking de vendedores y productos más vendidos', icono: 'TrendingUp', hasApprove: false, hasScope: true, sub: [
                { key: 'ventas_tab_ventas',     label: 'Ventas',     tipo: 'tab' },
                { key: 'ventas_tab_vendedores', label: 'Vendedores', tipo: 'tab' },
                { key: 'ventas_tab_productos',  label: 'Productos',  tipo: 'tab' },
                // «Inyecciones» se mudó a su propia vista el 2026-10-02 — ver el
                // módulo `inyecciones` más abajo.
                { key: 'ventas_ver_cards',      label: 'Ver las tarjetas de resumen', tipo: 'cap' },
                // El aviso de «esto no es venta de productos». Va como permiso
                // propio y no montado en `ventas_ver_cards` porque el aviso
                // aparece en CUATRO pantallas —Ventas, Metas, Horarios y Cortes—
                // y sólo una de ellas es Ventas; atarlo a las tarjetas de acá
                // habría dejado a la jefatura de sala sin el aviso en su propia
                // meta. Apagado, la pantalla muestra la venta entera sin nota,
                // que es exactamente lo que ve hoy quien atiende el mostrador.
                { key: 'ventas_no_producto',    label: 'Ver el aviso de cobros que no son venta de productos', tipo: 'cap' },
            ]},
            // Cortes de caja va pegado a Ventas: es el dinero de esas mismas
            // ventas. `hasScope` porque la sala mira la suya y la supervisión
            // mira todas — el mismo alcance que ya tiene Ventas.
            { key: 'cortes_caja',   label: 'Cortes de caja', desc: 'Confirmar o descartar los cortes de cada sucursal, con la diferencia de cada tramo y qué revisar cuando no cuadra', icono: 'Wallet', hasApprove: false, hasScope: true, sub: [
                // Capacidad y no pestaña: gatea la ACCIÓN, no la vista. La
                // pestaña Diferencias la ve quien ve Cortes; resolver —dar la
                // causa, asignar responsables, abonar y anotar— sólo quien
                // tenga esto (usuario, 2026-09-25: «solo jefe y subjefe que
                // puedan asignar y abonar»). El alcance es el de Cortes.
                { key: 'cortes_caja_resolver', label: 'Resolver diferencias: causa, responsables y abonos', tipo: 'cap' },
            ]},
            // Lo que pasa DESPUÉS del corte: el efectivo se guarda en una bolsa
            // y espera ahí hasta que alguien lo retira, hasta tres días. `can_edit`
            // es guardar la bolsa e imprimir su etiqueta; el alcance es el mismo
            // criterio que los cortes — la sala trabaja la suya, la supervisión
            // ve todas.
            // Módulo aparte y NO una capacidad de `bolsas`: hace que el portal
            // escriba un vale en el sistema de la caja, y eso corre lo que el corte
            // espera. No puede viajar de arrastre con el permiso de guardar una
            // bolsa. Hoy lo tiene un solo cargo, por pedido del usuario, para poder
            // hacer la primera prueba cuando lo considere.
            /* `hasScope` es la diferencia entre «operar mi caja» y «operar la de
             * cualquiera de las siete salas». Nació en `false` y así estuvo
             * hasta el 31-ago: la sala viajaba desde el navegador y ninguna de
             * las dos edge functions de caja miraba el alcance, así que quien
             * tenía el permiso abría, anotaba, cortaba y cerraba la caja de
             * todas — y un corte no se deshace. Sin el selector acá tampoco
             * había forma de acotarlo aunque alguien quisiera. */
            { key: 'caja_vales',    label: 'Mi caja (operar desde el portal)', desc: 'Abrir la caja, anotar ingresos y vales, hacer el corte con el conteo a ciegas y cerrar el día desde el portal. Ver muestra el estado; editar es lo que opera. El alcance decide si es solo su sucursal o todas', icono: 'Wallet', hasApprove: false, hasScope: true },
            /* Vista propia y no una capacidad de `caja_vales`, porque son dos
             * preguntas distintas: `caja_vales` es *operar mi caja HOY* y esto
             * es *quién nos debe de los últimos dos años*. La cartera se revisa
             * en otro momento y la mira otra gente.
             *
             * `hasScope` por lo mismo que las otras dos de caja: la sala cobra
             * lo suyo y la supervisión ve las seis. Y el alcance lo cobra el
             * SERVIDOR — mandar otra sala en la petición no muestra su cartera.
             *
             * `can_edit` es abonar, y abonar mete efectivo al cajón: cuenta
             * para el corte de ese día. Además NO se puede deshacer — el
             * sistema de la caja no tiene forma de anular un abono. */
            // Las aplicaciones de inyección (2026-10-02): vista propia. El alcance
            // decide si se ve la sala propia o todas. La sala ve pendientes y
            // bitácora de lo suyo; «Por cobrar» nombra a su propio equipo y es de
            // supervisión (decisión del usuario del 2026-09-23 que sigue en pie).
            // Dos capacidades aparte: confirmar las aplicaciones por producto y
            // asignar cobros es de supervisión; el precio, de gerencia.
            { key: 'inyecciones', label: 'Inyecciones', desc: 'Las aplicaciones de inyección pagadas: qué venta no cobró su aplicación, qué tiene cada cliente pagado y sin aplicar, y la bitácora de quién cobró y quién aplicó', icono: 'Syringe', hasApprove: false, hasScope: true, sub: [
                { key: 'inyecciones_tab_por_cobrar', label: 'Por cobrar', tipo: 'tab' },
                { key: 'inyecciones_tab_pendientes', label: 'Pendientes', tipo: 'tab' },
                { key: 'inyecciones_tab_bitacora',   label: 'Bitácora',   tipo: 'tab' },
                { key: 'inyecciones_dosis',   label: 'Confirmar aplicaciones por producto y asignar cobros', tipo: 'cap' },
                { key: 'inyecciones_precios', label: 'Cambiar el precio de la aplicación', tipo: 'cap' },
                { key: 'inyecciones_confirmar', label: 'Confirmar en la bitácora las aplicaciones que hizo (enfermería)', tipo: 'cap' },
                { key: 'inyecciones_ver_todas', label: 'Ver también las aplicaciones que enfermería no confirmó', tipo: 'cap' },
            ]},
            { key: 'pagos_en_linea', label: 'Pagos en línea', desc: 'Los cobros con tarjeta de la app Puntos Salud y de los enlaces de pago. Ver es mirar la lista; editar es ANULAR un pago: la pasarela le devuelve el dinero a la tarjeta del cliente y la reserva se cancela. No se puede deshacer', icono: 'CreditCard', hasApprove: false, hasScope: false },
            { key: 'cuentas_por_cobrar', label: 'Cuentas por cobrar', desc: 'Quién debe, desde cuándo y cuánto, en las seis sucursales. Ver es mirar la cartera y el plazo del mes; editar es abonar. El efectivo entra a la caja, cuenta para el corte del día y no se puede deshacer', icono: 'HandCoins', hasApprove: false, hasScope: true },
            { key: 'bolsas',        label: 'Bolsas de efectivo', desc: 'El efectivo que la sucursal guarda al confirmar un corte: cuánto hay en la sucursal, cuántos días lleva esperando el retiro, la etiqueta que va pegada a cada bolsa, y marcarlas como entregadas', icono: 'Package', hasApprove: false, hasScope: true, sub: [
                // Módulo aparte y no una capacidad de `bolsas` porque son dos
                // públicos: la sala entrega, administración recibe y cuenta. Con
                // un solo permiso, darle a la sala lo suyo le daría también el
                // poder de dar por buena su propia bolsa.
                { key: 'bolsas_conteo', label: 'Recibir y contar el dinero (administración)', tipo: 'cap' },
                // Decisión del usuario (2026-08-17): «los totales de dinero no
                // los deben ver los dependientes, solo quien tenga permisos».
                // Sin esto, la sala mueve las bolsas viendo cuánto hay adentro
                // de cada una — y para moverlas alcanza el folio y el día.
                // Arranca ENCENDIDA sólo para quien recibe y cuenta el dinero,
                // al revés que las otras `*_ver_montos`, que se sembraron para
                // todo rol que ya veía el módulo padre.
                { key: 'bolsas_ver_montos', label: 'Ver los montos', tipo: 'cap' },
                // El carril de resumen del circuito: cuánto hay en la sala, en
                // camino, por contar y sin resolver. Va aparte de
                // `bolsas_ver_montos` porque son dos preguntas —ver el resumen y
                // ver cuánta plata hay—: sin montos el carril cuenta BOLSAS, que
                // es lo que la sala necesita para moverlas. Pedido del usuario
                // (2026-08-20): «necesita cards la vista, con permiso, solo para
                // admin ahora». Arranca encendida sólo para el área
                // administrativa, igual que `bolsas_ver_montos`.
                { key: 'bolsas_ver_cards', label: 'Ver las tarjetas de resumen', tipo: 'cap' },
            ]},
            { key: 'facturacion',   label: 'Facturación',   desc: 'Anuladas, pendientes MH, saltos de correlativo, pagos no-efectivo y observaciones', icono: 'FileText',   hasApprove: false, hasScope: true, sub: [
                { key: 'facturacion_tab_anuladas',      label: 'Anuladas',      tipo: 'tab' },
                { key: 'facturacion_tab_pendiente_mh',  label: 'Pendiente MH',  tipo: 'tab' },
                { key: 'facturacion_tab_saltos',        label: 'Saltos',        tipo: 'tab' },
                { key: 'facturacion_tab_no_efectivo',   label: 'No Efectivo',   tipo: 'tab' },
                { key: 'facturacion_tab_observaciones', label: 'Observaciones', tipo: 'tab' },
                { key: 'facturacion_ver_montos',        label: 'Ver montos',    tipo: 'cap' },
            ]},
            // Tampoco lleva `_ver_montos`: una cotización sin precios no es nada.
            // (2026-10-21) La pantalla de Reservas del menú. El widget del Inicio
            // sigue con su propio permiso (`dash_reservas`).
            { key: 'reservas',       label: 'Reservas',      desc: 'Los productos que los clientes apartaron (desde la app Puntos Salud o con anticipo en la caja), los pedidos a domicilio, los saldos a favor y los encargos. Ver = mirar las reservas; editar = apartar y avisar, entregar, cancelar y aplicar un saldo a favor. Con alcance «su sucursal», sólo las de la propia; con «todas», las de todas las sucursales', icono: 'ShoppingBag', hasApprove: false, hasScope: true },
            // (2026-11-16) Vender desde el portal: la venta llega armada a caja.
            { key: 'preventa',       label: 'Preventa',      desc: 'Armar una venta en el portal y mandarla a caja con el precio que le toca al cliente: Público sin datos, Preferente con datos, el suyo al mayorista y Mayoreo Plus al personal. Ver = mirar las preventas; editar = enviarlas, corregirlas y anularlas mientras no se facturen; aprobar = autorizar otro precio, con motivo. Con alcance «su sucursal», sólo en la propia; con «todas», en cualquiera', icono: 'Receipt', hasApprove: true, hasScope: true },
            { key: 'cotizaciones',   label: 'Cotizaciones',  desc: 'Crear, guardar e imprimir cotizaciones con productos del catálogo, IVA y retención', icono: 'Receipt',       hasApprove: false, hasScope: true, sub: [
                { key: 'cotizaciones_descargar', label: 'Imprimir / guardar PDF', tipo: 'cap' },
            ]},
            { key: 'clientes',       label: 'Clientes',      desc: 'Datos fiscales del cliente: identidad (DUI/NIT/NRC), categoría, contacto y ubicación con la cascada departamento-municipio-distrito. Muestra la facturación de cada cliente para saber qué datos vale la pena completar. Editar = corregir los datos; los datos de un contribuyente exigen confirmación aparte', icono: 'Contact', hasApprove: false, sub: [
                // Acá el monto SÍ es una columna más: la ficha fiscal se completa
                // igual sin ver cuánto factura cada cliente.
                { key: 'clientes_ver_montos', label: 'Ver la facturación por cliente', tipo: 'cap' },
                // Crear una ficha nueva. Desde el 2026-11-15 los clientes nacen en el
                // portal y el portal los da de alta en la caja (lo tiene todo cargo que ve Clientes).
                { key: 'clientes_crear', label: 'Crear clientes nuevos', tipo: 'cap' },
            ]},
            { key: 'mayoristas',     label: 'Clientes Mayoristas', desc: 'Las solicitudes para ser Cliente Mayorista (del cliente en la app o del dependiente), los candidatos (quien compró a precio de mayoreo en 6 meses) con su historial, y los aprobados con su precio y su rango. Ver = mirar; editar = proponer un cliente; aprobar = aprobar, rechazar, cambiar el precio o retirar (quien aprueba no puede ser quien pidió)', icono: 'Gem', hasApprove: true },
            { key: 'reclamos_clientes', label: 'Reclamos de clientes', desc: 'Los reclamos que un cliente presenta en la sucursal sobre el programa de puntos, las reservas o su condición de Cliente Mayorista. Los tres reglamentos dan diez días hábiles para responder y el portal avisa antes de que venzan. Editar = registrar el reclamo en la sucursal; aprobar = responderlo', icono: 'MessageSquareWarning', hasApprove: true },
            { key: 'puntos',         label: 'Puntos',        desc: 'El programa de puntos entero: lo acumulado y canjeado por día y por sucursal, los avisos de canjes sin saldo y anulaciones con puntos ya gastados, cuándo vencen, y las cuentas del sistema anterior que quedaron por asignar. Editar = asignar una de esas cuentas a un cliente', icono: 'Star', hasApprove: false, sub: [
                // Una por pestaña (pedido del usuario, 2026-09-25). Avisos es sólo
                // de administración; Consulta la ve también la caja.
                { key: 'puntos_tab_resumen',     label: 'Resumen',             tipo: 'tab' },
                { key: 'puntos_tab_consulta',    label: 'Consulta',            tipo: 'tab' },
                { key: 'puntos_tab_avisos',      label: 'Avisos',              tipo: 'tab' },
                { key: 'puntos_tab_por_asignar', label: 'Cuentas por asignar', tipo: 'tab' },
                // Niveles, raspable, tope y beneficios del mayorista (2026-10-19).
                // Editar = cambiarlos y encender o apagar los niveles.
                { key: 'puntos_tab_niveles',     label: 'Niveles',             tipo: 'tab' },
                { key: 'puntos_ajustar',         label: 'Dar o quitar puntos a mano', tipo: 'cap' },
                // Las tarjetas de cifras de Resumen y Consulta: sólo administración
                // (pedido del usuario, 2026-10-01).
                { key: 'puntos_tarjetas',        label: 'Ver las tarjetas de cifras', tipo: 'cap' },
            ]},
            { key: 'metas',          label: 'Metas',         desc: 'Metas mensuales de venta por sucursal: cumplimiento en vivo, proyección de cierre e histórico con el tramo del bono', icono: 'Target', hasApprove: true, hasScope: true },
            { key: 'promociones',    label: 'Promociones',   desc: 'Campañas de laboratorio que pagan por unidad vendida (el lote repartido por sucursal, su avance y lo que habría ganado cada persona) y los descuentos que la venta le rebaja al producto', icono: 'DollarSign', hasApprove: true, hasScope: true },
            { key: 'marketing',      label: 'Marketing',     desc: 'Planificador de contenido para redes: el calendario del mes, el flujo de cada pieza con el diseñador, las solicitudes, la revisión del calendario y la pauta. Ver = mirar, comentar y pedir; editar = planificar y subir diseños; aprobar = revisar el calendario', icono: 'Megaphone', hasApprove: true },
            { key: 'encuestas_clientes', label: 'Encuestas a clientes', desc: 'Encuestas de satisfacción, NPS y percepción: se diseñan, gerencia las aprueba, se publican y se aplican por QR, entrevista o tablet. Ver = mirar encuestas y resultados; editar = diseñar, publicar y cerrar; aprobar = aprobar o devolver antes de publicar', icono: 'ClipboardCheck', hasApprove: true },
            // (2026-10-19) Revisar la receta que el cliente sube en la app. Antes la
            // decidía cualquiera que manejara las reservas de la sala; ahora es un
            // permiso propio. Aprobar = aprobar, pedir otra foto o rechazar; con
            // alcance «su sala», sólo las de su sala.
            { key: 'recetas_app', label: 'Recetas de la app', desc: 'Revisar la foto de la receta que el cliente sube al reservar un producto bajo receta desde la app Puntos Salud: aprobarla (la reserva se confirma y ya se puede pagar y retirar), pedir otra foto o rechazarla. Ver = mirar la foto; Aprobar = decidir. Queda anotado quién la revisó', icono: 'FileCheck', hasApprove: true, hasScope: true },
            { key: 'ofertas_clientes', label: 'Ofertas para clientes', desc: 'La vitrina de la app Puntos Salud: ofertas con imagen, fechas, sucursales y si son exclusivas para socios. Ver = mirar; editar = crear, publicar y retirar. Los pre-registros de la app se ven con el permiso de Clientes', icono: 'Smartphone', hasApprove: false },
            { key: 'chat_clientes', label: 'Chat con clientes', desc: 'Las conversaciones que los clientes abren desde la app Puntos Salud: ver quién escribió, su tipo de cliente y su nivel. Ver = leer; editar = responder (texto, foto, producto u oferta), marcar como resuelta, guardar respuestas rápidas y quitar una foto de perfil que no corresponde. El cliente ve la foto y el nombre de quien le responde', icono: 'MessageCircle', hasApprove: false },
            { key: 'encuestas_aplicar', label: 'Aplicar encuestas', desc: 'Entrevistar clientes desde el portal y abrir la tablet de la sucursal en una encuesta publicada. No da acceso al diseño ni a los resultados', icono: 'Mic', hasApprove: false },
            { key: 'galeria',        label: 'Galería',       desc: 'El material de redes liberado para las sucursales: descargar las piezas aprobadas, copiar su texto y publicarlas en WhatsApp. Sólo ve lo liberado', icono: 'FolderOpen', hasApprove: false },
        ],
    },
    {
        // La distribuidora (Torogoz) es OTRA empresa —otro NIT, su propio
        // emisor de documentos— y sus permisos van juntos y aparte (pedido del
        // usuario, 2026-10-01: «quiero que los permisos para la distribuidora
        // estén aparte»). Antes estaban repartidos: el módulo en Comercial y el
        // de decidir descuentos en Operaciones, marcado para la tarjeta
        // «Decidir solicitudes»… que tiene su lista escrita a mano y no lo
        // incluía, así que ese permiso no se veía en ninguna parte.
        group: 'Distribuidora (Torogoz)',
        color: 'text-brand-text',
        modules: [
            // `distribucion_config` va aparte porque cambiar el NIT, el ambiente
            // o un precio no es lo mismo que vender.
            { key: 'distribucion',   label: 'Vender y operar',  desc: 'Venta en ruta de la S.A.S. a tiendas, supermercados y farmacias: pedidos de preventa, facturación electrónica propia, clientes con su licencia de la SRS. Editar = tomar pedidos, facturarlos y mantener los datos de los clientes', icono: 'Truck', hasApprove: false, sub: [
                { key: 'distribucion_config', label: 'Precios y datos de la empresa', tipo: 'cap' },
                // Dar descuentos hasta el tope de la empresa sin pedirle a nadie.
                // Sin esto —o pasando el tope— el descuento se PIDE y la venta
                // queda como preventa (borrador distribucion/0008).
                { key: 'distribucion_descuentos', label: 'Dar descuentos (hasta el tope)', tipo: 'cap' },
            ]},
            { key: 'requests_distribucion', label: 'Decidir: descuentos', desc: 'Aprobar o rechazar el descuento que un vendedor de Distribución no puede dar solo. Aprobarlo lo aplica a la venta; rechazarlo la deja sin él. Quien lo pidió no puede decidirlo', icono: 'Truck', hasApprove: true, hasScope: true, soloAprobar: true },
        ],
    },
    {
        group: 'Inventario',
        color: 'text-chart-9-text',
        modules: [
            { key: 'productos', label: 'Productos', desc: 'Catálogo de productos con sus datos, precios y ubicaciones, y el maestro de presentaciones en que se venden', icono: 'Package', hasApprove: false, sub: [
                { key: 'productos_tab_catalogo',   label: 'Catálogo',   tipo: 'tab' },
                // Las pestañas «Inventario» y «Sin Venta» dejaron de vivir acá
                // el 2026-08-08: son los módulos `inventario` y `gestion_stock`
                // del grupo Inventario. Sus claves viejas
                // (`productos_tab_inventario`, `productos_tab_sinventa`) se
                // borraron de `role_permissions` en la misma migración que
                // sembró las nuevas — si quedaran, la pantalla de Permisos las
                // seguiría mostrando como pestañas que ya no existen.
                { key: 'productos_tab_presentaciones', label: 'Presentaciones', tipo: 'tab' },
                // Era `productos_tab_catalogo_costos` y NO es una pestaña: gatea
                // las columnas de costo dentro del Catálogo. Renombrada en el
                // barrido del canon (2026-08-03). Ojo: dos policies de Postgres
                // la nombran (purchase_receipts_select y
                // purchase_receipt_items_select) — se actualizaron en la misma
                // migración que renombró las filas.
                { key: 'productos_ver_costos',     label: 'Ver costos de compra', tipo: 'cap' },
                // Precios desde el portal (2026-12-07): cambiar precios y las
                // reglas por laboratorio o producto. Lo pidió el usuario para
                // el jefe de compras y logística y la administración.
                { key: 'productos_editar_precios', label: 'Cambiar precios', tipo: 'cap' },
            ]},
            // La cola para completar foto y principio activo (2026-10-30). Editar
            // deja escribir SÓLO esas dos cosas, no la ficha: para dárselo a una
            // persona sin abrirle el catálogo, va en su cargo secundario.
            { key: 'fotos_productos', label: 'Fotos de productos', desc: 'Completar la foto y el principio activo de los productos del catálogo, uno detrás de otro, en una cola común. Ver = mirar la cola y el avance del equipo; editar = subir fotos y escribir principios activos', icono: 'Camera', hasApprove: false },
            // Las dos nacieron como pestañas de Productos y pasaron a módulo
            // propio el 2026-08-08 (pedido del usuario). Ninguna lleva `sub`:
            // lo que gateaba cada pestaña era su propia clave, y esa clave ES
            // ahora el módulo.
            // Sin `hasScope`: las dos muestran las 7 sucursales y ninguna
            // consulta `getScope()`. Ofrecer el ámbito BRANCH en la pantalla de
            // Permisos sería prometer un recorte que el código no hace — es lo
            // mismo que heredan de haber sido pestañas de `productos`, que
            // tampoco lo declara.
            { key: 'gestion_stock', label: 'Gestión de existencias', desc: 'Qué se está vendiendo sin parámetros de reposición y qué existencia lleva medio año sin moverse, con la sugerencia de qué hacer con cada caso', icono: 'Activity', hasApprove: false },
            { key: 'inventario', label: 'Inventario', desc: 'Existencia por sucursal en tiempo real con desglose de lotes, vencimientos y productos ya vencidos', icono: 'Boxes', hasApprove: false, sub: [
                // Paso 7 de lotes (2026-12-08): qué lote mandar a Bodega o
                // devolver al proveedor, y bloquear un lote (sale de la
                // preventa y de la caja).
                { key: 'inventario_tab_vencimientos', label: 'Vencimientos', tipo: 'tab' },
                { key: 'inventario_bloquear_lote',    label: 'Bloquear lotes', tipo: 'cap' },
            ]},
            { key: 'minmax', label: 'Mín/Máx', desc: 'Análisis de mínimo y máximo por sucursal, clasificación ABC, variabilidad de demanda y ajuste manual de parámetros. Aprobar = publicar cambios y resolver solicitudes de ajuste', icono: 'BarChart2', hasApprove: true, hasScope: true, sub: [
                { key: 'minmax_tab_sucursal',    label: 'Sucursal',    tipo: 'tab' },
                { key: 'minmax_tab_agotados',    label: 'Agotados',    tipo: 'tab' },
                { key: 'minmax_ver_costos',      label: 'Ver costos de compra y venta', tipo: 'cap' },
                { key: 'minmax_descargar',       label: 'Descargar el análisis (CSV)',  tipo: 'cap' },
                // Retirar un producto de las siete salas sin tener alcance total:
                // la jefa de Compras y Logística lo necesita y el usuario no
                // quiere darle el MIN·MAX de cada sala (2026-09-28).
                { key: 'minmax_cero_en_todas',   label: 'Poner 0 en todas las sucursales',   tipo: 'cap' },
            ]},
            { key: 'ventas_perdidas', label: 'Ventas perdidas', desc: 'Registro de productos solicitados sin existencia; alertas de compra para logística con seguimiento de estado', icono: 'PackageMinus', hasApprove: false, sub: [
                { key: 'ventas_perdidas_descargar', label: 'Descargar el registro (CSV)', tipo: 'cap' },
            ]},
            { key: 'trazabilidad', label: 'Trazabilidad', desc: 'El informe de un lote para una auditoría: de qué compra vino, quién lo recibió, a dónde se movió, la bitácora de temperatura de los días que estuvo y la conclusión. Sólo ver: el informe se imprime o se guarda como PDF', icono: 'Route', hasApprove: false, hasScope: false },
            { key: 'compras', label: 'Compras', desc: 'Historial de facturas de compra de Bodega: facturas por fecha y proveedor, detalle de productos y resumen por producto', icono: 'ShoppingCart', hasApprove: false, sub: [
                { key: 'compras_tab_facturas',  label: 'Facturas',   tipo: 'tab' },
                { key: 'compras_tab_productos', label: 'Productos',  tipo: 'tab' },
                { key: 'compras_ver_montos',    label: 'Ver montos', tipo: 'cap' },
            ]},
            // «Compras lo marca, pero Gerencia ve el control y aprueba los
            // cheques» (decisión del usuario, 2026-08-16). Por eso los tres
            // permisos NO son intercambiables acá: `can_edit` registra el pago
            // y lo deja PENDIENTE —sin bajar el saldo, porque el cheque todavía
            // no salió—, y `can_approve` es el que lo hace contar.
            // Editar es lo que deja CONFIRMAR un producto — y esa
            // confirmación se guarda para siempre en el diccionario, así que no
            // es un permiso de sólo mirar. Ver sin editar sirve para revisar la
            // compra armada sin poder enseñarle nada al portal.
            { key: 'cargar_compra', label: 'Cargar compra', desc: 'Arma la compra desde la factura del proveedor (producto, cantidad, costo, lote y vencimiento) para revisarla antes de registrarla. Editar confirma a qué producto nuestro corresponde cada uno, y esa confirmación no se vuelve a preguntar', icono: 'PackagePlus', hasApprove: false },
            { key: 'cuentas_por_pagar', label: 'Cuentas por pagar', desc: 'Cuánto le debemos a cada proveedor, qué está vencido y cuánto queda de su límite de crédito. Editar registra el pago; aprobar es lo que lo hace contar contra el saldo', icono: 'Landmark', hasApprove: true },
            { key: 'proveedores', label: 'Proveedores', desc: 'Maestro de proveedores auto-registrado desde las facturas de compra: datos fiscales, categoría contable y vinculación manual con el proveedor registrado', icono: 'Truck', hasApprove: false },
            // El inventario inicial de una sucursal (2026-12-15): ver el módulo
            // abre la pantalla; contar lo decide el equipo de cada inventario y
            // crear, resolver, costos y cerrar los decide la base por
            // productos_editar_datos / productos_editar_precios.
            { key: 'inventario_inicial', label: 'Inventario inicial', desc: 'Contar el inventario completo de una sucursal escaneando: lote, vencimiento, cantidad y su costo. Crear productos, ligar lo no reconocido, comparar costos y cerrar lo hace quien edita productos', icono: 'PackagePlus', hasApprove: false },
            { key: 'datos_anteriores', label: 'Datos anteriores', desc: 'Ligar los productos del histórico con el catálogo y revisar su Mín/Máx. Sólo lo ve administración', icono: 'History', hasApprove: false },
            { key: 'conteo_inventario', label: 'Conteo de inventario', desc: 'Auditoría física de existencia por sucursal/bodega: existencia registrada, captura de conteo físico, faltantes/sobrantes, impresión de hoja y resultados. Aprobar = firmar el conteo finalizado', icono: 'ClipboardCheck', hasApprove: true, hasScope: true, sub: [
                // El conteo es CIEGO mientras está abierto: sin este permiso la
                // existencia del sistema NO SALE de la base (no es un switch en
                // la vista, que era lo de antes). Con el conteo ya finalizado los
                // números son el resultado y los ve cualquiera que vea el módulo.
                //
                // La clave NO empieza por `conteo_inventario_` como manda el
                // canon, y se deja así a propósito: la nombra la función de
                // Postgres `conteo_puede_ver_sistema`, así que renombrarla es
                // tocar la base por cosmética. Las dos de abajo sí son canónicas.
                { key: 'conteo_ver_sistema', label: 'Ver existencia del sistema (rompe el ciego)', tipo: 'cap' },
                // La hoja impresa lleva la existencia del sistema al papel: sin
                // este permiso, el ciego se rompía por la impresora aunque
                // `conteo_ver_sistema` estuviera apagado.
                { key: 'conteo_inventario_descargar',  label: 'Imprimir la hoja de conteo', tipo: 'cap' },
                { key: 'conteo_inventario_ver_montos', label: 'Ver el valorizado',          tipo: 'cap' },
                // Gestionar ya borra el conteo que se armó mal —abierto y sin un
                // solo renglón contado—, porque ahí no se pierde trabajo de
                // nadie. Esta capacidad es para lo otro: un conteo a medio
                // contar son horas de alguien, y uno finalizado es evidencia
                // firmada con el nombre de quién contó cada renglón.
                { key: 'conteo_inventario_eliminar',   label: 'Eliminar un conteo ya empezado o finalizado', tipo: 'cap' },
                // Recontar sin poder aprobar (2026-11-27): quien revisa las
                // diferencias no tiene por qué ser quien firma. Aprobar sigue
                // pidiendo `can_approve` del módulo, que también recuenta.
                { key: 'conteo_inventario_recontar',   label: 'Recontar un conteo finalizado (sin aprobarlo)', tipo: 'cap' },
            ]},
            // Va pegado al Conteo: las dos describen el estado FÍSICO de lo que
            // hay guardado —una cuenta unidades, la otra vigila las condiciones
            // en que se guardan— y las dos se llenan de pie, en la sala.
            //
            // `hasScope` porque el reparto tiene dos públicos que no se
            // parecen: la sala anota lo suyo, y el REGENTE mira las siete. Su
            // alcance es ALL aunque no sea un cargo de dirección — es el
            // responsable de la Dirección Técnica (RTS 5.2.2) y cubre varias
            // salas a la vez.
            { key: 'bitacoras', label: 'Bitácoras', desc: 'Los registros que exige la Superintendencia de Regulación Sanitaria en cada sucursal: temperatura y humedad, limpieza y orden, refrigerador, y el libro foliado de dispensación bajo receta. Editar = anotar la lectura o completar un registro del libro', icono: 'Thermometer', hasApprove: false, hasScope: true, sub: [
                // No hay pestaña «Historial»: mirar otro día es la MISMA
                // pantalla con otra fecha, o sea un filtro (§16.9). La pestaña
                // que existe de verdad es el libro — otras filas, otro trabajo.
                { key: 'bitacoras_tab_libro',     label: 'Bajo receta',   tipo: 'tab' },
                { key: 'bitacoras_tab_antibioticos', label: 'Antibióticos', tipo: 'tab' },
                { key: 'bitacoras_tab_cierre',    label: 'Cierre de mes', tipo: 'tab' },
                { key: 'bitacoras_tab_regencia',  label: 'Regencia (asistencia del regente)', tipo: 'tab' },
                { key: 'bitacoras_confirmar_aware', label: 'Confirmar el grupo AWaRe del listado (regente)', tipo: 'cap' },
                // Un lote del libro que no sirve para rastrear (dos en uno,
                // «GENERICO», vencido al vender) lo corrige quien tiene la caja
                // en la mano y lo firma el regente: dos permisos, por el mismo
                // motivo que el cierre de mes.
                { key: 'bitacoras_corregir_lote',  label: 'Corregir el lote de un registro del libro (encargado de sucursal)', tipo: 'cap' },
                { key: 'bitacoras_confirmar_lote', label: 'Confirmar la corrección de un lote del libro (regente)', tipo: 'cap' },
                { key: 'bitacoras_editar_antibioticos', label: 'Editar el listado de antibióticos: qué producto es de qué molécula, su vía, o sacarlo', tipo: 'cap' },
                // Firmar el mes es del regente, no de quien anota. Con un solo
                // permiso, darle a la sala lo suyo le daría además el poder de
                // dar por buena su propia bitácora — el mismo motivo por el que
                // `bolsas_conteo` está separado de `bolsas`.
                { key: 'bitacoras_cerrar_mes',    label: 'Dar por finalizado el mes (regente)', tipo: 'cap' },
                // Cambiar franjas, rangos o el instrumento reescribe qué se le
                // va a exigir a la sala TODOS los días, y de rebote cambia el
                // número que el regente firma al cerrar.
                { key: 'bitacoras_configurar',    label: 'Configurar áreas, franjas y rangos',  tipo: 'cap' },
                // El mes impreso lleva el libro completo: paciente, medicamento
                // y prescriptor de cada renglón. Eso es información de salud de
                // personas con nombre, y en papel sale del portal para siempre.
                // Por eso es su propia capacidad y no viene con «ver».
                { key: 'bitacoras_descargar',     label: 'Imprimir el mes completo',            tipo: 'cap' },
            ]},
            // Cumplimiento sanitario (2026-11-11, auditoría de sucursales): los
            // registros que la norma pide y no son diarios — farmacovigilancia,
            // bajas y destrucción, retiros de lote, autoinspección, capacitación,
            // acreditaciones y el calendario de vencimientos del expediente.
            // Editar exige el módulo Y la pestaña (lo comprueba la base).
            { key: 'cumplimiento', label: 'Cumplimiento sanitario', desc: 'Los registros sanitarios que no son diarios: sospechas de reacción adversa y reporte cero, bajas y actas de destrucción, retiros de lote, autoinspección, capacitaciones, acreditaciones del personal y el calendario de vencimientos. Editar = anotar en las pestañas que también tengan editar', icono: 'ShieldCheck', hasApprove: false, hasScope: true, sub: [
                { key: 'cumplimiento_tab_resumen',           label: 'Resumen', tipo: 'tab' },
                { key: 'cumplimiento_tab_vencimientos',      label: 'Vencimientos', tipo: 'tab' },
                { key: 'cumplimiento_tab_farmacovigilancia', label: 'Farmacovigilancia', tipo: 'tab' },
                { key: 'cumplimiento_tab_vencidos',          label: 'Bajas y destrucción', tipo: 'tab' },
                { key: 'cumplimiento_tab_retiros',           label: 'Retiros de lote', tipo: 'tab' },
                { key: 'cumplimiento_tab_autoinspeccion',    label: 'Autoinspección', tipo: 'tab' },
                { key: 'cumplimiento_tab_capacitacion',      label: 'Capacitación', tipo: 'tab' },
                { key: 'cumplimiento_tab_dependientes',      label: 'Acreditaciones', tipo: 'tab' },
                { key: 'cumplimiento_tab_datos_mercado',     label: 'Datos de mercado (SRS)', tipo: 'tab' },
            ]},
            // Vecino de las bitácoras: los dos son registros que una autoridad
            // puede venir a pedir, y en los dos lo que se enseña no es el dato
            // sino la constancia de que se llevó al día. Acá la autoridad es la
            // Agencia de Ciberseguridad del Estado.
            //
            // Sin `hasScope`: el delegado de protección de datos es UNO para
            // toda la empresa (Art. 15), así que un alcance por sala partiría
            // en siete un registro que la ley trata como uno solo.
            { key: 'datos_personales', label: 'Solicitudes de datos', desc: 'El registro de las solicitudes que una persona presenta sobre sus propios datos: acceso, corrección, borrado, oposición, portabilidad, olvido, limitación y retiro de un permiso. Imprime el formulario ya numerado, lleva el correlativo y cuenta los veinte días hábiles del Art. 20. Editar = imprimir una hoja nueva, transcribir la que volvió llena y resolverla', icono: 'ShieldCheck', hasApprove: false },
            { key: 'laboratorios', label: 'Laboratorios', desc: 'Lista de laboratorios con su ubicación física en bodega, editable por módulo', icono: 'FlaskConical', hasApprove: false },
            { key: 'pedidos', label: 'Pedidos a sucursales', desc: 'Generación de pedidos de reposición de Bodega hacia sucursales, seguimiento en tiempo real y recepción por sucursal', icono: 'Package', hasApprove: false, hasScope: true, sub: [
                { key: 'pedidos_tab_generar',   label: 'Generar',             tipo: 'tab' },
                { key: 'pedidos_tab_historial', label: 'Pedidos (unificado)', tipo: 'tab' },
                { key: 'pedidos_tab_rutas',     label: 'Rutas de entrega',    tipo: 'tab' },
                { key: 'pedidos_tab_metricas',  label: 'Métricas',            tipo: 'tab' },
                { key: 'pedidos_tab_reglas',    label: 'Reglas de despacho',  tipo: 'tab' },
                // REIMPRIMIR, no imprimir: la hoja que sale al GENERAR el pedido
                // es el entregable del flujo de bodega —con ella se arman las
                // cajas— y bloquearla dejaría el pedido hecho y sin papel. Este
                // permiso gatea el PDF de un pedido ya generado.
                { key: 'pedidos_descargar',     label: 'Reimprimir el pedido (PDF)', tipo: 'cap' },
            ]},
        ],
    },
    {
        // Datos Contables (2026-07-31). El grupo del menú y el de esta pantalla
        // se mantienen espejados a propósito: si el permiso vive en "Inventario"
        // y el menú lo muestra en "Datos contables", quien reparte accesos lo
        // busca donde no está.
        group: 'Datos contables',
        color: 'text-chart-1-text',
        modules: [
            { key: 'facturas_compra', label: 'Facturas de compra (correo)', desc: 'Las facturas de compra que llegan a los correos de la empresa: descargar el JSON y el PDF, ver de qué proveedor son y revisar los adjuntos que no se pudieron leer', icono: 'FileText', hasApprove: false, sub: [
                // Tres cosas distintas, tres permisos (pedido del usuario
                // 2026-08-03): ver el listado (facturas_compra.can_view),
                // ABRIR el documento en pantalla, y DESCARGAR el archivo. Sin
                // ninguno de los dos de abajo quedan fecha, proveedor, tipo,
                // n° de control y monto, y nada más.
                //
                // El gate no vive solo en la vista: `purchase_dte_storage_select`
                // exige uno de los dos para leer el bucket, y
                // `export-purchase-dte-manifest` (el ZIP masivo) exige
                // específicamente el de descarga.
                { key: 'facturas_compra_abrir',      label: 'Abrir el documento (JSON/PDF)',     tipo: 'cap' },
                { key: 'facturas_compra_descargar',  label: 'Descargar archivos (JSON/PDF/ZIP)', tipo: 'cap' },
                { key: 'facturas_compra_ver_montos', label: 'Ver montos',                        tipo: 'cap' },
            ]},
            // Cada pestaña es un libro distinto, no un corte del mismo dato: por
            // eso acá `_tab_` sí corresponde. Un contador externo puede necesitar
            // Compras y no las ventas, o al revés.
            { key: 'libros_iva', label: 'Libros IVA', desc: 'Los siete libros y anexos de IVA, con exportación a CSV. Ventas: consumidor final (Art. 83), contribuyentes (Art. 85) y anexo de anulados, solo con sello del MH. Compras: libro del Art. 86 y los anexos de percepción, retención y sujeto excluido', icono: 'BookOpen', hasApprove: false, hasScope: true, sub: [
                { key: 'libros_iva_tab_consumidor',    label: 'Consumidor',     tipo: 'tab' },
                { key: 'libros_iva_tab_contribuyente', label: 'Contribuyentes', tipo: 'tab' },
                { key: 'libros_iva_tab_compras',       label: 'Compras',        tipo: 'tab' },
                { key: 'libros_iva_tab_anulados',      label: 'Anulados',       tipo: 'tab' },
                { key: 'libros_iva_tab_percepcion',    label: 'Percepción',     tipo: 'tab' },
                { key: 'libros_iva_tab_retencion',     label: 'Retención',      tipo: 'tab' },
                { key: 'libros_iva_tab_renta',         label: 'Renta',          tipo: 'tab' },
                { key: 'libros_iva_descargar',         label: 'Exportar los libros (CSV)', tipo: 'cap' },
                { key: 'libros_iva_ver_montos',        label: 'Ver montos',                tipo: 'cap' },
            ]},
            { key: 'corte_z', label: 'Cierre mensual', desc: 'Cierre mensual de cada sucursal, tal como lo declaró: las ventas con tiquete, con factura y con crédito fiscal, y el total general. Al lado va el mismo número calculado desde las facturas selladas por el MH, para cotejarlo. Se descarga en PDF, por sucursal o todas juntas', icono: 'Receipt', hasApprove: false, hasScope: true, sub: [
                { key: 'corte_z_descargar',  label: 'Descargar el PDF', tipo: 'cap' },
                { key: 'corte_z_ver_montos', label: 'Ver montos',       tipo: 'cap' },
                // El libro y el cotejo son sólo lo enviado para TODOS. Esta
                // capacidad agrega el detalle de lo que no se envía (consumidor
                // final de la noche) en el Corte Z y el panel de Libros IVA.
                // Ver 20261106172937_cotejo_completo_manda_en_corte_z_y_libros.
                { key: 'corte_z_ver_envio_mh', label: 'Ver el cotejo completo', tipo: 'cap' },
            ]},
            { key: 'libro_compras_completo', label: 'Libro de compras completo', desc: 'El libro de compras con lo que la farmacia compró de verdad: las compras registradas más los documentos del proveedor que llegaron por correo y nunca se registraron como compra. No reemplaza al libro de Libros IVA, que sirve para cotejarse contra el archivo original. Exporta el número de documento completo, no el cortado a 20 caracteres', icono: 'BookOpen', hasApprove: false, hasScope: true, sub: [
                { key: 'libro_compras_completo_descargar',  label: 'Exportar el libro (CSV)', tipo: 'cap' },
                { key: 'libro_compras_completo_ver_montos', label: 'Ver montos',              tipo: 'cap' },
            ]},

            { key: 'cierre_periodo', label: 'Cierre de período', desc: 'Congela lo declarado de cada mes y arrastra el remanente a favor al siguiente (Art. 67 LIVA). Sirve además para ver la deriva: cuánto se movió el libro DESPUÉS de presentarlo, que hoy ocurre sin que nadie se entere. Editar = cerrar y reabrir períodos', icono: 'CalendarCheck', hasApprove: false },

            { key: 'resumen_fiscal', label: 'Resumen fiscal', desc: 'El movimiento fiscal del mes en un número por concepto: débito por ventas, crédito por compras (incluidas las que llegaron como documento y no se registraron), notas de crédito y débito, percepción, retención, y el pago a cuenta del 1.75% sobre ventas (Art. 151). Es un indicador: NO incluye el saldo a favor del mes anterior, así que no reemplaza a la declaración', icono: 'Calculator', hasApprove: false, hasScope: true },
        ],
    },
    {
        group: 'RRHH',
        color: 'text-chart-3-text',
        modules: [
            { key: 'encuesta',       label: 'Clima organizacional', desc: 'Dashboard de resultados de encuesta de clima 2026 con análisis por bloque, sucursal y empleado', icono: 'BarChart2',   hasApprove: false },
            { key: 'encuesta_admin', label: 'Gestión de encuesta',  desc: 'Agregar y eliminar respuestas de encuestas de clima organizacional',                              icono: 'BarChart2',   hasApprove: false },
            { key: 'entrevistas',    label: 'Entrevistas',          desc: 'Gestión del proceso de selección y entrevistas de candidatos (próximamente)',                    icono: 'Briefcase',  hasApprove: false, comingSoon: true },
        ],
    },
    {
        group: 'Estructura',
        color: 'text-chart-9-text',
        modules: [
            { key: 'branches',     label: 'Sucursales',             desc: 'Gestión de sucursales, contratos y datos operativos',       icono: 'Building2',     hasApprove: false, sub: [
                { key: 'branches_descargar', label: 'Descargar el historial (CSV)', tipo: 'cap' },
            ]},
            { key: 'reportes_privados', label: 'Reportes',          desc: 'Los reportes sueltos de administración. Darle este permiso a otro cargo no le deja abrirlos: eso lo decide la base', icono: 'FileText', hasApprove: false },
            { key: 'roles',        label: 'Cargos / Organigrama',   desc: 'Estructura organizacional, jerarquías y cargos',            icono: 'ShieldCheck',   hasApprove: false },
        ],
    },
    {
        group: 'Comunicación',
        color: 'text-danger-text',
        modules: [
            { key: 'announcements',label: 'Avisos',                 desc: 'Publicación y gestión de comunicados internos',             icono: 'Megaphone',     hasApprove: false, hasScope: true },
        ],
    },
    {
        group: 'Dashboard',
        color: 'text-chart-3-text',
        modules: [
            { key: 'overview',          label: 'Inicio',                     desc: 'Acceso a la vista general del portal con widgets configurables',           icono: 'Home', hasApprove: false, hasScope: true },
            { key: 'dash_kpi',          label: 'Widget: Estadísticas clave', desc: 'Ver métricas generales: empleados, asistencia, solicitudes y sucursales',  icono: 'TrendingUp',      hasApprove: false, hasScope: true },
            { key: 'dash_trend',        label: 'Widget: Tendencia asistencia',desc: 'Gráfica de asistencia de los últimos 7 días por día',                      icono: 'Activity',        hasApprove: false, hasScope: true },
            { key: 'dash_requests',     label: 'Widget: Solicitudes',         desc: 'Solicitudes pendientes de aprobación en el dashboard',                     icono: 'ClipboardList',   hasApprove: false, hasScope: true },
            { key: 'dash_branches',     label: 'Widget: Sucursales',          desc: 'Estado y alertas de sucursales en el dashboard',                           icono: 'Building2',       hasApprove: false, hasScope: true },
            { key: 'dash_calendar',     label: 'Widget: Calendario',          desc: 'Calendario mensual con feriados y eventos',                               icono: 'CalendarDays',    hasApprove: false },
            // `dash_distribution` vivía acá y se quitó en el barrido del canon
            // (2026-08-03): el widget "Distribución de cargos" ya no existe —
            // no está en `ALL_WIDGET_IDS` de DashboardView— así que el permiso
            // repartía acceso a una pantalla que nadie puede ver. Sus filas se
            // borraron en la misma migración.
            { key: 'dash_announcements',label: 'Widget: Avisos recientes',    desc: 'Últimos avisos publicados en el dashboard',                               icono: 'Megaphone',       hasApprove: false, hasScope: true },
            { key: 'dash_shifts',       label: 'Widget: Estado de turnos',    desc: 'Ver quién está en labores, almuerzo o lactancia por sucursal en tiempo real', icono: 'Clock',       hasApprove: false, hasScope: true },
            { key: 'dash_absences',     label: 'Widget: Ausencias activas',   desc: 'Empleados con vacaciones, incapacidad o permiso activos hoy',              icono: 'UserX',           hasApprove: false, hasScope: true },
            { key: 'dash_sales',          label: 'Widget: Ventas por hora',       desc: 'Historial promedio de transacciones por hora del día por sucursal',        icono: 'BarChart2',       hasApprove: false, hasScope: true },
            { key: 'dash_birthdays',      label: 'Widget: Cumpleaños del mes',    desc: 'Cumpleañeros del mes con foto, sucursal y edad',                           icono: 'Gift',            hasApprove: false, hasScope: true },
            { key: 'dash_cotizaciones',   label: 'Widget: Cotizaciones activas',  desc: 'Resumen de cotizaciones activas del mes con montos en el dashboard',       icono: 'Receipt',         hasApprove: false, hasScope: true },
            { key: 'dash_facturacion',    label: 'Widget: Facturación hoy',       desc: 'Documentos emitidos hoy (CCF/FCF) con total facturado en el dashboard',   icono: 'FileText',        hasApprove: false, hasScope: true },
            { key: 'dash_top_productos',  label: 'Widget: Top productos del mes', desc: 'Ranking de los 10 productos más vendidos en el mes actual',               icono: 'Package',         hasApprove: false, hasScope: true },
            { key: 'dash_inv_search',     label: 'Widget: Consulta de inventario',desc: 'Buscar productos en inventario multi-sucursal con desglose de lotes y vencimientos', icono: 'Package',    hasApprove: false, hasScope: true },
            { key: 'dash_annulment_req',  label: 'Widget: Modificar facturación', desc: 'Pedir que se anule una factura o se cambie su cliente, vendedor o forma de pago',  icono: 'Receipt',    hasApprove: false, hasScope: true },
            { key: 'dash_minmax_req',     label: 'Widget: Ajuste de Mín/Máx',     desc: 'Proponer cambios de mínimo/máximo por producto y sucursal; se envían a aprobación', icono: 'BarChart2', hasApprove: false, hasScope: true },
            { key: 'dash_inv_movement',   label: 'Widget: Ajuste de inventario',  desc: 'Solicitar que se cargue o se descargue producto: vencimiento, descarte, producto dañado o consumo interno. El inventario se mueve al aprobarla', icono: 'PackageMinus', hasApprove: false, hasScope: true },
            { key: 'dash_traslados',      label: 'Widget: Traslados entre sucursales', desc: 'Ver lo que otra sucursal te pide y lo que pediste y viene en camino', icono: 'Truck', hasApprove: false, hasScope: true },
            // `can_view` lista y descarga; `can_edit` es lo que habilita TOMAR
            // una factura. El alcance importa de verdad acá: con scope BRANCH la
            // base rechaza cualquier pedido sobre otra sala, no solo lo esconde.
            { key: 'dash_cortes_sala',    label: 'Widget: Cortes de caja de mi sucursal', desc: 'Los cortes de caja sin confirmar en la sucursal en los últimos 7 días, con la diferencia de cada tramo. Y cómo va el mes: cuántos cuadraron, cuántos tuvieron exceso y cuántos faltante', icono: 'Wallet', hasApprove: false, hasScope: true },
            { key: 'dash_bolsas_sala',    label: 'Widget: Bolsas de efectivo de mi sucursal', desc: 'El efectivo que espera el retiro en la sucursal y los cortes confirmados a los que todavía no se les guardó el dinero, con la alarma de la bolsa que lleva 4 días o más', icono: 'Package', hasApprove: false, hasScope: true },
            { key: 'dash_dato_pedido',    label: 'Widget: Datos que faltan', desc: 'El dato que el portal le pide a la sucursal para terminar una venta ante el MH, con el campo para escribirlo. Hoy es el correo de un cliente contribuyente que fue rechazado. Al confirmarlo, el portal lo guarda en los datos del cliente y vuelve a enviar la factura. La sucursal no necesita permiso sobre Clientes', icono: 'Mail', hasApprove: false, hasScope: true },
            { key: 'dash_bitacoras',      label: 'Widget: Bitácoras de mi sucursal', desc: 'Las lecturas de temperatura y humedad que están abiertas ahora mismo y las que se pasaron de hora, la limpieza del turno, y cuántos registros del libro bajo receta esperan que se les agregue el paciente y la receta', icono: 'Thermometer', hasApprove: false, hasScope: true },
            { key: 'dash_consulta_precios', label: 'Widget: Consulta de precios', desc: 'Buscar un producto y ver sus precios por presentación y lote —Regular, Público, Preferente, Mayoreo y Mayoreo Plus—, sin el costo', icono: 'Tag', hasApprove: false },
            { key: 'dash_clientes', label: 'Widget: Clientes', desc: 'Buscar un cliente por nombre, DUI, NIT o teléfono para abrir sus datos, y crear uno nuevo sin salir del Inicio. Corregir los datos sigue pidiendo el permiso de editar Clientes, y crear, el de crear clientes nuevos', icono: 'UserPlus', hasApprove: false },
            { key: 'dash_reservas', label: 'Widget: Reservas de mi sucursal', desc: 'Los productos que los clientes apartaron desde la app Puntos Salud en la sucursal: apartarlos y avisar (la app avisa sola; a quien no la tiene, por WhatsApp desde el portal), marcarlos retirados o cancelarlos, y aplicar en caja el saldo a favor de un cliente de cualquier sucursal', icono: 'ShoppingBag', hasApprove: false, hasScope: true, sub: [
                // (2026-10-19) Lo pagado en línea que no se entregó queda a favor
                // del cliente; devolverlo en DINERO es decisión de administración.
                { key: 'dash_reservas_devolver_saldo', label: 'Devolver en dinero un saldo a favor (queda anotado quién, cuándo, cuánto y por qué)', tipo: 'cap' },
                // (2026-10-30) Reglamento v2, cláusula 6.4: la prórroga del plazo para
                // retirar se pide con días y motivo; la autoriza quien tenga esto.
                { key: 'dash_reservas_prorroga', label: 'Autorizar o negar las prórrogas del plazo para retirar una reserva o un encargo', tipo: 'cap' },
            ]},
            { key: 'dash_recetas_pendientes', label: 'Widget: Recetas pendientes de mi sucursal', desc: 'Las ventas bajo receta que todavía esperan el paciente, el médico y la foto de la receta, las más viejas primero, y el formulario para completarlas ahí mismo. Un registro se confirma cuando se le agrega toda esa información', icono: 'Pill', hasApprove: false, hasScope: true },
            // Los dos widgets de venta tienen DOS lecturas, y la capacidad
            // «vista completa» es la que decide cuál se pinta. Apagada, el
            // widget sigue estando —la sala necesita saber cómo va— pero habla
            // en porcentajes: se van los montos y quedan el cumplimiento, el
            // ritmo diario que hace falta y el ticket promedio. Es lo que se le
            // puede dejar puesto a una sala sin publicarle a cada quien cuánto
            // vendió el de al lado.
            { key: 'dash_meta_sala',      label: 'Widget: Meta del mes',          desc: 'Ver la meta de la sucursal con el avance del mes, lo vendido hoy y la proyección de cierre. Con alcance de sucursal, sólo la propia', icono: 'Target', hasApprove: false, hasScope: true, sub: [
                { key: 'dash_meta_sala_vista_completa', label: 'Vista completa (con los montos vendidos)', tipo: 'cap' },
            ]},
            { key: 'dash_vendedores',     label: 'Widget: Venta por vendedor',    desc: 'Ranking de vendedores del mes con su ticket promedio y sus días trabajados; muestra en rojo a quien está bajo el promedio de la sucursal. Con alcance de sucursal, sólo la propia', icono: 'Users', hasApprove: false, hasScope: true, sub: [
                { key: 'dash_vendedores_vista_completa', label: 'Vista completa (con lo vendido por cada quien)', tipo: 'cap' },
            ]},
        ],
    },
    {
        group: 'Sistema',
        color: 'text-content-2',
        modules: [
            { key: 'kiosk_pin',    label: 'PIN de Marcación',       desc: 'Ver y copiar el PIN personal del marcador',     icono: 'ShieldCheck',   hasApprove: false },
            // El carné de PAPEL, el que vale hasta medianoche. Va aparte de
            // `kiosk_pin` porque no es lo mismo: aquél deja VER la credencial
            // permanente de alguien, éste deja CREAR una que se muere sola. Al
            // dar de alta a alguien marcado como que todavía no tiene carné no
            // hace falta —alcanza con poder editar el listado de personal—,
            // justamente para que el trámite del ingreso no se trabe.
            { key: 'carne_temporal', label: 'Carné del día',        desc: 'Imprimir en la ticketera un carné de papel que sirve hasta medianoche: abre el portal, sirve en el marcador y firma igual que el carné de plástico', icono: 'Printer', hasApprove: false },
            // Vincular un kiosco con un ticket (2026-11-17): el supervisor lo
            // manda a la ticketera de la sucursal y el equipo lo escanea sin
            // sesión. Lo decide `kiosco_ticket_emitir` en la base.
            { key: 'kiosco_vincular', label: 'Vincular equipos con ticket', desc: 'Imprimir en la caja de una sucursal el ticket que vincula un marcador o el kiosco de caja. Sirve una vez y vence en 15 minutos', icono: 'Printer', hasApprove: false },
            { key: 'su_pin',       label: 'Código SU (Supervisores)', desc: 'Ver el código SU de 6 dígitos para autorizar marcaciones de jefes y subjefes', icono: 'ShieldAlert', hasApprove: false },
            { key: 'permissions',  label: 'Permisos de acceso',     desc: 'Control de acceso por rol a módulos del sistema',           icono: 'Lock',          hasApprove: false },
            // Faltaba en este registro y por eso NO se podía otorgar desde
            // Permisos (auditoría 2026-08-03): la ruta ya exigía
            // `PermissionGuard moduleKey="maintenance"`, el menú ya lo listaba
            // en Sistema y la base ya tenía filas para 2 roles — la única
            // pieza ausente era la de repartirlo. Es además el módulo que pone
            // a los demás en solo lectura, así que quedarse sin forma de
            // asignarlo es justo lo que no conviene.
            { key: 'maintenance',  label: 'Mantenimiento',          desc: 'Poner un módulo en solo lectura para el resto del personal, con motivo y duración: se sigue viendo todo, no se puede editar ni aprobar', icono: 'Wrench', hasApprove: false },
            { key: 'auditview',    label: 'Auditoría general',      desc: 'Registro completo de cambios y acciones en el portal',     icono: 'Activity',      hasApprove: false },
            { key: 'ios_test',     label: 'Prueba iOS',             desc: 'Vista de prueba para verificar safe areas y layout en iOS', icono: 'Smartphone',    hasApprove: false },
            // La prueba de impresión en rollo: imprime una hoja con la regla de
            // columnas, un nombre largo y una barra de control del cabezal, para
            // saber qué ancho tiene la ticketera y si imprime parejo.
            { key: 'impresion',    label: 'Prueba de impresión',    desc: 'Imprime una hoja de prueba en la ticketera para medir el ancho del rollo y verificar la alineación de las columnas', icono: 'Printer', hasApprove: false },
            { key: 'sync_health',  label: 'Actualización de datos', desc: 'Historial de cuándo se actualizaron productos, Mín/Máx, compras y respaldos, y aviso cuando alguna falla', icono: 'RadioTower', hasApprove: false },
            { key: 'orphan_objects', label: 'Objetos huérfanos',   desc: 'Tablero de seguimiento de candidatos a código muerto (componentes, funciones, edge functions sin caller)', icono: 'Ghost', hasApprove: false },
            // Ver a qué hora y desde dónde se conecta cada persona es dato
            // sensible: se reparte con cuidado. `can_edit` es el que cierra.
            { key: 'sesiones',     label: 'Conexiones',             desc: 'Qué dispositivos tienen sesión abierta, cuándo se usaron por última vez y desde dónde; permite cerrar una a distancia', icono: 'MonitorSmartphone', hasApprove: false },
            // Aparte de `sesiones` a propósito: cerrar una conexión sólo impide
            // renovarla, mientras que bloquear deja a la persona sin entrar y sin
            // leer NADA desde la siguiente petición. Es más grave y se reparte a
            // menos gente.
            { key: 'bloqueos',     label: 'Bloquear personas',      desc: 'Quitarle a alguien el acceso al portal por completo, por un tiempo o hasta que se le devuelva; cierra sus conexiones y le impide entrar', icono: 'ShieldOff', hasApprove: false },
        ],
    },
];

// ── El grupo «Dashboard» se parte por PESTAÑA ────────────────────────────────
// Eran veinticuatro interruptores seguidos bajo un solo rótulo, y el tablero los
// muestra repartidos en cuatro pestañas: quien reparte permisos no tenía forma
// de saber qué pestaña estaba armando. Reportado el 2026-08-07: «como se tiene
// por pestañas, que estén separados».
//
// El reparto NO se copia acá: sale de `dashboardTabs.js`, el mismo que usa el
// tablero. Y se hace por transformación en vez de reescribir las entradas a mano
// para que las descripciones —que son largas y se afinaron una por una— sigan
// viviendo en un solo lugar.
//
// Cada widget cae en UN grupo: dos interruptores del mismo permiso no se pueden
// leer. Por eso acá se usa `tematicaDe`, que devuelve la pestaña propia o `null`
// — y no `catalogoDePestana`, que para General devuelve todo porque allá General
// SÍ es el resumen completo.
const ROTULO_PESTANA = {
    general:   'Inicio · General',
    comercial: 'Inicio · Comercial',
    rrhh:      'Inicio · RRHH',
    operacion: 'Inicio · Operación',
};

export const MODULE_GROUPS = GRUPOS_CRUDOS.flatMap(g => {
    if (g.group !== 'Dashboard') return [g];
    const enPestana = { general: [], comercial: [], rrhh: [], operacion: [] };
    // `overview` no es un widget: es el permiso de entrar a la vista. Encabeza
    // General, que es donde primero se mira.
    g.modules.forEach(m => {
        if (!m.key.startsWith('dash_')) { enPestana.general.push(m); return; }
        enPestana[tematicaDe(m.key.slice('dash_'.length)) || 'general'].push(m);
    });
    return Object.entries(enPestana)
        .filter(([, mods]) => mods.length)
        .map(([tab, mods]) => ({ group: ROTULO_PESTANA[tab], color: g.color, modules: mods }));
});

// Plano: key → { label, desc, icono, group } (el ícono por NOMBRE: la
// interfaz lo dibuja con `components/common/catalogos/permisos.js`). Incluye los sub-permisos, que
// también son claves de role_permissions (y por lo tanto bloqueables).
export const MODULE_INFO = Object.fromEntries(
    MODULE_GROUPS.flatMap(g => g.modules.flatMap(m => [
        [m.key, { label: m.label, desc: m.desc, icono: m.icono, group: g.group }],
        ...(m.sub || []).map(s => [s.key, {
            label: `${m.label} › ${s.label}`,
            desc: s.tipo === 'cap'
                ? `Capacidad "${s.label}" dentro de ${m.label}`
                : `Pestaña "${s.label}" dentro de ${m.label}`,
            icono: m.icono,
            group: g.group,
        }]),
    ])),
);

// Helpers para separar los dos tipos sin repetir el filtro en cada pantalla.
export const pestanasDe   = (m) => (m.sub || []).filter(s => s.tipo === 'tab');
export const capacidadesDe = (m) => (m.sub || []).filter(s => s.tipo === 'cap');
