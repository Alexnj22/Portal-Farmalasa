import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, waitFor, cleanup } from '@testing-library/react';

// La foto «pública» de un bucket privado da 400 si se pinta tal cual
// (2026-12-18). El hook la firma; mientras tanto, nada (las iniciales).
const firmar = vi.fn(async (urls) => new Map(urls.map((u) => [u, `${u}?token=firmada`])));
vi.mock('@nucleo/utils/storageFiles', async (orig) => ({
    ...(await orig()),
    signStorageUrls: (...a) => firmar(...a),
}));

import { useFotoFirmada } from '@nucleo/hooks/useFotoFirmada';

function Foto({ url }) {
    const src = useFotoFirmada(url);
    return src ? <img alt="" src={src} /> : <span>inicial</span>;
}

const CRUDA = 'https://x.supabase.co/storage/v1/object/public/empleados/ana.webp';

describe('useFotoFirmada', () => {
    it('no pinta la cruda de un bucket privado: espera la firmada', async () => {
        const c = render(<Foto url={CRUDA} />);
        expect(c.container.querySelector('img')).toBeNull();
        await waitFor(() => expect(c.container.querySelector('img')?.getAttribute('src')).toBe(`${CRUDA}?token=firmada`));
        cleanup();
    });

    it('la misma foto se firma una sola vez', async () => {
        firmar.mockClear();
        const c = render(<><Foto url={CRUDA} /><Foto url={CRUDA} /></>);
        await waitFor(() => expect(c.container.querySelectorAll('img').length).toBe(2));
        expect(firmar).not.toHaveBeenCalled(); // ya quedó firmada en la prueba anterior
        cleanup();
    });

    it('una ya firmada, de bucket público o externa se pinta como viene', () => {
        for (const url of [
            'https://x.supabase.co/storage/v1/object/sign/empleados/a.webp?token=t',
            'https://x.supabase.co/storage/v1/object/public/product-photos/a.jpg',
            'https://otra/foto.jpg',
        ]) {
            const c = render(<Foto url={url} />);
            expect(c.container.querySelector('img').getAttribute('src')).toBe(url);
            cleanup();
        }
    });

    it('una firma guardada de hace más de 6 h no se pinta: espera la nueva', async () => {
        const carla = 'https://x.supabase.co/storage/v1/object/public/empleados/carla.webp';
        const c = render(<Foto url={carla} />);
        await waitFor(() => expect(c.container.querySelector('img')?.getAttribute('src')).toBe(`${carla}?token=firmada`));
        cleanup();

        // Al volver a montar dentro de las 6 h sale al instante, sin parpadeo.
        const r = render(<Foto url={carla} />);
        expect(r.container.querySelector('img')?.getAttribute('src')).toBe(`${carla}?token=firmada`);
        cleanup();

        // Una pestaña abierta desde la noche: la firma de ayer ya venció.
        const ahora = Date.now();
        const reloj = vi.spyOn(Date, 'now').mockReturnValue(ahora + 7 * 3_600_000);
        firmar.mockImplementationOnce(async (urls) => new Map(urls.map((u) => [u, `${u}?token=nueva`])));
        const d = render(<Foto url={carla} />);
        expect(d.container.querySelector('img')).toBeNull();
        await waitFor(() => expect(d.container.querySelector('img')?.getAttribute('src')).toBe(`${carla}?token=nueva`));
        reloj.mockRestore();
        cleanup();
    });

    it('si no se pudo firmar, quedan las iniciales y no la URL rota', async () => {
        firmar.mockImplementationOnce(async (urls) => new Map(urls.map((u) => [u, u])));
        const otra = 'https://x.supabase.co/storage/v1/object/public/empleados/beto.webp';
        const c = render(<Foto url={otra} />);
        await waitFor(() => expect(firmar).toHaveBeenCalled());
        await new Promise((r) => setTimeout(r, 0));
        expect(c.container.querySelector('img')).toBeNull();
        cleanup();
    });
});
