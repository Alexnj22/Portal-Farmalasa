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
 * pero en ese voucher sale OTRO número: son dos filas del mismo aparato. En la
 * venta sólo cuenta la de tarjeta. Mientras no se sepa ese número, quien cobra
 * lo escribe del voucher. */
const mismaSucursal = (a, b) => Number(a) === Number(b);
const esDe = (branchId, uso) => (f) => mismaSucursal(f.branch_id, branchId) && f.uso === uso;
const promericaPorEscribir = (filas, branchId) =>
    filas.some((f) => esDe(branchId, 'corresponsal')(f) && f.entidad === 'PROMERICA')
    && !filas.some((f) => esDe(branchId, 'tarjeta')(f) && f.entidad === 'PROMERICA');

/** Los POS que se ofrecen al cobrar: los de la sucursal (Promerica de último), los de otra y si el Promerica se escribe. */
export function repartirPos(filas = [], branchId) {
    const ultimo = (f) => (f.entidad === 'PROMERICA' ? 1 : 0);
    const deTarjeta = filas.filter((f) => f.uso === 'tarjeta').sort((a, b) => ultimo(a) - ultimo(b));
    return {
        propias: deTarjeta.filter((f) => mismaSucursal(f.branch_id, branchId)),
        otras: deTarjeta.filter((f) => !mismaSucursal(f.branch_id, branchId)),
        escribePromerica: promericaPorEscribir(filas, branchId),
    };
}

/** ¿Con este número se puede cobrar una venta en la sucursal? Lo pregunta el servidor. */
export function posAceptado(filas = [], branchId, terminal) {
    const fila = filas.find((f) => f.terminal === terminal);
    if (fila?.uso === 'tarjeta') return true;
    if (!/^\d{8}$/.test(String(terminal ?? '')) || !promericaPorEscribir(filas, branchId)) return false;
    return !fila || mismaSucursal(fila.branch_id, branchId);
}
