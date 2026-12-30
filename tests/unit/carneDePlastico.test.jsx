import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import CarneDePlastico from '../../src/components/personal/CarneDePlastico';

const d = vi.hoisted(() => ({ nuevo: vi.fn(), apagar: vi.fn(), lista: vi.fn() }));
vi.mock('@nucleo/data/carnes', () => ({ carneNuevo: d.nuevo, apagarCarneAnterior: d.apagar, fetchCarnesSinEstrenar: d.lista }));

const montar = (mas = {}) => {
    const imprimir = vi.fn().mockResolvedValue();
    render(<CarneDePlastico employeeId="a" nombre="Ana" puedeCambiar imprimir={imprimir} {...mas} />);
    return imprimir;
};
beforeEach(() => { d.nuevo.mockReset(); d.apagar.mockReset(); d.lista.mockReset().mockResolvedValue([]); });

describe('CarneDePlastico', () => {
    it('pregunta antes y imprime el que dio la base', async () => {
        d.nuevo.mockResolvedValue({ valor: 'NUEVO234' });
        const imprimir = montar();
        fireEvent.click(screen.getByRole('button', { name: /Nuevo carné/ }));
        expect(d.nuevo).not.toHaveBeenCalled();
        const si = await screen.findByRole('button', { name: /Dar carné nuevo/ });
        fireEvent.click(si); fireEvent.click(si);
        await waitFor(() => expect(imprimir).toHaveBeenCalledWith('NUEVO234'));
        expect(d.nuevo).toHaveBeenCalledTimes(1);
    });
    it('si no llegó la respuesta, el reintento lleva la misma clave', async () => {
        d.nuevo.mockRejectedValueOnce(new Error('Failed to fetch')).mockResolvedValueOnce({ valor: 'X' });
        montar();
        fireEvent.click(screen.getByRole('button', { name: /Nuevo carné/ }));
        fireEvent.click(await screen.findByRole('button', { name: /Dar carné nuevo/ }));
        await waitFor(() => expect(d.lista).toHaveBeenCalledTimes(2));
        fireEvent.click(await screen.findByRole('button', { name: /Dar carné nuevo/ }));
        await waitFor(() => expect(d.nuevo).toHaveBeenCalledTimes(2));
        expect(d.nuevo.mock.calls[0][1]).toBe(d.nuevo.mock.calls[1][1]);
    });
    it('apagar el anterior sólo sale con uno sin estrenar', async () => {
        d.lista.mockResolvedValue([{ employee_id: 'a', desde: '2026-12-30T04:00:00Z' }]);
        montar();
        expect(await screen.findByRole('button', { name: /Apagar el anterior/ })).toBeTruthy();
    });
    it('sin permiso no lee ni ofrece cambiarlo', () => {
        montar({ puedeCambiar: false });
        expect(screen.queryByRole('button', { name: /Nuevo carné/ })).toBeNull();
        expect(d.lista).not.toHaveBeenCalled();
    });
    it('una lectura que falla se dice', async () => {
        d.lista.mockRejectedValue(new Error('x'));
        montar();
        expect(await screen.findByText(/No se pudo leer si tiene un carné nuevo/)).toBeTruthy();
    });
});
