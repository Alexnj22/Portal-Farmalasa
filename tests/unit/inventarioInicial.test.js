import { describe, expect, it } from 'vitest';
import { avisoDeCodigoCortado, avanceDeLaCarga, avisoDelCodigo, codigoParaComparar, factorDeLoConocido, textoDeCostoTotal, textoDeOpcionales, costoAlContar, avisoDeVence, loteEscrito, lotesParaElegir, nuestroCosto, vinetasConocidas, presentacionesParaContar, faltanteDeLinea, resumenDeInventarioInicial, venceDeCaja, venceEnCaja, lineaParaAnotar, revisarContado, ultimasSinRepetir, porProducto, productosPorCompletar, textoDeLoQueFalta, cuentaPorCompletar, cambiosAlCompletar, nombreDePresentacion, textoDeHallazgo, quienApruebaInicial, despuesDeAprobar, faltaEnSucursalInicial, porQueNoAprueba } from '@nucleo/utils/inventarioInicial';
import { cambiarPresentacion } from '@nucleo/utils/fichaDeProducto';

describe('venceDeCaja', () => {
    it('lee las formas de la caja y da el último día del mes', () => {
        expect(venceDeCaja('08/27')).toBe('2027-08-31');
        expect(venceDeCaja('8/2027')).toBe('2027-08-31');
        expect(venceDeCaja('0227')).toBe('2027-02-28');
        expect(venceDeCaja('02-28')).toBe('2028-02-29');
        expect(venceDeCaja('12.30')).toBe('2030-12-31');
    });
    it('lo que no se entiende es null', () => {
        expect(venceDeCaja('')).toBeNull();
        expect(venceDeCaja('13/27')).toBeNull();
        expect(venceDeCaja('08/99')).toBeNull();
        expect(venceDeCaja('agosto')).toBeNull();
    });
    it('vuelve a la forma de la caja', () => {
        expect(venceEnCaja('2027-08-31')).toBe('08/27');
    });
});

describe('faltantes', () => {
    const reg = { regulado: true, perecedero: true };
    it('marca lo que frena el cierre', () => {
        expect(faltanteDeLinea({ product_id: null })).toBe('sin_producto');
        expect(faltanteDeLinea({ product_id: 1, products: reg, lote: '', vence: '2027-01-31' })).toBe('sin_lote');
        expect(faltanteDeLinea({ product_id: 1, products: reg, lote: 'A1', vence: null })).toBe('sin_vence');
        expect(faltanteDeLinea({ product_id: 1, products: { regulado: false, perecedero: false } })).toBeNull();
    });
    it('cuenta productos, unidades y pendientes', () => {
        const r = resumenDeInventarioInicial([
            { product_id: 1, cantidad: 2, factor: 10, products: {} },
            { product_id: 1, cantidad: 3, factor: 1, products: {} },
            { product_id: null, cantidad: 1, factor: 1 },
        ]);
        expect(r).toMatchObject({ lineas: 3, productos: 1, unidades: 24, pendientes: 1 });
    });
});

describe('lo que ya se conoce del producto', () => {
    const lotes = [
        { lote: 'ab-12', vence: '2027-08-31', vineta: null }, { lote: 'AB12', vence: '2027-08-01', vineta: 12.5, vineta_unidades: 30 },
        { lote: 'VIEJO', vence: '2022-02-28' }, { lote: 'GENERICO', vence: null }, { lote: 'INICIAL' },
    ];
    it('avisa el vencido, el de este mes y el que vence pronto', () => {
        expect(avisoDeVence('2022-02-28', '2026-12-15')).toEqual({ vencido: true, texto: 'Está vencido: venció en febrero de 2022.' });
        expect(avisoDeVence('2026-12-31', '2026-12-15').vencido).toBe(false);
        expect(avisoDeVence('2027-02-28', '2026-12-15').texto).toMatch(/pronto/);
        expect(avisoDeVence('2028-02-28', '2026-12-15')).toBeNull();
        expect(venceDeCaja('2027-08')).toBe('2027-08-31');
    });
    it('un lote por número y mes, con su viñeta, y los vencidos al final', () => {
        const l = lotesParaElegir(lotes, { hoy: '2026-12-15' });
        expect(l.map((x) => x.lote)).toEqual(['AB12', 'VIEJO']);
        expect(lotesParaElegir(lotes, { texto: 'vi', hoy: '2026-12-15' })).toHaveLength(1);
        expect(loteEscrito(lotes, 'ab12').vineta).toBe(12.5);
        expect(loteEscrito(lotes, 'ab')).toBeNull();
    });
    it('viñetas de esa presentación y nuestro costo', () => {
        const c = { lotes, precios: [{ id_presentacion: 2, factor: 30, vineta: 13, costo: 9 }] };
        expect(vinetasConocidas(c, { value: '2', factor: 30 })).toEqual([13, 12.5]);
        expect(vinetasConocidas(c, { value: '1', factor: 1 })).toEqual([]);
        expect(nuestroCosto(c, { value: '1', factor: 1 })).toBeCloseTo(0.3);
        expect(nuestroCosto({ lotes: [], precios: [] }, { value: '1', factor: 1 })).toBeNull();
    });
});

describe('corregir lo contado', () => {
    it('al completar un dato no se pierde nada de lo demás', () => {
        const l = { id: 1, codigo: '750', product_id: 7, descripcion: null, presentacion: 'CAJA', factor: 10, lote: null, vence: '2027-08-31', cantidad: 3, vineta: 18.71, srs_resultado: 'activo', srs_registro: 'F1', srs_nombre: 'N', srs_consultado_at: 'T' };
        expect({ ...lineaParaAnotar(l), lote: 'A1' }).toEqual({
            codigo: '750', productId: 7, descripcion: null, presentacion: 'CAJA', factor: 10, lote: 'A1', vence: '2027-08-31', cantidad: 3, vineta: 18.71,
            srs: { resultado: 'activo', registro: 'F1', nombre: 'N', consultado_at: 'T' },
        });
    });
});

describe('los filtros de Revisar', () => {
    const P = (lab, creado, o = {}) => ({ regulado: false, perecedero: false, created_at: creado, laboratorios: { nombre: lab }, ...o });
    const lineas = [
        { id: 1, product_id: 1, contado_por: 'a', vence: '2020-01-31', products: P('MK', '2026-01-01') },
        { id: 2, product_id: 2, contado_por: 'b', products: P('MK', '2026-12-16T10:00:00Z', { regulado: true }) },
        { id: 3, product_id: null, contado_por: 'a', srs_resultado: 'no_aparece' },
    ];
    const ver = (f) => revisarContado(lineas, f, { hoy: '2026-12-16', nuevos: new Set([2]) });
    it('cada filtro con su cuenta, y se combinan', () => {
        expect(ver({}).cuentas).toEqual({ sin_producto: 1, sin_lote: 1, sin_vence: 0, vencido: 1, nuevo: 1, no_srs: 1 });
        expect(ver({ laboratorio: 'MK' }).filas.map((l) => l.id)).toEqual([1, 2]);
        expect(ver({ laboratorio: 'MK', marcas: ['vencido'] }).filas.map((l) => l.id)).toEqual([1]);
        expect(ver({ marcas: ['sin_producto', 'sin_lote'] }).filas.map((l) => l.id)).toEqual([2, 3]);
        expect(ver({ quien: 'a' }).cuentas).toMatchObject({ sin_lote: 0, vencido: 1 });
        expect(ver({ quien: 'a' }).personas).toEqual([['a', 2], ['b', 1]]);
    });
    it('los nuevos salen uno por producto, con el total de sus lotes', () => {
        const l = (id, cantidad, factor, x = {}) => ({ id, product_id: 2, cantidad, factor, products: P('MK'), ...x });
        expect(porProducto([l(1, 2, 10), l(2, 3, 1, { srs_resultado: 'activo', srs_registro: 'F1' }), { id: 3, product_id: null, cantidad: 9 }]))
            .toMatchObject([{ id: 2, laboratorio: 'MK', unidades: 23, srs: { registro: 'F1' } }]);
    });
    it('lo último de todos no repite lo mío', () => {
        expect(ultimasSinRepetir([{ id: 3 }], [{ id: 3 }, { id: 2 }, { id: 1 }], 1).map((l) => l.id)).toEqual([2]);
    });
});

describe('presentacionesParaContar', () => {
    const fila = (id, tipo, factor) => ({ id_presentacion: id, factor, presentaciones: { tipo } });
    it('la misma presentación repetida es una, y conserva las viñetas de todas', () => {
        const r = presentacionesParaContar([fila(1, 'UNIDAD', 1), fila(102, 'UNIDAD ', 1), fila(230, 'UNIDAD', 1), fila(5, 'CAJA', 30)]);
        expect(r.map((p) => [p.label, p.factor])).toEqual([['UNIDAD', 1], ['CAJA', 30]]);
        const c = { lotes: [], precios: [{ id_presentacion: 1, vineta: 1.32 }, { id_presentacion: 102, vineta: 2.45 }, { id_presentacion: 230, vineta: 1.32 }] };
        expect(vinetasConocidas(c, r[0])).toEqual([1.32, 2.45]);
    });
    it('el mismo nombre con otra cantidad sigue aparte, y una sin cantidad no sale', () => {
        expect(presentacionesParaContar([fila(1, 'CAJA', 30), fila(2, 'CAJA', 10), fila(3, 'CAJA', 0)]).map((p) => p.factor)).toEqual([10, 30]);
    });
});

describe('antes de cerrar: sin costo o sin descuentos', () => {
    const fila = (id, x = {}) => ({ product_id: id, nombre: `P${id}`, unidades: 4, costo_ellos: null, costo_nuestro: null, ...x });
    const igual = { vineta: 10, descuento_1: 10, vip: 10, clinica: 10, mayoreo: 10 };
    it('sin costo es lo que al aprobar entraría sin costo', () => {
        const precios = [1, 2, 3].map((id) => ({ product_id: id, ...igual, vip: 9 }));
        const r = productosPorCompletar([fila(1), fila(2, { costo_ellos: '3.5' }), fila(3, { costo_nuestro: 2 })], precios);
        expect(r.map((x) => x.id)).toEqual([1, 2]);
        expect(textoDeLoQueFalta(r[0])).toEqual(['Sin costo']);
    });
    it('si la base dice si tiene costo, vale lo que dice', () => {
        const precios = [1, 2].map((id) => ({ product_id: id, ...igual, vip: 9 }));
        expect(productosPorCompletar([fila(1, { sin_costo: false }), fila(2, { sin_costo: true })], precios).map((x) => x.id)).toEqual([2]);
    });
    it('sin descuentos es que ninguna lista baja del Regular, en ninguna presentación', () => {
        const con = { costo_nuestro: 1 };
        const r = productosPorCompletar([fila(1, con), fila(2, con), fila(3, con), fila(4, con)], [
            { product_id: 1, ...igual }, { product_id: 1, ...igual, mayoreo: 8 },
            { product_id: 2, ...igual, vip: 0, clinica: null },
            { product_id: 3, ...igual, descuento_1: 12 },
        ]);
        expect(r.map((x) => x.id)).toEqual([2, 3, 4]);
        expect(textoDeLoQueFalta(r[2])).toEqual(['Sin precio']);
        expect(cuentaPorCompletar(r)).toBe('2 sin descuentos y 1 sin precio');
    });
    it('nada que avisar', () => {
        expect(productosPorCompletar([], [])).toEqual([]);
        expect(cuentaPorCompletar([{ sin_costo: true, sin_descuentos: true }])).toBe('1 sin costo y 1 sin descuentos');
    });
    it('la cuenta dice lo mismo que las etiquetas: sin precio va aparte', () => {
        const l = [{ sin_costo: true }, { sin_costo: true, sin_descuentos: true }, { sin_descuentos: true }, { sin_descuentos: true, sin_precio: true }];
        expect(cuentaPorCompletar(l)).toBe('2 sin costo, 2 sin descuentos y 1 sin precio');
    });
    it('la presentación se nombra por su tipo', () => {
        expect(nombreDePresentacion('CAJA', '1x1', 1)).toBe('Caja');
        expect(nombreDePresentacion('CAJA', '1x30', 30)).toBe('Caja 1x30');
        expect(nombreDePresentacion('BLISTERX10', '1x10', 10)).toBe('Blíster × 10');
        expect(nombreDePresentacion('UNIDAD', '1x1', 12)).toBe('Unidad × 12');
        expect(nombreDePresentacion(null, '1x1', 1)).toBe('1x1');
    });
    it('al completar, la lista en cero y sin % queda igual al Regular', () => {
        const pres = [{ id_presentacion: 1, precios: { vineta: 0, vip: 0 } }, { id_presentacion: 2, precios: { vineta: 5, descuento_1: 5, vip: 5, clinica: 5, mayoreo: 5 } }];
        expect(cambiosAlCompletar(pres, { 1: 10 }, { descuento_1: '10' }, { vip: 5 })).toEqual([{ id_presentacion: 1, regular: 10, manuales: { clinica: 10, mayoreo: 10 } }]);
        expect(cambiosAlCompletar(pres, {}, { descuento_1: '10' })).toEqual([]);
    });
});

describe('textoDeHallazgo', () => {
    const pres = [{ id_presentacion: 7, descripcion: '1x1' }];
    it('dice la presentación por su nombre, no «1x1»', () => {
        expect(textoDeHallazgo({ id_presentacion: 7, mensaje: '1x1: Preferente ($8.55) queda debajo del costo ($10.00).' }, pres, () => 'Caja')).toBe('Caja: Preferente ($8.55) queda debajo del costo ($10.00).');
        expect(textoDeHallazgo({ id_presentacion: 9, mensaje: 'Otro aviso.' }, pres, () => 'Caja')).toBe('Otro aviso.');
    });
});

describe('la sucursal y quién aprueba', () => {
    it('dice qué le falta a la sucursal', () => {
        expect(faltaEnSucursalInicial({ branch_id: null }, [{ id: 1, lista: true }])).toMatch(/falta decir de qué sucursal/);
        expect(faltaEnSucursalInicial({ branch_id: null }, [])).toMatch(/Todas las sucursales/);
        expect(faltaEnSucursalInicial({ branch_id: 1 }, [{ id: 1, lista: false }])).toMatch(/no está lista/);
        expect(faltaEnSucursalInicial({ branch_id: '1' }, [{ id: 1, lista: true }])).toBeNull();
    });
    it('sólo aprueba quien puede, no contó y no cerró; y dice por qué', () => {
        const permisos = { puede_aprobar: true };
        expect(porQueNoAprueba({ permisos })).toBeNull();
        expect(porQueNoAprueba({ permisos, conteYo: true })).toMatch(/^Contaste en este inventario\. Lo aprueba otra persona/);
        expect(porQueNoAprueba({ permisos, cerreYo: true })).toMatch(/^Lo cerraste tú\. Lo aprueba otra persona/);
        expect(porQueNoAprueba({ permisos: {} })).toMatch(/^Lo aprueba otra persona/);
        expect(porQueNoAprueba({ permisos: null })).toMatch(/^Lo aprueba otra persona/);
        expect(despuesDeAprobar(permisos).aviso).toBe('Falta autorizarlo en Conteo de inventario.');
    });
    it('cuando la base lo permite, también quien contó o cerró; y sólo quien puede aprobar', () => {
        const permisos = { puede_aprobar: true, aprueba_quien_conto: true, carga_sola: true };
        expect(porQueNoAprueba({ permisos, conteYo: true, cerreYo: true })).toBeNull();
        expect(quienApruebaInicial(permisos)).not.toMatch(/otra persona/);
        expect(porQueNoAprueba({ permisos: { ...permisos, puede_aprobar: false }, conteYo: true })).toBe(quienApruebaInicial(permisos));
        expect(despuesDeAprobar(permisos).pregunta).toBe('Al aprobar, la existencia se carga sola.');
    });
});

describe('El costo al contar', () => {
    const caja = { value: '2', factor: 10 };
    const base = { lotes: [], precios: [], costosLeidos: true };
    it('con costo nuestro no se pide, y el ya guardado se anota solo', () => {
        expect(costoAlContar({ ...base, precios: [{ id_presentacion: 1, factor: 1, costo: 2 }], suCosto: 3 }, caja)).toEqual({ costo: 20, pide: false, cambiar: false, anotar: 3, anotarNuestro: 0 });
    });
    it('sin el nuestro (o en cero) usa el ya guardado, y va también como el que se lee al aprobar', () => {
        const c = { ...base, precios: [{ id_presentacion: 2, factor: 10, costo: 0 }], suCosto: 3 };
        expect(costoAlContar(c, caja)).toEqual({ costo: 30, pide: false, cambiar: false, anotar: 3, anotarNuestro: 3 });
        expect(costoAlContar({ ...c, suCostoAnotado: true }, caja)).toMatchObject({ anotar: 0, anotarNuestro: 3 });
        expect(costoAlContar({ ...c, suCostoAnotado: true, costoEscrito: 3 }, caja)).toMatchObject({ anotar: 0, anotarNuestro: 0 });
    });
    it('lo que ya se escribió en este inventario no se vuelve a pedir', () => {
        expect(costoAlContar({ ...base, costoEscrito: 1.5 }, caja)).toMatchObject({ costo: 15, pide: false });
    });
    it('el que se escribió en este inventario se puede corregir; el del producto y el guardado, no', () => {
        expect(costoAlContar({ ...base, costoEscrito: 1.5 }, caja).cambiar).toBe(true);
        expect(costoAlContar({ ...base, suCosto: 3 }, caja).cambiar).toBe(false);
        expect(costoAlContar({ ...base, precios: [{ id_presentacion: 1, factor: 1, costo: 2 }], costoEscrito: 1.5 }, caja).cambiar).toBe(false);
    });
    it('sin ninguno se pide; si no se pudo leer, no', () => {
        expect(costoAlContar(base, caja).pide).toBe(true);
        expect(costoAlContar({ ...base, costosLeidos: false }, caja).pide).toBe(false);
        expect(costoAlContar(null, caja).pide).toBe(false);
    });
    it('el código para comparar va sin ceros adelante y con 8 números o más', () => {
        expect(codigoParaComparar('0075-0100 1234')).toBe('7501001234');
        expect(codigoParaComparar('00001234')).toBeNull();
    });
});

describe('El código que no estaba, y el costo total', () => {
    it('dice qué pasó con el código; con «Deshacer» sólo si se agregó', () => {
        expect(avisoDelCodigo('749', { codigoId: 8 })).toMatchObject({ tono: 'nota', deshacer: 8 });
        expect(avisoDelCodigo('749', { ya: true })).toBeNull();
        expect(avisoDelCodigo('749', { motivo: 'CODIGO_DE_OTRO', de: 'OTRO JARABE' })).toEqual({ tono: 'cuidado', texto: 'El código 749 ya es de OTRO JARABE. No se cambió.' });
        expect(avisoDelCodigo('749', { error: 'Sin señal.' }).texto).toBe('El código 749 no se agregó. Sin señal.');
    });
    it('las unidades de lo ya guardado sólo se saben si la persona dejó su costo', () => {
        const una = { unidades: '10', costo: '3.5', costo_puesto: true };
        expect(factorDeLoConocido([una])).toBe(10);
        expect(factorDeLoConocido([cambiarPresentacion(una, 'costo_puesto', false)])).toBe(10);
        expect(factorDeLoConocido([cambiarPresentacion(cambiarPresentacion(una, 'costo_puesto', false), 'costo', '4')])).toBeNull();
        expect(factorDeLoConocido([{ unidades: '10', costo: '4' }])).toBeNull();
        expect(factorDeLoConocido([])).toBeNull();
    });
    it('el total dice cuántos no tienen costo', () => {
        expect(textoDeCostoTotal({ costo: 1234.5, sinCosto: 3 })).toBe('$1,234.50 · 3 sin costo');
        expect(textoDeCostoTotal({ costo: 10, sinCosto: 0 })).toBe('$10.00');
    });
});

describe('Sin lote o sin vencimiento cuando no es obligatorio', () => {
    it('se cuentan aparte y no piden arreglo', () => {
        const p = { nombre: 'X', regulado: false, perecedero: false };
        const r = resumenDeInventarioInicial([
            { product_id: 1, cantidad: 1, products: p }, { product_id: 2, cantidad: 1, lote: 'GENERICO', vence: '2027-08-31', products: p },
            { product_id: 3, cantidad: 1, products: { ...p, regulado: true } },
        ]);
        expect(r).toMatchObject({ pendientes: 1, opcionales: { sin_lote: 2, sin_vence: 1 } });
        expect(textoDeOpcionales(r.opcionales)).toBe('Además, 2 sin lote y 1 sin vencimiento. En esos productos no es obligatorio.');
        expect(textoDeOpcionales({ sin_lote: 0, sin_vence: 0 })).toBe('');
    });
});

describe('El avance de la carga', () => {
    const ver = (por_estado, inicial = {}) => avanceDeLaCarga({ por_estado, inicial: { automatico: true, ...inicial } });
    it('dice cuántos van y cuándo vale la pena volver a leer', () => {
        expect(ver({})).toBeNull();
        expect(ver({ 'AJUSTE:POR_AUTORIZAR': 1499, 'AJUSTE:PENDIENTE': 1 })).toMatchObject({ texto: 'Cargando el primer producto de 1,500.', sigue: true });
        expect(ver({ 'AJUSTE:HECHO': 320, 'AJUSTE:PENDIENTE': 1180 }).texto).toBe('Cargando la existencia: van 320 de 1,500.');
        expect(ver({ 'AJUSTE:HECHO': 5, 'AJUSTE:PENDIENTE': 5 }, { espera_cierre: true }).texto).toBe('Van 5 de 10. Sigue cuando cierre la sucursal.');
    });
    it('avisa si se detuvo, si algo no entró o si quedó distinto', () => {
        expect(ver({ 'AJUSTE:HECHO': 1, 'AJUSTE:POR_AUTORIZAR': 9 }, { detenido: { motivo: 'DISTINTO' } })).toMatchObject({ tono: 'cuidado', texto: 'La carga se detuvo: van 1 de 10. Revísala en Conteo de inventario.' });
        expect(ver({ 'AJUSTE:HECHO': 9, 'AJUSTE:ERROR': 1 }).texto).toBe('Van 9 de 10. Uno no se cargó. Revísalo en Conteo de inventario.');
        expect(ver({ 'AJUSTE:HECHO': 10 }, { comparado_at: 'x', distintos: [{}, {}] })).toMatchObject({ tono: 'cuidado', texto: 'Se cargaron 10 productos. 2 quedaron distintos a lo contado. Revísalo en Conteo de inventario.' });
        expect(ver({ 'AJUSTE:HECHO': 10 }, { comparado_at: 'x' })).toMatchObject({ tono: 'bien', sigue: false });
        expect(ver({ 'AJUSTE:HECHO': 10 }, { por_comparar: true }).sigue).toBe(true);
    });
    it('si la caja dejó de contestar a la mitad, no dice que sigue cargando', () => {
        const mitad = { 'AJUSTE:HECHO': 320, 'AJUSTE:POR_AUTORIZAR': 1180 };
        expect(ver(mitad, { confirmado_at: 'x' })).toMatchObject({ tono: 'cuidado', texto: 'La carga se detuvo: van 320 de 1,500. Autoriza el resto en Conteo de inventario.' });
        expect(ver({ 'AJUSTE:HECHO': 1, 'AJUSTE:POR_AUTORIZAR': 9 }).texto).toBe('Cargando la existencia: van 1 de 10.');
    });
    it('con un solo producto habla en singular', () => {
        const uno = { 'AJUSTE:HECHO': 1 };
        expect(ver({ 'AJUSTE:PENDIENTE': 1 }).texto).toBe('Cargando el producto.');
        expect(ver(uno, { comparado_at: 'x' }).texto).toBe('La existencia está cargada: 1 producto, igual a lo contado.');
        expect(ver(uno, { comparado_at: 'x', distintos: [{}] }).texto).toBe('Se cargó 1 producto. Quedó distinto a lo contado. Revísalo en Conteo de inventario.');
        expect(ver(uno, { por_comparar: true }).texto).toBe('Se cargó 1 producto. Falta comparar con lo contado.');
    });
});

describe('un código que quedó cortado o mal leído', () => {
    it('los completos no avisan, tampoco los cortos de 8', () => {
        for (const c of ['7401078990355', '036000291452', '04252614', '96385074', '17401078990352']) {
            expect(avisoDeCodigoCortado(c), c).toBeNull();
        }
    });
    it('el de 12 vale igual con el cero del principio o sin él', () => {
        for (const c of ['036000291452', '0036000291452', '00036000291452']) expect(avisoDeCodigoCortado(c), c).toBeNull();
        for (const c of ['036000291453', '0036000291453']) expect(avisoDeCodigoCortado(c), c).toContain('parece mal leído');
    });
    it('dice cuál parece incompleto y cuál mal leído', () => {
        expect(avisoDeCodigoCortado('74')).toBe('El código 74 parece incompleto. Compáralo con el del producto.');
        expect(avisoDeCodigoCortado('7412330')).toContain('parece incompleto');
        expect(avisoDeCodigoCortado(' 7401078990356 ')).toBe('El código 7401078990356 parece mal leído. Compáralo con el del producto.');
    });
    it('quitarle cualquier número a uno de 13 siempre se nota, y cambiar uno también', () => {
        const c = '7401078990355';
        for (let n = 1; n < 13; n++) for (let i = 0; i + n <= 13; i++) {
            const corto = c.slice(0, i) + c.slice(i + n);
            if ([8, 12].includes(corto.length)) continue;   // ahí decide el dígito final
            expect(avisoDeCodigoCortado(corto), corto).not.toBeNull();
        }
        for (let i = 0; i < 13; i++) expect(avisoDeCodigoCortado(c.slice(0, i) + ((Number(c[i]) + 1) % 10) + c.slice(i + 1))).not.toBeNull();
    });
    it('no juzga nombres, códigos con letras, los muy largos ni el vacío', () => {
        for (const c of ['', null, undefined, 'acetaminofen', 'FS-1024', '500mg', '750302602969575']) expect(avisoDeCodigoCortado(c)).toBeNull();
    });
});
