import { createClient } from "npm:@supabase/supabase-js@2"
import { getCorsHeaders, requireActiveEmployeeUser } from "../_shared/security.ts"
import { callGemini, parseGeminiJson } from "../_shared/gemini.ts"

// ════════════════════════════════════════════════════════════════════════════
// Lee un finiquito y devuelve su desglose por rubro. NO guarda nada.
//
// Usuario, 2026-12-18: el aguinaldo de quien salió «lo tienen en el finiquito,
// de ahi se debe tomar el dato», y sobre cómo: «que lo lea, siempre de ahora
// en adelante». La persona revisa lo leído y lo confirma con
// `confirmar_finiquito`; lo que vale es lo confirmado, nunca esta lectura.
//
// Dos entradas:
//   { documento_id }   un finiquito ya subido (employee_documents). Se baja del
//                      bucket con la sesión de quien llama: si su permiso no le
//                      deja abrir el archivo, tampoco se lee.
//   { archivo, mime }  el archivo al subirlo, en base64.
// Quién puede leer: quien edita la ficha del personal (staff_detail), el mismo
// permiso con el que la pantalla de baja escribe la baja y con el que
// `confirmar_finiquito` guarda. La llama el navegador con su JWT.
// ════════════════════════════════════════════════════════════════════════════

const TOPE_BYTES = 8 * 1024 * 1024
const MIMES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"])
const BUCKET = "documents"

const PROMPT = `Eres un lector de documentos laborales de El Salvador. El documento es un FINIQUITO (liquidación) de un empleado que dejó la empresa: el detalle de lo que se le pagó al salir.
Lee SOLO lo que está escrito. No inventes, no calcules y no completes nada: si un rubro no aparece o no se lee con seguridad, devuelve null.
Devuelve únicamente este JSON:
{
  "nombre": "nombre completo del EMPLEADO que recibe el pago, tal como está escrito (no el de la empresa ni el de quien firma por ella)",
  "fecha_pago": "fecha del finiquito o del pago, YYYY-MM-DD",
  "salario_pendiente": número con el salario pendiente o días trabajados no pagados,
  "vacaciones": número con las vacaciones (completas o proporcionales),
  "aguinaldo": número con el aguinaldo (completo o proporcional),
  "quincena25": número con la Quincena 25 / Quincena Veinticinco (completa o proporcional), si aparece,
  "indemnizacion": número con la indemnización por despido,
  "prestacion_renuncia": número con la prestación económica por renuncia voluntaria,
  "otros": [{"concepto": "nombre del rubro tal como está escrito", "monto": número}] con cualquier otro ingreso que no sea de los anteriores,
  "descuentos": [{"concepto": "ISSS, AFP, renta, préstamo… tal como está escrito", "monto": número positivo}],
  "total": número con el TOTAL LÍQUIDO que recibe el empleado,
  "es_finiquito": true o false según si el documento es de verdad un finiquito o liquidación laboral
}
Los montos sin signo de moneda ni separador de miles, con todos sus decimales.`

const fechaValida = (v: unknown) =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : null
const texto = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null)
// Un monto leído; si no se lee, null (el rubro «no lo dice», no «es cero»).
const monto = (v: unknown) => {
  if (v == null || String(v).trim() === "") return null
  const n = typeof v === "number" ? v : Number(String(v).replace(/[^0-9.]/g, ""))
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null
}
const lista = (v: unknown) =>
  Array.isArray(v)
    ? v.map((x) => ({ concepto: texto((x as { concepto?: unknown })?.concepto), monto: monto((x as { monto?: unknown })?.monto) }))
        .filter((x) => x.concepto && x.monto != null)
    : []
const mimePorNombre = (nombre: string) => {
  const ext = nombre.toLowerCase().split(".").pop()
  return ext === "pdf" ? "application/pdf" : ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg"
}
const aBase64 = (buf: ArrayBuffer) => {
  const bytes = new Uint8Array(buf)
  let s = ""
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}

Deno.serve(async (req: Request) => {
  const corsHeaders = { ...getCorsHeaders(req), "Access-Control-Allow-Methods": "POST, OPTIONS" }
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } })

  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders })
  if (req.method !== "POST") return json({ ok: false, error: "METHOD_NOT_ALLOWED" })

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? ""
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? ""
    if (!supabaseUrl || !serviceKey || !anonKey) return json({ ok: false, error: "MISSING_ENV" })
    const admin = createClient(supabaseUrl, serviceKey)

    const caller = await requireActiveEmployeeUser(req, admin)
    if (!caller) return json({ ok: false, error: "INVALID_TOKEN" })
    const comoQuienLlama = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
      auth: { persistSession: false },
    })
    const { data: puede, error: errPermiso } = await comoQuienLlama.rpc("auth_can_edit_any", { p_modules: ["staff_detail"] })
    // «No se pudo averiguar» no es «no puedes»: se distingue.
    if (errPermiso) return json({ ok: false, error: "PERMISSION_CHECK_FAILED", details: errPermiso.message })
    if (puede !== true) return json({ ok: false, error: "INSUFFICIENT_PERMISSIONS" })

    const body = await req.json().catch(() => ({}))
    let b64 = ""
    let mime = "image/jpeg"
    let montoAcordado: number | null = null
    const documentoId = typeof body?.documento_id === "string" ? body.documento_id : ""

    if (documentoId) {
      // El registro y el archivo, con la sesión de quien llama (RLS y policies
      // del bucket deciden, no esta función).
      const { data: doc, error: errDoc } = await comoQuienLlama
        .from("employee_documents").select("id, name, url").eq("id", documentoId).maybeSingle()
      if (errDoc) return json({ ok: false, error: "DOCUMENTO_FALLO", details: errDoc.message })
      if (!doc?.url) return json({ ok: false, error: "DOCUMENTO_NO_EXISTE" })
      const marca = `/object/public/${BUCKET}/`
      const i = String(doc.url).indexOf(marca)
      if (i < 0) return json({ ok: false, error: "DOCUMENTO_NO_EXISTE" })
      const ruta = decodeURIComponent(String(doc.url).slice(i + marca.length).split("?")[0])
      const { data: archivo, error: errBajar } = await comoQuienLlama.storage.from(BUCKET).download(ruta)
      if (errBajar || !archivo) return json({ ok: false, error: "DOCUMENTO_NO_SE_PUDO_ABRIR" })
      if (archivo.size > TOPE_BYTES) return json({ ok: false, error: "ARCHIVO_MUY_GRANDE" })
      b64 = aBase64(await archivo.arrayBuffer())
      mime = MIMES.has(archivo.type) ? archivo.type : mimePorNombre(String(doc.name || ruta))

      const { data: baja, error: errBaja } = await admin.rpc("finiquito_baja_del_documento", { p_documento: documentoId })
      if (errBaja) return json({ ok: false, error: "BAJA_FALLO", details: errBaja.message })
      const fila = Array.isArray(baja) ? baja[0] : baja
      if (!fila) return json({ ok: false, error: "DOCUMENTO_SIN_BAJA" })
      montoAcordado = monto((fila as { monto_acordado?: unknown }).monto_acordado)
    } else {
      b64 = String(body?.archivo || "").replace(/^data:[^,]+,/, "")
      if (!b64) return json({ ok: false, error: "MISSING_FIELDS" })
      if (Math.floor(b64.length * 3 / 4) > TOPE_BYTES) return json({ ok: false, error: "ARCHIVO_MUY_GRANDE" })
      mime = typeof body?.mime === "string" && MIMES.has(body.mime) ? body.mime : "image/jpeg"
      montoAcordado = monto(body?.monto_acordado)
    }

    let r: Record<string, unknown>
    try {
      r = parseGeminiJson<Record<string, unknown>>(await callGemini({
        prompt: PROMPT,
        inlineData: [{ mimeType: mime, data: b64 }],
        jsonOutput: true,
        temperature: 0,
        // El techo de pensamiento por defecto (128), como la boleta: con 0 una
        // lectura difícil se derrumba entera (`_shared/gemini.ts`).
      }))
    } catch (e) {
      // Sólo el tipo de error: el mensaje puede traer un pedazo de lo leído
      // (nombre, montos) y los registros no son para eso.
      console.error("leer-finiquito: lectura", (e as Error)?.name ?? "Error")
      return json({ ok: false, error: "NO_SE_PUDO_LEER" })
    }

    const leido = {
      nombre: texto(r?.nombre),
      fecha_pago: fechaValida(r?.fecha_pago),
      salario_pendiente: monto(r?.salario_pendiente),
      vacaciones: monto(r?.vacaciones),
      aguinaldo: monto(r?.aguinaldo),
      quincena25: monto(r?.quincena25),
      indemnizacion: monto(r?.indemnizacion),
      prestacion_renuncia: monto(r?.prestacion_renuncia),
      otros: lista(r?.otros),
      descuentos: lista(r?.descuentos),
      total: monto(r?.total),
      // Sólo un «no» explícito del lector lo marca: la pantalla no deja
      // confirmar y `confirmar_finiquito` lo rechaza.
      es_finiquito: r?.es_finiquito === false ? false : true,
    }
    const cuadra = leido.total != null && montoAcordado != null ? Math.abs(leido.total - montoAcordado) < 0.01 : null

    return json({ ok: true, leido, monto_acordado: montoAcordado, cuadra_con_acordado: cuadra })
  } catch (e) {
    console.error("leer-finiquito:", (e as Error)?.name ?? "Error")
    return json({ ok: false, error: "INTERNAL" })
  }
})
