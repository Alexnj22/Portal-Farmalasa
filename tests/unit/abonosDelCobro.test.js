import { describe, it, expect } from 'vitest';
import { avisosDeAbonos } from '@nucleo/utils/abonosDelCobro';

const d = (n) => `$${n.toFixed(2)}`;

describe('los abonos de un cobro mixto', () => {
    it('sin abonos no dice nada', () => {
        expect(avisosDeAbonos({ abonos: null }, d)).toEqual([]);
        expect(avisosDeAbonos({ abonos: [{ ok: true, monto: 5 }] }, d)).toEqual([]);
    });

    it('un objeto (corrida a medias) no rompe la pantalla y pide revisar', () => {
        expect(avisosDeAbonos({ abonos: { abonando: 1 } }, d)[0]).toMatch(/No se sabe cómo quedaron/);
    });

    it('los que no entraron se suman y se dice cada uno', () => {
        const r = avisosDeAbonos({ abonos: [
            { ok: true, monto: 10 },
            { ok: false, monto: 5, error: 'No se sabe si este abono entró.' },
            { ok: false, monto: 3, error: 'Este abono no se hizo.' },
        ] }, d);
        expect(r).toEqual(['Quedó a crédito $8.00 sin abonar.', '$5.00: No se sabe si este abono entró.', '$3.00: Este abono no se hizo.']);
    });

    it('el que entró sin quedar anotado también se avisa', () => {
        expect(avisosDeAbonos({ abonos: [{ ok: true, monto: 7, sin_bitacora: true }] }, d)[0])
            .toMatch(/^\$7\.00: El abono entró, pero no quedó anotado/);
        expect(avisosDeAbonos({ abonos: [{ ok: true, monto: 7, error: 'El crédito quedó en 3.00.' }] }, d))
            .toEqual(['$7.00: El crédito quedó en 3.00.']);
    });

    it('mientras se aplican no se ofrece abonar', () => {
        const aun = ['Los abonos se están aplicando. Espera un minuto y revisa.'];
        expect(avisosDeAbonos({ abonosAplicandose: true, abonos: [{ ok: false, monto: 5, error: 'Abónalo.' }] }, d)).toEqual(aun);
        expect(avisosDeAbonos({ abonos: [{ ok: false, monto: 5, en_curso: true }] }, d)).toEqual(aun);
    });
});
