// ficha-producto — crear productos y cambiar TODOS sus datos desde el portal
// (2026-12-07, `docs/PLAN-FICHA-DE-PRODUCTO-2026-12-07.md`).
//
// Decisiones del usuario:
//   - Lo hacen directo quienes tienen `productos_editar_datos` (los mismos
//     cargos que cambian precios). Leer pide `productos`.
//   - Varios códigos de barra por producto: el principal vive en la ficha del
//     ERP (`products.codigo_barras`), los demás en `producto_codigos`.
//   - La categoría es la del portal (`products.tipo_medicamento`); la del ERP
//     está en desuso y se reenvía como esté.
//   - Mientras `erp_conectado('catalogo')`, todo se escribe primero en el ERP
//     (`_shared/erp-ficha.ts`, que relee y compara) y recién después en el
//     espejo del portal. En la 3.0 sólo el portal.
//
// Acciones (POST, con sesión):
//   { accion: "opciones" }                                → listas para los selectores
//   { accion: "ver", product_id }                         → la ficha completa
//   { accion: "revisar", product_id?, datos }             → problemas y duplicados, sin escribir
//   { accion: "guardar", product_id, datos }              → cambia los datos
//   { accion: "crear", datos }                            → da de alta el producto
//   { accion: "presentacion_agregar", product_id, presentacion }
//   { accion: "presentacion_ocultar", product_id, id_prp, ocultar }
//   { accion: "codigo_agregar", product_id, codigo, id_presentacion?, nota? }
//   { accion: "codigo_quitar", product_id, id }
//
// Va con verify_jwt (la llama sólo el navegador).

import { createClient } from "npm:@supabase/supabase-js@2";
import { type ClienteAdmin, getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser } from "../_shared/security.ts";
import { login as entrarAlSistema } from "../_shared/erp-dte.ts";
import { type Ficha, fijarPreciosDeProducto, leerFichaDe } from "../_shared/erp-regulado.ts";
import {
  agregarPresentacion, codigoSeguro, crearProductoCompleto, editarFicha, ErrorCreadoSinVerificar, numerarAlta,
  ocultarPresentacion, opcionesDeFicha, type ProductoNuevo, textoSeguro,
} from "../_shared/erp-ficha.ts";
import { guardarCopiaDeFicha } from "../_shared/ficha-copia.ts";
import { calcularPrecios, completarCostos, LISTAS, LISTAS_CON_REGLA, type Precios, type Regla, reglaDesdeErp, revisarPrecios } from "../_shared/precios.ts";

type Admin = ClienteAdmin;

const json = (req: Request, status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...getCorsHeaders(req), "Content-Type": "application/json" } });

class ErrorUsuario extends Error {
  constructor(msg: string, readonly status = 400) { super(msg); }
}

async function erpConectado(admin: Admin): Promise<boolean> {
  const { data, error } = await admin.rpc("erp_conectado", { p_circuito: "catalogo" });
  if (error) throw new Error(`leer el interruptor: ${error.message}`);
  return data !== false;
}

// ── Lo que viaja hacia y desde la pantalla ─────────────────────────────────

/** Los datos editables, con los nombres de la pantalla. */
interface Datos {
  nombre: string; barcode: string; marca: string; composicion: string;
  laboratorio: string; proveedor: string;
  exento: boolean; perecedero: boolean; decimal: boolean; regulado: boolean; antibiotico: boolean; activo: boolean;
  presentaciones?: { id_prp: string; descripcion: string; costo: number; barcode: string }[];
}

const deFicha = (f: Ficha) => ({
  id: f.id, nombre: f.nombre, barcode: f.barcode, marca: f.marca, composicion: f.composicion,
  laboratorio: f.laboratorio, proveedor: f.proveedor, categoria_erp: f.categoria,
  exento: f.exento, perecedero: f.perecedero, decimal: f.decimal, regulado: f.regulado,
  antibiotico: f.antibiotico, activo: f.activo,
  descuentos: f.descuentos,
  presentaciones: f.presentaciones.filter((p) => p.exis).map((p) => ({
    id_prp: p.id_prp, id_presentacion: Number(p.id_pp), descripcion: p.des, unidades: Number(p.unidad),
    costo: Number(p.costo), barcode: p.bar, precios: p.precios.map(Number), oculta: p.oculta,
  })),
});

function limpiar(d: any): Datos {
  const t = (k: string, campo: string, max = 120) => textoSeguro(campo, d?.[k] ?? "", max);
  const b = (k: string) => d?.[k] === true;
  const out: Datos = {
    nombre: t("nombre", "Nombre").toUpperCase(), barcode: codigoSeguro(d?.barcode ?? ""),
    marca: t("marca", "Marca", 60).toUpperCase(),
    composicion: String(d?.composicion ?? "").trim().slice(0, 600),
    laboratorio: String(d?.laboratorio ?? ""), proveedor: String(d?.proveedor ?? ""),
    exento: b("exento"), perecedero: b("perecedero"), decimal: b("decimal"),
    regulado: b("regulado"), antibiotico: b("antibiotico"), activo: d?.activo !== false,
  };
  if (Array.isArray(d?.presentaciones)) {
    out.presentaciones = d.presentaciones.map((p: any) => ({
      id_prp: String(p.id_prp), descripcion: textoSeguro("Descripción", p.descripcion ?? "", 40).toUpperCase(),
      costo: Number(p.costo), barcode: codigoSeguro(p.barcode ?? ""),
    }));
  }
  return out;
}

/** Lo que falta o está mal, en palabras de la pantalla. */
function problemasDe(d: Datos, opciones?: { laboratorios: { value: string }[]; proveedores: { value: string }[] }): string[] {
  const p: string[] = [];
  if (d.nombre.length < 4) p.push("El nombre es muy corto.");
  if (!d.laboratorio) p.push("Falta el laboratorio.");
  if (opciones && d.laboratorio && !opciones.laboratorios.some((o) => o.value === d.laboratorio)) p.push("Ese laboratorio no está en la lista.");
  if (opciones && d.proveedor && !opciones.proveedores.some((o) => o.value === d.proveedor)) p.push("Ese proveedor no está en la lista.");
  if (d.barcode && !/^\d{8,14}$/.test(d.barcode)) p.push("El código de barras principal va de 8 a 14 números.");
  for (const x of d.presentaciones ?? []) if (!(x.costo >= 0)) p.push(`El costo de ${x.descripcion} no es válido.`);
  return p;
}

/** Productos que ya usan ese nombre o alguno de esos códigos. */
async function duplicados(admin: Admin, productId: number | null, nombre: string, codigos: string[]) {
  const iguales: { id: number; nombre: string; por: string }[] = [];
  const parecidos: { id: number; nombre: string }[] = [];
  const { data: cmp, error } = await admin.rpc("producto_alta_iguales", { p_nombre: nombre, p_barcode: codigos[0] || null });
  if (error) throw new Error(`buscar iguales: ${error.message}`);
  for (const x of cmp?.iguales ?? []) if (x.id !== productId) iguales.push({ id: x.id, nombre: x.nombre, por: x.por });
  for (const x of cmp?.parecidos ?? []) if (x.id !== productId) parecidos.push({ id: x.id, nombre: x.nombre });
  const cods = [...new Set(codigos.filter(Boolean).map((c) => c.toUpperCase()))];
  if (cods.length) {
    // Uno por código (son pocos), con tope: un código repetido en el catálogo
    // basta con verlo una vez.
    for (const cod of cods.slice(0, 20)) {
      const [a, b] = await Promise.all([
        admin.from("products").select("id, nombre").eq("codigo_barras", cod).limit(5),
        admin.from("producto_codigos").select("product_id, products(nombre)").ilike("codigo", cod).limit(5),
      ]);
      if (a.error) throw new Error(`buscar códigos: ${a.error.message}`);
      if (b.error) throw new Error(`buscar códigos: ${b.error.message}`);
      for (const x of a.data ?? []) if (x.id !== productId && !iguales.some((i) => i.id === x.id))
        iguales.push({ id: x.id, nombre: x.nombre, por: `código ${cod}` });
      for (const x of b.data ?? []) if (x.product_id !== productId && !iguales.some((i) => i.id === x.product_id))
        iguales.push({ id: x.product_id, nombre: (x as any).products?.nombre ?? "", por: `código ${cod}` });
    }
  }
  return { iguales, parecidos: parecidos.slice(0, 8) };
}

/** El espejo del portal después de que el ERP aceptó (o, en la 3.0, solo). */
async function alEspejo(admin: Admin, crudo: Ficha) {
  const f = deFicha(crudo);
  const { error } = await admin.from("products").update({
    nombre: f.nombre, codigo_barras: f.barcode || null, laboratorio_id: Number(f.laboratorio.value) || null,
    es_antibiotico: f.antibiotico, regulado: f.regulado, perecedero: f.perecedero,
    // Con la misma regla de la copia de cada 10 min (`sync-products`): activo
    // y con alguna presentación visible. Si no, la copia lo anotaría como un
    // cambio hecho fuera del portal (`catalogo_fuera_del_portal_json`).
    activo: f.activo && (f.presentaciones.length === 0 || f.presentaciones.some((p) => !p.oculta)),
  }).eq("id", f.id);
  if (error) throw new Error(`actualizar el producto: ${error.message}`);
  await guardarExtra(admin, crudo);
}

/** La copia de la ficha (datos de más y cada presentación con su clave). Que
 *  falle no frena lo que el usuario pidió: queda en el log. */
async function guardarExtra(admin: Admin, f: Ficha) {
  try { await guardarCopiaDeFicha(admin, f); }
  catch (e) { console.error("ficha-producto: copia", (e as Error).message); }
}

async function codigosDe(admin: Admin, productId: number) {
  const { data, error } = await admin.from("producto_codigos")
    .select("id, codigo, id_presentacion, origen, nota, created_at").eq("product_id", productId).order("id");
  if (error) throw new Error(`leer códigos: ${error.message}`);
  return data ?? [];
}

/** Los números de tipo de la caja con su nombre (unos 240). */
async function tiposDelSistema(admin: Admin): Promise<{ erp_id: number; nombre_erp: string }[]> {
  const { data, error } = await admin.from("presentacion_tipo_erp").select("erp_id, nombre_erp").limit(900);
  if (error) throw new Error(`leer los tipos: ${error.message}`);
  return data ?? [];
}

/** Los 7 precios de una presentación nueva: Regular y la regla de la ficha. */
function preciosNuevos(regular: number, regla: Regla): number[] {
  const base = Object.fromEntries(LISTAS.map((l) => [l, regular])) as Precios;
  base.precio_7 = 0;
  const p = calcularPrecios(regular, regla, base);
  if (regla.premium == null) p.premium = p.mayoreo;   // Premium no se usa
  return LISTAS.map((l) => p[l]);
}

/**
 * Las listas que quedan debajo del costo en presentaciones que se están creando.
 * Es la misma regla de `precios-catalogo`: ningún precio deja pérdida.
 */
function listasConPerdida(pres: { descripcion: string; factor: number; costo: number; precios: number[] }[], costoUnidad?: number): string[] {
  const conCosto = completarCostos(pres, costoUnidad).map((p, i) => ({
    id_presentacion: i, descripcion: p.descripcion, factor: p.factor, costo: p.costo,
    precios: Object.fromEntries(LISTAS.map((l, k) => [l, p.precios[k]])) as Precios,
  }));
  return revisarPrecios(conCosto).filter((h) => h.nivel === "bloquea").map((h) => h.mensaje);
}

const reglaDeFicha = (f: Ficha): Regla => {
  const r = reglaDesdeErp(f.descuentos);
  for (const l of LISTAS_CON_REGLA) if (r[l] === undefined) r[l] = null;
  return r;
};

// ── Manejador ──────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: getCorsHeaders(req) });
  if (req.method !== "POST") return json(req, 405, { error: "método no permitido" });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  let cuerpo: any;
  try { cuerpo = await req.json(); } catch { return json(req, 400, { error: "cuerpo inválido" }); }

  try {
    const empleado = await requireActiveEmployeeUser(req, admin);
    if (!empleado) return json(req, 401, { error: "Sesión inválida o empleado inactivo" });
    const accion = String(cuerpo?.accion ?? "");
    const escribe = !["opciones", "ver", "revisar"].includes(accion);
    const permiso = await permisoDeModulo(admin, empleado.id, escribe ? "productos_editar_datos" : "productos", "can_view");
    if (permiso.roto) return json(req, 503, { error: permiso.roto });
    if (!permiso.puede) return json(req, 403, { error: "No tienes permiso para cambiar los datos de productos." });

    const conectado = await erpConectado(admin);
    const productId = Number(cuerpo?.product_id);
    const conId = () => { if (!Number.isInteger(productId) || productId <= 0) throw new ErrorUsuario("Falta el producto."); };
    let cookie: string | null = null;
    const sistema = async () => (cookie ??= await entrarAlSistema());

    if (accion === "opciones") {
      const [o, cats] = await Promise.all([
        opcionesDeFicha(await sistema()),
        admin.from("product_categories").select("id, nombre").order("nombre"),
      ]);
      if (cats.error) throw new Error(`leer categorías: ${cats.error.message}`);
      return json(req, 200, {
        laboratorios: o.laboratorios, proveedores: o.proveedores, presentaciones: o.presentaciones,
        categorias: cats.data ?? [], erp_conectado: conectado,
      });
    }

    if (accion === "ver") {
      conId();
      if (!conectado) throw new ErrorUsuario("Con el sistema desconectado, los datos se leen del catálogo.", 409);
      const crudo = await leerFichaDe(await sistema(), productId);
      await guardarExtra(admin, crudo);
      const f = deFicha(crudo);
      return json(req, 200, { ficha: f, codigos: await codigosDe(admin, productId), erp_conectado: conectado });
    }

    if (accion === "revisar") {
      const d = limpiar(cuerpo?.datos);
      const id = Number.isInteger(productId) && productId > 0 ? productId : null;
      const codigos = [d.barcode, ...(d.presentaciones ?? []).map((p) => p.barcode), ...((cuerpo?.datos?.codigos_extra ?? []) as string[])];
      return json(req, 200, { problemas: problemasDe(d), ...(await duplicados(admin, id, d.nombre, codigos)) });
    }

    if (!conectado) throw new ErrorUsuario("Todavía no se pueden cambiar datos con el sistema desconectado.", 409);

    if (accion === "guardar") {
      conId();
      const d = limpiar(cuerpo?.datos);
      const prob = problemasDe(d);
      if (prob.length) throw new ErrorUsuario(prob.join(" "));
      const dup = await duplicados(admin, productId, d.nombre, [d.barcode, ...(d.presentaciones ?? []).map((p) => p.barcode)]);
      if (dup.iguales.length)
        throw new ErrorUsuario(`Ya existe: ${dup.iguales.map((x) => `${x.nombre} (${x.por})`).join(", ")}.`, 409);
      const { antes, despues } = await editarFicha(await sistema(), productId, (f) => {
        Object.assign(f, {
          nombre: d.nombre, barcode: d.barcode, marca: d.marca, composicion: d.composicion,
          exento: d.exento, perecedero: d.perecedero, decimal: d.decimal, regulado: d.regulado,
          antibiotico: d.antibiotico, activo: d.activo,
        });
        f.laboratorio = { ...f.laboratorio, value: d.laboratorio };
        f.proveedor = { ...f.proveedor, value: d.proveedor };
        for (const p of d.presentaciones ?? []) {
          const x = f.presentaciones.find((y) => y.exis && y.id_prp === p.id_prp);
          if (!x) throw new ErrorUsuario("Una presentación ya no está en los datos del producto. Vuelve a abrirlo.", 409);
          x.des = p.descripcion; x.bar = p.barcode;
          if (Number.isFinite(p.costo)) x.costo = p.costo.toFixed(4);
        }
        return f;
      });
      const f = deFicha(despues);
      await alEspejo(admin, despues);
      return json(req, 200, { ficha: f, cambio: JSON.stringify(deFicha(antes)) !== JSON.stringify(f) });
    }

    if (accion === "presentacion_agregar") {
      conId();
      const p = cuerpo?.presentacion ?? {};
      const regular = Number(p.regular);
      if (!(regular > 0)) throw new ErrorUsuario("Pon el precio Regular de la presentación.");
      if (Number(p.costo) > 0 && regular <= Number(p.costo)) throw new ErrorUsuario("El Regular tiene que ser mayor que el costo.");
      const c = await sistema();
      if (p.barcode) {
        const dup = await duplicados(admin, productId, "", [codigoSeguro(p.barcode)]);
        const otro = dup.iguales.find((x) => x.por.startsWith("código"));
        if (otro) throw new ErrorUsuario(`Ese código ya es de ${otro.nombre}.`, 409);
      }
      const { ficha, idPp, idPrp, precios } = await agregarPresentacion(c, productId, {
        idPp: Number(p.id_presentacion), descripcion: String(p.descripcion ?? "").toUpperCase(),
        unidades: Number(p.unidades), costo: Number(p.costo) || 0, barcode: p.barcode ?? "",
      }, (f) => {
        const precios = preciosNuevos(regular, reglaDeFicha(f));
        // Sin costo escrito, se compara con el que ya tiene el producto.
        const otra = f.presentaciones.find((x) => Number(x.costo) > 0 && Number(x.unidad) > 0);
        const [perdida] = listasConPerdida([
          { descripcion: String(p.descripcion ?? "").toUpperCase(), factor: Number(p.unidades), costo: Number(p.costo) || 0, precios },
        ], otra ? Number(otra.costo) / Number(otra.unidad) : undefined);
        if (perdida) throw new ErrorUsuario(perdida);
        return precios;
      }, await tiposDelSistema(admin));
      const f2 = await fijarPreciosDeProducto(c, productId, [{ idPp, idPrp, precios }]);
      const fin = f2 ?? ficha;
      await guardarExtra(admin, fin);
      return json(req, 200, { ficha: deFicha(fin) });
    }

    if (accion === "presentacion_ocultar") {
      conId();
      const f = await ocultarPresentacion(await sistema(), productId, String(cuerpo?.id_prp ?? ""), cuerpo?.ocultar !== false);
      await guardarExtra(admin, f);
      return json(req, 200, { ficha: deFicha(f) });
    }

    if (accion === "codigo_agregar") {
      conId();
      const codigo = codigoSeguro(cuerpo?.codigo ?? "");
      if (!codigo) throw new ErrorUsuario("Escribe o escanea el código.");
      const dup = await duplicados(admin, productId, "", [codigo]);
      const otro = dup.iguales.find((x) => x.por.startsWith("código"));
      if (otro) throw new ErrorUsuario(`Ese código ya es de ${otro.nombre}.`, 409);
      const { error } = await admin.from("producto_codigos").insert({
        product_id: productId, codigo, id_presentacion: cuerpo?.id_presentacion ?? null,
        origen: cuerpo?.id_presentacion ? "presentacion" : "portal",
        nota: cuerpo?.nota ? String(cuerpo.nota).slice(0, 120) : null, creado_por: empleado.id,
      });
      if (error) {
        if (error.code === "23505") throw new ErrorUsuario("Ese código ya está agregado.", 409);
        throw new Error(`guardar el código: ${error.message}`);
      }
      return json(req, 200, { codigos: await codigosDe(admin, productId) });
    }

    if (accion === "codigo_quitar") {
      conId();
      const { error } = await admin.from("producto_codigos").delete().eq("id", Number(cuerpo?.id)).eq("product_id", productId);
      if (error) throw new Error(`quitar el código: ${error.message}`);
      return json(req, 200, { codigos: await codigosDe(admin, productId) });
    }

    if (accion === "crear") {
      const d = limpiar(cuerpo?.datos);
      const pres = Array.isArray(cuerpo?.datos?.presentaciones_nuevas) ? cuerpo.datos.presentaciones_nuevas : [];
      if (!pres.length) throw new ErrorUsuario("Agrega al menos una presentación.");
      const c = await sistema();
      const o = await opcionesDeFicha(c);
      const prob = problemasDe(d, o);
      const regla: Regla = {};
      for (const l of LISTAS_CON_REGLA) {
        const v = cuerpo?.datos?.regla?.[l];
        regla[l] = v == null || v === "" ? null : Number(v);
        if (regla[l] != null && !(regla[l]! >= 0 && regla[l]! < 100)) prob.push("Un % de descuento no es válido.");
      }
      const tipos = await tiposDelSistema(admin);
      const numeradas = numerarAlta(pres.map((p: any) => {
        const regular = Number(p.regular), costo = Number(p.costo);
        if (!(regular > 0)) prob.push(`Falta el Regular de ${p.descripcion}.`);
        if (costo > 0 && regular <= costo) prob.push(`El Regular de ${p.descripcion} no cubre el costo.`);
        const precios = preciosNuevos(regular, regla);
        return {
          idPp: Number(p.id_presentacion), descripcion: String(p.descripcion ?? "").toUpperCase(),
          unidades: Number(p.unidades), costo: costo || 0, barcode: codigoSeguro(p.barcode ?? ""),
          precios,
        };
      }) as ProductoNuevo["presentaciones"], tipos);
      const presentaciones = numeradas.presentaciones;
      prob.push(...numeradas.problemas);
      if (!prob.length) prob.push(...listasConPerdida(presentaciones.map((p) => ({ ...p, factor: p.unidades }))));
      if (prob.length) throw new ErrorUsuario([...new Set(prob)].join(" "));
      const dup = await duplicados(admin, null, d.nombre, [d.barcode, ...presentaciones.map((p: any) => p.barcode)]);
      if (dup.iguales.length && cuerpo?.datos?.crear_igual !== true)
        throw new ErrorUsuario(`Ya existe: ${dup.iguales.map((x) => `${x.nombre} (${x.por})`).join(", ")}.`, 409);
      // La categoría del ERP está en desuso pero el formulario la exige.
      const categoria = o.categorias.find((x) => /MEDICAMENTO/i.test(x.label))?.value ?? o.categorias[0]?.value ?? "";
      const nuevo: ProductoNuevo = {
        ...d, categoria,
        descuentos: [0, ...LISTAS_CON_REGLA.map((l) => regla[l] ?? 0), 0],
        presentaciones,
      };
      // El candado contra crear dos veces lo mismo (dos clics, dos personas).
      const { data: alta, error: eA } = await admin.from("producto_alta_portal").insert({
        nombre: d.nombre, barcode: d.barcode || null, modelo_id: 0,
        costo: presentaciones[0].costo, precio: presentaciones[0].precios[0], estado: "enviando", creado_por: empleado.id,
      }).select("id").single();
      if (eA) {
        if (eA.code === "23505") throw new ErrorUsuario("Ese producto ya se está creando o ya se creó.", 409);
        throw new Error(`apartar el alta: ${eA.message}`);
      }
      const marcar = (estado: string, extra: Record<string, unknown> = {}) =>
        admin.from("producto_alta_portal").update({ estado, ...extra, updated_at: new Date().toISOString() }).eq("id", alta.id);
      try {
        const { id, ficha } = await crearProductoCompleto(c, nuevo);
        await marcar("creado", { erp_product_id: id });
        const { error: eP } = await admin.rpc("upsert_products_minimal", { p_rows: [{ id, nombre: ficha.nombre }] });
        if (eP) throw eP;
        await alEspejo(admin, ficha);
        if (cuerpo?.datos?.categoria) {
          const { error: eC } = await admin.from("products").update({ tipo_medicamento: String(cuerpo.datos.categoria) }).eq("id", id);
          if (eC) console.error("ficha-producto: categoría", eC.message);
        }
        for (const extra of (cuerpo?.datos?.codigos_extra ?? []) as string[]) {
          const cod = codigoSeguro(extra);
          if (!cod) continue;
          const { error: eX } = await admin.from("producto_codigos").insert({ product_id: id, codigo: cod, creado_por: empleado.id });
          if (eX) console.error("ficha-producto: código extra", eX.message);
        }
        return json(req, 200, { creado: true, ficha: deFicha(ficha) });
      } catch (e) {
        if (e instanceof ErrorCreadoSinVerificar) {
          await marcar("sin_verificar", { erp_product_id: e.id || null, error: e.message });
          throw new ErrorUsuario(`${e.message} Revísalo antes de volver a crearlo.`, 502);
        }
        await marcar("fallido", { error: (e as Error)?.message ?? String(e) });
        throw e;
      }
    }

    throw new ErrorUsuario("Acción desconocida.");
  } catch (e) {
    if (e instanceof ErrorUsuario) return json(req, e.status, { error: e.message });
    console.error("ficha-producto", e);
    return json(req, 500, { error: (e as Error)?.message ?? "Error inesperado" });
  }
});
