// _shared/errores.ts — una función que falla se anota sola en errores_portal.
//
// Una línea por función: `Deno.serve(conReporte("preventa-caja", handler))`.
// Se anota lo que es FALLA (5xx y excepciones sin atrapar). Un 4xx es casi
// siempre un «no» del negocio (sin existencia, sin permiso, caja cerrada) y
// anotarlo llenaría el aviso del usuario de cosas que no están rotas; la
// función que quiera anotar un 4xx concreto llama `reportarFalla` a mano.
//
// Nunca lanza y nunca demora la respuesta (va en segundo plano): anotar una falla no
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
    let plazo: number | undefined;
    const r = await Promise.race([pedido, new Promise<{ error: Error }>((ok) => {
      plazo = setTimeout(() => ok({ error: new Error("plazo de 2 s") }), 2000);
    })]).finally(() => clearTimeout(plazo));
    if ((r as { error?: { message: string } }).error)
      console.error(`[${f.funcion}] no se anotó la falla:`, (r as { error: { message: string } }).error.message);
  } catch (e) {
    console.error(`[${f.funcion}] no se anotó la falla:`, (e as Error).message);
  }
}

// La anotación va en segundo plano: quien sufrió la falla no la espera.
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;
function enSegundoPlano(p: Promise<unknown>) {
  if (typeof EdgeRuntime !== "undefined" && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(p);
  else void p;
}

// El cuerpo se copia antes (el handler lo consume) y se lee sólo si hubo falla.
async function leerAccion(copia: Request | null): Promise<string> {
  if (!copia) return "";
  try { return String((await copia.json())?.accion ?? ""); } catch { return ""; }
}

export function conReporte(funcion: string, handler: (req: Request) => Promise<Response>) {
  return async (req: Request): Promise<Response> => {
    let copia: Request | null = null;
    try { if (req.body) copia = req.clone(); } catch { /* sin cuerpo */ }
    try {
      const res = await handler(req);
      if (res.status >= 500) {
        const copiaRes = res.clone();
        enSegundoPlano((async () => {
          const texto = await copiaRes.text().catch(() => "");
          let mensaje = texto.slice(0, 300);
          try { mensaje = String(JSON.parse(texto)?.error ?? mensaje); } catch { /* no es JSON */ }
          await reportarFalla({ funcion, accion: await leerAccion(copia), status: res.status,
            mensaje: mensaje || `HTTP ${res.status}` });
        })());
      }
      return res;
    } catch (e) {
      enSegundoPlano((async () => {
        await reportarFalla({ funcion, accion: await leerAccion(copia), status: 500,
          mensaje: String((e as Error)?.message ?? e),
          detalle: { pila: String((e as Error).stack ?? "").slice(0, 1500) } });
      })());
      throw e;
    }
  };
}
