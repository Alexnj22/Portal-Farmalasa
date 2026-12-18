// Shared security utilities for all Edge Functions

// ── CORS ─────────────────────────────────────────────────────────────────────
// `PORTAL_ORIGIN` admite VARIOS dominios separados por coma. En producción es
// uno solo y no cambia nada; en el entorno de pruebas conviven dev.farmasalud.lat
// y el enlace de Vercel de la rama que se esté probando.
const ALLOWED_ORIGINS = [
  ...(Deno.env.get("PORTAL_ORIGIN") ?? "").split(",").map((o) => o.trim()),
  "http://localhost:5173",
  "http://localhost:4173",
].filter(Boolean);

export function getCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("Origin") ?? "";
  const allowed = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0] ?? "";
  return {
    "Access-Control-Allow-Origin": allowed,
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
  };
}

// ── ADMIN INVOKE SECRET (for cron / internal calls without user session) ─────
// Reparto por circuito (2026-11-10). Un solo secreto abría las ~28 funciones
// de cron: quien lo tuviera podía mandar a Hacienda, escribir en el sistema de
// origen y disparar avisos a toda la red. Ahora cada cron manda el secreto de
// SU circuito (`SYNC_`, `FISCAL_`, `AVISOS_INVOKE_SECRET`, gemelos en el vault
// como `sync_invoke_secret`…), y la función que declara su circuito lo acepta.
// ADMIN_INVOKE_SECRET se sigue aceptando mientras dure la transición: lo usan
// también las llamadas entre funciones (hacer-corte-caja → sync-cortes-caja,
// cargar-compra-erp → sync-erp-purchases…). Retirarlo es el paso siguiente.
export type Circuito = "sync" | "fiscal" | "avisos";

export function secretoDeCircuito(circuito: Circuito): string | undefined {
  return Deno.env.get(`${circuito.toUpperCase()}_INVOKE_SECRET`);
}

// Paso 2 (2026-11-10, el mismo día): una función que declara su circuito acepta
// SOLO ese secreto. ADMIN_INVOKE_SECRET (rotado ese día) queda para las
// herramientas que se corren a mano y no declaran circuito (erp-csv-probe,
// backfill de proveedores…). Quien llama a otra función manda el secreto del
// circuito del DESTINO: `secretoDeCircuito("sync")`.
export function requireInvokeSecret(req: Request, circuito?: Circuito): boolean {
  const auth = req.headers.get("Authorization") ?? "";
  const secreto = circuito ? secretoDeCircuito(circuito) : Deno.env.get("ADMIN_INVOKE_SECRET");
  // Un secreto sin definir nunca abre: `Bearer undefined` no se compara.
  return !!secreto && auth === `Bearer ${secreto}`;
}

// ── JWT user validation (for calls from authenticated frontend users) ─────────
import { createClient } from "npm:@supabase/supabase-js@2";

// El cliente de la llave del servidor, como lo reciben las funciones. NO es
// `ReturnType<typeof createClient>`: `createClient` es genérica y su
// `ReturnType` la instancia con `Database = unknown`, o sea un cliente cuyo
// `.from()` devuelve filas `never` y que no acepta el `createClient(url, key)`
// sin tipos que arma cada función (`deno check`, 2026-10-24: 289 de los 365
// avisos de las edge functions salían de esa sola expresión).
//
// Y es una FORMA, no la clase `SupabaseClient`: las clases de supabase-js
// tienen miembros privados, o sea que son nominales, y hay funciones que la
// importan por `jsr:` o `esm.sh` —otra versión, otra copia de la clase— que no
// se podrían pasar acá aunque en runtime sean el mismo objeto. Del cliente se
// usan estas tres cosas; las filas son `any` igual que con un cliente sin tipos.
export type ClienteAdmin = {
  // deno-lint-ignore no-explicit-any
  from: (relacion: string) => any;
  // deno-lint-ignore no-explicit-any
  rpc: (fn: string, ...resto: any[]) => any;
  // deno-lint-ignore no-explicit-any
  auth: { getUser: (jwt?: string) => Promise<any> };
};

// El rol que DICE el token, sin verificar la firma: sirve sólo para no llamar a
// Auth cuando es seguro que no hay persona. Ante la duda (no se puede leer),
// contesta que sí, y decide Auth como siempre.
function tokenEsDePersona(token: string): boolean {
  const partes = token.split(".");
  if (partes.length !== 3) return false;
  try {
    const b64 = partes[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)));
    return payload?.role === "authenticated";
  } catch {
    return true;
  }
}

export async function requireAuthUser(req: Request) {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return null;
  const token = authHeader.replace("Bearer ", "").trim();
  if (!token) return null;
  // Sin sesión de persona no se le pregunta a Auth (2026-12-18). Antes del
  // login el portal llama con la llave anónima, y `getUser` con esa llave
  // contestaba 403 en cada intento: ~200 rechazos al día en los registros de
  // Auth, sin ningún efecto (la respuesta igual era «sin usuario»). Sólo se
  // salta cuando el token NO es de una persona: una llave que no es JWT, o un
  // JWT cuyo rol no es `authenticated`. Un JWT que dice ser de una persona
  // sigue yendo a Auth, que es quien lo verifica; esto nunca acepta más.
  if (!tokenEsDePersona(token)) return null;
  const url = Deno.env.get("SUPABASE_URL") ?? "";
  const anon = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const client = createClient(url, anon);
  const { data: { user }, error } = await client.auth.getUser(token);
  if (error || !user) return null;
  return user;
}

// ── CRON INVOKE SECRET (auditoría 2026-07: gate dedicado para funciones
// cron/internas que hasta ahora no validaban nada). Header propio
// (`x-cron-secret`, no Authorization) y secreto propio (`CRON_INVOKE_SECRET`,
// distinto de ADMIN_INVOKE_SECRET — ese ya está expuesto en texto plano en
// ~25 cron.job.command, ver AUDITORIA-2026-07.md) para no heredar esa
// exposición en el nuevo gate. ─────────────────────────────────────────────
export function checkCronSecret(req: Request): boolean {
  const secret = Deno.env.get("CRON_INVOKE_SECRET");
  if (!secret) return false; // secret not set → deny
  const header = req.headers.get("x-cron-secret") ?? "";
  return header === secret;
}

// ── Empleado activo real (auditoría 2026-07: requireAuthUser solo confirma
// que el JWT es válido, no que el empleado sigue activo — una cuenta dada
// de baja pero con un access token todavía no expirado pasaba igual).
// Requiere el cliente admin/service_role del caller para poder leer
// `employees` sin depender de sus policies RLS. ────────────────────────────
export interface ActiveEmployee {
  id: string;
  status: string;
  code: string;
  name: string;
}

export async function requireActiveEmployeeUser(
  req: Request,
  admin: ClienteAdmin,
): Promise<ActiveEmployee | null> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return null;
  const token = authHeader.replace("Bearer ", "").trim();
  if (!token) return null;

  const { data: { user }, error } = await admin.auth.getUser(token);
  if (error || !user) return null;

  const employee = await resolverEmpleadoPorCuenta(admin, user.id);
  if (!employee) return null;
  if (employee.status !== "ACTIVO") return null;

  return employee;
}

// ── Una persona, DOS identificadores (medido el 2026-08-14) ────────────────
// `employees.id` es la ficha; `auth.users.id` es la cuenta con la que entra, y
// para la mayoría del personal NO son el mismo valor: entran por una cuenta
// ligada en `employee_auth_accounts` —las `*@staff.local` que nacieron con el
// acceso por carné—. Buscar la ficha con `employees.id = auth.uid()` a secas
// devolvía cero filas para 33 de las 42 personas que usan el portal, y cada
// función traducía ese cero a «Sesión inválida o empleado inactivo»: un 401
// que culpa a la sesión cuando la sesión está bien y el empleado activo.
//
// Le pasaba a TODA función que valida con `requireActiveEmployeeUser` —envío y
// devolución de pedidos, traslados y movimientos de inventario, facturación,
// exportar compras—, y no se vio antes porque la única cuenta con la que se
// probó (QA Testing) es de las pocas donde los dos ids coinciden.
//
// Esto es lo mismo que hace `auth_employee_id()` en la base, incluido el orden:
// gana la ficha cuyo id ES el de la cuenta, y sólo si no hay se resuelve por la
// liga. Ver la regla «el portal tiene dos identidades por persona».
async function resolverEmpleadoPorCuenta(
  admin: ClienteAdmin,
  authUserId: string,
): Promise<ActiveEmployee | null> {
  const directo = await admin
    .from("employees")
    .select("id, status, code, name")
    .eq("id", authUserId)
    .limit(1);
  if (directo.error) return null;
  if (directo.data?.length) return directo.data[0] as ActiveEmployee;

  const liga = await admin
    .from("employee_auth_accounts")
    .select("employee_id")
    .eq("auth_user_id", authUserId)
    .limit(1);
  if (liga.error || !liga.data?.length) return null;

  const empleadoId = (liga.data[0] as { employee_id: string }).employee_id;
  const ligado = await admin
    .from("employees")
    .select("id, status, code, name")
    .eq("id", empleadoId)
    .limit(1);
  if (ligado.error || !ligado.data?.length) return null;

  return ligado.data[0] as ActiveEmployee;
}

// ── ERP Credentials (from Supabase Secrets, never hardcoded) ─────────────────
export interface ErpBranchEntry {
  branchId: number;
  erpId: number;
  username: string;
  password: string;
}

export interface ErpInvEntry {
  erpId: number;
  username: string;
  password: string;
  ubicaciones: { id: number; isVencidos: boolean }[];
}

export function getErpBranchMap(): ErpBranchEntry[] {
  const raw = Deno.env.get("ERP_BRANCH_MAP");
  if (!raw) throw new Error("ERP_BRANCH_MAP secret not configured in Supabase.");
  return JSON.parse(raw);
}

export function getErpInvMap(): ErpInvEntry[] {
  const raw = Deno.env.get("ERP_INV_BRANCH_MAP");
  if (!raw) throw new Error("ERP_INV_BRANCH_MAP secret not configured in Supabase.");
  return JSON.parse(raw);
}

export function getErpCredsByBranch(branchId: number): ErpBranchEntry | null {
  const map = getErpBranchMap();
  return map.find((e) => e.branchId === branchId) ?? null;
}

// ── El permiso de un módulo, leído UNA vez y bien ────────────────────────────
//
// Catorce edge functions repetían la misma pareja de consultas —`employees` para
// el rol, `role_permissions` para el módulo— y las veintidós descartaban el
// error. Todas terminaban igual:
//
//     const { data: perm } = await admin.from("role_permissions")…
//     if (perm?.can_edit !== true) return 403 "No tienes permiso"
//
// O sea que **una consulta que falla contesta «no tenés permiso»** a alguien que
// sí lo tiene. Y eso no es un mensaje aproximado: un permiso denegado se lee
// como una decisión —pedirlo, avisarle al jefe, esperar— y no como una falla que
// se reintenta, así que el mensaje equivocado manda a la persona por el camino
// equivocado y el problema real no se reporta nunca.
//
// Acá se lee una sola vez, y `roto` separa los dos casos. Quien llama contesta
// 503 si está roto y 403 sólo cuando de verdad no puede.
//
// Cubre las seis variantes que había: una acción o la otra, con o sin
// `secondary_role_id`, con o sin `system_role === "SUPERADMIN"`, y con o sin
// `scope === "ALL"`. Ninguna function necesita ya escribir la pareja a mano.
export interface PermisoModulo {
  /** Si puede hacer la acción pedida. `false` cuando de verdad no puede. */
  puede: boolean;
  /** Si su alcance es TODAS las sucursales (SUPERADMIN o `scope = 'ALL'`). */
  alcanceTodo: boolean;
  /**
   * La ficha, para el nombre del concepto y la sucursal propia. `branch_id` es
   * la sala EFECTIVA: la de un apoyo temporal vigente si lo hay, si no la de la
   * ficha — la misma regla que `auth_employee_branch_id()` en la base.
   */
  emp: {
    role_id: number | null;
    secondary_role_id: number | null;
    branch_id: number | null;
    first_names?: string | null;
    last_names?: string | null;
  } | null;
  /**
   * Por qué no se pudo AVERIGUAR. Distinto de `puede: false`, que es una
   * respuesta. Si viene con texto, la function tiene que contestar 503 y no 403.
   */
  roto: string | null;
}

export async function permisoDeModulo(
  admin: { from: (t: string) => any; rpc: (fn: string, args: Record<string, unknown>) => any },
  employeeId: string,
  modulo: string,
  accion: "can_view" | "can_edit" | "can_approve",
): Promise<PermisoModulo> {
  const vacio = { puede: false, alcanceTodo: false, emp: null };

  const { data: emp, error: empErr } = await admin
    .from("employees")
    .select("role_id, secondary_role_id, branch_id, first_names, last_names")
    .eq("id", employeeId).maybeSingle();
  if (empErr) {
    console.error(`[permisoDeModulo] employees (${modulo}/${accion}): ${empErr.message}`);
    return { ...vacio, roto: "No se pudo leer tu ficha de empleado." };
  }

  /* La sala de un APOYO TEMPORAL vigente reemplaza a la de la ficha mientras
   * dura (2026-11-06): quien está de apoyo en otra sala opera ESA caja, igual
   * que las policies, que preguntan por `auth_employee_branch_id()`. Si la
   * lectura falla se queda la de la ficha, que es el lado estricto: nunca le
   * abre una sala que no le toca, a lo sumo le niega la del apoyo. */
  let empEfectivo = emp;
  if (emp) {
    const { data: salaApoyo, error: apoyoErr } = await admin
      .rpc("sala_de_apoyo_vigente", { p_employee_id: employeeId });
    if (apoyoErr) {
      console.error(`[permisoDeModulo] sala_de_apoyo_vigente: ${apoyoErr.message}`);
    } else if (salaApoyo != null) {
      empEfectivo = { ...emp, branch_id: Number(salaApoyo) };
    }
  }

  /* Los DOS roles: el principal y el secundario.
   *
   * ⚠️ CAMBIO DE COMPORTAMIENTO, y deliberado. Seis de las funciones que ahora
   * usan este helper miraban SÓLO `role_id`: wfm-ai-scheduler,
   * export-purchase-dte-zip, los dos backfill, regularizar-dte y
   * sincronizar-fichas-clientes. O sea que a quien cubría otro puesto le
   * negaban lo que el resto del portal ya le concedía.
   *
   * El canon no es una opinión: `auth_has_module_permission` —la función que
   * usan TODAS las policies de RLS— concede por SUPERADMIN, por rol principal,
   * por rol secundario y por herencia de ausencia. Esas seis eran más estrictas
   * que la base, así que alinearlas es corregir la excepción, no ampliar el
   * permiso.
   *
   * Lo que este helper NO replica del canon es la cuarta rama,
   * `auth_hereda_por_ausencia`: quien cubre a alguien de vacaciones hereda su
   * permiso en la base y acá todavía no. Sigue siendo más estricto que el
   * canon, que es el lado seguro para equivocarse — pero está anotado porque es
   * una diferencia real y alguien la va a encontrar.
   */
  /* El apoyo que lleva cargo (2026-11-09): en sus días valen SÓLO los permisos
   * del cargo que cubre; los demás días, los de la ficha. Misma regla que
   * `auth_employee_role_id()`. Si no se puede leer, no se adivina. */
  let roles = [emp?.role_id, emp?.secondary_role_id].filter((r) => r != null);
  if (emp) {
    const { data: cargoApoyo, error: cargoErr } = await admin
      .rpc("cargo_de_apoyo_vigente", { p_employee_id: employeeId });
    if (cargoErr) {
      console.error(`[permisoDeModulo] cargo_de_apoyo_vigente: ${cargoErr.message}`);
      return { ...vacio, emp: empEfectivo ?? null, roto: "No se pudieron leer tus permisos." };
    }
    if (cargoApoyo != null) roles = [Number(cargoApoyo)];
  }
  const { data: permisos, error: permErr } = await admin
    .from("role_permissions")
    .select("can_view, can_edit, can_approve, scope")
    .in("role_id", roles.length ? roles : [-1])
    .eq("module_key", modulo);
  if (permErr) {
    console.error(`[permisoDeModulo] role_permissions (${modulo}/${accion}): ${permErr.message}`);
    return { ...vacio, emp: emp ?? null, roto: "No se pudieron leer tus permisos." };
  }

  const filas = (permisos ?? []) as Record<string, unknown>[];
  // La rama `system_role === "SUPERADMIN"` se retiró el 2026-08-28: era la llave
  // maestra que se saltaba el permiso por módulo, y la única ficha que la portaba
  // —la cuenta técnica del portal— se borró. Código muerto medido, no supuesto.
  // Lo que queda es el permiso del cargo, que es como decide el resto del portal.
  return {
    puede: filas.some((p) => p[accion] === true),
    alcanceTodo: filas.some((p) => p[accion] === true && p.scope === "ALL"),
    emp: (empEfectivo ?? null) as PermisoModulo["emp"],
    roto: null,
  };
}

/**
 * Los cargos y la sala que valen HOY para quien tiene un apoyo: los del apoyo
 * mientras dure, los de la ficha el resto de los días. Para las funciones que
 * leen el permiso a mano en vez de usar `permisoDeModulo`. Con `roto`, la
 * función tiene que contestar 503: no se adivina un permiso.
 */
export async function cargosYSalaDelDia(
  admin: { rpc: (fn: string, args: Record<string, unknown>) => any },
  employeeId: string,
  ficha: { role_id?: number | null; secondary_role_id?: number | null; branch_id?: number | null } | null | undefined,
): Promise<{ roles: number[]; branch_id: number | null; roto: string | null }> {
  const [cargo, sala] = await Promise.all([
    admin.rpc("cargo_de_apoyo_vigente", { p_employee_id: employeeId }),
    admin.rpc("sala_de_apoyo_vigente", { p_employee_id: employeeId }),
  ]);
  if (cargo.error || sala.error) {
    console.error(`[cargosYSalaDelDia] ${cargo.error?.message || sala.error?.message}`);
    return { roles: [], branch_id: null, roto: "No se pudieron leer tus permisos." };
  }
  const deLaFicha = [ficha?.role_id, ficha?.secondary_role_id].filter((r) => r != null).map(Number);
  return {
    roles: cargo.data != null ? [Number(cargo.data)] : deLaFicha,
    branch_id: sala.data != null ? Number(sala.data) : (ficha?.branch_id == null ? null : Number(ficha.branch_id)),
    roto: null,
  };
}

// ── ¿Puede quien llama tocar la CUENTA de esta persona? (2026-10-14) ─────────
//
// Cambiar la contraseña, renombrar el usuario, bloquear la cuenta o emitir un
// carné de papel son el mismo poder: abren —o cierran— la sesión de otro. Las
// cuatro funciones pedían sólo `staff_list.can_edit`, que tienen cargos de
// rango 3 (Supervisor/a de Ventas) y hasta la cuenta de pruebas (rango 0). O
// sea que cualquiera de ellos podía ponerle una contraseña conocida al Gerente
// General y entrar como él, sin aviso y sin dejar rastro.
//
// La regla: no se toca la cuenta de alguien con RANGO MAYOR al propio. El
// rango es el del organigrama (`rango_de_empleado`, el mayor de los dos
// cargos), el mismo que ya usa la base. Uno mismo siempre puede.
//
// Igual que `permisoDeModulo`, separa «no pude averiguarlo» (`roto`) de «no
// podés»: lo primero se reintenta, lo segundo es una decisión.
export async function puedeTocarCuentaDe(
  admin: { rpc: (fn: string, args: Record<string, unknown>) => any },
  callerId: string,
  targetId: string,
): Promise<{ puede: boolean; roto: string | null; rangoCaller?: number; rangoTarget?: number }> {
  if (callerId === targetId) return { puede: true, roto: null };
  const [a, b] = await Promise.all([
    admin.rpc("rango_de_empleado", { p_employee_id: callerId }),
    admin.rpc("rango_de_empleado", { p_employee_id: targetId }),
  ]);
  if (a.error || b.error) {
    const msg = a.error?.message || b.error?.message;
    console.error(`[puedeTocarCuentaDe] ${msg}`);
    return { puede: false, roto: "No se pudo comparar los cargos." };
  }
  const rangoCaller = Number(a.data ?? 0);
  const rangoTarget = Number(b.data ?? 0);
  return { puede: rangoTarget <= rangoCaller, roto: null, rangoCaller, rangoTarget };
}

// ── La firma de quien tocó una cuenta ────────────────────────────────────────
//
// Estas acciones las hace el servidor con la llave de servicio, así que el
// navegador no las anota: si no se anotan acá, no quedan en ningún lado. Un
// fallo al anotar NO deshace la acción (ya está hecha) pero se dice en el log.
export async function anotarAccionDeCuenta(
  admin: { from: (t: string) => any },
  quien: { id: string; name?: string | null },
  accion: string,
  sobre: string,
  detalle: Record<string, unknown> = {},
  severidad: "INFO" | "WARNING" | "CRITICAL" = "WARNING",
): Promise<void> {
  const { error } = await admin.from("audit_logs").insert({
    action: accion,
    target_id: sobre,
    user_id: quien.id,
    user_name: quien.name ?? null,
    source: "ADMIN_PANEL",
    severity: severidad,
    details: detalle,
  });
  if (error) console.error(`[anotarAccionDeCuenta] ${accion}: ${error.message}`);
}
