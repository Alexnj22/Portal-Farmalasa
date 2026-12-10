import { describe, it, expect } from 'vitest';
import { fechasDelTextoDelCarne, esCarneDelConsejo } from '../../supabase/functions/_shared/carneDependiente.ts';

// La FORMA del texto que sale del PDF del Consejo (unpdf, mergePages), con
// nombre, documento y número inventados.
const FORMA = 'Nombre De Prueba 000000000 JULIO 2025 JULIO 2027 1000000000000 Acredita a: Con número de documento: Como: Dependiente de Farmacia EXPEDICIÓN EXPIRACIÓN n° de acreditación: Autorizado por la Gerencia de Desarrollo InstitucionalPowered by TCPDF (www.tcpdf.org)';

describe('fechasDelTextoDelCarne', () => {
    it('vence el último día del mes de expiración', () => {
        expect(fechasDelTextoDelCarne(FORMA)).toEqual({ expedicion: '2025-07-01', vence: '2027-07-31' });
    });
    it('no depende del orden del texto', () => {
        expect(fechasDelTextoDelCarne('EXPIRACIÓN FEBRERO 2028 EXPEDICIÓN FEBRERO 2026').vence).toBe('2028-02-29');
    });
    it('con una sola fecha no inventa el vencimiento', () => {
        expect(fechasDelTextoDelCarne('JULIO 2027').vence).toBeNull();
    });
    it('sin fechas, nada', () => {
        expect(fechasDelTextoDelCarne('')).toEqual({ expedicion: null, vence: null });
    });
    it('acepta setiembre y minúsculas', () => {
        expect(fechasDelTextoDelCarne('setiembre 2025 setiembre 2027').vence).toBe('2027-09-30');
    });
});

describe('esCarneDelConsejo', () => {
    it('sólo el dominio del Consejo', () => {
        expect(esCarneDelConsejo('https://expedientes.srs.gob.sv/carnets/dependientes/1')).toBe(true);
        expect(esCarneDelConsejo('https://srs.gob.sv.otracosa.com/x')).toBe(false);
        expect(esCarneDelConsejo('http://expedientes.srs.gob.sv/x')).toBe(false);
    });
});
