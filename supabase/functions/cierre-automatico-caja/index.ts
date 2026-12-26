import { createClient } from "jsr:@supabase/supabase-js@2";
import { getCorsHeaders, requireInvokeSecret, secretoDeCircuito } from "../_shared/security.ts";
import { avisoSinCaja, type PendienteDeCaja } from "../_shared/avisoSinCaja.ts";

// ═══════════════════════════════════════════════════════════════════════════
// El día que nadie cerró se cierra solo — una hora después del cierre.
//
// Regla del usuario (23-sep): «que pase 1 hora después de la hora de cierre,
// si aún sigue abierta la sucursal y hay un corte de caja cerca de la hora de
// cierre» → se emite el corte Z. A la mañana siguiente `avisar_dias_sin_cierre`
// le cuenta a la sala que no lo hizo.
//
// El sistema de la caja no lo hace: revisado el 23-sep, no tiene ninguna
// opción de cierre automático. Lo único que hace solo es un corte C a las
// 21:00, y un C no es el cierre del día (Salud 5, 13 y 15-sep: C a las 21:00 y
// ningún Z).
//
// ── Quién decide y quién emite ────────────────────────────────────────────
// Decide `caja_cierre_automatico_decidir`, en la base, sin tocar el sistema de
// la caja: el cron corre 42 veces por noche y casi siempre la respuesta es
// «ya cerró» o «todavía no». Sólo para una sala que cumple la regla se llama a
// `hacer-corte-caja`, que emite el Z por el mismo camino que el botón de la
// sala — con su freno de «un solo Z por día» leído del propio sistema de la
// caja — y que le vuelve a preguntar al MISMO juez justo antes de emitir.
//
// ── Por qué no emite el Z acá ─────────────────────────────────────────────
// Porque ya existe quien lo hace bien. `hacer-corte-caja` sabe leer el
// formulario del Z, comprobar que lo que salió fue un Z y avisar a la captura.
// Escribirlo dos veces es el día en que una copia se queda vieja.
//
// `hacer-corte-caja` exige un JWT en la puerta (la llama el navegador), así que
// se entra con la llave de servicio, y lo que la AUTORIZA es el secreto de
// invocación en `x-cierre-automatico`.
//
// `simular: true` recorre todo y pide a `hacer-corte-caja` una simulación:
// nada se emite ni se anota.
// ═══════════════════════════════════════════════════════════════════════════

type Decision = {
  branch_id: number;
  fecha: string;
  cierre: string | null;
  procede: boolean;
  motivo: string | null;
  corte_hora?: string | null;
  falta?: number | null;
};

// Motivos que no piden anotar nada: la sala todavía está en horario, ya cerró
// bien, o no hay caja que cerrar. Anotarlos llenaría la tabla de días normales.
const SIN_NOVEDAD = new Set(["todavia_no", "ya_tiene_z", "sin_caja_abierta", "sin_horario"]);

const horaSV = () => new Date(Date.now() - 6 * 3600_000).toISOString().slice(11, 16);

/** Supervisión: los mismos cargos que avisa `avisar_dias_sin_cierre`, por cargo y no por lista. */
const SUPERVISION = ["Gerente General", "Supervisor/a de Ventas"];

/** Lo que dice el aviso a supervisión: el título lleva delante el nombre de la sucursal. */
type Aviso = { titulo: string; cuerpo: string; motivo: string; datos: Record<string, unknown> };

const avisoDePreventas = (preventas: { referencia: string; cliente: string; total: number }[]): Aviso => {
  const lista = preventas.map((p) => `#${p.referencia} ${p.cliente} $${Number(p.total).toFixed(2)}`).join("; ");
  return {
    titulo: "el día no se cerró por preventas sin finalizar",
    cuerpo: (preventas.length === 1 ? "Quedó una preventa guardada" : `Quedaron ${preventas.length} preventas guardadas`)
      + (lista ? ` (${lista})` : "") + ". Puede ser dinero que ya está en la caja y todavía no es venta. "
      + "Finalízala o elimínala y cierra el día.",
    motivo: "preventas_sin_finalizar", datos: { preventas },
  };
};

// El ingreso en efectivo que no llegó a la caja (2026-11-16): `hacer-corte-caja`
// ya intentó mandarlo y no entró. Sin él, el cierre dejaría plata en el cajón que
// la caja no cuenta, y después del cierre ya no se puede mandar.
const avisoDeIngresos = (ingresos: PendienteDeCaja[]): Aviso => {
  // El mismo texto del freno del corte: dice qué es y dónde se resuelve.
  return {
    titulo: "el día no se cerró: hay dinero sin confirmar con la caja",
    cuerpo: avisoSinCaja(ingresos, "dia"),
    motivo: "ingresos_sin_caja", datos: { ingresos },
  };
};

// La caja no contestó un corte anterior y no se pudo comprobar si salió
// (2026-12-26). El cron insiste cada 10 minutos, y cada vez vuelve a revisarlo.
const avisoSinVerificar = (error: string): Aviso => ({
  titulo: "el día no se ha cerrado: falta comprobar un corte",
  cuerpo: "La caja no confirmó el último corte y no se sabe si salió. El portal sigue revisando. "
    + "Si el día no se cierra, revisa en la caja los cortes de hoy y avisa a Soporte.",
  motivo: "corte_sin_verificar", datos: { error },
});

// deno-lint-ignore no-explicit-any
async function avisarSupervision(supabase: any, sala: number, fecha: string, aviso: Aviso) {
  const { data: roles, error: eRoles } = await supabase.from("roles").select("id").in("name", SUPERVISION);
  if (eRoles || !roles?.length) {
    console.error(`[cierre-automatico-caja] sala=${sala} cargos de supervisión: ${eRoles?.message ?? "ninguno"}`);
    return;
  }
  const ids = roles.map((r: { id: number }) => r.id).join(",");
  const { data: gente, error: eGente } = await supabase.from("employees").select("id")
    .eq("status", "ACTIVO").or(`role_id.in.(${ids}),secondary_role_id.in.(${ids})`)
    .or("tipo_ficha.is.null,tipo_ficha.eq.empleado");
  if (eGente || !gente?.length) {
    console.error(`[cierre-automatico-caja] sala=${sala} supervisión: ${eGente?.message ?? "nadie activo"}`);
    return;
  }
  // Sin el nombre el aviso sale igual, con «Una sala»: no se pierde por un rótulo.
  const { data: suc, error: eSuc } = await supabase.from("branches").select("name").eq("id", sala).maybeSingle();
  if (eSuc) console.error(`[cierre-automatico-caja] sala=${sala} nombre: ${eSuc.message}`);
  const { error } = await supabase.rpc("notify_employees", {
    p_recipients: gente.map((e: { id: string }) => e.id), p_type: "DIA_SIN_CIERRE",
    p_title: `${suc?.name ?? "Una sucursal"}: ${aviso.titulo}`,
    p_body: aviso.cuerpo,
    p_link: "/cortes", p_metadata: { origen: "cierre-automatico", motivo: aviso.motivo, fecha, ...aviso.datos },
    p_push: true, p_branch_id: sala,
  });
  if (error) console.error(`[cierre-automatico-caja] sala=${sala} aviso a supervisión: ${error.message}`);
}

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (c: unknown, status = 200) => new Response(JSON.stringify(c), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

  if (!requireInvokeSecret(req, "fiscal")) return json({ ok: false, error: "UNAUTHORIZED" }, 401);

  try {
    const body = await req.json().catch(() => ({}));
    const simular = body.simular === true;
    const soloSala = body.sala != null ? Number(body.sala) : null;

    const url = Deno.env.get("SUPABASE_URL")!;
    const servicio = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const secreto = secretoDeCircuito("fiscal")!;
    const supabase = createClient(url, servicio);

    const { data: decisiones, error } = await supabase.rpc("caja_cierre_automatico_salas");
    // Sin la lista no se sabe qué cerrar: se falla en voz alta, no se da por
    // «nada que hacer».
    if (error) throw new Error(`consultando las salas: ${error.message}`);

    const anotar = async (d: Decision, resultado: "cerrado" | "no_cerrado", extra: {
      motivo?: string | null; erp_corte_id?: number | null; detalle?: Record<string, unknown>;
    }) => {
      if (simular) return;
      const { error: errAnotar } = await supabase.rpc("caja_cierre_automatico_anotar", {
        p_branch_id: d.branch_id, p_fecha: d.fecha, p_resultado: resultado,
        p_motivo: extra.motivo ?? null, p_erp_corte_id: extra.erp_corte_id ?? null,
        p_corte_hora: d.corte_hora ?? null, p_falta: d.falta ?? null,
        p_detalle: { cierre: d.cierre, ...(extra.detalle ?? {}) },
      });
      // No se lanza: si el Z ya salió, lo que se pierde es el rastro, no el
      // cierre. Queda en el log, que es lo que mira quien investigue.
      if (errAnotar) console.error(`[cierre-automatico-caja] sala=${d.branch_id} no se pudo anotar: ${errAnotar.message}`);
    };

    const resultados: unknown[] = [];

    // En serie: el sistema de la caja no aguanta dos sesiones a la vez sobre
    // sus pantallas de ruta fija, y en una noche normal no hay ninguna.
    for (const d of (decisiones ?? []) as Decision[]) {
      if (soloSala != null && d.branch_id !== soloSala) continue;

      // La SONDA: `simular` con una sala llama a `hacer-corte-caja` aunque el
      // juez diga que no, para probar la puerta entre las dos a cualquier hora.
      // No emite nada: allá también va `simular`, y el juez la rechaza igual.
      const sonda = simular && soloSala != null;

      if (!sonda && SIN_NOVEDAD.has(String(d.motivo))) {
        resultados.push({ sala: d.branch_id, motivo: d.motivo });
        continue;
      }

      if (!sonda && !d.procede) {
        await anotar(d, "no_cerrado", { motivo: d.motivo });
        resultados.push({ sala: d.branch_id, cerrado: false, motivo: d.motivo });
        continue;
      }

      const r = await fetch(`${url}/functions/v1/hacer-corte-caja`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${servicio}`,
          "x-cierre-automatico": secreto,
        },
        body: JSON.stringify({ sala: d.branch_id, tipo: "Z", efectivo: 0, automatico: true, simular }),
        signal: AbortSignal.timeout(140_000),
      });
      const z = await r.json().catch(() => null) as Record<string, unknown> | null;

      if (simular) {
        resultados.push({ sala: d.branch_id, simulado: true, status: r.status, respuesta: z });
        continue;
      }

      if (z?.ok === true && z?.id_corte) {
        await anotar(d, "cerrado", {
          erp_corte_id: Number(z.id_corte),
          detalle: { z_hora: horaSV(), aviso: z.aviso ?? null },
        });
        console.log(`[cierre-automatico-caja] sala=${d.branch_id} Z ${z.id_corte} emitido`);
        resultados.push({ sala: d.branch_id, cerrado: true, z: z.id_corte, aviso: z.aviso ?? null });
        continue;
      }

      // El día ya tenía su Z en el sistema de la caja y el portal todavía no
      // lo había visto: no hay nada que anotar, ya cerró alguien.
      // Lo mismo si el juez, preguntado otra vez, ya ve el Z o una caja cerrada.
      if (z?.ya_estaba === true || (z?.no_procede === true && SIN_NOVEDAD.has(String(z.motivo)))) {
        resultados.push({ sala: d.branch_id, motivo: "ya_tiene_z" });
        continue;
      }

      /* ── UNA PREVENTA SIN FINALIZAR (2026-10-28) ───────────────────────
       * «sí, que frene y notifique a supervisor» (usuario). Puede ser dinero
       * que ya está en el cajón y todavía no es venta: el día queda abierto y
       * supervisión se entera AHORA, no a las 7:00. El cron corre cada 10
       * minutos, así que se avisa sólo la primera vez de la noche. */
      if (z?.preventas_pendientes === true) {
        const preventas = Array.isArray(z.preventas) ? z.preventas as
          { referencia: string; cliente: string; total: number }[] : [];
        const { data: previo, error: errPrevio } = await supabase.from("caja_cierres_automaticos")
          .select("motivo").eq("branch_id", d.branch_id).eq("fecha", d.fecha).maybeSingle();
        if (errPrevio) console.error(`[cierre-automatico-caja] sala=${d.branch_id} leyendo lo anotado: ${errPrevio.message}`);
        await anotar(d, "no_cerrado", {
          motivo: "preventas_sin_finalizar", detalle: { preventas, error: z.error ?? null },
        });
        if (!errPrevio && previo?.motivo !== "preventas_sin_finalizar") {
          await avisarSupervision(supabase, d.branch_id, d.fecha, avisoDePreventas(preventas));
        }
        resultados.push({ sala: d.branch_id, cerrado: false, motivo: "preventas_sin_finalizar", preventas });
        continue;
      }

      /* ── UN INGRESO QUE NO LLEGÓ A LA CAJA (2026-11-16) ────────────────
       * Mismo trato que la preventa: `hacer-corte-caja` ya intentó mandarlo y
       * no entró, así que el día queda abierto y supervisión se entera la
       * primera vez de la noche. El cron vuelve a intentarlo a los 10 minutos,
       * y en cada intento `hacer-corte-caja` lo vuelve a mandar. */
      if (z?.ingresos_sin_caja === true) {
        const ingresos = Array.isArray(z.ingresos) ? z.ingresos as PendienteDeCaja[] : [];
        const { data: previo, error: errPrevio } = await supabase.from("caja_cierres_automaticos")
          .select("motivo").eq("branch_id", d.branch_id).eq("fecha", d.fecha).maybeSingle();
        if (errPrevio) console.error(`[cierre-automatico-caja] sala=${d.branch_id} leyendo lo anotado: ${errPrevio.message}`);
        await anotar(d, "no_cerrado", {
          motivo: "ingresos_sin_caja", detalle: { ingresos, error: z.error ?? null },
        });
        if (!errPrevio && previo?.motivo !== "ingresos_sin_caja") {
          await avisarSupervision(supabase, d.branch_id, d.fecha, avisoDeIngresos(ingresos));
        }
        resultados.push({ sala: d.branch_id, cerrado: false, motivo: "ingresos_sin_caja", ingresos });
        continue;
      }

      /* ── HAY UN CORTE EN CURSO (2026-12-26) ────────────────────────────
       * Si alguien está cortando ahora, se vuelve a intentar a los 10 minutos
       * y no hay nada que avisar. Si es uno del que no se sabe si salió,
       * supervisión se entera la primera vez de la noche. */
      if (z?.corte_en_curso === true) {
        const motivo = z.motivo === "en_curso" ? "corte_en_curso" : "corte_sin_verificar";
        const { data: previo, error: errPrevio } = await supabase.from("caja_cierres_automaticos")
          .select("motivo").eq("branch_id", d.branch_id).eq("fecha", d.fecha).maybeSingle();
        if (errPrevio) console.error(`[cierre-automatico-caja] sala=${d.branch_id} leyendo lo anotado: ${errPrevio.message}`);
        await anotar(d, "no_cerrado", { motivo, detalle: { error: z.error ?? null } });
        if (motivo === "corte_sin_verificar" && !errPrevio && previo?.motivo !== motivo) {
          await avisarSupervision(supabase, d.branch_id, d.fecha, avisoSinVerificar(String(z.error ?? "")));
        }
        resultados.push({ sala: d.branch_id, cerrado: false, motivo });
        continue;
      }

      const motivo = z?.turno_parado === true ? "turno_parado"
        : z?.no_procede === true ? String(z.motivo ?? "no_procede")
        : "fallo_al_emitir";
      await anotar(d, "no_cerrado", {
        motivo, detalle: { status: r.status, error: z?.error ?? null },
      });
      console.error(`[cierre-automatico-caja] sala=${d.branch_id} no se cerró (${motivo}): ${z?.error ?? r.status}`);
      resultados.push({ sala: d.branch_id, cerrado: false, motivo, error: z?.error ?? null });
    }

    return json({ ok: true, simulado: simular, resultados });
  } catch (e) {
    console.error("[cierre-automatico-caja]", e);
    return json({ ok: false, error: (e as Error)?.message ?? String(e) }, 500);
  }
});
