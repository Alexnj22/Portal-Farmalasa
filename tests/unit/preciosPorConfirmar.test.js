import { describe, expect, it } from 'vitest';
import { filtrarPorConfirmar, motivoDeDevolver, otroPrecio } from '@nucleo/utils/preciosPorConfirmar';

const lista = [{ lote_id: 1, producto: 'DUSPATALIN 200MG', lote: 'AB1', codigo: '0750123456789' }, { lote_id: 2, producto: 'SYNTHROID 50MCG', lote: 'ZZ9', codigo: null }];
describe('confirmar precios por lote', () => {
  it('encuentra por código, con o sin el cero de adelante, por nombre y por lote', () => {
    expect(filtrarPorConfirmar(lista, '750123456789').map((x) => x.lote_id)).toEqual([1]);
    expect(filtrarPorConfirmar(lista, 'synth').map((x) => x.lote_id)).toEqual([2]);
    expect(filtrarPorConfirmar(lista, 'zz9').map((x) => x.lote_id)).toEqual([2]);
    expect(filtrarPorConfirmar(lista, ' ')).toHaveLength(2);
    expect(filtrarPorConfirmar(null, 'a')).toEqual([]);
  });
  it('para devolver uno confirmado pide el motivo', () => {
    expect(motivoDeDevolver('  Me equivoqué ')).toEqual({ motivo: 'Me equivoqué' });
    for (const malo of ['', '  a ', null]) expect(motivoDeDevolver(malo).error).toBeTruthy();
  });
  it('en «Otro» pide un precio posible o una nota', () => {
    expect(otroPrecio({ precio: '12,5', nota: '' })).toEqual({ precio: 12.5, nota: null });
    expect(otroPrecio({ precio: '', nota: ' Trae los dos ' })).toEqual({ precio: null, nota: 'Trae los dos' });
    for (const malo of [{ precio: '', nota: '' }, { precio: '0', nota: '' }, { precio: '1.234', nota: '' }, { precio: '750123456789', nota: 'x' }]) expect(otroPrecio(malo).error).toBeTruthy();
  });
});
