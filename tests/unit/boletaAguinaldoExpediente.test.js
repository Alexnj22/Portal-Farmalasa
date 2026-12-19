import { describe, it, expect } from 'vitest';
import { rotuloDeCategoria, grupoDeCategoria, nombreDelIconoDeCategoria, rotuloDelDocumento } from '@nucleo/utils/documentosDelExpediente';

// La boleta de aguinaldo llega al expediente con el año en la clave
// (`BOLETA_AGUINALDO_2026`, la escribe `guardar_boleta_aguinaldo`). Sin esto
// la ficha mostraba la clave humanizada y la hoja genérica.
describe('boleta de aguinaldo en el expediente', () => {
    it('se nombra con su año', () => {
        expect(rotuloDeCategoria('BOLETA_AGUINALDO_2026')).toBe('Boleta de aguinaldo 2026');
        expect(rotuloDelDocumento('BOLETA_AGUINALDO_2027')).toBe('Boleta de aguinaldo 2027');
    });
    it('va con lo de cada año y con ícono de recibo', () => {
        expect(grupoDeCategoria('BOLETA_AGUINALDO_2026')).toBe('Cada año');
        expect(nombreDelIconoDeCategoria('BOLETA_AGUINALDO_2026')).toBe('Receipt');
    });
    it('no confunde otra clave parecida ni toca las demás', () => {
        expect(rotuloDeCategoria('BOLETA_AGUINALDO_')).toBeNull();
        expect(rotuloDeCategoria('BOLETA_AGUINALDO_26')).toBeNull();
        expect(rotuloDeCategoria('CONTRATO')).toBe(rotuloDeCategoria('CONTRATO'));
        expect(nombreDelIconoDeCategoria('CONTRATO')).toBe('ScrollText');
        expect(rotuloDeCategoria(null)).toBeNull();
    });
});

describe('boleta de Quincena 25 en el expediente', () => {
    it('se nombra con su año, en el grupo de cada año y con ícono de recibo', () => {
        expect(rotuloDeCategoria('BOLETA_QUINCENA25_2027')).toBe('Boleta de Quincena 25 2027');
        expect(grupoDeCategoria('BOLETA_QUINCENA25_2027')).toBe('Cada año');
        expect(nombreDelIconoDeCategoria('BOLETA_QUINCENA25_2027')).toBe('Receipt');
        expect(rotuloDeCategoria('BOLETA_AGUINALDO_2026')).toBe('Boleta de aguinaldo 2026');
        expect(rotuloDeCategoria('BOLETA_QUINCENA25_27')).toBeNull();
    });
});
