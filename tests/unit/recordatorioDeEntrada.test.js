import { beforeEach, describe, expect, it, vi } from 'vitest';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc } }));
import { fetchRecordatorioDeEntrada } from '@nucleo/data/preventas';

describe('fetchRecordatorioDeEntrada', () => {
    beforeEach(() => { rpc.mockReset(); vi.spyOn(console, 'error').mockImplementation(() => {}); });
    it('sin nada que decir, nada', async () => {
        rpc.mockResolvedValue({ data: null, error: null });
        expect(await fetchRecordatorioDeEntrada()).toBeNull();
        expect(rpc).toHaveBeenCalledWith('mi_recordatorio_de_entrada');
    });
    it('trae el mensaje y si frena', async () => {
        rpc.mockResolvedValue({ data: { mensaje: 'Marca tu entrada primero.', frena: false }, error: null });
        expect(await fetchRecordatorioDeEntrada()).toEqual({ mensaje: 'Marca tu entrada primero.', frena: false });
    });
    it('si la función no existe o la red falla, deja vender sin mensaje', async () => {
        rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202' } });
        expect(await fetchRecordatorioDeEntrada()).toBeNull();
        rpc.mockRejectedValue(new TypeError('red'));
        expect(await fetchRecordatorioDeEntrada()).toBeNull();
    });
});
