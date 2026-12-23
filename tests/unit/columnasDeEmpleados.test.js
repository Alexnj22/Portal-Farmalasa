import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/* Qué se pide a la tabla `employees` y qué a la vista `employees_safe`. La misma
 * lista vive en la base, en `regrant_employees_columns`. */
const ABIERTAS = new Set(['id', 'branch_id', 'shift_id', 'photo_url', 'status', 'hire_date', 'weekly_schedule', 'exceptions',
    'created_at', 'role_id', 'secondary_role_id', 'username', 'first_names', 'last_names', 'name', 'hours_owed', 'blocked_until',
    'blocked_reason', 'blocked_at', 'blocked_by', 'suplente_id', 'carne_pendiente', 'tipo_ficha', 'nombre_preferido',
    'apellido_preferido', 'nombre_elegido_el', 'nombre_corto', 'marca_periodos', 'es_propietario', 'sale_en_planilla']);

const RAIZ = process.cwd();
const archivos = execSync("git ls-files --cached --others --exclude-standard -- src apps/mobile apps/clientes", { cwd: RAIZ, encoding: 'utf8', maxBuffer: 64e6 })
    .split('\n').filter((f) => /\.(js|jsx)$/.test(f));

/** Las columnas que cada consulta a `employees` pide o por las que filtra. */
export function columnasPedidas(texto) {
    const constantes = Object.fromEntries([...texto.matchAll(/const ([A-Z_]+) = '([^']+)'/g)].map((m) => [m[1], m[2]]));
    const fuera = [];
    for (const m of texto.matchAll(/from\('employees'\)/g)) {
        const cadena = texto.slice(m.index, m.index + 600).slice(17).split(/;|\n\s*\n|\.from\(/)[0];
        const sel = cadena.match(/\.select\(\s*(?:'([^']*)'|([A-Z_]+))/);
        const pedidas = (sel ? (sel[1] ?? constantes[sel[2]] ?? '') : '').replace(/\w+:\w+\([^)]*\)|\w+\([^)]*\)/g, '').split(',').map((c) => c.trim()).filter(Boolean);
        const filtros = [...cadena.matchAll(/\.(?:eq|neq|in|is|not|ilike|order|gte|lte)\('(\w+)'/g)].map((x) => x[1]);
        fuera.push(...[...pedidas, ...filtros].filter((c) => !ABIERTAS.has(c)));
    }
    return fuera;
}

describe('lecturas directas de employees', () => {
    it('ninguna pide un dato personal', () => {
        const malas = archivos.flatMap((f) => {
            const t = readFileSync(join(RAIZ, f), 'utf8');
            return t.includes("from('employees')") ? columnasPedidas(t).map((c) => `${f}: ${c}`) : [];
        });
        expect(malas).toEqual([]);
    });
    it('reconoce las que no van', () => {
        expect(columnasPedidas("x.from('employees').select('id, phone').eq('email', y);")).toEqual(['phone', 'email']);
        expect(columnasPedidas("const D = 'id, employee_documents';\n\nx.from('employees').update(p).eq('id', y).select(D).single();")).toEqual(['employee_documents']);
        expect(columnasPedidas("x.from('employees').select('*');")).toEqual(['*']);
        expect(columnasPedidas("x.from('employees').select('id, branch:branches(id, name)');")).toEqual([]);
    });
});
