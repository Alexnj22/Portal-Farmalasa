// Lo que cambió de una quincena ya pagada entra en la siguiente (2026-12-23):
// el sueldo con sus retenciones, lo demás sin ellas, y con su fecha en la boleta.
import { describe, it, expect } from 'vitest';
import { accionesDeAjuste, ajustesPorPersona, lecturaDeAjuste, partidasDeBoleta } from '@nucleo/utils/planilla';
import { calcPayrollEntry } from '@nucleo/store/slices/payrollSlice';
import { buildBoletaHTML } from '@nucleo/utils/boletaDePapel';

const emp = { id: 'a', name: 'Ana Prueba', base_salary: 480 };
const ajuste = (x) => ({ id: 1, employee_id: 'a', work_date: '2027-01-05', tipo: 'DIA', motivo: 'Corrección de marcación', monto_sujeto: '0', monto_no_sujeto: '0', banco_diurnas: '0', banco_nocturnas: '0', falta: null, ...x });
const pago = (lista, extra = {}) => {
    const a = ajustesPorPersona(lista).get('a');
    return calcPayrollEntry(emp, 15, { ...extra, ajuste_sujeto: a?.sujeto, ajuste_no_sujeto: a?.noSujeto, ajustes_detalle: a?.detalle });
};

describe('ajustes de quincenas ya pagadas', () => {
    it('sin ajustes, la planilla sale igual que antes', () => {
        expect(pago([])).toMatchObject({ subtotal_a: 240, isss_deduction: 7.2, afp_deduction: 17.4, ajustes_detalle: [] });
    });

    it('un día que se había descontado vuelve con sus retenciones', () => {
        const r = pago([ajuste({ monto_sujeto: '16.00' })]);
        expect(r).toMatchObject({ ordinary_salary: 240, subtotal_a: 256, isss_deduction: 7.68, afp_deduction: 18.56, subtotal_b: 0 });
        expect(r.net_pay).toBe(Number((256 - 7.68 - 18.56 - r.renta_deduction).toFixed(2)));
    });

    it('una hora extra no lleva retención', () => {
        expect(pago([ajuste({ monto_no_sujeto: '8.00' })])).toMatchObject({ subtotal_a: 240, subtotal_b: 8, isss_deduction: 7.2 });
    });

    it('el que espera una decisión no se suma', () => {
        expect(ajustesPorPersona([ajuste({ falta: 'EN_CONTRA', monto_sujeto: '-16' })]).size).toBe(0);
    });

    it('la boleta dice la fecha y el motivo, y cuadra', () => {
        const r = pago([ajuste({ monto_sujeto: '16.00', monto_no_sujeto: '8.00' }), ajuste({ id: 2, tipo: 'DESCANSO', work_date: '2027-01-04', motivo: 'Tardanza corregida', monto_sujeto: '16.00' })]);
        const b = partidasDeBoleta(r, 480);
        expect(b.sujetos.map(x => x.rotulo)).toEqual([expect.stringMatching(/^Salario/), 'Ajuste del 5 de enero · Corrección de marcación', 'Descanso semanal del 4 de enero · Tardanza corregida']);
        expect(b.sujetos.reduce((s, x) => s + x.monto, 0)).toBe(b.subtotalA);
        expect(b.noSujetos.reduce((s, x) => s + x.monto, 0)).toBe(b.subtotalB);
        const html = buildBoletaHTML({ ...r, employee: emp }, { start_date: '2027-01-16', end_date: '2027-01-31' }, []);
        expect(html).toContain('AJUSTE DEL 5 DE ENERO · CORRECCIÓN DE MARCACIÓN');
    });
});

describe('qué se le puede hacer a cada ajuste', () => {
    it('a favor no pregunta; en contra espera; el propio lo decide otro', () => {
        expect(accionesDeAjuste(ajuste({}))).toEqual([]);
        expect(accionesDeAjuste(ajuste({ falta: 'EN_CONTRA' })).map(x => x.que)).toEqual(['APLICAR', 'NO_APLICAR']);
        expect(accionesDeAjuste(ajuste({ falta: 'EN_CONTRA' }), { propio: true })).toEqual([]);
        expect(accionesDeAjuste(ajuste({}), { activo: false })[0].que).toBe('LIQUIDADO');
        // Todo lo que no sea elegir pago o banco lleva motivo (usuario, 2026-12-23).
        for (const falta of ['EN_CONTRA', 'PAGO_EDITADO', 'AUSENCIA_CON_EVENTO', 'DESCANSO', 'INCOMPLETA']) expect(accionesDeAjuste(ajuste({ falta })).every(x => x.nota)).toBe(true);
        expect(accionesDeAjuste(ajuste({ falta: 'INCOMPLETA' })).map(x => x.que)).toEqual(['NO_APLICAR']);
    });
    it('dice por qué espera', () => {
        expect(lecturaDeAjuste(ajuste({ falta: 'EN_CONTRA', monto_sujeto: '-16' }))).toMatchObject({ monto: -16, espera: true });
        expect(lecturaDeAjuste(ajuste({ falta: 'HORAS_EXTRA', monto_no_sujeto: '-11.25', despues: { extra: 4, extra_noc: 1 } })))
            .toMatchObject({ monto: 0, estado: 'Decide si 4 h extra (1 h de noche) se pagan o van al banco.' });
        expect(lecturaDeAjuste(ajuste({ monto_sujeto: '16' }))).toMatchObject({ espera: false, estado: 'Entra al generar la planilla.' });
    });

    it('el sueldo diario guardado reproduce la fila al centavo aunque el sueldo haya cambiado', () => {
        for (let sueldo = 365; sueldo < 1600; sueldo += 7.35) {
            const e = { base_salary: sueldo, contract_type: 'INDEFINIDO' };
            const fila = calcPayrollEntry(e, 14.5, { extra_hours_diurnal: 3, night_hours_ordinary: 2 });
            expect(calcPayrollEntry({ ...e, base_salary: Number(fila.tarifa_dia) * 30 }, 14.5, fila)).toEqual(fila);
        }
    });
});
