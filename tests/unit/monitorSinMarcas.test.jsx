// Sin marcas que sirvan, el Monitor no cuenta ni juzga a nadie (2026-12-27):
// decía «Pendientes 3» y «Sin marcar» en cada persona con la lectura fallida.
import React from 'react';
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const marcas = { alDia: null, sinLeer: true, vencida: true, refrescar: () => {} };
vi.mock('@nucleo/hooks/useMarcasEnVivo', () => ({ useMarcasEnVivo: () => marcas }));
vi.mock('@nucleo/context/AuthContext', () => {
    const s = { user: { id: 'e1', branchId: 1 }, hasPermission: () => true, getScope: () => 'ALL' };
    return { useAuth: () => s, useAuthSiHay: () => s };
});
const { default: Monitor } = await import('../../src/views/AttendanceMonitorView');
const { useStaffStore } = await import('@nucleo/store/staffStore');

const abrir = (m) => {
    Object.assign(marcas, m);
    useStaffStore.setState({ branches: [{ id: 1, name: 'Salud 1' }], shifts: [],
        employees: ['ANA LOPEZ', 'LUIS PAZ'].map((name, i) => ({ id: `e${i}`, name, code: String(i), branchId: 1, status: 'ACTIVO', attendance: [] })) });
    render(<MemoryRouter><Monitor /></MemoryRouter>);
};
const tarjeta = (rotulo) => screen.getAllByText(rotulo).map((e) => e.closest('button[aria-pressed]')).find(Boolean);
afterEach(cleanup);

it('nunca se leyó: «—» en todo menos el total, y la gente sin estado', () => {
    abrir({ alDia: null, sinLeer: true, vencida: true });
    expect(tarjeta('Total').textContent).toContain('2');
    for (const r of ['En turno', 'Horas extra', 'En pausa', 'Con atraso', 'Pendientes']) expect(tarjeta(r).textContent).toContain('—');
    expect(screen.queryByText(/sin marcar/i)).toBeNull();
    expect(screen.queryByText('Último')).toBeNull();
    expect(screen.getAllByText('No se pudieron leer las marcas.')).toHaveLength(1);
});

it('las de hace un rato vencieron: tampoco cuentan', () => {
    abrir({ alDia: new Date(), sinLeer: true, vencida: true });
    expect(tarjeta('Pendientes').textContent).toContain('—');
    expect(screen.queryByText(/Lo que ves puede estar atrasado/)).toBeNull();
});

it('un filtro elegido antes de la falla no deja la lista vacía', () => {
    abrir({ alDia: new Date(), sinLeer: false, vencida: false });
    fireEvent.click(tarjeta('En turno'));
    expect(screen.getByText('Sin empleados en esta categoría')).toBeTruthy();
    cleanup();
    abrir({ alDia: null, sinLeer: true, vencida: true });
    expect(tarjeta('En turno').disabled).toBe(true);
    expect(screen.queryByText('Sin empleados en esta categoría')).toBeNull();
});

it('una lectura fallida con marcas recientes sigue contando', () => {
    abrir({ alDia: new Date(), sinLeer: true, vencida: false });
    expect(tarjeta('En turno').textContent).toContain('0');
    expect(screen.getByText(/Lo que ves puede estar atrasado/)).toBeTruthy();
});

it('la app usa la misma regla', () => {
    const f = readFileSync('apps/mobile/app/monitor.js', 'utf8');
    expect(f).toContain('const sinDato = vencida || !alDia;');
    expect(f).toContain('sinDato ? sinEstado(fila) : fila');
});
