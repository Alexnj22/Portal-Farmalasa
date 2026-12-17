/**
 * Reponer en la caja el abono de una corrección cuyo reemplazo no entró
 * (2026-12-17). Lo usan `creditos-erp` (el primer intento, al aprobar) y
 * `sync-creditos` (los reintentos, cada 10 minutos). La fila vive en
 * `creditos_abonos_por_reponer`.
 *
 * Antes de abonar SIEMPRE se relee el crédito: si el reemplazo ya está (un
 * intento anterior entró sin contestar), no se vuelve a abonar.
 */
import { abonarEnOrigen, abonosDelCredito } from "./creditos.ts";
import { abonoRepuesto } from "./abonoRepuesto.ts";

// deno-lint-ignore no-explicit-any
type Supa = any;

export interface PorReponer {
  id?: number;
  solicitud_id?: string | null;
  branch_id: number;
  credito_erp: string;
  monto: number;
  forma: string;
  documento: string | null;
  ids_tras_borrar: string[];
  datos: Record<string, unknown>;
  intentos?: number;
  avisado_at?: string | null;
}

/** Tras tantas vueltas se deja de mirar (unos 3 días de horario de sync). */
export const INTENTOS_MAXIMOS = 200;

export async function reponerEnLaCaja(
  cookie: string, erpId: number, p: PorReponer, soloMirar = false,
): Promise<{ ok: true; erpAbonoId: string; yaEstaba: boolean } | { ok: false; error: string }> {
  try {
    const antes = await abonosDelCredito(cookie, erpId, p.credito_erp);
    const ya = abonoRepuesto(p.ids_tras_borrar, antes, Number(p.monto));
    if (ya?.erp_id) return { ok: true, erpAbonoId: String(ya.erp_id), yaEstaba: true };
    /* Ya se avisó que hay que abonarlo a mano: desde ahí el portal NO abona,
     * sólo mira si alguien ya lo hizo para cerrar el pendiente. Abonar los
     * dos sería cobrarle de menos al crédito. */
    if (soloMirar) return { ok: false, error: "Esperando que lo abonen a mano en la caja." };

    const r = await abonarEnOrigen(cookie, p.credito_erp, Number(p.monto), p.forma, p.documento ?? "");
    // La palabra de la caja no prueba nada: se relee.
    const despues = await abonosDelCredito(cookie, erpId, p.credito_erp);
    const nuevo = abonoRepuesto(p.ids_tras_borrar, despues, Number(p.monto));
    if (nuevo?.erp_id) return { ok: true, erpAbonoId: String(nuevo.erp_id), yaEstaba: false };
    return {
      ok: false,
      error: r.ok ? "La caja dijo que sí, pero el abono no aparece."
        : `La caja no lo aceptó: ${String((r.datos as Record<string, unknown>)?.msg ?? r.crudo).slice(0, 200)}`,
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message || "Sin respuesta de la caja" };
  }
}

/**
 * La fila nueva en `creditos_abonos_portal`, copiada de la vieja en lo que no
 * cambió —incluida la fecha: el cobro ocurrió ese día y es ese corte el que lo
 * tiene que contar—. `datos.viejo` es la fila vieja tal como quedó al anularla.
 */
export async function anotarAbonoRepuesto(
  supabase: Supa, p: PorReponer, erpAbonoId: string,
): Promise<string | null> {
  const d = p.datos ?? {};
  const viejo = (d.viejo ?? {}) as Record<string, unknown>;
  const monto = Number(p.monto);
  const saldoAntes = viejo.saldo_antes == null ? null : Number(viejo.saldo_antes);
  const { error } = await supabase.from("creditos_abonos_portal").insert({
    pago_id: viejo.pago_id ?? null,
    branch_id: p.branch_id,
    credito_erp: p.credito_erp,
    factura_erp: viejo.factura_erp ?? null,
    cliente: String(viejo.cliente ?? d.cliente ?? ""),
    monto: Number(monto.toFixed(2)),
    forma: p.forma,
    documento: p.documento || null,
    saldo_antes: saldoAntes,
    saldo_despues: saldoAntes == null ? null : Number((saldoAntes - monto).toFixed(2)),
    // Quien COBRÓ, no quien firmó la corrección.
    abonado_por: viejo.abonado_por ?? d.solicitante ?? null,
    ...(viejo.created_at ? { created_at: viejo.created_at } : {}),
    fecha_documento: (d.fecha_documento as string | null) || (viejo.fecha_documento ?? null),
    comprobante_url: (d.comprobante_url as string | null) || (viejo.comprobante_url ?? null),
    lectura: d.lectura ?? null,
    pos_proveedor: (d.pos as string | null) || (viejo.pos_proveedor ?? null),
    erp_abono_id: erpAbonoId,
  });
  return error ? error.message : null;
}

/**
 * Los reintentos: cada fila pendiente, una vez. Lo llama `sync-creditos` con su
 * sesión de la caja ya abierta. Nunca lanza: una fila que falla no frena las
 * demás ni la sincronización. Al final avisa lo que lleva más de 30 minutos.
 */
export async function reponerPendientes(
  supabase: Supa, cookie: string, mapa: { branchId: number; erpId: number }[],
): Promise<{ repuestos: number; fallidos: number; avisados: number; errores: string[] }> {
  const errores: string[] = [];
  let repuestos = 0, fallidos = 0, avisados = 0;
  const { data: filas, error } = await supabase.from("creditos_abonos_por_reponer")
    .select("id, solicitud_id, branch_id, credito_erp, monto, forma, documento, ids_tras_borrar, datos, intentos, avisado_at")
    .is("repuesto_at", null).lt("intentos", INTENTOS_MAXIMOS)
    /* Lo que se intentó hace menos de 5 minutos se deja quieto: puede ser el
     * primer intento, que `creditos-erp` todavía está haciendo. Dos intentos
     * a la vez abonarían dos veces. */
    .or(`ultimo_intento_at.is.null,ultimo_intento_at.lt.${new Date(Date.now() - 5 * 60_000).toISOString()}`)
    .order("created_at", { ascending: true }).limit(20);
  if (error) return { repuestos, fallidos, avisados, errores: [`leyendo pendientes: ${error.message}`] };

  for (const p of (filas ?? []) as PorReponer[]) {
    const erpId = mapa.find((m) => m.branchId === Number(p.branch_id))?.erpId;
    if (!erpId) { errores.push(`por reponer ${p.id}: sala ${p.branch_id} sin caja`); continue; }
    const r = await reponerEnLaCaja(cookie, erpId, p, Boolean(p.avisado_at));
    if (r.ok) {
      const eAnotar = await anotarAbonoRepuesto(supabase, p, r.erpAbonoId);
      if (eAnotar) errores.push(`por reponer ${p.id} (anotar): ${eAnotar}`);
      const { error: eMarca } = await supabase.from("creditos_abonos_por_reponer")
        .update({ repuesto_at: new Date().toISOString(), erp_abono_id: r.erpAbonoId,
                  intentos: Number(p.intentos ?? 0) + (r.yaEstaba ? 0 : 1),
                  ultimo_intento_at: new Date().toISOString(), ultimo_error: null })
        .eq("id", p.id);
      if (eMarca) errores.push(`por reponer ${p.id} (marcar): ${eMarca.message}`);
      repuestos++;
    } else {
      const { error: eMarca } = await supabase.from("creditos_abonos_por_reponer")
        .update({ intentos: Number(p.intentos ?? 0) + 1, ultimo_intento_at: new Date().toISOString(),
                  ultimo_error: r.error.slice(0, 500) })
        .eq("id", p.id);
      if (eMarca) errores.push(`por reponer ${p.id} (marcar fallo): ${eMarca.message}`);
      fallidos++;
    }
  }

  const { data: n, error: eAviso } = await supabase.rpc("avisar_abonos_por_reponer");
  if (eAviso) errores.push(`avisar: ${eAviso.message}`);
  else avisados = Number(n ?? 0);
  return { repuestos, fallidos, avisados, errores };
}
