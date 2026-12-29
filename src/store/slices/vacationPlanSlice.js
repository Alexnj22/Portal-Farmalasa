import { supabase } from '../../supabaseClient';
import { notifyEmployees } from '../../utils/notify';
import {
    fetchVacationHeaders as fetchVacationHeadersData, avanzarPlanDeVacaciones, fetchVacationChangeRequests as fetchVacationChangeRequestsData,
    updateVacationPlan, fetchVacationPlans as fetchVacationPlansData, fetchOverlappingVacationPlans,
    insertVacationPlan,
} from '../../data/vacationPlans';
import { SUPABASE_URL } from '@plataforma/config';
import { fechaTexto, fechaNumerica } from '../../utils/fecha';
import { motivoSinPrestacion } from '../../utils/contrato';

let turnoDePlanes = 0;
let enPantalla = null; // { year, branchId }: lo último que pidió la pantalla

const fmtDate = (d) => (d ? fechaTexto(d, { day: '2-digit', month: 'long', year: 'numeric' }) : '—');
const avisarConfirmadas = (plan) => notifyEmployees([String(plan.employee_id)], {
    type: 'REQUEST_DECIDED',
    title: '🌴 Vacaciones confirmadas',
    body: `Tus vacaciones están confirmadas del ${fmtDate(plan.start_date)} al ${fmtDate(plan.end_date)} (${plan.days} días).`,
    link: '/mis-documentos?tab=SOLICITUDES',
    push: true,
    metadata: { status: 'APPROVED', startDate: plan.start_date, endDate: plan.end_date, days: plan.days },
});

export const createVacationPlanSlice = (set, get) => ({
    vacationPlans: [],
    isLoadingVacationPlans: false,
    vacationHeaders: [],         // { id, year, status, ai_generated }
    isGeneratingPlan: false,
    vacationChangeRequests: [],  // pending approval_requests type=VACATION_CHANGE

    fetchVacationHeaders: async () => {
        const { data, error } = await fetchVacationHeadersData();
        if (error) { console.error('fetchVacationHeaders:', error); set({ vacationHeadersError: error }); return []; }
        set({ vacationHeaders: data || [], vacationHeadersError: null });
        return data || [];
    },

    /**
     * Pre-aprueba (`PRE_APPROVED`) o confirma (`CONFIRMED`) el plan del año. La
     * base mueve las vacaciones y el encabezado juntos, o nada. Al confirmar, a
     * cada quien le llega su aviso.
     * @returns {Promise<{ ok: boolean, cuantos?: number, error?: any }>}
     */
    avanzarPlan: async (headerId, a) => {
        const { data, error } = await avanzarPlanDeVacaciones(headerId, a);
        if (error) { console.error('avanzarPlan:', error); return { ok: false, error }; }
        const movidos = Array.isArray(data) ? data : [];
        const ids = new Set(movidos.map(p => p.id));
        set(state => ({
            vacationHeaders: state.vacationHeaders.map(h => (h.id === headerId ? { ...h, status: a } : h)),
            vacationPlans: state.vacationPlans.map(vp => (ids.has(vp.id) ? { ...vp, status: a } : vp)),
        }));
        // Un plan de vacaciones es un derecho laboral con fechas: quién lo movió
        // y cuándo tiene que poder reconstruirse.
        await get().appendAuditLog('CAMBIAR_ESTADO_PLAN_VACACIONES', headerId, { estado: a, cuantos: movidos.length });
        if (a === 'CONFIRMED') await Promise.all(movidos.map(p => avisarConfirmadas(p).catch(e => console.error('aviso de vacaciones:', e))));
        return { ok: true, cuantos: movidos.length };
    },

    generateAIPlan: async (year) => {
        set({ isGeneratingPlan: true });
        try {
            const { data: { session } } = await supabase.auth.getSession();
            const res = await fetch(`${SUPABASE_URL}/functions/v1/generate-vacation-plan`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${session?.access_token}`,
                },
                body: JSON.stringify({ year }),
            });
            const json = await res.json();
            if (json.error) throw new Error(json.error);
            // Se relee lo que está en pantalla: mientras generaba se pudo elegir otro año.
            const ver = enPantalla ?? { year, branchId: null };
            await get().fetchVacationHeaders();
            await get().fetchVacationPlans(ver.year, ver.branchId);
            return { success: true, count: json.count };
        } catch (err) {
            console.error('generateAIPlan:', err);
            return { success: false, error: err.message };
        } finally {
            set({ isGeneratingPlan: false });
        }
    },

    fetchVacationChangeRequests: async (year) => {
        // Devuelve el ARRAY —ya paginado—, y `null` si falló la primera página
        // (el motivo ya quedó en consola).
        const data = await fetchVacationChangeRequestsData();
        if (data === null) {
            const error = new Error('No se pudieron leer los cambios de vacaciones');
            console.error('fetchVacationChangeRequests: no se pudo cargar');
            set({ vacationChangeRequests: [], vacationChangesError: error });
            return [];
        }
        const employees = get().employees || [];
        const enriched = (data || [])
            .filter(r => r.metadata?.year === year)
            .map(r => ({
                ...r,
                employee: employees.find(e => String(e.id) === String(r.employee_id)) || null,
            }));
        set({ vacationChangeRequests: enriched, vacationChangesError: null });
        return enriched;
    },

    fetchVacationPlans: async (year, branchId = null) => {
        const turno = ++turnoDePlanes;
        enPantalla = { year, branchId };
        set({ isLoadingVacationPlans: true });
        try {
            const { data, error } = await fetchVacationPlansData(year, branchId);
            if (turno !== turnoDePlanes) return []; // ya se eligió otro año o sucursal
            if (error) throw error;
            const employees = get().employees || [];
            const branches  = get().branches  || [];
            const enriched = (data || []).map(vp => ({
                ...vp,
                employee: employees.find(e => String(e.id) === String(vp.employee_id)) || null,
                branch:   branches.find(b  => String(b.id) === String(vp.branch_id))  || null,
            }));
            set({ vacationPlans: enriched, vacationError: null, isLoadingVacationPlans: false });
            return enriched;
        } catch (err) {
            console.error('Error fetching vacation plans:', err);
            // Se vacía: si no, quedaban los planes del año o la sucursal anterior.
            set({ vacationPlans: [], vacationError: err, isLoadingVacationPlans: false });
            return [];
        }
    },

    createVacationPlan: async (planData) => {
        try {
            const employees = get().employees || [];
            const emp = employees.find(e => String(e.id) === String(planData.employee_id));

            const noLleva = motivoSinPrestacion(emp, 'vacaciones');
            if (noLleva) throw new Error(`${noLleva}.`);

            let metadata = planData.metadata || {};

            // Registrar antigüedad al momento de la asignación
            if (emp?.hire_date) {
                const hireDate  = new Date(emp.hire_date      + 'T12:00:00');
                const startDate = new Date(planData.start_date + 'T12:00:00');
                const yearsWorked = (startDate - hireDate) / (1000 * 60 * 60 * 24 * 365.25);

                if (yearsWorked < 1) {
                    // Asignación anticipada — se guarda como advertencia en metadata
                    metadata = { ...metadata, earlyAssignment: true, yearsWorkedAtAssignment: Math.round(yearsWorked * 100) / 100 };
                } else {
                    metadata = { ...metadata, earlyAssignment: false, yearsWorkedAtAssignment: Math.round(yearsWorked * 100) / 100 };
                }
            }

            // Validar ventana tras el aniversario (Art. 182 Código de Trabajo): 4 meses
            // si la plantilla tiene 100 trabajadores o menos, 6 meses si supera los 100.
            // (Antes hardcodeado a 3 meses — más restrictivo de lo que la ley permite,
            // bloqueaba asignaciones válidas.)
            if (emp?.hire_date) {
                const activeHeadcount = employees.filter(e => e.status === 'ACTIVO' || e.status === 'ACTIVE').length;
                const windowMonths = activeHeadcount > 100 ? 6 : 4;
                // El aniversario que cuenta es el último ya llegado, no el del
                // año de inicio: ver `ventanaDeVacaciones`. Por `import()`: sólo
                // hace falta al asignar, y la pantalla de vacaciones ya la trae;
                // en el arranque la bajaba todo el mundo (2026-10-24).
                const { ventanaDeVacaciones } = await import('../../utils/planDeVacaciones');
                const ventana = ventanaDeVacaciones(emp.hire_date, planData.start_date, windowMonths);
                if (ventana && !ventana.dentro) {
                    throw new Error(`WINDOW_ERROR: Las vacaciones deben asignarse dentro de los ${windowMonths} meses posteriores al aniversario (${fechaNumerica(ventana.desde)} — ${fechaNumerica(ventana.hasta)}).`);
                }
            }

            // Validar solapamiento en misma sucursal. Por FECHAS y no por `year`
            // (un plan de 2026 que termina el 5-ene-2027 no lo veía uno de 2027),
            // y con su `error`: si la lectura fallaba se aceptaba cualquier plan
            // (auditoría 2026-10-21).
            const { data: existing, error: overlapErr } = await fetchOverlappingVacationPlans(
                planData.branch_id, planData.start_date, planData.end_date);
            if (overlapErr) throw new Error(`No se pudo comprobar si las fechas se cruzan con otro plan: ${overlapErr.message}`);

            const hasOverlap = (existing || []).some(vp => {
                if (String(vp.employee_id) === String(planData.employee_id)) return false;
                return planData.start_date <= vp.end_date && planData.end_date >= vp.start_date;
            });

            if (hasOverlap) {
                throw new Error('OVERLAP_ERROR: Ya existe un plan de vacaciones en esas fechas para esta sucursal. No pueden solaparse.');
            }

            const { data, error } = await insertVacationPlan({
                year:        planData.year,
                employee_id: planData.employee_id,
                branch_id:   planData.branch_id,
                start_date:  planData.start_date,
                end_date:    planData.end_date,
                start_time:  planData.start_time || null,
                end_time:    planData.end_time || null,
                days:        planData.days || 15,
                status:      'PLANNED',
                notes:       planData.notes || null,
                metadata:    metadata,
                created_by:  planData.created_by,
            });

            if (error) throw error;

            await get().appendAuditLog('CREAR_PLAN_VACACIONES', data?.id ?? null, {
                empleado_id: planData.employee_id, sucursal_id: planData.branch_id,
                desde: planData.start_date, hasta: planData.end_date, dias: planData.days || 15,
            });

            const employees2 = get().employees || [];
            const branches2  = get().branches  || [];
            const enriched = {
                ...data,
                employee: employees2.find(e => String(e.id) === String(data.employee_id)) || null,
                branch:   branches2.find(b  => String(b.id) === String(data.branch_id))  || null,
            };

            set(state => ({ vacationPlans: [...state.vacationPlans, enriched] }));
            return enriched;
        } catch (err) {
            console.error('Error creating vacation plan:', err);
            throw err;
        }
    },

    updateVacationPlan: async (planId, updates) => {
        try {
            const currentPlan = get().vacationPlans.find(vp => vp.id === planId);
            const existingMeta = currentPlan?.metadata || {};

            // First edit: snapshot original dates into metadata
            const metadata = existingMeta.original_start_date
                ? existingMeta
                : {
                    ...existingMeta,
                    original_start_date: currentPlan?.start_date,
                    original_end_date:   currentPlan?.end_date,
                    original_days:       currentPlan?.days,
                    edited_at:           new Date().toISOString(),
                  };

            const { data, error } = await updateVacationPlan(planId, {
                start_date:  updates.start_date,
                end_date:    updates.end_date,
                start_time:  updates.start_time || null,
                end_time:    updates.end_time || null,
                days:        updates.days,
                notes:       updates.notes ?? null,
                metadata,
                updated_at:  new Date().toISOString(),
            }, true);
            if (error) throw error;
            set(state => ({
                vacationPlans: state.vacationPlans.map(vp =>
                    vp.id === planId ? { ...vp, ...data, employee: vp.employee, branch: vp.branch } : vp
                ),
            }));
            // `metadata.original_*` guarda las fechas de ANTES, pero sólo las de
            // la primera edición: la segunda las pisa. El registro es lo único
            // que conserva la cadena entera.
            await get().appendAuditLog('EDITAR_PLAN_VACACIONES', planId, {
                desde: updates.start_date, hasta: updates.end_date, dias: updates.days,
                desde_anterior: currentPlan?.start_date, hasta_anterior: currentPlan?.end_date,
            });
            return true;
        } catch (err) {
            console.error('Error updating vacation plan:', err);
            return false;
        }
    },

    updateVacationPlanStatus: async (planId, status) => {
        try {
            const { data: guardado, error } = await updateVacationPlan(planId, { status, updated_at: new Date().toISOString() }, true);
            if (error) throw error;

            if (status === 'CONFIRMED') {
                // Las fechas que quedaron en la base: pudieron cambiar con la pantalla abierta.
                const plan = guardado ?? get().vacationPlans.find(vp => vp.id === planId);
                if (plan?.employee_id) await avisarConfirmadas(plan).catch(e => console.error('aviso de vacaciones:', e));
            }

            set(state => ({
                vacationPlans: state.vacationPlans.map(vp =>
                    vp.id === planId ? { ...vp, ...(guardado ?? {}), status } : vp
                ),
            }));
            await get().appendAuditLog('CAMBIAR_ESTADO_PLAN_VACACIONES', planId, { estado: status });
            return true;
        } catch (err) {
            console.error('Error updating vacation plan:', err);
            return false;
        }
    },

    deleteVacationPlan: async (planId) => {
        try {
            const { error } = await updateVacationPlan(planId, { status: 'CANCELLED', updated_at: new Date().toISOString() }, true);
            if (error) throw error;
            set(state => ({
                vacationPlans: state.vacationPlans.map(vp =>
                    vp.id === planId ? { ...vp, status: 'CANCELLED' } : vp
                ),
            }));
            // «Eliminar» acá es marcar CANCELLED: la fila se queda y la fecha
            // desaparece de la vista. Sin registro, un plan que dejó de existir
            // para el empleado no tiene autor.
            await get().appendAuditLog('CANCELAR_PLAN_VACACIONES', planId, {});
            return true;
        } catch (err) {
            console.error('Error deleting vacation plan:', err);
            return false;
        }
    },
});
