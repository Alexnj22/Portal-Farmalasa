import { describe, it, expect } from 'vitest';
import { codigoGeneracionDeTexto } from '@nucleo/utils/codigoDeGeneracion';

const COD = '1A2B3C4D-5E6F-4A7B-8C9D-0E1F2A3B4C5D';

describe('codigoGeneracionDeTexto (QR de una factura electrónica)', () => {
    it('lee codGen de la consulta pública de Hacienda', () => {
        const qr = `https://admin.factura.gob.sv/consultaPublica?ambiente=01&codGen=${COD.toLowerCase()}&fechaEmi=2026-12-18`;
        expect(codigoGeneracionDeTexto(qr)).toBe(COD);
    });
    it('no importa cómo se escriba el nombre del parámetro', () => {
        expect(codigoGeneracionDeTexto(`https://x.sv/c?CODGEN=${COD}`)).toBe(COD);
    });
    it('acepta el código solo', () => {
        expect(codigoGeneracionDeTexto(`  ${COD}\n`)).toBe(COD);
    });
    it('acepta el código en otro sitio del enlace', () => {
        expect(codigoGeneracionDeTexto(`https://proveedor.com/dte/${COD}.pdf`)).toBe(COD);
    });
    it('un QR que no es de una factura no da código', () => {
        expect(codigoGeneracionDeTexto('https://expedientes.srs.gob.sv/carnets/dependientes/123')).toBeNull();
        expect(codigoGeneracionDeTexto('')).toBeNull();
        expect(codigoGeneracionDeTexto(null)).toBeNull();
    });
});
