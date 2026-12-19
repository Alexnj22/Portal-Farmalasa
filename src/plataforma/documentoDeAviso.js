/**
 * Lee un Word (.docx), un Excel (.xlsx) o un CSV en el navegador y arma su
 * vista legible (`utils/vistaDeDocumento.js`) para guardarla junto al original
 * (2026-12-19). Sin librerías: .docx y .xlsx son un zip de XML; el zip se abre
 * con `DecompressionStream` (del navegador) y el XML con `DOMParser`. Este
 * archivo se carga con `await import()` sólo al adjuntar un documento.
 *
 * Devuelve la vista, o null si el tipo no lleva vista (PDF y texto se leen del
 * original; .doc y .xls viejos se descargan).
 */
import { bloqueDeParrafo, bloquesDeParrafos, columnaDe, filasDeCsv, hojaRecortada } from '@nucleo/utils/vistaDeDocumento';

const u16 = (d, o) => d.getUint16(o, true);
const u32 = (d, o) => d.getUint32(o, true);

/** Las entradas de un zip: nombre → () => Promise<Uint8Array>. */
async function abrirZip(archivo) {
    const buf = await archivo.arrayBuffer();
    const d = new DataView(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
        if (u32(d, i) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('El archivo no se pudo abrir. ¿Está dañado?');
    const total = u16(d, eocd + 10);
    let p = u32(d, eocd + 16);
    const entradas = new Map();
    const dec = new TextDecoder();
    for (let n = 0; n < total; n++) {
        if (u32(d, p) !== 0x02014b50) break;
        const metodo = u16(d, p + 10);
        const tamComp = u32(d, p + 20);
        const largoNombre = u16(d, p + 28);
        const largoExtra = u16(d, p + 30);
        const largoComent = u16(d, p + 32);
        const local = u32(d, p + 42);
        const nombre = dec.decode(new Uint8Array(buf, p + 46, largoNombre));
        entradas.set(nombre, async () => {
            const ini = local + 30 + u16(d, local + 26) + u16(d, local + 28);
            const datos = new Uint8Array(buf, ini, tamComp);
            if (metodo === 0) return datos;
            const flujo = new Blob([datos]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
            return new Uint8Array(await new Response(flujo).arrayBuffer());
        });
        p += 46 + largoNombre + largoExtra + largoComent;
    }
    return entradas;
}

async function xmlDe(entradas, nombre) {
    const leer = entradas.get(nombre);
    if (!leer) return null;
    const texto = new TextDecoder().decode(await leer());
    return new DOMParser().parseFromString(texto, 'application/xml');
}

// Los XML de Office usan prefijos (w:, r:…): se busca por nombre local.
const hijos = (el, local) => [...(el?.children ?? [])].filter((c) => c.localName === local);
const hijo = (el, local) => hijos(el, local)[0] ?? null;
const atributo = (el, local) => {
    if (!el) return null;
    for (const a of el.attributes) if (a.localName === local) return a.value;
    return null;
};
const encendido = (el) => !!el && !['0', 'false', 'off'].includes(String(atributo(el, 'val') ?? 'true').toLowerCase());

function partesDelParrafo(p) {
    const partes = [];
    const recorrer = (el) => {
        for (const c of el.children) {
            if (c.localName === 'r') {
                const negrita = encendido(hijo(hijo(c, 'rPr'), 'b'));
                let texto = '';
                for (const x of c.children) {
                    if (x.localName === 't') texto += x.textContent;
                    else if (x.localName === 'tab') texto += '\t';
                    else if (x.localName === 'br' || x.localName === 'cr') texto += '\n';
                }
                if (texto) partes.push({ texto, negrita });
            } else if (['hyperlink', 'ins', 'smartTag', 'sdt', 'sdtContent', 'fldSimple'].includes(c.localName)) recorrer(c);
        }
    };
    recorrer(p);
    return partes;
}

async function vistaDeWord(archivo) {
    const zip = await abrirZip(archivo);
    const doc = await xmlDe(zip, 'word/document.xml');
    const cuerpo = doc && hijo(doc.documentElement, 'body');
    if (!cuerpo) throw new Error('El Word no se pudo leer.');
    const parrafos = [];
    const deP = (p) => {
        const pPr = hijo(p, 'pPr');
        return bloqueDeParrafo({ partes: partesDelParrafo(p), estilo: atributo(hijo(pPr, 'pStyle'), 'val') ?? '', enLista: !!hijo(pPr, 'numPr') });
    };
    for (const el of cuerpo.children) {
        if (el.localName === 'p') parrafos.push(deP(el));
        else if (el.localName === 'tbl') {
            // Una tabla del Word: cada fila como un renglón, las celdas separadas.
            for (const tr of hijos(el, 'tr')) {
                const celdas = hijos(tr, 'tc').map((tc) => hijos(tc, 'p').map((p) => partesDelParrafo(p).map((x) => x.texto).join('')).join(' ').trim());
                if (celdas.some(Boolean)) parrafos.push(bloqueDeParrafo({ partes: [{ texto: celdas.join('  ·  ') }] }));
            }
        }
    }
    const bloques = bloquesDeParrafos(parrafos);
    if (!bloques.length) throw new Error('El Word está vacío.');
    return { formato: 1, tipo: 'texto', bloques };
}

async function vistaDeExcel(archivo) {
    const zip = await abrirZip(archivo);
    const libro = await xmlDe(zip, 'xl/workbook.xml');
    const rels = await xmlDe(zip, 'xl/_rels/workbook.xml.rels');
    if (!libro) throw new Error('El Excel no se pudo leer.');
    const destinos = new Map([...(rels?.documentElement.children ?? [])].map((r) => [r.getAttribute('Id'), r.getAttribute('Target')]));
    const compartidas = [];
    const ss = await xmlDe(zip, 'xl/sharedStrings.xml');
    for (const si of hijos(ss?.documentElement, 'si')) {
        compartidas.push([...si.getElementsByTagNameNS('*', 't')].map((t) => t.textContent).join(''));
    }
    const hojas = [];
    for (const h of hijos(hijo(libro.documentElement, 'sheets'), 'sheet')) {
        const destino = destinos.get(atributo(h, 'id'));
        if (!destino) continue;
        const ruta = destino.startsWith('/') ? destino.slice(1) : `xl/${destino.replace(/^\.\//, '')}`;
        const hoja = await xmlDe(zip, ruta);
        const filas = [];
        for (const row of hijos(hijo(hoja?.documentElement, 'sheetData'), 'row')) {
            const i = Number(row.getAttribute('r') || filas.length + 1) - 1;
            const fila = [];
            for (const c of hijos(row, 'c')) {
                const tipo = c.getAttribute('t');
                const v = hijo(c, 'v')?.textContent ?? '';
                let valor = v;
                if (tipo === 's') valor = compartidas[Number(v)] ?? '';
                else if (tipo === 'inlineStr') valor = [...c.getElementsByTagNameNS('*', 't')].map((t) => t.textContent).join('');
                else if (tipo === 'b') valor = v === '1' ? 'Sí' : 'No';
                else if (v !== '' && !Number.isNaN(Number(v)) && tipo !== 'str') valor = Number(v);
                fila[columnaDe(c.getAttribute('r'))] = valor;
            }
            filas[i] = Array.from(fila, (x) => x ?? '');
        }
        hojas.push(hojaRecortada(h.getAttribute('name'), Array.from(filas, (f) => f ?? [])));
    }
    if (!hojas.some((h) => h.filas.length)) throw new Error('El Excel está vacío.');
    return { formato: 1, tipo: 'tabla', hojas: hojas.filter((h) => h.filas.length) };
}

/**
 * @param {File} archivo
 * @param {'docx'|'xlsx'|'csv'|string} ext
 * @returns {Promise<object|null>}
 */
export async function armarVistaDeDocumento(archivo, ext) {
    if (ext === 'docx') return vistaDeWord(archivo);
    if (ext === 'xlsx') return vistaDeExcel(archivo);
    if (ext === 'csv') {
        const hoja = hojaRecortada(archivo.name?.replace(/\.csv$/i, '') || 'Hoja', filasDeCsv(await archivo.text()));
        if (!hoja.filas.length) throw new Error('El archivo está vacío.');
        return { formato: 1, tipo: 'tabla', hojas: [hoja] };
    }
    return null;
}
