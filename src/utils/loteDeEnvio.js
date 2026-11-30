/**
 * Qué lote sale de un renglón de traslado cuando el que pidió la solicitud no
 * está (2026-11-05). Pedido del usuario: «si me solicitan un producto con un
 * lote/vence y no lo tengo en la sucursal, agrega la opción de poderlo
 * modificar, así le envío el correcto. Pero confirmando que no envíe otro
 * sólo por enviar (si hay más de 1 lote real, que haga confirmar)».
 *
 * Hasta ese día el servidor completaba con el que vence primero y lo dejaba en
 * un aviso. Ahora frena (`LOTE_PEDIDO_NO_ESTA`) y esta cuenta decide qué se
 * ofrece: los lotes de la sala que cubren el renglón ENTERO —uno por renglón,
 * para que no se complete con otro por la espalda—, y «sin lote asignado» al
 * final si alcanza (ése después pide el lote de la caja).
 *
 * Con UNA sola opción viene elegida; con más, ninguna: hay que tocarla.
 */
import { esLoteGenerico } from './unidadesInventario';

const norm = (s) => String(s ?? '').trim().toUpperCase();
const dia = (s) => String(s ?? '').slice(0, 10);

/** Los lotes REALES que reservó el renglón, en unidades base. */
export function lotesRealesPedidos(item) {
    return (Array.isArray(item?.lotes) ? item.lotes : [])
        .filter((l) => l?.lote && !esLoteGenerico(l.lote) && Number(l?.unidades) > 0)
        .map((l) => ({ lote: norm(l.lote), vence: dia(l.vence), unidades: Number(l.unidades) }));
}

/**
 * Lo que se ofrece para mandar `paquetes` del renglón, sobre los lotes de la
 * sala (`lotesEnUnidades`: `{ lote, vence, unidades }`).
 * @returns {{ lote: string, vence: string, unidades: number, sinAsignar: boolean }[]}
 */
export function opcionesDeLote(lotesSala, paquetes, factor) {
    const hace = Math.max(1, Number(paquetes) || 0) * (Number(factor) || 1);
    const sala = Array.isArray(lotesSala) ? lotesSala : [];
    const reales = sala
        .filter((l) => l?.lote && !esLoteGenerico(l.lote) && Number(l.unidades) >= hace)
        .map((l) => ({ lote: norm(l.lote), vence: dia(l.vence), unidades: Number(l.unidades), sinAsignar: false }));
    // Lo sin lote asignado cuenta JUNTO aunque esté en varios renglones: al
    // salir se le asigna el lote de la caja y se descuenta de los que haga
    // falta (igual que el servidor, `juntarSinLote`).
    const gen = sala.filter((l) => esLoteGenerico(l?.lote)).reduce((n, l) => n + Number(l.unidades || 0), 0);
    return gen >= hace ? [...reales, { lote: 'GENERICO', vence: '', unidades: gen, sinAsignar: true }] : reales;
}

/**
 * ¿El lote pedido está en la sala para lo que sale? Cada reservado cubre en
 * ORDEN hasta lo que sale: con un despacho parcial, el último reservado da
 * menos sin que falte nada (igual que el servidor).
 * Devuelve los números pedidos que no alcanzan; vacío = está.
 */
export function pedidosQueNoEstan(item, lotesSala, paquetes, factor) {
    let porCubrir = (Number(paquetes) || 0) * (Number(factor) || 1);
    const sala = Array.isArray(lotesSala) ? lotesSala : [];
    const faltan = [];
    for (const p of lotesRealesPedidos(item)) {
        const espera = Math.min(p.unidades, Math.max(0, porCubrir));
        porCubrir -= espera;
        if (espera <= 0) continue;
        const hay = sala.filter((l) => norm(l.lote) === p.lote && (!p.vence || !l.vence || dia(l.vence) === p.vence))
            .reduce((n, l) => n + Number(l.unidades || 0), 0);
        if (hay < espera) faltan.push(p.lote);
    }
    return faltan;
}

/** La elección que vale: la tocada, o la única opción si hay una sola. */
export function eleccionEfectiva(tocada, opciones) {
    if (tocada) return tocada;
    return Array.isArray(opciones) && opciones.length === 1 ? opciones[0] : null;
}

/** 'AAAA-MM-DD' de dentro de 6 meses, contando desde `hoy`. */
export function seisMesesDesde(hoy) {
    const [a, m, d] = String(hoy).split('-').map(Number);
    const f = new Date(Date.UTC(a, m - 1 + 6, d));
    return f.toISOString().slice(0, 10);
}

/**
 * ¿El lote que sale vence ANTES que lo pedido y dentro de 6 meses? Entonces
 * no se despacha: se le propone a la sala que pidió (usuario, 2026-11-05).
 * Misma regla que `aplicar-traslado-inventario`, que es la autoridad.
 */
export function venceMasCortoQueLoPedido(vence, item, hoy) {
    const v = String(vence || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const pedido = lotesRealesPedidos(item).map((p) => p.vence).filter(Boolean).sort()[0];
    return Boolean(pedido) && v < pedido && v <= seisMesesDesde(hoy);
}

/**
 * La caja trae un lote que no está entre los de la sala (2026-11-30). Pedido
 * del usuario: «si no tengo el lote que me pide debo poder poner el que mando»,
 * y corregirlo ahí mismo, sin pasar antes por Ajuste de inventario.
 *
 * Quien despacha elige de cuál lote registrado sale (`valor`) y copia el de la
 * caja (`envio`: `{ lote, vence: 'AAAA-MM-DD' }` de `LoteDeLaCaja`). Antes de
 * despachar se corrige ESE tramo con `corregirLoteEnSala` —la misma corrección
 * de Ajuste de inventario, con su bitácora— y el traslado sale con el lote de
 * la caja, que el servidor ya lee del sistema.
 *
 * Devuelve lo que hay que corregir, o null si no hay nada (sin caja escrita,
 * sin lote registrado elegido, «sin lote asignado» —ése ya pide la caja por su
 * lado— o la caja dice exactamente lo mismo que el registrado).
 */
export function correccionDeCaja(valor, envio, unidades) {
    if (!valor || valor.sinAsignar || esLoteGenerico(valor.lote) || !envio?.lote || !envio?.vence) return null;
    const lote = norm(valor.lote);
    const loteNuevo = norm(envio.lote);
    const venceNuevo = dia(envio.vence);
    if (lote === loteNuevo && dia(valor.vence) === venceNuevo) return null;
    return { lote, vence: dia(valor.vence) || null, unidades: Number(unidades) || 0, loteNuevo, venceNuevo };
}

/** El motivo que queda en la bitácora y en el kardex de la corrección. */
export function motivoDeCorreccionEnTraslado(destino, loteNuevo) {
    return `Traslado a ${destino || 'otra sucursal'}: la caja trae el lote ${loteNuevo}`;
}
