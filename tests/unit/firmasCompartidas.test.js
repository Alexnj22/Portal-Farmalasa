import { describe, it, expect, vi, beforeEach } from 'vitest';

// 2026-12-21: una pestaña firmó la misma foto de empleado 20 a 31 veces en
// 43 s. La misma clave comparte la petición en vuelo y la firma hecha se reusa.
const firmaUna = vi.fn(async (path, exp) => {
    await new Promise((r) => setTimeout(r, 5));
    return { data: { signedUrl: `https://x/firmada/${path}?exp=${exp}` }, error: null };
});
const firmaVarias = vi.fn(async (paths) => {
    await new Promise((r) => setTimeout(r, 5));
    return { data: paths.map((p) => ({ signedUrl: `https://x/lote/${p}` })), error: null };
});
vi.mock('@nucleo/supabaseClient', () => ({
    supabase: { storage: { from: () => ({ createSignedUrl: firmaUna, createSignedUrls: firmaVarias }) } },
}));

const { getSignedFileUrl, signStorageUrls, clearSignedUrlCache } = await import('@nucleo/utils/storageFiles');

const FOTO = 'https://x.supabase.co/storage/v1/object/public/empleados/ana.webp';
const OTRA = 'https://x.supabase.co/storage/v1/object/public/empleados/luis.webp';

describe('firmas compartidas', () => {
    beforeEach(() => { clearSignedUrlCache(); firmaUna.mockClear(); firmaVarias.mockClear(); });

    it('cinco avatares que se montan juntos piden una sola firma', async () => {
        const r = await Promise.all(Array.from({ length: 5 }, () => getSignedFileUrl(FOTO, 43200)));
        expect(firmaUna).toHaveBeenCalledTimes(1);
        expect(new Set(r).size).toBe(1);
    });

    it('la firma hecha se reusa después, mientras le quede plazo', async () => {
        await getSignedFileUrl(FOTO, 43200);
        await getSignedFileUrl(FOTO, 43200);
        await getSignedFileUrl(FOTO, 3600);
        expect(firmaUna).toHaveBeenCalledTimes(1);
    });

    it('si se pide un plazo mucho más largo, se firma de nuevo', async () => {
        await getSignedFileUrl(FOTO, 3600);
        await getSignedFileUrl(FOTO, 604800);
        expect(firmaUna).toHaveBeenCalledTimes(2);
    });

    it('dos lotes al mismo tiempo no firman dos veces la misma foto', async () => {
        const [a, b] = await Promise.all([signStorageUrls([FOTO, OTRA]), signStorageUrls([FOTO])]);
        const pedidos = firmaVarias.mock.calls.flatMap(([paths]) => paths);
        expect(pedidos.filter((p) => p === 'ana.webp')).toHaveLength(1);
        expect(a.get(FOTO)).toBe(b.get(FOTO));
        expect(b.get(FOTO)).toMatch(/lote\/ana\.webp/);
    });
});
