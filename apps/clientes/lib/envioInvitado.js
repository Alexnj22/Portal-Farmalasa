// El envío de una reserva sin cuenta, para no pagarla dos veces (Revisión,
// 2026-12-21).
//
// La clave de envío vivía en la pantalla: salir y volver a entrar hacía otra, y
// para el servidor eso es OTRA reserva y otro cobro. Ahora la clave y la compra
// (sucursal, productos y total; nunca nombre, DUI ni teléfono) se guardan ANTES
// de mandar, y se borran sólo cuando se sabe en qué quedó:
//   · el servidor la creó (ya hay token, y se guardó), o
//   · el servidor dijo `rechazada: true`, o que esa clave no existe.
// Cualquier otra respuesta (la señal cortada, un 503, algo ilegible) no dice si
// se creó. Con la misma compra se manda otra vez con la MISMA clave. Con otra
// compra no se manda la vieja: se pregunta por su clave, sin crear nada.
import { llamar } from './api';
import { idSeguro } from './idSeguro';
import { guardarSecreto, leerSecreto } from './llavero';
import { huellaDeItems } from './reservaInvitada';

export const CLAVE_ENVIO = 'puntos_salud_envio_invitado';
const CLAVE = CLAVE_ENVIO;
// Con la clave se recupera el token de la reserva, y con él el código: tiene que
// ser imposible de adivinar.
const nuevaClave = () => { try { return `inv-${idSeguro()}`; } catch { return null; } };
const compraDe = (d) => `${d.branch_id}|${d.total_esperado}|${huellaDeItems(d.items)}`;

/**
 * Manda la reserva. Devuelve:
 *   { estado: 'creada', r, anterior, mismaCompra }  `anterior`: ya estaba hecha.
 *                                      `mismaCompra`: es lo que hay en el carrito
 *   { estado: 'rechazada', motivo, mensaje }   no se creó nada
 *   { estado: 'sin_confirmar' }        no se sabe: la próxima va con la misma clave
 *   { estado: 'sin_leer' }             no se pudo leer lo guardado: no se mandó
 *   { estado: 'sin_espacio' }          no se pudo guardar: no se mandó
 *
 * Con 'creada', quien llama guarda el token y DESPUÉS llama a `envioResuelto`.
 */
export async function enviarReserva(datos, idDispositivo) {
  const leido = await leerSecreto(CLAVE);
  if (!leido.ok) return { estado: 'sin_leer' };
  let envio = leido.valor?.clave ? leido.valor : null;
  if (envio && envio.compra !== compraDe(datos)) {
    const c = await llamar('invitado_envio', { clave_envio: envio.clave });
    if (c?.ok && c.existe === true && c.token) return { estado: 'creada', r: c, anterior: true, mismaCompra: false };
    if (!(c?.ok && c.existe === false)) return { estado: 'sin_confirmar' };
    envio = null;
  }
  if (!envio) {
    const clave = nuevaClave();
    if (!clave) return { estado: 'rechazada', mensaje: 'No pudimos preparar tu reserva. Actualiza la app e intenta de nuevo.' };
    envio = { clave, compra: compraDe(datos) };
    if (!(await guardarSecreto(CLAVE, envio))) return { estado: 'sin_espacio' };
  }
  const r = await llamar('invitado_reservar', { ...datos, clave_envio: envio.clave, id_dispositivo: idDispositivo });
  // `anterior` también lo dice el servidor: esa clave ya tenía reserva.
  if (r?.ok && r.token) return { estado: 'creada', r, anterior: r.anterior === true, mismaCompra: true };
  if (r?.rechazada !== true) return { estado: 'sin_confirmar' };
  await envioResuelto();
  return { estado: 'rechazada', motivo: r.motivo, mensaje: r.mensaje };
}

/** Ya se sabe en qué quedó: la siguiente reserva lleva otra clave. */
export const envioResuelto = () => guardarSecreto(CLAVE, null);
