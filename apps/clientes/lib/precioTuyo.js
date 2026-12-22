// El precio de mayoreo (2026-10-12). El catálogo es público, pero a quien le
// corresponde —cliente mayorista aprobado, o personal (Mayoreo Plus por
// política)— el servidor le devuelve UN precio más: `precio_tuyo`, con su
// nombre (`precio_tuyo_nombre`: «Mayoreo» o «Mayoreo Plus»). Para eso el
// catálogo se pide CON la sesión si la hay. Las listas nunca viajan crudas.
//
// Modo de prueba: la cuenta de prueba puede ver la app «como» mayorista. El
// precio sale del rango de muestra elegido en Cuenta (Jade/Zafiro → Mayoreo;
// Rubí/Diamante → Mayoreo Plus, igual que componentes/Mayorista.js) o de
// «Ver precios de mayoreo» si se eligió a mano. Sólo para mirar: al reservar
// el servidor cobra el precio real de la ficha.
import { useSesion } from './sesion';
import { useModoPrueba } from './prueba';
import { llevaSinCuenta, noSeVendeSinCuenta, precioSinCuenta } from './reservaInvitada';
import { dolares } from './formato';

const PRECIO_DE_RANGO = { jade: 'mayoreo', zafiro: 'mayoreo', rubi: 'mayoreo_plus', diamante: 'mayoreo_plus' };

/** El precio de mayoreo que pide el modo de prueba, o null. */
export function precioDePrueba() {
  const p = useModoPrueba.getState();
  if (!p.activo) return null;
  if (p.precio === 'no') return null;
  if (p.precio === 'mayoreo' || p.precio === 'mayoreo_plus') return p.precio;
  return PRECIO_DE_RANGO[p.mayorista] ?? null;
}

/** Lo que se agrega a una consulta del catálogo: la sesión (si hay) y la prueba. */
export function datosDePrecio() {
  const token = useSesion.getState().token;
  const prueba = precioDePrueba();
  return { ...(token ? { token } : {}), ...(prueba ? { prueba_precio: prueba } : {}) };
}

// El mayoreo es SÓLO por la presentación cerrada (2026-10-12, condiciones de
// mayoreo; usuario: «si selecciono unidades, se pone el precio preferencial»):
// la de mayor `factor`, la caja. Unidades sueltas o blíster van a precio
// Preferente. El servidor ya no le pone `precio_tuyo` a las menores; esto es
// la red para lo que quedó guardado en el carrito con `factor_mayor`.
const mayoreoVale = (x) => x?.precio_tuyo != null && !(x.factor_mayor != null && (Number(x.factor) || 1) < Number(x.factor_mayor));

/** El factor de la caja: la presentación de mayor factor. */
export const factorDeCaja = (presentaciones) => Math.max(1, ...(presentaciones ?? []).map((x) => Number(x?.factor) || 1));

/** Las presentaciones con el mayoreo sólo en la caja (las demás, sin `precio_tuyo`). */
export const mayoreoSoloEnCaja = (presentaciones) => {
  const caja = factorDeCaja(presentaciones);
  return (presentaciones ?? []).map((x) => ((Number(x?.factor) || 1) === caja ? { ...x, factor_mayor: caja }
    : { ...x, factor_mayor: caja, precio_tuyo: null, precio_tuyo_nombre: null, precio_tuyo_sin_puntos: false }));
};

// Sin sesión no hay precio de socio (2026-12-21, comprar sin cuenta): se paga
// el Público (o el de la promoción), no el Regular. El Preferente se muestra sólo como lo que se gana
// al unirse (`precioDeSocio`).
const sinSesion = () => !useSesion.getState().token;

/** El Preferente de esta presentación si quien mira tiene cuenta; si no, null. */
export const precioDeSocio = (x) => (sinSesion() ? null : x?.precio_vip ?? null);

/** Sin cuenta, este producto no se puede comprar: hay que registrarse. */
export const pideRegistro = (x) => sinSesion() && noSeVendeSinCuenta(x);
export const REGISTRATE = 'Regístrate para comprarlo';

/** En una lista, donde iría el precio. El que trae es el de la presentación mayor: otra sí puede venderse. */
export const textoSinPrecio = (p) => (!pideRegistro(p) ? null : Number(p.presentaciones) > 1 ? 'Mira sus presentaciones' : REGISTRATE);

/** La que se ofrece primero: la mayor que esta persona puede comprar; si ninguna, la mayor. */
export function presentacionInicial(presentaciones) {
  const orden = [...(presentaciones ?? [])].sort((a, b) => (b.factor ?? 1) - (a.factor ?? 1));
  return orden.find((x) => !pideRegistro(x)) ?? orden[0];
}

/** Cuántos trae cada unidad del carrito: 2 en un 2x1 sin cuenta; con sesión, siempre 1. */
export const llevaDe = (x) => (sinSesion() ? llevaSinCuenta(x) : 1);

/** «Lleva 2 por $6.00», o null si no es promoción. */
export const textoPromocion = (x) => (llevaDe(x) > 1 ? `Lleva ${llevaDe(x)} por ${dolares(precioSinCuenta(x))}` : null);

/** El precio contra el que se cuenta un ahorro: el Regular con sesión, el Público sin cuenta. */
export const precioNormal = (x) => (sinSesion() ? precioSinCuenta(x) : x?.precio ?? 0);

/** Sin cuenta: lo que costaría siendo cliente registrado, si es menos. Nunca es lo que se paga hoy. En una promoción no se compara. */
export const precioAlRegistrarse = (x) => (sinSesion() && llevaDe(x) === 1 && x?.precio_vip != null && Number(x.precio_vip) > 0 && x.precio_vip < precioSinCuenta(x) ? x.precio_vip : null);

/** El precio que paga esta persona: el suyo de mayoreo (sólo la caja), el Preferente o, sin cuenta, el Público. */
export const precioFinal = (x) => (sinSesion() ? precioSinCuenta(x)
  : ((mayoreoVale(x) ? x.precio_tuyo : null) ?? x?.precio_vip ?? x?.precio ?? 0));

/** «Mayoreo» / «Mayoreo Plus»: sólo el nombre del precio (2026-10-12, pedido del usuario: sin «Tu precio»). */
export const rotuloPrecioTuyo = (x) => (mayoreoVale(x) ? (x.precio_tuyo_nombre ?? 'Mayoreo') : null);

/** Lo que se le dice a quien compra sin cuenta cuando un precio de su carrito cambió. */
export function textoDeCambio(x) {
  if (!x?.cambio) return null;
  if (llevaDe(x) !== x.cambio.lleva) return llevaDe(x) > 1 ? 'Ahora se vende en promoción.' : `La promoción terminó. Ahora cuesta ${dolares(precioFinal(x))}.`;
  return `El precio cambió de ${dolares(x.cambio.precio)} a ${dolares(precioFinal(x))}.`;
}
