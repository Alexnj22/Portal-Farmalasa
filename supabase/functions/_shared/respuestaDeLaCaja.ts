/* ── ¿Qué contestó la caja? (Revisión, 2026-12-21) ───────────────────────
 *
 * El sistema de la caja contesta HTTP 200 con un JSON: `{"typeinfo":"Success",…}`
 * si guardó, y `{"typeinfo":"Error","msg":"…"}` si lo rechazó (es la forma que
 * dejaron documentada las otras integraciones del repo). Todo lo demás —la
 * página HTML de un 502/504 del proxy, un cuerpo vacío o cortado, un aviso de
 * PHP, la pantalla de login— NO es un rechazo: no dice nada sobre si guardó.
 *
 * Por qué importa: un rechazo deja anular la fila y decir «no salió dinero».
 * Si una página de error se tomara por rechazo y la caja sí hubiera guardado,
 * la salida se anularía en el portal y el reintento la sacaría dos veces.
 * Así que «rechazo» se reconoce SÓLO con las tres cosas juntas: HTTP 200, un
 * JSON que se puede leer y un `typeinfo` de texto distinto de Success. Lo
 * ilegible va por el camino del corte: se mira la caja por `P{id}`.
 */
export type RespuestaDeLaCaja = "exito" | "rechazo" | "ilegible";

export function clasificarRespuesta(status: number, texto: string): RespuestaDeLaCaja {
  if (status !== 200) return "ilegible";
  let cuerpo: unknown;
  try {
    cuerpo = JSON.parse(String(texto ?? ""));
  } catch {
    return "ilegible";
  }
  if (!cuerpo || typeof cuerpo !== "object" || Array.isArray(cuerpo)) return "ilegible";
  const tipo = (cuerpo as { typeinfo?: unknown }).typeinfo;
  if (typeof tipo !== "string" || !tipo.trim()) return "ilegible";
  return tipo.trim().toLowerCase() === "success" ? "exito" : "rechazo";
}
