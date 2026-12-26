// «Confirmar precios por lote»: lo que comparten el portal y la app.
import { filtrar } from './busqueda';

const sinCeros = (c) => String(c ?? '').trim().replace(/^0+/, '');

/** Por código escaneado (exacto) o por nombre y lote. */
export function filtrarPorConfirmar(lista, texto) {
    const todos = lista ?? [];
    const q = String(texto ?? '').trim();
    if (!q) return todos;
    const c = sinCeros(q);
    const porCodigo = c.length >= 4 ? todos.filter((x) => sinCeros(x.codigo) === c) : [];
    return porCodigo.length ? porCodigo : filtrar(q, todos, (x) => [x.producto, x.lote]).resultados;
}

/** El motivo para devolver un precio confirmado: `{ motivo }` o `{ error }`. */
export function motivoDeDevolver(texto) {
    const motivo = String(texto ?? '').trim();
    return motivo.length < 3 ? { error: 'Escribe el motivo.' } : { motivo };
}

/** Lo escrito en «Otro»: `{ precio, nota }` o `{ error }`. */
export function otroPrecio({ precio, nota }) {
    const p = String(precio ?? '').trim().replace(',', '.');
    const n = String(nota ?? '').trim();
    if (!p && n.length < 3) return { error: 'Escribe el precio de la caja o una nota.' };
    if (p && !(/^\d+(\.\d{1,2})?$/.test(p) && Number(p) > 0 && Number(p) <= 9999)) return { error: 'Revisa el precio.' };
    return { precio: p ? Number(p) : null, nota: n || null };
}
