import { createClient } from "npm:@supabase/supabase-js@2";
import {
  type ClienteAdmin, checkCronSecret, getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser,
} from "../_shared/security.ts";
import { BASE, login, pedir, leerRespuesta } from "../_shared/erp-dte.ts";
import { bodegaEnPausa } from "../_shared/bodega-en-pausa.ts";
import {
  anotar,
  armarConcepto,
  conSala,
  apartadoQueEstorba,
  avisoDelAreaDeVencidos,
  type RenglonEnRiesgo,
  disponibleEnBodega,
  estadoDeRecepcion,
  leerUbicacion,
  hayEnTexto,
  hoySV,
  identificarTrasladoNuevo,
  lectorDeRecepcion,
  leerBien,
  pendientesDeOrigen,
  repartirEnLotes,
  juntarSinLote,
  esLoteGenerico,
  resolverPresentacion,
  sesionEn as abrirSesionEn,
  traerFila,
  trasladoQueSalioPeseAlFallo,
  RECIBIR,
  TRASLADO,
} from "../_shared/erp-traslado.ts";
import { presupuestoDelWorker } from "../_shared/relojDelWorker.ts";
import { anotarAjuste, descontarYCerrar, soltarAjuste, tomarAjusteFaltante } from "../_shared/faltante-ajuste.ts";
import { asignarLoteAGenerico, fechaRegistradaQueChoca, validarLoteEscrito } from "../_shared/erp-asignar-lote.ts";
import { perecederosSinLote, venceEscrito, venceParaMover } from "../_shared/venceDeCaja.ts";
import {
  type Trabas, devolverFichasHuerfanas, filasDeRecibir, MARGEN_DESTRABE_MS, recibirConDestrabe, trabasEnDetalle,
} from "../_shared/erp-destrabe.ts";

// Empujar producto a otra sala: el traslado al REVÉS.
//
// El portal ya sabía pedir —`aplicar-traslado-inventario`, donde la sala que no
// tiene abre la solicitud y la que tiene confirma—. Esto es el movimiento
// contrario y el más común de una bodega: llega un producto nuevo y hay que
// repartirlo, o uno está próximo a vencer y en esta sala no rota.
//
// ── La diferencia que ordena todo el archivo ───────────────────────────────
// **El producto sale ANTES de que nadie del otro lado opine.** No es una
// decisión de diseño: la caja va con el motorista y la sala de destino la ve
// cuando la tiene enfrente. Así que acá se despacha primero (`despachar`) y
// recién después llega la respuesta (`decidir`), que puede ser aceptar o
// devolver — y devolver es un segundo traslado, de vuelta, que la sala que
// envió confirma cuando la caja está en su estante (`recibir_devolucion`).
//
// ── UN TRASLADO POR RENGLÓN, y por qué no es un detalle ────────────────────
// `aplicar-traslado-inventario` manda un traslado con N líneas, porque del otro
// lado se recibe entero. Acá la decisión es POR PRODUCTO —la sala acepta tres y
// devuelve dos—, y la pantalla de recepción del sistema recibe el traslado
// COMPLETO: no hay forma de recibir media hoja. Entonces cada renglón es su
// propio traslado, igual que en el pedido de Bodega desde el 2026-08-11. Ese es
// el motivo de que exista `envio_linea` y de que el estado no viva en la
// cabecera.
//
// ── Lo que NO vive acá ─────────────────────────────────────────────────────
// Los parsers de las pantallas del sistema: viven en `_shared/erp-traslado.ts`
// y son los mismos que usan las otras tres funciones que mueven inventario. Dos
// copias de un parser de HTML leen la misma pantalla distinto en cuanto una se
// toca.

const sesionEn = (erpSucursal: number) => abrirSesionEn(erpSucursal, login);

/* Cuánto se permite trabajar contra el sistema antes de cortar y contestar qué
 * se hizo. Una Edge Function vive 150 s; 110 s deja margen para escribir el
 * resultado y responder. Lo que quede sin hacer se retoma apretando de nuevo:
 * cada renglón lleva su propio estado, así que reintentar no repite nada. */
const PRESUPUESTO_MS = 110_000;

// Bodega: la única sala con dos ubicaciones (estante y área de vencidos).
const ERP_BODEGA = 6;

// Lo que entra a Bodega por estos motivos no se vende: va a su área de
// vencidos y no al estante (ver `destinoVencidos`). Son rótulos de
// `motivos_envio()`, que es la que manda.
const MOTIVOS_AL_AREA_DE_VENCIDOS = ["Próximo a vencer", "Avería"];

interface Linea {
  id: string;
  posicion: number;
  erp_product_id: number;
  descripcion: string | null;
  presentacion_tipo: string;
  factor: number;
  cantidad: number;
  unidades: number;
  /** `caja`, sólo en el renglón GENERICO de un regulado: el lote y vencimiento
   *  que trae la caja, escritos al armar el envío (2026-11-05). */
  lotes: { lote?: string; vence?: string; unidades?: number; caja?: { lote?: string; vence?: string } }[] | null;
  estado: string;
  id_traslado: string | null;
  id_traslado_devolucion: string | null;
  detalle: Record<string, unknown> | null;
  motivo_rechazo: string | null;
}

/**
 * Qué puede contestar la sala que abre la caja, y por qué son TRES.
 *
 * `aceptar` y `devolver` mueven inventario en el sistema de origen —el producto
 * entra a esta sala, y si se devuelve sale otra vez—. `no_llego` **no llama a
 * nadie**, y ésa es su definición: el traslado de ese renglón salió del estante
 * y nunca apareció en la caja, así que dejarlo despachado-sin-recibir es
 * exactamente la verdad. Recibirlo pondría existencia que no está; devolverlo
 * pondría existencia en la sala de origen, que tampoco la tiene.
 */
const DECISIONES = ["aceptar", "devolver", "no_llego"] as const;
type Decision = typeof DECISIONES[number];

/** La marca que deja este envío en el concepto del sistema. */
const claveDe = (requestId: string, posicion: number) =>
  `EV${String(requestId).replace(/-/g, "").slice(0, 8).toUpperCase()}-L${posicion}`;

/**
 * Los lotes con los que SALIÓ el renglón, en paquetes de su presentación.
 *
 * Es lo que ordena la devolución: lo que vuelve tiene que salir de los mismos
 * lotes con los que llegó, y sólo lo que no alcance se cubre con otro (con su
 * aviso). El despacho los deja en `detalle.renglones`, que es la única prueba
 * de qué lote salió — el sistema no lo muestra en el listado.
 */
function lotesDeIda(l: Linea): { numero: string; vence?: string; paquetes: number }[] {
  const r = (l.detalle?.renglones ?? []) as { cantidad?: number; lote?: string | null }[];
  return (Array.isArray(r) ? r : [])
    .filter((x) => x?.lote)
    .map((x) => ({ numero: String(x.lote), paquetes: Number(x.cantidad ?? 0) }))
    .filter((x) => x.paquetes > 0);
}

/** La marca de un renglón: `envio_linea.detalle.destrabe` (ver `_shared/erp-destrabe.ts`). */
const trabasDe = (admin: ClienteAdmin, l: { id: string; detalle: Record<string, unknown> | null }, hayTiempo: () => boolean) =>
  trabasEnDetalle(admin, "envio_linea", l, hayTiempo);

/**
 * Recibir UN movimiento en la sala que lo espera.
 *
 * Lo usan tres caminos: «aceptar» al contestar la caja, «apareció» cuando lo
 * que se declaró como no llegado estaba después de todo en la sala, y la
 * vuelta de lo devuelto en la sala que envió. Es el mismo acto contra el
 * sistema —leer las líneas del movimiento y darlas por recibidas—, y escrito
 * dos veces una copia leería la pantalla distinto en cuanto la otra se toque.
 * (La vuelta tenía su copia y por eso esto tenía dos copias que arreglar.)
 *
 * `ya` = el sistema ya lo tenía recibido (alguien lo hizo a mano); no se
 * vuelve a cargar. Un fallo de la respuesta no prueba que no entró: se le
 * pregunta al listado, que es quien sabe. Sin eso, un reintento cargaría el
 * producto dos veces.
 *
 * ── La ficha cambió DESPUÉS de despachar (2026-11-06) ──────────────────────
 * El destrabe de `_shared/erp-destrabe.ts` se había puesto en pedidos y en
 * solicitudes, y no acá. FOSKROL TRANQUILO salió de Bodega el 3-nov sin lote a
 * las cinco salas; Salud 1, 2 y 3 lo aceptaron antes de que se le activara el
 * control de lote, y Salud 4 y La Popular quedaron trabadas: el sistema
 * contestaba «No se proporcionó un lote para el producto…» y la pantalla sólo
 * decía «el sistema no aceptó la entrada». Mismo destrabe, mismos frenos: la
 * marca va antes de tocar la ficha, sin tiempo no se empieza, cada cambio se
 * verifica releyendo y lo que no se pueda devolver queda anotado para
 * `devolverFichasHuerfanas`.
 */
async function recibirIda(
  cookie: string,
  estadoDe: (id: string) => Promise<string>,
  idIda: string,
  nombre: string,
  concepto: string,
  destino: number,
  trabas: Trabas,
): Promise<{ ok: true; ya: boolean; destrabado?: string } | { ok: false; anulado?: boolean; error: string }> {
  const antes = await estadoDe(idIda);
  if (antes === "anulado")
    return { ok: false, anulado: true, error: `${nombre}: el movimiento ${idIda} está anulado, así que el producto no entró.` };
  if (antes === "recibido") return { ok: true, ya: true };

  const filas = filasDeRecibir(await pedir(cookie, `${RECIBIR}?id_movimiento=${encodeURIComponent(idIda)}`,
    undefined, { extra: { Referer: `${BASE}/admin_traslados.php` } }));
  if (filas.length === 0) return { ok: false, error: `El movimiento ${idIda} de ${nombre} no muestra líneas para recibir.` };

  const { resp, destrabado } = await recibirConDestrabe({
    cookie, idMov: idIda, filas, trabas,
    recibir: async (fs) => {
      const partes: string[] = [];
      let total = 0;
      for (const tr of fs) {
        const idProd = tr.match(/class="id_p">\s*([\d]+)/)?.[1] ?? "";
        const idPres = tr.match(/<select[^>]*class=['"]sel['"][^>]*>\s*<option[^>]*value=['"](\d+)['"]/)?.[1] ?? "";
        const compra = tr.match(/class=['"][^'"]*precio_compra[^'"]*['"][^>]*value=['"]\s*([\d.]+)/)?.[1] ?? "0";
        const venta  = tr.match(/class=['"][^'"]*precio_venta[^'"]*['"][^>]*value=['"]\s*([\d.]+)/)?.[1] ?? "0";
        const unidad = tr.match(/class=['"]unidad['"][^>]*value=['"](\d+)/)?.[1] ?? "1";
        const esp    = tr.match(/class=['"][^'"]*\besp\b[^'"]*['"][^>]*value=['"]\s*([\d.]+)/)?.[1] ?? "0";
        const vence  = tr.match(/class=['"][^'"]*\bvence\b[^'"]*['"][^>]*value=['"]([^'"]*)['"]/)?.[1] ?? "";
        if (!idProd || !idPres) continue;
        // ⚠️ El octavo campo acá NO es el lote: es lo ESPERADO. Mismo lugar
        // del string que en la salida, otro significado.
        partes.push([idProd, compra, venta, esp, unidad, vence, idPres, esp].join("|"));
        total += Number(compra) * Number(esp);
      }
      if (partes.length === 0)
        return { ok: false, enviado: false, msg: `No se pudo leer ni una línea del movimiento ${idIda}.` };
      return leerRespuesta(await pedir(cookie, RECIBIR, new URLSearchParams({
        process: "insert",
        datos: partes.join("#") + "#",
        cuantos: String(partes.length),
        total: total.toFixed(4),
        fecha: hoySV(),
        concepto,
        destino: String(destino),
        id_traslado: idIda,
      }), { extra: { Referer: RECIBIR } }));
    },
  });

  if (!resp.ok && await estadoDeRecepcion(cookie, idIda) !== "recibido")
    return {
      ok: false,
      error: resp.enviado === false ? resp.msg : `El sistema no aceptó la entrada de ${nombre}: ${resp.msg || "sin detalle"}`,
    };
  return { ok: true, ya: false, ...(destrabado ? { destrabado } : {}) };
}

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { ...cors, "Content-Type": "application/json" },
    });

  const arranque = Date.now();
  // El presupuesto también mira la edad del WORKER: el reloj de 400 s corre
  // desde que arrancó, no desde este pedido. Ver `_shared/relojDelWorker.ts`.
  const PRESUPUESTO = presupuestoDelWorker(arranque, PRESUPUESTO_MS, 100_000).ms;
  // Destrabar una ficha sólo se empieza si alcanza para terminar y devolverla.
  const hayTiempoParaDestrabar = () => Date.now() - arranque < PRESUPUESTO - MARGEN_DESTRABE_MS;

  try {
    const {
      request_id,
      accion = "despachar",
      decisiones = null,
      nota = "",
      faltante_id = null,
      responsable = null,
      responsable_employee_id = null,
      // Lo que vino de más en la caja, al decidir: `[{ posicion, cantidad, nota }]`.
      sobrantes = null,
      // `despachar` el envío de un sobrante lo pide la sala que RECIBIÓ (ver abajo).
      sobrante = false,
    } = await req.json().catch(() => ({}));

    if (!request_id) return json({ ok: false, error: "Falta el traslado." }, 400);
    if (!["despachar", "decidir", "recibir_devolucion", "recibir_aparecido", "no_aparecio"].includes(String(accion)))
      return json({ ok: false, error: `Acción desconocida: ${accion}` }, 400);

    const admin = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
    );

    /* ── Quién llama: una persona, o el cron que retoma lo que quedó ──────
     *
     * El cron existe porque un despacho que corta por tiempo dejaba renglones
     * `por_enviar` y la única salida era que alguien mirara la tarjeta — con
     * parte del envío ya fuera de la sala. Es el mismo hueco que costó los 6
     * renglones del pedido 120, y la misma respuesta.
     *
     * Firma con QUIEN ARMÓ EL ENVÍO y no con una cuenta de máquina: el
     * movimiento en el sistema lleva ese nombre en el concepto, y quien abra el
     * kardex dentro de un año tiene que leer a la persona que decidió mandar el
     * producto, no al proceso que terminó el trabajo. Mismo criterio que
     * `continuar-traslados-pedido`, que firma con `creado_por`.
     *
     * Y el cron NO elige qué renglones salen: manda un `request_id` y la
     * función resuelve el resto con su propia lectura. Un renglón que nadie
     * despachó no puede colarse por acá. */
    const porCron = checkCronSecret(req);
    let quien = porCron ? null : await requireActiveEmployeeUser(req, admin);
    if (!porCron && !quien)
      return json({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);
    if (porCron && accion !== "despachar")
      return json({ ok: false, error: "El cron sólo retoma despachos." }, 403);

    /* Despachar es `can_edit` —sacar producto de mi sala—; decidir es
     * `can_approve` —resolver sobre lo que llegó—. Son dos permisos porque son
     * dos actos distintos, y la base los separa igual (`puede_enviar_producto`
     * contra `puede_confirmar_traslado`). Recibir la devolución es del lado de
     * quien envió, así que vuelve a ser `can_edit`. Ingresar lo que apareció
     * es recibir en la sala de destino, o sea el mismo acto que decidir. */
    // Despachar el envío de un SOBRANTE (2026-11-12) lo pide quien recibió la
    // bolsa: el producto ya está en su estante y sólo falta pasarlo en el
    // papel. Es su acto de recibir, así que pide el permiso de recibir.
    const deDestino = accion === "decidir" || accion === "recibir_aparecido"
      || (accion === "despachar" && sobrante === true);
    const accionPermiso = deDestino ? "can_approve" : "can_edit";
    // «No apareció» (2026-11-12) no pasa por este permiso: lo decide la base con
    // la sesión de quien llama (`tomar_ajuste_faltante`, sólo supervisión).
    const esNoAparecido = accion === "no_aparecio";
    const permiso = porCron
      // El cron ya está autorizado por su secreto, y la persona que firma es la
      // que armó el envío: su permiso se cobró cuando lo creó.
      ? { puede: true, alcanceTodo: true, emp: null, roto: null }
      : esNoAparecido
      ? { puede: true, alcanceTodo: false, emp: null, roto: null }
      : await permisoDeModulo(admin, quien!.id, "traslados", accionPermiso);
    if (permiso.roto) return json({ ok: false, error: permiso.roto }, 503);
    if (!permiso.puede)
      return json({
        ok: false,
        error: deDestino
          ? "No tienes permiso para decidir sobre los traslados de tu sucursal."
          : "No tienes permiso para enviar producto a otra sucursal.",
      }, 403);
    let emp = permiso.emp as { branch_id?: number } | null;
    const alcanceTodo = permiso.alcanceTodo;

    // ── El envío se relee de la BD, nunca se recibe del navegador ──────────
    const { data: sol, error: solErr } = await admin
      .from("approval_requests")
      .select("id, type, status, employee_id, note, metadata, approver_id")
      .eq("id", request_id)
      .maybeSingle();
    if (solErr) throw solErr;
    if (!sol) return json({ ok: false, error: "Ese traslado no existe." }, 404);
    if (sol.type !== "INVENTORY_TRANSFER_PUSH")
      return json({ ok: false, error: `El tipo ${sol.type} no se aplica desde aquí.` }, 422);

    /* Y recién acá se sabe con qué nombre firma el cron: el del envío. Se lee
     * de la base, nunca del cuerpo de la petición — quién armó el envío es un
     * hecho de la fila, no algo que el llamador pueda proponer. */
    if (porCron) {
      const { dato: autor, roto } = await leerBien<{ id: string; name: string; branch_id: number }>(
        admin.from("employees").select("id, name, branch_id").eq("id", sol.employee_id).maybeSingle(),
        "quién armó el traslado",
      );
      if (roto) return json({ ok: false, error: roto }, 503);
      if (!autor) return json({ ok: false, error: "El traslado no tiene a quién atribuirle el despacho." }, 422);
      quien = { id: autor.id, name: autor.name, status: "ACTIVO", code: "" };
      emp = { branch_id: autor.branch_id };
    }

    const meta = (typeof sol.metadata === "string" ? JSON.parse(sol.metadata) : sol.metadata) ?? {};
    const erpOrigen  = Number(meta.origen_erp_sucursal_id);
    const erpDestino = Number(meta.erp_sucursal_id);
    const branchOrigen  = Number(meta.origen_branch_id);
    const branchDestino = Number(meta.branch_id);
    if (!erpOrigen || !erpDestino)
      return json({ ok: false, error: "El traslado no dice de qué sucursal sale o a cuál va." }, 422);

    // El freno de Bodega (2026-12-01, `_shared/bodega-en-pausa.ts`).
    const pausaBodega = await bodegaEnPausa(admin, [erpOrigen, erpDestino]);
    if (pausaBodega) return json({ ok: false, codigo: "BODEGA_EN_PAUSA", error: pausaBodega }, 423);

    const { data: mapaSalas, error: mapaErr } = await admin
      .from("erp_sucursal_map").select("erp_sucursal_id, branch_id, codigo, inv_ubicaciones, nombre");
    if (mapaErr) throw mapaErr;
    const porSucursal = new Map((mapaSalas ?? []).map((m) => [Number(m.erp_sucursal_id), m]));
    const porBranch   = new Map((mapaSalas ?? []).map((m) => [Number(m.branch_id), m]));
    const codigoDeBranch = (b: unknown) => porBranch.get(Number(b))?.codigo ?? null;

    /* La ubicación sale del MAPA, nunca del navegador: es de qué estante sale el
     * producto, y leerla mal no da error — saca de otro estante, o sea otro
     * lote y otra existencia.
     *
     * Cuál de los dos lo dice `origen_vencidos`, que el trigger ya validó:
     * contra que esa sala TENGA área de vencidos y contra
     * `v_inventario_disponible_vencidos`. Desde el 2026-08-24 Bodega puede
     * mandar de ahí — antes acá decía «y siempre la de trabajo», y eso dejaba a
     * Bodega sin poder empujar justo lo que más urge mover.
     *
     * Lo que entra a una SALA entra a su estante de trabajo, aunque haya salido
     * del área de vencidos de Bodega: una sala que recibe algo próximo a vencer
     * lo pone a la venta — que es el punto.
     *
     * Lo que entra a BODEGA por «Próximo a vencer» o «Avería» no (2026-09-28).
     * Hasta hoy acá decía «el destino no cambia nunca», y todo entraba al
     * estante de trabajo: Bodega reportó que lo recibido por vencimiento le
     * aparecía como existencia normal. Medido: 43 renglones de «Próximo a
     * vencer» y 2 de avería desde el 26-ago, los 45 en la ubicación 1. Eso no
     * se vende, así que va al área de vencidos — decisión del usuario, que
     * dejó «Retiro del mercado» y «Baja rotación» en el estante.
     *
     * Con la ubicación de destino cambia también la de la DEVOLUCIÓN: un
     * renglón devuelto se recibe primero y sale desde `ubicDestino`, o sea del
     * mismo lugar donde entró. */
    const ubicacionDe = (
      m: { inv_ubicaciones?: unknown } | null | undefined,
      vencidos = false,
    ) => Number(
      (Array.isArray(m?.inv_ubicaciones)
        ? m!.inv_ubicaciones as { id: number; isVencidos: boolean }[]
        : []).find((u) => Boolean(u.isVencidos) === vencidos)?.id ?? 0,
    );
    const origenVencidos = meta.origen_vencidos === true;
    const ubicOrigen  = ubicacionDe(porSucursal.get(erpOrigen), origenVencidos);
    const destinoVencidos = erpDestino === ERP_BODEGA
      && MOTIVOS_AL_AREA_DE_VENCIDOS.includes(String(meta.motivo_tipo ?? ""));
    const ubicDestino = ubicacionDe(porSucursal.get(erpDestino), destinoVencidos);

    /* Y qué decir cuando no hay ubicación. Son DOS cosas distintas —la sala no
     * está mapeada, o está mapeada y no tiene área de vencidos— y decir la
     * genérica manda a buscar el problema al lugar equivocado. */
    const sinUbicacionOrigen = origenVencidos
      ? `La sucursal que envía (${erpOrigen}) no tiene área de vencidos.`
      : `No se conoce la ubicación de la sucursal que envía (${erpOrigen}).`;

    const { dato: lineasRaw, roto: lineasRoto } = await leerBien<Linea[]>(
      admin.from("envio_linea")
        .select("id, posicion, erp_product_id, descripcion, presentacion_tipo, factor, " +
                "cantidad, unidades, lotes, estado, id_traslado, id_traslado_devolucion, " +
                "detalle, motivo_rechazo")
        .eq("request_id", sol.id).order("posicion"),
      "los productos del traslado",
    );
    if (lineasRoto) return json({ ok: false, error: lineasRoto }, 503);
    const lineas = (lineasRaw ?? []) as Linea[];
    if (lineas.length === 0)
      return json({ ok: false, error: "Ese traslado no tiene productos." }, 422);

    /* Quién puede, y desde dónde. Se repite acá lo que decide el RLS porque
     * esta función usa la llave de servicio y el RLS no la frena; si las dos
     * reglas se separan, una deja pasar lo que la otra niega.
     *
     * La sala de RESPALDO entra igual que en el traslado: quién cubre a quién y
     * desde qué hora lo contesta `salas_que_cubre_ahora`, la MISMA función que
     * usa la policy. El error del RPC se propaga a propósito — si no se pudo
     * preguntar, no se puede afirmar que esta persona tenga permiso. */
    const puedeObrarPor = async (branch: number) => {
      if (alcanceTodo) return true;
      if (emp?.branch_id === branch) return true;
      if (emp?.branch_id == null) return false;
      const { data: cubiertas, error } = await admin
        .rpc("salas_que_cubre_ahora", { p_branch_id: emp.branch_id });
      if (error) throw error;
      return Array.isArray(cubiertas) && cubiertas.includes(branch);
    };

    // Acá `quien` ya está resuelto en los dos caminos —sesión o cron—, así que
    // el resto del archivo no distingue quién llamó.
    const actor = quien!;
    const yo = conSala({ ...(emp ?? {}), name: actor.name }, codigoDeBranch(emp?.branch_id));

    // ══════════════════════════════════════════════════════════════════════
    // NO APARECIÓ · supervisión cierra un faltante del envío (2026-11-12)
    // ══════════════════════════════════════════════════════════════════════
    // Ver `_shared/faltante-ajuste.ts`. Un renglón «no llegó» dejó su
    // movimiento en tránsito: colgado en la caja, fuera del inventario de las
    // dos salas. Se RECIBE en destino —mismo camino que «apareció»— y después
    // se descuenta de ahí, a cargo de quien decidió supervisión. Si el renglón
    // ya estaba recibido (un reintento, o un faltante declarado tarde sobre lo
    // aceptado), sólo se descuenta.
    if (esNoAparecido) {
      const t = await tomarAjusteFaltante(req, { faltante_id, responsable, responsable_employee_id, nota });
      if (!t.ok) return json({ ok: false, codigo: t.codigo, error: t.error }, t.status);
      const f = t.faltante;
      const soltarCon = async (status: number, error: string, extra: Record<string, unknown> = {}) => {
        await soltarAjuste(admin, f, t.actor, extra);
        return json({ ok: false, error }, status);
      };
      if (f.request_id !== sol.id || f.familia !== "envio") return await soltarCon(404, "Ese faltante no es de este traslado.");
      if (!ubicDestino) return await soltarCon(422, `No se conoce la ubicación de la sucursal que recibe (${erpDestino}).`);
      const l = lineas.find((x) => x.posicion === f.posicion);
      if (!l) return await soltarCon(422, `No hay un producto en la posición ${f.posicion}.`);
      const nombre = l.descripcion ?? String(l.erp_product_id);

      if (l.estado === "no_llego") {
        const idIda = String(l.id_traslado ?? "");
        if (!idIda)
          return await soltarCon(422,
            `${nombre} salió sin número de movimiento: hay que buscar «${claveDe(sol.id, l.posicion)}» `
            + `en el sistema y recibirlo a mano antes de cerrarlo.`);

        // Mismo candado que decidir y «apareció»: recibir dos veces el mismo
        // movimiento carga el producto dos veces.
        const { data: tomado, error: candadoErr } = await admin
          .rpc("tomar_paso_envio", { p_request_id: sol.id, p_actor: actor.id, p_paso: "decidiendo" });
        if (candadoErr) return await soltarCon(503, "No se pudo tomar el traslado para recibirlo.");
        if (tomado !== true) return await soltarCon(409, "Alguien más de la sucursal está contestando este traslado en este momento.");
        try {
          const cookie = await sesionEn(erpDestino);
          await devolverFichasHuerfanas(admin, "envio_linea", cookie);
          const entrada = await recibirIda(
            cookie, lectorDeRecepcion(cookie), idIda, nombre,
            armarConcepto(`${claveDe(sol.id, l.posicion)} REC ${yo}`).concepto,
            ubicDestino, trabasDe(admin, l, hayTiempoParaDestrabar),
          );
          if (!entrada.ok)
            return await soltarCon(502, `No se pudo recibir ${nombre} para descontarlo: ${entrada.error}`,
              { ultimo_error: entrada.error, ultimo_error_at: new Date().toISOString() });
          await anotarAjuste(admin, f, { recibido: { at: new Date().toISOString(), id_traslado: idIda, ya: entrada.ya } });
          await anotar(
            admin.from("envio_linea").update({
              estado: "aceptada",
              recibido_at: new Date().toISOString(),
              motivo_rechazo: null,
              aviso: "No llegó y no apareció. Se recibió para descontarlo (lo decidió un supervisor o administrador).",
              decidido_por: actor.id, decidido_at: new Date().toISOString(),
              error: null,
              updated_at: new Date().toISOString(),
            }).eq("id", l.id).eq("estado", "no_llego"),
            `el ingreso de ${nombre}`,
          );
        } finally {
          await anotar(
            admin.rpc("soltar_paso_envio", { p_request_id: sol.id, p_paso: "decidiendo" }),
            "la salida del traslado",
          );
        }
      } else if (l.estado !== "aceptada") {
        return await soltarCon(409, `${nombre} está «${l.estado}»: no hay nada que descontar.`);
      }

      const r = await descontarYCerrar({
        admin, f, actor: t.actor, actorNombre: actor.name,
        erpSucursal: erpDestino, erpUbicacion: ubicDestino,
        factor: Number(l.factor), presentacion: String(l.presentacion_tipo ?? ""),
        referencia: `ENVIO ${String(meta.codigo_bolsa ?? "") || claveDe(sol.id, l.posicion)}`,
      });
      return json(r.body, r.status);
    }

    // ══════════════════════════════════════════════════════════════════════
    // DESPACHAR · en la sala que envía
    // ══════════════════════════════════════════════════════════════════════
    if (accion === "despachar") {
      if (sol.status !== "PENDING")
        return json({ ok: false, error: `Este traslado ya está ${sol.status}.` }, 409);
      if (!ubicOrigen)
        return json({ ok: false, error: sinUbicacionOrigen }, 422);
      /* El envío de un sobrante (lo arma `declarar_sobrantes`) lo despacha la
       * sala que RECIBIÓ la bolsa: el producto ya está ahí, y lo que se mueve
       * es el papel. El permiso de recibir se cobró arriba, y la bandera sólo
       * vale sobre una fila que la base marcó como sobrante. */
      const esDeSobrante = Boolean(meta.sobrante_de);
      if (sobrante === true && !esDeSobrante)
        return json({ ok: false, error: "Ese traslado no es de un sobrante." }, 422);
      /* Lo que llegó de más lo confirma la sucursal de origen ANTES de moverse
       * (2026-12-01, `confirmar_sobrante`). Por confirmar, nadie lo despacha:
       * ni la pantalla de quien lo declaró, ni el cron, ni el origen con el
       * botón de reenviar. */
      if (esDeSobrante && meta.sobrante_estado === "por_confirmar")
        return json({
          ok: false, codigo: "SOBRANTE_POR_CONFIRMAR",
          error: `Falta que ${meta.origen_branch_name ?? "la sucursal que lo envió"} confirme que lo mandó.`,
        }, 409);
      if (esDeSobrante && meta.sobrante_estado === "rechazado")
        return json({ ok: false, error: "La sucursal que lo envió dijo que no lo mandó." }, 409);
      if (!(await puedeObrarPor(branchOrigen))
          && !(esDeSobrante && sobrante === true && await puedeObrarPor(branchDestino)))
        return json({ ok: false, error: "Este traslado lo despacha la sucursal de la que sale el producto." }, 403);

      /* Lo que falta mandar. Una `enviada` no se vuelve a tocar, que es lo que
       * hace seguro apretar dos veces.
       *
       * Una línea en `error` sí se reintenta CUANDO LO PIDE UNA PERSONA —el
       * error suele ser algo que se corrige, como una existencia que volvió— y
       * NUNCA cuando el que retoma es el cron: reintentar a ciegas cada diez
       * minutos un renglón que el sistema ya rechazó es pelearse con él para
       * siempre. Es la misma regla que `reintentar-ingreso-pedido` aprendió con
       * las líneas cerradas a propósito. */
      const pendientes = lineas.filter((l) =>
        l.estado === "por_enviar" || (!porCron && l.estado === "error"));
      if (pendientes.length === 0)
        return json({ ok: false, codigo: "NADA_QUE_ENVIAR", error: "Ya salió todo lo de este traslado." }, 409);

      /* El candado: el aviso le llega a varias personas de la sala y cualquiera
       * puede apretar. Sin esto, dos que aprieten a la vez pasan las dos la
       * lectura de estado y las dos escriben en el sistema.
       *
       * Vive en la BASE y no acá porque tomarlo y soltarlo escriben en el mismo
       * `metadata` donde el aviso al destino guarda su contador: un
       * `update({ metadata: { ...meta } })` es leer-modificar-escribir, y
       * borraba lo que la otra escritura había puesto en el medio. El `||` de
       * jsonb funde contra la fila viva. */
      const { data: tomada, error: candadoErr } = await admin
        .rpc("tomar_paso_envio", { p_request_id: sol.id, p_actor: actor.id, p_paso: "despachando" });
      // Sin mirar el `error`, un fallo de la consulta se leería como «alguien
      // más está despachando»: una respuesta del negocio que en realidad
      // significa «no se pudo preguntar». Son dos cosas y hay que decir cuál.
      if (candadoErr) {
        console.error("[enviar-producto-erp] candado:", candadoErr.message);
        return json({ ok: false, error: "No se pudo tomar el traslado para despacharlo." }, 503);
      }
      if (tomada !== true)
        return json({
          ok: false, codigo: "YA_EN_CURSO",
          error: "Alguien más de tu sucursal está despachando este traslado en este momento.",
        }, 409);

      const cookie = await sesionEn(erpOrigen);

      // La existencia de la ubicación se lee UNA vez y no por renglón: son ~4 s
      // y adentro del bucle un envío de cinco productos pagaría veinte.
      const lecturaOrigen = await leerUbicacion(cookie, erpOrigen, ubicOrigen);
      const enUbicacion = lecturaOrigen?.unidades ?? null;

      // Lo APARTADO en el área de vencidos de la sucursal que envía: el sistema
      // descarga de ahí primero y no pasa al estante, así que es la otra mitad
      // del tope (ver `disponibleEnBodega`). Hoy sólo Bodega tiene esa segunda
      // ubicación y una sala nunca la tiene, así que esta lectura no se paga en
      // el camino normal.
      //
      // Y NO se lee cuando el envío ya sale de ahí: esa mercadería es
      // justamente la que se quiere mandar, así que no hay nada que frenar —
      // frenarla contra sí misma daría un tope de cero. Mismo criterio que el
      // despacho de la solicitud.
      const ubicVencidos = origenVencidos ? 0 : ubicacionDe(porSucursal.get(erpOrigen), true);
      const lecturaVencidos = ubicVencidos
        ? await leerUbicacion(cookie, erpOrigen, ubicVencidos)
        : null;

      let conocidos = await pendientesDeOrigen(cookie, ubicOrigen);

      const hechas: Record<string, unknown>[] = [];
      // El vence del lote que se le asignó a lo que salía de «sin lote
      // asignado»: ese lote nace en el despacho y no está en la fila leída
      // antes (`f.lotes`). Clave `<id de la línea>:<id del lote>`.
      const venceAsignado = new Map<string, string>();
      const fallos: { producto: string; error: string }[] = [];
      // Los renglones que salieron de un producto con existencia apartada
      // INDISTINGUIBLE. Al terminar se relee el área de vencidos y se comprueba
      // que no bajó — es lo único para lo que sirve hoy `apartadoQueEstorba`,
      // que desde el 2026-08-26 ya no acota el despacho.
      const enRiesgo: (RenglonEnRiesgo & { id: string; avisoPrevio: string })[] = [];
      let cortadoEn = -1;

      /* Cuánto tarda cada renglón contra el sistema. No es diagnóstico de
       * sobra: es de donde va a salir el TOPE de productos por envío.
       *
       * El despacho corta a los 110 s, así que el tope existe hoy —sólo que no
       * está escrito en ningún lado y se descubre a mitad de camino—. Ponerlo
       * sin medir sería inventarlo: la misma decisión que en la solicitud a
       * varias salas, donde se dejó sin tope a propósito hasta tener el dato. */
      const msPorRenglon: number[] = [];

      /* Los perecederos SIN control de lote (2026-11-13): si su existencia no
       * trae fecha, el renglón tiene que traer la de la caja. Se lee una vez. */
      let perecederos: Set<number>;
      try {
        perecederos = await perecederosSinLote(admin, pendientes.map((x) => Number(x.erp_product_id)));
      } catch (e) {
        return json({ ok: false, error: (e as Error).message }, 503);
      }

      for (let i = 0; i < pendientes.length; i++) {
        if (Date.now() - arranque > PRESUPUESTO) { cortadoEn = i; break; }
        const arranqueRenglon = Date.now();
        const l = pendientes[i];
        const nombre = l.descripcion ?? String(l.erp_product_id);
        const clave = claveDe(sol.id, l.posicion);

        // Un fallo de un renglón NO tumba los otros: se anota en su fila y el
        // resto sigue. Cortar dejaría MÁS producto a medio camino, no menos.
        const fallar = async (msg: string) => {
          fallos.push({ producto: nombre, error: msg });
          await anotar(
            admin.from("envio_linea")
              .update({ estado: "error", error: msg, updated_at: new Date().toISOString() })
              .eq("id", l.id),
            `el fallo de ${nombre}`,
          );
        };

        const f = await traerFila(cookie, l.erp_product_id, ubicOrigen);
        if (!f.encontrado) { await fallar(`${nombre} no tiene existencia en tu sucursal.`); continue; }
        // Lo sin lote asignado partido en varios renglones cuenta junto: se le
        // asigna el lote de la caja antes de salir (ver `juntarSinLote`).
        if (f.regulado) f.lotes = juntarSinLote(f.lotes);

        const pres = await resolverPresentacion(cookie, f, l.presentacion_tipo, l.factor);
        if (!pres) {
          await fallar(
            `${nombre}: se armó con ${l.presentacion_tipo} de ${l.factor}, y hoy ninguna ` +
            `presentación con ese nombre trae ese factor.`,
          );
          continue;
        }

        // El tope se relee ACÁ y no al armar el envío: entre una cosa y la otra
        // se vendió, se trasladó o alguien lo descartó. Y sale de los LOTES, no
        // de la casilla de existencia —que trae la del primer lote y no la del
        // producto (ver `disponibleEnBodega`)—.
        const hay = disponibleEnBodega(
          f, Number(pres.unidad),
          enUbicacion ? (enUbicacion.get(Number(l.erp_product_id)) ?? 0) : null,
          apartadoQueEstorba(lecturaOrigen, lecturaVencidos, Number(l.erp_product_id)),
        );
        if (Number(l.cantidad) > hay.paquetes) {
          // Lo apartado en el área de vencidos ya no achica este número: el
          // sistema respeta la ubicación desde el 26-ago (ver
          // `disponibleEnBodega`). Si falta, falta en el estante.
          await fallar(
            `De ${nombre} ${hayEnTexto(hay, "tu sucursal")}: alcanzan para ${hay.paquetes} y ` +
            `el traslado lleva ${l.cantidad}.`,
          );
          continue;
        }

        // De qué lotes sale. Primero los que la pantalla eligió al armar el
        // envío, después el que vence primero — que es justo lo que un envío
        // por «próximo a vencer» quiere.
        const reservados = (l.lotes ?? [])
          .map((r) => ({
            numero: String(r?.lote ?? ""),
            vence: String(r?.vence ?? "").slice(0, 10),
            paquetes: Math.floor(Number(r?.unidades ?? 0) / (Number(pres.unidad) || 1)),
          }))
          .filter((r) => r.numero && r.paquetes > 0);

        const reparto = f.regulado
          ? repartirEnLotes(f.lotes, Number(l.cantidad), Number(pres.unidad), reservados, "el traslado")
          : { renglones: [{ cantidad: Number(l.cantidad), idLote: "0", lote: null as string | null }], faltan: 0, avisos: [] as string[] };

        if (reparto.faltan > 0) {
          await fallar(
            `De ${nombre} faltan ${reparto.faltan} de ${l.presentacion_tipo}: los lotes de tu sucursal ` +
            `no alcanzan. Hay: ${f.lotes.map((x) => `${x.numero} (${x.stock})`).join(", ") || "ninguno"}.`,
          );
          continue;
        }

        const avisos = [...reparto.avisos];

        /* ── Lo que sale SIN lote asignado lleva el lote de la caja ─────────
         * (2026-11-05) En un regulado, lo que el reparto toma de «GENERICO» no
         * viaja así: quien armó el envío escribió el lote y el vencimiento que
         * trae la caja, y antes del traslado se le asigna a ESAS unidades
         * —carga con el lote, descargo de GENERICO, ningún otro lote se toca—.
         * Ver `_shared/erp-asignar-lote.ts`.
         *
         * Lo asignado se reescribe en `envio_linea.lotes` en cuanto entra: si
         * el traslado falla y se reintenta, la reserva ya es el lote real y
         * GENERICO no se vuelve a tocar. */
        const deGenerico = f.regulado
          ? reparto.renglones.filter((r) => esLoteGenerico(r.lote)).reduce((n, r) => n + r.cantidad, 0)
          : 0;
        if (deGenerico > 0) {
          const caja = (l.lotes ?? []).find((r) => esLoteGenerico(r?.lote) && r?.caja)?.caja;
          if (!caja) {
            await fallar(
              `${nombre}: ${deGenerico * Number(pres.unidad)} unidades no tienen lote asignado. `
              + `Hay que armar el traslado de nuevo y escribir el lote y el vencimiento que trae la caja.`,
            );
            continue;
          }
          const v = validarLoteEscrito(caja.lote, caja.vence);
          if (!v.ok) { await fallar(`${nombre}: ${v.error}`); continue; }
          let choca: string | null;
          try {
            choca = await fechaRegistradaQueChoca(admin, Number(l.erp_product_id), v.lote, v.vence);
          } catch (e) { await fallar(`${nombre}: ${(e as Error).message}`); continue; }
          if (choca) {
            await fallar(`${nombre}: el lote ${v.lote} ya está registrado con vencimiento ${choca}. Revisa la caja.`);
            continue;
          }
          const asig = await asignarLoteAGenerico({
            cookie, erpSucursal: erpOrigen, erpUbicacion: ubicOrigen,
            erpProductId: Number(l.erp_product_id), descripcion: nombre,
            presentacionTipo: l.presentacion_tipo, factor: Number(l.factor),
            idPresentacion: pres.id, costo: String(pres.costo), precio: String(pres.precio),
            unidad: String(pres.unidad), paquetes: deGenerico, lote: v.lote, vence: v.vence,
            referencia: `${clave} ENVIA ${yo}`,
          });
          if (!asig.ok) {
            await fallar(asig.descuadre ? `${asig.error} ${asig.descuadre}` : asig.error);
            continue;
          }
          const lotesNuevos = (l.lotes ?? []).map((r) => esLoteGenerico(r?.lote)
            ? { lote: asig.lote, vence: asig.vence, unidades: r.unidades, asignado_de_generico: true }
            : r);
          await anotar(
            admin.from("envio_linea").update({ lotes: lotesNuevos, updated_at: new Date().toISOString() }).eq("id", l.id),
            `el lote asignado de ${nombre}`,
          );
          const resto = reparto.renglones.filter((r) => !esLoteGenerico(r.lote));
          const ya = resto.find((r) => r.idLote === asig.idLote);
          if (ya) ya.cantidad += asig.paquetes;
          else resto.push({ cantidad: asig.paquetes, idLote: asig.idLote, lote: asig.lote });
          reparto.renglones = resto;
          venceAsignado.set(`${l.id}:${asig.idLote}`, String(asig.vence ?? "").slice(0, 10));
          avisos.push(`${asig.paquetes} sin lote asignado salieron con el lote ${asig.lote} (vence ${asig.vence})`);
        }

        // El vale se LEE de la página y no se inventa: es un `uniqid()` que el
        // servidor pre-rellena en cada carga. Uno por movimiento.
        const html = await pedir(cookie, TRASLADO, undefined, { extra: { Referer: `${BASE}/dashboard.php` } });
        const vale = html.match(/numero_vale["'][^>]*value=["']([^"']+)["']/)?.[1] ?? "";
        if (!vale) { await fallar("El sistema no entregó el número de vale."); continue; }

        /* El concepto dice sólo lo que el sistema NO sabe: la clave para poder
         * encontrar este movimiento, quién lo mandó —con su sala, porque hay
         * nombres repetidos y la columna «usuario» es siempre la misma cuenta
         * del portal— y por qué. El producto, el origen y el destino ya están
         * en su propia pantalla. */
        const { concepto } = armarConcepto(
          `${clave} ENVIA ${yo} MOTIVO ${String(meta.motivo_tipo ?? "").toUpperCase()}`
          // De qué ÁREA salió, cuando no es la de siempre. El listado del
          // sistema muestra origen y destino como SUCURSALES, así que dos
          // envíos de Bodega se ven idénticos aunque uno haya salido del
          // estante de próximos a vencer. Es el único sitio donde ese dato
          // queda del lado del sistema de origen.
          + (origenVencidos ? " AREA VENCIDOS" : ""),
        );

        const venceMov = f.regulado
          ? { vence: f.vence || "" }
          : venceParaMover(perecederos.has(Number(l.erp_product_id)), f.vence, venceEscrito(l), nombre);
        if ("error" in venceMov) { await fallar(venceMov.error); continue; }

        const total = reparto.renglones.reduce((s, r) => s + Number(pres.costo || 0) * r.cantidad, 0);
        const datos = reparto.renglones.map((r) => [
          l.erp_product_id, pres.costo, pres.precio, r.cantidad, pres.unidad,
          venceMov.vence, pres.id, r.idLote,
        ].join("|")).join("#") + "#";

        const resp = leerRespuesta(await pedir(cookie, TRASLADO, new URLSearchParams({
          process: "insert",
          datos,
          id_traslado_guardado: "0",
          cuantos: String(reparto.renglones.length),
          total: total.toFixed(4),
          fecha: hoySV(),
          concepto,
          origen: String(ubicOrigen),          // la UBICACIÓN de donde sale
          id_suc_destino: String(erpDestino),  // la SUCURSAL que recibe
          id_ubicacion_destino: "0",
          numero_vale: vale,
        }), { extra: { Referer: TRASLADO } }));

        // La foto de DESPUÉS se toma pase lo que pase: hace falta tanto para
        // saber cuál es el propio como para saber si salió pese al «no».
        const despues = await pendientesDeOrigen(cookie, ubicOrigen);

        let idTraslado: string | null;
        let candidatos: string[];

        if (!resp.ok) {
          /* Un «no» del sistema no prueba que no salió: medido el 2026-08-17,
           * diez respuestas de fallo y dos traslados FINALIZADOS igual. Acá el
           * desenlace sería peor —el producto fuera de la sala y el portal
           * diciendo que sigue adentro—, así que antes de dar el fallo por
           * bueno se mira si apareció un traslado con este producto. */
          const { id, nuevos } = await trasladoQueSalioPeseAlFallo(cookie, conocidos, despues, [nombre]);
          conocidos = despues;
          if (!id) {
            await fallar(
              `El sistema no aceptó el traslado: ${resp.msg || "sin detalle"}`
              + (nuevos.length
                ? `. Ojo: salieron ${nuevos.length} traslado(s) más de esa sucursal en ese momento (${nuevos.join(", ")}), así que puede haber salido igual. Compruébalo antes de reintentar.`
                : ""),
            );
            continue;
          }
          idTraslado = id;
          candidatos = [id];
          avisos.push(`el sistema contestó un fallo y sin embargo lo despachó: ${resp.msg || "sin detalle"}`);
        } else {
          // Cuál de los nuevos es el propio. «El que no estaba» no alcanza: la
          // sala despacha desde esta misma ubicación todo el día y uno que caiga
          // entre las dos fotos aparece como candidato. Desempatan el destino y
          // el contenido — ver `identificarTrasladoNuevo`.
          ({ id: idTraslado, candidatos } = await identificarTrasladoNuevo(
            cookie, conocidos, despues, html, erpDestino, [nombre],
          ));
          conocidos = despues;
        }

        // Cada renglón con su VENCE (2026-11-06): el ticket de la bolsa imprime
        // el lote y el vence de lo que salió, y el lote que sale puede no ser
        // el que se compuso. Sale de la fila leída (`f.lotes`, por id) o, si el
        // lote nació en este despacho, de la asignación.
        const renglonesConVence = reparto.renglones.map((r) => ({
          ...r,
          vence: String(f.lotes.find((x) => x.id === r.idLote)?.vence
            ?? venceAsignado.get(`${l.id}:${r.idLote}`) ?? "").slice(0, 10) || null,
        }));

        // El producto YA SALIÓ. Esta fila es la única prueba de que salió y del
        // número con el que la otra sala puede recibirlo: sin ella el traslado
        // existe en el sistema y no existe para el portal.
        await anotar(
          admin.from("envio_linea").update({
            estado: "enviada",
            id_traslado: idTraslado,
            enviado_at: new Date().toISOString(),
            error: idTraslado ? null
              : `Salió, pero no se pudo distinguir cuál es entre ${candidatos.length} candidatos `
                + `(${candidatos.join(", ") || "ninguno"}). Buscar «${clave}» en el concepto.`,
            aviso: avisos.length ? avisos.join(" · ") : null,
            detalle: {
              producto: nombre,
              presentacion: `${l.presentacion_tipo} (${pres.unidad})`,
              id_presentacion_erp: pres.id,
              renglones: renglonesConVence,
              concepto, numero_vale: vale,
              existencia_previa: f.existencia,
              regulado: f.regulado,
              erp_ubicacion_origen: ubicOrigen,
              por: actor.id, por_nombre: actor.name,
              // Lo que tardó ESTE renglón. Es el dato con el que el tope se va
              // a revisar contra las corridas propias del envío, en vez de
              // contra las del pedido de Bodega, que es de donde salió el 20.
              ms: Date.now() - arranqueRenglon,
            },
            updated_at: new Date().toISOString(),
          }).eq("id", l.id),
          `la salida de ${nombre} (el producto YA salió, movimiento ${idTraslado ?? "sin identificar"})`,
          (m) => fallos.push({ producto: nombre, error: m }),
        );

        msPorRenglon.push(Date.now() - arranqueRenglon);
        hechas.push({
          producto: nombre, cantidad: l.cantidad, id_traslado: idTraslado, avisos,
          lotes: renglonesConVence.map((r) => ({ lote: r.lote, vence: r.vence, cantidad: r.cantidad })),
        });
        if (hay.desdeVencidos > 0) {
          enRiesgo.push({
            id: String(l.id), pid: Number(l.erp_product_id), producto: nombre,
            antes: hay.desdeVencidos,
            // El aviso se SUMA al que ya se escribió —el lote que no era el
            // reservado, por ejemplo—, no lo pisa.
            avisoPrevio: avisos.join(" · "),
          });
        }
      }

      // Se suelta el candado en cuanto termina la corrida: lo que quedó se
      // reintenta apretando de nuevo, y hacer esperar tres minutos por eso no
      // protege de nada.
      await anotar(
        admin.rpc("soltar_paso_envio", { p_request_id: sol.id, p_paso: "despachando" }),
        "la salida del traslado del despacho",
      );

      // ── Que el área de vencidos quede como estaba ──────────────────────────
      // El producto YA salió. Si el sistema descontó la fila apartada en vez de
      // la del estante, lo que queda torcido es el PAPEL y hay que reponer esa
      // existencia. Se relee UNA vez y sólo si algún renglón de riesgo salió: en
      // un envío normal esto no se ejecuta. Ver `avisoDelAreaDeVencidos`.
      //
      // Va DESPUÉS de soltar el candado a propósito: `leerUbicacion` reintenta y
      // puede tardar minutos, y el candado caduca a los 3 — dejarlo tomado por
      // una lectura que sólo agrega un aviso trabaría a quien quiera reintentar
      // lo que no salió.
      if (enRiesgo.length && ubicVencidos) {
        const despuesVencidos = await leerUbicacion(cookie, erpOrigen, ubicVencidos);
        for (const r of enRiesgo) {
          const nota = avisoDelAreaDeVencidos(r, despuesVencidos);
          if (!nota) continue;
          await anotar(
            admin.from("envio_linea").update({
              aviso: [r.avisoPrevio, nota].filter(Boolean).join(" · "),
              updated_at: new Date().toISOString(),
            }).eq("id", r.id),
            `el aviso del área de vencidos de ${r.producto}`,
            (m) => fallos.push({ producto: r.producto, error: m }),
          );
        }
      }

      // El aviso al destino sale AHORA, con los vales en la mano, y sólo si
      // algo salió de verdad. Avisar de una caja que no salió manda a alguien a
      // buscar lo que no existe.
      let avisados = 0;
      // El sobrante no se anuncia a quien lo recibe: fue esa sala la que lo
      // declaró. El aviso que importa —al origen— sale al cerrarse.
      if (hechas.length > 0 && !meta.sobrante_de) {
        // Un aviso que no sale deja a la sala de destino con una caja que nadie
        // le anunció, y el producto ya salió: se dice, no se calla.
        const { data: n, error: avisoErr } = await admin
          .rpc("notificar_envio_despachado", { p_request_id: sol.id });
        if (avisoErr) {
          console.error("[enviar-producto-erp] aviso al destino:", avisoErr.message);
          fallos.push({
            producto: "el aviso a la otra sucursal",
            error: `El producto salió pero no se pudo avisar a ${meta.branch_name ?? "la otra sucursal"}: `
                 + `${avisoErr.message}. Avísales por otro medio.`,
          });
        }
        avisados = Number(n ?? 0);
      }

      return json({
        ok: fallos.length === 0 && cortadoEn < 0,
        // Lo que va a fijar el tope de renglones por envío, cuando haya
        // suficientes corridas para leerlo.
        ms_por_renglon: msPorRenglon,
        enviadas: hechas.length,
        pendientes: pendientes.length - hechas.length - fallos.length,
        avisados,
        hechas, fallos,
        ...(cortadoEn >= 0
          ? {
            codigo: "SIN_TIEMPO",
            error: `No alcanzó el tiempo: salieron ${hechas.length} de ${pendientes.length} productos. `
                 + `Vuelve a darle a enviar para los que faltan.`,
          }
          : {}),
      });
    }

    // ══════════════════════════════════════════════════════════════════════
    // DECIDIR · en la sala que recibió la caja
    // ══════════════════════════════════════════════════════════════════════
    if (accion === "decidir") {
      if (sol.status !== "PENDING")
        return json({ ok: false, error: `Este traslado ya está ${sol.status}.` }, 409);
      if (!ubicDestino)
        return json({
          ok: false,
          error: destinoVencidos
            ? `Tu sucursal (${erpDestino}) no tiene área de vencidos.`
            : `No se conoce la ubicación de tu sucursal (${erpDestino}).`,
        }, 422);
      /* Un sobrante ya confirmado (2026-12-01) lo recibe en el papel quien lo
       * confirmó, aunque sea de la sucursal de origen: el producto ya está en
       * la otra, y confirmar fue su acto. Sólo se puede aceptar. */
      const recibeQuienConfirmo = Boolean(meta.sobrante_de)
        && meta.sobrante_estado === "confirmado"
        && meta.sobrante_confirmado_por === actor.id;
      if (meta.sobrante_de && meta.sobrante_estado === "por_confirmar")
        return json({
          ok: false, codigo: "SOBRANTE_POR_CONFIRMAR",
          error: `Falta que ${meta.origen_branch_name ?? "la sucursal que lo envió"} confirme que lo mandó.`,
        }, 409);
      if (recibeQuienConfirmo
          && (Array.isArray(decisiones) ? decisiones : []).some((d: { decision?: string }) => d?.decision !== "aceptar"))
        return json({ ok: false, error: "Lo que llegó de más sólo se puede recibir." }, 422);
      if (!recibeQuienConfirmo && !(await puedeObrarPor(branchDestino)))
        return json({ ok: false, error: "Este traslado lo decide la sucursal a la que llegó el producto." }, 403);

      /* Las decisiones viajan como POSICIONES, nunca como renglones. Con
       * renglones, el navegador elegiría qué producto se mueve y del otro lado
       * hay credenciales para mover inventario de cualquier sala. Con
       * posiciones lo único que puede hacer es señalar cuáles de los que ya se
       * guardaron acepta y cuáles devuelve. Mismo contrato que
       * `lineas_aceptadas` del traslado. */
      const pedidas = Array.isArray(decisiones) ? decisiones : [];
      if (pedidas.length === 0)
        return json({ ok: false, error: "No se dijo qué hacer con ningún producto." }, 422);

      const { dato: motivosOk } = await leerBien<string[]>(
        admin.rpc("motivos_rechazo_envio"), "los motivos de devolución",
      );
      const motivos = (motivosOk ?? []) as string[];

      /* ── Tres desenlaces, no dos ────────────────────────────────────────
       * `aceptar` era un booleano y alcanzaba mientras las salidas fueran «me
       * la quedo» y «te la devuelvo». Falta la tercera, que es la que no tenía
       * dónde decirse: **el producto no venía en la caja**.
       *
       * No es un caso raro de las otras dos: aceptar mete al inventario una
       * existencia que no está en el estante, y devolver dispara el traslado de
       * vuelta de algo que nunca salió de esta sala — o sea que le devuelve al
       * origen una existencia que tampoco tiene. Las dos MIENTEN, y ninguna
       * deja rastro de que faltó.
       *
       * El booleano se conserva como respaldo (`aceptar`) para que una pantalla
       * vieja siga funcionando: quien no mande `decision` sigue diciendo lo
       * mismo que decía. */
      const trabajo: { l: Linea; decision: Decision; motivo: string; nota: string }[] = [];
      for (const d of pedidas) {
        const l = lineas.find((x) => x.posicion === Number(d?.i));
        if (!l) return json({ ok: false, error: `No hay un producto en la posición ${d?.i}.` }, 422);
        if (l.estado !== "enviada") continue;   // ya decidido, o nunca salió
        const pedida = String(d?.decision ?? "").trim();
        if (pedida && !DECISIONES.includes(pedida as Decision))
          return json({
            ok: false,
            error: `«${pedida}» no es una decisión: son ${DECISIONES.join(", ")}.`,
          }, 422);
        const decision: Decision = (pedida as Decision)
          || (d?.aceptar === false ? "devolver" : "aceptar");
        const motivo = String(d?.motivo ?? "").trim();
        const notaL  = String(d?.nota ?? "").trim();
        if (decision === "devolver") {
          // Quien devuelve tiene que decir por qué, y de la lista: un motivo
          // libre no se puede contar ni comparar, y «Otro» sin texto es el
          // motivo vacío con otro nombre.
          if (!motivo || (motivos.length > 0 && !motivos.includes(motivo)))
            return json({
              ok: false, codigo: "FALTA_MOTIVO",
              error: `Para devolver ${l.descripcion ?? "un producto"} hay que decir por qué. `
                   + `Los motivos son: ${motivos.join(", ")}.`,
            }, 422);
          if (motivo === "Otro" && !notaL)
            return json({ ok: false, codigo: "FALTA_MOTIVO", error: "El motivo «Otro» necesita que se escriba cuál." }, 422);
        }
        trabajo.push({ l, decision, motivo, nota: notaL });
      }
      if (trabajo.length === 0)
        return json({ ok: false, codigo: "NADA_QUE_DECIDIR", error: "Esos productos ya estaban decididos." }, 409);

      /* ── El candado, también acá ───────────────────────────────────────
       * El aviso les llega a TODOS los que pueden contestar en la sala de
       * destino, así que dos pueden apretar a la vez: los dos pasan la lectura
       * de «¿qué falta decidir?» y los dos mandan a recibir el MISMO
       * movimiento, o sea que el producto entra dos veces al inventario.
       *
       * La guarda de más abajo —preguntarle al listado si el traslado sigue
       * esperando— no cierra esta ventana: reusa la cola hasta 20 segundos, que
       * es justo el tamaño del hueco. La achica; no la tapa. */
      const { data: tomado, error: candadoErr } = await admin
        .rpc("tomar_paso_envio", { p_request_id: sol.id, p_actor: actor.id, p_paso: "decidiendo" });
      if (candadoErr) {
        console.error("[enviar-producto-erp] candado decidir:", candadoErr.message);
        return json({ ok: false, error: "No se pudo tomar el traslado para decidirlo." }, 503);
      }
      if (tomado !== true)
        return json({
          ok: false, codigo: "YA_EN_CURSO",
          error: "Alguien más de tu sucursal está contestando este traslado en este momento.",
        }, 409);

      const cookie = await sesionEn(erpDestino);
      // Fichas que una llamada muerta dejó destrabadas: se devuelven primero.
      await devolverFichasHuerfanas(admin, "envio_linea", cookie);
      /* La cola de recepción se lee UNA vez y se reusa 20 s: preguntar por
       * renglón cuesta 250-880 ms y una guarda que hace lenta la operación es
       * una guarda que alguien quita. El caso que decide —«no está en la
       * cola»— se pregunta fresco igual. */
      const estadoDe = lectorDeRecepcion(cookie);

      const hechas: Record<string, unknown>[] = [];
      const fallos: { producto: string; error: string }[] = [];
      // Lo que la sala dice que no venía en la caja. Se junta y se anota de una
      // sola vez al final: un aviso por bolsa, no uno por producto.
      const faltantes: { posicion: number; cantidad: number; nota: string | null }[] = [];
      let cortadoEn = -1;
      // Para el traslado de vuelta hace falta saber qué había antes en la
      // ubicación de destino; se toma una vez y se va actualizando.
      let conocidos: Map<string, string> | null = null;

      for (let i = 0; i < trabajo.length; i++) {
        if (Date.now() - arranque > PRESUPUESTO) { cortadoEn = i; break; }
        const { l, decision, motivo, nota: notaL } = trabajo[i];
        const aceptar = decision === "aceptar";
        const nombre = l.descripcion ?? String(l.erp_product_id);
        const clave = claveDe(sol.id, l.posicion);
        const idIda = String(l.id_traslado ?? "");

        const fallar = (msg: string) => { fallos.push({ producto: nombre, error: msg }); };

        /* ── No llegó ──────────────────────────────────────────────────────
         * Va ANTES de todo lo demás —antes incluso de mirar si el renglón tiene
         * número de movimiento— porque es el único desenlace que no necesita
         * hablar con el sistema de origen. El producto no está en la caja: no
         * hay nada que recibir ni nada que devolver, y cualquier llamada que se
         * hiciera acá escribiría una existencia que nadie tiene.
         *
         * El faltante se anota DESPUÉS del bucle, en una sola llamada: así la
         * sala de origen recibe UN aviso por bolsa y no uno por producto. */
        if (decision === "no_llego") {
          await anotar(
            admin.from("envio_linea").update({
              estado: "no_llego",
              // El motivo es el hecho, y no se pide de la lista: los seis
              // motivos de devolución hablan de un producto que SÍ llegó.
              motivo_rechazo: "No llegó",
              nota_rechazo: notaL || null,
              decidido_por: actor.id, decidido_at: new Date().toISOString(),
              error: null,
              updated_at: new Date().toISOString(),
            }).eq("id", l.id),
            `el faltante de ${nombre}`,
            (m) => fallos.push({ producto: nombre, error: m }),
          );
          faltantes.push({ posicion: l.posicion, cantidad: Number(l.cantidad), nota: notaL || null });
          hechas.push({ producto: nombre, decision: "no_llego" });
          continue;
        }

        if (!idIda) {
          /* Salió del estante y no se pudo distinguir cuál movimiento es. No hay
           * nada que esta función pueda hacer con eso, pero SÍ hay algo que no
           * puede pasar: que la línea se quede en `enviada` para siempre.
           *
           * Mientras quede una `enviada` el envío nunca cierra —la cabecera se
           * queda PENDING, el aviso de vuelta no sale y la tarjeta pide una
           * decisión que ya se tomó—, así que pasa a `error`, que es lo que
           * significa de verdad: hay que mirarla a mano. La decisión de la sala
           * se guarda igual, para no perderla. */
          const msg = `${nombre} salió sin número de movimiento: hay que buscar «${clave}» en el sistema `
            + `y recibirlo a mano.`;
          await anotar(
            admin.from("envio_linea").update({
              estado: "error", error: msg,
              motivo_rechazo: aceptar ? null : motivo,
              nota_rechazo: aceptar ? null : (notaL || null),
              decidido_por: actor.id, decidido_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            }).eq("id", l.id),
            `el producto sin número de ${nombre}`,
          );
          fallar(msg);
          continue;
        }

        // ── Primero, que entre a la sala ───────────────────────────────────
        // Aceptar y devolver empiezan igual: el producto tiene que estar en el
        // inventario de esta sala. Devolver algo que no entró no se puede — no
        // se trasladan existencias que el sistema no tiene.
        const conceptoRec = armarConcepto(`${clave} REC ${yo}`).concepto;
        const entrada = await recibirIda(cookie, estadoDe, idIda, nombre, conceptoRec, ubicDestino,
          trabasDe(admin, l, hayTiempoParaDestrabar));
        if (!entrada.ok) {
          if (entrada.anulado) {
            await anotar(
              admin.from("envio_linea").update({
                estado: "error",
                error: `El movimiento ${idIda} está anulado en el sistema: el producto no entró a tu sucursal.`,
                updated_at: new Date().toISOString(),
              }).eq("id", l.id),
              `el traslado anulado de ${nombre}`,
            );
          }
          fallar(entrada.error);
          continue;
        }

        if (aceptar) {
          await anotar(
            admin.from("envio_linea").update({
              estado: "aceptada",
              recibido_at: new Date().toISOString(),
              decidido_por: actor.id, decidido_at: new Date().toISOString(),
              error: null,
              updated_at: new Date().toISOString(),
            }).eq("id", l.id),
            `la aceptación de ${nombre}`,
            (m) => fallos.push({ producto: nombre, error: m }),
          );
          hechas.push({ producto: nombre, decision: "aceptada" });
          continue;
        }

        // ── Y si se devuelve: un traslado de vuelta, ahora mismo ───────────
        // El producto ya está en el inventario de esta sala —acaba de entrar—,
        // así que devolverlo es sacarlo. La caja viaja después: quien envió lo
        // confirma cuando la tenga, igual que la devolución de un pedido.
        const f = await traerFila(cookie, l.erp_product_id, ubicDestino);
        if (!f.encontrado) { fallar(`${nombre} no aparece en el inventario de tu sucursal para devolverlo.`); continue; }
        const pres = await resolverPresentacion(cookie, f, l.presentacion_tipo, l.factor);
        if (!pres) { fallar(`${nombre}: no se encontró la presentación ${l.presentacion_tipo} de ${l.factor} para devolverlo.`); continue; }

        // Vuelve por los MISMOS lotes con los que llegó; lo que no alcance, por
        // el que vence primero y con su aviso.
        const reparto = f.regulado
          ? repartirEnLotes(f.lotes, Number(l.cantidad), Number(pres.unidad), lotesDeIda(l), "el traslado")
          : { renglones: [{ cantidad: Number(l.cantidad), idLote: "0", lote: null as string | null }], faltan: 0, avisos: [] as string[] };
        if (reparto.faltan > 0) {
          fallar(`Para devolver ${nombre} faltan ${reparto.faltan} de ${l.presentacion_tipo} en los lotes de tu sucursal.`);
          continue;
        }

        if (conocidos === null) conocidos = await pendientesDeOrigen(cookie, ubicDestino);

        const html = await pedir(cookie, TRASLADO, undefined, { extra: { Referer: `${BASE}/dashboard.php` } });
        const vale = html.match(/numero_vale["'][^>]*value=["']([^"']+)["']/)?.[1] ?? "";
        if (!vale) { fallar(`El sistema no entregó el número de vale para devolver ${nombre}.`); continue; }

        const { concepto } = armarConcepto(
          `${clave} DEVUELVE ${yo} MOTIVO ${motivo.toUpperCase()}`,
        );
        const total = reparto.renglones.reduce((s, r) => s + Number(pres.costo || 0) * r.cantidad, 0);
        const datos = reparto.renglones.map((r) => [
          l.erp_product_id, pres.costo, pres.precio, r.cantidad, pres.unidad,
          f.vence || "", pres.id, r.idLote,
        ].join("|")).join("#") + "#";

        const resp = leerRespuesta(await pedir(cookie, TRASLADO, new URLSearchParams({
          process: "insert",
          datos,
          id_traslado_guardado: "0",
          cuantos: String(reparto.renglones.length),
          total: total.toFixed(4),
          fecha: hoySV(),
          concepto,
          origen: String(ubicDestino),
          id_suc_destino: String(erpOrigen),
          id_ubicacion_destino: "0",
          numero_vale: vale,
        }), { extra: { Referer: TRASLADO } }));

        const despues = await pendientesDeOrigen(cookie, ubicDestino);
        let idVuelta: string | null;
        let candidatos: string[];
        if (!resp.ok) {
          const { id, nuevos } = await trasladoQueSalioPeseAlFallo(cookie, conocidos, despues, [nombre]);
          conocidos = despues;
          if (!id) {
            // El producto quedó ENTRADO en esta sala y sin devolver. Se dice
            // tal cual: dejarlo como «devuelta» sería inventar un movimiento.
            fallar(
              `${nombre} entró a tu sucursal pero el sistema no aceptó la devolución: ${resp.msg || "sin detalle"}`
              + (nuevos.length ? ` · salieron ${nuevos.length} traslado(s) en ese momento (${nuevos.join(", ")}): compruébalo antes de reintentar` : ""),
            );
            continue;
          }
          idVuelta = id;
          candidatos = [id];
          reparto.avisos.push(`el sistema contestó un fallo y sin embargo la despachó: ${resp.msg || "sin detalle"}`);
        } else {
          ({ id: idVuelta, candidatos } = await identificarTrasladoNuevo(
            cookie, conocidos, despues, html, erpOrigen, [nombre],
          ));
          conocidos = despues;
        }

        await anotar(
          admin.from("envio_linea").update({
            estado: "devuelta",
            recibido_at: new Date().toISOString(),
            devuelto_at: new Date().toISOString(),
            id_traslado_devolucion: idVuelta,
            motivo_rechazo: motivo,
            nota_rechazo: notaL || null,
            decidido_por: actor.id, decidido_at: new Date().toISOString(),
            aviso: reparto.avisos.length ? reparto.avisos.join(" · ") : null,
            error: idVuelta ? null
              : `Volvió, pero no se pudo distinguir cuál movimiento es entre ${candidatos.length} candidatos `
                + `(${candidatos.join(", ") || "ninguno"}). Buscar «${clave}» en el concepto.`,
            updated_at: new Date().toISOString(),
          }).eq("id", l.id),
          `la devolución de ${nombre} (el producto YA volvió a salir, movimiento ${idVuelta ?? "sin identificar"})`,
          (m) => fallos.push({ producto: nombre, error: m }),
        );
        hechas.push({ producto: nombre, decision: "devuelta", motivo, id_traslado: idVuelta });
      }

      /* ── Lo que no llegó queda anotado, con nombre y con aviso ────────────
       * UNA llamada para toda la bolsa: la función escribe las filas y avisa a
       * la sala de origen y a supervisión de una sola vez. Uno por producto
       * mandaría tres avisos por la misma caja, y una campana que repite es una
       * campana que se deja de mirar.
       *
       * Va DESPUÉS de mover lo que sí se movió y **no puede tumbar la
       * decisión**: para acá el inventario ya cambió, así que un fallo al
       * anotar se dice como un fallo más y no como si nada hubiera pasado. Es
       * la misma regla que el ticket del despacho. */
      if (faltantes.length > 0) {
        await anotar(
          admin.rpc("declarar_faltantes", {
            p_request_id: sol.id,
            p_faltantes: faltantes,
            p_actor: actor.id,
          }),
          "el faltante de la bolsa",
          (m) => fallos.push({ producto: "lo que no llegó", error: m }),
        );
      }

      /* ── Y lo que vino DE MÁS (2026-11-12) ─────────────────────────────
       * Sobre los renglones que se ACEPTARON: la base arma un envío desde la
       * sala de origen (`declarar_sobrantes`) y la pantalla lo despacha y lo
       * acepta con el número que vuelve. Tampoco tumba la decisión. */
      let sobranteEnvio: string | null = null;
      let sobranteError: string | null = null;
      let sobranteOrigen: string | null = null;
      const sobrantesPedidos = (Array.isArray(sobrantes) ? sobrantes : [])
        .map((x: { posicion?: unknown; cantidad?: unknown; nota?: unknown }) => ({
          posicion: Number(x?.posicion), cantidad: Number(x?.cantidad),
          nota: String(x?.nota ?? "").trim() || null,
        }))
        .filter((x: { posicion: number; cantidad: number }) =>
          Number.isInteger(x.posicion) && Number.isFinite(x.cantidad) && x.cantidad > 0);
      if (sobrantesPedidos.length > 0 && !meta.sobrante_de) {
        const { data: sb, error: sErr } = await admin.rpc("declarar_sobrantes", {
          p_request_id: sol.id,
          p_sobrantes: sobrantesPedidos,
          p_actor: actor.id,
        });
        const r = sb as { ok?: boolean; envio_id?: string | null; error?: string } | null;
        if (sErr || !r?.ok) {
          console.error("[enviar-producto-erp] declarar_sobrantes:", sErr?.message ?? r?.error);
          sobranteError = "No se pudo pasar lo que vino de más: " + (r?.error ?? sErr?.message ?? "sin detalle");
        } else {
          sobranteEnvio = r.envio_id ?? null; sobranteOrigen = (r as { origen?: string | null }).origen ?? null;
        }
      }

      /* ── Y recién cuando no queda nada por decidir, se cierra la cabecera ──
       * `APPROVED` con que se haya aceptado UNO: el envío llegó a destino y se
       * resolvió. `REJECTED` sólo si volvió todo. Mientras quede un renglón
       * `enviada` el envío sigue PENDING, que es la verdad — la sala todavía no
       * miró esa parte de la caja. */
      const { dato: quedan } = await leerBien<{ estado: string }[]>(
        admin.from("envio_linea").select("estado").eq("request_id", sol.id).eq("estado", "enviada"),
        "los productos que faltan decidir",
      );
      let cerrado: string | null = null;
      if ((quedan ?? []).length === 0) {
        const { dato: finales } = await leerBien<{ estado: string; motivo_rechazo: string | null }[]>(
          admin.from("envio_linea").select("estado, motivo_rechazo").eq("request_id", sol.id),
          "el resultado del traslado",
        );
        const filas = (finales ?? []) as { estado: string; motivo_rechazo: string | null }[];
        const aceptadas = filas.filter((x) => x.estado === "aceptada").length;
        const devueltas = filas.filter((x) => x.estado === "devuelta" || x.estado === "devuelta_recibida");
        /* Los que no llegaron CUENTAN para cerrar, y ese detalle no es
         * cosmético: sin ellos, una bolsa entera que no apareció no tenía cómo
         * salir de `PENDING` —ningún renglón queda en `enviada`, así que nadie
         * la vuelve a decidir— y se quedaba pidiendo una respuesta que ya se
         * dio, para siempre. Es un desenlace, no un limbo. */
        const noLlegaron = filas.filter((x) => x.estado === "no_llego").length;
        cerrado = aceptadas > 0
          ? "APPROVED"
          : ((devueltas.length + noLlegaron) > 0 ? "REJECTED" : null);
        if (cerrado) {
          /* El cierre entero es UNA escritura de la base y no cuatro campos
           * desde acá: toca el mismo `metadata` donde el aviso al destino
           * guarda su contador, y mandarlo entero borraría lo que la otra
           * escritura puso en el medio. El `||` de jsonb funde.
           *
           * El motivo va ahí porque es lo que lee el aviso de vuelta —y lo que
           * `validar_rechazo_con_motivo` exige para un REJECTED—; el
           * `approver_id` pasa a ser quien DECIDIÓ y no quien recibió el aviso,
           * que es lo que hace que ese aviso diga el nombre correcto. */
          /* `validar_rechazo_con_motivo` exige un motivo para todo REJECTED, así
           * que una bolsa que sólo tuvo faltantes necesita el suyo: sin esto el
           * cierre reventaría con «una solicitud se rechaza con motivo» sobre
           * una decisión que sí se tomó. */
          const motivosDados = [
            ...new Set(devueltas.map((x) => x.motivo_rechazo).filter(Boolean)),
            ...(noLlegaron > 0 ? ["No llegó"] : []),
          ];
          await anotar(
            admin.rpc("cerrar_envio", {
              p_request_id: sol.id,
              p_status: cerrado,
              p_actor: actor.id,
              p_nota: String(nota ?? "").trim() || null,
              p_motivos: motivosDados.length ? motivosDados.join("; ") : null,
            }),
            "el cierre del traslado",
            (m) => fallos.push({ producto: "el traslado", error: m }),
          );
        }
      }

      // Se suelta apenas termina: lo que quedó sin decidir se contesta
      // apretando de nuevo. Si la corrida muere, el candado caduca solo a los
      // 3 minutos — más que lo que vive una invocación.
      await anotar(
        admin.rpc("soltar_paso_envio", { p_request_id: sol.id, p_paso: "decidiendo" }),
        "la salida del traslado de la decisión",
      );

      return json({
        ok: fallos.length === 0 && cortadoEn < 0,
        decididas: hechas.length, hechas, fallos, cerrado,
        ...(sobranteEnvio ? { sobrante_envio_id: sobranteEnvio, sobrante_origen: sobranteOrigen } : {}),
        ...(sobranteError ? { sobrante_error: sobranteError } : {}),
        ...(cortadoEn >= 0
          ? {
            codigo: "SIN_TIEMPO",
            error: `No alcanzó el tiempo: se resolvieron ${hechas.length} de ${trabajo.length} productos. `
                 + `Vuelve a darle para los que faltan.`,
          }
          : {}),
      });
    }

    // ══════════════════════════════════════════════════════════════════════
    // RECIBIR LO QUE APARECIÓ · en la sala que había dicho «no llegó»
    // ══════════════════════════════════════════════════════════════════════
    // «No llegó» deja el movimiento de ida despachado y sin recibir, y eso es
    // la verdad mientras la caja no esté. Cuando aparece, cerrar el faltante
    // como «apareció» SIN recibir el movimiento era el hueco: el producto quedaba
    // en el estante y fuera del inventario de las dos salas — salió de una y
    // nunca entró a la otra. Pasó con la bolsa E00212 (Salud 5 → Salud 3, 4
    // productos): se cerró como aparecida el 2-oct y siguió en tránsito.
    //
    // Por eso «apareció» en un envío ES aceptar: se recibe el movimiento primero
    // y recién después se cierra el faltante. Si el sistema no lo recibe, el
    // faltante sigue abierto — nunca al revés. Y vale también para un faltante
    // que ya se cerró como aparecido antes de este arreglo: es la forma de
    // ponerlo al día.
    if (accion === "recibir_aparecido") {
      if (!faltante_id) return json({ ok: false, error: "Falta el faltante." }, 400);
      if (!ubicDestino)
        return json({ ok: false, error: `No se conoce la ubicación de tu sucursal (${erpDestino}).` }, 422);
      if (!(await puedeObrarPor(branchDestino)))
        return json({ ok: false, error: "Lo ingresa la sucursal a la que iba el producto." }, 403);

      const { dato: bf, roto: bfRoto } = await leerBien<{
        id: string; request_id: string; posicion: number; familia: string; estado: string;
      }>(
        admin.from("bolsa_faltante").select("id, request_id, posicion, familia, estado")
          .eq("id", faltante_id).maybeSingle(),
        "el faltante",
      );
      if (bfRoto) return json({ ok: false, error: bfRoto }, 503);
      if (!bf || bf.request_id !== sol.id || bf.familia !== "envio")
        return json({ ok: false, error: "Ese faltante no es de este traslado." }, 404);
      if (bf.estado === "no_aparecio")
        return json({ ok: false, codigo: "YA_CERRADO", error: "Ese faltante se cerró como no aparecido." }, 409);

      const l = lineas.find((x) => x.posicion === bf.posicion);
      if (!l) return json({ ok: false, error: `No hay un producto en la posición ${bf.posicion}.` }, 422);
      const nombre = l.descripcion ?? String(l.erp_product_id);

      // Y a supervisión se le avisa que apareció (decisión del 2026-11-12); la
      // sala que envió recibe el suyo de `resolver_envio_aparecido`.
      const cerrarElFaltante = async () => {
        await anotar(
          admin.from("bolsa_faltante").update({
            estado: "aparecio",
            resuelto_por: actor.id,
            resuelto_at: new Date().toISOString(),
          }).eq("id", bf.id).eq("estado", "abierto"),
          `el cierre del faltante de ${nombre}`,
        );
        await anotar(
          admin.rpc("avisar_faltante_resuelto", { p_id: bf.id, p_actor: actor.id }),
          "el aviso de que apareció",
        );
      };

      /* Cuando entra el ÚLTIMO renglón que estaba en «no llegó», la bolsa pasa
       * a aprobada y la sala que envió recibe un aviso propio («apareció lo que
       * faltaba»). La base decide si toca —quedan otros, ya se avisó— y lo hace
       * una sola vez; un fallo acá no deshace el ingreso, que ya ocurrió. */
      const resolverBolsa = () => anotar(
        admin.rpc("resolver_envio_aparecido", { p_request_id: sol.id, p_actor: actor.id }),
        "el cierre de la bolsa que apareció",
      );

      // Ya ingresado —otra persona, o un reintento—: sólo falta el cierre.
      if (l.estado === "aceptada") {
        await cerrarElFaltante();
        await resolverBolsa();
        return json({ ok: true, ya: true, producto: nombre });
      }
      if (l.estado !== "no_llego")
        return json({ ok: false, error: `${nombre} está «${l.estado}»: no hay nada que ingresar.` }, 409);

      const idIda = String(l.id_traslado ?? "");
      if (!idIda)
        return json({
          ok: false,
          error: `${nombre} salió sin número de movimiento: hay que buscar «${claveDe(sol.id, l.posicion)}» `
               + `en el sistema y recibirlo a mano.`,
        }, 422);

      // Mismo candado que decidir: dos personas apretando «apareció» a la vez
      // recibirían el mismo movimiento dos veces.
      const { data: tomado, error: candadoErr } = await admin
        .rpc("tomar_paso_envio", { p_request_id: sol.id, p_actor: actor.id, p_paso: "decidiendo" });
      if (candadoErr) {
        console.error("[enviar-producto-erp] candado aparecido:", candadoErr.message);
        return json({ ok: false, error: "No se pudo tomar el traslado para ingresarlo." }, 503);
      }
      if (tomado !== true)
        return json({
          ok: false, codigo: "YA_EN_CURSO",
          error: "Alguien más de tu sucursal está contestando este traslado en este momento.",
        }, 409);

      try {
        const cookie = await sesionEn(erpDestino);
        await devolverFichasHuerfanas(admin, "envio_linea", cookie);
        const entrada = await recibirIda(
          cookie, lectorDeRecepcion(cookie), idIda, nombre,
          armarConcepto(`${claveDe(sol.id, l.posicion)} REC ${yo}`).concepto,
          ubicDestino, trabasDe(admin, l, hayTiempoParaDestrabar),
        );
        if (!entrada.ok) return json({ ok: false, error: entrada.error }, 502);

        // Desde acá el producto YA está en el inventario de la sala: un fallo
        // al anotar se dice como lo que es, no como si no hubiera entrado.
        const fallos: string[] = [];
        await anotar(
          admin.from("envio_linea").update({
            estado: "aceptada",
            recibido_at: new Date().toISOString(),
            motivo_rechazo: null,
            aviso: "Se había declarado que no llegó; apareció y se ingresó después.",
            decidido_por: actor.id, decidido_at: new Date().toISOString(),
            error: null,
            updated_at: new Date().toISOString(),
          }).eq("id", l.id).eq("estado", "no_llego"),
          `el ingreso de ${nombre}`,
          (m) => fallos.push(m),
        );
        await cerrarElFaltante();
        if (fallos.length === 0) await resolverBolsa();
        return json({
          ok: fallos.length === 0, ya: entrada.ya, producto: nombre, id_traslado: idIda,
          ...(fallos.length
            ? { error: `${nombre} entró a tu sucursal, pero no se pudo anotar en el portal: ${fallos.join("; ")}` }
            : {}),
        });
      } finally {
        await anotar(
          admin.rpc("soltar_paso_envio", { p_request_id: sol.id, p_paso: "decidiendo" }),
          "la salida del traslado del ingreso",
        );
      }
    }

    // ══════════════════════════════════════════════════════════════════════
    // RECIBIR LA DEVOLUCIÓN · de vuelta en la sala que envió
    // ══════════════════════════════════════════════════════════════════════
    // La devolución vuelve al estante DEL QUE SALIÓ —`destino: ubicOrigen` más
    // abajo—, así que lo que se mandó del área de vencidos regresa ahí y no al
    // estante de operación. Si volviera al de operación, el área quedaría corta
    // en el papel y el estante largo, sin que nadie moviera una caja.
    if (!ubicOrigen)
      return json({ ok: false, error: sinUbicacionOrigen }, 422);
    if (!(await puedeObrarPor(branchOrigen)))
      return json({ ok: false, error: "La devolución la recibe la sucursal de la que salió el producto." }, 403);

    const porVolver = lineas.filter((l) => l.estado === "devuelta" && l.id_traslado_devolucion);
    if (porVolver.length === 0)
      return json({ ok: false, codigo: "NADA_QUE_RECIBIR", error: "No hay nada devuelto esperando entrar." }, 409);

    // Mismo candado que los otros dos pasos: cualquiera de la sala que envió
    // puede apretar «ya está de vuelta», y dos a la vez cargarían el mismo
    // movimiento dos veces.
    const { data: tomadaVuelta, error: candadoVueltaErr } = await admin
      .rpc("tomar_paso_envio", { p_request_id: sol.id, p_actor: actor.id, p_paso: "recibiendo" });
    if (candadoVueltaErr) {
      console.error("[enviar-producto-erp] candado devolución:", candadoVueltaErr.message);
      return json({ ok: false, error: "No se pudo tomar la devolución para recibirla." }, 503);
    }
    if (tomadaVuelta !== true)
      return json({
        ok: false, codigo: "YA_EN_CURSO",
        error: "Alguien más de tu sucursal está recibiendo esta devolución en este momento.",
      }, 409);

    const cookie = await sesionEn(erpOrigen);
    await devolverFichasHuerfanas(admin, "envio_linea", cookie);
    const estadoDe = lectorDeRecepcion(cookie);
    const hechas: Record<string, unknown>[] = [];
    const fallos: { producto: string; error: string }[] = [];

    for (const l of porVolver) {
      if (Date.now() - arranque > PRESUPUESTO) break;
      const nombre = l.descripcion ?? String(l.erp_product_id);
      const idVuelta = String(l.id_traslado_devolucion);
      const clave = claveDe(sol.id, l.posicion);

      const cerrar = async (aviso: string | null) => {
        await anotar(
          admin.from("envio_linea").update({
            estado: "devuelta_recibida",
            recibido_at: new Date().toISOString(),
            ...(aviso ? { aviso } : {}),
            error: null,
            updated_at: new Date().toISOString(),
          }).eq("id", l.id),
          `la vuelta de ${nombre} a tu sucursal`,
          (m) => fallos.push({ producto: nombre, error: m }),
        );
        hechas.push({ producto: nombre, id_traslado: idVuelta });
      };

      const antes = await estadoDe(idVuelta);
      if (antes === "anulado") {
        fallos.push({ producto: nombre, error: `El movimiento ${idVuelta} está anulado: el producto no volvió.` });
        continue;
      }
      if (antes === "recibido") { await cerrar("El sistema ya lo tenía recibido; no se volvió a cargar."); continue; }

      const { concepto } = armarConcepto(`${clave} REC DEV ${yo}`);
      const vuelta = await recibirIda(cookie, estadoDe, idVuelta, nombre, concepto, ubicOrigen,
        trabasDe(admin, l, hayTiempoParaDestrabar));
      if (!vuelta.ok) {
        fallos.push({ producto: nombre, error: vuelta.error });
        continue;
      }
      if (vuelta.ya) { await cerrar("El sistema ya lo tenía recibido; no se volvió a cargar."); continue; }
      if (vuelta.destrabado) { await cerrar(`Se recibió destrabando los datos del producto y dejándolos como estaban: ${vuelta.destrabado}`); continue; }
      await cerrar(null);
    }

    await anotar(
      admin.rpc("soltar_paso_envio", { p_request_id: sol.id, p_paso: "recibiendo" }),
      "la salida de la devolución",
    );

    return json({ ok: fallos.length === 0, recibidas: hechas.length, hechas, fallos });
  } catch (e) {
    console.error("[enviar-producto-erp]", e);
    return json({ ok: false, error: (e as Error)?.message ?? String(e) }, 500);
  }
});
