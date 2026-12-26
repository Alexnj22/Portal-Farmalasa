// Caja y bolsas: una lectura que falla nunca se ve como «no hubo nada», ni
// sale una etiqueta con un monto que no es.
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const falla = new Set();
const llamadas = [];
const respuestas = {};
const consulta = (nombre) => {
    llamadas.push(nombre);
    const q = new Proxy(() => {}, { get: (_, k) => (k === 'then'
        ? (ok, mal) => Promise.resolve(falla.has(nombre) ? { data: null, error: { message: 'Failed to fetch' } } : { data: respuestas[nombre] ?? [], error: null, count: 0 }).then(ok, mal)
        : () => q) });
    return q;
};
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { from: consulta, rpc: consulta, channel: () => consulta('canal'), removeChannel: () => {}, functions: { invoke: async () => ({ data: null, error: { message: 'x' } }) } } }));
const sesion = { user: { id: 'e1', name: 'ANA', branchId: 1, branch_id: 1 }, hasPermission: (k) => k !== 'bolsas', getScope: () => 'BRANCH' };
vi.mock('@nucleo/context/AuthContext', () => ({ useAuth: () => sesion, useAuthSiHay: () => sesion }));
const imprimir = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock('@nucleo/utils/ticketPrint', () => ({ imprimirDocumento: imprimir }));

const bolsas = await import('@nucleo/data/bolsas');
const cortes = await import('@nucleo/data/cortes');
const { default: useCerrarBolsa } = await import('@nucleo/hooks/useCerrarBolsa');
const { default: DetalleDeBolsa } = await import('../../src/components/bolsas/DetalleDeBolsa');
const { useStaffStore } = await import('@nucleo/store/staffStore');
const { default: MiCajaView } = await import('../../src/views/MiCajaView');

const BOLSA = { id: 1, folio: 'LP-1', corte_id: null, branch_id: 1, fecha: '2026-12-20', hora: '21:00:00', caja: 'MI CAJA', estado: 'ABIERTA', monto_inicial: 100 };

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); falla.clear(); llamadas.length = 0; imprimir.mockClear(); for (const k of Object.keys(respuestas)) delete respuestas[k]; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('lo que no se pudo leer es null, nunca una lista vacía', async () => {
    ['get_cheques_de_bolsa', 'get_salidas_de_bolsa', 'get_por_depositar', 'get_bolsas_con_diferencia', 'caja_movimientos_portal', 'get_corte_turno'].forEach((n) => falla.add(n));
    expect(await bolsas.fetchChequesDeBolsa(1)).toBeNull();
    expect(await bolsas.fetchSalidasDeBolsa(1)).toBeNull();
    expect(await bolsas.fetchPorDepositar()).toBeNull();
    expect(await bolsas.fetchBolsasConDiferencia()).toBeNull();
    expect(await bolsas.fetchMovimientosDelPortal(1, '2026-12-20')).toBeNull();
    expect(await cortes.fetchTurnoDelCorte(1)).toBeNull();
});

it('un rango de ventas con un tramo caído no se da por completo', async () => {
    falla.add('get_ventas_por_forma_de_pago');
    expect(await cortes.fetchVentasPorPago({ desde: '2026-12-01', hasta: '2026-12-31' })).toBeNull();
});

describe('la etiqueta de una bolsa', () => {
    const mandar = async () => { const { result } = renderHook(() => useCerrarBolsa({})); let r; await act(async () => { r = await result.current.reimprimirEtiqueta(BOLSA); }); return r; };
    it.each([['get_cheques_de_bolsa'], ['get_salidas_de_bolsa']])('sin leer %s no sale, ni se marca impresa', async (n) => {
        falla.add(n);
        expect(await mandar()).toBe(false);
        expect(imprimir).not.toHaveBeenCalled();
        expect(llamadas.some((x) => /marcar.*etiqueta/.test(x))).toBe(false);
    });
    it('con todo leído, sale', async () => {
        expect(await mandar()).toBe(true);
        expect(imprimir).toHaveBeenCalledTimes(1);
    });
});

it('el detalle de la bolsa no inventa el saldo si no leyó las salidas', async () => {
    falla.add('get_salidas_de_bolsa');
    render(<DetalleDeBolsa sala="La Popular" onClose={() => {}} bolsa={BOLSA} />);
    expect(await screen.findByText('No se pudo leer lo que salió de esta bolsa.')).toBeTruthy();
    expect(screen.queryByText('Sin salidas')).toBeNull();
    falla.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a intentar' }));
    expect(await screen.findByText('Sin salidas')).toBeTruthy();
});

describe('Mi caja', () => {
    const abrir = () => {
        respuestas.caja_estado = { ok: true, abierta: true, turno_corriendo: true, dia: '2026-12-20', efectivo: 100, cortes: [] };
        respuestas.cortes_caja_aperturas = [{ branch_id: 1 }];
        useStaffStore.setState({ branches: [{ id: 1, name: 'Salud 1' }] });
        render(<MemoryRouter initialEntries={['/?sala=1']}><MiCajaView /></MemoryRouter>);
    };
    it('si no leyó los movimientos, lo dice y no parece un día sin movimientos', async () => {
        falla.add('caja_movimientos_portal');
        abrir();
        expect(await screen.findByText(/no lo anotes otra vez/)).toBeTruthy();
        expect(screen.queryByText(/Todavía no se ha movido efectivo/)).toBeNull();
    });
    it('leído y vacío, sigue diciendo que no hubo', async () => {
        abrir();
        expect(await screen.findByText(/Todavía no se ha movido efectivo/)).toBeTruthy();
        expect(screen.queryByText(/no lo anotes otra vez/)).toBeNull();
    });
});
