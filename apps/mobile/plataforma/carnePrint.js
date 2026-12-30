// El carné de papel — la versión del TELÉFONO. Gemelo de
// `src/plataforma/carnePrint.js`.
//
// El teléfono no tiene impresora enchufada ni diálogo de impresión: el papel
// sale por la COLA de una sala (`encolarImpresion`), que lee el agente de su
// caja. Por eso aquí la sala es obligatoria — sin ella se dice, no se finge que
// salió. El documento es el MISMO del portal (`construirCarneDePapel`) y los
// bytes también (`textoParaElRollo` + `ticketEnBase64`): las barras las dibuja
// la impresora con el valor, no hace falta el SVG del navegador.
import { construirCarneDePapel } from '@nucleo/utils/carneDePapel';
import * as Print from 'expo-print';
import { leerAjustesDeImpresion, limpiarValorDeBarras, textoParaElRollo, ticketEnBase64 } from '@nucleo/utils/ticketPrint';
import { seCanceloLaImpresion } from '../componentes/pdf';
import { svgDeCodigoDeBarras } from './impresion';
import { encolarImpresion } from '@nucleo/data/impresion';

export { SIMBOLOGIA_DEL_CARNE, construirCarneDePapel } from '@nucleo/utils/carneDePapel';

export async function imprimirCarneDePapel(datos, { sala = null } = {}) {
  if (sala == null) {
    return { via: 'cola', ok: false, detalle: 'Desde el teléfono el carné sale por la caja de una sucursal. Elige cuál.' };
  }
  try {
    const { ancho } = leerAjustesDeImpresion();
    const { error } = await encolarImpresion({
      branchId: Number(sala),
      titulo: 'Carné del día',
      contenidoB64: ticketEnBase64(textoParaElRollo({ ancho, ...construirCarneDePapel(datos) })),
    });
    if (error) return { via: 'cola', ok: false, detalle: 'Esa sucursal no tiene una caja que reciba el documento. Elige otra.' };
    return { via: 'cola', ok: true, detalle: 'Se mandó a la caja de la sucursal. Sale en unos segundos.' };
  } catch (e) {
    return { via: 'cola', ok: false, detalle: e?.message || 'No se pudo mandar a imprimir.' };
  }
}

// ── La etiqueta del carné de PLÁSTICO ──────────────────────────────────────
// Gemelo de la web: la hoja de 85 × 30 mm con el nombre, su farmacia y las barras del PIN
// permanente, la que se lleva quien fabrica el carné. En la web sale por el
// diálogo del navegador; acá, por AirPrint (`expo-print`), que es su
// equivalente — NUNCA por la cola de la sala: un ticket con la credencial
// permanente quedaría sobre un mostrador, que es justo lo que el carné del día
// existe para evitar. El primer argumento (la ventana del navegador) no existe
// en el teléfono y se ignora.
export async function imprimirEtiquetaDeCarne(_win, { nombre, farmacia = '', valor } = {}) {
  const limpio = limpiarValorDeBarras(valor);
  if (!limpio) return { ok: false, motivo: 'Esa persona no tiene código de carné.' };
  const svg = await svgDeCodigoDeBarras(limpio, 'CODE128').catch(() => '');
  if (!svg) return { ok: false, motivo: 'No se pudo dibujar el código de barras.' };
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const html = `<html><head><meta charset="utf-8"><style>
    @page { margin: 0; size: 85mm 30mm; }
    html, body { margin: 0; padding: 0; }
    /* La hoja mide 30 mm: el contenido cabe entero o las barras pasan a otra. */
    div { box-sizing: border-box; width: 85mm; height: 29mm; padding: 3mm 4mm; overflow: hidden;
          font-family: Arial, sans-serif; text-align: center; break-inside: avoid; }
    h3 { margin: 0 0 1mm; font-size: 11pt; line-height: 5mm; font-weight: bold;
         white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    p { margin: 0 0 1.5mm; font-size: 8pt; line-height: 3.5mm; font-weight: bold;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    svg { display: block; margin: 0 auto; max-width: 75mm; height: 12mm; }
  </style></head><body><div><h3>${esc(nombre)}</h3><p>${esc(farmacia)}</p>${svg}</div></body></html>`;
  try {
    // 85 × 30 mm en puntos de imprenta (72 por pulgada).
    await Print.printAsync({ html, width: 241, height: 85 });
    return { ok: true };
  } catch (e) {
    if (seCanceloLaImpresion(e)) return { ok: false, cancelada: true };
    return { ok: false, motivo: e?.message || 'No se pudo imprimir.' };
  }
}
