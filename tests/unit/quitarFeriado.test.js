import { describe, it, expect } from 'vitest';
import { cambiaElPago } from '@nucleo/utils/asuetos';
import { motivoCompleto, resumenDelCambio, textoDeQuitarFeriado } from '@nucleo/utils/quitarFeriado';

const f = { nombre: 'Navidad', fecha: '2026-12-25', se_repite: true, sucursales: null, base: 'codigo', personas: 10, hay_horario: true, usado_el: null, usado_en: null };

describe('quitar un feriado', () => {
    it('uno de ley dice que la obligación sigue y las tres consecuencias', () => {
        const t = textoDeQuitarFeriado(f);
        expect(t.titulo).toContain('art. 190');
        expect(t.titulo).toContain('no quita la obligación');
        expect(t.consecuencias).toHaveLength(3);
        expect(t.cuando).toContain('Todas las sucursales');
        expect(t.personas).toContain('10 personas');
        expect(t.repite).toBe('Se quita de todos los años.');
        expect(t.frenado).toBeNull();
    });
    it('cada decreto, el suyo', () => {
        expect(textoDeQuitarFeriado({ ...f, base: 'decreto', fecha: '2027-05-10' }).titulo).toContain('339 de 2016');
        expect(textoDeQuitarFeriado({ ...f, base: 'decreto', fecha: '2027-06-17' }).titulo).toContain('208 de 2012');
    });
    it('uno que no es de ley no cita la ley', () => {
        const t = textoDeQuitarFeriado({ ...f, base: null, se_repite: false, personas: 1, sucursales: ['Salud 5'] });
        expect(JSON.stringify(t)).not.toContain('art.');
        expect(t.personas).toBe('Afecta a 1 persona con turno ese día.');
        expect(t.cuando).toContain('Salud 5');
        expect(t.repite).toBeNull();
    });
    it('si ya se usó, dice por qué no se quita', () => {
        expect(textoDeQuitarFeriado({ ...f, usado_el: '2026-12-25', usado_en: 'horas' }).frenado).toContain('horas calculadas');
        expect(textoDeQuitarFeriado({ ...f, usado_el: '2026-12-25', usado_en: 'planilla' }).frenado).toContain('quincena aprobada');
    });
    it('al cambiarlo habla de cambiar y dice cómo quedaría', () => {
        const cambio = resumenDelCambio({ holiday_date: '2026-12-26', type: 'LOCAL', branch_ids: [4], is_recurring: true }, [{ id: 4, name: 'Salud 1' }]);
        const t = textoDeQuitarFeriado(f, cambio);
        expect(t.repite).toContain('Salud 1, cada año');
        expect(t.titulo).toContain('Cambiarlo en el portal');
        expect(t.intro).toBeTruthy();
        expect(textoDeQuitarFeriado({ ...f, usado_el: '2026-12-25', usado_en: 'horas' }, cambio).frenado).toContain('No se puede cambiar porque ya se usó');
    });
    it('sólo corregir el nombre no pide motivo', () => {
        const h = { holiday_date: '2026-06-24', name: 'A', type: 'LOCAL', municipality: 'M', branch_ids: [27, 4], is_recurring: true };
        expect(cambiaElPago(h, { ...h, name: 'B', branch_ids: [4, 27] })).toBe(false);
        for (const c of [{ holiday_date: '2026-06-25' }, { is_recurring: false }, { branch_ids: [4] }, { municipality: 'N' }, { type: 'NATIONAL' }]) expect(cambiaElPago(h, { ...h, ...c })).toBe(true);
    });
    it('sin horario no dice «0 personas»', () => {
        expect(textoDeQuitarFeriado({ ...f, hay_horario: false, personas: 0 }).personas).toBe('Todavía no hay horario para ese día.');
    });
    it('el motivo no cuenta los espacios', () => {
        expect(motivoCompleto('   corto     ')).toBe(false);
        expect(motivoCompleto('Se registró dos veces')).toBe(true);
    });
});
