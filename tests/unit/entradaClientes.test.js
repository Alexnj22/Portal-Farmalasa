// Unirme y Entrar en la app de clientes (2026-12-22).
import { describe, expect, it, vi } from 'vitest';

vi.mock('expo-secure-store', () => ({}));
vi.mock('../../apps/clientes/node_modules/expo-secure-store', () => ({ getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
vi.mock('../../apps/clientes/lib/bloqueo', () => ({ conBiometria: (x) => `con ${x}`, nombreBiometria: async () => 'Face ID', verificar: async () => true }));

import { noLosReconoce } from '../../apps/clientes/lib/entradaGuardada';
import { duiValido } from '../../apps/clientes/lib/fiscal';
import { comoSepararlo, errorDeDui, erroresDePersona, errorDeCorreo, errorDeTelefono, nombreJunto, seVeMal } from '../../apps/clientes/lib/revisionDatos';

describe('la entrada guardada para Face ID', () => {
  it('se olvida sólo si el servidor no reconoce los datos', () => {
    expect(noLosReconoce({ ok: false, motivo: 'no_encontrado' })).toBe(true);
  });
  it('sin señal, con el servidor caído, frenado o con el código de WhatsApp, se queda', () => {
    for (const r of [{ ok: false, sinConexion: true }, { ok: false, mensaje: 'No se pudo consultar.' }, { ok: false, motivo: 'espera' }, { ok: true, pide_codigo: true }, { ok: true, token: 'x' }, null, undefined]) {
      expect(noLosReconoce(r)).toBe(false);
    }
  });
});

describe('DUI, teléfono y correo', () => {
  it('un solo número repetido no es un DUI, aunque cumpla la suma', () => {
    for (let n = 0; n < 10; n++) expect(duiValido(String(n).repeat(9))).toBe(false);
    expect(duiValido('00000000-0')).toBe(false);
    expect(duiValido('095900017')).toBe(true);
  });
  it('dice qué pasa con cada uno', () => {
    expect(errorDeDui('')).toBe('Escribe tu DUI.');
    expect(errorDeDui('1234')).toMatch(/9 números/);
    expect(errorDeDui('095900018')).toMatch(/no es válido/);
    expect(errorDeDui('09590001-7')).toBeNull();
    // Cumple la suma por casualidad, pero ningún DUI empieza con 5.
    expect(errorDeDui('53532213-1')).toMatch(/no es válido/);
    expect(errorDeTelefono('7959')).toMatch(/8 números/);
    expect(errorDeTelefono('99999999')).toMatch(/2, 6 o 7/);
    expect(errorDeTelefono('7959-0015')).toBeNull();
    expect(errorDeCorreo('')).toBeNull();
    expect(errorDeCorreo('ana@')).toBe('Revisa tu correo.');
  });
  it('mientras escribe sólo avisa con el número completo', () => {
    expect(seVeMal('documento', '95900')).toBe(false);
    expect(seVeMal('documento', '095900018')).toBe(true);
    expect(seVeMal('nombres', '')).toBe(false);
  });
});

describe('nombre y apellido juntos en «Nombres»', () => {
  const de = (nombres, apellidos = '') => ({ nombres, apellidos });
  it('sin apellidos se dice en Apellidos', () => {
    expect(erroresDePersona({ ...de('Ana Paz'), documento: '095900017', telefono: '79590015' })).toEqual({ apellidos: 'Escribe aquí tus apellidos.' });
  });
  it('con dos palabras avisa pero no propone', () => {
    expect(nombreJunto(de('Ana María'))).toBe(true);
    expect(comoSepararlo(de('Ana María'))).toEqual([]);
  });
  it('con tres da las dos formas; con cuatro, dos y dos', () => {
    expect(comoSepararlo(de('Ana María Paz'))).toEqual([{ nombres: 'Ana', apellidos: 'María Paz' }, { nombres: 'Ana María', apellidos: 'Paz' }]);
    expect(comoSepararlo(de('Ana María Paz López'))).toEqual([{ nombres: 'Ana María', apellidos: 'Paz López' }]);
  });
  it('«de la Cruz» no se parte', () => {
    expect(comoSepararlo(de('Ana María de la Cruz López'))).toEqual([{ nombres: 'Ana María', apellidos: 'de la Cruz López' }]);
  });
  it('con apellidos escritos, o una sola palabra, no dice nada', () => {
    expect(comoSepararlo(de('Ana María Paz', 'López'))).toEqual([]);
    expect(nombreJunto(de('Ana'))).toBe(false);
  });
});
