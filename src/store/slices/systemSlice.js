import { safeJsonParse, CACHE_KEYS, persistEmployees, partirPorLlave } from '../utils';
import { assertHeadcountAvailable } from '../cupoDelCargo';
import { buscarCargo } from '../../utils/roles';
import { SIN_ASIGNAR } from '../../data/constants';
import {
    fetchSalarios, fetchCredenciales, codigoDeCarneLibre, guardarDatosProtegidos, cuentaDeAcceso,
} from '../../data/employees';
import { mensajeAmigable } from '../../utils/errorMessages';
import {
    fetchHorariosDeLaSemana, guardarDiaDeHorario as guardarDiaRpc, publicarHorariosDeSala as publicarHorariosRpc,
    cancelarIngresoEnVacaciones,
} from '../../data/schedules';
import {
    fetchOverlappingEvents, insertEmployeeEvent, fetchEmployeeEventForCancel, fetchEmployeeEventMetadata,
    fetchEmployeeEventRow, updateEmployeeEventMetadata, fetchEmployeeById, updateEmployeeFields,
    deleteEmployeeBranches, insertEmployeeBranches, insertEmployeeDocument, insertRole, updateRoleRow,
    deleteRoleRow, insertAnnouncement, updateAnnouncementFull, updateAnnouncementFields, deleteAnnouncementRow,
    insertShift, deleteShiftRow, updateShiftRow, setShiftActive, insertHoliday, updateHolidayRow, quitarFeriado,
    cambiarFeriado,
} from '../../data/system';
import { hora12 } from '../../utils/hora';
import * as almacen from '@plataforma/almacen';
import { emitir } from '@plataforma/eventos';
import { hoySV } from '../../utils/fecha';
import { filaDeAsueto, esAsuetoLocal, sucursalesDelAsueto } from '../../utils/asuetos';
import { documentoReemplazado, parcheDeArchivoNuevo } from '../../utils/documentosDelExpediente';
import { createSystemArranque } from './systemArranque';

// Un error que la pantalla muestra tal cual.
const usuario = (mensaje) => Object.assign(new Error(mensaje), { userFacing: true });

// Un feriado en una línea, para la bitácora.
const resumenDeFeriado = (h, sucursales) => [
    h.holiday_date,
    esAsuetoLocal(h) ? `Municipal (${h.municipality || 'sin municipio'}): ${sucursalesDelAsueto(h, sucursales) || 'ninguna sucursal'}` : 'Nacional',
    h.is_recurring ? 'cada año' : null,
].filter(Boolean).join(' · ');

// ¿El valor actual sigue siendo el que escribió la novedad? Por texto, y por
// número cuando los dos lo son: `numeric` vuelve de la base como 500 y la
// novedad pudo guardar "500.00".
const mismoValor = (actual, escrito) => {
    // Una lista u objeto (la cadena de prórrogas) se compara por contenido:
    // `String()` de cualquier objeto da «[object Object]» y dos cadenas
    // distintas parecían la misma.
    if ((actual && typeof actual === 'object') || (escrito && typeof escrito === 'object')) {
        return JSON.stringify(actual ?? null) === JSON.stringify(escrito ?? null);
    }
    if (String(actual ?? '') === String(escrito ?? '')) return true;
    if (actual == null || escrito == null || actual === '' || escrito === '') return false;
    return !Number.isNaN(Number(actual)) && Number(actual) === Number(escrito);
};

export const createSystemSlice = (set, get) => ({
    ...createSystemArranque(set, get),

    // ============================================================================
    // 🚨 CREAR NOVEDAD / EVENTO RRHH (El motor detrás del FormNovedad)
    // ============================================================================
    registerEmployeeEvent: async (employeeId, eventData, file = null, options = {}) => {
        try {
            // 1. Extraemos la fecha de los permisos si es múltiple
            const isPermission = eventData.type === 'PERMIT';
            const primaryDate = isPermission && eventData.permissionDates?.length > 0
                ? eventData.permissionDates[0] // Primer día como fecha principal del registro
                : (eventData.date || hoySV());

            // 2. Resolver nombre de sucursal destino (SUPPORT / TRANSFER)
            const needsBranchName = eventData.type === 'SUPPORT' || eventData.type === 'TRANSFER';
            let targetBranchName = null;
            if (needsBranchName && eventData.targetBranchId) {
                const state = get();
                const targetBranch = (state.branches || []).find(
                    b => String(b.id) === String(eventData.targetBranchId)
                );
                targetBranchName = targetBranch?.name || null;
            }

            // 2.5 Validar solapamiento de eventos del mismo tipo (antes de insertar)
            if (['VACATION', 'DISABILITY', 'SUPPORT'].includes(eventData.type)) {
                const { data: existing, error: errSolape } = await fetchOverlappingEvents(employeeId, eventData.type, options.excludeEventId);
                // Si la lectura falla NO se sigue: con `existing` en undefined la
                // validación de solapamiento se saltaba en silencio y se podía
                // registrar una vacación encima de otra vigente.
                if (errSolape) {
                    throw new Error(`No se pudo comprobar si choca con otro evento: ${errSolape.message || 'error de lectura'}`);
                }

                if (existing && existing.length > 0) {
                    const parseMeta = (ev) => {
                        try { return typeof ev.metadata === 'string' ? JSON.parse(ev.metadata) : (ev.metadata || {}); }
                        catch { return {}; }
                    };

                    if (eventData.type === 'SUPPORT') {
                        const newRanges = eventData.supportRanges || [];
                        for (const ev of existing) {
                            const meta = parseMeta(ev);
                            const existingRanges = meta.supportRanges || [];
                            for (const nr of newRanges) {
                                const conflictingRanges = existingRanges.filter(
                                    er => nr.start <= er.end && nr.end >= er.start
                                );
                                if (conflictingRanges.length > 0) {
                                    const branchName = meta.targetBranchName ||
                                        (meta.targetBranchId ? `Sucursal ID ${meta.targetBranchId}` : 'otra sucursal');
                                    const conflictDates = conflictingRanges
                                        .map(r => `${r.start} al ${r.end}`)
                                        .join(', ');
                                    throw new Error(
                                        `OVERLAP_ERROR: Ya existe un Apoyo Temporal en ${branchName} del ${conflictDates}. No se puede registrar un período solapado.`
                                    );
                                }
                            }
                        }
                    } else {
                        // VACATION / DISABILITY — fecha + endDate en metadata
                        const newStart = eventData.date;
                        const newEnd = eventData.endDate || eventData.date;
                        for (const ev of existing) {
                            const meta = parseMeta(ev);
                            const exStart = ev.date;
                            const exEnd = meta.endDate || ev.date;
                            if (newStart <= exEnd && newEnd >= exStart) {
                                if (eventData.type === 'VACATION') {
                                    throw new Error(
                                        `OVERLAP_ERROR: Ya existe un período de Vacaciones del ${exStart} al ${exEnd}. No se puede registrar un nuevo período solapado.`
                                    );
                                } else {
                                    throw new Error(
                                        `OVERLAP_ERROR: Ya existe una Incapacidad activa del ${exStart} al ${exEnd}. No se puede registrar otra incapacidad en esas fechas.`
                                    );
                                }
                            }
                        }
                    }
                }
            }

            // 2.6 Calcular el cambio real al expediente según el tipo de acción.
            // Antes solo TERMINATION escribía en employees: promociones, traslados,
            // cambios de salario y de código quedaban registrados pero nunca aplicados.
            const empUpdates = {};   // columnas de employees
            const localPatch = {};   // campos derivados del estado local (role name, branchId…)
            const stateNow = get();
            const currentEmp = stateNow.employees.find(e => String(e.id) === String(employeeId));

            // Fecha efectiva futura → el evento queda SCHEDULED y lo aplica el cron
            // diario (edge function apply-scheduled-employee-events, 5:00 a.m.) en la
            // fecha indicada. Las validaciones sí corren ahora para feedback inmediato.
            const todayLocal = hoySV();
            const isScheduled = primaryDate > todayLocal;
            let avisoDeCuenta = null;

            if (eventData.type === 'TERMINATION') {
                Object.assign(empUpdates, {
                    status: 'INACTIVO',
                    branch_id: null,
                    role_id: null,
                    secondary_role_id: null,
                    shift_id: null,
                    kiosk_pin: null,
                    contract_end_date: primaryDate,
                });
                Object.assign(localPatch, {
                    ...empUpdates,
                    branchId: null,
                    role: SIN_ASIGNAR,
                    secondary_role: null,
                    effectiveStatus: 'Inactivo',
                    assigned_branch_ids: [],
                });
            } else if (eventData.type === 'TRANSFER' && eventData.targetBranchId) {
                const targetBranch = parseInt(eventData.targetBranchId, 10);
                assertHeadcountAvailable(stateNow, currentEmp?.role_id, targetBranch, employeeId);
                empUpdates.branch_id = targetBranch;
                Object.assign(localPatch, { branch_id: targetBranch, branchId: targetBranch });
            } else if (eventData.type === 'PROMOTION' && eventData.newRole) {
                // Éste ya hacía lo correcto —lanza en vez de escribir nulo— y es
                // el patrón que se replicó en UnifiedModal. Pasa por
                // `buscarCargo` sólo por la tolerancia al acento: sin ella, un
                // nombre con tilde que la tabla guarda sin tilde daba un error
                // de "no existe en el catálogo" que era falso.
                const roleObj = buscarCargo(stateNow.roles, eventData.newRole);
                if (!roleObj) {
                    throw usuario(`El cargo "${eventData.newRole}" no existe en el catálogo de roles.`);
                }
                const movesBranch = eventData.isTransferAndPromotion && eventData.targetBranchId;
                const targetBranch = movesBranch
                    ? parseInt(eventData.targetBranchId, 10)
                    : (currentEmp?.branch_id ?? currentEmp?.branchId);
                assertHeadcountAvailable(stateNow, roleObj.id, targetBranch, employeeId);
                empUpdates.role_id = roleObj.id;
                Object.assign(localPatch, { role_id: roleObj.id, role: roleObj.name });
                if (movesBranch) {
                    empUpdates.branch_id = targetBranch;
                    Object.assign(localPatch, { branch_id: targetBranch, branchId: targetBranch });
                }
            } else if (eventData.type === 'SALARY') {
                // Un monto que no es un número mayor a 0 se RECHAZA. Antes la
                // novedad se registraba igual y el sueldo no cambiaba: quedaba
                // «Ajuste salarial» en el historial sobre un sueldo intacto, y
                // el cron la marcaba INVALID_SALARY sin que nadie lo viera.
                const newSalary = parseFloat(String(eventData.newSalary ?? '').replace(/[^0-9.]/g, ''));
                if (!(newSalary > 0)) {
                    throw usuario('El nuevo salario tiene que ser un monto mayor a 0.');
                }
                empUpdates.base_salary = newSalary;
                localPatch.base_salary = newSalary;
            } else if (eventData.type === 'CONTRACT_EXTENSION') {
                // La prórroga como acción (2026-11-20). Arranca donde termina el
                // contrato vigente y se SUMA a la cadena: cada eslabón vuelve a
                // abrir los 8 días del Art. 18 y la cadena completa es la que
                // importa ante el Art. 25. Al CORREGIR, la ficha ya tiene esta
                // misma prórroga aplicada: se parte de la foto de antes de ella.
                if (isScheduled) throw usuario('La fecha de la firma no puede ser futura.');
                const base = options.previousValues && 'contract_end_date' in options.previousValues
                    ? options.previousValues : currentEmp;
                const finAnterior = base?.contract_end_date ? String(base.contract_end_date).slice(0, 10) : null;
                const hasta = String(eventData.newEndDate || '').slice(0, 10);
                if (!finAnterior) throw usuario('Este contrato no tiene fecha de fin: no hay nada que prorrogar.');
                if (!(hasta > finAnterior)) throw usuario(`El nuevo fin tiene que ser después del ${finAnterior}.`);
                const cadena = Array.isArray(base?.contrato_prorrogas) ? base.contrato_prorrogas : [];
                empUpdates.contract_end_date = hasta;
                // `firmada`: el día del acto. Los 8 días del Art. 18 cuentan desde ahí,
                // no desde `desde` (el fin del contrato anterior).
                empUpdates.contrato_prorrogas = [...cadena, { desde: finAnterior, hasta, motivo: String(eventData.note || '').trim(), firmada: primaryDate }];
                Object.assign(localPatch, empUpdates);
            } else if (eventData.type === 'CODE_CHANGE') {
                const cleanCode = String(eventData.newCode ?? '').trim();
                if (cleanCode) {
                    if (!/^\d+$/.test(cleanCode)) {
                        throw usuario('El código de empleado debe contener solo números.');
                    }
                    // La unicidad la contesta el servidor: `code` ya no viaja en
                    // la lista de empleados salvo para quien ve Ventas, y una
                    // lista sin códigos nunca encuentra un choque. Ver
                    // `codigoDeCarneLibre`.
                    const dup = (await codigoDeCarneLibre(cleanCode, employeeId)) === false
                        ? { name: 'otra persona' } : null;
                    if (dup) {
                        throw usuario(`El código "${cleanCode}" ya está asignado a ${dup.name}.`);
                    }
                    empUpdates.code = cleanCode;
                    localPatch.code = cleanCode;
                    if (eventData.newKioskPin) {
                        empUpdates.kiosk_pin = eventData.newKioskPin;
                        localPatch.kiosk_pin = eventData.newKioskPin;
                    }
                }
            }

            // Trazabilidad de aplicación: APPLIED lleva snapshot previo (previousValues,
            // para poder revertir al cancelar); SCHEDULED lo aplica el cron en la fecha
            // efectiva y captura el snapshot en ese momento.
            const hasChanges = Object.keys(empUpdates).length > 0;
            let applyMeta = {};
            if (hasChanges) {
                if (isScheduled) {
                    applyMeta = { applyStatus: 'SCHEDULED', appliedChanges: empUpdates };
                } else {
                    let previousValues = {};
                    Object.keys(empUpdates).forEach(k => { previousValues[k] = currentEmp?.[k] ?? null; });
                    if (eventData.type === 'TERMINATION') {
                        previousValues._employee_branches = currentEmp?.assigned_branch_ids || [];
                    }
                    // Una corrección hereda la foto de ANTES de la novedad original.
                    // Tomada ahora, la ficha ya tiene aplicado lo que la original
                    // escribió: una baja corregida guardaba «INACTIVO, sin cargo ni
                    // sucursal» como valor previo, y cancelarla no devolvía a nadie
                    // a su puesto (2026-11-18).
                    if (options.previousValues && typeof options.previousValues === 'object') {
                        previousValues = { ...previousValues, ...options.previousValues };
                    }
                    applyMeta = {
                        applyStatus: 'APPLIED',
                        appliedAt: new Date().toISOString(),
                        appliedChanges: empUpdates,
                        previousValues,
                    };
                }
            }

            // 3. Armamos el payload seguro para Supabase
            const dbPayload = {
                employee_id: employeeId,
                type: eventData.type,
                date: primaryDate,
                note: eventData.note || '',
                metadata: {
                    ...eventData,
                    permissionDates: isPermission ? (eventData.permissionDates || []) : null,
                    ...(needsBranchName && { targetBranchName }),
                    ...applyMeta
                }
            };

            const { data: newEvent, error } = await insertEmployeeEvent(dbPayload);
            if (error) throw error;

            // Aplicar el cambio calculado en 2.6 al expediente — solo si la fecha
            // efectiva ya llegó; los SCHEDULED los aplica el cron en su fecha.
            if (hasChanges && !isScheduled) {
                // Una novedad de salario escribe `base_salary`, que la sesión ya
                // no puede tocar: va por la RPC con la llave «Salarios e
                // ingresos». El resto del cambio —cargo, estado, sucursal, el
                // código— sigue por la fila.
                const { dbPayload: camposPlanos, protegido } = partirPorLlave(empUpdates);
                if (protegido) await guardarDatosProtegidos(employeeId, protegido);
                const { error: updErr } = await updateEmployeeFields(employeeId, camposPlanos);
                if (updErr) {
                    throw usuario(`El evento quedó registrado pero el cambio no se aplicó a sus datos: ${updErr.message}`);
                }
            }

            if (eventData.type === 'TERMINATION' && !isScheduled) {
                // Limpiar farmacias asignadas (personal externo) — quedaban huérfanas tras la baja
                await deleteEmployeeBranches(employeeId);
                // Revocar la cuenta Auth: bloquea el login usuario/contraseña
                // además del carné, y cierra las sesiones activas. Se espera la
                // respuesta y se mira: `invoke` NO rechaza la promesa cuando la
                // función falla —devuelve `{ error }` o `{ ok: false }`—, así que
                // el `.catch` de antes no corría nunca y una baja podía dejar la
                // cuenta abierta sin que nadie se enterara. El aviso se guarda y
                // se lanza AL FINAL: la baja ya está escrita, así que la bitácora
                // y la copia en memoria tienen que reflejarla igual.
                try { await cuentaDeAcceso(employeeId, 'disable'); } catch (e) { avisoDeCuenta = e; }
            }

            const empEvento = get().employees.find(e => String(e.id) === String(employeeId));
            
            // 3. Auditoría Global
            await get().appendAuditLog('ACCION_RRHH', employeeId, {
                timeline_title: `Evento RRHH: ${eventData.type.replace(/_/g, ' ')}`,
                dimension: 'HR',
                branch_id: empEvento?.branchId,
                new_value: eventData.note || 'Evento registrado'
            });

            // 4. Si hay documento adjunto (Boleta ISSS, Finiquito, etc), lo subimos a Storage
            let docObject = null;
            if (file) {
                // `employees/<id>/eventos/` y ya no la RAÍZ del bucket. Sin
                // carpeta, la boleta del ISSS o el finiquito de alguien caían
                // sueltos en `documents/`, donde la ruta no dice de quién son y
                // por lo tanto nadie puede ser su dueño: son los únicos
                // documentos de personal que su propia persona no podría ver
                // nunca.
                const url = await get().uploadFileToStorage(file, 'documents', `employees/${employeeId}/eventos`);
                // `uploadFileToStorage` devuelve null cuando la subida falla. Antes
                // eso saltaba el bloque en silencio: la novedad quedaba sin su
                // boleta y la pantalla decía «guardado».
                if (!url) {
                    throw usuario('La novedad quedó registrada pero el documento no se pudo subir. Adjúntalo desde el historial.');
                }
                {
                    // El `error` NO se descarta. Descartado, un insert que falla
                    // deja el archivo en Storage, la fila sin crear y la pantalla
                    // diciendo que se subió — el documento existe y el expediente
                    // no lo conoce, que es peor que no haberlo subido.
                    const { data: newDoc, error: docErr } = await insertEmployeeDocument({
                        employee_id: employeeId,
                        event_id: newEvent.id,
                        name: file.name,
                        type: 'DOCUMENT',
                        url: url,
                    });
                    if (docErr) {
                        throw usuario(`El evento quedó registrado pero el documento no se pudo adjuntar: ${docErr.message}`);
                    }
                    docObject = newDoc;
                }
                // El contrato de la prórroga va también a su casilla del
                // expediente («Contrato de Trabajo Firmado»), donde el anterior
                // queda en el historial. Se lee la fila fresca: la copia del
                // store puede no tener lo que otra pantalla guardó.
                if (eventData.type === 'CONTRACT_EXTENSION') {
                    const { data: fila, error: filaErr } = await fetchEmployeeById(employeeId);
                    const lista = /** @type {Array<{ category?: string } & Record<string, any>> | null} */ (Array.isArray(fila?.employee_documents) ? fila.employee_documents : null);
                    if (filaErr || !lista) {
                        throw usuario('La prórroga quedó registrada pero el contrato no se pudo poner en el expediente. Súbelo en Documentos.');
                    }
                    const quien = safeJsonParse(almacen.leer('sb_user'));
                    const anterior = lista.find((d) => d.category === 'CONTRATO');
                    const nuevaLista = documentoReemplazado(lista, 'CONTRATO',
                        parcheDeArchivoNuevo(anterior, { url, file_name: file.name }),
                        { quien: quien?.name || '', quienId: quien?.id || null, hoy: todayLocal });
                    const { error: expErr } = await updateEmployeeFields(employeeId, { employee_documents: nuevaLista });
                    if (expErr) {
                        throw usuario('La prórroga quedó registrada pero el contrato no se pudo poner en el expediente. Súbelo en Documentos.');
                    }
                    localPatch.employee_documents = nuevaLista;
                }
            }

            // Refrescamos vistas globalmente (skip si se llama desde editEmployeeEvent)
            if (!options.skipRefresh) {
                emitir('force-history-refresh');
            }

            // 5. Actualizamos el estado en Zustand (Memoria RAM)
            set((state) => {
                const next = state.employees.map(emp => String(emp.id) !== String(employeeId) ? emp : {
                    ...emp,
                    ...(isScheduled ? {} : localPatch),
                    history: [...(emp.history || []), newEvent],
                    documents: docObject ? [...(emp.documents || []), docObject] : emp.documents
                });
                persistEmployees(next);
                return { employees: next };
            });

            if (avisoDeCuenta) throw avisoDeCuenta;
            return newEvent.id;
        } catch (err) {
            console.error("Error registrando evento de empleado:", err);
            // Se relanza SIEMPRE (auditoría 2026-10-14). Antes sólo los errores
            // de validación subían y el resto —un RLS que rechaza, la red
            // caída— devolvía `null`, que `handleSubmit` no miraba: el modal se
            // cerraba como si la novedad se hubiera guardado.
            throw err;
        }
    },

    cancelEmployeeEvent: async (eventId, reason) => {
        try {
            const { data: existing, error: fetchErr } = await fetchEmployeeEventForCancel(eventId);
            if (fetchErr) throw fetchErr;

            // Un ingreso en vacaciones sumó horas y cambió el horario: lo deshace la base.
            if (existing.type === 'VACATION_RECALL') {
                const { data: r, error } = await cancelarIngresoEnVacaciones(eventId, reason);
                if (error) throw error;
                await get().appendAuditLog('ACCION_RRHH_CANCELADA', existing.employee_id, {
                    timeline_title: 'Evento RRHH cancelado: VACATION RECALL',
                    dimension: 'HR',
                    branch_id: get().employees.find(e => String(e.id) === String(existing.employee_id))?.branchId,
                    old_value: existing.type,
                    new_value: reason,
                    details: { eventId, horas_debidas: r?.total, dia_devuelto: r?.dia_devuelto },
                });
                set((state) => ({ employees: state.employees.map(e =>
                    String(e.id) !== String(existing.employee_id) ? e : { ...e, hours_owed: r?.total }) }));
                await get().traerEventoAlHistorial(existing.employee_id, eventId);
                return r;
            }

            const currentMeta = typeof existing.metadata === 'string'
                ? JSON.parse(existing.metadata)
                : (existing.metadata || {});

            // Revertir el cambio que este evento aplicó al expediente (si lo aplicó).
            // Solo se restauran los campos cuyo valor actual sigue siendo el que este
            // evento escribió — si alguien lo cambió después, se respeta el valor nuevo.
            // Los SCHEDULED aún no aplicaron nada: cancelar basta (el cron los ignora).
            const applied = currentMeta.appliedChanges || null;
            const previous = currentMeta.previousValues || null;
            let reverted = false;
            let avisoDeCuenta = null;
            const localRevert = {};

            if (applied && previous && currentMeta.applyStatus === 'APPLIED') {
                const { data: fila, error: rowErr } = await fetchEmployeeById(existing.employee_id);
                if (rowErr) throw rowErr;

                // `employees_safe` no trae el sueldo ni el código de carné: viven
                // detrás de su llave. Leyendo sólo la vista, el valor actual de
                // esas columnas llegaba `undefined`, nunca coincidía con lo que
                // la novedad escribió, y la reversión se saltaba en silencio —
                // cancelar un aumento de $400 a $500 dejaba los $500 con el
                // evento marcado CANCELLED—. Se leen por su canal, en modo
                // con `lanzar`: si no se pueden leer, no se cancela a ciegas.
                const row = { ...fila };
                const id = existing.employee_id;
                if ('base_salary' in applied) {
                    const sal = (await fetchSalarios([id], { lanzar: true })).get(id);
                    if (!sal) throw usuario('No se pudo leer el sueldo actual para revertirlo. No se canceló nada.');
                    row.base_salary = sal.base_salary;
                }
                if ('code' in applied || 'kiosk_pin' in applied) {
                    const cred = (await fetchCredenciales([id], { lanzar: true })).get(id);
                    if (!cred) throw usuario('No se pudo leer el código de carné actual para revertirlo. No se canceló nada.');
                    row.code = cred.code;
                    row.kiosk_pin = cred.kiosk_pin;
                }

                const revertPayload = {};
                Object.keys(applied).forEach(k => {
                    if (k.startsWith('_')) return;
                    if (!(k in previous)) return;
                    if (mismoValor(row?.[k], applied[k])) {
                        revertPayload[k] = previous[k] ?? null;
                    }
                });

                if (Object.keys(revertPayload).length > 0) {
                    // Cancelar una novedad de salario devuelve el sueldo al valor
                    // anterior, así que la vuelta necesita la misma llave que la ida.
                    const { dbPayload: revertPlano, protegido: revertProtegido } = partirPorLlave(revertPayload);
                    if (revertProtegido) await guardarDatosProtegidos(existing.employee_id, revertProtegido);
                    const { error: revErr } = Object.keys(revertPlano).length
                        ? await updateEmployeeFields(existing.employee_id, revertPlano)
                        : { error: null };
                    if (revErr) throw revErr;
                    reverted = true;

                    Object.assign(localRevert, revertPayload);
                    if ('branch_id' in revertPayload) localRevert.branchId = revertPayload.branch_id;
                    if ('role_id' in revertPayload) {
                        localRevert.role = revertPayload.role_id
                            ? (get().roles.find(r => String(r.id) === String(revertPayload.role_id))?.name || null)
                            : SIN_ASIGNAR;
                    }
                    if ('status' in revertPayload) {
                        localRevert.effectiveStatus = revertPayload.status === 'ACTIVO' ? 'Activo' : 'Inactivo';
                    }

                    // Cancelar una baja aplicada: restaurar farmacias asignadas y
                    // levantar el ban de las cuentas Auth.
                    if (existing.type === 'TERMINATION' && 'status' in revertPayload) {
                        const prevBranches = previous._employee_branches || [];
                        if (prevBranches.length > 0) {
                            const { error: ebErr } = await insertEmployeeBranches(
                                prevBranches.map(branch_id => ({ employee_id: existing.employee_id, branch_id }))
                            );
                            if (ebErr) throw usuario(`La baja se revirtió pero no se pudieron devolver sus sucursales: ${ebErr.message}`);
                            localRevert.assigned_branch_ids = prevBranches;
                        }
                        try { await cuentaDeAcceso(existing.employee_id, 'enable'); } catch (e) { avisoDeCuenta = e; }
                    }
                }
            }

            const newMeta = {
                ...currentMeta,
                status: 'CANCELLED',
                cancelledAt: new Date().toISOString(),
                cancelReason: reason,
                ...(reverted ? { applyStatus: 'REVERTED' } : {})
            };

            const { error: updateErr } = await updateEmployeeEventMetadata(eventId, newMeta);
            if (updateErr) throw updateErr;

            // Cancelar puede revertir una baja y reabrir una cuenta: tiene que
            // quedar quién lo hizo, no sólo el motivo en la metadata.
            const empCancel = get().employees.find(e => String(e.id) === String(existing.employee_id));
            await get().appendAuditLog('ACCION_RRHH_CANCELADA', existing.employee_id, {
                timeline_title: `Evento RRHH cancelado: ${String(existing.type || '').replace(/_/g, ' ')}`,
                dimension: 'HR',
                branch_id: empCancel?.branchId,
                old_value: existing.type,
                new_value: reason,
                details: { eventId, reverted },
            });

            // Actualizar estado local sin refetch completo
            set((state) => {
                const next = state.employees.map(emp =>
                    String(emp.id) !== String(existing.employee_id) ? emp : {
                        ...emp,
                        ...localRevert,
                        history: (emp.history || []).map(ev =>
                            String(ev.id) !== String(eventId) ? ev : { ...ev, metadata: newMeta }
                        )
                    }
                );
                persistEmployees(next);
                return { employees: next };
            });

            emitir('employee-event-updated', { employeeId: existing.employee_id });
            if (avisoDeCuenta) throw avisoDeCuenta;
            return true;
        } catch (err) {
            // Se relanza: quien cancela tiene que saber POR QUÉ no se canceló.
            // Antes devolvía `false` y la pantalla cerraba el diálogo sin decir nada.
            console.error('Error cancelando evento:', err);
            throw err;
        }
    },

    /**
     * Talento Humano da la lactancia por terminada antes de los 6 meses (RIT
     * Art. 61): guarda en la maternidad el último día con lactancia. La
     * lactancia sigue siendo derivada (`lactancia.js` / `lactancia_hasta`);
     * esto sólo la recorta.
     */
    terminarLactancia: async (eventId, employeeId, ultimoDia) => {
        const { data: existing, error: exErr } = await fetchEmployeeEventMetadata(eventId);
        if (exErr) throw exErr;
        const meta = typeof existing.metadata === 'string' ? JSON.parse(existing.metadata) : (existing.metadata || {});
        if (meta.disabilityType !== 'MATERNIDAD') throw usuario('Esa novedad no es una maternidad.');
        const nueva = { ...meta, lactanciaTerminadaEl: ultimoDia, lactanciaTerminadaRegistradaEl: new Date().toISOString() };
        const { error } = await updateEmployeeEventMetadata(eventId, nueva);
        if (error) throw error;
        const emp = get().employees.find(e => String(e.id) === String(employeeId));
        await get().appendAuditLog('LACTANCIA_TERMINADA', employeeId, {
            timeline_title: 'Lactancia terminada',
            dimension: 'HR',
            branch_id: emp?.branchId,
            new_value: ultimoDia,
            details: { evento: eventId, ultimoDia },
        });
        set((state) => ({
            employees: state.employees.map(e => String(e.id) !== String(employeeId) ? e : {
                ...e,
                history: (e.history || []).map(ev => String(ev.id) !== String(eventId) ? ev : { ...ev, metadata: nueva }),
            }),
        }));
        emitir('employee-event-updated', { employeeId });
        return true;
    },

    editEmployeeEvent: async (eventId, newEventData, employeeId) => {
        try {
            const { data: existing, error: exErr } = await fetchEmployeeEventMetadata(eventId);
            if (exErr) throw exErr;

            const currentMeta = typeof existing.metadata === 'string'
                ? JSON.parse(existing.metadata)
                : (existing.metadata || {});

            const cleanData = { ...newEventData };
            delete cleanData._editingEventId;

            // El orden importa (auditoría 2026-10-14): primero la corrección,
            // DESPUÉS la original pasa a SUPERSEDED. Al revés, si la nueva
            // fallaba —fechas que se cruzan, el tope de plazas, la red— la
            // original quedaba «EDITADO» sin reemplazo: la novedad desaparecía.
            // `excludeEventId` es lo que deja crearla mientras la vieja sigue viva.
            // El archivo: al reabrir la novedad, `file` viene de la metadata
            // (un `{}`, porque un File no sobrevive al JSON). Sólo uno recién
            // elegido en la corrección es un File de verdad, y ése sí se sube.
            // Antes se pasaba `null` siempre y el adjunto nuevo se perdía.
            const archivoNuevo = (typeof File !== 'undefined' && cleanData.file instanceof File) ? cleanData.file : null;
            const newId = await get().registerEmployeeEvent(
                employeeId,
                { ...cleanData, originalEventId: eventId, isEdit: true },
                archivoNuevo,
                {
                    excludeEventId: eventId,
                    skipRefresh: true,
                    previousValues: currentMeta.applyStatus === 'APPLIED' ? currentMeta.previousValues : undefined,
                }
            );

            const { error: supErr } = await updateEmployeeEventMetadata(eventId, {
                ...currentMeta,
                status: 'SUPERSEDED',
                editedAt: new Date().toISOString(),
                supersededBy: newId,
            });
            if (supErr) throw usuario(`La corrección quedó guardada, pero la novedad original sigue vigente: ${supErr.message}. Cancélala desde el historial.`);

            const empEdit = get().employees.find(e => String(e.id) === String(employeeId));
            await get().appendAuditLog('ACCION_RRHH_CORREGIDA', employeeId, {
                timeline_title: `Evento RRHH corregido: ${String(cleanData.type || '').replace(/_/g, ' ')}`,
                dimension: 'HR',
                branch_id: empEdit?.branchId,
                details: { eventoOriginal: eventId, eventoNuevo: newId },
            });

            set((state) => ({
                employees: state.employees.map(emp =>
                    String(emp.id) !== String(employeeId) ? emp : {
                        ...emp,
                        history: (emp.history || []).map(ev =>
                            String(ev.id) !== String(eventId) ? ev : {
                                ...ev,
                                metadata: {
                                    ...(typeof ev.metadata === 'object' ? ev.metadata : {}),
                                    status: 'SUPERSEDED',
                                    editedAt: new Date().toISOString()
                                }
                            }
                        )
                    }
                )
            }));

            emitir('employee-event-updated', { employeeId });
            return newId;
        } catch (err) {
            console.error('Error editando evento:', err);
            throw err;
        }
    },

    // ============================================================================
    // RESTO DE FUNCIONES DEL SLICE 
    // ============================================================================
    addRole: async (name, parentRoleId = null, secondaryParentRoleId = null, scope = 'BRANCH', maxLimit = 99) => {
        const { data, error } = await insertRole({ name, parent_role_id: parentRoleId, secondary_parent_role_id: secondaryParentRoleId, scope, max_limit: maxLimit });
        if (error) throw error;
        emitir('force-history-refresh');
        set((state) => {
            const next = [...state.roles, data];
            almacen.guardar(CACHE_KEYS.ROLES, JSON.stringify(next));
            return { roles: next };
        });
        return data;
    },

    updateRole: async (roleId, name, parentRoleId = null, secondaryParentRoleId = null, scope = 'BRANCH', maxLimit = 99) => {
        const { data, error } = await updateRoleRow(roleId, { name, parent_role_id: parentRoleId, secondary_parent_role_id: secondaryParentRoleId, scope, max_limit: maxLimit });
        if (error) throw error;
        await get().appendAuditLog('EDITAR_CARGO', roleId, {
            timeline_title: `Actualización de Cargo: ${name}`,
            dimension: 'HR',
            new_value: 'Configuración actualizada',
        });
        emitir('force-history-refresh');
        set((state) => {
            // Encima de lo que había: la fila guardada no trae el departamento.
            const next = state.roles.map(r => String(r.id) === String(roleId) ? { ...r, ...data } : r);
            almacen.guardar(CACHE_KEYS.ROLES, JSON.stringify(next));
            return { roles: next };
        });
        return data;
    },


    deleteRole: async (roleId, roleName) => {
        const state = get();
        if (state.employees.some(e => String(e.role_id) === String(roleId) || String(e.secondary_role_id) === String(roleId))) {
            throw new Error("No se puede eliminar: Existen empleados asignados a este cargo.");
        }
        if (state.roles.some(r => r.parent_role_id === roleId || r.secondary_parent_role_id === roleId)) {
            throw new Error("No se puede eliminar: Este cargo es superior (o reporte matricial) de otros niveles.");
        }
        try {
            const { error } = await deleteRoleRow(roleId);
            if (error) throw error;
            await get().appendAuditLog('ELIMINAR_CARGO', roleId, {
                timeline_title: `Eliminación de Cargo: ${roleName}`,
                dimension: 'HR',
                old_value: 'Cargo activo',
                new_value: 'Eliminado del sistema'
            });

            emitir('force-history-refresh');

            set((state) => {
                const next = state.roles.filter(r => r.id !== roleId);
                almacen.guardar(CACHE_KEYS.ROLES, JSON.stringify(next));
                return { roles: next };
            });
            return true;
        } catch (err) {
            console.error("Error eliminando rol:", err);
            return false;
        }
    },

    createAnnouncement: async (announcementData) => {
        try {
            const storedUser = safeJsonParse(almacen.leer("sb_user"));
            const payload = {
                title: announcementData.title,
                message: announcementData.message,
                target_type: announcementData.targetType,
                target_value: announcementData.targetValue,
                priority: announcementData.priority,
                is_archived: false,
                read_by: [],
                created_by: storedUser?.id || null,
                scheduled_for: announcementData.scheduledFor || null,
                // Formato y fijo: con `contenido` la base reescribe `message`
                // con el texto plano. Urgente obliga fijo (lo fuerza la base).
                fijo: announcementData.fijo !== false,
                contenido: announcementData.contenido ?? null,
            };
            const { data, error } = await insertAnnouncement(payload);
            if (error) throw error;
            await get().appendAuditLog('CREAR_AVISO', data.id, {
                timeline_title: `Nuevo Aviso: ${data.title}`,
                dimension: 'OPERATIVE',
                new_value: `Prioridad: ${data.priority}`
            });

            emitir('force-history-refresh');

            // Do NOT manually push to store here — the 'announcements-live' Realtime
            // channel receives the INSERT and adds it. Doing both causes a duplicate
            // when Realtime fires before this set() runs (race condition).
            return { id: data.id, ...data };
        } catch (err) {
            console.error("Error creando aviso:", err);
            throw err;
        }
    },

    updateAnnouncement: async (id, updateData, auditDetails) => {
        const { title, message, targetType, targetValue, priority, scheduledFor, fijo, contenido } = updateData;

        try {
            // Capture current readers before resetting — stored in prev_read_by for transparency
            const currentAnn = get().announcements.find(a => a.id === id);
            const previousReaders = currentAnn?.readBy || [];

            const { data, error } = await updateAnnouncementFull(id, {
                title,
                message,
                target_type: targetType,
                target_value: targetValue,
                priority,
                scheduled_for: scheduledFor || null,
                fijo: fijo !== false,
                contenido: contenido ?? null,
                edited_at: new Date().toISOString(),
                prev_read_by: previousReaders,
                read_by: [],
            });

            if (error) throw error;

            await get().appendAuditLog('EDITAR_AVISO', id, {
                timeline_title: `Aviso Editado: ${title}`,
                dimension: 'OPERATIVE',
                ...auditDetails
            });

            emitir('force-history-refresh');

            set((state) => {
                const next = state.announcements.map((ann) =>
                    ann.id === id
                        ? {
                            ...ann,
                            title: data.title,
                            message: data.message,
                            targetType: data.target_type,
                            targetValue: data.target_value,
                            priority: data.priority,
                            scheduledFor: data.scheduled_for,
                            fijo: data.fijo !== false,
                            contenido: Array.isArray(data.contenido) ? data.contenido : null,
                            imagenes: Array.isArray(data.imagenes) ? data.imagenes : [],
                            readBy: [],
                            prevReadBy: previousReaders,
                            editedAt: data.edited_at
                        }
                        : ann
                );
                almacen.guardar(CACHE_KEYS.ANNOUNCEMENTS, JSON.stringify(next));
                return { announcements: next };
            });

            return data;
        } catch (err) {
            console.error("Error editando aviso:", err);
            throw err;
        }
    },

    deleteAnnouncement: async (id) => {
        try {
            const { error } = await deleteAnnouncementRow(id);
            if (error) throw error;
            await get().appendAuditLog('ELIMINAR_AVISO', id, {
                timeline_title: `Eliminación de Aviso ID: ${id}`,
                dimension: 'OPERATIVE',
                new_value: 'Eliminado permanentemente'
            });

            emitir('force-history-refresh');

            set((state) => {
                const next = state.announcements.filter(a => String(a.id) !== String(id));
                almacen.guardar(CACHE_KEYS.ANNOUNCEMENTS, JSON.stringify(next));
                return { announcements: next };
            });
            return true;
        } catch (err) {
            console.error("Error eliminando aviso:", err);
            return false;
        }
    },

    archiveAnnouncement: async (id) => {
        try {
            const { error } = await updateAnnouncementFields(id, { is_archived: true });
            if (error) throw error;
            await get().appendAuditLog('ARCHIVAR_AVISO', id, {
                timeline_title: `Aviso Archivado ID: ${id}`,
                dimension: 'OPERATIVE',
                new_value: 'Movido al archivo'
            });

            emitir('force-history-refresh');

            set((state) => {
                const next = state.announcements.map(a => String(a.id) === String(id) ? { ...a, isArchived: true } : a);
                almacen.guardar(CACHE_KEYS.ANNOUNCEMENTS, JSON.stringify(next));
                return { announcements: next };
            });
            return true;
        } catch (err) {
            console.error("Error archivando aviso:", err);
            return false;
        }
    },

    addShift: async (shiftData) => {
        try {
            const payload = {
                branch_id: shiftData.branchId,
                name: shiftData.name,
                start_time: `${shiftData.start}:00`,
                end_time: `${shiftData.end}:00`,
                // La pausa alimenticia es del TURNO desde el 2026-08-27: el día
                // la hereda al asignarse, en vez de marcarse celda por celda.
                lunch_start: shiftData.lunchStart ? `${shiftData.lunchStart}:00` : null,
                lunch_minutes: shiftData.lunchMinutes ?? 60,
            };
            const { data, error } = await insertShift(payload);
            if (error) throw error;
            await get().appendAuditLog('CREAR_TURNO_CATALOGO', data.id, {
                timeline_title: `Nuevo Turno Creado: ${data.name}`,
                dimension: 'OPERATIVE',
                branch_id: data.branch_id,
                new_value: `${hora12(data.start_time)} a ${hora12(data.end_time)}`
            });

            emitir('force-history-refresh');

            const newShift = {
                id: data.id, branchId: data.branch_id, name: data.name,
                start: data.start_time.substring(0, 5), end: data.end_time.substring(0, 5),
                lunch_start: data.lunch_start, lunch_minutes: data.lunch_minutes,
            };
            set((state) => {
                const next = [...state.shifts, newShift];
                almacen.guardar(CACHE_KEYS.SHIFTS, JSON.stringify(next));
                return { shifts: next };
            });
            return newShift;
        } catch (err) {
            console.error("Error creando turno:", err);
            throw new Error("Error creando turno");
        }
    },

    deleteShift: async (id) => {
        try {
            const { error } = await deleteShiftRow(id);
            if (error) throw error;
            await get().appendAuditLog('ELIMINAR_TURNO', id, {
                timeline_title: `Turno Eliminado ID: ${id}`,
                dimension: 'OPERATIVE',
                new_value: 'Eliminado permanentemente'
            });

            emitir('force-history-refresh');

            set((state) => {
                const next = state.shifts.filter(s => String(s.id) !== String(id));
                almacen.guardar(CACHE_KEYS.SHIFTS, JSON.stringify(next));
                return { shifts: next };
            });
            return true;
        } catch (err) {
            console.error("Error eliminando turno:", err);
            return false;
        }
    },

    updateShift: async (id, shiftData) => {
        try {
            const antes = get().shifts.find(s => String(s.id) === String(id));
            const { data, error } = await updateShiftRow(id, shiftData);
            if (error) throw error;

            // Cambiarle la hora a un turno del catálogo mueve el horario de
            // TODOS los que lo usan, y hasta el 2026-08-27 no dejaba rastro:
            // `addShift` y `deleteShift` auditaban, ésta no.
            await get().appendAuditLog('EDITAR_TURNO_CATALOGO', String(data.id), {
                timeline_title: `Turno editado: ${data.name}`,
                dimension: 'OPERATIVE',
                branch_id: data.branch_id,
                old_value: antes ? `${hora12(antes.start)} a ${hora12(antes.end)}` : null,
                new_value: `${hora12(data.start_time)} a ${hora12(data.end_time)}`,
            });

            emitir('force-history-refresh');

            set((state) => {
                const next = state.shifts.map(s => String(s.id) === String(id) ? {
                    ...s,
                    branchId: data.branch_id,
                    name: data.name,
                    start: data.start_time.substring(0, 5),
                    end: data.end_time.substring(0, 5),
                    lunch_start: data.lunch_start,
                    lunch_minutes: data.lunch_minutes,
                    is_active: data.is_active
                } : s);
                almacen.guardar(CACHE_KEYS.SHIFTS, JSON.stringify(next));
                return { shifts: next };
            });
            return data;
        } catch (err) {
            throw new Error(err.message);
        }
    },

    archiveShift: async (id) => {
        try {
            const { error } = await setShiftActive(id, false);
            if (error) throw error;
            const t = get().shifts.find(s => String(s.id) === String(id));
            await get().appendAuditLog('ARCHIVAR_TURNO_CATALOGO', String(id), {
                timeline_title: `Turno archivado: ${t?.name || id}`,
                dimension: 'OPERATIVE',
                new_value: 'Fuera del catálogo',
            });

            emitir('force-history-refresh');

            set((state) => {
                const next = state.shifts.map(s => String(s.id) === String(id) ? { ...s, is_active: false } : s);
                almacen.guardar(CACHE_KEYS.SHIFTS, JSON.stringify(next));
                return { shifts: next };
            });
            return true;
        } catch {
            throw new Error("Error al archivar el turno");
        }
    },

    unarchiveShift: async (id) => {
        try {
            const { error } = await setShiftActive(id, true);
            if (error) throw error;
            const t = get().shifts.find(s => String(s.id) === String(id));
            await get().appendAuditLog('REACTIVAR_TURNO_CATALOGO', String(id), {
                timeline_title: `Turno reactivado: ${t?.name || id}`,
                dimension: 'OPERATIVE',
                new_value: 'De vuelta en el catálogo',
            });

            emitir('force-history-refresh');

            set((state) => {
                const next = state.shifts.map(s => String(s.id) === String(id) ? { ...s, is_active: true } : s);
                almacen.guardar(CACHE_KEYS.SHIFTS, JSON.stringify(next));
                return { shifts: next };
            });
            return true;
        } catch {
            throw new Error("Error al reactivar el turno");
        }
    },

    addHoliday: async (datos) => {
        const { data, error } = await insertHoliday(filaDeAsueto(datos));
        if (error) throw error;
        // Un asueto cambia lo que se PAGA ese día (CT Art. 190 y siguientes),
        // así que agregarlo o quitarlo tiene que quedar en la bitácora.
        await get().appendAuditLog('AGREGAR_FERIADO', String(data.id), {
            timeline_title: `Feriado agregado: ${data.name}`,
            dimension: 'HR',
            new_value: resumenDeFeriado(data, get().branches),
        });
        set(state => {
            const next = [...state.holidays, data].sort((a, b) => a.holiday_date.localeCompare(b.holiday_date));
            almacen.guardar(CACHE_KEYS.HOLIDAYS, JSON.stringify(next));
            return { holidays: next };
        });
        return data;
    },

    // Con `motivo` cambia lo que se paga: la base comprueba el cargo y lo anota.
    // Sin él, sólo se corrige el nombre.
    updateHoliday: async (id, datos, motivo = null) => {
        const previo = get().holidays.find(h => String(h.id) === String(id));
        const fila = { branch_ids: null, ...filaDeAsueto(datos) };
        const { data: guardado, error } = motivo ? await cambiarFeriado(id, fila, motivo) : await updateHolidayRow(id, fila);
        if (error) throw error;
        // `cambiar_feriado` devuelve la misma fila de la tabla, pero como json.
        const data = /** @type {any} */ (guardado);
        if (!motivo) await get().appendAuditLog('EDITAR_FERIADO', String(id), {
            timeline_title: `Feriado cambiado: ${data.name}`,
            dimension: 'HR',
            old_value: previo ? resumenDeFeriado(previo, get().branches) : null,
            new_value: resumenDeFeriado(data, get().branches),
        });
        set(state => {
            const next = state.holidays.map(h => String(h.id) === String(id) ? data : h)
                .sort((a, b) => a.holiday_date.localeCompare(b.holiday_date));
            almacen.guardar(CACHE_KEYS.HOLIDAYS, JSON.stringify(next));
            return { holidays: next };
        });
        return data;
    },

    deleteHoliday: async (id, motivo) => {
        // La base comprueba el cargo y el motivo, lo quita y lo anota.
        const { error } = await quitarFeriado(id, motivo);
        if (error) throw error;
        set(state => {
            const next = state.holidays.filter(h => String(h.id) !== String(id));
            almacen.guardar(CACHE_KEYS.HOLIDAYS, JSON.stringify(next));
            return { holidays: next };
        });
    },

    /* Los horarios de UNA sala en UNA semana.
     *
     * Dos cambios, y los dos por el mismo motivo: **una semana vacía y una
     * semana que no cargó se veían igual.**
     *
     *   · El `catch` devolvía `{}`, así que la pantalla quedaba con la semana
     *     en blanco —indistinguible de una semana sin armar— y desde ahí
     *     «Publicar» escribía `schedule_data: {}` sobre TODA la sucursal. Un
     *     corte de red se convertía en un borrado. Ahora devuelve `fallo` y la
     *     vista apaga el botón.
     *   · Bajaba las OCHO salas para pintar una. Hoy el filtro está en la base.
     */
    fetchWeekRosters: async (weekStartDate, branchId) => {
        try {
            if (!branchId) return { rosters: {}, publishedIds: new Set(), borradores: 0 };
            const { data, error } = await fetchHorariosDeLaSemana(weekStartDate, branchId);
            if (error) throw error;

            const rosterMap = {};
            const publishedIds = new Set();
            let borradores = 0;
            (data || []).forEach(r => {
                let parsedSchedule = r.schedule_data;
                if (typeof parsedSchedule === 'string') {
                    try { parsedSchedule = JSON.parse(parsedSchedule); } catch { parsedSchedule = {}; }
                }
                rosterMap[r.employee_id] = parsedSchedule;
                if (r.status === 'PUBLISHED') publishedIds.add(String(r.employee_id));
                else borradores++;
            });

            return { rosters: rosterMap, publishedIds, borradores };
        } catch (err) {
            console.error("Error cargando el roster semanal:", err);
            return { fallo: mensajeAmigable(err, 'No se pudieron cargar los horarios de la semana.') };
        }
    },

    /* Guarda UN día. No pisa los otros ni toca el estado de publicación.
     *
     * Antes la vista llamaba a `upsertWeeklyRoster` de `data/system` a mano,
     * con el roster entero y `status: 'DRAFT'`. Eso hacía tres cosas mal a la
     * vez: despublicaba la semana, se pisaba con otra sesión editando otro día
     * de la misma persona, y **se saltaba la bitácora** — que es lo que hace
     * esta acción y por lo que existe. */
    guardarDiaDeHorario: async (employeeId, weekStartDate, dia, datos) => {
        const { data, error } = await guardarDiaRpc(employeeId, weekStartDate, dia, datos);
        if (error) throw error;
        await get().appendAuditLog('ASIGNAR_TURNO_DIARIO', String(employeeId), {
            timeline_title: 'Horario del día',
            dimension: 'HR',
            new_value: datos?.isOff
                ? `${weekStartDate} · día ${dia}: descanso`
                : `${weekStartDate} · día ${dia}: ${datos?.customStart || '—'} a ${datos?.customEnd || '—'}`,
        });
        return data;
    },

    /* Publica los borradores de una sala y devuelve CUÁNTOS publicó.
     *
     * Antes bajaba los identificadores de la sala al navegador y mandaba un
     * `.in(...)`; hoy el filtro vive donde está el dato. Y es **repetible**: lo
     * que ya estaba publicado no se toca, así que corregir un día y volver a
     * publicar ya no es imposible. */
    publishWeekRosters: async (weekStartDate, branchId) => {
        const { data, error } = await publicarHorariosRpc(weekStartDate, branchId);
        if (error) throw error;
        await get().appendAuditLog('PUBLICAR_HORARIOS', String(branchId), {
            timeline_title: 'Publicación de horarios',
            dimension: 'HR',
            new_value: `Semana del ${weekStartDate} · ${data ?? 0} horario(s)`,
        });
        return data ?? 0;
    },
    // Un evento que escribió una función de la base (una sanción, una
    // rectificación) no pasa por `registerEmployeeEvent`, así que la copia en
    // memoria no se enteraba: la etiqueta «Suspendido» de la ficha y del listado
    // esperaba a la próxima carga del padrón. Se lee la fila y se agrega.
    traerEventoAlHistorial: async (employeeId, eventId) => {
        const { data: fila, error } = await fetchEmployeeEventRow(eventId);
        if (error || !fila) {
            console.warn('traerEventoAlHistorial:', error?.message || 'sin fila');
            return;
        }
        set((state) => {
            const next = state.employees.map(emp => String(emp.id) !== String(employeeId) ? emp : {
                ...emp,
                history: [...(emp.history || []).filter(h => String(h.id) !== String(fila.id)), fila],
            });
            persistEmployees(next);
            return { employees: next };
        });
        emitir('employee-event-updated', { employeeId });
    },

    addDocumentToEvent: async (employeeId, eventId, file) => {
        if (!file) return;
        try {
            // Misma carpeta que en `registerEmployeeEvent`, por lo mismo: la ruta
            // tiene que decir de quién es el documento.
            const url = await get().uploadFileToStorage(file, 'documents', `employees/${employeeId}/eventos`);
            if (!url) throw new Error("Fallo al subir el archivo al storage");

            const { data: newDoc, error } = await insertEmployeeDocument({ employee_id: employeeId, event_id: eventId || null, name: file.name, type: 'UPLOAD', url: url });
            if (error) throw error;

            const empDoc = get().employees.find(e => String(e.id) === String(employeeId));
            await get().appendAuditLog('DOCUMENTO_HISTORICO', employeeId, {
                timeline_title: `Documento RRHH Subido: ${empDoc?.name || ''}`,
                dimension: 'HR',
                branch_id: empDoc?.branchId,
                new_value: file.name,
                file_url: url 
            });

            emitir('force-history-refresh');

            set((state) => {
                const next = state.employees.map(emp => String(emp.id) !== String(employeeId) ? emp : {
                    ...emp,
                    documents: [...(emp.documents || []), newDoc]
                });
                persistEmployees(next);
                return { employees: next };
            });
        } catch (e) {
            // Se relanza: el modal de «Adjuntar soporte» se cerraba igual y la
            // boleta parecía subida.
            console.error("Error subiendo documento al evento:", e);
            throw e;
        }
    },
});
