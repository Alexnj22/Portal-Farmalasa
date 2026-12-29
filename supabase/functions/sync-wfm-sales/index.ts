import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser } from "../_shared/security.ts";
import { sucursalesConCaja } from "../_shared/mapaDeSucursales.ts";
import { ERP_RAIZ } from "../_shared/erpBase.ts";

Deno.serve(async (req) => {
  const corsHeaders = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const responder = (body: unknown, status: number) => new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
  /* Entra al sistema de origen con las credenciales de la sala que se pida.
   * Hasta el 2026-10-02 bastaba con tener sesión —ni siquiera ser empleado
   * activo—. Ahora exige ver Sucursales, que es la pantalla que la llama
   * (TabStaff) y que hoy sólo tienen cargos de red; con alcance de una sala,
   * sólo la propia. Ver PLAN-ALCANCE-POR-SUCURSAL F4.
   *
   * 2026-10-29: `can_edit`, no `can_view`. Esta función tiene UN solo modo y
   * escribe: hace upsert del histórico de `branch_hourly_sales` (el botón
   * «Recargar el histórico de ventas» de TabStaff, que «reescribe el histórico
   * desde enero de 2025»). No hay lectura que el portal le pida sin editar.
   *
   * El upsert es incondicional sobre filas completas, que CLAUDE.md prohíbe en
   * syncs RECURRENTES. Ésta no lo es: ningún cron la llama (sólo el botón,
   * mes por mes con pausa de 3.5 s), así que se deja así a propósito. */
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const quien = await requireActiveEmployeeUser(req, admin);
  if (!quien) return responder({ error: "UNAUTHORIZED" }, 401);
  const permiso = await permisoDeModulo(admin, quien.id, "branches", "can_edit");
  if (permiso.roto) return responder({ error: permiso.roto }, 503);
  if (!permiso.puede) return responder({ error: "No tienes permiso para recargar el histórico de ventas de las sucursales." }, 403);

  try {
    const { branchId, fechaI, fechaF } = await req.json();

    if (!branchId) throw new Error("branchId es obligatorio.");
    if (!permiso.alcanceTodo && Number(permiso.emp?.branch_id) !== Number(branchId)) {
      return responder({ error: "Solo puedes recargar tu propia sucursal." }, 403);
    }

    // Credentials come from Supabase Secrets (ERP_BRANCH_MAP), never from the client
    const creds = (await sucursalesConCaja(admin, Number(branchId))).find((e) => e.branchId === Number(branchId));
    if (!creds) throw new Error(`No hay credenciales ERP configuradas para branchId ${branchId}.`);

    const { username, password } = creds;

    // Usar offset de El Salvador (UTC-6)
    const tzOffset = -6 * 60 * 60 * 1000;
    const hoyCST = new Date(Date.now() + tzOffset).toISOString().split("T")[0];
    const startDate = fechaI || hoyCST;
    const endDate = fechaF || hoyCST;

    // 1. LOGIN
    const loginForm = new URLSearchParams();
    loginForm.append("username", username);
    loginForm.append("password", password);
    loginForm.append("m", "1");

    const loginRes = await fetch(`${ERP_RAIZ}/login.php`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: loginForm.toString(),
      redirect: "manual",
      signal: AbortSignal.timeout(20_000),
    });

    const sessionCookie = loginRes.headers.get("set-cookie")?.split(";")[0];
    if (!sessionCookie) throw new Error("Fallo de autenticación en el ERP.");

    // 2. PETICIÓN JSON (Usando startDate y endDate calculados)
    const jsonUrl = `${ERP_RAIZ}/ventas_vendedor_hora_json.php?fini=${startDate}&ffin=${endDate}`;
    const dataRes = await fetch(jsonUrl, {
      method: "GET",
      headers: { "Cookie": sessionCookie },
      signal: AbortSignal.timeout(30_000),
    });

    const payload = await dataRes.json();
    if (!payload.datos || !Array.isArray(payload.datos)) {
      // Si no hay datos hoy, simplemente respondemos éxito con 0 procesados
      return new Response(JSON.stringify({ success: true, processed: 0 }), {
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    // 3. PROCESAMIENTO
    const hourlyBuckets: Record<string, { branch_id: unknown; sale_date: string; sale_hour: number; total_sales: number; transaction_count: number }> = {};
    // deno-lint-ignore no-explicit-any
    payload.datos.forEach((item: any) => {
      const [day, month, year] = item.fecha.split('-');
      const sale_date = `${year}-${month}-${day}`;

      const timeMatch = item.hora.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
      if (!timeMatch) return;

      let hour = parseInt(timeMatch[1], 10);
      const ampm = timeMatch[3].toUpperCase();
      if (ampm === "PM" && hour < 12) hour += 12;
      if (ampm === "AM" && hour === 12) hour = 0;

      const key = `${sale_date}_${hour}`;
      if (!hourlyBuckets[key]) {
        hourlyBuckets[key] = {
          branch_id: branchId,
          sale_date,
          sale_hour: hour,
          total_sales: 0,
          transaction_count: 0
        };
      }
      hourlyBuckets[key].total_sales += parseFloat(item.total) || 0;
      hourlyBuckets[key].transaction_count += parseInt(item.cantidad) || 0;
    });

    // 4. UPSERT
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    const inserts = Object.values(hourlyBuckets);
    if (inserts.length > 0) {
      const { error } = await supabase
        .from('branch_hourly_sales')
        .upsert(inserts, { onConflict: 'branch_id,sale_date,sale_hour' });
      
      if (error) throw error;
    }

    return new Response(JSON.stringify({ 
      success: true, 
      processed: inserts.length,
      range: { startDate, endDate } 
    }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });

  } catch (error) {
    return new Response(JSON.stringify({ error: (error as Error).message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400,
    });
  }
});