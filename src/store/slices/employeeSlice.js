import { supabase } from '../../supabaseClient';
import { safeJsonParse, CACHE_KEYS, persistEmployees, partirPorLlave } from '../utils';
import { getSignedFileUrl } from '../../utils/storageFiles';
import { OTRA_ESPECIALIDAD } from '../../utils/educationCatalogs';
import { isDependentAgeOnly, isDependentAgeInvalid, getDependentAge, MIN_DEPENDENT_AGE, MAX_DEPENDENT_AGE } from '../../utils/economicDependents';
import {
    codigoDeCarneLibre, duiDisponible,
    upsertEducationCatalogEntries, insertEmployee, updateEmployee as updateEmployeeRow, updateEmployeeReturning,
    guardarDatosProtegidos, ponerMarcaAsistencia, marcarPropietario,
    insertEmployeeEventRaw, insertEmployeeEventConId, fetchAttendanceSince, cuentaDeAcceso,
    insertAttendancePunch, deleteAttendancePunch, fetchAttendancePunchDetails, updateAttendancePunch,
} from '../../data/employees';
import { insertEmployeeBranches, deleteEmployeeBranches, updateEmployeeEventMetadata } from '../../data/system';
import { usuarioDesdeNombre } from '../../utils/nameUtils';
import { aplicarPendientes } from '../../data/documentosCompartidos';
// Un día a la vez: reescribir el roster entero pisa lo que otra sesión guardó
// en otro día de la misma semana.
import { guardarDiaDeHorario } from '../../data/schedules';
import { recalcularPorMarcas } from '../../data/recalculoDeHoras';
import { TERMINATION_REASONS, SIN_ASIGNAR } from '../../data/constants';
import { claveDeDia } from '../../utils/scheduleHelpers';
import * as almacen from '@plataforma/almacen';
import { emitir } from '@plataforma/eventos';
import { comprimirFotoDeEmpleado } from '@plataforma/imagenes';
import { hoySV, lunesDe } from '../../utils/fecha';
import { mensajeAmigable } from '../../utils/errorMessages';

// El motivo de un paso del alta que falló, legible para quien da de alta.
const mensajeDeFallo = (err) => mensajeAmigable(err, err?.message || 'sin motivo');

/* Lo que la lectura del DUI cambió en la ficha, en su propio asiento: dentro de
 * «Expediente modificado» no se distinguiría de cualquier otra edición, y es
 * justo el historial que se pidió. Va DESPUÉS de guardar —lo que no se guardó
 * no cambió— y no puede tumbar el guardado: la ficha ya está escrita. */
async function anotarCambiosDelDui(get, id, nombre, branchId, form) {
    // Sólo hay asiento si se leyó un DUI. La lectura (`duiLeido`, con el
    // catálogo de distritos y el de profesiones adentro) llega por `import()`:
    // viajaba en el ARRANQUE —4.4 kB gzip que bajaba todo el mundo tras cada
    // despliegue— para algo que sólo pasa al guardar una ficha leída de un DUI,
    // y el formulario que la lee ya la trae cargada (2026-10-24).
    if (!form?._cambiosDelDui?.length) return;
    try {
        const { asientoDeCambiosDelDui } = await import('../../utils/duiLeido');
        const asiento = asientoDeCambiosDelDui(form._cambiosDelDui, form);
        if (!asiento) return;
        await get().appendAuditLog('DATOS_DEL_DUI_ACTUALIZADOS', id, {
            timeline_title: `Datos del DUI actualizados: ${nombre}`,
            dimension: 'HR',
            branch_id: branchId,
            ...asiento,
        });
    } catch (err) {
        console.warn('anotarCambiosDelDui:', err?.message || err);
    }
}
import { revisarNup } from '../../utils/nupAfp';
import { contratoConPlazo } from '../../utils/contrato';
import { contratoVencido, diasSinContrato } from '../../utils/reingresoYRecontratacion';

// education_specialty/profession son selects de catálogo con fallback a
// texto libre ("Otra..."). El sentinel llega si se eligió "Otra" pero no se
// tecleó nada — se trata como vacío. Nunca se fuerza mayúscula aquí: el
// texto libre ya llega en mayúscula desde el modal (CatalogOtherInput), y
// los valores de catálogo deben conservar su capitalización original.
const normalizeCatalogValue = (val) => {
    if (!val || val === OTRA_ESPECIALIDAD) return null;
    return val.trim();
};

// additional_skills: array de {skill, institution, hours} — descarta filas
// completamente vacías (agregadas con "+" pero nunca llenadas).
const normalizeAdditionalSkills = (arr) => {
    if (!Array.isArray(arr)) return [];
    return arr
        .map(s => ({
            skill: normalizeCatalogValue(s?.skill),
            institution: normalizeCatalogValue(s?.institution),
            hours: s?.hours !== undefined && s?.hours !== null && s.hours !== '' ? parseFloat(s.hours) : null,
        }))
        .filter(s => s.skill || s.institution || s.hours != null);
};

// Registra el valor final en education_catalog_entries (upsert, ignora
// duplicados) para que quede disponible como opción real en el próximo
// registro — sin importar si ya existía o se acaba de escribir en "Otra...".
const upsertCatalogEntries = (rows) => {
    if (!rows.length) return;
    upsertEducationCatalogEntries(rows)
        .then(({ error }) => { if (error) console.warn('No se pudo registrar entrada de catálogo educativo:', error.message); });
};

// Maestría/Postgrado ya no es un education_level propio — es un complemento
// de UNIVERSITARIO (has_maestria/maestria_title), así que se registra aparte.
const registerCatalogEntry = (educationLevel, specialty, profession, maestriaTitle) => {
    const rows = [];
    if (specialty) {
        if (educationLevel === 'BACHILLERATO_TECNICO') rows.push({ category: 'BACHILLERATO_TECNICO_ESPECIALIDAD', value: specialty });
        else if (educationLevel === 'TECNICO_SUPERIOR') rows.push({ category: 'TECNICO_SUPERIOR_ESPECIALIDAD', value: specialty });
    }
    if (profession && educationLevel === 'UNIVERSITARIO') rows.push({ category: 'PROFESION_UNIVERSITARIA', value: profession });
    if (maestriaTitle) rows.push({ category: 'MAESTRIA_POSTGRADO', value: maestriaTitle });
    upsertCatalogEntries(rows);
};

// Un empleado puede tener varias enfermedades crónicas a la vez — lista libre,
// cada entrada es su propio valor de catálogo o texto libre ("Otra...").
const normalizeChronicConditions = (arr) => {
    if (!Array.isArray(arr)) return [];
    return arr.map(c => normalizeCatalogValue(c)).filter(Boolean);
};

// Enfermedad crónica / tipo de discapacidad son catálogos independientes de educación
// (misma tabla education_catalog_entries, categorías propias) — se registran aparte.
const registerMedicalCatalogEntries = (chronicConditions, disabilityType) => {
    const rows = [];
    for (const c of (chronicConditions || [])) rows.push({ category: 'ENFERMEDAD_CRONICA', value: c });
    if (disabilityType) rows.push({ category: 'TIPO_DISCAPACIDAD', value: disabilityType });
    upsertCatalogEntries(rows);
};

// Cada curso/habilidad adicional aporta hasta 2 entradas de catálogo:
// el curso/habilidad en sí y la institución que lo impartió.
const registerSkillCatalogEntries = (skills) => {
    if (!Array.isArray(skills)) return;
    const rows = [];
    for (const s of skills) {
        if (s?.skill) rows.push({ category: 'CURSO_HABILIDAD', value: s.skill });
        if (s?.institution) rows.push({ category: 'INSTITUCION_CAPACITACION', value: s.institution });
    }
    upsertCatalogEntries(rows);
};

// 🚨 COMPRESOR DE IMÁGENES NATIVO (Actualizado para mantener fondos transparentes)
// La foto se achica antes de subirla: `plataforma/imagenes.js` (antes estaba
// escrita acá, una de cuatro copias del mismo «abrir, escalar, dibujar»).
const compressImage = comprimirFotoDeEmpleado;

// Direcciones alternas: cada una es {department, municipality, address}
// completa (no solo texto libre) — se descartan las filas vacías (agregadas
// con el botón "+" pero nunca llenadas antes de guardar).
const normalizeExtraAddresses = (arr) => {
    if (!Array.isArray(arr)) return [];
    return arr
        .map(a => ({
            department: (a?.department || '').trim(),
            municipality: (a?.municipality || '').trim(),
            address: (a?.address || '').trim().toUpperCase(),
        }))
        .filter(a => a.department || a.municipality || a.address);
};

// Herramientas y materiales que entrega el patrono (Art. 23 nº10 CT):
// {descripcion, cantidad, estado}. El numeral pide las TRES cosas —cantidad,
// calidad y estado—, así que una fila con sólo el nombre no cumple; pero
// tampoco se bloquea el alta por eso: se guarda lo que haya y el banner de
// pendientes lo recuerda. Se descartan las filas agregadas con "+" y nunca
// llenadas.
const normalizeHerramientas = (arr) => {
    if (!Array.isArray(arr)) return [];
    return arr
        .map(h => ({
            descripcion: (h?.descripcion || '').trim().toUpperCase(),
            cantidad: (h?.cantidad === '' || h?.cantidad == null) ? null : Number(h.cantidad),
            estado: (h?.estado || '').trim(),
        }))
        .filter(h => h.descripcion || h.cantidad != null || h.estado)
        // Un `Number('abc')` es NaN y `JSON.stringify(NaN)` es `null`: la fila
        // llegaría a la base sin cantidad y sin que nadie se entere. Se
        // normaliza acá para que el jsonb guardado sea el que se ve.
        .map(h => ({ ...h, cantidad: Number.isFinite(h.cantidad) ? h.cantidad : null }));
};

// Contactos de emergencia, en plural.
//
// La lista guardada incluye al PRINCIPAL en la primera posición, y no sólo a
// los demás. Guardar sólo los extras dejaría la columna diciendo media verdad:
// quien la lea después —un aviso, una exportación— tendría que saber que le
// falta uno y de dónde sacarlo. Las columnas viejas se conservan porque son las
// que lee hoy el resto del portal; ésta es la lista completa.
const normalizeContactosEmergencia = (principal, extras) => {
    // Cada contacto puede tener VARIOS teléfonos. Se acepta la forma vieja
    // (`telefono` suelto) al leer para que una ficha guardada antes no aparezca
    // sin número, y se guarda siempre en la nueva: una sola forma en la base.
    const uno = (c) => {
        const tels = (Array.isArray(c?.telefonos) ? c.telefonos : [c?.telefono])
            .map(t => (t || '').trim()).filter(Boolean);
        return {
            nombre: (c?.nombre || '').trim().toUpperCase(),
            parentesco: (c?.parentesco || '').trim(),
            telefonos: tels,
        };
    };
    const lista = [];
    if (principal?.nombre || principal?.telefono) lista.push(uno(principal));
    for (const c of (Array.isArray(extras) ? extras : [])) {
        const n = uno(c);
        // Una fila agregada con «+» y nunca llenada no es un contacto.
        if (n.nombre || n.telefonos.length) lista.push(n);
    }
    return lista;
};

// Dependientes económicos: {name, birth_date, relationship, department,
// municipality, address} — descarta filas totalmente vacías.
const normalizeEconomicDependents = (arr) => {
    if (!Array.isArray(arr)) return [];
    return arr
        .map(d => ({
            name: (d?.name || '').trim().toUpperCase(),
            birth_date: d?.birth_date || null,
            age: getDependentAge(d),
            age_only: isDependentAgeOnly(d),
            relationship: (d?.relationship || '').trim(),
            department: (d?.department || '').trim(),
            municipality: (d?.municipality || '').trim(),
            address: (d?.address || '').trim().toUpperCase(),
        }))
        .filter(d => d.name || d.birth_date || d.age != null || d.relationship || d.department || d.municipality || d.address);
};

// DUI salvadoreño: formato 00000000-0 + dígito verificador (suma ponderada 9..2
// mod 10). Mismo algoritmo que isValidDUIAlgorithm en EmployeeFormModal — aquí
// BLOQUEA el guardado (el modal solo lo señala visualmente).
// El duplicado ya NO se busca en el padrón cargado. `dui` salió de
// `employees_safe` el 2026-08-24 —viajaba a cualquier sesión— y un padrón sin
// ese campo no encontraría jamás un choque: no fallaría al comprobar, guardaría,
// y el índice único `employees_dui_unique` tiraría un error crudo de Postgres en
// pantalla. Es exactamente lo que pasó con el código de carné, así que la
// pregunta la contesta el servidor por el mismo camino.
//
// El mensaje ya no dice de quién es el documento. No es una pérdida: decirlo le
// contaba a quien da de alta que esa persona está en la nómina, que es la misma
// razón por la que `carne_disponible` tampoco lo dice.
const validateDui = async (dui, excludeId = null) => {
    if (!dui) return;
    if (!/^\d{8}-\d$/.test(dui)) {
        throw new Error(`El DUI "${dui}" no tiene el formato correcto (00000000-0).`);
    }
    const digits = dui.replace(/\D/g, '').split('').map(Number);
    const verifier = digits.pop();
    const sum = digits.reduce((acc, d, i) => acc + d * (9 - i), 0);
    let calc = 10 - (sum % 10);
    if (calc === 10) calc = 0;
    if (calc !== verifier) {
        throw new Error(`El DUI "${dui}" no es válido (dígito verificador incorrecto).`);
    }
    // `null` es «no se pudo preguntar» y deja seguir: la red caída no puede
    // impedir dar de alta a alguien, y el índice único sigue siendo la última
    // palabra. Sólo un `false` explícito bloquea.
    if (await duiDisponible(dui, excludeId) === false) {
        throw new Error(`El DUI "${dui}" ya está registrado a nombre de otra persona.`);
    }
};

// Campos OPCIONALES con formato fijo: vacío es válido (queda pendiente y el
// banner "Información Pendiente" lo recuerda), pero si tienen contenido deben
// estar COMPLETOS — a medias no se guarda: o se completa, o se borra.
const validateOptionalFormats = (data, { esAlta = false } = {}) => {
    const digitsLen = (v) => String(v ?? '').replace(/\D/g, '').length;
    const checks = [
        ['phone', 8, 'El Teléfono'],
        ['emergency_contact_phone', 8, 'El Teléfono de Emergencia'],
        ['isss_number', 9, 'El Número ISSS'],
        // El NUP NO va acá: tiene dos largos válidos (9 si es el DUI, vigente
        // desde enero de 2023; 12 si es de antes) y exigir 12 rechazaba el
        // número que el formulario —`revisarNup`— acepta. Medido el 2026-10-14:
        // 7 fichas con NUP de 9 dígitos no se podían volver a guardar.
    ];
    for (const [field, len, label] of checks) {
        const val = data[field];
        if (val === undefined || val === null || String(val).trim() === '') continue;
        if (digitsLen(val) !== len) {
            throw new Error(
                `${label} está incompleto (debe tener ${len} dígitos). ` +
                `Complétalo, o bórralo para guardarlo como pendiente.`
            );
        }
    }

    if (data.afp_number !== undefined) {
        const nup = revisarNup(data.afp_number, data.dui);
        if (!nup.ok) throw new Error(`El NUP (AFP) no es válido: ${nup.motivo}`);
    }

    if (data.email && String(data.email).trim() !== '' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(data.email.trim())) {
        throw new Error('El Correo Electrónico no tiene un formato válido. Corrígelo, o bórralo para guardarlo como pendiente.');
    }

    // Numeración de El Salvador: 8 dígitos, celular inicia en 6/7, fijo en 2.
    const svPhoneChecks = [['phone', 'El Teléfono'], ['emergency_contact_phone', 'El Teléfono de Emergencia']];
    for (const [field, label] of svPhoneChecks) {
        const val = data[field];
        if (val === undefined || val === null || String(val).trim() === '') continue;
        const cleanDigits = digitsLen(val);
        if (cleanDigits === 8 && !/^[267]/.test(String(val).replace(/\D/g, ''))) {
            throw new Error(`${label} no es un número válido de El Salvador (debe iniciar en 2, 6 o 7).`);
        }
    }
    if (Array.isArray(data.extra_phones)) {
        for (const p of data.extra_phones) {
            if (!p || !String(p).trim()) continue;
            const cleanDigits = digitsLen(p);
            if (cleanDigits !== 8 || !/^[267]/.test(String(p).replace(/\D/g, ''))) {
                throw new Error('Uno de los teléfonos adicionales no es un número válido de El Salvador (8 dígitos, inicia en 2, 6 o 7).');
            }
        }
    }
    if (Array.isArray(data.emergency_contact_extra_phones)) {
        for (const p of data.emergency_contact_extra_phones) {
            if (!p || !String(p).trim()) continue;
            const cleanDigits = digitsLen(p);
            if (cleanDigits !== 8 || !/^[267]/.test(String(p).replace(/\D/g, ''))) {
                throw new Error('Uno de los teléfonos de emergencia adicionales no es un número válido de El Salvador (8 dígitos, inicia en 2, 6 o 7).');
            }
        }
    }

    // Dependientes económicos: se bloquea si la fecha de nacimiento es futura, o si se
    // eligió "solo edad" (sin fecha) y el valor no es un entero válido en rango humano
    // (sin rango de edad para la fecha exacta — a diferencia del empleado, un dependiente
    // puede ser un bebé o un adulto mayor).
    if (Array.isArray(data.economic_dependents)) {
        for (const dep of data.economic_dependents) {
            if (dep?.birth_date) {
                const bd = new Date(`${dep.birth_date}T00:00:00`);
                if (!isNaN(bd.getTime()) && bd > new Date()) {
                    throw new Error(`La Fecha de Nacimiento de "${dep.name || 'un dependiente'}" no puede ser futura.`);
                }
            } else if (isDependentAgeInvalid(dep)) {
                throw new Error(`La Edad de "${dep.name || 'un dependiente'}" debe ser un número entero entre ${MIN_DEPENDENT_AGE} y ${MAX_DEPENDENT_AGE}.`);
            }
        }
    }

    const namePattern = /^[A-Za-zÀ-ÖØ-öø-ÿÑñ'’\-\s.]+$/;
    const nameChecks = [['first_names', 'Los Nombres'], ['last_names', 'Los Apellidos']];
    for (const [field, label] of nameChecks) {
        const val = data[field];
        if (val === undefined || val === null || String(val).trim() === '') continue;
        const v = String(val).trim();
        if (v.length < 2 || !namePattern.test(v)) {
            throw new Error(`${label} solo pueden contener letras (mínimo 2 caracteres).`);
        }
    }

    // Fecha de nacimiento: ni futura ni una edad fuera de rango laboral real.
    if (data.birth_date) {
        const bd = new Date(`${data.birth_date}T00:00:00`);
        if (!isNaN(bd.getTime())) {
            const today = new Date();
            if (bd > today) throw new Error('La Fecha de Nacimiento no puede ser futura.');
            let age = today.getFullYear() - bd.getFullYear();
            const m = today.getMonth() - bd.getMonth();
            if (m < 0 || (m === 0 && today.getDate() < bd.getDate())) age--;
            if (age < 16 || age > 90) throw new Error('La Fecha de Nacimiento resulta en una edad no válida (debe estar entre 16 y 90 años).');
        }
    }

    // "¿Actualmente estudiando?" no es real si la fecha estimada de fin ya pasó.
    if (data.is_studying && data.study_start_date && data.study_duration_years) {
        const [y, m] = data.study_start_date.split('-').map(Number);
        const totalMonths = (m - 1) + Math.round(parseFloat(data.study_duration_years) * 12);
        const endDate = new Date(y + Math.floor(totalMonths / 12), ((totalMonths % 12) + 12) % 12, 1);
        if (endDate < new Date()) {
            throw new Error('La carrera marcada como "actualmente estudiando" ya debería haber finalizado según el inicio y la duración indicados. Revisa las fechas.');
        }
    }

    // Tener maestría implica que la licenciatura ya finalizó — no puede seguir
    // "actualmente estudiando" el Universitario al mismo tiempo.
    if (data.is_studying && data.has_maestria) {
        throw new Error('No puedes marcar "actualmente estudiando" en Universitario junto con "Tiene Maestría/Postgrado". Con maestría, la licenciatura ya terminó.');
    }

    if (data.maestria_is_studying && data.maestria_study_start_date && data.maestria_study_duration_years) {
        const [y, m] = data.maestria_study_start_date.split('-').map(Number);
        const totalMonths = (m - 1) + Math.round(parseFloat(data.maestria_study_duration_years) * 12);
        const endDate = new Date(y + Math.floor(totalMonths / 12), ((totalMonths % 12) + 12) % 12, 1);
        if (endDate < new Date()) {
            throw new Error('La maestría/postgrado marcada como "en curso" ya debería haber finalizado según el inicio y la duración indicados. Revisa las fechas.');
        }
    }

    if (data.base_salary !== undefined && data.base_salary !== null && String(data.base_salary).trim() !== '' && !(Number(data.base_salary) > 0)) {
        throw new Error('El Salario Base debe ser un número mayor a 0.');
    }

    if (data.weekly_contracted_hours !== undefined && data.weekly_contracted_hours !== null && String(data.weekly_contracted_hours).trim() !== '') {
        const hours = Number(data.weekly_contracted_hours);
        // Tope legal Art. 161 Código de Trabajo: jornada ordinaria semanal diurna = 44h.
        if (isNaN(hours) || hours < 1 || hours > 44) {
            throw new Error('Las Horas Semanales deben estar entre 1 y 44 (jornada ordinaria máxima según el Código de Trabajo).');
        }
    }

    if (data.contract_type === 'TEMPORAL' && data.contract_start_date && data.contract_end_date) {
        const start = new Date(`${data.contract_start_date}T00:00:00`);
        const end = new Date(`${data.contract_end_date}T00:00:00`);
        if (!isNaN(start.getTime()) && !isNaN(end.getTime()) && end <= start) {
            throw new Error('La Fecha Fin de Contrato debe ser posterior a la Fecha de Inicio de Contrato.');
        }
    }

    // Nota: la fecha de vencimiento de la Acreditación SRS ya no vive en
    // srs_accreditation_expiry — vive en el documento subido (employee_documents,
    // categoría SRS, opcional / autocompletada por IA), así que no se exige aquí.

    // Art. 23.2 Código de Trabajo: el DUI es obligatorio en el contrato escrito;
    // en El Salvador no se tramita antes de los 18 años, así que para menores se
    // acepta "cualquier documento fehaciente" en su lugar (partida de nacimiento,
    // carné de minoridad). Se exige en el ALTA, no en cada edición: al editar,
    // el formulario manda el DUI vacío de quien todavía no lo tiene cargado y
    // la regla de la pantalla es que lo vacío se guarda como pendiente.
    // Exigiéndolo siempre, a las 31 fichas de adultos sin DUI (medido el
    // 2026-10-14) no se les podía corregir ni el teléfono.
    if (esAlta && (data.dui !== undefined || data.alt_identity_document !== undefined)) {
        let isMinor = false;
        if (data.birth_date) {
            const bd = new Date(`${data.birth_date}T00:00:00`);
            if (!isNaN(bd.getTime())) {
                const today = new Date();
                let age = today.getFullYear() - bd.getFullYear();
                const m = today.getMonth() - bd.getMonth();
                if (m < 0 || (m === 0 && today.getDate() < bd.getDate())) age--;
                isMinor = age < 18;
            }
        }
        if (isMinor) {
            if (!String(data.alt_identity_document ?? '').trim()) {
                throw new Error('El empleado es menor de edad: falta el Documento de Identidad Alternativo (partida de nacimiento, carné de minoridad).');
            }
        } else if (!String(data.dui ?? '').trim()) {
            throw new Error('El DUI es obligatorio (Art. 23.2 Código de Trabajo).');
        }
    }

    // Art. 25/23.4: un contrato a plazo sin base legal + motivo documentados
    // queda sin respaldo escrito si se disputa la validez del plazo.
    if (data.contract_type === 'TEMPORAL') {
        if (!data.contract_temporal_legal_basis) {
            throw new Error('Falta la Base Legal del Plazo (Art. 25) para un contrato Temporal.');
        }
        if (!String(data.contract_temporal_reason ?? '').trim()) {
            throw new Error('Falta el Motivo Concreto del contrato Temporal.');
        }
    }
};

// Valida el límite de headcount (max_limit) del cargo antes de asignarlo.
// Lanza HEADCOUNT_LIMIT si la plaza ya está ocupada. Se usa en alta, edición,
// recontratación y acciones RRHH (PROMOTION/TRANSFER) para cerrar las vías
// laterales que antes solo validaban en UI.
export const assertHeadcountAvailable = (state, roleId, branchId, excludeEmployeeId = null) => {
    if (!roleId) return;
    const roleConfig = state.roles.find(r => String(r.id) === String(roleId));
    if (!roleConfig || roleConfig.max_limit >= 99) return;

    const occupants = state.employees.filter(e => {
        if (e.status !== 'ACTIVO') return false;
        if (excludeEmployeeId != null && String(e.id) === String(excludeEmployeeId)) return false;
        if (String(e.role_id) !== String(roleId)) return false;
        if (roleConfig.scope === 'BRANCH') {
            return String(e.branch_id ?? e.branchId) === String(branchId);
        }
        return true; // GLOBAL
    });

    if (occupants.length >= roleConfig.max_limit) {
        const names = occupants.map(o => o.name).join(', ');
        throw new Error(
            `HEADCOUNT_LIMIT: El cargo "${roleConfig.name}" ` +
            `ya tiene ${roleConfig.max_limit} ocupante(s): ${names}. ` +
            `No se puede asignar este cargo.`
        );
    }
};

// `fetchBoot` reemplaza el padrón entero, y cada ficha nueva llega con
// `attendance: []`. Si la lectura de marcas terminó ANTES (la vista la pide al
// montarse, con el padrón del caché, mientras el boot sigue en vuelo), el
// reemplazo las borraba y `attendanceLoaded` quedaba en true con 0 marcas:
// ninguna vista volvía a pedirlas. Medido en pruebas el 2026-11-24 en
// Auditoría de tiempos al recargar.
//
// Con marcas ya cargadas, cada ficha conserva las que tenía en memoria (que
// incluyen las que se agregaron o corrigieron después de leer) y, si no
// estaba en el padrón anterior, toma las de la última lectura.
export function conservarMarcas(nuevas, state) {
    if (!state?.attendanceLoaded) return nuevas;
    const previas = new Map((state.employees || []).map((e) => [String(e.id), e]));
    const cargadas = state.marcasCargadas || {};
    return nuevas.map((e) => {
        const k = String(e.id);
        const prev = previas.get(k);
        const marcas = prev ? prev.attendance : cargadas[k];
        return Array.isArray(marcas) ? { ...e, attendance: marcas } : e;
    });
}

export const createEmployeeSlice = (set, get) => ({
    employees: safeJsonParse(almacen.leer(CACHE_KEYS.EMPLOYEES), []) || [],
    attendanceLoaded: false,
    attendanceDias: 0,
    // Las marcas de la última lectura, por empleado. Las usa `fetchBoot` para
    // no perderlas al reemplazar el padrón (ver `conservarMarcas`).
    marcasCargadas: {},

    setEmployees: (updater) => set((state) => {
        const next = typeof updater === 'function' ? updater(state.employees) : updater;
        persistEmployees(next);
        return { employees: next };
    }),

    // 🚨 FUNCIÓN MAESTRA DE ARCHIVOS POR EMPLEADO
    uploadEmployeeFile: async (file, employeeId, folderPath = 'foto_perfil') => {
        if (!file || !employeeId) return null;
        try {
            const bucket = 'empleados'; 
            const fileExt = file.name.split(".").pop();
            const fileName = `${Date.now()}-${Math.random().toString(36).substring(2)}.${fileExt}`;
            
            const path = `${employeeId}/${folderPath}/${fileName}`;

            const { error } = await supabase.storage.from(bucket).upload(path, file, {
                cacheControl: '3600',
                upsert: true
            });
            
            if (error) throw error;

            const { data } = supabase.storage.from(bucket).getPublicUrl(path);
            return data.publicUrl;
        } catch (error) {
            console.error(`Error subiendo archivo al expediente:`, error.message);
            return null;
        }
    },

    // Sube los archivos nuevos (File en memoria, elegidos en la pestaña
    // Documentación) y conserva tal cual las entradas que ya tenían url (edición
    // sin cambios). Devuelve el array final listo para persistir en la columna
    // jsonb employee_documents — nunca incluye el File crudo.
    //
    // Tras subir, invoca el mismo edge function 'analyze-document' que ya usa
    // el expediente de sucursal (FormAddCustomDocument) para leer la fecha de
    // vencimiento directo de la imagen/PDF vía IA — solo rellena expiry_date si
    // el usuario no la tecleó a mano (misma regla: !docData.expDate). Best-effort:
    // si la IA falla, el documento se guarda igual, solo sin fecha detectada.
    /* ── Lo que este método CONSERVA de cada documento ──────────────────────
     *
     * Reconstruye cada entrada con una lista fija de claves, y eso significa que
     * cualquier campo que no esté nombrado acá **se pierde al guardar**, sin
     * error y sin rastro. Ya había pasado dos veces:
     *
     *   · `file_name` — se subía, se veía en el formulario, y al guardar
     *     desaparecía. Por eso un adjunto ya guardado abría con el título
     *     «Documento» y sin nombre que lo distinguiera de los otros cinco.
     *   · `historial` — las versiones anteriores de un documento que se
     *     reemplaza. Se armaban en el formulario y morían acá.
     *
     * Al agregar un campo a una entrada de documento hay que nombrarlo en LAS
     * DOS ramas de abajo (archivo nuevo y archivo ya subido).
     *
     * ── `hojas`: el reverso y las páginas que siguen ───────────────────────
     *
     * Una licencia y un carné de junta tienen DOS lados, y un currículum varias
     * páginas. La primera hoja sigue viviendo en `url` —así todo lo que ya lee
     * un documento (el aviso de vencimiento, el listado de personal, las
     * exportaciones) sigue funcionando sin enterarse— y las demás van en
     * `hojas`. No es una segunda representación del mismo dato: es la primera
     * hoja y el resto, que es como llega el papel. */
    /* `sinSubir` (opcional): se le agregan los rótulos de los documentos cuya
     * subida falló. Antes se descartaban con un `continue` y nadie se
     * enteraba de que el documento no quedó. */
    uploadEmployeeDocuments: async (employeeId, docs, sinSubir = null) => {
        if (!Array.isArray(docs) || docs.length === 0) return [];
        // Las hojas que ya están subidas. Una hoja sin `url` es un hueco que
        // alguien abrió y no llenó: no se guarda, para que el documento no
        // aparezca con una página en blanco.
        const hojasDe = (doc) => (Array.isArray(doc.hojas) ? doc.hojas : [])
            .filter(h => h?.url)
            .map(h => ({ url: h.url, file_name: h.file_name || '' }));
        const results = [];
        for (const doc of docs) {
            if (!doc?.category) continue;
            if (doc.file instanceof File) {
                const fileExt = doc.file.name.split('.').pop();
                const filePath = `employees/${employeeId}/${Date.now()}-${Math.random().toString(36).substring(2)}.${fileExt}`;
                const { error: uploadError } = await supabase.storage.from('documents').upload(filePath, doc.file);
                if (uploadError) {
                    console.error('uploadEmployeeDocuments:', uploadError.message);
                    sinSubir?.push(doc.title || doc.category);
                    continue;
                }
                const { data: publicUrlData } = supabase.storage.from('documents').getPublicUrl(filePath);

                let expiryDate = doc.expiry_date || null;
                let issueDate = null;
                try {
                    const { data: aiResponse, error: aiError } = await supabase.functions.invoke('analyze-document', {
                        body: { filePath, bucketName: 'documents' }
                    });
                    if (!aiError && aiResponse?.success && aiResponse.aiData) {
                        if (aiResponse.aiData.expDate && !expiryDate) expiryDate = aiResponse.aiData.expDate;
                        if (aiResponse.aiData.issueDate) issueDate = aiResponse.aiData.issueDate;
                    }
                } catch (aiErr) {
                    console.warn(`analyze-document falló para "${doc.category}":`, aiErr);
                }

                results.push({ category: doc.category, title: doc.title || doc.category, url: publicUrlData.publicUrl,
                    file_name: doc.file_name || doc.file.name || '',
                    historial: Array.isArray(doc.historial) ? doc.historial : [],
                    hojas: hojasDe(doc),
                    ...(doc.una_pieza ? { una_pieza: true } : {}),
                    expiry_date: expiryDate, issue_date: issueDate, uploaded_at: new Date().toISOString() });
            } else if (doc.url || hojasDe(doc).length) {
                /* `|| hojas.length`: un documento puede tener el reverso cargado
                 * y el frente todavía no. Sin esta rama se descartaba entero al
                 * guardar —sin error— y quien había subido el reverso lo perdía. */
                results.push({ category: doc.category, title: doc.title || doc.category, url: doc.url || null,
                    file_name: doc.file_name || '',
                    historial: Array.isArray(doc.historial) ? doc.historial : [],
                    hojas: hojasDe(doc),
                    ...(doc.una_pieza ? { una_pieza: true } : {}),
                    expiry_date: doc.expiry_date || null, issue_date: doc.issue_date || null, uploaded_at: doc.uploaded_at || new Date().toISOString() });
            }
        }
        return results;
    },

    uploadFileToStorage: async (file, bucket = 'documents', folder = '') => {
        if (!file) return null;
        try {
            const fileExt = file.name.split(".").pop();
            const fileName = `${Date.now()}-${Math.random().toString(36).substring(2)}.${fileExt}`;
            const path = folder ? `${String(folder).replace(/\/+$/, '')}/${fileName}` : fileName;
            // El «archivo de la app» (`{ name, body: ArrayBuffer, contentType }`)
            // sube sus bytes con su tipo; el `File` del navegador ya lo trae.
            const { error } = file.body
                ? await supabase.storage.from(bucket).upload(path, file.body, { contentType: file.contentType })
                : await supabase.storage.from(bucket).upload(path, file);
            if (error) throw error;
            const { data } = supabase.storage.from(bucket).getPublicUrl(path);
            return data.publicUrl;
        } catch (error) {
            console.error(`Error genérico de subida:`, error.message);
            return null;
        }
    },

    addEmployee: async (formData) => {
        try {
            const fNames = (formData.first_names || '').trim().toUpperCase();
            const lNames = (formData.last_names || '').trim().toUpperCase();

            // ── Enlazar con una ficha que ya existe ──────────────────────────
            //
            // El expediente se está rehaciendo desde cero, pero la gente NO es
            // nueva: cada persona ya tiene solicitudes, traslados, bolsas,
            // conteos y bitácoras colgando de su fila. Con `enlazar_con_id`,
            // esto NO crea una segunda ficha: escribe todo lo del formulario
            // SOBRE la que ya está.
            //
            // Por qué así y no creando la nueva y moviéndole el historial:
            // `employees.id` está referenciado por **129 columnas en ~70
            // tablas** (medido el 2026-08-26). Veinte son `ON DELETE CASCADE`
            // —entre ellas `approval_requests.employee_id`, o sea las
            // solicitudes— así que borrar la vieja BORRA el historial en vez de
            // conservarlo; otras quince son `RESTRICT` sobre tablas con filas y
            // harían fallar el borrado. Mover 129 columnas a mano es un
            // barrido donde la que se escapa no da error: queda huérfana o se
            // va en cascada, en silencio.
            //
            // Absorbiendo, el historial **no se mueve**: ya está donde tiene
            // que estar. Y el camino es uno que el portal ya recorre todos los
            // días —es exactamente un `UPDATE` de empleado, con su misma
            // policy, su mismo trigger de auditoría y sus mismas validaciones—,
            // no un camino nuevo que haya que probar.
            const absorbeA = formData.enlazar_con_id || null;
            const fichaAbsorbida = absorbeA
                ? get().employees.find(e => String(e.id) === String(absorbeA)) || null
                : null;
            if (absorbeA && !fichaAbsorbida) {
                throw new Error('La persona que quieres enlazar ya no está en la lista. Recarga la pantalla y vuelve a elegirla.');
            }
            // El formulario marca `_fichaCargada` cuando ya leyó el sueldo, la
            // cuenta, el ISSS y el código de esa ficha. Sin eso, lo que viaja
            // es un formulario en blanco con un código aleatorio, y escribirlo
            // ENCIMA de la persona le cambiaba la contraseña del portal y del
            // kiosco. La pantalla ya no deja guardar en ese estado; esto es la
            // segunda llave, por si alguien llega acá por otro camino.
            if (absorbeA && formData._fichaCargada !== undefined
                && String(formData._fichaCargada) !== String(absorbeA)) {
                throw new Error('Todavía no se leen los datos de la persona que enlazas. Espera un momento y vuelve a guardar.');
            }

            /* Lo que no salió bien DESPUÉS de crear la ficha. Antes cada paso
             * fallaba por su lado —a la consola, o lanzando a mitad del alta—
             * y la pantalla decía «guardado» o «no se pudo guardar», y ninguna
             * de las dos era cierta. Ahora se siguen haciendo todos los pasos y
             * se dice cuál quedó pendiente (2026-10-14). */
            const avisos = [];

            // ── Al enlazar, el usuario no es una columna: es la CREDENCIAL ──
            //
            // Esa persona ya entra al portal. Su cuenta de Auth se llama
            // `<usuario>@farmalasa.app`, así que escribir la columna a secas
            // deja la ficha diciendo una cosa y la puerta pidiendo otra: no
            // hay error, no falta ninguna fila, la persona simplemente no
            // entra. Y en el alta el usuario SE REESCRIBE SOLO con el nombre
            // (`handleChange` lo regenera mientras no haya `id`), así que
            // corregirle el apellido a la ficha que se está absorbiendo
            // alcanza para producirlo.
            //
            // Por eso, cuando cambia, lo mueve `renombrar-usuario-empleado`
            // —que cambia la columna y el correo juntos o no cambia ninguno— y
            // el `UPDATE` de acá deja el que ya tenía.
            //
            // Y si el formulario no trae usuario, se DERIVA acá (2026-10-22).
            // `handleChange` sólo lo genera al TECLEAR el nombre: cuando el
            // nombre entra por la lectura del DUI o por un borrador, el campo
            // queda vacío, el alta guarda la ficha sin usuario y no le crea
            // acceso al portal — sin error ni aviso. Al enlazar se queda el
            // usuario que la ficha ya tenía: es con el que esa persona entra.
            const usuarioAnterior = (fichaAbsorbida?.username || '').toLowerCase() || null;
            const usuarioPedido = (formData.username || '').trim().toLowerCase()
                || (absorbeA ? usuarioAnterior : usuarioDesdeNombre(fNames, lNames))
                || null;
            const renombraUsuario = !!absorbeA && !!usuarioPedido && usuarioPedido !== usuarioAnterior;

            // El código es la credencial del carné: SOLO números (regla de negocio,
            // también validada por trigger en BD) y único entre empleados.
            const cleanCode = String(formData.code ?? '').trim() || null;
            if (cleanCode) {
                if (!/^\d+$/.test(cleanCode)) {
                    throw new Error('El código de empleado debe contener solo números.');
                }
                // Lo contesta el SERVIDOR. Cruzarlo contra la lista cargada dejó
                // de ser fiable cuando `code` salió de `employees_safe`: quien
                // no ve Ventas no recibe el campo, y una lista sin códigos no
                // encuentra ningún choque — «no encontré» se ve igual que «no
                // hay», y dos personas con el mismo código son dos con la misma
                // contraseña del portal.
                // Al absorber, la ficha destino se excluye: si no, su PROPIO
                // código y su PROPIO DUI se leerían como choque contra sí
                // misma y ninguna persona podría enlazarse conservando los
                // suyos.
                if (await codigoDeCarneLibre(cleanCode, absorbeA) === false) {
                    throw new Error(`El código "${cleanCode}" ya está asignado a otra persona.`);
                }
            }

            await validateDui(formData.dui || null, absorbeA);
            validateOptionalFormats(formData, { esAlta: true });

            const dbPayload = {
                first_names: fNames,
                last_names: lNames,
                username: renombraUsuario ? usuarioAnterior : usuarioPedido,
                code: cleanCode,
                
                role_id: formData.role_id ? parseInt(formData.role_id, 10) : null,
                secondary_role_id: formData.secondary_role_id ? parseInt(formData.secondary_role_id, 10) : null,
                suplente_id: formData.suplente_id || null,
                branch_id: formData.branch_id ? parseInt(formData.branch_id, 10) : null,
                
                gender: formData.gender || null,
                blood_type: formData.blood_type || null,
                marital_status: formData.marital_status || null,
                birth_date: formData.birth_date || null,
                // Lo completa el lector del DUI (`aplicarDuiLeido`) y la pantalla
                // lo cuenta como «dato completado»; sin esta línea el alta lo
                // tiraba y sólo la edición lo guardaba.
                lugar_nacimiento: formData.lugar_nacimiento ? formData.lugar_nacimiento.trim().toUpperCase() : null,
                dui: formData.dui || null,
                alt_identity_document: formData.alt_identity_document || null,
                alt_identity_document_type: formData.alt_identity_document_type || null,
                // Art. 23 nº2 CT: el numeral pide «número, LUGAR Y FECHA DE
                // EXPEDICIÓN», no sólo el número.
                dui_lugar_expedicion: formData.dui_lugar_expedicion ? formData.dui_lugar_expedicion.trim().toUpperCase() : null,
                dui_fecha_expedicion: formData.dui_fecha_expedicion || null,
                // El lector del DUI ya sacaba el vencimiento y no había dónde
                // guardarlo: la columna existía, la ficha lo LEÍA, y el alta lo
                // dejaba caer. O sea que el dato se sacaba del documento y se
                // tiraba en el mismo paso, sin error y sin fila de menos.
                dui_fecha_vencimiento: formData.dui_fecha_vencimiento || null,
                nationality: formData.nationality || null,
                phone: formData.phone || null,
                address: formData.address ? formData.address.trim().toUpperCase() : null,

                department: formData.department || null,
                municipality: formData.municipality || null,
                // Tercer nivel territorial: los 262 distritos de la
                // reestructuración municipal de 2024. Mismo catálogo que la
                // ficha fiscal del cliente.
                distrito: formData.distrito || null,
                education_level: formData.education_level || null,
                profession: normalizeCatalogValue(formData.profession),
                education_grade_completed: formData.education_grade_completed || null,
                education_specialty: normalizeCatalogValue(formData.education_specialty),
                is_studying: !!formData.is_studying,
                study_start_date: formData.is_studying ? (formData.study_start_date || null) : null,
                study_duration_years: (formData.is_studying && formData.study_duration_years) ? parseFloat(formData.study_duration_years) : null,
                has_maestria: formData.education_level === 'UNIVERSITARIO' && !formData.is_studying && !!formData.has_maestria,
                maestria_title: (formData.education_level === 'UNIVERSITARIO' && !formData.is_studying && formData.has_maestria) ? normalizeCatalogValue(formData.maestria_title) : null,
                maestria_is_studying: formData.education_level === 'UNIVERSITARIO' && !formData.is_studying && !!formData.has_maestria && !!formData.maestria_is_studying,
                maestria_study_start_date: (formData.education_level === 'UNIVERSITARIO' && !formData.is_studying && formData.has_maestria && formData.maestria_is_studying) ? (formData.maestria_study_start_date || null) : null,
                maestria_study_duration_years: (formData.education_level === 'UNIVERSITARIO' && !formData.is_studying && formData.has_maestria && formData.maestria_is_studying && formData.maestria_study_duration_years) ? parseFloat(formData.maestria_study_duration_years) : null,
                additional_skills: normalizeAdditionalSkills(formData.additional_skills),
                extra_phones: Array.isArray(formData.extra_phones) ? formData.extra_phones.map(p => (p || '').trim()).filter(Boolean) : [],
                extra_emails: Array.isArray(formData.extra_emails) ? formData.extra_emails.map(e => (e || '').trim().toLowerCase()).filter(Boolean) : [],
                extra_addresses: normalizeExtraAddresses(formData.extra_addresses),

                email: formData.email || null,
                emergency_contact_name: formData.emergency_contact_name ? formData.emergency_contact_name.trim().toUpperCase() : null,
                emergency_contact_phone: formData.emergency_contact_phone || null,
                emergency_contact_relationship: formData.emergency_contact_relationship || null,
                emergency_contact_extra_phones: Array.isArray(formData.emergency_contact_extra_phones) ? formData.emergency_contact_extra_phones.map(p => (p || '').trim()).filter(Boolean) : [],
                emergency_contacts: normalizeContactosEmergencia(
                    { nombre: formData.emergency_contact_name, parentesco: formData.emergency_contact_relationship, telefono: formData.emergency_contact_phone },
                    formData.contactos_extra ?? (formData.emergency_contacts || []).slice(1)),
                economic_dependents: normalizeEconomicDependents(formData.economic_dependents),
                chronic_conditions: normalizeChronicConditions(formData.chronic_conditions),
                has_disability: !!formData.has_disability,
                disability_type: formData.has_disability ? normalizeCatalogValue(formData.disability_type) : null,
                disability_grade: formData.has_disability ? (formData.disability_grade || null) : null,
                // `!!` sobre TODO: con `has_disability` ausente, `undefined && …` da
                // `undefined`, el `insert([…])` lo manda como null y la columna
                // es NOT NULL — el alta entera rebotaba (2026-10-22).
                disability_has_certification: !!(formData.has_disability && formData.disability_has_certification),

                contract_type: formData.contract_type || 'INDEFINIDO',
                contract_start_date: formData.contract_start_date || null,
                // TEMPORAL y SERVICIOS los dos tienen plazo. La base legal y el
                // motivo, en cambio, son del Art. 25 —que es laboral— así que
                // sólo aplican al temporal.
                contract_end_date: (formData.contract_type === 'TEMPORAL' || formData.contract_type === 'SERVICIOS')
                    ? (formData.contract_end_date || null) : null,
                contrato_prorrogas: Array.isArray(formData.contrato_prorrogas)
                    ? formData.contrato_prorrogas.filter(p => p?.hasta).map(p => ({
                        desde: p.desde || null, hasta: p.hasta, motivo: (p.motivo || '').trim(), ...(p.firmada ? { firmada: p.firmada } : {}),
                      }))
                    : [],
                contract_temporal_legal_basis: formData.contract_type === 'TEMPORAL' ? (formData.contract_temporal_legal_basis || null) : null,
                contract_temporal_reason: formData.contract_type === 'TEMPORAL' ? (formData.contract_temporal_reason || null) : null,
                weekly_contracted_hours: formData.weekly_contracted_hours ? parseInt(formData.weekly_contracted_hours, 10) : 44,
                // Art. 23 nº13 CT: dónde y cuándo se FIRMÓ. No es el nº5
                // (`contract_start_date`, cuándo empieza a trabajar): se firma
                // un día y se empieza otro.
                contrato_lugar_celebracion: formData.contrato_lugar_celebracion ? formData.contrato_lugar_celebracion.trim().toUpperCase() : null,
                contrato_fecha_celebracion: formData.contrato_fecha_celebracion || null,
                // Art. 23 nº10 CT: «cantidad, calidad y estado» de lo que
                // entrega el patrono. Vacío es una lista vacía, no null — la
                // columna es NOT NULL y el CHECK exige que sea un array.
                herramientas_entregadas: normalizeHerramientas(formData.herramientas_entregadas),
                // Art. 23 nº9 desarmado en sus tres partes: la estipulación
                // (Art. 126, que decide el plazo del Art. 130), el medio y el
                // lugar. Ver `utils/contrato.js`.
                forma_estipulacion_salario: formData.forma_estipulacion_salario || null,
                medio_pago: formData.medio_pago || null,
                lugar_pago: formData.lugar_pago ? formData.lugar_pago.trim().toUpperCase() : null,
                // Art. 18: cuándo se remitió el tercer ejemplar. No aplica a
                // servicios profesionales — es un contrato civil.
                mtps_remitido_fecha: formData.mtps_remitido_fecha || null,
                isss_estado: formData.isss_estado || null,
                afp_estado: formData.afp_estado || null,
                base_salary: formData.base_salary ? parseFloat(formData.base_salary) : null,
                has_motorcycle: !!formData.has_motorcycle,
                has_car: !!formData.has_car,
                has_motorcycle_license: !!formData.has_motorcycle_license,
                has_car_license: !!formData.has_car_license,
                has_srs_accreditation: !!formData.has_srs_accreditation,
                srs_accreditation_expiry: formData.has_srs_accreditation ? (formData.srs_accreditation_expiry || null) : null,
                nursing_license_number: formData.nursing_license_number || null,
                // Las otras dos juntas. Médica y enfermería son del Consejo
                // Superior de Salud Pública; contaduría NO —es el CVPCPA— y por
                // eso son columnas separadas y no un «número de junta».
                medico_license_number: formData.medico_license_number || null,
                contador_license_number: formData.contador_license_number || null,
                // Acreditación de dependiente de farmacia (CSSP). Tiene trámite
                // de REacreditación: vence.
                tiene_acreditacion_dependiente: !!formData.tiene_acreditacion_dependiente,
                // Desde el 2026-08-28 el carné es DIGITAL: se guarda la dirección
                // de la ficha del Consejo, leída de su QR. Cadena vacía a `null`
                // —la columna tiene un CHECK de dominio y `''` no lo pasa—, y esa
                // es exactamente la diferencia entre «no tiene» y un error de
                // Postgres en la cara de quien guarda.
                carne_dependiente_url: formData.carne_dependiente_url?.trim() || null,
                carne_dependiente_vence: formData.carne_dependiente_url?.trim() ? (formData.carne_dependiente_vence || null) : null,
                pharmacist_license_number: formData.pharmacist_license_number || null,
                // Cuál sello tiene hoy cada junta: el provisional del egresado
                // o el definitivo del titulado. El NÚMERO vigente sigue en su
                // columna; acá va sólo cuál es, y el provisional que se
                // reemplazó — borrarlo sería perder con qué credencial se
                // trabajó durante la práctica.
                acreditaciones: formData.acreditaciones && typeof formData.acreditaciones === 'object'
                    ? formData.acreditaciones : {},
                hire_date: formData.hire_date || null,
                afp_number: formData.afp_number || null,
                isss_number: formData.isss_number || null,
                afp_institution: formData.afp_institution || null,
                bank_name: formData.bank_name || null,
                account_number: formData.account_number || null,
                account_type: formData.account_type || 'AHORRO',
                // Art. 23 nº9 CT: «forma, PERÍODO y lugar de pago». El banco y
                // la cuenta son la forma y el lugar; el período faltaba. Sin
                // valor por defecto: NULL es «no se pactó», y eso se ve.
                periodo_pago: formData.periodo_pago || null,
                
                // `kiosk_pin` NO viaja (2026-10-14): lo deriva del código el
                // trigger `derivar_kiosk_pin`. Mandarlo vacío al ENLAZAR era
                // peor que inútil: el trigger lee un NULL sobre un PIN que
                // existía como una BAJA y lo deja en NULL — la persona dejaba
                // de poder marcar sin que nada lo dijera.
                // La marca «todavía no tiene carné»: es lo que habilita
                // imprimirle uno de papel sin el permiso aparte.
                carne_pendiente: !!formData.carne_pendiente,
                status: 'ACTIVO',
            };

            // ── El practicante (2026-11-03) ────────────────────────────────
            // Misma ficha, mismo acceso al portal, pero `tipo_ficha` lo saca de
            // planilla, horarios y avisos de sala (todos preguntan
            // `= 'empleado'`); sí marca en el kiosco, para medir sus horas. No tiene contrato:
            // sin esto se guardaba «INDEFINIDO, 44 horas», que en una inspección
            // diría que es personal permanente.
            if (formData.tipo_ficha === 'practicante') {
                dbPayload.tipo_ficha = 'practicante';
                dbPayload.contract_type = null;
                dbPayload.weekly_contracted_hours = null;
            }

            // La foto se sube DESPUÉS (necesita el id de la fila), así que el
            // alta arranca con la columna en null y la llena en un segundo
            // paso. Al absorber eso sería un borrado: quien enlaza una ficha
            // sin adjuntar foto nueva no está pidiendo quitarle la que tenía,
            // y recuperar 46 fotos es un trabajo que nadie eligió. Si adjunta
            // una, el segundo paso la pisa igual.
            if (!absorbeA) dbPayload.photo_url = null;

            // Validar headcount del cargo seleccionado. Al absorber, la ficha
            // destino se excluye del conteo: esa persona YA ocupa la plaza, y
            // contarla otra vez haría que un cargo de un solo puesto rechace
            // enlazar justo a quien lo ocupa.
            assertHeadcountAvailable(get(), dbPayload.role_id, dbPayload.branch_id, absorbeA);

            // Las diez columnas con llave propia salen del payload: desde el
            // 2026-09-03 la sesión no las puede escribir y mandarlas acá haría
            // fallar el alta entera con `permission denied for column …`. Se
            // guardan enseguida, con la ficha ya creada, porque la RPC necesita
            // el id para resolver el alcance.
            const { dbPayload: filaPlana, protegido: protegidoCompleto } = partirPorLlave(dbPayload);

            /* Un dato protegido VACÍO no viaja (2026-10-14).
             *
             * En un alta nueva, vacío ya es lo que la columna tiene: mandarlo no
             * cambia nada, pero sí exige la llave de sueldos — y quien puede dar
             * de alta sin esa llave se topaba con FORBIDDEN con la ficha ya
             * creada. Al ENLAZAR era peor: un formulario que no alcanzó a leer
             * el sueldo, la cuenta o el ISSS de la persona los BORRABA. Vaciar
             * uno de esos datos a propósito se hace editando la ficha, no
             * rehaciendo el expediente. */
            const protegidoConValor = Object.fromEntries(Object.entries(protegidoCompleto || {})
                .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== ''));
            const protegido = Object.keys(protegidoConValor).length ? protegidoConValor : null;

            const { data: newEmp, error } = absorbeA
                ? await updateEmployeeReturning(absorbeA, filaPlana)
                : await insertEmployee(filaPlana);
            if (error) {
                console.error(absorbeA ? 'Supabase UPDATE error:' : 'Supabase INSERT error:', error.message, error.details, error.hint);
                throw error;
            }
            // La ficha ya existe. Si esto falla, se SIGUE —foto, documentos,
            // sucursales, acceso— y se avisa qué faltó. Antes lanzaba: la
            // pantalla decía «no se pudo guardar» sobre una ficha creada sin
            // foto, documentos ni acceso, y el reintento chocaba con su propio
            // DUI y su código.
            try {
                await guardarDatosProtegidos(newEmp.id, protegido);
            } catch (errProtegido) {
                console.error('guardarDatosProtegidos:', errProtegido);
                avisos.push(`No se guardaron el sueldo, la cuenta ni los documentos de identidad (${mensajeDeFallo(errProtegido)}). Complétalos editando sus datos.`);
            }
            registerCatalogEntry(dbPayload.education_level, dbPayload.education_specialty, dbPayload.profession, dbPayload.maestria_title);
            registerSkillCatalogEntries(dbPayload.additional_skills);
            registerMedicalCatalogEntries(dbPayload.chronic_conditions, dbPayload.disability_type);

            const uploadedFile = formData.file || formData.photo;
            if (uploadedFile && uploadedFile instanceof File) {
                // Comprimimos antes de subir
                const compressedPhoto = await compressImage(uploadedFile);
                const publicPhotoUrl = await get().uploadEmployeeFile(compressedPhoto, newEmp.id, 'foto_perfil');
                if (publicPhotoUrl) {
                    const { error: errFoto } = await updateEmployeeRow(newEmp.id, { photo_url: publicPhotoUrl });
                    if (errFoto) avisos.push(`No se guardó la foto (${mensajeDeFallo(errFoto)}).`);
                    else newEmp.photo_url = publicPhotoUrl;
                } else {
                    avisos.push('No se pudo subir la foto.');
                }
            }

            if (Array.isArray(formData.employee_documents) && formData.employee_documents.length > 0) {
                const sinSubir = [];
                const uploadedDocs = await get().uploadEmployeeDocuments(newEmp.id, formData.employee_documents, sinSubir);
                if (sinSubir.length) avisos.push(`No se pudo subir: ${sinSubir.join(', ')}.`);
                const { error: errDocs } = await updateEmployeeRow(newEmp.id, { employee_documents: uploadedDocs });
                // `updateEmployeeRow` no lanza: sin mirar el error, la copia en
                // memoria mostraba documentos que la base nunca recibió.
                if (errDocs) avisos.push(`No se guardaron los documentos (${mensajeDeFallo(errDocs)}).`);
                else newEmp.employee_documents = uploadedDocs;
            }

            /* ── Los documentos que estaban esperando a esta persona ────────
             *
             * Un acuse del Ministerio que nombraba a alguien sin ficha quedó
             * guardado por su NOMBRE. Ahora la ficha existe: se le pegan solos.
             *
             * Va acá y no en un trigger de INSERT a propósito: las tres líneas
             * de arriba vuelven a escribir `employee_documents` con la lista del
             * formulario, así que lo que hubiera puesto un trigger se perdería
             * en ese segundo paso — sin error y sin que nadie lo note.
             *
             * Y no puede tumbar el alta: la persona ya está creada. Es la
             * lección del PDF de bienvenida, que hacía decir «no se pudo guardar
             * la ficha» sobre un empleado que sí se había guardado. */
            const pegados = await aplicarPendientes(newEmp.id);
            if (pegados?.puestos?.length) {
                // La relectura es sólo para que la copia en memoria muestre lo
                // que la base ya escribió. Si falla, el documento ESTÁ puesto:
                // se avisa y se sigue, no se finge que no pasó nada.
                const { data: recargado, error: errRelectura } = await supabase
                    .from('employees_safe').select('employee_documents').eq('id', newEmp.id).maybeSingle();
                if (errRelectura) console.warn('documentos pendientes, relectura:', errRelectura.message);
                else if (recargado?.employee_documents) newEmp.employee_documents = recargado.employee_documents;
            }

            // Asignar sucursales adicionales si aplica (empleados externos).
            // Al absorber hay que BORRAR las que tenía: la ficha vieja puede
            // traer las suyas y un insert a secas las sumaría en vez de
            // reemplazarlas, dejando a la persona con acceso a salas que el
            // formulario ya no dice. Es el mismo orden que usa `updateEmployee`.
            const assignedBranches = Array.isArray(formData.assigned_branch_ids) ? formData.assigned_branch_ids.map(Number).filter(Boolean) : [];
            // Los dos devuelven `{ error }` y no lanzan: sin mirarlo, un borrado
            // que entraba seguido de una inserción que fallaba dejaba a la
            // persona sin acceso a sus salas y la pantalla decía «guardado».
            let sucursalesBorradas = true;
            if (absorbeA) {
                const { error: errBorrar } = await deleteEmployeeBranches(newEmp.id);
                if (errBorrar) {
                    sucursalesBorradas = false;
                    avisos.push(`No se actualizaron las sucursales que cubre (${mensajeDeFallo(errBorrar)}); quedaron las que tenía.`);
                }
            }
            if (sucursalesBorradas && assignedBranches.length > 0) {
                const { error: errSucursales } = await insertEmployeeBranches(
                    assignedBranches.map(branch_id => ({ employee_id: newEmp.id, branch_id }))
                );
                if (errSucursales) avisos.push(`No se guardaron las sucursales que cubre (${mensajeDeFallo(errSucursales)}). Asígnalas editando sus datos.`);
            }

            // ── El usuario nuevo se MUEVE, no se escribe ───────────────────
            //
            // Va acá —después del `UPDATE` y antes de la contraseña— porque
            // `set-employee-password` busca al empleado POR usuario: tiene que
            // encontrar el que ya quedó escrito en la ficha.
            //
            // Y si falla NO se lanza: la ficha ya está guardada, así que decir
            // «no se pudo guardar» sobre un expediente que sí se guardó manda a
            // rehacerlo. Queda el usuario de antes, que es justamente el que
            // sigue dejando entrar a esa persona; el aviso lo dice.
            let usuarioEfectivo = dbPayload.username;
            let avisoDeUsuario = null;
            if (renombraUsuario) {
                try {
                    const { data: ren, error: errRen } = await supabase.functions.invoke('renombrar-usuario-empleado', {
                        body: { employee_id: newEmp.id, username: usuarioPedido },
                    });
                    if (errRen) throw errRen;
                    if (ren?.ok) {
                        usuarioEfectivo = usuarioPedido;
                        newEmp.username = usuarioPedido;
                    } else {
                        avisoDeUsuario = ren?.details || ren?.error || 'No se pudo cambiar el usuario.';
                    }
                } catch (errRen) {
                    avisoDeUsuario = errRen?.message || 'No se pudo cambiar el usuario.';
                }
                if (avisoDeUsuario) console.warn('renombrar-usuario-empleado:', avisoDeUsuario);
            }

            // Crear usuario Auth automáticamente (no bloquea la creación si falla).
            // La edge function genera una temporal aleatoria y la devuelve — hay que
            // capturarla aquí para mostrársela al admin (antes se descartaba y el
            // primer login era imposible sin un reset manual).
            //
            // ── Al enlazar, `conservarLaSuya` ──────────────────────────────
            // El '1234' es el sentinel de «reseteala a una temporal», y sobre
            // una ficha que ya existe eso le cambia la contraseña a alguien que
            // hace meses eligió la suya: le pasó a una persona real el 28-ago,
            // sin un solo error a la vista. La bandera dice que este llamado
            // viene a asegurar que TENGA cuenta, no a repartir una nueva.
            //
            // Quién decide es la función y no esta pantalla: acá no se sabe si
            // esa cuenta existe ni si la contraseña la eligió la persona. Si
            // nunca la eligió —sigue con una temporal que ya nadie recuerda—
            // devuelve una nueva, que es lo que quien da de alta necesita para
            // entregarla.
            let tempPassword = null;
            let contrasenaConservada = false;
            const avisosAntesDelAcceso = avisos.length;
            if (usuarioEfectivo) {
                try {
                    const { data: authResult, error: authError } =
                        await supabase.functions.invoke('set-employee-password', {
                            body: { username: usuarioEfectivo, password: '1234', conservarLaSuya: !!absorbeA }
                        });
                    if (authError) {
                        console.warn('Auth creation error:', authError);
                        avisos.push(`No se pudo crear su acceso al portal (${mensajeDeFallo(authError)}). Dale una contraseña desde sus datos.`);
                    } else if (!authResult?.ok) {
                        console.warn('Auth creation failed:', authResult);
                        avisos.push(`No se pudo crear su acceso al portal (${authResult?.details || authResult?.error || 'sin motivo'}). Dale una contraseña desde sus datos.`);
                    } else {
                        tempPassword = authResult.tempPassword || null;
                        contrasenaConservada = authResult.conservada === true;
                    }
                } catch (authErr) {
                    console.warn('No se pudo crear usuario Auth:', authErr);
                    avisos.push(`No se pudo crear su acceso al portal (${mensajeDeFallo(authErr)}). Dale una contraseña desde sus datos.`);
                }
            }

            // El asiento dice cuál de las dos cosas pasó, y al enlazar deja
            // escrito CON QUÉ ficha — que es el único rastro de que ese
            // expediente tuvo otro nombre antes. La fila no se duplicó, así que
            // sin esta línea la absorción sería indistinguible de una edición.
            await get().appendAuditLog(absorbeA ? 'PERSONAL_ENLAZADO' : 'PERSONAL_ASIGNADO', newEmp.id, {
                timeline_title: absorbeA
                    ? `Datos enlazados: ${fichaAbsorbida.name} → ${newEmp.name}`
                    : `Nuevo Ingreso: ${newEmp.name}`,
                dimension: 'HR',
                branch_id: newEmp.branch_id,
                old_value: absorbeA ? `${fichaAbsorbida.name}${fichaAbsorbida.code ? ` · ${fichaAbsorbida.code}` : ''}` : undefined,
                new_value: absorbeA
                    ? 'Datos rehechos sobre la persona existente. Se conserva el historial.'
                    : 'Datos creados'
            });
            await anotarCambiosDelDui(get, newEmp.id, newEmp.name, newEmp.branch_id, formData);
            
            emitir('force-history-refresh');

            const roles = get().roles;
            const mainRoleName = roles.find(r => String(r.id) === String(newEmp.role_id))?.name || null;
            const secRoleName = roles.find(r => String(r.id) === String(newEmp.secondary_role_id))?.name || null;

            // Al absorber se parte de la entrada que ya estaba —no de
            // `dbPayload`— y por un motivo concreto: ese objeto lleva el código
            // de carné, el DUI, el sueldo y la cuenta bancaria, y esta lista se
            // persiste en `localStorage`. Volcarlo ahí devolvería al disco de
            // una computadora compartida exactamente lo que salió de
            // `employees_safe` el 2026-08-24. Se copian sólo los campos que esa
            // vista ya publica.
            const base = fichaAbsorbida || {};
            const appEmp = {
                ...base,
                ...newEmp,
                first_names: dbPayload.first_names,
                last_names: dbPayload.last_names,
                // `DEVUELVE` no trae el usuario, y al enlazar `base` traería el
                // de antes: la copia en memoria diría que esa persona entra con
                // un usuario que ya no es el suyo. `employees_safe` sí lo
                // publica, así que copiarlo no devuelve nada al disco que esa
                // lista no tuviera ya.
                username: usuarioEfectivo,
                branchId: newEmp.branch_id,
                hireDate: dbPayload.hire_date,
                birthDate: dbPayload.birth_date,
                photo: newEmp.photo_url ? await getSignedFileUrl(newEmp.photo_url, 43200) : null,
                role: mainRoleName,
                secondary_role: secRoleName,
                assigned_branch_ids: assignedBranches,
                attendance: base.attendance || [],
                history: base.history || [],
                documents: base.documents || []
            };

            set((state) => {
                // Absorber REEMPLAZA, no agrega: un append dejaría dos tarjetas
                // de la misma persona en pantalla hasta la próxima recarga, que
                // es justo el duplicado que esto viene a cerrar.
                const next = absorbeA
                    ? state.employees.map(e => String(e.id) === String(newEmp.id) ? appEmp : e)
                    : [...state.employees, appEmp];
                persistEmployees(next);
                return { employees: next };
            });
            return {
                id: appEmp.id, username: usuarioEfectivo, tempPassword,
                enlazadoCon: fichaAbsorbida?.name || null,
                contrasenaConservada, avisoDeUsuario, avisos,
                // Que el acceso no se creó tiene que cambiar lo que dice el
                // aviso principal: «entra con la contraseña que ya tenía» sería
                // falso para alguien que no tiene cuenta.
                accesoFallo: avisos.length > avisosAntesDelAcceso,
            };
        } catch (err) {
            console.error("Fallo al crear empleado:", err);
            throw err; // Re-lanzar el error original sin modificarlo
        }
    },

    updateEmployee: async (id, updatedData) => {
        try {
            const dbPayload = { ...updatedData };
            // «Sin dato» llega como '' desde la lista: se guarda NULL, no una cadena vacía.
            if (dbPayload.blood_type !== undefined) dbPayload.blood_type = dbPayload.blood_type || null;

            // Mismas reglas del código que en addEmployee: trim, único, y SOLO números.
            // Los códigos legacy no numéricos (SUPERADMIN, edwin, etc.) se toleran
            // mientras NO cambien — igual que el trigger de BD.
            if (dbPayload.code !== undefined) {
                dbPayload.code = String(dbPayload.code ?? '').trim() || null;
                if (dbPayload.code) {
                    const prevCode = (get().employees.find(e => String(e.id) === String(id))?.code || '').trim();
                    if (dbPayload.code !== prevCode && !/^\d+$/.test(dbPayload.code)) {
                        throw new Error('El código de empleado debe contener solo números.');
                    }
                    // Igual que en el alta: la unicidad la contesta el servidor.
                    if (await codigoDeCarneLibre(dbPayload.code, id) === false) {
                        throw new Error(`El código "${dbPayload.code}" ya está asignado a otra persona.`);
                    }
                }
            }

            if (dbPayload.dui !== undefined) {
                dbPayload.dui = String(dbPayload.dui ?? '').trim() || null;
                await validateDui(dbPayload.dui, id);
            }
            validateOptionalFormats(dbPayload);

            // branch_id: null/'' significa "quitar de la sucursal" (bolsa flotante) —
            // el mapeo anterior solo aceptaba valores truthy y el desasignar no se guardaba.
            if (updatedData.branch_id !== undefined || updatedData.branchId !== undefined) {
                const rawBranch = updatedData.branch_id !== undefined ? updatedData.branch_id : updatedData.branchId;
                dbPayload.branch_id = (rawBranch === null || rawBranch === '') ? null : parseInt(rawBranch, 10);
            }
            
            const uploadedFile = updatedData.file || updatedData.photo;
            if (uploadedFile instanceof File) {
                // Comprimimos antes de subir
                const compressedPhoto = await compressImage(uploadedFile);
                const subida = await get().uploadEmployeeFile(compressedPhoto, id, 'foto_perfil');
                // `uploadEmployeeFile` devuelve null cuando falla, y escribir ese
                // null borraba la foto que la persona ya tenía (auditoría
                // 2026-10-14). Se avisa y no se guarda nada.
                if (!subida) throw Object.assign(new Error('La foto no se pudo subir. No se guardó ningún cambio; intenta de nuevo.'), { userFacing: true });
                dbPayload.photo_url = subida;
            }

            if (updatedData.employee_documents !== undefined) {
                dbPayload.employee_documents = await get().uploadEmployeeDocuments(id, updatedData.employee_documents);
            }

            if (updatedData.role_id !== undefined) dbPayload.role_id = updatedData.role_id ? parseInt(updatedData.role_id, 10) : null;
            if (updatedData.secondary_role_id !== undefined) dbPayload.secondary_role_id = updatedData.secondary_role_id ? parseInt(updatedData.secondary_role_id, 10) : null;
            // Quitar el suplente llega como '' desde el select: '' no es un uuid y
            // rompería el insert, así que se guarda NULL («sin nadie elegido»).
            if (updatedData.suplente_id !== undefined) dbPayload.suplente_id = updatedData.suplente_id || null;
            
            // ── El usuario NO se guarda como una columna más ────────────────
            // Es la CREDENCIAL: la cuenta de Auth se llama
            // `<usuario>@farmalasa.app` (`set-employee-password` la crea así y
            // `loginWithUsername` entra por ahí). Escribir sólo la columna deja
            // la ficha diciendo una cosa y la puerta pidiendo otra, sin ningún
            // error a la vista — la persona simplemente no entra.
            //
            // Por eso sale del payload y lo hace `renombrar-usuario-empleado`,
            // que mueve la columna y la cuenta juntas o no mueve ninguna.
            let renombreDeUsuario = null;
            delete dbPayload.username;
            if (updatedData.username) {
                const nuevo = updatedData.username.trim().toLowerCase();
                const anterior = (get().employees.find(e => String(e.id) === String(id))?.username || '').toLowerCase();
                if (nuevo && nuevo !== anterior) renombreDeUsuario = { nuevo, anterior };
            }
            if (updatedData.first_names) dbPayload.first_names = updatedData.first_names.trim().toUpperCase();
            if (updatedData.last_names) dbPayload.last_names = updatedData.last_names.trim().toUpperCase();
            if (updatedData.address !== undefined) dbPayload.address = updatedData.address ? updatedData.address.trim().toUpperCase() : null;
            if (updatedData.profession !== undefined) dbPayload.profession = normalizeCatalogValue(updatedData.profession);
            if (updatedData.emergency_contact_name !== undefined) dbPayload.emergency_contact_name = updatedData.emergency_contact_name ? updatedData.emergency_contact_name.trim().toUpperCase() : null;
            if (updatedData.education_specialty !== undefined) dbPayload.education_specialty = normalizeCatalogValue(updatedData.education_specialty);
            if (updatedData.weekly_contracted_hours) dbPayload.weekly_contracted_hours = parseInt(updatedData.weekly_contracted_hours, 10);
            if (updatedData.base_salary) dbPayload.base_salary = parseFloat(updatedData.base_salary);
            if (updatedData.contract_start_date !== undefined) dbPayload.contract_start_date = updatedData.contract_start_date || null;
            if (updatedData.has_motorcycle !== undefined) dbPayload.has_motorcycle = !!updatedData.has_motorcycle;
            if (updatedData.has_car !== undefined) dbPayload.has_car = !!updatedData.has_car;
            if (updatedData.has_motorcycle_license !== undefined) dbPayload.has_motorcycle_license = !!updatedData.has_motorcycle_license;
            if (updatedData.has_car_license !== undefined) dbPayload.has_car_license = !!updatedData.has_car_license;
            if (updatedData.has_srs_accreditation !== undefined || updatedData.srs_accreditation_expiry !== undefined) {
                const hasSrs = !!updatedData.has_srs_accreditation;
                dbPayload.has_srs_accreditation = hasSrs;
                dbPayload.srs_accreditation_expiry = hasSrs ? (updatedData.srs_accreditation_expiry || null) : null;
            }

            if (updatedData.is_studying !== undefined) {
                dbPayload.is_studying = !!updatedData.is_studying;
                dbPayload.study_start_date = dbPayload.is_studying ? (updatedData.study_start_date || null) : null;
                dbPayload.study_duration_years = dbPayload.is_studying && updatedData.study_duration_years ? parseFloat(updatedData.study_duration_years) : null;
            } else if (updatedData.study_duration_years !== undefined) {
                dbPayload.study_duration_years = updatedData.study_duration_years ? parseFloat(updatedData.study_duration_years) : null;
            }
            // "¿Actualmente estudiando?" (Universitario) y Maestría son mutuamente excluyentes
            // (tener maestría implica licenciatura terminada, y seguir cursándola implica que la
            // maestría no aplica todavía) — is_studying manda si por algún camino llegan ambos true.
            if (updatedData.has_maestria !== undefined || updatedData.maestria_title !== undefined || updatedData.maestria_is_studying !== undefined) {
                const isUniversitario = (updatedData.education_level ?? dbPayload.education_level) === 'UNIVERSITARIO';
                const isStudying = updatedData.is_studying !== undefined ? !!updatedData.is_studying : !!dbPayload.is_studying;
                const hasMaestria = isUniversitario && !isStudying && !!updatedData.has_maestria;
                dbPayload.has_maestria = hasMaestria;
                dbPayload.maestria_title = hasMaestria ? normalizeCatalogValue(updatedData.maestria_title) : null;
                dbPayload.maestria_is_studying = hasMaestria && !!updatedData.maestria_is_studying;
                dbPayload.maestria_study_start_date = (hasMaestria && updatedData.maestria_is_studying) ? (updatedData.maestria_study_start_date || null) : null;
                dbPayload.maestria_study_duration_years = (hasMaestria && updatedData.maestria_is_studying && updatedData.maestria_study_duration_years) ? parseFloat(updatedData.maestria_study_duration_years) : null;
            }
            if (updatedData.additional_skills !== undefined) {
                dbPayload.additional_skills = normalizeAdditionalSkills(updatedData.additional_skills);
            }
            if (updatedData.extra_emails !== undefined) {
                dbPayload.extra_emails = Array.isArray(updatedData.extra_emails)
                    ? updatedData.extra_emails.map(e => (e || '').trim().toLowerCase()).filter(Boolean) : [];
            }
            if (updatedData.extra_phones !== undefined) {
                dbPayload.extra_phones = Array.isArray(updatedData.extra_phones) ? updatedData.extra_phones.map(p => (p || '').trim()).filter(Boolean) : [];
            }
            if (updatedData.extra_addresses !== undefined) {
                dbPayload.extra_addresses = normalizeExtraAddresses(updatedData.extra_addresses);
            }
            if (updatedData.emergency_contact_relationship !== undefined) dbPayload.emergency_contact_relationship = updatedData.emergency_contact_relationship || null;
            if (updatedData.emergency_contact_extra_phones !== undefined) {
                dbPayload.emergency_contact_extra_phones = Array.isArray(updatedData.emergency_contact_extra_phones) ? updatedData.emergency_contact_extra_phones.map(p => (p || '').trim()).filter(Boolean) : [];
            }
            if (updatedData.economic_dependents !== undefined) {
                dbPayload.economic_dependents = normalizeEconomicDependents(updatedData.economic_dependents);
            }
            if (updatedData.chronic_conditions !== undefined) dbPayload.chronic_conditions = normalizeChronicConditions(updatedData.chronic_conditions);
            if (updatedData.has_disability !== undefined || updatedData.disability_type !== undefined || updatedData.disability_grade !== undefined || updatedData.disability_has_certification !== undefined) {
                const hasDisability = !!updatedData.has_disability;
                dbPayload.has_disability = hasDisability;
                dbPayload.disability_type = hasDisability ? normalizeCatalogValue(updatedData.disability_type) : null;
                dbPayload.disability_grade = hasDisability ? (updatedData.disability_grade || null) : null;
                dbPayload.disability_has_certification = hasDisability && !!updatedData.disability_has_certification;
            }
            if (updatedData.afp_institution !== undefined) dbPayload.afp_institution = updatedData.afp_institution || null;
            if (updatedData.account_type !== undefined) dbPayload.account_type = updatedData.account_type || 'AHORRO';

            // Art. 23 CT — los cuatro que se agregaron el 2026-08-26. Se
            // normalizan acá igual que en el alta: si sólo se normalizara allá,
            // editar un expediente guardaría un formato distinto del que dejó
            // el alta y la misma columna tendría dos formas.
            if (updatedData.periodo_pago !== undefined) dbPayload.periodo_pago = updatedData.periodo_pago || null;
            if (updatedData.distrito !== undefined) dbPayload.distrito = updatedData.distrito || null;
            if (updatedData.forma_estipulacion_salario !== undefined) dbPayload.forma_estipulacion_salario = updatedData.forma_estipulacion_salario || null;
            if (updatedData.medio_pago !== undefined) dbPayload.medio_pago = updatedData.medio_pago || null;
            if (updatedData.lugar_pago !== undefined) dbPayload.lugar_pago = updatedData.lugar_pago ? updatedData.lugar_pago.trim().toUpperCase() : null;
            if (updatedData.mtps_remitido_fecha !== undefined) dbPayload.mtps_remitido_fecha = updatedData.mtps_remitido_fecha || null;
            if (updatedData.isss_estado !== undefined) dbPayload.isss_estado = updatedData.isss_estado || null;
            if (updatedData.afp_estado !== undefined) dbPayload.afp_estado = updatedData.afp_estado || null;
            if (updatedData.medico_license_number !== undefined) dbPayload.medico_license_number = updatedData.medico_license_number || null;
            if (updatedData.contador_license_number !== undefined) dbPayload.contador_license_number = updatedData.contador_license_number || null;
            if (updatedData.tiene_acreditacion_dependiente !== undefined) dbPayload.tiene_acreditacion_dependiente = !!updatedData.tiene_acreditacion_dependiente;
            if (updatedData.carne_dependiente_url !== undefined) dbPayload.carne_dependiente_url = updatedData.carne_dependiente_url?.trim() || null;
            // Sin carné no hay vencimiento: quitar el QR quita su fecha.
            if (updatedData.carne_dependiente_url !== undefined && !dbPayload.carne_dependiente_url) dbPayload.carne_dependiente_vence = null;
            else if (updatedData.carne_dependiente_vence !== undefined) dbPayload.carne_dependiente_vence = updatedData.carne_dependiente_vence || null;
            // Una ficha que vino sin este dato (copia guardada de antes de que la
            // vista lo publicara) abre el campo vacío: eso no es «borra la fecha».
            if (dbPayload.carne_dependiente_vence === null && dbPayload.carne_dependiente_url) {
                const antes = get().employees.find(e => String(e.id) === String(id));
                if (antes && antes.carne_dependiente_vence === undefined && antes.carne_dependiente_url === dbPayload.carne_dependiente_url) {
                    delete dbPayload.carne_dependiente_vence;
                }
            }
            if (updatedData.acreditaciones !== undefined) dbPayload.acreditaciones = updatedData.acreditaciones || {};
            if (updatedData.dui_lugar_expedicion !== undefined) dbPayload.dui_lugar_expedicion = updatedData.dui_lugar_expedicion ? updatedData.dui_lugar_expedicion.trim().toUpperCase() : null;
            if (updatedData.dui_fecha_expedicion !== undefined) dbPayload.dui_fecha_expedicion = updatedData.dui_fecha_expedicion || null;
            if (updatedData.dui_fecha_vencimiento !== undefined) dbPayload.dui_fecha_vencimiento = updatedData.dui_fecha_vencimiento || null;
            if (updatedData.contrato_lugar_celebracion !== undefined) dbPayload.contrato_lugar_celebracion = updatedData.contrato_lugar_celebracion ? updatedData.contrato_lugar_celebracion.trim().toUpperCase() : null;
            if (updatedData.contrato_fecha_celebracion !== undefined) dbPayload.contrato_fecha_celebracion = updatedData.contrato_fecha_celebracion || null;
            if (updatedData.herramientas_entregadas !== undefined) dbPayload.herramientas_entregadas = normalizeHerramientas(updatedData.herramientas_entregadas);
            
            if (updatedData.contrato_prorrogas !== undefined) {
                dbPayload.contrato_prorrogas = Array.isArray(updatedData.contrato_prorrogas)
                    ? updatedData.contrato_prorrogas.filter(p => p?.hasta).map(p => ({
                        desde: p.desde || null, hasta: p.hasta, motivo: (p.motivo || '').trim(), ...(p.firmada ? { firmada: p.firmada } : {}) }))
                    : [];
            }
            // Servicios profesionales también tiene plazo: sólo se limpia la
            // fecha de fin en los tipos que de verdad no la tienen.
            if (updatedData.contract_type && updatedData.contract_type !== 'TEMPORAL' && updatedData.contract_type !== 'SERVICIOS') {
                dbPayload.contract_end_date = null;
                dbPayload.contract_temporal_legal_basis = null;
                dbPayload.contract_temporal_reason = null;
            }

            delete dbPayload.id;
            // Sólo tiene sentido al dar de alta (lo lee `addEmployee`). Si
            // llegara acá sería una columna inexistente y PostgREST rechazaría
            // el UPDATE entero.
            // La lista se recompone SIEMPRE que se toque el contacto principal o
            // los extras: si sólo se recompusiera al tocar los extras, cambiarle
            // el teléfono al principal dejaría la lista con el número viejo y
            // nadie notaría la discrepancia.
            if (updatedData.contactos_extra !== undefined
                || updatedData.emergency_contact_name !== undefined
                || updatedData.emergency_contact_phone !== undefined
                || updatedData.emergency_contact_relationship !== undefined) {
                dbPayload.emergency_contacts = normalizeContactosEmergencia(
                    { nombre: updatedData.emergency_contact_name, parentesco: updatedData.emergency_contact_relationship, telefono: updatedData.emergency_contact_phone },
                    updatedData.contactos_extra ?? (updatedData.emergency_contacts || []).slice(1));
            }

            delete dbPayload.enlazar_con_id;
            // Sólo vive en el formulario: la columna es `emergency_contacts`.
            delete dbPayload.contactos_extra;
            delete dbPayload.branchId;
            delete dbPayload.photo;
            delete dbPayload.file;
            delete dbPayload.history;
            delete dbPayload.documents;
            delete dbPayload.attendance;
            delete dbPayload.role;
            delete dbPayload.main_role;
            delete dbPayload.secondary_role;
            delete dbPayload.sec_role;
            delete dbPayload.effectiveStatus;
            delete dbPayload.created_at;
            delete dbPayload.photoPreview;
            delete dbPayload.birthDate;
            delete dbPayload.hireDate;
            delete dbPayload.weeklySchedule;

            const newAssignedBranches = Array.isArray(dbPayload.assigned_branch_ids)
                ? dbPayload.assigned_branch_ids.map(Number).filter(Boolean)
                : null;
            delete dbPayload.assigned_branch_ids;

            // Validar headcount si se asigna un cargo (misma regla que en el alta)
            if (dbPayload.role_id) {
                const currentEmp = get().employees.find(e => String(e.id) === String(id));
                const targetBranch = dbPayload.branch_id !== undefined
                    ? dbPayload.branch_id
                    : (currentEmp?.branch_id ?? currentEmp?.branchId);
                assertHeadcountAvailable(get(), dbPayload.role_id, targetBranch, id);
            }

            // Va ANTES del resto del guardado: un renombre rechazado —el usuario
            // ya es de otra persona— no puede dejar media ficha escrita.
            if (renombreDeUsuario) {
                const { data: res, error: errRenombre } = await supabase.functions.invoke(
                    'renombrar-usuario-empleado',
                    { body: { employee_id: id, username: renombreDeUsuario.nuevo } },
                );
                if (errRenombre || !res?.ok) {
                    throw new Error(res?.details || res?.error || errRenombre?.message
                        || 'No se pudo cambiar el usuario de acceso. Los datos no se guardaron.');
                }
            }

            // Mismo reparto que en el alta: las diez con llave propia salen del
            // `update` y van por la RPC. Acá el orden es al revés —primero lo
            // protegido— porque `updateEmployeeReturning` usa `.single()` y su
            // resultado es lo que refresca la pantalla: si la parte protegida
            // fuera a fallar, conviene que falle ANTES de que el store se
            // actualice y muestre una ficha que la base no tiene.
            const { dbPayload: filaPlana, protegido } = partirPorLlave(dbPayload);
            if (protegido) await guardarDatosProtegidos(id, protegido);

            const { data: updated, error } = await updateEmployeeReturning(id, filaPlana);
            if (error) throw error;
            if (dbPayload.education_specialty !== undefined || dbPayload.profession !== undefined || dbPayload.maestria_title !== undefined) {
                registerCatalogEntry(dbPayload.education_level ?? updated.education_level, dbPayload.education_specialty, dbPayload.profession, dbPayload.maestria_title);
            }
            if (dbPayload.additional_skills !== undefined) registerSkillCatalogEntries(dbPayload.additional_skills);
            if (dbPayload.chronic_conditions !== undefined || dbPayload.disability_type !== undefined) {
                registerMedicalCatalogEntries(dbPayload.chronic_conditions, dbPayload.disability_type);
            }

            // Sync branch assignments to junction table if provided
            // Los dos `{ error }` se miran: un insert que falla DESPUÉS del
            // delete dejaba a la persona sin sus sucursales y la pantalla decía
            // «guardado». La ficha ya se escribió, así que el aviso va al final,
            // después de la bitácora y de la copia en memoria.
            let errSalas = null;
            if (newAssignedBranches !== null) {
                const { error: errBorrar } = await deleteEmployeeBranches(id);
                if (errBorrar) errSalas = errBorrar;
                else if (newAssignedBranches.length > 0) {
                    const { error: errInsertar } = await insertEmployeeBranches(
                        newAssignedBranches.map(branch_id => ({ employee_id: id, branch_id }))
                    );
                    if (errInsertar) errSalas = errInsertar;
                }
            }

            await get().appendAuditLog('EDITAR_EMPLEADO', id, {
                timeline_title: `Actualización de Personal: ${updated.name}`,
                dimension: 'HR',
                branch_id: updated.branch_id,
                new_value: 'Expediente modificado'
            });
            await anotarCambiosDelDui(get, id, updated.name, updated.branch_id, updatedData);

            // Cambiarle a alguien CON QUÉ ENTRA no es «expediente modificado»:
            // es la única línea que explica por qué mañana no puede entrar con
            // lo que sabía. Asiento propio, con los dos valores.
            if (renombreDeUsuario) {
                await get().appendAuditLog('EDITAR_EMPLEADO', id, {
                    timeline_title: `Usuario de acceso: ${updated.name} ahora entra como ${renombreDeUsuario.nuevo}`,
                    dimension: 'HR',
                    branch_id: updated.branch_id,
                    old_value: renombreDeUsuario.anterior || 'Sin usuario',
                    new_value: renombreDeUsuario.nuevo,
                });
            }

            // Nombrar a quien te cubre reparte permisos mientras no estás, así que
            // deja su propio asiento en la bitácora en vez de quedar enterrado en
            // «Expediente modificado». El estado local todavía no se actualizó acá
            // abajo, así que `get().employees` conserva el valor anterior.
            if (updatedData.suplente_id !== undefined) {
                const antes = get().employees.find(e => String(e.id) === String(id))?.suplente_id ?? null;
                const ahora = dbPayload.suplente_id ?? null;
                if (String(antes ?? '') !== String(ahora ?? '')) {
                    const nombreDe = (empId) => (empId
                        ? get().employees.find(e => String(e.id) === String(empId))?.name || 'otra persona'
                        : null);
                    await get().appendAuditLog('EDITAR_EMPLEADO', id, {
                        timeline_title: ahora
                            ? `Cobertura por ausencia: a ${updated.name} lo cubre ${nombreDe(ahora)}`
                            : `Cobertura por ausencia: ${updated.name} queda sin nadie elegido`,
                        dimension: 'HR',
                        branch_id: updated.branch_id,
                        old_value: nombreDe(antes) || 'Sin nadie elegido',
                        new_value: nombreDe(ahora) || 'Sin nadie elegido'
                    });
                }
            }

            emitir('force-history-refresh');

            const roles = get().roles;
            const mainRoleName = roles.find(r => String(r.id) === String(updated.role_id))?.name || null;
            const secRoleName = roles.find(r => String(r.id) === String(updated.secondary_role_id))?.name || null;

            // Foto nueva: firmar para el estado local (photo_url en BD queda crudo)
            const signedPhoto = dbPayload.photo_url && updated.photo_url
                ? await getSignedFileUrl(updated.photo_url, 43200)
                : null;

            set((state) => {
                const next = state.employees.map((emp) => {
                    if (String(emp.id) !== String(id)) return emp;

                    return {
                        ...emp,
                        // Lo que se acaba de guardar. `updated` sólo trae las
                        // columnas de `DEVUELVE`: sin esto, un teléfono o una
                        // fecha editados seguían viéndose con el valor viejo.
                        ...filaPlana,
                        ...updated,
                        // Lo que escribió la RPC NO viene en `updated`: `DEVUELVE`
                        // enumera columnas y las diez protegidas no están ahí —
                        // no puede traerlas, porque la sesión no las lee con la
                        // fila. Sin esto, guardar un sueldo lo escribe en la base
                        // y deja el VIEJO en pantalla hasta la próxima carga
                        // completa, que se ve exactamente igual que «no se
                        // guardó» — y la reacción natural es volver a escribirlo.
                        ...(protegido ?? {}),
                        // `DEVUELVE` tampoco trae `username` (ver
                        // src/data/employees.js), así que el renombre se refleja
                        // acá con el valor que la función ya confirmó.
                        username: renombreDeUsuario ? renombreDeUsuario.nuevo : emp.username,
                        // `updated` es la fila completa post-UPDATE: branch_id null es real
                        // (desasignación), no un dato faltante — sin fallback al valor previo.
                        branchId: updated.branch_id,
                        photo: signedPhoto ?? emp.photo,
                        // Las mismas dos fechas con el otro nombre que usa la pantalla.
                        birthDate: dbPayload.birth_date !== undefined ? dbPayload.birth_date : emp.birthDate,
                        hireDate: dbPayload.hire_date !== undefined ? dbPayload.hire_date : emp.hireDate,
                        role: updated.role_id ? (mainRoleName || emp.role) : SIN_ASIGNAR,
                        secondary_role: updated.secondary_role_id ? (secRoleName !== null ? secRoleName : emp.secondary_role) : null
                    };
                });
                persistEmployees(next);
                return { employees: next };
            });
            if (errSalas) {
                throw Object.assign(new Error(`Los datos se guardaron, pero sus sucursales adicionales no: ${errSalas.message}. Vuelve a guardarlas.`), { userFacing: true });
            }
            return true;
        } catch (err) {
            console.error("Error actualizando empleado:", err);
            throw err; 
        }
    },

    rehireEmployee: async (id, rehireData) => {
        const emp = get().employees.find(e => String(e.id) === String(id));
        if (!emp) throw new Error("Empleado no encontrado");

        assertHeadcountAvailable(get(), parseInt(rehireData.role_id, 10), parseInt(rehireData.branch_id, 10), id);

        // El PIN ya no se calcula acá. Desde el 2026-09-03 lo deriva del código
        // un trigger de Postgres (`derivar_kiosk_pin`), así que recontratar lo
        // regenera solo — y el valor que el navegador mandara se pisaría igual.
        // Era una de las TRES copias del mismo algoritmo en el cliente, y el
        // servidor guardaba lo que le mandaran sin recalcularlo.

        // ── La fecha de fin NO se borra a ciegas ────────────────────────────
        //
        // Esto escribía `contract_end_date: null` SIEMPRE. Con un contrato
        // indefinido está bien —no tiene fin— pero recontratar a PLAZO dejaba
        // un temporal sin fecha de fin y sin base legal, y el Art. 25 presume
        // indefinido exactamente eso: un plazo sin justificar. O sea que el
        // portal producía un contrato que afirma algo que la ley no reconoce, y
        // sin dar ningún error.
        //
        // Y un contrato nuevo es un contrato nuevo: sus fechas de celebración
        // arrancan de cero, y con ellas el plazo del Art. 18. Antes no se
        // escribían, así que la ficha recontratada conservaba la firma del
        // contrato ANTERIOR — y el aviso del Ministerio contaba ocho días desde
        // una fecha que ya no correspondía a nada.
        const tipo = rehireData.contract_type || 'INDEFINIDO';
        const aPlazo = tipo === 'TEMPORAL';
        // Temporal y Servicios terminan en una fecha (`contratoConPlazo`, la
        // misma regla del alta). Sólo el Temporal lleva base legal y motivo.
        const conFin = contratoConPlazo(tipo);
        // Las mismas reglas que el formulario (`faltaParaRecontratar`), acá
        // también: la app y cualquier otro llamador pasan por este método.
        const horas = Number(rehireData.weekly_contracted_hours ?? 44);
        if (!Number.isInteger(horas) || horas < 1 || horas > 44) {
            throw Object.assign(new Error('Las horas semanales van de 1 a 44 (Art. 161).'), { userFacing: true });
        }
        if (conFin && !rehireData.contract_end_date) {
            throw Object.assign(new Error('Este contrato necesita su fecha de fin.'), { userFacing: true });
        }
        if (aPlazo && !(rehireData.contract_temporal_legal_basis && String(rehireData.contract_temporal_reason ?? '').trim())) {
            throw Object.assign(new Error('Un contrato a plazo necesita fecha de fin, base legal y motivo (Art. 25).'), { userFacing: true });
        }
        // ── Contrato nuevo sobre un contrato vencido (2026-11-20) ───────────
        //
        // Quien sigue ACTIVO sólo se recontrata si su contrato a plazo ya
        // venció: el anterior se cierra por fin del plazo (Art. 48 ord. 1.º CT)
        // con un TERMINATION que NO toca la ficha —no la deja inactiva, no le
        // quita sucursales ni le cierra la cuenta, porque en el mismo paso
        // vuelve a quedar activa— y se anota `porContratoNuevo` para que no
        // aparezca como una baja con cierre pendiente. A un activo con el
        // contrato vigente no se lo recontrata: se le prorroga.
        const activo = !['INACTIVO', 'LIQUIDADO'].includes(String(emp.status || '').toUpperCase());
        const finAnterior = activo ? contratoVencido(emp) : null;
        if (activo && !finAnterior) {
            throw Object.assign(new Error('Esta persona está activa y su contrato sigue vigente. Para extenderlo, registra una prórroga.'), { userFacing: true });
        }
        const sinContrato = finAnterior ? diasSinContrato(finAnterior, rehireData.hire_date) : null;
        if (finAnterior && !(sinContrato > 0)) {
            throw Object.assign(new Error(sinContrato === 0
                ? 'El contrato nuevo empieza al día siguiente del fin del anterior: eso es una prórroga, no un contrato nuevo.'
                : 'El contrato nuevo tiene que empezar después del fin del anterior.'), { userFacing: true });
        }
        let finDeContratoId = null;
        if (finAnterior) {
            const { data: fila, error: errFin } = await insertEmployeeEventConId({
                employee_id: id,
                type: 'TERMINATION',
                date: finAnterior,
                note: `Fin del plazo del contrato. Sigue con un contrato nuevo desde el ${rehireData.hire_date.split('-').reverse().join('/')}.`,
                metadata: {
                    terminationReason: 'VENCIMIENTO_PLAZO',
                    ultimoDiaLaborado: finAnterior,
                    porContratoNuevo: true,
                    contratoAnterior: { tipo: emp.contract_type || null, inicio: emp.contract_start_date || emp.hire_date || null, fin: finAnterior },
                    previousValues: { branch_id: emp.branch_id ?? emp.branchId ?? null, role_id: emp.role_id ?? null },
                },
            });
            // Sin el cierre del anterior no se abre el nuevo: quedarían dos
            // contratos encimados en el historial.
            if (errFin) throw errFin;
            finDeContratoId = fila?.id ?? null;
        }

        const dbPayload = {
            status: 'ACTIVO',
            branch_id: parseInt(rehireData.branch_id, 10),
            role_id: parseInt(rehireData.role_id, 10),
            secondary_role_id: rehireData.secondary_role_id ? parseInt(rehireData.secondary_role_id, 10) : null,
            hire_date: rehireData.hire_date,
            contract_type: tipo,
            weekly_contracted_hours: horas,
            base_salary: rehireData.base_salary ? parseFloat(rehireData.base_salary) : null,
            contract_end_date: conFin ? (rehireData.contract_end_date || null) : null,
            contract_temporal_legal_basis: aPlazo ? (rehireData.contract_temporal_legal_basis || null) : null,
            contract_temporal_reason: aPlazo ? (rehireData.contract_temporal_reason || null) : null,
            // El contrato nuevo se firma de nuevo. Si el formulario no lo dice,
            // se toma la fecha de reingreso: es la que la persona puede
            // afirmar, y dejarla en blanco arrastraría la firma del contrato
            // viejo.
            contrato_fecha_celebracion: rehireData.contrato_fecha_celebracion || rehireData.hire_date || null,
            contrato_lugar_celebracion: rehireData.contrato_lugar_celebracion
                ? String(rehireData.contrato_lugar_celebracion).trim().toUpperCase()
                : (emp.contrato_lugar_celebracion || null),
            // El acuse es del contrato ANTERIOR: no vale para éste, y dejarlo
            // haría que el portal diga «ya se remitió» sobre algo que nunca se
            // remitió. Los ocho días del Art. 18 arrancan otra vez.
            mtps_remitido_fecha: null,
            // Y el contrato nuevo empieza el día del reingreso, sin las
            // prórrogas del anterior: arrastrarlas hacía que la ficha contara
            // la antigüedad del plazo y sus renovaciones desde el contrato viejo.
            contract_start_date: rehireData.hire_date || null,
            contrato_prorrogas: [],
        };

        // La recontratación también toca el sueldo, así que pasa por el mismo
        // reparto. (Hasta hoy llamaba a un `updateEmployee` importado que le
        // hacía sombra al método del store y salteaba toda su sanitización sin
        // que se notara; el import se renombró a `updateEmployeeRow` para que
        // los dos símbolos dejen de llamarse igual.)
        const { dbPayload: filaPlanaRehire, protegido: protegidoRehire } = partirPorLlave(dbPayload);
        // Si la ficha no se pudo escribir, el fin de contrato recién anotado se
        // cancela: el historial no puede decir que terminó un contrato que
        // sigue igual en la ficha. (La tabla no admite borrar: se marca.)
        const deshacerFin = async (err) => {
            if (finDeContratoId) {
                await updateEmployeeEventMetadata(finDeContratoId, {
                    terminationReason: 'VENCIMIENTO_PLAZO', porContratoNuevo: true, status: 'CANCELLED',
                    cancelledAt: new Date().toISOString(), cancelReason: 'No se pudo guardar el contrato nuevo.',
                });
            }
            throw err;
        };
        try {
            if (protegidoRehire) await guardarDatosProtegidos(id, protegidoRehire);
        } catch (e) { await deshacerFin(e); }
        const { error } = await updateEmployeeRow(id, filaPlanaRehire);
        if (error) await deshacerFin(error);

        // Levantar el ban de la cuenta Auth aplicado en la baja. `invoke` no
        // rechaza cuando falla: se mira la respuesta, y el aviso se lanza al
        // final, con la recontratación ya reflejada en la bitácora y en memoria.
        // Quien seguía activo nunca tuvo la cuenta cerrada.
        let avisoDeCuenta = null;
        if (!activo) {
            try { await cuentaDeAcceso(id, 'enable'); } catch (e) { avisoDeCuenta = e; }
        }

        const roles = get().roles;
        const mainRoleName = roles.find(r => String(r.id) === String(dbPayload.role_id))?.name || null;

        const { error: errEvento } = await insertEmployeeEventRaw({
            employee_id: id,
            type: 'REHIRE',
            date: rehireData.hire_date,
            note: rehireData.notes || (finAnterior ? 'Contrato nuevo' : 'Recontratación'),
            metadata: {
                previous_status: activo ? 'ACTIVO' : 'INACTIVO',
                new_role: mainRoleName,
                target_branch_id: dbPayload.branch_id,
                ...(finAnterior ? { contratoAnteriorFin: finAnterior, diasSinContrato: sinContrato, finDeContratoId } : {}),
            }
        });
        // Sin este renglón el historial no dice que la persona volvió.
        if (errEvento && !avisoDeCuenta) {
            avisoDeCuenta = Object.assign(new Error(`La recontratación quedó guardada, pero no se anotó en el historial: ${errEvento.message}`), { userFacing: true });
        }

        await get().appendAuditLog('RECONTRATACION', id, {
            timeline_title: finAnterior ? `Contrato nuevo: ${emp.name}` : `Recontratación: ${emp.name}`,
            dimension: 'HR',
            branch_id: dbPayload.branch_id,
            new_value: 'Recontratado',
            ...(finAnterior ? { old_value: `Contrato vencido el ${finAnterior}` } : {}),
            notas: rehireData.notes || ''
        });

        emitir('force-history-refresh');

        set((state) => {
            const next = state.employees.map(e => {
                if (String(e.id) !== String(id)) return e;
                return { ...e, ...dbPayload, branchId: dbPayload.branch_id, hireDate: rehireData.hire_date, role: mainRoleName };
            });
            persistEmployees(next);
            return { employees: next };
        });

        if (avisoDeCuenta) throw avisoDeCuenta;
        return true;
    },

    vacationRecallEmployee: async (id, recallData) => {
        const emp = get().employees.find(e => String(e.id) === String(id));
        if (!emp) throw new Error("Empleado no encontrado");

        const { date, shift_id, reason, approved_by } = recallData;

        // 1. Reactivar ese día en employee_rosters (quitar LIBRE, asignar turno)
        const weekStart = lunesDe(date);
        // Domingo = "0" (ver `claveDeDia`). Con 7 el día reactivado quedaba en
        // una clave que ni la pantalla de horarios ni la planilla leen.
        const dayId   = claveDeDia(new Date(date + 'T00:00:00'));

        const { error: rosterErr } = await guardarDiaDeHorario(
            id, weekStart, dayId, { shiftId: shift_id, note: 'Ingreso en vacaciones' });
        if (rosterErr) throw rosterErr;

        // 2. Calcular horas del turno para sumar a hours_owed
        const shifts = get().shifts || [];
        const shift = shifts.find(s => String(s.id) === String(shift_id));
        let hoursWorked = 0;
        if (shift?.start && shift?.end) {
            const [sh, sm] = shift.start.split(':').map(Number);
            const [eh, em] = shift.end.split(':').map(Number);
            let mins = (eh * 60 + em) - (sh * 60 + sm);
            if (mins < 0) mins += 24 * 60;
            hoursWorked = Math.round((mins / 60) * 10) / 10;
        }

        // 3. Incrementar hours_owed en employees
        const currentOwed = parseFloat(emp.hours_owed || 0);
        const newOwed = currentOwed + hoursWorked;
        // Los dos con su `error` (auditoría 2026-10-21): antes, si el update
        // fallaba (RLS, red), la pantalla mostraba las horas debidas y al
        // recargar volvían a 0 — la persona perdía el día trabajado.
        const { error: owedErr } = await updateEmployeeRow(id, { hours_owed: newOwed });
        if (owedErr) throw owedErr;

        // 4. Registrar en employee_events
        const { error: eventErr } = await insertEmployeeEventRaw({
            employee_id: id,
            type: 'VACATION_RECALL',
            date,
            note: reason || 'Ingreso durante período de vacaciones',
            metadata: {
                shift_id,
                hours_worked: hoursWorked,
                hours_owed_total: newOwed,
                approved_by,
                reason,
            }
        });
        if (eventErr) throw eventErr;

        await get().appendAuditLog('INGRESO_EN_VACACIONES', id, {
            timeline_title: `Ingreso en Vacaciones: ${emp.name}`,
            dimension: 'HR',
            branch_id: emp.branchId,
            new_value: `${hoursWorked}h — Horas debidas acumuladas: ${newOwed}h`,
            notas: reason
        });

        emitir('force-history-refresh');

        set((state) => {
            const next = state.employees.map(e =>
                String(e.id) !== String(id) ? e : { ...e, hours_owed: newOwed }
            );
            persistEmployees(next);
            return { employees: next };
        });

        return { hoursWorked, newOwed };
    },

    // 🚨 SOFT DELETE: delega en registerEmployeeEvent(TERMINATION) para que exista
    // una sola vía de baja (evento + update de expediente + revocación de accesos).
    // `motivo` es la CLAVE del catálogo (`RENUNCIA`, `ABANDONO`…), que es lo que
    // se guarda en `metadata.terminationReason`. Antes era texto libre con
    // `'Baja general'` por omisión: un valor que no existe en el catálogo y que
    // dejaba el evento fuera de cualquier conteo por causa, sin fallar. Si no
    // resuelve, no se escribe y se avisa — mismo freno que PROMOTION.
    deleteEmployee: async (id, motivo, exitDate = null) => {
        const causa = TERMINATION_REASONS[motivo];
        if (!causa) {
            const e = new Error(`El motivo de baja "${motivo}" no existe en el catálogo.`);
            e.userFacing = true;
            throw e;
        }
        const fechaBaja = exitDate || hoySV();
        const eventId = await get().registerEmployeeEvent(id, {
            type: 'TERMINATION',
            date: fechaBaja,
            terminationReason: motivo,
            note: `Motivo de salida: ${causa.label}`,
        });
        return !!eventId;
    },

    // `attendanceDias` recuerda cuántos días cubre la copia cargada. Antes
    // bastaba `attendanceLoaded`: el Inicio cargaba 14 días y Auditoría de
    // asistencia, que pide 62, recibía esos 14 (auditoría 2026-10-21).
    loadAttendanceLastDays: async (days = 15) => {
        const state = get();
        if (state.attendanceLoaded && (state.attendanceDias || 0) >= days) return true;
        try {
            const sinceISO = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
            const { data: attData, error } = await fetchAttendanceSince(sinceISO);
            if (error) return false;

            const byEmp = new Map();
            (attData || []).forEach((a) => {
                const k = String(a.employee_id);
                if (!byEmp.has(k)) byEmp.set(k, []);
                byEmp.get(k).push(a);
            });
            byEmp.forEach((lista) => lista.sort((a, b) => +new Date(a.timestamp) - +new Date(b.timestamp)));

            set((state) => {
                const next = state.employees.map((e) => ({
                    ...e,
                    attendance: byEmp.get(String(e.id)) || e.attendance || [],
                }));
                persistEmployees(next);
                return {
                    employees: next,
                    attendanceLoaded: true,
                    attendanceDias: days,
                    marcasCargadas: Object.fromEntries(byEmp),
                };
            });
            return true;
        } catch { return false; }
    },

    // Mezcla marcajes que llegaron por la vía del kiosco (RPC validado por
    // dispositivo, sin sesión) dentro del estado local de empleados.
    //
    // El kiosco no puede usar `loadAttendanceLastDays`: ése lee `attendance`
    // directo y sin sesión la policy lo rechaza — devolvía cero filas y el
    // motor resolvía «entrada» en cada escaneo porque creía que nadie había
    // marcado nunca.
    mergeKioskAttendance: (rows) => {
        const lista = Array.isArray(rows) ? rows : [];
        if (!lista.length) return;

        const porEmpleado = new Map();
        for (const r of lista) {
            const k = String(r.employee_id);
            if (!porEmpleado.has(k)) porEmpleado.set(k, []);
            porEmpleado.get(k).push(r);
        }

        set((state) => ({
            employees: state.employees.map((emp) => {
                const nuevos = porEmpleado.get(String(emp.id));
                if (!nuevos) return emp;

                const porId = new Map((emp.attendance || []).map((p) => [String(p.id), p]));
                for (const p of nuevos) porId.set(String(p.id), p);

                return {
                    ...emp,
                    attendance: [...porId.values()].sort(
                        (a, b) => new Date(a.timestamp) - new Date(b.timestamp)
                    ),
                };
            }),
        }));
    },

    getAllAttendance: () => {
        return (get().employees || []).flatMap((emp) =>
            (emp.attendance || []).map((att) => ({ ...att, employeeId: emp.id, id: `${emp.id}-${att.timestamp}` }))
        );
    },

    insertAttendancePunchAt: async (employeeId, timestamp, type, details = {}) => {
        const { data: newPunch, error } = await insertAttendancePunch({ employee_id: employeeId, timestamp, type, details });
        if (error) throw error;

        set(state => ({
            employees: state.employees.map(emp => {
                if (String(emp.id) !== String(employeeId)) return emp;
                const exists = (emp.attendance || []).some(p => String(p.id) === String(newPunch.id));
                if (exists) return emp;
                const updated = [...(emp.attendance || []), newPunch]
                    .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
                return { ...emp, attendance: updated };
            })
        }));

        // Las horas de ese día, al momento. No lanza: la marca ya quedó.
        const horas = await recalcularPorMarcas(employeeId, timestamp);
        return { ...newPunch, horas };
    },

    /** Cambia si la persona marca asistencia (`poner_marca_asistencia`). Lanza si no se pudo. */
    ponerMarcaAsistencia: async (empleadoId, { marca, motivo, desde }) => {
        const { data, error } = await ponerMarcaAsistencia(empleadoId, { marca, motivo, desde });
        if (error) throw error;
        const r = /** @type {{ periodos?: any[] | null, motivo?: string | null } | null} */ (data);
        const campos = { marca_periodos: r?.periodos ?? null, marca_motivo: r?.motivo ?? null };
        set((state) => ({ employees: state.employees.map(e => (String(e.id) === String(empleadoId) ? { ...e, ...campos } : e)) }));
        return campos;
    },

    /** Marca al propietario (`marcar_propietario`). Lanza si no se pudo. */
    marcarPropietario: async (empleadoId, { propietario, enPlanilla }) => {
        const { data, error } = await marcarPropietario(empleadoId, { propietario, enPlanilla });
        if (error) throw error;
        const r = /** @type {{ es_propietario: boolean, sale_en_planilla: boolean }} */ (/** @type {unknown} */ (data));
        const campos = { es_propietario: r.es_propietario, sale_en_planilla: r.sale_en_planilla };
        set((state) => ({ employees: state.employees.map(e => (String(e.id) === String(empleadoId) ? { ...e, ...campos } : e)) }));
        return campos;
    },

    // action: 'CONFIRM' | 'REJECT' | 'ADJUST'
    // options: { confirmedBy, confirmedByName, adjustedTimestamp }
    confirmAttendancePunch: async (punchId, employeeId, action, options = {}) => {
        const { confirmedBy, confirmedByName, adjustedTimestamp } = options;
        // De qué momento era, antes de tocarla: después ya no está.
        const momentoDeAntes = (get().employees || []).find(e => String(e.id) === String(employeeId))
            ?.attendance?.find(p => String(p.id) === String(punchId))?.timestamp ?? null;

        try {
            if (action === 'REJECT') {
                const { error } = await deleteAttendancePunch(punchId);
                if (error) throw error;

                set(state => ({
                    employees: state.employees.map(emp => {
                        if (String(emp.id) !== String(employeeId)) return emp;
                        return { ...emp, attendance: (emp.attendance || []).filter(p => String(p.id) !== String(punchId)) };
                    })
                }));

            } else {
                // CONFIRM or ADJUST — read current details first
                const { data: row, error: fetchErr } = await fetchAttendancePunchDetails(punchId);
                if (fetchErr) throw fetchErr;

                const newDetails = {
                    ...(row?.details || {}),
                    pendingHRReview: false,
                    confirmedBy: confirmedBy || null,
                    confirmedByName: confirmedByName || null,
                    confirmedAt: new Date().toISOString(),
                };

                const updatePayload = { details: newDetails };
                if (action === 'ADJUST' && adjustedTimestamp) {
                    updatePayload.timestamp = adjustedTimestamp;
                }

                const { error: updateErr } = await updateAttendancePunch(punchId, updatePayload);
                if (updateErr) throw updateErr;

                set(state => ({
                    employees: state.employees.map(emp => {
                        if (String(emp.id) !== String(employeeId)) return emp;
                        return {
                            ...emp,
                            attendance: (emp.attendance || []).map(p => {
                                if (String(p.id) !== String(punchId)) return p;
                                return {
                                    ...p,
                                    details: newDetails,
                                    ...(action === 'ADJUST' && adjustedTimestamp ? { timestamp: adjustedTimestamp } : {}),
                                };
                            })
                        };
                    })
                }));
            }

            get().appendAuditLog(
                action === 'REJECT' ? 'ATTENDANCE_PUNCH_REJECTED' : action === 'ADJUST' ? 'ATTENDANCE_PUNCH_ADJUSTED' : 'ATTENDANCE_PUNCH_CONFIRMED',
                employeeId,
                { punchId, action, confirmedBy, confirmedByName, adjustedTimestamp: adjustedTimestamp || null }
            ).catch(console.error);

            // Confirmar no cambia ninguna hora; ajustar toca el día de antes y el nuevo.
            if (action === 'CONFIRM') return 'al_dia';
            return await recalcularPorMarcas(employeeId, momentoDeAntes, action === 'ADJUST' ? adjustedTimestamp : null);

        } catch (err) {
            console.error('❌ Error al confirmar marcaje:', err);
            throw err;
        }
    },
});