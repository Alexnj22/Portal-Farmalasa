import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ pedir: null, imprimir: null }));
vi.mock('@nucleo/data/preventas', () => ({ reimprimirVenta: (...a) => m.pedir(...a) }));
vi.mock('../../src/plataforma/impresoraDeLaCaja', () => ({ imprimirTicketDeLaCaja: (...a) => m.imprimir(...a) }));

import BotonReimprimir from '../../src/views/ventas/BotonReimprimir';
import { useToastStore } from '@nucleo/store/toastStore';
import { useStaffStore } from '@nucleo/store/staffStore';

const avisos = [];
const anotado = vi.fn();
const venta = { id: 7, branch_id: 27, tipo_documento: 'FAC', correlativo: '55' };

beforeEach(() => {
    avisos.length = 0; anotado.mockClear();
    useToastStore.setState({ showToast: (...a) => avisos.push(a) });
    useStaffStore.setState({ appendAuditLog: anotado });
    m.pedir = vi.fn(async () => ({ ok: true, ticket: 'T', pago: { efectivo: 20, cambio: 10 }, venta: {} }));
    m.imprimir = vi.fn(async () => {});
});
afterEach(cleanup);
const tocar = () => fireEvent.click(screen.getByRole('button', { name: /Reimprimir/ }));

describe('Reimprimir desde Ventas', () => {
    it('manda a la impresora el ticket que dio la caja y lo anota', async () => {
        render(<BotonReimprimir venta={venta} />);
        tocar();
        await waitFor(() => expect(avisos).toHaveLength(1));
        expect(m.pedir).toHaveBeenCalledWith(7);
        expect(m.imprimir).toHaveBeenCalledWith('T', { efectivo: 20, cambio: 10 });
        expect(avisos[0][0]).toBe('Reimpresa');
        expect(anotado).toHaveBeenCalledTimes(1);
    });

    it('si la caja no da el ticket, no imprime y dice por qué', async () => {
        m.pedir = vi.fn(async () => ({ ok: false, error: 'No puedes reimprimir ventas de otra sucursal.' }));
        render(<BotonReimprimir venta={venta} />);
        tocar();
        await waitFor(() => expect(avisos).toHaveLength(1));
        expect(avisos[0][1]).toContain('otra sucursal');
        expect(m.imprimir).not.toHaveBeenCalled();
    });

    it('sin impresora lo dice y no lo anota como reimpreso', async () => {
        m.imprimir = vi.fn(async () => { throw new Error('x'); });
        render(<BotonReimprimir venta={venta} />);
        tocar();
        await waitFor(() => expect(avisos[0]?.[0]).toBe('No se imprimió'));
        expect(anotado).not.toHaveBeenCalled();
    });

    it('una venta anulada no tiene botón', () => {
        render(<BotonReimprimir venta={venta} anulada />);
        expect(screen.queryByRole('button')).toBeNull();
    });
});
