// Las listas de `porcionesDiferidas.js` tienen que coincidir con la porción
// real: una acción que falte allá quedaría `undefined` en el store.
import { describe, it, expect, vi } from 'vitest';
import { SOLICITUDES, PLANILLA, PLAN_VACACIONES, CONTEO_INVENTARIO, PRACTICANTES, PERSONAL, SUCURSALES, SISTEMA, porcionDiferida, precargarPorciones } from '@nucleo/store/porcionesDiferidas';
import { createPayrollSlice } from '@nucleo/store/slices/payrollSlice';
import { createVacationPlanSlice } from '@nucleo/store/slices/vacationPlanSlice';
import { createConteoInventarioSlice } from '@nucleo/store/slices/conteoInventarioSlice';
import { createPracticantesSlice } from '@nucleo/store/slices/practicantesSlice';
import { createRequestsSlice } from '@nucleo/store/slices/requestsAcciones';
import { createEmployeeSlice } from '@nucleo/store/slices/employeeSlice';
import { createBranchSlice } from '@nucleo/store/slices/branchSlice';
import { createSystemSlice } from '@nucleo/store/slices/systemSlice';
import { createEmployeeArranque } from '@nucleo/store/slices/employeeArranque';
import { createBranchArranque } from '@nucleo/store/slices/branchArranque';
import { createSystemArranque } from '@nucleo/store/slices/systemArranque';
import { bajarPorcion } from '../../src/plataforma/porciones';
import { esFalloDeFondo } from '../../src/plataforma/piezaDiferida';

const partes = (porcion) => {
  const estado = {}; const acciones = [];
  for (const [k, v] of Object.entries(porcion)) (typeof v === 'function' ? acciones.push(k) : (estado[k] = v));
  return { estado, acciones: acciones.sort() };
};

describe.each([
  ['planilla', PLANILLA, createPayrollSlice],
  ['plan de vacaciones', PLAN_VACACIONES, createVacationPlanSlice],
  ['conteo de inventario', CONTEO_INVENTARIO, createConteoInventarioSlice],
  ['practicantes', PRACTICANTES, createPracticantesSlice],
  ['solicitudes', SOLICITUDES, createRequestsSlice],
])('porción diferida: %s', (_, declarada, crear) => {
  const real = partes(crear(() => {}, () => ({})));
  it('declara las mismas acciones que la porción real', () => {
    expect([...declarada.acciones, ...(declarada.internas ?? [])].sort()).toEqual(real.acciones);
  });
  it('nace con el mismo estado inicial', () => {
    expect(declarada.estado).toEqual(real.estado);
  });
});

describe('porcionDiferida', () => {
  it('carga la porción real una sola vez y le pasa la llamada', async () => {
    let cargas = 0;
    const crear = () => ({ sumar: async (a, b) => a + b, doble: async (x) => x * 2 });
    const porcion = porcionDiferida(async () => { cargas += 1; return crear; }, { n: 0 }, ['sumar', 'doble'])(() => {}, () => ({}));
    expect(porcion.n).toBe(0);
    expect(await porcion.sumar(2, 3)).toBe(5);
    expect(await porcion.doble(4)).toBe(8);
    expect(cargas).toBe(1);
  });
  it('instala las internas en el store al cargar', async () => {
    let estado = {};
    const set = (parcial) => { estado = { ...estado, ...parcial }; };
    const crear = (_s, get) => ({ _ayuda: (x) => x + 1, usar: async (x) => get()._ayuda(x) });
    const porcion = porcionDiferida(async () => crear, {}, ['usar'], ['_ayuda'])(set, () => estado);
    expect(await porcion.usar(1)).toBe(2);
    expect(typeof estado._ayuda).toBe('function');
  });
  it('si la carga falla, la próxima llamada vuelve a intentar', async () => {
    let intento = 0;
    const porcion = porcionDiferida(async () => {
      intento += 1;
      if (intento === 1) throw new Error('sin red');
      return () => ({ uno: async () => 1 });
    }, {}, ['uno'])(() => {}, () => ({}));
    await expect(porcion.uno()).rejects.toThrow('sin red');
    expect(await porcion.uno()).toBe(1);
  });
});

// Las tres que se parten en dos: lo de abrir el portal y lo de guardar.
describe.each([
  ['personal', PERSONAL, createEmployeeSlice, createEmployeeArranque],
  ['sucursales', SUCURSALES, createBranchSlice, createBranchArranque],
  ['sistema', SISTEMA, createSystemSlice, createSystemArranque],
])('porción partida: %s', (_, declarada, crear, crearArranque) => {
  const nada = [() => {}, () => ({})];
  const arranque = crearArranque(...nada);
  const todo = crear(...nada);
  it('entre las dos listas están todas las acciones, sin repetir', () => {
    expect([...Object.keys(arranque), ...declarada.acciones].sort()).toEqual(Object.keys(todo).sort());
  });
  it('lo que se baja aparte es async: quien lo llama no nota la espera', () => {
    const suelta = declarada.acciones.filter((n) => todo[n].constructor.name !== 'AsyncFunction');
    expect(suelta).toEqual([]);
  });
});

describe('lo de guardar', () => {
  it('se baja solo al terminar de abrir, sin que nadie toque nada, y un fallo no lanza', async () => {
    let cargas = 0;
    porcionDiferida(async () => { cargas += 1; return () => ({ a: async () => 1 }); }, {}, ['a'], [], { deUnaVez: true })(() => {}, () => ({}));
    porcionDiferida(async () => { cargas += 1; throw new Error('sin red'); }, {}, ['b'], [], { deUnaVez: true })(() => {}, () => ({}));
    await expect(precargarPorciones()).resolves.toBeTruthy();
    expect(cargas).toBe(2);
  });
  it('sin señal: falla sin pedir que se actualice, y al reintentar sale a la red con otra dirección', async () => {
    const error = new TypeError(`Failed to fetch dynamically imported module: ${location.origin}/assets/employeeSlice-abc.js`);
    const pedidas = [];
    const bajar = bajarPorcion(async () => { throw error; }, 'crear', { otraVez: async (u) => { pedidas.push(u); return { crear: () => 7 }; } });
    await expect(bajar()).rejects.toThrow('Failed to fetch');
    expect(esFalloDeFondo(error)).toBe(true);
    expect((await bajar())()).toBe(7);
    expect(pedidas).toEqual([`${location.origin}/assets/employeeSlice-abc.js?r=1`]);
  });
  it('con señal y sin llegar la segunda vez: dice que actualice, no que falta internet', async () => {
    const marca = document.head.appendChild(document.createElement('meta'));
    marca.name = 'portal-build'; marca.content = 'esta';
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ v: '1', e: 'esta' }) }));
    const cae = async () => { throw new TypeError(`Failed to fetch dynamically imported module: ${location.origin}/assets/x.js`); };
    const bajar = bajarPorcion(cae, 'crear', { otraVez: cae });
    await expect(bajar()).rejects.toThrow('Failed to fetch');
    await expect(bajar()).rejects.toMatchObject({ userFacing: true, message: 'El portal no terminó de cargar. Actualiza la página e intenta de nuevo.' });
    vi.unstubAllGlobals(); marca.remove();
  });
});
