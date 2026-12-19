/**
 * El contenido con formato de un aviso (2026-12-18, usuario: «negritas en
 * áreas, colores, fotos»). Se guarda como BLOQUES en `announcements.contenido`
 * —nunca HTML— y lo pintan el portal, la app y el marcador recorriendo los
 * bloques. La forma la define la base (CHECK `announcements_contenido_valido`):
 *
 *   [{ tipo: 'parrafo' | 'titulo', partes: PARTE[] },
 *    { tipo: 'lista', items: PARTE[][] },
 *    { tipo: 'imagen', ruta: '<employee_id>/<uuid>.<ext>', pie?: string },
 *    { tipo: 'documento', ruta, nombre, mime, tamano, clase, vista? }]   (2026-12-19)
 *   PARTE = { texto, negrita?: true, tono?: 'success'|'warning'|'danger'|'info'|'neutral' }
 *
 * Quien escribe no ve bloques: escribe texto con unas pocas marcas, las mismas
 * en el portal y en el teléfono, y ve el resultado al lado.
 *
 *   **negrita**        {rojo:texto con color}      {verde:**las dos**}
 *   # Un título        - un punto de una lista      [foto 1 | pie opcional]
 *   [documento 1]
 *
 * Un renglón en blanco separa párrafos. Las fotos se numeran en el orden en
 * que se subieron; la marca `[foto N]` dice dónde va cada una. Los documentos
 * (un memorándum, una circular…) igual, con `[documento N]`: se suben al
 * momento y su descripción (nombre, tipo, clase y la vista legible) vive en
 * la lista `documentos` del editor.
 */

/** La paleta es cerrada: los tonos del Badge, con su nombre para la persona. */
export const TONOS = [
    { key: 'danger', nombre: 'rojo' },
    { key: 'warning', nombre: 'amarillo' },
    { key: 'success', nombre: 'verde' },
    { key: 'info', nombre: 'azul' },
    { key: 'neutral', nombre: 'gris' },
];
const TONO_POR_NOMBRE = new Map(TONOS.map((t) => [t.nombre, t.key]));
const NOMBRE_POR_TONO = new Map(TONOS.map((t) => [t.key, t.nombre]));

/** Los topes de la base: pasarlos hace que el guardado falle. */
export const LIMITES = { bloques: 60, fotos: 6, documentos: 5, caracteresPorParte: 2000, itemsPorLista: 30 };

/**
 * Qué es el documento (lo elige quien lo adjunta). Es el rótulo que se ve
 * encima: «Memorándum · nombre del archivo». La clave la valida la base.
 */
export const CLASES_DE_DOCUMENTO = [
    { key: 'memorando', nombre: 'Memorándum' },
    { key: 'circular', nombre: 'Circular' },
    { key: 'reglamento', nombre: 'Reglamento' },
    { key: 'formulario', nombre: 'Formulario' },
    { key: 'otro', nombre: 'Documento' },
];
const NOMBRE_DE_CLASE = new Map(CLASES_DE_DOCUMENTO.map((c) => [c.key, c.nombre]));
export const nombreDeClase = (clase) => NOMBRE_DE_CLASE.get(clase) ?? 'Documento';

/** Lo que se puede adjuntar, por tipo: extensión, tipo MIME y cómo se lee. */
export const TIPOS_DE_DOCUMENTO = [
    { ext: 'pdf', mime: 'application/pdf', lee: 'pdf' },
    { ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', lee: 'vista' },
    { ext: 'doc', mime: 'application/msword', lee: 'descargar' },
    { ext: 'xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', lee: 'vista' },
    { ext: 'xls', mime: 'application/vnd.ms-excel', lee: 'descargar' },
    { ext: 'csv', mime: 'text/csv', lee: 'vista' },
    { ext: 'txt', mime: 'text/plain', lee: 'texto' },
];
export const TAMANO_MAXIMO_DOCUMENTO = 15 * 1024 * 1024;

/** El tipo de un archivo elegido, por su extensión (el navegador no siempre manda el MIME). */
export function tipoDeDocumento(nombre) {
    const ext = String(nombre ?? '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
    return TIPOS_DE_DOCUMENTO.find((t) => t.ext === ext) ?? null;
}

/** Cómo se lee un documento guardado: 'pdf' | 'vista' | 'texto' | 'descargar'. */
export function comoSeLee(doc) {
    const t = TIPOS_DE_DOCUMENTO.find((x) => x.mime === doc?.mime);
    if (!t) return 'descargar';
    if (t.lee === 'vista' && !doc.vista) return 'descargar';
    return t.lee;
}

/** «1.2 MB» / «340 KB». */
export function pesoLegible(bytes) {
    const n = Number(bytes) || 0;
    return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
}

const quitarVacias = (partes) => partes.filter((p) => p.texto !== '');

/** Junta partes vecinas con el mismo estilo (el texto escrito queda igual). */
function juntar(partes) {
    const out = [];
    for (const p of quitarVacias(partes)) {
        const prev = out[out.length - 1];
        if (prev && !!prev.negrita === !!p.negrita && prev.tono === p.tono) prev.texto += p.texto;
        else out.push({ ...p });
    }
    return out.map((p) => {
        const q = { texto: p.texto };
        if (p.negrita) q.negrita = true;
        if (p.tono) q.tono = p.tono;
        return q;
    });
}

/** `**x**` dentro de un tramo que ya puede tener tono. */
function negritas(texto, tono) {
    const partes = [];
    const re = /\*\*([^*]+?)\*\*/g;
    let i = 0;
    let m;
    while ((m = re.exec(texto))) {
        if (m.index > i) partes.push({ texto: texto.slice(i, m.index), tono });
        partes.push({ texto: m[1], negrita: true, tono });
        i = m.index + m[0].length;
    }
    if (i < texto.length) partes.push({ texto: texto.slice(i), tono });
    return partes;
}

/** Una línea (o párrafo) de texto con marcas → partes. Un `{color:` desconocido queda como texto. */
export function partesDe(texto) {
    // `**{verde:x}**` (negrita y después color sobre lo mismo, el orden en que lo
    // deja el editor) se lee igual que `{verde:**x**}`: sin esto salían los asteriscos.
    texto = texto.replace(/\*\*\{([a-záéíóú]+):([^{}*]*)\}\*\*/gi, '{$1:**$2**}');
    const partes = [];
    const re = /\{([a-záéíóú]+):([^{}]*)\}/gi;
    let i = 0;
    let m;
    while ((m = re.exec(texto))) {
        const tono = TONO_POR_NOMBRE.get(m[1].toLowerCase());
        if (!tono) continue;
        if (m.index > i) partes.push(...negritas(texto.slice(i, m.index)));
        partes.push(...negritas(m[2], tono));
        i = m.index + m[0].length;
    }
    if (i < texto.length) partes.push(...negritas(texto.slice(i)));
    return juntar(partes);
}

const FOTO = /^\[foto\s+(\d+)\s*(?:\|\s*(.*?))?\s*\]$/i;
const DOCUMENTO = /^\[documento\s+(\d+)\s*\]$/i;
// Sólo las claves que acepta la base (el CHECK rechaza cualquier otra).
const bloqueDeDocumento = (d) => {
    const b = { tipo: 'documento', ruta: d.ruta, nombre: d.nombre, mime: d.mime, tamano: Number(d.tamano) || 0, clase: d.clase || 'otro' };
    if (d.vista) b.vista = d.vista;
    return b;
};

/**
 * Texto con marcas → bloques.
 * @param {string} texto
 * @param {string[]} fotos  rutas en el orden en que se subieron (`[foto 1]` = fotos[0])
 * @param {object[]} documentos  `{ ruta, nombre, mime, tamano, clase, vista? }` en orden (`[documento 1]` = documentos[0])
 * @returns {object[]|null}  null si no queda nada
 */
export function bloquesDe(texto, fotos = [], documentos = []) {
    const bloques = [];
    let parrafo = [];
    let lista = null;
    const cerrarParrafo = () => {
        if (parrafo.length) {
            const partes = partesDe(parrafo.join('\n'));
            if (partes.length) bloques.push({ tipo: 'parrafo', partes });
        }
        parrafo = [];
    };
    const cerrarLista = () => { if (lista?.items.length) bloques.push(lista); lista = null; };

    for (const crudo of String(texto ?? '').replace(/\r\n?/g, '\n').split('\n')) {
        const linea = crudo.trimEnd();
        const foto = linea.trim().match(FOTO);
        if (foto) {
            cerrarParrafo(); cerrarLista();
            const ruta = fotos[Number(foto[1]) - 1];
            if (ruta) bloques.push(foto[2] ? { tipo: 'imagen', ruta, pie: foto[2] } : { tipo: 'imagen', ruta });
            continue;
        }
        const doc = linea.trim().match(DOCUMENTO);
        if (doc) {
            cerrarParrafo(); cerrarLista();
            const d = documentos[Number(doc[1]) - 1];
            if (d?.ruta) bloques.push(bloqueDeDocumento(d));
            continue;
        }
        if (/^#\s+/.test(linea)) {
            cerrarParrafo(); cerrarLista();
            const partes = partesDe(linea.replace(/^#\s+/, ''));
            if (partes.length) bloques.push({ tipo: 'titulo', partes });
            continue;
        }
        if (/^\s*[-•]\s+/.test(linea)) {
            cerrarParrafo();
            if (!lista) lista = { tipo: 'lista', items: [] };
            const partes = partesDe(linea.replace(/^\s*[-•]\s+/, ''));
            if (partes.length) lista.items.push(partes);
            continue;
        }
        if (!linea.trim()) { cerrarParrafo(); cerrarLista(); continue; }
        cerrarLista();
        parrafo.push(linea);
    }
    cerrarParrafo(); cerrarLista();
    return bloques.length ? bloques : null;
}

/** Partes → texto con marcas (para volver a editar un aviso guardado). */
function marcasDe(partes) {
    return (partes || []).map((p) => {
        let t = p.negrita ? `**${p.texto}**` : p.texto;
        const nombre = p.tono && NOMBRE_POR_TONO.get(p.tono);
        if (nombre) t = `{${nombre}:${t}}`;
        return t;
    }).join('');
}

/**
 * Bloques → texto con marcas y las listas de fotos y documentos, para el editor.
 * @returns {{ texto: string, fotos: string[], documentos: object[] }}
 */
export function textoDe(contenido) {
    const fotos = [];
    const documentos = [];
    const trozos = (contenido || []).map((b) => {
        if (b.tipo === 'titulo') return `# ${marcasDe(b.partes)}`;
        if (b.tipo === 'lista') return (b.items || []).map((it) => `- ${marcasDe(it)}`).join('\n');
        if (b.tipo === 'imagen') {
            fotos.push(b.ruta);
            return `[foto ${fotos.length}${b.pie ? ` | ${b.pie}` : ''}]`;
        }
        if (b.tipo === 'documento') {
            documentos.push(bloqueDeDocumento(b));
            return `[documento ${documentos.length}]`;
        }
        return marcasDe(b.partes);
    });
    return { texto: trozos.join('\n\n'), fotos, documentos };
}

/** El texto sin formato (para la notificación o una búsqueda). La base guarda el suyo en `message`. */
export function textoPlanoDe(contenido) {
    return (contenido || []).map((b) => {
        if (b.tipo === 'lista') return (b.items || []).map((it) => `• ${it.map((p) => p.texto).join('')}`).join('\n');
        if (b.tipo === 'imagen') return b.pie ? `[Foto: ${b.pie}]` : '[Foto]';
        if (b.tipo === 'documento') return `[${nombreDeClase(b.clase)}: ${b.nombre}]`;
        return (b.partes || []).map((p) => p.texto).join('');
    }).join('\n\n');
}

/**
 * Lo que la base va a rechazar, dicho antes de guardar.
 * @returns {string|null} el problema, o null si está bien
 */
export function problemaDe(contenido) {
    if (!contenido) return null;
    if (contenido.length > LIMITES.bloques) return `El aviso es muy largo: hasta ${LIMITES.bloques} párrafos, títulos, listas o fotos.`;
    if (contenido.filter((b) => b.tipo === 'imagen').length > LIMITES.fotos) return `Hasta ${LIMITES.fotos} fotos por aviso.`;
    if (contenido.filter((b) => b.tipo === 'documento').length > LIMITES.documentos) return `Hasta ${LIMITES.documentos} documentos por aviso.`;
    for (const b of contenido) {
        if (b.tipo === 'documento' || b.tipo === 'imagen') continue;
        if (b.tipo === 'lista' && b.items.length > LIMITES.itemsPorLista) return `Una lista puede tener hasta ${LIMITES.itemsPorLista} puntos.`;
        const partes = b.tipo === 'lista' ? b.items.flat() : (b.partes || []);
        if (partes.some((p) => p.texto.length > LIMITES.caracteresPorParte)) return `Un párrafo es muy largo: pártelo en dos.`;
    }
    return null;
}
