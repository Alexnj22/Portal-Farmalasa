/**
 * Piezas de la base que ya tienen área pero cuyo nombre no va en el repositorio:
 * se declara por huella mientras su migración no se archive. Al archivarla, la
 * función pasa a `funciones.json`, y la tabla o la tarea, a `areas.mjs`.
 *
 *   npm run auditoria:reservar -- <area> <funciones|tablas|crons> <nombre> [nombre …]
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const RUTA_RESERVADAS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'reservadas.json');
export const CLASES = ['funciones', 'tablas', 'crons'];

export const huellaDe = (nombre) => createHash('sha256').update(String(nombre)).digest('hex').slice(0, 16);

export function leerReservadas(ruta = RUTA_RESERVADAS) {
    if (!fs.existsSync(ruta)) return { funciones: {}, tablas: {}, crons: {} };
    const r = JSON.parse(fs.readFileSync(ruta, 'utf8'));
    return Object.fromEntries(CLASES.map(c => [c, r[c] || {}]));
}

/** El área de una pieza reservada, o `null`. */
export const areaReservada = (reservadas, clase, nombre) => reservadas[clase]?.[huellaDe(nombre)] ?? null;
