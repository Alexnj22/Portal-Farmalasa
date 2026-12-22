import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ guardado: null, respuesta: null }));
vi.mock('../../apps/clientes/lib/almacen.js', () => ({
    leer: async () => h.guardado,
    guardar: async (_c, v) => { h.guardado = v; },
}));
vi.mock('../../apps/clientes/lib/api.js', () => ({ llamar: async () => h.respuesta }));
vi.mock('../../apps/clientes/lib/sesion.js', () => ({ useSesion: () => null }));

import { useInvitado } from '../../apps/clientes/lib/invitado.js';

const ver = async (respuesta) => { h.respuesta = respuesta; await useInvitado.getState().verDisponible(); return useInvitado.getState().disponible; };

describe('¿se ofrece comprar sin cuenta?', () => {
    beforeEach(() => { h.guardado = null; useInvitado.setState({ disponible: false }); });

    it('sólo con un sí del servidor', async () => {
        expect(await ver({ ok: true, sin_cuenta: true })).toBe(true);
        expect(await ver({ ok: true, sin_cuenta: false })).toBe(false);
    });
    it('un servidor que todavía no manda el campo es un no', async () => {
        useInvitado.setState({ disponible: true });
        expect(await ver({ ok: true, productos: [] })).toBe(false);
    });
    it('sin conexión queda lo último que se supo, también al volver a abrir', async () => {
        await ver({ ok: true, sin_cuenta: true });
        expect(await ver({ ok: false })).toBe(true);
        useInvitado.setState({ disponible: false });
        await useInvitado.getState().cargar();
        expect(useInvitado.getState().disponible).toBe(true);
    });
});
