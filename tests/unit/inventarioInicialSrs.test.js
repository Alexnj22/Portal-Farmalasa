import { beforeEach, describe, expect, it, vi } from 'vitest';

const buscarEnSrs = vi.fn();
vi.mock('@nucleo/data/srs', () => ({ buscarEnSrs: (...a) => buscarEnSrs(...a) }));
const { buscarEnSrsParaInventario, nombreSinConcentracion, olvidarSrs, srsBuscaSola, srsNoAparece } = await import('@nucleo/data/inventarioInicialSrs');
const { avisoDeSrs, nombreDeDescripcion, ordenarSrs, srsDeLinea, srsParaGuardar, srsValido, textoDeSrs, trozosDeSrs } = await import('@nucleo/utils/inventarioInicial');
const { datosDeProductoNuevo, empezarProducto, productoDesdeSrs } = await import('@nucleo/utils/fichaDeProducto');

const CRUDO = { nombre_comercial: 'EXFORGE HCT', laboratorio: 'NOVARTIS PHARMA S.A.', noregistro: 'F001', estatus: 'A', principio_activo: 'VALSARTAN + AMLODIPINO', concentracion: '160 mg + 5 mg' };

describe('la SRS en el inventario inicial', () => {
    beforeEach(() => { olvidarSrs(); buscarEnSrs.mockReset(); });

    it('sin resultado completo prueba sólo el nombre, lo dice y no repite', async () => {
        buscarEnSrs.mockResolvedValueOnce({ data: [] }).mockResolvedValueOnce({ data: [CRUDO] });
        const r = await buscarEnSrsParaInventario('Exforge 20/100/5');
        expect(r.resultados[0]).toMatchObject({ nombre: 'EXFORGE HCT', activo: true });
        expect(avisoDeSrs(r, 'Exforge 20/100/5')).toBe('Con «Exforge 20/100/5» no salió nada. Estos son parecidos.');
        await buscarEnSrsParaInventario('exforge 20/100/5');
        await buscarEnSrsParaInventario('exforge');
        expect(buscarEnSrs).toHaveBeenCalledTimes(2);
    });
    it('si ya se siguió escribiendo no hace la segunda consulta', async () => {
        buscarEnSrs.mockResolvedValue({ data: [] });
        await buscarEnSrsParaInventario('exforge 5', () => false);
        expect(buscarEnSrs).toHaveBeenCalledTimes(1);
    });
    it('un rechazo detiene la búsqueda sola; no tener señal, no', async () => {
        buscarEnSrs.mockRejectedValueOnce(new Error('fetch failed'));
        await buscarEnSrsParaInventario('exforge');
        expect(srsBuscaSola()).toBe(true);
        buscarEnSrs.mockRejectedValueOnce(new Error('SRS 502'));
        expect((await buscarEnSrsParaInventario('exforge')).error).toMatch(/seguir contando/);
        expect(srsBuscaSola()).toBe(false);
    });
    it('nunca dice que no tiene registro', () => {
        expect(avisoDeSrs({ resultados: [], usado: 'x', error: null }, 'x')).toMatch(/No aparece en la SRS con ese nombre/);
        expect(nombreSinConcentracion('500 mg')).toBe('');
    });
    it('lo elegido deja puesto el producto nuevo, y el borrador de otro no se mezcla', () => {
        const r = { nombre: 'Exforge HCT', lab: 'NOVARTIS PHARMA S.A.', noregistro: 'F001', principio: 'VALSARTAN + AMLODIPINO', conc: '160 mg + 5 mg' };
        expect(nombreDeDescripcion(textoDeSrs(r))).toBe('Exforge HCT');
        const p = productoDesdeSrs(r, [{ value: 4, label: 'NOVARTIS' }, { value: 5, label: 'BAYER' }]);
        expect(p).toMatchObject({ nombre: 'EXFORGE HCT', laboratorio: 4, lab_srs: '' });
        expect(p.principios.map((x) => x.concentracion)).toEqual(['160 mg', '5 mg']);
        expect(productoDesdeSrs(r, [{ value: 5, label: 'BAYER' }])).toMatchObject({ laboratorio: '', lab_srs: 'NOVARTIS PHARMA S.A.' });
        const viejo = { nombre: 'A', barcode: '1', laboratorio: 9, principios: [{ nombre: 'X', concentracion: '' }] };
        expect(empezarProducto(viejo, { barcode: '2' })).toMatchObject({ barcode: '2', laboratorio: '', principios: [] });
        expect(empezarProducto(viejo, { barcode: '1' })).toMatchObject({ laboratorio: 9 });
        expect(datosDeProductoNuevo(empezarProducto(null, null))).not.toHaveProperty('principios');
    });

    it('primero lo que trae todo lo escrito', () => {
        const R = (nombre, lab) => ({ nombre, lab, activo: true, noregistro: 'F1' });
        const { exactos, otros } = ordenarSrs([R('CINACETAN 50 MG', 'X'), R('VALSARTAN 80 MG', 'LASCA'), R('VALSARTAN 160MG', 'LASCA'), R('VALSARTAN 1600 MG', 'LASCA')], 'valsartan 160 lasc');
        expect(exactos.map((r) => r.nombre)).toEqual(['VALSARTAN 160MG']);
        expect(otros.map((r) => r.nombre)).toEqual(['VALSARTAN 80 MG', 'VALSARTAN 1600 MG', 'CINACETAN 50 MG']);
        expect(trozosDeSrs('Valsartán 160 mg', 'valsartan 160').filter((x) => x.si).map((x) => x.t)).toEqual(['Valsartán', '160']);
    });
    it('sólo se guarda lo que la base acepta', async () => {
        expect(srsParaGuardar({ nombre: 'A', activo: true, noregistro: '' })).toBeNull();
        expect(srsValido(srsParaGuardar({ nombre: 'A', activo: false, noregistro: 'F1' }))).toMatchObject({ resultado: 'inactivo', registro: 'F1' });
        expect(srsValido({ resultado: 'activo', registro: null })).toBeNull();
        expect(srsDeLinea({ srs_resultado: null })).toBeNull();
        buscarEnSrs.mockResolvedValue({ data: [] });
        await buscarEnSrsParaInventario('inventado');
        expect(srsValido(srsNoAparece('inventado'))).toMatchObject({ resultado: 'no_aparece' });
        olvidarSrs(); buscarEnSrs.mockRejectedValue(new Error('SRS 502'));
        await buscarEnSrsParaInventario('inventado');
        expect(srsNoAparece('inventado')).toBeNull();
    });

    it('lee la respuesta real: el registro viene en id y casi todo lo demás vacío', async () => {
        const { resultadoDeSrs } = await import('@nucleo/utils/srs');
        const real = { id: 'F104103122026', nombreComercial: 'OSARTIL (VALSARTÁN) 160 mg TABLETAS RECUBIERTAS', Activo: 'A', noregistro: null, nombre_comercial: null, estatus: null, laboratorio: null, principio_activo: null };
        expect(resultadoDeSrs(real)).toMatchObject({ nombre: real.nombreComercial, activo: true, noregistro: 'F104103122026', lab: '' });
        expect(resultadoDeSrs({ ...real, noregistro: 'F2' }).noregistro).toBe('F2');
        expect(resultadoDeSrs({ id: 88231, noregistro: null }).noregistro).toBe('');
    });
});
