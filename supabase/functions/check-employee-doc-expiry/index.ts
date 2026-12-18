import { createClient } from "npm:@supabase/supabase-js@2";
import { checkCronSecret, getCorsHeaders } from "../_shared/security.ts";

// Vencimiento de documentos del EXPEDIENTE de cada empleado (employees.employee_documents,
// JSONB) — cualquier categoría (DUI, licencias, Carné JVPQF/Regente, Carné JVPE/Enfermería,
// etc.), no solo las de Regente/Enfermería (RTS 11.02.04:24 §6.3.1 exige acreditación vigente
// para TODO el personal). Complementa a check-doc-expiry, que es a nivel de SUCURSAL
// (branches.settings.legal/rent) y no toca datos de empleados individuales.
const WARN_DAYS = 60;
const DANGER_DAYS = 30;
const URGENT_DAYS = 7;
// Desde cuántos días antes de vencer entra al resumen de Talento Humano.
const RESUMEN_DIAS = 30;

// El Salvador es UTC-6. Mismo patrón que check-doc-expiry para no correr de día cerca de medianoche.
function todayCST(): Date {
  const cst = new Date(Date.now() - 6 * 3600_000);
  return new Date(`${cst.toISOString().split('T')[0]}T12:00:00`);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  // Auditoría 2026-07: gate obligatorio — cron.job (jobid 177) ya envía
  // x-cron-secret, confirmado. Ver AUDITORIA-2026-07.md.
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

    // Talento Humano (cargo 11, principal o secundario) recibe UN resumen
    // diario con todo lo vencido o por vencer, cada día hasta que se renueve
    // (decisión del usuario, 2026-12-17). Ya no recibe un aviso por documento.
    const { data: thEmps, error: thErr } = await supabase
      .from('employees')
      .select('id')
      .eq('status', 'ACTIVO')
      .or('role_id.eq.11,secondary_role_id.eq.11');
    if (thErr) throw thErr;
    const thIds = (thEmps || []).map((e) => String(e.id));

    const { data: employees, error: empErr } = await supabase
      .from('employees')
      .select('id, name, first_names, last_names, nombre_corto, branch_id, status, tipo_ficha, employee_documents, dui_fecha_vencimiento, carne_dependiente_url, carne_dependiente_vence')
      .neq('status', 'INACTIVO');
    if (empErr) throw empErr;

    const today = todayCST();
    const hoy = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);
    let created = 0;
    // Un aviso que falla para UNA persona no corta el ciclo ni el resumen de
    // TH: se anota y la corrida termina en error al final (revisión, 2026-12-18).
    const errores: string[] = [];
    // Por persona: sus documentos vencidos o que vencen en los próximos días.
    const resumen = new Map<string, { nombre: string; peor: number; docs: { dias: number; texto: string }[] }>();
    const anotar = (emp: any, nombre: string, label: string, fecha: string, dias: number) => {
      if (emp.status !== 'ACTIVO' || emp.tipo_ficha === 'tecnica' || dias > RESUMEN_DIAS) return;
      const f = fecha.split('-').reverse().join('/');
      const texto = dias < 0 ? `${label}, venció el ${f}`
        : `${label}, vence el ${f} (${dias === 0 ? 'hoy' : dias === 1 ? 'en 1 día' : `en ${dias} días`})`;
      const r = resumen.get(emp.id) ?? { nombre, peor: dias, docs: [] };
      r.peor = Math.min(r.peor, dias);
      r.docs.push({ dias, texto });
      resumen.set(emp.id, r);
    };

    for (const emp of employees || []) {
      const docs: any[] = Array.isArray(emp.employee_documents) ? [...emp.employee_documents] : [];
      // El carné DIGITAL de dependiente: su vencimiento lo lee
      // `leer-carne-dependiente` de la ficha del Consejo (2026-12-10).
      if (emp.carne_dependiente_url && emp.carne_dependiente_vence) {
        docs.push({ category: 'CARNE_DEPENDIENTE', title: 'Carné de dependiente de farmacia',
          url: emp.carne_dependiente_url, expiry_date: emp.carne_dependiente_vence });
      }
      // El nombre corto del portal, también para el resumen.
      const nombreResumen = emp.nombre_corto || `${emp.first_names || ''} ${emp.last_names || ''}`.trim() || emp.name || 'Sin nombre';
      if (emp.dui_fecha_vencimiento) {
        const v = new Date(emp.dui_fecha_vencimiento + 'T12:00:00');
        if (!isNaN(v.getTime())) anotar(emp, nombreResumen, 'DUI', String(emp.dui_fecha_vencimiento),
          Math.ceil((v.getTime() - today.getTime()) / 86_400_000));
      }
      if (docs.length === 0) continue;

      // El nombre corto del portal (el que la persona eligió), no el legal: es un aviso.

      for (const doc of docs) {
        if (!doc?.url || !doc?.expiry_date) continue;
        // El DUI ya lo avisa `avisar_dui_por_vencer` (cron de las 7:00, lee
        // `dui_fecha_vencimiento`). Avisarlo también acá mandaba TRES avisos
        // por un mismo DUI: frente, reverso y el del cron (2026-10-15). El
        // reverso nunca se avisa —trae la misma fecha que el frente—, y el
        // frente sólo cuando la ficha no tiene la fecha y el cron no lo ve.
        if (doc.category === 'DUI_REVERSO') continue;
        if ((doc.category === 'DUI_FRENTE' || doc.category === 'DUI_COMPLETO') && emp.dui_fecha_vencimiento) continue;
        const exp = new Date(doc.expiry_date + 'T12:00:00');
        if (isNaN(exp.getTime())) continue;

        const diffDays = Math.ceil((exp.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
        const label = doc.title || doc.category || 'Documento';
        anotar(emp, nombreResumen, label, String(doc.expiry_date), diffDays);
        const expDateStr = exp.toLocaleDateString('es-SV', { day: '2-digit', month: 'long', year: 'numeric' });

        let checkKey: string;
        let title: string;
        let body: string;

        if (diffDays < 0) {
          checkKey = `emp_doc_${emp.id}_${doc.category}_expired`;
          title = '🚨 Documento vencido';
          body = `Tu ${label} venció el ${expDateStr}. Renuévalo y pásale el nuevo a Talento Humano.`;
        } else if (diffDays <= URGENT_DAYS) {
          checkKey = `emp_doc_${emp.id}_${doc.category}_7d`;
          title = '🚨 Documento por vencer';
          body = `Tu ${label} vence el ${expDateStr} (en ${diffDays} días). Renuévalo y pásale el nuevo a Talento Humano.`;
        } else if (diffDays <= DANGER_DAYS) {
          checkKey = `emp_doc_${emp.id}_${doc.category}_30d`;
          title = '⚠️ Documento por vencer';
          body = `Tu ${label} vence el ${expDateStr} (en ${diffDays} días). Renuévalo y pásale el nuevo a Talento Humano.`;
        } else if (diffDays <= WARN_DAYS) {
          checkKey = `emp_doc_${emp.id}_${doc.category}_60d`;
          title = '📅 Documento por vencer';
          body = `Tu ${label} vence el ${expDateStr} (en ${diffDays} días). Renuévalo y pásale el nuevo a Talento Humano.`;
        } else {
          continue;
        }

        // El antiduplicado de las notificaciones: si falla, al empleado le
        // llega el mismo aviso de vencimiento en cada corrida.
        const { data: existing, error: existingErr } = await supabase
          .from('notifications')
          .select('id')
          .filter('metadata->>check_key', 'eq', checkKey)
          .limit(1);
        if (existingErr) { errores.push(`notifications(${checkKey}): ${existingErr.message}`); continue; }
        if (existing && existing.length > 0) continue;

        // A la persona, una vez por etapa. Talento Humano lo ve en el resumen.
        const recipients = [String(emp.id)];

        const { error: notifyErr } = await supabase.rpc('notify_employees', {
          p_recipients: recipients,
          p_type: 'DOCUMENT_EXPIRY',
          p_title: title,
          p_body: body,
          p_link: '/personal',
          p_metadata: {
            check_key: checkKey,
            employee_id: emp.id,
            doc_category: doc.category,
            exp_date: doc.expiry_date,
            days_left: diffDays,
          },
          p_push: true,
          p_branch_id: emp.branch_id ?? null,
        });
        if (notifyErr) { errores.push(`notify_employees(${checkKey}): ${notifyErr.message}`); continue; }
        created++;
      }
    }

    // ── El resumen de Talento Humano, uno por día ──────────────────────────
    let resumenEnviado = false;
    if (resumen.size > 0 && thIds.length > 0) {
      const { data: yaHoy, error: yaErr } = await supabase
        .from('notifications').select('id')
        .filter('metadata->>source', 'eq', 'docs-empleados-resumen')
        .filter('metadata->>dia', 'eq', hoy)
        .limit(1);
      if (yaErr) throw new Error(`notifications: ${yaErr.message}`);
      if ((yaHoy?.length ?? 0) === 0) {
        const personas = [...resumen.values()].sort((a, b) => a.peor - b.peor || a.nombre.localeCompare(b.nombre));
        const vencidas = personas.filter((p) => p.peor < 0).length;
        const cuerpo = personas.map((p) => `• ${p.nombre}: ` + p.docs.sort((a, b) => a.dias - b.dias).map((d) => d.texto).join('; ')).join('\n');
        const { error: rErr } = await supabase.rpc('notify_employees', {
          p_recipients: thIds,
          p_type: 'DOCUMENT_EXPIRY',
          p_title: `Documentos de empleados: ${personas.length} ${personas.length === 1 ? 'persona' : 'personas'}`
            + (vencidas > 0 ? `, ${vencidas} con algo vencido` : ''),
          p_body: 'Estos expedientes tienen documentos vencidos o que vencen pronto:\n\n' + cuerpo
            + '\n\nEste resumen llega cada día hasta que se renueven.',
          p_link: '/personal',
          p_metadata: { source: 'docs-empleados-resumen', dia: hoy, personas: personas.length, vencidas },
          p_push: true,
          p_branch_id: null,
        });
        if (rErr) throw new Error(`notify_employees(resumen): ${rErr.message}`);
        resumenEnviado = true;
      }
    }

    if (errores.length) console.error('check-employee-doc-expiry: avisos que fallaron:', errores);
    return new Response(JSON.stringify({ ok: errores.length === 0, created, personas_en_resumen: resumen.size, resumen: resumenEnviado, errores }), {
      status: errores.length ? 500 : 200,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('check-employee-doc-expiry error:', err);
    return new Response(JSON.stringify({ ok: false, error: String(err) }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
});
