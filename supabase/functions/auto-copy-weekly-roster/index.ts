import { createClient } from "npm:@supabase/supabase-js@2";
import { checkCronSecret, getCorsHeaders } from "../_shared/security.ts";
import { lineaDeFeriado } from "./lineaDeFeriado.ts";

// Event types that block a silent roster copy
const BLOCKING_EVENT_TYPES = ['VACATION', 'DISABILITY', 'PERMIT'];

// Notification priority chain:
//   1. Talento Humano (role_id = 11) — if any are available (not on vacation/disability/permit today)
//   2. Fallback: ADMIN + SUPERADMIN system_role AND Supervisor system_role
const TH_ROLE_ID = 11;
// De supervisión para arriba. Era `['ADMIN','SUPERVISOR']` sobre
// `employees.system_role`, un rango escrito por persona que podía contradecir al
// organigrama; ahora sale del cargo y es un tramo de la escala.
const RANGO_DE_RESPALDO = 3;

/** Lo que devuelve `horario_para_copiar` por persona. */
type HorarioParaCopiar = {
  employee_id: string;
  schedule_data: Record<string, unknown>;
  cambiados: { dia: string; de: string }[];
  sin_normal: string[];
  sin_descanso: boolean;
};
/** La sucursal que copió entera otra semana, y quién no la tenía. */
type SucursalCopiada = { sucursal: string; semana: string; fuera: string[] };
type TramoSinNadie = { sucursal: string; fecha: string; desde: string; hasta: string };

/** Next Monday from a given Saturday (CST) */
function nextMonday(saturdayDate: Date): Date {
  const d = new Date(saturdayDate);
  d.setUTCDate(d.getUTCDate() + 2); // Sat → Mon
  return d;
}

/** Current Monday (5 days before Saturday) */
function currentMonday(saturdayDate: Date): Date {
  const d = new Date(saturdayDate);
  d.setUTCDate(d.getUTCDate() - 5); // Sat → Mon
  return d;
}

function toISO(d: Date): string {
  return d.toISOString().split('T')[0];
}

/** Today in CST (UTC-6) */
function todayCST(): Date {
  const now = new Date();
  return new Date(now.getTime() - 6 * 60 * 60 * 1000);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  // Auditoría 2026-07: gate obligatorio — el cron envía x-cron-secret.
  //
  // Eran DOS crons sobre esta misma función (jobid 144 a las 16:00 UTC y 146 a
  // las 06:00), y el de medianoche ganaba siempre: copiaba, y el de las 10:00
  // encontraba todo hecho. O sea que ninguna corrección hecha el sábado se
  // propagaba. Peor: `notify_missing_roster` corre a las 15:00 UTC y pregunta
  // si hay filas para la semana entrante — con la copia de las 06:00 ya hecha,
  // el contador nunca era cero y esa alarma NO PODÍA SONAR NUNCA. El 146 se
  // apagó el 2026-08-27; queda sólo el de las 16:00, después de la alarma.
  if (!checkCronSecret(req)) {
    return new Response(JSON.stringify({ ok: false, error: 'UNAUTHORIZED' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    );

    // Allow manual override of the reference date (for testing)
    let referenceDate: Date;
    try {
      const body = await req.json();
      referenceDate = body?.reference_date
        ? new Date(body.reference_date + 'T12:00:00')
        : todayCST();
    } catch {
      referenceDate = todayCST();
    }

    const todayStr   = toISO(referenceDate);
    const curMonday  = currentMonday(referenceDate);
    const nextMon    = nextMonday(referenceDate);
    const nextSun    = new Date(nextMon);
    nextSun.setUTCDate(nextSun.getUTCDate() + 6);

    const curWeekStr  = toISO(curMonday);
    const nextWeekStr = toISO(nextMon);
    const nextSunStr  = toISO(nextSun);

    console.log(`Reference: ${todayStr}, current week: ${curWeekStr}, next week: ${nextWeekStr}–${nextSunStr}`);

    // 1. Load all rosters for the current week — but only for people who are
    //    still on the payroll.
    //
    //    Antes salía de `employee_rosters` a secas, sin cruzar `employees`:
    //    a quien se fue se le seguía armando la semana para siempre, y a las
    //    fichas que no son personas (la cuenta de pruebas, el contador
    //    externo) también. `tipo_ficha` es la misma pregunta que hace
    //    `esPersonalEnPlanilla` en el navegador; la falla segura apunta a
    //    'empleado', así que una ficha sin marcar SÍ se copia.
    const { data: currentRosters, error: crErr } = await supabase
      .from('employee_rosters')
      .select('employee_id, schedule_data, employees!inner(status, tipo_ficha, branch_id)')
      .eq('week_start_date', curWeekStr)
      .eq('employees.status', 'ACTIVO')
      .or('tipo_ficha.is.null,tipo_ficha.eq.empleado', { referencedTable: 'employees' });
    if (crErr) throw crErr;

    if (!currentRosters || currentRosters.length === 0) {
      return new Response(JSON.stringify({ ok: true, message: 'No current-week rosters to copy', copied: 0, conflicts: 0 }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // 2. Load all rosters for the next week (to know who already has one)
    const { data: nextRosters, error: nrErr } = await supabase
      .from('employee_rosters')
      .select('employee_id')
      .eq('week_start_date', nextWeekStr);
    if (nrErr) throw nrErr;

    const alreadyScheduled = new Set((nextRosters || []).map(r => String(r.employee_id)));

    // Only process employees who are missing a next-week roster
    const missing = currentRosters.filter(r => !alreadyScheduled.has(String(r.employee_id)));

    if (missing.length === 0) {
      return new Response(JSON.stringify({ ok: true, message: 'All employees already have next-week rosters', copied: 0, conflicts: 0 }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const missingIds = missing.map(r => r.employee_id);

    // 3. Check for blocking events that overlap next week (Mon–Sun) for the missing employees
    //
    // Por RANGO y no por fecha de inicio (auditoría 2026-10-21): buscar
    // `date` dentro de las dos semanas no veía una incapacidad o unas
    // vacaciones que empezaron antes y siguen la semana que viene. Se traen
    // los que empezaron hasta un año atrás y se filtra por su fin
    // (`metadata.endDate`, o el mismo día si no lo trae).
    const desdeUnAnio = new Date(curMonday);
    desdeUnAnio.setUTCDate(desdeUnAnio.getUTCDate() - 365);
    const { data: blockingEvents, error: evErr } = await supabase
      .from('employee_events')
      .select('id, employee_id, type, date, note, metadata')
      .in('employee_id', missingIds)
      .in('type', BLOCKING_EVENT_TYPES)
      .gte('date', toISO(desdeUnAnio))
      .lte('date', nextSunStr)
      .order('date').order('id')
      .range(0, 4999);
    if (evErr) throw evErr;

    const conflictMap = new Map<string, { type: string; date: string; note: string | null }[]>();
    const anotarConflicto = (empId: string, c: { type: string; date: string; note: string | null }) => {
      if (!conflictMap.has(empId)) conflictMap.set(empId, []);
      conflictMap.get(empId)!.push(c);
    };
    for (const ev of blockingEvents || []) {
      const fin = String(ev.metadata?.endDate || ev.date).slice(0, 10);
      if (fin < curWeekStr) continue;   // terminó antes de esta semana
      anotarConflicto(String(ev.employee_id), { type: ev.type, date: ev.date, note: ev.note });
    }

    // Un día `shiftId: 'LIBRE'` lo escriben las ausencias (incapacidad,
    // vacaciones, regreso anticipado). Copiarlo dejaba libre la semana que
    // viene a quien ya volvió, sin que nadie lo decidiera: ese horario no se
    // copia y se avisa, igual que un conflicto.
    for (const r of missing) {
      const dias = Object.values((r.schedule_data || {}) as Record<string, { shiftId?: unknown; shift_id?: unknown }>);
      const heredaLibre = dias.some(d => String(d?.shiftId ?? d?.shift_id ?? '').toUpperCase() === 'LIBRE');
      if (heredaLibre) {
        anotarConflicto(String(r.employee_id), { type: 'LIBRE_HEREDADO', date: curWeekStr, note: null });
      }
    }

    // 3b. ¿Cae un feriado en la semana que viene?
    //
    // La copia NO se frena por eso —quién trabaja un asueto es una decisión de
    // Talento Humano, no del cron— pero el aviso tiene que decirlo. Antes la
    // tabla `holidays` no se consultaba, así que una semana con feriado
    // nacional se copiaba como una semana normal y nadie se enteraba.
    const diasDeLaSemana: string[] = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(nextMon);
      d.setUTCDate(d.getUTCDate() + i);
      return toISO(d);
    });

    const { data: feriados, error: fErr } = await supabase
      .from('holidays')
      // Con '*': `branch_ids` llega con la migración de fiestas patronales, y
      // pedirla por su nombre antes frenaría la copia entera.
      .select('*');
    if (fErr) throw new Error(`feriados de la semana entrante: ${fErr.message}`);

    // Un feriado recurrente guarda el día y el mes; el año de la fila es el que
    // se cargó y no significa nada. Por eso la comparación es por mes-día.
    const feriadosDeLaSemana = (feriados || [])
      .map(h => {
        const mmdd = String(h.holiday_date).substring(5);
        const cae  = h.is_recurring
          ? diasDeLaSemana.find(d => d.substring(5) === mmdd)
          : (diasDeLaSemana.includes(h.holiday_date) ? h.holiday_date : undefined);
        return cae ? { ...h, cae } : null;
      })
      .filter((h): h is NonNullable<typeof h> => h !== null);

    // 4. Copy rosters for employees without conflicts; collect conflicted ones
    const toCopy    = missing.filter(r => !conflictMap.has(String(r.employee_id)));
    const conflicted = missing.filter(r =>  conflictMap.has(String(r.employee_id)));

    // Un día que esta semana fue asueto, fiesta patronal o día especial no se
    // copia: sale de la última semana en que fue normal. Lo decide la base.
    // Si no se puede leer se frena todo: copiar igual repetiría la fiesta.
    const { data: paraCopiar, error: pcErr } = await supabase
      .rpc('horario_para_copiar', { p_semana: curWeekStr, p_empleados: toCopy.map(r => r.employee_id) });
    if (pcErr) throw new Error(`horario para copiar: ${pcErr.message}`);
    const horarioDe = new Map<string, HorarioParaCopiar>(
      ((paraCopiar?.personas || []) as HorarioParaCopiar[]).map(h => [String(h.employee_id), h]),
    );

    let copied = 0;
    const cambiados = new Map<string, string>();   // día de fiesta → de qué fecha salió
    const sinNormal = new Map<string, string[]>();  // persona → días de fiesta copiados igual
    const sucursalesCopiadas = (paraCopiar?.sucursales || []) as SucursalCopiada[];
    const sinDescanso: string[] = [];
    for (const roster of toCopy) {
      const horario = horarioDe.get(String(roster.employee_id));
      if (!horario) {
        console.error(`Sin horario para copiar: ${roster.employee_id}`);
        continue;
      }
      const { error: insErr } = await supabase
        .from('employee_rosters')
        .insert({
          employee_id:     roster.employee_id,
          week_start_date: nextWeekStr,
          schedule_data:   horario.schedule_data,
          status:          'PUBLISHED',
        });
      if (insErr) {
        if (!insErr.message.includes('duplicate') && !insErr.message.includes('unique')) {
          console.error(`Failed to copy roster for ${roster.employee_id}:`, insErr.message);
        }
      } else {
        copied++;
        for (const c of horario.cambiados) {
          // Si cada quien sale de una semana distinta, se nombra la más reciente.
          if (c.de > (cambiados.get(c.dia) ?? '')) cambiados.set(c.dia, c.de);
        }
        const id = String(roster.employee_id);
        if (horario.sin_normal.length > 0) sinNormal.set(id, horario.sin_normal);
        if (horario.sin_descanso) sinDescanso.push(id);
      }
    }

    // 5. Notify about conflicts using the priority chain.
    //    También se avisa cuando la semana entrante trae un feriado, aunque no
    //    haya ni un conflicto: la copia le armó a todo el mundo un día normal
    //    sobre un asueto, y eso lo tiene que decidir una persona.
    //    Y cuando una sucursal copió otra semana entera, quedó un rato sin nadie,
    //    o alguien quedó sin día libre o con un día de fiesta copiado.
    const porRevisar = [...new Set([...sucursalesCopiadas.flatMap(s => s.fuera), ...sinDescanso, ...sinNormal.keys()])];

    // Se mira la semana ya escrita: cuenta lo que estaba cargado y a quien no se
    // le copió. Si falla, la copia ya está hecha: se dice en el aviso.
    const { data: tramosData, error: tramosErr } = await supabase
      .rpc('tramos_sin_personal', { p_semana: nextWeekStr });
    if (tramosErr) console.error(`tramos sin personal: ${tramosErr.message}`);
    const tramos = (tramosData || []) as TramoSinNadie[];

    if (conflicted.length > 0 || feriadosDeLaSemana.length > 0 || porRevisar.length > 0
        || sucursalesCopiadas.length > 0 || tramos.length > 0 || tramosErr) {
      // Resolve names for conflicted employees
      // Los cuatro queries de este bloque resuelven A QUIÉN se le avisa. Si
      // fallan en silencio, la lista queda vacía, el aviso "se manda" y el
      // conflicto de horarios no lo ve nadie.
      const { data: empRows, error: empRowsErr } = await supabase
        .from('employees')
        .select('id, name, first_names, last_names, nombre_corto')
        .in('id', [...conflicted.map(r => String(r.employee_id)), ...porRevisar]);
      if (empRowsErr) throw new Error(`employees en conflicto: ${empRowsErr.message}`);

      const nameMap = new Map<string, string>();
      for (const emp of empRows || []) {
        // El nombre corto del portal (el que la persona eligió): es un aviso.
        const fullName = emp.nombre_corto || emp.name || `${emp.first_names || ''} ${emp.last_names || ''}`.trim();
        nameMap.set(String(emp.id), fullName || emp.id);
      }

      // --- Notification recipient resolution ---
      // Step 1: get all active TH employees
      const { data: thEmps, error: thEmpsErr } = await supabase
        .from('employees')
        .select('id')
        .eq('role_id', TH_ROLE_ID)
        .eq('status', 'ACTIVO');
      if (thEmpsErr) throw new Error(`employees de Talento Humano: ${thEmpsErr.message}`);

      const thIds = (thEmps || []).map(e => String(e.id));

      // Step 2: filter out TH employees who are themselves on a blocking event today
      let availableTH: string[] = [];
      if (thIds.length > 0) {
        const { data: thBlocked, error: thBlockedErr } = await supabase
          .from('employee_events')
          .select('employee_id')
          .in('employee_id', thIds)
          .in('type', BLOCKING_EVENT_TYPES)
          .eq('date', todayStr);
        // Tragarse este error invierte el resultado: nadie queda bloqueado y se
        // le avisa a quien está de vacaciones.
        if (thBlockedErr) throw new Error(`employee_events de TH: ${thBlockedErr.message}`);

        const thBlockedSet = new Set((thBlocked || []).map(e => String(e.employee_id)));
        availableTH = thIds.filter(id => !thBlockedSet.has(id));
      }

      // Step 3: if no TH available, fall back to Admin + Supervisor
      let recipientIds: string[];
      let recipientLabel: string;

      if (availableTH.length > 0) {
        recipientIds  = availableTH;
        recipientLabel = 'Talento Humano';
      } else {
        const { data: fallbackIds, error: fallbackErr } = await supabase
          .rpc('empleados_por_rango', { p_min: RANGO_DE_RESPALDO, p_max: 4 });
        if (fallbackErr) throw new Error(`empleados de respaldo: ${fallbackErr.message}`);

        recipientIds  = (fallbackIds || []).map((id: string) => String(id));
        recipientLabel = 'Administración y Supervisión';
      }

      const EVENT_LABELS: Record<string, string> = {
        VACATION:   'Vacaciones',
        DISABILITY: 'Incapacidad Médica',
        PERMIT:     'Permiso Especial',
        LIBRE_HEREDADO: 'Días libres por una ausencia en el horario de esta semana',
      };

      const lines = conflicted.map(r => {
        const empId   = String(r.employee_id);
        const empName = nameMap.get(empId) || empId;
        const events  = conflictMap.get(empId) || [];
        const evDesc  = events.map(ev => `${EVENT_LABELS[ev.type] || ev.type} (${ev.date})`).join(', ');
        return `• ${empName}: ${evDesc}`;
      });

      const thUnavailableNote = availableTH.length === 0 && thIds.length > 0
        ? ' (Talento Humano no disponible hoy)'
        : '';

      // Una fiesta patronal dice de qué sucursales es. Si no se pueden leer los
      // nombres, sale con su municipio: la copia ya está hecha y hay que avisar.
      const sucursales = new Map<number, string>();
      if (feriadosDeLaSemana.some(h => h.type === 'LOCAL')) {
        const { data: salas, error: salasErr } = await supabase.from('branches').select('id, name');
        if (salasErr) console.error(`nombres de sucursales: ${salasErr.message}`);
        for (const s of salas || []) sucursales.set(Number(s.id), s.name);
      }
      const lineasFeriado = feriadosDeLaSemana.map(h => lineaDeFeriado(h, sucursales));

      const partes: string[] = [
        `Se copiaron los horarios de esta semana hacia la semana del ${nextWeekStr}.`,
      ];
      if (lines.length > 0) {
        partes.push(
          '',
          'Estas personas tienen algo anotado que puede cambiarles el horario:',
          ...lines,
        );
      }
      if (cambiados.size > 0) {
        partes.push(
          '',
          'Estos días fueron de fiesta y se copiaron de una semana normal:',
          ...[...cambiados].sort().map(([dia, de]) => `• ${dia}: se usó el ${de}`),
        );
      }
      if (sucursalesCopiadas.length > 0) {
        partes.push(
          '',
          'En estas sucursales alguien quedaba sin día libre, y se copió otra semana completa:',
          ...sucursalesCopiadas.map(s => `• ${s.sucursal}: la semana del ${s.semana}`),
        );
        const fuera = sucursalesCopiadas.flatMap(s => s.fuera.map(id => `• ${nameMap.get(id) || id} (${s.sucursal})`));
        if (fuera.length > 0) {
          partes.push('', 'Estas personas no tenían horario normal en esa semana y conservan el de ahora:', ...fuera);
        }
      }
      if (tramos.length > 0) {
        partes.push(
          '',
          'Estos ratos quedan sin nadie entre la apertura y el cierre:',
          ...tramos.map(h => `• ${h.sucursal}, ${h.fecha}: de ${h.desde} a ${h.hasta}`),
        );
      }
      if (tramosErr) partes.push('', 'No se pudo revisar si las sucursales quedan cubiertas. Revísalo en Horarios.');
      if (sinNormal.size > 0) {
        partes.push(
          '',
          'A estas personas se les copió un día de fiesta, porque no tienen una semana normal reciente:',
          ...[...sinNormal].map(([id, dias]) => `• ${nameMap.get(id) || id}: ${dias.join(', ')}`),
        );
      }
      if (sinDescanso.length > 0) {
        partes.push(
          '',
          'Estas personas quedaron sin día libre:',
          ...sinDescanso.map(id => `• ${nameMap.get(id) || id}`),
        );
      }
      if (lineasFeriado.length > 0) {
        partes.push(
          '',
          lineasFeriado.length === 1 ? 'Y esa semana cae un asueto:' : 'Y esa semana caen asuetos:',
          ...lineasFeriado,
          'La copia lo armó como un día normal. Decide quién trabaja.',
        );
      }
      partes.push('', 'Revisa y ajusta en Horarios antes del lunes.');

      const title = feriadosDeLaSemana.length > 0 && conflicted.length === 0 && porRevisar.length === 0
          && sucursalesCopiadas.length === 0 && tramos.length === 0 && !tramosErr
        ? `La semana del ${nextWeekStr} tiene asueto`
        : `Horarios de la próxima semana para revisar (${nextWeekStr})`;
      const message = partes.join('\n');

      // A la CAMPANA, no a los avisos (2026-11-11, usuario: «no debe haber
      // aviso nuevo, mejor notificación»): lo automático es notificación; un
      // aviso lo escribe una persona y la app lo muestra obligatorio al entrar.
      // Sin destinatarios ya no cae a «todos» (eso era un aviso a la red
      // entera): se dice en el log.
      if (recipientIds.length === 0) console.warn('[auto-copy-weekly-roster] sin destinatarios para la notificación de horarios');
      const { error: errEscritura } = recipientIds.length === 0 ? { error: null } : await supabase.rpc('notify_employees', {
        p_recipients: recipientIds,
        p_type: 'SYSTEM',
        p_title: title,
        p_body: message,
        p_link: '/horarios',
        p_metadata: {
          source:            'auto-copy-weekly-roster',
          next_week_start:   nextWeekStr,
          conflicted_count:  conflicted.length,
          feriados:          feriadosDeLaSemana.map(h => `${h.cae} ${h.name}`),
          copied_count:      copied,
          notified_group:    recipientLabel + thUnavailableNote,
          th_available:      availableTH.length,
        },
        p_push: true,
        p_branch_id: null,
      });
      if (errEscritura) console.error("[auto-copy-weekly-roster] aviso de horarios:", errEscritura.message);

      console.log(`Notified ${recipientLabel}${thUnavailableNote} about ${conflicted.length} conflicts and ${feriadosDeLaSemana.length} holidays`);
    }

    return new Response(
      JSON.stringify({
        ok:                true,
        cur_week:          curWeekStr,
        next_week:         nextWeekStr,
        evaluated:         missing.length,
        copied,
        conflicts:         conflicted.length,
        dias_cambiados:    Object.fromEntries(cambiados),
        sin_normal:        sinNormal.size,
        sucursales_copiadas: sucursalesCopiadas.map(s => `${s.sucursal} ${s.semana}`),
        tramos_sin_nadie:  tramosErr ? null : tramos.length,
        sin_descanso:      sinDescanso.length,
        feriados:          feriadosDeLaSemana.map(h => `${h.cae} ${h.name}`),
        conflict_employees: conflicted.map(r => String(r.employee_id)),
      }),
      { headers: { 'Content-Type': 'application/json' } },
    );
  } catch (err) {
    console.error('auto-copy-weekly-roster error:', err);
    return new Response(JSON.stringify({ ok: false, error: String(err) }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
});
