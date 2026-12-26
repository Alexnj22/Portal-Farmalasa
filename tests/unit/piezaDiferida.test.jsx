// Lo que se baja al usarse (2026-12-24): si no llega, no puede romper la entrada
// ni darse por visto; si la persona ya está trabajando, no le tapa la pantalla.
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

const s = vi.hoisted(() => ({ vistas: null, marcadas: [] }));
vi.mock('@nucleo/data/novedades', () => ({
    fetchMisVistas: () => s.vistas(),
    marcarVistas: async (c) => { s.marcadas.push(...c); return c.length; },
}));

const version = vi.hoisted(() => ({ marcar: null }));
vi.mock('@nucleo/utils/versionNueva', async (orig) => ({ ...(await orig()), marcarVersionNueva: (...a) => version.marcar(...a) }));

import AvisoNovedadesDiferido from '../../src/components/layout/AvisoNovedadesDiferido';
import { direccionDeReintento, esFalloDeFondo, moduloDe, traerDeFondo, usePiezaDiferida } from '../../src/plataforma/piezaDiferida';

const espera = (ms) => act(() => new Promise((ok) => { setTimeout(ok, ms); }));
const entrar = (mas = {}) => render(<MemoryRouter><AvisoNovedadesDiferido empId="e1" roleId={2} hasPermission={() => true} {...mas} /></MemoryRouter>);
const aviso = () => screen.queryByRole('dialog', { name: 'Hay novedades' });

beforeEach(() => { localStorage.clear(); s.marcadas = []; version.marcar = vi.fn(); s.vistas = async () => new Set(); });
afterEach(cleanup);

describe('el aviso de novedades', () => {
    it('sale después de entrar, y queda visto sólo al salir de él', async () => {
        entrar();
        await waitFor(() => expect(aviso()).toBeTruthy());
        expect(s.marcadas).toEqual([]);
        fireEvent.click(screen.getByText('Ahora no'));
        expect(s.marcadas).toHaveLength(1);
        expect(s.marcadas[0]).toMatch(/^entrada:/);
    });

    it('si la persona ya empezó a usar el portal, no le tapa la pantalla ni queda visto', async () => {
        let responder;
        s.vistas = () => new Promise((ok) => { responder = ok; });
        entrar();
        await waitFor(() => expect(responder).toBeTruthy());
        fireEvent.keyDown(document.body, { key: 'a' });
        await act(async () => { responder(new Set()); });
        await espera(50);
        expect(aviso()).toBeNull();
        expect(s.marcadas).toEqual([]);
    });

    it('sin permiso no se baja nada', async () => {
        s.vistas = vi.fn(async () => new Set());
        entrar({ hasPermission: () => false });
        await espera(50);
        expect(s.vistas).not.toHaveBeenCalled();
    });
});

describe('una pieza que no llega', () => {
    it('de fondo: no lanza y se reconoce su fallo, sólo el suyo', async () => {
        const callado = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const error = new TypeError('Failed to fetch dynamically imported module');
        await expect(traerDeFondo(() => Promise.reject(error))).resolves.toBeNull();
        expect(esFalloDeFondo(error)).toBe(true);
        expect(esFalloDeFondo(new TypeError('otro'))).toBe(false);
        expect(esFalloDeFondo(undefined)).toBe(false);
        callado.mockRestore();
    });

    it('la que abrió la persona: lo dice, y «Reintentar» la trae', async () => {
        const callado = vi.spyOn(console, 'error').mockImplementation(() => {});
        const traer = vi.fn().mockRejectedValueOnce(new Error('red')).mockResolvedValue({ default: () => <p>La foto</p> });
        const Vista = () => {
            const { Pieza, fallo, reintentar } = usePiezaDiferida(traer);
            if (Pieza) return <Pieza />;
            return fallo ? <button onClick={reintentar}>Reintentar</button> : <p>Cargando</p>;
        };
        const { unmount } = render(<Vista />);
        fireEvent.click(await screen.findByText('Reintentar'));
        expect(await screen.findByText('La foto')).toBeTruthy();
        unmount();
        render(<Vista />);   // la segunda fila ya no espera
        expect(screen.getByText('La foto')).toBeTruthy();
        expect(traer).toHaveBeenCalledTimes(2);
        callado.mockRestore();
    });

    it('el primer fallo se queda en su lugar; el segundo ya avisa de la versión nueva', async () => {
        const callado = vi.spyOn(console, 'error').mockImplementation(() => {});
        const errores = [new Error('uno'), new Error('dos')];
        let n = 0;
        const traer = () => Promise.reject(errores[n++]);
        const Vista = () => { const { fallo, reintentar } = usePiezaDiferida(traer); return fallo ? <button onClick={reintentar}>Reintentar</button> : <p>Cargando</p>; };
        render(<Vista />);
        const boton = await screen.findByText('Reintentar');
        expect(version.marcar).not.toHaveBeenCalled();
        fireEvent.click(boton);
        await waitFor(() => expect(version.marcar).toHaveBeenCalledExactlyOnceWith({ bloqueado: true }));
        expect(errores.map(esFalloDeFondo)).toEqual([true, false]);
        callado.mockRestore();
    });

    it('la segunda vez pide otra dirección, y sólo de este sitio', () => {
        const falla = (u) => new TypeError(`Failed to fetch dynamically imported module: ${u}`);
        expect(direccionDeReintento(falla('https://portal.test/assets/Foto-a1.js'), 1, 'https://portal.test')).toBe('https://portal.test/assets/Foto-a1.js?r=1');
        expect(direccionDeReintento(falla('https://portal.test/assets/Foto-a1.js?r=1'), 2, 'https://portal.test')).toBe('https://portal.test/assets/Foto-a1.js?r=2');
        expect(direccionDeReintento(falla('https://otro.test/x.js'), 1, 'https://portal.test')).toBeNull();
        expect(direccionDeReintento(new TypeError('Importing a module script failed.'), 1, 'https://portal.test')).toBeNull();
    });

    it('encuentra la pieza aunque la compilación la junte con otras', () => {
        const dentro = Object.defineProperty({ default: 'Foto' }, Symbol.toStringTag, { value: 'Module' });
        expect(moduloDe({ default: 'Foto' }).default).toBe('Foto');
        expect(moduloDe({ Foto: 'x', Foto$1: dentro, Icono: () => null }).default).toBe('Foto');
        expect(moduloDe({ Icono: () => null })).toBeNull();
    });
});
