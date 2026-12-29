// Dónde vale un asueto. La fuente es una sola: la tabla `holidays`. Un feriado
// nacional vale en todas las sucursales; uno local (la fiesta patronal), sólo
// en las de `branch_ids`. El cálculo de horas usa el gemelo de esta regla en la
// base, `asuetos_de_sucursales(fecha)`.
import { ordenarSucursales } from '../constants/erp';

/** ¿Es una fiesta local y no un feriado nacional? */
export const esAsuetoLocal = (h) => (h?.type ? h.type !== 'NATIONAL' : !!h?.municipality);

/** ¿Vale este asueto en esa sucursal? Un local sin sucursales no vale en ninguna. */
export const valeEnSucursal = (h, sucursalId) =>
    !esAsuetoLocal(h) || (h.branch_ids || []).some((id) => String(id) === String(sucursalId));

/** Los asuetos que le tocan a la gente de una sucursal. Sin sucursal, sólo los nacionales. */
export const asuetosDeSucursal = (asuetos, sucursalId) => (asuetos || []).filter((h) => valeEnSucursal(h, sucursalId));

/** «Salud 1, Salud 2»: en qué sucursales vale una fiesta local. */
export const sucursalesDelAsueto = (h, sucursales = []) => ordenarSucursales(h?.branch_ids)
    .map((id) => (sucursales || []).find((b) => String(b.id) === String(id))?.name)
    .filter(Boolean).join(', ');

/** El nombre para un calendario que ven todos: una fiesta local dice de qué sucursal es. */
export const rotuloDelAsueto = (h, sucursales = []) => {
    const donde = esAsuetoLocal(h) ? (sucursalesDelAsueto(h, sucursales) || h.municipality) : '';
    return donde ? `${h.name} · ${donde}` : h.name;
};

/**
 * Los asuetos de un año, con su fecha de ESE año. Uno de cada año se guarda una
 * sola vez, con la fecha del primero: sin esto, el año siguiente salía vacío.
 */
export const asuetosDelAnio = (asuetos, anio) => (asuetos || [])
    .filter((h) => h?.holiday_date && (h.is_recurring
        ? Number(h.holiday_date.slice(0, 4)) <= Number(anio)
        : h.holiday_date.startsWith(String(anio))))
    .map((h) => ({ ...h, fecha: h.is_recurring ? `${anio}${h.holiday_date.slice(4, 10)}` : h.holiday_date.slice(0, 10) }))
    .sort((a, b) => a.fecha.localeCompare(b.fecha));

/** Lo que se guarda: un nacional no lleva municipio ni sucursales; un local exige los dos. */
export function filaDeAsueto({ holiday_date, name, type = 'NATIONAL', municipality = null, branch_ids = null, is_recurring = false }) {
    const fila = { holiday_date, name: String(name || '').trim(), type, municipality: null, is_recurring };
    if (type === 'NATIONAL') return fila;
    return { ...fila, municipality: String(municipality || '').trim() || null, branch_ids: (branch_ids || []).map(Number) };
}

/**
 * ¿Cambia algo más que el nombre? Eso puede cambiar lo que se paga: es de
 * Talento Humano y lleva motivo.
 */
export function cambiaElPago(antes, datos) {
    const clave = (h) => JSON.stringify([String(h.holiday_date).slice(0, 10), h.type, h.municipality || null, !!h.is_recurring, [...(h.branch_ids || [])].map(Number).sort((a, b) => a - b)]);
    return clave(antes) !== clave(filaDeAsueto(datos));
}

/** ¿Está completo para guardarse? */
export const asuetoCompleto = ({ holiday_date, name, type, municipality, branch_ids }) =>
    !!holiday_date && !!String(name || '').trim()
    && (type === 'NATIONAL' || (!!String(municipality || '').trim() && (branch_ids || []).length > 0));
