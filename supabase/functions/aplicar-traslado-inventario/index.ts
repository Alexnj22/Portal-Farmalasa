import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser, type PermisoModulo } from "../_shared/security.ts";
import { descontarYCerrar, soltarAjuste, tomarAjusteFaltante } from "../_shared/faltante-ajuste.ts";
import { BASE, login, pedir, leerRespuesta } from "../_shared/erp-dte.ts";
import { bodegaEnPausa } from "../_shared/bodega-en-pausa.ts";

// Aplica el traslado entre salas que la sala de ORIGEN confirmó. Quinta pieza de
// la familia de `aplicar-solicitud-facturacion`, y por eso reusa
// `_shared/erp-dte.ts` en vez de copiarlo.
//
// ── Son DOS pasos, y el sistema ya los distingue ───────────────────────────
// Un traslado se crea en origen y se recibe en destino. No es una decisión del
// portal: el listado del sistema tiene un estado `pe` (NO RECIBIDO) entre
// «despachado» y «finalizado», y hoy hay 20 traslados parados ahí, el más viejo
// del 29 de julio. Así que:
//
//   accion 'enviar'  → crea el traslado y marca la solicitud APPROVED
//   accion 'recibir' → lo recibe en destino y lo pasa a finalizado
//
// APPROVED exige SOLO el primero. Si exigiera los dos, un traslado despachado y
// no recibido dejaría la solicitud PENDING para siempre sobre producto que ya
// salió de la sala — y el estado real de eso no es «pendiente de aprobar», es
// «en tránsito», que es justo lo que `pe` significa.
//
// ── La sucursal es estado de SESIÓN ────────────────────────────────────────
// Igual que en carga y descarte: `traslado_producto.php` y `recibir_traslado.php`
// siguen a la sesión y su <select> de ubicación solo ofrece la de esa sucursal.
// Y como es estado GLOBAL de la sesión PHP, cada invocación abre su PROPIO
// `login()`. Enviar corre en la sesión de ORIGEN y recibir en la de DESTINO: no
// hay una sola cookie que sirva para las dos mitades, y compartirla entre dos
// aplicaciones simultáneas haría que una escriba en la sucursal de la otra.
//
// ── Lo que esta pantalla hace DISTINTO de carga y descarte ─────────────────
// No usa `consultar_stock`: usa `process=traerdatos`, que devuelve **filas de
// HTML** y no JSON, y que busca por id de producto (mandarle un nombre devuelve
// una fila vacía con «TOTAL STOCK: 0», sin error).
//
// Y sobre todo: **su <select> de presentación trae solo el TIPO** —«UNIDAD»,
// «CAJA»— y no «TIPO (FACTOR)» como el de carga y descarte. Así que la etiqueta
// sola no alcanza para identificarla: hay productos con tres opciones llamadas
// igual. La resolución es en dos tiempos — filtrar por tipo y después preguntar
// `getpresentacion` por cada candidata hasta que el `unidad` coincida con el
// factor aprobado. Es la misma regla de siempre (nunca por posición, nunca por
// el id del portal) adaptada a que acá la etiqueta dice menos.
//
// ── El `numero_vale` no se inventa ─────────────────────────────────────────
// Es un `uniqid()` que el servidor pre-rellena en el HTML de cada carga de la
// página, y el JS lo valida pero nunca lo genera. Hay que hacer el GET y sacarlo
// de ahí — mismo patrón que el token del Ministerio, que tampoco se fabrica: se
// lee de la pantalla que lo cachea.

// ⚠️ Los parsers de estas pantallas VIVEN EN `_shared/erp-traslado.ts`.
// Estaban duplicados acá desde que se creó `trasladar-pedido-erp`, con una nota
// que decía que había que consolidarlos: son parsers de HTML y dos copias que
// se toquen por separado leen la misma pantalla distinto. Consolidado el
// 2026-08-11. El módulo se armó copiando de este archivo, así que la extracción
// es literal — no cambia una coma de comportamiento.
import {
  anotar,
  armarConcepto,
  conSala,
  apartadoQueEstorba,
  avisoDelAreaDeVencidos,
  type RenglonEnRiesgo,
  disponibleEnBodega,
  juntarSinLote,
  estadoDeRecepcion,
  leerUbicacion,
  hayEnTexto,
  hoySV,
  identificarTrasladoNuevo,
  norm,
  pendientesDeOrigen,
  RECIBIR,
  repartirEnLotes,
  esLoteGenerico,
  sesionEn as abrirSesionEn,
  TRASLADO,
  leerFila,
  trasladoQueSalioPeseAlFallo,
} from "../_shared/erp-traslado.ts";
import { cambiarRegulado, leerFichaDe } from "../_shared/erp-regulado.ts";
import {
  type Destrabe, deshacerDestrabe, destrabeVacio, filasSinPresentacion, hayDestrabe, mostrarPresentacion,
  presentacionesParaMostrar,
} from "../_shared/erp-destrabe.ts";

// Cuánto de lo pedido sale de verdad. Vive aparte de los parsers porque
// `erp-traslado.ts` dice de sí mismo que las decisiones de cantidad se quedan
// fuera de él, y está anclado en `tests/unit/lineasAceptadas.test.js`: lo que
// decide es cuánto medicamento sale de una sala.
import { elegirLineasAceptadas, loQueNoEntro } from "../_shared/lineasAceptadas.ts";
import { presupuestoDelWorker } from "../_shared/relojDelWorker.ts";
import { asignarLoteAGenerico, fechaRegistradaQueChoca, validarLoteEscrito } from "../_shared/erp-asignar-lote.ts";
import { perecederosSinLote, venceParaMover } from "../_shared/venceDeCaja.ts";
import { leerLotesBloqueados, quitarBloqueados, textoBloqueados } from "../_shared/lotesBloqueados.ts";

// `sesionEn` compartida recibe el `login` para no acoplar el módulo a un
// proveedor de credenciales. Acá se fija el del ERP y queda igual que antes.
const sesionEn = (erpSucursal: number) => abrirSesionEn(erpSucursal, login);

/* Cuánto se permite tardar verificando líneas antes de cortar sin escribir
 * nada. Una Edge Function vive 150s; 110s deja margen para armar y mandar el
 * traslado con lo que ya se verificó, o para contestar el corte.
 *
 * ⚠️ Esta constante se BORRÓ por accidente el 2026-08-11 (v2.569.2), al mover
 * los parsers de HTML a `_shared/erp-traslado.ts`: se fue con el bloque de
 * arriba y su único uso —el `if` que abre el bucle de líneas— quedó
 * referenciando un nombre inexistente. Deno no chequea tipos al desplegar, así
 * que no falló al subir: fallaba al APRETAR, con un `PRESUPUESTO_MS is not
 * defined` en la cara de quien confirmaba, y desde entonces NINGÚN traslado
 * pudo despacharse (medido: 0 filas APPROVED en la tabla). Vive acá, junto al
 * `arranque` que mide contra ella. */
const PRESUPUESTO_MS = 110_000;

// El destrabe del control de lote son ~6 viajes al sistema (leer, quitar,
// releer, recibir, activar, releer). No se empieza con menos que esto por
// delante: a medio camino, el producto queda sin lote.
const MARGEN_DESTRABE_MS = 45_000;

/* Un producto de la solicitud, tal como lo guarda `PedirTrasladoModal` en
 * `metadata.items`. El tipo faltaba —se escribía `Linea[]` contra un nombre que
 * no existía— y como Deno no chequea tipos al desplegar, nada avisó de que
 * `lotes` no se leía en ninguna parte: el reparto por lote que la pantalla hace
 * al pedir viajaba y se tiraba.
 *
 * `cantidad` va en PAQUETES de `presentacion_tipo`; `lotes[].unidades`, en
 * unidades base. Son escalas distintas y `factor` es lo que las une. */
interface Linea {
  erp_product_id: number;
  descripcion?: string;
  presentacion_tipo?: string;
  factor?: number;
  cantidad: number;
  /** El reparto por lote que hizo quien pidió. `null` cuando no los conocía. */
  lotes?: { lote?: string; vence?: string; unidades?: number }[] | null;
  /** Un solo lote, para quien llame a mano. La pantalla no lo escribe. */
  numero_lote?: string;
  vence?: string;
}

/**
 * Los lotes que la SOLICITUD reservó, en paquetes de la presentación.
 *
 * La pantalla que pide el traslado ya reparte por lote y guarda ese reparto en
 * `items[].lotes` —«los lotes MANDAN», decisión del usuario 2026-08-07—, en
 * unidades BASE. Hasta el 2026-08-18 esta función ni lo miraba: buscaba un
 * `numero_lote` que esa pantalla nunca escribe, así que el reparto viajaba en la
 * solicitud y se tiraba.
 *
 * `numero_lote` se sigue aceptando como el caso de un solo lote, para quien
 * llame por fuera de la pantalla.
 */
function reservadosDe(l: Linea, unidad: number): { numero: string; vence?: string; paquetes: number }[] {
  if (Array.isArray(l.lotes) && l.lotes.length)
    return l.lotes.map((r) => ({
      numero: String(r?.lote ?? ""),
      vence: String(r?.vence ?? "").slice(0, 10),
      // Un lote que no llega a completar UN paquete no se puede despachar en
      // esta presentación; lo que sobre lo cubre el que vence primero.
      paquetes: Math.floor(Number(r?.unidades ?? 0) / (Number(unidad) || 1)),
    })).filter((r) => r.paquetes > 0);
  return l.numero_lote
    ? [{ numero: String(l.numero_lote), vence: String(l.vence ?? "").slice(0, 10), paquetes: Number(l.cantidad) }]
    : [];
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

  const arranque = Date.now();
  // El presupuesto también mira la edad del WORKER: el reloj de 400 s corre
  // desde que arrancó, no desde este pedido. Ver `_shared/relojDelWorker.ts`.
  const PRESUPUESTO = presupuestoDelWorker(arranque, PRESUPUESTO_MS, 100_000).ms;

  // Solicitudes con `metadata.destrabe` de hace más de 3 minutos: la llamada
  // que cambió esas fichas (control de lote quitado, presentación a la vista)
  // murió antes de devolverlas. Se devuelven y se borra la marca; lo que no se
  // pueda devolver se re-anota y queda en el registro, nunca callado.
  // Ver `_shared/erp-destrabe.ts`.
  const reactivarLotesHuerfanos = async (_admin: typeof admin, cookie: string) => {
    const { data, error } = await _admin.from("approval_requests")
      .select("id, metadata")
      .not("metadata->destrabe", "is", null)
      .lt("metadata->destrabe->>at", new Date(Date.now() - 3 * 60_000).toISOString())
      .limit(20);
    if (error) { console.error(`[aplicar-traslado-inventario] no se pudieron leer las marcas de destrabe: ${error.message}`); return; }
    for (const fila of data ?? []) {
      const md = (typeof fila.metadata === "string" ? JSON.parse(fila.metadata) : fila.metadata) ?? {};
      const marca: Destrabe = {
        lote: (md.destrabe?.lote ?? []).map(Number).filter(Boolean),
        pres: (md.destrabe?.pres ?? []).filter((p: { prod?: number; pres?: string }) => p?.prod && p?.pres),
      };
      const { pendiente, errores } = await deshacerDestrabe(cookie, marca);
      if (errores.length)
        console.error(`[aplicar-traslado-inventario] solicitud ${fila.id}: ficha sin devolver: ${errores.join("; ")}`);
      const { destrabe: _marca, ...resto } = md;
      const nueva = hayDestrabe(pendiente) ? { ...resto, destrabe: { ...pendiente, at: new Date().toISOString() } } : resto;
      const { error: e } = await _admin.from("approval_requests").update({ metadata: nueva }).eq("id", fila.id);
      if (e) console.error(`[aplicar-traslado-inventario] solicitud ${fila.id}: no se pudo actualizar la marca de destrabe: ${e.message}`);
    }
  };

  try {
    // `approver_note` es contenido, no identidad: se acepta del cliente. Quién
    // decide sale del JWT y no se recibe nunca por parámetro.
    // `lotes_de_generico`: el lote que trae la caja, para lo que sale de
    // existencia sin lote asignado. `[{ posicion, lote, vence }]`, posición en
    // `metadata.items` como `lineas_aceptadas`. Ver `_shared/erp-asignar-lote.ts`.
    // `lotes_elegidos` (2026-11-05): el lote que quien despacha eligió EN LUGAR
    // del que pidió la solicitud, porque el pedido no está. `[{ posicion, lote,
    // vence }]`, un lote por renglón.
    // `vences_de_caja` (2026-11-13): el vencimiento que trae la caja de un
    // perecedero SIN control de lote cuya existencia no tiene fecha.
    // `[{ posicion, vence: 'AAAA-MM-DD' }]`.
    const { request_id, approver_note, accion, lineas_aceptadas, faltantes, sobrantes, lotes_de_generico, lotes_elegidos, vences_de_caja,
            en_unidades, faltante_id, responsable, responsable_employee_id, nota } =
      await req.json().catch(() => ({}));
    if (!request_id) return json({ ok: false, error: "Falta request_id." }, 400);
    const paso = accion === "recibir" ? "recibir" : "enviar";

    // ── Quién llama. Nunca del payload: del JWT. ──────────────────────────
    const quien = await requireActiveEmployeeUser(req, admin);
    if (!quien) return json({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);

    // ── El permiso es `traslados`, no `requests` ──────────────────────────
    // Módulos distintos a propósito: `requests` es permisos, vacaciones e
    // incapacidades, y confirmar un traslado no debe arrastrar eso.
    // `permisoDeModulo` resuelve las dos consultas, los DOS roles (principal y
    // secundario), el SUPERADMIN y el `scope = 'ALL'` — que es lo que acá se
    // escribía a mano. Y devuelve `roto` aparte: con el error descartado, una
    // consulta caída contestaba «No tienes permiso para confirmar traslados» a
    // quien sí puede, y esa persona se queda esperando un permiso en vez de
    // reintentar.
    // «No apareció» (2026-11-12) no pasa por este permiso: lo decide la base
    // con la sesión de quien llama (`tomar_ajuste_faltante`, sólo supervisión).
    const esNoAparecido = accion === "no_aparecio";
    const permiso: PermisoModulo = esNoAparecido
      ? { puede: true, alcanceTodo: false, emp: null, roto: null }
      : await permisoDeModulo(admin, quien.id, "traslados", "can_approve");
    if (permiso.roto) return json({ ok: false, error: permiso.roto }, 503);
    if (!permiso.puede)
      return json({ ok: false, error: "No tienes permiso para confirmar traslados." }, 403);
    const emp = permiso.emp;
    const alcanceTodo = permiso.alcanceTodo;

    // ── La solicitud se relee de la BD, no se recibe ──────────────────────
    const { data: sol, error: solErr } = await admin
      .from("approval_requests")
      .select("id, type, status, employee_id, note, metadata, approver_id")
      .eq("id", request_id)
      .maybeSingle();
    if (solErr) throw solErr;
    if (!sol) return json({ ok: false, error: "La solicitud no existe." }, 404);
    if (sol.type !== "INVENTORY_TRANSFER_REQUEST")
      return json({
        ok: false, codigo: "TIPO_NO_AUTOMATIZADO",
        error: `El tipo ${sol.type} no se aplica desde aquí.`,
      }, 422);

    const meta = (typeof sol.metadata === "string" ? JSON.parse(sol.metadata) : sol.metadata) ?? {};
    const lineas: Linea[] = Array.isArray(meta.items) ? meta.items : [];
    const erpOrigen  = Number(meta.origen_erp_sucursal_id);
    const erpDestino = Number(meta.erp_sucursal_id);
    const origenBranch = Number(meta.origen_branch_id);

    if (!erpOrigen || !erpDestino)
      return json({ ok: false, error: "La solicitud no trae la sucursal de origen o la de destino." }, 422);

    // El freno de Bodega (2026-12-01, `_shared/bodega-en-pausa.ts`): sale o
    // entra de Bodega, en cualquiera de los dos pasos.
    const pausaBodega = await bodegaEnPausa(admin, [erpOrigen, erpDestino]);
    if (pausaBodega) return json({ ok: false, codigo: "BODEGA_EN_PAUSA", error: pausaBodega }, 423);

    // ── El registro de salas, de una sola vez ─────────────────────────────
    // Son 7 filas. Antes se pedía dos veces —origen y destino— y ahora hace
    // falta una tercera llave, el `branch_id`, para ponerle su sala a cada
    // persona del concepto. Traerlo entero es una consulta MENOS que antes y
    // deja las tres búsquedas contra el mismo dato.
    const { data: mapaSalas, error: mapaErr } = await admin
      .from("erp_sucursal_map").select("erp_sucursal_id, branch_id, codigo, inv_ubicaciones, nombre, es_bodega");
    if (mapaErr) throw mapaErr;
    const porSucursal = new Map((mapaSalas ?? []).map((m) => [Number(m.erp_sucursal_id), m]));
    const porBranch   = new Map((mapaSalas ?? []).map((m) => [Number(m.branch_id), m]));

    // El código con que la sala se nombra en el concepto — «S1», «PO», «BO».
    // Sale del registro y NUNCA del `erp_sucursal_id`: la numeración del sistema
    // de origen no coincide con el nombre de la sala en las tres últimas.
    const codigoDeBranch = (b: unknown) => porBranch.get(Number(b))?.codigo ?? null;

    // ── Las ubicaciones de ORIGEN y DESTINO salen del mapa, no del cliente ─
    // Es la sala de OTRO: pedírsela al navegador sería dejar que elija de dónde
    // sale el producto. El navegador dice de qué ÁREA —y sólo eso—; qué número
    // tiene esa área en el sistema lo contesta el mapa.
    //
    // La del destino venía en la solicitud, o sea del navegador. La pantalla de
    // pedido no la manda —no tiene por qué saberla— así que llegaba `undefined`,
    // viajaba como «NaN» y el sistema contestaba «No se proporcionaron los datos
    // correctos para actualizar el stock». Lo destapó la primera prueba de punta
    // a punta POR LA PANTALLA: el mismo camino por API pasaba, porque el script
    // de prueba se la pasaba a mano. La ubicación es una propiedad de la sala,
    // no un dato que el cliente elija.
    //
    // ── El área de vencidos SÍ es un origen (2026-08-19) ──────────────────
    // Hasta hoy acá se leía «la de vencidos es un destino, nunca un origen», y
    // el origen era siempre la de trabajo. Es lo que hacía que un traslado del
    // área de vencidos —si hubiera podido nacer— sacara el producto del estante
    // equivocado: mismo producto, otro lote, otra existencia.
    //
    // El nombre engaña: ahí Bodega aparta lo PRÓXIMO a vencer. Medido el
    // 2026-08-19: de 89 renglones con existencia, 75 estaban vigentes y 2
    // vencidos. Pedido del usuario: que se pueda solicitar.
    //
    // El DESTINO no cambia nunca: lo que entra a una sala entra a su estante de
    // trabajo, aunque haya salido del área de vencidos de Bodega. Una sala que
    // recibe algo próximo a vencer lo pone a la venta — que es el punto.
    const ubicacionDe = (
      m: { inv_ubicaciones?: unknown } | null | undefined,
      vencidos: boolean,
    ) => Number(
      (Array.isArray(m?.inv_ubicaciones) ? m!.inv_ubicaciones as { id: number; isVencidos: boolean }[] : [])
        .find((u) => Boolean(u.isVencidos) === vencidos)?.id ?? 0,
    );
    const origenVencidos = meta.origen_vencidos === true;
    const ubicOrigen  = ubicacionDe(porSucursal.get(erpOrigen), origenVencidos);
    const ubicDestino = ubicacionDe(porSucursal.get(erpDestino), false);

    // ══════════════════════════════════════════════════════════════════════
    // NO APARECIÓ · supervisión cierra un faltante y se descuenta (2026-11-12)
    // ══════════════════════════════════════════════════════════════════════
    // Ver `_shared/faltante-ajuste.ts`. La recepción entró completa, así que lo
    // que no venía en la caja está en el inventario de la sala que recibió: se
    // descuenta de ahí, de su estante de trabajo (adonde entró).
    if (esNoAparecido) {
      const t = await tomarAjusteFaltante(req, { faltante_id, responsable, responsable_employee_id, nota });
      if (!t.ok) return json({ ok: false, codigo: t.codigo, error: t.error }, t.status);
      const f = t.faltante;
      if (f.request_id !== sol.id || f.familia !== "solicitud") {
        await soltarAjuste(admin, f, t.actor);
        return json({ ok: false, error: "Ese faltante no es de esta solicitud." }, 404);
      }
      if (!meta.erp_recibido) {
        await soltarAjuste(admin, f, t.actor);
        return json({ ok: false, codigo: "SIN_RECIBIR", error: "El traslado todavía no se recibió: no hay nada que descontar." }, 409);
      }
      if (!ubicDestino) {
        await soltarAjuste(admin, f, t.actor);
        return json({ ok: false, error: `No se conoce la ubicación de la sucursal que recibió (${erpDestino}).` }, 422);
      }
      const item = lineas[f.posicion] as Linea | undefined;
      const r = await descontarYCerrar({
        admin, f, actor: t.actor, actorNombre: quien.name,
        erpSucursal: erpDestino, erpUbicacion: ubicDestino,
        factor: Number(item?.factor ?? 0),
        presentacion: String(item?.presentacion_tipo ?? f.presentacion_tipo ?? ""),
        referencia: `TRASLADO ${meta.erp_traslado?.id_traslado ?? String(sol.id).slice(0, 8)}`,
      });
      return json(r.body, r.status);
    }

    // ══════════════════════════════════════════════════════════════════════
    // PASO 2 · RECIBIR (en destino)
    // ══════════════════════════════════════════════════════════════════════
    if (paso === "recibir") {
      if (!ubicDestino)
        return json({
          ok: false,
          error: `No se conoce la ubicación de la sucursal que recibe (${erpDestino}).`,
        }, 422);

      const idTraslado = String(meta.erp_traslado?.id_traslado ?? "");
      if (!idTraslado)
        return json({
          ok: false, codigo: "SIN_TRASLADO",
          error: "Esta solicitud todavía no tiene un traslado despachado que recibir.",
        }, 409);
      if (meta.erp_recibido)
        return json({ ok: false, codigo: "YA_RECIBIDO", error: "Este traslado ya se recibió." }, 409);

      // Recibe la SALA que lo pidió, no la persona: quien pidió puede estar de
      // descanso cuando llega la caja. Mismo criterio que el RLS, repetido acá
      // porque esta función usa la llave de servicio y el RLS no la frena.
      //
      // Hasta el 2026-08-17 pedía además jefatura, o estar en turno. Las dos
      // condiciones sobraban y la segunda no funcionaba: `empleados_en_turno`
      // sale de los horarios publicados, y esa semana había OCHO personas con
      // horario en toda la empresa. El permiso `traslados.can_approve` —que ya
      // se cobró más arriba— es lo que decide; la sala, dónde.
      if (!alcanceTodo && quien.id !== sol.employee_id) {
        const enLaSala = emp?.branch_id === Number(meta.branch_id);
        if (!enLaSala)
          return json({
            ok: false,
            error: "El traslado lo recibe la sucursal que lo pidió.",
          }, 403);
      }

      /* ── Lo que la sala dice que NO venía en la bolsa ───────────────────
       *
       * Es una DECLARACIÓN, no una recepción parcial. El sistema recibe el
       * movimiento entero —eso no cambia y no puede cambiarse desde acá sin
       * probarlo contra el sistema real—, así que lo que esto agrega es el
       * único dato que faltaba: que alguien abrió la caja, vio de menos, y lo
       * dijo el mismo día con nombre y cantidad.
       *
       * El techo es lo que VIAJÓ, no lo que se pidió: un despacho puede salir
       * recortado, y dejar declarar más de lo que salió convertiría el faltante
       * en un número que no se puede cotejar contra nada.
       */
      const pedidosFaltantes = Array.isArray(faltantes) ? faltantes : [];
      const loQueViajo = (pos: number): number => {
        const item = lineas[pos] as Linea | undefined;
        if (!item) return 0;
        const det = Array.isArray((meta.erp_traslado ?? {}).detalle)
          ? (meta.erp_traslado.detalle as { erp_product_id?: number; cantidad?: number }[])
          : [];
        const suyas = det.filter((d) => Number(d?.erp_product_id) === Number(item.erp_product_id));
        // Con UNA sola coincidencia el detalle dice exactamente cuánto salió.
        // Repetido —el mismo producto en dos presentaciones— no distingue cuál
        // renglón es cuál, así que el techo vuelve a ser lo pedido: preferible
        // un techo flojo a rechazar un faltante verdadero.
        return suyas.length === 1 ? Number(suyas[0]?.cantidad ?? 0) : Number(item.cantidad ?? 0);
      };
      const faltantesPedidos: { posicion: number; cantidad: number; nota: string | null }[] = [];
      for (const f of pedidosFaltantes) {
        const pos = Number(f?.posicion);
        const cant = Number(f?.cantidad);
        if (!Number.isInteger(pos) || pos < 0 || pos >= lineas.length)
          return json({ ok: false, error: `No hay un producto en la posición ${f?.posicion}.` }, 422);
        // Cero no es un faltante: es el renglón que llegó completo. Se saltea,
        // para que la pantalla pueda mandar la lista entera.
        if (!Number.isFinite(cant) || cant <= 0) continue;
        const techo = loQueViajo(pos);
        if (techo > 0 && cant > techo)
          return json({
            ok: false, codigo: "FALTANTE_IMPOSIBLE",
            error: `De ${lineas[pos]?.descripcion ?? "ese producto"} salieron ${techo}: `
                 + `no pueden faltar ${cant}.`,
          }, 422);
        faltantesPedidos.push({
          posicion: pos, cantidad: cant,
          nota: String(f?.nota ?? "").trim() || null,
        });
      }

      /* ── Y lo que vino DE MÁS (2026-11-12) ──────────────────────────────
       * Mismo contrato que el faltante —POSICIONES de la bolsa, nunca un
       * producto que el navegador nombre—, y la misma regla: no puede tumbar la
       * recepción. Lo valida y lo arma la base (`declarar_sobrantes`, al
       * marcar recibido): un envío desde la sala de origen que la pantalla
       * despacha y acepta enseguida. Acá sólo se rechaza lo que es una
       * pantalla desincronizada. */
      const sobrantesPedidos: { posicion: number; cantidad: number; nota: string | null }[] = [];
      for (const s of (Array.isArray(sobrantes) ? sobrantes : [])) {
        const pos = Number(s?.posicion);
        const cant = Number(s?.cantidad);
        if (!Number.isInteger(pos) || pos < 0 || pos >= lineas.length)
          return json({ ok: false, error: `No hay un producto en la posición ${s?.posicion}.` }, 422);
        if (!Number.isFinite(cant) || cant <= 0) continue;
        if (!Number.isInteger(cant))
          return json({ ok: false, error: "Lo que vino de más se cuenta en presentaciones enteras." }, 422);
        if (faltantesPedidos.some((f) => f.posicion === pos))
          return json({
            ok: false,
            error: `${lineas[pos]?.descripcion ?? "Un producto"} no puede faltar y venir de más a la vez.`,
          }, 422);
        sobrantesPedidos.push({ posicion: pos, cantidad: cant, nota: String(s?.nota ?? "").trim() || null });
      }

      /* Anotar que entró, y sacarlo de la lista.
       *
       * Es UNA función y no dos escrituras sueltas porque hay DOS caminos que
       * terminan acá —el que recibe y el que descubre que ya estaba recibido— y
       * el día que uno de los dos deje de escribir `erp_recibido`, su traslado
       * se queda «en camino» para siempre sin que nada falle.
       *
       * `is: null` en la condición y no un chequeo previo: dos personas de la
       * sala que aprieten «ya llegó» a la vez pasan las dos la lectura de más
       * arriba, y acá la segunda no escribe. */
      // Lo que quedó sin devolver de un destrabe (ver más abajo): si hay algo,
      // viaja en `metadata.destrabe` también al marcar recibido, para que el
      // barrido lo encuentre. `meta` es la foto de ANTES de cualquier marca.
      let destrabePendiente: Destrabe | null = null;
      const conMarca = (m: Record<string, unknown>) =>
        destrabePendiente ? { ...m, destrabe: { ...destrabePendiente, at: new Date().toISOString() } } : m;
      const marcarRecibido = async (recibido: Record<string, unknown>) => {
        const { error: updErr } = await admin
          .from("approval_requests")
          .update({ metadata: conMarca({ ...meta, erp_recibido: recibido }), updated_at: new Date().toISOString() })
          .eq("id", sol.id)
          .is("metadata->erp_recibido", null);
        if (updErr) throw updErr;

        /* ── Y lo que NO venía en la bolsa ───────────────────────────────
         * La recepción entra COMPLETA —el sistema recibe el movimiento entero y
         * no una parte, y ese comentario está unas líneas más abajo desde el
         * primer día—, así que declarar un faltante NO es recibir de menos: es
         * decir qué se vio al abrir la caja, sobre producto que el sistema ya
         * puso en esta sala.
         *
         * Hasta hoy no había dónde decirlo y el hueco quedaba invisible hasta
         * que alguien lo tropezara en un conteo, semanas después y sin forma de
         * saber en qué viaje se perdió.
         *
         * **No puede tumbar la recepción**: para acá el producto ya entró al
         * inventario. Un fallo al anotar se dice aparte —`faltante_error`— y no
         * como si la caja no hubiera llegado, que es lo que haría que alguien
         * apretara «ya llegó» por segunda vez. */
        let faltanteError: string | null = null;
        if (faltantesPedidos.length > 0) {
          const { error: fErr } = await admin.rpc("declarar_faltantes", {
            p_request_id: sol.id,
            p_faltantes: faltantesPedidos,
            p_actor: quien.id,
          });
          if (fErr) {
            console.error("[aplicar-traslado-inventario] declarar_faltantes:", fErr.message);
            faltanteError = "El traslado entró, pero no se pudo anotar lo que faltó: " + fErr.message;
          }
        }

        // Lo de más: la base arma el envío que lo pasa de la sala de origen a
        // ésta, y la pantalla lo despacha y lo acepta con el número que vuelve.
        let sobranteEnvio: string | null = null;
        let sobranteError: string | null = null;
        let sobranteOrigen: string | null = null;
        if (sobrantesPedidos.length > 0) {
          const { data: sb, error: sErr } = await admin.rpc("declarar_sobrantes", {
            p_request_id: sol.id,
            p_sobrantes: sobrantesPedidos,
            p_actor: quien.id,
          });
          const r = sb as { ok?: boolean; envio_id?: string | null; error?: string } | null;
          if (sErr || !r?.ok) {
            console.error("[aplicar-traslado-inventario] declarar_sobrantes:", sErr?.message ?? r?.error);
            sobranteError = "El traslado entró, pero no se pudo pasar lo que vino de más: "
              + (r?.error ?? sErr?.message ?? "sin detalle");
          } else {
            sobranteEnvio = r.envio_id ?? null; sobranteOrigen = (r as { origen?: string | null }).origen ?? null;
          }
        }

        return json({
          ok: true,
          recibido,
          faltantes: faltantesPedidos.length,
          ...(faltanteError ? { faltante_error: faltanteError } : {}),
          ...(sobranteEnvio ? { sobrante_envio_id: sobranteEnvio, sobrante_origen: sobranteOrigen } : {}),
          ...(sobranteError ? { sobrante_error: sobranteError } : {}),
        });
      };

      /* ── El candado de RECIBIR (2026-11-12) ────────────────────────────
       *
       * Despachar lo tenía desde el principio; recibir no. La pregunta al
       * sistema de más abajo («¿sigue esperando entrar?») frena el SEGUNDO
       * clic, pero no dos clics a la vez: dos personas de la sala que aprietan
       * «ya llegó» en el mismo segundo leen las dos «pendiente» y las dos
       * envían la recepción — el producto podía entrar dos veces. El
       * `is: null` de `marcarRecibido` evitaba la segunda ANOTACIÓN, no la
       * segunda carga. Hallado en la auditoría de traslados del 2026-11-12.
       *
       * Mismo diseño que el de despachar: se toma justo antes de la primera
       * llamada al sistema (una validación que falla no deja nada trabado), y
       * caduca a los 3 minutos — más que lo que vive una invocación, así que
       * una que muera a mitad se destraba sola. `meta` sigue siendo la foto SIN
       * candado: toda escritura que parte de ella lo suelta (`marcarRecibido`
       * incluida), y las que deben conservarlo parten de `metaConCandado`. */
      const tomadoAt = new Date();
      const caducoRec = new Date(tomadoAt.getTime() - 3 * 60_000).toISOString();
      const metaConCandado = { ...meta, recibiendo_at: tomadoAt.toISOString(), recibiendo_by: quien.id };
      const { data: tomadaRec, error: errTomadaRec } = await admin
        .from("approval_requests")
        .update({ metadata: metaConCandado })
        .eq("id", sol.id)
        .is("metadata->erp_recibido", null)
        .or(`metadata->>recibiendo_at.is.null,metadata->>recibiendo_at.lt.${caducoRec}`)
        .select("id")
        .maybeSingle();
      // Una escritura caída no es «alguien más lo está recibiendo».
      if (errTomadaRec)
        return json({ ok: false, error: "No se pudo apartar el traslado. Vuelve a intentar." }, 503);
      if (!tomadaRec)
        return json({
          ok: false, codigo: "YA_EN_CURSO",
          error: "Alguien más de tu sucursal está recibiendo este traslado en este momento.",
        }, 409);
      // Salidas SIN recibir: se suelta en vez de esperar a que caduque. Conserva
      // la marca de destrabe si quedó algo pendiente (`conMarca`).
      const soltarCandado = async () => {
        const { error: e } = await admin.from("approval_requests")
          .update({ metadata: conMarca(meta) })
          .eq("id", sol.id)
          .is("metadata->erp_recibido", null);
        if (e) console.error("[aplicar-traslado-inventario] soltar el candado de recibir:", e.message);
      };

      /* ── Lo que puede fallar ANTES de recibir suelta el candado (2026-11-19) ──
       * Abrir la sesión, devolver lotes huérfanos, preguntar el estado y leer
       * la pantalla de recepción no reciben nada. Si una de ellas lanzaba, el
       * `catch` general contestaba 500 con el candado puesto, y el reintento
       * de la MISMA persona seis segundos después recibía «Alguien más de tu
       * sucursal está recibiendo este traslado» durante tres minutos. Pasó el
       * 2026-11-19 en Salud 4 (traslado 66103: 500 a las 15:38:55, 409 a las
       * 15:39:01). */
      const antesDeEnviar = async <T>(paso: () => Promise<T>): Promise<T> => {
        try {
          return await paso();
        } catch (e) {
          await soltarCandado();
          throw e;
        }
      };

      const cookie = await antesDeEnviar(() => sesionEn(erpDestino));

      // Productos que una llamada MUERTA dejó sin control de lote (ver los
      // frenos del destrabe, más abajo): se les devuelve antes que nada. La
      // ficha es una sola para todas las salas, así que cualquier sesión sirve.
      await antesDeEnviar(() => reactivarLotesHuerfanos(admin, cookie));

      /* ── ¿Sigue esperando entrar? ─────────────────────────────────────────
       *
       * Esto se preguntaba mirando la pantalla de recepción, y la pantalla no
       * lo sabe: **sigue mostrando las líneas de un traslado ya recibido**, con
       * las mismas cantidades (medido el 2026-08-17 sobre el 29444 y el 29445).
       * Confiar en eso tenía dos costos, y los dos se pagaron el mismo día:
       *
       *  1. Apretar «ya llegó» por segunda vez volvía a cargar el producto. No
       *     había NADA que lo frenara antes de escribir en el sistema — el
       *     candado de `erp_recibido` es posterior, así que evitaba la segunda
       *     anotación y no la segunda carga.
       *  2. Cuando el sistema recibía el traslado pero contestaba algo que no
       *     se pudo leer como éxito, la solicitud se quedaba «en camino» para
       *     siempre. Medido: el 29444 (Salud 3 → Salud 2) y el 29446 (Bodega →
       *     Salud 3) estaban FINALIZADOS en el sistema y seguían en la lista del
       *     portal, sobre producto ya cargado. Reportado por el usuario así:
       *     «al confirmar uno como llegado se carga, pero no se quita».
       *
       * `desconocido` no frena nada: si no se pudo preguntar, se hace lo de
       * siempre. Una guarda que corta con lo que no sabe deja de recibir por
       * culpa de una consulta secundaria. */
      const antesDeRecibir = await antesDeEnviar(() => estadoDeRecepcion(cookie, idTraslado));
      if (antesDeRecibir === "anulado") {
        await soltarCandado();
        return json({
          ok: false, codigo: "TRASLADO_ANULADO",
          error: `El traslado ${idTraslado} está anulado en el sistema: el producto no entró a tu sucursal. `
               + `Pídelo de nuevo.`,
        }, 409);
      }
      if (antesDeRecibir === "recibido")
        return await marcarRecibido({
          at: new Date().toISOString(), by: quien.id, by_name: quien.name,
          id_traslado: idTraslado,
          // Quién lo recibió no lo dice el sistema, así que no se inventa. Lo
          // que sí se sabe —y es lo que hay que poder leer después— es que la
          // carga NO la hizo esta llamada: acá no se escribió inventario.
          via: "sistema",
          msg: "El sistema ya lo tenía recibido; no se volvió a cargar.",
        });

      const pagina = await antesDeEnviar(() => pedir(cookie, `${RECIBIR}?id_movimiento=${encodeURIComponent(idTraslado)}`,
        undefined, { extra: { Referer: `${BASE}/admin_traslados.php` } }));

      // El servidor pre-rellena la tabla entera: producto, presentación, costo,
      // precio, lo esperado y el vencimiento. Acá no hay nada que elegir, así
      // que esta mitad no tiene la trampa del lote.
      //
      // ⚠️ Lo que sí puede tener es MÁS DE UNA presentación: el `<select>` del
      // 29452 ofrecía «CAJA (1)» y «CAJA X 30 (1)». Se toma la PRIMERA, que es
      // exactamente lo que envía la pantalla del sistema (`$('.sel').val()`
      // sobre un select sin opción marcada). Hacer otra cosa sería recibir
      // distinto de como recibe el sistema; si algún día dos opciones traen
      // factores distintos, este es el lugar.
      const filas = [...pagina.matchAll(/<tr>[\s\S]*?<\/tr>/g)]
        .map((m) => m[0])
        .filter((tr) => /class="id_p"/.test(tr));
      // Con líneas o sin ellas, acá ya se sabe que el traslado está esperando
      // entrar —se preguntó más arriba—, así que quedarse sin filas es que la
      // pantalla no se pudo leer, no que el traslado ya no esté.
      if (filas.length === 0) {
        await soltarCandado();
        return json({
          ok: false, codigo: "TRASLADO_SIN_LINEAS",
          error: `El traslado ${idTraslado} no muestra productos para recibir.`,
        }, 409);
      }

      /* ── Lo que esta recepción le cambie a las fichas, para devolverlo ──
       * Ver `_shared/erp-destrabe.ts`. Antes de tocar una ficha se anota en
       * `metadata.destrabe`; al terminar se devuelve todo y se borra; si la
       * llamada muere en el medio, `reactivarLotesHuerfanos` lo devuelve. */
      const destrabe = destrabeVacio();
      const nombres = new Map<number, string>();
      const hayTiempoParaDestrabar = () => Date.now() - arranque < PRESUPUESTO - MARGEN_DESTRABE_MS;
      const anotarMarca = async () => !(await admin.from("approval_requests")
        .update({ metadata: { ...metaConCandado, destrabe: { ...destrabe, at: new Date().toISOString() } } })
        .eq("id", sol.id)).error;
      // Con esto puesto no se envía nada: se va al camino del fallo, que
      // devuelve las fichas antes de contestar.
      let noEnviar: string | null = null;

      /* ── La presentación con que salió ya no está a la vista (2026-11-05) ──
       * NOR CLAMIDA salió en caja de 30 y después le ocultaron esa
       * presentación: la pantalla pinta el `<select>` VACÍO y el renglón no se
       * puede recibir ni a mano. Y acá era peor que en pedidos: con un traslado
       * de VARIOS productos ese renglón se SALTABA en silencio, se recibía el
       * resto y la solicitud quedaba recibida completa. Ahora se muestra la
       * presentación, se relee la pantalla, se recibe y se vuelve a ocultar. */
      let filasR = filas;
      const sinPres = filasSinPresentacion(filas);
      if (sinPres.length) {
        for (const s of sinPres) nombres.set(s.prod, s.nombre);
        if (!hayTiempoParaDestrabar()) {
          noEnviar = "Una presentación del traslado está oculta en los datos del producto y no quedaba tiempo para destrabarla. Vuelve a intentarlo.";
        } else {
          const r = await presentacionesParaMostrar(cookie, sinPres)
            .catch((e) => ({ ok: false as const, motivo: `No se pudieron leer los datos del producto: ${(e as Error).message}` }));
          if (!r.ok) noEnviar = r.motivo;
          else {
            destrabe.pres = r.pres;
            if (!(await anotarMarca())) {
              destrabe.pres = [];
              noEnviar = "No se pudo anotar el destrabe de la presentación. Vuelve a intentarlo.";
            } else {
              try {
                for (const p of r.pres) await mostrarPresentacion(cookie, p.prod, p.pres, true);
                const pagina2 = await pedir(cookie, `${RECIBIR}?id_movimiento=${encodeURIComponent(idTraslado)}`,
                  undefined, { extra: { Referer: `${BASE}/admin_traslados.php` } });
                filasR = [...pagina2.matchAll(/<tr>[\s\S]*?<\/tr>/g)].map((m) => m[0])
                  .filter((tr) => /class="id_p"/.test(tr));
              } catch (e) {
                noEnviar = `No se pudo mostrar la presentación oculta: ${(e as Error).message}`;
              }
            }
          }
        }
      }

      const partes: string[] = [];
      // Renglones que siguen sin presentación: con uno solo NO se envía —
      // mandar el resto sería recibir de menos sin que nadie lo diga.
      let sinPresentacion = 0;
      // Los renglones que llegan SIN lote, por producto: son los candidatos a
      // la trampa del control de lote activado después del despacho (abajo).
      const sinLote = new Map<number, string>();
      let total = 0;
      let unidades = 0;
      for (const tr of filasR) {
        const idProd = tr.match(/class="id_p">\s*([\d]+)/)?.[1] ?? "";
        const idPres = tr.match(/<select[^>]*class=['"]sel['"][^>]*>\s*<option[^>]*value=['"](\d+)['"]/)?.[1] ?? "";
        const compra = tr.match(/class=['"][^'"]*precio_compra[^'"]*['"][^>]*value=['"]\s*([\d.]+)/)?.[1] ?? "0";
        const venta  = tr.match(/class=['"][^'"]*precio_venta[^'"]*['"][^>]*value=['"]\s*([\d.]+)/)?.[1] ?? "0";
        const unidad = tr.match(/class=['"]unidad['"][^>]*value=['"](\d+)/)?.[1] ?? "1";
        const esp    = tr.match(/class=['"][^'"]*\besp\b[^'"]*['"][^>]*value=['"]\s*([\d.]+)/)?.[1] ?? "0";
        const vence  = tr.match(/class=['"][^'"]*\bvence\b[^'"]*['"][^>]*value=['"]([^'"]*)['"]/)?.[1] ?? "";
        if (idProd && !idPres) sinPresentacion++;
        if (!idProd || !idPres) continue;
        // ⚠️ El octavo campo de `datos` acá NO es el lote: es lo ESPERADO. El
        // encabezado de la tabla lo dice —Esperado · Recibido · Lote · Vence— y
        // `cant` es lo RECIBIDO. Mismo lugar del string que en el envío, donde
        // el octavo es el id del lote, y significado distinto.
        //
        // Se recibe COMPLETO lo que se despachó: recibir de menos es declarar un
        // faltante, y eso necesita a alguien mirando la caja, no una función.
        partes.push([idProd, compra, venta, esp, unidad, vence, idPres, esp].join("|"));
        // La 9.ª celda es «Lote» (encabezado: … Esperado · Recibido · Lote · Vence).
        const celdas = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
        const lote = (celdas[8] ?? "").replace(/<[^>]+>/g, "").trim();
        if (!lote) sinLote.set(Number(idProd), (celdas[1] ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
        total += Number(compra) * Number(esp);
        unidades += Number(esp);
      }
      if (!noEnviar && sinPresentacion > 0)
        noEnviar = `${sinPresentacion} producto(s) del traslado no tienen presentación en sus datos; no se recibe a medias.`;
      if (!noEnviar && partes.length === 0) noEnviar = `No se pudo leer ni un producto del traslado ${idTraslado}.`;

      // Nombra a las DOS personas que el sistema no guarda —quien despachó y
      // quien recibe—, cada una con su sala. Misma gramática que el pedido y la
      // devolución (ver `erp-traslado.ts`): lo que el sistema ya muestra no se
      // repite acá, pero la sala de la PERSONA no la muestra en ningún lado —el
      // listado trae origen y destino del movimiento, que no es lo mismo: una
      // supervisión puede despachar desde una sala que no es la suya.
      //
      // La del despachador se guardó al enviar. Si es una solicitud vieja no
      // está, y entonces el nombre va solo: un paréntesis equivocado es peor que
      // ninguno.
      const despacho = conSala(
        { name: String(meta.erp_traslado?.by_name ?? "-") },
        meta.erp_traslado?.by_sala ?? null,
      );
      const { concepto } = armarConcepto(
        `REC ${conSala({ ...emp, name: quien.name }, codigoDeBranch(emp?.branch_id))} ENV ${despacho}`,
      );

      const enviarRecepcion = async () => leerRespuesta(await pedir(cookie, RECIBIR, new URLSearchParams({
        process: "insert",
        datos: partes.join("#") + "#",
        cuantos: String(partes.length),
        total: total.toFixed(4),
        fecha: hoySV(),
        concepto,
        destino: String(ubicDestino),
        id_traslado: idTraslado,
      }), { extra: { Referer: RECIBIR } }));
      let resp = noEnviar ? { ok: false, msg: noEnviar } : await enviarRecepcion();

      /* ── El control de lote se activó DESPUÉS de despachar (2026-11-05) ────
       *
       * Desde el 05-nov los medicamentos llevan lote («regulado» en la ficha).
       * Un traslado despachado antes de que a su producto se le activara salió
       * SIN lote, y la recepción de un producto regulado sin lote no entra: el
       * traslado 60970 de Salud 4 lo intentó doce veces. El renglón no se puede
       * corregir desde acá —el lote lo toma el sistema de lo despachado, no de
       * lo que se le manda—, así que se hace lo mismo que haría una persona:
       * se le QUITA el control de lote a esos productos, se recibe, y se le
       * VUELVE a activar. Cada cambio se verifica releyendo la ficha.
       *
       * Sólo se intenta si la recepción falló, no quedó recibida igual, y hay
       * renglones sin lote cuyo producto HOY es regulado. Si no, el fallo es
       * otro y se devuelve tal cual. La reactivación va en `finally`: un
       * producto que se queda sin control de lote es el peor resultado, y si
       * pasa se anota y se dice en la respuesta. */
      /* Lo que se va a quitar se anota ANTES de quitarlo, y la devolución va
       * abajo junto con la de las presentaciones (`deshacerDestrabe`): el
       * 2026-11-05 una corrida de pedidos murió entre quitar y volver a
       * activar, y el `finally` de entonces nunca corrió — AMBROXOL quedó sin
       * lote. Sin tiempo para terminar, no se empieza. */
      if (!noEnviar && !resp.ok && sinLote.size > 0 && !hayTiempoParaDestrabar()) {
        resp = { ...resp, msg: `${resp.msg || "No se proporcionó un lote"} (vuelve a intentarlo: no quedaba tiempo para destrabar el lote)` };
      }
      if (!noEnviar && !resp.ok && sinLote.size > 0 && hayTiempoParaDestrabar()
          && await estadoDeRecepcion(cookie, idTraslado) !== "recibido") {
        const regulados: number[] = [];
        for (const id of sinLote.keys()) {
          try { if ((await leerFichaDe(cookie, id)).regulado) regulados.push(id); }
          catch { /* sin ficha legible no se toca */ }
        }
        if (regulados.length) {
          for (const id of regulados) nombres.set(id, sinLote.get(id) ?? String(id));
          destrabe.lote = regulados;
          // Sin la marca escrita no se quita nada: es la única red si la
          // llamada muere entre quitar y volver a activar.
          if (!(await anotarMarca())) {
            destrabe.lote = [];
            resp = { ...resp, ok: false, msg: "No se pudo anotar el destrabe del lote; vuelve a intentarlo." };
          } else {
            try {
              for (const id of regulados) await cambiarRegulado(cookie, id, false);
              resp = await enviarRecepcion();
            } catch (e) {
              resp = { ok: false, msg: `No se pudo destrabar el control de lote: ${(e as Error).message}` };
            }
          }
        }
      }

      // Se devuelven las fichas: control de lote activado y presentaciones
      // ocultas otra vez. Lo que no se pueda queda en `metadata.destrabe` para
      // el barrido; si todo volvió, la marca se borra.
      let pendiente = destrabeVacio();
      if (hayDestrabe(destrabe)) {
        const r = await deshacerDestrabe(cookie, destrabe);
        pendiente = r.pendiente;
        if (r.errores.length)
          console.error(`[aplicar-traslado-inventario] ${idTraslado}: ficha sin devolver: ${r.errores.join("; ")}`);
        destrabePendiente = hayDestrabe(pendiente) ? pendiente : null;
      }
      // Misma forma que antes para quien la lea (`{ id, nombre, reactivado }`).
      const loteDestrabado = destrabe.lote.map((id) => ({
        id, nombre: nombres.get(id) ?? String(id), reactivado: !pendiente.lote.includes(id),
      }));
      const presentacionDestrabada = destrabe.pres.map((p) => ({
        id: p.prod, nombre: nombres.get(p.prod) ?? String(p.prod), presentacion: p.pres,
        oculta_de_nuevo: !pendiente.pres.some((x) => x.prod === p.prod && x.pres === p.pres),
      }));
      const detalleDestrabe = {
        ...(loteDestrabado.length ? { lote_destrabado: loteDestrabado } : {}),
        ...(presentacionDestrabada.length ? { presentacion_destrabada: presentacionDestrabada } : {}),
      };
      // Para la salida SIN recibir: suelta el candado; la marca de destrabe
      // queda sólo si hay algo pendiente (`conMarca`).
      const cerrarMarcaSinRecibir = soltarCandado;
      /* ── Un «no» del sistema no siempre significa que no entró ────────────
       *
       * Es la otra mitad de lo mismo: el 2026-08-17 hubo DIEZ respuestas 502 de
       * esta función, y dos de esos traslados terminaron FINALIZADOS igual. O
       * sea que el producto entró y la respuesta no se pudo leer como éxito —y
       * como acá se cortaba con un error, la solicitud se quedaba «en camino»
       * sobre producto ya cargado, y quien apretaba lo volvía a intentar.
       *
       * Así que antes de dar el fallo por bueno se le vuelve a preguntar al
       * listado, que es quien sabe. Si el traslado ya salió de la cola de
       * entrada, entró: se anota y se saca de la lista. El mensaje del sistema
       * se guarda igual — es la única pista de por qué contestó lo que
       * contestó. */
      if (!resp.ok) {
        if (await estadoDeRecepcion(cookie, idTraslado) === "recibido")
          return await marcarRecibido({
            at: new Date().toISOString(), by: quien.id, by_name: quien.name,
            id_traslado: idTraslado, concepto,
            lineas: partes.length, unidades, total: Number(total.toFixed(4)),
            via: "sistema",
            msg: `El sistema contestó un fallo y sin embargo lo recibió: ${resp.msg || "sin detalle"}`,
            ...detalleDestrabe,
          });
        await cerrarMarcaSinRecibir();
        return json({
          ok: false, error: noEnviar ?? `El sistema no aceptó la recepción: ${resp.msg || "sin detalle"}`,
          ...detalleDestrabe,
        }, noEnviar ? 409 : 502);
      }

      return await marcarRecibido({
        at: new Date().toISOString(), by: quien.id, by_name: quien.name,
        id_traslado: idTraslado, concepto,
        lineas: partes.length, unidades, total: Number(total.toFixed(4)),
        msg: resp.msg,
        ...detalleDestrabe,
      });
    }

    // ══════════════════════════════════════════════════════════════════════
    // PASO 1 · ENVIAR (en origen)
    // ══════════════════════════════════════════════════════════════════════
    if (sol.status !== "PENDING")
      return json({ ok: false, error: `La solicitud ya está ${sol.status}.` }, 409);
    if (lineas.length === 0)
      return json({ ok: false, error: "La solicitud no pide ni un producto." }, 422);

    // ── Qué sale de lo que se pidió ──────────────────────────────────────
    // `lineas` es lo que la solicitud PIDE y no se toca de acá al final;
    // `envio` es lo que se despacha, que puede ser menos. Son dos cosas
    // distintas y por eso son dos variables: confundirlas es exactamente cómo
    // se pierde el rastro de lo que faltó.
    const { aceptadas, error: errRecorte } = elegirLineasAceptadas(
      lineas, lineas_aceptadas,
      "No quedó ningún producto para despachar. Si no sale nada, rechaza la solicitud.",
    );
    if (errRecorte) return json({ ok: false, codigo: "NADA_QUE_ENVIAR", error: errRecorte }, 422);

    const envio: Linea[] = aceptadas.map((a) => ({ ...lineas[a.i], cantidad: a.cantidad }));
    const { ajustados, fuera, parcial: esParcial } = loQueNoEntro(lineas, aceptadas);

    // El motivo es obligatorio cuando no sale todo: es lo único que le va a
    // explicar a quien pidió por qué le llegan 2 de 3. Misma regla que el
    // rechazo —«quien rechaza tiene que decir por qué»— y misma que la
    // aprobación parcial de carga y descarte.
    const motivoParcial = String(approver_note ?? "").trim();
    if (esParcial && !motivoParcial)
      return json({
        ok: false, codigo: "FALTA_MOTIVO",
        error: "Si no sale todo lo que se pidió, hay que decir por qué.",
      }, 422);

    if (!ubicOrigen)
      return json({
        ok: false,
        error: origenVencidos
          // La solicitud pide del área de vencidos y esa sala no tiene una. El
          // trigger ya lo corta al crearla; esto cubre las que nacieron antes o
          // por otro camino, y dice CUÁL de las dos cosas falta.
          ? `La sucursal de origen (${erpOrigen}) no tiene área de vencidos.`
          : `No se conoce la ubicación de la sucursal de origen (${erpOrigen}).`,
      }, 422);

    // ── Quién puede despachar: lo mismo que decide el RLS ─────────────────
    // Se repite acá porque esta función usa la llave de servicio y el RLS no la
    // frena. Si las dos reglas se separan, una deja pasar lo que la otra niega.
    //
    // Lo confirma LA SALA que tiene el producto, no una persona de esa sala.
    // Hasta el 2026-08-17 exigía jefatura, y eso lo trababa: en toda la empresa
    // hay 7 JEFE y 2 SUBJEFE para 8 salas, así que cada traslado quedaba
    // colgado de que una persona concreta abriera el portal. Medido en Salud 5:
    // 5 personas activas, las 5 con `traslados.can_approve` (cobrado más
    // arriba) y UNA sola con cargo de jefatura. Reportado por el usuario.
    const esDeLaSalaDeOrigen = emp?.branch_id === origenBranch;

    /* ── Y la sala de RESPALDO, mientras la de origen está CERRADA ────────
     *
     * Bodega trabaja de 8 a 5 y no abre el domingo, así que un traslado que
     * sale de ahí un sábado por la tarde no tenía a nadie que lo confirmara.
     * Salud 3 está en el mismo predio —cuatro metros, la misma dirección— y
     * hasta hoy resolvía eso por fuera del portal, con un usuario compartido.
     *
     * Quién cubre a quién y desde qué hora NO se decide acá: lo contesta
     * `salas_que_cubre_ahora`, la MISMA función que usa la policy. Separadas,
     * la pantalla ofrecería el botón y el despacho lo rebotaría con 403.
     *
     * El error del RPC se propaga a propósito: si no se pudo preguntar, no se
     * puede afirmar que esta persona tenga permiso. */
    let cubreAlOrigen = false;
    if (!esDeLaSalaDeOrigen && emp?.branch_id != null) {
      const { data: cubiertas, error: cubreErr } = await admin
        .rpc("salas_que_cubre_ahora", { p_branch_id: emp.branch_id });
      if (cubreErr) throw cubreErr;
      cubreAlOrigen = Array.isArray(cubiertas) && cubiertas.includes(origenBranch);
    }

    /* `destinatarios` salió de esta guarda el 2026-08-21, junto con la policy.
     *
     * Era la lista que la cascada de avisos dejó grabada al CREAR la solicitud,
     * y daba permiso para siempre: quien estuviera ahí podía despachar meses
     * después y en cualquier horario. Para la sala de respaldo eso significaba
     * poder resolver un traslado de Bodega a las 10 de la mañana, con Bodega
     * abierta y su propia gente adentro — que es justo lo que el respaldo NO
     * es. La lista sirve para avisar; no para autorizar.
     *
     * Los tres criterios que quedan son los mismos tres de la policy, escritos
     * en el mismo orden: alcance sobre todas, ser la sala de origen, o cubrirla
     * AHORA. El `sol.status !== 'PENDING'` de más arriba es la cuarta
     * condición, la que impide volver sobre lo ya resuelto.
     *
     * Que las dos coincidan importa: separadas, la pantalla ofrecería un botón
     * que el servidor rebota con 403, o peor, el servidor dejaría pasar lo que
     * la pantalla ya no muestra. */
    if (!alcanceTodo && !esDeLaSalaDeOrigen && !cubreAlOrigen)
      return json({
        ok: false,
        error: "Este traslado lo confirma la sucursal que tiene el producto.",
      }, 403);

    const { data: solicitante, error: solicitanteErr } = await admin
      .from("employees").select("name, first_names, last_names, branch_id")
      .eq("id", sol.employee_id).maybeSingle();
    if (solicitanteErr) throw solicitanteErr;

    // Las dos personas del acuerdo, cada una con su sala: quien pidió el
    // producto y quien lo soltó. Este traslado no nace de un pedido, así que no
    // tiene clave donde meter la sala —a diferencia del pedido y la devolución,
    // que la llevan en `P102-S5-…`—, y acá son DOS salas distintas: la que pide
    // y la que suelta. Va junto al nombre porque es lo que identifica a la
    // persona: hay nombres repetidos entre salas y la columna «usuario» del
    // listado es siempre la misma cuenta del portal.
    //
    // La sala es la de la PERSONA y no la del movimiento: con alcance de
    // supervisión se puede despachar desde una sala ajena, y entonces el origen
    // del listado no dice quién lo hizo.
    const codigoDespacha = codigoDeBranch(emp?.branch_id);

    // Y de qué ÁREA salió, cuando no es la de siempre. El listado del sistema
    // muestra origen y destino como SUCURSALES, así que dos traslados de Bodega
    // se ven idénticos aunque uno haya salido del estante de próximos a vencer.
    // Son 14 caracteres sobre los 200 del concepto y es el único sitio donde
    // ese dato queda del lado del sistema de origen.
    const { concepto, recortado: conceptoRecortado, completo: conceptoCompleto } = armarConcepto(
      // Quien pide va con la sala que PIDIÓ (`meta.branch_id`, la que recibe),
      // no con la de su ficha: un auxiliar de Bodega cubriendo Salud 4 salía
      // «(BO)» en un traslado a Salud 4 (2026-12-02, traslado 72127).
      `PIDE ${conSala(solicitante, codigoDeBranch(meta.branch_id ?? solicitante?.branch_id))}`
      + ` ENV ${conSala({ ...emp, name: quien.name }, codigoDespacha)}`
      + (origenVencidos ? ' AREA VENCIDOS' : ''),
    );

    // ── Una sesión propia, en la sala de ORIGEN ───────────────────────────
    const cookie = await sesionEn(erpOrigen);

    // ── El vale, leído de la página ──────────────────────────────────────
    const html = await pedir(cookie, TRASLADO, undefined, { extra: { Referer: `${BASE}/dashboard.php` } });
    const vale = html.match(/numero_vale["'][^>]*value=["']([^"']+)["']/)?.[1] ?? "";
    if (!vale)
      return json({
        ok: false, codigo: "SIN_VALE",
        error: "El sistema no entregó el número de vale del traslado.",
      }, 502);

    // ── Cada línea se confirma contra el sistema antes de armar el envío ──
    const partes: string[] = [];
    const detalle: Record<string, unknown>[] = [];
    // Lo que no frena el envío pero hay que poder leer después: un lote que la
    // solicitud reservó y ya no está, o uno que se despachó en su lugar.
    const avisosTraslado: string[] = [];
    // Los renglones que salen de un producto con existencia apartada en el área
    // de vencidos que el sistema no puede distinguir de la del estante. Después
    // de escribir el traslado se relee esa área y se comprueba que no bajó —ver
    // `avisoDelAreaDeVencidos`—. Es lo único para lo que sirve hoy
    // `apartadoQueEstorba`: desde el 2026-08-26 ya no acota el despacho.
    const enRiesgo: RenglonEnRiesgo[] = [];
    let total = 0;
    let unidades = 0;
    let cortadoEn = -1;

    // Sin lotes la casilla de la pantalla suma la ubicación de vencidos, así que
    // el tope sale del reporte de ESTA ubicación — que acá puede ser justamente
    // la de vencidos, porque desde el 2026-08-19 se puede pedir de ahí. Se lee
    // UNA vez por solicitud y no por renglón: son 4 s, y adentro del bucle un
    // traslado de cinco productos pagaría veinte. Ver `existenciasDeUbicacion`.
    const lecturaOrigen = await leerUbicacion(cookie, erpOrigen, ubicOrigen);
    const enUbicacion = lecturaOrigen?.unidades ?? null;

    // Y el área de vencidos, para saber qué filas de ahí no se pueden
    // distinguir de las del estante — ver `apartadoQueEstorba`. Sólo cuando el
    // origen es el ESTANTE: si ya se está pidiendo del área de vencidos, esa
    // mercadería es justamente la que se quiere y no hay nada que frenar.
    const ubicVencidos = origenVencidos ? 0 : ubicacionDe(porSucursal.get(erpOrigen), true);
    const lecturaVencidos = ubicVencidos
      ? await leerUbicacion(cookie, erpOrigen, ubicVencidos)
      : null;

    // Cuánto tardó cada renglón contra el sistema de origen. No es diagnóstico
    // de sobra: es de dónde va a salir el TOPE de productos por solicitud.
    // Hasta hoy toda solicitud tuvo un renglón, así que el costo marginal del
    // segundo no se puede deducir de ninguna medición vieja — se anota acá y el
    // número se elige con datos en vez de inventarlo.
    const msPorRenglon: number[] = [];

    // ── Lo que sale de existencia SIN lote asignado (2026-11-05) ─────────────
    // En un regulado, lo que el reparto toma de «GENERICO» no sale como
    // GENERICO: quien despacha escribe el lote y el vencimiento que trae la
    // caja, y antes del traslado se le asigna ese lote a ESAS unidades —carga
    // con el lote, descargo de GENERICO, nada más—. Ver `_shared/erp-asignar-lote.ts`.
    //
    // `meta.lotes_asignados` guarda lo que ya se asignó, por posición, ANTES de
    // escribir el traslado: si el traslado falla y se reintenta, esas unidades
    // ya tienen su lote y volver a asignarlas convertiría otras que no son.
    const posDe = aceptadas.map((a) => a.i);
    const loteEscrito = new Map<number, { lote: string; vence: string }>();
    const lotesVarios = new Map<number, { lote: string; vence: string; unidades: number }[]>();
    for (const x of Array.isArray(lotes_de_generico) ? lotes_de_generico : []) {
      const pos = Number(x?.posicion);
      if (!Number.isInteger(pos) || !lineas[pos]) continue;
      const v = validarLoteEscrito(x?.lote, x?.vence);
      if (!v.ok)
        return json({
          ok: false, codigo: "LOTE_INVALIDO", posicion: pos,
          error: `${lineas[pos].descripcion ?? lineas[pos].erp_product_id}: ${v.error}`,
        }, 422);
      let choca: string | null;
      try {
        choca = await fechaRegistradaQueChoca(admin, Number(lineas[pos].erp_product_id), v.lote, v.vence);
      } catch (e) {
        return json({ ok: false, codigo: "LOTE_SIN_REVISAR", posicion: pos, error: String((e as Error).message) }, 503);
      }
      if (choca)
        return json({
          ok: false, codigo: "LOTE_OTRA_FECHA", posicion: pos,
          error: `${lineas[pos].descripcion ?? lineas[pos].erp_product_id}: el lote ${v.lote} ya está `
            + `registrado con vencimiento ${choca}. Revisa la caja.`,
        }, 422);
      // Con `unidades`: la caja viene de VARIOS lotes (2026-11-16, pedido del
      // usuario con un DRAMANYL X 100 CAP que no tenía una caja de un lote).
      // Cada lote dice cuántas unidades base trae; el renglón sale entonces en
      // la presentación de 1, un renglón por lote (ver `lotesVarios` abajo).
      if (x?.unidades != null) {
        const u = Number(x.unidades);
        if (!Number.isInteger(u) || u <= 0)
          return json({
            ok: false, codigo: "LOTE_INVALIDO", posicion: pos,
            error: `${lineas[pos].descripcion ?? lineas[pos].erp_product_id}: indica cuántas unidades trae el lote ${v.lote}.`,
          }, 422);
        const lista = lotesVarios.get(pos) ?? [];
        if (lista.some((e) => e.lote === v.lote))
          return json({
            ok: false, codigo: "LOTE_REPETIDO", posicion: pos,
            error: `${lineas[pos].descripcion ?? lineas[pos].erp_product_id}: el lote ${v.lote} está escrito dos veces.`,
          }, 422);
        lista.push({ lote: v.lote, vence: v.vence, unidades: u });
        lotesVarios.set(pos, lista);
        continue;
      }
      loteEscrito.set(pos, { lote: v.lote, vence: v.vence });
    }
    // ── El vencimiento de la caja de un perecedero sin lote (2026-11-13) ──
    const venceEscritoPos = new Map<number, string>();
    for (const x of Array.isArray(vences_de_caja) ? vences_de_caja : []) {
      const pos = Number(x?.posicion);
      const v = String(x?.vence ?? "").slice(0, 10);
      if (Number.isInteger(pos) && lineas[pos] && /^\d{4}-\d{2}-\d{2}$/.test(v)) venceEscritoPos.set(pos, v);
    }
    let perecederos: Set<number>;
    try {
      perecederos = await perecederosSinLote(admin, lineas.map((x) => Number(x.erp_product_id)));
    } catch (e) {
      return json({ ok: false, error: String((e as Error).message) }, 503);
    }
    const faltaVence: { posicion: number; producto: string; unidades: number }[] = [];

    // ── El lote que se manda EN LUGAR del pedido (2026-11-05) ─────────────
    // Hasta hoy, si el lote que reservó la solicitud ya no estaba, el reparto
    // completaba con el que vence primero y lo decía en un aviso: salía OTRO
    // lote sin que nadie lo eligiera. Ahora eso frena (`LOTE_PEDIDO_NO_ESTA`)
    // y quien despacha elige cuál manda; el elegido tiene que cubrir el
    // renglón entero, para que no se complete con otro por la espalda.
    const loteElegido = new Map<number, { lote: string; vence: string }>();
    for (const x of Array.isArray(lotes_elegidos) ? lotes_elegidos : []) {
      const pos = Number(x?.posicion);
      const lote = String(x?.lote ?? "").trim().toUpperCase();
      if (!Number.isInteger(pos) || !lineas[pos] || !lote || lote.length > 40) continue;
      loteElegido.set(pos, { lote, vence: String(x?.vence ?? "").slice(0, 10) });
    }
    // ── Vencimiento más corto que el pedido = lo decide quien pidió ────────
    // (2026-11-05, usuario): si el lote que sale vence ANTES que el pedido y
    // dentro de 6 meses, no se despacha: se le propone a la sala que pidió
    // (`traslado_proponer_lote`), que acepta o no; a la hora se le recuerda y
    // a las 3 horas se acepta solo (cron `traslados-propuestas-al-dia`).
    const seisMeses = (() => {
      const d = new Date(Date.now() - 6 * 3600_000);
      d.setUTCMonth(d.getUTCMonth() + 6);
      return d.toISOString().slice(0, 10);
    })();
    const cortos: {
      posicion: number; producto: string; lote: string; vence: string; sin_asignar: boolean;
      pedido: { lote: string; vence: string }[];
    }[] = [];
    // ── Una caja que ningún lote completa sale en unidades (2026-11-05) ────
    // Pedido del usuario: piden 1 caja (×4) y hay 3 blísteres de un lote y 1
    // de otro. Ningún lote arma la caja, pero las unidades sí alcanzan: en vez
    // de frenar, se ofrece mandarla en la presentación base, un renglón por
    // lote, y quien despacha lo CONFIRMA (`en_unidades` trae las posiciones).
    const enUnidadesOk = new Set<number>(
      (Array.isArray(en_unidades) ? en_unidades : []).map((x: unknown) => Number(x)).filter(Number.isFinite));
    const cajaEnUnidades: {
      posicion: number; producto: string; presentacion: string; paquetes: number; unidades: number;
      base: string; reparto: { lote: string; vence: string; unidades: number }[];
    }[] = [];
    const loteNoEsta: {
      posicion: number; producto: string; presentacion: string; paquetes: number;
      pedidos: string[]; disponibles: { lote: string; vence: string; paquetes: number }[];
    }[] = [];
    const yaAsignados: Record<string, { lote: string; vence: string; paquetes: number; id_lote_erp: string }> =
      { ...(meta.lotes_asignados ?? {}) };
    const faltaLote: { posicion: number; producto: string; presentacion: string; paquetes: number; unidades: number }[] = [];
    type PorAsignar = {
      pos: number; l: Linea; nombre: string; f: ReturnType<typeof leerFila>;
      elegida: string; costo: string; precio: string; unidad: string;
      paquetes: number; lote: string; vence: string;
      resto: { cantidad: number; idLote: string; lote: string | null }[];
      /** Dónde se anota en `meta.lotes_asignados`: la posición, o `pos#k` para
       *  cada lote de una caja de varios lotes. */
      clave: string;
      /** Varios lotes del mismo renglón comparten `resto`: se anota al último. */
      anotar: boolean;
    };
    const porAsignar: PorAsignar[] = [];

    // El vence del lote que se le asigna a lo que salía de GENERICO: ese lote
    // nace en el despacho y no está en la fila leída (`f.lotes`).
    const venceAsignado = new Map<string, string>();
    for (const v of Object.values(yaAsignados)) {
      if (v?.id_lote_erp) venceAsignado.set(String(v.id_lote_erp), String(v.vence ?? "").slice(0, 10));
    }

    // Cada renglón del envío, con su detalle. Aparte del bucle porque lo que
    // sale de GENERICO se anota DESPUÉS de asignarle el lote.
    const anotarRenglones = (
      l: Linea, f: ReturnType<typeof leerFila>, elegida: string, costo: string, precio: string, unidad: string,
      renglones: { cantidad: number; idLote: string; lote: string | null }[],
      // El vence que viaja en el renglón: el de la existencia, salvo un
      // perecedero sin lote que lleva el de la caja (2026-11-13).
      vence: string = f.vence || "",
    ) => {
      for (const r of renglones) {
        partes.push([
          l.erp_product_id, costo, precio, r.cantidad, unidad, vence, elegida, r.idLote,
        ].join("|"));

        total    += Number(costo || 0) * r.cantidad;
        unidades += r.cantidad;
        detalle.push({
          erp_product_id: l.erp_product_id, descripcion: l.descripcion,
          presentacion: `${l.presentacion_tipo} (${l.factor})`,
          id_presentacion_erp: elegida,
          cantidad: r.cantidad, unidad, costo, precio,
          existencia_previa: f.existencia,
          regulado: f.regulado,
          id_lote_erp: r.idLote !== "0" ? r.idLote : null,
          numero_lote: r.lote,
          // El vence del lote que SALIÓ (2026-11-06): el ticket de la bolsa lo
          // imprime, y el lote que sale puede no ser el pedido.
          vence: r.idLote !== "0"
            ? (String(f.lotes.find((x) => x.id === r.idLote)?.vence ?? venceAsignado.get(r.idLote) ?? "").slice(0, 10) || null)
            : null,
        });
      }
    };

    // La presentación de 1 unidad del producto: para la caja que ningún lote
    // completa y para la que viene de varios lotes.
    const presentacionBase = async (f: ReturnType<typeof leerFila>) => {
      for (const c of f.presentaciones) {
        try {
          const jp = JSON.parse(await pedir(cookie, TRASLADO, new URLSearchParams({
            process: "getpresentacion", id_presentacion: c.id,
          }), { extra: { Referer: TRASLADO } }));
          if (Number(jp?.unidad) === 1) return { id: c.id, tipo: c.tipo, costo: String(jp.costo), precio: String(jp.precio) };
        } catch { /* la siguiente */ }
      }
      return null;
    };

    // Un lote bloqueado no se traslada, salvo de vuelta a Bodega (retiro o
    // vencido). Si no se pueden leer, no se despacha (`_shared/lotesBloqueados.ts`).
    const bloqueados = porSucursal.get(erpDestino)?.es_bodega ? null : await leerLotesBloqueados(admin);

    for (let i = 0; i < envio.length; i++) {
      if (Date.now() - arranque > PRESUPUESTO) { cortadoEn = i; break; }
      const arranqueRenglon = Date.now();
      let l = envio[i];
      const nombre = l.descripcion ?? String(l.erp_product_id);

      const filaHtml = await pedir(cookie, TRASLADO, new URLSearchParams({
        process: "traerdatos", page: "1",
        producto_buscar: String(l.erp_product_id),
        origen: String(ubicOrigen), sortBy: "asc", records: "50",
      }), { extra: { Referer: TRASLADO } });
      const f = leerFila(filaHtml);
      // Lo sin lote asignado partido en varios renglones cuenta junto: se le
      // asigna el lote de la caja antes de salir (ver `juntarSinLote`).
      if (f.regulado) f.lotes = juntarSinLote(f.lotes);
      let bloqueadosAqui: string[] = [];
      if (f.regulado) {
        const q = quitarBloqueados(f.lotes, Number(l.erp_product_id), bloqueados);
        f.lotes = q.lotes; bloqueadosAqui = q.quitados;
      }

      if (!f.encontrado)
        return json({
          ok: false, codigo: "SIN_EXISTENCIA",
          error: `${nombre} no tiene existencia en la sucursal de origen.`,
        }, 409);

      // ── La presentación, en dos tiempos ──────────────────────────────────
      // Esta pantalla rotula sus opciones solo con el tipo, así que puede haber
      // varias «UNIDAD» y la etiqueta no las distingue. Se filtra por tipo y se
      // le pregunta al sistema el factor de cada candidata: la buena es la que
      // trae el factor que se aprobó. Elegir la primera movería una cantidad
      // distinta de la pedida sin que nada proteste.
      const tipoBuscado = norm(l.presentacion_tipo);
      let candidatas = f.presentaciones.filter((p) => p.tipo === tipoBuscado);
      // El nombre ya no existe pero puede que sólo la hayan RENOMBRADO
      // (2026-11-24: OFTIGEL pasó de GOTAS ×1 a UNIDAD ×1 entre pedirlo y
      // despacharlo, y la solicitud quedó trabada). Lo que mueve la cantidad es
      // el factor, no el rótulo: se prueban todas y sólo sirve la que trae el
      // MISMO factor. Si ninguna, frena igual que antes.
      const renombrada = candidatas.length === 0;
      if (renombrada) candidatas = f.presentaciones;

      let elegida = "";
      let costo = "0", precio = "0", unidad = "0";
      for (const c of candidatas) {
        const p = await pedir(cookie, TRASLADO, new URLSearchParams({
          process: "getpresentacion", id_presentacion: c.id,
        }), { extra: { Referer: TRASLADO } });
        try {
          const jp = JSON.parse(p);
          if (Number(jp?.unidad) === Number(l.factor)) {
            elegida = c.id;
            costo = String(jp.costo); precio = String(jp.precio); unidad = String(jp.unidad);
            break;
          }
        } catch { /* la siguiente candidata */ }
      }
      if (!elegida && renombrada)
        return json({
          ok: false, codigo: "PRESENTACION_NO_EXISTE",
          error: `${nombre} ya no tiene la presentación ${l.presentacion_tipo}. `
               + `Ofrece: ${f.presentaciones.map((p) => p.tipo).join(", ") || "ninguna"}.`,
        }, 409);
      // Sale con el rótulo de HOY: el renglón del envío y el ticket dicen lo
      // que de verdad se movió.
      if (renombrada)
        l = { ...l, presentacion_tipo: candidatas.find((c) => c.id === elegida)?.tipo ?? l.presentacion_tipo };
      if (!elegida)
        return json({
          ok: false, codigo: "FACTOR_CAMBIO",
          error: `${nombre}: se aprobó ${l.presentacion_tipo} de ${l.factor}, `
               + `y ninguna de las ${candidatas.length} presentaciones con ese nombre trae ese factor hoy.`,
        }, 409);

      // El tope se relee ACÁ y no al pedir la solicitud: entre pedirla y
      // despacharla se vendió, se trasladó o alguien la descartó. Y las dos
      // cifras están en unidades distintas — el sistema informa el stock en
      // unidades base y la cantidad viene en la presentación elegida.
      //
      // Y la cifra sale de los LOTES, no de la casilla de existencia — que trae
      // la del primer lote y no la del producto (ver `disponibleEnBodega`).
      const medir = () => disponibleEnBodega(
        f, Number(unidad),
        enUbicacion ? (enUbicacion.get(Number(l.erp_product_id)) ?? 0) : null,
        apartadoQueEstorba(lecturaOrigen, lecturaVencidos, Number(l.erp_product_id)),
      );
      let hay = medir();

      // Ningún lote completa un paquete pero las unidades sí alcanzan: se
      // ofrece (o, confirmado, se hace) en la presentación base.
      if (f.regulado && Number(unidad) > 1 && Number(l.cantidad) > hay.paquetes
          && hay.unidades >= Number(l.cantidad) * Number(unidad)) {
        const base = await presentacionBase(f);
        if (base) {
          const enU = Number(l.cantidad) * Number(unidad);
          // Con varios lotes escritos ya se sabe que sale en unidades: no se pregunta.
          if (!enUnidadesOk.has(posDe[i]) && !lotesVarios.has(posDe[i])) {
            const rep = repartirEnLotes(f.lotes, enU, 1, reservadosDe(l, 1));
            cajaEnUnidades.push({
              posicion: posDe[i], producto: nombre, presentacion: String(l.presentacion_tipo ?? ""),
              paquetes: Number(l.cantidad), unidades: enU, base: base.tipo,
              reparto: rep.renglones.map((r) => ({
                lote: String(r.lote ?? ""), unidades: r.cantidad,
                vence: String(f.lotes.find((x) => x.id === r.idLote)?.vence ?? "").slice(0, 10),
              })),
            });
            msPorRenglon.push(Date.now() - arranqueRenglon);
            continue;
          }
          l = { ...l, presentacion_tipo: base.tipo, factor: 1, cantidad: enU };
          elegida = base.id; costo = base.costo; precio = base.precio; unidad = "1";
          hay = medir();
        }
      }
      // La caja de varios lotes sale en unidades aunque un GENERICO la complete:
      // físicamente son unidades de lotes distintos, y una caja es de un lote.
      const varios = lotesVarios.get(posDe[i]);
      if (varios && f.regulado && Number(unidad) > 1) {
        const base = await presentacionBase(f);
        if (!base)
          return json({
            ok: false, codigo: "SIN_PRESENTACION_BASE", posicion: posDe[i],
            error: `${nombre} no se puede mandar por unidad: manda la caja de un solo lote.`,
          }, 409);
        l = { ...l, presentacion_tipo: base.tipo, factor: 1, cantidad: Number(l.cantidad) * Number(unidad) };
        elegida = base.id; costo = base.costo; precio = base.precio; unidad = "1";
        hay = medir();
      }
      if (Number(l.cantidad) > hay.paquetes)
        return json({
          ok: false, codigo: "SIN_EXISTENCIA",
          // Lo apartado en el área de vencidos ya no achica este número: el
          // sistema respeta la ubicación desde el 26-ago (ver
          // `disponibleEnBodega`). Si falta, falta en el estante.
          error: `De ${nombre} ${hayEnTexto(hay, "la sucursal de origen")}: alcanzan para `
            + `${hay.paquetes} y se pidieron ${l.cantidad}.${textoBloqueados(bloqueadosAqui)}`,
        }, 409);

      if (hay.desdeVencidos > 0)
        enRiesgo.push({ pid: Number(l.erp_product_id), producto: nombre, antes: hay.desdeVencidos });

      // ── Los lotes ────────────────────────────────────────────────────────
      // Solo los regulados llevan control de lote; para el resto el selector
      // viene vacío y deshabilitado y va 0. La identidad de un lote es número +
      // fecha: hay productos con dos lotes de igual número y vencimientos
      // distintos, que son existencias separadas.
      //
      // ⚠️ Una línea puede salir de VARIOS lotes, y hasta el 2026-08-18 acá se
      // exigía que UNO solo cubriera todo. Eso frenaba mercadería que sí
      // estaba: Bodega no pudo mandar 6 cajas de ALOPURINOL 300 que tenía en
      // dos lotes (1 caja + 5 cajas), con el tope diciendo que alcanzaba
      // —`disponibleEnBodega` cuenta lote por lote a propósito— y el reparto
      // diciendo que ningún lote tenía «las 60 unidades juntas». El tope y el
      // reparto tienen que decir lo mismo o el tope frena lo que el reparto sí
      // sabía armar.
      //
      // El sistema lo acepta sin cambios: `datos` es una lista de renglones y
      // nada obliga a que el producto no se repita — es exactamente lo que
      // `trasladar-pedido-erp` manda para los pedidos desde el 2026-08-11.
      //
      // Y la reserva ORDENA, no limita (2026-08-18, la misma tarde): llega en
      // unidades y se redondea lote por lote —15 unidades en BLÍSTER X 10 son 1
      // blíster y sobran 5—, mientras el tope de arriba cuenta sobre el stock
      // del sistema, que decía 20. Un lote que dio menos de lo que tiene sigue
      // teniendo lo que le sobra, así que el reparto vuelve sobre él. Costó dos
      // traslados de DOLO APRANAX ese día, los dos con «faltan 1» sobre
      // existencia suficiente.
      //
      // `repartirEnLotes` decide de qué lotes sale y en qué cantidad cada uno:
      // primero lo que la solicitud reservó, después lo que vence primero. Es
      // pura y vive en `_shared` porque lo que produce entra al inventario de
      // una sala — está anclada en `tests/unit/repartirEnLotes.test.js`.
      const noRegulado = [{ cantidad: Number(l.cantidad), idLote: "0", lote: null as string | null }];
      // Lo que un intento anterior ya pasó de GENERICO a su lote se reserva con
      // ESE lote: GENERICO ya no lo tiene.
      const pos = posDe[i];
      const previa = yaAsignados[String(pos)];
      const elegidoAqui = loteElegido.get(pos);
      let reservas = (elegidoAqui
        ? [{ numero: elegidoAqui.lote, vence: elegidoAqui.vence, paquetes: Number(l.cantidad) }]
        : reservadosDe(l, Number(unidad))
      ).map((r) =>
        previa && esLoteGenerico(r.numero) ? { ...r, numero: previa.lote, vence: previa.vence } : r);
      // Caja de varios lotes y un intento anterior ya asignó algunos: esas
      // unidades salen de SU lote y GENERICO reserva sólo lo que falta.
      const yaDeVarios = (varios ?? []).map((_, k) => yaAsignados[`${pos}#${k}`]).filter(Boolean);
      if (yaDeVarios.length) {
        let asignadas = yaDeVarios.reduce((n, a) => n + Number(a.paquetes), 0);
        reservas = [
          ...yaDeVarios.map((a) => ({ numero: a.lote, vence: a.vence, paquetes: Number(a.paquetes) })),
          ...reservas.map((r) => {
            if (!esLoteGenerico(r.numero) || asignadas <= 0) return r;
            const q = Math.min(r.paquetes, asignadas);
            asignadas -= q;
            return { ...r, paquetes: r.paquetes - q };
          }).filter((r) => r.paquetes > 0),
        ];
      }
      const reparto = f.regulado
        ? repartirEnLotes(f.lotes, Number(l.cantidad), Number(unidad), reservas)
        : { renglones: noRegulado, faltan: 0, avisos: [] as string[] };

      // Acá sí se corta: no hay de dónde sacar el resto. Se dice cuánto falta y
      // qué hay, para que quien despacha decida sin volver a mirar.
      if (reparto.faltan > 0)
        return json({
          ok: false, codigo: "SIN_EXISTENCIA_EN_LOTE",
          error: `De ${nombre} faltan ${reparto.faltan} de ${l.presentacion_tipo} para `
               + `completar ${l.cantidad}: los lotes de la sucursal de origen no alcanzan. `
               + `Hay: ${f.lotes.map((x) => `${x.numero} (${x.stock})`).join(", ") || "ninguno"}.${textoBloqueados(bloqueadosAqui)}`,
        }, 409);

      // ── ¿Sale lo que se pidió? ─────────────────────────────────────────
      // Con lote elegido: todo de ése. Sin elegir: cada lote REAL reservado
      // tiene que dar lo que reservó; si no, se pregunta cuál mandar en vez de
      // completar con otro. (GENERICO reservado no cuenta: no es un lote.)
      if (f.regulado) {
        const salioDe = (numero: string) => reparto.renglones
          .filter((r) => String(r.lote ?? "").trim().toUpperCase() === numero.trim().toUpperCase())
          .reduce((n, r) => n + r.cantidad, 0);
        const u = Number(unidad) || 1;
        const disponibles = () => [
          ...f.lotes.filter((x) => !esLoteGenerico(x.numero) && Math.floor(x.stock / u) >= Number(l.cantidad))
            .sort((x, y) => (x.vence || "9999").localeCompare(y.vence || "9999"))
            .map((x) => ({ lote: x.numero, vence: String(x.vence ?? "").slice(0, 10), paquetes: Math.floor(x.stock / u) })),
          ...(Math.max(0, ...f.lotes.filter((x) => esLoteGenerico(x.numero)).map((x) => Math.floor(x.stock / u)))
              >= Number(l.cantidad)
            ? [{ lote: "GENERICO", vence: "", paquetes: Math.max(...f.lotes.filter((x) => esLoteGenerico(x.numero)).map((x) => Math.floor(x.stock / u))) }]
            : []),
        ];
        if (elegidoAqui) {
          const numero = reservas[0].numero;
          if (salioDe(numero) < Number(l.cantidad))
            return json({
              ok: false, codigo: "LOTE_ELEGIDO_NO_ALCANZA", posicion: pos,
              error: `${nombre}: del lote ${esLoteGenerico(numero) ? "sin asignar" : numero} no alcanza para `
                + `${l.cantidad} de ${l.presentacion_tipo}. Elige otro lote.`,
            }, 409);
          // ¿Vence antes que lo pedido, y dentro de 6 meses?
          const pedidosReales = (Array.isArray(l.lotes) ? l.lotes : [])
            .filter((r) => r?.lote && !esLoteGenerico(r.lote) && r?.vence)
            .map((r) => ({ lote: String(r.lote).trim().toUpperCase(), vence: String(r.vence).slice(0, 10) }));
          const vencePedido = pedidosReales.map((p) => p.vence).sort()[0];
          const sinAsignar = esLoteGenerico(numero);
          const escrito = loteEscrito.get(pos);
          const venceSale = sinAsignar
            ? escrito?.vence
            : String(f.lotes.filter((x) => x.numero.trim().toUpperCase() === numero.trim().toUpperCase() && x.vence)
                .map((x) => String(x.vence).slice(0, 10)).sort()[0] ?? elegidoAqui.vence ?? "").slice(0, 10);
          const loteSale = sinAsignar ? escrito?.lote : numero;
          if (vencePedido && venceSale && loteSale && /^\d{4}-\d{2}-\d{2}$/.test(venceSale)
              && venceSale < vencePedido && venceSale <= seisMeses)
            cortos.push({
              posicion: pos, producto: nombre, lote: loteSale, vence: venceSale,
              sin_asignar: sinAsignar, pedido: pedidosReales,
            });
        } else {
          // Lo que se ESPERA de cada reservado es lo que le toca en orden: con
          // un despacho parcial, el último reservado da menos sin faltar nada.
          let porCubrir = Number(l.cantidad);
          const faltan = reservas.filter((r) => {
            const espera = Math.min(r.paquetes, Math.max(0, porCubrir));
            porCubrir -= espera;
            return !esLoteGenerico(r.numero) && espera > 0 && salioDe(r.numero) < espera;
          });
          if (faltan.length)
            loteNoEsta.push({
              posicion: pos, producto: nombre, presentacion: l.presentacion_tipo ?? "", paquetes: Number(l.cantidad),
              pedidos: faltan.map((r) => r.numero), disponibles: disponibles(),
            });
        }
      }

      // El aviso nombra el producto: en un traslado de varias líneas, «el lote
      // X ya no está» sin decir de qué no se puede leer.
      if (reparto.avisos.length)
        avisosTraslado.push(...reparto.avisos.map((a) => `${nombre}: ${a}`));

      // Lo que sale de GENERICO en un regulado espera su lote: sin él no sale.
      const deGenerico = f.regulado
        ? reparto.renglones.filter((r) => esLoteGenerico(r.lote)).reduce((n, r) => n + r.cantidad, 0)
        : 0;
      if (deGenerico > 0 && varios) {
        const pendientes = varios.map((e, k) => ({ ...e, k })).filter((e) => !yaAsignados[`${pos}#${e.k}`]);
        const suma = pendientes.reduce((n, e) => n + e.unidades, 0);
        if (suma !== deGenerico) {
          const yaSuma = yaDeVarios.reduce((n, a) => n + Number(a.paquetes), 0);
          return json({
            ok: false, codigo: "LOTES_NO_SUMAN", posicion: pos,
            error: `${nombre}: los lotes escritos suman ${suma + yaSuma} unidades y salen ${deGenerico + yaSuma}.`,
          }, 422);
        }
        const resto = reparto.renglones.filter((r) => !esLoteGenerico(r.lote)).map((r) => ({ ...r }));
        pendientes.forEach((e, j) => porAsignar.push({
          pos, l, nombre, f, elegida, costo, precio, unidad, paquetes: e.unidades, lote: e.lote, vence: e.vence,
          resto, clave: `${pos}#${e.k}`, anotar: j === pendientes.length - 1,
        }));
      } else if (deGenerico > 0) {
        const escrito = loteEscrito.get(pos);
        if (!escrito)
          faltaLote.push({
            posicion: pos, producto: nombre, presentacion: String(l.presentacion_tipo ?? ""),
            paquetes: deGenerico, unidades: deGenerico * Number(unidad),
          });
        else
          porAsignar.push({
            pos, l, nombre, f, elegida, costo, precio, unidad, paquetes: deGenerico, ...escrito,
            resto: reparto.renglones.filter((r) => !esLoteGenerico(r.lote)).map((r) => ({ ...r })),
            clave: String(pos), anotar: true,
          });
      } else if (!f.regulado) {
        // Un perecedero sin control de lote cuya existencia no tiene fecha
        // lleva la de la caja (2026-11-13); sin ella no sale.
        const vm = venceParaMover(perecederos.has(Number(l.erp_product_id)), f.vence, venceEscritoPos.get(pos) ?? "", nombre);
        if ("error" in vm) {
          if (venceEscritoPos.has(pos)) return json({ ok: false, codigo: "VENCE_INVALIDO", posicion: pos, error: vm.error }, 422);
          faltaVence.push({ posicion: pos, producto: nombre, unidades: reparto.renglones.reduce((n, r) => n + r.cantidad, 0) * Number(unidad) });
        } else {
          anotarRenglones(l, f, elegida, costo, precio, unidad, reparto.renglones, vm.vence);
        }
      } else {
        anotarRenglones(l, f, elegida, costo, precio, unidad, reparto.renglones);
      }

      msPorRenglon.push(Date.now() - arranqueRenglon);
    }

    // La caja que sale en unidades se confirma primero: cambia el reparto de
    // todo lo demás de ese renglón.
    if (cortadoEn < 0 && cajaEnUnidades.length)
      return json({
        ok: false, codigo: "CAJA_EN_UNIDADES", lineas: cajaEnUnidades,
        error: cajaEnUnidades.length === 1
          ? `${cajaEnUnidades[0].producto}: ningún lote completa ${cajaEnUnidades[0].paquetes === 1 ? "la" : "cada"} `
            + `${cajaEnUnidades[0].presentacion}. Puede salir en ${cajaEnUnidades[0].unidades} ${cajaEnUnidades[0].base}: confírmalo.`
          : `${cajaEnUnidades.length} productos no completan su presentación con un solo lote. Confirma que salgan en unidades.`,
      }, 409);

    // El lote pedido que no está va ANTES que el de la caja: elegir otro lote
    // puede cambiar si hace falta escribir uno.
    if (cortadoEn < 0 && loteNoEsta.length)
      return json({
        ok: false, codigo: "LOTE_PEDIDO_NO_ESTA", lineas: loteNoEsta,
        error: loteNoEsta.length === 1
          ? `${loteNoEsta[0].producto}: el lote pedido (${loteNoEsta[0].pedidos.join(", ")}) no está o no alcanza. `
            + `Elige cuál lote mandas.`
          : `${loteNoEsta.length} productos no tienen el lote pedido. Elige cuál lote mandas en cada uno.`,
      }, 409);

    // Todos los que faltan juntos, para que la pantalla los pida de una vez.
    if (cortadoEn < 0 && faltaLote.length)
      return json({
        ok: false, codigo: "FALTA_LOTE_DE_GENERICO", lineas: faltaLote,
        error: faltaLote.length === 1
          ? `${faltaLote[0].producto}: ${faltaLote[0].unidades} unidades no tienen lote asignado. `
            + `Escribe el lote y el vencimiento que trae la caja.`
          : `${faltaLote.length} productos salen sin lote asignado. Escribe el lote y el vencimiento que trae cada caja.`,
      }, 422);

    if (cortadoEn < 0 && faltaVence.length)
      return json({
        ok: false, codigo: "FALTA_VENCE", lineas: faltaVence,
        error: faltaVence.length === 1
          ? `${faltaVence[0].producto} no tiene vencimiento registrado. Escribe el que trae la caja.`
          : `${faltaVence.length} productos no tienen vencimiento registrado. Escribe el que trae cada caja.`,
      }, 422);

    // ── La propuesta por vencimiento corto ───────────────────────────────
    // Sale sólo si la sala que pidió ya ACEPTÓ exactamente esto (o se aceptó
    // solo). Si cambió el lote, se vuelve a proponer.
    if (cortadoEn < 0 && cortos.length) {
      const prop = meta.propuesta_lote as
        | { estado?: string; lineas?: { posicion: number; lote: string; vence: string }[]; propuesta_at?: string }
        | undefined;
      const coincide = Boolean(prop && Array.isArray(prop.lineas) && cortos.every((c) =>
        prop.lineas!.some((p) => Number(p.posicion) === c.posicion
          && String(p.lote).trim().toUpperCase() === c.lote.trim().toUpperCase()
          && String(p.vence).slice(0, 10) === c.vence)));
      const sala = meta.branch_name ?? "la sucursal que pidió";
      if (!(prop?.estado === "aceptada" && coincide)) {
        if (prop?.estado === "pendiente" && coincide)
          return json({
            ok: false, codigo: "PROPUESTA_PENDIENTE", propuesta: prop,
            error: `Esperando que ${sala} acepte el lote que vence antes. Si nadie contesta, se acepta solo a las 3 horas.`,
          }, 409);
        if (prop?.estado === "rechazada" && coincide)
          return json({
            ok: false, codigo: "PROPUESTA_RECHAZADA", propuesta: prop,
            error: `${sala} no aceptó ese lote. Elige otro o rechaza la solicitud.`,
          }, 409);
        const { data: pr, error: errProp } = await admin.rpc("traslado_proponer_lote", {
          p_request_id: request_id, p_lineas: cortos, p_actor: quien.id,
        });
        if (errProp || !(pr as { ok?: boolean })?.ok)
          return json({
            ok: false, codigo: "PROPUESTA_FALLO",
            error: `No se pudo enviar la propuesta: ${errProp?.message ?? (pr as { error?: string })?.error ?? "sin detalle"}`,
          }, 500);
        return json({
          ok: false, codigo: "PROPUESTA_ENVIADA", propuesta: (pr as { propuesta?: unknown }).propuesta,
          error: `El lote que sale vence antes que el pedido: se le preguntó a ${sala}. `
            + `Cuando acepte (o a las 3 horas, si nadie contesta), lo envías.`,
        }, 200);
      }
    }

    // Un tope que no se anuncia es un truncamiento silencioso: si el presupuesto
    // cortó, no se manda NADA y se dice dónde quedó. Medio traslado es peor que
    // ninguno.
    if (cortadoEn >= 0)
      return json({
        ok: false, codigo: "SIN_TIEMPO",
        error: `No alcanzó el tiempo: se verificaron ${cortadoEn} de ${envio.length} productos. `
             + `Divide la solicitud en tandas más chicas.`,
      }, 504);

    // ── El candado: una sola escritura por solicitud ─────────────────────
    // El aviso le llega a VARIAS personas de la sala y cualquiera puede
    // confirmarlo. Sin esto, dos que aprieten a la vez pasan las dos el chequeo
    // de PENDING —que es una LECTURA— y las dos escriben en el sistema: el
    // producto sale dos veces y solo una de las dos actualiza la solicitud.
    //
    // El candado se toma acá y no al principio a propósito: así una validación
    // que falla —sin existencia, presentación que cambió— no deja la solicitud
    // trabada. Y caduca a los 3 minutos, más que los 150 s que vive una
    // invocación, así que una que muera a mitad se destraba sola.
    const ahora = new Date();
    const caduco = new Date(ahora.getTime() - 3 * 60_000).toISOString();
    const { data: tomada, error: errTomada } = await admin
      .from("approval_requests")
      .update({
        metadata: { ...meta, despachando_at: ahora.toISOString(), despachando_by: quien.id },
      })
      .eq("id", sol.id)
      .eq("status", "PENDING")
      .or(`metadata->>despachando_at.is.null,metadata->>despachando_at.lt.${caduco}`)
      .select("id")
      .maybeSingle();
    // Una escritura caída no es «alguien más lo está despachando».
    if (errTomada)
      return json({ ok: false, error: "No se pudo apartar el traslado. Vuelve a intentar." }, 503);
    if (!tomada)
      return json({
        ok: false, codigo: "YA_EN_CURSO",
        error: "Alguien más de tu sucursal está despachando este traslado en este momento.",
      }, 409);

    // ── El lote de la caja, para lo que salía de GENERICO ────────────────
    // Recién con el candado tomado: son escrituras en el inventario, y dos
    // personas confirmando a la vez las harían dos veces. Cada una se anota en
    // la solicitud en cuanto entra (ver `yaAsignados`), y `meta` es el mismo
    // objeto que las salidas de error escriben al soltar el candado, así que
    // un reintento siempre sabe lo que ya se asignó.
    for (const p of porAsignar) {
      const r = await asignarLoteAGenerico({
        cookie, erpSucursal: erpOrigen, erpUbicacion: ubicOrigen,
        erpProductId: Number(p.l.erp_product_id), descripcion: p.nombre,
        presentacionTipo: String(p.l.presentacion_tipo ?? ""), factor: Number(p.l.factor),
        idPresentacion: p.elegida, costo: p.costo, precio: p.precio, unidad: p.unidad,
        paquetes: p.paquetes, lote: p.lote, vence: p.vence,
        referencia: `TRASLADO VALE ${vale} - ${conSala({ ...emp, name: quien.name }, codigoDespacha)}`,
      });
      if (!r.ok) {
        // Lo que quedó a medias se guarda en la solicitud: es lo que alguien
        // tiene que ir a mirar al kardex, y no puede vivir sólo en un toast.
        if (r.descuadre)
          meta.lote_descuadre = [...(meta.lote_descuadre ?? []), {
            at: new Date().toISOString(), by: quien.id, posicion: p.pos, detalle: r.descuadre,
          }];
        const { error: errSoltar } = await admin.from("approval_requests")
          .update({ metadata: meta }).eq("id", sol.id).eq("status", "PENDING");
        if (errSoltar) console.error("[aplicar-traslado-inventario] soltar el candado:", errSoltar.message);
        return json({
          ok: false, codigo: r.codigo,
          error: r.descuadre ? `${r.error} ${r.descuadre}` : r.error,
        }, 502);
      }
      yaAsignados[p.clave] = {
        lote: r.lote, vence: r.vence, paquetes: r.paquetes, id_lote_erp: r.idLote,
      };
      venceAsignado.set(String(r.idLote), String(r.vence ?? "").slice(0, 10));
      meta.lotes_asignados = yaAsignados;
      const { error: errAnotar } = await admin.from("approval_requests")
        .update({ metadata: { ...meta, despachando_at: ahora.toISOString(), despachando_by: quien.id } })
        .eq("id", sol.id);
      if (errAnotar) console.error("[aplicar-traslado-inventario] anotar el lote asignado:", errAnotar.message);

      // Lo que salía de GENERICO sale ahora de su lote. Si ese lote ya estaba
      // en el reparto (la carga se SUMA al lote de igual número y fecha), es un
      // solo renglón: dos del mismo lote son la misma existencia contada dos veces.
      const renglones = p.resto;
      const ya = renglones.find((x) => x.idLote === r.idLote);
      if (ya) ya.cantidad += r.paquetes;
      else renglones.push({ cantidad: r.paquetes, idLote: r.idLote, lote: r.lote });
      if (p.anotar) anotarRenglones(p.l, p.f, p.elegida, p.costo, p.precio, p.unidad, renglones);
    }

    // ── El envío ─────────────────────────────────────────────────────────
    // La foto de ANTES: el id del traslado nuevo es el que no estaba. Es la
    // única forma sin ambigüedad de saber cuál es el propio, porque el `insert`
    // no lo devuelve y el listado no respeta el orden que se le pide.
    const antes = await pendientesDeOrigen(cookie, ubicOrigen);

    const resp = leerRespuesta(await pedir(cookie, TRASLADO, new URLSearchParams({
      process: "insert",
      datos: partes.join("#") + "#",
      id_traslado_guardado: "0",          // no viene de un borrador
      cuantos: String(partes.length),
      total: total.toFixed(4),
      fecha: hoySV(),
      concepto,
      origen: String(ubicOrigen),         // la UBICACIÓN de donde sale
      id_suc_destino: String(erpDestino), // la SUCURSAL que recibe
      id_ubicacion_destino: "0",
      numero_vale: vale,
    }), { extra: { Referer: TRASLADO } }));
    /* ── Un «no» del sistema no siempre significa que no salió ─────────────
     *
     * Es la misma lección que la RECEPCIÓN ya tenía aprendida más arriba, y que
     * este lado no aplicaba: el 2026-08-17 hubo diez respuestas de fallo al
     * recibir y dos de esos traslados terminaron FINALIZADOS igual. Del lado
     * del envío el desenlace es peor — la solicitud volvería a PENDING con el
     * producto ya fuera de la sala, y quien la vea la despacharía de nuevo.
     *
     * No sirve `identificarTrasladoNuevo` acá: esa función da por sentado que
     * el propio existe, así que con UN solo traslado nuevo lo toma sin abrirlo,
     * y ese único bien puede ser el de otra persona. El contenido es requisito.
     */
    const despues = await pendientesDeOrigen(cookie, ubicOrigen);
    const descripciones = envio.map((l) => l.descripcion ?? "");

    let idTraslado: string | null;
    let nuevos: string[];
    let avisoDelFallo: string | undefined;

    if (!resp.ok) {
      const { id, nuevos: aparecieron } = await trasladoQueSalioPeseAlFallo(
        cookie, antes, despues, descripciones,
      );
      if (!id) {
        // Se suelta el candado en vez de esperar a que caduque: el rechazo del
        // sistema suele ser algo que se corrige y se reintenta enseguida, y hacer
        // esperar tres minutos por un error ajeno no protege de nada.
        const { error: errEscritura } = await admin.from("approval_requests")
          .update({ metadata: meta }).eq("id", sol.id).eq("status", "PENDING");
        if (errEscritura) console.error("[aplicar-traslado-inventario] soltar el candado:", errEscritura.message);
        return json({
          ok: false,
          error: `El sistema no aceptó el traslado: ${resp.msg || "sin detalle"}`
            // Aparecieron traslados nuevos y ninguno es claramente éste. No es
            // lo mismo que «no salió nada», y quien reintente tiene que saberlo
            // antes de despachar dos veces.
            + (aparecieron.length
              ? `. Ojo: en ese momento salieron ${aparecieron.length} traslado(s) más desde esa sucursal, así que puede haber salido igual. Compruébalo antes de volver a intentar.`
              : ""),
        }, 502);
      }
      idTraslado = id;
      nuevos = [id];
      avisoDelFallo = `El sistema contestó un fallo y sin embargo lo despachó: ${resp.msg || "sin detalle"}`;
    } else {
      // ── Recién ahora la solicitud es APPROVED ──────────────────────────
      // El propio es el que aparece y antes no estaba. Si en el medio otra
      // persona despachó desde la misma sala aparecen dos, y ahí desempata el
      // DESTINO: el listado lo trae como la dirección larga y la página del
      // traslado tiene la liga sucursal → dirección.
      //
      // Si ni así queda uno solo —dos despachos simultáneos de la misma sala a la
      // misma sala—, se deja en null con los candidatos anotados. El traslado
      // entró igual; lo único que se pierde es poder recibirlo sin buscarlo a
      // mano, que es infinitamente mejor que recibir el de otro.
      // Y si el destino tampoco alcanza —dos traslados de esta sala a la misma
      // sala, en el mismo instante— se mira lo que llevan adentro. Es el caso que
      // aparece cuando una sala pide dos productos distintos a la misma sala y
      // dos personas los despachan a la vez.
      //
      // Las dos vueltas vivían acá adentro, copiadas del helper compartido que
      // nació con ellas y que nadie llamaba. Eso hizo que las otras dos funciones
      // que despachan —el pedido y la devolución— se quedaran sin desempate
      // durante meses, y el 2026-08-18 nueve renglones quedaron sin número. Una
      // sola copia, la de `_shared`.
      ({ id: idTraslado, candidatos: nuevos } = await identificarTrasladoNuevo(
        cookie, antes, despues, html, erpDestino, descripciones,
      ));
    }

    const aplicado = {
      at: new Date().toISOString(),
      by: quien.id, by_name: quien.name,
      // La sala de quien despachó, para que el concepto de la RECEPCIÓN la
      // pueda nombrar: ahí ya no se tiene a esta persona a mano, sólo lo que
      // quedó guardado acá.
      by_sala: codigoDespacha,
      // Lo despachó la sala de respaldo porque la del producto estaba cerrada.
      // Se guarda para que la sala de origen pueda ver, al abrir, qué salió
      // mientras no había nadie — y para que el historial no lo cuente como si
      // lo hubiera despachado ella. `undefined` en el caso normal: la clave ni
      // siquiera aparece en el jsonb.
      por_respaldo: cubreAlOrigen ? true : undefined,
      id_traslado: idTraslado,
      // Si quedó en null, el traslado ENTRÓ igual: lo único que falta es el
      // número para poder recibirlo desde el portal. Se dice, no se calla.
      id_traslado_ambiguo: idTraslado === null ? nuevos : undefined,
      numero_vale: vale,
      erp_sucursal_origen: erpOrigen,
      erp_ubicacion_origen: ubicOrigen,
      // De qué estante salió, dicho por su nombre y no por el número de la
      // ubicación: el número sólo se entiende con el mapa a la vista.
      // `undefined` en el caso normal — la clave ni aparece en el jsonb.
      origen_vencidos: origenVencidos ? true : undefined,
      erp_sucursal_destino: erpDestino,
      concepto,
      concepto_recortado: conceptoRecortado,
      concepto_completo: conceptoRecortado ? conceptoCompleto : undefined,
      // PRODUCTOS, no renglones: el detalle lo lee como «N productos» y desde
      // que una línea puede salir de varios lotes `partes.length` cuenta lotes.
      // Acá ya se verificaron todos —el bucle sale por `return` o completo—.
      lineas: envio.length,
      renglones: partes.length !== envio.length ? partes.length : undefined,
      // ── Lo que NO salió, y por qué ──────────────────────────────────────
      // `metadata.items` sigue diciendo lo que se pidió; esto dice lo que
      // salió. Sin las dos cosas por separado no hay forma de saber después que
      // faltó algo: la solicitud se leería como cumplida entera.
      //
      // `undefined` cuando salió todo — la clave ni aparece en el jsonb, y así
      // «tiene parcial» es lo mismo que «no salió completo».
      parcial: esParcial
        ? {
          motivo: motivoParcial,
          // Renglones que salieron con menos de lo pedido.
          ajustados: ajustados.map((a) => ({
            i: a.i,
            erp_product_id: lineas[a.i].erp_product_id,
            descripcion: lineas[a.i].descripcion,
            pedida: Number(lineas[a.i].cantidad) || 0,
            enviada: a.cantidad,
          })),
          // Renglones que no salieron en absoluto.
          fuera: fuera.map((i) => ({
            i,
            erp_product_id: lineas[i].erp_product_id,
            descripcion: lineas[i].descripcion,
            pedida: Number(lineas[i].cantidad) || 0,
          })),
        }
        : undefined,
      // De dónde va a salir el tope de productos por solicitud (ver el bucle).
      ms_por_renglon: msPorRenglon,
      ms_total: Date.now() - arranque,
      // Qué se apartó de lo pedido sin llegar a frenarlo.
      avisos: avisosTraslado.length ? avisosTraslado : undefined,
      unidades,
      total: Number(total.toFixed(4)),
      msg: avisoDelFallo ?? resp.msg,
      detalle,
    };

    const { error: updErr } = await admin
      .from("approval_requests")
      .update({
        status: "APPROVED",
        approver_id: quien.id,
        approver_note: typeof approver_note === "string" && approver_note.trim()
          ? approver_note.trim() : null,
        metadata: { ...meta, erp_traslado: aplicado },
        updated_at: new Date().toISOString(),
      })
      .eq("id", sol.id)
      .eq("status", "PENDING");          // no pisar si otro la resolvió en el medio
    if (updErr) throw updErr;

    // ── Que el área de vencidos quede como estaba ────────────────────────────
    //
    // El sistema puede descontar la fila apartada en vez de la del estante
    // cuando las dos son indistinguibles. Lo que sale físicamente lo levanta la
    // sala del estante, así que lo que queda torcido es el PAPEL: el área de
    // vencidos pierde una unidad que sigue estando en su caja. Se relee UNA vez
    // y sólo si algún renglón de riesgo salió — en un despacho normal esto no se
    // ejecuta. Ver `avisoDelAreaDeVencidos`.
    //
    // **Va DESPUÉS de marcar la solicitud APPROVED, y eso no es estilo.** El
    // producto ya salió de la sala: si esta lectura se cuelga —`leerUbicacion`
    // reintenta y puede tardar minutos— y la función muere por el techo de la
    // Edge Function, la solicitud se quedaría en PENDING con la mercadería
    // afuera, y quien la vea la despacharía de nuevo. Un aviso que se pierde
    // cuesta una comprobación a mano; una solicitud que no se cierra cuesta un
    // despacho doble.
    if (enRiesgo.length && ubicVencidos) {
      const despuesVencidos = await leerUbicacion(cookie, erpOrigen, ubicVencidos);
      const notas = enRiesgo
        .map((r) => avisoDelAreaDeVencidos(r, despuesVencidos))
        .filter((n): n is string => !!n);
      if (notas.length) {
        avisosTraslado.push(...notas);
        // Se reescribe `avisos` con la lista completa. La solicitud ya es
        // APPROVED y este es el único escritor que le queda, así que no hay
        // carrera que perder; si esta segunda escritura fallara, lo único que
        // se pierde es el aviso — el traslado y su número ya están guardados.
        // Pero no puede fallar en SILENCIO: el aviso dice que hay que reponer
        // una existencia, y perderlo sin rastro es peor que no haberlo buscado.
        await anotar(
          admin.from("approval_requests")
            .update({
              metadata: { ...meta, erp_traslado: { ...aplicado, avisos: avisosTraslado } },
              updated_at: new Date().toISOString(),
            })
            .eq("id", sol.id),
          `el aviso del área de vencidos de la solicitud ${sol.id}`,
        );
      }
    }

    return json({ ok: true, aplicado });

  } catch (e) {
    return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
