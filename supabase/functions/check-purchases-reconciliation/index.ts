import { createClient } from "npm:@supabase/supabase-js@2";
import { checkCronSecret, getCorsHeaders, secretoDeCircuito } from "../_shared/security.ts";
import { sucursalesConCaja } from "../_shared/mapaDeSucursales.ts";
import { selectAllPaged } from "../_shared/db.ts";
import { presupuestoDelWorker } from "../_shared/relojDelWorker.ts";
import { ERP_RAIZ } from "../_shared/erpBase.ts";

// Cuadre diario del libro de compras: ERP contra portal, por sucursal y mes.
//
// **Por qué existe.** `sync-purchases-10min` le pide al ERP **ayer y hoy**,
// filtrando por FECHA DEL DOCUMENTO. Si alguien captura en el ERP una compra
// fechada hace tres días, el cron ya pasó por esa fecha y **no vuelve nunca**:
// ese documento queda fuera del libro para siempre y nada avisa.
//
// No es hipotético. Pasó con Bodega el 2026-06-01: 16 documentos y $14,311.41
// que se registraron tarde y estuvieron ausentes hasta que se recuperaron a
// mano el 2026-08-01. Medido sobre los 16 meses de historia, es el único caso —
// el margen de ayer+hoy alcanza para casi todo— pero "casi todo" en un libro
// que se declara a Hacienda no es suficiente, y el modo de falla es silencioso:
// una compra ausente no rompe nada, solo achica el crédito fiscal.
//
// **Lo que falta se trae solo; lo demás se avisa** (2026-10-15). Antes sólo
// avisaba: bajar el mes entero con el sync normal costaba 167 s en Bodega. Desde
// el 2026-10-08 el sync tiene modo `incremental`, que cruza la lista barata del
// ERP contra el portal y baja SÓLO los días con un documento que falta — un
// documento capturado tarde cuesta segundos. Y el caso "faltan documentos" es
// seguro de arreglar sin que nadie mire: el incremental sólo AGREGA lo que el
// ERP lista y el portal no tiene, no reescribe ni borra.
//
// Se avisa sólo lo que queda después de intentarlo: un documento que el sync no
// pudo traer, un monto editado (mismo conteo, otro total — el incremental no lo
// ve) o el portal con MÁS documentos que el ERP (una anulación). Salud 2 llevaba
// cuatro avisos desde agosto por compras de servicios capturadas tarde, y uno de
// septiembre ($47.00) pasó una semana sin que nadie lo atendiera.
//
// Corre a la 01:20 SV, cuando el sync de cada 10 minutos duerme, así que no
// compiten por el ERP.
//
// **Ámbito: el mes en curso y el anterior.** Son los dos que todavía se pueden
// corregir antes de declarar. Más atrás ya se presentó.
//
// **Costo.** `admin_compras_fecha_dt.php` con `length=1` devuelve
// `recordsFiltered` —el conteo exacto— sin traer una sola fila: **0.36s**
// medido. Con `length` alto trae también los totales por 2.4s en el peor mes
// (Bodega). Se piden los totales a propósito: sin ellos, una compra editada en
// el ERP —mismo conteo, otro monto— pasaría de largo.

const LOGIN_URL   = `${ERP_RAIZ}/login.php`;
const SESION_URL  = `${ERP_RAIZ}/cambio_sesion.php`;
const ADMIN_DT    = `${ERP_RAIZ}/admin_compras_fecha_dt.php`;

const BODEGA_BRANCH_ID = 30;
const BODEGA_ERP_ID    = 6;

// Mismo rol que check-sync-health-alerts: quien puede hacer algo con esto es
// sistemas, no las 59 personas del portal.
const SYSTEM_ALERT_ROLE_NAME = 'Sistema — Alertas Técnicas';

// Un centavo de diferencia en un mes de $200,000 es redondeo del ERP, no un
// documento faltante. Dos centavos ya no: son dos documentos o una edición.
const TOLERANCIA = 0.011;

function getPurchaseCreds(): { username: string; password: string } {
  const raw = Deno.env.get("ERP_PURCHASES_CREDS");
  if (!raw) throw new Error("ERP_PURCHASES_CREDS secret not configured.");
  return JSON.parse(raw);
}

async function getPurchaseBranches(db: any): Promise<{ branchId: number; erpId: number }[]> {
  const ventas = (await sucursalesConCaja(db)).map(b => ({ branchId: b.branchId, erpId: b.erpId }));
  const vistas = new Set<number>();
  return [{ branchId: BODEGA_BRANCH_ID, erpId: BODEGA_ERP_ID }, ...ventas]
    .filter(b => !vistas.has(b.branchId) && vistas.add(b.branchId));
}

async function getSessionCookie(username: string, password: string): Promise<string> {
  const res = await fetch(LOGIN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username, password, m: '1' }).toString(),
    redirect: 'manual',
    signal: AbortSignal.timeout(20_000),
  });
  const cookie = res.headers.get('set-cookie')?.split(';')[0];
  if (!cookie) throw new Error('Login al ERP falló: no devolvió cookie');
  return cookie;
}

/**
 * Primer y último día del mes, desplazado `atras` meses, en hora de El Salvador.
 *
 * **El día de HOY se excluye siempre**, y no es una precaución: es la ventana
 * que `sync-purchases-10min` todavía está cubriendo. Sin este corte, una compra
 * capturada en el ERP hace cinco minutos aparece como faltante y dispara una
 * alerta que se cura sola en la próxima corrida del cron. Lo dio la primera
 * ejecución real: Bodega/agosto, ERP 11 contra portal 10, y el documento era
 * de ese mismo día.
 *
 * Devuelve `null` cuando el recorte deja el mes vacío — el día 1, el mes en
 * curso todavía no tiene nada que cuadrar.
 */
function rangoMes(atras: number): { desde: string; hasta: string; etiqueta: string } | null {
  const hoy = new Date(Date.now() - 6 * 3600_000);
  const y = hoy.getUTCFullYear();
  const m = hoy.getUTCMonth() - atras;
  const ini = new Date(Date.UTC(y, m, 1));
  const fin = new Date(Date.UTC(y, m + 1, 0));

  const ayer = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), hoy.getUTCDate() - 1));
  const tope = fin < ayer ? fin : ayer;
  if (tope < ini) return null;

  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { desde: iso(ini), hasta: iso(tope), etiqueta: iso(ini).slice(0, 7) };
}

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  if (!checkCronSecret(req)) {
    return new Response(JSON.stringify({ ok: false, error: "UNAUTHORIZED" }), {
      status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const supabaseUrl    = Deno.env.get('SUPABASE_URL')!;
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, serviceRoleKey);

  const arranque = Date.now();

  const contarPortal = async (branchId: number, desde: string, hasta: string, etiqueta: string) => {
    let propias: any[];
    try {
      propias = await selectAllPaged<any>((from, to) => supabase
        .from('purchase_receipts')
        .select('total')
        .eq('branch_id', branchId)
        .gte('fecha', desde).lte('fecha', hasta)
        .order('id')
        .range(from, to));
    } catch (e) {
      throw new Error(`purchase_receipts (${branchId}, ${etiqueta}): ${(e as any)?.message ?? e}`);
    }
    return {
      portalN:     propias.length,
      portalTotal: propias.reduce((s, r: any) => s + (Number(r.total) || 0), 0),
    };
  };

  try {
    const { username, password } = getPurchaseCreds();
    const cookie   = await getSessionCookie(username, password);
    const branches = await getPurchaseBranches(supabase);
    const meses = [rangoMes(0), rangoMes(1)]
      .filter((r): r is { desde: string; hasta: string; etiqueta: string } => r !== null);
    if (meses.length === 0) {
      return new Response(JSON.stringify({ ok: true, revisados: 0, diferencias: 0, nota: 'nada cerrado que cuadrar' }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const hallazgos: Array<{
      branchId: number; mes: string;
      erpN: number; portalN: number; erpTotal: number; portalTotal: number;
      desde: string; hasta: string; enCamino?: boolean;
    }> = [];
    const revisados: any[] = [];

    for (const { branchId, erpId } of branches) {
      // La sucursal es estado de sesión en este endpoint, no parámetro.
      await fetch(SESION_URL, {
        method: 'POST',
        headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ process: 'set_sucursal', id_sucursal: String(erpId) }).toString(),
        signal: AbortSignal.timeout(20_000),
      });

      for (const { desde, hasta, etiqueta } of meses) {
        const url = `${ADMIN_DT}?fechai=${desde}&fechaf=${hasta}&draw=1&start=0&length=5000`;
        const res = await fetch(url, {
          headers: { Cookie: cookie, 'X-Requested-With': 'XMLHttpRequest' },
          signal: AbortSignal.timeout(60_000),
        });
        if (!res.ok) throw new Error(`admin_compras_fecha_dt HTTP ${res.status} (suc ${erpId}, ${etiqueta})`);
        const dt = await res.json();
        const filas: any[][] = dt?.data ?? [];
        const erpN     = Number(dt?.recordsFiltered ?? filas.length);
        const erpTotal = filas.reduce((s, f) => s + (Number(f[5]) || 0), 0);

        // A4/H14 (PLAN-CONTABILIDAD-2026-08-02): esto era un `.select()` pelado.
        // PostgREST corta en 1000 filas sin avisar, así que el día que una
        // sucursal-mes cruce ese número el cuadre compara 1000 contra las que
        // el ERP diga y reporta una diferencia que no existe — o sea, el
        // control que existe para detectar faltantes empieza a inventarlos.
        // Bodega ya va en 414 al mes. Se pagina con el helper del proyecto.
        //
        // El error del query NO se descarta: sin esto una consulta fallida
        // daría portalN = 0 y dispararía una alerta falsa por cada sucursal.
        const { portalN, portalTotal } = await contarPortal(branchId, desde, hasta, etiqueta);

        revisados.push({ branchId, mes: etiqueta, erpN, portalN });
        if (erpN !== portalN || Math.abs(erpTotal - portalTotal) > TOLERANCIA) {
          hallazgos.push({ branchId, mes: etiqueta, erpN, portalN, erpTotal, portalTotal, desde, hasta });
        }
      }
    }

    // ── Fichas de proveedor duplicadas ────────────────────────────────────
    // Nace de E4 (2026-08-02). Las 54 fichas que creó el barrido llevan el NIT
    // del ERP, no el de un DTE firmado. Si mañana llega un DTE de uno de esos
    // proveedores con OTRO NIT —que es exactamente lo que pasa con los 6 que la
    // Parte 4 encontró mal—, `upsert_proveedor_from_dte` busca por NIT, no lo
    // encuentra y crea una segunda ficha. La primera se queda con el vínculo al
    // ERP, así que el libro seguiría usando el NIT del ERP y no el firmado.
    //
    // El índice único de A1 no lo atrapa: los `supplier_id` serían distintos
    // (uno de ellos NULL). Lo que delata el caso es el NRC repetido, y hoy hay
    // cero — así que este detector arranca limpio y cualquier aparición es real.
    //
    // Si el detector falla, NO se traga el error ni se hace pasar por "no hay
    // duplicados": va en `problemas` de la respuesta, que es lo que queda en el
    // log del cron. Un control que falla en silencio es peor que no tenerlo.
    const problemas: string[] = [];
    let duplicados: any[] = [];
    {
      const { data, error } = await supabase.rpc('detectar_proveedores_duplicados');
      if (error) problemas.push(`detectar_proveedores_duplicados: ${error.message}`);
      else duplicados = data ?? [];
    }

    // ── Traer lo que falta ────────────────────────────────────────────────
    // Sólo cuando el ERP tiene MÁS documentos que el portal: eso es lo único
    // que el sync incremental sabe arreglar, y lo arregla agregando — nunca
    // reescribe ni borra. Un monto editado o un portal con documentos de más
    // siguen como aviso. Después se vuelve a contar: lo que se avisa es lo que
    // quedó, no lo que se encontró.
    //
    // Presupuesto: la respuesta de una Edge Function muere a los 150 s y el
    // cron espera 140. Si no queda tiempo, el hallazgo se avisa como antes.
    // También mira la edad del WORKER (ver `_shared/relojDelWorker.ts`).
    const PRESUPUESTO_MS = presupuestoDelWorker(arranque, 120_000, 100_000).ms;
    const MARGEN_MS      = 15_000;
    const recuperados: any[] = [];
    const quedan: typeof hallazgos = [];
    for (const h of hallazgos) {
      const restante = PRESUPUESTO_MS - (Date.now() - arranque);
      if (h.erpN <= h.portalN || restante < MARGEN_MS + 10_000) { quedan.push(h); continue; }
      try {
        const r = await fetch(`${supabaseUrl}/functions/v1/sync-erp-purchases`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${secretoDeCircuito('sync') ?? ''}`,
          },
          body: JSON.stringify({ fini: h.desde, ffin: h.hasta, branchId: h.branchId, incremental: true }),
          signal: AbortSignal.timeout(restante - MARGEN_MS),
        });
        const cuerpo = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(`HTTP ${r.status}: ${JSON.stringify(cuerpo).slice(0, 200)}`);

        const antes = h.portalN;
        const ahora = await contarPortal(h.branchId, h.desde, h.hasta, h.mes);
        h.portalN = ahora.portalN; h.portalTotal = ahora.portalTotal;
        if (h.portalN > antes) recuperados.push({ branchId: h.branchId, mes: h.mes, traidos: h.portalN - antes });
        if (h.erpN !== h.portalN || Math.abs(h.erpTotal - h.portalTotal) > TOLERANCIA) quedan.push(h);
      } catch (e: any) {
        problemas.push(`traer faltantes (${h.branchId}, ${h.mes}): ${e?.message ?? e}`);
        // Dejar de ESPERAR no detiene la descarga: sync-erp-purchases sigue
        // corriendo y puede terminar segundos después. Pasó el 2026-11-20:
        // Bodega/noviembre, el plazo venció, se avisó «falta 1 factura» a la
        // 01:21 y la factura entró a la 01:22. Se marca para volver a contar.
        const nombre = e?.name ?? '';
        if (nombre === 'TimeoutError' || nombre === 'AbortError') h.enCamino = true;
        quedan.push(h);
      }
    }
    hallazgos.splice(0, hallazgos.length, ...quedan);

    // ── La descarga que siguió sola ───────────────────────────────────────
    // Se vuelve a contar cada 5 s mientras quede tiempo. Lo que entró en ese
    // lapso no se avisa. Si sigue faltando, la descarga puede estar todavía en
    // curso: la primera noche se anota y se calla, y se avisa si la noche
    // siguiente encuentra la MISMA diferencia (misma clave que el aviso). Así
    // una descarga que vence siempre no queda muda: avisa con un día de atraso.
    const TOPE_ESPERA_MS = PRESUPUESTO_MS + 10_000;
    const enEspera: any[] = [];
    if (hallazgos.some(h => h.enCamino)) {
      const cuadra = (h: any) => h.erpN === h.portalN && Math.abs(h.erpTotal - h.portalTotal) <= TOLERANCIA;
      while (hallazgos.some(h => h.enCamino && !cuadra(h)) && Date.now() - arranque + 5_000 < TOPE_ESPERA_MS) {
        await new Promise(r => setTimeout(r, 5_000));
        for (const h of hallazgos.filter(x => x.enCamino && !cuadra(x))) {
          try {
            const antes = h.portalN;
            const ahora = await contarPortal(h.branchId, h.desde, h.hasta, h.mes);
            h.portalN = ahora.portalN; h.portalTotal = ahora.portalTotal;
            if (h.portalN > antes) recuperados.push({ branchId: h.branchId, mes: h.mes, traidos: h.portalN - antes });
          } catch (e: any) {
            problemas.push(`volver a contar (${h.branchId}, ${h.mes}): ${e?.message ?? e}`);
          }
        }
      }
      const siguen: typeof hallazgos = [];
      for (const h of hallazgos) {
        if (!h.enCamino) { siguen.push(h); continue; }
        if (cuadra(h)) continue;
        const { data: ins, error: espErr } = await supabase
          .from('sync_alert_log')
          .upsert(
            { domain: 'purchases-cuadre-espera', scope_key: `${h.branchId}|${h.mes}`, alert_key: `${h.erpN}-${h.erpTotal.toFixed(2)}` },
            { onConflict: 'domain,scope_key,alert_key', ignoreDuplicates: true },
          )
          .select('id');
        // Sin poder anotar la espera, se avisa: perder el aviso es peor.
        if (espErr) { problemas.push(`sync_alert_log espera: ${espErr.message}`); siguen.push(h); continue; }
        if (ins && ins.length > 0) enEspera.push({ branchId: h.branchId, mes: h.mes, erpN: h.erpN, portalN: h.portalN });
        else siguen.push(h);   // ya se esperó una noche con esta misma diferencia
      }
      hallazgos.splice(0, hallazgos.length, ...siguen);
    }

    if (hallazgos.length === 0 && duplicados.length === 0 && problemas.length === 0) {
      return new Response(JSON.stringify({ ok: true, revisados: revisados.length, diferencias: 0, recuperados, enEspera }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // El comentario de arriba ya dice que un control que falla en silencio es
    // peor que no tenerlo; estos dos se habían quedado afuera de esa regla.
    // Sin destinatarios, la reconciliación detecta las diferencias y no se las
    // cuenta a nadie.
    const { data: roleRow, error: roleErr } = await supabase
      .from('roles').select('id').eq('name', SYSTEM_ALERT_ROLE_NAME).maybeSingle();
    if (roleErr) problemas.push(`roles(${SYSTEM_ALERT_ROLE_NAME}): ${roleErr.message}`);
    let recipientIds: string[] = [];
    if (roleRow?.id != null) {
      const { data: recipients, error: recipErr } = await supabase
        .from('employees').select('id')
        .or(`role_id.eq.${roleRow.id},secondary_role_id.eq.${roleRow.id}`)
        .eq('status', 'ACTIVO');
      if (recipErr) problemas.push(`employees del rol de alertas: ${recipErr.message}`);
      recipientIds = (recipients ?? []).map((e: { id: string }) => e.id);
    }

    // El aviso se lee en pantalla: «Sucursal 25» es el id interno y nadie sabe
    // que es Salud 2. Si la consulta falla, el aviso sale igual con el número —
    // perder la alerta por no tener el nombre sería el peor de los dos errores.
    const nombreSala = new Map<number, string>();
    if (hallazgos.length > 0) {
      const { data: salas, error: salasErr } = await supabase
        .from('branches').select('id, name')
        .in('id', [...new Set(hallazgos.map(h => h.branchId))]);
      if (salasErr) problemas.push(`branches: ${salasErr.message}`);
      for (const s of salas ?? []) nombreSala.set(s.id, s.name);
    }

    let enviadas = 0;
    for (const h of hallazgos) {
      const sala   = nombreSala.get(h.branchId) ?? `Sucursal ${h.branchId}`;
      const faltan = h.erpN - h.portalN;
      const plata  = (h.erpTotal - h.portalTotal).toFixed(2);
      // La clave incluye la MEDIDA de la diferencia: mientras no cambie no se
      // reenvía, pero si crece —otro documento sin sincronizar— vuelve a
      // avisar en vez de quedarse callado por haber avisado ayer.
      const alertKey = `${h.erpN}-${h.erpTotal.toFixed(2)}`;

      const { data: inserted, error: logErr } = await supabase
        .from('sync_alert_log')
        .upsert(
          { domain: 'purchases-cuadre', scope_key: `${h.branchId}|${h.mes}`, alert_key: alertKey },
          { onConflict: 'domain,scope_key,alert_key', ignoreDuplicates: true },
        )
        .select('id');
      if (logErr) { console.error('sync_alert_log:', logErr); continue; }
      if (!inserted || inserted.length === 0) continue;   // ya se avisó

      if (recipientIds.length === 0) { enviadas++; continue; }

      // Por `notify_employees`: campana + push con el mismo texto (antes era
      // sólo push y en el portal no quedaba nada). El texto ya no nombra al
      // sistema de origen: ahora se lee en pantalla.
      const { error: avisoErr } = await supabase.rpc('notify_employees', {
        p_recipients: recipientIds,
        p_type: 'COMPRAS_CUADRE',
        p_title: `⚠️ El libro de compras de ${h.mes} no cuadra`,
        p_body: faltan !== 0
          ? `${sala}: al libro le faltan ${faltan} factura(s) y $${plata}.`
          : `${sala}: mismo conteo (${h.erpN}) pero $${plata} de diferencia. Una factura se editó después de registrarla.`,
        p_link: '/libros-iva?tab=compras',
        p_metadata: { branch_id: h.branchId, mes: h.mes, alert_key: alertKey },
        p_push: true,
      });
      if (!avisoErr) enviadas++;
      else console.error('notify_employees:', avisoErr.message);
    }

    // — alerta de fichas duplicadas, con su propio dominio en el log
    if (duplicados.length > 0) {
      const claves = duplicados.map((d: any) => `${d.motivo}:${d.clave}`).sort().join(',');
      const { data: ins, error: e2 } = await supabase
        .from('sync_alert_log')
        .upsert(
          { domain: 'proveedores-duplicados', scope_key: 'global', alert_key: claves.slice(0, 200) },
          { onConflict: 'domain,scope_key,alert_key', ignoreDuplicates: true },
        )
        .select('id');
      if (e2) problemas.push(`sync_alert_log duplicados: ${e2.message}`);
      else if (ins && ins.length > 0 && recipientIds.length > 0) {
        const d0 = duplicados[0];
        const { error: avisoErr } = await supabase.rpc('notify_employees', {
          p_recipients: recipientIds,
          p_type: 'PROVEEDOR_DUPLICADO',
          p_title: '⚠️ Un proveedor está registrado dos veces',
          p_body: duplicados.length === 1
            ? `${d0.motivo} (${d0.clave}): el proveedor está dos veces y el libro solo usa una.`
            : `${duplicados.length} proveedores están repetidos. El libro usa uno solo de cada par.`,
          p_link: '/proveedores',
          p_metadata: { claves: claves.slice(0, 200) },
          p_push: true,
        });
        if (!avisoErr) enviadas++;
        else console.error('notify_employees duplicados:', avisoErr.message);
      }
    }

    return new Response(
      JSON.stringify({
        ok: true, revisados: revisados.length, diferencias: hallazgos.length,
        enviadas, hallazgos, recuperados, enEspera,
        proveedores_duplicados: duplicados.length, duplicados,
        problemas,
      }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );

  } catch (err: any) {
    console.error('check-purchases-reconciliation:', err);
    return new Response(JSON.stringify({ error: String(err?.message ?? err) }), {
      status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
