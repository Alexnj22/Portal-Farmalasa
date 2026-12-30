// ─────────────────────────────────────────────────────────────────────────────
// EL MAPA DEL PORTAL — qué pieza pertenece a qué área
// ─────────────────────────────────────────────────────────────────────────────
//
// Este archivo NO puntúa nada. Sólo dice de quién es cada cosa: qué archivos,
// qué tablas, qué funciones del servidor y qué tareas programadas componen cada
// área. Los puntajes viven en `registro.json`, que se edita al auditar.
//
// Están separados a propósito. El mapa cambia cuando se agrega una pantalla —un
// hecho verificable, que el gate puede contrastar contra el disco—; el puntaje
// cambia cuando alguien AUDITA, que es un juicio con evidencia. Mezclarlos hace
// que regenerar el inventario borre las conclusiones, y es exactamente cómo un
// baseline termina "regenerándose para tapar un hallazgo".
//
// ── Por qué 25 áreas y no los 70 módulos de permisos ────────────────────────
// Un módulo de permiso es una LLAVE, no un circuito. `traslados` y
// `dash_traslados` son dos llaves de la misma puerta, y un traslado cruza seis
// pantallas, dos tablas y una edge function. Puntuar por llave da un tablero que
// no se puede leer y un candado que no protege nada: se congelaría la vista y
// quedaría libre la función que hace el trabajo.
//
// El área es la unidad que tiene sentido congelar porque es la unidad que tiene
// sentido probar: "un traslado sale de Bodega y llega a la sala" se verifica de
// una vez o no se verifica.
//
// ── Cómo se asigna un archivo ───────────────────────────────────────────────
// Gana el prefijo MÁS LARGO, no el primero. Así `src/views/productos/tabminmax/`
// puede ser de `minmax` aunque `src/views/productos/` sea de `productos`, y el
// orden en que se escriben las áreas deja de importar. Un archivo que no
// empareja con ningún prefijo lo reporta el gate como HUÉRFANO — y un huérfano
// no es un detalle: es código que ninguna auditoría está mirando.

export const EJES = [
    // ── Construcción: ¿está hecho? ──────────────────────────────────────────
    { id: 'flujo',        peso: 3, bloque: 'Construcción', nombre: 'Flujo y lógica',
      pregunta: '¿El circuito cierra de punta a punta, incluidos los casos que nadie prueba: doble clic, el que se arrepiente, el que llega tarde?' },
    { id: 'datos',        peso: 3, bloque: 'Construcción', nombre: 'Datos y verdad',
      pregunta: '¿Lo que muestra es cierto? Techo de 1000 filas, tipo real de la columna, catálogos que son su propio rótulo, unidades que no se suman, fechas sin hora.' },
    { id: 'bd',           peso: 2, bloque: 'Construcción', nombre: 'Base de datos',
      pregunta: '¿El esquema aguanta? PK, RLS con policy explícita, índice que cubra cada FK, funciones con search_path, migraciones archivadas.' },

    // ── Blindaje: ¿aguanta? ─────────────────────────────────────────────────
    { id: 'seguridad',    peso: 3, bloque: 'Blindaje', nombre: 'Seguridad y permisos',
      pregunta: '¿Quién puede hacer qué, y lo decide el SERVIDOR? Policies sin USING(true), auth_* envuelto en (SELECT), nada ejecutable por anon, el alcance de sala respetado.' },
    { id: 'resiliencia',  peso: 2, bloque: 'Blindaje', nombre: 'Resiliencia',
      pregunta: '¿Qué pasa cuando falla? Error de red, error de supabase-js ignorado, reintento, doble envío, sesión que se cierra sola, borrador de un formulario largo.' },
    { id: 'observabilidad', peso: 2, bloque: 'Blindaje', nombre: 'Observabilidad y auditoría',
      pregunta: '¿Se puede reconstruir lo que pasó? appendAuditLog, historial, alerta que llega sola y no espera a que alguien mire.' },

    // ── Experiencia: ¿se puede usar? ────────────────────────────────────────
    { id: 'vista',        peso: 2, bloque: 'Experiencia', nombre: 'Vista y UI',
      pregunta: '¿Respeta el canon visual? gate:design en verde para sus archivos, tokens y no colores crudos, LiquidSelect, DESIGN.md.' },
    { id: 'movil',        peso: 2, bloque: 'Experiencia', nombre: 'Móvil',
      pregunta: '¿Funciona con el teléfono en la mano? Canon §32.8/§32.9, gate:movil, barrido de la ruta, diálogos medidos.' },
    { id: 'ux',           peso: 2, bloque: 'Experiencia', nombre: 'UX, copy y accesibilidad',
      pregunta: '¿Habla del portal y no del sistema de origen? Pestaña en la URL, blanco de dedo de 44pt, acuse al toque, estados vacíos, foco y teclado.' },
    { id: 'eficiencia',   peso: 2, bloque: 'Experiencia', nombre: 'Fluidez y eficiencia',
      pregunta: '¿Se siente rápido? Forma del plan de la consulta, índices usados, peso del chunk, cadencia de las tareas programadas.' },

    // ── Confianza: ¿lo sabemos? ─────────────────────────────────────────────
    { id: 'pruebas',      peso: 2, bloque: 'Confianza', nombre: 'Pruebas',
      pregunta: '¿Hay una prueba que falle si esto se rompe? Unitaria de la matemática, e2e del camino crítico, y una regresión fabricada para cada detector.' },
    { id: 'doc',          peso: 1, bloque: 'Confianza', nombre: 'Documentación y memoria',
      pregunta: '¿Está escrito donde se va a leer? CLAUDE.md para la regla que evita daño, DESIGN.md para el patrón, docs/ para el circuito, memoria para la lección.' },
];

// El sello de sala no es un eje: es una CONDICIÓN. Un área con los doce ejes en
// verde y sin sello llega a 95%, nunca a 100. La diferencia entre "construido" y
// "funciona" la decide una corrida real, y hoy hay catorce ítems abiertos en
// memoria que dicen exactamente «falta probarlo en sala».
export const TOPE_SIN_SELLO = 95;

export const AREAS = [
    // ═══ CHASIS ═════════════════════════════════════════════════════════════
    {
        id: 'plataforma',
        nombre: 'Plataforma y chasis',
        resumen: 'Lo que sostiene a todo lo demás: el enrutador, el layout, el cliente de Supabase, el tema, los componentes comunes, el service worker.',
        modulos: [],
        rutas: ['(todas)'],
        archivos: [
            'src/App.jsx', 'src/main.jsx', 'src/supabaseClient.js', 'src/entorno.js', 'src/version.js',
            // Servicios compartidos que salieron de las pantallas (F3 del núcleo portable):
            // tiempo real y lo que se le pide a la IA, que usan varias áreas.
            'src/data/tiempoReal.js', 'src/data/ia.js',
            'src/plataforma/',   // adaptadores del núcleo portable (docs/PLAN-NUCLEO-PORTABLE-2026-09-24.md)
            'src/components/common/', 'src/components/layout/', 'src/components/GlassViewLayout.jsx',
            'src/components/MotionProvider.jsx', 'src/components/motionFunciones.js', 'src/components/UnifiedModal.jsx',
            'src/constants/moduleMap.js', 'src/constants/menuGroups.js', 'src/utils/inicio.js', 'src/utils/ordenPorUso.js', 'src/routeImporters.js', 'src/constants/menuSearchKeywords.js',
            'src/constants/tipoIconos.js', 'src/constants/empresa.js', 'src/constants/erp.js',
            'src/context/', 'src/store/staffStore.js', 'src/store/porcionesDiferidas.js', 'src/store/toastStore.js', 'src/store/utils.js',
            'src/store/slices/systemSlice.js', 'src/store/slices/systemArranque.js',
            'src/hooks/', 'src/utils/',
            'src/data/constants.js', 'src/data/system.js',
            'src/data/busquedaProductos.js',   // la búsqueda de producto de TODO el portal (PLAN-BUSQUEDA-UNIFICADA)
            'public/', 'vite.config.js', 'index.html',
        ],
        tablas: [
                 // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                 'capturas_de_foto',
                 'banner_portal', 'module_locks', 'mv_refresh_state', 'job_watermarks'],
        edge: [],
        // El aviso del plazo (Art. 20), 08:10 SV. SQL puro: no llama a ninguna
        // función, así que no gasta peticiones del sistema de origen.
        crons: ['avisar-plazo-datos-8am-sv'],
        docs: ['DESIGN.md',
               'CLAUDE.md',
               'docs/CHECKLIST-VISTA-NUEVA.md'],
    },

    // ═══ QUIÉN ENTRA Y QUÉ PUEDE ════════════════════════════════════════════
    {
        id: 'acceso',
        nombre: 'Acceso, identidad y kiosco',
        resumen: 'Cómo entra una persona al portal y cómo marca: contraseña, carné, carné de papel del día, PIN del kiosco, código SU, sesiones vivas y bloqueos.',
        modulos: ['kiosk_pin', 'kiosco_vincular', 'carne_temporal', 'su_pin', 'sesiones', 'bloqueos'],
        rutas: ['/login', '/kiosk', '/carnes-del-dia', '/sesiones'],
        archivos: [
            'src/views/LoginView.jsx', 'src/views/TimeClockView.jsx', 'src/views/CarnesDelDiaView.jsx',
            'src/views/SesionesView.jsx', 'src/views/AccessDeniedView.jsx', 'src/views/NoAccessView.jsx',
            'src/components/timeclock/', 'src/components/sesiones/', 'src/components/personal/',
            'src/data/auth.js', 'src/data/kiosco.js', 'src/data/kioskAuth.js', 'src/data/carneTemporal.js',
            'src/data/sesiones.js',
            'src/hooks/useKioskDevice.js', 'src/hooks/useTimeClockEngine.js', 'src/plataforma/useCapturaDeCarne.js',
            'src/utils/kioskGrace.js', 'src/plataforma/kioskSound.js', 'src/utils/kioskAutorizacion.js',
            'src/plataforma/carnePrint.js',
            'src/utils/entregarCarneDePapel.js', 'src/utils/arranqueSesion.js',
            'src/utils/timeClock.audit.js', 'src/utils/timeClock.helpers.js', 'src/utils/timeClock.rules.js',
            'src/components/forms/FormSetPassword.jsx',
            'src/components/forms/FormDispositivos.jsx',
            'src/utils/kioscos.js', 'src/utils/ticketDeVinculacion.js', 'src/utils/pagoDeSucursal.js',
            'src/utils/attendanceQueue.js', 'src/utils/equipoPropio.js', 'tests/unit/equipoPropio.test.js', 'tests/unit/carneDePlastico.test.jsx', 'tests/unit/latidoConEquipo.test.js',
        ],
        tablas: ['kiosk_credentials', 'kiosk_devices', 'kiosco_tickets_vinculacion', 'kiosk_pin_attempts', 'carnes_temporales', 'employee_carnes',
                 'login_rate_limit', 'session_activity', 'session_last_seen', 'employee_auth_accounts',
                 'intentos_identidad', 'identidad_vales', 'recuperaciones_de_clave',
                 'entradas_de_administracion', 'equipos_de_administracion'],
        edge: ['ensure_user_by_code', 'set-employee-password', 'disable-employee-auth',
               'bulk-create-employee-users', 'emitir-carne-temporal',
               'renombrar-usuario-empleado', 'recuperar-contrasena'],
        crons: ['avisar-equipo-nuevo-5min', 'purgar-carnes-temporales', 'purge-sesiones-vencidas', 'purge-session-activity-daily'],
        docs: ['docs/SEGURIDAD-Y-ACCESO.md',
               'docs/planes-cerrados/PLAN-SESIONES-SEGURAS-2026-08-08.md',
               'docs/planes-cerrados/SEGURIDAD-AUTORIZACION-2026-08-04.md',
               'docs/planes-cerrados/PLAN-CERRAR-AUTORIZACION-2026-08-09.md'],
    },
    {
        id: 'permisos',
        nombre: 'Permisos, cargos y candado de módulo',
        resumen: 'El registro de 156 llaves, quién las tiene, el alcance de sala, la herencia por ausencia y el candado de mantenimiento por módulo.',
        modulos: ['permissions', 'roles', 'maintenance'],
        rutas: ['/permisos', '/cargos', '/mantenimiento'],
        archivos: [
            'src/views/PermissionsView.jsx', 'src/views/RolesView.jsx', 'src/views/MaintenanceView.jsx', 'src/data/cobroInterruptor.js', 'src/data/posDeTarjeta.js', 'src/utils/posDeTarjeta.js',
            'src/components/mantenimiento/',
            'src/constants/permissionModules.js', 'src/constants/solicitudModulos.js',
            'src/data/permissions.js', 'src/data/moduleLocks.js',
            'src/utils/roles.js',
            'src/components/forms/FormRoleEmployees.jsx',
            'scripts/permissions-gate.mjs',
        ],
        tablas: ['role_permissions', 'roles', 'departamentos', 'permisos_restrictivos'],
        edge: [],
        crons: [],
        docs: ['docs/planes-cerrados/AUDITORIA-PERMISOS-2026-08-03.md'],
    },

    // ═══ EL TABLERO ═════════════════════════════════════════════════════════
    {
        id: 'tablero',
        nombre: 'Tablero de inicio',
        resumen: 'La primera pantalla: 28 widgets acomodables, sus lanzadores de solicitud y las baldosas de instrumento.',
        modulos: ['overview', 'dash_kpi', 'dash_trend', 'dash_requests', 'dash_branches', 'dash_calendar',
                  'dash_announcements', 'dash_shifts', 'dash_absences', 'dash_sales', 'dash_birthdays',
                  'dash_cotizaciones', 'dash_facturacion', 'dash_top_productos', 'dash_inv_search',
                  'dash_annulment_req', 'dash_minmax_req', 'dash_inv_movement', 'dash_traslados',
                  'dash_cortes_sala', 'dash_bolsas_sala', 'dash_bitacoras', 'dash_recetas_pendientes',
                  'dash_meta_sala', 'dash_meta_sala_vista_completa',
                  'dash_vendedores', 'dash_vendedores_vista_completa', 'dash_clientes',
                  'dash_consulta_precios'],
        rutas: ['/inicio'],
        archivos: [
            'src/views/DashboardView.jsx', 'src/views/dashboard/',
            'src/constants/dashboardTabs.js',
            'src/data/dashboard.js',
            'src/utils/acomodoWidgets.js',
        ],
        tablas: ['user_dashboard_prefs', 'dashboard_canon'],
        edge: [],
        crons: [],
        docs: ['docs/TABLERO-DONDE-QUEDA-CADA-WIDGET-2026-08-24.md'],
    },

    // ═══ GENTE ══════════════════════════════════════════════════════════════
    {
        id: 'personal',
        nombre: 'Personal y expediente',
        resumen: 'El listado de empleados, el expediente completo, documentos, eventos programados, autogestión y practicantes.',
        modulos: ['staff_list', 'staff_list_descargar', 'staff_detail', 'staff_salary',
                  'emp_profile', 'emp_documents'],
        rutas: ['/personal', '/personal/empleado/:id', '/mi-perfil', '/mis-documentos'],
        archivos: [
            'src/views/EmployeeDetailView.jsx',
            'src/views/personal/',
            'src/utils/estadoDePersona.js', 'src/utils/mandoDeSala.js', 'src/utils/directorioCsv.js',
            'src/data/estadosDePersonas.js',
            'src/components/common/AvatarConEstado.jsx',
            'src/views/employee/EmployeeProfileView.jsx', 'src/views/employee/EmployeeDocumentsView.jsx', 'src/views/employee/MisSolicitudes.jsx',
            'src/components/practicantes/',
            'src/data/employees.js', 'src/data/employeeSelfService.js', 'src/data/practicantes.js',
            // El régimen disciplinario del RIT Art. 83: la escalera, la
            // constancia y el reclamo del Art. 77. Va en Personal porque lo que
            // escribe es el expediente — aunque su efecto se sienta en el
            // kiosco y en la planilla.
            'src/data/disciplina.js', 'src/components/personal/SancionModal.jsx',
            // Las reglas de la ficha que comparte la app (2026-10-09): la acción
            // de personal, el historial con su id real, la sanción y su constancia
            // en HTML, el reingreso y la recontratación, el pin del carné y el
            // carné de papel.
            'src/utils/novedadDePersonal.js', 'src/utils/lactancia.js', 'tests/unit/lactancia.test.js', 'src/utils/bajaLegal.js', 'src/utils/motivoCorto.js', 'tests/unit/bajaLegal.test.js', 'src/utils/historialDeFicha.js', 'src/utils/sancion.js',
            'src/utils/reingresoYRecontratacion.js', 'src/data/carnes.js', 'src/utils/carneDePapel.js',
            'src/utils/pdfmakeAHtml.js', 'src/utils/marcaDelPapel.js', 'tests/unit/novedadDePersonal.test.js',
            'src/data/nationalities.js',
            'src/store/slices/employeeSlice.js', 'src/store/slices/employeeArranque.js', 'src/store/cupoDelCargo.js', 'src/store/slices/practicantesSlice.js',
            'src/utils/ageUtils.js', 'src/utils/nameUtils.js', 'src/utils/staffHelpers.js',
            'src/utils/economicDependents.js', 'src/utils/educationCatalogs.js',
            'src/components/forms/EmployeeFormModal.jsx', 'src/components/forms/TarjetaDeDocumento.jsx', 'src/plataforma/leerQrDeFoto.js', 'src/components/forms/FormRehireEmployee.jsx',
            // Un documento que nombra a VARIAS personas —el acuse del Ministerio
            // por una recontratación—: el reparto y su cruce de nombres contra
            // el padrón. Va en Personal porque lo que escribe es el expediente.
            'src/components/forms/AsignarDocumentoAVarios.jsx', 'src/data/documentosCompartidos.js',
            // La foto que se toma con el teléfono y llega a la computadora: es
            // parte del alta de personal, aunque su pantalla viva fuera del menú.
            'src/data/capturaDeFoto.js', 'src/views/CapturaDeFotoView.jsx',
            // El lado del teléfono vive aparte del de la computadora por peso:
            // `FileField` importa el segundo desde los 21 adjuntos del portal.
            'src/data/capturaDesdeElTelefono.js', 'src/components/common/DialogoDeCaptura.jsx',
            'src/components/forms/FormAddCustomDocument.jsx', 'src/components/forms/FormDocumentViewer.jsx',
            'src/components/forms/FormEditContact.jsx', 'src/components/forms/FormUploadOnly.jsx',
            'src/components/forms/FormNovedad.jsx', 'src/components/forms/BajaLegal.jsx',
            'src/utils/documentExpiry.js', 'src/utils/fotoDocumento.js', 'src/utils/capturaDeFoto.js',
            'src/utils/expediente.js', 'src/utils/duiLeido.js',
            // El carné de dependiente pasó a ser un QR del CSSP: se guarda su
            // dirección, no una foto.
            'src/utils/carneDeDependiente.js', 'src/data/carneDeDependiente.js', 'src/components/common/CarneDeDependiente.jsx',
            'src/utils/nupAfp.js',
            'src/data/recorteSugerido.js',
            // Preparar el documento SOLO al elegirlo: detectar las esquinas,
            // enderezar, ajustar al papel (carta, oficio o cédula) y dar el
            // acabado. `componerDocumento` es la tubería que comparten el
            // camino automático y el editor.
            'src/data/prepararDocumento.js', 'src/plataforma/componerDocumento.js',
            'src/utils/formatosDePapel.js',
            'src/plataforma/perspectiva.js',
            'src/utils/leerQrDeImagen.js',
            'src/components/common/VisorDeDocumento.jsx', 'src/utils/tipoDeDocumento.js',
            'src/utils/contrato.js', 'src/utils/acreditaciones.js',
            'src/utils/seguroDeVida.js', 'src/data/seguroDeVida.js',
            'src/utils/ordenDeDescuento.js', 'src/data/ordenesDeDescuento.js',
            'src/components/forms/OrdenesDeDescuento.jsx', 'src/constants/bancos.js',
        ],
        tablas: [
                 // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                 'documentos_por_asignar', 'faltas_disciplinarias',
                 'employees', 'employee_branches', 'sala_activa', 'employee_documents', 'employee_events',
                 'practicantes', 'education_catalog_entries',
                 // 2026-10-14: el seguro de vida colectivo (póliza, pago anual y su
                 // listado) y las órdenes de descuento de préstamos.
                 'seguro_vida_poliza', 'seguro_vida_pagos', 'seguro_vida_cubiertos',
                 'ordenes_descuento',
                 // 2026-12-18: el desglose confirmado de cada finiquito de una baja.
                 'finiquitos'],
        // `subir-foto-de-captura` la creó otra sesión el 2026-08-27 y quedó sin
        // mapear, lo que bloquea el gate para todo el mundo. Va acá porque el
        // efecto es una foto de PERSONAL: escribe en el bucket `empleados`.
        // Si esa sesión la ubica en otro lado, gana su decisión.
        edge: ['apply-scheduled-employee-events', 'check-employee-doc-expiry', 'leer-dui',
               'subir-foto-de-captura', 'leer-finiquito',
               // El buzón del expediente: mueve a `employees/<id>/` lo que una
               // ficha nombra y borra lo que nadie nombra.
               'ordenar-documentos-de-personal',
               // `soltar-captura` vacía el buzón del traspaso: el efecto es
               // sobre documentos de PERSONAL, así que vive con su gemela.
               'soltar-captura',
               // Lee la foto de una orden de descuento (banco, cuota, plazo…).
               'leer-orden-de-descuento',
               // El vencimiento del carné digital de dependiente, de la ficha del Consejo.
               'leer-carne-dependiente'],
        crons: [
                // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                'avisar-dui-por-vencer-diario',
                'apply-scheduled-employee-events-daily', 'check-employee-doc-expiry-daily',
                'soltar-capturas-abandonadas', 'ordenar-documentos-de-personal-diario',
                // El 1 de noviembre: toca pagar el seguro de vida colectivo.
                'avisar-pago-seguro-vida',
                // El día 1: relee el vencimiento de los carnés digitales de dependiente.
                'leer-carne-dependiente-mensual'],
        docs: ['docs/PERSONAL-EL-EXPEDIENTE-Y-LO-QUE-NO-SE-PUBLICA-2026-08-24.md',
               'docs/planes-cerrados/AUDITORIA-PERSONAL-2026-09-03.md'],
    },
    {
        id: 'asistencia',
        nombre: 'Asistencia y marcaciones',
        resumen: 'El monitor en vivo, la auditoría de tiempos, la consolidación diaria de horas y el banco de horas extra.',
        modulos: ['monitor', 'time_audit', 'time_audit_descargar'],
        rutas: ['/monitor', '/auditoria-de-tiempos'],
        archivos: [
            'src/utils/quincena.js',
            'src/views/AttendanceMonitorView.jsx', 'src/views/AttendanceAuditView.jsx',
            'src/data/attendanceAudit.js',
            'src/data/recalculoDeHoras.js',
            'src/utils/reglasDePago.js', 'src/components/asistencia/PorDecidirPanel.jsx', 'src/components/asistencia/DiasPorDecidir.jsx', 'src/utils/textoDeHorasExtra.js',
            'src/utils/marcaAsistencia.js',
        ],
        tablas: ['attendance', 'asistencia_marcas_borradas', 'timesheets', 'overtime_bank', 'descanso_semanal_decisiones'],
        edge: ['consolidate-timesheets'],
        crons: ['consolidate-timesheets-daily', 'reconsolidar-marcas-sin-internet', 'avisar-cierre-quincena-8am-sv', 'avisar-asistencia-de-ayer-0820-sv'],
        docs: ['docs/ASISTENCIA-COMO-SE-CUENTA-EL-TIEMPO-2026-08-24.md', 'docs/reglas/reglas-de-pago.md'],
    },
    {
        id: 'horarios',
        nombre: 'Horarios, turnos y vacaciones',
        resumen: 'El calendario semanal, el catálogo de turnos, los feriados, la cobertura entre salas y el plan anual de vacaciones.',
        modulos: ['schedules', 'schedules_tab_calendar', 'schedules_tab_shifts', 'schedules_tab_holidays',
                  'vacation_plan'],
        rutas: ['/horarios', '/vacaciones'],
        archivos: [
            'src/views/SchedulesView.jsx', 'src/views/schedule-tabs/', 'src/views/VacationPlanView.jsx',
            'src/data/schedules.js', 'src/data/vacationPlans.js',
            'src/store/slices/vacationPlanSlice.js',
            'src/utils/scheduleHelpers.js', 'src/utils/semana.js', 'src/utils/turnoDelDia.js', 'src/utils/quitarFeriado.js',
            // `FormPlanificador`, `FormTurnos` y `FormAiSchedulerPreview` se
            // borraron el 2026-08-27: ningún `openModal` los abría.
            'src/components/forms/FormWfmAnalytics.jsx',
            'src/components/forms/GraficaAfluencia.jsx', 'src/components/forms/FormVacationRecall.jsx',
        ],
        tablas: ['employee_rosters', 'shifts', 'holidays', 'schedule_coverage',
                 'vacation_plans', 'vacation_plan_headers', 'wfm_snapshots'],
        edge: ['auto-copy-weekly-roster', 'generate-vacation-plan'],
        // `auto-copy-roster-saturday` se apagó el 2026-08-27: era un duplicado de
        // `auto-copy-weekly-roster` a las 06:00 UTC que copiaba ANTES de que la
        // alarma de las 15:00 preguntara si faltaban horarios — así que esa
        // alarma no podía sonar nunca, y ninguna corrección hecha el sábado se
        // propagaba.
        crons: ['auto-copy-weekly-roster', 'roster-missing-alert-saturday',
                'wfm_weekly_snapshot'],
        docs: ['docs/HORARIOS-LA-SEMANA-EL-DIA-Y-LA-COPIA-AUTOMATICA-2026-08-24.md'],
    },
    {
        id: 'nomina',
        nombre: 'Nómina',
        resumen: 'La planilla quincenal y las boletas impresas.',
        // `bonificaciones` vivía acá porque el nombre del slot vacío sonaba a
        // planilla. Al construirse el 2026-09-01 resultó ser otra cosa —una
        // campaña comercial de laboratorio— y se mudó a su área propia
        // (`promociones`) con su ruta. La bonificación ligada a la meta sigue
        // siendo del área `metas`, que es donde se calcula.
        modulos: ['payroll', 'payroll_descargar', 'aguinaldo'],
        rutas: ['/nomina', '/nomina/aguinaldo'],
        archivos: [
            'src/utils/planillaDePapel.js',
            'src/views/nomina/AguinaldoView.jsx', 'src/data/aguinaldo.js', 'src/data/finiquitos.js',
            'src/views/PayrollView.jsx', 'src/utils/boletaDePapel.js',
            'src/components/nomina/AjustesDePlanilla.jsx',
            'src/data/payroll.js',
            'src/store/slices/payrollSlice.js',
            'src/components/forms/FormNewPayrollPeriod.jsx', 'src/components/forms/FormEditPayrollEntry.jsx',
        ],
        tablas: ['payroll_entries', 'payroll_periods', 'anticipos_en_planilla', 'aguinaldo_pagos', 'planilla_dias_pagados', 'planilla_ajustes'],
        edge: ['leer-boleta-aguinaldo'],
        crons: [],
        docs: ['docs/NOMINA-COMO-SE-ARMA-UNA-QUINCENA-2026-08-24.md',
               'docs/FALTANTES-DE-CAJA-Y-DE-INVENTARIO-2026-08-27.md'],
    },
    {
        id: 'solicitudes',
        nombre: 'Solicitudes y aprobaciones',
        resumen: 'El centro de la sala y el de la persona: descartes, cargas, traslados, Min/Max, facturación, vacaciones, anticipos. Con su enrutador de aprobadores.',
        modulos: ['requests', 'requests_facturacion', 'requests_inventario', 'requests_minmax',
                  'requests_personales'],
        rutas: ['/solicitudes', '/solicitudes-personales'],
        archivos: [
            'src/constants/familiasOperativas.js',
            'src/utils/movimientoTexto.js',
            'src/views/RequestsView.jsx', 'src/views/solicitudes/',
            'src/data/requests.js', 'src/data/solicitudDeAviso.js',
            'src/store/slices/requestsSlice.js',
            'src/store/slices/requestsAcciones.js',
            'src/hooks/useDecidirSolicitud.js',
            'src/utils/minmaxSolicitud.js',
            'src/utils/bandejaDeSolicitudes.js',
            'src/utils/solicitudFacturacion.js', 'src/utils/aprobadorOperativo.js', 'src/utils/ajusteInventario.js',
        ],
        tablas: ['approval_requests'],
        // Las dos funciones que APLICAN una solicitud aprobada no viven acá:
        // `aplicar-movimiento-inventario` es de inventario y
        // `aplicar-solicitud-facturacion` es de facturación. La regla es que una
        // función pertenece a donde produce el EFECTO, no a donde se dispara —
        // si no, la misma pieza queda congelada por dos áreas y descongelada por
        // cualquiera de las dos.
        edge: [],
        crons: [
                // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                'avisar-cambios-que-no-se-quedaron',
                ],
        docs: ['docs/SOLICITUDES-QUIEN-DECIDE-Y-QUIEN-LO-VE-2026-08-24.md'],
    },
    {
        id: 'comunicacion',
        nombre: 'Avisos, notificaciones y encuestas',
        resumen: 'Los comunicados internos, el push al teléfono, la campana del portal y la encuesta de clima organizacional.',
        modulos: ['announcements', 'emp_announcements', 'encuesta', 'encuesta_admin', 'entrevistas', 'novedades'],
        rutas: ['/avisos', '/mis-avisos', '/novedades', '/notificaciones', '/encuesta', '/encuesta-admin', '/entrevistas'],
        archivos: [
            'src/utils/misComunicados.js',
            'src/views/AnnouncementsView.jsx', 'src/views/employee/EmployeeAnnouncementsView.jsx',
            'src/components/avisos/', 'src/components/common/ContenidoDeAviso.jsx', 'src/components/common/TarjetaDeAvisoFijo.jsx',
            'src/utils/contenidoDeAviso.js', 'src/utils/avisoDeLaBase.js', 'apps/mobile/componentes/avisos/',
            'src/utils/resumenDeComentarios.js', 'src/views/EncuestaView.jsx', 'src/views/EncuestaAdminView.jsx',
            'src/views/NotificacionesView.jsx',
            'src/data/notifications.js', 'src/data/pushSubscriptions.js', 'src/data/encuestas.js',
            'src/store/slices/notificationsSlice.js',
            'src/hooks/useNotificationsChannel.js', 'src/plataforma/usePushSubscription.js',
            'src/components/common/useAccionesDeAviso.jsx',
            'src/components/common/useEsperaDecisionDeAviso.js',
            'src/components/common/TarjetaDeAviso.jsx', 'src/components/common/paletaDeAviso.js',
            'src/utils/announcementAudience.js', 'src/plataforma/browserNotif.js', 'src/utils/notify.js',
            'src/utils/notificacionTexto.js', 'src/utils/accionesDeAviso.js', 'src/utils/tarjetaDeSolicitud.js',
            'src/plataforma/pushEquipo.js',
            'src/components/forms/FormAnnouncements.jsx',
            'src/utils/resumenDeLaManana.js',
            // Novedades (2026-11-16): lo nuevo del portal con cómo se hace, y el
            // correo de Android para la prueba de la app del personal.
            'src/views/NovedadesView.jsx', 'src/constants/novedades.js', 'src/data/novedades.js',
            // En un teléfono el portal no abre y manda a la app (2026-11-26).
            'src/views/SoloComputadoraView.jsx',
            'public/novedades/',
            // Lo visto, en la base (2026-11-17): sigue a la persona en cualquier dispositivo.
            'src/hooks/useNovedadesVistas.js', 'src/components/layout/AvisoNovedades.jsx',
        ],
        tablas: ['app_pruebas_android', 'app_android_intentos', 'novedades_vistas', 'announcements', 'notifications', 'avisos_emitidos', 'avisos_diferidos', 'avisos_clase', 'avisos_sin_horario', 'push_subscriptions', 'push_dispositivos',
                 'resumen_manana_renglones', 'avisos_ultimo_valor',
                 'surveys', 'survey_bloques', 'survey_preguntas', 'survey_responses'],
        edge: ['send-push-notification'],
        crons: ['purge-notifications-daily', 'purgar-app-android-intentos', 'avisos-diferidos-5min',
                'resumen-manana-0845-sv', 'resumen-manana-reintento-0915-sv'],
        docs: ['docs/AVISOS-Y-PUSH-CUANDO-EL-CANAL-SE-ROMPE-2026-08-24.md',
               'docs/planes-cerrados/PLAN-AVISOS-NATIVOS-2026-09-30.md'],
    },
    {
        id: 'sucursales',
        nombre: 'Sucursales',
        resumen: 'El expediente de cada sala: datos, inmueble, legal, servicios, horarios, gastos y su historial.',
        modulos: ['branches', 'branches_descargar'],
        rutas: ['/sucursales', '/sucursales/:id'],
        archivos: [
            'src/views/BranchesView.jsx', 'src/views/BranchDetailView.jsx', 'src/views/branch-tabs/', 'src/hooks/useAjustesDeSucursal.js', 'src/data/ajustesDeSucursal.js',
            'src/data/branches.js', 'src/data/resumenSala.js', 'src/utils/regencia.js',
            'src/store/slices/branchSlice.js', 'src/store/slices/branchArranque.js',
            // Los formularios de `components/forms/` los abre UnifiedModal por
            // un `type`, así que ninguna vista los importa y un grep por nombre
            // no encuentra dueño. Se asignan a mano, uno por uno: dejarlos
            // huérfanos sería dejar sin auditar la mitad de la escritura del
            // portal — ahí es donde se GUARDAN los datos, no donde se ven.
            'src/components/forms/BranchHelpers.jsx', 'src/components/forms/BranchTabGeneral.jsx',
            'src/components/forms/BranchTabHorarios.jsx', 'src/components/forms/BranchTabInmueble.jsx',
            'src/components/forms/BranchTabLegal.jsx', 'src/components/forms/BranchTabServicios.jsx',
            'src/components/forms/FormBranchEmployees.jsx', 'src/components/forms/FormSucursal.jsx',
            'src/components/forms/FormLeadership.jsx', 'src/components/forms/FormServicePayment.jsx',
            'src/components/forms/FormSrsPermit.jsx', 'src/components/forms/FormPharmacyRegent.jsx',
            'src/components/forms/FormNursingRegents.jsx',
            'src/components/forms/FormPharmacovigilance.jsx',
            // Días puntuales y feriados de cada sala (2026-10-12). La regla
            // —especial > turnos publicados > feriado con horario de domingo > semanal— vive en
            // `horario_de_sala()`; la usa `farmacia_estado()` para el chat.
            'src/components/forms/HorariosEspeciales.jsx',
            // Ubicar la sala desde su enlace de Maps o un pin (2026-10-29).
            'src/components/forms/SelectorDeUbicacion.jsx',
            'src/data/ubicar.js', 'src/utils/ubicacionDeSucursal.js',
        ],
        tablas: ['branches', 'branch_documents', 'branch_expenses', 'erp_sucursal_map', 'sucursal_horario_especial', 'sucursal_expediente',
                 'resumen_sala_diario'],
        edge: ['analyze-branch', 'check-doc-expiry', 'resumen-diario-salas'],
        crons: ['check-doc-expiry-daily', 'resumen-diario-salas-0530-sv'],
        docs: ['docs/SUCURSALES-EL-EXPEDIENTE-DE-CADA-SALA-2026-08-24.md'],
    },

    // ═══ COMERCIAL ══════════════════════════════════════════════════════════
    {
        id: 'ventas',
        nombre: 'Ventas',
        resumen: 'Lo vendido: anulaciones en vivo, ranking de vendedores, productos más vendidos, cuadre diario y lo que se cobra sin ser venta de productos.',
        modulos: ['ventas', 'ventas_tab_ventas', 'ventas_tab_vendedores', 'ventas_tab_productos',
                  // La vista Inyecciones (2026-10-02): era la pestaña de Ventas.
                  'inyecciones', 'inyecciones_tab_por_cobrar', 'inyecciones_tab_pendientes',
                  'inyecciones_tab_bitacora', 'inyecciones_dosis', 'inyecciones_precios',
                  'ventas_ver_cards', 'ventas_no_producto', 'puntos', 'datos_anteriores'],
        rutas: ['/ventas', '/puntos', '/inyecciones', '/datos-anteriores'],
        archivos: [
            'src/views/VentasView.jsx',
            'src/views/ventas/',
            'src/data/ventas.js',
            // El histórico de sólo consulta (2026-12-27).
            'src/data/historico.js',
            'src/utils/historico.js',
            'src/hooks/useHistoricos.js',
            'src/hooks/useLectura.js',
            'src/views/DatosAnterioresView.jsx', 'src/views/datosanteriores/',
            // El control de las aplicaciones de inyección pagadas (2026-10-02).
            // Se cobran en Mi caja (`components/caja/DialogoAplicacion`, que es
            // de Cortes) y se controlan en la pestaña Inyecciones.
            'src/data/inyecciones.js',
            'src/views/InyeccionesView.jsx',
            'src/views/inyecciones/',
            // Por cobrar y Ajustes, escritos una vez para el portal y la app.
            'src/utils/inyeccionesPorCobrar.js',
            'src/utils/inyeccionesAjustes.js',
            'src/components/common/AvisoSinProducto.jsx',
            // La costura con el sistema de puntos. Vive acá y no en Clientes
            // porque la sirve la misma función y el estado es de una VENTA;
            // la ficha del cliente es su segundo consumidor.
            'src/data/puntos.js',
            // La vista del programa (2026-09-25).
            'src/views/PuntosView.jsx',
            'src/views/puntos/',
            'src/utils/codigoDePuntos.js',
            // Las cuentas de la pestaña Niveles, del portal y de la app (2026-10-22).
            'src/utils/nivelesDePuntos.js',
            // Escanear la tarjeta del cliente (2026-10-15): qué es lo que leyó
            // el lector y cómo se dice cada dato del expediente. Lo usan la
            // pestaña «Escanear» de Puntos y la app del personal.
            'src/utils/expedienteDelCliente.js',
        ],
        tablas: [
                 // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                 'puntos_anulacion_gastada', 'puntos_producto_no_acumula',
                 // El cliente en observación (Reglamento v2, 8.2 · 2026-10-23).
                 'puntos_observacion',
                 // El histórico de sólo consulta (2026-12-27).
                 'historico_sucursal', 'historico_productos', 'historico_vendedores', 'historico_ventas',
                 'historico_venta_lineas', 'historico_compras', 'historico_minmax',
                 'sales_invoices', 'sales_invoice_items', 'sales_invoice_changelog', 'sales_daily_stats',
                 'ventas_monthly_stats', 'sales_alert_log', 'sales_gap_resolutions',
                 'sales_invoice_resolutions', 'sales_null_resolutions', 'sales_observation_resolutions',
                 'sales_payment_confirmations', 'ventas_cuadre_hallazgos', 'clientes_sin_producto',
                 // Las facturas que el sistema de ventas eliminó después de
                 // emitidas (2026-10-17): el sync las marca, Saltos las muestra.
                 'ventas_desaparecidas',
                 'product_last_sale', 'product_sales_rollup', 'product_sales_monthly_agg',
                 'puntos_enviados',
                 // El libro mayor del programa, en el portal (2026-09-01). Va con
                 // sus hermanas de puntos y no en Clientes porque el hecho que
                 // registra es el de una VENTA; la ficha es su segundo lector.
                 // Hoy están VACÍAS y nada las escribe: encender el programa son
                 // dos actos aparte —migrar los saldos y crear el cron— que
                 // todavía no se hicieron. Ver
                 // docs/planes-cerrados/PLAN-PUNTOS-EN-SUPABASE-2026-09-01.md
                 'puntos_cuenta', 'puntos_lote', 'puntos_promocion', 'puntos_niveles', 'puntos_salida', 'puntos_salida_lote',
                 'puntos_vencimiento_log', 'puntos_config',
                 // Lo que el Cliente Mayorista recibe por rango (cumpleaños y
                 // raspable) y el historial de cada cambio de la pestaña
                 // Niveles (2026-10-19).
                 'puntos_mayoreo_beneficios', 'puntos_config_historial',
                 // Los premios del raspable que no son puntos —un producto o un
                 // regalo— y el inventario de regalos promocionales por sala,
                 // con sus envíos y su historial (2026-10-19).
                 'puntos_premios', 'promocionales', 'promocionales_existencias',
                 'promocionales_envios', 'promocionales_movimientos',
                 // La copia del sistema de puntos anterior (se apaga el
                 // 2026-10-01) y la bitácora del arranque de esa madrugada.
                 'puntos_archivo_carga', 'puntos_archivo_cliente', 'puntos_archivo_venta',
                 'puntos_archivo_canje', 'puntos_arranque',
                 // Las corridas del motor que fallaron; las lee el vigía (2026-10-01).
                 'puntos_motor_fallas',
                 // Movimientos de puntos fuera de lo normal que detecta el
                 // vigía de irregularidades (2026-10-01).
                 'puntos_irregularidad',
                 // Cada venta que cambió de cliente con sus puntos (2026-10-01).
                 'puntos_cambio_cliente',
                 // Los traspasos de puntos que no entraron al aprobar; se reintentan.
                 'puntos_cambio_pendiente',
                 // Cada unión de dos cuentas de la misma persona (2026-10-15).
                 'puntos_fusion',
                 // El doble punto por receta médica: los médicos con recetario
                 // y cada receta asignada (2026-12-08).
                 'puntos_recetario', 'puntos_receta_medica',
                 // Aplicaciones de inyección pagadas: el control, el precio y
                 // cuántas trae cada presentación (2026-10-02).
                 'inyeccion_aplicaciones', 'inyeccion_precios', 'inyeccion_dosis_producto',
                 // Productos marcados a mano y los que se cuentan por ml (2026-10-03).
                 'inyeccion_producto_clasificacion', 'inyeccion_dosis_ml'],
        // `entregar-premio` (2026-10-19): entrega un premio del raspable; si es
        // un producto, lo descarga del inventario de la sala.
        edge: ['entregar-premio', 'sync-dte-sales', 'sync-wfm-sales', 'check-sales-alerts', 'check-sales-reconciliation',
               'backfill-dte-sales', 'heal-dte-sync',
               // El programa de puntos vive en el portal desde el 2026-10-01:
               // `puntos-motor` acumula, canjea y anula cada minuto; las dos
               // pantallas leen el libro. Las de MySQL (sync-puntos,
               // puntos-vencer, puntos-probe, puntos-traer-saldos) y las del
               // corte (puntos-archivar, puntos-arranque) se retiraron ese día.
               'puntos-consulta', 'puntos-motor'],
        crons: [
                // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                'puntos-cumpleanos-diario', 'puntos-motor-1min', 'puntos-vencer-diario', 'puntos-vigilar-irregularidades', 'puntos-vigilar-motor', 'vacuum-sales-invoice-items',
                // VACUUM horario de puntos_lote: el motor de cada minuto lo necesita (2026-11-04).
                'vacuum-puntos-lote',
                // Puntos viejos de la ficha que recibió su DUI tarde (2026-11-05).
                'puntos-dui-tardio-hora',
                'sync-dte-inv-all-1min', 'check-sales-alerts-5min', 'check-sales-reconciliation-daily',
                'close-ventas-month', 'refresh-sales-daily-stats', 'refresh-sales-daily-stats-full',
                'refresh-product-sales-rollup-daily', 'refresh-product-sales-monthly-agg',
                'refresh-primera-venta-daily', 'heal-dte-sync', 'dte-resync-mes-hora',
                'vacuum-sales-invoices',
                'dte-resync-month-popular', 'dte-resync-month-salud1', 'dte-resync-month-salud2',
                'dte-resync-month-salud3', 'dte-resync-month-salud4', 'dte-resync-month-salud5',
                // El vigilante de `venta_valida` (U2, 2026-09-26): avisa si
                // aparece un estado de factura que nadie conoce.
                'estados-de-venta-desconocidos',
                // Avisa la factura cuyo detalle no suma su total (2026-10-29);
                // desde el 2026-11-12 también cada minuto, sólo lo de hoy.
                'facturas-descuadradas', 'facturas-descuadradas-al-momento'],
        docs: ['docs/VENTAS-DE-DONDE-SALE-CADA-NUMERO-2026-08-24.md',
               'docs/planes-cerrados/PLAN-PUNTOS-EN-SUPABASE-2026-09-01.md'],
    },
    {
        id: 'metas',
        nombre: 'Metas y cumplimiento',
        resumen: 'La meta mensual por sala: propuesta, confirmación en cadena, gastos, factor de cumplimiento y el bono que sale de ahí.',
        modulos: ['metas'],
        rutas: ['/metas'],
        archivos: [
            'src/utils/metasUtils.js',
            'src/views/metas/',
            'src/data/metas.js',
        ],
        tablas: ['metas_config', 'metas_factor_cumplimiento', 'metas_gasto', 'metas_gasto_cuota',
                 'metas_gasto_sala', 'metas_historial', 'metas_resultado', 'metas_sucursal',
                 // El pago semestral del bono (2026-09-22).
                 'metas_bono_persona', 'bono_semestre', 'bono_semestre_decision',
                 'bono_semestre_detalle', 'bono_semestre_historial',
                 // El interruptor del bono, mes por mes (2026-10-23, H16).
                 'metas_bono_interruptor'],
        edge: [],
        crons: ['metas-ciclo-diario'],
        docs: ['docs/planes-cerrados/PLAN-METAS-CIERRE-Y-GASTOS-2026-08-05.md',
               'docs/planes-cerrados/PLAN-BONOS-DOS-CALENDARIOS-2026-09-22.md'],
    },
    {
        id: 'promociones',
        nombre: 'Promociones',
        resumen: 'Los dos programas de bonificación de laboratorio. Por PRODUCTO: paga por unidad vendida, con el lote declarado y repartido por sala, su cierre automático y el aviso a la sala que se queda sin producto. Por LABORATORIO: si la sala vende el umbral del mes, cada persona gana el monto de ese nivel; el mes se congela al terminar. (La liquidación mensual se retiró el 2026-09-22: el bono de meta se paga por semestre en Metas.) Y los DESCUENTOS, que son otra cosa: lo que la venta le rebaja al renglón —un porcentaje, o un monto por cada unidad— y que vive en el sistema de la caja, no acá.',
        modulos: ['promociones'],
        rutas: ['/promociones'],
        archivos: [
            'src/utils/promocionesUtils.js',
            'src/views/promociones/',
            'src/data/promociones.js',
            'src/data/descuentos.js',
            'src/utils/rebajasVenta.js',
            'supabase/functions/espejo-descuentos/',
            'src/data/bonosProducto.js',
            'src/components/caja/BonosPorPagar.jsx',
        ],
        tablas: ['promociones', 'promocion_renglon', 'promocion_renglon_tarifa',
                 'promocion_reparto', 'promocion_reparto_mov', 'promocion_excedente',
                 'promocion_historial',
                 'promocion_laboratorio', 'promocion_nivel', 'promocion_nivel_umbral',
                 'promocion_cierre_sala',
                 // El pago del bono de producto en la sala (2026-09-22).
                 'promocion_pago',
                 // Copia de las campañas de descuento, para separar la rebaja de
                 // campaña del precio cambiado a mano (PENDIENTES 30, 2026-10-29).
                 'descuentos_espejo',
                 // Control de promociones (2026-11-26): las reglas de cada
                 // promoción y las ventas que no las cumplieron.
                 'promocion_reglas', 'promocion_ventas_observadas'],
        // El EFECTO de `descuentos-erp` es un descuento en la venta, que es lo que
        // esta pantalla configura — aunque el dato viva en el sistema de la caja.
        edge: ['descuentos-erp', 'espejo-descuentos'],
        crons: ['promociones-ciclo-diario', 'espejo-descuentos', 'promocion-control-hora'],
        docs: ['docs/planes-cerrados/PLAN-PROMOCIONES-2026-09-01.md',
               'docs/DESCUENTOS-EN-LA-VENTA-2026-09-04.md'],
    },
    {
        id: 'marketing',
        nombre: 'Marketing',
        resumen: 'El planificador de contenido para redes. El diseñador (ficha de servicio externo) arma el mes pieza por pieza —post, carrusel, reel, video, historia— para cada marca y red, lleva el flujo (pendiente, en proceso, finalizado) y sube los diseños. Mientras arma, el resto ve el avance pero NO los diseños (lo decide el RLS de marketing_archivos y del bucket). Al enviarlo a revisión, quien aprueba comenta, pide cambios por pieza o aprueba el mes; tocar una pieza aprobada la devuelve a revisión. Al lado: las solicitudes al diseñador y la pauta, plan y resultado.',
        modulos: ['marketing', 'galeria'],
        rutas: ['/marketing', '/galeria'],
        archivos: [
            'src/utils/marketing.js',
            'src/utils/marketingInforme.js',
            'src/data/marketing.js',
            'src/views/marketing/',
        ],
        tablas: ['marketing_marcas', 'marketing_redes', 'marketing_meses', 'marketing_solicitudes',
                 'marketing_piezas', 'marketing_archivos', 'marketing_comentarios', 'marketing_pautas',
                 'marketing_ajustes', 'marketing_fechas_especiales', 'marketing_historial', 'marketing_recursos',
                 'marketing_visitas', 'marketing_cierres', 'marketing_ideas'],
        edge: [],
        crons: ['marketing-recordatorios-8am-sv'],
        docs: ['docs/MARKETING-COMO-FUNCIONA-2026-10-24.md'],
    },
    {
        id: 'encuestas-clientes',
        nombre: 'Encuestas a clientes',
        resumen: 'Encuestas de satisfacción, NPS y percepción de marca. Marketing las diseña (constructor de secciones y preguntas con saltos, plantillas, dimensiones que se miden), gerencia las aprueba o las devuelve, y se publican para aplicarse por QR, entrevista o tablet en sala, con meta general o por sucursal y fecha de cierre. Lo aprobado no se edita: un trigger lo rechaza y se saca una versión nueva. Desde la fase 2 se responde por QR o tablet sin sesión (guarda: el token de cada sucursal; validación contra el cuestionario en la base) o por entrevista con el permiso encuestas_aplicar, y se cierra sola al llegar a la meta o a la fecha. Desde la fase 3 da incentivos: puntos que entran solos al libro de Puntos como ajuste sin firma, o muestra médica que marca el entrevistador. Fase 4: resultados (NPS, temas 0-100, pregunta por pregunta, sucursales, rondas, CSV), aviso de detractor a la jefatura de la sala y resumen de comentarios con IA guardado y compartido, que sólo se rehace con 5 comentarios nuevos para cuidar la cuota.',
        modulos: ['encuestas_clientes', 'encuestas_aplicar'],
        rutas: ['/encuestas-clientes', '/encuestas-aplicar', '/e/:token'],
        archivos: [
            'src/utils/encuestasClientes.js',
            'src/utils/encuestasLectura.js',
            'src/data/encuestasClientes.js',
            'src/views/encuestas-clientes/',
        ],
        tablas: ['encuestas_cliente', 'encuesta_cliente_dimensiones', 'encuesta_cliente_sucursales', 'encuesta_cliente_eventos',
                 'encuesta_cliente_respuestas', 'encuesta_cliente_incentivos', 'encuesta_cliente_resumenes',
                 'encuesta_cliente_lecturas'],
        edge: [],
        crons: ['encuestas-cerrar-vencidas', 'encuestas-quejas-del-dia'],
        docs: ['docs/planes-cerrados/PLAN-ENCUESTAS-A-CLIENTES-2026-10-01.md'],
    },
    {
        id: 'cortes-efectivo',
        nombre: 'Cortes de caja y bolsas de efectivo',
        resumen: 'El cierre de turno de cada caja, las diferencias y su resolución, y el recorrido del dinero físico hasta administración.',
        modulos: ['cortes_caja', 'bolsas', 'bolsas_conteo', 'bolsas_ver_montos', 'bolsas_ver_cards'],
        rutas: ['/cortes', '/bolsas'],
        archivos: [
            'src/constants/bolsas.js',
            'src/utils/bolsasTexto.js',
            'src/views/CortesView.jsx', 'src/views/BolsasView.jsx', 'src/views/bolsas/',
            'src/views/MiCajaView.jsx',
            'src/components/cortes/', 'src/components/bolsas/', 'src/components/caja/',
            'src/data/cortes.js', 'src/data/bolsas.js', 'src/data/pendientesDeCaja.js', 'src/utils/pendientesDeCaja.js',
            'src/hooks/usePendientesDeCaja.js', 'src/hooks/useResolverPendiente.js',
            'src/hooks/useCerrarBolsa.js', 'src/hooks/useResolverCorte.js', 'src/hooks/useCortesDeAvisos.js', 'src/hooks/useParaElCorte.js', 'tests/unit/corteSinLeer.test.jsx',
            'src/hooks/useDiasConDiferencia.js', 'src/utils/diferenciasDeCaja.js',
            'src/utils/bolsaComprobante.js', 'src/utils/bolsasReparto.js', 'src/utils/corteComprobante.js',
            'src/utils/cortesDiagnostico.js', 'src/utils/repartoDeSalida.js', 'src/utils/cajasEspeciales.js',
            'src/utils/depositoDeEfectivo.js', 'src/utils/corteDeCaja.js',
            'src/utils/conteoDeBilletes.js', 'tests/unit/conteoDeBilletes.test.js',
            'src/utils/cobroDeAplicacion.js', 'tests/unit/cobroDeAplicacion.test.js',
            'tests/unit/depositoDeEfectivo.test.js', 'tests/unit/corteDeCaja.test.js',
            'src/utils/corteTicket.js', 'src/utils/abonoTicket.js', 'src/utils/movimientoTicket.js',
            'src/data/creditos.js', 'src/hooks/useParaElAbono.js', 'tests/unit/abonoSinLeer.test.jsx', 'src/views/CuentasPorCobrarView.jsx', 'src/components/creditos/PedirCorreccionDeAbono.jsx',
            // Reponer el abono de una corrección que no entró (2026-12-17).
            'supabase/functions/_shared/abonoRepuesto.ts', 'supabase/functions/_shared/reponerAbono.ts', 'tests/unit/abonoRepuesto.test.js',
        ],
        tablas: [
                 // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                 'caja_cortes_del_portal', 'creditos_pagos',
                 'cortes_caja', 'cortes_caja_diferencia_personas', 'cortes_caja_diferencias',
                 'cortes_caja_diferencia_abonos',
                 'cortes_caja_eventos', 'cortes_caja_movimientos',
                 'cortes_caja_movimientos_historial', 'cortes_caja_aperturas',
                 'caja_cierres_automaticos', 'caja_corte_en_curso', 'caja_corte_freno_log',
                 // Cerrar el día con la diferencia reconocida, siempre con un
                 // motivo de la lista fija (2026-10-17).
                 'caja_motivos_cierre_con_diferencia', 'caja_cierres_con_diferencia',
                 'cortes_caja_vistazos',
                 'caja_vales_portal', 'caja_aperturas_del_portal', 'caja_movimientos_portal', 'caja_terminales_pos',
                 'caja_movimiento_traslados',   // traslados que paga un vale (2026-12-19)
                 'caja_tipos_movimiento', 'caja_conceptos_de_otro_lado', 'abonos_de_cliente', 'creditos_abonos_portal',
                 'creditos_de_clientes', 'creditos_sync', 'creditos_lectura_sala', 'pos_proveedores',
                 'creditos_cobros_por_aprobar', 'creditos_cobro_envios', 'creditos_abonos_por_reponer',
                 'bolsas', 'bancos', 'bolsas_conteos', 'bolsas_entidades', 'bolsas_entregas',
                 'bolsas_eventos', 'bolsas_movimientos',
                 'bolsas_operaciones', 'bolsas_tipos_salida', 'depositos_bancarios', 'cobro_caja_ensayos',
                 'cobro_kiosco_sucursales', 'cobro_kiosco_cobros',
                 'cobro_kiosco_intentos'],
        // `creditos-erp` va acá y no en Facturación: abonar a un crédito mete
        // EFECTIVO al cajón, y ese dinero cuenta para el corte del mismo día.
        edge: ['sync-cortes-caja', 'sync-aperturas-caja', 'anotar-vales-caja', 'hacer-corte-caja', 'operar-caja',
               'cierre-automatico-caja', 'ensayo-cobro-caja', 'aplicar-anticipo-facturado',
               'creditos-erp', 'sync-creditos', 'avisar-creditos-vencidos', 'leer-pago-de-credito',
               'confirmar-pendientes-caja'],
        crons: [
                // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                'avisar-diferencias-vencidas', 'cierre-del-dia-hora-tope', 'cortes-diferencia-de-ayer-0800-sv',
                'cortes-caja-5min', 'cortes-caja-repaso-diario', 'cortes-pendientes-0730-sv',
                'aperturas-caja-30min', 'aperturas-manana-antes-de-las-7',
                'aperturas-manana-hasta-la-hora-tope',
                'cierre-automatico-caja', 'dias-sin-cierre-0700-sv', 'ensayo-cobro-comparar', 'ensayo-cobro-caja',
                'creditos-cada-10min', 'creditos-barrido-completo', 'creditos-vencidos-0800-sv',
                'confirmar-pendientes-caja'],
        docs: ['docs/CAJA-CORTES-Y-BOLSAS.md',
               'docs/FALTANTES-DE-CAJA-Y-DE-INVENTARIO-2026-08-27.md'],
    },
    {
        id: 'facturacion-dte',
        nombre: 'Facturación, DTE y clientes',
        resumen: 'El documento electrónico: sello de Hacienda, anuladas, saltos de numeración, corrección de fichas de cliente y su reenvío. Más cotizaciones.',
        modulos: ['facturacion', 'facturacion_tab_anuladas', 'facturacion_tab_pendiente_mh',
                  'facturacion_tab_saltos', 'facturacion_tab_no_efectivo', 'facturacion_tab_observaciones',
                  'facturacion_ver_montos', 'clientes', 'clientes_ver_montos', 'clientes_crear',
                  'cotizaciones', 'cotizaciones_descargar'],
        rutas: ['/facturacion', '/clientes', '/cotizaciones', '/mis-puntos'],
        archivos: [
            'src/views/FacturacionView.jsx', 'src/views/ClientesView.jsx', 'src/views/clientes/',
            'src/views/CotizacionesView.jsx', 'tests/unit/cotizacionSinLeer.test.jsx',
            'src/data/facturacion.js', 'src/data/duiVisto.js', 'src/components/clientes/', 'src/data/customers.js', 'src/data/clientesSeguimiento.js', 'src/data/cotizaciones.js',
            'src/data/datosPedidos.js', 'src/views/dashboard/WidgetDatoPedido.jsx',
            'src/data/elSalvadorGeo.js',
            'src/utils/clienteValidacion.js', 'src/utils/duiUtils.js', 'src/utils/nitUtils.js',
            'src/utils/dteIva.js', 'src/utils/dtePdfCodigo.js', 'src/utils/dteTypes.js',
            'src/utils/svCatalogs.js',
            'src/components/forms/FormClienteDetail.jsx', 'src/components/forms/FormSalesDteViewer.jsx',
            'src/components/facturacion/', 'src/utils/cofNoche.js',
            'scripts/migracion-clientes/',
            // La pantalla del CLIENTE, sin sesión. Va acá y no en Ventas porque
            // lo que muestra es el dato de una persona, y su puerta es la ficha.
            'src/views/MisPuntosView.jsx', 'src/data/misPuntos.js',
            // La certificación de la farmacia como emisor desde el portal (2026-12-07).
            'scripts/certificacion-dte.mjs', 'scripts/certificacion-dte/', 'tests/unit/certificacionDte.test.js',
        ],
        tablas: ['customers', 'customers_changelog', 'customer_activity', 'clientes_por_revisar',
                 // El alta en la caja de los clientes que nacen en el portal (2026-11-15).
                 'clientes_alta_erp',
                 // El catálogo de giros de Hacienda (CAT-019) que valida la ficha.
                 'actividades_economicas',
                 'cotizaciones', 'cotizacion_items', 'dte_correcciones_ficha', 'dte_excluidas_del_barrido', 'dte_sucursales_en_pausa', 'dte_clientes_siempre_se_envian', 'dte_entregas_cliente',
                 'dte_datos_pedidos',
                 'dte_mh_intentos', 'dte_envios', 'sales_dte_documents', 'espejo_conflictos',
                 'puntos_consulta_intentos', 'dte_rechazos_avisados',
                 // Reponer con una venta de hoy una de un mes ya declarado (2026-11-25).
                 'solventaciones',
                 // El portal EMITIENDO sus propios DTE (2026-12-05): emisor,
                 // sucursales, cajas, contador, documentos, intentos y token.
                 'emision_emisor', 'emision_establecimientos', 'emision_puntos_venta',
                 'emision_correlativos', 'emision_documentos', 'emision_intentos', 'emision_mh_token',
                 'emision_contingencias'],
        edge: ['regularizar-dte', 'dte-para-cliente', 'solventar-venta', 'sincronizar-fichas-clientes', 'push-cliente-erp',
               'alta-cliente-erp',
               // La lista entera de la caja contra el portal (2026-11-15).
               'barrido-clientes-caja',
               'aplicar-solicitud-facturacion', 'sync-sales-dte', 'sync-numero-control',
               'backfill-dte-related-docs', 'leer-dte-json', 'cargar-compra-erp', 'mis-puntos',
               // La dispara una sala desde Inicio, pero el EFECTO es fiscal:
               // escribe el correo en la ficha de origen y retransmite el DTE.
               'responder-dato-pedido',
               // El portal EMITIENDO los DTE de la farmacia (2026-12-05).
               'emision-dte'],
        crons: ['regularizar-dte-2230-sv', 'reenviar-ccf-10min', 'dte-correos-de-la-noche', 'sincronizar-fichas-clientes-2130-sv', 'drain-cliente-erp-queue',
                'alta-cliente-erp-10min',
                'ccf-repaso-22h-sv', 'alerta-barrido-dte-8am-sv', 'sync-numero-control-daily', 'sync-numero-control-inyecciones',
                'refresh-customer-activity-daily', 'avisar-rechazos-mh-8am-sv', 'avisar-ventas-sin-sello-8am-sv',
                // Vigila que las ventas reconozcan al cliente y que no queden
                // puntos partidos entre dos fichas (2026-11-05).
                'clientes-sin-reconocer',
                'purgar-emision-intentos-mensual'],
        docs: ['docs/RETOMAR-FACTURACION-Y-DTE-2026-08-09.md',
               'docs/planes-cerrados/RETOMAR-CLIENTES-2026-08-01.md'],
    },
    {
        // Área aparte y no dentro de `facturacion-dte` a propósito: aquélla
        // mira los DTE que emite el sistema de la caja para las farmacias;
        // ésta EMITE los suyos, con otro NIT (la S.A.S. de distribución), su
        // propio certificado y su propia conexión con Hacienda. Mezclarlas
        // haría que un cambio en el emisor nuevo descongele la facturación de
        // las siete salas, y al revés.
        id: 'distribucion',
        nombre: 'Distribución: venta en ruta y emisor DTE propio',
        resumen: 'La S.A.S. de distribución: motor de DTE 2.0 (armar, firmar, transmitir a Hacienda), preventa, clientes de ruta y liquidación del vendedor. Prefijo dist_ porque «ruta» ya es el reparto de Bodega a las salas.',
        modulos: ['distribucion', 'distribucion_config', 'distribucion_descuentos', 'requests_distribucion'],
        // Su propia entrada desde el 2026-09-28; `/distribucion` sólo redirige.
        rutas: ['/torogoz', '/torogoz/login', '/torogoz/venta', '/distribucion', '/distribucion/venta'],
        archivos: [
            'src/views/DistribucionView.jsx', 'src/views/DistribucionVentaView.jsx', 'src/views/distribucion/',
            'src/data/distribucion.js', 'src/data/distribucionInventario.js', 'src/data/distribucionCompras.js', 'src/data/distribucionPaquete.js', 'tests/unit/distribucionPaquete.test.js', 'src/data/geoCodigosMH.js', 'src/data/actividadesMH.js',
            'src/utils/distribucionDocumento.js', 'tests/unit/distribucionDocumento.test.js',
            'src/utils/distribucionTablero.js', 'src/utils/distribucionRutas.js', 'src/utils/distribucionPedidos.js', 'tests/unit/distribucionTableroRutasPedidos.test.js',
            'src/utils/distribucionVenta.js', 'src/utils/distribucionMotor.js', 'src/utils/distribucionLotes.js', 'src/utils/distribucionPagos.js', 'src/data/distribucionSinSenal.js', 'tests/unit/distribucionVenta.test.js',
            'src/data/distribucionRastreo.js', 'src/utils/encuadreDelMapa.js', 'tests/unit/rastreoYRutasDeEntrega.test.js',
            'src/utils/rastreoDeFondo.js', 'tests/unit/rastreoDeFondo.test.js',
            'src/utils/distribucionComun.js', 'src/utils/distribucionPrecios.js', 'src/utils/distribucionCompras.js', 'src/utils/distribucionComercial.js', 'tests/unit/distribucionComercial.test.js',
            'tests/e2e/distribucion.spec.js', 'tests/e2e/distribucion-movil.spec.js', 'tests/e2e/distribucionEntrar.js',
            'supabase/functions/_shared/dte/',
            'supabase/functions/_shared/horaHabil.ts',
            'supabase/functions/distribucion-dte/', 'supabase/functions/distribucion-comprobante/', 'supabase/functions/distribucion-correo/',
            'scripts/entorno-pruebas/probar_distribucion.mjs', 'scripts/entorno-pruebas/distribucion_pruebas.sql',
            'scripts/entorno-pruebas/distribucion_tablero_pruebas.sql',
            'tests/unit/dteMotor.test.js', 'tests/unit/dteHacienda.test.js', 'tests/unit/dteLotes.test.js',
            'tests/unit/distribucionLotes.test.js', 'tests/unit/distribucionPrecios.test.js', 'tests/unit/distribucionClienteBitacora.test.js',
            'tests/unit/distribucionCartera.test.js', 'tests/unit/distribucionCompras.test.js', 'tests/unit/distribucionReportes.test.js', 'tests/unit/distribucionDevolucion.test.js', 'tests/unit/distribucionLiquidacion.test.js',
            'scripts/entorno-pruebas/distribucion.mjs',
            'tests/fixtures/dte-reales-2026-09.json',
            'src/utils/distribucionBodega.js', 'src/utils/distribucionReportes.js', 'tests/unit/distribucionBodega.test.js',
            'src/utils/distribucionFacturacion.js', 'src/utils/distribucionCaja.js', 'src/utils/distribucionCartera.js', 'src/utils/distribucionMarca.js', 'src/utils/distribucionDocumentoHtml.js', 'tests/unit/distribucionFacturacionCaja.test.js',
        ],
        // Las 43 tablas dist_* de los borradores (todavía no en producción:
        // hasta entonces el gate sólo avisa «declarada y no en el snapshot»).
        tablas: ['dist_asuetos', 'dist_bajas', 'dist_caja_movimientos', 'dist_cajas', 'dist_carga_items', 'dist_cargas', 'dist_catalogo', 'dist_cierres_dia', 'dist_clientes', 'dist_compra_items', 'dist_compras', 'dist_conteo_items', 'dist_conteos', 'dist_contingencias', 'dist_correlativos', 'dist_correos', 'dist_cuarentena', 'dist_cxc', 'dist_cxc_abonos', 'dist_depositos', 'dist_devolucion_items', 'dist_devoluciones', 'dist_dte', 'dist_dte_intentos', 'dist_emisores', 'dist_liquidaciones', 'dist_listas', 'dist_lote_asignaciones', 'dist_lote_movimientos', 'dist_lotes', 'dist_mh_token', 'dist_pagos', 'dist_pedido_items', 'dist_pedidos', 'dist_precios', 'dist_proveedor_productos', 'dist_proveedores', 'dist_puntos_venta', 'dist_rastreo', 'dist_recibos', 'dist_reintegros', 'dist_reservas', 'dist_rutas', 'dist_saldo_aplicaciones', 'dist_ventas_perdidas', 'dist_visitas'],
        edge: ['distribucion-dte', 'distribucion-comprobante', 'distribucion-correo'],
        crons: ['dist-vencer-reservas', 'dist-aviso-cartera-atrasada'],
        docs: ['docs/DISTRIBUCION-COMO-FUNCIONA-2026-10-24.md',
               'docs/planes-cerrados/PLAN-TOROGOZ-A-PRODUCCION-2026-10-01.md'],
    },
    {
        // Área aparte y no dentro de `facturacion-dte` (donde vive /mis-puntos):
        // ésta es la cara del CLIENTE en su teléfono, con su propia sesión, su
        // propia vitrina y su propio pre-registro. Un cambio acá no debe
        // descongelar la facturación, y al revés.
        id: 'app-clientes',
        nombre: 'App de clientes (Puntos Salud)',
        resumen: 'La app del cliente: entra con documento + teléfono una sola vez (sesión por token, sólo su huella en la base), ve su saldo y movimientos de puntos, las ofertas publicadas (las exclusivas sólo para socios), las inyecciones que pagó y le faltan aplicar, sus permisos y avisos, y puede borrar su cuenta. Quien no tiene ficha deja un pre-registro que se vincula solo cuando la sala lo registra con el mismo documento y teléfono.',
        // `reclamos_clientes` (2026-10-24): los reclamos de los tres programas
        // del cliente (puntos, reservas, mayorista) viven con ellos.
        modulos: ['ofertas_clientes', 'mayoristas', 'chat_clientes', 'reservas', 'reclamos_clientes', 'preventa', 'pagos_en_linea'],
        rutas: ['/ofertas-clientes', '/mayoristas', '/chat-clientes', '/reservas', '/reclamos-clientes', '/preventa', '/pagos-en-linea'],
        archivos: [
            'apps/clientes/',
            // La misma app publicada en el navegador (app.farmasalud.lat, 2026-11-14).
            'scripts/subir-web-clientes.mjs',
            'src/views/ofertas-clientes/',
            // El chat con los clientes de la app y la revisión de recetas (2026-10-12).
            'src/views/chat-clientes/',
            'src/data/chatClientes.js',
            'src/data/chatHilo.js',
            // Los mensajes automáticos del chat y el horario real que los
            // decide (`farmacia_estado()` / `horario_de_sala()`, 2026-10-12).
            'src/data/horarios.js',
            'src/utils/horarioDelChat.js',
            'src/views/mayoristas/',
            'src/data/mayoristas.js',
            'src/views/ReclamosClientesView.jsx',
            'src/data/reclamos.js',
            // Las reglas que comparten portal y app (2026-10-12).
            'src/utils/mayoristas.js',
            'src/utils/chatClientes.js',
            // Lo escrito por conversación, del portal y de la app (2026-10-22).
            'src/utils/chatBorradores.js',
            'src/hooks/useBandejaDelChat.js',
            'src/hooks/useSinLeerDelChat.js',
            'src/utils/chatPersonal.js',
            'tests/unit/chatPersonal.test.js',
            'src/hooks/escrituraDelChat.js',
            'src/data/ofertasClientes.js',
            'src/data/reservas.js',
            'src/views/dashboard/WidgetReservas.jsx', 'tests/unit/saldoSinLeer.test.jsx',
            // La pantalla de Reservas del menú (Comercial, 2026-10-21): el mismo
            // widget sin la baldosa, y la fila que no pierde contenido en ningún ancho.
            'src/views/ReservasView.jsx',
            'src/views/dashboard/FilaConAcciones.jsx',
            'src/views/dashboard/RevisarReceta.jsx',
            'src/utils/ofertasClientes.js',
            // Las reservas vistas desde la sala (widget del portal y app del personal).
            'src/utils/reservasDeSala.js',
            // Apartar o encargar en el mostrador (2026-10-22): las cuentas que
            // comparten `DialogoApartar` del portal y `reserva-anticipo` de la app.
            'src/utils/apartar.js',
            'tests/unit/apartar.test.js',
            // La preventa de una reserva (2026-10-21): la venta la arma el núcleo
            // y el adaptador la deja en la caja; el cierre lo hace un cron.
            'src/utils/preventa.js',
            'tests/unit/preventa.test.js',
            // La vista Preventa (2026-11-16): vender desde el portal y que la
            // venta llegue a caja con el precio del cliente.
            'src/views/PreventaView.jsx',
            'src/views/KioscoEnPortalView.jsx',
            'src/data/preventas.js',
            // Beneficiarios de un convenio (ola de la venta, 5).
            'src/data/convenioBeneficiarios.js',
            'src/utils/preventaDirecta.js',
            'src/utils/cobrarLoQueSeVe.js',
            'src/hooks/useRecordatorioDeEntrada.js',
            'tests/unit/recordatorioDeEntrada.test.js',
            'src/utils/ticketDeCobroKiosco.js',
            'src/plataforma/impresoraDeLaCaja.js',
            'tests/unit/preventaDirecta.test.js',
            'tests/unit/cobrarLoQueSeVe.test.js',
            'tests/unit/cajaIgualAlPortal.test.js',
            'tests/unit/cobroEnPantalla.test.jsx',
            'tests/unit/cobradaEnElKiosco.test.jsx',
            'supabase/functions/preventa-caja/',
            'supabase/functions/_shared/preventaCaja.ts', 'supabase/functions/_shared/lotesBloqueados.ts',
            'supabase/functions/_shared/ofertaDeDescuento.ts',
            'supabase/functions/app-clientes/',
            'supabase/functions/avisos-clientes/',
            'supabase/functions/wallet-pases/',
            'supabase/functions/purgar-chat-clientes/',
            'supabase/functions/_shared/pase.ts',
            'supabase/functions/_shared/imagenesPase.ts',
            'supabase/functions/_shared/consentimientoPuntos.ts',
            'supabase/functions/n1co-pagos/',
            // La lista de cobros con tarjeta y anularlos, para admin (2026-11-30).
            'supabase/functions/pagos-en-linea/',
            'src/views/PagosEnLineaView.jsx',
            'src/data/pagosEnLinea.js',
            'supabase/functions/_shared/n1co.ts',
            // Código por WhatsApp al entrar desde un teléfono nuevo (2026-11-11).
            'supabase/functions/_shared/whatsapp.ts',
        ],
        tablas: [
                 // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                 'apartado_aplicaciones', 'reserva_abonos_pendientes', 'saldo_favor_usos', 'app_ajustes', 'app_chat_reacciones', 'app_cliente_aceptaciones', 'app_errores', 'app_tratamientos', 'clientes_mayoristas', 'clientes_mayoristas_historial', 'clientes_convenio', 'mayoristas_resumen_mensual', 'producto_insumo', 'puntos_codigo_acceso',
                 'app_cliente_sesiones', 'app_cliente_preregistros', 'app_cuentas_por_confirmar', 'app_cliente_contribuyente', 'app_cliente_datos_intentos', 'ofertas_clientes', 'app_cliente_muestras', 'app_cliente_referido_codigo', 'app_cliente_referidos', 'app_cliente_avisos', 'app_cliente_correos', 'app_cliente_correo_envios', 'wallet_registros', 'wallet_google_tarjetas', 'app_historias', 'app_historias_vistas', 'app_reservas', 'app_reservas_pagos', 'app_reservas_invitado', 'prorrogas_retiro', 'app_catalogo_destacados', 'app_banners', 'app_catalogo_ocultos', 'app_encargos', 'app_cliente_avisame', 'app_cliente_familiares',
                 // Chat con la farmacia y foto de perfil (2026-10-12). Los archivos
                 // viven en el bucket privado `app-clientes-archivos`.
                 'app_chat_conversaciones', 'app_chat_mensajes', 'app_chat_respuestas', 'app_cliente_fotos',
                 // Los dos mensajes automáticos (abierto / fuera de horario).
                 'app_chat_ajustes',
                 // Chat asignado (2026-10-14): esperas de más de 20 min sin respuesta del asignado.
                 'app_chat_incumplimientos',
                 // Cuántas unidades se piden de lo normal, para preguntarle al
                 // cliente cuando reserva de más (2026-10-19).
                 'producto_cantidad_habitual',
                 // La preventa de una reserva enviada a caja (2026-10-21).
                 'preventas', 'preventa_cobros_con_monto', 'convenio_beneficiarios',
                 // La clave de cada envío: el que llega dos veces se hace una (2026-12-29).
                 'envios_con_clave',
                 // Frases del día cargadas en el portal (2026-11-03).
                 'app_frases',
                 // El libro del saldo a favor: usos (pasados a puntos), devoluciones y vencimientos (2026-10-21).
                 'saldo_favor_movimientos',
                 // Reglamento de reservas v2 (2026-11-15): cada aviso hecho a mano
                 // (WhatsApp, llamada) con quién, cuándo y qué respondió el cliente.
                 'reserva_avisos_log',
                 // Reclamos de clientes en sala, diez días hábiles (2026-10-24).
                 'reclamos_clientes',
                 // Qué moléculas cuentan como tratamiento crónico (2026-10-29).
                 'tratamiento_moleculas',
                 // La última compilación subida, para el aviso de actualizar (2026-10-29).
                 'app_version_publicada',
                 // Actualizaciones por aire publicadas (2026-10-29).
                 'app_actualizaciones',
                 // Teléfonos de cada cliente y códigos por WhatsApp al entrar desde uno nuevo (2026-11-11).
                 'app_cliente_dispositivos', 'app_cliente_codigos_entrada'],
        edge: ['app-clientes', 'avisos-clientes', 'wallet-pases', 'n1co-pagos', 'pagos-en-linea', 'preventa-caja', 'leer-detalle-mapfre', 'purgar-chat-clientes', 'app-actualizaciones'],
        crons: [
                // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                'mayoristas-resumen-diario', 'purge-app-errores-diario',
                'puntos-referidos-hora', 'purge-app-cliente-avisos', 'purge-puntos-consulta-intentos', 'purge-app-cliente-sesiones', 'purge-app-cliente-preregistros', 'purgar-chat-clientes-diario', 'avisos-clientes-minuto', 'avisos-clientes-diario', 'wallet-pases-minuto', 'wallet-google-reconciliar-diario', 'reservas-vencer-15min', 'invitado-pagos-revisar-15min', 'reservas-vigilar-15min', 'encargos-sugerir-producto', 'app-catalogo-destacados', 'app-cantidad-habitual', 'puntos-cupones-diario',
                // Receta de la app sin revisar a las 4 h → supervisión.
                'recetas-escalar-15min',
                // Esperas del chat: 15 min aviso a la sala del asignado, 20 min registro y supervisión.
                'chat-vigilar-espera-1min',
                // La factura de una preventa llegó: cierra la reserva (2026-10-21).
                'preventas-cerrar-facturadas',
                // Retención de un año de los envíos de facturas por correo, y el
                // vigilante de los diez días de los reclamos (2026-10-24).
                'purge-app-cliente-correo-envios', 'avisar-reclamos-clientes', 'purge-app-cliente-codigos'],
        docs: ['docs/APP-CLIENTES.md'],
    },

    // ═══ PRODUCTO Y EXISTENCIA ══════════════════════════════════════════════
    {
        id: 'productos',
        nombre: 'Productos, presentaciones y laboratorios',
        resumen: 'El catálogo: ficha del producto, presentaciones, principios activos, precios y su historial, laboratorios y política de vencimiento.',
        modulos: ['productos', 'productos_tab_catalogo', 'productos_tab_presentaciones',
                  'productos_ver_costos', 'productos_editar_precios', 'laboratorios', 'fotos_productos'],
        rutas: ['/productos', '/laboratorios', '/fotos-productos'],
        archivos: [
            // «Reportar error» de un producto (ola de la venta, 12).
            'src/data/erroresProducto.js',
            // Revisión de las categorías que propone la IA (ola de la venta, 11).
            'src/data/categoriasPropuestas.js',
            // «Para qué sirve» por principio activo (ola de la venta, 16).
            'src/data/descripcionesProducto.js',
            'src/data/promocionesPreventa.js',
            // Reglas de dosis que valida el médico (ola de la venta, 17).
            'src/data/dosis.js',
            'src/views/ProductosView.jsx', 'src/views/productos/TabCatalogo.jsx',
            'src/views/productos/TabLaboratorios.jsx', 'src/components/common/CargadorDeFoto.jsx', 'src/views/productos/TabPresentaciones.jsx',
            'src/views/productos/TabPoliticaVencimiento.jsx', 'src/views/productos/TabRentabilidad.jsx',
            // Precios desde el portal (2026-12-07): reglas por laboratorio o
            // producto, sin pérdidas, escritos también en el ERP hasta la 3.0.
            'src/views/productos/EditorDePrecios.jsx', 'src/views/productos/PreciosPorLaboratorio.jsx', 'src/data/precios.js',
            // Inventario inicial de una sucursal (2026-12-15). La pantalla web es
            // una página aparte ya compilada: `public/inventario-inicial.html`.
            'src/data/fichaProducto.js', 'src/utils/fichaDeProducto.js', 'tests/unit/fichaDeProducto.test.js',
            'src/data/inventarioInicial.js', 'src/data/inventarioInicialCola.js', 'src/data/inventarioInicialSrs.js',
            'src/utils/inventarioInicial.js', 'src/utils/conteoPorPresentacion.js', 'src/hooks/useCargaDeInventarioInicial.js', 'tests/unit/useCargaDeInventarioInicial.test.jsx', 'apps/mobile/componentes/inventarioInicial/SinCosto.js', 'src/hooks/useLotesDeLaHoja.js', 'src/utils/lotesDeLaHoja.js', 'tests/unit/lotesDeLaHoja.test.js', 'tests/unit/useLotesDeLaHoja.test.jsx', 'src/hooks/useSrsDeInventario.js', 'src/hooks/useProductosDeInventarioInicial.js',
            'tests/unit/inventarioInicial.test.js', 'tests/unit/inventarioInicialCola.test.js', 'tests/unit/conteoPorPresentacion.test.js', 'tests/unit/inventarioInicialSrs.test.js',
            'apps/mobile/app/inventario-inicial.js', 'apps/mobile/componentes/inventarioInicial/AntesDeCerrar.js', 'apps/mobile/componentes/inventarioInicial/CompletarProducto.js', 'apps/mobile/componentes/producto/ProductoNuevo.js',
            'supabase/functions/_shared/precios.ts', 'tests/unit/preciosReglas.test.js',
            // Revisión de factor (2026-10-15): lo que no cuadra en el tamaño de
            // una presentación y la existencia que dejó un cambio.
            'src/views/productos/TabPreciosPorRevisar.jsx',
            'supabase/functions/_shared/preciosDeCompra.ts', 'tests/unit/preciosDeCompra.test.js',
            'src/views/productos/TabRevisionFactor.jsx', 'src/data/revisionFactor.js',
            'src/views/LaboratoriosView.jsx',
            // Fotos de productos (2026-10-30): la cola para completar foto y principio activo.
            'src/views/FotosProductosView.jsx', 'src/data/fotosProductos.js',
            'src/views/fotosProductos/RevisarCompletados.jsx',   // revisar lo completado, una tarjeta por producto
            'src/utils/calidadDeFoto.js', 'src/plataforma/fotoDeProducto.js', 'src/utils/limpiarBorde.js', 'src/utils/fondoBlanco.js', 'src/utils/varita.js', // ¿sirve la foto? y encuadre del producto
            // 2026-11-10: la foto del catálogo sube con su copia chica (sin el render que cobra).
            'src/plataforma/fotoConMiniatura.js', 'scripts/miniaturas-catalogo.py',
            'src/utils/concentracion.js',   // nombre y concentración de un principio, escritos de una forma
            'src/data/productos.js', 'src/data/presentaciones.js', 'src/data/laboratorios.js',
            'src/data/srs.js',   // el registro sanitario (salió de 3 copias en pantallas, F3)
            'src/data/minmaxLabs.js',
            'src/data/familias.js',   // familias de productos, etapa A (2026-12-19)
            'src/data/preciosLaboratorio.js',   // precios por laboratorio (2026-12-19)
            'src/utils/presentacion.js', 'src/utils/unidadesInventario.js',
        ],
        tablas: ['products', 'products_changelog', 'products_sync_log', 'presentaciones', 'catalogo_revisiones',
                 // «Reportar error» de un producto desde la venta (ola de la venta, 12; 2026-12-12).
                 'producto_errores_reportados', 'producto_categoria_propuestas', 'principio_descripciones', 'dosis_reglas', 'dosis_producto', 'dosis_fichas', 'dosis_equivalencias',
                 'product_active_principles', 'product_categories', 'product_locations',
                 'product_precios', 'product_precios_changelog', 'product_precios_history',
                 'laboratorios', 'lab_locations', 'factores_sospechosos_avisados',
                 'producto_carga_tomas', 'producto_carga_log', 'producto_carga_revision', 'producto_foto_medida',
                 'precio_reglas', 'precio_cambios', 'precio_por_revisar', 'sistema_unico',
                 // Precios por laboratorio (2026-12-19).
                 'precios_config', 'precio_reglas_historial', 'precio_ajustes',
                 'producto_codigos', 'producto_ficha',
                 'presentacion_tipos', 'presentacion_tipo_erp', 'producto_presentaciones',
                 'lotes', 'lote_existencias', 'lote_kardex', 'lote_traslados', 'lote_existencias_calculadas', 'lote_bloqueos',
                 'inv_estado', 'inv_movimientos', 'inv_saldos', 'inv_diferencias', 'inv_cuadre',
                 // Precios impresos por lote (2026-12-25).
                 'lote_precios', 'lote_precio_conteos', 'lote_precio_movimientos', 'lote_precio_estado', 'lote_precio_fallas', 'lote_precio_tareas',
                 'inventario_inicial', 'inventario_inicial_equipo', 'inventario_inicial_lineas', 'inventario_inicial_costos', 'inventario_inicial_productos_nuevos',
                 'lector_remoto', 'lector_remoto_lecturas',
                 // Familias de productos, etapa A (2026-12-19): medicamento → familia → variante → empaque.
                 'familias_config', 'medicamentos', 'familias', 'familia_variantes', 'producto_familia',
                 'producto_reemplazo', 'familia_historial', 'familia_minmax', 'familia_propuesta_descartada'],
        edge: ['sync-products', 'notify-new-products-daily', 'recortar-foto-producto', 'precios-catalogo', 'ficha-producto', 'ocultar-presentaciones-repetidas', 'leer-fichas-productos', 'clasificar-categorias', 'describir-principios'],
        crons: ['precios-por-revisar-0820-sv', 'leer-fichas-nuevas-0245-sv', 
                // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                'refresh-product-last-sale-daily',
                'sync-products-10min', 'notify-new-products-daily', 'vacuum-products-hourly',
                'avisar-factores-sospechosos', 'empujar-precios-erp',
                'lotes-al-dia', 'lotes-cierre-del-dia', 'precio-sigue-al-lote', 'lotes-traslados',
                'inventario-propio-alimentar', 'inventario-propio-cierre', 'purgar-lectores-remotos-daily',
                // Familias, etapa B (2026-12-19): Mín/Máx de la familia en unidades base.
                'familias-recalcular-minmax'],
        docs: ['docs/PRODUCTOS-LA-PRESENTACION-Y-EL-FACTOR-2026-08-24.md'],
    },
    {
        id: 'inventario',
        nombre: 'Inventario, conteo y ventas perdidas',
        resumen: 'La existencia por sala: consulta, gestión de stock, ajustes, conteo cíclico a ciegas y el registro de lo que no se pudo vender.',
        modulos: ['inventario', 'gestion_stock', 'conteo_inventario', 'conteo_ver_sistema',
                  'conteo_inventario_descargar', 'conteo_inventario_ver_montos', 'conteo_inventario_eliminar', 'conteo_inventario_recontar',
                  'ventas_perdidas', 'ventas_perdidas_descargar'],
        rutas: ['/inventario', '/gestion-stock', '/conteo-inventario', '/conteo-inventario/:id', '/conteo-inventario/:id/revision',
                '/ventas-perdidas'],
        archivos: [
            'src/views/InventarioView.jsx', 'src/views/GestionStockView.jsx',
            'src/views/ConteoInventarioView.jsx', 'src/views/inventario/',
            'src/views/VentasPperdidasView.jsx',
            'src/components/inventario/',
            'src/data/inventory.js', 'src/data/inventarioTab.js', 'src/data/vencimientos.js', 'src/data/inventoryMovements.js',
            // La subida de la evidencia fotográfica: la usan el descargue por daño,
            // la devolución de un pedido y el envío por avería. Va acá porque el
            // depósito es `inventario-evidencia` y de acá salieron sus reglas.
            'src/data/evidencia.js',
            'src/data/conteoInventario.js', 'src/data/conteoPorZonas.js', 'src/data/conteoEnVivo.js', 'src/data/consultasExistencia.js', 'src/data/ventasPerdidas.js',
            'src/store/slices/conteoInventarioSlice.js',
            'src/utils/conteoInventarioPrint.js', 'src/utils/conteoPapel.js', 'src/utils/conteoPapelHtml.js', 'src/utils/revisionConteo.js',
            'src/hooks/useRevisionDeConteo.js',
        ],
        tablas: [
                 // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                 'conteo_inventario_costos',
                 'inventory', 'inventory_sync_huella', 'inventory_sync_log',
                 'conteos_inventario', 'conteo_inventario_items', 'conteo_zonas', 'conteo_zona_personas', 'conteo_anotaciones', 'conteo_motivos', 'producto_ubicaciones', 'sucursal_ubicaciones', 'conteo_inventario_item_history',
                 'ventas_perdidas', 'traslados_erp_linea', 'productos_sin_venta_avisados',
                 // Consultas de existencia (2026-10-29): una sala cuenta un producto a ciegas.
                 'consultas_existencia', 'consultas_existencia_salas',
                 // Varios productos en una sola solicitud (2026-11-30).
                 'consultas_existencia_grupos',
                 // El conteo que corrige la caja (2026-11-05): la cola de lo que se aplica.
                 'conteo_caja_movimiento',
                 // Quién mandó cada conteo a la caja, y el tope por minuto (2026-12-22).
                 'conteo_caja_autorizaciones', 'conteo_caja_config',
                 // La lectura de la caja que exige un inventario inicial (2026-12-24).
                 'conteo_caja_ubicacion_en_cero',
                 // Foto de la existencia lote por lote antes de aplicar un conteo (2026-12-01).
                 'respaldo_existencia'],
        edge: ['aplicar-movimiento-inventario', 'analyze-history', 'leer-traslados-erp', 'aplicar-conteo-caja',
               // La sala corrige lote/vencimiento directo (2026-11-16).
               'corregir-lote-inventario',
               // El inventario inicial comprueba la existencia antes de cargar (2026-12-24).
               'autorizar-conteo-inicial'],
        crons: ['refresh-inv-mv-2min', 'crear-conteos-ciclicos-mensual', 'vacuum-inventory-hourly',
                'leer-traslados-erp', 'conteo-caja-cada-minuto', 'avisar-conteos-sin-aprobar'],
        docs: ['docs/planes-cerrados/RETOMAR-AJUSTE-INVENTARIO-2026-08-06.md',
               'docs/FALTANTES-DE-CAJA-Y-DE-INVENTARIO-2026-08-27.md'],
    },
    {
        id: 'minmax',
        nombre: 'Min · Máx',
        resumen: 'El cálculo de mínimo y máximo por producto y sala: velocidad, clasificación ABC/XYZ, borradores, publicación y ajuste a mano.',
        modulos: ['minmax', 'minmax_tab_sucursal', 'minmax_tab_agotados',
                  'minmax_ver_costos', 'minmax_descargar'],
        rutas: ['/minmax'],
        archivos: [
            'src/views/MinMaxView.jsx', 'src/views/productos/TabMinMax.jsx', 'src/views/productos/MinMaxHistorico.jsx',
            // «Agotados»: lo que la sala no tiene y sí vende. Vive en esta área
            // y no en `inventario` por lo mismo que `inventory_daily` — lo que
            // mira es la entrada del cálculo, no la existencia de hoy.
            'src/views/productos/TabQuiebres.jsx',
            'src/views/productos/tabminmax/',
            'src/data/stockParams.js', 'src/data/minmaxRequests.js',
            'src/utils/edicionDeProducto.js',
            'src/hooks/useMinMaxData.js', 'src/utils/minmaxTabla.js', 'src/constants/minmax.js', 'src/utils/configMinMax.js', 'src/utils/csvMinMax.js',
        ],
        tablas: ['product_stock_params', 'product_stock_params_history', 'stock_config',
                 'minmax_change_requests', 'minmax_ignored', 'minmax_sync_log',
                 // La foto diaria de existencias. Vive acá y no en `inventario`
                 // porque su motivo de existir es el cálculo: sin saber qué días
                 // un producto estuvo en cero, la velocidad no puede distinguir
                 // «dejó de venderse» de «faltó», y esas dos piden lo contrario.
                 'inventory_daily',
                 // La cola del cambio de factor (2026-10-15): qué producto cambió de
                 // presentación y qué se le convirtió del historial y del MIN·MAX.
                 'cambios_de_factor'],
        edge: ['auto-calculate-minmax'],
        crons: ['auto-calculate-minmax-monthly', 'procesar-cambios-de-factor',
                'inventory-daily-snapshot', 'inventory-daily-particiones'],
        docs: ['docs/planes-cerrados/PLAN-FACTOR-Y-MINMAX-2026-08-13.md',
               'docs/planes-cerrados/PLAN-MINMAX-AJUSTE-A-MANO-2026-08-20.md',
               'docs/planes-cerrados/PLAN-MINMAX-Y-CANDADO-2026-07-29.md'],
    },

    // ═══ MOVIMIENTO DE PRODUCTO ═════════════════════════════════════════════
    {
        id: 'pedidos',
        nombre: 'Pedidos a sucursales',
        resumen: 'De la sugerencia al despacho: generar, confirmar, armar cajas, ruta de entrega, recepción firmada, diferencias y devolución.',
        modulos: ['pedidos', 'pedidos_tab_generar', 'pedidos_tab_historial', 'pedidos_tab_rutas',
                  'pedidos_tab_metricas', 'pedidos_tab_reglas', 'pedidos_descargar'],
        rutas: ['/pedidos'],
        archivos: [
            'src/views/PedidosView.jsx', 'src/views/pedidos/',
            'src/data/pedidos.js', 'src/data/devoluciones.js', 'src/data/diferencias.js', 'src/data/llegadaDePedido.js', 'src/data/rutas.js',
            'src/data/dispatchRules.js', 'src/data/recepcion.js', 'src/data/pasosDelPedido.js',
            'src/hooks/useResolverDiferencia.js', 'src/hooks/usePedidosData.js',
            'src/utils/tableroDePedidos.js', 'src/data/accionesDePedido.js', 'src/constants/pedidos.js',
            'src/utils/finalizarCajas.js', 'src/data/accionesDeBodega.js', 'src/utils/papelDePedido.js', 'src/utils/papelDePedidoHtml.js',
            'src/utils/armarRutaDeReparto.js', 'src/utils/logicaDeRutas.js', 'src/utils/reglasDeDespacho.js', 'src/utils/extrasDeRecepcion.js', 'src/utils/minmaxDesdePedido.js',
            'src/utils/rutasDeEntrega.js', 'src/data/rutasDeEntrega.js',
            'src/utils/pedidoPrint.js', 'src/utils/hojasRecepcion.js',
            'src/utils/routeOptimizer.js', 'src/utils/decisionDiferencia.js',
        ],
        tablas: [
                 // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                 'ruta_paradas_no_entregadas',
                 'pedidos', 'pedido_items', 'pedido_apoyo', 'pedido_devolucion', 'pedido_item_eventos',
                 'pedido_pausa_historial', 'pedido_recepcion_extras', 'pedido_recepcion_firmas',
                 'pedido_sucursal_status', 'pedido_traslado_erp', 'pedido_traslado_linea',
                 'pedidos_snapshots', 'dispatch_rules', 'reglas_despacho_pendientes', 'rutas', 'ruta_pedidos', 'ruta_locations',
                 'diferencia_opcion'],
        edge: ['trasladar-pedido-erp', 'devolver-pedido-erp', 'no-reenviar-pedido-erp', 'maps-proxy'],
        crons: [
                // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                'avisar-pedidos-sin-recibir',
                'continuar-traslados-pedido', 'reintentar-ingreso-pedido'],
        docs: ['docs/RESOLUCION-DIFERENCIAS-PEDIDOS.md',
               'docs/planes-cerrados/INCIDENTE-RECEPCION-2026-08-14.md',
               'docs/planes-cerrados/PRUEBA-TRASLADO-2026-08-11.md'],
    },
    {
        id: 'traslados',
        nombre: 'Traslados entre salas',
        resumen: 'El producto que se mueve fuera del pedido: la sala pide, otra confirma, y el envío al revés. Incluye el área de vencidos, la sala de respaldo y lo que no llegó en la bolsa.',
        modulos: ['traslados', 'dash_traslados'],
        rutas: ['/traslados'],
        archivos: [
            'src/utils/trasladoTexto.js',
            'src/views/TrasladosView.jsx', 'src/views/traslados/', 'src/utils/decisionTraslado.js',
            'src/data/traslados.js', 'src/data/envios.js', 'src/data/trasladoSwitch.js',
            'src/data/retiros.js', 'src/data/faltantes.js',
            // Las bolsas que viajan con la ruta de reparto (punto 6, 2026-11-12).
            'src/data/rutaBolsas.js', 'src/utils/bolsasDeRuta.js',
            'src/store/composicionTraslado.js',
        ],
        tablas: [
                 // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                 'retiro_firmas',
                 'envio_linea', 'traslado_interruptor', 'retiros', 'retiro_bultos', 'bolsa_faltante', 'ruta_bolsas', 'bolsa_en_sala_equivocada'],
        edge: ['aplicar-traslado-inventario', 'enviar-producto-erp', 'barrer-traslados-recibidos',
                'avisar-bultos-viejos'],
        crons: [
                // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                'avisar-faltantes-sin-resolver',
                'avisar-bolsas-entregadas-sin-recibir',
                'barrer-traslados-recibidos', 'continuar-envios', 'avisar-envios-sin-decidir',
                'avisar-traslados-por-respaldo-0805-sv', 'avisar-bultos-viejos-daily',
                // Contrapropuesta de lote por vencimiento corto (2026-11-05).
                'traslados-propuestas-al-dia',
                // Aviso al jefe a las 2 h sin aprobar (2026-12-10).
                'avisar-traslados-sin-aprobar-2h'],
        docs: ['docs/planes-cerrados/RETOMAR-TRASLADOS-2026-08-06.md',
               'docs/planes-cerrados/PLAN-SOLICITUD-A-VARIAS-SALAS-2026-08-20.md'],
    },

    // ═══ COMPRAS Y CONTABILIDAD ═════════════════════════════════════════════
    {
        id: 'compras',
        nombre: 'Compras y cuentas por pagar',
        resumen: 'Lo que entra por la puerta: la compra del sistema de origen, el documento que llega por correo, la carga a inventario, el proveedor y su plazo.',
        modulos: ['compras', 'compras_tab_facturas', 'compras_tab_productos', 'compras_ver_montos',
                  'cargar_compra', 'cuentas_por_pagar',
                  'proveedores', 'facturas_compra', 'facturas_compra_abrir', 'facturas_compra_descargar',
                  'facturas_compra_ver_montos', 'trazabilidad'],
        rutas: ['/compras', '/cuentas-por-pagar', '/cargar-compra', '/facturas-compra',
                '/proveedores', '/trazabilidad'],
        archivos: [
            'src/views/ComprasView.jsx', 'src/views/purchases/',
            'src/data/compras.js', 'src/data/cargarCompra.js', 'src/utils/codigoDeGeneracion.js', 'src/data/cuentasPorPagar.js',
            'src/data/facturasCompra.js', 'src/data/proveedores.js',
            'src/utils/deducibilidadPorRegla.js', 'src/utils/venceCorto.js', 'src/data/venceCorto.js',
            'src/components/forms/FormProveedorDetail.jsx', 'src/components/forms/FormPurchaseDteViewer.jsx',
            'src/components/forms/FormRegisterPayment.jsx',
            // El informe de trazabilidad de un lote (2026-12-02).
            'src/views/TrazabilidadView.jsx', 'src/data/trazabilidad.js',
            'src/utils/trazabilidad.js', 'src/utils/trazabilidadPapel.js', 'tests/unit/trazabilidad.test.js',
        ],
        tablas: ['purchase_receipts', 'purchase_receipt_items', 'purchase_sync_log',
                 'purchase_dte_documents', 'purchase_dte_claims', 'purchase_dte_processed_messages',
                 'purchase_dte_review_queue', 'purchase_claim_avisos', 'purchase_claim_lines',
                 'purchase_claim_rules', 'compra_documento_leido', 'compra_pago_aplicado',
                 'compra_pagos', 'compra_producto_alias', 'compra_renglon_pendiente', 'compra_renglon_particion', 'compra_carga', 'compra_registro', 'compra_regalia', 'compra_regalia_historial', 'compra_pausa', 'compra_por_llegar', 'compra_por_llegar_log',
                 'compra_documento_resuelto', 'compra_proveedor_no_va_a_bodega', 'producto_alta_portal', 'compra_renglon_erroneo', 'bodega_a_vencidos', 'compra_reparto', 'compra_pedido_vence', 'compra_documento_manual', 'compra_nota_credito_papel', 'compra_nota_credito_libro',
                 // Notas de crédito que el portal procesa solo (2026-12-10).
                 'compra_nota_auto',
                 // Lo que Bodega le entregó al proveedor antes de la nota (2026-12-11).
                 'compra_entrega_proveedor',
                 'proveedores', 'proveedores_categorias', 'proveedores_maestro', 'suppliers',
                 'email_sync_accounts', 'email_sync_log',
                 // La sesión del portal de Hacienda para traer compras sin JSON (2026-12-09).
                 'compras_mh_sesion'],
        edge: ['sync-erp-purchases', 'sync-purchase-emails', 'check-purchases-reconciliation',
               'scrape-erp-proveedores', 'backfill-proveedores-dte', 'export-purchase-dte-manifest',
               'export-purchase-dte-zip', 'analyze-document', 'leer-boleta', 'erp-csv-probe',
               // Trae de Hacienda el JSON de una compra que llegó sólo en PDF (2026-12-09).
               'traer-compra-de-hacienda'],
        crons: ['notas-credito-automaticas', 'sync-purchases-10min', 'compra-soltar-trabados', 'purge-compra-carga-simulada', 'sync-purchase-emails-daily', 'check-purchases-reconciliation-daily',
                'purchases-fastbackfill-semanal',
                'avisar-facturas-de-sala-0830-sv'],
        docs: ['docs/CONTABILIDAD.md',
               'docs/LECTURA-DE-COMPROBANTES-Y-RECETAS-2026-08-20.md'],
    },
    {
        id: 'fiscal',
        nombre: 'Libros fiscales y cierre de período',
        resumen: 'Lo que se le presenta a Hacienda: libro de consumidor, contribuyente, compras, anulados, percepción, retención, renta, corte Z y el cierre del mes.',
        modulos: ['libros_iva', 'libros_iva_tab_consumidor', 'libros_iva_tab_contribuyente',
                  'libros_iva_tab_compras', 'libros_iva_tab_anulados', 'libros_iva_tab_percepcion',
                  'libros_iva_tab_retencion', 'libros_iva_tab_renta', 'libros_iva_descargar',
                  'libros_iva_ver_montos', 'libro_compras_completo', 'libro_compras_completo_descargar',
                  'libro_compras_completo_ver_montos', 'corte_z', 'corte_z_descargar', 'corte_z_ver_montos', 'corte_z_ver_envio_mh',
                  'cierre_periodo', 'resumen_fiscal'],
        rutas: ['/libros-iva', '/libro-compras-completo', '/corte-z', '/cierre-periodo', '/resumen-fiscal'],
        archivos: [
            'src/utils/libroIva.js',
            'src/views/contabilidad/',
            'src/data/librosIva.js', 'src/data/paqueteLibrosIva.js', 'tests/unit/paqueteLibrosIva.test.js', 'src/data/libroComprasCompleto.js', 'src/data/cierrePeriodo.js',
            'src/data/resumenFiscal.js', 'src/data/corteZ.js',
            'src/utils/corteZPrint.js', 'src/utils/periodo.js', 'src/utils/f07Catalogos.js',
            'scripts/verificar-libros.mjs', 'scripts/corte-z-una-hoja.mjs',
        ],
        tablas: ['corte_z', 'periodos_fiscales', 'contabilidad_config'],
        edge: ['sync-corte-z', 'verificar-csv-libros'],
        crons: ['corte-z-mensual'],
        docs: ['docs/LIBROS-IVA-FORMATO-Y-HALLAZGOS-2026-08-01.md',
               'docs/planes-cerrados/BLOQUE-D-CIERRE-DE-PERIODO.md',
               'docs/CONTABILIDAD.md',
               'docs/ANEXOS-HACIENDA-2026-08-11.md'],
    },

    // ═══ REGULATORIO Y OPERACIÓN ════════════════════════════════════════════
    {
        id: 'bitacoras',
        nombre: 'Bitácoras reguladas (SRS)',
        resumen: 'Los libros que exige el Consejo: dispensación bajo receta, temperatura y humedad, limpieza, y el cierre de mes que firma el regente.',
        modulos: ['bitacoras', 'bitacoras_tab_libro', 'bitacoras_tab_cierre', 'bitacoras_cerrar_mes',
                  'bitacoras_configurar', 'bitacoras_descargar', 'dash_bitacoras',
                  'bitacoras_corregir_lote', 'bitacoras_confirmar_lote',
                  'dash_recetas_pendientes', 'bitacoras_tab_regencia',
                  // Cumplimiento sanitario (2026-11-11).
                  'cumplimiento', 'cumplimiento_tab_resumen', 'cumplimiento_tab_vencimientos',
                  'cumplimiento_tab_farmacovigilancia', 'cumplimiento_tab_vencidos', 'cumplimiento_tab_retiros',
                  'cumplimiento_tab_autoinspeccion', 'cumplimiento_tab_capacitacion', 'cumplimiento_tab_dependientes',
                  'cumplimiento_tab_datos_mercado'],
        rutas: ['/bitacoras', '/cumplimiento'],
        archivos: [
            'src/views/BitacorasView.jsx', 'src/views/bitacoras/',
            // El CSV del libro bajo receta, para el portal y la app.
            'src/utils/libroBajoReceta.js',
            'src/components/bitacoras/', 'src/components/srs/',
            'src/data/bitacoras.js',
            'src/utils/bitacoraPrint.js', 'src/utils/cierreDeBitacoras.js', 'src/utils/configuracionDeBitacoras.js',
            'src/utils/registroAntibioticos.js',
            // La asistencia del regente y sus dos papeles (2026-11-10).
            'src/data/regencia.js', 'src/utils/papelDeRegencia.js',
            // Cumplimiento sanitario: registros no diarios de la norma (2026-11-11).
            'src/views/CumplimientoView.jsx', 'src/views/cumplimiento/',
            'src/data/cumplimiento.js', 'src/utils/cumplimiento.js', 'src/utils/papelDeCumplimiento.js',
            // Datos de mercado de la SRS (2026-11-14).
            'src/data/datosMercadoSrs.js',
            // «Solicitar receta» desde la venta (ola de la venta, 9; 2026-12-12).
            'src/data/solicitudesReceta.js',
            // El emparejador que propone la pareja de cada producto (2026-11-14).
            'scripts/srs/', 'tests/unit/emparejarMercado.test.js',
        ],
        tablas: ['bitacora_areas', 'bitacora_cierres', 'bitacora_correcciones', 'bitacora_dispensaciones',
                 'bitacora_folios', 'bitacora_lecturas', 'bitacora_limpiezas', 'libro_lote_revisiones',
                 'bitacora_limpiezas_historial', 'antibioticos_aware', 'antibioticos_producto',
                 'recetas', 'receta_items', 'medicos', 'medico_telefonos', 'dispensacion_clases', 'antibioticos_lote_diario',
                 // «Solicitar receta» desde la venta (ola de la venta, 9; 2026-12-12).
                 'solicitudes_receta',
                 'regencia_visitas', 'cumplimiento_registros', 'inyeccion_libro', 'srs_mercado_productos'],
        edge: ['consultar-profesional-cssp', 'srs-proxy', 'avisar-bitacora-por-vencer', 'srs-datos-mercado'],
        crons: ['bitacora-dispensaciones-1min', 'cuadre-antibioticos-0700-sv', 'bitacora-dispensaciones-repaso-diario',
                'avisar-bitacora-por-vencer-30min', 'antibioticos-lote-foto-diaria', 'avisar-lotes-del-libro-0815-sv',
                'bitacora-anomalias-diario'],
        docs: ['docs/BITACORAS-SRS.md',
               'docs/planes-cerrados/AUDITORIA-BITACORAS-SRS-2026-08-25.md',
               'docs/planes-cerrados/AUDITORIA-LIBRO-BAJO-RECETA-2026-09-03.md',
               'docs/legal/procedimientos/'],
    },
    {
        id: 'impresion',
        nombre: 'Impresión en ticketera',
        resumen: 'El papel: la cola por sala, el agente que corre en la computadora de la caja, el vale, el comprobante y la hoja de prueba.',
        modulos: ['impresion'],
        rutas: ['/impresion'],
        archivos: [
            'src/views/ImpresionView.jsx',
            'src/components/impresion/',
            'src/data/impresion.js',
            'src/utils/ticketPrint.js', 'src/utils/logoTicket.js', 'src/utils/ticketCampos.js', 'src/utils/pruebaDeImpresion.js',
            'scripts/agente-impresion/', 'scripts/publicar-agente.mjs',
        ],
        tablas: ['cola_impresion', 'impresion_dispositivos'],
        edge: ['esperar-impresion'],
        crons: ['purgar-cola-impresion-diario', 'impresion-mantener-1min'],
        docs: ['docs/IMPRESION-EN-TICKETERA-2026-08-13.md'],
    },
    {
        id: 'sistema',
        nombre: 'Sistema, salud y auditoría general',
        resumen: 'Las pantallas de quien mantiene el portal: bitácora de acciones, salud de las sincronizaciones, objetos huérfanos, respaldos y pruebas de dispositivo.',
        modulos: ['auditview', 'sync_health', 'orphan_objects', 'ios_test', 'reportes_privados'],
        rutas: ['/reportes', '/auditoria-del-sistema', '/actualizacion-de-datos', '/objetos-huerfanos', '/prueba-ios', '/raw-test'],
        archivos: [
            'src/views/AuditView.jsx', 'src/views/SyncHealthView.jsx', 'src/views/OrphanObjectsView.jsx',
            'src/views/IOSTestView.jsx', 'src/views/RawTestView.jsx', 'src/views/NotFoundView.jsx',
            'src/views/ReportePrivadoView.jsx', 'src/views/ReportesPrivadosView.jsx', 'src/data/reportesPrivados.js',
            'src/data/audit.js', 'src/data/syncHealth.js', 'src/data/orphanObjects.js',
            'src/data/bannerPortal.js',
            'src/store/slices/auditSlice.js',
            'src/hooks/useSyncMonitor.js', 'src/hooks/useBannerPortal.js',
            'src/plataforma/cajaNegra.js',
            // 2026-11-03: la foto que no sube no frena el registro (incidente del 2-nov).
            // Lo que Salvi sabe, generado de los procesos del portal (2026-12-10).
            'supabase/functions/_shared/procesosDeSalvi.ts',
            'src/plataforma/archivosEnEspera.js', 'src/data/fotosEnEspera.js', 'src/hooks/useColasEnEspera.js', 'src/data/ingresosEnEspera.js',
            'src/components/forms/FormAuditDetail.jsx',
            'src/data/egreso.js', 'src/data/reporteDeErrores.js', 'src/utils/guardadosCortados.js', 'src/utils/errorDeRed.js',
            // 2026-12-21: las edge functions anotan sus fallas en errores_portal.
            'supabase/functions/_shared/errores.ts',
            // 2026-11-04: Saly, ayuda en pantalla.
            'src/components/saly/', 'src/utils/salyAyuda.js', 'src/data/salyAyuda.js',
        ],
        // Respaldo de permisos del sistema de origen antes del 1 de enero (2026-12-19).
        tablas: ['erp_permisos_respaldo', 'audit_logs', 'sync_log', 'sync_alert_log', 'backup_sync_log', 'orphan_objects_registry',
                 'security_config', 'export_log', 'reinicios_de_la_base',
                 // 2026-11-03: las fallas de servicio que ve el portal y sus avisos.
                 'fallas_de_servicio', 'avisos_de_servicio',
                 // 2026-11-04: Saly, ayuda en pantalla.
                 'saly_ayuda_registro', 'saly_ayuda_memoria',
                 // 2026-12-21: toda falla del portal y de las funciones, y a quién se le avisa.
                 'errores_portal', 'errores_destinatarios', 'errores_avisos'],
        edge: ['check-sync-health-alerts', 'backup-critical-tables', 'oss-proxy', 'saly-ai', 'saly-ayuda', 'respaldar-permisos-erp'],
        crons: [
                // Sin área hasta el 2026-10-21: la foto de producción tenía 57 días y no las veía.
                'check-sync-health-alerts-20min', 'backup-critical-tables-weekly', 'purge-sync-logs-daily',
                'purge-cron-history-daily', 'vigilar-reinicio-de-la-base', 'vigilar-servicios',
                // 2026-10-28: la vigilancia de seguridad (PENDIENTES 13).
                'seguridad-vigilancia-diaria',
                // 2026-11-10: el despachador de los crons que sólo encolan HTTP.
                'tick-minuto',
                // 2026-12-22: el de los trabajos de SQL corto.
                'tick-minuto-sql',
                // 2026-12-21: repaso de avisos de fallas. Apagado y nadie lo corre.
                'errores-avisar-pendientes'],
        docs: ['docs/SISTEMA-LA-BITACORA-LOS-RESPALDOS-Y-LA-SALUD-2026-08-24.md',
               'docs/SEGURIDAD-Y-ACCESO.md',
               'docs/INCIDENTE-CAIDA-2026-09-14.md',
               'docs/PLAN-MEMORIA-DE-LA-BASE-2026-11-10.md'],
    },
    {
        id: 'datos-personales',
        nombre: 'Protección de datos personales',
        resumen: 'El aviso de privacidad publicado, el registro de las solicitudes que una persona presenta sobre sus propios datos, y el formulario numerado que se imprime para la sala de ventas. Lo exige la Ley para la Proteccion de Datos Personales (DL 144).',
        modulos: ['datos_personales'],
        // `/privacidad` NO va acá aunque sea una dirección del sitio: no es una
        // ruta de React sino una reescritura de `vercel.json` a un HTML plano, y
        // `gate:rutas` compara esta lista contra las `<Route>` de App.jsx.
        rutas: ['/solicitudes-datos'],
        archivos: [
            'src/views/SolicitudesDatosView.jsx',
            'src/views/datos/',
            'src/data/solicitudesDatos.js',
            'src/generated/formularioDatos.js',
            'scripts/formulario-datos-js.mjs',
            'scripts/documento-legal-web.mjs',
            'scripts/documento-legal-pdf.mjs',
            'docs/legal/aviso-de-privacidad.html',
            'docs/legal/formulario-solicitud-datos.html',
            'docs/legal/acuerdo-de-nombramiento-delegado.html',
            'docs/legal/afiche-aviso-de-privacidad.html',
            'public/privacidad.html',
        ],
        // `consentimientos_cliente` vive acá y no en Puntos aunque la respuesta
        // se dé en `/mis-puntos`: es la evidencia del Art. 54, la lee el permiso
        // de este módulo, y lo que prueba no son los puntos sino que la persona
        // dijo que sí. La pantalla que pregunta es de otro dueño que la prueba.
        tablas: ['solicitudes_datos', 'solicitudes_datos_folios', 'consentimientos_cliente',
                 // La marca de «ya avisé» del plazo legal (2026-09-22). Vive
                 // acá y no en `plataforma` porque lo que prueba es que el
                 // plazo del Art. 20 se vigiló, no que el aviso se envió.
                 'solicitudes_datos_avisos',
                 // A quién se avisó una corrección (5 días hábiles) y el
                 // registro de incidentes del Art. 25 (2026-10-24).
                 'solicitudes_datos_terceros', 'incidentes_datos',
                 // Anonimización a pedido del titular (2026-10-26): el registro
                 // de cada una, las huellas para reconocer a quien vuelve, el
                 // resguardo cerrado y la bitácora de quién lo leyó.
                 'clientes_anonimizados', 'clientes_anonimizados_huellas',
                 'clientes_resguardo', 'clientes_resguardo_lecturas'],
        // La pagina publica no tiene edge function ni cron: es HTML plano
        // servido por una reescritura de `vercel.json`. Que no dependa de nada
        // es justo lo que la hace confiable — un documento que promete estar
        // disponible no puede caerse con el portal.
        // `anonimizar-cliente` (2026-10-26) borra los archivos de una ficha
        // anonimizada: el efecto es el derecho de cancelación, no la app.
        edge: ['anonimizar-cliente'],
        // Las 72 horas del Art. 25 (2026-10-24).
        crons: ['avisar-incidentes-datos'],
        docs: ['docs/legal/procedimientos/BORRADOR-D-solicitudes-de-datos-personales.md'],
    },
];

// ── Índice invertido: prefijo de archivo → id de área ────────────────────────
// Se construye una vez y se consulta por longitud de prefijo descendente, para
// que el más específico gane sin depender del orden en que se escribieron.
const PREFIJOS = AREAS
    .flatMap(a => a.archivos.map(p => ({ prefijo: p, area: a.id })))
    .sort((x, y) => y.prefijo.length - x.prefijo.length);

export function areaDeArchivo(ruta) {
    const r = ruta.replace(/^\.\//, '');
    for (const { prefijo, area } of PREFIJOS) {
        if (prefijo.endsWith('/') ? r.startsWith(prefijo) : r === prefijo) return area;
    }
    return null;
}

export const PORAREA = Object.fromEntries(AREAS.map(a => [a.id, a]));
