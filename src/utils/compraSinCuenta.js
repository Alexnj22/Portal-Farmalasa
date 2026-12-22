/**
 * Lo que la sucursal necesita saber de una reserva pagada SIN CUENTA en la app
 * de clientes (2026-12-21). Escrito una vez para el portal y la app.
 *
 * `reservas_de_sucursal` manda `compra_sin_cuenta`:
 *   { nombre, telefono, falta_confirmar, customer_id, nota }
 * y sólo en esas reservas. Sin el campo, todo sigue igual.
 */

/** Los datos de la compra, o `null` si la reserva no es de ésas. */
export function compraSinCuenta(r) {
    const c = r?.compra_sin_cuenta;
    if (!c) return null;
    return { nombre: c.nombre || r.cliente || null, telefono: c.telefono || r.telefono || null, faltaConfirmar: c.falta_confirmar === true };
}

/**
 * La fila con el nombre y el teléfono que la persona escribió al comprar. Los
 * de la ficha pueden ser de otra época, y a quien hay que llamar es a quien
 * pagó. Se hace al leer para que el WhatsApp, el aviso y la tarjeta digan lo mismo.
 */
export function conDatosDeLaCompra(r) {
    const c = compraSinCuenta(r);
    return c ? { ...r, cliente: c.nombre, telefono: c.telefono } : r;
}

/* Un 2x1 vendido sin cuenta es UNA promoción de cantidad 1 que entrega 2, y la
   base lo escribe al final del nombre: «… · 2x1: entregar 2 por cada una». Al
   final de una línea que se corta no se ve, y la sucursal entregaría 1. */
const PROMOCION = /\s*·\s*(\d+)x1: entregar\b.*$/;

/** `{ nombre, etiqueta, entregar }`, o `null` si el renglón no es una promoción. */
export function promocionDelRenglon(x) {
    const texto = String(x?.producto ?? '');
    const m = PROMOCION.exec(texto);
    // `lleva` es la columna de la reserva; la nota queda para una respuesta sin ella.
    const lleva = Number(x?.lleva ?? m?.[1] ?? 1);
    if (!(lleva > 1)) return null;
    return { nombre: m ? texto.slice(0, m.index) : texto, lleva, etiqueta: `${lleva}x1`, entregar: lleva * Math.max(1, Number(x.cantidad) || 1) };
}

/** Cuántas unidades de la presentación se entregan por cada una reservada: 2 en un 2x1, si no 1. */
export const llevaDelRenglon = (x) => promocionDelRenglon(x)?.lleva ?? 1;

/**
 * Unidades de la presentación que se entregan en total. Es la cuenta en que van
 * `traslado_llegaron` y `traslado_por_llegar`: un 2x1 de cantidad 2 espera 4.
 */
export const unidadesDelRenglon = (x) => Math.max(0, Number(x?.cantidad) || 0) * llevaDelRenglon(x);

/** El nombre del producto sin la nota de la promoción. */
export const nombreDelRenglon = (x) => promocionDelRenglon(x)?.nombre ?? x?.producto;

/** «2x1: entrega 2», con las unidades ya multiplicadas; vacío si no aplica. */
export function textoDeEntrega(x) {
    const p = promocionDelRenglon(x);
    return p ? `${p.etiqueta}: entrega ${p.entregar}` : '';
}

export const FALTA_CONFIRMAR = 'Falta confirmar el nombre del cliente';
