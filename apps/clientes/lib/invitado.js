// Comprar sin cuenta (2026-12-21, pedido del usuario): quien no se registra
// puede mirar la Tienda y llenar el carrito, al precio Público (o el de la promoción).
// No hay sesión: lo único que se guarda es que eligió entrar así y cuándo
// cerró la franja de «Regístrate y paga menos».
//
// La franja se puede cerrar, pero no desaparece para siempre: vuelve pasados
// `DIAS_FRANJA` días, y en el Carrito sale siempre (es donde pesa el precio).
import { create } from 'zustand';
import { guardar, leer } from './almacen';
import { useSesion } from './sesion';

const CLAVE = 'invitado';
export const DIAS_FRANJA = 3;

export const useInvitado = create((set, get) => ({
  // Leído del teléfono; hasta entonces la guardia no decide.
  listo: false,
  activo: false,
  franjaCerradaAt: null,
  cargar: async () => {
    const g = await leer(CLAVE);
    set({ listo: true, activo: !!g?.activo, franjaCerradaAt: g?.franjaCerradaAt ?? null });
  },
  entrar: () => { set({ activo: true }); guardarEstado(get()); },
  salir: () => { set({ activo: false }); guardarEstado(get()); },
  cerrarFranja: () => { set({ franjaCerradaAt: Date.now() }); guardarEstado(get()); },
}));

function guardarEstado(s) {
  guardar(CLAVE, { activo: s.activo, franjaCerradaAt: s.franjaCerradaAt });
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
