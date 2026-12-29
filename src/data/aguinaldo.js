/**
 * Boletas de aguinaldo firmadas (Nómina → Aguinaldo). El portal NO calcula el
 * aguinaldo: guarda la boleta firmada de cada empleado para mostrarla en una
 * inspección (decisión del usuario, 2026-12-18: «iria agregando una por una,
 * que detecte en el nombre para que lo asigne a ese empleado de un solo, y
 * guarda los datos»).
 *
 * La tabla, la lectura y el emparejador de nombres son de Funciones; los
 * nombres de abajo son los de su contrato.
 */
import { supabase } from '../supabaseClient';
import { subirArchivo } from '../utils/storageFiles';
import { aBase64Reducido } from '@plataforma/fotoParaLeer';
import { ordenarSucursales } from '../constants/erp';

// Lo que devuelve la base, dicho para quien sube la boleta.
const EXTENSIONES = new Set(['pdf', 'jpg', 'jpeg', 'png', 'webp']);

const MENSAJE = {
    INSUFFICIENT_PERMISSIONS: 'No tienes permiso para subir boletas de aguinaldo.',
    PERMISSION_CHECK_FAILED: 'No se pudo comprobar tu permiso. Intenta de nuevo.',
    ARCHIVO_MUY_GRANDE: 'El archivo pasa de 8 MB. Toma la foto de nuevo o reduce el PDF.',
    NO_SE_PUDO_LEER: 'No se pudo leer la boleta.',
    FALTAN_DATOS: 'Faltan datos de la boleta.',
    ARCHIVO_INVALIDO: 'El archivo no quedó en la carpeta de esa persona. Vuelve a subirlo.',
    EMPLEADO_NO_EXISTE: 'Esa persona ya no está en el personal.',
    CONCEPTO_INVALIDO: 'Ese pago no se reconoce.',
};

/**
 * Lee la boleta. Viaja reducida e INLINE: leer no sube nada, así un intento
 * descartado no deja basura en el almacenamiento.
 * En el portal `archivo` es un `File`; en la app, la foto elegida (`{ uri, tipo, nombre }`).
 * @param {any} archivo
 * `claro`: la base ya decidió que el primer candidato es ESA persona (por DUI,
 * o con 0.75 de parecido y 0.25 de ventaja). Si no, elige quien sube.
 * @returns {Promise<{ leido: object, claro: boolean, candidatos: Array<{ employee_id: string, nombre_corto: string, parecido: number, por: 'dui'|'nombre' }> }>}
 */
export async function leerBoletaAguinaldo(archivo, concepto = 'aguinaldo') {
    const esPdf = (archivo?.type || archivo?.tipo) === 'application/pdf' || /\.pdf$/i.test(String(archivo?.name || archivo?.nombre || ''));
    const mime = esPdf ? 'application/pdf' : 'image/jpeg';
    const { data, error } = await supabase.functions.invoke('leer-boleta-aguinaldo', {
        body: { archivo: await aBase64Reducido(archivo), mime, concepto },
    });
    if (error) throw error;
    if (!data?.ok) throw new Error(MENSAJE[data?.error] || 'No se pudo leer la boleta.');
    return { leido: data.leido ?? {}, claro: Boolean(data.claro), candidatos: data.candidatos ?? [] };
}

/**
 * Sube la boleta a la carpeta del empleado, junto a sus demás documentos (la
 * base rechaza un archivo fuera de la carpeta de ESA persona). Se sube DESPUÉS
 * de elegir a la persona.
 * Devuelve la URL formato-public (el identificador; nunca una firmada).
 * @param {string} employeeId
 * @param {number} anio
 * @param {any} archivo  `File` en el portal; en la app, `{ name, body, contentType }` de `leerComoArchivo`
 */
export async function subirBoletaAguinaldo(employeeId, anio, archivo, concepto = 'aguinaldo') {
    const tipo = archivo?.contentType || archivo?.type || '';
    const nombre = String(archivo?.name || '');
    // Sólo [a-z0-9-] en el nombre: con un espacio o una tilde la URL guardada
    // no coincide con la del almacenamiento y el jefe no puede abrir la boleta,
    // sin ningún error. El nombre original viaja aparte (`p_nombre_archivo`).
    // La base sólo acepta estas extensiones (`guardar_boleta_aguinaldo` → ARCHIVO_INVALIDO).
    const crudo = (tipo === 'application/pdf' ? 'pdf' : (nombre.includes('.') ? nombre.split('.').pop() : 'jpg')).toLowerCase();
    const ext = EXTENSIONES.has(crudo) ? crudo : 'jpg';
    const url = await subirArchivo('documents', `employees/${employeeId}/${concepto === 'quincena25' ? 'quincena25' : 'aguinaldo'}-${anio}-${employeeId}-${Date.now()}.${ext}`,
        archivo?.body ?? archivo, { contentType: tipo || undefined });
    if (!url) throw new Error('La subida no devolvió una URL.');
    return url;
}

/**
 * Guarda la boleta del año (y la deja en el expediente de la persona). Con
 * `reemplazar: false` y una boleta ya guardada NO escribe: devuelve
 * `{ ok: false, ya_tenia: true, actual }` y la pantalla pregunta. Lo
 * reemplazado no se borra: queda en el historial.
 * @returns {Promise<{ data: { ok: boolean, ya_tenia: boolean, actual?: object } | null, error: any }>}
 */
export async function guardarBoletaAguinaldo({ anio, employeeId, monto, fechaPago, desde, hasta, archivoUrl, reemplazar = false, leido = null, nombreArchivo = null, concepto = 'aguinaldo' }) {
    const { data, error } = /** @type {{ data: { ok: boolean, ya_tenia: boolean, actual?: object, error?: string } | null, error: any }} */ (
        await supabase.rpc('guardar_boleta_aguinaldo', {
        p_anio: anio, p_employee: employeeId, p_monto: monto, p_fecha_pago: fechaPago || null,
        p_desde: desde || null, p_hasta: hasta || null, p_archivo_url: archivoUrl, p_reemplazar: reemplazar,
        p_datos_leidos: leido, p_nombre_archivo: nombreArchivo, p_concepto: concepto,
    }));
    if (error) return { data: null, error };
    if (data && !data.ok && !data.ya_tenia) return { data: null, error: new Error(MENSAJE[data.error] || data.error || 'No se pudo guardar.') };
    return { data: data ?? null, error: null };
}

/**
 * Las boletas del año y quiénes están activos en planilla (para «N de M» y
 * la lista de quién falta). Un objeto JSON: no lo corta el techo de 1000.
 * Cada fila trae `nombre_corto`, `sucursal` y quién la subió. La base ya
 * recorta `filas` y `activos` a lo que puede ver quien llama (un jefe, su
 * sucursal): la pantalla NO filtra. Sin acceso, `sinAcceso: true` (42501).
 * @returns {Promise<{ data: { boletas: object[], activos: string[], puedeCargar: boolean, alcance: 'red'|'sucursal', branchId: any } | null, error: any, sinAcceso?: boolean }>}
 */
export async function leerBoletasAguinaldo(anio, concepto = 'aguinaldo') {
    const { data, error } = /** @type {{ data: { filas?: object[], activos?: any[], puede_cargar?: boolean, alcance?: 'red'|'sucursal', branch_id?: number|null } | null, error: any }} */ (
        await supabase.rpc('boletas_aguinaldo', { p_anio: anio, p_concepto: concepto }));
    if (error) return { data: null, error, sinAcceso: error.code === '42501' };
    return {
        data: {
            boletas: ordenarSucursales(data?.filas, (f) => f.branch_id), activos: (data?.activos ?? []).map(String),
            puedeCargar: data?.puede_cargar === true, alcance: data?.alcance ?? 'red', branchId: data?.branch_id ?? null,
        },
        error: null,
    };
}

/**
 * Lo que le toca a cada quien según la ley, calculado por la base
 * (`aguinaldo_esperado`): ingreso, antigüedad al corte, rango y sus días,
 * salario mensual y diario, y el monto. Mismo alcance que la lista de boletas
 * (un jefe, su sucursal). `salieron` son quienes ya cobraron el proporcional
 * en su liquidación. Un objeto JSON: no lo corta el techo de 1000.
 * @returns {Promise<{ data: { filas: object[], salieron: object[], salieronSinAguinaldo: object[], fuentes: object, extras: object, corte: string, ley: any, ve_salario: boolean } | null, error: any, sinAcceso?: boolean }>}
 */
export async function leerAguinaldoEsperado(anio) {
    const { data, error } = /** @type {{ data: { filas?: object[], salieron?: object[], salieron_sin_aguinaldo?: object[], fuentes?: object, extras?: any, corte?: string, ley?: any, ve_salario?: boolean } | null, error: any }} */ (
        await supabase.rpc('aguinaldo_esperado', { p_anio: anio }));
    if (error) return { data: null, error, sinAcceso: error.code === '42501' };
    return {
        data: {
            filas: ordenarSucursales(data?.filas, (f) => f.branch_id), salieron: data?.salieron ?? [], salieronSinAguinaldo: data?.salieron_sin_aguinaldo ?? [], fuentes: data?.fuentes ?? {},
            extras: data?.extras ?? null, corte: data?.corte ?? null, ley: data?.ley ?? null,
            ve_salario: data?.ve_salario === true,
        },
        error: null,
    };
}

/**
 * Quincena 25 (D. L. 499): lo que le toca a cada quien, calculado por la base
 * (`quincena25_esperado`). `anio` es el año del PAGO (enero); el corte es el 14
 * de enero de ese año. Misma forma y alcance que el aguinaldo. `salieron` sólo
 * cuenta bajas desde 2027 (antes no era obligatoria). Las boletas van por
 * `leerBoletasAguinaldo(anio, 'quincena25')`.
 * @returns {Promise<{ data: { filas: object[], salieron: object[], salieronSinQuincena25: object[], fuentes: object, corte: string, desde: string, ley: any, ve_salario: boolean } | null, error: any, sinAcceso?: boolean }>}
 */
export async function leerQuincena25Esperada(anio) {
    const { data, error } = /** @type {{ data: { filas?: object[], salieron?: object[], salieron_sin_quincena25?: object[], fuentes?: object, corte?: string, desde?: string, ley?: any, ve_salario?: boolean } | null, error: any }} */ (
        await supabase.rpc('quincena25_esperado', { p_anio: anio }));
    if (error) return { data: null, error, sinAcceso: error.code === '42501' };
    return {
        data: {
            filas: ordenarSucursales(data?.filas, (f) => f.branch_id), salieron: data?.salieron ?? [], salieronSinQuincena25: data?.salieron_sin_quincena25 ?? [],
            fuentes: data?.fuentes ?? {}, corte: data?.corte ?? null, desde: data?.desde ?? null, ley: data?.ley ?? null,
            ve_salario: data?.ve_salario === true,
        },
        error: null,
    };
}

/**
 * Si quien llama ve el aguinaldo y la Quincena 25 (es el mismo permiso), y si
 * puede cargar boletas. Sale de `aguinaldo_puede_ver_red()`, el mismo juez de
 * las funciones: desde el 2026-12-19 sólo Talento Humano, Supervisión y
 * Gerencia, y nunca «su sucursal». Con `ver: false` la pantalla no ofrece ni
 * Aguinaldo ni Quincena 25. Si no se pudo leer, `ver: false` y el error.
 * @returns {Promise<{ ver: boolean, cargar: boolean, error: any }>}
 */
export async function leerPermisoAguinaldo() {
    const { data, error } = /** @type {{ data: { ver?: boolean, cargar?: boolean } | null, error: any }} */ (
        await supabase.rpc('aguinaldo_puede_ver_red'));
    if (error) return { ver: false, cargar: false, error };
    return { ver: data?.ver === true, cargar: data?.cargar === true, error: null };
}
