import { type BusquedaEnCaja, esEsaVenta, fechaDeLaCaja, type Http, parecidasEnLaCaja } from "./preventaCaja.ts";

/** Lo que puede tardar la caja en guardar una venta que no contestó. */
const ESPERA_DE_LA_CAJA = 120_000;
/** Lo mínimo para que una persona lea el aviso antes de enviar de nuevo. */
const PARA_LEERLO = 15_000;

/**
 * La misma venta otra vez, y la primera quedó sin saberse: se busca en la caja y,
 * si está, se liga. Nunca crea otra. Sólo leída la caja, y pasado un rato, dice
 * que no está (`REVISAR`): entonces decide quien vende.
 */
export async function buscarLaSinConfirmar(
  // deno-lint-ignore no-explicit-any
  admin: any, id: number, quien: string, responder: (b: unknown, s?: number) => Response, entrar: (sucursal: number) => Promise<Http>,
) {
  const noSeSabe = (m: string | null = null) => responder({ ok: false, codigo: "NO_SE_SABE", preventa_id: id, ...(m ? { varias: true } : {}),
    error: m ?? "Todavía no se sabe si la venta llegó a caja. Espera un minuto y toca enviar otra vez." }, 409);
  const { data: p, error } = await admin.from("preventas")
    .select("id, branch_id, estado, externo_id, externo_ref, venta, total, vendedor_codigo, destino, created_at, updated_at").eq("id", id).maybeSingle();
  if (error || !p) { console.error(`[preventa-caja] buscar ${id}:`, error?.message ?? "no existe"); return noSeSabe(); }
  const lista = (ext: string | null, ref: string | null, estado: string) => responder({ ok: true,
    preventa: { id, estado, externo_id: ext, referencia: ref }, referencia: ref, externo_id: ext,
    avisos: ["La caja tardó en contestar, pero la venta sí llegó."] });
  if (p.estado !== "fallida" && p.estado !== "descartada") return p.externo_id ? lista(p.externo_id, p.externo_ref, p.estado) : noSeSabe();
  const b = (p.destino as { sin_confirmar?: BusquedaEnCaja & { at?: string } } | null)?.sin_confirmar;
  const noEsta = () => Date.now() - new Date(b?.at ?? p.updated_at).getTime() < ESPERA_DE_LA_CAJA ? noSeSabe()
    : responder({ ok: false, codigo: "REVISAR", preventa_id: id, se_puede_repetir: true, error: "No está entre las preventas de caja. Si ya se cobró ahí, no la envíes otra vez. Si no, envíala." }, 409);
  // Sin la lista de antes no se distingue de otra venta igual: la busca una persona.
  if (!b?.antes) {
    const r = noEsta();
    return r.status === 409 && (await r.clone().json()).codigo === "REVISAR"
      ? responder({ ok: false, codigo: "REVISAR", preventa_id: id, sin_buscar: true, se_puede_repetir: true, error: "No se pudo buscar en caja. Búscala allá: si está, no la envíes otra vez." }, 409)
      : r;
  }
  try {
    const { data: suc, error: eSuc } = await admin.from("erp_sucursal_map").select("erp_sucursal_id").eq("branch_id", p.branch_id).eq("es_bodega", false).limit(1);
    if (eSuc || !suc?.length) throw new Error(eSuc?.message ?? "sin sucursal en la caja");
    const http = await entrar(Number(suc[0].erp_sucursal_id));
    const fecha = await fechaDeLaCaja(http);
    const VARIAS = "Hay más de una venta parecida en caja y no se sabe cuál es ésta. Revísalas allá: no la envíes otra vez.";
    const parecidas = await parecidasEnLaCaja(http, fecha, { total: b.total, vendedor: b.vendedor, productos: b.productos, antes: new Set(b.antes) });
    // Las que ya son de otra preventa no son ésta.
    let libres = parecidas;
    if (parecidas.length) {
      const { data: ligadas, error: eLig } = await admin.from("preventas").select("id, externo_id").eq("branch_id", p.branch_id)
        .in("externo_id", parecidas.map((x) => x.id)).limit(100);
      if (eLig) throw new Error(eLig.message);
      const ajenas = new Set((ligadas ?? []).filter((x: { id: number }) => Number(x.id) !== id).map((x: { externo_id: string }) => String(x.externo_id)));
      libres = parecidas.filter((x) => !ajenas.has(x.id));
    }
    if (!libres.length) return noEsta();
    const h = libres[0];
    if (libres.length > 1 || !esEsaVenta(h.datos, p.venta, b.enviados ?? null)) return noSeSabe(VARIAS);
    // Otra venta igual, de la misma persona, que tampoco tiene su número: podría ser la suya.
    const { data: iguales, error: eIg } = await admin.from("preventas").select("id, estado, destino").eq("branch_id", p.branch_id)
      .eq("vendedor_codigo", p.vendedor_codigo).eq("total", p.total).is("externo_id", null).neq("id", id)
      .gte("created_at", new Date(new Date(p.created_at).getTime() - 86_400_000).toISOString()).limit(100);
    if (eIg) throw new Error(eIg.message);
    if ((iguales ?? []).some((x: { estado: string; destino: { sin_confirmar?: unknown; repetida?: unknown } | null }) =>
      ["enviando", "sin_enlace"].includes(x.estado) || (x.destino?.sin_confirmar && !x.destino.repetida))) return noSeSabe(VARIAS);
    const { data: ligada, error: eLiga } = await admin.from("preventas").update({ estado: "viva", externo_id: h.id, externo_ref: h.referencia,
      error: null, anulada_at: null, anulada_por: null, enviada_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq("id", id).in("estado", ["fallida", "descartada"]).is("externo_id", null).select("id");
    if (eLiga) throw new Error(eLiga.message);
    if (!ligada?.length) return noSeSabe();
    const { error: eLog } = await admin.from("audit_logs").insert({ user_id: quien, action: "PREVENTA_CONFIRMADA", target_id: String(id),
      branch_id: p.branch_id, source: "ADMIN_PANEL", severity: "INFO", details: { preventa: id, externo_id: h.id, referencia: h.referencia, total: p.total } });
    if (eLog) console.error(`[preventa-caja] anotar ${id}:`, eLog.message);
    return lista(h.id, h.referencia, "viva");
  } catch (e) {
    console.error(`[preventa-caja] buscar ${id} en la caja:`, (e as Error).message);
    return noSeSabe();
  }
}

/** La preventa que nombra una respuesta: `preventa` (el número o la fila) o `preventa_id`. */
export const idDePreventa = (d: Record<string, unknown>): number | null => {
  const p = d.preventa as { id?: unknown } | number | null | undefined;
  return Number((typeof p === "object" ? p?.id : p) ?? d.preventa_id) || null;
};

/** La de antes sí llegó. No es un «sí» a lo que se manda ahora: pudo cambiarse. */
export const siLlego = (dicho: { referencia?: unknown; preventa?: unknown }, responder: (b: unknown, s?: number) => Response) =>
  responder({ ok: false, codigo: "LLEGO", ...(idDePreventa(dicho) ? { preventa_id: idDePreventa(dicho) } : {}),
    error: `Esa venta sí llegó a caja${dicho.referencia ? `: #${dicho.referencia}` : ""}. Para hacer otra, vacía la venta.` }, 409);

/**
 * Volver a enviar una venta que quedó sin confirmar (`repite_de`). Primero se
 * busca; si llegó, no se manda otra. Si no aparece, pudo haberse cobrado ya: sólo
 * sigue cuando la persona dijo que no está (`noEsta`). La aparta UNA persona: la base
 * decide quién, y queda escrito quién fue y sobre cuál venta.
 */
export async function repetirLaSinConfirmar(
  // deno-lint-ignore no-explicit-any
  admin: any, id: number, quien: string, responder: (b: unknown, s?: number) => Response, entrar: (sucursal: number) => Promise<Http>,
  crear: () => Promise<Response>, noEsta = false,
): Promise<{ respuesta: Response; creada: boolean }> {
  const r = await buscarLaSinConfirmar(admin, id, quien, responder, entrar);
  const dicho = await r.clone().json();
  if (dicho.ok) return { creada: false, respuesta: siLlego(dicho, responder) };
  if (dicho.codigo !== "REVISAR" || !noEsta) return { creada: false, respuesta: r };
  const { data: p, error } = await admin.from("preventas").select("destino").eq("id", id).maybeSingle();
  const { data: mia, error: eMia } = error ? { data: null, error } : await admin.from("preventas")
    .update({ destino: { ...(p?.destino ?? {}), repetida: { por: quien, at: new Date().toISOString() } } })
    .eq("id", id).in("estado", ["fallida", "descartada"]).is("destino->repetida", null).select("id");
  if (eMia) {
    console.error(`[preventa-caja] apartar ${id}:`, eMia.message);
    return { creada: false, respuesta: responder({ ok: false, codigo: "NO_SE_SABE", preventa_id: id, error: "No se pudo enviar. Intenta de nuevo." }, 503) };
  }
  if (!mia?.length) return { creada: false, respuesta: responder({ ok: false, codigo: "LLEGO", error: "Esa venta ya se volvió a enviar. Búscala en las preventas de hoy. Para hacer otra, vacía la venta." }, 409) };
  const respuesta = await crear();
  // No salió, y se sabe: se puede volver a intentar.
  if ((await respuesta.clone().json()).codigo === "FALLO") {
    const { error: eSuelta } = await admin.from("preventas").update({ destino: p?.destino ?? null }).eq("id", id);
    if (eSuelta) console.error(`[preventa-caja] soltar ${id}:`, eSuelta.message);
  }
  return { creada: true, respuesta };
}

/**
 * Antes de enviar una reserva: si su envío anterior quedó sin confirmar, se busca.
 * `null` = se puede enviar. La primera vez que no aparece se dice y no se envía;
 * sólo sale otra si la persona contesta que no está: `noEstan` son las preventas por
 * las que se le preguntó. `null` = una app que aún no pregunta: vale enviarla de
 * nuevo después de leerlo. Que salga una sola lo decide `preventa_preparar`, que
 * toma las reservas con candado.
 */
export async function revisarLaDeReserva(
  // deno-lint-ignore no-explicit-any
  admin: any, reservas: number[], quien: string, responder: (b: unknown, s?: number) => Response, entrar: (sucursal: number) => Promise<Http>,
  noEstan: number[] | null = null,
): Promise<Response | null> {
  const noSeLeyo = () => responder({ ok: false, codigo: "NO_SE_SABE", error: "No se pudo revisar el envío anterior. Intenta de nuevo." }, 503);
  const { data: rs, error } = await admin.from("app_reservas").select("preventa_id").in("id", reservas).limit(100);
  if (error) return noSeLeyo();
  const ids = [...new Set((rs ?? []).map((r: { preventa_id: number | null }) => Number(r.preventa_id)).filter((n: number) => n > 0))];
  if (!ids.length) return null;
  const { data: ps, error: eP } = await admin.from("preventas").select("id, estado, externo_id, destino, updated_at").in("id", ids).limit(100);
  if (eP) return noSeLeyo();
  for (const p of ps ?? []) {
    if (p.externo_id) continue;
    // Más de 5 minutos «enviando»: se cortó a la mitad (antes lo frena `preventa_preparar`).
    const cortada = p.estado === "enviando" && Date.now() - new Date(p.updated_at).getTime() > 300_000;
    if (!cortada && !(p.estado === "fallida" && p.destino?.sin_confirmar)) continue;
    const r = cortada
      ? responder({ ok: false, codigo: "REVISAR", preventa_id: Number(p.id), se_puede_repetir: true, error: "El envío anterior se cortó y no se sabe si llegó. Búscala en caja: si está, no la envíes otra vez." }, 409)
      : await buscarLaSinConfirmar(admin, Number(p.id), quien, responder, entrar);
    const dicho = await r.clone().json();
    if (dicho.ok || dicho.codigo !== "REVISAR") return r;
    // Recién dicho no cuenta: puede ser el mismo envío repetido por la red, o el
    // de otra persona. Nadie alcanzó a leerlo.
    if (noEstan) { if (p.destino?.avisada && noEstan.includes(Number(p.id))) continue; }
    else if (p.destino?.avisada && Date.now() - new Date(p.destino.avisada.at).getTime() > PARA_LEERLO) continue;
    if (p.destino?.avisada) return r;
    const avisada = { por: quien, at: new Date().toISOString() };
    // El primero que lo leyó es el que queda.
    const { error: eAv } = await (cortada
      ? admin.from("preventas").update({ estado: "fallida", error: "Sin confirmar: el envío se cortó.",
        destino: { sin_confirmar: { antes: null, at: p.updated_at }, avisada } }).eq("id", p.id).eq("estado", "enviando").eq("updated_at", p.updated_at)
      : admin.from("preventas").update({ destino: { ...p.destino, avisada } }).eq("id", p.id).eq("estado", "fallida").is("destino->avisada", null));
    if (eAv) return noSeLeyo();
    return r;
  }
  return null;
}
