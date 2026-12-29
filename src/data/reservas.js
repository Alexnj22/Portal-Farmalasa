import { supabase } from '../supabaseClient';
import { fechaTexto } from '../utils/fecha';
import { formatMoney } from '../utils/formatNumber';
import { conDatosDeLaCompra, nombreDelRenglon, unidadesDelRenglon } from '../utils/compraSinCuenta';
import { nivelesVisibles } from '../utils/preciosDeProducto';
import { subirArchivo } from '../utils/storageFiles';
import { marcaDeFarmacia, nombreDeFarmacia } from '../utils/nombreDeFarmacia';

/**
 * Reservas de la app de clientes — migración `app_reservas_de_ofertas`.
 *
 * La sucursal NO las escribe directo: todo pasa por funciones de la base con
 * su propia guarda (`reserva_puede_manejar`: cualquier dependiente de ESA
 * sucursal, o quien edita Ofertas para clientes). El aviso a la app sale solo
 * —`avisos-clientes` mira cada minuto las reservas que pasaron a «lista»—; a
 * quien no tiene la app se le avisa por WhatsApp desde el portal.
 *
 * Una sucursal tiene decenas de reservas abiertas a lo sumo: sin paginar.
 *
 * Cómo funciona la app de clientes entera —sesión, niveles, reservas, chat,
 * mayoristas, avisos—: docs/APP-CLIENTES.md
 */

const sinError = ({ data, error }) => {
    if (error) throw error;
    return data;
};

export async function fetchReservasDeSucursal(branchId, abiertas = true) {
    // `branchId` null = todas las salas (sólo quien edita Ofertas para clientes).
    const filas = sinError(await supabase.rpc('reservas_de_sucursal', { p_branch_id: branchId == null ? null : Number(branchId), p_abiertas: abiertas })) ?? [];
    return filas.map(conDatosDeLaCompra);
}

/**
 * `estado`: 'lista' (apartada y avisada), 'retirada' o 'cancelada'.
 *
 * Al cancelar con anticipo, si el producto ya se le facturó al cliente por
 * fuera de «Retirar», la base lanza `VENTA_YA_FACTURADA` con las facturas en
 * `details` (2026-10-26) y hay que volver a llamar diciendo si el anticipo se
 * descontó en esa venta (`anticipoEnVenta`): true cancela sin saldo a favor.
 */
export async function cambiarEstadoReserva(id, estado, motivo = null, anticipoEnVenta = null) {
    const args = { p_id: id, p_estado: estado, p_motivo: motivo };
    if (anticipoEnVenta != null) args.p_anticipo_en_venta = anticipoEnVenta;
    return sinError(await supabase.rpc('reserva_cambiar_estado', args));
}

/**
 * Cierra una reserva con la venta que ya se le hizo en caja por fuera
 * (`vendida_aparte`, 2026-11-20): queda retirada y amarrada a esa factura.
 * `anticipoDescontado` true = el anticipo se usó en esa venta (no deja saldo a
 * favor); false = pagó la factura completa (el anticipo queda a su favor).
 */
export async function amarrarReservaAVenta(id, invoiceId, anticipoDescontado) {
    return sinError(await supabase.rpc('reserva_amarrar_a_venta', {
        p_id: Number(id), p_invoice_id: Number(invoiceId), p_anticipo_descontado: !!anticipoDescontado,
    }));
}

/** Las facturas que trae un `VENTA_YA_FACTURADA`, o null si el error es otro. */
export function ventasDelError(err) {
    if (err?.message !== 'VENTA_YA_FACTURADA') return null;
    try { return JSON.parse(err.details) ?? []; } catch { return []; }
}

/**
 * La sala decide sobre la receta que el cliente subió (2026-10-12).
 * `decision`: 'aprobada' (la reserva pasa a pendiente), 'otra_foto' (sigue en
 * revisión) o 'rechazada' (se cancela). El motivo es obligatorio salvo al
 * aprobar. La función avisa al cliente y anota la bitácora por su cuenta.
 */
export async function decidirReceta(id, decision, motivo = null) {
    return sinError(await supabase.rpc('reserva_receta_decidir', {
        p_id: Number(id), p_decision: decision, p_motivo: String(motivo ?? '').trim() || null,
    }));
}

/** Las horas que una receta lleva esperando: a las 4 se avisa a supervisión. */
export const HORAS_RECETA_URGENTE = 4;

// Los plazos de una reserva (sin foto, receta sin revisar, sin preparar,
// pagada, saldo a favor) NO se escriben acá: viven en `reserva_plazos()` y cada
// fila de `reservas_de_sucursal` trae `plazo_hasta` (hasta cuándo vale su
// estado) y `horas_al_preparar` (2026-10-21). Antes había copias a mano.

export async function marcarAvisadaPorWhatsapp(id) {
    sinError(await supabase.rpc('reserva_avisada_whatsapp', { p_id: id }));
}

export const codigoDeReserva = (id) => `R-${String(id).padStart(6, '0')}`;

const quienSaluda = (sala) => (marcaDeFarmacia(sala) === 'otra' ? nombreDeFarmacia(sala) : `Farmacia Salud ${sala ?? ''}`);

/** El mensaje que el dependiente manda por WhatsApp a quien no tiene la app. */
export function mensajeDeReservaLista(r, sala) {
    const nombre = String(r.cliente ?? '').trim().split(/\s+/)[0] ?? '';
    const primero = nombre ? nombre[0] + nombre.slice(1).toLowerCase() : '';
    return `Hola${primero ? ` ${primero}` : ''}, le saludamos de ${quienSaluda(sala)}. `
        + `Su reserva ${codigoDeReserva(r.id)} (${r.cantidad} × ${nombreDelRenglon(r)}) ya está lista. `
        // El plazo es un día entero, no una hora (2026-10-20): se dice el día.
        + (r.vence_at ? `Puede pasar a retirarla hasta el ${fechaTexto(r.vence_at, { weekday: 'long', day: 'numeric', month: 'long' })}` : 'Puede pasar a retirarla')
        // Sólo una reserva de oferta tiene «precio de oferta» (2026-10-22): la
        // apartada en sala lleva el precio de ese día, que también se respeta.
        + (r.oferta ? '; el precio de oferta se respeta. ¡Le esperamos!' : '; se respeta el precio con que la apartó. ¡Le esperamos!');
}

/**
 * El mensaje de un encargo para quien no tiene la app (2026-10-22): con el
 * precio y la fecha que confirmó Bodega, o que ya llegó.
 */
export function mensajeDeEncargo(e, sala) {
    const nombre = String(e.cliente ?? '').trim().split(/\s+/)[0] ?? '';
    const primero = nombre ? nombre[0] + nombre.slice(1).toLowerCase() : '';
    const hola = `Hola${primero ? ` ${primero}` : ''}, le saludamos de ${quienSaluda(sala ?? e.sala)}. `;
    if (e.estado === 'listo') return `${hola}Su encargo ${e.codigo} (${e.cantidad} × ${e.producto}) ya llegó. Puede pasar a retirarlo. ¡Le esperamos!`;
    return `${hola}Conseguimos su encargo ${e.codigo} (${e.cantidad} × ${e.producto}): `
        + `${formatMoney(Number(e.precio_unitario ?? 0))} c/u, total ${formatMoney(Number(e.anticipo ?? 0))}`
        + (e.fecha_estimada ? `, llega aproximadamente el ${fechaTexto(e.fecha_estimada, { weekday: 'long', day: 'numeric', month: 'long' })}` : '')
        + '. Para pedirlo se paga completo en la sucursal. ¿Le confirmamos?';
}

/** El mensaje con el enlace de pago que manda la sala (reglamento v3). */
export function mensajeDeEnlaceDePago(e, sala) {
    const nombre = String(e.cliente ?? '').trim().split(/\s+/)[0] ?? '';
    const primero = nombre ? nombre[0] + nombre.slice(1).toLowerCase() : '';
    return `Hola${primero ? ` ${primero}` : ''}, le saludamos de ${quienSaluda(sala)}. `
        + `Este es el enlace para pagar ${formatMoney(Number(e.monto ?? 0))} de ${e.codigo}${e.detalle ? ` (${e.detalle})` : ''}: ${e.url} `
        + 'Puede pagar con tarjeta. Al pagarlo queda registrado y le avisamos cuando esté listo para retirar.';
}

/** El teléfono en formato de WhatsApp (El Salvador): sólo dígitos, con 503. */
export function whatsappDe(telefono) {
    const d = String(telefono ?? '').replace(/\D/g, '');
    if (d.length === 8) return `503${d}`;
    if (d.length === 11 && d.startsWith('503')) return d;
    return null;
}

// ── Encargos (2026-10-07) ────────────────────────────────────────────────────
// Lo que el cliente pide desde la app porque no hay en ninguna sucursal. Lo
// ven la sala del retiro y Bodega (con `null`, todos: Bodega o quien maneja
// ofertas para clientes).

export const codigoDeEncargo = (id) => `E-${String(id).padStart(6, '0')}`;

export async function fetchEncargos(branchId, abiertos = true) {
    return sinError(await supabase.rpc('encargos_de_sucursal', { p_branch_id: branchId == null ? null : Number(branchId), p_abiertos: abiertos })) ?? [];
}

/** `accion`: confirmar (con precio y fecha), rechazar (con nota), pedido, listo o entregado. */
export async function responderEncargo(id, accion, { precio = null, fecha = null, nota = null } = {}) {
    return sinError(await supabase.rpc('encargo_responder', { p_id: id, p_accion: accion, p_precio: precio, p_fecha: fecha, p_nota: nota }));
}

// ── Reserva hecha en la sucursal, con anticipo (2026-10-07) ────────────────

/** Las listas de la venta con que se aparta en sala: del canónico, hasta
 *  Mayoreo (el «Mayoreo Plus» de la app); Premium y Precio 7 no. */
export const LISTAS_DE_APARTADO = nivelesVisibles('mayoreo');
// Política: anticipo de al menos el 50 % y 7 días para retirarla. Desde el
// 2026-10-20 el alta va por `DialogoApartar` + `apartado_aplicar`; la función
// vieja de la base (`reserva_en_sucursal_crear`) se quitó el 2026-10-21.

/** La lista de precio que le toca al cliente (la decide la base, ver `listaQueLeToca`). */
export async function listaDelCliente(customerId) {
    return sinError(await supabase.rpc('lista_de_precio_del_cliente', { p_customer: Number(customerId) }));
}

/**
 * Las presentaciones con precio de un producto, de la menor a la mayor.
 * `precio` es la viñeta; `listas`, las de la venta con que se puede apartar
 * (viñeta a Mayoreo Plus, 2026-11-03) — la base acepta las mismas en
 * `precio_de_apartado_valido`.
 */
export async function preciosDeProducto(productId) {
    const filas = sinError(await supabase.from('product_precios')
        .select('vineta, descuento_1, vip, clinica, mayoreo, factor, presentaciones(tipo)')
        .eq('product_id', Number(productId)).eq('activo', true).gt('vineta', 0)
        // El segundo orden es fijo: `variante` y un borrador guardado dependen de él.
        .order('factor', { ascending: true }).order('id', { ascending: true }));
    // El catálogo puede traer la MISMA presentación dos veces (mismo tipo,
    // factor y precios, con otro id de presentación): se ofrece una sola. Con
    // algún precio distinto es otra presentación, y se ofrecen las dos.
    const vistas = new Set();
    const veces = new Map();
    return (filas ?? []).map((f) => ({
        precio: Number(f.vineta), factor: Number(f.factor) || 1, tipo: f.presentaciones?.tipo ?? 'Unidad',
        listas: LISTAS_DE_APARTADO.map((l) => ({ ...l, precio: Number(f[l.key]) || 0 })).filter((l) => l.precio > 0),
    })).filter((p) => {
        const k = JSON.stringify([p.tipo, p.factor, p.precio, p.listas]);
        if (vistas.has(k)) return false;
        vistas.add(k);
        return true;
    }).map((p) => {
        const k = `${p.tipo}|${p.factor}|${p.precio}`;
        const n = (veces.get(k) ?? 0) + 1;
        veces.set(k, n);
        return n > 1 ? { ...p, variante: n } : p;
    });
}

/**
 * Mandar a la caja la venta de una reserva (o de los renglones de un pedido),
 * ya armada: producto, cliente y vendedor —quien la envía— (2026-10-21).
 * La arma `armarVenta` del núcleo dentro de la función `preventa-caja`; la base
 * decide si se puede (permiso, sala, una sola preventa viva). Cuando la venta
 * se factura, la reserva se cierra sola.
 *
 * Devuelve `{ ok, referencia, externo_id, cliente_generico, avisos }` o
 * `{ ok: false, error }` con el motivo del servidor. Si pudo haber llegado trae `codigo`
 * o `sinSaber` (ver `avisoDeDuda`). Al enviarla de nuevo, el servidor la busca
 * primero. Con `preguntarPor` la anterior no aparece en caja: otra sale sólo si la
 * persona dice que no está, con esa preventa en `noEstan`. Nunca lanza.
 */
export async function enviarPreventa(reservaIds, noEstan = []) {
    try {
        const { data, error } = await supabase.functions.invoke('preventa-caja', {
            body: { accion: 'enviar', reservas: (reservaIds || []).map(Number), no_estan_en_caja: noEstan.map(Number) },
        });
        if (error) {
            // El motivo real viaja en el CUERPO (ver `pedir` en data/creditos).
            let cuerpo = null;
            try { cuerpo = await error.context?.json(); } catch { /* sin cuerpo legible */ }
            // Pudo haber llegado: lo dice el servidor, o no hubo respuesta suya.
            if (!cuerpo?.error) return { ok: false, error, sinSaber: true };
            return { ok: false, error: cuerpo.error, ...(cuerpo.codigo ? { codigo: cuerpo.codigo } : {}), ...(cuerpo.varias ? { varias: true } : {}),
                ...(cuerpo.se_puede_repetir && cuerpo.preventa_id ? { preguntarPor: Number(cuerpo.preventa_id) } : {}) };
        }
        return data ?? { ok: false, error: new Error('NO_SE_PUDO') };
    } catch (err) {
        return { ok: false, error: err, sinSaber: true };
    }
}

/** El envío a domicilio de la app (una fila en `app_ajustes`). */
export async function fetchAjustesEnvio() {
    return sinError(await supabase.from('app_ajustes')
        .select('envio_activo, envio_costo, envio_gratis_desde, envio_nota, updated_at').eq('id', true).maybeSingle());
}

export async function guardarAjustesEnvio({ activo, costo, gratisDesde, nota }, employeeId) {
    const filas = sinError(await supabase.from('app_ajustes').update({
        envio_activo: !!activo, envio_costo: Number(costo), envio_gratis_desde: gratisDesde == null || gratisDesde === '' ? null : Number(gratisDesde),
        envio_nota: String(nota ?? '').trim(), updated_at: new Date().toISOString(), updated_by: employeeId ?? null,
    }).eq('id', true).select('id'));
    // Sin policy que lo deje, el UPDATE devuelve 0 filas sin error: se dice.
    if (!filas?.length) throw new Error('No tienes permiso para cambiar el envío a domicilio.');
}

/**
 * El saldo a favor (anticipo de una reserva vencida, o lo pagado en línea que
 * no se entregó) se aplica en caja de CUALQUIER sala (2026-10-19). Desde el
 * 2026-10-21 es un CRÉDITO: se usa por partes (`monto`, con lo que queda como
 * tope) y lo usado se convierte en puntos del cliente, que la caja descuenta
 * como cualquier canje. `prueba` es la tarjeta de Puntos Salud (o su QR), el
 * DUI o el teléfono de la ficha: la base confirma con eso al titular.
 */
export async function usarSaldoAFavor(id, monto, prueba) {
    return sinError(await supabase.rpc('reserva_usar_saldo_favor', {
        p_id: Number(id), p_monto: Number(monto), p_prueba: String(prueba ?? '').trim(),
    }));
}

/**
 * Saldo a favor como PAGO (2026-11-21): se aparta `monto` (baja el saldo y
 * nace un uso), se factura la compra completa y después se aplica como el
 * anticipo de un retiro: el vale (si salió de efectivo y lo demás también se
 * paga en efectivo) o el abono al crédito. Devuelve
 * `{ uso_id, monto, queda, codigo, cliente, efectivo }`.
 */
export async function apartarSaldoAFavor(id, monto, prueba) {
    return sinError(await supabase.rpc('saldo_favor_apartar', {
        p_id: Number(id), p_monto: Number(monto), p_prueba: String(prueba ?? '').trim(),
    }));
}

/** Soltar un saldo apartado que no se va a usar: el monto vuelve al saldo. */
export async function soltarSaldoAFavor(usoId, motivo = null) {
    return sinError(await supabase.rpc('saldo_favor_soltar', { p_uso: Number(usoId), p_motivo: motivo }));
}

/** Ligar el saldo apartado a la preventa que lo lleva (si se descarta, se suelta solo). */
export async function ligarSaldoAPreventa(usoId, preventaId) {
    return sinError(await supabase.rpc('saldo_favor_ligar_preventa', { p_uso: Number(usoId), p_preventa: Number(preventaId) }));
}

/** El saldo apartado de la sucursal que falta aplicar a su factura. */
export async function fetchSaldoPorAplicar(branchId) {
    return (sinError(await supabase.rpc('saldo_favor_por_aplicar', { p_branch: Number(branchId) }))) ?? [];
}

/**
 * Devolver en dinero un saldo a favor (2026-10-19): sólo administración
 * (`dash_reservas_devolver_saldo`), con motivo. La devolución se hace afuera;
 * acá queda quién la autorizó, cuándo, cuánto y por qué, y el saldo deja de
 * estar disponible. La base lo rechaza sin el permiso.
 */
export async function devolverSaldoAFavor(id, motivo) {
    return sinError(await supabase.rpc('reserva_saldo_devolver', { p_id: Number(id), p_motivo: String(motivo ?? '').trim() }));
}

/**
 * Un saldo a favor por el código que el cliente muestra (R-… o P-…), de
 * cualquier sala (2026-10-19): se usa en cualquier sucursal. Sin `prueba` (o
 * con una que no es del titular) la base sólo dice que existe y dónde nació
 * (`confirmado: false`): ni el nombre ni el monto (2026-10-21).
 */
export async function buscarSaldoAFavor(codigo, prueba = null) {
    return sinError(await supabase.rpc('saldo_favor_buscar', {
        p_codigo: String(codigo ?? '').trim(), p_prueba: prueba ? String(prueba).trim() : null,
    })) ?? [];
}

/**
 * La receta aprobada en la app para un renglón del libro bajo receta
 * (2026-10-19): misma ficha y producto, aprobada en los 60 días previos. Trae
 * la ruta de la foto (bucket privado de la app), quién la aprobó y cuándo.
 */
export async function recetaDeLaAppParaDispensacion(dispensacionId) {
    return sinError(await supabase.rpc('receta_app_de_dispensacion', { p_dispensacion_id: Number(dispensacionId) })) ?? [];
}

// ── Apartar o encargar desde la sala (2026-10-20) ──────────────────────────
// El cobro del anticipo va por `anotarIngreso` con el tipo APARTADO; esto es
// lo que la pantalla necesita ANTES de cobrar.

/** ¿Se aparta (hay en la sala y no es insumo) o se encarga? Con los precios del catálogo. */
export async function opcionesDeApartado(branchId, productoId, factor, cantidad) {
    return sinError(await supabase.rpc('apartado_opciones', {
        p_branch_id: Number(branchId), p_producto_id: Number(productoId), p_factor: Number(factor) || 1, p_cantidad: Number(cantidad) || 1,
    }));
}

/** Lo que hay que saber para retirar lo apartado: total, lo pagado separado
 *  por dónde está el dinero (efectivo de la caja, otras formas, en línea) y si
 *  el anticipo ya se aplicó a su factura. `ref`: `{ reserva_id }` o `{ encargo_id }`. */
export async function fetchParaRetirar(branchId, ref) {
    return sinError(await supabase.rpc('apartado_para_retirar', { p_branch_id: Number(branchId), p_apartado: ref }));
}

/** Lo demás que ese cliente tiene listo en la sucursal y pagado todo en
 *  efectivo: puede ir en la misma factura y en el mismo vale (2026-12-26).
 *  Cada uno viene como lo contesta `fetchParaRetirar`. `null`: no se pudo leer. */
export async function fetchJuntosAlRetirar(branchId, ref) {
    const { data, error } = await supabase.rpc('apartado_juntos', { p_branch_id: Number(branchId), p_apartado: ref });
    if (error) { console.error('fetchJuntosAlRetirar:', error.message); return null; }
    return data ?? [];
}

/** Entregar lo apartado sin anticipo, o con el anticipo ya aplicado. */
export async function entregarApartado(branchId, ref) {
    return sinError(await supabase.rpc('apartado_entregar', { p_branch_id: Number(branchId), p_apartado: ref }));
}

/** Apartar SIN anticipo (2026-11-05): el cliente no deja nada y la reserva
 *  queda a responsabilidad de quien la pide —la base firma con la ficha de la
 *  sesión, no con un id del navegador—. `apartado`: `{ modo: 'nueva', … }` o
 *  `{ modo: 'pedido', customer_id, lineas }`. Devuelve `{ codigo, id, ids, vence_at, … }`. */
export async function apartarSinAnticipo(branchId, apartado) {
    return sinError(await supabase.rpc('apartado_sin_anticipo', { p_branch_id: Number(branchId), p_apartado: apartado }));
}

/** Registrar un encargo SIN cobrar: Compras o administración confirma precio y fecha. */
export async function crearEncargoEnSucursal({ branchId, customerId, productoId, productoNombre, factor, cantidad, nota }) {
    return sinError(await supabase.rpc('encargo_en_sucursal_crear', {
        p_branch_id: Number(branchId), p_customer_id: Number(customerId), p_producto_id: Number(productoId),
        p_producto_nombre: productoNombre, p_factor: Number(factor) || 1, p_cantidad: Number(cantidad), p_nota: nota?.trim() || null,
    }));
}

/** Varios productos en un mismo encargo (2026-10-22): un encargo por producto,
 *  todos en una sola llamada —se registran todos o ninguno—. `lineas`:
 *  `[{ productoId, productoNombre, factor, cantidad }]`, y desde el 2026-11-24
 *  también productos que no están en el catálogo (`lineaNueva` de
 *  `utils/apartar`: `{ nuevo: true, productoNombre, cantidad, srs, nota, fotoUrl }`).
 *  Devuelve `[{ id, codigo, producto_nombre, cantidad, nuevo }]`. */
export async function crearEncargosEnSucursal({ branchId, customerId, lineas, nota }) {
    return sinError(await supabase.rpc('encargos_en_sucursal_crear', {
        p_branch_id: Number(branchId), p_customer_id: Number(customerId), p_nota: nota?.trim() || null,
        p_lineas: lineas.map((l) => (l.nuevo
            ? { nuevo: true, nombre: String(l.productoNombre ?? '').trim(), cantidad: Number(l.cantidad),
                srs: l.srs ?? null, nota: l.nota?.trim() || null, foto_url: l.fotoUrl ?? null }
            : { producto_id: Number(l.productoId), producto_nombre: l.productoNombre,
                factor: Number(l.factor) || 1, cantidad: Number(l.cantidad) })),
    }));
}

// ── Encargar un producto que NO tenemos (2026-10-21) ───────────────────────
// La sala escribe el nombre, lo busca en el SRS y puede agregar una foto. Si
// no aparece en el SRS va igual, como consulta: Bodega responde precio y fecha
// o que no se puede (con motivo). Cuando Bodega lo crea y ya está en el
// catálogo, lo vincula al encargo; sin eso no se marca «Llegó».

/** Lo que se guarda del registro del SRS que eligió la sala. */
export const srsParaEncargo = (r) => (r ? {
    nombre: r.nombre, lab: r.lab, forma: r.forma, principio: r.principio, conc: r.conc,
    noregistro: r.noregistro, estatus: r.estatus,
} : null);

/** La foto va a `encargos-fotos/<sala>/…`; devuelve la URL que se guarda. */
export async function subirFotoDeEncargo(branchId, archivo) {
    const ext = (String(archivo?.type ?? '').split('/')[1] || 'jpg').replace('jpeg', 'jpg');
    const nombre = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return subirArchivo('encargos-fotos', `${Number(branchId)}/${nombre}.${ext}`, archivo, { contentType: archivo?.type || 'image/jpeg' });
}

export async function crearEncargoDeProductoNuevo({ branchId, customerId, nombre, cantidad, nota, srs, fotoUrl }) {
    return sinError(await supabase.rpc('encargo_nuevo_en_sucursal_crear', {
        p_branch_id: Number(branchId), p_customer_id: Number(customerId), p_nombre: String(nombre ?? '').trim(),
        p_cantidad: Number(cantidad), p_nota: nota?.trim() || null, p_srs: srs ?? null, p_foto_url: fotoUrl ?? null,
    }));
}

/** Bodega amarra el encargo al producto que ya creó (y ya llegó al catálogo). */
export async function vincularProductoDeEncargo(id, productId) {
    return sinError(await supabase.rpc('encargo_vincular_producto', { p_id: Number(id), p_product_id: Number(productId) }));
}

// ── La reserva en camino (2026-10-22) ────────────────────────────────────────
// Lo que no llegó entero se resuelve desde Reservas: pedirlo a otra sala (con
// `usePedirTraslado` y `reserva_id` en la solicitud), encargar el resto a
// Bodega, o lo que el cliente decida. La base hace las cuentas del dinero.

/** Lo que falta por pedir, en unidades (un 2x1 pide 2 por cada una): ni llegó ni viene en camino. */
export const faltaDeReserva = (r) => Math.max(0, unidadesDelRenglon(r) - Number(r?.traslado_llegaron ?? 0) - Number(r?.traslado_por_llegar ?? 0));

/** La reserva espera una decisión de la sala (o del cliente). */
export const reservaPorResolver = (r) => ['sucursal', 'app'].includes(r?.origen) && r?.estado === 'pendiente'
    && ['rechazado', 'parcial', 'sin_existencia', 'precio'].includes(r?.traslado_estado);

/**
 * Reserva de la app que la sala todavía no apartó ni pidió (2026-10-22): si no
 * la tiene, la trae de otra sala o de Bodega. Mientras viene en camino, su
 * plazo de 24 h para preparar está detenido (`reserva_plazo_hasta`).
 */
export const reservaPorTraer = (r) => r?.origen === 'app' && r?.estado === 'pendiente' && !r?.traslado_estado;

export async function encargarRestoABodega(id, nota = null) {
    return sinError(await supabase.rpc('reserva_encargar_a_bodega', { p_id: Number(id), p_nota: nota?.trim() || null }));
}

/** El cliente acepta (o no) el precio con que Bodega consigue el resto. */
export async function decidirPrecioDeBodega(id, acepta) {
    return sinError(await supabase.rpc('reserva_precio_de_bodega', { p_id: Number(id), p_acepta: !!acepta }));
}

/**
 * Lo que decidió el cliente (reglamento, cláusula 3.6): cuánto se queda del
 * original (0 = nada) y, si quiere, una alternativa de ESTA sala. Vale para
 * reservas de la sala y de la app, pagadas en caja o en línea; al cliente de la
 * app le llega el aviso de lo que quedó `{ producto_id, producto_nombre, factor,
 * cantidad, precio }`. Lo pagado cubre primero lo que se queda, después la
 * alternativa; lo que sobre queda a su favor.
 */
export async function ajustarReserva(id, { cantidad, alternativa = null, motivo }) {
    return sinError(await supabase.rpc('reserva_ajustar', {
        p_id: Number(id), p_cantidad: Number(cantidad), p_alternativa: alternativa, p_motivo: String(motivo ?? '').trim(),
    }));
}

/**
 * El reparto del dinero de `reserva_ajustar`, para mostrarlo ANTES de
 * confirmar. Es la misma cuenta que hace la base; la que vale es la de allá.
 */
export function repartoDelAjuste({ pagado, precio, cantidad, totalAlternativa = 0 }) {
    const r2 = (n) => Math.round(Number(n) * 100) / 100;
    const queda = r2(Math.min(pagado, r2(precio * cantidad)));
    const alt = r2(Math.min(r2(pagado - queda), totalAlternativa));
    return { queda, alternativa: alt, aFavor: r2(pagado - queda - alt) };
}

/**
 * Lo pagado de una reserva para repartirlo al ajustarla: el anticipo, o el
 * total si se pagó entera (en línea, por ejemplo, el anticipo queda en 0). Un
 * cobro de prueba no cuenta, igual que en `reserva_cuenta`. Sin el envío: si
 * hay, la cuenta de la base lo deja con lo que se queda.
 */
export function pagadoDeReserva(r) {
    const total = Math.round(Number(r?.precio ?? 0) * Number(r?.cantidad ?? 0) * 100) / 100;
    const entera = r?.pago_estado === 'pagado' && !r?.pago_prueba ? total : 0;
    return Math.max(Number(r?.anticipo ?? 0), entera);
}

/** Una sola prórroga de 7 días para retirar (reglamento v2, cláusula 7). La base la limita a una. */
export async function prorrogarReserva(id) {
    return sinError(await supabase.rpc('reserva_prorrogar', { p_id: Number(id) }));
}

export async function prorrogarEncargo(id) {
    return sinError(await supabase.rpc('encargo_prorrogar', { p_id: Number(id) }));
}

/**
 * Reglamento de reservas v2, cláusula 6.4 (2026-10-30): la prórroga ya no la
 * da la sala; se PIDE con los días que necesita el cliente y el motivo, y la
 * autoriza quien tenga `dash_reservas_prorroga` (Talento Humano y Supervisión
 * de ventas). Una sola autorizada por reserva o encargo; mientras está
 * pendiente, el plazo no vence. `tipo`: 'reserva' | 'encargo'.
 */
export async function pedirProrroga(tipo, id, dias, motivo) {
    return sinError(await supabase.rpc('prorroga_pedir', {
        p_tipo: tipo, p_id: Number(id), p_dias: Number(dias), p_motivo: String(motivo ?? '').trim(),
    }));
}

/** Autorizar (con los días pedidos u otros) o negar (con motivo, que se le dice al cliente). */
export async function decidirProrroga(id, autorizar, nota, dias = null) {
    return sinError(await supabase.rpc('prorroga_decidir', {
        p_id: Number(id), p_autorizar: !!autorizar, p_nota: String(nota ?? '').trim() || null,
        p_dias: dias == null || dias === '' ? null : Number(dias),
    }));
}

/** La bandeja de quien autoriza: todas las prórrogas pendientes de la red. */
export async function fetchProrrogasPendientes() {
    return sinError(await supabase.rpc('prorrogas_pendientes')) ?? [];
}

/**
 * Las ventas que pueden ser la de cada encargo (2026-11-14): misma sala, mismo
 * producto o mismo monto, desde que se anotó. `{ [id]: [venta…] }`, de mejor a peor.
 */
export async function ventasCandidatasDeEncargos(ids) {
    const lista = (ids ?? []).map(Number).filter((n) => n > 0);
    if (!lista.length) return {};
    return sinError(await supabase.rpc('encargos_ventas_candidatas', { p_ids: lista })) ?? {};
}

/** «Ya se vendió»: el encargo se cobró como venta normal; se amarra a ese renglón y queda entregado. */
export async function encargoYaVendido(id, itemId, nota = null) {
    return sinError(await supabase.rpc('encargo_ya_vendido', { p_id: Number(id), p_item_id: Number(itemId), p_nota: nota?.trim() || null }));
}

/** El cliente ya no quiere un encargo que todavía no pagó: se cancela sin cobro (2026-11-14). */
export async function cancelarEncargoSinPago(id, motivo) {
    return sinError(await supabase.rpc('encargo_cancelar_sin_pago', { p_id: Number(id), p_motivo: String(motivo ?? '').trim() }));
}

/** Se pide sin anticipo, a cargo de quien lo acepta (2026-11-18): la base firma con la sesión. */
export async function encargoSinAnticipo(id) {
    return sinError(await supabase.rpc('encargo_sin_anticipo', { p_id: Number(id) }));
}

/** El cliente no retira (o desiste de) un encargo pagado: lo pagado queda a su favor. */
export async function pasarEncargoASaldo(id, motivo) {
    return sinError(await supabase.rpc('encargo_pasar_a_saldo', { p_id: Number(id), p_motivo: String(motivo ?? '').trim() }));
}

/** La sala pide devolver un saldo a favor en efectivo; lo autoriza administración. */
export async function pedirDevolucionEnEfectivo(id, motivo) {
    return sinError(await supabase.rpc('reserva_saldo_pedir_devolucion', { p_id: Number(id), p_motivo: String(motivo ?? '').trim() }));
}

export async function negarDevolucionEnEfectivo(id, motivo) {
    return sinError(await supabase.rpc('reserva_saldo_negar_devolucion', { p_id: Number(id), p_motivo: String(motivo ?? '').trim() }));
}

/** Amarra a la reserva el vale de caja (salida DEVOLUCION) con que se entregó. */
export async function marcarDevolucionEntregada(id, movimientoId) {
    return sinError(await supabase.rpc('reserva_devolucion_entregada', { p_id: Number(id), p_movimiento: Number(movimientoId) }));
}

/** Las devoluciones ya autorizadas que la sala todavía tiene que entregar. */
export const devolucionesPorEntregar = (filas) => (filas || []).filter((r) => r.devolucion_pedida_at
    && r.saldo_favor_devuelto_at && !r.devolucion_entregada_at);

// ── Reglamento v2 (rige desde `reglas_v2_desde()`, 2026-11-15) ─────────────

/**
 * Los plazos que rigen HOY (v1 o v2, por fecha). Los decide la base: el papel
 * y los textos los escriben de acá, nunca de una constante.
 * `{ v2, desde, dias_sin_pago, dias_anticipo, dias_pagada, dias_encargo, dias_saldo_favor, prorroga_dias }`
 */
export async function fetchReglasDeReserva() {
    return sinError(await supabase.rpc('reserva_reglas'));
}

/**
 * Anota un aviso hecho a mano (cláusula 9): por WhatsApp o por llamada. En la
 * llamada se dice si contestó y, si contestó, qué respondió.
 */
export async function registrarAvisoDeReserva({ reserva = null, encargo = null, canal, contesto = null, respuesta = null }) {
    return sinError(await supabase.rpc('reserva_registrar_aviso', {
        p_reserva: reserva == null ? null : Number(reserva), p_encargo: encargo == null ? null : Number(encargo),
        p_canal: canal, p_contesto: contesto, p_respuesta: respuesta ? String(respuesta).trim() : null,
    }));
}

/** Compras cambia la fecha estimada de un encargo; la base le avisa al cliente (cláusula 4.4). */
export async function cambiarFechaDeEncargo(id, fecha, motivo) {
    return sinError(await supabase.rpc('encargo_cambiar_fecha', {
        p_id: Number(id), p_fecha: fecha, p_motivo: motivo ? String(motivo).trim() : null,
    }));
}

/**
 * El proveedor no entregó un encargo pagado (cláusula 4.6): el cliente elige
 * `devolucion` (devolución completa, ya autorizada: sale como vale de caja) o
 * `saldo` (queda a su favor para otro producto).
 */
export async function proveedorNoEntregoEncargo(id, eleccion, motivo) {
    return sinError(await supabase.rpc('encargo_proveedor_no_entrego', {
        p_id: Number(id), p_eleccion: eleccion, p_motivo: motivo ? String(motivo).trim() : null,
    }));
}
