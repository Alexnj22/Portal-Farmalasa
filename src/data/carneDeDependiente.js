// El vencimiento del carné DIGITAL de dependiente de farmacia (2026-12-10).
//
// `leer-carne-dependiente` abre la ficha del Consejo (un PDF) y devuelve
// `{ vence, expedicion }`. No escribe: la fecha se guarda con la ficha
// (`carne_dependiente_vence`). Nunca lanza: devuelve `{ data, error }`, y quien
// llama deja escribir la fecha a mano si no se pudo leer.
import { supabase } from '../supabaseClient';

export async function leerVencimientoDelCarne(url) {
    try {
        const { data, error } = await supabase.functions.invoke('leer-carne-dependiente', { body: { url } });
        if (error) return { data: null, error };
        return { data: data?.vence ? data : null, error: data?.vence ? null : new Error('El carné no trae la fecha.') };
    } catch (error) {
        return { data: null, error };
    }
}
