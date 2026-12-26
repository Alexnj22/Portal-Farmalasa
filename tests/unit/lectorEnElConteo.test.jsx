// El lector escribe donde esté el foco: otra caja escaneada con un producto
// abierto no puede quedar como cantidad (2026-12-23).
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const { anotarEnConteo } = vi.hoisted(() => ({ anotarEnConteo: vi.fn(async () => ({ datos: {} })) }));
vi.mock('@nucleo/data/conteoPorZonas', () => ({ anotarEnConteo }));
vi.mock('@nucleo/hooks/useRevisionDeConteo', () => ({ useFactorDePresentacion: () => 1 }));
import CapturaDeConteo from '../../src/views/inventario/CapturaDeConteo';
import AtenderRenglon from '../../src/views/inventario/AtenderRenglon';
import { faltaEnCaptura } from '@nucleo/utils/capturaPorZonas';
import { partesDelRecuento } from '@nucleo/utils/revisionConteo';

let reloj = 1000;
const tecla = (el, key) => { const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }); Object.defineProperty(e, 'timeStamp', { value: reloj }); return fireEvent(el, e); };
/** Cada `cada` ms, una tecla; como el navegador, escribe sólo si nadie la detuvo. */
const escribir = (el, texto, cada) => { for (const c of texto) { reloj += cada; if (tecla(el, c)) fireEvent.change(el, { target: { value: el.value + c } }); } };
const enter = (el, tras) => { reloj += tras; return tecla(el, 'Enter'); };
const cantidad = () => screen.getByLabelText('Cuántos hay');

beforeEach(() => { reloj += 5000; anotarEnConteo.mockClear(); });
afterEach(cleanup);

const producto = { id: 1, nombre: 'ACETAMINOFEN', presentaciones: [{ nombre: 'CAJA', factor: 1 }], lotes: [] };
const abrir = () => render(<CapturaDeConteo conteoId="c" zona={{ id: 'z', nombre: 'Vitrina' }} producto={producto} simple capturas={[]} onCerrar={() => {}} onGuardado={() => {}} />);

describe('el lector con un producto abierto', () => {
    it('no guarda el código y deja la cantidad como estaba', () => {
        abrir();
        escribir(cantidad(), '12', 200); reloj += 900;
        escribir(cantidad(), '7410001234567', 5); enter(cantidad(), 5);
        expect(anotarEnConteo).not.toHaveBeenCalled();
        expect(cantidad().value).toBe('12');
        expect(screen.getByText(/Escaneaste otra caja/)).toBeTruthy();
    });
    it('tampoco un código corto', () => {
        abrir();
        escribir(cantidad(), '745', 6); enter(cantidad(), 6);
        expect(anotarEnConteo).not.toHaveBeenCalled();
        expect(cantidad().value).toBe('');
    });
    it('una persona que escribe rápido sí guarda', async () => {
        abrir();
        escribir(cantidad(), '120', 70);
        await act(async () => { enter(cantidad(), 70); });
        expect(anotarEnConteo.mock.calls[0][1].cantidad).toBe(120);
    });
    it('aunque no se reconozca la ráfaga, un código no pasa como cantidad ni como precio', () => {
        abrir();
        escribir(cantidad(), '7410001234567', 90); enter(cantidad(), 90);
        expect(anotarEnConteo).not.toHaveBeenCalled();
        const f = { presentacion: 'CAJA', cantidad: '3', precio: '7410001234567' };
        expect(faltaEnCaptura(f, { producto, simple: true }).campo).toBe('precio');
        expect(faltaEnCaptura({ ...f, precio: '3.50' }, { producto, simple: true })).toBe(null);
        expect(faltaEnCaptura({ ...f, precio: '', cantidad: '1000' }, { producto, simple: true }).campo).toBe('cantidad');
        expect(faltaEnCaptura({ ...f, precio: '', cantidad: '999' }, { producto, simple: true })).toBe(null);
        expect(partesDelRecuento([{ cantidad: '74100012', precio: '' }], 1).i).toBe(0);
        expect(partesDelRecuento([{ cantidad: '12', precio: '3.50' }], 1).partes).toHaveLength(1);
    });
});

describe('recontar un lote que se volvió a mover', () => {
    const fila = { item_id: 'i', producto: 'ACETAMINOFEN', presentacion: 'CAJA', tarea: 'RECONTAR' };
    const montar = (onRecontar) => render(<AtenderRenglon filas={[fila]} motivos={[]} onRecontar={onRecontar} onSalir={() => {}} />);
    it('queda en blanco: otro Enter no reenvía lo de antes', async () => {
        const recontar = vi.fn(async () => ({ datos: { por_recontar: true } }));
        montar(recontar);
        fireEvent.change(cantidad(), { target: { value: '12' } });
        await act(async () => { fireEvent.click(screen.getByText('Guardar recuento')); });
        expect(cantidad().value).toBe('');
        await act(async () => { fireEvent.click(screen.getByText('Guardar recuento')); });
        expect(recontar).toHaveBeenCalledTimes(1);
    });
    it('si no se guardó, lo escrito se queda', async () => {
        montar(vi.fn(async () => ({ error: 'Sin internet' })));
        fireEvent.change(cantidad(), { target: { value: '12' } });
        await act(async () => { fireEvent.click(screen.getByText('Guardar recuento')); });
        expect(cantidad().value).toBe('12');
    });
    it('el lector no guarda un recuento', () => {
        const recontar = vi.fn();
        montar(recontar);
        escribir(cantidad(), '7410001234567', 5); enter(cantidad(), 5);
        expect(recontar).not.toHaveBeenCalled();
        expect(cantidad().value).toBe('');
    });
});
