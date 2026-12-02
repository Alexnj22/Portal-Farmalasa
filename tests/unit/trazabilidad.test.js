import { describe, it, expect } from 'vitest';
import { writeFileSync } from 'node:fs';
import {
    leerRenglonDeFactura, renglonesDeFactura, buscarRenglon, diasDeBitacora,
    horarioDeLectura, armarInforme, nitConGuiones, nrcConGuion,
} from '@nucleo/utils/trazabilidad';
import { htmlDelInforme } from '@nucleo/utils/trazabilidadPapel';

const HORARIO_BODEGA = {
    0: { isOpen: false, start: '', end: '' },
    1: { isOpen: true, start: '08:00', end: '17:00' }, 2: { isOpen: true, start: '08:00', end: '17:00' },
    3: { isOpen: true, start: '08:00', end: '17:00' }, 4: { isOpen: true, start: '08:00', end: '17:00' },
    5: { isOpen: true, start: '08:00', end: '17:00' }, 6: { isOpen: true, start: '08:00', end: '12:00' },
};
const FRANJAS = [
    { clave: 'm', label: 'Mañana', desde: '08:00', hasta: '10:00' },
    { clave: 't', label: 'Tarde', desde: '15:00', hasta: '17:00' },
];
const lectura = (fecha, franja, temperatura, extra = {}) => ({
    fecha, franja, temperatura, humedad: 55, fuera_de_rango: false, tarde: false,
    registrado_at: `${fecha}T${franja === 'm' ? '15' : '22'}:00:00+00:00`, por: 'ANA LOPEZ', ...extra,
});

describe('leer la factura del proveedor', () => {
    it('la descripción va al FINAL de los campos', () => {
        const r = leerRenglonDeFactura('false|1.00|02023|12/04/2028|18.00| | | |Frenaler forte 60ml x 1 fco jbe');
        expect(r).toEqual({
            cantidad: 1, lotes: ['02023'], vences: ['2028-04-12'], descuentoPct: 18,
            descripcion: 'Frenaler forte 60ml x 1 fco jbe',
        });
    });

    it('un renglón con dos lotes', () => {
        const r = leerRenglonDeFactura('false|1.00\n1.00|2201396\n2202326|29/02/2028\n29/02/2028|10.00| | | |Warmi x 90 cap');
        expect(r.cantidad).toBe(2);
        expect(r.lotes).toEqual(['2201396', '2202326']);
    });

    it('encuentra el renglón por lote sin tomar el lote del vecino', () => {
        const items = '004-001-239 false|1.00|M12138|16/10/2028|10.00| | | |Corentel 10mg x 30 comp rec | 004-002-063 false|1.00|02023|12/04/2028|18.00| | | |Frenaler forte 60ml x 1 fco jbe | 004-002-525 false|1.00|24931|30/04/2028|10.00| | | |Eukene 40mg x 30 comp rec';
        expect(renglonesDeFactura(items).map((r) => r.codigo)).toEqual(['004-001-239', '004-002-063', '004-002-525']);
        const r = buscarRenglon(items, { lote: '24931' });
        expect(r.codigo).toBe('004-002-525');
        expect(r.descripcion).toBe('Eukene 40mg x 30 comp rec');
        expect(buscarRenglon(items, { codigo: '004-002-063' }).lotes).toEqual(['02023']);
    });

    it('NIT y NRC con guiones', () => {
        expect(nitConGuiones('06142505071078')).toBe('0614-250507-107-8');
        expect(nrcConGuion('1802273')).toBe('180227-3');
    });
});

describe('el día a día de la bitácora', () => {
    const area = { franjas: FRANJAS, dias_semana: [1, 2, 3, 4, 5, 6], temp_max: 30, lecturas: [] };

    it('domingo, feriado y sábado por la tarde no son faltas; un día hábil sin lectura sí', () => {
        // 2026-10-31 sáb · 11-01 dom · 11-02 lun feriado · 11-03 mar
        const a = { ...area, lecturas: [lectura('2026-10-31', 'm', 25), lectura('2026-11-03', 'm', 26)] };
        const { filas, resumen } = diasDeBitacora(a, {
            desde: '2026-10-31', hoy: '2026-11-03', horario: HORARIO_BODEGA,
            feriados: [{ fecha: '2026-11-02', nombre: 'Día de los Difuntos' }],
        });
        expect(resumen.faltas).toEqual([{ dia: '2026-11-03', franja: 'Tarde' }]);
        expect(filas.map((f) => f.texto || f.franja)).toEqual([
            'Mañana', 'Domingo: la sucursal no abre', 'Feriado (Día de los Difuntos)', 'Mañana', 'Tarde: sin lectura registrada',
        ]);
    });

    it('la franja de hoy que todavía no termina queda pendiente, no falta', () => {
        const { filas, resumen } = diasDeBitacora(area, { desde: '2026-12-02', hoy: '2026-12-02', minutoActual: 11 * 60, horario: HORARIO_BODEGA });
        expect(resumen.faltas).toEqual([{ dia: '2026-12-02', franja: 'Mañana' }]);
        expect(filas[1].texto).toBe('Tarde: pendiente a la hora de emitir este informe');
    });

    it('la lectura anotada al día siguiente lleva la fecha y la marca', () => {
        const a = { ...area, lecturas: [lectura('2026-11-26', 't', 26.1, { tarde: true, registrado_at: '2026-11-27T15:26:22+00:00' })] };
        const { filas } = diasDeBitacora(a, { desde: '2026-11-26', hoy: '2026-11-26', horario: HORARIO_BODEGA });
        const l = filas.find((f) => f.tipo === 'lectura');
        expect(l.tarde).toBe(true);
        expect(l.hora.startsWith('27/11 9:26')).toBe(true);
    });

    it('el horario de lectura dice los días cerrados y los parciales', () => {
        expect(horarioDeLectura(area, HORARIO_BODEGA)).toMatch(/sábado sólo mañana; domingo cerrado/);
    });
});

const ERRONEO = {
    tipo: 'erroneo', hoy: '2026-12-02', desde: '2026-11-24',
    producto: { id: 5307, nombre: 'PRODUCTO ERRONEO DE PROVEEDOR' },
    recepcion: { fecha: '2026-11-24', proveedor: 'LETERAGO S.A. DE C.V.', documento_tipo: 'CCF' },
    sucursal: { id: 30, nombre: 'Bodega', direccion: 'Bodega, Carr. a Chalatenango', horario: HORARIO_BODEGA },
    documento: {
        tipo_dte: '03', numero_control: 'DTE-03-M001P001-000000000014521', codigo_generacion: 'DEC53049-9CE4',
        sello: '20266C80346026894AD0900766892FFC6105PCEY', fecha_emision: '2026-11-24', recibido_at: '2026-11-24T20:41:02+00:00',
        emisor_nombre: 'LETERAGO, S.A. DE C.V.', emisor_nit: '06142505071078', emisor_nrc: '1802273', total: 1851.21, iva: 211.1, items_text: null,
    },
    carga: { por: 'CENDY YANETH QUINTANILLA', creada_at: '2026-11-25T21:40:52+00:00', renglones: 27, renglon: null },
    erroneo: {
        descripcion: 'false|1.00|02023|12/04/2028|18.00| | | |Frenaler forte 60ml x 1 fco jbe', codigo_proveedor: '004-002-063',
        unidades: 1, costo_unitario: 13.48, estado: 'en_vencidos', motivo: null, marcado_at: '2026-11-25T21:41:06+00:00',
        marcado_por: 'CENDY YANETH QUINTANILLA', en_vencidos_at: '2026-11-25T21:41:08+00:00', traslado: '69460', nota_credito: null,
    },
    repartos: [], traslados: [{ fecha: '2026-11-25', traslado: 69460, destino: 'Bodega', cantidad: 1, presentacion: 'UNIDAD', unidad: 1 }],
    ventas: [], existencia: [], feriados: [],
    areas: [{
        id: 11, nombre: 'Bodega', tipo: 'bodega', franjas: FRANJAS, dias_semana: [1, 2, 3, 4, 5, 6], temp_max: 30, mide_humedad: true,
        instrumento: 'Termómetro digital',
        lecturas: [lectura('2026-11-24', 'm', 26.7), lectura('2026-11-24', 't', 25.5), lectura('2026-11-25', 'm', 27.3)],
    }],
};

describe('el informe armado', () => {
    it('producto erróneo: lote y vencimiento salen de la factura, no del inventario', () => {
        const r = armarInforme(ERRONEO, { minutoActual: 11 * 60 });
        expect(r.nombreProducto).toBe('Frenaler forte 60ml x 1 fco jbe');
        expect(r.lote).toBe('02023');
        expect(r.vence).toBe('2028-04-12');
        expect(r.venceDeFactura).toBe(true);
        expect(r.avisos).toContain('El producto erróneo no tiene motivo anotado.');
        expect(r.avisos).toContain('El instrumento de Bodega no tiene la calibración cargada.');
        expect(r.conclusiones[1]).toMatch(/se registró como producto erróneo de proveedor y se trasladó al área de vencidos/);
        expect(r.conclusiones.join(' ')).toMatch(/La máxima fue 27.3 °C/);
    });

    it('el papel trae las cinco secciones y nada sin escapar', () => {
        const html = htmlDelInforme(armarInforme(ERRONEO, { minutoActual: 11 * 60 }));
        for (const t of ['1. Datos del producto', '2. Recepción', '3. Producto erróneo: registro y resguardo', '4. Bitácora de temperatura y humedad', '5. Conclusión']) {
            expect(html).toContain(t);
        }
        expect(html).toContain('0614-250507-107-8 / 180227-3');
        expect(html).toContain('Cendy Yaneth Quintanilla');
        expect(html).not.toContain('undefined');
        expect(html).not.toContain('NaN');
        if (process.env.TRAZABILIDAD_HTML) writeFileSync(process.env.TRAZABILIDAD_HTML, html);
    });
});
