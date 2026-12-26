// src/store/staffStore.js
import { create } from 'zustand';
import { createAuditSlice } from './slices/auditSlice';
import { createBranchArranque } from './slices/branchArranque';
import { createEmployeeArranque } from './slices/employeeArranque';
import { createSystemArranque } from './slices/systemArranque';
import { createNotificationsSlice } from './slices/notificationsSlice';
import { porcionDiferida, SOLICITUDES, PLANILLA, PLAN_VACACIONES, CONTEO_INVENTARIO, PRACTICANTES, PERSONAL, SUCURSALES, SISTEMA, precargarPorciones } from './porcionesDiferidas';
import { bajarPorcion } from '@plataforma/porciones';
import { registrarNombresElegidos } from '../utils/nameUtils';

export const useStaffStore = create((...args) => ({
  ...createAuditSlice(...args),
  // Sucursales, personal y sistema: lo de abrir el portal va aquí; lo de guardar
  // se baja solo después de abrir (ver porcionesDiferidas.js).
  ...createBranchArranque(...args),
  ...porcionDiferida(bajarPorcion(() => import('./slices/branchSlice'), 'createBranchSlice'), SUCURSALES.estado, SUCURSALES.acciones, [], { deUnaVez: true })(...args),
  ...createEmployeeArranque(...args),
  ...porcionDiferida(bajarPorcion(() => import('./slices/employeeSlice'), 'createEmployeeSlice'), PERSONAL.estado, PERSONAL.acciones, [], { deUnaVez: true })(...args),
  ...createSystemArranque(...args),
  ...porcionDiferida(bajarPorcion(() => import('./slices/systemSlice'), 'createSystemSlice'), SISTEMA.estado, SISTEMA.acciones, [], { deUnaVez: true })(...args),
  // Se baja al primer uso: ver porcionesDiferidas.js.
  ...porcionDiferida(bajarPorcion(() => import('./slices/requestsAcciones'), 'createRequestsSlice'), SOLICITUDES.estado, SOLICITUDES.acciones, SOLICITUDES.internas, { lecturas: SOLICITUDES.lecturas })(...args),
  // Se baja al primer uso: ver porcionesDiferidas.js.
  ...porcionDiferida(bajarPorcion(() => import('./slices/vacationPlanSlice'), 'createVacationPlanSlice'), PLAN_VACACIONES.estado, PLAN_VACACIONES.acciones, [], { lecturas: PLAN_VACACIONES.lecturas })(...args),
  // Se baja al primer uso: ver porcionesDiferidas.js.
  ...porcionDiferida(bajarPorcion(() => import('./slices/payrollSlice'), 'createPayrollSlice'), PLANILLA.estado, PLANILLA.acciones, [], { lecturas: PLANILLA.lecturas })(...args),
  ...createNotificationsSlice(...args),
  // Se baja al primer uso: ver porcionesDiferidas.js.
  ...porcionDiferida(bajarPorcion(() => import('./slices/practicantesSlice'), 'createPracticantesSlice'), PRACTICANTES.estado, PRACTICANTES.acciones, [], { lecturas: PRACTICANTES.lecturas })(...args),
  // Se baja al primer uso: ver porcionesDiferidas.js.
  ...porcionDiferida(bajarPorcion(() => import('./slices/conteoInventarioSlice'), 'createConteoInventarioSlice'), CONTEO_INVENTARIO.estado, CONTEO_INVENTARIO.acciones, [], { lecturas: CONTEO_INVENTARIO.lecturas })(...args),
}));

// El nombre que cada persona eligió para el portal se registra en cuanto cambia
// la lista: así lo usa cualquier pantalla que pinte un `id` o un nombre, sin
// que cada consulta tenga que traer las columnas (ver `nameUtils`). Corre
// dentro del `set`, antes de que React vuelva a pintar.
registrarNombresElegidos(useStaffStore.getState().employees);
useStaffStore.subscribe((state, prev) => {
  if (state.employees !== prev.employees) registrarNombresElegidos(state.employees);
});

// Ya abierto, se baja lo que hace falta para guardar. Los tres segundos son para
// no competir con lo que la primera pantalla todavía está pidiendo.
const dejarDePrecargar = useStaffStore.subscribe((state) => {
  if (state.bootStatus !== 'ready') return;
  dejarDePrecargar();
  setTimeout(precargarPorciones, 3000);
});
