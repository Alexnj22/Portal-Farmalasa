import { describe, expect, it } from 'vitest';
import { marcaDeFarmacia, nombreDeFarmacia } from '@nucleo/utils/nombreDeFarmacia';
import { mensajeDeEncargo, mensajeDeEnlaceDePago, mensajeDeReservaLista } from '@nucleo/data/reservas';
import { getFarmaciaName } from '@nucleo/utils/pedidoPdfDoc';

describe('marca y nombre de una sucursal', () => {
    it.each([
        ['La Popular', 'popular', 'La Popular'],
        ['Salud 1', 'salud', 'Salud 1'],
        ['Salud 12', 'salud', 'Salud 12'],
        ['La Salud - San Antonio', 'salud', 'La Salud - San Antonio'],
        ['Bodega', 'salud', 'Bodega'],
        ['Administracion', 'salud', 'Administracion'],
        ['Ejemplo', 'otra', 'Farmacia Ejemplo'],
        ['  Ejemplo ', 'otra', 'Farmacia Ejemplo'],
        ['Farmacia Ejemplo', 'otra', 'Farmacia Ejemplo'],
        ['Saludable', 'otra', 'Farmacia Saludable'],
        ['', 'salud', ''],
        [null, 'salud', ''],
        [undefined, 'salud', ''],
    ])('%s', (nombre, marca, dicho) => {
        expect(marcaDeFarmacia(nombre)).toBe(marca);
        expect(nombreDeFarmacia(nombre)).toBe(dicho);
        expect(nombreDeFarmacia(nombreDeFarmacia(nombre))).toBe(dicho);   // dos veces, igual
    });
});

describe('el título de la hoja de pedido', () => {
    it.each([
        [5, 'La Popular', 'FARMACIA LA POPULAR'],
        [6, 'Bodega', 'BODEGA FARMALASA'],
        [1, 'Salud 1', 'FARMACIA LA SALUD'],
        [1, undefined, 'FARMACIA LA SALUD'],
        [99, 'Ejemplo', 'FARMACIA EJEMPLO'],
    ])('%s %s', (id, nombre, titulo) => { expect(getFarmaciaName(id, nombre)).toBe(titulo); });
});

describe('los mensajes al cliente saludan con el nombre correcto', () => {
    const r = { id: 1, cliente: 'ANA', cantidad: 1, producto: 'X', codigo: 'E-1', estado: 'listo', monto: 1, url: 'u' };
    it.each([['Salud 1', 'Farmacia Salud Salud 1'], [undefined, 'Farmacia Salud '], ['Ejemplo', 'Farmacia Ejemplo']])('%s', (sala, saludo) => {
        for (const m of [mensajeDeReservaLista, mensajeDeEncargo, mensajeDeEnlaceDePago]) {
            expect(m(r, sala)).toContain(`le saludamos de ${saludo}. `);
        }
    });
});
