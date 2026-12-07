// @vitest-environment node
import { describe, it, expect } from 'vitest';
import Ajv from 'ajv';
import {
    armarFactura, armarCreditoFiscal, armarNotaCredito, armarSujetoExcluido, totalAPagar,
} from '../../supabase/functions/_shared/dte/documentos.ts';
import { armarInvalidacion, armarContingencia } from '../../supabase/functions/_shared/dte/eventos.ts';
import { pedido } from '../../scripts/certificacion-dte/pedidos.mjs';
import esqFactura from '../../supabase/functions/_shared/dte/esquemas/fe-f-v2.json';
import esqCcf from '../../supabase/functions/_shared/dte/esquemas/fe-ccf-v4.json';
import esqNc from '../../supabase/functions/_shared/dte/esquemas/fe-nc-v4.json';
import esqFse from '../../supabase/functions/_shared/dte/esquemas/fe-fse-v2.json';
import esqInv from '../../supabase/functions/_shared/dte/esquemas/invalidacion-schema-v3.json';
import esqCont from '../../supabase/functions/_shared/dte/esquemas/contingencia-schema-v4.json';

// Las 250 pruebas de certificación de la farmacia se cuentan sólo si Hacienda
// las sella, y el plazo es de dos meses. Esta prueba arma CADA pedido que va a
// mandar `scripts/certificacion-dte.mjs`, igual que lo arma `emision-dte`, y lo
// pasa por el esquema oficial: una clave de más o un tipo mal escrito se ve
// acá, no en un rechazo.

// `multipleOfPrecision: 7`: con 8, Ajv rechaza 1.19 contra `multipleOf: 1e-8`
// porque 1.19 / 1e-8 en punto flotante es 119000000.0000000149. Con 7 sigue
// cazando un noveno decimal de verdad (1.123456789 / 1e-8 deja 0.1 de resto).
const ajv = new Ajv({ allErrors: true, multipleOfPrecision: 7, verbose: true });
const errores = (esq, json) => {
    const v = ajv.compile(esq);
    return v(json) ? [] : v.errors.map((e) => `${e.instancePath ?? e.dataPath} ${e.message} (${JSON.stringify(e.data ?? null)})`);
};

// El emisor tal como lo arma `contextoDe` para Salud 3 (casa matriz).
const EMISOR = {
    nit: '04012106851010', nrc: '2132375', nombre: 'JOSE RUTILIO ALEMAN VASQUEZ',
    codActividad: '46484', descActividad: 'Venta de productos farmaceuticos y medicinales',
    nombreComercial: 'Farmacias La Popular y La Salud',
    direccion: { departamento: '04', municipio: '36', distrito: '07', complemento: 'Carretera a Chalatenango, Caserío Totolco, Chalatenango' },
    telefono: '7962-2719', correo: 'Farmasalud.sv@gmail.com',
    establecimiento: 'M001', puntoVenta: 'P101', codEstable: 'M001', codPuntoVenta: 'P101',
};

/** Lo que hace `emitir` con un pedido, sin red ni base. */
function armarComoLaFuncion(c, correlativo, relacionado = null) {
    const renglones = relacionado ? c.renglones.map((r) => ({ ...r, numeroDocumento: relacionado.codigoGeneracion })) : c.renglones;
    const base = {
        ambiente: '00', emisor: EMISOR, correlativo, renglones, receptor: c.receptor ?? null, condicion: c.condicion,
        pagos: c.pagos ?? ((c.tipo === '01' || c.tipo === '03') && c.condicion === 1
            ? [{ codigo: '01', monto: totalAPagar(c.tipo, c.renglones, c.opciones) }]
            : c.tipo === '14' ? null : []),
        contingencia: c.contingencia ? { tipo: c.contingencia.tipo, motivo: null } : null,
        documentoRelacionado: relacionado
            ? [{ tipoDocumento: '03', numeroDocumento: relacionado.codigoGeneracion, fechaEmision: relacionado.fecEmi }]
            : undefined,
    };
    switch (c.tipo) {
        case '01': return armarFactura(base);
        case '03': return armarCreditoFiscal(base);
        case '05': return armarNotaCredito(base);
        case '14': return armarSujetoExcluido({ ...base, descuentoGlobal: 0, retencionRenta: 0 });
    }
    throw new Error(c.tipo);
}

describe('pruebas de certificación — cada pedido pasa el esquema oficial', () => {
    it('90 facturas', () => {
        for (let i = 0; i < 90; i++) {
            const doc = armarComoLaFuncion(pedido['01'](i), i + 1);
            expect(errores(esqFactura, doc.json), `factura ${i + 1}`).toEqual([]);
        }
    });

    it('75 créditos fiscales y 50 notas de crédito sobre ellos', () => {
        for (let i = 0; i < 75; i++) {
            const ccf = armarComoLaFuncion(pedido['03'](i), 100 + i);
            expect(errores(esqCcf, ccf.json), `crédito fiscal ${i + 1}`).toEqual([]);
            if (i >= 50) continue;
            // El script toma el primer renglón del CCF ya guardado.
            const c = ccf.json.cuerpoDocumento[0];
            const libre = { id: i, primero: { codigo: c.codigo, descripcion: c.descripcion, precio: c.precioUni, cantidad: c.cantidad, descuento: c.montoDescu } };
            const nc = armarComoLaFuncion(pedido['05'](i, libre), 200 + i, { codigoGeneracion: ccf.codigoGeneracion, fecEmi: ccf.fecEmi });
            expect(errores(esqNc, nc.json), `nota de crédito ${i + 1}`).toEqual([]);
            expect(nc.totalPagar).toBeLessThanOrEqual(ccf.totalPagar);
        }
    });

    it('25 sujeto excluido', () => {
        for (let i = 0; i < 25; i++) {
            const doc = armarComoLaFuncion(pedido['14'](i), 300 + i);
            expect(errores(esqFse, doc.json), `sujeto excluido ${i + 1}`).toEqual([]);
        }
    });

    it('la factura en contingencia sale en modelo diferido', () => {
        const doc = armarComoLaFuncion({ ...pedido['01'](0), contingencia: { tipo: 1 } }, 400);
        expect(errores(esqFactura, doc.json)).toEqual([]);
        expect(doc.json.identificacion.tipoModelo).toBe(2);
        expect(doc.json.identificacion.tipoOperacion).toBe(2);
    });

    it('el evento de invalidación y el aviso de contingencia', () => {
        const fe = armarComoLaFuncion(pedido['01'](3), 500);
        const emisorEvento = {
            nit: EMISOR.nit, nombre: EMISOR.nombre, telefono: EMISOR.telefono, correo: EMISOR.correo,
            codEstableMH: 'M001', codPuntoVentaMH: 'P001', codEstable: 'M001', codPuntoVenta: 'P101',
        };
        const persona = { nombre: 'RESPONSABLE DE PRUEBA', tipoDocumento: '13', numDocumento: '01234567-8' };
        const rec = fe.json.receptor;
        const inv = armarInvalidacion({
            ambiente: '00', emisor: emisorEvento,
            documento: {
                tipoDte: '01', codigoGeneracion: fe.codigoGeneracion, selloRecibido: 'A'.repeat(40),
                numeroControl: fe.numeroControl, fecEmi: fe.fecEmi,
                receptor: rec ? { tipoDocumento: rec.tipoDocumento, numDocumento: rec.numDocumento, nombre: rec.nombre, telefono: rec.telefono, correo: rec.correo } : null,
            },
            tipo: 2, motivo: 'Prueba de certificación', responsable: persona, solicita: persona,
        });
        expect(errores(esqInv, inv)).toEqual([]);

        const cont = armarContingencia({
            ambiente: '00', emisor: { ...emisorEvento, tipoEstablecimiento: '02' }, responsable: persona,
            documentos: [{ tipoDte: '01', codigoGeneracion: fe.codigoGeneracion }],
            desde: new Date(Date.now() - 60_000), hasta: new Date(), tipo: 1,
        });
        expect(errores(esqCont, cont)).toEqual([]);
    });
});
