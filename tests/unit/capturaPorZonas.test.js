import { describe, expect, it } from 'vitest';
import { armarCaptura, avanceDeConteo, conPrecioDelLote, faltaEnCaptura, lotesParaCapturar, preciosDelLote, rotuloDeOpcion, sumaDeCapturas, yaContado, zonasParaGuardar } from '@nucleo/utils/capturaPorZonas';

const linea = { producto_id: 5, zona_id: 1, presentacion: 'CAJA', lote: 'ab1', vence: '2027-08-31', vencidos: false, precio: 3 };

describe('contar por zonas', () => {
  it('el renglón del conteo sólo vale para su presentación', () => {
    const l = lotesParaCapturar({ lotes: [
      { item_id: 'b', presentacion: 'BLISTER', lote: 'Z9', vence: '2027-01-31' },
      { item_id: 'a', presentacion: 'CAJA', lote: 'AB1', vence: '2027-08-31' },
      { item_id: 'c', presentacion: 'BLISTER', lote: 'AB1', vence: '2027-08-31' },
    ] }, 'CAJA');
    expect(l.map((x) => [x.lote, x.item_id])).toEqual([['AB1', 'a'], ['Z9', null]]);
  });
  it('reconoce lo mismo en la misma zona, y distingue precio, zona y presentación', () => {
    const c = { ...linea, producto_id: '5', lote: 'AB1', vence: '2027-08-01', cantidad: 12 };
    expect(sumaDeCapturas(yaContado([c, { ...c, precio: 4 }, { ...c, zona_id: 2 }, { ...c, presentacion: 'BLISTER' }], linea))).toBe(12);
  });
  it('sin lote y «GENERICO» son lo mismo, y no se ofrece donde el lote es obligatorio', () => {
    const c = { ...linea, lote: 'GENERICO', cantidad: 7 };
    expect(yaContado([c], { ...linea, lote: null })).toHaveLength(1);
    const lotes = [{ item_id: 'a', presentacion: 'BLISTER', lote: 'GENERICO', vence: '2027-01-31' }];
    expect(lotesParaCapturar({ regulado: true, lotes }, 'CAJA')).toEqual([]);
    expect(lotesParaCapturar({ regulado: false, lotes }, 'CAJA')).toHaveLength(1);
    expect(rotuloDeOpcion(lotes[0], {})).toEqual({ titulo: '01/2027', detalle: '' });
    expect(rotuloDeOpcion({ lote: 'ab1', vence: '2027-01-31', vencidos: true }, { regulado: true })).toEqual({ titulo: 'AB1', detalle: 'Vence 01/2027 · En vencidos' });
  });
  it('dice el avance con o sin total', () => {
    expect(avanceDeConteo(38, 120)).toEqual({ texto: '38 de 120', pct: 32 });
    expect(avanceDeConteo(1, null)).toEqual({ texto: '1 contado', pct: null });
  });
  it('pide elegir el lote y la cantidad', () => {
    const f = { presentacion: 'CAJA', elegido: null, cantidad: '3' };
    expect(faltaEnCaptura(f, {}).campo).toBe('lote');
    expect(faltaEnCaptura(f, { simple: true })).toBe(null);
    expect(faltaEnCaptura({ ...f, elegido: 'otro', lote: '' }, { producto: { regulado: true } }).campo).toBe('lote');
    expect(faltaEnCaptura({ ...f, elegido: 'otro', lote: '' }, { producto: {} })).toBe(null);
    // Sin fecha, la base rechaza lo que lleva lote y lo perecedero: se pide antes de encolarlo.
    expect(faltaEnCaptura({ ...f, elegido: 'otro', lote: 'A' }, { producto: { regulado: true } }).campo).toBe('vence');
    expect(faltaEnCaptura({ ...f, elegido: 'otro', lote: '' }, { producto: { perecedero: true } }).campo).toBe('vence');
    expect(faltaEnCaptura({ ...f, elegido: 'otro', lote: 'A', vence: '08/27', venceIso: '2027-08-01' }, { producto: { regulado: true } })).toBe(null);
    expect(lotesParaCapturar({ perecedero: true, lotes: [{ presentacion: 'CAJA', lote: 'GENERICO', vence: null, item_id: 'x' }] }, 'UNIDAD')).toEqual([]);
    expect(faltaEnCaptura({ ...f, elegido: 'otro', lote: 'A', cantidad: '0' }, {}).campo).toBe('cantidad');
  });
  it('pone el precio que ya tiene el lote, y nunca pisa el que se escribió', () => {
    const producto = { id: 5, presentaciones: [{ nombre: 'CAJA', factor: 30 }, { nombre: 'BLISTER', factor: 10 }],
      precios: [{ lote: 'AB1', precio: 12.5, unidades: 30 }, { lote: 'AB1', precio: 4.2, unidades: 10 }, { lote: 'CD2', precio: 9, unidades: 30 }, { lote: 'CD2', precio: 9.75, unidades: 30 }] };
    expect(preciosDelLote(producto, ' ab1 ', 'CAJA')).toEqual([12.5]);
    expect(preciosDelLote(producto, 'GENERICO', 'CAJA')).toEqual([]);
    expect(preciosDelLote({ presentaciones: [] }, 'AB1', 'CAJA')).toEqual([]);   // la base todavía no los manda
    const uno = conPrecioDelLote({ presentacion: 'CAJA', precio: '' }, producto, 'AB1');
    expect(uno.precio).toBe('12.50');
    expect(armarCaptura({ ...uno, cantidad: '2' }, { producto, zona: { id: 1, nombre: 'V' } })).toMatchObject({ precio: 12.5, precio_unidades: 30 });
    expect(conPrecioDelLote({ ...uno, presentacion: 'BLISTER' }, producto, 'AB1').precio).toBe('4.20');
    expect(conPrecioDelLote(uno, producto, 'CD2').precio).toBe('');      // con dos, se elige
    expect(conPrecioDelLote(uno, producto, 'OTRO').precio).toBe('');
    expect(conPrecioDelLote({ ...uno, precio: '13' }, producto, 'CD2').precio).toBe('13');
  });
  it('limpia las zonas repetidas y las numera', () => {
    expect(zonasParaGuardar([{ id: 7, nombre: ' Bodega ' }, { nombre: 'bodega' }, { nombre: '' }, { nombre: 'Vitrina' }]))
      .toEqual([{ id: 7, nombre: 'Bodega', orden: 1 }, { nombre: 'Vitrina', orden: 2 }]);
  });
});
