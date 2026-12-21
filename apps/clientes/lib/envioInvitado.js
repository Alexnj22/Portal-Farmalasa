// El envío de una reserva sin cuenta, para no pagarla dos veces (Revisión,
// 2026-12-21).
//
// La clave de envío vivía en la pantalla: salir y volver a entrar hacía otra, y
// para el servidor eso es OTRA reserva y otro cobro. Ahora lo que se mandó se
// guarda en el llavero, con su clave, ANTES de mandarlo, y se borra sólo cuando
// se sabe en qué quedó:
//   · el servidor la creó (ya hay token, y se guardó), o
//   · el servidor dijo `rechazada: true`: no creó nada.
// Cualquier otra respuesta (la señal cortada, un 503, algo ilegible) no dice si
// se creó. La próxima vez se manda LO MISMO con la MISMA clave, aunque el
// carrito haya cambiado, y recién después se manda lo nuevo.
import { llamar } from './api';
import { guardarSecreto, leerSecreto } from './llavero';

const CLAVE = 'puntos_salud_envio_invitado';
const azar = () => Math.random().toString(36).slice(2, 12);
const nuevaClave = () => `inv-${Date.now().toString(36)}-${azar()}${azar()}`;

// Compacto: el llavero admite unos 2048 bytes por valor.
const compactar = ({ clave, datos }) => ({ clave, datos: { ...datos, items: datos.items.map((x) => [x.id, x.factor, x.cantidad]) } });
const abrir = (g) => (g?.clave && Array.isArray(g.datos?.items)
  ? { clave: g.clave, datos: { ...g.datos, items: g.datos.items.map(([id, factor, cantidad]) => ({ id, factor, cantidad })) } } : null);

/** ¿Es la misma compra? La versión de las condiciones no la hace otra. */
const huella = ({ acepta_terminos: _v, ...d }) => JSON.stringify([d.nombres, d.apellidos, d.documento, d.telefono, d.branch_id, d.total_esperado,
  d.items.map((x) => [x.id, x.factor, x.cantidad])]);

/**
 * Manda la reserva. Devuelve:
 *   { estado: 'creada', r, anterior }  `anterior`: es la que había quedado sin
 *                                      saber, y no lo que hay ahora en el carrito
 *   { estado: 'rechazada', mensaje }   no se creó nada
 *   { estado: 'sin_confirmar' }        no se sabe: la próxima va con la misma clave
 *   { estado: 'sin_espacio' }          no se pudo guardar, así que no se mandó
 *
 * Con 'creada', quien llama guarda el token y DESPUÉS llama a `envioResuelto`.
 */
export async function enviarReserva(datos, idDispositivo) {
  const mandar = (e) => llamar('invitado_reservar', { ...e.datos, clave_envio: e.clave, id_dispositivo: idDispositivo });
  const viejo = abrir(await leerSecreto(CLAVE));
  if (viejo) {
    const anterior = huella(viejo.datos) !== huella(datos);
    const r = await mandar(viejo);
    if (r?.ok && r.token) return { estado: 'creada', r, anterior };
    if (r?.rechazada !== true) return { estado: 'sin_confirmar' };
    if (!(await envioResuelto())) return { estado: 'sin_espacio' };
    if (!anterior) return { estado: 'rechazada', mensaje: r.mensaje };
  }
  const nuevo = { clave: nuevaClave(), datos };
  if (!(await guardarSecreto(CLAVE, compactar(nuevo)))) return { estado: 'sin_espacio' };
  const r = await mandar(nuevo);
  if (r?.ok && r.token) return { estado: 'creada', r, anterior: false };
  if (r?.rechazada !== true) return { estado: 'sin_confirmar' };
  await envioResuelto();
  return { estado: 'rechazada', mensaje: r.mensaje };
}

/** Ya se sabe en qué quedó: la siguiente reserva lleva otra clave. */
export const envioResuelto = () => guardarSecreto(CLAVE, null);
