// Pago mixto: los abonos al crédito de la venta recién emitida
// (`supabase/functions/_shared/abonoDeVenta.ts`). La caja se simula con un
// `fetch` falso que lleva el saldo del crédito como lo llevaría ella.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { abonarVentaACredito, abonosDelCobro, documentoDelAbono, FORMA_DE_ABONO } from '../../supabase/functions/_shared/abonoDeVenta.ts';

const FACTURA = '415913';
let caja;          // { credito, saldo, total, aparece, rechazar: Set<n> }
let llamadas;

function filaDeLista() {
    return [caja.credito, '2026-12-11', 'MARIA LOPEZ', 'COF', '123', '', String(caja.total),
        String(caja.total - caja.saldo), String(caja.saldo), 'PENDIENTE', `<a href="ver.php?id_factura=${FACTURA}">Ver</a>`];
}

function fetchFalso(url, init = {}) {
    const u = String(url);
    const cuerpo = new URLSearchParams(String(init.body ?? ''));
    llamadas.push({ u, process: cuerpo.get('process'), monto: cuerpo.get('monto'), tipo_doc: cuerpo.get('tipo_doc'), id_factura: cuerpo.get('id_factura') });
    const respuesta = (txt, headers = {}) => Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(txt), headers: new Headers(headers) });
    if (u.includes('login')) return respuesta('', { 'set-cookie': 'PHPSESSID=abc; path=/' });
    if (cuerpo.get('process') === 'set_sucursal') return respuesta('{"success":true}');
    if (cuerpo.get('process') === 'abonar') {
        caja.abonos += 1;
        if (caja.rechazar.has(caja.abonos)) return respuesta('{"typeinfo":"Error","msg":"no"}');
        caja.saldo = Math.round((caja.saldo - Number(cuerpo.get('monto'))) * 100) / 100;
        return respuesta(`{"typeinfo":"Success","id_abono_credito":"${900 + caja.abonos}"}`);
    }
    // El listado de créditos del día.
    return respuesta(JSON.stringify({ data: caja.aparece ? [filaDeLista()] : [] }));
}

// `pendientes`: filas de creditos_abonos_por_reponer que devuelve la lectura.
function adminFalso(pendientes = []) {
    const anotados = [];
    const lectura = () => {
        const q = { then: (ok, mal) => Promise.resolve({ data: pendientes, error: null }).then(ok, mal) };
        for (const m of ['select', 'eq', 'is', 'lt', 'limit']) q[m] = () => q;
        return q;
    };
    return {
        anotados,
        from: () => ({
            insert: (fila) => { anotados.push(fila); return Promise.resolve({ error: null }); },
            select: () => lectura(),
        }),
        rpc: () => Promise.resolve({ error: null }),
    };
}

const base = (admin, abonos) => ({
    sala: 4, erpSucursal: 3, facturaErp: FACTURA, abonos, quien: 'emp-1',
    creds: { username: 'u', password: 'p' }, anotar: () => Promise.resolve(),
});

beforeEach(() => {
    caja = { credito: '1912', saldo: 30, total: 30, aparece: true, rechazar: new Set(), abonos: 0 };
    llamadas = [];
    vi.stubGlobal('fetch', vi.fn(fetchFalso));
    vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('abonarVentaACredito', () => {
    it('no abona lo que el cliente ya pagó en su reserva, y sin poder leerlo no abona', async () => {
        const con = (data, error = null) => ({ ...adminFalso(), rpc: (f) => Promise.resolve(f === 'creditos_pagado_sin_abonar' ? { data, error } : { error: null }) });
        const pagado = [{ credito_erp: '1912', pagado: 12 }];
        const todo = await abonarVentaACredito(con(pagado), base(con(pagado), [{ pago: 'contado', monto: 30 }]));
        expect(todo.abonos[0].ok).toBe(false);
        expect(todo.abonos[0].error).toMatch(/ya pagó 12\.00/);
        const roto = await abonarVentaACredito(con(null, { message: 'x' }), base(con(null), [{ pago: 'contado', monto: 30 }]));
        expect(roto.abonos[0].ok).toBe(false);
        expect(caja.abonos).toBe(0);
        const resto = await abonarVentaACredito(con(pagado), base(con(pagado), [{ pago: 'contado', monto: 18 }]));
        expect(resto.abonos[0].ok).toBe(true);
        expect(caja.abonos).toBe(1);
    });

    it('abona cada forma, en orden, al crédito de ESA factura y anota el saldo que dice la caja', async () => {
        const admin = adminFalso();
        const r = await abonarVentaACredito(admin, base(admin, [
            { pago: 'tarjeta', monto: 8, detalle: { boleta: '55', ultimos4: '1234', autorizacion: 'a1b2' } },
            { pago: 'contado', monto: 22, detalle: { recibido: 25, vuelto: 3 } },
        ]));
        expect(r.credito).toEqual({ id: '1912', total: 30 });
        expect(r.abonos).toEqual([
            { ok: true, monto: 8, pago: 'tarjeta', saldo_despues: 22 },
            { ok: true, monto: 22, pago: 'contado', saldo_despues: 0 },
        ]);
        const abonos = llamadas.filter((l) => l.process === 'abonar');
        // ⚠️ id_factura lleva el ID DEL CRÉDITO, nunca el de la factura.
        expect(abonos.map((l) => l.id_factura)).toEqual(['1912', '1912']);
        expect(abonos.map((l) => [l.tipo_doc, l.monto])).toEqual([['Tarjeta', '8.00'], ['Efectivo', '22.00']]);
        // El efectivo que entra al corte es lo APLICADO (22), no lo entregado (25).
        expect(admin.anotados.map((a) => [a.forma, a.monto, a.saldo_antes, a.saldo_despues]))
            .toEqual([['Tarjeta', 8, 30, 22], ['Efectivo', 22, 22, 0]]);
    });

    it('sin el crédito de esa factura no abona nada ni adivina otro', async () => {
        caja.aparece = false;
        const admin = adminFalso();
        const r = await abonarVentaACredito(admin, base(admin, [{ pago: 'contado', monto: 10 }, { pago: 'tarjeta', monto: 5 }]));
        expect(r.credito).toBeNull();
        expect(r.abonos.every((a) => !a.ok)).toBe(true);
        expect(r.abonos[0].error).toMatch(/todavía no aparece/);
        expect(r.abonos[1].error).toBe('No se intentó.');
        expect(llamadas.some((l) => l.process === 'abonar')).toBe(false);
    });

    it('si la caja rechaza un abono, para ahí: los siguientes no se intentan', async () => {
        caja.rechazar.add(1);
        const admin = adminFalso();
        const r = await abonarVentaACredito(admin, base(admin, [{ pago: 'tarjeta', monto: 8 }, { pago: 'contado', monto: 10 }]));
        expect(r.abonos[0]).toMatchObject({ ok: false, pago: 'tarjeta' });
        expect(r.abonos[1]).toMatchObject({ ok: false, error: 'No se intentó.' });
        expect(llamadas.filter((l) => l.process === 'abonar')).toHaveLength(1);
        expect(admin.anotados).toHaveLength(0);
    });

    it('no abona más que el saldo que dice la caja', async () => {
        caja.saldo = 5;
        const admin = adminFalso();
        const r = await abonarVentaACredito(admin, base(admin, [{ pago: 'contado', monto: 10 }]));
        expect(r.abonos[0].error).toMatch(/debe 5.00/);
        expect(llamadas.some((l) => l.process === 'abonar')).toBe(false);
    });
});

describe('abonarVentaACredito · la bitácora del abono', () => {
    // Revisión (2026-12-21): sin la fila en creditos_abonos_portal el efectivo
    // queda fuera de `cobros_portal_en_efectivo`. Ya no vuelve ok en silencio.
    it('si el registro falla 3 veces, avisa, marca sin_bitacora y anota la falla con la fila', async () => {
        const admin = adminFalso();
        let intentos = 0;
        const rpcs = [];
        admin.from = () => ({
            insert: () => { intentos += 1; return Promise.resolve({ error: { message: 'sin conexión' } }); },
            select: () => ({ then: (ok) => Promise.resolve({ data: [], error: null }).then(ok), eq() { return this; }, is() { return this; }, lt() { return this; }, limit() { return this; } }),
        });
        admin.rpc = (nombre, args) => { rpcs.push({ nombre, args }); return Promise.resolve({ error: null }); };
        vi.useFakeTimers({ toFake: ['setTimeout'] });
        const p = abonarVentaACredito(admin, base(admin, [{ pago: 'contado', monto: 10, detalle: { recibido: 10, vuelto: 0 } }]));
        await vi.runAllTimersAsync();
        const r = await p;
        vi.useRealTimers();
        expect(intentos).toBe(3);
        expect(r.abonos[0]).toMatchObject({ ok: true, monto: 10, sin_bitacora: true });
        expect(r.abonos[0].error).toMatch(/no va a sumar en el corte/);
        const falla = rpcs.find((x) => x.nombre === 'registrar_error_servidor');
        expect(falla.args.p_detalle.fila).toMatchObject({ monto: 10, forma: 'Efectivo', credito_erp: '1912' });
    });
});

describe('documentoDelAbono', () => {
    it('la tarjeta lleva boleta, últimos 4 y autorización; nunca el número entero', () => {
        expect(documentoDelAbono({ pago: 'tarjeta', monto: 5, detalle: { boleta: '55', ultimos4: '1234', autorizacion: 'a1b2' } }))
            .toBe('BOL 55 TARJ 1234 AUT A1B2');
        expect(documentoDelAbono({ pago: 'transferencia', monto: 5, detalle: { banco: 'Agrícola', referencia: '99' } })).toBe('Agrícola REF 99');
        expect(documentoDelAbono({ pago: 'contado', monto: 5 })).toBe('');
    });
    it('el efectivo se abona como «Efectivo», que es lo que suma al corte', () => {
        expect(FORMA_DE_ABONO.contado).toBe('Efectivo');
    });
    it('con un abono corregido por reponer en ese crédito, no abona nada', async () => {
        const admin = adminFalso([{ id: 7 }]);
        const r = await abonarVentaACredito(admin, base(admin, [{ pago: 'contado', monto: 10 }]));
        expect(llamadas.filter((l) => l.process === 'abonar')).toEqual([]);
        expect(r.abonos[0].ok).toBe(false);
        expect(r.abonos[0].error).toMatch(/abono corregido/);
    });
});

describe('abonosDelCobro · un reintento lee los abonos', () => {
    const mixto = [{ pago: 'credito', monto: 5 }, { pago: 'tarjeta', monto: 8 }, { pago: 'contado', monto: 22 }];
    const ahora = Date.parse('2026-12-21T21:00:00Z');
    const cobro = (respuestas, hace) => ({ detalle: { mixto }, respuestas, updated_at: new Date(ahora - hace).toISOString() });

    it('con la lista final, la devuelve tal cual', () => {
        const lista = [{ ok: true, monto: 8 }, { ok: true, monto: 22 }];
        expect(abonosDelCobro(cobro({ abonos: lista }, 999_999), ahora)).toEqual({ abonos: lista });
    });

    it('si la primera corrida sigue viva (cobro tocado hace < 3 min), dice que se están aplicando', () => {
        const r = abonosDelCobro(cobro({ abonos_en_curso: { abonando: 1 } }, 30_000), ahora);
        expect(r.abonos_aplicandose).toBe(true);
        expect(r.abonos_sin_aplicar).toBeUndefined();
        expect(r.abonos[0]).toMatchObject({ ok: true, monto: 8 });
        expect(r.abonos[1]).toMatchObject({ ok: false, en_curso: true, monto: 22 });
        expect(r.abonos[1].error).toMatch(/se están aplicando/);
    });

    it('recién finalizada, antes del primer abono, tampoco dice «no se hizo»', () => {
        const r = abonosDelCobro(cobro({ abonos_en_curso: { abonando: 0 } }, 2_000), ahora);
        expect(r.abonos_aplicandose).toBe(true);
        expect(r.abonos.every((a) => a.en_curso)).toBe(true);
    });

    it('si la corrida murió (sin tocar hace > 3 min): entró, no se sabe, no se hizo', () => {
        const r = abonosDelCobro(cobro({ abonos_en_curso: { abonando: 0 } }, 4 * 60_000), ahora);
        expect(r.abonos_sin_aplicar).toBe(true);
        expect(r.abonos[0].error).toMatch(/No se sabe si este abono entró/);
        expect(r.abonos[1].error).toMatch(/no se hizo/);
        const r2 = abonosDelCobro(cobro({ abonos: { abonando: 1 } }, 4 * 60_000), ahora);
        expect(r2.abonos[0]).toMatchObject({ ok: true, monto: 8 });
        expect(r2.abonos[1].error).toMatch(/No se sabe/);
    });

    it('sin pago mixto, no hay abonos', () => {
        expect(abonosDelCobro({ detalle: {}, respuestas: {} }, ahora)).toEqual({ abonos: null });
    });
});

describe('documentoEnviado — la marca del efectivo (2026-12-21)', () => {
    it('el efectivo sin documento lleva PORTAL V{factura}-{n}', async () => {
        const { documentoEnviado } = await import('../../supabase/functions/_shared/abonoDeVenta.ts');
        expect(documentoEnviado({ pago: 'contado', monto: 5 }, '9001', 2)).toBe('PORTAL V9001-2');
        expect(documentoEnviado({ pago: 'tarjeta', monto: 5, detalle: { boleta: '77' } }, '9001', 1)).toBe('BOL 77');
        expect(documentoEnviado({ pago: 'tarjeta', monto: 5 }, '9001', 1)).toBe('');
    });
});
