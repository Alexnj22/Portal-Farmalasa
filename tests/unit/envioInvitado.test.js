// No pagar dos veces una compra sin cuenta (2026-12-21): la clave sobrevive a la
// pantalla y a cerrar la app, y sólo cambia cuando se sabe en qué quedó.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const llavero = new Map();
const almacen = new Map();
const llamar = vi.fn();
let hayEspacio = true;
vi.mock('../../apps/clientes/lib/llavero', () => ({
  HAY_LLAVERO: true,
  leerSecreto: async (k) => JSON.parse(llavero.get(k) ?? 'null'),
  guardarSecreto: async (k, v) => { if (!hayEspacio) return false; if (v == null) llavero.delete(k); else llavero.set(k, JSON.stringify(v)); return true; },
}));
vi.mock('../../apps/clientes/lib/almacen', () => ({
  leer: async (k) => JSON.parse(almacen.get(k) ?? 'null'),
  guardar: async (k, v) => { almacen.set(k, JSON.stringify(v)); },
}));
vi.mock('../../apps/clientes/lib/api', () => ({ llamar: (...a) => llamar(...a) }));

const DATOS = { nombres: 'Ana', apellidos: 'Paz', documento: '1', telefono: '70000000', branch_id: 1, total_esperado: 5, acepta_terminos: 'v1', items: [{ id: 9, factor: 1, cantidad: 2 }] };
const abrirApp = async () => { vi.resetModules(); return import('../../apps/clientes/lib/envioInvitado'); };
const claves = () => llamar.mock.calls.filter(([a]) => a === 'invitado_reservar').map(([, d]) => d.clave_envio);

beforeEach(() => { llavero.clear(); almacen.clear(); llamar.mockReset(); hayEspacio = true; });

describe('enviarReserva', () => {
  it('sin saber en qué quedó, al reabrir la app va lo mismo con la misma clave', async () => {
    for (const duda of [{ ok: false, sinConfirmar: true }, { ok: false, mensaje: 'No se pudo completar. Intenta en un rato.' }, null, { ok: true }]) {
      llavero.clear(); llamar.mockReset().mockResolvedValue(duda);
      expect((await (await abrirApp()).enviarReserva(DATOS, 'x')).estado).toBe('sin_confirmar');
      await (await abrirApp()).enviarReserva(DATOS, 'x');
      const [a, b] = claves();
      expect(a).toBe(b);
      expect(llamar.mock.calls[1][1].items).toEqual(DATOS.items);
    }
  });

  it('con otro carrito, primero resuelve la que quedó en duda y no cobra la nueva', async () => {
    llamar.mockResolvedValueOnce({ ok: false, sinConfirmar: true }).mockResolvedValueOnce({ ok: true, token: 't1', pedido: 'P1' });
    const { enviarReserva } = await abrirApp();
    await enviarReserva(DATOS, 'x');
    const r = await enviarReserva({ ...DATOS, total_esperado: 9 }, 'x');
    expect(r).toMatchObject({ estado: 'creada', anterior: true });
    expect(llamar.mock.calls[1][1].total_esperado).toBe(5);
    expect(new Set(claves()).size).toBe(1);
  });

  it('si la que quedó en duda fue rechazada, sigue con la nueva y otra clave', async () => {
    llamar.mockResolvedValueOnce({ ok: false, sinConfirmar: true }).mockResolvedValueOnce({ ok: false, rechazada: true }).mockResolvedValueOnce({ ok: true, token: 't2' });
    const { enviarReserva } = await abrirApp();
    await enviarReserva(DATOS, 'x');
    expect(await enviarReserva({ ...DATOS, total_esperado: 9 }, 'x')).toMatchObject({ estado: 'creada', anterior: false });
    expect(new Set(claves()).size).toBe(2);
  });

  it('creada: la clave se queda hasta que el token esté guardado', async () => {
    llamar.mockResolvedValue({ ok: true, token: 't1' });
    const { enviarReserva, envioResuelto } = await abrirApp();
    await enviarReserva(DATOS, 'x'); await enviarReserva(DATOS, 'x');
    await envioResuelto(); await enviarReserva(DATOS, 'x');
    const [a, b, c] = claves();
    expect(a).toBe(b); expect(c).not.toBe(a);
  });

  it('si no se puede guardar, no se manda', async () => {
    hayEspacio = false;
    expect((await (await abrirApp()).enviarReserva(DATOS, 'x')).estado).toBe('sin_espacio');
    expect(llamar).not.toHaveBeenCalled();
  });
});

describe('el código para retirar', () => {
  const abrirReservas = async () => { vi.resetModules(); return (await import('../../apps/clientes/lib/reservasInvitado')).useReservasInvitado.getState(); };

  it('va al llavero y no a almacen, y se ve al reabrir sin señal', async () => {
    let s = await abrirReservas();
    await s.agregar({ token: 't1', pedido: 'P1' });
    llamar.mockResolvedValue({ ok: true, reserva: { estado: 'pagada', codigo: 'SECRETO-7' } });
    await s.refrescar('t1');
    await new Promise((ok) => setTimeout(ok, 0));
    expect([...almacen.values()].join()).not.toContain('SECRETO-7');
    expect([...llavero.values()].join()).toContain('SECRETO-7');
    const { useReservasInvitado } = (vi.resetModules(), await import('../../apps/clientes/lib/reservasInvitado'));
    await useReservasInvitado.getState().cargar();
    expect(useReservasInvitado.getState().lista[0].reserva).toMatchObject({ estado: 'pagada', codigo: 'SECRETO-7' });
    await useReservasInvitado.getState().olvidar(['t1']);
    expect([...llavero.values()].join()).not.toContain('SECRETO-7');
  });

  it('la que el servidor dice que no existe deja de estorbar; una sin leer, no', async () => {
    const s = await abrirReservas();
    await s.agregar({ token: 't1', pedido: 'P1' });
    llamar.mockResolvedValue({ ok: false, mensaje: 'x' });
    expect((await s.refrescar()).fallo).toBe(true);
    llamar.mockResolvedValue({ ok: false, no_existe: true });
    expect((await s.refrescar()).fallo).toBe(false);
    expect(JSON.parse(llavero.get('puntos_salud_reservas_invitado'))).toEqual([]);
  });
});
