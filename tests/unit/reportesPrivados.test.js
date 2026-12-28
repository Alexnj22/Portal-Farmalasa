import { beforeEach, describe, expect, it, vi } from 'vitest';

const almacen = vi.hoisted(() => ({ list: vi.fn(), createSignedUrl: vi.fn() }));
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { storage: { from: () => almacen } } }));

import { leerReportePrivado, listarReportesPrivados, tituloDeReporte } from '@nucleo/data/reportesPrivados';
import { MENU_GROUPS, gruposVisibles } from '@nucleo/constants/menuGroups';
import { MODULE_MAP } from '@nucleo/constants/moduleMap';

const CLAVE = '00000000-0000-4000-8000-000000000000';

beforeEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });

describe('leer un reporte', () => {
    it('lo lee sin pasar por un Blob: el de React Native no tiene .text()', async () => {
        almacen.createSignedUrl.mockResolvedValue({ data: { signedUrl: 'https://x/firmado' }, error: null });
        const blob = vi.fn();
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, text: async () => '<p>hola</p>', blob }));
        expect(await leerReportePrivado(CLAVE)).toEqual({ html: '<p>hola</p>', error: null });
        expect(blob).not.toHaveBeenCalled();
    });

    it('a quien no le toca, el almacén dice que no existe: no es una falla', async () => {
        almacen.createSignedUrl.mockResolvedValue({ data: null, error: { status: 400, message: 'Object not found' } });
        expect(await leerReportePrivado(CLAVE)).toEqual({ html: null, error: null });
    });

    it('si se corta la conexión sí es una falla, y una clave mal escrita no se pide', async () => {
        almacen.createSignedUrl.mockResolvedValue({ data: null, error: { message: 'Network request failed' } });
        expect((await leerReportePrivado(CLAVE)).error).toBeTruthy();
        almacen.createSignedUrl.mockClear();
        expect(await leerReportePrivado('../otro')).toEqual({ html: null, error: null });
        expect(almacen.createSignedUrl).not.toHaveBeenCalled();
    });
});

describe('la lista y su entrada en el menú', () => {
    it('deja sólo los archivos de reporte y los nombra por su fecha', async () => {
        almacen.list.mockResolvedValue({ data: [
            { name: `${CLAVE}.html`, created_at: '2026-03-04T02:00:00Z' }, { name: '.emptyFolderPlaceholder', created_at: null },
        ], error: null });
        const { data } = await listarReportesPrivados();
        expect(data).toEqual([{ clave: CLAVE, creado: '2026-03-04T02:00:00Z' }]);
        // El día de El Salvador, no el de la hora universal.
        expect(tituloDeReporte(data[0])).toBe('Reporte del 3 de marzo de 2026');
    });

    it('sale en el menú sólo con su permiso', () => {
        const grupos = (puede) => gruposVisibles(MENU_GROUPS, MODULE_MAP, puede).map((g) => g.key);
        expect(grupos((k) => k === 'reportes_privados')).toEqual(['reportes']);
        expect(grupos((k) => k !== 'reportes_privados')).not.toContain('reportes');
    });
});
