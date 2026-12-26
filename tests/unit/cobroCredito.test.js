import { describe, it, expect } from 'vitest';
import {
    abonoAlRetomar, buscarEnLaCaja, decidirAprobacion, documentoParaLaCaja, emparejarAbonosDeVenta, emparejarConElPlan, planNuevo, firmarLectura, notaDeAprobacion, revisarContraElSaldoVivo,
    verificarLectura, VIGENCIA_LECTURA_MS,
} from '../../supabase/functions/_shared/cobroCredito.ts';

// Un abono en la caja no se deshace: estas decisiones se prueban acá, con datos
// armados a mano, y nunca contra el origen.

describe('revisarContraElSaldoVivo — aprobar un cobro guardado (HA1)', () => {
    const vivos = new Map([
        ['A', { credito: 'A', saldo: 35.57 }],
        ['B', { credito: 'B', saldo: 0 }],
        ['C', { credito: 'C', saldo: 10 }],
    ]);

    it('deja pasar lo que cabe, al centavo', () => {
        const { aplicables, frenados } = revisarContraElSaldoVivo([{ credito: 'A', monto: 35.57 }], vivos);
        expect(aplicables).toHaveLength(1);
        expect(frenados).toHaveLength(0);
    });

    it('frena el crédito que ya se cobró por otro lado (el caso MAPFRE)', () => {
        const { aplicables, frenados } = revisarContraElSaldoVivo([{ credito: 'B', monto: 35.57 }], vivos);
        expect(aplicables).toHaveLength(0);
        expect(frenados[0].motivo).toMatch(/ahora debe 0\.00/);
    });

    it('frena el que bajó de saldo: no recorta el monto en silencio', () => {
        const { aplicables, frenados } = revisarContraElSaldoVivo([{ credito: 'C', monto: 20 }], vivos);
        expect(aplicables).toHaveLength(0);
        expect(frenados[0].motivo).toMatch(/debe 10\.00 y el cobro guardado es de 20\.00/);
    });

    it('frena el que ya no aparece en la caja', () => {
        const { frenados } = revisarContraElSaldoVivo([{ credito: 'Z', monto: 1 }], vivos);
        expect(frenados[0].motivo).toMatch(/ya no aparece/);
    });

    it('frena lo que el cliente ya pagó en su reserva, y deja pasar el resto', () => {
        const yaPago = new Map([['C', 4]]);
        const r = revisarContraElSaldoVivo([{ credito: 'C', monto: 10 }], vivos, yaPago);
        expect(r.aplicables).toHaveLength(0);
        expect(r.frenados[0].motivo).toMatch(/ya pagó 4\.00/);
        expect(revisarContraElSaldoVivo([{ credito: 'C', monto: 6 }], vivos, yaPago).aplicables).toHaveLength(1);
        expect(revisarContraElSaldoVivo([{ credito: 'A', monto: 35.57 }], vivos, yaPago).aplicables).toHaveLength(1);
    });

    it('decide renglón por renglón', () => {
        const r = revisarContraElSaldoVivo(
            [{ credito: 'A', monto: 5 }, { credito: 'B', monto: 5 }, { credito: 'C', monto: 10 }], vivos);
        expect(r.aplicables.map((x) => x.credito)).toEqual(['A', 'C']);
        expect(r.frenados.map((x) => x.renglon.credito)).toEqual(['B']);
    });
});

describe('la firma de la lectura del comprobante (HA5)', () => {
    const SECRETO = 'secreto-de-prueba';
    const base = { quien: 'emp-1', forma: 'transferencia', veredicto: 'OK', nombreSinReconocer: true };

    const lecturaFirmada = async (sobre = {}) => {
        const firma = await firmarLectura(SECRETO, { ...base, ...sobre });
        return { leido: {}, forma: sobre.forma ?? base.forma, veredicto: sobre.veredicto ?? base.veredicto,
                 nombreSinReconocer: sobre.nombreSinReconocer ?? base.nombreSinReconocer, firma };
    };

    it('una lectura firmada por el servidor se cree tal cual', async () => {
        const v = await verificarLectura(SECRETO, await lecturaFirmada(), 'emp-1', 'Transferencia');
        expect(v).toMatchObject({ valida: true, nombreSinReconocer: true, veredicto: 'OK' });
    });

    it('editar nombreSinReconocer en el navegador rompe la firma', async () => {
        const l = await lecturaFirmada();
        l.nombreSinReconocer = false;
        expect(await verificarLectura(SECRETO, l, 'emp-1', 'Transferencia')).toEqual({ valida: false, motivo: 'no_coincide' });
    });

    it('sin firma, vencida, de otra persona o de otra forma no vale', async () => {
        expect((await verificarLectura(SECRETO, { nombreSinReconocer: false }, 'emp-1', 'Transferencia')).motivo).toBe('sin_firma');
        expect((await verificarLectura(SECRETO, null, 'emp-1', 'Transferencia')).motivo).toBe('sin_firma');
        const vieja = await lecturaFirmada({ emitida: Date.now() - VIGENCIA_LECTURA_MS - 1000 });
        expect((await verificarLectura(SECRETO, vieja, 'emp-1', 'Transferencia')).motivo).toBe('vencida');
        expect((await verificarLectura(SECRETO, await lecturaFirmada(), 'emp-2', 'Transferencia')).motivo).toBe('no_coincide');
        const deTarjeta = await lecturaFirmada({ forma: 'tarjeta', nombreSinReconocer: false });
        expect((await verificarLectura(SECRETO, deTarjeta, 'emp-1', 'Transferencia')).motivo).toBe('otra_forma');
    });

    it('con otro secreto no coincide', async () => {
        expect((await verificarLectura('otro', await lecturaFirmada(), 'emp-1', 'Transferencia')).valida).toBe(false);
    });
});

describe('decidirAprobacion — la exigencia la decide el servidor', () => {
    const valida = (nombreSinReconocer) => ({ valida: true, nombreSinReconocer });
    const invalida = { valida: false, motivo: 'sin_firma' };

    it('transferencia con lectura firmada sin duda: no pide', () => {
        expect(decidirAprobacion({ forma: 'Transferencia', pideElNavegador: false, lectura: valida(false) }).pide).toBe(false);
    });

    it('beneficiario sin reconocer: pide, aunque el navegador diga que no', () => {
        const d = decidirAprobacion({ forma: 'Transferencia', pideElNavegador: false, lectura: valida(true) });
        expect(d).toMatchObject({ pide: true, porBeneficiario: true });
    });

    it('lectura sin firma válida: pide (el cobro no se pierde, espera firma)', () => {
        const d = decidirAprobacion({ forma: 'Cheque', pideElNavegador: false, lectura: invalida });
        expect(d).toMatchObject({ pide: true, porLecturaSinFirma: true });
    });

    it('«Otro» siempre pide; el navegador sólo puede SUMAR', () => {
        expect(decidirAprobacion({ forma: 'Otro', pideElNavegador: false, lectura: invalida }).pide).toBe(true);
        expect(decidirAprobacion({ forma: 'Tarjeta', pideElNavegador: true, lectura: valida(false) }).pide).toBe(true);
    });

    it('el efectivo no tiene papel: sin lectura no se inventa una duda', () => {
        expect(decidirAprobacion({ forma: 'Efectivo', pideElNavegador: false, lectura: invalida }).pide).toBe(false);
    });
});

describe('notaDeAprobacion — quien firma entiende por qué espera', () => {
    const sinFirma = { valida: false, motivo: 'sin_firma' };
    const duda = { porBeneficiario: false, porLecturaSinFirma: true };

    it('tarjeta sin foto que pidió aprobación quien cobró (el caso de los $52.15)', () => {
        const n = notaDeAprobacion({
            forma: 'Tarjeta', monto: 52.15, pideElNavegador: true, hayLectura: false,
            lectura: sinFirma, decision: duda, motivo: 'se abono en tarjeta el resto',
        });
        expect(n).toBe('Cobro con tarjeta sin foto del voucher de la tarjeta: quien cobró lo mandó a aprobación.'
            + ' Revisar en el estado de cuenta que entraron los $52.15 antes de confirmar.'
            + ' Quien cobró escribió: «se abono en tarjeta el resto».');
        expect(n).not.toMatch(/No se pudo comprobar/);
    });

    it('lectura vencida, cambiada o de otra forma: cada una dice la suya', () => {
        const base = { forma: 'Transferencia', monto: 10, pideElNavegador: false, hayLectura: true, decision: duda };
        expect(notaDeAprobacion({ ...base, lectura: { valida: false, motivo: 'vencida' } })).toMatch(/más de 6 horas/);
        expect(notaDeAprobacion({ ...base, lectura: { valida: false, motivo: 'no_coincide' } })).toMatch(/llegó cambiada/);
        expect(notaDeAprobacion({ ...base, lectura: { valida: false, motivo: 'otra_forma' }, formaLeida: 'Tarjeta' }))
            .toMatch(/se leyó como tarjeta, pero el cobro se registró con transferencia/);
    });

    it('beneficiario ajeno: dice a nombre de quién', () => {
        const n = notaDeAprobacion({
            forma: 'Transferencia', monto: 35.57, pideElNavegador: false, hayLectura: true,
            lectura: { valida: true }, decision: { porBeneficiario: true, porLecturaSinFirma: false },
            beneficiarioLeido: 'JUAN PEREZ',
        });
        expect(n).toMatch(/^El comprobante de la transferencia no está a nombre de la empresa: dice «JUAN PEREZ»/);
    });

    it('sin duda: queda sólo el motivo de quien cobró', () => {
        expect(notaDeAprobacion({
            forma: 'Otro', monto: 5, pideElNavegador: true, hayLectura: false, lectura: sinFirma,
            decision: { porBeneficiario: false, porLecturaSinFirma: false }, motivo: 'pago con cupón',
        })).toBe('pago con cupón');
    });
});

describe('abonoAlRetomar — la marca y la foto (2026-12-21)', () => {
    const ab = (erp_id, monto, forma, documento = '', fecha = '2026-12-21') => ({ erp_id, fecha, hora: '10:00', forma, documento, monto });
    const desde = '2026-12-21';
    const conFoto = (plan, ids) => ({ ...plan, ids_antes: { C: ids } });
    const efectivo = conFoto(planNuevo(77, 'Efectivo', '', [{ credito: 'C', monto: 5 }], 'q'), ['1']);
    const busco = (forma, documento = '') => ({ credito: 'C', monto: 5, forma, documento, desde });

    it('el efectivo lleva la marca y la caja la devuelve', () => {
        expect(efectivo.marca).toBe('PORTAL A77');
        expect(documentoParaLaCaja('', efectivo)).toBe('PORTAL A77');
        const r = abonoAlRetomar([ab('1', 5, 'Efectivo'), ab('2', 5, 'Efectivo', 'PORTAL A77')], busco('Efectivo'), efectivo);
        expect(r.estado).toBe('entro');
        expect(r.abono.erp_id).toBe('2');
    });
    it('el abono que ya estaba en la foto no cuenta', () => {
        expect(abonoAlRetomar([ab('1', 5, 'Efectivo')], busco('Efectivo'), efectivo).estado).toBe('no_entro');
    });
    it('uno nuevo del mismo monto y forma SIN la marca es ambiguo, nunca «no entró»', () => {
        expect(abonoAlRetomar([ab('9', 5, 'Efectivo')], busco('Efectivo'), efectivo).estado).toBe('ambiguo');
        expect(abonoAlRetomar([ab('9', 5, 'Efectivo', 'PORTAL A7')], busco('Efectivo'), efectivo).estado).toBe('ambiguo');
    });
    it('el nuestro más otro igual sin marca: gana el nuestro', () => {
        const r = abonoAlRetomar([ab('8', 5, 'Efectivo'), ab('9', 5, 'Efectivo', 'PORTAL A77')], busco('Efectivo'), efectivo);
        expect(r).toMatchObject({ estado: 'entro', abono: { erp_id: '9' } });
    });
    it('nuestra marca con otro monto, o sin número: ambiguo', () => {
        expect(abonoAlRetomar([ab('9', 6, 'Efectivo', 'PORTAL A77')], busco('Efectivo'), efectivo).estado).toBe('ambiguo');
        expect(abonoAlRetomar([ab(null, 5, 'Efectivo', 'PORTAL A77')], busco('Efectivo'), efectivo).estado).toBe('ambiguo');
    });
    it('una fecha rara no esconde un abono nuevo', () => {
        expect(abonoAlRetomar([ab('9', 5, 'Efectivo', '', null)], busco('Efectivo'), efectivo).estado).toBe('ambiguo');
    });
    it('un solo abono nuevo sin documento ni marca es ambiguo', () => {
        const plan = conFoto(planNuevo(8, 'Tarjeta', ''), []);
        expect(abonoAlRetomar([ab('9', 5, 'Tarjeta')], busco('Tarjeta'), plan).estado).toBe('ambiguo');
    });
    it('con documento propio decide el documento', () => {
        const plan = conFoto(planNuevo(8, 'Transferencia', 'BAM 123'), []);
        expect(plan.marca).toBeNull();
        expect(abonoAlRetomar([ab('9', 5, 'Transferencia', 'bam123')], busco('Transferencia', 'BAM 123'), plan).estado).toBe('entro');
        expect(abonoAlRetomar([ab('9', 5, 'Transferencia', 'OTRO')], busco('Transferencia', 'BAM 123'), plan).estado).toBe('ambiguo');
    });
    it('sin foto de ese crédito: nunca se llegó a abonar', () => {
        expect(abonoAlRetomar([ab('9', 5, 'Efectivo')], busco('Efectivo'), planNuevo(8, 'Efectivo', '')).estado).toBe('no_entro');
    });
    it('un envío sin plan: cualquier candidato sin documento es ambiguo', () => {
        expect(abonoAlRetomar([ab('9', 5, 'Efectivo')], busco('Efectivo'), null).estado).toBe('ambiguo');
        expect(abonoAlRetomar([], busco('Efectivo'), null).estado).toBe('no_entro');
    });
});

describe('emparejarConElPlan — «sí entró» tiene que calzar', () => {
    const plan = { ...planNuevo(5, 'Efectivo', '', [{ credito: 'A', monto: 10 }, { credito: 'B', monto: 7.5 }]), ids_antes: { A: ['1'] } };
    const ab = (erp_id, monto, forma = 'EFECTIVO', fecha = '2026-12-21') => ({ erp_id, monto, forma, fecha, documento: '' });
    it('dice lo que falta', () => {
        expect(emparejarConElPlan(plan, [{ credito: 'A', abono: ab('2', 10) }], '2026-12-21'))
            .toEqual({ ok: true, faltan: [{ credito: 'B', monto: 7.5, forma: 'Efectivo' }] });
    });
    it.each([
        ['otro monto', 'A', ab('2', 9)], ['otro crédito', 'C', ab('2', 10)], ['otra forma', 'A', ab('2', 10, 'TARJETA')],
        ['de antes del intento', 'A', ab('2', 10, 'EFECTIVO', '2026-12-20')], ['ya estaba en la foto', 'A', ab('1', 10)],
    ])('rechaza %s', (_n, credito, abono) => {
        expect(emparejarConElPlan(plan, [{ credito, abono }], '2026-12-21').ok).toBe(false);
    });
    it('el mismo abono no vale dos veces', () => {
        expect(emparejarConElPlan(plan, [{ credito: 'A', abono: ab('2', 10) }, { credito: 'A', abono: ab('2', 10) }], '2026-12-21').ok).toBe(false);
    });
});

describe('emparejarAbonosDeVenta — el cobro mixto que se cortó', () => {
    const partes = [
        { n: 1, monto: 5, forma: 'Efectivo', documento: 'PORTAL V900-1' },
        { n: 2, monto: 5, forma: 'Efectivo', documento: 'PORTAL V900-2' },
    ];
    const ab = (erp_id, documento) => ({ erp_id, monto: 5, forma: 'EFECTIVO', fecha: '2026-12-21', documento });
    it('anota el que está con su documento y el otro no entró', () => {
        const r = emparejarAbonosDeVenta(partes, [ab('7', 'PORTAL V900-1')], []);
        expect(r.entraron.map((e) => [e.n, e.erp_abono_id, e.ya_anotado])).toEqual([[1, '7', false]]);
        expect(r.dudosos).toEqual([]);
    });
    it('uno sin su documento es dudoso hasta que alguien lo diga', () => {
        const h = [ab('7', 'PORTAL V900-1'), ab('8', '')];
        expect(emparejarAbonosDeVenta(partes, h, []).dudosos.map((d) => d.n)).toEqual([2]);
        expect(emparejarAbonosDeVenta(partes, h, [], [{ n: 2, abono: '8' }]).entraron).toHaveLength(2);
        expect(emparejarAbonosDeVenta(partes, h, [], [{ n: 2, abono: null }]).entraron).toHaveLength(1);
        expect(emparejarAbonosDeVenta(partes, h, [], [{ n: 2, abono: '7' }]).error).toMatch(/no calza/);
    });
    it('el que ya anotó otro cobro no es candidato', () => {
        expect(emparejarAbonosDeVenta(partes, [ab('8', '')], ['8'])).toEqual({ entraron: [], dudosos: [] });
    });
    it('uno sin número es dudoso, no «no se hizo»', () => {
        expect(emparejarAbonosDeVenta(partes, [ab(null, '')], []).dudosos.map((d) => d.n)).toEqual([1, 2]);
        expect(emparejarAbonosDeVenta(partes, [ab(null, '')], [], [{ n: 1, abono: null }, { n: 2, abono: null }])).toEqual({ entraron: [], dudosos: [] });
    });
    it('uno con nuestro documento y sin número no se puede descartar', () => {
        const r = emparejarAbonosDeVenta(partes, [ab(null, 'PORTAL V900-1')], [], [{ n: 1, abono: null }, { n: 2, abono: null }]);
        expect(r.dudosos.map((d) => d.n)).toEqual([1]);
    });
});

describe('buscarEnLaCaja — nada «falta» sin haberlo buscado', () => {
    const cobros = [{ credito: 'A', monto: 10, forma: 'Efectivo' }, { credito: 'B', monto: 7.5, forma: 'Efectivo' }];
    const plan = { ...planNuevo(5, 'Efectivo', '', cobros), ids_antes: { A: [], B: [] } };
    const ab = (erp_id, monto, documento = 'PORTAL A5') => ({ erp_id, monto, forma: 'EFECTIVO', fecha: '2026-12-21', hora: null, documento });
    const d = '2026-12-21';
    it('dos créditos entraron y sólo se escribe uno: el otro aparece, no falta', () => {
        const historial = { A: [ab('2', 10)], B: [ab('3', 7.5)] };
        const { faltan } = emparejarConElPlan(plan, [{ credito: 'A', abono: historial.A[0] }], d);
        const r = buscarEnLaCaja(plan, faltan, historial, d, ['2']);
        expect(r.encontrados).toMatchObject([{ credito: 'B', abono: '3', monto: 7.5 }]);
        expect(r.faltan).toEqual([]);
    });
    it('trae TODOS los encontrados', () => {
        const r = buscarEnLaCaja(plan, cobros, { A: [ab('2', 10)], B: [ab('3', 7.5)] }, d);
        expect(r.encontrados.map((x) => x.abono)).toEqual(['2', '3']);
    });
    it('sin la marca es dudoso; con la marca y sin número no se puede descartar', () => {
        const r = buscarEnLaCaja(plan, cobros, { A: [ab('2', 10, '')], B: [ab(null, 7.5)] }, d);
        expect(r.dudosos.map((x) => x.abono)).toEqual(['2']);
        expect(r.marcados.map((x) => x.credito)).toEqual(['B']);
    });
    it('lo que de verdad no está, falta', () => {
        expect(buscarEnLaCaja(plan, cobros, { A: [], B: [] }, d).faltan).toEqual(cobros);
    });
});
