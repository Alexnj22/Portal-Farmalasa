import { createClient } from "npm:@supabase/supabase-js@2"
import { getCorsHeaders, requireActiveEmployeeUser } from "../_shared/security.ts"
import { callGemini, parseGeminiJson } from "../_shared/gemini.ts"

// ════════════════════════════════════════════════════════════════════════════
// Lee la boleta firmada del aguinaldo y dice de quién es.
//
// Pedido del usuario el 2026-12-18: el aguinaldo se pagó con otro sistema y
// quiere las boletas firmadas en el portal para una inspección — «iria
// agregando una por una, que detecte en el nombre para que lo asigne a ese
// empleado de un solo, y guarda los datos».
//
// El modelo sólo LEE (nombre, DUI, monto, fechas). A quién pertenece lo decide
// la base con `emparejar_boleta_aguinaldo`, que es la misma regla para toda
// llamada y se puede leer: por DUI si viene, si no por palabras del nombre. La
// pantalla sólo deja elegido al candidato cuando `claro` es true; con dos
// parecidos elige la persona. Nunca se asigna sola una boleta dudosa.
//
// La llama el navegador con su sesión (JWT). Quién puede leer lo decide la
// base, igual que para guardar: `aguinaldo_alcance()` con la sesión de quien
// llama (módulo «Aguinaldo» con editar; nunca una cuenta de pruebas). Quien
// lee es quien va a guardar. No toca el bucket: el archivo viaja en el cuerpo y
// se sube recién cuando la persona confirmó a quién pertenece.
// ════════════════════════════════════════════════════════════════════════════

const TOPE_BYTES = 8 * 1024 * 1024
const MIMES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf"])

const PROMPT = `Eres un lector de documentos de El Salvador. La imagen o PDF es una boleta (recibo) de pago de AGUINALDO de un empleado, normalmente firmada.
Lee SOLO lo que está escrito. No inventes ni completes nada: si un dato no aparece o no se lee con seguridad, devuelve null.
Devuelve únicamente este JSON:
{
  "nombre": "nombre completo del EMPLEADO que recibe el pago, tal como está escrito (no el de la empresa ni el de quien firma por la empresa)",
  "dui": "número de DUI del empleado si aparece, solo dígitos y guion",
  "monto": número con el monto LÍQUIDO recibido por el empleado (si hay bruto, descuentos y líquido, el líquido; si hay uno solo, ese), sin signo de moneda,
  "fecha_pago": "fecha de pago en formato YYYY-MM-DD",
  "periodo_desde": "inicio del período que cubre el aguinaldo, YYYY-MM-DD",
  "periodo_hasta": "fin del período que cubre el aguinaldo, YYYY-MM-DD",
  "salario_mensual": número con el salario MENSUAL ordinario que dice la boleta,
  "salario_diario": número con el salario DIARIO que dice la boleta (todos sus decimales),
  "dias": número de días de salario que aplica la boleta (15, 19, 21 o el proporcional),
  "promedio_extras": número con el promedio de ingresos extra POR DÍA laboral que suma la boleta (horas extra, nocturnidad, asuetos), todos sus decimales,
  "total": número con el TOTAL del aguinaldo según la boleta,
  "forma_pago": "forma de pago tal como está escrita (efectivo, transferencia, cheque…)",
  "es_boleta_de_aguinaldo": true o false según si el documento es de verdad un pago de aguinaldo
}`

// La Quincena 25 (D. L. 499): 50% del salario, completa o proporcional a los
// días desde el ingreso hasta el 14 de enero. No lleva extras.
const PROMPT_QUINCENA25 = `Eres un lector de documentos de El Salvador. La imagen o PDF es una boleta (recibo) de pago de la QUINCENA 25 (Quincena Veinticinco) de un empleado, normalmente firmada.
Lee SOLO lo que está escrito. No inventes ni completes nada: si un dato no aparece o no se lee con seguridad, devuelve null.
Devuelve únicamente este JSON:
{
  "nombre": "nombre completo del EMPLEADO que recibe el pago, tal como está escrito (no el de la empresa ni el de quien firma por la empresa)",
  "dui": "número de DUI del empleado si aparece, solo dígitos y guion",
  "monto": número con el monto recibido por el empleado, sin signo de moneda,
  "fecha_pago": "fecha de pago en formato YYYY-MM-DD",
  "periodo_desde": "inicio del período que cubre, YYYY-MM-DD",
  "periodo_hasta": "fin del período que cubre, YYYY-MM-DD",
  "salario_mensual": número con el salario MENSUAL que dice la boleta,
  "dias": número de días que aplica la boleta (365 si es completa, o el proporcional),
  "total": número con el TOTAL de la Quincena 25 según la boleta,
  "forma_pago": "forma de pago tal como está escrita (efectivo, transferencia, cheque…)",
  "es_boleta_de_quincena25": true o false según si el documento es de verdad un pago de Quincena 25
}`

const fechaValida = (v: unknown) =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : null
const texto = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null)
// Un número de la boleta, con todos sus decimales; si no se lee, null (la
// pantalla lo dice como «no se pudo comparar», no como una diferencia).
const numero = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(/[^0-9.]/g, ""))
  return v != null && String(v).trim() !== "" && Number.isFinite(n) && n > 0 ? n : null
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
    if (!supabaseUrl || !serviceKey) return json({ ok: false, error: "MISSING_ENV" })
    const admin = createClient(supabaseUrl, serviceKey)

    const caller = await requireActiveEmployeeUser(req, admin)
    if (!caller) return json({ ok: false, error: "INVALID_TOKEN" })
    // Las preguntas a la base van con la sesión de quien llama: la decisión es
    // la misma que la de `guardar_boleta_aguinaldo`, no una copia aquí.
    const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? ""
    if (!anonKey) return json({ ok: false, error: "MISSING_ENV" })
    const comoQuienLlama = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
      auth: { persistSession: false },
    })
    const { data: alcance, error: errAlcance } = await comoQuienLlama.rpc("aguinaldo_alcance").single()
    // «No se pudo averiguar» no es «no puedes»: se distingue.
    if (errAlcance) return json({ ok: false, error: "PERMISSION_CHECK_FAILED", details: errAlcance.message })
    if (!(alcance as { puede_cargar?: boolean })?.puede_cargar) return json({ ok: false, error: "INSUFFICIENT_PERMISSIONS" })

    const body = await req.json().catch(() => ({}))
    const b64 = String(body?.archivo || "").replace(/^data:[^,]+,/, "")
    if (!b64) return json({ ok: false, error: "MISSING_FIELDS" })
    if (Math.floor(b64.length * 3 / 4) > TOPE_BYTES) return json({ ok: false, error: "ARCHIVO_MUY_GRANDE" })
    const mime = typeof body?.mime === "string" && MIMES.has(body.mime) ? body.mime : "image/jpeg"
    // Quincena 25 (2026-12-18): la misma boleta, otro concepto. El aguinaldo es
    // el valor por defecto: las llamadas de antes no cambian.
    const concepto = body?.concepto === "quincena25" ? "quincena25" : "aguinaldo"

    let r: Record<string, unknown>
    try {
      r = parseGeminiJson<Record<string, unknown>>(await callGemini({
        prompt: concepto === "quincena25" ? PROMPT_QUINCENA25 : PROMPT,
        inlineData: [{ mimeType: mime, data: b64 }],
        jsonOutput: true,
        temperature: 0,
        // El techo de pensamiento por defecto (128), no 0: con 0 la lectura de
        // una boleta difícil se derrumba entera (medido, `_shared/gemini.ts`), y
        // esta lee once números para compararlos al centavo.
      }))
    } catch (e) {
      // Sólo el tipo de error: el mensaje de un JSON roto puede traer un pedazo
      // de lo leído (nombre, DUI, montos) y los registros no son para eso.
      console.error("leer-boleta-aguinaldo: lectura", (e as Error)?.name ?? "Error")
      return json({ ok: false, error: "NO_SE_PUDO_LEER" })
    }

    const montoCrudo = typeof r?.monto === "number" ? r.monto : Number(String(r?.monto ?? "").replace(/[^0-9.]/g, ""))
    const leido = {
      nombre: texto(r?.nombre),
      dui: texto(r?.dui),
      monto: Number.isFinite(montoCrudo) && montoCrudo > 0 ? Math.round(montoCrudo * 100) / 100 : null,
      fecha_pago: fechaValida(r?.fecha_pago),
      periodo_desde: fechaValida(r?.periodo_desde),
      periodo_hasta: fechaValida(r?.periodo_hasta),
      salario_mensual: numero(r?.salario_mensual),
      salario_diario: numero(r?.salario_diario),
      dias: numero(r?.dias),
      promedio_extras: numero(r?.promedio_extras),
      total: numero(r?.total),
      forma_pago: texto(r?.forma_pago),
      es_boleta_de_aguinaldo: concepto === "aguinaldo" ? (r?.es_boleta_de_aguinaldo === false ? false : true) : null,
      es_boleta_de_quincena25: concepto === "quincena25" ? (r?.es_boleta_de_quincena25 === false ? false : true) : null,
    }

    let claro = false
    let candidatos: unknown[] = []
    if (leido.nombre || leido.dui) {
      const { data, error } = await comoQuienLlama.rpc("emparejar_boleta_aguinaldo", { p_nombre: leido.nombre ?? "", p_dui: leido.dui })
      if (error) {
        console.error("leer-boleta-aguinaldo: emparejar", error.message)
        return json({ ok: false, error: "EMPAREJAR_FALLO", details: error.message })
      }
      claro = Boolean((data as { claro?: boolean })?.claro)
      candidatos = Array.isArray((data as { candidatos?: unknown[] })?.candidatos) ? (data as { candidatos: unknown[] }).candidatos : []
    }

    return json({ ok: true, concepto, leido, claro, candidatos })
  } catch (e) {
    console.error("leer-boleta-aguinaldo:", e)
    return json({ ok: false, error: "INTERNAL", details: (e as Error)?.message ?? String(e) })
  }
})
