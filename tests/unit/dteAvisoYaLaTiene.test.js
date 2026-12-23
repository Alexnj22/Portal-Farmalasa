import { describe, expect, it } from 'vitest';
import { avisoDeQueYaLaTiene } from '../../supabase/functions/_shared/reintentoDte.ts';

describe('avisoDeQueYaLaTiene', () => {
  it('devuelve el aviso cuando el MH ya la tenía y falta el sello', () => {
    expect(avisoDeQueYaLaTiene({ detalle: [{ invoice_id: 1, ok: true, aviso: 'El MH ya la tiene.' }] })).toBe('El MH ya la tiene.');
  });
  it('un rechazo, un corte o una respuesta vacía no son «ya la tiene»', () => {
    for (const r of [null, undefined, {}, { detalle: [] }, { detalle: 'x' }, { ok: false, error: 'x' }, { detalle: [{ ok: false, error: 'NRC' }] }]) {
      expect(avisoDeQueYaLaTiene(r)).toBeNull();
    }
  });
});
