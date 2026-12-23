import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

// La pantalla de verdad con una caja de mentira: se toca lo que toca quien cobra.
const caja = vi.hoisted(() => ({ p: null, ventas: [], entrada: null, enviar: null, cobrar: null, tarda: 0, permiso: () => true }));
const espera = (ms) => new Promise((ok) => { setTimeout(ok, ms); });
const PRECIO = { 1: 2.5, 2: 4 };
const armar = (lineas) => ({
    documento: 'consumidor_final', pago: 'contado', puntos: 0, nota: 'PREVENTA V-000117', cliente: { id: '-2', generico: true }, vendedor: '143',
    renglones: lineas.map((l) => ({ producto_id: l.producto_id, nombre: `Producto ${l.producto_id}`, factor: 1, cantidad: l.cantidad,
        precio: PRECIO[l.producto_id], subtotal: PRECIO[l.producto_id] * l.cantidad, id_presentacion: 1 })),
});
const total = (v) => v.renglones.reduce((s, r) => s + r.subtotal, 0);

vi.mock('@nucleo/data/preventas', async (orig) => ({
    ...(await orig()),
    cotizarPreventa: async (_s, _c, lineas) => ({ lista: 'descuento_1', generico: true, cliente: null,
        lineas: lineas.map((l) => ({ ...l, nombre: `Producto ${l.producto_id}`, precio: PRECIO[l.producto_id], precio_regular: PRECIO[l.producto_id],
            subtotal: PRECIO[l.producto_id] * l.cantidad, existencia: 50, presentaciones: [{ factor: 1, tipo: 'Unidad', id_presentacion: 1 }], error: null })) }),
    fetchClienteDePreventa: async () => null,
    fetchPreventasDeSala: vi.fn(async () => [structuredClone(caja.p)]),
    fotosDeProductos: async () => new Map(),
    lotesDePreventa: async () => new Map(),
    terminalesDeSala: async () => ({ propias: [], otras: [] }),
    cobroEncendido: async () => true,
    fetchRecordatorioDeEntrada: async () => caja.entrada,
    ensayarCobro: async () => ({ ok: true, totales: { total: total(caja.p.venta), gravado: total(caja.p.venta), iva: 0, exento: 0, descuento: 0, retencion: 0 } }),
    enviarPreventaDirecta: (...a) => caja.enviar(...a),
    cobrarPreventa: (...a) => caja.cobrar(...a),
}));
vi.mock('@nucleo/data/bolsas', async (orig) => ({ ...(await orig()), estadoDeCaja: async () => ({ abierta: true, cortes: [] }) }));
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u', name: 'ANA LOPEZ', branchId: 27 }, hasPermission: (m, q) => caja.permiso(m, q), getScope: () => 'BRANCH' }) }));
vi.mock('../../src/plataforma/impresoraDeLaCaja', () => ({ imprimirTicketDeLaCaja: async () => {} }));

import PreventaView from '../../src/views/PreventaView';
import { useToastStore } from '@nucleo/store/toastStore';

const avisos = [];
const ticket = () => ({ id: 117, referencia: '12', codigo: 'V-000117', estado: 'viva' });
const pantalla = (cobrando) => <MemoryRouter><PreventaView enKiosco cobrando={cobrando} onTerminarCobro={() => {}} /></MemoryRouter>;
const F2 = () => fireEvent.keyDown(window, { key: 'F2' });
const listo = (texto) => waitFor(() => expect(document.querySelector('[data-accion-enviar]')?.textContent).toContain(texto), { timeout: 8000 });
const cantidad = (v) => fireEvent.change(document.getElementById('cantidad-1-1'), { target: { value: v } });
const recibido = (v) => fireEvent.change(document.querySelector('input[name="recibido"]'), { target: { value: v } });

beforeEach(() => {
    localStorage.clear();
    avisos.length = 0;
    useToastStore.setState({ showToast: (...a) => avisos.push(a) });
    Object.assign(caja, { permiso: () => true, ventas: [], entrada: null, tarda: 0, p: { id: 117, estado: 'viva', externo_ref: '12', customer_id: null, cobrada_at: null, venta: armar([{ producto_id: 1, cantidad: 2 }]) } });
    caja.enviar = vi.fn(async (x) => { await espera(caja.tarda); caja.p.venta = armar(x.lineas); return { ok: true }; });
    caja.cobrar = vi.fn(async (_id, efectivo) => { await espera(caja.tarda); caja.ventas.push(structuredClone(caja.p.venta)); const t = total(caja.p.venta); return { ok: true, total: t, efectivo, vuelto: efectivo - t, pago: 'contado' }; });
});
afterEach(cleanup);

describe('cobrar en la pantalla', () => {
    it('con la cantidad cambiada: guarda, cobra lo nuevo una sola vez y el vuelto sale del total nuevo', async () => {
        caja.tarda = 30;
        render(pantalla(ticket()));
        await waitFor(() => expect(document.getElementById('cantidad-1-1')).toBeTruthy(), { timeout: 8000 });
        await listo('Escribe lo recibido');
        cantidad('4');
        recibido('20');
        await listo('Cobrar $10.00');
        expect(screen.getByText('Producto 1: de 2 a 4.')).toBeTruthy();
        F2(); F2(); F2();
        await waitFor(() => expect(caja.ventas).toHaveLength(1), { timeout: 8000 });
        await act(() => espera(200));
        expect(caja.enviar).toHaveBeenCalledTimes(1);
        expect(caja.enviar.mock.calls[0][0]).toMatchObject({ preventaId: 117, alCobrar: true, totalEsperado: 10, nota: '' });
        expect(caja.cobrar).toHaveBeenCalledTimes(1);
        expect(caja.ventas[0].renglones[0].cantidad).toBe(4);
        expect(document.body.textContent).toContain('$10.00');
    }, 30000);

    it('la cola se relee y no borra lo que se está cambiando', async () => {
        const { rerender } = render(pantalla(ticket()));
        await waitFor(() => expect(document.getElementById('cantidad-1-1')).toBeTruthy(), { timeout: 8000 });
        cantidad('4');
        rerender(pantalla(ticket()));
        await act(() => espera(300));
        expect(document.getElementById('cantidad-1-1').value).toBe('4');
    }, 30000);

    it('si no se pudo guardar, no cobra y lo dice', async () => {
        caja.enviar = vi.fn(async () => ({ ok: false, error: 'Hay 3 unidades y se piden 4.' }));
        render(pantalla(ticket()));
        await waitFor(() => expect(document.getElementById('cantidad-1-1')).toBeTruthy(), { timeout: 8000 });
        cantidad('4'); recibido('20');
        await listo('Cobrar $10.00');
        F2();
        await waitFor(() => expect(avisos).toHaveLength(1), { timeout: 8000 });
        expect(avisos[0][1]).toContain('no se cobró. Hay 3 unidades');
        expect(caja.cobrar).not.toHaveBeenCalled();
    }, 30000);

    it('sin permiso para cambiar: F2 no cobra y «Deshacer» vuelve a la original', async () => {
        caja.permiso = (m) => m !== 'preventa';
        render(pantalla(ticket()));
        await waitFor(() => expect(document.getElementById('cantidad-1-1')).toBeTruthy(), { timeout: 8000 });
        cantidad('4'); recibido('20');
        await listo('No se puede cobrar así');
        F2();
        expect(document.activeElement.textContent).toContain('Deshacer');
        expect(caja.cobrar).not.toHaveBeenCalled();
        fireEvent.click(document.activeElement);
        await listo('Cobrar $5.00');
        await waitFor(() => expect(document.querySelector('[data-accion-enviar]').disabled).toBe(false), { timeout: 8000 });
        F2();
        await waitFor(() => expect(caja.ventas).toHaveLength(1), { timeout: 8000 });
        expect(caja.enviar).not.toHaveBeenCalled();
    }, 30000);

    it('la caja tiene otra versión: el primer toque no cobra, el segundo la guarda y cobra', async () => {
        const cobrarBien = caja.cobrar;
        caja.cobrar = vi.fn(async (...a) => (caja.enviar.mock.calls.length ? cobrarBien(...a) : { ok: false, error: 'x', caja_distinta: 'otro cliente' }));
        render(pantalla(ticket()));
        await waitFor(() => expect(document.getElementById('cantidad-1-1')).toBeTruthy(), { timeout: 8000 });
        await listo('Escribe lo recibido');
        recibido('20');
        await listo('Cobrar $5.00');
        await waitFor(() => expect(document.querySelector('[data-accion-enviar]').disabled).toBe(false), { timeout: 8000 });
        F2();
        await waitFor(() => expect(document.body.textContent).toContain('En la caja esta venta tiene otro cliente. Al cobrar se guarda como la ves aquí.'), { timeout: 8000 });
        expect(avisos[0][1]).toContain('Toca Cobrar otra vez');
        expect(caja.ventas).toHaveLength(0);
        await waitFor(() => expect(document.querySelector('[data-accion-enviar]').disabled).toBe(false), { timeout: 8000 });
        F2();
        await waitFor(() => expect(caja.ventas).toHaveLength(1), { timeout: 8000 });
        expect(caja.enviar).toHaveBeenCalledTimes(1);
    }, 30000);

    it('sin entrada marcada, la venta ya preparada se avisa y se cobra', async () => {
        caja.entrada = { mensaje: 'Marca tu entrada primero.', frena: true };
        render(pantalla(ticket()));
        await waitFor(() => expect(screen.getByText('Marca tu entrada primero.')).toBeTruthy(), { timeout: 8000 });
        await listo('Escribe lo recibido');
        recibido('20');
        await listo('Cobrar $5.00');
        await waitFor(() => expect(document.querySelector('[data-accion-enviar]').disabled).toBe(false), { timeout: 8000 });
        F2();
        await waitFor(() => expect(caja.ventas).toHaveLength(1), { timeout: 8000 });
    }, 30000);
});

describe('el recordatorio de la entrada al vender', () => {
    const enviar = () => document.querySelector('[data-accion-enviar]');
    const conProducto = async () => {
        const vista = (fuera) => <MemoryRouter><PreventaView enKiosco agregarDesdeFuera={fuera} /></MemoryRouter>;
        const { rerender } = render(vista(null));
        await act(() => espera(300));
        rerender(vista({ n: 1, producto: { id: 1, nombre: 'Producto 1' } }));
        await waitFor(() => expect(document.body.textContent).toContain('$2.50'), { timeout: 8000 });
        await act(() => espera(400));
    };

    it('frena: no deja enviar hasta que marca', async () => {
        caja.entrada = { mensaje: 'Marca tu entrada primero.', frena: true };
        await conProducto();
        expect(enviar().disabled).toBe(true);
        F2();
        expect(caja.enviar).not.toHaveBeenCalled();
        expect(document.activeElement.textContent).toContain('Ya marqué');
        caja.entrada = null;
        fireEvent.click(document.activeElement);
        await waitFor(() => expect(screen.queryByText('Marca tu entrada primero.')).toBeNull());
        await waitFor(() => expect(enviar().disabled).toBe(false), { timeout: 8000 });
    }, 30000);

    it('no frena: lo dice y deja vender', async () => {
        caja.entrada = { mensaje: 'Marca tu entrada primero.', frena: false };
        await conProducto();
        expect(screen.getByText('Marca tu entrada primero.')).toBeTruthy();
        await waitFor(() => expect(enviar().disabled).toBe(false), { timeout: 8000 });
    }, 30000);
});
