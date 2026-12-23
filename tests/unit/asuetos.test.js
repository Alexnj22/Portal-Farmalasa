import { describe, it, expect } from 'vitest';
import { asuetoCompleto, asuetosDeSucursal, asuetosDelAnio, filaDeAsueto, rotuloDelAsueto, valeEnSucursal } from '@nucleo/utils/asuetos';
import { asuetosDeLaNovedad, validarNovedad } from '@nucleo/utils/novedadDePersonal';
import { proximosFeriados } from '@nucleo/utils/horarioDelChat';

const nac = { holiday_date: '2026-01-01', name: 'Año Nuevo', type: 'NATIONAL', municipality: null, is_recurring: true, branch_ids: null };
const santo = { holiday_date: '2027-03-25', name: 'Jueves Santo', type: 'NATIONAL', municipality: null, is_recurring: false, branch_ids: null };
const local = (fecha, municipality, branch_ids) => ({ holiday_date: fecha, name: `Fiesta ${municipality}`, type: 'LOCAL', municipality, is_recurring: true, branch_ids });
const feb = local('2026-02-02', 'Nueva Concepción', [29]);
const mar = local('2026-03-19', 'Agua Caliente', [2]);
const jun = local('2026-06-24', 'Chalatenango', [4, 25, 27, 30, 32]);
const dic = local('2026-12-30', 'El Paraíso', [28]);
const TODOS = [nac, feb, mar, jun, dic, santo];
const SUCURSALES = [{ id: 2, name: 'La Popular' }, { id: 4, name: 'Salud 1' }, { id: 25, name: 'Salud 2' }, { id: 29, name: 'Salud 5' }];

describe('asuetos por sucursal', () => {
    it.each([[29, feb], [2, mar], [4, jun], [25, jun], [27, jun], [30, jun], [32, jun], [28, dic]])('la sucursal %i sólo tiene su fiesta y los nacionales', (id, suya) => {
        expect(asuetosDeSucursal(TODOS, id)).toEqual([nac, suya, santo]);
        expect(asuetosDeSucursal(TODOS, String(id))).toHaveLength(3);
    });
    it('sin sucursal, o una fiesta sin sucursales, no se la da a nadie', () => {
        expect(asuetosDeSucursal(TODOS, null)).toEqual([nac, santo]);
        expect(valeEnSucursal({ ...feb, branch_ids: undefined }, 29)).toBe(false);
        expect(asuetosDeSucursal(null, 29)).toEqual([]);
    });
    it('el calendario general dice de qué sucursal es', () => {
        expect(rotuloDelAsueto(nac, SUCURSALES)).toBe('Año Nuevo');
        expect(rotuloDelAsueto(feb, SUCURSALES)).toBe('Fiesta Nueva Concepción · Salud 5');
        expect(rotuloDelAsueto(feb, [])).toBe('Fiesta Nueva Concepción · Nueva Concepción');
    });
    it('los de cada año salen el año siguiente; los de fecha fija, sólo en el suyo', () => {
        expect(asuetosDelAnio(TODOS, '2027').map((h) => h.fecha)).toEqual(['2027-01-01', '2027-02-02', '2027-03-19', '2027-03-25', '2027-06-24', '2027-12-30']);
        expect(asuetosDelAnio(TODOS, 2026).map((h) => h.name)).not.toContain('Jueves Santo');
        expect(asuetosDelAnio(TODOS, 2025)).toEqual([]);
    });
    it('un local exige municipio y sucursales; un nacional no los lleva', () => {
        const d = { holiday_date: '2027-02-02', name: ' x ', type: 'LOCAL', municipality: 'M', branch_ids: ['29'], is_recurring: true };
        expect(asuetoCompleto(d)).toBe(true);
        expect(asuetoCompleto({ ...d, branch_ids: [] })).toBe(false);
        expect(asuetoCompleto({ ...d, municipality: ' ' })).toBe(false);
        expect(filaDeAsueto(d)).toEqual({ holiday_date: '2027-02-02', name: 'x', type: 'LOCAL', municipality: 'M', branch_ids: [29], is_recurring: true });
        expect(filaDeAsueto({ ...d, type: 'NATIONAL' })).toEqual({ holiday_date: '2027-02-02', name: 'x', type: 'NATIONAL', municipality: null, is_recurring: true });
    });
    it('la fiesta frena el inicio de vacaciones sólo a la gente de esa sucursal', () => {
        const formData = { type: 'VACATION', date: '2027-02-02', endDate: '2027-02-16', note: 'x' };
        expect(validarNovedad({ formData, empleado: { id: 1, branch_id: 29 }, asuetos: TODOS }).motivo).toMatch(/Nueva Concepción/);
        expect(validarNovedad({ formData, empleado: { id: 1, branchId: 4 }, asuetos: TODOS }).ok).toBe(true);
    });
    it('en un apoyo temporal manda la sucursal donde va a trabajar', () => {
        const empleado = { id: 1, branch_id: 4 };
        expect(asuetosDeLaNovedad({ formData: { type: 'SUPPORT', targetBranchId: '29' }, empleado, asuetos: TODOS })).toEqual([nac, feb, santo]);
        expect(asuetosDeLaNovedad({ formData: { type: 'SUPPORT' }, empleado, asuetos: TODOS })).toEqual([nac, jun, santo]);
        expect(asuetosDeLaNovedad({ formData: { type: 'TRANSFER', targetBranchId: '29' }, empleado, asuetos: TODOS })).toEqual([nac, jun, santo]);
    });
    it('el horario de atención sigue mirando sólo los nacionales', () => {
        expect(proximosFeriados(TODOS, { desde: '2027-01-30', dias: 60 }).map((f) => f.nombre)).toEqual(['Jueves Santo']);
    });
});
