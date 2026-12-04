#!/usr/bin/env node
// Reporte de existencias y precios para la SRS, «Proceso especial de cadenas»
// (2026-12-04). Sólo lee el portal; no toca la página de la SRS.
//
//   . ~/.config/portal-farmalasa/srs.env
//   node scripts/srs/reporte-cadenas.mjs --salida reporte.csv --uso uso.json
//
// `uso.json` = { "<producto>:<factor>": viñeta }: con dos listas activas del
// mismo tamaño, la que más se usó al vender en 60 días (la línea de venta cuyo
// precio sólo está en una de las dos). Sin él se elige por existencia, y el
// 2026-12-04 eso declaraba la lista en desuso en 129 productos.
//
// Una fila por SKU y farmacia con existencia (Ejemplo 1 de la SRS). La existencia y el precio
// van en la presentación que se homologó, con IVA: viñeta = consumidor,
// descuento 1 = con descuento (lo decidió el usuario el 2026-12-04). Se genera
// el mismo día que se manda.
import fs from 'node:fs';
import { convertir, factorDeDetalle } from './cargaMercado.mjs';

const FARMACIAS = { E10F2098: 1, E10F3086: 2, E10F3144: 3, E10F3445: 4, E10F81148: 7, E10F1627: 5 };

// En rojo en la homologación: «No se encontró en catálogo SRS».
const SIN_HOMOLOGAR = new Set([155, 159, 161, 169, 170, 285, 286, 939, 945, 947, 948, 1002, 1451, 2014, 2250, 2445, 2554, 2655, 2786,
    2854, 2898, 3341, 3465, 3526, 3548, 3561, 3690, 4457, 4463, 4509, 4557, 4593, 4645, 4704, 4730, 4774, 4791, 4901, 4935]);

// Lo que `convertir` no puede decidir solo: cuántas unidades chicas del portal
// trae UNA presentación homologada.
const UNIDADES = {
    // Nuestra unidad ya es la presentación completa.
    186: 1, 191: 1, 193: 1, 820: 1, 840: 1, 955: 1, 1003: 1, 1895: 1, 2049: 1, 2173: 1, 2501: 1, 2579: 1, 2656: 1, 3144: 1, 3243: 1, 3325: 1,
    3369: 1, 3531: 1, 3586: 1, 3640: 1, 3644: 1, 3658: 1, 3718: 1, 3723: 1, 4058: 1, 4345: 1, 4390: 1, 4505: 1, 4789: 1,
    // Se homologaron a la presentación que vendemos, no a la caja que decía la guía.
    123: 1, 2058: 1, 2111: 1, 2129: 1, 2506: 1, 3178: 1, 3596: 1, 3650: 1, 3699: 1, 3716: 1, 4439: 1, 4646: 1, 4753: 1,
    // Nosotros vendemos una parte de la caja.
    1990: 10, 2771: 50, 3034: 3, 3062: 100, 3119: 25, 3150: 5, 3518: 25, 4946: 3, 5239: 20 / 30,
};

// La viñeta está mal en el portal ($5 la unidad, se vende a $1): no se declara
// hasta corregirla. Sin existencia en ninguna farmacia al 2026-12-04.
const PRECIO_POR_CORREGIR = new Set([3062]);

// Agregados a mano en el catálogo de la SRS después de enviarlo: no tienen
// pareja en el portal. Su presentación va en UNIDADES.
const AGREGADOS = { 4345: 'ACIDO FUCIDICO 2% CREMA MK' };

// Cetradol: su «1X1» con existencia es la presentación CAJA de 10, no la tableta
// suelta (revisado 2026-12-04; si vuelve a haber UNIDAD 1X1, quitarlo de aquí).
const UNO_ES_CAJA = { 5131: '1X10' };

const i = process.argv.indexOf('--salida');
const salida = i > 0 ? process.argv[i + 1] : 'reporte-srs.csv';
const u = process.argv.indexOf('--uso');
const enUso = u > 0 ? JSON.parse(fs.readFileSync(process.argv[u + 1], 'utf8')) : {};
if (u < 0) console.warn('⚠ Sin --uso: los productos con dos precios pueden salir con la lista en desuso.');
const env = Object.fromEntries(fs.readFileSync('.env', 'utf8').split('\n').map(l => l.match(/^(\w+)=(.*)$/)).filter(Boolean).map(m => [m[1], m[2].trim()]));
const r2 = (n) => Math.round(n * 100) / 100;
const agrupar = (filas, k) => { const m = new Map(); for (const f of filas) { if (!m.has(f[k])) m.set(f[k], []); m.get(f[k]).push(f); } return m; };

async function datos(erp) {
    const res = await fetch(`${env.VITE_SUPABASE_URL}/functions/v1/srs-datos-mercado`, {
        method: 'POST', signal: AbortSignal.timeout(140_000),
        headers: { Authorization: `Bearer ${env.VITE_SUPABASE_ANON_KEY}`, apikey: env.VITE_SUPABASE_ANON_KEY, 'x-carga-secreto': process.env.SRS_CARGA_SECRETO, 'Content-Type': 'application/json' },
        body: JSON.stringify({ accion: 'datos_carga', erp_sucursal_id: erp }),
    });
    const j = await res.json();
    if (!j.ok) throw new Error(`datos_carga ${erp}: ${res.status} ${j.error}`);
    return j;
}

const porFarmacia = {};
for (const [codigo, erp] of Object.entries(FARMACIAS)) {
    const d = await datos(erp);
    for (const x of d.inventario) if (UNO_ES_CAJA[x.erp_product_id]) x.detalle = UNO_ES_CAJA[x.erp_product_id];
    porFarmacia[codigo] = { pares: d.pares, precios: agrupar(d.precios, 'product_id'), inventario: agrupar(d.inventario, 'erp_product_id') };
}
const base = Object.values(porFarmacia)[0];

// Hay productos con dos presentaciones activas del mismo tamaño y distinto
// precio («1x1» y «1X1»). Manda la que se usa al vender; sin ventas, la que
// tiene existencia; sin existencia, la más nueva.
function ordenarPrecios(id) {
    const hay = {};
    for (const f of Object.values(porFarmacia)) for (const x of f.inventario.get(id) ?? []) hay[x.detalle] = (hay[x.detalle] ?? 0) + Number(x.cantidad);
    const usada = (p) => Number(enUso[`${id}:${Number(p.factor)}`] === Number(p.vineta));
    return [...(base.precios.get(id) ?? [])].reverse().sort((a, b) => usada(b) - usada(a) || (hay[b.descripcion] ?? 0) - (hay[a.descripcion] ?? 0));
}

const filas = []; const faltan = []; const dobles = []; const control = {};
const yaEstan = new Set(base.pares.map(p => p.product_id));
const agregados = Object.entries(AGREGADOS).map(([id, nombre]) => ({ product_id: Number(id), products: { nombre } })).filter(p => !yaEstan.has(p.product_id));
for (const par of [...base.pares, ...agregados]) {
    const id = par.product_id;
    if (SIN_HOMOLOGAR.has(id) || PRECIO_POR_CORREGIR.has(id)) continue;
    const precios = ordenarPrecios(id);
    const tam = new Map(); for (const p of precios) tam.set(p.factor, (tam.get(p.factor) ?? new Set()).add(Number(p.vineta)));
    if ([...tam.values()].some(s => s.size > 1)) dobles.push(id);
    const producto = { nombre: par.products?.nombre, principio_activo: par.products?.principio_activo, laboratorio: par.products?.laboratorios?.nombre };
    for (const [codigo, f] of Object.entries(porFarmacia)) {
        const inventario = f.inventario.get(id) ?? [];
        let r;
        if (UNIDADES[id]) {
            const u = UNIDADES[id];
            const p = precios.find(x => Number(x.factor) === u && Number(x.vineta) > 0) ?? precios.find(x => Number(x.factor) === 1 && Number(x.vineta) > 0);
            const chicas = Math.max(0, inventario.reduce((s, x) => s + Number(x.cantidad) * factorDeDetalle(x.detalle), 0));
            const e = u / Number(p.factor);
            const precio = r2(Number(p.vineta) * e);
            r = { ok: true, existencia: r2(chicas / u), precio, conDescuento: Math.min(precio, r2(Number(p.descuento_1) * e) || precio) };
        } else r = convertir({ producto, pareja: par, precios, inventario });
        if (!r.ok || !Number.isFinite(r.existencia) || !(r.precio > 0)) { faltan.push(`${id} ${producto.nombre} ${codigo}: ${r.motivo ?? 'número inválido'}`); continue; }
        // Sin existencia en esa farmacia no se declara (usuario, 2026-12-04).
        if (r.existencia > 0) filas.push([id, r.existencia, r.precio, r.conDescuento, codigo]);
        else if (inventario.some(x => Number(x.cantidad) > 0)) faltan.push(`${id} ${producto.nombre} ${codigo}: tiene existencia y salió en 0`);
        const c = control[codigo] ??= { skus: 0, conExistencia: 0, reporte: 0, portal: 0 };
        c.skus++; if (r.existencia > 0) c.conExistencia++;
        const portal = inventario.reduce((s, x) => s + Number(x.cantidad) * Number((precios.find(p => p.descripcion === x.detalle) ?? precios.find(p => Number(p.factor) === factorDeDetalle(x.detalle)))?.vineta ?? 0), 0);
        c.reporte += r.existencia * r.precio; c.portal += portal;
        if (Math.abs(r.existencia * r.precio - portal) > Math.max(5, portal * 0.15)) console.log(`  revisar ${codigo} ${id} ${producto.nombre}: reporte $${r2(r.existencia * r.precio)} · portal $${r2(portal)}`);
    }
}
fs.writeFileSync(salida, ['SKU,Existencias,Precio a consumidor,Precio a consumidor con descuento,Código de Establecimiento', ...filas.map(f => f.join(','))].join('\n') + '\n');
console.table(Object.fromEntries(Object.entries(control).map(([k, c]) => [k, { ...c, reporte: r2(c.reporte), portal: r2(c.portal) }])));
console.log(`${filas.length} filas · con dos precios del mismo tamaño: ${dobles.length} · sin resolver: ${faltan.length}`);
for (const f of faltan) console.log('  ', f);
