import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser } from "../_shared/security.ts";
import { extractProveedorFromDte } from "../_shared/proveedorFromDte.ts";
import { extractRelatedDocRef, resolveRelatedDocId } from "../_shared/dteRelatedDoc.ts";
import { selloValido } from "../_shared/selloDeCompra.ts";
import { esReceptorPropio } from "../_shared/receptorDeCompra.ts";
import { BUCKET_COMPRAS, extractItemsText, extractTotalIva, urlDeCompra } from "../_shared/dteCompraCampos.ts";

// ════════════════════════════════════════════════════════════════════════════
// Trae una compra del Ministerio de Hacienda por su código de generación
// (2026-12-09).
//
// Pedido del usuario: «subir pdf de compras para cargar. no tienen json» — y
// después: «solo leer el número de dte y acceder a admin.factura.gob.sv,
// iniciar sesión y consultarla en consultaDteRecibidos».
//
// ── Por qué así y no leyendo el PDF ─────────────────────────────────────────
// Del PDF sólo se toma el código de generación (lo lee el navegador). El
// documento lo da Hacienda, y es el OFICIAL: el mismo JSON que el proveedor
// transmitió, con su sello y su firma. Leer los renglones del PDF con un
// modelo sería adivinar lo que Hacienda ya tiene escrito.
//
// ── Cómo habla con el portal de Hacienda ───────────────────────────────────
// Copiado de lo que hace el navegador en admin.factura.gob.sv (capturado el
// 2026-12-09 en la consola de red, y el cuerpo de la consulta leído del código
// público de la página — `consultaDteEmitidos` arma `{codigoGeneracion,
// nitEmision, duiEmision, tipoRpt}` y Recibidos manda lo mismo con «R»):
//   1. GET  /test/portal/handshake            → cookie PORTAL_GUEST_TOKEN
//   2. POST /prod/seguridad/auth/portal       form: grant_type, user (DUI), pwd
//                                             → body.token «Bearer …», body.user = NIT
//   3. POST /prod/consulta/query/listaByFilter JSON con tipoRpt «R»
//                                             → body[0].documento + selloRecibido + estado
// Probado contra producción con el CCF 3CD36507… de VIJOSA: VALIDADO, sello y
// sus 15 productos.
//
// ── La sesión se GUARDA (`compras_mh_sesion`) ──────────────────────────────
// El usuario lo pidió así para no generar tráfico raro: el token vive ~24 h y
// se reutiliza hasta 10 min antes de vencer. Se inicia sesión de nuevo sólo
// si venció o si Hacienda contesta 401/403 (una vez; si vuelve a fallar, se
// para). Una consulta por documento, sólo cuando alguien la pide: nunca un
// barrido automático. El navegador manda los PDF de a uno.
//
// ── Qué escribe ─────────────────────────────────────────────────────────────
// Lo mismo que el correo (`sync-purchase-emails`) para un JSON nuevo: el JSON
// en el bucket, la fila en `purchase_dte_documents`, el proveedor, el PDF
// huérfano de Revisión si lo había, y el enlace de una nota de crédito. Desde
// ahí la compra aparece en Cargar compra como cualquier otra.
// El `.orig.json` guarda la respuesta ENTERA de Hacienda (con `firma` y
// `selloRecibido`): es el documento firmado, el respaldo de conservación.
// ════════════════════════════════════════════════════════════════════════════

const MH = "https://admin.factura.gob.sv";
// El mismo navegador que usa la persona: que la consulta no se vea distinta
// de la que ella hace a mano.
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15";
const PLAZO_MS = 20_000;
const MARGEN_VENCE_MS = 10 * 60_000;
const MAX_PDF_BYTES = 10 * 1024 * 1024; // el file_size_limit del bucket

const UUID_RE = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;

/** Acepta el código con o sin guiones, en cualquier caja. */
export function normalizarCodigo(v: unknown): string | null {
  const hex = String(v ?? "").toUpperCase().replace(/[^0-9A-F]/g, "");
  if (hex.length !== 32) return null;
  const c = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return UUID_RE.test(c) ? c : null;
}

type Sesion = { usuario: string; nit: string; token: string; cookie: string | null };

class ErrorHacienda extends Error {
  constructor(msg: string, public http = 0) { super(msg); }
}

const cabeceras = (extra: Record<string, string> = {}) => ({
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "es-US,es-419;q=0.9,es;q=0.8",
  "Origin": MH,
  "User-Agent": UA,
  ...extra,
});

function cookieDe(res: Response): string | null {
  const sc = res.headers.get("set-cookie") ?? "";
  const m = sc.match(/PORTAL_GUEST_TOKEN=[^;]+/);
  return m ? m[0] : null;
}

function venceDelToken(token: string): Date {
  try {
    const p = JSON.parse(atob(token.replace(/^Bearer /, "").split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    if (typeof p?.exp === "number") return new Date(p.exp * 1000);
  } catch { /* sin exp legible: se asume la vida de un día */ }
  return new Date(Date.now() + 23 * 3600_000);
}

async function iniciarSesion(admin: any): Promise<Sesion> {
  const usuario = Deno.env.get("MH_PORTAL_USUARIO")?.trim();
  const clave = Deno.env.get("MH_PORTAL_CLAVE");
  if (!usuario || !clave) throw new ErrorHacienda("Falta configurar la cuenta del Ministerio de Hacienda.");

  const hs = await fetch(`${MH}/test/portal/handshake`, {
    headers: cabeceras({ Referer: `${MH}/login` }), signal: AbortSignal.timeout(PLAZO_MS),
  });
  await hs.body?.cancel();
  let cookie = cookieDe(hs);

  const res = await fetch(`${MH}/prod/seguridad/auth/portal`, {
    method: "POST",
    headers: cabeceras({
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: `${MH}/login`,
      ...(cookie ? { Cookie: cookie } : {}),
    }),
    body: new URLSearchParams({ grant_type: "password", user: usuario, pwd: clave }).toString(),
    signal: AbortSignal.timeout(PLAZO_MS),
  });
  const cuerpo = await res.json().catch(() => null);
  const token = cuerpo?.body?.token;
  const nit = cuerpo?.body?.user;
  if (!res.ok || cuerpo?.status !== "OK" || typeof token !== "string" || typeof nit !== "string") {
    throw new ErrorHacienda(`El Ministerio de Hacienda no aceptó el inicio de sesión (HTTP ${res.status}).`, res.status);
  }
  cookie = cookieDe(res) ?? cookie;
  const s: Sesion = { usuario, nit, token: token.startsWith("Bearer ") ? token : `Bearer ${token}`, cookie };
  const { error } = await admin.from("compras_mh_sesion").upsert({
    id: 1, usuario, nit, token: s.token, cookie, vence_at: venceDelToken(s.token).toISOString(),
    obtenido_at: new Date().toISOString(),
  });
  if (error) throw new Error(`guardar la sesión: ${error.message}`);
  return s;
}

async function sesionGuardada(admin: any): Promise<Sesion | null> {
  const usuario = Deno.env.get("MH_PORTAL_USUARIO")?.trim();
  const { data, error } = await admin.from("compras_mh_sesion")
    .select("usuario, nit, token, cookie, vence_at").eq("id", 1).maybeSingle();
  if (error) throw new Error(`leer la sesión: ${error.message}`);
  if (!data || data.usuario !== usuario) return null;
  if (new Date(data.vence_at).getTime() - Date.now() < MARGEN_VENCE_MS) return null;
  return { usuario: data.usuario, nit: data.nit, token: data.token, cookie: data.cookie };
}

async function consultar(s: Sesion, codigo: string): Promise<any[]> {
  const res = await fetch(`${MH}/prod/consulta/query/listaByFilter`, {
    method: "POST",
    headers: cabeceras({
      "Content-Type": "application/json",
      Authorization: s.token,
      Referer: `${MH}/consultaDteRecibidos`,
      ...(s.cookie ? { Cookie: s.cookie } : {}),
    }),
    body: JSON.stringify({ codigoGeneracion: codigo, nitEmision: s.nit, duiEmision: s.usuario, tipoRpt: "R" }),
    signal: AbortSignal.timeout(PLAZO_MS),
  });
  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel();
    throw new ErrorHacienda("sesión rechazada", res.status);
  }
  const cuerpo = await res.json().catch(() => null);
  if (!res.ok || cuerpo?.status !== "OK") {
    throw new ErrorHacienda(`El Ministerio de Hacienda no respondió la consulta (HTTP ${res.status}).`, res.status);
  }
  return Array.isArray(cuerpo.body) ? cuerpo.body : [];
}

/** Una consulta, con UN reintento de sesión si Hacienda la rechaza. */
async function consultarConSesion(admin: any, codigo: string): Promise<{ filas: any[]; nit: string; usuario: string }> {
  let s = await sesionGuardada(admin) ?? await iniciarSesion(admin);
  try {
    return { filas: await consultar(s, codigo), nit: s.nit, usuario: s.usuario };
  } catch (e) {
    if (!(e instanceof ErrorHacienda) || (e.http !== 401 && e.http !== 403)) throw e;
    s = await iniciarSesion(admin);
    try {
      return { filas: await consultar(s, codigo), nit: s.nit, usuario: s.usuario };
    } catch (e2) {
      if (e2 instanceof ErrorHacienda && (e2.http === 401 || e2.http === 403)) {
        throw new ErrorHacienda("El Ministerio de Hacienda rechazó la consulta. Avísale a Soporte.", e2.http);
      }
      throw e2;
    }
  }
}

function base64ABytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/^data:[^,]*,/, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const yaExiste = (e: any) => String(e?.message ?? "").toLowerCase().includes("already exists");

async function subir(admin: any, path: string, bytes: Uint8Array, tipo: string) {
  const { error } = await admin.storage.from(BUCKET_COMPRAS).upload(path, bytes, { contentType: tipo, upsert: false });
  if (error && !yaExiste(error)) throw new Error(`guardar ${path}: ${error.message}`);
}

/** «2026-12-09 15:05:49» es hora de El Salvador. */
function horaSv(v: unknown): string | null {
  const m = String(v ?? "").match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/);
  return m ? `${m[1]}T${m[2]}-06:00` : null;
}

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const quien = await requireActiveEmployeeUser(req, admin);
  if (!quien) return json({ error: "UNAUTHORIZED" }, 401);
  // El mismo permiso que cargar la compra: traerla es el primer paso de eso.
  const permiso = await permisoDeModulo(admin, quien.id, "cargar_compra", "can_edit");
  if (permiso.roto) return json({ error: permiso.roto }, 500);
  if (!permiso.puede) return json({ error: "No tienes permiso para cargar compras." }, 403);

  try {
    const entrada = await req.json().catch(() => ({}));
    const codigo = normalizarCodigo(entrada?.codigo);
    if (!codigo) return json({ error: "Ese no es un código de generación válido." }, 400);
    const pdf = typeof entrada?.pdf === "string" && entrada.pdf ? base64ABytes(entrada.pdf) : null;
    if (pdf && pdf.length > MAX_PDF_BYTES) return json({ error: "El PDF pesa más de 10 MB." }, 400);

    // ¿Ya está? Un código de generación es único: no se consulta de nuevo.
    const { data: previo, error: ePrevio } = await admin.from("purchase_dte_documents")
      .select("id, json_path, pdf_path, fecha_emision, emisor_nombre, monto_total")
      .ilike("codigo_generacion", codigo).maybeSingle();
    if (ePrevio) throw new Error(`buscar el documento: ${ePrevio.message}`);
    if (previo?.json_path) {
      if (pdf && !previo.pdf_path) {
        const [y, m] = String(previo.fecha_emision ?? "").split("-");
        const path = `${y || "sin-fecha"}/${m || "00"}/${codigo}.pdf`;
        await subir(admin, path, pdf, "application/pdf");
        const { error } = await admin.from("purchase_dte_documents")
          .update({ pdf_path: urlDeCompra(path) }).eq("id", previo.id).is("pdf_path", null);
        if (error) throw new Error(`adjuntar el PDF: ${error.message}`);
      }
      return json({ estado: "ya_estaba", document_id: previo.id, proveedor: previo.emisor_nombre, total: previo.monto_total });
    }

    const { filas, nit, usuario } = await consultarConSesion(admin, codigo);
    const item = filas.find((f) => String(f?.codigoGeneracion ?? "").toUpperCase() === codigo);
    if (!item?.documento?.identificacion) return json({ estado: "no_esta" });

    const doc = item.documento;
    const receptor = String(doc.receptor?.nit ?? doc.receptor?.numDocumento ?? item.numeIdenRec ?? "").replace(/\D/g, "");
    if (receptor && !esReceptorPropio(receptor, { nit, usuario })) {
      // Sólo el largo: dice si vino un NIT o un DUI sin anotar el número.
      console.warn(`traer-compra-de-hacienda ${codigo}: otro receptor (${receptor.length} dígitos)`);
      return json({ estado: "otro_receptor", proveedor: doc.emisor?.nombre ?? null });
    }
    // Hacienda tiene varios estados VIGENTES (VALIDADO, TRANSMITIDO, PROCESADO…)
    // y la primera versión exigía «VALIDADO» exacto: el 2026-12-09 marcó
    // anuladas cinco facturas vigentes (33E1F454… entre ellas). Sólo se
    // rechaza lo que el estado DICE que no vale.
    if (/ANUL|INVALID|RECHAZ/i.test(String(item.estado ?? ""))) {
      return json({ estado: "anulado", estado_mh: item.estado ?? null, proveedor: doc.emisor?.nombre ?? null });
    }

    const tipoDte = String(doc.identificacion.tipoDte);
    const fecEmi: string | null = doc.identificacion.fecEmi ?? null;
    const [yyyy, mm] = (fecEmi ?? new Date().toISOString().slice(0, 10)).split("-");
    const base = `${yyyy}/${mm}/${codigo}`;
    await subir(admin, `${base}.json`, new TextEncoder().encode(JSON.stringify(doc)), "application/json");
    await subir(admin, `${base}.orig.json`, new TextEncoder().encode(JSON.stringify(item)), "application/json");
    if (pdf) await subir(admin, `${base}.pdf`, pdf, "application/pdf");

    // La cuenta de correo es obligatoria en la fila: la del receptor, o la primera.
    const correo = String(doc.receptor?.correo ?? "").toLowerCase().trim();
    const { data: cuentas, error: eCuentas } = await admin.from("email_sync_accounts").select("id, email").order("id");
    if (eCuentas) throw new Error(`leer las cuentas: ${eCuentas.message}`);
    const cuenta = (cuentas ?? []).find((c: any) => String(c.email).toLowerCase() === correo) ?? cuentas?.[0];
    if (!cuenta) throw new Error("No hay ninguna cuenta de compras configurada.");

    const fila = {
      codigo_generacion: codigo,
      tipo_dte: tipoDte,
      numero_control: doc.identificacion.numeroControl ?? null,
      emisor_nit: doc.emisor?.nit ?? null,
      emisor_nrc: doc.emisor?.nrc ?? null,
      emisor_nombre: doc.emisor?.nombre ?? null,
      fecha_emision: fecEmi,
      monto_total: doc.resumen?.totalPagar ?? doc.resumen?.montoTotalOperacion ?? null,
      total_iva: extractTotalIva(doc),
      json_path: urlDeCompra(`${base}.json`),
      orig_json_path: urlDeCompra(`${base}.orig.json`),
      sello_recibido: selloValido(item.selloRecibido),
      items_text: extractItemsText(doc) ?? "",
      received_at: horaSv(item.fechaRegistro),
      source_message_id: `hacienda:${codigo}`,
      ...(pdf ? { pdf_path: urlDeCompra(`${base}.pdf`) } : {}),
    };

    let documentId: number;
    if (previo) {
      // Estaba confirmado sin JSON: se completa esa misma fila.
      const { data, error } = await admin.from("purchase_dte_documents")
        .update(fila).eq("id", previo.id).is("json_path", null).select("id");
      if (error) throw new Error(`completar el documento: ${error.message}`);
      if (!data?.length) return json({ estado: "ya_estaba", document_id: previo.id });
      documentId = previo.id;
    } else {
      const { data, error } = await admin.from("purchase_dte_documents")
        .upsert({ ...fila, account_id: cuenta.id }, { onConflict: "codigo_generacion", ignoreDuplicates: true })
        .select("id");
      if (error) throw new Error(`guardar el documento: ${error.message}`);
      if (!data?.length) return json({ estado: "ya_estaba" });
      documentId = data[0].id;
    }

    const avisos: string[] = [];
    const prov = extractProveedorFromDte(doc);
    if (prov) {
      const { data: p, error } = await admin.rpc("upsert_proveedor_from_dte", { p_data: prov });
      if (error) avisos.push(`proveedor: ${error.message}`);
      else {
        const { error: e2 } = await admin.from("purchase_dte_documents")
          .update({ proveedor_id: p?.id ?? null, supplier_id: p?.supplier_id ?? null }).eq("id", documentId);
        if (e2) avisos.push(`proveedor del documento: ${e2.message}`);
      }
    }

    // El PDF que llegó solo por correo y esperaba su JSON en Revisión.
    const { data: rev, error: eRev } = await admin.from("purchase_dte_review_queue")
      .select("id, file_path").eq("kind", "orphan_pdf").eq("status", "pendiente")
      .eq("ai_suggested->>detected_codigo_generacion", codigo).limit(1).maybeSingle();
    if (eRev) avisos.push(`revisión: ${eRev.message}`);
    else if (rev) {
      if (!pdf) {
        const { error } = await admin.from("purchase_dte_documents")
          .update({ pdf_path: rev.file_path }).eq("id", documentId).is("pdf_path", null);
        if (error) avisos.push(`PDF de revisión: ${error.message}`);
      }
      const { error } = await admin.from("purchase_dte_review_queue")
        .update({ status: "emparejado", matched_document_id: documentId, resolved_at: new Date().toISOString() })
        .eq("id", rev.id);
      if (error) avisos.push(`cerrar revisión: ${error.message}`);
    }

    if (tipoDte === "05" || tipoDte === "06") {
      const ref = extractRelatedDocRef(doc);
      if (ref) {
        const relId = await resolveRelatedDocId(admin, ref);
        if (relId) {
          const { error } = await admin.from("purchase_dte_documents")
            .update({ documento_relacionado_id: relId }).eq("id", documentId);
          if (error) avisos.push(`documento relacionado: ${error.message}`);
        }
      }
    }
    if (avisos.length) console.warn(`traer-compra-de-hacienda ${codigo}:`, avisos.join(" · "));

    return json({
      estado: "traida", document_id: documentId, tipo_dte: tipoDte, estado_mh: item.estado ?? null,
      proveedor: doc.emisor?.nombre ?? null, total: fila.monto_total, fecha: fecEmi,
      productos: Array.isArray(doc.cuerpoDocumento) ? doc.cuerpoDocumento.length : 0,
    });
  } catch (e) {
    const msg = (e as Error).message;
    console.error("traer-compra-de-hacienda:", msg);
    return json({ error: e instanceof ErrorHacienda ? msg : "No se pudo traer la factura. Intenta de nuevo." }, e instanceof ErrorHacienda ? 502 : 500);
  }
});
