// La cola de cambios de clientes hacia la caja: la que falla pasa al final.
// El orden lo da la base (`cola_espejo_portal_erp`); aquí, que se anote siempre.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const FUENTE = fs.readFileSync('supabase/functions/push-cliente-erp/index.ts', 'utf8');

describe('cola de cambios de clientes', () => {
    it('cada intento se anota antes de mandarlo, en los dos caminos', () => {
        const mandos = [...FUENTE.matchAll(/await empujarFicha\(sb, (\w+)\)/g)];
        expect(mandos).toHaveLength(2);
        for (const m of mandos) expect(FUENTE.slice(0, m.index).slice(-90)).toContain(`await anotarIntento(admin, ${m[1]})`);
    });
    it('si no se pudo anotar, el cambio se manda igual', () => {
        const cuerpo = FUENTE.slice(FUENTE.indexOf('async function anotarIntento'), FUENTE.indexOf('// ── El empuje de UNA ficha'));
        expect(cuerpo).toContain('console.error');
        expect(cuerpo).not.toContain('throw');
    });
});
