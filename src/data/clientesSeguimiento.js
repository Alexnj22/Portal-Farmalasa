import { supabase } from '../supabaseClient';
import { mensajeAmigable } from '../utils/errorMessages';

/**
 * Seguimiento de clientes por sucursal (2026-12-09) — las dos listas para
 * llamar, las mismas en el portal y en la app:
 *
 *   · `recompras`: quien compra el mismo producto en 3+ meses distintos de los
 *     últimos 6, con la fecha en que le toca volver (última compra + cada
 *     cuánto lo compra).
 *   · `perdidos`: quien compró 3+ veces entre hace 8 y hace 3 meses y no volvió
 *     en los últimos 3; si ahora compra en otra sucursal nuestra, cuál.
 *
 * Lo decide la base (`clientes_seguimiento`): quién ve qué sucursal (alcance de
 * ventas), los montos (sólo con `clientes_ver_montos`) y qué cliente es
 * genérico. Aquí sólo se pide y se traduce para quien lee.
 */

export const LISTAS = {
    recompras: { titulo: 'Le toca recomprar', corto: 'Recompras' },
    perdidos: { titulo: 'Dejaron de venir', corto: 'Dejaron de venir' },
};

/** @returns {Promise<{data: {sala:number|null, salas:{id:number,name:string}[], montos:boolean, hoy:string, filas:object[]}|null, error: Error|null}>} */
export async function fetchSeguimientoDeClientes(lista, sala = null) {
    const { data, error } = /** @type {{ data: { sala: number|null, montos: boolean, hoy: string, filas?: object[], salas?: { id: number, name: string }[] } | null, error: any }} */ (
        await supabase.rpc('clientes_seguimiento', { p_lista: lista, p_branch: sala }));
    if (error) return { data: null, error: Object.assign(new Error(mensajeAmigable(error)), { cause: error }) };
    return { data: { ...data, filas: Array.isArray(data?.filas) ? data.filas : [], salas: data?.salas ?? [] }, error: null };
}

const DIA = 86400000;
const aFecha = (s) => (s ? new Date(`${String(s).slice(0, 10)}T12:00:00`) : null);

/** Días entre hoy y la próxima recompra: negativo = ya se pasó. */
export function diasParaRecompra(fila, hoy) {
    const p = aFecha(fila?.proxima);
    const h = aFecha(hoy) ?? new Date();
    if (!p) return null;
    return Math.round((p.getTime() - h.getTime()) / DIA);
}

/**
 * Cuándo le toca, para la pantalla. Más de 30 días pasado ya no es «le toca»:
 * es un cliente que dejó de venir por ese producto, y se dice así.
 */
export function cuandoLeToca(fila, hoy) {
    const d = diasParaRecompra(fila, hoy);
    if (d == null) return { texto: '—', variant: 'neutral', clave: 'despues' };
    if (d < -30) return { texto: `Se atrasó ${-d} días`, variant: 'danger', clave: 'atrasado' };
    if (d < 0) return { texto: d === -1 ? 'Le tocaba ayer' : `Le tocaba hace ${-d} días`, variant: 'warning', clave: 'toca' };
    if (d === 0) return { texto: 'Le toca hoy', variant: 'warning', clave: 'toca' };
    if (d <= 7) return { texto: d === 1 ? 'Le toca mañana' : `Le toca en ${d} días`, variant: 'info', clave: 'semana' };
    return { texto: `En ${d} días`, variant: 'neutral', clave: 'despues' };
}

/** Los filtros de la lista de recompras, en el orden en que se trabajan. */
export const FILTROS_RECOMPRA = [
    { value: 'toca', label: 'Le toca' },
    { value: 'semana', label: 'Esta semana' },
    { value: 'atrasado', label: 'Atrasados' },
    { value: 'todos', label: 'Todos' },
];

export function pasaFiltroRecompra(fila, filtro, hoy) {
    return filtro === 'todos' || cuandoLeToca(fila, hoy).clave === filtro;
}

/** «cada 30 días» / «cada semana». */
export function cadaCuanto(dias) {
    if (!dias) return '';
    if (dias === 7) return 'cada semana';
    if (dias === 1) return 'cada día';
    return `cada ${dias} días`;
}

/** Las filas del CSV de cada lista. Lleva teléfonos: sale por `exportCsv` con su módulo. */
export function csvDeSeguimiento(lista, filas, montos) {
    if (lista === 'recompras') {
        const headers = ['CLIENTE', 'TELEFONO', 'ACEPTA MENSAJES', 'PRODUCTO', 'CADA CUANTO (DIAS)', 'ULTIMA COMPRA', 'LE TOCA', ...(montos ? ['COMPRA AL MES'] : [])];
        const rows = filas.flatMap((f) => (f.productos ?? []).map((p) => [
            f.nombre, f.telefono ?? '', f.acepta_mensajes ? 'SI' : 'NO', p.nombre, p.intervalo_dias ?? '',
            p.ultima ?? '', p.proxima ?? '', ...(montos ? [f.monto_mes ?? ''] : []),
        ]));
        return { headers, rows };
    }
    const headers = ['CLIENTE', 'TELEFONO', 'ACEPTA MENSAJES', 'COMPRAS', 'ULTIMA COMPRA', 'QUE COMPRABA', 'AHORA COMPRA EN', ...(montos ? ['COMPRABA AL MES'] : [])];
    const rows = filas.map((f) => [
        f.nombre, f.telefono ?? '', f.acepta_mensajes ? 'SI' : 'NO', f.compras ?? '', f.ultima ?? '',
        (f.productos ?? []).map((p) => p.nombre).join(' | '), (f.ahora_en ?? []).join(', '),
        ...(montos ? [f.monto_mes ?? ''] : []),
    ]);
    return { headers, rows };
}
