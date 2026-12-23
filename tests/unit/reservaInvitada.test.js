// Comprar sin cuenta (2026-12-21): las reglas de la app que no tocan el teléfono.
import { describe, expect, it } from 'vitest';
import { carritoYaPagado, comoSeMuestra, conPreciosDeHoy, huellaDeItems, llevaSinCuenta, nombreLimpio, nombreParaElCliente, nombreSirve, precioSinCuenta, sinResolver, vivas } from '../../apps/clientes/lib/reservaInvitada';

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

describe('el precio sin cuenta', () => {
  it('es el Público; sin él, el de siempre', () => {
    expect(precioSinCuenta({ precio: 11.04, precio_publico: 10.5 })).toBe(10.5);
    for (const v of [undefined, null, 0]) expect(precioSinCuenta({ precio: 11.04, precio_publico: v })).toBe(11.04);
  });
  it('una promoción sólo cuenta si vino con su precio', () => {
    expect(llevaSinCuenta({ precio_publico: 6, lleva: 2 })).toBe(2);
    expect(llevaSinCuenta({ precio: 3, lleva: 2 })).toBe(1);
    expect(llevaSinCuenta({ precio_publico: 6 })).toBe(1);
  });
});

describe('los precios de hoy en el carrito', () => {
  const caja = { id: 9, factor: 1, cantidad: 2, precio: 11.04, precio_publico: 10.5, precio_vip: 9.4 };
  it('actualiza el que cambió y deja lo de antes para avisar', () => {
    const r = conPreciosDeHoy([caja], [{ product_id: 9, factor: 1, precio_publico: 10.9 }]);
    expect(r.cambiaron).toBe(true);
    expect(r.items[0]).toMatchObject({ precio_publico: 10.9, precio_vip: 9.4, cantidad: 2, cambio: { precio: 10.5, lleva: 1 } });
  });
  it('el mismo precio no avisa, y cada presentación va por su lado', () => {
    const r = conPreciosDeHoy([caja], [{ product_id: 9, factor: 1, precio_publico: '10.50' }, { product_id: 9, factor: 10, precio_publico: 90 }]);
    expect(r.cambiaron).toBe(false);
    expect(r.items[0].cambio).toBeUndefined();
  });
  it('avisa cuando empieza o termina la promoción', () => {
    const promo = conPreciosDeHoy([caja], [{ product_id: 9, factor: 1, precio_publico: 10.5, lleva: 2 }]);
    expect(promo.items[0]).toMatchObject({ lleva: 2, cambio: { precio: 10.5, lleva: 1 } });
    const fin = conPreciosDeHoy([{ ...caja, lleva: 2 }], [{ product_id: 9, factor: 1, precio_publico: 10.5 }]);
    expect(fin.items[0].cambio.lleva).toBe(2);
    expect(llevaSinCuenta(fin.items[0])).toBe(1);
  });
  it('precio null: ya no se vende sin cuenta, y al volver no compara con el viejo', () => {
    const r = conPreciosDeHoy([caja], [{ product_id: 9, factor: 1, precio_publico: null }]);
    expect(r.cambiaron).toBe(true);
    expect(r.items[0].precio_publico).toBeNull();
    expect(conPreciosDeHoy(r.items, [{ product_id: 9, factor: 1, precio_publico: null }]).cambiaron).toBe(false);
    const vuelve = conPreciosDeHoy(r.items, [{ product_id: 9, factor: 1, precio_publico: 10.5 }]);
    expect(vuelve.items[0]).toMatchObject({ precio_publico: 10.5 });
    expect(vuelve.items[0].cambio).toBeUndefined();
  });
  it('sin precios del servidor, el carrito queda igual', () => {
    for (const p of [undefined, null, [], [{ product_id: 9, factor: 1 }]]) expect(conPreciosDeHoy([caja], p)).toEqual({ items: [caja], cambiaron: false });
  });
});

describe('quitar una reserva del teléfono', () => {
  it('por pagar no se puede; con el pago vencido o cerrada, sí', () => {
    expect(comoSeMuestra({ estado: 'por_pagar' }).quitable).toBe(false);
    expect(comoSeMuestra({ estado: 'por_pagar', pago_vencido: true })).toMatchObject({ quitable: true, pagable: false, cerrada: false });
    // Sin saber si se cobró: ni se paga otra vez, ni se quita, ni se hace otra.
    const duda = { estado: 'por_pagar', pago_por_confirmar: true, pago_url: null };
    expect(comoSeMuestra(duda)).toMatchObject({ titulo: 'Confirmando tu pago', quitable: false, pagable: false, cerrada: false });
    expect(sinResolver([{ reserva: duda }])).not.toBeNull();
    expect(comoSeMuestra({ estado: 'retirada' }).quitable).toBe(true);
    expect(comoSeMuestra({ estado: 'pagada', codigo: 'R-1' }).quitable).toBe(false);
  });
});

describe('el nombre de un 2x1', () => {
  it('el cliente lee cuántas lleva, no la nota para la sucursal', () => {
    expect(nombreParaElCliente('MICROPORE · UNIDAD · 2x1: entregar 2 por cada una')).toBe('MICROPORE · UNIDAD · 2x1, llevas 2');
    expect(nombreParaElCliente('MICROPORE · 2x1: entregar 2 por cada una', 3)).toBe('MICROPORE · 2x1, llevas 6');
    expect(nombreParaElCliente('ACETAMINOFEN · CAJA')).toBe('ACETAMINOFEN · CAJA');
  });
});
