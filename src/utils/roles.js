// ── Resolver un cargo contra la tabla `roles` ────────────────────────────────
//
// Existe porque el portal venía cruzando cargos por comparación exacta de
// cadena —`roles.find(r => r.name === 'Regente de Enfermería')`— contra listas
// escritas a mano en los formularios. Medido el 2026-08-12 sobre las 24 filas
// reales: la tabla dice **«Regente de Enfermeria»**, sin tilde, y la lista del
// formulario la escribía **con** tilde. O sea que ese `find` devolvía
// `undefined` y el empleado se guardaba con `role_id: null` **sin lanzar, sin
// avisar y sin quedar en el log** — la misma familia que
// `feedback_sin_policy_de_update_el_write_devuelve_cero`: la escritura
// "funciona" y no hace lo que dice.
//
// Dos piezas, y las dos importan:
//
//   · `normalizarCargo` quita tildes, colapsa espacios y baja a minúsculas.
//     No es cosmética: la tabla tiene nombres con espacio al final
//     («Referente de Farmacovigilancia », id 9) y con tildes inconsistentes.
//     Comparar crudo es apostar a que nadie escribió el nombre dos veces.
//
//   · `buscarCargo` intenta la coincidencia EXACTA primero y sólo después la
//     normalizada. Ese orden importa: si algún día existieran dos cargos que
//     sólo se distinguen por un acento, el exacto gana y no se elige al otro
//     por accidente.
//
// La tolerancia es una red, no una excusa: lo correcto sigue siendo que la
// lista salga de la tabla. Ver `docs/planes-cerrados/PLAN-CATALOGOS-QUE-SON-SU-PROPIO-ROTULO.md`.

export function normalizarCargo(nombre) {
    return String(nombre ?? '')
        .normalize('NFD')
        // El rango de marcas diacríticas, con escapes: escrito con los
        // caracteres crudos es invisible en el editor y cualquiera lo borra sin
        // saber que lo borró.
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

/** Devuelve la fila de `roles` que corresponde al nombre, o `null`. */
export function buscarCargo(roles, nombre) {
    if (!nombre || !Array.isArray(roles)) return null;
    const exacto = roles.find(r => r?.name === nombre);
    if (exacto) return exacto;
    const norm = normalizarCargo(nombre);
    if (!norm) return null;
    return roles.find(r => normalizarCargo(r?.name) === norm) ?? null;
}

/**
 * Las opciones de un desplegable de cargo, tomadas de la TABLA.
 *
 * `nombresDeseados` describe la intención —qué cargos tiene sentido ofrecer
 * acá— y el texto que se muestra sale siempre de la fila real, así que el
 * valor elegido coincide con la base por construcción. Un nombre que no exista
 * en la tabla simplemente no se ofrece: es preferible una opción de menos que
 * una que al guardarse deja el cargo en nulo.
 */
export function opcionesDeCargo(roles, nombresDeseados) {
    const vistos = new Set();
    return nombresDeseados
        .map(n => buscarCargo(roles, n))
        .filter(fila => {
            if (!fila || vistos.has(fila.id)) return false;
            vistos.add(fila.id);
            return true;
        })
        .map(fila => ({ value: fila.name, label: fila.name }));
}

// ── La jerarquía REAL vive en `roles.parent_role_id` ────────────────────────
//
// El portal venía deduciendo el rango de una persona leyendo el TEXTO de su
// cargo: `getRoleWeight` en `StaffManagementView` hace `r.includes('JEFE')`,
// `r.includes('REGENTE')`, y devuelve un número escrito a mano. Funciona para
// ordenar una lista y se rompe el día que alguien crea un cargo cuyo nombre no
// contiene ninguna de esas palabras — que es exactamente
// «un rótulo no es una clave» (CLAUDE.md) aplicado al organigrama.
//
// La clave existe y está en la base: las 25 filas de `roles` forman un árbol de
// seis niveles por `parent_role_id`, y ya viaja al navegador —`fetchRoles`
// (`data/permissions.js`) la selecciona y el boot la guarda en el store—. O sea
// que preguntarle al árbol no cuesta una consulta más.
//
// El corte contra ciclos no es paranoia de más: `parent_role_id` es una FK a la
// misma tabla, así que nada en la base impide que dos cargos se apunten entre
// sí. Sin el `visto`, eso sería un cuelgue del navegador y no un dato raro.

/** Los ids de los cargos por encima de `roleId`, del inmediato al más alto. */
export function cadenaDeSuperiores(roles, roleId) {
    const porId = new Map((roles || []).map(r => [String(r?.id), r]));
    const cadena = [];
    const visto = new Set();
    let actual = porId.get(String(roleId));
    while (actual?.parent_role_id != null) {
        const padreId = String(actual.parent_role_id);
        if (visto.has(padreId)) break;
        visto.add(padreId);
        cadena.push(Number(actual.parent_role_id));
        actual = porId.get(padreId);
    }
    return cadena;
}

/**
 * A quién responde un cargo: su superior y, si tiene, el segundo jefe
 * (`secondary_parent_role_id`). «Jefe/a de Sala» o «X y también a Y»; `null` si nadie.
 */
export function respondeA(roles, roleId) {
    const porId = new Map((roles || []).map(r => [String(r?.id), r]));
    const cargo = porId.get(String(roleId));
    const nombres = [cargo?.parent_role_id, cargo?.secondary_parent_role_id]
        .map(id => (id == null ? null : porId.get(String(id))?.name))
        .filter(Boolean);
    return [...new Set(nombres)].join(' y también a ') || null;
}

/** El departamento de la empresa de un cargo. NO es `employees.department`, que es el del domicilio. */
export function departamentoDeCargo(roles, roleId) {
    return (roles || []).find(r => String(r?.id) === String(roleId))?.departamento?.nombre || null;
}

/**
 * Profundidad del cargo en el árbol. 0 es la raíz (Gerente General).
 *
 * `null` cuando el cargo no está en la tabla — y `null` NO es 0: un cargo
 * desconocido no es la raíz de la empresa. Quien ordene con esto tiene que
 * decidir dónde va lo desconocido, y hacerlo explícito.
 */
export function nivelDeCargo(roles, roleId) {
    if (roleId == null) return null;
    const existe = (roles || []).some(r => String(r?.id) === String(roleId));
    if (!existe) return null;
    return cadenaDeSuperiores(roles, roleId).length;
}
