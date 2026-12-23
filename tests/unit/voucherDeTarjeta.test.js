import { describe, expect, it } from 'vitest';
import { avisosDelVoucher, datosDelVoucher, detalleParaCobrar, faltaElVoucher, sinNumeroDeTarjeta, veredictoDelPos } from '@nucleo/utils/voucherDeTarjeta';
import { firmarLectura, verificarLectura } from '../../supabase/functions/_shared/cobroCredito.ts';
import { PROMPT_TARJETA, PROMPT_VENTA } from '../../supabase/functions/_shared/voucherPrompt.ts';

describe('el número entero de la tarjeta no sale', () => {
    it('corto, junto o en grupos quedan sólo los últimos 4', () => {
        const r = sinNumeroDeTarjeta({ n: ['4111111111111111', '4111 1111 1111 1111', '4111-1111-1111-1111', '378282246310005'], x: { t: 'VISA 4111111111111111 OK' }, num: 4111111111111111 });
        expect(JSON.stringify(r)).not.toMatch(/\d{5,}/);
        expect(r.n[0]).toBe('****1111');
        expect(r.x.t).toBe('VISA ****1111 OK');
    });
    it('el POS, la boleta, la referencia y el 0050 se quedan', () => {
        const n = ['60492001', '005060492', '635616499806', '001551', '020969'];
        expect(sinNumeroDeTarjeta(n)).toEqual(n);
        expect(sinNumeroDeTarjeta(35.65)).toBe(35.65);
    });
});

describe('lo que llena el voucher', () => {
    it('toma los datos y conserva los ceros', () => {
        expect(datosDelVoucher({ numero_boleta: '001551', ultimos4: '************5963', autorizacion: ' 02096a', monto: '35.65' }))
            .toEqual({ boleta: '001551', ultimos4: '5963', autorizacion: '02096A', monto: 35.65 });
        expect(datosDelVoucher({ ultimos4: '421338******0887' }).ultimos4).toBe('0887');
    });
    it('lo que no tiene su forma queda vacío', () => {
        expect(datosDelVoucher({ numero_boleta: 'no', ultimos4: '59', autorizacion: '12', monto: 'x' })).toEqual({ boleta: '', ultimos4: '', autorizacion: '', monto: null });
        expect(datosDelVoucher(null).monto).toBeNull();
    });
});

describe('avisos: dicen, no detienen', () => {
    const l = { veredicto: 'OK', leido: { monto: 13.6 }, pos: { terminal: '50013530', branch_id: 28, sucursal: 'Salud 4' } };
    it('todo bien, nada que decir', () => expect(avisosDelVoucher({ lectura: l, total: 13.6, branchId: 28 })).toEqual([]));
    it('otro monto, otra sucursal o pago rechazado', () => {
        const a = avisosDelVoucher({ lectura: { ...l, leido: { monto: 10, aprobado: false } }, total: 13.6, branchId: 27 }).join(' ');
        expect(a).toMatch('no pasó'); expect(a).toMatch('$10.00'); expect(a).toMatch('es de Salud 4');
    });
    it('no es un voucher: sólo eso', () => expect(avisosDelVoucher({ lectura: { veredicto: 'NO_ES_COMPROBANTE' }, total: 1, branchId: 1 })).toHaveLength(1));
});

it('al cobrar no viaja el archivo ni el estado de la pantalla', () => {
    const d = detalleParaCobrar({ terminal: '1', foto: { archivo: 1 }, manual: true, lectura: { a: 1 } }, 'https://x/f.jpg');
    expect(d).toEqual({ terminal: '1', voucher: { foto: 'https://x/f.jpg', lectura: { a: 1 } } });
    expect(detalleParaCobrar({ terminal: '1', manual: true })).toEqual({ terminal: '1' });
});

it('primero la foto, y siempre se puede escribir a mano', () => {
    expect(faltaElVoucher({})).toBe(true);
    expect(faltaElVoucher({ terminal: '00306603' })).toBe(true); // el único POS ya sale elegido
    expect(faltaElVoucher({ manual: true })).toBe(false);
    expect(faltaElVoucher({ foto: {} })).toBe(false);
});

it('la firma dice el POS, si está confirmado y la sucursal', () => {
    expect(veredictoDelPos({ terminal: '60493001', confirmado: true }, 4)).toBe('POS 60493001 confirmado 4');
    expect(veredictoDelPos(null, 4)).toBe('POS - leido 4');
});

it('el mensaje de la venta pide lo del cobro y conserva lo de la tarjeta', () => {
    for (const x of ['"numero_boleta":', '"ultimos4":', '"autorizacion":', '"numeros_del_papel":', '"aprobado":']) expect(PROMPT_VENTA).toContain(x);
    expect(PROMPT_VENTA).not.toContain('"referencia"');
    expect(PROMPT_TARJETA).toContain('"referencia"');
});

it('la firma de una lectura no sirve para otro POS, otra persona ni otra forma', async () => {
    const pos = { terminal: '60493001', confirmado: true };
    const veredicto = veredictoDelPos(pos, 4);
    const firma = await firmarLectura('secreto', { quien: 'a', forma: 'venta', veredicto, nombreSinReconocer: false });
    const l = { forma: 'venta', veredicto, nombreSinReconocer: false, firma };
    expect((await verificarLectura('secreto', l, 'a', 'venta')).valida).toBe(true);
    expect((await verificarLectura('secreto', l, 'b', 'venta')).valida).toBe(false);
    expect((await verificarLectura('secreto', { ...l, veredicto: veredictoDelPos({ ...pos, terminal: '60495001' }, 4) }, 'a', 'venta')).valida).toBe(false);
    expect((await verificarLectura('secreto', l, 'a', 'transferencia')).valida).toBe(false);
});
