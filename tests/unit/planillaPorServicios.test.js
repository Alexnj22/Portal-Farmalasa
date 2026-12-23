// Contrato por servicios (2026-12-23): 10 % de renta, sin ISSS ni AFP. Y un
// contrato de trabajo no cambia ni un centavo.
import { describe, expect, it, vi } from 'vitest';
import { calcPayrollEntry } from '@nucleo/store/slices/payrollSlice';
import { regimenDePago, SIN_PRESTACION, tipoDeContratoDesconocido } from '@nucleo/utils/contrato';
import { filaDeInspeccion } from '@nucleo/utils/aguinaldoComparar';
import { seccionesDeComprobantes } from '@nucleo/utils/aguinaldoComprobantes';
import { documentoDeAguinaldo } from '@nucleo/utils/aguinaldoDePapel';
import { liquidacionEstimada } from '@nucleo/utils/bajaLegal';
import { motivoSinVacaciones } from '@nucleo/utils/planDeVacaciones';
import { advertenciasDePlanilla, camposEditablesDe, extrasDeLaFila, partidasDeBoleta } from '@nucleo/utils/planilla';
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

    it('el 10 % va también sobre la bonificación; los viáticos, sin descuento', () => {
        const r = calcPayrollEntry(servicios(600), 15, { bonifications: 50, viaticos: 20 });
        expect(r).toMatchObject({ subtotal_a: 350, subtotal_b: 20, renta_deduction: 35, net_pay: 335 });
        const papel = buildBoletaHTML({ ...r, employee: servicios(600) }, { start_date: '2027-01-01', end_date: '2027-01-15' }, []);
        expect(papel).toMatch(/RENTA: \$350\.00 X 10% =/);
        expect(papel.match(/BONIFICACIONES:/g)).toHaveLength(1);
        expect(papel.indexOf('BONIFICACIONES:')).toBeLessThan(papel.indexOf('NO SUJETOS'));
        const p = partidasDeBoleta(r, 600);
        expect(p.sujetos.map((x) => x.monto)).toEqual([300, 50]);
        expect(p.noSujetos).toEqual([{ rotulo: 'Viáticos', monto: 20 }]);
        expect(p.retenciones[0].rotulo).toBe('Renta · 350.00 × 10%');
        expect(extrasDeLaFila(r)).toBe(70);
        expect(r.ordinary_salary + extrasDeLaFila(r) - r.total_deductions).toBe(r.net_pay);
    });

    it('a un empleado no se le retiene por la bonificación, y su boleta no cambia', () => {
        const e = { base_salary: 600, contract_type: 'INDEFINIDO', name: 'Prueba' };
        const sin = calcPayrollEntry(e, 15); const con = calcPayrollEntry(e, 15, { bonifications: 50 });
        expect(con).toMatchObject({ subtotal_a: 300, subtotal_b: 50, renta_deduction: sin.renta_deduction });
        expect([extrasDeLaFila(con), extrasDeLaFila({ ordinary_salary: 300, subtotal_b: 5 })]).toEqual([50, 5]);
        expect(partidasDeBoleta(con, 600).noSujetos).toEqual([{ rotulo: 'Bonificaciones', monto: 50 }]);
        const papel = buildBoletaHTML({ ...con, employee: e }, { start_date: '2027-01-01', end_date: '2027-01-15' }, []);
        expect(papel.match(/BONIFICACIONES:/g)).toHaveLength(1);
        expect(papel.indexOf('BONIFICACIONES:')).toBeGreaterThan(papel.indexOf('NO SUJETOS'));
    });
});

describe('prestaciones de un contrato por servicios', () => {
    const calculo = { no_lleva: true, monto: null, motivo: SIN_PRESTACION };
    const persona = { employee_id: 'a', nombre: 'Prueba', branch_id: 4, sucursal: 'X', calculo };

    it('aguinaldo y Quincena 25: sale en la lista, dice por qué y no falta su boleta', () => {
        const f = filaDeInspeccion(persona);
        expect(f).toMatchObject({ estado: 'no_lleva', motivo: SIN_PRESTACION, calculado: null });
        expect(seccionesDeComprobantes([f], 'todas')).toEqual([]);
        expect(documentoDeAguinaldo({ anio: 2027, filas: [f], conBoleta: 0, total: 0 })).toContain(`No lleva. ${SIN_PRESTACION}`);
    });

    it('si le subieron una boleta, se señala', () => {
        const f = filaDeInspeccion(persona, { monto: 150, archivo_url: 'x', cuadra: { total: null } });
        expect(f).toMatchObject({ estado: 'difiere', boleta: { monto: 150 } });
    });

    it('liquidación: nada que sumar; un empleado sigue igual', () => {
        const p = { motivo: 'RENUNCIA', salarioMensual: 600, ingreso: '2020-01-01', baja: '2027-03-31', salarioMinimoMensual: 408.8 };
        expect(liquidacionEstimada({ ...p, contrato: 'SERVICIOS' })).toMatchObject({ noLleva: SIN_PRESTACION, rubros: [], total: 0 });
        expect(liquidacionEstimada({ ...p, contrato: 'INDEFINIDO' })).toEqual(liquidacionEstimada(p));
        expect(liquidacionEstimada(p).total).toBeGreaterThan(0);
    });

    it('plan de vacaciones: sólo queda fuera quien es por servicios', () => {
        expect(['SERVICIOS', 'INDEFINIDO', 'TEMPORAL', null].map((c) => motivoSinVacaciones({ contract_type: c }))).toEqual([SIN_PRESTACION, null, null, null]);
    });
});
