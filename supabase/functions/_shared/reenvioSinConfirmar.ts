import { type BusquedaEnCaja, CajaSinConfirmar, esEsaVenta, fechaDeLaCaja, type Http, listaDeLaCaja, parecidasEnLaCaja } from "./preventaCaja.ts";

/** Lo que puede tardar la caja en guardar una venta que no contestó. */
const ESPERA_DE_LA_CAJA = 120_000;
/** Lo mínimo para que una persona lea el aviso antes de enviar de nuevo. */
const PARA_LEERLO = 15_000;

const NO_SE_SABE = "Todavía no se sabe si la venta llegó a caja. Espera un minuto.";
const VARIAS = "Hay más de una venta parecida en caja y no se sabe cuál es ésta. Revísalas allá: no la envíes otra vez.";
const NO_ESTA = "No está entre las preventas de caja. Si ya se cobró ahí, no la envíes otra vez. Si no, envíala otra vez.";
const SIN_BUSCAR = "No se pudo revisar si la venta llegó a caja. Búscala ahí antes de enviarla otra vez.";

/** El reenvío del que no se sabe el número. Vive en `preventas.destino.reenvio`. */
type Marca = Partial<BusquedaEnCaja> & { at: string; venta: unknown; referencia?: string | null; avisada?: string };
type Destino = Record<string, unknown> | null;
type Enviado = { externo_id: string | null; referencia: string; total_caja: number; renglones_caja: Record<string, unknown>[] };

/**
 * «Volver a enviar» crea OTRA venta en la caja y la preventa conserva el número
 * viejo hasta saber el nuevo. Si la caja no contesta, o no da el número, el toque
 * siguiente ya no la encontraría por el viejo y crearía una más. Por eso el
 * envío se anota ANTES de mandarlo: aunque se corte a la mitad, queda escrito.
 */
export async function reenviarAnotando<T extends Enviado>(
  // deno-lint-ignore no-explicit-any
  admin: any, p: { id: number; destino: Destino; venta: { vendedor: string; renglones: { producto_id: number }[] } }, enviar: () => Promise<T>,
): Promise<{ resultado: T; marca: Marca | null }> {
  const marca: Marca = { at: new Date().toISOString(), venta: p.venta };
  const guardar = (destino: Destino) => admin.from("preventas").update({ destino }).eq("id", p.id);
  const { error } = await guardar({ ...p.destino, reenvio: marca });
  if (error) { console.error(`[reenvio] anotar ${p.id}:`, error.message); throw new Error("No se pudo enviar. Intenta de nuevo."); }
  try {
    const r = await enviar();
    if (r.externo_id) return { resultado: r, marca: null };
    return { resultado: r, marca: { ...marca, referencia: r.referencia, total: r.total_caja, vendedor: p.venta.vendedor,
      productos: p.venta.renglones.map((x) => Number(x.producto_id)), antes: null, enviados: r.renglones_caja } };
  } catch (e) {
    // Sin respuesta: se guarda con qué buscarla. Cualquier otro error es un «no» de la caja.
    const { error: eM } = await guardar(e instanceof CajaSinConfirmar ? { ...p.destino, reenvio: { ...marca, ...e.busqueda } } : p.destino);
    if (eM) console.error(`[reenvio] guardar ${p.id}:`, eM.message);
    throw e;
  }
}

/**
 * Antes de crear otra: ¿llegó la que se reenvió? `id` = está en la caja con ese
 * número, y lo que sigue la corrige en vez de repetirla. `id: null` = se puede
 * crear. Con cualquier duda, `motivo`. Si no aparece pudo haberse cobrado ya: se
 * dice, y sólo sale otra cuando alguien tuvo tiempo de leerlo y vuelve a tocar.
 */
export async function buscarElReenvio(
  // deno-lint-ignore no-explicit-any
  admin: any, http: Http, p: { id: number; branchId: number; destino: Destino },
): Promise<{ id: string | null } | { motivo: string }> {
  const m = p.destino?.reenvio as Marca | undefined;
  if (!m) return { id: null };
  // Sin la lista de antes no se distingue de otra venta igual: la busca una persona.
  const seBusca = m.total != null && !!m.vendedor && !!m.productos && !!(m.referencia || m.antes);
  const aviso = seBusca ? NO_ESTA : SIN_BUSCAR;
  try {
    if (seBusca) {
      const antes = m.referencia
        ? (await listaDeLaCaja(http)).filter((x) => x.referencia !== m.referencia).map((x) => x.id) : m.antes!;
      const hay = await parecidasEnLaCaja(http, await fechaDeLaCaja(http), { total: m.total!, vendedor: m.vendedor!, productos: m.productos!, antes: new Set(antes) });
      if (hay.length) {
        const { data, error } = await admin.from("preventas").select("id, externo_id").eq("branch_id", p.branchId)
          .in("externo_id", hay.map((x) => x.id)).limit(100);
        if (error) throw new Error(error.message);
        const ajenas = new Set((data ?? []).filter((x: { id: number }) => Number(x.id) !== p.id).map((x: { externo_id: string }) => String(x.externo_id)));
        const libres = hay.filter((x) => !ajenas.has(x.id));
        if (libres.length > 1 || (libres.length === 1 && !esEsaVenta(libres[0].datos, m.venta, m.enviados ?? null))) return { motivo: VARIAS };
        if (libres.length === 1) return { id: libres[0].id };
      }
    }
    if (Date.now() - Date.parse(m.at) < ESPERA_DE_LA_CAJA) return { motivo: NO_SE_SABE };
    if (m.avisada) return Date.now() - Date.parse(m.avisada) > PARA_LEERLO ? { id: null } : { motivo: aviso };
    const { error } = await admin.from("preventas")
      .update({ destino: { ...p.destino, reenvio: { ...m, avisada: new Date().toISOString() } } }).eq("id", p.id);
    if (error) throw new Error(error.message);
    return { motivo: aviso };
  } catch (e) {
    console.error(`[reenvio] buscar ${p.id}:`, (e as Error).message);
    return { motivo: NO_SE_SABE };
  }
}
