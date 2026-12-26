// El paso del código en la app de clientes (2026-12-25).
import { describe, expect, it } from 'vitest';
import { enMinutos, queTieneElCodigo, soloElCodigo } from '../../apps/clientes/lib/codigoEscrito';

describe('leer el código', () => {
  it('escrito, separado o dentro del mensaje entero', () => {
    for (const v of ['482913', '482 913', '482-913', ' 482913 ', '482913 es tu código. Vence en 10 minutos.', 'Farmacia La Salud: tu código es 482913. No lo compartas.', 'Llama al 2301-0013. Código 482913']) {
      expect(soloElCodigo(v), v).toBe('482913');
    }
  });
  it('a medias se queda con lo que va, y nunca pasa de seis', () => {
    expect(soloElCodigo('48a2')).toBe('482');
    expect(soloElCodigo('4829137')).toBe('482913');
    expect(soloElCodigo('hola')).toBe('');
    expect(soloElCodigo(null)).toBe('');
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
