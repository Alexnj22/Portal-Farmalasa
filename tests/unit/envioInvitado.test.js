// No pagar dos veces una compra sin cuenta (2026-12-21): la clave sobrevive a la
// pantalla y a cerrar la app, y sólo cambia cuando se sabe en qué quedó.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const llavero = new Map();
const almacen = new Map();
const llamar = vi.fn();
let hayEspacio = true;
let seLee = true;
const vaciar = vi.fn();
let carrito = [];
vi.mock('../../apps/clientes/lib/llavero', () => ({
  HAY_LLAVERO: true,
  leerSecreto: async (k) => (seLee ? { ok: true, valor: JSON.parse(llavero.get(k) ?? 'null') } : { ok: false, valor: null }),
  guardarSecreto: async (k, v) => { if (!hayEspacio) return false; if (v == null) llavero.delete(k); else llavero.set(k, JSON.stringify(v)); return true; },
}));
vi.mock('../../apps/clientes/lib/almacen', () => ({
  leer: async (k) => JSON.parse(almacen.get(k) ?? 'null'),
  guardar: async (k, v) => { almacen.set(k, JSON.stringify(v)); },
}));
vi.mock('../../apps/clientes/lib/carrito', () => ({ useCarrito: { getState: () => ({ items: carrito, vaciar }) } }));
vi.mock('../../apps/clientes/lib/api', () => ({ llamar: (...a) => llamar(...a) }));

const uuidV4 = vi.fn();
vi.mock('../../apps/clientes/lib/idSeguro', () => ({ idSeguro: () => uuidV4() }));

const DATOS = { nombres: 'Ana', apellidos: 'Paz', documento: '1', telefono: '70000000', branch_id: 1, total_esperado: 5, acepta_terminos: 'v1', items: [{ id: 9, factor: 1, cantidad: 2 }] };
const abrirApp = async () => { vi.resetModules(); return import('../../apps/clientes/lib/envioInvitado'); };
const claves = () => llamar.mock.calls.filter(([a]) => a === 'invitado_reservar').map(([, d]) => d.clave_envio);

beforeEach(() => { llavero.clear(); almacen.clear(); llamar.mockReset(); hayEspacio = true; seLee = true; carrito = []; vaciar.mockReset(); let n = 0; uuidV4.mockReset().mockImplementation(() => `uuid-${++n}`); });

describe('enviarReserva', () => {
  it('la clave sale del generador seguro del sistema; sin él, no se manda', async () => {
    llamar.mockResolvedValue({ ok: false, sinConfirmar: true });
    await (await abrirApp()).enviarReserva(DATOS, 'x');
    expect(claves()).toEqual(['inv-uuid-1']);
    llavero.clear(); llamar.mockClear(); uuidV4.mockImplementation(() => { throw new Error('no está'); });
    expect((await (await abrirApp()).enviarReserva(DATOS, 'x')).estado).toBe('rechazada');
    expect(llamar).not.toHaveBeenCalled();
  });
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

  it('si el servidor dice que ya existía, se devuelve como anterior y de la misma compra', async () => {
    llamar.mockResolvedValue({ ok: true, token: 't1', pedido: 'P1', anterior: true });
    expect(await (await abrirApp()).enviarReserva(DATOS, 'x')).toMatchObject({ estado: 'creada', anterior: true, mismaCompra: true });
  });

  it('no guarda nombre, DUI ni teléfono', async () => {
    llamar.mockResolvedValue({ ok: false, sinConfirmar: true });
    await (await abrirApp()).enviarReserva({ ...DATOS, documento: '012345678' }, 'x');
    const guardado = [...llavero.values()].join();
    for (const v of ['Ana', 'Paz', '012345678', '70000000']) expect(guardado).not.toContain(v);
  });

  describe('en duda y con otro carrito: se pregunta por la clave, nunca se reenvía', () => {
    const OTRO = { ...DATOS, total_esperado: 9 };
    const enDuda = async () => {
      llamar.mockResolvedValueOnce({ ok: false, sinConfirmar: true });
      const { enviarReserva } = await abrirApp();
      await enviarReserva(DATOS, 'x');
      return enviarReserva;
    };
    it('si existe, se devuelve como la anterior', async () => {
      const enviar = await enDuda();
      llamar.mockResolvedValueOnce({ ok: true, existe: true, token: 't1', pedido: 'P1' });
      expect(await enviar(OTRO, 'x')).toMatchObject({ estado: 'creada', anterior: true });
      expect(llamar.mock.calls.map(([a]) => a)).toEqual(['invitado_reservar', 'invitado_envio']);
      expect(llamar.mock.calls[1][1]).toEqual({ clave_envio: claves()[0] });
    });
    it('si no existe, se descarta y va la nueva con otra clave', async () => {
      const enviar = await enDuda();
      llamar.mockResolvedValueOnce({ ok: true, existe: false }).mockResolvedValueOnce({ ok: true, token: 't2' });
      expect(await enviar(OTRO, 'x')).toMatchObject({ estado: 'creada', anterior: false });
      expect(new Set(claves()).size).toBe(2);
    });
    it('si no se pudo preguntar, no manda nada', async () => {
      const enviar = await enDuda();
      llamar.mockResolvedValueOnce({ ok: false, mensaje: 'x' });
      expect((await enviar(OTRO, 'x')).estado).toBe('sin_confirmar');
      expect(claves()).toHaveLength(1);
    });
  });

  it('si no se pudo leer lo guardado, no manda ni escribe encima', async () => {
    llavero.set('puntos_salud_envio_invitado', '{"clave":"vieja"}'); seLee = false;
    expect((await (await abrirApp()).enviarReserva(DATOS, 'x')).estado).toBe('sin_leer');
    expect(llamar).not.toHaveBeenCalled();
    expect(llavero.get('puntos_salud_envio_invitado')).toContain('vieja');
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

  it('sin poder leer el llavero no se escribe encima, y al volver a leerse están todas', async () => {
    llavero.set('puntos_salud_reservas_invitado', JSON.stringify([{ token: 'pagada', pedido: 'P0' }])); seLee = false;
    const s = await abrirReservas();
    expect(await s.agregar({ token: 't1', pedido: 'P1' })).toBe(false);
    await s.olvidar(['pagada']);
    expect((await s.refrescar()).fallo).toBe(true);
    expect(llavero.get('puntos_salud_reservas_invitado')).toContain('pagada');
    seLee = true;
    expect(await s.agregar({ token: 't1', pedido: 'P1' })).toBe(true);
    expect(JSON.parse(llavero.get('puntos_salud_reservas_invitado')).map((x) => x.token)).toEqual(['t1', 'pagada']);
  });

  it('al pasar a pagada vacía el carrito de esa compra, una sola vez', async () => {
    carrito = [{ id: 9, factor: 1, cantidad: 2 }];
    const { huellaDeItems } = await import('../../apps/clientes/lib/reservaInvitada');
    const s = await abrirReservas();
    await s.agregar({ token: 't1', pedido: 'P1', compra: huellaDeItems(carrito) });
    llamar.mockResolvedValue({ ok: true, reserva: { estado: 'por_pagar' } });
    await s.refrescar('t1'); expect(vaciar).not.toHaveBeenCalled();
    llamar.mockResolvedValue({ ok: true, reserva: { estado: 'pagada', codigo: 'C' } });
    await s.refrescar('t1'); await s.refrescar('t1');
    expect(vaciar).toHaveBeenCalledTimes(1);
  });

  it('la salida borra sólo lo que sigue sin leerse', async () => {
    llavero.set('puntos_salud_reservas_invitado', JSON.stringify([{ token: 'a', pedido: 'P0' }])); seLee = false;
    const s = await abrirReservas();
    await s.cargar();
    seLee = true; // ya se deja leer: no se pierde nada
    expect(await s.borrarIlegible()).toBe(true);
    expect(llavero.get('puntos_salud_reservas_invitado')).toContain('"a"');
    seLee = false; vi.resetModules();
    const s2 = await abrirReservas();
    await s2.cargar();
    await s2.borrarIlegible();
    expect(llavero.has('puntos_salud_reservas_invitado')).toBe(false);
  });
});
