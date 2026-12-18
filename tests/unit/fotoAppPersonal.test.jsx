import { describe, it, expect, vi } from 'vitest';
import React from 'react';
import { render, waitFor, cleanup } from '@testing-library/react';

// La app del personal pintaba una `photo` firmada al arrancar, y la firma vence
// a las 12 h aunque la app siga abierta: el almacén contestaba 400 sobre
// archivos que existen (registros del 17-18 dic 2026). El Avatar de la app
// ahora vuelve la firmada a su forma cruda con `sinFirma` y la firma de nuevo
// con `useFotoFirmada`. Aquí, la misma expresión que usa
// `apps/mobile/componentes/Avatar.js`.
const firmar = vi.fn(async (urls) => new Map(urls.map((u) => [u, `${u}?token=nueva`])));
vi.mock('@nucleo/utils/storageFiles', async (orig) => ({
    ...(await orig()),
    signStorageUrls: (...a) => firmar(...a),
}));

import { sinFirma } from '@nucleo/utils/storageFiles';
import { useFotoFirmada } from '@nucleo/hooks/useFotoFirmada';

const BASE = 'https://x.supabase.co/storage/v1/object';
const CRUDA = `${BASE}/public/empleados/ana/foto_perfil/1.png`;
const VENCIDA = `${BASE}/sign/empleados/ana/foto_perfil/1.png?token=vieja`;

function FotoDeLaApp({ fila, emp }) {
    const src = useFotoFirmada(sinFirma(fila?.photo_url || fila?.photo || emp?.photo_url || emp?.photo || null));
    return src ? <img alt="" src={src} /> : <span>inicial</span>;
}

describe('sinFirma', () => {
    it('vuelve cruda la firma de un bucket privado', () => {
        expect(sinFirma(VENCIDA)).toBe(CRUDA);
    });

    it('deja como viene la cruda, la de un bucket público, la externa y el vacío', () => {
        for (const url of [CRUDA, `${BASE}/sign/product-photos/a.jpg?token=t`, 'https://otra/foto.jpg', null, undefined, '']) {
            expect(sinFirma(url)).toBe(url);
        }
    });
});

describe('la foto en la app del personal', () => {
    it('una dirección cruda se firma antes de pintarla', async () => {
        const c = render(<FotoDeLaApp emp={{ id: 1, name: 'Ana', photo: CRUDA }} />);
        expect(c.container.querySelector('img')).toBeNull();
        await waitFor(() => expect(c.container.querySelector('img')?.getAttribute('src')).toBe(`${CRUDA}?token=nueva`));
        cleanup();
    });

    it('una firma vieja no se pinta: se firma otra vez', async () => {
        const c = render(<FotoDeLaApp emp={{ id: 1, name: 'Ana', photo: VENCIDA }} />);
        await waitFor(() => expect(c.container.querySelector('img')).not.toBeNull());
        expect(c.container.querySelector('img').getAttribute('src')).not.toContain('token=vieja');
        cleanup();
    });

    it('con la ficha del equipo, manda la photo_url aunque photo traiga una firma', async () => {
        const c = render(<FotoDeLaApp fila={{ photo_url: CRUDA, photo: VENCIDA }} />);
        await waitFor(() => expect(c.container.querySelector('img')?.getAttribute('src')).toBe(`${CRUDA}?token=nueva`));
        cleanup();
    });
});
