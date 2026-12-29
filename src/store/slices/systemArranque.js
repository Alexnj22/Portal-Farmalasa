// Lo de esta porción que hace falta para ABRIR el portal. Lo demás vive en
// `systemSlice.js` y se baja al primer uso (ver `porcionesDiferidas.js`).
import { supabase } from '../../supabaseClient';
import { safeJsonParse, CACHE_KEYS, SENSITIVE_FIELDS, persistEmployees } from '../utils';
import { useToastStore } from '../toastStore';
import { conservarMarcas } from './employeeArranque';
import { signStorageUrls } from '../../utils/storageFiles';
import { fetchAllRows } from '../../utils/supabaseUtils';
import { announcementAppliesToUser } from '../../utils/announcementAudience';
import { avisoDeLaBase } from '../../utils/avisoDeLaBase';
import { fireBrowserNotif } from '@plataforma/browserNotif';
import { fetchSalarios, fetchIdentidades } from '../../data/employees';
import { kioscoMarcajesRecientes } from '../../data/kiosco';
import { fetchExpedientes } from '../../data/branches';
import { unirExpediente } from '../../utils/edicionDeSucursal';
import { marcarAvisoLeido, fetchBranchesBasic, leerSucursalesDelPortal } from '../../data/system';
import * as almacen from '@plataforma/almacen';
import { irA } from '@plataforma/navegacion';
import { hoySV, lunesDe } from '../../utils/fecha';
import { persistBranches } from './branchArranque';
import { ordenarSucursales, registrarSucursales } from '../../constants/erp';

export const createSystemArranque = (set, get) => ({
    // 🚨 1. INICIALIZAMOS HOLIDAYS Y EL RESTO (Desde LocalStorage si existe)
    shifts: safeJsonParse(almacen.leer(CACHE_KEYS.SHIFTS), []) || [],
    roles: safeJsonParse(almacen.leer(CACHE_KEYS.ROLES), []) || [],
    // Arranca en `false` a propósito: antes del boot no se sabe si el historial
    // que hay es completo, y la falla segura es preguntar de más, no afirmar de
    // más. Lo pone `fetchBoot`.
    historialCompleto: false,
    announcements: safeJsonParse(almacen.leer(CACHE_KEYS.ANNOUNCEMENTS), []) || [],
    holidays: safeJsonParse(almacen.leer(CACHE_KEYS.HOLIDAYS), []) || [],
    isBootSyncing: false,
    bootStatus: 'idle',
    // Bloque 6.B — status independiente del grupo de datos de empleado
    // (employees_safe + events + documents + rosters + branch_assign),
    // desacoplado del resto de fetchBoot. bootStatus sigue significando
    // "TODO terminó" exactamente igual que antes; employeesStatus resuelve
    // en cuanto el grupo de empleados específicamente termina, sin esperar
    // a holidays/branches/roles/shifts/announcements. Ver StaffManagementView.jsx
    // y EmployeeDetailView.jsx — es el único par de consumidores migrados hoy.
    employeesStatus: 'idle',
    bootPromise: null,
    lastBootAt: null,
    _announcementsChannel: null,

    setShifts: (updater) => set((state) => {
        const next = typeof updater === 'function' ? updater(state.shifts) : updater;
        return { shifts: next };
    }),
    setRoles: (updater) => set((state) => {
        const next = typeof updater === 'function' ? updater(state.roles) : updater;
        return { roles: next };
    }),
    setAnnouncements: (updater) => set((state) => {
        const next = typeof updater === 'function' ? updater(state.announcements) : updater;
        return { announcements: next };
    }),
    setHolidays: (updater) => set((state) => {
        const next = typeof updater === 'function' ? updater(state.holidays) : updater;
        return { holidays: next };
    }),

    resetBootState: () => {
        const ch = get()._announcementsChannel;
        if (ch) supabase.removeChannel(ch);
        set({
            isBootSyncing: false,
            bootStatus: 'idle',
            employeesStatus: 'idle',
            bootPromise: null,
            lastBootAt: null,
            _announcementsChannel: null,
        });
        // En una computadora compartida, las marcas que podía ver una persona no
        // le quedan a la siguiente. Las del marcador se quedan.
        get().olvidarMarcas?.();
        registrarSucursales([]);
    },

    invalidateBoot: () => set({
        bootStatus: 'idle',
        employeesStatus: 'idle',
        bootPromise: null,
    }),

    ensureBootReady: async (force = false) => {
        const state = get();

        if (!force && state.bootStatus === 'ready') return true;
        if (!force && state.bootPromise) return await state.bootPromise;

        return await state.fetchBoot({ force });
    },

    fetchBoot: async ({ force = false } = {}) => {
        const current = get();

        if (!force && current.bootStatus === 'ready') return true;
        if (!force && current.bootPromise) return await current.bootPromise;

        const bootPromise = (async () => {
            set({ isBootSyncing: true, bootStatus: 'loading', employeesStatus: 'loading', marcasDelMarcador: false });

            try {
                // Bloque 6.B — split en dos grupos que arrancan ambos de inmediato
                // (mismo tiempo total de red que antes, cero serialización nueva).
                // Grupo liviano: holidays/branches/roles/shifts/announcements —
                // tablas chicas, sin scope por empleado. Resuelve independiente
                // del grupo de empleados (más abajo), que es el lento/paginado.
                const lightGroupPromise = (async () => {
                    try {
                        const [
                            { data: holidaysData },
                            { data: branchData },
                            { data: rolesData },
                            { data: shiftsData },
                            { data: annData },
                            sucursalesDelPortal,
                        ] = await Promise.all([
                            supabase.from('holidays').select('*').order('holiday_date', { ascending: true }),
                            supabase.from('branches').select('*').order('id', { ascending: true }),
                            // Con el nombre de su departamento. Son dos llaves entre las
                            // mismas tablas: sin decir cuál, la consulta falla.
                            supabase.from('roles').select('*, departamento:departamentos!roles_departamento_id_fkey(nombre)').order('name', { ascending: true }),
                            supabase.from('shifts').select('*'),
                            supabase.from('announcements').select('*').order('created_at', { ascending: false }),
                            leerSucursalesDelPortal(),
                        ]);
                        // Antes de publicar `branches`. Si no se pudo leer, las listas quedan como estaban.
                        if (!sucursalesDelPortal.error) registrarSucursales(sucursalesDelPortal.data);
                        else if (sucursalesDelPortal.error.code !== 'PGRST202') console.error('No se pudo leer la lista de sucursales:', sucursalesDelPortal.error.message);
                        const expedientes = branchData ? await fetchExpedientes() : null;

                        // Holidays
                        if (holidaysData) {
                            set({ holidays: holidaysData });
                            almacen.guardar(CACHE_KEYS.HOLIDAYS, JSON.stringify(holidaysData));
                        }

                        // Branches
                        if (branchData) {
                            const mappedBranches = branchData
                                .map((b) => (expedientes ? unirExpediente(b, expedientes.get(Number(b.id))) : b))
                                .map((b) => ({
                                    ...b,
                                    weeklyHours: b.weekly_hours,
                                    propertyType: /** @type {any} */ (b.settings)?.propertyType || 'OWNED',
                                    rent: /** @type {any} */ (b.settings)?.rent || null,
                                    type: b.type || 'FARMACIA',
                                }));
                            set({ branches: persistBranches(mappedBranches) });
                        }

                        // Roles
                        if (rolesData) {
                            set({ roles: rolesData });
                            almacen.guardar(CACHE_KEYS.ROLES, JSON.stringify(rolesData));
                        }

                        // Shifts
                        if (shiftsData) {
                            const mappedShifts = shiftsData.map((s) => ({
                                id: s.id,
                                branchId: s.branch_id,
                                name: s.name,
                                start: s.start_time.substring(0, 5),
                                end: s.end_time.substring(0, 5),
                                is_active: s.is_active,
                            }));
                            set({ shifts: mappedShifts });
                            almacen.guardar(CACHE_KEYS.SHIFTS, JSON.stringify(mappedShifts));
                        }

                        // Announcements
                        if (annData) {
                            const mappedAnns = annData.map(avisoDeLaBase);
                            set({ announcements: mappedAnns });
                            almacen.guardar(CACHE_KEYS.ANNOUNCEMENTS, JSON.stringify(mappedAnns));
                        }
                    } catch (e) {
                        console.error("🔥 Error cargando datos livianos en fetchBoot:", e.message || e);
                        throw e;
                    }
                })();

                // Grupo empleados: rosters + employees_safe + events + docs +
                // branch_assign. Al terminar, marca employeesStatus:'ready' —
                // señal específica que StaffManagementView.jsx/EmployeeDetailView.jsx
                // usan para permitir abrir "Editar Empleado" con datos sensibles
                // reales (DUI/ISSS/AFP/banco/kiosk_pin), sin esperar al grupo liviano.
                const employeeGroupPromise = (async () => {
                    try {
                        // El lunes de la semana de la SALA, no del reloj del equipo.
                        const weekStartDate = lunesDe(hoySV());

                        // Alcance de datos de empleados: con permiso staff_list.can_view (RRHH/admin)
                        // se carga la empresa completa (comportamiento sin cambios). Sin ese permiso
                        // (self-service — hoy 44 de 47 empleados activos) se escala a "mi sucursal":
                        // las vistas self-service (Home/Perfil/Solicitudes) solo hacen
                        // employees.find(propio) o filtran por branch_id === mi sucursal para el
                        // picker de compañero de cambio de turno — nunca necesitan otra sucursal ni
                        // el historial/documentos de un compañero. Antes TODOS bajaban el roster de
                        // la empresa entera en cada login sin importar su rol. Falla ABIERTO (carga
                        // todo) ante cualquier error de red o rol sin id, para no ocultarle datos a
                        // un admin por un hipo de conexión.
                        const storedUser = safeJsonParse(almacen.leer('sb_user'));
                        const myId = storedUser?.id ?? null;
                        const myBranchId = storedUser?.branchId ?? null;
                        const myRoleId = storedUser?.roleId ?? (Number.isInteger(storedUser?.role) ? storedUser.role : null);

                        // El permiso YA está en memoria: `AuthContext` guarda el mapa
                        // completo de módulos en `sb_role_perms` al resolver el perfil.
                        // Consultarlo por red era un viaje extra que además SERIALIZABA
                        // detrás suyo el tramo más pesado del arranque —las 5 consultas
                        // de empleados— porque este `await` va antes del Promise.all
                        // (§7.6 de AUDITORIA-COMPLETA-2026-07-30). La consulta queda de
                        // respaldo para cuando el caché no esté.
                        // Tres puertas, no una. `staff_list` decide QUÉ EMPLEADOS se ven,
                        // pero el historial y los documentos los gatea la BD con OTRO
                        // permiso desde el cierre del 2026-08-09: `employee_events` pide
                        // `staff_detail` (o el propio) y `employee_documents` pide
                        // `staff_detail`. Pedirlos con `staff_list` no da error — RLS
                        // devuelve sólo las filas propias y la vista queda vacía en
                        // silencio, que es justo el fallo que no se ve. Cada consulta se
                        // acota con el permiso que la BD le va a exigir.
                        //
                        // `schedules` entra en la del historial porque el calendario lo
                        // consume (`emp.history` en ScheduleCalendar/FormPlanificador:
                        // vacaciones e incapacidades marcan los días).
                        let canSeeAllStaff   = true;
                        let canSeeAllHistory = true;
                        let canSeeAllDocs    = true;
                        let permResueltoDelCache = false;
                        try {
                            const cachedPerms = safeJsonParse(almacen.leer('sb_role_perms'));
                            if (cachedPerms && typeof cachedPerms === 'object' && 'staff_list' in cachedPerms) {
                                canSeeAllStaff   = !!cachedPerms.staff_list?.can_view;
                                canSeeAllHistory = !!cachedPerms.staff_detail?.can_view || !!cachedPerms.schedules?.can_view;
                                canSeeAllDocs    = !!cachedPerms.staff_detail?.can_view;
                                permResueltoDelCache = true;
                            }
                        } catch { /* caché corrupto: cae al query de abajo */ }

                        if (!permResueltoDelCache && myRoleId) {
                            try {
                                const { data: perms, error: permError } = await supabase
                                    .from('role_permissions')
                                    .select('module_key,can_view')
                                    .eq('role_id', myRoleId)
                                    .in('module_key', ['staff_list', 'staff_detail', 'schedules']);
                                if (!permError && perms) {
                                    const puede = k => !!perms.find(p => p.module_key === k)?.can_view;
                                    canSeeAllStaff   = puede('staff_list');
                                    canSeeAllHistory = puede('staff_detail') || puede('schedules');
                                    canSeeAllDocs    = puede('staff_detail');
                                }
                            } catch { /* red caída: se queda en true (comportamiento actual) */ }
                        }
                        const scopeToMyBranch  = !canSeeAllStaff && myBranchId != null;
                        const scopeEventsToMe  = !canSeeAllHistory && myId != null;

                        // ── Que el navegador SEPA si su historial está completo ─────
                        //
                        // Cuando `scopeEventsToMe` está encendido, `history` llega
                        // VACÍO para todos menos uno mismo — y un historial vacío es
                        // indistinguible de «esta persona no tiene ausencias». Ahí es
                        // donde el aro de la foto (DESIGN.md §5.4) mentía en silencio:
                        // decía «está» sobre alguien de quien no sabía nada.
                        //
                        // La bandera no arregla el dato, hace algo mejor: lo vuelve una
                        // pregunta que se puede hacer. Con ella, `AvatarConEstado` sabe
                        // cuándo puede confiar en lo que tiene y cuándo tiene que ir a
                        // preguntarle a la base.
                        set({ historialCompleto: !scopeEventsToMe });
                        const scopeDocsToMe    = !canSeeAllDocs && myId != null;

                        // Todas las queries en paralelo — de ~3-4s secuencial a ~600ms
                        // Tablas chicas (<1000 filas garantizadas) con select directo; las que
                        // crecen sin tope (empleados, eventos, documentos, asignaciones) van
                        // paginadas con fetchAllRows para evitar el truncado silencioso de PostgREST.
                        const [
                            { data: rostersData },
                            empData,
                            eventsData,
                            docsData,
                            branchAssignData,
                        ] = await Promise.all([
                            supabase.from('employee_rosters').select('employee_id, schedule_data').eq('week_start_date', weekStartDate).eq('status', 'PUBLISHED'),
                            fetchAllRows(() => {
                                let q = supabase.from('employees_safe').select(`*, main_role:roles!employees_role_id_fkey(id, name), sec_role:roles!employees_secondary_role_id_fkey(id, name)`).order('id', { ascending: true });
                                if (scopeToMyBranch) q = q.eq('branch_id', myBranchId);
                                return q;
                            }),
                            fetchAllRows(() => {
                                let q = supabase.from('employee_events').select('*').order('id', { ascending: true });
                                if (scopeEventsToMe) q = q.eq('employee_id', myId);
                                return q;
                            }),
                            fetchAllRows(() => {
                                let q = supabase.from('employee_documents').select('*').order('id', { ascending: true });
                                if (scopeDocsToMe) q = q.eq('employee_id', myId);
                                return q;
                            }),
                            fetchAllRows(() => supabase.from('employee_branches').select('employee_id, branch_id').order('employee_id', { ascending: true })),
                        ]);

                        // Employees + events + docs (merged)
                        const rosterMap = {};
                        (rostersData || []).forEach((r) => { rosterMap[r.employee_id] = r.schedule_data; });

                        if (empData) {
                            const branchMap = {};
                            (branchAssignData || []).forEach(({ employee_id, branch_id }) => {
                                if (!branchMap[employee_id]) branchMap[employee_id] = [];
                                branchMap[employee_id].push(branch_id);
                            });

                            // ── El código de vendedor, para quien puede ver Ventas ──────
                            //
                            // `employees_safe` dejó de traer `code`: ese valor es la
                            // credencial del carné y con él se entra al portal, así que
                            // publicarlo a toda sesión era publicar la contraseña de todos.
                            //
                            // Pero el MISMO valor es el código de vendedor del ERP —está en
                            // 349,207 facturas— y media docena de pantallas de Ventas
                            // resuelven `cod_vendedor` contra él. Se vuelve a pegar acá, en
                            // UN solo sitio y detrás de su propia puerta (`get_vendedores`
                            // exige `ventas.can_view`), en vez de tocar los quince lugares
                            // que hacen `employees.find(e => e.code === …)`. Quien no ve
                            // Ventas sencillamente no recibe el campo.
                            //
                            // ⚠️ Esto significa que esconder la columna NO convierte al
                            // código en un secreto: quien ve Ventas sigue teniendo el mapa,
                            // y ahí entran los cargos de sala. El arreglo de fondo es darle
                            // al carné un secreto propio, distinto del código de vendedor.
                            //
                            // El `error` NO se descarta: si esta llamada falla, las
                            // pantallas de Ventas dejan de resolver quién vendió y el
                            // síntoma —columnas de vendedor vacías— se lee como si las
                            // ventas no tuvieran vendedor. Un select que falla en silencio
                            // deja lookups vacíos que viven semanas sin detectarse.
                            let codigoPorId = new Map();
                            {
                                const { data: vend, error: vendErr } = await supabase.rpc('get_vendedores');
                                if (vendErr) {
                                    console.error('systemSlice: get_vendedores failed:', vendErr.message);
                                } else {
                                    codigoPorId = new Map((vend || []).map((v) => [v.id, v.code]));
                                }
                            }

                            const mappedEmployees = empData.map((e) => {
                                const myHistory = eventsData ? eventsData.filter((ev) => String(ev.employee_id) === String(e.id)) : [];
                                const myDocs = docsData ? docsData.filter((d) => String(d.employee_id) === String(e.id)) : [];
                                const mySchedule = rosterMap[e.id] || {};

                                return {
                                    ...e,
                                    code: codigoPorId.get(e.id),
                                    branchId: e.branch_id,
                                    hireDate: e.hire_date,
                                    birthDate: e.birth_date,
                                    cumpleMesDia: e.cumple_mes_dia,
                                    photo: e.photo_url,
                                    attendance: Array.isArray(e.attendance) ? e.attendance : [],
                                    history: myHistory,
                                    documents: myDocs,
                                    weeklySchedule: mySchedule,
                                    role_id: e.role_id,
                                    secondary_role_id: e.secondary_role_id,
                                    role: e.main_role?.name || null,
                                    secondary_role: e.sec_role?.name || null,
                                    assigned_branch_ids: branchMap[e.id] || [],
                                };
                            });

                            // Fotos: bucket empleados es privado — `photo` lleva la URL firmada
                            // (12h, se renueva en cada boot); `photo_url` queda CRUDO como
                            // identificador de BD (nunca guardar la firmada).
                            try {
                                const photoMap = await signStorageUrls(mappedEmployees.map(e => e.photo_url).filter(Boolean));
                                mappedEmployees.forEach(e => {
                                    if (e.photo_url) e.photo = photoMap.get(e.photo_url) || e.photo_url;
                                });
                            } catch { /* fallback: photo queda con la URL cruda */ }

                            // Los datos de dinero ya NO vienen con la fila: salieron de
                            // `employees_safe` el 2026-08-23 porque el módulo que decía
                            // gatearlos no gateaba nada. Se piden aparte y el SERVIDOR
                            // decide — sin la llave la respuesta viene vacía, así que acá
                            // no hay que consultar ningún permiso.
                            //
                            // Se fusionan en el store en vez de pedirse en cada pantalla
                            // para no tocar los ocho sitios que leen `base_salary`
                            // (Nómina, la boleta, el expediente, la novedad, la
                            // recontratación). Para quien no tiene la llave quedan en
                            // `null`, que es lo que esos sitios ya saben mostrar.
                            try {
                                const salarios = await fetchSalarios(mappedEmployees.map(e => e.id));
                                {
                                    mappedEmployees.forEach(e => {
                                        const s = salarios.get(e.id);
                                        // Misma marca que `identidad_conocida`, y hace falta por
                                        // lo mismo: sin la llave `staff_salary` la función
                                        // devuelve CERO filas, y `base_salary` en `null` es
                                        // indistinguible de «esta persona no tiene sueldo
                                        // cargado». Generar la quincena sobre esa diferencia
                                        // escribiría 46 renglones en cero. La fila SÍ vuelve
                                        // cuando hay llave aunque el sueldo esté vacío, que es
                                        // justamente lo que hace útil la marca.
                                        e.salario_conocido = !!s;
                                        if (s) {
                                            e.base_salary   = s.base_salary;
                                            e.bank_name     = s.bank_name;
                                            e.account_number = s.account_number;
                                        }
                                    });
                                }
                            } catch (e) {
                                // Que falle la consulta de salarios NO puede dejar al portal
                                // sin empleados: se sigue con la lista, sin los montos.
                                console.warn('fetchBoot: no se pudieron traer los salarios:', e?.message || e);
                            }

                            // La identidad previsional (DUI, documento alterno, ISSS, AFP)
                            // salió de la vista el 2026-08-24 y sigue el mismo camino, con
                            // una diferencia: el servidor devuelve SIEMPRE lo propio,
                            // aunque quien mira no tenga la llave del expediente. Por eso
                            // «Mi perfil» sigue mostrando el documento de uno sin consultar
                            // ningún permiso acá.
                            //
                            // ── Y que el navegador SEPA si le contestaron ──────────────
                            // Misma decisión que `historialCompleto` unas líneas más
                            // arriba, por el mismo motivo: sin la llave estos campos
                            // llegan `undefined`, que es INDISTINGUIBLE de «esta persona
                            // no tiene DUI». El listado de personal acusaba de «Faltan 2
                            // datos» a las 48 fichas por eso.
                            //
                            // La marca es POR PERSONA y no una bandera global: la función
                            // devuelve SIEMPRE la fila propia, así que quien no tiene la
                            // llave igual sabe de sí mismo. Y se pone desde la fila que
                            // volvió —no desde el permiso— porque una fila que volvió con
                            // todo en `null` sí es un dato que falta, y ésa es justamente
                            // la diferencia que hay que poder decir.
                            try {
                                const identidades = await fetchIdentidades(mappedEmployees.map(e => e.id));
                                mappedEmployees.forEach(e => {
                                    const i = identidades.get(e.id);
                                    e.identidad_conocida = !!i;
                                    if (i) {
                                        e.dui                   = i.dui;
                                        e.alt_identity_document = i.alt_identity_document;
                                        e.isss_number           = i.isss_number;
                                        e.afp_number            = i.afp_number;
                                        // Art. 23 nº2: el lugar y la fecha de expedición
                                        // son parte del MISMO dato que el número, así que
                                        // llegan por acá y no por `employees_safe` —
                                        // igual que el número. Sin estas dos líneas el
                                        // expediente los pediría de nuevo en cada
                                        // edición aunque ya estuvieran guardados.
                                        e.dui_lugar_expedicion  = i.dui_lugar_expedicion;
                                        e.dui_fecha_expedicion  = i.dui_fecha_expedicion;
                                        // El vencimiento viene en la misma respuesta y se
                                        // dejaba caer: la edición lo mostraba vacío aunque
                                        // estuviera guardado.
                                        e.dui_fecha_vencimiento = i.dui_fecha_vencimiento;
                                    }
                                });
                            } catch (e) {
                                console.warn('fetchBoot: no se pudo traer la identidad:', e?.message || e);
                            }

                            // Las marcas que ya se leyeron no se pisan: ver
                            // `conservarMarcas` (la carrera con la vista).
                            set((state) => {
                                const next = conservarMarcas(mappedEmployees, state);
                                persistEmployees(next);
                                return { employees: next };
                            });
                        }

                        set({ employeesStatus: 'ready' });
                    } catch (e) {
                        console.error("🔥 Error cargando datos de empleados en fetchBoot:", e.message || e);
                        set({ employeesStatus: 'error' });
                        throw e;
                    }
                })();

                await Promise.all([lightGroupPromise, employeeGroupPromise]);

                const bootedAt = new Date().toISOString();
                almacen.guardar(CACHE_KEYS.AT, bootedAt);

                set({
                    bootStatus: 'ready',
                    lastBootAt: bootedAt,
                });

                // ── Real-time: escuchar inserts/updates en announcements ──────────
                // Solo suscribir una vez — si ya hay canal activo, no crear otro
                if (!get()._announcementsChannel) {
                    const mapAnn = avisoDeLaBase;

                    /* Nombre ÚNICO por arranque. `supabase.channel(nombre)` devuelve el
                     * canal que ya exista con ese nombre, y `removeChannel` (en
                     * `resetBootState`) cierra de forma asíncrona: si el arranque se
                     * repite antes —la sesión se renovó, la app volvió del fondo— se
                     * recibía el canal VIEJO, ya suscrito, y `.on()` lanzaba «cannot
                     * add postgres_changes callbacks … after subscribe()», que tumbaba
                     * `fetchBoot` entero. El nombre no importa para postgres_changes. */
                    const channel = supabase
                        .channel(`announcements-live-${Date.now()}`)
                        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'announcements' }, (payload) => {
                            const a = payload.new;
                            if (a.is_archived) return;
                            if (a.scheduled_for && new Date(a.scheduled_for) > new Date()) return;
                            set(state => {
                                if (state.announcements.some(ann => String(ann.id) === String(a.id))) return state;
                                return { announcements: [mapAnn(a), ...state.announcements] };
                            });
                            // Aviso al usuario, si le aplica (cualquier target_type).
                            //
                            // Este es el ÚNICO suscriptor que avisa desde el
                            // 2026-08-01. `useSyncMonitor` escuchaba el mismo INSERT
                            // y también hacía toast, con otro texto: como el store de
                            // toasts tiene un solo espacio, el que se veía dependía de
                            // cuál llegara última. Se quedó éste porque además mantiene
                            // la lista de avisos, y heredó la notificación del sistema
                            // operativo que salía de allá.
                            try {
                                const u = JSON.parse(almacen.leer('sb_user') || '{}');
                                if (announcementAppliesToUser(a, u, get().roles)) {
                                    const urgente = a.priority === 'URGENT';
                                    const titulo  = urgente ? 'Aviso urgente' : (a.title || 'Nuevo aviso');
                                    // `humano: true` — el cuerpo lo escribió RRHH, no una máquina.
                                    useToastStore.getState().showToast(
                                        titulo, a.message, urgente ? 'error' : 'info', 3500, { humano: true },
                                    );
                                    fireBrowserNotif(
                                        `Farmalasa · ${titulo}`,
                                        a.message || a.title || 'Tienes un aviso nuevo',
                                        `announcement-${a.id}`,
                                        () => { irA('/mis-avisos'); },
                                    );
                                }
                            } catch { /* ignore */ }
                        })
                        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'announcements' }, (payload) => {
                            const a = payload.new;
                            set(state => ({
                                announcements: state.announcements.map(existing =>
                                    existing.id === a.id ? { ...existing, ...mapAnn(a) } : existing
                                ),
                            }));
                        })
                        .subscribe();

                    set({ _announcementsChannel: channel });
                }

                return true;
            } catch (e) {
                console.error("🔥 Error crítico en fetchBoot:", e.message || e);
                set({ bootStatus: 'error' });
                return false;
            } finally {
                set({
                    isBootSyncing: false,
                    bootPromise: null,
                });
            }
        })();

        set({ bootPromise });
        return await bootPromise;
    },

    markAnnouncementAsRead: async (announcementId, employeeId) => {
        try {
            const state = get();
            const ann = state.announcements.find(a => String(a.id) === String(announcementId));
            if (!ann) return false;
            if (ann.readBy.some(r => String(typeof r === 'object' ? r.employeeId : r) === String(employeeId))) return true;

            // La escritura la hace el servidor, no este UPDATE: ver
            // `marcarAvisoLeido` en src/data/system.js. La marca local se
            // arma igual para pintar la pantalla sin esperar la vuelta, pero
            // sólo se aplica si el servidor confirmó.
            const updatedReadBy = [...(ann.readBy || []), { employeeId: String(employeeId), readAt: new Date().toISOString() }];
            const { error } = await marcarAvisoLeido(announcementId);
            if (error) throw error;

            set((state) => {
                const next = state.announcements.map(a => String(a.id) === String(announcementId) ? { ...a, readBy: updatedReadBy } : a);
                almacen.guardar(CACHE_KEYS.ANNOUNCEMENTS, JSON.stringify(next));
                return { announcements: next };
            });
            return true;
        } catch (error) {
            console.error("Error marcando aviso como leído:", error);
            return false;
        }
    },

    fetchKioskBoot: async () => {
        try {
            const { data: bData } = await fetchBranchesBasic();
            if (bData) {
                set({ branches: persistBranches(bData) });
            }

            const kioskConfigStr = almacen.leer('kiosk_config');
            if (!kioskConfigStr) return false;

            const config = JSON.parse(kioskConfigStr);
            const weekStartDate = lunesDe(hoySV());

            const { data, error } = /** @type {{ data: any, error: any }} */ (await supabase.rpc('get_kiosk_boot_payload', {
                p_device_id: config.deviceId,
                p_device_token: config.deviceToken,
                p_week_start: weekStartDate
            }));

            if (error) throw error;

            if (data) {
                // El respaldo pide las MISMAS dos columnas que el payload, y no
                // la fila entera. En el kiosco nadie tiene sesión, y desde el
                // 2026-08-31 `anon` sólo tiene permiso sobre `id` y `name`:
                // pedir `*` acá devolvería *permission denied* justo en el
                // camino que existe para cuando algo ya salió mal. El kiosco
                // sólo lee `b.id` y `b.name` (useTimeClockEngine), así que no
                // se pierde nada.
                if (!data.branches) {
                    const { data: bData } = await fetchBranchesBasic();
                    if (bData) set({ branches: ordenarSucursales(bData) });
                }

                // 🚨 CARGAMOS LOS ASUETOS PARA EL KIOSCO TAMBIÉN
                if (data.holidays) {
                    set({ holidays: data.holidays });
                    almacen.guardar(CACHE_KEYS.HOLIDAYS, JSON.stringify(data.holidays));
                }

                const mappedShifts = (data.shifts || []).map(s => ({
                    id: s.id,
                    branchId: s.branch_id,
                    name: s.name,
                    start: s.start_time.substring(0, 5),
                    end: s.end_time.substring(0, 5)
                }));

                const nowISO = new Date().toISOString();

                const mappedAnnouncements = (data.announcements || [])
                    .filter(a => !a.is_archived && (!a.scheduled_for || a.scheduled_for <= nowISO))
                    .map(avisoDeLaBase);

                let mappedEmployees = (data.employees || []).map(e => ({
                    ...e,
                    weeklySchedule: e.weekly_roster
                }));

                // Merge cross-branch coverage employees so the kiosk recognises them
                try {
                    // La sucursal sale del dispositivo, no de `config.branchId`:
                    // la firma vieja aceptaba cualquier branch_id sin credencial
                    // y devolvía el padrón con sus PIN (migración
                    // 20260806001444). Mismo par device_id/token que el boot.
                    const { data: coverageEmps, error: covErr } = /** @type {{ data: any, error: any }} */ (await supabase.rpc(
                        'get_kiosk_coverage_employees',
                        {
                            p_device_id: config.deviceId,
                            p_device_token: config.deviceToken,
                            p_week_start: weekStartDate
                        }
                    ));
                    if (!covErr && Array.isArray(coverageEmps) && coverageEmps.length > 0) {
                        const existingIds = new Set(mappedEmployees.map(e => e.id));
                        const mapped = coverageEmps
                            .filter(e => !existingIds.has(e.id))
                            .map(e => ({ ...e, weeklySchedule: e.weekly_roster }));
                        mappedEmployees = [...mappedEmployees, ...mapped];
                    }
                } catch { /* non-fatal */ }

                // Fotos firmadas para el kiosco (bucket empleados privado)
                try {
                    const photoMap = await signStorageUrls(mappedEmployees.map(e => e.photo_url).filter(Boolean));
                    mappedEmployees.forEach(e => {
                        if (e.photo_url) e.photo = photoMap.get(e.photo_url) || e.photo_url;
                    });
                } catch { /* fallback */ }

                set({
                    shifts: mappedShifts,
                    announcements: mappedAnnouncements,
                    employees: mappedEmployees,
                    branches: ordenarSucursales(data.branches),
                    attendanceLoaded: false,
                    marcasDelMarcador: true,
                });

                almacen.guardar(CACHE_KEYS.SHIFTS, JSON.stringify(mappedShifts));
                almacen.guardar(CACHE_KEYS.ANNOUNCEMENTS, JSON.stringify(mappedAnnouncements));
                const safeKioskEmployees = mappedEmployees.map(emp => {
                    const safeEmp = { ...emp };
                    SENSITIVE_FIELDS.forEach(f => delete safeEmp[f]);
                    return safeEmp;
                });
                almacen.guardar(CACHE_KEYS.EMPLOYEES, JSON.stringify(safeKioskEmployees));

                // Auditoría 2026-07-29 (S1-ter): acá se guardaban los PIN de los
                // supervisores EN CLARO en el disco de cada tablet, para que la
                // autorización siguiera funcionando sin conexión. Sumado a que
                // get_kiosk_boot_payload los repartía al rol `anon`, cada kiosco
                // tenía las credenciales de su sucursal en memoria y en disco.
                //
                // La verificación es server-side (verify_kiosk_authorization) y
                // el caso offline lo cubre la ventana de gracia de
                // utils/kioskGrace.js, que solo guarda ids y fechas — nunca
                // material de la credencial.
                almacen.borrar('kiosk_supervisor_pins');

                if (data.branches) {
                    almacen.guardar(CACHE_KEYS.BRANCHES, JSON.stringify(data.branches));
                }

                // Los marcajes de ayer y hoy, para que el kiosco sepa en qué
                // punto de su jornada está cada persona después de recargar.
                //
                // Acá se llamaba a `loadAttendanceLastDays(1)`, que lee la tabla
                // `attendance` directo. Sin sesión esa lectura la rechaza la
                // policy (`permission denied for function auth_employee_id`), y
                // el kiosco arrancaba creyendo que nadie había marcado nunca:
                // todo escaneo resolvía «entrada», incluida la salida.
                const { marcajes } = await kioscoMarcajesRecientes();
                get().mergeKioskAttendance(marcajes);
            }

            return true;
        } catch (error) {
            console.error("Error en Kiosk Boot:", error);
            return false;
        }
    },
});
