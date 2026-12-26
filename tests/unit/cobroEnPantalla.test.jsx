import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

// La pantalla de verdad con una caja de mentira: se toca lo que toca quien cobra.
const caja = vi.hoisted(() => ({ p: null, ventas: [], entrada: null, enviar: null, cobrar: null, estado: null, tarda: 0, permiso: () => true }));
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
    cobroEncendido: async () => (typeof caja.encendido === 'function' ? caja.encendido() : caja.encendido),
    fetchRecordatorioDeEntrada: async () => caja.entrada,
    ensayarCobro: async () => ({ ok: true, totales: { total: total(caja.p.venta), gravado: total(caja.p.venta), iva: 0, exento: 0, descuento: 0, retencion: 0 } }),
    enviarPreventaDirecta: (...a) => caja.enviar(...a),
    cobrarPreventa: (...a) => caja.cobrar(...a),
    estadoDelCobro: (...a) => caja.estado(...a),
}));
vi.mock('@nucleo/data/bolsas', async (orig) => ({ ...(await orig()), estadoDeCaja: async () => ({ abierta: true, cortes: [] }) }));
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u', name: 'ANA LOPEZ', branchId: 27 }, hasPermission: (m, q) => caja.permiso(m, q), getScope: () => 'BRANCH' }) }));
vi.mock('../../src/plataforma/impresoraDeLaCaja', () => ({ imprimirTicketDeLaCaja: async () => { caja.impresos += 1; } }));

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
    Object.assign(caja, { encendido: true, impresos: 0, permiso: () => true, ventas: [], entrada: null, tarda: 0, p: { id: 117, estado: 'viva', externo_ref: '12', customer_id: null, cobrada_at: null, venta: armar([{ producto_id: 1, cantidad: 2 }]) } });
    caja.estado = vi.fn(async () => ({ ok: true, estado: 'sin_cobro' }));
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

describe('si no se sabe si la sucursal cobra aquí', () => {
    const cobrar = () => document.querySelector('[data-accion-enviar]');
    const SIN_LEER = 'No se pudo comprobar si esta sucursal cobra aquí.';
    const APAGADO = 'El cobro todavía no está conectado.';

    it('cobrando: no cobra, no dice que está apagado, y al reintentar sigue', async () => {
        caja.encendido = null;
        render(pantalla(ticket()));
        expect(await screen.findByText(SIN_LEER, {}, { timeout: 8000 })).toBeTruthy();
        await listo('Escribe lo recibido');
        recibido('20');
        await act(() => espera(300));
        expect(cobrar().disabled).toBe(true);
        F2();
        expect(caja.cobrar).not.toHaveBeenCalled();
        expect(screen.queryByText(APAGADO)).toBeNull();
        expect(screen.queryByText('Revisar cobro en la caja')).toBeNull();
        caja.encendido = true;
        fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
        await waitFor(() => expect(cobrar().disabled).toBe(false), { timeout: 8000 });
        expect(screen.queryByText(SIN_LEER)).toBeNull();
    }, 30000);

    it('mientras se lee no dice que está apagado', async () => {
        caja.encendido = () => new Promise(() => {});
        render(pantalla(ticket()));
        await listo('Escribe lo recibido');
        expect(screen.queryByText(APAGADO)).toBeNull();
        expect(screen.queryByText(SIN_LEER)).toBeNull();
        expect(cobrar().disabled).toBe(true);
    }, 30000);

    it('apagado de verdad: igual que siempre', async () => {
        caja.encendido = false;
        render(pantalla(ticket()));
        expect(await screen.findByText(APAGADO, {}, { timeout: 8000 })).toBeTruthy();
        expect(screen.getByText('Revisar cobro en la caja')).toBeTruthy();
        expect(screen.queryByText(SIN_LEER)).toBeNull();
    }, 30000);

    it('venta rápida: lo avisa y deja mandarla a la caja', async () => {
        caja.encendido = null;
        render(<MemoryRouter><PreventaView enKiosco onCobrarYa={() => {}} /></MemoryRouter>);
        expect(await screen.findByText(SIN_LEER, {}, { timeout: 8000 })).toBeTruthy();
        expect(screen.queryByText('Mandarla a la cola')).toBeNull();
        caja.encendido = true;
        fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
        expect(await screen.findByText('Mandarla a la cola')).toBeTruthy();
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

    // ── Sólo NO_SE_COBRO asegura que no se cobró (2026-12-24) ─────────────
    const tocarCobrar = async () => {
        render(pantalla(ticket()));
        await waitFor(() => expect(document.getElementById('cantidad-1-1')).toBeTruthy(), { timeout: 8000 });
        await listo('Escribe lo recibido');
        recibido('20');
        await listo('Cobrar $5.00');
        await waitFor(() => expect(document.querySelector('[data-accion-enviar]').disabled).toBe(false), { timeout: 8000 });
        F2();
    };
    const boton = (n) => screen.findByRole('button', { name: n }, { timeout: 8000 });
    const sinCobrar = () => { expect(document.querySelector('[data-accion-enviar]')).toBeNull(); F2(); fireEvent.keyDown(window, { key: 'F8' }); };

    it.each([['NO_SE_SABE'], ['UNO_NUEVO'], [undefined]])('con %s no se sabe: no deja cobrar otra vez y se puede revisar', async (codigo) => {
        caja.cobrar = vi.fn(async () => ({ ok: false, codigo, error: 'algo', intento: 'i-1' }));
        await tocarCobrar();
        await screen.findByRole('heading', { name: 'No se sabe si se cobró' }, { timeout: 8000 });
        sinCobrar();
        expect(caja.cobrar).toHaveBeenCalledTimes(1);
        expect(avisos.some((a) => a[0] === 'No se cobró')).toBe(false);
        await waitFor(() => expect(document.activeElement.textContent).toBe('Revisar si se cobró'), { timeout: 8000 });
        // Sigue sin saberse: se queda igual.
        caja.estado = vi.fn(async () => ({ ok: true, estado: 'no_se_sabe' }));
        fireEvent.click(await boton('Revisar si se cobró'));
        await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Última vez'), { timeout: 8000 });
        expect(caja.estado).toHaveBeenCalledWith(117, { intento: 'i-1' });
        // Sí se cobró: la pantalla de cobrada, sin cobrar otra vez.
        caja.estado = vi.fn(async () => ({ ok: true, estado: 'cobrada', ya_cobrada: true, total: 5, efectivo: 20, vuelto: 15, pago: 'contado' }));
        fireEvent.click(await boton('Revisar si se cobró'));
        await screen.findByText('Venta cobrada', {}, { timeout: 8000 });
        expect(document.body.textContent).toContain('$15.00');
        expect(caja.cobrar).toHaveBeenCalledTimes(1);
    }, 30000);

    it('si al revisar no se cobró, vuelve la venta con lo escrito y ya se puede cobrar', async () => {
        const bien = caja.cobrar;
        caja.cobrar = vi.fn(async () => ({ ok: false, codigo: 'NO_SE_SABE', intento: 'i-2' }));
        await tocarCobrar();
        fireEvent.click(await boton('Revisar si se cobró'));
        await listo('Cobrar $5.00');
        expect(avisos.at(-1)[0]).toBe('No se cobró');
        caja.cobrar = bien;
        F2();
        await waitFor(() => expect(caja.ventas).toHaveLength(1), { timeout: 8000 });
    }, 30000);

    it('no se pudo revisar: lo dice y sigue sin dejar cobrar', async () => {
        caja.cobrar = vi.fn(async () => ({ ok: false, codigo: 'EN_CURSO', intento: 'i-3' }));
        await tocarCobrar();
        await screen.findByRole('heading', { name: 'Se está cobrando' }, { timeout: 8000 });
        caja.estado = vi.fn(async () => ({ ok: false, error: 'red' }));
        fireEvent.click(await boton('Revisar si se cobró'));
        await waitFor(() => expect(screen.getByRole('status').textContent).toContain('No se pudo revisar'), { timeout: 8000 });
        sinCobrar();
        expect(caja.cobrar).toHaveBeenCalledTimes(1);
    }, 30000);

    it('NO_SE_COBRO sí lo dice, y deja cobrar', async () => {
        caja.cobrar = vi.fn(async () => ({ ok: false, codigo: 'NO_SE_COBRO', error: 'No se pudo conectar con la caja.' }));
        await tocarCobrar();
        await waitFor(() => expect(avisos).toHaveLength(1), { timeout: 8000 });
        expect(avisos[0].slice(0, 2)).toEqual(['No se cobró', 'No se pudo conectar con la caja.']);
        await listo('Cobrar $5.00');
    }, 30000);

    it('ya no está en la caja: no dice que no se cobró', async () => {
        caja.cobrar = vi.fn(async () => ({ ok: false, codigo: 'NO_SE_COBRO', no_en_caja: true, error: 'Esa preventa ya no está en la caja.' }));
        await tocarCobrar();
        await waitFor(() => expect(avisos).toHaveLength(1), { timeout: 8000 });
        expect(avisos[0].slice(0, 2)).toEqual(['Ya no está en la caja', 'Revisa allá si la cobraron o la borraron. No hagas otra venta igual hasta saberlo.']);
    }, 30000);

    it('guardada con tarjeta: se termina con tarjeta y no con el efectivo escrito', async () => {
        const guardada_con = { pago: 'tarjeta', total: 5, terminal: 'Promerica', boleta: '001234' };
        caja.cobrar = vi.fn(async (_i, _e, _p, _d, o) => (o.conLaGuardada ? { ok: true, total: 5, efectivo: 5, vuelto: 0, pago: 'tarjeta' }
            : { ok: false, codigo: 'GUARDADA_CON_OTRA_FORMA', guardada_con, error: 'x' }));
        await tocarCobrar();
        await screen.findByText('Tarjeta · Promerica · boleta 001234', {}, { timeout: 8000 });
        const texto = document.body.textContent;
        expect(texto).toContain('No se cobró con Efectivo.');
        expect(texto).toContain('No pases otra vez la tarjeta.');
        expect(texto).toContain('avisa a Soporte antes de terminar');
        fireEvent.click(await boton('Terminar con Tarjeta'));
        await screen.findByText('Venta cobrada', {}, { timeout: 8000 });
        expect(caja.cobrar).toHaveBeenLastCalledWith(117, 5, 'tarjeta', {}, { conLaGuardada: true });
    }, 30000);

    it('guardada en efectivo: pide lo recibido, y un «no» al terminar no la da por no cobrada', async () => {
        caja.cobrar = vi.fn(async (_i, _e, _p, _d, o) => (o.conLaGuardada ? { ok: false, codigo: 'NO_SE_COBRO', error: 'No se pudo leer la preventa.' }
            : { ok: false, codigo: 'GUARDADA', error: 'La caja no la finalizó.' }));
        await tocarCobrar();
        caja.estado = vi.fn(async () => ({ ok: true, estado: 'guardada', guardada_con: { pago: 'contado', total: 5 } }));
        await waitFor(() => expect(document.activeElement?.name).toBe('recibido'), { timeout: 8000 });
        const terminar = await boton('Escribe lo recibido');
        expect(terminar.disabled).toBe(true);
        recibido('10');
        fireEvent.keyDown(document.activeElement, { key: 'Enter' });
        await waitFor(() => expect(caja.cobrar).toHaveBeenLastCalledWith(117, 10, 'contado', {}, { conLaGuardada: true }), { timeout: 8000 });
        await screen.findByText('No se pudo leer la preventa.', {}, { timeout: 8000 });
        expect(screen.getByRole('heading', { name: 'Falta terminar el cobro' })).toBeTruthy();
        expect(avisos.some((a) => a[0] === 'No se cobró')).toBe(false);
    }, 30000);

    it('guardada a crédito con el copago en tarjeta: dice con qué se pagó y que no se pase otra vez', async () => {
        caja.estado = vi.fn(async () => ({ ok: true, estado: 'guardada', guardada_con: { pago: 'credito', total: 5, copago: { monto: 2.34, forma_pago: 'TARJETA', boleta: '001234' } } }));
        render(pantalla(ticket()));
        await screen.findByText('$2.34 · Tarjeta · boleta 001234', {}, { timeout: 8000 });
        expect(screen.getByText('No pases otra vez la tarjeta.')).toBeTruthy();
        expect(await boton('Terminar con Crédito')).toBeTruthy();
    }, 30000);

    it('al tocar Cobrar resulta que la cobraron en la caja: lo dice y no imprime', async () => {
        caja.cobrar = vi.fn(async () => ({ ok: true, ya_cobrada: true, en_la_caja: true, referencia: '12', total: 5, ticket: null, copago: null }));
        await tocarCobrar();
        await screen.findByText('Esta venta se cobró en la caja. No se cobró otra vez.', {}, { timeout: 8000 });
        expect(caja.impresos).toBe(0);
        expect(screen.queryByText('Imprimir ticket')).toBeNull();
    }, 30000);

    it('al abrir una venta en duda se ve antes de pasar la tarjeta', async () => {
        caja.estado = vi.fn(async () => ({ ok: true, estado: 'no_se_sabe' }));
        render(pantalla(ticket()));
        await screen.findByRole('heading', { name: 'No se sabe si se cobró' }, { timeout: 8000 });
        sinCobrar();
        expect(caja.cobrar).not.toHaveBeenCalled();
    }, 30000);

    it('al abrir una ya cobrada no se imprime sola: se ofrece', async () => {
        caja.estado = vi.fn(async () => ({ ok: true, estado: 'cobrada', ya_cobrada: true, total: 5, efectivo: 5, vuelto: 0, pago: 'tarjeta', ticket: 'x' }));
        render(pantalla(ticket()));
        await screen.findByText('Esta venta ya estaba cobrada. No se cobró otra vez.', {}, { timeout: 8000 });
        expect(caja.impresos).toBe(0);
        fireEvent.click(await boton('Imprimir ticket'));
        await waitFor(() => expect(caja.impresos).toBe(1));
    }, 30000);
});
