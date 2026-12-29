#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// Las cuatro operaciones del registro de auditoría
// ─────────────────────────────────────────────────────────────────────────────
//
//   desbloquear <area> "motivo"      abrir un área congelada, con motivo escrito
//   sellar <area> "evidencia"        volver a cerrarla después de verificar
//   recalcular                       derivar `pct` y `estado` de los ejes
//   sincronizar [archivo.json]       refrescar el snapshot de producción (sin archivo: la lee en vivo)
//
// Están en un archivo aparte del gate a propósito: el gate sólo LEE, y corre en
// el hook de pre-commit. Un script que escribe no tiene nada que hacer ahí — el
// día que un bug le haga tocar el registro durante un commit, el commit se
// llevaría un puntaje que nadie decidió.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';
import { AREAS, EJES, TOPE_SIN_SELLO } from '../auditoria/areas.mjs';
import { CLASES, RUTA_RESERVADAS, areaReservada, huellaDe, leerReservadas } from '../auditoria/reservadas.mjs';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRO = path.join(RAIZ, 'auditoria', 'registro.json');
const DESBLOQUEOS = path.join(RAIZ, 'auditoria', 'desbloqueos.json');
const SNAPSHOT = path.join(RAIZ, 'auditoria', 'snapshot-produccion.json');

const PESO_TOTAL = EJES.reduce((s, e) => s + e.peso, 0);
const hoy = () => new Date().toISOString().slice(0, 10);

const leer = (p, def) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return def; } };
const escribir = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
const morir = m => { console.error(`\n  ✗ ${m}\n`); process.exit(1); };

// El puntaje que sale de los doce ejes, sin el sello. Es lo que mide el TRABAJO
// verificable desde acá.
function brutoDe(e) {
    if (!e?.ejes) return 0;
    const suma = EJES.reduce((s, eje) => s + ((e.ejes[eje.id]?.pct ?? 0) * eje.peso), 0);
    return Math.round(suma / PESO_TOTAL);
}

// ── El sello era inalcanzable, y era un defecto de esta herramienta ──────────
// `pctDe` topaba en 95 sin sello, y `sellar` exigía llegar a 100. O sea que
// ningún área podía sellarse NUNCA: para llegar a 100 hacía falta el sello, y
// para el sello hacía falta llegar a 100. Se descubrió el 2026-08-24 al intentar
// sellar las tres áreas con corrida real medida.
//
// El modelo correcto es el que la regla siempre quiso decir: **los doce ejes en
// verde valen 95, y el sello —una corrida real en sala— es lo que completa el
// 100**. No es un sumando que se pueda compensar desde el escritorio; es la
// diferencia entre «construido» y «funciona», que es de lo que trata todo esto.
function pctDe(e) {
    if (!e?.ejes) return 0;
    const bruto = brutoDe(e);
    // El sello completa el 95 → 100, pero SÓLO mientras los ejes lo sigan
    // sosteniendo. Sin la segunda condición, un área sellada valía 100 aunque
    // después le bajaran un eje a 40 — lo cazó
    // `auditoriaGate.test.js › rechaza un pct escrito a mano`, que es
    // exactamente para lo que esa prueba existe. Un candado que protege algo
    // que ya no se cumple es peor que no tener candado, porque da confianza.
    return (e.sello_sala && bruto >= TOPE_SIN_SELLO) ? 100 : Math.min(bruto, TOPE_SIN_SELLO);
}

// El estado se DERIVA, nunca se escribe a mano. Escribirlo a mano es cómo un
// área termina «congelada» sin haber llegado a 100 — y el candado protegiendo
// algo que nadie verificó es peor que no tener candado, porque da confianza.
function estadoDe(e) {
    const p = pctDe(e);
    if (!e?.ejes || !Object.keys(e.ejes).length) return 'sin-auditar';
    if (p >= 100 && e.sello_sala) return 'congelado';
    if (p >= TOPE_SIN_SELLO) return 'completo';
    return 'en-curso';
}

const [cmd, ...resto] = process.argv.slice(2);

switch (cmd) {

// ── desbloquear ─────────────────────────────────────────────────────────────
case 'desbloquear': {
    const [areaId, ...motivoPartes] = resto;
    const motivo = motivoPartes.join(' ').trim();
    if (!areaId || !motivo) morir('Uso: npm run auditoria:desbloquear -- <area> "motivo por el que se toca"');
    if (!AREAS.some(a => a.id === areaId)) morir(`No existe el área «${areaId}». Son: ${AREAS.map(a => a.id).join(', ')}`);

    const registro = leer(REGISTRO, { areas: {} });
    const entrada = registro.areas[areaId];
    if (entrada?.estado !== 'congelado') {
        console.log(`\n  · «${areaId}» no está congelada (estado: ${entrada?.estado || 'sin-auditar'}). No hace falta desbloquear.\n`);
        break;
    }

    const d = leer(DESBLOQUEOS, { abiertos: [] });
    if (d.abiertos.some(x => x.area === areaId)) morir(`«${areaId}» ya está descongelada. Sellala antes de volver a abrirla.`);

    let sha = '(sin repo)';
    try { sha = execSync('git rev-parse --short HEAD', { cwd: RAIZ }).toString().trim(); } catch { /* */ }

    d.abiertos.push({
        area: areaId,
        motivo,
        desde: hoy(),
        commit_al_abrir: sha,
        pct_al_abrir: pctDe(entrada),
        // Qué hay que volver a mirar al cerrar. Por defecto TODO: acotarlo es
        // una decisión de quien audita, y tiene que quedar escrita.
        reverificar: EJES.map(e => e.id),
    });
    escribir(DESBLOQUEOS, d);

    registro.areas[areaId].estado = 'en-curso';
    registro.areas[areaId].descongelada_el = hoy();
    escribir(REGISTRO, registro);

    console.log(`\n  🔓 «${areaId}» descongelada.\n`);
    console.log(`     motivo: ${motivo}`);
    console.log(`     Al terminar:  npm run auditoria:sellar -- ${areaId} "qué se corrió"`);
    console.log(`     Hasta entonces, \`npm run gate:auditoria\` va a fallar. Es a propósito.\n`);
    break;
}

// ── sellar ──────────────────────────────────────────────────────────────────
case 'sellar': {
    const [areaId, ...evidenciaPartes] = resto;
    const evidencia = evidenciaPartes.join(' ').trim();
    if (!areaId || !evidencia) morir('Uso: npm run auditoria:sellar -- <area> "qué se corrió para verificarlo"');
    if (!AREAS.some(a => a.id === areaId)) morir(`No existe el área «${areaId}».`);

    const registro = leer(REGISTRO, { areas: {} });
    const entrada = registro.areas[areaId];
    if (!entrada) morir(`«${areaId}» no está en el registro. Auditala antes de sellarla.`);

    // Se mide el BRUTO y no el mostrado: el mostrado ya viene topado en 95 por no
    // tener sello, y compararlo contra 100 era la circularidad de arriba.
    const p = brutoDe(entrada);
    if (p < TOPE_SIN_SELLO) morir(
        `«${areaId}» está en ${p}% y el sello pide ${TOPE_SIN_SELLO}%. Lo que falta se puede medir desde acá.\n`
      + `    Los que más pesan de lo que falta: `
      + EJES.map(e => ({ e, p: entrada.ejes?.[e.id]?.pct ?? 0 }))
           .filter(x => x.p < TOPE_SIN_SELLO)
           .sort((x, y) => (y.e.peso * (TOPE_SIN_SELLO - y.p)) - (x.e.peso * (TOPE_SIN_SELLO - x.p)))
           .slice(0, 4).map(x => `${x.e.id}(${x.p}%, peso ${x.e.peso})`).join(', ')
    );

    entrada.verificaciones = entrada.verificaciones || [];
    entrada.verificaciones.push({ fecha: hoy(), evidencia });
    entrada.estado = 'congelado';
    delete entrada.descongelada_el;
    entrada.pct = p;
    escribir(REGISTRO, registro);

    const d = leer(DESBLOQUEOS, { abiertos: [] });
    d.abiertos = d.abiertos.filter(x => x.area !== areaId);
    escribir(DESBLOQUEOS, d);

    console.log(`\n  🔒 «${areaId}» sellada al ${p}%.\n     ${evidencia}\n`);
    break;
}

// ── recalcular ──────────────────────────────────────────────────────────────
case 'recalcular': {
    const registro = leer(REGISTRO, { areas: {} });
    const d = leer(DESBLOQUEOS, { abiertos: [] });
    const abiertas = new Set(d.abiertos.map(x => x.area));
    const cambios = [];

    for (const area of AREAS) {
        const e = registro.areas[area.id] ||= { ejes: {}, sello_sala: null, hallazgos: [] };
        const antesPct = e.pct, antesEstado = e.estado;
        e.pct = pctDe(e);
        // Un área con desbloqueo abierto NO vuelve sola a «congelado» aunque el
        // puntaje dé 100: el sello lo pone `sellar`, que exige escribir qué se
        // corrió. Si recalcular pudiera congelar, la verificación de después
        // sería opcional — que es justo lo que el candado existe para impedir.
        e.estado = abiertas.has(area.id) ? 'en-curso' : estadoDe(e);
        if (e.pct !== antesPct || e.estado !== antesEstado)
            cambios.push(`${area.id}: ${antesPct ?? '—'}% ${antesEstado ?? '—'} → ${e.pct}% ${e.estado}`);
    }
    registro.recalculado = hoy();
    escribir(REGISTRO, registro);
    console.log(cambios.length ? `\n  ${cambios.length} cambio(s):\n` + cambios.map(x => `    ${x}`).join('\n') + '\n'
                               : '\n  Sin cambios.\n');
    break;
}

// ── sincronizar ─────────────────────────────────────────────────────────────
case 'sincronizar': {
    // Sin archivo, lee producción directo (2026-10-21). Armarlo a mano era el
    // paso que nadie repetía: la foto llegó a tener 57 días. El archivo sigue
    // aceptándose para cuando no hay canal.
    const origen = resto[0];
    let datos;
    if (origen) datos = leer(path.resolve(origen), null);
    else {
        const { leerCatalogoDeProduccion } = await import('./lib/catalogo-produccion.mjs');
        try { datos = await leerCatalogoDeProduccion(); }
        catch (e) { morir(`No se pudo leer producción: ${e.message}\n    Alternativa: npm run auditoria:sincronizar -- <archivo.json>`); }
    }
    if (!datos?.tablas || !datos?.crons) morir('El archivo tiene que traer `tablas` y `crons`.');
    // La foto se commitea: las reservadas no se escriben, sólo se dice cuántas son.
    const reservadas = leerReservadas();
    const antes = datos.tablas.length + datos.crons.length;
    datos.tablas = datos.tablas.filter(t => !areaReservada(reservadas, 'tablas', t));
    datos.crons = datos.crons.filter(c => !areaReservada(reservadas, 'crons', c));
    const fuera = antes - datos.tablas.length - datos.crons.length;
    if (fuera) console.log(`\n  ${fuera} pieza(s) reservada(s) quedaron fuera de la foto.`);
    escribir(SNAPSHOT, {
        generado: new Date().toISOString(),
        tablas: datos.tablas.sort(),
        crons: datos.crons.sort(),
        // Lo que se puede tocar SIN iniciar sesión. Se guarda en el mismo
        // snapshot porque se mide en la misma corrida: separarlo garantiza que
        // uno de los dos se quede viejo.
        anon: datos.anon ? { funciones: (datos.anon.funciones || []).sort(), tablas: (datos.anon.tablas || []).sort() } : undefined,
    });
    console.log(`\n  ✓ Snapshot actualizado: ${datos.tablas.length} tablas, ${datos.crons.length} crons`
        + (datos.anon ? `, superficie anon: ${(datos.anon.funciones || []).length} funciones y ${(datos.anon.tablas || []).length} tablas.` : '.') + '\n');
    break;
}

// ── reservar ────────────────────────────────────────────────────────────────
case 'reservar': {
    const [area, clase, ...piezas] = resto;
    if (!AREAS.some(a => a.id === area)) morir(`No existe el área «${area}».`);
    if (!CLASES.includes(clase) || !piezas.length) morir(`Uso: npm run auditoria:reservar -- <area> <${CLASES.join('|')}> <nombre> […]`);
    const r = leer(RUTA_RESERVADAS, {});
    r[clase] = { ...r[clase], ...Object.fromEntries(piezas.map(n => [huellaDe(n), area])) };
    // Ordenadas por huella: el orden de carga no dice nada.
    r[clase] = Object.fromEntries(Object.entries(r[clase]).sort(([a], [b]) => a.localeCompare(b)));
    escribir(RUTA_RESERVADAS, r);
    console.log(`\n  ✓ ${piezas.length} huella(s) de ${clase} en ${area}.\n`);
    break;
}

default:
    console.log(`
  Registro de auditoría del portal

    npm run auditoria                              informe por área
    npm run auditoria:desbloquear -- <area> "..."  abrir un área congelada
    npm run auditoria:sellar -- <area> "..."       volver a cerrarla tras verificar
    npm run auditoria:recalcular                   derivar pct y estado de los ejes
    npm run auditoria:reservar -- <area> <clase> <nombre> […]  declarar por huella
    npm run auditoria:sincronizar                  refrescar el snapshot leyendo producción

  Áreas: ${AREAS.map(a => a.id).join(', ')}
`);
}
