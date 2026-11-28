import { describe, it, expect } from 'vitest';
import { loteParecido, lotesDelSistema, partirFilasVacias } from '@nucleo/utils/conteoDeInventario';

describe('loteParecido (gemelo de conteo_lote_a_una_letra)', () => {
    const sistema = ['LSVF11391', 'PBIC-648-23626', '101437', '26266'];
    it('la «L» del lote impreso', () => expect(loteParecido('SVF11391', sistema)).toBe('LSVF11391'));
    it('un dígito de más', () => expect(loteParecido('262668', sistema)).toBe('26266'));
    it('una letra cambiada no cuenta: es el lote vecino', () => expect(loteParecido('101436', sistema)).toBeNull());
    it('mismo lote con otro formato', () => expect(loteParecido('pbic64823626', sistema)).toBe('PBIC-648-23626'));
    it('igual: nada que avisar', () => expect(loteParecido('PBIC-648-23626', sistema)).toBeNull());
    it('corto: no adivina', () => expect(loteParecido('AB1', ['AB12'])).toBeNull());
});

describe('lotesDelSistema', () => {
    it('sin genéricos, sin agregados a mano, sin repetir', () => {
        expect(lotesDelSistema([{ lote: 'GENERICO' }, { lote: 'A1' }, { lote: 'a-1' }, { lote: 'B', es_agregado_manual: true }])).toEqual(['A1']);
    });
});

describe('partirFilasVacias', () => {
    const llena = { sistema_cantidad: 60, fisico_cantidad: null };
    const vacia = { sistema_cantidad: 0, fisico_cantidad: 0, fisico_primer_conteo: 0 };
    it('pliega las vacías en el recuento', () => {
        expect(partirFilasVacias([llena, vacia, vacia], true, false)).toEqual({ ver: [llena], vacias: 2 });
    });
    it('fuera del recuento no pliega', () => expect(partirFilasVacias([llena, vacia], false, false).vacias).toBe(0));
    it('abiertas: todas', () => expect(partirFilasVacias([llena, vacia], true, true).vacias).toBe(0));
    it('si todas están vacías, se ven todas', () => expect(partirFilasVacias([vacia, vacia], true, false).vacias).toBe(0));
    it('primer conteo con algo no es vacía', () => {
        expect(partirFilasVacias([llena, { ...vacia, fisico_primer_conteo: 119 }], true, false).vacias).toBe(0);
    });
});
