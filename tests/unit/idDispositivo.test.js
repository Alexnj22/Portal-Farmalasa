// El identificador del teléfono (2026-12-21): con él un teléfono conocido entra
// sin código, así que no se puede adivinar ni cambiar solo.
import { beforeEach, expect, it, vi } from 'vitest';

let guardado = null;
let seLee = true;
const escribir = vi.fn(async (_k, v) => { guardado = v; });
const generar = vi.fn();
vi.mock('expo-secure-store', () => ({}));
vi.mock('../../apps/clientes/node_modules/expo-secure-store', () => ({
  getItemAsync: async () => { if (!seLee) throw new Error('llavero cerrado'); return guardado; },
  setItemAsync: (...a) => escribir(...a),
}));
vi.mock('../../apps/clientes/lib/idSeguro', () => ({ idSeguroCorto: () => generar() }));
const pedir = async () => { vi.resetModules(); return (await import('../../apps/clientes/lib/dispositivo')).idDispositivo(); };

beforeEach(() => { guardado = null; seLee = true; escribir.mockClear(); generar.mockReset().mockReturnValue('29c8cc7c144944d795560a1a7ce14db4'); });

it('el ya guardado se conserva', async () => {
  guardado = '66itf18435sf0gvcbl01bzdg';
  expect(await pedir()).toBe('66itf18435sf0gvcbl01bzdg');
  expect(generar).not.toHaveBeenCalled();
  expect(escribir).not.toHaveBeenCalled();
});
it('el nuevo sale del generador seguro, se guarda y lo acepta el servidor', async () => {
  const v = await pedir();
  expect(v).toMatch(/^[a-z0-9]{16,64}$/);
  expect(await pedir()).toBe(v);
  expect(generar).toHaveBeenCalledTimes(1);
});
it('si no se pudo leer, no escribe encima del que haya', async () => {
  seLee = false;
  await pedir();
  expect(escribir).not.toHaveBeenCalled();
});
it('sin generador no inventa uno', async () => {
  generar.mockImplementation(() => { throw new Error('no está'); });
  expect(await pedir()).toBeNull();
});
