import { afterEach, describe, expect, it, vi } from 'vitest';
import { enviarDteAlMH, RechazoMH } from '../../supabase/functions/_shared/erp-dte.ts';

// Nada sale a la red: `fetch` es de mentira y anota el orden de los pasos.
function simular({ sello = 'S'.repeat(40), caeAlEnviar = false } = {}) {
  const pasos = [];
  vi.stubGlobal('fetch', async (_url, o) => {
    const b = String(o?.body ?? '');
    const responde = (t) => new Response(typeof t === 'string' ? t : JSON.stringify(t));
    if (b.includes('creaJsonDTe')) { pasos.push('armar'); return responde({ typeinfo: 'Success', msg: '' }); }
    if (b.includes('get_dte')) { pasos.push('leer'); return responde({ detalles: { encodeDte: 'x.y.z', id_envio: 1, version: 3, tipoDTE: '03', codigoGeneracion: 'CODIGO-1' } }); }
    if (b.includes('save_response_mh')) { pasos.push('guardar'); return responde('ok'); }
    if (b.startsWith('{')) {
      pasos.push('enviar');
      if (caeAlEnviar) throw new Error('se cortó');
      return responde({ selloRecibido: sello, codigoMsg: '001', descripcionMsg: 'RECIBIDO', observaciones: [] });
    }
    pasos.push('pantalla');
    return responde('<textarea id="tok" >TOKEN</textarea><input id="ambiente" value="00">');
  });
  return pasos;
}
afterEach(() => vi.unstubAllGlobals());

describe('el código se anota antes de enviar', () => {
  it('avisa entre leer y enviar, con el código que viaja', async () => {
    const pasos = simular(); let dado;
    const r = await enviarDteAlMH('c', '1', 'CCF', { anula: false, antesDeEnviar: async (d) => { pasos.push('aviso'); dado = d; } });
    expect(pasos).toEqual(['pantalla', 'armar', 'leer', 'aviso', 'enviar', 'guardar']);
    expect(dado).toEqual({ codigoGeneracion: 'CODIGO-1', tipoDte: '03' });
    expect(r.codigoGeneracion).toBe('CODIGO-1');
  });
  it('si no se pudo anotar, el envío sigue', async () => {
    const pasos = simular(); vi.spyOn(console, 'error').mockImplementation(() => {});
    await enviarDteAlMH('c', '1', 'CCF', { anula: false, antesDeEnviar: async () => { throw new Error('sin base'); } });
    expect(pasos).toContain('guardar');
  });
  it('quien no lo usa hace los mismos pasos de siempre', async () => {
    const pasos = simular();
    await enviarDteAlMH('c', '1', 'COF', { anula: false });
    expect(pasos).toEqual(['pantalla', 'armar', 'leer', 'enviar', 'guardar']);
  });
  it('un corte se manda UNA vez y no se confunde con un rechazo', async () => {
    const pasos = simular({ caeAlEnviar: true });
    const e = await enviarDteAlMH('c', '1', 'CCF', { anula: false, antesDeEnviar: async () => {} }).catch((x) => x);
    expect(e).toBeInstanceOf(Error); expect(e).not.toBeInstanceOf(RechazoMH);
    expect(pasos.filter((p) => p === 'enviar')).toHaveLength(1);
  });
  it('un rechazo sí es RechazoMH', async () => {
    simular({ sello: null });
    await expect(enviarDteAlMH('c', '1', 'CCF', { anula: false })).rejects.toBeInstanceOf(RechazoMH);
  });
});
