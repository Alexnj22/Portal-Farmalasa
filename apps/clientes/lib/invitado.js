// Comprar sin cuenta (2026-12-21, pedido del usuario): quien no se registra
// puede mirar la Tienda y llenar el carrito, al precio Público (o el de la promoción).
// No hay sesión: lo único que se guarda es que eligió entrar así y cuándo
// cerró la franja de «Regístrate y paga menos».
//
// La franja se puede cerrar, pero no desaparece para siempre: vuelve pasados
// `DIAS_FRANJA` días, y en el Carrito sale siempre (es donde pesa el precio).
import { create } from 'zustand';
import { guardar, leer } from './almacen';
import { llamar } from './api';
import { useSesion } from './sesion';

const CLAVE = 'invitado';
export const DIAS_FRANJA = 3;

export const useInvitado = create((set, get) => ({
  // Leído del teléfono; hasta entonces la guardia no decide.
  listo: false,
  activo: false,
  franjaCerradaAt: null,
  // ¿Está encendida la compra sin cuenta? Lo dice el servidor (`sin_cuenta`) y
  // sólo un `true` la muestra: el que todavía no la conoce no manda el campo.
  // Se guarda lo último que dijo para que el botón no aparezca de golpe.
  disponible: false,
  // Fotos de la Tienda para la bienvenida: vienen en la misma respuesta.
  portada: [],
  cargar: async () => {
    const g = await leer(CLAVE);
    set({ listo: true, activo: !!g?.activo, franjaCerradaAt: g?.franjaCerradaAt ?? null, disponible: g?.disponible === true, portada: Array.isArray(g?.portada) ? g.portada : [] });
  },
  // Sin respuesta se queda lo último que se supo.
  verDisponible: async () => {
    const r = await llamar('catalogo', { q: '', desde: 0, limite: 24 });
    if (!r?.ok) return;
    get().anotarDisponible(r.sin_cuenta === true);
    const portada = fotosDePortada(r.productos);
    if (portada.length && JSON.stringify(portada) !== JSON.stringify(get().portada)) { set({ portada }); guardarEstado(get()); }
  },
  anotarDisponible: (si) => {
    if (si === get().disponible) return;
    set({ disponible: si });
    guardarEstado(get());
  },
  entrar: () => { set({ activo: true }); guardarEstado(get()); },
  // Quien llega al producto por un enlace no pasó por la bienvenida: si agrega
  // al carrito, eligió comprar así. Sin esto, «Ir al carrito» lo devolvía a la
  // bienvenida (2026-12-22). Apagada la compra sin cuenta, no hace nada.
  entrarSiSePuede: async () => {
    if (useSesion.getState().token || get().activo) return;
    if (!get().disponible) await get().verDisponible().catch(() => {});
    if (get().disponible) get().entrar();
  },
  salir: () => { set({ activo: false }); guardarEstado(get()); },
  cerrarFranja: () => { set({ franjaCerradaAt: Date.now() }); guardarEstado(get()); },
}));

function guardarEstado(s) {
  guardar(CLAVE, { activo: s.activo, franjaCerradaAt: s.franjaCerradaAt, disponible: s.disponible, portada: s.portada });
}

/** Los destacados que se pueden comprar sin cuenta y tienen foto; con menos de cuatro, ninguno. */
export function fotosDePortada(productos) {
  const l = (Array.isArray(productos) ? productos : []).filter((p) => p?.foto && !p.bajo_receta)
    .slice(0, 12).map((p) => ({ id: p.id, nombre: p.nombre, foto: p.foto }));
  return l.length < 4 ? [] : l;
}

/** ¿Está mirando sin cuenta? Sin sesión y habiendo elegido entrar así. */
export const useSinCuenta = () => {
  const token = useSesion((s) => s.token);
  const activo = useInvitado((s) => s.activo);
  return !token && activo;
};

/** ¿Toca mostrar la franja? En el Carrito, siempre; en la Tienda, si no se cerró hace poco. */
export function franjaVisible(cerradaAt, enCarrito, ahora = Date.now()) {
  if (enCarrito || !cerradaAt) return true;
  return ahora - cerradaAt >= DIAS_FRANJA * 24 * 60 * 60 * 1000;
}
