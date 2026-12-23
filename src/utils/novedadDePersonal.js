// Una acción de personal (novedad) sobre la ficha de alguien — traslado, cambio
// de cargo, ajuste salarial, vacaciones, incapacidad, permiso, apoyo temporal,
// cambio de código, inducción, baja, recontratación. Las REGLAS del formulario,
// escritas una vez para el portal (`FormNovedad.jsx`) y la app
// (`app/empleado/accion.js`). La escritura es la misma en los dos:
// `registerEmployeeEvent` / `editEmployeeEvent` del store.
import { EVENT_TYPES } from '../data/constants';
import { buscarCargo } from './roles';
import { primerProblemaDeBaja, respaldoDeBajaObligatorio } from './bajaLegal';
import { contratoConPlazo } from './contrato';
import { hoySV, fechaTexto } from './fecha';
import { asuetosDeSucursal } from './asuetos';

/**
 * ¿Se le puede registrar una prórroga? Sigue trabajando y su contrato tiene
 * plazo (Temporal o Servicios) con fecha de fin. A un indefinido no hay nada
 * que prorrogar, y a quien ya salió se lo recontrata.
 */
export const admiteProrroga = (empleado) => !!empleado
    && !['INACTIVO', 'LIQUIDADO'].includes(String(empleado.status || '').toUpperCase())
    && contratoConPlazo(empleado.contract_type)
    && !!empleado.contract_end_date;

/**
 * Las acciones que se ofrecen: los turnos van por Horarios y las sanciones por
 * su propio diálogo. La prórroga, sólo a quien tiene un contrato que prorrogar.
 */
export const opcionesDeNovedad = (empleado = null) => Object.keys(EVENT_TYPES)
    .filter((key) => key !== 'SHIFT_CHANGE')
    .filter((key) => !EVENT_TYPES[key].soloPorSancion)
    .filter((key) => key !== 'CONTRACT_EXTENSION' || admiteProrroga(empleado))
    .map((key) => ({ value: key, label: EVENT_TYPES[key].label }));

/** Qué es cada tipo, para decidir campos y validaciones. */
export function rasgosDeNovedad(type, formData = {}) {
    const esApoyo = type === 'SUPPORT';
    return {
        esCargo: type === 'PROMOTION',
        esSalario: type === 'SALARY',
        esBaja: type === 'TERMINATION',
        esVacacion: type === 'VACATION',
        esIncapacidad: type === 'DISABILITY',
        esCodigo: type === 'CODE_CHANGE',
        esPermiso: type === 'PERMIT',
        esProrroga: type === 'CONTRACT_EXTENSION',
        esApoyo,
        esTraslado: type === 'TRANSFER' || esApoyo || !!formData?.isTransferAndPromotion,
        // Rango continuo de días (inicio y fin).
        esRango: ['VACATION', 'DISABILITY', 'SUPPORT'].includes(type),
    };
}

/**
 * Si cambia de cargo o de sala hacia una plaza con tope ya llena: quiénes la ocupan.
 *
 * @param {{ type: string, formData?: any, empleado?: any, empleados?: any[], roles?: any[] }} args
 */
export function plazaOcupada({ type, formData = {}, empleado, empleados = [], roles = [] }) {
    const r = rasgosDeNovedad(type, formData);
    if (!r.esCargo && !r.esTraslado) return null;
    const sala = r.esTraslado ? formData.targetBranchId : (empleado?.branchId || empleado?.branch_id);
    const cargo = r.esCargo ? formData.newRole : empleado?.role;
    if (!cargo) return null;
    const config = buscarCargo(roles, cargo);
    if (!config || config.max_limit >= 99) return null;
    const ocupantes = empleados.filter((e) => {
        if (e.status !== 'ACTIVO') return false;
        if (e.role !== cargo) return false;
        if (String(e.id) === String(empleado?.id)) return false;
        if (config.scope === 'BRANCH') return String(e.branchId || e.branch_id) === String(sala);
        return true;
    });
    return ocupantes.length >= config.max_limit
        ? { role: cargo, limit: config.max_limit, scope: config.scope, occupants: ocupantes }
        : null;
}

/**
 * Los asuetos que cuentan para esta persona: los de la sucursal donde va a
 * estar. En un apoyo temporal es la de destino; en lo demás, la suya.
 * @param {{ formData?: any, empleado?: any, asuetos?: any[] }} args
 */
export const asuetosDeLaNovedad = ({ formData = {}, empleado, asuetos = [] }) => asuetosDeSucursal(asuetos,
    (formData.type === 'SUPPORT' && formData.targetBranchId) || (empleado?.branch_id ?? empleado?.branchId));

/** El asueto que cae ese día, si cae alguno (los recurrentes se comparan por mes y día). */
export function asuetoDelDia(fecha, asuetos = []) {
    if (!fecha) return null;
    const [, m, d] = fecha.split('-');
    const md = `${m}-${d}`;
    return asuetos.find((h) => (h.is_recurring ? String(h.holiday_date).endsWith(md) : h.holiday_date === fecha)) || null;
}

const masDias = (fecha, n) => {
    const d = new Date(`${fecha}T12:00:00`);
    d.setDate(d.getDate() + n);
    return d.toISOString().split('T')[0];
};

/**
 * El fin que la ley pone solo: vacaciones 15 días continuos, maternidad 112
 * (Art. 309). Para las demás, null (lo elige quien llena).
 */
export function finPorLey(type, fecha, tipoDeIncapacidad = null) {
    if (!fecha) return null;
    if (type === 'VACATION') return masDias(fecha, 14);
    if (type === 'DISABILITY' && tipoDeIncapacidad === 'MATERNIDAD') return masDias(fecha, 111);
    return null;
}

/** El fin de una incapacidad común a partir de cuántos días dio el médico. */
export const finPorDias = (fecha, dias) => (fecha && dias > 0 ? masDias(fecha, dias - 1) : null);

/** El día en que regresa: el siguiente al último de ausencia. */
export const diaDeRegreso = (fin) => (fin ? masDias(fin, 1) : null);

/** Cuántos días cubre el período, contando los dos extremos. */
export function diasDelPeriodo(inicio, fin) {
    if (!inicio || !fin) return 0;
    return Math.ceil((new Date(`${fin}T12:00:00`).getTime() - new Date(`${inicio}T12:00:00`).getTime()) / 86400000) + 1;
}

/** La advertencia de los días que dicta la ley, si el período no los respeta. */
export function avisoDeDiasDeLey(type, tipoDeIncapacidad, inicio, fin) {
    const n = diasDelPeriodo(inicio, fin);
    if (!fin) return null;
    if (type === 'VACATION' && n !== 15) return 'El código de trabajo dicta 15 días continuos.';
    if (type === 'DISABILITY' && tipoDeIncapacidad === 'MATERNIDAD' && n !== 112) return 'El Art. 309 dicta 112 días (16 semanas) para maternidad.';
    return null;
}

/** Cambios de ficha que pueden programarse: con fecha futura se aplican ese día a las 5:00 a.m. */
export const TIPOS_PROGRAMABLES = ['PROMOTION', 'TRANSFER', 'SALARY', 'CODE_CHANGE', 'TERMINATION'];

/** ¿Ya salió? La ficha guarda `INACTIVO`; la lista trae `effectiveStatus: 'Inactivo'`. */
export const estaDadoDeBaja = (empleado) =>
    String(empleado?.status || '').toUpperCase() === 'INACTIVO' || empleado?.effectiveStatus === 'Inactivo';

/** ¿Este archivo es obligatorio? (la boleta de la incapacidad, el contrato
 *  firmado de la prórroga y el respaldo de la baja; en el abandono no: lo firma
 *  el patrono después, ver `bajaLegal`). */
export const respaldoObligatorio = (type, formData = {}) =>
    type === 'DISABILITY' || type === 'CONTRACT_EXTENSION'
    || (type === 'TERMINATION' && respaldoDeBajaObligatorio(formData?.terminationReason));

/**
 * ¿Se puede guardar? `{ ok, motivo }` — `motivo` sólo cuando hay algo que
 * decirle a quien llena (los campos vacíos se ven solos).
 *
 * @param {{ formData?: any, empleado?: any, empleados?: any[], roles?: any[], asuetos?: any[] }} args
 */
export function validarNovedad({ formData = {}, empleado, empleados = [], roles = [], asuetos = [] }) {
    const type = formData.type;
    if (!type) return { ok: false, motivo: null };
    const r = rasgosDeNovedad(type, formData);
    const plaza = plazaOcupada({ type, formData, empleado, empleados, roles });
    if (plaza) return { ok: false, motivo: `Plaza Ocupada: Límite de ${plaza.role} alcanzado.` };
    if (r.esPermiso && !(formData.permissionDates || []).length) return { ok: false, motivo: null };
    if (!r.esPermiso && !formData.date) return { ok: false, motivo: null };
    const asueto = r.esVacacion ? asuetoDelDia(formData.date, asuetosDeLaNovedad({ formData, empleado, asuetos })) : null;
    if (asueto) return { ok: false, motivo: `No se puede iniciar vacaciones en asueto (${asueto.name}).` };
    if (r.esRango && !formData.endDate) return { ok: false, motivo: null };
    if (r.esTraslado && !formData.targetBranchId) return { ok: false, motivo: null };
    if (r.esCargo && !formData.newRole) return { ok: false, motivo: null };
    if (r.esSalario && !formData.newSalary) return { ok: false, motivo: null };
    if (r.esIncapacidad && (!formData.disabilityType || !formData.certificateNumber)) return { ok: false, motivo: null };
    // La maternidad lleva la fecha probable del parto (RIT Art. 60): de ella
    // sale la lactancia (Art. 61, `lactancia.js`). La real se anota después.
    if (r.esIncapacidad && formData.disabilityType === 'MATERNIDAD') {
        if (!formData.fechaPartoProbable) return { ok: false, motivo: 'Anota la fecha probable del parto.', campo: 'fechaPartoProbable' };
        if (formData.fechaPartoReal && formData.fechaPartoReal > hoySV()) return { ok: false, motivo: 'La fecha real del parto no puede ser futura.', campo: 'fechaPartoReal' };
    }
    // Una segunda baja sobre quien ya salió pisaba la fecha de salida y dejaba
    // dos «Liquidación/Renuncia» en el historial (2026-11-11). Para volver a
    // tenerlo, es una recontratación. Al CORREGIR la baja que ya tiene, sí pasa.
    if (r.esBaja && !formData._editingEventId && estaDadoDeBaja(empleado)) {
        return { ok: false, motivo: 'Esta persona ya está dada de baja. Para que vuelva, usa Recontratar.' };
    }
    // Lo que la ley pide según el motivo (hoja de renuncia, causal, ausencias,
    // fuero…): `problemaDeBaja` dice QUÉ falta (2026-11-11).
    if (r.esBaja) {
        // `campo`: a dónde lleva el clic en el aviso del pie (2026-11-14).
        const falta = primerProblemaDeBaja(formData, empleado);
        if (falta) return { ok: false, motivo: falta.problema, campo: falta.campo };
    }
    if (r.esProrroga) {
        if (!formData._editingEventId && !admiteProrroga(empleado)) {
            return { ok: false, motivo: 'Sólo se prorroga un contrato temporal o de servicios con fecha de fin.' };
        }
        // La fecha es la de la firma: una prórroga no se programa.
        if (formData.date > hoySV()) return { ok: false, motivo: 'La fecha de la firma no puede ser futura.' };
        if (!formData.newEndDate) return { ok: false, motivo: null };
        // Al corregir, el fin vigente ya es el de esta misma prórroga: lo
        // compara el store contra el que había antes de ella.
        const fin = String(empleado?.contract_end_date || '').slice(0, 10);
        if (!formData._editingEventId && fin && formData.newEndDate <= fin) {
            return { ok: false, motivo: `El nuevo fin tiene que ser después del ${fechaTexto(fin, { day: 'numeric', month: 'short', year: 'numeric' })}.`, campo: 'newEndDate' };
        }
    }
    if (r.esCodigo && !formData.newCode) return { ok: false, motivo: null };
    if (r.esCodigo && formData.hasConflict) return { ok: false, motivo: 'El código ya está en uso por otro empleado.' };
    // Se decía en silencio: el botón quedaba apagado sin explicar por qué, y
    // con todo lo demás lleno nadie adivinaba que faltaban las observaciones.
    if (!formData.note || !formData.note.trim()) return { ok: false, motivo: 'Escribe las observaciones o la justificación.', campo: 'note' };
    return { ok: true, motivo: null };
}

/** La antigüedad dicha en años y meses («2 años 3 meses»). */
export function antiguedad(fechaDeIngreso, ahora = Date.now()) {
    if (!fechaDeIngreso) return '—';
    const ms = ahora - new Date(fechaDeIngreso).getTime();
    const anios = Math.floor(ms / (1000 * 60 * 60 * 24 * 365.25));
    const meses = Math.floor((ms % (1000 * 60 * 60 * 24 * 365.25)) / (1000 * 60 * 60 * 24 * 30.44));
    if (anios > 0) return `${anios} año${anios !== 1 ? 's' : ''} ${meses > 0 ? `${meses} mes${meses !== 1 ? 'es' : ''}` : ''}`.trim();
    return `${meses} mes${meses !== 1 ? 'es' : ''}`;
}
