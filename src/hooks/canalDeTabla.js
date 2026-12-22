import { supabase } from '../supabaseClient';

/**
 * UN canal de realtime por tabla (y filtro), compartido por todo lo que la mira
 * en esta pestaña (2026-12-21).
 *
 * Antes cada `useRefrescoEnVivo` abría el suyo: con el chat, la burbuja, el
 * número de sin leer y la bandeja eran TRES suscripciones a
 * `app_chat_conversaciones` por persona, y cada «está escribiendo» (una fila
 * que cambia cada 3 s) la base la decodificaba y la mandaba tres veces a cada
 * pantalla abierta. Ahora es una: el aviso llega una vez y se reparte acá.
 *
 * El tema lleva un número que nunca se repite: un canal que se está yendo
 * (`leave` en viaje) y uno nuevo con el mismo tema serían el mismo objeto para
 * `supabase.channel()`, y el nuevo quedaría colgado de uno que se cierra — sin
 * error y sin avisos (ver `useRefrescoEnVivo`).
 *
 * `escuchar(tabla, filtro, alCambiar, alReunir)` devuelve la función que suelta.
 * `alReunir` se llama cuando el canal se cae y se vuelve a unir: lo que pasó
 * mientras tanto no llega, y quien escucha decide si relee.
 */
const canales = new Map();   // clave → { canal, oyentes:Set, unido }
let serie = 0;

export function escucharTabla(tabla, filtro, alCambiar, alReunir) {
    const clave = filtro ? `${tabla}?${filtro}` : tabla;
    let entrada = canales.get(clave);
    if (!entrada) {
        serie += 1;
        const nueva = { oyentes: new Set(), unido: false, canal: null };
        /** @type {{ event: '*', schema: string, table: string, filter?: string }} */
        const config = { event: '*', schema: 'public', table: tabla };
        if (filtro) config.filter = filtro;
        nueva.canal = supabase
            .channel(`tabla-${clave}-${serie}`)
            .on('postgres_changes', config, (payload) => {
                nueva.oyentes.forEach((o) => o.alCambiar(payload));
            })
            .subscribe((estado) => {
                if (estado !== 'SUBSCRIBED') return;
                if (nueva.unido) nueva.oyentes.forEach((o) => o.alReunir?.());
                nueva.unido = true;
            });
        canales.set(clave, nueva);
        entrada = nueva;
    }
    const oyente = { alCambiar, alReunir };
    entrada.oyentes.add(oyente);
    const propia = entrada;
    return () => {
        propia.oyentes.delete(oyente);
        if (propia.oyentes.size > 0) return;
        if (canales.get(clave) === propia) canales.delete(clave);
        supabase.removeChannel(propia.canal);
    };
}

/** Para las pruebas: cuántos canales hay abiertos ahora. */
export const canalesAbiertos = () => canales.size;
