// Los colores de un reparto (barras partidas y sus leyendas), sin repetir.
//
// Escrito UNA vez: vivía en Ventas y en Metas con `i % lista.length`, y al
// acabarse la lista volvía al primer color en silencio: dos tramos iguales.
//
// Los categóricos siguen siendo cinco (DESIGN.md §6). `reparto-7` y `reparto-8`
// existen sólo para esto; se midieron contra los demás en claro, en oscuro y
// simulando las tres formas de no distinguir colores (`index.css`).

/** Pasada la lista: un gris que no es de nadie, en vez del color de otra. */
export const SIN_COLOR_PROPIO = 'bg-content-3/40';

/** Por posición: «Ventas por sucursal», ordenada por venta. */
export const COLORES_DE_REPARTO = [
    'bg-chart-1', 'bg-success', 'bg-chart-3', 'bg-chart-4', 'bg-chart-9', 'bg-chart-6',
    'bg-reparto-7', 'bg-reparto-8',
];

/** La barra de la meta general. NO `chart-8`: es un alias y no se pintaba. */
export const COLORES_DE_META = [
    'bg-chart-1', 'bg-chart-3', 'bg-chart-4', 'bg-chart-6', 'bg-chart-9', 'bg-content-2',
    'bg-reparto-7', 'bg-reparto-8',
];

export const colorDeReparto = (i, lista = COLORES_DE_REPARTO) => lista[i] ?? SIN_COLOR_PROPIO;
