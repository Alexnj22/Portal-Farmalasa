/**
 * La versión legible de un documento adjunto a un aviso (2026-12-19, usuario:
 * «si agrego un memorando, se ve… que se vea completo»). Se arma en el
 * navegador al subirlo y se guarda como JSON junto al original; el aviso la
 * pinta sin volver a leer el Word o el Excel. NUNCA HTML.
 *
 *   texto: { formato: 1, tipo: 'texto', bloques: [ …los bloques del aviso… ] }
 *   tabla: { formato: 1, tipo: 'tabla', hojas: [{ nombre, filas: [[celda…]…], recortada? }] }
 *
 * Aquí sólo lo que no necesita al navegador (y se prueba solo). Leer el zip y
 * el XML vive en `plataforma/documentoDeAviso.js`.
 */

/** Topes de la vista: lo que pasa se recorta y la hoja dice «primeras N filas». */
export const TOPES_DE_VISTA = { filas: 500, columnas: 40, bloques: 2000, caracteres: 4000 };

/** Una celda como texto: los números enteros sin «.0», lo vacío como ''. */
export function textoDeCelda(v) {
    if (v == null) return '';
    if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Math.round(v * 1e6) / 1e6);
    return String(v);
}

/** Quita filas vacías del final y columnas vacías de la derecha, y aplica los topes. */
export function hojaRecortada(nombre, filas) {
    const limpias = (filas || []).map((f) => (f || []).map(textoDeCelda));
    while (limpias.length && limpias[limpias.length - 1].every((c) => c.trim() === '')) limpias.pop();
    let ancho = 0;
    for (const f of limpias) {
        for (let i = f.length - 1; i >= 0; i--) if (f[i].trim() !== '') { ancho = Math.max(ancho, i + 1); break; }
    }
    ancho = Math.min(ancho, TOPES_DE_VISTA.columnas);
    const recortada = limpias.length > TOPES_DE_VISTA.filas;
    const salida = limpias.slice(0, TOPES_DE_VISTA.filas).map((f) => {
        const fila = f.slice(0, ancho).map((c) => c.slice(0, TOPES_DE_VISTA.caracteres));
        while (fila.length < ancho) fila.push('');
        return fila;
    });
    const hoja = { nombre: String(nombre || 'Hoja'), filas: salida };
    if (recortada) hoja.recortada = limpias.length;
    return hoja;
}

/** CSV → filas. Comillas dobles, `""` dentro de comillas, y `;` si es lo que separa. */
export function filasDeCsv(texto) {
    const t = String(texto ?? '').replace(/^\uFEFF/, '');
    const primera = t.split(/\r?\n/, 1)[0] ?? '';
    const sep = (primera.match(/;/g) || []).length > (primera.match(/,/g) || []).length ? ';' : ',';
    const filas = [];
    let fila = [];
    let celda = '';
    let comillas = false;
    for (let i = 0; i < t.length; i++) {
        const c = t[i];
        if (comillas) {
            if (c === '"' && t[i + 1] === '"') { celda += '"'; i++; } else if (c === '"') comillas = false;
            else celda += c;
        } else if (c === '"') comillas = true;
        else if (c === sep) { fila.push(celda); celda = ''; } else if (c === '\n' || c === '\r') {
            if (c === '\r' && t[i + 1] === '\n') i++;
            fila.push(celda); filas.push(fila); fila = []; celda = '';
        } else celda += c;
    }
    if (celda !== '' || fila.length) { fila.push(celda); filas.push(fila); }
    return filas;
}

/** «AB12» → índice de columna 27 (base 0). */
export function columnaDe(ref) {
    const letras = String(ref ?? '').match(/^[A-Z]+/i)?.[0]?.toUpperCase() ?? 'A';
    let n = 0;
    for (const l of letras) n = n * 26 + (l.charCodeAt(0) - 64);
    return n - 1;
}

/** Un párrafo leído del Word → bloque del aviso. `estilo` es el nombre del estilo del párrafo. */
export function bloqueDeParrafo({ partes, estilo = '', enLista = false }) {
    const juntas = [];
    for (const p of partes || []) {
        if (!p?.texto) continue;
        const prev = juntas[juntas.length - 1];
        if (prev && !!prev.negrita === !!p.negrita) prev.texto += p.texto;
        else juntas.push(p.negrita ? { texto: p.texto, negrita: true } : { texto: p.texto });
    }
    const limpias = juntas.map((p) => ({ ...p, texto: p.texto.slice(0, TOPES_DE_VISTA.caracteres) }));
    if (!limpias.some((p) => p.texto.trim())) return null;
    if (/^(heading|title|t[ií]tulo|encabezado)/i.test(estilo)) {
        return { tipo: 'titulo', partes: limpias.map(({ texto }) => ({ texto })) };
    }
    return { tipo: enLista ? 'item' : 'parrafo', partes: limpias };
}

/** Párrafos (con los ítems sueltos) → bloques: los ítems seguidos forman una lista. */
export function bloquesDeParrafos(parrafos) {
    const bloques = [];
    for (const b of parrafos) {
        if (!b) continue;
        if (b.tipo === 'item') {
            const prev = bloques[bloques.length - 1];
            if (prev?.tipo === 'lista') prev.items.push(b.partes);
            else bloques.push({ tipo: 'lista', items: [b.partes] });
        } else bloques.push(b);
        if (bloques.length >= TOPES_DE_VISTA.bloques) break;
    }
    return bloques;
}
