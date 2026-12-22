import { describe, expect, it } from 'vitest';
import { DISTRITOS, buscarDistritos } from '../../apps/clientes/lib/distritos.js';

describe('elegir el distrito en el registro', () => {
  it('están los 262, sin repetir ninguno', () => {
    expect(DISTRITOS).toHaveLength(262);
    expect(new Set(DISTRITOS.map((x) => x.id)).size).toBe(262);
  });
  it('se encuentra sin tildes ni mayúsculas, y primero el que empieza así', () => {
    expect(buscarDistritos('MEJICANOS')[0]).toMatchObject({ nombre: 'Mejicanos', donde: 'San Salvador Centro, San Salvador', departamento: '06', municipio: '23', distrito: '08' });
    expect(buscarDistritos('metapan')[0].nombre).toBe('Metapán');
    expect(buscarDistritos('santa ana')[0].nombre).toBe('Santa Ana');
  });
  it('por municipio también, y lo que no existe da vacío', () => {
    expect(buscarDistritos('sonsonate oeste').map((x) => x.nombre)).toContain('Acajutla');
    expect(buscarDistritos('xyzw')).toEqual([]);
  });
});
