// La clave de un envío: con ella el servidor sabe que dos pedidos son el mismo.
// La red puede repetir sola un guardado si se corta antes de la respuesta, y la
// persona puede tocar otra vez el botón sin saber si llegó.
import { nuevaClaveDeEnvio } from './salidaSinConfirmar';

/**
 * `{ clave, huella, antes }` para lo que se va a enviar. Repite la de `pendiente`
 * sólo si aquel envío quedó sin saberse y el contenido es exactamente el mismo.
 * Si cambió, la clave es otra y `antes` lleva las que siguen sin saberse: el
 * servidor averigua qué fue de ellas antes de hacer ésta.
 */
export function claveDelEnvio(pendiente, contenido) {
    const huella = JSON.stringify(contenido);
    return pendiente?.clave && pendiente.huella === huella ? pendiente : { clave: nuevaClaveDeEnvio(), huella, ...(pendiente?.clave ? { antes: [...(pendiente.antes ?? []), pendiente.clave] } : {}) };
}

/**
 * Lo que se dice cuando no se sabe si la venta llegó a caja, o cuando sí llegó la
 * anterior: `{ titulo, texto }`. `null` = es un «no» de verdad.
 */
export function avisoDeDuda(r) {
    if (r?.codigo === 'LLEGO') return { titulo: 'No se envió otra vez', texto: r.error };
    if (r?.codigo === 'REVISAR' || r?.varias) return { titulo: 'Revísala en caja', texto: r.error };
    if (r?.sinSaber || r?.codigo === 'NO_SE_SABE') {
        return { titulo: 'La caja no confirmó',
            texto: (r.codigo && r.error) || 'No se sabe si llegó. Envíala otra vez: si ya está en caja, no se repite.' };
    }
    return null;
}

/**
 * Qué hace la pantalla con la respuesta de enviar una venta. `marcas`: con qué
 * se repite (`envio`, la misma clave; `repite`, la que el servidor busca antes de
 * mandar otra). `aviso`: qué se dice, o null si salió bien. Mientras la anterior
 * pueda estar en caja, un segundo toque nunca manda otra sin buscarla.
 * `aviso.preguntar`: no aparece en caja; sólo sale otra si la persona dice que no está.
 */
export function trasEnviarVenta(r, { envio, repite = null }) {
    if (r?.ok) return { marcas: { envio: null, repite: null }, aviso: null };
    const duda = avisoDeDuda(r);
    if (duda) {
        // Sin saber cuál quedó, la misma clave: el servidor no crea otra con ella.
        const cual = r.preventa_id ?? repite;
        return { aviso: { ...duda, duda: true, preguntar: Boolean(r.se_puede_repetir && cual) }, marcas: r.sinSaber || !cual ? { envio, repite } : { envio: null, repite: cual } };
    }
    // Sin `codigo` no contestó la función (la sesión venció, por ejemplo): se guarda la clave.
    return { marcas: { envio: r?.codigo ? null : envio, repite },
        aviso: { titulo: 'No llegó a caja', texto: `${r?.error ?? 'Algo falló.'} Revisa la venta e intenta de nuevo.`, duda: false } };
}
