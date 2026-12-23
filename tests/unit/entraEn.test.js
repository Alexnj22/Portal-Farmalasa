import { describe, expect, it } from 'vitest';
import { conEleccion, decisionDeRenglon, entraEn, paraQueSeElige } from '@nucleo/utils/cargaDeCompra.js';

const op = (id, precio, queda = 'agotado', unidades = 0) => ({ id, nombre: 'CAJA', precio, queda, unidades });
describe('en qué presentación entra, en pantalla', () => {
    it('sin elección que mostrar no pinta nada', () => {
        expect(entraEn(undefined)).toBeNull();
        expect(entraEn({ linea: {}, eleccion: null })).toBeNull();
    });
    it('si pregunta, no trae ninguna marcada y ofrece crear', () => {
        const e = entraEn({ linea: { id_presentacion: '1', venta: '9.7100' }, eleccion: { como: 'pregunta', motivo: 'm', pregunta: { precio: 9.42, unidades: 3 }, opciones: [op('1', 9.42)] } });
        expect(e.valor).toBe('');
        expect(e.pregunta.unidades).toBe(3);
        expect(e.opciones.map(o => o.value)).toEqual(['1', 'NUEVA']);
    });
    it('no ofrece crear una con un precio que ya está', () => {
        const e = entraEn({ linea: { id_presentacion: '9', venta: '9.75' }, eleccion: { como: 'igual', opciones: [op('38', 7.51, 'queda', 5), op('9', 9.75)] } });
        expect(e.opciones.map(o => o.label)).toEqual(['CAJA · $7.51 · quedan 5', 'CAJA · $9.75']);
        const sinCuenta = entraEn({ linea: { id_presentacion: '9', venta: '9.75' }, eleccion: { como: 'igual', opciones: [op('38', 7.51, 'queda', 0)] } });
        expect(sinCuenta.opciones[0].label).toBe('CAJA · $7.51 · todavía queda');
        expect(e.valor).toBe('9');
    });
    it('junta las respuestas de un mismo producto, y se olvidan si cambia el Regular', () => {
        const aj = { factor: '1', venta: '9.75' };
        const una = { ...aj, presentacion: conEleccion(aj, 5, { precio: 7.51, queda: true }) };
        const dos = { ...una, presentacion: conEleccion(una, 5, { precio: 7, queda: false }) };
        expect(decisionDeRenglon(dos, 5).quedan).toEqual({ 7.51: true, '7.00': false });
        expect(decisionDeRenglon({ ...dos, venta: '9' }, 5).quedan).toBeNull();
    });
    it('la elección deja de valer si cambia el Regular, el tamaño o el producto', () => {
        const aj = { factor: '1', venta: '9.71' };
        const con = { ...aj, presentacion: { id: '1', para: paraQueSeElige(aj, 5) } };
        expect(decisionDeRenglon(con, 5).presentacion).toBe('1');
        expect(decisionDeRenglon({ ...con, venta: '10' }, 5).presentacion).toBeNull();
        expect(decisionDeRenglon({ ...con, factor: '10' }, 5).presentacion).toBeNull();
        expect(decisionDeRenglon(con, 6).presentacion).toBeNull();
    });
});
