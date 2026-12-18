import { describe, it, expect } from 'vitest';
import { compararConBoleta, filaDeInspeccion, antiguedadTexto, rangoTexto } from '@nucleo/utils/aguinaldoComparar';

const esperado = { monto: 233.33, dias: 15, salario_mensual: 466.66, salario_diario: 15.56 };

describe('compararConBoleta', () => {
    it('coincide al centavo', () => {
        const r = compararConBoleta(esperado, { monto: '233.33', dias: 15, salario_mensual: '$466.66', salario_diario: 15.56 });
        expect(r.coincide).toBe(true);
        expect(r.sinComparar).toEqual([]);
    });
    it('dice en qué difiere', () => {
        const r = compararConBoleta(esperado, { monto: 230, dias: 19, salario_mensual: 466.66, salario_diario: 15.56 });
        expect(r.coincide).toBe(false);
        expect(r.diferencias.map((d) => d.key)).toEqual(['monto', 'dias']);
    });
    it('lo que la boleta no trae no es diferencia, pero se dice', () => {
        const r = compararConBoleta(esperado, { monto: 233.33 });
        expect(r.coincide).toBe(true);
        expect(r.sinComparar).toEqual(['Días', 'Salario mensual', 'Salario diario']);
    });
    it('lo que la base no calculó no se compara', () => {
        const r = compararConBoleta({ monto: 100 }, { monto: 100, dias: 3 });
        expect(r.coincide).toBe(true);
        expect(r.sinComparar).toEqual([]);
    });
});


const fila = {
    employee_id: 'e1', nombre: 'Ana María López Pérez', nombre_corto: 'Ana López', sucursal: 'Salud 1', fecha_ingreso: '2022-03-01',
    calculo: { antiguedad_anios: 4, antiguedad_dias: 286, rango: '19', articulo: 'Art. 198', dias_del_rango: 19, dias: 19,
        salario_mensual: 408.8, salario_diario: 13.44, monto: 255.36, monto_con_extras: null, motivo: null },
};

describe('filaDeInspeccion', () => {
    it('sin boleta: falta, con lo calculado', () => {
        const f = filaDeInspeccion(fila, null);
        expect(f.estado).toBe('falta');
        expect(f.calculado).toBe(255.36);
        expect(f.antiguedad).toBe('4 años, 286 días');
        expect(f.rango).toBe('19 días');
    });
    it('con boleta igual: coincide; lo no leído se dice aparte', () => {
        const f = filaDeInspeccion(fila, { monto: 255.36, leido: { dias: 19 } });
        expect(f.estado).toBe('coincide');
        expect(f.sinComparar).toEqual(['Salario mensual', 'Salario diario']);
    });
    it('con promedio de extras compara el total contra monto_con_extras', () => {
        const f = filaDeInspeccion(fila, { monto: 255.36, leido: { total: 280 }, calculo_con_boleta: { monto_con_extras: 281.5 } });
        expect(f.estado).toBe('difiere');
        expect(f.diferencias[0]).toMatchObject({ key: 'monto', esperado: 281.5, boleta: 280 });
    });
});

describe('textos', () => {
    it('antigüedad y rango', () => {
        expect(antiguedadTexto(0, 200)).toBe('200 días');
        expect(antiguedadTexto(1, 0)).toBe('1 año');
        expect(antiguedadTexto(null, null)).toBe(null);
        expect(rangoTexto({ rango: 'proporcional', dias: 7.3973 })).toBe('Proporcional · 7.4 días');
    });
});
