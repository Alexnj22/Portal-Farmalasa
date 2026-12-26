import { describe, expect, it } from 'vitest';
import { leerOtrosDelVale, noVaEnElVale, reservasDelVale, sonDeEsaPreventa, textoDelVale, valeDeVarios } from '../../supabase/functions/_shared/valeDeAnticipos.ts';
import { aplicarDelRetiro, sumaDelRetiro } from '@nucleo/utils/valeDeRetiro';

const v = { codigo: 'E-000083', producto: 'RUMADA', cliente: 'ANA', customer_id: 7, listo: true, aplicado: null, efectivo: 106.5, otras_formas: 0, en_linea: 0 };

describe('el vale de los anticipos', () => {
    it('con uno, el texto es el de siempre', () => {
        const t = 'Aplica anticipo E-000083 a su factura · ANA';
        expect(textoDelVale([v])).toEqual({ corto: t, texto: t });
        expect(aplicarDelRetiro({ encargo_id: 83 }, [])).toEqual({ encargo_id: 83 });
    });
    it('con varios lleva los códigos y los productos, y cabe en el detalle', () => {
        const dos = textoDelVale([v, { ...v, codigo: 'E-000084', producto: 'POTENCIATOR' }]);
        expect(dos.corto).toBe('Aplica anticipos E-000083 E-000084 · ANA');
        expect(dos.texto).toBe('Aplica anticipos E-000083 RUMADA · E-000084 POTENCIATOR · ANA');
        const muchos = textoDelVale(Array.from({ length: 12 }, (_, i) => ({ ...v, codigo: `R-0000${10 + i}`, producto: 'X'.repeat(200), cliente: 'N'.repeat(60) })));
        expect(muchos.texto.length).toBeLessThanOrEqual(500);
        expect(muchos.texto).toContain('R-000021');
    });
    it('lee lo demás sin repetir y sin lo principal', () => {
        expect(leerOtrosDelVale({ encargo_id: 1 }, undefined)).toEqual({ otros: [] });
        expect(leerOtrosDelVale({ encargo_id: 1 }, [{ encargo_id: 1 }, { reserva_id: 1 }, { reserva_id: 1 }])).toEqual({ otros: [{ reserva_id: 1 }] });
        expect(leerOtrosDelVale({ encargo_id: 1 }, [{ otra: 1 }])).toHaveProperty('error');
        expect(leerOtrosDelVale({ saldo_uso_id: 1 }, [{ reserva_id: 2 }])).toHaveProperty('error');
    });
    it('no junta lo de otro cliente, lo ya aplicado, lo no listo ni lo pagado con tarjeta', () => {
        expect(noVaEnElVale(v, v)).toBeNull();
        for (const mal of [{ customer_id: 8 }, { aplicado: { id: 1 } }, { listo: false }, { otras_formas: 5 }, { en_linea: 5 }, { efectivo: 0 }]) {
            expect(noVaEnElVale({ ...v, ...mal }, v)).toContain('E-000083');
        }
    });
    it('suma en centavos', () => {
        expect(sumaDelRetiro({ efectivo: 0.1, codigo: 'A' }, [{ efectivo: 0.2, codigo: 'B' }])).toMatchObject({ efectivo: 0.3, cuantos: 2, codigos: 'A, B' });
    });
    it('reconoce el vale de varios', () => {
        expect(valeDeVarios({ apartado_previo: { modo: 'vale', partes: [1, 2] } })).toBe(true);
        expect(valeDeVarios({ apartado_previo: null })).toBe(false);
        expect(valeDeVarios({ apartado_previo: { modo: 'pedido' } })).toBe(false);
    });
    it('el automático sólo junta reservas de esa misma preventa facturada', () => {
        expect(reservasDelVale(5, undefined)).toEqual([5]);
        expect(reservasDelVale(5, [5, 6])).toEqual([5, 6]);
        expect(reservasDelVale(5, ['x'])).toBeNull();
        const pv = { id: 9, estado: 'facturada', branch_id: 28, reservas_ids: [5, 6] };
        const r = (id, mas) => ({ id, branch_id: 28, preventa_id: 9, ...mas });
        expect(sonDeEsaPreventa(pv, [r(5), r(6)], [5, 6], 28)).toBe(true);
        expect(sonDeEsaPreventa(pv, [r(5)], [5, 6], 28)).toBe(false);
        expect(sonDeEsaPreventa(pv, [r(5), r(7)], [5, 7], 28)).toBe(false);
        expect(sonDeEsaPreventa(pv, [r(5), r(6, { preventa_id: 8 })], [5, 6], 28)).toBe(false);
        expect(sonDeEsaPreventa({ ...pv, estado: 'viva' }, [r(5)], [5], 28)).toBe(false);
        expect(sonDeEsaPreventa(pv, [r(5)], [5], 29)).toBe(false);
    });
});
