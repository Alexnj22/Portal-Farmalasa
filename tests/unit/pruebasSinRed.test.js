// La suite no puede hablar con la base real: su dirección sale de `vite.config.js`
// (`test.env`), no del `.env`. El 2026-12-23 llamó a la bitácora de producción.
import { describe, expect, it } from 'vitest';
import { SUPABASE_ANON_KEY, SUPABASE_URL } from '@plataforma/config';
import { supabase } from '@nucleo/supabaseClient';

describe('las pruebas no salen a la red', () => {
    it('la dirección y la llave son de mentira', () => {
        expect(SUPABASE_URL).toBe('https://pruebas.invalid');
        expect(SUPABASE_ANON_KEY).toBe('llave-de-mentira');
        expect(supabase.supabaseUrl).toBe('https://pruebas.invalid');
    });

    it('lo que se le pide a la base se contesta aquí, sin error ni reintentos', async () => {
        expect(await supabase.rpc('get_estados_de_personas', { p_ids: ['1'] })).toMatchObject({ data: null, error: null });
        expect(await supabase.from('products').select('id').limit(1)).toMatchObject({ data: null, error: null });
    });

    it('cualquier otra dirección falla sin intentarlo', async () => {
        await expect(fetch('http://localhost/impresion_dte/printik_pista.php')).rejects.toThrow('no salen a la red');
    });
});
