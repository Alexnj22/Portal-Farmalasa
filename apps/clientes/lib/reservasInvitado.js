// Las reservas hechas SIN cuenta, en este teléfono (2026-12-21).
//
// Sin sesión, lo único que abre una reserva es su token: quien lo tiene ve el
// código, y con el código se retira. Por eso los tokens van al llavero
// (SecureStore) y no a `almacen`. Se guarda el token ANTES de abrir el pago: si
// el sistema cierra la app mientras se paga, la reserva se encuentra al volver.
//
// La última respuesta de cada una se guarda en `almacen` para poder mostrar el
// código sin señal dentro de la sucursal.
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';
import { create } from 'zustand';
import { guardar, leer } from './almacen';
import { llamar } from './api';
import { vivas } from './reservaInvitada';

const CLAVE = 'puntos_salud_reservas_invitado';
const CLAVE_COPIA = 'reservas_invitado';
// El llavero admite 2048 bytes por valor: con tokens de ~64 caben de sobra.
const MAXIMO = 15;
const WEB = Platform.OS === 'web';

async function leerTokens() {
  try {
    const v = WEB ? localStorage.getItem(CLAVE) : await SecureStore.getItemAsync(CLAVE);
    const lista = JSON.parse(v ?? '[]');
    return Array.isArray(lista) ? lista.filter((x) => x?.token) : [];
  } catch { return []; }
}

/** Devuelve si de verdad quedó guardado: quien va a cobrar necesita saberlo. */
async function guardarTokens(lista) {
  const v = JSON.stringify(lista.map(({ token, pedido }) => ({ token, pedido })));
  try {
    if (WEB) localStorage.setItem(CLAVE, v); else await SecureStore.setItemAsync(CLAVE, v);
    return true;
  } catch { return false; }
}

const guardarCopia = (lista) => guardar(CLAVE_COPIA, Object.fromEntries(lista.filter((x) => x.reserva).map((x) => [x.pedido, x.reserva])));

export const useReservasInvitado = create((set, get) => ({
  // [{ token, pedido, reserva }] — la más nueva primero.
  lista: [],
  listo: false,
  cargar: async () => {
    if (get().listo) return;
    const [tokens, copia] = await Promise.all([leerTokens(), leer(CLAVE_COPIA)]);
    if (get().listo) return;
    // Si mientras se leía ya se agregó una, no se pierde.
    const nuevas = get().lista;
    set({ listo: true, lista: [...nuevas, ...tokens.filter((x) => !nuevas.some((n) => n.token === x.token))
      .map((x) => ({ ...x, reserva: copia?.[x.pedido] ?? null }))] });
  },
  agregar: async ({ token, pedido, reserva = null }) => {
    await get().cargar();
    const resto = get().lista.filter((x) => x.token !== token);
    // Si no cabe, sale primero una cerrada; una viva nunca se tira en silencio.
    const conviven = [...vivas(resto), ...resto.filter((x) => !vivas([x]).length).slice(0, Math.max(0, MAXIMO - 1 - vivas(resto).length))];
    const lista = [{ token, pedido, reserva }, ...resto.filter((x) => conviven.includes(x))];
    const guardado = await guardarTokens(lista);
    if (guardado) { set({ lista }); guardarCopia(lista); }
    return guardado;
  },
  /** Relee una (o todas las vivas). Devuelve la reserva pedida, o null. */
  refrescar: async (token = null) => {
    await get().cargar();
    const cuales = token ? get().lista.filter((x) => x.token === token) : vivas(get().lista);
    const leidas = await Promise.all(cuales.map(async (x) => [x.token, await llamar('invitado_reserva', { token: x.token })]));
    const nuevas = new Map(leidas.filter(([, r]) => r?.ok && r.reserva).map(([k, r]) => [k, r.reserva]));
    if (nuevas.size) {
      const lista = get().lista.map((x) => (nuevas.has(x.token) ? { ...x, reserva: nuevas.get(x.token) } : x));
      set({ lista }); guardarCopia(lista);
    }
    return { fallo: nuevas.size < cuales.length, reserva: token ? nuevas.get(token) ?? null : null };
  },
  /** Ya pasaron a la cuenta, o la persona las quitó del teléfono. */
  olvidar: async (tokens) => {
    const lista = get().lista.filter((x) => !tokens.includes(x.token));
    set({ lista }); await guardarTokens(lista); guardarCopia(lista);
  },
}));
