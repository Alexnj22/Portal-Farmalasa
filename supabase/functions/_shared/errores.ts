// _shared/errores.ts — una función que falla se anota sola en errores_portal.
//
// Una línea por función: `Deno.serve(conReporte("preventa-caja", handler))`.
// Se anota lo que es FALLA (5xx y excepciones sin atrapar). Un 4xx es casi
// siempre un «no» del negocio (sin existencia, sin permiso, caja cerrada) y
// anotarlo llenaría el aviso del usuario de cosas que no están rotas; la
// función que quiera anotar un 4xx concreto llama `reportarFalla` a mano.
//
// Nunca lanza y nunca demora la respuesta más de 2 s: anotar una falla no
// puede ser una segunda falla para quien la sufrió.
import { createClient } from "jsr:@supabase/supabase-js@2";
import type { ClienteAdmin } from "./security.ts";

type Falla = {
  funcion: string; accion?: string; status?: number; mensaje: string;
  detalle?: Record<string, unknown>; employee?: string | null; branch?: number | null;
};

let cliente: ClienteAdmin | null = null;
function admin(): ClienteAdmin {
  if (!cliente) cliente = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!) as unknown as ClienteAdmin;
  return cliente;
}

export async function reportarFalla(f: Falla): Promise<void> {
  try {
    const pedido = admin().rpc("registrar_error_servidor", {
      p_funcion: f.funcion, p_accion: f.accion ?? "", p_mensaje: String(f.mensaje).slice(0, 1000),
      p_detalle: { status: f.status ?? null, ...(f.detalle ?? {}) },
      p_employee: f.employee ?? null, p_branch: f.branch ?? null,
    });
    const r = await Promise.race([pedido, new Promise<{ error: Error }>((ok) =>
      setTimeout(() => ok({ error: new Error("plazo de 2 s") }), 2000))]);
    if ((r as { error?: { message: string } }).error)
      console.error(`[${f.funcion}] no se anotó la falla:`, (r as { error: { message: string } }).error.message);
  } catch (e) {
    console.error(`[${f.funcion}] no se anotó la falla:`, (e as Error).message);
  }
}

export function conReporte(funcion: string, handler: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    let accion = "";
    try {
      accion = String((await req.clone().json().catch(() => ({})))?.accion ?? "");
    } catch { /* sin cuerpo */ }
    try {
      const res = await handler(req);
      if (res.status >= 500) {
        const texto = await res.clone().text().catch(() => "");
        let mensaje = texto.slice(0, 300);
        try { mensaje = String(JSON.parse(texto)?.error ?? mensaje); } catch { /* no es JSON */ }
        await reportarFalla({ funcion, accion, status: res.status, mensaje: mensaje || `HTTP ${res.status}` });
      }
      return res;
    } catch (e) {
      await reportarFalla({ funcion, accion, status: 500, mensaje: (e as Error).message ?? String(e),
        detalle: { pila: String((e as Error).stack ?? "").slice(0, 1500) } });
      throw e;
    }
  };
}
