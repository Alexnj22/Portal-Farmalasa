import React from 'react';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';

/* Diferencias de caja: «no hay» y «no se pudo leer» no son lo mismo
 * (2026-12-26). Con la lectura caída, la pantalla decía «No queda nada por
 * anotar» y dejaba resolver sobre datos a medias. */
const rpc = vi.fn();
// Cualquier otra tabla que lea el detalle contesta vacío.
const vacia = new Proxy(function () {}, {
    get: (_, k) => (k === 'then' ? (ok) => ok({ data: [], error: null }) : () => vacia),
});
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc: (...a) => rpc(...a), from: () => vacia } }));
vi.mock('@nucleo/context/AuthContext', () => {
    const a = () => ({ hasPermission: () => true, getScope: () => 'ALL', user: { id: 'u', name: 'ANA' } });
    return { useAuth: a, useAuthSiHay: a };
});

const { default: useDiasConDiferencia } = await import('@nucleo/hooks/useDiasConDiferencia');
const { fetchEstadosDeDiferenciaDeCortes } = await import('@nucleo/data/bolsas');
const { pendientesDeRegistrar } = await import('@nucleo/utils/diferenciasDeCaja');
const { default: DiasConDiferencia } = await import('../../src/components/cortes/DiasConDiferencia');
const { default: AsentarDiferencias } = await import('../../src/components/cortes/AsentarDiferencias');
const { default: CorteDetalleModal } = await import('../../src/components/cortes/CorteDetalleModal');

const FALLO = { data: null, error: { message: 'timeout' } };
const RESUMEN = { id: 9, via: 'REPONE', monto: -5, asignado: 5, abonado: 5, abonos_sin_asentar: 1 };
const DIA = {
    branch_id: 1, fecha: '2026-12-20', neto: -5, cortes_del_dia: 1,
    cortes: [{ id: 70, hora: '13:00:00', estado: 'CONFIRMADO', tramo: -5, diferencias: [RESUMEN] }],
};
const RESOLUCION = {
    ...RESUMEN, corte_id: 70, branch_id: 1, fecha: '2026-12-20', causa: 'Se revisó',
    personas: [], abonos: [{ id: 3, monto: 5, nombre: 'ANA' }],
};
const responder = (tabla) => rpc.mockImplementation(async (f) => {
    const r = tabla[f];
    return (typeof r === 'function' ? r() : r) ?? { data: [], error: null };
});
const BIEN = {
    get_dias_con_diferencia: { data: [DIA], error: null },
    get_cortes_diferencias: { data: [RESOLUCION], error: null },
};

beforeEach(() => { rpc.mockReset(); vi.spyOn(console, 'error').mockImplementation(() => {}); });

const montar = () => renderHook(() => useDiasConDiferencia({ activo: true, hasta: '2026-12-26' }));

describe('useDiasConDiferencia', () => {
    it('con las dos lecturas bien, entrega los días y lo que falta anotar', async () => {
        responder(BIEN);
        const { result } = montar();
        expect(result.current.leido).toBe(false);
        await waitFor(() => expect(result.current.leido).toBe(true));
        expect(result.current.error).toBeNull();
        expect(result.current.dias).toHaveLength(1);
        expect(pendientesDeRegistrar(result.current.resoluciones)).toHaveLength(1);
    });

    for (const caida of ['get_cortes_diferencias', 'get_dias_con_diferencia']) {
        it(`si falla ${caida}, lo dice, no entrega datos a medias y se puede reintentar`, async () => {
            responder({ ...BIEN, [caida]: FALLO });
            const { result } = montar();
            await waitFor(() => expect(result.current.leido).toBe(true));
            expect(result.current.error).toBeTruthy();
            expect(result.current.dias).toEqual([]);
            expect(result.current.resoluciones).toEqual([]);

            responder(BIEN);
            await act(() => result.current.recargar());
            expect(result.current.error).toBeNull();
            expect(result.current.dias).toHaveLength(1);
        });
    }

    it('una lectura vieja que falla tarde no pisa a la nueva', async () => {
        let soltar;
        const lenta = new Promise((r) => { soltar = r; });
        responder({ ...BIEN, get_cortes_diferencias: () => lenta });
        const { result } = montar();
        responder(BIEN);
        await act(() => result.current.recargar());
        await act(async () => { soltar(FALLO); await lenta; });
        expect(result.current.error).toBeNull();
        expect(result.current.dias).toHaveLength(1);
    });
});

describe('las pantallas con la lectura caída', () => {
    it('la lista de días avisa y ofrece volver a intentar', () => {
        const otra = vi.fn();
        render(<DiasConDiferencia error={{ message: 'x' }} onCambio={otra} />);
        expect(screen.queryByText('Sin faltantes pendientes')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
        expect(otra).toHaveBeenCalledTimes(1);
    });

    it('«Anotar en la caja» no dice que no queda nada', () => {
        const { rerender } = render(<AsentarDiferencias abierto diferencias={[]} noSeLeyo onHecho={() => {}} />);
        expect(screen.queryByText(/No queda ninguna diferencia/)).toBeNull();
        expect(screen.getByRole('button', { name: 'Volver a intentar' })).toBeTruthy();
        rerender(<AsentarDiferencias abierto diferencias={[]} onHecho={() => {}} />);
        expect(screen.getByText(/No queda ninguna diferencia/)).toBeTruthy();
    });

    it('el detalle del corte no ofrece resolver hasta saber qué se hizo', async () => {
        const corte = {
            id: 70, tipo: 'C', estado: 'CONFIRMADO', branch_id: 1, fecha: '2026-12-20', hora: '13:00:00',
            empleado_texto: 'ANA', total_declarado: 95, diferencia_erp: -5, tk_total_caja: 100, tramo: -5, acumulado: -5,
        };
        responder({ get_cortes_diferencias: FALLO });
        render(<MemoryRouter><CorteDetalleModal corte={corte} onClose={() => {}} /></MemoryRouter>);
        await screen.findByText('No se pudo leer si esta diferencia ya se resolvió.');
        expect(screen.queryByRole('button', { name: /Resolver el faltante/ })).toBeNull();

        responder({ get_cortes_diferencias: { data: [], error: null } });
        fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
        await screen.findByRole('button', { name: /Resolver el faltante/ });
    });

    it('Bolsas no toma una lectura a medias por buena', async () => {
        responder({ ...BIEN, get_cortes_diferencias: FALLO });
        expect(await fetchEstadosDeDiferenciaDeCortes({ desde: '2026-12-20', hasta: '2026-12-20' })).toBeNull();
        responder(BIEN);
        expect((await fetchEstadosDeDiferenciaDeCortes({ desde: '2026-12-20', hasta: '2026-12-20' })).get(70).estado).toBe('por_registrar');
    });

    // Las pantallas de la app no se pueden pintar aquí: se comprueba que cada
    // una mire si la lectura falló y ofrezca repetirla.
    it('cada pantalla de la app que usa las diferencias mira el fallo', () => {
        const dir = path.resolve('apps/mobile/app');
        const usan = fs.readdirSync(dir).filter((f) => f.endsWith('.js'))
            .map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')])
            .filter(([, t]) => t.includes('useDiasConDiferencia({'));
        expect(usan.length).toBeGreaterThanOrEqual(4);
        for (const [f, t] of usan) {
            const pide = t.match(/const \{([^}]*)\} = useDiasConDiferencia\(/)?.[1] ?? '';
            expect(pide, f).toMatch(/\berror\b/);
            expect(pide, f).toMatch(/\bleido\b/);
            expect(t, f).toContain('Volver a intentar');
        }
    });
});
