import { createClient } from "jsr:@supabase/supabase-js@2";
import { conReporte } from "../_shared/errores.ts";
import { leerLotesBloqueados } from "../_shared/lotesBloqueados.ts";
import { enHoraHabil } from "../_shared/horaHabil.ts";
import { anotarAccionDeCuenta, type ClienteAdmin, getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser } from "../_shared/security.ts";
import { getCortesCreds } from "../_shared/creditos.ts";
import {
  borrarPreventaDeLaCaja, buscarPreventaEnLaCaja, CajaSinConfirmar, enviarPreventaALaCaja, fechaDeLaCaja, finalizarEnLaCaja, guardarEnLaCaja, listaDeLaCaja,
  prepararCobroEnLaCaja, preventaVivaEnLaCaja, sesionDeCaja, textoSinConfirmar,
} from "../_shared/preventaCaja.ts";
import { armarFinalizado, CODIGO_DE_PAGO, problemaDelMixto } from "../../../src/utils/cobroDeCaja.js";
import { posAceptado } from "../../../src/utils/posDeTarjeta.js";
import { datosDelVoucher, sinNumeroDeTarjeta, veredictoDelPos } from "../../../src/utils/voucherDeTarjeta.js";
import { verificarLectura } from "../_shared/cobroCredito.ts";
import { abonarVentaACredito, abonosDelCobro, type Abono } from "../_shared/abonoDeVenta.ts";
import { cobradaEnLaCaja, comoVaElCobro, facturaDeLaCaja } from "../_shared/comoVaElCobro.ts";
import { type CodigoDeCobro, copagoDelCobro, copagoEnRespuesta, esOtraForma, esOtroCopago, guardadaCon } from "../_shared/cobroGuardado.ts";
import { buscarLaSinConfirmar, revisarLaDeReserva } from "../_shared/preventaSinConfirmar.ts";
import { crearUnaVez } from "../_shared/ventaConClave.ts";
import { sePuedeReenviar } from "../_shared/reenvioSeguro.ts";
import { buscarElReenvio, reenviarAnotando } from "../_shared/reenvioSinConfirmar.ts";
import { armarVenta, recetaAlCorregir } from "../../../src/utils/preventa.js";
import { contenidoGuardado, mismoContenido } from "../../../src/utils/cobrarLoQueSeVe.js";
import { enviarDteAlMH, login as entrarAlSistema } from "../_shared/erp-dte.ts";
import { fijarVineta, leerFichaDe } from "../_shared/erp-regulado.ts";

// ═══════════════════════════════════════════════════════════════════════════
// PREVENTA DE UNA RESERVA — dejar la venta lista en la caja (2026-10-21).
//
// La sala aprieta «Enviar a caja» en una reserva y la caja la encuentra ya
// armada: producto, cliente y vendedor (quien la envía; los cargos de
// administración firman con 1000). Cuando esa venta se factura, la reserva se
// cierra sola (`preventas_cerrar_facturadas`, cron).
//
// Tres piezas, cada una con su trabajo:
//   · la BASE decide si se puede (`preventa_preparar`: permiso, sala, estado,
//     receta, una sola preventa viva) y guarda en qué quedó (`preventa_registrar`);
//   · el NÚCLEO arma la venta (`armarVenta`, `src/utils/preventa.js`);
//   · el ADAPTADOR la traduce a la caja de hoy (`_shared/preventaCaja.ts`).
// El día que se facture en el portal, se cambia sólo el adaptador.
//
// La llama el NAVEGADOR con la sesión de quien la envía: va con JWT (no está
// en la lista de las que llama un cron).
//
// ── Freno por sucursal ─────────────────────────────────────────────────────
// Editar reservas, y la sala propia salvo alcance de toda la red. Se mira acá
// con la sala de la RESERVA —nunca la que diga el navegador— y la base lo
// vuelve a mirar en `preventa_preparar`.
// ═══════════════════════════════════════════════════════════════════════════

const json = (b: unknown, s = 200, h: HeadersInit = {}) =>
  new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...h } });

const MENSAJES: Record<string, string> = {
  FORBIDDEN: "No puedes enviar preventas de esa sucursal.",
};

/**
 * Los lotes bloqueados (retiro o vencido) de los productos de la venta: la
 * caja no los usa. Si no se puede leer, no se manda — un lote retirado no
 * puede salir por un error de lectura.
 */
// deno-lint-ignore no-explicit-any
// Los lotes bloqueados salen de la pieza común (`_shared/lotesBloqueados.ts`).
// deno-lint-ignore no-explicit-any
const lotesBloqueados = (admin: any, _venta: unknown) => leerLotesBloqueados(admin);

Deno.serve(conReporte("preventa-caja", async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  // Toda respuesta que no es 2xx deja su causa en el registro (Revisión,
  // 2026-12-21: siete 502 del 12-17 sin motivo escrito). Los 5xx además van a
  // errores_portal por `conReporte`.
  const responder = (b: unknown, s = 200) => {
    if (s >= 300) console.warn(`[preventa-caja] ${s}:`, String((b as { error?: unknown })?.error ?? "").slice(0, 300));
    return json(b, s, cors);
  };

  try {
    const body = await req.json().catch(() => ({}));
    const accion = String(body.accion ?? "enviar");
    if (accion === "directa" || accion === "anular") return await directa(req, accion, body, responder);
    if (accion === "cobrar") return await cobrar(req, body, responder);
    if (accion === "estado_cobro") return await estadoDelCobro(req, body, responder);
    if (accion === "cola") return await colaDeLaCaja(req, body, responder);
    if (accion === "reimprimir") return await reimprimir(req, body, responder);
    if (accion !== "enviar") return responder({ ok: false, error: "Acción desconocida." }, 400);

    const ids = (Array.isArray(body.reservas) ? body.reservas : [body.reserva])
      .map((x: unknown) => Number(x)).filter((x: number) => Number.isInteger(x) && x > 0);
    if (!ids.length || ids.length > 20) return responder({ ok: false, error: "No se dijo qué reserva." }, 400);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const quien = await requireActiveEmployeeUser(req, admin);
    if (!quien) return responder({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);

    const permiso = await permisoDeModulo(admin, quien.id, "reservas", "can_edit");
    if (permiso.roto) return responder({ ok: false, error: permiso.roto }, 503);
    if (!permiso.puede) return responder({ ok: false, error: "No tienes permiso para enviar preventas." }, 403);

    const { data: salas, error: eSalas } = await admin.from("app_reservas").select("branch_id").in("id", ids);
    if (eSalas) return responder({ ok: false, error: "No se pudieron leer las reservas." }, 503);
    const ramas = [...new Set((salas ?? []).map((s: { branch_id: number }) => Number(s.branch_id)))];
    if (ramas.length !== 1) return responder({ ok: false, error: "Esas reservas no son de una sola sucursal." }, 400);
    if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== ramas[0]) {
      return responder({ ok: false, error: MENSAJES.FORBIDDEN }, 403);
    }

    // Un envío anterior que la caja no confirmó se busca antes de mandar otro.
    const anterior = await revisarLaDeReserva(admin, ids, quien.id, responder, entrar,
      Array.isArray(body.no_estan_en_caja) ? body.no_estan_en_caja.map(Number) : null);
    if (anterior) return anterior;

    // La base decide y deja la preventa «enviando» (una sola viva por reserva).
    const { data: datos, error: ePrep } = await admin.rpc("preventa_preparar", { p_employee: quien.id, p_reservas: ids });
    if (ePrep) {
      const m = String(ePrep.message ?? "");
      // Un freno de la base (traslado sin recibir, sin existencia, otra preventa
      // viva…) se anota aquí: dentro de `preventa_preparar` el RAISE deshace
      // cualquier INSERT, así que la bitácora sólo puede escribirla quien llama.
      if (m !== "FORBIDDEN") {
        await anotarAccionDeCuenta(admin, quien, "RESERVA_PREVENTA_FRENADA", ids.join(","),
          { reservas: ids, sucursal: ramas[0], motivo: MENSAJES[m] ?? m }, "INFO");
      }
      return responder({ ok: false, error: MENSAJES[m] ?? m }, m === "FORBIDDEN" ? 403 : 409);
    }
    const preventaId = Number(datos.preventa_id);
    // La fila se reutiliza: si éste falla y se sabe, el anterior sigue sin confirmar.
    const { data: fila, error: eFila } = await admin.from("preventas").select("destino, updated_at").eq("id", preventaId).maybeSingle();
    if (eFila) console.error("[preventa-caja] leer el envío anterior:", eFila.message);
    const previo = fila?.destino?.sin_confirmar
      ? { p_destino: { ...fila.destino, sin_confirmar: { at: fila.destino.avisada?.at ?? fila.updated_at, ...fila.destino.sin_confirmar } } } : {};

    let venta;
    try {
      venta = armarVenta(datos);
    } catch (e) {
      const { error: eFalla } = await admin.rpc("preventa_registrar", { p_id: preventaId, p_ok: false, p_error: (e as Error).message, ...previo });
      if (eFalla) console.error("[preventa-caja] registrar fallida:", eFalla.message);
      return responder({ ok: false, error: (e as Error).message }, 409);
    }
    // Al crédito (anticipo que no fue en efectivo, 2026-11-23): a un genérico
    // la caja no le da crédito. Se dice antes de mandar, no en la caja.
    if (venta.pago === "credito" && venta.cliente.generico) {
      const m = "El cliente todavía no tiene número y su anticipo va al crédito. Espera unos minutos o revísalo en Clientes.";
      const { error: eFalla } = await admin.rpc("preventa_registrar", { p_id: preventaId, p_ok: false, p_venta: venta, p_error: m, ...previo });
      if (eFalla) console.error("[preventa-caja] registrar fallida:", eFalla.message);
      return responder({ ok: false, error: m }, 409);
    }

    let resultado;
    try {
      const { username, password } = getCortesCreds();
      const http = await sesionDeCaja(username, password, Number(datos.erp_sucursal));
      resultado = await enviarPreventaALaCaja(http, venta, { bloqueados: await lotesBloqueados(admin, venta) });
    } catch (e) {
      const m = (e as Error).message;
      console.error("[preventa-caja] envío:", m);
      const duda = e instanceof CajaSinConfirmar ? e.busqueda : null;
      const { error: eReg } = await admin.rpc("preventa_registrar", { p_id: preventaId, p_ok: false, p_venta: venta,
        p_error: duda ? `Sin confirmar: ${m}` : m, ...(duda ? { p_destino: { sin_confirmar: duda } } : previo) });
      if (eReg) console.error("[preventa-caja] registrar fallida:", eReg.message);
      return responder({ ok: false, ...(duda ? { codigo: "NO_SE_SABE", preventa_id: preventaId } : {}), error: m }, 502);
    }

    const { data: reg, error: eReg } = await admin.rpc("preventa_registrar", {
      p_id: preventaId, p_ok: true, p_venta: venta, p_externo_id: resultado.externo_id,
      p_externo_ref: resultado.referencia,
      p_destino: { total_caja: resultado.total_caja, renglones: resultado.renglones_caja, avisos: resultado.avisos },
    });
    if (eReg) {
      // La preventa YA está en la caja: se dice con su número para que nadie la mande otra vez.
      console.error("[preventa-caja] registrar:", eReg.message);
      // Con su número en la fila, `preventa_preparar` no deja mandar otra.
      const { error: eNum } = await admin.from("preventas").update({ estado: resultado.externo_id ? "viva" : "sin_enlace",
        externo_id: resultado.externo_id, externo_ref: resultado.referencia, enviada_at: new Date().toISOString() }).eq("id", preventaId).eq("estado", "enviando");
      if (eNum) console.error("[preventa-caja] guardar el número:", eNum.message);
      return responder({ ok: false, codigo: "REVISAR", preventa_id: preventaId, error: `La preventa #${resultado.referencia} quedó en caja, pero el portal no la pudo guardar. No la envíes otra vez.` }, 500);
    }

    return responder({
      ok: true, preventa: reg, referencia: resultado.referencia, externo_id: resultado.externo_id,
      cliente_generico: venta.cliente.generico, total_caja: resultado.total_caja, avisos: resultado.avisos,
    });
  } catch (e) {
    console.error("[preventa-caja]", (e as Error).message);
    return responder({ ok: false, error: "No se pudo enviar la preventa." }, 500);
  }
}));


// ═══════════════════════════════════════════════════════════════════════════
// LA PREVENTA DIRECTA — la vista Preventa (2026-11-16).
//
// Quien vende arma la venta en el portal (cliente, productos, documento) y
// llega a la caja con el precio que le toca al cliente. Mientras no se
// facture, se CORRIGE sobre la misma preventa (la caja la reescribe con su
// número) o se ANULA (se borra de la caja).
//
// La base decide todo lo que importa (`preventa_directa_preparar`: permiso del
// módulo `preventa` y sucursal, precio por cliente, existencia, autorización de
// otro precio) y esto sólo lo lleva a la caja. Antes de corregir o borrar se
// relee la preventa en la caja: si ya no está (se facturó o la borraron allá),
// no se escribe encima.
// ═══════════════════════════════════════════════════════════════════════════
async function directa(
  req: Request, accion: string, body: Record<string, unknown>,
  responder: (b: unknown, s?: number) => Response,
) {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const quien = await requireActiveEmployeeUser(req, admin);
  if (!quien) return responder({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);
  const permiso = await permisoDeModulo(admin, quien.id, "preventa", "can_edit");
  if (permiso.roto) return responder({ ok: false, error: permiso.roto }, 503);
  if (!permiso.puede) return responder({ ok: false, error: "No tienes permiso para hacer preventas." }, 403);
  if (accion === "anular" || body.preventa_id != null) return await directaPermitida(admin, quien, accion, body, responder);

  // Crear: la misma clave no deja dos ventas. Todo «no» lleva `codigo`, para que
  // la pantalla sepa si puede enviar otra (`FALLO`) o si repite la misma clave.
  const conCodigo = (b: unknown, s = 200) => {
    const c = b as Record<string, unknown>;
    return responder(c?.ok === false && !c.codigo ? { ...c, codigo: "FALLO" } : b, s);
  };
  const crear = () => directaPermitida(admin, quien, accion, body, conCodigo);
  return await crearUnaVez({ admin, empleado: quien.id, body, responder: conCodigo, entrar, crear, sinPermiso: motivoDeSucursal("FORBIDDEN"),
    anotar: (id, detalle) => anotarAccionDeCuenta(admin, quien, "PREVENTA_ENVIADA_OTRA_VEZ", String(id), detalle, "INFO") });
}

const motivoDeSucursal = (m: string) => (m === "FORBIDDEN" ? "No puedes hacer preventas en esa sucursal." : m);

const entrar = async (sucursal: number) => {
  const { username, password } = getCortesCreds();
  return await sesionDeCaja(username, password, sucursal);
};

async function directaPermitida(
  admin: ClienteAdmin, quien: NonNullable<Awaited<ReturnType<typeof requireActiveEmployeeUser>>>,
  accion: string, body: Record<string, unknown>, responder: (b: unknown, s?: number) => Response,
) {
  const motivoDe = motivoDeSucursal;

  // ── Anular ──────────────────────────────────────────────────────────────
  if (accion === "anular") {
    const id = Number(body.preventa_id);
    if (!Number.isInteger(id) || id <= 0) return responder({ ok: false, error: "No se dijo qué preventa." }, 400);
    const { data: info, error: eInfo } = await admin.rpc("preventa_anular", { p_employee: quien.id, p_id: id, p_paso: "revisar" });
    if (eInfo) return responder({ ok: false, error: motivoDe(String(eInfo.message ?? "")) }, eInfo.message === "FORBIDDEN" ? 403 : 409);
    // Sin confirmar: puede estar en caja, lista para cobrar. Se busca antes de
    // anularla; si está, queda ligada y se borra allá como cualquiera.
    if (!info.externo_id && info.estado === "fallida") {
      const { data: p, error: eP } = await admin.from("preventas").select("destino").eq("id", id).maybeSingle();
      if (eP) return responder({ ok: false, error: "No se pudo leer la preventa." }, 503);
      if ((p?.destino as { sin_confirmar?: unknown } | null)?.sin_confirmar) {
        const r = await (await buscarLaSinConfirmar(admin, id, quien.id, responder, entrar)).json();
        if (r.ok) info.externo_id = r.externo_id;
        else if (r.sin_buscar) return responder({ ok: false, error: "No se pudo buscar en caja. Revísala allá: ahí se puede borrar." }, 409);
        else if (r.codigo !== "REVISAR") return responder({ ok: false, error: "Todavía no se sabe si esta venta está en caja. Revísala allá o intenta en un minuto." }, 409);
      }
    }
    // Llegó a caja pero sin número: se busca por su referencia antes de
    // darla por anulada (si no, caja la seguiría teniendo para cobrar).
    if (!info.externo_id && info.estado === "sin_enlace") {
      try {
        const { username, password } = getCortesCreds();
        const http = await sesionDeCaja(username, password, Number(info.erp_sucursal));
        const fecha = await fechaDeLaCaja(http);
        const hallada = info.referencia
          ? await buscarPreventaEnLaCaja(http, fecha, {
            referencia: String(info.referencia), vendedor: String(info.vendedor ?? ""), productos: (info.productos ?? []).map(Number),
          })
          : null;
        if (!hallada) return responder({ ok: false, error: "No la encontramos en caja. Revísala allá antes de anularla." }, 409);
        info.externo_id = hallada.id;
      } catch (e) {
        return responder({ ok: false, error: (e as Error).message }, 502);
      }
    }
    if (info.externo_id) {
      try {
        const { username, password } = getCortesCreds();
        const http = await sesionDeCaja(username, password, Number(info.erp_sucursal));
        const viva = await preventaVivaEnLaCaja(http, String(info.externo_id), info.vendedor ?? null);
        // Si no está en la lista puede estar facturada y todavía no llegó la
        // factura: marcarla anulada sería perder una venta. Se pregunta a quien
        // anula si la borraron allá (2026-11-17: borrada en caja, el portal la
        // seguía mostrando «En caja» y no había cómo sacarla). Si dice que sí y
        // no hay factura con ese número, se marca anulada; si después aparece
        // facturada, el cierre automático la pasa a facturada igual.
        if (!viva.viva) {
          if (!("fuera" in viva && viva.fuera)) return responder({ ok: false, error: viva.motivo }, 409);
          if (body.borrada_en_caja !== true) return responder({ ok: false, error: viva.motivo, no_en_caja: true }, 409);
          const { data: fac, error: eFac } = await admin.from("sales_invoices").select("id")
            .eq("erp_invoice_id", String(info.externo_id)).eq("branch_id", Number(info.branch_id ?? 0)).limit(1);
          if (eFac) return responder({ ok: false, error: "No se pudo revisar si se facturó. Intenta de nuevo." }, 502);
          if (fac?.length) return responder({ ok: false, error: "Esa preventa ya se facturó. En un momento sale como facturada." }, 409);
        } else {
          await borrarPreventaDeLaCaja(http, String(info.externo_id), {
            vendedor: String(info.vendedor ?? ""), productos: (info.productos ?? []).map(Number),
          });
        }
      } catch (e) {
        return responder({ ok: false, error: (e as Error).message }, 502);
      }
    }
    const { data: hecho, error: eHecho } = await admin.rpc("preventa_anular", { p_employee: quien.id, p_id: id, p_paso: "confirmar" });
    if (eHecho) {
      console.error("[preventa-caja] anular quedó a medias:", eHecho.message);
      return responder({ ok: false, error: `Se borró de la caja, pero el portal no la pudo marcar: ${eHecho.message}` }, 500);
    }
    if (body.borrada_en_caja === true) {
      // La marca deja que el cierre automático la pase a facturada si resulta que sí se cobró.
      const { error: eMarca } = await admin.from("preventas").update({ error: "La borraron en caja." }).eq("id", id);
      if (eMarca) console.error("[preventa-caja] marca de borrada:", eMarca.message);
    }
    return responder({ ok: true, preventa: hecho });
  }

  // ── Crear o corregir ────────────────────────────────────────────────────
  const corrige = body.preventa_id != null ? Number(body.preventa_id) : null;
  let vendedorPrevio: string | null = null;
  let fechasDeLaPreventa: (string | null)[] = [];
  let destinoPrevio: Record<string, unknown> | null = null;
  let recetaPrevia: { medico_id: number | null; beneficiario_id: number | null } | null = null;
  // Corrección hecha AL COBRAR (2026-12-23): la venta sigue siendo de quien la
  // hizo —quien cobra no se la lleva— y conserva el médico y el beneficiario
  // que la pantalla de cobro no muestra.
  let alCobrar: { enviada_por: string | null } | null = null;
  let receta = recetaAlCorregir(null, body);
  if (corrige) {
    const { data: previa, error: ePrev } = await admin.from("preventas")
      .select("vendedor_codigo, enviada_por, created_at, enviada_at, customer_id, medico_id, beneficiario_id, venta").eq("id", corrige).maybeSingle();
    if (ePrev) return responder({ ok: false, error: "No se pudo leer la preventa." }, 503);
    recetaPrevia = previa ? { medico_id: previa.medico_id ?? null, beneficiario_id: previa.beneficiario_id ?? null } : null;
    receta = recetaAlCorregir(previa, body);
    vendedorPrevio = previa?.vendedor_codigo ?? null;
    fechasDeLaPreventa = [previa?.created_at ?? null, previa?.enviada_at ?? null];
    if (body.al_cobrar === true && previa) {
      alCobrar = { enviada_por: previa.enviada_por ?? null };
    }
  }
  const { data: datos, error: ePrep } = await admin.rpc("preventa_directa_preparar", {
    p_employee: quien.id, p_branch: Number(body.branch_id), p_customer: body.customer_id ? Number(body.customer_id) : null,
    p_documento: String(body.documento ?? "consumidor_final"), p_nota: String(body.nota ?? ""),
    p_lineas: Array.isArray(body.lineas) ? body.lineas : [], p_preventa: corrige,
    p_motivo_precio: body.motivo_precio ? String(body.motivo_precio) : null,
    p_pago: String(body.pago ?? "contado"),
    p_puntos: Math.max(0, Math.trunc(Number(body.puntos) || 0)),
    p_total_esperado: Number.isFinite(Number(body.total_esperado)) && body.total_esperado != null ? Number(body.total_esperado) : null,
    // El asegurado de un convenio con copago (Mapfre): con él, la base calcula el copago.
    p_asegurado: Number(body.asegurado_id) > 0 ? Number(body.asegurado_id) : null,
    // El % del copago de esa venta (20, 15 o 0). Con 0 la base la pasa a nombre del asegurado.
    p_copago_pct: Number(body.asegurado_id) > 0 && body.copago_pct != null && Number.isFinite(Number(body.copago_pct)) ? Number(body.copago_pct) : null,
    // El médico que recetó, del registro (ola de la venta, 9).
    p_medico: receta.medico_id,
    p_beneficiario: receta.beneficiario_id,
  });
  if (ePrep) {
    const m = String(ePrep.message ?? "");
    return responder({ ok: false, error: motivoDe(m) }, m === "FORBIDDEN" ? 403 : 409);
  }
  const preventaId = Number(datos.preventa_id);
  const fallar = async (m: string, status: number, venta: unknown = null) => {
    const { error } = await admin.rpc("preventa_registrar", { p_id: preventaId, p_ok: false, p_venta: venta, p_error: m });
    if (error) console.error("[preventa-caja] registrar fallida:", error.message);
    // La corrección no llegó: `preventa_registrar` devuelve el cliente y quién la
    // hizo, y aquí vuelven el médico y el beneficiario que tenía.
    else if (recetaPrevia) {
      const { error: eRec } = await admin.from("preventas").update(recetaPrevia).eq("id", preventaId).eq("estado", "viva");
      if (eRec) console.error("[preventa-caja] devolver médico y beneficiario:", eRec.message);
    }
    return responder({ ok: false, error: m }, status);
  };

  if (alCobrar && vendedorPrevio) datos.vendedor = { code: vendedorPrevio, role_id: null };
  let venta;
  try { venta = armarVenta(datos); } catch (e) { return await fallar((e as Error).message, 409); }
  // El lote que eligió quien vende viaja con la línea; no cambia precio ni
  // existencia (eso lo decidió la base), sólo de qué lote sale primero.
  const lotesPedidos = new Map<string, { nombre: string; vence: string | null }>();
  for (const l of Array.isArray(body.lineas) ? body.lineas : []) {
    const nombre = String(l?.lote?.nombre ?? "").trim().slice(0, 60);
    if (nombre) lotesPedidos.set(`${Number(l.producto_id)}|${Number(l.factor) || 1}`, { nombre, vence: l.lote.vence ? String(l.lote.vence).slice(0, 10) : null });
  }
  for (const r of venta.renglones) {
    const p = lotesPedidos.get(`${Number(r.producto_id)}|${Number(r.factor) || 1}`);
    if (p) r.lote = p;
  }
  // Un nombre con tilde o Ñ viaja como cliente genérico (defecto medido de la
  // caja, ver `clienteDeLaVenta`), y a un genérico no se le emite crédito fiscal
  // ni se le da crédito: se dice antes de mandar, no en la caja.
  if (venta.cliente.generico && datos.cliente && (venta.documento === "credito_fiscal" || venta.pago === "credito" || (venta.puntos ?? 0) > 0)) {
    return await fallar("El cliente todavía no tiene número. Espera unos minutos o revísalo en Clientes.", 409, venta);
  }

  // Cobro con monto (2026-11-16): el monto que escribió administración es el
  // precio de esa presentación en la ficha del producto; se pone justo antes
  // de mandar, para que la caja lo encuentre entre sus precios. La base ya
  // decidió quién puede (`preventa_directa_preparar`). Tres cuidados
  // (auditoría del 2026-11-16):
  //   · se pone DESPUÉS de saber que la caja está abierta y que la preventa a
  //     corregir sigue viva: si no, quedaba cambiado sin venta;
  //   · uno a la vez por producto (`preventa_cobro_turno`): dos a la vez se
  //     pisaban el monto;
  //   · si el envío falla, el precio vuelve al que tenía.
  const cobros = (venta.renglones ?? []).filter((r: { cobro_con_monto?: boolean }) => r.cobro_con_monto);
  let filasCobro: { product_id: number; id_pres_prod_erp: string }[] = [];
  if (cobros.length) {
    const { data, error: eCob } = await admin.from("preventa_cobros_con_monto")
      .select("product_id, id_pres_prod_erp").in("product_id", cobros.map((r: { producto_id: number }) => Number(r.producto_id)));
    if (eCob) return await fallar("No se pudo leer qué presentación lleva el monto.", 503);
    filasCobro = data ?? [];
  }
  const turnos: number[] = [];
  const devolver: { cookie: string; id: number; prp: string; precio: number }[] = [];
  const soltar = async () => {
    for (const id of turnos) {
      const { error } = await admin.rpc("preventa_cobro_turno", { p_product: id, p_tomar: false });
      if (error) console.error("[preventa-caja] soltar turno:", error.message);
    }
  };
  const deshacer = async () => {
    for (const d of devolver) {
      try { await fijarVineta(d.cookie, d.id, d.prp, d.precio); } catch (e) {
        console.error("[preventa-caja] no se pudo devolver el precio:", d.id, (e as Error).message);
      }
    }
  };

  let resultado: Awaited<ReturnType<typeof enviarPreventaALaCaja>>;
  let reenvio: unknown = null;
  let httpCaja: Awaited<ReturnType<typeof sesionDeCaja>> | null = null;
  try {
    const { username, password } = getCortesCreds();
    const http = await sesionDeCaja(username, password, Number(datos.erp_sucursal));
    httpCaja = http;
    await fechaDeLaCaja(http);
    // «Volver a enviar» (2026-12-17, Salud 3): la preventa armada en el portal
    // ya no está en la caja (la borraron allá). Con `reenviar`, si no aparece
    // en la lista y una lectura nueva no trae su factura, se crea otra en la caja con
    // la misma venta; el portal conserva su preventa y le cambia el enlace.
    let idEnLaCaja: string | null = datos.externo_id ? String(datos.externo_id) : null;
    if (idEnLaCaja) {
      const viva = await preventaVivaEnLaCaja(http, idEnLaCaja, vendedorPrevio);
      if (!viva.viva) {
        const fuera = "fuera" in viva && viva.fuera;
        if (!fuera) return await fallar(viva.motivo, 409);
        if (body.reenviar !== true) {
          await fallar(viva.motivo, 409);
          return responder({ ok: false, error: viva.motivo, no_en_caja: true }, 409);
        }
        // La factura tarda en llegar: sin una lectura nueva, no hallarla no prueba nada.
        const re = await sePuedeReenviar(admin, { branchId: Number(body.branch_id), externoId: idEnLaCaja, fechas: fechasDeLaPreventa });
        if (!re.puede) return await fallar(re.motivo, 409);
        idEnLaCaja = null;
        // Un reenvío anterior pudo haber llegado: entonces se corrige ése, no se crea otro.
        // Se lee ya tomada («enviando»): antes, otro toque podía anotar el suyo en medio.
        const { data: tomada, error: eTomada } = await admin.from("preventas").select("destino").eq("id", preventaId).maybeSingle();
        if (eTomada || !tomada) return await fallar("No se pudo revisar el envío anterior. Intenta de nuevo.", 503);
        destinoPrevio = tomada.destino ?? null;
        const anterior = await buscarElReenvio(admin, http, { id: preventaId, branchId: Number(body.branch_id), destino: destinoPrevio });
        if ("motivo" in anterior) return await fallar(anterior.motivo, 409);
        idEnLaCaja = anterior.id;
      }
    }
    if (cobros.length) {
      for (const r of cobros) {
        const { data: tengo, error: eT } = await admin.rpc("preventa_cobro_turno", { p_product: Number(r.producto_id), p_tomar: true });
        if (eT) return await fallar("No se pudo apartar el cobro.", 503, venta);
        if (!tengo) return await fallar(`Otra persona está cobrando «${r.nombre}» en este momento. Espera un minuto y envía de nuevo.`, 409, venta);
        turnos.push(Number(r.producto_id));
      }
      try {
        const cookie = await entrarAlSistema();
        for (const r of cobros) {
          const f = filasCobro.find((x) => Number(x.product_id) === Number(r.producto_id));
          if (!f) throw new Error(`«${r.nombre}» no dice qué presentación lleva el monto.`);
          const ficha = await leerFichaDe(cookie, Number(r.producto_id));
          const antes = parseFloat(ficha.presentaciones.find((p) => p.id_prp === String(f.id_pres_prod_erp))?.precios[0] ?? "");
          await fijarVineta(cookie, Number(r.producto_id), String(f.id_pres_prod_erp), Number(r.precio));
          if (antes > 0 && Math.abs(antes - Number(r.precio)) >= 0.00005) {
            devolver.push({ cookie, id: Number(r.producto_id), prp: String(f.id_pres_prod_erp), precio: antes });
          }
        }
      } catch (e) {
        console.error("[preventa-caja] cobro con monto:", (e as Error).message);
        await deshacer();
        return await fallar((e as Error).message, 502, venta);
      }
    }
    try {
      const bloqueados = await lotesBloqueados(admin, venta);
      const enviar = () => enviarPreventaALaCaja(http, venta, { idFactura: idEnLaCaja, bloqueados });
      if (corrige && !idEnLaCaja) ({ resultado, marca: reenvio } = await reenviarAnotando(admin, { id: preventaId, destino: destinoPrevio, venta }, enviar));
      else resultado = await enviar();
    } catch (e) {
      await deshacer();
      throw e;
    }
    // Al cobrar, lo que no se pudo comprobar no se guardó: si no, se cobraría a ciegas.
    if (body.al_cobrar === true && resultado.confirmada === false) {
      await deshacer();
      return await fallar("La caja no mostró el cambio al revisarlo. Intenta de nuevo.", 409, venta);
    }
  } catch (e) {
    console.error("[preventa-caja] directa:", (e as Error).message);
    if (e instanceof CajaSinConfirmar && !corrige) {
      const m = textoSinConfirmar(e.que, !!String(body.clave_envio ?? "").trim());
      const { error } = await admin.rpc("preventa_registrar", { p_id: preventaId, p_ok: false, p_venta: venta,
        p_destino: { sin_confirmar: e.busqueda }, p_error: `Sin confirmar: ${m}` });
      if (error) console.error("[preventa-caja] registrar sin confirmar:", error.message);
      return responder({ ok: false, codigo: "NO_SE_SABE", preventa_id: preventaId, error: m }, 502);
    }
    return await fallar((e as Error).message, 502, venta);
  } finally {
    await soltar();
  }

  const { data: reg, error: eReg } = await admin.rpc("preventa_registrar", {
    p_id: preventaId, p_ok: true, p_venta: { ...venta, motivo_precio: datos.motivo_precio ?? null },
    p_externo_id: resultado.externo_id, p_externo_ref: resultado.referencia,
    p_destino: { total_caja: resultado.total_caja, renglones: resultado.renglones_caja, avisos: resultado.avisos, ...(reenvio ? { reenvio } : {}) },
  });
  if (eReg) {
    console.error("[preventa-caja] registrar directa:", eReg.message);
    return responder({ ok: false, codigo: "REVISAR", preventa_id: preventaId, error: `La preventa #${resultado.referencia} quedó en caja, pero el portal no la pudo guardar. No la envíes otra vez.` }, 500);
  }
  if (alCobrar?.enviada_por && alCobrar.enviada_por !== quien.id) {
    // Quién corrigió ya quedó en el registro (PREVENTA_CORREGIDA).
    const { error: eDe } = await admin.from("preventas").update({ enviada_por: alCobrar.enviada_por }).eq("id", preventaId);
    if (eDe) console.error("[preventa-caja] devolver la venta a quien la hizo:", eDe.message);
  }
  // Ensayo del cobro en paralelo (etapa 1 del cobro desde el kiosco,
  // 2026-11-18): recién enviada, la preventa SEGURO existe en la caja, y se
  // le arma el cobro que haría el kiosco SIN mandarlo. Revisar la caja cada
  // minuto no servía: el usuario midió que la preventa se guarda, se lleva a
  // caja y se finaliza en el mismo momento. Corre DESPUÉS de responder (no hace
  // esperar a quien vende) y nunca hace fallar el envío. Lo compara
  // `cobro_caja_ensayo_comparar()` cuando la factura llega.
  const ensayar = async () => {
    try {
      if (!httpCaja || !resultado?.externo_id) return;
      const ext = String(resultado.externo_id);
      // La sala que ya validó `preventa_directa_preparar` (permiso y alcance).
      const sucursalDelEnsayo = Number(body.branch_id);
      const plan = await prepararCobroEnLaCaja(httpCaja, ext, { total: null, efectivo: 1e9 })
        .catch((e) => ({ error: (e as Error).message }));
      const { data: prev, error: ePrevEns } = await admin.from("cobro_caja_ensayos").select("veces")
        .eq("branch_id", sucursalDelEnsayo).eq("externo_id", ext).maybeSingle();
      if (ePrevEns) { console.error("[preventa-caja] ensayo:", ePrevEns.message); return; }
      const { error: eEns } = await admin.from("cobro_caja_ensayos").upsert({
        branch_id: sucursalDelEnsayo, externo_id: ext, referencia: String(resultado.referencia ?? ""),
        total_caja: resultado.total_caja ?? null, plan, captado_at: new Date().toISOString(),
        veces: Number(prev?.veces ?? 0) + 1, comparado_at: null, cuadra: null, diferencias: null,
      }, { onConflict: "branch_id,externo_id" });
      if (eEns) console.error("[preventa-caja] ensayo:", eEns.message);
    } catch (e) {
      console.error("[preventa-caja] ensayo:", (e as Error).message);
    }
  };
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(ensayar()); else await ensayar();

  return responder({
    ok: true, preventa: reg, codigo: datos.codigo, referencia: resultado.referencia, externo_id: resultado.externo_id,
    corregida: Boolean(datos.externo_id), cliente_generico: venta.cliente.generico,
    total_caja: resultado.total_caja, avisos: resultado.avisos,
  });
}


// ── Cobrar una preventa desde el kiosco de caja ────────────────────────────
// Dos modos:
//   · `ensayo: true` (2026-11-17): lee la preventa en la caja y devuelve lo que
//     se le mandaría, sin mandarlo.
//   · el cobro de verdad (etapa 2, 2026-11-18): los mismos pasos que la
//     pantalla de la caja —guardar (F2 Pagar) y finalizar con el efectivo— y
//     después Hacienda, con la misma rutina del envío de cada noche. SÓLO si la
//     sucursal tiene el cobro encendido (`cobro_kiosco_sucursales`).
// Permiso: el de la caja (`caja_vales` editar), en la sala de la PREVENTA.
//
// El candado y la constancia de cada paso viven en `cobro_kiosco_cobros` (una
// fila por preventa). Cada paso que escribe en la caja queda anotado ANTES de
// seguir, así un cobro cortado se retoma desde lo que falta:
//   · ya `finalizada` → no se toca: se devuelve lo que quedó;
//   · `guardada`      → falta finalizar: se finaliza (con el efectivo nuevo);
//   · `finalizando`   → otro pedido la está finalizando ahora (candado del 2.º paso);
//   · `cobrando`, `finalizando` o `incierta` → no se sabe si la caja escribió: NO se reintenta;
//     se revisa en la caja.
//
// Todo «no» lleva `codigo` (2026-12-24, `CodigoDeCobro`): sólo NO_SE_COBRO
// asegura que no se cobró. La fase la lleva `codigo` y avanza con lo que se le
// manda a la caja; una respuesta sin él (un corte, un error) es «no se sabe».
async function cobrar(req: Request, body: Record<string, unknown>, responder: (b: unknown, s?: number) => Response) {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const quien = await requireActiveEmployeeUser(req, admin);
  if (!quien) return responder({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);
  const permiso = await permisoDeModulo(admin, quien.id, "caja_vales", "can_edit");
  if (permiso.roto) return responder({ ok: false, error: permiso.roto }, 503);
  if (!permiso.puede) return responder({ ok: false, error: "No tienes permiso para cobrar." }, 403);
  const ensayo = body.ensayo === true;
  const id = Number(body.preventa_id);
  if (ensayo || !Number.isInteger(id) || id <= 0) return await cobrarLaVenta(admin, quien, permiso, body, responder, false);

  // El intento queda anotado ANTES de leer nada (2026-12-24): si a la pantalla se
  // le corta la red, «Revisar si se cobró» sabe si este toque sigue corriendo.
  const intento = esUuid(body.intento) ? String(body.intento) : crypto.randomUUID();
  const { data: ini, error: eIni } = await admin.rpc("cobro_intento_empezar", { p_intento: intento, p_preventa: id, p_empleado: quien.id });
  if (eIni) {
    console.error(`[preventa-caja] empezar el intento de ${id}:`, eIni.message);
    return responder({ ok: false, codigo: "NO_SE_SABE", error: "No se pudo leer si esa venta ya se cobró." }, 503);
  }
  const emp = ini as { que: string; otro: boolean };
  if (emp.que === "anulado") return responder({ ok: false, codigo: "NO_SE_COBRO", error: "Ese cobro llegó tarde y se anuló. No se cobró." }, 409);
  if (emp.que !== "ok") return responder({ ok: false, codigo: "EN_CURSO", error: "Esa preventa ya se está cobrando." }, 409);
  try {
    return await cobrarLaVenta(admin, quien, permiso, body, responder, emp.otro);
  } finally {
    const { error: eFin } = await admin.rpc("cobro_intento_terminar", { p_intento: intento });
    if (eFin) console.error(`[preventa-caja] terminar el intento de ${id}:`, eFin.message);
  }
}

const esUuid = (v: unknown) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(String(v ?? ""));

async function cobrarLaVenta(
  admin: ClienteAdmin, quien: NonNullable<Awaited<ReturnType<typeof requireActiveEmployeeUser>>>,
  permiso: Awaited<ReturnType<typeof permisoDeModulo>>, body: Record<string, unknown>,
  contestar: (b: unknown, s?: number) => Response, otroIntento: boolean,
) {
  const ensayo = body.ensayo === true;
  // «No se sabe» hasta leer en qué va: un toque anterior pudo cobrarla.
  let codigo: CodigoDeCobro = "NO_SE_SABE";
  const responder = (b: Record<string, unknown>, s = 200) => contestar(b.ok === false && !ensayo ? { codigo, ...b } : b, s);

  const id = Number(body.preventa_id);
  let efectivo = Number(body.efectivo);
  if (!Number.isInteger(id) || id <= 0) return responder({ ok: false, error: "No se dijo qué preventa." }, 400);
  const va = await comoVaElCobro(admin, id);
  codigo = va.codigo;
  const { pv } = va;
  // El ensayo no cobra: le basta la preventa.
  if (va.error && !(ensayo && pv)) return responder({ ok: false, error: va.error }, 503);
  if (!pv || pv.sistema !== "caja") return responder({ ok: false, error: "Esa preventa no existe." }, 404);
  if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== Number(pv.branch_id)) {
    return responder({ ok: false, error: "No puedes cobrar en esa sucursal." }, 403);
  }
  // Lo ya cobrado se dice antes de mirar nada más: ni la forma de pago que venga
  // ni el cobro apagado cambian que se cobró.
  if (!ensayo && va.fila?.estado === "finalizada") return responder({ ok: true, ya_cobrada: true, ...resumenDeCobro(va.fila, pv) });
  if (!ensayo && va.enLaCaja) return responder({ ok: true, ...va.enLaCaja });
  if (!Number.isFinite(efectivo) || efectivo < 0) return responder({ ok: false, error: "Falta el efectivo recibido." }, 400);
  // La forma de pago y sus datos (POS y boleta, banco y referencia…). Sólo las
  // claves conocidas y cortas: van a la caja como texto.
  // Pago mixto (2026-12-11): la caja acepta UNA forma por venta, así que sale
  // AL CRÉDITO por el total y cada forma se abona en el acto a ese crédito
  // (`_shared/abonoDeVenta.ts`). La lista viaja en `detalle.mixto`, con los
  // montos YA aplicados (`repartirMixto`): el efectivo trae además lo que el
  // cliente entregó y su vuelto.
  // `con_la_guardada`: terminar un cobro que ya quedó guardado, con SU forma de pago.
  const conLaGuardada = !ensayo && body.con_la_guardada === true;
  const pedido = conLaGuardada ? "contado" : ensayo && body.pago == null ? undefined : String(body.pago ?? "contado");
  const esMixto = pedido === "mixto";
  const pago = esMixto ? "credito" : pedido;
  if (pago !== undefined && !(pago in CODIGO_DE_PAGO)) return responder({ ok: false, error: "Elige la forma de pago." }, 400);
  const bruto = (body.detalle && typeof body.detalle === "object") ? body.detalle as Record<string, unknown> : {};
  // Sólo las claves conocidas y cortas: van a la caja como texto. La tarjeta
  // lleva los últimos 4 y la autorización del voucher, NUNCA el número entero.
  const limpiarDetalle = (o: Record<string, unknown>) => {
    const d: Record<string, string> = {};
    for (const k of ["terminal", "boleta", "banco", "referencia", "numero", "ultimos4", "autorizacion"]) {
      const v = String(o[k] ?? "").trim().slice(0, 40);
      if (v) d[k] = v;
    }
    return d;
  };
  const detalle: Record<string, string> = esMixto ? {} : limpiarDetalle(bruto);
  const mixto: (Abono & { recibido?: number; vuelto?: number })[] = [];
  if (esMixto) {
    const lista = Array.isArray(bruto.mixto) ? bruto.mixto as Record<string, unknown>[] : [];
    if (!lista.length || lista.length > 5) return responder({ ok: false, error: "Escribe cuánto se pagó con cada forma." }, 400);
    const cent = (v: unknown) => Math.round(Number(v) * 100);
    for (const x of lista) {
      const f = String(x?.pago ?? "");
      if (!["contado", "tarjeta", "transferencia", "cheque", "credito"].includes(f)) return responder({ ok: false, error: "Esa forma de pago no va en un pago mixto." }, 400);
      const det = (x?.detalle && typeof x.detalle === "object") ? x.detalle as Record<string, unknown> : {};
      if (f === "credito") { mixto.push({ pago: "credito", monto: 0 }); continue; }
      if (!Number.isFinite(Number(x?.monto)) || !(cent(x.monto) > 0)) return responder({ ok: false, error: "Escribe cuánto se pagó con cada forma." }, 400);
      const fila: Abono & { recibido?: number; vuelto?: number } = { pago: f, monto: cent(x.monto) / 100, detalle: limpiarDetalle(det) };
      if (f === "contado" && (det.recibido != null || det.vuelto != null)) {
        // Al corte entra lo APLICADO, nunca lo entregado: monto = recibido − vuelto.
        const rec = cent(det.recibido ?? x.monto), vue = cent(det.vuelto ?? 0);
        if (!(vue >= 0) || vue > rec || rec - vue !== cent(x.monto)) {
          return responder({ ok: false, error: "El efectivo recibido, el vuelto y lo abonado no cuadran." }, 400);
        }
        fila.recibido = rec / 100; fila.vuelto = vue / 100;
      }
      mixto.push(fila);
    }
    if (mixto.some((x) => x.pago === "credito") && mixto.some((x) => (x.vuelto ?? 0) > 0)) {
      return responder({ ok: false, error: "Con una parte a crédito no hay vuelto." }, 400);
    }
  }

  // Un cobro que ya empezó manda sobre el estado de la preventa: una vez
  // finalizada, la preventa deja de estar «viva» y aun así hay que contestar.
  let previo: Record<string, any> | null = null;
  if (!ensayo) {
    const { data: sw, error: eSw } = await admin.from("cobro_kiosco_sucursales")
      .select("encendido").eq("branch_id", pv.branch_id).maybeSingle();
    if (eSw) return responder({ ok: false, error: "No se pudo saber si el cobro está encendido." }, 503);
    if (!sw?.encendido) return responder({ ok: false, error: "El cobro desde el kiosco no está encendido en esta sucursal." }, 409);
    previo = va.fila;
    if (previo && previo.estado !== "guardada") {
      if (otroIntento) return responder({ ok: false, codigo: "EN_CURSO", error: "Esa preventa ya se está cobrando." }, 409);
      return responder({ ok: false, codigo: "NO_SE_SABE", error: `La preventa #${pv.externo_ref ?? id} ya se empezó a cobrar y no se sabe si la caja la guardó. Revísala en la caja antes de volver a cobrar.` }, 409);
    }
    if (previo) {
      // La caja ya la guardó con una forma de pago: terminarla con otra dejaría la
      // factura diciendo algo distinto de lo que se cobró (2026-12-24).
      if (!conLaGuardada && (esOtraForma(previo, { pago: pago ?? "contado", detalle, mixto: esMixto ? mixto : null }) || esOtroCopago(previo, body.copago))) {
        return responder({ ok: false, codigo: "GUARDADA_CON_OTRA_FORMA", guardada_con: guardadaCon(previo),
          error: "La venta ya quedó guardada con otra forma de pago. No se terminó de cobrar." }, 409);
      }
    } else if (conLaGuardada) {
      return responder({ ok: false, error: "Esa venta no tiene un cobro guardado. No se cobró." }, 409);
    } else if (pv.origen !== "directa") {
      // Una reserva puede traer un anticipo ya pagado: aquí se cobraría dos veces.
      return responder({ ok: false, error: "Es de una reserva. Se cobra en la caja. No se cobró." }, 409);
    }
  }
  const delCopago = ensayo || previo ? { copago: null, estado: null }
    : copagoDelCobro(pv.venta, body.copago, `${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/payment-proofs/bolsas/${pv.branch_id}/`);
  if (delCopago.error !== undefined) return responder({ ok: false, error: delCopago.error }, 409);
  // Se cobra lo que se ve (2026-12-23): la pantalla manda lo que muestra y, si
  // la preventa guardada dice otra cosa, no se cobra. Última red; la pantalla
  // ya guardó el cambio antes de llegar aquí (`cobrarLoQueSeVe`).
  if (!ensayo && !previo && body.visto && typeof body.visto === "object"
    && !mismoContenido(contenidoGuardado(pv), body.visto as ReturnType<typeof contenidoGuardado>)) {
    return responder({ ok: false, error: "La preventa guardada no es igual a la que ves. No se cobró. Ábrela otra vez y revísala." }, 409);
  }
  if (!previo && (pv.estado !== "viva" || !pv.externo_id)) return responder({ ok: false, error: "Esa preventa no está lista para cobrar." }, 409);

  const { data: mapa, error: eMapa } = await admin.from("erp_sucursal_map")
    .select("erp_sucursal_id").eq("branch_id", pv.branch_id).eq("es_bodega", false).maybeSingle();
  if (eMapa || !mapa) return responder({ ok: false, error: "No se sabe qué sala de la caja es esta sucursal." }, 503);

  const externo = String(pv.externo_id);
  let http;
  try {
    const { username, password } = getCortesCreds();
    http = await sesionDeCaja(username, password, Number(mapa.erp_sucursal_id));
  } catch (e) {
    return responder({ ok: false, error: (e as Error).message }, 502);
  }

  const anotar = async (cambios: Record<string, unknown>) => {
    // El ticket fiscal trae bytes de la impresora (\u0000) y la base no los
    // guarda: con uno solo se perdía la anotación entera, sello incluido (2026-12-16).
    const limpio = JSON.parse(JSON.stringify(cambios).replace(/\\u0000/g, ""));
    const { error } = await admin.from("cobro_kiosco_cobros")
      .update({ ...limpio, updated_at: new Date().toISOString() }).eq("preventa_id", id);
    if (error) console.error(`[preventa-caja] cobro ${id}:`, error.message);
    return !error;
  };

  let fila = previo;
  if (!fila) {
    let plan;
    try {
      plan = await prepararCobroEnLaCaja(http, externo, { total: pv.total == null ? null : Number(pv.total), efectivo, pago, detalle,
        venta: pv.venta, enviados: Array.isArray(pv.destino?.renglones) ? pv.destino.renglones : null });
    } catch (e) {
      // Si ya no está en la lista de la caja, se dice con la marca: la
      // pantalla ofrece volver a enviarla (2026-12-17).
      let noEnCaja = false;
      try { noEnCaja = !(await listaDeLaCaja(http)).some((p) => p.id === externo); } catch { noEnCaja = false; }
      // Salió de la lista: o la borraron, o la acaban de cobrar allá. Se mira la factura.
      if (noEnCaja && !ensayo) {
        const { factura, error: eFac } = await facturaDeLaCaja(admin, pv);
        if (factura) return responder({ ok: true, ...cobradaEnLaCaja(pv, factura) });
        if (eFac) return responder({ ok: false, codigo: "NO_SE_SABE", error: `Esa preventa ya no está en la caja. ${eFac}`, no_en_caja: true }, 503);
      }
      return responder({ ok: false, error: noEnCaja ? "Esa preventa ya no está en la caja. Revisa allá si la cobraron o la borraron." : (e as Error).message,
        ...(noEnCaja ? { no_en_caja: true } : {}) }, noEnCaja ? 409 : 502);
    }
    // Pago mixto: la misma regla que la pantalla (`problemaDelMixto`), contra
    // el total que dice la caja. El ensayo la corre también: así se prueba en seco.
    let faltaMixto: string | null = null;
    if (esMixto) {
      const generico = plan.cabecera.id_cliente === "-1" || plan.cabecera.id_cliente === "";
      faltaMixto = problemaDelMixto({ partes: mixto, total: plan.totales.total, clienteGenerico: generico });
      const pagado = mixto.reduce((s, x) => s + Math.round(x.monto * 100), 0);
      const total = Math.round(plan.totales.total * 100);
      const conCredito = mixto.some((x) => x.pago === "credito");
      if (!faltaMixto && (conCredito ? !(pagado > 0 && pagado < total) : pagado !== total)) {
        faltaMixto = conCredito ? "Lo pagado tiene que ser menos que el total: el resto queda a crédito."
          : `Lo pagado suma ${(pagado / 100).toFixed(2)} y la venta ${plan.totales.total.toFixed(2)}.`;
      }
    }
    if (ensayo) return responder({ ok: true, ensayo: true, ...plan, motivo: plan.motivo ?? faltaMixto, mixto: esMixto ? mixto : undefined });
    if (plan.motivo) return responder({ ok: false, error: plan.motivo, ...(plan.caja_distinta ? { caja_distinta: plan.caja_distinta } : {}) }, 409);
    if (faltaMixto) return responder({ ok: false, error: faltaMixto }, 409);
    // El total que se vio es el que se cobra (y del que sale el vuelto).
    if (body.total_visto != null && Math.round(Number(body.total_visto) * 100) !== Math.round(plan.totales.total * 100)) {
      return responder({ ok: false, error: `La caja da un total de $${plan.totales.total.toFixed(2)} y en la pantalla dice $${Number(body.total_visto).toFixed(2)}. No se cobró.`,
        total_cambio: true, totales: plan.totales }, 409);
    }
    // Lo que no es efectivo se cobra completo: no hay vuelto.
    if (pago !== "contado") efectivo = plan.totales.total;

    if (pago === "credito") {
      // Crédito sólo a quien no debe nada vencido (el espejo de cuentas por cobrar).
      // Un convenio (Mapfre, Diócesis, Vijosa: `clientes_convenio`, 2026-12-11)
      // compra siempre a crédito y lo vencido no lo frena.
      const { data: cli, error: eCli } = await admin.from("customers").select("id").eq("erp_id", String(plan.cabecera.id_cliente)).maybeSingle();
      if (eCli) return responder({ ok: false, error: "No se pudo leer el cliente." }, 503);
      let convenio = false;
      if (cli) {
        const { data: conv, error: eConv } = await admin.from("clientes_convenio").select("customer_id").eq("customer_id", cli.id).maybeSingle();
        if (eConv) return responder({ ok: false, error: "No se pudo leer el cliente." }, 503);
        convenio = Boolean(conv);
      }
      if (cli && !convenio) {
        const hoy = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);
        const { count, error: eVen } = await admin.from("creditos_de_clientes").select("id", { count: "exact", head: true })
          .eq("customer_id", cli.id).eq("estado", "PENDIENTE").gt("saldo", 0).lt("vencio_el", hoy);
        if (eVen) return responder({ ok: false, error: "No se pudieron leer los créditos del cliente." }, 503);
        if ((count ?? 0) > 0) return responder({ ok: false, error: "El cliente tiene créditos vencidos. Que pague primero o cóbrale de otra forma." }, 409);
      }
    }
    // Misma terminal, misma boleta y mismo monto en los últimos días: es la misma
    // operación. También para la tarjeta de un pago mixto.
    const tarjetas = pago === "tarjeta" ? [{ terminal: detalle.terminal, boleta: detalle.boleta, monto: plan.totales.total }]
      : mixto.filter((x) => x.pago === "tarjeta").map((x) => ({ terminal: String(x.detalle?.terminal ?? ""), boleta: String(x.detalle?.boleta ?? ""), monto: x.monto }));
    // El POS del voucher: uno de tarjeta registrado, o el Promerica escrito a mano (`posAceptado`).
    const { data: pos, error: ePos } = tarjetas.length
      ? await admin.from("caja_terminales_pos").select("terminal, entidad, branch_id, uso").limit(200) : { data: [], error: null };
    if (ePos) return responder({ ok: false, error: "No se pudo revisar el POS." }, 503);
    for (const t of tarjetas) {
      if (!posAceptado(pos ?? [], pv.branch_id, t.terminal)) return responder({ ok: false, error: "Ese POS no está registrado para cobrar con tarjeta. Avísale a Soporte." }, 409);
      const desde = new Date(Date.now() - 3 * 86400_000).toISOString();
      const { data: rep, error: eRep } = await admin.from("cobro_kiosco_cobros").select("externo_id, total")
        .eq("pago", "tarjeta").eq("detalle->>terminal", t.terminal).eq("detalle->>boleta", t.boleta).gte("created_at", desde);
      // La misma boleta pudo entrar como parte de un pago mixto: ahí el cobro queda «a crédito».
      const { data: repMixto, error: eMix } = await admin.from("cobro_kiosco_cobros").select("detalle")
        .contains("detalle", { mixto: [{ pago: "tarjeta", detalle: { terminal: t.terminal, boleta: t.boleta } }] }).gte("created_at", desde);
      if (eRep || eMix) return responder({ ok: false, error: "No se pudo revisar la boleta." }, 503);
      const enMixto = (repMixto ?? []).flatMap((r: { detalle: { mixto?: Abono[] } }) => r.detalle?.mixto ?? [])
        .some((x: Abono) => x.pago === "tarjeta" && x.detalle?.terminal === t.terminal && x.detalle?.boleta === t.boleta
          && Math.abs(Number(x.monto) - t.monto) < 0.005);
      if (enMixto || (rep ?? []).some((r: { total: number }) => Math.abs(Number(r.total) - t.monto) < 0.005)) {
        return responder({ ok: false, error: `La boleta ${t.boleta} de ese POS ya se usó en otra venta por el mismo monto.` }, 409);
      }
    }

    // La foto del voucher queda ligada al cobro, para cuadrarlo con el banco.
    const conVoucher = async (d: Record<string, unknown>, original: unknown) => {
      const v = await voucherDelCobro(original, String(d.terminal ?? ""), Number(pv.branch_id), String(quien.id));
      return v ? { ...d, voucher: v } : d;
    };
    const originales = Array.isArray(bruto.mixto) ? bruto.mixto as Record<string, unknown>[] : [];
    const aGuardar = esMixto
      ? { mixto: await Promise.all(mixto.map(async (x, i) => x.pago === "tarjeta" ? { ...x, detalle: await conVoucher(x.detalle ?? {}, originales[i]?.detalle) } : x)) }
      : pago === "tarjeta" ? await conVoucher(detalle, bruto) : detalle;

    // El candado: dos toques (o dos equipos) no cobran dos veces.
    const { data: nueva, error: eIns } = await admin.from("cobro_kiosco_cobros").insert({
      preventa_id: id, branch_id: pv.branch_id, externo_id: externo, empleado_id: quien.id,
      total: plan.totales.total, efectivo, pago, detalle: aGuardar,
      respuestas: { cabecera: plan.cabecera, caja: plan.caja },
      ...(delCopago.copago ? { copago: delCopago.copago, copago_estado: delCopago.estado, copago_at: new Date().toISOString() } : {}),
    }).select("*").single();
    if (eIns) {
      return eIns.code === "23505"
        ? responder({ ok: false, codigo: "EN_CURSO", error: "Esa preventa ya se está cobrando." }, 409)
        : responder({ ok: false, error: "No se pudo empezar el cobro." }, 503);
    }

    // Con el candado puesto nadie más la corrige. Si alguien la cambió mientras
    // se leía la caja, lo leído ya no vale: se suelta y no se cobra.
    const { data: ahora, error: eAhora } = await admin.from("preventas").select("estado, updated_at").eq("id", id).maybeSingle();
    if (eAhora || ahora?.estado !== pv.estado || ahora?.updated_at !== pv.updated_at) {
      const { error: eDel } = await admin.from("cobro_kiosco_cobros").delete().eq("preventa_id", id).eq("estado", "cobrando");
      if (eDel) console.error(`[preventa-caja] soltar ${id}:`, eDel.message);
      return responder({ ok: false, error: "La preventa cambió mientras se cobraba. No se cobró. Revísala e intenta de nuevo." }, 409);
    }

    codigo = "NO_SE_SABE";
    const g = await guardarEnLaCaja(http, plan.guardado);
    if (!g.ok && g.rechazo) {
      codigo = "NO_SE_COBRO";
      // La caja dijo que no: no escribió nada. Se suelta el candado.
      const { error: eDel } = await admin.from("cobro_kiosco_cobros").delete().eq("preventa_id", id).eq("estado", "cobrando");
      if (eDel) console.error(`[preventa-caja] soltar ${id}:`, eDel.message);
      return responder({ ok: false, error: `La caja no guardó la venta: ${g.rechazo}` }, 409);
    }
    if (!g.ok) {
      await anotar({ estado: "incierta", error: g.incierta });
      return responder({ ok: false, error: "No se sabe si la caja guardó la venta. Revísala en la caja antes de volver a cobrar." }, 502);
    }
    const numero = String(g.resp.numdoc ?? g.resp.ultimo ?? "") || null;
    const respuestas = { ...nueva.respuestas, guardado: g.resp };
    if (!(await anotar({ estado: "guardada", numero, respuestas, error: null }))) {
      return responder({ ok: false, error: `La caja guardó la venta #${pv.externo_ref ?? id}, pero el portal no lo pudo anotar. Finalízala en la caja.` }, 500);
    }
    fila = { ...nueva, estado: "guardada", numero, respuestas };
    codigo = "GUARDADA";
  } else if (ensayo) {
    return responder({ ok: false, error: "Esa preventa ya se está cobrando." }, 409);
  }

  // ── Finalizar con el efectivo ──
  if (!fila) return responder({ ok: false, error: "Al cobro le faltan datos para finalizar. Finalízala en la caja." }, 500);
  const { cabecera, caja, guardado } = fila.respuestas ?? {};
  if (!cabecera || !caja || !guardado) return responder({ ok: false, error: "Al cobro le faltan datos para finalizar. Finalízala en la caja." }, 500);
  if (fila.pago && fila.pago !== "contado") efectivo = Number(fila.total ?? 0);
  if (!(efectivo >= Number(fila.total ?? 0))) return responder({ ok: false, error: "El efectivo no alcanza para el total." }, 409);
  /* El candado del segundo paso (2026-12-17, revisión): el insert de arriba
   * frena dos cobros NUEVOS, pero dos reintentos desde «guardada» —o el
   * primero todavía finalizando y un reintento— finalizaban los dos, y con
   * pago mixto `abonarVentaACredito` abonaba dos veces. Sólo uno pasa de
   * «guardada» a «finalizando». */
  const { data: tomada, error: eTom } = await admin.from("cobro_kiosco_cobros")
    .update({ estado: "finalizando", updated_at: new Date().toISOString() })
    .eq("preventa_id", id).eq("estado", "guardada").select("preventa_id");
  if (eTom) return responder({ ok: false, error: "No se pudo apartar el cobro. No se finalizó nada." }, 503);
  if (!tomada?.length) return responder({ ok: false, codigo: "EN_CURSO", error: "Esa preventa ya se está cobrando." }, 409);
  codigo = "NO_SE_SABE";
  const fin = armarFinalizado({ cabecera, guardado: { ...guardado, id_factura: guardado.id_factura ?? externo }, caja, efectivo });
  const f = await finalizarEnLaCaja(http, fin);
  if (!f.ok && f.rechazo) {
    // La caja dijo que no: no finalizó. Vuelve a «guardada» para reintentar.
    await anotar({ estado: "guardada", efectivo, error: f.rechazo });
    return responder({ ok: false, codigo: "GUARDADA", error: `La caja guardó la venta pero no la finalizó: ${f.rechazo}. Intenta cobrar otra vez.` }, 409);
  }
  if (!f.ok) {
    await anotar({ estado: "incierta", efectivo, error: f.incierta });
    return responder({ ok: false, error: "No se sabe si la caja finalizó la venta. Revísala en la caja." }, 502);
  }
  let respuestasFin = { ...fila.respuestas, finalizado: f.resp };
  // Con pago mixto, `finalizada` se anota ANTES de los abonos: se marca ya que
  // están por empezar, para que un reintento en ese hueco no lea «no se hizo».
  const hayAbonos = Array.isArray(fila.detalle?.mixto)
    && (fila.detalle.mixto as Abono[]).some((x) => x.pago !== "credito");
  await anotar({ estado: "finalizada", efectivo, error: null,
    respuestas: hayAbonos ? { ...respuestasFin, abonos_en_curso: { abonando: 0 } } : respuestasFin });

  // ── Pago mixto: los abonos al crédito de esta factura ── Después de
  // finalizar, porque el crédito lo crea la caja al finalizar. Un abono que
  // falla NO deshace la venta: queda a crédito y se dice.
  const partes = Array.isArray(fila.detalle?.mixto) ? fila.detalle.mixto as Abono[] : [];
  if (partes.length) {
    const abonos = partes.filter((x) => x.pago !== "credito");
    const progreso = { ...respuestasFin };
    const r = await abonarVentaACredito(admin, {
      sala: Number(pv.branch_id), erpSucursal: Number(mapa.erp_sucursal_id), facturaErp: externo, abonos, quien: quien.id,
      creds: getCortesCreds(),
      // El progreso va en SU clave (Revisión, 2026-12-21): en `abonos` era un
      // objeto donde la pantalla espera la lista, y un reintento tras una
      // corrida muerta tumbaba el kiosco sin decir que faltaban abonos.
      anotar: (p) => anotar({ respuestas: { ...progreso, abonos_en_curso: p } }),
    });
    /* Un abono que no se sabe si entró NO cierra la cuenta (2026-12-21): se
     * deja `abonos_en_curso`, que es lo que mira el juez del corte, hasta que
     * administración lo resuelva (`resolver_abonos_mostrador`). */
    const dudoso = r.abonos.findIndex((x) => x.incierto);
    respuestasFin = { ...respuestasFin, credito: r.credito, abonos: r.abonos,
      ...(dudoso >= 0 ? { abonos_en_curso: { abonando: dudoso, credito: r.credito?.id ?? null, incierto: true } } : {}) };
    await anotar({ respuestas: respuestasFin });
  }

  // ── Hacienda ── nunca tumba el cobro: lo que no se mande ahora lo manda el
  // envío de cada noche, como a cualquier factura.
  const mh = await mandarAHacienda(admin, {
    externo, tipo: String(cabecera.tipo_documento), branch: Number(pv.branch_id),
    clienteErp: String(cabecera.id_cliente ?? ""), deshabilitar: Number(f.resp.deshabilitar ?? 0) === 1,
  });
  // Con sello, la caja NO imprime el ticket simple de `imprimir_fact`: imprime
  // el ticket fiscal (QR de Hacienda, código de generación, sello) que arma
  // `_helper_ticket_dte.php` (`print_ticket_dte` de su funciones_util.js,
  // llamado al final de `crea_dte`). Medido en el primer cobro real (Salud 3,
  // 2026-11-18): el kiosco imprimía el simple y salía sin QR.
  let respuestasMh = respuestasFin;
  if (mh.enviado) {
    try {
      const t = JSON.parse(await http.post("_helper_ticket_dte.php", { process: "print_ticket_dte", id_factura: externo }));
      if (t?.success) respuestasMh = { ...respuestasFin, ticket_dte: t };
      else console.error("[preventa-caja] ticket fiscal:", t?.msg);
    } catch (e) {
      console.error("[preventa-caja] ticket fiscal:", (e as Error).message);
    }
  }
  await anotar({ mh, respuestas: respuestasMh });

  // El Promerica que falta registrar: la base decide. Un fallo no toca la venta.
  const deTarjeta = [fila.detalle, ...partes.map((x) => x.detalle)] as { voucher?: { pos_confirmado?: boolean } }[];
  let avisoPos: string | null = null;
  if (deTarjeta.some((d) => d?.voucher?.pos_confirmado)) {
    const { data: reg, error: ePos } = await admin.rpc("registrar_promerica_del_voucher", { p_preventa_id: id });
    if (ePos) console.error("[preventa-caja] registrar el POS:", ePos.message);
    if (reg?.motivo === "en_otra_sucursal") avisoPos = `El POS ${reg.terminal} también sale en ${reg.sucursal}. Avísale a Soporte.`;
  }

  return responder({ ok: true, ...(avisoPos ? { aviso_pos: avisoPos } : {}), ...resumenDeCobro({ ...fila, estado: "finalizada", efectivo, mh, respuestas: respuestasMh }, pv) });
}

/**
 * ¿Se cobró? (2026-12-24). Sólo lee la base: ni entra a la caja ni vuelve a cobrar.
 * Con `intento`, si ese toque nunca llegó queda anulado; por eso `sin_cobro` es
 * definitivo. Los intentos se miran ANTES que el cobro: si ya no hay ninguno
 * vivo, lo que diga la fila es lo último que va a decir.
 */
async function estadoDelCobro(req: Request, body: Record<string, unknown>, responder: (b: unknown, s?: number) => Response) {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const quien = await requireActiveEmployeeUser(req, admin);
  if (!quien) return responder({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);
  const permiso = await permisoDeModulo(admin, quien.id, "caja_vales", "can_edit");
  if (permiso.roto) return responder({ ok: false, error: permiso.roto }, 503);
  if (!permiso.puede) return responder({ ok: false, error: "No tienes permiso para cobrar." }, 403);
  const id = Number(body.preventa_id);
  if (!Number.isInteger(id) || id <= 0) return responder({ ok: false, error: "No se dijo qué preventa." }, 400);
  const { data: pv, error: ePv } = await admin.from("preventas").select("id, branch_id, estado, sistema, externo_id, externo_ref, total")
    .eq("id", id).maybeSingle();
  if (ePv) return responder({ ok: false, error: "No se pudo leer la preventa." }, 503);
  if (!pv || pv.sistema !== "caja") return responder({ ok: false, error: "Esa preventa no existe." }, 404);
  if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== Number(pv.branch_id)) {
    return responder({ ok: false, error: "No puedes ver los cobros de esa sucursal." }, 403);
  }
  const { data: vivo, error: eVivo } = await admin.rpc("cobro_intento_revisar", { p_intento: esUuid(body.intento) ? String(body.intento) : null, p_preventa: id });
  if (eVivo) return responder({ ok: false, error: "No se pudo revisar el cobro." }, 503);
  if (vivo === true) return responder({ ok: true, estado: "en_curso" });
  const va = await comoVaElCobro(admin, id);
  if (va.error) return responder({ ok: false, error: va.error }, 503);
  const c = va.fila;
  if (c?.estado === "finalizada") return responder({ ok: true, estado: "cobrada", ya_cobrada: true, ...resumenDeCobro(c, pv) });
  if (c?.estado === "guardada") return responder({ ok: true, estado: "guardada", guardada_con: guardadaCon(c) });
  if (c) return responder({ ok: true, estado: "no_se_sabe" });
  // Sin cobro del portal, pero la cobraron en la caja.
  if (va.enLaCaja) return responder({ ok: true, estado: "cobrada", ...va.enLaCaja });
  return responder({ ok: true, estado: "sin_cobro" });
}

/**
 * Lo que se guarda del voucher: la dirección de la foto (sólo del bucket privado
 * y de esta sucursal) y lo que leyó. «Confirmado» sólo si la lectura la firmó el
 * servidor y es del POS con que se cobra.
 */
async function voucherDelCobro(original: unknown, terminal: string, branchId: number, quien: string) {
  const v = ((original as Record<string, unknown>)?.voucher ?? null) as { foto?: unknown; lectura?: Record<string, unknown> } | null;
  if (!v || typeof v !== "object") return null;
  const base = `${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/payment-proofs/bolsas/${branchId}/`;
  const foto = typeof v.foto === "string" && v.foto.length < 300 && v.foto.startsWith(base) && !v.foto.includes("..") ? v.foto : null;
  const l = v.lectura && typeof v.lectura === "object" ? v.lectura : null;
  if (!foto && !l) return null;
  let confirmado = false;
  if (l) {
    const firma = await verificarLectura(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      forma: "venta", veredicto: l.firmado, nombreSinReconocer: false, firma: l.firma }, quien, "venta");
    confirmado = firma.valida && l.firmado === veredictoDelPos({ terminal, confirmado: true }, branchId);
  }
  const pos = (l?.pos as { terminal?: unknown } | null)?.terminal;
  return {
    ...(foto ? { foto } : {}),
    ...(l ? { leido: { ...datosDelVoucher(sinNumeroDeTarjeta(l.leido) as Record<string, unknown>), terminal: pos ? String(pos).slice(0, 8) : null } } : {}),
    pos_confirmado: confirmado,
  };
}

// ── Reimprimir una venta ya emitida (2026-12-10) ──────────────────────────
// Desde la 3.0 nadie abre la caja del ERP, y reimprimir era lo único que
// todavía obligaba (decisión del usuario: va al portal, último del orden).
// NO se arma una copia propia: se le pide a la caja el MISMO ticket oficial
// que da su botón de reimprimir (`print_ticket_dte`, el que también pide el
// cobro tras el sello) y la pantalla lo manda al programa de impresión de la
// computadora de la caja. Así el papel es idéntico al de la caja y no hay un
// segundo maquetador de documentos fiscales (IMPRESION-EN-TICKETERA §4).
// Sólo lee: no cambia nada en la caja ni en el portal.
// Permiso: el de la caja (`caja_vales` editar), en la sucursal de la VENTA.
// Sólo ventas válidas: una anulada no se reimprime.
// Sin sello (lo de la noche, que espera la hora hábil) se reimprime el MISMO
// ticket simple que salió al cobrar (usuario, 2026-12-10), que el cobro dejó
// guardado en `cobro_kiosco_cobros`. Con o sin sello, el efectivo y el cambio
// salen de ese cobro cuando lo hay.
async function reimprimir(req: Request, body: Record<string, unknown>, responder: (b: unknown, s?: number) => Response) {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const quien = await requireActiveEmployeeUser(req, admin);
  if (!quien) return responder({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);
  const permiso = await permisoDeModulo(admin, quien.id, "caja_vales", "can_edit");
  if (permiso.roto) return responder({ ok: false, error: permiso.roto }, 503);
  if (!permiso.puede) return responder({ ok: false, error: "No tienes permiso para reimprimir." }, 403);

  const id = Number(body.invoice_id);
  if (!Number.isInteger(id) || id <= 0) return responder({ ok: false, error: "No se dijo qué venta." }, 400);
  const { data: v, error: eV } = await admin.from("sales_invoices")
    .select("id, branch_id, erp_invoice_id, estado, recibido_mh, tipo_documento, correlativo, total").eq("id", id).maybeSingle();
  if (eV) return responder({ ok: false, error: "No se pudo leer la venta." }, 503);
  if (!v || !v.erp_invoice_id) return responder({ ok: false, error: "Esa venta no existe." }, 404);
  if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== Number(v.branch_id)) {
    return responder({ ok: false, error: "No puedes reimprimir ventas de otra sucursal." }, 403);
  }
  const { data: valida, error: eVal } = await admin.rpc("venta_valida", { p_estado: v.estado });
  if (eVal) return responder({ ok: false, error: "No se pudo saber si la venta es válida." }, 503);
  if (!valida) return responder({ ok: false, error: "Esa venta está anulada: no se reimprime." }, 409);
  const { data: cobro, error: eCobro } = await admin.from("cobro_kiosco_cobros")
    .select("estado, total, efectivo, respuestas").eq("externo_id", String(v.erp_invoice_id)).eq("estado", "finalizada").maybeSingle();
  if (eCobro) return responder({ ok: false, error: "No se pudo leer el cobro de esa venta." }, 503);
  const pago = cobro
    ? { efectivo: Number(cobro.efectivo ?? 0), cambio: Math.round((Number(cobro.efectivo ?? 0) - Number(cobro.total ?? 0)) * 100) / 100 }
    : { efectivo: 0, cambio: 0 };
  const venta = { id: v.id, documento: v.tipo_documento, numero: v.correlativo, total: Number(v.total ?? 0) };
  if (String(v.recibido_mh ?? "").trim().length !== 40) {
    const simple = ticketDeLaCaja(cobro?.respuestas?.finalizado);
    if (!simple) return responder({ ok: false, error: "Esta venta no se cobró desde el portal. Se puede reimprimir cuando tenga sello del Ministerio de Hacienda." }, 409);
    return responder({ ok: true, ticket: simple, pago, venta });
  }

  const { data: mapa, error: eMapa } = await admin.from("erp_sucursal_map")
    .select("erp_sucursal_id").eq("branch_id", v.branch_id).eq("es_bodega", false).maybeSingle();
  if (eMapa || !mapa) return responder({ ok: false, error: "No se sabe qué sala de la caja es esta sucursal." }, 503);

  let t: Record<string, unknown>;
  try {
    const { username, password } = getCortesCreds();
    const http = await sesionDeCaja(username, password, Number(mapa.erp_sucursal_id));
    t = JSON.parse(await http.post("_helper_ticket_dte.php", { process: "print_ticket_dte", id_factura: String(v.erp_invoice_id) }));
  } catch (e) {
    console.error("[preventa-caja] reimprimir:", (e as Error).message);
    return responder({ ok: false, error: "No se pudo pedir el ticket a la caja. Intenta otra vez." }, 502);
  }
  if (!t?.success) return responder({ ok: false, error: `La caja no dio el ticket: ${String(t?.msg ?? "sin motivo")}` }, 409);
  const ticket = ticketDeLaCaja(undefined, t);
  if (!ticket) return responder({ ok: false, error: "La caja no dijo a qué impresora mandarlo." }, 409);
  return responder({ ok: true, ticket, pago, venta });
}

function resumenDeCobro(c: Record<string, any>, pv: Record<string, any>) {
  const total = Number(c.total ?? 0);
  const efectivo = Number(c.efectivo ?? 0);
  const g = c.respuestas?.guardado ?? {};
  return {
    referencia: pv.externo_ref ?? null, externo_id: c.externo_id, total, efectivo,
    vuelto: Math.round((efectivo - total) * 100) / 100, numero: c.numero ?? null,
    documento: c.respuestas?.cabecera?.tipo_documento ?? null, cliente: g.nombre ?? null,
    mh: c.mh ?? null, pago: c.pago ?? "contado", detalle: c.detalle ?? {},
    // El copago de Mapfre: lo normal al cobrar es `pendiente`; se anota al llegar la factura.
    copago: copagoEnRespuesta(c),
    // Pago mixto: el crédito de la venta, el resultado de cada abono y el vuelto del efectivo.
    ...(Array.isArray(c.detalle?.mixto) ? {
      pago: "mixto", credito: c.respuestas?.credito ?? null, ...abonosDelCobro(c),
      vuelto: c.detalle.mixto.reduce((s: number, x: { vuelto?: number }) => s + Number(x.vuelto ?? 0), 0),
    } : {}),
    // El ticket OFICIAL de la caja, tal como lo arma ella al finalizar: el
    // kiosco lo manda al mismo programa de impresión de la computadora de la
    // caja (que también abre la gaveta).
    ticket: ticketDeLaCaja(c.respuestas?.finalizado, c.respuestas?.ticket_dte),
  };
}

function ticketDeLaCaja(f: Record<string, unknown> | undefined, dte?: Record<string, unknown>) {
  if (dte?.dir_print) {
    return {
      fiscal: true, dir_print: String(dte.dir_print), sist_ope: String(dte.sist_ope ?? ""), shared_printer_pos: dte.shared_printer_pos ?? null,
      totales: dte.totales ?? null, total_letras: dte.total_letras ?? null, encabezado: dte.encabezado ?? null,
      cuerpo: dte.cuerpo ?? null, pie: dte.pie ?? null, img: dte.img ?? null, qr: dte.qr ?? null, qr_farmalasa: dte.qr_farmalasa ?? null,
    };
  }
  if (!f || f.facturar == null || !f.dir_print) return null;
  return {
    facturar: f.facturar, headers: f.headers ?? null, footers: f.footers ?? null,
    dir_print: String(f.dir_print), sist_ope: String(f.sist_ope ?? ""), shared_printer_pos: f.shared_printer_pos ?? null,
  };
}

// La regla de las 6 pm (`cof_no_se_envia_mh`), la pausa por sucursal y el
// interruptor de la propia caja (`deshabilitar`): lo mismo que mira el envío de
// cada noche. Si algo no se puede leer, NO se manda (lo levanta la noche).
async function mandarAHacienda(
  admin: ClienteAdmin,
  d: { externo: string; tipo: string; branch: number; clienteErp: string; deshabilitar: boolean },
): Promise<Record<string, unknown>> {
  if (d.deshabilitar) return { enviado: false, motivo: "La caja tiene el envío apagado." };
  // Hora hábil (2026-12-10, `_shared/horaHabil.ts`): fuera de 7:00 a. m. a
  // 6:00 p. m. no se manda; un CCF sale a las 7:00 con `reenviar-ccf-10min` y el
  // ticket es el simple, sin código ni QR.
  if (!enHoraHabil()) return { enviado: false, motivo: "Fuera de hora hábil: se manda a partir de las 7:00 a. m." };
  if (d.tipo !== "COF" && d.tipo !== "CCF") return { enviado: false, motivo: `Un ${d.tipo} no va al MH.` };
  const { data: pausa, error: ePausa } = await admin.from("dte_sucursales_en_pausa").select("motivo").eq("branch_id", d.branch).maybeSingle();
  if (ePausa) return { enviado: false, motivo: "No se pudo leer la pausa de la sucursal." };
  if (pausa) return { enviado: false, motivo: `Sucursal en pausa: ${pausa.motivo}` };
  let customerId: number | null = null;
  if (/^\d+$/.test(d.clienteErp)) {
    const { data: cli, error: eCli } = await admin.from("customers").select("id").eq("erp_id", d.clienteErp).maybeSingle();
    if (eCli) return { enviado: false, motivo: "No se pudo leer el cliente." };
    customerId = cli?.id ?? null;
  }
  const ahora = new Date(Date.now() - 6 * 3600_000).toISOString();   // El Salvador, sin horario de verano
  const { data: noSe, error: eNo } = await admin.rpc("cof_no_se_envia_mh", {
    p_tipo: d.tipo, p_fecha: ahora.slice(0, 10), p_hora: ahora.slice(11, 19), p_customer_id: customerId,
  });
  if (eNo) return { enviado: false, motivo: "No se pudo leer la regla de las 6:00 p. m." };
  if (noSe === true) return { enviado: false, motivo: "Desde las 6:00 p. m. el consumidor final no se manda." };
  try {
    const cookie = await entrarAlSistema();
    const r = await enviarDteAlMH(cookie, d.externo, d.tipo, { anula: false });
    return { enviado: true, sello: r.sello, codigo_generacion: r.codigoGeneracion, fh: r.fh };
  } catch (e) {
    return { enviado: false, error: (e as Error).message, observaciones: (e as { observaciones?: string[] }).observaciones ?? [] };
  }
}

// ── Las preventas hechas EN la caja (usuario, 2026-11-18: «que también salgan
// en la cola») ─────────────────────────────────────────────────────────────
// Sólo LEE la lista de preventas de la caja (`get_referencias`); no cambia
// nada. Devuelve las que el portal no conoce: las mandadas desde el portal ya
// están en la cola con todos sus datos. Dos formas de llamar:
//   · el equipo de kiosco de caja, con su id y su ficha (`kiosco_sucursal`):
//     la sucursal es la del EQUIPO, nunca la que diga el navegador;
//   · una sesión con permiso de caja (la vista previa del portal), en su sala
//     salvo alcance de toda la red.
async function colaDeLaCaja(req: Request, body: Record<string, unknown>, responder: (b: unknown, s?: number) => Response) {
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let branch: number | null = null;
  if (body.device_id && body.device_token) {
    const { data, error } = await admin.rpc("kiosco_sucursal", { p_device_id: String(body.device_id), p_device_token: String(body.device_token) });
    if (error) return responder({ ok: false, error: "No se pudo validar el equipo." }, 503);
    if (data == null) return responder({ ok: false, error: "Equipo no válido." }, 401);
    const { data: eq, error: eEq } = await admin.from("kiosk_devices").select("tipo").eq("id", String(body.device_id)).maybeSingle();
    if (eEq) return responder({ ok: false, error: "No se pudo validar el equipo." }, 503);
    if (eq?.tipo !== "caja") return responder({ ok: false, error: "Este equipo no es de caja." }, 403);
    branch = Number(data);
  } else {
    const quien = await requireActiveEmployeeUser(req, admin);
    if (!quien) return responder({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);
    const permiso = await permisoDeModulo(admin, quien.id, "caja_vales", "can_view");
    if (permiso.roto) return responder({ ok: false, error: permiso.roto }, 503);
    if (!permiso.puede) return responder({ ok: false, error: "No tienes permiso para ver la caja." }, 403);
    branch = Number(body.sala);
    if (!Number.isInteger(branch) || branch <= 0) return responder({ ok: false, error: "No se dijo qué sucursal." }, 400);
    if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== branch) {
      return responder({ ok: false, error: "No puedes ver la caja de esa sucursal." }, 403);
    }
  }

  const { data: mapa, error: eMapa } = await admin.from("erp_sucursal_map")
    .select("erp_sucursal_id").eq("branch_id", branch).eq("es_bodega", false).maybeSingle();
  if (eMapa || !mapa) return responder({ ok: false, error: "No se sabe qué sala de la caja es esta sucursal." }, 503);

  try {
    const { username, password } = getCortesCreds();
    const http = await sesionDeCaja(username, password, Number(mapa.erp_sucursal_id));
    const lista = await listaDeLaCaja(http);
    const ids = lista.map((p) => p.id);
    let conocidas = new Set<string>();
    if (ids.length) {
      const { data: pv, error: ePv } = await admin.from("preventas").select("externo_id")
        .eq("branch_id", branch).eq("sistema", "caja").in("externo_id", ids);
      if (ePv) return responder({ ok: false, error: "No se pudo leer las preventas." }, 503);
      conocidas = new Set((pv ?? []).map((r) => String(r.externo_id)));
    }
    return responder({ ok: true, cola: lista.filter((p) => !conocidas.has(String(p.id))) });
  } catch (e) {
    return responder({ ok: false, error: (e as Error).message }, 502);
  }
}
