// Comprar sin cuenta (2026-12-21): lo que la app muestra y compara antes de
// cobrar. El total, la clave de envío y el pago tardío los decide la base; eso
// se prueba en scripts/entorno-pruebas/probar_compra_sin_cuenta.sql.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import {
    aceptoLasCondiciones, TERMINOS_RESERVA_INVITADO, alRevisarElPago, conPublico, MINUTOS_ENLACE, MINUTOS_PARA_REVISAR, preciosDelCarrito, publicoDe, reservaParaLaApp, respuestaAlReservar,
} from '../../supabase/functions/_shared/compraSinCuenta.ts';

const precio = (o) => ({ product_id: 2, factor: 1, precio_vip: 2.1, precio_publico: 2.2, lleva: null, vendible: true, ...o });
// Lo que hace la app: precio_publico × cantidad, y una promoción cuenta como 1.
const esperado = (carrito, precios) => Math.round(preciosDelCarrito(carrito, precios)
    .reduce((t, p, i) => t + p.precio_publico * carrito[i].cantidad, 0) * 100) / 100;

describe('precio sin cuenta', () => {
    it('sin promoción no manda `lleva`', () => {
        expect(publicoDe(precio())).toEqual({ precio_publico: 2.2 });
    });
    it('2x1: el precio es el de la promoción entera, no por unidad', () => {
        expect(publicoDe(precio({ precio_publico: '3.00', lleva: 2 }))).toEqual({ precio_publico: 3, lleva: 2 });
    });
    it('lo que no se vende sin cuenta va sin precio y sin promoción', () => {
        expect(publicoDe(precio({ vendible: false, lleva: 2 }))).toEqual({ precio_publico: null });
        expect(publicoDe(undefined)).toEqual({ precio_publico: null });
    });
    it('en la lista manda la presentación mayor, venga en el orden que venga', () => {
        const caja = precio({ product_id: 9, factor: 8, precio_publico: 4.1 }), unidad = precio({ product_id: 9, precio_publico: 0.6, lleva: 2 });
        for (const filas of [[caja, unidad], [unidad, caja]]) expect(conPublico([{ id: '9' }], filas)[0]).toEqual({ id: '9', precio_publico: 4.1 });
    });
});

describe('total esperado', () => {
    const precios = [precio(), precio({ product_id: 4, precio_publico: 3, lleva: 2 }), precio({ product_id: 9, factor: 8, precio_publico: 4.1 }), precio({ product_id: 9, precio_publico: 0.6 })];
    it('sin 2x1', () => expect(esperado([{ id: 2, factor: 1, cantidad: 3 }], precios)).toBe(6.6));
    it('con 2x1: dos promociones son 2 × 3.00, no 4 unidades', () => expect(esperado([{ id: 4, factor: 1, cantidad: 2 }], precios)).toBe(6));
    it('mezclado, y cada presentación con su precio', () => {
        expect(esperado([{ id: 9, factor: 1, cantidad: 2 }, { id: 4, factor: 1, cantidad: 1 }, { id: 9, factor: 8, cantidad: 1 }], precios)).toBe(8.3);
    });
    it('una presentación que no existe no toma el precio de otra', () => {
        expect(preciosDelCarrito([{ id: 9, factor: 10 }], precios)[0]).toEqual({ product_id: 9, factor: 10, precio_publico: null, precio_vip: null });
    });
});

describe('respuesta al reservar', () => {
    const pago = { url: 'https://pago.invalid/1', prueba: true };
    const base = { estado: 'creada', token: 't', pedido: 'P-1', total: '6.60', id: 9, motivo: null };
    it('repetir el envío devuelve lo mismo y lo dice', () => {
        const nueva = respuestaAlReservar(base, pago), otra = respuestaAlReservar({ ...base, estado: 'anterior' }, pago);
        expect(nueva).toEqual({ ok: true, token: 't', pedido: 'P-1', total: 6.6, pago });
        expect(otra).toEqual({ ...nueva, anterior: true });
    });
    it('sin enlace, la reserva y su token se entregan igual', () => {
        expect(respuestaAlReservar(base, null)).toMatchObject({ ok: true, token: 't', pago: null });
    });
    it('sólo dice «rechazada» si la base la rechazó; lo demás es duda y lanza', () => {
        expect(respuestaAlReservar({ estado: 'rechazada', motivo: 'precio', mensaje: 'x' }, null)).toEqual({ ok: false, rechazada: true, motivo: 'precio', mensaje: 'x' });
        for (const raro of [null, {}, { estado: 'creada' }, { estado: 'otra', token: 't' }]) expect(() => respuestaAlReservar(raro, null)).toThrow();
    });
});

describe('pago', () => {
    const r = (o) => ({ estado: 'por_pagar', codigo: null, productos: [], total: '2.20', vence_at: null, documento: '000000000', pago: { url: 'interno' }, ...o });
    it('se revisa después de que el enlace deja de servir', () => expect(MINUTOS_PARA_REVISAR).toBeGreaterThan(MINUTOS_ENLACE));
    it('una orden pagada nunca se da por vencida', () => {
        expect(alRevisarElPago({ pagada: true, estado: 'PAID' })).toBe('confirmar');
        expect(alRevisarElPago({ pagada: false, estado: 'CREATED' })).toBe('vencer');
        expect(alRevisarElPago(null)).toBe('vencer');
    });
    it('una respuesta sin estado no es un «no pagó»', () => expect(alRevisarElPago({ pagada: false, estado: '' })).toBe('esperar'));
    it('pasados los 30 minutos sin respuesta: por confirmar, no vencida ni pagable', () => {
        expect(reservaParaLaApp(r({ pago: { minutos: 40 } }), 'Salud 1', null)).toMatchObject({ estado: 'por_pagar', pago_por_confirmar: true, pago_vencido: false, pago_url: null });
        expect(reservaParaLaApp(r({ pago: { minutos: 5 } }), 'Salud 1', 'u').pago_por_confirmar).toBe(false);
    });
    it('vencida sin pagar: se puede hacer otra', () => {
        expect(reservaParaLaApp(r({ estado: 'vencida' }), 'Salud 1', 'u')).toMatchObject({ pago_vencido: true, pago_url: null, codigo: null });
    });
    it('pago tardío: pagada, con código, y ya no se puede volver a pagar', () => {
        expect(reservaParaLaApp(r({ estado: 'pagada', codigo: 'P-1' }), 'Salud 1', 'u')).toMatchObject({ estado: 'pagada', codigo: 'P-1', pago_vencido: false, pago_url: null });
    });
    it('pagada y no retirada no es un pago vencido', () => {
        expect(reservaParaLaApp(r({ estado: 'vencida', codigo: 'P-1' }), 'Salud 1', null).pago_vencido).toBe(false);
    });
    it('no salen datos de la persona ni del cobro', () => {
        const sale = reservaParaLaApp(r(), 'Salud 1', 'https://pago.invalid/1');
        expect(Object.keys(sale).sort()).toEqual(['codigo', 'estado', 'pago_por_confirmar', 'pago_url', 'pago_vencido', 'productos', 'sala', 'total', 'vence_at']);
        expect(sale.pago_url).toBe('https://pago.invalid/1');
    });
});

describe('condiciones', () => {
    // La app lee `reserva_terminos` y al pagar devuelve esa misma `version`.
    const loQueMandaLaApp = (terminos) => JSON.parse(JSON.stringify({ acepta_terminos: terminos.version })).acepta_terminos;
    it('vale la versión que la app leyó', () => {
        expect(aceptoLasCondiciones(loQueMandaLaApp({ ok: true, ...TERMINOS_RESERVA_INVITADO }))).toBe(true);
    });
    it('otra versión, o un sí sin versión, no vale', () => {
        for (const x of ['2026-01-01', true, 'true', '', null, undefined]) expect(aceptoLasCondiciones(x)).toBe(false);
    });
    const pantalla = new URL('../../apps/clientes/app/reserva-sin-cuenta.js', import.meta.url);
    it.skipIf(!fs.existsSync(pantalla))('la pantalla de la app manda la versión', () => {
        const codigo = fs.readFileSync(pantalla, 'utf8');
        expect(codigo).toMatch(/acepta_terminos:\s*version\b/);
        expect(codigo).toMatch(/pagar\(terminos\.version\)/);
    });
});
