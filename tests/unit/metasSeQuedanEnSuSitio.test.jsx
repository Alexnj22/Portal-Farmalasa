// @vitest-environment jsdom
import fs from 'node:fs';
import React, { useState } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCargaEnSuSitio } from '@nucleo/hooks/useCargaEnSuSitio';
import { ajustesQueSiguen, metasDelMesEnCurso, seguirPendientes, ymHoySV, ymSumar } from '@nucleo/utils/metasUtils';

const datos = vi.hoisted(() => ({ rows: [], confirmarMeta: null, fetchMetasRows: null, aprobarMeta: null, devolverMeta: null, confirmarMetasLote: null, aprobarMetaPorAutorizacion: null }));
vi.mock('@nucleo/data/metas', () => ({
    fetchMetasRows: (...a) => datos.fetchMetasRows(...a),
    fetchMetasCambios: async () => [],
    fetchMetasHistorico: async () => [],
    explicarMetasPropuestas: async () => [],
    fetchAutorizadores: async () => [{ id: 'g1', name: 'Gerente De Prueba' }],
    confirmarMeta: (...a) => datos.confirmarMeta(...a),
    aprobarMeta: (...a) => datos.aprobarMeta(...a),
    devolverMeta: (...a) => datos.devolverMeta(...a),
    confirmarMetasLote: (...a) => datos.confirmarMetasLote(...a), aprobarMetasLote: vi.fn(), aprobarMetaPorAutorizacion: vi.fn(),
    aprobarMetasPorAutorizacionLote: vi.fn(), generarPropuestas: vi.fn(),
}));
vi.mock('../../src/views/metas/ExplicacionMeta', () => ({ default: () => null }));
const { default: TabConfirmacion } = await import('../../src/views/metas/TabConfirmacion');

const SIG = ymSumar(ymHoySV(), 1);
const fila = (id, extra = {}) => ({ id, branch_id: id, year_month: SIG, monto_base: 1000, monto_meta: 1000, monto_propuesto: 1000, monto_recuperacion: 0, estado: 'propuesta', ...extra });
const cambiar = (id, extra) => { datos.rows = datos.rows.map((r) => (r.id === id ? { ...r, ...extra } : r)); };

function Vista(props) {
    const [k, setK] = useState(0);
    return <TabConfirmacion salaNombre={(id) => `Sucursal ${id}`} canEdit canApprove={false} reloadKey={k} onChanged={() => setK((n) => n + 1)} {...props} />;
}
const tarjeta = (id) => screen.getByRole('article', { name: new RegExp(`^Sucursal ${id}:`) });
const boton = (id, nombre) => within(tarjeta(id)).getByRole('button', { name: nombre });

beforeEach(() => {
    datos.rows = [fila(1), fila(2), fila(3)];
    datos.fetchMetasRows = vi.fn(async () => datos.rows);
    datos.confirmarMeta = vi.fn(async ({ id, monto }) => { cambiar(id, { estado: 'confirmada_supervisor', monto_base: monto, monto_meta: monto }); });
});
afterEach(cleanup);

describe('confirmar una meta no mueve la pantalla', () => {
    it('la tarjeta cambia en su sitio: ni esqueleto, ni otra tarjeta, y el foco en ella', async () => {
        render(<Vista />);
        await screen.findByText('Sucursal 2', { selector: 'h1,h2,h3,h4' });
        const antes = screen.getAllByRole('article');
        fireEvent.click(boton(3, 'Subir 1%'));
        fireEvent.click(boton(3, 'Subir 1%'));
        // La relectura queda en el aire: es cuando antes salía el esqueleto.
        let llegar;
        datos.fetchMetasRows = vi.fn(() => new Promise((ok) => { llegar = () => ok(datos.rows); }));
        await act(async () => { boton(2, 'Confirmar').focus(); fireEvent.click(boton(2, 'Confirmar')); });
        expect(screen.getAllByRole('article')).toEqual(antes);
        expect(boton(2, 'Confirmando…').disabled).toBe(true);
        expect(boton(1, 'Confirmar').disabled).toBe(false);
        // Lo que se mueve mientras relee también se conserva.
        fireEvent.click(boton(1, 'Bajar 1%'));
        document.activeElement?.blur();
        await act(async () => llegar());

        expect(screen.getAllByRole('article')).toEqual(antes);
        expect(tarjeta(2).getAttribute('aria-label')).toContain('Espera aprobación');
        expect(document.activeElement).toBe(tarjeta(2));
        expect(datos.fetchMetasRows).toHaveBeenCalledTimes(1);
        expect(within(tarjeta(3)).getByRole('slider').value).toBe('2');
        expect(within(tarjeta(1)).getByRole('slider').value).toBe('-1');
        expect(within(tarjeta(2)).getByRole('slider').value).toBe('0');
    });

    it('si la relectura falla, la lista sigue y se puede reintentar', async () => {
        render(<Vista />);
        await waitFor(() => tarjeta(2));
        fireEvent.click(boton(1, 'Subir 1%'));
        datos.fetchMetasRows = vi.fn(async () => { throw new Error('sin red'); });
        await act(async () => { fireEvent.click(boton(2, 'Confirmar')); });
        expect(screen.getAllByRole('article')).toHaveLength(3);
        expect(within(tarjeta(2)).getByText(/Quedó guardado, pero no se pudo actualizar/)).toBeTruthy();
        // Ya está confirmada: no se puede confirmar dos veces desde la lista vieja.
        expect(boton(2, 'Confirmar').disabled).toBe(true);
        expect(within(tarjeta(1)).getByRole('slider').value).toBe('1');
        datos.fetchMetasRows = vi.fn(async () => datos.rows);
        await act(async () => { fireEvent.click(boton(2, 'Reintentar')); });
        expect(tarjeta(2).getAttribute('aria-label')).toContain('Espera aprobación');
        expect(screen.queryByText(/no se pudo actualizar/i)).toBeNull();
        expect(within(tarjeta(1)).getByRole('slider').value).toBe('1');
    });

    it('si no se pudo guardar, nada cambia y se puede volver a intentar', async () => {
        render(<Vista />);
        await waitFor(() => tarjeta(2));
        fireEvent.click(boton(2, 'Subir 1%'));
        datos.confirmarMeta = vi.fn(async () => { throw new Error('no'); });
        await act(async () => { fireEvent.click(boton(2, 'Confirmar')); });
        expect(datos.fetchMetasRows).toHaveBeenCalledTimes(1);
        expect(boton(2, 'Confirmar').disabled).toBe(false);
        expect(within(tarjeta(2)).getByRole('slider').value).toBe('1');
    });

    it('al devolver, lo dice el botón de devolver y no el de aprobar', async () => {
        datos.rows = [fila(1, { estado: 'confirmada_supervisor' }), fila(2, { estado: 'confirmada_supervisor' })];
        datos.devolverMeta = vi.fn(async ({ id }) => cambiar(id, { estado: 'devuelta' }));
        render(<Vista canApprove />);
        await waitFor(() => tarjeta(1));
        const antes = screen.getAllByRole('article');
        await act(async () => { fireEvent.click(boton(2, 'Devolver')); });
        fireEvent.change(within(tarjeta(2)).getByRole('textbox'), { target: { value: 'quedó baja' } });
        let llegar;
        datos.fetchMetasRows = vi.fn(() => new Promise((ok) => { llegar = () => ok(datos.rows); }));
        await act(async () => { fireEvent.click(boton(2, 'Devolver con esta nota')); });
        expect(boton(2, 'Devolviendo…').disabled).toBe(true);
        expect(boton(2, 'Aprobar').disabled).toBe(true);
        await act(async () => llegar());
        expect(screen.getAllByRole('article')).toEqual(antes);
        expect(tarjeta(2).getAttribute('aria-label')).toContain('Devuelta');
        expect(document.activeElement).toBe(tarjeta(2));
    });

    it('confirmar todas tampoco cambia la lista', async () => {
        datos.confirmarMetasLote = vi.fn(async (items) => { for (const i of items) cambiar(i.id, { estado: 'confirmada_supervisor' }); });
        render(<Vista />);
        await waitFor(() => tarjeta(1));
        const antes = screen.getAllByRole('article');
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Confirmar (las 3|todas)/ })); });
        expect(screen.getAllByRole('article')).toEqual(antes);
        for (const id of [1, 2, 3]) expect(tarjeta(id).getAttribute('aria-label')).toContain('Espera aprobación');
        expect(document.activeElement).toBe(screen.getByRole('group', { name: /^Meta general/ }));
    });

    it('una falla vieja no sale en la siguiente que se confirma', async () => {
        render(<Vista />);
        await waitFor(() => tarjeta(2));
        datos.fetchMetasRows = vi.fn(async () => { throw new Error('sin red'); });
        await act(async () => { fireEvent.click(boton(2, 'Confirmar')); });
        datos.fetchMetasRows = vi.fn(() => new Promise(() => {}));
        await act(async () => { fireEvent.click(boton(1, 'Confirmar')); });
        expect(within(tarjeta(1)).queryByText(/no se pudo actualizar/)).toBeNull();
        expect(boton(1, 'Confirmando…').disabled).toBe(true);
    });

    it('la del mes en curso que se aprueba se queda a la vista', async () => {
        const HOY = ymHoySV();
        datos.rows = [fila(1, { year_month: HOY, estado: 'confirmada_supervisor' }), fila(2, { year_month: HOY, estado: 'confirmada_supervisor' }), fila(3, { year_month: HOY, estado: 'oficial' })];
        datos.aprobarMeta = vi.fn(async ({ id }) => cambiar(id, { estado: 'oficial' }));
        render(<Vista canApprove />);
        await waitFor(() => tarjeta(1));
        expect(screen.getAllByRole('article')).toHaveLength(2);
        await act(async () => { fireEvent.click(boton(1, 'Devolver')); });
        fireEvent.change(within(tarjeta(1)).getByRole('textbox'), { target: { value: 'quedó baja' } });
        await act(async () => { fireEvent.click(boton(2, 'Aprobar')); });
        expect(screen.getAllByRole('article')).toHaveLength(2);
        expect(tarjeta(2).getAttribute('aria-label')).toContain('Oficial');
        // El panel de la otra, con lo escrito, sigue abierto.
        expect(within(tarjeta(1)).getByRole('textbox').value).toBe('quedó baja');
    });
});

describe('las reglas, en el núcleo', () => {
    it('sólo se va el ajuste de la que cambió', () => {
        const antes = [fila(1), fila(2), fila(3), fila(4)];
        const ahora = [fila(1), fila(2, { estado: 'confirmada_supervisor' }), fila(3, { monto_base: 900 })];
        expect(ajustesQueSiguen({ 1: 3, 2: 1, 3: 2, 4: 5 }, antes, ahora)).toEqual({ 1: 3 });
        expect(ajustesQueSiguen({ 1: 3 }, null, ahora)).toEqual({});
    });
    it('las seguidas son las que faltaban, no las que ya eran oficiales', () => {
        const rows = [fila(1), fila(2, { estado: 'oficial' })];
        const s = seguirPendientes(null, rows, SIG);
        expect([...s]).toEqual([1]);
        expect(metasDelMesEnCurso([fila(1, { estado: 'oficial' }), rows[1]], SIG, s).map((r) => r.id)).toEqual([1]);
    });
});

describe('la carga que no quita lo que hay', () => {
    it('otra clave pide el esqueleto; lo que devolvió la escritura gana a una lectura en camino', async () => {
        const pedidos = [];
        const pedir = () => new Promise((ok) => { pedidos.push(ok); });
        const { result, rerender } = renderHook((p) => useCargaEnSuSitio(pedir, p), { initialProps: { clave: 'a', vuelta: 0 } });
        await act(async () => pedidos[0]('a1'));
        expect(result.current.datos).toBe('a1');
        rerender({ clave: 'a', vuelta: 1 });
        expect([result.current.cargando, result.current.datos]).toEqual([false, 'a1']);
        act(() => result.current.poner('guardado'));
        await act(async () => pedidos[1]('vieja'));
        expect(result.current.datos).toBe('guardado');
        const deA = result.current.poner;
        rerender({ clave: 'b', vuelta: 1 });
        expect([result.current.cargando, result.current.datos]).toEqual([true, null]);
        // Se guardó algo de «a» y ya se está viendo «b»: no la deja cargando.
        act(() => deA('tarde'));
        await act(async () => pedidos[2]('b1'));
        expect(result.current.datos).toBe('b1');
    });
});

// La app no se monta aquí: se mira su código, como en `abonoSinLeer`.
describe('la app tampoco se rearma', () => {
    const app = (f) => fs.readFileSync(`apps/mobile/${f}`, 'utf8');
    it('al guardar no se cambia la llave de la pestaña', () => {
        const m = app('app/metas.js');
        for (const p of ['Tablero', 'Bono', 'Semestral', 'Gastos', 'Confirmacion', 'Historico']) {
            expect(m).toMatch(new RegExp(`<${p} vuelta=\\{llave\\}`));
        }
    });
    it('Confirmación conserva los ajustes de las demás y deja reintentar', () => {
        const c = app('componentes/metas/Confirmacion.js');
        expect(c).toMatch(/ajustesQueSiguen\(a, antes, nuevas\)/);
        expect(c).not.toMatch(/setAjustes\(\{\}\)/);
        expect(c).toMatch(/SinActualizar motivo=\{sinActualizar\}/);
    });
});
