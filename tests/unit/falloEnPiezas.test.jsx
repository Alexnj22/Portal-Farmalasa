// Con la lectura caída, las piezas comunes dicen que no cargó (2026-12-22).
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CheckCircle2 } from 'lucide-react';
import CarrilCards from '../../src/components/common/CarrilCards';
import StatCard from '../../src/components/common/StatCard';
import { DataTable, DataRow, DataCell } from '../../src/components/common/DataTable';
import { EmptyState } from '../../src/components/common/StateViews';

const COLS = [{ key: 'a', label: 'Factura' }];
const VACIO = { icon: CheckCircle2, message: 'No le debemos nada a nadie' };
const tarjeta = <StatCard icon={CheckCircle2} label="Sin sello" value={0} sub="Todo sellado" onClick={() => {}} />;

describe('un error no se lee como «todo bien»', () => {
  it('la tarjeta dice «—», sin detalle ni botón', () => {
    render(<CarrilCards fallo="se cayó">{tarjeta}</CarrilCards>);
    expect(screen.getByLabelText('Sin sello: no se pudo cargar').tagName).toBe('DIV');
    expect(screen.queryByText('Todo sellado')).toBeNull();
    expect(screen.getByText('—')).toBeTruthy();
  });
  it('sin fallo, la tarjeta sigue igual', () => {
    render(<CarrilCards>{tarjeta}</CarrilCards>);
    expect(screen.getByLabelText('Sin sello: 0, Todo sellado').tagName).toBe('BUTTON');
  });
  it('la tabla sin filas dice que no cargó, aunque siga en «cargando»', () => {
    render(<DataTable columns={COLS} loading error="x" empty={VACIO}>{[]}</DataTable>);
    expect(screen.getByText('No se pudo cargar la lista')).toBeTruthy();
    expect(screen.queryByText(VACIO.message)).toBeNull();
  });
  it('la tabla con filas las conserva', () => {
    render(<DataTable columns={COLS} error="x" empty={VACIO}>{[<DataRow key="1"><DataCell>F-1</DataCell></DataRow>]}</DataTable>);
    expect(screen.getByText('F-1')).toBeTruthy();
    expect(screen.queryByText('No se pudo cargar la lista')).toBeNull();
  });
  it('sin error, su vacío de siempre', () => {
    render(<DataTable columns={COLS} error="" empty={VACIO}>{[]}</DataTable>);
    expect(screen.getByText(VACIO.message)).toBeTruthy();
  });
  it('el vacío suelto cambia de mensaje', () => {
    const { container } = render(<EmptyState fallo icon={CheckCircle2} title="Todo está al día" />);
    expect(screen.queryByText('Todo está al día')).toBeNull();
    expect(container.querySelector('[data-fallo]')).toBeTruthy();
    expect(container.querySelector('[data-vacio]')).toBeNull();
  });
});
