import { ERP_RAIZ } from "./erpBase.ts";
// ─── Leer los créditos del sistema de la caja ───────────────────────────────
//
// Vive acá y no dentro de una función porque lo usan DOS: `creditos-erp` (la
// pantalla, y el abono) y `sync-creditos` (el cron que trae la cartera al
// portal). Escrito dos veces, el día que el origen cambie una columna una de
// las dos copias se queda vieja y nadie se entera — es lo que ya costó
// `turno_del_dia` con cuatro respuestas distintas a la misma pregunta.

const BASE       = `${ERP_RAIZ}/`;
const LOGIN_URL  = `${BASE}login.php`;
const SESION_URL = `${BASE}cambio_sesion.php`;
const LISTA_URL  = `${BASE}admin_credito_dt.php`;
export const ABONO_URL = `${BASE}abono_credito.php`;
/** El PANEL de un crédito: su deuda, sus abonos con fecha y hora, y el id de
 *  cada uno. Es la misma URL que el abono, con `id_credito` por GET. */
const PANEL_URL = `${BASE}abono_credito.php`;

/** Las ocho que el ORIGEN acepta, tal cual las ofrece su desplegable. Se deja
 *  escrita para saber qué se le puede mandar, pero NO es la lista que valida el
 *  portal — ver `FORMAS_DEL_PORTAL`. */
export const FORMAS_DEL_ORIGEN = [
  "Efectivo", "Recibo", "Voucher", "Transferencia", "Cheque", "Tarjeta", "Bitcoin", "Otro",
];

/**
 * Las CUATRO que el portal acepta, decidido por el usuario (2-sep): «voucher y
 * recibo quítalo, otro y bitcoin también».
 *
 * Las que salieron no eran formas de pago sino papeles —«recibo», «voucher»— o
 * un cajón de sastre —«otro»— que vuelve incontable lo que entró: con «otro»
 * disponible, el corte de la caja no se puede cuadrar por método.
 *
 * ⚠️ Esta lista y la del desplegable de `CuentasPorCobrarView` son la MISMA
 * dicha dos veces y se mueven juntas. Sólo acá, la pantalla ofrecería algo que
 * el servidor rechaza; sólo allá, alguien podría mandar `Bitcoin` en la
 * petición y el origen lo aceptaría.
 */
export const FORMAS_DEL_PORTAL = ["Efectivo", "Transferencia", "Tarjeta", "Cheque", "Otro"];

/** «Otro» no es un cajón de sastre: es para el crédito que NO se paga con
 *  ninguna de las cuatro —el del ISSS, el de una aseguradora, lo que se liquida
 *  por planilla o por convenio—. Exige escribir con qué se pagó y dispara una
 *  solicitud de confirmación, así que queda contado y con nombre. */
export const FORMA_OTRO = "Otro";

export interface CreditoDelOrigen {
  credito: string;
  fecha: string;
  cliente: string;
  tipo_doc: string;
  documento: string;
  total: number;
  abonado: number;
  saldo: number;
  estado: string;
  factura_erp: string | null;
}

export function getCortesCreds(): { username: string; password: string } {
  const raw = Deno.env.get("ERP_CORTES_CREDS");
  // El mensaje puede llegar a la pantalla: habla del negocio, no de la clave
  // que falta (pasaba en el entorno de pruebas, que no tiene credenciales).
  if (!raw) {
    console.error("ERP_CORTES_CREDS secret no configurado.");
    throw new Error("No se pudo conectar con la caja.");
  }
  return JSON.parse(raw);
}

export async function getSessionCookie(u: string, p: string): Promise<string> {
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

export async function abrirSala(cookie: string, erpId: number): Promise<void> {
  const r = await fetch(SESION_URL, {
    method: "POST",
    headers: { Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ process: "set_sucursal", id_sucursal: String(erpId) }).toString(),
    signal: AbortSignal.timeout(20_000),
  });
  let ok = false;
  try { ok = Boolean(JSON.parse(await r.text())?.success); } catch { ok = false; }
  // La lista y el abono son POR SUCURSAL: sin fijarla, se leería —o se
  // abonaría— en la sala equivocada, y eso no se deshace.
  if (!ok) throw new Error(`no se pudo abrir la sala ${erpId}`);
}

/** El HTML de una celda, en texto. El listado del origen viene con marcas. */
const soloTexto = (s: string) => String(s ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

/**
 * Los créditos de UNA sala.
 *
 * `length` alto y una sola pasada: son ~800 por sala en año y medio, y el
 * listado del origen pagina del lado del servidor. Pedir de a poco costaría una
 * vuelta de red por página para armar la misma lista.
 *
 * ⚠️ **En serie, nunca en paralelo.** La sucursal vive en la SESIÓN del origen,
 * así que dos lecturas a la vez se pisan la sala y devuelven la cartera
 * equivocada sin dar ningún error.
 */
export async function creditosDeLaSala(
  cookie: string, erpId: number, desde: string, hasta: string,
): Promise<CreditoDelOrigen[]> {
  await abrirSala(cookie, erpId);
  const url = `${LISTA_URL}?fechai=${desde}&fechaf=${hasta}&draw=1&start=0&length=5000`;
  const txt = await (await fetch(url, {
    headers: { Cookie: cookie, "X-Requested-With": "XMLHttpRequest" },
    signal: AbortSignal.timeout(60_000),
  })).text();
  let datos: { data?: unknown[][] };
  try { datos = JSON.parse(txt); } catch { throw new Error("el listado de créditos no vino en JSON"); }

  return (datos.data ?? []).map((f) => {
    // El id de la FACTURA sale del enlace «Ver Detalles»; el de la fila es el
    // del CRÉDITO. Los dos hacen falta y no son el mismo número: medido, el
    // crédito 1912 tiene la factura 299063.
    const factura = /id_factura=(\d+)/.exec(String(f[10] ?? ""))?.[1] ?? null;
    return {
      credito: String(f[0]),
      fecha: String(f[1]),
      cliente: soloTexto(String(f[2])),
      tipo_doc: String(f[3] ?? ""),
      documento: String(f[4] ?? ""),
      total: Number(f[6]) || 0,
      abonado: Number(f[7]) || 0,
      saldo: Number(f[8]) || 0,
      estado: soloTexto(String(f[9] ?? "")),
      factura_erp: factura,
    };
  });
}


export interface AbonoDelOrigen {
  erp_id: string | null;
  fecha: string | null;     // YYYY-MM-DD
  hora: string | null;
  forma: string;
  documento: string | null;
  monto: number;
}

/**
 * El cuerpo de la tabla de abonos en la página de un crédito. `""` = no hay
 * ninguno. Lanza si no se puede afirmar.
 *
 * El cuerpo se llama `appas` en el HTML del origen. Se acota a ese bloque a
 * propósito: el panel trae además el formulario de abonar, y una expresión
 * suelta sobre la página entera levantaría sus filas.
 *
 * Sin la tabla, el silencio NO es «sin abonos»: sólo lo es si la página se
 * reconoce como la de ESTE crédito —su número y su formulario de abonar— y no
 * nombra la tabla en ninguna parte. La entrada del sistema, un error o una
 * página cortada a la mitad de la tabla lanzan.
 */
export function cuerpoDeAbonos(html: string, credito: string): string {
  const tabla = /<tbody[^>]*id=['"]appas['"][^>]*>([\s\S]*?)<\/tbody>/i.exec(html);
  if (tabla) return tabla[1];
  const campo = (nombre: string) =>
    new RegExp(`<(?:input|select)\\b[^>]*\\b(?:id|name)=['"]${nombre}['"]`, "i").test(html);
  const esSuPanel = !/type=['"]?password/i.test(html)
    && campo("monto") && campo("tipo_doc") && campo("num_doc")
    && new RegExp(`<input\\b[^>]*\\bvalue=['"]${credito}['"]`, "i").test(html)
    && !/<tbody[^>]*id=['"]appas['"]/i.test(html);
  if (!esSuPanel) throw new Error(`la caja no mostró la tabla de abonos del crédito ${credito}`);
  return "";
}

/**
 * Los abonos que el ORIGEN tiene registrados para un crédito.
 *
 * ── Esto corrige una afirmación equivocada ────────────────────────────────
 * Hasta el 2-sep el portal decía —y así estaba escrito en el código— que «el
 * sistema de la caja no expone la fecha de sus abonos, sólo el acumulado». Es
 * falso: el panel `abono_credito.php?id_credito=<n>` trae la tabla completa con
 * **fecha, hora, tipo de documento, número y monto**, y además el id de cada
 * abono. La conclusión vieja salió de mirar el listado de créditos, que sólo da
 * el total abonado, y de no abrir el panel.
 *
 * Con esto la ficha puede mostrar TODO el historial y no sólo lo cobrado desde
 * el portal — que era la mitad de la historia, y la mitad que menos importa
 * cuando alguien discute un saldo.
 *
 * Se lee bajo demanda, al abrir la ficha: es una petición de ~250 ms. Traerlo
 * en el cron serían 124 peticiones por corrida para algo que casi nadie mira.
 */
export async function abonosDelCredito(
  cookie: string, erpId: number, credito: string,
): Promise<AbonoDelOrigen[]> {
  await abrirSala(cookie, erpId);
  const resp = await fetch(`${PANEL_URL}?id_credito=${encodeURIComponent(credito)}`, {
    headers: { Cookie: cookie, "X-Requested-With": "XMLHttpRequest" },
    signal: AbortSignal.timeout(30_000),
  });
  const html = await resp.text();
  /* «No pude leerlo» NUNCA es «no tiene abonos» (Revisión, 2026-12-21): con
   * una lista vacía de mentira, retomar un cobro abonaba por segunda vez. */
  if (resp.status !== 200) throw new Error(`la caja no dio los abonos del crédito ${credito} (HTTP ${resp.status})`);

  const cuerpo = cuerpoDeAbonos(html, credito);
  const filas = [...cuerpo.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)].map((m) => m[1]);

  return filas.map((fila) => {
    const celdas = [...fila.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)]
      .map((c) => c[1].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
    // El id del abono viaja en el `id` del botón de borrar de la última celda.
    const erp_id = /id=['"](\d+)['"]/.exec(fila)?.[1] ?? null;
    // dd-mm-aaaa → aaaa-mm-dd, sin pasar por Date: leída como medianoche, una
    // fecha retrocede un día en cualquier huso al oeste.
    const cruda = celdas[0] ?? "";
    const p = /^(\d{2})-(\d{2})-(\d{4})$/.exec(cruda);
    return {
      erp_id,
      fecha: p ? `${p[3]}-${p[2]}-${p[1]}` : null,
      hora: celdas[1] || null,
      forma: celdas[2] || "",
      documento: celdas[3] || null,
      monto: Number(String(celdas[4] ?? "").replace(/[^0-9.]/g, "")) || 0,
    };
  }).filter((a) => a.monto > 0);
}


/**
 * Abonar a un crédito en el sistema de la caja.
 *
 * Escrito una vez: lo usan el cobro directo, la recolocación de una corrección
 * y la aprobación de un cobro que esperaba firma. Con tres copias del mismo
 * `POST`, el día que el origen le cambie el nombre a un campo dos se quedan
 * viejas y el síntoma es un abono que no entra sin decir por qué.
 *
 * ⚠️ **`id_factura` lleva el ID DEL CRÉDITO**, no el de la factura — es el
 * nombre que usa el formulario del origen. Mandar el de la factura abona al
 * crédito de otra persona **sin dar error**, y el origen no tiene forma de
 * deshacer un abono.
 *
 * NO abre la sala: quien llama ya la abrió (leer los créditos la abre). Se deja
 * afuera a propósito — abrirla por abono sería una petición de más por cada
 * crédito de una liquidación que cubre varios.
 */
export async function abonarEnOrigen(
  cookie: string, credito: string, monto: number, forma: string, documento: string,
): Promise<{ ok: boolean; datos: Record<string, unknown>; crudo: string }> {
  const resp = await fetch(ABONO_URL, {
    method: "POST",
    headers: {
      Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded",
      "X-Requested-With": "XMLHttpRequest",
    },
    body: new URLSearchParams({
      process: "abonar",
      id_factura: credito,
      monto: monto.toFixed(2),
      tipo_doc: forma,
      num_doc: documento,
    }).toString(),
    signal: AbortSignal.timeout(45_000),
  });
  const crudo = await resp.text();

  let datos: Record<string, unknown> = {};
  try { datos = JSON.parse(crudo) ?? {}; } catch { /* se decide abajo */ }
  /* Una página de error o un texto que no se entiende NO es «la caja dijo que
   * no»: pudo abonar y fallar al contestar. Se lanza, igual que un corte de la
   * red, y quien llama mira el historial antes de volver a mandar. */
  if (resp.status !== 200 || !String(datos.typeinfo ?? "").trim()) {
    throw new Error(`la caja no contestó claro al abonar el crédito ${credito} (HTTP ${resp.status}): ${crudo.slice(0, 200)}`);
  }
  const ok = String(datos.typeinfo ?? "").toLowerCase() === "success";
  if (!ok) console.error(`[creditos] abonar credito=${credito}: ${crudo.slice(0, 600)}`);
  return { ok, datos, crudo };
}

/**
 * Borrar un abono del sistema de la caja.
 *
 * ⚠️ **Son CUATRO campos y ninguno sobra.** El formulario del origen manda
 * `process=quitar`, `id_abono` (el abono), `id_factura` (el CRÉDITO) y `monto`
 * — verificado leyendo su propio `js/funciones/funciones_credito.js`:
 *
 *     'process=quitar' + '&id_abono=' + id_abono
 *                      + '&id_factura=' + id_factura + '&monto=' + monto
 *
 * O sea que acá `id_factura` NO cambia de significado: es el crédito, igual que
 * al abonar. Quien dice qué borrar es `id_abono`, y `monto` es lo que se le
 * devuelve al saldo.
 *
 * ⚠️ **Contesta «Success» aunque no haya borrado nada**, y ahí está la trampa
 * que costó el 15-sep: esta función mandaba dos campos —sin `id_abono`, sin
 * `monto`, y con el id del abono metido en `id_factura`— así que el origen no
 * borraba nunca y contestaba que sí. La auditoría del 2-sep la había probado
 * **con un id inexistente**, que es justo la prueba que NO puede distinguir una
 * petición bien armada de una mal armada: las dos devuelven
 * `{"typeinfo":"Success","msg":"Abono eliminado correctamente!"}`.
 *
 * Por eso su palabra no prueba nada y quien llama tiene que RELEER el crédito y
 * comprobar que el abono ya no está. Eso lo hace `creditos-erp`, y es lo único
 * que impidió que una corrección se diera por aplicada sin aplicarse.
 */
export async function quitarAbonoDelOrigen(
  cookie: string, erpId: number, abonoErpId: string, creditoErpId: string, monto: number,
): Promise<boolean> {
  await abrirSala(cookie, erpId);
  const t = await (await fetch(ABONO_URL, {
    method: "POST",
    headers: {
      Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded",
      "X-Requested-With": "XMLHttpRequest",
    },
    body: new URLSearchParams({
      process: "quitar",
      id_abono: abonoErpId,
      id_factura: creditoErpId,
      monto: monto.toFixed(2),
    }).toString(),
    signal: AbortSignal.timeout(45_000),
  })).text();
  try { return String(JSON.parse(t)?.typeinfo ?? "").toLowerCase() === "success"; }
  catch { return false; }
}


/**
 * Borrar un crédito ENTERO del sistema de la caja (2026-11-06).
 *
 * El origen no anula una venta al crédito mientras el crédito siga en «Admin
 * Crédito», y no tiene «anular crédito»: lo único que hay es borrarlo
 * (`borrar_credito.php`, la función `deleted()` de `funciones_credito.js`).
 * Ejercido a mano por primera vez con el crédito 2839 de Salud 3 (ISSS,
 * 0000064474_COF, $1,241.52): contestó «Registro eliminado con exito!», salió
 * del listado y el total bajó en uno.
 *
 * **No se deshace.** Y como su hermano `quitarAbonoDelOrigen`, su «Success» no
 * prueba nada: quien llama RELEE el listado y comprueba que ya no está.
 *
 * NO abre la sala: el borrado va por el id del crédito, y quien llama ya la
 * abrió para leerlo.
 */
export async function borrarCreditoDelOrigen(cookie: string, creditoErpId: string): Promise<{ ok: boolean; msg: string }> {
  const t = await (await fetch(`${BASE}borrar_credito.php`, {
    method: "POST",
    headers: {
      Cookie: cookie, "Content-Type": "application/x-www-form-urlencoded",
      "X-Requested-With": "XMLHttpRequest",
    },
    body: new URLSearchParams({ process: "deleted", id_credito: creditoErpId }).toString(),
    signal: AbortSignal.timeout(45_000),
  })).text();
  try {
    const j = JSON.parse(t);
    return { ok: String(j?.typeinfo ?? "").toLowerCase() === "success", msg: String(j?.msg ?? "") };
  } catch {
    return { ok: false, msg: `respuesta ilegible: ${t.slice(0, 160)}` };
  }
}
