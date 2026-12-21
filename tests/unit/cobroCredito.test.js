import { describe, it, expect } from 'vitest';
import {
    abonoAlRetomar, abonoQueYaEntro, decidirAprobacion, documentoParaLaCaja, planNuevo, firmarLectura, notaDeAprobacion, revisarContraElSaldoVivo,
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

    it('decide renglón por renglón', () => {
        const r = revisarContraElSaldoVivo(
            [{ credito: 'A', monto: 5 }, { credito: 'B', monto: 5 }, { credito: 'C', monto: 10 }], vivos);
        expect(r.aplicables.map((x) => x.credito)).toEqual(['A', 'C']);
        expect(r.frenados.map((x) => x.renglon.credito)).toEqual(['B']);
    });
});

describe('abonoQueYaEntro — retomar un envío que quedó a medias', () => {
    const abonos = [
        { erp_id: '10', fecha: '2026-10-20', forma: 'Transferencia', documento: 'ABC 123', monto: 20 },
        { erp_id: '11', fecha: '2026-10-23', forma: 'Transferencia', documento: 'ABC 123', monto: 20 },
        { erp_id: '12', fecha: '2026-10-23', forma: 'Efectivo', documento: null, monto: 15 },
    ];

    it('encuentra el abono del intento (mismo monto, forma, documento, desde el día del intento)', () => {
        expect(abonoQueYaEntro(abonos, { monto: 20, forma: 'Transferencia', documento: 'abc123', desde: '2026-10-23' })?.erp_id).toBe('11');
    });

    it('no confunde un abono anterior al intento', () => {
        expect(abonoQueYaEntro(abonos.slice(0, 1), { monto: 20, forma: 'Transferencia', documento: 'ABC 123', desde: '2026-10-23' })).toBeNull();
    });

    it('con otro documento no es el mismo abono', () => {
        expect(abonoQueYaEntro(abonos, { monto: 20, forma: 'Transferencia', documento: 'XYZ', desde: '2026-10-23' })).toBeNull();
    });

    it('efectivo sin documento: por monto, forma y fecha', () => {
        expect(abonoQueYaEntro(abonos, { monto: 15, forma: 'Efectivo', documento: '', desde: '2026-10-23' })?.erp_id).toBe('12');
        expect(abonoQueYaEntro(abonos, { monto: 15.01, forma: 'Efectivo', documento: '', desde: '2026-10-23' })).toBeNull();
    });

    it('un abono no lo reclaman dos renglones', () => {
        const usados = new Set(['11']);
        expect(abonoQueYaEntro(abonos, { monto: 20, forma: 'Transferencia', documento: 'ABC 123', desde: '2026-10-23' }, usados)).toBeNull();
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

describe('abonoAlRetomar — la marca y los ids de antes (2026-12-21)', () => {
    const ab = (erp_id, monto, forma, documento = '', fecha = '2026-12-21') => ({ erp_id, fecha, hora: '10:00', forma, documento, monto });
    const desde = '2026-12-21';

    it('el efectivo lleva la marca del envío y la caja la devuelve', () => {
        const plan = planNuevo(77, 'Efectivo', '');
        expect(plan.marca).toBe('PORTAL A77');
        expect(documentoParaLaCaja('', plan)).toBe('PORTAL A77');
        const abonos = [ab('1', 5, 'Efectivo'), ab('2', 5, 'Efectivo', 'PORTAL A77')];
        const r = abonoAlRetomar(abonos, { credito: 'C', monto: 5, forma: 'Efectivo', documento: '', desde }, plan);
        expect(r.estado).toBe('entro');
        expect(r.abono.erp_id).toBe('2');
    });

    it('un abono igual hecho en la caja NO pasa por el nuestro', () => {
        const plan = planNuevo(77, 'Efectivo', '');
        const r = abonoAlRetomar([ab('1', 5, 'Efectivo')], { credito: 'C', monto: 5, forma: 'Efectivo', desde }, plan);
        expect(r.estado).toBe('no_entro');
    });

    it('con documento propio no lleva marca y decide el documento', () => {
        const plan = planNuevo(8, 'Transferencia', 'BAM123');
        expect(plan.marca).toBeNull();
        expect(documentoParaLaCaja('BAM123', plan)).toBe('BAM123');
    });

    it('sin documento, decide lo que apareció después de la foto', () => {
        const plan = { marca: null, ids_antes: { C: ['1'] } };
        const abonos = [ab('1', 5, 'Tarjeta'), ab('9', 5, 'Tarjeta')];
        const r = abonoAlRetomar(abonos, { credito: 'C', monto: 5, forma: 'Tarjeta', desde }, plan);
        expect(r.estado).toBe('entro');
        expect(r.abono.erp_id).toBe('9');
    });

    it('dos abonos iguales después de la foto: ambiguo, no se adivina', () => {
        const plan = { marca: null, ids_antes: { C: [] } };
        const r = abonoAlRetomar([ab('8', 5, 'Tarjeta'), ab('9', 5, 'Tarjeta')], { credito: 'C', monto: 5, forma: 'Tarjeta', desde }, plan);
        expect(r.estado).toBe('ambiguo');
    });

    it('sin foto de ese crédito: nunca se llegó a abonar', () => {
        const plan = { marca: null, ids_antes: {} };
        const r = abonoAlRetomar([ab('9', 5, 'Tarjeta')], { credito: 'C', monto: 5, forma: 'Tarjeta', desde }, plan);
        expect(r.estado).toBe('no_entro');
    });

    it('un envío de antes de la marca, sin documento: cualquier candidato es ambiguo', () => {
        const r = abonoAlRetomar([ab('9', 5, 'Efectivo')], { credito: 'C', monto: 5, forma: 'Efectivo', desde }, null);
        expect(r.estado).toBe('ambiguo');
        expect(abonoAlRetomar([], { credito: 'C', monto: 5, forma: 'Efectivo', desde }, null).estado).toBe('no_entro');
    });
});
