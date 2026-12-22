// Lo que respondió «DUI visto» (`app/dui-visto.js`), para las pantallas que
// esperan (en el portal es un diálogo y lo reciben directo). Son dos avisos:
// · `tomarDuiVisto`: la pantalla que lo abrió relee.
// · `tomarCambioDeCliente`: el teléfono no era suyo y la persona pasó a otro
//   cliente. Lo recoge la preventa aunque el DUI se haya confirmado desde los
//   datos del cliente, que ya se llevaron el otro aviso: con la cuenta anterior,
//   la venta quedaría a nombre de otra persona.
import { clienteTrasElDui } from '@nucleo/utils/duiVisto';

let pendiente = null;
const cambios = new Map();

/** `{ de, customer_id }`: el cliente que se mandó a confirmar y el que respondió la base. */
export const dejarDuiVisto = (r) => {
  pendiente = r ?? null;
  const otro = clienteTrasElDui(r, r?.de);
  if (otro) cambios.set(Number(r.de), otro);
};

/** Sólo lo recoge quien lo pidió: `de` es el cliente que se mandó a confirmar. */
export const tomarDuiVisto = (de) => {
  if (!pendiente || Number(pendiente.de) !== Number(de)) return null;
  const m = pendiente; pendiente = null; return m;
};

/** El cliente al que pasó `de`, una sola vez; `null` si no cambió. */
export const tomarCambioDeCliente = (de) => {
  const otro = cambios.get(Number(de)) ?? null;
  cambios.delete(Number(de));
  return otro;
};
