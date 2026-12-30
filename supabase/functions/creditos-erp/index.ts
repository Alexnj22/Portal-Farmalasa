import { pagadoSinAbonar } from "../_shared/pagadoSinAbonar.ts";
import { anotarAprobacionPropia, frenoDeLoPropio } from "../_shared/aprobarLoPropio.ts";
import {
  getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser, secretoDeCircuito,
} from "../_shared/security.ts";
import { sucursalesConCaja } from "../_shared/mapaDeSucursales.ts";
import {
  abonosDelCredito, creditosDeLaSala, FORMAS_DEL_PORTAL as FORMAS,
  getCortesCreds, getSessionCookie, quitarAbonoDelOrigen, abonarEnOrigen, abrirSala, type AbonoDelOrigen,
} from "../_shared/creditos.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  anotarAbonoRepuesto, INTENTOS_MAXIMOS, MENSAJE_PENDIENTE, MINUTOS_PARA_AVISAR, reponerEnLaCaja,
  reposicionPendiente, type PorReponer,
} from "../_shared/reponerAbono.ts";
import {
  abonoAlRetomar, buscarEnLaCaja, decidirAprobacion, documentoParaLaCaja, emparejarAbonosDeVenta, emparejarConElPlan, normalizarDoc, notaDeAprobacion, planNuevo,
  revisarContraElSaldoVivo, verificarLectura, type AlRetomar, type CreditoVivo, type PlanDelEnvio,
} from "../_shared/cobroCredito.ts";
import { type Abono, documentoEnviado, FORMA_DE_ABONO } from "../_shared/abonoDeVenta.ts";
import { conReporte } from "../_shared/errores.ts";

// ═══════════════════════════════════════════════════════════════════════════
// LOS CRÉDITOS DE LOS CLIENTES — verlos y abonarles desde el portal.
//
// ── Por qué pasa por acá y no por el navegador ────────────────────────────
// El sistema de la caja no habla con el navegador de nadie: hay que entrar con
// las credenciales del portal y fijar la sucursal en la sesión. Y el abono
// MUEVE DINERO —entra al cajón como efectivo— así que el permiso y el alcance
// se cobran del lado del servidor, igual que en `operar-caja`.
//
// ── Lo que se midió antes de escribir esto (1-sep) ────────────────────────
// 126 créditos con saldo entre las seis salas, $4,646.21, 43 clientes. De esos,
// **35 pasados del mes de plazo** ($443.70) y el más viejo con **462 días**.
// Nadie los está mirando: no existe ninguna pantalla que los liste.
//
// ── La trampa del nombre, que rompe en silencio ───────────────────────────
// El formulario del origen manda el parámetro `id_factura`, y **lo que lleva
// adentro es el ID DEL CRÉDITO**. Medido: el crédito 102 se pide con
// `?id_credito=102`, su campo oculto `id_factura` vale `102`, y la factura de
// ese mismo crédito es la **19228**. Mandar el número de la factura abonaría al
// crédito de otra persona —o a ninguno— sin dar error. Por eso acá el parámetro
// se llama `credito` y la traducción al nombre ajeno se hace en un solo sitio.
// ═══════════════════════════════════════════════════════════════════════════


const json = (b: unknown, s = 200, h: HeadersInit = {}) =>
  new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...h } });

/** El día de El Salvador (UTC−6, sin horario de verano) de un instante. */
const diaSV = (ms = Date.now()) => new Date(ms - 6 * 3600_000).toISOString().slice(0, 10);

/** Las columnas de la otra venta que un voucher también pagó, desde la
 *  `metadata.otra_venta` de una solicitud aprobada (o nada, si no hubo). */
function otraVentaDelPago(o: unknown) {
  const v = (o ?? null) as { id?: unknown; clase?: unknown; documento?: unknown; monto?: unknown } | null;
  const monto = Number(v?.monto);
  if (!v || !Number.isFinite(Number(v.id)) || !(monto > 0)) return {};
  const esIngreso = v.clase === "movimiento";
  return {
    otra_venta_id: esIngreso ? null : Number(v.id),
    otro_movimiento_id: esIngreso ? Number(v.id) : null,
    otra_venta_documento: v.documento ? String(v.documento) : null,
    otra_venta_monto: Number(monto.toFixed(2)),
  };
}

// ── Un envío = UNA escritura en la caja (2026-10-23) ──────────────────────
//
// Un abono en el origen NO se deshace. Antes de escribirlo se RECLAMA el
// envío en la base (`creditos_cobro_tomar`, atómico por la clave primaria):
//   · `pagar`          clave 'pagar:<clave_envio>', la genera el diálogo una
//                      vez por intento y viaja igual en cada reintento.
//   · `resolver_otro`  clave 'resolver:<solicitud>'.
// Quien no lo gana no toca la caja: si ya se hizo, contesta lo mismo que la
// primera vez; si otro lo está haciendo, lo dice. Un reclamo de una ejecución
// muerta (>10 min) se RETOMA, y quien retoma busca en el historial del crédito
// lo que la anterior alcanzó a abonar antes de escribir nada.
type Toma =
  | { tomado: true; retomado: boolean; desde?: string }
  | { tomado: false; estado: "hecho" | "en_curso"; respuesta?: Record<string, unknown> | null; hace_seg?: number };

// deno-lint-ignore no-explicit-any
type Db = any;

async function tomarEnvio(db: Db, clave: string, sala: number, quienId: string): Promise<Toma> {
  const { data, error } = await db.rpc("creditos_cobro_tomar",
    { p_clave: clave, p_branch_id: sala, p_tomado_por: quienId });
  // Sin reclamo no se escribe: un freno que falla abierto no es un freno.
  if (error) throw new Error(`reclamando el envío ${clave}: ${error.message}`);
  return data as Toma;
}
async function terminarEnvio(db: Db, clave: string, respuesta: Record<string, unknown>) {
  const { error } = await db.from("creditos_cobro_envios")
    .update({ estado: "hecho", respuesta, terminado_at: new Date().toISOString() })
    .eq("clave", clave);
  if (error) console.error(`[creditos-erp] cerrando el envío ${clave}: ${error.message}`);
}
/**
 * La marca y los ids de antes (2026-12-21). Un envío NUEVO nace con su plan
 * guardado antes de tocar la caja; uno RETOMADO lee el que dejó la ejecución
 * anterior (null si es de antes de la marca). Sin poder guardarlo, no se abona.
 */
async function planDelEnvio(db: Db, clave: string, retomado: boolean, forma: string, documento: string,
  cobros: { credito: string; monto: number }[], quien: string | null): Promise<PlanDelEnvio | null> {
  const { data, error } = await db.from("creditos_cobro_envios").select("id, plan").eq("clave", clave).single();
  if (error) throw new Error(`leyendo el envío ${clave}: ${error.message}`);
  if (data.plan) return data.plan as PlanDelEnvio;
  if (retomado) return null;
  const plan = planNuevo(data.id, forma, documento, cobros, quien);
  await guardarPlan(db, clave, plan);
  return plan;
}
async function guardarPlan(db: Db, clave: string, plan: PlanDelEnvio) {
  const { error } = await db.from("creditos_cobro_envios").update({ plan }).eq("clave", clave).eq("estado", "en_curso");
  if (error) throw new Error(`guardando el plan del envío ${clave}: ${error.message}`);
}
/** Antes de abonar, SIEMPRE: la foto de los abonos que el crédito ya tenía. */
async function fotoAntesDeAbonar(db: Db, clave: string, plan: PlanDelEnvio, ids: () => Promise<string[]>, credito: string) {
  if (plan.ids_antes[credito]) return;
  plan.ids_antes[credito] = await ids();
  await guardarPlan(db, clave, plan);
}
const MENSAJE_AMBIGUO = "Este cobro quedó a medias y no se puede saber solo si ya entró a la caja. "
  + "No lo vuelvas a enviar: lo revisa administración en Cuentas por cobrar.";

/**
 * Anota los abonos. El mismo abono de la caja no entra dos veces (índice único
 * por sucursal y número): si un intento anterior ya anotó alguno, se anotan los
 * demás de a uno en vez de perderlos todos.
 */
async function anotarAbonos(db: Db, filas: Record<string, unknown>[]): Promise<{ error: { message: string } | null }> {
  const { error } = await db.from("creditos_abonos_portal").insert(filas);
  if (!error || error.code !== "23505") return { error };
  let peor: { message: string } | null = null;
  for (const f of filas) {
    const { error: e } = await db.from("creditos_abonos_portal").insert(f);
    if (e && e.code === "23505") console.warn(`[creditos-erp] el abono ${f.erp_abono_id} ya estaba anotado`);
    else if (e) peor = e;
  }
  return { error: peor };
}

/**
 * Sólo cuando NADA llegó a la caja: deja reintentar con la misma clave.
 *
 * Un envío RETOMADO nunca se suelta (Revisión, 2026-12-21): la ejecución de
 * antes pudo abonar, y borrar la fila borra la marca y la foto con que se
 * sabe. El toque siguiente nacería «nuevo» y abonaría otra vez. Se queda
 * abierto: se retoma a los 10 minutos o lo resuelve administración.
 */
async function soltarEnvio(db: Db, clave: string, retomado: boolean) {
  if (retomado) {
    console.warn(`[creditos-erp] ${clave}: retomado, no se suelta`);
    return;
  }
  const { error } = await db.from("creditos_cobro_envios")
    .delete().eq("clave", clave).eq("estado", "en_curso");
  if (error) console.error(`[creditos-erp] soltando el envío ${clave}: ${error.message}`);
}

Deno.serve(conReporte("creditos-erp", async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const responder = (b: unknown, s = 200) => json(b, s, cors);

  try {
    const body = await req.json().catch(() => ({}));
    let accion = String(body.accion ?? "listar");

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    /* ── EL ANTICIPO CON TARJETA SE ABONA SOLO AL FACTURARSE (2026-11-23) ──
     *
     * La R-000203 de Salud 1: anticipo de $24.25 con tarjeta, «Enviar a caja»
     * mandó la preventa AL CONTADO y la caja la cobró otra vez con tarjeta —
     * el mismo voucher contado dos veces y ningún crédito al que abonar.
     * Ahora la preventa de una reserva con anticipo que no fue todo en
     * efectivo sale AL CRÉDITO (`preventa_preparar`), y cuando la caja la
     * factura, `preventas_cerrar_facturadas` pide este abono por el relevo
     * `aplicar-anticipo-facturado`. Entra con el secreto del circuito
     * fiscal, igual que el vale de efectivo en `operar-caja`, y SÓLO para una
     * factura AL CRÉDITO de esta sucursal con reservas pagadas sin abonar.
     * El crédito no lo elige nadie: es el de ESA factura, y va UN abono por
     * todo lo pagado de sus reservas (2026-12-26). */
    const anticipoAuto = accion === "aplicar_anticipo" && body.automatico === true;
    let quienAuto: Awaited<ReturnType<typeof requireActiveEmployeeUser>> = null;
    let facturaAuto: { id: number; erp: string } | null = null;
    if (anticipoAuto) {
      const secreto = secretoDeCircuito("fiscal");
      if (!secreto || req.headers.get("x-cierre-automatico") !== secreto) {
        return responder({ ok: false, error: "UNAUTHORIZED" }, 401);
      }
      const sala = Number(body.sala);
      const invoiceId = Number(body.sales_invoice_id);
      if (!Number.isInteger(invoiceId) || invoiceId <= 0) return responder({ ok: false, error: "Falta la factura." }, 400);
      const { data: si, error: errSi } = await supabase.from("sales_invoices")
        .select("id, erp_invoice_id, tipo_pago, branch_id, estado").eq("id", invoiceId).maybeSingle();
      if (errSi) return responder({ ok: false, error: errSi.message }, 503);
      // FINALIZADA es lo único que `venta_valida` cuenta como venta.
      if (!si || Number(si.branch_id) !== sala || si.tipo_pago !== "credito" || si.estado !== "FINALIZADA" || !si.erp_invoice_id) {
        return responder({ ok: false, error: "Esa factura no está al crédito en esta sucursal." }, 409);
      }
      /* Qué reservas faltan en ESA factura lo dice la base, estén listas o ya
       * amarradas a la venta. Firma quien envió la preventa o quien la amarró. */
      const { data: faltan, error: errF } = await supabase.rpc("anticipos_sin_abonar", { p_invoice: invoiceId });
      if (errF) return responder({ ok: false, error: errF.message }, 503);
      if (!faltan?.length) return responder({ ok: false, error: "Lo pagado de esa factura ya se abonó." }, 409);
      facturaAuto = { id: Number(si.id), erp: String(si.erp_invoice_id) };
      const { data: emp, error: errEmp } = await supabase.from("employees")
        .select("id, status, code, name").in("id", faltan.map((f: { firma: string | null }) => f.firma).filter(Boolean))
        .eq("status", "ACTIVO").limit(1).maybeSingle();
      if (errEmp) return responder({ ok: false, error: errEmp.message }, 503);
      if (!emp) return responder({ ok: false, error: "Quien facturó la reserva ya no está activo." }, 409);
      quienAuto = emp as NonNullable<typeof quienAuto>;
    }
    const quien = quienAuto ?? await requireActiveEmployeeUser(req, supabase);
    if (!quien) return responder({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);

    /* Módulo propio —`cuentas_por_cobrar`, la vista «Cuentas por cobrar»— y no
     * `caja_vales`: son dos preguntas distintas y las mira otra gente. Mirar la
     * cartera es `can_view`; abonar es MOVER el cajón, así que es `can_edit`.
     *
     * `pagar` también: es el cobro de hoy (un documento, uno o varios
     * créditos) y hasta el 2026-10-02 pasaba con `can_view` porque esta lista
     * sólo nombraba a `abonar`, que es el cobro viejo. Quien tenía la cartera
     * en sólo lectura —Supervisor/a de Ventas, en toda la red— podía cobrar en
     * cualquier sala mandando la petición a mano. La pantalla nunca le mostró
     * el botón; el freno real es éste. */
    const ESCRIBEN = ["abonar", "pagar"];
    /* Aplicar el anticipo de lo apartado a su factura al crédito (2026-10-20)
     * es parte del RETIRO en la caja, no del cobro de la cartera: lo hace
     * quien opera la caja, aunque no cobre créditos. */
    const [modulo, capacidad] = accion === "aplicar_anticipo"
      ? ["caja_vales", "can_edit"]
      : ESCRIBEN.includes(accion)
      ? ["cuentas_por_cobrar", "can_edit"]
      : ["cuentas_por_cobrar", "can_view"];
    // En automático lo autorizó el secreto y la preventa facturada de arriba.
    const permiso = anticipoAuto
      ? { puede: true, roto: null, alcanceTodo: true, emp: null } as Awaited<ReturnType<typeof permisoDeModulo>>
      : await permisoDeModulo(supabase, quien.id, modulo, capacidad as "can_view" | "can_edit");
    if (permiso.roto) return responder({ ok: false, error: permiso.roto }, 503);
    if (!permiso.puede) {
      return responder({ ok: false, error: capacidad === "can_edit"
        ? "No tienes permiso para cobrar créditos."
        : "No tienes permiso para ver las cuentas por cobrar." }, 403);
    }

    const mapa = (await sucursalesConCaja(supabase)).filter((e) => e.erpId !== 6);   // Bodega no vende al crédito

    // ── REFRESCAR HOY — la pantalla abierta relee los créditos del día ────
    //
    // «Se vendió al crédito y se quería abonar en el mismo momento» (usuario,
    // 2-oct): el cron de cada 10 min dejaba hasta 10 minutos sin ver el crédito
    // recién vendido. Ahora la pantalla lo pide al abrirse, cada minuto mientras
    // está a la vista, y cuando una búsqueda no encuentra nada.
    //
    // Va ANTES del login a propósito: lo normal es que otra pantalla de la misma
    // sala ya haya leído hace menos de un minuto, y entonces no se toca la caja
    // en absoluto. El tope lo decide la BASE (`creditos_tomar_lectura`, atómico)
    // y es por sala, no por persona: diez pantallas abiertas cuestan lo mismo
    // que una. La búsqueda sin resultado usa un tope corto —es el caso «lo
    // acaban de vender»— y es rara, así que no mueve el número.
    if (accion === "refrescar_hoy") {
      const tope = body.motivo === "busqueda" ? 10 : 60;
      const salas = permiso.alcanceTodo
        ? (body.sala ? mapa.filter((e) => e.branchId === Number(body.sala)) : mapa)
        : mapa.filter((e) => e.branchId === Number(permiso.emp?.branch_id));
      const hoy = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);

      let cookie: string | null = null;
      const filas: Record<string, unknown>[] = [];
      const leidas: number[] = [];
      const fallidas: string[] = [];
      for (const { branchId, erpId } of salas) {
        const { data: toca, error: eToca } = await supabase.rpc("creditos_tomar_lectura",
          { p_branch_id: branchId, p_segundos: tope });
        if (eToca) { fallidas.push(`sucursal ${branchId}: ${eToca.message}`); continue; }
        if (!toca) continue;
        try {
          if (!cookie) {
            const { username, password } = getCortesCreds();
            cookie = await getSessionCookie(username, password);
          }
          // En serie: la sucursal vive en la SESIÓN del origen.
          for (const c of await creditosDeLaSala(cookie, erpId, hoy, hoy)) filas.push({ ...c, branch_id: branchId });
          leidas.push(branchId);
        } catch (e) {
          fallidas.push(`sucursal ${branchId}: ${(e as Error).message}`);
        }
      }

      let cambiadas = 0;
      if (filas.length) {
        const { data, error } = await supabase.rpc("sync_creditos_batch", { p_filas: filas });
        if (error) {
          console.error("[creditos-erp] refrescar_hoy:", error.message);
          return responder({ ok: false, error: "No se pudo guardar la lectura." }, 500);
        }
        const r = Array.isArray(data) ? data[0] : data;
        cambiadas = Number(r?.cambiadas ?? 0);
      }
      if (fallidas.length) console.error("[creditos-erp] refrescar_hoy:", fallidas.join(" · "));

      // Cuándo se leyó por última vez cada sala que mira esta pantalla —leyera
      // ésta o la de otra persona—, para que el sello de «actualizado hace…»
      // diga la verdad.
      const { data: sellos, error: errSellos } = await supabase.from("creditos_lectura_sala")
        .select("leido_el").in("branch_id", salas.map((s) => s.branchId))
        .order("leido_el", { ascending: true }).limit(1);
      if (errSellos) console.error("[creditos-erp] sello de lectura:", errSellos.message);
      return responder({
        ok: fallidas.length === 0, leidas: leidas.length, cambiadas,
        leido_el: sellos?.[0]?.leido_el ?? null,
      });
    }

    const { username, password } = getCortesCreds();
    const cookie = await getSessionCookie(username, password);

    // ── LISTAR ───────────────────────────────────────────────────────────
    if (accion === "listar") {
      const desde = String(body.desde ?? "2025-01-01");
      const hasta = String(body.hasta ?? new Date().toISOString().slice(0, 10));
      /* Con alcance de una sala se lee SÓLO la suya. El navegador manda `sala`,
       * pero quien decide es el permiso: sin esto, cambiar un número en la
       * petición mostraría la cartera de otra sucursal. */
      const salas = permiso.alcanceTodo
        ? (body.sala ? mapa.filter((e) => e.branchId === Number(body.sala)) : mapa)
        : mapa.filter((e) => e.branchId === Number(permiso.emp?.branch_id));
      if (!salas.length) return responder({ ok: true, creditos: [] });

      const creditos: unknown[] = [];
      for (const { branchId, erpId } of salas) {
        // En serie y no en paralelo: la sucursal vive en la SESIÓN del origen,
        // así que dos lecturas a la vez se pisarían la sala y devolverían la
        // cartera equivocada sin dar ningún error.
        const filas = await creditosDeLaSala(cookie, erpId, desde, hasta);
        for (const c of filas) creditos.push({ ...c, branch_id: branchId });
      }
      return responder({ ok: true, creditos });
    }

    // ── PEDIR CORRECCIÓN — anular o corregir un abono ya cobrado ─────────
    //
    // «Si se quiere editar un abono, no permite; que sea como solicitud a
    // supervisor» (usuario, 2-sep). Quien cobró NO puede deshacerlo: un abono
    // ya aplicado es dinero, y borrarlo en silencio es justamente lo que la
    // bitácora existe para impedir.
    //
    // Un tipo solo, `ABONO_CREDITO_CHANGE`, con el qué adentro del `metadata`:
    // anular y corregir son la misma pregunta —«esto quedó mal, arréglalo»— y
    // separarlas obligaría a duplicar el enrutador de aprobadores por una
    // diferencia que sólo importa al aplicarla.
    if (accion === "pedir_correccion") {
      const sala = Number(body.sala);
      const credito = String(body.credito ?? "").trim();
      const abonoErp = String(body.abonoErp ?? "").trim();
      const que = String(body.que ?? "");
      const motivo = String(body.motivo ?? "").trim();

      /* Con alcance de una sala, sólo se piden correcciones de la PROPIA. Sin
       * esto, cambiar el número en la petición dejaba pedir la anulación de un
       * abono de otra sucursal — la decide un supervisor, pero la solicitud no
       * tendría que poder existir. Mismo freno que `historial` y `pagar`. */
      if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== sala) {
        return responder({ ok: false, error: "Ese crédito es de otra sucursal." }, 403);
      }
      if (!["ANULAR", "MONTO", "FORMA"].includes(que)) {
        return responder({ ok: false, error: "No se dijo qué corregir." }, 400);
      }
      if (!abonoErp) return responder({ ok: false, error: "Falta el abono." }, 400);
      if (motivo.length < 5) {
        return responder({ ok: false, error: "Escribe por qué hay que corregirlo." }, 400);
      }
      if (que === "MONTO" && !(Number(body.montoNuevo) > 0)) {
        return responder({ ok: false, error: "Falta el monto nuevo." }, 400);
      }
      if (que === "FORMA" && !FORMAS.includes(String(body.formaNueva))) {
        return responder({ ok: false, error: "Esa forma de pago no se acepta." }, 400);
      }

      /* Una sola solicitud viva por abono. Sin esto, dos personas piden lo
       * mismo, un supervisor aprueba las dos, y el abono se borra una vez y la
       * segunda corrección se aplica sobre un abono que ya no existe. */
      const { data: yaHay, error: eYaHay } = await supabase.from("approval_requests")
        .select("id").eq("type", "ABONO_CREDITO_CHANGE").eq("status", "PENDING")
        .eq("metadata->>abono_erp", abonoErp).maybeSingle();
      /* Nunca descartar el error de un query. Si esta lectura falla en silencio
       * el freno desaparece: dos solicitudes vivas sobre el mismo abono, y la
       * segunda se aplicaría sobre un abono que la primera ya borró. */
      if (eYaHay) throw new Error(`buscando solicitudes vivas: ${eYaHay.message}`);
      if (yaHay) {
        return responder({ ok: false, error: "Ya hay una solicitud pendiente sobre ese abono." }, 409);
      }

      const { data: sol, error: eSol } = await supabase.from("approval_requests").insert({
        type: "ABONO_CREDITO_CHANGE",
        employee_id: quien.id,
        status: "PENDING",
        note: motivo,
        metadata: {
          branch_id: sala, credito_erp: credito, abono_erp: abonoErp,
          que,
          monto_actual: body.montoActual ?? null,
          monto_nuevo: que === "MONTO" ? Number(body.montoNuevo) : null,
          forma_actual: body.formaActual ?? null,
          forma_nueva: que === "FORMA" ? String(body.formaNueva) : null,
          documento_nuevo: body.documentoNuevo ?? null,
          fecha_documento: body.fechaDocumento ?? null,
          pos: body.pos ?? null,
          comprobante_url: body.comprobanteUrl ?? null,
          lectura: body.lectura ?? null,
          cliente: body.cliente ?? null,
        },
      }).select("id").single();
      if (eSol) {
        /* 23505 es el índice único `approval_requests_un_abono_pendiente`: otra
         * persona pidió lo mismo entre la comprobación de arriba y este insert.
         * La ventana es estrecha y real, y por eso la garantía vive en la base
         * y no en el `if`. Acá sólo se traduce a algo que se pueda leer. */
        if (String((eSol as { code?: string }).code) === "23505") {
          return responder({ ok: false, error: "Ya hay una solicitud pendiente sobre ese abono." }, 409);
        }
        throw new Error(`creando la solicitud: ${eSol.message}`);
      }
      return responder({ ok: true, solicitud: sol.id });
    }

    // ── APLICAR una corrección ya aprobada ───────────────────────────────
    //
    // Editar es BORRAR y volver a abonar, decidido por el usuario y por lo que
    // el origen permite: su panel abona y borra, no edita. Deja dos renglones
    // en el historial de allá, y eso es la verdad — un abono corregido no es el
    // mismo abono.
    if (accion === "aplicar_correccion") {
      const solId = String(body.solicitud ?? "");
      if (!solId) return responder({ ok: false, error: "Falta la solicitud." }, 400);

      const { data: sol, error: eSol } = await supabase.from("approval_requests")
        .select("id, type, status, metadata, employee_id, note")
        .eq("id", solId).maybeSingle();
      if (eSol) throw new Error(`leyendo la solicitud: ${eSol.message}`);
      if (!sol) return responder({ ok: false, error: "Esa solicitud no existe." }, 404);
      if (sol.type !== "ABONO_CREDITO_CHANGE") {
        return responder({ ok: false, error: "Esa solicitud no es de un abono." }, 400);
      }
      if (sol.status !== "PENDING") {
        return responder({ ok: false, error: "Esa solicitud ya se resolvió." }, 409);
      }
      /* Quien pidió no puede aprobarse a sí mismo, salvo que su cargo sea
       * superusuario (usuario, 2026-12-30), y entonces queda anotado. La policy
       * no alcanza: la escritura la hace esta función con la llave del servidor,
       * que no pasa por RLS. */
      const esPropia = String(sol.employee_id) === String(quien.id);
      const freno = await frenoDeLoPropio(supabase, sol.employee_id, quien.id);
      if (freno) return responder({ ok: false, error: freno.error }, freno.status);

      const meta = (sol.metadata ?? {}) as Record<string, unknown>;
      const sala = Number(meta.branch_id);
      const credito = String(meta.credito_erp ?? "");
      const abonoErp = String(meta.abono_erp ?? "");
      const que = String(meta.que ?? "");
      const entrada = mapa.find((e) => e.branchId === sala);
      if (!entrada) return responder({ ok: false, error: "Esa sucursal no está configurada." }, 400);

      const permisoDecidir = await permisoDeModulo(
        supabase, quien.id, "requests_cuentas_por_cobrar", "can_approve");
      if (permisoDecidir.roto) return responder({ ok: false, error: permisoDecidir.roto }, 503);
      if (!permisoDecidir.puede) {
        return responder({ ok: false, error: "No tienes permiso para decidir esto." }, 403);
      }

      /* Quien decide, sólo sobre SU sala si su permiso de aprobar es de una
       * sala. Hoy aprueban sólo cargos de toda la red, así que no frena a nadie
       * — está para el día que se le dé el permiso a un cargo de sala: sin
       * esto, borraría o aplicaría abonos en la caja de otra sucursal. */
      if (!permisoDecidir.alcanceTodo && Number(permisoDecidir.emp?.branch_id) !== sala) {
        return responder({ ok: false, error: "Esa solicitud es de otra sucursal." }, 403);
      }

      /* 0. Una solicitud = UNA corrección en la caja (2026-12-17, revisión).
       * Mirar `status = PENDING` no frenaba dos aprobaciones casi juntas
       * (doble toque, portal y teléfono): las dos leían PENDING, las dos
       * borraban, y `quitar` devuelve el monto lo haya borrado o no — la
       * mecánica del 15-sep (crédito 2405). Ahora se RECLAMA en la base antes
       * de tocar nada: quien no lo gana no escribe. Un reclamo muerto (>10 min)
       * se retoma, y la relectura de abajo ve si el abono ya se había borrado. */
      const claveCorreccion = `correccion:${solId}`;
      const tomaCorr = await tomarEnvio(supabase, claveCorreccion, sala, String(quien.id));
      if (!tomaCorr.tomado) {
        if (tomaCorr.estado === "hecho" && tomaCorr.respuesta) return responder(tomaCorr.respuesta);
        return responder({ ok: false, error: tomaCorr.estado === "hecho"
          ? "Esa solicitud ya se resolvió."
          : "Esa corrección se está aplicando ahora. Espera un minuto y revisa." }, 409);
      }
      /* Mientras no se borró nada en la caja, el reclamo se suelta para poder
       * reintentar; una vez borrado —o cerrada la solicitud—, queda hecho con
       * su respuesta. */
      let borradoEnCaja = false;
      const contestarCorr = async (b: Record<string, unknown>, st = 200) => {
        if (borradoEnCaja || (st === 200 && b.ok)) await terminarEnvio(supabase, claveCorreccion, b);
        else await soltarEnvio(supabase, claveCorreccion, Boolean(tomaCorr.retomado));
        return responder(b, st);
      };
      try {
      // Pidió y aprobó la misma persona: sin poder anotarlo, no se toca la caja.
      if (esPropia && !await anotarAprobacionPropia(supabase, {
        quien, solicitud: solId, sala, motivo: sol.note ?? null, meta, retomado: Boolean(tomaCorr.retomado),
      })) {
        return await contestarCorr({
          ok: false,
          // Retomada, el intento anterior pudo borrar el abono: no se afirma nada.
          error: tomaCorr.retomado
            ? "No se pudo dejar anotado. Espera unos minutos y revisa el abono antes de intentar otra vez."
            : "No se pudo dejar anotado que la pediste y la apruebas tú. No se aplicó nada: intenta de nuevo.",
        }, 503);
      }
      /* 1. ¿El abono TODAVÍA está? Si ya no está, no hay nada que corregir.
       *
       * ⚠️ **El borrado del origen NO se puede repetir.** `quitar` lleva el
       * `monto` y se lo devuelve al saldo del crédito **lo haya borrado o no**:
       * mandarlo dos veces sobre el mismo abono descuenta dos veces, y el
       * origen contesta «Success» las dos. Medido el 15-sep en el crédito 2405
       * de Salud 3: se aprobó TRES veces —la solicitud no se cerraba, ver
       * `resolved_at` más abajo— y el crédito quedó debiendo $20.85 sobre una
       * deuda real de $6.95, con el abonado en −$13.90.
       *
       * Cerrar bien la solicitud ya evita esa repetición. Esto es el segundo
       * cerrojo, y existe porque el primero falló: que no se le cobre de más a
       * un cliente no puede depender de que otra escritura no falle. Con el
       * abono ausente se cierra la solicitud y NO se escribe nada en la caja
       * —ni el borrado ni el abono nuevo—, porque no se puede distinguir «ya se
       * aplicó» de «lo borraron a mano», y de los dos errores posibles, cobrar
       * dos veces es el que no se deshace. */
      const antesDeBorrar = await abonosDelCredito(cookie, entrada.erpId, credito);
      const abonoPresente = antesDeBorrar.some((a) => a.erp_id === abonoErp);

      /* La reposición de ESTA solicitud que dejó un intento anterior
       * (2026-12-17, revisión). Se crea ANTES de borrar, así que si la función
       * murió en medio queda acá: con el abono viejo todavía en la caja no se
       * borró nada y se descarta; sin él, el borrado ocurrió y la reposición
       * la sigue el portal solo. */
      const { data: previa, error: ePrevia } = await supabase.from("creditos_abonos_por_reponer")
        .select("id, datos").eq("solicitud_id", solId)
        .is("repuesto_at", null).is("cerrado_at", null).maybeSingle();
      if (ePrevia) throw new Error(`leyendo la reposición anterior: ${ePrevia.message}`);
      if (previa && abonoPresente) {
        const { error: eDesc } = await supabase.from("creditos_abonos_por_reponer")
          .delete().eq("id", previa.id).is("repuesto_at", null);
        if (eDesc) throw new Error(`descartando la reposición anterior: ${eDesc.message}`);
      }
      if (previa && !abonoPresente) {
        const viejoPrevio = ((previa.datos ?? {}) as Record<string, unknown>).viejo as Record<string, unknown> | null;
        if (viejoPrevio?.id != null) {
          const { error: eAn } = await supabase.from("creditos_abonos_portal")
            .update({ anulado_at: new Date().toISOString(), anulado_por: quien.id })
            .eq("id", viejoPrevio.id).is("anulado_at", null);
          if (eAn) console.error("[creditos-erp] anulando el abono del portal (retomado):", eAn.message);
        }
        const { error: eCerr } = await supabase.from("approval_requests")
          .update({ status: "APPROVED", approver_id: quien.id })
          .eq("id", solId).eq("status", "PENDING");
        if (eCerr) console.error("[creditos-erp] cerrando la solicitud (retomada):", eCerr.message);
        borradoEnCaja = true;
        return await contestarCorr({
          ok: true, que, nuevo: null,
          aviso: "Esta corrección había quedado a medias: el abono viejo ya se borró y el nuevo "
               + "lo pone el portal solo, cada 10 minutos. No lo abones a mano.",
        });
      }

      if (!abonoPresente) {
        /* Un reclamo retomado con el abono ausente y sin reposición: no se
         * sabe si lo borró el intento muerto o una persona. Cerrarlo como «ya
         * no estaba» podía dejar al cliente debiendo de más sin que nadie lo
         * supiera; se dice en rojo. Con la reposición creada antes de borrar,
         * esto ya no lo puede causar una corrección del portal. */
        if (tomaCorr.retomado && que !== "ANULAR") {
          borradoEnCaja = true;
          return await contestarCorr({
            ok: false,
            error: "Esta corrección quedó a medias y el abono viejo ya no está en la caja. "
                 + "NO la apruebes de nuevo: avísale a Soporte para revisar el crédito.",
          }, 500);
        }
        /* Era una anulación y el abono ya no está: el resultado es el pedido.
         * La fila del portal se anula igual, o el corte lo seguiría contando
         * como efectivo cobrado (2026-12-17, revisión). Misma búsqueda que 1c:
         * por su número en la caja; si no lo tiene, por monto, la más reciente. */
        if (que === "ANULAR") {
          let filaPortal: { id: unknown } | null = null;
          const { data: porNum, error: eN } = await supabase.from("creditos_abonos_portal")
            .select("id").eq("branch_id", sala).eq("credito_erp", credito)
            .eq("erp_abono_id", abonoErp).is("anulado_at", null).limit(1);
          if (eN) throw new Error(`leyendo el abono del portal: ${eN.message}`);
          filaPortal = (porNum ?? [])[0] ?? null;
          if (!filaPortal) {
            const { data: porMonto, error: eM } = await supabase.from("creditos_abonos_portal")
              .select("id").eq("branch_id", sala).eq("credito_erp", credito)
              .is("erp_abono_id", null).is("anulado_at", null).eq("monto", Number(meta.monto_actual))
              .order("created_at", { ascending: false }).limit(1);
            if (eM) throw new Error(`leyendo el abono del portal: ${eM.message}`);
            filaPortal = (porMonto ?? [])[0] ?? null;
          }
          if (filaPortal?.id != null) {
            const { error: eAn } = await supabase.from("creditos_abonos_portal")
              .update({ anulado_at: new Date().toISOString(), anulado_por: quien.id })
              .eq("id", filaPortal.id).is("anulado_at", null);
            if (eAn) console.error("[creditos-erp] anulando el abono del portal (ya no estaba):", eAn.message);
          }
        }
        const { error: eYaEstaba } = await supabase.from("approval_requests")
          .update({ status: "APPROVED", approver_id: quien.id })
          .eq("id", solId).eq("status", "PENDING");
        if (eYaEstaba) {
          console.error("[creditos-erp] cerrando una ya aplicada:", eYaEstaba.message);
          return await contestarCorr({
            ok: false,
            error: "Ese abono ya no estaba en la caja y la solicitud no se pudo cerrar. "
                 + "NO la apruebes de nuevo: avísale a Soporte.",
          }, 500);
        }
        return await contestarCorr({
          ok: true,
          que,
          nuevo: null,
          aviso: "Ese abono ya no estaba en la caja, así que no se volvió a tocar nada. "
               + "La solicitud queda cerrada.",
        });
      }

      /* 1a. Una corrección anterior de este crédito todavía no se repuso: otra
       * encima confundiría las dos reposiciones (2026-12-17). */
      if (await reposicionPendiente(supabase, sala, credito)) {
        return await contestarCorr({ ok: false, error: `${MENSAJE_PENDIENTE} No se tocó nada.` }, 409);
      }

      /* 1b. Antes de borrar, todo lo que puede hacer fallar al abono NUEVO
       * (2026-12-17). Borrar no se deshace: si el nuevo no va a entrar, mejor
       * no tocar nada. La caja ya respondió (la lectura de arriba). */
      if (que !== "ANULAR") {
        const montoPedido = que === "MONTO" ? Number(meta.monto_nuevo) : Number(meta.monto_actual);
        const formaPedida = que === "FORMA" ? String(meta.forma_nueva) : String(meta.forma_actual ?? "Efectivo");
        if (!(montoPedido > 0)) {
          return await contestarCorr({ ok: false, error: "El monto nuevo no es válido. No se tocó nada." }, 400);
        }
        if (!FORMAS.includes(formaPedida)) {
          return await contestarCorr({ ok: false, error: "Esa forma de pago no se acepta. No se tocó nada." }, 400);
        }
        const { data: vivo, error: eVivo } = await supabase.from("creditos_de_clientes")
          .select("saldo").eq("branch_id", sala).eq("credito_erp", credito).maybeSingle();
        if (eVivo) throw new Error(`leyendo el saldo del crédito: ${eVivo.message}`);
        const cabe = vivo?.saldo == null ? null
          : Number(vivo.saldo) + Number(meta.monto_actual || 0) + 0.005;
        if (cabe != null && montoPedido > cabe) {
          return await contestarCorr({
            ok: false,
            error: `El monto nuevo ($${montoPedido.toFixed(2)}) es mayor que lo que debía el crédito `
                 + `($${(cabe - 0.005).toFixed(2)}). No se tocó nada.`,
          }, 409);
        }
      }

      /* 1c. La fila del portal de ESTE abono, leída antes de borrar
       * (2026-12-17). Se busca por su número en la caja; sólo si la fila es
       * vieja y no lo tiene, por monto, y entonces la más reciente.
       *
       * ⚠️ Hasta hoy se anulaba con «mismo crédito y mismo monto», y los
       * créditos se pagan en cuotas iguales: corregir una cuota anulaba TODAS
       * las de ese monto, y el corte perdía el efectivo de las otras. Y se
       * leía después de borrar: si la función moría en medio, el reintento
       * anotaba la fila sin fecha ni cobrador. */
      const COLS_VIEJO = "id, pago_id, factura_erp, cliente, saldo_antes, abonado_por, created_at, fecha_documento, pos_proveedor, comprobante_url, detalle";
      let viejo: Record<string, unknown> | null = null;
      {
        const { data: porNumero, error: e1 } = await supabase.from("creditos_abonos_portal")
          .select(COLS_VIEJO).eq("branch_id", sala).eq("credito_erp", credito)
          .eq("erp_abono_id", abonoErp).is("anulado_at", null).limit(1);
        if (e1) throw new Error(`leyendo el abono del portal: ${e1.message}`);
        viejo = (porNumero ?? [])[0] ?? null;
        if (!viejo) {
          const { data: porMonto, error: e2 } = await supabase.from("creditos_abonos_portal")
            .select(COLS_VIEJO).eq("branch_id", sala).eq("credito_erp", credito)
            .is("erp_abono_id", null).is("anulado_at", null).eq("monto", Number(meta.monto_actual))
            .order("created_at", { ascending: false }).limit(1);
          if (e2) throw new Error(`leyendo el abono del portal: ${e2.message}`);
          viejo = (porMonto ?? [])[0] ?? null;
        }
      }

      /* 1d. La reposición se GUARDA ANTES de borrar (2026-12-17, revisión).
       * Entre borrar y guardarla hay dos llamadas lentas a la caja: si la
       * función moría ahí, el abono se perdía sin rastro. Nace con el abono
       * viejo en la lista de «los que había» y con su número en
       * `datos.abono_viejo_erp`: mientras siga en la caja, el reintento no
       * repone nada. */
      let porReponer: PorReponer | null = null;
      if (que !== "ANULAR") {
        porReponer = {
          solicitud_id: solId,
          branch_id: sala,
          credito_erp: credito,
          monto: Number((que === "MONTO" ? Number(meta.monto_nuevo) : Number(meta.monto_actual)).toFixed(2)),
          forma: que === "FORMA" ? String(meta.forma_nueva) : String(meta.forma_actual ?? "Efectivo"),
          documento: String(meta.documento_nuevo ?? "") || null,
          ids_tras_borrar: antesDeBorrar.map((a) => String(a.erp_id ?? "")).filter(Boolean),
          datos: {
            cliente: meta.cliente ?? null,
            fecha_documento: meta.fecha_documento ?? null,
            comprobante_url: meta.comprobante_url ?? null,
            lectura: meta.lectura ?? null,
            pos: meta.pos ?? null,
            solicitante: sol.employee_id ?? null,
            viejo,
            abono_viejo_erp: abonoErp,
          },
        };
        const { data: fila, error: eFila } = await supabase.from("creditos_abonos_por_reponer")
          .insert({ ...porReponer, ultimo_intento_at: new Date().toISOString() })
          .select("id").single();
        if (eFila) {
          return await contestarCorr({
            ok: false,
            error: eFila.code === "23505"
              ? `${MENSAJE_PENDIENTE} No se tocó nada.`
              : "No se pudo preparar la corrección. No se tocó nada.",
          }, eFila.code === "23505" ? 409 : 503);
        }
        porReponer.id = Number(fila.id);
      }

      // 2. Borrarlo, y COMPROBARLO releyendo: el origen contesta «Success»
      //    aunque no haya borrado nada, así que su palabra no prueba.
      borradoEnCaja = true;   // desde acá la caja pudo cambiar: el reclamo ya no se suelta
      const dijoQueSi = await quitarAbonoDelOrigen(
        cookie, entrada.erpId, abonoErp, credito, Number(meta.monto_actual) || 0);
      const quedan = await abonosDelCredito(cookie, entrada.erpId, credito);
      if (quedan.some((a) => a.erp_id === abonoErp)) {
        if (porReponer?.id) {
          const { error: eNo } = await supabase.from("creditos_abonos_por_reponer")
            .update({ cerrado_at: new Date().toISOString(), cerrado_por: quien.id,
                      cierre_nota: "No se llegó a borrar el abono viejo: no hay nada que reponer." })
            .eq("id", porReponer.id);
          if (eNo) console.error("[creditos-erp] cerrando la reposición sin borrado:", eNo.message);
        }
        return await contestarCorr({
          ok: false,
          error: dijoQueSi
            ? "El sistema de la caja dijo que lo borró, pero el abono sigue ahí."
            : "No se pudo borrar el abono.",
        }, 502);
      }

      /* 3. Si era una corrección, se vuelve a abonar con los datos nuevos.
       *
       * Lo que hay que reponer ya quedó guardado en 1d, antes de borrar: el
       * viejo ya se borró y la caja no tiene «restaurar». Si el abono nuevo no
       * entra —o la función muere a medio camino—, esa fila lo deja anotado y
       * `sync-creditos` lo reintenta cada 10 minutos, releyendo antes para no
       * abonar dos veces. A los 30 minutos sin reponer, avisa a quien aprueba. */
      let nuevo: Record<string, unknown> | null = null;
      let reponerError: string | null = null;
      if (porReponer) {
        // Ya borrado: la lista de lo que hay es la de después de borrar.
        porReponer.ids_tras_borrar = quedan.map((a) => String(a.erp_id ?? "")).filter(Boolean);
        const { error: eIds } = await supabase.from("creditos_abonos_por_reponer")
          .update({ ids_tras_borrar: porReponer.ids_tras_borrar }).eq("id", porReponer.id);
        if (eIds) console.error("[creditos-erp] guardando los abonos tras borrar:", eIds.message);

        const r = await reponerEnLaCaja(supabase, cookie, entrada.erpId, porReponer);
        if (r.ok) nuevo = { id_abono_credito: r.erpAbonoId };
        else {
          reponerError = r.error;
          console.error(`[creditos-erp] reponer abono credito=${credito}: ${r.error}`);
        }
        if (porReponer.id) {
          const { error: eMarca } = await supabase.from("creditos_abonos_por_reponer")
            .update(r.ok
              // `repuesto_at` va recién cuando el cobro quede anotado (abajo).
              ? { intentos: 1, erp_abono_id: r.erpAbonoId, ultimo_error: null }
              : { intentos: 1, ultimo_error: (reponerError ?? "").slice(0, 500) })
            .eq("id", porReponer.id);
          if (eMarca) console.error("[creditos-erp] marcando el abono por reponer:", eMarca.message);
        }
        if (!r.ok && !porReponer.id) {
          /* Sin la fila de respaldo, nadie lo va a reintentar: se dice en rojo,
           * como antes, para que alguien lo abone a mano. */
          return await contestarCorr({
            ok: false,
            error: `Se borró el abono viejo pero NO se pudo poner el nuevo de `
                 + `$${porReponer.monto.toFixed(2)}. Ese abono hay que rehacerlo a mano en la caja.`,
          }, 502);
        }
      }

      /* 4. Cerrar la solicitud y dejar el rastro del lado del portal.
       *
       * ⚠️ Esto escribía además `resolved_at`, que en `approval_requests` **no
       * existe** — sus columnas de cierre son `status`, `approver_id`,
       * `approver_note` y `updated_at`, que es como cierran `operar-caja` y las
       * otras tres. PostgREST rechaza el UPDATE ENTERO con PGRST204 cuando una
       * sola columna no está, así que el cierre no se escribía nunca; y como el
       * error sólo iba a consola, la corrección se aplicaba y la solicitud
       * seguía PENDING. Es la misma familia que el borrado de arriba: una
       * escritura que falla sin que nadie se entere.
       *
       * Su fallo NO se traga: acá el abono ya se borró y no hay «restaurar», así
       * que una solicitud que queda pendiente es una que alguien va a aprobar de
       * nuevo — y si era MONTO o FORMA, el segundo intento vuelve a abonar. */
      const { error: eCerrar } = await supabase.from("approval_requests")
        .update({ status: "APPROVED", approver_id: quien.id })
        .eq("id", solId).eq("status", "PENDING");
      if (eCerrar) console.error("[creditos-erp] cerrando la solicitud:", eCerrar.message);

      /* El abono del portal se marca anulado —el trigger recalcula la fecha del
       * último abono— y, si hubo uno nuevo, se anota como otra fila. No se EDITA
       * la vieja: la bitácora dice lo que pasó, no lo que hubiera querido.
       *
       * ⚠️ Hasta el 2026-09-22 esto sólo anulaba: el comentario ya prometía la
       * fila nueva y el código nunca la escribía. La corrección del 19-sep
       * (crédito 2365 de Salud 1, $19.40 de efectivo a transferencia) dejó el
       * crédito pagado en la caja y, en el portal, un único abono ANULADO. Con
       * una corrección de MONTO en efectivo el daño es de plata: el corte de ese
       * día pierde el efectivo del esperado —`creditos_abonos_portal` es lo que
       * lee `cobros_portal_en_efectivo`— y anuncia un sobrante que nadie hizo.
       *
       * La fila nueva copia de la vieja lo que no cambió, **incluida la fecha**:
       * el cobro ocurrió ese día, con otro monto o por otra vía, y es ese corte
       * el que lo tiene que contar. */
      if (viejo?.id != null) {
        const { error: eAnular } = await supabase.from("creditos_abonos_portal")
          .update({ anulado_at: new Date().toISOString(), anulado_por: quien.id })
          .eq("id", viejo.id).is("anulado_at", null);
        if (eAnular) console.error("[creditos-erp] anulando el abono del portal:", eAnular.message);
      }

      /* La fila nueva. Sólo con ella anotada se da por repuesto: si falla,
       * `sync-creditos` la retoma (ve el abono en la caja y lo anota). */
      if (porReponer && nuevo) {
        const eNuevo = await anotarAbonoRepuesto(supabase, porReponer, String(nuevo.id_abono_credito));
        if (eNuevo) console.error("[creditos-erp] anotando el abono corregido:", eNuevo);
        if (porReponer.id) {
          const { error: eMarca } = await supabase.from("creditos_abonos_por_reponer")
            .update(eNuevo
              ? { ultimo_error: `Entró en la caja pero no se anotó: ${eNuevo}`.slice(0, 500) }
              : { repuesto_at: new Date().toISOString() })
            .eq("id", porReponer.id);
          if (eMarca) console.error("[creditos-erp] marcando el abono repuesto:", eMarca.message);
        }
      }

      // Refrescar el espejo para que la pantalla no muestre el saldo viejo.
      try {
        const { data: enEspejo, error: eLee } = await supabase.from("creditos_de_clientes")
          .select("fecha").eq("branch_id", sala).eq("credito_erp", credito).maybeSingle();
        if (eLee) console.error(`[creditos-erp] espejo lee: ${eLee.message}`);
        if (enEspejo?.fecha) {
          const filas = await creditosDeLaSala(cookie, entrada.erpId,
            String(enEspejo.fecha), String(enEspejo.fecha));
          // El error NO se descarta: si el espejo no se refresca, la pantalla
          // sigue mostrando el saldo VIEJO de un crédito que ya se corrigió, y
          // eso se ve exactamente igual que un saldo bueno. No lanza —la
          // corrección ya ocurrió y no se deshace por esto— pero queda anotado.
          const { error: eEspejo } = await supabase.rpc("sync_creditos_batch",
            { p_filas: filas.map((c) => ({ ...c, branch_id: sala })) });
          if (eEspejo) console.error(`[creditos-erp] espejo tras corregir: ${eEspejo.message}`);
        }
      } catch (e) {
        console.error(`[creditos-erp] espejo tras corregir: ${(e as Error).message}`);
      }

      /* Se contesta en rojo, pero recién acá: el rastro de arriba —marcar el
       * abono anulado y refrescar el espejo— tiene que escribirse igual, porque
       * en la caja la corrección ya ocurrió. Lo que NO puede pasar es que la
       * pantalla diga «aprobada» sobre una solicitud que sigue pendiente. */
      if (eCerrar) {
        return await contestarCorr({
          ok: false,
          error: "El abono se corrigió en la caja, pero la solicitud no se pudo "
               + "cerrar. NO la apruebes de nuevo: avísale a Soporte.",
        }, 500);
      }

      if (porReponer && !nuevo) {
        return await contestarCorr({
          ok: true, que, nuevo: null,
          aviso: `Se borró el abono viejo, pero el nuevo de $${porReponer.monto.toFixed(2)} todavía no `
               + "entró en la caja. El portal lo reintenta solo cada 10 minutos. Si en 30 minutos "
               + "no entra, avisa a supervisión para abonarlo a mano y después cerrarlo en Cuentas por "
               + "cobrar con el número del abono. Antes de eso, no lo abones a mano.",
        });
      }
      return await contestarCorr({ ok: true, que, nuevo });
      } catch (e) {
        // Sin borrar nada, se puede reintentar; con algo borrado, el reclamo
        // queda y a los 10 minutos se retoma releyendo la caja.
        if (!borradoEnCaja) await soltarEnvio(supabase, claveCorreccion, Boolean(tomaCorr.retomado));
        throw e;
      }
    }

    // ── RESOLVER un pago con «Otro», crédito por crédito ─────────────────
    //
    // «En la solicitud se debe poder confirmar individualmente si van más de 1
    // cuenta a abonar, si se rechaza 1 o más con motivo» (usuario, 2-sep). Una
    // liquidación del ISSS puede cubrir tres créditos y que dos correspondan y
    // el tercero no — resolverla en bloque obligaría a rechazar los tres.
    //
    // Aprobar sólo CONFIRMA: el abono ya se aplicó cuando la sala lo registró.
    // Rechazar lo DESHACE en el sistema de la caja y le devuelve el saldo al
    // crédito. Eso se puede desde hoy: la acción de borrado se auditó esta
    // mañana y el portal comprueba releyendo, porque el origen contesta
    // «Success» aunque no haya borrado nada.
    if (accion === "resolver_otro") {
      const solId = String(body.solicitud ?? "");
      const decisiones: { credito: string; decision: string; motivo?: string }[] =
        Array.isArray(body.decisiones) ? body.decisiones : [];
      if (!solId) return responder({ ok: false, error: "Falta la solicitud." }, 400);
      if (!decisiones.length) return responder({ ok: false, error: "No se decidió nada." }, 400);

      const { data: sol, error: eSol } = await supabase.from("approval_requests")
        .select("id, type, status, metadata, employee_id")
        .eq("id", solId).maybeSingle();
      if (eSol) throw new Error(`leyendo la solicitud: ${eSol.message}`);
      if (!sol) return responder({ ok: false, error: "Esa solicitud no existe." }, 404);
      if (sol.type !== "ABONO_APROBACION") {
        return responder({ ok: false, error: "Esa solicitud no es de un abono en aprobación." }, 400);
      }
      if (sol.status !== "PENDING") {
        return responder({ ok: false, error: "Esa solicitud ya se resolvió." }, 409);
      }
      // Quien pidió no se aprueba. La policy no alcanza: esto lo escribe la
      // función con la llave del servidor, que no pasa por RLS.
      if (String(sol.employee_id) === String(quien.id)) {
        return responder({ ok: false, error: "No puedes aprobar tu propia solicitud." }, 403);
      }

      const permisoDecidir = await permisoDeModulo(
        supabase, quien.id, "requests_cuentas_por_cobrar", "can_approve");
      if (permisoDecidir.roto) return responder({ ok: false, error: permisoDecidir.roto }, 503);
      if (!permisoDecidir.puede) {
        return responder({ ok: false, error: "No tienes permiso para decidir esto." }, 403);
      }

      const meta = (sol.metadata ?? {}) as Record<string, unknown>;
      const sala = Number(meta.branch_id);
      const entrada = mapa.find((e) => e.branchId === sala);
      if (!entrada) return responder({ ok: false, error: "Esa sucursal no está configurada." }, 400);
      /* Quien decide, sólo sobre SU sala si su permiso de aprobar es de una
       * sala. Hoy aprueban sólo cargos de toda la red, así que no frena a nadie
       * — está para el día que se le dé el permiso a un cargo de sala: sin
       * esto, borraría o aplicaría abonos en la caja de otra sucursal. */
      if (!permisoDecidir.alcanceTodo && Number(permisoDecidir.emp?.branch_id) !== sala) {
        return responder({ ok: false, error: "Esa solicitud es de otra sucursal." }, 403);
      }
      const renglones = (Array.isArray(meta.creditos) ? meta.creditos : []) as
        Record<string, unknown>[];

      // Un rechazo SIN motivo no es un rechazo: quien pagó tiene derecho a
      // saber por qué se le devolvió el abono.
      for (const d of decisiones) {
        if (d.decision === "RECHAZADO" && String(d.motivo ?? "").trim().length < 5) {
          return responder({ ok: false, error: "Un rechazo necesita motivo." }, 400);
        }
      }

      /* ── Aprobar es APLICAR ─────────────────────────────────────────────
       *
       * Desde el cambio de modelo del 3-sep, un cobro que espera firma NO se
       * aplicó: el crédito sigue con su saldo. Así que confirmar un renglón es
       * abonarlo de verdad, y devolverlo no deshace nada — nunca bajó.
       *
       * `ya_aplicado` marca las solicitudes creadas con el modelo VIEJO, donde
       * el abono sí había entrado. Ahí vale lo de antes: confirmar sólo cierra
       * la solicitud y devolver deshace el abono en el origen. Son dos —las de
       * MAPFRE del 3-sep— y se dejan andar por su camino en vez de reescribir
       * su historia, que es lo único honesto: ese dinero sí se movió.
       */
      const yaAplicado = meta.ya_aplicado === true;
      const formaDelPago = String(meta.forma ?? "Otro");
      const docDelPago = String(meta.detalle ?? "");

      /* ── Reclamar ANTES de tocar la caja (HA2, 2026-10-23) ──────────────
       *
       * El orden era leer el estado, abonar —hasta 45 s por renglón— y recién
       * al final pasar la solicitud a APPROVED. Dos personas con permiso de
       * aprobar que la abrían a la vez pasaban las dos el chequeo de PENDING y
       * abonaban las dos; y un reintento después de un 504 la encontraba
       * todavía PENDING y abonaba otra vez. Los anticipos y el pago en línea ya
       * reclamaban antes de escribir; éste era el único camino que no. */
      const claveEnvio = `resolver:${solId}`;
      const toma = await tomarEnvio(supabase, claveEnvio, sala, String(quien.id));
      if (!toma.tomado) {
        if (toma.estado === "hecho") {
          /* Ya se aplicó. Si la solicitud quedó PENDING porque el cierre
           * falló, se intenta cerrar otra vez con lo que se guardó — sin
           * volver a escribir en la caja. */
          const previa = (toma.respuesta ?? {}) as Record<string, unknown>;
          const cierre = previa.cierre as Record<string, unknown> | null | undefined;
          if (cierre) {
            const { error: eCierre } = await supabase.from("approval_requests")
              .update(cierre).eq("id", solId).eq("status", "PENDING");
            if (eCierre) console.error(`[creditos-erp] re-cerrando ${solId}: ${eCierre.message}`);
            const { error: eLib } = await supabase.from("creditos_cobros_por_aprobar")
              .update({ resuelto_at: new Date().toISOString() })
              .eq("solicitud_id", solId).is("resuelto_at", null);
            if (eLib) console.error("[creditos-erp] liberando la reserva:", eLib.message);
          }
          return responder({ ...((previa.respuesta ?? { ok: true }) as Record<string, unknown>), repetido: true });
        }
        return responder({
          ok: false, codigo: "envio_en_curso",
          error: "Otra persona está resolviendo esta solicitud en este momento. "
               + "Espera un minuto y vuelve a abrirla antes de intentarlo otra vez.",
        }, 409);
      }

      /* Con el reclamo en la mano se mira el estado OTRA vez: el chequeo de
       * arriba fue antes de reclamar y entre los dos pudo cerrarse por otro
       * camino (cancelada, por ejemplo). */
      const { data: ahora, error: eAhora } = await supabase.from("approval_requests")
        .select("status").eq("id", solId).maybeSingle();
      if (eAhora) {
        await soltarEnvio(supabase, claveEnvio, Boolean(toma.retomado));
        throw new Error(`releyendo la solicitud: ${eAhora.message}`);
      }
      if (ahora?.status !== "PENDING") {
        await soltarEnvio(supabase, claveEnvio, Boolean(toma.retomado));
        return responder({ ok: false, error: "Esa solicitud ya se resolvió." }, 409);
      }

      const resultado: Record<string, unknown>[] = [];
      const fallidos: string[] = [];
      const entraron: { credito: string; monto: number; erp: Record<string, unknown>;
                        cliente: string; factura_erp: string; saldo_antes: number }[] = [];
      /* Si se llegó a LLAMAR al origen para abonar, el reclamo ya no se suelta
       * aunque algo falle después: una llamada que cortó por tiempo pudo haber
       * entrado, y soltarlo dejaría que un reintento la repita. */
      let tocoLaCaja = false;

      try {
        await abrirSala(cookie, entrada.erpId);
        const cobrosDelPlan = renglones
          .filter((r) => decisiones.find((x) => String(x.credito) === String(r.credito ?? ""))?.decision !== "RECHAZADO")
          .map((r) => ({ credito: String(r.credito ?? ""), monto: Number(r.monto) }));
        let plan = await planDelEnvio(supabase, claveEnvio, Boolean(toma.retomado), formaDelPago, docDelPago,
          cobrosDelPlan, sol.employee_id ?? quien.id);

        /* ── El saldo VIVO, justo antes de abonar (HA1) ──────────────────
         *
         * El monto que se abona es el que se guardó al pedir la firma, y en el
         * medio el crédito pudo cobrarse en la caja o recibir otra
         * transferencia. Se relee del origen, igual que `pagar`, y un renglón
         * que ya no cabe NO se abona: queda sin decidir y se dice por qué. */
        const vivos = new Map<string, CreditoVivo>();
        if (!yaAplicado) {
          const aAprobar = renglones.filter((r) =>
            decisiones.find((x) => String(x.credito) === String(r.credito ?? ""))?.decision !== "RECHAZADO");
          const fechas = [...new Set(aAprobar.map((r) => String(r.fecha ?? "")))];
          const ventanas = fechas.some((f) => !f)
            ? [{ desde: "2020-01-01", hasta: diaSV() }]
            : fechas.map((f) => ({ desde: f, hasta: f }));
          for (const v of aAprobar.length ? ventanas : []) {
            for (const c of await creditosDeLaSala(cookie, entrada.erpId, v.desde, v.hasta)) vivos.set(c.credito, c);
          }
        }
        const { frenados } = revisarContraElSaldoVivo(
          renglones.map((r) => ({ credito: String(r.credito ?? ""), monto: Number(r.monto) })), vivos,
          yaAplicado ? undefined : await pagadoSinAbonar(supabase, sala, renglones.map((r) => String(r.credito ?? ""))));
        const frenadoPor = new Map(frenados.map((f) => [f.renglon.credito, f.motivo]));
        // Un crédito con un abono corregido por reponer no recibe otro (2026-12-17).
        for (const r of renglones) {
          const c = String(r.credito ?? "");
          if (c && !frenadoPor.has(c) && await reposicionPendiente(supabase, sala, c)) {
            frenadoPor.set(c, `${c}: ${MENSAJE_PENDIENTE}`);
          }
        }
        const desde = toma.retomado && toma.desde ? diaSV(Date.parse(toma.desde)) : null;
        const usados = new Set<string>();
        /* Retomando: se decide TODO antes de escribir nada. Si un solo crédito
         * es ambiguo, no se toca la caja y el envío queda abierto. */
        const alRetomar = new Map<string, AlRetomar>();
        if (desde && !yaAplicado) {
          for (const r of renglones) {
            const c = String(r.credito ?? "");
            const seRechaza = decisiones.find((x) => String(x.credito) === c)?.decision === "RECHAZADO";
            const v = abonoAlRetomar(await abonosDelCredito(cookie, entrada.erpId, c),
              { credito: c, monto: Number(r.monto), forma: formaDelPago, documento: docDelPago, desde }, plan, usados);
            if (seRechaza) {
              // El intento cortado iba a abonarlo: rechazarlo ahora escondería
              // un abono que la caja ya tiene.
              if (v.estado !== "no_entro") {
                return responder({ ok: false, codigo: "abono_ambiguo",
                  error: `El crédito ${c} no se puede rechazar: un intento anterior ya pudo abonarlo en la caja. Lo revisa administración.` }, 409);
              }
              continue;
            }
            if (v.estado === "entro" && v.abono.erp_id) usados.add(v.abono.erp_id);
            alRetomar.set(c, v);
          }
          if ([...alRetomar.values()].some((v) => v.estado === "ambiguo")) {
            console.error(`[creditos-erp] ${claveEnvio}: retome ambiguo, queda para revisar`);
            return responder({ ok: false, codigo: "abono_ambiguo", error: MENSAJE_AMBIGUO }, 409);
          }
        }
        if (!plan) {
          // Un envío de antes de la marca que se retoma sin ambigüedad: desde
          // acá en adelante lleva la suya.
          const { data: env, error: eEnv } = await supabase.from("creditos_cobro_envios").select("id").eq("clave", claveEnvio).single();
          if (eEnv) throw new Error(`leyendo el envío ${claveEnvio}: ${eEnv.message}`);
          plan = planNuevo(env.id, formaDelPago, docDelPago, cobrosDelPlan, sol.employee_id ?? quien.id);
          await guardarPlan(supabase, claveEnvio, plan);
        }
        const planListo: PlanDelEnvio = plan;

        for (const r of renglones) {
          const credito = String(r.credito ?? "");
          const monto = Number(r.monto);
          const d = decisiones.find((x) => String(x.credito) === credito);
          const devuelto = d?.decision === "RECHAZADO";

          if (!yaAplicado) {
            if (devuelto) {
              // Nada que hacer: nunca se aplicó. Ése es el punto del modelo nuevo.
              resultado.push({ ...r, decision: "RECHAZADO", motivo: d?.motivo ?? null });
              continue;
            }
            /* Retomando un envío que otra ejecución dejó a medias: lo que ésa
             * alcanzó a abonar ya está en el historial del crédito. */
            const previo = alRetomar.get(credito);
            if (previo?.estado === "entro") {
              entraron.push({
                credito, monto, erp: { id_abono_credito: previo.abono.erp_id },
                cliente: String(r.cliente ?? ""),
                factura_erp: String(r.factura_erp ?? ""),
                saldo_antes: Number(r.saldo_antes ?? 0),
              });
              resultado.push({ ...r, decision: "APROBADO", motivo: null });
              continue;
            }
            const frenado = frenadoPor.get(credito);
            if (frenado) {
              fallidos.push(frenado);
              resultado.push({ ...r, decision: null, motivo: null });
              continue;
            }
            await fotoAntesDeAbonar(supabase, claveEnvio, planListo,
              async () => (await abonosDelCredito(cookie, entrada.erpId, credito)).map((a) => String(a.erp_id ?? "")).filter(Boolean),
              credito);
            tocoLaCaja = true;
            const ok = await abonarEnOrigen(cookie, credito, monto, formaDelPago, documentoParaLaCaja(docDelPago, planListo));
            if (!ok.ok) {
              /* No entró. La solicitud NO se cierra por este renglón —se informa
               * y el renglón queda sin decidir— porque cerrarla diría que el
               * cobro se resolvió cuando ese dinero sigue sin aplicarse. */
              fallidos.push(`${credito}: la caja no aceptó el abono de ${monto.toFixed(2)}`);
              resultado.push({ ...r, decision: null, motivo: null });
              continue;
            }
            const vivo = vivos.get(credito);
            entraron.push({
              credito, monto, erp: ok.datos,
              cliente: String(r.cliente ?? ""),
              factura_erp: String(r.factura_erp ?? ""),
              // El saldo que el origen dio justo antes, no el de hace días.
              saldo_antes: vivo ? Number(vivo.saldo) : Number(r.saldo_antes ?? 0),
            });
            resultado.push({ ...r, decision: "APROBADO", motivo: null });
            continue;
          }

          /* ── El camino viejo: el abono YA está aplicado ───────────────── */
          if (!devuelto) {
            resultado.push({ ...r, decision: "APROBADO", motivo: null });
            continue;
          }
          /* Para deshacerlo hay que saber QUÉ abono es, y el id se lo puso el
           * origen. Se relee el crédito y se busca por monto; la forma acota pero
           * no se exige — hasta el 3-sep esto pedía `forma === "Otro"` y desde
           * v2.950.0 la forma real es la del pago, así que la condición
           * descartaba justo el abono que había que quitar. */
          const suyos = await abonosDelCredito(cookie, entrada.erpId, credito);
          const delMonto = suyos.filter((a) => Math.abs(a.monto - monto) < 0.005);
          const abono = (formaDelPago && delMonto.find((a) => a.forma === formaDelPago))
            || delMonto[0];
          if (!abono?.erp_id) {
            fallidos.push(`${credito}: no se encontró el abono para deshacerlo`);
            resultado.push({ ...r, decision: "RECHAZADO", motivo: d?.motivo ?? null, deshecho: false });
            continue;
          }
          tocoLaCaja = true;
          await quitarAbonoDelOrigen(cookie, entrada.erpId, abono.erp_id, credito, abono.monto);
          // El origen dice «Success» aunque no borre nada: se comprueba releyendo.
          const quedan = await abonosDelCredito(cookie, entrada.erpId, credito);
          const sigue = quedan.some((a) => a.erp_id === abono.erp_id);
          if (sigue) fallidos.push(`${credito}: el abono sigue ahí`);
          resultado.push({ ...r, decision: "RECHAZADO", motivo: d?.motivo ?? null, deshecho: !sigue });

          if (!sigue) {
            const { error: eAnular } = await supabase.from("creditos_abonos_portal")
              .update({ anulado_at: new Date().toISOString(), anulado_por: quien.id })
              .eq("branch_id", sala).eq("credito_erp", credito)
              .eq("monto", monto).is("anulado_at", null);
            if (eAnular) console.error("[creditos-erp] anulando el abono:", eAnular.message);
          }
        }
      } catch (e) {
        /* Algo cortó a mitad. Si nada llegó a la caja, se suelta para poder
         * reintentar; si algo se llamó, el reclamo se queda — el reintento lo
         * retoma a los 10 minutos y revisa el historial antes de escribir. */
        if (!tocoLaCaja && !entraron.length) await soltarEnvio(supabase, claveEnvio, Boolean(toma.retomado));
        throw e;
      }

      /* Lo que entró se anota del lado del portal, con la MISMA forma que un
       * cobro directo: el pago (el documento, una vez) y sus abonos. Se escribe
       * acá y no al pedir la firma porque hasta ahora no había cobro que anotar
       * — y `creditos_abonos_portal` es lo que el corte del día lee. */
      let pagoId: number | null = null;
      if (entraron.length) {
        const aplicado = Number(entraron.reduce((t, e) => t + e.monto, 0).toFixed(2));
        const { data: pago, error: ePago } = await supabase.from("creditos_pagos").insert({
          branch_id: sala,
          customer_id: (meta.customer_id as number | null) ?? null,
          cliente: String(meta.cliente ?? entraron[0].cliente),
          forma: formaDelPago,
          monto: aplicado,
          ...otraVentaDelPago(meta.otra_venta),
          documento: docDelPago || null,
          fecha_documento: (meta.fecha_documento as string | null) || null,
          pos_proveedor: (meta.pos as string | null) || null,
          comprobante_url: (meta.comprobante_url as string | null) || null,
          lectura: meta.lectura ?? null,
          /* Quien COBRÓ, no quien firmó: el pago es de quien lo recibió del
           * cliente. Quién lo aprobó queda en la solicitud. */
          registrado_por: sol.employee_id,
        }).select("id").single();
        if (ePago) console.error("[creditos-erp] creditos_pagos:", ePago.message);
        pagoId = pago?.id ?? null;

        const { error: eAbonos } = await anotarAbonos(supabase, 
          entraron.map((e) => ({
            pago_id: pagoId,
            branch_id: sala,
            credito_erp: e.credito,
            factura_erp: e.factura_erp || null,
            cliente: e.cliente,
            monto: Number(e.monto.toFixed(2)),
            forma: formaDelPago,
            documento: docDelPago || null,
            saldo_antes: e.saldo_antes,
            saldo_despues: Number((e.saldo_antes - e.monto).toFixed(2)),
            abonado_por: sol.employee_id,
            comprobante_url: (meta.comprobante_url as string | null) || null,
            lectura: meta.lectura ?? null,
            fecha_documento: (meta.fecha_documento as string | null) || null,
            pos_proveedor: (meta.pos as string | null) || null,
            erp_abono_id: e.erp?.id_abono_credito ? String(e.erp.id_abono_credito) : null,
          })),
        );
        if (eAbonos) console.error("[creditos-erp] abonos:", eAbonos.message);
      }

      /* La solicitud queda APROBADA aunque se haya devuelto algún renglón: lo
       * que se resolvió fue la solicitud, y el detalle de qué entró y qué no
       * vive en `creditos`. Marcarla RECHAZADA por un renglón diría que no se
       * aprobó nada, que es falso.
       *
       * Salvo que NADA se haya podido aplicar —por un fallo del origen o
       * porque el saldo ya no lo admite—: ahí sigue PENDING, porque el cobro no
       * se resolvió. Hay que reintentarlo o devolverlo. */
      const nadaEntro = !yaAplicado && !entraron.length
        && resultado.some((r) => r.decision === null);
      const respuesta = {
        ok: fallidos.length === 0,
        creditos: resultado,
        pago_id: pagoId,
        pendiente: nadaEntro,
        aviso: fallidos.length
          ? (yaAplicado
              ? `No se pudo deshacer: ${fallidos.join(" · ")}. Hay que quitarlo a mano en la caja.`
              : `No entró: ${fallidos.join(" · ")}. Ese dinero sigue sin aplicarse. `
                + "Si el crédito ya se cobró por otro lado, devuelve este cobro; si no, vuelve a intentarlo.")
          : undefined,
      };

      if (nadaEntro) {
        /* No se escribió nada que haya entrado: se suelta para que se pueda
         * reintentar o devolver. Si se LLAMÓ al origen y contestó que no, no
         * entró — es la misma lectura que hace `pagar`. */
        await soltarEnvio(supabase, claveEnvio, Boolean(toma.retomado));
      } else {
        const cierre = {
          // Sin `resolved_at`: esa columna no existe en `approval_requests` y
          // PostgREST rechazaba el UPDATE entero (PGRST204).
          status: "APPROVED", approver_id: quien.id,
          metadata: { ...meta, creditos: resultado, resuelto_por: quien.id,
                      pago_id: pagoId ? String(pagoId) : (meta.pago_id ?? null) },
        };
        /* El envío se marca HECHO antes de cerrar la solicitud: si el cierre
         * falla, el reintento encuentra «hecho» y cierra con lo guardado, sin
         * volver a abonar. Hasta hoy el cierre fallido dejaba la solicitud
         * PENDING y el reintento abonaba otra vez. */
        await terminarEnvio(supabase, claveEnvio, { respuesta, cierre });
        const { error: eCerrar } = await supabase.from("approval_requests")
          .update(cierre).eq("id", solId);
        if (eCerrar) {
          console.error(`[creditos-erp] cerrando la solicitud ${solId}: ${eCerrar.message}`);
          return responder({
            ...respuesta, ok: false,
            aviso: "El cobro se aplicó, pero la solicitud no se pudo cerrar. "
                 + "Vuelve a abrirla y confírmala otra vez: no se va a cobrar de nuevo.",
          }, 207);
        }

        /* Y se libera la reserva: ya nadie está esperando por esos créditos.
         * Se sella entre o no entre el abono — lo que la reserva impide es que
         * dos cobros esperen a la vez, no que el crédito se cobre otra vez. */
        const { error: eLib } = await supabase.from("creditos_cobros_por_aprobar")
          .update({ resuelto_at: new Date().toISOString() })
          .eq("solicitud_id", solId).is("resuelto_at", null);
        if (eLib) console.error("[creditos-erp] liberando la reserva:", eLib.message);
      }

      // Refrescar el espejo de los créditos que cambiaron.
      try {
        const fechas = [...new Set(renglones.map((r) => String(r.fecha)).filter(Boolean))];
        for (const f of fechas) {
          const filas = await creditosDeLaSala(cookie, entrada.erpId, f, f);
          const { error: eSync } = await supabase.rpc("sync_creditos_batch",
            { p_filas: filas.map((c) => ({ ...c, branch_id: sala })) });
          /* El resultado NO se descarta: si el espejo no se refresca, la
           * pantalla sigue mostrando el saldo viejo y quien acaba de resolver
           * cree que no pasó nada. No corta la respuesta —lo del origen ya está
           * hecho— pero queda en el log. */
          if (eSync) console.error(`[creditos-erp] espejo ${f}: ${eSync.message}`);
        }
      } catch (e) {
        console.error(`[creditos-erp] espejo tras resolver: ${(e as Error).message}`);
      }

      return responder(respuesta, fallidos.length ? 207 : 200);
    }

    // ── HISTORIAL — los abonos que el ORIGEN tiene de un crédito ─────────
    //
    // Corrige una afirmación equivocada: el portal decía que el sistema de la
    // caja «no expone la fecha de sus abonos, sólo el acumulado». Es falso — su
    // panel trae la tabla completa con fecha, hora, tipo, número y monto. La
    // conclusión vieja salió de mirar el LISTADO de créditos, que sí da sólo el
    // total, y de no abrir el panel.
    // ── VENTAS PARA EL VOUCHER — la otra venta que el mismo papel pagó ───
    //
    // Pedido del usuario (2026-11-25): «¿no puede enlazar ya la venta y la
    // inyección pagada con tarjeta? … ese mismo voucher a las 2 cosas». Cuando
    // el comprobante pasa de la deuda, la pantalla pregunta qué ventas de hoy
    // o ayer en la sucursal valen EXACTAMENTE lo que sobra.
    if (accion === "ventas_para_voucher") {
      const sala = Number(body.sala);
      const monto = Number(body.monto);
      if (!mapa.some((e) => e.branchId === sala)) {
        return responder({ ok: false, error: "Esa sucursal no está configurada." }, 400);
      }
      if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== sala) {
        return responder({ ok: false, error: "Solo puedes ver tu propia sucursal." }, 403);
      }
      if (!(Number.isFinite(monto) && monto > 0)) return responder({ ok: true, ventas: [] });
      /* Con el total y el número del voucher, el ingreso de caja que se anotó
       * con ESE mismo papel (la aplicación de una inyección) sale marcado
       * `coincide_voucher` y primero. */
      const total = Number(body.total);
      const { data, error } = await supabase.rpc("ventas_para_completar_voucher", {
        p_branch_id: sala, p_monto: Number(monto.toFixed(2)),
        p_total: Number.isFinite(total) && total > 0 ? Number(total.toFixed(2)) : null,
        p_documento: String(body.documento ?? "").trim().slice(0, 40) || null,
      });
      if (error) throw new Error(`buscando ventas para el voucher: ${error.message}`);
      return responder({ ok: true, ventas: Array.isArray(data) ? data : [] });
    }

    if (accion === "historial") {
      const sala = Number(body.sala);
      const credito = String(body.credito ?? "").trim();
      const entrada = mapa.find((e) => e.branchId === sala);
      if (!entrada) return responder({ ok: false, error: "Esa sucursal no está configurada." }, 400);
      if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== sala) {
        return responder({ ok: false, error: "Solo puedes ver tu propia sucursal." }, 403);
      }
      if (!credito) return responder({ ok: false, error: "Falta el crédito." }, 400);
      const abonos = await abonosDelCredito(cookie, entrada.erpId, credito);
      return responder({ ok: true, abonos });
    }

    // ── CERRAR UNA REPOSICIÓN A MANO (2026-12-17) ────────────────────────
    //
    // Una reposición que el portal no puede cerrar sola —dos candidatos
    // (`dudoso`), o un abono hecho a mano con otra forma o documento— dejaba el
    // crédito frenado sin salida. Quien aprueba la cierra de una de dos formas:
    //   - `abono`: «es el abono n.º X de la caja». Se comprueba que esté en la
    //     caja, que no sea de los que ya estaban ni un cobro ya anotado, y que
    //     tenga el monto. Se anota con su forma y documento reales (es lo que
    //     cuenta el corte) y queda repuesta.
    //   - sin `abono`, con `nota`: «se resolvió de otra forma». No anota nada.
    // Las dos quedan en `audit_logs`.
    if (accion === "cerrar_reposicion") {
      const id = Number(body.id);
      const abono = String(body.abono ?? "").trim();
      const nota = String(body.nota ?? "").trim().slice(0, 500);
      if (!Number.isInteger(id) || id <= 0) return responder({ ok: false, error: "Falta cuál." }, 400);

      const permisoCerrar = await permisoDeModulo(
        supabase, quien.id, "requests_cuentas_por_cobrar", "can_approve");
      if (permisoCerrar.roto) return responder({ ok: false, error: permisoCerrar.roto }, 503);
      if (!permisoCerrar.puede) return responder({ ok: false, error: "No tienes permiso para cerrar esto." }, 403);

      const { data: fila, error: eFila } = await supabase.from("creditos_abonos_por_reponer")
        .select("id, created_at, solicitud_id, branch_id, credito_erp, monto, forma, documento, ids_tras_borrar, datos, intentos, avisado_at, repuesto_at, cerrado_at")
        .eq("id", id).maybeSingle();
      if (eFila) throw new Error(`leyendo el pendiente: ${eFila.message}`);
      if (!fila) return responder({ ok: false, error: "Ese pendiente no existe." }, 404);
      if (fila.repuesto_at || fila.cerrado_at) return responder({ ok: false, error: "Ese pendiente ya está cerrado." }, 409);
      const sala = Number(fila.branch_id);
      if (!permisoCerrar.alcanceTodo && Number(permisoCerrar.emp?.branch_id) !== sala) {
        return responder({ ok: false, error: "Ese pendiente es de otra sucursal." }, 403);
      }
      const entrada = mapa.find((e) => e.branchId === sala);
      if (!entrada) return responder({ ok: false, error: "Esa sucursal no está configurada." }, 400);
      const p = fila as PorReponer & { created_at: string };

      /* Mientras el portal todavía puede estar abonando solo (los primeros
       * 30 minutos, sin aviso), no se cierra a mano: cerrar y abonar a la vez
       * dejaría dos abonos en la caja para una sola reposición (revisión del
       * 2026-12-17). Pasado eso el cron sólo mira. */
      const yaSoloMira = Boolean(fila.avisado_at) || Number(fila.intentos ?? 0) >= INTENTOS_MAXIMOS
        || Date.parse(p.created_at) < Date.now() - MINUTOS_PARA_AVISAR * 60_000;
      if (!yaSoloMira) {
        return responder({ ok: false, error: "El portal todavía está intentando reponerlo. Espera a que avise (media hora)." }, 409);
      }

      /* El abono elegido, comprobado contra la caja. Además de estar en el
       * crédito, no estar antes ni anotado y tener el monto, tiene que ser de
       * la MISMA forma y de ese día o después: una cuota del mismo monto
       * cobrada directo en la caja ya está en el comprobante del corte, y
       * anotarla como reposición inventaría un faltante y dejaría la reposición
       * real sin hacer. Los candidatos que había quedan en la auditoría. */
      let anotado: { erp_abono_id: string; forma: string; documento: string | null } | null = null;
      let candidatos: { erp_id: string | null; fecha: string | null; hora: string | null; forma: string; documento: string | null }[] = [];
      let real: PorReponer | null = null;
      if (abono) {
        const enCajaTodos = await abonosDelCredito(cookie, entrada.erpId, p.credito_erp);
        const { data: anot, error: eAnot } = await supabase.from("creditos_abonos_portal")
          .select("erp_abono_id").eq("branch_id", sala).eq("credito_erp", p.credito_erp)
          .not("erp_abono_id", "is", null).is("anulado_at", null);
        if (eAnot) throw new Error(`leyendo los abonos anotados: ${eAnot.message}`);
        const anotados = new Set((anot ?? []).map((a: { erp_abono_id: string }) => String(a.erp_abono_id)));
        const previos = new Set((p.ids_tras_borrar ?? []).map(String));
        const desde = diaSV(Date.parse(p.created_at));
        candidatos = enCajaTodos.filter((a) => a.erp_id && !previos.has(String(a.erp_id))
          && !anotados.has(String(a.erp_id)) && Math.abs(Number(a.monto) - Number(p.monto)) <= 0.004
          && (!a.fecha || a.fecha >= desde))
          .map((a) => ({ erp_id: a.erp_id, fecha: a.fecha, hora: a.hora, forma: a.forma, documento: a.documento ?? null }));
        const enCaja = enCajaTodos.find((a) => String(a.erp_id) === abono);
        if (!enCaja) return responder({ ok: false, error: `El abono n.º ${abono} no está en ese crédito.` }, 409);
        if (previos.has(abono)) {
          return responder({ ok: false, error: `El abono n.º ${abono} ya estaba antes de la corrección.` }, 409);
        }
        if (anotados.has(abono)) {
          return responder({ ok: false, error: `El abono n.º ${abono} ya está anotado como otro cobro.` }, 409);
        }
        if (Math.abs(Number(enCaja.monto) - Number(p.monto)) > 0.004) {
          return responder({
            ok: false,
            error: `El abono n.º ${abono} es de $${Number(enCaja.monto).toFixed(2)} y faltaba reponer `
                 + `$${Number(p.monto).toFixed(2)}. Ciérralo sin abono y explica qué pasó.`,
          }, 409);
        }
        if (enCaja.fecha && enCaja.fecha < desde) {
          return responder({ ok: false, error: `El abono n.º ${abono} es del ${enCaja.fecha}, de antes de la corrección.` }, 409);
        }
        if (String(enCaja.forma ?? "").toUpperCase() !== String(p.forma ?? "").toUpperCase()) {
          return responder({
            ok: false,
            error: `El abono n.º ${abono} es de ${enCaja.forma || "otra forma"} y la corrección era de ${p.forma}. `
                 + "Si de verdad es éste, ciérralo sin abono y explica qué pasó.",
          }, 409);
        }
        /* La nota se pide SIEMPRE (2026-12-17). Todo abono posterior al
         * borrado queda fuera de `ids_tras_borrar`, así que la hora no separa
         * la reposición hecha a mano de una cuota cobrada directo en la caja
         * después: las dos son posteriores. Lo que las separa lo sabe quien
         * cierra, y lo deja escrito. */
        if (nota.length < 10) {
          return responder({
            ok: false,
            error: candidatos.length > 1
              ? `Hay ${candidatos.length} abonos que podrían ser la reposición. Explica en la nota por qué es el n.º ${abono}.`
              : `Explica en la nota cómo sabes que el n.º ${abono} es la reposición y no otro cobro.`,
            candidatos,
          }, 409);
        }
        real = { ...p, documento: enCaja.documento ?? p.documento ?? null };
      } else if (nota.length < 10) {
        return responder({ ok: false, error: "Sin abono, explica en la nota cómo se resolvió." }, 400);
      }

      /* Se RECLAMA la fila antes de anotar: si el cron la repuso o alguien la
       * cerró en el medio, no se toca nada. */
      const ahora = new Date().toISOString();
      const { data: reclamada, error: eReclamo } = await supabase.from("creditos_abonos_por_reponer")
        .update({ cerrado_at: ahora, cerrado_por: quien.id, cierre_nota: nota || null })
        .eq("id", id).is("repuesto_at", null).is("cerrado_at", null).select("id");
      if (eReclamo) throw new Error(`cerrando el pendiente: ${eReclamo.message}`);
      if (!(reclamada ?? []).length) {
        return responder({ ok: false, error: "Ese pendiente se cerró o se repuso mientras tanto." }, 409);
      }

      if (real) {
        const eAnotar = await anotarAbonoRepuesto(supabase, real, abono);
        if (eAnotar) {
          // Se suelta el reclamo: el pendiente sigue abierto y se ve en pantalla.
          const { error: eSoltar } = await supabase.from("creditos_abonos_por_reponer")
            .update({ cerrado_at: null, cerrado_por: null, cierre_nota: null }).eq("id", id);
          if (eSoltar) console.error("[creditos-erp] soltando el pendiente:", eSoltar.message);
          return responder({ ok: false, error: `No se pudo anotar el cobro: ${eAnotar}` }, 500);
        }
        anotado = { erp_abono_id: abono, forma: real.forma, documento: real.documento };
        const { error: eMarca } = await supabase.from("creditos_abonos_por_reponer")
          .update({ repuesto_at: ahora, erp_abono_id: abono, ultimo_error: null }).eq("id", id);
        if (eMarca) console.error("[creditos-erp] marcando repuesta:", eMarca.message);
      }

      const { error: eAudit } = await supabase.from("audit_logs").insert({
        user_id: quien.id, action: "CREDITO_REPOSICION_CERRADA", target_id: String(id), branch_id: sala,
        source: "ADMIN_PANEL",
        details: { credito: p.credito_erp, monto: Number(p.monto), forma: p.forma, abono: anotado,
                   candidatos, nota: nota || null, intentos: Number(p.intentos ?? 0) },
      });
      if (eAudit) console.error("[creditos-erp] auditoría de cerrar_reposicion:", eAudit.message);
      return responder({ ok: true, id, repuesto: Boolean(anotado), anotado });
    }

    // ── RESOLVER A MANO UN COBRO QUE QUEDÓ A MEDIAS (2026-12-21) ─────────
    //
    // Un envío de cobro de crédito en duda («ambiguo» al retomar, o cortado sin
    // poder retomarse) frena el corte. Pasada media hora lo resuelve uno de los
    // 4 cargos de administración, con motivo. Las dos decisiones miran la caja:
    // el número lo dice quien resuelve; el monto, la forma y el documento los
    // dice la caja. Nada se da por «no entró» sin haberlo buscado.
    //
    // body: { clave, decision, motivo, abonos: [{ credito, abono }], revisado? }
    //
    // El cierre, los abonos y la auditoría van en UNA transacción
    // (`creditos_cerrar_a_mano`). Un reintento de algo ya resuelto contesta el
    // mismo resultado, con `ya_resuelto: true`.
    if (accion === "resolver_envio" || accion === "resolver_abonos_mostrador") {
      const motivo = String(body.motivo ?? "").trim().slice(0, 500);
      if (motivo.length < 10) return responder({ ok: false, codigo: "MOTIVO_CORTO", error: "Explica qué revisaste en la caja." }, 400);
      // El mismo freno que la función de la base, con la sesión de quien llama.
      const comoQuien = createClient(Deno.env.get("SUPABASE_URL") ?? "", Deno.env.get("SUPABASE_ANON_KEY") ?? "",
        { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } } });
      const { data: puede, error: ePuede } = await comoQuien.rpc("caja_puede_resolver");
      if (ePuede) return responder({ ok: false, error: `No se pudo comprobar tu cargo: ${ePuede.message}` }, 503);
      if (puede !== true) return responder({ ok: false, codigo: "PERMISSION_DENIED", error: "Esto lo resuelve administración." }, 403);
      const hace = (min: number) => Date.now() - min * 60_000;
      const TODAVIA = { ok: false, codigo: "TODAVIA_NO", error: "Todavía se está intentando. Espera media hora." };
      const NO_PENDIENTE = { ok: false, codigo: "NO_PENDIENTE", error: "Ese cobro ya no está pendiente." };
      /* La respuesta se pudo perder con el cobro ya resuelto: el resultado —con
       * lo que faltó— está en la auditoría y se contesta igual. */
      // `vigente` = la única decisión que explica cómo está ahora: un envío soltado
      // y vuelto a mandar con la misma clave ya no es lo que se resolvió antes.
      const yaResuelto = async (clase: string, target: string, decision: string, vigente: string) => {
        const { data, error } = await supabase.from("audit_logs").select("details")
          .eq("target_id", target).eq("action", "CAJA_PENDIENTE_RESUELTO_A_MANO")
          .order("created_at", { ascending: false }).limit(1);
        if (error) throw new Error(`leyendo cómo se resolvió ${target}: ${error.message}`);
        const d = data?.[0]?.details as Record<string, any> | undefined;
        if (!d?.resultado || d.clase !== clase || d.decision !== vigente) return responder(NO_PENDIENTE, 409);
        if (d.decision !== decision) {
          return responder({ ok: false, codigo: "YA_RESUELTO", decision: d.decision, resultado: d.resultado,
            error: `Ese cobro ya se resolvió como «${d.decision === "entro" ? "sí entró" : "no entró"}».` }, 409);
        }
        return responder({ ...d.resultado, ya_resuelto: true });
      };
      /** Cierra, anota y audita juntos. Si algo falla, no queda nada hecho. */
      const cerrarAMano = async (p: Record<string, unknown>) => {
        const { data, error } = await supabase.rpc("creditos_cerrar_a_mano", { p_quien: quien.id, p_motivo: motivo, ...p });
        if (error) {
          console.error(`[creditos-erp] ${accion} ${p.p_id}: ${error.message}`);
          return responder({ ok: false, codigo: "NO_SE_GUARDO", error: "No se pudo guardar. No cambió nada: vuelve a intentarlo." }, 500);
        }
        const r = data as { ok: boolean; resultado?: Record<string, unknown> };
        if (!r?.ok) return responder({ ok: false, codigo: "NO_PENDIENTE", error: "Ese cobro cambió mientras tanto. Vuelve a abrirlo." }, 409);
        return responder(r.resultado);
      };

      /* ── Los abonos de un cobro mixto que quedaron a medias ─────────────
       *
       * La venta está finalizada y el cobro se cortó mientras abonaba. Cada
       * abono fue con su documento (`documentoEnviado`), así que se busca en el
       * historial del crédito: el que está se anota, el que no está se dice
       * para cobrarlo en Cuentas por cobrar. Si hay uno del mismo monto y forma
       * sin su documento, no se adivina: lo dice quien resuelve en
       * `abonos: [{n, abono}]` (`abono: null` = ninguno es). */
      if (accion === "resolver_abonos_mostrador") {
        const id = String(body.id ?? "").trim();
        if (!id) return responder({ ok: false, error: "Falta cuál." }, 400);
        const { data: k, error: eK } = await supabase.from("cobro_kiosco_cobros")
          .select("id, branch_id, externo_id, estado, respuestas, detalle, empleado_id, created_at, updated_at").eq("id", id).maybeSingle();
        if (eK) throw new Error(`leyendo el cobro ${id}: ${eK.message}`);
        const resp = (k?.respuestas ?? {}) as Record<string, any>;
        if (!k || k.estado !== "finalizada" || !("abonos_en_curso" in resp)) return await yaResuelto("abonos_mostrador", id, "anotar", "anotar");
        if (Date.parse(k.created_at) > hace(30) || Date.parse(k.updated_at) > hace(3)) return responder(TODAVIA, 409);
        const sala = Number(k.branch_id);
        const entrada = mapa.find((e) => e.branchId === sala);
        if (!entrada) return responder({ ok: false, error: "Esa sucursal no está configurada." }, 400);
        const partes = ((Array.isArray(k.detalle?.mixto) ? k.detalle.mixto : []) as Abono[]).filter((x) => x.pago !== "credito");

        const { data: esp, error: eEsp } = await supabase.from("creditos_de_clientes")
          .select("credito_erp, cliente, factura_erp, saldo").eq("branch_id", sala).eq("factura_erp", String(k.externo_id)).limit(2);
        if (eEsp) throw new Error(`leyendo el crédito de la venta: ${eEsp.message}`);
        const credito = String(resp.abonos_en_curso?.credito ?? resp.credito?.id ?? (esp?.length === 1 ? esp[0].credito_erp : ""));
        if (!credito) return responder({ ok: false, error: "El crédito de esa venta todavía no aparece. Espera unos minutos y vuelve a intentarlo." }, 409);
        const ficha = (esp ?? []).find((e) => String(e.credito_erp) === credito) ?? null;
        const historial = await abonosDelCredito(cookie, entrada.erpId, credito);
        const { data: anot, error: eAnot } = await supabase.from("creditos_abonos_portal").select("erp_abono_id")
          .eq("branch_id", sala).eq("credito_erp", credito).not("erp_abono_id", "is", null).is("anulado_at", null);
        if (eAnot) throw new Error(`leyendo los abonos anotados: ${eAnot.message}`);
        const r = emparejarAbonosDeVenta(
          partes.map((a, i) => ({ n: i + 1, monto: Number(a.monto), forma: FORMA_DE_ABONO[a.pago] ?? "", documento: documentoEnviado(a, String(k.externo_id), i + 1) })),
          historial, (anot ?? []).map((x) => String(x.erp_abono_id)),
          (Array.isArray(body.abonos) ? body.abonos : []).map((x: Record<string, unknown>) => ({ n: Number(x?.n), abono: x?.abono == null ? null : String(x.abono) })));
        if ("error" in r) return responder({ ok: false, error: r.error }, 409);
        if (r.dudosos.length) {
          return responder({ ok: false, codigo: "ABONO_DUDOSO", dudosos: r.dudosos,
            error: "Hay un abono que puede ser de este cobro. Di cuál es, o que no es ninguno." }, 409);
        }
        const filas = r.entraron.filter((e) => !e.ya_anotado).map((e) => ({
          branch_id: sala, credito_erp: credito, factura_erp: String(k.externo_id), cliente: String(ficha?.cliente ?? ""),
          monto: e.monto, forma: e.forma, documento: e.documento, saldo_antes: null, saldo_despues: null,
          abonado_por: k.empleado_id ?? null, created_at: k.created_at, erp_abono_id: e.erp_abono_id,
        }));
        const { abonos_en_curso: _enCurso, ...quedan } = resp;
        const lista = partes.map((a, i) => r.entraron.some((e) => e.n === i + 1)
          ? { ok: true, monto: Number(a.monto), pago: a.pago }
          : { ok: false, monto: Number(a.monto), pago: a.pago, error: "Este abono no se hizo: abónalo desde Cuentas por cobrar." });
        const faltan = lista.filter((x) => !x.ok).map((x) => ({ credito, monto: x.monto, pago: x.pago }));
        return await cerrarAMano({
          p_clase: "abonos_mostrador", p_id: id, p_visto: k.updated_at, p_decision: "anotar", p_filas: filas,
          p_respuesta: { ...quedan, credito: resp.credito ?? { id: credito }, abonos: lista },
          p_detalle: { credito, anotados: filas.map((f) => ({ abono: f.erp_abono_id, monto: f.monto })), faltan },
          p_resultado: { ok: true, clase: "abonos_mostrador", id, queda: "hecho", anotados: filas.length, faltan,
            ...(faltan.length ? { aviso: `Falta abonar ${faltan.map((x) => `$${x.monto.toFixed(2)}`).join(" y ")}: hazlo en Cuentas por cobrar.` } : {}) },
        });
      }

      const clave = String(body.clave ?? "").trim();
      const decision = String(body.decision ?? "entro");
      const pedidos: { credito: string; abono: string }[] = (Array.isArray(body.abonos) ? body.abonos : [])
        .map((a: Record<string, unknown>) => ({ credito: String(a?.credito ?? "").trim(), abono: String(a?.abono ?? "").trim() }))
        .filter((a: { credito: string; abono: string }) => a.credito && a.abono);
      if (!clave) return responder({ ok: false, error: "Falta cuál." }, 400);
      if (!["entro", "no_entro"].includes(decision)) return responder({ ok: false, codigo: "DECISION_INVALIDA", error: "Di si entró o no entró." }, 400);
      if (decision === "entro" && !pedidos.length) return responder({ ok: false, error: "Escribe el número del abono en la caja." }, 400);
      if (clave.startsWith("correccion:")) {
        return responder({ ok: false, error: "Esa corrección se termina en Solicitudes: vuelve a aprobarla y el portal revisa la caja antes." }, 409);
      }

      const { data: env, error: eEnv } = await supabase.from("creditos_cobro_envios")
        .select("clave, branch_id, estado, tomado_por, tomado_at, created_at, plan").eq("clave", clave).maybeSingle();
      if (eEnv) throw new Error(`leyendo el envío ${clave}: ${eEnv.message}`);
      if (!env || env.estado !== "en_curso") {
        return await yaResuelto("cobro_credito", clave, decision, env ? "entro" : "no_entro");
      }
      // Media hora desde que NACIÓ, y sin una ejecución viva encima.
      if (Date.parse(env.created_at) > hace(30) || Date.parse(env.tomado_at) > hace(10)) return responder(TODAVIA, 409);
      const sala = Number(env.branch_id);
      const entrada = mapa.find((e) => e.branchId === sala);
      if (!entrada) return responder({ ok: false, error: "Esa sucursal no está configurada." }, 400);
      const plan = (env.plan ?? null) as PlanDelEnvio | null;
      const desde = diaSV(Date.parse(env.created_at));
      /* Cada crédito se lee UNA vez. Sin poder leer la caja, `abonosDelCredito`
       * lanza y no se resuelve nada. */
      const historial: Record<string, AbonoDelOrigen[]> = {};
      const leer = async (credito: string) =>
        historial[credito] ??= await abonosDelCredito(cookie, entrada.erpId, credito);
      /* Lo que la caja tiene y nadie nombró frena las DOS decisiones: soltarlo o
       * mandarlo a cobrar otra vez sería cobrar dos veces. Uno del mismo monto
       * sin la marca lo decide quien resuelve (`revisado`), y queda auditado. */
      const loQueEsta = (h: ReturnType<typeof buscarEnLaCaja>) => {
        if (h.encontrados.length) {
          return responder({ ok: false, codigo: "ABONO_ENCONTRADO", encontrados: h.encontrados,
            error: `Sí entró en la caja: ${h.encontrados.map((a) => `abono n.º ${a.abono} de $${a.monto.toFixed(2)} en el crédito ${a.credito}`).join("; ")}.` }, 409);
        }
        if (h.marcados.length) {
          return responder({ ok: false, codigo: "ABONO_MARCADO", dudosos: h.marcados,
            error: "La caja tiene un abono con la marca de este cobro, pero no calza o no muestra su número. No lo cobres otra vez y avísale a Soporte." }, 409);
        }
        if (h.dudosos.length && body.revisado !== true) {
          return responder({ ok: false, codigo: "ABONO_DUDOSO", dudosos: h.dudosos,
            error: "La caja tiene un abono del mismo monto sin la marca del portal. Revísalo y confirma que es otro cobro." }, 409);
        }
        return null;
      };

      if (decision === "no_entro") {
        for (const c of plan?.cobros ?? []) await leer(c.credito);
        const h = buscarEnLaCaja(plan, plan?.cobros ?? [], historial, desde);
        const freno = loQueEsta(h);
        if (freno) return freno;
        return await cerrarAMano({
          p_clase: "cobro_credito", p_id: clave, p_visto: env.tomado_at, p_decision: decision,
          p_detalle: { plan, dudosos: h.dudosos },
          p_resultado: { ok: true, clase: "cobro_credito", id: clave, decision, queda: "soltado" },
        });
      }

      // ── «Sí entró»: cada abono, contra la caja, el plan y lo ya anotado ──
      if (!plan?.cobros?.length) {
        return responder({ ok: false, codigo: "SIN_PLAN", error: "Ese cobro no guardó qué iba a abonar. Avísale a Soporte." }, 409);
      }
      const senalados: { credito: string; abono: AbonoDelOrigen }[] = [];
      const yaAnotados = new Set<string>();
      const nuestro = normalizarDoc(plan.documento || plan.marca);
      for (const ped of pedidos) {
        const enCaja = (await leer(ped.credito)).find((a) => String(a.erp_id) === ped.abono);
        if (!enCaja) return responder({ ok: false, error: `El abono n.º ${ped.abono} no está en el crédito ${ped.credito}.` }, 409);
        const { data: ya, error: eYa } = await supabase.from("creditos_abonos_portal").select("id")
          .eq("branch_id", sala).eq("erp_abono_id", ped.abono).is("anulado_at", null).limit(1);
        if (eYa) throw new Error(`leyendo los abonos anotados: ${eYa.message}`);
        // Con nuestro documento es ESTE cobro, anotado antes de que se cortara: no
        // se anota dos veces, pero tampoco traba el cierre.
        if (ya?.length) {
          if (!nuestro || normalizarDoc(enCaja.documento) !== nuestro) {
            return responder({ ok: false, error: `El abono n.º ${ped.abono} ya está anotado como otro cobro.` }, 409);
          }
          yaAnotados.add(ped.abono);
        }
        senalados.push({ credito: ped.credito, abono: enCaja });
      }
      const calza = emparejarConElPlan(plan, senalados, desde);
      if (!calza.ok) return responder({ ok: false, codigo: "NO_CALZA", error: calza.error }, 409);
      // Lo que nadie nombró se BUSCA antes de decir que falta.
      for (const c of calza.faltan) await leer(c.credito);
      const resto = buscarEnLaCaja(plan, calza.faltan, historial, desde, pedidos.map((p) => p.abono));
      const freno = loQueEsta(resto);
      if (freno) return freno;
      const faltan = resto.faltan;
      const aviso = faltan.length
        ? `No quedó anotado: ${faltan.map((f) => `$${f.monto.toFixed(2)} del crédito ${f.credito}`).join(", ")}. Ese dinero no se aplicó: cóbralo en Cuentas por cobrar.`
        : undefined;

      // La solicitud que esperaba este cobro, para cerrarla con él.
      const solId = clave.startsWith("resolver:") ? clave.slice("resolver:".length) : null;
      let sol: Record<string, any> | null = null;
      if (solId) {
        const { data, error } = await supabase.from("approval_requests").select("id, status, employee_id, metadata").eq("id", solId).maybeSingle();
        if (error) throw new Error(`leyendo la solicitud ${solId}: ${error.message}`);
        sol = data;
      }
      const meta = (sol?.metadata ?? {}) as Record<string, any>;
      const cobro = plan.quien ?? sol?.employee_id ?? env.tomado_por ?? null;

      const filas: Record<string, unknown>[] = [];
      for (const { credito, abono } of senalados) {
        const { data: esp, error: eEsp } = await supabase.from("creditos_de_clientes")
          .select("cliente, factura_erp, saldo, customer_id").eq("branch_id", sala).eq("credito_erp", credito).maybeSingle();
        if (eEsp) throw new Error(`leyendo el crédito ${credito}: ${eEsp.message}`);
        const monto = Number(Number(abono.monto).toFixed(2));
        const saldoDespues = esp?.saldo == null ? null : Number(esp.saldo);
        filas.push({
          branch_id: sala, credito_erp: credito, factura_erp: esp?.factura_erp ?? null,
          cliente: String(esp?.cliente ?? ""), monto, forma: abono.forma,
          documento: plan.documento || abono.documento || null,
          saldo_antes: saldoDespues == null ? null : Number((saldoDespues + monto).toFixed(2)),
          saldo_despues: saldoDespues,
          // Quien cobró, y cuando se cobró: el corte de ESE día lo cuenta.
          abonado_por: cobro, created_at: env.created_at, erp_abono_id: String(abono.erp_id),
          comprobante_url: (meta.comprobante_url as string | null) || null, lectura: meta.lectura ?? null,
          fecha_documento: (meta.fecha_documento as string | null) || null, pos_proveedor: (meta.pos as string | null) || null,
        });
      }

      const aplicado = Number(filas.reduce((t, f) => t + Number(f.monto), 0).toFixed(2));
      const respuesta = { ok: true, a_mano: true, aplicado, faltan, ...(aviso ? { aviso } : {}),
        aplicaciones: filas.map((f) => ({ credito: f.credito_erp, monto: f.monto, saldo_despues: f.saldo_despues })) };
      const renglones = (Array.isArray(meta.creditos) ? meta.creditos : []) as Record<string, unknown>[];
      const metaFinal = sol ? {
        ...meta, resuelto_por: quien.id, resuelto_a_mano: motivo,
        creditos: renglones.map((r) => {
          const c = String(r.credito ?? "");
          const decidido = filas.some((f) => f.credito_erp === c) ? "APROBADO"
            : plan.cobros!.some((x) => x.credito === c) ? null : "RECHAZADO";
          return { ...r, decision: decidido };
        }),
      } : null;
      const cierre = metaFinal ? { status: "APPROVED", approver_id: quien.id, metadata: metaFinal } : null;

      return await cerrarAMano({
        p_clase: "cobro_credito", p_id: clave, p_visto: env.tomado_at, p_decision: decision,
        p_filas: filas.filter((f) => !yaAnotados.has(String(f.erp_abono_id))),
        p_respuesta: sol ? { respuesta, cierre, a_mano: motivo, por: quien.id } : { ...respuesta, motivo, por: quien.id },
        p_solicitud: solId && metaFinal ? solId : null, p_cierre: metaFinal,
        p_detalle: { faltan, dudosos: resto.dudosos,
          abonos: filas.map((f) => ({ credito: f.credito_erp, abono: f.erp_abono_id, monto: f.monto, forma: f.forma })) },
        p_resultado: { ok: true, clase: "cobro_credito", id: clave, decision, queda: "hecho", anotados: filas.length, faltan, ...(aviso ? { aviso } : {}) },
      });
    }

    // ── PAGAR — un documento que cubre uno o VARIOS créditos ─────────────
    //
    // Pregunta del usuario (2-sep): «¿qué pasa si hace una sola transferencia
    // para pagar 3 créditos?». No es un caso raro: medido, **24 de los 43
    // clientes con saldo tienen más de un crédito**, y uno tiene once.
    //
    // Un PAGO es el documento —un monto, una referencia, una vez— y los ABONOS
    // dicen cuánto de él se aplicó a cada crédito. Sin esa separación, el mismo
    // comprobante se anexaría N veces y la suma de los abonos daría el triple
    // de lo que el banco movió.
    if (accion === "pagar") {
      const sala = Number(body.sala);
      const forma = String(body.forma ?? "Efectivo");
      const documento = String(body.documento ?? "").trim();
      const montoDoc = Number(body.montoDocumento);
      const aplicaciones: { credito: string; monto: number }[] =
        Array.isArray(body.aplicaciones) ? body.aplicaciones : [];

      const entrada = mapa.find((e) => e.branchId === sala);
      if (!entrada) return responder({ ok: false, error: "Esa sucursal no está configurada." }, 400);
      if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== sala) {
        return responder({ ok: false, error: "Solo puedes cobrar en tu propia sucursal." }, 403);
      }
      if (!FORMAS.includes(forma)) {
        return responder({ ok: false, error: "Esa forma de pago no se acepta." }, 400);
      }
      if (!aplicaciones.length) {
        return responder({ ok: false, error: "No se eligió a qué crédito aplicar el pago." }, 400);
      }
      const limpias = aplicaciones
        .map((a) => ({ credito: String(a?.credito ?? "").trim(), monto: Number(a?.monto) }))
        .filter((a) => a.credito && Number.isFinite(a.monto) && a.monto > 0);
      if (limpias.length !== aplicaciones.length) {
        return responder({ ok: false, error: "Hay una fila sin crédito o sin monto." }, 400);
      }
      for (const a of limpias) {
        if (await reposicionPendiente(supabase, sala, a.credito)) {
          return responder({ ok: false, error: `Crédito ${a.credito}: ${MENSAJE_PENDIENTE}` }, 409);
        }
      }
      const suma = Number(limpias.reduce((t, a) => t + a.monto, 0).toFixed(2));
      if (!(Number.isFinite(montoDoc) && montoDoc > 0)) {
        return responder({ ok: false, error: "Falta el monto del pago." }, 400);
      }

      /* ── Un voucher que paga el crédito Y otra venta (2026-11-25) ──────
       *
       * Pedido del usuario: «la diferencia es porque se cobró una aplicación
       * de inyección … no se puede cobrar aparte, se hace un solo cobro». Lo
       * que sobra del papel sobre lo abonado tiene que tener DUEÑO: quien cobra
       * dice el número de la otra venta y acá se comprueba que existe en la
       * sucursal, que es válida y que le alcanza. Sin número, la regla de
       * siempre: la suma tiene que dar exacto. */
      /* Llega como `{ id }` cuando la pantalla la encontró sola (lo normal) o
       * como `{ numero }` cuando quien cobra la escribió. */
      const idOtra = Number((body.otraVenta as { id?: unknown } | null)?.id);
      const tieneIdOtra = Number.isInteger(idOtra) && idOtra > 0;
      // 'movimiento' = un ingreso de caja (la aplicación de una inyección); si no, una venta.
      const claseOtra = (body.otraVenta as { clase?: unknown } | null)?.clase === "movimiento" ? "movimiento" : "venta";
      const numeroOtra = tieneIdOtra ? `#${idOtra}`
        : String((body.otraVenta as { numero?: unknown } | null)?.numero ?? "").trim().slice(0, 40);
      const parteOtra = numeroOtra ? Number((montoDoc - suma).toFixed(2)) : 0;
      if (numeroOtra && forma === "Efectivo") {
        return responder({ ok: false, error: "Un cobro en efectivo no lleva otra venta: se cobra cada una por su lado." }, 400);
      }
      if (numeroOtra && !(parteOtra > 0.004)) {
        return responder({
          ok: false,
          error: `Lo repartido suma ${suma.toFixed(2)} y el pago es de ${montoDoc.toFixed(2)}: no sobra nada para otra venta.`,
        }, 400);
      }
      /* La suma tiene que dar EXACTO. Aceptar menos dejaría una diferencia sin
       * dueño: el banco movió $50 y el portal explicaría $45, y esos $5 no
       * aparecerían en ninguna cuenta hasta la conciliación del mes. Si el
       * cliente pagó de más, eso es un saldo a favor y el sistema de la caja no
       * sabe qué es — hay que decirlo, no repartirlo. */
      if (!numeroOtra && Math.abs(suma - montoDoc) > 0.004) {
        return responder({
          ok: false,
          error: suma < montoDoc
            ? `El pago es de ${montoDoc.toFixed(2)} y lo repartido suma ${suma.toFixed(2)}. `
              + `Faltan ${(montoDoc - suma).toFixed(2)} por aplicar.`
            : `Lo repartido suma ${suma.toFixed(2)} y el pago es de ${montoDoc.toFixed(2)}.`,
        }, 400);
      }

      /* El mismo comprobante no se puede usar dos veces. Lo garantiza un índice
       * único, pero se comprueba ANTES de tocar el sistema de la caja: llegar
       * al índice significaría haber abonado ya y no poder registrarlo. */
      if (forma !== "Efectivo" && documento) {
        const { data: yaUsado, error: eDup } = await supabase
          .from("creditos_pagos").select("id, cliente, created_at")
          .eq("forma", forma).eq("documento", documento).maybeSingle();
        if (eDup) console.error("[creditos-erp] duplicado:", eDup.message);
        if (yaUsado) {
          return responder({
            ok: false,
            error: `Ese comprobante ya se usó el ${String(yaUsado.created_at).slice(0, 10)} `
                 + `para ${yaUsado.cliente}.`,
          }, 409);
        }
      }

      /* La otra venta, comprobada ANTES de tocar la caja. Hoy o ayer, en esta
       * sucursal, válida, y con total libre para lo que sobra (lo que otros
       * vouchers ya le atribuyeron se descuenta). Si la venta se acaba de
       * hacer puede tardar un minuto en aparecer: el mensaje lo dice. */
      let ventaOtra: { id: number; correlativo: string; clase: "venta" | "movimiento" } | null = null;
      if (numeroOtra) {
        const { data: cands, error: eV } = tieneIdOtra
          ? await supabase.rpc("ventas_para_completar_voucher", {
            p_branch_id: sala, p_monto: parteOtra, p_id: idOtra, p_clase: claseOtra,
          })
          : await supabase.rpc("venta_que_completa_un_voucher", { p_branch_id: sala, p_numero: numeroOtra });
        if (eV) throw new Error(`buscando la otra venta: ${eV.message}`);
        const lista = (Array.isArray(cands) ? cands : []) as {
          id: number; correlativo?: string; documento?: string; total: number; valida: boolean; ya_cubierto: number;
        }[];
        const validas = lista.filter((v) => v.valida);
        if (!validas.length) {
          return responder({
            ok: false,
            error: tieneIdOtra
              ? (claseOtra === "movimiento"
                ? (lista.length ? "Ese ingreso está anulado o no se pagó con tarjeta. Elige otro."
                  : "Ese ingreso ya no está entre los de hoy de esta sucursal. Elige otro.")
                : (lista.length ? "Esa venta está anulada. Elige otra."
                  : "Esa venta ya no está entre las de hoy de esta sucursal. Elige otra."))
              : lista.length
              ? `La venta ${numeroOtra} está anulada. Revisa el número.`
              : `No encuentro la venta ${numeroOtra} de hoy en esta sucursal. Revisa el número; `
                + "si la acabas de hacer, espera un minuto y vuelve a intentarlo.",
          }, 409);
        }
        if (validas.length > 1) {
          return responder({
            ok: false,
            error: `Hay más de una venta con el número ${numeroOtra}. Escribe el número completo del ticket.`,
          }, 409);
        }
        const v = validas[0];
        const docOtra = String(v.documento ?? v.correlativo ?? "");
        const libre = Number((Number(v.total) - Number(v.ya_cubierto || 0)).toFixed(2));
        if (parteOtra > libre + 0.004) {
          return responder({
            ok: false,
            error: `Del comprobante sobran ${parteOtra.toFixed(2)}, pero a ${claseOtra === "movimiento" ? "el ingreso" : "la venta"} ${tieneIdOtra ? docOtra : numeroOtra} `
                 + `sólo le quedan ${Math.max(0, libre).toFixed(2)} por pagar. Revisa el número o los montos.`,
          }, 409);
        }
        ventaOtra = { id: Number(v.id), correlativo: docOtra, clase: tieneIdOtra ? claseOtra : "venta" };
      }

      /* ── Un crédito que espera firma no se cobra por otro lado (HA1) ────
       *
       * Desde el 3-sep un cobro en aprobación NO se aplica: el crédito sigue
       * con su saldo y lo único que dice que ya tiene dueño es la reserva. La
       * pantalla apagaba el botón, pero `pagar` no la miraba — y el reparto de
       * una transferencia entre varios créditos sí lo proponía. Cobrarlo acá y
       * aprobar después la solicitud es cobrarlo dos veces. */
      const { data: reservados, error: eReservados } = await supabase
        .from("creditos_cobros_por_aprobar").select("credito_erp")
        .eq("branch_id", sala).is("resuelto_at", null)
        .in("credito_erp", limpias.map((a) => a.credito));
      if (eReservados) throw new Error(`leyendo las reservas: ${eReservados.message}`);
      if (reservados?.length) {
        return responder({
          ok: false,
          error: `El crédito ${reservados.map((r) => r.credito_erp).join(", ")} tiene un cobro esperando `
               + "aprobación. Hay que resolver ése primero.",
        }, 409);
      }

      /* ── La lectura del comprobante, la que firmó el SERVIDOR (HA5) ─────
       *
       * Pedido del usuario (2026-09-04), sobre el pago QR que trabó un cobro:
       * «debería de quedar como solicitud, a admin, así validan si se hizo
       * efectivo el pago y confirman, sólo cuando hay duda o pasa eso del
       * beneficiario».
       *
       * La duda la decide `leer-pago-de-credito`, y su respuesta viaja por el
       * navegador. Hasta el 2026-10-23 se le creía tal cual: con mandar
       * `lectura.nombreSinReconocer: false` una transferencia a una cuenta
       * personal entraba aplicada. Ahora sólo cuenta una lectura FIRMADA por el
       * servidor, de esta persona, de esta forma y reciente; sin eso el cobro
       * no se pierde, va a aprobación. La bandera del navegador sólo puede
       * SUMAR: si pide firma, va a firma. */
      const lecturaFirmada = await verificarLectura(
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, body.lectura, String(quien.id), forma);
      /* «Por más de lo que debe» deja de frenar sólo cuando lo que sobra ya
       * tiene dueño comprobado: la otra venta. */
      const excesoConDueno = lecturaFirmada.valida
        && lecturaFirmada.veredicto === "MONTO_MAYOR_AL_SALDO" && ventaOtra !== null;
      if (lecturaFirmada.valida && lecturaFirmada.veredicto !== "OK" && !excesoConDueno) {
        return responder({
          ok: false,
          error: "El comprobante no pasó la lectura. Vuelve a leerlo o cobra con otra forma.",
        }, 409);
      }
      const decision = decidirAprobacion({
        forma, pideElNavegador: body.requiereAprobacion === true, lectura: lecturaFirmada,
      });
      const dudaDeBeneficiario = decision.porBeneficiario || decision.porLecturaSinFirma;
      const pideAprobacion = decision.pide;
      if (decision.porLecturaSinFirma) {
        console.log(`[creditos-erp] pagar sala=${sala}: lectura sin firma válida `
          + `(${(lecturaFirmada as { motivo?: string }).motivo ?? "?"}) → aprobación`);
      }

      /* El EFECTIVO no espera, y esto no es una preferencia: ese dinero está
       * en el cajón desde que el cliente lo puso. Sin registrarlo en la caja,
       * el conteo del día daría un sobrante del tamaño del cobro — el mismo
       * defecto que costó anunciar +$78.40 sobre un faltante de $9.85, al
       * revés. Decisión del usuario (3-sep): el efectivo no pide aprobación.
       *
       * La guarda vive acá y no sólo en la pantalla: el navegador puede mandar
       * la bandera con cualquier forma. */
      if (pideAprobacion && forma === "Efectivo") {
        return responder({
          ok: false,
          error: "Un cobro en efectivo no puede quedar esperando aprobación: "
               + "ese dinero ya está en la caja y tiene que cuadrar con el conteo del día.",
        }, 400);
      }

      /* ── El MISMO intento no escribe dos veces (HA3, 2026-10-23) ───────
       *
       * Si la llamada corta —504 del gateway, la red del mostrador— con el
       * abono ya hecho, la pantalla dice «No se pudo cobrar» y el segundo toque
       * cobraba otra vez: un abono parcial cabe dos veces en el saldo, y las
       * dos filas suben el esperado del corte por un dinero que entró una sola
       * vez. El diálogo genera `clave_envio` UNA vez por intento y la manda
       * igual en cada reintento; acá se reclama antes de tocar la caja. Es el
       * mismo patrón que `operar-caja`, pero reclamando ANTES y no anotando
       * después: dos peticiones simultáneas no pasan las dos. */
      const claveCruda = String(body.clave_envio ?? "").trim().slice(0, 100);
      /* Sin clave no se cobra (2026-12-17, revisión): sin ella nada frena un
       * reintento de red. El portal y la app la mandan siempre. */
      if (!claveCruda) {
        return responder({ ok: false, error: "Vuelve a abrir el cobro e inténtalo de nuevo." }, 400);
      }
      const claveEnvio = claveCruda ? `pagar:${claveCruda}` : null;
      let toma: Toma | null = null;
      if (claveEnvio) {
        toma = await tomarEnvio(supabase, claveEnvio, sala, String(quien.id));
        if (!toma.tomado) {
          if (toma.estado === "hecho") {
            console.log(`[creditos-erp] pagar repetido: ${claveEnvio}`);
            return responder({ ...(toma.respuesta ?? { ok: true }), repetido: true });
          }
          return responder({
            ok: false, codigo: "envio_en_curso",
            error: "Ese cobro ya se está enviando a la caja. Espera un momento y revisa el saldo "
                 + "del crédito antes de volver a intentarlo.",
          }, 409);
        }
      }
      /* Si se llegó a LLAMAR al origen para abonar, el reclamo no se suelta
       * aunque algo falle después: una llamada que cortó por tiempo pudo haber
       * entrado. Se retoma a los 10 minutos revisando el historial. */
      let tocoLaCaja = false;
      const soltar = async () => { if (claveEnvio) await soltarEnvio(supabase, claveEnvio, Boolean(toma?.tomado && toma.retomado)); };
      const terminar = async (r: Record<string, unknown>) => {
        if (claveEnvio) await terminarEnvio(supabase, claveEnvio, r);
      };

      try {
        // El saldo vivo de cada crédito, releído del ORIGEN por la FECHA de cada
        // uno. Se agrupan las fechas: varios créditos del mismo día son una sola
        // lectura, y lo normal es que un cliente deba de días cercanos.
        const { data: enEspejo, error: eEspejo } = await supabase
          .from("creditos_de_clientes").select("credito_erp, fecha, cliente, customer_id")
          .eq("branch_id", sala).in("credito_erp", limpias.map((a) => a.credito));
        if (eEspejo) console.error("[creditos-erp] espejo:", eEspejo.message);
        const porCredito = new Map((enEspejo ?? []).map((r) => [r.credito_erp, r]));

        const fechas = [...new Set((enEspejo ?? []).map((r) => String(r.fecha)))];
        const vivos = new Map<string, Awaited<ReturnType<typeof creditosDeLaSala>>[number]>();
        const leidos: Awaited<ReturnType<typeof creditosDeLaSala>> = [];
        const ventanas = fechas.length
          ? fechas.map((f) => ({ desde: f, hasta: f }))
          : [{ desde: "2020-01-01", hasta: diaSV() }];
        for (const v of ventanas) {
          const filas = await creditosDeLaSala(cookie, entrada.erpId, v.desde, v.hasta);
          for (const c of filas) { vivos.set(c.credito, c); leidos.push(c); }
        }

        /* Retomando un intento que otra ejecución dejó a medias: lo que ésa
         * alcanzó a abonar ya está en el historial de cada crédito y NO se vuelve
         * a escribir — ni se cuenta contra el saldo, que ya lo descontó. */
        const retomado = Boolean(toma?.tomado && toma.retomado);
        let plan = await planDelEnvio(supabase, claveEnvio!, retomado, forma, documento, limpias, quien.id);
        const yaEntraron = new Map<string, string | null>();
        if (toma?.tomado && toma.retomado && toma.desde) {
          const desde = diaSV(Date.parse(toma.desde));
          const usados = new Set<string>();
          for (const a of limpias) {
            const v = abonoAlRetomar(
              await abonosDelCredito(cookie, entrada.erpId, a.credito),
              { credito: a.credito, monto: a.monto, forma, documento, desde }, plan, usados);
            if (v.estado === "ambiguo") {
              // No se toca la caja y el envío queda abierto: lo ve el juez.
              console.error(`[creditos-erp] ${claveEnvio}: retome ambiguo en ${a.credito}, queda para revisar`);
              return responder({ ok: false, codigo: "abono_ambiguo", error: MENSAJE_AMBIGUO }, 409);
            }
            if (v.estado === "entro") { yaEntraron.set(a.credito, v.abono.erp_id); if (v.abono.erp_id) usados.add(v.abono.erp_id); }
          }
        }
        if (!plan) {
          const { data: env, error: eEnv } = await supabase.from("creditos_cobro_envios").select("id").eq("clave", claveEnvio!).single();
          if (eEnv) throw new Error(`leyendo el envío ${claveEnvio}: ${eEnv.message}`);
          plan = planNuevo(env.id, forma, documento, limpias, quien.id);
          await guardarPlan(supabase, claveEnvio!, plan);
        }
        const planListo: PlanDelEnvio = plan;

        /* Lo que el cliente ya pagó en su reserva y entra solo en unos minutos
         * (2026-12-26): no se le cobra otra vez. */
        const yaPago = await pagadoSinAbonar(supabase, sala, limpias.map((a) => a.credito));

        for (const a of limpias) {
          if (yaEntraron.has(a.credito)) continue;
          const vivo = vivos.get(a.credito);
          const pago = yaPago.get(a.credito) ?? 0;
          if (vivo && pago > 0 && a.monto > vivo.saldo - pago + 0.004) {
            await soltar();
            const queda = Math.max(0, vivo.saldo - pago);
            return responder({ ok: false, codigo: "ya_pagado",
              error: `${vivo.cliente} ya pagó $${pago.toFixed(2)} de esa factura en su reserva. Entra solo en unos minutos. `
                + (queda > 0.004 ? `Cobra sólo $${queda.toFixed(2)}.` : "No le cobres nada."),
            }, 409);
          }
          if (!vivo) {
            await soltar();
            return responder({ ok: false, error: `El crédito ${a.credito} no existe en esta sucursal.` }, 404);
          }
          if (a.monto > vivo.saldo + 0.004) {
            await soltar();
            return responder({
              ok: false,
              error: `${vivo.cliente}: el crédito del ${vivo.fecha} debe ${vivo.saldo.toFixed(2)} `
                   + `y se le quiso aplicar ${a.monto.toFixed(2)}.`,
            }, 409);
          }
        }

        /* ── El cobro que espera firma NO se aplica ────────────────────────
         *
         * Decisión del usuario (3-sep), mirando la pantalla: «ahorita sale como
         * pagado, ¿no debería quedar como pendiente y con saldo? … si se aprueba
         * pasa a pagado, si se descarta continúa con saldo».
         *
         * Invierte lo del 2-sep. El motivo es que un abono aplicado deja el
         * crédito en $0.00, y un cero que todavía puede volver a subir se lee
         * como cobrado — nadie mira la solicitud detrás. Ahora el cobro se
         * GUARDA: al aprobar se abona de verdad, y al devolverlo no hay nada que
         * deshacer porque el saldo nunca bajó.
         *
         * Va DESPUÉS de validar el saldo vivo contra el origen y ANTES de
         * escribirle: lo que se guarda ya se comprobó que cabe, y no se toca
         * nada. */
        if (pideAprobacion) {
          const ficha = porCredito.get(limpias[0].credito);
          const beneficiarioLeido = String(
            (body.lectura as { leido?: { beneficiario?: unknown } } | null)?.leido?.beneficiario ?? "",
          ).trim();
          const renglones = limpias.map((a) => {
            const vivo = vivos.get(a.credito)!;
            return {
              credito: a.credito, monto: a.monto,
              cliente: vivo.cliente, fecha: vivo.fecha,
              factura_erp: vivo.factura_erp, saldo_antes: vivo.saldo,
              decision: null, motivo: null,
            };
          });

          const { data: sol, error: eSol } = await supabase.from("approval_requests").insert({
            type: "ABONO_APROBACION",
            employee_id: quien.id,
            status: "PENDING",
            /* La nota es el MOTIVO que escribió quien cobró —la pantalla se lo
             * exige, mínimo 5 caracteres—, no el número del documento: ése ya
             * viaja en `detalle`. */
            /* Cuando el cobro llegó acá por la duda del beneficiario, la nota lo
             * DICE: quien firma tiene que saber qué se le está preguntando. Sin
             * esto le llega un abono normal y no hay nada que le indique que lo
             * que se le pide es comprobar que el dinero entró. */
            /* La frase exacta por causa vive en `notaDeAprobacion`
             * (_shared/cobroCredito.ts), probada en tests/unit. */
            note: notaDeAprobacion({
              forma, monto: montoDoc,
              pideElNavegador: body.requiereAprobacion === true,
              hayLectura: body.lectura != null,
              lectura: lecturaFirmada,
              formaLeida: (body.lectura as { forma?: string } | null)?.forma ?? null,
              decision, beneficiarioLeido,
              motivo: String(body.motivo ?? ""), documento,
            }) + (ventaOtra
              ? ` Del comprobante, ${parteOtra.toFixed(2)} son ${ventaOtra.clase === "movimiento" ? "del ingreso" : "de la venta"} ${ventaOtra.correlativo}.`
              : ""),
            metadata: {
              branch_id: sala, cliente: ficha?.cliente ?? renglones[0].cliente,
              customer_id: ficha?.customer_id ?? null,
              monto: Number(montoDoc.toFixed(2)),
              detalle: documento || null,
              forma,
              /* Todo lo que hace falta para APLICARLO después vive acá. Al
               * aprobar no se le vuelve a preguntar al navegador: si el monto o
               * la forma viajaran en la decisión, quien firma podría abonar algo
               * distinto de lo que se pidió. */
              fecha_documento: body.fechaDocumento || null,
              pos: body.pos || null,
              comprobante_url: body.comprobanteUrl || null,
              lectura: body.lectura || null,
              /* Por qué esta solicitud existe. `dudaDeBeneficiario` distingue el
               * cobro que alguien mandó a firmar del que el portal mandó solo. */
              por_beneficiario: dudaDeBeneficiario,
              /* La parte del papel que pagó otra venta. Al aprobar se anota en
               * el pago; no se abona a ningún crédito. */
              otra_venta: ventaOtra
                ? { id: ventaOtra.id, clase: ventaOtra.clase, documento: ventaOtra.correlativo, monto: parteOtra }
                : null,
              creditos: renglones,
            },
          }).select("id").single();
          if (eSol) throw new Error(`creando la solicitud: ${eSol.message}`);

          /* La reserva. Sin esto el crédito queda con saldo y sin nada que diga
           * que ya lo están cobrando: dos personas lo cobran y el cliente paga
           * dos veces. El índice único es la garantía; el 23505 se traduce acá.
           *
           * Si falla, la solicitud NO puede quedar viva: sería un cobro esperando
           * firma sobre un crédito que sigue libre. Se borra —y la reserva se va
           * con ella por el CASCADE— y se avisa. */
          const { error: eRes } = await supabase.from("creditos_cobros_por_aprobar").insert(
            renglones.map((r) => ({
              solicitud_id: sol.id, branch_id: sala,
              credito_erp: r.credito, cliente: r.cliente, monto: r.monto,
            })),
          );
          if (eRes) {
            /* El borrado NO se descarta. Si falla, la solicitud queda VIVA sin su
             * reserva: un cobro esperando firma sobre un crédito que sigue libre,
             * o sea el agujero que la reserva vino a tapar. Se anota con el id
             * para poder ir a buscarla, y el mensaje al usuario lo dice: hay algo
             * a medias que alguien tiene que mirar. */
            const { error: eBorrar } = await supabase.from("approval_requests")
              .delete().eq("id", sol.id);
            if (eBorrar) {
              console.error(`[creditos-erp] solicitud ${sol.id} sin reserva y no se pudo borrar: ${eBorrar.message}`);
              return responder({
                ok: false,
                error: "El cobro no se registró y quedó una solicitud a medias. "
                     + "Avísale a Soporte antes de volver a intentarlo.",
              }, 500);
            }
            await soltar();
            if (String((eRes as { code?: string }).code) === "23505") {
              return responder({
                ok: false,
                error: "Uno de esos créditos ya tiene un cobro esperando aprobación. "
                     + "Hay que resolver ése primero.",
              }, 409);
            }
            throw new Error(`reservando los créditos: ${eRes.message}`);
          }

          const pedida = {
            ok: true,
            solicitud: sol.id,
            aprobacionPedida: true,
            /* `aplicado: 0` y no el monto: no entró nada. Decir el monto acá
             * haría que la pantalla anunciara un cobro que todavía no ocurrió. */
            aplicado: 0,
            aplicaciones: renglones.map((r) => ({
              credito: r.credito, monto: r.monto, saldo_despues: r.saldo_antes,
            })),
          };
          await terminar(pedida);
          return responder(pedida);
        }

        /* ── Se escribe en el origen, de a uno ─────────────────────────────
         * No hay forma de hacerlo atómico: el sistema de la caja recibe un abono
         * por llamada. Si el tercero falla, los dos primeros YA entraron y ese
         * dinero se movió — así que no se deshace nada y se registra lo que sí
         * entró. Lo que NO se puede hacer es contestar 200: quien cobra tiene que
         * saber que el pago quedó a medias, con el cliente todavía enfrente. */
        const hechos: { credito: string; monto: number; vivo: typeof leidos[number]; erp: unknown }[] = [];
        const fallidos: string[] = [];
        for (const a of limpias) {
          const vivo = vivos.get(a.credito) ?? { credito: a.credito, saldo: a.monto, cliente: "", fecha: "", factura_erp: "" } as typeof leidos[number];
          if (yaEntraron.has(a.credito)) {
            // Ya estaba: lo abonó el intento anterior. Se anota, no se repite.
            hechos.push({ credito: a.credito, monto: a.monto, vivo: { ...vivo, saldo: Number((vivo.saldo + a.monto).toFixed(2)) },
                          erp: { id_abono_credito: yaEntraron.get(a.credito) } });
            continue;
          }
          await fotoAntesDeAbonar(supabase, claveEnvio!, planListo,
            async () => (await abonosDelCredito(cookie, entrada.erpId, a.credito)).map((x) => String(x.erp_id ?? "")).filter(Boolean),
            a.credito);
          tocoLaCaja = true;
          const r = await abonarEnOrigen(cookie, a.credito, a.monto, forma, documentoParaLaCaja(documento, planListo));
          if (!r.ok) {
            fallidos.push(`${a.credito} (${a.monto.toFixed(2)})`);
            continue;
          }
          hechos.push({ credito: a.credito, monto: a.monto, vivo, erp: r.datos });
        }

        if (!hechos.length) {
          /* El origen contestó que no a todos: no entró nada, se puede volver a
           * intentar con la misma clave. */
          await soltar();
          return responder({
            ok: false,
            error: "La caja no aceptó el pago. Vuelve a intentarlo; si sigue igual, avisa a Soporte.",
          }, 502);
        }

        // Releer para CONFIRMAR y refrescar el espejo al instante.
        const confirmados = new Map<string, number>();
        try {
          for (const v of ventanas) {
            const filas = await creditosDeLaSala(cookie, entrada.erpId, v.desde, v.hasta);
            for (const c of filas) confirmados.set(c.credito, c.saldo);
            const { error: eSync } = await supabase.rpc("sync_creditos_batch", {
              p_filas: filas.map((c) => ({ ...c, branch_id: sala })),
            });
            if (eSync) console.error(`[creditos-erp] espejo: ${eSync.message}`);
          }
        } catch (e) {
          console.error(`[creditos-erp] releer sala=${sala}: ${(e as Error).message}`);
        }

        const ficha = porCredito.get(hechos[0].credito);
        const aplicado = Number(hechos.reduce((t, h) => t + h.monto, 0).toFixed(2));

        const { data: pago, error: ePago } = await supabase.from("creditos_pagos").insert({
          branch_id: sala,
          customer_id: ficha?.customer_id ?? null,
          cliente: ficha?.cliente ?? hechos[0].vivo.cliente,
          forma,
          // El monto del DOCUMENTO cuando entró completo; lo aplicado cuando
          // quedó a medias. Guardar el del papel sobre un pago parcial diría que
          // entró un dinero que el portal no puede explicar. La parte de otra
          // venta va en su columna: no se abonó a ningún crédito.
          monto: fallidos.length ? aplicado : Number((montoDoc - parteOtra).toFixed(2)),
          otra_venta_id: ventaOtra?.clase === "venta" ? ventaOtra.id : null,
          otro_movimiento_id: ventaOtra?.clase === "movimiento" ? ventaOtra.id : null,
          otra_venta_documento: ventaOtra?.correlativo ?? null,
          otra_venta_monto: ventaOtra ? parteOtra : null,
          documento: documento || null,
          fecha_documento: body.fechaDocumento || null,
          pos_proveedor: body.pos || null,
          comprobante_url: body.comprobanteUrl || null,
          lectura: body.lectura || null,
          registrado_por: quien.id,
        }).select("id").single();
        if (ePago) console.error("[creditos-erp] creditos_pagos:", ePago.message);

        const { error: eAbonos } = await anotarAbonos(supabase, 
          hechos.map((h) => ({
            pago_id: pago?.id ?? null,
            branch_id: sala,
            credito_erp: h.credito,
            factura_erp: h.vivo.factura_erp,
            cliente: h.vivo.cliente,
            monto: Number(h.monto.toFixed(2)),
            forma,
            documento: documento || null,
            saldo_antes: h.vivo.saldo,
            // El saldo CONFIRMADO por el origen, no la resta: es lo que hace que
            // la bitácora sirva para auditar y no sólo para narrar.
            saldo_despues: confirmados.has(h.credito)
              ? confirmados.get(h.credito)
              : Number((h.vivo.saldo - h.monto).toFixed(2)),
            abonado_por: quien.id,
            comprobante_url: body.comprobanteUrl || null,
            lectura: body.lectura || null,
            fecha_documento: body.fechaDocumento || null,
            pos_proveedor: body.pos || null,
            erp_abono_id: (h.erp as Record<string, unknown>)?.id_abono_credito
              ? String((h.erp as Record<string, unknown>).id_abono_credito) : null,
          })),
        );
        if (eAbonos) console.error("[creditos-erp] abonos:", eAbonos.message);

        /* Acá vivía la creación de la solicitud de confirmación, DESPUÉS de haber
         * abonado. Se fue el 2026-09-03 con el cambio de modelo: hoy el cobro que
         * necesita firma ni siquiera llega a este punto — sale más arriba, sin
         * tocar el origen. Ver «El cobro que espera firma NO se aplica». */

        const avisos = [
          fallidos.length
            ? `Entraron ${hechos.length} de ${limpias.length}. NO entró: ${fallidos.join(", ")}. `
              + "Ese dinero no se aplicó; vuelve a intentarlo sólo por lo que faltó."
            : null,
          eAbonos ? "El pago entró, pero no se pudo anotar quién lo recibió. Avísale a Soporte." : null,
        ].filter(Boolean);

        const respuesta = {
          ok: fallidos.length === 0,
          pago_id: pago?.id ?? null,
          aplicado,
          // Llegar acá significa que el cobro NO necesitaba firma: el que la
          // necesita salió mucho antes, sin tocar el origen.
          aprobacionPedida: false,
          aplicaciones: hechos.map((h) => ({
            credito: h.credito,
            monto: h.monto,
            saldo_despues: confirmados.get(h.credito) ?? null,
          })),
          aviso: avisos.length ? avisos.join(" ") : undefined,
        };
        /* HECHO con la respuesta: un reintento de este mismo intento recibe
         * esto mismo y no vuelve a tocar la caja. Lo que faltó se cobra con un
         * intento nuevo (otra clave), que es lo que hace la pantalla. */
        await terminar(respuesta);
        return responder(respuesta, fallidos.length ? 207 : 200);
      } catch (e) {
        if (!tocoLaCaja) await soltar();
        throw e;
      }
    }

    /* ── APLICAR EL ANTICIPO DE LO APARTADO (2026-10-20) ───────────────
     *
     * El sistema de la caja no acepta pago parcial: lo apartado con un pago
     * de por medio que no fue todo en efectivo se factura AL CRÉDITO, y lo
     * que el cliente ya pagó se abona a ese crédito (decisión del usuario:
     * «se envía al crédito, y ahí se abona parcialmente según el tipo de
     * pago»). Ese abono va con la forma «Recibo» y el código de la reserva:
     * el dinero ya entró el día del anticipo —al cajón o por otra vía—, y
     * abonarlo como «Efectivo» lo volvería a sumar al esperado del corte. Lo
     * que falta se cobra después como cualquier crédito, con su forma.
     *
     * El monto y el cliente los decide la base (`apartado_para_retirar`),
     * nunca el navegador; y el crédito tiene que ser de ESE cliente: abonar
     * el anticipo de una persona al crédito de otra no da error en el origen
     * y no se deshace. Después cae al abono de siempre. */
    let anticipoAplicado: { apartado: { encargo_id?: number; saldo_uso_id?: number } | null; codigo: string; monto: number; reclamos: number[]; reservas: number[]; detalle: string | null } | null = null;
    if (accion === "aplicar_anticipo") {
      const sala = Number(body.sala);
      let credito = anticipoAuto ? "" : String(body.credito ?? "").trim();
      if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== sala) {
        return responder({ ok: false, error: "Sólo puedes retirar en tu propia sucursal." }, 403);
      }
      const ref = body.apartado && typeof body.apartado === "object" ? body.apartado as Record<string, unknown> : {};
      // Un saldo a favor apartado para pagar una factura (2026-11-21) se abona igual que un anticipo.
      const apartado: { reserva_id?: number; encargo_id?: number; saldo_uso_id?: number } = anticipoAuto ? {}
        : ref.reserva_id ? { reserva_id: Number(ref.reserva_id) }
        : ref.encargo_id ? { encargo_id: Number(ref.encargo_id) }
        : ref.saldo_uso_id ? { saldo_uso_id: Number(ref.saldo_uso_id) } : {};
      if (!anticipoAuto && !Object.keys(apartado).length) return responder({ ok: false, error: "Falta qué se retira." }, 400);
      let v: any = null;   // lo que dice la base de lo apartado; en automático no hay uno solo
      if (!anticipoAuto) {
        const { data, error: errV } = await supabase.rpc("apartado_para_retirar", { p_branch_id: sala, p_apartado: apartado });
        v = data;
        if (errV || !v) return responder({ ok: false, error: errV?.message || "No se pudo leer lo apartado." }, 409);
        if (v.aplicado) return responder({ ok: false, error: "El anticipo de esto ya se aplicó." }, 409);
        if (!v.listo) return responder({ ok: false, error: "Todavía no está listo para retirar." }, 409);
        if (!(Number(v.pagado) > 0)) return responder({ ok: false, error: "No tiene anticipo que aplicar." }, 409);
      }
      /** Todas las reservas de la factura en una sola operación (o su vista). */
      const deLaFactura = async (facturaErp: string | null, vista: boolean) => {
        let invoiceId = facturaAuto?.id ?? null;
        if (!invoiceId && facturaErp) {
          const { data: si, error: eSi } = await supabase.from("sales_invoices")
            .select("id").eq("branch_id", sala).eq("erp_invoice_id", facturaErp).maybeSingle();
          if (eSi) throw new Error(`leyendo la factura ${facturaErp}: ${eSi.message}`);
          invoiceId = si?.id ?? null;   // recién hecha: todavía no llega; va sólo la elegida
        }
        const { data: r, error: eR } = await supabase.rpc("anticipos_reclamar", {
          p_branch: sala, p_invoice: invoiceId, p_credito: credito || null, p_employee: quien.id,
          p_reserva: apartado.reserva_id ?? null, p_vista: vista,
        });
        if (eR) throw Object.assign(new Error(`reclamando los anticipos: ${eR.message}`), { code: eR.code });
        return r as { ids: number[]; reservas: number[]; monto: number; codigo: string; detalle: string | null };
      };

      /* Sin crédito elegido: se lee el día de HOY de la sala en el origen —la
       * factura al crédito se acaba de hacer y la pasada de diez minutos aún
       * no la trae— y se contestan los créditos de ESE cliente que pueden
       * recibir el anticipo. Elegir entre ellos es de quien tiene la factura
       * en la mano. El amarre con la ficha sale de la factura sincronizada:
       * una recién hecha tarda hasta un minuto. */
      if (!credito) {
        const entrada = mapa.find((e) => e.branchId === sala);
        if (!entrada) return responder({ ok: false, error: "Esa sucursal no está configurada." }, 400);
        /* La preventa de ESTA reserva ya se facturó, y no al crédito
         * (2026-11-23, R-000203): ningún crédito va a aparecer por esperar.
         * Se dice cuál factura es para que se pida su anulación. */
        let facturaContado: Record<string, unknown> | null = null;
        if (apartado.reserva_id && !anticipoAuto) {
          const { data: fc, error: errFc } = await supabase.from("app_reservas")
            .select("preventas!app_reservas_preventa_id_fkey(estado, sales_invoice_id)")
            .eq("id", apartado.reserva_id).maybeSingle();
          if (errFc) console.error(`[creditos-erp] retiro preventa: ${errFc.message}`);
          const pv = (fc as { preventas?: { estado?: string; sales_invoice_id?: number | null } | null } | null)?.preventas;
          if (pv?.estado === "facturada" && pv.sales_invoice_id) {
            const { data: fi, error: errFi } = await supabase.from("sales_invoices")
              .select("correlativo, tipo_pago, total, estado").eq("id", pv.sales_invoice_id).maybeSingle();
            if (errFi) console.error(`[creditos-erp] retiro factura de la preventa: ${errFi.message}`);
            // Ya anulada, deja de estorbar: la nueva al crédito se hace a mano y
            // se busca como cualquier otra. Sólo se avisa de la que sigue viva
            // (FINALIZADA es lo único que `venta_valida` cuenta como venta).
            if (fi && fi.estado === "FINALIZADA" && fi.tipo_pago !== "credito") {
              facturaContado = { correlativo: fi.correlativo, tipo_pago: fi.tipo_pago, total: fi.total };
            }
          }
        }
        const hoy = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);
        try {
          const delDia = await creditosDeLaSala(cookie, entrada.erpId, hoy, hoy);
          if (delDia.length) {
            const { error: errEspejo } = await supabase.rpc("sync_creditos_batch", {
              p_filas: delDia.map((c) => ({ ...c, branch_id: sala })),
            });
            if (errEspejo) console.error(`[creditos-erp] retiro espejo: ${errEspejo.message}`);
          }
        } catch (e) {
          console.error(`[creditos-erp] retiro leer hoy sala=${sala}: ${(e as Error).message}`);
        }
        if (anticipoAuto) {
          // El crédito es el de la factura de la preventa, y nada más.
          const { data: delaFactura, error: errDf } = await supabase.from("creditos_de_clientes")
            .select("credito_erp").eq("branch_id", sala).eq("factura_erp", facturaAuto!.erp).maybeSingle();
          if (errDf) return responder({ ok: false, error: "No se pudo leer el crédito." }, 503);
          if (!delaFactura) return responder({ ok: false, error: "El crédito de esa factura todavía no aparece." }, 404);
          credito = String(delaFactura.credito_erp);
        } else {
          const desde = new Date(Date.now() - 6 * 3600_000 - 3 * 86400_000).toISOString().slice(0, 10);
          const { data: cands, error: errC } = await supabase.from("creditos_de_clientes")
            .select("credito_erp, factura_erp, numero_doc, fecha, saldo, total")
            .eq("branch_id", sala).eq("customer_id", Number(v.customer_id)).gte("fecha", desde)
            .gte("saldo", Number(v.pagado) - 0.004).order("fecha", { ascending: false });
          if (errC) return responder({ ok: false, error: "No se pudieron leer los créditos." }, 503);
          // Cuánto se abonaría a cada uno: van juntas las reservas de esa factura.
          const candidatos = [];
          for (const c of cands ?? []) {
            const r = apartado.reserva_id ? await deLaFactura(String(c.factura_erp ?? ""), true) : null;
            candidatos.push({ ...c, abona: r ? Number(r.monto) : Number(v.pagado), productos: r?.detalle ?? null });
          }
          return responder({ ok: true, candidatos, retiro: v, factura_contado: facturaContado });
        }
      }
      const { data: cred, error: errCred } = await supabase.from("creditos_de_clientes")
        .select("customer_id, saldo, factura_erp").eq("branch_id", sala).eq("credito_erp", credito).maybeSingle();
      if (errCred) return responder({ ok: false, error: "No se pudo leer el crédito." }, 503);
      if (!cred) return responder({ ok: false, error: "Ese crédito todavía no aparece. Espera un minuto y vuelve a intentarlo." }, 404);
      if (v && Number(cred.customer_id) !== Number(v.customer_id)) {
        return responder({ ok: false, error: `Ese crédito no es de ${v.cliente}. Factura al crédito a su nombre.` }, 409);
      }
      /* El anticipo se RECLAMA antes de tocar el origen: el índice único de
       * `apartado_aplicaciones` deja pasar uno solo aunque lleguen dos a la
       * vez (doble toque, portal y teléfono). Un abono en el origen no se
       * deshace, así que el freno tiene que estar antes y no después. Si el
       * origen lo rechaza, se suelta. */
      if (anticipoAuto || apartado.reserva_id) {
        let r: Awaited<ReturnType<typeof deLaFactura>>;
        try { r = await deLaFactura(String(cred.factura_erp ?? ""), false); } catch (e) {
          if ((e as { code?: string }).code === "23505") return responder({ ok: false, error: "El anticipo de esto ya se aplicó." }, 409);
          console.error(`[creditos-erp] ${(e as Error).message}`);
          return responder({ ok: false, error: "No se pudo reservar la aplicación. No se abonó nada." }, 503);
        }
        if (!r?.ids?.length) return responder({ ok: false, error: "El anticipo de esto ya se aplicó." }, 409);
        anticipoAplicado = { apartado: null, codigo: r.codigo, monto: Number(r.monto), reclamos: r.ids, reservas: r.reservas, detalle: r.detalle };
      } else {
        const { data: reclamo, error: errRec } = await supabase.from("apartado_aplicaciones").insert({
          ...apartado, branch_id: sala, modo: "CREDITO", monto: Number(v.pagado), credito_erp: credito, creado_por: quien.id,
        }).select("id").single();
        if (errRec?.code === "23505") return responder({ ok: false, error: "El anticipo de esto ya se aplicó." }, 409);
        if (errRec || !reclamo) return responder({ ok: false, error: "No se pudo reservar la aplicación. No se abonó nada." }, 503);
        anticipoAplicado = { apartado, codigo: String(v.codigo), monto: Number(v.pagado), reclamos: [reclamo.id], reservas: [], detalle: v.producto ?? null };
      }
      body.credito = credito;
      body.monto = anticipoAplicado.monto;
      body.forma = "Recibo";
      body.documento = anticipoAplicado.codigo;
      accion = "abonar";
    }

    // ── ABONAR ───────────────────────────────────────────────────────────
    if (accion === "abonar") {
      /* El abono directo sólo entra por `aplicar_anticipo`, que lo reclama en
       * `apartado_aplicaciones` (2026-12-17, revisión). Pedido a secas no
       * llevaba clave de envío: un reintento de red abonaba dos veces. El
       * cobro de la cartera es `pagar`, con su clave. */
      if (!anticipoAplicado) {
        return responder({ ok: false, error: "Los abonos se cobran desde Cobrar, en Cuentas por cobrar." }, 410);
      }
      /* Si el abono NO entra, el reclamo del anticipo se suelta para poder
       * reintentar. Si la petición lanza, se queda: no se sabe si el origen
       * lo aplicó, y un abono repetido no se deshace. */
      const fallar = async (b: Record<string, unknown>, st: number) => {
        if (anticipoAplicado?.reclamos.length) {
          const { error: errS } = await supabase.from("apartado_aplicaciones").delete().in("id", anticipoAplicado.reclamos);
          if (errS) console.error(`[creditos-erp] soltar reclamos ${anticipoAplicado.reclamos.join(",")}: ${errS.message}`);
        }
        return responder(b, st);
      };
      const sala = Number(body.sala);
      const credito = String(body.credito ?? "").trim();
      const monto = Number(body.monto);
      const forma = String(body.forma ?? "Efectivo");
      const documento = String(body.documento ?? "").trim();

      const entrada = mapa.find((e) => e.branchId === sala);
      if (!entrada) return fallar({ ok: false, error: "Esa sucursal no está configurada." }, 400);
      if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== sala) {
        return fallar({ ok: false, error: "Solo puedes abonar en tu propia sucursal." }, 403);
      }
      if (!credito) return fallar({ ok: false, error: "Falta a qué crédito se abona." }, 400);
      if (!(Number.isFinite(monto) && monto > 0)) {
        return fallar({ ok: false, error: "Falta el monto." }, 400);
      }
      // «Recibo» sólo para el anticipo ya cobrado: ver `aplicar_anticipo`.
      if (!FORMAS.includes(forma) && !(anticipoAplicado && forma === "Recibo")) {
        return fallar({ ok: false, error: "Esa forma de pago no se acepta." }, 400);
      }
      // Un abono corregido de este crédito espera entrar en la caja (2026-12-17).
      if (await reposicionPendiente(supabase, sala, credito)) {
        return fallar({ ok: false, error: MENSAJE_PENDIENTE }, 409);
      }

      /* El saldo se relee del ORIGEN, no se cree el que mandó el navegador.
       * Entre que la pantalla cargó y alguien aprieta pueden haber abonado en
       * la caja: sin esto, un abono de más deja el crédito en saldo negativo y
       * el cliente pagó dos veces.
       *
       * Pero se relee SÓLO EL DÍA de ese crédito, y no el histórico entero:
       * la FECHA de un crédito no cambia nunca, así que sale del espejo del
       * portal y no hace falta ir a buscarla. Medido el 2-sep: la ventana de
       * un día son ~250 ms contra los 17.3 s de la tanda completa, y eso era
       * lo que alguien esperaba parado frente al cliente antes de cada abono.
       *
       * Si el espejo todavía no conoce el crédito —recién vendido, y la pasada
       * de los diez minutos aún no pasó— se cae al histórico. Es lento, pero es
       * el único caso donde no hay fecha de dónde partir. */
      const { data: enEspejo, error: errEspejoLee } = await supabase
        .from("creditos_de_clientes").select("fecha")
        .eq("branch_id", sala).eq("credito_erp", credito).maybeSingle();
      /* Nunca descartar el error de un query: si esta lectura falla en silencio
       * el abono sigue funcionando —cae al histórico entero— pero vuelve a
       * costar 17 s con el cliente enfrente, y nadie sabría por qué. */
      if (errEspejoLee) console.error(`[creditos-erp] espejo lee: ${errEspejoLee.message}`);
      const ventana = enEspejo?.fecha
        ? { desde: String(enEspejo.fecha), hasta: String(enEspejo.fecha) }
        : { desde: "2020-01-01", hasta: new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10) };

      /* Todavía no se mandó nada: si la caja no contesta aquí, el reclamo se
       * suelta y se reintenta solo (2026-12-26). */
      let filas: Awaited<ReturnType<typeof creditosDeLaSala>>;
      try {
        filas = await creditosDeLaSala(cookie, entrada.erpId, ventana.desde, ventana.hasta);
      } catch (e) {
        console.error(`[creditos-erp] anticipo: leer credito=${credito} sala=${sala}: ${(e as Error).message}`);
        return fallar({ ok: false, error: "La caja no contestó. No se abonó nada. Vuelve a intentarlo en un momento." }, 503);
      }
      const vivo = filas.find((c) => c.credito === credito);
      if (!vivo) return fallar({ ok: false, error: "Ese crédito no existe en esta sucursal." }, 404);
      if (monto > vivo.saldo + 0.004) {
        return fallar({
          ok: false,
          error: `Ese crédito debe ${vivo.saldo.toFixed(2)}. No se puede abonar más que eso.`,
          saldo: vivo.saldo,
        }, 409);
      }

      /* Un abono que el portal no hizo (2026-12-26): alguien pudo abonar a mano
       * en la caja justo lo que falta. Solo, no se arriesga a abonarlo dos
       * veces: lo mira una persona. */
      if (anticipoAuto && vivo.abonado > 0.004) {
        const { data: nuestros, error: eN } = await supabase.from("creditos_abonos_portal")
          .select("monto").eq("branch_id", sala).eq("credito_erp", credito).is("anulado_at", null);
        if (eN) return fallar({ ok: false, error: "No se pudieron leer los abonos de ese crédito." }, 503);
        const suma = (nuestros ?? []).reduce((t, a) => t + Number(a.monto), 0);
        if (Math.abs(suma - vivo.abonado) > 0.004) {
          console.error(`[creditos-erp] credito=${credito} sala=${sala}: la caja tiene ${vivo.abonado} abonado y el portal ${suma.toFixed(2)}; no se abona solo`);
          return fallar({ ok: false, error: "Ese crédito ya tiene un abono hecho en la caja. Hay que revisarlo a mano." }, 409);
        }
      }

      /* ⚠️ `id_factura` lleva el ID DEL CRÉDITO. No es un descuido de acá: es
       * el nombre que usa el formulario del origen, y su propio campo oculto
       * viaja con el número del crédito. Mandar el de la factura abonaría al
       * crédito de otra persona sin dar error. La traducción vive en
       * `abonarEnOrigen` y en ningún otro lado. */
      /* Una respuesta que no se entiende NO es «la caja dijo que no»: pudo
       * abonar y fallar al contestar. `abonarEnOrigen` lanza, el reclamo se
       * queda puesto y nadie lo repite solo; a la media hora se avisa. */
      const { ok: entro, datos } = await abonarEnOrigen(cookie, credito, monto, forma, documento);
      if (!entro) {
        return fallar({
          ok: false,
          error: "La caja no aceptó el abono. Vuelve a intentarlo; si sigue igual, avisa a Soporte.",
        }, 502);
      }

      /* ── CONFIRMAR que entró, releyendo esa sala en esa fecha ───────────
       *
       * Idea del usuario (2-sep): «luego de un abono verificar esa fecha y
       * sucursal … para confirmar que sí se hizo». Vale la pena y es barata:
       * una petición sobre el DÍA del crédito trae un puñado de filas, no las
       * 2,387 del histórico.
       *
       * Y no es ceremonia. Hasta acá lo único que decía que el abono entró era
       * el `typeinfo: success` del origen; el saldo que se devolvía era una
       * RESTA hecha en el portal. Si allá el abono se aplicara distinto —o a
       * otro crédito, que es exactamente lo que pasa si se manda el número
       * equivocado y **no da error**—, el portal informaría el saldo bonito y
       * nadie lo sabría. Acá el número que se guarda y se muestra es el que el
       * origen dice tener.
       *
       * Un fallo de la relectura NO invalida el abono: el dinero ya entró. Se
       * cae a la resta y se avisa. */
      let saldoConfirmado: number | null = null;
      let confirmado = false;
      let delDia: Awaited<ReturnType<typeof creditosDeLaSala>> = [];
      try {
        delDia = await creditosDeLaSala(cookie, entrada.erpId, vivo.fecha, vivo.fecha);
        const post = delDia.find((c) => c.credito === credito);
        if (post) { saldoConfirmado = post.saldo; confirmado = true; }
      } catch (e) {
        console.error(`[creditos-erp] releer sala=${sala} fecha=${vivo.fecha}: ${(e as Error).message}`);
      }

      const esperado = Number((vivo.saldo - monto).toFixed(2));
      const saldoFinal = saldoConfirmado ?? esperado;
      // Una diferencia acá no es un redondeo: es que el origen aplicó otra cosa.
      const descuadre = confirmado && Math.abs(saldoFinal - esperado) > 0.004;
      if (descuadre) {
        console.error(`[creditos-erp] descuadre credito=${credito}: esperado ${esperado}, `
                    + `el origen dice ${saldoFinal}`);
      }

      /* El espejo se actualiza YA con lo releído, no dentro de diez minutos.
       * Quien acaba de cobrar mira la pantalla en ese momento, y verla con la
       * deuda vieja se lee como que el abono no entró — y el segundo intento
       * es cobrarle dos veces al cliente. */
      if (delDia.length) {
        const { error: errEspejo } = await supabase.rpc("sync_creditos_batch", {
          p_filas: delDia.map((c) => ({ ...c, branch_id: sala })),
        });
        if (errEspejo) console.error(`[creditos-erp] espejo: ${errEspejo.message}`);
      }

      /* Quién cobró y a qué hora — que es lo que el origen NO guarda: allá el
       * abono queda a nombre del usuario de la caja, que es el mismo para toda
       * la sala. Sin esta fila, «¿quién recibió ese dinero?» no tiene respuesta.
       *
       * Va DESPUÉS del abono y su fallo no lo deshace: el dinero ya entró. Se
       * anota el error y se contesta ok con aviso, que es lo honesto. */
      const { data: anotado, error: errLog } = await supabase.from("creditos_abonos_portal").insert({
        branch_id: sala, credito_erp: credito, factura_erp: vivo.factura_erp,
        cliente: vivo.cliente, monto: Number(monto.toFixed(2)),
        forma, documento: documento || null,
        // El saldo de DESPUÉS es el que el origen confirmó, no la resta: es lo
        // que hace que la bitácora sirva para auditar y no sólo para narrar.
        saldo_antes: vivo.saldo, saldo_despues: saldoFinal,
        abonado_por: quien.id,
        erp_abono_id: datos.id_abono_credito ? String(datos.id_abono_credito) : null,
        detalle: anticipoAplicado?.detalle ?? null,
      }).select("id").maybeSingle();
      if (errLog) console.error(`[creditos-erp] anotar abono credito=${credito}: ${errLog.message}`);

      /* El anticipo queda APLICADO —una vez por reserva o encargo— y lo
       * apartado, entregado. Si esto falla, el abono ya entró: se dice. */
      let errAplicacion: string | null = null;
      if (anticipoAplicado) {
        // La aplicación ya quedó reclamada arriba; acá sólo se entrega.
        if (anticipoAplicado.apartado) {
          const { error: errReg } = await supabase.rpc("apartado_marcar_entregado", {
            p_apartado: anticipoAplicado.apartado, p_employee: quien.id,
          });
          errAplicacion = errReg?.message ?? null;
        } else {
          const { data: mal, error: errReg } = await supabase.rpc("anticipos_abonados", {
            p_ids: anticipoAplicado.reclamos, p_abono: anotado?.id ?? null, p_employee: quien.id,
          });
          errAplicacion = errReg?.message ?? (mal?.length ? mal.join(", ") : null);
        }
        if (errAplicacion) console.error(`[creditos-erp] aplicar anticipo ${anticipoAplicado.codigo}: ${errAplicacion}`);
      }

      const avisos = [
        errAplicacion
          ? `El anticipo se abonó al crédito, pero no se marcó entregado (${errAplicacion}). Márcalo con «Entregado».`
          : null,
        descuadre
          ? `El abono entró, pero el crédito quedó en ${saldoFinal.toFixed(2)} y se esperaba `
            + `${esperado.toFixed(2)}. Revísalo antes de cobrar otra vez.`
          : null,
        !confirmado ? "El abono se mandó, pero no se pudo confirmar el saldo nuevo." : null,
        errLog ? "El abono se hizo, pero no se pudo anotar quién lo recibió. Avísale a Soporte." : null,
      ].filter(Boolean);

      return responder({
        ok: true,
        abono: datos,
        abonado: monto,
        reservas: anticipoAplicado.reservas,
        saldo_despues: saldoFinal,
        confirmado,
        aviso: avisos.length ? avisos.join(" ") : undefined,
      });
    }

    return responder({ ok: false, error: "Acción desconocida." }, 400);
  } catch (e) {
    console.error("creditos-erp:", e);
    return responder({ ok: false, error: (e as Error).message ?? "Error" }, 500);
  }
}));
