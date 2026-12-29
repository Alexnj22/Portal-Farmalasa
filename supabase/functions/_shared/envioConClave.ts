// Un envío que llega dos veces se hace una sola vez.
//
// La red puede repetir sola un guardado si se corta antes de la respuesta: el
// servidor recibe el mismo cuerpo dos veces, a veces mientras hace el primero.
// La pantalla manda una clave por operación; el primero que la toma trabaja y
// el otro espera y contesta LO MISMO. Quién es el primero lo decide la clave
// primaria de `envios_con_clave`.

// deno-lint-ignore no-explicit-any
type Db = any;
type Responder = (cuerpo: unknown, codigo?: number) => Response;
type Toma = { nuevo: boolean; listo?: boolean; codigo_http?: number; respuesta?: unknown; segundos?: number };

/** Pasado esto sin terminar, el que trabajaba se cayó: ya no va a contestar. */
const SE_CAYO = 180;

/**
 * Qué fue de los envíos anteriores que quedaron sin saberse, cuando ahora se manda
 * otro contenido. `null`: ninguno se hizo, y ya ninguno se hará (el que no había
 * llegado queda tomado aquí). Si no, la respuesta que dejó; `{codigo: "SIGUE"}` si
 * todavía puede terminar o no se pudo leer, y `{}` si se cayó sin decir nada.
 */
export async function envioAnterior(
  db: Db, { claves, operacion, empleado }: { claves: unknown; operacion: string; empleado: string },
): Promise<Record<string, unknown> | null> {
  const lista = Array.isArray(claves) ? claves.map((x) => String(x ?? "").trim()) : [];
  if (lista.length > 50) return {};
  for (const c of lista) {
    if (c.length < 8 || c.length > 100) return {};
    const { data, error } = await db.rpc("envio_tomar", { p_clave: c, p_operacion: operacion, p_empleado: empleado });
    if (error) { console.error(`[envio] ${operacion}: anterior: ${error.message}`); return { codigo: "SIGUE" }; }
    const t = data as Toma;
    if (t.nuevo) {
      const { error: e } = await db.rpc("envio_terminar", { p_clave: c, p_codigo: 409, p_respuesta: { ok: false, codigo: "FALLO", error: "Esa venta se cambió antes de enviarse." } });
      if (e) { console.error(`[envio] ${operacion}: cerrar anterior: ${e.message}`); return { codigo: "SIGUE" }; }
      continue;
    }
    const dicho = t.respuesta as Record<string, unknown> | undefined;
    if (!t.listo && (t.segundos ?? 0) < SE_CAYO) return { codigo: "SIGUE" };
    if (!t.listo || !dicho) return {};
    if (dicho.ok !== true && dicho.codigo === "FALLO") continue;
    return dicho;
  }
  return null;
}

export async function conClave(
  db: Db,
  { clave, operacion, empleado, responder, incierto, sigue, alRepetir, espera = 45_000, cada = 1_000 }:
    { clave: unknown; operacion: string; empleado: string; responder: Responder; incierto: string; sigue: string; alRepetir?: (respuesta: Record<string, unknown>) => Promise<Response>; espera?: number; cada?: number },
  hacer: () => Promise<Response>,
): Promise<Response> {
  const c = String(clave ?? "").trim().slice(0, 100);
  if (c.length < 8) {
    console.warn(`[envio] ${operacion}: llegó sin clave`);
    return await hacer();
  }
  const tomar = async (): Promise<Toma | null> => {
    const { data, error } = await db.rpc("envio_tomar", { p_clave: c, p_operacion: operacion, p_empleado: empleado });
    if (error) console.error(`[envio] ${operacion}: ${error.message}`);
    return error ? null : data as Toma;
  };

  let t = await tomar();
  // Sin poder tomarla no se hace nada: hacerlo a ciegas es lo que duplica. Y no
  // se dice «no se envió»: pudo hacerlo un envío anterior con esta misma clave.
  if (!t) return responder({ ok: false, codigo: "NO_SE_SABE", error: "No se pudo enviar. Intenta de nuevo." }, 503);

  if (t.nuevo) {
    const guardar = async (r: Response) => {
      const cuerpo = await r.clone().json().catch(() => null);
      for (let i = 0; i < 2; i++) {
        const { error } = await db.rpc("envio_terminar", { p_clave: c, p_codigo: r.status, p_respuesta: cuerpo });
        if (!error) return;
        console.error(`[envio] ${operacion}: guardar la respuesta: ${error.message}`);
      }
    };
    const trabajo = (async () => {
      let r: Response;
      try { r = await hacer(); } catch (e) {
        console.error(`[envio] ${operacion}: ${(e as Error).message}`);
        r = responder({ ok: false, codigo: "REVISAR", error: incierto }, 500);
      }
      await guardar(r);
      return r;
    })();
    // Si a quien pidió se le cortó la red, el trabajo termina y queda guardado.
    // deno-lint-ignore no-explicit-any
    (globalThis as any).EdgeRuntime?.waitUntil?.(trabajo);
    return await trabajo;
  }

  const hasta = Date.now() + espera;
  while (t && !t.listo && Date.now() < hasta && (t.segundos ?? 0) < SE_CAYO) {
    await new Promise((ok) => setTimeout(ok, cada));
    t = await tomar() ?? t;
  }
  console.log(`[envio] ${operacion}: repetido, ${t.listo ? "contesta lo del primero" : "el primero no terminó"}`);
  const dicho = t.respuesta as Record<string, unknown> | undefined;
  // El primero terminó sin saber si se hizo: se averigua ahora, no se repite.
  if (t.listo && dicho?.codigo === "NO_SE_SABE" && alRepetir) return await alRepetir(dicho);
  if (t.listo && t.respuesta) return responder(t.respuesta, t.codigo_http ?? 200);
  // `REVISAR`: el primero se cayó y la clave ya no sirve; `NO_SE_SABE`: sigue corriendo.
  const seCayo = (t.segundos ?? 0) >= SE_CAYO || t.listo;
  return responder({ ok: false, codigo: seCayo ? "REVISAR" : "NO_SE_SABE", error: seCayo ? incierto : sigue }, 409);
}
