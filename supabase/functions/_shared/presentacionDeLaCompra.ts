// En qué presentación entra una compra cuando su viñeta trae otro precio
// (usuario, 2026-12-22). MIENTRAS SE USE LA CAJA VIEJA hay una presentación por
// precio: con sólo el portal habrá una presentación con el precio por lote
// (docs/PLAN-PRESENTACIONES-VINETAS-Y-PRECIOS-2026-12-07.md) y este archivo se
// quita entero, con su llamada en `cargar-compra-erp`. No lo mezcles con lotes.
//
//   1. Si ya hay una de ese tamaño con ese Regular, entra ahí.
//   2. Si no, y del precio viejo no queda existencia, se actualiza la que hay.
//   3. Si queda, ésa no se toca: se usa otra del mismo tamaño cuyo precio ya se
//      agotó, se muestra una oculta, o se crea.
//   4. Si no se sabe si queda, se pregunta. Quien carga puede elegir otra siempre.

export interface Candidata {
  id: string;
  unidad: number;
  precio: number;
  nombre?: string;
  oculta?: boolean;
  /** Tiene otro código de barras: puede ser otro empaque. Sólo la usa quien la elige. */
  ajena?: boolean;
}

/** Una fila de `lotes_en_existencia_json`; `existencia` va en unidades. */
export interface LoteEnExistencia {
  existencia: number;
  vineta: number | null;
  vineta_unidades: number | null;
  vineta_confirmada: boolean | null;
}

export type Queda = "queda" | "agotado" | "no_se_sabe";

/** El id que lleva la línea mientras la presentación no existe. */
export const ID_NUEVA = "NUEVA";

export interface Eleccion {
  como: "unica" | "sin_vineta" | "igual" | "actualiza" | "reutiliza" | "muestra" | "crea" | "elegida" | "pregunta";
  /** Null sólo en «pregunta». */
  id: string | null;
  motivo: string;
  /** Lo que hay que contestar: cuántas hay sin precio confirmado y de qué precio se pregunta. */
  pregunta?: { precio: number; unidades: number };
  opciones: { id: string; precio: number; nombre: string; queda: Queda; unidades: number }[];
}

const mismo = (a: number, b: number) => Math.abs(a - b) < 0.005;
const dinero = (n: number) => `$${n.toFixed(2)}`;
const cuantas = (n: number) => `${n} ${n === 1 ? "unidad" : "unidades"}`;

/**
 * ¿Queda existencia con ese precio? Sólo cuenta la viñeta CONFIRMADA: la de los
 * demás lotes se supuso del catálogo. `lotes` null = no se pudieron leer.
 */
export function quedaDelPrecio(precio: number, unidad: number, lotes: LoteEnExistencia[] | null): { queda: Queda; unidades: number; sinConfirmar: number } {
  if (!lotes) return { queda: "no_se_sabe", unidades: 0, sinConfirmar: 0 };
  let unidades = 0, sinConfirmar = 0;
  for (const l of lotes) {
    const n = Number(l.existencia);
    if (!(n > 0)) continue;
    const v = Number(l.vineta), vu = Number(l.vineta_unidades);
    if (!l.vineta_confirmada || !(v > 0) || !(vu > 0)) { sinConfirmar += n; continue; }
    // La viñeta llevada al tamaño de esta presentación.
    if (Math.abs(v / vu * unidad - precio) < 0.005 * Math.max(1, unidad / vu)) unidades += n;
  }
  return { queda: unidades > 0 ? "queda" : sinConfirmar > 0 ? "no_se_sabe" : "agotado", unidades, sinConfirmar };
}

export function elegirPresentacion(x: {
  /** Las del mismo tamaño, visibles y ocultas. */
  candidatas: Candidata[];
  /** La que se usaría sin esta regla. */
  base: string;
  /** La viñeta de la compra; null = no se escribió. */
  vineta: number | null;
  lotes: LoteEnExistencia[] | null;
  /** Lo que eligió quien carga: un id o `ID_NUEVA`. */
  pedida?: string | null;
  /** Lo que contestó: por precio («7.51»), si queda producto. Sólo cuenta donde no se sabía. */
  quedan?: Record<string, boolean> | null;
}): Eleccion {
  const visibles = x.candidatas.filter((c) => !c.oculta);
  const base = visibles.find((c) => c.id === x.base) ?? visibles[0];
  const estadoDe = (c: Candidata) => {
    if (!(c.precio > 0)) return { queda: "agotado" as Queda, unidades: 0, sinConfirmar: 0 };
    const e = quedaDelPrecio(c.precio, c.unidad, x.lotes);
    const dijo = x.quedan?.[c.precio.toFixed(2)];
    if (e.queda !== "no_se_sabe" || typeof dijo !== "boolean") return e;
    // «Sí» no dice cuántas: pueden ser todas o algunas.
    return { ...e, queda: (dijo ? "queda" : "agotado") as Queda };
  };
  const estado = new Map(visibles.map((c) => [c.id, estadoDe(c)]));
  const opciones = visibles.map((c) => ({
    id: c.id, precio: c.precio, nombre: c.nombre ?? "Presentación", queda: estado.get(c.id)!.queda, unidades: estado.get(c.id)!.unidades,
  }));
  const da = (como: Eleccion["como"], id: string | null, motivo: string): Eleccion => ({ como, id, motivo, opciones });

  const v = x.vineta;
  if (x.pedida === ID_NUEVA && v != null && !visibles.some((c) => mismo(c.precio, v))) return da("crea", ID_NUEVA, "La elegiste: se crea otra con este precio.");
  if (x.pedida && visibles.some((c) => c.id === x.pedida)) return da("elegida", x.pedida, "La elegiste.");

  if (v == null) {
    return visibles.length > 1
      ? da("sin_vineta", base.id, `Hay ${visibles.length} de este tamaño con distinto precio. Escribe el Regular de la caja o elige.`)
      : da("unica", base.id, "Es la única de este tamaño.");
  }

  const igual = mismo(base.precio, v) ? base : visibles.find((c) => mismo(c.precio, v));
  if (igual) return da("igual", igual.id, `Ya tiene el Regular de ${dinero(v)}. No cambia ningún precio.`);

  // La más parecida en precio primero: es la que menos se mueve.
  const cerca = visibles.filter((c) => !c.ajena || c.id === base.id).sort((a, b) => Math.abs(a.precio - v) - Math.abs(b.precio - v));
  const agotada = cerca.find((c) => estado.get(c.id)!.queda === "agotado");
  if (agotada && !(agotada.precio > 0)) return da("reutiliza", agotada.id, `Hay una sin precio. Se usa esa para ${dinero(v)}.`);
  if (agotada) {
    return visibles.length === 1
      ? da("actualiza", agotada.id, `Ya no queda producto con el Regular de ${dinero(agotada.precio)}: pasa a ${dinero(v)}.`)
      : da("reutiliza", agotada.id, `Ya no queda producto con el Regular de ${dinero(agotada.precio)}. Se usa esa para ${dinero(v)}.`);
  }

  const dudosa = cerca.find((c) => estado.get(c.id)!.queda === "no_se_sabe");
  if (dudosa) {
    const n = estado.get(dudosa.id)!.sinConfirmar;
    return {
      ...da("pregunta", null, n > 0
        ? Object.values(x.quedan ?? {}).some(Boolean)
          ? `Quedan ${n} en existencia. ¿También hay del precio de ${dinero(dudosa.precio)}?`
          : `${n === 1 ? "Queda 1" : `Quedan ${n}`} en existencia. ¿${n === 1 ? "Es" : "Son"} del precio de ${dinero(dudosa.precio)}?`
        : `No se pudo leer la existencia. ¿Queda producto de ${dinero(dudosa.precio)}?`),
      pregunta: { precio: dudosa.precio, unidades: n },
    };
  }

  const quedan = estado.get(cerca[0].id)!.unidades;
  const porque = quedan > 0
    ? `Todavía ${quedan === 1 ? "queda" : "quedan"} ${cuantas(quedan)} de ${dinero(cerca[0].precio)}.`
    : `Dijiste que todavía queda producto de ${dinero(cerca[0].precio)}.`;
  const oculta = x.candidatas.find((c) => c.oculta && mismo(c.precio, v)) ?? x.candidatas.find((c) => c.oculta);
  if (oculta) return da("muestra", oculta.id, `${porque} Se usa una que estaba oculta, con ${dinero(v)}.`);
  return da("crea", ID_NUEVA, `${porque} Se crea otra con ${dinero(v)}.`);
}
