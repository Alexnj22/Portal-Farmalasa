import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const datos = vi.hoisted(() => ({ listarReportesPrivados: vi.fn() }));
vi.mock('@nucleo/data/reportesPrivados', async (original) => ({ ...(await original()), ...datos }));
vi.mock('../../src/components/GlassViewLayout', () => ({ default: ({ title, children }) => <main><h1>{title}</h1>{children}</main> }));
vi.mock('@nucleo/supabaseClient', () => ({ supabase: {} }));

import ReportesPrivadosView from '../../src/views/ReportesPrivadosView';

const CLAVE = '00000000-0000-4000-8000-000000000000';
const pintar = () => render(
    <MemoryRouter initialEntries={['/reportes']}>
        <Routes>
            <Route path="/reportes" element={<ReportesPrivadosView />} />
            <Route path="/reporte/:clave" element={<p>Reporte abierto</p>} />
        </Routes>
    </MemoryRouter>,
);

describe('la pantalla de reportes', () => {
    beforeEach(() => { vi.resetAllMocks(); });

    it('tocar un reporte lo abre', async () => {
        datos.listarReportesPrivados.mockResolvedValue({ data: [{ clave: CLAVE, creado: '2026-03-04T02:00:00Z' }], error: null });
        pintar();
        fireEvent.click(await screen.findByText('Reporte del 3 de marzo de 2026'));
        expect(await screen.findByText('Reporte abierto')).toBeTruthy();
    });

    it('sin reportes lo dice, y una falla no se lee como lista vacía', async () => {
        datos.listarReportesPrivados.mockResolvedValue({ data: [], error: null });
        const { unmount } = pintar();
        expect(await screen.findByText('Sin reportes')).toBeTruthy();
        unmount();
        datos.listarReportesPrivados.mockRejectedValue(new Error('sin red'));
        pintar();
        expect(await screen.findByText('No se pudo cargar la lista')).toBeTruthy();
        expect(screen.queryByText('Sin reportes')).toBeNull();
    });
});
