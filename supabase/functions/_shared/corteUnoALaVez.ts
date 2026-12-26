// ─── Un corte a la vez por sucursal ─────────────────────────────────────────
//
// El freno de «hay un corte sin resolver» lee `cortes_caja`, y esa fila aparece
// DESPUÉS de hacerse el corte: dos peticiones a la vez no se veían y las dos
// llegaban a la caja. Aquí se toma la sucursal antes de mirar nada.
//
// Lo que nunca pasa: que el tiempo, solo, deje hacer un segundo corte. Se vence
// sin preguntar únicamente lo que no llegó a mandarse. De lo mandado se lee la
// lista de la caja, y se suelta sólo si todos sus cortes ya están en el portal:
// desde ahí los frenos de siempre los ven.
//
// Tres modos (`security_config.corte_uno_a_la_vez`): apagado, observar y exigir.
// Observando todo va en segundo plano y nada se espera: si el freno falla, o si
// habría frenado, el corte sigue igual y sólo queda anotado.

// deno-lint-ignore no-explicit-any
type Admin = any;

export type Freno = { token: string | null; enviado: boolean };
export type Modo = "apagado" | "observar" | "exigir";
export type Rechazo = { status: number; cuerpo: Record<string, unknown> };

export const NO_REPITAS = "No hagas otro corte. Espera 5 minutos y vuelve a intentarlo: "
  + "el portal va a revisar primero si el anterior salió. Si sigue igual, avisa a Soporte.";

/** Los números de corte de la lista de la caja. `null` = no es una lista legible. */
export function cortesDeLaLista(html: string): number[] | null {
  if (/<html/i.test(html) || !/<(table|thead|tbody|tr)\b/i.test(html)) return null;
  const ids: number[] = [];
  for (const [, tr] of html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const tds = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, " ").trim());
    // Un corte trae su fecha en la segunda columna; un pie o un total, no.
    if (tds.length < 8 || !/^\d{2}-\d{2}-\d{4}$/.test(tds[1])) continue;
    const id = tr.match(/id_corte=(\d+)/);
    // Un renglón de corte sin su número no se puede comparar: no se adivina.
    if (!id) return null;
    ids.push(Number(id[1]));
  }
  return ids;
}

/**
 * Si no se puede leer en dos intentos, el corte sigue como antes de que
 * existiera el freno: los demás frenos leen la misma base y sí detienen.
 */
export async function modoDelFreno(supabase: Admin): Promise<Modo> {
  for (let i = 0; i < 2; i++) {
    try {
      const { data, error } = await supabase.rpc("caja_corte_modo").abortSignal(AbortSignal.timeout(2_000));
      if (!error) return data === "exigir" || data === "observar" ? data : "apagado";
      console.error("corte en curso: no se pudo leer el modo:", error.message);
    } catch (e) { console.error("corte en curso: no se pudo leer el modo:", e); }
  }
  return "apagado";
}

/** Deja escrito qué decidió el freno, o qué habría decidido. No lanza. */
async function anotarFreno(supabase: Admin, f: {
  sala: number; tipo: string; modo: Modo; resultado: string; idCorte?: number | null;
  leida?: boolean | null; cortes?: number | null; tiene?: boolean | null; detalle?: string | null;
}) {
  const { error } = await supabase.rpc("caja_corte_freno_anotar", {
    p_branch_id: f.sala, p_tipo: f.tipo, p_modo: f.modo, p_resultado: f.resultado,
    p_erp_corte_id: f.idCorte ?? null, p_lista_leida: f.leida ?? null, p_lista_cortes: f.cortes ?? null,
    p_lista_tiene: f.tiene ?? null, p_detalle: f.detalle ?? null,
  });
  if (error) console.error(`corte en curso: sala=${f.sala} no se pudo anotar: ${error.message}`);
}

const diaSV = (ms: number) => new Date(ms - 6 * 3600_000).toISOString().slice(0, 10);

/**
 * Los cortes de la caja que el portal todavía no tiene. `ids: null` = no se
 * sabe: sin lista, o con una vacía cuando el portal sí tiene cortes de esos
 * días. Tampoco se sabe si la caja dijo que hizo el corte `hecho` y ese número
 * no está en ninguno de los dos lados. Y «no se sabe» nunca suelta.
 */
async function compararConLaCaja(
  supabase: Admin, sala: number, desde: string, listar: (desde: string, hasta: string) => Promise<string>,
  hecho: number | null,
): Promise<{ ids: number[] | null; faltan: number[]; porque: string }> {
  let ids: number[] | null = null;
  let porque = "";
  try {
    const html = await listar(desde, diaSV(Date.now()));
    ids = cortesDeLaLista(html);
    // De una lista que no se entiende se guarda su principio: es lo que hay que
    // mirar antes de encender.
    if (ids === null) porque = `lista ilegible: ${html.replace(/\s+/g, " ").slice(0, 200)}`;
  }
  catch (e) { console.error("corte en curso: la lista de la caja no contestó:", e); porque = `la lista no contestó: ${e}`; }
  const { data: filas, error } = await supabase.from("cortes_caja")
    .select("erp_corte_id").eq("branch_id", sala).gte("fecha", desde);
  if (error) throw new Error(`revisando los cortes del portal: ${error.message}`);
  const delPortal = new Set((filas ?? []).map((f: { erp_corte_id: number }) => Number(f.erp_corte_id)));
  if (ids?.length === 0 && delPortal.size > 0) { ids = null; porque = "lista vacía y el portal sí tiene cortes"; }
  if (ids && hecho && !ids.includes(hecho) && !delPortal.has(hecho)) {
    porque = `la caja hizo el corte ${hecho} y su lista no lo trae (${ids.length} en la lista)`;
    ids = null;
  }
  return { ids, faltan: (ids ?? []).filter((id) => !delPortal.has(id)), porque };
}

export async function tomarElCorte(p: {
  supabase: Admin; sala: number; tipo: "C" | "Z"; por: string | null; automatico: boolean;
  /** La lista de cortes de la caja entre dos días, tal como la contesta. */
  listar: (desde: string, hasta: string) => Promise<string>;
  /** Pide que los cortes de la caja entren al portal. No se espera. */
  traer: (desde: string) => void;
}): Promise<{ freno: Freno } | { rechazo: Rechazo }> {
  const { supabase, sala } = p;
  const rechazo = async (status: number, motivo: string, error: string): Promise<{ rechazo: Rechazo }> => {
    await anotarFreno(supabase, { sala, tipo: p.tipo, modo: "exigir", resultado: motivo });
    return { rechazo: { status, cuerpo: { ok: false, corte_en_curso: true, motivo, error } } };
  };

  for (let vuelta = 0; vuelta < 2; vuelta++) {
    const { data: r, error } = await supabase.rpc("caja_corte_tomar", {
      p_branch_id: sala, p_tipo: p.tipo, p_por: p.por, p_automatico: p.automatico,
    });
    if (error) throw new Error(`revisando si hay otro corte en curso: ${error.message}`);
    if (r?.tomado === true) return { freno: { token: r.token ?? null, enviado: false } };

    if (r?.motivo !== "por_verificar") {
      return rechazo(409, "en_curso",
        "Ya se está haciendo un corte en esta sucursal. Espera a que termine.");
    }

    // Dos días más atrás: así la lista casi nunca viene vacía, y una vacía no
    // prueba nada.
    const desde = diaSV(Date.parse(r.enviado_at) - 2 * 86_400_000);
    const { ids, faltan } = await compararConLaCaja(supabase, sala, desde, p.listar, r.erp_corte_id ?? null);
    if (ids === null) {
      return rechazo(503, "sin_verificar",
        `La caja no contestó si el corte anterior salió. ${NO_REPITAS}`);
    }
    if (faltan.length) {
      p.traer(desde);
      return rechazo(409, "sin_llegar",
        `El corte anterior sí salió (número ${faltan.at(-1)}) y todavía no aparece en el portal. `
        + "No hagas otro. Espera un minuto y revisa los cortes del día. Si no aparece, avisa a Soporte.");
    }
    // Todo lo de la caja ya está en el portal: se suelta ESE intento y se toma
    // de nuevo. Si otro lo tomó primero, la segunda vuelta lo dice.
    const { error: eS } = await supabase.rpc("caja_corte_terminar",
      { p_branch_id: sala, p_token: r.token, p_erp_corte_id: null });
    if (eS) throw new Error(`soltando el corte anterior: ${eS.message}`);
  }
  return rechazo(409, "en_curso", "Ya se está haciendo un corte en esta sucursal. Espera a que termine.");
}

/** Justo antes de mandarlo. `false` = ya no es nuestro: no se manda. */
export async function anotarEnvio(supabase: Admin, sala: number, f: Freno): Promise<boolean> {
  if (!f.token) return true;
  const { data, error } = await supabase.rpc("caja_corte_enviar", { p_branch_id: sala, p_token: f.token });
  if (error) throw new Error(`anotando que se manda el corte: ${error.message}`);
  if (data !== true) return false;
  f.enviado = true;
  return true;
}

/** Con número salió; `null` no salió. No lanza: el corte ya tiene su respuesta. */
export async function terminarElCorte(supabase: Admin, sala: number, f: Freno, idCorte: number | null) {
  if (!f.token) return;
  const { error } = await supabase.rpc("caja_corte_terminar",
    { p_branch_id: sala, p_token: f.token, p_erp_corte_id: idCorte });
  // Queda tomado y se resuelve leyendo la caja: tarda más, no corta de más.
  if (error) console.error(`corte en curso: sala=${sala} no se pudo soltar: ${error.message}`);
}

const ESPERA_DE_LA_LISTA = 20_000;

/**
 * El modo «observar»: el mismo recorrido, sin que el corte espere ni se entere.
 * `enviar` y `terminar` sólo encolan; la lista de la caja se lee al final, con
 * el corte ya contestado y dándole tiempo a `sync-cortes-caja`, que en ese
 * momento lee la misma sucursal: dos lecturas a la vez chocan en la caja, y el
 * corte tardaría más en aparecer en el portal.
 */
export function observarElCorte(p: {
  supabase: Admin; sala: number; tipo: "C" | "Z"; por: string | null; automatico: boolean;
  listar: (desde: string, hasta: string) => Promise<string>;
  espera?: number;
}) {
  const { supabase, sala, tipo } = p;
  const pedir = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await supabase.rpc(fn, args);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data;
  };
  let fallo: string | null = null;
  // deno-lint-ignore no-explicit-any
  let toma: any = null;
  let cola: Promise<void> = Promise.resolve();
  const encolar = (paso: () => Promise<void>) => {
    cola = cola.then(paso).catch((e) => {
      fallo ??= (e as Error)?.message ?? String(e);
      console.error(`corte en curso (observando): sala=${sala}: ${fallo}`);
    });
  };
  const soltar = (id: number | null) =>
    pedir("caja_corte_terminar", { p_branch_id: sala, p_token: toma.token, p_erp_corte_id: id });
  encolar(async () => {
    toma = await pedir("caja_corte_tomar",
      { p_branch_id: sala, p_tipo: tipo, p_por: p.por, p_automatico: p.automatico });
  });
  return {
    enviar: () => encolar(async () => {
      if (toma?.tomado && toma.token) await pedir("caja_corte_enviar", { p_branch_id: sala, p_token: toma.token });
    }),
    /** `mandado: false` = no llegó a la caja. `seSabe: false` = no contestó. Devuelve la cola, para `waitUntil`. */
    terminar: (f: { mandado: boolean; seSabe: boolean; idCorte: number | null }): Promise<void> => {
      encolar(async () => {
        if (toma?.tomado && toma.token && (!f.mandado || f.seSabe)) await soltar(f.idCorte);
      });
      encolar(async () => {
        const porVerificar = toma?.motivo === "por_verificar";
        // Sin haber mandado nada no hay nada que aprender de la caja.
        if (!f.mandado && !porVerificar) return;
        await new Promise((ok) => setTimeout(ok, p.espera ?? ESPERA_DE_LA_LISTA));
        const desde = diaSV((porVerificar ? Date.parse(toma.enviado_at) : Date.now()) - 2 * 86_400_000);
        const { ids, faltan, porque } = await compararConLaCaja(supabase, sala, desde, p.listar,
          (porVerificar ? toma.erp_corte_id : f.idCorte) ?? null);
        const otros = faltan.filter((id) => id !== f.idCorte);
        const resultado = fallo ? "fallo" : toma?.tomado ? "pasa"
          : !porVerificar ? "en_curso" : ids === null ? "sin_verificar" : otros.length ? "sin_llegar" : "pasa";
        // El intento viejo que la caja aclara se suelta, igual que exigiendo.
        if (porVerificar && resultado === "pasa") await soltar(null);
        await anotarFreno(supabase, {
          sala, tipo, modo: "observar", resultado, idCorte: f.idCorte,
          leida: ids !== null, cortes: ids?.length ?? null,
          tiene: f.idCorte && ids ? ids.includes(f.idCorte) : null,
          detalle: fallo ?? (ids === null ? porque
            : otros.length ? `faltan en el portal: ${otros.join(", ")}` : null),
        });
      });
      encolar(async () => { if (!toma) await anotarFreno(supabase, { sala, tipo, modo: "observar", resultado: "fallo", detalle: fallo }); });
      return cola;
    },
  };
}

/**
 * El corte se manda por una conexión que no se reusa: un motor más nuevo
 * (visto en Deno 2.9.10, no en el de hoy) REENVÍA solo un envío si la caja
 * cierra una conexión reusada sin contestar, y serían dos cortes de una sola
 * petición. Si no se puede crear, va como siempre.
 */
export function conexionSinReuso(): { client?: unknown } {
  try {
    // deno-lint-ignore no-explicit-any
    const client = (globalThis as any).Deno?.createHttpClient?.({ poolMaxIdlePerHost: 0 });
    return client ? { client } : {};
  } catch (e) { console.error("corte en curso: sin conexión propia:", e); return {}; }
}
