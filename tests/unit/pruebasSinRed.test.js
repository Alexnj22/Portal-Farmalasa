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
});
