import { describe, it, expect } from 'vitest';
import { QUIEN_VE_LA_SINCRONIZACION, salasCaidas, veEstadoDeDatos } from '@nucleo/utils/estadoDeSincronizacion';

// 2026-12-21, el usuario: «eso solo lo necesito yo». Por ficha, no por cargo.
describe('estado de la sincronización', () => {
    it('lo ve una sola ficha; un cargo con todos los permisos no basta', () => {
        expect(veEstadoDeDatos({ id: QUIEN_VE_LA_SINCRONIZACION })).toBe(true);
        expect(veEstadoDeDatos({ id: 'otra', roleId: 2 })).toBe(false);
        expect(veEstadoDeDatos(null)).toBe(false);
    });
    it('una sala está caída con tres corridas seguidas sin entrar, contadas desde la última', () => {
        const filas = [
            { erp_sucursal_id: 1, success: false }, { erp_sucursal_id: 2, success: false },
            { erp_sucursal_id: 1, success: false }, { erp_sucursal_id: 2, success: true },
            { erp_sucursal_id: 1, success: false }, { erp_sucursal_id: 2, success: false },
            { erp_sucursal_id: 1, success: true }, { erp_sucursal_id: 2, success: false },
        ];
        expect(salasCaidas(filas, 3)).toEqual([1]);
    });
});
