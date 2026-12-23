// Quien llega al producto por un enlace y agrega al carrito queda comprando
// sin cuenta, sólo si la compra sin cuenta está encendida (2026-12-22).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ token: null, llamar: vi.fn(), guardar: vi.fn() }));
vi.mock('../../apps/clientes/lib/almacen', () => ({ guardar: h.guardar, leer: async () => null }));
vi.mock('../../apps/clientes/lib/api', () => ({ llamar: h.llamar }));
vi.mock('../../apps/clientes/lib/sesion', () => ({ useSesion: { getState: () => ({ token: h.token }) } }));

const { useInvitado } = await import('../../apps/clientes/lib/invitado');
const entrar = async () => { await useInvitado.getState().entrarSiSePuede(); return useInvitado.getState().activo; };

describe('entrarSiSePuede', () => {
  beforeEach(() => { h.token = null; h.llamar.mockReset(); useInvitado.setState({ activo: false, disponible: false }); });

  it('le pregunta al servidor y, encendida, entra', async () => {
    h.llamar.mockResolvedValue({ ok: true, sin_cuenta: true });
    expect(await entrar()).toBe(true);
  });
  it('apagada o sin respuesta, no entra', async () => {
    h.llamar.mockResolvedValue({ ok: true });
    expect(await entrar()).toBe(false);
    h.llamar.mockRejectedValue(new Error('sin conexión'));
    expect(await entrar()).toBe(false);
  });
  it('con sesión no toca nada', async () => {
    h.token = 'x'; useInvitado.setState({ disponible: true });
    expect(await entrar()).toBe(false);
    expect(h.llamar).not.toHaveBeenCalled();
  });
});
