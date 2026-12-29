// ── Cargar una compra en Bodega desde el portal (2026-10-29) ─────────────────
//
// Plan: docs/PLAN-CARGAR-COMPRAS-EN-BODEGA-2026-10-29.md.
//
// Por omisión, SIMULACRO. Arma el formulario exacto que el sistema de la caja
// recibiría (`_shared/compraSobre.ts`), lo revisa y lo deja escrito en
// `compra_carga` con estado `simulada`. Del sistema sólo LEE: las presentaciones
// de cada producto (`consultar_stock`, `getpresentacion`) y la tasa de
// percepción del proveedor (`datos_proveedores`). Ninguna de las tres escribe.
//
// El envío real (`enviar: true`, POST `compras.php` `process=insert`) es
// irreversible desde acá —sólo se deshace anulando la compra allá—. Está
// detrás del secreto `CARGA_COMPRA_ENVIO=on` y de los frenos de
// `enviarCompra`; sin el secreto contesta 409.
//
// La función confía en el navegador sólo para las DECISIONES (qué producto es
// cada renglón y su lote/vencimiento). Cantidades, costos y totales los vuelve a
// leer del documento guardado: así el formulario no puede llevar un número que
// el documento no dice.

import { LISTAS, type Precios, reglaEfectiva } from "../_shared/precios.ts";
import { LISTAS_DE_VENTA, preciosTrasCompra, type PreciosTrasCompra } from "../_shared/preciosDeCompra.ts";
import { lectorDeLotes, prepararPresentaciones, presentacionesPorPreparar, presentacionPara, quedaSinNumero, unSoloRegular } from "../_shared/presentacionesDeLaCarga.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser, requireInvokeSecret, secretoDeCircuito } from "../_shared/security.ts";
import { BASE, login, pedir } from "../_shared/erp-dte.ts";
import { descartarUnaLinea } from "../_shared/erp-descarte.ts";
import { corregirVenceSinLote, validarVenceEscrito } from "../_shared/erp-corregir-vence.ts";
import { bodegaEnPausa } from "../_shared/bodega-en-pausa.ts";
import { dteDeManual, validarManual } from "../_shared/compraManual.ts";

// Global del runtime de Supabase: termina un trabajo después de responder.
// Declarado acá para que `deno check` lo conozca (antes, `Cannot find name`).
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void };
import {
  sesionEn, existenciasDeUbicacion, estadoDeRecepcion, traerFila, resolverPresentacion, pendientesDeOrigen, pendientesDeOrigenONulo, contenidoDeTraslado, norm, identificarTrasladoNuevo, armarConcepto, hoySV,
  TRASLADO, RECIBIR, VER, buscarTrasladoHuerfano, direccionesPorSucursal,
} from "../_shared/erp-traslado.ts";
import { vencesDeBonificacion,
  type Decision, type LineaSobre, type Problema, type ProductoDelSistema, type RenglonDoc,
  lineaDelSobre, partirEnLotes, pistasDeDiferencia, tipoDocDe, totalDelDocumento, totalesDelSobre, encabezadoDelDocumento, leerModelo, sobreDeProductoNuevo, problemasDePrecios, problemasDeLaLista, problemasDePresentaciones, repartirRegalos, regaloDeSuProducto, repartirBonificados, bonificadosAlPie, montosDelDocumento, factorDescuentoDeFactura, repartirNotaDeDescuento, resumenMenosNota, codigoDeRegalia,
} from "../_shared/compraSobre.ts";
import { coincideConControl, fechaCercana } from "../_shared/numeroDeControl.ts";
import { aplicarParticiones } from "../_shared/particionRenglon.ts";
import { selloValido, selloEnTextoDelPdf } from "../_shared/selloDeCompra.ts";
import { costoConIva, documentoConIvaIncluido, MARGEN_BAJO } from "../../../src/utils/costoConIva.js";
import { presupuestoDelWorker } from "../_shared/relojDelWorker.ts";
import {
  devolverFichasHuerfanas, filasDeRecibir, MARGEN_DESTRABE_MS, recibirConDestrabe, trabasEnDetalle,
} from "../_shared/erp-destrabe.ts";

const COMPRAS = `${BASE}/compras.php`;
const ERP_BODEGA = 6;
const BODEGA_BRANCH_ID = 30; // la de `sync-erp-purchases`
const TOLERANCIA = 0.05;
/** Cuánto se espera la lista de compras del día antes de seguir comprobando por detrás. */
const PLAZO_LISTA_DEL_DIA_MS = 60_000;
/** El genérico con el que entra lo que un proveedor mandó por error y no
 * tenemos en el catálogo. Creado el 2026-10-30 con OK del usuario, una sola
 * vez; lo que era de verdad queda en `compra_renglon_erroneo`. */
const PRODUCTO_ERRONEO = 5307;

/**
 * La UBICACIÓN de Bodega donde entra la compra: el campo `destino` del
 * formulario. En la sesión de Bodega el formulario ofrece «1 BODEGA» y
 * «2 BODEGA DE VENCIDOS».
 *
 * Estuvo escrito a mano como "3", que es la ubicación de SALUD 1 (copiado de
 * una página guardada con la sesión en esa sala). El sistema lo aceptó sin
 * quejarse: la primera compra real (6472, C. Imberton, 29-oct) dejó 150
 * unidades en «sucursal 6 · ubicación 3», un lugar que no es ni el estante de
 * Bodega ni Salud 1 — no se ven en ninguno de los dos inventarios.
 *
 * Por eso sale de `erp_sucursal_map`, la misma tabla que usan los traslados, y
 * si no se encuentra NO se manda.
 */
async function ubicacionDeBodega(admin: any, vencidos = false): Promise<number | null> {
  const { data, error } = await admin.from("erp_sucursal_map")
    .select("inv_ubicaciones").eq("erp_sucursal_id", ERP_BODEGA).maybeSingle();
  if (error) throw error;
  const lista = Array.isArray(data?.inv_ubicaciones) ? data.inv_ubicaciones as { id: number; isVencidos: boolean }[] : [];
  const id = Number(lista.find((u) => Boolean(u.isVencidos) === vencidos)?.id ?? 0);
  return id > 0 ? id : null;
}

// Las dos, iguales a las de `leer-dte-json`.
function desenvolver(j: any): any {
  return j?.dteJson ?? j?.documento ?? j;
}
function pathDeStorage(url: string | null): string | null {
  if (!url) return null;
  const i = url.indexOf("/purchase-dte/");
  return i < 0 ? null : decodeURIComponent(url.slice(i + "/purchase-dte/".length));
}
const normNum = (s: string) => s.replace(/\s/g, "").replace(/\./g, "").replace(/O/gi, "0").toUpperCase();

/** Las presentaciones de un producto en Bodega, con su tamaño. Sólo lectura. */
async function productoDelSistema(cookie: string, id: number): Promise<ProductoDelSistema | null> {
  const t = await pedir(cookie, COMPRAS, new URLSearchParams({
    process: "consultar_stock", tipo: "D", id_producto: String(id),
  }), { extra: { Referer: COMPRAS } });
  let j: any;
  try { j = JSON.parse(t); } catch { return null; }
  if (j?.typeinfo !== "Success") return null;
  // El texto de cada opción es el nombre de la presentación tal como lo ve
  // Bodega («UNIDAD», «CAJA X 30»): la pantalla lo muestra para que se sepa
  // EN QUÉ se carga, no sólo cuántas unidades entran.
  const opciones = [...String(j.select ?? "").matchAll(/<option[^>]*value=['"]?(\d+)['"]?[^>]*>([^<]*)/g)]
    .map((m) => ({ id: m[1], nombre: m[2].replace(/\s+/g, " ").trim() }));
  // A la vez: la sesión del sistema NO serializa estas lecturas (medido el
  // 2026-11-05 en Bodega: 10 productos, 24 pedidos, 2,316 ms en serie contra
  // 402 ms en paralelo con la misma cookie). El orden se conserva.
  const leidas = await Promise.all(opciones.map(async ({ id: id_presentacion, nombre }) => {
    const p = await pedir(cookie, COMPRAS, new URLSearchParams({ process: "getpresentacion", id_presentacion }),
      { extra: { Referer: COMPRAS } });
    try {
      const jp = JSON.parse(p);
      return { id: id_presentacion, unidad: Number(jp.unidad), costo: Number(jp.costo), precio: Number(jp.precio), nombre: nombre || undefined };
    } catch { return null; /* una presentación ilegible no tumba las otras */ }
  }));
  const presentaciones = leidas.filter((x): x is NonNullable<typeof x> => x !== null);
  return {
    id, nombre: String(j.descrip ?? id),
    perecedero: String(j.perecedero) === "1", regulado: String(j.regulado) === "1",
    presentaciones,
  };
}


/** JSON con las claves ordenadas a todo nivel: igual para el mismo contenido. */
function canonico(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonico).join(",")}]`;
  if (v && typeof v === "object") {
    return `{${Object.keys(v as Record<string, unknown>).sort()
      .map((k) => `${JSON.stringify(k)}:${canonico((v as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  return JSON.stringify(v);
}

/**
 * El envío real. Cinco frenos antes del POST, y ninguno sobra:
 * 1. la revisión de ESTA llamada no tiene problemas;
 * 2. lo que se manda es IDÉNTICO a lo que la persona revisó (`carga_id`): si
 *    entre la revisión y el clic cambió un precio o una presentación, se
 *    revisa de nuevo — nunca se manda algo que nadie vio;
 * 3. la fila pasa de `simulada` a `enviando` con el índice único de
 *    `compra_carga`: un doble clic o dos pestañas no mandan dos compras;
 * 4. el POST va UNA vez, sin reintento — `pedir()` reintenta, y reintentar un
 *    alta que quizá entró es duplicar la compra;
 * 5. si no se sabe qué pasó (se cortó la red), queda `sin_verificar` y no
 *    `fallida`: `fallida` deja volver a mandar, y eso sólo vale si el sistema
 *    DIJO que no.
 */
/** Lo de una revisión que mueve inventario fuera del sobre: reparto y erróneos. */
function loQueSeMueve(rev: any) {
  return {
    reparto: (rev?.reparto ?? []).map((l: any) => [l.renglon, l.branch_id, l.erp_product_id, l.paquetes, l.unidad]),
    erroneos: (rev?.erroneos ?? []).map((e: any) => [e.renglon, e.product_id, e.unidades]),
  };
}

/** Los precios que la revisión mostró: se guarda exactamente eso. */
const loQueCambiaDePrecio = (rev: any) => [
  (rev?.precios ?? []).flatMap((p: any) => (p.cambios ?? []).map((c: any) => [p.product_id, c.id_presentacion, c.lista, c.antes, c.despues])),
  rev?.preparar ?? [],
];

interface CambioDeProducto { prp: Map<number, number>; nuevas: { de: number; venta: number; prp: number }[]; costo: number | null }

/**
 * Los otros precios de cada producto al que esta compra le cambia el Regular
 * (usuario, 2026-12-22). La cuenta es `preciosTrasCompra`; aquí se juntan los
 * datos. Sin ningún Regular que cambie no se lee nada.
 */
async function preciosDeLaCarga(admin: any, detalle: any[]): Promise<PreciosTrasCompra[]> {
  const conCambio = new Map<number, CambioDeProducto>();
  for (const x of detalle) {
    const l = x?.linea;
    if (!l || l.bandera !== "PRODUCTO" || Number(l.id_producto) === PRODUCTO_ERRONEO) continue;
    const venta = Number(l.venta), antes = Number(x.venta_anterior);
    if (!(venta > 0) || (!x.eleccion?.preparar && (!(antes > 0) || Math.abs(venta - antes) < 0.005))) continue;
    const id = Number(l.id_producto);
    const c: CambioDeProducto = conCambio.get(id) ?? { prp: new Map(), nuevas: [], costo: null };
    if (x.eleccion?.preparar) {
      if (!c.nuevas.some((n) => n.venta === venta && n.de === Number(x.eleccion.base))) c.nuevas.push({ de: Number(x.eleccion.base), venta, prp: Number(l.id_presentacion) });
    } else c.prp.set(Number(l.id_presentacion), venta);
    // Regalado entra en $0: no dice cuánto cuesta.
    if (Number(l.compra) > 0) c.costo = Math.max(c.costo ?? 0, Number(l.compra) / (Number(l.unidad) || 1));
    conCambio.set(id, c);
  }
  if (!conCambio.size) return [];
  const ids = [...conCambio.keys()];
  // Una factura trae decenas de productos con pocas presentaciones: lejos de 1000.
  const [cat, pres, prps, reglas] = await Promise.all([
    admin.from("products").select("id, nombre, laboratorio_id").in("id", ids),
    admin.from("product_precios").select("product_id, id_presentacion, descripcion, factor, costo, vineta, descuento_1, vip, clinica, mayoreo, premium, precio_7")
      .in("product_id", ids).eq("activo", true).order("factor").order("id_presentacion").limit(900),
    admin.from("producto_presentaciones").select("id_prp, tipo_erp").in("product_id", ids).limit(900),
    admin.from("precio_reglas").select("product_id, descuento_1, vip, clinica, mayoreo").in("product_id", ids).limit(900),
  ]);
  for (const r of [cat, pres, prps, reglas]) if (r.error) throw r.error;
  const labs = [...new Set((cat.data ?? []).map((p: any) => p.laboratorio_id).filter((x: any) => x != null))];
  const { data: deLab, error: eL } = labs.length
    ? await admin.from("precio_reglas").select("laboratorio_id, descuento_1, vip, clinica, mayoreo").in("laboratorio_id", labs).limit(900)
    : { data: [], error: null };
  if (eL) throw eL;
  const tipo = new Map((prps.data ?? []).map((x: any) => [Number(x.id_prp), Number(x.tipo_erp)]));
  const regla = (r: any) => (r ? Object.fromEntries(LISTAS_DE_VENTA.map((l) => [l, r[l] == null ? null : Number(r[l])])) : null);
  return await Promise.all(ids.map(async (id) => {
    const c = conCambio.get(id)!, p = (cat.data ?? []).find((x: any) => x.id === id);
    const { data: fijo, error: eF } = await admin.rpc("promocion_precio_fijo_vigente", { p_product_id: id });
    if (eF) throw eF;
    const suya = (reglas.data ?? []).find((r: any) => r.product_id === id);
    const regulares = new Map<number, number>();
    for (const [prp, v] of c.prp) if (tipo.has(prp)) regulares.set(Number(tipo.get(prp)), v);
    const suyas = (pres.data ?? []).filter((x: any) => x.product_id === id).map((x: any) => ({
      id_presentacion: x.id_presentacion, descripcion: String(x.descripcion ?? "Presentación"), factor: Number(x.factor) || 1, costo: Number(x.costo) || 0,
      precios: Object.fromEntries(LISTAS.map((l) => [l, Number(x[l]) || 0])) as Precios,
    }));
    // La que se crea o se muestra nace como la de su tamaño, con el Regular de
    // la compra. Lleva un número propio, negativo: todavía no tiene el suyo.
    const nuevas = new Set<number>();
    c.nuevas.forEach((n, k) => {
      const de = suyas.find((x: any) => x.id_presentacion === tipo.get(n.de));
      if (!de) return;
      // La que ya existe sin precio no se muestra dos veces.
      const ya = suyas.findIndex((x: any) => x.id_presentacion === tipo.get(n.prp));
      if (ya >= 0) suyas.splice(ya, 1);
      nuevas.add(-1 - k);
      regulares.set(-1 - k, n.venta);
      suyas.push({ ...de, id_presentacion: -1 - k });
    });
    return preciosTrasCompra({
      nuevas,
      product_id: id, nombre: String(p?.nombre ?? `Producto ${id}`).trim(), fijo: fijo != null,
      regla: reglaEfectiva(regla(suya), regla((deLab ?? []).find((r: any) => r.laboratorio_id === p?.laboratorio_id))),
      regulares, costoUnidad: c.costo,
      presentaciones: suyas,
    });
  }));
}

/**
 * La compra ya entró con su Regular: los otros precios van a la cola de
 * siempre, que los escribe en la caja en unos minutos, con historial. Un
 * producto que falle no detiene a los demás; si no entra, queda en la lista de
 * precios por revisar.
 */
async function encolarPreciosDeLaCarga(admin: any, revision: any, quien: string) {
  const lote = crypto.randomUUID();
  for (const p of (revision?.precios ?? []) as PreciosTrasCompra[]) {
    // Las que esta compra crea o muestra ya se escribieron enteras.
    const nuevas = new Set(p.presentaciones.filter((x) => x.nueva).map((x) => x.id_presentacion));
    const cambios = p.cambios.filter((c) => !nuevas.has(c.id_presentacion));
    if (!cambios.length) continue;
    const { error } = await admin.from("precio_cambios").insert(cambios.map((c) => ({
      product_id: p.product_id, id_presentacion: c.id_presentacion, lista: c.lista, antes: c.antes, despues: c.despues,
      origen: "compra", lote, empleado_id: quien, erp_aplica: true,
    })));
    if (error) console.error("[cargar-compra-erp] precios del producto", p.product_id, error.message);
  }
}

async function enviarCompra(admin: any, x: {
  cookie: string; documentId: number | null; manualId: number | null; cargaId: number; sobre: Record<string, unknown>;
  revision: any; lineas: LineaSobre[]; erpProveedor: number;
  quien: string; emisor: { nit: string | null; nombre: string | null };
  numeroControl: string | null; totalDoc: number | null;
}) {
  if (!x.revision.listo) return { enviada: false, revision: x.revision, error: "La revisión tiene problemas: no se mandó." };
  if (!Number.isFinite(x.cargaId)) return { enviada: false, error: "Falta la revisión que se aprobó." };

  const { data: rev, error: eR } = await admin.from("compra_carga").select("id, document_id, manual_id, estado, sobre, revision, created_at")
    .eq("id", x.cargaId).maybeSingle();
  if (eR) throw eR;
  if (!rev || (rev.document_id ?? null) !== x.documentId || (rev.manual_id ?? null) !== x.manualId || rev.estado !== "simulada") {
    return { enviada: false, error: "Esa revisión ya no vale: revisa la carga de nuevo." };
  }
  if (Date.now() - new Date(rev.created_at).getTime() > 30 * 60_000) {
    return { enviada: false, error: "La revisión tiene más de 30 minutos: revisa la carga de nuevo." };
  }
  // Con las claves ORDENADAS: `jsonb` guarda el objeto con su propio orden
  // (largo de la clave, después alfabético), así que comparar el texto tal
  // cual daba «algo cambió» siempre — pasó en la primera prueba, 29-oct.
  if (canonico(rev.sobre) !== canonico(x.sobre)) {
    return { enviada: false, error: "Algo cambió desde la revisión, como un precio o una presentación. Revisa la carga de nuevo." };
  }
  // El reparto a salas y lo marcado como error NO van dentro del sobre, y
  // también mueven inventario: tienen que ser los mismos que se revisaron.
  if (canonico(loQueSeMueve(rev.revision)) !== canonico(loQueSeMueve(x.revision))) {
    return { enviada: false, error: "Cambió lo que va a las sucursales o lo marcado como error. Revisa la carga de nuevo." };
  }
  if (canonico(loQueCambiaDePrecio(rev.revision)) !== canonico(loQueCambiaDePrecio(x.revision))) {
    return { enviada: false, error: "Cambiaron los precios de un producto desde la revisión. Revisa la carga de nuevo." };
  }
  // Freno de la ubicación: una revisión guardada antes del arreglo trae
  // `destino` "3" (Salud 1). Se compara contra la ubicación VIVA de Bodega.
  const estante = await ubicacionDeBodega(admin, false);
  if (!estante) return { enviada: false, error: "No se conoce la ubicación de Bodega: no se mandó." };
  if (String(x.sobre.destino) !== String(estante)) {
    return { enviada: false, error: "La revisión apunta a otra ubicación: revisa la carga de nuevo." };
  }

  // Freno 2b: que Bodega no la tenga YA. `purchase_receipts` (freno de la
  // revisión) es un espejo que va hasta 10 minutos atrás, y Bodega carga con el
  // día de la carga mientras el portal manda la emisión: se mira en vivo, de la
  // emisión a hoy, en la lista liviana. Si no se puede mirar, no se manda.
  // Las dos lecturas previas (2b y 2c) van A LA VEZ (2026-11-05): son
  // independientes y la sesión del sistema no las serializa. Los frenos siguen
  // siendo los mismos y en el mismo orden: si cualquiera falla, no se manda.
  const yaEstaP = (x.manualId
    ? papelYaRegistrado(x.cookie, String(x.sobre.numero_doc), String(x.sobre.tipo_doc), x.erpProveedor)
    : yaEnBodega(x.cookie, String(x.sobre.fecha), String(x.sobre.numero_doc),
        { control: x.numeroControl, totales: [x.totalDoc, Number(x.sobre.total)] }))
    .catch((e) => ({ error: String(e?.message ?? e) }));

  // Freno 2c: la existencia del ESTANTE antes de mandar, para comprobar después
  // que la compra entró AHÍ. El «Success» del sistema y leer la compra de
  // vuelta no lo dicen: la 6472 pasó las dos verificaciones con sus 150
  // unidades en una ubicación que no era la de Bodega. Sin esta lectura no se
  // manda — no habría cómo saber dónde quedó.
  // Lo que entra al estante: sólo productos (una compra para consumo no mueve
  // inventario, y su `id_producto` no es un número).
  const esperado = new Map<number, number>();
  for (const l of JSON.parse(String(x.sobre.json_arr)) as { id_producto: string; cant: string; unidad: string }[]) {
    const id = Number(l.id_producto);
    if (!(id > 0)) continue;
    esperado.set(id, (esperado.get(id) ?? 0) + Number(l.cant) * (Number(l.unidad) || 1));
  }
  const [yaEsta, estanteAntes] = await Promise.all([
    yaEstaP,
    esperado.size ? existenciasDeUbicacion(x.cookie, ERP_BODEGA, estante).catch(() => null) : Promise.resolve(new Map<number, number>()),
  ]);
  if ("error" in yaEsta) return { enviada: false, error: `No se pudo comprobar si Bodega ya la tiene: ${yaEsta.error}` };
  if (yaEsta.compra) return { enviada: false, error: `Bodega ya la tiene cargada (compra ${yaEsta.compra}): no se mandó.` };
  if (!estanteAntes) return { enviada: false, error: "No se pudo leer la existencia de Bodega para comprobar la carga: no se mandó." };

  const { data: tomada, error: eT } = await admin.from("compra_carga")
    .update({ estado: "enviando", updated_at: new Date().toISOString() })
    .eq("id", x.cargaId).eq("estado", "simulada").select("id");
  if (eT) {
    if (eT.code === "23505") return { enviada: false, error: "Esta compra ya se mandó desde el portal." };
    throw eT;
  }
  if (!tomada?.length) return { enviada: false, error: "Esa revisión ya se usó." };

  // Si anotar falla, al menos queda en el registro con lo que pasó: la fila se
  // queda en `enviando` y el barrido de trabados la pasa a revisar.
  const marcar = async (estado: string, extra: Record<string, unknown> = {}) => {
    const { error } = await admin.from("compra_carga").update({ estado, updated_at: new Date().toISOString(), ...extra }).eq("id", x.cargaId);
    if (error) console.error("[cargar-compra-erp] anotar la carga", x.cargaId, estado, JSON.stringify(extra).slice(0, 300), error.message);
  };

  // Crear o mostrar la presentación va ANTES de la compra: la línea necesita su
  // número. Si falla no se mandó nada, y al reintentar la que ya se creó se
  // reconoce por su Regular.
  if (x.revision.preparar?.length) {
    try {
      await prepararPresentaciones(admin, x);
      const { error } = await admin.from("compra_carga").update({ sobre: x.sobre, revision: x.revision }).eq("id", x.cargaId);
      if (error) throw new Error(error.message);
    } catch (e: any) {
      const m = String(e?.message ?? e);
      await marcar("fallida", { error: `Presentación: ${m}` });
      return { enviada: false, error: `No se pudo preparar la presentación y no se mandó la compra: ${m}` };
    }
  }

  if (quedaSinNumero(x.sobre)) {
    await marcar("fallida", { error: "Una presentación quedó sin número." });
    return { enviada: false, error: "Una presentación quedó sin crear y no se mandó la compra. Revisa la carga de nuevo." };
  }

  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(x.sobre)) {
    if (Array.isArray(v)) { if (v.length) form.set(k, JSON.stringify(v)); continue; } // jQuery omite el arreglo vacío
    form.set(k, String(v));
  }

  let texto: string;
  try {
    const res = await fetch(COMPRAS, {
      method: "POST",
      headers: {
        Cookie: x.cookie, "User-Agent": "Mozilla/5.0", "X-Requested-With": "XMLHttpRequest",
        Referer: COMPRAS, "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
      signal: AbortSignal.timeout(90_000),
    });
    texto = await res.text();
  } catch (e: any) {
    await marcar("sin_verificar", { error: `Sin respuesta del sistema: ${e?.message ?? e}` });
    return { enviada: null, error: "El sistema no contestó. Puede haber entrado: NO la mandes de nuevo; avisa a Bodega para que la busque." };
  }

  let j: any = null;
  try { j = JSON.parse(texto); } catch { /* abajo */ }
  if (!j) {
    // Entero (hasta 4000): en la primera prueba sólo se guardaron 300
    // caracteres y la parte que decía qué consulta falló quedó afuera.
    await marcar("sin_verificar", { error: `Respuesta ilegible: ${texto.slice(0, 4000)}` });
    return { enviada: null, error: "El sistema contestó algo que no se entiende. Puede haber entrado: NO la mandes de nuevo." };
  }
  if (String(j.typeinfo).toLowerCase() !== "success") {
    await marcar("fallida", { error: String(j.msg ?? "rechazada") });
    return { enviada: false, error: `El sistema no la aceptó: ${j.msg ?? "sin motivo"}` };
  }

  // ── Leerla de vuelta ───────────────────────────────────────────────────────
  // ¿Entró al estante? Cada producto tiene que haber subido al menos lo que se
  // cargó (en unidades). Una venta o un traslado en el medio puede dar un
  // falso aviso; preferible a no enterarse de que la mercadería no está.
  // Las dos lecturas posteriores, a la vez: ninguna depende de la otra.
  //
  // La compra se lee SOLA (`leerDeVueltaRapido`, <1 s). La lista del día
  // (`leerDeVuelta`) baja todas las compras de la fecha con sus renglones y
  // crece con cada una: el 2026-11-18, con 38 compras del 13/11, tardó 98.5 s
  // y dos cargas se cortaron a los 150 s de la función. Las dos dan el mismo
  // veredicto: medido contra las 83 compras de Bodega del 4, 12 y 13/11
  // (total, renglones y cantidad por producto, 83 de 83). La lista del día
  // queda para lo que la rápida no cubre (papel, consumo) y, si la rápida no
  // pudo leer, corre DESPUÉS de responder: la pantalla no espera.
  const rapido = leerDeVueltaRapido(admin, x.cookie, x.sobre, x.lineas)
    .catch((e): LecturaRapida => ({ tipo: "fallo", motivo: String(e?.message ?? e) }));
  const lenta = () => leerDeVuelta(x.cookie, x.sobre, x.lineas, x.erpProveedor)
    .catch((e) => ({ ok: false, compra: null as number | null, notas: [`No se pudo leer de vuelta: ${e?.message ?? e}`] }));
  const [rap, estanteDespues] = await Promise.all([
    rapido,
    esperado.size ? existenciasDeUbicacion(x.cookie, ERP_BODEGA, estante).catch(() => null) : Promise.resolve(new Map<number, number>()),
  ]);
  const notasEstante: string[] = [];
  if (!estanteDespues) {
    notasEstante.push("No se pudo leer la existencia de Bodega después de cargar. Comprueba que entró al estante.");
  } else {
    const faltan = [...esperado].filter(([id, u]) => (estanteDespues.get(id) ?? 0) - (estanteAntes.get(id) ?? 0) < u);
    if (faltan.length) {
      notasEstante.push(`No entró al estante de Bodega: ${faltan.map(([id, u]) => `producto ${id} debía subir ${u} y subió ${(estanteDespues.get(id) ?? 0) - (estanteAntes.get(id) ?? 0)}`).join("; ")}.`);
    }
  }
  const conEstante = (v: { ok: boolean; compra: number | null; notas: string[] }) =>
    ({ ok: v.ok && notasEstante.length === 0, compra: v.compra, notas: [...v.notas, ...notasEstante] });
  const anotarVerif = (v: { ok: boolean; compra: number | null; notas: string[] }) =>
    marcar(v.ok ? "verificada" : "sin_verificar", { erp_compra_id: v.compra, error: v.notas.length ? v.notas.join(" · ") : null });

  let verif: { ok: boolean; compra: number | null; notas: string[] };
  // La lista del día, con un plazo: un día con pocas compras contesta en
  // segundos y se espera; uno cargado (98 s el 13/11) no cabe en los 150 s de
  // la función junto con el resto. Pasado el plazo se responde «se está
  // comprobando» y la lectura sigue por detrás hasta anotar el resultado.
  // La compra ENTRÓ (el sistema dijo «success»): lo único pendiente es comprobarla.
  let diferida: Promise<{ ok: boolean; compra: number | null; notas: string[] }> | null = null;
  if (rap.tipo === "leida") {
    verif = conEstante(rap);
  } else {
    if (rap.tipo === "fallo") console.warn("[cargar-compra-erp] lectura rápida:", rap.motivo);
    const enCurso = lenta();
    const aTiempo = await Promise.race([enCurso, new Promise<null>((r) => setTimeout(() => r(null), PLAZO_LISTA_DEL_DIA_MS))]);
    if (aTiempo) verif = conEstante(aTiempo);
    else {
      verif = { ok: false, compra: null, notas: ["Entró. Se está comprobando y en unos minutos queda revisada."] };
      diferida = enCurso;
    }
  }
  await anotarVerif(verif);
  // Después de anotar lo de ahora, para que el «se está comprobando» no pise
  // el resultado de la lectura diferida.
  if (diferida) {
    EdgeRuntime.waitUntil(diferida.then((v) => anotarVerif(conEstante(v)))
      .catch((e) => console.error("[cargar-compra-erp] comprobación diferida:", e?.message ?? e)));
  }
  // El papel ya entró: sale de la lista de facturas en papel por cargar.
  if (x.manualId) {
    const { error: eM } = await admin.from("compra_documento_manual")
      .update({ estado: "cargada", updated_at: new Date().toISOString() }).eq("id", x.manualId);
    if (eM) console.error("[cargar-compra-erp] papel cargado:", eM.message);
  }
  // Traerla al portal ya. El cron de compras mira ayer y hoy por la fecha de
  // la compra, y ésta lleva la de EMISIÓN: sin esto entraba recién con el
  // barrido del domingo (10 días) o nunca. Después de responder, sin esperarla.
  //
  // Comprobada, se guarda con lo que el portal acaba de mandar
  // (`guardarCompraEnPortal`, al instante). Pedirla de vuelta al sistema baja
  // TODAS las compras de la fecha: 84 s el 2026-11-18 con 38 compras del 13/11,
  // contra un tope de 140 s. Sin comprobar, o si guardar falla, se pide como
  // antes. El barrido del domingo la vuelve a traer del sistema igual.
  const traerDelSistema = () => fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/sync-erp-purchases`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${secretoDeCircuito("sync") ?? ""}` },
    body: JSON.stringify({ fini: x.sobre.fecha, ffin: x.sobre.fecha, branchId: BODEGA_BRANCH_ID }),
    signal: AbortSignal.timeout(140_000),
  }).then((r) => { if (!r.ok) console.error("[cargar-compra-erp] traerla al portal:", r.status); })
    .catch((e) => console.error("[cargar-compra-erp] traerla al portal:", e?.message ?? e));
  EdgeRuntime.waitUntil(verif.ok && verif.compra && verif.compra > 0
    ? guardarCompraEnPortal(admin, x.sobre, x.lineas, verif.compra)
      .catch((e) => { console.error("[cargar-compra-erp] guardar en el portal:", e?.message ?? e); return traerDelSistema(); })
    : traerDelSistema());
  EdgeRuntime.waitUntil(encolarPreciosDeLaCarga(admin, x.revision, x.quien)
    .catch((e) => console.error("[cargar-compra-erp] precios de la compra:", e?.message ?? e)));
  // El costo subió y el precio de venta ya no deja margen: avisar a quien ve
  // costos. Sin esperar, y sin que un fallo del aviso toque la carga.
  EdgeRuntime.waitUntil(avisarMargenBajo(admin, x.revision, x.emisor.nombre, verif.compra)
    .catch((e) => console.error("[cargar-compra-erp] aviso de margen:", e?.message ?? e)));

  // Lo marcado como error del proveedor: se anota y, si la compra se
  // comprobó en el estante, se pasa a Bodega de vencidos.
  // En segundo plano, como el reparto: son ~10 viajes al sistema y la
  // respuesta ya va cerca del límite de la función. El resultado queda en
  // `compra_renglon_erroneo` (pestaña «Por error»).
  let vencidos: unknown = null;
  const errs: Erroneo[] = x.revision.erroneos ?? [];
  const repartoPedido: LineaReparto[] = x.revision.reparto ?? [];
  if (errs.length) vencidos = { en_curso: verif.ok, cuantos: errs.length };
  // Vencidos y salas salen del MISMO estante, y cada uno reconoce su traslado
  // comparando los pendientes de ese origen antes y después: a la vez, uno
  // podía tomar el traslado del otro. Desde «A vencidos» (2026-11-05) un mismo
  // producto puede ir a las dos cosas, así que van uno detrás del otro.
  if (errs.length || repartoPedido.length) {
    EdgeRuntime.waitUntil((async () => {
      if (errs.length) {
        await apartarErroneos(admin, x.cookie, errs, {
          cargaId: x.cargaId, documentId: x.documentId, manualId: x.manualId, quien: x.quien, emisor: x.emisor,
          erpCompra: verif.compra, lineas: x.lineas, mover: verif.ok, estante,
        }).catch((e) => console.error("[cargar-compra-erp] erróneos:", e?.message ?? e));
      }
      if (repartoPedido.length) {
        await repartirASalas(admin, x.cookie, repartoPedido, {
          cargaId: x.cargaId, quien: x.quien, emisor: x.emisor.nombre, erpCompra: verif.compra, mover: verif.ok, estante,
        }).catch((e) => console.error("[cargar-compra-erp] reparto:", e?.message ?? e));
      }
    })());
  }
  return {
    enviada: true, verificada: verif.ok, comprobando: diferida != null, erp_compra_id: verif.compra, notas: verif.notas, msg: j.msg ?? null, vencidos,
    reparto: repartoPedido.length ? { salas: new Set(repartoPedido.map((l) => l.branch_id)).size, enviando: verif.ok } : null,
  };
}

/**
 * ¿La fila de la lista liviana es una compra anulada? El sistema escribe
 * «NULA», no «ANULADA» (leído el 2026-12-14: 194 FINALIZADA y 1 NULA).
 */
const filaAnulada = (r: any[]) => /\bA?NULA(DA)?\b/i.test(String(r[7] ?? "").replace(/<[^>]*>/g, " "));

/**
 * ¿Bodega ya tiene este documento? Lista liviana de Admin Compras
 * (`admin_compras_fecha_dt.php`: id, tipo, número, … fecha) de la emisión a
 * hoy. La sucursal es estado de la sesión, y la de `sesionEn` ya es Bodega.
 * El número guardado son 20 caracteres del código de generación: con eso se
 * compara. Una ANULADA no frena (2026-12-14): se anuló justamente para volver
 * a cargarla (Menfar, compra 6840).
 */
async function yaEnBodega(cookie: string, desde: string, numero: string,
  alt: { control: string | null; totales: (number | null)[] } = { control: null, totales: [] },
): Promise<{ compra: number | null }> {
  const hoy = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);
  const qs = `fechai=${desde}&fechaf=${hoy < desde ? desde : hoy}&draw=1&start=0&length=5000`;
  const t = await pedir(cookie, `${BASE}/admin_compras_fecha_dt.php?${qs}`, undefined, { timeoutMs: 60_000 });
  const lista = JSON.parse(t);
  const filas: any[][] = lista?.data;
  if (!Array.isArray(filas)) throw new Error("la lista de compras no vino");
  // Una lista recortada diría «no está» de una que sí está: mejor no mandar.
  if (Number(lista?.recordsFiltered ?? 0) > filas.length) throw new Error("la lista de compras vino incompleta");
  const buscado = numero.toUpperCase();
  // Bodega a veces la carga con el NÚMERO DE CONTROL (65 de 1,013 desde
  // agosto). Sus 20 caracteres se repiten entre facturas del mismo emisor
  // («DTE-03-M001P001-0000»), así que ahí manda además el total.
  const control = String(alt.control ?? "").toUpperCase();
  const totales = alt.totales.filter((t): t is number => t != null && Number.isFinite(t));
  const f = filas.find((r) => {
    if (filaAnulada(r)) return false;
    const n = String(r[2] ?? "").replace(/<[^>]*>/g, "").trim().toUpperCase();
    if (n.length >= 8 && buscado.startsWith(n)) return true;
    return n.length >= 15 && control.startsWith(n) && totales.some((t) => Math.abs(Number(r[5]) - t) <= 0.05);
  });
  return { compra: f ? Number(f[0]) || -1 : null };
}

/**
 * ¿Ese papel ya está registrado para ese proveedor? Es la MISMA pregunta que
 * hace el formulario del sistema antes de guardar (`validarNumdoc`, sólo
 * lectura): un número impreso es corto («005342») y sólo es único dentro de
 * su proveedor, así que la lista por fecha que sirve para el DTE no alcanza.
 */
async function papelYaRegistrado(cookie: string, numero: string, tipo: string, proveedor: number): Promise<{ compra: number | null }> {
  const t = await pedir(cookie, COMPRAS, new URLSearchParams({
    process: "validarNumdoc", numeroDocImpreso: numero, tipo_impresion: tipo, id_proveedor: String(proveedor),
  }), { extra: { Referer: COMPRAS } });
  const j = JSON.parse(t);
  if (typeof j?.valido !== "boolean") throw new Error("el sistema no dijo si el número está libre");
  return { compra: j.valido ? null : -1 };
}

/** Los proveedores que se pueden elegir para un papel: los que el sistema conoce. */
async function proveedoresParaPapel(admin: any) {
  const { data, error } = await admin.from("proveedores_maestro")
    .select("nit, nombre, dias_credito, suppliers!inner(erp_supplier_id)")
    .not("suppliers.erp_supplier_id", "is", null).order("nombre");
  if (error) throw error;
  return {
    proveedores: (data ?? []).map((p: any) => ({
      nit: p.nit, nombre: p.nombre, dias_credito: p.dias_credito ?? null, erp_supplier_id: p.suppliers?.erp_supplier_id,
    })),
  };
}

/**
 * Guarda (o corrige, mientras sea borrador) una factura en papel. Antes le
 * pregunta al sistema si ese número ya está registrado para ese proveedor —
 * escribir el papel entero para enterarse en el envío sería tiempo perdido.
 */
async function guardarPapel(admin: any, x: any, quien: string) {
  const v = validarManual(x);
  if (!v.ok) return { error: v.error };
  const { data: pm, error: eP } = await admin.from("proveedores_maestro")
    .select("nit, nombre, suppliers!inner(erp_supplier_id)").eq("nit", String(x?.proveedor_nit ?? "")).maybeSingle();
  if (eP) throw eP;
  const erp = pm?.suppliers?.erp_supplier_id;
  if (!erp) return { error: "Elige el proveedor." };
  const fila = { ...v.fila, proveedor_nit: pm.nit, proveedor_nombre: pm.nombre, erp_supplier_id: erp };

  const cookie = await sesionEn(ERP_BODEGA, login);
  const ya = await papelYaRegistrado(cookie, String(fila.numero), String(fila.tipo_doc), erp).catch(() => null);
  if (ya?.compra) return { error: `Esa factura de ${pm.nombre} ya está registrada en Bodega.` };

  const id = Number(x?.id) > 0 ? Number(x.id) : null;
  const q = id
    ? admin.from("compra_documento_manual").update({ ...fila, updated_at: new Date().toISOString() }).eq("id", id).eq("estado", "borrador")
    : admin.from("compra_documento_manual").insert({ ...fila, creado_por: quien });
  const { data, error } = await q.select("id");
  if (error) {
    if (error.code === "23505") return { error: "Esa factura ya está escrita en el portal: búscala en «Facturas en papel»." };
    throw error;
  }
  if (!data?.length) return { error: "Esa factura ya no se puede cambiar." };
  return { manual_id: data[0].id, comprobado: ya != null };
}

/** Busca la compra recién hecha en la lista de su fecha y compara renglón por renglón. */
async function leerDeVuelta(cookie: string, sobre: Record<string, unknown>, lineas: LineaSobre[], erpProveedor: number) {
  const dia = String(sobre.fecha);
  const t = await pedir(cookie, `${BASE}/descargar_compras_json.php?fini=${dia}&ffin=${dia}&id_sucursal=${ERP_BODEGA}`,
    undefined, { timeoutMs: 90_000 });
  const compras: any[] = JSON.parse(t)?.compras ?? [];
  const numero = String(sobre.numero_doc).toUpperCase();
  // Un papel (clase 1) lleva su número entero y corto: igualdad. Un DTE, el
  // código recortado a 20: por el comienzo.
  const papel = String(sobre.clase_documento_tributario) === "1";
  const c = compras.find((k) => {
    const n = String(k.documento?.numero ?? "").trim().toUpperCase();
    return !k.anulada && Number(k.proveedor?.id) === erpProveedor
      && (papel ? n === numero : n.length >= 8 && numero.startsWith(n));
  });
  if (!c) return { ok: false, compra: null, notas: ["Entró, pero no aparece en la lista de compras de la fecha de la factura."] };

  const notas: string[] = [];
  const total = Number(c.totales?.total_operacion);
  if (!(Math.abs(total - Number(sobre.total)) <= TOLERANCIA)) notas.push(`Total en el sistema $${total} contra $${sobre.total}.`);
  const items: any[] = c.items ?? [];
  const productos = lineas.filter((l) => l.bandera === "PRODUCTO");
  // Agrupado por producto (uno puede venir en dos renglones). Se acepta la
  // cantidad en unidades o en la presentación: la lista no dice en cuál está,
  // y las compras medidas eran todas de 1 unidad.
  const porProducto = new Map<string, { cant: number; unidades: number; renglones: number }>();
  for (const l of productos) {
    const a = porProducto.get(l.id_producto) ?? { cant: 0, unidades: 0, renglones: 0 };
    a.cant += Number(l.cant); a.unidades += Number(l.cant) * Number(l.unidad); a.renglones += 1;
    porProducto.set(l.id_producto, a);
  }
  // La lista del sistema REPITE los renglones de un producto que viene en
  // varios: con k renglones devuelve k×k (cada uno k veces). Medido en la
  // compra 6483 (2026-11-03): 6 renglones mandados, 10 en la lista, y la
  // existencia de Bodega subió lo justo — y en la copia del portal hay 441
  // grupos así desde may-2025, o sea que es de la lista y no de la carga.
  // Se aceptan las dos formas: la real y la repetida.
  const repetidos = [...porProducto.values()].reduce((a, e) => a + e.renglones * e.renglones, 0)
    + (lineas.length - productos.length);
  // Los servicios (consumo) no se sabe todavía si salen en esta lista: el
  // conteo sólo se exige cuando la compra es toda de productos.
  if (productos.length === lineas.length && items.length !== lineas.length && items.length !== repetidos) {
    notas.push(`La compra tiene ${items.length} productos y se mandaron ${lineas.length}.`);
  }
  const cerca = (a: number, b: number) => Math.abs(a - b) <= 0.001;
  for (const [id, e] of porProducto) {
    const delSistema = items.filter((it) => String(it.producto_id) === id).reduce((a, it) => a + Number(it.cantidad), 0);
    const k = e.renglones;
    if (![e.unidades, e.cant, e.unidades * k, e.cant * k].some((v) => cerca(delSistema, v))) {
      notas.push(`Producto ${id}: ${delSistema} en el sistema, se esperaban ${e.unidades} unidades.`);
    }
  }
  return { ok: notas.length === 0, compra: Number(c.compra_id) || null, notas };
}

/**
 * Guarda en el portal (`purchase_receipts` + renglones) la compra recién
 * cargada y comprobada, con los datos que el portal mismo mandó. Escribe por
 * las MISMAS funciones que `sync-erp-purchases`, así que cuando el barrido la
 * vuelve a traer del sistema sólo reescribe lo que de verdad difiera.
 *
 * Cada campo reproduce lo que guarda el sistema, medido contra 155 cargas de
 * noviembre (1,399 productos) ya traídas por el barrido:
 * - subtotal = total − IVA (el sistema mete la percepción adentro); 155/155.
 * - cantidad en unidades (cant × unidad) y total = cant × costo, a 2
 *   decimales; 1,396/1,399. Las 3 restantes son de la 6625, que trae un
 *   servicio: ahí el sistema DUPLICA los productos y es él el que está mal.
 * - lote en mayúsculas, «GENERICO» si no lleva; vencimiento vacío = null.
 * - los servicios no se guardan (el barrido tampoco los guarda).
 * - retención 0: el sobre no la manda, así que el sistema tampoco la tiene.
 */
async function guardarCompraEnPortal(admin: any, sobre: Record<string, unknown>, lineas: LineaSobre[], erpCompra: number) {
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const erpProveedor = Number(sobre.proveedor);
  const { data: sup, error: eS } = await admin.from("suppliers").select("id, nombre").eq("erp_supplier_id", erpProveedor).maybeSingle();
  if (eS) throw eS;
  if (!sup) throw new Error(`el proveedor ${erpProveedor} no está en el portal`);
  const total = Number(sobre.total), iva = Number(sobre.iva);
  if (!Number.isFinite(total) || !Number.isFinite(iva)) throw new Error("el sobre no trae total o IVA");

  const { error: eH } = await admin.rpc("sync_purchase_receipts_batch", { p_rows: [{
    erp_purchase_id: erpCompra, branch_id: BODEGA_BRANCH_ID, erp_sucursal_id: ERP_BODEGA,
    erp_supplier_id: erpProveedor, supplier_id: sup.id, fecha: sobre.fecha, proveedor: sup.nombre, estado: null,
    subtotal: r2(total - iva), iva, total,
    documento_tipo: String(sobre.tipo_doc ?? "") || null,
    documento_numero: String(sobre.numero_doc ?? "").slice(0, 20).trim() || null,
    percepcion_iva: Number(sobre.total_percepcion) || 0, retencion_iva: 0,
  }] });
  if (eH) throw new Error(`cabecera: ${eH.message}`);
  const { data: rec, error: eR } = await admin.from("purchase_receipts").select("id")
    .eq("erp_purchase_id", erpCompra).eq("erp_sucursal_id", ERP_BODEGA).maybeSingle();
  if (eR) throw eR;
  if (!rec) throw new Error("la cabecera no quedó guardada");

  const productos = lineas.filter((l) => l.bandera === "PRODUCTO");
  const ids = [...new Set(productos.map((l) => Number(l.id_producto)))];
  const { data: cat, error: eC } = ids.length
    ? await admin.from("products").select("id, nombre").in("id", ids)
    : { data: [], error: null };
  if (eC) throw eC;
  const nombre = new Map<number, string>((cat ?? []).map((p: any) => [Number(p.id), p.nombre]));
  const renglones = productos.map((l) => {
    const cantidad = Number(l.cant) * (Number(l.unidad) || 1);
    const totalLinea = r2(Number(l.cant) * Number(l.compra));
    const vence = String(l.vence ?? "");
    return {
      erp_product_id: Number(l.id_producto),
      descripcion: nombre.get(Number(l.id_producto)) ?? null,
      cantidad,
      precio_unitario: cantidad > 0 && totalLinea > 0 ? totalLinea / cantidad : Number(l.compra) / (Number(l.unidad) || 1),
      total_linea: totalLinea,
      lote: String(l.numero_lote ?? "").trim().toUpperCase() || "GENERICO",
      fecha_vencimiento: /^\d{4}-\d{2}-\d{2}$/.test(vence) && vence !== "0000-00-00" ? vence : null,
      lote_aproximado: false,
    };
  });
  // El mismo orden que usa el barrido (producto, lote, vencimiento, cantidad, total).
  const clave = (p: typeof renglones[number]) => [String(p.erp_product_id).padStart(10, "0"), p.lote,
    p.fecha_vencimiento ?? "", String(p.cantidad), String(p.total_linea)].join("\u0000");
  renglones.sort((a, b) => clave(a).localeCompare(clave(b)));
  if (!renglones.length) return;
  const { error: eI } = await admin.rpc("sync_purchase_receipt_items_batch", {
    p_rows: renglones.map((p, i) => ({ receipt_id: rec.id, linea_num: i, ...p })),
  });
  if (eI) throw new Error(`renglones: ${eI.message}`);
  const { error: eP } = await admin.rpc("podar_renglones_de_compra", { p_rows: [{ receipt_id: rec.id, n: renglones.length }] });
  if (eP) throw new Error(`podar: ${eP.message}`);
}

type LecturaRapida =
  | { tipo: "leida"; ok: boolean; compra: number | null; notas: string[] }
  | { tipo: "no_aplica" }
  | { tipo: "fallo"; motivo: string };

const desHtml = (s: string) => s
  .replace(/<[^>]*>/g, "")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
  .replace(/&ntilde;/g, "ñ").replace(/&Ntilde;/g, "Ñ")
  .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
const nombreComparable = (s: string) => desHtml(String(s ?? "")).replace(/\s+/g, " ").trim().toUpperCase();

/**
 * La misma comprobación que `leerDeVuelta`, leyendo SÓLO la compra recién
 * hecha: la lista liviana de la fecha (número, total, estado) da su número de
 * compra, y «Ver detalle» (`ver_compra.php`) sus renglones. Las dos tardan
 * menos de medio segundo con cualquier cantidad de compras en el día.
 *
 * Diferencias de forma con la lista del día, medidas en 83 compras:
 * - El detalle da la cantidad en la PRESENTACIÓN (25 cajas) y no en unidades;
 *   se aceptan las dos, como allá.
 * - El detalle NO repite los renglones (la lista del día devuelve k×k).
 * - El detalle no trae el número de producto, sólo el nombre. Se cruza con el
 *   nombre del catálogo del portal (único por producto, y en la muestra de 101
 *   igual al del sistema letra por letra). La prueba por número de producto la
 *   sigue dando la existencia del estante antes y después.
 *
 * `no_aplica`: papel (un número corto se repite entre proveedores, y la lista
 * liviana no trae el proveedor) y consumo (sin probar todavía con servicios).
 * `fallo`: no se pudo leer o no se encontró una sola: la decide la lista del día.
 */
async function leerDeVueltaRapido(
  admin: any, cookie: string, sobre: Record<string, unknown>, lineas: LineaSobre[],
): Promise<LecturaRapida> {
  const productos = lineas.filter((l) => l.bandera === "PRODUCTO");
  if (String(sobre.clase_documento_tributario) === "1" || productos.length !== lineas.length || !productos.length) {
    return { tipo: "no_aplica" };
  }
  const dia = String(sobre.fecha);
  const t = await pedir(cookie, `${BASE}/admin_compras_fecha_dt.php?fechai=${dia}&fechaf=${dia}&draw=1&start=0&length=5000`,
    undefined, { timeoutMs: 30_000 });
  const lista = JSON.parse(t);
  const filas: any[][] = lista?.data;
  if (!Array.isArray(filas)) return { tipo: "fallo", motivo: "la lista de compras no vino" };
  if (Number(lista?.recordsFiltered ?? 0) > filas.length) return { tipo: "fallo", motivo: "la lista de compras vino incompleta" };
  const numero = String(sobre.numero_doc).toUpperCase();
  let cand = filas.filter((r) => {
    const n = nombreComparable(String(r[2] ?? ""));
    return n.length >= 8 && numero.startsWith(n) && !filaAnulada(r);
  });
  if (cand.length > 1) cand = cand.filter((r) => Math.abs(Number(r[5]) - Number(sobre.total)) <= TOLERANCIA);
  if (cand.length !== 1) return { tipo: "fallo", motivo: `${cand.length} compras con ese número en la lista` };
  const compra = Number(cand[0][0]) || null;
  if (!compra) return { tipo: "fallo", motivo: "la compra vino sin número" };

  const html = await pedir(cookie, `${BASE}/ver_compra.php?id_compra=${compra}`, undefined, { timeoutMs: 30_000 });
  const renglones = [...html.matchAll(
    /<tr>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/g,
  )].map((m) => ({ nombre: nombreComparable(m[1]), cant: Number(desHtml(m[3]).replace(/,/g, "")) }));
  const totalTxt = /Total[\s\S]*?([\d,]+\.\d+)/.exec(desHtml(html.replace(/<[^>]+>/g, " ")))?.[1];
  const total = Number(String(totalTxt ?? "").replace(/,/g, ""));
  if (!renglones.length || renglones.some((r) => !Number.isFinite(r.cant)) || !Number.isFinite(total) || !totalTxt) {
    return { tipo: "fallo", motivo: "el detalle de la compra no se pudo leer" };
  }

  const ids = [...new Set(productos.map((l) => Number(l.id_producto)))];
  const { data: cat, error: eC } = await admin.from("products").select("id, nombre").in("id", ids);
  if (eC) return { tipo: "fallo", motivo: `catálogo: ${eC.message}` };
  const nombreDe = new Map<number, string>((cat ?? []).map((p: any) => [Number(p.id), nombreComparable(p.nombre)]));
  if (ids.some((id) => !nombreDe.get(id))) return { tipo: "fallo", motivo: "un producto no está en el catálogo del portal" };

  const notas: string[] = [];
  if (!(Math.abs(total - Number(sobre.total)) <= TOLERANCIA)) notas.push(`Total en el sistema $${total} contra $${sobre.total}.`);
  if (renglones.length !== lineas.length) notas.push(`La compra tiene ${renglones.length} productos y se mandaron ${lineas.length}.`);
  const porProducto = new Map<number, { cant: number; unidades: number }>();
  for (const l of productos) {
    const id = Number(l.id_producto);
    const a = porProducto.get(id) ?? { cant: 0, unidades: 0 };
    a.cant += Number(l.cant); a.unidades += Number(l.cant) * Number(l.unidad);
    porProducto.set(id, a);
  }
  const cerca = (a: number, b: number) => Math.abs(a - b) <= 0.001;
  for (const [id, e] of porProducto) {
    const suyos = renglones.filter((r) => r.nombre === nombreDe.get(id));
    // Sin ningún renglón con ese nombre lo más probable es un nombre cambiado
    // en el sistema y no traído todavía: no es una diferencia, es que este
    // camino no puede decidirlo. Lo decide la lista del día (por número).
    if (!suyos.length) return { tipo: "fallo", motivo: `el producto ${id} no aparece por nombre en el detalle` };
    const delSistema = suyos.reduce((a, r) => a + r.cant, 0);
    if (!cerca(delSistema, e.cant) && !cerca(delSistema, e.unidades)) {
      notas.push(`Producto ${id}: ${delSistema} en el sistema, se esperaban ${e.cant} (${e.unidades} unidades).`);
    }
  }
  return { tipo: "leida", ok: notas.length === 0, compra, notas };
}

/** El texto de la opción elegida de un `<select>` de la pantalla del sistema. */

/**
 * Producto nuevo copiando a uno parecido — SIMULACRO. Lee la pantalla de
 * edición del modelo (un GET) y arma el alta tal como la mandaría el
 * formulario del sistema, sin mandarla.
 */
/**
 * Da de alta el producto en el sistema, con el MISMO sobre que se acaba de
 * revisar (se rearma en el servidor; nada viene del navegador).
 *
 * 1. Toma la fila en `producto_alta_portal` (nombre y código únicos): un doble
 *    clic o un reintento chocan ahí y no crean dos productos.
 * 2. Manda `agregar_producto.php` como lo hace su formulario.
 * 3. Lo LEE de vuelta en su ficha: el «Success» no alcanza (ver la compra
 *    6472, que dijo «Hecho» con la mercadería en otra ubicación).
 * 4. Lo agrega al catálogo del portal para poder elegirlo en la carga ya.
 */
async function crearProducto(
  admin: any, cookie: string, sobre: Record<string, string>,
  x: { nombre: string; barcode: string; barcodes?: string[]; sobre?: Record<string, string>; modeloId: number; costo: number; precio: number; quien: string; regulado: boolean; perecedero: boolean },
) {
  const { data: fila, error: eF } = await admin.from("producto_alta_portal").insert({
    nombre: x.nombre, barcode: x.barcode || null, modelo_id: x.modeloId,
    // Todos los códigos (unidad, alternos y presentaciones): la próxima alta
    // los compara aunque el catálogo todavía no los haya copiado.
    barcodes: x.barcodes?.length ? x.barcodes : (x.barcode ? [x.barcode] : null),
    costo: x.costo, precio: x.precio, creado_por: x.quien,
  }).select("id").single();
  if (eF) {
    if (eF.code === "23505") return { error: "Ese producto ya se dio de alta desde el portal (o se está dando ahora)." };
    throw eF;
  }
  const marcar = (estado: string, extra: Record<string, unknown> = {}) =>
    admin.from("producto_alta_portal").update({ estado, updated_at: new Date().toISOString(), ...extra }).eq("id", fila.id);

  let texto: string;
  try {
    texto = await pedir(cookie, `${BASE}/agregar_producto.php`, new URLSearchParams(sobre),
      { extra: { Referer: `${BASE}/agregar_producto.php` }, reintentos: 1 });
  } catch (e) {
    // No se sabe si llegó: la fila queda tomada para que no se mande a ciegas.
    await marcar("sin_verificar", { error: `Sin respuesta: ${(e as Error)?.message ?? e}` });
    return { error: "El sistema no contestó. Puede haberse creado: NO lo vuelvas a crear; búscalo primero." };
  }
  let j: any = null;
  try { j = JSON.parse(texto); } catch { /* abajo */ }
  if (!j) {
    await marcar("sin_verificar", { error: `Respuesta ilegible: ${texto.slice(0, 4000)}` });
    return { error: "El sistema contestó algo que no se entiende. Puede haberse creado: NO lo vuelvas a crear; búscalo primero." };
  }
  if (String(j.typeinfo).toLowerCase() !== "success") {
    await marcar("fallido", { error: String(j.msg ?? "rechazado") });
    return { error: `El sistema no lo aceptó: ${j.msg ?? "sin motivo"}` };
  }
  const id = Number(j.id_producto);
  if (!(id > 0)) {
    await marcar("sin_verificar", { error: `Sin número de producto: ${texto.slice(0, 500)}` });
    return { error: "Se creó pero el sistema no dijo con qué número. Búscalo por nombre antes de volver a crearlo." };
  }

  // Leerlo de vuelta: que exista con ese nombre y tenga su presentación. Si
  // la lectura falla, el producto YA existe: se anota su número igual.
  let html: string;
  try {
    html = await pedir(cookie, `${BASE}/editar_producto.php?id_producto=${id}`, undefined, { extra: { Referer: `${BASE}/admin_producto.php` } });
  } catch (e) {
    await marcar("sin_verificar", { erp_product_id: id, error: `Creado, sin poder leerlo: ${(e as Error)?.message ?? e}` });
    const { error: eP0 } = await admin.rpc("upsert_products_minimal", { p_rows: [{ id, nombre: x.nombre }] });
    if (eP0) throw eP0;
    return { creado: true, verificado: false, producto: { id, nombre: x.nombre }, notas: ["no se pudieron leer los datos del producto recién creado"] };
  }
  const leido = leerModelo(id, html);
  const notas: string[] = [];
  if (leido.nombre.toUpperCase() !== x.nombre) notas.push(`los datos dicen «${leido.nombre}»`);
  if (!leido.precios) notas.push("no tiene presentación de 1 unidad activa");
  else if (Math.abs(leido.precios[0] - x.precio) > 0.005) notas.push(`el precio quedó en $${leido.precios[0].toFixed(2)}`);
  if (leido.regulado !== x.regulado) notas.push(leido.regulado ? "quedó con control de lote" : "quedó sin control de lote");
  for (const c of x.barcodes ?? []) if (!html.includes(c)) notas.push(`no se ve el código ${c}`);
  // Cuántas presentaciones quedaron contra cuántas se mandaron.
  const pedidas = (x.sobre?.lista ?? "").split(";").filter(Boolean).length;
  const quedaron = (/id=["']presentacion_table["'][^>]*>([\s\S]*?)<\/tbody>/.exec(html)?.[1] ?? "").split(/<tr/i).length - 1;
  if (pedidas && quedaron !== pedidas) notas.push(`quedaron ${quedaron} presentaciones de ${pedidas}`);
  await marcar(notas.length ? "sin_verificar" : "creado", { erp_product_id: id, error: notas.length ? notas.join(" · ") : null });

  const { error: eP } = await admin.rpc("upsert_products_minimal", { p_rows: [{ id, nombre: leido.nombre || x.nombre }] });
  if (eP) throw eP;
  // Lote y vencimiento como QUEDARON en la ficha, para que la carga los pida
  // ya y no a los 10 minutos, cuando el catálogo se copie solo.
  const { error: eR } = await admin.from("products")
    .update({ regulado: leido.regulado, perecedero: leido.perecedero }).eq("id", id);
  // El producto YA está creado: lanzar aquí haría reintentar un alta que sí
  // salió. Se anota y la copia del catálogo lo corrige en minutos (revisión).
  if (eR) {
    console.error(`cargar-compra-erp: producto ${id} creado, sin guardar lote/vence: ${eR.message}`);
    notas.push("lote y vencimiento se completan en unos minutos");
  }
  return { creado: true, verificado: notas.length === 0, producto: { id, nombre: leido.nombre || x.nombre }, notas };
}

/** Las opciones de un <select> del formulario del sistema, sin «Seleccione». */
function opcionesDe(html: string, id: string): { value: string; label: string }[] {
  const m = new RegExp(`<select[^>]*id=["']${id}["'][^>]*>([\\s\\S]*?)</select>`).exec(html);
  return [...(m?.[1] ?? "").matchAll(/<option[^>]*value=["']([^"']+)["'][^>]*>([^<]*)</g)]
    .map((o) => ({ value: o[1], label: o[2].trim() })).filter((o) => o.value);
}

/**
 * El alta de un producto que la compra trae y Bodega no tiene.
 *
 * Pide lo MISMO que `agregar_producto.php` —proveedor, categoría,
 * laboratorio, marca, si vence, si es exento, si se vende por fracción, y la
 * presentación de 1 unidad con su costo y precio— pero llega prellenado:
 * - el proveedor es el de la factura;
 * - si el renglón se parece a un producto que ya existe, se copian de él la
 *   categoría, el laboratorio, la marca, las casillas y los % de cada lista. El
 *   Regular lo escribe la persona: es el precio impreso en la caja;
 * - nombre y código de barras salen del renglón.
 * Todo se puede cambiar. Con `crear` lo da de alta; sin él sólo revisa.
 * Un antibiótico no se da de alta desde acá (un regulado sí: ver abajo).
 */
/**
 * Los renglones de la compra recién cargada cuyo costo SUBIÓ y cuyo precio de
 * venta actual deja menos de `MARGEN_BAJO` % de margen (o pérdida), con IVA. Se avisa a quien
 * tiene el permiso de ver costos —que es quien puede decidir un precio—, con
 * la lista: producto, costo de antes y de ahora, precio y margen.
 */
async function avisarMargenBajo(admin: any, revision: any, proveedor: string | null, compra: number | null) {
  const malos: { id: number; producto: string; antes: number; ahora: number; venta: number; margen: number }[] = [];
  for (const x of revision?.renglones ?? []) {
    const l = x?.linea;
    if (!l || l.bandera !== "PRODUCTO" || Number(l.id_producto) === PRODUCTO_ERRONEO) continue;
    // Los precios llevan IVA: los costos se comparan también con IVA.
    const exento = Number(l.exento) === 1, venta = Number(l.venta);
    const ahora = costoConIva(l.compra, { exento, ivaIncluido: x.iva_incluido === true }) ?? 0;
    const antes = costoConIva(x.costo_anterior, { exento }) ?? 0;
    if (!(ahora > 0) || !(venta > 0) || !(antes > 0)) continue;
    if ((ahora - antes) / antes * 100 < 0.5) continue;
    const margen = (venta - ahora) / venta * 100;
    if (margen >= MARGEN_BAJO) continue;
    malos.push({ id: Number(l.id_producto), producto: String(x.descripcion ?? l.id_producto), antes, ahora, venta, margen: Math.round(margen * 10) / 10 });
  }
  if (!malos.length) return;

  const { data: perm, error: eP } = await admin.from("role_permissions").select("role_id")
    .eq("module_key", "productos_ver_costos").eq("can_view", true);
  if (eP) throw eP;
  const { data: roles, error: eR } = await admin.from("roles").select("id, name").in("id", (perm ?? []).map((p: any) => p.role_id));
  if (eR) throw eR;
  const ids = (roles ?? []).filter((r: any) => !/^QA\b/i.test(r.name)).map((r: any) => r.id);
  if (!ids.length) return;
  const { data: gente, error: eG } = await admin.from("employees").select("id")
    .eq("status", "ACTIVO").or(`role_id.in.(${ids.join(",")}),secondary_role_id.in.(${ids.join(",")})`)
    .or("tipo_ficha.is.null,tipo_ficha.eq.empleado");
  if (eG) throw eG;
  if (!gente?.length) return;

  // Lo que se puede hacer es bajar el descuento, nunca subir el Regular. Si ya
  // ninguna lista tiene descuento, el aviso sólo informa.
  const { data: pre, error: ePre } = await admin.from("product_precios").select("vineta, descuento_1, vip, clinica, mayoreo")
    .in("product_id", [...new Set(malos.map((x) => x.id))]).eq("activo", true).limit(900);
  if (ePre) console.error("[cargar-compra-erp] descuentos del aviso de margen:", ePre.message);
  const conDescuento = (pre ?? []).some((p: any) => LISTAS_DE_VENTA.some((l) => Number(p[l]) > 0 && Number(p[l]) < Number(p.vineta) - 0.004));

  const m = (n: number) => `$${n.toFixed(2)}`;
  const lista = malos.slice(0, 8).map((x) =>
    `${x.producto}: costo con IVA ${m(x.antes)} → ${m(x.ahora)}, precio ${m(x.venta)}, margen ${x.margen} %`).join("; ");
  const { error } = await admin.rpc("notify_employees", {
    p_recipients: gente.map((e: any) => e.id), p_type: "COMPRA_MARGEN_BAJO",
    p_title: malos.length === 1 ? `Subió un costo y el margen quedó bajo` : `Subieron ${malos.length} costos y el margen quedó bajo`,
    p_body: `En la compra${compra ? ` ${compra}` : ""} de ${proveedor ?? "un proveedor"}: ${lista}`
      + (malos.length > 8 ? ` y ${malos.length - 8} más` : "") + (conDescuento ? ". Revisa los descuentos." : "."),
    p_link: "/compras?tab=productos", p_metadata: { origen: "cargar-compra", compra, productos: malos },
    p_push: true, p_branch_id: BODEGA_BRANCH_ID,
  });
  if (error) throw error;
}

/* ── Reparto a salas ─────────────────────────────────────────────────────────
 *
 * Al cargar, Bodega dice cuánto de cada renglón va a cada sala (usuario,
 * 2026-10-30: «al cargar pregunta si se enviará a otra sucursal, y ahí se pone
 * la cantidad … si se envía menos, que avise que quedará tanto en Bodega»).
 * La compra entra ENTERA al estante de Bodega —es lo que dice la factura— y
 * después sale un traslado por sala. La sala lo recibe desde Traslados, y si
 * la factura no traía vencimiento lo pone ahí: es quien tiene la caja enfrente.
 * El rastro es `compra_reparto`, una fila por sala.
 */
type Sala = { branch_id: number; erp: number; nombre: string; ubic: number };
type LineaReparto = {
  linea_idx?: number; renglon: number; descripcion: string; branch_id: number; erp_product_id: number;
  id_presentacion: string; unidad: number; paquetes: number; compra: string; venta: string;
  vence: string; vence_pendiente: boolean; numero_lote: string | null;
};

async function salasDeReparto(admin: any): Promise<Map<number, Sala>> {
  const { data, error } = await admin.from("erp_sucursal_map")
    .select("erp_sucursal_id, branch_id, nombre, es_bodega, inv_ubicaciones").eq("es_bodega", false);
  if (error) throw error;
  const m = new Map<number, Sala>();
  for (const r of data ?? []) {
    const ubic = Number((r.inv_ubicaciones ?? []).find((u: any) => !u.isVencidos)?.id ?? 0);
    if (r.branch_id && ubic > 0) m.set(Number(r.branch_id), { branch_id: Number(r.branch_id), erp: Number(r.erp_sucursal_id), nombre: String(r.nombre), ubic });
  }
  return m;
}

/** Las filas de `recibir_traslado.php` tal como la pantalla las manda. */
function filasDeRecepcion(html: string) {
  const out: { idProd: string; compra: string; venta: string; esp: string; unidad: string; vence: string; idPres: string }[] = [];
  for (const tr of [...html.matchAll(/<tr[^>]*>[\s\S]*?<\/tr>/g)].map((m) => m[0]).filter((t) => /class="id_p"/.test(t))) {
    const idProd = tr.match(/class="id_p">\s*(\d+)/)?.[1] ?? "";
    const idPres = tr.match(/<select[^>]*class=['"]sel['"][^>]*>\s*<option[^>]*value=['"](\d+)['"]/)?.[1] ?? "";
    if (!idProd || !idPres) continue;
    out.push({
      idProd, idPres,
      compra: tr.match(/class=['"][^'"]*precio_compra[^'"]*['"][^>]*value=['"]\s*([\d.]+)/)?.[1] ?? "0",
      venta: tr.match(/class=['"][^'"]*precio_venta[^'"]*['"][^>]*value=['"]\s*([\d.]+)/)?.[1] ?? "0",
      unidad: tr.match(/class=['"]unidad['"][^>]*value=['"](\d+)/)?.[1] ?? "1",
      esp: tr.match(/class=['"][^'"]*\besp\b[^'"]*['"][^>]*value=['"]\s*([\d.]+)/)?.[1] ?? "0",
      vence: tr.match(/class=['"][^'"]*\bvence\b[^'"]*['"][^>]*value=['"]([^'"]*)['"]/)?.[1] ?? "",
    });
  }
  return out;
}

/** Avisa a la gente activa de una sala (campana y push). */
async function avisarSala(admin: any, branchId: number, titulo: string, cuerpo: string, meta: Record<string, unknown>) {
  const { data: gente, error } = await admin.from("employees").select("id")
    .eq("status", "ACTIVO").eq("branch_id", branchId).or("tipo_ficha.is.null,tipo_ficha.eq.empleado");
  if (error) throw error;
  if (!gente?.length) return;
  const { error: eN } = await admin.rpc("notify_employees", {
    p_recipients: gente.map((e: any) => e.id), p_type: "COMPRA_REPARTO", p_title: titulo, p_body: cuerpo,
    p_link: "/traslados?tab=recibir", p_metadata: { origen: "cargar-compra", ...meta }, p_push: true, p_branch_id: branchId,
  });
  if (eN) throw eN;
}

/**
 * Manda a cada sala lo que se le repartió: un traslado del estante de Bodega
 * por sala. Corre en background después de la carga; lo que no sale queda en
 * `compra_reparto` como `fallido` con su nota, a la vista de Bodega.
 */
async function repartirASalas(admin: any, cookie: string, lineas: LineaReparto[], x: {
  cargaId: number; quien: string; emisor: string | null; erpCompra: number | null; mover: boolean; estante: number;
}) {
  const salas = await salasDeReparto(admin);
  const porSala = new Map<number, LineaReparto[]>();
  for (const l of lineas) porSala.set(l.branch_id, [...(porSala.get(l.branch_id) ?? []), l]);
  const { error: eI } = await admin.from("compra_reparto").upsert([...porSala].map(([b, ls]) => ({
    compra_carga_id: x.cargaId, branch_id: b, erp_sucursal_id: salas.get(b)?.erp ?? 0, erp_compra_id: x.erpCompra,
    emisor_nombre: x.emisor, lineas: ls, estado: "por_enviar", enviado_por: x.quien,
    nota: x.mover ? null : "La compra no se pudo comprobar en el estante: no se envió. Enviarlo a mano.",
  })), { onConflict: "compra_carga_id,branch_id", ignoreDuplicates: true });
  if (eI) throw eI;
  if (!x.mover) return;

  // La fila de un producto en el estante es la misma para todas las salas.
  const filas = new Map<number, Awaited<ReturnType<typeof traerFila>>>();
  for (const [branchId, ls] of porSala) {
    const sala = salas.get(branchId);
    const fila = async (cambios: Record<string, unknown>) => {
      const { error } = await admin.from("compra_reparto")
        .update({ ...cambios, updated_at: new Date().toISOString() }).eq("compra_carga_id", x.cargaId).eq("branch_id", branchId);
      if (error) console.error("[cargar-compra-erp] anotar el reparto", x.cargaId, branchId, JSON.stringify(cambios).slice(0, 300), error.message);
    };
    if (!sala) continue;   // antes de tomarla: si no, quedaba «saliendo» sin haber mandado nada
    const { data: tomada, error: eT } = await admin.from("compra_reparto").update({ estado: "enviando", updated_at: new Date().toISOString() })
      .eq("compra_carga_id", x.cargaId).eq("branch_id", branchId).eq("estado", "por_enviar").select("id");
    if (eT) throw eT;
    if (!tomada?.length) continue;
    let mandado = false;
    try {
      const partes: string[] = [];
      let total = 0;
      for (const l of ls) {
        if (!filas.has(l.erp_product_id)) filas.set(l.erp_product_id, await traerFila(cookie, l.erp_product_id, x.estante));
        const f = filas.get(l.erp_product_id)!;
        if (!f.presentaciones.some((p) => p.id === String(l.id_presentacion))) throw new Error(`«${l.descripcion}»: su presentación no aparece en el estante.`);
        let idLote = "0";
        if (f.regulado) {
          const lote = f.lotes.find((z) => z.numero === String(l.numero_lote ?? ""));
          if (!lote) throw new Error(`«${l.descripcion}»: el lote ${l.numero_lote} no aparece en el estante.`);
          idLote = lote.id;
        }
        partes.push([l.erp_product_id, l.compra, l.venta, l.paquetes, l.unidad, l.vence || f.vence || "", l.id_presentacion, idLote].join("|"));
        total += Number(l.compra) * l.paquetes;
      }
      const pagina = await pedir(cookie, TRASLADO, undefined, { extra: { Referer: `${BASE}/dashboard.php` } });
      const vale = pagina.match(/numero_vale["'][^>]*value=["']([^"']+)["']/)?.[1] ?? "";
      if (!vale) throw new Error("El sistema no entregó el número de vale.");
      const antes = await pendientesDeOrigen(cookie, x.estante);
      mandado = true;
      const r = await pedir(cookie, TRASLADO, new URLSearchParams({
        process: "insert", datos: partes.join("#") + "#", id_traslado_guardado: "0", cuantos: String(partes.length),
        total: total.toFixed(4), fecha: hoySV(),
        concepto: armarConcepto(`PORTAL COMPRA ${x.erpCompra ?? ""} ${x.emisor ?? ""} A ${sala.nombre}`).concepto,
        origen: String(x.estante), id_suc_destino: String(sala.erp), id_ubicacion_destino: "0", numero_vale: vale,
      }), { extra: { Referer: TRASLADO }, reintentos: 1 });
      let ok = false;
      try { ok = String(JSON.parse(r)?.typeinfo).toLowerCase() === "success"; } catch { /* abajo */ }
      const despues = await pendientesDeOrigen(cookie, x.estante);
      // Sin la foto de ANTES («vacía» es también lo que devuelve cuando el
      // listado falla) cualquier traslado viejo a esa sala parecería nuevo: el
      // número no se confía.
      const { id: idT0 } = await identificarTrasladoNuevo(cookie, antes, despues, pagina, sala.erp, []);
      const idT = antes.size > 0 ? idT0 : null;
      if (!ok && !idT) {
        let legible = true;
        try { JSON.parse(r); } catch { legible = false; }
        if (legible) { await fila({ estado: "fallido", nota: `El sistema no aceptó el traslado: ${r.slice(0, 300)}` }); continue; }
        await fila({ estado: "sin_verificar", nota: "El sistema contestó algo que no se entiende: buscar el traslado en el sistema antes de volver a enviar." });
        continue;
      }
      if (!idT) {
        await fila({ estado: "sin_verificar", nota: "El traslado salió pero no se pudo identificar su número: buscarlo en el sistema antes de volver a enviar." });
        continue;
      }
      await fila({ estado: "enviado", erp_traslado_id: idT, enviado_at: new Date().toISOString(), nota: null });
      const conVence = ls.filter((l) => l.vence_pendiente).length;
      await avisarSala(admin, branchId, `Bodega te envió producto de ${x.emisor ?? "una compra"}`,
        `${ls.length === 1 ? "1 producto" : `${ls.length} productos`} de la compra ${x.erpCompra ?? ""}. Recíbelo en Traslados → En camino`
          + (conVence ? ` y pon la fecha de vencimiento de ${conVence === 1 ? "1 producto" : `${conVence} productos`}.` : "."),
        { compra: x.erpCompra, traslado: idT },
      ).catch((e) => console.error("[cargar-compra-erp] aviso a la sala:", e?.message ?? e));
    } catch (e: any) {
      // Después de mandar, un error no dice que no salió.
      await fila({ estado: mandado ? "sin_verificar" : "fallido", nota: (mandado ? "Se cortó después de mandar el traslado: buscarlo en el sistema. " : "") + String(e?.message ?? e).slice(0, 450) });
    }
  }
}

/**
 * La sala recibe lo que Bodega le repartió. Si la factura no traía
 * vencimiento, la sala lo pone acá (mes y año: se guarda el día 1). Se recibe
 * completo —como el resto de traslados del portal— y se comprueba que la
 * existencia de la sala subió.
 */
async function recibirReparto(admin: any, id: number, vences: Record<string, string>, quien: { id: string; name: string }) {
  if (!Number.isFinite(id)) return { error: "Falta el traslado." };
  // Destrabar una ficha sólo se empieza si alcanza para terminar y devolverla
  // (ver `_shared/erp-destrabe.ts`). Esta acción no tenía reloj propio.
  const inicio = Date.now();
  const presupuesto = presupuestoDelWorker(inicio, 100_000, 100_000).ms;
  const hayTiempoParaDestrabar = () => Date.now() - inicio < presupuesto - MARGEN_DESTRABE_MS;
  const permiso = await permisoDeModulo(admin, quien.id, "traslados", "can_edit");
  if (permiso.roto) return { error: permiso.roto };
  const { data: r, error: eR } = await admin.from("compra_reparto").select("*").eq("id", id).maybeSingle();
  if (eR) throw eR;
  if (!r) return { error: "Ese traslado no existe." };
  if (!permiso.puede || (!permiso.alcanceTodo && permiso.emp?.branch_id !== r.branch_id)) {
    return { error: "Sólo lo puede recibir alguien de esa sucursal." };
  }
  if (r.estado === "recibido") return { recibido: true, ya: true };
  if (r.estado !== "enviado" || !r.erp_traslado_id) return { error: "Ese traslado no está en camino." };

  const lineas = r.lineas as LineaReparto[];
  const fechas: Record<string, string> = {};
  for (const l of lineas.filter((z) => z.vence_pendiente)) {
    const m = /^(\d{4})-(\d{2})/.exec(String(vences?.[String(l.renglon)] ?? ""));
    if (!m) return { error: `Falta la fecha de vencimiento de «${l.descripcion}».` };
    const f = `${m[1]}-${m[2]}-01`;
    if (f < hoySV().slice(0, 7) + "-01") return { error: `«${l.descripcion}»: la fecha de vencimiento ya pasó.` };
    fechas[String(l.erp_product_id)] = f;
  }
  const salas = await salasDeReparto(admin);
  const sala = salas.get(Number(r.branch_id));
  if (!sala) return { error: "No se conoce la ubicación de esa sucursal." };

  const { data: tomada, error: eT } = await admin.from("compra_reparto").update({ estado: "recibiendo", updated_at: new Date().toISOString() })
    .eq("id", id).eq("estado", "enviado").select("id");
  if (eT) throw eT;
  if (!tomada?.length) return { error: "Otra persona lo está recibiendo." };
  const anotar = async (estado: string, nota: string) => {
    const { error } = await admin.from("compra_reparto").update({ estado, nota, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) console.error("[cargar-compra-erp] anotar la recepción", id, estado, error.message);
  };
  const volver = (nota: string) => anotar("enviado", nota);
  let mandado = false;

  try {
    const cookie = await sesionEn(sala.erp, login);
    // Fichas que una llamada muerta dejó destrabadas: se devuelven primero.
    await devolverFichasHuerfanas(admin, "compra_reparto", cookie);
    const estado = await estadoDeRecepcion(cookie, String(r.erp_traslado_id));
    // La pantalla de recepción sigue pintando un traslado ya recibido: sin
    // saber en qué está, no se recibe (sería recibirlo dos veces).
    if (estado === "desconocido") { await volver("No se pudo comprobar si ya se recibió."); return { error: "No se pudo comprobar en el sistema si ya se recibió: intenta en un momento." }; }
    if (estado === "anulado") { await volver("El traslado está anulado en el sistema."); return { error: "El traslado está anulado en el sistema: avisa a Bodega." }; }
    if (estado === "recibido") {
      const { error: eY } = await admin.from("compra_reparto").update({ estado: "recibido", recibido_por: quien.id, recibido_at: new Date().toISOString(), vences: fechas, nota: "Ya estaba recibido en el sistema.", updated_at: new Date().toISOString() }).eq("id", id);
      if (eY) throw eY;
      return { recibido: true, ya: true };
    }
    const html = await pedir(cookie, `${RECIBIR}?id_movimiento=${encodeURIComponent(r.erp_traslado_id)}`, undefined, { extra: { Referer: `${BASE}/admin_traslados.php` } });
    const filas = filasDeRecepcion(html);
    if (!filas.length) { await volver("No se pudo leer la recepción."); return { error: "No se pudo leer el traslado en el sistema: intenta de nuevo." }; }
    const esperado = new Map<number, number>();
    for (const l of lineas) esperado.set(l.erp_product_id, (esperado.get(l.erp_product_id) ?? 0) + l.paquetes * l.unidad);
    let total = 0;
    const partes = filas.map((f) => {
      const vence = fechas[f.idProd] ?? f.vence;
      total += Number(f.compra) * Number(f.esp);
      return [f.idProd, f.compra, f.venta, f.esp, f.unidad, vence, f.idPres, f.esp].join("|");
    });
    if (filas.some((f) => !(fechas[f.idProd] ?? f.vence))) { await volver("Un producto no tiene vencimiento."); return { error: "Un producto no tiene fecha de vencimiento." }; }
    // Que el traslado del sistema sea ESTE envío: mismos productos y unidades.
    // Por producto, en unidades. La cantidad de la página va en paquetes de su
    // presentación; si alguna vez viniera ya en unidades, también se acepta.
    const sumar = (porUnidad: boolean) => {
      const m = new Map<number, number>();
      for (const f of filas) m.set(Number(f.idProd), (m.get(Number(f.idProd)) ?? 0) + Number(f.esp) * (porUnidad ? (Number(f.unidad) || 1) : 1));
      return m;
    };
    const igual = (m: Map<number, number>) => m.size === esperado.size && [...esperado].every(([pid, u]) => Math.abs((m.get(pid) ?? -1) - u) < 1e-6);
    const coincide = igual(sumar(true)) || igual(sumar(false));
    if (!coincide) {
      await anotar("sin_verificar", `El traslado ${r.erp_traslado_id} no trae los mismos productos. Revísalo antes de recibir.`);
      return { error: "El traslado del sistema no coincide con lo enviado: avisa a Bodega." };
    }
    const antes = await existenciasDeUbicacion(cookie, sala.erp, sala.ubic);
    mandado = true;
    /* Si la ficha cambió después del despacho (control de lote activado,
     * presentación oculta), se destraba, se recibe y se deja como estaba: ver
     * `_shared/erp-destrabe.ts`. Este camino no lo tenía (2026-11-06). El sobre
     * es el que ya se armó y validó arriba, salvo que haya habido que mostrar
     * una presentación: entonces se rearma con los renglones nuevos. */
    const filasHtml = filasDeRecibir(html);
    const concepto = armarConcepto(`PORTAL REC ${quien.name} COMPRA ${r.erp_compra_id ?? ""} ${r.emisor_nombre ?? ""}`).concepto;
    const { resp: rr } = await recibirConDestrabe({
      cookie, idMov: String(r.erp_traslado_id), filas: filasHtml,
      trabas: trabasEnDetalle(admin, "compra_reparto", r, hayTiempoParaDestrabar),
      recibir: async (fs) => {
        let ps = partes, tot = total;
        if (fs !== filasHtml) {
          const nuevas = filasDeRecepcion(fs.join(""));
          if (nuevas.length !== filas.length) return { ok: false, enviado: false, msg: "La recepción cambió al mostrar la presentación." };
          tot = 0;
          ps = nuevas.map((f) => {
            tot += Number(f.compra) * Number(f.esp);
            return [f.idProd, f.compra, f.venta, f.esp, f.unidad, fechas[f.idProd] ?? f.vence, f.idPres, f.esp].join("|");
          });
        }
        const texto = await pedir(cookie, RECIBIR, new URLSearchParams({
          process: "insert", datos: ps.join("#") + "#", cuantos: String(ps.length), total: tot.toFixed(4), fecha: hoySV(),
          concepto, destino: String(sala.ubic), id_traslado: String(r.erp_traslado_id),
        }), { extra: { Referer: RECIBIR }, reintentos: 1 });
        let ok = false, msg = texto.slice(0, 200);
        try { const j = JSON.parse(texto); ok = String(j?.typeinfo).toLowerCase() === "success"; msg = String(j?.msg ?? msg); } catch { /* abajo */ }
        return { ok, msg };
      },
    });
    const ok = rr.ok;
    const resp = rr.msg;
    if (!ok) {
      const despuesEstado = await estadoDeRecepcion(cookie, String(r.erp_traslado_id));
      if (despuesEstado === "pendiente") {
        await volver(`El sistema no aceptó la recepción: ${resp.slice(0, 200)}`);
        return { error: "El sistema no aceptó la recepción: intenta de nuevo." };
      }
      if (despuesEstado !== "recibido") {
        await anotar("sin_verificar", `No se sabe si la recepción entró: ${resp.slice(0, 200)}`);
        return { error: "No se sabe si entró: NO lo recibas de nuevo, toca «Comprobar» en un momento." };
      }
    }
    const despues = await existenciasDeUbicacion(cookie, sala.erp, sala.ubic);
    const comprobado = Boolean(antes && despues && [...esperado].every(([pid, u]) => (despues.get(pid) ?? 0) - (antes.get(pid) ?? 0) >= u - 1e-6));
    const { error: eU } = await admin.from("compra_reparto").update({
      estado: "recibido", recibido_por: quien.id, recibido_at: new Date().toISOString(), vences: fechas,
      nota: comprobado ? null : "Recibido, pero la existencia de la sucursal no subió lo esperado. Revísalo.", updated_at: new Date().toISOString(),
    }).eq("id", id);
    if (eU) throw eU;
    return { recibido: true, comprobado };
  } catch (e: any) {
    if (mandado) await anotar("sin_verificar", `Se cortó después de mandar la recepción: ${String(e?.message ?? e).slice(0, 250)}`);
    else await volver(String(e?.message ?? e).slice(0, 300));
    throw e;
  }
}

/**
 * El número del traslado de un envío que se cortó antes de anotarlo.
 *
 * Mismo método que el despacho de pedidos (`buscarTrasladoHuerfano`): los
 * números son correlativos, así que se recorre desde el último conocido ANTES
 * de que se armara el envío y se busca el que va a esa sala con TODOS sus
 * productos. Lo que no se puede decidir con certeza se dice, no se adivina.
 */
async function trasladoDelEnvioCortado(admin: any, r: any, salaErp: number):
  Promise<{ id: string; no_salio?: false } | { no_salio: true } | { error: string }> {
  const lineas: LineaReparto[] = Array.isArray(r.lineas) ? r.lineas : [];
  const ids = [...new Set(lineas.map((l) => Number(l.erp_product_id)).filter((n) => n > 0))];
  if (!ids.length) return { error: "Ese traslado no tiene productos." };
  const { data: prods, error: eP } = await admin.from("products").select("id, nombre").in("id", ids);
  if (eP) throw eP;
  const nombres = (prods ?? []).map((p: any) => String(p.nombre ?? "")).filter(Boolean);
  if (nombres.length !== ids.length) return { error: "No se conocen todos los productos del traslado. Pídele a Bodega que los revise." };

  // El último número anotado antes de armar el envío: el de despacho de
  // pedidos o el de otro envío de compras, el que sea mayor.
  const antes = r.created_at;
  const [{ data: a1, error: e1 }, { data: a2, error: e2 }] = await Promise.all([
    admin.from("pedido_traslado_linea").select("id_traslado").not("id_traslado", "is", null)
      .lte("enviado_at", antes).order("enviado_at", { ascending: false }).limit(1),
    admin.from("compra_reparto").select("erp_traslado_id").not("erp_traslado_id", "is", null)
      .lte("enviado_at", antes).order("enviado_at", { ascending: false }).limit(1),
  ]);
  if (e1) throw e1;
  if (e2) throw e2;
  const desde = Math.max(Number(a1?.[0]?.id_traslado ?? 0), Number(a2?.[0]?.erp_traslado_id ?? 0));
  if (!desde) return { error: "No hay un traslado anterior de referencia. Pídele a Bodega que lo busque." };

  // Y el primero anotado bien DESPUÉS (una hora de margen: un envío vive
  // menos de 150 s, así que el suyo nació después que éste). Corta el tramo.
  const despues = new Date(Date.parse(r.updated_at ?? r.created_at) + 3600_000).toISOString();
  const [{ data: b1, error: e3 }, { data: b2, error: e4 }] = await Promise.all([
    admin.from("pedido_traslado_linea").select("id_traslado").not("id_traslado", "is", null)
      .gte("enviado_at", despues).order("enviado_at", { ascending: true }).limit(1),
    admin.from("compra_reparto").select("erp_traslado_id").not("erp_traslado_id", "is", null)
      .gte("enviado_at", despues).order("enviado_at", { ascending: true }).limit(1),
  ]);
  if (e3) throw e3;
  if (e4) throw e4;
  const techos = [Number(b1?.[0]?.id_traslado ?? 0), Number(b2?.[0]?.erp_traslado_id ?? 0)].filter((n) => n > desde);
  const hasta = techos.length ? Math.min(...techos) : undefined;

  // La sesión de Bodega es la que lista la dirección de todas las salas.
  const cookie = await sesionEn(ERP_BODEGA, login);
  const pagina = await pedir(cookie, TRASLADO, undefined, { extra: { Referer: `${BASE}/dashboard.php` } });
  const dirDestino = direccionesPorSucursal(pagina).get(String(salaErp));
  if (!dirDestino) return { error: "No se pudo leer la dirección de la sucursal. Intenta en un momento." };

  const res = await buscarTrasladoHuerfano({
    desde, hasta, producto: nombres, dirDestino,
    yaUsados: async (cands) => {
      const usados = new Set<string>();
      for (const c of cands) {
        const [{ data: u1, error: f1 }, { data: u2, error: f2 }] = await Promise.all([
          admin.from("pedido_traslado_linea").select("id").eq("id_traslado", c).limit(1),
          admin.from("compra_reparto").select("id").eq("erp_traslado_id", c).limit(1),
        ]);
        if (f1 || f2) throw new Error((f1 ?? f2).message);
        if (u1?.length || u2?.length) usados.add(c);
      }
      return usados;
    },
    leer: (n) => pedir(cookie, `${VER}?id_traslado=${n}`, undefined, { extra: { Referer: `${BASE}/admin_traslados.php` } }),
  });
  console.log(`[cargar-compra-erp] envío cortado ${r.id}: ${JSON.stringify(res)}`);
  if (res.estado === "encontrado") return { id: res.id };
  if (res.estado === "no_salio") return { no_salio: true };
  return { error: `No se pudo comprobar solo (${res.motivo}). Pídele a Bodega que lo busque antes de volver a enviarlo.` };
}

/**
 * Un envío que quedó «sin verificar» se comprueba preguntándole al sistema si
 * el traslado ya entró a la sala. Sólo lectura.
 */
async function comprobarReparto(admin: any, id: number, quien: { id: string }) {
  const permiso = await permisoDeModulo(admin, quien.id, "traslados", "can_edit");
  if (permiso.roto) return { error: permiso.roto };
  const { data: r, error: eR } = await admin.from("compra_reparto").select("*").eq("id", id).maybeSingle();
  if (eR) throw eR;
  if (!r) return { error: "Ese traslado no existe." };
  if (!permiso.puede || (!permiso.alcanceTodo && permiso.emp?.branch_id !== r.branch_id)) return { error: "Sólo lo puede comprobar alguien de esa sucursal." };
  if (r.estado !== "sin_verificar") return { error: "Ese traslado no está por comprobar." };
  const sala = (await salasDeReparto(admin)).get(Number(r.branch_id));
  if (!sala) return { error: "No se conoce la ubicación de esa sucursal." };
  if (!r.erp_traslado_id) {
    // El envío se cortó antes de anotar su número (lo dejó así el barrido de
    // trabados). Antes la respuesta era «que Bodega lo busque en el sistema»,
    // que nadie puede hacer: ninguna pantalla muestra el concepto. Se busca acá.
    const h = await trasladoDelEnvioCortado(admin, r, sala.erp);
    if ("error" in h) return h;
    if (h.no_salio) {
      const { error: eF } = await admin.from("compra_reparto").update({
        estado: "fallido", nota: "El traslado no llegó a salir de Bodega. Puedes reintentarlo.",
        updated_at: new Date().toISOString(),
      }).eq("id", id).eq("estado", "sin_verificar");
      if (eF) throw eF;
      return { ok: true, estado: "fallido" };
    }
    const { error: eN } = await admin.from("compra_reparto")
      .update({ erp_traslado_id: h.id, updated_at: new Date().toISOString() }).eq("id", id).eq("estado", "sin_verificar");
    if (eN) throw eN;
    r.erp_traslado_id = h.id;
  }
  const cookie = await sesionEn(sala.erp, login);
  const estado = await estadoDeRecepcion(cookie, String(r.erp_traslado_id));
  if (estado === "desconocido") return { error: "No se pudo consultar el sistema: intenta en un momento." };
  const ahora = new Date().toISOString();
  const cambios = estado === "recibido"
    ? { estado: "recibido", recibido_por: r.recibido_por ?? quien.id, recibido_at: r.recibido_at ?? ahora, nota: "Comprobado: ya estaba recibido." }
    : estado === "anulado" ? { estado: "fallido", nota: "El traslado está anulado en el sistema." }
    : { estado: "enviado", nota: null };
  const { error: eU } = await admin.from("compra_reparto").update({ ...cambios, updated_at: ahora }).eq("id", id).eq("estado", "sin_verificar");
  if (eU) throw eU;
  return { ok: true, estado: cambios.estado };
}

/**
 * Vuelve a mandar a la sala un envío que NO salió de Bodega (`fallido`, o
 * `por_enviar` que quedó quieto porque la compra no estaba comprobada). Sólo
 * esos: uno «sin verificar» puede haber salido y se comprueba, no se reenvía.
 * Usa el mismo camino que el reparto de la carga, con su candado de estado.
 */
async function reintentarReparto(admin: any, id: number, quien: string) {
  const { data: r, error: eR } = await admin.from("compra_reparto").select("*").eq("id", id).maybeSingle();
  if (eR) throw eR;
  if (!r) return { error: "Ese traslado no existe." };
  const quieto = r.estado === "por_enviar" && Date.parse(r.updated_at ?? r.created_at) < Date.now() - 15 * 60_000;
  if (r.estado !== "fallido" && !quieto) {
    return { error: r.estado === "sin_verificar"
      ? "Ese traslado puede haber salido. Compruébalo primero."
      : "Sólo se reintenta un traslado que no salió de Bodega." };
  }
  const { data: c, error: eC } = await admin.from("compra_carga").select("estado").eq("id", r.compra_carga_id).maybeSingle();
  if (eC) throw eC;
  if (c?.estado !== "verificada") return { error: "La compra todavía no está comprobada en Bodega. Aún no se puede trasladar a la sucursal." };
  const lineas: LineaReparto[] = Array.isArray(r.lineas) ? r.lineas : [];
  if (!lineas.length) return { error: "Ese traslado no tiene productos." };

  // El candado: sólo pasa quien lo saca del estado en que lo vio.
  const { data: tomada, error: eT } = await admin.from("compra_reparto")
    .update({ estado: "por_enviar", nota: null, enviado_por: quien, updated_at: new Date().toISOString() })
    .eq("id", id).eq("estado", r.estado).select("id");
  if (eT) throw eT;
  if (!tomada?.length) return { error: "Alguien más lo está reintentando." };

  const cookie = await sesionEn(ERP_BODEGA, login);
  const estante = await ubicacionDeBodega(admin, false);
  if (!estante) {
    const { error: eV } = await admin.from("compra_reparto").update({ estado: r.estado, nota: r.nota, updated_at: new Date().toISOString() }).eq("id", id).eq("estado", "por_enviar");
    if (eV) throw eV;
    return { error: "No se conoce el estante de Bodega." };
  }
  await repartirASalas(admin, cookie, lineas, {
    cargaId: r.compra_carga_id, quien, emisor: r.emisor_nombre, erpCompra: r.erp_compra_id, mover: true, estante,
  });
  const { data: f, error: eF } = await admin.from("compra_reparto").select("estado, nota, erp_traslado_id").eq("id", id).maybeSingle();
  if (eF) throw eF;
  return { ok: f?.estado === "enviado", estado: f?.estado ?? null, nota: f?.nota ?? null, traslado: f?.erp_traslado_id ?? null, antes: r.nota ?? null };
}

type Erroneo = {
  renglon: number; descripcion: string; codigo_proveedor: string | null;
  product_id: number; es_generico: boolean; unidades: number; costo_unitario: number;
  /** Posición de su línea en el sobre: el renglón exacto, no «el primero con ese producto». */
  linea_idx?: number; numero_lote?: string | null;
  /** Producto BUENO que se manda a vencidos al cargar (devolución, corto
   *  vencimiento, dañado…), con su motivo. Null en un erróneo. */
  motivo?: string | null;
};

/** Motivos de «A vencidos». La pantalla los ofrece; «otro» exige texto. */
const MOTIVOS_VENCIDOS: Record<string, string> = {
  devolucion: "Se devuelve al proveedor", corto_vencimiento: "Corto vencimiento", danado: "Dañado",
  lote_no_coincide: "El lote no coincide", otro: "Otro",
};

/**
 * Anota cada renglón erróneo y lo pasa del estante de Bodega al área de
 * vencidos con un traslado dentro de Bodega (origen = estante, destino =
 * Bodega, recibido en vencidos). Es el mismo movimiento con el que se reparó
 * la compra 6472 el 2026-10-30, que se midió unidad por unidad.
 *
 * Sólo se mueve si la compra se COMPROBÓ en el estante; si no, las filas
 * quedan `por_mover` con la razón, y nadie mueve a ciegas. La recepción se
 * comprueba leyendo la existencia de vencidos antes y después.
 */
/**
 * Recibe un traslado de Bodega a Bodega en la ubicación `destino` con lo que
 * la propia pantalla de recepción muestra, y lo comprueba leyendo esa
 * ubicación: cada producto tiene que haber subido lo esperado respecto de
 * `antesDestino`. La otra mitad de `moverAlAreaDeVencidos`, aparte para poder
 * terminar un traslado que salió y quedó sin recibir.
 */
async function recibirYComprobar(cookie: string, x: {
  idT: string; renglones: number; destino: number; concepto: string;
  esperado: Map<number, number>; antesDestino: Map<number, number> | null;
}): Promise<{ ok: true } | { ok: false; error: string; nota: string }> {
  const idT = x.idT;
  const rec = await pedir(cookie, `${RECIBIR}?id_movimiento=${idT}`, undefined, { extra: { Referer: `${BASE}/admin_traslados.php` } });
  const filas: string[] = []; let tot = 0;
  for (const tr of [...rec.matchAll(/<tr[^>]*>[\s\S]*?<\/tr>/g)].map((m) => m[0]).filter((t) => /class="id_p"/.test(t))) {
    const idProd = tr.match(/class="id_p">\s*(\d+)/)?.[1] ?? "";
    const idPres = tr.match(/<select[^>]*class=['"]sel['"][^>]*>\s*<option[^>]*value=['"](\d+)['"]/)?.[1] ?? "";
    const compra = tr.match(/class=['"][^'"]*precio_compra[^'"]*['"][^>]*value=['"]\s*([\d.]+)/)?.[1] ?? "0";
    const venta = tr.match(/class=['"][^'"]*precio_venta[^'"]*['"][^>]*value=['"]\s*([\d.]+)/)?.[1] ?? "0";
    const unidad = tr.match(/class=['"]unidad['"][^>]*value=['"](\d+)/)?.[1] ?? "1";
    const esp = tr.match(/class=['"][^'"]*\besp\b[^'"]*['"][^>]*value=['"]\s*([\d.]+)/)?.[1] ?? "0";
    const vence = tr.match(/class=['"][^'"]*\bvence\b[^'"]*['"][^>]*value=['"]([^'"]*)['"]/)?.[1] ?? "";
    if (!idProd || !idPres) continue;
    filas.push([idProd, compra, venta, esp, unidad, vence, idPres, esp].join("|"));
    tot += Number(compra) * Number(esp);
  }
  if (filas.length !== x.renglones) {
    return { ok: false, error: "No se pudo leer la recepción.", nota: `El traslado ${idT} quedó sin recibir. Recíbelo a mano.` };
  }
  const r2 = await pedir(cookie, RECIBIR, new URLSearchParams({
    process: "insert", datos: filas.join("#") + "#", cuantos: String(filas.length), total: tot.toFixed(4),
    fecha: hoySV(), concepto: x.concepto, destino: String(x.destino), id_traslado: idT,
  }), { extra: { Referer: RECIBIR }, reintentos: 1 });
  let ok2 = false;
  try { ok2 = String(JSON.parse(r2)?.typeinfo).toLowerCase() === "success"; } catch { /* abajo */ }

  const despues = await existenciasDeUbicacion(cookie, ERP_BODEGA, x.destino);
  const antes = x.antesDestino;
  const entro = ok2 && antes && despues && [...x.esperado].every(([id, u]) =>
    (despues.get(id) ?? 0) - (antes.get(id) ?? 0) >= u - 1e-6);
  if (!entro) return { ok: false, error: "No se comprobó en el destino.", nota: `El traslado ${idT} no se pudo comprobar donde se recibió. Revísalo.` };
  return { ok: true };
}

/**
 * Pasa renglones del estante de Bodega a su área de vencidos y lo COMPRUEBA:
 * un traslado de Bodega a Bodega (sale del estante) que se recibe en la
 * ubicación de vencidos, y después se lee la existencia de vencidos antes y
 * después. Lo usan los erróneos de una compra (`apartarErroneos`) y el paso a
 * vencidos de lo que ya estaba en el estante (`estanteAVencidos`).
 *
 * `partes` va en el formato del formulario de traslado:
 * `producto|compra|venta|paquetes|unidad|vence|presentación|lote`.
 * `esperado` son las UNIDADES que tiene que subir cada producto en vencidos.
 *
 * Nunca reintenta: un traslado que salió y no se pudo identificar o recibir
 * se devuelve con su `traslado` (si se supo) y `salio: true`, para que nadie lo
 * mande otra vez.
 */
async function moverAlAreaDeVencidos(cookie: string, x: {
  partes: string[]; total: number; esperado: Map<number, number>; estante: number; vencidosUbic: number;
  concepto: string; conceptoRecibir: (idTraslado: string) => string;
}): Promise<{ ok: true; traslado: string } | { ok: false; traslado: string | null; salio: boolean; error: string; nota: string }> {
  const falla = (salio: boolean, traslado: string | null, error: string, nota: string) =>
    ({ ok: false as const, salio, traslado, error, nota });
  const pagina = await pedir(cookie, TRASLADO, undefined, { extra: { Referer: `${BASE}/dashboard.php` } });
  const vale = pagina.match(/numero_vale["'][^>]*value=["']([^"']+)["']/)?.[1] ?? "";
  if (!vale) return falla(false, null, "Sin vale.", "El sistema no entregó el número de vale.");
  const antesVenc = await existenciasDeUbicacion(cookie, ERP_BODEGA, x.vencidosUbic);
  const antes = await pendientesDeOrigenONulo(cookie, x.estante);
  const r = await pedir(cookie, TRASLADO, new URLSearchParams({
    process: "insert", datos: x.partes.join("#") + "#", id_traslado_guardado: "0", cuantos: String(x.partes.length),
    total: x.total.toFixed(4), fecha: hoySV(), concepto: x.concepto,
    origen: String(x.estante), id_suc_destino: String(ERP_BODEGA), id_ubicacion_destino: "0", numero_vale: vale,
  }), { extra: { Referer: TRASLADO }, reintentos: 1 });
  let ok = false;
  try { ok = String(JSON.parse(r)?.typeinfo).toLowerCase() === "success"; } catch { /* abajo */ }
  if (!ok) return falla(false, null, "El traslado a vencidos no entró.", `El sistema no aceptó el traslado: ${r.slice(0, 300)}`);
  const despues = await pendientesDeOrigenONulo(cookie, x.estante);
  // Sin la foto de antes, cualquier traslado viejo a Bodega parecería el nuevo.
  // Un ANTES vacío vale (el área de vencidos casi nunca tiene pendientes); uno
  // que no se pudo leer, no.
  const idT = antes && despues ? (await identificarTrasladoNuevo(cookie, antes, despues, pagina, ERP_BODEGA, [])).id : null;
  if (!idT) {
    return falla(true, null, "Traslado sin identificar. Recíbelo a mano.",
      "Salió el traslado a vencidos pero no se pudo identificar su número. Recíbelo a mano en vencidos.");
  }

  const rec = await recibirYComprobar(cookie, { idT, renglones: x.partes.length, destino: x.vencidosUbic,
    concepto: x.conceptoRecibir(idT), esperado: x.esperado, antesDestino: antesVenc });
  if (!rec.ok) return falla(true, idT, rec.error, rec.nota);
  return { ok: true, traslado: idT };
}

async function apartarErroneos(admin: any, cookie: string, errs: Erroneo[], x: {
  cargaId: number; documentId: number | null; manualId: number | null; quien: string; emisor: { nit: string | null; nombre: string | null };
  erpCompra: number | null; lineas: LineaSobre[]; mover: boolean; estante: number;
}) {
  const { error: eI } = await admin.from("compra_renglon_erroneo").upsert(errs.map((e) => ({
    compra_carga_id: x.cargaId, document_id: x.documentId, manual_id: x.manualId, renglon: e.renglon,
    emisor_nit: x.emisor.nit, emisor_nombre: x.emisor.nombre, descripcion: e.descripcion,
    codigo_proveedor: e.codigo_proveedor, product_id: e.product_id, es_generico: e.es_generico,
    unidades: e.unidades, costo_unitario: e.costo_unitario, erp_compra_id: x.erpCompra, numero_lote: e.numero_lote ?? null,
    motivo: e.motivo ?? null,
    marcado_por: x.quien, estado: "por_mover",
    nota: x.mover ? null : "La compra no se pudo comprobar en el estante: pasarlo a vencidos a mano.",
  // `parte` 0 es lo marcado en la carga; las demás partes las separó una nota
  // de crédito que acreditaba menos unidades, y la carga no las toca.
  })), { onConflict: "compra_carga_id,renglon,parte" });
  if (eI) throw eI;
  if (!x.mover) return { movidos: 0, error: "La compra no se comprobó: los erróneos quedan por mover." };

  const nota = async (texto: string) => {
    const { error } = await admin.from("compra_renglon_erroneo")
      .update({ nota: texto, updated_at: new Date().toISOString() }).eq("compra_carga_id", x.cargaId).eq("estado", "por_mover");
    if (error) console.error("[cargar-compra-erp] anotar erróneos", x.cargaId, texto, error.message);
  };
  const vencidosUbic = await ubicacionDeBodega(admin, true);
  if (!vencidosUbic) { await nota("No se conoce el área de vencidos de Bodega."); return { movidos: 0, error: "No se conoce el área de vencidos." }; }

  // Un renglón por producto, con la presentación y el lote con que entró.
  const partes: string[] = [];
  let total = 0;
  const esperado = new Map<number, number>();
  for (const e of errs) {
    const l = e.linea_idx != null ? x.lineas[e.linea_idx]
      : x.lineas.find((y) => Number(y.id_producto) === e.product_id && Math.abs(Number(y.cant) * (Number(y.unidad) || 1) - e.unidades) < 1e-6);
    if (!l) { await nota("No se encontró el producto en la compra."); return { movidos: 0, error: "No se encontró el producto en la compra." }; }
    const f = await traerFila(cookie, e.product_id, x.estante);
    if (!f.presentaciones.some((p) => p.id === String(l.id_presentacion))) {
      await nota("Su presentación no aparece en el estante."); return { movidos: 0, error: "Presentación no encontrada en el estante." };
    }
    let idLote = "0";
    if (f.regulado) {
      const lote = f.lotes.find((z) => z.numero === String(l.numero_lote));
      if (!lote) { await nota(`Lote ${l.numero_lote} no encontrado en el estante.`); return { movidos: 0, error: "Lote no encontrado." }; }
      idLote = lote.id;
    }
    // Se mueven las unidades MARCADAS, no la línea entera: en «A vencidos»
    // pueden ser sólo algunas. En la presentación con que entró (la revisión
    // ya exigió paquetes completos).
    const paquetes = Math.round((e.unidades / (Number(l.unidad) || 1)) * 1e6) / 1e6;
    partes.push([e.product_id, l.compra, l.venta, paquetes, l.unidad, l.vence === "NULL" ? (f.vence || "") : l.vence, l.id_presentacion, idLote].join("|"));
    total += Number(l.compra) * paquetes;
    esperado.set(e.product_id, (esperado.get(e.product_id) ?? 0) + e.unidades);
  }

  const conceptoT = armarConcepto(`PORTAL ${errs.every((e) => e.motivo) ? "" : "ERROR DEL PROVEEDOR "}COMPRA ${x.erpCompra ?? ""} ${x.emisor.nombre ?? ""} A VENCIDOS`).concepto;
  const mov = await moverAlAreaDeVencidos(cookie, {
    partes, total, esperado, estante: x.estante, vencidosUbic, concepto: conceptoT,
    conceptoRecibir: (idT) => `PORTAL ERROR DEL PROVEEDOR (TRASLADO ${idT})`,
  });
  if (mov.traslado) {
    const { error: eTr } = await admin.from("compra_renglon_erroneo").update({ erp_traslado_id: mov.traslado, updated_at: new Date().toISOString() })
      .eq("compra_carga_id", x.cargaId);
    if (eTr) throw eTr;
  }
  if (!mov.ok) { await nota(mov.nota); return { movidos: 0, traslado: mov.traslado ?? undefined, error: mov.error }; }
  const idT = mov.traslado;
  // Comprobado en vencidos: recién ahora se puede dar salida. Un renglón al
  // que ya le adjuntaron la nota conserva `con_nota`.
  const ahora = new Date().toISOString();
  const { error: eU } = await admin.from("compra_renglon_erroneo")
    .update({ en_vencidos_at: ahora, nota: null, updated_at: ahora }).eq("compra_carga_id", x.cargaId);
  if (eU) throw eU;
  const { error: eU2 } = await admin.from("compra_renglon_erroneo")
    .update({ estado: "en_vencidos" }).eq("compra_carga_id", x.cargaId).eq("estado", "por_mover");
  if (eU2) throw eU2;
  return { movidos: errs.length, traslado: idT };
}

/* ── Del estante de Bodega a su área de vencidos (2026-11-06) ────────────────
 *
 * Usuario: «creemos algo para bodega que lo pueda hacer, con motivo, foto».
 * Bodega lo hace directo, sin aprobación; por daño exige foto (la tabla lo
 * vuelve a exigir con un CHECK). Hasta hoy sólo se podía al CARGAR una compra;
 * lo que ya estaba en el estante se movía a mano en el sistema y sin rastro.
 *
 * Un solo traslado para todos los renglones, recibido en vencidos y comprobado
 * leyendo vencidos antes y después (`moverAlAreaDeVencidos`). Las filas se
 * escriben ANTES de mandar (`enviando`): un corte a medio camino queda escrito.
 */
const MOTIVOS_A_VENCIDOS = ["proximo_a_vencer", "vencido", "danado", "devolucion", "retiro", "lote_no_coincide", "otro"] as const;
// El camino inverso (2026-11-06): lo que está en vencidos y se puede vender
// vuelve al estante. Mismo mecanismo con origen y destino cambiados.
const MOTIVOS_AL_ESTANTE = ["error", "buen_estado", "otro"] as const;
const ROTULO_MOTIVO: Record<string, string> = {
  proximo_a_vencer: "PROXIMO A VENCER", vencido: "VENCIDO", danado: "DANADO",
  devolucion: "DEVOLUCION", retiro: "RETIRO DEL MERCADO", lote_no_coincide: "LOTE NO COINCIDE", otro: "OTRO",
  error: "ENVIADO POR ERROR", buen_estado: "REVISADO EN BUEN ESTADO",
};

async function estanteAVencidos(admin: any, body: any, quien: string) {
  const alEstante = body?.sentido === "al_estante";
  const motivo = String(body?.motivo ?? "");
  const validos: readonly string[] = alEstante ? MOTIVOS_AL_ESTANTE : MOTIVOS_A_VENCIDOS;
  if (!validos.includes(motivo)) return { error: "Elige el motivo." };
  const detalle = String(body?.detalle ?? "").trim() || null;
  const fotos = (Array.isArray(body?.fotos) ? body.fotos : []).map(String).filter(Boolean).slice(0, 3);
  if (motivo === "danado" && !fotos.length) return { error: "Por daño hace falta al menos una foto." };
  if (motivo === "otro" && (detalle ?? "").length < 4) return { error: alEstante ? "Escribe por qué vuelve al estante." : "Escribe por qué va a vencidos." };
  type Pedido = {
    erp_product_id: number; descripcion: string; presentacion: string; factor: number; cantidad: number;
    lote: string | null; vence: string | null;
  };
  const pedidos: Pedido[] = (Array.isArray(body?.renglones) ? body.renglones : []).map((r: any) => ({
    erp_product_id: Math.trunc(Number(r?.erp_product_id)),
    descripcion: String(r?.descripcion ?? "").trim(),
    presentacion: String(r?.presentacion ?? "").trim(),
    factor: Number(r?.factor),
    cantidad: Number(r?.cantidad),
    lote: r?.lote && String(r.lote).trim().toUpperCase() !== "GENERICO" ? String(r.lote).trim() : null,
    vence: /^\d{4}-\d{2}-\d{2}$/.test(String(r?.vence ?? "")) ? String(r.vence) : null,
  }));
  if (!pedidos.length || pedidos.length > 30) return { error: "Agrega entre 1 y 30 productos." };
  for (const r of pedidos) {
    if (!(r.erp_product_id > 0) || !r.presentacion || !(r.factor > 0) || !(r.cantidad > 0) || !Number.isInteger(r.cantidad)) {
      return { error: `Revisa la cantidad de ${r.descripcion || r.erp_product_id}.` };
    }
  }

  const estante = await ubicacionDeBodega(admin, false);
  const vencidosUbic = await ubicacionDeBodega(admin, true);
  if (!estante || !vencidosUbic) return { error: "No se conoce el estante o el área de vencidos de Bodega." };
  const origen = alEstante ? vencidosUbic : estante;
  const destino = alEstante ? estante : vencidosUbic;
  const dondeSale = alEstante ? "el área de vencidos" : "el estante";

  const cookie = await sesionEn(ERP_BODEGA, login);
  // Todo se valida contra lo que el sistema ofrece AHORA, antes de escribir
  // nada: presentación con ese tamaño, lote y existencia suficiente.
  const partes: string[] = [];
  let total = 0;
  const esperado = new Map<number, number>();
  for (const r of pedidos) {
    const f = await traerFila(cookie, r.erp_product_id, origen);
    if (!f.encontrado) return { error: `${r.descripcion} no está en ${dondeSale} de Bodega.` };
    const pres = await resolverPresentacion(cookie, f, r.presentacion, r.factor, { porFactor: true });
    if (!pres) return { error: `${r.descripcion}: su presentación ya no está en ${dondeSale}.` };
    const unidades = r.cantidad * r.factor;
    let idLote = "0";
    let vence = r.vence ?? f.vence ?? "";
    if (f.regulado) {
      const lote = f.lotes.find((z) => z.numero === r.lote);
      if (!lote) return { error: `${r.descripcion}: el lote ${r.lote ?? "(sin lote)"} ya no está en ${dondeSale}.` };
      if (lote.stock < unidades - 1e-6) return { error: `${r.descripcion}: del lote ${lote.numero} quedan ${lote.stock} unidades.` };
      idLote = lote.id;
      vence = lote.vence || vence;
    } else if (f.existencia < unidades - 1e-6) {
      return { error: `${r.descripcion}: quedan ${f.existencia} unidades en ${dondeSale}.` };
    }
    partes.push([r.erp_product_id, pres.costo, pres.precio, r.cantidad, pres.unidad, vence, pres.id, idLote].join("|"));
    total += Number(pres.costo) * r.cantidad;
    esperado.set(r.erp_product_id, (esperado.get(r.erp_product_id) ?? 0) + unidades);
  }

  const { data: filas, error: eI } = await admin.from("bodega_a_vencidos").insert(pedidos.map((r) => ({
    erp_product_id: r.erp_product_id, descripcion: r.descripcion || String(r.erp_product_id), presentacion: r.presentacion,
    factor: r.factor, cantidad: r.cantidad, unidades: r.cantidad * r.factor, lote: r.lote, vence: r.vence,
    motivo, detalle, fotos, hecho_por: quien, sentido: alEstante ? "al_estante" : "a_vencidos",
  }))).select("id");
  if (eI) throw eI;
  const ids = (filas ?? []).map((f: any) => f.id);
  const cerrar = async (cambios: Record<string, unknown>) => {
    const { error } = await admin.from("bodega_a_vencidos").update({ ...cambios, updated_at: new Date().toISOString() }).in("id", ids);
    if (error) throw error;
  };

  let mov;
  try {
    // El ayudante lleva los nombres del camino de ida; al estante van al revés.
    const rumbo = alEstante ? "AL ESTANTE" : "A VENCIDOS";
    mov = await moverAlAreaDeVencidos(cookie, {
      partes, total, esperado, estante: origen, vencidosUbic: destino,
      concepto: armarConcepto(`PORTAL ${rumbo} ${ROTULO_MOTIVO[motivo]}${detalle ? ` ${detalle}` : ""}`).concepto,
      conceptoRecibir: (idT) => `PORTAL ${rumbo} (TRASLADO ${idT})`,
    });
  } catch (e: any) {
    // No se sabe si salió: queda para revisar, nunca para reintentar a ciegas.
    await cerrar({ estado: "sin_verificar", nota: `Se cortó a medio camino: ${e?.message ?? e}` });
    return { error: "Se cortó a medio camino. Quedó anotado para revisarlo. No lo vuelvas a mandar." };
  }
  if (!mov.ok) {
    await cerrar({ estado: mov.salio ? "sin_verificar" : "fallido", erp_traslado_id: mov.traslado,
      nota: alEstante ? mov.nota.replaceAll("en vencidos", "en el estante") : mov.nota });
    const nota = alEstante ? mov.nota.replaceAll("en vencidos", "en el estante") : mov.nota;
    return { error: mov.salio ? `${nota} No lo vuelvas a mandar.` : mov.error, traslado: mov.traslado };
  }
  // La vuelta al estante termina «devuelto» (con su traslado en los dos
  // campos): así no se ofrece «Devolver» sobre algo que ya está en el estante.
  await cerrar(alEstante
    ? { estado: "devuelto", erp_traslado_id: mov.traslado, devuelto_traslado_id: mov.traslado,
        devuelto_at: new Date().toISOString(), devuelto_por: quien, nota: null }
    : { estado: "en_vencidos", erp_traslado_id: mov.traslado, nota: null });
  if (alEstante) await cerrarEnviosDevueltos(admin, pedidos, mov.traslado, quien);
  return { ok: true, traslado: mov.traslado, renglones: ids.length };
}

// Lo que vuelve a bodega cierra el envío que lo había mandado a vencidos
// (usuario, 2026-11-06: un solo camino de vuelta): mismo producto y lote, el
// más viejo primero, y sólo si lo que volvió lo cubre entero. Si no se puede
// escribir no frena la devolución — el producto ya está en bodega.
async function cerrarEnviosDevueltos(admin: any, pedidos: any[], traslado: string, quien: string) {
  for (const r of pedidos) {
    let q = admin.from("bodega_a_vencidos").select("id, unidades")
      .eq("sentido", "a_vencidos").eq("estado", "en_vencidos").eq("erp_product_id", r.erp_product_id)
      .order("created_at", { ascending: true });
    q = r.lote ? q.eq("lote", r.lote) : q.is("lote", null);
    const { data, error } = await q;
    if (error) { console.error("cerrarEnviosDevueltos", error.message); continue; }
    let quedan = r.cantidad * r.factor;
    const cerrar: number[] = [];
    for (const f of data ?? []) {
      if (Number(f.unidades) > quedan + 1e-6) break;
      quedan -= Number(f.unidades);
      cerrar.push(f.id);
    }
    if (!cerrar.length) continue;
    const { error: eU } = await admin.from("bodega_a_vencidos").update({
      estado: "devuelto", devuelto_traslado_id: traslado, devuelto_at: new Date().toISOString(),
      devuelto_por: quien, updated_at: new Date().toISOString(),
    }).in("id", cerrar).eq("estado", "en_vencidos");
    if (eU) console.error("cerrarEnviosDevueltos", eU.message);
  }
}

async function terminarDevolucion(admin: any, filas: any[], quien: string) {
  const ids = filas.map((f: any) => f.id);
  const estante = await ubicacionDeBodega(admin, false);
  const vencidosUbic = await ubicacionDeBodega(admin, true);
  if (!estante || !vencidosUbic) return { error: "No se conoce el estante o el área de vencidos." };
  const cookie = await sesionEn(ERP_BODEGA, login);
  const pendientes = await pendientesDeOrigenONulo(cookie, vencidosUbic);
  if (!pendientes) return { error: "No se pudieron leer los traslados pendientes de vencidos." };
  const buscados = filas.map((f: any) => norm(f.descripcion));
  const candidatos: string[] = [];
  for (const id of pendientes.keys()) {
    const texto = await contenidoDeTraslado(cookie, id);
    if (texto && buscados.every((d) => texto.includes(d))) candidatos.push(id);
  }
  if (candidatos.length !== 1) {
    return { error: candidatos.length ? `Hay ${candidatos.length} traslados pendientes con esos productos. Recíbelo a mano.` : "No hay ningún traslado pendiente con esos productos desde vencidos." };
  }
  const idT = candidatos[0];
  const esperado = new Map<number, number>();
  for (const f of filas) esperado.set(f.erp_product_id, (esperado.get(f.erp_product_id) ?? 0) + Number(f.unidades));
  const antes = await existenciasDeUbicacion(cookie, ERP_BODEGA, estante);
  const rec = await recibirYComprobar(cookie, { idT, renglones: filas.length, destino: estante,
    concepto: `PORTAL DEVUELVE AL ESTANTE (TRASLADO ${idT})`, esperado, antesDestino: antes });
  const ahora = new Date().toISOString();
  if (!rec.ok) {
    const { error } = await admin.from("bodega_a_vencidos").update({ devuelto_traslado_id: idT, nota: `Devolución: ${rec.nota}`, updated_at: ahora }).in("id", ids);
    if (error) throw error;
    return { error: rec.error, traslado: idT };
  }
  const { error } = await admin.from("bodega_a_vencidos").update({
    estado: "devuelto", devuelto_at: ahora, devuelto_por: quien, devuelto_traslado_id: idT, nota: null, updated_at: ahora,
  }).in("id", ids);
  if (error) throw error;
  return { ok: true, traslado: idT, renglones: ids.length, terminada: true };
}

/**
 * Deshace un paso a vencidos: lo que entró a vencidos con el traslado
 * `traslado` vuelve al estante, con el mismo mecanismo al revés (origen =
 * vencidos, destino = estante) y comprobado en el estante. Sirve para un
 * error de Bodega y para probar el circuito sin dejar rastro en la existencia.
 * Se «toma» la fila (`devolviendo`) antes de mandar: dos clics no devuelven
 * dos veces.
 */
async function vencidosAEstante(admin: any, traslado: string, quien: string) {
  if (!traslado) return { error: "Falta el traslado." };
  // Una devolución que SALIÓ y quedó sin número (sin recibir): se termina, no
  // se manda otra. Se busca entre los pendientes que salen de vencidos el que
  // lleva estos productos, y tiene que ser uno solo.
  const { data: atascadas, error: eA } = await admin.from("bodega_a_vencidos").select("*")
    .eq("erp_traslado_id", traslado).eq("estado", "devolviendo").is("devuelto_traslado_id", null);
  if (eA) throw eA;
  if (atascadas?.length) return await terminarDevolucion(admin, atascadas, quien);
  const { data: filas, error: eT } = await admin.from("bodega_a_vencidos")
    .update({ estado: "devolviendo", updated_at: new Date().toISOString() })
    .eq("erp_traslado_id", traslado).eq("estado", "en_vencidos").select("*");
  if (eT) throw eT;
  if (!filas?.length) return { error: "Ese paso a vencidos no está comprobado en vencidos (o ya se devolvió)." };
  const ids = filas.map((f: any) => f.id);
  const cerrar = async (cambios: Record<string, unknown>) => {
    const { error } = await admin.from("bodega_a_vencidos").update({ ...cambios, updated_at: new Date().toISOString() }).in("id", ids);
    if (error) throw error;
  };
  const estante = await ubicacionDeBodega(admin, false);
  const vencidosUbic = await ubicacionDeBodega(admin, true);
  if (!estante || !vencidosUbic) { await cerrar({ estado: "en_vencidos" }); return { error: "No se conoce el estante o el área de vencidos." }; }

  const cookie = await sesionEn(ERP_BODEGA, login);
  const partes: string[] = [];
  let total = 0;
  const esperado = new Map<number, number>();
  for (const r of filas) {
    const f = await traerFila(cookie, r.erp_product_id, vencidosUbic);
    const pres = f.encontrado ? await resolverPresentacion(cookie, f, r.presentacion, Number(r.factor), { porFactor: true }) : null;
    let idLote = "0";
    let vence = r.vence ?? f.vence ?? "";
    if (pres && f.regulado) {
      const lote = f.lotes.find((z) => z.numero === r.lote);
      if (!lote || lote.stock < Number(r.unidades) - 1e-6) { await cerrar({ estado: "en_vencidos" }); return { error: `${r.descripcion}: ya no está completo en vencidos.` }; }
      idLote = lote.id; vence = lote.vence || vence;
    } else if (!pres || f.existencia < Number(r.unidades) - 1e-6) {
      await cerrar({ estado: "en_vencidos" }); return { error: `${r.descripcion}: ya no está completo en vencidos.` };
    }
    partes.push([r.erp_product_id, pres.costo, pres.precio, Number(r.cantidad), pres.unidad, vence, pres.id, idLote].join("|"));
    total += Number(pres.costo) * Number(r.cantidad);
    esperado.set(r.erp_product_id, (esperado.get(r.erp_product_id) ?? 0) + Number(r.unidades));
  }
  let mov;
  try {
    // El ayudante lleva los nombres del camino de ida; acá van al revés.
    mov = await moverAlAreaDeVencidos(cookie, {
      partes, total, esperado, estante: vencidosUbic, vencidosUbic: estante,
      concepto: armarConcepto(`PORTAL DEVUELVE DE VENCIDOS AL ESTANTE (TRASLADO ${traslado})`).concepto,
      conceptoRecibir: (idT) => `PORTAL DEVUELVE AL ESTANTE (TRASLADO ${idT})`,
    });
  } catch (e: any) {
    await cerrar({ nota: `La devolución se cortó a medio camino: ${e?.message ?? e}` });
    return { error: "La devolución se cortó a medio camino. Quedó anotado; no la vuelvas a mandar." };
  }
  if (!mov.ok) {
    if (!mov.salio) { await cerrar({ estado: "en_vencidos", nota: mov.nota }); return { error: mov.error }; }
    await cerrar({ devuelto_traslado_id: mov.traslado, nota: `Devolución: ${mov.nota.replaceAll("en vencidos", "en el estante")}` });
    return { error: "La devolución salió pero no se comprobó en el estante. No la vuelvas a mandar.", traslado: mov.traslado };
  }
  await cerrar({ estado: "devuelto", devuelto_at: new Date().toISOString(), devuelto_por: quien, devuelto_traslado_id: mov.traslado, nota: null });
  return { ok: true, traslado: mov.traslado, renglones: ids.length };
}

/**
 * Las notas de crédito de DESCUENTO de una factura (Vijosa, 2026-11-25): el
 * laboratorio manda las regalías en una nota aparte, el mismo día. Es de esta
 * factura si la nota lo dice (`documento_relacionado_id`); si no dice de cuál,
 * se la asigna al CCF del mismo proveedor y día que llegó más cerca en el
 * tiempo, dentro de 15 minutos — el 24-nov llegaron dos CCF y dos notas:
 * 528.42 a los 68 s del primero y 7.53 a los 3 min del segundo.
 * Una nota por el total no es descuento (es la anulación, «¿Anulada?»), y una
 * ya aplicada a otra compra cargada no se vuelve a usar.
 */
const VENTANA_NOTA_MS = 15 * 60 * 1000;
async function notasDeDescuento(
  admin: any, d: { id: number; emisor_nit: string; fecha_emision: string; received_at?: string | null }, totalCcf: number | null,
): Promise<{ id: number; numero_control: string | null; monto_total: number; resumen: any; como: "relacionada" | "cercana" }[]> {
  const { data: notas, error } = await admin.from("purchase_dte_documents")
    .select("id, numero_control, monto_total, json_path, items_text, documento_relacionado_id, received_at, invalidado")
    // Un proveedor manda unas pocas notas por día: 50 es un tope deliberado.
    .eq("tipo_dte", "05").eq("emisor_nit", d.emisor_nit).eq("fecha_emision", d.fecha_emision).limit(50);
  if (error) throw error;
  const esDescuento = (n: any) => /descuento|bonifica/i.test(String(n.items_text ?? ""))
    && !(totalCcf != null && Number(n.monto_total) >= totalCcf - 0.05);
  const cand = (notas ?? []).filter((n: any) => !n.invalidado && esDescuento(n)
    && (n.documento_relacionado_id === d.id || n.documento_relacionado_id == null));
  if (!cand.length) return [];
  // Las que no dicen de cuál: al CCF del día que llegó más cerca.
  const sueltas = cand.filter((n: any) => n.documento_relacionado_id == null);
  const mias = new Set<number>(cand.filter((n: any) => n.documento_relacionado_id === d.id).map((n: any) => n.id));
  if (sueltas.length) {
    const { data: ccfsTodas, error: eC } = await admin.from("purchase_dte_documents").select("id, received_at, invalidado")
      .eq("tipo_dte", "03").eq("emisor_nit", d.emisor_nit).eq("fecha_emision", d.fecha_emision).limit(200);
    if (eC) throw eC;
    // Un CCF invalidado no se carga: si el proveedor lo reemplazó, la nota es del nuevo.
    const ccfs = (ccfsTodas ?? []).filter((c: any) => !c.invalidado);
    for (const n of sueltas) {
      const t = Date.parse(n.received_at);
      let mejor: { id: number; dt: number } | null = null;
      for (const c of ccfs) {
        const dt = Math.abs(Date.parse(c.received_at) - t);
        if (Number.isFinite(dt) && (!mejor || dt < mejor.dt)) mejor = { id: c.id, dt };
      }
      if (mejor && mejor.id === d.id && mejor.dt <= VENTANA_NOTA_MS) mias.add(n.id);
    }
  }
  // Ya aplicada a otra compra que se mandó: no se usa dos veces.
  if (mias.size) {
    // Sólo la parte de la revisión que importa, y sólo lo cargado desde la
    // fecha de la factura: una nota no se aplica a una compra anterior.
    const { data: usadas, error: eU } = await admin.from("compra_carga").select("document_id, nota:revision->nota_descuento")
      .in("estado", ["enviando", "verificada", "sin_verificar"]).gte("created_at", d.fecha_emision)
      .contains("revision", { nota_descuento: { aplicada: true } });
    if (eU) throw eU;
    for (const u of usadas ?? []) {
      if (u.document_id === d.id || !(u as any).nota?.aplicada) continue;
      for (const x of ((u as any).nota?.notas ?? [])) mias.delete(Number(x?.document_id));
    }
  }
  const out = [];
  for (const n of cand.filter((x: any) => mias.has(x.id))) {
    const path = pathDeStorage(n.json_path);
    if (!path) continue;
    const { data: blob, error: eB } = await admin.storage.from("purchase-dte").download(path);
    if (eB || !blob) throw new Error(`No se pudo leer la nota de crédito: ${eB?.message}`);
    const resumen = desenvolver(JSON.parse(await blob.text()))?.resumen ?? null;
    if (!resumen) continue;
    out.push({ id: n.id, numero_control: n.numero_control ?? null, monto_total: Number(n.monto_total), resumen,
      como: (n.documento_relacionado_id === d.id ? "relacionada" : "cercana") as "relacionada" | "cercana" });
  }
  return out;
}

const NOTA_CREDITO = `${BASE}/nota_credito_compras.php`;

/**
 * Registra una nota de crédito de compra en el libro de compras del sistema,
 * como su pantalla «Nota crédito compras»: primero sube el JSON del documento
 * (`process=automatic`), que el propio sistema lee y devuelve campo por campo;
 * después manda `process=insertar` con lo que devolvió. Así los números salen
 * del lector del sistema y no de uno escrito acá.
 *
 * Se reproduce el envío del formulario TAL CUAL, defectos incluidos: su JS arma
 * `&numDocRelacionado` SIN «=» (la clave queda pegada al valor) y
 * `clase_documento_tributario ` con un espacio. Así queda igual que si la
 * cargara una persona.
 *
 * Se comprueba leyendo el libro (CSV) del mes de la nota y buscando su número.
 */
async function registrarNotaEnLibro(admin: any, cookie: string, notaId: number, quien: string) {
  const { data: previa, error: eP } = await admin.from("compra_nota_credito_libro").select("estado").eq("document_id", notaId).maybeSingle();
  if (eP) throw eP;
  if (previa?.estado === "registrada") return { ok: true, ya: true };
  if (previa && previa.estado !== "fallida") return { ok: false, error: "La nota quedó a medio registrar en el libro. Revísala a mano antes de seguir." };

  const { data: n, error: eN } = await admin.from("purchase_dte_documents")
    .select("id, tipo_dte, numero_control, codigo_generacion, fecha_emision, json_path").eq("id", notaId).maybeSingle();
  if (eN) throw eN;
  if (!n || n.tipo_dte !== "05") return { ok: false, error: "Eso no es una nota de crédito." };
  const path = pathDeStorage(n.json_path);
  if (!path) return { ok: false, error: "La nota no tiene su archivo." };
  const { data: blob, error: eB } = await admin.storage.from("purchase-dte").download(path);
  if (eB || !blob) throw new Error(`No se pudo leer el archivo de la nota: ${eB?.message}`);
  const dte = desenvolver(JSON.parse(await blob.text()));

  // ¿Ya está en el libro? (el contador la pudo registrar a mano). Si no se
  // puede mirar, no se manda: un crédito fiscal doble no se nota solo.
  const mes = String(n.fecha_emision).slice(0, 7);
  const fin = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const clave = String(n.codigo_generacion ?? "").replace(/-/g, "").toUpperCase().slice(0, 16);
  const enElLibro = async () => {
    const csv = await pedir(cookie, `${BASE}/libro_compras_iva_csv.php?fechaInicio=${mes}-01&fechaFin=${fin}`, undefined, { timeoutMs: 90_000 });
    return { csv, esta: (num: string) => csv.split(/\r?\n/).some((l) => l.replace(/-/g, "").toUpperCase().includes(num)) };
  };
  if (clave.length >= 16) {
    let previo: Awaited<ReturnType<typeof enElLibro>>;
    try { previo = await enElLibro(); } catch (err) {
      return { ok: false, error: `No se pudo mirar el libro antes de registrar: ${(err as Error)?.message ?? err}` };
    }
    if (previo.esta(clave)) {
      const { error: eY } = await admin.from("compra_nota_credito_libro").upsert({
        document_id: notaId, erp_sucursal_id: ERP_BODEGA, estado: "registrada", registrada_por: quien, error: null, datos: { ya_estaba: true },
      }, { onConflict: "document_id" });
      if (eY) throw eY;
      return { ok: true, ya: true };
    }
  }

  const fila = { document_id: notaId, erp_sucursal_id: ERP_BODEGA, estado: "enviando", registrada_por: quien, error: null, datos: null };
  const { data: tomada, error: eT } = previa
    ? await admin.from("compra_nota_credito_libro").update({ ...fila, updated_at: new Date().toISOString() }).eq("document_id", notaId).eq("estado", "fallida").select("document_id")
    : await admin.from("compra_nota_credito_libro").insert(fila).select("document_id");
  if (eT) {
    if (eT.code === "23505") return { ok: false, error: "Otra persona está registrando esta nota." };
    throw eT;
  }
  if (!tomada?.length) return { ok: false, error: "Otra persona está registrando esta nota." };
  const marcar = (estado: string, extra: Record<string, unknown> = {}) =>
    admin.from("compra_nota_credito_libro").update({ estado, updated_at: new Date().toISOString(), ...extra }).eq("document_id", notaId);

  // 1. El sistema lee el JSON.
  const fd = new FormData();
  fd.set("json_ret", new Blob([JSON.stringify(dte)], { type: "application/json" }), `${n.codigo_generacion ?? notaId}.json`);
  fd.set("process", "automatic");
  fd.set("id_sucursal2", String(ERP_BODEGA));
  let leido: any;
  try {
    const r = await fetch(NOTA_CREDITO, {
      method: "POST", body: fd,
      headers: { Cookie: cookie, "User-Agent": "Mozilla/5.0", "X-Requested-With": "XMLHttpRequest", Referer: NOTA_CREDITO },
      signal: AbortSignal.timeout(60_000),
    });
    const t = await r.text();
    try { leido = JSON.parse(t); } catch { leido = null; }
    if (!leido?.numero_documento) {
      await marcar("fallida", { error: `El sistema no leyó la nota: ${t.slice(0, 1000)}` });
      return { ok: false, error: `El sistema no leyó la nota: ${String(leido?.msg ?? t.slice(0, 200))}` };
    }
  } catch (e) {
    await marcar("fallida", { error: `Sin respuesta al leerla: ${(e as Error)?.message ?? e}` });
    return { ok: false, error: "El sistema no contestó al leer la nota." };
  }
  if (!String(leido.numControl_DocRelacionado ?? "").trim()) {
    await marcar("fallida", { error: "La nota no trae la factura que corrige.", datos: leido });
    return { ok: false, error: "La nota no dice qué factura corrige: el sistema no la acepta así." };
  }

  // 2. Insertar con lo que el sistema leyó, como su formulario.
  const v = (x: unknown) => encodeURIComponent(String(x ?? ""));
  let cuerpo = "process=insertar" + "&fecha=" + v(leido.fecha_retencion);
  cuerpo += "&agente=" + v(leido.agente) + "&numero_doc=" + v(leido.numero_documento);
  cuerpo += "&numero_serie=" + v(leido.serie_documento);
  cuerpo += "&tipo_doc=" + v(leido.tipo_documento) + "&nit=" + v(leido.nit_agente) + "&nrc=" + v(leido.nrc);
  cuerpo += "&numDocRelacionado" + v(leido.numControl_DocRelacionado);
  cuerpo += "&subtotal=" + v(leido.subTotal);
  cuerpo += "&monto_total=" + v(leido.montoTotalOperacion);
  cuerpo += "&total_impuestos=" + v(leido.total_impuestos);
  cuerpo += "&tipo_operacion=1&clasificacion=1&tipo_costo_gasto=5";
  cuerpo += "&clase_documento_tributario%20=4";
  let resp = "";
  try {
    const r = await fetch(NOTA_CREDITO, {
      method: "POST", body: cuerpo,
      headers: { Cookie: cookie, "User-Agent": "Mozilla/5.0", "X-Requested-With": "XMLHttpRequest", Referer: NOTA_CREDITO,
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
      signal: AbortSignal.timeout(60_000),
    });
    resp = await r.text();
  } catch (e) {
    await marcar("sin_verificar", { datos: leido, error: `Sin respuesta al registrar: ${(e as Error)?.message ?? e}` });
    return { ok: false, error: "El sistema no contestó al registrar la nota. Puede haber entrado. Revisa el libro antes de reintentar." };
  }
  let j: any = null;
  try { j = JSON.parse(resp); } catch { /* abajo */ }
  if (j && String(j.typeinfo).toLowerCase() !== "success") {
    await marcar("fallida", { datos: leido, error: String(j.msg ?? resp.slice(0, 500)) });
    return { ok: false, error: `El sistema no aceptó la nota: ${j.msg ?? "sin motivo"}` };
  }

  // 3. Comprobarla en el libro del mes.
  let enLibro = false;
  try {
    const numero = String(leido.numero_documento).replace(/-/g, "").toUpperCase().slice(0, 16);
    enLibro = (await enElLibro()).esta(numero);
  } catch { /* abajo */ }
  await marcar(enLibro ? "registrada" : "sin_verificar", { datos: leido, error: enLibro ? null : `No apareció en el libro de ${mes}: ${resp.slice(0, 300)}` });
  return enLibro ? { ok: true } : { ok: false, error: "Se mandó la nota pero no aparece en el libro. Revísala antes de reintentar." };
}

/**
 * La misma nota, pero en PAPEL (2026-10-30): no hay JSON que el sistema lea,
 * así que se manda lo escrito en `compra_nota_credito_papel` con el MISMO envío
 * del formulario —`process=insertar`, con sus defectos—, como documento
 * impreso (clase 1). Lo que en la nota electrónica sale del lector del sistema
 * acá sale de la ficha del proveedor (NIT, NRC) y de la compra (el número del
 * documento que corrige). Medido el 30-oct con una lectura de prueba: para una
 * nota electrónica el lector no devuelve `tipo_documento`, así que `tipo_doc`
 * viaja vacío en los dos casos.
 *
 * Antes de mandar se mira el libro del mes: si la nota ya está (otra persona la
 * registró a mano), se da por registrada sin mandar nada. Se reconoce por
 * número Y NIT: un número impreso es corto y sólo es único en su proveedor.
 */
async function registrarNotaPapelEnLibro(admin: any, cookie: string, e: any, quien: string) {
  const { data: n, error: eN } = await admin.from("compra_nota_credito_papel").select("*").eq("id", e.nota_papel_id).maybeSingle();
  if (eN) throw eN;
  if (!n) return { ok: false, error: "La nota en papel no existe." };
  if (n.estado === "registrada") return { ok: true, ya: true };
  if (n.estado === "enviando" || n.estado === "sin_verificar") {
    return { ok: false, error: "La nota quedó a medio registrar en el libro. Revísala a mano antes de seguir." };
  }
  const { data: pm, error: eP } = await admin.from("proveedores_maestro").select("nit, nrc, nombre").eq("nit", n.proveedor_nit).maybeSingle();
  if (eP) throw eP;
  if (!pm?.nrc) return { ok: false, error: "Al proveedor le falta el NRC en sus datos. Sin el NRC no entra al libro." };

  // El documento que corrige: el número con que la compra quedó registrada.
  let relacionado = "";
  if (e.erp_compra_id) {
    const { data: rc, error: eRc } = await admin.from("purchase_receipts").select("documento_numero").eq("erp_purchase_id", e.erp_compra_id).maybeSingle();
    if (eRc) throw eRc;
    relacionado = String(rc?.documento_numero ?? "");
  }
  if (!relacionado && e.manual_id) {
    const { data: m, error: eM } = await admin.from("compra_documento_manual").select("numero").eq("id", e.manual_id).maybeSingle();
    if (eM) throw eM;
    relacionado = String(m?.numero ?? "");
  }
  if (!relacionado && e.document_id) {
    const { data: f, error: eF } = await admin.from("purchase_dte_documents").select("codigo_generacion").eq("id", e.document_id).maybeSingle();
    if (eF) throw eF;
    relacionado = String(f?.codigo_generacion ?? "");
  }
  if (!relacionado) return { ok: false, error: "No se sabe qué factura corrige la nota." };

  const marcar = async (estado: string, extra: Record<string, unknown> = {}) => {
    const { error } = await admin.from("compra_nota_credito_papel")
      .update({ estado, registrada_por: quien, updated_at: new Date().toISOString(), ...extra }).eq("id", n.id);
    if (error) console.error("[cargar-compra-erp] nota en papel:", error.message);
  };
  const enElLibro = async () => {
    const mes = String(n.fecha).slice(0, 7);
    const fin = new Date(Date.UTC(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0)).toISOString().slice(0, 10);
    const csv = await pedir(cookie, `${BASE}/libro_compras_iva_csv.php?fechaInicio=${mes}-01&fechaFin=${fin}`, undefined, { timeoutMs: 90_000 });
    // Sin guiones ni ceros a la izquierda: «005342» y «5342» son la misma.
    const limpio = (x: unknown) => String(x ?? "").replace(/-/g, "").toUpperCase().replace(/^0+/, "");
    const num = limpio(n.numero);
    const nit = String(n.proveedor_nit).replace(/\D/g, "");
    return csv.split(/\r?\n/).some((l) => {
      const c = l.split(";");
      return limpio(c[3]) === num && String(c[4] ?? "").replace(/\D/g, "") === nit;
    });
  };

  // ¿Ya estaba? Si no se puede mirar, no se manda.
  let ya: boolean;
  try { ya = await enElLibro(); } catch (err) {
    return { ok: false, error: `No se pudo mirar el libro antes de registrar: ${(err as Error)?.message ?? err}` };
  }
  if (ya) { await marcar("registrada", { error: null, datos: { ya_estaba: true } }); return { ok: true, ya: true }; }

  // Tomar la nota: dos salidas a la vez no la registran dos veces.
  const { data: tomada, error: eT } = await admin.from("compra_nota_credito_papel")
    .update({ estado: "enviando", updated_at: new Date().toISOString() })
    .eq("id", n.id).in("estado", ["pendiente", "fallida"]).select("id");
  if (eT) throw eT;
  if (!tomada?.length) return { ok: false, error: "Otra persona está registrando esta nota." };

  const v = (x: unknown) => encodeURIComponent(String(x ?? ""));
  const datos = {
    fecha: n.fecha, agente: pm.nombre ?? n.proveedor_nombre, numero_doc: n.numero, numero_serie: n.serie,
    nit: pm.nit, nrc: pm.nrc, relacionado, subtotal: Number(n.subtotal).toFixed(2),
    monto_total: Number(n.total).toFixed(2), total_impuestos: Number(n.iva).toFixed(2),
  };
  let cuerpo = "process=insertar" + "&fecha=" + v(datos.fecha);
  cuerpo += "&agente=" + v(datos.agente) + "&numero_doc=" + v(datos.numero_doc);
  cuerpo += "&numero_serie=" + v(datos.numero_serie);
  cuerpo += "&tipo_doc=" + "&nit=" + v(datos.nit) + "&nrc=" + v(datos.nrc);
  cuerpo += "&numDocRelacionado" + v(datos.relacionado);
  cuerpo += "&subtotal=" + v(datos.subtotal);
  cuerpo += "&monto_total=" + v(datos.monto_total);
  cuerpo += "&total_impuestos=" + v(datos.total_impuestos);
  cuerpo += "&tipo_operacion=1&clasificacion=1&tipo_costo_gasto=5";
  cuerpo += "&clase_documento_tributario%20=1";
  let resp = "";
  try {
    const r = await fetch(NOTA_CREDITO, {
      method: "POST", body: cuerpo,
      headers: { Cookie: cookie, "User-Agent": "Mozilla/5.0", "X-Requested-With": "XMLHttpRequest", Referer: NOTA_CREDITO,
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8" },
      signal: AbortSignal.timeout(60_000),
    });
    resp = await r.text();
  } catch (err) {
    await marcar("sin_verificar", { datos, error: `Sin respuesta al registrar: ${(err as Error)?.message ?? err}` });
    return { ok: false, error: "El sistema no contestó al registrar la nota. Puede haber entrado. Revisa el libro antes de reintentar." };
  }
  let j: any = null;
  try { j = JSON.parse(resp); } catch { /* abajo */ }
  if (j && String(j.typeinfo).toLowerCase() !== "success") {
    await marcar("fallida", { datos, error: String(j.msg ?? resp.slice(0, 500)) });
    return { ok: false, error: `El sistema no aceptó la nota: ${j.msg ?? "sin motivo"}` };
  }
  let entro = false;
  try { entro = await enElLibro(); } catch { /* abajo */ }
  await marcar(entro ? "registrada" : "sin_verificar", { datos, error: entro ? null : `No apareció en el libro: ${resp.slice(0, 300)}` });
  return entro ? { ok: true } : { ok: false, error: "Se mandó la nota pero no aparece en el libro. Revísala antes de reintentar." };
}

/**
 * Le da salida a un producto erróneo cuando su nota de crédito ya está:
 * 1. registra la nota en el libro de compras (si no estaba);
 * 2. lo descarga de Bodega de vencidos como DESCARTE (usuario, 2026-10-30),
 *    con un concepto que dice proveedor, nota y compra;
 * 3. lo comprueba leyendo la existencia de vencidos antes y después.
 */
async function darSalidaErroneo(admin: any, id: number, quien: string) {
  if (!Number.isFinite(id)) return { error: "Falta el producto." };
  const { data: tomadas, error: eT } = await admin.from("compra_renglon_erroneo")
    .update({ estado: "saliendo", updated_at: new Date().toISOString() })
    .eq("id", id).eq("estado", "con_nota").or("en_vencidos_at.not.is.null,sale_del_estante.eq.true").select("*");
  if (eT) throw eT;
  const e = tomadas?.[0];
  if (!e) return { error: "Ese producto no está listo para salir (tiene que estar comprobado en vencidos, o marcado para salir del estante, y con su nota de crédito)." };
  // Del estante (2026-12-11): lo que nunca llegó a vencidos, o lo que completa
  // lo que acredita la nota. Mismo descarte y misma comprobación, en el estante.
  const delEstante = !e.en_vencidos_at && e.sale_del_estante === true;
  const anotar = async (estado: string, cambios: Record<string, unknown>) => {
    const { error } = await admin.from("compra_renglon_erroneo").update({ estado, ...cambios, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) console.error("[cargar-compra-erp] anotar la salida", id, estado, error.message);
  };
  // Si no salió del estante, hay que volver a elegirlo: entre tanto alguien lo
  // pudo pasar a vencidos, y reintentar a ciegas lo descontaría dos veces.
  const sinEstante = delEstante ? { sale_del_estante: false } : {};
  const volver = (nota: string) => anotar("con_nota", { nota, ...sinEstante });
  let mandado = false;

  try {
    const cookie = await sesionEn(ERP_BODEGA, login);
    const libro = e.nota_papel_id
      ? await registrarNotaPapelEnLibro(admin, cookie, e, quien)
      : await registrarNotaEnLibro(admin, cookie, Number(e.nota_credito_document_id), quien);
    if (!libro.ok) { await volver(libro.error ?? "No se pudo registrar la nota."); return { error: libro.error }; }

    const vencidos = await ubicacionDeBodega(admin, !delEstante);
    const donde = delEstante ? "el estante" : "vencidos";
    if (!vencidos) { await volver(`No se conoce ${donde === "vencidos" ? "el área de vencidos" : "el estante"}.`); return { error: `No se conoce ${donde === "vencidos" ? "el área de vencidos" : "el estante"}.` }; }
    const antes = await existenciasDeUbicacion(cookie, ERP_BODEGA, vencidos);
    if (!antes) { await volver(`No se pudo leer la existencia de ${donde}.`); return { error: `No se pudo leer la existencia de ${donde}: intenta de nuevo.` }; }
    // Lo que había ANTES, guardado: si la salida se corta, se compara contra esto.
    const stockAntes = antes.get(Number(e.product_id)) ?? 0;
    await anotar("saliendo", { salida: { antes: stockAntes } });
    const { data: nc, error: eNc } = e.nota_papel_id
      ? await admin.from("compra_nota_credito_papel").select("numero_control:numero").eq("id", e.nota_papel_id).maybeSingle()
      : await admin.from("purchase_dte_documents").select("numero_control").eq("id", e.nota_credito_document_id).maybeSingle();
    if (eNc) { await volver(`No se pudo leer la nota: ${eNc.message}`); return { error: "No se pudo leer la nota de crédito: intenta de nuevo." }; }
    const concepto = armarConcepto(
      `DEVOLUCION A ${e.emisor_nombre ?? "PROVEEDOR"} - NOTA DE CREDITO ${nc?.numero_control ?? ""} - COMPRA ${e.erp_compra_id ?? ""} - ${e.descripcion}`,
    ).concepto;
    mandado = true;
    const r = await descartarUnaLinea({
      erpSucursal: ERP_BODEGA, erpUbicacion: vencidos, concepto, iden: "DESCARTE",
      linea: { erp_product_id: Number(e.product_id), presentacion_tipo: "", factor: 1, cantidad: Number(e.unidades), descripcion: e.descripcion, lote: e.numero_lote ?? null },
    });
    if (!r.ok) {
      if (r.codigo === "INCIERTO") {
        const c = await comprobarSalida(admin, cookie, e, vencidos, stockAntes);
        return c.salio ? { ok: true, comprobado: true } : { error: "No se sabe si salió: NO le des salida de nuevo; toca «Comprobar» en un momento." };
      }
      await anotar("con_nota", { nota: r.error, salida: null, ...sinEstante }); return { error: r.error };
    }
    const despues = await existenciasDeUbicacion(cookie, ERP_BODEGA, vencidos);
    const bajo = despues ? stockAntes - (despues.get(Number(e.product_id)) ?? 0) : null;
    const comprobado = bajo != null && bajo >= Number(e.unidades) - 1e-6;
    const { error: eU } = await admin.from("compra_renglon_erroneo").update({
      estado: "salio", salida: { ...r.aplicado, antes: stockAntes, comprobado, bajo },
      nota: comprobado ? null : `Se descargó, pero la existencia de ${donde} no bajó lo esperado. Revísalo.`,
      updated_at: new Date().toISOString(),
    }).eq("id", id);
    if (eU) throw eU;
    return { ok: true, comprobado };
  } catch (err) {
    // Un descarte mandado y sin respuesta puede haber entrado: no vuelve a
    // «con nota» (eso invitaría a descargarlo dos veces).
    if (mandado) await anotar("sin_verificar", { nota: `Se cortó al descargarlo: ${(err as Error)?.message ?? err}. Comprobar antes de seguir.` });
    else await volver(`Falló: ${(err as Error)?.message ?? err}`);
    throw err;
  }
}

/**
 * ¿Salió de vencidos? Compara la existencia de ahora con la que se guardó
 * ANTES de mandar el descarte. Bajó lo que salía → «salió»; no bajó nada →
 * vuelve a «con nota»; otra cosa → sigue por comprobar. Sólo lectura.
 */
async function comprobarSalida(admin: any, cookie: string, e: any, vencidos: number, antes: number) {
  const ahora = await existenciasDeUbicacion(cookie, ERP_BODEGA, vencidos);
  const bajo = ahora ? antes - (ahora.get(Number(e.product_id)) ?? 0) : null;
  const t = new Date().toISOString();
  const salio = bajo != null && bajo >= Number(e.unidades) - 1e-6;
  const nada = bajo != null && Math.abs(bajo) < 1e-6;
  const cambios = salio ? { estado: "salio", nota: null, salida: { ...(e.salida ?? {}), antes, bajo, comprobado: true } }
    : nada ? { estado: "con_nota", nota: "No había salido: se puede dar salida de nuevo.", sale_del_estante: false }
    : { estado: "sin_verificar", nota: bajo == null ? "No se pudo leer la existencia para comprobar." : `La existencia bajó ${bajo} y salían ${Number(e.unidades)}. Revísalo.` };
  const { error } = await admin.from("compra_renglon_erroneo").update({ ...cambios, updated_at: t }).eq("id", e.id);
  if (error) throw error;
  return { salio, estado: cambios.estado };
}

/** «Comprobar» de un erróneo que quedó sin verificar (la salida se cortó). */
async function comprobarErroneo(admin: any, id: number) {
  const { data: e, error: eE } = await admin.from("compra_renglon_erroneo").select("*").eq("id", id).maybeSingle();
  if (eE) throw eE;
  if (!e) return { error: "Ese producto no existe." };
  if (e.estado !== "sin_verificar") return { error: "Ese producto no está por comprobar." };
  const antes = Number(e.salida?.antes);
  if (!Number.isFinite(antes)) return { error: "No quedó la existencia de antes. Revísalo." };
  const vencidos = await ubicacionDeBodega(admin, !(!e.en_vencidos_at && e.sale_del_estante === true));
  if (!vencidos) return { error: "No se conoce la ubicación de donde salió." };
  const cookie = await sesionEn(ERP_BODEGA, login);
  return await comprobarSalida(admin, cookie, e, vencidos, antes);
}

/**
 * «No era error» (2026-11-09): Bodega marcó un renglón como error del
 * proveedor y el producto sí era el correcto (ATROLIP, compra 6534). La
 * compra entró bien; lo único equivocado es el traslado a vencidos. Se
 * devuelven sus unidades de vencidos al estante, con el mismo mecanismo que
 * `vencidosAEstante`, y el renglón queda `deshecho` (sale de la lista).
 *
 * Sólo desde `en_vencidos` comprobado: con nota adjunta ya hay un crédito del
 * proveedor de por medio, y `por_mover` todavía no llegó a vencidos. La fila
 * se «toma» (`deshaciendo`) antes de mandar: dos clics no devuelven dos veces.
 */
async function deshacerErroneo(admin: any, id: number, quien: string) {
  if (!Number.isFinite(id)) return { error: "Falta el producto." };
  const { data: tomadas, error: eT } = await admin.from("compra_renglon_erroneo")
    .update({ estado: "deshaciendo", updated_at: new Date().toISOString() })
    .eq("id", id).eq("estado", "en_vencidos").not("en_vencidos_at", "is", null).select("*");
  if (eT) throw eT;
  const e = tomadas?.[0];
  if (!e) return { error: "Sólo se puede deshacer un producto que ya está en vencidos y sin nota de crédito." };
  const anotar = async (cambios: Record<string, unknown>) => {
    const { error } = await admin.from("compra_renglon_erroneo").update({ ...cambios, updated_at: new Date().toISOString() }).eq("id", id);
    if (error) throw error;
  };
  const volver = async (error: string) => { await anotar({ estado: "en_vencidos", nota: error }); return { error }; };

  const estante = await ubicacionDeBodega(admin, false);
  const vencidosUbic = await ubicacionDeBodega(admin, true);
  if (!estante || !vencidosUbic) return await volver("No se conoce el estante o el área de vencidos.");
  const unidades = Number(e.unidades);
  if (!(unidades > 0)) return await volver("El producto no tiene unidades.");

  let mov;
  try {
    const cookie = await sesionEn(ERP_BODEGA, login);
    const f = await traerFila(cookie, Number(e.product_id), vencidosUbic);
    if (!f.encontrado) return await volver("El producto ya no está en vencidos.");
    // Las unidades del renglón son sueltas: se mueven en una presentación de 1.
    const pres = await resolverPresentacion(cookie, f, "UNIDAD", 1, { porFactor: true });
    if (!pres) return await volver("En vencidos no hay una presentación por unidad para devolverlo.");
    let idLote = "0";
    let vence = f.vence ?? "";
    if (f.regulado) {
      const lote = f.lotes.find((z) => z.numero === String(e.numero_lote ?? ""));
      if (!lote || lote.stock < unidades - 1e-6) return await volver(`El lote ${e.numero_lote ?? "(sin lote)"} ya no está completo en vencidos.`);
      idLote = lote.id; vence = lote.vence || vence;
    } else if (f.existencia < unidades - 1e-6) {
      return await volver(`En vencidos quedan ${f.existencia} unidades.`);
    }
    mov = await moverAlAreaDeVencidos(cookie, {
      partes: [[e.product_id, pres.costo, pres.precio, unidades, pres.unidad, vence, pres.id, idLote].join("|")],
      total: Number(pres.costo) * unidades,
      esperado: new Map([[Number(e.product_id), unidades]]),
      // El ayudante lleva los nombres del camino de ida; acá van al revés.
      estante: vencidosUbic, vencidosUbic: estante,
      concepto: armarConcepto(`PORTAL NO ERA ERROR DEL PROVEEDOR COMPRA ${e.erp_compra_id ?? ""} AL ESTANTE (TRASLADO ${e.erp_traslado_id ?? ""})`).concepto,
      conceptoRecibir: (idT) => `PORTAL DEVUELVE AL ESTANTE (TRASLADO ${idT})`,
    });
  } catch (err) {
    await anotar({ nota: `Se cortó al devolverlo al estante: ${(err as Error)?.message ?? err}. Revisarlo antes de seguir.` });
    return { error: "Se cortó a medio camino. Quedó anotado; no lo vuelvas a mandar." };
  }
  if (!mov.ok) {
    if (!mov.salio) return await volver(mov.error);
    await anotar({ deshecho_traslado_id: mov.traslado, nota: mov.nota.replaceAll("en vencidos", "en el estante") });
    return { error: "Salió de vencidos pero no se comprobó en el estante. No lo vuelvas a mandar.", traslado: mov.traslado };
  }
  await anotar({ estado: "deshecho", deshecho_traslado_id: mov.traslado, deshecho_at: new Date().toISOString(), deshecho_por: quien, nota: null });
  return { ok: true, traslado: mov.traslado };
}

/**
 * Un erróneo cuyo traslado a vencidos se recibió A MANO: se pregunta al
 * sistema si ese traslado ya entró y, si sí, queda comprobado en vencidos.
 */
async function erroneoYaEnVencidos(admin: any, id: number) {
  const { data: e, error: eE } = await admin.from("compra_renglon_erroneo").select("id, erp_traslado_id, en_vencidos_at, estado").eq("id", id).maybeSingle();
  if (eE) throw eE;
  if (!e) return { error: "Ese producto no existe." };
  if (e.en_vencidos_at) return { ok: true, ya: true };
  if (!e.erp_traslado_id) return { error: "No se sabe con qué traslado salió a vencidos: hay que pasarlo de nuevo." };
  const cookie = await sesionEn(ERP_BODEGA, login);
  const estado = await estadoDeRecepcion(cookie, String(e.erp_traslado_id));
  if (estado === "desconocido") return { error: "No se pudo consultar el sistema: intenta en un momento." };
  if (estado !== "recibido") return { error: `El traslado ${e.erp_traslado_id} todavía no se recibió en vencidos.` };
  const t = new Date().toISOString();
  const { error: eU } = await admin.from("compra_renglon_erroneo")
    .update({ en_vencidos_at: t, nota: null, estado: e.estado === "por_mover" ? "en_vencidos" : e.estado, updated_at: t }).eq("id", id);
  if (eU) throw eU;
  return { ok: true };
}

/**
 * Faltante con nota de crédito (2026-11-04). «Llegaron menos» deja la factura
 * entrar COMPLETA, así que Bodega quedó con unidades que nunca llegaron. Cuando
 * el proveedor manda la nota por lo que faltó, se hace lo mismo que con un
 * erróneo —MISMO registro en el libro—, pero lo que se descarga sale del
 * ESTANTE de Bodega: ahí entró y de ahí nunca salió (a las salas no se manda
 * lo que no llegó: lo frena la carga).
 *
 * Antes de mandar nada se mira que el estante tenga al menos lo que falta: si
 * ya no lo tiene, alguien lo ajustó a mano y descargarlo otra vez dejaría la
 * existencia corta.
 */
async function faltanteDeBodega(admin: any, id: number) {
  const { data: f, error: eF } = await admin.from("compra_por_llegar").select("*").eq("id", id).maybeSingle();
  if (eF) throw eF;
  if (!f) return null;
  const { data: g, error: eG } = await admin.from("compra_registro")
    .select("erp_product_id, producto, descripcion_proveedor, lote, vence, erp_compra_id, document_id, manual_id, proveedor_nombre, numero_documento")
    .eq("id", f.registro_id).maybeSingle();
  if (eG) throw eG;
  return g ? { f, g } : null;
}

async function anotarFaltante(admin: any, id: number, estado: string, cambios: Record<string, unknown>, quien: string | null, nota: string | null) {
  const t = new Date().toISOString();
  const { error } = await admin.from("compra_por_llegar").update({ estado, ...cambios, updated_at: t, cambiado_at: t, ...(quien ? { cambiado_por: quien } : {}) }).eq("id", id);
  if (error) { console.error("[cargar-compra-erp] anotar el faltante", id, estado, error.message); return; }
  const { error: eL } = await admin.from("compra_por_llegar_log").insert({ por_llegar_id: id, estado, nota, por: quien });
  if (eL) console.error("[cargar-compra-erp] historial del faltante", id, eL.message);
}

async function darSalidaFaltante(admin: any, id: number, quien: string) {
  if (!Number.isFinite(id)) return { error: "Falta el faltante." };
  const { data: tomadas, error: eT } = await admin.from("compra_por_llegar")
    .update({ estado: "saliendo", updated_at: new Date().toISOString() })
    .eq("id", id).eq("estado", "con_nota").select("id");
  if (eT) throw eT;
  if (!tomadas?.length) return { error: "Ese faltante no está listo para salir (tiene que tener su nota de crédito adjunta)." };
  const x = await faltanteDeBodega(admin, id);
  if (!x) return { error: "No se encontró el producto en la compra." };
  const { f, g } = x;
  const faltan = Number(f.faltan);
  const volver = (nota: string) => anotarFaltante(admin, id, "con_nota", { nota }, null, nota);
  let mandado = false;
  try {
    const cookie = await sesionEn(ERP_BODEGA, login);
    const libro = f.nota_papel_id
      ? await registrarNotaPapelEnLibro(admin, cookie,
          { nota_papel_id: f.nota_papel_id, erp_compra_id: g.erp_compra_id, manual_id: g.manual_id, document_id: g.document_id }, quien)
      : await registrarNotaEnLibro(admin, cookie, Number(f.nota_credito_document_id), quien);
    if (!libro.ok) { await volver(libro.error ?? "No se pudo registrar la nota."); return { error: libro.error }; }

    const estante = await ubicacionDeBodega(admin, false);
    if (!estante) { await volver("No se conoce el estante de Bodega."); return { error: "No se conoce el estante de Bodega." }; }
    const antes = await existenciasDeUbicacion(cookie, ERP_BODEGA, estante);
    if (!antes) { await volver("No se pudo leer la existencia de Bodega."); return { error: "No se pudo leer la existencia de Bodega: intenta de nuevo." }; }
    const stockAntes = antes.get(Number(g.erp_product_id)) ?? 0;
    if (stockAntes < faltan - 1e-6) {
      const nota = `En Bodega hay ${stockAntes} y salen ${faltan}: alguien ya lo ajustó. La nota quedó en el libro; revisa la existencia antes de seguir.`;
      await volver(nota); return { error: nota };
    }
    await anotarFaltante(admin, id, "saliendo", { salida: { antes: stockAntes } }, null, null);
    const { data: nc, error: eNc } = f.nota_papel_id
      ? await admin.from("compra_nota_credito_papel").select("numero_control:numero").eq("id", f.nota_papel_id).maybeSingle()
      : await admin.from("purchase_dte_documents").select("numero_control").eq("id", f.nota_credito_document_id).maybeSingle();
    if (eNc) { await volver(`No se pudo leer la nota: ${eNc.message}`); return { error: "No se pudo leer la nota de crédito: intenta de nuevo." }; }
    const descripcion = String(g.producto ?? g.descripcion_proveedor ?? "");
    const concepto = armarConcepto(
      `FALTANTE DE ${g.proveedor_nombre ?? "PROVEEDOR"} - NOTA DE CREDITO ${nc?.numero_control ?? ""} - COMPRA ${g.erp_compra_id ?? ""} - ${descripcion}`,
    ).concepto;
    mandado = true;
    const r = await descartarUnaLinea({
      erpSucursal: ERP_BODEGA, erpUbicacion: estante, concepto, iden: "DESCARTE",
      linea: { erp_product_id: Number(g.erp_product_id), presentacion_tipo: "", factor: 1, cantidad: faltan, descripcion, lote: g.lote ?? null },
    });
    if (!r.ok) {
      if (r.codigo === "INCIERTO") {
        const c = await comprobarSalidaDeFaltante(admin, cookie, id, Number(g.erp_product_id), faltan, estante, stockAntes, quien);
        return c.salio ? { ok: true, comprobado: true } : { error: "No se sabe si salió: NO le des salida de nuevo; toca «Comprobar» en un momento." };
      }
      await anotarFaltante(admin, id, "con_nota", { nota: r.error, salida: null }, null, r.error ?? null);
      return { error: r.error };
    }
    const despues = await existenciasDeUbicacion(cookie, ERP_BODEGA, estante);
    const bajo = despues ? stockAntes - (despues.get(Number(g.erp_product_id)) ?? 0) : null;
    const comprobado = bajo != null && bajo >= faltan - 1e-6;
    await anotarFaltante(admin, id, "nota_credito", {
      salida: { ...r.aplicado, antes: stockAntes, comprobado, bajo },
      nota: comprobado ? null : "Se descargó, pero la existencia de Bodega no bajó lo esperado. Revísalo.",
    }, quien, `salió de Bodega (${faltan})`);
    return { ok: true, comprobado };
  } catch (err) {
    if (mandado) await anotarFaltante(admin, id, "sin_verificar", { nota: `Se cortó al descargarlo: ${(err as Error)?.message ?? err}. Comprobar antes de seguir.` }, null, "se cortó al descargar");
    else await volver(`Falló: ${(err as Error)?.message ?? err}`);
    throw err;
  }
}

/** ¿Salió del estante? La misma regla que `comprobarSalida` de los erróneos. Sólo lectura. */
async function comprobarSalidaDeFaltante(admin: any, cookie: string, id: number, producto: number, faltan: number,
  estante: number, antes: number, quien: string | null) {
  const ahora = await existenciasDeUbicacion(cookie, ERP_BODEGA, estante);
  const bajo = ahora ? antes - (ahora.get(producto) ?? 0) : null;
  const salio = bajo != null && bajo >= faltan - 1e-6;
  const nada = bajo != null && Math.abs(bajo) < 1e-6;
  if (salio) await anotarFaltante(admin, id, "nota_credito", { nota: null, salida: { antes, bajo, comprobado: true } }, quien, `salió de Bodega (${faltan}), comprobado`);
  else if (nada) await anotarFaltante(admin, id, "con_nota", { nota: "No había salido: se puede dar salida de nuevo." }, null, "no había salido");
  else await anotarFaltante(admin, id, "sin_verificar", {
    nota: bajo == null ? "No se pudo leer Bodega para comprobar." : `Bodega bajó ${bajo} y salían ${faltan}. Revísalo.`,
  }, null, null);
  return { salio };
}

async function comprobarFaltante(admin: any, id: number, quien: string) {
  const x = await faltanteDeBodega(admin, id);
  if (!x) return { error: "Ese faltante no existe." };
  if (x.f.estado !== "sin_verificar") return { error: "Ese faltante no está por comprobar." };
  const antes = Number(x.f.salida?.antes);
  if (!Number.isFinite(antes)) return { error: "No quedó la existencia de antes. Revísalo." };
  const estante = await ubicacionDeBodega(admin, false);
  if (!estante) return { error: "No se conoce el estante de Bodega." };
  const cookie = await sesionEn(ERP_BODEGA, login);
  return await comprobarSalidaDeFaltante(admin, cookie, id, Number(x.g.erp_product_id), Number(x.f.faltan), estante, antes, quien);
}

/**
 * Con qué vencimiento entra lo que todavía no llega: el más próximo que ese
 * producto ya tiene en Bodega (así no abre una fecha nueva y al recibirlo se
 * puede corregir), o el de su última compra, o un año. Nunca uno por vencer.
 */
async function venceProvisional(admin: any, producto: number): Promise<string> {
  const desde = new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10);
  const { data: inv, error: eI } = await admin.from("inventory").select("fecha_vencimiento")
    .eq("erp_sucursal_id", ERP_BODEGA).eq("erp_product_id", producto).eq("is_vencidos", false)
    .gt("cantidad", 0).gte("fecha_vencimiento", desde).order("fecha_vencimiento").limit(1);
  if (eI) throw eI;
  if (inv?.[0]) return String(inv[0].fecha_vencimiento);
  const { data: reg, error: eR } = await admin.from("compra_registro").select("vence")
    .eq("erp_product_id", producto).gte("vence", desde).order("cargado_at", { ascending: false }).limit(1);
  if (eR) throw eR;
  return String(reg?.[0]?.vence ?? new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10));
}

/**
 * Llegó (todo o una parte de) lo que estaba «por llegar» (2026-12-03). Las
 * unidades ya están en Bodega desde la carga, con un vencimiento automático:
 * acá se cambia por el de la caja. Primero se anota lo recibido —así un segundo
 * toque no lo repite— y después se corrige la fecha; si no se puede, queda la
 * nota para hacerlo a mano.
 */
async function recibirPorLlegar(admin: any, id: number, recibidos: unknown, quien: { id: string; name?: string }) {
  const x = Number.isFinite(id) ? await faltanteDeBodega(admin, id) : null;
  if (!x) return { error: "Ese pendiente no existe." };
  const { f, g } = x;
  if (!["por_llegar", "reclamar"].includes(f.estado)) return { error: "Ese pendiente ya no está por llegar." };
  const { data: prod, error: eP } = await admin.from("products").select("perecedero, regulado").eq("id", g.erp_product_id).maybeSingle();
  if (eP) throw eP;
  // El de un producto con lote viene con su lote en la factura: acá no se cambia.
  const pideVence = prod?.perecedero === true && prod?.regulado === false;
  const filas: { unidades: number; vence: string | null }[] = [];
  for (const r of Array.isArray(recibidos) ? recibidos.slice(0, 6) : []) {
    const u = Number(r?.unidades);
    if (!Number.isInteger(u) || u <= 0) return { error: "Las unidades tienen que ser un número entero." };
    if (!pideVence) { filas.push({ unidades: u, vence: null }); continue; }
    const v = validarVenceEscrito(`${String(r?.vence ?? "").slice(0, 7)}-01`);
    if (!v.ok) return { error: v.error };
    const igual = filas.find((z) => z.vence === v.vence);
    if (igual) igual.unidades += u; else filas.push({ unidades: u, vence: v.vence });
  }
  const faltan = Number(f.faltan), llegan = filas.reduce((a, r) => a + r.unidades, 0);
  if (llegan <= 0) return { error: "Escribe cuántas llegaron." };
  if (llegan > faltan) return { error: `Faltaban ${faltan} y escribiste ${llegan}.` };

  const provisional = g.vence ? String(g.vence).slice(0, 10) : null;
  // De la fecha más lejana a la más próxima: el sistema descuenta primero la más próxima.
  const cambios = filas.filter((r) => r.vence && r.vence !== provisional).sort((a, b) => b.vence!.localeCompare(a.vence!));
  const estante = cambios.length ? await ubicacionDeBodega(admin, false) : null;
  if (cambios.length) {
    if (!estante) return { error: "No se conoce el estante de Bodega." };
    const enPausa = await bodegaEnPausa(admin, [ERP_BODEGA]);
    if (enPausa) return { error: enPausa };
    const { data: conteo, error: eC } = await admin.rpc("sucursal_en_conteo", { p_branch_id: BODEGA_BRANCH_ID });
    if (eC) throw eC;
    if (conteo?.en_conteo || (Array.isArray(conteo?.productos) && conteo.productos.map(Number).includes(Number(g.erp_product_id)))) {
      return { error: "Ese producto se está contando en Bodega: recíbelo cuando se cierre el conteo." };
    }
  }

  const t = new Date().toISOString(), quedan = faltan - llegan;
  const estado = quedan > 0 ? f.estado : "llego";
  const { data: tomada, error: eT } = await admin.from("compra_por_llegar").update({
    estado, faltan: quedan > 0 ? quedan : faltan, cambiado_por: quien.id, cambiado_at: t, updated_at: t,
    recibido: [...(Array.isArray(f.recibido) ? f.recibido : []),
      ...filas.map((r) => ({ ...r, cambio: cambios.includes(r), por: quien.id, at: t }))],
    nota: cambios.length ? "Falta confirmar el cambio de vencimiento en Bodega." : null,
  }).eq("id", id).eq("estado", f.estado).eq("faltan", f.faltan).select("id");
  if (eT) throw eT;
  if (!tomada?.length) return { error: "Otra persona lo acaba de cambiar. Vuelve a abrirlo." };

  const fallas: string[] = [];
  for (const c of cambios) {
    try {
      const r = await corregirVenceSinLote({
        cookie: await sesionEn(ERP_BODEGA, login), erpSucursal: ERP_BODEGA, erpUbicacion: estante!,
        erpProductId: Number(g.erp_product_id), descripcion: String(g.producto ?? ""),
        venceViejo: provisional, unidades: c.unidades, venceNuevo: c.vence!,
        referencia: `LLEGO PENDIENTE COMPRA ${g.erp_compra_id ?? ""} - ${quien.name ?? ""}`,
      });
      if (!r.ok) {
        if (r.descuadre) console.error(`[cargar-compra-erp] DESCUADRE por llegar ${id}: ${r.descuadre}`);
        fallas.push(`${c.unidades} unidades con vencimiento ${c.vence!.slice(5, 7)}/${c.vence!.slice(0, 4)}: ${r.error}${r.descuadre ? ` ${r.descuadre}` : ""}`);
      }
    } catch (e) {
      fallas.push(`${c.unidades} unidades: se cortó al cambiar el vencimiento (${(e as Error)?.message ?? e}). Revisa la existencia.`);
    }
  }
  const nota = fallas.length ? `El vencimiento no se cambió en Bodega. ${fallas.join(" ")}` : null;
  if (cambios.length) {
    const { error } = await admin.from("compra_por_llegar").update({ nota }).eq("id", id);
    if (error) console.error("[cargar-compra-erp] nota del pendiente", id, error.message);
  }
  const { error: eL } = await admin.from("compra_por_llegar_log").insert({ por_llegar_id: id, estado, por: quien.id,
    nota: `llegaron ${llegan} de ${faltan}${nota ? `. ${nota}` : ""}` });
  if (eL) console.error("[cargar-compra-erp] historial del pendiente", id, eL.message);
  return { ok: true, quedan, aviso: nota };
}

async function productoNuevo(admin: any, body: any, creaQuien: string | null = null) {
  const problemas: string[] = [];
  const nombre = String(body?.nombre ?? "").replace(/\s+/g, " ").trim().toUpperCase();
  // Varios códigos de barras (2026-12-19): `barcodes`, el primero es el
  // principal. `barcode` sigue valiendo para quien manda uno solo.
  const barcodes = [...new Set((Array.isArray(body?.barcodes) ? body.barcodes : [body?.barcode])
    .map((c: unknown) => String(c ?? "").trim()).filter(Boolean))] as string[];
  const barcode = barcodes[0] ?? "";
  const modeloId = Number(body?.modelo_id) || null;
  const costo = Number(body?.costo);
  // Los 7 precios y los 7 % que escribe la persona (opcionales): mandan sobre
  // los del modelo. El Regular es el primero de `precios`.
  const preciosPedidos: number[] | null = Array.isArray(body?.precios) ? body.precios : null;
  const descuentosPedidos: number[] | null = Array.isArray(body?.descuentos) ? body.descuentos : null;
  const precioPedido = preciosPedidos ? Number(preciosPedidos[0]) : Number(body?.precio);

  const cookie = await sesionEn(ERP_BODEGA, login);
  const form = await pedir(cookie, `${BASE}/agregar_producto.php`, undefined, { extra: { Referer: `${BASE}/admin_producto.php` } });
  const catalogos = {
    proveedores: opcionesDe(form, "proveedor"),
    categorias: opcionesDe(form, "id_categoria"),
    laboratorios: opcionesDe(form, "id_laboratorio"),
  };
  if (!catalogos.categorias.length) return { error: "No se pudo leer el formulario de productos del sistema." };

  // Lo que se sugiere: el parecido, y el proveedor de la factura.
  let m: any = null, html = "";
  if (modeloId) {
    html = await pedir(cookie, `${BASE}/editar_producto.php?id_producto=${modeloId}`, undefined, { extra: { Referer: `${BASE}/admin_producto.php` } });
    m = leerModelo(modeloId, html);
    if (!m.nombre) m = null;
  }
  let provFactura: string | null = null;
  if (body?.manual_id) {
    const { data: mp, error: eM } = await admin.from("compra_documento_manual").select("erp_supplier_id").eq("id", Number(body.manual_id)).maybeSingle();
    if (eM) throw eM;
    if (mp?.erp_supplier_id) provFactura = String(mp.erp_supplier_id);
  } else if (body?.document_id) {
    const { data: d, error: eD } = await admin.from("purchase_dte_documents").select("emisor_nit").eq("id", Number(body.document_id)).maybeSingle();
    if (eD) throw eD;
    if (d?.emisor_nit) {
      const { data: pm, error: eP } = await admin.from("proveedores_maestro").select("supplier_id").eq("nit", d.emisor_nit).maybeSingle();
      if (eP) throw eP;
      if (pm?.supplier_id) {
        const { data: su, error: eS } = await admin.from("suppliers").select("erp_supplier_id").eq("id", pm.supplier_id).maybeSingle();
        if (eS) throw eS;
        if (su?.erp_supplier_id) provFactura = String(su.erp_supplier_id);
      }
    }
  }
  const sugerido = {
    proveedor: provFactura ?? m?.proveedor ?? "",
    categoria: m?.categoria ?? "",
    laboratorio: m?.laboratorio ?? "",
    perecedero: m?.perecedero ?? true,
    exento: m?.exento ?? false,
    decimal: m?.decimal ?? false,
    // «Lleva lote» (la casilla regulado). Se copia del parecido; sin parecido
    // no se sabe y arranca apagada, pero el formulario la muestra (usuario,
    // 2026-12-18: «no supe dónde poner que era regulado… me tocó editarlo»).
    regulado: m?.regulado ?? false,
  };
  // El Regular NO se calcula: es el precio impreso en la caja y lo escribe la
  // persona (usuario, 2026-12-29). Sin él no se crea el producto.

  const dato = (k: keyof typeof sugerido) => (body?.[k] !== undefined && body?.[k] !== null ? body[k] : sugerido[k]);
  const valores = {
    proveedor: String(dato("proveedor") ?? ""), categoria: String(dato("categoria") ?? ""),
    laboratorio: String(dato("laboratorio") ?? ""), marca: "",
    perecedero: Boolean(dato("perecedero")), exento: Boolean(dato("exento")), decimal: Boolean(dato("decimal")),
    regulado: Boolean(dato("regulado")),
  };
  const precio = precioPedido > 0 ? precioPedido : 0;
  // La marca ES el laboratorio (usuario, 2026-12-19: «LABORATORIO ES "LA
  // MARCA"»). Se toma del laboratorio elegido y no de lo que llegue: el
  // parecido traía en `marca` al proveedor («COFARSAL»), y eso no puede volver
  // a entrar. La pantalla ya no la pide.
  valores.marca = (catalogos.laboratorios.find((o) => o.value === valores.laboratorio)?.label ?? "").toUpperCase();

  if (nombre.length < 4 || nombre.length > 120) problemas.push("El nombre tiene que tener entre 4 y 120 letras.");
  for (const c of barcodes) if (!/^\d{8,14}$/.test(c)) problemas.push(`El código de barras ${c} no es válido: son de 8 a 14 dígitos.`);
  problemas.push(...problemasDePrecios(preciosPedidos, descuentosPedidos));
  // Presentaciones extra: `[{ idPp, unidades, barcode?, precios? }]`. El tipo
  // tiene que existir en el catálogo de presentaciones.
  const extras = Array.isArray(body?.presentaciones) ? body.presentaciones : null;
  const problemasPres = problemasDePresentaciones(extras, barcodes, costo, precio);
  problemas.push(...problemasPres);
  let tiposPres: { id: number; tipo: string }[] = [];
  {
    const { data, error } = await admin.from("presentaciones").select("id, tipo").order("tipo");
    if (error) throw error;
    tiposPres = data ?? [];
  }
  for (const e of extras ?? []) if (!tiposPres.some((t) => t.id === Number(e?.idPp))) problemas.push(`El tipo de presentación ${e?.idPp} no existe.`);
  // Todos los códigos del alta, los de la unidad y los de cada presentación:
  // ninguno repetido y cada uno se compara contra el catálogo (abajo).
  const todosLosCodigos = [...barcodes, ...(extras ?? []).map((e: any) => String(e?.barcode ?? "").trim()).filter(Boolean)];
  if (new Set(todosLosCodigos).size !== todosLosCodigos.length) problemas.push("Hay un código de barras repetido.");
  if (!(costo > 0)) problemas.push("Falta el costo por unidad.");
  if (!(precio > 0)) problemas.push("Falta el Regular. Escribe el precio impreso en la caja.");
  else if (costo > 0 && precio <= costo) problemas.push(`El precio ($${precio.toFixed(2)}) no es mayor que el costo ($${costo.toFixed(4)}).`);
  const en = (lista: { value: string }[], v: string) => lista.some((o) => o.value === v);
  if (!en(catalogos.proveedores, valores.proveedor)) problemas.push("Elige el proveedor.");
  if (!en(catalogos.categorias, valores.categoria)) problemas.push("Elige la categoría.");
  if (!en(catalogos.laboratorios, valores.laboratorio)) problemas.push("Elige el laboratorio.");
  // Un antibiótico no se da de alta copiando: lo que lo hace controlado es
  // justo lo que hay que decidir con cuidado. «Regulado» YA NO frena
  // (2026-11-05): desde ese día significa «lleva lote» —lo tienen todos los
  // medicamentos, para trazabilidad— y no «controlado». Frenarlo dejaba sin
  // alta desde la compra a cualquier medicamento nuevo. El nuevo HEREDA la
  // casilla del modelo, o la que marque la persona en el formulario.
  if (m && m.antibiotico) problemas.push(`«${m.nombre}» es antibiótico: un producto así se da de alta a mano.`);

  // Al CREAR (no al revisar): traer el catálogo del sistema al día antes de
  // comparar. La copia del portal se refresca cada 10 min, y un producto que
  // Bodega creó allá en ese rato no se vería como repetido. Cuesta ~5 s (máx.
  // medido 13 s) y sólo en el clic de «Crear»; si no se puede, no se crea: se
  // estaría comparando contra una lista que se sabe vieja.
  if (creaQuien) {
    const ok = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/sync-products`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secretoDeCircuito("sync") ?? ""}` },
      body: "{}", signal: AbortSignal.timeout(60_000),
    }).then(async (r) => r.ok && (await r.json().catch(() => ({})))?.ok !== false)
      .catch((e) => { console.error("[cargar-compra-erp] catálogo al día:", e?.message ?? e); return false; });
    if (!ok) return { error: "No se pudo revisar el catálogo del sistema al día, y sin eso no se sabe si el producto ya existe. Intenta en un momento." };
  }

  // Que no exista ya. La base compara sin tildes, signos ni espacios («OREO X 12»
  // = «OREO X12»), mira también las altas del portal que el catálogo todavía no
  // copió, y aparte devuelve los PARECIDOS — ésos sólo avisan.
  // Cada código se compara aparte: un alterno que ya es de otro producto
  // también frena. Un mismo producto encontrado dos veces se nombra una.
  const comparados = await Promise.all((todosLosCodigos.length ? [...new Set(todosLosCodigos)] : [null]).map(async (c) => {
    const { data, error } = await admin.rpc("producto_alta_iguales", { p_nombre: nombre, p_barcode: c });
    if (error) throw error;
    return data;
  }));
  const unicos = <T extends { id: unknown }>(xs: T[]) => [...new Map(xs.map((x) => [String(x.id), x])).values()];
  const existentes = unicos(comparados.flatMap((cmp: any) => (cmp?.iguales ?? [])
    .map((x: any) => ({ id: x.id, nombre: x.nombre, activo: x.activo !== false, por: x.por }))));
  const parecidos = unicos(comparados.flatMap((cmp: any) => (cmp?.parecidos ?? [])
    .map((x: any) => ({ id: x.id, nombre: x.nombre, activo: x.activo !== false }))));
  for (const x of existentes) {
    const como = x.por === "codigo" ? "con ese código de barras" : "con ese nombre";
    problemas.push(x.activo
      ? `Ya existe ${como}: ${x.nombre} (${x.id}). Úsalo en vez de crear otro.`
      : `Ya existe ${como}, pero está desactivado: ${x.nombre} (${x.id}). Hay que reactivarlo, no crear otro.`);
  }

  const base = {
    id: 0, nombre: "", regulado: valores.regulado, antibiotico: false, precios: m?.precios ?? null,
    descuentos: m?.descuentos ?? null,
    proveedor: valores.proveedor, categoria: valores.categoria, laboratorio: valores.laboratorio,
    marca: valores.marca, perecedero: valores.perecedero, exento: valores.exento, decimal: valores.decimal,
  };
  const preciosValidos = preciosPedidos && problemasDePrecios(preciosPedidos, null).length === 0 ? preciosPedidos : null;
  const descuentosValidos = descuentosPedidos && problemasDePrecios(null, descuentosPedidos).length === 0 ? descuentosPedidos : null;
  const sobre = sobreDeProductoNuevo(base as any, {
    nombre, barcode, barcodes, costo: costo > 0 ? costo : 0, precio: precio > 0 ? precio : 0,
    precios: preciosValidos, descuentos: descuentosValidos,
    presentaciones: extras && problemasPres.length === 0 ? extras : null,
  });
  // Sin precio ya hay un problema arriba; con él, se revisa lo que se va a guardar.
  if (precio > 0) problemas.push(...problemasDeLaLista(sobre.lista));
  if (creaQuien) {
    if (problemas.length) return { error: problemas.join(" ") };
    return await crearProducto(admin, cookie, sobre, { nombre, barcode, barcodes: todosLosCodigos, sobre, modeloId: modeloId ?? 0, costo, precio, quien: creaQuien, regulado: valores.regulado, perecedero: valores.perecedero });
  }
  return {
    simulacro: true,
    catalogos: body?.catalogos ? { ...catalogos, presentaciones: tiposPres.map((t) => ({ value: String(t.id), label: t.tipo })) } : undefined,
    revision: {
      problemas, listo: problemas.length === 0, existentes, parecidos,
      nombre, barcode: barcode || null, barcodes, valores, sugerido, precio,
      modelo: m ? { id: m.id, nombre: m.nombre } : null,
      // Lo que se va a guardar: los 7 precios de la primera presentación y los
      // 7 % de «Precios automáticos».
      // Sin Regular escrito van los del parecido: de ahí salen los % de cada lista.
      precios: !(precio > 0) && m?.precios ? m.precios : sobre.lista.split(";")[0].split(",").slice(7).join(",").split("#").filter(Boolean).map(Number),
      descuentos: [0, 1, 2, 3, 4, 5, 6].map((i) => Number(sobre[`desc${i}`])),
      descuentos_modelo: m?.descuentos ?? null,
      // Todas las presentaciones que se van a crear, como quedan.
      presentaciones: sobre.lista.split(";").filter(Boolean).map((f) => {
        const c = f.split(",");
        return { idPp: Number(c[0]), unidades: Number(c[2]), costo: Number(c[5]), barcode: c[6] || null,
          precios: c.slice(7).join(",").split("#").filter(Boolean).map(Number) };
      }),
    },
  };
}

// El interruptor de Cargar compra (`compra_pausa`, lo cambian Gerencia y
// Administración desde la pantalla). Frena TODA escritura al sistema; las
// lecturas y los «Comprobar» siguen. Si no se puede leer, frena: escribir sin
// saber si alguien pausó es justo lo que el interruptor existe para impedir.
async function pausa(admin: any): Promise<string | null> {
  const { data, error } = await admin.from("compra_pausa").select("pausada, motivo").order("id", { ascending: false }).limit(1);
  if (error) return "No se pudo comprobar si las escrituras están pausadas. Intenta de nuevo.";
  const u = data?.[0];
  return u?.pausada ? `Las escrituras al sistema están pausadas${u.motivo ? `: ${u.motivo}` : "."}` : null;
}

// El sello impreso en el PDF de un documento ya guardado. pdf.js se carga
// diferido: sólo hace falta para los proveedores que no mandan el sello en el
// JSON. Un PDF escaneado (sin texto) o que no se puede leer da null — la compra
// queda frenada con su aviso, igual que antes; nunca se adivina.
let unpdfPromise: Promise<typeof import("npm:unpdf@1.6.2")> | null = null;
async function selloDelPdfGuardado(admin: any, d: { id: number; pdf_path: string; fecha_emision?: string | null }): Promise<string | null> {
  const path = pathDeStorage(d.pdf_path);
  if (!path) return null;
  const { data: blob, error: eB } = await admin.storage.from("purchase-dte").download(path);
  if (eB || !blob) { console.warn(`sello del PDF ${d.id}: no se pudo bajar — ${eB?.message}`); return null; }
  let texto = "";
  try {
    if (!unpdfPromise) unpdfPromise = import("npm:unpdf@1.6.2").catch((e) => { unpdfPromise = null; throw e; });
    const { getDocumentProxy, extractText } = await unpdfPromise;
    const pdf = await getDocumentProxy(new Uint8Array(await blob.arrayBuffer()));
    try { texto = (await extractText(pdf, { mergePages: true })).text ?? ""; }
    finally { await pdf.destroy().catch(() => {}); }
  } catch (e) {
    console.warn(`sello del PDF ${d.id}: no se pudo leer — ${(e as Error).message}`);
    return null;
  }
  const anio = d.fecha_emision ? Number(String(d.fecha_emision).slice(0, 4)) : null;
  const { sello } = selloEnTextoDelPdf(texto, anio);
  if (!sello) return null;
  const { error: eU } = await admin.from("purchase_dte_documents")
    .update({ sello_recibido: sello }).eq("id", d.id).is("sello_recibido", null);
  if (eU) console.warn(`sello del PDF ${d.id}: no se pudo guardar — ${eU.message}`);   // el sello leído vale igual para esta carga
  return sello;
}

// ── Nota de crédito automática (2026-12-10) ─────────────────────────────────
//
// «Al reconocer la nota él solo debe hacer el proceso, y notificar» (usuario).
// Cuando entra una nota de crédito de un proveedor que tiene algo por error
// pendiente, se cruzan sus renglones (`compra_nota_cruce`, en la base), se liga
// lo exacto (`compra_nota_auto_ligar`) y se le da salida por el MISMO camino de
// «Dar salida» (`darSalidaErroneo`): la nota entra al libro una vez —el primer
// producto la registra, los demás la encuentran «registrada»— y cada producto
// sale de vencidos con su comprobación. Lo que no cuadra exacto queda para que
// una persona lo resuelva (`compra_nota_resolver`). Al cerrar, aviso a quien
// carga compras y la corrida queda en audit_logs (`compra_nota_auto_cerrar`).
//
// Una Edge Function vive 150 s y cada salida son varias lecturas del sistema:
// la corrida se corta a los ~100 s y la deja en «saliendo»; la siguiente del
// cron sigue donde quedó (tomándola con su candado de estado).

const PLAZO_NOTA_MS = 100_000;

/** Los renglones de la nota, como los dice el documento. */
async function lineasDeNota(admin: any, n: any) {
  const path = pathDeStorage(n.json_path);
  if (!path) throw new Error("La nota no tiene su archivo.");
  const { data: blob, error } = await admin.storage.from("purchase-dte").download(path);
  if (error || !blob) throw new Error(`No se pudo leer la nota: ${error?.message}`);
  const dte = desenvolver(JSON.parse(await blob.text()));
  return (dte?.cuerpoDocumento ?? []).map((it: any) => {
    const texto = String(it?.descripcion ?? "");
    // «Lote: X» o «LOTE: X» según el proveedor; el nombre se corta antes del lote.
    const lote = (texto.match(/lote:\s*(\S+)/i)?.[1] ?? "").replace(/\.$/, "");
    const nombre = texto.split(/\\r|\r|\n/)[0].split(/\s+lote:/i)[0];
    const monto = Number(it?.ventaGravada ?? 0) + Number(it?.ventaExenta ?? 0) + Number(it?.ventaNoSuj ?? 0);
    return {
      item: Number(it?.numItem), codigo: String(it?.codigo ?? "").trim(), lote, monto: Math.round(monto * 100) / 100,
      cant: Number(it?.cantidad), descripcion: nombre.includes("|") ? nombre.split("|").slice(1).join("|").trim() : nombre.trim(),
    };
  });
}

async function leerNota(admin: any, notaId: number) {
  const { data: n, error } = await admin.from("purchase_dte_documents")
    .select("id, tipo_dte, emisor_nit, emisor_nombre, numero_control, json_path, invalidado").eq("id", notaId).maybeSingle();
  if (error) throw error;
  if (!n || n.tipo_dte !== "05") return { error: "Eso no es una nota de crédito." };
  if (n.invalidado) return { error: "Esa nota de crédito está anulada." };
  return { n };
}

/**
 * Un renglón de nota resuelto: ligado a un erróneo (auto/manual), sin nada que
 * sacar (faltante) o ya entregado al proveedor antes de la nota (entregado:
 * salió con «Entregar al proveedor» y la nota sólo lo acredita).
 */
const COMO_RESUELTO = ["auto", "manual", "faltante", "entregado"];

/** Lo que haría con la nota, sin escribir nada. */
async function simularNota(admin: any, notaId: number) {
  const r = await leerNota(admin, notaId);
  if ("error" in r) return r;
  const { data, error } = await admin.rpc("compra_nota_cruce", { p_nit: r.n.emisor_nit, p_lineas: await lineasDeNota(admin, r.n) });
  if (error) throw error;
  const { data: existencias, error: eX } = await admin.rpc("compra_nota_existencias", { p_renglones: data });
  if (eX) throw eX;
  return { simulacro: true, nota: r.n.numero_control, renglones: data, existencias };
}

/** Las salidas pendientes de una nota tomada, hasta que se acabe el plazo. */
async function salidasDeNota(admin: any, notaId: number, quien: string | null, inicio: number) {
  const { data: a, error } = await admin.from("compra_nota_auto").select("renglones, detalle").eq("document_id", notaId).maybeSingle();
  if (error) throw error;
  const ids = (a?.renglones ?? []).filter((r: any) => (r.como === "auto" || r.como === "manual") && r.erroneo_id)
    .flatMap((r: any) => [Number(r.erroneo_id), ...(r.erroneo_extra_id ? [Number(r.erroneo_extra_id)] : [])]);
  const { data: es, error: eE } = ids.length
    ? await admin.from("compra_renglon_erroneo").select("id, estado, en_vencidos_at, sale_del_estante").in("id", ids)
    : { data: [], error: null };
  if (eE) throw eE;
  const notas: string[] = [];
  let incierto = false;
  for (const e of (es ?? []).sort((x: any, y: any) => x.id - y.id)) {
    if (e.estado !== "con_nota" || (!e.en_vencidos_at && !e.sale_del_estante)) continue; // ya salió, o todavía no está en vencidos
    if (Date.now() - inicio > PLAZO_NOTA_MS) return { pendiente: true, notas, incierto };
    try {
      const r: any = await darSalidaErroneo(admin, e.id, quien as any);
      if (r?.error) {
        notas.push(r.error);
        if (/No se sabe/.test(r.error)) incierto = true;
        // Si la nota no entró al libro, ningún otro producto puede salir.
        if (/libro|registrar/i.test(r.error)) break;
      }
    } catch (err) {
      notas.push(`Se cortó al dar salida: ${(err as Error)?.message ?? err}`);
      incierto = true;
      break;
    }
  }
  return { pendiente: false, notas, incierto };
}

async function cerrarNota(admin: any, notaId: number, quien: string | null, s: { notas: string[]; incierto: boolean }) {
  const estado = s.incierto ? "sin_verificar" : "procesada";
  const detalle = s.notas.length ? [...new Set(s.notas)].join(" · ").slice(0, 900) : null;
  const { data, error } = await admin.rpc("compra_nota_auto_cerrar", { p_doc: notaId, p_estado: estado, p_detalle: detalle, p_quien: quien });
  if (error) throw error;
  return data;
}

/**
 * De dónde sale un producto ligado a la nota que no consta en vencidos
 * (2026-12-12). Se lee vencidos EN VIVO y manda sobre lo elegido: si está ahí
 * —Bodega lo pasó a mano—, sale de ahí; sacarlo del estante lo descontaría dos
 * veces. Del estante, sólo si no está en vencidos Y la persona lo eligió.
 * Devuelve el error, o null si quedó listo para salir.
 */
async function ubicarParaSalir(admin: any, cookie: string, notaId: number, id: number, estante: boolean): Promise<string | null> {
  const { data: e, error } = await admin.from("compra_renglon_erroneo").select("*").eq("id", id).maybeSingle();
  if (error) throw error;
  if (!e || Number(e.nota_credito_document_id) !== notaId || e.estado !== "con_nota") return "ya no está para dar salida.";
  if (e.en_vencidos_at) return null;
  const vencidos = await ubicacionDeBodega(admin, true);
  if (!vencidos) return "no se conoce el área de vencidos.";
  const f = await traerFila(cookie, Number(e.product_id), vencidos);
  const hay = !f.encontrado ? 0
    : f.regulado ? f.lotes.filter((z) => !e.numero_lote || z.numero === e.numero_lote).reduce((n, z) => n + z.stock, 0)
    : f.existencia;
  // Lo de otros erróneos que ya está contado en vencidos no es de éste.
  const { data: otros, error: eO } = await admin.from("compra_renglon_erroneo").select("unidades, numero_lote")
    .eq("product_id", e.product_id).neq("id", id).not("en_vencidos_at", "is", null)
    .in("estado", ["en_vencidos", "con_nota", "saliendo", "sin_verificar"]);
  if (eO) throw eO;
  const ajeno = (otros ?? []).filter((o: any) => !e.numero_lote || !o.numero_lote || o.numero_lote === e.numero_lote)
    .reduce((n: number, o: any) => n + Number(o.unidades), 0);
  const ahora = new Date().toISOString();
  let cambios: Record<string, unknown>;
  if (hay - ajeno >= Number(e.unidades) - 1e-6) cambios = { en_vencidos_at: ahora, sale_del_estante: false, nota: null };
  else if (!estante) return `en vencidos no hay ${Number(e.unidades)} libres. Elige sacarlo del estante o pásalo a vencidos.`;
  else if (e.erp_traslado_id) return `salió del estante con el traslado ${e.erp_traslado_id} y no consta recibido. Revísalo antes de sacarlo.`;
  else cambios = { sale_del_estante: true, nota: null };
  const { data: m, error: eU } = await admin.from("compra_renglon_erroneo").update({ ...cambios, updated_at: ahora })
    .eq("id", id).eq("estado", "con_nota").is("en_vencidos_at", null).select("id");
  if (eU) throw eU;
  return m?.length ? null : "cambió mientras se procesaba.";
}

/**
 * Lo que la persona eligió en la revisión, renglón por renglón: `accion` es
 * 'erroneo' o 'erroneo_completar' (con `erroneo_id`), 'ubicar' (ya ligado: dice
 * `desde` dónde sale, 'vencidos' o 'estante'), 'entrega' (con el id de la entrega en
 * `erroneo_id`), 'vencidos' o 'faltante'. Un renglón que entre
 * la revisión y el proceso quedó ligado solo se salta: ya está resuelto.
 */
async function aplicarDecisiones(admin: any, notaId: number, quien: string | null, decisiones: any[]) {
  const notas: string[] = [];
  const { data: a, error } = await admin.from("compra_nota_auto").select("renglones").eq("document_id", notaId).maybeSingle();
  if (error) throw error;
  const listos = new Set((a?.renglones ?? []).filter((r: any) => COMO_RESUELTO.includes(r.como)).map((r: any) => Number(r.item)));
  const porUbicar: { item: number; id: number; estante: boolean }[] = [];
  for (const d of decisiones) {
    // Ya ligado pero sin ubicación (OTIK, Tapazol): se resuelve abajo.
    if (d?.accion === "ubicar") { porUbicar.push({ item: Number(d.item), id: Number(d.erroneo_id), estante: d.desde === "estante" }); continue; }
    if (listos.has(Number(d?.item))) continue;
    const { error: eR } = await admin.rpc("compra_nota_resolver_como", {
      p_doc: notaId, p_item: Number(d.item), p_accion: String(d.accion),
      p_erroneo: d.erroneo_id ? Number(d.erroneo_id) : null, p_actor: quien,
    });
    if (eR) notas.push(`Producto ${d.item}: ${eR.message}`);
  }
  const { data: b, error: eB } = await admin.from("compra_nota_auto").select("renglones").eq("document_id", notaId).maybeSingle();
  if (eB) throw eB;
  // Lo que completa la nota nació sin ubicación: se busca igual.
  for (const d of decisiones) {
    if (d?.accion !== "erroneo_completar") continue;
    const r = (b?.renglones ?? []).find((x: any) => Number(x.item) === Number(d.item));
    if (r?.erroneo_extra_id) porUbicar.push({ item: Number(d.item), id: Number(r.erroneo_extra_id), estante: d.desde === "estante" });
  }
  if (porUbicar.length) {
    const cookie = await sesionEn(ERP_BODEGA, login);
    for (const u of porUbicar) {
      const error = await ubicarParaSalir(admin, cookie, notaId, u.id, u.estante);
      if (error) notas.push(`Producto ${u.item}: ${error}`);
    }
  }
  const falta = (b?.renglones ?? []).filter((r: any) => !COMO_RESUELTO.includes(r.como));
  if (falta.length) notas.push(`Sin definir: ${falta.map((r: any) => r.descripcion).join(", ")}.`);
  return notas;
}

/** Procesa una nota de punta a punta (o hasta el plazo). */
async function procesarNota(admin: any, notaId: number, quien: string | null, inicio = Date.now(), decisiones: any[] | null = null) {
  const r = await leerNota(admin, notaId);
  if ("error" in r) return r;
  // El candado: una nota se toma una vez. Una que falló antes de ligar nada
  // se puede volver a tomar.
  const { error: eI } = await admin.from("compra_nota_auto")
    .insert({ document_id: notaId, estado: "procesando", procesada_por: quien });
  if (eI) {
    if (eI.code !== "23505") throw eI;
    // Una nota ya procesada con productos sin definir se termina desde la
    // revisión: se vuelve a tomar sin borrar lo que ya se ligó.
    if (decisiones) {
      const { data: sigue, error: eT } = await admin.from("compra_nota_auto")
        .update({ estado: "procesando", procesada_por: quien, updated_at: new Date().toISOString() })
        .eq("document_id", notaId).eq("estado", "procesada").select("document_id");
      if (eT) throw eT;
      if (sigue?.length) return await terminarNota(admin, notaId, quien, inicio, decisiones);
    }
    const { data: otra, error: eU } = await admin.from("compra_nota_auto")
      .update({ estado: "procesando", detalle: null, renglones: [], updated_at: new Date().toISOString() })
      .eq("document_id", notaId).eq("estado", "fallida").select("document_id");
    if (eU) throw eU;
    if (!otra?.length) return { ya: true, error: "Esa nota ya se procesó." };
  }
  let ligada = false;
  try {
    const { data: cruce, error: eC } = await admin.rpc("compra_nota_cruce", { p_nit: r.n.emisor_nit, p_lineas: await lineasDeNota(admin, r.n) });
    if (eC) throw eC;
    const { error: eL } = await admin.rpc("compra_nota_auto_ligar", { p_doc: notaId, p_renglones: cruce });
    if (eL) throw eL;
    ligada = true;
  } catch (err) {
    const msg = `No se pudo procesar: ${(err as Error)?.message ?? err}`;
    const { error } = await admin.from("compra_nota_auto").update({ estado: "fallida", detalle: msg, updated_at: new Date().toISOString() }).eq("document_id", notaId);
    if (error) console.error("[cargar-compra-erp] marcar la nota fallida", notaId, error.message);
    return { error: msg };
  }
  if (!ligada) return { error: "No se pudo procesar la nota." };
  return await terminarNota(admin, notaId, quien, inicio, decisiones);
}

/**
 * La nota entra al libro con la primera salida. Si no sale ningún producto
 * (todo era faltante, o lo que se acredita sigue en Bodega) nadie la
 * registraría: con todo definido, se registra aquí.
 */
async function libroSinSalidas(admin: any, notaId: number, quien: string | null, s: { notas: string[]; incierto: boolean }) {
  const { data: a, error } = await admin.from("compra_nota_auto").select("renglones").eq("document_id", notaId).maybeSingle();
  if (error) throw error;
  const renglones = a?.renglones ?? [];
  if (!renglones.length || renglones.some((r: any) => !COMO_RESUELTO.includes(r.como))) return;
  const { data: lib, error: eL } = await admin.from("compra_nota_credito_libro").select("estado").eq("document_id", notaId).maybeSingle();
  if (eL) throw eL;
  if (lib?.estado === "registrada") return;
  try {
    const cookie = await sesionEn(ERP_BODEGA, login);
    const r: any = await registrarNotaEnLibro(admin, cookie, notaId, quien as any);
    if (!r?.ok) s.notas.push(r?.error ?? "No se pudo registrar la nota en el libro.");
  } catch (err) {
    s.notas.push(`No se pudo registrar la nota en el libro: ${(err as Error)?.message ?? err}`);
  }
}

/** Con la nota tomada y lo exacto ligado: lo elegido, las salidas y el aviso. */
async function terminarNota(admin: any, notaId: number, quien: string | null, inicio: number, decisiones: any[] | null) {
  const previas = decisiones ? await aplicarDecisiones(admin, notaId, quien, decisiones) : [];
  const s = await salidasDeNota(admin, notaId, quien, inicio);
  s.notas = [...previas, ...s.notas];
  if (!s.pendiente) await libroSinSalidas(admin, notaId, quien, s);
  if (s.pendiente) {
    const { error } = await admin.from("compra_nota_auto").update({ estado: "saliendo", updated_at: new Date().toISOString() }).eq("document_id", notaId);
    if (error) throw error;
    return { ok: true, pendiente: true };
  }
  return { ok: true, nota: await cerrarNota(admin, notaId, quien, s) };
}

/** La corrida del cron: sigue lo que quedó saliendo y toma las notas nuevas. */
async function notasAutomaticas(admin: any) {
  const inicio = Date.now();
  const hechas: unknown[] = [];
  const { data: siguen, error: eS } = await admin.from("compra_nota_auto")
    .update({ estado: "procesando", updated_at: new Date().toISOString() })
    .eq("estado", "saliendo").lt("updated_at", new Date(Date.now() - 60_000).toISOString()).select("document_id, procesada_por");
  if (eS) throw eS;
  for (const a of siguen ?? []) {
    const s = await salidasDeNota(admin, a.document_id, a.procesada_por ?? null, inicio);
    if (s.pendiente) {
      const { error } = await admin.from("compra_nota_auto").update({ estado: "saliendo", updated_at: new Date().toISOString() }).eq("document_id", a.document_id);
      if (error) throw error;
      return { hechas, pendiente: true };
    }
    hechas.push({ id: a.document_id, nota: await cerrarNota(admin, a.document_id, a.procesada_por ?? null, s) });
  }
  const { data: nuevas, error: eN } = await admin.rpc("compra_notas_por_procesar");
  if (eN) throw eN;
  for (const id of (nuevas ?? []) as number[]) {
    if (Date.now() - inicio > PLAZO_NOTA_MS) return { hechas, pendiente: true };
    hechas.push({ id, r: await procesarNota(admin, Number(id), null, inicio) });
  }
  return { hechas };
}

Deno.serve(async (req: Request) => {
  const cors = { ...getCorsHeaders(req), "Content-Type": "application/json" };
  if (req.method === "OPTIONS") return new Response(null, { headers: getCorsHeaders(req) });
  const responder = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: cors });

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  // El cron de las notas de crédito (circuito «sync»): sin sesión de nadie.
  if (requireInvokeSecret(req, "sync")) {
    const c = await req.clone().json().catch(() => ({}));
    if (c?.accion !== "notas_auto") return responder({ error: "Acción no permitida." }, 403);
    const p = await pausa(admin);
    if (p) return responder({ ok: true, pausada: true });
    try { return responder(await notasAutomaticas(admin)); } catch (e: any) {
      console.error("[cargar-compra-erp] notas automáticas:", e?.message ?? e);
      return responder({ error: e?.message ?? String(e) }, 500);
    }
  }
  const quien = await requireActiveEmployeeUser(req, admin);
  if (!quien) return responder({ error: "Sesión no válida." }, 401);
  // La sala recibe lo que Bodega le repartió: su permiso es el de Traslados,
  // no el de cargar compras, así que va antes de ese freno.
  const cuerpo = await req.clone().json().catch(() => ({}));
  const escribe = cuerpo?.enviar === true || cuerpo?.accion === "reparto_recibir" || cuerpo?.accion === "reparto_reintentar"
    || cuerpo?.accion === "erroneo_salida" || cuerpo?.accion === "nota_procesar" || cuerpo?.accion === "erroneo_deshacer" || cuerpo?.accion === "faltante_salida" || cuerpo?.accion === "por_llegar_recibir" || cuerpo?.accion === "estante_a_vencidos" || cuerpo?.accion === "vencidos_a_estante" || (cuerpo?.accion === "producto_nuevo" && cuerpo?.crear === true);
  if (escribe) {
    const p = await pausa(admin);
    if (p) return responder({ error: p, pausada: true }, 409);
  }
  if (cuerpo?.accion === "reparto_recibir" || cuerpo?.accion === "reparto_comprobar") {
    try {
      const r = cuerpo.accion === "reparto_comprobar"
        ? await comprobarReparto(admin, Number(cuerpo?.id), quien)
        : await recibirReparto(admin, Number(cuerpo?.id), cuerpo?.vences ?? {}, quien);
      return responder(r, r && "error" in r ? 409 : 200);
    } catch (e: any) {
      console.error("[cargar-compra-erp] recibir reparto:", e?.message ?? e);
      return responder({ error: e?.message ?? String(e) }, 500);
    }
  }
  const permiso = await permisoDeModulo(admin, quien.id, "cargar_compra", "can_edit");
  if (permiso.roto) return responder({ error: permiso.roto }, 500);
  if (!permiso.puede) return responder({ error: "No tienes permiso para cargar compras." }, 403);
  if (cuerpo?.accion === "reparto_reintentar") {
    try {
      const r = await reintentarReparto(admin, Number(cuerpo?.id), quien.id);
      return responder(r, "error" in r ? 409 : 200);
    } catch (e: any) {
      console.error("[cargar-compra-erp] reintentar reparto:", e?.message ?? e);
      return responder({ error: e?.message ?? String(e) }, 500);
    }
  }

  try {
    const body = await req.json().catch(() => ({}));
    const manualId = Number(body?.manual_id) > 0 ? Number(body.manual_id) : null;
    const documentId = manualId ? null : Number(body?.document_id);
    const uso = body?.uso === "consumo" ? "consumo" : "venta";
    const decisiones: Record<string, { product_id?: number; factor?: number; lote?: string; vence?: string }> =
      body?.renglones ?? {};
    const diasCredito = Number.isFinite(Number(body?.dias_credito)) ? Math.max(0, Math.trunc(Number(body.dias_credito))) : null;
    const enviar = body?.enviar === true;
    if (enviar && Deno.env.get("CARGA_COMPRA_ENVIO") !== "on") {
      return responder({ error: "La carga a Bodega todavía no está encendida." }, 409);
    }
    if (body?.accion === "erroneo_salida") return responder(await darSalidaErroneo(admin, Number(body?.id), quien.id));
    if (body?.accion === "nota_simular") return responder(await simularNota(admin, Number(body?.id)));
    if (body?.accion === "nota_procesar") {
      const decisiones = Array.isArray(body?.decisiones) ? body.decisiones : null;
      return responder(await procesarNota(admin, Number(body?.id), quien.id, Date.now(), decisiones));
    }
    if (body?.accion === "erroneo_deshacer") {
      const r = await deshacerErroneo(admin, Number(body?.id), quien.id);
      return responder(r, "error" in r ? 409 : 200);
    }
    if (body?.accion === "vencidos_a_estante") {
      const r = await vencidosAEstante(admin, String(body?.traslado ?? ""), quien.id);
      return responder(r, "error" in r ? 409 : 200);
    }
    if (body?.accion === "estante_a_vencidos") {
      const r = await estanteAVencidos(admin, body, quien.id);
      return responder(r, "error" in r ? 409 : 200);
    }
    if (body?.accion === "erroneo_comprobar") return responder(await comprobarErroneo(admin, Number(body?.id)));
    if (body?.accion === "por_llegar_recibir") return responder(await recibirPorLlegar(admin, Number(body?.id), body?.recibidos, quien));
    if (body?.accion === "faltante_salida") return responder(await darSalidaFaltante(admin, Number(body?.id), quien.id));
    if (body?.accion === "faltante_comprobar") return responder(await comprobarFaltante(admin, Number(body?.id), quien.id));
    if (body?.accion === "erroneo_ya_en_vencidos") return responder(await erroneoYaEnVencidos(admin, Number(body?.id)));
    if (body?.accion === "producto_nuevo") return responder(await productoNuevo(admin, body, body?.crear === true ? quien.id : null));
    if (body?.accion === "manual_proveedores") return responder(await proveedoresParaPapel(admin));
    if (body?.accion === "manual_guardar") return responder(await guardarPapel(admin, body?.manual ?? {}, quien.id));
    if (body?.accion === "manual_descartar") {
      // Un papel con un envío en curso o sin comprobar no se descarta: si
      // entró, descartarlo permitiría escribirlo y cargarlo otra vez.
      const { data: viva, error: eVv } = await admin.from("compra_carga").select("id")
        .eq("manual_id", Number(body?.id)).in("estado", ["enviando", "verificada", "sin_verificar"]).limit(1);
      if (eVv) throw eVv;
      if (viva?.length) return responder({ error: "Esa factura ya se mandó a Bodega: no se puede descartar." });
      const { data: q, error: eQ } = await admin.from("compra_documento_manual")
        .update({ estado: "descartada", updated_at: new Date().toISOString() })
        .eq("id", Number(body?.id)).eq("estado", "borrador").select("id");
      if (eQ) throw eQ;
      return responder(q?.length ? { ok: true } : { error: "Esa factura ya no se puede descartar." });
    }
    if (!manualId && !Number.isFinite(documentId)) return responder({ error: "Falta la factura." }, 400);

    // ── El documento y su proveedor ──────────────────────────────────────────
    // Un papel se viste de DTE (`dteDeManual`) y sigue el mismo camino.
    let d: any, dte: any = null, manual: any = null;
    if (manualId) {
      const { data: m, error: eM } = await admin.from("compra_documento_manual").select("*").eq("id", manualId).maybeSingle();
      if (eM) throw eM;
      if (!m) return responder({ error: "Esa factura no existe." }, 404);
      if (m.estado !== "borrador") return responder({ error: m.estado === "cargada" ? "Esa factura ya se cargó." : "Esa factura se descartó." }, 409);
      manual = m;
      ({ d, dte } = dteDeManual(m));
    } else {
      const { data: dd, error: eD } = await admin.from("purchase_dte_documents")
        .select("id, codigo_generacion, numero_control, tipo_dte, emisor_nit, emisor_nombre, fecha_emision, json_path, pdf_path, sello_recibido, invalidado, received_at")
        .eq("id", documentId).maybeSingle();
      if (eD) throw eD;
      if (!dd) return responder({ error: "Esa factura no existe." }, 404);
      d = dd;
    }

    const problemas: Problema[] = [];
    if (d.invalidado) problemas.push({ renglon: null, texto: "El emisor invalidó esta factura." });
    const tipoDoc = tipoDocDe(d.tipo_dte);
    if (!tipoDoc) return responder({ error: `Tipo de documento ${d.tipo_dte} no se carga como compra.` }, 400);

    // ¿Ya está cargado? Las mismas cuatro igualdades de `get_documentos_sin_cargar`.
    // Un papel: su número exacto, dentro de su proveedor.
    const cod = String(d.codigo_generacion ?? "").toUpperCase();
    if (manual) {
      const { data: rp, error: eRp } = await admin.from("purchase_receipts").select("erp_purchase_id, documento_numero, estado")
        .eq("erp_supplier_id", manual.erp_supplier_id).eq("documento_tipo", manual.tipo_doc).ilike("documento_numero", cod);
      if (eRp) throw eRp;
      const ya = (rp ?? []).filter((r: any) => (r.estado ?? "") !== "anulada");
      if (ya.length) problemas.push({ renglon: null, texto: `Ya está registrada (compra ${ya.map((r: any) => r.erp_purchase_id).join(", ")}).` });
    }
    if (!manual) {
      const candidatos = [...new Set([cod, cod.slice(0, 20), cod.replace(/-/g, "").slice(0, 20)])];
      const { data: recibos, error: eR } = await admin.from("purchase_receipts")
        .select("id, erp_purchase_id, documento_numero, sello_recibido, estado")
        .or([
          d.sello_recibido ? `sello_recibido.eq.${d.sello_recibido}` : null,
          ...candidatos.map((c) => `documento_numero.ilike.${c}`),
        ].filter(Boolean).join(","));
      if (eR) throw eR;
      const yaCargada = (recibos ?? []).filter((r: any) => (r.estado ?? "") !== "anulada"
        && ((d.sello_recibido && r.sello_recibido === d.sello_recibido) || candidatos.includes(normNum(r.documento_numero ?? ""))));
      if (yaCargada.length) {
        problemas.push({ renglon: null, texto: `Ya está registrada (compra ${yaCargada.map((r: any) => r.erp_purchase_id).join(", ")}).` });
      }
    }
    const { data: viva, error: eV } = await admin.from("compra_carga").select("id, estado")
      .eq(manual ? "manual_id" : "document_id", manual ? manualId : documentId).in("estado", ["enviando", "verificada", "sin_verificar"]).maybeSingle();
    if (eV) throw eV;
    if (viva) problemas.push({ renglon: null, texto: "Ya se mandó desde el portal." });

    const { data: prov, error: eP } = await admin.from("proveedores_maestro")
      .select("nombre, supplier_id").eq("nit", d.emisor_nit).maybeSingle();
    if (eP) throw eP;
    let erpProveedor: number | null = manual?.erp_supplier_id ?? null;
    if (!erpProveedor && prov?.supplier_id) {
      const { data: s, error: eS } = await admin.from("suppliers").select("erp_supplier_id").eq("id", prov.supplier_id).maybeSingle();
      if (eS) throw eS;
      erpProveedor = s?.erp_supplier_id ?? null;
    }
    if (!erpProveedor) problemas.push({ renglon: null, texto: "El proveedor no está registrado en el catálogo de proveedores." });

    let selloDelArchivo: string | null = null;
    if (!dte) {
      const path = pathDeStorage(d.json_path);
      if (!path) return responder({ error: "La factura no tiene su archivo." }, 400);
      const { data: blob, error: eB } = await admin.storage.from("purchase-dte").download(path);
      if (eB || !blob) throw new Error(`No se pudo leer el archivo: ${eB?.message}`);
      const archivo = JSON.parse(await blob.text());
      selloDelArchivo = selloValido(archivo?.selloRecibido ?? archivo?.responseMH?.selloRecibido);
      dte = desenvolver(archivo);
    }
    // El sello de recepción de Hacienda viaja como «número de serie» de la
    // compra (lo pide el anexo). Hasta el 6-nov iba vacío —70 compras sin sello
    // en el sistema— y el 7-nov entraron 2 más (6568, 6569) porque su documento
    // llegó sin sello. Ya registrada, la compra no deja corregirlo:
    // «Actualizar compra» sólo cambia la clasificación fiscal (leído el
    // 2026-11-09). Así que un DTE sin sello válido NO se carga hasta que llegue.
    let sello = manual ? null : (selloValido(d.sello_recibido) ?? selloDelArchivo);
    // Guardado, Santa Lucía y otros mandan el JSON sin el sello y sólo lo
    // imprimen en el PDF (2026-11-13). Se lee recién acá, al abrir la compra
    // para cargarla — no en un barrido de todo lo guardado: sólo se baja el PDF
    // de la factura que alguien va a cargar. Lo leído se guarda en el documento
    // (sólo si sigue vacío) para no volver a leerlo en la próxima revisión.
    if (!manual && !sello && d.pdf_path) {
      sello = await selloDelPdfGuardado(admin, d);
    }
    if (!manual && !sello) {
      problemas.push({ renglon: null, texto: "La factura no trae el sello del Ministerio de Hacienda. Se podrá cargar cuando llegue." });
    }
    const crudos: any[] = Array.isArray(dte?.cuerpoDocumento) ? dte.cuerpoDocumento : [];
    if (!crudos.length) return responder({ error: "La factura no trae productos." }, 400);
    // Los packs partidos (`compra_renglon_particion`). Las decisiones llegan por
    // posición: si la regla cambió después de abrir la factura, cada una caería
    // sobre el renglón equivocado, así que se rechaza antes de armar nada.
    // `_origen`: de qué línea de la factura sale cada renglón ya partido por lote
    // o en productos. Las regalías se cuentan sobre la línea entera.
    const { items, firma: particionFirma } = await aplicarParticiones(admin, crudos.map((c, k) => ({ ...c, _origen: k })), d.emisor_nit, manual ? null : documentId);
    if (String(body?.particion_firma ?? "") !== particionFirma) {
      return responder({ error: "Cambió cómo se parte un producto de esta factura. Vuelve a abrirla y revísala." }, 409);
    }
    // Una parte es de su producto y en unidades, diga lo que diga la pantalla.
    items.forEach((it, i) => {
      if (it?._parte) decisiones[String(i)] = { ...(decisiones[String(i)] ?? {}), product_id: it._parte.product_id, factor: 1 };
    });
    // Bonificación que NO vino en la factura (Steiner, 2026-12-02): 108 de
    // regalo repartidos en dos facturas, una trae 62 y la otra ninguna; los 46
    // llegan después, sólo en físico. Entra como un renglón más de regalo a $0
    // —el costo se reparte igual que un PROMOCIONAL de la factura
    // (`repartirRegalos`)—. Lo que no se ha recibido queda «por llegar» y la
    // carga no lo manda a las sucursales. El total del documento no cambia.
    const bf = body?.bonificacion_faltante;
    if (bf != null && uso === "venta") {
      const pid = Number(bf.product_id), n = Number(bf.unidades);
      // `llegaron`: null = se recibió completa; un número = el resto queda «por
      // llegar». Sin el campo (pantalla vieja) no ha llegado nada.
      const recibidas = bf.llegaron === undefined ? 0 : bf.llegaron === null ? null : Number(bf.llegaron);
      if (!(pid > 0) || !Number.isInteger(n) || n <= 0 || n > 100000) {
        problemas.push({ renglon: null, texto: "La bonificación tiene que tener producto y un número entero de unidades." });
      } else {
        const idx = items.length;
        items.push({
          codigo: String(bf.codigo_proveedor ?? "").trim() || null,
          descripcion: `BONIFICACIÓN DEL PEDIDO | ${String(bf.descripcion ?? "").slice(0, 150)}`,
          cantidad: n, precioUni: 0, montoDescu: 0, ventaGravada: 0, ventaExenta: 0, ventaNoSuj: 0,
          _origen: -1, _bonifFaltante: true,
        });
        // `recibidos`: [{unidades, vence}]. Una pantalla vieja manda un solo `vence`.
        const filas = Array.isArray(bf.recibidos) ? bf.recibidos : bf.vence ? [{ unidades: recibidas ?? n, vence: bf.vence }] : [];
        const v = vencesDeBonificacion(n, recibidas, filas,
          recibidas === 0 ? (bf.vence ? String(bf.vence) : await venceProvisional(admin, pid)) : null);
        if (v.problema) problemas.push({ renglon: null, texto: v.problema });
        decisiones[String(idx)] = {
          product_id: pid, factor: 1, ...(recibidas === null ? {} : { llegaron: String(recibidas) }),
          ...(bf.lote ? { lote: String(bf.lote) } : {}), ...(v.vence ? { vence: v.vence } : {}), ...(v.lotes ? { lotes: v.lotes } : {}),
        } as any;
      }
    }

    // ── El sistema: sólo lecturas ────────────────────────────────────────────
    const cookie = await sesionEn(ERP_BODEGA, login);
    let tasa = 0;
    if (erpProveedor) {
      const t = await pedir(cookie, COMPRAS, new URLSearchParams({ process: "datos_proveedores", id_proveedor: String(erpProveedor) }),
        { extra: { Referer: COMPRAS } });
      try { tasa = Number(JSON.parse(t)?.percepcion) || 0; } catch { problemas.push({ renglon: null, texto: "No se pudo leer la percepción del proveedor." }); }
    }

    const cache = new Map<number, ProductoDelSistema | null>();
    const lineas: LineaSobre[] = [];
    const detalle: unknown[] = [];
    const cobrado: number[] = [];
    const bonifLinea: boolean[] = [];   // la línea viene de un renglón «BONIF*» (ver `bonificadosAlPie`)
    const deLinea: { renglon: number; descripcion: string }[] = [];   // qué renglón es cada línea
    const erroneos: Erroneo[] = [];
    const reparto: LineaReparto[] = [];
    const partidos: [LineaSobre, LineaSobre][] = [];   // [primer lote, renglón entero]
    const salas = uso === "venta" ? await salasDeReparto(admin) : new Map<number, Sala>();
    // Las fichas de todos los productos elegidos, de a 6 a la vez, ANTES del
    // bucle: leerlas una por una dentro de él era lo que hacía tardar
    // «Revisar carga» (Bodega, 2026-11-05). El bucle después sólo lee la caché.
    if (uso !== "consumo") {
      const pids = [...new Set(items.map((_, i) => {
        const x = (decisiones[String(i)] ?? {}) as any;
        if (x.servicio === true) return 0;
        const n = Number(x.product_id);
        return x.erroneo === true && !(n > 0) ? PRODUCTO_ERRONEO : n;
      }).filter((n) => Number.isFinite(n) && n > 0))];
      for (let k = 0; k < pids.length; k += 6) {
        await Promise.all(pids.slice(k, k + 6).map(async (pid) => cache.set(pid, await productoDelSistema(cookie, pid))));
      }
    }
    // El descuento al pie de la factura se reparte en el costo de cada renglón.
    // Si ese «descuento» es el valor de los renglones BONIF* (Imberton), no se
    // reparte: esos renglones entran de regalo, en el costo de su producto.
    const dsc = factorDescuentoDeFactura(dte?.resumen, crudos);
    const bonifDoc = bonificadosAlPie(crudos, dte?.resumen);
    // Regalías en nota de crédito (ver `notasDeDescuento`): la compra entra por
    // el CCF MENOS la nota, como la carga Bodega a mano, y cada producto lleva
    // sus regalías (`compra_regalia`). `sin_nota_descuento` la deja fuera si la
    // persona ve que la nota encontrada no es de esta factura.
    const rebajaNota: number[] = new Array(items.length).fill(0);
    const regaloNota: number[] = new Array(items.length).fill(0);
    let resumenCarga = dte?.resumen;
    let notaDescuento: Record<string, unknown> | null = null;
    if (!manual && uso !== "consumo") {
      const notas = await notasDeDescuento(admin, d, totalDelDocumento(dte?.resumen));
      if (notas.length) {
        const n2n = (v: unknown) => Number(v) || 0;
        const gravNota = Math.round(notas.reduce((a, n) => a + n2n(n.resumen?.totalGravada) - n2n(n.resumen?.descuGravada), 0) * 100) / 100;
        const exentaNota = notas.some((n) => n2n(n.resumen?.totalExenta) + n2n(n.resumen?.totalNoSuj) > 0);
        const { data: nv, error: eNv } = await admin.from("compra_regalia").select("codigo_proveedor, compra, regalo").eq("proveedor_nit", d.emisor_nit);
        if (eNv) throw eNv;
        const niveles = new Map((nv ?? []).map((x: any) => [codigoDeRegalia(x.codigo_proveedor), { compra: Number(x.compra), regalo: Number(x.regalo) }]));
        // Sobre las líneas de la FACTURA, no sobre los renglones ya partidos.
        const reng = crudos.map((it) => ({
          codigo: String(it?.codigo ?? ""), cantidad: Number(it?.cantidad), precio: Number(it?.precioUni),
          gravada: Number(it?.ventaGravada ?? 0) * dsc.gravada,
        }));
        // `nota_producto`: la persona marcó que la nota es descuento de una sola
        // línea de la factura (no regalías). Índice de la línea, como `renglon`.
        const np = Number(body?.nota_producto);
        const notaProducto = body?.nota_producto != null && Number.isInteger(np) && np >= 0 && np < reng.length ? np : null;
        const rep = repartirNotaDeDescuento(reng, niveles, gravNota, notaProducto);
        const quiere = body?.sin_nota_descuento !== true;
        const aplicar = quiere && !exentaNota && !rep.excede;
        if (aplicar) {
          // La rebaja de cada línea se reparte entre sus renglones por lo que
          // cobra cada uno; el último se queda con el redondeo.
          const deLaLinea = new Map<number, number[]>();
          items.forEach((it, i) => { const o = Number(it?._origen ?? i); deLaLinea.set(o, [...(deLaLinea.get(o) ?? []), i]); });
          for (const [o, idx] of deLaLinea) {
            const total = rep.rebajas[o] ?? 0, regalo = rep.regalo[o] ?? 0;
            if (!(total > 0) && !(regalo > 0)) continue;
            const pesos = idx.map((i) => Math.max(0, Number(items[i]?.ventaGravada ?? 0)));
            const suma = pesos.reduce((a, b) => a + b, 0) || 1;
            let queda = total;
            // El regalo va en las unidades de cada renglón: un lote se lleva su
            // parte de las cajas; un producto partido (`_parte`), las cajas por
            // las unidades de ese producto que trae cada una. Con lotes sin
            // partir, el último se queda con el redondeo.
            const cantLinea = Number(crudos[o]?.cantidad ?? 0);
            const conParte = idx.some((i) => items[i]?._parte);
            let quedaRegalo = regalo;
            idx.forEach((i, j) => {
              const parte = j === idx.length - 1 ? Math.round(queda * 100) / 100 : Math.round(total * pesos[j] / suma * 100) / 100;
              queda -= parte; rebajaNota[i] = parte;
              const proporcion = cantLinea > 0 ? Number(items[i]?.cantidad ?? 0) / cantLinea : pesos[j] / suma;
              const r = !conParte && j === idx.length - 1 ? quedaRegalo : Math.round(regalo * proporcion * 10000) / 10000;
              quedaRegalo = Math.round((quedaRegalo - r) * 10000) / 10000; regaloNota[i] = Math.round(r * 10000) / 10000;
            });
          }
          resumenCarga = notas.reduce((res, n) => resumenMenosNota(res, n.resumen), dte?.resumen);
        }
        if (quiere && exentaNota) problemas.push({ renglon: null, texto: "La nota de crédito de descuento trae montos exentos y no se sabe repartir. Si no es de esta factura, márcalo en el panel de la nota." });
        if (quiere && !exentaNota && rep.excede) problemas.push({ renglon: null, texto: notaProducto != null
          ? "La nota de crédito de descuento es mayor que lo que cobra ese producto. Elige otro o repártela entre todos."
          : "La nota de crédito de descuento es mayor que lo que cobra la factura. Si no es de esta factura, márcalo en el panel de la nota." });
        notaDescuento = {
          aplicada: aplicar,
          notas: notas.map((n) => ({ document_id: n.id, numero_control: n.numero_control, total: n.monto_total, como: n.como })),
          gravada: gravNota, modo: rep.modo, producto: notaProducto,
          renglones: reng.map((r, i) => ({
            renglon: i, codigo: codigoDeRegalia(r.codigo), descripcion: String(crudos[i]?.descripcion ?? ""),
            cantidad: r.cantidad, precio: r.precio, regalo: rep.regalo[i], rebaja: rep.rebajas[i],
            nivel: niveles.get(codigoDeRegalia(r.codigo)) ?? null,
          })),
          sin_nivel: rep.sinNivel,
        };
      }
    }
    const lotesDe = lectorDeLotes(admin);
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      // Bonificado: el que devuelve el pie (Imberton) o el que se cobra a un
      // centavo (Zablah). Los dos van al costo de su mismo producto.
      const bonifPie = uso !== "consumo" && bonifDoc.has(Number(it?._origen ?? i));
      const esBonif = bonifPie || (uso !== "consumo" && /^\s*BONIF/i.test(String(it?.descripcion ?? "")) && Number(it?.precioUni) > 0 && Number(it?.precioUni) <= 0.01);
      const r: RenglonDoc = {
        descripcion: String(it?.descripcion ?? ""),
        cantidad: Number(it?.cantidad), precio: Number(it?.precioUni),
        descuento: Number(it?.montoDescu ?? 0),
        exento: Number(it?.ventaExenta ?? 0) > 0,
        subtotal: bonifPie ? 0 : Number(it?.ventaGravada ?? 0) * dsc.gravada - rebajaNota[i] + Number(it?.ventaExenta ?? 0) * dsc.exenta + Number(it?.ventaNoSuj ?? 0),
      };
      let dec: Decision;
      if (uso === "consumo") dec = { tipo: "consumo" };
      else if ((decisiones[String(i)] as any)?.servicio === true) {
        // Flete / servicio: entra en la misma compra como SERVICIO, sin producto.
        if ((decisiones[String(i)] as any)?.erroneo === true) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}» no puede ser servicio y producto erróneo a la vez.` });
        }
        dec = { tipo: "servicio" };
      } else {
        const x = decisiones[String(i)] ?? {};
        if ((it as any)?._packPorConfirmar && (x as any).erroneo !== true) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}» es un paquete que cambió desde la última compra. Di qué trae.` });
        }
        if ((it as any)?._packNuevo && (x as any).erroneo !== true) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}» es un pack. Di si se separa o se vende así.` });
        }
        // Error del proveedor: entra igual (la factura lo cobra) y después se
        // pasa a vencidos. Sin producto propio, como el genérico.
        const erroneo = (x as any).erroneo === true;
        const elegido = Number(x.product_id);
        const pid = erroneo && !(elegido > 0) ? PRODUCTO_ERRONEO : elegido;
        if (!Number.isFinite(pid) || pid <= 0) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}» no tiene producto elegido.` });
          detalle.push({ renglon: i, descripcion: r.descripcion, error: "sin producto" });
          continue;
        }
        if (!cache.has(pid)) cache.set(pid, await productoDelSistema(cookie, pid));
        const producto = cache.get(pid);
        if (!producto) {
          problemas.push({ renglon: i, texto: `El producto ${pid} no existe en Bodega.` });
          detalle.push({ renglon: i, descripcion: r.descripcion, error: "producto inexistente" });
          continue;
        }
        dec = {
          tipo: "producto", producto, factor: pid === PRODUCTO_ERRONEO ? 1 : (Number(x.factor) || 1),
          lote: x.lote ?? null, vence: x.vence ?? null,
          venta: pid === PRODUCTO_ERRONEO ? null : (Number((x as any).venta) > 0 ? Number((x as any).venta) : null),
        };
      }
      let res = lineaDelSobre(i, r, dec);
      // Una presentación por precio, mientras se use la caja vieja. La regla
      // entera vive en `presentacionDeLaCompra`; aquí sólo se le pregunta.
      let eleccion: Record<string, unknown> | null = null;
      if (res.linea?.bandera === "PRODUCTO" && dec.tipo === "producto"
        && dec.producto.id !== PRODUCTO_ERRONEO && (decisiones[String(i)] as any)?.erroneo !== true) {
        const e = await presentacionPara(admin, dec, res.linea, (decisiones[String(i)] as any) ?? null, lotesDe);
        eleccion = e.eleccion;
        if (e.problema) problemas.push({ renglon: i, texto: `«${dec.producto.nombre}»: ${e.problema}` });
        if (e.dec !== dec) { dec = e.dec; res = lineaDelSobre(i, r, e.dec); }
      }
      // El renglón de la bonificación no está en la factura: sus avisos van sin
      // número. Y lleva vencimiento: sin él el sistema rechaza la compra entera.
      problemas.push(...((it as any)?._bonifFaltante ? res.problemas.map((x) => ({ ...x, renglon: null })) : res.problemas));
      if ((it as any)?._bonifFaltante && res.linea?.vence === "" && !problemas.some((x) => /bonificaci/.test(x.texto))) {
        problemas.push({ renglon: null, texto: "Escribe cuándo vence la bonificación." });
      }
      // El bonificado lo cobra el renglón y lo devuelve el pie: entra en $0 y
      // `repartirBonificados` le da el costo de su producto.
      if (bonifPie && res.linea && res.linea.bandera === "PRODUCTO") { res.linea.compra = "0.0000"; res.linea.compra_fin = "0.0000"; }
      // Varios lotes en un renglón (2026-11-24): una línea por lote, mismo
      // producto y costo; las unidades suman lo que entra (`partirEnLotes`).
      const pideLotes = (decisiones[String(i)] as any)?.lotes;
      let delRenglon: LineaSobre[] = res.linea ? [res.linea] : [];
      if (res.linea && dec.tipo === "producto" && Array.isArray(pideLotes) && pideLotes.length > 1) {
        if ((decisiones[String(i)] as any)?.erroneo === true) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}» es un producto erróneo: entra en un solo lote.` });
        } else if ((decisiones[String(i)] as any)?.vencidos) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}»: con varios lotes no se manda a vencidos al cargar. Hazlo después desde Bodega.` });
        } else {
          const partido = partirEnLotes(i, r, dec, res.linea, pideLotes);
          problemas.push(...partido.problemas);
          if (partido.lineas) delRenglon = partido.lineas;
        }
      }
      // «Llegaron menos»: la factura entra COMPLETA (la cobraron entera y el
      // libro la lleva así) y lo que falta queda «por llegar». Sólo se anota:
      // lo único que cambia acá es que a las salas no se manda lo que no está.
      const pideLlegaron = (decisiones[String(i)] as any)?.llegaron;
      let llegaron: number | null = null;
      if (res.linea && dec.tipo === "producto" && pideLlegaron != null && pideLlegaron !== "") {
        const entranTodas = Number(res.linea.cant) * (Number(res.linea.unidad) || 1);
        const n = Number(pideLlegaron);
        if ((decisiones[String(i)] as any)?.erroneo === true) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}» es un producto erróneo: no lleva «llegaron menos».` });
        } else if (!Number.isInteger(n) || n < 0 || n >= entranTodas) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}»: llegaron ${pideLlegaron}, y tiene que ser un número entero menor que las ${entranTodas} facturadas.` });
        } else llegaron = n;
      }
      if (res.linea && dec.tipo === "producto" && (decisiones[String(i)] as any)?.erroneo === true) {
        const u = Number(res.linea.unidad) || 1;
        erroneos.push({
          renglon: i, descripcion: r.descripcion, codigo_proveedor: String(it?.codigo ?? "") || null,
          product_id: Number(res.linea.id_producto), es_generico: Number(res.linea.id_producto) === PRODUCTO_ERRONEO,
          unidades: Number(res.linea.cant) * u, costo_unitario: 0,   // después de prorratear los regalos
          linea_idx: lineas.length, numero_lote: res.linea.numero_lote || null,
        });
      }
      // «A vencidos»: el producto BUENO entra con su nombre y algunas o todas
      // sus unidades pasan al área de vencidos (devolución, corto vencimiento,
      // dañado). Mismo camino que el erróneo — `apartarErroneos` — con motivo.
      const pideVencidos = (decisiones[String(i)] as any)?.vencidos;
      let aVencidos = 0;
      if (res.linea && dec.tipo === "producto" && pideVencidos && typeof pideVencidos === "object") {
        const unidad = Number(res.linea.unidad) || 1;
        const entran = Number(res.linea.cant) * unidad;
        const tope = llegaron ?? entran;
        const n = pideVencidos.unidades == null || pideVencidos.unidades === "" ? tope : Number(pideVencidos.unidades);
        const motivo = String(pideVencidos.motivo ?? "");
        const detalleMotivo = String(pideVencidos.detalle ?? "").trim();
        if ((decisiones[String(i)] as any)?.erroneo === true) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}» ya es un producto erróneo: va a vencidos entero, no lleva «A vencidos».` });
        } else if (!MOTIVOS_VENCIDOS[motivo]) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}»: falta el motivo por el que va a vencidos.` });
        } else if (motivo === "otro" && !detalleMotivo) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}»: escribe el motivo por el que va a vencidos.` });
        } else if (!Number.isInteger(n) || n <= 0 || n > tope) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}»: a vencidos van ${pideVencidos.unidades}, y tiene que ser un número entero entre 1 y ${tope}${llegaron != null ? " (las que llegaron)" : ""}.` });
        } else if (Math.abs(n / unidad - Math.round(n / unidad)) > 1e-9) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}»: entra en paquetes de ${unidad}; a vencidos tienen que ir ${unidad}, ${unidad * 2}… (van ${n}).` });
        } else {
          aVencidos = n;
          erroneos.push({
            renglon: i, descripcion: r.descripcion, codigo_proveedor: String(it?.codigo ?? "") || null,
            product_id: Number(res.linea.id_producto), es_generico: false, unidades: n, costo_unitario: 0,
            linea_idx: lineas.length, numero_lote: res.linea.numero_lote || null,
            motivo: motivo === "otro" ? `Otro: ${detalleMotivo.slice(0, 200)}` : MOTIVOS_VENCIDOS[motivo],
          });
        }
      }
      // Lo que va a cada sala: en paquetes de la presentación con que entra, y
      // nunca más de lo que entra. Lo que sobra queda en Bodega.
      const pedidoReparto = (decisiones[String(i)] as any)?.reparto;
      if (res.linea && dec.tipo === "producto" && pedidoReparto && typeof pedidoReparto === "object") {
        if ((decisiones[String(i)] as any)?.erroneo === true) {
          problemas.push({ renglon: i, texto: `«${r.descripcion}» es un producto erróneo. No se traslada a las sucursales.` });
        } else {
          // La pantalla manda UNIDADES (lo mismo que «Cantidad a cargar»); se
          // traslada en la presentación con que entra, así que tienen que ser
          // paquetes completos.
          const unidad = Number(res.linea.unidad) || 1;
          const entran = Number(res.linea.cant) * unidad;
          let suma = 0;
          const cupo = delRenglon.map((l) => Number(l.cant));
          const ordenDeLotes = delRenglon.map((_, j) => j)
            .sort((a, b) => (delRenglon[a].vence || "9999").localeCompare(delRenglon[b].vence || "9999") || a - b);
          for (const [b, v] of Object.entries(pedidoReparto)) {
            const u = Number(v);
            if (!(u > 0)) continue;
            const sala = salas.get(Number(b));
            if (!sala) { problemas.push({ renglon: i, texto: `«${r.descripcion}»: la sucursal ${b} no recibe traslados.` }); continue; }
            const n = u / unidad;
            if (Math.abs(n - Math.round(n)) > 1e-9) {
              problemas.push({ renglon: i, texto: `«${r.descripcion}»: a ${sala.nombre} van ${u} unidades y entra en paquetes de ${unidad}.` });
              continue;
            }
            suma += u;
            // Con varios lotes, a cada sala sale primero el que vence antes.
            let faltan = Math.round(n);
            for (const j of ordenDeLotes) {
              if (faltan <= 0) break;
              const toma = Math.min(faltan, cupo[j]);
              if (toma <= 0) continue;
              cupo[j] -= toma; faltan -= toma;
              const lj = delRenglon[j];
              reparto.push({
                linea_idx: lineas.length + j, renglon: i, descripcion: r.descripcion, branch_id: sala.branch_id, erp_product_id: Number(lj.id_producto),
                id_presentacion: String(lj.id_presentacion), unidad, paquetes: toma,
                compra: String(lj.compra), venta: String(lj.venta), vence: lj.vence === "NULL" ? "" : String(lj.vence ?? ""),
                vence_pendiente: lj.vence === "", numero_lote: lj.numero_lote || null,
              });
            }
          }
          const extra = aVencidos ? ` y ${aVencidos} a vencidos` : "";
          if (suma + aVencidos > entran + 1e-9) problemas.push({ renglon: i, texto: `«${r.descripcion}»: van ${suma} a sucursales${extra}, y entran ${entran}.` });
          else if (llegaron != null && suma + aVencidos > llegaron + 1e-9) {
            problemas.push({ renglon: i, texto: `«${r.descripcion}»: van ${suma} a sucursales${extra}, y sólo llegaron ${llegaron}.` });
          }
        }
      }
      const deSuProducto = esBonif || (!(it as any)?._bonifFaltante && regaloDeSuProducto(res.linea, d.emisor_nit));
      if (delRenglon.length === 1) { lineas.push(delRenglon[0]); cobrado.push(Number(r.subtotal) || 0); bonifLinea.push(deSuProducto); deLinea.push({ renglon: i, descripcion: r.descripcion }); }
      else if (delRenglon.length > 1) {
        // Lo cobrado se reparte por unidades; el último lote se queda con el redondeo.
        const total = Number(r.subtotal) || 0, todas = delRenglon.reduce((a, l) => a + Number(l.cant), 0);
        let queda = total;
        delRenglon.forEach((l, j) => {
          const parte = j === delRenglon.length - 1 ? queda : Math.round(total * Number(l.cant) / todas * 100) / 100;
          queda -= parte;
          if (bonifPie) { l.compra = "0.0000"; l.compra_fin = "0.0000"; }
          lineas.push(l); cobrado.push(parte); bonifLinea.push(deSuProducto); deLinea.push({ renglon: i, descripcion: `${r.descripcion} (lote ${j + 1})` });
        });
        partidos.push([delRenglon[0], res.linea!]);
      }
      // Lo que el registro de compras necesita y la línea del sistema no dice:
      // el precio de lista, los dos descuentos y si el renglón venía de regalo
      // (se mira ANTES de repartirle costo, que es cuando todavía vale $0).
      detalle.push({
        renglon: i, descripcion: r.descripcion, linea: res.linea, ...(res.detalle ?? {}),
        codigo_proveedor: String(it?.codigo ?? "").trim() || null,
        precio_lista: Number.isFinite(r.precio) ? r.precio : null,
        descuento_renglon: r.descuento || 0,
        descuento_pie_pct: Math.round((1 - (r.exento ? dsc.exenta : dsc.gravada)) * 1e4) / 100,
        rebaja_nota: rebajaNota[i] || null, regalo_nota: regaloNota[i] || null,
        // Factura o sujeto excluido: su costo ya trae el IVA (`costoConIva`).
        iva_incluido: documentoConIvaIncluido(tipoDoc),
        regalo: !!res.linea && res.linea.bandera === "PRODUCTO" && Number(res.linea.compra) === 0,
        llegaron,
        // El sistema sólo recibe el lote de un regulado; el registro lo guarda siempre.
        lote_leido: dec.tipo === "producto" ? (String(dec.lote ?? "").trim() || null) : null,
        lotes: delRenglon.length > 1
          ? delRenglon.map((l, j) => ({ lote: String(pideLotes[j]?.lote ?? "").trim() || null, vence: l.vence === "NULL" || !l.vence ? null : l.vence, unidades: Number(l.cant) * (Number(l.unidad) || 1),
              // La viñeta impresa de este lote; sin escribir, la del renglón.
              vineta: Number(pideLotes[j]?.venta) > 0 ? Number(pideLotes[j].venta) : (Number(l.venta) > 0 ? Number(l.venta) : null) }))
          : null,
        eleccion,
      });
    }

    const bonificados = repartirBonificados(lineas, cobrado, bonifLinea);
    const regalos = bonificados + repartirRegalos(lineas, cobrado);
    // La línea del renglón entero (la que lee la revisión) lleva el costo de sus lotes.
    for (const [lote1, entera] of partidos) { entera.compra = lote1.compra; entera.compra_fin = lote1.compra_fin; }
    // El costo que viaja a la sala y el del erróneo, ya con los regalos
    // prorrateados: capturado antes, un promocional iba a $0 y los pagados caros.
    for (const e of erroneos) {
      const l = lineas[e.linea_idx!];
      e.costo_unitario = Math.round((Number(l.compra) / (Number(l.unidad) || 1)) * 1e4) / 1e4;
    }
    for (const rp of reparto) rp.compra = String(lineas[rp.linea_idx!].compra);
    const armado = totalesDelSobre(lineas, tipoDoc, tasa);
    const totalDoc = totalDelDocumento(resumenCarga);
    const diferencia = totalDoc == null ? null : Math.round((Number(armado.total) - totalDoc) * 100) / 100;
    // Lo que viaja en el encabezado: los montos del documento cuando la
    // diferencia es de redondeo y todos los renglones están armados (ver
    // `encabezadoDelDocumento`). Con una diferencia de verdad queda lo armado
    // y la revisión de abajo frena.
    const tot = lineas.length === items.length ? encabezadoDelDocumento(armado, resumenCarga, totalDoc, TOLERANCIA) : armado;
    if (diferencia == null) problemas.push({ renglon: null, texto: "La factura no trae su total." });
    // Sólo con TODOS los renglones armados: con uno sin producto el total
    // sale corto por construcción, y decirlo repite el problema de arriba.
    else if (lineas.length === items.length && Math.abs(diferencia) > TOLERANCIA) {
      problemas.push({
        renglon: null,
        texto: `El total armado ($${tot.total}) no cuadra con el de la factura ($${totalDoc!.toFixed(2)}): ${diferencia > 0 ? "sobran" : "faltan"} $${Math.abs(diferencia).toFixed(2)}.`,
        // Qué puede ser: la persona no tiene cómo saberlo mirando dos totales.
        pistas: pistasDeDiferencia({
          diferencia, tasaPercepcion: tasa, tipoDoc, resumen: resumenCarga,
          hayRegalos: regalos > 0,
          carga: {
            gravada: Number(tot.sumas_sin_iva), exenta: Number(tot.venta_exenta),
            iva: Number(tot.iva), percepcion: Number(tot.total_percepcion),
          },
          renglones: lineas.map((l, k) => ({
            ...deLinea[k],
            armado: Math.round(Number(l.compra_fin) * Number(l.cant) * 100) / 100,
            cobrado: Math.round((cobrado[k] ?? 0) * 100) / 100,
          })),
        }),
      });
    }

    // Cargada a mano con el NÚMERO DE CONTROL (65 de 1,013 desde agosto) o
    // con su correlativo solo: además mismo proveedor y mismo total. Qué
    // número identifica y cuál es el prefijo común del emisor lo decide
    // `coincideConControl` (2026-11-04: el prefijo de puros ceros daba por
    // registrada una factura en 14 compras y no veía la verdadera).
    if (!manual && d.numero_control && erpProveedor && totalDoc != null) {
      const { data: pc, error: ePc } = await admin.from("purchase_receipts")
        .select("erp_purchase_id, documento_numero, total, estado, fecha")
        .eq("erp_supplier_id", erpProveedor).gte("total", totalDoc - 0.05).lte("total", totalDoc + 0.05);
      if (ePc) throw ePc;
      const ya = (pc ?? []).filter((r: any) => {
        if ((r.estado ?? "") === "anulada") return false;
        const como = coincideConControl(String(d.numero_control), String(r.documento_numero ?? ""));
        return como === "control" || como === "correlativo"
          || (como === "prefijo" && fechaCercana(String(d.fecha_emision ?? ""), String(r.fecha ?? "")));
      });
      if (ya.length) problemas.push({ renglon: null, texto: `Ya está registrada con su número de control (compra ${ya.map((r: any) => r.erp_purchase_id).join(", ")}).` });
    }

    const estanteBodega = await ubicacionDeBodega(admin, false);
    if (!estanteBodega) problemas.push({ renglon: null, texto: "No se conoce la ubicación de Bodega donde entra la compra." });
    const sobre = {
      process: "insert", datos: "", json_arr: JSON.stringify(lineas), cuantos: 0,
      // La fecha de EMISIÓN del documento (usuario, 2026-10-29). El sistema
      // la devuelve como `documento.fecha_emision` y el libro de compras va
      // por ella. Bodega venía poniendo el día de la carga —el default del
      // formulario: 688 de 710 compras desde agosto, 1 a 7 días después—, lo
      // que corre la factura de mes cuando llega a fin de mes.
      total: tot.total, fecha: String(d.fecha_emision).slice(0, 10),
      concepto: uso === "consumo" ? "COMPRA PARA CONSUMO" : "COMPRA DE PRODUCTO",
      destino: String(estanteBodega ?? ""), proveedor: String(erpProveedor ?? ""),
      // El código COMPLETO (usuario, 2026-10-29). Ojo: el sistema hoy guarda
      // 20 caracteres —616 de 710 compras desde septiembre miden exactamente
      // 20, ninguna más—, o sea que probablemente lo recorte; por eso la
      // verificación compara por el comienzo y no por igualdad.
      tipo_doc: tipoDoc, numero_doc: cod,
      // `subtotal` viaja VACÍO: el formulario lo lee de `#subtotal`, que no
      // existe en la página, y jQuery lo manda como cadena vacía.
      sumas_sin_iva: tot.sumas_sin_iva, subtotal: "", iva: tot.iva,
      venta_exenta: tot.venta_exenta, total_percepcion: tot.total_percepcion,
      // `id_compra` va en "0", como el campo oculto `id_compra_g` del
      // formulario. Vacío, el sistema arma consultas que terminan en `=` y
      // revienta con «error in your SQL syntax near ''» — fue la primera
      // prueba real (29-oct, C. Imberton): no se creó ninguna compra.
      dias_credito: diasCredito ?? 0, id_compra: "0", total_renta_retenida: "0.00",
      json_imp_arr: [],
      // Consumo: Gasto de administración. Venta: Costo, costo interno — lo que
      // el propio formulario pone solo al elegir «Gravada».
      tipo_operacion: "1",
      clasificacion: uso === "consumo" ? "2" : "1",
      tipo_costo_gasto: uso === "consumo" ? "2" : "5",
      total_fovial: 0, total_cotrans: 0,
      // Un papel es DOCUMENTO IMPRESO (1) y lleva su serie; un DTE, 4, y su
      // «número de serie» es el SELLO DE RECEPCIÓN de Hacienda (lo mismo que
      // pide el anexo). Iba vacío: las 70 compras cargadas desde el portal hasta
      // el 6-nov quedaron sin sello en el sistema, mientras que las cargadas a
      // mano lo llevan (215 de 247, todas iguales al del documento).
      clase_documento_tributario: manual ? "1" : "4",
      numero_serie: manual ? (manual.serie ?? "") : (sello ?? ""),
    };

    // Los totales lado a lado, para que la persona los compare con la factura
    // y no sólo vea «cuadra»: lo que dice el documento contra lo que se carga.
    const res = resumenCarga ?? {};
    const n2 = (v: unknown) => (v == null || v === "" ? null : Math.round(Number(v) * 100) / 100);
    const ivaDoc = Array.isArray(res.tributos)
      ? res.tributos.filter((t: any) => String(t?.codigo) === "20").reduce((a: number, t: any) => a + Number(t?.valor ?? 0), 0)
      : null;
    const totales = {
      documento: {
        // Lo gravado DESPUÉS del descuento al pie, que es lo que se carga.
        // En factura (COF/FSE) el IVA va dentro del precio y la carga no lo
        // lleva aparte: compararlo daba una diferencia que no existe.
        ...montosDelDocumento(res, tipoDoc === "CCF" ? Number(ivaDoc ?? res.totalIva ?? 0) : null),
        descuento: n2(res.totalDescu), iva: tipoDoc === "CCF" ? n2(ivaDoc ?? res.totalIva) : null, retencion: n2(Number(res.ivaRete1 ?? 0) + Number(res.reteRenta ?? 0)),
        total: totalDoc,
      },
      carga: {
        gravada: n2(tot.sumas_sin_iva), exenta: n2(tot.venta_exenta), descuento: null,
        iva: n2(tot.iva), percepcion: n2(tot.total_percepcion), retencion: null,
        total: n2(tot.total),
      },
    };

    problemas.push(...unSoloRegular(detalle, PRODUCTO_ERRONEO));
    const precios = uso === "venta" ? await preciosDeLaCarga(admin, detalle) : [];
    const { preparar, problemas: noSePuede } = await presentacionesPorPreparar(admin, detalle, precios);
    problemas.push(...noSePuede);
    const revision = { regalos, bonificados, totales, nota_descuento: notaDescuento, precios, preparar,
      problemas, listo: problemas.length === 0,
      total_documento: totalDoc, total_armado: Number(tot.total),
      diferencia: totalDoc == null ? null : Math.round((Number(tot.total) - totalDoc) * 100) / 100,
      percepcion_proveedor: tasa, renglones: detalle, erroneos, reparto,
      // El sello con que se va a cargar: puede haberse leído recién del PDF, y la
      // cabecera del documento (que sale de leer-dte-json, antes) no lo sabe.
      sello,
    };
    if (enviar) return responder(await enviarCompra(admin, {
      cookie, documentId, manualId, cargaId: Number(body?.carga_id), sobre, revision, lineas, erpProveedor: erpProveedor!,
      quien: quien.id, emisor: { nit: d.emisor_nit, nombre: d.emisor_nombre },
      numeroControl: d.numero_control ?? null, totalDoc,
    }));

    const { data: fila, error: eI } = await admin.from("compra_carga").insert({
      document_id: documentId, manual_id: manualId, estado: "simulada", uso, sobre, revision, creado_por: quien.id,
    }).select("id").single();
    if (eI) throw eI;

    return responder({ simulacro: true, carga_id: fila.id, sobre, revision });
  } catch (e: any) {
    console.error("[cargar-compra-erp]", e?.message ?? e);
    // Un envío que falla ANTES de tomar la carga (típico: el inicio de sesión
    // del sistema se corta, 2026-11-06 doc 7364) no mandó nada. Decirlo como
    // «no se sabe si entró» asustaba sin motivo y además pintaba la dirección
    // del sistema en pantalla. Lo que decide es la fila: si sigue `simulada`,
    // nadie la tomó y no salió nada.
    if (cuerpo?.enviar === true && Number(cuerpo?.carga_id) > 0) {
      const { data: c, error: eC } = await admin.from("compra_carga").select("estado").eq("id", Number(cuerpo.carga_id)).maybeSingle();
      if (eC) console.error("[cargar-compra-erp] leer la carga tras el fallo:", eC.message);
      if (!eC && c?.estado === "simulada") {
        return responder({ enviada: false, error: "No se pudo conectar con Bodega y no se mandó nada. Inténtalo de nuevo en un momento." });
      }
      return responder({ enviada: null, error: "Se cortó la conexión con Bodega a medio camino." }, 500);
    }
    return responder({ error: e?.message ?? String(e) }, 500);
  }
});
