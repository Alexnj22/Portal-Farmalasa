// Editar un cliente en la caja: un giro nuevo y una mudanza se resuelven contra
// las listas de verdad, y la ubicación viaja entera o no viaja. Los códigos de
// municipio y distrito sólo significan algo dentro de su padre.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { girosParaEditar, lugarParaEditar, lugarQueNoQuedo, valorDeSelect } from '../../supabase/functions/_shared/erp-clientes.ts';

const DEPTOS = [['9', 'CABAÑAS'], ['13', 'MORAZAN'], ['4', 'CHALATENANGO']];
const MUNIS = { 9: [['20', 'CABAÑAS ESTE'], ['21', 'CABAÑAS OESTE']], 13: [['30', 'MORAZAN NORTE'], ['31', 'MORAZAN SUR']], 4: [['11', 'CHALATENANGO SUR']] };
const DISTS = {
    20: [['5', 'SENSUNTEPEQUE'], ['7', 'SAN ISIDRO']],
    21: [['3', 'ILOBASCO'], ['7', 'TEJUTEPEQUE']],
    30: [['7', 'MEANGUERA'], ['18', 'SAN ISIDRO'], ['19', 'SAN FERNANDO']],
    31: [['7', 'CHILANGA']], 11: [['12', 'SAN FERNANDO']],
};
const ficha = (departamento, municipio, distrito) => ({
    campos: { departamento, municipio, distrito, sel_giro: '55' },
    opciones: { departamento: DEPTOS, municipio: MUNIS[departamento] ?? [], distrito: DISTS[municipio] ?? [], sel_giro: [['55', 'Venta de medicamentos']] },
});
const pedidos = [];
const html = (l) => "<option value='-1'>Seleccione</option>" + l.map(([v, t]) => `<option value='${v}'>${t}</option>`).join('');
vi.stubGlobal('fetch', vi.fn(async (url, { body }) => {
    pedidos.push(String(body));
    const p = new URLSearchParams(body);
    return { text: async () => (String(url).includes('getGiro') ? JSON.stringify([{ id: 88, text: 'Servicios médicos' }])
        : html(p.get('process') === 'getMunicipio' ? MUNIS[p.get('id_departamento')] : DISTS[p.get('id_municipio')])) };
}));
afterEach(() => { pedidos.length = 0; });

describe('lugarParaEditar', () => {
    it('San Isidro de Cabañas a San Isidro de Morazán: el distrito no figura como cambio y su código es otro', async () => {
        const r = await lugarParaEditar('c', ficha('9', '20', '7'), { departamento: 'Morazán', municipio: 'Morazán Norte' });
        expect(r).toEqual({ lugar: { departamento: '13', municipio: '30', distrito: '18' } });
    });
    it('San Fernando, de Chalatenango a Morazán', async () => {
        const r = await lugarParaEditar('c', ficha('4', '11', '12'), { departamento: 'Morazán', municipio: 'Morazán Norte' });
        expect(r.lugar.distrito).toBe('19');
    });
    it('si el distrito no existe en el lugar nuevo, no viaja nada', async () => {
        const r = await lugarParaEditar('c', ficha('9', '20', '7'), { departamento: 'Morazán', municipio: 'Morazán Sur' });
        expect(r.lugar).toBeUndefined();
        expect(r.motivo).toContain('SAN ISIDRO');
    });
    it('si sólo cambia el municipio, el distrito también se vuelve a buscar', async () => {
        const r = await lugarParaEditar('c', ficha('9', '20', '7'), { municipio: 'Cabañas Oeste' });
        expect(r.motivo).toContain('SAN ISIDRO');
    });
    it('si sólo cambia el departamento, el municipio viejo no sirve', async () => {
        const r = await lugarParaEditar('c', ficha('9', '20', '7'), { departamento: 'Morazán' });
        expect(r.motivo).toContain('municipio');
    });
    it('cambian los tres', async () => {
        const r = await lugarParaEditar('c', ficha('13', '30', '18'), { departamento: 'Cabañas', municipio: 'Cabañas Oeste', distrito: 'Ilobasco' });
        expect(r).toEqual({ lugar: { departamento: '9', municipio: '21', distrito: '3' } });
    });
    it('sólo cambia el distrito: no se pide ninguna lista', async () => {
        const r = await lugarParaEditar('c', ficha('9', '20', '7'), { distrito: 'Sensuntepeque' });
        expect(r).toEqual({ lugar: { departamento: '9', municipio: '20', distrito: '5' } });
        expect(pedidos).toEqual([]);
    });
    it('una ficha sin ubicación recibe los tres; sin distrito, se queda sin distrito', async () => {
        const r = await lugarParaEditar('c', ficha('-1', '-1', '-1'), { departamento: 'Morazán', municipio: 'Morazán Norte', distrito: 'San Isidro' });
        expect(r.lugar.distrito).toBe('18');
        const s = await lugarParaEditar('c', ficha('9', '20', ''), { municipio: 'Cabañas Oeste' });
        expect(s).toEqual({ lugar: { departamento: '9', municipio: '21', distrito: '' } });
    });
    it('un código que no está en la lista de la caja no se adivina', async () => {
        const r = await lugarParaEditar('c', ficha('9', '20', '99'), { departamento: 'Morazán', municipio: 'Morazán Norte' });
        expect(r.motivo).toContain('distrito');
    });
    it('sin cambio de ubicación, nada', async () => {
        expect(await lugarParaEditar('c', ficha('9', '20', '7'), { phone: '7000-0000' })).toBeNull();
    });
});

it('la relectura compara los tres niveles', () => {
    const lugar = { departamento: '13', municipio: '30', distrito: '18' };
    expect(lugarQueNoQuedo({ ...lugar }, lugar)).toEqual([]);
    expect(lugarQueNoQuedo({ ...lugar, distrito: '7' }, lugar)).toEqual(['distrito']);
    expect(lugarQueNoQuedo({ ...lugar, distrito: '-1' }, { ...lugar, distrito: '' })).toEqual([]);
});

describe('girosParaEditar', () => {
    it('uno nuevo se busca; el que ya tiene no pide nada', async () => {
        expect(valorDeSelect(await girosParaEditar('c', ficha('9', '20', '7'), 'SERVICIOS MEDICOS'), 'SERVICIOS MEDICOS')).toBe('88');
        pedidos.length = 0;
        expect(await girosParaEditar('c', ficha('9', '20', '7'), 'Venta de medicamentos')).toHaveLength(1);
        expect(await girosParaEditar('c', ficha('9', '20', '7'), undefined)).toHaveLength(1);
        expect(pedidos).toEqual([]);
    });
    it('el que la caja no tiene queda sin resolver', async () => {
        expect(valorDeSelect(await girosParaEditar('c', ficha('9', '20', '7'), 'Minería lunar'), 'Minería lunar')).toBeNull();
    });
});
