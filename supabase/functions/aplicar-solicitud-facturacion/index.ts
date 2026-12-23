import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders, requireActiveEmployeeUser, secretoDeCircuito } from "../_shared/security.ts";
import { avisoDeQueYaLaTiene } from "../_shared/reintentoDte.ts";
import {
  BASE, ANULAR, login, pedir, leerRespuesta, formatearDui, estaAnulada, enviarDteAlMH,
  RechazoMH, leerFicha,
} from "../_shared/erp-dte.ts";
import { creditosDeLaSala, borrarCreditoDelOrigen } from "../_shared/creditos.ts";
import { esDeMesCerrado } from "../_shared/mesCerrado.ts";
import { conReporte } from "../_shared/errores.ts";

// Aplica en el ERP la solicitud que el supervisor acaba de aprobar.
//
// Hasta ahora aprobar una solicitud de facturación no hacía NADA fuera del
// portal: `_runFinalApproval` marcaba APPROVED, notificaba y terminaba. Alguien
// tenía que ir al ERP a repetir el cambio a mano, y nada garantizaba que lo
// hiciera ni que lo hiciera igual.
//
// ── Por qué acá y no en el navegador ───────────────────────────────────────
// El ERP se maneja con usuario/contraseña y cookie de sesión PHP. Esas
// credenciales viven en un secreto de Supabase y no pueden viajar al
// navegador — quien tiene la sesión del ERP puede anular cualquier factura de
// cualquier sucursal, no solo la de su solicitud.
//
// ── El orden importa: primero el ERP, después APPROVED ─────────────────────
// Si se marcara APPROVED antes y el ERP fallara, quedaría una solicitud que
// dice "aplicada" sobre una factura intacta — y nadie volvería a mirarla. Acá
// el ERP manda: si no entra, la solicitud sigue PENDING y el supervisor ve el
// error. APPROVED significa siempre "ya está hecho en el ERP".
//
// ── Lo que no se puede olvidar del ERP (ver push-cliente-erp) ──────────────
//  1. Contesta HTTP 200 con {"typeinfo":"Error"} cuando rechaza. Un rechazo
//     silencioso se ve igual que un éxito si no se lee el cuerpo.
//  2. `cambiar_cod` y `cambiar` devuelven el MISMO texto ("Numero
//     actualizado"), así que el mensaje no distingue qué se cambió. Por eso el
//     resultado NO se da por bueno hasta releer la ficha y comparar.
//  3. Se cae solo a veces y el mismo payload entra al reintentarlo.
//
// ── El id que va al ERP no es el id del portal ─────────────────────────────
// `metadata.invoice_id` es `sales_invoices.id` (ej. 6661083). El ERP espera su
// propio id (`erp_invoice_id`, ej. 345608). Mandar el del portal apuntaría a
// OTRA factura existente, no daría error. La traducción es obligatoria.

const REIMPRIMIR = `${BASE}/reimprimir_factura.php`;
const SESION     = `${BASE}/cambio_sesion.php`;

// El sello de recepción de Hacienda son exactamente 40 caracteres. La columna es
// `text` y llegó a guardar la cadena "undefined", así que `!!valor` da por buena
// cualquier basura — mismo criterio que `selloValido` en sync-dte-sales.
const selloValido = (v: unknown) => typeof v === "string" && v.length === 40;

/* No se puede invalidar ante Hacienda un documento que Hacienda nunca recibió, y
   el sistema lo dice de dos maneras: no entrega el token de la pantalla de
   anulación, o rechaza el armado con "Esta factura no ha sido validada por MH no
   se puede validar la anulacion".

   Ninguna de las dos es una falla: son la respuesta correcta para una venta que
   se anuló antes de transmitirse. Un rechazo de Hacienda SÍ es una falla —ahí
   contestó y dijo que no—, así que `RechazoMH` queda afuera a propósito. */
const esFaltaDeTramite = (e: unknown) => {
  if (e instanceof RechazoMH) return false;
  const m = (e instanceof Error ? e.message : String(e))
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return m.includes("no entrego el token")
      || m.includes("no ha sido validada")
      || m.includes("no se puede validar la anulacion");
};

const TIPOS_SOPORTADOS = new Set([
  "PAYMENT_CHANGE_REQUEST",
  "VENDOR_CHANGE_REQUEST",
  "CLIENT_CHANGE_REQUEST",
  "ANNULMENT_REQUEST",
]);

// El `credito` del ERP es un índice, no el nombre. Leído del <select> de
// reimprimir_factura.php el 2026-08-05.
const PAGO_A_ERP: Record<string, string> = {
  efectivo: "0", credito: "1", tarjeta: "2",
  cheque: "3", bitcoin: "4", transferencia: "5",
};
const ERP_A_PAGO: Record<string, string> = Object.fromEntries(
  Object.entries(PAGO_A_ERP).map(([k, v]) => [v, k]),
);

/** El día de El Salvador (UTC−6, sin horario de verano). */
const hoySV = () => new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString().slice(0, 10);

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };

/**
 * Vuelve a leer del origen la sala y el DÍA de la venta recién cambiada
 * (2026-11-06). El sync de cada minuto sólo mira HOY y la resincronización del
 * mes corre a los :07 de cada hora, así que una venta de ayer anulada a las
 * 10:53 seguía «FINALIZADA» en Ventas hasta las 11:07. Una sala y un día son
 * unos segundos de trabajo, contra el mes entero de la pasada horaria.
 *
 * Va en `waitUntil`: la aprobación ya está hecha y escrita, y la respuesta no
 * espera a esto. Si falla no pasa nada que la pasada de la hora no arregle —
 * por eso sólo se anota, no se avisa.
 */
function refrescarVentaDelDia(branchId: number | null, fecha: unknown): void {
  const dia = String(fecha ?? "").slice(0, 10);
  const secreto = secretoDeCircuito("sync");
  if (!branchId || !/^\d{4}-\d{2}-\d{2}$/.test(dia) || !secreto) return;
  EdgeRuntime.waitUntil(
    fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/sync-dte-sales`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secreto}` },
      body: JSON.stringify({ fini: dia, ffin: dia, branchId: Number(branchId) }),
      signal: AbortSignal.timeout(60_000),
    })
      .then(async (r) => { if (!r.ok) console.error(`refrescando ${branchId}/${dia}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`); })
      .catch((e) => console.error(`refrescando ${branchId}/${dia}:`, e)),
  );
}

const MOV_URL    = `${BASE}/admin_movimiento_caja_dt.php`;
const BORRAR_MOV = `${BASE}/borrar_movimiento_caja.php`;

/**
 * Busca en la caja de HOY de la sala abierta en la sesión la salida
 * «ANULACIÓN DE FACTURA <correlativo>» y la borra (ver el paso 1c).
 *
 * Se relee para confirmarlo: el «Success» del origen no prueba que haya borrado
 * — `quitarAbonoDelOrigen` contestó que sí durante semanas sin borrar nada.
 * Columnas del listado: id, concepto, fecha, monto, tipo (las mismas que lee
 * `sync-cortes-caja`).
 */
async function quitarSalidaDeAnulacion(
  cookie: string, correlativo: string,
): Promise<{ erp_id: number | null; monto: number | null; borrada: boolean }> {
  const texto = (s: unknown) => String(s ?? "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ").trim();
  const dia = hoySV();
  const buscar = async () => {
    const j = JSON.parse(await pedir(cookie,
      `${MOV_URL}?fechai=${dia}&fechaf=${dia}&draw=1&start=0&length=1000`));
    const filas = (Array.isArray(j?.data) ? j.data : []) as unknown[][];
    return filas.find((f) => {
      const c = texto(f[1]).toUpperCase();
      return /ANULACI/.test(c) && c.includes(correlativo.toUpperCase())
        && texto(f[4]).toUpperCase() === "SALIDA";
    }) ?? null;
  };
  let erp_id: number | null = null, monto: number | null = null;
  if (!correlativo) return { erp_id, monto, borrada: false };
  try {
    // El origen la escribe al anular; se le da un respiro por si tarda.
    let fila: unknown[] | null = null;
    for (let i = 0; i < 3 && !fila; i++) {
      if (i) await new Promise((r) => setTimeout(r, 1500));
      fila = await buscar();
    }
    if (!fila) return { erp_id, monto, borrada: false };
    erp_id = Number(fila[0]) || null;
    monto = Number(String(fila[3] ?? "").replace(/[^0-9.]/g, "")) || null;
    if (!erp_id) return { erp_id, monto, borrada: false };
    await pedir(cookie, BORRAR_MOV, new URLSearchParams({
      process: "eliminar", id_movimiento: String(erp_id),
    }), { reintentos: 1 });
    const sigue = await buscar();
    return { erp_id, monto, borrada: !sigue };
  } catch (e) {
    console.error(`quitando la salida de la anulación ${correlativo}:`, e);
    return { erp_id, monto, borrada: false };
  }
}

Deno.serve(conReporte("aplicar-solicitud-facturacion", async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

  const admin = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
  );

  // El arriendo tomado, para poder soltarlo pase lo que pase. Vive afuera del
  // `try` porque el `finally` tiene que verlo.
  let reclamadaId: string | null = null;

  try {
    // `approver_note` es contenido, no identidad: se acepta del cliente. Quién
    // aprueba sale del JWT y no se recibe nunca por parámetro.
    const cuerpoPedido = await req.json().catch(() => ({}));
    const { request_id } = cuerpoPedido;
    let approver_note: unknown = cuerpoPedido.approver_note;
    // Sin autorización (2026-12-10): la anulación de consumidor final de 3 días
    // o menos y el cambio de pago con comprobante los aplica quien los pide. El
    // juez es `solicitud_se_aplica_sola`, el mismo que preguntó el navegador.
    const sinAutorizacion = cuerpoPedido.sin_autorizacion === true;
    if (!request_id) return json({ ok: false, error: "Falta request_id." }, 400);

    // ── Quién llama. Nunca del payload: del JWT. ──────────────────────────
    const aprobador = await requireActiveEmployeeUser(req, admin);
    if (!aprobador) return json({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);

    // ── Y si puede decidir ESTA familia. El cliente no opina sobre esto. ──
    //
    // `puede_aprobar_modulo` es la MISMA regla que aplica la policy: el cargo,
    // el secundario, y la delegación por ausencia del titular. Se llama en vez
    // de rearmarla acá porque una copia de una regla de permisos es una copia
    // que se queda vieja — y la que se queda vieja es siempre la que abre de
    // más.
    //
    // Y el módulo es `requests_facturacion`, no `requests`: desde v2.576.0
    // aprobar se reparte por familia, y pedir el permiso viejo dejaría entrar a
    // quien la base va a rechazar dos líneas después.
    if (!sinAutorizacion) {
      const { data: puedeDecidir, error: permErr } = await admin
        .rpc("puede_aprobar_modulo", {
          p_employee_id: aprobador.id,
          p_module_key: "requests_facturacion",
        });
      if (permErr) throw permErr;   // un error acá NO es un «no puede»
      if (!puedeDecidir)
        return json({
          ok: false,
          error: "No tienes permiso para decidir solicitudes de facturación.",
        }, 403);
    }

    // ── La solicitud se relee de la BD, no se recibe ──────────────────────
    const { data: sol, error: solErr } = await admin
      .from("approval_requests")
      .select("id, type, status, employee_id, approver_id, metadata")
      .eq("id", request_id)
      .maybeSingle();
    if (solErr) throw solErr;
    if (!sol) return json({ ok: false, error: "La solicitud no existe." }, 404);

    // Los cuatro tipos del widget de facturación. Cualquier otro (permisos,
    // vacaciones, incapacidades) sigue el flujo genérico de aprobación y no
    // tiene nada que hacer contra el ERP.
    if (!TIPOS_SOPORTADOS.has(sol.type))
      return json({
        ok: false,
        codigo: "TIPO_NO_AUTOMATIZADO",
        error: `El tipo ${sol.type} no se aplica desde aquí.`,
      }, 422);
    if (sol.status !== "PENDING")
      return json({ ok: false, error: `La solicitud ya está ${sol.status}.` }, 409);

    // Sin autorización: sólo la propia, nacida para aplicarse sola, y sólo si
    // el juez lo vuelve a decir AHORA (el tope del día pudo llenarse).
    if (sinAutorizacion) {
      const m0 = (typeof sol.metadata === "string" ? JSON.parse(sol.metadata) : sol.metadata) ?? {};
      if (sol.employee_id !== aprobador.id || sol.approver_id !== aprobador.id || m0.aplicada_sola !== true)
        return json({ ok: false, codigo: "PIDE_AUTORIZACION", error: "Esta solicitud necesita autorización." }, 403);
      const { data: juicio, error: juicioErr } = await admin.rpc("solicitud_se_aplica_sola", {
        p_tipo: sol.type, p_metadata: m0, p_employee: aprobador.id, p_excluir: sol.id,
      });
      if (juicioErr) throw juicioErr;
      if (!(juicio as { sola?: boolean } | null)?.sola)
        return json({ ok: false, codigo: "PIDE_AUTORIZACION", error: "Esta solicitud necesita autorización." }, 409);
      approver_note = "Aplicada sin autorización (regla del 2026-12-10).";
    }

    // ── El arriendo: de acá hasta el final, esta solicitud es de esta corrida ─
    // La comprobación de arriba mira el estado en un instante, y entre ese
    // instante y la escritura al sistema de origen pasan SEGUNDOS. Dos clics a
    // la vez —dos pestañas, o dos personas— pasaban los dos por ahí y los dos
    // anulaban; el `.eq(status,'PENDING')` del final frena la segunda escritura
    // del estado, no la segunda anulación.
    //
    // El reclamo es un compare-and-set en una sola sentencia, que es lo único
    // atómico disponible desde acá.
    const { data: tomada, error: reclamoErr } = await admin
      .rpc("reclamar_solicitud", { p_request_id: sol.id });
    if (reclamoErr) throw reclamoErr;
    if (!tomada)
      return json({
        ok: false,
        error: "Esta solicitud se está aplicando en este momento. Esperá a que termine.",
      }, 409);
    reclamadaId = String(sol.id);

    const meta = (typeof sol.metadata === "string" ? JSON.parse(sol.metadata) : sol.metadata) ?? {};

    // ── id del portal → id del ERP ───────────────────────────────────────
    const { data: factura, error: facErr } = await admin
      .from("sales_invoices")
      .select("id, erp_invoice_id, correlativo, branch_id, estado, tipo_documento, fecha, hora, customer_id")
      .eq("id", meta.invoice_id)
      .maybeSingle();
    if (facErr) throw facErr;
    if (!factura) return json({ ok: false, error: "La factura de la solicitud ya no existe." }, 404);
    if (!factura.erp_invoice_id)
      return json({ ok: false, error: "La factura no tiene número interno: no se puede ubicar." }, 422);
    const esAnulacion = sol.type === "ANNULMENT_REQUEST";

    // Para los tres cambios de datos, una factura anulada es un callejón sin
    // salida. Para la anulación NO es un error: puede estar anulada en el ERP
    // y pendiente ante Hacienda, que es justo el caso que hay que terminar.
    if (estaAnulada(factura.estado) && !esAnulacion)
      return json({ ok: false, error: "La factura ya está anulada." }, 409);

    // Una venta de un mes anterior no se modifica (2026-12-04): ese mes ya se
    // declaró. Frena también la solicitud pedida el 31 y aprobada el 1. La
    // anulación que ya quedó a medias (anulada, pendiente ante Hacienda) sí se
    // termina: no es un cambio nuevo.
    if (esDeMesCerrado(factura.fecha) && !(esAnulacion && estaAnulada(factura.estado)))
      return json({ ok: false, codigo: "MES_ANTERIOR", error: "Esa venta es de un mes anterior. Ya no se puede modificar." }, 409);

    const erpId = String(factura.erp_invoice_id);

    // ── La sucursal de la SESIÓN, antes de tocar nada ─────────────────────
    // `anular_factura.php` está en la familia de facturación pero NO es un
    // endpoint de DTE: revierte la venta —existencias y caja de esa sala—, así
    // que sigue a la sucursal de la sesión y no al `id_factura` que recibe.
    //
    // La cuenta con la que entra el portal aterriza siempre en Salud 1. Por eso
    // la única anulación que había funcionado (2026-08-06) era de Salud 1 —la
    // sucursal por defecto— y la primera de otra sala falló: 0000068132_COF de
    // Salud 4, el 2026-08-11. Lo que estaba verificado entre sucursales eran
    // las LECTURAS; esto es una escritura y no lo es.
    //
    // Mismo paso que ya daban `aplicar-movimiento-inventario` y las otras ocho
    // funciones que escriben: esta era la única que lo salteaba.
    const { data: mapa, error: mapaErr } = await admin
      .from("erp_sucursal_map")
      .select("erp_sucursal_id, nombre")
      .eq("branch_id", factura.branch_id)
      .maybeSingle();
    if (mapaErr) throw mapaErr;
    if (!mapa?.erp_sucursal_id)
      return json({
        ok: false,
        error: "No se pudo ubicar la sucursal de la factura, así que no se toca.",
      }, 422);

    /* ── ¿La sala tiene una caja abierta AHORA? ──────────────────────────────
       Anular devuelve efectivo, y ese efectivo sale de la caja que esté
       abierta en ese momento. Si la sala ya sacó su cierre, no hay ninguna.

       El trigger `validar_solicitud_facturacion` ya lo rechaza al PEDIRLA, pero
       eso se mide cuando la sala pide — y quien aplica es el supervisor, más
       tarde. En el medio la sala cierra.

       No es hipotético: la única solicitud pendiente medida el 2026-08-24 se
       creó a las 18:54 y el cierre de esa sala salió a las 19:02. Ocho minutos.

       Y a diferencia del trigger, acá no es un callejón sin salida: la
       solicitud sigue en pie y se puede aplicar mañana, cuando la sala vuelva a
       abrir caja. Por eso el mensaje dice que espere, no que la rechace.

       Va antes de abrir la sesión del sistema de origen y antes de tocar nada:
       el arriendo tomado arriba lo suelta el `finally`, salga como salga. */
    if (esAnulacion) {
      const { data: cajaAbierta, error: cajaErr } = await admin
        .rpc("sala_con_caja_abierta", { p_branch_id: factura.branch_id });
      if (cajaErr) throw cajaErr;
      if (!cajaAbierta)
        return json({
          ok: false,
          error: `${mapa.nombre ?? "Esa sucursal"} ya hizo su cierre del día y no hay caja de dónde descontar. Apruébala mañana, o cuando la sucursal abra caja.`,
        }, 409);
    }

    const cookie = await login();

    // Se falla antes de escribir, no después: sin esta sucursal abierta la
    // operación se pediría contra la sala equivocada.
    const rSesion = await pedir(cookie, SESION, new URLSearchParams({
      process: "set_sucursal", id_sucursal: String(mapa.erp_sucursal_id),
    }), { extra: { Referer: `${BASE}/dashboard.php` } });
    let sesionOk = false;
    try { sesionOk = Boolean(JSON.parse(rSesion)?.success); } catch { sesionOk = false; }
    if (!sesionOk)
      return json({
        ok: false,
        error: `No se pudo abrir la sucursal ${mapa.nombre ?? factura.branch_id} para aplicar el cambio.`,
      }, 502);

    // ── Anulación: ERP y después Hacienda ────────────────────────────────
    if (esAnulacion) {
      // Responsable de la anulación ante Hacienda: SIEMPRE la misma persona,
      // definida por la empresa — no quien apruebe esa vez. Es quien responde
      // legalmente por la invalidación, así que no puede depender de qué
      // supervisor estaba de turno ni llegar desde el cliente.
      //
      // Va en un secreto y no en el código porque el DUI es dato personal.
      const respRaw = Deno.env.get("DTE_RESPONSABLE_ANULACION");
      if (!respRaw)
        return json({
          ok: false,
          error: "No está configurado el responsable de anulaciones ante el MH.",
        }, 500);
      const respCfg = JSON.parse(respRaw) as { nombre?: string; dui?: string };
      const dui = formatearDui(respCfg.dui ?? "");
      if (!respCfg.nombre || !dui)
        return json({
          ok: false,
          error: "El responsable de anulaciones está mal configurado (falta nombre o DUI válido).",
        }, 500);
      const resp = { name: respCfg.nombre };

      // ── El estado de la factura decide qué falta hacer ─────────────────
      //
      // Una anulación son DOS pasos —anular en el sistema, invalidar ante
      // Hacienda— y la solicitud puede llegar acá con cualquiera de los dos ya
      // hecho. Aprobar no es "ejecutar los dos pasos": es dejar la factura en su
      // estado final, sea cual sea el trecho que falte.
      //
      // Lo destapó 0000061286_COF (La Popular, 21-ago-2026). Se aprobó 87
      // segundos después de facturarse: el sistema la anuló y el paso ante
      // Hacienda reventó, porque ese documento NUNCA llegó a transmitirse. La
      // excepción se llevaba por delante la marca de APPROVED, así que la
      // factura quedaba anulada y la solicitud PENDIENTE — y cada reintento
      // volvía a romperse en el mismo punto. Tres 500 seguidos por algo que ya
      // estaba terminado.
      const avisos: string[] = [];
      const yaInvalidada = String(factura.estado ?? "").toUpperCase() === "DTE INVALIDADO EN MH";
      let interno: { motivo?: string; instruccion?: string } | null = null;
      // El paso 0 sólo DECIDE el cierre interno; se escribe después de anular.
      // Escrito antes —como se hacía hasta 0000000115_CCF de Salud 5, el
      // 2026-10-05—, una anulación que fallara dejaba la factura viva y sacada
      // del barrido nocturno.
      let cierrePendiente = false;

      // ── Consumidor final de las 6:00 p. m. en adelante (2026-10-19) ─────
      // Por decisión del usuario no se transmite a Hacienda nunca. Mientras no
      // tenga sello, anularlo es SÓLO anularlo en el sistema: ni se manda antes
      // (paso 0) ni se invalida después (paso 2) — Hacienda no lo tiene. Si la
      // caja lo transmitió igual y tiene sello, se invalida como cualquier otro,
      // porque ahí sí está vigente ante Hacienda.
      //
      // Se le pregunta a la base y no a una copia de la regla: la misma función
      // la usan el envío, la cola y los avisos. Un error acá no es un «no».
      const { data: esCofNoche, error: cofErr } = await admin.rpc("cof_no_se_envia_mh", {
        p_tipo: factura.tipo_documento, p_fecha: factura.fecha, p_hora: factura.hora,
        p_customer_id: factura.customer_id,
      });
      if (cofErr) throw cofErr;

      // ── 0 · Lo que Hacienda todavía no tiene se le manda ANTES de anular ──
      //
      // Una venta que ocurrió tiene que quedar documentada ante Hacienda antes
      // de invalidarse. Anular sin transmitir deja el correlativo **sin ningún
      // documento fiscal**: la operación existió y se rescindió, y el evento de
      // invalidación es justamente lo que documenta la rescisión — sin sello no
      // hay a qué aplicárselo y el número queda en el aire.
      //
      // **El orden no es negociable.** Una vez anulada en el sistema de origen,
      // el documento original ya no se puede transmitir: la única puerta por la
      // que ese documento puede entrar se cierra para siempre. Por eso esto va
      // antes del paso 1 y no se puede reparar después.
      //
      // Regla del usuario, 2026-08-24, sobre `0000061286_COF` de La Popular. El
      // comentario de arriba cuenta ese caso como si estuviera resuelto: se
      // aprobó 87 segundos después de facturarse, el sistema la anuló, y el
      // paso ante Hacienda no encontró nada que invalidar. Se cerró como «nunca
      // se transmitió» — que era cierto, y era **el problema**, no la solución.
      // Hubo que invalidarla a mano.
      //
      // Se delega en `regularizar-dte` con alcance «una» en vez de mandar el
      // documento acá: esa función ya hace el ciclo entero —transmitir, y si
      // Hacienda rechaza, corregir la ficha y reintentar—. Un segundo envío
      // escrito acá sería un segundo ciclo que se desincroniza, y el que se
      // queda viejo es siempre el que se saltea la corrección.
      if (!estaAnulada(factura.estado)) {
        const { data: previa, error: previaErr } = await admin
          .from("sales_invoices").select("recibido_mh").eq("id", factura.id).maybeSingle();
        if (previaErr) throw previaErr;   // no se anula sobre una lectura que falló

        if (!selloValido(previa?.recibido_mh) && esCofNoche) {
          // No se transmite: se anula tal cual (ver el bloque de arriba).
          avisos.push("No se transmite al MH por decisión escrita.");
        } else if (!selloValido(previa?.recibido_mh)) {
          const secreto = secretoDeCircuito("fiscal");
          if (!secreto)
            return json({
              ok: false,
              error: "No está configurado el secreto para transmitir al MH. No se anula.",
            }, 500);

          // El corte a 120s falla hacia el lado seguro: si la cadena no termina
          // a tiempo, `r` queda en null, no aparece sello, y esto devuelve 409
          // sin anular. La factura queda igual que antes y la solicitud sigue
          // pendiente — nunca al revés, que sería anular sobre un envío del que
          // no se supo el final.
          //
          // `enviadoDesde` es para que un rechazo VIEJO no cuente como la
          // respuesta de este envío: si éste no terminó, no hay respuesta. Los
          // 5 s de margen cubren el desfase entre el reloj de acá y el de la base.
          const enviadoDesde = new Date(Date.now() - 5_000).toISOString();
          const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/regularizar-dte`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${secreto}` },
            body: JSON.stringify({ alcance: "una", invoice_id: factura.id }),
            signal: AbortSignal.timeout(120_000),
          }).then((x) => x.json()).catch(() => null);

          // ¿Entró? Se cree al SELLO, no al `ok`. Un informe de éxito es un
          // informe; el sello de 40 caracteres es el hecho. Se mira en la
          // respuesta y, por si el espejo llegó primero, también en la tabla.
          type Fila = { invoice_id?: number; sello?: string | null };
          const selloDicho = (r?.detalle as Fila[] | undefined)
            ?.find((d) => Number(d?.invoice_id) === Number(factura.id))?.sello;
          // El error NO se descarta: una lectura fallida no es «no tiene sello».
          // Se anota y se sigue por el lado seguro —sin sello, o sea sin
          // anular—, que es lo contrario de dar por bueno un null que en
          // realidad fue un fallo de red.
          const { data: post, error: postErr } = await admin
            .from("sales_invoices").select("recibido_mh").eq("id", factura.id).maybeSingle();
          if (postErr) console.error(`relectura del sello (factura ${factura.id}):`, postErr.message);

          if (selloValido(selloDicho) || selloValido(post?.recibido_mh)) {
            avisos.push("Se transmitió al MH antes de anular.");
          } else if (r?.excluida) {
            // Ya hay una decisión escrita de no transmitir este documento.
            avisos.push("No se transmite al MH por decisión escrita.");
          } else if (r?.no_se_envia) {
            // Consumidor final emitido desde las 6:00 p. m. (2026-10-19): por
            // decisión del usuario no se transmite nunca, tampoco para anularlo.
            // Es la excepción a la regla del 2026-08-24 de arriba, y es a
            // propósito: sin esto la anulación quedaba trabada para siempre,
            // porque `regularizar-dte` se niega a mandarlo y esto lo leía como
            // «no entró». Normalmente no se llega acá —`esCofNoche` corta antes
            // sin llamar—; es la red por si las dos copias de la regla
            // divergen. El aviso es el de la lista negra: quien aprueba no
            // necesita saber el motivo.
            avisos.push("No se transmite al MH por decisión escrita.");
          } else if (avisoDeQueYaLaTiene(r)) {
            // El MH YA la tenía y su sello no llegó: ni «no entró» ni «la
            // rechazó». Se frena igual —sin sello no se puede invalidar allá— y
            // ni se pregunta por el cierre interno: ése es para lo que el MH
            // nunca va a recibir.
            return json({
              ok: false,
              codigo: "SIN_SELLO_TODAVIA",
              error: `${avisoDeQueYaLaTiene(r)} No se anuló: intenta de nuevo en unos minutos.`,
            }, 409);
          } else {
            // No entró. Antes de frenar, se le pregunta a la base si éste es el
            // caso que NUNCA va a entrar —el crédito fiscal emitido a quien no
            // es contribuyente—: ahí la transmisión es imposible por definición
            // y frenar la anulación dejaría la solicitud trabada para siempre.
            //
            // Se pregunta, no se escribe: `solventado_interno_aplica` exige
            // además que Hacienda haya CONTESTADO a este envío con el rechazo
            // del NRC del receptor. Sin esa respuesta escrita —un corte de
            // tiempo, la red— no se sabe si entró, y anular un CCF que sí
            // entró lo deja vigente ante Hacienda.
            const { data: decision, error: decErr } = await admin
              .rpc("solventado_interno_aplica",
                   { p_invoice_id: factura.id, p_rechazo_desde: enviadoDesde });
            if (decErr) throw decErr;   // un error acá NO es un «no aplica»
            if (decision?.ok) {
              interno = decision;
              cierrePendiente = true;
              avisos.push(String(decision.motivo ?? ""));
            } else {
              if (decision?.freno) console.warn(`solventado_interno_aplica (factura ${factura.id}): ${decision.freno}`);
              // Hacienda la rechazó y la corrección no alcanzó. **No se anula.**
              // La solicitud sigue PENDIENTE con el motivo a la vista, que es
              // exactamente lo que hay que ver: el documento todavía puede
              // entrar, y anularlo ahora lo impediría para siempre.
              const motivo = (r?.detalle as { error?: string }[] | undefined)?.[0]?.error
                ?? r?.error ?? decision?.error ?? "El MH no aceptó la factura.";
              return json({
                ok: false,
                codigo: "NO_ENTRO_A_HACIENDA",
                error: `Esta venta todavía no llegó al MH y no se puede anular ` +
                       `hasta que entre: ${motivo}`,
              }, 409);
            }
          }
        }
      }

      // 0b · La venta al crédito: primero se borra su crédito (2026-11-06).
      //
      // El sistema de origen no anula una factura mientras su crédito siga en
      // «Admin Crédito», y no tiene «anular crédito»: sólo borrarlo. Hasta hoy
      // la sala lo esquivaba cambiando la forma de pago a tarjeta o
      // transferencia antes de pedir la anulación — un dato falso escrito sólo
      // para destrabar el botón. Ejercido a mano y verificado con 0000064474_COF
      // de Salud 3 (ISSS, $1,241.52): crédito borrado, factura anulada,
      // invalidada ante Hacienda.
      //
      // Se pregunta al ORIGEN si es crédito y cuál, no al espejo: el espejo va
      // con atraso y la forma de pago pudo cambiar después de la venta.
      //
      // **Con abonos NO se borra.** Un abono es plata que sí entró al cajón:
      // borrar el crédito la dejaría sin ninguna deuda que la explique, y anular
      // la venta encima la devolvería como si nunca hubiera entrado. Eso lo
      // decide una persona, no esta función.
      let credito: { erp_id: string; total: number; borrado: boolean } | null = null;
      // La forma de pago SEGÚN EL ORIGEN, leída antes de anular: decide el paso
      // 0b (crédito) y el 1c (qué salida de caja es falsa).
      let formaErp: string | null = null;
      if (!estaAnulada(factura.estado)) {
        const ficha = await leerFicha(cookie, erpId);
        formaErp = ficha.credito;
        if (ficha.credito === PAGO_A_ERP.credito) {
          const dia = String(factura.fecha ?? "").slice(0, 10);
          const buscar = async () =>
            (await creditosDeLaSala(cookie, Number(mapa.erp_sucursal_id), dia, dia))
              .find((c) => String(c.factura_erp) === erpId) ?? null;
          const vivo = await buscar();
          if (vivo) {
            if (vivo.abonado > 0.004)
              return json({
                ok: false,
                codigo: "CREDITO_CON_ABONOS",
                error: `Esta venta al crédito ya tiene $${vivo.abonado.toFixed(2)} abonados. ` +
                       `Hay que resolver esos abonos antes de anularla.`,
              }, 409);
            const b = await borrarCreditoDelOrigen(cookie, vivo.credito);
            // Su «Success» no prueba nada: se relee y se exige que ya no esté.
            const sigue = await buscar();
            if (!b.ok || sigue)
              return json({
                ok: false,
                error: `No se pudo quitar la cuenta por cobrar de esta venta, así que no se anula` +
                       `${b.msg ? `: ${b.msg}` : "."}`,
              }, 502);
            credito = { erp_id: vivo.credito, total: vivo.total, borrado: true };
          }
          // Sin crédito vivo: ya se borró en un intento anterior (la anulación
          // falló después) o a mano. No hay nada que frenar.
        }
      }

      // 1 · Anular en el sistema, sólo si sigue viva.
      let anuladaAhora = false;
      if (!estaAnulada(factura.estado)) {
        const r = leerRespuesta(await pedir(cookie, ANULAR, new URLSearchParams({
          process: "deleted", id_factura: erpId,
        })));
        if (!r.ok) return json({ ok: false, error: `No se pudo anular la factura: ${r.msg}` }, 502);
        anuladaAhora = true;
      }

      // 1c · La salida de caja que la anulación inventa (2026-11-06).
      //
      // Al anular, el sistema de origen escribe en la caja abierta de la sala
      // una SALIDA «ANULACIÓN DE FACTURA <correlativo>» por el total, sea cual
      // sea la forma de pago. En una venta al crédito ese efectivo nunca entró:
      // con la salida viva, el esperado del corte baja en el total y el conteo
      // muestra un sobrante del mismo tamaño. Medido el 6-nov: 0000064474_COF
      // dejó el movimiento 50727 por $1,241.52, y se borró a mano.
      //
      // Va para las formas de pago en las que el efectivo NUNCA estuvo en el
      // cajón: crédito, tarjeta y transferencia (usuario, 2026-11-06: «también
      // para tarjeta y transferencia, solo si hizo salida»). En efectivo la
      // salida es real —el dinero vuelve al cliente— y no se toca. Hasta hoy la
      // sala compensaba la de tarjeta a mano con una ENTRADA «Otro · Anulación
      // de factura» (Salud 4 el 8-oct, Salud 3 el 7-oct); con esto ya no hace
      // falta, y hacerlo además la contaría dos veces.
      //
      // «Sólo si hizo salida»: si no hay ninguna, no hay nada que avisar.
      // Un fallo al BORRARLA no revierte nada ni frena el APPROVED: la venta ya
      // está anulada. Se avisa con el número del movimiento para borrarlo a mano.
      const SIN_EFECTIVO = new Set([PAGO_A_ERP.credito, PAGO_A_ERP.tarjeta, PAGO_A_ERP.transferencia]);
      let salidaCaja: { erp_id: number | null; monto: number | null; borrada: boolean } | null = null;
      if (anuladaAhora && formaErp !== null && SIN_EFECTIVO.has(formaErp)) {
        salidaCaja = await quitarSalidaDeAnulacion(cookie, String(factura.correlativo ?? ""));
        if (salidaCaja.erp_id && !salidaCaja.borrada)
          avisos.push(`La caja de ${mapa.nombre ?? "la sucursal"} quedó con la salida ${salidaCaja.erp_id} ` +
                      `por la anulación y no se pudo quitar. Bórrala a mano.`);
        else if (!salidaCaja.erp_id)
          console.log(`anulación ${factura.correlativo}: sin salida de caja que quitar.`);
        else
          avisos.push(`Se quitó de la caja la salida de $${(salidaCaja.monto ?? 0).toFixed(2)} ` +
                      `que deja la anulación: ese dinero nunca entró en efectivo.`);
      }

      // 1d · El espejo del portal deja de cobrarlo YA, sin esperar al barrido
      // de las 2 a. m. Mismo cierre que `anular_creditos_ausentes`.
      if (credito) {
        const { error: espejoErr } = await admin
          .from("creditos_de_clientes")
          .update({ estado: "ANULADO", saldo: 0, anulado_el: hoySV(), updated_at: new Date().toISOString() })
          .eq("branch_id", factura.branch_id)
          .eq("credito_erp", credito.erp_id);
        if (espejoErr) console.error(`espejo del crédito ${credito.erp_id}:`, espejoErr.message);
      }

      // 1b · Con la venta ya anulada, recién ahora se escribe el cierre interno
      // que el paso 0 decidió. `marcar_solventado_internamente` vuelve a pasar
      // por los mismos frenos: si en estos segundos llegó un sello, se niega.
      //
      // Se reintenta porque, con la anulación hecha, lo único que puede fallar
      // es la escritura misma. Y si igual falla no se marca APPROVED: la
      // solicitud queda pendiente con un error que dice qué falta.
      if (cierrePendiente) {
        let cierreErr: { message: string } | null = null;
        for (let i = 0; i < 3; i++) {
          const { data: cerrado, error } = await admin
            .rpc("marcar_solventado_internamente",
                 { p_invoice_id: factura.id, p_actor: aprobador.name });
          if (!error && cerrado?.ok) { interno = cerrado; cierreErr = null; break; }
          cierreErr = error ?? { message: "la base no confirmó el cierre" };
          await new Promise((res) => setTimeout(res, 1_000));
        }
        if (cierreErr) {
          console.error(`marcar_solventado_internamente (factura ${factura.id}):`, cierreErr.message);
          return json({
            ok: false,
            codigo: "CIERRE_INTERNO_SIN_ESCRIBIR",
            error: `La venta ya se anuló en el sistema, pero no se pudo dejar escrito el ` +
                   `cierre interno: ${cierreErr.message}. Avisa a Soporte antes de volver a aprobarla.`,
          }, 500);
        }
      }

      // 2 · Lo de Hacienda, sólo si falta y si hay algo que invalidar.
      //
      // La factura se RELEE antes de decidir: el espejo del portal lo escribe el
      // sync de cada minuto, así que el `factura` de más arriba puede tener un
      // minuto de atraso justo en las dos columnas que mandan acá. Sin
      // `codigo_generacion` no hubo documento; sin sello de 40, no hubo
      // recepción.
      //
      // El error del select NO se descarta: sin esta relectura no se puede
      // afirmar que no haya nada que invalidar, y dar por bueno un `null` que
      // en realidad es un fallo de lectura cerraría la solicitud sobre una
      // factura que sí necesitaba el trámite.
      const { data: fresca, error: frescaErr } = await admin
        .from("sales_invoices")
        .select("codigo_generacion, recibido_mh")
        .eq("id", factura.id)
        .maybeSingle();
      if (frescaErr) throw frescaErr;
      const llegoAHacienda = Boolean(fresca?.codigo_generacion) || selloValido(fresca?.recibido_mh);

      let mh: Awaited<ReturnType<typeof enviarDteAlMH>> | null = null;
      if (yaInvalidada) {
        avisos.push("Ya estaba invalidada ante el MH. No se volvió a enviar.");
      } else if (esCofNoche && !selloValido(fresca?.recibido_mh)) {
        // Ver arriba: nunca se transmitió y no se va a transmitir, así que no
        // hay nada que invalidar. Intentarlo revienta: el sistema ya le asignó
        // código de generación al emitirla, y con eso «llegó a armarse».
        avisos.push("La venta nunca se transmitió al MH, así que no hay nada que invalidar.");
      } else if (interno) {
        // El paso 0 ya resolvió que este documento no se le manda a Hacienda:
        // nunca lo recibió y nunca lo va a recibir. Intentar la invalidación
        // sería pedirle que invalide algo que no tiene.
      } else {
        // Se INTENTA siempre, aunque el espejo diga que nunca se transmitió: el
        // que sabe es el sistema de origen, y saltarse una invalidación que sí
        // hacía falta deja una venta anulada acá y vigente ante Hacienda. Sólo
        // se cierra sin trámite cuando los DOS coinciden en que no hay nada que
        // invalidar.
        try {
          mh = await enviarDteAlMH(cookie, erpId, String(factura.tipo_documento ?? ""), {
            anula: true, nombreResp: resp.name, duiResp: dui,
          });
        } catch (e) {
          if (!esFaltaDeTramite(e)) throw e;

          // ── El crédito fiscal emitido a quien no es contribuyente ────────
          //
          // Acá el sistema de origen ACABA de decir que Hacienda nunca validó
          // este documento. Antes de dar el trámite por innecesario se le
          // pregunta a la base si éste es el caso decidido el 2026-08-23: un
          // CCF a un cliente sin NRC, que Hacienda rechaza SIEMPRE porque lo
          // que está mal es el TIPO de documento y no un dato de la ficha —
          // ninguno de los cinco campos que corrige `sincronizar-fichas-
          // clientes` lo arregla, así que rebota todas las noches para siempre.
          //
          // La regla vive entera en `marcar_solventado_internamente` y NO acá:
          // es la que decide, la que escribe y la que se niega si el caso no
          // encaja. Una copia en TypeScript sería una copia que se queda vieja,
          // y la que se queda vieja es siempre la que abre de más.
          //
          // Esto es lo único que faltaba para que la solicitud se pudiera
          // aprobar: antes la excepción se llevaba por delante el APPROVED, la
          // factura quedaba anulada y la solicitud PENDIENTE, y cada reintento
          // reventaba en el mismo punto.
          const { data: cerrado, error: intErr } = await admin
            .rpc("marcar_solventado_internamente", {
              p_invoice_id: factura.id,
              p_actor: aprobador.name,
            });

          if (!intErr && cerrado?.ok) {
            interno = cerrado;
            avisos.push(String(cerrado.motivo ?? ""));
          } else if (llegoAHacienda) {
            // No es el caso decidido y el documento sí llegó a armarse: se
            // falla como siempre, para que alguien lo mire. El motivo por el
            // que la base se negó viaja al log — sin él, un caso que debería
            // haber encajado se ve idéntico a uno que nunca aplicó.
            if (intErr) console.error("marcar_solventado_internamente:", intErr.message);
            throw e;
          } else {
            avisos.push("La venta nunca se transmitió al MH, así que no hay nada que invalidar.");
          }
        }
      }

      const aplicadoAnu = {
        at: new Date().toISOString(),
        by: aprobador.id, by_name: aprobador.name,
        erp_invoice_id: erpId, correlativo: factura.correlativo,
        campo: "anulacion",
        anulada_en_erp_ahora: anuladaAhora,
        hacienda: mh ? { sello: mh.sello, descripcion: mh.descripcion, codigo: mh.codigo, fh: mh.fh } : null,
        sin_tramite_mh: !mh && !yaInvalidada,
        // Qué tiene que hacer AHORA quien pidió la anulación. Va aparte de los
        // avisos porque no es una nota al pie: sin volver a facturar, la venta
        // queda sin ningún documento tributario que la respalde.
        forma_pago_erp: formaErp ? (ERP_A_PAGO[formaErp] ?? formaErp) : undefined,
        credito: credito ?? undefined,
        salida_caja: salidaCaja ?? undefined,
        solventado_internamente: Boolean(interno),
        instruccion: interno?.instruccion ?? undefined,
        responsable: mh ? { nombre: resp.name, dui } : undefined,
        avisos: avisos.length ? avisos : undefined,
      };

      const { error: updAnuErr } = await admin
        .from("approval_requests")
        .update({
          status: "APPROVED",
          approver_id: aprobador.id,
          approver_note: typeof approver_note === "string" && approver_note.trim()
            ? approver_note.trim() : null,
          metadata: { ...meta, erp_aplicado: aplicadoAnu },
          updated_at: new Date().toISOString(),
        })
        .eq("id", sol.id)
        .eq("status", "PENDING");
      if (updAnuErr) throw updAnuErr;

      refrescarVentaDelDia(factura.branch_id, factura.fecha);
      return json({ ok: true, aplicado: aplicadoAnu });
    }

    // ── Cambios de datos: leer, aplicar, releer ──────────────────────────
    const antes  = await leerFicha(cookie, erpId);

    let campo = "", de = "", a = "", cuerpo = "";

    if (sol.type === "CLIENT_CHANGE_REQUEST") {
      campo = "cliente";
      de = String(antes.cliente ?? "");
      // SIN fallback a `new_client_id` a propósito: ese es el id del portal y
      // el ERP lo aceptaría como si fuera suyo, cambiando la factura a OTRO
      // cliente sin devolver error. Es la misma trampa que el id de la factura.
      a  = String(meta.new_client_erp_id ?? "");
      if (!a) return json({
        ok: false,
        error: "El cliente elegido no tiene número interno, no se puede aplicar el cambio.",
      }, 422);
      // `cambiar_datos` manda cliente Y pago juntos: el que no cambia viaja con
      // su valor ACTUAL leído recién, no con el que traía la solicitud. Si no,
      // aplicar un cambio de cliente pisaría un cambio de pago hecho en el
      // medio por otra persona.
      //
      // Y el `?? "0"` que había acá era una bomba: si la forma de pago no se
      // pudo leer, mandaba «0» — o sea EFECTIVO— sobre una venta que podía ser
      // de tarjeta. Un dato que no se pudo leer no se reemplaza por un valor
      // por defecto: se avisa y no se escribe.
      if (antes.credito === null) return json({
        ok: false,
        error: "No se pudo leer la forma de pago de la venta, así que no se toca.",
      }, 502);
      cuerpo = await pedir(cookie, REIMPRIMIR, new URLSearchParams({
        process: "cambiar_datos", id_cliente: a,
        credito: antes.credito, id_factura: erpId,
      }));
    }

    if (sol.type === "PAYMENT_CHANGE_REQUEST") {
      campo = "tipo_pago";
      de = String(antes.credito ?? "");
      // Una venta emitida no se pasa a crédito: se anula y se vuelve a
      // facturar. La regla vive en `validar_solicitud_facturacion`, pero acá
      // también, porque una solicitud creada ANTES de la regla sigue en la
      // cola y ésta es la puerta por la que se aplicaría.
      if (String(meta.new_pago ?? "").toLowerCase() === "credito")
        return json({
          ok: false,
          error: "Una venta emitida no se puede pasar a crédito. Hay que anularla y volver a facturarla.",
        }, 422);
      const destino = PAGO_A_ERP[String(meta.new_pago ?? "").toLowerCase()];
      if (!destino) return json({ ok: false, error: `Forma de pago desconocida: ${meta.new_pago}` }, 422);
      a = destino;
      // `cambiar_datos` manda cliente Y pago juntos, así que el cliente viaja
      // tal cual está. Mandarlo VACÍO no significa «no lo cambies»: significa
      // «dejala sin cliente» — y eso le borró el cliente Y el vendedor a una
      // venta real (0000065840_COF, Salud 2, 26-ago), porque el lector no sabía
      // leer el `-1` de CLIENTES VARIOS y devolvía `null`. El `-1` ya se lee;
      // esta guarda es para que un `null` nunca vuelva a viajar como "".
      if (antes.cliente === null) return json({
        ok: false,
        error: "No se pudo leer el cliente de la venta, así que no se toca.",
      }, 502);
      cuerpo = await pedir(cookie, REIMPRIMIR, new URLSearchParams({
        process: "cambiar_datos", id_cliente: antes.cliente,
        credito: destino, id_factura: erpId,
      }));
    }

    if (sol.type === "VENDOR_CHANGE_REQUEST") {
      campo = "cod_vendedor";
      de = String(antes.vendedor ?? "");
      a  = String(meta.new_vendor_code ?? "");
      if (!a) return json({ ok: false, error: "La solicitud no trae el vendedor destino." }, 422);
      // OJO: el parámetro se llama `numero_doc` aunque lleve el código de
      // vendedor. Es del ERP, no un error de acá.
      cuerpo = await pedir(cookie, REIMPRIMIR, new URLSearchParams({
        process: "cambiar_cod", numero_doc: a, id_factura: erpId,
      }));
    }

    const resp = leerRespuesta(cuerpo);
    if (!resp.ok) return json({ ok: false, error: `No se pudo aplicar el cambio: ${resp.msg}` }, 502);

    // El mensaje del ERP no distingue qué cambió — se comprueba releyendo.
    const despues = await leerFicha(cookie, erpId);
    const quedo = campo === "cliente" ? despues.cliente
                : campo === "tipo_pago" ? despues.credito
                : despues.vendedor;
    if (String(quedo) !== String(a))
      return json({
        ok: false,
        error: `Se pidió el cambio pero la factura quedó en «${quedo}», no en «${a}».`,
      }, 502);

    /* Y que el cambio no se haya llevado por delante lo que no tocaba.
     *
     * Cambiar la forma de pago le borró el cliente y el vendedor a
     * 0000065840_COF, y nadie se enteró porque sólo se miraba el campo pedido.
     * Un dato que ESTABA y ahora no está es daño, no un cambio. */
    for (const [nombre, viejoValor, nuevoValor] of [
      ["el cliente",  antes.cliente,  despues.cliente],
      ["el vendedor", antes.vendedor, despues.vendedor],
      ["la forma de pago", antes.credito, despues.credito],
    ] as [string, string | null, string | null][]) {
      if (viejoValor !== null && nuevoValor === null)
        return json({
          ok: false,
          error: `El cambio se aplicó pero la venta se quedó sin ${nombre}. Revisala antes de volver a intentarlo.`,
        }, 502);
    }

    /* ── Los puntos siguen al cliente (2026-10-01) ─────────────────────────
     *
     * La venta ya cambió de cliente en el sistema; sus puntos también. Antes
     * se quedaban con el cliente original para siempre, que era además el
     * camino para pasarle a alguien los puntos de otro. La cuenta la hace
     * `puntos_cambio_de_cliente`, la MISMA que la solicitud mostró antes de
     * aprobar. Si falla, la solicitud igual queda aprobada —el cambio ya está
     * hecho allá y no se deshace— y el problema queda escrito en `avisos`. */
    let puntos: unknown = undefined;
    const avisos: string[] = [];
    if (campo === "cliente") {
      const nuevo = Number(meta.new_client_id);
      if (!Number.isFinite(nuevo) || nuevo <= 0) {
        avisos.push("Los puntos no se movieron. La solicitud no trae los datos del cliente nuevo.");
      } else {
        /* Tres intentos seguidos (2026-10-01, pedido del usuario: «así lo
         * reintenta y si no, me avisa»). El traspaso es una sola transacción:
         * un intento fallido no deja nada a medias y uno que ya entró contesta
         * «ya es suyo», así que reintentar nunca lo hace dos veces. */
        let ultimoError = "";
        for (let intento = 1; intento <= 3; intento++) {
          const { data, error: ptsErr } = await admin.rpc("puntos_cambio_de_cliente", {
            p_invoice_id: factura.id, p_customer_nuevo: nuevo, p_aplicar: true,
            p_solicitud: sol.id, p_por: aprobador.id,
          });
          if (!ptsErr) { puntos = data; break; }
          ultimoError = ptsErr.message;
          console.error(`puntos_cambio_de_cliente (factura ${factura.id}, intento ${intento}):`, ultimoError);
          if (intento < 3) await new Promise((r) => setTimeout(r, intento * 1000));
        }
        if (puntos === undefined) {
          /* No entró: queda pendiente y el aviso de cada 5 minutos lo sigue
           * intentando; a los 15 minutos sin entrar le avisa a quien vigila los
           * puntos. Si ni esta fila se pudiera escribir, el aviso igual lo
           * encuentra comparando la solicitud con la venta. */
          const { error: pendErr } = await admin.from("puntos_cambio_pendiente").upsert({
            solicitud_id: sol.id, invoice_id: factura.id, customer_nuevo: nuevo, por: aprobador.id,
            intentos: 3, ultimo_error: ultimoError, ultimo_intento_at: new Date().toISOString(),
          }, { onConflict: "solicitud_id", ignoreDuplicates: true });
          if (pendErr) console.error(`puntos_cambio_pendiente (solicitud ${sol.id}):`, pendErr.message);
          avisos.push(
            `Los puntos todavía no se movieron (${ultimoError}). Se reintentan solos cada 5 minutos; ` +
            "si no entran, llega un aviso para hacerlo a mano.",
          );
        }
      }
    }

    // ── Recién ahora la solicitud es APPROVED ────────────────────────────
    const aplicado = {
      at: new Date().toISOString(),
      by: aprobador.id, by_name: aprobador.name,
      erp_invoice_id: erpId, correlativo: factura.correlativo,
      campo,
      de: campo === "tipo_pago" ? (ERP_A_PAGO[de] ?? de) : de,
      a:  campo === "tipo_pago" ? (ERP_A_PAGO[a] ?? a) : a,
      cliente_nombre: campo === "cliente" ? despues.clienteNombre : undefined,
      puntos,
      avisos: avisos.length ? avisos : undefined,
    };

    const { error: updErr } = await admin
      .from("approval_requests")
      .update({
        status: "APPROVED",
        approver_id: aprobador.id,
        approver_note: typeof approver_note === "string" && approver_note.trim()
          ? approver_note.trim() : null,
        metadata: { ...meta, erp_aplicado: aplicado },
        updated_at: new Date().toISOString(),
      })
      .eq("id", sol.id)
      .eq("status", "PENDING");          // no pisar si otro la resolvió en el medio
    if (updErr) throw updErr;

    refrescarVentaDelDia(factura.branch_id, factura.fecha);
    return json({ ok: true, aplicado });

  } catch (e) {
    return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
  } finally {
    /* Soltar el arriendo salga como salga.
     *
     * No hace falta preguntar si la aplicación entró: `liberar_solicitud` sólo
     * toca lo que sigue en PENDING, así que sobre una solicitud ya aprobada es
     * un no-op. Y si esta corrida muere sin llegar hasta acá —una Edge Function
     * se corta a los 150s—, el arriendo vence solo a los 3 minutos: nadie queda
     * trabado esperando a alguien que ya no existe. */
    if (reclamadaId) {
      await admin.rpc("liberar_solicitud", { p_request_id: reclamadaId })
        .then(({ error }) => { if (error) console.error("liberar_solicitud:", error.message); });
    }
  }
}));
