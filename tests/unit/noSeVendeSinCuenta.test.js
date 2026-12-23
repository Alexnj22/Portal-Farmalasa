import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ token: null }));
vi.mock('../../apps/clientes/lib/sesion.js', () => ({ useSesion: { getState: () => ({ token: h.token }) } }));
vi.mock('../../apps/clientes/lib/prueba.js', () => ({ useModoPrueba: { getState: () => ({}) } }));

import { pideRegistro, precioFinal, presentacionInicial, textoSinPrecio } from '../../apps/clientes/lib/precioTuyo.js';

const caja = { factor: 30, precio: 12, precio_vip: 10, precio_publico: null };
const unidad = { factor: 1, precio: 0.5, precio_vip: 0.4, precio_publico: 0.45 };

describe('lo que no se vende sin cuenta', () => {
  beforeEach(() => { h.token = null; });
  it('sólo con precio null: un servidor que no manda el campo no bloquea nada', () => {
    expect(pideRegistro(caja)).toBe(true);
    expect(pideRegistro(unidad)).toBe(false);
    expect(pideRegistro({ precio: 12 })).toBe(false);
  });
  it('con sesión se compra igual', () => {
    h.token = 'x';
    expect(pideRegistro(caja)).toBe(false);
    expect(precioFinal(caja)).toBe(10);
  });
  it('se ofrece primero la mayor que sí se vende', () => {
    expect(presentacionInicial([unidad, caja])).toBe(unidad);
    expect(presentacionInicial([{ ...unidad, precio_publico: null }, caja])).toBe(caja);
  });
  it('la lista no cierra la puerta si hay otra presentación', () => {
    expect(textoSinPrecio({ ...caja, presentaciones: 1 })).toBe('Regístrate para comprarlo');
    expect(textoSinPrecio({ ...caja, presentaciones: 2 })).toBe('Mira sus presentaciones');
    expect(textoSinPrecio(unidad)).toBeNull();
  });
});
