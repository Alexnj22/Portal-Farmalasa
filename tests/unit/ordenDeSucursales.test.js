// El orden de las sucursales vive en un solo sitio (`src/constants/erp.js`) y
// Bodega va siempre al final (regla del usuario, 2026-12-28). La segunda mitad
// lee el código: falla si alguien escribe otra lista o vuelve a ordenar las
// sucursales por nombre o por número.
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { ERP_NAMES, ERP_ORDEN, SALAS_VENTA, SUCURSALES, ordenDeSala, ordenarSucursales, porOrdenErp } from '@nucleo/constants/erp';
import { persistBranches } from '@nucleo/store/slices/branchArranque';

describe('el orden de las sucursales', () => {
    it('La Popular, las Salud, la que no conoce, Bodega y Administración', () => {
        const filas = [
            { id: 30, name: 'Bodega' }, { id: 32, name: 'Administracion' }, { id: 999, name: 'Otra sucursal' },
            { id: 29, name: 'Salud 5' }, { id: 4, name: 'Salud 1' }, { id: 2, name: 'La Popular' }, { id: 25, name: 'Salud 2' },
        ];
        const orden = ['La Popular', 'Salud 1', 'Salud 2', 'Salud 5', 'Otra sucursal', 'Bodega', 'Administracion'];
        expect(ordenarSucursales(filas).map((b) => b.name)).toEqual(orden);
        expect(ordenarSucursales(filas.map((b) => b.name))).toEqual(orden);
        expect(ordenarSucursales(filas.map((b) => String(b.id)))).toEqual(['2', '4', '25', '29', '999', '30', '32']);
        expect(persistBranches(filas).map((b) => b.name)).toEqual(orden);
    });

    it('una Salud que no está en la lista va antes de Bodega, y la 10 va después de la 9', () => {
        expect(ordenarSucursales(['Bodega', 'Salud 10', 'Salud 9'])).toEqual(['Salud 9', 'Salud 10', 'Bodega']);
        expect(ordenDeSala(999)).toBeLessThan(ordenDeSala(30));
    });

    it('lo que no tiene sucursal va al final, y una lista vacía no falla', () => {
        expect(ordenarSucursales(['Sin sucursal', 'Externos', 'Administración', 'Bodega'])).toEqual(['Bodega', 'Administración', 'Externos', 'Sin sucursal']);
        expect(ordenarSucursales([{ branch: null }, { branch: { name: 'Bodega' } }], (x) => x.branch)[0].branch?.name).toBe('Bodega');
        expect(ordenarSucursales(null)).toEqual([]);
    });

    it('por número del sistema de origen da el mismo orden', () => {
        expect(ERP_ORDEN.map((id) => ERP_NAMES[id])).toEqual(['La Popular', 'Salud 1', 'Salud 2', 'Salud 3', 'Salud 4', 'Salud 5', 'Bodega']);
        expect([7, 6, 5, 1].sort(porOrdenErp)).toEqual([5, 1, 7, 6]);
        expect([6, 99].sort(porOrdenErp)).toEqual([99, 6]);
        expect(SUCURSALES).toEqual(ERP_ORDEN.filter((id) => id !== 6));
        expect(SALAS_VENTA).toEqual([2, 4, 25, 27, 28, 29]);
    });
});

describe('nadie escribe otro orden', () => {
    // Las listas que son una regla y no un orden de pantalla.
    const PERMITIDAS = new Map([
        ['src/constants/erp.js', 'el reparto de Pedidos (SUCURSALES)'],
        ['apps/clientes/componentes/DondeLoHay.js', 'por disponibilidad y cercanía; el nombre sólo desempata y no hay Bodega'],
        ['supabase/functions/_shared/minmax.ts', 'el recálculo de Mín/Máx (ERP_ORDER_MINMAX)'],
    ]);
    const PORTAL = new Set([2, 4, 25, 27, 28, 29, 30, 32]);
    const archivos = execFileSync('git', ['ls-files', 'src', 'apps', 'supabase/functions'], { encoding: 'utf8', maxBuffer: 1 << 26 })
        .split('\n').filter((f) => /\.(jsx?|tsx?)$/.test(f) && !/\.test\./.test(f) && !/database\.ts$/.test(f));

    const esLista = (texto) => {
        const n = texto.split(',').map((x) => Number(x.trim().replace(/['"]/g, '')));
        if (n.length < 5 || new Set(n).size !== n.length) return false;
        if (n.every((x) => PORTAL.has(x))) return true;
        // Números del sistema de origen: 1 a 7. En orden corrido son días o cantidades.
        const corrida = n.every((x, i) => i === 0 || x === n[i - 1] + 1);
        return !corrida && n.length >= 6 && n.every((x) => x >= 1 && x <= 7);
    };
    const hallazgos = (codigo) => {
        const h = [];
        for (const m of codigo.matchAll(/\[\s*(['"]?\d+['"]?(?:\s*,\s*['"]?\d+['"]?)+)\s*,?\s*\]/g)) if (esLista(m[1])) h.push(m[0]);
        // Ordenar por el nombre o el número de la sucursal.
        for (const m of codigo.matchAll(/\b(?:sala|sucursal|branch\??\.name|branch_name|nombreSala\[[^\]]+\])(?:\s*\|\|\s*'')?\s*\)?\s*\.localeCompare\([^\n]*/g)) h.push(m[0]);
        for (const m of codigo.matchAll(/(?:branchId|branch_id)[\s\S]{0,420}?\.sort\(\(a, b\) => a\.nombre\.localeCompare\(b\.nombre[^\n]*/g)) h.push(m[0].slice(-90));
        for (const m of codigo.matchAll(/(?:branches|sucursales|salas)\b[^;]{0,160}?\.sort\(\(\w+, \w+\) => (?:String\()?\w+\.name[^\n]*/g)) h.push(m[0].slice(-110));
        for (const m of codigo.matchAll(/\b\w+\.(erp_sucursal_id|branch_id|branchId)\)?\s*-\s*(?:Number\()?\w+\.\1/g)) h.push(m[0]);
        for (const m of codigo.matchAll(/(?:branches|sucursales|salas)[^;\n]{0,80}\.sort\([^\n]*name[^\n]*localeCompare/g)) h.push(m[0]);
        return h;
    };

    it('el detector ve las listas que había antes', () => {
        expect(hallazgos('const A = [6, 5, 1, 2, 3, 4, 7];')).toHaveLength(1);
        expect(hallazgos('const A = [4, 25, 27, 28, 29, 2];')).toHaveLength(1);
        expect(hallazgos('x.sort((a, b) => a.sala.localeCompare(b.sala))')).toHaveLength(1);
        expect(hallazgos('x.sort((a, b) => a.erp_sucursal_id - b.erp_sucursal_id)')).toHaveLength(1);
        expect(hallazgos('const dias = [1, 2, 3, 4, 5, 6];')).toHaveLength(0);
    });

    it('en portal, app y funciones', () => {
        const malos = archivos.filter((f) => !PERMITIDAS.has(f))
            .flatMap((f) => hallazgos(readFileSync(f, 'utf8')).map((h) => `${f}: ${h.slice(0, 110)}`));
        expect(malos, 'Usa `ordenarSucursales` u `ordenDeSala` de src/constants/erp.js').toEqual([]);
    });
});
