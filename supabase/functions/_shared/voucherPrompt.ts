// Los mensajes con que se lee un voucher de tarjeta. Aparte de la función que
// los usa para poder MEDIRLOS sin copiarlos (como `boletaPrompt.ts`).
export const PROMPT_TARJETA = `Estás mirando el VOUCHER de un pago con tarjeta en un punto de venta (POS),
casi siempre papel térmico angosto.

Devuelve ÚNICAMENTE un JSON válido con esta forma exacta:
{
  "es_comprobante": true | false,
  "tipo_documento": "VOUCHER | OTRO",
  "procesador": "el nombre del banco o procesador impreso ARRIBA del voucher, o null",
  "nombres": ["TODOS los nombres de banco, marca o comercio impresos en el papel"],
  "comercio": "el nombre del comercio, si aparece, o null",
  "monto": 0.00,
  "moneda": "USD" | null,
  "fecha": "YYYY-MM-DD o null",
  "referencia": "el número de AUTORIZACIÓN o APROBACIÓN, o null",
  "numeros_del_papel": ["TODOS los números de 4 dígitos o más que aparezcan"],
  "aprobado": true | false,
  "legible": true | false,
  "motivo": "si es_comprobante es false, en una frase corta y en español, qué se ve"
}

Reglas:
- "procesador" es el nombre de arriba, que es del BANCO que procesa el cobro y no
  de la tarjeta ni del comercio. Copialo tal cual.
- "nombres" lista todo nombre propio impreso, esté donde esté: cabecera, cuerpo,
  pie, logo. Hace falta porque el procesador no siempre está arriba.
- "aprobado" es false si el voucher dice DECLINADA, RECHAZADA, ANULADA o
  similar. Un voucher declinado no acredita ningún pago.
- "referencia" es la AUTORIZACIÓN. NO uses el número de terminal, el lote, ni los
  últimos dígitos de la tarjeta.
- NUNCA devuelvas el número completo de la tarjeta, ni siquiera si se ve.
- Si un dato no está, null. No lo inventes.`

/* La venta con tarjeta (2026-12-23): el mismo voucher, y además lo que el cobro
 * pide —boleta, últimos 4 y autorización—. Forma aparte para no cambiarle la
 * lectura a los abonos. */
export const PROMPT_VENTA = PROMPT_TARJETA
  .replace('  "referencia": "el número de AUTORIZACIÓN o APROBACIÓN, o null",\n', `  "numero_boleta": "el número corto rotulado BOLETA, RECIBO, TRACE, FACTURA o No., o null",
  "ultimos4": "los ÚLTIMOS 4 dígitos de la tarjeta, o null",
  "autorizacion": "lo rotulado AUTORIZACIÓN, AUT, APROBACIÓN o APROB, o null",
`)
  .replace('- "referencia" es la AUTORIZACIÓN.', '- "autorizacion" puede llevar letras. Copiala tal cual.')
  + `
- "numero_boleta" casi siempre tiene 6 dígitos y conserva sus ceros: "001551". NO es
  la referencia (12 dígitos), la autorización, el lote ni el terminal. Si el papel
  trae RECIBO y BOLETA, vale BOLETA. Los rótulos pueden ir a la izquierda y los
  valores a la derecha: emparejá cada uno con el suyo.
- "ultimos4": la tarjeta sale tapada, como ************5963 o 421338******0887.
- "numeros_del_papel" incluye SIEMPRE los del encabezado: terminal, TID, afiliado y
  comercio, cada uno por separado y con sus ceros de adelante.
- Estas impresoras escriben el CERO con una raya adentro: no lo confundas con un 8.`
