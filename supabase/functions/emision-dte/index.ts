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
//     responsable?: {nombre, tipoDocumento, numDocumento},  (sin él, quien llama)
//     solicita?:    {nombre, tipoDocumento, numDocumento} } (sin él, el responsable)
//   { accion: "emitir", ..., contingencia: { tipo, motivo? } }
//       → el documento nace en contingencia (modelo diferido): se guarda
//         firmado y sale con el próximo aviso.
//   { accion: "enviar_contingencia", branch_id }
//       → el aviso de contingencia (evento v4) de esa sucursal, uno por tipo
//         de contingencia y hasta 1000 documentos; con el aviso RECIBIDO,
//         transmite cada documento.
//
//   { accion: "reintentar_pendientes", branch_id }
//       → reintenta por la vía normal los documentos de la sucursal que no
//         salieron y, si quedaron en contingencia, manda el aviso.
//
// ── Cuándo un documento pasa a contingencia (decisión del usuario, 2026-12-07) ──
// El Manual Funcional v2.0 manda aplicar primero la política de reintentos y
// SÓLO si con ella no se logra la transmisión, operar en contingencia. Por eso:
// un envío que falla deja el documento pendiente y se reintenta por la vía
// normal; recién cuando `INTENTOS_ANTES_DE_CONTINGENCIA` envíos seguidos no
// obtienen respuesta de Hacienda, el documento se re-arma en modelo diferido
// (misma hora, número y código), se re-firma y sale con el aviso. Antes de
// re-armarlo se le PREGUNTA a Hacienda, porque una respuesta perdida puede
// esconder uno que sí entró. Ya no hay un límite de minutos: el de 25 venía
// de la distribuidora y no aparece en el manual.
//
// Todavía NO: armar el documento desde una venta del portal. En esta etapa el que llama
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
  armarCreditoFiscal, armarFactura, armarNotaCredito, armarSujetoExcluido, totalAPagar,
  type DteArmado, type Emisor, type Pago, type Receptor, type Renglon,
} from "../_shared/dte/documentos.ts";
import { CONDICION, CONTINGENCIA, DOC_IDENTIFICACION, FORMA_PAGO, MODELO, OPERACION, TIPO_DTE, VERSION, type Ambiente, type TipoDte } from "../_shared/dte/catalogos.ts";
import { claveCoincide, firmarDte, importarLlavePrivada, leerCertificadoMH } from "../_shared/dte/firma.ts";
import { armarContingencia, armarInvalidacion, type Persona } from "../_shared/dte/eventos.ts";
import { codigoGeneracion as nuevoCodigo, fechaHoraSV } from "../_shared/dte/identificacion.ts";
import {
  autenticar, consultar, ErrorHacienda, invalidar, reportarContingencia, tokenVigente, transmitirConReintentos,
  type RespuestaRecepcion, type Token,
} from "../_shared/dte/hacienda.ts";
import { conReporte } from "../_shared/errores.ts";

type Admin = ClienteAdmin;

/** La llave de paso a producción. Se cambia a mano, no por configuración. */
const AMBIENTES_PERMITIDOS: readonly Ambiente[] = ["00"];
/** Envíos seguidos sin respuesta de Hacienda antes de operar en contingencia.
 *  Cada envío ya hace la política de reintentos completa (manda, consulta y
 *  reenvía hasta 2 veces), así que son hasta 9 intentos. */
const INTENTOS_ANTES_DE_CONTINGENCIA = 3;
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
  tipoEstablecimiento: string;
}

async function contextoDe(admin: Admin, filtro: { branchId?: number; establecimientoId?: number; puntoVentaId?: number }): Promise<Contexto> {
  let q = admin.from("emision_establecimientos")
    .select("id, codigo, cod_estable_mh, tipo_establecimiento, departamento, municipio, distrito, complemento, telefono, emisor:emision_emisor!inner(*), cajas:emision_puntos_venta(id, codigo, cod_punto_venta_mh, activo)");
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
    tipoEstablecimiento: est.tipo_establecimiento,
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

  const contingencia = c.contingencia
    ? { tipo: Number(c.contingencia.tipo), motivo: c.contingencia.motivo ?? null }
    : null;
  if (contingencia && !Object.values(CONTINGENCIA).includes(contingencia.tipo as 1)) {
    throw new ErrorUsuario("Tipo de contingencia inválido.");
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
    // Sin pagos, factura y crédito fiscal de contado se cobran en efectivo por
    // el total; el sujeto excluido va sin detalle de pagos.
    pagos: (c.pagos ?? (
      (tipo === TIPO_DTE.FACTURA || tipo === TIPO_DTE.CCF) && c.condicion === CONDICION.CONTADO
        ? [{ codigo: FORMA_PAGO.EFECTIVO, monto: totalAPagar(tipo, c.renglones as Renglon[], c.opciones) }]
        : tipo === TIPO_DTE.SUJETO_EXCLUIDO ? null : []
    )) as Pago[],
    opciones: c.opciones ?? undefined,
    observaciones: c.observaciones ?? null,
    codigoGeneracion: codigo,
    ahora,
    contingencia,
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
    total_pagar: doc.totalPagar, json: doc.json, firmado,
    estado: !firmado ? "sin_firmar" : contingencia ? "contingencia" : "firmado",
    es_prueba_certificacion: c.prueba_certificacion === true, creado_por: empleadoId,
  }).select("id").single();
  if (eIns) throw new Error(`guardar el documento: ${eIns.message}`);

  const envio = contingencia && firmado
    ? { estado: "contingencia", aviso: "Emitido en contingencia. Sale con el próximo aviso de contingencia." }
    : await transmitir(admin, ins.id);
  return { documento_id: ins.id, tipo, numero_control: doc.numeroControl, codigo_generacion: doc.codigoGeneracion, total: doc.totalPagar, ...envio };
}

// ── Transmitir ──────────────────────────────────────────────────────────────

async function registrarIntento(admin: Admin, documentoId: number | null, operacion: string, http: number | null, respuesta: unknown, error: string | null) {
  const { error: e } = await admin.from("emision_intentos").insert({ documento_id: documentoId, operacion, http, respuesta, error });
  if (e) console.error("emision-dte: no se pudo anotar el intento", e.message);
}

async function transmitir(admin: Admin, documentoId: number) {
  const { data: d, error } = await admin.from("emision_documentos")
    .select("id, establecimiento_id, ambiente, tipo, codigo_generacion, json, firmado, estado, intentos, fec_emi, hor_emi, contingencia_id, establecimiento:emision_establecimientos!inner(emisor_id)")
    .eq("id", documentoId).single();
  if (error) throw new Error(`leer el documento: ${error.message}`);
  if (d.estado === "sellado" || d.estado === "invalidado") return { estado: d.estado };
  if (d.estado === "rechazado") throw new ErrorUsuario("Este documento fue rechazado. Emite uno nuevo.", 409);
  if (!AMBIENTES_PERMITIDOS.includes(d.ambiente as Ambiente)) throw new ErrorUsuario("El portal todavía no emite en producción.", 409);
  const emisorId = (d as any).establecimiento.emisor_id as number;
  if (d.estado === "contingencia" && !d.contingencia_id) {
    return { estado: "contingencia", aviso: "Emitido en contingencia. Sale con el próximo aviso de contingencia." };
  }
  // Uno que nació en contingencia y quedó sin firmar: sólo le falta la firma.
  const nacioEnContingencia = (d.json as any)?.identificacion?.tipoOperacion === OPERACION.CONTINGENCIA;
  if (d.estado !== "contingencia" && nacioEnContingencia) {
    return await pasarAContingencia(admin, d, emisorId, Number((d.json as any).identificacion.tipoContingencia));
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
    if (d.estado === "contingencia") {
      return { estado: "contingencia", aviso: `El Ministerio de Hacienda no respondió (${e.message}). Se reintenta después.` };
    }
    // Hacienda sin respuesta en varios envíos seguidos: se opera en contingencia.
    const sinRespuesta = e.sinRespuesta || (e.http ?? 0) >= 500;
    if (sinRespuesta && d.intentos + 1 >= INTENTOS_ANTES_DE_CONTINGENCIA) {
      return await pasarAContingencia(admin, { ...d, intentos: d.intentos + 1, firmado }, emisorId, CONTINGENCIA.MH_NO_DISPONIBLE, true);
    }
    return { estado: "firmado", aviso: `El Ministerio de Hacienda no respondió (${e.message}). Se reintenta en unos minutos.` };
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

// ── Contingencia ────────────────────────────────────────────────────────────

/**
 * Re-arma un documento que Hacienda NO tiene en modelo diferido, con la misma
 * hora, número y código, y lo re-firma. Si ya se intentó mandar, antes se le
 * pregunta a Hacienda: si lo tiene, queda sellado.
 */
async function pasarAContingencia(admin: Admin, d: any, emisorId: number, tipo: number, yaConsultado = false) {
  const ambiente = d.ambiente as Ambiente;
  if (d.intentos > 0 && !yaConsultado) {
    const token = await tokenHacienda(admin, emisorId, ambiente).catch(() => null);
    if (token) {
      try {
        const ya = await consultar(ambiente, token, {
          tipoDte: d.tipo as TipoDte, codigoGeneracion: d.codigo_generacion, nitEmisor: (d.json as any).emisor.nit,
        });
        if (ya?.selloRecibido?.length === 40) {
          const { error } = await admin.from("emision_documentos")
            .update({ estado: "sellado", sello_recibido: ya.selloRecibido, fh_procesamiento: ya.fhProcesamiento }).eq("id", d.id);
          if (error) throw new Error(`guardar sello: ${error.message}`);
          return { estado: "sellado", sello: ya.selloRecibido, aviso: "El Ministerio de Hacienda sí lo tenía. Quedó sellado." };
        }
      } catch (e) {
        if (!(e instanceof ErrorHacienda)) throw e;
      }
    }
  }
  const json = structuredClone(d.json) as any;
  if (json.identificacion.tipoOperacion !== OPERACION.CONTINGENCIA) {
    json.identificacion.tipoModelo = MODELO.DIFERIDO;
    json.identificacion.tipoOperacion = OPERACION.CONTINGENCIA;
    json.identificacion.tipoContingencia = tipo;
    json.identificacion.motivoContin = null;
  }
  const llave = await llaveDeFirma();
  const firmado = llave ? await firmarDte(json, llave) : null;
  const { error } = await admin.from("emision_documentos").update({
    json, firmado, estado: firmado ? "contingencia" : "sin_firmar", contingencia_id: null,
  }).eq("id", d.id).in("estado", ["sin_firmar", "firmado"]);
  if (error) throw new Error(`pasar a contingencia: ${error.message}`);
  if (!firmado) return { estado: "sin_firmar", aviso: "Falta el certificado de firma. El documento quedó guardado sin firmar." };
  return { estado: "contingencia", aviso: "El Ministerio de Hacienda no lo recibió a tiempo. Quedó en contingencia y sale con el próximo aviso." };
}

/**
 * El aviso de contingencia de UNA sucursal: un evento por tipo, hasta 1000
 * documentos cada uno, firmado y reportado; con el aviso RECIBIDO cada
 * documento se transmite. También reintenta los de un aviso ya recibido.
 */
async function enviarContingencia(admin: Admin, branchId: number, empleadoId: string) {
  const ctx = await contextoDe(admin, { branchId });
  if (!ctx.codEstableMH || !ctx.codPuntoVentaMH) {
    throw new ErrorUsuario("Faltan los códigos que Hacienda asignó a esta sucursal y su caja. Sin ellos no se puede avisar la contingencia.", 409);
  }
  const { data: emp, error: eEmp } = await admin.from("employees").select("name, dui").eq("id", empleadoId).single();
  if (eEmp) throw new Error(`leer tu ficha: ${eEmp.message}`);
  if (!emp?.dui) throw new ErrorUsuario("A tus datos les falta el DUI. El Ministerio de Hacienda lo pide a quien reporta la contingencia.");
  const llave = await llaveDeFirma();
  if (!llave) throw new ErrorUsuario("Falta el certificado de firma.", 409);
  const token = await tokenHacienda(admin, ctx.emisorId, ctx.ambiente);
  if (!token) throw new ErrorUsuario("Faltan las credenciales del Ministerio de Hacienda.", 409);

  const { data: docs, error: eD } = await admin.from("emision_documentos")
    .select("id, tipo, codigo_generacion, fec_emi, hor_emi, json")
    .eq("establecimiento_id", ctx.establecimientoId).eq("ambiente", ctx.ambiente)
    .eq("estado", "contingencia").is("contingencia_id", null).order("id")
    // Tandas bajo el techo de 1000 de PostgREST: si hay más, la próxima llamada sigue.
    .limit(999);
  if (eD) throw new Error(`leer documentos: ${eD.message}`);
  const porTipo = new Map<number, any[]>();
  for (const d of docs ?? []) {
    const t = Number((d.json as any).identificacion.tipoContingencia) || CONTINGENCIA.MH_NO_DISPONIBLE;
    if (!porTipo.has(t)) porTipo.set(t, []);
    porTipo.get(t)!.push(d);
  }
  const responsable = { nombre: emp.name, tipoDocumento: DOC_IDENTIFICACION.DUI, numDocumento: emp.dui };
  const avisos: { tipo: number; documentos: number; estado: string; mensaje?: string | null }[] = [];
  for (const [tipo, tanda] of porTipo) {
    const fechas = tanda.map((d: any) => new Date(`${d.fec_emi}T${String(d.hor_emi).slice(0, 8)}-06:00`).getTime());
    const desde = new Date(Math.min(...fechas));
    const hasta = new Date();
    let evento;
    try {
      evento = armarContingencia({
        ambiente: ctx.ambiente,
        emisor: {
          nit: ctx.emisor.nit, nombre: ctx.emisor.nombre, telefono: ctx.emisor.telefono, correo: ctx.emisor.correo,
          codEstableMH: ctx.codEstableMH, codPuntoVentaMH: ctx.codPuntoVentaMH, tipoEstablecimiento: ctx.tipoEstablecimiento,
        },
        responsable,
        documentos: tanda.map((d: any) => ({ tipoDte: d.tipo as TipoDte, codigoGeneracion: String(d.codigo_generacion).toUpperCase() })),
        desde, hasta, tipo,
      });
    } catch (err) {
      throw new ErrorUsuario((err as Error).message);
    }
    const firmado = await firmarDte(evento, llave);
    let r;
    try {
      r = await reportarContingencia(ctx.ambiente, token, { nit: ctx.emisor.nit.replace(/\D/g, ""), firmado });
    } catch (e) {
      if (!(e instanceof ErrorHacienda)) throw e;
      await registrarIntento(admin, null, "contingencia", e.http, e.respuesta, e.message);
      throw new ErrorUsuario(`El Ministerio de Hacienda no respondió al aviso (${e.message}). Intenta de nuevo.`, 502);
    }
    await registrarIntento(admin, null, "contingencia", r.http, r.cruda, null);
    const recibido = String(r.estado ?? "").toUpperCase().includes("RECIBIDO");
    const { data: ins, error: eI } = await admin.from("emision_contingencias").insert({
      establecimiento_id: ctx.establecimientoId, ambiente: ctx.ambiente,
      codigo_generacion: evento.identificacion.codigoGeneracion, tipo,
      desde: desde.toISOString(), hasta: hasta.toISOString(), json: evento, firmado,
      estado: recibido ? "recibido" : "rechazado", sello: r.sello, respuesta: r.cruda, creado_por: empleadoId,
    }).select("id").single();
    if (eI) throw new Error(`guardar el aviso: ${eI.message}`);
    if (recibido) {
      const { error: eU } = await admin.from("emision_documentos").update({ contingencia_id: ins.id }).in("id", tanda.map((d: any) => d.id));
      if (eU) throw new Error(`atar documentos al aviso: ${eU.message}`);
    }
    avisos.push({ tipo, documentos: tanda.length, estado: recibido ? "recibido" : "rechazado",
      mensaje: recibido ? null : [r.mensaje, ...(r.observaciones ?? [])].filter(Boolean).join(" ") });
  }

  // Con el aviso recibido, cada documento se transmite.
  const { data: listos, error: eL } = await admin.from("emision_documentos")
    .select("id, aviso:emision_contingencias!inner(estado)")
    .eq("establecimiento_id", ctx.establecimientoId).eq("estado", "contingencia")
    .eq("aviso.estado", "recibido").limit(999);
  if (eL) throw new Error(`leer documentos con aviso: ${eL.message}`);
  const resultado = { sellados: 0, rechazados: 0, pendientes: 0 };
  for (const d of listos ?? []) {
    const r = await transmitir(admin, (d as any).id);
    if (r.estado === "sellado") resultado.sellados += 1;
    else if (r.estado === "rechazado") resultado.rechazados += 1;
    else resultado.pendientes += 1;
  }
  return { avisos, ...resultado };
}

/**
 * Lo que una sucursal tiene sin terminar: reintenta por la vía normal los que
 * no salieron (en orden, el más viejo primero) y, si hay documentos en
 * contingencia sin aviso, manda el aviso. Es lo que hará un cron cuando el
 * portal venda en producción; hoy se llama a mano.
 */
async function reintentarPendientes(admin: Admin, branchId: number, empleadoId: string) {
  const ctx = await contextoDe(admin, { branchId });
  const { data: pend, error } = await admin.from("emision_documentos")
    .select("id").eq("establecimiento_id", ctx.establecimientoId).eq("ambiente", ctx.ambiente)
    .in("estado", ["sin_firmar", "firmado"]).order("id").limit(200);
  if (error) throw new Error(`leer pendientes: ${error.message}`);
  const reintentos = { sellados: 0, rechazados: 0, pendientes: 0, contingencia: 0 };
  for (const p of pend ?? []) {
    const r = await transmitir(admin, p.id);
    if (r.estado === "sellado") reintentos.sellados += 1;
    else if (r.estado === "rechazado") reintentos.rechazados += 1;
    else if (r.estado === "contingencia") reintentos.contingencia += 1;
    else reintentos.pendientes += 1;
    // Hacienda sigue sin responder: no tiene caso seguir golpeando.
    if (r.estado === "firmado" || r.estado === "contingencia") break;
  }
  const { count, error: eC } = await admin.from("emision_documentos")
    .select("id", { count: "exact", head: true })
    .eq("establecimiento_id", ctx.establecimientoId).eq("estado", "contingencia").is("contingencia_id", null);
  if (eC) throw new Error(`contar contingencia: ${eC.message}`);
  if (!count || reintentos.pendientes > 0) return { reintentos, aviso: null };
  // Hay documentos en contingencia y Hacienda volvió (o nadie lo ha probado):
  // el aviso se intenta; si Hacienda sigue caída, queda para la próxima vuelta.
  try {
    return { reintentos, aviso: await enviarContingencia(admin, branchId, empleadoId) };
  } catch (e) {
    if (e instanceof ErrorUsuario) return { reintentos, aviso: { error: e.message } };
    throw e;
  }
}

// ── Invalidar ───────────────────────────────────────────────────────────────

function persona(p: any, quien: string): Persona {
  if (!p?.nombre || !p?.tipoDocumento || !p?.numDocumento) throw new ErrorUsuario(`Faltan el nombre y el documento de ${quien}.`);
  return { nombre: String(p.nombre), tipoDocumento: String(p.tipoDocumento), numDocumento: String(p.numDocumento) };
}

async function invalidarDocumento(admin: Admin, c: any, empleadoId: string) {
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
  // Sin decir quién responde, responde quien invalida, con su ficha.
  let quienResponde: Persona;
  if (c.responsable) {
    quienResponde = persona(c.responsable, "quien responde");
  } else {
    const { data: emp, error: eEmp } = await admin.from("employees").select("name, dui").eq("id", empleadoId).single();
    if (eEmp) throw new Error(`leer tu ficha: ${eEmp.message}`);
    if (!emp?.dui) throw new ErrorUsuario("A tus datos les falta el DUI. El Ministerio de Hacienda lo pide a quien invalida.");
    quienResponde = { nombre: emp.name, tipoDocumento: DOC_IDENTIFICACION.DUI, numDocumento: emp.dui };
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
    responsable: quienResponde,
    solicita: c.solicita ? persona(c.solicita, "quien lo pide") : quienResponde,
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

Deno.serve(conReporte("emision-dte", async (req) => {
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
    if (cuerpo?.accion === "reintentar_pendientes") {
      if (!Number.isInteger(cuerpo.branch_id)) throw new ErrorUsuario("Falta la sucursal.");
      if (!(await puedeObrarPor(cuerpo.branch_id))) return sinPermisoDeSucursal();
      return json(req, 200, await reintentarPendientes(admin, cuerpo.branch_id, empleado.id));
    }
    if (cuerpo?.accion === "enviar_contingencia") {
      if (!Number.isInteger(cuerpo.branch_id)) throw new ErrorUsuario("Falta la sucursal.");
      if (!(await puedeObrarPor(cuerpo.branch_id))) return sinPermisoDeSucursal();
      return json(req, 200, await enviarContingencia(admin, cuerpo.branch_id, empleado.id));
    }
    if (Number.isInteger(cuerpo?.documento_id) && !(await puedeObrarPor(await sucursalDelDocumento(cuerpo.documento_id)))) {
      return sinPermisoDeSucursal();
    }
    if (cuerpo?.accion === "transmitir" && Number.isInteger(cuerpo.documento_id)) {
      return json(req, 200, { documento_id: cuerpo.documento_id, ...(await transmitir(admin, cuerpo.documento_id)) });
    }
    if (cuerpo?.accion === "invalidar" && Number.isInteger(cuerpo.documento_id)) {
      return json(req, 200, { documento_id: cuerpo.documento_id, ...(await invalidarDocumento(admin, cuerpo, empleado.id)) });
    }
    return json(req, 400, { error: "acción desconocida" });
  } catch (e) {
    if (e instanceof ErrorUsuario) return json(req, e.status, { error: e.message });
    console.error("emision-dte", e);
    return json(req, 500, { error: (e as Error).message });
  }
}));
