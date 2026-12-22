// Las condiciones de la compra sin cuenta se aceptan una vez por teléfono
// (2026-12-22) y vuelven a salir cuando el servidor publica otra versión.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';

const guardado = new Map();
let falla = false;
// La app tiene sus propios paquetes: se simula el suyo, no el de la raíz.
vi.mock('expo-secure-store', () => ({}));
vi.mock('../../apps/clientes/node_modules/expo-secure-store', () => ({
  getItemAsync: async (k) => { if (falla) throw new Error('llavero'); return guardado.get(k) ?? null; },
  setItemAsync: async (k, v) => { if (falla) throw new Error('llavero'); guardado.set(k, v); },
}));
const { CLAVE_CONDICIONES, recordarAceptadas, yaAcepto } = await import('../../apps/clientes/lib/condicionesInvitado');
const leer = (r) => readFileSync(resolve(process.cwd(), 'apps/clientes', r), 'utf8');

beforeEach(() => { guardado.clear(); falla = false; });

it('la primera vez se enseñan; aceptadas, ya no', async () => {
  expect(await yaAcepto('inv-1')).toBe(false);
  await recordarAceptadas('inv-1');
  expect(await yaAcepto('inv-1')).toBe(true);
});

it('con otra versión, o sin versión, se enseñan de nuevo', async () => {
  await recordarAceptadas('inv-1');
  expect(await yaAcepto('inv-2')).toBe(false);
  expect(await yaAcepto(undefined)).toBe(false);
});

it('si el teléfono no deja leer ni guardar, no se rompe la compra: se enseñan', async () => {
  falla = true;
  await expect(recordarAceptadas('inv-1')).resolves.toBeUndefined();
  expect(await yaAcepto('inv-1')).toBe(false);
});

it('la clave no es la de las reservas con cuenta, y nadie la borra', () => {
  for (const r of ['app/(tabs)/carrito/index.js', 'componentes/ReservarHoja.js']) expect(leer(r)).not.toContain(CLAVE_CONDICIONES);
  expect(leer('lib/condicionesInvitado.js')).not.toContain('deleteItemAsync');
});
