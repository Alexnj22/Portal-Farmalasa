import { describe, expect, it } from 'vitest';
import { departamentoDeCargo, respondeA } from '@nucleo/utils/roles';

const roles = [
    { id: 3, name: 'Administrador', parent_role_id: null },
    { id: 19, name: 'Jefe/a de Sala', parent_role_id: 3, secondary_parent_role_id: null },
    { id: 27, name: 'Técnico', parent_role_id: 3 },
    { id: 26, name: 'Auxiliar', parent_role_id: 27, secondary_parent_role_id: 19 },
    { id: 5, name: 'Repetido', parent_role_id: 3, secondary_parent_role_id: 3 },
    { id: 6, name: 'Sólo segundo', parent_role_id: 999, secondary_parent_role_id: 19 },
];

describe('a quién responde un cargo', () => {
    it('muestra también al segundo jefe', () => {
        expect(respondeA(roles, 26)).toBe('Técnico y también a Jefe/a de Sala');
        expect(respondeA(roles, '19')).toBe('Administrador');
    });
    it('sin jefe, sin cargo o sin lista, nada', () => {
        expect(respondeA(roles, 3)).toBeNull();
        expect(respondeA(roles, null)).toBeNull();
        expect(respondeA(null, 26)).toBeNull();
    });
    it('el departamento sale del cargo', () => {
        const con = [{ id: 26, departamento: { nombre: 'Mantenimiento' } }, { id: 2, departamento: null }];
        expect(departamentoDeCargo(con, '26')).toBe('Mantenimiento');
        expect(departamentoDeCargo(con, 2)).toBeNull();
        expect(departamentoDeCargo(null, 26)).toBeNull();
    });
    it('no repite el mismo cargo ni inventa el que no está', () => {
        expect(respondeA(roles, 5)).toBe('Administrador');
        expect(respondeA(roles, 6)).toBe('Jefe/a de Sala');
    });
});
