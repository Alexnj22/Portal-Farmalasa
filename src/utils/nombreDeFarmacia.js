/**
 * De qué marca es una sucursal y cómo se la nombra en las hojas de pedido y ante
 * el cliente.
 *
 * La Popular y las «Salud N» tienen marca propia. Sin marca propia: «Farmacia » y
 * el nombre. Bodega y Administración no son farmacias: se dicen tal cual y llevan
 * la marca de La Salud.
 *
 * Recibe el nombre de `branches.name`. No importa nada: también lo usan las
 * funciones del servidor.
 */
const limpio = (nombre) => String(nombre ?? '').trim();

/** @returns {'popular' | 'salud' | 'otra'} */
export function marcaDeFarmacia(nombre) {
    const n = limpio(nombre);
    if (/popular/i.test(n)) return 'popular';
    if (!n || /^((farmacia )?(la )?salud\b|bodega|admin)/i.test(n)) return 'salud';
    return 'otra';
}

/** @returns {string} */
export function nombreDeFarmacia(nombre) {
    const n = limpio(nombre);
    return marcaDeFarmacia(n) !== 'otra' || /^farmacia /i.test(n) ? n : `Farmacia ${n}`;
}
