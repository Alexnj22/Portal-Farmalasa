import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { lineaDelSobre, totalesDelSobre, encabezadoDelDocumento, tipoDocDe, costoNeto, factorEnLaDescripcion, leerModelo, preciosDelNuevo, sobreDeProductoNuevo, problemasDePrecios, problemasDeLaLista, problemasDePresentaciones, repartirRegalos, totalDelDocumento, factorDescuentoDeFactura, bonificadosAlPie, repartirBonificados, regaloDeSuProducto, montosDelDocumento, fraccionDePaquete } from '../../supabase/functions/_shared/compraSobre.ts';
import { fraccionDePaquete as fraccionNavegador } from '@nucleo/utils/cargaDeCompra';

/* Presentaciones reales de Bodega, leídas el 2026-10-29 con `consultar_stock`
 * + `getpresentacion` (sólo lectura). */
const BOLSA_AGUA = {
    id: 3827, nombre: 'BOLSA DE AGUA X 500 ML', perecedero: true, regulado: false,
    presentaciones: [
        { id: '4700', unidad: 25, costo: 0.9219, precio: 1.25 },
        { id: '7988', unidad: 24, costo: 0.885, precio: 1.25 },
        { id: '5273', unidad: 2, costo: 0.0738, precio: 0.25 },
        { id: '8437', unidad: 1, costo: 0.0369, precio: 0.15 },
    ],
};
const CONO = {
    id: 3980, nombre: 'CONO CAPUCHINO SORBETE', perecedero: true, regulado: false,
    presentaciones: [{ id: '9001', unidad: 1, costo: 0.665, precio: 1 }],
};

describe('lineaDelSobre', () => {
    it('usa la presentación del mismo tamaño que la unidad del proveedor', () => {
        const { linea, problemas } = lineaDelSobre(0,
            { descripcion: 'FARDO AGUA', cantidad: 10, precio: 0.9, descuento: 0, exento: false },
            { tipo: 'producto', producto: BOLSA_AGUA, factor: 25, lote: null, vence: '2026-12-15' });
        expect(problemas).toEqual([]);
        expect(linea).toMatchObject({ id_presentacion: '4700', unidad: '25', cant: '10', compra: '0.9000', vence: '2026-12-01' });
    });

    it('sin presentación de ese tamaño, carga en la de 1 multiplicando — no 10 veces corta', () => {
        const { linea, detalle } = lineaDelSobre(0,
            { descripcion: 'CONO CAPUCHINO CJA 10 U', cantidad: 2, precio: 6.65, descuento: 0, exento: false },
            { tipo: 'producto', producto: CONO, factor: 10, lote: null, vence: '2027-01' });
        expect(linea).toMatchObject({ id_presentacion: '9001', unidad: '1', cant: '20', compra: '0.6650' });
        expect(detalle.existencias).toBe(20);
    });

    it('perecedero sin vencimiento entra vacío y queda pendiente para la sala', () => {
        const { linea, problemas, detalle } = lineaDelSobre(3,
            { descripcion: 'X', cantidad: 1, precio: 1, descuento: 0, exento: false },
            { tipo: 'producto', producto: CONO, factor: 1, lote: null, vence: null });
        expect(problemas).toEqual([]);
        expect(linea.vence).toBe('');
        expect(detalle.vence_pendiente).toBe(true);
    });

    it('regulado sin vencimiento SÍ frena', () => {
        const { problemas } = lineaDelSobre(3,
            { descripcion: 'X', cantidad: 1, precio: 1, descuento: 0, exento: false },
            { tipo: 'producto', producto: { ...CONO, regulado: true }, factor: 1, lote: 'L1', vence: null });
        expect(problemas).toHaveLength(1);
        expect(problemas[0].renglon).toBe(3);
    });

    it('el descuento del renglón baja el costo unitario', () => {
        expect(costoNeto({ cantidad: 4, precio: 10, descuento: 2 })).toBe(9.5);
    });

    it('consumo va como servicio y no toca existencias', () => {
        const { linea } = lineaDelSobre(0,
            { descripcion: 'AGUA PARA EL PERSONAL', cantidad: 3, precio: 2, descuento: 0, exento: false },
            { tipo: 'consumo' });
        expect(linea).toMatchObject({ id_producto: 'SERV', bandera: 'SERVICIO', unidad: '1', vence: 'NULL', descripcion_ser: 'AGUA PARA EL PERSONAL' });
    });
});

describe('totalesDelSobre', () => {
    const l = (compra, cant, exento = 0) => ({ compra_fin: compra, cant, exento });
    it('CCF: IVA 13 % y percepción sólo desde $100', () => {
        expect(totalesDelSobre([l('10', '5')], 'CCF', 0.01)).toMatchObject({ iva: '6.5000', total_percepcion: '0.00', total: '56.50' });
        expect(totalesDelSobre([l('10', '10')], 'CCF', 0.01)).toMatchObject({ iva: '13.0000', total_percepcion: '1.00', total: '114.00' });
    });
    it('factura: sin IVA aparte', () => {
        expect(totalesDelSobre([l('1.13', '10')], 'COF', 0)).toMatchObject({ iva: '0.0000', total: '11.30' });
    });
});

describe('encabezadoDelDocumento', () => {
    // Compra 6538 (MONTREAL, 6-nov): armado 689.2445 → 689.24; el documento,
    // parte por parte, 604.60 + 78.60 + 6.05 = 689.25.
    const armado6538 = { sumas_sin_iva: '604.6004', subtotal: '683.1985', iva: '78.5981', venta_exenta: '0.00', total_percepcion: '6.05', total: '689.24' };
    const resumen6538 = { totalGravada: 604.6, descuGravada: 0, tributos: [{ codigo: '20', valor: 78.6 }], ivaPerci1: 6.05 };
    it('una diferencia de redondeo se carga con los montos del documento', () => {
        expect(encabezadoDelDocumento(armado6538, resumen6538, 689.25, 0.05))
            .toMatchObject({ sumas_sin_iva: '604.6000', iva: '78.6000', total_percepcion: '6.05', total: '689.25' });
    });
    it('el medio centavo no se redondea para el lado equivocado (6542: 104.425 → 104.42 del documento)', () => {
        const armado = { sumas_sin_iva: '104.4250', subtotal: '118.0003', iva: '13.5753', venta_exenta: '0.00', total_percepcion: '0.00', total: '118.00' };
        const r = encabezadoDelDocumento(armado, { totalGravada: 104.42, tributos: [{ codigo: '20', valor: 13.58 }] }, 118, 0.05);
        expect(r).toMatchObject({ sumas_sin_iva: '104.4200', iva: '13.5800', total: '118.00' });
    });
    it('una diferencia de verdad deja lo armado (la revisión frena)', () => {
        expect(encabezadoDelDocumento(armado6538, resumen6538, 700, 0.05)).toBe(armado6538);
        expect(encabezadoDelDocumento(armado6538, resumen6538, null, 0.05)).toBe(armado6538);
    });
    it('una parte que el documento no trae, o que está lejos, se queda con la nuestra', () => {
        const r = encabezadoDelDocumento(armado6538, { totalGravada: 604.6, tributos: [{ codigo: '20', valor: 78.6 }] }, 689.25, 0.05);
        expect(r).toMatchObject({ total_percepcion: '6.05', total: '689.25' });
        const conDescuento = encabezadoDelDocumento(armado6538, { ...resumen6538, totalGravada: 660 }, 689.25, 0.05);
        expect(conDescuento.sumas_sin_iva).toBe('604.6004');
    });
});

it('tipoDocDe', () => {
    expect([tipoDocDe('03'), tipoDocDe('01'), tipoDocDe('14'), tipoDocDe('05')]).toEqual(['CCF', 'COF', 'FSE', null]);
});

describe('factorEnLaDescripcion', () => {
    it.each([
        ['Barrita Fresa Sarita|7401090800083|25.000 |Caja', 25],
        ['Choco Cono Sarita|7401090803022|30.000 |Caja', 30],
        ['PALETA FROZEN MIXTA CJA 25 UND', 25],
        ['SANDWICH QUESO FRESA CJA 18 U', 18],
        ['COPA MIA QUESO FRESA', null],
        ['ELECTROLIT MARACUYA 625 ML', null],
        ['BOLSA DE AGUA X 500 ML', null],
    ])('%s → %s', (t, n) => expect(factorEnLaDescripcion(t)).toBe(n));
});

describe('producto nuevo copiando un modelo', () => {
    /* Pantalla de edición real de CHOCO CONO SARITA (5106), recortada a los
     * controles que se leen. Leída con un GET el 2026-10-29. */
    const html = readFileSync(path.join(process.cwd(), 'tests/fixtures/erp/editar-producto-5106.html'), 'utf8');
    const m = leerModelo(5106, html);

    it('lee categoría, laboratorio, proveedor, casillas y los 7 precios', () => {
        expect(m).toMatchObject({
            categoria: '4', laboratorio: '366', proveedor: '135',
            perecedero: true, exento: false, regulado: false, antibiotico: false,
            precios: [1, 1, 1, 0, 0, 0, 0.01],
        });
    });

    it('los precios guardan la proporción del modelo; ceros y simbólicos quedan', () => {
        expect(preciosDelNuevo([2.5, 2.3, 2.15, 2, 2, 1.8899, 0.01], 5)).toEqual([5, 4.6, 4.3, 4, 4, 3.8, 0.01]);
        expect(preciosDelNuevo(m.precios, 1.25)).toEqual([1.25, 1.25, 1.25, 0, 0, 0, 0.01]);
    });

    it('los niveles salen en múltiplos de 5 centavos (Fisetina, 2026-12-19)', () => {
        // Duxetina 32.05 / 28.85 / 28.20 / 28.20 / 27.25 / 27.25, con Regular 31.08:
        // antes salía 27.98 / 27.35 / 26.43.
        expect(preciosDelNuevo([32.05, 28.85, 28.2, 28.2, 27.25, 27.25, 0.01], 31.08))
            .toEqual([31.08, 28, 27.35, 27.35, 26.45, 26.45, 0.01]);
    });

    it('ningún nivel pasa del Regular aunque no termine en 0 o 5 (31.08)', () => {
        const p = preciosDelNuevo([32.05, 32.05, 32, 28.2, 0, 27.25, 0.01], 31.08);
        expect(p).toEqual([31.08, 31.08, 31.05, 27.35, 0, 26.45, 0.01]);
        // Cualquier Regular y cualquier nivel, del centavo a los $60.
        for (let c = 6; c <= 6000; c += 1) {
            const q = preciosDelNuevo([10, 10, 9.99, 9.5, 9, 8.5, 0.01], c / 100);
            expect(Math.max(...q.slice(1))).toBeLessThanOrEqual(q[0]);
        }
    });

    it('la última revisión mira lo que se va a guardar, también lo que nadie tecleó', () => {
        const base = { ...m, precios: [32.05, 32.05, 32, 28.2, 0, 27.25, 0.01] };
        const alta = { nombre: 'NUEVO', barcode: '7401090899999', costo: 20, precio: 31.08, presentaciones: [{ idPp: 3, unidades: 10 }] };
        const s = sobreDeProductoNuevo(base, alta);
        expect(problemasDeLaLista(s.lista)).toEqual([]);
        const malo = sobreDeProductoNuevo(base, { ...alta, precios: [31.08, 31.1, 0, 0, 0, 0, 0.01] });
        expect(problemasDeLaLista(malo.lista)).toEqual([
            'El precio 2 ($31.10) es mayor que el Regular ($31.08).',
            '10 unidades: El precio 2 ($311.00) es mayor que el Regular ($310.80).',
        ]);
    });

    it('arma el formulario de alta como el sistema', () => {
        const s = sobreDeProductoNuevo(m, { nombre: 'CONO NUEVO SARITA', barcode: '7401090899999', costo: 0.6, precio: 1 });
        expect(s).toMatchObject({
            process: 'insert', id_producto: '0', descripcion: 'CONO NUEVO SARITA', id_categoria: '4',
            id_laboratorio: '366', proveedor: '135', perecedero: '1', exento: 'undefined', regulado: '0',
            lista: '1,1X1,1,0,0,0.6000,7401090899999,1.0000#1.0000#1.0000#0.0000#0.0000#0.0000#0.0100#;',
        });
    });
});

describe('producto de regalo', () => {
    /* Steiner, compra 6372 cargada a mano por Bodega: 1,200 Electrolit a
     * $1.7699 y 108 «PROMOCIONAL» a $0. Bodega los dejó TODOS a
     * $1.6237/$1.6238 (= 2,123.87 ÷ 1,308). */
    const linea = (id, cant, compra) => ({
        id_producto: id, compra: compra.toFixed(4), compra_fin: compra.toFixed(4), venta: '2.5000', cant: String(cant),
        unidad: '1', vence: '', id_presentacion: '1', exento: 0, bandera: 'PRODUCTO', descripcion_ser: '-', numero_lote: '',
    });
    const cants = [[2812, 108, 0], [2811, 240, 424.78], [2813, 60, 106.19], [2806, 180, 318.58],
        [2805, 360, 637.16], [2818, 180, 318.58], [2807, 120, 212.39], [2809, 60, 106.19]];
    const lineas = cants.map(([id, c, sub]) => linea(String(id), c, sub > 0 ? Math.round(sub / c * 1e4) / 1e4 : 0));
    const cobrado = cants.map(([, , sub]) => sub);

    it('reparte el costo entre todas las unidades y el total no se mueve', () => {
        expect(repartirRegalos(lineas, cobrado)).toBe(1);
        for (const l of lineas) expect(['1.6237', '1.6238']).toContain(l.compra);
        expect(lineas.every(l => l.compra === l.compra_fin)).toBe(true);
        const t = totalesDelSobre(lineas, 'CCF', 0.01);
        expect(Number(t.total)).toBeCloseTo(2421.21, 2);
    });

    it('sin regalo no toca nada', () => {
        const sin = [linea('1', 10, 2), linea('2', 5, 3)];
        expect(repartirRegalos(sin)).toBe(0);
        expect(sin.map(l => l.compra)).toEqual(['2.0000', '3.0000']);
    });
});

describe('totalDelDocumento', () => {
    it('suma la percepción cuando el documento la deja fuera de la operación (Imberton)', () => {
        expect(totalDelDocumento({ montoTotalOperacion: 753.39, ivaPerci1: 6.67, totalPagar: 760.06 })).toBe(760.06);
    });
    it('no la suma dos veces cuando ya viene adentro', () => {
        expect(totalDelDocumento({ montoTotalOperacion: 760.06, ivaPerci1: 6.67, totalPagar: 760.06 })).toBe(760.06);
    });
    it('sin `ivaPerci1` pero con la percepción en lo que se paga (GAMMA)', () => {
        expect(totalDelDocumento({ montoTotalOperacion: 342.45, totalPagar: 345.48 })).toBe(345.48);
    });
    it('devuelve la retención: la descuenta el que paga, no cambia la compra', () => {
        expect(totalDelDocumento({ montoTotalOperacion: 113, ivaRete1: 1, totalPagar: 112 })).toBe(113);
    });
    it('sin percepción, la operación', () => {
        expect(totalDelDocumento({ montoTotalOperacion: 66.54, ivaPerci1: 0, totalPagar: 66.54 })).toBe(66.54);
        expect(totalDelDocumento({ totalPagar: 10 })).toBe(10);
        expect(totalDelDocumento(null)).toBe(null);
    });
});

/* 2026-10-30: la carga mandó `destino: "3"` escrito a mano —la ubicación de
 * Salud 1— y la compra 6472 dejó 150 unidades donde ningún inventario las ve.
 * La ubicación sale de `erp_sucursal_map`; ningún número fijo puede volver. */
describe('cargar-compra-erp · ubicación de destino', () => {
    const fuente = readFileSync(path.resolve(__dirname, '../../supabase/functions/cargar-compra-erp/index.ts'), 'utf8');
    it('no escribe la ubicación a mano', () => {
        // `id_ubicacion_destino: "0"` del traslado es otra cosa: el formulario
        // manda cero y la ubicación se elige al recibir.
        expect(fuente).not.toMatch(/[^_\w]destino:\s*["'`]\d+["'`]/);
        expect(fuente).toMatch(/destino:\s*String\(estanteBodega/);
    });
    it('compara contra la ubicación viva antes de mandar y comprueba el estante después', () => {
        expect(fuente).toMatch(/String\(x\.sobre\.destino\) !== String\(estante\)/);
        expect(fuente).toMatch(/existenciasDeUbicacion\(x\.cookie, ERP_BODEGA, estante\)/);
    });
});

describe('descuento al pie de la factura', () => {
    // RONASA 226C02B8 (15-oct-2026): 50 × $5.63 y 35 % al pie. Bodega la
    // había cargado antes a $3.6595, que es 5.63 × 0.65.
    const RESUMEN = {
        totalGravada: 281.5, subTotalVentas: 281.5, descuGravada: 98.52, descuExenta: 0, descuNoSuj: 0,
        subTotal: 182.98, totalDescu: 98.52, montoTotalOperacion: 206.77, totalPagar: 206.77,
    };
    it('se reparte en el costo y el total cuadra con el documento', () => {
        const f = factorDescuentoDeFactura(RESUMEN);
        const r = { descripcion: 'MEDIBRIZ', cantidad: 50, precio: 5.63, descuento: 0, exento: false, subtotal: 281.5 * f.gravada };
        expect(costoNeto(r)).toBe(3.6596);   // 182.98 ÷ 50: el subtotal que dice la factura
        const { linea } = lineaDelSobre(0, r, { tipo: 'producto', producto: CONO, factor: 1, lote: null, vence: '2028-03' });
        const tot = totalesDelSobre([linea], 'CCF', 0);
        expect(Math.abs(Number(tot.total) - 206.77)).toBeLessThanOrEqual(0.05);
    });
    it('sin descuento al pie no cambia nada', () => {
        expect(factorDescuentoDeFactura({ totalGravada: 100, subTotalVentas: 100, subTotal: 100 })).toEqual({ gravada: 1, exenta: 1 });
    });
    it('si el documento no lo resta, no se resta dos veces', () => {
        expect(factorDescuentoDeFactura({ ...RESUMEN, subTotal: 281.5 })).toEqual({ gravada: 1, exenta: 1 });
    });
});

describe('bonificados cobrados en el renglón y restados al pie', () => {
    /* Imberton, CCF 17725 (26-nov-2026): tres renglones «BONIF*» a $3.97 y
     * «Bonificación $15.89» al pie. Bodega los carga en el costo de su mismo
     * producto: 12 coco pagados + 2 de regalo = 14 a $3.4057. */
    const RESUMEN = { totalGravada: 650.87, subTotalVentas: 650.87, descuGravada: 15.89, descuExenta: 0, descuNoSuj: 0, subTotal: 634.98 };
    const cuerpo = [
        { descripcion: 'PACK PEDIALYTE COCO 60 500ML', ventaGravada: 47.68 },
        { descripcion: 'EPACOR 840 MGS 30 CBG CAJA', ventaGravada: 28.37 },
        { descripcion: 'BONIF* PACK PEDIALYTE COCO 60 500ML', ventaGravada: 7.95 },
        { descripcion: 'BONIF* PEDIALYTE FRESA 60', ventaGravada: 3.97 },
        { descripcion: 'BONIF* PACK PEDIALYTE UVA 60MEQ', ventaGravada: 3.97 },
    ];
    it('los reconoce sólo si suman lo que resta el pie', () => {
        expect([...bonificadosAlPie(cuerpo, RESUMEN)]).toEqual([2, 3, 4]);
        expect(bonificadosAlPie(cuerpo, { ...RESUMEN, descuGravada: 20, subTotal: 630.87 }).size).toBe(0);
        expect(bonificadosAlPie(cuerpo, { ...RESUMEN, subTotal: 650.87 }).size).toBe(0);   // el documento no lo resta
        expect(bonificadosAlPie(cuerpo.slice(0, 2), RESUMEN).size).toBe(0);
    });
    it('el pie no se reparte como descuento de los demás', () => {
        expect(factorDescuentoDeFactura(RESUMEN, cuerpo)).toEqual({ gravada: 1, exenta: 1 });
        expect(factorDescuentoDeFactura(RESUMEN).gravada).toBeCloseTo(634.98 / 650.87, 6);   // sin renglones, como antes
    });
    it('cada bonificado entra al costo de su producto y los demás no se mueven', () => {
        const l = (id, cant, compra) => ({
            id_producto: id, compra: compra.toFixed(4), compra_fin: compra.toFixed(4), venta: '5.6100', cant: String(cant),
            unidad: '1', vence: '', id_presentacion: '1', exento: 0, bandera: 'PRODUCTO', descripcion_ser: '-', numero_lote: '',
        });
        const lineas = [l('3925', 12, 3.9733), l('4458', 1, 28.37), l('97', 6, 3.9733), l('3925', 2, 0), l('97', 1, 0), l('99', 1, 0)];
        const cobrado = [47.68, 28.37, 23.84, 0, 0, 0];
        const bonif = [false, false, false, true, true, true];
        expect(repartirBonificados(lineas, cobrado, bonif)).toBe(2);   // uva no trae pagado aquí
        // 47.68 ÷ 14 = 3.40571…: alterna 3.4057/3.4058 para no correr el total, como Bodega.
        for (const i of [0, 2, 3, 4]) expect(['3.4057', '3.4058']).toContain(lineas[i].compra);
        expect(lineas[1].compra).toBe('28.3700');
        expect(lineas[5].compra).toBe('0.0000');   // sin pagado del mismo producto: lo toma `repartirRegalos`
        const coco = 12 * Number(lineas[0].compra) + 2 * Number(lineas[3].compra);
        expect(Math.abs(coco - 47.68)).toBeLessThanOrEqual(0.005);
    });
    it('el bonificado a un centavo suma su centavo al producto (Zablah, 26-nov)', () => {
        const l = (cant, compra) => ({
            id_producto: '1691', compra: compra.toFixed(4), compra_fin: compra.toFixed(4), venta: '5', cant: String(cant),
            unidad: '1', vence: '', id_presentacion: '1', exento: 0, bandera: 'PRODUCTO', descripcion_ser: '-', numero_lote: '',
        });
        const lineas = [l(1, 0.01), l(12, 3.53)];
        expect(repartirBonificados(lineas, [0.01, 42.36], [true, false])).toBe(1);
        for (const x of lineas) expect(['3.2592', '3.2593']).toContain(x.compra);   // 42.37 ÷ 13
    });
});

describe('bonificados con asterisco (Droguería Americana, 2-dic-2026)', () => {
    // [producto, cantidad, cobrado, bonificado]
    const F = [['coco', 120, 171.86], ['coco', 24, 36.96, 1], ['fresa', 100, 143.22], ['fresa', 20, 30.8, 1], ['rojos', 37, 52.99],
        ['rojos', 9, 13.86, 1], ['rojos', 8, 11.46], ['manzana', 25, 35.81], ['manzana', 5, 7.7, 1], ['mora', 55, 78.77], ['mora', 11, 16.94, 1],
        ['naranja', 25, 35.81], ['naranja', 5, 7.7, 1], ['uva', 30, 42.97], ['uva', 6, 9.24, 1]];
    const cuerpo = F.map(([p, cantidad, ventaGravada, b]) => ({ descripcion: `${b ? '*' : ''}SUEROX ${p}`, cantidad, ventaGravada }));
    const resumen = { totalGravada: 696.09, subTotalVentas: 696.09, descuGravada: 123.2, subTotal: 572.89 };
    it('los reconoce y no los toma como descuento de toda la factura', () => {
        expect(bonificadosAlPie(cuerpo, resumen).size).toBe(7);
        expect(factorDescuentoDeFactura(resumen, cuerpo)).toEqual({ gravada: 1, exenta: 1 });
    });
    it('pagadas y bonificadas quedan al mismo costo: $1.19', () => {
        const lineas = F.map(([p, c, v, b]) => ({
            id_producto: p, compra: (b ? 0 : v / c).toFixed(4), compra_fin: '0', venta: '2', cant: String(c), unidad: '1', vence: '',
            id_presentacion: '1', exento: 0, bandera: 'PRODUCTO', descripcion_ser: '-', numero_lote: '',
        }));
        const cobrado = F.map(([, , v, b]) => (b ? 0 : v));
        expect(repartirBonificados(lineas, cobrado, F.map(x => !!x[3]))).toBe(7);
        for (const x of lineas) expect(Math.abs(Number(x.compra) - 1.1935)).toBeLessThanOrEqual(0.0003);
        expect(Math.abs(lineas.reduce((a, x) => a + Number(x.compra) * Number(x.cant), 0) - 572.89)).toBeLessThanOrEqual(0.02);
    });
});

describe('regalo con 100 % de descuento (Pharmalat, 3-dic-2026)', () => {
    const l = (id, cant, compra, unidad = 1) => ({
        id_producto: id, compra: compra.toFixed(4), compra_fin: compra.toFixed(4), venta: '5', cant: String(cant),
        unidad: String(unidad), vence: '', id_presentacion: '1', exento: 0, bandera: 'PRODUCTO', descripcion_ser: '-', numero_lote: '',
    });
    it('cada regalo vale lo que costó su producto, como lo carga Bodega', () => {
        const lineas = [l('2626', 12, 15.61), l('2626', 3, 0), l('2631', 6, 7.36, 30), l('2631', 1, 0, 30), l('4420', 6, 3.26), l('4420', 1, 0)];
        const cobrado = [187.32, 0, 44.16, 0, 19.56, 0];
        const bonif = lineas.map(x => regaloDeSuProducto(x, '06140106011026'));
        expect(bonif).toEqual([false, true, false, true, false, true]);
        expect(repartirBonificados(lineas, cobrado, bonif)).toBe(3);
        expect(repartirRegalos(lineas, cobrado)).toBe(0);
        const c = lineas.map(x => Number(x.compra));
        [12.488, 12.488, 6.3086, 6.3086, 2.7943, 2.7943].forEach((v, i) => expect(Math.abs(c[i] - v)).toBeLessThanOrEqual(0.00011));
        expect(Math.abs(lineas.reduce((a, x) => a + Number(x.compra) * Number(x.cant), 0) - 251.04)).toBeLessThanOrEqual(0.005);
    });
    it('el regalo de Steiner es del pedido completo', () => {
        expect(regaloDeSuProducto(l('2812', 108, 0), '06140409670019')).toBe(false);
    });
});

describe('montos de la factura contra la carga', () => {
    it('gravado después del pie y percepción que Imberton no llena (CCF 17725)', () => {
        expect(montosDelDocumento({ totalGravada: 650.87, subTotalVentas: 650.87, descuGravada: 15.89, subTotal: 634.98,
            ivaPerci1: 0, montoTotalOperacion: 717.53, totalPagar: 723.88 }, 82.55)).toEqual({ gravada: 634.98, exenta: 0, percepcion: 6.35 });
    });
    it('percepción metida en la operación sin ivaPerci1 (Montreal, 18-nov)', () => {
        expect(montosDelDocumento({ totalGravada: 562.05, subTotal: 562.05, montoTotalOperacion: 640.74, totalPagar: 640.74 }, 73.07).percepcion).toBe(5.62);
    });
    it('un residuo que no es 1 % no se toma por percepción; en factura no hay residuo', () => {
        expect(montosDelDocumento({ totalGravada: 30, subTotal: 30, montoTotalOperacion: 36, totalPagar: 36 }, 3.9).percepcion).toBe(0);
        expect(montosDelDocumento({ totalGravada: 355, subTotal: 355, montoTotalOperacion: 355, totalPagar: 355 }).percepcion).toBe(0);
    });
    it('si el documento no resta el pie, el gravado queda como viene; ivaPerci1 manda si viene', () => {
        expect(montosDelDocumento({ totalGravada: 281.5, subTotalVentas: 281.5, descuGravada: 98.52, subTotal: 281.5,
            ivaPerci1: 2.82, montoTotalOperacion: 318.1, totalPagar: 320.92 })).toEqual({ gravada: 281.5, exenta: 0, percepcion: 2.82 });
    });
});

describe('cantidad a cargar que no da parejo', () => {
    const r = { descripcion: 'X', cantidad: 50, precio: 5.63, descuento: 0, exento: false, subtotal: 281.5 };
    it('menos de lo facturado frena y no infla el costo', () => {
        const res = lineaDelSobre(0, r, { tipo: 'producto', producto: CONO, factor: 0.9, lote: null, vence: '2028-03' });
        expect(res.linea).toBeNull();
        expect(res.problemas[0].texto).toMatch(/se cargan 45 y la factura cobra 50/);
    });
    it('un factor entero sigue entrando', () => {
        const res = lineaDelSobre(0, r, { tipo: 'producto', producto: CONO, factor: 2, lote: null, vence: '2028-03' });
        expect(res.linea?.cant).toBe('100');
    });
});

// Helios, 2026-12-08: «PROPILTIOURACILO PL 50 MG TAB UNID BLS X 10», 100
// tabletas a $0.2236 netas; en Bodega la unidad es el blíster de 10 a $2.0127.
describe('el proveedor factura suelto lo que Bodega vende en paquete', () => {
    const PTU = {
        id: 2001, nombre: 'PROPILTIOURACILO 50MG BLISTER X 10 TAB', perecedero: true, regulado: true,
        presentaciones: [{ id: '5001', unidad: 1, costo: 2.0127, precio: 3.5 }],
    };
    const r = { descripcion: 'PROPILTIOURACILO PL 50 MG TAB UNID BLS X 10', cantidad: 100, precio: 0.2236, descuento: 0, exento: false, subtotal: 22.36 };
    it('100 tabletas entran como 10 blísteres al costo del blíster', () => {
        const res = lineaDelSobre(0, r, { tipo: 'producto', producto: PTU, factor: 0.1, lote: '0045178', vence: '2029-09' });
        expect(res.problemas).toEqual([]);
        expect(res.linea).toMatchObject({ id_presentacion: '5001', unidad: '1', cant: '10', compra: '2.2360' });
    });
    it('«llegaron 50 de 100» sigue frenando: el costo saldría al doble', () => {
        const res = lineaDelSobre(0, r, { tipo: 'producto', producto: { ...PTU, presentaciones: [{ ...PTU.presentaciones[0], costo: 0.2236 }] }, factor: 0.5, lote: '0045178', vence: '2029-09' });
        expect(res.linea).toBeNull();
    });
    it('sin costo de antes no se puede distinguir de un faltante', () => {
        expect(fraccionDePaquete(0.1, 100, 0.2236, null)).toBeNull();
        expect(fraccionDePaquete(0.1, 105, 0.2236, 2.0127)).toBeNull();   // no da paquetes enteros
        expect(fraccionDePaquete(0.1, 100, 0.2236, 2.0127)).toBe(10);
    });
    it('el gemelo del navegador dice lo mismo', () => {
        for (const caso of [[0.1, 100, 0.2236, 2.0127], [0.5, 100, 0.2236, 0.2236], [0.1, 100, 0.2236, null], [0.9, 50, 5.63, 0.665]]) {
            expect(fraccionNavegador(...caso)).toBe(fraccionDePaquete(...caso));
        }
    });
});

describe('viñeta', () => {
    const r = { descripcion: 'X', cantidad: 10, precio: 0.7, descuento: 0, exento: false, subtotal: 7 };
    it('sin viñeta nueva va la de Bodega y se informa la anterior', () => {
        const res = lineaDelSobre(0, r, { tipo: 'producto', producto: CONO, factor: 1, lote: null, vence: '2028-03' });
        expect(res.linea.venta).toBe('1.0000');
        expect(res.detalle.venta_anterior).toBe(1);
    });
    it('la viñeta leída en la caja viaja como precio de venta', () => {
        const res = lineaDelSobre(0, r, { tipo: 'producto', producto: CONO, factor: 1, lote: null, vence: '2028-03', venta: 1.25 });
        expect(res.linea.venta).toBe('1.2500');
        expect(res.problemas).toEqual([]);
    });
    it('una viñeta absurda frena', () => {
        const res = lineaDelSobre(0, r, { tipo: 'producto', producto: CONO, factor: 1, lote: null, vence: '2028-03', venta: 10 });
        expect(res.problemas[0].texto).toMatch(/muy lejos/);
    });
});

describe('factor en la descripción: empaque nombrado', () => {
    it('FARDO … DE 25 UNIDADES', () => {
        expect(factorEnLaDescripcion('FARDO AGUA $ 0.9166 DE 25 UNIDADES 500 ml')).toBe(25);
    });
    it('sin palabra de empaque no cuenta', () => {
        expect(factorEnLaDescripcion('AMOXICILINA X 30 UNIDADES')).toBe(null);
    });
});

import { pistasDeDiferencia } from '../../supabase/functions/_shared/compraSobre.ts';

describe('pistasDeDiferencia: qué revisar cuando el total no cuadra', () => {
    const base = { tasaPercepcion: 0, tipoDoc: 'CCF', hayRegalos: false };
    it('nombra el renglón que se cargó con otra presentación', () => {
        const p = pistasDeDiferencia({
            ...base, diferencia: 111.33,
            resumen: { totalGravada: 182.98, tributos: [{ codigo: '20', valor: 23.79 }] },
            carga: { gravada: 281.50, exenta: 0, iva: 36.60, percepcion: 0 },
            renglones: [
                { renglon: 0, descripcion: 'ACETAMINOFEN X 100', armado: 30, cobrado: 30 },
                { renglon: 1, descripcion: 'IBUPROFENO CAJA X 10', armado: 251.50, cobrado: 152.98 },
            ],
        });
        expect(p.some(t => t.startsWith('Producto 2 «IBUPROFENO CAJA X 10»') && t.includes('sobran $98.52'))).toBe(true);
        expect(p.some(t => t.startsWith('Producto 1'))).toBe(false);
    });
    it('la percepción que el proveedor no tiene en su ficha (IMBERTON)', () => {
        const p = pistasDeDiferencia({
            ...base, diferencia: -6.67,
            resumen: { totalGravada: 666.72, ivaPerci1: 6.67, tributos: [{ codigo: '20', valor: 86.67 }] },
            carga: { gravada: 666.72, exenta: 0, iva: 86.67, percepcion: 0 },
            renglones: [{ renglon: 0, descripcion: 'X', armado: 666.72, cobrado: 666.72 }],
        });
        expect(p).toHaveLength(1);
        expect(p[0]).toMatch(/^Percepción: la factura trae \$6\.67 y la carga calcula \$0\.00/);
    });
    it('otros impuestos que son exactamente la diferencia', () => {
        const p = pistasDeDiferencia({
            ...base, diferencia: -2.4,
            resumen: { totalGravada: 100, tributos: [{ codigo: '20', valor: 13 }, { codigo: 'D1', descripcion: 'FOVIAL', valor: 2.4 }] },
            carga: { gravada: 100, exenta: 0, iva: 13, percepcion: 0 },
            renglones: [{ renglon: 0, descripcion: 'X', armado: 100, cobrado: 100 }],
        });
        expect(p).toEqual(['La factura trae otros impuestos que la carga no suma: FOVIAL $2.40. Son exactamente la diferencia.']);
    });
    it('centavos sin causa visible = redondeo', () => {
        const p = pistasDeDiferencia({
            ...base, diferencia: 0.08,
            resumen: { totalGravada: 100, tributos: [{ codigo: '20', valor: 13 }] },
            carga: { gravada: 100.04, exenta: 0, iva: 13.01, percepcion: 0 },
            renglones: [{ renglon: 0, descripcion: 'X', armado: 100.04, cobrado: 100 }],
        });
        expect(p).toHaveLength(1);
        expect(p[0]).toMatch(/redondeo/);
    });
    it('con regalos no acusa renglones: el reparto mueve el costo a propósito', () => {
        const p = pistasDeDiferencia({
            ...base, hayRegalos: true, diferencia: 3,
            resumen: { totalGravada: 100, tributos: [{ codigo: '20', valor: 13 }] },
            carga: { gravada: 100, exenta: 0, iva: 13, percepcion: 0 },
            renglones: [{ renglon: 0, descripcion: 'X', armado: 80, cobrado: 100 }, { renglon: 1, descripcion: 'REGALO', armado: 20, cobrado: 0 }],
        });
        expect(p.some(t => t.startsWith('Producto'))).toBe(false);
    });
});

describe('producto nuevo: precios, % y varios códigos (2026-12-19)', () => {
    const html = readFileSync(path.join(process.cwd(), 'tests/fixtures/erp/editar-producto-5106.html'), 'utf8');
    const base = leerModelo(5106, html);

    it('lee los % de «Precios automáticos» del modelo', () => {
        const h = html + '<input type="text" class="form-control desc0" value="0"><input class="desc1 form-control" value="5"><input class="desc2" value="8.5">';
        expect(leerModelo(5106, h).descuentos).toEqual([0, 5, 8.5, 0, 0, 0, 0]);
    });

    it('los precios y % que escribe la persona mandan', () => {
        const s = sobreDeProductoNuevo({ ...base, descuentos: [0, 5, 0, 0, 0, 0, 0] }, {
            nombre: 'X NUEVO', barcode: '7401090899999', costo: 0.6, precio: 2,
            precios: [2, 1.9, 1.8, 1.7, 0, 0, 0.01], descuentos: [0, 5, 10, 15, 0, 0, 0],
        });
        expect(s.lista).toBe('1,1X1,1,0,0,0.6000,7401090899999,2.0000#1.9000#1.8000#1.7000#0.0000#0.0000#0.0100#;');
        expect([0, 1, 2, 3].map((i) => s[`desc${i}`])).toEqual(['0', '5', '10', '15']);
    });

    it('sin % propios, copia los del modelo (antes iban en 0)', () => {
        const s = sobreDeProductoNuevo({ ...base, descuentos: [0, 5, 8.5, 0, 0, 0, 0] }, { nombre: 'X', barcode: '', costo: 0.6, precio: 1 });
        expect([s.desc1, s.desc2]).toEqual(['5', '8.5']);
    });

    it('cada código alterno es otra presentación 1X1 con su código', () => {
        const s = sobreDeProductoNuevo(base, { nombre: 'X', barcode: '7401090899999', barcodes: ['7401090899999', '12345678'], costo: 0.6, precio: 1 });
        expect(s.cuantos).toBe('2');
        expect(s.barcode).toBe('7401090899999');
        const filas = s.lista.split(';').filter(Boolean).map((f) => f.split(','));
        expect(filas.map((f) => f[6])).toEqual(['7401090899999', '12345678']);
        // Cada código en otro tipo UNIDAD: el sistema no acepta dos del mismo tipo.
        expect(filas.map((f) => f[0])).toEqual(['1', '102']);
    });

    it('una presentación extra lleva su factor, su costo y sus precios × factor', () => {
        const s = sobreDeProductoNuevo(base, {
            nombre: 'X', barcode: '7401090899999', costo: 0.25, precio: 0.5, precios: [0.5, 0.45, 0, 0, 0, 0, 0.01],
            presentaciones: [{ idPp: 21, unidades: 10, barcode: '7401090899990' }, { idPp: 9, unidades: 100, precios: [40, 38, 0, 0, 0, 0, 0.01] }],
        });
        expect(s.cuantos).toBe('3');
        const filas = s.lista.split(';').filter(Boolean);
        expect(filas[1]).toBe('21,1X10,10,0,0,2.5000,7401090899990,5.0000#4.5000#0.0000#0.0000#0.0000#0.0000#0.0100#');
        expect(filas[2]).toBe('9,1X100,100,0,0,25.0000,,40.0000#38.0000#0.0000#0.0000#0.0000#0.0000#0.0100#');
    });

    it('valida las presentaciones extra', () => {
        expect(problemasDePresentaciones([{ idPp: 21, unidades: 10 }], ['7401090899999'])).toEqual([]);
        expect(problemasDePresentaciones([{ idPp: 1, unidades: 10 }], ['7401090899999'])[0]).toMatch(/mismo tipo/);
        // Una caja no se crea por debajo de su costo (costo × factor).
        expect(problemasDePresentaciones([{ idPp: 21, unidades: 10 }], [], 1, 1.5)).toEqual([]);
        expect(problemasDePresentaciones([{ idPp: 21, unidades: 10, precios: [9, 0, 0, 0, 0, 0, 0] }], [], 1, 1.5)[0]).toMatch(/no es mayor que el costo \(\$10\.00\)/);
        expect(problemasDePresentaciones([{ idPp: 21, unidades: 10, precios: [12, 0, 0, 0, 0, 0, 0] }], [], 1, 1.5)).toEqual([]);
        expect(problemasDePresentaciones([{ idPp: 21, unidades: 1 }], [])[0]).toMatch(/factor/);
        expect(problemasDePresentaciones([{ idPp: 21, unidades: 10 }, { idPp: 9, unidades: 10 }], [])[0]).toMatch(/dos presentaciones de 10/);
        expect(problemasDePresentaciones(null, ['1', '2', '3', '4', '5'])[0]).toMatch(/4 códigos/);
    });

    it('valida los precios y los %', () => {
        expect(problemasDePrecios([2, 1.9, 1.8, 1.7, 0, 0, 0.01], [0, 5, 10, 15, 0, 0, 0])).toEqual([]);
        expect(problemasDePrecios([2, 2.5, 0, 0, 0, 0, 0], null)[0]).toMatch(/mayor que el Regular/);
        expect(problemasDePrecios([2, -1, 0, 0, 0, 0, 0], null)[0]).toMatch(/negativo/);
        expect(problemasDePrecios([2, 1], null)[0]).toMatch(/7 precios/);
        expect(problemasDePrecios(null, [0, 100, 0, 0, 0, 0, 0])[0]).toMatch(/descuento/);
        expect(problemasDePrecios(null, null)).toEqual([]);
    });
});
