// El flete dentro de una compra de mercadería (2026-11-05): entra como
// SERVICIO en la misma compra, sin producto ni inventario.
import { describe, it, expect } from 'vitest';
import { lineaDelSobre, esFleteOServicio } from '../../supabase/functions/_shared/compraSobre.ts';
import { ajusteInicial, avisoDeServicios, conBorrador, servicioDudoso } from '@nucleo/utils/cargaDeCompra';

describe('flete / servicio', () => {
    it('reconoce los fletes de la cola', () => {
        for (const d of ['FLETE', 'Flete', 'PAGO DE 50% DE FLETE AEROFLASH', 'NA|SERVICIO DE TRANSPORTE', 'FLETE L-S/L V. 01-12-2033 1'])
            expect(esFleteOServicio(d)).toBe(true);
        for (const d of ['GINKGO BILOBA', 'TRANSPORE GEL', 'CAJA MELOFLEX RELAX 15 MG X 10 COMP'])
            expect(esFleteOServicio(d)).toBe(false);
    });
    it('INCOFA: el flete de $0.88 va como SERVICIO, sin lote ni vencimiento', () => {
        const { linea, problemas } = lineaDelSobre(3, { descripcion: 'FLETE', cantidad: 1, precio: 0.884956, descuento: 0, exento: false, subtotal: 0.88 }, { tipo: 'servicio' });
        expect(problemas).toEqual([]);
        expect(linea).toMatchObject({ id_producto: 'SERV', bandera: 'SERVICIO', cant: '1', unidad: '1', id_presentacion: '1', vence: 'NULL', numero_lote: '', compra: '0.8800', descripcion_ser: 'FLETE' });
    });
});

// 137 micropore de Montreal entraron como servicio y no sumaron existencia (2026-12-07).
describe('un producto marcado como servicio', () => {
    const micropore = { descripcion: 'MICROPOROSO BLANCO PLE 1 X 5 CUREBAND L2605047 V. 01-05-2030 137', cantidad: 137, servicio_sugerido: false };
    it('avisa del producto y calla con el flete', () => {
        expect(servicioDudoso(micropore, { servicio: true })).toBe(true);
        expect(servicioDudoso(micropore, { servicio: false })).toBe(false);
        for (const d of ['FLETE L-S/L V. 01-12-2033 1', 'SERVICIO DE ENVIO', 'EXPRESS', 'ZX FLETE', 'INGRESOS POR FLETES|-|-|0.00'])
            expect(servicioDudoso({ descripcion: d, cantidad: 1 }, { servicio: true })).toBe(false);
        expect(avisoDeServicios([micropore], { 0: { servicio: true } })).toContain('(137)');
        expect(avisoDeServicios([micropore], { 0: { servicio: false } })).toBe('');
    });
    it('el borrador no revive la marca que puso el portal, y respeta la de la persona', () => {
        const ini = ajusteInicial(micropore);
        expect(conBorrador(ini, { servicio: true }).servicio).toBe(false);
        expect(conBorrador(ini, { ...ini, servicio: true }).servicio).toBe(true);
    });
});
