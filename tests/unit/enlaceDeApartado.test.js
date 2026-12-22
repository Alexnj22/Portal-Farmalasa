// @vitest-environment node
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enlaceGuardado } from '../../supabase/functions/_shared/enlaceDeApartado.ts';

const ENLACE = { idEnlace: 7, codigo: 'abc', url: 'https://pay/x', prueba: false };
const base = (...guardados) => {
    const llamadas = [];
    return {
        llamadas,
        rpc: async (fn, args) => {
            llamadas.push([fn, args]);
            const falla = fn === 'apartado_enlace_guardar' && guardados.shift() === false;
            return { error: falla ? { message: 'no se pudo' } : null };
        },
    };
};
const nombres = (b) => b.llamadas.map(([fn]) => fn);

describe('el enlace de pago de un apartado', () => {
    beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => vi.restoreAllMocks());

    it('se guarda con los parámetros que la base tiene, ni uno más', async () => {
        const b = base();
        expect(await enlaceGuardado(b, 'AP-1', async () => ENLACE)).toEqual(ENLACE);
        expect(nombres(b)).toEqual(['apartado_enlace_guardar']);
        const tipos = readFileSync('src/types/database.ts', 'utf8');
        const firma = tipos.slice(tipos.indexOf('apartado_enlace_guardar: {')).split('Returns')[0];
        const acepta = [...firma.matchAll(/(p_\w+)\??:/g)].map((m) => m[1]).sort();
        expect(acepta).toHaveLength(5);
        expect(Object.keys(b.llamadas[0][1]).sort()).toEqual(acepta);
    });
    it('si el primer guardado falla, reintenta una vez y lo entrega', async () => {
        const b = base(false, true);
        expect(await enlaceGuardado(b, 'AP-1', async () => ENLACE)).toEqual(ENLACE);
        expect(nombres(b)).toEqual(['apartado_enlace_guardar', 'apartado_enlace_guardar']);
    });
    it('si falla dos veces, anula y no entrega el enlace', async () => {
        const b = base(false, false);
        expect(await enlaceGuardado(b, 'AP-1', async () => ENLACE)).toBeNull();
        expect(nombres(b)).toEqual(['apartado_enlace_guardar', 'apartado_enlace_guardar', 'apartado_enlace_anular']);
        expect(b.llamadas[2][1]).toEqual({ p_identificador: 'AP-1' });
    });
    it('si no se pudo crear, anula sin guardar', async () => {
        const b = base();
        expect(await enlaceGuardado(b, 'AP-1', async () => { throw new Error('n1co'); })).toBeNull();
        expect(nombres(b)).toEqual(['apartado_enlace_anular']);
    });
});
