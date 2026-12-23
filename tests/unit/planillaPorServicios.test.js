// Contrato por servicios (2026-12-23): 10 % de renta, sin ISSS ni AFP. Y un
// contrato de trabajo no cambia ni un centavo.
import { describe, expect, it, vi } from 'vitest';
import { calcPayrollEntry } from '@nucleo/store/slices/payrollSlice';
import { regimenDePago, tipoDeContratoDesconocido } from '@nucleo/utils/contrato';
import { advertenciasDePlanilla, camposEditablesDe, partidasDeBoleta } from '@nucleo/utils/planilla';
import { buildBoletaHTML } from '@nucleo/utils/boletaDePapel';
import { documentoDePlanilla } from '@nucleo/utils/planillaDePapel';

vi.mock('@nucleo/supabaseClient', () => ({ supabase: {} }));

const servicios = (sueldo) => ({ base_salary: sueldo, contract_type: 'SERVICIOS', name: 'Prueba' });
const extras = { night_hours_ordinary: 3, extra_hours_diurnal: 4, extra_hours_nocturnal: 2, night_hours_extra: 2,
    holiday_surcharge: 20, recargo_descanso_trabajado: 10, vacation_bonus: 50 };

describe('planilla por servicios', () => {
    it('tres honorarios: la quincena menos el 10 %, sin ISSS ni AFP', () => {
        for (const [mensual, quincena, renta, neto] of [[600, 300, 30, 270], [1100, 550, 55, 495], [425.5, 212.75, 21.28, 191.47]]) {
            expect(calcPayrollEntry(servicios(mensual), 15)).toMatchObject({
                regimen: 'SERVICIOS', ordinary_salary: quincena, isss_deduction: 0, afp_deduction: 0,
                renta_deduction: renta, total_deductions: renta, net_pay: neto,
            });
        }
    });

    it('no hay mínimo exento: con $200 al mes también se retiene', () => {
        expect(calcPayrollEntry(servicios(200), 15).renta_deduction).toBe(10);
    });

    it('no lleva horas, recargos ni vacaciones aunque lleguen; sí sus descuentos', () => {
        const r = calcPayrollEntry(servicios(600), 15, { ...extras, salary_advance: 50, order_discount: 20 });
        expect(r).toMatchObject({ subtotal_b: 0, extra_hours_diurnal: 0, vacation_bonus: 0, total_deductions: 100, net_pay: 200 });
    });

    it('INDEFINIDO y TEMPORAL no cambian ni un centavo', () => {
        for (const t of ['INDEFINIDO', 'TEMPORAL']) {
            const r = calcPayrollEntry({ base_salary: 1000, contract_type: t }, 15, extras);
            // 500 − 15 ISSS − 36.25 AFP = 448.75; renta 30 + 20 % de 1.13 = 30.23.
            expect(r).toMatchObject({ regimen: 'LABORAL', isss_deduction: 15, afp_deduction: 36.25, renta_deduction: 30.23 });
            const { regimen, ...sinTipo } = calcPayrollEntry({ base_salary: 1000 }, 15, extras);
            const { regimen: otro, ...conTipo } = r;
            expect(regimen).toBe(otro);
            expect(conTipo).toEqual(sinTipo);
        }
    });

    it('vacío o desconocido: se calcula como empleado y se avisa', () => {
        for (const t of [null, undefined, '', 'OTRO', 'servicios']) {
            expect(regimenDePago(t)).toBe('LABORAL');
            expect(tipoDeContratoDesconocido(t)).toBe(true);
        }
        expect(advertenciasDePlanilla({ warnings: [], sinContrato: ['Ana', 'Luis', 'Eva'] }))
            .toBe('Sin tipo de contrato (3): Ana, Luis y más…. Se calcularon como empleados.');
        expect(advertenciasDePlanilla({ warnings: [], sinContrato: [] })).toBeNull();
    });

    it('al editar manda el régimen guardado en la fila, no el contrato de hoy', () => {
        expect(calcPayrollEntry({ base_salary: 600, contract_type: 'INDEFINIDO' }, 15, { regimen: 'SERVICIOS' }).isss_deduction).toBe(0);
        expect(calcPayrollEntry(servicios(600), 15, { regimen: 'LABORAL' }).isss_deduction).toBe(9);
    });

    it('la boleta, la planilla impresa y el formulario no hablan de ISSS ni AFP', () => {
        const e = { ...calcPayrollEntry(servicios(600), 15), employee: servicios(600) };
        const per = { start_date: '2027-01-01', end_date: '2027-01-15' };
        expect(partidasDeBoleta(e, 600).retenciones).toEqual([{ rotulo: 'Renta · 300.00 × 10%', monto: 30 }]);
        const papel = buildBoletaHTML(e, per, []);
        expect(papel).not.toMatch(/ISSS|AFP|HORAS|SALARIO ORDINARIO|VACACIONAL|EMPLEADO/);
        expect(papel).toMatch(/RENTA: \$300\.00 X 10% =/);
        expect(documentoDePlanilla([e], per, [])).toMatch(/por servicios.*—.*—.*\$30\.00/s);
        expect(camposEditablesDe(e).map((c) => c.key)).toEqual(['bonifications', 'viaticos', 'order_discount', 'other_discounts', 'salary_advance']);
        expect(camposEditablesDe({ regimen: 'LABORAL' })).toHaveLength(12);
    });
});
