// La hora hábil del envío al MH (decisión del usuario, 2026-12-10): de
// 7:00 a. m. a 6:00 p. m., todos los días, hora de El Salvador.
//
// La regla, en palabras del usuario: lo que se emite de noche se manda «hasta
// el día siguiente en hora hábil; en la noche el recorrido no los manda». El
// consumidor final de las 6:00 p. m. en adelante sigue sin mandarse nunca
// (`cof_no_se_envia_mh`), salvo que el cliente pida su documento por correo:
// ése también espera a las 7:00 a. m. y el correo le llega entonces.
//
// Fuera de hora no se manda NADA emitido desde el último corte de las
// 6:00 p. m.; lo emitido antes sí (es del día, y el barrido de la noche es su
// red). La usan `regularizar-dte`, el cobro de `preventa-caja` y
// `dte-para-cliente`: al cambiar el horario se cambia sólo aquí.

export const ABRE = "07:00:00";
export const CIERRA = "18:00:00";
const SV_MS = -6 * 3600_000; // El Salvador, sin horario de verano

/** Fecha y hora de El Salvador de un instante: `{ fecha: 'YYYY-MM-DD', hora: 'HH:MM:SS' }`. */
export function enSalvador(ahora = new Date()): { fecha: string; hora: string } {
  const iso = new Date(ahora.getTime() + SV_MS).toISOString();
  return { fecha: iso.slice(0, 10), hora: iso.slice(11, 19) };
}

/** ¿Es hora hábil para mandar al MH? */
export function enHoraHabil(ahora = new Date()): boolean {
  const { hora } = enSalvador(ahora);
  return hora >= ABRE && hora < CIERRA;
}

/**
 * El último corte de las 6:00 p. m. (fecha de El Salvador), o null en hora
 * hábil. Fuera de hora, lo emitido en ese corte o después espera a las 7:00.
 */
export function corteDeLaNoche(ahora = new Date()): string | null {
  if (enHoraHabil(ahora)) return null;
  const { fecha, hora } = enSalvador(ahora);
  if (hora >= CIERRA) return fecha;
  return enSalvador(new Date(ahora.getTime() - 24 * 3600_000)).fecha; // de madrugada: el de ayer
}

/** ¿Este documento espera a la hora hábil? (fecha y hora de emisión, de El Salvador) */
export function esperaHoraHabil(doc: { fecha?: string | null; hora?: string | null }, ahora = new Date()): boolean {
  const corte = corteDeLaNoche(ahora);
  if (!corte || !doc.fecha) return false;
  const f = String(doc.fecha).slice(0, 10);
  if (f > corte) return true;
  if (f < corte) return false;
  return String(doc.hora ?? "00:00:00") >= CIERRA;
}

/**
 * Filtro de PostgREST para lo que SÍ se puede mandar fuera de hora: lo emitido
 * antes del corte. Va en su propio `.or()` (PostgREST junta varios con Y).
 */
export function filtroAntesDelCorte(corte: string): string {
  return `fecha.lt.${corte},and(fecha.eq.${corte},hora.lt.${CIERRA})`;
}

/** Cuándo sale lo que espera: la próxima apertura, como instante. */
export function proximaApertura(ahora = new Date()): Date {
  const { fecha, hora } = enSalvador(ahora);
  const dia = hora < ABRE ? fecha : enSalvador(new Date(ahora.getTime() + 24 * 3600_000)).fecha;
  return new Date(`${dia}T${ABRE}-06:00`);
}
