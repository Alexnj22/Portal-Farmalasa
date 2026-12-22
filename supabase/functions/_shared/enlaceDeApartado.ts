// El enlace de pago de un apartado se entrega SÓLO si quedó guardado
// (2026-12-21). `n1co-pagos` reconoce el cobro por el código guardado: con un
// enlace sin guardar, el cliente pagaría y nadie sabría de qué es ese dinero.
// Pasaba siempre: se mandaba `enlace_codigo`, un parámetro que
// `apartado_enlace_guardar` no tiene, y el error sólo se anotaba.

import type { EnlaceNuevo } from "./n1co.ts";

interface Base {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ error: { message: string } | null }>;
}

/**
 * Crea el enlace, lo guarda (con un reintento: guardar dos veces lo mismo no
 * cambia nada) y lo devuelve. Si no se pudo crear o guardar, anula el cobro
 * preparado y devuelve null: no hay enlace que entregar.
 */
export async function enlaceGuardado(
  base: Base, identificador: string, crear: () => Promise<EnlaceNuevo>,
): Promise<EnlaceNuevo | null> {
  try {
    const enlace = await crear();
    const guardar = () => base.rpc("apartado_enlace_guardar", {
      p_identificador: identificador, p_enlace_id: enlace.idEnlace, p_codigo: enlace.codigo,
      p_url: enlace.url, p_prueba: enlace.prueba,
    });
    let { error } = await guardar();
    if (error) {
      console.error("operar-caja: no se guardó el enlace, se reintenta:", error.message);
      ({ error } = await guardar());
    }
    if (!error) return enlace;
    console.error("operar-caja: no se guardó el enlace:", error.message);
  } catch (e) {
    console.error("operar-caja: no se creó el enlace del apartado:", (e as Error)?.message ?? e);
  }
  const { error: errA } = await base.rpc("apartado_enlace_anular", { p_identificador: identificador });
  if (errA) console.error("operar-caja: no se anuló el cobro sin enlace:", errA.message);
  return null;
}
