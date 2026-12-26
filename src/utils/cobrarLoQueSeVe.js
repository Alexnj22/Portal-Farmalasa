// ═══════════════════════════════════════════════════════════════════════════
// Lo que se cobra es lo que se ve (2026-12-23).
//
// Al abrir una preventa para cobrarla, la pantalla deja cambiar productos,
// cantidades, precio, cliente, comprobante y puntos, pero el cobro sólo viajaba
// con el número de la preventa: la caja cobraba la ORIGINAL y lo agregado se
// entregaba sin facturar. Aquí vive la regla entera:
//
//   1. se relee la preventa guardada;
//   2. si la pantalla dice otra cosa, se guarda por el camino de «Corregir»;
//   3. se relee para comprobar que quedó como se ve, y la caja dice su total;
//   4. sólo entonces se cobra, y si el total no es el que se vio, se para.
//
// Lo que no se pudo guardar NO se cobra.
//
// `preventa-caja` (Deno) usa la misma comparación como última red: sólo importa
// archivos sin dependencias y con su extensión.
// ═══════════════════════════════════════════════════════════════════════════

import { formatMoney } from './formatNumber.js';

const centavos = (v) => Math.round((Number(v) || 0) * 100);
const claveDe = (l) => `${Number(l.producto_id)}|${Number(l.factor) || 1}`;
const loteDe = (l) => {
    const nombre = String(l?.lote?.lote ?? l?.lote?.nombre ?? '').trim();
    return nombre ? `${nombre}|${String(l.lote.vence ?? '').slice(0, 10)}` : '';
};

/** Lo que dice la preventa GUARDADA (la fila de `preventas_de_sala` o de la tabla). */
export function contenidoGuardado(p) {
    const v = p?.venta ?? {};
    return {
        cliente: Number(p?.customer_id) || null,
        documento: v.documento === 'credito_fiscal' ? 'credito_fiscal' : 'consumidor_final',
        puntos: Math.trunc(Number(v.puntos) || 0),
        asegurado: Number(v.asegurado?.id) || null,
        lineas: (v.renglones ?? []).map((r) => ({
            producto_id: Number(r.producto_id), factor: Number(r.factor) || 1, cantidad: Number(r.cantidad) || 0,
            presentacion: r.id_presentacion != null ? Number(r.id_presentacion) : null,
            lista: r.lista_autorizada || null, lote: loteDe(r),
            monto: r.cobro_con_monto ? centavos(r.precio) : null,
        })),
    };
}

/** Lo que dice la PANTALLA, en la misma forma. */
export function contenidoVisto(venta) {
    return {
        cliente: Number(venta?.cliente?.id) || null,
        documento: venta?.documento === 'credito_fiscal' ? 'credito_fiscal' : 'consumidor_final',
        puntos: Math.trunc(Number(venta?.puntos) || 0),
        asegurado: Number(venta?.asegurado?.id) || null,
        lineas: (venta?.lineas ?? []).map((l) => ({
            producto_id: Number(l.producto_id), factor: Number(l.factor) || 1, cantidad: Number(l.cantidad) || 0,
            presentacion: l.presentacion != null ? Number(l.presentacion) : null,
            lista: l.lista || null, lote: loteDe(l),
            monto: l.monto != null && l.monto !== '' ? centavos(l.monto) : null,
        })),
    };
}

// Sin viñeta elegida, la base pone la suya al guardar: `null` no es un cambio.
const mismaLinea = (a, b) => a.cantidad === b.cantidad && a.lista === b.lista && a.lote === b.lote && a.monto === b.monto
    && (a.presentacion == null || b.presentacion == null || a.presentacion === b.presentacion);

/** ¿Las dos ventas dicen lo mismo? El orden de los productos no cuenta. */
export function mismoContenido(a, b) {
    if (!a || !b) return false;
    if (a.cliente !== b.cliente || a.documento !== b.documento || a.puntos !== b.puntos || a.asegurado !== b.asegurado) return false;
    if (!Array.isArray(a.lineas) || !Array.isArray(b.lineas) || a.lineas.length !== b.lineas.length) return false;
    const deB = new Map(b.lineas.map((l) => [claveDe(l), l]));
    return deB.size === b.lineas.length && a.lineas.every((l) => deB.has(claveDe(l)) && mismaLinea(l, deB.get(claveDe(l))));
}

/** Los productos cuyo precio ya no es el guardado. `filas` es la cotización que se ve. */
export function preciosCambiados(p, filas) {
    const vistas = new Map((filas ?? []).map((f) => [claveDe(f), f]));
    return (p?.venta?.renglones ?? []).flatMap((r) => {
        const f = vistas.get(claveDe(r));
        return f?.precio != null && centavos(f.precio) !== centavos(r.precio)
            ? [{ nombre: String(f.nombre ?? r.nombre ?? 'Producto'), antes: Number(r.precio), ahora: Number(f.precio) }] : [];
    });
}

const $ = (v) => formatMoney(centavos(v) / 100);

/** Lo que cambió en la pantalla, una frase corta por cambio. Vacía = se cobra tal cual. */
export function cambiosAlCobrar(p, venta, filas) {
    if (!p) return [];
    const a = contenidoGuardado(p), b = contenidoVisto(venta);
    const nombre = new Map([...(p.venta?.renglones ?? []), ...(venta?.lineas ?? []), ...(filas ?? [])]
        .filter((x) => x.nombre).map((x) => [claveDe(x), String(x.nombre)]));
    const de = (l) => nombre.get(claveDe(l)) ?? 'Un producto';
    const antes = new Map(a.lineas.map((l) => [claveDe(l), l])), ahora = new Map(b.lineas.map((l) => [claveDe(l), l]));
    const out = [];
    for (const l of b.lineas) {
        const x = antes.get(claveDe(l));
        if (!x) out.push(`Se agregó ${de(l)} (${l.cantidad}).`);
        else if (x.cantidad !== l.cantidad) out.push(`${de(l)}: de ${x.cantidad} a ${l.cantidad}.`);
        else if (!mismaLinea(x, l)) out.push(`${de(l)}: ${x.lote !== l.lote ? 'otro lote' : 'otro precio'}.`);
    }
    for (const l of a.lineas) if (!ahora.has(claveDe(l))) out.push(`Se quitó ${de(l)}.`);
    if (a.cliente !== b.cliente) out.push('Otro cliente.');
    else if (a.asegurado !== b.asegurado) out.push('Otro asegurado.');
    if (a.documento !== b.documento) out.push(b.documento === 'credito_fiscal' ? 'Ahora es crédito fiscal.' : 'Ahora es factura.');
    if (a.puntos !== b.puntos) out.push(b.puntos ? `Usa ${b.puntos} puntos.` : 'Ya no usa puntos.');
    for (const c of preciosCambiados(p, filas)) {
        const frase = `${c.nombre}: el precio pasó de ${$(c.antes)} a ${$(c.ahora)}.`;
        if (!out.some((t) => t === `${c.nombre}: otro precio.`)) out.push(frase); else out[out.indexOf(`${c.nombre}: otro precio.`)] = frase;
    }
    return out;
}

/**
 * La nota que escribió quien vendió, sin lo que le agrega el portal
 * (`notaDeLaVenta`): al corregir se vuelve a armar, y mandarla entera
 * repetiría «PREVENTA V-000117».
 */
export function notaLibre(p) {
    const partes = String(p?.venta?.nota ?? '').split(' - ');
    if (/^(PREVENTA|RESERVA) /.test(partes[0])) partes.shift();
    // Cliente con datos pero sin número en la caja: su nombre va en la nota.
    if (p?.venta?.cliente?.generico && p?.customer_id) partes.shift();
    if (p?.venta?.documento === 'credito_fiscal' && partes[0] === 'CCF') partes.shift();
    return partes.join(' - ');
}

/** Usa un saldo a favor apartado: es del cliente, no se le puede cambiar. */
export const llevaSaldoAFavor = (p) => /^SALDO \S/.test(notaLibre(p));
/** Cuánto es ese saldo apartado (0 si no usa). */
export const saldoApartado = (p) => Number(notaLibre(p).match(/^SALDO \S+ \$([\d.,]+)/)?.[1]?.replaceAll(',', '')) || 0;
/** Convenio con 0 % de copago: a nombre del asegurado y al precio del convenio. */
export const esConvenioSinCopago = (p) => /PRESENTE ESTA FACTURA A /.test(String(p?.venta?.nota ?? ''));

/** Por qué quien cobra no puede guardar ese cambio, o null. */
export function porQueNoSeGuarda({ guardada, venta, puedeVender, puedeAutorizar, total = null }) {
    if (!puedeVender) return 'No tienes permiso para cambiar la venta. Pide que la corrija quien la hizo.';
    if (esConvenioSinCopago(guardada)) return 'Esta venta es de un convenio y no se puede cambiar aquí. Anúlala y haz otra.';
    if (llevaSaldoAFavor(guardada) && (Number(guardada?.customer_id) || null) !== (Number(venta?.cliente?.id) || null)) {
        return 'Esta venta usa un saldo a favor del cliente. Para cambiar el cliente, anúlala y haz otra.';
    }
    const apartado = saldoApartado(guardada);
    if (total != null && apartado > 0 && centavos(total) < centavos(apartado)) {
        return `Esta venta usa un saldo a favor de ${$(apartado)} y el total queda en menos. Agrega productos, o anúlala y haz otra.`;
    }
    if (!puedeAutorizar && (venta?.lineas ?? []).some((l) => l.lista)) {
        return 'Esta venta tiene un precio autorizado. Pide a un supervisor o administrador que guarde el cambio.';
    }
    return null;
}

/**
 * Con qué forma de pago se GUARDA la corrección. La que se cobra viaja aparte;
 * la preventa no conoce el mixto ni bitcoin y se queda con la que tenía.
 */
export function pagoAlGuardar({ pago, guardado, conConvenio, hayCliente }) {
    if (conConvenio) return 'credito';
    const p = ['mixto', 'bitcoin'].includes(pago) ? (guardado ?? 'contado') : pago;
    return p === 'credito' && !hayCliente ? 'contado' : p;
}

/**
 * Los puntos que apartó ESTA preventa vuelven a estar disponibles para ella:
 * sin esto, quien usó todos sus puntos sale con 0 al momento de cobrarle.
 * @param {any} info
 * @param {{ cliente?: any, puntos?: any }} [de]
 */
export function conSusPuntos(info, { cliente, puntos } = {}) {
    const propios = Math.trunc(Number(puntos) || 0);
    if (!info?.puntos || !(propios > 0) || Number(info.id ?? cliente) !== Number(cliente)) return info;
    const comprometidos = Math.max(0, (Number(info.puntos.comprometidos) || 0) - propios);
    return { ...info, puntos: { ...info.puntos, comprometidos, disponibles: Math.max(0, (Number(info.puntos.saldo) || 0) - comprometidos) } };
}

/** El mixto de un convenio con tope: el crédito, y la persona paga `monto` con la forma que ya eligió. */
export function mixtoDelConvenio(partes, monto) {
    const de = (partes ?? []).filter((x) => x.pago !== 'credito');
    const persona = de.length === 1 && (partes ?? []).length === 2 ? de[0] : { pago: 'contado' };
    // Otro monto es otra operación: el voucher anterior no sirve y se vuelve a pedir.
    const mismo = centavos(persona.monto) === centavos(monto);
    return [{ pago: 'credito', monto: '' }, { ...persona, ...(mismo ? {} : { detalle: {} }), monto: Number(monto).toFixed(2) }];
}

/** La caja tiene otra versión de la venta: se guarda como se ve al volver a cobrar. */
export const motivoCajaDistinta = (que) => `En la caja esta venta tiene ${que}. No se cobró. Toca Cobrar otra vez para guardarla como la ves.`;

const no = (motivo, mas = {}) => ({ paso: 'no_se_cobro', motivo, ...mas });

/**
 * Cobrar exactamente lo que se ve. Nunca lanza.
 *
 * `original`: la preventa como estaba al abrirla. `visto`: `contenidoVisto`.
 * `filas`: la cotización que se ve (`null` = no comparar precios).
 * `leer()` → la preventa guardada; `guardar()`, `revisar()` y `cobrar()` → la
 * respuesta de `preventa-caja`, que nunca lanza.
 *
 * Devuelve `{ paso }`: `cobro` (con la respuesta `r`, buena o mala),
 * `total_cambio` (la caja da otro total: se muestra y se vuelve a tocar Cobrar)
 * o `no_se_cobro` (con `motivo`). `guardada` es la preventa como quedó;
 * `recargar`, que otra computadora la cambió.
 *
 * `cajaDistinta`: la revisión dijo que la caja tiene otra versión (un cambio que
 * guardó sin contestar). Entonces se guarda lo que se ve aunque el portal ya lo
 * tenga así.
 *
 * Si se corta la red al guardar, no se cobra: el siguiente intento relee y, si
 * el cambio sí había entrado, sigue desde ahí sin guardarlo dos veces.
 * @param {any} p
 */
export async function cobrarLoQueSeVe({ original, visto, filas = null, totalVisto, revisada, noSeGuarda = null, cajaDistinta = false, leer, guardar, revisar, cobrar, alPaso = () => {} }) {
    const quedaIgual = (p) => mismoContenido(contenidoGuardado(p), visto) && !(filas && preciosCambiados(p, filas).length);
    const leerBien = async () => { try { return { p: await leer() }; } catch { return { error: true }; } };

    const l = await leerBien();
    if (l.error) return no('No se pudo revisar la preventa. No se cobró. Intenta de nuevo.');
    let p = l.p;
    if (!p) return no('Esta preventa ya no está en la lista. No se cobró.');
    if (p.cobrada_at || p.estado === 'facturada') {
        // Cobrada igual a lo que se ve: el servidor contesta «ya estaba» y da su ticket.
        if (mismoContenido(contenidoGuardado(p), visto)) return { paso: 'cobro', r: await cobrar(), guardada: p };
        return no('Esta preventa ya se cobró sin tus cambios. No la cobres otra vez. Revísala en Ventas.', { titulo: 'Ya estaba cobrada' });
    }
    if (p.estado === 'enviando') return no('Se está guardando un cambio en esta preventa. Espera un momento y toca Cobrar otra vez.');
    if (p.estado !== 'viva') return no('Esta preventa ya no está lista para cobrar. Revísala en la lista de preventas.');

    let corregida = false;
    if (cajaDistinta || !quedaIgual(p)) {
        const deAntes = contenidoGuardado(p);
        if (!mismoContenido(deAntes, visto) && !mismoContenido(deAntes, contenidoGuardado(original))) {
            return no('Otra persona cambió esta preventa. No se cobró. Revisa cómo quedó y toca Cobrar.', { recargar: true, guardada: p });
        }
        if (noSeGuarda) return no(noSeGuarda);
        alPaso('guardando');
        const g = await guardar();
        if (!g?.ok) {
            return no(g?.sinSaber
                ? 'Se cortó la conexión al guardar el cambio. No se cobró. Toca Cobrar otra vez.'
                : `No se guardó el cambio y no se cobró. ${g?.error ?? 'Intenta de nuevo.'}`);
        }
        const l2 = await leerBien();
        if (l2.error || !l2.p) return no('El cambio se guardó, pero no se pudo comprobar. No se cobró. Toca Cobrar otra vez.');
        p = l2.p;
        if (p.estado !== 'viva' || !quedaIgual(p)) {
            return no('El cambio no quedó como se ve en la pantalla. No se cobró. Revisa cómo quedó y toca Cobrar.', { recargar: true, guardada: p });
        }
        corregida = true;
    }

    if (corregida || !revisada) {
        alPaso('revisando');
        const rev = await revisar();
        // Corregida, sin el total de la caja no se cobra. Sin cambios sigue: un
        // cobro a medias ya no se deja revisar y el servidor lo retoma.
        if (!rev?.ok && corregida) return no(`El cambio se guardó, pero la caja no dio el total. No se cobró. ${rev?.error ?? ''}`.trim(), { guardada: p });
        if (rev?.ok && rev.caja_distinta) return no(motivoCajaDistinta(rev.caja_distinta), { guardada: p, revision: rev });
        if (rev?.ok && centavos(rev.totales?.total) !== centavos(totalVisto)) {
            return { paso: 'total_cambio', total: Number(rev.totales?.total), revision: rev, guardada: p };
        }
        if (rev?.ok) {
            alPaso('cobrando');
            return { paso: 'cobro', r: await cobrar(), guardada: p, revision: rev };
        }
    }
    alPaso('cobrando');
    return { paso: 'cobro', r: await cobrar(), guardada: p };
}
