import { describe, it, expect } from 'vitest';
import { presentacionesMenores, lotesDelDescargo } from '../../supabase/functions/_shared/erp-descarte.ts';

// 2026-11-30: DOLO ULTRAESTRÉS en Bodega, una caja de 80 partida en dos
// registros GENERICO (12 + 68) y sin presentación de una unidad. El descargo
// sólo probaba «(1)» y se rechazó en medio de una asignación de lote.
const DOLO = [{ id: '527', etiqueta: 'CAJA (80)' }, { id: '528', etiqueta: 'SOBRE (4)' }];
const GEN = [
  { id: 'a', numero: 'GENERICO', vence: '2028-06-01', stock: 12 },
  { id: 'b', numero: 'GENERICO', vence: '2029-02-01', stock: 68 },
];

describe('presentacionesMenores', () => {
  it('sin presentación de una unidad, ofrece la que divide', () => {
    const c = presentacionesMenores(DOLO, 80, 80);
    expect(c.map((p) => p.f)).toEqual([4]);
    // y con ella la caja sale de los dos registros: 3 + 17 sobres
    const r = lotesDelDescargo(GEN, 80 / 4, 4, 'GENERICO');
    expect(r.faltan).toBe(0);
    expect(r.renglones.reduce((n, x) => n + x.cantidad, 0)).toBe(20);
  });
  it('de la más grande a la más chica, y sólo las que arman justo', () => {
    const pres = [{ etiqueta: 'CAJA (100)' }, { etiqueta: 'UNIDAD (1)' }, { etiqueta: 'BLISTER (10)' }, { etiqueta: 'TIRA (3)' }];
    expect(presentacionesMenores(pres, 100, 100).map((p) => p.f)).toEqual([10, 1]);
  });
  it('nunca la misma ni una más grande', () => {
    expect(presentacionesMenores(DOLO, 4, 4)).toEqual([]);
  });
});
