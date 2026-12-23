// Lo que el servidor sabe de esta persona, cacheado para que Puntos y Cuenta
// lean lo mismo sin pedirlo dos veces.
import { create } from 'zustand';
import { borrarDelWidget, publicarEnWidget } from './widget';
import { useSesion } from './sesion';
import { copiaParaEmpezar } from './sinConexion';
import { useModoPrueba } from './prueba';
import { recordarNombreDeEntrada } from './entradaGuardada';

// El modo de prueba se reconoce con CADA resumen (2026-10-20): sin `prueba`,
// lo de muestra del demo se apaga (lib/demo.js).
const reconocer = (r) => useModoPrueba.getState().reconocer(!!r?.prueba);

// `generacion` sube con cada resumen nuevo: la lista paginada de movimientos
// se reinicia SÓLO cuando cambia, y una página pedida antes de un refresco se
// descarta al llegar.
const VIGENCIA_MS = 60_000;

// El pedido EN CURSO (2026-10-15): Puntos y la burbuja del chat lo piden a la
// vez al arrancar; sin esto salían dos `resumen` idénticos.
let enCurso = null;
// Sube con cada `limpiar` (cerrar sesión): una respuesta pedida ANTES de
// cerrar que llega DESPUÉS se descarta. Sin esto devolvía el saldo de la
// persona anterior a la pantalla y al widget.
let vuelta = 0;
// El número del último pedido (2026-11-04): con `forzar` se pide aunque haya
// otro en curso —después de reservar, de pagar, de canjear—, y las respuestas
// no llegan en orden. La vieja caía DESPUÉS de la nueva y volvía a pintar el
// saldo y las reservas de antes del cambio. Sólo se aplica la del último.
let ultimoPedido = 0;

/** ¿Se registró en la app y falta que una sucursal vea su DUI? Lo dice el servidor en el resumen. */
export const useDuiPorConfirmar = () => useCuenta((s) => !!s.resumen?.dui_por_confirmar);

export const useCuenta = create((set, get) => ({
  resumen: null,
  error: null,
  cargando: false,
  cargadoAt: 0,
  generacion: 0,
  /** Pide el resumen. Sin `forzar`, no vuelve a pedir si el que hay tiene menos de un minuto. */
  cargar: async ({ forzar = false } = {}) => {
    const { resumen, cargadoAt } = get();
    if (!forzar && resumen && Date.now() - cargadoAt < VIGENCIA_MS) return resumen;
    if (enCurso && !forzar) return enCurso;
    const miPedido = ++ultimoPedido;
    const pedido = (async () => {
      const miVuelta = vuelta;
      await useSesion.getState().cargar();
      const token = useSesion.getState().token;
      const vigente = () => miVuelta === vuelta && useSesion.getState().token === token;
      set({ cargando: true, error: null });
      // En frío, el resumen de la vez anterior se pinta YA (2026-10-14): el
      // Inicio esperaba a la red con la ruedita. No va al widget (ya lo tiene) y
      // `cargadoAt` queda en 0 para que el fresco lo reemplace.
      if (!resumen) {
        const copia = await copiaParaEmpezar('resumen', {});
        if (copia && vigente() && !get().resumen) { reconocer(copia); set((x) => ({ resumen: copia, generacion: x.generacion + 1 })); }
      }
      const r = await useSesion.getState().pedir('resumen');
      // Se cerró sesión (o entró otra) mientras se pedía: no se pinta ni se publica.
      if (!vigente()) return { ok: false, mensaje: 'Vuelve a entrar.' };
      // Llegó otro pedido después de éste: el que vale es aquél (que además
      // apaga `cargando` al llegar). Se devuelve igual a quien lo pidió.
      if (miPedido !== ultimoPedido) return r;
      if (r?.ok) reconocer(r);
      if (r?.ok) set((x) => ({ resumen: r, cargando: false, cargadoAt: r.sinConexion ? 0 : Date.now(), generacion: x.generacion + 1 }));
      if (r?.ok) { if (!r.sinConexion) { publicarEnWidget(r); recordarNombreDeEntrada(r.nombre); } }
      else set({ error: r?.mensaje ?? 'No se pudo consultar.', cargando: false });
      return r;
    })();
    enCurso = pedido;
    try { return await pedido; } finally { if (enCurso === pedido) enCurso = null; }
  },
  limpiar: () => {
    vuelta += 1;
    enCurso = null;
    borrarDelWidget();
    reconocer(null);
    set({ resumen: null, error: null, cargadoAt: 0, cargando: false });
  },
}));

// Al quedar sin sesión se limpia ya, esté donde esté (2026-12-22). Antes lo
// hacía la navegación, y si la sesión vencía en un producto, una oferta o
// Sucursales —que se ven sin sesión— el resumen seguía en memoria.
// También al arrancar sin sesión: si el teléfono mató la app en medio del
// cierre no hay cambio que detectar, y el widget seguía con el saldo de esa
// persona. Por eso `app/_layout.js` carga este archivo al abrir.
useSesion.subscribe((s, antes) => { if (s.lista && !s.token && (antes.token || !antes.lista)) useCuenta.getState().limpiar(); });
