import { describe, it, expect, vi } from 'vitest';

// `storageUrl` es un objeto URL en supabase-js: la versión vieja le pedía
// `replace` y lanzaba DESPUÉS de subir la foto (2026-12-21).
const upload = vi.fn(async () => ({ error: null }));
vi.mock('@nucleo/supabaseClient', () => ({
    supabase: { storageUrl: new URL('https://x.supabase.co/storage/v1'), storage: { from: () => ({ upload }) } },
}));

import { subirFotoDeReceta } from '@nucleo/data/bitacoras';

describe('subirFotoDeReceta', () => {
    it('sube la foto y devuelve su dirección, sin lanzar', async () => {
        const foto = new File(['x'], 'receta.jpg', { type: 'image/jpeg' });
        const { url, error } = await subirFotoDeReceta(foto, 4);
        expect(error).toBeNull();
        expect(upload).toHaveBeenCalledOnce();
        expect(url).toMatch(/\/storage\/v1\/object\/public\/recetas\/.+\.jpg$/);
        expect(url).not.toContain('undefined');
    });
});
