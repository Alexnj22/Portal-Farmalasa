// ── Aprobar una solicitud que pidió uno mismo ───────────────────────────────
//
// Por regla, quien pide no aprueba. La única salida (usuario, 2026-12-30) es que
// su cargo sea superusuario, con la misma regla que `auth_is_su()`: el principal
// de su ficha, o el del apoyo mientras dure; el secundario no cuenta. Se lee en el
// momento y, si algo no se puede leer, no se permite. Los demás permisos se
// siguen pidiendo aparte.

// deno-lint-ignore no-explicit-any
type Db = { from: (t: string) => any; rpc: (fn: string, args: Record<string, unknown>) => any };

export interface Freno { error: string; status: number }

/** `null` si puede seguir: la pidió otra persona, o su cargo es superusuario. */
export async function frenoDeLoPropio(db: Db, pidio: unknown, decide: unknown): Promise<Freno | null> {
  if (String(pidio) !== String(decide)) return null;
  const noSePudo: Freno = { error: "No se pudo leer tu cargo. No se aplicó nada: intenta de nuevo.", status: 503 };

  const { data: ficha, error: eFicha } = await db.from("employees")
    .select("role_id").eq("id", String(decide)).maybeSingle();
  if (eFicha) {
    console.error("[aprobarLoPropio] leyendo la ficha:", eFicha.message);
    return noSePudo;
  }
  const { data: deApoyo, error: eApoyo } = await db.rpc("cargo_de_apoyo_vigente", { p_employee_id: String(decide) });
  if (eApoyo) {
    console.error("[aprobarLoPropio] leyendo el cargo de apoyo:", eApoyo.message);
    return noSePudo;
  }
  const cargoId = ficha == null ? null : deApoyo ?? ficha.role_id;
  if (cargoId != null) {
    const { data: cargo, error: eCargo } = await db.from("roles")
      .select("is_su").eq("id", cargoId).maybeSingle();
    if (eCargo) {
      console.error("[aprobarLoPropio] leyendo el cargo:", eCargo.message);
      return noSePudo;
    }
    if (cargo?.is_su === true) return null;
  }
  return { error: "No puedes aprobar tu propia solicitud.", status: 403 };
}

/**
 * Deja escrito que la autorizó quien la pidió. Va ANTES de tocar la caja, así que
 * dice que se autorizó, no que se aplicó. Devuelve `false` si no se pudo anotar,
 * y entonces no se aplica.
 */
export async function anotarAprobacionPropia(db: Db, a: {
  quien: { id: string; name?: string | null };
  solicitud: string; sala: number; motivo: string | null;
  meta: Record<string, unknown>; retomado?: boolean;
}): Promise<boolean> {
  const { error } = await db.from("audit_logs").insert({
    user_id: a.quien.id, user_name: a.quien.name ?? null,
    action: "ABONO_CORRECCION_PROPIA_AUTORIZADA", target_id: a.solicitud, branch_id: a.sala,
    source: "ADMIN_PANEL", severity: "WARNING",
    details: {
      propia: true, nota: "La autorizó la misma persona que la pidió.",
      que: a.meta.que ?? null, credito: a.meta.credito_erp ?? null, abono: a.meta.abono_erp ?? null,
      monto: a.meta.monto_actual ?? null, monto_nuevo: a.meta.monto_nuevo ?? null,
      forma: a.meta.forma_actual ?? null, forma_nueva: a.meta.forma_nueva ?? null,
      cliente: a.meta.cliente ?? null, motivo: a.motivo,
      ...(a.retomado ? { retomado: true } : {}),
    },
  });
  if (error) console.error("[aprobarLoPropio] anotando:", error.message);
  return !error;
}
