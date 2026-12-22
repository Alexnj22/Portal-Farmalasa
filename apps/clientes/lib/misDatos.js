// Los datos de «Mis datos» (2026-12-22), compartidos por sus tres pantallas.
// Sólo en memoria: no se guardan en el teléfono para verlos sin conexión, y se
// sueltan al cambiar de sesión.
import { create } from 'zustand';
import { useSesion } from './sesion';

const CERRADOS = new Set(['requiere_documento', 'dui_por_confirmar', 'sin_ficha']);

export const useMisDatos = create((set) => ({
  datos: null,
  error: null,
  cargar: async () => {
    // Al abrir por la dirección, la sesión puede no estar leída todavía.
    await useSesion.getState().cargar();
    const token = useSesion.getState().token;
    set({ error: null });
    const r = await useSesion.getState().pedir('mis_datos');
    if (useSesion.getState().token !== token) return;
    if (r?.ok) set({ datos: r, error: null });
    // Con datos ya en pantalla, un tropiezo no los borra; un «no puedes», sí.
    else if (CERRADOS.has(r?.motivo)) set({ datos: null, error: { cerrado: true, mensaje: r.mensaje } });
    else set({ error: { cerrado: false, mensaje: r?.mensaje ?? 'No se pudo consultar. Intenta en un rato.' } });
  },
}));

useSesion.subscribe((s, antes) => { if (s.token !== antes.token) useMisDatos.setState({ datos: null, error: null }); });
