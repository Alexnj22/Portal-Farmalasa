// Valida el límite de headcount (max_limit) del cargo antes de asignarlo.
// Lanza HEADCOUNT_LIMIT si la plaza ya está ocupada. Se usa en alta, edición,
// recontratación y acciones RRHH (PROMOTION/TRANSFER) para cerrar las vías
// laterales que antes solo validaban en UI.
export const assertHeadcountAvailable = (state, roleId, branchId, excludeEmployeeId = null) => {
    if (!roleId) return;
    const roleConfig = state.roles.find(r => String(r.id) === String(roleId));
    if (!roleConfig || roleConfig.max_limit >= 99) return;

    const occupants = state.employees.filter(e => {
        if (e.status !== 'ACTIVO') return false;
        if (excludeEmployeeId != null && String(e.id) === String(excludeEmployeeId)) return false;
        if (String(e.role_id) !== String(roleId)) return false;
        if (roleConfig.scope === 'BRANCH') {
            return String(e.branch_id ?? e.branchId) === String(branchId);
        }
        return true; // GLOBAL
    });

    if (occupants.length >= roleConfig.max_limit) {
        const names = occupants.map(o => o.name).join(', ');
        throw new Error(
            `HEADCOUNT_LIMIT: El cargo "${roleConfig.name}" ` +
            `ya tiene ${roleConfig.max_limit} ocupante(s): ${names}. ` +
            `No se puede asignar este cargo.`
        );
    }
};
