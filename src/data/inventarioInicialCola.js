// La cola del inventario inicial en el TELÉFONO (2026-12-15).
//
// Se cuenta de pie en el piso de una sucursal que todavía no tiene la red del
// portal: la señal va y viene. Cada producto contado se guarda primero en el
// teléfono y después se manda; si no hay señal, se queda y sale solo cuando
// vuelve. Nunca se cuenta dos veces: cada línea lleva su clave
// (`inventario_inicial_anotar(p_clave)`), y la base devuelve la misma línea si
// esa clave ya entró.
//
// Un error de la línea (no de red) no se reintenta: queda en la cola con su
// texto para que quien contó lo vea y lo quite o lo cuente de nuevo. Un
// tropiezo del servidor (reinicio, 502, 503, 504) cuenta como sin señal.
import * as almacen from '@plataforma/almacen';
import { emitir } from '@plataforma/eventos';
import { uuidV4 } from './distribucionSinSenal';
import { esFallaDePaso, anotarEnInventarioInicial, anularEnInventarioInicial, marcarCreadoEnInventarioInicial, ponerCostoDeInventarioInicial } from './inventarioInicial';

const CLAVE = 'inventario_inicial_cola';
const ESPERA_MAXIMA = 4000;
// Reenviar lo que quedó aguanta más, pero nunca para siempre: una petición
// colgada dejaba la cola tomada y nada más salía hasta reabrir la app.
const ESPERA_AL_REENVIAR = 20000;
const SEGUIDAS_PARA_PARAR = 3;
/** Avisa que la cola cambió. */
export const EVENTO_COLA_INVENTARIO_INICIAL = 'inventario-inicial:cola';

function leer() {
    try { return JSON.parse(almacen.leer(CLAVE) || '[]'); } catch { return []; }
}
function escribir(lista) {
    try { almacen.guardar(CLAVE, JSON.stringify(lista)); } catch { /* sin almacenamiento: no hay cola */ }
    try { emitir(EVENTO_COLA_INVENTARIO_INICIAL); } catch { /* sin quien escuche */ }
}

// Lo último que se supo con señal (los inventarios y qué puede hacer cada
// quien), para abrir la pantalla y seguir contando sin ella. Es sólo lo que se
// muestra: al enviar, quien decide es la base.
const RECORDADO = 'inventario_inicial_recordado';
/**
 * Espera la lectura; si no hubo señal (o no contesta en `plazo`) devuelve lo
 * recordado. Con mala señal una lectura puede quedarse colgada sin dar error.
 */
export async function conMemoria(clave, campo, lectura, plazo = 8000) {
    const k = `${RECORDADO}:${clave}`;
    let reloj;
    const leido = await Promise.race([lectura, new Promise((ok) => {
        reloj = setTimeout(() => ok({ [campo]: null, error: 'Sin señal. Revisa la conexión e intenta de nuevo.', deRed: true }), plazo);
    })]);
    clearTimeout(reloj);
    try {
        if (!leido.error) almacen.guardar(k, JSON.stringify(leido[campo]));
        else if (leido.deRed) {
            const antes = almacen.leer(k);
            if (antes) return { ...leido, [campo]: JSON.parse(antes), error: null, recordado: true };
        }
    } catch { /* sin almacenamiento: queda lo leído */ }
    return leido;
}

// Los productos creados desde el conteo que aún no quedaron marcados. El producto
// ya existe: si la marca no llega, se guarda y se repite hasta que entre.
const CREADOS = 'inventario_inicial_creados';
const creados = () => { try { return JSON.parse(almacen.leer(CREADOS) || '[]'); } catch { return []; } };
/** Anota el producto recién creado (si se da uno) y manda los que falten. */
export async function marcarProductosCreados(inventarioId = null, productId = null) {
    const es = (x) => (y) => y.i === x.i && y.p === x.p;
    const guardar = (l) => { try { almacen.guardar(CREADOS, JSON.stringify(l)); } catch { /* sin almacenamiento */ } };
    const nuevo = inventarioId && productId ? { i: inventarioId, p: productId } : null;
    if (nuevo && !creados().some(es(nuevo))) guardar([...creados(), nuevo]);
    for (const x of [...creados(), ...(nuevo && !creados().some(es(nuevo)) ? [nuevo] : [])]) {
        const r = await marcarCreadoEnInventarioInicial(x.i, x.p);
        if (r.reintentar) continue;
        if (r.error) console.error('[inventario inicial] producto nuevo sin marcar', x.p, r.error);
        guardar(creados().filter((y) => !es(x)(y)));
    }
}

export const nuevaClaveDeLinea = () => uuidV4();

/** Lo que espera salir de este inventario (lo más nuevo primero). */
export const colaDeInventarioInicial = (inventarioId) =>
    leer().filter((x) => x.inventarioId === inventarioId).reverse();

/** Quitar de la cola una línea que no se pudo guardar. */
export function sacarDeLaCola(clave) {
    escribir(leer().filter((x) => x.clave !== clave));
}

async function mandar(entrada) {
    const r = await anotarEnInventarioInicial(entrada.inventarioId, entrada);
    if (r.deRed) return { sinSenal: true, ...(r.contesto ? { contesto: true } : null) };
    if (r.error) {
        escribir(leer().map((x) => (x.clave === entrada.clave ? { ...x, error: r.error } : x)));
        return { error: r.error };
    }
    // Lo que va con el conteo: su costo y, al corregir, anular lo de antes. Si se
    // corta aquí, todo se reintenta: la clave evita contarlo dos veces.
    let aviso = null;
    for (const id of [entrada.reemplaza ?? []].flat()) {
        const a = await anularEnInventarioInicial(id);
        if (a.deRed) return { sinSenal: true, ...(a.contesto ? { contesto: true } : null) };
        if (a.error && !a.yaNoEsta) aviso = `Quedó también lo de antes: ${a.error}`;
    }
    if (entrada.productId && (entrada.costo > 0 || entrada.costoNuestro > 0)) {
        const c = await ponerCostoDeInventarioInicial(entrada.inventarioId, entrada.productId, entrada.costo, entrada.costoNuestro);
        if (c.deRed) return { sinSenal: true, ...(c.contesto ? { contesto: true } : null) };
        if (c.error) aviso = `El costo no se guardó: ${c.error}`;
    }
    escribir(leer().filter((x) => x.clave !== entrada.clave));
    return { id: r.id, aviso };
}

// Si se pasa del plazo cuenta como sin señal. Lo que llegue tarde no duplica: la
// clave es la misma.
async function mandarConPlazo(entrada, plazo) {
    let reloj;
    const r = await Promise.race([
        mandar(entrada),
        new Promise((ok) => { reloj = setTimeout(() => ok({ sinSenal: true }), plazo); }),
    ]);
    clearTimeout(reloj);
    return r;
}

/**
 * Anotar un producto contado. Se guarda en el teléfono y se intenta mandar.
 * `{ id, aviso }` si entró, `{ sinSenal: true }` si se quedó guardado para después,
 * `{ error }` si la base lo rechazó (y se saca de la cola: quien cuenta
 * todavía tiene los datos en la pantalla para corregirlos).
 * `linea`: lo de `anotarEnInventarioInicial` más `nombre` y `presentacionTexto`
 * para mostrarla mientras espera; `costo` y `costoNuestro` por unidad, y
 * `reemplaza`, la línea (o las líneas) que se anulan al corregir.
 */
export async function anotarConCola(inventarioId, linea) {
    const entrada = { ...linea, inventarioId, clave: linea.clave || uuidV4(), creado: new Date().toISOString(), error: null };
    escribir([...leer().filter((x) => x.clave !== entrada.clave), entrada]);
    // Con mala señal no se espera: ya está guardado en el teléfono y sigue saliendo solo.
    const r = await mandarConPlazo(entrada, ESPERA_MAXIMA);
    if (r.error) sacarDeLaCola(entrada.clave);
    return r;
}

/**
 * Varias líneas de un mismo producto (una por presentación). Primero quedan
 * TODAS en el teléfono, en una sola escritura, y después se mandan: si la app se
 * cierra a la mitad, las que falten salen al abrirla. Sin señal no se espera por
 * cada una. La que la base rechaza sale de la cola y vuelve con su error; las
 * demás siguen. `{ guardadas, rechazadas: [{ ...linea, error }], sinSenal, avisos }`.
 */
export async function anotarVariasConCola(inventarioId, lineas) {
    const claves = lineas.map((l) => l.clave);
    if (claves.some((c) => !c) || new Set(claves).size !== claves.length) throw new Error('Cada línea lleva su propia clave.');
    const creado = new Date().toISOString();
    const entradas = lineas.map((l) => ({ ...l, inventarioId, creado, error: null }));
    escribir([...leer().filter((x) => !claves.includes(x.clave)), ...entradas]);
    const out = { guardadas: [], rechazadas: [], sinSenal: false, avisos: [] };
    for (const [i, e] of entradas.entries()) {
        const r = out.sinSenal ? { sinSenal: true } : await mandarConPlazo(e, ESPERA_MAXIMA);
        if (r.error) { sacarDeLaCola(e.clave); out.rechazadas.push({ ...lineas[i], error: r.error }); continue; }
        if (r.sinSenal) out.sinSenal = true;
        if (r.aviso) out.avisos.push(r.aviso);
        out.guardadas.push(lineas[i]);
    }
    return out;
}

let enviando = null;
// Lo que quedó como rechazado por un tropiezo del servidor.
const fueDePaso = (texto) => texto === 'No se pudo guardar.' || esFallaDePaso({ message: texto });
/** Manda lo que quedó. `{ enviadas, sinSenal, contesto, errores }`; `contesto`: hay señal, pero el portal no pudo. */
export function enviarColaDeInventarioInicial() {
    if (enviando) return enviando;
    enviando = (async () => {
        const out = { enviadas: 0, sinSenal: false, errores: 0 };
        if (leer().some((x) => x.error && fueDePaso(x.error))) escribir(leer().map((x) => (x.error && fueDePaso(x.error) ? { ...x, error: null } : x)));
        // Si el servidor contestó, una línea que tropieza no detiene a las demás: la
        // próxima vez va al final. Varias seguidas es que no está respondiendo.
        let seguidas = 0;
        for (const e of leer().filter((x) => !x.error).sort((a, b) => (a.tropiezos ?? 0) - (b.tropiezos ?? 0))) {
            const r = await mandarConPlazo(e, ESPERA_AL_REENVIAR);
            if (r.sinSenal) {
                out.sinSenal = true;
                out.contesto = !!r.contesto;
                if (!r.contesto) break;
                escribir(leer().map((x) => (x.clave === e.clave ? { ...x, tropiezos: (x.tropiezos ?? 0) + 1 } : x)));
                if (++seguidas >= SEGUIDAS_PARA_PARAR) break;
                continue;
            }
            seguidas = 0;
            if (r.error) out.errores += 1; else out.enviadas += 1;
        }
        return out;
    })().finally(() => { enviando = null; });
    return enviando;
}
