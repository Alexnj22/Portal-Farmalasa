// El código por WhatsApp: cuándo se da por no enviado. Cada mensaje se paga, y
// uno que tardó puede llegar igual.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enviarCodigoWhatsapp } from '../../supabase/functions/_shared/whatsapp.ts';

let llaves;
beforeEach(() => {
    llaves = { WHATSAPP_TOKEN: 't', WHATSAPP_PHONE_ID: '1', WHATSAPP_PLANTILLA: 'codigo' };
    vi.stubGlobal('Deno', { env: { get: (k) => llaves[k] } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const meta = (hacer) => { const f = vi.fn(hacer); vi.stubGlobal('fetch', f); return f; };
const responde = (status) => async () => ({ ok: status < 400, status, text: async () => '{"error":{}}' });

describe('el código por WhatsApp', () => {
    it('aceptado por Meta: enviado, una sola vez', async () => {
        const f = meta(responde(200));
        await expect(enviarCodigoWhatsapp('70000000', '123456')).resolves.toBe('enviado');
        expect(f).toHaveBeenCalledTimes(1);
        expect(JSON.parse(f.mock.calls[0][1].body).to).toBe('50370000000');
    });
    it('Meta tardó, se cortó o falló de su lado: puede llegar, no se da por perdido', async () => {
        meta(async () => { throw new DOMException('timed out', 'TimeoutError'); });
        await expect(enviarCodigoWhatsapp('70000000', '123456')).resolves.toBe('dudoso');
        for (const s of [408, 500, 503]) { meta(responde(s)); await expect(enviarCodigoWhatsapp('70000000', '123456')).resolves.toBe('dudoso'); }
    });
    it('Meta lo rechazó: lanza, y quien llama borra el código', async () => {
        for (const s of [400, 401, 403, 429]) { meta(responde(s)); await expect(enviarCodigoWhatsapp('70000000', '123456')).rejects.toThrow(String(s)); }
    });
    it('sin las llaves no se intenta', async () => {
        llaves = {}; const f = meta(responde(200));
        await expect(enviarCodigoWhatsapp('70000000', '123456')).rejects.toThrow('faltan');
        expect(f).not.toHaveBeenCalled();
    });
});
