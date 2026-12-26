import { describe, expect, it } from 'vitest';
import {
    algunaSeResolvio, avanceDeMetaDelDia, conMayuscula, cuentaDelCajon, lineasDelDia, netoDelTramo, tituloDeCorreccion,
} from '@nucleo/utils/cajaDelDia';
import { filtrarCortes } from '@nucleo/utils/cortesDiagnostico';
import { laMasVieja } from '@nucleo/utils/bolsasTexto';

describe('cuentaDelCajon', () => {
    const ventas = [
        { tipo_pago: 'tarjeta', documentos: 2, total: 30 },
        { tipo_pago: 'efectivo', documentos: 5, total: 70 },
    ];
    it('ordena las formas por monto y suma ventas y documentos', () => {
        const c = cuentaDelCajon({ estado: null, ventas });
        expect(c.formas.map((f) => f.tipo)).toEqual(['efectivo', 'tarjeta']);
        expect(c.total).toBe(100);
        expect(c.docs).toBe(7);
    });
    it('el efectivo sale de las piezas del servidor, no de las ventas', () => {
        const estado = { efectivo: 118.75, apertura: 20, efectivo_piezas: { ventas_efectivo: 97.75, entradas: 1, vales: 0, en_bolsas: 0 } };
        const c = cuentaDelCajon({ estado, ventas });
        expect(c.puedeSumar).toBe(true);
        expect(c.efectivoVendido).toBe(97.75);
        expect(c.enCaja).toBe(118.75);
        expect(c.entradas).toBe(1);
    });
    it('sin piezas no afirma total y cae a la venta en efectivo', () => {
        const c = cuentaDelCajon({ estado: { efectivo: 50 }, ventas });
        expect(c.puedeSumar).toBe(false);
        expect(c.efectivoVendido).toBe(70);
    });
});

describe('lineasDelDia', () => {
    const lineas = lineasDelDia({
        movimientos: [{ id: 1, tipo: 'ENTRADA', monto: 10, registrado_at: '2026-10-06T10:00:00Z', concepto: 'Ingreso' }],
        deBolsas: [{ id: 2, monto: -5, registrado_at: '2026-10-06T11:00:00Z', tipo: 'REMESA', montoDeHoy: 5 }],
        cobros: [
            { id: 3, monto: 7, forma: 'Efectivo', created_at: '2026-10-06T12:00:00Z', cliente: 'Ana', credito_erp: 9, saldo_despues: 0 },
            { id: 4, monto: 8, forma: 'Tarjeta', created_at: '2026-10-06T09:00:00Z', cliente: 'Luis', credito_erp: 10, saldo_despues: 3 },
        ],
        etiquetaDe: (c) => (c === 'REMESA' ? 'Remesa' : c),
    });
    it('junta las tres fuentes, la más reciente arriba', () => {
        expect(lineas.map((l) => l.clave)).toEqual(['cobro-3', 'bolsa-2', 'caja-1', 'cobro-4']);
    });
    it('el cobro con otra forma no entra al cajón ni al neto', () => {
        expect(lineas.find((l) => l.clave === 'cobro-4').sinEfectivo).toBe(true);
        // +7 (cobro en efectivo) − 5 (bolsa) + 10 (ingreso); el de tarjeta no cuenta
        expect(netoDelTramo(lineas)).toBe(12);
    });
    it('la bolsa lleva su etiqueta del catálogo', () => {
        expect(lineas.find((l) => l.clave === 'bolsa-2').titulo).toBe('Remesa');
    });
    it('el pago de una reserva dice cuál es y qué productos cubre', () => {
        const [l] = lineasDelDia({
            movimientos: [], deBolsas: [], etiquetaDe: (c) => c,
            cobros: [{ id: 5, monto: 7.3, forma: 'Recibo', documento: 'P-AZ89RK', detalle: '1 A · 1 B', created_at: '2026-12-26T14:09:00Z', cliente: 'Ana', credito_erp: 9, saldo_antes: 7.3, saldo_despues: 0 }],
        });
        expect(l.sinEfectivo).toBe(true);
        expect(l.detalle).toContain('reserva P-AZ89RK');
        expect(l.datos).toContainEqual(['Reserva', 'P-AZ89RK']);
        expect(l.datos).toContainEqual(['Productos', '1 A · 1 B']);
    });
});

describe('tituloDeCorreccion y conMayuscula', () => {
    it('dice los tres estados', () => {
        expect(tituloDeCorreccion({ estado: 'PENDING', que: 'ANULAR' })).toBe('Se pidió anularlo');
        expect(tituloDeCorreccion({ estado: 'APPROVED', que: 'MONTO', monto_antes: 5 })).toContain('antes decía $5.00');
        expect(tituloDeCorreccion({ estado: 'REJECTED', que: 'ANULAR' })).toContain('se rechazó');
    });
    it('pone mayúscula y deja guion al vacío', () => {
        expect(conMayuscula('efectivo')).toBe('Efectivo');
        expect(conMayuscula('')).toBe('—');
    });
});

describe('avanceDeMetaDelDia', () => {
    it('reparte la meta del mes entre sus días', () => {
        expect(avanceDeMetaDelDia({ monto_meta: 3000, dias_mes: 30, venta_hoy: 50 })).toEqual({ meta: 100, vendido: 50, pct: 50 });
    });
    it('una meta que no se pudo leer no es un cero', () => {
        expect(avanceDeMetaDelDia(null)).toBeNull();
        expect(avanceDeMetaDelDia({ monto_meta: 0, dias_mes: 30, venta_hoy: 5 })).toBeNull();
    });
});

describe('filtrarCortes', () => {
    const cortes = [
        { id: 1, tipo: 'C', estado: 'PENDIENTE', tramo: 0, branch_id: 2, hizo: { name: 'Ana Pérez' } },
        { id: 2, tipo: 'C', estado: 'CONFIRMADO', tramo: -3, branch_id: 4 },
        { id: 3, tipo: 'Z', estado: 'PENDIENTE', tramo: null, branch_id: 2 },
    ];
    it('la Z no entra con un filtro de estado puesto', () => {
        expect(filtrarCortes(cortes, { estado: 'PENDIENTE' }).map((c) => c.id)).toEqual([1]);
        expect(filtrarCortes(cortes).map((c) => c.id)).toEqual([1, 2, 3]);
    });
    it('filtra por diferencia, sala y por quien cortó', () => {
        expect(filtrarCortes(cortes, { diferencia: 'falta' }).map((c) => c.id)).toEqual([2]);
        expect(filtrarCortes(cortes, { sala: '2' }).map((c) => c.id)).toEqual([1, 3]);
        expect(filtrarCortes(cortes, { busqueda: 'ana' }).map((c) => c.id)).toEqual([1]);
    });
});

describe('laMasVieja', () => {
    it('elige la de fecha más antigua y cuenta sus días', () => {
        const r = laMasVieja([{ id: 1, fecha: '2026-10-04' }, { id: 2, fecha: '2026-10-01' }], '2026-10-06');
        expect(r.bolsa.id).toBe(2);
        expect(r.dias).toBe(5);
    });
    it('sin pendientes no hay ninguna', () => {
        expect(laMasVieja([], '2026-10-06')).toEqual({ bolsa: null, dias: 0 });
    });
});

describe('lineasDelDia · lo que no llegó a la caja (Salud 3, 23-oct)', () => {
    const movs = [
        { id: 5287, tipo: 'ENTRADA', monto: 1, registrado_at: '2026-10-23T20:10:00Z', concepto: 'Aplicacion', erp_movimiento_id: null },
        { id: 5317, tipo: 'ENTRADA', monto: 1, registrado_at: '2026-10-23T23:26:00Z', concepto: 'Aplicacion', erp_movimiento_id: 49410 },
        { id: 1, tipo: 'ENTRADA', monto: 5, registrado_at: '2026-10-23T12:00:00Z', concepto: 'Con tarjeta', forma_pago: 'TARJETA' },
        { id: 2, tipo: 'ENTRADA', monto: 3, registrado_at: '2026-10-23T13:00:00Z', concepto: 'Anulado', anulado_at: '2026-10-23T14:00:00Z' },
    ];
    const porId = Object.fromEntries(lineasDelDia({ movimientos: movs, deBolsas: [], cobros: [] })
        .map((l) => [l.movimiento?.id, l]));
    it('marca el efectivo vivo sin número, y sólo ése', () => {
        expect(porId[5287].sinCaja).toBe(true);
        expect(porId[5317].sinCaja).toBe(false);
    });
    it('lo que no es efectivo no va a la caja a propósito: no es «no llegó»', () => {
        expect(porId[1].sinCaja).toBe(false);
    });
    it('lo anulado ya no cuenta', () => {
        expect(porId[2].sinCaja).toBe(false);
    });
});

describe('algunaSeResolvio', () => {
    const filas = [{ movimiento: '23', estado: 'sin_confirmar' }, { movimiento: 24, estado: 'dia_cerrado' }];
    it('el mismo número como texto o como número es el mismo', () => expect(algunaSeResolvio([23], filas)).toBe(false));
    it('la que ya no está, o pasó a día cerrado, cuenta como resuelta', () => {
        expect(algunaSeResolvio([23, 99], filas)).toBe(true);
        expect(algunaSeResolvio([24], filas)).toBe(true);
    });
});
