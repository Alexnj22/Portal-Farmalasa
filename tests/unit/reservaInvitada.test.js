// Comprar sin cuenta (2026-12-21): las reglas de la app que no tocan el teléfono.
import { describe, expect, it } from 'vitest';
import { carritoYaPagado, comoSeMuestra, huellaDeItems, nombreLimpio, nombreSirve, sinResolver, vivas } from '../../apps/clientes/lib/reservaInvitada';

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

describe('sinResolver: con una reserva por pagar no se crea otra', () => {
  it('frena la que se puede pagar y la que no se pudo leer', () => {
    expect(sinResolver([{ token: 'a', reserva: { estado: 'por_pagar', pago_url: 'u' } }])?.token).toBe('a');
    expect(sinResolver([{ token: 'b', reserva: null }])?.token).toBe('b');
    // Sin enlace pero sin que el servidor diga que venció: no se sabe.
    expect(sinResolver([{ token: 'c', reserva: { estado: 'por_pagar', pago_url: null } }])?.token).toBe('c');
  });
  it('no frena la pagada, la cerrada ni la que ya no se puede pagar', () => {
    expect(sinResolver([{ reserva: { estado: 'pagada' } }, { reserva: { estado: 'vencida' } }, { reserva: { estado: 'por_pagar', pago_vencido: true } }])).toBeNull();
    expect(sinResolver(null)).toBeNull();
  });
});

describe('el carrito de una compra ya pagada', () => {
  const items = [{ id: 1, factor: 1, cantidad: 2 }, { id: 7, factor: 30, cantidad: 1 }];
  const compra = huellaDeItems(items);
  it('es la misma compra aunque cambie el orden; no si cambia algo', () => {
    expect(huellaDeItems([...items].reverse())).toBe(compra);
    expect(huellaDeItems([{ ...items[0], cantidad: 3 }, items[1]])).not.toBe(compra);
  });
  it('se vacía sólo cuando esa reserva ya se pagó', () => {
    for (const estado of ['pagada', 'lista', 'retirada']) expect(carritoYaPagado([{ compra, reserva: { estado } }], items)).toBe(true);
    for (const estado of ['por_pagar', 'cancelada', 'vencida']) expect(carritoYaPagado([{ compra, reserva: { estado } }], items)).toBe(false);
    expect(carritoYaPagado([{ compra, reserva: { estado: 'pagada' } }], [{ id: 2, cantidad: 1 }])).toBe(false);
    expect(carritoYaPagado([{ reserva: { estado: 'pagada' } }], items)).toBe(false);
  });
});
