// La ficha completa de un producto (2026-12-07): crear, cambiar sus datos,
// presentaciones y códigos. Todo pasa por la función `ficha-producto`, que
// escribe también en el sistema mientras siga conectado y lo verifica.
// Plan: docs/PLAN-FICHA-DE-PRODUCTO-2026-12-07.md.
import { supabase } from '../supabaseClient';

async function llamar(cuerpo) {
    const { data, error } = await supabase.functions.invoke('ficha-producto', { body: cuerpo });
    if (!error) return { data, error: null };
    let detalle = null;
    try { detalle = await error.context.json(); } catch { /* sin cuerpo */ }
    return { data: detalle, error: detalle?.error ?? 'No se pudo conectar. Revisa la conexión e intenta de nuevo.' };
}

/** Laboratorios, proveedores, tipos de presentación y categorías. */
export const opcionesDeFicha = () => llamar({ accion: 'opciones' });
/** La ficha viva del producto y sus códigos de más. */
export const verFicha = (productId) => llamar({ accion: 'ver', product_id: productId });
/** Qué falta y qué productos ya usan ese nombre o esos códigos. No escribe. */
export const revisarFicha = (productId, datos) => llamar({ accion: 'revisar', product_id: productId ?? undefined, datos });
/** Guarda los datos (y descripción, costo y código de cada presentación). */
export const guardarFicha = (productId, datos) => llamar({ accion: 'guardar', product_id: productId, datos });
/** Da de alta un producto con sus presentaciones y precios. */
export const crearProducto = (datos) => llamar({ accion: 'crear', datos });
/** `presentacion`: { id_presentacion, descripcion, unidades, costo, barcode, regular } */
export const agregarPresentacion = (productId, presentacion) =>
    llamar({ accion: 'presentacion_agregar', product_id: productId, presentacion });
export const ocultarPresentacion = (productId, idPrp, ocultar = true) =>
    llamar({ accion: 'presentacion_ocultar', product_id: productId, id_prp: idPrp, ocultar });
export const agregarCodigo = (productId, codigo, extra = {}) =>
    llamar({ accion: 'codigo_agregar', product_id: productId, codigo, ...extra });
export const quitarCodigo = (productId, id) => llamar({ accion: 'codigo_quitar', product_id: productId, id });
