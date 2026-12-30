import { describe, expect, it } from 'vitest';
import { accionesDe, avanceEnCaja, avisoDeVencidos, comparacionDelInicial, cuantoTarda, dineroDe, esperaElCierre, estadoDeLinea, loQueSeCierra, loteYaVencido, planDeReversion, primeroDelInicial, primeroSinPersona, textoDeDinero, textoDeDistinto, valorDelLote, totalesDe } from '@nucleo/utils/ajusteEnCaja';

const mov = (id, estado, extra = {}) => ({ id: `m${id}`, erp_product_id: id, is_vencidos: false, sentido: 'AJUSTE', estado, lineas: [{ lote: 'A', unidades: 5 }], ...extra });
const hecha = [{ lote: 'A', unidades: 5, hecho: true, movido: 5 }];

describe('ajuste en la caja: qué se ofrece', () => {
    it('lo que falta por autorizar manda sobre lo demás, y el avance cuenta sólo lo mandado', () => {
        const a = avanceEnCaja([mov(1, 'POR_AUTORIZAR'), mov(2, 'HECHO'), mov(3, 'PENDIENTE'), mov(4, 'DESCARTADO')]);
        expect(a).toMatchObject({ fase: 'autorizar', falta: 1, mandados: 2, terminados: 1, total: 4 });
        expect(avanceEnCaja([]).fase).toBe('nada');
        expect(avanceEnCaja([mov(1, 'ERROR'), mov(2, 'HECHO')]).fase).toBe('problemas');
        expect(avanceEnCaja([mov(1, 'HECHO'), mov(2, 'DESCARTADO')]).fase).toBe('listo');
    });
    it('un producto ya revertido no se reintenta, y lo dice', () => {
        const m = mov(1, 'ERROR', { lineas: hecha });
        const acc = accionesDe(m, [m, mov(1, 'HECHO', { id: 'r', sentido: 'REVERSO' })]);
        expect(acc.reintentar).toBe(false); expect(acc.revertir).toBe(false);
        expect(acc.aviso).toMatch(/ya se revirtió/);
    });
    it('la otra área del mismo producto no cuenta como reversión', () => {
        const m = mov(1, 'ERROR');
        expect(accionesDe(m, [m, mov(1, 'HECHO', { id: 'r', sentido: 'REVERSO', is_vencidos: true })]).reintentar).toBe(true);
    });
    it('medido después: sólo se cierra', () => {
        const m = mov(1, 'INCIERTO');
        expect(accionesDe(m, [m], [1])).toMatchObject({ reintentar: false, cerrar: true, revertir: false });
    });
    it('por revisar se reintenta pero no se revierte', () => {
        const m = mov(1, 'INCIERTO', { lineas: hecha });
        expect(accionesDe(m, [m])).toMatchObject({ reintentar: true, revertir: false });
    });
    it('sólo se revierte lo que movió algo, y no con cosas en cola', () => {
        const m = mov(1, 'HECHO', { lineas: hecha });
        expect(accionesDe(m, [m]).revertir).toBe(true);
        expect(accionesDe(m, [m, mov(2, 'PENDIENTE')]).revertir).toBe(false);
        const quieto = mov(1, 'HECHO', { lineas: [{ unidades: 5, hecho: true, movido: 0 }] });
        expect(accionesDe(quieto, [quieto]).revertir).toBe(false);
        const cerrado = mov(1, 'DESCARTADO');
        expect(accionesDe(cerrado, [cerrado]).revertir).toBe(false);
    });
    it('cerrar sin lista toca sólo lo que falta; con lista, también la otra área', () => {
        const movs = [mov(1, 'POR_AUTORIZAR'), mov(2, 'ERROR'), mov(2, 'PENDIENTE', { id: 'v', is_vencidos: true }), mov(3, 'HECHO')];
        expect(loQueSeCierra(movs).map((m) => m.id)).toEqual(['m1', 'v']);
        expect(loQueSeCierra(movs, [2, 3]).map((m) => m.id)).toEqual(['m2', 'v']);
    });
    it('los totales de lo que falta no repiten lo hecho', () => {
        const m = mov(1, 'ERROR', { lineas: [...hecha, { unidades: -3 }] });
        expect(totalesDe([m])).toEqual({ productos: 1, entran: 5, salen: 3 });
        expect(totalesDe([m], { soloFalta: true })).toEqual({ productos: 1, entran: 0, salen: 3 });
    });
    it('revertir manda sólo los productos marcados que se pueden', () => {
        const l = [{ producto_id: 1, puede: true, lineas: [{ unidades: -5 }] }, { producto_id: 1, vencidos: true, puede: true, lineas: [{ unidades: 2 }] },
            { producto_id: 2, puede: false, porque: 'x' }, { producto_id: 3, puede: true, lineas: [{ unidades: 1 }] }];
        const r = planDeReversion(l, new Set([1, 2]));
        expect(r.ids).toEqual([1]); expect(r.totales).toEqual({ productos: 2, entran: 2, salen: 5 }); expect(r.noPuede).toHaveLength(1);
    });
    it('hecho e incierto a la vez se lee como que no se sabe', () => {
        expect(estadoDeLinea({ hecho: true, incierto: true })).toMatch(/no se sabe/);
        expect(cuantoTarda(2600, 20)).toBe('unas 2 h 10 min'); expect(cuantoTarda(5, 20)).toBe('cerca de un minuto');
    });

    it('el dinero sale sólo si vino, y lo que no tiene costo se dice en vez de sumar cero', () => {
        expect(dineroDe([{ lineas: [{ unidades: 3 }] }])).toBe(null);
        expect(textoDeDinero(null)).toBe('');
        const d = dineroDe([{ lineas: [{ unidades: 3, valor: 12.4 }, { unidades: -1, valor: -3 }] }, { lineas: [{ unidades: 2, valor: null }, { unidades: 0, valor: 0 }] }]);
        expect(d).toEqual({ entra: 12.4, sale: 3, sinCosto: 1 });
        expect(textoDeDinero(d)).toBe('Vale $12.40 lo que entra y $3.00 lo que sale. Un lote no tiene valor y no se suma.');
        expect([valorDelLote(-6.4), valorDelLote(8), valorDelLote(null)]).toEqual(['−$6.40', '$8.00', 'Sin valor']);
    });
    it('el vencido se reconoce entre o salga; el del área de vencidos y el de este mes, no', () => {
        const hoy = '2026-12-23';
        expect(loteYaVencido({}, { unidades: -2, vence: '2026-01-01' }, hoy)).toBe(true);
        expect(loteYaVencido({ is_vencidos: true }, { unidades: 2, vence: '2026-01-01' }, hoy)).toBe(false);
        expect(loteYaVencido({}, { unidades: 2, vence: '2026-12-01' }, hoy)).toBe(false);
    });
    it('dice lo vencido que no entra, y calla si sólo había vencido ya registrado', () => {
        expect(avisoDeVencidos([{ no_entran_unidades: 20 }, { no_entran_unidades: 0 }])).toBe('Un lote vencido que sobra no entra a la venta. Apártalo.');
        expect(avisoDeVencidos([{ no_entran_unidades: 0 }])).toBe('');
        expect(avisoDeVencidos(null)).toBe('');
    });
});

describe('inventario inicial: primero un producto', () => {
    const movs = [mov(1, 'POR_AUTORIZAR'), mov(2, 'HECHO')];
    it('en los demás conteos no aparece nada', () => {
        expect(primeroDelInicial(null, movs)).toBe(null); expect(primeroDelInicial(undefined, movs)).toBe(null);
        expect(comparacionDelInicial(null)).toBe(null);
    });
    it('bloquea hasta confirmar, y dice qué toca', () => {
        expect(primeroDelInicial({ estado: 'FALTA', movimiento_id: 'm1' }, movs)).toMatchObject({ accion: 'autorizar', mov: movs[0] });
        expect(primeroDelInicial({ estado: 'POR_CONFIRMAR', movimiento_id: 'm2' }, movs)).toMatchObject({ accion: 'confirmar', mov: movs[1] });
        for (const estado of ['EN_COLA', 'CON_PROBLEMA']) expect(primeroDelInicial({ estado, movimiento_id: 'm2' }, movs)).toMatchObject({ accion: null });
        expect(primeroDelInicial({ estado: 'CONFIRMADO', movimiento_id: 'm2' }, movs)).toBe(null);
    });
    it('la carga sola: mientras compara no pide nada; detenida, dice en qué y deja comparar otra vez', () => {
        const base = { estado: 'POR_CONFIRMAR', movimiento_id: 'm2', automatico: true };
        expect(primeroDelInicial(base, movs)).toMatchObject({ accion: null, mirando: true });
        const d = primeroDelInicial({ ...base, detenido: { motivo: 'NO_COINCIDE', distintos: [{ lote: 'L1', vence: '2028-08-31', contado: 20, caja: 10 }, { lote: '', contado: 3, caja: 0 }] } }, movs);
        expect(d).toMatchObject({ accion: 'comparar', mov: movs[1], detalles: ['Lote L1, vence 08/28: contado 20 · en la caja 10', 'Contado 3 · en la caja 0'] });
        expect(d.mirando).toBeFalsy();
        expect(primeroDelInicial({ ...base, detenido: { motivo: 'OTRO' } }, movs)).toMatchObject({ accion: 'comparar', detalles: [] });
        expect(primeroDelInicial({ ...base, estado: 'CON_PROBLEMA', detenido: { motivo: 'PRIMERO_CON_PROBLEMA' } }, movs)).toMatchObject({ accion: null });
    });
    it('sólo el primero no espera el cierre de la sucursal', () => {
        const r = { abierta_ahora: true, inicial: { estado: 'CON_PROBLEMA', movimiento_id: 'm2' } };
        expect(esperaElCierre(r, movs[1])).toBe(false); expect(esperaElCierre(r, movs[0])).toBe(true); expect(esperaElCierre(r)).toBe(true);
        expect(esperaElCierre({ ...r, inicial: { ...r.inicial, estado: 'CONFIRMADO' } }, movs[1])).toBe(true);
        expect(esperaElCierre({ abierta_ahora: true, inicial: null }, movs[1])).toBe(true);
        expect(esperaElCierre({ abierta_ahora: false }, movs[1])).toBe(false);
    });
    it('sin nada por cargar no pide un primero', () => expect(primeroDelInicial({ estado: 'FALTA', movimiento_id: null }, [])).toBe(null));
    it('la comparación dice cuántos no coinciden, y sin leer no dice que está bien', () => {
        const hecha = { por_comparar: true, comparado_at: '2026-12-24T10:00:00Z', comparados: 3 };
        expect(comparacionDelInicial({ por_comparar: false, comparado_at: 'x' })).toBe(null);
        expect(comparacionDelInicial({ por_comparar: true })).toMatchObject({ hecha: false });
        expect(comparacionDelInicial(hecha).texto).toMatch(/quedó como se contó/);
        expect(comparacionDelInicial({ ...hecha, distintos: [{ producto_id: 1, contado: 7, caja: 14 }] }).texto).toMatch(/^1 producto no coincide/);
        expect(textoDeDistinto({ contado: 7, caja: 14 })).toBe('Contado 7 · En la caja 14');
        expect(textoDeDistinto({ contado: 0, caja: 5 })).toBe('No se contó · En la caja 5');
        expect(textoDeDistinto({ contado: 7, caja: 0, revertido: true })).toBe('Contado 7 · En la caja 0 · Se revirtió');
    });
    it('si nadie confirmó el primero, no dice que alguien lo hizo', () => {
        expect(primeroSinPersona({ confirmado_at: 'x', confirmado_por: null })).toBe('El primer producto quedó bien y la carga siguió sola.');
        expect(primeroSinPersona({ confirmado_at: 'x', confirmado_por: { id: 'a' } })).toBe(null);
        expect(primeroSinPersona({ confirmado_at: null })).toBe(null);
    });
});
