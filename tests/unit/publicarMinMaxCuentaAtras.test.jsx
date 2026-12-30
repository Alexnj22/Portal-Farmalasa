import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Cerrar el aviso con la ✕ lo quitaba de la vista y a los 5 segundos el Mín/Máx
// se publicaba igual. Aquí corren el hook y el aviso de verdad; la base no.
vi.mock('@nucleo/data/stockParams', async (original) => Object.fromEntries(
    Object.entries(await original()).map(([k, v]) => [k, typeof v === 'function' ? vi.fn(async () => ({ data: [], error: null })) : v])));
vi.mock('@nucleo/data/minmaxRequests', () => ({ fetchSolicitudesDeProducto: vi.fn(async () => ({ data: [], error: null })) }));
vi.mock('@nucleo/data/auth', () => ({ usuarioDeLaSesion: vi.fn(async () => null) }));

const { publicarMinMax } = await import('@nucleo/data/stockParams');
const { useMinMaxData } = await import('@nucleo/hooks/useMinMaxData');
const { default: AvisoMinMax } = await import('../../src/views/productos/tabminmax/AvisoMinMax');

let hook;
function Pantalla({ dialogo = false }) {
    hook = useMinMaxData({ lockedErpId: 1 });
    return <>{dialogo && <div role="dialog" />}{hook.toast && <AvisoMinMax toast={hook.toast} onCerrar={() => hook.setToast(null)} />}</>;
}
const pasan = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const empezar = async (props) => {
    render(<Pantalla {...props} />);
    await pasan(50);
    act(() => hook.startDeferredPublish([7, 8], 2));
    expect(screen.getByText('Publicando 2 borradores en 5 s…')).toBeTruthy();
    await pasan(1000);
};

describe('publicar Mín/Máx con cuenta atrás', () => {
    beforeEach(() => { vi.useFakeTimers(); publicarMinMax.mockClear(); });
    afterEach(() => { cleanup(); vi.useRealTimers(); });

    it.each([
        ['la ✕', () => fireEvent.click(screen.getByRole('button', { name: 'Cancelar y cerrar el aviso' }))],
        ['«Cancelar»', () => fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }))],
        ['Esc', () => fireEvent.keyDown(document.body, { key: 'Escape' })],
    ])('%s cancela y lo dice', async (_n, hacer) => {
        await empezar();
        hacer();
        expect(screen.getByText('Publicación cancelada')).toBeTruthy();
        await pasan(20000);
        expect(publicarMinMax).not.toHaveBeenCalled();
        expect(screen.queryByText('Publicación cancelada')).toBeNull();
    });

    it('sin tocar nada, publica una vez y el aviso dura toda la cuenta', async () => {
        await empezar();
        await pasan(3900);
        expect(screen.getByRole('button', { name: 'Cancelar' })).toBeTruthy();
        expect(publicarMinMax).not.toHaveBeenCalled();
        await pasan(5000);
        expect(publicarMinMax).toHaveBeenCalledTimes(1);
        expect(publicarMinMax).toHaveBeenCalledWith({ p_erp_sucursal_id: 1, p_erp_product_ids: [7, 8] });
    });

    it('empezar otra cuenta deja una sola, y cancelarla las cancela', async () => {
        await empezar();
        act(() => hook.startDeferredPublish(null, 9));
        fireEvent.click(screen.getByRole('button', { name: 'Cancelar y cerrar el aviso' }));
        await pasan(20000);
        expect(publicarMinMax).not.toHaveBeenCalled();
    });

    it('con un diálogo abierto, Esc es del diálogo', async () => {
        await empezar({ dialogo: true });
        fireEvent.keyDown(document.body, { key: 'Escape' });
        await pasan(8000);
        expect(publicarMinMax).toHaveBeenCalledTimes(1);
    });
});
