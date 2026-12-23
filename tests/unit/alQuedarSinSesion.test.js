// Al quedar sin sesión se limpia lo que esa cuenta dejó en memoria, esté la
// persona en la pantalla que esté (2026-12-22): hay pantallas que se ven sin
// sesión, y antes sólo limpiaba la navegación.
import { beforeEach, expect, it, vi } from 'vitest';

const oyentes = [];
let estado = { token: null, lista: false };
const poner = (s) => { const antes = estado; estado = { ...estado, ...s }; oyentes.forEach((f) => f(estado, antes)); };
const borrarDelWidget = vi.fn();
vi.mock('../../apps/clientes/lib/sesion', () => ({ useSesion: { getState: () => estado, subscribe: (f) => { oyentes.push(f); } } }));
vi.mock('../../apps/clientes/lib/widget', () => ({ borrarDelWidget: () => borrarDelWidget(), publicarEnWidget: () => {} }));
vi.mock('../../apps/clientes/lib/sinConexion', () => ({ copiaParaEmpezar: async () => null }));
vi.mock('../../apps/clientes/lib/prueba', () => ({ useModoPrueba: { getState: () => ({ reconocer: () => {} }) } }));
vi.mock('../../apps/clientes/lib/entradaGuardada', () => ({ recordarNombreDeEntrada: () => {} }));
vi.mock('../../apps/clientes/lib/api', () => ({ llamar: async () => ({ ok: true }) }));
vi.mock('../../apps/clientes/lib/exclusiva', () => ({ datosDePrueba: () => ({}) }));

const { useCuenta } = await import('../../apps/clientes/lib/cuenta');
const { useOfertas } = await import('../../apps/clientes/lib/ofertas');

beforeEach(() => {
  estado = { token: 'a', lista: true };
  useCuenta.setState({ resumen: { nombre: 'ZZQA' } });
  useOfertas.setState({ datos: { ok: true } });
  borrarDelWidget.mockClear();
});

it('al vencer o cerrar la sesión no queda ni el resumen, ni las ofertas, ni el widget', () => {
  poner({ token: null });
  expect(useCuenta.getState().resumen).toBeNull();
  expect(useOfertas.getState().datos).toBeNull();
  expect(borrarDelWidget).toHaveBeenCalledTimes(1);
});
it('otro cambio de la sesión no borra nada', () => {
  poner({ alcance: 'codigo' });
  expect(useCuenta.getState().resumen).toEqual({ nombre: 'ZZQA' });
  expect(useOfertas.getState().datos).toEqual({ ok: true });
});
it('al abrir la app sin sesión se borra el widget: pudo morir en medio del cierre', () => {
  estado = { token: null, lista: false };
  poner({ lista: true });
  expect(borrarDelWidget).toHaveBeenCalledTimes(1);
  expect(useCuenta.getState().resumen).toBeNull();
});
it('al abrir la app con sesión no se borra nada', () => {
  estado = { token: null, lista: false };
  poner({ token: 'a', lista: true });
  expect(borrarDelWidget).not.toHaveBeenCalled();
});
