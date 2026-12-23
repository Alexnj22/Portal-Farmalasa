// En la web, un segundo Enter no puede confirmar un aviso peligroso (2026-12-22).
import { describe, expect, it } from 'vitest';
import { botonConFoco } from '../../apps/clientes/lib/focoDeAviso';

const no = { text: 'No', style: 'cancel' };
const borrar = { text: 'Borrar', style: 'destructive' };
const ir = { text: 'Ir al carrito' };

describe('botonConFoco', () => {
  it('con un botón peligroso, el foco va a cancelar, en cualquier orden', () => {
    expect(botonConFoco([no, borrar])).toBe(no);
    expect(botonConFoco([borrar, no])).toBe(no);
    expect(botonConFoco([ir, borrar, no])).toBe(no);
  });
  it('peligroso y sin cancelar: el que no es peligroso, o ninguno', () => {
    expect(botonConFoco([ir, borrar])).toBe(ir);
    expect(botonConFoco([borrar])).toBeUndefined();
  });
  it('el que pide el foco lo toma', () => {
    const pide = { ...no, foco: true };
    expect(botonConFoco([pide, ir])).toBe(pide);
  });
  it('sin peligro, el principal', () => {
    expect(botonConFoco([no, ir])).toBe(ir);
    expect(botonConFoco([no])).toBe(no);
  });
});
