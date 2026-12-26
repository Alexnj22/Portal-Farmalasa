import { supabase } from '../supabaseClient';
import { subirArchivo } from '../utils/storageFiles';
import { fetchAllRows } from '../utils/supabaseUtils';
/* `aBase64Reducido` es la MISMA reducción que usa la boleta de una bolsa —una
 * foto de teléfono son 4 MB y el lector no necesita más resolución que la del
 * papel—, y por eso no se reescribe acá: dos reducciones se desajustan.
 *
 * Sale de `plataforma/fotoParaLeer` y no de `data/bolsas`, que es donde vivía: un
 * `import` no trae una función, trae el módulo entero. Esta línea metía los
 * 63 kB de `data/bolsas` en el chunk de arranque, porque `requestsSlice` importa
 * este archivo. Ver la cabecera de `fotoParaLeer`. */
import { aBase64Reducido } from '@plataforma/fotoParaLeer';
import { diaSV } from '../utils/fecha';

/**
 * Los créditos de los clientes — verlos y abonarles.
 *
 * ── Dos fuentes, y cada una para lo suyo ──────────────────────────────────
 *
 *   **la lista** sale del espejo del portal (`creditos_de_clientes`), que un
 *                cron refresca cada hora. Es instantánea y trae amarrada la
 *                ficha del cliente y quién vendió.
 *
 *   **el cobro** relee el saldo del ORIGEN antes de escribir. Ahí no hay copia
 *                que valga: entre la última corrida y el clic pueden haber
 *                cobrado en la caja, y abonar de más deja el crédito en
 *                negativo con el cliente habiendo pagado dos veces.
 *
 * Y lo que sólo vive en el portal es quién cobró y a qué hora
 * (`creditos_abonos_portal`), que es justo lo que el origen no guarda.
 */

/** El plazo de la política: un mes desde la fecha del crédito. */
export const DIAS_DE_PLAZO = 30;

/** Cuántos días antes del plazo se empieza a avisar. Cinco: es una semana de
 *  trabajo, o sea que todavía se puede llamar al cliente y cobrarle a tiempo.
 *  Avisar antes convertiría el aviso en el estado normal de media cartera. */
export const DIAS_DE_AVISO = 5;

/** Dos meses. Pasado el mes ya es tarde; pasados dos, el crédito dejó de ser un
 *  atraso y es una cobranza — por eso la insignia cambia de FORMA y no sólo de
 *  color: el mismo rojo repetido se aprende a ignorar. */
export const DIAS_GRAVE = 60;

/**
 * Cómo se ve un crédito según lo que lleva.
 *
 * La escala vive acá y no en la pantalla porque son cuatro escalones con dos
 * números detrás, y escribirlos en cada vista es cómo dos pantallas terminan
 * llamando «vencido» a cosas distintas.
 *
 *   sin saldo o dentro del plazo    neutral
 *   entre 25 y 30 días              warning · va a vencer
 *   pasado el mes                   danger
 *   pasados dos meses               danger RELLENO, con icono
 */
export function severidadDeDias(dias, saldo = 1) {
    if (!(Number(saldo) > 0.004) || dias == null) return { variant: 'neutral', tone: 'soft' };
    if (dias > DIAS_GRAVE) return { variant: 'danger', tone: 'solid', grave: true };
    if (dias > DIAS_DE_PLAZO) return { variant: 'danger', tone: 'soft' };
    if (dias >= DIAS_DE_PLAZO - DIAS_DE_AVISO) return { variant: 'warning', tone: 'soft', porVencer: true };
    return { variant: 'neutral', tone: 'soft' };
}

async function pedir(body) {
    try {
        const { data, error } = await supabase.functions.invoke('creditos-erp', { body });
        if (error) {
            /* El motivo real viaja en el CUERPO; `error.message` sólo dice
             * «Edge Function returned a non-2xx status code», que es el mismo
             * texto para «no tienes permiso», «ya se resolvió» y «el origen dijo
             * que lo borró y el abono sigue ahí». Sin leerlo, la pantalla
             * muestra un genérico y el motivo se pierde: el 15-sep una
             * corrección falló siete veces diciendo «No se pudo completar la
             * operación» mientras el servidor mandaba la causa exacta, y hubo
             * que sacarla del LARGO de la respuesta en los registros.
             *
             * Es lo que `aplicarCorreccionDeCaja` ya hacía en `data/requests`. */
            let detalle = '';
            let codigo = null;
            try {
                const cuerpo = await error.context?.json();
                detalle = cuerpo?.error ?? '';
                // `codigo` dice QUÉ pasó cuando el texto no alcanza: un cobro
                // «en curso» se reintenta con la misma clave (`cobroSinRespuesta`).
                codigo = cuerpo?.codigo ?? null;
            } catch { /* sin cuerpo legible */ }
            return { ok: false, error: detalle || error, codigo };
        }
        if (!data) return { error: new Error('NO_SE_PUDO') };
        return data;
    } catch (err) {
        return { error: err };
    }
}

/**
 * Resta lo que el cliente ya pagó en su reserva y todavía no entra a la factura
 * (2026-12-26): `saldo` queda en lo que falta de verdad y `ya_pagado` lo dice.
 * El servidor hace la misma cuenta antes de cobrar. `null` = no se pudo leer.
 */
async function restarLoPagado(filas) {
    if (!filas.some((c) => Number(c?.saldo) > 0.004)) return filas;
    const { data, error } = await supabase.rpc('creditos_pagado_por_entrar');
    if (error) { console.error('creditos: creditos_pagado_por_entrar failed:', error.message); return null; }
    const lista = /** @type {any[]} */ (data || []);
    const pagos = new Map(lista.map((x) => [String(x.id), Number(x.pagado)]));
    return filas.map((c) => {
        const pago = Number(c?.saldo) > 0.004 ? pagos.get(String(c.id)) : 0;
        return pago > 0.004 ? { ...c, ya_pagado: pago, saldo: Math.max(0, Math.round((Number(c.saldo) - pago) * 100) / 100) } : c;
    });
}

/**
 * La cartera, del ESPEJO del portal.
 *
 * Se lee de `creditos_de_clientes` —que un cron refresca cada 10 minutos— y no del
 * sistema de la caja, y ese cambio es del 2-sep. Motivo: abrir la pantalla
 * costaba **seis peticiones en serie** al origen (la sucursal vive en su
 * sesión, así que no se pueden hacer a la vez) y eso son varios segundos de
 * espera cada vez que alguien entra.
 *
 * Lo que se gana no es sólo velocidad: acá el crédito viene amarrado a la
 * FICHA del cliente y a QUIÉN VENDIÓ, que el origen no puede decir.
 *
 * ⚠️ **El cobro NO se decide con esto.** `pagarCreditos` relee el saldo del
 * origen antes de escribir, y ahí no hay copia que valga: entre la última
 * corrida y el clic pueden haber cobrado en la caja. La regla es *la lista se
 * mira acá, el cobro se decide allá*.
 *
 * El alcance lo aplica el RLS de la tabla: mandar otro `sala` no muestra la
 * cartera de otra sucursal.
 */
export async function fetchCreditos({ sala = null, soloConSaldo = true } = {}) {
    /* Los dos ALIAS no son cosmética: la tabla llama `credito_erp` y
     * `numero_doc` a lo que la pantalla —y la edge function del abono— conocen
     * como `credito` y `documento`. Sin ellos la ficha sale sin número de
     * documento y, peor, el cobro manda `credito: undefined` y el cobro
     * falla con «falta a qué crédito se abona». Es la misma familia que
     * `feedback_nombre_de_columna_no_es_su_tipo`: un renombre en la base no
     * avisa a quien lo lee. */
    /* `fetchAllRows` recibe una FUNCIÓN que arma la consulta, no la consulta
     * armada: la vuelve a construir en cada página para pedirle otro `.range()`.
     * Pasarle el constructor ya invocado lanza «e is not a function» y la vista
     * queda vacía — que es exactamente lo que pasó entre v2.938.0 y v2.938.7. */
    const armar = () => {
        let q = supabase.from('creditos_de_clientes')
            /* `vendedor:employees(name)` en vez de resolverlo en el navegador:
             * el nombre de quien vendió es de la fila, no de un catálogo que la
             * pantalla tenga que cargar aparte. Medido: 36 kB contra 29, y una
             * sola vuelta. */
            .select('id, branch_id, credito:credito_erp, documento:numero_doc, fecha, '
                  + 'cliente, total, abonado, saldo, ultimo_abono_el, anulado_el, '
                  + 'customer_id, vendedor_id, vendedor:employees(name)')
            // `id` desempata: una fecha llega a tener 12 créditos, y sin él el
            // corte entre páginas puede repetir uno y saltarse otro.
            .order('fecha', { ascending: true })
            .order('id', { ascending: true });
        if (sala) q = q.eq('branch_id', Number(sala));
        if (soloConSaldo) q = q.gt('saldo', 0.004);
        return q;
    };
    /* El filtro va a la BASE y no al navegador. La pantalla abre en «Con
     * saldo», que son 124 de 2,387: traerlas todas era bajar 839 kB en tres
     * vueltas para pintar 124 filas. Medido: 710 ms y 839 kB contra 138 ms y
     * 43 kB. Y es la regla de siempre — un tope se aplica ANTES del filtro, así
     * que filtrar acá y no allá no es sólo lento: con más de 1000 filas sería
     * «los que cumplen entre los primeros N». */
    /* `fetchAllRows` y no un `.range()` a mano: sin filtro son 2,387 filas y
     * PostgREST trunca en 1000 **sin dar error**. */
    /* `completo`: una página que falla no puede devolver la cartera a medias
     * como si estuviera entera, ni la primera, una cartera vacía. Antes salía
     * siempre `ok: true` y la rama de error de la vista no corría nunca: un
     * fallo de red pintaba «no hay créditos» sin aviso (2026-10-21). */
    const creditos = await fetchAllRows(armar, { completo: true });
    if (creditos === null) return { ok: false, creditos: [], error: new Error('No se pudo leer la cartera.') };
    const netos = await restarLoPagado(creditos);
    return { ok: true, creditos: netos ?? creditos, pagadoSinLeer: netos === null };
}

/** Cuándo se leyó la cartera por última vez. Una pantalla congelada se ve igual
 *  de bien que una fresca: sin esto no hay forma de distinguirlas. */
export async function fetchUltimaLectura() {
    const { data, error } = await supabase.from('creditos_sync')
        .select('corrio_el, filas, cambios, ok, error').maybeSingle();
    if (error) { console.error('creditos: fetchUltimaLectura failed:', error.message); return null; }
    return data;
}

/**
 * Releer de la caja los créditos de HOY de la sala (o de todas, con alcance
 * total) y dejarlos en el espejo.
 *
 * La pantalla lo pide al abrirse, cada minuto mientras está a la vista y cuando
 * una búsqueda no encuentra nada (`motivo: 'busqueda'`). El servidor pone el
 * tope —una lectura por sala por minuto, compartida entre todas las pantallas—,
 * así que llamarlo seguido es barato: casi siempre contesta sin tocar la caja.
 *
 * Devuelve `{ ok, leidas, cambiadas, leido_el }`; `cambiadas > 0` es la señal
 * para recargar la lista.
 */
export function refrescarCreditosDeHoy({ sala = null, motivo = null } = {}) {
    return pedir({ accion: 'refrescar_hoy', sala, motivo });
}

/**
 * El anticipo de lo apartado, abonado a su factura al crédito (2026-10-20).
 * Sin `credito` contesta los `candidatos`: los créditos de ese cliente en la
 * sala que pueden recibirlo, leyendo el día de hoy en el origen.
 */
export function aplicarAnticipoACredito({ sala, apartado, credito = null }) {
    return pedir({ accion: 'aplicar_anticipo', sala, apartado, credito });
}

/**
 * Pagar: UN documento que cubre uno o varios créditos del mismo cliente.
 *
 * Reemplazó al abono suelto (`abonar`, retirado el 2026-12-17: no llevaba clave de envío). La diferencia no es de forma:
 * un pago es el documento —un monto, una referencia, una vez— y los abonos
 * dicen cuánto de él se aplicó a cada crédito. Sin esa separación, una
 * transferencia que paga tres créditos se anexaría tres veces y la suma de los
 * abonos daría el triple de lo que el banco movió.
 *
 * Medido el 2-sep: **24 de los 43 clientes con saldo tienen más de un crédito**,
 * y uno tiene once. No es un caso raro.
 *
 * Puede devolver 207: entraron algunos y otros no. El sistema de la caja recibe
 * un abono por llamada y no hay forma de hacerlo atómico, así que lo que entró
 * queda registrado y `aviso` dice qué faltó.
 */
export function pagarCreditos({
    sala, forma = 'Efectivo', documento = '', montoDocumento, aplicaciones,
    comprobanteUrl = null, lectura = null, fechaDocumento = null, pos = null,
    motivo = null, requiereAprobacion = false, claveEnvio = null, otraVenta = null,
}) {
    return pedir({
        accion: 'pagar', sala, forma, documento, montoDocumento, aplicaciones,
        comprobanteUrl, lectura, fechaDocumento, pos, motivo, requiereAprobacion,
        // La otra venta que el mismo voucher pagó (2026-11-25): `{ id }` si la
        // pantalla la encontró, `{ numero }` si quien cobra la escribió.
        otraVenta: otraVenta?.id ? { id: Number(otraVenta.id), clase: otraVenta.clase === 'movimiento' ? 'movimiento' : 'venta' }
            : otraVenta?.numero ? { numero: String(otraVenta.numero).trim() } : null,
        clave_envio: claveEnvio,
    });
}

/**
 * La clave de UN intento de cobro (2026-10-23).
 *
 * Un abono en la caja no se deshace. Si la llamada corta con el abono ya
 * hecho —504, la red del mostrador—, la pantalla dice «No se pudo cobrar» y el
 * segundo toque cobraba otra vez. Con la clave, `creditos-erp` reclama el
 * envío antes de tocar la caja: el reintento con la MISMA clave recibe la
 * respuesta del primero, o «se está enviando» si todavía no terminó.
 *
 * Sólo tiene que no repetirse, no ser secreta. En la app (Hermes no trae
 * `randomUUID`) se arma con `getRandomValues` o, como último recurso, la hora.
 */
export function nuevaClaveDeCobro() {
    const c = globalThis.crypto;
    if (c?.randomUUID) return c.randomUUID();
    if (c?.getRandomValues) {
        const b = new Uint8Array(16);
        c.getRandomValues(b);
        return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    }
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * ¿El próximo intento tiene que llevar la MISMA clave?
 *
 * Sí cuando no se sabe si el cobro entró: la petición no llegó a contestar
 * (red, 504 sin cuerpo) o el servidor dice que ese envío todavía está en
 * curso. Con cualquier respuesta del servidor —cobró, quedó a medias, lo
 * rechazó— el intento terminó y el siguiente es uno NUEVO: reusar la clave
 * devolvería la respuesta vieja en vez de cobrar lo que faltó.
 */
export function cobroSinRespuesta(r) {
    if (!r) return true;
    if (r.codigo === 'envio_en_curso') return true;
    return !!r.error && typeof r.error !== 'string';
}

/**
 * Resolver un abono en aprobación: se aprueba o se rechaza **crédito por
 * crédito**.
 *
 * Pedido del usuario (2-sep): «en la solicitud se debe poder confirmar
 * individualmente si van más de 1 cuenta a abonar, si se rechaza 1 o más con
 * motivo». Tiene sentido: una liquidación del ISSS puede cubrir tres créditos y
 * que dos correspondan y el tercero no.
 *
 * Rechazar **deshace** ese abono en el sistema de la caja —se puede desde hoy,
 * la acción de borrado se auditó esta mañana— y devuelve el saldo al crédito.
 * Aprobar sólo confirma: el abono ya estaba aplicado.
 */
export function resolverAbonoEnAprobacion({ solicitud, decisiones }) {
    return pedir({ accion: 'resolver_otro', solicitud, decisiones });
}

/** Los otros créditos con saldo del MISMO cliente en esa sala. Por ficha y no
 *  por nombre: el nombre sale de cómo se escribió la factura, y repartir un
 *  pago por nombre le abonaría a otra persona. */
export async function fetchCreditosDelCliente(creditoId) {
    const { data, error } = await supabase.rpc('creditos_del_cliente', { p_credito_id: Number(creditoId) });
    if (error) { console.error('creditos: creditos_del_cliente failed:', error.message); return null; }
    // Sin saber lo ya pagado no se reparte un cobro.
    const netos = await restarLoPagado(data || []);
    return netos && netos.filter((c) => !(c.ya_pagado > 0.004) || c.saldo > 0.004);
}

/**
 * Lee el comprobante de un pago que NO es efectivo y devuelve lo que dice.
 *
 * El orden es al revés que en la salida de una bolsa: allá la persona escribe y
 * la foto confirma; acá la foto va primero y LLENA. La diferencia es de quién es
 * el dato — en una salida el monto lo decide quien saca el dinero, y en un abono
 * lo decide el papel que el cliente trajo. Escribirlo primero es invitar a
 * escribir lo que se esperaba y no lo que el documento dice.
 *
 * La imagen viaja INLINE y no por el bucket: la verificación pasa ANTES de
 * guardar, y subir para verificar dejaría en el bucket la basura de cada intento
 * fallido — justo las fotos que se decidió no conservar.
 */
export async function leerPagoDeCredito(archivo, { forma, saldo }) {
    try {
        const base64 = await aBase64Reducido(archivo);
        const { data, error } = await supabase.functions.invoke('leer-pago-de-credito', {
            body: {
                imagenBase64: base64,
                /* El tipo que se declara es el del DATO que va, no el del
                 * archivo que se eligió: la reducción devuelve JPEG siempre,
                 * y un PDF se manda tal cual porque no se reduce. Decir
                 * `image/png` sobre bytes JPEG es pedirle al lector que
                 * adivine. */
                // En el teléfono el archivo trae `tipo` y no `type`.
                mimeType: (archivo.type || archivo.tipo) === 'application/pdf' ? 'application/pdf' : 'image/jpeg',
                forma: String(forma || '').toLowerCase(),
                saldo,
            },
        });
        if (error) return { error };
        if (!data || data.error) return { error: new Error(data?.error || 'NO_SE_PUDO_LEER') };
        return data;
    } catch (err) {
        return { error: err };
    }
}

/** El papel, al bucket privado. Se sube DESPUÉS de que la lectura pasó: así el
 *  bucket no acumula los intentos descartados. */
export async function subirComprobanteDeAbono(archivo, sala) {
    const ext = (archivo.name?.split('.').pop() || 'jpg').toLowerCase();
    const path = `abonos-credito/${sala}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    try {
        return await subirArchivo('payment-proofs', path, archivo, { contentType: archivo.type });
    } catch (err) {
        throw new Error(`No se pudo subir el comprobante: ${err.message}`);
    }
}

/**
 * Los abonos que el SISTEMA DE LA CAJA tiene de un crédito, con fecha y hora.
 *
 * ⚠️ Esto corrige una afirmación que el portal dio por buena todo el 2-sep: que
 * «el origen no expone la fecha de sus abonos, sólo el acumulado». Es falso —
 * su panel trae la tabla completa. La conclusión salió de mirar el LISTADO de
 * créditos, que sí da sólo el total, y de no abrir el panel.
 *
 * Se lee al abrir la ficha y no en el cron: es una petición de ~250 ms por
 * crédito, y traerla cada diez minutos serían 124 peticiones para algo que se
 * mira de a uno.
 */
/**
 * Las ventas de hoy o ayer en la sucursal que valen EXACTAMENTE lo que sobra
 * de un voucher (2026-11-25): «¿no puede enlazar ya la venta y la inyección
 * pagada con tarjeta?». Las de tarjeta primero. → `{ ok, ventas: [...] }`.
 */
export async function fetchVentasParaVoucher({ sala, monto, total = null, documento = null }) {
    // `total` y `documento` del voucher: el ingreso de caja anotado con ese
    // mismo papel (la aplicación de una inyección) sale primero y marcado.
    return pedir({ accion: 'ventas_para_voucher', sala, monto, total, documento });
}

/**
 * Lo que una corrección borró en la caja y todavía no se repuso (2026-12-17).
 * Lo reintenta `sync-creditos` cada 10 minutos; mientras tanto, la ficha del
 * crédito lo dice para que nadie lo abone a mano y lo cobre dos veces.
 * → `{ data: [{ monto, forma, intentos, created_at, ultimo_error }], error }`.
 */
export async function fetchAbonosPorReponer({ sala, credito }) {
    const { data, error } = await supabase.from('creditos_abonos_por_reponer')
        .select('id, monto, forma, documento, intentos, created_at, ultimo_error, avisado_at, ids_tras_borrar')
        .eq('branch_id', Number(sala)).eq('credito_erp', String(credito))
        // Vigente: el mismo criterio que el freno del servidor
        // (`reposicionPendiente` en supabase/functions/_shared/reponerAbono.ts).
        .is('repuesto_at', null).is('cerrado_at', null).order('created_at', { ascending: true });
    return { data: data ?? [], error };
}

/**
 * Cerrar a mano una reposición que el portal no pudo cerrar solo (2026-12-17).
 * Sólo quien aprueba correcciones de Cuentas por cobrar.
 * - Con `abono` (el número del abono en la caja, de `fetchHistorialDelOrigen`):
 *   se comprueba en la caja, se anota con su forma real y queda repuesta.
 * - `nota` obligatoria siempre (10+ letras). Sin `abono`, dice cómo se resolvió y no
 *   se anota ningún cobro.
 * Responde `{ ok, repuesto, anotado }` o `{ ok: false, error }`.
 */
export async function cerrarReposicion({ id, abono = null, nota = '' }) {
    return pedir({ accion: 'cerrar_reposicion', id, abono, nota });
}

export async function fetchHistorialDelOrigen({ sala, credito }) {
    return pedir({ accion: 'historial', sala, credito });
}

/**
 * Pedir que se anule o se corrija un abono ya cobrado.
 *
 * Quien cobró NO puede deshacerlo: un abono aplicado es dinero, y borrarlo en
 * silencio es justamente lo que la bitácora existe para impedir. Va como
 * solicitud, la decide `requests_cuentas_por_cobrar`, y se aplica desde la
 * bandeja como cualquier otra.
 *
 * ⚠️ **Corregir se aplica BORRANDO el abono y volviendo a hacerlo** — decisión
 * del usuario y lo único que el sistema de la caja permite: su panel abona y
 * borra, no edita. Deja dos renglones en el historial de allá, y eso es la
 * verdad: un abono corregido no es el mismo abono.
 */
export function pedirCorreccionDeAbono({
    sala, credito, abonoErp, que, motivo,
    montoActual = null, montoNuevo = null, formaActual = null, formaNueva = null,
    documentoNuevo = null, fechaDocumento = null, pos = null,
    comprobanteUrl = null, lectura = null, cliente = null,
}) {
    return pedir({
        accion: 'pedir_correccion', sala, credito, abonoErp, que, motivo,
        montoActual, montoNuevo, formaActual, formaNueva,
        documentoNuevo, fechaDocumento, pos, comprobanteUrl, lectura, cliente,
    });
}

/** Aplicar una corrección ya aprobada. La llama quien decide, no quien pidió. */
export function aplicarCorreccionDeAbono(solicitudId) {
    return pedir({ accion: 'aplicar_correccion', solicitud: solicitudId });
}

/** Los POS con los que se cobra con tarjeta. Salen de la tabla: sumar uno es
 *  una fila, no un despliegue. */
export async function fetchPosProveedores() {
    const { data, error } = await supabase.from('pos_proveedores')
        .select('codigo, nombre').eq('activo', true).order('orden');
    if (error) { console.error('creditos: fetchPosProveedores failed:', error.message); return null; }
    return data || [];
}

/**
 * Todo lo de UN crédito: la ficha, los renglones de la COMPRA y el historial de
 * abonos, en una sola llamada.
 *
 * La compra sale de las ventas del portal y no del sistema de origen —
 * verificado: los 124 créditos con saldo tienen sus 238 renglones acá—, así que
 * abrir la ficha no sale a la red del otro sistema.
 */
export async function fetchCreditoDetalle(id) {
    const { data, error } = await supabase.rpc('credito_detalle', { p_id: Number(id) });
    if (error) { console.error('creditos: credito_detalle failed:', error.message); return { error }; }
    const ficha = /** @type {any} */ (data);
    if (!ficha?.credito) return ficha || null;
    const [neto] = (await restarLoPagado([{ ...ficha.credito, id: Number(id) }])) ?? [null];
    return neto ? { ...ficha, credito: neto } : { ...ficha, pagadoSinLeer: true };
}

/**
 * Los cobros de crédito que hizo el PORTAL — quién, a quién y con qué.
 *
 * ── Por qué esta lista existe, y por qué el movimiento de la caja no alcanza ─
 * Un cobro en efectivo entra al cajón, y el sistema de la caja lo anota como
 * un renglón que dice `POR ABONO A CREDITO` y **nada más**: ni el cliente, ni
 * el crédito, ni quién cobró. Es el mismo texto en los 112 medidos. Así que
 * ese renglón sirve para cuadrar el dinero y no sirve para lo otro —«¿se hizo
 * o no se hizo?»—, que es justo lo que se pregunta al minuto de cobrar.
 *
 * Y hay una mitad que allá no aparece nunca: un cobro por transferencia o con
 * tarjeta no entra al cajón, así que el sistema de la caja no lo anota. Sin
 * esta lista, esos cobros no se ven en ninguna pantalla de efectivo.
 *
 * ── El rango va por `created_at`, con el huso escrito ───────────────────────
 * La tabla no tiene columna de fecha: la hora del cobro es todo lo que hay.
 * Los bordes se anclan a −06:00 y no al huso del navegador — el día de un
 * cobro es el de la SALA, y un equipo en otro huso movería la frontera sin
 * avisar.
 *
 * Por `fetchAllRows` y no a secas: son pocos hoy, pero el techo de PostgREST
 * son 1000 filas y un mes de seis salas lo cruza en cuanto la costumbre se
 * asiente. Truncado en silencio, el síntoma sería un día sin cobros — que se
 * lee como una sala que no cobró, no como una lista cortada.
 */
export function fetchCobrosDelPortal({ desde, hasta, branchId = null }) {
    return fetchAllRows(() => {
        let q = supabase.from('creditos_abonos_portal')
            .select(`id, branch_id, credito_erp, factura_erp, cliente, monto, forma,
                     documento, saldo_antes, saldo_despues, abonado_por, comprobante_url,
                     erp_abono_id, anulado_at, created_at, origen, app_pago_id, detalle`)
            .order('created_at', { ascending: false });
        if (branchId) q = q.eq('branch_id', branchId);
        if (desde) q = q.gte('created_at', `${desde}T00:00:00-06:00`);
        if (hasta) q = q.lte('created_at', `${hasta}T23:59:59-06:00`);
        return q;
    });
}

/** Si el cliente lo pagó solo, desde la app y con tarjeta (n1co, 2026-10-20).
 *  Se mira también el documento —`N1CO-<orden>` (o `WOMPI-…` del historial anterior)— porque el historial
 *  que viene de la caja no trae la columna `origen` del portal. */
export const pagadoEnLaApp = (a) =>
    a?.origen === 'app' || /^(N1CO|WOMPI)-/i.test(String(a?.documento ?? ''));

/** Si un cobro entró al CAJÓN. Lo decide la forma, y por eso se escribe una
 *  sola vez: el efectivo lo va a pedir el corte en billetes; lo demás no
 *  toca la caja y sumarlo al tramo inventaría un sobrante. */
export const cobroEnEfectivo = (a) =>
    String(a?.forma ?? '').trim().toLowerCase() === 'efectivo';

/**
 * Los días que lleva un crédito, y si ya se pasó del plazo.
 *
 * La fecha va a mediodía UTC: leída como medianoche retrocede un día en
 * cualquier huso al oeste, y acá un día de más o de menos mueve a un crédito
 * del lado bueno al malo.
 *
 * `saldo` es opcional y por eso su default no es `0`: sin él la función
 * contesta sólo por la fecha, que es lo que sirve para preguntar la edad de
 * algo. Con él —que es como la usa la pantalla— «vencido» significa *debe y se
 * pasó*, no *es viejo*.
 */
export function edadDelCredito(fecha, saldo = null, hoy = new Date()) {
    if (!fecha) return { dias: null, vencido: false };
    const d = new Date(`${fecha}T12:00:00Z`);
    const ahora = new Date(`${diaSV(hoy)}T12:00:00Z`);
    const dias = Math.round((ahora - d) / 86_400_000);
    /* Vencido exige SALDO. Un crédito de hace dos años que ya se pagó tiene
     * 700 días y no debe nada: pintarlo de ámbar diría que hay algo que ir a
     * cobrar donde no hay nada, y con el filtro en «Todos» eso era la pantalla
     * entera en ámbar sobre saldos en $0.00. El plazo mide una DEUDA, no una
     * fecha. */
    const debe = saldo === null || Number(saldo) > 0.004;
    return { dias, vencido: debe && dias > DIAS_DE_PLAZO };
}

/**
 * Los créditos que tienen un cobro esperando firma.
 *
 * Desde el 2026-09-03 un cobro que necesita aprobación **no se aplica**: el
 * crédito sigue con su saldo hasta que alguien lo confirme. Eso abre un agujero
 * que el modelo viejo no tenía —allá el crédito quedaba en cero y nadie lo
 * volvía a cobrar—: dos personas pueden cobrar el mismo crédito mientras el
 * primero espera, y el cliente pagaría dos veces.
 *
 * La reserva vive en su propia tabla (`creditos_cobros_por_aprobar`) y no
 * dentro de la solicitud por dos motivos: en un array `jsonb` no hay índice
 * único que lo garantice, y leerla desde acá no puede exigir el permiso de
 * Solicitudes — quien cobra mira la cartera, no la bandeja.
 *
 * Devuelve un Map `credito_erp → { monto, cliente }` de la sala pedida. Un
 * error se propaga como Map vacío y se anota: sin la reserva el peor caso es
 * dejar cobrar dos veces, así que **quien llama tiene que tratar el fallo como
 * fallo**, no como «no hay ninguno».
 */
export async function fetchCreditosReservados(branchId = null) {
    let q = supabase.from('creditos_cobros_por_aprobar')
        .select('credito_erp, branch_id, cliente, monto, solicitud_id')
        .is('resuelto_at', null);
    if (branchId) q = q.eq('branch_id', branchId);
    const { data, error } = await q;
    if (error) {
        console.error('creditos: fetchCreditosReservados failed:', error.message);
        return { ok: false, porCredito: new Map() };
    }
    return {
        ok: true,
        porCredito: new Map((data ?? []).map(r => [
            `${r.branch_id}:${r.credito_erp}`,
            { monto: Number(r.monto), cliente: r.cliente, solicitud: r.solicitud_id },
        ])),
    };
}
