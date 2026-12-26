import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';

const st = vi.hoisted(() => ({}));
vi.mock('@nucleo/store/staffStore', () => ({ useStaffStore: (f) => f(st) }));
import AjusteEnCaja from '../../src/views/inventario/AjusteEnCaja';

const mov = (id, estado) => ({ id: `m${id}`, erp_product_id: id, producto: `Producto ${id}`, is_vencidos: false, sentido: 'AJUSTE', estado, lineas: [{ lote: 'AB12', vence: '2028-01-01', unidades: 7 }] });
const montar = async (movimientos, inicial) => {
    Object.assign(st, {
        fetchConteoCaja: vi.fn(async () => ({ movimientos })),
        fetchConteoCajaResumen: vi.fn(async () => ({ por_autorizar: { productos: 2, entran: 14, salen: 0 }, abierta_ahora: false, maximo_abierta: 20, por_minuto: 20, historia: [], medidos_despues: [], inicial })),
        autorizarPrimeroDelInicial: vi.fn(async () => ({ ok: true })), confirmarPrimeroDelInicial: vi.fn(async () => ({ ok: true })),
    });
    render(<AjusteEnCaja conteoId="c" puedeReintentar />);
    await screen.findByLabelText('Pasos del ajuste');
};
const todos = () => screen.queryByRole('button', { name: /^Autorizar 2 productos/ });

describe('primero un producto, en la pantalla', () => {
    it('un conteo normal se autoriza entero', async () => {
        await montar([mov(1, 'POR_AUTORIZAR'), mov(2, 'POR_AUTORIZAR')], null);
        expect(todos()).toBeTruthy();
    });
    it('el inicial ofrece uno solo', async () => {
        await montar([mov(1, 'POR_AUTORIZAR'), mov(2, 'POR_AUTORIZAR')], { estado: 'FALTA', movimiento_id: 'm1' });
        expect(todos()).toBe(null);
        fireEvent.click(screen.getByRole('button', { name: 'Cargar el primero' }));
        fireEvent.click(await screen.findByRole('button', { name: 'Cargar este producto' }));
        expect(st.autorizarPrimeroDelInicial).toHaveBeenCalledWith('c', 'm1');
    });
    it('confirmar exige marcar que se vio', async () => {
        await montar([mov(1, 'HECHO'), mov(2, 'POR_AUTORIZAR')], { estado: 'POR_CONFIRMAR', movimiento_id: 'm1' });
        fireEvent.click(screen.getByRole('button', { name: 'Ya lo vi en la caja' }));
        const d = within(await screen.findByRole('dialog'));
        const boton = d.getByRole('button', { name: 'Confirmar' });
        expect(boton.disabled).toBe(true);
        fireEvent.click(d.getByRole('checkbox')); fireEvent.click(boton);
        expect(st.confirmarPrimeroDelInicial).toHaveBeenCalledWith('c', 'm1');
    });
    it('al terminar muestra lo que no coincide', async () => {
        await montar([mov(1, 'HECHO')], { estado: 'CONFIRMADO', confirmado_at: '2026-12-24T16:00:00Z', confirmado_por: { id: 'e', nombre: 'Ana Paz' }, por_comparar: true,
            comparado_at: '2026-12-24T17:00:00Z', comparados: 2, distintos: [{ producto_id: 9, producto: 'Suero', contado: 7, caja: 14 }] });
        expect(screen.getByText('Contado 7 · En la caja 14')).toBeTruthy();
        expect(screen.getByText('Ana Paz')).toBeTruthy();
    });
});
