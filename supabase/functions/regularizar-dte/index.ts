import { createClient } from "npm:@supabase/supabase-js@2";
import { type ClienteAdmin, getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser, requireInvokeSecret, secretoDeCircuito } from "../_shared/security.ts";
// `anular_factura.php` NO se usa acá a propósito: estas facturas ya están
// anuladas en el ERP —eso es lo que las puso en la bolsa— y lo único que
// falta es el trámite ante Hacienda.
import { login, formatearDui, enviarDteAlMH, RechazoMH } from "../_shared/erp-dte.ts";
import { presupuestoDelWorker } from "../_shared/relojDelWorker.ts";
import { esDeMesCerrado, MENSAJE_MES_CERRADO } from "../_shared/mesCerrado.ts";
import { corteDeLaNoche, esperaHoraHabil, filtroAntesDelCorte } from "../_shared/horaHabil.ts";
import { esperaDatosDelCliente, filtroDeExcluidas, yaLaTieneElMH } from "../_shared/reintentoDte.ts";

// Termina lo que quedó a medias entre el ERP y Hacienda.
//
// Son dos bolsas distintas y las dos son el MISMO trámite inconcluso: un
// documento que el ERP ya tiene y el Ministerio todavía no.
//
//   · `anuladas`  — anulada en el ERP, sin invalidar ante el MH
//                   (`estado = 'NULA'`; al invalidarse pasa a
//                   'DTE INVALIDADO EN MH'). Le falta el paso 2.
//   · `sin_sello` — emitida y sin sello de recepción (`recibido_mh IS NULL`).
//                   Nunca llegó a Hacienda.
//
// Ninguna se arregla sola: el sync las trae tal como están y las dos quedan
// esperando a que alguien entre al ERP factura por factura. Medido el
// 2026-08-06 había 14 y 15, repartidas en cinco sucursales, con casos de mayo
// de 2025 — o sea más de un año sin que nadie las cerrara.
//
// ── Dos maneras de entrar ────────────────────────────────────────────────
//   { alcance:'una', invoice_id }        el botón de una fila
//   { alcance:'sucursal', branch_id }    el botón "corregir todas" de la vista
//   { alcance:'todas' }                  el cron de las 22:30
//
// Con JWT se exige `facturacion.can_edit`; el cron entra con el secreto.
//
// ⚠️ OJO AL REDESPLEGAR: va con `--no-verify-jwt`. El cron manda el
// `admin_invoke_secret` como Bearer y eso NO es un JWT, así que con
// `verify_jwt=true` la plataforma contesta 401 ANTES de ejecutar una línea de
// acá — comprobado en el primer intento del 2026-08-06. Un redeploy sin el
// flag la resetea y el barrido deja de correr en silencio; ya pasó dos veces
// en este proyecto con otras funciones. El control de acceso está adentro:
// secreto para el cron, JWT + `facturacion.can_edit` para las personas.
//
//     supabase functions deploy regularizar-dte --no-verify-jwt \
//       --project-ref sacecdkdmsdvgqnrsett
//
// ── Por qué no se paraleliza ─────────────────────────────────────────────
// Una sola sesión PHP y un solo token de Hacienda, compartidos. Mandar cinco
// documentos a la vez por la misma sesión es pedirle al ERP que se pise a sí
// mismo, y el volumen no lo justifica: son decenas, no miles.

// Una Edge Function vive 150 s. Cada documento son cuatro viajes al ERP
// (~0.3 s cada uno, medido) más la llamada a Hacienda, que es la lenta y la
// que no controlamos. El presupuesto se corta MUY por debajo del límite para
// que siempre alcance a escribir el registro y disparar el re-sync: una
// corrida que muere a mitad no deja rastro, y esa es la peor forma de fallar.
const PRESUPUESTO_MS = 110_000;

// Techo duro por si el reloj miente. No es el límite esperado: el que manda es
// el presupuesto de tiempo.
const MAX_POR_CORRIDA = 60;

// Respiro entre documentos. Hacienda es un servicio del Estado y no publica
// sus límites de tasa; mandarle 300 documentos tan rápido como el bucle pueda
// es pedir que nos empiece a rechazar por volumen. 400 ms no cambia nada
// cuando son diez y evita el ráfaga cuando son cientos.
const PAUSA_ENTRE_ENVIOS_MS = 400;

// El sello de recepción son 40 caracteres. Se compara por la FORMA del dato y
// no por "no es null": `recibido_mh` es text y llegó a tener 'undefined' y ''
// guardados, que `IS NOT NULL` daba por buenos (CLAUDE.md, "el tipo de la
// columna manda"). Mismo criterio que `SELLO_MH_LIKE` en src/data/facturacion.js.
const SELLO_MH_LIKE = "_".repeat(40);

/** ¿Esto es un sello de Hacienda? La FORMA del dato, no su ausencia de null. */
const tieneSello = (v: unknown) => typeof v === "string" && v.length === 40;

// ── «Sin sello» es SIN SELLO VÁLIDO, no «la columna está vacía» ────────────
// El barrido preguntaba `recibido_mh IS NULL`, y eso deja fuera a una factura
// con basura adentro: `recibido_mh = 'undefined'` no es null, así que para el
// barrido ya estaba enviada y no la reintentaba nunca. Medido: una factura del
// 16-may-2025 figuraba como confirmada por Hacienda sin estarlo, sin lista
// negra y sin nada que la fuera a tocar.
//
// Es el MISMO defecto que originó la pestaña de Observaciones —allá era la
// lectura, acá el envío— y por eso las dos usan ahora la misma definición: un
// sello son 40 caracteres. Regla del usuario, textual: lo único que no se manda
// a Hacienda es lo que YA tiene sello y su observación es de otra cosa.
const SIN_SELLO_VALIDO = `recibido_mh.is.null,recibido_mh.not.like.${SELLO_MH_LIKE}`;

// ── COF de las 6 pm en adelante: NO se manda (2026-10-19) ──────────────────
// Decisión del usuario, para todas las sucursales. Es la gemela de
// `public.cof_no_se_envia_mh` —la que usan la cola Pendiente MH y los
// avisos—, escrita en PostgREST porque el filtro tiene que ir en la consulta:
// filtrar después del `.limit()` dejaría que esos COF, que no se resuelven
// nunca, llenaran los 60 lugares de cada corrida y taparan a los CCF.
// Al cambiar una, cambiar la otra.
//
// Salvo los clientes de `dte_clientes_siempre_se_envian` (Mapfre y la
// Diócesis, 2026-10-19): a ésos su COF de la noche SÍ se les manda. La lista
// se lee en cada corrida y entra al filtro como `customer_id.in.(…)`.
//
// Se escribe por la positiva («sí se manda si…»), con los NULL de cada
// columna adentro: en SQL la función los da por enviables (`coalesce … false`),
// y acá `neq` con NULL da NULL y dejaría la fila afuera.
const COF_SIN_ENVIO_DESDE = "2026-10-19";
const COF_SIN_ENVIO_HORA = "18:00:00";
const seEnvia = (siempre: Set<number>) =>
  `tipo_documento.is.null,tipo_documento.neq.COF,fecha.is.null,fecha.lt.${COF_SIN_ENVIO_DESDE},` +
  `hora.is.null,hora.lt.${COF_SIN_ENVIO_HORA}` +
  (siempre.size ? `,customer_id.in.(${[...siempre].join(",")})` : "");
/** Sin sello válido Y de las que se mandan. Un solo `or()` para que PostgREST no tenga que juntar dos. */
const pendienteDeEnvio = (siempre: Set<number>) => `and(or(${SIN_SELLO_VALIDO}),or(${seEnvia(siempre)}))`;
const cofNoSeEnvia = (
  f: { tipo_documento?: string | null; fecha?: string | null; hora?: string | null; customer_id?: number | null },
  siempre: Set<number>,
) =>
  f.tipo_documento === "COF" && !!f.fecha && f.fecha >= COF_SIN_ENVIO_DESDE &&
  !!f.hora && String(f.hora) >= COF_SIN_ENVIO_HORA &&
  !(f.customer_id != null && siempre.has(Number(f.customer_id)));

// ── Reintento de CCF cada 10 minutos (2026-10-19) ──────────────────────────
// `tipo: 'CCF'` lo manda el cron `reenviar-ccf-10min`: sólo CCF sin sello,
// sólo la bolsa sin sello, y sólo los que llevan más de estos minutos en el
// portal — el ERP los transmite al emitirlos y no hay que pisarle el envío.
const GRACIA_CCF_MIN = 5;

interface Pendiente {
  id: number;
  erp_invoice_id: string;
  correlativo: string;
  tipo_documento: string;
  branch_id: number;
  estado: string;
  fecha: string;
  bolsa: "anuladas" | "sin_sello";
}

/**
 * Deja constancia del envío en `dte_mh_intentos`, salga bien o mal.
 *
 * Hasta acá la respuesta del MH vivía en tres lugares y ninguno servía para
 * actuar: el ERP (`save_response_mh`), la respuesta HTTP —que se pierde al
 * cerrar la pestaña— y el JSON de `audit_logs`. Una factura sellada CON
 * observaciones se veía idéntica a una limpia.
 *
 * NUNCA tumba la corrida: si el insert falla, se anota en el log y se sigue.
 * El trabajo real es el envío a Hacienda, y perder el registro de un intento es
 * malo, pero abortar el barrido por eso es peor.
 */
async function registrarIntento(
  admin: ClienteAdmin,
  f: Pendiente,
  r: {
    ok: boolean;
    sello?: string | null;
    codigo_msg?: string | null;
    descripcion_msg?: string | null;
    observaciones?: string[];
    fh_procesamiento?: string | null;
    error?: string | null;
  },
) {
  const { error } = await admin.from("dte_mh_intentos").insert({
    invoice_id: f.id,
    erp_invoice_id: String(f.erp_invoice_id),
    correlativo: f.correlativo,
    branch_id: f.branch_id,
    bolsa: f.bolsa,
    ok: r.ok,
    sello: r.sello ?? null,
    codigo_msg: r.codigo_msg ?? null,
    descripcion_msg: r.descripcion_msg ?? null,
    observaciones: r.observaciones ?? [],
    fh_procesamiento: r.fh_procesamiento ?? null,
    error: r.error ?? null,
  });
  if (error) console.error(`dte_mh_intentos (factura ${f.id}):`, error.message);
}

// El código con que sale cada envío se escribe ANTES de mandarlo
// (`dte_envios`). Va aparte de `dte_mh_intentos` a propósito: ahí el último
// renglón sin sello se lee como un rechazo, y éste todavía no tiene respuesta.
// Ninguna de las dos lanza: es un registro, no una condición para enviar. Y
// ninguna espera más de `PLAZO_DE_ANOTAR_MS`: una base colgada tampoco frena el
// envío. Si se corta, el renglón puede quedar sin cerrar: se lee como «se mandó
// y no se sabe qué contestó», nunca como un rechazo.
const PLAZO_DE_ANOTAR_MS = 3_000;
async function anotarEnvio(admin: ClienteAdmin, f: Pendiente, d: { codigoGeneracion: string; tipoDte: string }): Promise<number | null> {
  const { data, error } = await admin.from("dte_envios").insert({
    invoice_id: f.id, bolsa: f.bolsa,
    codigo_generacion: d.codigoGeneracion || null, tipo_dte: d.tipoDte || null,
  }).select("id").abortSignal(AbortSignal.timeout(PLAZO_DE_ANOTAR_MS)).single();
  if (error) console.error(`dte_envios (factura ${f.id}):`, error.message);
  return data?.id ?? null;
}
async function cerrarEnvio(admin: ClienteAdmin, id: number | null, r: { sello?: string | null; codigo_msg?: string | null }) {
  if (id === null) return;
  const { error } = await admin.from("dte_envios")
    .update({ respondido_at: new Date().toISOString(), sello: r.sello || null, codigo_msg: r.codigo_msg || null }).eq("id", id)
    .abortSignal(AbortSignal.timeout(PLAZO_DE_ANOTAR_MS));
  if (error) console.error(`dte_envios (envío ${id}):`, error.message);
}

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  const admin = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  );

  try {
    const cuerpo = await req.json().catch(() => ({}));
    const { alcance = "todas", invoice_id, branch_id, segundaVuelta = false } = cuerpo;
    const soloCcf = cuerpo.tipo === "CCF";
    // El reintento de CCF es sólo de los que no tienen sello: una anulada se
    // invalida en la corrida de la noche, como siempre.
    const bolsa = soloCcf ? "sin_sello" : cuerpo.bolsa;
    const graciaCcf = new Date(Date.now() - GRACIA_CCF_MIN * 60_000).toISOString();

    // ── Quién llama ────────────────────────────────────────────────────
    const esCron = requireInvokeSecret(req, "fiscal");
    let actorId: string | null = null;
    let actorNombre = "Barrido automático";

    if (!esCron) {
      const emp = await requireActiveEmployeeUser(req, admin);
      if (!emp) return json({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);
      // Una consulta que falla NO es «no tenés permiso». Acá esa confusión
      // pesaba doble: la pantalla dice que no podés regularizar facturas, y lo
      // que pasó fue que la base no contestó.
      const permiso = await permisoDeModulo(admin, emp.id, "facturacion", "can_edit");
      if (permiso.roto) return json({ ok: false, error: permiso.roto }, 503);
      if (!permiso.puede)
        return json({ ok: false, error: "No tienes permiso para regularizar facturas." }, 403);
      actorId = emp.id;
      actorNombre = emp.name;
    }

    // ── Qué corregir ───────────────────────────────────────────────────
    const cols = "id, erp_invoice_id, correlativo, tipo_documento, branch_id, estado, fecha, hora, customer_id";
    // Hora hábil (2026-12-10, `_shared/horaHabil.ts`): fuera de 7:00 a. m. a
    // 6:00 p. m. no se manda lo emitido desde el último corte de las 6:00 p. m.
    // (sale a las 7:00 con `reenviar-ccf-10min`). Las invalidaciones de anuladas
    // no son emisiones: no esperan.
    const corte = corteDeLaNoche();
    const pendientes: Pendiente[] = [];

    // Lista negra: decisiones explícitas de "no lo intentes". Se aplica ANTES
    // de cualquier otro filtro y también al alcance 'una', que es un botón —
    // si alguien aprieta el de una factura excluida, tiene que enterarse de
    // por qué, no ver otro fallo igual al de todas las noches.
    const { data: exc, error: errExc } = await admin.from("dte_excluidas_del_barrido")
      .select("invoice_id, motivo");
    // Sin la lista se mandarían a Hacienda justo las que se decidió no mandar.
    if (errExc) throw errExc;
    const excluidas = new Map<number, string>(
      (exc ?? []).map((e: { invoice_id: number; motivo: string }) => [e.invoice_id, e.motivo]));

    // Sucursales en pausa: lo mismo que la lista negra, pero por SALA. Existe
    // para las pruebas fiscales (2026-10-19, Salud 1): las facturas de prueba
    // tienen que quedar tal cual, sin sello, y una lista por factura no
    // alcanza porque las de mañana todavía no existen. Se aplica a los tres
    // alcances: el botón de una fila tampoco puede mandarla mientras dure.
    //
    // Si la lectura falla, NO se envía nada: sin saber qué sala está en
    // pausa, mandar es justo lo que se pidió no hacer.
    const { data: pau, error: ePau } = await admin.from("dte_sucursales_en_pausa")
      .select("branch_id, motivo");
    if (ePau) return json({ ok: false, error: `No se pudo leer la pausa por sucursal: ${ePau.message}` }, 503);
    const pausadas = new Map<number, string>(
      (pau ?? []).map((p: { branch_id: number; motivo: string }) => [Number(p.branch_id), p.motivo]));
    // Los clientes a los que su COF de la noche sí se les manda. Si la lectura
    // falla, NO se sigue: sin la lista, sus documentos quedarían sin mandar
    // creyendo que no tocaba.
    const { data: sie, error: eSie } = await admin.from("dte_clientes_siempre_se_envian")
      .select("customer_id");
    if (eSie) return json({ ok: false, error: `No se pudo leer los clientes que siempre se envían: ${eSie.message}` }, 503);
    const siempre = new Set<number>((sie ?? []).map((c: { customer_id: number }) => Number(c.customer_id)));
    const PENDIENTE_DE_ENVIO = pendienteDeEnvio(siempre);
    const filtroPausa = pausadas.size ? `(${[...pausadas.keys()].join(",")})` : null;
    if (alcance === "sucursal" && pausadas.has(Number(branch_id)))
      return json({ ok: false, pausada: true,
                    error: `Esta sucursal no se envía al MH por ahora: ${pausadas.get(Number(branch_id))}` }, 409);

    if (alcance === "una") {
      if (!invoice_id) return json({ ok: false, error: "Falta invoice_id." }, 400);
      const { data, error: errUna } = await admin.from("sales_invoices").select(cols).eq("id", invoice_id).maybeSingle();
      if (errUna) return json({ ok: false, error: "No se pudo leer la factura. Vuelve a intentar." }, 503);
      if (!data) return json({ ok: false, error: "Esa factura ya no está en el portal." }, 404);
      if (pausadas.has(Number(data.branch_id)))
        return json({ ok: false, pausada: true,
                      error: `Esta sucursal no se envía al MH por ahora: ${pausadas.get(Number(data.branch_id))}` }, 409);
      // `forzar_cof_noche`: el cliente pidió su documento en la sala
      // (`dte-para-cliente`, 2026-10-19). Sólo se le acepta al servidor: desde
      // el navegador nadie puede saltarse la regla con un parámetro.
      if (cofNoSeEnvia(data, siempre) && !(esCron && cuerpo.forzar_cof_noche === true))
        return json({ ok: false, no_se_envia: true,
                      error: "Los consumidores finales emitidos desde las 6:00 p. m. no se envían al MH." }, 409);
      // El pedido del cliente tampoco abre esa puerta para un mes ya declarado
      // (`_shared/mesCerrado.ts`). `dte-para-cliente` ya lo frena; esto es la
      // segunda llave por si alguien llama directo.
      if (cuerpo.forzar_cof_noche === true && cofNoSeEnvia(data, siempre) && esDeMesCerrado(data.fecha))
        return json({ ok: false, codigo: "MES_CERRADO", error: MENSAJE_MES_CERRADO }, 409);
      if (data.estado !== "NULA" && esperaHoraHabil(data))
        return json({ ok: false, fuera_de_horario: true,
                      error: "Fuera de hora hábil: se manda al MH a partir de las 7:00 a. m." }, 409);
      if (excluidas.has(Number(invoice_id)))
        return json({ ok: false, excluida: true,
                      error: `Esta factura está excluida del barrido: ${excluidas.get(Number(invoice_id))}` }, 409);
      pendientes.push({ ...data, bolsa: data.estado === "NULA" ? "anuladas" : "sin_sello" } as Pendiente);
    } else {
      // Las dos bolsas, salvo que se pida una.
      if (bolsa !== "sin_sello") {
        // SOLO las que Hacienda recibió alguna vez. No se puede invalidar ante
        // el MH un documento que el MH nunca tuvo, y el ERP lo dice sin
        // rodeos: "Esta factura no ha sido validada por MH no se puede validar
        // la anulacion".
        //
        // Medido el 2026-08-07: las 8 anuladas de la cola están las 8 sin
        // sello, y el barrido las reintentaba TODAS LAS NOCHES desde que
        // existe — 4 intentos registrados por cada una. Son CCF de arranque
        // (correlativos 1, 2, 4, 5) y errores anulados antes de transmitir.
        // Nunca van a entrar, así que dejan de intentarse y se cuentan aparte.
        let q = admin.from("sales_invoices").select(cols).eq("estado", "NULA")
          .like("recibido_mh", SELLO_MH_LIKE)
          .order("fecha", { ascending: true }).limit(MAX_POR_CORRIDA);
        if (alcance === "sucursal") q = q.eq("branch_id", Number(branch_id));
        else if (filtroPausa) q = q.not("branch_id", "in", filtroPausa);
        // Un filtro que PostgREST no entiende devuelve error y `data` vacío:
        // sin mirar el error, eso se lee «no hay nada pendiente» y no se manda.
        const { data, error: eSel } = await q;
        if (eSel) return json({ ok: false, error: `No se pudo leer lo pendiente: ${eSel.message}` }, 500);
        for (const f of data ?? [])
          if (!excluidas.has(f.id)) pendientes.push({ ...f, bolsa: "anuladas" } as Pendiente);
      }
      if (bolsa !== "anuladas") {
        let q = admin.from("sales_invoices").select(cols)
          .or(PENDIENTE_DE_ENVIO)
          .not("estado", "in", '("NULA","DTE INVALIDADO EN MH")')
          .order("fecha", { ascending: true }).limit(MAX_POR_CORRIDA);
        if (soloCcf) q = q.eq("tipo_documento", "CCF").lt("created_at", graciaCcf);
        if (corte) q = q.or(filtroAntesDelCorte(corte));
        if (alcance === "sucursal") q = q.eq("branch_id", Number(branch_id));
        else if (filtroPausa) q = q.not("branch_id", "in", filtroPausa);
        // Un filtro que PostgREST no entiende devuelve error y `data` vacío:
        // sin mirar el error, eso se lee «no hay nada pendiente» y no se manda.
        const { data, error: eSel } = await q;
        if (eSel) return json({ ok: false, error: `No se pudo leer lo pendiente: ${eSel.message}` }, 500);
        for (const f of data ?? [])
          if (!excluidas.has(f.id)) pendientes.push({ ...f, bolsa: "sin_sello" } as Pendiente);
      }
    }

    // ── El reintento de cada 10 minutos no repite un rechazo que ya conoce ───
    // Si Hacienda se quejó de un dato del cliente y ese dato sigue igual, espera
    // a que cambie. SÓLO este reintento: la corrida de la noche y los botones
    // mandan como siempre, y la segunda vuelta acaba de corregir el dato.
    let enEspera = 0;
    if (soloCcf && esCron && alcance !== "una" && !segundaVuelta) {
      for (const f of [...pendientes]) {
        // Una por factura y con `limit(1)`: con `.in()` una sola factura muy
        // reintentada llena las 1000 filas y tapa a las demás. Sin `codigo_msg`
        // no hubo respuesta de Hacienda, y eso no dice nada del dato.
        const [ult, fac] = await Promise.all([
          admin.from("dte_mh_intentos").select("observaciones, descripcion_msg, created_at")
            .eq("invoice_id", f.id).eq("bolsa", "sin_sello").not("codigo_msg", "is", null)
            .order("created_at", { ascending: false }).limit(1).maybeSingle(),
          admin.from("sales_invoices").select("updated_at, customers(updated_at)").eq("id", f.id).maybeSingle(),
        ]);
        if (ult.error || fac.error) {
          // Sin poder leerlo se manda, como antes.
          console.error(`espera de datos (factura ${f.id}):`, ult.error?.message ?? fac.error?.message);
          continue;
        }
        const cli = fac.data?.customers as unknown as { updated_at: string } | null;
        if (esperaDatosDelCliente(ult.data, cli?.updated_at, fac.data?.updated_at)) {
          pendientes.splice(pendientes.indexOf(f), 1);
          enEspera++;
        }
      }
    }

    // Cuántas hay DE VERDAD, más allá de las que entran en esta corrida. Sin
    // esto, un tope de 60 sobre un atraso de 300 reporta "60 revisadas" y se
    // lee como "ya está todo": el mismo defecto que el `.limit(500)` del
    // widget, que mostraba 500 de 4,000 como si fueran todas.
    const filtroExcluidas = filtroDeExcluidas(excluidas.keys());
    const contar = async (bolsaCount: "anuladas" | "sin_sello") => {
      let q = admin.from("sales_invoices").select("id", { count: "exact", head: true });
      q = bolsaCount === "anuladas"
        // Mismo filtro que la selección: contar las que no se pueden invalidar
        // haría que `restantes` no llegue nunca a cero y el barrido pareciera
        // atrasado para siempre.
        ? q.eq("estado", "NULA").like("recibido_mh", SELLO_MH_LIKE)
        // El conteo usa EXACTAMENTE el mismo filtro que la selección. Si
        // divergen, `restantes` miente y el barrido parece atrasado —o al
        // día— sin serlo.
        : q.or(PENDIENTE_DE_ENVIO).not("estado", "in", '("NULA","DTE INVALIDADO EN MH")');
      // Las que se decidió no mandar tampoco se eligen: no están pendientes.
      if (filtroExcluidas) q = q.not("id", "in", filtroExcluidas);
      if (bolsaCount === "sin_sello" && soloCcf) q = q.eq("tipo_documento", "CCF").lt("created_at", graciaCcf);
      if (bolsaCount === "sin_sello" && corte) q = q.or(filtroAntesDelCorte(corte));
      if (alcance === "sucursal") q = q.eq("branch_id", Number(branch_id));
      else if (filtroPausa) q = q.not("branch_id", "in", filtroPausa);
      const { count, error: eCnt } = await q;
      if (eCnt) throw new Error(`No se pudo contar lo pendiente: ${eCnt.message}`);
      return count ?? 0;
    };

    // Las anuladas que nunca llegaron a Hacienda. No entran al barrido, pero se
    // informan: un documento que se deja de intentar en silencio es
    // indistinguible de uno que se resolvió.
    const contarSinTramite = async () => {
      let q = admin.from("sales_invoices")
        .select("id", { count: "exact", head: true })
        .eq("estado", "NULA")
        // `.not("recibido_mh","like",…)` NO alcanza: con la columna en NULL la
        // comparación da NULL, no true, y las filas no se cuentan. Las 8 reales
        // están todas en NULL, así que el contador daba 0 y las dejaba
        // invisibles — el mismo hueco que el `accionable` sin coalesce.
        .or(`recibido_mh.is.null,recibido_mh.not.like.${SELLO_MH_LIKE}`);
      if (alcance === "sucursal") q = q.eq("branch_id", Number(branch_id));
      else if (filtroPausa) q = q.not("branch_id", "in", filtroPausa);
      const { count, error: eCnt } = await q;
      if (eCnt) throw new Error(`No se pudo contar lo pendiente: ${eCnt.message}`);
      return count ?? 0;
    };
    const anuladasSinTramite = alcance === "una" ? 0 : await contarSinTramite();
    const totalPendiente = alcance === "una"
      ? pendientes.length
      : (bolsa === "sin_sello" ? 0 : await contar("anuladas"))
        + (bolsa === "anuladas" ? 0 : await contar("sin_sello"));

    // El registro de la corrida. Una sola forma para los dos finales —con y sin
    // pendientes—: escritos por separado, el día que se agregue un dato al
    // resumen lo tendría uno solo de los dos.
    const registrarCorrida = async (resumen: Record<string, unknown>, severity: string) => {
      const { error: auditErr } = await admin.from("audit_logs").insert({
        action:    "DTE_REGULARIZADO",
        // `ccf` y no `todas` para el reintento de cada 10 minutos: el
        // vigilante de la mañana busca la corrida nocturna por `todas`.
        target_id: alcance === "una" ? String(invoice_id) : soloCcf ? "ccf" : alcance,
        user_id:   actorId,
        user_name: actorNombre,
        // El barrido de las 22:30 no lo dispara una persona: es del sistema, y
        // decir lo contrario ensuciaría la bitácora.
        source:    esCron ? "SYSTEM" : "ADMIN_PANEL",
        severity,
        branch_id: alcance === "sucursal" ? Number(branch_id) : null,
        details: {
          alcance, por: actorNombre,
          ...(soloCcf ? { modo: "reintento_ccf" } : {}),
          total_pendiente: totalPendiente,
          // Anuladas que Hacienda nunca recibió: no hay nada que invalidar y no
          // se intentan. Se anotan para que no desaparezcan del radar.
          anuladas_sin_tramite: anuladasSinTramite,
          excluidas: excluidas.size,
          // CCF que esperan que alguien corrija los datos del cliente.
          en_espera_de_datos: enEspera,
          // Salas en pausa: sus facturas no se miraron ni se cuentan en
          // `total_pendiente`. Se anota para que la pausa no se olvide puesta.
          sucursales_en_pausa: [...pausadas.keys()],
          ...resumen,
        },
      });
      if (auditErr) console.error("audit_logs:", auditErr.message);
    };

    if (!pendientes.length) {
      // ── Una noche sin nada pendiente TAMBIÉN deja rastro (2026-08-20) ────
      // Antes esto salía sin escribir en la bitácora, y el rastro es
      // justamente lo que el vigilante de las 8:00 usa para saber si el
      // barrido corrió: sin fila, `alertar_barrido_dte` avisa «no corrió
      // anoche». Pasó esta madrugada — el cron salió a las 22:30 en punto
      // (`cron.job_run_details`, job 206, succeeded), no había una sola
      // factura sin sello ni anulada por invalidar, y la alarma llegó igual.
      //
      // Una alarma que se dispara sin que pase nada es peor que no tenerla:
      // enseña a ignorarla, y el día que el barrido falle de verdad va a
      // parecer una más. «No hubo nada que hacer» y «no corrió» son cosas
      // distintas y ahora se distinguen en la bitácora.
      const sinNadaQueHacer = {
        revisadas: 0, resueltas: 0, fallidas: 0, con_observaciones: 0,
        restantes: totalPendiente,
        cortada_por_tiempo: false, segunda_vuelta: false,
        fichas_corregidas: 0, segunda_vuelta_motivo: null,
        detalle: [],
      };
      // El reintento de CCF corre 90 veces al día y casi siempre sin nada:
      // anotar cada vuelta vacía enterraría la bitácora. La noche sí se anota,
      // porque su vigilante necesita la fila.
      if (!soloCcf) await registrarCorrida(sinNadaQueHacer, "INFO");
      return json({ ok: true, total_pendiente: totalPendiente,
                    anuladas_sin_tramite: anuladasSinTramite,
                    excluidas: excluidas.size, en_espera_de_datos: enEspera, ...sinNadaQueHacer });
    }

    // Responsable de las invalidaciones: el mismo siempre, definido por la
    // empresa. No es quien aprieta el botón — es quien responde legalmente.
    const respRaw = Deno.env.get("DTE_RESPONSABLE_ANULACION");
    const respCfg = respRaw ? JSON.parse(respRaw) as { nombre?: string; dui?: string } : null;
    const respDui = formatearDui(respCfg?.dui ?? "");

    const cookie = await login();
    const detalle: unknown[] = [];
    const aResincronizar = new Set<string>();   // `branch_id|fecha`
    let resueltas = 0, fallidas = 0, conObservaciones = 0;
    // Las que Hacienda ya tenía: se completan con el sello después de releer.
    const yaLasTenia: { invoice_id: number; ok: boolean; omitida: string; sello?: string; aviso?: string }[] = [];

    const arranque = Date.now();
    // El presupuesto también mira la edad del WORKER: el reloj de 400 s corre
    // desde que arrancó, no desde este pedido. Ver `_shared/relojDelWorker.ts`.
    const PRESUPUESTO = presupuestoDelWorker(arranque, PRESUPUESTO_MS, 100_000).ms;
    let cortadaPorTiempo = false;
    let procesadas = 0;

    for (const f of pendientes) {
      // Se corta ANTES de empezar otro documento, no en el medio: un envío a
      // Hacienda no se puede dejar por la mitad.
      if (Date.now() - arranque > PRESUPUESTO) { cortadaPorTiempo = true; break; }

      const base = {
        invoice_id: f.id, erp_invoice_id: f.erp_invoice_id,
        correlativo: f.correlativo, branch_id: f.branch_id, bolsa: f.bolsa,
      };
      let envio: number | null = null;
      try {
        // La lista se armó hace un rato y el re-sync horario pudo haber
        // resuelto ésta en el medio. Volver a mirar cuesta una lectura y evita
        // mandarle a Hacienda un documento que ya entró.
        const { data: ahora, error: errAhora } = await admin.from("sales_invoices")
          .select("estado, recibido_mh").eq("id", f.id).maybeSingle();
        // Sin esto una anulada se daba por «ya resuelta» y no se enviaba.
        if (errAhora) throw errAhora;
        // `!!ahora?.recibido_mh` daba por resuelta a cualquier cadena no vacía,
        // y `'undefined'` es una de ellas: el mismo defecto que el filtro de
        // arriba, un nivel más adentro. Corregir sólo la consulta habría hecho
        // que la factura entrara a la cola y se omitiera igual — con el
        // agravante de que ahora sí aparecía en el detalle, diciendo «ya estaba
        // resuelta» sobre una que nunca se envió.
        const yaResuelta = f.bolsa === "anuladas"
          ? ahora?.estado !== "NULA"
          : tieneSello(ahora?.recibido_mh);
        if (yaResuelta) { detalle.push({ ...base, ok: true, omitida: "ya estaba resuelta" }); continue; }

        if (f.bolsa === "anuladas" && (!respCfg?.nombre || !respDui))
          throw new Error("No está configurado el responsable de anulaciones ante el MH.");

        const mh = await enviarDteAlMH(cookie, String(f.erp_invoice_id), f.tipo_documento, {
          anula: f.bolsa === "anuladas",
          nombreResp: respCfg?.nombre,
          duiResp: respDui ?? undefined,
          antesDeEnviar: async (d) => { envio = await anotarEnvio(admin, f, d); },
        });
        await cerrarEnvio(admin, envio, { sello: mh.sello, codigo_msg: mh.codigo });
        await registrarIntento(admin, f, {
          ok: true, sello: mh.sello, codigo_msg: mh.codigo,
          descripcion_msg: mh.descripcion, observaciones: mh.observaciones,
          fh_procesamiento: mh.fh,
        });
        resueltas++;
        // Hacienda acepta con observaciones ("RECIBIDO CON OBSERVACIONES", visto
        // en la 344391 el 2026-08-06): hay sello, o sea que entró, pero el MH
        // tiene algo que decir. Tragárselas convertiría una advertencia real en
        // un éxito liso — se guardan y suben la severidad del registro.
        detalle.push({
          ...base, ok: true, sello: mh.sello, respuesta: mh.descripcion,
          ...(mh.observaciones.length ? { observaciones: mh.observaciones } : {}),
        });
        if (mh.observaciones.length) conObservaciones++;
        aResincronizar.add(`${f.branch_id}|${f.fecha}`);
        procesadas++;
        await new Promise(r => setTimeout(r, PAUSA_ENTRE_ENVIOS_MS));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // Hacienda ya la tiene y sólo falta su sello: se relee esa fecha y no se
        // anota como rechazo.
        if (f.bolsa === "sin_sello" && yaLaTieneElMH(msg)) {
          const fila = { ...base, ok: true, omitida: "el MH ya la tenía" };
          detalle.push(fila);
          yaLasTenia.push(fila);
          aResincronizar.add(`${f.branch_id}|${f.fecha}`);
          resueltas++;
          procesadas++;
          continue;
        }
        fallidas++;
        // Un rechazo DE Hacienda trae sus observaciones enteras; un fallo ANTES
        // de Hacienda (el ERP no armó el documento, la sesión se cayó) no tiene
        // ninguna. La bandeja los separa por eso, así que no se mezclan acá.
        const r = e instanceof RechazoMH ? e : null;
        // Sin respuesta de Hacienda el envío queda ABIERTO: es el que hay que
        // preguntarle por su código.
        if (r) await cerrarEnvio(admin, envio, { codigo_msg: r.codigo });
        await registrarIntento(admin, f, {
          ok: false, error: msg,
          observaciones: r?.observaciones ?? [],
          descripcion_msg: r?.descripcion ?? null,
          codigo_msg: r?.codigo ?? null,
          fh_procesamiento: r?.fh ?? null,
        });
        detalle.push({ ...base, ok: false, error: msg,
                       ...(r?.observaciones.length ? { observaciones: r.observaciones } : {}) });
      }
    }

    // Queda registrado SIEMPRE, incluso cuando no se resolvió nada: un barrido
    // que no dejó rastro es indistinguible de uno que no corrió.
    // ── Que el portal se entere YA ───────────────────────────────────
    // El sello lo pone Hacienda y llega por el sync, NUNCA lo escribe el
    // portal (CLAUDE.md: "el tipo de la columna manda" — ahí está la historia
    // del `recibido_mh = true` que pisaba el sello fiscal).
    //
    // `dte-resync-mes-hora` ya relee un mes cada hora, así que esto NO es lo
    // que evita que se pierda: es lo que evita esperar hasta una hora. Importa
    // por el botón —quien lo aprieta tiene que ver el resultado, no un "volvé
    // más tarde"— y porque sin él una corrida podría reintentar una factura
    // que ya se arregló hace diez minutos.
    //
    // Se le pide al sync que relea ESA fecha y ESA sucursal. El valor sigue
    // viniendo de donde tiene que venir.
    const secreto = secretoDeCircuito("sync");
    for (const clave of aResincronizar) {
      const [suc, fecha] = clave.split("|");
      try {
        await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/sync-dte-sales`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${secreto}` },
          body: JSON.stringify({ fini: fecha, ffin: fecha, branchId: Number(suc), skipDte: false }),
          signal: AbortSignal.timeout(120_000),
        });
      } catch (e) {
        console.error(`resync ${clave}:`, e instanceof Error ? e.message : String(e));
      }
    }

    // ¿Llegó el sello de las que Hacienda ya tenía? Se mira la fila, no se
    // supone: si todavía no está, no cuenta como resuelta y se dice.
    let sinSelloAun = 0;
    for (const d of yaLasTenia) {
      const { data, error } = await admin.from("sales_invoices")
        .select("recibido_mh").eq("id", d.invoice_id).maybeSingle();
      if (error) console.error(`sello de la factura ${d.invoice_id}:`, error.message);
      if (tieneSello(data?.recibido_mh)) { d.sello = data!.recibido_mh as string; continue; }
      d.aviso = "El MH ya la tiene, pero su sello todavía no llegó al portal.";
      sinSelloAun++;
      resueltas--;
    }

    // ── La segunda vuelta: corregir y REENVIAR la misma noche ─────────────
    // Antes el ciclo tardaba un día: se enviaba a las 22:30, el rechazo
    // quedaba anotado, la corrida de fichas del día SIGUIENTE lo corregía a
    // las 21:30 y recién a las 22:30 se reintentaba. Una factura rechazada
    // pasaba 24 horas sin sello por un dato que se arregla solo.
    //
    // Ahora, si hay algo que la corrección PUEDA escribir, se llama a la
    // corrida de fichas en alcance «rechazos» y se vuelve a enviar, todo
    // dentro de la misma noche.
    //
    // ── Y también cuando lo aprieta una persona (2026-08-16) ──────────────
    // Estaba condicionado a `esCron`, así que «Solventar» —una factura o
    // todas— mandaba el documento tal cual y devolvía el rechazo. Quien lo
    // apretaba veía «no se pudo» sobre algo que el barrido de esa misma noche
    // iba a arreglar solo. El ciclo es el mismo para los dos: detectar qué se
    // puede corregir, corregirlo, reenviar.
    //
    // Con una diferencia que importa: **la corrección se acota al cliente de
    // esa factura** cuando el alcance es «una». Sin eso, apretar un botón en
    // una fila escribía hasta 120 fichas de otros clientes.
    //
    // `segundaVuelta` es el freno de recursión: la llamada de vuelta lo trae
    // en true y ahí el bloque no se ejecuta. Sin eso, un rechazo que la
    // corrección no arregla haría rebotar las dos funciones sin fin.
    //
    // ── Dos condiciones, y las dos se aprendieron de una noche vacía ──────
    // El 2026-08-16 la segunda vuelta corrió y no cambió nada: los 4 rechazos
    // eran 3 de contribuyentes —a los que el circuito NO les escribe la ficha,
    // decisión del 2026-08-09— y uno de teléfono, campo que entonces no tenía
    // regla. El disparador miraba `accionable`, que dice «Hacienda se queja de
    // un dato del receptor», NO «esto se puede corregir solo».
    //
    //   1. Antes de correr: preguntar por lo que el corrector puede ESCRIBIR.
    //      `fichas_para_corregir_dte()` ya lo sabe y es la misma lista que usa
    //      la corrida — preguntarle a ella en vez de rehacer el filtro acá es
    //      lo que evita que las dos se desincronicen otra vez.
    //   2. Después de corregir: reenviar sólo si la corrección ESCRIBIÓ algo.
    //      Mandarle a Hacienda el mismo documento sin cambiarle un dato es
    //      pedirle el mismo rechazo, y encima ensucia el historial de intentos.
    let segundaVueltaHecha = false;
    let segundaVueltaMotivo: string | null = null;
    let corregidas = 0;
    if (!segundaVuelta && fallidas > 0) {
      // El cliente al que hay que mirarle la ficha cuando esto es UNA factura.
      // `pendientes[0]` es esa factura: con alcance 'una' la lista tiene una.
      let clienteDeLaFactura: number | null = null;
      if (alcance === "una") {
        const { data: inv, error: errInv } = await admin.from("sales_invoices")
          .select("customer_id").eq("id", pendientes[0].id).maybeSingle();
        if (errInv) console.error("[regularizar-dte] cliente de la factura:", errInv.message);
        clienteDeLaFactura = inv?.customer_id ?? null;
      }

      const { data: candidatos, error: eCand } = await admin.rpc("fichas_para_corregir_dte");
      if (eCand) console.error("fichas_para_corregir_dte:", eCand.message);
      const corregibles = (candidatos ?? []).filter(
        (c: { origen: string; alcance_escritura: string; ya_corregido: boolean; customer_id: number }) =>
          c.origen === "rechazo" && c.alcance_escritura !== "ninguno" && !c.ya_corregido
          && (clienteDeLaFactura === null || c.customer_id === clienteDeLaFactura),
      ).length;

      // Margen para las DOS llamadas encadenadas, no el resto del presupuesto:
      // arrancar la cadena sin tiempo de terminarla deja la corrección hecha
      // y el reenvío sin hacer, que es el peor de los dos mundos.
      const MARGEN_SEGUNDA_VUELTA_MS = 60_000;
      const hayTiempo = Date.now() - arranque < PRESUPUESTO - MARGEN_SEGUNDA_VUELTA_MS;

      // La cadena: corregir las fichas rechazadas y, si algo cambió, reenviar.
      // Devuelve lo que pasó en vez de escribir variables de afuera, porque
      // también corre en segundo plano, cuando la respuesta ya salió.
      const cadena = async () => {
        const cab = { "Content-Type": "application/json", Authorization: `Bearer ${secreto}` };
        const rFichas = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/sincronizar-fichas-clientes`, {
          method: "POST", headers: cab,
          body: JSON.stringify({
            alcance: "rechazos",
            ...(clienteDeLaFactura ? { customer_id: clienteDeLaFactura } : {}),
          }),
          signal: AbortSignal.timeout(120_000),
        });
        const f = await rFichas.json().catch(() => ({}));
        // Todo lo que cambia lo que el sistema le va a mandar a Hacienda. Una
        // fusión cuenta: reapunta la factura a OTRA ficha, así que el receptor
        // del documento deja de ser el mismo.
        const n = (f?.distrito_escrito ?? 0) + (f?.ubicacion_por_defecto ?? 0)
                + (f?.dui_borrado ?? 0) + (f?.telefono_puesto ?? 0) + (f?.fusionadas ?? 0);
        if (!n) return { corregidas: 0, motivo: "la corrección de datos de clientes no cambió nada", r2: null };
        // El reenvío conserva el alcance del llamador: apretar el botón de
        // UNA factura no puede terminar mandando las de toda la empresa.
        const rEnvio = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/regularizar-dte`, {
          method: "POST", headers: cab,
          body: JSON.stringify({ alcance, invoice_id, branch_id, bolsa,
                                 ...(soloCcf ? { tipo: "CCF" } : {}), segundaVuelta: true }),
          signal: AbortSignal.timeout(120_000),
        });
        const r2 = await rEnvio.json().catch(() => ({}));
        return { corregidas: n, motivo: null, r2 };
      };

      if (!corregibles) segundaVueltaMotivo = "ningún rechazo se corrige solo";
      else if (!hayTiempo && esCron && alcance !== "una") {
        // ── Sin tiempo en la respuesta: la cadena sigue en segundo plano ──
        //
        // Medido el 2026-10-19: 23 pendientes + 11 anuladas comieron más de
        // 50 s, la vuelta se saltó con «sin tiempo en esta corrida», y dos COF
        // de Salud 4 rechazados por el distrito quedaron para la noche
        // siguiente. El motivo quedaba anotado, pero nadie lo leía como «hay
        // dos documentos trabados».
        //
        // Al cron no lo espera nadie, así que la respuesta no tiene por qué
        // esperar a la cadena: `waitUntil` la deja correr después. El techo es
        // el reloj de pared del worker (400 s en Pro): ≤110 s de la ida más
        // ≤120 s por cada llamada encadenada entran. Al botón de UNA factura sí
        // lo espera una persona, y ése nunca se queda sin tiempo.
        //
        // En segundo plano no hay respuesta que lo cuente: el reenvío anota su
        // propia corrida, y lo que no llega a reenviar se anota acá.
        segundaVueltaMotivo = "en segundo plano";
        // @ts-ignore — EdgeRuntime es global del runtime de Supabase
        EdgeRuntime.waitUntil((async () => {
          let resumen: Record<string, unknown>;
          try {
            const c = await cadena();
            resumen = { fichas_corregidas: c.corregidas, segunda_vuelta: !!c.r2,
                        motivo: c.motivo, resueltas: c.r2?.resueltas ?? null,
                        fallidas: c.r2?.fallidas ?? null };
          } catch (e) {
            resumen = { segunda_vuelta: false, motivo: "falló la cadena",
                        error: e instanceof Error ? e.message : String(e) };
          }
          const { error } = await admin.from("audit_logs").insert({
            action: "DTE_SEGUNDA_VUELTA", target_id: soloCcf ? "ccf" : alcance, user_id: null,
            user_name: "Barrido automático", source: "SYSTEM",
            severity: resumen.segunda_vuelta && !resumen.fallidas ? "INFO" : "WARNING",
            details: resumen,
          });
          if (error) console.error("segunda vuelta en segundo plano (registro):", error.message);
        })());
      }
      else if (!hayTiempo) segundaVueltaMotivo = "sin tiempo en esta corrida";
      else {
        try {
          const c = await cadena();
          corregidas = c.corregidas;
          if (!c.r2) {
            segundaVueltaMotivo = c.motivo;
          } else {
            const r2 = c.r2;
            segundaVueltaHecha = true;
            // ── El número que se informa es el FINAL, no el de la ida ──────
            // Sin esto, «Solventar» decía «1 no se pudo» sobre una factura que
            // el reenvío acababa de meter con sello. Las que fallaron y se
            // reintentaron ya están contadas en la vuelta 2: `fallidas` se
            // REEMPLAZA, no se suma.
            if (r2?.ok) {
              resueltas += r2.resueltas ?? 0;
              procesadas += r2.revisadas ?? 0;
              conObservaciones += r2.con_observaciones ?? 0;
              fallidas = r2.fallidas ?? 0;
            }
          }
        } catch (e) {
          segundaVueltaMotivo = "falló la cadena";
          console.error("segunda vuelta:", e instanceof Error ? e.message : String(e));
        }
      }
    }

    // Un fallo es WARNING, no INFO — si no, se pierde entre las corridas que
    // salieron bien.
    await registrarCorrida({
      revisadas: procesadas, resueltas, fallidas,
      con_observaciones: conObservaciones,
      restantes: Math.max(0, totalPendiente - resueltas),
      ya_las_tenia: yaLasTenia.length, sin_sello_aun: sinSelloAun,
      cortada_por_tiempo: cortadaPorTiempo,
      segunda_vuelta: segundaVueltaHecha,
      // Cuántas fichas se tocaron para lograrlo. Es lo que separa «entró» de
      // «entró porque le arreglamos el dato», y quien aprieta el botón lo ve.
      fichas_corregidas: corregidas,
      // Por qué NO se hizo. Sin esto, una noche sin segunda vuelta se lee
      // igual que una noche en la que no hacía falta — y son cosas distintas.
      segunda_vuelta_motivo: segundaVueltaMotivo,
      detalle,
    }, (fallidas > 0 || conObservaciones > 0 || sinSelloAun > 0 || cortadaPorTiempo) ? "WARNING" : "INFO");

    return json({
      ok: true,
      revisadas: procesadas, resueltas, fallidas,
      con_observaciones: conObservaciones,
      // Lo que había y lo que queda. Un tope que no se anuncia se lee como
      // "ya está todo".
      total_pendiente: totalPendiente,
      restantes: Math.max(0, totalPendiente - resueltas),
      anuladas_sin_tramite: anuladasSinTramite,
      excluidas: excluidas.size,
      en_espera_de_datos: enEspera,
      ya_las_tenia: yaLasTenia.length, sin_sello_aun: sinSelloAun,
      cortada_por_tiempo: cortadaPorTiempo,
      segunda_vuelta: segundaVueltaHecha,
      // Cuántas fichas se tocaron para lograrlo. Es lo que separa «entró» de
      // «entró porque le arreglamos el dato», y quien aprieta el botón lo ve.
      fichas_corregidas: corregidas,
      segunda_vuelta_motivo: segundaVueltaMotivo,
      detalle,
    });

  } catch (e) {
    return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
