// El POS de tarjeta en Mantenimiento: sus bancos, cómo se lee y qué le falta.
export const BANCOS_DE_POS = [
    { value: 'PROMERICA', label: 'Promerica' },
    { value: 'DAVIVIENDA', label: 'Davivienda' },
    { value: 'ATLANTIDA', label: 'Atlántida' },
    { value: 'N1CO', label: 'n1co' },
    { value: 'AGRICOLA', label: 'Agrícola' },
    { value: 'BAC', label: 'BAC' },
    { value: 'CUSCATLAN', label: 'Cuscatlán' },
];

export const rotuloDePos = (p) =>
    `${BANCOS_DE_POS.find((b) => b.value === p?.entidad)?.label ?? p?.entidad ?? 'POS'} · ${p?.terminal ?? ''}`;

/** Lo que impide agregarlo, o null. */
export function motivoDePos(terminal, entidad) {
    if (!/^\d{8}$/.test(String(terminal ?? '').replace(/\s/g, ''))) return 'El número del POS tiene 8 dígitos.';
    return entidad ? null : 'Elige el banco.';
}

/* El Promerica de los servicios también cobra tarjeta (usuario, 2026-12-23),
 * pero en ese voucher salen DOS números, el de servicios y el de tarjeta (medido:
 * 60348001 y 60491001 en Salud 4). Son dos filas del mismo aparato; en la venta
 * sólo cuenta la de tarjeta. Mientras no se sepa ese número, quien cobra
 * lo escribe del voucher. */
// Los nueve que conocemos: 60352001, 69876001, 60491001… Atrapa casi todo dedazo.
const FORMA_PROMERICA = /^6\d{4}001$/;
/** Lo que impide usar el número escrito del voucher, o null. */
export function motivoDePosEscrito(n, deServicio) {
    if (!FORMA_PROMERICA.test(String(n ?? ''))) return 'Revisa el número del POS: empieza con 6 y termina en 001.';
    return n === deServicio ? `El ${deServicio} es el de servicios. Escribe el otro que sale en el voucher.` : null;
}

const mismaSucursal = (a, b) => Number(a) === Number(b);
const esDe = (branchId, uso) => (f) => mismaSucursal(f.branch_id, branchId) && f.uso === uso;
const promericaPorEscribir = (filas, branchId) =>
    (filas.some((f) => esDe(branchId, 'tarjeta')(f) && f.entidad === 'PROMERICA') ? null
        : filas.find((f) => esDe(branchId, 'corresponsal')(f) && f.entidad === 'PROMERICA')?.terminal ?? null);

/** Los POS que se ofrecen al cobrar: los de la sucursal (Promerica de último), los de otra y si el Promerica se escribe. */
export function repartirPos(filas = [], branchId) {
    const ultimo = (f) => (f.entidad === 'PROMERICA' ? 1 : 0);
    const deTarjeta = filas.filter((f) => f.uso === 'tarjeta').sort((a, b) => ultimo(a) - ultimo(b));
    return {
        propias: deTarjeta.filter((f) => mismaSucursal(f.branch_id, branchId)),
        otras: deTarjeta.filter((f) => !mismaSucursal(f.branch_id, branchId)),
        // El número de servicios si hay que escribir el de tarjeta; si no, null.
        escribePromerica: promericaPorEscribir(filas, branchId),
    };
}

/** El que sale ya elegido: sólo si la sucursal tiene un aparato y no dos. */
export const posUnico = (t) => (t?.propias?.length === 1 && !t.escribePromerica ? t.propias[0].terminal : null);

/**
 * ¿Con este número se puede cobrar una venta en la sucursal? Lo pregunta el
 * servidor. Uno de tarjeta registrado vale aunque sea de otra sucursal, a
 * propósito: si falla el propio se presta el de otra y la pantalla lo ofrece.
 */
export function posAceptado(filas = [], branchId, terminal) {
    const fila = filas.find((f) => f.terminal === terminal);
    if (fila?.uso === 'tarjeta') return true;
    return !fila && !motivoDePosEscrito(terminal) && Boolean(promericaPorEscribir(filas, branchId));
}
