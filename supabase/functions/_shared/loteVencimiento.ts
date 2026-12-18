// Lote y vencimiento de un renglón de compra, leídos del texto del proveedor.
//
// ── Por qué esto vive APARTE y con pruebas ─────────────────────────────────
// Es lógica de expresiones regulares sobre texto que escriben quince empresas
// distintas, y lo que produce entra al inventario como **fecha de vencimiento
// de un medicamento**. Un lote inventado o un mes corrido no dan error: se
// descubren contando, o no se descubren.
//
// Por eso son funciones puras, sin `fetch` ni base de datos, y por eso
// `tests/unit/loteVencimiento.test.js` las ejercita con cadenas LITERALES de
// producción — las mismas que mandan COFARSAL, GAMMA, LETERAGO y los demás.
//
// ── La regla que lo simplifica todo ────────────────────────────────────────
// **El vencimiento se guarda como MES Y AÑO, día 1.** Confirmado contra los
// datos: de las 24,776 líneas de compra de los últimos diez meses, las 24,776
// tienen día 1 (las 483 con otro día son de antes de nov-2025, de una
// convención muerta). Así que el día que imprime el proveedor es ruido:
// `01/01/2030`, `31/10/2027`, `04/2028` y `(V-12-27)` terminan todos igual.

// COFARSAL manda el salto de línea ESCRITO —barra y `r`, dos caracteres—, no
// el carácter: `…PHARMEDIC \rLote: I5075 …`. Entre `r` y `L` no hay límite de
// palabra, así que `\blote\b` no veía el rótulo: se leía el vencimiento y el
// lote no (factura 7828, 2026-11-28). Se trata como el espacio que quiso ser.
export const norm = (s: string) => (s ?? "").replace(/\\[rnt]/g, " ").replace(/\s+/g, " ").trim();
export const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const MES_ES = /^(0?[1-9]|1[0-2])$/;

/**
 * Cualquier fecha que escriba un proveedor → `AAAA-MM-01`, o null.
 *
 * `anioRef` es el año contra el que se juzga si la fecha es creíble; se pasa
 * para que las pruebas no dependan del reloj.
 */
export function aMesYAnio(bruto: string | null, anioRef = new Date().getUTCFullYear()): string | null {
  if (!bruto) return null;
  const p = String(bruto).trim().split(/[\/\-.]/).filter(Boolean);
  let mes: string, anio: string;

  if (p.length === 3 && /^\d{4}$/.test(p[0])) {   // aaaa-mm-dd (BRANDSTAR) — el día se descarta
    [anio, mes] = p;
  } else if (p.length === 3) {     // dd/mm/aaaa — el día se descarta
    [, mes, anio] = p;
  } else if (p.length === 2) {     // mm/aaaa  o  mm/aa
    [mes, anio] = p;
  } else return null;

  if (!MES_ES.test(mes)) return null;
  if (anio.length === 2) anio = String(2000 + Number(anio));
  if (!/^\d{4}$/.test(anio)) return null;

  // La ventana importa MÁS de lo que parece. Con `2000..2100`, el precio
  // `12.00` de LETERAGO se leía como diciembre del 2000 —mes 12, año 00— y eso
  // corría el ancla un campo: devolvía `false` como número de lote, que es
  // literalmente lo que ese proveedor manda como descripción.
  const a = Number(anio);
  if (a < anioRef - 5 || a > anioRef + 20) return null;

  return `${anio}-${String(Number(mes)).padStart(2, "0")}-01`;
}

// De la más específica a la más suelta. El orden importa: `dd/mm/aaaa` tiene
// que probarse antes que `mm/aaaa`, o la primera mitad se leería como mes y año.
const FECHAS = [
  // BRANDSTAR (2026-11-05): `LOTE:BFB028 FECHA VENC.:2029-02-28` — rótulo
  // abreviado y fecha al revés. Sin esta línea el lote se leía y el
  // vencimiento no, y la carga de un regulado quedaba frenada renglón por renglón.
  /(?:fecha\s*venc\.?|venc\.?|vence|vencimiento|caducidad|\bv)\s*[:.]?\s*(\d{4}[\/\-.]\d{1,2}[\/\-.]\d{1,2})/i,
  /(?:fecha\s*exp\.?|fecha\s*venc\.?|venc\.?|vence|vencimiento|caducidad|v)\s*[:.]?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4})/i,
  /\(\s*v\s*-\s*(\d{1,2}\s*-\s*\d{2,4})\s*\)/i,          // VIJOSA: (V-12-27)
  // ROWALT: `L: 28H26  V: 08/29` — mes/año corto con rótulo (2026-11-05).
  /(?:fecha\s*venc\.?|venc\.?|vence|vencimiento|caducidad|\bv)\s*[:.]?\s*(\d{1,2}[\/\-.]\d{2}(?:\d{2})?)(?![\/\-.\d])/i,
  /(\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{4})/,
  // GAMMA: 04/2028. Sin `\b` al final: INCOFA pega el rótulo a la fecha
  // («05/2029Lote Vence») y entre `9` y `L` no hay límite de palabra.
  /(\d{1,2}[\/\-.]\d{4})(?!\d)/,
];

const LOTES = [
  // `\blote\b`: la palabra entera. Sin los límites, «CLOTEN UÑAS» (RODIM) y
  // «Lotesoft» (LETERAGO) se leían como rótulo y devolvían «N» y «soft»
  // (cruce contra lo cargado en octubre, 2026-11-05).
  /(?:n[uú]mero\s+de\s+)?\blote\b\s*[:.]?\s*([A-Za-z0-9._\-\/]+)/i,
  // FARNET: `CEFACTAL … 60 ML.@@DX612 - Vence: 30/05/2028`.
  /@@\s*([A-Za-z0-9][A-Za-z0-9._\-\/]*)\s*-\s*venc/i,
  /\bl0te\s*[:.]?\s*([A-Za-z0-9._\-\/]+)/i,
  // DROMEDIC y REDIFAR: `L: 6E004 V:05/2030`. Con los dos puntos: una `L`
  // suelta sin ellos es demasiado común en un nombre.
  /\bL\s*:\s*([A-Za-z0-9][A-Za-z0-9._\-\/]*)/,
  // FARMEX: `L 25C2703 V 30/3/2027` — rótulos de una letra, sin puntuación.
  /\bL\s+([A-Za-z0-9][A-Za-z0-9._\-\/]{2,})\s+V\s+\d/,
  // LANCASCO (facturador «Factured»): `L.14360 (6) V.2028-04-30` — lote, las
  // unidades de ese lote entre paréntesis y el vencimiento (2026-11-05).
  /\bL\.\s*([A-Za-z0-9][A-Za-z0-9\-\/]{2,})\s*(?:\(\s*\d+\s*\)\s*)?V\.\s*\d/,
];

const MESES: Record<string, number> = {
  ENE: 1, JAN: 1, FEB: 2, MAR: 3, ABR: 4, APR: 4, MAY: 5, JUN: 6, JUL: 7,
  AGO: 8, AUG: 8, SEP: 9, SET: 9, OCT: 10, NOV: 11, DIC: 12, DEC: 12,
};

/**
 * Un lote de verdad tiene al menos dos caracteres alfanuméricos.
 *
 * Sin esto, IMBERTON —que rotula «cantidad - lote - fecha caducidad»— devolvía
 * el guion como número de lote: un dato que parece válido y no lo es entra al
 * inventario sin que nada avise.
 */
/**
 * ¿Es un código de barras y no un lote? (usuario, 2026-12-02: «no se debe
 * guardar el código de barras como lote»). Cinco productos entraron así en
 * compras de enero a octubre —DERMA 3 CREMA con `7410061200098`— y el «lote»
 * viajó en los pedidos de Bodega a las sucursales.
 *
 * Un GTIN: sólo dígitos, 12 a 14 (UPC-A, EAN-13, GTIN-14) y el dígito de
 * control bueno. Medido contra las existencias: los únicos lotes de 12 a 14
 * dígitos eran esos cinco códigos; los lotes numéricos reales tienen 4 a 10.
 * Gemelo: `loteEsCodigoDeBarras` en `src/utils/cargaDeCompra.js`.
 */
export function esCodigoDeBarras(s: string | null | undefined): boolean {
  const d = String(s ?? "").trim();
  if (!/^\d{12,14}$/.test(d)) return false;
  let suma = 0;
  for (let i = d.length - 2, peso = 3; i >= 0; i--, peso = 4 - peso) suma += Number(d[i]) * peso;
  return (10 - (suma % 10)) % 10 === Number(d[d.length - 1]);
}

export const loteValido = (s: string | null): string | null =>
  s && s.replace(/[^A-Za-z0-9]/g, "").length >= 2
    && !esCodigoDeBarras(s)
    // INCOFA rotula DESPUÉS del valor («26F194 05/2029Lote Vence»): leído
    // como «Lote: X», X era la palabra «Vence».
    && !/^(vence|venc|vencimiento|fecha|caducidad|exp)$/i.test(s) ? s : null;

/**
 * Un empaque con DOS lotes (2026-11-25): ampollas que traen dos componentes,
 * cada uno con su lote. LETERAGO lo escribe en el mismo campo —
 * `|251077K 251100K|30/11/2028|` (Sertal forte C)— y el campo, por llevar un
 * espacio, se descartaba como «nombre de producto»: el regulado quedaba sin
 * lote y frenaba la carga. No se reparte la cantidad (una caja no se parte):
 * es UN lote compuesto, `251077K-251100K`, unido con guion porque así lo
 * escribe Bodega en el sistema: ese mismo Sertal ya existe como
 * `251077K-251100K` (cargado a mano el 7-nov), y en las existencias los lotes
 * dobles con guion son 16 contra 3 con barra. Con otra unión el sistema
 * abriría un SEGUNDO lote para la misma caja.
 *
 * Exige de 2 a 3 piezas y que CADA una parezca un lote (4+ caracteres, con un
 * dígito, sin espacios): un nombre como «Sertal compuesto 15mg / 2ml» no pasa.
 * Una pieza repetida (`4002A/4002A`) cuenta una vez. Devuelve nulo si no es
 * compuesto.
 */
export function loteCompuesto(campo: string | null): string | null {
  const piezas = String(campo ?? "").trim().split(/\s*[\/,;]\s*|\s+/).filter(Boolean);
  if (piezas.length < 2 || piezas.length > 3) return null;
  if (!piezas.every((x) => /^[A-Za-z0-9\-]{4,}$/.test(x) && /\d/.test(x))) return null;
  const unicas = [...new Set(piezas.map((x) => x.toUpperCase()))];
  return unicas.length > 1 ? unicas.join("-") : unicas[0];
}

/**
 * El token pegado ANTES de la fecha, como lote (2026-11-05). Es como lo
 * escriben las columnas sin rótulo de INCOFA (`26F194 05/2029`), DROGUERÍA
 * CENTROAMERICANA (`261813 01/03/2030`) y MEDIDENT, que además lo pega al
 * importe (`221.85H60016 31/07/2028`). Exige 4+ caracteres y un dígito para no
 * traerse una cantidad («X 30») ni una palabra.
 */
function tokenAntesDeLaFecha(antes: string): string | null {
  // MONTREAL (2026-12-18) escribe `<lote> V. dd-mm-aaaa` y el lote a veces es
  // sólo número (`BEBELAC #2 900 G 101558005 V. 01-08-2028`): sin letra no
  // pasaba por `loteSinRotulo`, y acá el último token era el rótulo «V.». Se
  // salta el rótulo y se toma el token de antes, con su «L» si la trae.
  const ult = antes.trim().replace(/\s+V\.$/i, "").split(/\s+/).pop() ?? "";
  const tok = ult.replace(/^\d+\.\d{2}(?=[A-Za-z])/, "");
  if (!/^[A-Za-z0-9][A-Za-z0-9\-\/]{3,}$/.test(tok) || !/\d/.test(tok)) return null;
  return loteValido(tok);
}

/**
 * El lote SIN rótulo, que es como lo manda casi la mitad de los proveedores.
 *
 * Se apoya en el vencimiento: el lote es lo que está **pegado antes** de la
 * fecha. No se busca «algo que parezca un lote» —eso devuelve presentaciones y
 * gramajes—; se usa la fecha como ancla, que sí se reconoce sola.
 */
export function loteSinRotulo(t: string, anioRef?: number): string | null {
  // (0) IMBERTON escribe el ENCABEZADO y después los valores en ese orden:
  //     `… cantidad - lote - fecha caducidad 2 - 790748N11 - 18-07-2027`
  const imb = t.match(/cantidad\s*-\s*lote\s*-\s*fecha\s+caducidad\s+\S+\s*-\s*(\S+)\s*-/i);
  if (imb) { const c = loteValido(imb[1]); if (c) return c; }

  // (a) Entre `|`: el campo justo antes del que es una fecha.
  //     `OVESTIN CREMA 1MG. X 15GR.|B22625K|30/11/2027|7.000000`
  const partes = t.split("|").map((x) => x.trim());
  if (partes.length >= 3) {
    for (let i = 1; i < partes.length; i++) {
      if (aMesYAnio(partes[i], anioRef) && partes[i].split(/[\/\-.]/).length >= 2) {
        // Un prefijo corto separado del número (OVIDIO VIDES `|F 250593|`,
        // LETERAGO `|L 5099S1|`) es el lote con un espacio de más: en el
        // sistema quedó `F250593`.
        const campo = /^[A-Za-z]{1,2}\s+[A-Za-z0-9]*\d[A-Za-z0-9]{2,}$/.test(partes[i - 1]) ? partes[i - 1].replace(/\s+/, "") : partes[i - 1];
        const cand = loteValido(campo);
        // El nombre del producto también va entre `|`, pero lleva espacios;
        // un número de lote no.
        if (cand && !/\s/.test(cand)) return cand;
        // Salvo el empaque con dos lotes, que van juntos en el mismo campo.
        const compuesto = loteCompuesto(partes[i - 1]);
        if (compuesto) return compuesto;
      }
    }
  }

  // (b) Sin separadores y con la fecha rotulada: el token pegado antes del
  //     rótulo. Se exige que mezcle letra y dígito para no traerse el `30` de
  //     «X 30».  `GASTROFLUX 10MG X 30 L138601 V. 01-11-2028`
  const m = t.match(/([A-Za-z0-9][A-Za-z0-9._\-\/]{2,})\s+(?:v\.|vence|vencimiento|f\.?\s*exp)/i);
  // Que no sea la fecha con el rótulo pegado (INCOFA: «05/2029Lote Vence»).
  if (m && /[A-Za-z]/.test(m[1]) && /\d/.test(m[1]) && !/^\d{1,2}[\/\-.]\d{2,4}/.test(m[1])) return loteValido(m[1]);

  return null;
}

/**
 * Un producto que llegó en VARIOS lotes y la factura dice cuántas unidades
 * trae cada uno (2026-11-25). Medido en las 3,849 facturas guardadas: 7
 * renglones, de dos proveedores, cada lote con su propio vencimiento.
 *
 *   VIJOSA    `LOTE: 2602054A (V-08-29) CANT: 24 LOTE: 2509184A (V-03-29) CANT: 6`
 *   COFARSAL  `Lote: 0045895 Cant.: 11. Fecha Exp.: 01/11/2029\rLote: 0045897 Cant.: 31. …`
 *
 * Sin esto se leía sólo el primer lote y el segundo había que escribirlo a
 * mano. Devuelve los lotes con su cantidad EN UNIDADES DE LA FACTURA, o nulo si
 * hay menos de dos rótulos «Lote:» o a alguno le falta el lote o la cantidad:
 * un desglose a medias no se adivina.
 */
export function variosLotesEnTexto(s: string, anioRef?: number): { lote: string; vence: string | null; cantidad: number }[] | null {
  const t = norm(s);
  const marcas = [...t.matchAll(/\blote\s*[:.]\s*/gi)];
  if (marcas.length < 2) return null;
  const out: { lote: string; vence: string | null; cantidad: number }[] = [];
  for (let k = 0; k < marcas.length; k++) {
    const ini = (marcas[k].index ?? 0) + marcas[k][0].length;
    const fin = k + 1 < marcas.length ? (marcas[k + 1].index ?? t.length) : t.length;
    const seg = t.slice(ini, fin);
    const lote = loteValido(seg.match(/^([A-Za-z0-9][A-Za-z0-9._\-\/]*)/)?.[1] ?? null);
    const cantidad = Number(seg.match(/\bcant(?:idad)?\.?\s*[:.]?\s*(\d+(?:\.\d+)?)/i)?.[1]);
    if (!lote || !(cantidad > 0)) return null;
    out.push({ lote, vence: deTextoLibre(seg, anioRef).vence, cantidad });
  }
  return out;
}

/** Lote y vencimiento escondidos en el texto libre de un renglón. */
export function deTextoLibre(s: string, anioRef?: number): { lote: string | null; vence: string | null } {
  const t = norm(s);

  // CEFA: `D56307/31MAR28` — lote, barra y la fecha con el mes en letras.
  const cefa = t.match(/\b([A-Za-z0-9]{3,})\/\d{1,2}(ENE|JAN|FEB|MAR|ABR|APR|MAY|JUN|JUL|AGO|AUG|SEP|SET|OCT|NOV|DIC|DEC)(\d{2,4})\b/i);
  if (cefa) {
    const v = aMesYAnio(`${MESES[cefa[2].toUpperCase()]}/${cefa[3]}`, anioRef);
    if (v) return { lote: loteValido(cefa[1]), vence: v };
  }
  // INVERSIONES HOSPITALARIAS: `… P.P 21.00| 09/27 | 25I245-1` — la fecha
  // (mes/año corto) y DESPUÉS el lote, al final de la descripción.
  const hosp = t.match(/\|\s*(\d{1,2}\/\d{2})\s*\|\s*([A-Za-z0-9][A-Za-z0-9.\-\/]+)\s*$/);
  if (hosp) {
    const v = aMesYAnio(hosp[1], anioRef);
    if (v) return { lote: loteValido(hosp[2]), vence: v };
  }

  let vence: string | null = null;
  let antesDeLaFecha = "";
  // Todas las coincidencias, no sólo la primera: en INCOFA `20.0000` (un
  // porcentaje) parece «mes 20» y tapaba la fecha de verdad que viene después.
  buscar: for (const re of FECHAS) {
    for (const m of t.matchAll(new RegExp(re.source, re.flags + "g"))) {
      vence = aMesYAnio(m[1], anioRef);
      if (vence) { antesDeLaFecha = t.slice(0, (m.index ?? 0) + m[0].indexOf(m[1])); break buscar; }
    }
  }
  let lote: string | null = null;
  // Todas las coincidencias de cada patrón: la primera puede ser un rótulo
  // falso que `loteValido` descarta, y detrás venir el de verdad.
  buscarLote: for (const re of LOTES) {
    for (const m of t.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"))) {
      lote = loteValido(m[1]); if (lote) break buscarLote;
    }
  }
  if (!lote) lote = loteSinRotulo(t, anioRef);
  if (!lote && vence) lote = tokenAntesDeLaFecha(antesDeLaFecha);
  return { lote, vence };
}

/**
 * El NOMBRE del producto, sin lo que el proveedor le pegó alrededor.
 *
 * Hace falta para emparejar: buscar el producto con la descripción cruda le
 * mete al parecido de nombre el lote, la fecha y la cantidad, que son ruido
 * distinto en cada renglón. Medido: pasar la descripción cruda deja **28% de
 * renglones sin ningún candidato**; con el nombre limpio, 9%.
 *
 * Dos limpiezas, en este orden:
 *   1. El tramo con más letras de los separados por `|`. El `|` va al revés
 *      según el proveedor —COFARSAL escribe `LAB|NOMBRE` y DROGUERÍA AMERICANA
 *      `NOMBRE|lote|fecha|cant`—, y el tramo más largo es el nombre en los dos.
 *   2. La cola administrativa (lote, vencimiento, cantidad), que cada uno
 *      rotula a su manera.
 */
export function nombreLimpio(descripcion: string): string {
  const t = norm(descripcion);
  if (!t) return "";
  const tramo = t.split("|")
    .map((x) => x.trim())
    .sort((a, b) => b.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, "").length
                  - a.replace(/[^A-Za-zÁÉÍÓÚÑáéíóúñ]/g, "").length)[0] ?? t;
  return norm(
    tramo
      .replace(/(?:^|\s)(?:lote|l0te)\s*[:.].*$/i, "")
      .replace(/(?:^|\s)(?:vence|vencimiento|fecha\s*exp\.?|fecha\s*venc\.?|caducidad)\s*[:.].*$/i, "")
      .replace(/(?:^|\s)cant(?:idad)?\s*[:.].*$/i, "")
      .replace(/\s*cantidad\s*-\s*lote.*$/i, "")
      .replace(/\s*\(\s*v\s*-\s*\d{1,2}\s*-\s*\d{2,4}\s*\).*$/i, "")
      .replace(/\s+v\.\s+\d{1,2}[-/]\d{1,2}[-/]\d{2,4}.*$/i, "")
      .replace(/\s*\d{1,2}[\/\-.]\d{1,2}[\/\-.]\d{2,4}\s*$/, "")
      // La cantidad suelta al final tiene que ser un token propio: sin el
      // `\s+`, `L60640` perdía su cola y quedaba `L6`.
      .replace(/\s+\d{1,4}(\.\d+)?\s*$/, ""),
  );
}

export type Leido = { lote: string | null; vence: string | null; de: string };

/**
 * Lote y vencimiento de un renglón: primero de su propia descripción, y sólo
 * si no están, del texto del PDF.
 *
 * En el PDF NO se busca a ciegas: se ancla en lo que el JSON ya dice de ese
 * renglón —la descripción y la cantidad— y se lee lo que queda en medio. Los
 * dos extremos son conocidos, así que no hay que adivinar cuál número de la
 * línea es cuál.
 *
 * Devuelve nulo cuando ninguna ancla aparece. **Que la pantalla lo pida es
 * preferible a inventar un vencimiento**, que es un dato sanitario.
 */
/** ¿La fecha viene con su rótulo (Vence, Venc., Exp., V:)? */
function venceRotulado(s: string): boolean {
  return /(?:fecha\s*venc|fecha\s*exp|\bvenc|vencimiento|caducidad|\bv)\s*[:.]?\s*\d/i.test(s);
}

/**
 * GUARDADO (ALCON) escribe `LOTE: 139H6-0128 - VENCE: 30/01/2028`: el
 * `-0128` es el vencimiento (mes y año) pegado al lote, y en el sistema el
 * lote es `139H6`. Se quita sólo si coincide con el vencimiento leído.
 */
export function sinSufijoDeFecha(lote: string | null, vence: string | null): string | null {
  if (!lote || !vence) return lote;
  const m = lote.match(/^(.+?)-(\d{2})(\d{2})$/);
  if (m && vence.slice(5, 7) === m[2] && vence.slice(2, 4) === m[3]) return m[1];
  return lote;
}

export function loteYVence(textoPdf: string, item: any, anioRef?: number, otras: string[] = []): Leido {
  const desc = norm(String(item?.descripcion ?? ""));
  if (!desc) return { lote: null, vence: null, de: "sin descripción" };

  // (0) La propia descripción del JSON. Diez de los quince proveedores meten
  //     ahí el lote y el vencimiento, así que ni hace falta abrir el PDF.
  const enDesc = deTextoLibre(desc, anioRef);
  if (enDesc.lote || enDesc.vence) return { ...enDesc, de: "descripcion" };

  const t = norm(textoPdf ?? "");
  if (!t) return { lote: null, vence: null, de: "no encontrado" };

  // (A) Columnas sin rótulo — GAMMA: `código descripción LOTE VENCE cant precio`.
  const cant = Number(item?.cantidad ?? 0);
  const cantTxt = Number.isFinite(cant) && cant > 0 ? cant.toFixed(2) : null;
  const re = new RegExp(
    escapar(desc) + "\\s+(.{0,40}?)\\s*" + (cantTxt ? escapar(cantTxt) : "\\d+\\.\\d{2}") + "\\b",
  );
  const m = t.match(re);
  if (m) {
    const medio = norm(m[1]);
    // FARMEX: `… L 25C2703 V 30/3/2027 10.58 …` — rotulado adentro del tramo.
    const rot = deTextoLibre(medio, anioRef);
    if (rot.lote && rot.vence) return { ...rot, de: "pdf/columnas" };
    const f = medio.match(/(\d{1,2}[\/\-.]\d{2,4}(?:[\/\-.]\d{2,4})?)\s*$/);
    const vence = f ? aMesYAnio(f[1], anioRef) : null;
    // Un lote es UN token. Sin esto, cuando la columna no traía nada se
    // tomaba lo que hubiera en medio: `0.4817 0.00 2.8902 2` (Gatorade) o
    // `UN 5.31 0.00 …` (ferretería) entraban como número de lote (2026-11-05).
    const cand = norm(f ? medio.slice(0, f.index) : medio);
    const lote = /\s/.test(cand) || /^\d+\.\d+$/.test(cand) ? null : loteValido(cand || null);
    if (lote || vence) return { lote, vence, de: "pdf/columnas" };
  }

  // (B) Rótulos explícitos — MENFAR: `descripción Lote: X Vencimiento: Y`.
  //     Ventana corta para no traerse el lote del renglón siguiente.
  //     Sin distinguir mayúsculas: GUARDADO escribe «Fco x 10 ml» en el JSON
  //     y «FCO X 10 ML» en el PDF, y no se encontraba (2026-11-05).
  const i = t.toUpperCase().indexOf(desc.toUpperCase());
  if (i >= 0) {
    let ventana = t.slice(i + desc.length, i + desc.length + 120);
    // La ventana termina donde empieza OTRO renglón del documento. RONASA no
    // rotula el lote de una oferta y la ventana se traía el «LOTE: 260602» de
    // FURONTAL, el producto de abajo (cruce de octubre). No se corta en el
    // primer importe: DROMEDIC y REDIFAR ponen el lote DESPUÉS del precio.
    const VU = ventana.toUpperCase();
    for (const o of otras) {
      const on = norm(String(o ?? "")).toUpperCase();
      if (!on || on === desc.toUpperCase() || on.length < 6) continue;
      const k = VU.indexOf(on);
      if (k >= 0 && k < ventana.length) ventana = ventana.slice(0, k);
    }
    const r = deTextoLibre(ventana, anioRef);
    // Un vencimiento suelto (sin rótulo y sin lote al lado) en la ventana es
    // casi siempre la fecha del renglón siguiente: MEDICAL PHARMA pone la
    // fecha ANTES de cada producto, y VASOTRATE se llevaba la de VITANERAL.
    if (r.vence && !r.lote && !venceRotulado(ventana)) r.vence = null;
    if (r.lote || r.vence) return { ...r, lote: sinSufijoDeFecha(r.lote, r.vence), de: "pdf/rotulos" };
  }

  // (C) Anclado en el PRECIO — FARMEX: el JSON dice «GOTAS SOLUCION OTICA» y
  //     el PDF «CETRAXAL PLUS 10ML L X577 V 30/9/2027 11.96»: la descripción no
  //     aparece, pero el precio unitario sí, pegado después de la fecha. Sólo
  //     si ese precio sale UNA vez y lo de antes trae lote Y vencimiento.
  const pu = Number(item?.precioUni ?? item?.precio_unitario);
  if (Number.isFinite(pu) && pu > 0) {
    const candidatos = new Set([pu.toFixed(2), pu.toFixed(4), String(pu)]);
    const hallados: Leido[] = [];
    for (const p of candidatos) {
      for (const m of t.matchAll(new RegExp("(?<![\\d.])" + escapar(p) + "(?![\\d])", "g"))) {
        const antes = t.slice(Math.max(0, (m.index ?? 0) - 70), m.index);
        // La fecha tiene que quedar PEGADA al precio. Sin esto el FLETE de
        // GAMMA ($1.13) se llevaba el lote del producto de antes, porque el
        // precio caía 20 caracteres después de su fecha.
        // Sin el punto como separador: «1.00» (una cantidad) pasaba por mes.año.
        if (!/(?:\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|\d{1,2}[\/\-]\d{2,4}|\d{4}-\d{2}-\d{2})\s*$/.test(antes)) continue;
        const r = deTextoLibre(antes, anioRef);
        if (r.lote && r.vence) hallados.push({ ...r, de: "pdf/precio" });
      }
    }
    const unicos = new Map(hallados.map((h) => [`${h.lote}|${h.vence}`, h]));
    if (unicos.size === 1) return [...unicos.values()][0];
  }

  return { lote: null, vence: null, de: "no encontrado" };
}
