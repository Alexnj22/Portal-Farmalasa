import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { estaIngresando } from '@nucleo/utils/ingresoDePedido';

/* Andy, La Popular, 2026-12-21: tocó «Reintentar» tres veces mientras entraban
 * sus 178 productos. La tarjeta tiene que saberlo por la base, y una corrida
 * cortada no puede esconder el botón para siempre. */
describe('estaIngresando', () => {
    afterEach(() => vi.useRealTimers());

    it('con un producto tomado hace poco, sí', () => expect(estaIngresando({ estado: 'recibiendo', hace_s: 53 })).toBe(true));
    it('entre un producto y el siguiente, también', () => expect(estaIngresando({ estado: 'recibida', hace_s: 0.6 })).toBe(true));
    it('una corrida cortada deja de contar y vuelve el reintento', () => expect(estaIngresando({ estado: 'recibiendo', hace_s: 200 })).toBe(false));
    it('si ya terminó, no', () => expect(estaIngresando({ estado: 'recibida', hace_s: 30 })).toBe(false));
    it('sin nada que mirar, no', () => {
        for (const v of [null, undefined, {}, { estado: 'recibiendo', hace_s: null }, { estado: 'recibiendo', hace_s: '' }]) expect(estaIngresando(v)).toBe(false);
    });

    for (const [como, horas] of [['atrasado', -1], ['adelantado', 1], ['muy atrasado', -48]]) {
        it(`con el reloj del equipo ${como} contesta lo mismo`, () => {
            vi.useFakeTimers({ now: Date.now() + horas * 3_600_000 });
            expect(estaIngresando({ estado: 'recibida', hace_s: 30 })).toBe(false);
            expect(estaIngresando({ estado: 'recibiendo', hace_s: 200 })).toBe(false);
            expect(estaIngresando({ estado: 'recibiendo', hace_s: 2 })).toBe(true);
        });
    }
});

const enCurso = vi.fn();
const items = vi.fn(async () => ({ itemIds: [1, 2], error: null }));
const recibir = vi.fn(async () => ({ ok: true, recibidas: 2, completo: true }));
const reenviar = vi.fn();
vi.mock('@nucleo/data/pedidos', () => ({
    fetchIngresoEnCurso: (...a) => enCurso(...a), fetchItemsSinIngresar: (...a) => items(...a),
    recibirTrasladoPedido: (...a) => recibir(...a), reenviarNoSalidos: (...a) => reenviar(...a),
}));
vi.mock('@nucleo/data/pasosDelPedido', () => ({}));
vi.mock('@nucleo/data/diferencias', () => ({}));
vi.mock('@nucleo/data/devoluciones', () => ({}));
const { reintentarIngreso } = await import('@nucleo/data/accionesDeBodega');

describe('reintentarIngreso', () => {
    beforeEach(() => vi.clearAllMocks());
    it('si ya está entrando no manda nada, ni desde Bodega', async () => {
        enCurso.mockResolvedValue({ ingresando: true });
        expect(await reintentarIngreso({ pedidoId: 'p', sucId: 5, reenviar: true })).toEqual({ enCurso: true });
        expect(enCurso).toHaveBeenCalledWith('p', 5);
        expect(recibir).not.toHaveBeenCalled();
        expect(reenviar).not.toHaveBeenCalled();
    });
    it('si no, o si no se pudo saber, reintenta como siempre', async () => {
        enCurso.mockResolvedValue({ ingresando: false, error: { message: 'x' } });
        expect(await reintentarIngreso({ pedidoId: 'p', sucId: 5 })).toMatchObject({ pedidos: 2, entraron: 2 });
    });
});
