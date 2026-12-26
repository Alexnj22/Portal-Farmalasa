import { beforeEach, describe, expect, it, vi } from 'vitest';

const guardado = new Map();
let falla = false;
vi.mock('@plataforma/almacen', () => ({
    leer: (k) => guardado.get(k) ?? null,
    guardar: (k, v) => { if (falla) throw new Error('lleno'); guardado.set(k, v); },
}));
const { equipoPropio } = await import('@nucleo/utils/equipoPropio');

describe('el número de este equipo', () => {
    beforeEach(() => { guardado.clear(); falla = false; vi.unstubAllGlobals(); });
    it('se crea una vez y no cambia', () => {
        const a = equipoPropio();
        expect(a).toMatch(/^[0-9a-f-]{36}$/);
        expect(equipoPropio()).toBe(a);
    });
    it('uno dañado se reemplaza', () => {
        guardado.set('sb_equipo', 'otra cosa');
        expect(equipoPropio()).toMatch(/^[0-9a-f-]{36}$/);
    });
    it('sin randomUUID, como en la app, sale con la misma forma', () => {
        vi.stubGlobal('crypto', { getRandomValues: (b) => b.fill(7) });
        expect(equipoPropio()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    });
    it('si no se puede guardar, no inventa uno distinto cada vez', () => {
        falla = true;
        expect(equipoPropio()).toBeNull();
    });
});
