import { describe, expect, it } from 'vitest';
import { compraSinCuenta, conDatosDeLaCompra, llevaDelRenglon, nombreDelRenglon, promocionDelRenglon, textoDeEntrega } from '@nucleo/utils/compraSinCuenta';
import { textoDeFaltante } from '@nucleo/utils/reservasDeSala';
import { mensajeDeReservaLista } from '@nucleo/data/reservas';

const DOS_POR_UNO = 'ACETAMINOFEN 500 · CAJA · 2x1: entregar 2 por cada una';

describe('reserva comprada sin cuenta', () => {
    it('sin el campo, la fila queda igual', () => {
        const r = { id: 1, cliente: 'ANA', telefono: '70000000', compra_sin_cuenta: null };
        expect(compraSinCuenta(r)).toBeNull();
        expect(conDatosDeLaCompra(r)).toBe(r);
    });
    it('se llama a quien pagó, no a la ficha', () => {
        const r = conDatosDeLaCompra({ cliente: 'FICHA VIEJA', telefono: '70000000', compra_sin_cuenta: { nombre: 'ANA PAZ', telefono: '79990000', falta_confirmar: true } });
        expect(r).toMatchObject({ cliente: 'ANA PAZ', telefono: '79990000' });
        expect(compraSinCuenta(r).faltaConfirmar).toBe(true);
    });
    it('con un dato vacío se usa el de la ficha', () => {
        expect(conDatosDeLaCompra({ cliente: 'ANA', telefono: '7', compra_sin_cuenta: { nombre: null, telefono: null } })).toMatchObject({ cliente: 'ANA', telefono: '7' });
    });
});

describe('2x1: cuántas se entregan', () => {
    it('una promoción entrega dos, y tres entregan seis', () => {
        expect(textoDeEntrega({ producto: DOS_POR_UNO, cantidad: 1 })).toBe('2x1: entrega 2');
        expect(textoDeEntrega({ producto: DOS_POR_UNO, cantidad: 3 })).toBe('2x1: entrega 6');
        expect(nombreDelRenglon({ producto: DOS_POR_UNO })).toBe('ACETAMINOFEN 500 · CAJA');
    });
    it('manda la columna, y sin ella la nota del nombre', () => {
        expect(textoDeEntrega({ producto: 'GASA', lleva: 2, cantidad: 2 })).toBe('2x1: entrega 4');
        expect(textoDeEntrega({ producto: 'GASA', lleva: 1, cantidad: 2 })).toBe('');
        expect(llevaDelRenglon({ producto: DOS_POR_UNO })).toBe(2);
        expect(llevaDelRenglon({ producto: 'GASA' })).toBe(1);
    });
    it('lo que falta se dice en promociones, que es como lo cuenta la base', () => {
        const x = { producto: DOS_POR_UNO, lleva: 2, estado: 'lista', cantidad: 2, hay_en_sala: 1, faltan_en_sala: 1 };
        expect(textoDeFaltante(x)).toContain('alcanza para 1 de 2 promociones');
    });
    it('un producto que sólo lleva «2x1» en el nombre no es una promoción', () => {
        const x = { producto: 'GASA 2x1 PULGADAS · UNIDAD', cantidad: 4 };
        expect(promocionDelRenglon(x)).toBeNull();
        expect(nombreDelRenglon(x)).toBe(x.producto);
    });
    it('al cliente no se le manda la instrucción de la sucursal', () => {
        const m = mensajeDeReservaLista({ id: 5, cliente: 'ANA', cantidad: 1, producto: DOS_POR_UNO }, 'Salud 1');
        expect(m).toContain('ACETAMINOFEN 500 · CAJA');
        expect(m).not.toContain('entregar');
    });
});
