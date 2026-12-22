/**
 * Finiquitos leídos y confirmados (Personal → baja, Nómina → Aguinaldo).
 * La lectura, la tabla y las funciones son de Funciones (d3f46c583); los
 * nombres de abajo son los de su contrato.
 */
import { supabase } from '../supabaseClient';
import { aBase64Reducido } from '@plataforma/fotoParaLeer';

const MENSAJE = {
    INSUFFICIENT_PERMISSIONS: 'No tienes permiso para leer finiquitos.',
    PERMISSION_CHECK_FAILED: 'No se pudo comprobar tu permiso. Intenta de nuevo.',
    DOCUMENTO_NO_EXISTE: 'Ese documento ya no está en el expediente.',
    DOCUMENTO_NO_SE_PUDO_ABRIR: 'No se pudo abrir el documento.',
    DOCUMENTO_SIN_BAJA: 'Ese documento no es de una baja.',
    ARCHIVO_MUY_GRANDE: 'El archivo pasa de 8 MB. Toma la foto de nuevo o reduce el PDF.',
    NO_SE_PUDO_LEER: 'No se pudo leer el finiquito.',
    FORBIDDEN: 'No tienes permiso para confirmar finiquitos.',
    NO_ES_FINIQUITO: 'Ese documento no es un finiquito.',
};
const mensaje = (codigo, otro) => {
    const [clave, detalle] = String(codigo || '').split(':').map((s) => s.trim());
    if (clave === 'MONTO_INVALIDO') return `Hay un monto que no es válido${detalle ? ` (${detalle})` : ''}.`;
    if (clave === 'LISTA_INVALIDA') return `Revisa la lista de ${detalle === 'descuentos' ? 'descuentos' : 'otros ingresos'}.`;
    return MENSAJE[clave] || otro;
};

/**
 * Lee un finiquito: el ya subido (`documentoId`) o el archivo al subirlo
 * (`archivo`: `File` en el portal, la foto elegida en la app). No guarda nada.
 * @returns {Promise<{ leido: object, montoAcordado: number|null, cuadra: boolean|null }>}
 */
export async function leerFiniquito({ documentoId = null, archivo = null, montoAcordado = null }) {
    let body;
    if (documentoId) body = { documento_id: documentoId };
    else {
        const esPdf = (archivo?.type || archivo?.tipo) === 'application/pdf' || /\.pdf$/i.test(String(archivo?.name || archivo?.nombre || ''));
        body = { archivo: await aBase64Reducido(archivo), mime: esPdf ? 'application/pdf' : 'image/jpeg', monto_acordado: montoAcordado };
    }
    const { data, error } = await supabase.functions.invoke('leer-finiquito', { body });
    if (error) throw error;
    if (!data?.ok) throw new Error(mensaje(data?.error, 'No se pudo leer el finiquito.'));
    return { leido: data.leido ?? {}, montoAcordado: data.monto_acordado ?? null, cuadra: data.cuadra_con_acordado ?? null };
}

/**
 * Guarda lo que la persona confirmó. Confirmar otra vez el mismo documento lo
 * reemplaza (el anterior queda en el historial).
 * @returns {Promise<{ data: { id: string, aguinaldo: number|null, quincena25: number|null, total: number, monto_acordado: number|null, cuadra_con_acordado: boolean|null, reemplazo: boolean } | null, error: any }>}
 */
export async function confirmarFiniquito(documentoId, rubros, leido) {
    const { data, error } = /** @type {{ data: { id: string, aguinaldo: number|null, quincena25: number|null, total: number, monto_acordado: number|null, cuadra_con_acordado: boolean|null, reemplazo: boolean } | null, error: any }} */ (
        await supabase.rpc('confirmar_finiquito', { p_documento: documentoId, p_rubros: rubros, p_leido: leido }));
    if (error) return { data: null, error: new Error(mensaje(error.message, error.message || 'No se pudo confirmar.')) };
    return { data: data ?? null, error: null };
}

/**
 * Las bajas con finiquito subido y sin confirmar (quien ve el personal).
 * @returns {Promise<{ data: Array<{ employee_id: string, nombre_corto: string, fecha_baja: string, motivo_baja: string, monto_acordado: number|null, documentos: Array<{ id: string, nombre: string, url: string }> }>, error: any }>}
 */
export async function leerFiniquitosPorConfirmar() {
    const { data, error } = /** @type {{ data: Array<{ employee_id: string, nombre_corto: string, fecha_baja: string, motivo_baja: string, monto_acordado: number|null, documentos: Array<{ id: string, nombre: string, url: string }> }> | null, error: any }} */ (
        await supabase.rpc('finiquitos_por_confirmar'));
    if (error) return { data: [], error };
    return { data: Array.isArray(data) ? data : [], error: null };
}
