import { createClient } from "npm:@supabase/supabase-js@2"
import { getCorsHeaders, requireActiveEmployeeUser } from "../_shared/security.ts"
import { callGemini, parseGeminiJson } from "../_shared/gemini.ts"

// ════════════════════════════════════════════════════════════════════════════
// Lee el «Detalle de Pago Medicamentos» de Red Médica Mapfre (2026-12-11).
//
// Pedido del usuario (vía Diseño): al vender a un asegurado de Mapfre se toma
// foto del detalle que genera la plataforma de Mapfre (memo REF-028-10-2025,
// §8–§9) y la Preventa llena sola el número de gestión, el paciente, los
// medicamentos con su cantidad y los dos totales: lo que paga el asegurado
// (copago) y lo que paga Mapfre (lo que debe decir la factura).
//
// Misma forma que `leer-orden-de-descuento`: prompt corto con claves cortas,
// `thinkingBudget: 128`, fotos ya reducidas e INLINE. Nada se guarda: devuelve
// lo leído y la persona confirma. Exige `preventa` can_edit, el mismo permiso
// que vender.
// ════════════════════════════════════════════════════════════════════════════

const PROMPT = `"Detalle de Pago Medicamentos" de Red Médica Mapfre (El Salvador). Devuelve SOLO JSON:
{"gestion":"No. Gestión (RM...)","paciente":"","poliza":"","carne":"","fecha_despacho":"YYYY-MM-DD","medicamentos":[{"nombre":"","cant":0,"monto":0,"descuento":0,"subtotal":0}],"total_asegurado":0,"total_mapfre":0}
total_asegurado="Total Pago Asegurado"; total_mapfre="Total Pago Mapfre". Montos sin $. Usa null si no aparece. No inventes.`

const MAX_IMAGENES = 3

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
  const employee = await requireActiveEmployeeUser(req, admin)
  if (!employee) return json({ error: 'UNAUTHORIZED' }, 401)

  // Sólo quien puede vender en Preventa: sin esto cualquiera con sesión
  // quemaría la cuota del modelo.
  const comoQuienLlama = createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_ANON_KEY')!,
    { global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } } },
  )
  const { data: puede, error: errPermiso } = await comoQuienLlama.rpc('auth_can_edit_any', { p_modules: ['preventa'] })
  if (errPermiso) return json({ error: errPermiso.message }, 500)
  if (!puede) return json({ error: 'FORBIDDEN' }, 403)

  try {
    const { imagenes } = await req.json().catch(() => ({}))
    const lista = Array.isArray(imagenes) ? imagenes.filter((i) => i?.data).slice(0, MAX_IMAGENES) : []
    if (!lista.length) return json({ error: 'SIN_IMAGEN' }, 400)

    const leido = parseGeminiJson<Record<string, unknown>>(await callGemini({
      prompt: PROMPT,
      inlineData: lista.map((i) => ({ mimeType: i.mimeType || 'image/jpeg', data: i.data })),
      jsonOutput: true,
      temperature: 0,
      thinkingBudget: 128,
      timeoutMs: 45_000,
    }))
    // El número de gestión se normaliza (sin espacios, en mayúsculas): es la
    // clave con la que caja anota el ingreso del asegurado.
    if (typeof leido?.gestion === 'string') leido.gestion = leido.gestion.replace(/\s+/g, '').toUpperCase()
    return json({ ok: true, leido })
  } catch (error) {
    console.error('leer-detalle-mapfre:', (error as Error).message)
    return json({ error: (error as Error).message }, 400)
  }
})
