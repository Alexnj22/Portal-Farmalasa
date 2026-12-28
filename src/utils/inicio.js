// Los números del Inicio, sin pantalla: los usa el tablero del portal
// (`DashboardView`) y el Inicio nativo de la app (2026-09-30). Estaban
// escritos adentro de la vista de 4,000 líneas; la app los habría tenido que
// copiar, y dos «presentes hoy» con dos reglas es la clase de número que no
// cuadra sin que nadie sepa por qué.

import { ordenDeSala } from '../constants/erp';
import { afluencia, horarioDeSala } from './afluencia';
import { diaSV, fechaTexto } from './fecha';
import { hora12 } from './hora';

// Las salas siempre en el orden del negocio (La Popular, Salud 1…), nunca por
// venta: así cada una está donde uno la busca todos los días.
const enOrdenDeSala = (a, b) => ordenDeSala(a.branchId) - ordenDeSala(b.branchId) || Number(a.branchId) - Number(b.branchId);

// El día en El Salvador: en hora universal, desde las 6 p. m. ya es «mañana».
const diaDe = (a) => a?.date || (a?.timestamp ? diaSV(a.timestamp) : null);
const salaDe = (e) => String(e?.branchId ?? e?.branch_id ?? '');

/** Quienes siguen en planilla (ni inactivos ni liquidados). */
export const empleadosActivos = (empleados = []) =>
    empleados.filter((e) => e.status !== 'INACTIVO' && e.status !== 'LIQUIDADO');

/** Cuántas personas marcaron `fecha` (AAAA-MM-DD). `sala` acota a una sucursal. */
export function presentesEl(empleados = [], fecha, sala = '') {
    const ids = new Set();
    for (const e of empleados) {
        if (sala && salaDe(e) !== String(sala)) continue;
        for (const a of e.attendance || []) if (diaDe(a) === fecha) { ids.add(e.id); break; }
    }
    return ids.size;
}

/** El problema de una sucursal que merece alerta, o null. */
export function problemaDeSucursal(b) {
    if (!b?.address) return 'Sin dirección registrada';
    if (!b.phone && !b.cell) return 'Sin teléfono de contacto';
    if (b.propertyType === 'RENTED' && b.rent?.contract?.endDate) {
        const d = Math.ceil((new Date(b.rent.contract.endDate).getTime() - Date.now()) / 86400000);
        if (d < 0) return 'Contrato vencido';
        if (d <= 60) return `Contrato vence en ${d} días`;
    }
    return null;
}

/**
 * Los problemas de cada sala para «Alertas de sucursales»: los de la ficha
 * (`problemaDeSucursal`) más los OPERATIVOS del día (`fetchAlertasOperativas`:
 * cortes sin confirmar, caja de un día anterior sin cerrar, sala sin ventas en
 * 2 h). Devuelve `Map<branchId(string), string[]>`; una sala sin problemas no
 * está. Lo usan el tablero del portal y el Inicio de la app.
 */
export function problemasPorSala(sucursales = [], alertasOp = []) {
    const m = new Map();
    const add = (id, t) => { const k = String(id); if (!m.has(k)) m.set(k, []); m.get(k).push(t); };
    (sucursales || []).forEach((b) => { const i = problemaDeSucursal(b); if (i) add(b.id, i); });
    (alertasOp || []).forEach((a) => {
        if (a.cortes_sin_confirmar > 0) add(a.branch_id, a.cortes_sin_confirmar === 1 ? '1 corte sin confirmar' : `${a.cortes_sin_confirmar} cortes sin confirmar`);
        if (a.caja_sin_cerrar_desde) add(a.branch_id, `Caja sin cerrar desde el ${fechaTexto(a.caja_sin_cerrar_desde, { day: 'numeric', month: 'short' })}`);
        if (a.sin_ventas) add(a.branch_id, a.sin_ventas_desde ? `Sin ventas desde las ${hora12(a.sin_ventas_desde)}` : 'Sin ventas hoy');
    });
    return m;
}

/**
 * Las ventas de un día por sala: total, transacciones y la curva por hora
 * (7 a. m. a 9 p. m.), a partir de las filas de `branch_hourly_sales`.
 * @returns {Array<{ branchId: string, total: number, tickets: number, porHora: number[], ticketsPorHora: number[] }>}
 */
export function ventasPorSala(filas = [], { desde = 7, hasta = 21 } = {}) {
    const por = new Map();
    for (const f of filas) {
        const k = String(f.branch_id);
        if (!por.has(k)) por.set(k, { branchId: k, total: 0, tickets: 0, porHora: Array(hasta - desde + 1).fill(0), ticketsPorHora: Array(hasta - desde + 1).fill(0) });
        const s = por.get(k);
        const monto = Number(f.total_sales) || 0;
        s.total += monto;
        s.tickets += Number(f.transaction_count) || 0;
        const h = Number(f.sale_hour);
        if (h >= desde && h <= hasta) {
            s.porHora[h - desde] += monto;
            s.ticketsPorHora[h - desde] += Number(f.transaction_count) || 0;
        }
    }
    return [...por.values()].sort(enOrdenDeSala);
}

/**
 * Todas las salas que venden, aunque hoy todavía no hayan vendido nada.
 *
 * `ventasPorSala` sólo conoce las salas con filas HOY, así que a media mañana
 * una sala que no ha abierto simplemente no existía — y el Inicio mostraba
 * cinco de siete sin decir que faltaban dos. La lista de salas sale de las que
 * vendieron en los últimos días (`fetchSalesBranchIdsSince`, la misma regla
 * del tablero del portal) y las que no tienen venta hoy entran en cero.
 */
export function conTodasLasSalas(ventas = [], idsDeVenta = [], { desde = 7, hasta = 21 } = {}) {
    const n = hasta - desde + 1;
    const por = new Map(ventas.map((v) => [v.branchId, v]));
    for (const id of idsDeVenta) {
        const k = String(id);
        if (!por.has(k)) por.set(k, { branchId: k, total: 0, tickets: 0, porHora: Array(n).fill(0), ticketsPorHora: Array(n).fill(0) });
    }
    return [...por.values()].sort(enOrdenDeSala);
}

/**
 * Qué tan cargada estuvo una hora, por tickets — la escala del tablero del
 * portal (10 min por ticket → 6 por hora por persona): hasta 4 es una hora
 * MUERTA (sobra gente), más de 12 es PICO y más de 18 CRÍTICA (hacen falta
 * tres). El color de cada nivel es `--txvol-<nivel>`.
 */
export function nivelDeVolumen(tickets) {
    const t = Number(tickets) || 0;
    if (t > 18) return 'critica';
    if (t > 12) return 'pico';
    if (t > 4) return 'normal';
    return 'muerta';
}

/** «Buenos días / tardes / noches» según la hora. */
export function saludoDeLaHora(fecha = new Date()) {
    const h = fecha.getHours();
    if (h < 12) return 'Buenos días';
    if (h < 19) return 'Buenas tardes';
    return 'Buenas noches';
}

const meta = (m) => (typeof m === 'string' ? (() => { try { return JSON.parse(m); } catch { return {}; } })() : (m || {}));

/**
 * Si una ausencia aprobada cubre el día `fecha` (`YYYY-MM-DD`).
 *
 * Un permiso por DÍAS SUELTOS (`permissionDates`) no es un rango: con el 1 y
 * el 30 de octubre, tomar el primero y el último daba a la persona por
 * ausente del 2 al 29. Si hay días sueltos se mira si `fecha` es uno de ellos;
 * si no, el rango `startDate`–`endDate` (sin fin = sigue vigente).
 */
export function ausenciaCubreElDia(metadata, fecha) {
    const m = meta(metadata);
    const dias = (Array.isArray(m.permissionDates) ? m.permissionDates : [])
        .filter(Boolean).map((d) => String(d).slice(0, 10));
    if (dias.length) return dias.includes(fecha);
    const inicio = m.startDate ? String(m.startDate).slice(0, 10) : null;
    const fin = m.endDate ? String(m.endDate).slice(0, 10) : null;
    return !!inicio && inicio <= fecha && (!fin || fin >= fecha);
}

/** Las ausencias aprobadas (vacaciones, incapacidad, permiso) vigentes `fecha`. */
export function ausenciasDelDia(filas = [], fecha) {
    return filas.filter((r) => ausenciaCubreElDia(r.metadata, fecha));
}

/** Quienes cumplen años `fecha` (AAAA-MM-DD). */
export function cumplenEl(empleados = [], fecha) {
    if (!fecha) return [];
    const md = fecha.slice(5);
    return empleadosActivos(empleados).filter((e) => e.birthDate && String(e.birthDate).slice(5, 10) === md);
}

/** La suma de varias salas (para «Todas»), con la misma forma que una. */
export function sumarSalas(salas = []) {
    const base = { branchId: 'todas', total: 0, tickets: 0, porHora: [], ticketsPorHora: [] };
    for (const s of salas) {
        base.total += s.total; base.tickets += s.tickets;
        s.porHora.forEach((v, i) => { base.porHora[i] = (base.porHora[i] || 0) + v; });
        s.ticketsPorHora.forEach((v, i) => { base.ticketsPorHora[i] = (base.ticketsPorHora[i] || 0) + v; });
    }
    return base;
}

/** Lo vendido hasta la hora `h` (incluida), para comparar «a esta hora». */
export const hastaLaHora = (s, h, desde = 7) => (s?.porHora || []).slice(0, Math.max(0, h - desde + 1)).reduce((a, b) => a + b, 0);


export { horarioDeSala };

const DIAS_DE_LA_SEMANA = [1, 2, 3, 4, 5, 6, 0];

/**
 * Los promedios de tickets del widget «Ventas por día/hora» del tablero, a
 * partir de las filas de `fetchBranchHourlySalesRange` (90 días):
 *
 *   · `dias`    — por día de la semana: `avg` es el PERCENTIL 75 de sus horas
 *                 (resiste a una hora atípica) y `dailyAvg` el promedio simple.
 *   · `horas`   — por hora, sobre todos los días.
 *   · `porDia`  — las horas de cada día de la semana.
 *
 * Estaba escrito dentro de `DashboardView.jsx`; se mudó el 2026-09-30 con la
 * app, y desde el 2026-10-01 se arma con `afluencia` — el mismo cálculo del
 * «Monitor de ventas». El color se decide afuera con `nivelDeVolumen(avg)`.
 */
export function promediosDeVentas(filas = [], sucursal = null) {
    const { openH, closeH } = horarioDeSala(sucursal);
    const enHorario = filas.filter((r) => Number(r.sale_hour) >= openH && Number(r.sale_hour) <= closeH);
    const fechas = new Set(enHorario.map((r) => r.sale_date));
    const horas = (vista) => afluencia(filas, sucursal, { vista }).items.map((x) => ({ hour: x.hora, avg: x.tickets }));
    const dias = afluencia(filas, sucursal, { vista: 'dias' }).items.map((x) => ({
        day: x.dia, avg: x.tickets, dailyAvg: Math.round(x.ticketsDelDia / (closeH - openH + 1)),
    }));
    return {
        openH, closeH, dias, horas: horas('horas'),
        porDia: Object.fromEntries(DIAS_DE_LA_SEMANA.map((d) => [d, horas(d)])),
        diasConDatos: fechas.size,
    };
}

/**
 * Hoy contra el MISMO día de la semana pasada, a esta misma hora (2026-11-05).
 *
 * Contra el día entero de la semana pasada, a media mañana hoy siempre saldría
 * «abajo». Y la hora en curso va PRORRATEADA: hoy lleva `minuto` minutos de
 * esa hora y la semana pasada la tiene completa — sumarla entera haría que
 * cada hora empezara 100% «abajo» y subiera sola hasta las :59.
 *
 * Los mapas son `{ hora: monto }` (la forma de `todaySales[sala].hourSales`).
 * `pct` es `null` cuando no hay contra qué comparar: un 0 de la semana pasada
 * no hace infinito a hoy.
 *
 * @returns {{ hoy: number, antes: number, pct: number|null }}
 */
export function contraSemanaPasada(hoyPorHora = {}, antesPorHora = {}, hora, minuto = 60) {
    const fraccion = Math.min(1, Math.max(0, minuto / 60));
    const sumar = (m, prorratear) => Object.entries(m || {}).reduce((t, [h, v]) => {
        const n = Number(h), monto = Number(v) || 0;
        if (n < hora) return t + monto;
        if (n === hora) return t + (prorratear ? monto * fraccion : monto);
        return t;
    }, 0);
    const hoy = sumar(hoyPorHora, false);
    const antes = sumar(antesPorHora, true);
    return { hoy, antes, pct: antes > 0 ? Math.round(((hoy - antes) / antes) * 100) : null };
}

/**
 * Las lecturas del Inicio, juntas y sin que una tumbe a las otras. Una que
 * falla queda en `null` y anotada en `fallas`: «no se pudo leer» no es «cero»
 * ni es «este cargo no lo ve» (esa ni se pide y también queda en `null`).
 * @param {Record<string, (() => any) | false | null | undefined>} lecturas
 */
export async function leerPartes(lecturas) {
    /** @type {Record<string, any>} */ const datos = {};
    /** @type {Record<string, boolean>} */ const fallas = {};
    await Promise.all(Object.entries(lecturas).map(async ([clave, leer]) => {
        datos[clave] = null;
        if (!leer) return;
        try { datos[clave] = await leer(); } catch (e) {
            fallas[clave] = true;
            console.warn('inicio', clave, e?.message ?? e);
        }
    }));
    return { datos, fallas };
}

/**
 * Lo que dice una baldosa que cuenta pendientes. Sin leer, nunca «0 · Al día»:
 * si algo se alcanzó a contar se dice, avisando que puede haber más.
 */
export function baldosaDePendientes(n, sinLeer, { hay, nada, cero = '0' }) {
    if (sinLeer && !n) return { valor: '—', apoyo: 'No se pudo cargar', fallo: true };
    return { valor: n ? `${n}` : cero, apoyo: sinLeer ? 'puede haber más' : n ? hay : nada, fallo: false };
}
