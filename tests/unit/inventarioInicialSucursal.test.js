import { describe, expect, it, vi, beforeEach } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc } }));

import { faltaEnSucursalInicial } from '@nucleo/utils/inventarioInicial';
import { abrirInventarioInicial, ponerSucursalDeInventarioInicial, sucursalesDeInventarioInicial } from '@nucleo/data/inventarioInicial';

beforeEach(() => rpc.mockReset());

describe('la sucursal del inventario inicial', () => {
    it('dice qué falta para aprobar', () => {
        expect(faltaEnSucursalInicial({ branch_id: null }, null)).toMatch(/de qué sucursal/);
        expect(faltaEnSucursalInicial({ branch_id: null }, [])).toMatch(/Todas las sucursales ya tienen su inventario/);
        expect(faltaEnSucursalInicial({ branch_id: 9 }, [{ id: 9, lista: false }])).toMatch(/no está lista/);
        expect(faltaEnSucursalInicial({ branch_id: 9 }, [{ id: 9, lista: true }])).toBeNull();
        // Sin poder leer la lista no se inventa un freno: la base decide.
        expect(faltaEnSucursalInicial({ branch_id: 9 }, null)).toBeNull();
    });
    it('abre con o sin sucursal, y la cambia después', async () => {
        rpc.mockResolvedValue({ data: 7, error: null });
        await abrirInventarioInicial('Nuevo');
        expect(rpc).toHaveBeenLastCalledWith('inventario_inicial_abrir', { p_nombre: 'Nuevo' });
        await abrirInventarioInicial('Nuevo', 9);
        expect(rpc).toHaveBeenLastCalledWith('inventario_inicial_abrir', { p_nombre: 'Nuevo', p_branch_id: 9 });
        rpc.mockResolvedValue({ data: null, error: { code: 'P0001', message: 'SUCURSAL_YA_TIENE_INVENTARIO' } });
        expect((await ponerSucursalDeInventarioInicial(7, 9)).error).toMatch(/ya tiene otro inventario/);
        expect(await sucursalesDeInventarioInicial(7)).toMatchObject({ sucursales: [] });
    });
});
