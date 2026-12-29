/**
 * El canal de un conteo: quién tiene abierto qué, mientras se cuenta.
 *
 * Nada de esto se guarda. Presencia dice quién está y quién se fue, y se manda
 * UNA vez al entrar: el plan admite 5 por persona cada 30 segundos y contando
 * se abren más productos que eso. Abrir, soltar y contar van como mensajes
 * cortos por el mismo canal, sólo con ids: `{ d: aparato, q: persona, a: qué, p: producto }`.
 *
 * Es privado: `conteo_en_vivo_puede` decide quién entra. Si no se puede entrar
 * o no hay señal, se cuenta igual; sólo no se ve a los demás.
 */
import { supabase } from '../supabaseClient';
import { conMensaje, conPresentes } from '../utils/conteoEnVivo';
import { esLoteGenerico } from '../utils/conteoDeInventario';
import { signPhotosDeep } from '../utils/storageFiles';
import { fetchAllRows } from '../utils/supabaseUtils';
import { uuidV4 } from './distribucionSinSenal';

const INTENTOS = 3;

/**
 * `tema`: «conteo:i:<id>» (inventario inicial) o «conteo:n:<id>» (los demás).
 * `alCambiar(gente)`: cambió quién está o qué tiene abierto.
 * `alContar(producto, quien)`: otra persona acaba de guardar ese producto.
 * Devuelve `{ abrir(producto), soltar(), conto(producto), cerrar() }`.
 */
export function abrirConteoEnVivo(tema, yo, { alCambiar, alContar } = /** @type {any} */ ({})) {
    const aparato = uuidV4().slice(0, 8);
    let gente = [];
    let abierto = null;
    let listo = false;
    let fallas = 0;
    let cerrado = false;
    const poner = (g) => { if (g !== gente) { gente = g; alCambiar?.(gente); } };
    const canal = supabase.channel(tema, { config: { private: true, presence: { key: aparato }, broadcast: { self: false } } });
    const decir = (a, p = null) => {
        if (!listo) return;
        canal.send({ type: 'broadcast', event: 'c', payload: { d: aparato, q: yo, a, ...(p ? { p } : {}) } }).catch(() => {});
    };
    const presentes = () => Object.values(canal.presenceState()).flat().filter((x) => /** @type {any} */ (x).d !== aparato);

    canal.on('broadcast', { event: 'c' }, ({ payload: m }) => {
        if (!m || m.d === aparato) return;
        if (m.a === 'hola') {
            // Alguien entró: le contesta sólo quien tiene algo abierto, sin que hablen todos a la vez.
            if (abierto) setTimeout(() => { if (abierto) decir('abre', abierto); }, Math.random() * 600);
            return;
        }
        poner(conMensaje(gente, m));
        if (m.a === 'conto' && m.p) alContar?.(Number(m.p), m.q);
    }).on('presence', { event: 'sync' }, () => poner(conPresentes(gente, /** @type {any} */ (presentes()))))
        .subscribe((estado, err) => {
            if (cerrado) return;
            if (estado === 'SUBSCRIBED') {
                listo = true; fallas = 0;
                canal.track({ d: aparato, q: yo }).catch(() => {});
                decir('hola');
                if (abierto) decir('abre', abierto);
                return;
            }
            listo = false;
            poner([]);
            // Sin permiso no se insiste: cada intento le cuesta una consulta a la base.
            if (estado === 'CHANNEL_ERROR' && err && (/unauthori|permission/i.test(String(err.message)) || ++fallas >= INTENTOS)) {
                cerrado = true;
                supabase.removeChannel(canal);
            }
        });

    return {
        abrir(p) { const n = Number(p) || null; if (n === abierto) return; abierto = n; if (n) decir('abre', n); else decir('suelta'); },
        soltar() { if (abierto) { abierto = null; decir('suelta'); } },
        conto(p) { const n = Number(p) || null; if (abierto === n) abierto = null; decir('conto', n); },
        cerrar() { if (cerrado) return; cerrado = true; listo = false; supabase.removeChannel(canal); },
    };
}

/** Quién contó ya este producto en un conteo normal. A ciegas llega sin cantidad. `{ lineas, error }`. */
export async function yaContadoEnConteo(conteoId, productoId) {
    const { data, error } = await /** @type {any} */ (supabase).rpc('conteo_ya_contado', { p_conteo_id: conteoId, p_producto: productoId });
    if (error) return { lineas: [], error: error.message };
    return { lineas: await signPhotosDeep(data ?? []), error: null };
}

/** Lo mismo en un inventario inicial, donde las cantidades de los demás ya se ven. */
export async function yaContadoEnInicial(inventarioId, productoId) {
    const { data, error } = await /** @type {any} */ (supabase).from('inventario_inicial_lineas')
        .select('id, clave, confirmado, contado_por, cantidad, presentacion, factor, lote, vence, vineta, created_at').eq('product_id', productoId).eq('inventario_id', inventarioId)
        .is('anulada_at', null).order('created_at', { ascending: false }).limit(30);
    if (error) return { lineas: [], error: error.message };
    return { lineas: (data ?? []).map((l) => ({ id: l.id, clave: l.clave, confirmado: l.confirmado, quien: l.contado_por, cantidad: l.cantidad, presentacion: l.presentacion, factor: l.factor, lote: l.lote, vence: l.vence, vineta: l.vineta, cuando: l.created_at })), error: null };
}

const nombres = new Map();
/** Nombres de productos por id, recordados: por el canal sólo viajan ids. */
export async function nombresDeProductos(ids) {
    const faltan = [...new Set(ids)].filter((i) => i && !nombres.has(i));
    if (faltan.length) {
        const data = await fetchAllRows(() => supabase.from('products').select('id, nombre').in('id', faltan).order('id'));
        for (const p of data ?? []) nombres.set(p.id, p.nombre);
    }
    return nombres;
}

/** Conteos normales: lo que contaron dos personas sin confirmarlo. Vacío para quien no dirige. */
export async function repetidosDelConteo(conteoId) {
    const { data, error } = await /** @type {any} */ (supabase).rpc('conteo_repetidos', { p_conteo_id: conteoId });
    if (error) return { repetidos: [], error: 'No se pudo revisar si hay productos contados dos veces.' };
    return { repetidos: (await signPhotosDeep(data ?? [])).map((g) => ({ ...g, lote: esLoteGenerico(g.lote) ? null : g.lote, clave: g.item_id })), error: null };
}
/** «Son dos estantes»: `{ error }`. */
export async function confirmarRepetido(tipo, id, ids) {
    const { error } = await /** @type {any} */ (supabase).rpc(tipo === 'i' ? 'inventario_inicial_confirmar_repetido' : 'conteo_confirmar_repetido',
        tipo === 'i' ? { p_id: id, p_lineas: ids } : { p_conteo_id: id, p_ids: ids });
    if (!error) return { error: null };
    if (/SIN_PERMISO/.test(error.message)) return { error: 'Lo confirma quien dirige el conteo.' };
    if (/CERRADO/.test(error.message)) return { error: 'El conteo ya se cerró.' };
    console.error('[conteo en vivo] confirmar', error);
    return { error: 'No se pudo guardar. Intenta de nuevo.' };
}
