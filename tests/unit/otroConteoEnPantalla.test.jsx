// @vitest-environment jsdom
// «Pedir otro conteo» (2026-12-10): con el permiso de Ajustar, cada sucursal que
// ya contó lleva «Otro conteo» (cuadre o no) y la tarjeta «Otro conteo a todas»;
// el motivo es obligatorio y va a `pedirOtroConteo` con los ids de las filas.
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const permisos = new Set();
vi.mock('@nucleo/context/AuthContext', () => ({
    useAuth: () => ({ user: { id: '7' }, hasPermission: (m, a) => permisos.has(`${m}.${a}`) }),
}));
vi.mock('@nucleo/store/staffStore', () => ({ useStaffStore: (sel) => sel({ employees: [] }) }));
vi.mock('@nucleo/store/toastStore', () => ({ useToastStore: { getState: () => ({ showToast: vi.fn() }) } }));
vi.mock('@nucleo/data/requests', () => ({ aplicarMovimientoInventarioEnErp: vi.fn() }));

const pedirOtroConteo = vi.fn(async () => ({ data: 2, error: null }));
const consulta = {
    id: 'c1', erp_product_id: 9, nombre: 'Acetaminofén 500', motivo: null, created_at: '2026-12-10T15:00:00Z', origen: 'manual',
    salas: [
        { id: 's1', erp_sucursal_id: 4, sala: 'Salud 4', estado: 'DESCUADRE', diferencia: -50 },
        { id: 's2', erp_sucursal_id: 3, sala: 'Salud 3', estado: 'CUADRA', diferencia: 0 },
        { id: 's3', erp_sucursal_id: 7, sala: 'Salud 5', estado: 'PENDIENTE' },
    ],
};
vi.mock('@nucleo/data/consultasExistencia', async (orig) => {
    const real = await orig();
    return {
        ...real,
        fetchConsultasExistencia: async () => ({ data: [consulta], error: null }),
        fetchGruposDeConsultas: async () => ({ data: [], error: null }),
        pedirOtroConteo: (...a) => pedirOtroConteo(...a),
    };
});

const { default: TabConsultasExistencia } = await import('../../src/views/inventario/TabConsultasExistencia');

beforeEach(() => { permisos.clear(); pedirOtroConteo.mockClear(); });

describe('pedir otro conteo en Consultas de existencia', () => {
    it('sin el permiso de Ajustar no aparece', async () => {
        render(<TabConsultasExistencia />);
        await screen.findByText('Acetaminofén 500');
        expect(screen.queryByText('Otro conteo')).toBeNull();
        expect(screen.queryByText(/Otro conteo a todas/)).toBeNull();
    });

    it('por sucursal en las que ya contaron, y a todas con su motivo', async () => {
        permisos.add('requests_inventario.can_approve');
        render(<TabConsultasExistencia />);
        await screen.findByText('Acetaminofén 500');
        // Salud 4 (descuadre) y Salud 3 (cuadra); Salud 5 todavía no contó.
        expect(screen.getAllByText('Otro conteo')).toHaveLength(2);
        fireEvent.click(screen.getByText(/Otro conteo a todas \(2\)/));
        await screen.findByText(/¿por qué se cuenta otra vez\?/);
        fireEvent.change(screen.getByPlaceholderText('Ej.: se ingresó por error'), { target: { value: 'se ingresó por error' } });
        fireEvent.click(screen.getByText('Pedir conteo'));
        await waitFor(() => expect(pedirOtroConteo).toHaveBeenCalledTimes(1));
        const [ids, motivo] = pedirOtroConteo.mock.calls[0];
        expect([...ids].sort()).toEqual(['s1', 's2']);
        expect(motivo).toBe('se ingresó por error');
    });
});
