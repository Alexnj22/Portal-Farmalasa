import { describe, it, expect } from 'vitest';
import { diasDelAnioTexto, salidaDelPago, pagoDeLey, filaDeInspeccion } from '@nucleo/utils/aguinaldoComparar';
import { documentoDeAguinaldo } from '@nucleo/utils/aguinaldoDePapel';
import { htmlDeComprobantes } from '@nucleo/utils/aguinaldoComprobantes';

describe('Quincena 25 en la pantalla de aguinaldo', () => {
    it('los días del año', () => {
        expect(diasDelAnioTexto({ dias: 365, dias_del_anio: 365, completa: true })).toBe('Completa, 365 días');
        expect(diasDelAnioTexto({ dias: 120, dias_del_anio: 365, completa: false })).toBe('120 de 365 días');
        expect(diasDelAnioTexto({ motivo: 'sin salario registrado' })).toBeNull();
    });
    it('la fila lleva el período y no inventa antigüedad ni rango', () => {
        const f = filaDeInspeccion({ employee_id: 1, nombre: 'A', calculo: { dias: 120, dias_del_anio: 365, completa: false, monto: 205.48 } });
        expect(f.periodo).toBe('120 de 365 días');
        expect(f.antiguedad).toBeNull();
        expect(f.rango).toBeNull();
        expect(f.calculado).toBe(205.48);
    });
    it('el finiquito se lee por concepto', () => {
        const f = { quincena25_monto: 50, quincena25_estado: 'confirmado', aguinaldo_monto: 9 };
        expect(salidaDelPago(f, 'quincena25')).toEqual({ monto: 50, estado: 'confirmado' });
        expect(salidaDelPago(f, 'aguinaldo')).toEqual({ monto: 9, estado: null });
    });
    it('año y título de cada pago; un concepto desconocido es aguinaldo', () => {
        expect(pagoDeLey('quincena25')).toMatchObject({ titulo: 'Quincena 25', anio: 2027 });
        expect(pagoDeLey('x').concepto).toBe('aguinaldo');
    });
    it('la lista impresa y los comprobantes llevan el título del pago', () => {
        const doc = documentoDeAguinaldo({ anio: 2027, filas: [{ nombre: 'A', periodo: '120 de 365 días', diferencias: [] }], conBoleta: 0, total: 1, titulo: 'Quincena 25', conPeriodo: true });
        expect(doc).toContain('<h1>Quincena 25 2027</h1>');
        expect(doc).toContain('<th>Días</th>');
        expect(doc).not.toContain('Rango');
        expect(doc).toContain('<td>120 de 365 días</td>');
        expect(documentoDeAguinaldo({ anio: 2026, filas: [], conBoleta: 0, total: 0 })).toContain('<th>Rango</th>');
        expect(htmlDeComprobantes({ anio: 2027, secciones: [], firmadas: new Map(), titulo: 'Quincena 25' })).toContain('<title>Quincena 25 2027</title>');
    });
});
