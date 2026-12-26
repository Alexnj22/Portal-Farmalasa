/**
 * Lo que decide la vista de Cuentas por cobrar sin tocar la base: qué créditos
 * se ven, cuánto lleva pagado cada uno, cómo se nombra su edad, si la lista está
 * al día, y la historia de abonos de un crédito unida desde las dos fuentes.
 * Vivía dentro de `views/CuentasPorCobrarView.jsx`; se mudó el 2026-10-02 para
 * que la app del teléfono cuente y nombre la cartera con la MISMA regla.
 */
import { severidadDeDias } from '../data/creditos';
import { tokenMatch } from './searchUtils';
import { diaSV } from './fecha';
import { formatMoney } from './formatNumber';

/** Lo que se puede ver: con saldo (el arranque), los que vencen esta semana,
 *  pasados del plazo, o todos. «Por vencer» es el que sirve para llamar ANTES:
 *  son los mismos escalones de la insignia (`severidadDeDias`). */
export const VER_CARTERA = [
    { value: 'DEBEN', label: 'Con saldo' },
    { value: 'POR_VENCER', label: 'Por vencer' },
    { value: 'VENCIDOS', label: 'Vencidos' },
    { value: 'TODOS', label: 'Todos' },
];

/** Cómo se ordena. El arranque es el más viejo primero: es el que hay que ir a
 *  cobrar. «Más recientes» sirve para encontrar lo que se acaba de vender, y
 *  «Mayor saldo» para empezar por donde está la plata. */
export const ORDEN_CARTERA = [
    { value: 'ANTIGUOS', label: 'Más antiguos' },
    { value: 'RECIENTES', label: 'Más recientes' },
    { value: 'SALDO', label: 'Mayor saldo' },
];

const COMPARAR = {
    ANTIGUOS: (a, b) => (b.dias ?? 0) - (a.dias ?? 0),
    RECIENTES: (a, b) => (a.dias ?? 0) - (b.dias ?? 0),
    SALDO: (a, b) => (Number(b.saldo) || 0) - (Number(a.saldo) || 0) || (b.dias ?? 0) - (a.dias ?? 0),
};

/** El nombre de la edad de un crédito, en cuatro escalones. */
export function tituloDeDias(dias, saldo) {
    const s = severidadDeDias(dias, saldo);
    if (s.grave) return 'Más de dos meses sin pagar';
    if (s.variant === 'danger') return 'Pasado del plazo';
    if (s.porVencer) return 'Vence esta semana';
    return 'Dentro del plazo';
}

/** Cuánto lleva pagado, en %, entre 0 y 100. */
export function pagadoPct(c) {
    const total = Number(c?.total) || 0;
    if (total <= 0) return 0;
    const pagado = total - (Number(c?.saldo) || 0);
    return Math.max(0, Math.min(100, Math.round((pagado / total) * 100)));
}

/** Si la lista está al día. Una lista congelada se ve igual de bien que una fresca. */
export function desdeLaLectura(iso, ahora = Date.now()) {
    const min = Math.max(0, Math.round((ahora - new Date(iso).getTime()) / 60000));
    if (min < 2) return 'Al día';
    if (min < 60) return `Leído hace ${min} min`;
    return `Leído hace ${Math.round(min / 60)} h`;
}

/**
 * Los créditos que se ven, ordenados (el más viejo primero si no se dice otra
 * cosa). Recibe los créditos YA con su edad (`edadDelCredito`). Con saldo exige
 * saldo; por vencer y vencidos exigen además su escalón. `vendedor` es el id de
 * quien vendió, o '' para todos. La búsqueda mira cliente, documento, sala y
 * saldo.
 */
export function carteraFiltrada(conEdad, {
    ver = 'DEBEN', busqueda = '', nombreDeSala = new Map(), orden = 'ANTIGUOS', vendedor = '',
} = {}) {
    return (conEdad || []).filter((c) => {
        const debe = c.saldo > 0.004;
        // Lo que ya pagó y está por entrar se sigue viendo: así nadie se lo cobra.
        if (ver === 'DEBEN' && !debe && !(c.ya_pagado > 0.004)) return false;
        if (ver === 'VENCIDOS' && (!debe || !c.vencido)) return false;
        if (ver === 'POR_VENCER' && !severidadDeDias(c.dias, c.saldo).porVencer) return false;
        if (vendedor && String(c.vendedor_id ?? '') !== String(vendedor)) return false;
        return tokenMatch(busqueda, c.cliente, c.documento, nombreDeSala.get(c.branch_id), String(c.saldo));
    }).sort(COMPARAR[orden] || COMPARAR.ANTIGUOS);
}

/** Lo que el cliente ya pagó en su reserva y entra solo a la factura, o `null`. */
export const avisoDeYaPagado = (c) => (Number(c?.ya_pagado) > 0.004
    ? `Ya pagó ${formatMoney(Number(c.ya_pagado))} en su reserva. Se abona solo en unos minutos.${Number(c.saldo) > 0.004 ? '' : ' No le cobres.'}`
    : null);

export const AVISO_PAGADO_SIN_LEER = 'No se pudo comprobar si alguna de estas facturas ya se pagó en una reserva. Vuelve a cargar antes de cobrar.';

/** El código de la reserva cuyo pago se abonó (va con la forma «Recibo»), o `null`. */
export const reservaDelAbono = (a) =>
    (String(a?.forma ?? '').toLowerCase() === 'recibo' && /^[PR]-/.test(String(a?.documento ?? '')) ? a.documento : null);

/**
 * La historia de abonos de un crédito. La caja es la fuente de verdad (ahí
 * están TODOS, también los que se cobraron allá); el portal sabe quién cobró.
 * Se casan por monto y día, uno a uno. Si el historial de la caja no se pudo
 * leer (`delOrigen` nulo), quedan sólo los del portal.
 */
export function abonosDelCredito(delOrigen, delPortal = []) {
    if (!delOrigen) return delPortal.map((a) => ({ ...a, origen: 'portal' }));
    const libres = [...delPortal];
    return delOrigen.map((o) => {
        // Por su número en la caja; sólo los viejos, sin número, por monto y día:
        // dos abonos iguales el mismo día se cruzaban.
        const porNumero = o.erp_id ? libres.findIndex((p) => String(p.erp_abono_id ?? '') === String(o.erp_id)) : -1;
        const i = porNumero >= 0 ? porNumero : libres.findIndex((p) => !(p.erp_abono_id && o.erp_id)
            && Math.abs(Number(p.monto) - Number(o.monto)) < 0.005
            && String(p.created_at).slice(0, 10) === o.fecha);
        const par = i >= 0 ? libres.splice(i, 1)[0] : null;
        return {
            id: o.erp_id || `${o.fecha}-${o.monto}`,
            erp_id_borrable: o.erp_id,
            monto: o.monto, forma: o.forma, documento: o.documento,
            fecha: o.fecha, hora: o.hora,
            abonado_por: par?.abonado_por ?? null,
            cobrado_por: par?.cobrado_por ?? null,
            saldo_despues: par?.saldo_despues ?? null,
            detalle: par?.detalle ?? null,
            origen: par ? 'portal' : 'caja',
        };
    });
}

/**
 * Los abonos de la caja que pueden ser la reposición de una «Corrección a
 * medias» (2026-12-17), para elegir al cerrarla a mano. El mismo criterio que
 * `cerrar_reposicion` en `creditos-erp`: mismo monto, misma forma, del día de
 * la corrección o después, y que no estuviera ya antes del borrado
 * (`ids_tras_borrar`), ni anotado ya como otro cobro del portal (`delPortal`:
 * los abonos de `credito_detalle`, con su `erp_abono_id` desde el 2026-12-17).
 * El servidor lo vuelve a comprobar todo; esto sólo arma la lista.
 */
export function candidatosDeReposicion(delOrigen, pendiente, delPortal = []) {
    if (!delOrigen || !pendiente) return [];
    const desde = diaSV(Date.parse(pendiente.created_at));
    const forma = String(pendiente.forma ?? '').toUpperCase();
    const previos = new Set((pendiente.ids_tras_borrar ?? []).map(String));
    for (const b of delPortal ?? []) if (b.erp_abono_id && !b.anulado_at) previos.add(String(b.erp_abono_id));
    return delOrigen.filter((a) => a.erp_id && !previos.has(String(a.erp_id))
        && Math.abs(Number(a.monto) - Number(pendiente.monto)) <= 0.004
        && String(a.forma ?? '').toUpperCase() === forma
        && (!a.fecha || a.fecha >= desde));
}

/**
 * Qué dice el aviso de una «Corrección a medias» y si se ofrece cerrarla
 * (2026-12-17). Si el portal dejó de intentarlo porque ya hay en la caja un
 * abono que podría ser la reposición (`DUDOSO` y `SIN_DOCUMENTO` de
 * `_shared/reponerAbono.ts`), la ficha NO puede decir «abónalo a mano»: la
 * notificación dice «revisa antes de abonar», y quien abría la ficha abonaba
 * otra vez (Revisión, 2026-12-17).
 */
// Lo mismo que `yaSoloMira` de `cerrar_reposicion`: pasado esto el portal ya
// no la repone solo, y antes el servidor no deja cerrarla (cerrar y abonar a
// la vez dejaría dos abonos). `INTENTOS_MAXIMOS` y `MINUTOS_PARA_AVISAR` de
// `_shared/reponerAbono.ts`.
const INTENTOS_MAXIMOS = 200;
const MINUTOS_PARA_AVISAR = 30;
export function yaNoSeReintenta(p, ahora = Date.now()) {
    return Boolean(p?.avisado_at) || Number(p?.intentos ?? 0) >= INTENTOS_MAXIMOS
        || Date.parse(p?.created_at) < ahora - MINUTOS_PARA_AVISAR * 60_000;
}

export function avisoDeReposicion(p, puedeCerrar = false, ahora = Date.now()) {
    if (!yaNoSeReintenta(p, ahora)) {
        return { texto: 'El portal lo reintenta solo. No lo abones a mano.', cerrable: false };
    }
    if (/podría ser el corregido/.test(String(p?.ultimo_error ?? ''))) {
        return {
            texto: puedeCerrar
                ? 'Puede que ya esté en la caja: revisa si ya entró y ciérralo aquí. No lo abones otra vez sin revisar.'
                : 'Puede que ya esté en la caja: revisa si ya entró antes de abonarlo, y avisa a quien aprueba las correcciones.',
            cerrable: true,
        };
    }
    if (p?.avisado_at) {
        return {
            texto: puedeCerrar
                ? 'Hay que abonarlo a mano en la caja y después cerrarlo aquí con el número del abono.'
                : 'Hay que abonarlo a mano en la caja y avisar a quien aprueba las correcciones para cerrarlo.',
            cerrable: true,
        };
    }
    // Ya no se reintenta y todavía no se avisó (el aviso sale con el cron):
    // no se sabe si entró, así que se revisa antes de abonar.
    return {
        texto: puedeCerrar
            ? 'El portal dejó de intentarlo: revisa en la caja si ya entró. Si no, abónalo a mano; después ciérralo aquí.'
            : 'El portal dejó de intentarlo: revisa en la caja si ya entró antes de abonarlo, y avisa a quien aprueba las correcciones.',
        cerrable: true,
    };
}
