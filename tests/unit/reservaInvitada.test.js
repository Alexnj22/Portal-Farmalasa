// Comprar sin cuenta (2026-12-21): las reglas de la app que no tocan el teléfono.
import { describe, expect, it } from 'vitest';
import { comoSeMuestra, nombreLimpio, nombreSirve, vivas } from '../../apps/clientes/lib/reservaInvitada';

describe('nombres y apellidos', () => {
  it('quita los espacios de sobra', () => expect(nombreLimpio('  María   José ')).toBe('María José'));
  it('acepta tildes, eñes, guiones y nombres cortos', () => {
    for (const v of ['Íñigo', 'Peña-López', "D'Ávila", 'Lu']) expect(nombreSirve(v)).toBe(true);
  });
  it('rechaza vacío, una letra, signos y números', () => {
    for (const v of ['', '   ', 'A', '--', 'Juan 2', null, undefined]) expect(nombreSirve(v)).toBe(false);
  });
});

describe('cómo se muestra una reserva', () => {
  it('sin pagar no muestra el código aunque venga', () => {
    const e = comoSeMuestra({ estado: 'por_pagar', codigo: 'R-1' });
    expect(e.codigo).toBe(false);
    expect(e.pagable).toBe(true);
  });
  it('pagada o lista lo muestra, y no ofrece pagar otra vez', () => {
    for (const estado of ['pagada', 'lista']) {
      expect(comoSeMuestra({ estado, codigo: 'R-1' })).toMatchObject({ codigo: true, pagable: false, cerrada: false });
    }
  });
  it('pagada sin código no promete uno', () => expect(comoSeMuestra({ estado: 'pagada', codigo: null }).codigo).toBe(false));
  it('lo pagado que no se retiró se dice: saldo a favor por 1 año', () => {
    for (const estado of ['vencida', 'cancelada']) expect(comoSeMuestra({ estado }).detalle).toMatch(/saldo a favor por 1 año/);
  });
  it('un estado desconocido no se da por cerrado ni por cobrable', () => {
    expect(comoSeMuestra({ estado: 'otro', codigo: 'R-1' })).toMatchObject({ codigo: true, pagable: false, cerrada: false });
  });
  it('cuentan las abiertas y las que todavía no se pudieron leer', () => {
    const lista = [{ reserva: null }, { reserva: { estado: 'lista' } }, { reserva: { estado: 'retirada' } }, { reserva: { estado: 'vencida' } }];
    expect(vivas(lista)).toHaveLength(2);
  });
});
