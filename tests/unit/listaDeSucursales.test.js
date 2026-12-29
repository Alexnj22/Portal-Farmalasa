// Las listas de sucursales se ponen al día en el sitio.
import { describe, it, expect, afterEach } from 'vitest';
import {
    BRANCH_A_ERP, ERP_CODIGOS, ERP_NAMES, ERP_ORDEN, ERP_UBICACION_POR_SUCURSAL, SALAS_VENTA, SUCURSALES,
    bloqueoDePedido, ordenDeSala, registrarSucursales,
} from '@nucleo/constants/erp';

const foto = () => JSON.stringify([SUCURSALES, ERP_NAMES, BRANCH_A_ERP, ERP_UBICACION_POR_SUCURSAL, ERP_CODIGOS, ERP_ORDEN, SALAS_VENTA]);
const INICIAL = foto();
const OTRA = { branch_id: 990, erp: 99, nombre: 'Otra', codigo: 'OT', ubicacion: 98, en_pedidos: true, vende: true, pedido_bloqueado: null };

afterEach(() => { registrarSucursales([]); });

describe('registrarSucursales', () => {
    it('usa las mismas listas y respeta el orden', () => {
        const misma = SUCURSALES;
        expect(registrarSucursales([OTRA])).toBe(true);
        expect(misma).toEqual([5, 1, 2, 3, 4, 7, 99]);
        expect(ERP_ORDEN).toEqual([5, 1, 2, 3, 4, 7, 99, 6]);
        expect(SALAS_VENTA).toEqual([2, 4, 25, 27, 28, 29, 990]);
        expect([ERP_NAMES[99], ERP_CODIGOS[99], BRANCH_A_ERP[990], ERP_UBICACION_POR_SUCURSAL[99]]).toEqual(['Otra', 'OT', 99, 98]);
        expect(ordenDeSala(990)).toBeLessThan(ordenDeSala(30));
    });

    it('cada lista mira su propio dato', () => {
        registrarSucursales([{ ...OTRA, en_pedidos: false, vende: false }]);
        expect(SUCURSALES).not.toContain(99);
        expect(SALAS_VENTA).not.toContain(990);
        expect(ERP_ORDEN).toContain(99);
    });

    it('el motivo del pedido se pone y se quita', () => {
        registrarSucursales([{ ...OTRA, pedido_bloqueado: 'Falta algo.' }]);
        expect(bloqueoDePedido(99)).toBe('Falta algo.');
        expect(bloqueoDePedido(5)).toBeNull();
        expect(registrarSucursales([OTRA])).toBe(true);
        expect(bloqueoDePedido(99)).toBeNull();
    });

    it('repetir no duplica, y una lista vacía deja las escritas', () => {
        registrarSucursales([OTRA]);
        expect(registrarSucursales([{ ...OTRA }])).toBe(false);
        expect(SUCURSALES.filter((x) => x === 99)).toHaveLength(1);
        registrarSucursales([]);
        expect(foto()).toBe(INICIAL);
    });

    it('las escritas mandan, y se descarta lo que viene mal', () => {
        for (const mala of [{ ...OTRA, erp: 3 }, { ...OTRA, branch_id: 30 }, { ...OTRA, branch_id: 32 }, { ...OTRA, nombre: '' }, { ...OTRA, erp: null }, null]) {
            expect(registrarSucursales([mala])).toBe(false);
        }
        expect(registrarSucursales(null)).toBe(false);
        expect(foto()).toBe(INICIAL);
    });
});
