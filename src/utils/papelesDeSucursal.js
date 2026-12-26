// Los papeles de una sucursal al GUARDARLOS: qué fecha y qué número se leen de
// cada uno, y los documentos propios. Aparte de `expedienteDeSucursal.js` (que
// arma la lista) porque los modales y el guardado sólo necesitan esto (2026-12-26).

import { categoriaDeDocumento } from '../data/constants';

const texto = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());

// ── La fecha que trae el papel ──────────────────────────────────────────────
// Al subir un documento fijo del expediente, `updateBranch` lo manda a leer
// (`analyze-document`) y pone la fecha que el papel dice en el campo que le
// corresponde, igual que el expediente del empleado (2026-11-11). Hasta ese
// día sólo los documentos «Nuevo» se leían; los fijos había que teclearlos.
//
// `lee` es qué fecha del papel: el vencimiento, salvo la fumigación, que se
// lleva por la fecha en que se hizo (la de expedición del certificado). Los
// papeles sin fecha propia (inscripción del regente, carné y licencia de
// enfermería) no se mandan a leer: sería pagar una llamada para nada.

/**
 * Archivo de `settings.legal` → lo que se lee de él y dónde se guarda:
 *   - `campo`/`lee`: la fecha principal (el vencimiento; en la fumigación, la
 *     fecha en que se hizo);
 *   - `emision`: el campo de la fecha de expedición del papel (2026-11-11);
 *   - `numero`: el número propio del documento, y `que` le dice al modelo
 *     CUÁL buscar: un permiso trae varios números (2026-11-11).
 */
export const FECHA_DEL_ARCHIVO_LEGAL = {
    srsPermitFile: { campo: 'srsExpiration', lee: 'expDate', emision: 'srsPermitIssueDate',
        numero: { campo: 'srsPermit', que: 'El numero de resolucion o de licencia de funcionamiento del establecimiento' } },
    regentCredentialFile: { campo: 'regentCredentialExp', lee: 'expDate', emision: 'regentCredentialIssueDate',
        numero: { campo: 'regentJvpqf', que: 'El numero de inscripcion del quimico farmaceutico en la Junta de Vigilancia de la Profesion Quimico Farmaceutica (JVPQF)' } },
    farmacovigilanciaAuthFile: { campo: 'pharmacovigilanceExp', lee: 'expDate', emision: 'pharmacovigilanceIssueDate' },
    nursingServicePermitFile: { campo: 'nursingServicePermitExp', lee: 'expDate', emision: 'nursingServicePermitIssueDate',
        numero: { campo: 'nursingServicePermit', que: 'El numero del permiso o de la resolucion del area de inyecciones' } },
    municipalFile: { campo: 'municipalExpiration', lee: 'expDate', emision: 'municipalIssueDate',
        numero: { campo: 'municipalAccount', que: 'El numero de cuenta municipal del contribuyente' } },
    wasteFile: { campo: 'wasteExpiration', lee: 'expDate', emision: 'wasteIssueDate' },
    fumigationFile: { campo: 'lastFumigationDate', lee: 'issueDate' },
    controlledBooksFile: { campo: 'controlledBooksExp', lee: 'expDate', emision: 'controlledBooksIssueDate',
        numero: { campo: 'controlledBooksRes', que: 'El numero de la resolucion que autoriza los libros controlados' } },
    extinguisherFile: { campo: 'extinguisherExpiration', lee: 'expDate', emision: 'extinguisherIssueDate' },
};
/** Archivo de una fila de `legal.nursingRegents` → su campo de fecha. */
export const FECHA_DEL_ARCHIVO_DE_ENFERMERA = { anualidadFile: { campo: 'anualidadExp', lee: 'expDate', emision: 'anualidadIssueDate' } };
/** El contrato de arrendamiento: su fin, y su inicio como fecha de emisión. */
export const FECHA_DEL_CONTRATO = { campo: 'endDate', lee: 'expDate', emision: 'startDate' };

/**
 * Los campos que se leen de un papel según su entrada en los mapas de arriba:
 * cada uno con qué se lee (`lee`), lo que trae el formulario (`puesta`), lo que
 * había (`anterior`) y cómo se escribe en `destino`. `numeroBuscado` va al
 * modelo sólo si el papel tiene número propio.
 */
export function lecturaDelPapel(mapa, destino, base) {
    const b = base || {};
    const campo = (tipo, lee, nombre) => ({
        tipo, lee, campo: nombre, puesta: destino[nombre], anterior: b[nombre],
        aplicar: (v) => { destino[nombre] = v; },
    });
    const campos = [campo('fecha', mapa.lee, mapa.campo)];
    if (mapa.emision) campos.push(campo('emision', 'issueDate', mapa.emision));
    if (mapa.numero) campos.push(campo('numero', 'numeroDelDocumento', mapa.numero.campo));
    return { campos, numeroBuscado: mapa.numero?.que || null };
}

/** El número leído que se aplica, con la misma regla que la fecha. */
export function numeroLeidoQueSeAplica({ leida, puesta, anterior }) {
    const v = typeof leida === 'string' || typeof leida === 'number' ? String(leida).trim() : '';
    if (!v || v.length > 60 || !/[0-9]/.test(v) || /^(null|n\/a|ninguno)$/i.test(v)) return null;
    if ((texto(puesta) ?? null) !== (texto(anterior) ?? null)) return null;
    if (texto(puesta) === v) return null;
    return v;
}

/** ¿Es una fecha `AAAA-MM-DD` que existe en el calendario y es razonable? */
export function esFechaDelPapel(v) {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
    const [a, m, d] = v.split('-').map(Number);
    if (a < 2000 || a > 2100) return false;
    const f = new Date(Date.UTC(a, m - 1, d));
    return f.getUTCFullYear() === a && f.getUTCMonth() === m - 1 && f.getUTCDate() === d;
}

/**
 * La fecha leída del papel que se aplica, o null si no se toca nada.
 *
 * - `leida` es lo que devolvió la lectura; si no es una fecha válida, nada.
 * - Si quien guarda CAMBIÓ esa fecha en este mismo guardado (`puesta` distinta
 *   de `anterior`), manda lo que escribió: la persona tiene el papel en la mano.
 * - Si no la tocó, manda el papel — también cuando ya había una fecha: al
 *   subir la renovación, la fecha vieja es justamente la que hay que cambiar.
 *   Por eso no alcanza con «sólo si está vacía».
 */
export function fechaLeidaQueSeAplica({ leida, puesta, anterior }) {
    if (!esFechaDelPapel(leida)) return null;
    if ((texto(puesta) ?? null) !== (texto(anterior) ?? null)) return null;
    if (texto(puesta) === leida) return null;
    return leida;
}

// ── Documentos propios (los que la sala agrega a mano) ──────────────────────
// La misma forma que arma el portal (`addCustomDocument`/`editCustomDocument`
// en `UnifiedModal`) y la misma ruta en el bucket, para que un documento
// agregado desde la app y otro desde la oficina sean el mismo dato.

/** Dónde se guarda el archivo de un documento propio. */
export const rutaDelDocumentoPropio = (branchId, docId, ext, ahora = Date.now()) =>
    `branches/${branchId}/customDocs/${docId}_${ahora}.${ext}`;

/** El documento tal como se guarda en `settings.customDocs`. */
export function documentoPropio({ id, datos, url = null, aiSummary = null }) {
    return {
        id,
        title: String(datos.title || '').trim(),
        category: categoriaDeDocumento(datos.category),
        hasIssueDate: !!datos.hasIssueDate,
        issueDate: datos.hasIssueDate ? (datos.issueDate || null) : null,
        hasExpiration: !!datos.hasExpiration,
        expDate: datos.hasExpiration ? (datos.expDate || null) : null,
        url,
        aiSummary,
    };
}

/** Los ajustes con el documento agregado (o reemplazado, si ya existía su id). */
export function ajustesConDocumentoPropio(settings, doc) {
    const actuales = settings?.customDocs || [];
    const existe = actuales.some(d => d.id === doc.id);
    return { ...(settings || {}), customDocs: existe ? actuales.map(d => (d.id === doc.id ? doc : d)) : [...actuales, doc] };
}

/** Los ajustes sin ese documento propio. */
export const ajustesSinDocumentoPropio = (settings, docId) =>
    ({ ...(settings || {}), customDocs: (settings?.customDocs || []).filter(d => d.id !== docId) });

/**
 * Por qué no se puede guardar el documento propio, o null.
 *
 * `seLeeDelArchivo`: viene un archivo que se va a leer, así que una fecha vacía
 * todavía puede llenarse sola — se vuelve a preguntar sin la opción DESPUÉS de
 * leerlo. Sin esto la lectura nunca llenaba nada: el formulario exigía la fecha
 * antes de subir, y la lectura sólo llenaba la que estuviera vacía.
 */
export const problemaDelDocumentoPropio = (datos, { seLeeDelArchivo = false } = {}) => (!String(datos?.title || '').trim()
    ? 'El nombre del documento es obligatorio.'
    : datos.hasExpiration && !datos.expDate && !seLeeDelArchivo ? 'Falta la fecha de vencimiento.'
    : datos.hasIssueDate && !datos.issueDate && !seLeeDelArchivo ? 'Falta la fecha de emisión.'
    : null);
