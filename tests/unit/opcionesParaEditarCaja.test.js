// La pantalla de editar de la caja trae sólo el giro que la ficha ya tiene y
// los municipios del departamento que ya tiene. Estas pruebas fijan que un
// giro nuevo o una mudanza se resuelvan igual, sin tocar la caja de verdad.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { opcionesParaEditar, valorDeSelect } from '../../supabase/functions/_shared/erp-clientes.ts';

const FICHA = {
    campos: { departamento: '4', municipio: '10', distrito: '7', sel_giro: '55' },
    opciones: {
        departamento: [['4', 'CHALATENANGO'], ['9', 'CABAÑAS']],
        municipio: [['10', 'CHALATENANGO SUR']],
        distrito: [['7', 'CHALATENANGO']],
        sel_giro: [['55', 'Venta al por menor de medicamentos']],
    },
};
const pedidos = [];
const caja = () => vi.stubGlobal('fetch', vi.fn(async (url, { body }) => {
    pedidos.push(`${String(url).split('/').pop()}?${body}`);
    const p = new URLSearchParams(body);
    const texto = String(url).includes('getGiro') ? JSON.stringify([{ id: 88, text: 'Servicios médicos' }, { id: 89, text: 'Servicios médicos veterinarios' }])
        : p.get('process') === 'getMunicipio' ? "<option value='-1'>Seleccione</option><option value='21'>CABAÑAS OESTE</option>"
            : "<option value='7'>TEJUTEPEQUE</option><option value='3'>ILOBASCO</option>";
    return { text: async () => texto };
}));
afterEach(() => { vi.unstubAllGlobals(); pedidos.length = 0; });

describe('opcionesParaEditar', () => {
    it('un giro nuevo se busca en la caja', async () => {
        caja();
        const op = await opcionesParaEditar('c', FICHA, { giro: 'SERVICIOS MEDICOS' });
        expect(valorDeSelect(op.sel_giro, 'SERVICIOS MEDICOS')).toBe('88');
        expect(pedidos).toHaveLength(1);
    });
    it('una mudanza trae los municipios y distritos del lugar nuevo', async () => {
        caja();
        const op = await opcionesParaEditar('c', FICHA, { departamento: 'Cabañas', municipio: 'Cabañas Oeste', distrito: 'Ilobasco' });
        expect(valorDeSelect(op.municipio, 'Cabañas Oeste')).toBe('21');
        expect(valorDeSelect(op.distrito, 'Ilobasco')).toBe('3');
        // El mismo código es otro lugar: Chalatenango ya no se puede elegir.
        expect(valorDeSelect(op.distrito, 'Chalatenango')).toBeNull();
        expect(pedidos.at(-1)).toContain('id_municipio=21');
    });
    it('lo que ya está a la vista no pide nada', async () => {
        caja();
        const op = await opcionesParaEditar('c', FICHA, { phone: '7000-0000', giro: 'Venta al por menor de medicamentos', distrito: 'Chalatenango' });
        expect(op).toEqual(FICHA.opciones);
        expect(pedidos).toEqual([]);
    });
    it('un giro que la caja no tiene queda sin resolver', async () => {
        caja();
        const op = await opcionesParaEditar('c', FICHA, { giro: 'Minería lunar' });
        expect(valorDeSelect(op.sel_giro, 'Minería lunar')).toBeNull();
    });
});
