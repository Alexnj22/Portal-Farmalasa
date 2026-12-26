/**
 * Contar entre varios (2026-12-26): quién tiene abierto qué, y cómo se dice que
 * otra persona ya contó un producto. Sin pantallas ni conexión: el canal vive
 * en `src/data/conteoEnVivo.js`.
 */
import { formatQty } from './formatNumber';
import { shortEmployeeName } from './nameUtils';
import { esLoteGenerico } from './unidadesInventario';

// Quien dejó un producto abierto y se fue a otra cosa no está contando.
export const OLVIDADO_MS = 10 * 60_000;

/** `[{ aparato, quien, producto, desde }]` con el mensaje aplicado. No cambia la lista si no dice nada nuevo. */
export function conMensaje(gente, { d, q, a, p } = /** @type {any} */ ({}), ahora = Date.now()) {
    if (!d || !q) return gente;
    const antes = gente.find((x) => x.aparato === d);
    // «Contó» suelta ese producto, no el siguiente si ya lo abrió.
    const producto = a === 'abre' && Number(p) > 0 ? Number(p) : a === 'conto' && antes?.producto !== Number(p) ? antes?.producto ?? null : null;
    if (antes && antes.producto === producto && antes.quien === q && a !== 'abre') return gente;
    return [...gente.filter((x) => x.aparato !== d), { aparato: d, quien: q, producto, desde: a === 'conto' && producto ? antes.desde : ahora }];
}
/** Deja sólo a los que siguen conectados: `[{ d, q }]`. */
export function conPresentes(gente, presentes, ahora = Date.now()) {
    const vistos = new Map(presentes.filter((x) => x?.d && x?.q).map((x) => [x.d, x.q]));
    const quedan = gente.filter((x) => vistos.has(x.aparato));
    const nuevos = [...vistos].filter(([d]) => !gente.some((x) => x.aparato === d)).map(([d, q]) => ({ aparato: d, quien: q, producto: null, desde: ahora }));
    return !nuevos.length && quedan.length === gente.length ? gente : [...quedan, ...nuevos];
}
const vigente = (x, ahora) => x.producto && ahora - x.desde < OLVIDADO_MS;
/** Los otros que tienen ese producto abierto ahora: ids, sin repetir y sin mí. */
export const loTienenAbierto = (gente, producto, yo, ahora = Date.now()) => (producto
    ? [...new Set(gente.filter((x) => vigente(x, ahora) && x.producto === Number(producto) && x.quien !== yo).map((x) => x.quien))] : []);
/** Una fila por persona, sin mí: `[{ quien, producto }]`, primero quien tiene algo abierto. */
export function quienCuentaQue(gente, yo, ahora = Date.now()) {
    const por = new Map();
    for (const x of gente) {
        if (x.quien === yo) continue;
        const producto = vigente(x, ahora) ? x.producto : null;
        if (!por.has(x.quien) || (producto && !por.get(x.quien))) por.set(x.quien, producto);
    }
    return [...por].map(([quien, producto]) => ({ quien, producto })).sort((a, b) => Number(!a.producto) - Number(!b.producto));
}

/** «hace 5 minutos», «hace un momento», «ayer». */
export function haceCuanto(iso, ahora = Date.now()) {
    const min = Math.max(0, Math.floor((ahora - new Date(iso).getTime()) / 60_000));
    if (!Number.isFinite(min)) return '';
    if (min < 1) return 'hace un momento';
    if (min < 60) return `hace ${min} ${min === 1 ? 'minuto' : 'minutos'}`;
    const h = Math.floor(min / 60);
    if (h < 24) return `hace ${h} ${h === 1 ? 'hora' : 'horas'}`;
    const d = Math.floor(h / 24);
    return `hace ${d} ${d === 1 ? 'día' : 'días'}`;
}

const lotePlano = (l) => (esLoteGenerico(l) ? '' : String(l ?? '').trim().toUpperCase());
const nombre = (x) => (x.nombre ? shortEmployeeName(x.nombre) : 'Otra persona');

/** «Carlos lo está contando ahora.» */
export const textoDeAbierto = (nombres) => (nombres.length ? `${nombres.length > 1 ? `${nombres.slice(0, -1).join(', ')} y ${nombres.at(-1)} lo están` : `${nombres[0]} lo está`} contando ahora.` : null);

/**
 * «Ana ya contó 12 del lote X en Vitrina, hace 5 minutos.» Una frase por
 * persona, lote y zona. Sin `cantidad` (conteo a ciegas) sólo dice que lo contó.
 * `lineas`: `[{ quien, nombre, cantidad, presentacion, lote, zona, cuando }]`.
 */
export function textosDeYaContado(lineas, ahora = Date.now()) {
    const grupos = new Map();
    for (const l of lineas ?? []) {
        const k = [l.quien, lotePlano(l.lote), l.zona ?? '', l.presentacion ?? ''].join('|');
        const g = grupos.get(k);
        if (!g) grupos.set(k, { ...l });
        else {
            g.cantidad = g.cantidad == null || l.cantidad == null ? null : Number(g.cantidad) + Number(l.cantidad);
            if (String(l.cuando) > String(g.cuando)) g.cuando = l.cuando;
        }
    }
    return [...grupos.values()].sort((a, b) => String(b.cuando).localeCompare(String(a.cuando))).map((g) => {
        const lote = lotePlano(g.lote);
        const cuanto = g.cantidad == null ? 'ya lo contó' : `ya contó ${formatQty(g.cantidad)}`;
        const de = lote ? (g.cantidad == null ? `, lote ${lote}` : ` del lote ${lote}`) : '';
        return `${nombre(g)} ${cuanto}${de}${g.zona ? ` en ${g.zona}` : ''}, ${haceCuanto(g.cuando, ahora)}.`;
    });
}

/**
 * Lo mismo que se va a guardar, ya contado por OTRA persona: producto,
 * presentación y lote, y la misma zona si la hay. En otra zona es otro montón.
 */
export function repetidoDeOtra(lineas, linea, yo) {
    const mismo = (a, b) => String(a ?? '').trim().toUpperCase() === String(b ?? '').trim().toUpperCase();
    return (lineas ?? []).filter((x) => x.quien && x.quien !== yo && mismo(x.presentacion, linea.presentacion)
        && lotePlano(x.lote) === lotePlano(linea.lote)
        && (!x.vence || !linea.vence || String(x.vence).slice(0, 7) === String(linea.vence).slice(0, 7))
        && (!x.zona_id || !linea.zona_id || Number(x.zona_id) === Number(linea.zona_id))
        && (!x.ubicacion_id || !linea.ubicacion_id || Number(x.ubicacion_id) === Number(linea.ubicacion_id)));
}

/**
 * Al guardar: ¿otra persona ya contó esto mismo? `{ confirmado, pregunta }`.
 *
 * `confirmado` se guarda con lo contado: `false` = no se sabía de nadie más, así
 * que si al llegar resulta repetido, queda para revisarlo antes de cerrar.
 * `pregunta`: `{ titulo, detalle, total, antes, puedeCorregir }`. `total` va null
 * si quien cuenta no puede ver cuánto contó la otra persona.
 *
 * `lineas`: lo leído del producto (`ya contado`). `aqui`: lo de otras personas que
 * la pantalla ya tenía. `corregir`: la línea propia que se reemplaza.
 */
export function repetidoAlGuardar({ lineas = [], aqui = [], linea, yo, corregir = null, dirige = false, donde = null, ahora = Date.now() }) {
    const id = corregir?.id ?? null;
    const guardada = id ? lineas.find((x) => x.id === id) ?? corregir : corregir;
    // Cambiar la cantidad de lo propio no vuelve a preguntar: vale lo ya contestado.
    if (corregir && repetidoDeOtra([{ ...corregir, quien: 'yo' }], linea, null).length) return { confirmado: guardada.confirmado ?? false, pregunta: null };
    const leidas = repetidoDeOtra(lineas, linea, yo).filter((x) => !id || x.id !== id);
    const antes = [...leidas, ...aqui.filter((x) => x.quien !== yo && (!id || x.id !== id) && !leidas.some((y) => y.id && y.id === x.id))];
    if (!antes.length) return { confirmado: false, pregunta: null };
    antes.sort((a, b) => String(b.cuando).localeCompare(String(a.cuando)));
    const ve = (dirige || leidas.some((x) => x.cantidad != null)) && antes.every((x) => x.cantidad != null);
    const total = ve ? antes.reduce((s, x) => s + Number(x.cantidad), 0) : null;
    const quienes = [...new Set(antes.map(nombre))];
    const varias = quienes.length > 1;
    const sujeto = varias ? `${quienes.slice(0, -1).join(', ')} y ${quienes.at(-1)}` : quienes[0];
    return {
        confirmado: true,
        pregunta: {
            titulo: total == null ? `${sujeto} ya lo ${varias ? 'contaron' : 'contó'}` : `${sujeto} ya ${varias ? 'contaron' : 'contó'} ${formatQty(total)}`,
            detalle: [`Es el mismo producto${lotePlano(linea.lote) ? ' y lote' : ''}${donde ? ` en ${donde}` : ''}, ${haceCuanto(antes[0].cuando, ahora)}.`,
                total == null ? null : `Si sumas, quedan ${formatQty(total + Number(linea.cantidad))}.`].filter(Boolean).join(' '),
            total, antes, // Lo contado en la lista de siempre no es una captura: no hay qué reemplazar.
            puedeCorregir: !!dirige && antes.every((x) => x.id || x.clave),
        },
    };
}

/** La lista de siempre: lo que contesta la base cuando otra persona guardó primero ese renglón. */
export function preguntaDeLaLista({ nombre: quien, cantidad = null, cuando }, nueva, ahora = Date.now()) {
    const n = quien ? shortEmployeeName(quien) : 'Otra persona';
    return {
        titulo: cantidad == null ? `${n} ya lo contó` : `${n} ya contó ${formatQty(cantidad)}`,
        detalle: `Fue ${haceCuanto(cuando, ahora)}. Si es otro estante, suma lo tuyo. Si corriges, vale sólo lo tuyo${cantidad == null ? '' : `: ${formatQty(nueva)}`}.`,
        sumar: cantidad == null ? 'Sumar' : `Sumar: quedan ${formatQty(Number(cantidad) + Number(nueva))}`,
        corregir: `Corregir: quedan ${formatQty(nueva)}`,
    };
}

/**
 * La lista de siempre: una suma cuya respuesta se perdió pudo haber entrado. Si
 * se repite sin decirlo, la base ve un renglón propio y lo pisa: 10 de Ana más 5
 * quedaban en 5. `pendientes` (Map) la recuerda hasta que la base conteste; la
 * base no suma dos veces la misma.
 * Si la cantidad cambió, primero se aclara la suma y vuelve `sumaAnterior`: lo
 * nuevo no se guarda, porque nadie sabe si 6 es «lo mío» o el total.
 */
export async function guardarConSumaPendiente(pendientes, itemId, payload, mandar) {
    const antes = pendientes.get(itemId);
    const elige = !payload.sumarA && !payload.compara && payload.fisicoCantidad != null;   // «Corregir»: vale lo nuevo
    const va = antes && !payload.sumarA && !elige
        ? { ...payload, fisicoCantidad: antes.cantidad, estadoItem: 'CONTADO', compara: false, sumarA: antes.sumarA } : payload;
    if (va.sumarA) pendientes.set(itemId, { cantidad: va.fisicoCantidad, sumarA: va.sumarA });
    try {
        const r = await mandar(itemId, va);
        pendientes.delete(itemId);
        return va !== payload && antes.cantidad !== payload.fisicoCantidad ? { ...r, sumaAnterior: antes.cantidad } : r;
    } catch (e) {
        if (e?.codigo === 'YA_LO_CONTO_OTRA_PERSONA') pendientes.delete(itemId);
        throw e;
    }
}
export const textoDeSumaAnterior = (r) => `Lo que sumaste antes sí se guardó (${formatQty(r.sumaAnterior)}). Ahora hay ${formatQty(r.fisico)}. Corrígelo si hace falta.`;

/**
 * El inventario inicial: lo que contaron dos personas y nadie confirmó. Sale de
 * lo contado, que «Revisar» ya tiene. `[{ clave, producto, presentacion, lote,
 * partes, dudosas }]`; `dudosas` son las líneas que lo confirman.
 */
export function repetidosPorRevisar(lineas) {
    const grupos = new Map();
    for (const l of lineas ?? []) {
        if (!l.product_id) continue;
        const k = [l.product_id, String(l.presentacion ?? '').toUpperCase(), lotePlano(l.lote), String(l.vence ?? '').slice(0, 7)].join('|');
        if (!grupos.has(k)) grupos.set(k, []);
        grupos.get(k).push(l);
    }
    const out = [];
    for (const [clave, partes] of grupos) {
        if (partes.length < 2) continue;
        partes.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id - b.id);
        const dudosas = partes.filter((l, i) => l.confirmado === false && partes.slice(0, i).some((x) => x.contado_por !== l.contado_por)).map((l) => l.id);
        if (dudosas.length) out.push({ clave, producto: partes[0].products?.nombre ?? partes[0].descripcion, presentacion: partes[0].presentacion, lote: lotePlano(partes[0].lote), dudosas,
            partes: partes.map((l) => ({ id: l.id, cantidad: l.cantidad, cuando: l.created_at, quien: l.contado_por })) });
    }
    return out.sort((a, b) => String(a.producto).localeCompare(String(b.producto)));
}
