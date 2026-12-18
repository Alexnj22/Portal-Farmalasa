import { describe, it, expect } from 'vitest';
import {
    aMesYAnio, loteValido, loteSinRotulo, deTextoLibre, loteYVence,
    nombreLimpio, sinSufijoDeFecha,
} from '../../supabase/functions/_shared/loteVencimiento.ts';

// Lote y vencimiento de una compra, leídos del texto del proveedor.
//
// **Estas pruebas existen porque lo que produce este código entra al inventario
// como fecha de vencimiento de un medicamento.** Un mes corrido o un lote
// inventado no dan error: se descubren contando, o no se descubren.
//
// Las cadenas de abajo son LITERALES de producción —`items_text` y el texto de
// los PDF, leídos el 2026-08-16—, no ejemplos redactados. Ese es el punto: un
// caso inventado prueba la regex contra sí misma.
//
// El año de referencia va fijo en 2026 para que la ventana de fechas creíbles
// no dependa de cuándo se corran las pruebas.
const A = 2026;

describe('aMesYAnio — el día del proveedor es ruido', () => {
    it('descarta el día en dd/mm/aaaa', () => {
        expect(aMesYAnio('01/01/2030', A)).toBe('2030-01-01');   // COFARSAL
        expect(aMesYAnio('31/10/2027', A)).toBe('2027-10-01');   // RONASA
        expect(aMesYAnio('30/11/2027', A)).toBe('2027-11-01');   // AMERICANA
        expect(aMesYAnio('18-07-2027', A)).toBe('2027-07-01');   // IMBERTON
    });

    it('acepta mes/año a secas', () => {
        expect(aMesYAnio('04/2028', A)).toBe('2028-04-01');      // GAMMA
        expect(aMesYAnio('12-27', A)).toBe('2027-12-01');        // VIJOSA
    });

    it('rechaza el precio que parece fecha', () => {
        // El caso real: `12.00` de LETERAGO se leía como diciembre del 2000 y
        // corría el ancla del lote un campo entero.
        expect(aMesYAnio('12.00', A)).toBeNull();
        expect(aMesYAnio('5.00', A)).toBeNull();
        expect(aMesYAnio('7.000000', A)).toBeNull();
    });

    it('rechaza el mes imposible y el año fuera de ventana', () => {
        expect(aMesYAnio('13/2028', A)).toBeNull();
        expect(aMesYAnio('00/2028', A)).toBeNull();
        expect(aMesYAnio('01/1999', A)).toBeNull();
        expect(aMesYAnio('01/2099', A)).toBeNull();
        expect(aMesYAnio('30112027', A)).toBeNull();   // sin separadores: no se adivina
        expect(aMesYAnio(null, A)).toBeNull();
        expect(aMesYAnio('', A)).toBeNull();
    });

    it('un vencimiento recién vencido sigue siendo creíble', () => {
        // Se compra stock por vencer y se recibe con fecha pasada; lo que no
        // existe es un vencimiento de hace 26 años.
        expect(aMesYAnio('01/2024', A)).toBe('2024-01-01');
    });
});

describe('loteValido — un lote inventado es peor que ninguno', () => {
    it('rechaza el guion del rótulo de IMBERTON', () => {
        expect(loteValido('-')).toBeNull();
        expect(loteValido('--')).toBeNull();
        expect(loteValido('')).toBeNull();
        expect(loteValido(null)).toBeNull();
    });
    it('acepta un lote de verdad', () => {
        expect(loteValido('D26017')).toBe('D26017');
        expect(loteValido('8168')).toBe('8168');
    });
});

describe('deTextoLibre — el formato de cada proveedor', () => {
    const casos = [
        ['COFARSAL',
         'FARDEL|LORATADINA FARDEL 5.0mg/5ml x 60 ml Lote: 6165 Cant.: 4. Fecha Exp.: 01/05/2029',
         '6165', '2029-05-01'],
        ['RONASA',
         '012111 TOTALVIT KID JARABE X 120 ML LOTE: 251082 VENCE: 31/10/2027',
         '251082', '2027-10-01'],
        ['NUEVA SAN CARLOS',
         'SA010079 BRONCATOX JBE X 120 ML LOTE: 118655 VENCE: 30/11/2027',
         '118655', '2027-11-01'],
        ['VIJOSA (mes y año, sin día)',
         'VIDOL011-02 DOLO RELAFLEX T 10 TABLETAS RECUBIERTAS LOTE: 2509096 (V-12-27) CANT: 1',
         '2509096', '2027-12-01'],
        ['AMERICANA (posicional entre pipes)',
         'OVESTIN CREMA 1MG. X 15GR.|B22625K|30/11/2027|7.000000',
         'B22625K', '2027-11-01'],
        ['SANTA LUCIA (posicional, con código de barras en el nombre)',
         'NEUFIL JARABE X 200 ML 5600360210054|250887|31/01/2031|FCO|0.00',
         '250887', '2031-01-01'],
        ['MONTREAL (token antes del rótulo)',
         'SUVIAR 5 MG X 45 TAB L60640 V. 01-04-2029 2',
         'L60640', '2029-04-01'],
        ['IMBERTON (la fila entera rotulada)',
         'SIMILAC RICE 400GX6IT cantidad - lote - fecha caducidad 2 - 790748N11 - 18-07-2027',
         '790748N11', '2027-07-01'],
    ];

    for (const [quien, texto, lote, vence] of casos) {
        it(`${quien}`, () => {
            expect(deTextoLibre(texto, A)).toEqual({ lote, vence });
        });
    }

    it('LETERAGO: el precio no es la fecha, y `false` no es el lote', () => {
        // Sin la ventana de años, esto devolvía { lote: 'false', vence: '2000-12-01' }.
        const r = deTextoLibre('false|12.00|02197|01/12/2027|5.00|', A);
        expect(r.vence).toBe('2027-12-01');
        expect(r.lote).not.toBe('false');
        expect(r.lote).toBe('02197');
    });

    it('no inventa nada cuando el proveedor no lo manda', () => {
        // CONGELADOS y STEINER: nombre|código de barras|unidades|empaque.
        expect(deTextoLibre('Choco Cono Sarita|7401090803022|15.000 |Caja', A))
            .toEqual({ lote: null, vence: null });
        expect(deTextoLibre('ELECTROLIT MORA AZUL 625ML | 7501125184277', A))
            .toEqual({ lote: null, vence: null });
        // SAVONA: sólo el nombre.
        expect(deTextoLibre('PALETA SANDIA CJA 25U', A))
            .toEqual({ lote: null, vence: null });
    });

    it('no confunde el gramaje con un lote', () => {
        expect(loteSinRotulo('AGUA FRIA 500ML 30/09/2027', A)).toBeNull();
        expect(loteSinRotulo('TAB. X 30 V. 01-04-2029', A)).toBeNull();
    });
});

describe('loteYVence — la descripción primero, el PDF después', () => {
    const pdfGamma =
        'CUERPO DEL DOCUMENTO Código Descripción Lote Vence Cant. Precio unitario $ ' +
        'Ventas no sujetas $ Ventas exentas $ Ventas afectas $ ' +
        '21AG ADEMIN GOT. PED. F X 15ml. D26017 04/2028 4.00 2.548673 10.19 ' +
        '18AG AZTHOMAC 200mg/5ml. Polv. P/S. F X 30ml. E26078 05/2028 2.00 5.141593 10.28';

    it('GAMMA: columnas del PDF, ancladas entre la descripción y la cantidad', () => {
        expect(loteYVence(pdfGamma, {
            descripcion: 'ADEMIN GOT. PED. F X 15ml.', cantidad: 4,
        }, A)).toEqual({ lote: 'D26017', vence: '2028-04-01', de: 'pdf/columnas' });
    });

    it('GAMMA: el segundo renglón no se lleva el lote del primero', () => {
        expect(loteYVence(pdfGamma, {
            descripcion: 'AZTHOMAC 200mg/5ml. Polv. P/S. F X 30ml.', cantidad: 2,
        }, A)).toEqual({ lote: 'E26078', vence: '2028-05-01', de: 'pdf/columnas' });
    });

    it('MENFAR: rótulos en el PDF, y el vencimiento que el proveedor NO manda', () => {
        const pdf = '1 11502 6 MONOCINQUE 40MG 30COMP. Lote: 12007A Vencimiento: ? Cantidad: 6 12.88';
        expect(loteYVence(pdf, { descripcion: 'MONOCINQUE 40MG 30COMP.', cantidad: 6 }, A))
            .toEqual({ lote: '12007A', vence: null, de: 'pdf/rotulos' });
    });

    it('cuando está en la descripción, ni mira el PDF', () => {
        const r = loteYVence('un pdf que no dice nada de esto', {
            descripcion: 'X LOTE: 251082 VENCE: 31/10/2027', cantidad: 3,
        }, A);
        expect(r).toEqual({ lote: '251082', vence: '2027-10-01', de: 'descripcion' });
    });

    it('sin ancla devuelve nulo — no adivina', () => {
        expect(loteYVence('otro documento entero', { descripcion: 'PALETA SANDIA CJA 25U', cantidad: 1 }, A))
            .toEqual({ lote: null, vence: null, de: 'no encontrado' });
        expect(loteYVence('', { descripcion: '', cantidad: 1 }, A).lote).toBeNull();
    });
});

describe('nombreLimpio — lo que se busca en el catálogo', () => {
    const casos = [
        // COFARSAL: `LAB|NOMBRE …cola…`, el nombre va DESPUÉS del pipe
        ['FARDEL|LORATADINA FARDEL 5.0mg/5ml x 60 ml Lote: 6165 Cant.: 4. Fecha Exp.: 01/05/2029',
         'LORATADINA FARDEL 5.0mg/5ml x 60 ml'],
        // AMERICANA: `NOMBRE|lote|fecha|cant`, el nombre va ANTES
        ['OVESTIN CREMA 1MG. X 15GR.|B22625K|30/11/2027|7.000000',
         'OVESTIN CREMA 1MG. X 15GR.'],
        ['RONASA sin pipes: TOTALVIT KID JARABE X 120 ML LOTE: 251082 VENCE: 31/10/2027'
            .replace('RONASA sin pipes: ', ''),
         'TOTALVIT KID JARABE X 120 ML'],
        ['SUVIAR 5 MG X 45 TAB L60640 V. 01-04-2029 2', 'SUVIAR 5 MG X 45 TAB L60640'],
        ['VIDOL011-02 DOLO RELAFLEX T 10 TABLETAS RECUBIERTAS LOTE: 2509096 (V-12-27) CANT: 1',
         'VIDOL011-02 DOLO RELAFLEX T 10 TABLETAS RECUBIERTAS'],
        ['SIMILAC RICE 400GX6IT cantidad - lote - fecha caducidad 2 - 790748N11 - 18-07-2027',
         'SIMILAC RICE 400GX6IT'],
        ['Choco Cono Sarita|7401090803022|15.000 |Caja', 'Choco Cono Sarita'],
        ['ADEMIN GOT. PED. F X 15ml.', 'ADEMIN GOT. PED. F X 15ml.'],
    ];
    for (const [entra, sale] of casos) {
        it(`«${entra.slice(0, 42)}…»`, () => expect(nombreLimpio(entra)).toBe(sale));
    }
    it('no se queda vacío ni con basura', () => {
        expect(nombreLimpio('')).toBe('');
        expect(nombreLimpio(null)).toBe('');
    });
});

// BRANDSTAR, 2026-11-05: rótulo «FECHA VENC.» y fecha aaaa-mm-dd.
import { deTextoLibre as _deTextoLibre, nombreLimpio as _nombreLimpio } from '../../supabase/functions/_shared/loteVencimiento.ts';
describe('BRANDSTAR — FECHA VENC.: aaaa-mm-dd', () => {
    it('lee lote y vencimiento', () => {
        expect(_deTextoLibre('CAJA ALIN DEPOT AMPOLLA  X 2ML, 4MG/ML LOTE:BFB028 FECHA VENC.:2029-02-28 DESC.: 21.00', 2026))
            .toEqual({ lote: 'BFB028', vence: '2029-02-01' });
        expect(_deTextoLibre('CAJA MELOFLEX RELAX 15 MG X 10 COMP LOTE:2619194 FECHA VENC.:2028-03-31 DESC.: 17.00', 2026))
            .toEqual({ lote: '2619194', vence: '2028-03-01' });
    });
    it('el nombre queda limpio', () => {
        expect(_nombreLimpio('CAJA MELOFLEX RELAX 15 MG X 10 COMP LOTE:2619194 FECHA VENC.:2028-03-31 DESC.: 17.00'))
            .toBe('CAJA MELOFLEX RELAX 15 MG X 10 COMP');
    });
});

// Formatos de la cola del 2026-11-05, con el texto LITERAL de cada proveedor.
import { loteYVence as _loteYVence } from '../../supabase/functions/_shared/loteVencimiento.ts';
describe('proveedores leídos el 2026-11-05', () => {
    const lee = (pdf, descripcion, cantidad) => { const r = _loteYVence(pdf, { descripcion, cantidad }, 2026); return { lote: r.lote, vence: r.vence }; };
    it('INCOFA: «26F194 05/2029Lote Vence»', () => {
        expect(lee('Unidad 15.1858GINKGO BILOBA3.000 36.44601 FRA 0.00000.000.000020.0000 26F194 05/2029Lote Vence PP. $ 21.45 16.9911VITAMINA C', 'GINKGO BILOBA', 3))
            .toEqual({ lote: '26F194', vence: '2029-05-01' });
    });
    it('DROMEDIC: «L: 6E004 V:05/2030»', () => {
        expect(lee('DROGUERIA DROMEDIC, LTDA DE C.V. STORVAS 10 MG TAB REC X 30 CP $ 61.86$ 19.334.000101A01201 20% L: 6E004 V:05/2030 Cja X 30 STORVAS 20', 'STORVAS 10 MG TAB REC X 30 CP', 4))
            .toEqual({ lote: '6E004', vence: '2030-05-01' });
    });
    it('REDIFAR: «L: T25D017 V:12/2027»', () => {
        expect(lee('REDIFAR, S.A. DE C.V. VM VITAFUSIN ADU D/5ML C/1FAMP SI $ 412.50$ 16.500025PRD0364 L: T25D017 V:12/2027 $ 412.50', 'VM VITAFUSIN ADU D/5ML C/1FAMP SI', 25))
            .toEqual({ lote: 'T25D017', vence: '2027-12-01' });
    });
    it('DROGUERÍA CENTROAMERICANA: lote sin rótulo antes de dd/mm/aaaa', () => {
        expect(lee('Lote Vence % Valor FELDOM INY. 75 MG. CX 1 AMP. 1.9500 97.5017091 59 261813 01/03/203050 18+ 35.100.00% POLINSANA', 'FELDOM INY. 75 MG. CX 1 AMP.', 50))
            .toEqual({ lote: '261813', vence: '2030-03-01' });
    });
    it('MEDIDENT: el lote pegado al importe', () => {
        expect(lee('1 FLETE 2.03 2.03S/N 52517380 5 JARDIANZ 10 MG. X 30 TABLETAS 44.37 221.85H60016 31/07/2028 DESCUENTO DEL 12%', 'JARDIANZ 10 MG. X 30 TABLETAS', 5))
            .toEqual({ lote: 'H60016', vence: '2028-07-01' });
    });
    it('CEFA: «D56307/31MAR28»', () => {
        expect(lee('4 Unidad DAIVOBET UNGUENTO 30g D56307/31MAR28 26.81000 5.00 25.46950', 'DAIVOBET UNGUENTO 30g', 4))
            .toEqual({ lote: 'D56307', vence: '2028-03-01' });
    });
    it('FARMEX: «L 25C2703 V 30/3/2027»', () => {
        expect(lee('SV28 SUPLEX TRI SOL INY VIAL 10ML L 25C2703 V 30/3/2027 10.58 0.006.00 63.50 SV38', 'SUPLEX TRI SOL INY VIAL 10ML', 6))
            .toEqual({ lote: '25C2703', vence: '2027-03-01' });
    });
    it('INVERSIONES HOSPITALARIAS: «| 09/27 | 25I245-1» en la descripción', () => {
        expect(lee('', 'LACTOSI PLUS CX20 TAB.    P.P 21.00| 09/27   | 25I245-1', 4))
            .toEqual({ lote: '25I245-1', vence: '2027-09-01' });
    });
    it('un flete sin lote no inventa uno', () => {
        expect(lee('', 'FLETE', 1)).toEqual({ lote: null, vence: null });
    });
});

// LANCASCO (facturador «Factured», 2026-11-05): la descripción del JSON no trae
// nada y el PDF pone `L.14360 (6) V.2028-04-30` entre la descripción y el
// precio. Texto tal cual lo extrae `unpdf` en el servidor.
describe('LANCASCO: L.lote (unidades) V.aaaa-mm-dd', () => {
    const pdf = 'N° Cantidad Unidad Descripción Lote Fecha de Venc. Precio Unitario Descuento por item 1 6 Unidad ASTROTON H4 CON GINSENG Y MACA X 60 CÁPSULAS (ES) L.14360 (6) V.2028-04-30 12.2800 12.28 0.00 0.00 0.00 61.40 SUMA DE VENTAS:';
    it('lee lote y vencimiento del PDF', () => {
        const r = loteYVence(pdf, { descripcion: 'ASTROTON H4 CON GINSENG Y MACA X 60 CÁPSULAS (ES)', cantidad: 6 }, 2026);
        expect(r.lote).toBe('14360');
        expect(r.vence).toBe('2028-04-01');
    });
    it('y en texto libre, sin el paréntesis', () => {
        expect(deTextoLibre('ALGO X 30 L.AB123 V.2027-11-15', 2026)).toEqual({ lote: 'AB123', vence: '2027-11-01' });
    });
});

// Revisión de toda la cola, 2026-11-05: tres formas que no se leían o se leían mal.
describe('cola del 2026-11-05', () => {
    it('ROWALT: V: mm/aa con rótulo', () => {
        expect(deTextoLibre('BUCLORHEX SOL X 120 ML L: 28H26  V: 08/29', 2026)).toEqual({ lote: '28H26', vence: '2029-08-01' });
        expect(deTextoLibre('DENTALGESIC X 100 TAB L: 21J26  V:09/29', 2026)).toEqual({ lote: '21J26', vence: '2029-09-01' });
    });
    it('Gatorade: los importes de la columna no son un lote', () => {
        const pdf = 'Ventas gravadas 1 6.00 Unidad AA027020 - Gatorade Lima Limon 24/350Ml Pad 0.4817 0.00 2.8902 2 6.00 Unidad';
        const r = loteYVence(pdf, { descripcion: 'Gatorade Lima Limon 24/350Ml Pad', cantidad: 6 }, 2026);
        expect(r.lote).toBeNull();
    });
    it('FARMEX: la descripción del JSON no está en el PDF, el precio sí', () => {
        const pdf = 'SV28 SUPLEX TRI SOL INY VIAL 10ML L 25C2703 V 30/3/2027 10.58 0.006.00 63.50 SV38 CETRAXAL PLUS 10ML L X577 V 30/9/2027 11.96 0.008.00 95.65 CIENTO';
        const r = loteYVence(pdf, { descripcion: 'GOTAS SOLUCION OTICA', cantidad: 8, precioUni: 11.96 }, 2026);
        expect(r).toEqual({ lote: 'X577', vence: '2027-09-01', de: 'pdf/precio' });
    });
});

describe('ancla por precio: la fecha pegada al precio', () => {
    it('el flete no se lleva el lote del producto de antes', () => {
        const pdf = '11FG FOLHEM 5mg. Tab. C X 30 K26064 09/2029 15.00 1.938053 29.07 FLE ZX FLETE 1.00 1.132743 1.13 Valor en letras';
        expect(loteYVence(pdf, { descripcion: 'ZX FLETE X', cantidad: 1, precioUni: 1.132743 }, 2026).lote).toBeNull();
    });
});

describe('formatos medidos contra lo cargado en octubre (2026-11-05)', () => {
    it('RODIM: «CLOTEN» no es el rótulo «lote»', () => {
        expect(deTextoLibre('RODIM|CLOTEN UÑAS X 1 CAPSULA RODIM \rLote: 39A Cant.: 4. Fecha Exp.: 01/07/2027', 2026))
            .toEqual({ lote: '39A', vence: '2027-07-01' });
        expect(deTextoLibre('RODIM|CLOTEN UÑA CREMA CAJA x TUBO x 15g. + 3 LIMAS RODIM \rLote: F05 Cant.: 1. Fecha Exp.: 01/03/2027', 2026).lote).toBe('F05');
    });
    it('LETERAGO: «Lotesoft» es el nombre, el lote va entre barras', () => {
        expect(deTextoLibre('false|1.00|00249|31/05/2028|18.00| | | |Lotesoft 0.5%mg / 5ml susp oft esté', 2026))
            .toEqual({ lote: '00249', vence: '2028-05-01' });
        expect(deTextoLibre('false|1.00|L 5099S1|30/04/2028|10.00| | | |Enterex total fresa 400gr x 1 lat polvo', 2026).lote).toBe('L5099S1');
    });
    it('OVIDIO VIDES: prefijo con espacio entre barras', () => {
        expect(deTextoLibre('EDYSVEN 2 MG X 28 COMPRIMIDOS|F 250593|19/05/2027|10.00', 2026))
            .toEqual({ lote: 'F250593', vence: '2027-05-01' });
    });
    it('FARNET: @@lote - Vence', () => {
        expect(deTextoLibre('CEFACTAL 250 MG / 5 ML FCO. 60 ML.@@DX612 - Vence: 30/05/2028', 2026))
            .toEqual({ lote: 'DX612', vence: '2028-05-01' });
        expect(deTextoLibre('PERINEURAL 500 MCG X 30 TABS..@@GT526 - Vence: 31/05/2029', 2026).lote).toBe('GT526');
    });
});

describe('PDF: la ventana de rótulos no se lleva el renglón vecino (2026-11-05)', () => {
    const ronasa = '010504 2 Unidad ENPRIL 5 MG CAJA X 50 TABLETAS LOTE: 260217 VENCE: 28/02/2029 $8.07 $0.00 $0.00 $0.00 $16.14 180501 2 Unidad ESOMEPRAKEM 40 MG CAJA X 10 CAP OFERTA (1+1) $11.86 $0.00 $0.00 $0.00 $23.72 010618 4 Unidad FURONTAL 40 MG CAJA X 10 TABLETAS LOTE: 260602 VENCE: 30/06/2029 $0.88';
    const otras = ['ENPRIL 5 MG CAJA X 50 TABLETAS', 'ESOMEPRAKEM 40 MG CAJA X 10 CAP OFERTA (1+1)', 'FURONTAL 40 MG CAJA X 10 TABLETAS'];
    it('RONASA: la oferta sin lote no toma el de FURONTAL', () => {
        expect(loteYVence(ronasa, { descripcion: otras[1], cantidad: 2, precioUni: 11.86 }, 2026, otras).lote).toBeNull();
        expect(loteYVence(ronasa, { descripcion: otras[2], cantidad: 4, precioUni: 0.88 }, 2026, otras))
            .toMatchObject({ lote: '260602', vence: '2029-06-01' });
    });
    it('GUARDADO: mayúsculas distintas y el -MMAA pegado al lote', () => {
        const t = 'ALCON ALC-11042 [ALC-11042] SYSTANE COMPLETE SP FCO X 10 ML LOTE: 139H6-0128 - VENCE: 30/01/2028 - CANT: (1.0) 1.0 $ 16.8500';
        expect(loteYVence(t, { descripcion: '[ALC-11042] SYSTANE COMPLETE SP Fco x 10 ml', cantidad: 1, precioUni: 16.85 }, 2026))
            .toMatchObject({ lote: '139H6', vence: '2028-01-01', de: 'pdf/rotulos' });
    });
    it('MEDICAL PHARMA: una fecha suelta después del producto no es su vencimiento', () => {
        const t = 'Unidad Lote Vence 31/03/2030 3.3375T0391 VASOTRATE 75MG X 20 TABLETAS -T7.000 23.36261 PRODUCTO TERMINADO 0.00000.000%2612 31/05/2029 11.5752T0395 VITANERAL';
        expect(loteYVence(t, { descripcion: 'VASOTRATE 75MG X 20 TABLETAS -T', cantidad: 7, precioUni: 3.337522 }, 2026).vence).toBeNull();
    });
    it('sinSufijoDeFecha sólo quita lo que coincide con el vencimiento', () => {
        expect(sinSufijoDeFecha('B726-0628', '2028-06-01')).toBe('B726');
        expect(sinSufijoDeFecha('B726-0628', '2028-07-01')).toBe('B726-0628');
        expect(sinSufijoDeFecha('2-290526-1', '2031-05-01')).toBe('2-290526-1');
    });
});

describe('MONTREAL: <lote> V. dd-mm-aaaa, con o sin la L', () => {
    // 2026-12-18: «con montreal no distingue todos los lotes». El lote sólo
    // número no tiene letra y el último token antes de la fecha era «V.».
    const casos = [
        ['LECHE BEBELAC #2  900 G 101558005 V. 01-08-2028', '101558005', '2028-08'],
        ['LECHE BEBELAC #2  400 G L101556960 V. 01-08-2028', 'L101556960', '2028-08'],
        ['LECHE BEBELAC #1  400 G 101555685 V. 01-02-2028', '101555685', '2028-02'],
        ['DERMABLOCK PROTECTOR SOLAR SPF 50 X 100 ML 2609016 V. 01-09-2029', '2609016', '2029-09'],
        ['MUSCULARE 10 MG 15 CPR 204136 V. 01-04-2028', '204136', '2028-04'],
        ['SYNTHROID 50 MCG 3X10 TAB CACM 1283507 V. 01-12-2027', '1283507', '2027-12'],
        ['TRENTAL TAB 400 MG C/20 TAB 270HD017 V. 01-07-2028', '270HD017', '2028-07'],
        ['ACETAMINOFEN FORTE MK 500 MG/65 MG CAJ X 30TAB 6E1872F V. 01-05-2028', '6E1872F', '2028-05'],
    ];
    for (const [desc, lote, mes] of casos) {
        it(desc, () => {
            const r = deTextoLibre(desc, 2026);
            expect(r.lote).toBe(lote);
            expect(r.vence?.slice(0, 7)).toBe(mes);
        });
    }
    it('el flete «L-S/L» no tiene lote', () => expect(deTextoLibre('FLETE L-S/L V. 01-12-2033', 2026).lote).toBeNull());
    it('una cantidad corta antes de V. no es lote', () => expect(deTextoLibre('GASA X 30 V. 01-12-2028', 2026).lote).toBeNull());
});
