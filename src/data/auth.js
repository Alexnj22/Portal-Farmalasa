// Bloque 6.A — capa de datos, entidad "auth". Extraído de
// AuthContext.jsx (loginWithUsername): 1 llamada supabase.from(),
// crítica para el flujo de login — se preserva exacta (mismo .single(),
// mismo `select('*')`).
import { supabase } from '../supabaseClient';
import { anotar } from './audit';
import { mensajeAmigable } from '../utils/errorMessages';

/**
 * ¿Hay una sesión con la que pedir? La renueva si hace falta. Sin ella, una
 * petición sale sin firma y la base la rechaza: para lo que corre solo (un
 * temporizador, el latido) es mejor no pedir nada. Nunca lanza.
 */
export async function haySesion() {
    try {
        const { data, error } = await supabase.auth.getSession();
        return !error && Boolean(data?.session);
    } catch { return false; }
}

/**
 * Por qué falló un login con usuario y contraseña, en palabras para la persona.
 * Se llama SÓLO después de un `invalid_credentials`: Auth contesta lo mismo para
 * un usuario que no existe y para una contraseña equivocada, y el servidor lo
 * distingue con un tope de intentos por IP (ver `diagnosticarUsuario` en
 * `ensure_user_by_code`). Nunca lanza: si no puede averiguarlo, devuelve el
 * mensaje genérico — un diagnóstico caído no puede dejar a nadie sin respuesta.
 */
const GENERICO = 'Usuario o contraseña incorrectos.';
const MENSAJE_DE_ESTADO = {
    // «No existe» y «contraseña mala» dicen lo mismo a propósito (2026-11-22,
    // auditoría del login): distinguirlos le confirmaba a cualquiera, desde
    // afuera, qué usuarios existen. Los demás estados sólo los ve quien ya
    // escribió un usuario real y le dicen qué hacer.
    NO_EXISTE: GENERICO,
    CONTRASENA: GENERICO,
    INACTIVO: 'Usuario dado de baja.',
    BLOQUEADO: 'Usuario bloqueado.',
    SIN_ACCESO: 'Usuario sin acceso al portal.',
    CUENTA_DESALINEADA: 'Usuario mal configurado. Avisa a Soporte.',
    DEMASIADOS_INTENTOS: 'Demasiados intentos. Espera unos minutos.',
};

export async function motivoDeLoginFallido(usuario) {
    try {
        const { data, error } = await supabase.functions.invoke('ensure_user_by_code', {
            body: { diagnosticar_usuario: usuario },
        });
        return (!error && data?.ok && MENSAJE_DE_ESTADO[data.estado]) || GENERICO;
    } catch {
        return GENERICO;
    }
}

/**
 * El perfil de quien tiene la sesión abierta. UN solo camino para todos los
 * logins y para la recarga (PENDIENTES 15, 2026-10-28).
 *
 * Antes el login por usuario leía `employees_safe` y la recarga llamaba a esta
 * misma función del servidor, y daban usuarios distintos: `role` era el número
 * del cargo en uno y el nombre en el otro, y uno traía `email` y el otro no. El
 * menú pintaba el cargo en blanco hasta recargar, siete pedidos de Mín·Máx se
 * guardaron sin correo, y un anuncio para un cargo sólo lo habría visto quien
 * acababa de entrar. Además la vista traía ~100 columnas y tardaba ~0.9 s;
 * esto, ~0.34 s (registros de producción, 2026-10-28).
 *
 * Sin `code` en el cuerpo a propósito: con sesión, el servidor resuelve a la
 * persona por el id de la sesión e ignora lo que se le mande.
 */
export function leerMiPerfil() {
    return supabase.functions.invoke('ensure_user_by_code', { body: {} });
}

/**
 * Fija la contraseña de un empleado por su usuario (función del servidor que
 * exige permiso). Devuelve `{ data, error }` como `functions.invoke`.
 *
 * Es el ÚNICO camino para cambiar una contraseña (el autoservicio se quitó en
 * v2.1030.0), así que anota `CONTRASENA_RESTABLECIDA` cuando entra: quién la
 * restableció y a quién — nunca la contraseña. La anota esta función y no la
 * pantalla (D3, 2026-09-28): los dos formularios que la llaman la anotaban
 * cada uno por su lado, y la app la hereda sin tener que acordarse.
 */
export async function fijarContrasenaDeEmpleado(username, password, { employeeId = null } = {}) {
    const res = await supabase.functions.invoke('set-employee-password', { body: { username, password } });
    if (!res?.error && res?.data?.ok) {
        anotar('CONTRASENA_RESTABLECIDA', employeeId != null ? String(employeeId) : null, { usuario: username });
    }
    return res;
}

/** El usuario de la sesión actual (el de Supabase Auth), o null. */
export async function usuarioDeLaSesion() {
    const { data: { user } } = await supabase.auth.getUser();
    return user ?? null;
}

/**
 * Cambia la contraseña de quien tiene la sesión (primer ingreso) y RENUEVA el
 * token antes de devolver.
 *
 * Lo que decide «debe cambiarla» es `app_metadata.cambio_de_clave`, que viaja
 * DENTRO del JWT. Al escribir la contraseña el servidor quita la marca, pero el
 * token que ya tiene el navegador la sigue diciendo hasta que se renueve — y la
 * base bloquea los datos mientras el token diga `primer_acceso`. Sin el
 * `refreshSession()` la persona entraría a un portal que no le devuelve nada.
 *
 * Devuelve `{ error, reentrar, session }`:
 *   · `error` sin `reentrar` → la contraseña NO cambió (regla, red…).
 *   · `reentrar: true` → la contraseña SÍ cambió, pero no se pudo renovar la
 *     sesión: quien llama la cierra y pide entrar con la clave nueva.
 *
 * `must_change_password: false` se sigue escribiendo en `user_metadata`
 * porque `set-employee-password` lo lee para decidir si conserva la clave de
 * la persona. NO decide nada del lado del navegador.
 */
export async function cambiarMiContrasenaInicial(password) {
    const { error } = await supabase.auth.updateUser({ password, data: { must_change_password: false } });
    if (error) return { error, reentrar: false, session: null };
    try {
        const { data, error: errRenovar } = await supabase.auth.refreshSession();
        if (errRenovar || !data?.session) {
            return { error: errRenovar || new Error('SIN_SESION'), reentrar: true, session: null };
        }
        return { error: null, reentrar: false, session: data.session };
    } catch (e) {
        return { error: e, reentrar: true, session: null };
    }
}

/**
 * El cargo, el cargo secundario y la sala de la ficha propia — y nada más.
 *
 * Es la consulta más chica que contesta «¿me cambiaron de cargo o de sala?»
 * (2026-10-14). El perfil completo sale de `ensure_user_by_code`, que es una
 * función del servidor: preguntarle eso cada vez que alguien vuelve a la
 * pestaña costaría una invocación por vuelta. Ésta es una fila de la vista, y
 * sólo cuando contesta distinto se pide el perfil entero.
 *
 * Devuelve `null` si no pudo leer: quien llama no cambia nada en ese caso.
 */
export async function leerCargoYSalaPropios(employeeId) {
    if (!employeeId) return null;
    const { data, error } = await supabase
        .from('employees_safe')
        .select('role_id, secondary_role_id, branch_id')
        .eq('id', employeeId)
        .maybeSingle();
    if (error || !data) return null;
    /* La sala que hay que comparar es la EFECTIVA —la de un apoyo temporal
     * vigente, si lo hay—, que es la que trae el perfil. Con la de la ficha,
     * quien está de apoyo pedía el perfil completo cada vez que volvía a la
     * pestaña. Si la lectura falla no se afirma nada: sin fila no hay cambio. */
    const { data: salaApoyo, error: apoyoErr } = await supabase
        .rpc('sala_de_apoyo_vigente', { p_employee_id: employeeId });
    if (apoyoErr) return null;
    /* En los días del apoyo con cargo, el perfil es el del cargo que cubre y
     * nada más: así, al pasar la medianoche, volver a la pestaña trae los
     * permisos del día. */
    const { data: cargoApoyo, error: cargoErr } = await supabase
        .rpc('cargo_de_apoyo_vigente', { p_employee_id: employeeId });
    if (cargoErr) return null;
    /* Y la sala que eligió quien cubre varias (2026-11-11): misma precedencia
     * que `auth_yo()` y que el perfil — apoyo, sala elegida, ficha. */
    const { data: salaActiva, error: activaErr } = await supabase
        .rpc('sala_activa_vigente', { p_employee_id: employeeId });
    if (activaErr) return null;
    return {
        ...data,
        ...(salaApoyo == null && salaActiva != null && { branch_id: Number(salaActiva) }),
        ...(salaApoyo != null && { branch_id: Number(salaApoyo) }),
        ...(cargoApoyo != null && { role_id: Number(cargoApoyo), secondary_role_id: null }),
    };
}

/**
 * Elegir con qué sala se trabaja (quien cubre varias: el regente, el referente
 * de farmacovigilancia). `null` vuelve a la sede. La base valida que la sala
 * esté entre las que cubre y, desde la próxima consulta, los permisos «de su
 * sala» miran ésa. Devuelve `{ branchId, error }`.
 */
/** La base escribe en el `hint` por qué no se pudo elegir la sala. */
export const mensajeDeSala = (e) => e?.hint || mensajeAmigable(e);

export async function elegirSalaActiva(branchId) {
    const { data, error } = await supabase.rpc('elegir_sala_activa', {
        p_branch_id: branchId == null ? null : Number(branchId),
    });
    const r = /** @type {{ branch_id?: number } | null} */ (data);
    return { branchId: r?.branch_id ?? null, error };
}

/** Las salas que cubre una persona además de su sede («Áreas que cubre»). */
export async function leerSalasQueCubro(employeeId) {
    if (!employeeId) return { salas: [], error: null };
    const { data, error } = await supabase
        .from('employee_branches').select('branch_id').eq('employee_id', employeeId);
    if (error) return { salas: [], error };
    return { salas: (data || []).map((r) => Number(r.branch_id)), error: null };
}

/**
 * El latido de la sesión, con el número de este equipo. Si la base todavía no
 * conoce `p_equipo` (PGRST202), se repite sin él: sin latido, la sesión se
 * cierra sola. Cualquier otro error no se repite; el próximo latido lo cubre.
 */
export async function latirEnElServidor(clase, equipo) {
    const r = await supabase.rpc('touch_session', { p_device_class: clase, p_equipo: equipo });
    if (r.error?.code !== 'PGRST202') return r;
    return supabase.rpc('touch_session', { p_device_class: clase });
}

/**
 * «¿Olvidaste tu contraseña?» (2026-11-17), por `recuperar-contrasena`, que
 * va SIN sesión. Nunca lanzan: devuelven `{ ok, mensaje, … }` con el texto
 * para la persona.
 *
 * `pedirCodigoDeClave(usuario)` → `{ ok, canal: 'correo', reto, correo, minutos }`
 *   siempre, exista o no el usuario: el código va al correo de la ficha y, sin
 *   correo, se avisa a quien restablece contraseñas.
 * `cambiarClaveConCodigo(reto, codigo, nueva)` → `{ ok }` o `{ ok: false,
 *   mensaje, vencido }`; con `vencido`, hay que pedir otro código.
 */
async function llamarRecuperar(body) {
    try {
        const { data, error } = await supabase.functions.invoke('recuperar-contrasena', { body });
        // Un 4xx/5xx trae el mensaje en el cuerpo de la respuesta.
        if (error) {
            let cuerpo = null;
            try { cuerpo = await error.context?.json?.(); } catch { /* sin cuerpo */ }
            return cuerpo?.mensaje ? cuerpo : { ok: false, mensaje: mensajeAmigable(error, 'No hay conexión. Intenta de nuevo.') };
        }
        return data ?? { ok: false, mensaje: 'No se pudo completar. Intenta de nuevo.' };
    } catch (e) {
        return { ok: false, mensaje: mensajeAmigable(e, 'No hay conexión. Intenta de nuevo.') };
    }
}

export const pedirCodigoDeClave = (usuario) =>
    llamarRecuperar({ accion: 'pedir', usuario: String(usuario ?? '').toLowerCase().trim() });

export const cambiarClaveConCodigo = (reto, codigo, nueva) =>
    llamarRecuperar({ accion: 'canjear', reto, codigo: String(codigo ?? '').replace(/\D/g, ''), nueva });
