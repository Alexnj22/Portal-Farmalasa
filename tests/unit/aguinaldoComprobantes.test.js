import { describe, it, expect } from 'vitest';
import { seccionesDeComprobantes, documentoDeComprobantes, archivosDe, esPdf } from '@nucleo/utils/aguinaldoComprobantes';

const filas = [
    { employee_id: 1, branch_id: 27, sucursal: 'Salud 3', nombre: 'Bea', cargo: 'Cajera', boleta: { url: 'x/a.jpg', monto: 100, fecha_pago: '2026-12-15' } },
    { employee_id: 2, branch_id: 27, sucursal: 'Salud 3', nombre: 'Ana', cargo: 'Regente', boleta: null },
    { employee_id: 3, branch_id: 5, sucursal: 'La Popular', nombre: 'Carlos', cargo: 'Bodega', boleta: { url: 'x/c.pdf', monto: 50.5, fecha_pago: '2026-12-15' } },
];

describe('comprobantes de aguinaldo', () => {
    it('agrupa por sucursal y suma sólo lo que tiene boleta', () => {
        const s = seccionesDeComprobantes(filas, 'todas');
        expect(s.map((x) => x.nombre)).toEqual(['La Popular', 'Salud 3']);
        expect(s[1].conBoleta.map((f) => f.nombre)).toEqual(['Bea']);
        expect(s[1].sinBoleta.map((f) => f.nombre)).toEqual(['Ana']);
        expect(s[1].total).toBe(100);
        expect(seccionesDeComprobantes(filas, 27)).toHaveLength(1);
        expect(archivosDe(s)).toHaveLength(2);
        expect(esPdf('x/c.pdf')).toBe(true);
    });
    it('una hoja por página de boleta, con el nombre al pie; la que no abrió lo dice', () => {
        const secciones = seccionesDeComprobantes(filas, 'todas');
        const paginas = new Map([['1', { paginas: [{ dataUrl: 'data:image/jpeg;base64,AA', ancho: 1600, alto: 2000 }] }], ['3', { paginas: [], error: 'No se pudo abrir la boleta.' }]]);
        const d = documentoDeComprobantes({ anio: 2026, secciones, paginas, ahora: new Date('2026-12-18T12:00:00') });
        const imagenes = d.content.filter((c) => c.image);
        expect(imagenes).toHaveLength(1);
        expect(imagenes[0].height).toBeLessThanOrEqual(792 - 72 - 28);
        const textos = JSON.stringify(d.content);
        expect(textos).toContain('Bea · Salud 3');
        expect(textos).toContain('No se pudo abrir la boleta.');
        expect(textos).toContain('1 de 2 empleados con boleta');
        expect(textos).not.toMatch(/salario/i);
    });
});

import { htmlDeComprobantes } from '@nucleo/utils/aguinaldoComprobantes';
describe('la hoja en HTML (app)', () => {
    it('foto firmada, PDF avisado y texto escapado', () => {
        const secciones = seccionesDeComprobantes([...filas, { employee_id: 4, branch_id: 5, sucursal: 'La Popular', nombre: '<b>X</b>', boleta: null }], 'todas');
        const h = htmlDeComprobantes({ anio: 2026, secciones, firmadas: new Map([['1', 'https://firmada/a.jpg?token=1']]) });
        expect(h).toContain('src="https://firmada/a.jpg?token=1"');
        expect(h).toContain('Esta boleta es un PDF');
        expect(h).toContain('&lt;b&gt;X&lt;/b&gt;');
        expect(h).not.toContain('x/a.jpg"');
    });
});
