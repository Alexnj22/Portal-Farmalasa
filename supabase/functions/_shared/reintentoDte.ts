// Cuándo NO hay que volver a mandarle un documento a Hacienda. Lo usa
// `regularizar-dte`; está aparte y sin red para poder probarlo.

/**
 * «Esta factura ya esta validada por MH no se puede modificar»: al armar el
 * documento, el sistema de ventas avisa que Hacienda YA lo recibió. No es una
 * falla: falta traer el sello. Ojo con la frase contraria, «no ha sido validada
 * por MH», que sale al invalidar algo que Hacienda nunca tuvo.
 */
export const yaLaTieneElMH = (mensaje: unknown): boolean =>
  /\bya est[aá] validada por (el )?MH\b/i.test(String(mensaje ?? ""));

/**
 * El aviso de `regularizar-dte` cuando el MH ya tenía el documento y su sello no
 * llegó (`detalle[].aviso`), o null. Quien lo reciba NO puede decir que el MH lo
 * rechazó.
 */
export function avisoDeQueYaLaTiene(respuesta: unknown): string | null {
  const detalle = (respuesta as { detalle?: { aviso?: unknown }[] } | null)?.detalle;
  if (!Array.isArray(detalle)) return null;
  const aviso = detalle.find((d) => d?.aviso)?.aviso;
  return aviso ? String(aviso) : null;
}

export interface UltimaRespuesta {
  observaciones: string[] | null;
  descripcion_msg?: string | null;
  created_at: string;
}

/**
 * ¿El reintento de cada 10 minutos tiene que esperar?
 *
 * Sí, cuando la última respuesta de Hacienda se queja de un dato del CLIENTE y
 * desde entonces no cambió ni el cliente ni la factura: mandar lo mismo da el
 * mismo rechazo. Medido: una sola factura con el NRC mal acumuló 3,456 envíos.
 *
 * `updated_at` sirve de señal porque las dos tablas sólo lo mueven cuando un
 * dato cambia de verdad (`aplicar_espejo_erp` compara antes de escribir). Ante
 * la duda NO espera: un envío de más es lo que ya pasaba.
 *
 * Límite conocido: si en el sistema de ventas se corrige un dato del cliente
 * que el portal no copia, aquí no se mueve ningún `updated_at` y la espera no se
 * despierta. Ese documento sale en la corrida de la noche, que no pasa por esta
 * regla.
 */
export function esperaDatosDelCliente(
  ultima: UltimaRespuesta | null | undefined,
  clienteCambio: string | null | undefined,
  facturaCambio: string | null | undefined,
): boolean {
  if (!ultima) return false;
  const motivos = [...(ultima.observaciones ?? []), ultima.descripcion_msg ?? ""];
  // `#/receptor/nrc` (096) y `[receptor.direccion.distrito]` (007).
  if (!motivos.some((m) => /[/[]receptor\b/i.test(String(m)))) return false;
  const intento = Date.parse(ultima.created_at);
  const cambios = [clienteCambio, facturaCambio].map((c) => Date.parse(c ?? ""));
  if (Number.isNaN(intento) || cambios.some(Number.isNaN)) return false;
  return cambios.every((c) => c <= intento);
}

/**
 * El filtro de las que se decidió no mandar, para CONTAR lo pendiente igual que
 * se elige. Sin él, una factura ya resuelta contaba como pendiente todas las
 * noches. `null` = no hay ninguna y no se filtra: `in ()` vacío es un error.
 */
export function filtroDeExcluidas(ids: Iterable<number>): string | null {
  const lista = [...ids].map(Number).filter(Number.isFinite);
  return lista.length ? `(${lista.join(",")})` : null;
}
