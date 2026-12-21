import { clearDraft, loadDraft, saveDraft } from './draftUtils';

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
 * `clave_envio`, y la pantalla ofrece «Confirmar con la caja», que lo vuelve a
 * mandar con la MISMA clave. El servidor lo reconcilia: si la caja ya lo tiene,
 * lo liga; si no, lo manda una vez. Sobrevive a cerrar el diálogo y a recargar,
 * porque vive en el almacén del equipo y no en el estado del diálogo.
 *
 * Lo comparten el portal (`SalidaDeBolsa`) y la app (`sacar-dinero`).
 */

const llave = (sala) => `salida_sin_confirmar_${sala ?? 'sin-sala'}`;

/** `{ clave, monto, etiqueta, caja, bolsa, motivo }` o `null`. */
export const leerSalidaSinConfirmar = (sala) => loadDraft(llave(sala));
export const guardarSalidaSinConfirmar = (sala, registro) => saveDraft(llave(sala), registro);
export const olvidarSalidaSinConfirmar = (sala) => clearDraft(llave(sala));

/** Una clave nueva: una por salida, la misma para todos sus reintentos. */
export function nuevaClaveDeEnvio(prefijo = '') {
    return prefijo + (globalThis.crypto?.randomUUID?.()
        ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);
}

/** ¿El servidor dijo, con su marca, que el dinero NO salió? (`no_salio`). */
export const noSalio = (r) => r?.noSalio === true || r?.error?.noSalio === true;

/**
 * ¿Queda pendiente? Todo lo que no es `ok` ni `no_salio` (2026-12-21,
 * Revisión): la pantalla no adivina por el código HTTP. Un 500, un 503, un 409
 * o la red cortada pueden haber escrito la salida; sólo la marca explícita del
 * servidor deja anular la bolsa y olvidar la pendiente.
 */
export const esSinConfirmar = (r) => !r?.ok && !noSalio(r);

export const TEXTO_SIN_CONFIRMAR = 'La caja no confirmó la salida y puede que ya haya salido. No la anotes otra vez: toca «Confirmar con la caja» en un momento.';

export function textoMixtaSinConfirmar(folio) {
    return `La parte de la bolsa (${folio}) quedó registrada y la de la caja no se confirmó. No la anotes otra vez: toca «Confirmar con la caja» en un momento.`;
}

export function textoPendiente(registro, dinero) {
    if (!registro) return '';
    const monto = registro.monto != null ? ` de ${dinero(registro.monto)}` : '';
    const que = registro.etiqueta ? ` (${registro.etiqueta})` : '';
    const aviso = `Hay una salida${monto}${que} que la caja no ha confirmado. Confírmala antes de anotar otra.`;
    return conMotivo(aviso, registro.motivo);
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
