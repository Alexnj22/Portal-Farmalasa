// ─── Conteo de Inventario print utility ───────────────────────────────────────
// Mismo patrón pdfmake que pedidoPrint.js (headerRows repetido, footer con
// número de página, downloadPdf) pero autocontenido — pedidoPrint.js trae
// lógica específica de despacho/factor que no aplica a un conteo físico.

import { exportCsv } from './csvExport';
import { descargarPdf } from '@plataforma/descargas';
import { fechaNumerica, mesAnioTexto } from './fecha';
import { formatMoney } from './formatNumber';
import { cifrasDelConteo } from './conteoDeInventario';
import {
    FUENTE_LABEL, SCOPE_LABEL, avisoDeConteoParcial, csvDeAjustesConteo, csvDeReporteDeConteo, firmasDelReporte, reporteEnOrden, esAjuste, esSimple, ordenarParaDigitar, ordenarRenglonesDeConteo, valorAjuste,
} from './conteoPapel';

// pdfmake bajo demanda — mismo motivo que en pedidoPrint.js: estático metía
// 809 kB gzip de fuentes embebidas en el chunk de ConteoDetailView, y esta
// vista también exporta CSV (exportAjustesConteo) sin tocar el PDF.
// Lo vigila `npm run gate:bundle` (auditoría 2026-07-30).
let pdfMakePromise = null;
function getPdfMake() {
    if (!pdfMakePromise) {
        pdfMakePromise = Promise.all([
            import('pdfmake/build/pdfmake'),
            import('pdfmake/build/vfs_fonts'),
        ]).then(([mk, fonts]) => {
            const pdfMake = mk.default || mk;
            pdfMake.addVirtualFileSystem(fonts.default || fonts);
            return pdfMake;
        }).catch((err) => {
            pdfMakePromise = null; // reintentar en el próximo click
            throw err;
        });
    }
    return pdfMakePromise;
}

const PAGE_MARGINS = [24, 22, 24, 44];

const fmtFecha = (iso) => fechaNumerica(iso, { vacio: '—' });
function fmtFechaLarga(date) {
    return date.toLocaleDateString('es-SV', { day: '2-digit', month: 'long', year: 'numeric' });
}
const fmtMoney = (n) => formatMoney(n);
// Las cifras del sistema llegan en NULL cuando el llamador no tiene
// `conteo_ver_sistema` (las RPCs las tapan en origen). `String(null)` imprime la
// palabra "null" en el PDF, que es peor que un guion: parece un dato roto.
function num(n) {
    return n === null || n === undefined ? '—' : String(n);
}
// En un conteo sencillo el lote es NULL en todos los renglones, así que ese
// desempate no desempata nada y dos presentaciones del mismo producto salían en
// el orden en que vinieron — distinto entre la hoja y el reporte. La
// presentación cierra el orden en los dos modos.
const sortItems = ordenarRenglonesDeConteo;

// Un conteo sencillo no lleva lote ni vencimiento: las columnas que los muestran
// no van vacías, no van. Se deriva de la cabecera y no de `item.lote`, porque en
// modo por lote también hay renglones sin etiqueta.


// El papel no puede decir 'CICLICO' ni 'BAJO_RECETA': son las claves internas.
// Mismo texto que la lista de conteos, para que la hoja y la pantalla nombren
// lo mismo.

// Quien tiene la hoja en la mano necesita saber contra qué se va a comparar lo
// que escriba: si es contra este papel, o contra la existencia del momento en
// que se teclee. Son dos resultados distintos y hasta ahora no se decía.

function headerBlock(conteo, subtitle) {
    return {
        margin: [0, 0, 0, 10],
        columns: [
            {
                width: '*',
                stack: [
                    { text: 'CONTEO DE INVENTARIO', fontSize: 13, bold: true, color: '#111' },
                    { text: subtitle, fontSize: 9, color: '#555', margin: [0, 2, 0, 0] },
                ],
            },
            {
                width: 'auto',
                stack: [
                    { text: conteo.branches?.name || 'Sucursal', fontSize: 10, bold: true, alignment: 'right', color: '#111' },
                    { text: `Alcance: ${SCOPE_LABEL[conteo.scope_type] || conteo.scope_type}`, fontSize: 8, alignment: 'right', color: '#666' },
                    // Una hoja sin columna de lote tiene que decir que el conteo
                    // no los lleva; si no, se lee como una hoja a la que le
                    // faltan columnas y alguien las agrega a mano al margen.
                    ...(esSimple(conteo)
                        ? [{ text: 'Detalle: solo cantidades', fontSize: 8, alignment: 'right', color: '#666' }]
                        : []),
                    ...(FUENTE_LABEL[conteo.fuente_sistema]
                        ? [{ text: FUENTE_LABEL[conteo.fuente_sistema], fontSize: 8, alignment: 'right', color: '#666' }]
                        : []),
                    { text: fmtFechaLarga(new Date(conteo.created_at)), fontSize: 8, alignment: 'right', color: '#666' },
                ],
            },
        ],
    };
}

// ── Una línea por renglón ───────────────────────────────────────────────────
// Lo que hace crecer una hoja de conteo no es el tamaño de la letra: es que una
// fila ocupe DOS líneas. Y pasaba por dos motivos, no uno — el nombre largo que
// envuelve, y el badge «Bajo Receta» apilado debajo del nombre, que agrega una
// línea entera a esas filas.
//
// `noWrap` solo no alcanza: pdfmake deja el texto salirse de la celda y se mete
// encima de la vecina. Hay que recortarlo antes, y para recortar hace falta
// saber cuántos caracteres entran — de ahí `caracteresQueEntran`.
//
// 0.52 es el ancho medio de carácter de Roboto en mayúsculas relativo al cuerpo,
// medido sobre los nombres de este catálogo (que están todos en mayúsculas). Es
// una estimación deliberadamente conservadora: si sobra un carácter no pasa
// nada, si falta se pierde una letra del nombre.
//
// Lo que CUESTA recortar, medido sobre los 3,665 renglones del conteo de Bodega
// (nombre promedio 27.9 caracteres, el más largo 71):
//   · hoja normal   — 44 caracteres por renglón (36 si lleva «Bajo Receta»):
//                     se recortan 80 nombres, el 2.2%.
//   · hoja compacta — 38 caracteres (28 con la marca): 251 nombres, el 6.8%.
// O sea que la enorme mayoría entra entera, y lo que se recorta es la cola de un
// nombre que ya venía identificado por sus primeros 38 caracteres.
const PAD_COMPACTO = [3, 1.5, 3, 1.5];
const ANCHO_CARACTER = 0.52;

// Ancho de escritura de la página: LETTER menos los márgenes laterales.
const ANCHO_UTIL_VERTICAL = 612 - PAGE_MARGINS[0] - PAGE_MARGINS[2];
const ANCHO_UTIL_APAISADO = 792 - PAGE_MARGINS[0] - PAGE_MARGINS[2];
const anchoDeColumna = (pct, util) => (parseFloat(pct) / 100) * util;

function caracteresQueEntran(anchoPt, fontSize) {
    return Math.max(6, Math.floor((anchoPt - 8) / (fontSize * ANCHO_CARACTER)));
}

function recortar(texto, max) {
    const s = String(texto ?? '');
    return s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1))}…`;
}

// Celda de texto de UNA línea. `noWrap` es el cinturón y el recorte el tirante:
// sin el recorte se desborda, sin `noWrap` un guion o un espacio raro todavía
// podría partirla.
function celdaLinea(texto, { fontSize, ancho, ...resto }) {
    return {
        text: recortar(texto, caracteresQueEntran(ancho, fontSize)),
        fontSize, noWrap: true, margin: PAD_COMPACTO, ...resto,
    };
}

// El producto en UNA línea, con la marca de receta al lado y no debajo. El
// rótulo sigue siendo «Bajo Receta» —nunca una abreviatura— solo que en cuerpo
// 5 y en la misma línea; lo que se recorta es el nombre, para dejarle sitio.
function productCellLinea(item, { fontSize, ancho }) {
    const nombre = item.product_nombre || `Producto ${item.erp_product_id}`;
    const marca = item.es_antibiotico;
    const anchoMarca = marca ? 34 : 0;
    const max = caracteresQueEntran(ancho - anchoMarca, fontSize);
    if (!marca) {
        return { text: recortar(nombre, max), fontSize, noWrap: true, margin: PAD_COMPACTO };
    }
    return {
        columns: [
            { width: 'auto', text: recortar(nombre, max), fontSize, noWrap: true },
            { width: 'auto', text: 'BAJO RECETA', fontSize: 5, bold: true, color: '#92400e', noWrap: true,
              margin: [3, fontSize - 5, 0, 0] },
        ],
        columnGap: 0,
        margin: PAD_COMPACTO,
    };
}

function productCell(item, fontSize = 8.5) {
    const stack = [{ text: item.product_nombre || `Producto ${item.erp_product_id}`, fontSize }];
    if (item.es_antibiotico) {
        stack.push({
            columns: [{
                width: 'auto',
                table: { body: [[{ text: 'BAJO RECETA', fontSize: 5.5, bold: true, color: '#92400e', margin: [3, 1.5, 3, 1.5] }]] },
                layout: { fillColor: () => '#fde68a', hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 0 },
            }],
            margin: [0, 2, 0, 0],
        });
    }
    return { stack, margin: [0, 2, 0, 2] };
}

// ── Hoja de conteo en blanco ────────────────────────────────────────────────
// Dos anatomías, no una con un hueco. En conteo ciego la columna Sistema NO
// EXISTE: antes se imprimía igual con el rótulo y las celdas en blanco, o sea
// una columna vacía en el papel que además invita a preguntar qué debería ir
// ahí (y a que alguien lo rellene a mano desde otra pantalla). El ancho que
// libera se reparte entre Producto y Nota, que es donde se escribe.
//
// Mismo criterio para el conteo sencillo: sin Lote ni Vence son dos columnas
// menos, no dos columnas en blanco. Lo que identifica el renglón pasa a ser la
// presentación, y el ancho liberado va a Producto y Nota.
const HOJA_COLS = {
    lote: {
        normal: {
            widths: ['26%', '18%', '11%', '11%', '10%', '24%'],
            labels: ['Producto', 'Lote', 'Vence', 'Sistema', 'Físico', 'Nota'],
        },
        ciego: {
            widths: ['31%', '18%', '11%', '12%', '28%'],
            labels: ['Producto', 'Lote', 'Vence', 'Físico', 'Nota'],
        },
    },
    simple: {
        normal: {
            widths: ['34%', '18%', '12%', '11%', '25%'],
            labels: ['Producto', 'Presentación', 'Sistema', 'Físico', 'Nota'],
        },
        ciego: {
            widths: ['38%', '20%', '13%', '29%'],
            labels: ['Producto', 'Presentación', 'Físico', 'Nota'],
        },
    },
};

// El área de vencidos es un sitio FÍSICO aparte: quien cuenta camina hasta otro
// estante. En la hoja y en el reporte va como tabla propia al final (ver
// `partirPorArea`), así que ahí la marca por renglón sobra — la pone el título
// de la tabla. Donde sí sigue haciendo falta es en el ajuste, que va ordenado
// por código y mezcla las dos áreas: sin ella, dos renglones del mismo producto
// y lote se digitarían como el mismo.
function loteCell(item, marcarArea = true) {
    const marca = marcarArea && item.is_vencidos ? ' · ÁREA VENCIDOS' : '';
    return `${item.lote || '—'}${marca}`;
}

// El equivalente en un conteo sencillo.
function presentacionCell(item, marcarArea = true) {
    const marca = marcarArea && item.is_vencidos ? ' · ÁREA VENCIDOS' : '';
    const detalle = item.detalle ? ` (${item.detalle})` : '';
    return `${item.presentacion || '—'}${detalle}${marca}`;
}

// Una sucursal con área de vencidos son dos recorridos, no uno con renglones
// intercalados: se cuenta un estante entero y después el otro. Devuelve las dos
// listas y si hace falta partir — con cero vencidos la hoja queda exactamente
// como antes, sin títulos de sección que no separan nada.
function partirPorArea(items) {
    const normales = items.filter((i) => !i.is_vencidos);
    const vencidos = items.filter((i) => i.is_vencidos);
    return { normales, vencidos, partido: vencidos.length > 0 && normales.length > 0 };
}

// La banda del área, como PRIMERA fila de la tabla. Va acá y no como un título
// suelto encima para que pdfmake la repita en cada página (`headerRows: 2`): el
// área de vencidos arranca en hoja nueva, pero si ocupa cinco, las otras cuatro
// no decían de qué estante hablaban.
function bandaArea(texto, n, ncols) {
    return [
        {
            text: `${texto} · ${n} producto(s)`,
            colSpan: ncols, fillColor: '#4b5563', color: '#fff',
            bold: true, fontSize: 8.5, margin: [4, 4, 4, 4],
        },
        ...Array(ncols - 1).fill({}),
    ];
}

// Agrupa los renglones YA ordenados en bloques de laboratorio contiguos. Lo
// usan las dos hojas: cada bloque termina siendo su propia tabla.
function porLaboratorio(items) {
    const grupos = [];
    let actual;
    sortItems(items).forEach((item) => {
        const lab = item.laboratorio_nombre || null;
        if (!grupos.length || lab !== actual) { actual = lab; grupos.push({ lab, items: [] }); }
        grupos[grupos.length - 1].items.push(item);
    });
    return grupos;
}

// Cada laboratorio es UNA TABLA, no un renglón de banda dentro de una tabla
// grande. Es la única forma de que pdfmake repita su nombre al saltar de página:
// `headerRows` se repite por TABLA, así que con una sola tabla la banda salía
// una vez y la página siguiente empezaba con productos sin decir de quién eran.
// Se repiten las dos filas —el laboratorio y los rótulos de columna— porque en
// una hoja que se llena a mano y se reparte por páginas sueltas, saber cuál
// casilla es «Físico» importa tanto como saber de qué laboratorio se habla.
//
// Cuesta: 318 laboratorios × 2 filas de cabecera contra las 318 bandas de antes,
// o sea +318 renglones sobre los 2,240 de la hoja compacta.
function tablaDeLaboratorio({ widths, bandaLab, headerRow, filas, layout }) {
    return {
        table: { headerRows: 2, dontBreakRows: true, widths, body: [bandaLab, headerRow, ...filas] },
        layout,
    };
}

// El corte de laboratorio. La hoja SIEMPRE vino ordenada por laboratorio —es el
// orden en que se recorre el estante— pero no lo decía en ninguna parte: en 93
// páginas no había forma de saber dónde termina uno y empieza el siguiente.
function bandaLaboratorio(nombre, ncols) {
    return [
        {
            text: (nombre || 'Sin laboratorio').toUpperCase(),
            // `noWrap` también acá: son 318 bandas en el conteo de Bodega, y un
            // nombre de laboratorio largo partido en dos las duplicaba.
            colSpan: ncols, fillColor: '#e4e4e4', color: '#111', noWrap: true,
            bold: true, fontSize: 7, margin: [4, 2.5, 4, 2],
        },
        ...Array(ncols - 1).fill({}),
    ];
}

// Recorre los renglones ya ordenados y mete una banda cada vez que cambia el
// laboratorio. El rayado alterno cuenta SOLO renglones de datos: si contara las
// bandas, el zebrado se invertiría en cada corte y se leería como un error.
function cuerpoConCortes(items, ncols, filaDeItem) {
    const body = [];
    let labActual;
    let iDato = 0;
    sortItems(items).forEach((item) => {
        const lab = item.laboratorio_nombre || null;
        if (lab !== labActual) {
            labActual = lab;
            body.push(bandaLaboratorio(lab, ncols));
        }
        body.push(filaDeItem(item, iDato % 2 === 1 ? '#f7f7f7' : '#ffffff'));
        iDato += 1;
    });
    return body;
}

// ── Hoja compacta ───────────────────────────────────────────────────────────
// 3,665 renglones en una columna vertical son 103 páginas: demasiado papel para
// recorrer un estante. La hoja compacta pone DOS productos por renglón impreso y
// gira la página, y con eso la mitad de las hojas.
//
// Lo que se sacrifica es la columna «Nota»: es la única que no hace falta para
// contar —el hueco del físico sí— y es la que libera el ancho para el segundo
// producto. Por eso son dos documentos y no uno: quien anota observaciones
// renglón por renglón sigue teniendo la hoja normal.
//
// Los pares se arman DENTRO de cada laboratorio, nunca cruzándolo: un renglón
// con un producto de un laboratorio a la izquierda y otro distinto a la derecha
// dejaría la banda mintiendo sobre la mitad de la fila. Un laboratorio con
// cantidad impar deja media fila en blanco, que cuesta menos que eso.
const HOJA_COLS_COMPACTA = {
    lote: {
        normal: { widths: ['17%', '12%', '7%', '7%', '7%'], labels: ['Producto', 'Lote', 'Vence', 'Sistema', 'Físico'] },
        ciego:  { widths: ['20%', '14%', '8%', '8%'],        labels: ['Producto', 'Lote', 'Vence', 'Físico'] },
    },
    simple: {
        normal: { widths: ['20%', '11%', '8%', '11%'], labels: ['Producto', 'Presentación', 'Sistema', 'Físico'] },
        ciego:  { widths: ['24%', '14%', '12%'],       labels: ['Producto', 'Presentación', 'Físico'] },
    },
};

// Las celdas de UN producto — la mitad de un renglón impreso. Cada una recibe
// el ancho REAL de su columna en puntos para poder recortar: el porcentaje de
// `widths` no dice nada por sí solo, hay que traducirlo contra el ancho de la
// página, que en la compacta es la apaisada.
function celdasProductoCompacto(item, { simple, ciego, bg, anchos }) {
    const comun = { fillColor: bg, color: '#333' };
    let c = 0;
    const cel = (texto, fontSize, resto = {}) =>
        celdaLinea(texto, { fontSize, ancho: anchos[c++], ...comun, ...resto });
    const producto = productCellLinea(item, { fontSize: 7, ancho: anchos[c++] });
    return [
        { ...producto, fillColor: bg },
        ...(simple
            ? [cel(presentacionCell(item, false), 6)]
            : [cel(loteCell(item, false), 6), cel(fmtFecha(item.fecha_vencimiento), 6, { alignment: 'center' })]),
        ...(ciego ? [] : [cel(num(item.sistema_cantidad), 7, { bold: true, alignment: 'center', color: '#000' })]),
        { text: '', fillColor: bg, margin: PAD_COMPACTO },   // Físico: se llena a mano
    ];
}

function buildHojaTableCompacta(conteo, items, ciego, area = null) {
    const simple = esSimple(conteo);
    const { widths: mitad, labels: rotulos } = HOJA_COLS_COMPACTA[simple ? 'simple' : 'lote'][ciego ? 'ciego' : 'normal'];
    const widths = [...mitad, ...mitad];
    const nMitad = mitad.length;
    const anchos = mitad.map((w) => anchoDeColumna(w, ANCHO_UTIL_APAISADO));

    const headerRow = [...rotulos, ...rotulos].map((label) => ({
        text: label, fillColor: '#e0e0e0', bold: true, fontSize: 7, color: '#000', noWrap: true,
        alignment: ['Vence', 'Sistema', 'Físico'].includes(label) ? 'center' : 'left',
        margin: [4, 2.5, 4, 2],
    }));

    const layout = {
        ...LAYOUT_TABLA,
        // La vertical del medio, más gruesa: separa el producto de la izquierda
        // del de la derecha. Sin ella las ocho columnas se leen como una tabla
        // de ocho y no como dos de cuatro.
        vLineWidth: (i2, node) => (i2 === 0 || i2 === node.table.widths.length ? 0.8 : i2 === nMitad ? 1.6 : 0.5),
    };

    const tablas = porLaboratorio(items).map(({ lab, items: propios }) => {
        const filas = [];
        for (let k = 0; k < propios.length; k += 2) {
            const bg = (k / 2) % 2 === 1 ? '#f7f7f7' : '#ffffff';
            const izq = celdasProductoCompacto(propios[k], { simple, ciego, bg, anchos });
            const der = propios[k + 1]
                ? celdasProductoCompacto(propios[k + 1], { simple, ciego, bg, anchos })
                : Array(nMitad).fill({ text: '', fillColor: bg, margin: PAD_COMPACTO });
            filas.push([...izq, ...der]);
        }
        return tablaDeLaboratorio({
            widths, headerRow, filas, layout,
            bandaLab: bandaLaboratorio(lab, widths.length),
        });
    });

    return area ? [bloqueArea(area, items.length), ...tablas] : tablas;
}

// El área, como bloque suelto encima de sus tablas. Dejó de ser una fila de
// cabecera porque las tablas ahora son una por laboratorio: repetirla en cada
// una la habría impreso 318 veces.
function bloqueArea(texto, n) {
    return {
        text: `  ${texto} · ${n} producto(s)  `,
        fontSize: 9, bold: true, color: '#ffffff', background: '#4b5563',
        margin: [0, 0, 0, 5],
    };
}

const LAYOUT_TABLA = {
    hLineWidth: (i, node) => (i === 0 ? 0 : i === 1 ? 1.2 : i === node.table.body.length ? 0.8 : 0.5),
    vLineWidth: (i, node) => (i === 0 || i === node.table.widths.length ? 0.8 : 0.5),
    hLineColor: () => '#ccc', vLineColor: () => '#ccc',
    paddingLeft: () => 4, paddingRight: () => 4, paddingTop: () => 0, paddingBottom: () => 0,
};

function buildHojaTable(conteo, items, ciego, area = null) {
    const simple = esSimple(conteo);
    const { widths, labels } = HOJA_COLS[simple ? 'simple' : 'lote'][ciego ? 'ciego' : 'normal'];
    const anchos = widths.map((w) => anchoDeColumna(w, ANCHO_UTIL_VERTICAL));

    const headerRow = labels.map((label) => ({
        text: label, fillColor: '#e0e0e0', bold: true, fontSize: 7, color: '#000', noWrap: true,
        alignment: ['Vence', 'Sistema', 'Físico'].includes(label) ? 'center' : 'left',
        margin: [4, 2.5, 4, 2],
    }));

    // Mismo criterio que la compacta: UN renglón, UNA línea. Acá la columna de
    // producto es ancha (34% de la vertical ≈ 190pt), así que a cuerpo 8 entran
    // ~44 caracteres y el recorte casi nunca llega a aplicarse — pero la fila
    // deja de medir el doble cuando llega un nombre largo o un «Bajo Receta».
    const fila = (item, bg) => {
        const comun = { fillColor: bg, color: '#333' };
        let c = 1;   // 0 es la de producto, que arma `productCellLinea`
        const cel = (texto, fontSize, resto = {}) =>
            celdaLinea(texto, { fontSize, ancho: anchos[c++], ...comun, ...resto });
        return [
            { ...productCellLinea(item, { fontSize: 8, ancho: anchos[0] }), fillColor: bg },
            // La celda que identifica el renglón: presentación en sencillo, lote
            // en el modo por lote. Sin marca de área: la tabla ya es de un área.
            ...(simple
                ? [cel(presentacionCell(item, false), 7)]
                : [cel(loteCell(item, false), 7), cel(fmtFecha(item.fecha_vencimiento), 7, { alignment: 'center' })]),
            // Sistema: la columna solo se emite si el dato vino. `num()` es la
            // red de seguridad — un `String(null)` imprime la palabra "null".
            ...(ciego ? [] : [cel(num(item.sistema_cantidad), 8, { bold: true, alignment: 'center', color: '#000' })]),
            { text: '', fillColor: bg, margin: PAD_COMPACTO },   // Físico: se llena a mano
            { text: '', fillColor: bg, margin: PAD_COMPACTO },   // Nota: idem
        ];
    };

    const tablas = porLaboratorio(items).map(({ lab, items: propios }) => tablaDeLaboratorio({
        widths, headerRow, layout: LAYOUT_TABLA,
        bandaLab: bandaLaboratorio(lab, widths.length),
        filas: propios.map((item, k) => fila(item, k % 2 === 1 ? '#f7f7f7' : '#ffffff')),
    }));

    return area ? [bloqueArea(area, items.length), ...tablas] : tablas;
}

function footerFirmas(labelIzq, labelDer) {
    return (currentPage, pageCount) => ({
        margin: [PAGE_MARGINS[0], 6, PAGE_MARGINS[2], 0],
        columns: [
            { text: `${labelIzq}: ________________________`, fontSize: 6.5, color: '#555' },
            { text: `${currentPage} / ${pageCount}`, fontSize: 6.5, color: '#555', alignment: 'center' },
            { text: `${labelDer}: ________________________`, fontSize: 6.5, color: '#555', alignment: 'right' },
        ],
    });
}

// La promesa se resuelve cuando el archivo YA se descargó, no cuando se pidió:
// armar el documento y cargar las fuentes son varios segundos con 3,700
// renglones, y sin esperarlos el spinner se apagaba justo antes de la parte
// lenta.
//
// En pdfmake 0.3 `download(filename)` **devuelve una promesa** y NO acepta
// callback (`OutputDocumentBrowser.download` es `async` y su única firma es el
// nombre del archivo). La primera versión de esto le pasaba un `resolve` como
// segundo argumento: pdfmake lo ignoraba, la promesa envolvente no se resolvía
// nunca y el botón se quedaba cargando para siempre — al revés del bug que
// venía a arreglar.
async function downloadPdf(docDefinition, filename) {
    const pdfMake = await getPdfMake();
    await descargarPdf(pdfMake.createPdf(docDefinition), filename);
}

// items: filas de get_conteo_items_jsonb. ciego=true oculta la columna Sistema.
export async function printHojaConteo(conteo, items, { ciego = false, compacta = false } = {}) {
    const construir = compacta ? buildHojaTableCompacta : buildHojaTable;
    const { normales, vencidos, partido } = partirPorArea(items);
    // El área de vencidos arranca en hoja nueva: es otro estante y se cuenta
    // después, no intercalado. Quien recorre el primero puede cerrar la hoja.
    // Las bandas de área solo aparecen si hay DOS: con una sola no separan nada
    // y repetirían en cada página algo que el encabezado ya dijo.
    // El salto va EN la tabla y no en un nodo de texto vacío en medio: un nodo
    // sin contenido es justo lo que un preprocesador puede descartar, y con él
    // se iría el salto.
    // Los constructores devuelven un ARRAY —una tabla por laboratorio—, así que
    // el salto de página va sobre el PRIMER nodo del área de vencidos y no
    // sobre "la tabla", que ya no existe como nodo único.
    const bloque = (its, area) => construir(conteo, its, ciego, area);
    const conSalto = (nodos) => nodos.map((n, i) => (i === 0 ? { ...n, pageBreak: 'before' } : n));
    const content = partido
        ? [...bloque(normales, 'ÁREA NORMAL'), ...conSalto(bloque(vencidos, 'ÁREA DE VENCIDOS'))]
        : bloque(items, null);

    const docDefinition = {
        pageSize: 'LETTER',
        // La compacta va apaisada: el ancho es lo que hace entrar dos productos
        // por renglón, y es de donde sale la mitad de las páginas.
        ...(compacta ? { pageOrientation: 'landscape' } : {}),
        pageMargins: PAGE_MARGINS,
        info: { title: `Hoja de Conteo — ${conteo.branches?.name || ''}` },
        defaultStyle: { fontSize: 9 },
        content: [
            headerBlock(conteo, `Hoja de conteo${ciego ? ' (ciego)' : ''}${compacta ? ' compacta' : ''} · ${items.length} producto(s)`),
            ...content,
        ],
        // «Sucursal: ____» estaba preguntando lo que el encabezado ya contesta,
        // en las 93 páginas. La segunda línea es la firma que sí falta: quien
        // revisa lo contado.
        footer: footerFirmas('Contado por', 'Revisado por'),
    };
    await downloadPdf(docDefinition, `Conteo_${(conteo.branches?.name || 'sucursal').replace(/[^a-zA-Z0-9]/g, '_')}_Hoja${compacta ? '_Compacta' : ''}.pdf`);
}

// ── Reporte de resultados ────────────────────────────────────────────────────
const RES_COL_WIDTHS = ['24%', '15%', '9%', '9%', '9%', '9%', '25%'];
const RES_LABELS = ['Producto', 'Lote', 'Sistema', 'Físico', 'Dif.', 'Valor', 'Nota'];
// Mismas columnas y mismos anchos: lo único que cambia es qué identifica el
// renglón, así que solo cambia el rótulo de la segunda.
const RES_LABELS_SIMPLE = ['Producto', 'Presentación', 'Sistema', 'Físico', 'Dif.', 'Valor', 'Nota'];

function buildResultadosTable(items, simple = false, area = null) {
    const headerRow = (simple ? RES_LABELS_SIMPLE : RES_LABELS).map((label, i) => ({
        text: label, fillColor: '#e0e0e0', bold: true, fontSize: 7.5, color: '#000',
        alignment: (i >= 2 && i <= 5) ? 'center' : 'left', margin: [4, 3, 4, 3],
    }));

    const body = cuerpoConCortes(items, RES_COL_WIDTHS.length, (item, bg) => {
        const dif = item.diferencia;
        const valor = dif != null && item.costo_unitario != null ? dif * item.costo_unitario : null;
        const difColor = dif == null ? '#999' : dif === 0 ? '#059669' : dif < 0 ? '#dc2626' : '#2563eb';
        const fisicoTxt = item.fisico_cantidad != null
            ? (item.estado_item === 'SIN_UBICAR' ? '0 (no ubic.)' : String(item.fisico_cantidad))
            : '—';
        return [
            { ...productCell(item), fillColor: bg },
            { text: simple ? presentacionCell(item, false) : loteCell(item, false), fontSize: 7.5, color: '#333', fillColor: bg, margin: [4, 3, 4, 3] },
            { text: num(item.sistema_cantidad), fontSize: 8, alignment: 'center', fillColor: bg, margin: [4, 3, 4, 3] },
            { text: fisicoTxt, fontSize: 8, alignment: 'center', fillColor: bg, margin: [4, 3, 4, 3] },
            { text: dif != null ? (dif > 0 ? `+${dif}` : String(dif)) : '—', fontSize: 8.5, bold: true, color: difColor, alignment: 'center', fillColor: bg, margin: [4, 3, 4, 3] },
            { text: valor != null ? fmtMoney(valor) : '—', fontSize: 7.5, color: difColor, alignment: 'center', fillColor: bg, margin: [4, 3, 4, 3] },
            { text: item.nota || '', fontSize: 7, color: '#555', fillColor: bg, margin: [4, 3, 4, 3] },
        ];
    });

    const cabeceras = area
        ? [bandaArea(area, items.length, RES_COL_WIDTHS.length), headerRow]
        : [headerRow];

    return {
        table: { headerRows: cabeceras.length, dontBreakRows: true, widths: RES_COL_WIDTHS, body: [...cabeceras, ...body] },
        layout: LAYOUT_TABLA,
    };
}

function buildTotalesBlock(conteo, items) {
    // Mismo criterio que la hoja de ajuste y que las tarjetas del portal: si el
    // reporte dice «22 con diferencia» y el ajuste trae 0 renglones, el que lo
    // recibe no sabe cuál de los dos creer.
    const conDiferencia = items.filter(esAjuste).length;
    const k = cifrasDelConteo(conteo);
    const sinContar = items.filter((i) => i.estado_item === 'PENDIENTE').length;
    const noUbicados = items.filter((i) => i.estado_item === 'SIN_UBICAR').length;
    // El valorizado llega null sin «Ver el valorizado» (la base no lo entrega):
    // en ese caso las dos casillas no van, en vez de imprimir un $0.00 falso.
    const celdas = [
        { text: `${items.length} productos`, fontSize: 8, bold: true, fillColor: '#f0f0f0', margin: [6, 4, 6, 4] },
        // Por producto cuando el conteo lo trae sellado (2026-11-07): un renglón
        // que sólo cambió de lote no es una diferencia, y se dice aparte.
        { text: k.porProducto ? `${k.conDiferencia} producto(s) con diferencia` : `${conDiferencia} con diferencia`, fontSize: 8, bold: true, fillColor: '#f0f0f0', margin: [6, 4, 6, 4] },
        ...(k.renglonesReacomodo > 0 ? [{ text: `${k.renglonesReacomodo} producto(s) sólo cambian de lote`, fontSize: 8, bold: true, fillColor: '#f0f0f0', margin: [6, 4, 6, 4] }] : []),
        { text: `${noUbicados} no ubicados`, fontSize: 8, bold: true, color: '#92400e', fillColor: '#fffbeb', margin: [6, 4, 6, 4] },
        { text: `${sinContar} sin contar`, fontSize: 8, bold: true, color: '#92400e', fillColor: '#fffbeb', margin: [6, 4, 6, 4] },
    ];
    if (k.faltante != null) {
        celdas.push(
            { text: `Faltante: ${fmtMoney(k.faltante)}`, fontSize: 8, bold: true, color: '#dc2626', fillColor: '#fef2f2', margin: [6, 4, 6, 4] },
            { text: `Sobrante: ${fmtMoney(k.sobrante)}`, fontSize: 8, bold: true, color: '#2563eb', fillColor: '#eff6ff', margin: [6, 4, 6, 4] },
        );
        if (k.reacomodado > 0) {
            celdas.push({ text: `Cambio de lote: ${fmtMoney(k.reacomodado)}`, fontSize: 8, bold: true, fillColor: '#f0f0f0', margin: [6, 4, 6, 4] });
        }
    }
    return {
        margin: [0, 10, 0, 0],
        table: {
            widths: celdas.map(() => '*'),
            body: [celdas],
        },
        layout: 'noBorders',
    };
}

// Un reporte que muestra $ de faltante calculados sobre un conteo parcial tiene
// que decirlo en la misma hoja. Si no, el número se lee como un cuadre completo.
function avisoParcialBlock(conteo) {
    // El mismo texto que la pantalla y la app: vive una vez en `conteoPapel`.
    const texto = avisoDeConteoParcial(conteo);
    if (!texto) return null;
    return {
        margin: [0, 8, 0, 0],
        table: {
            widths: ['*'],
            body: [[{
                text: texto, fontSize: 8, bold: true,
                color: conteo.pendientes_como_cero ? '#92400e' : '#dc2626',
                fillColor: conteo.pendientes_como_cero ? '#fffbeb' : '#fef2f2',
                margin: [8, 5, 8, 5],
            }]],
        },
        layout: 'noBorders',
    };
}

// ── Hoja de ajustes para el ERP ─────────────────────────────────────────────
// El portal NO escribe stock: mientras no sea el sistema completo, el ajuste se
// teclea en el ERP. Esta hoja es ese insumo, y por eso está partida en dos:
// faltantes y sobrantes son transacciones distintas en un ERP (salida vs
// entrada), y mezclarlas obliga a separarlas a mano al momento de digitar.

const AJU_COL_WIDTHS = ['8%', '25%', '11%', '14%', '8%', '7%', '7%', '8%', '12%'];
const AJU_LABELS = ['Código', 'Producto', 'Presentación', 'Lote', 'Vence', 'Sistema', 'Físico', 'Ajuste', 'Valor'];
// Sin Lote ni Vence quedan siete columnas: el 22% que liberan va a Producto y
// Presentación, que son las que se leen para ubicar el renglón al digitarlo.
const AJU_COL_WIDTHS_SIMPLE = ['9%', '34%', '20%', '9%', '9%', '9%', '10%'];
const AJU_LABELS_SIMPLE = ['Código', 'Producto', 'Presentación', 'Sistema', 'Físico', 'Ajuste', 'Valor'];

// Un renglón entra al ajuste cuando tiene diferencia propia Y su pila no cuadra
// en unidades. `diferencia_grupo` es el neto que calcula la base
// (`conteo_lineas_netas`): un paquete de 10 sin abrir que el sistema tiene como
// diez sueltas da «-10» y «+1» en dos renglones y CERO unidades de diferencia,
// así que no hay nada que teclear en el sistema. Cuando la pila sí falta, sus
// renglones salen enteros —con el número por presentación—, que es lo que hace
// falta para corregirla.

// Orden por código: es como se teclea en el ERP, un renglón tras otro, sin
// tener que buscar el producto por nombre en cada línea.
const sortParaDigitar = ordenarParaDigitar;

function loteAjusteCell(item) {
    const marcas = [];
    if (item.is_vencidos) marcas.push('ÁREA VENCIDOS');
    // sistema 0 y sobrante: en el ERP esto no es ajustar una cantidad, es dar
    // de alta un lote que no existe. Es otro trámite y hay que verlo distinto.
    if (item.es_agregado_manual) marcas.push('ALTA DE LOTE');
    return `${item.lote || '—'}${marcas.length ? ` · ${marcas.join(' · ')}` : ''}`;
}

// Las mismas marcas, colgadas de la presentación — en un conteo sencillo no hay
// lote del que colgarlas. "ALTA" y no "ALTA DE LOTE": lo que no existía es el
// producto en esa presentación, no un lote.
function marcasAjusteSimple(item) {
    const marcas = [];
    if (item.is_vencidos) marcas.push('ÁREA VENCIDOS');
    if (item.es_agregado_manual) marcas.push('ALTA');
    return `${item.presentacion || '—'}${marcas.length ? ` · ${marcas.join(' · ')}` : ''}`;
}

function buildAjusteSection(titulo, color, fill, items, simple = false) {
    if (!items.length) return null;
    const totalQty = items.reduce((s, i) => s + i.diferencia, 0);
    const totalVal = items.reduce((s, i) => s + (valorAjuste(i) || 0), 0);

    // El corte del centrado es el índice de la primera columna numérica, y esa
    // posición se corre dos lugares al desaparecer Lote y Vence.
    const primeraNumerica = simple ? 3 : 5;
    const headerRow = (simple ? AJU_LABELS_SIMPLE : AJU_LABELS).map((label, i) => ({
        text: label, fillColor: '#e0e0e0', bold: true, fontSize: 7.5, color: '#000',
        alignment: i >= primeraNumerica ? 'center' : 'left', margin: [4, 3, 4, 3],
    }));

    const body = sortParaDigitar(items).map((item, idx) => {
        const bg = idx % 2 === 1 ? '#f7f7f7' : '#ffffff';
        const val = valorAjuste(item);
        return [
            { text: String(item.erp_product_id ?? '—'), fontSize: 8, bold: true, fillColor: bg, margin: [4, 3, 4, 3] },
            { text: item.product_nombre || '—', fontSize: 7.5, fillColor: bg, margin: [4, 3, 4, 3] },
            // En sencillo la presentación absorbe las marcas que en el otro modo
            // viajan pegadas al lote (área vencidos, alta a mano): sin ellas dos
            // renglones distintos se digitarían como el mismo.
            { text: simple ? marcasAjusteSimple(item) : (item.presentacion || '—'), fontSize: 7, color: '#555', fillColor: bg, margin: [4, 3, 4, 3] },
            ...(simple ? [] : [
                { text: loteAjusteCell(item), fontSize: 7, color: '#333', fillColor: bg, margin: [4, 3, 4, 3] },
                { text: fmtFecha(item.fecha_vencimiento), fontSize: 7, color: '#555', fillColor: bg, alignment: 'center', margin: [4, 3, 4, 3] },
            ]),
            { text: num(item.sistema_cantidad), fontSize: 8, alignment: 'center', fillColor: bg, margin: [4, 3, 4, 3] },
            { text: num(item.fisico_cantidad), fontSize: 8, alignment: 'center', fillColor: bg, margin: [4, 3, 4, 3] },
            { text: item.diferencia > 0 ? `+${item.diferencia}` : String(item.diferencia), fontSize: 9, bold: true, color, alignment: 'center', fillColor: bg, margin: [4, 3, 4, 3] },
            { text: val != null ? fmtMoney(val) : '—', fontSize: 7.5, color, alignment: 'center', fillColor: bg, margin: [4, 3, 4, 3] },
        ];
    });

    return [
        {
            text: `${titulo} · ${items.length} producto(s)`,
            fontSize: 9.5, bold: true, color, margin: [0, 12, 0, 4],
        },
        {
            table: { headerRows: 1, dontBreakRows: true, widths: simple ? AJU_COL_WIDTHS_SIMPLE : AJU_COL_WIDTHS, body: [headerRow, ...body] },
            layout: {
                hLineWidth: (i, node) => (i === 0 ? 0 : i === 1 ? 1.2 : i === node.table.body.length ? 0.8 : 0.5),
                vLineWidth: (i, node) => (i === 0 || i === node.table.widths.length ? 0.8 : 0.5),
                hLineColor: () => '#ccc', vLineColor: () => '#ccc',
                paddingLeft: () => 4, paddingRight: () => 4, paddingTop: () => 0, paddingBottom: () => 0,
            },
        },
        {
            margin: [0, 4, 0, 0],
            table: {
                widths: ['*', 'auto', 'auto'],
                body: [[
                    { text: '', border: [false, false, false, false] },
                    { text: `Total unidades: ${totalQty > 0 ? `+${totalQty}` : totalQty}`, fontSize: 8, bold: true, color, fillColor: fill, margin: [6, 4, 6, 4] },
                    { text: `Total valor: ${fmtMoney(totalVal)}`, fontSize: 8, bold: true, color, fillColor: fill, margin: [6, 4, 6, 4] },
                ]],
            },
            layout: 'noBorders',
        },
    ];
}

function ajusteHeaderBlock(conteo, faltantes, sobrantes) {
    const lineas = [
        { text: 'AJUSTE DE INVENTARIO', fontSize: 13, bold: true, color: '#111' },
        { text: 'Para aplicar en la caja. El portal no cambia las existencias.', fontSize: 8, color: '#555', margin: [0, 2, 0, 0] },
    ];
    return {
        margin: [0, 0, 0, 6],
        columns: [
            { width: '*', stack: lineas },
            {
                width: 'auto',
                stack: [
                    { text: conteo.branches?.name || 'Sucursal', fontSize: 10, bold: true, alignment: 'right', color: '#111' },
                    { text: `Conteo del ${fmtFechaLarga(new Date(conteo.created_at))} · Alcance: ${SCOPE_LABEL[conteo.scope_type] || conteo.scope_type}`, fontSize: 8, alignment: 'right', color: '#666' },
                    { text: `${faltantes.length} faltante(s) · ${sobrantes.length} sobrante(s)`, fontSize: 8, alignment: 'right', color: '#666' },
                    { text: `Ref. conteo: ${String(conteo.id).slice(0, 8).toUpperCase()}`, fontSize: 7.5, alignment: 'right', color: '#999' },
                ],
            },
        ],
    };
}

export async function printAjustesConteo(conteo, items) {
    const ajustes = items.filter(esAjuste);
    const faltantes = ajustes.filter((i) => i.diferencia < 0);
    const sobrantes = ajustes.filter((i) => i.diferencia > 0);

    const content = [ajusteHeaderBlock(conteo, faltantes, sobrantes)];

    const aviso = avisoParcialBlock(conteo);
    if (aviso) content.push(aviso);

    if (!ajustes.length) {
        content.push({
            margin: [0, 16, 0, 0],
            text: 'Este conteo no arrojó diferencias: no hay ajuste que aplicar.',
            fontSize: 10, bold: true, color: '#059669',
        });
    } else {
        const secFalt = buildAjusteSection('FALTANTES · ajuste de SALIDA', '#dc2626', '#fef2f2', faltantes, esSimple(conteo));
        const secSobr = buildAjusteSection('SOBRANTES · ajuste de ENTRADA', '#2563eb', '#eff6ff', sobrantes, esSimple(conteo));
        if (secFalt) content.push(...secFalt);
        if (secSobr) content.push(...secSobr);
    }

    const docDefinition = {
        pageSize: 'LETTER',
        // Nueve columnas de digitación no entran legibles en vertical.
        pageOrientation: 'landscape',
        pageMargins: PAGE_MARGINS,
        info: { title: `Ajuste de Inventario — ${conteo.branches?.name || ''}` },
        defaultStyle: { fontSize: 9 },
        content,
        footer: footerFirmas('Aplicado por', 'Fecha de aplicación'),
    };
    await downloadPdf(docDefinition, `Ajuste_${(conteo.branches?.name || 'sucursal').replace(/[^a-zA-Z0-9]/g, '_')}.pdf`);
}

// Mismo contenido en CSV: para filtrar, ordenar o cargar en lote si el ERP lo
// admite, sin volver a teclear lo que ya está medido.
export function exportAjustesConteo(conteo, items) {
    // Columnas y filas: núcleo (`csvDeAjustesConteo`), el mismo CSV del teléfono.
    const { headers, rows, nombre } = csvDeAjustesConteo(conteo, items);
    exportCsv(headers, rows, `${nombre}.csv`, 'conteo_inventario');
}

// items: filas de get_conteo_items_jsonb. soloDiferencias filtra antes de imprimir.
export async function printResultadosConteo(conteo, items, { soloDiferencias = false } = {}) {
    const filtered = soloDiferencias ? items.filter(esAjuste) : items;
    const simple = esSimple(conteo);
    const { normales, vencidos, partido } = partirPorArea(filtered);
    // Acá NO va salto de página: el reporte se lee, no se recorre. Partirlo en
    // dos hojas solo gastaría papel para separar lo que ya separa la banda.
    const tablas = partido
        ? [
            buildResultadosTable(normales, simple, 'ÁREA NORMAL'),
            { ...buildResultadosTable(vencidos, simple, 'ÁREA DE VENCIDOS'), margin: [0, 10, 0, 0] },
        ]
        : [buildResultadosTable(filtered, simple)];

    const docDefinition = {
        pageSize: 'LETTER',
        pageMargins: PAGE_MARGINS,
        info: { title: `Resultados de Conteo — ${conteo.branches?.name || ''}` },
        defaultStyle: { fontSize: 9 },
        content: [
            headerBlock(conteo, `Reporte de resultados${soloDiferencias ? ' (solo diferencias)' : ''}`),
            ...tablas,
            buildTotalesBlock(conteo, items),
            avisoParcialBlock(conteo),
        ].filter(Boolean),
        footer: footerFirmas('Contado por', 'Revisado por'),
    };
    await downloadPdf(docDefinition, `Conteo_${(conteo.branches?.name || 'sucursal').replace(/[^a-zA-Z0-9]/g, '_')}_Resultados.pdf`);
}

/** El reporte completo en planilla: todos los productos. */
export function exportReporteDeConteo(r) {
    const { headers, rows, nombre } = csvDeReporteDeConteo(r);
    exportCsv(headers, rows, `${nombre}.csv`, 'conteo_inventario');
}

/** El reporte completo en PDF: las diferencias con su motivo primero, lo que cuadró después. */
export async function printReporteDeConteo(r) {
    const { conDiferencia, iguales } = reporteEnOrden(r);
    const c = r.conteo;
    const conValor = c.faltante != null;
    // Un conteo hecho en la lista no tiene zonas: la columna saldría vacía.
    const conZona = (r.productos ?? []).some((p) => p.zonas);
    const linea = (p) => [p.presentacion, p.lote && p.lote !== 'GENERICO' ? `Lote ${p.lote}` : null, p.vence ? `Vence ${mesAnioTexto(p.vence)}` : null, p.vencidos ? 'Área de vencidos' : null].filter(Boolean).join(' · ');
    const titulo = (t) => ({ text: t, bold: true, fontSize: 11, margin: [0, 12, 0, 4], headlineLevel: 1 });
    const tabla = (filas, conMotivo) => ({
        table: {
            headerRows: 1, dontBreakRows: true,
            widths: ['*', ...(conZona ? [90] : []), 36, 32, 28, ...(conMotivo ? [...(conValor ? [46] : []), 130] : []), 90],
            body: [
                ['Producto', ...(conZona ? ['Zona'] : []), 'Sistema', 'Físico', 'Dif.', ...(conMotivo ? [...(conValor ? ['Valor'] : []), 'Motivo'] : []), 'Contó'].map((t) => ({ text: t, bold: true, fontSize: 8 })),
                ...filas.map((p) => [
                    { stack: [{ text: p.producto, bold: true }, { text: [linea(p), p.precios].filter(Boolean).join(' · '), fontSize: 7 }] },
                    ...(conZona ? [p.zonas || ''] : []), { text: num(p.existencia), alignment: 'right' }, { text: num(p.contado), alignment: 'right' }, { text: num(p.diferencia), alignment: 'right', bold: true },
                    ...(conMotivo ? [...(conValor ? [{ text: p.valor != null ? fmtMoney(p.valor) : '', alignment: 'right' }] : []), [p.motivo, p.motivo_nota].filter(Boolean).join('. ')] : []),
                    [p.conto, p.reconto ? `Recontó ${p.reconto}` : null].filter(Boolean).join('. '),
                ]),
            ],
        },
        layout: 'lightHorizontalLines', fontSize: 8,
    });
    await downloadPdf({
        pageSize: 'LETTER', pageOrientation: 'landscape', pageMargins: PAGE_MARGINS, info: { title: `Reporte de conteo ${c.sucursal}` }, defaultStyle: { fontSize: 9 },
        // Un título no se queda solo al pie de la hoja.
        pageBreakBefore: (n) => n.headlineLevel === 1 && n.startPosition.top > n.startPosition.pageInnerHeight - 30,
        content: [
            { text: 'Reporte del conteo', bold: true, fontSize: 15 }, { text: c.sucursal, fontSize: 11, margin: [0, 0, 0, 6] },
            ...firmasDelReporte(r).map(([k, v]) => ({ text: [{ text: `${k}: `, bold: true }, v] })),
            ...(c.nota ? [{ text: [{ text: 'Nota: ', bold: true }, c.nota] }] : []),
            ...(conValor ? [{ text: [{ text: 'Faltante: ', bold: true }, fmtMoney(c.faltante), { text: '   Sobrante: ', bold: true }, fmtMoney(c.sobrante)] }] : []),
            ...((r.zonas ?? []).length ? [titulo('Zonas'), ...r.zonas.map((z) => ({ text: [{ text: `${z.nombre}: `, bold: true }, z.personas || 'Sin personas'] }))] : []),
            titulo(`Con diferencia: ${conDiferencia.length}`), ...(conDiferencia.length ? [tabla(conDiferencia, true)] : []),
            titulo(`Cuadraron: ${iguales.length}`), ...(iguales.length ? [tabla(iguales, false)] : []),
        ],
        footer: footerFirmas('Contado por', 'Aprobado por'),
    }, `${csvDeReporteDeConteo(r).nombre}_Reporte.pdf`);
}
