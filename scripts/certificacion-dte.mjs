#!/usr/bin/env node
/**
 * Las pruebas mínimas de Hacienda para que la farmacia emita desde el portal
 * (Manual Funcional v2.0, §XXIV; docs/hacienda/README.md):
 *
 *   90 facturas · 75 créditos fiscales · 50 notas de crédito ·
 *   25 sujeto excluido · 5 invalidaciones · 5 avisos de contingencia = 250
 *
 * Sólo cuentan las que Hacienda SELLA. Todo va por `emision-dte`, que está
 * fija al ambiente de pruebas (00): este script no puede tocar producción.
 *
 * Se puede cortar y volver a correr: antes de mandar nada cuenta lo que ya
 * está sellado (`es_prueba_certificacion`) y manda sólo lo que falta.
 *
 * Uso (con la sesión de alguien que edita Facturación y tiene DUI en su ficha):
 *   PORTAL_CORREO=… PORTAL_CLAVE=… node scripts/certificacion-dte.mjs
 *     --sucursal=27      la sucursal que emite (default 27, Salud 3, casa matriz)
 *     --seco             muestra lo que falta y un ejemplo de cada pedido, sin mandar
 *     --solo=01          sólo ese tipo (01, 03, 05, 14, invalidacion, contingencia)
 *     --max=10           como mucho N envíos en esta corrida
 *
 * Requisitos antes de correrlo en serio: los secretos FARM_MH_* de PRUEBAS
 * cargados en la función, y (para invalidación y contingencia) los códigos de
 * Hacienda de la sucursal y su caja (`cod_estable_mh`, `cod_punto_venta_mh`).
 */
import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { pedido } from './certificacion-dte/pedidos.mjs';

const arg = (n, d = null) => {
  const a = process.argv.find((x) => x === `--${n}` || x.startsWith(`--${n}=`));
  if (!a) return d;
  return a.includes('=') ? a.slice(a.indexOf('=') + 1) : true;
};
const SUCURSAL = Number(arg('sucursal', 27));
const SECO = arg('seco') === true;
const SOLO = arg('solo');
const MAX = Number(arg('max', Infinity));

const META = { '01': 90, '03': 75, '05': 50, '14': 25, invalidacion: 5, contingencia: 5 };

// ── Sesión y conteo ─────────────────────────────────────────────────────────

const env = Object.fromEntries(fs.readFileSync('.env', 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#'))
  .map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')]; }));
const sb = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_ANON_KEY, { auth: { persistSession: false } });

async function contar() {
  const { data: est, error: e1 } = await sb.from('emision_establecimientos').select('id').eq('branch_id', SUCURSAL).single();
  if (e1) throw new Error(`la sucursal ${SUCURSAL} no emite desde el portal: ${e1.message}`);
  const { data: docs, error: e2 } = await sb.from('emision_documentos')
    .select('id, tipo, estado, json').eq('establecimiento_id', est.id).eq('es_prueba_certificacion', true)
    .in('estado', ['sellado', 'invalidado']).order('id').limit(999);
  if (e2) throw new Error(`contar documentos: ${e2.message}`);
  const { count: avisos, error: e3 } = await sb.from('emision_contingencias')
    .select('id', { count: 'exact', head: true }).eq('establecimiento_id', est.id).eq('ambiente', '00').eq('estado', 'recibido');
  if (e3) throw new Error(`contar avisos: ${e3.message}`);
  const hechos = { '01': 0, '03': 0, '05': 0, '14': 0, invalidacion: 0, contingencia: avisos ?? 0 };
  for (const d of docs) {
    hechos[d.tipo] = (hechos[d.tipo] ?? 0) + 1;
    if (d.estado === 'invalidado') hechos.invalidacion += 1;
  }
  // Los créditos fiscales sellados que todavía no tienen nota: ahí van las notas.
  const conNota = new Set(docs.filter((d) => d.tipo === '05').map((d) => d.json?.documentoRelacionado?.[0]?.numeroDocumento));
  const ccfLibres = docs.filter((d) => d.tipo === '03' && d.estado === 'sellado' && !conNota.has(d.json?.identificacion?.codigoGeneracion))
    .map((d) => {
      const c = d.json.cuerpoDocumento[0];
      return { id: d.id, primero: { codigo: c.codigo, descripcion: c.descripcion, precio: c.precioUni, cantidad: c.cantidad, descuento: c.montoDescu } };
    });
  const facturasSelladas = docs.filter((d) => d.tipo === '01' && d.estado === 'sellado').map((d) => d.id);
  return { hechos, ccfLibres, facturasSelladas };
}

async function llamar(cuerpo) {
  const { data, error } = await sb.functions.invoke('emision-dte', {
    body: { ...cuerpo, branch_id: SUCURSAL, prueba_certificacion: true },
  });
  if (error) {
    let detalle = error.message;
    try { detalle = (await error.context.json()).error ?? detalle; } catch { /* sin cuerpo */ }
    return { estado: 'error', error: detalle };
  }
  return data;
}

// ── Corrida ─────────────────────────────────────────────────────────────────

if (!SECO) {
  if (!process.env.PORTAL_CORREO || !process.env.PORTAL_CLAVE) {
    console.error('Falta la sesión: PORTAL_CORREO=… PORTAL_CLAVE=… node scripts/certificacion-dte.mjs');
    process.exit(1);
  }
}
if (process.env.PORTAL_CORREO) {
  const { error } = await sb.auth.signInWithPassword({ email: process.env.PORTAL_CORREO, password: process.env.PORTAL_CLAVE });
  if (error) { console.error(`No se pudo iniciar sesión: ${error.message}`); process.exit(1); }
}

const estado = process.env.PORTAL_CORREO ? await contar() : { hechos: { '01': 0, '03': 0, '05': 0, '14': 0, invalidacion: 0, contingencia: 0 }, ccfLibres: [], facturasSelladas: [] };
const falta = Object.fromEntries(Object.entries(META).map(([k, m]) => [k, Math.max(0, m - estado.hechos[k])]));
console.log('Sellado / meta:');
for (const k of ['01', '03', '05', '14', 'invalidacion', 'contingencia']) console.log(`  ${k.padEnd(13)} ${String(estado.hechos[k]).padStart(3)} / ${META[k]}`);

if (SECO) {
  console.log('\nEjemplos de lo que se manda:');
  console.log(JSON.stringify(pedido['01'](0), null, 2));
  console.log(JSON.stringify(pedido['03'](0), null, 2));
  console.log(JSON.stringify(pedido['14'](0), null, 2));
  process.exit(0);
}

let enviados = 0;
const resumen = { sellados: 0, rechazados: 0, otros: 0 };
const anotar = (etiqueta, r) => {
  enviados += 1;
  if (r.estado === 'sellado' || r.invalidado || r.sellados) resumen.sellados += 1;
  else if (r.estado === 'rechazado') resumen.rechazados += 1;
  else resumen.otros += 1;
  const nota = r.error ?? r.aviso ?? r.mensaje ?? '';
  const obs = (r.observaciones ?? []).join(' · ');
  console.log(`${etiqueta.padEnd(16)} ${String(r.estado ?? '').padEnd(12)} ${r.numero_control ?? ''} ${nota} ${obs}`.trimEnd());
};
const quiere = (k) => (!SOLO || SOLO === k) && falta[k] > 0 && enviados < MAX;
const parar = (r) => r.estado === 'error' || r.estado === 'sin_firmar' || (r.estado === 'firmado' && r.aviso);

// Primero los créditos fiscales (las notas los necesitan), después el resto.
for (const tipo of ['03', '01', '14']) {
  for (let i = 0; quiere(tipo) && i < falta[tipo]; i++) {
    const r = await llamar(pedido[tipo](i));
    anotar(`${tipo} #${estado.hechos[tipo] + i + 1}`, r);
    if (parar(r)) { console.error('\nSe detiene: arregla lo de arriba y vuelve a correrlo.'); process.exit(1); }
  }
}
if (quiere('05')) {
  const { ccfLibres } = await contar();
  const n = Math.min(falta['05'], ccfLibres.length);
  if (n < falta['05']) console.log(`Hay ${ccfLibres.length} créditos fiscales libres para ${falta['05']} notas: faltan créditos fiscales.`);
  for (let i = 0; i < n && enviados < MAX; i++) {
    const r = await llamar(pedido['05'](i, ccfLibres[i]));
    anotar(`05 #${estado.hechos['05'] + i + 1}`, r);
    if (parar(r)) { console.error('\nSe detiene.'); process.exit(1); }
  }
}
if (quiere('invalidacion')) {
  // Se invalidan facturas selladas «por rescindir la operación» (tipo 2): no
  // piden documento de reemplazo.
  const { facturasSelladas } = await contar();
  for (let i = 0; i < falta.invalidacion && i < facturasSelladas.length && enviados < MAX; i++) {
    const r = await llamar({ accion: 'invalidar', documento_id: facturasSelladas[facturasSelladas.length - 1 - i], tipo: 2, motivo: 'Prueba de certificación' });
    anotar(`invalidación #${estado.hechos.invalidacion + i + 1}`, r);
    if (r.estado === 'error') { console.error('\nSe detiene.'); process.exit(1); }
  }
}
if (quiere('contingencia')) {
  // Cada aviso cuenta por separado: una factura emitida en contingencia
  // (tipo 1, Hacienda no disponible) y su aviso, cinco veces.
  for (let i = 0; i < falta.contingencia && enviados < MAX; i++) {
    const e = await llamar({ ...pedido['01'](i), contingencia: { tipo: 1 } });
    anotar(`contingencia doc`, e);
    if (e.estado !== 'contingencia') { console.error('\nSe detiene: el documento no quedó en contingencia.'); process.exit(1); }
    const r = await llamar({ accion: 'enviar_contingencia' });
    anotar(`contingencia #${estado.hechos.contingencia + i + 1}`, { ...r, estado: r.avisos?.[0]?.estado ?? r.estado, mensaje: r.avisos?.[0]?.mensaje });
    if (r.estado === 'error' || r.avisos?.[0]?.estado !== 'recibido') { console.error('\nSe detiene.'); process.exit(1); }
  }
}

console.log(`\n${enviados} envíos · ${resumen.sellados} sellados · ${resumen.rechazados} rechazados · ${resumen.otros} otros`);
