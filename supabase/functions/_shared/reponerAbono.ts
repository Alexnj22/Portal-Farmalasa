/**
 * Reponer en la caja el abono de una corrección cuyo reemplazo no entró
 * (2026-12-17). Lo usan `creditos-erp` (el primer intento, al aprobar) y
 * `sync-creditos` (los reintentos, cada 10 minutos). La fila vive en
 * `creditos_abonos_por_reponer`.
 *
 * Antes de abonar SIEMPRE se relee el crédito: si el reemplazo ya está (un
 * intento anterior entró sin contestar), no se vuelve a abonar. Y mientras la
 * fila esté pendiente, el crédito no acepta otro abono (`reposicionPendiente`).
 */
import { abonarEnOrigen, abonosDelCredito } from "./creditos.ts";
import { abonoRepuesto } from "./abonoRepuesto.ts";
import { esEfectivo } from "./cobroCredito.ts";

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

/** A partir de aquí el portal deja de abonar y avisa: lo abona una persona. */
export const MINUTOS_PARA_AVISAR = 30;

/**
 * ¿Tiene este crédito un abono corregido esperando reponerse? Mientras lo
 * tenga (`repuesto_at` y `cerrado_at` vacíos: el mismo criterio que la
 * pantalla, `fetchAbonosPorReponer`), el portal no le acepta otro abono ni otra corrección (2026-12-17): un
 * abono nuevo del mismo monto se confundiría con la reposición. Si no se puede
 * leer, se responde que sí: frenar un cobro un momento se arregla, abonar de
 * menos al crédito no.
 */
export async function reposicionPendiente(
  supabase: Supa, sala: number, credito: string,
): Promise<boolean> {
  const { data, error } = await supabase.from("creditos_abonos_por_reponer")
    .select("id").eq("branch_id", sala).eq("credito_erp", String(credito))
    // Vigente = ni repuesto ni cerrado a mano. Sin tope de intentos: pasado el
    // tope el cron deja de mirar, pero el freno sigue hasta que una persona lo
    // cierre (`cerrar_reposicion`). Antes se soltaba solo, en silencio.
    .is("repuesto_at", null).is("cerrado_at", null).limit(1);
  if (error) {
    console.error(`[reponerAbono] leyendo pendientes credito=${credito}: ${error.message}`);
    return true;
  }
  return (data ?? []).length > 0;
}

const VIEJO_SIGUE = "El abono viejo sigue en la caja: la corrección no llegó a borrarlo, así que no hay nada que reponer.";

export const MENSAJE_PENDIENTE =
  "Este crédito tiene un abono corregido esperando entrar en la caja. "
  + "Espera unos minutos y vuelve a intentarlo.";

/**
 * Los abonos de la caja que el portal ya anotó como OTRO cobro de este
 * crédito: ninguno de ésos puede ser la reposición. El que anotó ESTA misma
 * reposición (`repone_id`) se devuelve aparte: si existe, ya está hecha.
 */
async function loQueElPortalYaAnoto(
  supabase: Supa, p: PorReponer,
): Promise<{ ajenos: string[]; propio: string | null }> {
  const { data, error } = await supabase.from("creditos_abonos_portal")
    .select("erp_abono_id, repone_id, anulado_at")
    .eq("branch_id", p.branch_id).eq("credito_erp", p.credito_erp)
    .not("erp_abono_id", "is", null);
  if (error) throw new Error(`leyendo los abonos anotados: ${error.message}`);
  const filas = (data ?? []) as { erp_abono_id: string; repone_id: number | null; anulado_at: string | null }[];
  const propia = p.id == null ? null
    : filas.find((f) => Number(f.repone_id) === Number(p.id) && !f.anulado_at);
  return {
    ajenos: filas.filter((f) => p.id == null || Number(f.repone_id) !== Number(p.id)).map((f) => String(f.erp_abono_id)),
    propio: propia ? String(propia.erp_abono_id) : null,
  };
}

const SIN_DOCUMENTO = "Hay un abono en la caja que podría ser el corregido, pero sin documento no se "
  + "puede saber si es éste u otro cobro. Ciérralo a mano en Cuentas por cobrar.";

const DUDOSO = "Hay más de un abono en la caja que podría ser el corregido. "
  + "No se abonó otra vez: hay que revisarlo a mano.";

export async function reponerEnLaCaja(
  supabase: Supa, cookie: string, erpId: number, p: PorReponer, soloMirar = false,
): Promise<{ ok: true; erpAbonoId: string; yaEstaba: boolean } | { ok: false; error: string; viejoSigue?: boolean }> {
  try {
    const anotado = await loQueElPortalYaAnoto(supabase, p);
    // Un intento anterior lo repuso y lo anotó; sólo faltó marcarlo.
    if (anotado.propio) return { ok: true, erpAbonoId: anotado.propio, yaEstaba: true };
    /* La marca (2026-12-21): una reposición en efectivo sin documento va a la
     * caja con num_doc «PORTAL R{id}», guardada en `datos.marca` ANTES del
     * primer abono. Una fila que ya se intentó sin marca sigue sin ella: el
     * abono de ese intento, si entró, no la tiene. */
    let marca = typeof p.datos?.marca === "string" ? String(p.datos.marca) : null;
    if (!marca && !soloMirar && p.id != null && !(Number(p.intentos ?? 0) > 0)
        && esEfectivo(p.forma) && !String(p.documento ?? "").trim()) {
      const datos = { ...(p.datos ?? {}), marca: `PORTAL R${p.id}` };
      const { error: eMarca } = await supabase.from("creditos_abonos_por_reponer")
        .update({ datos }).eq("id", p.id).is("repuesto_at", null);
      if (eMarca) return { ok: false, error: `No se pudo guardar la marca antes de abonar: ${eMarca.message}` };
      p.datos = datos;
      marca = datos.marca;
    }
    const documento = String(p.documento ?? "").trim() || marca;
    const buscado = { monto: Number(p.monto), forma: p.forma, documento };

    const enLaCaja = await abonosDelCredito(cookie, erpId, p.credito_erp);
    /* La reposición nace ANTES de borrar el viejo (2026-12-17). Si el viejo
     * sigue en la caja, el borrado no ocurrió y no hay nada que reponer:
     * abonar sería cobrarle dos veces al crédito. */
    const viejoErp = String((p.datos ?? {}).abono_viejo_erp ?? "");
    if (viejoErp && enLaCaja.some((a) => String(a.erp_id) === viejoErp)) {
      return { ok: false, error: VIEJO_SIGUE, viejoSigue: true };
    }
    const antes = abonoRepuesto(p.ids_tras_borrar, enLaCaja, buscado, anotado.ajenos);
    /* Un abono nuevo del mismo monto y forma SIN nuestro documento es dudoso,
     * nunca «no entró» (Revisión, 2026-12-21): la caja pudo perder la marca, o
     * lo abonó una persona a mano. No se abona otra vez. */
    if (documento && !antes
        && abonoRepuesto(p.ids_tras_borrar, enLaCaja, { ...buscado, documento: null }, anotado.ajenos)) {
      return { ok: false, error: SIN_DOCUMENTO };
    }
    if (antes && "dudoso" in antes) return { ok: false, error: DUDOSO };
    /* Pasada la media hora (o con el aviso enviado) el abono que aparezca lo
     * pudo poner una persona... o pudo ser una cuota cobrada directo en la
     * caja mientras tanto. Sin documento (lo normal en efectivo) no hay cómo
     * distinguirlos, y tomar la cuota por la reposición inventa un faltante en
     * el corte y deja la reposición sin hacer (revisión del 2026-12-17). Ahí
     * no se casa solo: lo cierra una persona, con nota (`cerrar_reposicion`).
     * Con documento, sí. */
    if (soloMirar && antes && "abono" in antes && !documento) {
      return { ok: false, error: SIN_DOCUMENTO };
    }
    if (antes?.abono.erp_id) return { ok: true, erpAbonoId: String(antes.abono.erp_id), yaEstaba: true };
    /* Ya se avisó (o ya pasó la hora de avisar) que hay que abonarlo a mano:
     * desde ahí el portal NO abona, sólo mira si alguien ya lo hizo para
     * cerrar el pendiente. Abonar los dos sería cobrarle de menos al crédito. */
    if (soloMirar) return { ok: false, error: "Esperando que lo abonen a mano en la caja." };

    const r = await abonarEnOrigen(cookie, p.credito_erp, Number(p.monto), p.forma, documento ?? "");
    // La palabra de la caja no prueba nada: se relee.
    const despues = abonoRepuesto(p.ids_tras_borrar, await abonosDelCredito(cookie, erpId, p.credito_erp),
      buscado, anotado.ajenos);
    if (despues && "dudoso" in despues) return { ok: false, error: DUDOSO };
    if (despues?.abono.erp_id) return { ok: true, erpAbonoId: String(despues.abono.erp_id), yaEstaba: false };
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
  const { data: nuevo, error } = await supabase.from("creditos_abonos_portal").insert({
    pago_id: viejo.pago_id ?? null,
    detalle: viejo.detalle ?? null,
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
    repone_id: p.id ?? null,
  }).select("id").maybeSingle();
  // Las reservas que cubría el abono viejo pasan a éste (2026-12-26).
  if (!error && nuevo?.id != null && viejo.id != null) {
    const { error: eAp } = await supabase.from("apartado_aplicaciones").update({ abono_id: nuevo.id }).eq("abono_id", viejo.id);
    if (eAp) console.error(`[reponer] reservas del abono ${viejo.id}: ${eAp.message}`);
  }
  /* Ya estaba anotada por un intento anterior (el índice único de
   * `repone_id`): no es un error, y anotarla otra vez contaría el cobro dos
   * veces en el corte. */
  if (error && error.code === "23505" && p.id != null) {
    /* Sólo es «ya estaba» si la fila que ya existe es la de ESTE abono. Si
     * otro camino anotó un abono DISTINTO para esta reposición, son dos abonos
     * en la caja para una sola: no se tapa, se dice. */
    const { data: ya, error: eYa } = await supabase.from("creditos_abonos_portal")
      .select("erp_abono_id").eq("repone_id", p.id).maybeSingle();
    if (eYa) return `leyendo la reposición ya anotada: ${eYa.message}`;
    if (String(ya?.erp_abono_id ?? "") === String(erpAbonoId)) return null;
    return `Esta reposición ya está anotada con el abono n.º ${ya?.erp_abono_id ?? "?"}, no con el ${erpAbonoId}.`;
  }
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
    .select("id, created_at, solicitud_id, branch_id, credito_erp, monto, forma, documento, ids_tras_borrar, datos, intentos, avisado_at")
    .is("repuesto_at", null).is("cerrado_at", null).lt("intentos", INTENTOS_MAXIMOS)
    /* Lo que se intentó hace menos de 5 minutos se deja quieto: puede ser el
     * primer intento, que `creditos-erp` todavía está haciendo. Dos intentos
     * a la vez abonarían dos veces. */
    .or(`ultimo_intento_at.is.null,ultimo_intento_at.lt.${new Date(Date.now() - 5 * 60_000).toISOString()}`)
    .order("created_at", { ascending: true }).limit(20);
  if (error) return { repuestos, fallidos, avisados, errores: [`leyendo pendientes: ${error.message}`] };

  const horaDeAvisar = Date.now() - MINUTOS_PARA_AVISAR * 60_000;
  for (const p of (filas ?? []) as (PorReponer & { created_at: string })[]) {
    const erpId = mapa.find((m) => m.branchId === Number(p.branch_id))?.erpId;
    if (!erpId) { errores.push(`por reponer ${p.id}: sala ${p.branch_id} sin caja`); continue; }
    /* Pasada la hora de avisar, el portal ya no abona aunque el aviso todavía
     * no haya salido: el aviso sale al final de ESTA vuelta, y un abono
     * intentado ahora podría entrar tarde y sumarse al que hagan a mano. */
    const soloMirar = Boolean(p.avisado_at) || Date.parse(p.created_at) < horaDeAvisar;
    const r = await reponerEnLaCaja(supabase, cookie, erpId, p, soloMirar);
    if (r.ok) {
      /* Primero se anota y SÓLO después se marca repuesto. Al revés, un fallo
       * al anotar dejaba el cobro fuera del corte para siempre; y un fallo al
       * marcar se corrige solo en la próxima vuelta (ve su fila anotada). */
      const eAnotar = await anotarAbonoRepuesto(supabase, p, r.erpAbonoId);
      const { error: eMarca } = await supabase.from("creditos_abonos_por_reponer")
        .update({
          ...(eAnotar ? {} : { repuesto_at: new Date().toISOString() }),
          erp_abono_id: r.erpAbonoId,
          intentos: Number(p.intentos ?? 0) + (r.yaEstaba ? 0 : 1),
          ultimo_intento_at: new Date().toISOString(),
          ultimo_error: eAnotar ? `Entró en la caja pero no se anotó: ${eAnotar}`.slice(0, 500) : null,
        })
        .eq("id", p.id).is("cerrado_at", null);
      if (eAnotar) { errores.push(`por reponer ${p.id} (anotar): ${eAnotar}`); fallidos++; }
      else repuestos++;
      if (eMarca) errores.push(`por reponer ${p.id} (marcar): ${eMarca.message}`);
    } else if (r.viejoSigue) {
      /* Pasados los 5 minutos de arriba, la corrección que la creó ya terminó
       * o murió (una función vive 150 s). El viejo sigue: no se borró nada.
       * Se cierra para no frenar el crédito; la solicitud sigue pendiente y
       * se puede volver a aprobar. */
      const { error: eCierre } = await supabase.from("creditos_abonos_por_reponer")
        .update({ cerrado_at: new Date().toISOString(), cierre_nota: VIEJO_SIGUE,
                  ultimo_intento_at: new Date().toISOString(), ultimo_error: VIEJO_SIGUE })
        .eq("id", p.id).is("repuesto_at", null);
      if (eCierre) errores.push(`por reponer ${p.id} (cerrar sin borrado): ${eCierre.message}`);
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
