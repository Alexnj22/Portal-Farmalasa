import { describe, expect, it, vi } from 'vitest';
import {
    cambiosAlCobrar, cobrarLoQueSeVe, conSusPuntos, contenidoGuardado, contenidoVisto, esConvenioSinCopago, mismoContenido, mixtoDelConvenio,
    notaLibre, pagoAlGuardar, porQueNoSeGuarda, preciosCambiados,
} from '@nucleo/utils/cobrarLoQueSeVe.js';
import { armarVenta } from '@nucleo/utils/preventa.js';
import { lineasDeVenta, lineasParaEnviar } from '@nucleo/utils/preventaDirecta.js';
import { problemaDelMixto, repartirMixto } from '@nucleo/utils/cobroDeCaja.js';

const PRECIO = { 1: 2.5, 2: 4, 3: 10 };
const filasDe = (lineas) => lineas.map((l) => ({ producto_id: l.producto_id, factor: l.factor, nombre: `P${l.producto_id}`, precio: PRECIO[l.producto_id], cantidad: l.cantidad }));

/** La venta como la guarda el servidor: por `armarVenta`, la de verdad. */
function guardar(lineas, mas = {}) {
    const v = armarVenta({
        codigo: 'V-000117', tipo: 'directa', documento: mas.documento ?? 'consumidor_final', pago: 'contado', puntos: mas.puntos ?? 0,
        descuento_puntos: (mas.puntos ?? 0) / 100, nota: mas.nota ?? '', cliente: mas.cliente === null ? null : { erp_id: '4355', name: 'ANA LOPEZ' },
        vendedor: { code: '143', role_id: 30 },
        renglones: lineas.map((l) => ({ producto_id: l.producto_id, nombre: `P${l.producto_id}`, cantidad: l.cantidad, factor: l.factor ?? 1,
            precio_unitario: PRECIO[l.producto_id], id_presentacion: 7, lista_autorizada: l.lista ?? null })),
    });
    for (const r of v.renglones) { const l = lineas.find((x) => x.producto_id === r.producto_id); if (l?.lote) r.lote = l.lote; }
    return { id: 117, estado: 'viva', cobrada_at: null, customer_id: mas.cliente === null ? null : 50, total: v.total, venta: v };
}
const enPantalla = (p) => ({ lineas: lineasDeVenta(p.venta), cliente: p.customer_id ? { id: p.customer_id } : null,
    documento: p.venta.documento, puntos: p.venta.puntos ? String(p.venta.puntos) : '', asegurado: p.venta.asegurado ?? null });

/** Una caja de mentira: guarda una preventa y la cobra UNA vez. */
function caja(inicial, { fallas = {} } = {}) {
    const c = { p: structuredClone(inicial), ventas: [], corregidas: 0 };
    c.leer = vi.fn(async () => { if (fallas.leer) throw new Error('red'); return structuredClone(c.p); });
    c.corregirCon = (venta) => vi.fn(async () => {
        if (fallas.guardarNiega) return { ok: false, error: fallas.guardarNiega };
        if (c.p.cobrada_at) return { ok: false, error: 'Esa preventa ya se cobró: no se puede corregir.' };
        c.corregidas += 1;
        c.p = { ...c.p, ...guardar(lineasParaEnviar(venta.lineas).map((l) => ({ ...l, lista: l.lista })), { puntos: Number(venta.puntos) || 0, documento: venta.documento, cliente: venta.cliente ? undefined : null }),
            customer_id: venta.cliente?.id ?? null };
        return fallas.guardarSeCorta ? { ok: false, sinSaber: true, error: 'x' } : { ok: true };
    });
    c.revisar = vi.fn(async () => (fallas.revisar ? { ok: false, error: 'caja caída' } : { ok: true, totales: { total: fallas.total ?? c.p.total } }));
    c.cobrarCon = (visto) => vi.fn(async () => {
        if (c.p.cobrada_at) return { ok: true, ya_cobrada: true, total: c.p.total };
        if (!mismoContenido(contenidoGuardado(c.p), visto)) return { ok: false, error: 'no es igual' };
        c.ventas.push(structuredClone(c.p.venta));
        c.p.cobrada_at = 'ya';
        return { ok: true, total: c.p.total };
    });
    return c;
}
const totalDe = (venta) => Math.round(venta.lineas.reduce((s, l) => s + PRECIO[l.producto_id] * l.cantidad, 0) * 100 - (Number(venta.puntos) || 0)) / 100;
const tocarCobrar = (c, original, venta, mas = {}) => {
    const visto = contenidoVisto(venta);
    return cobrarLoQueSeVe({ original, visto, filas: filasDe(venta.lineas), totalVisto: totalDe(venta), revisada: false,
        leer: c.leer, guardar: c.corregirCon(venta), revisar: c.revisar, cobrar: c.cobrarCon(visto), ...mas });
};
const UNO = [{ producto_id: 1, factor: 1, cantidad: 2 }];

describe('se cobra lo que se ve', () => {
    it('sin cambios: no corrige y cobra una vez', async () => {
        const p = guardar(UNO), c = caja(p);
        const s = await tocarCobrar(c, p, enPantalla(p), { revisada: true });
        expect(s.paso).toBe('cobro');
        expect([c.corregidas, c.ventas.length, c.revisar.mock.calls.length]).toEqual([0, 1, 0]);
    });
    it('un producto agregado al cobrar sale en la factura', async () => {
        const p = guardar(UNO), c = caja(p), v = enPantalla(p);
        v.lineas.push({ producto_id: 2, nombre: 'P2', factor: 1, cantidad: 3, lista: null });
        const s = await tocarCobrar(c, p, v);
        expect(s.r).toMatchObject({ ok: true, total: 17 });
        expect(c.ventas[0].renglones.map((r) => [r.producto_id, r.cantidad])).toEqual([[1, 2], [2, 3]]);
    });
    it.each([
        ['cantidad', (v) => { v.lineas[0].cantidad = '5'; }],
        ['cliente', (v) => { v.cliente = { id: 99 }; }],
        ['comprobante', (v) => { v.documento = 'credito_fiscal'; }],
        ['puntos', (v) => { v.puntos = '100'; }],
        ['lote', (v) => { v.lineas[0].lote = { lote: 'A1', vence: '2027-05-01' }; }],
        ['precio autorizado', (v) => { v.lineas[0].lista = 'mayoreo'; }],
    ])('cambiar %s guarda antes de cobrar', async (_, cambia) => {
        const p = guardar(UNO), c = caja(p), v = enPantalla(p);
        cambia(v);
        const s = await tocarCobrar(c, p, v);
        expect(s.paso).toBe('cobro');
        expect(s.r.ok).toBe(true);
        expect(c.corregidas).toBe(1);
        expect(mismoContenido(contenidoGuardado({ ...c.p, venta: c.ventas[0] }), contenidoVisto(v))).toBe(true);
    });
    it('un precio que cambió desde que se envió también se guarda', async () => {
        const p = guardar(UNO); p.venta.renglones[0].precio = 2; p.total = 4;
        const c = caja(p);
        const s = await tocarCobrar(c, p, enPantalla(p));
        expect([s.r.total, c.corregidas]).toEqual([5, 1]);
    });
});

describe('si no se pudo guardar, no se cobra', () => {
    const conMas = (p) => { const v = enPantalla(p); v.lineas[0].cantidad = 9; return v; };
    it('la base dice que no', async () => {
        const p = guardar(UNO), c = caja(p, { fallas: { guardarNiega: 'Hay 3 unidades y se piden 9.' } });
        const s = await tocarCobrar(c, p, conMas(p));
        expect(s.paso).toBe('no_se_cobro');
        expect(s.motivo).toContain('Hay 3 unidades');
        expect(c.ventas).toHaveLength(0);
    });
    it('sin permiso ni siquiera intenta guardar', async () => {
        const p = guardar(UNO), c = caja(p);
        const s = await tocarCobrar(c, p, conMas(p), { noSeGuarda: 'No tienes permiso.' });
        expect(s).toMatchObject({ paso: 'no_se_cobro', motivo: 'No tienes permiso.' });
        expect([c.corregidas, c.ventas.length]).toEqual([0, 0]);
    });
    it('se corta la red al guardar: no cobra, y el segundo toque cobra lo nuevo sin guardar dos veces', async () => {
        const fallas = { guardarSeCorta: true };
        const p = guardar(UNO), c = caja(p, { fallas }), v = conMas(p);
        expect((await tocarCobrar(c, p, v)).paso).toBe('no_se_cobro');
        expect(c.ventas).toHaveLength(0);
        fallas.guardarSeCorta = false;
        const s = await tocarCobrar(c, p, v);
        expect(s.r.total).toBe(22.5);
        expect([c.corregidas, c.ventas.length]).toEqual([1, 1]);
    });
    it('no se pudo leer la preventa', async () => {
        const p = guardar(UNO), c = caja(p, { fallas: { leer: true } });
        expect((await tocarCobrar(c, p, enPantalla(p))).paso).toBe('no_se_cobro');
        expect(c.ventas).toHaveLength(0);
    });
    it('guardada, pero la caja no da el total', async () => {
        const p = guardar(UNO), c = caja(p, { fallas: { revisar: true } });
        expect((await tocarCobrar(c, p, conMas(p))).paso).toBe('no_se_cobro');
        expect(c.ventas).toHaveLength(0);
    });
    it('la caja da otro total: se muestra y no se cobra', async () => {
        const p = guardar(UNO), c = caja(p, { fallas: { total: 22.51 } });
        expect(await tocarCobrar(c, p, conMas(p))).toMatchObject({ paso: 'total_cambio', total: 22.51 });
        expect(c.ventas).toHaveLength(0);
    });
    it('guardó otra cosa: no cobra y recarga', async () => {
        const p = guardar(UNO), c = caja(p);
        const s = await tocarCobrar(c, p, conMas(p), { guardar: async () => ({ ok: true }) });
        expect(s).toMatchObject({ paso: 'no_se_cobro', recargar: true });
        expect(c.ventas).toHaveLength(0);
    });
});

describe('otra computadora', () => {
    it('la cambió: no se pisa ni se cobra', async () => {
        const p = guardar(UNO), c = caja(guardar([{ producto_id: 3, factor: 1, cantidad: 1 }]));
        const s = await tocarCobrar(c, p, enPantalla(p));
        expect(s).toMatchObject({ paso: 'no_se_cobro', recargar: true });
        expect([c.corregidas, c.ventas.length]).toEqual([0, 0]);
    });
    it('ya la cobró y aquí había cambios: no se cobra otra vez', async () => {
        const p = guardar(UNO), c = caja({ ...p, cobrada_at: 'ya' }), v = enPantalla(p);
        v.lineas[0].cantidad = 9;
        const s = await tocarCobrar(c, p, v);
        expect(s.motivo).toContain('ya se cobró');
        expect([c.corregidas, c.ventas.length]).toEqual([0, 0]);
    });
    it('ya cobrada tal como se ve (la respuesta se perdió): el servidor contesta que ya estaba', async () => {
        const p = guardar(UNO), c = caja({ ...p, cobrada_at: 'ya' });
        const s = await tocarCobrar(c, p, enPantalla(p));
        expect(s.r.ya_cobrada).toBe(true);
        expect(c.ventas).toHaveLength(0);
    });
    it.each(['enviando', 'descartada', 'sin_enlace'])('%s: no se cobra', async (estado) => {
        const p = guardar(UNO), c = caja({ ...p, estado });
        expect((await tocarCobrar(c, p, enPantalla(p))).paso).toBe('no_se_cobro');
        expect(c.ventas).toHaveLength(0);
    });
});

describe('piezas', () => {
    it('la viñeta que puso la base no es un cambio; el orden tampoco', () => {
        const p = guardar([...UNO, { producto_id: 2, factor: 1, cantidad: 1 }]), v = enPantalla(p);
        v.lineas = v.lineas.map((l) => ({ ...l, presentacion: null })).reverse();
        expect(mismoContenido(contenidoGuardado(p), contenidoVisto(v))).toBe(true);
        expect(cambiosAlCobrar(p, v, filasDe(v.lineas))).toEqual([]);
    });
    it('dice qué cambió', () => {
        const p = guardar([...UNO, { producto_id: 2, factor: 1, cantidad: 1 }]), v = enPantalla(p);
        v.lineas = [{ ...v.lineas[0], cantidad: 3 }, { producto_id: 3, nombre: 'P3', factor: 1, cantidad: 1, lista: null }];
        expect(cambiosAlCobrar(p, v, filasDe(v.lineas))).toEqual(['P1: de 2 a 3.', 'Se agregó P3 (1).', 'Se quitó P2.']);
        expect(preciosCambiados(p, [{ producto_id: 1, factor: 1, nombre: 'P1', precio: 3 }])).toHaveLength(1);
    });
    it('la nota vuelve sin lo que agrega el portal', () => {
        const n = 'Mapfre G123 Ana Lopez';
        expect(notaLibre(guardar(UNO, { nota: n }))).toBe('MAPFRE G123 ANA LOPEZ');
        expect(notaLibre(guardar(UNO, { nota: 'x', documento: 'credito_fiscal' }))).toBe('X');
        expect(notaLibre(guardar(UNO))).toBe('');
    });
    it('por qué no se guarda', () => {
        const p = guardar(UNO), v = enPantalla(p), si = { guardada: p, puedeVender: true, puedeAutorizar: false };
        expect(porQueNoSeGuarda({ ...si, venta: v })).toBe(null);
        expect(porQueNoSeGuarda({ ...si, venta: v, puedeVender: false })).toContain('permiso');
        expect(porQueNoSeGuarda({ ...si, venta: { ...v, lineas: [{ ...v.lineas[0], lista: 'vip' }] } })).toContain('autorizado');
        const saldo = guardar(UNO, { nota: 'Saldo R-000203 $5.00: facturar total' });
        expect(porQueNoSeGuarda({ ...si, guardada: saldo, venta: { ...v, cliente: { id: 9 } } })).toContain('saldo a favor');
        expect(porQueNoSeGuarda({ ...si, guardada: saldo, venta: v })).toBe(null);
        expect(esConvenioSinCopago(guardar(UNO, { nota: 'Presente esta factura a Mapfre para su descuento.' }))).toBe(true);
    });
    it('el total no baja del saldo a favor apartado', () => {
        const saldo = guardar(UNO, { nota: 'Saldo R-000203 $5.00: facturar total' });
        const si = { guardada: saldo, venta: enPantalla(saldo), puedeVender: true, puedeAutorizar: false };
        expect(porQueNoSeGuarda({ ...si, total: 5 })).toBe(null);
        expect(porQueNoSeGuarda({ ...si, total: 4.99 })).toContain('$5.00');
        expect(porQueNoSeGuarda({ ...si, guardada: guardar(UNO), total: 1 })).toBe(null);
    });
    it('un saldo de $1,000 o más se lee entero, con coma o sin ella', () => {
        for (const monto of ['$1,234.00', '$1234.00']) {
            const saldo = guardar(UNO, { nota: `Saldo R-000203 ${monto}: facturar total` });
            const si = { guardada: saldo, venta: enPantalla(saldo), puedeVender: true, puedeAutorizar: false };
            expect(porQueNoSeGuarda({ ...si, total: 500 }), monto).toContain('$1,234.00');
            expect(porQueNoSeGuarda({ ...si, total: 1234 }), monto).toBe(null);
        }
    });
    it('la forma de pago con que se guarda', () => {
        expect(pagoAlGuardar({ pago: 'mixto', guardado: 'credito', hayCliente: true })).toBe('credito');
        expect(pagoAlGuardar({ pago: 'mixto', guardado: 'credito', hayCliente: false })).toBe('contado');
        expect(pagoAlGuardar({ pago: 'tarjeta', guardado: 'contado' })).toBe('tarjeta');
        expect(pagoAlGuardar({ pago: 'mixto', guardado: 'contado', conConvenio: true })).toBe('credito');
    });
    it('los puntos de la propia preventa cuentan como disponibles', () => {
        const info = { id: 50, puntos: { saldo: 500, comprometidos: 500, disponibles: 0 } };
        expect(conSusPuntos(info, { cliente: 50, puntos: 500 }).puntos.disponibles).toBe(500);
        expect(conSusPuntos(info, { cliente: 51, puntos: 500 })).toBe(info);
    });
    it('mixto: si cambia el total hay que repartir otra vez; el vuelto sale del nuevo', () => {
        const tarjeta = { pago: 'tarjeta', monto: '8', detalle: { terminal: 'T', boleta: '1', ultimos4: '1234', autorizacion: 'AB12' } };
        const partes = [{ pago: 'contado', monto: '10' }, tarjeta];
        expect(problemaDelMixto({ partes, total: 18 })).toBe(null);
        expect(problemaDelMixto({ partes, total: 22 })).toBe('Lo pagado no llega al total.');
        expect(repartirMixto(partes, 15).vuelto).toBe(3);
    });
    it('convenio con tope: cambia el monto de la persona y conserva su forma, con voucher nuevo', () => {
        expect(mixtoDelConvenio([{ pago: 'credito', monto: '' }, { pago: 'tarjeta', monto: '3.00', detalle: { boleta: '1' } }], 5))
            .toEqual([{ pago: 'credito', monto: '' }, { pago: 'tarjeta', monto: '5.00', detalle: {} }]);
        expect(mixtoDelConvenio([], 5)[1]).toEqual({ pago: 'contado', monto: '5.00', detalle: {} });
    });
});

describe('la caja tiene otra versión de la venta', () => {
    it('la revisión lo dice: no cobra; al volver a tocar la guarda como se ve y cobra', async () => {
        const p = guardar(UNO), c = caja(p), venta = enPantalla(p);
        let distinta = 'otro cliente';
        const revisar = async () => ({ ok: true, totales: { total: 5 }, caja_distinta: distinta });
        const a = await tocarCobrar(c, p, venta, { revisar });
        expect(a.paso).toBe('no_se_cobro');
        expect(a.motivo).toContain('otro cliente');
        expect(c.ventas).toHaveLength(0);
        distinta = null;
        const b = await tocarCobrar(c, p, venta, { revisar, cajaDistinta: Boolean(a.revision.caja_distinta), revisada: false });
        expect(b.paso).toBe('cobro');
        expect(c.corregidas).toBe(1);
        expect(c.ventas).toHaveLength(1);
    });
    it('si quien cobra no puede guardar, no cobra y lo dice', async () => {
        const p = guardar(UNO), c = caja(p);
        const r = await tocarCobrar(c, p, enPantalla(p), { cajaDistinta: true, noSeGuarda: 'No tienes permiso.' });
        expect(r).toMatchObject({ paso: 'no_se_cobro', motivo: 'No tienes permiso.' });
        expect(c.ventas).toHaveLength(0);
    });
});
