// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
    reglaEfectiva, calcularPrecios, revisarPrecios, validarRegla, bloquea,
    precioConDescuento, reglaDesdeErp, completarCostos,
} from '../../supabase/functions/_shared/precios.ts';

// Las reglas de precio que pidió el usuario (2026-12-07): por laboratorio o por
// producto, el producto gana, y ningún precio deja pérdida.

const actuales = { vineta: 10, descuento_1: 9, vip: 8.5, clinica: 8.2, mayoreo: 8.1, premium: 7, precio_7: 0.01 };

describe('regla efectiva', () => {
    it('el producto gana sobre el laboratorio, lista por lista', () => {
        const r = reglaEfectiva({ vip: 12 }, { vip: 15, clinica: 18 });
        expect(r.vip).toBe(12);
        expect(r.clinica).toBe(18);
        expect(r.mayoreo).toBeNull();
    });
    it('un 0 del producto es una regla (sin descuento), no un vacío', () => {
        expect(reglaEfectiva({ vip: 0 }, { vip: 15 }).vip).toBe(0);
    });
    it('rechaza porcentajes fuera de rango', () => {
        expect(validarRegla({ vip: 100 })).toHaveLength(1);
        expect(validarRegla({ vip: -1 })).toHaveLength(1);
        expect(validarRegla({ vip: 15, clinica: null })).toEqual([]);
    });
});

describe('calcular precios', () => {
    it('calcula las listas con regla y deja igual las que no tienen', () => {
        const p = calcularPrecios(20, { descuento_1: 10, vip: 15 }, actuales);
        expect(p.vineta).toBe(20);
        expect(p.descuento_1).toBe(18);
        expect(p.vip).toBe(17);
        expect(p.clinica).toBe(8.2);   // sin regla: como estaba
        expect(p.precio_7).toBe(0.01); // nunca la toca
    });
    it('redondea como el ERP: al centavo y arriba a $0.05', () => {
        expect(calcularPrecios(1.35, { vip: 15 }, actuales).vip).toBe(1.15);
        // Fichas reales del ERP (2026-12-07): precio de viñeta, %, lo que tiene.
        expect(precioConDescuento(43.48, 18)).toBe(35.65);
        expect(precioConDescuento(43.48, 12)).toBe(38.3);
        expect(precioConDescuento(4.78, 12)).toBe(4.25);
        expect(precioConDescuento(5.4, 8)).toBe(5);
        expect(precioConDescuento(5.61, 1)).toBe(5.55);
        expect(precioConDescuento(13, 22)).toBe(10.15);
        expect(precioConDescuento(15, 28)).toBe(10.8);
    });
    it('lee los % de la ficha del ERP: el 0 es «no calcular»', () => {
        expect(reglaDesdeErp(['0', '1', '5', '8', '10', '0', '0'])).toEqual({ descuento_1: 1, vip: 5, clinica: 8, mayoreo: 10, premium: null });
    });
    it('lo escrito a mano entra donde no hay regla, y la regla le gana', () => {
        const p = calcularPrecios(20, { vip: 15 }, actuales, { clinica: 16, vip: 1 });
        expect(p.clinica).toBe(16);
        expect(p.vip).toBe(17);
    });
});

describe('revisar precios', () => {
    const pres = (precios, costo = 5, factor = 1, id = 1) => ({ id_presentacion: id, descripcion: `P${id}`, factor, costo, precios: { ...actuales, ...precios } });

    it('una lista debajo del costo bloquea', () => {
        const h = revisarPrecios([pres({ mayoreo: 4.99 })]);
        expect(bloquea(h)).toBe(true);
        expect(h.find((x) => x.nivel === 'bloquea').lista).toBe('mayoreo');
    });
    it('el Precio 7 no se revisa', () => {
        expect(bloquea(revisarPrecios([pres({})]))).toBe(false);
    });
    it('el Premium no se revisa: no se usa en caja', () => {
        expect(revisarPrecios([pres({ premium: 0 })])).toEqual([]);
        expect(revisarPrecios([pres({ premium: 1 })])).toEqual([]);
    });
    it('el Regular en cero bloquea', () => {
        expect(bloquea(revisarPrecios([pres({ vineta: 0 })]))).toBe(true);
    });
    it('margen menor al 10% avisa, no bloquea', () => {
        const h = revisarPrecios([pres({ mayoreo: 5.4 })]);
        expect(bloquea(h)).toBe(false);
        expect(h.some((x) => x.nivel === 'avisa' && x.lista === 'mayoreo')).toBe(true);
    });
    it('la caja más cara que sus unidades sueltas avisa', () => {
        const h = revisarPrecios([
            pres({ vineta: 0.5, descuento_1: 0.45, vip: 0.45, clinica: 0.45, mayoreo: 0.45, premium: 0.45 }, 0.2, 1, 1),
            pres({ vineta: 16, descuento_1: 14, vip: 13, clinica: 13, mayoreo: 13, premium: 12 }, 6, 30, 2),
        ]);
        expect(h.some((x) => x.id_presentacion === 2 && /más cara que 30 unidades/.test(x.mensaje))).toBe(true);
        expect(bloquea(h)).toBe(false);
    });
    it('sin costo no se puede juzgar la pérdida', () => {
        expect(bloquea(revisarPrecios([pres({ mayoreo: 0.5 }, 0)]))).toBe(false);
    });
});

// Un producto sin costo en el catálogo dejaba guardar cualquier precio
// (Revisión, 2026-12-26): se compara contra el costo que se está escribiendo.
describe('costo que falta en el catálogo', () => {
    const conPrecios = (x) => ({ id_presentacion: 9, descripcion: 'CAJA', factor: 1, costo: 0, precios: calcularPrecios(11, { vip: 20 }, { ...actuales, vineta: 11, descuento_1: 11, clinica: 11, mayoreo: 11 }), ...x });
    it('sin costo no frena nada; con el que se escribe, sí', () => {
        expect(bloquea(revisarPrecios([conPrecios()]))).toBe(false);
        const h = revisarPrecios(completarCostos([conPrecios()], 10));
        expect(h.filter((x) => x.nivel === 'bloquea').map((x) => x.lista)).toEqual(['vip']);
    });
    it('va por el factor de cada presentación, y el costo que ya hay no se cambia', () => {
        const r = completarCostos([conPrecios({ costo: 4 }), conPrecios({ factor: 30 })], 0.5);
        expect(r.map((p) => p.costo)).toEqual([4, 15]);
    });
    it('sin costo escrito usa el de otra presentación del producto', () => {
        expect(completarCostos([conPrecios({ factor: 10, costo: 20 }), conPrecios()]).map((p) => p.costo)).toEqual([20, 2]);
        expect(completarCostos([conPrecios()]).map((p) => p.costo)).toEqual([0]);
    });
});
