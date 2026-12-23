import { beforeEach, describe, expect, it, vi } from 'vitest';

const caja = vi.hoisted(() => ({ agregarPresentacion: vi.fn(), ocultarPresentacion: vi.fn(), fijarPreciosDeProducto: vi.fn(), guardarCopiaDeFicha: vi.fn() }));
vi.mock('../../supabase/functions/_shared/erp-ficha.ts', () => ({
    agregarPresentacion: caja.agregarPresentacion, ocultarPresentacion: caja.ocultarPresentacion,
    numeroLibre: (id, usados, tipos) => (!usados.includes(id) ? id : tipos.find(t => !usados.includes(t.erp_id))?.erp_id ?? null),
}));
vi.mock('../../supabase/functions/_shared/erp-regulado.ts', () => ({ fijarPreciosDeProducto: caja.fijarPreciosDeProducto }));
vi.mock('../../supabase/functions/_shared/ficha-copia.ts', () => ({ guardarCopiaDeFicha: caja.guardarCopiaDeFicha }));

import { lectorDeLotes, prepararPresentaciones, presentacionesPorPreparar, presentacionPara, quedaSinNumero, unSoloRegular } from '../../supabase/functions/_shared/presentacionesDeLaCarga.ts';
import { lineaDelSobre } from '../../supabase/functions/_shared/compraSobre.ts';
import { preciosTrasCompra } from '../../supabase/functions/_shared/preciosDeCompra.ts';

const TIPOS = [{ erp_id: 9, nombre_erp: 'CAJA' }, { erp_id: 38, nombre_erp: 'CAJA' }];
const FILA = { product_id: 5, id_prp: 100, tipo_erp: 9, descripcion: '1X1', unidades: 1, codigo: '750', precios: [9.42, 8, 7.5, 7, 6.5, 6, 0.01], oculta: false };
/** Una base de mentira: cada tabla devuelve sus filas, sin importar los filtros. */
const base = ({ filas = [FILA], tipos = TIPOS, lotes = [], fijo = null } = {}) => {
    const tabla = (data) => { const q = { data, error: null }; for (const f of ['select', 'eq', 'in', 'limit']) q[f] = () => q; return q; };
    return {
        from: (t) => tabla(t === 'presentacion_tipo_erp' ? tipos : filas),
        rpc: async (f) => ({ data: f === 'lotes_en_existencia_json' ? structuredClone(lotes) : fijo, error: null }),
    };
};
const R = { descripcion: 'PRODUCTO', cantidad: 4, precio: 5, descuento: 0, exento: false };
const decision = (venta, presentaciones = [{ id: '100', unidad: 1, costo: 4.8, precio: 9.42, nombre: 'CAJA' }]) =>
    ({ tipo: 'producto', producto: { id: 5, nombre: 'P', perecedero: false, regulado: false, presentaciones }, factor: 1, lote: null, vence: null, venta });
const QUEDA = [{ existencia: 3, vineta: 9.42, vineta_unidades: 1, vineta_confirmada: true }];

const renglon = async (admin, venta, { dijo = null, leer = lectorDeLotes(admin), renglon: i = 0, pres } = {}) => {
    let dec = decision(venta, pres), res = lineaDelSobre(i, R, dec);
    const e = await presentacionPara(admin, dec, res.linea, dijo, leer);
    if (e.dec !== dec) res = lineaDelSobre(i, R, e.dec);
    return { ...e, x: { renglon: i, descripcion: 'P', linea: res.linea, ...res.detalle, eleccion: e.eleccion } };
};
const calculo = (regular) => [preciosTrasCompra({
    product_id: 5, nombre: 'P', regla: { descuento_1: 10, vip: 15, clinica: 20 }, regulares: new Map([[-1, regular]]), nuevas: new Set([-1]), costoUnidad: 5,
    presentaciones: [9, -1].map(id_presentacion => ({ id_presentacion, descripcion: '1X1', factor: 1, costo: 4.8, precios: { vineta: 9.42, descuento_1: 8, vip: 7.5, clinica: 7, mayoreo: 6.5, premium: 6, precio_7: 0.01 } })),
})];

describe('la presentación de cada renglón', () => {
    beforeEach(() => Object.values(caja).forEach(f => f.mockReset()));

    it('sin precio nuevo y con una sola, no lee nada ni muestra nada', async () => {
        const e = await renglon({ rpc: () => { throw new Error('leyó'); } }, null);
        expect(e.eleccion).toBeNull();
    });
    it('queda del precio viejo: la línea va a una nueva con el Regular de la compra', async () => {
        const { x } = await renglon(base({ lotes: QUEDA }), 9.71);
        expect(x.linea).toMatchObject({ id_presentacion: 'NUEVA', venta: '9.7100', compra: '5.0000' });
        expect(x.venta_anterior).toBe(9.42);
    });
    it('no se sabe: la línea se queda y el renglón frena', async () => {
        const e = await renglon(base({ lotes: [{ ...QUEDA[0], vineta_confirmada: false }] }), 9.71);
        expect(e.problema).toBe('Quedan 3 en existencia. ¿Son del precio de $9.42?');
        expect(e.x.linea.id_presentacion).toBe('100');
    });
    it('contestar lo resuelve: «sí» crea otra, «no» actualiza la que hay', async () => {
        const admin = base({ lotes: [{ ...QUEDA[0], vineta_confirmada: false }] });
        expect((await renglon(admin, 9.71, { dijo: { quedan: { '9.42': true } } })).x.linea.id_presentacion).toBe('NUEVA');
        const no = await renglon(admin, 9.71, { dijo: { quedan: { '9.42': false } } });
        expect([no.problema, no.eleccion.como, no.x.linea.id_presentacion]).toEqual([undefined, 'actualiza', '100']);
    });
    it('con el precio fijo de una promoción no se mete', async () => {
        expect((await renglon(base({ lotes: QUEDA, fijo: 7 }), 9.71)).eleccion).toBeNull();
    });
    it('una oculta con otro código de barras no se usa', async () => {
        const otra = { ...FILA, id_prp: 101, tipo_erp: 38, oculta: true };
        expect((await renglon(base({ lotes: QUEDA, filas: [FILA, otra] }), 9.71)).x.linea.id_presentacion).toBe('101');
        expect((await renglon(base({ lotes: QUEDA, filas: [FILA, { ...otra, codigo: '999' }] }), 9.71)).x.linea.id_presentacion).toBe('NUEVA');
    });
    it('dos renglones con dos Regular en la misma presentación se frenan', () => {
        const l = (venta) => ({ renglon: 1, descripcion: 'P', linea: { bandera: 'PRODUCTO', id_producto: '5', id_presentacion: '100', venta } });
        expect(unSoloRegular([l('9.42'), l('9.71')], 5307)).toHaveLength(1);
        expect(unSoloRegular([l('9.42'), l('9.42')], 5307)).toHaveLength(0);
    });
});

describe('crear o mostrar la presentación', () => {
    beforeEach(() => { Object.values(caja).forEach(f => f.mockReset()); caja.guardarCopiaDeFicha.mockResolvedValue(1); });

    it('dos renglones del mismo producto y precio piden una sola, con sus siete precios', async () => {
        const admin = base({ lotes: QUEDA });
        const a = await renglon(admin, 9.71), b = await renglon(admin, 9.71, { renglon: 1 });
        const { preparar, problemas } = await presentacionesPorPreparar(admin, [a.x, b.x], calculo(9.71));
        expect(problemas).toEqual([]);
        expect(preparar).toHaveLength(1);
        // Mayoreo Plus no tiene porcentaje: queda como en la de su tamaño.
        expect(preparar[0]).toMatchObject({ accion: 'crear', tipo: 38, regular: 9.71, costo: 5, precios: [9.71, 8.75, 8.25, 7.8, 6.5, 6, 0.01] });
    });
    it('sin número libre para otra, se dice en la revisión y no se manda', async () => {
        const admin = base({ lotes: QUEDA, tipos: TIPOS.slice(0, 1) });
        const a = await renglon(admin, 9.71);
        const r = await presentacionesPorPreparar(admin, [a.x], calculo(9.71));
        expect(r.preparar).toEqual([]);
        expect(r.problemas[0].texto).toMatch(/ya no admite otra/);
    });
    it('al mandar, el número real llega a la compra, al reparto y al registro', async () => {
        const admin = base({ lotes: QUEDA });
        const { x } = await renglon(admin, 9.71);
        const { preparar } = await presentacionesPorPreparar(admin, [x], calculo(9.71));
        caja.agregarPresentacion.mockResolvedValue({ idPp: 38, idPrp: '777' });
        caja.fijarPreciosDeProducto.mockResolvedValue({});
        const otra = { ...x.linea, id_producto: '6' };
        const envio = {
            cookie: 'c', sobre: { json_arr: JSON.stringify([x.linea, otra]) }, lineas: [structuredClone(x.linea)],
            revision: { preparar, renglones: [x], reparto: [{ erp_product_id: 5, id_presentacion: 'NUEVA', unidad: 1, venta: '9.7100' }] },
        };
        await prepararPresentaciones(admin, envio);
        expect(JSON.parse(envio.sobre.json_arr).map(l => l.id_presentacion)).toEqual(['777', 'NUEVA']);
        expect([envio.lineas[0], envio.revision.renglones[0].linea, envio.revision.reparto[0]].map(l => l.id_presentacion)).toEqual(['777', '777', '777']);
        expect(caja.fijarPreciosDeProducto).toHaveBeenCalledWith('c', 5, [{ idPp: 38, idPrp: '777', precios: preparar[0].precios }]);
    });
    it('si fallan sus precios: reintenta una vez, la oculta y no manda', async () => {
        const admin = base({ lotes: QUEDA });
        const { x } = await renglon(admin, 9.71);
        const { preparar } = await presentacionesPorPreparar(admin, [x], calculo(9.71));
        caja.agregarPresentacion.mockResolvedValue({ idPp: 38, idPrp: '777' });
        caja.fijarPreciosDeProducto.mockRejectedValue(new Error('sin precios'));
        caja.ocultarPresentacion.mockResolvedValue({ id: 5 });
        const envio = { cookie: 'c', sobre: { json_arr: JSON.stringify([x.linea]) }, lineas: [], revision: { preparar, renglones: [] } };
        await expect(prepararPresentaciones(admin, envio)).rejects.toThrow('sin precios');
        expect(caja.fijarPreciosDeProducto).toHaveBeenCalledTimes(2);
        expect(caja.ocultarPresentacion).toHaveBeenCalledWith('c', 5, '777', true);
        // La copia guarda que existe, oculta: el reintento la muestra.
        expect(caja.guardarCopiaDeFicha).toHaveBeenCalledTimes(1);
        expect(quedaSinNumero(envio.sobre)).toBe(true);
        const oculta = { ...FILA, id_prp: 777, tipo_erp: 38, oculta: true, precios: [0, 0, 0, 0, 0, 0, 0] };
        const otra = await renglon(base({ lotes: QUEDA, filas: [FILA, oculta] }), 9.71);
        expect([otra.eleccion.preparar, otra.x.linea.id_presentacion]).toEqual(['mostrar', '777']);
    });
    it('una que quedó a la vista sin precio pide los siete, aunque el portal no la conozca', async () => {
        const admin = base({ lotes: QUEDA });
        const pres = [{ id: '100', unidad: 1, costo: 4.8, precio: 9.42, nombre: 'CAJA' }, { id: '777', unidad: 1, costo: 5, precio: 0, nombre: 'CAJA' }];
        const { x, eleccion } = await renglon(admin, 9.71, { pres });
        expect(eleccion).toMatchObject({ como: 'reutiliza', preparar: 'precios', base: '100' });
        expect(eleccion.motivo).toBe('Hay una sin precio. Se usa esa para $9.71.');
        expect(x.linea.id_presentacion).toBe('777');
        const { preparar, problemas } = await presentacionesPorPreparar(admin, [x], calculo(9.71));
        expect(problemas).toEqual([]);
        expect(preparar[0]).toMatchObject({ accion: 'precios', id_prp: '777', precios: [9.71, 8.75, 8.25, 7.8, 6.5, 6, 0.01] });
        caja.ocultarPresentacion.mockResolvedValue({ presentaciones: [{ id_prp: '777', id_pp: '38' }] });
        caja.fijarPreciosDeProducto.mockResolvedValue({});
        await prepararPresentaciones(admin, { cookie: 'c', sobre: { json_arr: JSON.stringify([x.linea]) }, lineas: [], revision: { preparar, renglones: [] } });
        expect(caja.agregarPresentacion).not.toHaveBeenCalled();
        expect(caja.fijarPreciosDeProducto).toHaveBeenCalledWith('c', 5, [{ idPp: 38, idPrp: '777', precios: preparar[0].precios }]);
    });
    it('dos nuevas del mismo producto con un solo número libre: la segunda se dice en la revisión', async () => {
        const admin = base({ lotes: QUEDA });
        const leer = lectorDeLotes(admin);
        const a = await renglon(admin, 9.71, { leer }), b = await renglon(admin, 9.9, { leer, renglon: 1 });
        const precios = [{ ...calculo(9.71)[0], presentaciones: [...calculo(9.71)[0].presentaciones, ...calculo(9.9)[0].presentaciones] }];
        const con3 = base({ lotes: QUEDA, tipos: [...TIPOS, { erp_id: 40, nombre_erp: 'CAJA' }] });
        expect((await presentacionesPorPreparar(con3, [a.x, b.x], precios)).preparar.map(q => q.tipo)).toEqual([38, 40]);
        const r = await presentacionesPorPreparar(admin, [a.x, b.x], precios);
        expect(r.preparar).toHaveLength(1);
        expect(r.problemas[0]).toMatchObject({ renglon: 1 });
    });
    it('una visible agotada con otro código de barras no se usa sola, pero se puede elegir', async () => {
        const pres = [{ id: '100', unidad: 1, costo: 4.8, precio: 9.42, nombre: 'CAJA' }, { id: '101', unidad: 1, costo: 4.8, precio: 8, nombre: 'CAJA' }];
        const admin = (codigo) => base({ lotes: QUEDA, filas: [FILA, { ...FILA, id_prp: 101, tipo_erp: 38, codigo }] });
        expect((await renglon(admin('750'), 9.71, { pres })).x.linea.id_presentacion).toBe('101');
        expect((await renglon(admin('999'), 9.71, { pres })).x.linea.id_presentacion).toBe('NUEVA');
        expect((await renglon(admin('999'), 9.71, { pres, dijo: { presentacion: '101' } })).x.linea.id_presentacion).toBe('101');
    });
    it('si la caja no la crea, lanza y no toca la compra', async () => {
        const admin = base({ lotes: QUEDA });
        const { x } = await renglon(admin, 9.71);
        const { preparar } = await presentacionesPorPreparar(admin, [x], calculo(9.71));
        caja.agregarPresentacion.mockRejectedValue(new Error('no'));
        const envio = { cookie: 'c', sobre: { json_arr: JSON.stringify([x.linea]) }, lineas: [], revision: { preparar, renglones: [] } };
        await expect(prepararPresentaciones(admin, envio)).rejects.toThrow('no');
        expect(JSON.parse(envio.sobre.json_arr)[0].id_presentacion).toBe('NUEVA');
    });
});
