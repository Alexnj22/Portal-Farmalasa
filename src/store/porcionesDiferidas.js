// Las porciones del store que sólo usan pantallas de su módulo se bajan al
// PRIMER USO, no en el arranque (2026-11-06, gate:bundle).
//
// El store vive en el chunk de entrada, que todos descargan después de cada
// despliegue. Planilla, plan de vacaciones, conteo de inventario y
// practicantes eran ~35 kB de fuente que viajaban ahí para quien nunca abre
// esas pantallas. Acá queda su estado inicial y una acción de reemplazo por
// cada una: la primera llamada importa la porción real y le pasa la llamada.
// Todas sus acciones son `async`, así que quien las llama no nota la
// diferencia (un `await` de más la primera vez).
//
// Las listas se escriben a mano, y `tests/unit/porcionesDiferidas.test.js` las
// compara con la porción real: agregar una acción allá sin agregarla acá
// pone ese test en rojo, en vez de dejar `undefined` en el store.

// `internas`: ayudantes síncronos que las acciones llaman por `get()` (no las
// pantallas). Se instalan en el store al cargar la porción, antes de que corra
// la primera acción que los necesita.
//
// `deUnaVez`: las que sirven para GUARDAR no esperan al primer uso. Se bajan
// solas en cuanto el portal terminó de abrir (`precargarPorciones`), porque si
// la descarga falla al tocar «Guardar» —sin señal, o una pestaña de antes de
// una publicación— la persona ya no tiene cómo guardar lo que escribió.
//
// `lecturas`: { acción: clave de su error }. Las que una pantalla llama al
// abrir y no lanzan. Si la porción no se descarga, el error queda en esa clave:
// sin eso la lista vacía decía «no hay nada» (2026-12-26).
const deUnaVez = [];
export const precargarPorciones = () => Promise.all(deUnaVez.map((obtener) => obtener().catch(() => null)));

export function porcionDiferida(cargar, estado, acciones, internas = [], opciones = {}) {
  return (set, get, api) => {
    let real = null;
    const obtener = () => {
      if (!real) {
        real = cargar()
          .then((crear) => {
            const porcion = crear(set, get, api);
            if (internas.length) set(Object.fromEntries(internas.map((k) => [k, porcion[k]])));
            return porcion;
          })
          .catch((err) => { real = null; throw err; });  // reintentar, no quedar roto
      }
      return real;
    };
    if (opciones.deUnaVez) deUnaVez.push(obtener);
    const lecturas = opciones.lecturas ?? {};
    const porcion = { ...Object.fromEntries(Object.values(lecturas).map((k) => [k, null])), ...estado };
    const leer = (nombre, clave) => async (...args) => {
      let bajada;
      try { bajada = await obtener(); } catch (err) {
        console.error(`${nombre}: no se descargó`, err);
        set({ [clave]: err });
        return [];
      }
      if (get()[clave]) set({ [clave]: null });
      return bajada[nombre](...args);
    };
    for (const nombre of acciones) {
      // `bajar`: para quien escribe algo ANTES de llamarla y no puede quedarse a
      // medias si la descarga falla (aprobar una solicitud y anotar el evento).
      porcion[nombre] = Object.assign(lecturas[nombre]
        ? leer(nombre, lecturas[nombre])
        : async (...args) => (await obtener())[nombre](...args), { bajar: obtener });
    }
    return porcion;
  };
}

export const PLANILLA = {
  lecturas: { fetchPayrollPeriods: 'payrollError', fetchPayrollEntries: 'payrollEntriesError' },
  estado: { payrollPeriods: [], activePayrollPeriod: null, payrollEntries: [], payrollEntriesPeriodId: null, generandoPlanillaDe: null, isLoadingPayroll: false },
  acciones: [
    'fetchPayrollPeriods', 'createPayrollPeriod', 'updatePayrollPeriodStatus', 'fetchPayrollEntries',
    'generatePayrollEntries', 'fetchOvertimeBankBalance', 'redeemOvertimeBank', 'updatePayrollEntry',
  ],
};

export const PLAN_VACACIONES = {
  lecturas: { fetchVacationHeaders: 'vacationHeadersError', fetchVacationPlans: 'vacationError', fetchVacationChangeRequests: 'vacationChangesError' },
  estado: { vacationPlans: [], isLoadingVacationPlans: false, vacationHeaders: [], isGeneratingPlan: false, vacationChangeRequests: [] },
  acciones: [
    'fetchVacationHeaders', 'updateHeaderStatus', 'preApprovePlan', 'generateAIPlan',
    'fetchVacationChangeRequests', 'processChangeRequest', 'fetchVacationPlans', 'createVacationPlan',
    'updateVacationPlan', 'updateVacationPlanStatus', 'deleteVacationPlan',
  ],
};

export const CONTEO_INVENTARIO = {
  lecturas: { fetchConteosInventario: 'conteosInventarioError' },
  estado: { conteosInventario: [], conteosInventarioLoading: false, conteosInventarioError: null },
  acciones: [
    'fetchConteosInventario', 'crearConteoInventario', 'eliminarConteoInventario', 'previewMuestraCiclica',
    'fetchConteoDetalle', 'fetchConteoLaboratorios', 'fetchConteoResumen',
    'sincronizarConteoEnVivo', 'fetchConteoProductItems', 'fetchConteoItemsForProducts', 'fetchConteoPendientesAlFinalizar', 'cerrarProductoConteo', 'conteoRecuentoLotesNuevos', 'reabrirProductoRecuento', 'cerrarProductoRecuento',
    'editarLoteConteoItem', 'guardarConteoItem', 'recontarConteoItem', 'fetchConteoItemHistory',
    'agregarProductoManualConteo', 'finalizarConteoInventario', 'aprobarConteoInventario', 'fetchConteoCaja',
    'fetchConteoCajaPlan', 'fetchConteoCajaResumen', 'autorizarConteoCaja', 'autorizarPrimeroDelInicial', 'confirmarPrimeroDelInicial', 'compararInicialConCaja', 'seguirInicialConCaja', 'descartarConteoCaja', 'revertirConteoCaja', 'fetchReguladosSinLote', 'reintentarConteoCaja', 'marcarAjusteErp',
    'fetchTodosLosItemsConteo', 'anotarLotesRealesConteo', 'anotarLoteEnLineaConteo',
    'fetchConteoPagina', 'fetchLotesConocidosDelProducto',
  ],
};

export const PRACTICANTES = {
  lecturas: { fetchPracticantes: 'practicantesError' },
  estado: { practicantes: [], practicantesLoading: false, practicantesError: null },
  acciones: [
    'fetchPracticantes', 'createPracticante', 'updatePracticante', 'guardarPasantiaDeFicha',
    'deletePracticante',
  ],
};

export const SOLICITUDES = {
  lecturas: { fetchRequests: 'requestsError' },
  estado: { requests: [], isLoadingRequests: false, personasDeSolicitudes: {} },
  acciones: [
    'resolverPersonasDeSolicitudes', 'fetchRequests', 'createRequest', '_aprobarFacturacion',
    '_aprobarCaja', '_decidirIngreso', '_decidirDistribucion', '_aprobarInventario',
    '_runFinalApproval', '_cerrarCambioDeTurno', 'approveRequest', '_solicitudParaDecidir', 'rejectRequest',
    'approvePeerRequest', 'rejectPeerRequest', 'cancelRequest',
  ],
  internas: ['_decisionesDeAbono', '_avisoDeCaja'],
};

// Personal, sucursales y sistema (2026-12-25): su estado y lo que hace falta
// para abrir el portal van en el arranque (`*Arranque.js`); guardar una ficha,
// una sucursal, un aviso o un turno se baja solo, ya abierto el portal.
export const PERSONAL = {
  estado: {},
  acciones: [
    'uploadEmployeeFile', 'uploadEmployeeDocuments', 'uploadFileToStorage', 'addEmployee',
    'updateEmployee', 'rehireEmployee', 'vacationRecallEmployee', 'deleteEmployee', 'ponerMarcaAsistencia',
    'marcarPropietario',
  ],
};

export const SUCURSALES = {
  estado: {},
  acciones: [
    'addBranch', 'updateBranch', 'asignarJefaturaDeSucursal', 'deleteBranch', 'registerKioskDevice',
    'revokeKioskDevice', 'getBranchKiosks', 'getBranchHistory', 'registerBranchExpense',
  ],
};

export const SISTEMA = {
  estado: {},
  acciones: [
    'registerEmployeeEvent', 'cancelEmployeeEvent', 'terminarLactancia', 'editEmployeeEvent', 'addRole',
    'updateRole', 'deleteRole', 'createAnnouncement', 'updateAnnouncement', 'deleteAnnouncement',
    'archiveAnnouncement', 'addShift', 'deleteShift', 'updateShift', 'archiveShift', 'unarchiveShift',
    'addHoliday', 'updateHoliday', 'deleteHoliday', 'fetchWeekRosters', 'guardarDiaDeHorario',
    'publishWeekRosters', 'traerEventoAlHistorial', 'addDocumentToEvent',
  ],
};
