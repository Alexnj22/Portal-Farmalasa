// El paso del código en la app de clientes (2026-12-25).
import { describe, expect, it } from 'vitest';
import { codigoPegado, enMinutos, leerCampo, queTieneElCodigo } from '../../apps/clientes/lib/codigoEscrito';

const AJENOS = ['01234567-8', '012345678', '2301-0013', '23010013', '+503 7959-0021', '0614-290388-101-3', 'hola', '', null];

describe('leer el código', () => {
  it('pegado: separado o dentro del mensaje entero', () => {
    for (const v of ['482913', '482 913', '482-913', ' 482913 ', '482913 es tu código. Vence en 10 minutos.', 'Farmacia La Salud: tu código es 482913. No lo compartas.', 'Llama al 2301-0013. Código 482913']) {
      expect(codigoPegado(v), v).toBe('482913');
      expect(leerCampo(v), v).toBe('482913');
    }
  });
  it('pegado un DUI, un teléfono o cualquier otra cosa: no es un código', () => {
    for (const v of AJENOS) expect(codigoPegado(v), String(v)).toBe(null);
    for (const v of AJENOS.slice(0, 7)) {
      expect(leerCampo(v), v).toBe(null);
      expect(leerCampo('48' + v, '48'), v).toBe(null);
    }
  });
  it('pegado encima de lo que ya se escribió', () => {
    expect(leerCampo('48482913', '48')).toBe('482913');
  });
  it('escrito a mano: número por número, y nunca pasa de seis', () => {
    expect(leerCampo('482', '48')).toBe('482');
    expect(leerCampo('48a', '48')).toBe('48');
    expect(leerCampo('4', '48')).toBe('4');
    expect(leerCampo('4829137', '482913')).toBe('482913');
    // Rápido en un teclado físico pueden llegar dos juntos.
    expect(leerCampo('4829', '48')).toBe('4829');
    expect(leerCampo('482913', '4829')).toBe('482913');
  });
});

describe('qué pasó con el código', () => {
  it('equivocado: se escribe otra vez el mismo', () => {
    expect(queTieneElCodigo({ ok: false, motivo: 'codigo' })).toMatchObject({ texto: 'Ese código no es. Revisa el mensaje de WhatsApp.', otro: false, malo: true });
  });
  it('vencido, gastado por intentos o usado: hay que pedir otro, y dice por qué', () => {
    const r = { ok: false, motivo: 'codigo_vencido' };
    expect(queTieneElCodigo(r, { vencido: true }).texto).toBe('El código venció. Pide otro.');
    expect(queTieneElCodigo(r, { fallos: 4 }).texto).toBe('Demasiados intentos con este código. Pide otro.');
    expect(queTieneElCodigo(r).texto).toBe('Ese código ya no sirve. Pide otro.');
    expect(queTieneElCodigo(r).otro).toBe(true);
  });
  it('sin señal o frenado: dice lo del servidor y no borra lo escrito', () => {
    expect(queTieneElCodigo({ ok: false, motivo: 'muchos_intentos', mensaje: 'Demasiados intentos. Espera unos minutos.' })).toEqual({ texto: 'Demasiados intentos. Espera unos minutos.', otro: false, malo: false });
    expect(queTieneElCodigo(null).malo).toBe(false);
  });
});

it('la cuenta regresiva', () => {
  expect([600, 65, 59.2, 0, -3].map(enMinutos)).toEqual(['10:00', '1:05', '1:00', '0:00', '0:00']);
});
