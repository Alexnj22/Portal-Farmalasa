// Despliega en el entorno de pruebas una edge function guardada en la lista de lo
// montado a mano, desde SUS archivos y no desde los de este árbol (2026-12-25).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { errorPropio } from './montado.mjs';

const PROD = 'sacecdkdmsdvgqnrsett';

export function desplegarPieza(ref, pieza) {
    if (!/^[a-z]{20}$/.test(ref) || ref === PROD) throw errorPropio('Negado: sólo se despliega en el entorno de pruebas');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'montado-'));
    try {
        for (const [rel, texto] of Object.entries(pieza.contenido.archivos)) {
            const abs = path.resolve(tmp, rel);
            // Algunas importan de `src/utils`: vale lo que caiga en esas dos carpetas.
            if (!['supabase/functions', 'src'].some((d) => abs.startsWith(path.join(tmp, d) + path.sep))) throw errorPropio('ruta inválida', rel);
            fs.mkdirSync(path.dirname(abs), { recursive: true });
            fs.writeFileSync(abs, texto);
        }
        const r = spawnSync('supabase', ['functions', 'deploy', pieza.nombre, '--project-ref', ref, '--use-api',
            ...(pieza.contenido.verify_jwt ? [] : ['--no-verify-jwt'])], { cwd: tmp, encoding: 'utf8' });
        if (r.status !== 0) throw errorPropio(r.error ? `el CLI no arrancó (${r.error.code})` : `el CLI terminó en ${r.status ?? r.signal}`, (r.stderr || r.stdout || 'no contestó').slice(-400));
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
