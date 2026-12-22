import { secretoDeCircuito } from "./security.ts";

/**
 * El día de la caja que está abierta AHORA (Revisión, 2026-12-21).
 *
 * `cortes_caja_aperturas` se captura cada hora. Preguntarle «la última sin
 * cerrar» devuelve la de AYER mientras no pasa el barrido de la mañana, y lo de
 * hoy se anotaba con fecha de ayer. Por eso el día sale, en orden:
 *   1. de la «Fecha Apertura» del panel que se acaba de leer;
 *   2. de la fila de ESA apertura (`erp_apertura_id`), nunca de «la última»;
 *   3. de capturarla en el momento.
 * Con una apertura viva y ninguna de las tres, lanza: un día adivinado manda
 * dinero al corte equivocado.
 */
export type AperturaLeida = { aper?: string | null; abiertaEl?: string | null } | null | undefined;

/** «28-08-2026» → «2026-08-28». Null si no tiene esa forma. */
export function fechaDelPanel(s: string | null | undefined): string | null {
  const m = String(s ?? "").match(/(\d{2})-(\d{2})-(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

const hoySV = () => new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);

/** Le pide al barrido la apertura de UNA sucursal. Nunca lanza. */
export async function capturarApertura(sala: number): Promise<boolean> {
  const secreto = secretoDeCircuito("sync");
  if (!secreto) { console.error("[diaDeCaja] sin SYNC_INVOKE_SECRET: no se pudo capturar la apertura"); return false; }
  try {
    const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/sync-aperturas-caja`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secreto}` },
      body: JSON.stringify({ branchId: sala, forzar: true }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!r.ok) console.error(`[diaDeCaja] capturar sala=${sala}: HTTP ${r.status}`);
    return r.ok;
  } catch (e) {
    console.error(`[diaDeCaja] capturar sala=${sala}: ${e}`);
    return false;
  }
}

export async function diaDeCaja(
  // deno-lint-ignore no-explicit-any
  supabase: any, sala: number, viva: AperturaLeida, capturar: (sala: number) => Promise<boolean> = capturarApertura,
): Promise<string> {
  if (viva?.abiertaEl) return viva.abiertaEl;
  const aper = Number(viva?.aper);
  // Sin apertura viva no hay nada que anotar: es sólo para enseñar los cortes.
  if (!Number.isFinite(aper) || aper <= 0) {
    const { data, error } = await supabase.from("cortes_caja_aperturas").select("abierta_el")
      .eq("branch_id", sala).is("cerrada_at", null).order("abierta_el", { ascending: false }).limit(1);
    if (error) throw new Error(`leyendo el día abierto: ${error.message}`);
    return data?.[0]?.abierta_el ?? hoySV();
  }
  const buscar = async (): Promise<string | null> => {
    const { data, error } = await supabase.from("cortes_caja_aperturas").select("abierta_el")
      .eq("branch_id", sala).eq("erp_apertura_id", aper).maybeSingle();
    if (error) throw new Error(`leyendo el día de la apertura ${aper}: ${error.message}`);
    return data?.abierta_el ?? null;
  };
  const dia = await buscar() ?? (await capturar(sala) ? await buscar() : null);
  if (!dia) throw new Error(`no se supo de qué día es la apertura ${aper} de la sucursal ${sala}`);
  return dia;
}
