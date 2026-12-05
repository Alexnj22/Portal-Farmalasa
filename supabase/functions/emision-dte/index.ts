// emision-dte — la farmacia emitiendo sus propios DTE desde el portal.
//
// Paso 2 de la migración del portal a sistema único (docs/hacienda/README.md).
// Usa el mismo motor que la distribuidora (`_shared/dte/`) con el emisor de la
// farmacia (`emision_*`). Hoy sólo sirve para la certificación: está FIJA al
// ambiente de pruebas (00). Pasar a producción es cambiar `AMBIENTES_PERMITIDOS`
// a propósito, después de las 250 pruebas, y fijar `emite_desde` por sucursal.
//
// Acciones (POST JSON, con la sesión del usuario — verify_jwt ON; permiso de
// edición de Facturación):
//   { accion: "emitir", branch_id, tipo: "01"|"03"|"05"|"14", receptor,
//     renglones, condicion, pagos?, opciones?, observaciones?,
//     relacionado_id? (nota de crédito: el CCF que corrige),
//     descuento_global?, retencion_renta? (sujeto excluido),
//     prueba_certificacion? }
//       → valida, numera, firma, guarda y transmite.
//   { accion: "transmitir", documento_id }   reintenta uno sin firmar o sin enviar
//   { accion: "invalidar", documento_id, tipo, motivo?, reemplazo_id?,
//     responsable: {nombre, tipoDocumento, numDocumento},
//     solicita:    {nombre, tipoDocumento, numDocumento} }
//
// Todavía NO: el aviso de contingencia (lo exige la certificación, 5 pruebas)
// y armar el documento desde una venta del portal. En esta etapa el que llama
// trae los renglones con sus precios: sirve para las pruebas en el ambiente 00,
// nunca para producción, donde los precios saldrán de la base.
//
// ── Secretos (los de PRUEBAS mientras dure la certificación) ──────────────
//   FARM_MH_USUARIO     NIT con el que se entra a la API (sin guiones)
//   FARM_MH_CLAVE_API   contraseña de la API
//   FARM_MH_CERT        el `.crt` de Hacienda (XML), tal cual o en base64
//   FARM_MH_CERT_CLAVE  contraseña privada del certificado
// Sin certificado el documento queda «sin_firmar»; sin credenciales, «firmado»
// sin transmitir. Nada se da por emitido si Hacienda no lo selló.

import { createClient } from "npm:@supabase/supabase-js@2";
import { type ClienteAdmin, getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser } from "../_shared/security.ts";
import {
  armarCreditoFiscal, armarFactura, armarNotaCredito, armarSujetoExcluido,
  type DteArmado, type Emisor, type Pago, type Receptor, type Renglon,
} from "../_shared/dte/documentos.ts";
import { TIPO_DTE, VERSION, type Ambiente, type TipoDte } from "../_shared/dte/catalogos.ts";
import { claveCoincide, firmarDte, importarLlavePrivada, leerCertificadoMH } from "../_shared/dte/firma.ts";
import { armarInvalidacion, type Persona } from "../_shared/dte/eventos.ts";
import { codigoGeneracion as nuevoCodigo, fechaHoraSV } from "../_shared/dte/identificacion.ts";
import {
  autenticar, ErrorHacienda, invalidar, tokenVigente, transmitirConReintentos,
  type RespuestaRecepcion, type Token,
} from "../_shared/dte/hacienda.ts";

type Admin = ClienteAdmin;

/** La llave de paso a producción. Se cambia a mano, no por configuración. */
const AMBIENTES_PERMITIDOS: readonly Ambiente[] = ["00"];
const TIPOS = [TIPO_DTE.FACTURA, TIPO_DTE.CCF, TIPO_DTE.NOTA_CREDITO, TIPO_DTE.SUJETO_EXCLUIDO] as const;

const json = (req: Request, status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...getCorsHeaders(req), "Content-Type": "application/json" },
  });

class ErrorUsuario extends Error {
  constructor(msg: string, readonly status = 400) { super(msg); }
}

// ── Certificado y credenciales ──────────────────────────────────────────────

let llaveCache: Promise<CryptoKey | null> | null = null;
function llaveDeFirma(): Promise<CryptoKey | null> {
  if (!llaveCache) {
    llaveCache = (async () => {
      const crudo = Deno.env.get("FARM_MH_CERT");
      if (!crudo) return null;
      const xml = crudo.trim().startsWith("<") ? crudo : new TextDecoder().decode(
        Uint8Array.from(atob(crudo.replace(/\s+/g, "")), (c) => c.charCodeAt(0)));
      const cert = leerCertificadoMH(xml);
      const clave = Deno.env.get("FARM_MH_CERT_CLAVE") ?? "";
      if (!(await claveCoincide(cert, clave))) {
        throw new Error("FARM_MH_CERT_CLAVE no corresponde al certificado");
      }
      return importarLlavePrivada(cert.llavePrivadaPkcs8);
    })().catch((e) => { llaveCache = null; throw e; });
  }
  return llaveCache;
}

async function tokenHacienda(admin: Admin, emisorId: number, ambiente: Ambiente): Promise<Token | null> {
  const usuario = Deno.env.get("FARM_MH_USUARIO");
  const clave = Deno.env.get("FARM_MH_CLAVE_API");
  if (!usuario || !clave) return null;
  const { data, error } = await admin.from("emision_mh_token")
    .select("token, obtenido_at").eq("emisor_id", emisorId).eq("ambiente", ambiente).maybeSingle();
  if (error) throw new Error(`leer token: ${error.message}`);
  const guardado = data ? { token: data.token as string, obtenido: new Date(data.obtenido_at as string) } : null;
  if (tokenVigente(guardado)) return guardado;
  const nuevo = await autenticar(ambiente, usuario, clave);
  const { error: e2 } = await admin.from("emision_mh_token").upsert({
    emisor_id: emisorId, ambiente, token: nuevo.token, obtenido_at: nuevo.obtenido.toISOString(),
  });
  if (e2) throw new Error(`guardar token: ${e2.message}`);
  return nuevo;
}

// ── El emisor, visto desde una sucursal ─────────────────────────────────────

interface Contexto {
  emisorId: number;
  ambiente: Ambiente;
  establecimientoId: number;
  puntoVentaId: number;
  emisor: Emisor;
  codEstableMH: string | null;
  codPuntoVentaMH: string | null;
}

async function contextoDe(admin: Admin, filtro: { branchId?: number; establecimientoId?: number; puntoVentaId?: number }): Promise<Contexto> {
  let q = admin.from("emision_establecimientos")
    .select("id, codigo, cod_estable_mh, departamento, municipio, distrito, complemento, telefono, emisor:emision_emisor!inner(*), cajas:emision_puntos_venta(id, codigo, cod_punto_venta_mh, activo)");
  q = filtro.branchId != null ? q.eq("branch_id", filtro.branchId) : q.eq("id", filtro.establecimientoId!);
  const { data: est, error } = await q.maybeSingle();
  if (error) throw new Error(`leer la sucursal: ${error.message}`);
  if (!est) throw new ErrorUsuario("Esta sucursal no está configurada para emitir desde el portal.", 404);
  const e = (est as any).emisor;
  if (!e.activo) throw new ErrorUsuario("El emisor está desactivado.", 409);
  if (!AMBIENTES_PERMITIDOS.includes(e.ambiente)) {
    throw new ErrorUsuario("El portal todavía no emite en producción.", 409);
  }
  const cajas = ((est as any).cajas ?? []) as any[];
  const caja = filtro.puntoVentaId != null
    ? cajas.find((c) => c.id === filtro.puntoVentaId)
    : cajas.filter((c) => c.activo).sort((a, b) => a.codigo.localeCompare(b.codigo))[0];
  if (!caja) throw new ErrorUsuario("Esta sucursal no tiene caja para emitir desde el portal.", 409);
  return {
    emisorId: e.id,
    ambiente: e.ambiente,
    establecimientoId: est.id,
    puntoVentaId: caja.id,
    codEstableMH: est.cod_estable_mh,
    codPuntoVentaMH: caja.cod_punto_venta_mh,
    emisor: {
      nit: e.nit, nrc: e.nrc, nombre: e.nombre, codActividad: e.cod_actividad, descActividad: e.desc_actividad,
      nombreComercial: e.nombre_comercial,
      // La dirección y el teléfono son los de la sucursal que emite.
      direccion: { departamento: est.departamento, municipio: est.municipio, distrito: est.distrito, complemento: est.complemento },
      telefono: est.telefono ?? e.telefono,
      correo: e.correo,
      establecimiento: est.codigo,
      puntoVenta: caja.codigo,
      // En DTE 2.0 los asigna el contribuyente: son los mismos del número de control.
      codEstable: est.codigo,
      codPuntoVenta: caja.codigo,
    },
  };
}

// ── Emitir ──────────────────────────────────────────────────────────────────

function armar(tipo: TipoDte, c: any, base: Record<string, unknown>): DteArmado {
  switch (tipo) {
    case TIPO_DTE.FACTURA: return armarFactura(base as any);
    case TIPO_DTE.CCF: return armarCreditoFiscal(base as any);
    case TIPO_DTE.NOTA_CREDITO: return armarNotaCredito(base as any);
    case TIPO_DTE.SUJETO_EXCLUIDO:
      return armarSujetoExcluido({
        ...(base as any),
        descuentoGlobal: c.descuento_global ?? 0,
        retencionRenta: c.retencion_renta ?? 0,
      });
    default: throw new ErrorUsuario(`tipo de documento no autorizado: ${tipo}`);
  }
}

async function emitir(admin: Admin, c: any, empleadoId: string) {
  const tipo = c?.tipo as TipoDte;
  if (!TIPOS.includes(tipo as typeof TIPOS[number])) throw new ErrorUsuario("Tipo de documento no autorizado.");
  if (!Number.isInteger(c.branch_id)) throw new ErrorUsuario("Falta la sucursal.");
  if (!Array.isArray(c.renglones) || c.renglones.length === 0) throw new ErrorUsuario("El documento no tiene productos.");
  if (!Number.isInteger(c.condicion)) throw new ErrorUsuario("Falta la condición de la operación.");
  const ctx = await contextoDe(admin, { branchId: c.branch_id });

  // La nota de crédito corrige un CCF de este mismo emisor, ya sellado.
  let relacionado: any = null;
  if (tipo === TIPO_DTE.NOTA_CREDITO) {
    if (!Number.isInteger(c.relacionado_id)) throw new ErrorUsuario("La nota de crédito necesita el crédito fiscal que corrige.");
    const { data, error } = await admin.from("emision_documentos")
      .select("id, tipo, estado, codigo_generacion, fec_emi, ambiente").eq("id", c.relacionado_id).maybeSingle();
    if (error) throw new Error(`leer el documento relacionado: ${error.message}`);
    if (!data || data.tipo !== TIPO_DTE.CCF || data.estado !== "sellado" || data.ambiente !== ctx.ambiente) {
      throw new ErrorUsuario("La nota de crédito sólo corrige un crédito fiscal sellado.", 409);
    }
    relacionado = data;
  }

  const ahora = new Date();
  const codigo = nuevoCodigo();
  const renglones: Renglon[] = (c.renglones as Renglon[]).map((r) =>
    relacionado ? { ...r, numeroDocumento: relacionado.codigo_generacion } : r);
  const base: Record<string, unknown> = {
    ambiente: ctx.ambiente,
    emisor: ctx.emisor,
    renglones,
    receptor: (c.receptor ?? null) as Receptor | null,
    condicion: c.condicion,
    pagos: (c.pagos ?? []) as Pago[],
    opciones: c.opciones ?? undefined,
    observaciones: c.observaciones ?? null,
    codigoGeneracion: codigo,
    ahora,
    documentoRelacionado: relacionado
      ? [{ tipoDocumento: TIPO_DTE.CCF, numeroDocumento: relacionado.codigo_generacion, fechaEmision: relacionado.fec_emi }]
      : undefined,
  };

  // Primero se arma con un número de mentira: un documento que no se puede
  // armar no gasta un correlativo.
  try {
    armar(tipo, c, { ...base, correlativo: 1 });
  } catch (e) {
    if (e instanceof ErrorUsuario) throw e;
    throw new ErrorUsuario(`El documento no se puede armar: ${(e as Error).message}`);
  }

  const anio = Number(fechaHoraSV(ahora).fecEmi.slice(0, 4));
  const { data: n, error: eN } = await admin.rpc("emision_siguiente_correlativo", {
    p_establecimiento: ctx.establecimientoId, p_ambiente: ctx.ambiente, p_anio: anio,
  });
  if (eN) throw new Error(`numerar: ${eN.message}`);
  const doc = armar(tipo, c, { ...base, correlativo: Number(n) });

  const llave = await llaveDeFirma();
  const firmado = llave ? await firmarDte(doc.json, llave) : null;
  const { data: ins, error: eIns } = await admin.from("emision_documentos").insert({
    establecimiento_id: ctx.establecimientoId, punto_venta_id: ctx.puntoVentaId, ambiente: ctx.ambiente,
    tipo, codigo_generacion: doc.codigoGeneracion, numero_control: doc.numeroControl,
    fec_emi: doc.fecEmi, hor_emi: doc.horEmi, relacionado_id: relacionado?.id ?? null,
    total_pagar: doc.totalPagar, json: doc.json, firmado, estado: firmado ? "firmado" : "sin_firmar",
    es_prueba_certificacion: c.prueba_certificacion === true, creado_por: empleadoId,
  }).select("id").single();
  if (eIns) throw new Error(`guardar el documento: ${eIns.message}`);

  const envio = await transmitir(admin, ins.id);
  return { documento_id: ins.id, tipo, numero_control: doc.numeroControl, codigo_generacion: doc.codigoGeneracion, total: doc.totalPagar, ...envio };
}

// ── Transmitir ──────────────────────────────────────────────────────────────

async function registrarIntento(admin: Admin, documentoId: number | null, operacion: string, http: number | null, respuesta: unknown, error: string | null) {
  const { error: e } = await admin.from("emision_intentos").insert({ documento_id: documentoId, operacion, http, respuesta, error });
  if (e) console.error("emision-dte: no se pudo anotar el intento", e.message);
}

/** Minutos desde la emisión (fec_emi + hor_emi, hora de El Salvador, UTC−6). */
function minutosDesdeEmision(d: { fec_emi: string; hor_emi: string }) {
  const emitido = new Date(`${d.fec_emi}T${String(d.hor_emi).slice(0, 8)}-06:00`).getTime();
  return (Date.now() - emitido) / 60_000;
}

async function transmitir(admin: Admin, documentoId: number) {
  const { data: d, error } = await admin.from("emision_documentos")
    .select("id, establecimiento_id, ambiente, tipo, codigo_generacion, json, firmado, estado, intentos, fec_emi, hor_emi, establecimiento:emision_establecimientos!inner(emisor_id)")
    .eq("id", documentoId).single();
  if (error) throw new Error(`leer el documento: ${error.message}`);
  if (d.estado === "sellado" || d.estado === "invalidado") return { estado: d.estado };
  if (d.estado === "rechazado") throw new ErrorUsuario("Este documento fue rechazado. Emite uno nuevo.", 409);
  if (!AMBIENTES_PERMITIDOS.includes(d.ambiente as Ambiente)) throw new ErrorUsuario("El portal todavía no emite en producción.", 409);
  // Hacienda acepta la vía normal sólo ±30 min desde la emisión; pasado eso va
  // por contingencia, que todavía no está.
  if (minutosDesdeEmision(d) > 25) {
    return { estado: d.estado, aviso: "Pasaron más de 25 minutos desde la emisión. Este documento tiene que ir por contingencia." };
  }

  let firmado = d.firmado as string | null;
  if (!firmado) {
    const llave = await llaveDeFirma();
    if (!llave) return { estado: "sin_firmar", aviso: "Falta el certificado de firma. El documento quedó guardado sin firmar." };
    firmado = await firmarDte(d.json, llave);
    const { error: e } = await admin.from("emision_documentos").update({ firmado, estado: "firmado" }).eq("id", documentoId);
    if (e) throw new Error(`guardar firma: ${e.message}`);
  }

  const ambiente = d.ambiente as Ambiente;
  const emisorId = (d as any).establecimiento.emisor_id as number;
  const token = await tokenHacienda(admin, emisorId, ambiente).catch(async (e) => {
    await registrarIntento(admin, documentoId, "auth", e instanceof ErrorHacienda ? e.http : null, e?.respuesta ?? null, String(e.message));
    throw e;
  });
  if (!token) return { estado: "firmado", aviso: "Faltan las credenciales del Ministerio de Hacienda. El documento está firmado y pendiente de enviar." };

  let r: RespuestaRecepcion;
  try {
    r = await transmitirConReintentos(ambiente, token, {
      tipoDte: d.tipo as TipoDte, version: VERSION[d.tipo as TipoDte],
      codigoGeneracion: d.codigo_generacion, firmado, nitEmisor: (d.json as any).emisor.nit as string,
    });
  } catch (e) {
    if (!(e instanceof ErrorHacienda)) throw e;
    await registrarIntento(admin, documentoId, "transmitir", e.http, e.respuesta, e.message);
    const { error: eInt } = await admin.from("emision_documentos")
      .update({ intentos: d.intentos + 1, ultimo_intento_at: new Date().toISOString() }).eq("id", documentoId);
    if (eInt) throw new Error(`anotar el intento: ${eInt.message}`);
    return { estado: "firmado", aviso: `El Ministerio de Hacienda no respondió (${e.message}). Queda pendiente de enviar.` };
  }
  await registrarIntento(admin, documentoId, "transmitir", r.http, r.cruda, null);

  const sellado = r.estado === "PROCESADO" && r.selloRecibido?.length === 40;
  const cambios = {
    estado: sellado ? "sellado" : "rechazado",
    sello_recibido: sellado ? r.selloRecibido : null,
    fh_procesamiento: r.fhProcesamiento,
    codigo_msg: r.codigoMsg,
    descripcion_msg: r.descripcionMsg,
    observaciones_mh: r.observaciones,
    intentos: d.intentos + 1,
    ultimo_intento_at: new Date().toISOString(),
  };
  const { error: e3 } = await admin.from("emision_documentos").update(cambios).eq("id", documentoId);
  if (e3) throw new Error(`guardar la respuesta de Hacienda: ${e3.message}`);
  return { estado: cambios.estado, sello: cambios.sello_recibido, mensaje: r.descripcionMsg, observaciones: r.observaciones };
}

// ── Invalidar ───────────────────────────────────────────────────────────────

function persona(p: any, quien: string): Persona {
  if (!p?.nombre || !p?.tipoDocumento || !p?.numDocumento) throw new ErrorUsuario(`Faltan el nombre y el documento de ${quien}.`);
  return { nombre: String(p.nombre), tipoDocumento: String(p.tipoDocumento), numDocumento: String(p.numDocumento) };
}

async function invalidarDocumento(admin: Admin, c: any) {
  const { data: d, error } = await admin.from("emision_documentos")
    .select("id, establecimiento_id, punto_venta_id, ambiente, tipo, codigo_generacion, numero_control, fec_emi, estado, sello_recibido, json, invalidacion_json")
    .eq("id", c.documento_id).single();
  if (error) throw new Error(`leer el documento: ${error.message}`);
  if (d.estado === "invalidado") return { estado: "invalidado" };
  if (d.estado !== "sellado") throw new ErrorUsuario("Sólo se invalida un documento sellado.", 409);

  let reemplazo: string | null = null;
  if (c.reemplazo_id != null) {
    const { data: rz, error: eR } = await admin.from("emision_documentos")
      .select("codigo_generacion, estado").eq("id", c.reemplazo_id).maybeSingle();
    if (eR) throw new Error(`leer el reemplazo: ${eR.message}`);
    if (!rz || rz.estado !== "sellado") throw new ErrorUsuario("El documento que reemplaza tiene que estar sellado.", 409);
    reemplazo = rz.codigo_generacion;
  }

  const ctx = await contextoDe(admin, { establecimientoId: d.establecimiento_id, puntoVentaId: d.punto_venta_id });
  if (!ctx.codEstableMH || !ctx.codPuntoVentaMH) {
    throw new ErrorUsuario("Faltan los códigos que Hacienda asignó a esta sucursal y su caja. Sin ellos no se puede invalidar.", 409);
  }
  const rec = (d.json as any).receptor ?? (d.json as any).sujetoExcluido ?? null;
  const tipoDoc = rec?.tipoDocumento ?? (rec?.nit ? "36" : null);
  const numDoc = rec?.numDocumento ?? rec?.nit ?? null;
  const evento = armarInvalidacion({
    ambiente: ctx.ambiente,
    emisor: {
      nit: ctx.emisor.nit, nombre: ctx.emisor.nombre, telefono: ctx.emisor.telefono, correo: ctx.emisor.correo,
      codEstableMH: ctx.codEstableMH, codPuntoVentaMH: ctx.codPuntoVentaMH,
      codEstable: ctx.emisor.establecimiento, codPuntoVenta: ctx.emisor.puntoVenta,
    },
    documento: {
      tipoDte: d.tipo as TipoDte, codigoGeneracion: d.codigo_generacion, selloRecibido: d.sello_recibido,
      numeroControl: d.numero_control, fecEmi: d.fec_emi,
      receptor: rec ? { tipoDocumento: tipoDoc, numDocumento: numDoc, nombre: rec.nombre ?? null, telefono: rec.telefono ?? null, correo: rec.correo ?? null } : null,
    },
    tipo: Number(c.tipo),
    motivo: c.motivo ?? null,
    codigoGeneracionReemplazo: reemplazo,
    responsable: persona(c.responsable, "quien responde"),
    solicita: persona(c.solicita, "quien lo pide"),
  });

  const llave = await llaveDeFirma();
  if (!llave) throw new ErrorUsuario("Falta el certificado de firma.", 409);
  const firmado = await firmarDte(evento, llave);
  const token = await tokenHacienda(admin, ctx.emisorId, ctx.ambiente);
  if (!token) throw new ErrorUsuario("Faltan las credenciales del Ministerio de Hacienda.", 409);

  let r: RespuestaRecepcion;
  try {
    r = await invalidar(ctx.ambiente, token, { version: 3, firmado });
  } catch (e) {
    if (!(e instanceof ErrorHacienda)) throw e;
    await registrarIntento(admin, d.id, "invalidar", e.http, e.respuesta, e.message);
    throw new ErrorUsuario(`El Ministerio de Hacienda no respondió (${e.message}). Intenta de nuevo.`, 502);
  }
  await registrarIntento(admin, d.id, "invalidar", r.http, r.cruda, null);
  if (!(r.estado === "PROCESADO" && r.selloRecibido)) {
    return { estado: "sellado", invalidado: false, mensaje: r.descripcionMsg, observaciones: r.observaciones };
  }
  const { error: eU } = await admin.from("emision_documentos").update({
    estado: "invalidado", invalidado_at: new Date().toISOString(),
    invalidacion_json: { evento, sello: r.selloRecibido, fh_procesamiento: r.fhProcesamiento },
  }).eq("id", d.id);
  if (eU) throw new Error(`guardar la invalidación: ${eU.message}`);
  return { estado: "invalidado", invalidado: true, sello: r.selloRecibido };
}

// ── Entrada ─────────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: getCorsHeaders(req) });
  if (req.method !== "POST") return json(req, 405, { error: "método no permitido" });

  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const empleado = await requireActiveEmployeeUser(req, admin);
  if (!empleado) return json(req, 401, { error: "Sesión inválida o empleado inactivo" });

  const permiso = await permisoDeModulo(admin, empleado.id, "facturacion", "can_edit");
  if (permiso.roto) return json(req, 503, { error: permiso.roto });
  if (!permiso.puede) return json(req, 403, { error: "No tienes permiso para emitir documentos." });
  // Facturación tiene alcance: quien la tiene sólo para su sucursal emite sólo
  // por ella (o por la que cubre ahora).
  const emp = permiso.emp as { branch_id?: number } | null;
  const puedeObrarPor = async (branch: number) => {
    if (permiso.alcanceTodo) return true;
    if (emp?.branch_id === branch) return true;
    if (emp?.branch_id == null) return false;
    const { data: cubiertas, error } = await admin.rpc("salas_que_cubre_ahora", { p_branch_id: emp.branch_id });
    if (error) throw error;
    return Array.isArray(cubiertas) && cubiertas.includes(branch);
  };
  const sucursalDelDocumento = async (id: number) => {
    const { data, error } = await admin.from("emision_documentos")
      .select("establecimiento:emision_establecimientos!inner(branch_id)").eq("id", id).maybeSingle();
    if (error) throw new Error(`leer el documento: ${error.message}`);
    if (!data) throw new ErrorUsuario("El documento no existe.", 404);
    return (data as any).establecimiento.branch_id as number;
  };
  const sinPermisoDeSucursal = () => json(req, 403, { error: "No puedes emitir por otra sucursal." });

  let cuerpo: any;
  try { cuerpo = await req.json(); } catch { return json(req, 400, { error: "cuerpo inválido" }); }

  try {
    if (cuerpo?.accion === "emitir") {
      if (!Number.isInteger(cuerpo.branch_id)) throw new ErrorUsuario("Falta la sucursal.");
      if (!(await puedeObrarPor(cuerpo.branch_id))) return sinPermisoDeSucursal();
      return json(req, 200, await emitir(admin, cuerpo, empleado.id));
    }
    if (Number.isInteger(cuerpo?.documento_id) && !(await puedeObrarPor(await sucursalDelDocumento(cuerpo.documento_id)))) {
      return sinPermisoDeSucursal();
    }
    if (cuerpo?.accion === "transmitir" && Number.isInteger(cuerpo.documento_id)) {
      return json(req, 200, { documento_id: cuerpo.documento_id, ...(await transmitir(admin, cuerpo.documento_id)) });
    }
    if (cuerpo?.accion === "invalidar" && Number.isInteger(cuerpo.documento_id)) {
      return json(req, 200, { documento_id: cuerpo.documento_id, ...(await invalidarDocumento(admin, cuerpo)) });
    }
    return json(req, 400, { error: "acción desconocida" });
  } catch (e) {
    if (e instanceof ErrorUsuario) return json(req, e.status, { error: e.message });
    console.error("emision-dte", e);
    return json(req, 500, { error: (e as Error).message });
  }
});
