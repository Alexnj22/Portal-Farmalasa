// El segundo secreto nunca cambia lo que dice el principal.
import { describe, it, expect } from 'vitest';
import { leerAccesos, accesoDeInventario, accesoDeCaja, unirAccesos } from '../../supabase/functions/_shared/accesos.ts';

const BASE = [{ branchId: 2, erpId: 5, username: 'a', password: 'b' }, { branchId: 4, erpId: 1, username: 'c', password: 'd' }];
const OTRA = { branchId: 990, erpId: 99, username: 'u', password: 'p' };
const unir = (lista, ids) => unirAccesos(BASE, lista, ids, accesoDeCaja);

describe('leer el segundo secreto', () => {
    it('sin secreto no hay nada que avisar', () => {
        expect(leerAccesos(undefined)).toEqual({ lista: [], problema: null });
        expect(leerAccesos('  ')).toEqual({ lista: [], problema: null });
    });

    it('mal escrito avisa, y el aviso no lleva la clave', () => {
        for (const malo of ['{', '{"branchId":1}', '[{"branchId":990,"erpId":99,"username":"u","password":""}]', '[null]', '[{"branchId":"990","erpId":99,"username":"u","password":"SECRETA"}]']) {
            const r = leerAccesos(malo);
            expect(r.lista).toEqual([]);
            expect(r.problema).toBeTruthy();
            expect(r.problema).not.toContain('SECRETA');
        }
    });

    it('una fila mala no se lleva a la buena', () => {
        const r = leerAccesos(JSON.stringify([OTRA, { branchId: 991 }, { ...OTRA, password: 'z' }]));
        expect(r.lista).toEqual([OTRA]);
        expect(r.problema).toContain('2');
    });
});

describe('unir los dos', () => {
    it('sólo entran las pedidas', () => {
        expect(unir([OTRA], [])).toEqual({ mapa: BASE, problema: null });
        expect(unir([OTRA], [990]).mapa).toEqual([...BASE, OTRA]);
    });

    it('el principal manda, por id y por número en la caja', () => {
        for (const choca of [{ ...OTRA, branchId: 2 }, { ...OTRA, erpId: 1 }]) {
            const r = unir([choca], [990, 2]);
            expect(r.mapa).toEqual(BASE);
            expect(r.problema).toBeTruthy();
        }
    });

    it('si falta un acceso, sigue el principal y avisa', () => {
        expect(unir([], [990])).toEqual({ mapa: BASE, problema: expect.stringContaining('falta el acceso') });
    });

    it('para inventario usa su propia cuenta si la trae', () => {
        expect(accesoDeInventario(OTRA)).toEqual({ erpId: 99, username: 'u', password: 'p', ubicaciones: [] });
        expect(accesoDeInventario({ ...OTRA, inventario: { username: 'i', password: 'j' } })).toMatchObject({ username: 'i', password: 'j' });
    });
});
