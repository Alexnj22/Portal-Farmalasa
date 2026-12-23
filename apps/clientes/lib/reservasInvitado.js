// Las reservas hechas SIN cuenta, en este teléfono (2026-12-21).
//
// Sin sesión, lo único que abre una reserva es su token: quien lo tiene ve el
// código, y con el código se retira. Por eso los tokens van al llavero
// (lib/llavero) y no a `almacen`. Se guarda el token ANTES de abrir el pago: si
// el sistema cierra la app mientras se paga, la reserva se encuentra al volver.
//
// La última respuesta de cada una se guarda para poder mostrarla sin señal
// dentro de la sucursal: lo que se ve, en `almacen`; el código, en el llavero.
import { create } from 'zustand';
import { guardar, leer } from './almacen';
import { llamar } from './api';
import { CLAVE_ENVIO } from './envioInvitado';
import { guardarSecreto, HAY_LLAVERO, leerSecreto } from './llavero';
import { carritoYaPagado, vivas } from './reservaInvitada';
import { useCarrito } from './carrito';

const CLAVE = 'puntos_salud_reservas_invitado';
const CLAVE_CODIGOS = 'puntos_salud_codigos_invitado';
const CLAVE_COPIA = 'reservas_invitado';
// El llavero admite 2048 bytes por valor: con tokens de ~64 caben de sobra.
const MAXIMO = 15;

/** La lista, o `null` si no se pudo leer (que no es lo mismo que no tener). */
async function leerTokens() {
  const { ok, valor } = await leerSecreto(CLAVE);
  if (!ok) return null;
  return Array.isArray(valor) ? valor.filter((x) => x?.token) : [];
}

/** Devuelve si de verdad quedó guardado: quien va a cobrar necesita saberlo. */
const guardarTokens = (lista) => guardarSecreto(CLAVE, lista.map(({ token, pedido, compra }) => ({ token, pedido, ...(compra ? { compra } : {}) })));

// Con el código se retira: va al llavero, aparte de los tokens para no pasar el
// tope por valor. En el navegador no se guarda; se lee de nuevo con el token.
async function guardarCopia(lista) {
  const con = lista.filter((x) => x.reserva);
  if (HAY_LLAVERO) await guardarSecreto(CLAVE_CODIGOS, Object.fromEntries(con.filter((x) => x.reserva.codigo).map((x) => [x.pedido, x.reserva.codigo])));
  await guardar(CLAVE_COPIA, Object.fromEntries(con.map((x) => [x.pedido, { ...x.reserva, codigo: null }])));
}
const conCodigo = (reserva, codigo) => (reserva ? { ...reserva, codigo: codigo ?? null } : null);

export const useReservasInvitado = create((set, get) => ({
  // [{ token, pedido, compra, reserva }] — la más nueva primero. `compra` dice
  // qué carrito era, y se quita cuando ya se pagó.
  lista: [],
  listo: false,
  // No se pudo leer el llavero. Mientras siga así no se escribe nada encima.
  noSeLeyo: false,
  cargar: async () => {
    if (get().listo) return;
    const [tokens, copia, codigos] = await Promise.all([leerTokens(), leer(CLAVE_COPIA), HAY_LLAVERO ? leerSecreto(CLAVE_CODIGOS) : { ok: true, valor: null }]);
    if (get().listo) return;
    // Los códigos que no se leyeron los vuelve a dar el servidor con el token.
    if (!tokens) { set({ noSeLeyo: true }); return; }
    // Si mientras se leía ya se agregó una, no se pierde.
    const nuevas = get().lista;
    set({ listo: true, noSeLeyo: false, lista: [...nuevas, ...tokens.filter((x) => !nuevas.some((n) => n.token === x.token))
      .map((x) => ({ ...x, reserva: conCodigo(copia?.[x.pedido], codigos.valor?.[x.pedido]) }))] });
  },
  agregar: async ({ token, pedido, compra = null, reserva = null }) => {
    await get().cargar();
    if (!get().listo) return false;
    const resto = get().lista.filter((x) => x.token !== token);
    // Si no cabe, sale primero una cerrada; una viva nunca se tira en silencio.
    const conviven = [...vivas(resto), ...resto.filter((x) => !vivas([x]).length).slice(0, Math.max(0, MAXIMO - 1 - vivas(resto).length))];
    const lista = [{ token, pedido, compra, reserva }, ...resto.filter((x) => conviven.includes(x))];
    const guardado = await guardarTokens(lista);
    if (guardado) { set({ lista }); guardarCopia(lista); }
    return guardado;
  },
  /**
   * Al abrir la app: si una compra quedó sin saberse (se cerró mientras pagaba),
   * se relee ya. Si entró, su carrito se vacía antes de que le agreguen otra cosa
   * y se pague dos veces lo mismo.
   */
  alAbrir: async () => {
    await get().cargar();
    if (!get().lista.some((x) => x.compra)) return;
    // El carrito ya leído: sin él no se sabría si sigue siendo esa compra.
    await useCarrito.getState().cargar();
    await get().refrescar();
  },
  /** Relee una (o todas las vivas). Devuelve la reserva pedida, o null. */
  refrescar: async (token = null) => {
    await get().cargar();
    if (!get().listo) return { fallo: true, reserva: null };
    const cuales = token ? get().lista.filter((x) => x.token === token) : vivas(get().lista);
    const leidas = await Promise.all(cuales.map(async (x) => [x.token, await llamar('invitado_reserva', { token: x.token })]));
    // La que el servidor dice que no existe se quita: no puede frenar la siguiente.
    const inexistentes = leidas.filter(([, r]) => r?.no_existe === true).map(([k]) => k);
    if (inexistentes.length) await get().olvidar(inexistentes);
    const nuevas = new Map(leidas.filter(([, r]) => r?.ok && r.reserva).map(([k, r]) => [k, r.reserva]));
    if (nuevas.size) {
      const lista = get().lista.map((x) => (nuevas.has(x.token) ? { ...x, reserva: nuevas.get(x.token) } : x));
      set({ lista }); guardarCopia(lista);
      // Pagada: el carrito de esa compra se vacía, para no pagarla otra vez.
      if (carritoYaPagado(lista, useCarrito.getState().items)) useCarrito.getState().vaciar();
      if (lista.some((x) => x.compra && x.reserva && x.reserva.estado !== 'por_pagar')) {
        const sinCompra = lista.map((x) => (x.reserva && x.reserva.estado !== 'por_pagar' ? { ...x, compra: null } : x));
        set({ lista: sinCompra }); await guardarTokens(sinCompra);
      }
    }
    return { fallo: nuevas.size + inexistentes.length < cuales.length, reserva: token ? nuevas.get(token) ?? null : null };
  },
  /**
   * La salida cuando lo guardado quedó ilegible para siempre (JSON dañado, o un
   * Android restaurado con otra clave). Sólo la llama la persona, avisada.
   * Vuelve a leer antes: borra únicamente lo que sigue sin leerse.
   */
  borrarIlegible: async () => {
    for (const clave of [CLAVE, CLAVE_ENVIO]) {
      if (!(await leerSecreto(clave)).ok && !(await guardarSecreto(clave, null))) return false;
    }
    set({ noSeLeyo: false });
    await get().cargar();
    return get().listo;
  },
  /** Ya pasaron a la cuenta, o la persona las quitó del teléfono. */
  olvidar: async (tokens) => {
    await get().cargar();
    if (!get().listo) return;
    const lista = get().lista.filter((x) => !tokens.includes(x.token));
    set({ lista }); await guardarTokens(lista); guardarCopia(lista);
  },
}));
