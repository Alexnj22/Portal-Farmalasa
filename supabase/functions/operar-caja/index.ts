import { createClient } from "npm:@supabase/supabase-js@2";
import {
  getCorsHeaders, type ErpBranchEntry, permisoDeModulo, requireActiveEmployeeUser, secretoDeCircuito,
} from "../_shared/security.ts";
import { sucursalesConCaja } from "../_shared/mapaDeSucursales.ts";
import { hora12 } from "../_shared/hora.ts";
import { crearEnlace, EN_PREPARACION, pasarelaLista } from "../_shared/n1co.ts";
import { enlaceGuardado } from "../_shared/enlaceDeApartado.ts";
import { ERP_RAIZ } from "../_shared/erpBase.ts";
import { clasificarRespuesta } from "../_shared/respuestaDeLaCaja.ts";
import { conReporte } from "../_shared/errores.ts";
import { diaDeCaja, fechaDelPanel } from "../_shared/diaDeCaja.ts";
import { cajaSinResponder } from "../_shared/cajaSinResponder.ts";
import { ingresoDelCopago } from "../_shared/cobroGuardado.ts";
import { leerOtrosDelVale, noVaEnElVale, reservasDelVale, sonDeEsaPreventa, textoDelVale, valeDeVarios } from "../_shared/valeDeAnticipos.ts";

// ═══════════════════════════════════════════════════════════════════════════
// Los actos de caja que faltaban en el portal: ABRIR, anotar un INGRESO o una
// SALIDA del cajón, y CERRAR el día. El corte vive aparte, en `hacer-corte-caja`, porque tiene su
// propia regla —el conteo a ciegas— y mezclarlos escondería esa regla adentro
// de un `switch`.
//
// POR QUÉ EXISTEN AHORA
// Hasta el 2026-08-29 el portal MIRABA la caja; operarla se hacía en la otra
// pantalla. Desde el lunes 31 las salas pierden ese acceso, así que lo que no
// esté acá no se puede hacer.
//
// ── ABRIR: dos identidades, y las dos importan ─────────────────────────────
// La caja identifica a quien abre con un número suyo (`emp=38`), y su pantalla
// sólo ofrece el empleado de la sesión — o sea que ese número no se puede pedir
// por nombre. Lo que sí se puede es reusar el que esa sala ya venía usando, que
// la captura guarda en `cortes_caja_aperturas.erp_empleado_id`.
//
// La identidad REAL —quién pasó el carné— la guarda el portal. Hoy tres de las
// seis salas abren con una cuenta compartida («MI CAJA LA POPULAR»), así que
// esto no empeora el papel: usa el mismo número de siempre y agrega el nombre
// verificado que antes no existía en ningún lado.
//
// ── INGRESO y SALIDA: el CAJÓN, no la bolsa ────────────────────────────────
// Lo que sale de una BOLSA vive en Bolsas, con su bolsa elegida, su foto y su
// vale consolidado. Acá va lo que entra y sale del cajón sin pasar por ninguna
// bolsa —el pago de un recibo, la compra de agua fría—, que hasta hoy se
// tecleaba en la otra pantalla y desde el lunes no se puede.
//
// ── El «catálogo de tipos» no existe, y eso lo cierra (29-ago) ─────────────
// Estuve esperando la lista del desplegable «Tipo» para no clasificar mal un
// ingreso. El usuario mandó las dos pantallas y no hay tal desplegable: el
// ingreso pide monto, concepto y código de vendedor; el vale pide monto,
// concepto y recibe. El `id_tipo` no lo elige una persona — lo fija el
// formulario según qué botón se apretó.
//
// Y en qué línea del tiquete cae, medido en vez de supuesto: se escribió un
// ingreso de $0.01 y `total_entrada` del formulario del corte pasó de 100.92 a
// 100.93 y lo esperado de 387.12 a 387.13, con `total_credito` quieto en 0.
// Después se borró y los tres volvieron. O sea: **un ingreso del portal cuenta
// como INGRESO**, no como cobro de crédito.
//
// Lo único que sigue afuera es registrar un COBRO de una venta al crédito, que
// es otro acto —la línea propia del tiquete— y no se hace desde acá.
//
// ── CERRAR: acá NO se emite el Z ───────────────────────────────────────────
// La acción `cerrar` de esta función manda `apertura_caja.php
// process=cerrar_turno`, y eso cierra el TURNO y nada más. El 29-ago se creyó
// que el Z salía de ahí; el 1-sep, cerrando de verdad por primera vez, se vio
// que no: el día quedó sin Z y hubo que hacerlo a mano en la caja.
//
// El Z es un TIPO de corte y lo emite `hacer-corte-caja` con `tipo: 'Z'`, por
// el mismo formulario del corte (`tipo_corte = Z`). «Cerrar el día» en el
// portal es `cerrarElDia` (`src/data/bolsas.js`): inicia el turno si estaba
// parado (un Z sin turno sale en $0.00), pide el Z a `hacer-corte-caja`,
// comprueba que salió un Z, y recién entonces llama a esta acción. Como el Z ya
// cierra la apertura en el origen, `cerrar` suele encontrar la caja cerrada y
// lo contesta como éxito (ver «CERRAR UNA CAJA QUE EL Z YA CERRÓ»).
// ═══════════════════════════════════════════════════════════════════════════

const BASE       = `${ERP_RAIZ}/`;
const LOGIN_URL  = `${BASE}login.php`;
const SESION_URL = `${BASE}cambio_sesion.php`;
const CORTE_URL  = `${BASE}admin_corte.php`;
const APERTURA   = `${BASE}apertura_caja.php`;
const INGRESO    = `${BASE}agregar_ingreso_caja.php`;
const SALIDA     = `${BASE}agregar_salida_caja.php`;
const EDITAR     = `${BASE}editar_movimiento_caja.php`;
const BORRAR     = `${BASE}borrar_movimiento_caja.php`;

/** Para no confundir nunca el entorno de pruebas con producción. */
const REF_PRODUCCION = "sacecdkdmsdvgqnrsett";

/** El único tipo ejercido de verdad (28-ago, movimiento 43260). */
const ID_TIPO = "1";

function getCortesCreds(): { username: string; password: string } {
  const raw = Deno.env.get("ERP_CORTES_CREDS");
  if (!raw) throw new Error("ERP_CORTES_CREDS secret no configurado.");
  return JSON.parse(raw);
}

/**
 * La lectura del comprobante, acotada antes de guardarla.
 *
 * Viene de afuera —es la respuesta de un modelo— así que el tamaño no está bajo
 * control de nadie. Si no cabe se guarda el VEREDICTO y se dice que se recortó,
 * en vez de dejar `null`: «no hubo lectura» y «la lectura no cupo» son cosas
 * distintas y sólo una de las dos es un defecto de esta función. Y nunca hace
 * fallar el movimiento: es auditoría, y el dinero ya se movió.
 */
const TOPE_LECTURA = 20_000
function lecturaParaGuardar(cruda: unknown): Record<string, unknown> | null {
  if (!cruda || typeof cruda !== "object") return null
  const l = cruda as Record<string, unknown>
  try {
    if (JSON.stringify(l).length <= TOPE_LECTURA) return l
  } catch { /* referencias cíclicas: cae al resumen */ }
  return {
    recortada: true,
    veredicto: l.veredicto ?? null,
    montoConfianza: l.montoConfianza ?? null,
    monto: (l.leido as Record<string, unknown> | undefined)?.monto ?? null,
  }
}

/**
 * De dónde salió el monto que se está guardando.
 *
 * Lo DERIVA el servidor y no lo declara el navegador: una marca de auditoría
 * que el cliente puede elegir no es una marca, es una opinión. Acá ya están las
 * dos piezas —lo que el lector contestó y lo que finalmente se guarda—, así que
 * la respuesta sale de compararlas.
 *
 * Regla del usuario (2026-09-05): «si no está seguro el resultado, debe decirlo
 * y permitir poner el monto manualmente y marcarlo». Esto es el marcarlo.
 *
 * `FOTO_SIN_CONFIRMAR` existe porque no alcanza con separar «lo leyó la
 * máquina» de «lo escribió alguien»: un total que el papel imprime UNA sola vez
 * lo leyó la máquina y no lo respalda nadie más, y ése es justo el caso donde un
 * dígito mal leído pasa sin que nada lo note.
 *
 * `FOTO_COTEJADA` (2026-10-20): el formulario ya no deja anotar un monto sin
 * comprobar sin que la persona marque «lo comparé con el papel». Es la única
 * parte que SÍ declara el navegador, porque es una declaración de una persona y
 * no un cálculo: queda firmada por `registrado_por`. Sólo se acepta donde tiene
 * sentido —monto igual al leído y sin confirmar—; en cualquier otro caso se
 * ignora y manda la comparación.
 */
function origenDelMonto(lectura: unknown, montoGuardado: number, cotejado = false): string | null {
  if (!lectura || typeof lectura !== "object") return null
  const l = lectura as Record<string, unknown>
  const leido = Number((l.leido as Record<string, unknown> | undefined)?.monto)
  if (!Number.isFinite(leido)) return "A_MANO"
  // Medio centavo: por debajo de eso es ruido de coma flotante, no una
  // diferencia que alguien haya tecleado.
  if (Math.abs(leido - montoGuardado) >= 0.005) return "A_MANO"
  if (l.montoConfianza === "CONFIRMADO") return "FOTO_CONFIRMADA"
  return cotejado ? "FOTO_COTEJADA" : "FOTO_SIN_CONFIRMAR"
}

async function getSessionCookie(u: string, p: string): Promise<string> {
  const res = await fetch(LOGIN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username: u, password: p, m: "1" }).toString(),
    redirect: "manual", signal: AbortSignal.timeout(20_000),
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("login sin cookie de sesión");
  return cookie;
}

async function abrirSala(cookie: string, erpId: number): Promise<void> {
  const r = await fetch(SESION_URL, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ process: "set_sucursal", id_sucursal: String(erpId) }).toString(),
    signal: AbortSignal.timeout(20_000),
  });
  let ok = false;
  try { ok = Boolean(JSON.parse(await r.text())?.success); } catch { ok = false; }
  // Operar la caja de otra sala no se deshace solo. Si no se pudo fijar, se para.
  if (!ok) throw new Error(`no se pudo abrir la sucursal ${erpId}`);
}

/** La caja y la apertura vigentes de la sala, leídas del panel. */
async function estadoDeLaCaja(cookie: string) {
  const pagina = await (await fetch(CORTE_URL, {
    headers: { Cookie: cookie }, signal: AbortSignal.timeout(30_000),
  })).text();
  const idEmple = pagina.match(/id=["']id_emple["'][^>]*value=["'](\d+)["']/)?.[1] ?? "0";
  const cajas = [...pagina.matchAll(/<option value='(\d+)'>\s*Caja[^<]*<\/option>/gi)].map((m) => m[1]);
  for (const idCaja of cajas) {
    const panel = await (await fetch(CORTE_URL, {
      method: "POST",
      headers: {
        Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: new URLSearchParams({ process: "caja", id_caja: idCaja, id_empleado: idEmple }).toString(),
      signal: AbortSignal.timeout(30_000),
    })).text();
    // Lo que el sistema espera adentro AHORA y a qué hora se abrió. Está en el
    // mismo panel: no cuesta una petición más y es la primera pregunta de quien
    // mira la pantalla — «¿cuánto hay?».
    //
    // El «Nombre» del panel NO se lee: es el de la cuenta con la que la sala
    // abre siempre, no el de quien abrió. Quién abrió sale de
    // `caja_aperturas_del_portal` (ver la acción `estado`).
    const campo = (etiqueta: string) =>
      (panel.match(new RegExp(`${etiqueta}:\\s*([^<]*)<`))?.[1] ?? "")
        .replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() || null;
    /* ── EL PANEL DICE LA APERTURA DE DOS FORMAS, Y LA SEGUNDA ES LA QUE
     *    QUEDA DESPUÉS DEL CORTE (2026-09-02) ──────────────────────────────
     *
     * `id_apertura=` sale en el ENLACE de «hacer corte». En cuanto el turno ya
     * tiene su corte ese enlace desaparece, y el número sobrevive sólo en el
     * campo escondido `<input id="id_apertura" value="…">`. Leyendo únicamente
     * el enlace, esta función daba la caja por CERRADA sobre un turno que el
     * origen tiene bien vivo.
     *
     * Medido en Salud 3 el 2-sep: corte 14389 a las 12:38, y a las 13:04 la
     * pantalla ofrecía «Abrir la caja» mientras el origen contestaba cinco
     * veces «Ya existe una apertura de caja vigente en esta caja!». Con la
     * caja leída como cerrada NADA se puede hacer: ni la salida, ni rehacer el
     * corte —`hacer-corte-caja` tenía el mismo lector—, así que la sala queda
     * sin poder cortar justo después de cortar.
     *
     * `sync-aperturas-caja` ya leía las dos formas (`leerPanel`) y por eso el
     * barrido de las 13:00 la seguía viendo abierta. Eran DOS lectores del
     * MISMO panel con distinta regla, y el que decide si se puede operar era
     * el ciego. Al tocar uno hay que tocar los tres.
     *
     * `emp` y `turno` viajan en ese mismo enlace y se caen con él: el turno se
     * recupera del rótulo del panel —que es de donde lo saca el barrido, y el
     * que dio «2» bien ese día— y el empleado cae al de la sesión, que es el
     * respaldo que esta función ya tenía. */
    const aper = panel.match(/id_apertura=(\d+)/)?.[1]
      ?? panel.match(/id=["']id_apertura["'][^>]*value=["'](\d+)["']/)?.[1];
    if (aper) {
      const num = (v: string | null) => {
        const limpio = String(v ?? "").replace(/[^0-9.-]/g, "");
        const n = Number(limpio);
        return limpio && Number.isFinite(n) ? n : null;
      };
      /* ── «APERTURA VIGENTE» NO ES «TURNO CORRIENDO» ────────────────────
       *
       * El enlace del corte sólo está mientras el turno corre. Sin él, el panel
       * muestra «Apertura Vigente» y un botón verde **Iniciar Turno**: la
       * apertura del día sigue viva y no hay turno con el que vender ni cortar.
       *
       * Devolver `abierta: true` a secas —lo que hace este arreglo— es correcto
       * para no volver a perder la apertura, y a la vez esconde ese estado: la
       * pantalla dice «Abierta» y no ofrece nada, así que la sala termina yendo
       * al sistema a apretar el botón. Es el mismo defecto de antes al revés.
       *
       * `turno_corriendo` lo separa, y desde el 3-sep el portal SÍ ofrece
       * «Iniciar turno» (ver la acción `iniciar_turno`), así que ese estado ya
       * no es un callejón. La sonda que se usó para descubrir el botón del
       * origen se quitó: lo que averiguaba es el `idDetalle` de acá abajo. */
      const turnoCorriendo = /id_apertura=\d+/.test(panel);
      return {
        abierta: true, turnoCorriendo, idCaja,
        /* El «detalle de apertura», que es lo que `apertura_turno` pide junto
         * con la apertura. Sale del mismo campo escondido que lee el JS del
         * origen (`$("#id_d_ap1").val()`), y sólo está cuando el turno NO
         * corre — que es justo cuando hace falta. La sonda que lo descubrió se
         * quita: ya no hay nada que averiguar. */
        idDetalle: panel.match(/id=['"]id_d_ap1['"][^>]*value=['"](\d+)['"]/)?.[1]
          ?? panel.match(/class=['"]id_d_ap1['"][^>]*value=['"](\d+)['"]/)?.[1] ?? null,
        aper, emp: panel.match(/emp=(\d+)/)?.[1] ?? idEmple,
        turno: panel.match(/turno=(\d+)/)?.[1]
          ?? campo("Turno")?.match(/\d+/)?.[0] ?? "1",
        idEmple,
        registrado: num(campo("Monto Registrado")),
        apertura: num(campo("Monto Apertura")),
        desde: campo("Hora Apertura"),
        abiertaEl: fechaDelPanel(campo("Fecha Apertura")),
      };
    }
  }
  return { abierta: false, turnoCorriendo: false, idCaja: cajas[0] ?? null, aper: null, emp: null, turno: null, idEmple, idDetalle: null, abiertaEl: null };
}

/**
 * ¿Ya salió el corte Z de ese día en esta sala?
 *
 * Se le pregunta al ORIGEN y no a `cortes_caja`: la tabla del portal se llena
 * con la captura, que corre después, así que recién cerrado diría «no hay Z»
 * siempre. Medido: La Popular cerró su día a las 19:03:40 del 3-sep y la caja se
 * volvió a abrir a las **19:04:13** — treinta y tres segundos, con el Z ya
 * emitido y todavía sin llegar al portal.
 *
 * `null` = no se pudo comprobar, que NO es «no hay». Quien llama decide: el
 * cierre lo dice como aviso; la apertura, que es lo que hay que frenar, no
 * abre a ciegas.
 */
async function hayZdelDia(cookie: string, dia: string): Promise<boolean | null> {
  try {
    const listado = await (await fetch(CORTE_URL, {
      method: "POST",
      headers: {
        Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: new URLSearchParams({ process: "ok", fecha1: dia, fecha2: dia }).toString(),
      signal: AbortSignal.timeout(45_000),
    })).text();
    return [...listado.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].some(([, tr]) => {
      const tds = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)]
        .map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
      return tds.length >= 8 && tds[5].toUpperCase() === "Z";
    });
  } catch (e) {
    console.error("operar-caja: no se pudo comprobar el Z:", e);
    return null;
  }
}

const dosDecimales = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
const exito = (t: string) => /"typeinfo"\s*:\s*"Success"/i.test(t);

/* ── Lo que puede quedar «en espera» si la caja no contesta (2026-11-03) ──
 *
 * El ingreso común: se anota en el portal y se manda después. NO el anticipo
 * de un apartado (reserva lo apartado según la respuesta), ni la aplicación
 * de una inyección (se confirma cuando la caja acepta), ni el pago de un bono
 * (tiene su propio circuito de «sin confirmar»). Un ingreso con tarjeta o
 * transferencia no viaja a la caja: para él, esperar es no frenar. */
function puedeEsperarALaCaja(accion: string, body: Record<string, unknown>): boolean {
  return accion === "ingreso"
    && !["APARTADO", "APLICA_ANTICIPO", "APLICACION"].includes(String(body.tipo ?? ""))
    // El copago automático no se anota sin caja: se vuelve a pedir al minuto. Y si
    // la caja se corta al mandarlo, queda sin confirmar (nunca «en espera»).
    && body.automatico !== true
    && !String(body.clave_envio ?? "").startsWith("bono-");
}

const AVISO_EN_ESPERA = "La caja no respondió. El ingreso quedó anotado y se manda solo en cuanto la caja responda: no lo repitas.";

/** Una falla del sistema de la caja, para `vigilar_servicios()`. Nunca lanza. */
async function anotarFallaDeLaCaja(
  // deno-lint-ignore no-explicit-any
  supabase: any, empleado: string | null, sala: number,
  accion: string, e: unknown, rescatada: boolean,
): Promise<void> {
  try {
    const { error } = await supabase.from("fallas_de_servicio").insert({
      servicio: "caja", operacion: `operar-caja:${accion}`.slice(0, 80),
      detalle: String((e as Error)?.message ?? e).slice(0, 300),
      rescatada, employee_id: empleado, branch_id: sala,
    });
    if (error) console.error(`[operar-caja] anotando la falla de la caja: ${error.message}`);
  } catch (err) {
    console.error("[operar-caja] anotando la falla de la caja:", err);
  }
}

const MOV_URL = `${BASE}admin_movimiento_caja_dt.php`;

/** El día en El Salvador de un momento; sin momento, hoy. */
const diaDe = (momento: unknown) => {
  const t = Date.parse(String(momento ?? ""));
  return new Date((Number.isFinite(t) ? t : Date.now()) - 6 * 3600_000).toISOString().slice(0, 10);
};

/**
 * ¿La caja ya tiene el movimiento `P{id}` del portal? (2026-10-24)
 *
 * El portal escribe su fila ANTES de mandarla y el concepto viaja con su número
 * adelante. Si la conexión se corta a mitad de la petición, la fila queda sin
 * `erp_movimiento_id` y no se sabe si la caja lo anotó — Salud 3, 23-oct,
 * `connection closed before message completed`. Se le pregunta a la caja EN
 * VIVO (la captura llega con atraso) antes de mandarlo otra vez: mandarlo sin
 * mirar sería cobrarlo dos veces.
 *
 * `null` = no se pudo leer, que NO es «no está». Tampoco lo es una fila que
 * está y cuyo número no se entiende.
 * `hasta`: la caja anota con la fecha en que RECIBE. Un envío de otro día que
 * el del movimiento se busca hasta el día del envío.
 */
async function buscarEnLaCaja(cookie: string, dia: string, idPortal: number, hasta = dia): Promise<{ id: number | null } | null> {
  try {
    const r = await fetch(`${MOV_URL}?fechai=${dia}&fechaf=${hasta < dia ? dia : hasta}&draw=1&start=0&length=1000`, {
      headers: { Cookie: cookie, "X-Requested-With": "XMLHttpRequest" },
      signal: AbortSignal.timeout(45_000),
    });
    const j = await r.json().catch(() => null);
    if (!r.ok || !Array.isArray(j?.data)) return null;
    const filas = j.data as unknown[][];
    const marca = new RegExp(`^P${idPortal}(\\s|$)`);
    const fila = filas.find((f) =>
      marca.test(String(f?.[1] ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").trim()));
    if (fila) {
      const id = Number(String(fila[0] ?? "").replace(/<[^>]+>/g, " ").trim());
      if (Number.isInteger(id) && id > 0) return { id };
      console.error(`[operar-caja] P${idPortal} está en la caja y su número no se entiende: ${String(fila[0]).slice(0, 100)}`);
      return null;
    }
    // Una lista llena puede estar cortada: «no lo vi» no prueba «no está».
    return filas.length >= 1000 ? null : { id: null };
  } catch (e) {
    console.error(`[operar-caja] buscando P${idPortal} en la caja:`, e);
    return null;
  }
}

/**
 * **Cuántos BILLETES hay en el cajón ahora.** Otra pregunta que «Monto
 * Registrado», y la que decide de dónde sale una salida de efectivo.
 *
 * La cuenta NO vive acá: la hace `caja_efectivo_piezas` en la base, y esta
 * función sólo la pide. Es a propósito — `caja_estado` contesta lo mismo por su
 * cuenta cuando la pantalla entra sin raspar el origen, y dos copias de esta
 * aritmética son dos respuestas distintas sobre el mismo cajón.
 *
 * ── Qué le pasa a esa función, y por qué la apertura y no `registrado` ─────
 * El «Monto Registrado» del panel es apertura más las ventas FINALIZADAS del
 * día —medido el 3-sep contra las seis salas, exacto al centavo— y **no cuenta
 * las entradas ni las salidas del cajón**: el residuo de esa medición dio
 * exactamente `entradas − salidas`.
 *
 * O sea que restarle las ventas que no fueron en efectivo dejaba fuera todo lo
 * que el cajón recibe o entrega sin vender: una aplicación de inyección, una
 * prueba de glucosa, el pago de un recibo, un abono a un crédito, una compra
 * urgente. Reportado desde la sala el 4-sep sobre un ingreso de $1.00 que el
 * portal no sumaba. Por eso ahora se manda la APERTURA y la función arma la
 * cuenta con sus piezas:
 *
 *     apertura + ventas en efectivo + ingresos − vales − lo que quedó en bolsas
 *
 * Nada de esto escribe una diferencia en ningún lado: es para decidir de dónde
 * sale la plata, no para corregirle el corte al origen —eso se decidió dejarlo
 * como está—.
 *
 * Vive en el servidor y no en la pantalla porque con llave de servicio no
 * depende del permiso de quien mira: el alcance de `cortes_caja` lo tienen 9 de
 * 24 cargos, y sin él las consultas devuelven cero filas **sin error**, o sea
 * un cajón que parece lleno.
 *
 * Devuelve las piezas además del total: un número que decide dónde está el
 * dinero tiene que poder auditarse sin volver a correr la cuenta — y desde el
 * 4-sep además se MUESTRAN, renglón por renglón, en el panel del día.
 */
async function efectivoEnElCajon(
  // deno-lint-ignore no-explicit-any
  supabase: any, sala: number, dia: string, apertura: number | null,
) {
  /* Las piezas se suman EN LA BASE y no bajando las filas para sumarlas acá.
   * Lo levantó `gate:data` como `sin-paginar` y tenía razón: PostgREST trunca
   * en 1000 filas sin avisar, así que el día que una sala cruce las mil
   * facturas el descuento saldría de menos y el cajón parecería tener MÁS de lo
   * que tiene — la dirección peligrosa. Medido: el máximo por sala y día son
   * 273, o sea que el defecto habría vivido callado hasta el día que sí. */
  const { data, error } = await supabase
    .rpc("caja_efectivo_piezas", {
      p_branch_id: sala, p_dia: dia, p_apertura: apertura ?? 0,
    });

  /* Un error NO se lee como cero. Sin la cuenta, el cajón parecería tener todo
   * lo del día: es la regla de las edge functions —nunca ignorar el `error`— y
   * acá el precio sería mandar a alguien a sacar billetes que no están. Sin
   * poder medirlo, `efectivo: null`, y `null` no es cero: la salida cae a las
   * bolsas, que es lo que se hacía siempre. */
  if (error || !data) {
    console.error(`[operar-caja] efectivo sala=${sala} dia=${dia}: ${error?.message ?? "sin datos"}`);
    return { efectivo: null };
  }

  return {
    efectivo: Number(dosDecimales(Number(data.efectivo ?? 0))),
    efectivo_piezas: data,
  };
}

Deno.serve(conReporte("operar-caja", async (req) => {
  const corsHeaders = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (c: unknown, status = 200) => new Response(JSON.stringify(c), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

  try {
    const body = await req.json().catch(() => ({}));
    const accion = String(body.accion ?? "");
    let sala = Number(body.sala);
    // ⚠️ Esta lista es una PUERTA, no una etiqueta. `aplicar_correccion` estuvo
    // acá antes de existir, y el bloque de CERRAR no era una rama sino la COLA
    // de la función: una acción aceptada y sin implementar caía en él y
    // **cerraba el día**, el único acto irreversible del módulo. Hoy la cola ya
    // no es cola (ver el `if (accion === "cerrar")` de abajo), pero la regla
    // queda: no se agrega un nombre acá hasta que su rama esté escrita.
    // `abono` faltaba desde que se escribió su rama (v2.924.0, 1-sep): el botón
    // salió a producción y esta puerta le contestaba «Acción desconocida» — la
    // rama existía y nunca se alcanzó. Es lo que esta lista tiene de traicionero
    // en el otro sentido: no sólo deja pasar de más, también deja afuera.
    // Y volvió a pasar con `reenviar_a_caja` (2026-11-16): su rama existía desde
    // el 9-nov y esta puerta la rechazaba, así que ni el botón «Mandar a la
    // caja» ni el reenvío automático mandaron nunca nada. Lo destapó un ingreso
    // de $32.89 de Salud 3 que quedó fuera de la caja tras una caída de 4 min.
    if (!["abrir", "iniciar_turno", "ingreso", "salida", "abono", "cerrar", "estado", "corregir",
          "aplicar_correccion", "rechazar_correccion", "rechazar_autorizacion", "enlace_apartado",
          "reenviar_a_caja", "mandar_pendientes"].includes(accion)) {
      return json({ ok: false, error: "Acción desconocida." }, 400);
    }
    /* El copago de Mapfre que anota el servidor (2026-12-24): ver más abajo. */
    const copagoAutomatico = accion === "ingreso" && body.automatico === true && String(body.tipo ?? "") === "MAPFRE";
    if (!Number.isFinite(sala) && !copagoAutomatico) return json({ ok: false, error: "Falta la sucursal." }, 400);

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    /* ── EL CORTE MANDA LO PENDIENTE ANTES DE CORTAR (2026-11-16) ──────────
     *
     * `hacer-corte-caja` pide `mandar_pendientes` justo antes de emitir un
     * corte. Con una persona, viaja SU sesión y pasa por los mismos permisos de
     * abajo. En el cierre automático no hay nadie: entra con el mismo secreto
     * que autoriza a `hacer-corte-caja` (`x-cierre-automatico`, circuito
     * fiscal), y SÓLO para esta acción, que no firma nada a nombre de nadie:
     * cada ingreso viaja a nombre de quien lo anotó. */
    const automatico = accion === "mandar_pendientes" && body.automatico === true;
    /* ── EL ANTICIPO SE APLICA SOLO AL FACTURARSE LA PREVENTA (2026-11-21) ──
     *
     * La R-000177 de Salud 3 se envió a caja, se facturó por el total y quedó
     * «Lista para retirar» cinco días: el cierre por factura no la cerraba
     * porque tenía $3.00 de anticipo sin aplicar, y sólo avisaba «termínala
     * con Retirar». Ahora `preventas_cerrar_facturadas` pide ESTE mismo vale
     * (el de «Retirar») apenas ve la factura. Entra con el secreto del
     * circuito fiscal y sólo para un vale de retiro de una reserva cuya
     * preventa YA está facturada en esta sucursal; firma quien envió la
     * preventa, que es quien la vendió. Lo demás —monto = anticipo en
     * efectivo, una sola vez por reserva— lo frena el mismo camino de abajo. */
    const valeAutomatico = accion === "salida" && body.automatico === true
      && String(body.tipo ?? "") === "APLICA_ANTICIPO";
    if (automatico || valeAutomatico || copagoAutomatico) {
      const secreto = secretoDeCircuito("fiscal");
      if (!secreto || req.headers.get("x-cierre-automatico") !== secreto) {
        return json({ ok: false, error: "UNAUTHORIZED" }, 401);
      }
    }
    let quienDelVale: Awaited<ReturnType<typeof requireActiveEmployeeUser>> = null;
    if (valeAutomatico) {
      const reservaId = Number((body.aplicar as Record<string, unknown> | undefined)?.reserva_id);
      const preventaId = Number(body.preventa_id);
      if (!Number.isInteger(reservaId) || !Number.isInteger(preventaId)) {
        return json({ ok: false, error: "Falta la reserva o la preventa." }, 400);
      }
      const { data: pv, error: errPv } = await supabase.from("preventas")
        .select("id, estado, branch_id, enviada_por, reservas_ids").eq("id", preventaId).maybeSingle();
      if (errPv) return json({ ok: false, error: errPv.message }, 503);
      // Varias reservas de la MISMA factura (2026-12-26): un solo vale por todas.
      const ids = reservasDelVale(reservaId, body.reservas);
      if (!ids) return json({ ok: false, error: "Falta la reserva o la preventa." }, 400);
      const { data: rvs, error: errRv } = await supabase.from("app_reservas")
        .select("id, branch_id, preventa_id").in("id", ids);
      if (errRv) return json({ ok: false, error: errRv.message }, 503);
      if (!pv || !sonDeEsaPreventa(pv, rvs ?? [], ids, sala)) {
        return json({ ok: false, error: "Esa reserva no tiene una preventa facturada en esta sucursal." }, 409);
      }
      const { data: emp, error: errEmp } = await supabase.from("employees")
        .select("id, status, code, name").eq("id", pv.enviada_por).maybeSingle();
      if (errEmp) return json({ ok: false, error: errEmp.message }, 503);
      if (!emp || emp.status !== "ACTIVO") return json({ ok: false, error: "Quien envió la preventa ya no está activo." }, 409);
      quienDelVale = emp as NonNullable<typeof quienDelVale>;
      body.aplicar = { reserva_id: reservaId, otros: ids.filter((i) => i !== reservaId).map((i) => ({ reserva_id: i })) };
    }
    /* ── EL COPAGO DE MAPFRE SE ANOTA SOLO (2026-12-24) ─────────────────────
     *
     * Lo anotaba la pantalla después de cobrar: si la persona salía, se perdía
     * y el corte daba sobrante. Ahora viaja con el cobro y lo pide
     * `confirmar-pendientes-caja` cuando llega la factura. De quien llama sólo
     * se lee el número de la preventa: la sucursal, el monto, la forma de pago
     * y quién cobró salen de la fila, que `copago_mapfre_tomar` aparta en la
     * base (dos a la vez: uno solo sigue). De acá en adelante es el mismo
     * ingreso que se hace a mano, con sus mismos frenos. */
    if (copagoAutomatico) {
      const preventaId = Number(body.preventa_id);
      if (!Number.isInteger(preventaId) || preventaId <= 0) return json({ ok: false, error: "Falta la preventa." }, 400);
      const { data: t, error: errT } = await supabase.rpc("copago_mapfre_tomar", { p_preventa: preventaId });
      if (errT || !t) return json({ ok: false, error: errT?.message || "No se pudo apartar el copago." }, 503);
      if (t.ok !== true) return json({ ok: false, sin_tomar: true, estado: t.estado ?? null, error: t.error }, 409);
      const { data: emp, error: errEmp } = await supabase.from("employees")
        .select("id, status, code, name").eq("id", t.empleado_id).maybeSingle();
      if (errEmp || !emp) return json({ ok: false, error: errEmp?.message || "No se encontró a quien cobró." }, 409);
      quienDelVale = emp as NonNullable<typeof quienDelVale>;
      for (const k of Object.keys(body)) delete body[k];
      Object.assign(body, ingresoDelCopago(t));
      sala = Number(t.branch_id);
    }
    const quienOAuto = automatico ? null : (quienDelVale ?? await requireActiveEmployeeUser(req, supabase));
    if (!automatico && !quienOAuto) return json({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);
    // En `mandar_pendientes` automático `quien` no existe y no se lee: esa
    // acción no usa a quien llama. En el vale automático es quien envió la preventa.
    const quien = quienOAuto as NonNullable<typeof quienOAuto>;
    /* Tres permisos distintos y no uno, porque son tres actos distintos:
     *
     *  · MIRAR el estado lo puede hacer quien ve los cortes (`can_view`).
     *  · ABRIR, anotar o cerrar es operar la caja (`caja_vales` `can_edit`), y
     *    pedir una corrección también: la pide quien anotó.
     *  · APLICAR una corrección es DECIDIRLA, y ésa es la otra persona
     *    (`requests_caja` `can_approve`). Cobrarla con `caja_vales` dejaría que
     *    quien se equivocó se aprobara a sí mismo, que es exactamente lo que la
     *    solicitud existe para impedir. */
    const [modulo, accionDelPermiso]: [string, "can_view" | "can_edit" | "can_approve"] = ["aplicar_correccion", "rechazar_correccion", "rechazar_autorizacion"].includes(accion)
      ? ["requests_caja", "can_approve"]
      : ["caja_vales", accion === "estado" ? "can_view" : "can_edit"];   // `abono` incluido: es un ingreso
    // En automático no hay a quién preguntarle: lo autorizó el secreto de arriba
    // (el vale automático, además, ya comprobó la preventa facturada en esta sala).
    const sinPreguntar = automatico || valeAutomatico || copagoAutomatico;
    const permisoOAuto = sinPreguntar ? null : await permisoDeModulo(supabase, quien.id, modulo, accionDelPermiso);
    const permiso = permisoOAuto as NonNullable<typeof permisoOAuto>;
    if (!sinPreguntar && permiso.roto) return json({ ok: false, error: permiso.roto }, 503);
    if (!sinPreguntar && !permiso.puede) {
      return json({ ok: false, error: ["aplicar_correccion", "rechazar_correccion", "rechazar_autorizacion"].includes(accion)
        ? "No tienes permiso para decidir las correcciones de caja."
        : "No tienes permiso para operar la caja desde el portal." }, 403);
    }
    /* El ALCANCE, que hasta el 31-ago no se miraba en ninguna de las dos
     * functions de caja. `sala` viene del navegador y era lo único que decidía
     * qué caja se abría, se anotaba o se cerraba: quien tuviera el permiso
     * operaba las siete. Y no había cómo acotarlo, porque `caja_vales` estaba
     * declarado `hasScope: false` y la pantalla de permisos ni siquiera ofrecía
     * el selector.
     *
     * `aplicar_correccion` y `corregir` no pasan por acá —van contra un
     * movimiento que se relee de la base, con su propia sala— así que el freno
     * se aplica a lo que sí toca una caja por número de sala. */
    if (!sinPreguntar && !["aplicar_correccion", "corregir", "rechazar_autorizacion"].includes(accion)
        && !permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== sala) {
      return json({ ok: false, error: "Solo puedes operar la caja de tu propia sucursal." }, 403);
    }

    // ── EL ENLACE DE PAGO DE UN APARTADO (reglamento v3, 2026-10-22) ────────
    //
    // La sala no cobra: le manda al cliente un enlace de n1co por el anticipo
    // (o por el encargo confirmado). No toca la caja —el dinero no entra al
    // cajón— y por eso no pide la caja abierta. La base prepara el cobro y, en
    // un apartado nuevo, separa el producto con el plazo de una reserva sin
    // pagar; cuando n1co lo aprueba, `n1co-pagos` lo suma al anticipo. El
    // permiso y la sala ya se miraron arriba (`caja_vales`, su propia sala).
    if (accion === "enlace_apartado") {
      const apartado = (body.apartado && typeof body.apartado === "object") ? body.apartado : null;
      const monto = Math.round(Number(body.monto) * 100) / 100;
      if (!apartado) return json({ ok: false, error: "Falta qué se aparta." }, 400);
      if (!(monto > 0)) return json({ ok: false, error: "Falta cuánto se cobra." }, 400);
      // En preparación (2026-11-10): sin llave de n1co no se aparta nada.
      // (2026-11-30) Mientras el pago en línea está abierto sólo a algunas
      // cuentas (`N1CO_CUENTAS_PRUEBA`), el enlace se puede crear para esos
      // clientes: así se prueba desde la sucursal con dinero real.
      const clienteDelApartado = Number((apartado as Record<string, unknown>).customer_id) || null;
      if (!pasarelaLista(clienteDelApartado)) return json({ ok: false, error: EN_PREPARACION }, 503);
      const { data: prep, error: errPrep } = await supabase.rpc("apartado_enlace_preparar", {
        p_branch_id: sala, p_apartado: apartado, p_monto: monto, p_employee: quien.id,
      });
      if (errPrep || !prep) return json({ ok: false, error: errPrep?.message || "No se pudo preparar el cobro." }, 409);
      const p = prep as { identificador: string; codigo: string; monto: number; detalle?: string; cliente?: string };
      const base = `${Deno.env.get("SUPABASE_URL")}/functions/v1/n1co-pagos`;
      // 24 h para pagar desde el enlace: se manda por WhatsApp y el cliente
      // lo abre cuando puede. El plazo del apartado sin pagar es aparte.
      const enlace = await enlaceGuardado(supabase, p.identificador, () => crearEnlace({
        identificador: p.identificador, monto: Number(p.monto),
        producto: `${p.codigo}: ${p.detalle ?? "Apartado"}`.slice(0, 120),
        descripcion: `Anticipo de ${p.codigo} en Farmacia Salud`,
        urlVuelta: `${base}?ref=${encodeURIComponent(p.identificador)}`, minutos: 24 * 60,
      }));
      if (!enlace) return json({ ok: false, error: "El pago en línea no está disponible ahora. Cóbralo en caja o intenta en un rato." }, 503);
      return json({ ok: true, ...prep, url: enlace.url, prueba: enlace.prueba });
    }

    // ── PEDIR UNA CORRECCIÓN ────────────────────────────────────────────────
    //
    // No toca la caja: crea la solicitud y se acabó. Corregir un movimiento ya
    // escrito es una decisión de otra persona —pedido del usuario— y por eso va
    // por la misma bandeja donde el portal ya resuelve las anulaciones de
    // factura, con su aprobador, sus avisos y su bitácora.
    if (accion === "corregir") {
      const movId = Number(body.movimiento);
      const que = String(body.que ?? "");          // 'ANULAR' | 'MONTO' | 'FORMA'
      const motivo = String(body.motivo ?? "").trim();
      if (!Number.isFinite(movId)) return json({ ok: false, error: "Falta el movimiento." }, 400);
      if (!["ANULAR", "MONTO", "FORMA"].includes(que)) return json({ ok: false, error: "Falta qué corregir." }, 400);
      if (motivo.length < 5) return json({ ok: false, error: "Escribe el motivo." }, 400);

      // El movimiento se RELEE de la base, no se recibe: el navegador manda un
      // id y nada más, así que no puede pedir una corrección sobre un monto que
      // él mismo inventó.
      const { data: mov, error: errMov } = await supabase
        .from("caja_movimientos_portal")
        .select("id, branch_id, tipo, monto, concepto, erp_movimiento_id, anulado_at, bolsa_operacion_id, forma_pago, comprobante_total, apartado_previo")
        .eq("id", movId).maybeSingle();
      if (errMov) throw new Error(`leyendo el movimiento: ${errMov.message}`);
      if (!mov) return json({ ok: false, error: "Ese movimiento no existe." }, 404);
      if (mov.anulado_at) return json({ ok: false, error: "Ese movimiento ya está anulado." }, 409);
      // Con permiso de UNA sala, sólo los movimientos de la propia (2026-10-02).
      // El movimiento se relee de la base, pero nadie comparaba SU sala con la
      // de quien pide: se podía pedir la corrección de un movimiento de otra
      // sucursal. Mismo hueco que `pedir_correccion` en creditos-erp.
      if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== Number(mov.branch_id)) {
        return json({ ok: false, error: "Ese movimiento es de otra sucursal." }, 403);
      }
      /* La parte del cajón de una salida que salió primero de una bolsa no se
       * corrige de monto: el vale dice «$130 de la bolsa + $20 de la caja», y
       * cambiar una mitad deja un vale que no suma. Se anula ENTERA (y al
       * aprobarse se anulan las dos partes) y se vuelve a registrar. */
      if (mov.bolsa_operacion_id && que === "MONTO") {
        return json({ ok: false, error: "Ese movimiento es la parte de la caja de una salida que también sacó de una bolsa. No se le cambia el monto: se anula entera." }, 409);
      }

      // El vale de varios anticipos es la suma exacta de cada uno.
      if (que === "MONTO" && valeDeVarios(mov)) {
        return json({ ok: false, error: "Ese vale es por varios anticipos. No se le cambia el monto: se anula y se hace de nuevo." }, 409);
      }

      /* ── Cambiar CÓMO se pagó (2026-10-17) ──────────────────────────────
       *
       * No es un rótulo: decide si el dinero está en el cajón. De efectivo a
       * tarjeta el ingreso SALE de la caja; de tarjeta a efectivo ENTRA. Por
       * eso va por la misma aprobación que anular, y lo que la sala no puede
       * hacer sola es exactamente eso: mover dinero del esperado.
       *
       * Pasarlo a tarjeta o transferencia exige la foto del comprobante: es
       * lo que quien decide mira, y sin ella se estaría sacando del cajón
       * dinero que nadie prueba que llegó por otra vía. */
      /* El monto nuevo se valida AL PEDIR y no recién al aplicar: una solicitud
       * imposible llegaba a la bandeja, alguien la aprobaba, y fallaba ahí. Y
       * un cobro con tarjeta no puede pasar de su voucher (2026-10-17). */
      if (que === "MONTO") {
        const n = Number(body.monto_nuevo);
        if (!(Number.isFinite(n) && n > 0)) return json({ ok: false, error: "Falta el monto correcto." }, 400);
        if (mov.comprobante_total != null && n > Number(mov.comprobante_total) + 0.004) {
          return json({ ok: false, error: `El comprobante es por $${Number(mov.comprobante_total).toFixed(2)}: el ingreso no puede pasar de eso.` }, 400);
        }
      }

      let formaNueva: string | null = null;
      if (que === "FORMA") {
        formaNueva = String(body.forma_nueva ?? "").toUpperCase();
        if (!["EFECTIVO", "TARJETA", "TRANSFERENCIA"].includes(formaNueva)) {
          return json({ ok: false, error: "Falta la forma de pago correcta." }, 400);
        }
        if (mov.tipo !== "ENTRADA") {
          return json({ ok: false, error: "Una salida siempre es efectivo: lo que se puede cambiar es el monto, o anularla." }, 409);
        }
        if (formaNueva === String(mov.forma_pago ?? "EFECTIVO")) {
          return json({ ok: false, error: "Ese ingreso ya está con esa forma de pago." }, 409);
        }
        if (formaNueva !== "EFECTIVO" && !String(body.foto_url ?? "").trim()) {
          return json({ ok: false, error: "Para pasarlo a tarjeta o transferencia sube la foto del comprobante." }, 400);
        }
      }

      /* Una sola solicitud viva por movimiento. Faltaba (auditado el 2-sep a
       * pedido del usuario): dos personas podían pedir lo mismo, un supervisor
       * aprobar las dos, y la segunda corrección aplicarse sobre un movimiento
       * que la primera ya cambió. La garantía es el índice
       * `approval_requests_un_movimiento_pendiente`; esto da el mensaje. */
      const { data: yaHay, error: errYaHay } = await supabase.from("approval_requests")
        .select("id").eq("type", "CAJA_MOVIMIENTO_CHANGE").eq("status", "PENDING")
        .eq("metadata->>movimiento_portal", String(movId)).maybeSingle();
      if (errYaHay) throw new Error(`buscando solicitudes vivas: ${errYaHay.message}`);
      if (yaHay) {
        return json({ ok: false, error: "Ya hay una solicitud pendiente sobre ese movimiento." }, 409);
      }

      const { data: sol, error: errSol } = await supabase.from("approval_requests").insert({
        type: "CAJA_MOVIMIENTO_CHANGE",
        employee_id: quien.id,
        status: "PENDING",
        note: motivo,
        metadata: {
          movimiento_portal: mov.id, branch_id: mov.branch_id,
          que, monto_actual: mov.monto, monto_nuevo: que === "MONTO" ? Number(body.monto_nuevo) : null,
          concepto: mov.concepto, erp_movimiento_id: mov.erp_movimiento_id,
          // Cómo se pagó, antes y después. Sólo con `FORMA`, pero `forma_actual`
          // siempre: anular un cobro con tarjeta no le quita nada al cajón, y
          // quien decide tiene que saberlo.
          forma_actual: mov.forma_pago ?? "EFECTIVO",
          ...(formaNueva ? {
            forma_nueva: formaNueva,
            foto_nueva: formaNueva !== "EFECTIVO" ? String(body.foto_url).trim() : null,
            comprobante_total_nuevo: formaNueva !== "EFECTIVO" && Number(body.comprobante_total) > 0
              ? Number(body.comprobante_total) : null,
            numero_nuevo: formaNueva !== "EFECTIVO" ? (String(body.boleta ?? "").trim().slice(0, 40) || null) : null,
          } : {}),
        },
      }).select("id").single();
      if (errSol) {
        // 23505: el índice único. Otra persona pidió lo mismo en el medio.
        if (String((errSol as { code?: string }).code) === "23505") {
          return json({ ok: false, error: "Ya hay una solicitud pendiente sobre ese movimiento." }, 409);
        }
        throw new Error(`creando la solicitud: ${errSol.message}`);
      }
      return json({ ok: true, solicitud: sol.id });
    }

    /* ── LA CAJA SIMULADA DEL ENTORNO DE PRUEBAS ───────────────────────────
     *
     * El branch de pruebas NO tiene las credenciales de la caja real, a
     * propósito: un ingreso anotado ahí no puede caer en el cajón de una sala
     * de verdad. Sin ellas, esta función moría al primer `getCortesCreds` y la
     * pantalla de caja no se podía ni abrir — o sea que nada de lo que pasa al
     * anotar un ingreso se podía probar antes de producción.
     *
     * Dos condiciones, y las dos hacen falta: que falte la credencial Y que la
     * base no sea la de producción. Si un día producción pierde el secreto, la
     * segunda condición hace que falle como siempre en vez de «anotar» en una
     * caja de mentira — que sería plata que el portal cree en el cajón y la
     * caja nunca vio.
     *
     * Simula sólo MIRAR y anotar un INGRESO. Abrir, cortar, cerrar o sacar
     * plata se rechazan: no hay nada que probar ahí sin la caja de verdad. */
    const cajaSimulada = !Deno.env.get("ERP_CORTES_CREDS")
      && !String(Deno.env.get("SUPABASE_URL") ?? "").includes(REF_PRODUCCION);
    // Sólo en pruebas: una caja que falla a pedido (ver `buscarCajaParaPrueba`).
    const simular = cajaSimulada && body.simular && typeof body.simular === "object"
      ? body.simular as Record<string, unknown> : null;
    // Corregir también (2026-10-17): pedir y aplicar una corrección sobre un
    // ingreso de prueba no toca nada real, y es justo lo que hay que poder
    // probar del cobro con tarjeta.
    // Y el vale del retiro de lo apartado (2026-10-20): es la salida que hay
    // que poder probar del retiro al contado.
    /* La pantalla vieja de producción crea la clave al ABRIR el diálogo: si
     * se aprieta «Guardar» otra vez, vuelve la misma clave y contesta lo mismo.
     * Lo que ya quedó anulado se anota de nuevo desde cero (Revisión,
     * 2026-12-21). La app se reconoce por el cliente que manda. */
    const desdeLaApp = /react-native|expo|okhttp|cfnetwork|darwin/i.test(
      `${req.headers.get("x-client-info") ?? ""} ${req.headers.get("user-agent") ?? ""}`);
    const anotarDeNuevo = desdeLaApp ? "Sal y vuelve a entrar, y anótala de nuevo." : "Cierra esta ventana y anótala de nuevo.";
    const valeDeRetiro = accion === "salida" && String(body.tipo ?? "") === "APLICA_ANTICIPO";
    if (cajaSimulada && !valeDeRetiro && !(simular && accion === "salida") && !["estado", "ingreso", "corregir", "aplicar_correccion", "rechazar_correccion", "rechazar_autorizacion", "mandar_pendientes"].includes(accion)) {
      return json({ ok: false, error: "En el entorno de pruebas la caja es simulada: sólo se puede mirar, anotar ingresos y corregirlos." }, 409);
    }

    let cookie = "";
    // La caja no contestó y el ingreso se anota «en espera» (ver abajo).
    let cajaEnEspera = false;
    let estado: Awaited<ReturnType<typeof estadoDeLaCaja>>;
    let entrada = { branchId: sala, erpId: 0, username: "", password: "" } as ErpBranchEntry;
    if (cajaSimulada) {
      estado = {
        abierta: true, turnoCorriendo: true, idCaja: "PRUEBAS", idDetalle: null,
        aper: "0", emp: "0", turno: "1", idEmple: "0",
        registrado: null, apertura: 0, desde: null, abiertaEl: null,
      };
    } else {
      const deLaSala = (await sucursalesConCaja(supabase, sala)).find((e) => e.branchId === sala);
      if (!deLaSala) return json({ ok: false, error: "Esa sucursal no está configurada." }, 400);
      entrada = deLaSala;
      const { username, password } = getCortesCreds();
      try {
        cookie = await getSessionCookie(username, password);
        await abrirSala(cookie, entrada.erpId);
        estado = await estadoDeLaCaja(cookie);
      } catch (e) {
        /* ── LA CAJA NO CONTESTA: el ingreso entra igual (2026-11-03) ────────
         *
         * Antes, cualquier acción moría acá con un 500 — también un cobro con
         * tarjeta, que ni siquiera viaja a la caja. Un ingreso común se anota
         * en el portal sin número de la caja («en espera») y el equipo que lo
         * anotó lo manda solo en cuanto la caja responde (`reenviar_a_caja`,
         * que mira la caja por `P{id}` antes de mandarlo). Si a los 20 minutos
         * no llegó, `vigilar_servicios()` avisa a Alertas Técnicas.
         *
         * Sólo el ingreso común (`puedeEsperarALaCaja`): el anticipo de un
         * apartado, la aplicación de una inyección y el pago de un bono
         * dependen de la respuesta de la caja para lo que hacen después. La
         * apertura sale del espejo (`cortes_caja_aperturas`), y sólo si es la
         * de HOY: si no, no se anota nada y se dice (`_shared/cajaSinResponder.ts`). */
        const puede = puedeEsperarALaCaja(accion, body);
        let sinResponder: ReturnType<typeof cajaSinResponder> | null = null;
        if (puede) {
          const claveIngreso = String(body.clave_envio ?? "").trim().slice(0, 100);
          const { data: ap, error: errAp } = await supabase.from("cortes_caja_aperturas")
            .select("erp_apertura_id, abierta_el").eq("branch_id", sala).is("cerrada_at", null)
            .order("abierta_el", { ascending: false }).limit(1);
          if (errAp) console.error(`[operar-caja] sin caja sala=${sala}: apertura: ${errAp.message}`);
          const { data: filaYa, error: errFilaYa } = claveIngreso
            ? await supabase.from("caja_movimientos_portal")
              .select("id, anulado_at, erp_movimiento_id, forma_pago").eq("clave_envio", claveIngreso).maybeSingle()
            : { data: null, error: null };
          if (errFilaYa) console.error(`[operar-caja] sin caja sala=${sala}: clave: ${errFilaYa.message}`);
          sinResponder = cajaSinResponder({
            fila: filaYa, errFila: !!errFilaYa, apertura: ap?.[0] ?? null, errApertura: !!errAp,
            hoy: diaDe(null), avisoEnEspera: AVISO_EN_ESPERA,
          });
        }
        // «Rescatada»: nadie quedó frenado — el ingreso entra en espera, o es
        // el reenvío automático de uno que ya está anotado.
        await anotarFallaDeLaCaja(supabase, quienOAuto?.id ?? null, sala, accion, e,
          (sinResponder !== null && (sinResponder.que === "esperar" || sinResponder.cuerpo.ok === true))
            || copagoAutomatico || ["reenviar_a_caja", "mandar_pendientes"].includes(accion));
        if (copagoAutomatico) return json({ ok: false, error: "La caja no contestó. Se vuelve a intentar solo." }, 409);
        /* La caja no contesta ni para entrar, y la clave YA tiene fila (F4,
         * 2026-12-21): es el reintento de algo que quedó sin confirmar. Un 500
         * genérico haría que la pantalla lo diera por perdido; se dice que
         * sigue sin saberse, con su movimiento. */
        if (!puede) {
          const claveYa = String(body.clave_envio ?? "").trim().slice(0, 100);
          if (claveYa && ["ingreso", "salida", "abono"].includes(accion)) {
            const { data: ya, error: errYa } = await supabase.from("caja_movimientos_portal")
              .select("id, tipo, anulado_at, erp_movimiento_id").eq("clave_envio", claveYa).maybeSingle();
            if (!errYa && ya && !ya.anulado_at && !ya.erp_movimiento_id) {
              return json({ ok: false, sin_confirmar: true, movimiento_del_portal: ya.id,
                error: "No se pudo revisar la caja. Vuelve a guardarlo en un minuto: si ya se hizo, no se repite." }, 503);
            }
          }
          throw e;
        }
        if (!sinResponder) throw e;
        if (sinResponder.que === "contestar") return json(sinResponder.cuerpo, sinResponder.status);
        cajaEnEspera = true;
        estado = {
          abierta: true, turnoCorriendo: true, idCaja: "EN_ESPERA", idDetalle: null,
          aper: sinResponder.aper, emp: "", turno: "", idEmple: "",
          registrado: null, apertura: null, desde: null, abiertaEl: sinResponder.dia,
        };
      }
    }

    // El día que la caja tiene abierto: el de la apertura VIVA, no el del reloj
    // ni «la última sin cerrar» del espejo (ver `_shared/diaDeCaja.ts`).
    const diaAbierto = await diaDeCaja(supabase, sala, estado);

    // Los cortes del día que la caja tiene abierto. La pantalla los necesita
    // para no ofrecer el cierre cuando no hay ninguno: el candado de verdad está
    // abajo, en la acción de cerrar, pero enterarse recién ahí —después de leer
    // el aviso y escribir la palabra— es hacer perder el tiempo por una
    // condición que ya se conocía al pintar.
    const { data: cortesDelDia, error: errCortes } = await supabase
      .from("cortes_caja")
      // Con las piezas del juez (`diferenciaDelCorte`): esta lista es la base
      // del tramo para quien no ve el módulo de cortes, y sin ellas el juez cae
      // a `diferencia_erp`, la cifra cruda del origen. Mismo cambio que
      // `caja_estado` — las dos contestan la misma lista.
      // En UN literal y no concatenado: con `+` el tipo es `string` y supabase-js
      // no puede leer las columnas (las filas salen `GenericStringError`).
      .select("id, tipo, hora, total_declarado, esperado, diferencia_erp, estado, tk_subtotal, tk_vales, tk_total_caja, tk_cobros_credito, cobros_portal_efectivo, efectivo_otro_corte, explicado_causa")
      .eq("branch_id", sala).eq("fecha", diaAbierto)
      .order("hora", { ascending: true });
    // Un error acá NO se puede leer como «no hay cortes»: sería ofrecer el
    // cierre justo cuando no se pudo comprobar que hubiera alguno.
    if (errCortes) throw new Error(`revisando los cortes del día: ${errCortes.message}`);

    /* ── Un ingreso en efectivo que quedó SIN número de la caja (2026-10-24) ──
     *
     * Pasa cuando la conexión se corta después de escribir la fila del portal:
     * el portal cuenta el efectivo y la caja puede no tenerlo. Antes nadie lo
     * resolvía: el reintento contestaba «ya estaba» sin mirar, la anulación
     * decía «nunca llegó, no hay nada que corregir», y el dólar fantasma de
     * Salud 3 frenó el cierre automático del 23-oct.
     *
     * Se le pregunta a la caja si lo tiene (por `P{id}`): si está, sólo se liga
     * el número; si no, se manda ahora. Ingresos (también el anticipo de un
     * apartado) y salidas (también la parte del cajón de una salida mixta);
     * el vale del retiro de lo apartado sólo se mira, nunca se reenvía; el pago
     * de un bono tiene su propio circuito. Sólo del día que la caja tiene
     * abierto: meter hoy el efectivo de un día cerrado inflaría el esperado de
     * un día que no lo recibió. */
    /* El vale del retiro que la caja no tiene: se anula y lo apartado vuelve.
     * Vivo, su índice único trabaría la reserva para siempre. */
    const anularValeSinSalida = async (movId: number, motivo: string) => {
      const { error: errSu } = await supabase.from("apartado_aplicaciones").delete().eq("movimiento_id", movId);
      if (errSu) console.error(`[operar-caja] retiro fila=${movId}: soltar: ${errSu.message}`);
      const { error: errAn } = await supabase.from("caja_movimientos_portal")
        .update({ anulado_at: new Date().toISOString(), anulado_motivo: motivo, clave_envio: null, updated_at: new Date().toISOString() })
        .eq("id", movId);
      if (errAn) console.error(`[operar-caja] retiro fila=${movId}: anular: ${errAn.message}`);
    };

    /* ── Sólo en pruebas: una caja que falla a pedido ─────────────────────
     * En el entorno de pruebas no hay caja (`cajaSimulada`), así que el corte
     * de la red no se puede provocar. `body.simular` lo provoca SÓLO ahí:
     *   simular.caja = "timeout"          → el envío lanza como un corte;
 *   simular.caja = "rechazo"          → la caja contesta que no;
     *   simular.visto = "si" | "no" | "?" → lo que contesta la búsqueda de P{id}.
     * En producción `cajaSimulada` es falso y nada de esto existe. */
    const buscarCajaParaPrueba = async (mov: Record<string, unknown>): Promise<{ id: number | null } | null | undefined> => {
      if (!simular) return undefined;
      const v = String(simular.visto ?? "no");
      return v === "si" ? { id: 900000 + Number(mov.id) } : v === "?" ? null : { id: null };
    };
    const enviarALaCajaParaPrueba = async (mov: Record<string, unknown>): Promise<{ status: number; texto: string } | undefined> => {
      if (!simular) return undefined;
      if (simular.caja === "timeout") throw new Error("simulado: la caja no contestó");
      if (simular.caja === "rechazo") return { status: 200, texto: JSON.stringify({ typeinfo: "Error", msg: "simulado: la caja no lo aceptó" }) };
      if (simular.caja === "ilegible") return { status: 502, texto: "<html><body>502 Bad Gateway</body></html>" };
      return { status: 200, texto: JSON.stringify({ typeinfo: "Success", id_mov: 800000 + Number(mov.id) }) };
    };
    /* Un pedido a la caja con su código HTTP: sin él no se distingue un rechazo
     * de una página de error (ver `clasificarRespuesta`). */
    const pedirALaCaja = async (url: string, campos: Record<string, string>): Promise<{ status: number; texto: string }> => {
      const r = await fetch(url, {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest" },
        body: new URLSearchParams(campos).toString(),
        signal: AbortSignal.timeout(45_000),
      });
      return { status: r.status, texto: await r.text() };
    };
    /* Lo que no es ni éxito ni un rechazo claro es «no se sabe»: se lanza, y el
     * que llama lo trata como un corte de la red (mira la caja por `P{id}`). */
    const exigirRespuestaLegible = (rr: { status: number; texto: string }) => {
      if (!exito(rr.texto) && clasificarRespuesta(rr.status, rr.texto) !== "rechazo") {
        throw new Error(`respuesta ilegible de la caja (HTTP ${rr.status}): ${rr.texto.slice(0, 200)}`);
      }
      return rr.texto;
    };

    /* La parte de la BOLSA de una mixta cuya parte de caja seguro no salió
     * (2026-12-21, decisión de Integración): se anula aquí, en la misma
     * operación, para no depender de que alguien abra la pantalla. Por el
     * núcleo de la base, el mismo de `anular_salida_de_bolsa`, que deja su
     * evento en `bolsas_eventos`; además queda en `audit_logs`. Idempotente:
     * si la pantalla ya la anuló, no hace nada. Nunca lanza. */
    type ParteDeBolsa = { anulada: boolean; texto: string } | null;
    /** Lo que se contesta de la bolsa: siempre explícito si la salida traía una. */
    const deLaBolsa = (b: ParteDeBolsa | undefined) =>
      b ? { bolsa_anulada: b.anulada, ...(b.anulada ? {} : { bolsa_sin_anular: true as const }) } : {};
    const anularBolsaQueNoSalio = async (opId: unknown, movId: number | null, motivo = "La caja no aceptó la salida: no salió dinero."): Promise<ParteDeBolsa> => {
      // `null` = la salida no traía bolsa. Si quedó SIN anular, `texto` lo dice
      // y aquí se avisa a quien recibe los avisos de cortes de esa sucursal.
      const op = Number(opId);
      if (!opId || !Number.isFinite(op)) return null;
      const { data: ya, error: errYa } = await supabase.from("bolsas_operaciones")
        .select("anulada_at").eq("id", op).maybeSingle();
      let errAn: { message: string } | null = errYa ? { message: `leer: ${errYa.message}` } : null;
      if (!errAn && ya?.anulada_at) return { anulada: true, texto: "" };
      if (!errAn && !ya) return null;
      const por = (quienOAuto as { id?: string } | null)?.id ?? null;
      if (!errAn) {
        const { error } = await supabase.rpc("bolsa_anular_operacion_nucleo", {
          p_operacion_id: op, p_motivo: motivo, p_por: por });
        // La pantalla pudo anularla entre la lectura y aquí: eso es éxito.
        if (error && !/ya está anulada/i.test(error.message)) errAn = error;
      }
      if (errAn) console.error(`[operar-caja] bolsa ${op} (mov ${movId}): anular: ${errAn.message}`);
      const { error: errLog } = await supabase.from("audit_logs").insert({
        action: "CAJA_BOLSA_ANULADA_SIN_SALIDA", target_id: String(op), user_id: por, user_name: por ? null : "Sistema",
        source: "SYSTEM", severity: errAn ? "CRITICAL" : "WARNING", branch_id: sala,
        details: { movimiento_del_portal: movId, operacion_bolsa: op, anulada: !errAn, error: errAn?.message ?? null },
      });
      if (errLog) console.error(`[operar-caja] bolsa ${op}: bitácora: ${errLog.message}`);
      if (!errAn) return { anulada: true, texto: "" };
      const { data: dest, error: errDest } = await supabase.rpc("destinatarios_de_cortes", { p_branch_id: sala });
      if (errDest) console.error(`[operar-caja] bolsa ${op}: destinatarios del aviso: ${errDest.message}`);
      let avisado = false;
      if (Array.isArray(dest) && dest.length) {
        const { data: suc, error: errSuc } = await supabase.from("branches").select("name").eq("id", sala).maybeSingle();
        if (errSuc) console.error(`[operar-caja] bolsa ${op}: nombre de la sucursal: ${errSuc.message}`);
        const { error: errAviso } = await supabase.rpc("notify_employees", {
          p_recipients: dest, p_type: "CAJA_BOLSA",
          p_title: `${suc?.name ?? "Una sucursal"}: una salida de bolsa quedó sin anular`,
          p_body: "La caja no aceptó la salida y no salió dinero, pero la parte de la bolsa no se pudo anular. Revísala en Bolsas de efectivo.",
          p_link: "/bolsas", p_metadata: { origen: "bolsa-sin-anular", operacion_bolsa: op, movimiento_del_portal: movId },
          p_push: true, p_branch_id: sala,
        });
        if (errAviso) console.error(`[operar-caja] bolsa ${op}: aviso: ${errAviso.message}`);
        else avisado = true;
      }
      // Sólo se dice «ya se avisó» si el aviso salió (Revisión P3).
      return { anulada: false, texto: avisado
        ? " La parte de la bolsa no se pudo anular: ya se avisó a tu jefe de sucursal."
        : " La parte de la bolsa no se pudo anular: avísale a tu jefe de sucursal." };
    };

    /* Suelta el reclamo de 90 s cuando NO se mandó nada (no se pudo mirar la
     * caja, o la caja contestó que no): el siguiente intento no tiene por qué
     * esperar. Si el envío se cortó, el reclamo se queda. */
    const soltarReclamo = async (movId: number) => {
      const { error } = await supabase.from("caja_movimientos_portal")
        .update({ envio_intentado_at: null }).eq("id", movId).is("erp_movimiento_id", null);
      if (error) console.error(`[operar-caja] mov=${movId}: soltar el reclamo: ${error.message}`);
    };

    /** Suelta el reclamo devolviendo el intento que ya había: la duda sigue. */
    const devolverIntento = async (movId: number, valor: string | null) => {
      const { error } = await supabase.from("caja_movimientos_portal")
        .update({ envio_intentado_at: valor }).eq("id", movId).is("erp_movimiento_id", null);
      if (error) console.error(`[operar-caja] mov=${movId}: devolver el intento: ${error.message}`);
    };

    const resolverSinNumero = async (mov: Record<string, unknown>):
      Promise<{ ok: true; idMov: number | null; reenviado: boolean } | { ok: false; status: number; error: string; sabido?: true; no_salio?: true; bolsa?: ParteDeBolsa }> => {
      /* Qué se reconcilia (Revisión, 2026-12-21): el ingreso común, el
       * anticipo de un apartado (APARTADO: sin esto el corte y el cierre
       * quedaban frenados sin salida) y la SALIDA, incluida la parte del cajón
       * de una salida mixta. El pago de un bono sigue con su circuito propio.
       * El vale del retiro de lo apartado sólo se MIRA, nunca se reenvía:
       * si la caja no lo tiene, se anula y se suelta lo apartado. */
      const esSalida = mov.tipo === "SALIDA";
      const esValeDeRetiro = esSalida && String(mov.tipo_codigo ?? "") === "APLICA_ANTICIPO";
      if ((mov.tipo !== "ENTRADA" && !esSalida) || String(mov.clave_envio ?? "").startsWith("bono-")) {
        return { ok: false, status: 409, error: "Ese movimiento no llegó a confirmarse en la caja. Revisa en la caja si está antes de repetirlo." };
      }
      if (String(mov.erp_apertura_id ?? "") !== String(estado.aper ?? "")) {
        return { ok: false, status: 409, error: esSalida
          ? "Esa salida no llegó a confirmarse en la caja y su día ya se cerró. Revisa en la caja si salió."
          : "Ese ingreso no llegó a la caja y su día ya se cerró: no se puede meter en la caja de hoy." };
      }
      /* Se RECLAMA antes de mirar (2026-11-03): ahora un ingreso en espera lo
       * reenvía solo el equipo que lo anotó, y con dos pestañas —o el botón
       * «Mandar a la caja» al mismo tiempo— las dos mirarían la caja, las dos
       * verían «no está» y las dos lo mandarían. El reclamo dura 90 s: más que
       * un envío completo (login + 45 s), y si quien lo reclamó se cayó, el
       * siguiente intento lo retoma. */
      const hace90 = new Date(Date.now() - 90_000).toISOString();
      const { data: reclamo, error: errReclamo } = await supabase.from("caja_movimientos_portal")
        .update({ envio_intentado_at: new Date().toISOString() })
        .eq("id", mov.id as number).is("erp_movimiento_id", null)
        .or(`envio_intentado_at.is.null,envio_intentado_at.lt.${hace90}`)
        .select("id");
      if (errReclamo) {
        console.error(`[operar-caja] sin número mov=${mov.id}: reclamar: ${errReclamo.message}`);
        return { ok: false, status: 503, error: "No se pudo revisar el ingreso. Vuelve a intentarlo en un momento." };
      }
      if (!reclamo?.length) {
        return { ok: false, status: 409, error: "Ese movimiento se está mandando a la caja en este momento. Espera un minuto." };
      }
      const vistoEnPrueba = await buscarCajaParaPrueba(mov);
      const visto = vistoEnPrueba !== undefined ? vistoEnPrueba : await buscarEnLaCaja(cookie, String(mov.fecha), Number(mov.id));
      if (!visto) {
        await soltarReclamo(Number(mov.id));
        return { ok: false, status: 503, error: "No se pudo revisar la caja. Vuelve a intentarlo en un momento." };
      }
      let idMov = visto.id;
      let reenviado = false;
      if (!idMov && esValeDeRetiro) {
        // La caja NO lo tiene: el vale no salió. Se anula y lo apartado vuelve.
        await anularValeSinSalida(Number(mov.id), "La caja no tiene el vale");
        return { ok: false, status: 409, sabido: true, no_salio: true, error: `Ese vale no llegó a la caja: no salió dinero. ${anotarDeNuevo}` };
      }
      if (!idMov && esSalida) {
        let recibe = String(mov.recibido_texto ?? "");
        if (!recibe && mov.recibido_por) {
          const { data: rec, error: errRec } = await supabase.from("employees")
            .select("name").eq("id", mov.recibido_por as string).maybeSingle();
          if (errRec) {
            console.error(`[operar-caja] sin número mov=${mov.id}: quién recibe: ${errRec.message}`);
            await soltarReclamo(Number(mov.id));
            return { ok: false, status: 503, error: "No se pudo leer quién recibió la salida. Vuelve a intentarlo." };
          }
          recibe = String(rec?.name ?? "");
        }
        /* Un corte en el reenvío (Revisión F4, 2026-12-21) es otra vez «no se
         * sabe»: el reclamo de 90 s se queda —no se suelta— y el siguiente
         * intento vuelve a mirar la caja antes de mandar. */
        let r = "";
        try {
        r = exigirRespuestaLegible((await enviarALaCajaParaPrueba(mov)) ?? await pedirALaCaja(SALIDA, {
            process: "salida", id_apertura: estado.aper!, id_empleado: estado.emp!,
            turno: estado.turno!, monto: dosDecimales(Number(mov.monto)),
            concepto: `P${mov.id} ${mov.concepto}`.slice(0, 50),
            proveedor: "", tipo_doc: "", n_doc: String(mov.numero_boleta ?? ""),
            recibe: recibe.slice(0, 60), id_tipo: ID_TIPO,
          }));
        } catch (e) {
          console.error(`[operar-caja] sin número mov=${mov.id}: salida sin respuesta: ${String((e as Error)?.message ?? e)}`);
          return { ok: false, status: 504,
            error: "La caja no contestó y no se sabe si la salida se hizo. Vuelve a intentarlo en un minuto: el portal revisa la caja antes de mandarla." };
        }
        if (!exito(r)) {
          console.error(`[operar-caja] sin número mov=${mov.id}: salida en caja: ${r.slice(0, 1000)}`);
          /* Se miró, no estaba, se mandó y la caja dijo que no: seguro no
           * salió. Se anula —con su bolsa, si es mixta— y se dice `no_salio`. */
          const { data: an, error: errAnR } = await supabase.from("caja_movimientos_portal")
            .update({ anulado_at: new Date().toISOString(), anulado_motivo: "La caja no aceptó la salida", updated_at: new Date().toISOString() })
            .eq("id", mov.id as number).is("erp_movimiento_id", null).is("anulado_at", null).select("id");
          if (errAnR || !an?.length) {
            if (errAnR) console.error(`[operar-caja] sin número mov=${mov.id}: anular tras el rechazo: ${errAnR.message}`);
            await soltarReclamo(Number(mov.id));
            return { ok: false, status: 502, error: "La caja no aceptó la salida. Vuelve a intentarlo; si sigue igual, avisa a Soporte." };
          }
          const sinAnular = await anularBolsaQueNoSalio(mov.bolsa_operacion_id, Number(mov.id));
          return { ok: false, status: 409, sabido: true, no_salio: true, bolsa: sinAnular,
            error: `La caja no aceptó la salida: no salió dinero. ${anotarDeNuevo}${sinAnular?.texto ?? ""}` };
        }
        try { idMov = Number(JSON.parse(r)?.id_mov) || null; } catch { idMov = null; }
        reenviado = true;
      }
      if (!idMov && !esSalida) {
        const { data: autor, error: errAutor } = await supabase.from("employees")
          .select("code").eq("id", mov.registrado_por as string).maybeSingle();
        // Sin el código el ingreso entraría a nombre de nadie: se frena antes
        // de tocar la caja.
        if (errAutor) {
          console.error(`[operar-caja] sin número mov=${mov.id}: autor: ${errAutor.message}`);
          await soltarReclamo(Number(mov.id));
          return { ok: false, status: 503, error: "No se pudo leer quién anotó el ingreso. Vuelve a intentarlo." };
        }
        let r = "";
        try {
        r = exigirRespuestaLegible((await enviarALaCajaParaPrueba(mov)) ?? await pedirALaCaja(INGRESO, {
            process: "ingreso", id_apertura: estado.aper!, id_empleado: estado.emp!,
            turno: estado.turno!, monto: dosDecimales(Number(mov.monto)),
            concepto: `P${mov.id} ${mov.concepto}`.slice(0, 50), id_tipo: ID_TIPO,
            // A nombre de quien lo ANOTÓ, no de quien lo reintenta.
            codigo_vendedor: String(autor?.code ?? ""),
          }));
        } catch (e) {
          console.error(`[operar-caja] sin número mov=${mov.id}: ingreso sin respuesta: ${String((e as Error)?.message ?? e)}`);
          return { ok: false, status: 504,
            error: "La caja no contestó y no se sabe si el ingreso entró. Vuelve a intentarlo en un minuto: el portal revisa la caja antes de mandarlo." };
        }
        if (!exito(r)) {
          console.error(`[operar-caja] sin número mov=${mov.id}: ingreso en caja: ${r.slice(0, 1000)}`);
          await soltarReclamo(Number(mov.id));
          return { ok: false, status: 502, error: "La caja no aceptó el ingreso. Vuelve a intentarlo; si sigue igual, avisa a Soporte." };
        }
        try { idMov = Number(JSON.parse(r)?.id_mov) || null; } catch { idMov = null; }
        reenviado = true;
      }
      // Sin el número la fila sigue «sin llegar», y el próximo intento lo
      // encuentra en la caja por su `P{id}`: no se manda dos veces.
      if (idMov) {
        const { error: errLigar } = await supabase.from("caja_movimientos_portal")
          .update({ erp_movimiento_id: idMov, updated_at: new Date().toISOString() })
          .eq("id", mov.id as number).is("erp_movimiento_id", null);
        if (errLigar) console.error(`[operar-caja] sin número mov=${mov.id}: ligar ${idMov}: ${errLigar.message}`);
      }
      // El vale del retiro que sí salió: lo apartado queda entregado.
      if (esValeDeRetiro && idMov) {
        // Todo lo que lleva el vale, sea uno o varios.
        const { data: ent, error: errEnt } = await supabase.rpc("apartados_entregar_vale", { p_movimiento: mov.id, p_employee: mov.registrado_por });
        if (errEnt || ent?.sin_entregar?.length) {
          console.error(`[operar-caja] sin número mov=${mov.id}: entregar: ${errEnt?.message ?? JSON.stringify(ent.sin_entregar)}`);
        }
      }
      // Las aplicaciones de inyección nacen sin confirmar y se confirman cuando
      // la caja aceptó — que es ahora.
      const { error: errConf } = await supabase.from("inyeccion_aplicaciones")
        .update({ confirmada: true }).eq("cobro_id", mov.id as number).eq("confirmada", false);
      if (errConf) console.error(`[operar-caja] sin número mov=${mov.id}: confirmar aplicaciones: ${errConf.message}`);
      console.log(`[operar-caja] sin número mov=${mov.id}: ${reenviado ? "mandado" : "ya estaba"} en la caja (${idMov ?? "sin número"})`);
      return { ok: true, idMov, reenviado };
    };

    /* «Mandar a la caja» desde la lista del día: el mismo juez que el reintento. */
    if (accion === "reenviar_a_caja") {
      const { data: mov, error: errMov } = await supabase.from("caja_movimientos_portal")
        .select("*").eq("id", Number(body.movimiento)).maybeSingle();
      if (errMov) throw new Error(`leyendo el movimiento: ${errMov.message}`);
      if (!mov || mov.branch_id !== sala) return json({ ok: false, error: "Ese movimiento no es de esta sucursal." }, 404);
      if (mov.anulado_at) return json({ ok: false, error: "Ese movimiento está anulado." }, 409);
      if (mov.erp_movimiento_id) return json({ ok: true, movimiento_del_portal: mov.id, movimiento_en_caja: mov.erp_movimiento_id, repetido: true });
      if (String(mov.forma_pago ?? "EFECTIVO") !== "EFECTIVO") {
        return json({ ok: false, error: "Ese ingreso no es en efectivo: no va a la caja." }, 409);
      }
      if (cajaSimulada && !simular) return json({ ok: false, error: "En el entorno de pruebas la caja es simulada." }, 409);
      const r = await resolverSinNumero(mov);
      if (!r.ok) return json({ ok: false, ...(r.no_salio ? { no_salio: true, ...deLaBolsa(r.bolsa) } : r.sabido ? {} : { sin_confirmar: true }), movimiento_del_portal: mov.id, error: r.error }, r.status);
      return json({ ok: true, movimiento_del_portal: mov.id, movimiento_en_caja: r.idMov, reenviado: r.reenviado });
    }

    /* ── MANDAR TODO LO PENDIENTE DE UNA VEZ (2026-11-16) ─────────────────
     *
     * Decisión del usuario: «no debe quedar nada pendiente nunca … verificar lo
     * pendiente y enviarlo de un solo». Lo pide `hacer-corte-caja` antes de
     * cada corte y cierre —también el automático—, y si algo no entra, el corte
     * frena con la lista.
     *
     * Son los ingresos en EFECTIVO de la apertura viva que quedaron sin número
     * de la caja (los de tarjeta y transferencia no van a la caja). Cada uno
     * pasa por `resolverSinNumero`, el MISMO juez de «Mandar a la caja»: lo
     * reclama 90 s, lo busca en la caja por `P{id}` y sólo lo manda si no está.
     * No se reescribe aquí ninguna regla de envío: dos copias de cómo se manda
     * plata a la caja son dos respuestas distintas el día que una cambie.
     *
     * Uno por uno y en orden: la caja es lenta y un envío en paralelo pelearía
     * por la misma sesión. La lista es corta por construcción (2 en 90 días al
     * escribir esto); el tope de 30 es sólo para no pasarse del tiempo de vida
     * de la función si algún día se juntan muchos — los que queden los vuelve a
     * pedir el siguiente intento. */
    if (accion === "mandar_pendientes") {
      if (cajaSimulada && !simular) return json({ ok: true, pendientes: 0, mandados: [], fallidos: [] });
      if (!estado.abierta || !estado.aper) return json({ ok: true, pendientes: 0, mandados: [], fallidos: [], sin_caja_abierta: true });
      const { data: pend, error: errPend } = await supabase.from("caja_movimientos_portal")
        .select("*")
        // La salida sin número también (Revisión, 2026-12-21): el mismo juez la
        // busca en la caja y sólo la manda si no está; un vale del retiro sólo
        // se mira.
        .eq("branch_id", sala).in("tipo", ["ENTRADA", "SALIDA"])
        .is("anulado_at", null).is("erp_movimiento_id", null)
        .eq("erp_apertura_id", Number(estado.aper))
        .or("forma_pago.is.null,forma_pago.eq.EFECTIVO")
        .order("id", { ascending: true }).limit(30);
      if (errPend) throw new Error(`leyendo los movimientos pendientes: ${errPend.message}`);
      const mandados: { id: number; movimiento_en_caja: number | null; reenviado: boolean; no_salio?: true; bolsa_anulada?: boolean; bolsa_sin_anular?: true }[] = [];
      const fallidos: { id: number; monto: number; concepto: string; error: string }[] = [];
      for (const mov of pend ?? []) {
        const r = await resolverSinNumero(mov);
        if (r.ok) mandados.push({ id: mov.id, movimiento_en_caja: r.idMov, reenviado: r.reenviado });
        // Lo que seguro no salió ya quedó anulado: no frena el corte.
        else if (r.no_salio) mandados.push({ id: mov.id, movimiento_en_caja: null, reenviado: false, no_salio: true, ...deLaBolsa(r.bolsa) });
        else fallidos.push({ id: mov.id, monto: Number(mov.monto), concepto: String(mov.concepto ?? ""), error: r.error });
      }
      console.log(`[operar-caja] mandar_pendientes sala=${sala}${automatico ? " (cierre automático)" : ""}: `
        + `${pend?.length ?? 0} pendiente(s), ${mandados.length} resuelto(s), ${fallidos.length} sin resolver`);
      return json({ ok: fallidos.length === 0, pendientes: pend?.length ?? 0, mandados, fallidos });
    }

    if (accion === "estado") {
      const registrado = (estado as { registrado?: number | null }).registrado ?? null;
      const apertura = (estado as { apertura?: number | null }).apertura ?? null;
      /* ── QUIÉN ABRIÓ LA CAJA ────────────────────────────────────────────
       *
       * NO sale del panel del origen. El panel da el nombre de la CUENTA con
       * la que esa sala abre siempre, que no es quien abrió: en tres salas es
       * literalmente «MI CAJA LA POPULAR» —la tarjeta mostraba «Mi La», que es
       * lo que queda al recortarlo a dos palabras— y en las otras tres es el
       * nombre de una persona que tampoco es la que apretó el botón, porque
       * `abrir` reusa a propósito el mismo empleado que la sala ya venía
       * usando (ver el bloque ABRIR).
       *
       * La respuesta está en `caja_aperturas_del_portal`, que se escribía desde
       * el primer día y no la leía NADIE. Se amarra por `erp_apertura_id` —la
       * apertura concreta— y nunca por «la última de la sala»: eso le
       * atribuiría el segundo turno, abierto desde la caja por otra persona, a
       * quien abrió el primero desde el portal.
       *
       * Si no hay fila, `quien` va en `null` y la pantalla lo dice. Devolver el
       * nombre de la cuenta sería firmar un acto con el nombre de alguien que
       * no lo hizo. */
      const aperturaId = Number((estado as { aper?: string | null }).aper);
      let quienAbrio: string | null = null;
      if (estado.abierta && Number.isFinite(aperturaId)) {
        const { data: fila, error: errQuien } = await supabase
          .from("caja_aperturas_del_portal")
          .select("employees!caja_aperturas_del_portal_abierta_por_fkey(name)")
          .eq("branch_id", sala).eq("erp_apertura_id", aperturaId).maybeSingle();
        // Un error acá NO se puede leer como «no se abrió desde el portal»:
        // sería decir que nadie del portal la abrió porque no se pudo mirar.
        if (errQuien) throw new Error(`leyendo quién abrió la caja: ${errQuien.message}`);
        quienAbrio = (fila as { employees?: { name?: string | null } } | null)?.employees?.name ?? null;
      }
      return json({
        ok: true, abierta: estado.abierta, caja: estado.idCaja, turno: estado.turno,
        // «Vigente» y «corriendo» son dos estados y la pantalla necesita los dos:
        // con la apertura viva y el turno sin iniciar no se puede vender ni cortar.
        turno_corriendo: (estado as { turnoCorriendo?: boolean }).turnoCorriendo ?? true,
        registrado,
        apertura,
        quien: quienAbrio,
        desde: (estado as { desde?: string | null }).desde ?? null,
        dia: diaAbierto,
        cortes: cortesDelDia ?? [],
        // Cuántos BILLETES hay, que es otra pregunta. Ver `efectivoEnElCajon`.
        // Va la APERTURA y no `registrado`: la cuenta del cajón se arma pieza
        // por pieza —apertura, ventas en efectivo, ingresos, vales, bolsas— y
        // `registrado` ya trae las dos primeras mezcladas con la tarjeta.
        ...(await efectivoEnElCajon(supabase, sala, diaAbierto, apertura)),
      });
    }

    // ── APLICAR UNA CORRECCIÓN APROBADA ─────────────────────────────────────
    //
    // La otra mitad de `corregir`. Hasta que existió, el botón «Corregir» era un
    // callejón: creaba la solicitud, alguien la aprobaba y la caja no cambiaba.
    //
    // Lo que se corrige **NO viene del navegador**: el id de la solicitud es lo
    // único que se recibe, y de ahí se relee qué se pidió, sobre qué movimiento
    // y con qué monto. Mandar el monto desde afuera dejaría que quien aprueba
    // escribiera un número distinto del que se pidió, y la bitácora guardaría el
    // pedido y no lo hecho.
    //
    // El orden importa y es el mismo que usa facturación: primero la caja,
    // después el portal, y la solicitud queda APPROVED **al final**. Si el
    // sistema no acepta, la solicitud sigue PENDING con el motivo a la vista —
    // nunca una corrección «aprobada» sobre una caja que no cambió.
    /* ── RECHAZAR UNA AUTORIZACIÓN = ANULAR EL MOVIMIENTO (2026-10-21) ────
     *
     * «si no la aprobé significa que se cancela» (usuario). Hasta acá rechazar
     * sólo cambiaba un estado: el dinero ya había salido del cajón al anotarlo
     * y seguía contando. Medido el mismo día: Salud de la sala 27 anotó una
     * compra sin foto ($19.58), se rechazó, la volvió a anotar con foto
     * ($19.68) — y el cajón quedó con las DOS salidas.
     *
     * El orden importa: primero se decide (`caja_ingreso_resolver`, con la
     * sesión de quien decide: cobra el permiso, impide decidir lo propio y le
     * avisa a quien lo anotó), después se borra en la caja y se anula en el
     * portal. Si la caja falla, el rechazo ya quedó y esta misma acción sobre
     * la solicitud ya rechazada sólo completa la anulación: así se reintenta.
     *
     * Un día ya cerrado no se toca (misma regla que las correcciones): el
     * rechazo queda y la diferencia va al corte de ese día. */
    if (accion === "rechazar_autorizacion") {
      const solId = String(body.solicitud ?? "");
      const nota = String(body.nota ?? "").trim();
      if (!solId) return json({ ok: false, error: "Falta la solicitud." }, 400);
      const { data: sol, error: errSol } = await supabase.from("approval_requests")
        .select("id, type, status, metadata, employee_id").eq("id", solId).maybeSingle();
      if (errSol) throw new Error(`leyendo la solicitud: ${errSol.message}`);
      if (!sol || sol.type !== "CAJA_INGRESO_AUTORIZACION") {
        return json({ ok: false, error: "No existe esa solicitud de autorización." }, 404);
      }
      const meta = (sol.metadata ?? {}) as Record<string, unknown>;
      if (Number(meta.branch_id) !== sala) return json({ ok: false, error: "Esa solicitud es de otra sucursal." }, 400);
      if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== sala) {
        return json({ ok: false, error: "Esa solicitud es de otra sucursal." }, 403);
      }
      if (sol.employee_id === quien.id) {
        return json({ ok: false, error: "No puedes rechazar un movimiento que anotaste tú." }, 403);
      }
      if (sol.status === "PENDING") {
        if (!nota) return json({ ok: false, error: "Para rechazarlo escribe por qué." }, 400);
        const comoQuienDecide = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
          global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
        });
        const { error: errRes } = await comoQuienDecide.rpc("caja_ingreso_resolver",
          { p_solicitud: solId, p_aprobar: false, p_nota: nota });
        if (errRes) return json({ ok: false, error: errRes.message }, 409);
      } else if (sol.status !== "REJECTED") {
        return json({ ok: false, error: "Esa solicitud ya se resolvió." }, 409);
      }

      /* Una salida de BOLSA sin comprobante (2026-10-22): la anula
       * `caja_ingreso_resolver` en la base —no hay nada que borrar en la caja—,
       * así que acá sólo se informa cómo quedó. */
      if (meta.operacion_bolsa != null) {
        const { data: op, error: errOp } = await supabase.from("bolsas_operaciones")
          .select("id, anulada_at").eq("id", Number(meta.operacion_bolsa)).maybeSingle();
        if (errOp) throw new Error(`leyendo la salida de bolsa: ${errOp.message}`);
        if (op?.anulada_at) return json({ ok: true, rechazado: true, anulado: true });
        return json({ ok: true, rechazado: true,
          aviso: "Se rechazó, pero la salida de la bolsa no se pudo anular. Si también salió de la caja o la bolsa ya salió de la sucursal, pide la corrección para anularla." });
      }

      const { data: mov, error: errMov } = await supabase.from("caja_movimientos_portal")
        .select("id, monto, concepto, forma_pago, erp_movimiento_id, erp_apertura_id, anulado_at, autorizacion, bolsa_operacion_id, reserva_id, encargo_id")
        .eq("id", Number(meta.movimiento_portal)).maybeSingle();
      if (errMov) throw new Error(`leyendo el movimiento: ${errMov.message}`);
      if (!mov) return json({ ok: true, rechazado: true, aviso: "Se rechazó, pero el movimiento ya no existe." });
      if (mov.anulado_at) return json({ ok: true, rechazado: true, anulado: true });
      if (mov.autorizacion !== "RECHAZADA") {
        return json({ ok: false, error: "Ese movimiento no está rechazado." }, 409);
      }
      // Una salida que también sacó de una bolsa se anula entera desde
      // Correcciones; acá no se parte en dos.
      if (mov.bolsa_operacion_id) {
        return json({ ok: true, rechazado: true,
          aviso: "Se rechazó. Es parte de una salida de bolsa: anúlala entera pidiendo la corrección." });
      }
      const efectivo = String(mov.forma_pago ?? "EFECTIVO") === "EFECTIVO";
      if (efectivo && !cajaSimulada) {
        if (String(mov.erp_apertura_id ?? "") !== String(estado.aper ?? "")) {
          return json({ ok: true, rechazado: true,
            aviso: "Se rechazó, pero ese día ya se cerró: el dinero no se puede devolver a esa caja. La diferencia se resuelve en el corte de ese día." });
        }
        if (mov.erp_movimiento_id) {
          const r = await (await fetch(BORRAR, {
            method: "POST",
            headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest" },
            body: new URLSearchParams({ process: "eliminar", id_movimiento: String(mov.erp_movimiento_id) }).toString(),
            signal: AbortSignal.timeout(45_000),
          })).text();
          if (!exito(r)) {
            console.error(`[operar-caja] rechazo mov=${mov.id}: borrar en caja: ${r.slice(0, 1000)}`);
            return json({ ok: false, rechazado: true,
              error: "Se rechazó, pero la caja no aceptó anularlo. Vuelve a rechazarlo para completar la anulación." }, 502);
          }
        }
      }
      const { error: errAnu } = await supabase.from("caja_movimientos_portal").update({
        anulado_at: new Date().toISOString(), anulado_por: quien.id,
        anulado_motivo: `No se autorizó${nota ? `: ${nota}` : ""}`.slice(0, 500),
        updated_at: new Date().toISOString(),
      }).eq("id", mov.id).is("anulado_at", null);
      if (errAnu) {
        console.error(`[operar-caja] rechazo mov=${mov.id}: portal: ${errAnu.message}`);
        return json({ ok: true, rechazado: true, aviso: "La caja ya lo anuló, pero el portal no lo pudo anotar. Avísale a Soporte." });
      }
      // Un anticipo con tarjeta sin comprobante: su apartado vuelve a como estaba.
      if (mov.reserva_id || mov.encargo_id) {
        const { error: errAp } = await supabase.rpc("apartado_deshacer", { p_movimiento: mov.id, p_anular: false });
        if (errAp) console.error(`[operar-caja] rechazo anticipo mov=${mov.id}: ${errAp.message}`);
      }
      return json({ ok: true, rechazado: true, anulado: true });
    }

    /* ── RECHAZAR UN PASO A EFECTIVO (2026-12-21) ─────────────────────────
     *
     * Revisión: aprobar el paso a EFECTIVO manda el ingreso a la caja. Si la
     * caja no contestó, el movimiento sigue en tarjeta con su intento anotado,
     * y la caja puede tener el efectivo. Rechazar en ese momento escondía el
     * descuadre: el corte y «Mandar a la caja» sólo miran efectivo.
     *
     * Todo en UNA acción del servidor: apartar el movimiento con el mismo
     * reclamo de 90 s que usa la aprobación, mirar la caja si hubo un intento,
     * escribir el rechazo y recién ahí soltar. Mientras se tiene el reclamo
     * ninguna aprobación puede mandar nada. Un rechazo escrito por otro camino
     * (una app vieja) lo frena la base: `solicitud_efectivo_sin_confirmar`. */
    if (accion === "rechazar_correccion") {
      const solId = String(body.solicitud ?? "");
      const nota = String(body.nota ?? "").trim().slice(0, 500);
      if (!solId) return json({ ok: false, error: "Falta la solicitud." }, 400);
      if (!nota) return json({ ok: false, error: "Para rechazarla escribe por qué." }, 400);
      const { data: sol, error: errSol } = await supabase.from("approval_requests")
        .select("id, type, status, metadata").eq("id", solId).maybeSingle();
      if (errSol) throw new Error(`leyendo la solicitud: ${errSol.message}`);
      if (!sol || sol.type !== "CAJA_MOVIMIENTO_CHANGE") return json({ ok: false, error: "Esa solicitud no existe." }, 404);
      if (sol.status !== "PENDING") return json({ ok: false, ya_resuelta: true, error: "Esa solicitud ya se resolvió." }, 409);
      const meta = (sol.metadata ?? {}) as Record<string, unknown>;
      if (Number(meta.branch_id) !== sala) return json({ ok: false, error: "Esa corrección es de otra sucursal." }, 400);
      if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== Number(meta.branch_id)) {
        return json({ ok: false, error: "Esa corrección es de otra sucursal." }, 403);
      }
      const escribirRechazo = async () => {
        const { data, error } = await supabase.from("approval_requests")
          .update({ status: "REJECTED", approver_id: quien.id, approver_note: nota, updated_at: new Date().toISOString() })
          .eq("id", solId).eq("status", "PENDING").select("id");
        if (error) return { error: error.message, escrito: false };
        return { error: null, escrito: Boolean(data?.length) };
      };
      const contestar = (r: { error: string | null; escrito: boolean }) => r.escrito
        ? json({ ok: true, rechazado: true })
        : r.error ? json({ ok: false, error: `No se pudo rechazar: ${r.error}` }, 503)
        : json({ ok: false, ya_resuelta: true, error: "Esa solicitud ya se resolvió." }, 409);

      const pasaAEfectivo = meta.que === "FORMA" && String(meta.forma_nueva ?? "") === "EFECTIVO";
      if (!pasaAEfectivo) return contestar(await escribirRechazo());
      const { data: mov, error: errMov } = await supabase.from("caja_movimientos_portal")
        .select("id, fecha, erp_movimiento_id, anulado_at, envio_intentado_at")
        .eq("id", Number(meta.movimiento_portal)).maybeSingle();
      if (errMov) throw new Error(`leyendo el movimiento: ${errMov.message}`);
      // Sin movimiento, anulado o ya con número: no hay nada que mandar.
      if (!mov || mov.anulado_at || mov.erp_movimiento_id) return contestar(await escribirRechazo());

      const EN_CURSO = "Esa corrección se está aplicando en este momento. Espera un minuto y vuelve a intentarlo.";
      const intento = mov.envio_intentado_at as string | null;
      if (intento && Date.now() - Date.parse(intento) < 90_000) return json({ ok: false, error: EN_CURSO }, 409);
      // El reclamo exige el intento que se leyó: si cambió, alguien se adelantó.
      const base = supabase.from("caja_movimientos_portal").update({ envio_intentado_at: new Date().toISOString() })
        .eq("id", mov.id).is("erp_movimiento_id", null).is("anulado_at", null);
      const { data: mio, error: errMio } = await (intento ? base.eq("envio_intentado_at", intento) : base.is("envio_intentado_at", null)).select("id");
      if (errMio) return json({ ok: false, error: "No se pudo apartar la corrección. Vuelve a intentarlo en un momento." }, 503);
      if (!mio?.length) return json({ ok: false, error: EN_CURSO }, 409);
      // Vuelve a como estaba: con su intento, si lo había.
      const devolver = async (valor: string | null) => {
        const { error } = await supabase.from("caja_movimientos_portal")
          .update({ envio_intentado_at: valor }).eq("id", mov.id).is("erp_movimiento_id", null);
        if (error) console.error(`[operar-caja] rechazar corrección mov=${mov.id}: soltar: ${error.message}`);
      };
      if (intento) {
        const pr = await buscarCajaParaPrueba(mov);
        const visto = pr !== undefined ? pr : cajaSimulada ? { id: null }
          : await buscarEnLaCaja(cookie, String(mov.fecha), Number(mov.id), diaDe(intento));
        if (!visto) {
          await devolver(intento);
          return json({ ok: false, error: "No se pudo revisar la caja. Vuelve a intentarlo en un momento." }, 503);
        }
        if (visto.id) {
          await devolver(intento);
          console.error(`[operar-caja] rechazar corrección mov=${mov.id}: la caja ya tiene el efectivo (${visto.id})`);
          return json({ ok: false, en_la_caja: true,
            error: "La caja ya tiene ese efectivo: no la rechaces. Apruébala para que quede en efectivo." }, 409);
        }
      }
      const r = await escribirRechazo();
      // Sin rechazo escrito, el intento anterior (si lo había) sigue contando.
      await devolver(r.escrito ? null : intento);
      return contestar(r);
    }

    if (accion === "aplicar_correccion") {
      const solId = String(body.solicitud ?? "");
      if (!solId) return json({ ok: false, error: "Falta la solicitud." }, 400);

      const { data: sol, error: errSol } = await supabase.from("approval_requests")
        .select("id, type, status, metadata, employee_id, note, approvals")
        .eq("id", solId).maybeSingle();
      if (errSol) throw new Error(`leyendo la solicitud: ${errSol.message}`);
      if (!sol) return json({ ok: false, error: "Esa solicitud no existe." }, 404);
      if (sol.type !== "CAJA_MOVIMIENTO_CHANGE") {
        return json({ ok: false, error: "Esa solicitud no es de una corrección de caja." }, 400);
      }
      if (sol.status !== "PENDING") {
        return json({ ok: false, error: `Esa solicitud ya está en ${sol.status}.` }, 409);
      }
      // Quien la pidió no la aprueba. El permiso ya se cobró arriba; esto es lo
      // otro que hace falta, y no es lo mismo: tener el permiso de decidir no
      // habilita a decidir lo propio.
      if (sol.employee_id === quien.id) {
        return json({ ok: false, error: "No puedes aprobar tu propia corrección." }, 403);
      }

      const meta = (sol.metadata ?? {}) as Record<string, unknown>;
      if (Number(meta.branch_id) !== sala) {
        return json({ ok: false, error: "Esa corrección es de otra sucursal." }, 400);
      }
      // Y quien decide, sólo sobre su sala si su permiso es de una (2026-10-02).
      // Lo de arriba sólo comparaba contra la `sala` que manda el navegador.
      // Hoy deciden sólo cargos de red: está para el día que no.
      if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== Number(meta.branch_id)) {
        return json({ ok: false, error: "Esa corrección es de otra sucursal." }, 403);
      }

      const { data: mov, error: errMov } = await supabase
        .from("caja_movimientos_portal")
        .select("id, tipo, monto, concepto, erp_movimiento_id, anulado_at, bolsa_operacion_id, forma_pago, erp_apertura_id, registrado_por, autorizacion, reserva_id, encargo_id, fecha, envio_intentado_at, tipo_codigo, apartado_previo")
        .eq("id", Number(meta.movimiento_portal)).maybeSingle();
      if (errMov) throw new Error(`leyendo el movimiento: ${errMov.message}`);
      if (!mov) return json({ ok: false, error: "Ese movimiento ya no existe." }, 404);
      if (mov.anulado_at) return json({ ok: false, error: "Ese movimiento ya está anulado." }, 409);
      // Sin el número del sistema no hay qué corregir del otro lado: la fila del
      // portal es un intento que nunca llegó a la caja. Decirlo es mejor que
      // marcar la solicitud como aplicada sobre algo que no está.
      /* Un ingreso con tarjeta o transferencia NUNCA fue a la caja, a propósito
       * (2026-10-17): se corrige sólo en el portal. Sin esto, anular un cobro
       * con tarjeta anotado de más era imposible. */
      const formaAntes = String(mov.forma_pago ?? "EFECTIVO");
      const soloPortal = formaAntes !== "EFECTIVO";
      /* Sin número no prueba «nunca llegó» (2026-10-24): un envío cortado pudo
       * entrar igual. Se le pregunta a la caja por su `P{id}`. Si está, se liga
       * y la corrección sigue como cualquier otra. Si de verdad no está,
       * anularlo es sólo del portal —no hay nada que borrar allá—, y era
       * justo lo que no se podía hacer: el duplicado sin número de Salud 3
       * (23-oct) no tenía forma de anularse, y por eso se anuló el bueno. */
      let nuncaLlego = false;
      // Recién mandado (90 s): la caja todavía puede estar guardándolo, y
      // mirar ahora diría «nunca llegó» de algo que sí entra (Revisión, 2026-12-21).
      if (!soloPortal && !mov.erp_movimiento_id && mov.envio_intentado_at
          && Date.now() - Date.parse(String(mov.envio_intentado_at)) < 90_000) {
        return json({ ok: false, error: "Ese movimiento se está mandando a la caja en este momento. Espera un minuto." }, 409);
      }
      if (!soloPortal && (!cajaSimulada || simular) && !mov.erp_movimiento_id) {
        const pr = await buscarCajaParaPrueba(mov);
        const visto = pr !== undefined ? pr
          : await buscarEnLaCaja(cookie, String(mov.fecha), Number(mov.id), diaDe(mov.envio_intentado_at));
        if (!visto) return json({ ok: false, error: "No se pudo revisar la caja. Vuelve a intentarlo en un momento." }, 503);
        if (visto.id) {
          const { error: errLigar } = await supabase.from("caja_movimientos_portal")
            .update({ erp_movimiento_id: visto.id, updated_at: new Date().toISOString() })
            .eq("id", mov.id).is("erp_movimiento_id", null);
          if (errLigar) throw new Error(`ligando el movimiento ${mov.id} a la caja: ${errLigar.message}`);
          mov.erp_movimiento_id = visto.id;
        } else if (meta.que === "ANULAR") {
          nuncaLlego = true;
        } else {
          return json({ ok: false, error: "Ese movimiento nunca llegó a la caja: mándalo desde la lista del día o anúlalo." }, 409);
        }
      }

      /* ── El monto tiene que ser TODAVÍA el que la solicitud dice ────────
       *
       * `monto_actual` se guarda al PEDIR y hasta acá nadie lo volvía a mirar,
       * así que quien aprobaba decidía sobre una foto vieja: si entre el pedido
       * y la firma alguien editó el movimiento —en el sistema de la caja, por
       * fuera del portal— la pantalla del supervisor seguía diciendo «$50 →
       * $30» sobre un movimiento que ya valía $70, y al aplicar quedaba en $30
       * sin que nadie hubiera decidido eso.
       *
       * Es la misma regla que ya rige los abonos a crédito: el saldo se relee
       * antes de escribir. Acá se compara y se FRENA — corregir sobre una cifra
       * que cambió no es corregir, es pisar. Quien decida lo vuelve a pedir con
       * el número de hoy, que es una molestia y no un error de dinero. */
      const montoAlPedir = Number(meta.monto_actual);
      if (Number.isFinite(montoAlPedir)
          && Math.abs(Number(mov.monto) - montoAlPedir) > 0.004) {
        return json({
          ok: false,
          error: `Ese movimiento cambió: la solicitud se pidió cuando valía `
               + `${montoAlPedir.toFixed(2)} y hoy vale ${Number(mov.monto).toFixed(2)}. `
               + `Recházala y vuelve a pedirla con el monto de ahora.`,
        }, 409);
      }

      const anular = meta.que === "ANULAR";

      /* ── Un día cerrado no se corrige (auditoría 2026-10-21) ──────────────
       *
       * Anular o cambiar el monto de un movimiento en EFECTIVO de otra apertura
       * borraba o editaba en la caja un movimiento cuyo día ya tenía cortes
       * firmados —o su Z—: el esperado de esos cortes cambiaba hacia atrás y la
       * diferencia sellada dejaba de cuadrar con lo que la caja dice. Sólo el
       * paso a EFECTIVO comparaba la apertura (más abajo); ANULAR y MONTO no.
       *
       * Lo que no es efectivo nunca fue a la caja, así que corregirlo no toca
       * ningún corte: ése sí se puede arreglar al día siguiente. */
      if (!soloPortal && !cajaSimulada && !nuncaLlego && (anular || meta.que === "MONTO")
          && String(mov.erp_apertura_id ?? "") !== String(estado.aper ?? "")) {
        return json({
          ok: false,
          error: "Ese movimiento es de un día que ya se cerró: no se puede anular ni cambiar. "
               + "Recházala; la diferencia se resuelve en el corte de ese día.",
        }, 409);
      }

      /* Si quedaba una autorización viva sobre este ingreso, deja de tener
       * objeto: anulado, o pasado a efectivo, ya no hay comprobante que
       * esperar. Se CANCELA —no se rechaza: nadie dijo que no— y el ingreso
       * queda sin autorización pendiente. */
      const cancelarAutorizacion = async (porque: string) => {
        if (mov.autorizacion !== "PENDIENTE") return;
        const { error: errCanc } = await supabase.from("approval_requests")
          .update({ status: "CANCELLED", approver_note: porque, updated_at: new Date().toISOString() })
          .eq("type", "CAJA_INGRESO_AUTORIZACION").eq("status", "PENDING")
          .eq("metadata->>movimiento_portal", String(mov.id));
        if (errCanc) console.error(`[operar-caja] cancelar autorizacion mov=${mov.id}: ${errCanc.message}`);
        const { error: errMovAut } = await supabase.from("caja_movimientos_portal")
          .update({ autorizacion: null, autorizacion_solicitud: null, updated_at: new Date().toISOString() })
          .eq("id", mov.id);
        if (errMovAut) console.error(`[operar-caja] limpiar autorizacion mov=${mov.id}: ${errMovAut.message}`);
      };

      // Cierra la solicitud de corrección como APROBADA, firmada.
      const cerrarSolicitud = () => supabase.from("approval_requests")
        .update({
          status: "APPROVED", approver_id: quien.id,
          approver_note: String(body.approver_note ?? "").slice(0, 500) || null,
          approvals: [...(Array.isArray(sol.approvals) ? sol.approvals : []), {
            level: 1, approverId: quien.id, approvedAt: new Date().toISOString(),
            approverNote: String(body.approver_note ?? "") || null,
          }],
          updated_at: new Date().toISOString(),
        })
        .eq("id", sol.id).eq("status", "PENDING");

      /* ── CAMBIAR LA FORMA DE PAGO ───────────────────────────────────────
       *
       * Tres casos, y sólo dos tocan la caja:
       *   efectivo → tarjeta/transferencia: el ingreso SALE de la caja (se borra allá);
       *   tarjeta/transferencia → efectivo: ENTRA a la caja ahora;
       *   tarjeta ↔ transferencia: sólo el portal.
       *
       * Entrar a la caja sólo mientras el DÍA de ese ingreso sigue abierto:
       * meter hoy el efectivo de un día ya cerrado inflaría el esperado de un
       * día que no lo recibió. */
      if (meta.que === "FORMA") {
        const formaNueva = String(meta.forma_nueva ?? "");
        if (!["EFECTIVO", "TARJETA", "TRANSFERENCIA"].includes(formaNueva)) {
          return json({ ok: false, error: "La solicitud no trae una forma de pago válida." }, 400);
        }
        if (String(meta.forma_actual ?? formaAntes) !== formaAntes) {
          return json({ ok: false, error: "Ese ingreso ya cambió de forma de pago desde que se pidió. Recházala y vuelve a pedirla." }, 409);
        }
        if (formaNueva === formaAntes) {
          return json({ ok: false, error: "Ese ingreso ya está con esa forma de pago." }, 409);
        }
        let erpNuevo: number | null | undefined = undefined;
        if (formaAntes === "EFECTIVO") {
          // Sale de la caja.
          if (mov.erp_movimiento_id && !cajaSimulada) {
            const r = await (await fetch(BORRAR, {
              method: "POST",
              headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded", "X-Requested-With": "XMLHttpRequest" },
              body: new URLSearchParams({ process: "eliminar", id_movimiento: String(mov.erp_movimiento_id) }).toString(),
              signal: AbortSignal.timeout(45_000),
            })).text();
            if (!exito(r)) {
              console.error(`[operar-caja] forma mov=${mov.id}: borrar en caja: ${r.slice(0, 1000)}`);
              return json({ ok: false, error: "La caja no aceptó sacar el ingreso. Vuelve a intentarlo; si sigue igual, avisa a Soporte." }, 502);
            }
          }
          erpNuevo = null;
        } else if (formaNueva === "EFECTIVO") {
          // Entra a la caja, si el día sigue abierto.
          /* Con un intento anterior, primero se MIRA: si la caja ya lo tiene se
           * liga aunque su día haya cerrado (Revisión, 2026-12-21). Sin eso, un
           * efectivo que ya entró no se podía aprobar ni rechazar. */
          const diaCerrado = (!cajaSimulada || Boolean(simular?.dia_cerrado))
            && (Boolean(simular?.dia_cerrado) || String(mov.erp_apertura_id ?? "") !== String(estado.aper ?? ""));
          const DIA_CERRADO = "El día de ese ingreso ya se cerró: no se puede meter ese efectivo en la caja de hoy. Recházala; la diferencia se resuelve en el corte de ese día.";
          if (diaCerrado && !mov.envio_intentado_at) return json({ ok: false, error: DIA_CERRADO }, 409);
          if (!cajaSimulada || simular) {
            /* Se RECLAMA antes de tocar la caja (Revisión, 2026-12-21). Dos
             * aprobaciones a la vez, o un reintento después de un corte de
             * red, metían dos ingresos: las dos veían la solicitud pendiente y
             * las dos mandaban. El reclamo es atómico sobre la fila y dura
             * 90 s, más que un envío completo. */
            const hace90 = new Date(Date.now() - 90_000).toISOString();
            const { data: reclamo, error: errReclamo } = await supabase.from("caja_movimientos_portal")
              .update({ envio_intentado_at: new Date().toISOString() })
              .eq("id", mov.id).is("erp_movimiento_id", null).eq("forma_pago", formaAntes)
              .or(`envio_intentado_at.is.null,envio_intentado_at.lt.${hace90}`)
              .select("id");
            if (errReclamo) {
              console.error(`[operar-caja] forma mov=${mov.id}: reclamar: ${errReclamo.message}`);
              return json({ ok: false, error: "No se pudo aplicar la corrección. Vuelve a intentarlo en un momento." }, 503);
            }
            if (!reclamo?.length) {
              return json({ ok: false, error: "Esa corrección se está aplicando en este momento. Espera un minuto y recarga." }, 409);
            }
            /* Con el reclamo en la mano, la solicitud se relee: un rechazo que
             * se escribió mientras tanto ya no deja mandar nada. */
            const { data: solAhora, error: errAhora } = await supabase.from("approval_requests").select("status").eq("id", sol.id).maybeSingle();
            if (errAhora || solAhora?.status !== "PENDING") {
              await devolverIntento(Number(mov.id), mov.envio_intentado_at as string | null);
              return errAhora
                ? json({ ok: false, error: "No se pudo aplicar la corrección. Vuelve a intentarlo en un momento." }, 503)
                : json({ ok: false, ya_resuelta: true, error: "Esa solicitud ya se resolvió." }, 409);
            }
            // Y se mira la caja: si un intento anterior sí entró, sólo se liga.
            const vistoEnPrueba = await buscarCajaParaPrueba(mov);
            const visto = vistoEnPrueba !== undefined ? vistoEnPrueba
              : await buscarEnLaCaja(cookie, String(mov.fecha), Number(mov.id), diaDe(mov.envio_intentado_at));
            if (!visto) {
              // El intento anterior, si lo había, sigue sin confirmar.
              await devolverIntento(Number(mov.id), mov.envio_intentado_at as string | null);
              return json({ ok: false, error: "No se pudo revisar la caja antes de meter el efectivo. Vuelve a intentarlo en un momento." }, 503);
            }
            if (visto.id) {
              console.log(`[operar-caja] forma mov=${mov.id}: ya estaba en la caja (${visto.id}), sólo se liga`);
              erpNuevo = visto.id;
            } else if (diaCerrado) {
              await soltarReclamo(Number(mov.id));
              return json({ ok: false, error: DIA_CERRADO }, 409);
            } else {
            const { data: autor, error: errAutor } = await supabase.from("employees").select("code").eq("id", mov.registrado_por).maybeSingle();
            // Sin el código el ingreso entraría a nombre de nadie: se frena
            // antes de tocar la caja, que es cuando todavía no se movió nada.
            if (errAutor) {
              console.error(`[operar-caja] forma mov=${mov.id}: autor: ${errAutor.message}`);
              await soltarReclamo(Number(mov.id));
              return json({ ok: false, error: "No se pudo leer quién anotó el ingreso. Vuelve a intentarlo." }, 503);
            }
            let r = "";
            try {
            r = exigirRespuestaLegible((await enviarALaCajaParaPrueba(mov)) ?? await pedirALaCaja(INGRESO, {
                process: "ingreso", id_apertura: estado.aper!, id_empleado: estado.emp!,
                turno: estado.turno!, monto: dosDecimales(Number(mov.monto)),
                concepto: `P${mov.id} ${mov.concepto}`.slice(0, 50), id_tipo: ID_TIPO,
                // A nombre de quien lo ANOTÓ, no de quien aprueba: el ingreso es suyo.
                codigo_vendedor: String(autor?.code ?? ""),
              }));
            } catch (e) {
              // No se sabe si entró. La solicitud sigue pendiente y el próximo
              // intento mira la caja por `P{id}` antes de mandarlo.
              console.error(`[operar-caja] forma mov=${mov.id}: sin respuesta de la caja: ${String((e as Error)?.message ?? e)}`);
              await anotarFallaDeLaCaja(supabase, quien.id, sala, accion, e, false);
              return json({ ok: false, sin_confirmar: true, movimiento_del_portal: mov.id,
                error: "La caja no contestó y no se sabe si el efectivo entró. Vuelve a aprobar en un minuto: si ya entró, no se repite." }, 504);
            }
            if (!exito(r)) {
              console.error(`[operar-caja] forma mov=${mov.id}: ingreso en caja: ${r.slice(0, 1000)}`);
              await soltarReclamo(Number(mov.id));
              return json({ ok: false, error: "La caja no aceptó el ingreso. Vuelve a intentarlo; si sigue igual, avisa a Soporte." }, 502);
            }
            try { erpNuevo = Number(JSON.parse(r)?.id_mov) || null; } catch { erpNuevo = null; }
            }
          } else {
            erpNuevo = null;
          }
        }

        const paraEfectivo = formaNueva === "EFECTIVO";
        const { error: errForma } = await supabase.from("caja_movimientos_portal").update({
          forma_pago: formaNueva,
          ...(erpNuevo !== undefined ? { erp_movimiento_id: erpNuevo } : {}),
          ...(paraEfectivo
            ? { comprobante_total: null }
            : {
              ...(meta.foto_nueva ? { foto_url: String(meta.foto_nueva) } : {}),
              ...(meta.comprobante_total_nuevo ? { comprobante_total: Number(meta.comprobante_total_nuevo) } : {}),
              ...(meta.numero_nuevo ? { numero_boleta: String(meta.numero_nuevo) } : {}),
            }),
          updated_at: new Date().toISOString(),
        }).eq("id", mov.id);
        if (errForma) console.error(`[operar-caja] forma mov=${mov.id}: portal: ${errForma.message}`);
        // Con la foto del comprobante —que este pedido exige para salir del
        // efectivo— o pasado a efectivo, ya no hay autorización que esperar.
        await cancelarAutorizacion("Se cambió la forma de pago con una corrección aprobada.");
        const { error: errCerrarForma } = await cerrarSolicitud();
        const avisoForma = errForma
          ? "La caja ya cambió, pero el portal no quedó anotado. Avisa a Soporte."
          : errCerrarForma ? "Se aplicó, pero la solicitud no quedó marcada como aprobada." : null;
        return json({ ok: true, aplicado: { que: "FORMA", forma: formaNueva, de: formaAntes },
          ...(avisoForma ? { aviso: avisoForma } : {}) });
      }

      const montoNuevo = Number(meta.monto_nuevo);
      if (!anular && !(Number.isFinite(montoNuevo) && montoNuevo > 0)) {
        return json({ ok: false, error: "La solicitud no trae un monto válido." }, 400);
      }
      if (!anular && valeDeVarios(mov)) {
        return json({ ok: false, error: "Ese vale es por varios anticipos. No se le cambia el monto: se anula y se hace de nuevo." }, 409);
      }

      /* ── La parte del cajón de una salida mixta se anula CON su bolsa ──────
       *
       * «si se anula se anula de ambas» (usuario, 2026-10-02). La pregunta va
       * ANTES de borrar en la caja: si la bolsa ya se entregó, borrar allá y
       * fallar acá dejaría la salida a medio anular — $20 de vuelta en el
       * cajón y $130 todavía descontados de una bolsa. */
      const operacionBolsa = mov.bolsa_operacion_id ? Number(mov.bolsa_operacion_id) : null;
      if (operacionBolsa && !anular) {
        return json({ ok: false, error: "Ese movimiento es la parte de la caja de una salida que también sacó de una bolsa: no se le cambia el monto, se anula entera." }, 409);
      }
      if (operacionBolsa) {
        const { data: motivoNo, error: errNo } = await supabase
          .rpc("bolsa_operacion_no_anulable", { p_operacion_id: operacionBolsa });
        if (errNo) throw new Error(`revisando la parte de la bolsa: ${errNo.message}`);
        if (motivoNo) return json({ ok: false, error: String(motivoNo) }, 409);
      }

      const resp = soloPortal || cajaSimulada || nuncaLlego ? null : anular
        ? await (await fetch(BORRAR, {
            method: "POST",
            headers: {
              Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded",
              "X-Requested-With": "XMLHttpRequest",
            },
            body: new URLSearchParams({
              process: "eliminar", id_movimiento: String(mov.erp_movimiento_id),
            }).toString(),
            signal: AbortSignal.timeout(45_000),
          })).text()
        : await (await fetch(EDITAR, {
            method: "POST",
            headers: {
              Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded",
              "X-Requested-With": "XMLHttpRequest",
            },
            body: new URLSearchParams({
              process: "editar", id_movimiento: String(mov.erp_movimiento_id),
              id_apertura: estado.aper ?? "", id_empleado: estado.emp ?? "",
              turno: estado.turno ?? "1",
              monto: dosDecimales(montoNuevo),
              // El concepto NO se toca: es lo que ata las dos filas cuando
              // alguien mira del otro lado.
              concepto: `P${mov.id} ${mov.concepto}`.slice(0, 50),
            }).toString(),
            signal: AbortSignal.timeout(45_000),
          })).text();

      if (resp !== null && !exito(resp)) {
        console.error(`[operar-caja] corrección mov=${meta.erp_movimiento_id}: ${resp.slice(0, 1000)}`);
        return json({ ok: false, error: "La caja no aceptó la corrección. Vuelve a intentarlo; si sigue igual, avisa a Soporte." }, 502);
      }

      // Ya cambió del otro lado. De acá en adelante un fallo deja el portal
      // desfasado, no la caja: se contesta que se aplicó y se dice qué no quedó
      // anotado, en vez de callarlo o de fingir que no pasó nada.
      const parche = anular
        ? { anulado_at: new Date().toISOString(), anulado_por: quien.id,
            anulado_motivo: (sol as { note?: string }).note ?? null }
        : { monto: Number(dosDecimales(montoNuevo)) };
      const { error: errPortal } = await supabase.from("caja_movimientos_portal")
        .update({ ...parche, updated_at: new Date().toISOString() })
        .eq("id", mov.id);
      // Anulado, ya no hay comprobante que esperar.
      if (anular && !errPortal) await cancelarAutorizacion("Se anuló el ingreso con una corrección aprobada.");
      /* Un anticipo (2026-10-20): su reserva o su encargo se corrigen con él.
       * Anulado, vuelve a como estaba (una reserva nacida de ese cobro se
       * borra); con otro monto, el anticipo de la reserva se mueve por la
       * diferencia. Falla visible en el registro: el dinero ya se corrigió. */
      let sinDevolver = false;
      if (!errPortal && anular && mov.tipo_codigo === "APLICA_ANTICIPO") {
        // El vale del retiro: todo lo que llevaba vuelve a quedar listo.
        const { error: errAp } = await supabase.rpc("apartado_vale_deshacer", { p_movimiento: mov.id, p_employee: quien.id });
        if (errAp) console.error(`[operar-caja] corrección vale mov=${mov.id}: ${errAp.message}`);
        sinDevolver = !!errAp;
      } else if (!errPortal && ((mov as { reserva_id?: number }).reserva_id || (mov as { encargo_id?: number }).encargo_id)) {
        const { error: errAp } = anular
          ? await supabase.rpc("apartado_deshacer", { p_movimiento: mov.id, p_anular: false })
          : await supabase.rpc("apartado_cambiar_monto", { p_movimiento: mov.id, p_antes: Number(mov.monto), p_nuevo: Number(dosDecimales(montoNuevo)) });
        if (errAp) console.error(`[operar-caja] corrección anticipo mov=${mov.id}: ${errAp.message}`);
      }

      // Quién decidió va en la fila, no sólo en el estado: una decisión sin
      // firma no se puede auditar, y ésta mueve dinero de una caja.
      const { error: errCerrar } = await supabase.from("approval_requests")
        .update({
          status: "APPROVED", approver_id: quien.id,
          approver_note: String(body.approver_note ?? "").slice(0, 500) || null,
          approvals: [...(Array.isArray(sol.approvals) ? sol.approvals : []), {
            level: 1, approverId: quien.id, approvedAt: new Date().toISOString(),
            approverNote: String(body.approver_note ?? "") || null,
          }],
          updated_at: new Date().toISOString(),
        })
        // `eq("status","PENDING")` es el freno contra dos aprobaciones a la vez:
        // la segunda no encuentra la fila y no vuelve a escribir en la caja.
        .eq("id", sol.id).eq("status", "PENDING");

      // La otra mitad. Sólo si la bolsa sigue viva: ya anulada, no hay nada que
      // hacer y no es un error.
      let errBolsa: { message: string } | null = null;
      if (operacionBolsa) {
        const { data: op, error: errOp } = await supabase.from("bolsas_operaciones")
          .select("anulada_at").eq("id", operacionBolsa).maybeSingle();
        errBolsa = errOp;
        if (!errOp && op && !op.anulada_at) {
          const { error } = await supabase.rpc("anular_salida_de_bolsa_desde_caja", {
            p_operacion_id: operacionBolsa,
            p_motivo: (sol as { note?: string }).note || "Anulada junto con su parte de la caja",
            p_por: quien.id,
          });
          errBolsa = error;
        }
        if (errBolsa) {
          console.error(`[operar-caja] corrección mov=${mov.id}: anulando la bolsa ${operacionBolsa}: ${errBolsa.message}`);
        }
      }

      if (errBolsa) {
        return json({ ok: true, aplicado: { que: meta.que, movimiento: mov.id },
          aviso: "La caja se corrigió, pero la parte de la bolsa no se pudo anular. Anúlala desde el detalle de la bolsa o avísale a Soporte." });
      }
      if (errPortal || errCerrar) {
        return json({ ok: true, aplicado: { que: meta.que, movimiento: mov.id },
          aviso: "La caja se corrigió, pero el portal no lo pudo anotar entero. Avísale a Soporte." });
      }
      if (sinDevolver) {
        return json({ ok: true, aplicado: { que: meta.que, movimiento: mov.id },
          aviso: "El vale se anuló, pero lo que llevaba no volvió a quedar listo. Avísale a Soporte." });
      }
      return json({ ok: true, aplicado: { que: meta.que, movimiento: mov.id,
        monto: anular ? null : Number(dosDecimales(montoNuevo)) } });
    }

    // ── ABRIR ───────────────────────────────────────────────────────────────
    if (accion === "abrir") {
      if (estado.abierta) return json({ ok: false, error: "Esa caja ya está abierta." }, 409);
      if (!estado.idCaja) return json({ ok: false, error: "Esa sucursal no tiene ninguna caja configurada." }, 409);

      /* ── CON EL Z DEL DÍA HECHO, LA CAJA NO SE VUELVE A ABRIR ───────────
       *
       * Regla del usuario (3-sep): «si ya está el corte Z del día, el abrir
       * caja debe estar deshabilitado hasta mañana». El Z es el cierre FISCAL
       * de la jornada: lo que se venda después queda de un día que ya declaró
       * su total, y eso no se arregla desde el portal.
       *
       * No es hipotético. Esa misma noche La Popular emitió su Z a las 19:03:40
       * y la caja se volvió a abrir a las **19:04:13** — treinta y tres
       * segundos—, con la pantalla ofreciendo el botón porque nada lo impedía.
       *
       * Se le pregunta al ORIGEN: recién cerrado, `cortes_caja` todavía no
       * tiene el Z, así que preguntarle a la base habría dejado pasar
       * exactamente ese caso. Y si NO se pudo comprobar, tampoco se abre:
       * abrir a ciegas después de un cierre es el error que no se deshace, y
       * el que espera cinco minutos y reintenta no pierde nada. */
      const hoySV = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);
      const yaCerroElDia = await hayZdelDia(cookie, hoySV);
      if (yaCerroElDia !== false) {
        return json({
          ok: false, dia_cerrado: yaCerroElDia === true,
          error: yaCerroElDia === true
            ? "Esta sucursal ya cerró el día. La caja se vuelve a abrir mañana."
            : "No se pudo comprobar si el día ya cerró, y no se abre la caja sin saberlo. "
              + "Vuelve a intentarlo en un momento.",
        }, 409);
      }

      // El empleado con el que la CAJA identifica a quien abre. Se reusa el que
      // esa sala ya venía usando; si nunca se vio, el de la sesión — y en los
      // dos casos la persona de verdad queda en `abierta_por`.
      const { data: ultima, error: errUltima } = await supabase.from("cortes_caja_aperturas")
        .select("erp_empleado_id")
        .eq("branch_id", sala).not("erp_empleado_id", "is", null)
        .order("abierta_el", { ascending: false }).limit(1);
      // Descartar este error hacía que una consulta FALLADA se leyera como «esta
      // sala nunca abrió», y la caja quedaba abierta a nombre del empleado de la
      // sesión en vez del que esa sala usa siempre. Un dato equivocado en la
      // caja, sin error a la vista.
      if (errUltima) {
        return json({ ok: false, error: "No se pudo averiguar con qué empleado abre esta sucursal." }, 503);
      }
      const empErp = ultima?.[0]?.erp_empleado_id ?? estado.idEmple;

      const hoy = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);
      const monto = Number(body.monto_apertura ?? 0);

      /* QUÉ TURNO SIGUE LO DICE LA CAJA, no el portal.
       *
       * `apertura_caja.php` trae un campo escondido `turno` con el número que
       * corresponde —lo calcula su servidor mirando los turnos que ya se
       * abrieron ese día en esa sala— y su propio formulario lo manda tal cual.
       * El portal escribía **1 fijo**, y 1 sólo es correcto en el PRIMER turno
       * del día: en cuanto hay un corte, el turno siguiente es el 2, y pedir
       * otra vez el 1 es pedir un turno que ya existe.
       *
       * Medido el 2026-09-01 en Salud 3: dos turnos ya abiertos, el campo
       * escondido decía **3**, el portal mandó **1**, y la sala se quedó sin
       * poder empezar el turno hasta que alguien lo abrió desde la caja. El
       * defecto nació con la pantalla y era invisible: el primer turno del día
       * —el único que se había probado— es justo el caso en que 1 acierta.
       *
       * Se mandan los DOS campos con el mismo número, igual que el formulario:
       * `turno` es el escondido y `turno_x` el que se elige en pantalla. Y NO
       * se lee de `body`: quien llama no sabe la respuesta, y el cliente
       * mandaba precisamente el 1 que rompe. */
      const formulario = await (await fetch(APERTURA, {
        headers: { Cookie: cookie }, signal: AbortSignal.timeout(30_000),
      })).text();
      // `name='turno'` con la comilla pegada: `turno_x` no coincide.
      const turno = formulario.match(/name=['"]turno['"][^>]*value=['"](\d+)['"]/i)?.[1];
      // Sin el número NO se inventa uno. Caer a 1 es volver al defecto, y
      // adivinar acá escribe un turno equivocado en la caja de una sala.
      if (!turno) {
        console.error(`[operar-caja] abrir sala=${sala}: el formulario de apertura no trajo el turno`);
        return json({ ok: false, error: "No se pudo saber qué turno sigue. Vuelve a intentarlo en un momento." }, 503);
      }

      const resp = await (await fetch(APERTURA, {
        method: "POST",
        headers: {
          Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded",
          "X-Requested-With": "XMLHttpRequest",
        },
        body: new URLSearchParams({
          process: "insert", fecha: hoy, empleado: String(empErp), caja: String(estado.idCaja),
          monto_apertura: dosDecimales(monto), monto_ch: "0",
          turno_x: turno, turno,
          id_sucursal: String(entrada.erpId),
        }).toString(),
        signal: AbortSignal.timeout(45_000),
      })).text();

      /* El motivo COMPLETO va al registro, no a la pantalla.
       *
       * Devolvía los primeros 200 caracteres de la respuesta cruda de la caja:
       * ni la sala entiende eso, ni alcanza para diagnosticarlo después —el
       * 502 del 01-sep quedó sin motivo en ninguna parte, porque el texto sólo
       * existió en la pantalla de quien lo apretó—. Hoy el detalle queda en el
       * registro de la función y la pantalla dice lo que hay que hacer. */
      if (!exito(resp)) {
        console.error(`[operar-caja] abrir sala=${sala} caja=${estado.idCaja} turno=${turno}: ${resp.slice(0, 1000)}`);
        /* ── «Ya está abierta» NO es «volvé a intentar» ─────────────────────
         *
         * Medido el 2026-09-02 en Salud 3: SEIS intentos en cuatro minutos
         * (13:04–13:08), los seis con la misma respuesta del origen —«Ya existe
         * una apertura de caja vigente en esta caja»— y el portal contestando
         * «vuelve a intentarlo». O sea que el aviso invitaba a repetir
         * exactamente lo único que no podía funcionar, y la persona lo hizo
         * seis veces.
         *
         * El motivo lo dice el origen y el portal lo sabía: sólo que lo mandaba
         * al registro y a la pantalla le daba la frase genérica. Este caso se
         * distingue y se dice, porque cambia lo que hay que hacer: no es
         * reintentar ni avisar a Sistemas — la caja ya está abierta y hay que
         * recargar para verla. */
        if (/apertura de caja vigente|ya existe una apertura/i.test(resp)) {
          return json({
            ok: false, ya_estaba: true,
            error: "Esta caja ya está abierta. Recarga la pantalla para verla; "
                 + "si vas a empezar otro turno, primero hay que cerrar el que está.",
          }, 409);
        }
        return json({ ok: false, error: "La caja no aceptó la apertura. Vuelve a intentarlo; si sigue igual, avisa a Soporte." }, 502);
      }

      /* Quién la abrió DE VERDAD, y a CUÁL apertura corresponde.
       *
       * El número de apertura lo acaba de crear el origen, así que se relee el
       * panel: es la única forma de saberlo, y sin él esta fila dice «alguien
       * del portal abrió una caja de esta sala hoy» y no cuál. Con dos turnos
       * en el día —uno desde el portal y otro desde la caja— eso alcanza para
       * firmar el segundo con el nombre de quien abrió el primero.
       *
       * Cuesta una relectura del panel por apertura (seis al día). Si falla,
       * la fila se escribe igual con el número en NULL: perder quién abrió por
       * no poder amarrarlo sería el peor de los dos errores — pero sin amarre
       * la pantalla NO se lo atribuye a nadie, que es lo correcto. */
      const recien = await estadoDeLaCaja(cookie).catch((e) => {
        console.error(`[operar-caja] abrir sala=${sala}: no se pudo releer la apertura: ${e}`);
        return null;
      });
      const aperturaNueva = Number((recien as { aper?: string | null } | null)?.aper);
      if (!Number.isFinite(aperturaNueva)) {
        console.error(`[operar-caja] abrir sala=${sala}: la caja abrió y el panel no dio el número de apertura`);
      }

      const { error: errApertura } = await supabase.from("caja_aperturas_del_portal").insert({
        branch_id: sala, abierta_por: quien.id, erp_empleado_id: empErp,
        caja_erp: Number(estado.idCaja), monto_apertura: monto,
        erp_apertura_id: Number.isFinite(aperturaNueva) ? aperturaNueva : null,
      });

      /* ── El espejo de la apertura, en el momento y no en el próximo barrido ─
       *
       * `cortes_caja_aperturas` lo llena `sync-aperturas-caja`, que desde el
       * 2026-11-11 barre cada HORA (antes cada 30 min): 257 de las 258
       * aperturas de seis semanas salieron de este botón, así que es acá donde
       * hay que avisarle. Sin esto la fila tardaría hasta una hora, y la leen
       * `iniciar_turno` (con qué empleado está abierta), las fichas de caja y
       * `caja_falta_por_contar` (el monto de apertura).
       *
       * Se le pide al barrido y no se escribe la fila acá: el panel lo lee
       * `leerPanel` de esa función y tener dos lectores del mismo HTML es como
       * se llega a dos respuestas. Va DESPUÉS de anotar quién abrió, para que
       * el barrido ya encuentre `caja_aperturas_del_portal` y firme con la
       * persona. En segundo plano: la caja ya abrió y la respuesta no espera
       * por el espejo; si falla, la fila llega con el barrido de reloj. */
      // @ts-ignore — EdgeRuntime es global del runtime de Supabase
      EdgeRuntime.waitUntil((async () => {
        const secreto = secretoDeCircuito("sync");
        if (!secreto) { console.error("[operar-caja] abrir: sin SYNC_INVOKE_SECRET, el espejo espera al barrido"); return; }
        const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/sync-aperturas-caja`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${secreto}` },
          body: JSON.stringify({ branchId: sala, forzar: true }),
          signal: AbortSignal.timeout(60_000),
        });
        if (!r.ok) console.error(`[operar-caja] abrir sala=${sala}: el barrido de aperturas contestó ${r.status}`);
      })().catch((e: unknown) =>
        console.error(`[operar-caja] abrir sala=${sala}: no se pudo avisar al barrido:`, (e as Error)?.message ?? e)));
      // La caja YA está abierta cuando llegamos acá. Si la anotación falla, la
      // apertura existe y el portal no sabe quién la hizo — que es justo el dato
      // que esta función existe para guardar. Se contesta que abrió (es verdad)
      // y se dice que no quedó anotada, en vez de callarlo.
      if (errApertura) {
        return json({ ok: true, abierta: true, caja: estado.idCaja,
          aviso: "La caja abrió, pero no se pudo anotar quién la abrió. Avísale a Soporte." });
      }
      return json({ ok: true, abierta: true, caja: estado.idCaja });
    }

    // ── INICIAR EL TURNO ────────────────────────────────────────────────────
    //
    // «Apertura vigente» y «turno corriendo» son dos estados: abrir la caja crea
    // la apertura del día CON su primer turno, pero el segundo, el tercero y el
    // cuarto se arrancan con otro botón —el verde «Iniciar Turno» del panel— que
    // el portal no tenía. Sin él, en cuanto un turno se cerraba la sala quedaba
    // obligada a ir al sistema de la caja, y el portal decía «Abierta» igual.
    //
    // Reproduce `agregar_turno()` de `js/funciones/funciones_corte_caja.js`:
    //
    //     POST apertura_caja.php
    //     process=apertura_turno&id_detalle=<#id_d_ap1>&id_apertura=<#id_apertura>
    //
    // ── LA SESIÓN ES LA FIRMA, y por eso ésta es la ÚNICA acción que no usa la
    //    cuenta compartida ───────────────────────────────────────────────────
    //
    // Esa petición **no lleva empleado**: el ERP le atribuye el turno a quien
    // tenga la sesión. Y `cambio_sesion.php` cambia la SUCURSAL, no la persona.
    // Es lo contrario del corte y de la apertura, que mandan `id_empleado` /
    // `empleado` en el formulario — de ahí sale la generalización equivocada.
    //
    // Costó los seis turnos del 3-sep: se reabrieron a mano desde una sesión
    // ajena y los seis quedaron firmados por esa persona («inicio turno pero con
    // edwin no con el usuario de caja»). Hubo que cerrarlos.
    //
    // Por eso acá se entra con las credenciales de ESA sala (`ERP_BRANCH_MAP` ya
    // las trae por sucursal) y, antes de escribir, se COMPRUEBA que el empleado
    // de esa sesión sea el mismo con el que la caja está abierta. Si no lo es,
    // no se escribe: un turno bien hecho a nombre de quien no era no da error y
    // no se deshace.
    //
    // `simular: true` hace todo menos escribir, y contesta a nombre de quién
    // quedaría. Es como se mide antes de soltarlo, sin tocar la caja.
    if (accion === "iniciar_turno") {
      if (!estado.abierta) {
        return json({ ok: false, error: "Esa sucursal no tiene una caja abierta. Primero hay que abrir la caja." }, 409);
      }
      /* ── CON EL Z DEL DÍA HECHO NO SE INICIA UN TURNO ──────────────────────
       *
       * La gemela de la guarda de `abrir`, y hace falta por separado: aquélla
       * cubre la caja cerrada y ésta la apertura que quedó viva después del Z.
       * Un turno iniciado sobre un día ya cerrado no vende ni cuenta nada —lo
       * único que produce son cortes en cero, como el 14451 de La Popular a las
       * 19:39 del 3-sep, turno 6 y todo en $0.00— y encima corre el contador de
       * turnos de un día que ya terminó.
       *
       * `simular` NO se frena: contesta a nombre de quién quedaría, que es una
       * lectura y sigue siendo cierta con el día cerrado. */
      if (body.simular !== true) {
        const hoySV = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);
        const yaCerro = await hayZdelDia(cookie, hoySV);
        if (yaCerro === true) {
          return json({
            ok: false, dia_cerrado: true,
            error: "Esta sucursal ya cerró el día. El turno se inicia mañana, con la caja del día nuevo.",
          }, 409);
        }
      }
      /* `simular` NO se frena con el turno corriendo: lo que contesta es a
       * nombre de quién quedaría, y esa respuesta es la misma esté el turno
       * parado o no. Frenarla acá dejaba la comprobación disponible sólo en el
       * único momento en que ya no hay tiempo de hacerla — medido la noche del
       * 3-sep: las seis salas con el turno corriendo y nada que se pudiera
       * medir hasta el día siguiente. */
      if (!body.simular && (estado as { turnoCorriendo?: boolean }).turnoCorriendo) {
        return json({ ok: false, ya_estaba: true, error: "El turno ya está corriendo." }, 409);
      }

      // La sesión de la SALA, no la compartida. Si esa sala no tiene cuenta
      // propia no se cae a la compartida: sería firmar con el nombre de otro,
      // que es exactamente lo que esta acción viene a evitar.
      if (!entrada.username || !entrada.password) {
        return json({ ok: false, error: "Esta sucursal no tiene cuenta propia en el sistema de la caja. Avísale a Soporte." }, 503);
      }
      const cookieSala = await getSessionCookie(entrada.username, entrada.password);
      await abrirSala(cookieSala, entrada.erpId);
      const suyo = await estadoDeLaCaja(cookieSala);

      // Las dos sesiones tienen que estar mirando la MISMA apertura. Si no,
      // algo se movió en el medio y el `id_detalle` sería de otra.
      if (String(suyo.aper ?? "") !== String(estado.aper ?? "")) {
        console.error(`[operar-caja] iniciar_turno sala=${sala}: aperturas distintas `
          + `(compartida ${estado.aper}, sala ${suyo.aper})`);
        return json({ ok: false, error: "La caja cambió mientras se preparaba el turno. Recarga y vuelve a intentarlo." }, 409);
      }
      if (!body.simular && suyo.turnoCorriendo) {
        return json({ ok: false, ya_estaba: true, error: "El turno ya está corriendo." }, 409);
      }

      // Con QUÉ empleado está abierta la caja: es el que el portal usó al abrir
      // y el que sale en el panel. La comparación es contra el empleado de la
      // sesión de la sala, que es quien va a firmar el turno.
      const { data: filaAp, error: errAp } = await supabase.from("cortes_caja_aperturas")
        .select("erp_empleado_id, empleado_texto")
        .eq("branch_id", sala).eq("erp_apertura_id", Number(estado.aper)).maybeSingle();
      // Un error acá NO se lee como «no hay con qué comparar»: sería escribir
      // justo cuando no se pudo comprobar quién firma.
      if (errAp) return json({ ok: false, error: "No se pudo comprobar con qué usuario quedaría el turno." }, 503);

      const deLaSesion = Number(suyo.idEmple);
      const deLaCaja = Number(filaAp?.erp_empleado_id);
      const coinciden = Number.isFinite(deLaSesion) && Number.isFinite(deLaCaja) && deLaSesion === deLaCaja;

      if (body.simular === true) {
        return json({
          ok: true, simulado: true, coinciden,
          turno_corriendo: suyo.turnoCorriendo,
          apertura: estado.aper, caja: suyo.idCaja, turno: suyo.turno,
          empleado_de_la_sesion: Number.isFinite(deLaSesion) ? deLaSesion : null,
          empleado_de_la_caja: Number.isFinite(deLaCaja) ? deLaCaja : null,
          empleado_texto: filaAp?.empleado_texto ?? null,
          id_detalle: suyo.idDetalle ?? null,
        });
      }

      if (!coinciden) {
        console.error(`[operar-caja] iniciar_turno sala=${sala}: la sesión de la sala es el empleado `
          + `${deLaSesion} y la caja está abierta con ${deLaCaja} (${filaAp?.empleado_texto ?? "?"})`);
        return json({
          ok: false,
          error: "El turno quedaría a nombre de otro usuario del sistema, no del de esta caja. "
               + "Inícialo desde el sistema de la caja y avísale a Soporte.",
        }, 409);
      }
      if (!suyo.idDetalle) {
        console.error(`[operar-caja] iniciar_turno sala=${sala}: el panel no trajo id_d_ap1`);
        return json({ ok: false, error: "No se pudo saber qué turno sigue. Vuelve a intentarlo en un momento." }, 503);
      }

      const resp = await (await fetch(APERTURA, {
        method: "POST",
        headers: {
          Cookie: cookieSala, "Content-Type": "application/x-www-form-urlencoded",
          "X-Requested-With": "XMLHttpRequest",
        },
        body: new URLSearchParams({
          process: "apertura_turno", id_detalle: suyo.idDetalle, id_apertura: String(estado.aper),
        }).toString(),
        signal: AbortSignal.timeout(45_000),
      })).text();
      if (!exito(resp)) {
        console.error(`[operar-caja] iniciar_turno sala=${sala}: ${resp.slice(0, 1000)}`);
        return json({ ok: false, error: "La caja no aceptó el inicio del turno. Vuelve a intentarlo; si sigue igual, avisa a Soporte." }, 502);
      }

      /* El «success» NO es la prueba: se relee el panel. Es la misma lección del
       * corte que salió X con la respuesta diciendo «Success». */
      const despues = await estadoDeLaCaja(cookieSala).catch(() => null);
      const corriendo = Boolean((despues as { turnoCorriendo?: boolean } | null)?.turnoCorriendo);

      // El espejo, para que la pantalla no diga «turno cerrado» hasta el próximo
      // barrido —media hora— justo después de haberlo abierto.
      const { error: errEspejo } = await supabase.from("cortes_caja_aperturas")
        .update({ turno_corriendo: corriendo, updated_at: new Date().toISOString() })
        .eq("branch_id", sala).eq("erp_apertura_id", Number(estado.aper));
      if (errEspejo) console.error(`[operar-caja] iniciar_turno espejo sala=${sala}: ${errEspejo.message}`);

      return corriendo
        ? json({ ok: true, turno: (despues as { turno?: string | null } | null)?.turno ?? null })
        : json({
          ok: true, turno_corriendo: false,
          aviso: "La caja aceptó el inicio del turno pero sigue apareciendo sin iniciar. "
               + "Comprobalo en el sistema de la caja antes de seguir vendiendo.",
        });
    }

    /* ── CERRAR UNA CAJA QUE EL Z YA CERRÓ ES EL FINAL FELIZ, NO UN FALLO ───
     *
     * `cerrarElDia` es Z primero y cierre después, y **el Z ya cierra la
     * apertura en el origen**: cuando llega el tercer paso no queda nada que
     * cerrar. Con el 409 de acá abajo, el día quedaba perfectamente cerrado y
     * la pantalla lo anunciaba en rojo — y quien lo ve vuelve a apretar, que es
     * de donde salieron los reintentos.
     *
     * Medido la noche del 3-sep: las CINCO salas que cerraron terminaron así,
     * con 15 cortes y 18 operaciones rechazadas entre las 19:03 y las 21:22.
     * La Popular apretó ocho veces en cuatro minutos y en el medio se le volvió
     * a abrir la caja (apertura 2903, turno 7, 33 s después de su Z).
     *
     * Se le pregunta al ORIGEN y no a `cortes_caja`: recién emitido el Z, la
     * tabla del portal todavía no lo tiene —la captura corre después—, así que
     * preguntarle a la base contestaría «no hay Z» justo en el único momento en
     * que esta pregunta se hace. Y si no se pudo comprobar, NO se da por
     * cerrado: se cae al 409 de siempre, que es el que pide reintentar. */
    if (accion === "cerrar" && !estado.abierta) {
      const hoySV = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);
      if (await hayZdelDia(cookie, hoySV) === true) {
        /* El espejo se marca ACÁ TAMBIÉN, y no sólo en el camino de siempre.
         * Sin esto la fila queda abierta hasta que pase el barrido de media
         * hora, y la tarjeta de la sala dice «Abierta» sobre una caja que
         * acaba de cerrar el día — que es la misma clase de mentira que este
         * arreglo vino a quitar de la otra punta.
         *
         * Se busca por sala y no por `erp_apertura_id`: con la caja ya cerrada
         * el panel no da la apertura, así que `estado.aper` es null. Una sala
         * tiene una sola apertura viva, y si tuviera dos —como La Popular
         * después del reingreso del 3-sep— cerrar las dos es lo que hay que
         * hacer.
         *
         * El error se registra y NO corta: el día ya cerró de verdad, y
         * devolver un fallo acá invitaría a cerrar otra vez. */
        const ahora = new Date().toISOString();
        const { error: errEspejo } = await supabase.from("cortes_caja_aperturas")
          .update({ cerrada_at: ahora, turno_corriendo: false, updated_at: ahora })
          .eq("branch_id", sala).is("cerrada_at", null);
        if (errEspejo) console.error(`[operar-caja] espejo del cierre ya hecho sala=${sala}: ${errEspejo.message}`);
        return json({ ok: true, cerrada: true, ya_estaba: true, z: true });
      }
    }

    /* ── G1 (Revisión, 2026-12-21): la clave se busca ANTES de rechazar ────
     *
     * Una salida rechazada antes de escribir su fila no sacó dinero, pero la
     * pantalla sólo lo puede olvidar si se lo decimos (`no_salio`). Y sólo se
     * puede decir si se buscó la clave y no hay fila: si la hay, es un
     * reintento y lo contesta la fila, no el rechazo. Por eso la búsqueda va
     * aquí arriba, antes del primer rechazo, y el bloque de abajo la reusa.
     *
     * Con `no_salio` la pantalla ya no anula la parte de la bolsa: la anula el
     * servidor, y sólo si es de esta sucursal, la registró quien llama y no
     * tiene ya una parte de caja viva. */
    const claveTemprana = (accion === "ingreso" || accion === "salida" || accion === "abono")
      ? (String(body.clave_envio ?? "").trim().slice(0, 100) || null) : null;
    let filaDeLaClave: Record<string, any> | null = null;
    let errFilaDeLaClave: { message: string } | null = null;
    if (claveTemprana) {
      const { data, error } = await supabase.from("caja_movimientos_portal")
        .select("*").eq("clave_envio", claveTemprana).maybeSingle();
      filaDeLaClave = data ?? null;
      errFilaDeLaClave = error ?? null;
    }
    const salidaSinFila = accion === "salida" && !!claveTemprana && !errFilaDeLaClave && !filaDeLaClave;
    const noSeAnulo = (porque: string): ParteDeBolsa =>
      ({ anulada: false, texto: ` ${porque} Avísale a tu jefe de sucursal.` });
    const anularBolsaPropiaSinCaja = async (opRaw: unknown): Promise<ParteDeBolsa> => {
      const op = Number(opRaw);
      if (opRaw == null || opRaw === "" || !Number.isFinite(op)) return null;
      const { data: o, error: errO } = await supabase.from("bolsas_operaciones")
        .select("id, branch_id, registrado_por, anulada_at").eq("id", op).maybeSingle();
      if (errO) { console.error(`[operar-caja] bolsa ${op}: leer antes de anular: ${errO.message}`); return noSeAnulo("No se pudo revisar la parte de la bolsa: puede seguir anotada."); }
      const por = (quienOAuto as { id?: string } | null)?.id ?? null;
      if (!o) return null;
      if (Number(o.branch_id) !== sala || o.registrado_por !== por) return noSeAnulo("La parte de la bolsa no se anuló: la registró otra persona.");
      if (o.anulada_at) return { anulada: true, texto: "" };
      const { data: viva, error: errViva } = await supabase.from("caja_movimientos_portal")
        .select("id").eq("bolsa_operacion_id", op).is("anulado_at", null).limit(1);
      if (errViva) { console.error(`[operar-caja] bolsa ${op}: su parte de caja: ${errViva.message}`); return noSeAnulo("No se pudo revisar la parte de la bolsa: puede seguir anotada."); }
      if (viva?.length) return noSeAnulo("La parte de la bolsa no se anuló: tiene otra salida de caja anotada.");
      return await anularBolsaQueNoSalio(op, null, "La salida no se hizo: no salió dinero de la caja.");
    };
    /* La clave se busca OTRA VEZ justo antes de decir `no_salio` (Revisión,
     * 2026-12-21): entre la primera búsqueda y el rechazo, el mismo envío
     * repetido pudo escribir su fila y mandarla. */
    const filaAhora = async (): Promise<{ id: number; anulado_at: string | null } | null | "error"> => {
      const { data, error } = await supabase.from("caja_movimientos_portal")
        .select("id, anulado_at").eq("clave_envio", claveTemprana!).limit(1);
      if (error) console.error(`[operar-caja] clave ${claveTemprana}: volver a buscar: ${error.message}`);
      return error ? "error" : (data?.[0] ?? null);
    };
    const sigueSinFila = async (): Promise<boolean> =>
      !!claveTemprana && !errFilaDeLaClave && !filaDeLaClave && (await filaAhora()) === null;
    /* El mismo envío llegó dos veces a la vez y el otro ya escribió: lo que éste
     * iba a rechazar es la huella del otro (el vale usado, el efectivo que ya
     * bajó). Un «no» haría repetirla con otra clave y saldría dos veces. */
    const laTieneElOtro = (id: number) => {
      console.log(`[operar-caja] salida repetida: clave=${claveTemprana} la tiene la fila ${id}`);
      return json({ ok: false, sin_confirmar: true, movimiento_del_portal: id,
        error: "Esa salida ya se está anotando. No la repitas: confírmala en un minuto." }, 409);
    };
    const rechazarSalida = async (cuerpo: { ok: false; error: string } & Record<string, unknown>, status: number) => {
      if (!salidaSinFila) return json(cuerpo, status);
      const otra = await filaAhora();
      if (otra === "error") return json(cuerpo, status);
      if (otra) return otra.anulado_at ? json(cuerpo, status) : laTieneElOtro(otra.id);
      const sinAnular = await anularBolsaPropiaSinCaja(body.operacion_bolsa);
      return json({ ...cuerpo, no_salio: true, ...deLaBolsa(sinAnular), error: `${cuerpo.error}${sinAnular?.texto ?? ""}` }, status);
    };

    /* La fila de esta clave ya está completa —con su número de la caja, o no
     * era efectivo y nunca va a la caja—: es un repetido aunque sea de otro día
     * o la caja esté cerrada. Lo contesta el bloque de los repetidos («ya
     * estaba», con su número). Decir «otro día» haría creer que no entró y se
     * metería dos veces. */
    const yaCompleta = Boolean(filaDeLaClave) && !filaDeLaClave?.anulado_at
      && (Boolean(filaDeLaClave?.erp_movimiento_id) || String(filaDeLaClave?.forma_pago ?? "EFECTIVO") !== "EFECTIVO");

    // De acá para abajo hace falta una caja abierta.
    if (!estado.abierta && !yaCompleta) return await rechazarSalida({ ok: false, error: "Esa sucursal no tiene una caja abierta." }, 409);

    /* ── El día de la pantalla (2026-12-21) ──────────────────────────────
     * La pantalla manda `dia_caja`: el día de caja en que se anotó. Si no es
     * el que la caja tiene abierto, no se manda: lo pendiente de un día viejo
     * reenviado después restaría del efectivo de OTRO día. Sin fila de esa
     * clave no se escribió nada → `no_salio` (y la salida suelta su bolsa).
     * Con fila, queda como está para el juez: puede haber salido aquel día.
     * Sin el campo (pantallas viejas), igual que antes. */
    const diaDeLaPantalla = String(body.dia_caja ?? "").trim().slice(0, 10);
    if (!yaCompleta && (accion === "ingreso" || accion === "salida" || accion === "abono")
        && /^\d{4}-\d{2}-\d{2}$/.test(diaDeLaPantalla) && diaDeLaPantalla !== String(diaAbierto).slice(0, 10)) {
      const ddmm = (d: string) => d.slice(0, 10).split("-").reverse().join("/");
      const error = `Esto es de la caja del ${ddmm(diaDeLaPantalla)} y la caja abierta es la del ${ddmm(String(diaAbierto))}. `
        + "No se manda a la caja de otro día.";
      if (filaDeLaClave || errFilaDeLaClave) return json({ ok: false, codigo: "otro_dia", error }, 409);
      if (salidaSinFila) return await rechazarSalida({ ok: false, codigo: "otro_dia", error }, 409);
      return json({ ok: false, codigo: "otro_dia", ...((await sigueSinFila()) ? { no_salio: true } : {}), error }, 409);
    }

    // ── INGRESO y SALIDA del cajón ──────────────────────────────────────────
    //
    // Los dos por el mismo camino porque son el mismo acto con el signo dado
    // vuelta, y separarlos duplicaría el freno de no escribir dos veces.
    //
    // NO es la salida de una bolsa: eso vive en Bolsas, con su bolsa elegida y
    // su vale consolidado. Esto es lo que entra y sale del CAJÓN —el pago de un
    // recibo, la compra de agua fría— que hasta hoy se tecleaba en la otra
    // pantalla.
    if (accion === "ingreso" || accion === "salida" || accion === "abono") {
      const esEntrada = accion !== "salida";
      const esAbono = accion === "abono";
      // `let`: la aplicación de inyección lo recalcula con el precio vigente.
      let monto = Number(body.monto);
      let concepto = String(body.concepto ?? "").trim();
      if (!(Number.isFinite(monto) && monto > 0)) return await rechazarSalida({ ok: false, error: "Falta el monto." }, 400);
      if (!esAbono && !concepto) return await rechazarSalida({ ok: false, error: "Falta el concepto." }, 400);

      /* ── CÓMO SE PAGÓ (2026-10-17) ───────────────────────────────────────
       *
       * La caja trata todo ingreso como EFECTIVO: lo suma al esperado del
       * corte. Una inyección cobrada con tarjeta y mandada allá nacía como un
       * faltante que no existe. Así que lo que no es efectivo se anota en el
       * portal y NO viaja a la caja — `caja_efectivo_piezas` tampoco lo suma.
       *
       * Una salida siempre es efectivo: sale del cajón. Sin el campo (la app,
       * el abono a un faltante, las pantallas viejas) es efectivo, que es lo
       * que era todo hasta hoy.
       *
       * El comprobante es la prueba. Sin foto el ingreso igual existe, pero
       * queda esperando autorización de quien tenga `requests_caja`: el
       * dinero no está en ningún cajón que alguien pueda contar. */
      const formaPago = esEntrada ? String(body.forma_pago ?? "EFECTIVO").toUpperCase() : "EFECTIVO";
      if (!["EFECTIVO", "TARJETA", "TRANSFERENCIA"].includes(formaPago)) {
        return await rechazarSalida({ ok: false, error: "La forma de pago no es válida." }, 400);
      }
      const noEfectivo = formaPago !== "EFECTIVO";
      /* Con foto, el total y el número también son obligatorios (2026-11-04):
       * sin ellos `caja_vouchers_del_dia` no puede cuadrar el voucher. Si no
       * vienen, el ingreso entra igual pero pendiente de autorización, como
       * sin foto. Misma regla que `estadoDeFormaDePago` del núcleo. */
      const sinFoto = noEfectivo && !String(body.foto_url ?? "").trim();
      const totalDado = Number(body.comprobante_total);
      const sinDatos = noEfectivo && !sinFoto
        && (!String(body.boleta ?? "").trim() || !(Number.isFinite(totalDado) && totalDado > 0));
      const sinComprobante = sinFoto || sinDatos;
      const motivoSinComprobante = String(body.motivo_sin_comprobante ?? "").trim();
      if (sinComprobante && motivoSinComprobante.length < 5) {
        return await rechazarSalida({ ok: false, error: sinFoto
          ? "Sin foto del comprobante, explica por qué para pedir la autorización."
          : "Escribe el total y el número del comprobante, o explica por qué no se puede para pedir la autorización." }, 400);
      }
      /* El total del voucher puede ser MAYOR que el ingreso: un voucher de $16
       * cubre $15 de una venta con tarjeta y $1 de una inyección. Lo que sobra
       * lo cuadra `caja_vouchers_del_dia` contra las ventas con tarjeta. */
      let comprobanteTotal: number | null = null;
      if (noEfectivo && body.comprobante_total != null && body.comprobante_total !== "") {
        comprobanteTotal = Number(body.comprobante_total);
        if (!Number.isFinite(comprobanteTotal) || comprobanteTotal <= 0) {
          return await rechazarSalida({ ok: false, error: "El total del comprobante no es válido." }, 400);
        }
        if (comprobanteTotal < monto - 0.004) {
          return await rechazarSalida({ ok: false, error: "El ingreso no puede ser mayor que el total del comprobante." }, 400);
        }
      }

      /* ── El MISMO envío no escribe dos movimientos ─────────────────────────
       *
       * `clave_envio` la genera el formulario una sola vez y viaja igual en
       * cada reintento de ESE envío. Si ya hay una fila con esa clave, se
       * contesta con ella y no se toca nada más — sobre todo, no se toca la
       * caja, que es lo que deja el dinero contado dos veces.
       *
       * Va ACÁ arriba, antes de cualquier trabajo, por eso mismo.
       *
       * Medido el 2026-09-17: 13 movimientos de más y $377.61 entre el 4 y el
       * 16 de septiembre, con los pares a 34–73 ms y un caso de TRES filas en
       * un segundo. El navegador ya tiene su cerrojo (`utils/unaSolaVez`), pero
       * ése no cubre dos pestañas ni un reintento de red: esto sí. */
      const claveEnvio = String(body.clave_envio ?? "").trim().slice(0, 100) || null;
      /* Un bono de promoción sólo sale con la clave de SU reserva
       * (`reservar_pago_bono`): es lo que activa el trigger que valida monto,
       * persona y jefatura, y lo que deja el bono marcado. Con el tipo y sin
       * esa clave sería una salida suelta que el bono no ve, y se podría pagar
       * otra vez desde la lista (H20). */
      if (String(body.tipo ?? "") === "BONO_PROMOCION" && !claveEnvio?.startsWith("bono-")) {
        return await rechazarSalida({ ok: false, error: "El bono se paga desde «Bonos de promoción por pagar»." }, 400);
      }
      /* El vale de una solventación (2026-11-25): una venta de un mes ya
       * declarado se repone con una de hoy (`solventar-venta`). Si la original
       * fue al contado, la nueva vuelve a contar un efectivo que no entró hoy,
       * y este vale lo saca. Sólo lo pide la solventación: la sala y el monto
       * los dice SU fila, la clave es la suya (una vez) y la venta nueva tiene
       * que estar ya finalizada en la caja. */
      if (String(body.tipo ?? "") === "SOLVENTA_VENTA") {
        const m = /^solventa-(\d+)$/.exec(claveEnvio ?? "");
        if (esEntrada || !m) return await rechazarSalida({ ok: false, error: "Este vale sólo lo hace la solventación de una venta." }, 400);
        const { data: sv, error: errSv } = await supabase.from("solventaciones")
          .select("branch_id, estado, pago, total_caja").eq("id", Number(m[1])).maybeSingle();
        if (errSv) return await rechazarSalida({ ok: false, error: errSv.message }, 503);
        if (!sv || Number(sv.branch_id) !== sala || sv.estado !== "finalizada" || sv.pago !== "contado"
            || Math.abs(Number(sv.total_caja ?? -1) - monto) > 0.004) {
          return await rechazarSalida({ ok: false, error: "Ese vale no corresponde a una solventación lista para él." }, 409);
        }
      }
      if (claveEnvio) {
        // Ya se buscó arriba (G1), antes del primer rechazo.
        const ya = filaDeLaClave;
        const errYa = errFilaDeLaClave;
        // Un fallo de LECTURA no puede frenar el movimiento: se sigue, y el
        // índice único de abajo es el que no deja pasar el duplicado.
        if (errYa) console.error(`[operar-caja] ${accion} clave=${claveEnvio}: ${errYa.message}`);
        if (ya) {
          let abonoYa: Record<string, unknown> | null = null;
          if (esAbono) {
            const { data: fa, error: errFa } = await supabase.from("abonos_de_cliente")
              .select("*").eq("movimiento_ingreso_id", ya.id).maybeSingle();
            // El abono es para el PAPEL; el movimiento ya está y no se repite.
            // Si no se pudo leer, se dice y se sigue: quedarse sin comprobante
            // es molesto, escribir el ingreso dos veces es plata.
            if (errFa) console.error(`[operar-caja] abono repetido clave=${claveEnvio}: ${errFa.message}`);
            abonoYa = fa ?? null;
          }
          /* Un anticipo o un vale de retiro que NO entró (la caja lo rechazó
           * y se anuló) no es «ya estaba»: contestar ok haría creer que se
           * cobró. Se dice que no entró; la pantalla reintenta con otra clave. */
          const delApartado = ya.tipo_codigo === "APARTADO" || ya.tipo_codigo === "APLICA_ANTICIPO";
          if (delApartado && ya.anulado_at) {
            /* Hasta el 2026-12-21 un vale del retiro se anulaba cuando la caja
             * NO CONTESTABA, sin mirarla: de ésos no se sabe si salió, y decir
             * «no entró» invitaba a sacarlo dos veces (Revisión). Hoy sólo se
             * anula lo que la caja rechazó o no tiene. */
            const sinSaber = String(ya.anulado_motivo ?? "") === "La caja no contestó";
            // Un vale anulado por algo que se sabe (la caja lo rechazó o no lo
            // tiene) no sacó dinero: `no_salio`, la marca que deja olvidarlo.
            const noSalio = !sinSaber && ya.tipo === "SALIDA";
            return await rechazarSalida({ ok: false, ...(sinSaber ? { sin_confirmar: true } : {}), ...(noSalio ? { no_salio: true } : {}), movimiento_del_portal: ya.id,
              error: sinSaber
                ? "Ese intento quedó anulado sin saber si la caja lo anotó. Revisa en la caja si salió antes de repetirlo."
                : `Ese intento no entró a la caja. ${anotarDeNuevo}` }, 409);
          }
          /* El pago de un bono (H20) tampoco es «ya estaba» si no tiene el
           * número de la caja: anulado, no salió; vivo y sin número, la caja
           * todavía no lo confirmó. Contestar ok haría que la pantalla dijera
           * «Bono pagado» sobre un efectivo que nadie sabe si salió. La clave
           * es de esa reserva y no se repite: el freno de verdad es
           * `reservar_pago_bono` (SIN_CONFIRMAR), esto evita el falso «listo». */
          const delBono = claveEnvio.startsWith("bono-");
          if (delBono && ya.anulado_at) {
            return await rechazarSalida({ ok: false, no_salio: true, movimiento_del_portal: ya.id,
              error: "Ese pago del bono no salió de la caja y quedó anulado. Cierra esta ventana y vuelve a pagarlo desde la lista." }, 409);
          }
          /* Una salida anulada no es «ya estaba» (Revisión D5, 2026-12-21): o
           * la caja la rechazó, o una corrección la anuló en las dos partes. En
           * ninguno de los dos casos hay dinero fuera, y contestar ok haría que
           * la pantalla diera por hecha una salida que no está. */
          if (ya.tipo === "SALIDA" && ya.anulado_at) {
            return await rechazarSalida({ ok: false, no_salio: true, movimiento_del_portal: ya.id,
              error: `Esa salida no se hizo: quedó anulada y no salió dinero. ${anotarDeNuevo}` }, 409);
          }
          if (delBono && !ya.erp_movimiento_id && (!cajaSimulada || simular)) {
            return await rechazarSalida({ ok: false, sin_confirmar: true, movimiento_del_portal: ya.id,
              error: "Ese pago del bono ya se mandó a la caja y todavía no está confirmado. No lo repitas: revisa en la caja si salió." }, 409);
          }
          /* Y lo mismo para cualquier movimiento en efectivo (2026-10-24): vivo
           * y sin número NO es «ya estaba» — es un envío que se cortó. Contestar
           * ok fue lo que dejó el $1.00 de Salud 3 sólo en el portal el 23-oct.
           * Se resuelve acá mismo: se mira la caja y, si no lo tiene, se manda. */
          if (!ya.anulado_at && !ya.erp_movimiento_id && (!cajaSimulada || simular)
              && String(ya.forma_pago ?? "EFECTIVO") === "EFECTIVO") {
            // La caja sigue sin contestar: ya está anotado y en espera.
            if (cajaEnEspera) {
              return json({ ok: true, en_espera: true, repetido: true, movimiento_del_portal: ya.id,
                movimiento_en_caja: null, movimiento: ya, aviso: AVISO_EN_ESPERA });
            }
            const r = await resolverSinNumero(ya);
            if (!r.ok) {
              // `sabido`: la caja contestó que no lo tiene; no hay nada sin confirmar.
              return await rechazarSalida({ ok: false, ...(r.no_salio ? { no_salio: true, ...deLaBolsa(r.bolsa) } : r.sabido ? {} : { sin_confirmar: true }), movimiento_del_portal: ya.id, error: r.error }, r.status);
            }
            ya.erp_movimiento_id = r.idMov;
          }
          // Y el anticipo que sí entró vuelve con su reserva o encargo, que es
          // lo que la pantalla necesita para la constancia.
          let apartadoYa: Record<string, unknown> | null = null;
          if (ya.tipo_codigo === "APARTADO" && (ya.reserva_id || ya.encargo_id)) {
            const ref = ya.reserva_id ? { reserva_id: ya.reserva_id } : { encargo_id: ya.encargo_id };
            const { data: v, error: errV } = await supabase.rpc("apartado_para_retirar", { p_branch_id: sala, p_apartado: ref });
            if (errV) console.error(`[operar-caja] anticipo repetido clave=${claveEnvio}: ${errV.message}`);
            if (v) {
              let venceAt: string | null = null;
              if (ya.reserva_id) {
                const { data: r, error: errR } = await supabase.from("app_reservas").select("vence_at").eq("id", ya.reserva_id).maybeSingle();
                if (errR) console.error(`[operar-caja] anticipo repetido clave=${claveEnvio}: vence: ${errR.message}`);
                venceAt = r?.vence_at ?? null;
              }
              apartadoYa = { tipo: v.tipo, id: v.id, codigo: v.codigo, total: v.total, anticipo: v.pagado, saldo: v.saldo, vence_at: venceAt };
            }
          }
          console.log(`[operar-caja] ${accion} repetido: clave=${claveEnvio} ya era la fila ${ya.id}`);
          return json({
            ok: true, movimiento_del_portal: ya.id, movimiento_en_caja: ya.erp_movimiento_id,
            abono: abonoYa, movimiento: ya, apartado: apartadoYa,
            // Para que quien llame pueda distinguir «se anotó» de «ya estaba»
            // sin tener que adivinarlo comparando ids.
            repetido: true,
          });
        }
      }

      /* ── LO QUE DICE EL CATÁLOGO, dicho por la base (auditoría 2026-10-21) ──
       *
       * Hasta hoy esta función no leía `caja_tipos_movimiento`: boleta, foto
       * obligatoria, quién recibe, tipo apagado y sentido los cuidaba sólo la
       * pantalla — y había dos pantallas con dos catálogos. Resultado medido:
       * 2 POS Promerica sin foto, 12 movimientos de tipos apagados, 5 sin tipo,
       * y «Otro» usado para anticipos, Mapfre, remesas y correcciones.
       *
       * El juez es `caja_movimiento_regla`, UNO, y lo llama también
       * `registrar_salida_de_bolsa`: escrito dos veces, el día que uno cambie la
       * sala vería un aviso que el otro no respeta.
       *
       * Va DESPUÉS de la clave: un reintento del mismo envío contesta con lo
       * que ya escribió aunque la regla haya cambiado en el medio. El abono
       * (`accion: abono`) es el circuito viejo con su propio contrato. */
      let pideAutorizacion = false;
      if (!esAbono) {
        const { data: regla, error: errRegla } = await supabase.rpc("caja_movimiento_regla", {
          p_sentido: esEntrada ? "ENTRADA" : "SALIDA",
          p_tipo: body.tipo ? String(body.tipo) : null,
          p_concepto: String(body.detalle ?? "").trim() || concepto,
          p_tiene_foto: !!String(body.foto_url ?? "").trim(),
          p_forma_pago: formaPago,
          p_tiene_receptor: !!(body.recibido_por || body.operacion_bolsa || String(body.recibe ?? "").trim()),
        });
        // Sin juez no se escribe: dejar pasar un movimiento sin poder mirarlo
        // es exactamente el hueco que esto cierra.
        if (errRegla) {
          console.error(`[operar-caja] ${accion} regla: ${errRegla.message}`);
          return await rechazarSalida({ ok: false, error: "No se pudo revisar el movimiento. Vuelve a intentarlo." }, 503);
        }
        if (regla?.error) return await rechazarSalida({ ok: false, error: String(regla.error) }, 400);
        // La parte del cajón de una salida mixta no pide su propia
        // autorización: la lleva la salida de la bolsa (2026-10-22).
        pideAutorizacion = regla?.autoriza === true && !body.operacion_bolsa;
      }
      /* ── Sucursal, monto fijo y traslados del tipo (2026-12-19) ──────────
       *
       * «Traslado entre sucursales» vale sólo en Salud 1, 2 y 3, paga $1 por
       * viaje (el monto lo pone el TIPO, no la pantalla) y puede llevar los
       * traslados que paga: cero, uno o varios, cada uno una sola vez. El juez
       * es `caja_tipo_condiciones`; sin él no se escribe. */
      const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const traslados: string[] = Array.isArray(body.traslados)
        ? [...new Set((body.traslados as unknown[]).map(String))] : [];
      if (traslados.some((x) => !UUID.test(x))) return await rechazarSalida({ ok: false, error: "Uno de los traslados no es válido." }, 400);
      if (!esAbono) {
        const { data: cond, error: errCond } = await supabase.rpc("caja_tipo_condiciones", {
          p_tipo: body.tipo ? String(body.tipo) : null, p_branch_id: sala,
          p_traslados: traslados.length ? traslados : null,
        });
        if (errCond) {
          console.error(`[operar-caja] ${accion} condiciones: ${errCond.message}`);
          return await rechazarSalida({ ok: false, error: "No se pudo revisar el movimiento. Vuelve a intentarlo." }, 503);
        }
        if (cond?.error) return await rechazarSalida({ ok: false, error: String(cond.error) }, 400);
        if (cond?.monto_fijo != null) monto = Number(cond.monto_fijo);
      } else if (traslados.length) {
        return await rechazarSalida({ ok: false, error: "Ese movimiento no lleva traslados." }, 400);
      }
      /* Sin comprobante en un tipo que lo pide, el efectivo igual se mueve —la
       * sala no puede quedarse esperando— y queda pendiente de autorización
       * (pedido del usuario, 2026-10-21). Lo que no es efectivo ya tenía su
       * propio pedido arriba (`sinComprobante`) con la misma exigencia. */
      if (pideAutorizacion && !noEfectivo && motivoSinComprobante.length < 5) {
        return await rechazarSalida({ ok: false, error: "Sin foto del comprobante, explica por qué: queda pendiente de autorización." }, 400);
      }
      if (Number(dosDecimales(monto)) <= 0) return await rechazarSalida({ ok: false, error: "Falta el monto." }, 400);

      /* ── Esa boleta ya se anotó en esta sala ─────────────────────────────
       *
       * El número de una boleta de POS es el ID de la transacción: el aparato
       * no lo repite nunca. Así que el mismo número, en la misma sala y para el
       * MISMO sentido, es la misma operación anotada dos veces — y eso cuenta
       * el dinero doble.
       *
       * El sentido contrario NO frena: es la corrección de un movimiento
       * anotado al revés (una remesa entra al cajón cuando en realidad sale), y
       * las tres correcciones reales de septiembre tienen esa forma.
       *
       * Usa la MISMA función que consulta la pantalla, a propósito: escrita dos
       * veces, el día que una cambie la otra diría algo distinto y la sala vería
       * un aviso que el servidor no respeta, o al revés.
       *
       * Va antes de tocar la caja. Después sería tarde: el dinero ya se movió. */
      /* Un voucher SÍ se reparte: la inyección y la glucosa del mismo cliente
       * pueden ir en el mismo pase de tarjeta. Lo que no puede es repartirse
       * más de lo que dice: la suma de sus partes no pasa de su total. */
      if (noEfectivo && String(body.boleta ?? "").trim()) {
        const numero = String(body.boleta).trim().slice(0, 40);
        const { data: partes, error: errPartes } = await supabase
          .from("caja_movimientos_portal")
          .select("monto, comprobante_total")
          .eq("branch_id", sala).eq("forma_pago", formaPago).eq("numero_boleta", numero)
          .is("anulado_at", null);
        if (errPartes) console.error(`[operar-caja] ${accion} voucher sala=${sala}: ${errPartes.message}`);
        const ya = (partes ?? []).reduce((t: number, p: { monto: number }) => t + Number(p.monto), 0);
        const tope = Math.max(comprobanteTotal ?? 0,
          ...(partes ?? []).map((p: { comprobante_total: number | null }) => Number(p.comprobante_total ?? 0)));
        if (ya > 0 && tope > 0 && ya + monto > tope + 0.004) {
          return json({
            ok: false,
            error: `Ese comprobante ya tiene $${ya.toFixed(2)} anotados de $${tope.toFixed(2)}: no alcanza para $${monto.toFixed(2)} más.`,
          }, 409);
        }
      }
      if (!noEfectivo && String(body.boleta ?? "").trim()) {
        const { data: repetidas, error: errBoleta } = await supabase
          .rpc("boleta_ya_en_caja", {
            p_branch_id: sala, p_numero_boleta: String(body.boleta),
            p_tipo_codigo: body.tipo ? String(body.tipo).slice(0, 40) : null,
            p_forma_pago: formaPago, p_monto: monto,
            // De qué terminal POS salió el papel (2026-11-03): la misma boleta
            // del POS de otra sala no es la misma operación.
            p_lectura: lecturaParaGuardar(body.lectura),
          });
        // Un fallo de lectura no frena el movimiento: es una comprobación, no
        // un permiso, y la sala tiene el papel en la mano.
        if (errBoleta) console.error(`[operar-caja] ${accion} boleta sala=${sala}: ${errBoleta.message}`);
        /* El mismo NÚMERO no basta (2026-10-28): cada banco numera por su lado
         * y una factura trae el número de su emisor. Salud 2 tiene la 000956
         * del POS Promerica ($3.99, ANDA) y la 000956 de la terminal de tarjeta
         * ($48.00, una báscula): dos operaciones reales. Quién es la MISMA
         * operación lo decide la base (`caja_misma_operacion_de_boleta`), que
         * es el mismo juez que lee la pantalla y el gate de cortes. */
        const sentido = esEntrada ? "ENTRADA" : "SALIDA";
        const choque = (Array.isArray(repetidas) ? repetidas : [])
          .find((m: { tipo?: string; misma_operacion?: boolean | null }) =>
            String(m?.tipo ?? "").toUpperCase() === sentido && m?.misma_operacion !== false);
        if (choque) {
          const c = choque as { numero_boleta?: string; fecha?: string; monto?: number; concepto?: string };
          return json({
            ok: false,
            error: `La boleta ${c.numero_boleta ?? ""} ya se anotó en esta sucursal`
              + `${c.fecha ? ` el ${c.fecha}` : ""}`
              + `${c.monto != null ? ` por $${Number(c.monto).toFixed(2)}` : ""}`
              + `${c.concepto ? ` (${c.concepto})` : ""}.`,
          }, 409);
        }
      }

      /* ── LA APLICACIÓN DE INYECCIÓN ─────────────────────────────────────
       *
       * Es un ingreso con un CONTROL encima, igual que el abono: además del
       * dinero queda una fila por aplicación pagada, asignada a la venta, que
       * después se canjea (pedido del usuario, 2026-10-02). Antes era un
       * detalle de texto libre y la pestaña Inyecciones lo adivinaba.
       *
       * Dos formas, y el navegador dice cuál en `aplicacion.origen`:
       *   COMPRADA → la venta y sus renglones: se asigna.
       *   TRAIDA   → el cliente trajo la inyección: producto y cantidad.
       *
       * NO hay forma de cobrar una comprada sin su venta (usuario,
       * 2026-10-02): la salida «la venta no aparece todavía» se quitó. Una
       * venta recién hecha tarda hasta un minuto en llegar; se espera y se
       * actualiza, y así toda aplicación comprada queda asignada.
       *
       * EL MONTO LO PONE EL SERVIDOR con el precio vigente, nunca el
       * navegador. Si no coincide con el que la pantalla mostró —el precio
       * cambió en el medio— se frena: cobrar otro número del que la sala le
       * dijo al cliente es peor que pedirle que lo vuelva a abrir.
       *
       * Va DESPUÉS de las dos guardas de repetido: un reintento del mismo
       * envío tiene que contestar con lo que ya se escribió, y si cotizara
       * primero lo rechazaría por «ya no quedan» — las que pagó él mismo. */
      type Aplicacion = { origen?: string; items?: unknown; cantidad?: number; producto?: string; aplicar_ahora?: number; cliente?: string; customer_id?: number; lote?: string; vence?: string };
      const aplicacion = (body.aplicacion && typeof body.aplicacion === "object") ? body.aplicacion as Aplicacion : null;
      const esAplicacion = esEntrada && !esAbono && String(body.tipo ?? "") === "APLICACION";
      /* Exigirla depende de la BANDERA del catálogo (`lleva_comprobante` de
       * APLICACION), no de este código: es el interruptor del circuito. Con
       * la bandera apagada la pantalla vieja sigue cobrando como siempre; al
       * encenderla, la pantalla abre el diálogo nuevo y esto lo exige. Así el
       * pase a producción no deja una ventana en que la sala no pueda cobrar,
       * y la marcha atrás es apagar una fila — no una migración. */
      if (esAplicacion && !aplicacion) {
        const { data: tipoApl, error: errTipo } = await supabase.from("caja_tipos_movimiento")
          .select("lleva_comprobante").eq("codigo", "APLICACION").maybeSingle();
        if (errTipo) console.error(`[operar-caja] aplicacion: leyendo el tipo: ${errTipo.message}`);
        if (errTipo || tipoApl?.lleva_comprobante !== false) {
          return await rechazarSalida({ ok: false, error: "Falta elegir la venta, o decir que el cliente trajo la inyección." }, 400);
        }
      }
      if (esAplicacion && aplicacion) {
        const origen = String(aplicacion.origen ?? "");
        if (!["COMPRADA", "TRAIDA"].includes(origen)) {
          return await rechazarSalida({ ok: false, error: "Falta decir si la inyección se compró aquí o la trajo el cliente." }, 400);
        }
        /* La traída exige la FICHA del cliente (2026-10-28, «unas están sin
         * nombre, eso no puede pasar»): sin ella la aplicación quedaba en la
         * bitácora sin a quién pertenecer. Si no tiene, la pantalla la crea
         * (`cliente_crear_de_mostrador`) antes de cobrar. Va antes de cotizar:
         * nada se mueve sin el cliente. */
        if (origen === "TRAIDA") {
          const fichaId = Number(aplicacion.customer_id);
          const { data: ficha, error: errF } = Number.isInteger(fichaId) && fichaId > 0
            ? await supabase.from("customers").select("id").eq("id", fichaId).maybeSingle()
            : { data: null, error: null };
          if (errF) console.error(`[operar-caja] aplicacion: ficha ${fichaId}: ${errF.message}`);
          if (!ficha) {
            return await rechazarSalida({ ok: false, error: "Falta el cliente. Búscalo o regístralo antes de cobrar." }, 400);
          }
        }
        const { data: cot, error: errCot } = await supabase.rpc("inyeccion_cotizar", {
          p_branch_id: sala,
          p_origen: origen,
          // La traída lleva el lote y el vencimiento de la ampolla en `p_items[0]`:
          // `inyeccion_cotizar` los exige ANTES de mover la caja.
          p_items: origen === "COMPRADA" ? (aplicacion.items ?? []) : [{ lote: aplicacion.lote ?? "", vence: aplicacion.vence ?? "" }],
          p_cantidad: origen === "COMPRADA" ? null : Number(aplicacion.cantidad ?? 0),
          p_producto: origen === "COMPRADA" ? null : String(aplicacion.producto ?? ""),
        });
        if (errCot || !cot) {
          console.error(`[operar-caja] aplicacion sala=${sala}: cotizar: ${errCot?.message}`);
          return await rechazarSalida({ ok: false, error: errCot?.message || "No se pudo calcular el cobro." }, 409);
        }
        const cotizado = Number((cot as { monto?: number }).monto);
        if (Math.abs(cotizado - monto) > 0.004) {
          return await rechazarSalida({ ok: false, precio_cambio: true,
            error: `El cobro es de $${cotizado.toFixed(2)} y la pantalla decía $${monto.toFixed(2)}. Vuelve a abrir el cobro.` }, 409);
        }
        monto = cotizado;
        const etiqueta = "Aplicacion de inyeccion";
        const detalleCot = String((cot as { detalle?: string }).detalle ?? "");
        concepto = `${etiqueta} · ${detalleCot}`.slice(0, 50);
        body.detalle = `${etiqueta} · ${detalleCot}`;
      }

      /* ── EL PAGO DEL ASEGURADO DE MAPFRE (2026-10-19) ─────────────────────
       *
       * La venta a Mapfre se factura al crédito y lo que paga el asegurado se
       * descuenta con puntos: es el renglón `erp_product_id = 0` de la
       * factura. Este ingreso es ESE pago, y por eso nace de la factura:
       *   · el monto lo pone `mapfre_cotizar` desde el renglón, nunca el
       *     navegador, y si no coincide con lo que la pantalla mostró se frena;
       *   · el asegurado sale del listado de clientes;
       *   · una factura se cobra una sola vez (índice único sobre las vivas).
       *
       * Va DESPUÉS de las guardas de repetido por lo mismo que la aplicación:
       * un reintento del mismo envío tiene que contestar con lo ya escrito, y
       * si cotizara primero lo rechazaría por «ya tiene su pago». */
      const esMapfre = esEntrada && !esAbono && String(body.tipo ?? "") === "MAPFRE";
      let mapfreFactura: number | null = null;
      let mapfreAsegurado: number | null = null;
      if (esMapfre) {
        const m = (body.mapfre && typeof body.mapfre === "object") ? body.mapfre as { invoice_id?: unknown; customer_id?: unknown } : {};
        mapfreFactura = Number(m.invoice_id) || null;
        mapfreAsegurado = Number(m.customer_id) || null;
        if (!mapfreFactura) return await rechazarSalida({ ok: false, error: "Elige la factura de Mapfre." }, 400);
        if (!mapfreAsegurado) return await rechazarSalida({ ok: false, error: "Elige al asegurado del listado de clientes." }, 400);
        const { data: cot, error: errCot } = await supabase.rpc("mapfre_cotizar", {
          p_branch_id: sala, p_invoice_id: mapfreFactura,
        });
        if (errCot || !cot) {
          return await rechazarSalida({ ok: false, error: errCot?.message || "No se pudo leer la factura de Mapfre." }, 409);
        }
        const c = cot as { monto: number; correlativo: string };
        if (Math.abs(Number(c.monto) - monto) > 0.004) {
          return await rechazarSalida({ ok: false, error: `La factura dice que el asegurado paga $${Number(c.monto).toFixed(2)} y la pantalla decía $${monto.toFixed(2)}. Vuelve a abrir el cobro.` }, 409);
        }
        const { data: asegurado, error: errAseg } = await supabase.from("customers")
          .select("id, name").eq("id", mapfreAsegurado).maybeSingle();
        if (errAseg) {
          console.error(`[operar-caja] mapfre: asegurado ${mapfreAsegurado}: ${errAseg.message}`);
          return await rechazarSalida({ ok: false, error: "No se pudieron leer los datos del asegurado. Vuelve a intentarlo." }, 503);
        }
        if (!asegurado) return await rechazarSalida({ ok: false, error: "Ese asegurado no está en el listado de clientes." }, 400);
        monto = Number(c.monto);
        const factura = String(c.correlativo ?? "").replace(/^0+/, "").split("_")[0];
        /* La gestión de Mapfre (2026-12-11): viaja en la nota de la preventa
         * que hizo la venta («Mapfre <gestión> · <asegurado>»). Sin preventa,
         * o si no se puede leer, el ingreso sale como antes. */
        let gestion: string | null = null;
        const { data: fac, error: errFac } = await supabase.from("sales_invoices")
          .select("erp_invoice_id").eq("id", mapfreFactura).maybeSingle();
        if (errFac) console.error(`[operar-caja] mapfre: factura ${mapfreFactura}: ${errFac.message}`);
        if (fac?.erp_invoice_id != null) {
          const { data: pvs, error: errPv } = await supabase.from("preventas")
            .select("venta").eq("branch_id", sala).eq("externo_id", String(fac.erp_invoice_id))
            .order("id", { ascending: false }).limit(1);
          if (errPv) console.error(`[operar-caja] mapfre: preventa de ${mapfreFactura}: ${errPv.message}`);
          const nota = String((pvs?.[0]?.venta as { nota?: unknown } | undefined)?.nota ?? "");
          gestion = nota.match(/mapfre\s+([^\s·]+)/i)?.[1] ?? null;
        }
        concepto = (gestion ? `Venta a asegurado Mapfre ${gestion}` : `Pago asegurado Mapfre · Fac ${factura} · ${asegurado.name}`).slice(0, 50);
        body.detalle = gestion
          ? `Venta a asegurado Mapfre ${gestion} · Fac ${factura} · ${asegurado.name}`
          : `Pago asegurado Mapfre · Fac ${factura} · ${asegurado.name}`;
      }

      /* ── EL ANTICIPO DE UN PRODUCTO APARTADO O ENCARGADO (2026-10-20) ─────
       *
       * «Apartar o encargar» reemplaza al abono de cliente: nace de una ficha
       * y de un producto del catálogo, y el portal decide si se aparta (hay en
       * la sala: anticipo mínimo del 50 %) o se encarga (el 100 % de un
       * encargo con el precio ya confirmado por Compras). Igual que Mapfre, el
       * monto lo valida el servidor (`apartado_cotizar`), nunca el navegador. */
      const esAnticipo = esEntrada && !esAbono && String(body.tipo ?? "") === "APARTADO";
      let apartado: Record<string, unknown> | null = null;
      let apartadoCot: { cliente?: string; detalle?: string; codigo?: string; minimo: number; maximo: number } | null = null;
      if (esAnticipo) {
        apartado = (body.apartado && typeof body.apartado === "object") ? body.apartado as Record<string, unknown> : null;
        if (!apartado) return await rechazarSalida({ ok: false, error: "Falta qué se aparta." }, 400);
        const { data: cot, error: errCot } = await supabase.rpc("apartado_cotizar", { p_branch_id: sala, p_apartado: apartado });
        if (errCot || !cot) return await rechazarSalida({ ok: false, error: errCot?.message || "No se pudo leer lo que se aparta." }, 409);
        apartadoCot = cot as { cliente?: string; detalle?: string; codigo?: string; minimo: number; maximo: number };
        if (monto < Number(apartadoCot!.minimo) - 0.004 || monto > Number(apartadoCot!.maximo) + 0.004) {
          return await rechazarSalida({ ok: false, error: `El cobro va de $${Number(apartadoCot!.minimo).toFixed(2)} a $${Number(apartadoCot!.maximo).toFixed(2)}.` }, 409);
        }
        const texto = `Anticipo${apartadoCot!.codigo ? ` ${apartadoCot!.codigo}` : ""} · ${apartadoCot!.detalle ?? ""} · ${apartadoCot!.cliente ?? ""}`;
        concepto = texto.slice(0, 50);
        body.detalle = texto;
      }

      /* ── EL RETIRO AL CONTADO DE LO APARTADO (2026-10-20) ──────────────
       *
       * Si el anticipo se cobró en efectivo y el resto también se paga en
       * efectivo, se factura AL CONTADO por el total —la caja no acepta pago
       * parcial— y la factura vuelve a contar un efectivo que entró el día
       * del anticipo. Este vale lo saca: el cajón queda con lo que de verdad
       * hay. Lo decide la base: el monto es el anticipo en efectivo, entero,
       * y sólo vale si TODO lo pagado fue en efectivo de la caja (lo demás va
       * al crédito, ver `aplicar_anticipo` de creditos-erp). Una vez por
       * reserva o encargo: lo frena su índice único. */
      const esAplicaAnticipo = !esEntrada && String(body.tipo ?? "") === "APLICA_ANTICIPO";
      let aplicaRef: { reserva_id?: number; encargo_id?: number; saldo_uso_id?: number } | null = null;
      // Lo demás del mismo cliente que va en la misma factura (2026-12-26): un solo vale.
      let aplicaOtros: ({ reserva_id: number } | { encargo_id: number })[] = [];
      if (esAplicaAnticipo) {
        const ref = body.aplicar && typeof body.aplicar === "object" ? body.aplicar as Record<string, unknown> : null;
        if (!ref || !(ref.reserva_id || ref.encargo_id || ref.saldo_uso_id)) return await rechazarSalida({ ok: false, error: "Falta qué se retira." }, 400);
        // Un saldo a favor apartado para pagar una factura (2026-11-21) se aplica igual que un anticipo.
        aplicaRef = ref.reserva_id ? { reserva_id: Number(ref.reserva_id) }
          : ref.encargo_id ? { encargo_id: Number(ref.encargo_id) } : { saldo_uso_id: Number(ref.saldo_uso_id) };
        const { data: v, error: errV } = await supabase.rpc("apartado_para_retirar", { p_branch_id: sala, p_apartado: aplicaRef });
        if (errV || !v) return await rechazarSalida({ ok: false, error: errV?.message || "No se pudo leer lo apartado." }, 409);
        if (v.aplicado) return await rechazarSalida({ ok: false, error: "El anticipo de esto ya se aplicó." }, 409);
        if (!v.listo) return await rechazarSalida({ ok: false, error: "Todavía no está listo para retirar." }, 409);
        if (Number(v.otras_formas) > 0.004 || Number(v.en_linea) > 0.004) {
          return await rechazarSalida({ ok: false, error: "Parte del anticipo no fue en efectivo: se factura al crédito y se abona." }, 409);
        }
        const leidos = leerOtrosDelVale(aplicaRef, ref.otros);
        if ("error" in leidos) return await rechazarSalida({ ok: false, error: leidos.error }, 400);
        aplicaOtros = leidos.otros;
        const todos = [v];
        for (const otro of aplicaOtros) {
          const { data: o, error: errO } = await supabase.rpc("apartado_para_retirar", { p_branch_id: sala, p_apartado: otro });
          if (errO || !o) return await rechazarSalida({ ok: false, error: errO?.message || "No se pudo leer lo apartado." }, 409);
          const no = noVaEnElVale(o, v);
          if (no) return await rechazarSalida({ ok: false, error: no }, 409);
          todos.push(o);
        }
        const suma = Math.round(todos.reduce((s, x) => s + Number(x.efectivo) * 100, 0)) / 100;
        if (!(Number(v.efectivo) > 0) || Math.abs(suma - monto) > 0.004) {
          return await rechazarSalida({ ok: false, error: `El vale es por el anticipo en efectivo: $${suma.toFixed(2)}.` }, 409);
        }
        const { corto, texto } = textoDelVale(todos);
        concepto = corto.slice(0, 50);
        body.detalle = texto;
        body.recibe = String(v.cliente ?? "").slice(0, 60);
      }

      /* ── EL ABONO DE CLIENTE ────────────────────────────────────────────
       *
       * Es un ingreso con un contrato encima: el dinero entra al cajón igual
       * que cualquier otro, y además queda una fila que dice a quién, por qué
       * producto y hasta cuándo. Va por ESTE camino y no por uno propio porque
       * el movimiento de caja es exactamente el mismo — separarlo daría dos
       * maneras de meter dinero al cajón, y la segunda se olvidaría de algo.
       *
       * El ORDEN importa y no es libre:
       *   1. el folio, que es lo que va impreso y en el concepto;
       *   2. el movimiento del portal, ANTES de tocar la caja (patrón de acá);
       *   3. la fila del abono, ligada al movimiento;
       *   4. recién entonces la caja.
       *
       * Si (4) falla, queda un abono con su movimiento sin `erp_movimiento_id`:
       * un intento VISIBLE que se puede reintentar. Al revés —tocar la caja
       * primero— dejaría dinero adentro sin nada que dijera de quién es. */
      let folio: string | null = null;
      let cliente = "";
      let telefono: string | null = null;
      let renglones: unknown[] = [];
      let total: number | null = null;
      let venceEl = "";
      if (esAbono) {
        cliente = String(body.cliente_nombre ?? "").trim();
        telefono = String(body.cliente_telefono ?? "").trim() || null;
        renglones = Array.isArray(body.renglones) ? body.renglones : [];
        total = body.total == null || body.total === "" ? null : Number(body.total);
        venceEl = String(body.vence_el ?? "").trim();
        if (cliente.length < 3) return await rechazarSalida({ ok: false, error: "Falta el nombre del cliente." }, 400);
        if (!renglones.length) return await rechazarSalida({ ok: false, error: "Falta qué se está apartando." }, 400);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(venceEl)) return await rechazarSalida({ ok: false, error: "Falta hasta cuándo vale la reserva." }, 400);
        // El total NO puede ser menor que lo que ya pagó: sería un saldo
        // negativo impreso en un comprobante que el cliente se lleva.
        if (total != null && Number.isFinite(total) && total < monto) {
          return await rechazarSalida({ ok: false, error: "El abono no puede ser mayor que el total del producto." }, 400);
        }

        const { data: f, error: errFolio } = await supabase
          .rpc("siguiente_folio_de_abono", { p_branch_id: sala });
        // Sin folio no se sigue: el comprobante SE IDENTIFICA por él, y uno
        // inventado acá no coincidiría con la serie que la función lleva.
        if (errFolio || !f) {
          console.error(`[operar-caja] abono sala=${sala}: folio: ${errFolio?.message}`);
          return await rechazarSalida({ ok: false, error: "No se pudo generar el numero del comprobante." }, 503);
        }
        folio = String(f);
        // El concepto que ve la caja lleva el folio: es lo único que ata el
        // movimiento con el papel cuando alguien mira del otro lado.
        concepto = `Abono ${folio} ${cliente}`;
      }

      // La fila del portal se escribe ANTES: si la caja lo acepta y el portal no
      // llega a anotarlo, queda un movimiento sin respaldo y sin forma de
      // corregirlo. Al revés, una fila sin `erp_movimiento_id` es un intento
      // visible que se puede reintentar.
      /* ── QUIEN SE LLEVA EL EFECTIVO ─────────────────────────────────────
       *
       * El vale es el de un solo uso de `identidad_vales` —cinco minutos, un
       * consumo, verificado contra la persona— y lo consume el SERVIDOR, que es
       * el unico que lo puede comprobar. El navegador solo lo transporta y
       * nunca ve el secreto con el que se emitio.
       *
       * Se consume ANTES de escribir nada: si la identidad no se puede probar,
       * no hay movimiento y no se mueve un centavo. Al reves —escribir y
       * comprobar despues— dejaria plata salida a nombre de nadie.
       *
       * `metodo` sale del vale y no del cuerpo del pedido: es el vale el que
       * sabe si fue carne o contrasena, y dejar que lo diga el navegador
       * permitiria escribir «carne» sobre una comprobacion que fue de otra
       * clase. */
      /* ── LA PARTE DEL CAJÓN DE UNA SALIDA QUE SALIÓ PRIMERO DE UNA BOLSA ──
       *
       * «primero la bolsa y luego de caja. el vale sale 1 solo» (usuario,
       * 2026-10-02). La bolsa ya se descontó en `registrar_salida_de_bolsa`;
       * esto anota el resto y lo LIGA a esa operación, que es lo que hace de
       * las dos una sola salida: un vale, y se anulan juntas.
       *
       * La operación se RELEE: el navegador manda un id y nada más. Tiene que
       * ser de esta sala, de quien está escribiendo y de hace minutos — sin eso
       * cualquiera podría colgarle un retiro del cajón a una salida ajena.
       *
       * Y la identidad de quien retira se HEREDA de ella: ya se comprobó contra
       * el servidor y el vale de identidad es de un solo uso, así que pedirlo
       * otra vez dejaría la salida a medias justo después de abrir la bolsa. */
      let operacionBolsa: { id: number; recibido_por: string | null; recibido_metodo: string | null } | null = null;
      if (!esEntrada && body.operacion_bolsa != null && body.operacion_bolsa !== "") {
        const opId = Number(body.operacion_bolsa);
        if (!Number.isFinite(opId)) return await rechazarSalida({ ok: false, error: "La parte de la bolsa no es válida." }, 400);
        const { data: op, error: errOp } = await supabase.from("bolsas_operaciones")
          .select("id, branch_id, registrado_por, registrado_at, anulada_at, recibido_por, recibido_metodo")
          .eq("id", opId).maybeSingle();
        if (errOp) throw new Error(`leyendo la parte de la bolsa: ${errOp.message}`);
        if (!op || op.anulada_at) {
          return await rechazarSalida({ ok: false, error: "La parte de la bolsa no existe o ya se anuló." }, 409);
        }
        if (Number(op.branch_id) !== sala) {
          return await rechazarSalida({ ok: false, error: "La parte de la bolsa es de otra sucursal." }, 400);
        }
        if (op.registrado_por !== quien.id) {
          return await rechazarSalida({ ok: false, error: "La parte de la bolsa la registró otra persona." }, 403);
        }
        if (Date.now() - new Date(op.registrado_at).getTime() > 15 * 60_000) {
          return await rechazarSalida({ ok: false, error: "La parte de la bolsa se registró hace demasiado. Registra la salida entera otra vez." }, 409);
        }
        operacionBolsa = op as { id: number; recibido_por: string | null; recibido_metodo: string | null };
      }

      let recibidoPor: string | null = null;
      let recibidoMetodo: string | null = null;
      if (operacionBolsa?.recibido_por) {
        recibidoPor = operacionBolsa.recibido_por;
        recibidoMetodo = operacionBolsa.recibido_metodo;
      } else if (!esEntrada && body.recibido_por) {
        const { data: metodo, error: errVale } = await supabase
          .rpc("consumir_vale_de_identidad", {
            p_vale: body.vale ?? null, p_persona: String(body.recibido_por),
          });
        if (errVale) {
          console.error(`[operar-caja] salida sala=${sala}: identidad: ${errVale.message}`);
          // El vale pudo gastarlo este MISMO envío, que llegó dos veces: entre
          // gastarlo y escribir su fila pasa un momento.
          for (let i = 0; i < 6 && salidaSinFila && await sigueSinFila(); i++) await new Promise((ok) => setTimeout(ok, 500));
          return await rechazarSalida({ ok: false, error: errVale.message }, 403);
        }
        recibidoPor = String(body.recibido_por);
        recibidoMetodo = metodo ? String(metodo) : null;
      }

      const { data: fila, error: errFila } = await supabase
        .from("caja_movimientos_portal")
        .insert({
          branch_id: sala, tipo: esEntrada ? "ENTRADA" : "SALIDA",
          monto: Number(dosDecimales(monto)), concepto,
          /* El concepto COMPLETO, sin el recorte a 50 que exige el campo del
           * sistema de la caja. `concepto` es lo que se pudo MANDAR allá;
           * esto es lo que se ESCRIBIÓ. Son dos verdades distintas, y hasta el
           * 2026-09-02 se guardaba sólo la primera: la remesa de $50 de Salud 4
           * quedó como «… · MONEYGRAM · PAGO D», cortada a la mitad de la nota.
           *
           * Se guarda sólo si dice MÁS que el recortado: si son iguales, dos
           * copias del mismo texto no agregan nada y `null` deja claro que no
           * hubo nada que recortar. */
          detalle: body.detalle && String(body.detalle).trim() !== concepto
            ? String(body.detalle).trim().slice(0, 500)
            : null,
          /* QUÉ fue, además de cuánto. El concepto sigue siendo texto libre —es
           * el detalle: «Neurobion 25000»— y el tipo es lo que se puede sumar.
           * Sin él, la aplicación de inyección estaba escrita de quince maneras
           * y nadie podía decir cuánto entró por aplicaciones en un mes.
           *
           * La FK lo valida: un código inventado hace fallar el INSERT antes de
           * que el dinero se mueva, que es el orden correcto. `null` sigue
           * siendo válido y es lo que tienen las filas viejas. */
          tipo_codigo: body.tipo ? String(body.tipo).slice(0, 40) : null,
          numero_boleta: body.boleta ? String(body.boleta).slice(0, 40) : null,
          foto_url: body.foto_url ? String(body.foto_url) : null,
          // Se manda ahora mismo: un reenvío no lo toma en los próximos 90 s
          // (ver `resolverSinNumero`). En espera, queda libre para el primero.
          envio_intentado_at: (!noEfectivo && (!cajaSimulada || simular) && !cajaEnEspera) ? new Date().toISOString() : null,
          /* QUÉ LEYÓ la máquina de esa foto, tal cual lo contestó.
           *
           * `bolsas_operaciones` ya lo guardaba y el cajón no. La boleta 018540
           * de Salud 4 (5-sep-2026) dice US$240.50 y el lector puso 248.50 —el
           * cero de estas impresoras lleva una barra diagonal que a la
           * resolución en que la foto viaja se confunde con un 8—, y la única
           * evidencia que quedó de esa lectura fue la frase que una persona
           * escribió al pedir la corrección. Sin rastro no se puede contar
           * cuántas veces falla, ni saber si algo lo mejoró.
           *
           * No frena nada y no se valida campo por campo: es auditoría de lo que
           * contestó un tercero, y recortarla a lo que hoy entendemos perdería
           * justo el campo nuevo del día que haga falta. */
          foto_lectura: lecturaParaGuardar(body.lectura),
          // Y si ese monto lo respalda el papel o lo puso una persona. Sale de
          // comparar las dos cosas que esta función ya tiene en la mano.
          monto_origen: origenDelMonto(body.lectura, Number(dosDecimales(monto)), body.monto_cotejado === true),
          // Las dos mitades de «quien recibio», y nunca las dos a la vez: o se
          // comprobo con carne, o se escribio un nombre porque el receptor no
          // es de la casa.
          recibido_por: recibidoPor,
          recibido_metodo: recibidoMetodo,
          recibido_texto: !esEntrada && !recibidoPor && body.recibe
            ? String(body.recibe).slice(0, 60) : null,
          fecha: diaAbierto, erp_apertura_id: Number(estado.aper),
          registrado_por: quien.id,
          // La clave de ESTE envío: su índice único es lo que hace que dos
          // peticiones en paralelo no puedan escribir dos movimientos.
          clave_envio: claveEnvio,
          // De qué salida de bolsa es el resto, si lo es. Ver `operacionBolsa`.
          bolsa_operacion_id: operacionBolsa?.id ?? null,
          // La factura y el asegurado de un pago de Mapfre. Ver `esMapfre`.
          invoice_id: mapfreFactura,
          customer_id: mapfreAsegurado,
          // El vale del retiro nace ligado: su índice único impide un segundo.
          reserva_id: aplicaRef?.reserva_id ?? null,
          encargo_id: aplicaRef?.encargo_id ?? null,
          forma_pago: formaPago,
          comprobante_total: comprobanteTotal,
        })
        .select("*").single();

      /* Las dos peticiones pasaron la comprobación de arriba a la vez.
       *
       * Es EL caso real: en producción los `erp_movimiento_id` volvieron en
       * orden invertido respecto al de inserción, o sea que viajaban juntas. La
       * comprobación de arriba sola no alcanza —entre leer y escribir hay un
       * hueco—; lo que decide es el índice único, y acá se traduce su rechazo a
       * la misma respuesta que hubiera dado la primera. */
      if (errFila?.code === "23505" && claveEnvio) {
        const { data: ya, error: errRelectura } = await supabase
          .from("caja_movimientos_portal")
          .select("*").eq("clave_envio", claveEnvio).maybeSingle();
        /* Si NO se pudo releer, no se inventa una respuesta buena: cae al
         * `throw` de abajo y quien llama ve que algo falló. Decir «ok» sin
         * tener la fila en la mano sería afirmar que el movimiento existe sin
         * haberlo comprobado — y el índice ya garantizó que no se duplicó. */
        if (errRelectura) {
          console.error(`[operar-caja] ${accion} carrera clave=${claveEnvio}: ${errRelectura.message}`);
        }
        if (ya) {
          console.log(`[operar-caja] ${accion} carrera: clave=${claveEnvio} gano la fila ${ya.id}`);
          // El otro la está mandando y la caja todavía no contesta: «ya estaba»
          // sería darla por hecha sin saberlo.
          if (!ya.anulado_at && !ya.erp_movimiento_id && ya.envio_intentado_at) {
            return json({ ok: false, sin_confirmar: true, movimiento_del_portal: ya.id,
              error: "Ese movimiento ya se está anotando. No lo repitas: confírmalo en un minuto." }, 409);
          }
          return json({
            ok: true, movimiento_del_portal: ya.id, movimiento_en_caja: ya.erp_movimiento_id,
            abono: null, movimiento: ya, repetido: true,
          });
        }
      }
      // El índice `caja_mov_portal_una_parte_por_operacion`: esa salida ya
      // tiene su parte de la caja viva.
      if (errFila?.code === "23505" && operacionBolsa) {
        return json({ ok: false, error: "Esa salida ya tiene su parte de la caja anotada." }, 409);
      }
      // El índice de Mapfre: otro envío cobró esa factura en el medio.
      if (errFila?.code === "23505" && esMapfre) {
        return json({ ok: false, error: "Esa factura de Mapfre ya tiene su pago anotado." }, 409);
      }
      if (errFila?.code === "23505" && aplicaRef) {
        // Esta fila no se escribió y otro vale ya tiene ese anticipo: este no salió.
        return json({ ok: false, no_salio: true, error: "El anticipo de esto ya se aplicó." }, 409);
      }
      if (errFila) throw new Error(`guardando el movimiento: ${errFila.message}`);

      /* Los traslados que paga este vale. Se ligan ANTES de mandarlo a la caja:
       * si otro vale ganó uno en el medio (índice `caja_movimiento_traslados_una_vez`),
       * este se anula sin haber salido de aquí. */
      if (traslados.length) {
        const { error: errLig } = await supabase.from("caja_movimiento_traslados")
          .insert(traslados.map((traslado_id) => ({ movimiento_id: fila.id, traslado_id })));
        if (errLig) {
          console.error(`[operar-caja] ${accion} traslados mov=${fila.id}: ${errLig.message}`);
          const { error: errAn } = await supabase.from("caja_movimientos_portal")
            .update({ anulado_at: new Date().toISOString(), anulado_por: quien.id,
                      anulado_motivo: "No se pudieron ligar los traslados del vale." })
            .eq("id", fila.id);
          if (errAn) console.error(`[operar-caja] ${accion} anular mov=${fila.id}: ${errAn.message}`);
          // La fila quedó anulada antes de tocar la caja: no salió (G1).
          const sinAnular = !errAn && !esEntrada ? await anularBolsaQueNoSalio(fila.bolsa_operacion_id, Number(fila.id), "La salida no se hizo: no salió dinero de la caja.") : null;
          return json({ ok: false, ...(!errAn && !esEntrada ? { no_salio: true, movimiento_del_portal: fila.id } : {}),
            ...deLaBolsa(sinAnular),
            error: (errLig.code === "23505"
              ? "Uno de los traslados ya se pagó en otro vale." : "No se pudieron ligar los traslados. Vuelve a intentarlo.")
              + (sinAnular?.texto ?? "") }, 409);
        }
      }

      let abono: Record<string, unknown> | null = null;
      if (esAbono) {
        const { data: fa, error: errAbono } = await supabase
          .from("abonos_de_cliente")
          .insert({
            folio, branch_id: sala, fecha: diaAbierto,
            cliente_erp_id: body.cliente_erp_id ? Number(body.cliente_erp_id) : null,
            cliente_nombre: cliente, cliente_telefono: telefono,
            total: total != null && Number.isFinite(total) ? Number(dosDecimales(total)) : null,
            abonado: Number(dosDecimales(monto)),
            renglones, vence_el: venceEl,
            anotado_por: quien.id, movimiento_ingreso_id: fila.id,
          })
          .select("*").single();
        // Si el abono no se puede escribir, el dinero TODAVÍA no entró a la
        // caja: se para acá y queda sólo el intento del movimiento, que es
        // visible y sin plata movida. Seguir daría un ingreso sin contrato —el
        // caso que este circuito existe para que no pase.
        if (errAbono) {
          console.error(`[operar-caja] abono sala=${sala} folio=${folio}: ${errAbono.message}`);
          return json({ ok: false, error: "No se pudo guardar el abono. No se movio dinero." }, 500);
        }
        abono = fa;
      }

      /* Las aplicaciones se escriben ANTES de tocar la caja, igual que el
       * abono, y nacen SIN CONFIRMAR: si la caja rechaza, quedan ligadas a un
       * intento y no se pueden canjear. Se confirman abajo, cuando la caja
       * aceptó. La función vuelve a validar bajo candado: entre cotizar y
       * esto pudo cobrarse el mismo renglón desde otra caja.
       *
       * Si no se pueden escribir, el movimiento se ANULA acá mismo y no se
       * toca la caja: un cobro sin su control es justo lo que esto viene a
       * cerrar. */
      let aplicaciones: Record<string, unknown> | null = null;
      if (esAplicacion && aplicacion) {
        const { data: reg, error: errReg } = await supabase.rpc("inyeccion_registrar", {
          p_cobro_id: fila.id,
          p_origen: String(aplicacion.origen),
          p_items: aplicacion.origen === "COMPRADA" ? (aplicacion.items ?? []) : [{ lote: aplicacion.lote ?? "", vence: aplicacion.vence ?? "" }],
          p_cantidad: aplicacion.origen === "TRAIDA" ? Number(aplicacion.cantidad ?? 0) : null,
          p_producto: aplicacion.origen === "TRAIDA" ? String(aplicacion.producto ?? "") : null,
          p_aplicar_ahora: Number(aplicacion.aplicar_ahora ?? 0),
          p_por: quien.id,
          // A nombre de quién quedan las pendientes. La pantalla lo pide cuando
          // queda alguna; sin él, la comprada toma el nombre de la factura.
          p_cliente: aplicacion.cliente ? String(aplicacion.cliente).slice(0, 80) : null,
        });
        if (errReg) {
          console.error(`[operar-caja] aplicacion sala=${sala} fila=${fila.id}: ${errReg.message}`);
          const { error: errAnular } = await supabase.from("caja_movimientos_portal")
            .update({ anulado_at: new Date().toISOString(), anulado_motivo: "No se pudieron registrar las aplicaciones",
                      updated_at: new Date().toISOString() })
            .eq("id", fila.id);
          if (errAnular) console.error(`[operar-caja] aplicacion fila=${fila.id}: anular: ${errAnular.message}`);
          return json({ ok: false, error: `${errReg.message} No se movio dinero.` }, 409);
        }
        aplicaciones = reg as Record<string, unknown>;

        /* La que trajo el cliente, ligada a su FICHA si la sala la eligió
         * (2026-10-06): así entra a su historial y la ve en la app. Las
         * compradas ya la toman de la factura. Que falle esto no deshace el
         * cobro —el dinero y las aplicaciones ya quedaron bien—: se avisa en
         * el registro y la aplicación queda con el nombre escrito, como antes. */
        const fichaId = Number(aplicacion.customer_id);
        if (aplicacion.origen === "TRAIDA" && Number.isInteger(fichaId) && fichaId > 0) {
          const { data: ficha, error: errFicha } = await supabase.from("customers").select("id").eq("id", fichaId).maybeSingle();
          if (errFicha) console.error(`[operar-caja] aplicacion fila=${fila.id}: ficha ${fichaId}: ${errFicha.message}`);
          else if (ficha) {
            const { error: errLiga } = await supabase.from("inyeccion_aplicaciones")
              .update({ customer_id: fichaId }).eq("cobro_id", fila.id).is("customer_id", null);
            if (errLiga) console.error(`[operar-caja] aplicacion fila=${fila.id}: ligar ficha ${fichaId}: ${errLiga.message}`);
          }
        }
      }

      /* El vale del retiro RECLAMA su aplicación antes de tocar la caja: una
       * por reserva o encargo, también contra el abono al crédito que pudiera
       * estar haciéndose a la vez desde otra pantalla. */
      if (aplicaRef) {
        // Con varios se reclaman TODOS en una sola operación: o todos, o ninguno.
        const { error: errRec } = aplicaOtros.length
          ? await supabase.rpc("apartados_reclamar_vale", {
            p_branch_id: sala, p_movimiento: fila.id, p_apartados: [aplicaRef, ...aplicaOtros],
            p_monto: Number(dosDecimales(monto)), p_employee: quien.id,
          })
          : await supabase.rpc("apartado_aplicacion_registrar", {
          p_branch_id: sala, p_apartado: aplicaRef, p_modo: "VALE", p_monto: Number(dosDecimales(monto)),
          p_credito: null, p_movimiento: fila.id, p_employee: quien.id, p_entregar: false,
        });
        if (errRec) {
          console.error(`[operar-caja] retiro fila=${fila.id}: reclamar: ${errRec.message}`);
          const { error: errAn } = await supabase.from("caja_movimientos_portal")
            .update({ anulado_at: new Date().toISOString(), anulado_motivo: "El anticipo ya estaba aplicado",
                      reserva_id: null, encargo_id: null, clave_envio: null, updated_at: new Date().toISOString() })
            .eq("id", fila.id);
          if (errAn) console.error(`[operar-caja] retiro fila=${fila.id}: anular: ${errAn.message}`);
          return json({ ok: false, ...(aplicaOtros.length && !errAn ? { no_salio: true } : {}), error: aplicaOtros.length
            ? "Uno de los anticipos ya se aplicó o cambió. No se movió dinero. Cierra y vuelve a abrir."
            : "El anticipo de esto ya se aplicó. No se movió dinero." }, 409);
        }
      }

      /* El anticipo se aplica ANTES de tocar la caja, como las aplicaciones:
       * así el concepto que viaja lleva el código de la reserva. Si no se
       * puede, el movimiento se anula y no se mueve dinero. Si después la caja
       * rechaza el efectivo, `apartado_deshacer` lo devuelve todo. */
      let apartadoRes: Record<string, unknown> | null = null;
      if (esAnticipo && apartado) {
        const { data: ap, error: errAp } = await supabase.rpc("apartado_aplicar", {
          p_branch_id: sala, p_apartado: apartado, p_movimiento: fila.id,
          p_monto: Number(dosDecimales(monto)), p_forma: formaPago, p_employee: quien.id,
        });
        if (errAp || !ap) {
          console.error(`[operar-caja] anticipo sala=${sala} fila=${fila.id}: ${errAp?.message}`);
          const { error: errAnular } = await supabase.from("caja_movimientos_portal")
            .update({ anulado_at: new Date().toISOString(), anulado_motivo: "No se pudo aplicar el anticipo",
                      // Sin la clave, el reintento del MISMO envío vuelve a intentar en vez
                      // de contestar con este intento muerto.
                      clave_envio: null, updated_at: new Date().toISOString() })
            .eq("id", fila.id);
          if (errAnular) console.error(`[operar-caja] anticipo fila=${fila.id}: anular: ${errAnular.message}`);
          return json({ ok: false, error: `${errAp?.message ?? "No se pudo aplicar el anticipo."} No se movio dinero.` }, 409);
        }
        apartadoRes = ap as Record<string, unknown>;
        if (apartadoRes.codigo && !apartadoCot?.codigo) {
          const texto = `Anticipo ${apartadoRes.codigo} · ${apartadoCot?.detalle ?? ""} · ${apartadoCot?.cliente ?? ""}`;
          concepto = texto.slice(0, 50);
          const { error: errConc } = await supabase.from("caja_movimientos_portal")
            .update({ concepto, detalle: texto, updated_at: new Date().toISOString() }).eq("id", fila.id);
          if (errConc) console.error(`[operar-caja] anticipo fila=${fila.id}: concepto: ${errConc.message}`);
          else { fila.concepto = concepto; fila.detalle = texto; }
        }
      }

      /* ── Lo que no es efectivo termina ACÁ ─────────────────────────────────
       *
       * No va a la caja: allá sería efectivo. Las aplicaciones se confirman
       * ya —el dinero entró, por otra vía— y, sin comprobante, se pide la
       * autorización con la MISMA función que usa el reenvío. Si pedirla
       * falla, el ingreso queda escrito sin autorización pedida: se dice, para
       * que no parezca autorizado. */
      if (noEfectivo) {
        let avisoNoEfectivo: string | null = null;
        if (aplicaciones) {
          const { error: errConf } = await supabase.from("inyeccion_aplicaciones")
            .update({ confirmada: true }).eq("cobro_id", fila.id);
          if (errConf) {
            console.error(`[operar-caja] aplicacion fila=${fila.id}: confirmar: ${errConf.message}`);
            avisoNoEfectivo = "El cobro quedó anotado, pero las aplicaciones no quedaron confirmadas. Avisa a Soporte.";
          }
        }
        if (sinComprobante) {
          const { error: errAut } = await supabase.rpc("caja_ingreso_pedir_autorizacion", {
            p_movimiento: fila.id, p_pide: quien.id, p_nota: motivoSinComprobante,
          });
          if (errAut) {
            console.error(`[operar-caja] autorizacion fila=${fila.id}: ${errAut.message}`);
            avisoNoEfectivo = "El ingreso quedó anotado, pero no se pudo pedir la autorización. Avisa a un supervisor o administrador.";
          }
        }
        const { data: escrita, error: errRel } = await supabase.from("caja_movimientos_portal")
          .select("*").eq("id", fila.id).single();
        if (errRel) console.error(`[operar-caja] ${accion} fila=${fila.id}: releyendo: ${errRel.message}`);
        return json({
          ok: true, movimiento_del_portal: fila.id, movimiento_en_caja: null, abono, aplicaciones, apartado: apartadoRes,
          movimiento: escrita ?? fila, no_va_a_caja: true,
          ...(avisoNoEfectivo ? { aviso: avisoNoEfectivo } : {}),
        });
      }

      // El concepto lleva el número del portal adelante: es lo único que ata
      // las dos filas cuando alguien mira del otro lado, y el campo trunca a 50.
      const conceptoCaja = `P${fila.id} ${concepto}`.slice(0, 50);
      // En pruebas no hay caja a la que mandarlo: se contesta como si la caja
      // hubiera aceptado, sin número de movimiento.
      /* El vale del retiro que la caja no acepta se ANULA: vivo, su índice
       * único trabaría la reserva para siempre («ya se aplicó») sin que el
       * dinero se haya movido. Lo mismo si la petición lanza. */
      const anularValeDeRetiro = async (motivo: string) => {
        if (!aplicaRef) return;
        const { error: errSu } = await supabase.from("apartado_aplicaciones").delete().eq("movimiento_id", fila.id);
        if (errSu) console.error(`[operar-caja] retiro fila=${fila.id}: soltar: ${errSu.message}`);
        const { error: errAn } = await supabase.from("caja_movimientos_portal")
          .update({ anulado_at: new Date().toISOString(), anulado_motivo: motivo, clave_envio: null, updated_at: new Date().toISOString() })
          .eq("id", fila.id);
        if (errAn) console.error(`[operar-caja] retiro fila=${fila.id}: anular: ${errAn.message}`);
      };
      let resp = "";
      try {
      resp = simular ? exigirRespuestaLegible((await enviarALaCajaParaPrueba(fila))!) : (cajaSimulada || cajaEnEspera) ? "" : exigirRespuestaLegible(await pedirALaCaja(esEntrada ? INGRESO : SALIDA, esEntrada
          ? {
            process: "ingreso", id_apertura: estado.aper!, id_empleado: estado.emp!,
            turno: estado.turno!, monto: dosDecimales(monto),
            concepto: conceptoCaja, id_tipo: ID_TIPO,
            /* El código de vendedor sale de QUIEN ESTÁ ADENTRO, no de un campo
             * (pedido del usuario, 31-ago). Era el único dato del formulario que
             * pedía teclear algo que el portal ya sabe, y un campo así se
             * escribe mal o se deja vacío: en los dos casos el ingreso queda a
             * nombre de nadie.
             *
             * Sale de la sesión y no del cuerpo del pedido a propósito — si
             * viajara desde el navegador, cualquiera podría anotar un ingreso a
             * nombre de otra persona.
             *
             * Va vacío cuando la ficha no tiene código: el sistema lo acepta así
             * (probado el 28-ago con el campo en blanco), y es preferible a
             * inventar un número que podría ser el de otra persona. */
            codigo_vendedor: String(quien.code ?? ""),
          }
          : {
            process: "salida", id_apertura: estado.aper!, id_empleado: estado.emp!,
            turno: estado.turno!, monto: dosDecimales(monto), concepto: conceptoCaja,
            proveedor: "", tipo_doc: "", n_doc: String(body.boleta ?? ""),
            // «Recibe» es un campo de SU formulario y lo escribe una persona: es
            // quien se llevó el efectivo. Antes iba «PORTAL», que dice quién lo
            // tecleó y no quién lo recibió — justo el dato que el papel existe
            // para conservar.
            recibe: String(body.recibe ?? "").slice(0, 60), id_tipo: ID_TIPO,
          }));
      } catch (e) {
        /* Una salida sin respuesta: la caja pudo haberla anotado. Antes de
         * decidir se mira la caja por `P{id}` (Revisión, 2026-12-21): anular
         * algo que sí salió deja libre el reintento, y el reintento saca el
         * efectivo dos veces. */
        const mirarLaCaja = async () => {
          const pr = await buscarCajaParaPrueba(fila);
          return pr !== undefined ? pr : await buscarEnLaCaja(cookie, String(fila.fecha), Number(fila.id));
        };
        if (aplicaRef) {
          const visto = await mirarLaCaja();
          if (visto?.id) {
            // Salió: sigue como si la caja hubiera contestado que sí.
            console.error(`[operar-caja] retiro fila=${fila.id}: sin respuesta, pero la caja lo tiene (${visto.id})`);
            resp = JSON.stringify({ typeinfo: "Success", id_mov: visto.id });
          } else {
            /* No aparece o no se pudo mirar: el vale queda VIVO y sin número
             * (Revisión, 2026-12-21). Que no esté recién cortada la respuesta
             * no prueba que no salió: la caja puede anotarlo segundos después.
             * Lo anula `resolverSinNumero`, y sólo si la caja sigue sin tenerlo
             * cuando el reclamo de 90 s del envío ya venció. */
            console.error(`[operar-caja] retiro fila=${fila.id}: sin respuesta; la caja ${visto ? "todavía no lo tiene" : "no se pudo mirar"}: ${String((e as Error)?.message ?? e)}`);
            await anotarFallaDeLaCaja(supabase, quien.id, sala, accion, e, false);
            return json({ ok: false, sin_confirmar: true, movimiento_del_portal: fila.id,
              error: "La caja no contestó y no se sabe si el vale salió. Vuelve a tocar «Hacer el vale»: si ya salió, no se repite." }, 504);
          }
        } else
        /* Un ingreso común queda EN ESPERA (2026-11-03): la fila ya está, y el
         * reenvío mira la caja por `P{id}` antes de mandarlo, así que si la
         * caja sí lo anotó no se duplica. Sigue por el camino de siempre —la
         * autorización sin comprobante se pide igual— sin número de la caja. */
        if (puedeEsperarALaCaja(accion, body) && !apartadoRes && !aplicaciones) {
          console.error(`[operar-caja] ${accion} sin respuesta fila=${fila.id}, queda en espera: ${(e as Error)?.message ?? e}`);
          await anotarFallaDeLaCaja(supabase, quien.id, sala, accion, e, true);
          cajaEnEspera = true;
          resp = "";
        } else {
          /* El pago de un bono (H20) NO se anula acá: la caja pudo haberlo
           * anotado. La fila queda viva y sin número, el bono queda «enviado» y
           * `reservar_pago_bono` no deja pagarlo de nuevo (SIN_CONFIRMAR) hasta
           * que alguien mire la caja y lo resuelva. Lo que cambia es la
           * respuesta: antes era el `throw` crudo, que la pantalla leía como
           * «No se pudo pagar» e invitaba a repetirlo. */
          if (claveEnvio?.startsWith("bono-")) {
            console.error(`[operar-caja] bono sin respuesta fila=${fila.id}: ${(e as Error)?.message ?? e}`);
            return json({ ok: false, sin_confirmar: true, movimiento_del_portal: fila.id,
              error: "La caja no contestó y no se sabe si el bono salió. No lo repitas: revisa en la caja y resuélvelo desde «Sin confirmar»." }, 504);
          }
          /* Un ingreso: volver a apretar es SEGURO (2026-10-24). El reintento
           * viaja con la misma clave, cae en `resolverSinNumero` y mira la caja
           * antes de mandarlo. Antes era el `throw` crudo — un 500 sin explicación. */
          if (esEntrada) {
            console.error(`[operar-caja] ${accion} sin respuesta fila=${fila.id}: ${(e as Error)?.message ?? e}`);
            return json({ ok: false, sin_confirmar: true, movimiento_del_portal: fila.id,
              error: "La caja no contestó. Vuelve a apretar «Guardar»: el portal revisa si entró antes de mandarlo otra vez." }, 504);
          }
          /* Una salida —también la parte del cajón de una salida mixta— NO se
           * anula: la caja pudo haberla anotado (Revisión, 2026-12-21). Antes
           * era el `throw` crudo: la pantalla anulaba la bolsa y el reintento,
           * con otra clave, sacaba el efectivo dos veces. Si la caja ya la
           * tiene, sigue como aceptada; si no, queda viva y sin número, y el
           * reintento con la MISMA clave la resuelve en `resolverSinNumero`. */
          const visto = await mirarLaCaja();
          if (visto?.id) {
            console.error(`[operar-caja] salida fila=${fila.id}: sin respuesta, pero la caja la tiene (${visto.id})`);
            resp = JSON.stringify({ typeinfo: "Success", id_mov: visto.id });
          } else {
            console.error(`[operar-caja] salida sin respuesta fila=${fila.id}: ${String((e as Error)?.message ?? e)}`);
            await anotarFallaDeLaCaja(supabase, quien.id, sala, accion, e, false);
            return json({ ok: false, sin_confirmar: true, movimiento_del_portal: fila.id,
              error: "La caja no contestó y no se sabe si la salida se hizo. No la anotes otra vez: la estamos confirmando con la caja." }, 504);
          }
        }
      }

      if ((!cajaSimulada || simular) && !cajaEnEspera && !exito(resp)) {
        console.error(`[operar-caja] ${accion} sala=${sala} fila=${fila.id}: ${resp.slice(0, 1000)}`);
        await anularValeDeRetiro("La caja no aceptó el vale");
        /* La caja CONTESTÓ que no: el bono no salió. Se anula la fila —sin
         * tocar `clave_envio`, que es como el trigger `caja_movimiento_sigue_bono`
         * encuentra el pago y lo pasa a 'anulado'—; si no, quedaba vivo y sin
         * número y a los 3 minutos se leía como «sin confirmar» un rechazo que
         * sí se conoce. Un reintento con la misma clave contesta «anulado». */
        if (claveEnvio?.startsWith("bono-")) {
          const { error: errAnB } = await supabase.from("caja_movimientos_portal")
            .update({ anulado_at: new Date().toISOString(), anulado_motivo: "La caja no aceptó la salida del bono", anulado_por: quien.id,
              updated_at: new Date().toISOString() })
            .eq("id", fila.id);
          if (errAnB) console.error(`[operar-caja] bono fila=${fila.id}: anular: ${errAnB.message}`);
        }
        /* Una SALIDA que la caja rechazó con todas las letras no salió
         * (Revisión, 2026-12-21). Antes quedaba viva, sin número y con su
         * intento anotado: el corte la frenaba y `anular_salida_de_bolsa` se
         * negaba a anular la bolsa de una mixta, con el dinero de la bolsa ya
         * descontado. Se anula —la clave se queda, para que el reintento con la
         * misma clave conteste lo mismo— y se dice `no_salio`: es la única marca
         * con la que la pantalla puede anular la bolsa y olvidar la pendiente.
         * El vale del retiro y el bono ya se anularon arriba por su camino. */
        const esSalida = String(fila.tipo) === "SALIDA";
        if (esSalida && !aplicaRef && !claveEnvio?.startsWith("bono-")) {
          const { error: errAnS } = await supabase.from("caja_movimientos_portal")
            .update({ anulado_at: new Date().toISOString(), anulado_motivo: "La caja no aceptó la salida", anulado_por: quien.id,
              updated_at: new Date().toISOString() })
            .eq("id", fila.id).is("erp_movimiento_id", null);
          if (errAnS) {
            // Sin anular, no se puede decir que no salió con la fila viva: se
            // contesta el rechazo sin la marca y la fila sigue su camino.
            console.error(`[operar-caja] salida fila=${fila.id}: anular tras el rechazo: ${errAnS.message}`);
            return json({ ok: false, movimiento_del_portal: fila.id,
              error: "La caja no aceptó la salida. Vuelve a intentarlo; si sigue igual, avisa a Soporte." }, 502);
          }
        }
        // El efectivo no entró: la reserva o el encargo vuelven a como estaban.
        if (apartadoRes) {
          const { error: errDes } = await supabase.rpc("apartado_deshacer", { p_movimiento: fila.id });
          if (errDes) console.error(`[operar-caja] anticipo fila=${fila.id}: deshacer: ${errDes.message}`);
        }
        if (esSalida) {
          // La marca sólo si la fila quedó anulada de verdad (por cualquiera
          // de los tres caminos de arriba): con la fila viva, no se sabe.
          const { data: quedo, error: errQuedo } = await supabase.from("caja_movimientos_portal")
            .select("anulado_at").eq("id", fila.id).maybeSingle();
          if (errQuedo || !quedo?.anulado_at) {
            console.error(`[operar-caja] salida fila=${fila.id}: rechazada pero sin anular: ${errQuedo?.message ?? "viva"}`);
            return json({ ok: false, movimiento_del_portal: fila.id,
              error: "La caja no aceptó la salida. Vuelve a intentarlo; si sigue igual, avisa a Soporte." }, 502);
          }
          const sinAnular = await anularBolsaQueNoSalio(fila.bolsa_operacion_id, Number(fila.id));
          return json({
            ok: false, no_salio: true, movimiento_del_portal: fila.id, ...deLaBolsa(sinAnular),
            error: `La caja no aceptó la salida: no salió dinero. ${anotarDeNuevo}${sinAnular?.texto || " Si sigue igual, avisa a Soporte."}`,
          }, 502);
        }
        return json({
          ok: false, movimiento_del_portal: fila.id,
          error: "La caja no aceptó el movimiento. Vuelve a intentarlo; si sigue igual, avisa a Soporte.",
        }, 502);
      }
      let idMov: number | null = null;
      try { idMov = Number(JSON.parse(resp)?.id_mov) || null; } catch { idMov = null; }

      /* La caja aceptó: recién ahora las aplicaciones valen. Se confirman
       * antes de ligar el número del sistema porque son lo que el cliente se
       * lleva pagado; si esto falla, el dinero entró y el control no — se dice
       * y queda en el log, para confirmarlas a mano. */
      let avisoAplicaciones: string | null = null;
      // El vale salió: el anticipo queda aplicado y lo apartado, entregado.
      if (aplicaRef) {
        /* La aplicación ya se reclamó antes de la caja; la entrega va APARTE:
         * si falla (la reserva venció, alguien la tocó), la aplicación queda
         * y se entrega después con «Entregado», sin otro vale. */
        if (aplicaOtros.length) {
          const { data: ent, error: errEnts } = await supabase.rpc("apartados_entregar_vale", { p_movimiento: fila.id, p_employee: quien.id });
          const faltan = (ent?.sin_entregar ?? []) as { codigo: string; error: string }[];
          if (errEnts || faltan.length) {
            console.error(`[operar-caja] retiro fila=${fila.id}: entregar varios: ${errEnts?.message ?? JSON.stringify(faltan)}`);
            avisoAplicaciones = `El vale salió, pero ${faltan.length ? faltan.map((f) => f.codigo).join(", ") : "algo"} no se marcó entregado. Márcalo con «Entregado».`;
          }
        }
        const { error: errEnt } = aplicaOtros.length ? { error: null }
          : await supabase.rpc("apartado_marcar_entregado", { p_apartado: aplicaRef, p_employee: quien.id });
        if (errEnt) {
          console.error(`[operar-caja] retiro fila=${fila.id}: entregar: ${errEnt.message}`);
          avisoAplicaciones = `El vale salió y el anticipo quedó aplicado, pero no se marcó entregado (${errEnt.message}). Márcalo con «Entregado».`;
        }
      }
      if (aplicaciones) {
        const { error: errConf } = await supabase.from("inyeccion_aplicaciones")
          .update({ confirmada: true }).eq("cobro_id", fila.id);
        if (errConf) {
          console.error(`[operar-caja] aplicacion fila=${fila.id}: confirmar: ${errConf.message}`);
          avisoAplicaciones = "El cobro entró, pero las aplicaciones no quedaron confirmadas. Avisa a Soporte.";
        }
      }
      // El efectivo ya se movió; sin comprobante, queda a la espera de quien
      // autoriza. La MISMA función que usa lo que no es efectivo.
      if (pideAutorizacion) {
        const { error: errAut } = await supabase.rpc("caja_ingreso_pedir_autorizacion", {
          p_movimiento: fila.id, p_pide: quien.id, p_nota: motivoSinComprobante,
        });
        if (errAut) {
          console.error(`[operar-caja] autorizacion fila=${fila.id}: ${errAut.message}`);
          avisoAplicaciones = "El movimiento quedó anotado, pero no se pudo pedir la autorización. Avisa a un supervisor o administrador.";
        } else {
          // Una salida menor de $25 pasa sola (2026-12-10): lo decide la base,
          // que la deja APROBADA y avisa a quien autoriza. Se relee para no
          // repetir el monto acá.
          const { data: aut, error: errRel } = await supabase.from("caja_movimientos_portal")
            .select("autorizacion").eq("id", fila.id).maybeSingle();
          if (errRel) console.error(`[operar-caja] releer autorizacion fila=${fila.id}: ${errRel.message}`);
          fila.autorizacion = aut?.autorizacion ?? "PENDIENTE";
          avisoAplicaciones ??= fila.autorizacion === "APROBADA"
            ? "Sin comprobante y menor de $25: pasó sin autorización. Se le avisó al supervisor."
            : "Sin comprobante: quedó pendiente de autorización.";
        }
      }

      const { error: errLigar } = await supabase.from("caja_movimientos_portal")
        .update({ erp_movimiento_id: idMov, updated_at: new Date().toISOString() })
        .eq("id", fila.id);
      // El movimiento ya ocurrió en la caja. Si no se pudo ligar, el portal
      // tiene la fila sin el número del sistema: se puede reintentar, pero
      // alguien tiene que enterarse.
      if (errLigar) {
        return json({ ok: true, movimiento_del_portal: fila.id, movimiento_en_caja: idMov, abono, aplicaciones, apartado: apartadoRes,
          aviso: avisoAplicaciones ?? "El movimiento se hizo, pero no se pudo enlazar con el del sistema." });
      }

      // El abono viaja de vuelta ENTERO: el comprobante se arma con la fila que
      // quedó escrita —con su folio y su vencimiento—, no con lo que el
      // navegador creía que estaba mandando. Si los dos difieren, el papel
      // tiene que decir lo que dice la base.
      // `fila` entera: el comprobante se arma con lo que QUEDÓ ESCRITO —su
      // número, su fecha, su boleta—, no con lo que el formulario creía estar
      // mandando. Mismo criterio que el papel del abono.
      return json({ ok: true, movimiento_del_portal: fila.id, movimiento_en_caja: idMov, abono,
        aplicaciones, apartado: apartadoRes, movimiento: fila,
        ...((avisoAplicaciones ?? (cajaEnEspera ? AVISO_EN_ESPERA : null)) ? { aviso: avisoAplicaciones ?? AVISO_EN_ESPERA } : {}),
        ...(cajaEnEspera ? { en_espera: true } : {}),
        ...(cajaSimulada ? { simulado: true } : {}) });
    }

    // ── CERRAR EL TURNO (último paso de cerrar el día) ──────────────────────
    //
    // La rama va con su `if` EXPLÍCITO y no de cola: cerrar no se deshace, y
    // ser el final del `try` la convertía en lo que pasa cuando ninguna otra
    // coincide. Ver el comentario de la lista de acciones.
    //
    // Esto NO emite el Z (descubierto el 1-sep: `cerrar_turno` sólo termina el
    // turno). El Z lo emite ANTES `hacer-corte-caja` con `tipo: 'Z'`, y ahí
    // viven los frenos que mandan —corte confirmado, ninguno sin resolver,
    // efectivo sin contar, preventas—. `cerrarElDia` (src/data/bolsas.js) llama
    // a esta acción recién cuando el Z salió. Los dos frenos de abajo repiten
    // los primeros a propósito: es la última puerta antes de algo que no se
    // deshace, y alguien podría llamar a esta acción sin pasar por el Z.
    //
    // El corte se cuenta del DÍA QUE LA CAJA TIENE ABIERTO —no de hoy—: una
    // caja que quedó abierta pasada la medianoche sigue en su día, y pedirle un
    // corte «de hoy» le exigiría cortar dos veces.
    if (accion !== "cerrar") return json({ ok: false, error: "Acción desconocida." }, 400);

    {
      // La lista ya se leyó arriba, con su error tratado como error.
      /* CONFIRMADO, no sólo hecho (regla del usuario, 1-sep): «que se cierre
       * caja si se confirma el corte, no al hacer el corte, ya que si fue
       * prueba el corte no es final».
       *
       * Pedía sólo que existiera un corte de tipo C, y un corte se puede
       * DESCARTAR —es la salida para un conteo mal hecho—. Pasó el 1-sep en
       * Salud 3: se hizo un corte de prueba, se descartó, y el cierre quedaba
       * habilitado igual. Cerrar sobre un conteo que nadie firmó deja el
       * efectivo del día sin contar ni una vez, y el cierre no se deshace. */
      const confirmados = (cortesDelDia ?? []).filter((c) => c.tipo === "C" && c.estado === "CONFIRMADO");
      if (!confirmados.length) {
        const hechos = (cortesDelDia ?? []).filter((c) => c.tipo === "C").length;
        return json({
          ok: false,
          error: hechos
            ? "El corte de esta caja todavía no está confirmado. Confírmalo antes de cerrar: "
              + "un corte descartado o sin revisar no cuenta, y el cierre no se deshace."
            : "Esta caja no tiene ningún corte del día. Haz el corte antes de cerrar: "
              + "si cierras ahora, el efectivo de toda la jornada queda sin contar y el cierre no se deshace.",
        }, 409);
      }

      /* ── Y NINGUNO PUEDE QUEDAR SIN RESOLVER (regla del usuario, 6-sep) ───
       *
       * El freno de arriba pide que HAYA uno confirmado; éste pide que no
       * quede NINGUNO a medias. No son el mismo freno y se ve en los datos:
       * Salud 1 el 5-sep cerró su día a las 22:04 con el corte de las 21:17 y
       * el de las 22:02 **los dos en PENDIENTE**, porque el del mediodía —el
       * de las 14:18— sí estaba confirmado y alcanzaba para pasar. O sea que
       * el efectivo de toda la tarde y la noche se cerró sin que nadie firmara
       * el conteo, y el cierre no se deshace.
       *
       * Los cortes del día se SUMAN —el de la noche contiene al de la
       * mañana—, así que uno sin resolver deja sin base a todos los que vienen
       * después: `resolver_corte_caja` ya se niega a confirmar salteado. Cerrar
       * encima de eso convierte un pendiente en algo que ya no se puede
       * arreglar. */
      const sinResolver = (cortesDelDia ?? []).filter(
        (c) => c.tipo === "C" && c.estado === "PENDIENTE");
      if (sinResolver.length) {
        const horas = sinResolver.map((c) => hora12(c.hora))
          .filter(Boolean).join(", ");
        return json({
          ok: false, corte_sin_resolver: true,
          error: sinResolver.length === 1
            ? `El corte de las ${horas} no está confirmado ni descartado. Resuélvelo antes `
              + "de cerrar: los cortes del día se suman, y el cierre no se deshace."
            : `Hay ${sinResolver.length} cortes sin resolver (${horas}). Resuélvelos antes `
              + "de cerrar: los cortes del día se suman, y el cierre no se deshace.",
        }, 409);
      }
    }

    const resp = await (await fetch(APERTURA, {
      method: "POST",
      headers: {
        Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded",
        "X-Requested-With": "XMLHttpRequest",
      },
      body: new URLSearchParams({ process: "cerrar_turno", id_apertura: estado.aper! }).toString(),
      signal: AbortSignal.timeout(45_000),
    })).text();

    if (!exito(resp)) {
      console.error(`[operar-caja] cerrar sala=${sala}: ${resp.slice(0, 1000)}`);
      return json({ ok: false, error: "La caja no aceptó el cierre. Vuelve a intentarlo; si sigue igual, avisa a Soporte." }, 502);
    }

    /* ── ¿Salió el Z? Se COMPRUEBA, no se supone ──────────────────────────
     *
     * Hasta el 31-ago el portal creía que cerrar el turno emitía el Z y daba
     * por hecho que había salido: contestaba `cerrada: true` con sólo mirar
     * que la caja aceptara la petición. No lo emite —desde el 1-sep el Z sale
     * antes, por `hacer-corte-caja`—, así que esto ya no comprueba lo que este
     * paso hizo sino lo que el anterior dejó: que el día tenga su Z.
     *
     * Se agrega por lo que enseñó el primer corte hecho desde el portal ese
     * mismo día: el formulario del corte trae `tipo_corte` con **X** marcado
     * por defecto, el portal lo reenviaba tal cual, y salió una LECTURA en vez
     * de un corte de efectivo. Nadie se enteró en el momento —la respuesta
     * decía «success»— y encima el X quedó invisible, porque `sync-cortes-caja`
     * sólo guarda C y Z. O sea: el tipo de documento que sale del otro lado no
     * es algo que se pueda dar por sabido, y el cierre es el acto donde menos
     * se puede, porque no se deshace.
     *
     * Se lee el listado del origen y no `cortes_caja`: la tabla del portal se
     * llena con el sync, que corre después, así que preguntarle recién cerrado
     * diría «no hay Z» siempre. Y si la comprobación falla, el cierre YA ocurrió
     * — se contesta `ok: true` con el aviso, nunca un error que invite a
     * cerrar de nuevo. */
    /* ── EL ESPEJO SE CIERRA ACÁ MISMO ───────────────────────────────────
     *
     * `cortes_caja_aperturas` es lo que ahora contesta «¿está abierta?» —la
     * pantalla dejó de raspar el panel para pintarse (`caja_estado`)— y quien
     * lo mantiene es un barrido cada hora. Sin esta línea, la sala que acaba
     * de cerrar el día vería «Abierta» hasta una hora después, y el cierre es
     * justo el momento en que se mira la pantalla para comprobar que pasó.
     *
     * Abrir tiene su gemela desde el 2026-11-11: le pide al barrido que mire
     * esa sala apenas abre (ver la acción `abrir`).
     *
     * El error se registra y NO corta: la caja YA cerró, y devolver un fallo
     * acá invitaría a cerrar de nuevo sobre un día que ya emitió su Z. */
    {
      const { error: errEspejo } = await supabase.from("cortes_caja_aperturas")
        .update({ cerrada_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("branch_id", sala).eq("erp_apertura_id", Number(estado.aper))
        .is("cerrada_at", null);
      if (errEspejo) console.error(`[operar-caja] cerrando el espejo sala=${sala}: ${errEspejo.message}`);
    }

    const zEmitido = await hayZdelDia(cookie, diaAbierto);

    return json({
      ok: true, cerrada: true, z: zEmitido,
      aviso: zEmitido === false
        ? "La caja cerró, pero no aparece el cierre del día. Hay que revisarlo antes de que se cierre el mes."
        : zEmitido === null
          ? "La caja cerró, pero no se pudo comprobar que saliera el cierre del día."
          : undefined,
    });
  } catch (e) {
    console.error("operar-caja:", e);
    return new Response(JSON.stringify({ ok: false, error: (e as Error)?.message ?? String(e) }), {
      status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}));
