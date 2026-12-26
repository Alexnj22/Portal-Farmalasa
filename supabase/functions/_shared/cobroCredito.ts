// ═══════════════════════════════════════════════════════════════════════════
// Las decisiones de un cobro de crédito que NO dependen de la red.
//
// Viven aparte de `creditos-erp` para poder probarlas sin tocar el sistema de
// la caja: un abono allá no se deshace, así que la lógica que decide si se
// escribe o no se prueba acá, con datos armados a mano (tests/unit/
// cobroCredito.test.js).
// ═══════════════════════════════════════════════════════════════════════════

/** Lo que el origen dice de un crédito al releerlo. */
export interface CreditoVivo {
  credito: string;
  saldo: number;
  cliente?: string;
  fecha?: string;
  factura_erp?: string | null;
}

/** Un abono tal como lo lista el historial del crédito en el origen. */
export interface AbonoVisto {
  erp_id: string | null;
  fecha: string | null;
  forma: string;
  documento: string | null;
  monto: number;
}

const CENTAVO = 0.004;

/**
 * ¿Cabe cada renglón en el saldo VIVO de su crédito?
 *
 * Es la pregunta que `pagar` ya se hacía y `resolver_otro` no: aprobar un cobro
 * que esperaba firma abonaba el monto GUARDADO, aunque en el medio el crédito
 * se hubiera cobrado en la caja o repartido en otra transferencia. Con el
 * saldo ya en cero, el abono lo dejaba en negativo y el cliente pagaba dos
 * veces — sin forma de deshacerlo allá.
 *
 * No recorta el monto (como hace el pago en línea con `Math.min`): un cobro
 * que se pidió por $35.57 y ya no cabe no es un cobro de menos, es una
 * pregunta para quien firma. Se frena y se dice por qué.
 */
export function revisarContraElSaldoVivo<T extends { credito: string; monto: number }>(
  renglones: T[], vivos: Map<string, CreditoVivo>,
  // Lo que el cliente ya pagó en su reserva y entra solo (2026-12-26).
  yaPago: Map<string, number> = new Map(),
): { aplicables: T[]; frenados: { renglon: T; motivo: string }[] } {
  const aplicables: T[] = [];
  const frenados: { renglon: T; motivo: string }[] = [];
  for (const r of renglones) {
    const vivo = vivos.get(String(r.credito));
    if (!vivo) {
      frenados.push({ renglon: r, motivo: `el crédito ${r.credito} ya no aparece con saldo en la caja` });
      continue;
    }
    if (Number(r.monto) > Number(vivo.saldo) + CENTAVO) {
      frenados.push({
        renglon: r,
        motivo: `el crédito ${r.credito} ahora debe ${Number(vivo.saldo).toFixed(2)} `
          + `y el cobro guardado es de ${Number(r.monto).toFixed(2)}`,
      });
      continue;
    }
    const pago = yaPago.get(String(r.credito)) ?? 0;
    if (pago > 0 && Number(r.monto) > Number(vivo.saldo) - pago + CENTAVO) {
      frenados.push({
        renglon: r,
        motivo: `el cliente ya pagó ${pago.toFixed(2)} del crédito ${r.credito} en su reserva y entra solo en unos minutos`,
      });
      continue;
    }
    aplicables.push(r);
  }
  return { aplicables, frenados };
}

export const normalizarDoc = (s: unknown) => String(s ?? "").replace(/\s+/g, "").toUpperCase();

// ── La marca del abono y el retome sin adivinar (2026-12-21) ─────────────────
//
// Decisión del usuario: «no cree falsos abonos o que no se abone el crédito».
// Un abono en efectivo llegaba a la caja sin documento, así que al retomar un
// envío cortado sólo quedaba emparejar por monto y fecha — y un abono igual
// hecho en la caja ese día pasaba por el nuestro. Ahora, ANTES de abonar:
//   · el efectivo lleva `num_doc` = «PORTAL A{id del envío}» (`plan.marca`);
//   · SIEMPRE se guardan los ids de abonos que el crédito ya tenía
//     (`plan.ids_antes[credito]`), con marca o sin ella;
//   · se guarda qué se iba a cobrar (`plan.cobros`) y quién cobró.
// Al retomar, un abono nuevo del mismo monto y forma que no lleva nuestro
// documento es AMBIGUO —la caja pudo recortar o perder la marca—, nunca «no
// entró»: no se toca la caja y lo resuelve administración.

export interface CobroDelPlan { credito: string; monto: number; forma: string }

/** Lo que el envío guarda antes de tocar la caja. */
export interface PlanDelEnvio {
  marca: string | null;
  documento?: string | null;
  ids_antes: Record<string, string[]>;
  cobros?: CobroDelPlan[];
  quien?: string | null;
}

export const esEfectivo = (forma: unknown) => String(forma ?? "").trim().toUpperCase() === "EFECTIVO";

export function marcaDeAbono(envioId: number | string): string {
  return `PORTAL A${envioId}`;
}

/** El plan de un envío nuevo: la marca sólo si es efectivo sin documento. */
export function planNuevo(
  envioId: number | string, forma: unknown, documento: unknown,
  cobros: { credito: string; monto: number }[] = [], quien: string | null = null,
): PlanDelEnvio {
  const doc = String(documento ?? "").trim();
  return {
    marca: esEfectivo(forma) && !doc ? marcaDeAbono(envioId) : null,
    documento: doc || null,
    ids_antes: {},
    cobros: cobros.map((c) => ({ credito: String(c.credito), monto: Number(Number(c.monto).toFixed(2)), forma: String(forma ?? "") })),
    quien,
  };
}

/** El `num_doc` que va a la caja: el documento del pago, o la marca. */
export function documentoParaLaCaja(documento: unknown, plan: PlanDelEnvio | null): string {
  const d = String(documento ?? "").trim();
  return d || plan?.marca || "";
}

export type AlRetomar =
  | { estado: "entro"; abono: AbonoVisto }
  | { estado: "no_entro" }
  | { estado: "ambiguo"; candidatos: AbonoVisto[] };

/**
 * Al RETOMAR un envío cortado: ¿el abono de este crédito ya entró?
 *
 * - Con plan y sin la foto de este crédito: la foto se guarda ANTES de abonar,
 *   así que ese crédito nunca se llegó a abonar → no entró.
 * - Candidato = abono que no estaba en la foto, del mismo monto y forma. Sin
 *   plan (un envío de antes de la marca) no hay foto: se acota por fecha.
 * - Entró sólo si hay UN candidato y lleva nuestro documento. Cualquier otra
 *   cosa con candidatos es ambigua, y también nuestra marca con otro monto.
 */
export function abonoAlRetomar(
  abonos: AbonoVisto[],
  buscado: { credito: string; monto: number; forma: string; documento?: string | null; desde: string },
  plan: PlanDelEnvio | null,
  usados: Set<string> = new Set(),
): AlRetomar {
  const doc = normalizarDoc(documentoParaLaCaja(buscado.documento, plan));
  const foto = plan?.ids_antes?.[buscado.credito];
  if (plan && !foto) return { estado: "no_entro" };
  const antes = foto ? new Set(foto.map(String)) : null;
  const nuevos = abonos.filter((a) => {
    if (a.erp_id && usados.has(a.erp_id)) return false;
    if (antes) return !(a.erp_id && antes.has(String(a.erp_id)));
    return !a.fecha || a.fecha >= buscado.desde;
  });
  const calza = (a: AbonoVisto) => Math.abs(Number(a.monto) - Number(buscado.monto)) <= CENTAVO
    && String(a.forma ?? "").trim().toUpperCase() === String(buscado.forma ?? "").trim().toUpperCase();
  const marca = plan?.marca ? normalizarDoc(plan.marca) : null;
  const candidatos = nuevos.filter((a) => calza(a) || (marca !== null && normalizarDoc(a.documento) === marca));
  if (!candidatos.length) return { estado: "no_entro" };
  // Entre los que calzan puede haber otro cobro igual hecho en la caja: si uno
  // y sólo uno lleva nuestro documento, ése es el nuestro.
  const nuestros = doc ? candidatos.filter((a) => normalizarDoc(a.documento) === doc) : [];
  if (nuestros.length === 1 && calza(nuestros[0]) && nuestros[0].erp_id) return { estado: "entro", abono: nuestros[0] };
  return { estado: "ambiguo", candidatos };
}

/**
 * «Sí entró», dicho por administración: los abonos que señaló tienen que
 * calzar con lo que el envío iba a cobrar. Devuelve lo que falta de cobrar.
 */
export function emparejarConElPlan(
  plan: PlanDelEnvio, senalados: { credito: string; abono: AbonoVisto }[], desde: string,
): { ok: true; faltan: CobroDelPlan[] } | { ok: false; error: string } {
  const libres = [...(plan.cobros ?? [])];
  const vistos = new Set<string>();
  for (const { credito, abono } of senalados) {
    const n = String(abono.erp_id ?? "");
    if (vistos.has(n)) return { ok: false, error: `El abono n.º ${n} está dos veces.` };
    vistos.add(n);
    if ((plan.ids_antes?.[credito] ?? []).map(String).includes(n)) {
      return { ok: false, error: `El abono n.º ${n} ya estaba en la caja antes de este cobro.` };
    }
    if (!abono.fecha || abono.fecha < desde) {
      return { ok: false, error: `El abono n.º ${n} es de antes de este cobro.` };
    }
    const i = libres.findIndex((c) => c.credito === credito
      && Math.abs(Number(c.monto) - Number(abono.monto)) <= CENTAVO
      && c.forma.trim().toUpperCase() === String(abono.forma ?? "").trim().toUpperCase());
    if (i < 0) {
      return { ok: false, error: `El abono n.º ${n} ($${Number(abono.monto).toFixed(2)}, ${abono.forma}) no es de este cobro: no calza el crédito, el monto o la forma de pago.` };
    }
    libres.splice(i, 1);
  }
  return { ok: true, faltan: libres };
}

/** Un abono que la caja tiene y quien resuelve no nombró. */
export interface AbonoHallado {
  credito: string; abono: string | null; monto: number; forma: string; fecha: string | null; documento: string;
}

/**
 * Antes de decir «esto no entró» —para soltar el envío o para mandar a cobrar lo
 * que falta— se busca CADA renglón en la caja (Revisión, 2026-12-21). Darlo por
 * no aplicado sólo porque nadie lo escribió hace que se cobre dos veces.
 *
 * `encontrados`: son de este cobro. `dudosos`: del mismo monto sin nuestra
 * marca; una persona puede decir que son otro cobro. `marcados`: llevan la marca
 * del portal y no calzan o vienen sin número; nadie puede decir que son otros.
 */
export function buscarEnLaCaja(
  plan: PlanDelEnvio | null, cobros: CobroDelPlan[], historial: Record<string, AbonoVisto[]>, desde: string,
  yaSenalados: string[] = [],
): { encontrados: AbonoHallado[]; dudosos: AbonoHallado[]; marcados: AbonoHallado[]; faltan: CobroDelPlan[] } {
  const usados = new Set(yaSenalados.map(String));
  const marca = plan?.marca ? normalizarDoc(plan.marca) : null;
  const encontrados: AbonoHallado[] = [], dudosos: AbonoHallado[] = [], marcados: AbonoHallado[] = [], faltan: CobroDelPlan[] = [];
  const hallado = (credito: string, a: AbonoVisto): AbonoHallado => ({
    credito, abono: a.erp_id ? String(a.erp_id) : null, monto: Number(a.monto), forma: String(a.forma ?? ""),
    fecha: a.fecha ?? null, documento: String(a.documento ?? ""),
  });
  for (const c of cobros) {
    const v = abonoAlRetomar(historial[c.credito] ?? [], { ...c, documento: plan?.documento ?? "", desde }, plan, usados);
    if (v.estado === "entro") {
      usados.add(String(v.abono.erp_id));
      encontrados.push(hallado(c.credito, v.abono));
      continue;
    }
    if (v.estado === "ambiguo") {
      for (const a of v.candidatos) {
        (marca && normalizarDoc(a.documento) === marca ? marcados : dudosos).push(hallado(c.credito, a));
      }
    }
    faltan.push(c);
  }
  return { encontrados, dudosos, marcados, faltan };
}

/**
 * Los abonos de un cobro mixto que se cortó: cuáles entraron, según el
 * historial del crédito. Entró = uno solo con su documento. Sin él, uno del
 * mismo monto y forma que nadie anotó es dudoso y lo dice una persona en
 * `elegidos` (`abono: null` = ninguno es). Lo que no aparece, no entró. Uno sin
 * número también es dudoso; y si lleva nuestro documento, «ninguno es» no vale.
 */
export function emparejarAbonosDeVenta(
  partes: { n: number; monto: number; forma: string; documento: string }[],
  historial: AbonoVisto[], anotados: string[], elegidos: { n: number; abono: string | null }[] = [],
): { error: string } | {
  entraron: { n: number; monto: number; forma: string; documento: string | null; erp_abono_id: string; ya_anotado: boolean }[];
  dudosos: { n: number; monto: number; forma: string; candidatos: AbonoVisto[] }[];
} {
  const deOtro = new Set(anotados.map(String));
  const usados = new Set<string>();
  const entraron = [], dudosos = [];
  const calza = (a: AbonoVisto, p: { monto: number; forma: string }) => !(a.erp_id && usados.has(String(a.erp_id)))
    && Math.abs(Number(a.monto) - p.monto) <= CENTAVO
    && String(a.forma ?? "").trim().toUpperCase() === p.forma.trim().toUpperCase();
  const sinSuDocumento = [];
  for (const p of partes) {
    const doc = normalizarDoc(p.documento);
    const suyos = doc ? historial.filter((a) => normalizarDoc(a.documento) === doc) : [];
    if (suyos.length !== 1 || !suyos[0].erp_id || !calza(suyos[0], p)) { sinSuDocumento.push(p); continue; }
    const id = String(suyos[0].erp_id);
    usados.add(id);
    entraron.push({ n: p.n, monto: p.monto, forma: p.forma, documento: p.documento || null, erp_abono_id: id, ya_anotado: deOtro.has(id) });
  }
  for (const p of sinSuDocumento) {
    const doc = normalizarDoc(p.documento);
    const esSuyo = (a: AbonoVisto) => doc !== "" && normalizarDoc(a.documento) === doc;
    const candidatos = historial.filter((a) => esSuyo(a) || (calza(a, p) && !(a.erp_id && deOtro.has(String(a.erp_id)))));
    if (!candidatos.length) continue;
    const e = elegidos.find((x) => x.n === p.n);
    if (!e || (e.abono === null && candidatos.some(esSuyo))) { dudosos.push({ n: p.n, monto: p.monto, forma: p.forma, candidatos }); continue; }
    if (e.abono === null) continue;
    const a = candidatos.find((c) => c.erp_id && String(c.erp_id) === e.abono);
    if (!a || !calza(a, p)) return { error: `El abono n.º ${e.abono} no calza con el pago de $${p.monto.toFixed(2)}.` };
    usados.add(String(a.erp_id));
    entraron.push({ n: p.n, monto: p.monto, forma: p.forma, documento: a.documento || p.documento || null, erp_abono_id: String(a.erp_id), ya_anotado: deOtro.has(String(a.erp_id)) });
  }
  return { entraron, dudosos };
}

// ── La firma de la lectura del comprobante (HA5) ─────────────────────────────
//
// `leer-pago-de-credito` decide si el beneficiario del comprobante es la
// empresa (`nombreSinReconocer`), y esa respuesta viaja por el navegador hasta
// `pagar`. Sin firma, editar la petición bastaba para que una transferencia a
// una cuenta personal entrara como cobro aplicado sin pasar por aprobación.
//
// La firma es un HMAC con un secreto que sólo tienen las funciones del
// servidor. Ata el veredicto a QUIÉN leyó y a CUÁNDO: una lectura vieja o de
// otra persona no sirve.

const VERSION_FIRMA = "v1";
/** Una lectura vale seis horas: alcanza para el cliente que espera, no para
 *  guardarla y reusarla otro día. */
export const VIGENCIA_LECTURA_MS = 6 * 3600_000;

export interface FirmaLectura { emitida: number; hmac: string }

function cadenaAFirmar(d: {
  quien: string; forma: string; veredicto: string; nombreSinReconocer: boolean; emitida: number;
}): string {
  return [VERSION_FIRMA, d.quien, d.forma, d.veredicto, d.nombreSinReconocer ? "1" : "0", d.emitida].join("|");
}

async function hmacHex(secreto: string, texto: string): Promise<string> {
  const enc = new TextEncoder();
  const llave = await crypto.subtle.importKey(
    "raw", enc.encode(`firma-lectura-pago|${secreto}`),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const firma = await crypto.subtle.sign("HMAC", llave, enc.encode(texto));
  return [...new Uint8Array(firma)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function firmarLectura(secreto: string, d: {
  quien: string; forma: string; veredicto: string; nombreSinReconocer: boolean; emitida?: number;
}): Promise<FirmaLectura> {
  const emitida = d.emitida ?? Date.now();
  return { emitida, hmac: await hmacHex(secreto, cadenaAFirmar({ ...d, emitida })) };
}

/**
 * Lo que `pagar` puede CREER de la lectura que le mandó el navegador.
 *   → { valida: true, veredicto, nombreSinReconocer }  la firmó el servidor
 *   → { valida: false, motivo }                         sin firma, vencida,
 *                                                       de otra persona o editada
 */
export async function verificarLectura(
  secreto: string,
  lectura: unknown,
  quien: string,
  formaDelCobro: string,
  ahora = Date.now(),
): Promise<{ valida: true; veredicto: string; nombreSinReconocer: boolean; forma: string }
         | { valida: false; motivo: string }> {
  const l = (lectura ?? null) as Record<string, unknown> | null;
  const f = (l?.firma ?? null) as FirmaLectura | null;
  if (!l || !f || typeof f.hmac !== "string" || !Number.isFinite(Number(f.emitida))) {
    return { valida: false, motivo: "sin_firma" };
  }
  const emitida = Number(f.emitida);
  if (emitida > ahora + 60_000 || ahora - emitida > VIGENCIA_LECTURA_MS) {
    return { valida: false, motivo: "vencida" };
  }
  const datos = {
    quien,
    forma: String(l.forma ?? ""),
    veredicto: String(l.veredicto ?? ""),
    nombreSinReconocer: l.nombreSinReconocer === true,
    emitida,
  };
  const esperada = await hmacHex(secreto, cadenaAFirmar(datos));
  // Comparación de largo fijo: no corta en el primer carácter distinto.
  let dif = esperada.length ^ f.hmac.length;
  for (let i = 0; i < esperada.length; i++) dif |= esperada.charCodeAt(i) ^ (f.hmac.charCodeAt(i) || 0);
  if (dif !== 0) return { valida: false, motivo: "no_coincide" };
  // Una lectura de TARJETA no tiene beneficiario que dudar: reusarla para una
  // transferencia se saltaría la pregunta. La forma tiene que ser la del cobro.
  if (datos.forma.toLowerCase() !== String(formaDelCobro ?? "").toLowerCase()) {
    return { valida: false, motivo: "otra_forma" };
  }
  return { valida: true, veredicto: datos.veredicto, nombreSinReconocer: datos.nombreSinReconocer, forma: datos.forma };
}

/** Las formas que se cobran con un papel leído. «Otro» va siempre a firma y el
 *  efectivo no tiene papel. */
export const FORMAS_CON_PAPEL = ["Transferencia", "Tarjeta", "Cheque"];

/**
 * ¿Este cobro tiene que ir a firma, según el SERVIDOR?
 *
 * La bandera del navegador (`requiereAprobacion`) sólo puede SUMAR: si dice
 * que sí, va. Lo que no puede es restar — la duda sobre el beneficiario sale
 * de la lectura firmada, y una lectura sin firma válida cuenta como duda: el
 * cobro no se pierde, queda esperando a que alguien mire el estado de cuenta.
 */
export function decidirAprobacion(p: {
  forma: string;
  pideElNavegador: boolean;
  lectura: { valida: true; nombreSinReconocer: boolean } | { valida: false; motivo: string };
}): { pide: boolean; porBeneficiario: boolean; porLecturaSinFirma: boolean } {
  if (p.forma === "Efectivo") return { pide: p.pideElNavegador, porBeneficiario: false, porLecturaSinFirma: false };
  const conPapel = FORMAS_CON_PAPEL.includes(p.forma);
  const porLecturaSinFirma = conPapel && !p.lectura.valida;
  const porBeneficiario = conPapel && p.lectura.valida && p.lectura.nombreSinReconocer;
  return {
    pide: p.forma === "Otro" || p.pideElNavegador || porBeneficiario || porLecturaSinFirma,
    porBeneficiario,
    porLecturaSinFirma,
  };
}

// ── La nota de la solicitud: decir EXACTAMENTE por qué espera firma ──────────
//
// Pedido del usuario (2026-11-09), ante un abono de tarjeta de $52.15 cuya nota
// decía «No se pudo comprobar la lectura del comprobante»: «debe ser mucho más
// exacto, si no no entiendo». Nada había fallado — quien cobró eligió «Solicitar
// aprobación» sin foto del voucher, y como la lectura faltaba, el servidor le
// pegaba el texto pensado para una lectura vencida o alterada. Cada causa tiene
// ahora su frase, y lo que tiene que hacer quien firma va con el monto.

const PAPEL: Record<string, string> = {
  Tarjeta: "el voucher de la tarjeta",
  Transferencia: "el comprobante de la transferencia",
  Cheque: "el cheque",
};

export function notaDeAprobacion(p: {
  forma: string;
  monto: number;
  pideElNavegador: boolean;
  /** ¿Llegó alguna lectura? (`body.lectura` no nulo) */
  hayLectura: boolean;
  lectura: { valida: true; forma?: string } | { valida: false; motivo: string };
  /** La forma que dice la lectura, aunque no haya pasado la firma. */
  formaLeida?: string | null;
  decision: { porBeneficiario: boolean; porLecturaSinFirma: boolean };
  beneficiarioLeido?: string;
  motivo?: string;
  documento?: string;
}): string {
  const papel = PAPEL[p.forma] ?? "el comprobante";
  // «de el voucher» → «del voucher».
  const dePapel = papel.startsWith("el ") ? `del ${papel.slice(3)}` : `de ${papel}`;
  const monto = `$${Number(p.monto).toFixed(2)}`;
  const motivo = String(p.motivo ?? "").trim();
  const dijo = motivo ? ` Quien cobró escribió: «${motivo}».` : "";
  const comprobar = ` Revisar en el estado de cuenta que entraron los ${monto} antes de confirmar.`;

  if (p.decision.porBeneficiario) {
    const benef = String(p.beneficiarioLeido ?? "").trim();
    return (benef
      ? `${cap(papel)} no está a nombre de la empresa: dice «${benef}».`
      : `En ${papel} no se pudo leer a quién se le pagó.`) + comprobar + dijo;
  }

  if (p.decision.porLecturaSinFirma) {
    let porque: string;
    if (!p.hayLectura) {
      porque = p.pideElNavegador
        ? `Cobro con ${p.forma.toLowerCase()} sin foto ${dePapel}: quien cobró lo mandó a aprobación.`
        : `Cobro con ${p.forma.toLowerCase()} que llegó sin foto ${dePapel}.`;
    } else {
      const m = (p.lectura as { motivo?: string }).motivo;
      porque = m === "vencida"
        ? `La foto ${dePapel} se leyó hace más de 6 horas y esa lectura ya no vale.`
        : m === "otra_forma"
        ? `La foto se leyó como ${String(p.formaLeida ?? "otra forma").toLowerCase()}, pero el cobro se registró con ${p.forma.toLowerCase()}.`
        : m === "no_coincide"
        ? `La lectura ${dePapel} llegó cambiada: no coincide con la que hizo el portal.`
        : `La lectura ${dePapel} llegó sin la marca del portal.`;
    }
    return porque + comprobar + dijo;
  }

  return motivo || String(p.documento ?? "").trim() || "Sin detalle";
}

function cap(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1); }
