// Lo que respondió «DUI visto» (`app/dui-visto.js`), para la pantalla que lo
// abrió: la ficha relee y la preventa cambia de cliente si el teléfono no era
// suyo (en el portal es un diálogo y lo recibe directo). `{ de, customer_id }`.
let pendiente = null;
export const dejarDuiVisto = (r) => { pendiente = r ?? null; };
/** Sólo lo recoge quien lo pidió: `de` es el cliente que se mandó a confirmar. */
export const tomarDuiVisto = (de) => {
  if (!pendiente || Number(pendiente.de) !== Number(de)) return null;
  const m = pendiente; pendiente = null; return m;
};
