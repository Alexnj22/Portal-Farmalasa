import { describe, expect, it } from 'vitest';
import { motivoSinPrestacion, SIN_PRESTACION } from '@nucleo/utils/contrato';
import { liquidacionEstimada } from '@nucleo/utils/bajaLegal';
import { motivoSinVacaciones } from '@nucleo/utils/planDeVacaciones';
import { entraEnLaQuincena, esPersonalEnPlanilla } from '@nucleo/utils/tipoDeFicha';
import { partirPorLlave } from '@nucleo/store/utils';

/* El propietario no lleva prestaciones ni sale en la planilla (2026-12-23). */
const dueno = { contract_type: 'INDEFINIDO', es_propietario: true, sale_en_planilla: false };
const empleado = { contract_type: 'INDEFINIDO', es_propietario: false, sale_en_planilla: true };

describe('propietario', () => {
    it('no lleva ninguna de las cuatro, y dice por qué', () => {
        expect(['aguinaldo', 'Quincena 25', 'vacaciones', 'liquidación'].map((q) => motivoSinPrestacion(dueno, q)))
            .toEqual(['Propietario: no lleva aguinaldo', 'Propietario: no lleva Quincena 25', 'Propietario: no lleva vacaciones', 'Propietario: no lleva liquidación']);
        expect(motivoSinVacaciones(dueno)).toBe('Propietario: no lleva vacaciones');
    });

    it('un empleado, o una ficha guardada sin el dato, sigue igual', () => {
        for (const p of [empleado, { contract_type: 'INDEFINIDO' }, {}, null]) expect(motivoSinPrestacion(p, 'vacaciones')).toBe(null);
        expect(motivoSinPrestacion({ ...dueno, contract_type: 'SERVICIOS' }, 'vacaciones')).toBe(SIN_PRESTACION);
    });

    it('liquidación: nada que sumar; sin la marca no cambia', () => {
        const p = { contrato: 'INDEFINIDO', motivo: 'RENUNCIA', salarioMensual: 600, ingreso: '2020-01-01', baja: '2027-03-31', salarioMinimoMensual: 408.8 };
        expect(liquidacionEstimada({ ...p, propietario: true })).toMatchObject({ noLleva: 'Propietario: no lleva liquidación', rubros: [], total: 0 });
        expect(liquidacionEstimada({ ...p, propietario: false })).toEqual(liquidacionEstimada(p));
    });

    it('la quincena: fuera si está apagado, y sigue contando como personal', () => {
        expect([dueno, { ...dueno, sale_en_planilla: true }, empleado, {}].map(entraEnLaQuincena)).toEqual([false, true, true, true]);
        expect(esPersonalEnPlanilla(dueno)).toBe(true);
    });

    it('guardar la ficha no manda las dos marcas: las escribe sólo su función', () => {
        expect(partirPorLlave({ phone: '7000-0000', es_propietario: true, sale_en_planilla: false }).dbPayload).toEqual({ phone: '7000-0000' });
    });
});
