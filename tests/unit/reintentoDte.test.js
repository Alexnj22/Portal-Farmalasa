import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { esperaDatosDelCliente, filtroDeExcluidas, yaLaTieneElMH } from '../../supabase/functions/_shared/reintentoDte.ts';

describe('«ya la tiene el MH» no es una falla', () => {
  it('reconoce el aviso real y no su contrario', () => {
    expect(yaLaTieneElMH('No se pudo generar la factura: Esta factura ya esta validada por MH no se puede modificar File: /home/x')).toBe(true);
    expect(yaLaTieneElMH('No se pudo generar el documento: Esta factura no ha sido validada por MH no se puede validar la anulacion')).toBe(false);
    expect(yaLaTieneElMH('La anulación no entregó el token del MH.')).toBe(false);
    expect(yaLaTieneElMH(null)).toBe(false);
  });
});

describe('esperar a que cambien los datos del cliente', () => {
  const nrc = { observaciones: ['Campo #/receptor/nrc no cumple el formato requerido'], descripcion_msg: 'DOCUMENTO NO CUMPLE', created_at: '2026-12-01T05:08:00Z' };
  const antes = '2026-08-05T19:37:50Z', despues = '2026-12-01T06:00:00Z';
  it('espera si nada cambió desde el rechazo', () => expect(esperaDatosDelCliente(nrc, antes, antes)).toBe(true));
  it('manda si cambió el cliente', () => expect(esperaDatosDelCliente(nrc, despues, antes)).toBe(false));
  it('manda si cambió la factura', () => expect(esperaDatosDelCliente(nrc, antes, despues)).toBe(false));
  it('conoce las dos formas de nombrar el campo', () =>
    expect(esperaDatosDelCliente({ ...nrc, observaciones: ['[receptor.direccion.distrito] VALOR NO ES PERMITIDO'] }, antes, antes)).toBe(true));
  it('no espera por lo que no es del cliente', () =>
    expect(esperaDatosDelCliente({ ...nrc, observaciones: ['[identificacion.numeroControl] YA EXISTE UN REGISTRO CON ESE VALOR'] }, antes, antes)).toBe(false));
  it('ante la duda, manda', () => {
    expect(esperaDatosDelCliente(null, antes, antes)).toBe(false);
    expect(esperaDatosDelCliente(nrc, null, antes)).toBe(false);
    expect(esperaDatosDelCliente({ ...nrc, observaciones: null }, antes, antes)).toBe(false);
  });
});

describe('las excluidas a propósito no cuentan como pendientes', () => {
  it('arma el filtro, y sin excluidas no filtra', () => {
    expect(filtroDeExcluidas(new Map([[6735144, 'x'], [1625013, 'y']]).keys())).toBe('(6735144,1625013)');
    expect(filtroDeExcluidas([])).toBeNull();
  });
  it('el conteo de lo pendiente lo usa; el de anuladas sin trámite no cambia', () => {
    const f = readFileSync('supabase/functions/regularizar-dte/index.ts', 'utf8');
    const cuerpo = (desde, hasta) => f.slice(f.indexOf(desde), f.indexOf(hasta));
    expect(cuerpo('const contar = async', 'const contarSinTramite')).toContain('q.not("id", "in", filtroExcluidas)');
    expect(cuerpo('const contarSinTramite', 'const anuladasSinTramite')).not.toContain('filtroExcluidas');
  });
});
