import { createClient } from "npm:@supabase/supabase-js@2";
import { checkCronSecret, getCorsHeaders } from "../_shared/security.ts";

/* Qué documentos de la sala tienen vencimiento.
 *
 * ⚠️ Se mueve JUNTO con `documentosDeSucursal` de `src/utils/expedienteDeSucursal.js`
 * (la fuente de verdad del expediente en el portal y en la app). No se importa:
 * ese archivo arrastra `data/constants` y `edicionDeSucursal`, que no viajan al
 * bundle de Deno. Si allá se agrega un documento con fecha, o cambia la
 * condición que lo hace exigible (inyecciones, libros controlados, alquiler),
 * se agrega acá.
 *
 * Las mismas condiciones que el expediente: un documento que la sala no
 * necesita (desechos sin inyecciones, contrato en local propio) no avisa
 * aunque le haya quedado una fecha vieja guardada.
 *
 * Dos fechas que el expediente NO usa para su estado pero que se capturan en
 * los formularios y vencen de verdad, así que acá sí avisan:
 *   - `legal.extinguisherExpiration` (recarga de extintores, BranchTabInmueble)
 *   - `legal.nursingRegents[i].anualidadExp` (FormNursingRegents)
 *
 * Los `id` de los ocho originales NO se renombran: forman el `check_key` del
 * antiduplicado, y cambiarlos volvería a publicar todo lo ya avisado. */
interface DocConFecha { id: string; label: string; expDate: unknown }

/* La próxima fumigación: la última más la frecuencia (`fumigationEveryDays`).
 * Gemela de `proximaFumigacion` en `src/utils/expedienteDeSucursal.js`:
 * cambiar una exige cambiar la otra. Sin frecuencia, no vence (2026-11-11). */
// deno-lint-ignore no-explicit-any
function proximaFumigacion(legal: any): string | null {
  const cada = Number(legal?.fumigationEveryDays);
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(legal?.lastFumigationDate || ''));
  if (!Number.isInteger(cada) || cada <= 0 || cada > 366 || !m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + cada)).toISOString().slice(0, 10);
}

// deno-lint-ignore no-explicit-any
function documentosConVencimiento(branch: any): DocConFecha[] {
  const settings = branch?.settings || {};
  const legal = settings.legal || {};
  const rent = settings.rent || {};
  const propertyType = settings.propertyType || branch?.propertyType || 'OWNED';
  const hasInjections = !!legal.injections;
  const hasControlledBooks = !!legal.controlledBooks;
  const docs: DocConFecha[] = [
    { id: 'srsExpiration',        label: 'Permiso de funcionamiento SRS',           expDate: legal.srsExpiration },
    { id: 'municipalExpiration',  label: 'Solvencia Municipal',             expDate: legal.municipalExpiration },
    { id: 'regentCredentialExp',  label: 'Credencial JVQF (Regente)',       expDate: legal.regentCredentialExp },
    { id: 'pharmacovigilanceExp', label: 'Autorización Farmacovigilancia',  expDate: legal.pharmacovigilanceExp },
    { id: 'extinguisherExpiration', label: 'Recarga de extintores',         expDate: legal.extinguisherExpiration },
    { id: 'fumigationNext',       label: 'Fumigación',                      expDate: proximaFumigacion(legal) },
  ];
  if (hasControlledBooks) {
    docs.push({ id: 'controlledBooksExp', label: 'Resolución Libros Controlados', expDate: legal.controlledBooksExp });
  }
  if (hasInjections) {
    docs.push({ id: 'nursingServicePermitExp', label: 'Permiso Área Inyecciones', expDate: legal.nursingServicePermitExp });
    docs.push({ id: 'wasteExpiration', label: 'Contrato Desechos Bioinfecciosos', expDate: legal.wasteExpiration });
    const nurses = Array.isArray(legal.nursingRegents) ? legal.nursingRegents : [];
    // deno-lint-ignore no-explicit-any
    nurses.forEach((nurse: any, i: number) => {
      // El id de la fila es estable; el índice cambia si se quita una enfermera.
      const clave = nurse?.id != null ? String(nurse.id) : `i${i}`;
      docs.push({ id: `nurse_anualidad_${clave}`, label: `Anualidad (Enfermería ${i + 1})`, expDate: nurse?.anualidadExp });
    });
  }
  if (propertyType === 'RENTED' || propertyType === 'ALQUILADO') {
    docs.push({ id: 'rent_endDate', label: 'Contrato de Arrendamiento', expDate: rent.contract?.endDate });
  }
  const propios = Array.isArray(settings.customDocs) ? settings.customDocs : [];
  for (const doc of propios) {
    // Igual que `vencimientoEfectivo`: sin `hasExpiration` la fecha no cuenta.
    if (!doc?.hasExpiration || doc?.id == null) continue;
    docs.push({ id: `custom_${doc.id}`, label: String(doc.title || 'Documento'), expDate: doc.expDate });
  }
  return docs;
}

/** 'YYYY-MM-DD' de un día que existe, o null. «2026-02-30» y «30/01/2026» no pasan. */
function fechaValida(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return s;
}

// Desde cuántos días antes de vencer entra al resumen.
const AVISAR_DESDE_DIAS = 60;

function todayCST(): Date {
  const cst = new Date(Date.now() - 6 * 3600_000);
  return new Date(`${cst.toISOString().split('T')[0]}T12:00:00`);
}

Deno.serve(async (req) => {
  // Allow manual triggers via POST (no body required)
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: getCorsHeaders(req) });
  }

  // Auditoría 2026-07: gate obligatorio — cron.job (jobid 17) ya envía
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

    /* Destinatarios: el Administrador (cargo 3, principal o secundario), y
     * nadie más. Decisión del usuario, 2026-12-17: «solo a talento humano, y
     * administrador si son contratos de alquileres, o cosas así». Antes iba a
     * todo cargo que pudiera ver Sucursales, un aviso por documento y etapa;
     * ahora es UN resumen diario con todo lo vencido o por vencer, que se
     * repite cada día hasta que el documento se renueva. */
    const { data: admins, error: admErr } = await supabase
      .from('employees')
      .select('id')
      .eq('status', 'ACTIVO')
      .or('role_id.eq.3,secondary_role_id.eq.3');
    if (admErr) throw new Error(`employees: ${admErr.message}`);
    const destinatarios = (admins || []).map((e) => String(e.id));
    if (destinatarios.length === 0) throw new Error('No hay un Administrador activo: no hay a quién avisar.');

    const { data: filas, error: branchErr } = await supabase
      .from('branches')
      .select('id, name, settings');
    if (branchErr) throw branchErr;

    // Desde el 2026-10-29 el expediente (legal, rent…) vive en
    // `sucursal_expediente` y no en `branches.settings`. Si falla esta lectura
    // se corta: sin ella no hay nada que vencer y el cron vería un 200 vacío.
    const { data: expedientes, error: expErr } = await supabase
      .from('sucursal_expediente')
      .select('branch_id, datos');
    if (expErr) throw expErr;
    // deno-lint-ignore no-explicit-any
    const expDe = new Map((expedientes || []).map((e: any) => [Number(e.branch_id), e.datos || {}]));
    // deno-lint-ignore no-explicit-any
    const branches = (filas || []).map((b: any) => ({
      ...b,
      settings: { ...(typeof b.settings === 'string' ? JSON.parse(b.settings) : (b.settings || {})), ...(expDe.get(Number(b.id)) || {}) },
    }));

    const today = todayCST();
    const hoy = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);
    let descartados = 0;
    const lineas: { dias: number; texto: string }[] = [];

    for (const branch of branches || []) {
      for (const doc of documentosConVencimiento(branch)) {
        if (doc.expDate == null || doc.expDate === '') continue;
        const expDate = fechaValida(doc.expDate);
        if (!expDate) {
          // Sin esto salía «vence el Invalid Date (en NaN días)».
          console.warn(`check-doc-expiry: fecha inválida descartada — sucursal ${branch.id} (${branch.name}), ${doc.id}: ${JSON.stringify(doc.expDate)}`);
          descartados++;
          continue;
        }
        const exp = new Date(expDate + 'T12:00:00');
        const dias = Math.ceil((exp.getTime() - today.getTime()) / 86_400_000);
        if (dias > AVISAR_DESDE_DIAS) continue;
        const fecha = expDate.split('-').reverse().join('/');
        lineas.push({ dias, texto: dias < 0
          ? `• ${branch.name}: ${doc.label}, venció el ${fecha}`
          : `• ${branch.name}: ${doc.label}, vence el ${fecha} (${dias === 0 ? 'hoy' : dias === 1 ? 'en 1 día' : `en ${dias} días`})` });
      }
    }

    if (lineas.length === 0) {
      return new Response(JSON.stringify({ ok: true, documentos: 0, resumen: false, descartados }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Uno por día: si el cron corre dos veces, el segundo no repite.
    const { data: yaHoy, error: yaErr } = await supabase
      .from('notifications').select('id')
      .filter('metadata->>source', 'eq', 'docs-sucursales-resumen')
      .filter('metadata->>dia', 'eq', hoy)
      .limit(1);
    if (yaErr) throw new Error(`notifications: ${yaErr.message}`);
    if ((yaHoy?.length ?? 0) > 0) {
      return new Response(JSON.stringify({ ok: true, documentos: lineas.length, resumen: false, ya_enviado: true, descartados }), {
        headers: { 'Content-Type': 'application/json' },
      });
    }

    lineas.sort((x, y) => x.dias - y.dias);
    const vencidos = lineas.filter((l) => l.dias < 0).length;
    const { error: notErr } = await supabase.rpc('notify_employees', {
      p_recipients: destinatarios,
      p_type: 'DOCUMENT_EXPIRY',
      p_title: vencidos > 0
        ? `Documentos de sucursales: ${vencidos} vencido${vencidos === 1 ? '' : 's'}`
        : `Documentos de sucursales por vencer: ${lineas.length}`,
      p_body: 'Estos documentos están vencidos o vencen pronto:\n\n' + lineas.map((l) => l.texto).join('\n')
        + '\n\nEste resumen llega cada día hasta que se renueven.',
      p_link: '/sucursales',
      p_metadata: { source: 'docs-sucursales-resumen', dia: hoy, documentos: lineas.length, vencidos },
      p_push: true,
      p_branch_id: null,
    });
    if (notErr) throw new Error(`notify_employees: ${notErr.message}`);

    return new Response(JSON.stringify({ ok: true, documentos: lineas.length, vencidos, resumen: true, descartados }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('check-doc-expiry error:', err);
    return new Response(JSON.stringify({ ok: false, error: String(err) }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
});
