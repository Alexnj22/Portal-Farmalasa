// renombrar-productos — cambia SÓLO el nombre de una lista de productos en el
// sistema de origen, uno por uno, y relee cada uno.
//
// Nació el 2026-12-19 para quitar «(R)» y «(A)» de 53 nombres. El usuario lo
// pidió y lo autorizó («REVISA QUE PRODUCTOS TIENEN (R) O (A) Y QUITALOS.» y
// luego «SI»). Respaldo de viejo → nuevo en .qa-tmp/respaldo-nombres-R-A-2026-12-19.tsv.
//
// Sólo la llama el servidor: `Authorization: Bearer <secreto del circuito sync>`,
// mandado desde SQL con el secreto leído de la bóveda dentro de la base.
// Cuerpo: { lista: [{ id, viejo, nuevo, codigo? }] }, 15 como mucho por llamada (cada
// uno es leer + escribir + releer, y la respuesta vive 150 s).
//
// Por producto: si el nombre actual no es `viejo`, no lo toca (alguien lo
// cambió). `editarFicha` escribe y relee, y lanza si lo releído no es lo
// pedido. Después se actualiza el nombre en el catálogo del portal.
//
// `codigo: { de, a }` (Novafer, id 2392, aprobado por el usuario el mismo día):
// el código de una presentación que el sistema guardó como «7410010667033.00»
// no pasa el control de códigos, y sin corregirlo no se puede guardar nada.
import { createClient } from "npm:@supabase/supabase-js@2";
import { requireInvokeSecret } from "../_shared/security.ts";
import { login as entrarAlSistema } from "../_shared/erp-dte.ts";
import { leerFichaDe } from "../_shared/erp-regulado.ts";
import { editarFicha } from "../_shared/erp-ficha.ts";
import { guardarCopiaDeFicha } from "../_shared/ficha-copia.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (!requireInvokeSecret(req, "sync")) return json(401, { error: "no autorizado" });
  let cuerpo: { lista?: { id: number; viejo: string; nuevo: string; codigo?: { de: string; a: string } }[] };
  try { cuerpo = await req.json(); } catch { return json(400, { error: "cuerpo inválido" }); }
  const lista = Array.isArray(cuerpo?.lista) ? cuerpo.lista : [];
  if (!lista.length || lista.length > 15) return json(400, { error: "de 1 a 15 productos por llamada" });

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const cookie = await entrarAlSistema();
  const out: { id: number; ok: boolean; nombre?: string; error?: string }[] = [];
  for (const x of lista) {
    const id = Number(x?.id), viejo = String(x?.viejo ?? ""), nuevo = String(x?.nuevo ?? "").trim();
    try {
      if (!Number.isInteger(id) || id <= 0 || nuevo.length < 4) throw new Error("dato inválido");
      const actual = await leerFichaDe(cookie, id);
      if (actual.nombre.trim() === nuevo) { out.push({ id, ok: true, nombre: nuevo }); continue; }
      if (actual.nombre.trim() !== viejo.trim()) throw new Error(`el nombre actual es «${actual.nombre}», no el esperado`);
      const cod = x?.codigo && /^\d{8,14}$/.test(String(x.codigo.a)) ? x.codigo : null;
      const { despues } = await editarFicha(cookie, id, (f) => ({
        ...f, nombre: nuevo,
        presentaciones: cod ? f.presentaciones.map((p) => (p.bar === cod.de ? { ...p, bar: cod.a } : p)) : f.presentaciones,
      }));
      if (despues.nombre.trim() !== nuevo) throw new Error(`quedó «${despues.nombre}»`);
      const { error } = await admin.from("products").update({ nombre: despues.nombre }).eq("id", id);
      if (error) throw new Error(`catálogo del portal: ${error.message}`);
      try { await guardarCopiaDeFicha(admin, despues); } catch (e) { console.error("renombrar-productos: copia", (e as Error).message); }
      out.push({ id, ok: true, nombre: despues.nombre });
    } catch (e) {
      out.push({ id, ok: false, error: (e as Error).message });
    }
  }
  return json(200, { resultados: out });
});
