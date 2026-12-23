import { createClient } from "npm:@supabase/supabase-js@2";
import { checkCronSecret, getCorsHeaders, requireActiveEmployeeUser } from "../_shared/security.ts";
import {
  ABRE_TRAMO, CST_OFFSET_MS, mondayOfWeek,
  consolidarDia, repartirExtra, sinSalidasReemplazadas, turnoEnInstantes, type MarcaConDetalle,
} from "../_shared/tiempoTrabajado.ts";

// La matemática pura (descansos, reparto nocturno, tramos, tardanza) vive en
// `_shared/tiempoTrabajado.ts`, con pruebas, y la pantalla de auditoría usa la
// MISMA tardanza. Acá queda sólo lo que habla con la base.

interface DayException {
  date: string;
  customStart?: string;
  customEnd?: string;
  lunchTime?: string;
  lactationTime?: string;
  note?: string;
}

// Yesterday in El Salvador (UTC-6)
function yesterdayCST(): string {
  const now = new Date();
  const cst = new Date(now.getTime() - CST_OFFSET_MS);
  cst.setUTCDate(cst.getUTCDate() - 1);
  return cst.toISOString().split('T')[0];
}

/** Lo que hace que un día aprobado ya no sea el que se aprobó. Van también en
 *  el `select` de los días existentes. */
const LO_QUE_CUENTA = ['regular_hours', 'overtime_hours', 'nocturnal_hours', 'nocturnal_overtime_hours', 'late_minutes',
  'extra_sin_autorizar_horas', 'extra_sin_autorizar_nocturna_horas', 'is_absent', 'absence_type', 'is_holiday_worked', 'is_rest_day_worked', 'sin_marcador'];
function cambioElDia(antes: Record<string, unknown>, ahora: Record<string, unknown>): boolean {
  const v = (x: unknown) => (x === null || x === undefined || x === '' || x === false ? 0 : x === true ? 1 : isNaN(Number(x)) ? x : Number(x));
  return LO_QUE_CUENTA.some(c => v(antes[c]) !== v(ahora[c])) || (antes.status === 'INCOMPLETE') !== (ahora.status === 'INCOMPLETE');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  const H = { ...getCorsHeaders(req), 'Content-Type': 'application/json' };
  const responder = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), { status, headers: H });

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );
    const cuerpo = await req.json().catch(() => null) as { work_date?: string; employee_ids?: unknown } | null;

    // Dos puertas. El cron (con su secreto) consolida el día de todos. Una
    // persona con sesión sólo recalcula, al momento, el día y la gente que
    // acaba de corregir en Auditoría de tiempos (2026-12-23): la base decide si
    // puede, con la misma regla que las policies de `attendance`.
    let personas: string[] | null = null;
    if (!checkCronSecret(req)) {
      const quien = await requireActiveEmployeeUser(req, supabase);
      if (!quien) return responder({ ok: false, error: 'UNAUTHORIZED' }, 401);
      const ids = Array.isArray(cuerpo?.employee_ids) ? [...new Set(cuerpo.employee_ids.map(String))] : [];
      const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
      if (!ids.length || ids.length > 100 || !ids.every(x => UUID.test(x)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(cuerpo?.work_date))) {
        return responder({ ok: false, error: 'DATOS_INVALIDOS' }, 400);
      }
      const suSesion = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
        global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data: puede, error: puedeErr } = await suSesion.rpc('asistencia_puede_corregir', { p_empleados: ids });
      if (puedeErr) throw new Error(`asistencia_puede_corregir: ${puedeErr.message}`);
      if (puede !== true) return responder({ ok: false, error: 'SIN_PERMISO' }, 403);
      personas = ids;
    }

    const workDate = cuerpo?.work_date || yesterdayCST();
    // El día de hoy sigue abierto: lo calcula la madrugada.
    if (personas && workDate > yesterdayCST()) return responder({ ok: true, work_date: workDate, abierto: true });

    // La asistencia arranca de cero el 1-ene-2027 (decisión del usuario,
    // 2026-12-14: no se importa nada). El cron puede quedar encendido desde
    // antes: un día anterior al arranque no se consolida. La fecha la da la base,
    // la misma que usan el freno y los avisos.
    const { data: arranque, error: arranqueErr } = await supabase.rpc('asistencia_desde');
    if (arranqueErr || !arranque) throw new Error(`asistencia_desde: ${arranqueErr?.message ?? 'sin fecha'}`);
    if (workDate < String(arranque)) {
      return responder({ ok: true, work_date: workDate, antes_del_arranque: true });
    }

    // Day of week key: 0=Sun, 1=Mon … 6=Sat. En UTC a propósito: la fecha es
    // un día de calendario y `getDay()` dependería de la zona del runtime.
    const dayKey = String(new Date(workDate + 'T12:00:00Z').getUTCDay());

    // 1. Holiday check
    // Si esto falla en silencio, el día deja de ser asueto y las horas se
    // consolidan como jornada normal — un error de planilla, no de sistema.
    // Lo decide la base: qué sucursales tienen asueto ese día, por ser nacional
    // o por la fiesta patronal de su municipio (`asuetos_de_sucursales`). Si no
    // contesta una lista, se detiene: seguir pagaría el asueto como día normal.
    const { data: asuetos, error: holidayErr } = await supabase.rpc('asuetos_de_sucursales', { p_fecha: workDate });
    if (holidayErr) throw new Error(`asuetos_de_sucursales: ${holidayErr.message}`);
    if (!Array.isArray(asuetos)) throw new Error('asuetos_de_sucursales: no devolvió una lista');
    const conAsueto = new Set(asuetos.map((a: { branch_id: number }) => String(a.branch_id)));
    const asuetoNacional = asuetos.some((a: { tipo: string }) => a.tipo === 'NATIONAL');

    // 2. Load PUBLISHED rosters for this exact week + shifts in parallel
    const weekStart = mondayOfWeek(workDate);
    console.log(`Consolidating ${workDate} (week: ${weekStart})`);
    const [{ data: rosters, error: rosterErr }, { data: shiftsData, error: shiftErr }] =
      await Promise.all([
        supabase.from('employee_rosters')
          .select('employee_id, schedule_data')
          .eq('week_start_date', weekStart)
          .eq('status', 'PUBLISHED'),
        supabase.from('shifts').select('id, start_time, end_time, lunch_start, lunch_minutes'),
      ]);
    if (rosterErr) throw rosterErr;
    if (shiftErr)  throw shiftErr;

    // Cobertura del día (auditoría 2026-12-14): quien cubre otra sucursal
    // trabaja el horario de la cobertura, no el de su roster. Es el mismo
    // criterio que usa `kiosco_marcar` para la salida temprana: los dos juzgan
    // contra el mismo horario.
    const { data: coberturas, error: cobErr } = await supabase
      .from('schedule_coverage')
      .select('employee_id, schedule_data, coverage_branch_id')
      .eq('week_start_date', weekStart)
      .eq('day_of_week', Number(dayKey));
    if (cobErr) throw new Error(`schedule_coverage: ${cobErr.message}`);
    const coberturaDe = new Map<string, Record<string, unknown>>();
    const sucursalDeCobertura = new Map<string, string>();
    for (const c of coberturas || []) {
      if (c.coverage_branch_id != null) sucursalDeCobertura.set(String(c.employee_id), String(c.coverage_branch_id));
      if (c.schedule_data && typeof c.schedule_data === 'object') coberturaDe.set(String(c.employee_id), c.schedule_data as Record<string, unknown>);
    }

    // El catálogo tal cual, para `turno_del_dia` (lee start_time, end_time,
    // lunch_start y lunch_minutes del turno).
    const shiftMap = new Map<number, Record<string, unknown>>();
    for (const s of shiftsData || []) shiftMap.set(s.id, s as Record<string, unknown>);

    const rosterEmpIds = [...new Set([...(rosters || []).map(r => String(r.employee_id)), ...coberturaDe.keys()])];

    // 4a. Quién tiene justificado no venir: la solicitud aprobada, la novedad de
    // su historial o el plan de vacaciones confirmado (2026-12-23). Antes sólo
    // contaba la solicitud, y una vacación registrada directo por Talento Humano
    // se descontaba como ausencia. La regla vive en la base, la misma que usa el
    // marcador (`novedad_cubre_el_dia`). Si falla, se lanza: seguir convertiría
    // una ausencia justificada en descontable.
    const { data: justificadas, error: absenceErr } = await supabase.rpc('ausencias_justificadas_en', { p_fecha: workDate });
    if (absenceErr) throw new Error(`ausencias_justificadas_en: ${absenceErr.message}`);
    const absenceTypeMap = new Map<string, string>();
    for (const a of (justificadas as { employee_id: string; tipo: string }[] | null) || []) {
      absenceTypeMap.set(String(a.employee_id), a.tipo);
    }

    // 4a-bis. Suspendidos del RIT Art. 83.
    //
    // No es una ausencia SOLICITADA sino IMPUESTA, y gana sobre las otras tres — una vacación aprobada no
    // convierte en pagado un día que una sanción dejó sin goce de salario.
    //
    // Sale de `suspendidos_en()` y NO de una consulta armada acá: la regla «sin
    // `endDate` la suspensión es de UN día» tiene que estar escrita una sola
    // vez. Dos lugares respondiendo lo mismo es como se rompió `turno_del_dia`.
    const { data: suspData, error: suspErr } = await supabase.rpc('suspendidos_en', { p_fecha: workDate });
    if (suspErr) throw new Error(`suspendidos_en: ${suspErr.message}`);
    const suspendidos = new Set<string>(((suspData as string[] | null) || []).map(String));
    for (const empId of suspendidos) absenceTypeMap.set(empId, 'SUSPENSION');

    // 4b. Load attendance punches in CST day window (UTC-6)
    //
    // La ventana llega hasta las 08:00 del día siguiente para alcanzar la
    // salida de un turno que cruza la medianoche. La ENTRADA se sigue buscando
    // sólo dentro del día, así que un marcaje de madrugada no puede ser tomado
    // como el inicio de la jornada siguiente.
    const dayStart    = workDate + 'T00:00:00-06:00';
    const dayEnd      = workDate + 'T23:59:59-06:00';
    const ventanaFin  = new Date(new Date(dayEnd).getTime() + 8 * 3600000).toISOString();
    // Paginada: PostgREST corta en 1000 filas sin avisar, y con ~140 personas
    // la ventana de 32 h ya las pasa. Orden estable (timestamp, id).
    const punches: (MarcaConDetalle & { employee_id: string })[] = [];
    for (let desde = 0; ; desde += 1000) {
      const { data: pagina, error: punchErr } = await supabase
        .from('attendance')
        .select('id, employee_id, type, timestamp, details')
        .gte('timestamp', dayStart)
        .lte('timestamp', ventanaFin)
        .order('timestamp', { ascending: true })
        .order('id', { ascending: true })
        .range(desde, desde + 999);
      if (punchErr) throw punchErr;
      punches.push(...((pagina || []) as (MarcaConDetalle & { employee_id: string })[]));
      if (!pagina || pagina.length < 1000) break;
    }
    const finDelDia = new Date(dayEnd).getTime();

    // 4c. Desde cuándo hubo equipo para marcar en cada sucursal (2026-12-23).
    // Sin un equipo activo al empezar el turno, no marcar no prueba una falta:
    // el día queda por revisar y no se descuenta. Se mira la ventana del equipo
    // contra la hora del turno, no su estado de hoy: volver a consolidar un día
    // viejo da lo mismo, y el día en que se vincula no castiga al turno anterior.
    const { data: equipos, error: equiposErr } = await supabase
      .from('kiosk_devices')
      .select('branch_id, created_at, revoked_at, token_vence_at, last_active_at, vigencia_desde')
      .lte('created_at', ventanaFin)
      .order('created_at', { ascending: false })
      .limit(900);
    if (equiposErr) throw new Error(`kiosk_devices: ${equiposErr.message}`);
    // Y vigente a esa hora: el marcador rechaza un equipo con la llave vencida o
    // con 30 días sin uso (`kiosco_vigente`), aunque nadie lo haya revocado.
    const equipoVigente = (e: { token_vence_at: string | null; last_active_at: string | null; vigencia_desde: string | null }, momento: Date): boolean => {
      if (e.token_vence_at && new Date(e.token_vence_at).getTime() <= momento.getTime()) return false;
      const usos = [e.last_active_at, e.vigencia_desde].filter(Boolean).map(x => new Date(x as string).getTime());
      return !usos.length || Math.max(...usos) > momento.getTime() - 30 * 86400000;
    };
    const habiaEquipo = (sucursal: string | undefined, momento: Date): boolean =>
      (equipos || []).some(e => String(e.branch_id) === sucursal
        && new Date(e.created_at).getTime() <= momento.getTime()
        && (!e.revoked_at || new Date(e.revoked_at).getTime() > momento.getTime())
        && equipoVigente(e, momento));

    // Index punches by employee_id
    const punchMap = new Map<string, MarcaConDetalle[]>();
    for (const p of punches) {
      const key = String(p.employee_id);
      if (!punchMap.has(key)) punchMap.set(key, []);
      punchMap.get(key)!.push(p);
    }

    // 4d. Quien no marca asistencia no tiene horas que calcular: ni ausencia, ni
    // día por revisar (usuario, 2026-12-23). La fecha manda: se mira desde cuándo.
    const { data: noMarcan, error: noMarcanErr } = await supabase.rpc('quienes_no_marcan', { p_fecha: workDate });
    if (noMarcanErr) throw new Error(`quienes_no_marcan: ${noMarcanErr.message}`);
    const exentos = new Set<string>(((noMarcan as string[] | null) || []).map(String));

    // Quién se consolida: quien tiene horario publicado MÁS quien marcó ese día.
    //
    // Antes sólo entraban los del roster, y quien no tuviera horario publicado
    // no recibía timesheet aunque hubiera marcado entrada y salida — sus horas
    // no llegaban a planilla y nadie se enteraba. Deja de ser un caso raro
    // desde que el kiosco acepta marcar sin horario cargado (decisión del
    // 2026-08-16): para la semana del 17-ago, 41 de 49 empleados activos no
    // tenían horario publicado.
    const rosterPorEmpleado = new Map<string, Record<string, unknown>>();
    for (const r of rosters || []) rosterPorEmpleado.set(String(r.employee_id), r.schedule_data);

    // Por las marcas entra sólo quien marcó DENTRO del día: una entrada de la
    // madrugada siguiente (la ventana llega a las 08:00) es el día de mañana,
    // y contarla acá dejaba como «ausencia» el día libre de quien entró
    // temprano al otro día (auditoría 2026-12-14).
    const aConsolidar = new Set<string>(rosterEmpIds);
    for (const [empId, lista] of punchMap) {
      if (lista.some(p => new Date(p.timestamp).getTime() <= finDelDia)) aConsolidar.add(empId);
    }

    // Las marcas borradas de este día (`asistencia_marcas_borradas`, la escribe
    // un disparador). A quien le borraron todas ya no lo trae ni la marca ni, en
    // su día libre, el horario: sin esto conservaba las horas de una marca que
    // no existe. Y la salida automática que Talento Humano rechazó no se vuelve
    // a generar: el día queda incompleto hasta que alguien ponga la verdadera.
    const { data: borradas, error: borradasErr } = await supabase
      .from('asistencia_marcas_borradas')
      .select('employee_id, marca_at, salida_automatica')
      .gte('marca_at', dayStart)
      .lte('marca_at', ventanaFin)
      .order('id', { ascending: false })
      .limit(900);
    if (borradasErr) throw new Error(`asistencia_marcas_borradas: ${borradasErr.message}`);
    const conMarcaBorrada = new Set<string>();
    const salidaRechazada = new Set<string>();
    for (const b of borradas || []) {
      if (new Date(b.marca_at).getTime() <= finDelDia) conMarcaBorrada.add(String(b.employee_id));
      if (b.salida_automatica) salidaRechazada.add(String(b.employee_id));
    }
    for (const empId of conMarcaBorrada) aConsolidar.add(empId);
    const idsAConsolidar = personas ?? [...aConsolidar];

    // 3. Las excepciones del día (turno extra aprobado). De todos los que se van
    // a calcular, también de quien marcó sin horario publicado: antes sólo se
    // leían las de quien tenía horario, y su turno extra aprobado no contaba.
    const exceptionMap = new Map<string, DayException>();
    const sucursalDe = new Map<string, string>();
    for (let k = 0; k < idsAConsolidar.length; k += 200) {
      const { data: empRows, error: empRowsErr } = await supabase
        .from('employees')
        .select('id, exceptions, branch_id')
        .in('id', idsAConsolidar.slice(k, k + 200));
      // Sin excepciones cargadas, todas se aplican como si no existieran.
      if (empRowsErr) throw new Error(`employees(exceptions): ${empRowsErr.message}`);
      for (const emp of empRows || []) {
        if (emp.branch_id != null) sucursalDe.set(String(emp.id), String(emp.branch_id));
        const list: DayException[] = Array.isArray(emp.exceptions) ? emp.exceptions : [];
        const ex = list.find(e => e.date === workDate);
        if (ex) exceptionMap.set(String(emp.id), ex);
      }
    }

    // Pre-cargar timesheets existentes del día en un Map (evita un SELECT por empleado)
    const timesheetIdMap = new Map<string, number>();
    // Un día APROBADO (quincena cerrada) se calcula igual, y sólo hace algo si
    // cambió (usuario, 2026-12-23): si la planilla sigue en borrador, el día se
    // vuelve a abrir. Si ya se pagó, su fila no se toca nunca: la diferencia va
    // como ajuste a la quincena siguiente.
    const existentes = new Map<string, Record<string, unknown>>();
    const { data: pagadosFilas, error: pagadosErr } = await supabase
      .from('planilla_dias_pagados').select('employee_id').eq('work_date', workDate).limit(900);
    if (pagadosErr) throw new Error(`planilla_dias_pagados: ${pagadosErr.message}`);
    const pagados = new Set<string>((pagadosFilas || []).map(x => String(x.employee_id)));
    const extraPrevia = new Map<string, number>();
    const decisionDelDia = new Map<string, string>();
    if (idsAConsolidar.length > 0) {
      // ACOTADA POR EL DATO: `employee_id` se repite en `timesheets` (una fila
      // por persona y día), pero el `.eq('work_date', …)` fija UN día, así que
      // el techo es la plantilla entera. Medido el 2026-08-17: 49 empleados y
      // un máximo de 7 marcaciones en un mismo día.
      const { data: existingTs, error: existingTsErr } = await supabase
        .from('timesheets')
        .select('id, employee_id, status, dia_decision, extra_autorizacion_th, regular_hours, overtime_hours, nocturnal_hours, nocturnal_overtime_hours, late_minutes, extra_sin_autorizar_horas, extra_sin_autorizar_nocturna_horas, is_absent, absence_type, is_holiday_worked, is_rest_day_worked, sin_marcador')
        .eq('work_date', workDate)
        .in('employee_id', idsAConsolidar);
      // El Map vacío hace creer que no hay timesheet previo y se duplica el día.
      if (existingTsErr) throw new Error(`timesheets del ${workDate}: ${existingTsErr.message}`);
      for (const t of existingTs || []) {
        existentes.set(String(t.employee_id), t as Record<string, unknown>);
        timesheetIdMap.set(String(t.employee_id), t.id);
        extraPrevia.set(String(t.employee_id), Number(t.overtime_hours) || 0);
        if (t.dia_decision) decisionDelDia.set(String(t.employee_id), t.dia_decision);
      }
    }

    let upserted = 0;
    let skipped  = 0;
    let failed   = 0;
    let ajustes  = 0;
    let reabiertos = 0;

    for (const empId of idsAConsolidar) {
      const previo = existentes.get(empId);
      const yaPagado = pagados.has(empId);
      const cerrado = yaPagado || previo?.status === 'APPROVED';
      // Quien no marca no tiene fila. Si ya la tenía (dejó de marcar desde una
      // fecha pasada), se quita: era una ausencia o un día por revisar falso.
      if (exentos.has(empId)) {
        if (previo && !cerrado) {
          const { error: quitarErr } = await supabase.from('timesheets').delete().eq('id', previo.id);
          if (quitarErr) { console.error(`No se pudo quitar el día de ${empId}:`, quitarErr.message); failed++; }
        }
        skipped++;
        continue;
      }
      const scheduleData = rosterPorEmpleado.get(empId) as Record<string, { isOff?: boolean; isOffDay?: boolean; shiftId?: string; shift_id?: string; customStart?: string; customEnd?: string }> | undefined;
      const dayData   = (coberturaDe.get(empId) as NonNullable<typeof scheduleData>[string] | undefined) ?? scheduleData?.[dayKey];
      const exception = exceptionMap.get(empId);
      // Dentro del día: la entrada de la madrugada siguiente es de mañana.
      const marcoHoy  = (punchMap.get(empId) || []).some(p => new Date(p.timestamp).getTime() <= finDelDia);

      // Las formas de «no trabaja» del canónico (`src/utils/turnoDelDia.js` /
      // `public.turno_del_dia`), auditoría 2026-10-21: acá sólo se miraba
      // `isOff`, así que un `isOffDay` sin marcaciones salía como AUSENCIA, y la
      // clave `shift_id` no se leía. Hasta que esta función llame al gemelo de
      // SQL, las reglas se copian de ahí y se mueven juntas.
      const rawShiftId = dayData?.shiftId ?? dayData?.shift_id ?? null;
      const isOffInRoster = !dayData || !!dayData.isOff || !!dayData.isOffDay
        || String(rawShiftId).toUpperCase() === 'LIBRE';
      // Sin turno y sin marcar: no hay nada que consolidar. Pero si marcó, sí
      // hay — y ahí se consolida lo que efectivamente trabajó.
      // Tampoco si le borraron las marcas, salvo que ya tenga horas de ese día:
      // ésas hay que ponerlas en cero.
      if (isOffInRoster && !exception && !marcoHoy
          && !((conMarcaBorrada.has(empId) || personas) && timesheetIdMap.has(empId))) {
        skipped++;
        continue;
      }

      // El horario del día lo resuelve EL canónico, `public.turno_del_dia`
      // (2026-11-23): hasta hoy esto leía customStart/customEnd/shiftId a mano
      // y nunca leía la pausa, así que el tope era fin − inicio (9 h en un
      // turno de 8 con almuerzo; 12 h en la jornada partida).
      // La excepción del día (Talento Humano) manda sobre las horas y la pausa.
      const shiftId = (!isOffInRoster && rawShiftId != null && rawShiftId !== '')
        ? parseInt(String(rawShiftId), 10)
        : null;
      let diaParaResolver: Record<string, unknown> | null = isOffInRoster ? null : { ...(dayData as Record<string, unknown>) };
      if (exception?.customStart && exception?.customEnd) {
        diaParaResolver = {
          ...(diaParaResolver || {}),
          isOff: false, isOffDay: false,
          customStart: exception.customStart, customEnd: exception.customEnd,
          ...(exception.lunchTime ? { hasLunch: true, lunchStart: exception.lunchTime } : (isOffInRoster ? { hasLunch: false } : {})),
          ...(exception.lactationTime ? { hasLactation: true, lactationStart: exception.lactationTime } : {}),
        };
      }
      let resuelto: Record<string, unknown> | null = null;
      if (diaParaResolver) {
        const { data: r, error: rErr } = await supabase.rpc('turno_del_dia', {
          p_dia: diaParaResolver,
          p_turno: shiftId !== null && !isNaN(shiftId) ? (shiftMap.get(shiftId) ?? null) : null,
        });
        if (rErr) throw new Error(`turno_del_dia(${empId}): ${rErr.message}`);
        resuelto = r as Record<string, unknown>;
      }
      const turno = turnoEnInstantes(workDate, resuelto, diaParaResolver);
      const scheduledStart = turno ? String(resuelto!.inicio) : null;
      const scheduledEnd   = turno ? String(resuelto!.fin) : null;

      const empPunches = punchMap.get(empId) || [];
      const ventanaDelDia = { inicioDelDia: new Date(dayStart), finDelDia: new Date(finDelDia) };

      let dia = consolidarDia(empPunches, { ...ventanaDelDia, turno });
      let autoPunched = false;

      // Terminó dentro de un tramo: se le genera la salida a la hora de fin del
      // horario (como siempre), y queda para revisión de Talento Humano.
      // A un suspendido NO se le genera la salida. Marcar no puede —el kiosco lo
      // frena— así que si llegó hasta acá con una entrada es porque marcó ANTES
      // de que se registrara la sanción; fabricarle además una salida
      // convertiría ese resto en una jornada completa que nadie trabajó.
      // Sólo si la salida generada cae DESPUÉS de la última apertura y ya pasó:
      // una entrada posterior al fin del horario (un IN_EXTRA) recibía una
      // salida anterior a ella misma. Ese día queda abierto para Talento
      // Humano (auditoría 2026-12-14).
      const ultimaApertura = Math.max(0, ...empPunches
        .filter(p => ABRE_TRAMO.has(p.type) && new Date(p.timestamp).getTime() <= finDelDia)
        .map(p => new Date(p.timestamp).getTime()));
      // Al recalcular a mano tampoco: quien corrige puede estar por poner la
      // salida. Si no la pone, la genera la madrugada.
      if (dia.abierta && !personas && !cerrado && turno && !suspendidos.has(empId) && !salidaRechazada.has(empId)
          && turno.fin.getTime() > ultimaApertura && turno.fin.getTime() <= Date.now()) {
        const autoEndTime = turno.fin;
        const punchType   = isOffInRoster ? 'OUT_EXTRA' : 'OUT';
        const { error: autoErr } = await supabase.from('attendance').insert({
          employee_id: empId,
          timestamp:   autoEndTime.toISOString(),
          type:        punchType,
          details:     {
            autoInserted:    true,
            pendingHRReview: true,
            reason:          'Salida no registrada. Se generó sola.',
            isExceptionDay:  !!exception,
          },
        });
        if (!autoErr) {
          dia = consolidarDia(empPunches, { ...ventanaDelDia, turno, salidaAutomatica: autoEndTime });
          autoPunched = true;
          console.log(`Auto-punch ${punchType} for ${empId} at ${scheduledEnd} CST on ${workDate}${exception ? ' [exception]' : ''}`);
        } else {
          console.error(`Auto-punch failed for ${empId}:`, autoErr.message);
        }
      }

      // Ausente = ninguna marca. Quien olvidó la entrada pero marcó otras
      // cosas NO es ausente (no se le descuenta el día): queda INCOMPLETE.
      // Y sólo si ese día tenía turno y no era asueto: el asueto no trabajado
      // se paga (CT Art. 190), y un día sin turno no es una falta (auditoría
      // 2026-12-14).
      // Cuenta el asueto de donde TRABAJÓ: la sucursal que cubre, si cubre. Quien
      // no trabajó, el de la suya (decisión del usuario, 2026-12-23).
      const esAsuetoEn  = (sucursal: string | undefined) => asuetoNacional || (!!sucursal && conAsueto.has(sucursal));
      const noMarco     = dia.sinMarcas && !!turno && !esAsuetoEn(sucursalDe.get(empId));
      // Sin equipo al empezar su turno en su sucursal (la de la cobertura, si cubre) y sin nada que
      // lo justifique: por revisar, no ausente. Frena el cierre de la quincena.
      const sinDondeMarcar = noMarco && !absenceTypeMap.has(empId)
        && !habiaEquipo(sucursalDeCobertura.get(empId) ?? sucursalDe.get(empId), turno!.inicio);
      // Lo que decidió Talento Humano sobre ese día (`decidir_dias_sin_marca`).
      // Una marca real o una justificación ganan: ahí ya no hay nada que decidir.
      const decision    = sinDondeMarcar ? decisionDelDia.get(empId) : undefined;
      if (decision === 'TRABAJO') {
        // Las horas del turno, por el mismo camino que un día marcado entero.
        dia = consolidarDia([
          { type: 'IN', timestamp: turno!.inicio.toISOString() },
          { type: 'OUT', timestamp: turno!.fin.toISOString() },
        ], { ...ventanaDelDia, turno });
      }
      const isAbsent    = noMarco && (!sinDondeMarcar || decision === 'FALTO');
      // Día de descanso trabajado (CT Art. 175, RIT Art. 30): tenía horario
      // publicado esa semana, ese día no trabajaba, y marcó. Sin horario
      // publicado no se sabe cuál era su descanso: no se marca.
      // «Trabajado» = marcó, no «no ausente»: un asueto o un libre sin marcas
      // ya no es ausencia, y tampoco es un día trabajado.
      const isRestDayWorked = !dia.sinMarcas && !!scheduleData && isOffInRoster && !(exception?.customStart && exception?.customEnd);
      // Sin marca no hay hora real, aunque se le pongan las horas del turno.
      const actualStart = decision ? null : dia.inicioReal;
      const actualEnd   = decision ? null : dia.finReal;
      const regularHours     = dia.minutosRegulares / 60;
      // Lo autorizado se paga; lo demás se ve y no se paga (RIT Art. 22).
      const extra = repartirExtra(dia, {
        turnoExtra: !!(exception?.customStart && exception?.customEnd),
        minutosDeTH: Math.round((Number((previo?.extra_autorizacion_th as Record<string, unknown> | null | undefined)?.horas) || 0) * 60),
      });
      const overtimeHours    = extra.autorizados / 60;
      const nocturnalHours   = parseFloat((dia.minutosNocturnos / 60).toFixed(2));
      const nocturnalOTHours = parseFloat((extra.nocturnosAutorizados / 60).toFixed(2));
      const lateMinutes      = dia.minutosTardanza;
      if (dia.pausaSinMarcar) console.log(`Pausa sin marcar para ${empId} el ${workDate}: se descontó la del horario`);

      // Upsert (id existente resuelto desde el Map pre-cargado)
      const existingId = timesheetIdMap.get(empId);

      const payload = {
        employee_id:               empId,
        work_date:                 workDate,
        scheduled_shift_id:        shiftId !== null && !isNaN(shiftId) ? shiftId : null,
        actual_start_time:         actualStart?.toISOString() ?? null,
        actual_end_time:           actualEnd?.toISOString()   ?? null,
        regular_hours:             parseFloat(regularHours.toFixed(2)),
        overtime_hours:            parseFloat(overtimeHours.toFixed(2)),
        nocturnal_hours:           nocturnalHours,
        nocturnal_overtime_hours:  nocturnalOTHours,
        extra_sin_autorizar_horas:          parseFloat((extra.sinAutorizar / 60).toFixed(2)),
        extra_sin_autorizar_nocturna_horas: parseFloat((extra.nocturnosSinAutorizar / 60).toFixed(2)),
        extra_autorizada_por:               extra.por,
        late_minutes:              lateMinutes,
        is_absent:                 isAbsent,
        sin_marcador:              sinDondeMarcar,
        // La suspensión se anota AUNQUE la persona no figure ausente. Suena
        // contradictorio y por eso mismo se escribe: alguien suspendido que
        // igual tiene marcajes es justo lo que quien revisa la planilla tiene
        // que ver. Si se guardara `null` —porque `isAbsent` es false— el día se
        // pagaría como cualquier otro y nadie se enteraría.
        absence_type:              suspendidos.has(empId)
                                     ? 'SUSPENSION'
                                     : (isAbsent ? (absenceTypeMap.get(empId) || null) : null),
        is_holiday_worked:         !dia.sinMarcas && esAsuetoEn(sucursalDeCobertura.get(empId) ?? sucursalDe.get(empId)),
        is_rest_day_worked:        isRestDayWorked,
        // INCOMPLETE gana: una salida generada sobre un día al que además le
        // falta la entrada sigue siendo un día por revisar.
        // La salida generada en una corrida anterior también cuenta: volver a
        // consolidar el día no puede borrar que se generó sola.
        status:                    (dia.incompleta || (sinDondeMarcar && !decision)) ? 'INCOMPLETE'
                                     : ((autoPunched || sinSalidasReemplazadas(empPunches).some(p => (p.details as Record<string, unknown> | null | undefined)?.autoInserted))
                                        ? 'AUTO_PUNCHED' : 'PENDING'),
        updated_at:                new Date().toISOString(),
        // Si las horas de más cambiaron, la decisión de Talento Humano (pago o
        // banco, CT Art. 169/170) era sobre otras horas: vuelve a «por decidir».
        ...(existingId && extraPrevia.get(empId) !== parseFloat(overtimeHours.toFixed(2))
          ? { extra_decision: null, extra_decidida_por: null, extra_decidida_el: null }
          : {}),
      };

      if (cerrado) {
        // Aprobado, sin pagar y sin ninguna diferencia: se queda como está.
        if (!yaPagado && !cambioElDia(previo!, payload)) { skipped++; continue; }
        // Pagado: se pregunta siempre, también si volvió a quedar como se pagó
        // (la base borra el ajuste que ya no hace falta).
        if (yaPagado && previo) {
          const { error: ajusteErr } = await supabase.rpc('registrar_ajuste_de_dia', {
            p_employee_id: empId, p_fecha: workDate, p_datos: payload, p_motivo: 'El día se corrigió después de pagar',
          });
          if (ajusteErr) { console.error(`Ajuste de ${empId} en ${workDate}:`, ajusteErr.message); failed++; } else ajustes++;
          continue;
        }
        // Pagado sin fila (el último día de la quincena): se inserta, y el
        // disparador `timesheets_a_ajuste` hace el ajuste si hay diferencia.
        if (!yaPagado) reabiertos++;
      }

      const { error: upsertErr } = existingId
        ? await supabase.from('timesheets').update(payload).eq('id', existingId)
        : await supabase.from('timesheets').insert([payload]);

      if (upsertErr) {
        console.error(`Timesheet upsert failed for ${empId} on ${workDate}:`, upsertErr.message);
        failed++;
        continue;
      }

      upserted++;
      if (exception) {
        console.log(`Exception applied for ${empId} on ${workDate}: ${scheduledStart}–${scheduledEnd}${isOffInRoster ? ' [was OFF day]' : ' [shift override]'}`);
      }
    }

    return responder({ ok: failed === 0 || !personas, work_date: workDate, upserted, skipped, failed, ajustes, reabiertos });
  } catch (err) {
    console.error('consolidate-timesheets error:', err);
    // Al navegador no se le cuenta el detalle: queda en los registros.
    return responder({ ok: false, error: checkCronSecret(req) ? String(err) : 'NO_SE_PUDO' }, 500);
  }
});
