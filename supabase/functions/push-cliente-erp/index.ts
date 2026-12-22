import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders, requireInvokeSecret } from "../_shared/security.ts";
import { BASE, login, pedir, girosParaEditar, LUGAR, lugarParaEditar, lugarQueNoQuedo, parsearFicha, valorDeSelect as valorDeSelectCompartido, type Ficha } from "../_shared/erp-clientes.ts";

// Empuja al ERP, EN EL MOMENTO, la edición que se acaba de guardar en el portal.
//
// Antes esto lo hacía `scripts/migracion-clientes/empujar_al_erp.py` a mano: la
// edición quedaba protegida y en cola, pero el ERP no se enteraba hasta que
// alguien corriera el script. Para quien usa el portal eso es indistinguible de
// que no funcione.
//
// La cola sigue siendo la misma —`customers_changelog` con `erp_synced_at IS
// NULL` y `descartado_at IS NULL`— así que esta función no reemplaza al script:
// lo adelanta. Si esta llamada falla, la entrada QUEDA pendiente y el script (o
// el próximo guardado) la recoge. Nunca se marca como sincronizado algo que no
// llegó, y lo que el espejo ya descartó no se reintenta para siempre: eso se
// anota con `descartado_at` y sale de la cola.
//
// ── Lo que no se puede olvidar del ERP ─────────────────────────────────────
//  1. Un POST parcial BORRA lo que no se manda. Se lee la ficha entera, se le
//     aplican los campos cambiados y se reenvían los 21 (incidente 6317).
//  2. Los valores viajan CRUDOS, sin recortar espacios: el control de
//     duplicados del ERP compara el nombre tal cual y hay fichas cuya única
//     diferencia es un espacio inicial.
//  3. Hay que LEER la respuesta: contesta 200 con {"typeinfo":"Error"} cuando
//     rechaza. Un rechazo silencioso se ve igual que un éxito.
//
// ── Dos maneras de entrar ──────────────────────────────────────────────────
//   { customer_id: N }  el formulario, apenas guarda. Usa el JWT de la persona,
//                       así los RPC aplican su permiso de módulo.
//   {}  + admin secret  el cron, que DRENA la cola. Es la garantía: sin él, un
//                       envío fallido se queda pendiente para siempre si nadie
//                       vuelve a editar esa ficha. El empuje inmediato es la
//                       optimización; esto es la red.
//
// OJO AL REDESPLEGAR: esta función va con `--no-verify-jwt` porque el cron manda
// el `admin_invoke_secret` como Bearer, que no es un JWT. Un redeploy sin el
// flag la resetea a verify_jwt=true y el cron empieza a fallar con 401 ANTES de
// ejecutar una línea — ya pasó dos veces en este proyecto con otras funciones.

// El trato con la ficha del ERP —login, pedir, parsearFicha— vive en
// `_shared/erp-clientes.ts`. Estaba duplicado acá y en
// `sincronizar-fichas-clientes`; unificado el 2026-08-07. Lo que queda en este
// archivo es lo suyo propio: el mapeo portal→ERP y el empuje de la cola.

// ── Portal → ERP ────────────────────────────────────────────────────────────
const A_TEXTO: Record<string, string> = {
  name: "nombre", nit: "nit", dui: "dui", nrc: "nrc", phone: "telefono1",
  telefono2: "telefono2", email: "correo", direccion: "direccion",
  pasaporte: "pasaporte",
  // AAAA-MM-DD en los dos lados. Sólo viaja la que el historial deja pendiente:
  // la que se guarda desde el portal nace saldada (`cliente_nacimiento_guardar`).
  fecha_nacimiento: "fecha1",
};
const A_SELECT: Record<string, string> = {
  categoria: "categoria", giro: "sel_giro", retencion_pct: "porcentaje",
};
// Gemela del `campo NOT IN ('notes')` de `cola_espejo_portal_erp()`: se mueven
// juntas. Si un campo está acá y no allá, la entrada vuelve a la cola en cada
// pasada del cron y cuesta un login + una lectura de ficha cada 10 min (pasó
// con la ficha 20434, del 2026-10-02 al 2026-11-10).
const SOLO_PORTAL = new Set(["notes"]);

// El mapeo etiqueta → value (con las abreviaturas de distrito que trunca la
// caja) vive en `_shared/erp-clientes.ts` desde el 2026-11-15: lo usa también
// el alta (`alta-cliente-erp`), y dos copias de esa tabla se desincronizan.
const valorDeSelect = (opciones: Ficha["opciones"], campo: string, etiqueta: string) =>
  valorDeSelectCompartido(opciones[campo], etiqueta);

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  try {
    const { customer_id } = await req.json().catch(() => ({}));
    const esCron = requireInvokeSecret(req, "fiscal");

    // El formulario usa el JWT de la persona: así los RPC aplican su permiso de
    // módulo y esta función no es una puerta trasera para escribir en el ERP.
    // El cron no tiene usuario, así que va con service_role — y por eso
    // `marcar_empujado_al_erp` lo acepta explícitamente.
    const auth = req.headers.get("Authorization") ?? "";
    if (!esCron && !auth) return json({ error: "Sin credenciales" }, 401);
    const sb = esCron
      ? createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!)
      : createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!,
                     { global: { headers: { Authorization: auth } } });

    /* La cola trae DUI, NIT, teléfono y dirección de los clientes: se lee con
     * la llave del servidor y sólo después de comprobar el permiso de quien
     * llama (2026-12-17, revisión). Antes la leía cualquier sesión. */
    if (!esCron) {
      const { data: puede, error: ePuede } = await sb.rpc("auth_can_edit_any", { p_modules: ["clientes"] });
      if (ePuede) throw ePuede;
      if (puede !== true) return json({ error: "FORBIDDEN" }, 403);
    }
    const admin = esCron ? sb
      : createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: cola, error: eCola } = await admin.rpc("cola_espejo_portal_erp", { p_limite: null });
    if (eCola) throw eCola;
    const pendientes: any[] = cola?.cola ?? [];

    // Sin customer_id se drena la cola entera, de a poco: el ERP tarda ~3
    // peticiones por ficha y una edge function tiene techo de tiempo. Lo que no
    // entre en esta pasada lo levanta la siguiente — la cola normalmente está
    // vacía, así que el tope no es una limitación real.
    const objetivo = customer_id
      ? pendientes.filter(f => String(f.customer_id) === String(customer_id))
      : pendientes.slice(0, 5);

    if (!objetivo.length) {
      return json({ empujado: false, motivo: customer_id
        ? "sin cambios pendientes para este cliente" : "la cola está vacía",
        en_cola: pendientes.length });
    }
    if (!customer_id) {
      // Modo drenaje: se procesa cada una y se informa el conjunto.
      const resultados = [];
      for (const f of objetivo) { await anotarIntento(admin, f); resultados.push(await empujarFicha(sb, f)); }
      return json({ drenaje: true, procesadas: resultados.length,
                    quedan: Math.max(0, pendientes.length - resultados.length),
                    resultados });
    }
    const ficha = objetivo[0];

    await anotarIntento(admin, ficha);
    return json(await empujarFicha(sb, ficha));
  } catch (e) {
    // La entrada queda PENDIENTE: se reintenta en el próximo guardado o en la
    // próxima pasada del cron. Nunca se marca como sincronizado algo que no
    // llegó.
    return json({ empujado: false, error: String((e as any)?.message ?? e) }, 200);
  }
});

// Cada pasada toma cinco: la que falla tiene que pasar al final o tapa a las
// demás. Se anota ANTES de intentar, para que también cuente la que agota el
// tiempo de la función. Si no se pudo anotar, el cambio se manda igual.
async function anotarIntento(admin: any, ficha: any): Promise<void> {
  const { error } = await admin.rpc("anotar_intento_al_erp", { p_ids: ficha.cambios.flatMap((c: any) => c.changelog_ids ?? []) });
  if (error) console.error("push-cliente-erp: no se anotó el intento:", error.message);
}

// ── El empuje de UNA ficha ──────────────────────────────────────────────────
async function empujarFicha(sb: any, ficha: any): Promise<any> {
  try {
    const cookie = await login();
    const leida = parsearFicha(
      await pedir(cookie, `${BASE}/editar_cliente.php?id_cliente=${ficha.erp_id}`));
    const { campos } = leida;
    if (!Object.keys(campos).length) throw new Error("No llegaron los datos del cliente. Vuelve a intentarlo.");
    const cambios: Record<string, string> = Object.fromEntries(ficha.cambios.map((c: any) => [c.campo, c.valor ?? ""]));
    const opciones = { ...leida.opciones, sel_giro: await girosParaEditar(cookie, leida, cambios.giro) };
    // La ubicación va entera o no va: ver `lugarParaEditar`.
    const ubic = await lugarParaEditar(cookie, leida, cambios);
    const lugar = ubic && "lugar" in ubic ? ubic.lugar : null;

    const nuevos: Record<string, string> = { ...campos, ...lugar };
    const aplicados: any[] = [];
    const sinResolver: any[] = [];
    for (const c of ficha.cambios) {
      if (SOLO_PORTAL.has(c.campo)) { sinResolver.push({ ...c, motivo: "solo existe en el portal" }); continue; }
      if (A_TEXTO[c.campo]) {
        nuevos[A_TEXTO[c.campo]] = c.valor ?? "";
        aplicados.push({ ...c, campo_erp: A_TEXTO[c.campo], envia: c.valor ?? "" });
      } else if ((LUGAR as readonly string[]).includes(c.campo)) {
        // Sin resolver: la entrada queda PENDIENTE con su motivo, nunca enviada.
        if (!lugar) { sinResolver.push({ ...c, motivo: (ubic as { motivo: string }).motivo }); continue; }
        aplicados.push({ ...c, campo_erp: c.campo, envia: lugar[c.campo as keyof typeof lugar] });
      } else if (A_SELECT[c.campo]) {
        const v = valorDeSelect(opciones, A_SELECT[c.campo], c.valor ?? "");
        if (v === null) { sinResolver.push({ ...c, motivo: `'${c.valor}' no coincide con ninguna opción de la caja` }); continue; }
        nuevos[A_SELECT[c.campo]] = v;
        aplicados.push({ ...c, campo_erp: A_SELECT[c.campo], envia: v });
      } else sinResolver.push({ ...c, motivo: "sin equivalente en la caja" });
    }
    if (!aplicados.length) return { empujado: false, erp_id: ficha.erp_id, motivo: "nada que la caja pueda recibir", sin_resolver: sinResolver };

    const payload = new URLSearchParams({ ...nuevos, process: "edit", id_cliente: String(ficha.erp_id) });
    const cruda = await pedir(cookie, `${BASE}/procesos/clientes.php`, payload);
    let resp: any;
    try { resp = JSON.parse(cruda); } catch { resp = { typeinfo: "NO-JSON", msg: cruda.slice(0, 200) }; }
    if (resp.typeinfo !== "Success") return { empujado: false, erp_id: ficha.erp_id, rechazo: resp.msg ?? resp.typeinfo, sin_resolver: sinResolver };

    // Verificar releyendo: que se aplicó lo pedido y que no se perdió nada.
    const despues = parsearFicha(await pedir(cookie, `${BASE}/editar_cliente.php?id_cliente=${ficha.erp_id}`)).campos;
    const noQuedo = [...new Set([
      ...aplicados.filter(a => !(LUGAR as readonly string[]).includes(a.campo_erp) && (despues[a.campo_erp] ?? "") !== (a.envia ?? "")).map(a => a.campo_erp as string),
      // Los tres niveles, también los que no estaban entre los cambios.
      ...(lugar ? lugarQueNoQuedo(despues, lugar) : []),
    ])];
    const perdidos = Object.keys(campos).filter(k =>
      campos[k] && !despues[k] && nuevos[k] !== "");
    if (noQuedo.length || perdidos.length) {
      return { empujado: false, erp_id: ficha.erp_id, motivo: "la caja no dejó el dato como se envió",
               no_quedo: noQuedo, perdidos };
    }

    // Recién ahora se salda, y solo lo que viajó.
    const ids = aplicados.flatMap(a => a.changelog_ids ?? []);
    const { data: marca, error: eMarca } = await sb.rpc("marcar_empujado_al_erp", { p_ids: ids });
    if (eMarca) throw eMarca;

    return { empujado: true, erp_id: ficha.erp_id,
             campos: aplicados.map((a: any) => a.campo), marcadas: marca?.marcadas ?? 0,
             sin_resolver: sinResolver };
  } catch (e) {
    return { empujado: false, erp_id: ficha.erp_id, error: String((e as any)?.message ?? e) };
  }
}
