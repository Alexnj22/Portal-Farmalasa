// El kiosco de verdad: la cola se relee sola y no puede cerrar el cobro ni el vuelto.
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

const s = vi.hoisted(() => ({ p: null, cobro: null, otras: [], abierta: true }));
const espera = (ms) => new Promise((ok) => { setTimeout(ok, ms); });

vi.mock('@nucleo/data/preventas', async (orig) => ({
    ...(await orig()),
    cotizarPreventa: async (_s, _c, lineas) => ({ lista: 'descuento_1', generico: true, cliente: null,
        lineas: lineas.map((l) => ({ ...l, nombre: 'Producto 1', precio: 2.5, precio_regular: 2.5, subtotal: 2.5 * l.cantidad, existencia: 50,
            presentaciones: [{ factor: 1, tipo: 'Unidad', id_presentacion: 1 }], error: null })) }),
    fetchClienteDePreventa: async () => null,
    fetchPreventasDeSala: async () => [structuredClone(s.p), ...structuredClone(s.otras)],
    fotosDeProductos: async () => new Map(), lotesDePreventa: async () => new Map(),
    terminalesDeSala: async () => ({ propias: [], otras: [] }), cobroEncendido: async () => true, fetchRecordatorioDeEntrada: async () => null,
    ensayarCobro: async () => ({ ok: true, totales: { total: 5, gravado: 5, iva: 0, exento: 0, descuento: 0, retencion: 0 } }),
    cobrarPreventa: () => s.cobro(),
}));
vi.mock('@nucleo/data/kiosco', async (orig) => ({ ...(await orig()), colaHechaEnLaCaja: async () => ({ ok: true, cola: [] }) }));
vi.mock('@nucleo/data/bolsas', async (orig) => ({ ...(await orig()), estadoDeCaja: async () => ({ abierta: true, turno_corriendo: true, cortes: [] }) }));
vi.mock('@nucleo/context/AuthContext', () => {
    const useAuth = () => ({ user: { id: 'u', name: 'ANA LOPEZ', branchId: 27 }, rolePerms: {}, hasPermission: () => true, getScope: () => 'BRANCH' });
    return { useAuth, useAuthSiHay: useAuth };
});
vi.mock('../../src/plataforma/impresoraDeLaCaja', () => ({ imprimirTicketDeLaCaja: async () => {} }));
vi.mock('../../src/components/timeclock/useKioscoDeCaja', () => ({ default: () => ({
    user: { id: 'u', name: 'ANA LOPEZ', branchId: 27 }, equipo: { branchId: 27, branchName: 'La Popular' }, abierta: s.abierta, marcando: false, accion: null, setAccion: () => {},
    entrando: false, aviso: null, restante: 100, vista: 'vender', setVista: () => {}, terminar: () => {}, conClave: false, setConClave: () => {}, entrarConClave: () => {},
}) }));

import CajaDelKiosco from '../../src/components/timeclock/CajaDelKiosco';

const preventa = (id, ref, cliente) => ({ id, estado: 'viva', externo_ref: ref, cliente, customer_id: null, cobrada_at: null, total: 5, enviada_at: new Date().toISOString(),
    venta: { documento: 'consumidor_final', pago: 'contado', puntos: 0, nota: 'PREVENTA V', cliente: { id: '-2', generico: false },
        renglones: [{ producto_id: 1, nombre: 'Producto 1', factor: 1, cantidad: 2, precio: 2.5, subtotal: 5, id_presentacion: 1 }] } });
const pantalla = () => <MemoryRouter><CajaDelKiosco enPortal sala={27} nombreSala="La Popular" ahora={Date.now()} /></MemoryRouter>;
const releer = async () => { await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await espera(150); }); };
let id = 500;
const abrirYCobrar = async () => {
    const r = render(pantalla());
    fireEvent.click(await screen.findByText('Ana Uno', {}, { timeout: 15000 }));
    await waitFor(() => expect(document.querySelector('input[name="recibido"]')).toBeTruthy(), { timeout: 15000 });
    fireEvent.change(document.querySelector('input[name="recibido"]'), { target: { value: '20' } });
    await waitFor(() => {
        const b = document.querySelector('[data-accion-enviar]');
        expect(b.textContent).toContain('Cobrar $5.00'); expect(b.disabled).toBe(false);
    }, { timeout: 15000 });
    fireEvent.click(document.querySelector('[data-accion-enviar]'));
    return r;
};

beforeEach(() => {
    localStorage.clear();
    id += 10;
    s.abierta = true;
    s.p = preventa(id, '12', 'Ana Uno');
    s.otras = [preventa(id + 1, '13', 'Beto Dos')];
});
afterEach(cleanup);

describe('el cobro en el kiosco', () => {
    it('la cola se relee mientras la caja responde y después: el vuelto sigue hasta tocar «Siguiente»', async () => {
        let responder;
        s.cobro = vi.fn(() => new Promise((ok) => { responder = ok; }));
        await abrirYCobrar();
        await waitFor(() => expect(s.cobro).toHaveBeenCalledTimes(1), { timeout: 8000 });
        // La base ya la da por cobrada antes de que llegue la respuesta.
        s.p.cobrada_at = new Date().toISOString();
        await releer();
        expect(document.body.textContent).toContain('Cobrando la #12');
        // Tocar otro ticket a medio cobro no se lleva la respuesta.
        fireEvent.click(screen.getByText('Beto Dos'));
        expect(document.body.textContent).toContain('Cobrando la #12');
        await act(async () => { responder({ ok: true, total: 5, efectivo: 20, vuelto: 15, pago: 'contado' }); await espera(50); });
        expect(screen.getByText('Venta cobrada')).toBeTruthy();
        await releer(); await releer();
        expect(screen.getByText('Venta cobrada')).toBeTruthy();
        expect(document.body.textContent).toContain('$15.00');
        expect(document.activeElement.textContent).toContain('Siguiente en la cola');
        fireEvent.click(document.activeElement);
        await waitFor(() => expect(screen.queryByText('Venta cobrada')).toBeNull());
        expect(screen.queryByText('Ana Uno')).toBeNull();
        expect(screen.getByText('Beto Dos')).toBeTruthy();
    }, 60000);

    it('recién cobrada sale de la cola en el acto, aunque la lectura todavía la traiga', async () => {
        s.cobro = async () => ({ ok: true, total: 5, efectivo: 20, vuelto: 15, pago: 'contado' });
        await abrirYCobrar();
        await screen.findByText('Venta cobrada', {}, { timeout: 8000 });
        expect(screen.queryByText('Ana Uno')).toBeNull();
        await releer();
        expect(screen.queryByText('Ana Uno')).toBeNull();
        expect(screen.getByText('Venta cobrada')).toBeTruthy();
    }, 60000);

    it('si no se cobró, sigue en la cola y se puede ir a otra', async () => {
        s.cobro = async () => ({ ok: false, error: 'La caja está cerrada.' });
        await abrirYCobrar();
        await act(() => espera(300));
        await releer();
        expect(screen.getAllByText('Ana Uno').length).toBeGreaterThan(0);
        fireEvent.click(screen.getByText('Beto Dos'));
        await waitFor(() => expect(document.body.textContent).toContain('Cobrando la #13'));
    }, 60000);

    it('al terminar la sesión, la venta cobrada no se le queda a la siguiente persona', async () => {
        s.cobro = async () => ({ ok: true, total: 5, efectivo: 20, vuelto: 15, pago: 'contado' });
        const { rerender } = await abrirYCobrar();
        await screen.findByText('Venta cobrada', {}, { timeout: 8000 });
        s.abierta = false; rerender(pantalla());
        await waitFor(() => expect(screen.queryByText('Venta cobrada')).toBeNull());
        s.abierta = true; rerender(pantalla());
        await act(() => espera(200));
        expect(document.body.textContent).not.toContain('Cobrando la #12');
    }, 60000);
});
