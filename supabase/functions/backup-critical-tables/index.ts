// supabase/functions/backup-critical-tables/index.ts
// Backup semanal de las tablas de trabajo manual/configuración al bucket
// privado 'backups' (gzip). Los datos del ERP (ventas/inventario/productos)
// NO se exportan: se recuperan por resync. Cron: domingos 08:00 UTC (2am SV).
// Retención: elimina backups de más de 60 días.

import { createClient } from "npm:@supabase/supabase-js@2";
import { requireInvokeSecret } from "../_shared/security.ts";

const TABLES = [
  "employees", "roles", "role_permissions", "branches", "shifts", "holidays",
  "employee_branches", "employee_events", "employee_documents", "employee_rosters",
  "product_stock_params", "dispatch_rules", "stock_config", "minmax_ignored",
  "product_categories", "erp_sucursal_map",
  "kiosk_devices", "overtime_bank", "payroll_periods", "payroll_entries",
  // Cómo se pagó cada día y las diferencias de quincenas ya pagadas (2026-12-23)
  "planilla_dias_pagados", "planilla_ajustes",
  "vacation_plan_headers", "vacation_plans",
  // ── Bitácoras: el registro que la norma manda conservar MÁS tiempo ──────
  // RTS 11.02.04:24 §6.2.16 conserva temperatura y humedad **2 años**, y la
  // Guía de Verificación de BPAD 3.12 la dispensación bajo receta 1 año. No
  // se recuperan por resync: se anotan a mano en la sala y no existen en
  // ningún otro sistema.
  //
  // Y el respaldo es una de las CINCO secciones obligatorias del protocolo de
  // supervisión del sistema electrónico que exige el §6.1.15 para llevar las
  // bitácoras en digital. Hasta el 2026-09-03 ninguna de las 7 tablas estaba
  // acá: el control existía como frase y no alcanzaba lo que iba a declarar.
  // Pesan 1.3 MB en total.
  //
  // ⚠️ Esta lista y el whitelist de `backup_dump_table` (migración
  // 20260903174328) son la MISMA lista dicha dos veces, y se mueven juntas.
  // Una tabla agregada sólo acá vuelve `TABLE_NOT_ALLOWED`, y como el contador
  // de fallos hace que la corrida entera reporte `ok: false`, se cae el
  // respaldo COMPLETO — no sólo la tabla nueva.
  "bitacora_areas", "bitacora_lecturas", "bitacora_limpiezas",
  "bitacora_correcciones", "bitacora_cierres", "bitacora_dispensaciones",
  "bitacora_folios",
  // Anular una limpieza hacía DELETE sin dejar rastro. Desde el 2026-09-03 la
  // foto de lo anulado (y de lo corregido) vive acá, así que esta tabla ES el
  // registro: sin ella, el respaldo guardaría la limpieza que quedó y no la
  // que alguien quitó.
  "bitacora_limpiezas_historial",
  // ── Y la RECETA, que es la otra mitad del renglón ───────────────────────
  // Respaldar `bitacora_dispensaciones` sin esto guarda exactamente la mitad
  // que se puede reconstruir del ERP —producto, lote, cantidad, vencimiento— y
  // deja fuera la que no: el paciente, el prescriptor y la URL de la foto. Que
  // es, palabra por palabra, lo que piden los ítems 3.5 y 3.12 de la Guía.
  //
  // `dispensacion_clases` va también: sin ella no se sabe POR QUÉ un producto
  // estaba en un libro y no en el otro, y ese motivo es la respuesta escrita a
  // la pregunta del inspector.
  "recetas", "receta_items", "medicos", "dispensacion_clases",
  // ── Inyecciones: quién aplicó qué, a quién y cuándo ─────────────────────
  // Es la bitácora de la sala que el inspector cruza contra las ventas de
  // inyectables, y se anota a mano: no se reconstruye de ningún otro sistema.
  // Faltaba acá desde que existe (auditoría del 2026-10-28).
  "inyeccion_aplicaciones",
  // El libro de inyectables lo pide el CSSP por tener inyectorio; lo demás
  // nació después del 3-sep y faltaba (auditoría del 2026-11-13): cumplimiento
  // (farmacovigilancia, bajas, capacitación), visitas del regente (RTS 6.1.3),
  // revisión de lotes del libro y el listado AWaRe (RTS 6.1.15). Misma lista
  // que `backup_dump_table` (migración 20261113161226).
  "inyeccion_libro", "cumplimiento_registros", "regencia_visitas",
  "libro_lote_revisiones", "antibioticos_aware", "antibioticos_producto",
  // ── La más grande, AL FINAL ─────────────────────────────────────────────
  // ~10k filas nuevas por semana. El 2026-11-15 la función murió por memoria
  // justo acá, y como iba en el medio se llevó todas las bitácoras de atrás.
  // Si alguna vez vuelve a reventar, que sea después de lo que la norma exige.
  "audit_logs",
];

const RETENTION_DAYS = 60;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * Vuelca una tabla ya comprimida, SIN parsear el JSON.
 *
 * Hasta el 2026-11-15 se hacía `admin.rpc()` → objeto en memoria →
 * `JSON.stringify` → Blob → gzip: cuatro copias de la tabla a la vez, y con
 * audit_logs (57.5k filas) la función murió con «Memory limit exceeded». Ahora
 * el cuerpo de la respuesta de PostgREST pasa directo al gzip, así que en
 * memoria sólo queda el archivo comprimido. `backup_dump_table` devuelve `json`
 * (no `jsonb`) para que el texto salga tal cual.
 */
async function dumpGzip(supabaseUrl: string, serviceKey: string, table: string): Promise<Uint8Array> {
  const resp = await fetch(`${supabaseUrl}/rest/v1/rpc/backup_dump_table`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
    },
    body: JSON.stringify({ p_table: table }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!resp.ok || !resp.body) {
    throw new Error(`HTTP ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
  }
  const stream = resp.body.pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);

  if (!requireInvokeSecret(req, "sync")) return json({ ok: false, error: "UNAUTHORIZED" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (!supabaseUrl || !serviceKey) return json({ ok: false, error: "MISSING_ENV" });
  const admin = createClient(supabaseUrl, serviceKey);

  const today = new Date(Date.now() - 6 * 3600 * 1000).toISOString().split("T")[0];
  const results: Record<string, unknown> = {};
  let okCount = 0, failCount = 0, totalBytes = 0;

  try {
    // 1. Exportar cada tabla (RPC con whitelist, solo service_role)
    for (const table of TABLES) {
      try {
        const compressed = await dumpGzip(supabaseUrl, serviceKey, table);
        // El conteo ya no sale del array (no se parsea): se pide aparte.
        const { count, error: errCount } = await admin.from(table)
          .select("*", { count: "exact", head: true });
        if (errCount) console.error(`[backup-critical-tables] conteo ${table}:`, errCount.message);
        const rows = count ?? null;
        const path = `${today}/${table}.json.gz`;
        const { error: upErr } = await admin.storage.from("backups")
          .upload(path, compressed, { contentType: "application/gzip", upsert: true });
        if (upErr) throw new Error(upErr.message);
        results[table] = { rows, kb: Math.round(compressed.byteLength / 1024) };
        totalBytes += compressed.byteLength;
        okCount++;
      } catch (e) {
        results[table] = { error: String((e as Error)?.message ?? e) };
        failCount++;
      }
    }

    // 2. Retención: borrar carpetas (YYYY-MM-DD) de más de RETENTION_DAYS
    try {
      const cutoff = new Date(Date.now() - RETENTION_DAYS * 86400 * 1000).toISOString().split("T")[0];
      const { data: folders, error: errFolders } = await admin.storage.from("backups").list("", { limit: 200 });
      if (errFolders) throw errFolders;
      for (const f of folders ?? []) {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(f.name) || f.name >= cutoff) continue;
        const { data: files, error: errFiles } = await admin.storage.from("backups").list(f.name, { limit: 100 });
        if (errFiles) throw errFiles;
        const paths = (files ?? []).map((x) => `${f.name}/${x.name}`);
        if (paths.length) {
          const { error: errRemove } = await admin.storage.from("backups").remove(paths);
          if (errRemove) throw errRemove;
        }
      }
    } catch (e) {
      // La retención no bloquea el backup, pero tampoco se calla.
      console.error("[backup-critical-tables] retención:", (e as Error)?.message ?? e);
    }

    const backupOk = failCount === 0;
    const failedTables = Object.entries(results)
      .filter(([, v]) => (v as any)?.error)
      .map(([k]) => k);
    const { error: errEscritura } = await admin.from("backup_sync_log").insert({
      success: backupOk,
      error_msg: backupOk ? null : failedTables.join(", ").slice(0, 2000),
      tables_ok: okCount,
      tables_failed: failCount,
      total_kb: Math.round(totalBytes / 1024),
    });
    if (errEscritura) console.error("[backup-critical-tables] backup_sync_log:", errEscritura.message);

    return json({
      ok: backupOk,
      date: today,
      tables_ok: okCount,
      tables_failed: failCount,
      total_kb: Math.round(totalBytes / 1024),
      results,
    });
  } catch (e) {
    try {
      const { error: errEscritura } = await admin.from("backup_sync_log").insert({
        success: false,
        error_msg: String((e as Error)?.message ?? e).slice(0, 2000),
      });
      if (errEscritura) console.error("[backup-critical-tables] backup_sync_log:", errEscritura.message);
    } catch { /* logging no debe tapar el error original */ }
    return json({ ok: false, error: "UNHANDLED", details: String((e as Error)?.message ?? e) });
  }
});
