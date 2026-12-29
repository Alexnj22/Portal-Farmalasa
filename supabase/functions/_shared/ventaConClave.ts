import { conClave, envioAnterior } from "./envioConClave.ts";
import { type Http } from "./preventaCaja.ts";
import { buscarLaSinConfirmar, idDePreventa, repetirLaSinConfirmar, siLlego } from "./preventaSinConfirmar.ts";

const INCIERTO = "No se sabe si la venta llegó a caja. Búscala ahí. Si no está, vacía la venta y hazla de nuevo.";
/** Mientras pueda terminar no se manda a hacerla de nuevo: quedarían dos. */
const SIGUE = "La venta anterior todavía se está enviando. Espera un minuto y toca enviar otra vez.";

/**
 * Crear una preventa desde la pantalla, una sola vez. En orden: qué fue de los
 * envíos que se cambiaron sin respuesta (`claves_antes`), la que quedó sin
 * confirmar (`repite_de`) y, si no hay ninguna viva, se crea con su clave.
 * `responder` le pone `codigo` a todo «no».
 */
export async function crearUnaVez({ admin, empleado, body, responder, entrar, crear, sinPermiso, anotar }: {
  // deno-lint-ignore no-explicit-any
  admin: any; empleado: string; body: Record<string, unknown>; responder: (b: unknown, s?: number) => Response;
  entrar: (sucursal: number) => Promise<Http>; crear: () => Promise<Response>; sinPermiso: string;
  anotar: (id: number, detalle: Record<string, unknown>) => Promise<unknown>;
}): Promise<Response> {
  const previo = await envioAnterior(admin, { claves: body.claves_antes, operacion: "preventa", empleado });
  if (previo?.ok === true) return siLlego(previo, responder);
  const delPrevio = previo && idDePreventa(previo);
  if (previo && !delPrevio) {
    const sigue = previo.codigo === "SIGUE";
    return responder({ ok: false, codigo: sigue ? "NO_SE_SABE" : "REVISAR", error: sigue ? SIGUE : INCIERTO }, 409);
  }
  const repite = delPrevio || Number(body.repite_de) || 0;
  if (repite) {
    const { data: p, error } = await admin.from("preventas").select("branch_id").eq("id", repite).maybeSingle();
    // Quién puede en esa sucursal lo decide la base, igual que al crear.
    const { data: puede, error: eP } = error || !p ? { data: false, error } : await admin.rpc("preventa_puede", { p_employee: empleado, p_branch: Number(p.branch_id) });
    if (error || eP) return responder({ ok: false, codigo: "NO_SE_SABE", error: "No se pudo enviar. Intenta de nuevo." }, 503);
    if (!p || Number(p.branch_id) !== Number(body.branch_id) || puede !== true) return responder({ ok: false, error: sinPermiso }, 403);
  }
  return await conClave(admin, {
    clave: body.clave_envio, operacion: "preventa", empleado, responder, incierto: INCIERTO, sigue: SIGUE,
    alRepetir: async (dicho) => {
      const id = Number(dicho.preventa_id);
      const r = await buscarLaSinConfirmar(admin, id, empleado, responder, entrar);
      if (id !== repite) return r;
      const b = await r.clone().json();
      return b.ok ? siLlego(b, responder) : r;
    },
  }, async () => {
    if (!repite) return await crear();
    const noEsta = body.no_esta_en_caja === true && Number(body.repite_de) === repite;
    const { respuesta, creada } = await repetirLaSinConfirmar(admin, repite, empleado, responder, entrar, crear, noEsta);
    if (creada) {
      const r = await respuesta.clone().json();
      await anotar(repite, { preventa_sin_confirmar: repite, preventa_nueva: r.preventa?.id ?? r.preventa_id ?? null, llego: r.ok === true, sucursal: Number(body.branch_id) });
    }
    return respuesta;
  });
}
