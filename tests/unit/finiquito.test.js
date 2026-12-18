import { describe, it, expect } from 'vitest';
import { borradorDeFiniquito, sumaDeFiniquito, cuadran, problemaDeFiniquito, rubrosDeFiniquito, montoDe } from '@nucleo/utils/finiquito';

const LEIDO = {
    nombre: 'Persona de Prueba', fecha_pago: '2026-12-10', salario_pendiente: 150, vacaciones: 131.25, aguinaldo: 140,
    quincena25: null, indemnizacion: null, prestacion_renuncia: 112.5, otros: [],
    descuentos: [{ concepto: 'ISSS', monto: 4.5 }, { concepto: 'AFP', monto: 10.88 }], total: 518.37, es_finiquito: true,
};

describe('finiquito', () => {
    it('lo que no aparece queda vacío, no en cero', () => {
        const b = borradorDeFiniquito(LEIDO);
        expect(b.rubros.quincena25).toBe('');
        expect(b.rubros.vacaciones).toBe('131.25');
        expect(rubrosDeFiniquito(b).quincena25).toBeNull();
    });
    it('suma rubros menos descuentos y compara al centavo', () => {
        const b = borradorDeFiniquito(LEIDO);
        expect(sumaDeFiniquito(b)).toBe(518.37);
        expect(cuadran(sumaDeFiniquito(b), montoDe(b.total))).toBe(true);
        expect(cuadran(500, 518.37)).toBe(false);
        expect(cuadran(null, 518.37)).toBeNull();
    });
    it('no deja confirmar un monto inválido ni un renglón sin concepto', () => {
        const b = borradorDeFiniquito(LEIDO);
        expect(problemaDeFiniquito(b)).toBeNull();
        expect(problemaDeFiniquito({ ...b, rubros: { ...b.rubros, aguinaldo: '1.2.3' } })).toMatch(/Aguinaldo/);
        expect(problemaDeFiniquito({ ...b, descuentos: [{ concepto: '', monto: '3' }] })).toMatch(/concepto/);
        expect(problemaDeFiniquito({ ...b, total: '' })).toMatch(/total/);
    });
    it('confirma con las claves de la lectura; el nombre, con la que lee la base', () => {
        const r = rubrosDeFiniquito(borradorDeFiniquito(LEIDO));
        const esperadas = Object.keys(LEIDO).map((k) => (k === 'nombre' ? 'nombre_en_documento' : k));
        expect(Object.keys(r).sort()).toEqual(esperadas.sort());
        expect(r.nombre_en_documento).toBe(LEIDO.nombre.trim());
        expect(r.descuentos).toEqual([{ concepto: 'ISSS', monto: 4.5 }, { concepto: 'AFP', monto: 10.88 }]);
        expect(r.total).toBe(518.37);
    });
});
