import * as almacen from '@plataforma/almacen';
import { mensajeAmigable } from './errorMessages';
import { hoySV } from './fecha';

/**
 * La salida que la caja no confirmó (2026-12-21).
 *
 * Cuando `operar-caja` contesta `sin_confirmar` —o la red se corta antes de la
 * respuesta— no se sabe si el dinero salió. Lo peor que puede hacer la pantalla
 * es lo que hacía: decir «No se sacó nada», anular la parte de la bolsa de una
 * salida mixta e invitar a repetir con una clave nueva, que para el servidor es
 * OTRA salida. Así se saca dos veces el mismo dinero.
 *
 * Lo que se hace ahora: se guarda en este equipo lo que se mandó, con su
 * `clave_envio`. El servidor la confirma solo, cada minuto, y la pantalla lee
 * cómo va (`useSalidasSinConfirmar`). «Confirmar con la caja» la vuelve a mandar
 * con la MISMA clave: si la caja ya la tiene, la liga; si no, la manda una vez.
 * Sobrevive a cerrar el diálogo y a recargar, porque vive en el almacén del
 * equipo y no en el estado del diálogo.
 *
 * Lo comparten el portal (`SalidaDeBolsa`) y la app (`sacar-dinero`).
 */

/* NO es un borrador (Revisión, 2026-12-21): los borradores se borran al salir, al
 * entrar otra persona y a las 24 horas, y esto es dinero que quizá salió. Es de
 * la SUCURSAL, no de quien lo anotó, y sólo se va cuando se sabe en qué quedó. */
const llave = (sala) => `caja_salida_sin_confirmar_${sala ?? 'sin-sala'}`;

/** `{ clave, dia, monto, etiqueta, caja, bolsa, motivo }` o `null`. */
export function leerSalidaSinConfirmar(sala) {
    try { return JSON.parse(almacen.leer(llave(sala)) ?? 'null'); } catch { return null; }
}
/** Devuelve si quedó guardada: si no, la pantalla lo dice. */
export function guardarSalidaSinConfirmar(sala, registro) {
    try { almacen.guardar(llave(sala), JSON.stringify(registro)); return true; }
    catch (e) { console.error('[salidaSinConfirmar] no se pudo guardar:', e); return false; }
}
export function olvidarSalidaSinConfirmar(sala) {
    try { almacen.borrar(llave(sala)); } catch { /* sin almacén no había nada guardado */ }
}

/**
 * ¿Se anotó en otro día de caja? (Revisión, 2026-12-21). `operar-caja` escribe
 * en el día ABIERTO: mandar el jueves una salida del lunes que nunca llegó la
 * resta del efectivo del jueves. Ésa no se vuelve a mandar. Sin `dia` no se sabe
 * de cuándo es, así que tampoco.
 */
export const esDeOtroDia = (registro, hoy = hoySV()) => registro?.dia !== hoy;

/* Las de otro día que nunca llegaron al servidor. Van aparte porque ya no frenan:
 * la siguiente sin confirmar ocuparía su lugar y se perderían sin revisarse. */
const llavePorRevisar = (sala) => `caja_salidas_por_revisar_${sala ?? 'sin-sala'}`;
export function leerPorRevisar(sala) {
    try { const l = JSON.parse(almacen.leer(llavePorRevisar(sala)) ?? '[]'); return Array.isArray(l) ? l : []; } catch { return []; }
}
function guardarPorRevisar(sala, lista) {
    try { almacen.guardar(llavePorRevisar(sala), JSON.stringify(lista)); return true; } catch { return false; }
}
/** La pasa a «por revisar». Si no se pudo guardar ahí, se queda donde estaba. */
export function apartarParaRevisar(sala, registro) {
    const lista = [...leerPorRevisar(sala).filter((r) => r.clave !== registro.clave), registro];
    if (!guardarPorRevisar(sala, lista)) return false;
    olvidarSalidaSinConfirmar(sala);
    return true;
}
export const quitarPorRevisar = (sala, clave) => guardarPorRevisar(sala, leerPorRevisar(sala).filter((r) => r.clave !== clave));

/** Una clave nueva: una por salida, la misma para todos sus reintentos. */
export function nuevaClaveDeEnvio(prefijo = '') {
    return prefijo + (globalThis.crypto?.randomUUID?.()
        ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
}

/** ¿El servidor dijo, con su marca, que el dinero NO salió? (`no_salio`). */
export const noSalio = (r) => r?.noSalio === true || r?.error?.noSalio === true;

/** La caja contestó que es de otro día y que no la escribió: a revisión, no al olvido. */
export const esDeOtraCaja = (r) => noSalio(r) && (r?.codigo ?? r?.error?.codigo) === 'otro_dia';
export const TEXTO_DE_OTRA_CAJA = 'Esa salida es de la caja de otro día y no se mandó. Quedó para revisar.';

/**
 * ¿Queda pendiente? Todo lo que no es `ok` ni `no_salio` (2026-12-21,
 * Revisión): la pantalla no adivina por el código HTTP. Un 500, un 503, un 409
 * o la red cortada pueden haber escrito la salida; sólo la marca explícita del
 * servidor deja anular la bolsa y olvidar la pendiente.
 */
export const esSinConfirmar = (r) => !r?.ok && !noSalio(r);

export const TEXTO_SIN_CONFIRMAR = 'La caja no confirmó la salida y puede que ya haya salido. No la anotes otra vez: la estamos confirmando con la caja.';

export function textoMixtaSinConfirmar(folio) {
    return `La parte de la bolsa (${folio}) quedó registrada y la de la caja no se confirmó. No la anotes otra vez: la estamos confirmando con la caja.`;
}

/* Lo que pide mirar la caja es la única indicación y no lleva otra al lado. */
const HAY_QUE_MIRAR = /revisa en la caja/i;
const PIDE_REPETIR = /vuelve a |int[eé]nta(lo)?( de nuevo| otra vez)/i;

/**
 * El motivo que vale la pena leer junto a «la caja no confirmó», o null. Sólo la
 * frase del servidor tal cual: si `mensajeAmigable` la tradujo era un error
 * técnico, y su traducción termina en «intenta de nuevo», que al lado de «No la
 * anotes otra vez» son dos órdenes contrarias. Por lo mismo se quita lo que pide
 * repetir y lo que dice que no se sabe si salió: eso ya lo dice el aviso.
 * `dicho` se calcula siempre: es lo que deja el error en el registro.
 */
export function motivoDeSalida(error, dicho = mensajeAmigable(error)) {
    if (!error?.conCuerpo || dicho !== String(error.message ?? '').trim()) return null;
    if (HAY_QUE_MIRAR.test(dicho)) return dicho;
    return error.sinConfirmar || PIDE_REPETIR.test(dicho) ? null : dicho;
}

/** El aviso completo de una salida sin confirmar, con UNA indicación. */
export function avisoDeSalida(motivo, folio = null) {
    if (HAY_QUE_MIRAR.test(motivo ?? '')) return motivo;
    return conMotivo(folio ? textoMixtaSinConfirmar(folio) : TEXTO_SIN_CONFIRMAR, motivo);
}

/**
 * La del equipo y las de la base, en una sola lista y sin repetir (D2).
 *
 * Una que está en los dos lados sale una vez: el estado lo pone la base y el
 * motivo y lo necesario para mandarla de nuevo, el equipo. Con el día ya
 * cerrado no se manda nada y no impide anotar otra (D4).
 *
 * `porRevisar`: las de otro día que la base contestó que no tiene. Se tratan como
 * día cerrado. Mientras la base no conteste, la del equipo sigue frenando.
 */
export function unirPendientes(local, filas, porRevisar = []) {
    const delEquipo = (reg, estado) => ({
        clave: reg.clave, movimiento: null, monto: reg.monto, etiqueta: reg.etiqueta ?? null, motivo: reg.motivo ?? null,
        quien: null, registrado_at: null, folio: reg.bolsa?.operacion?.folio ?? null, bolsaAnulada: reg.bolsaAnulada === true, estado, enElServidor: false, registro: reg,
    });
    const deLaBase = (filas ?? []).map((f) => {
        const mia = local && f.clave_envio === local.clave ? local : null;
        return {
            clave: f.clave_envio ?? `mov-${f.movimiento}`, movimiento: f.movimiento,
            monto: mia?.monto ?? f.monto, etiqueta: mia?.etiqueta ?? f.concepto ?? null, motivo: mia?.motivo ?? null,
            quien: f.registrado_por ?? null, registrado_at: f.registrado_at ?? null,
            folio: f.operacion_bolsa?.folio ?? null, estado: f.estado === 'dia_cerrado' ? 'dia_cerrado' : 'sin_confirmar',
            enElServidor: true, registro: mia,
        };
    });
    const viejas = porRevisar.map((reg) => delEquipo(reg, 'dia_cerrado'));
    if (!local || deLaBase.some((p) => p.registro)) return [...deLaBase, ...viejas];
    return [delEquipo(local, 'sin_confirmar'), ...deLaBase, ...viejas];
}

/** Lo que se lee de una pendiente. `nombre` ya viene corto. */
export function textoPendiente(p, dinero, nombre = '') {
    if (!p) return '';
    const cual = [`Salida${p.monto != null ? ` de ${dinero(p.monto)}` : ''}`, p.etiqueta ? ` (${p.etiqueta})` : '',
        nombre ? `, de ${nombre}` : ''].join('');
    if (p.estado === 'dia_cerrado') {
        const revisar = `${cual}: ese día ya cerró y no se confirmó. Revísala en la caja.`;
        // La que nunca llegó al servidor tampoco anuló su parte de la bolsa.
        if (p.enElServidor || !p.folio) return revisar;
        return p.bolsaAnulada ? `${revisar} La parte de la bolsa (${p.folio}) ya se anuló.`
            : `${revisar} La parte de la bolsa (${p.folio}) sigue registrada: si el dinero no salió, anúlala.`;
    }
    const aviso = p.enElServidor
        ? `Confirmando con la caja… ${cual}. No la anotes otra vez.`
        : `${cual}: no sabemos si llegó a la caja. Toca «Confirmar con la caja» antes de anotar otra.`;
    return conMotivo(aviso, p.motivo);
}

/**
 * El motivo que dio el servidor, delante del aviso (Revisión G1, 2026-12-21).
 * Sin él, una boleta repetida se leía sólo como «la caja no confirmó» y nadie
 * sabía qué corregir. Se guarda en el registro: sigue ahí al reabrir.
 */
export function conMotivo(aviso, motivo) {
    const m = typeof motivo === 'string' ? motivo.trim() : '';
    if (!m || m === aviso) return aviso;
    return `${/[.!?…]$/.test(m) ? m : `${m}.`} ${aviso}`;
}
