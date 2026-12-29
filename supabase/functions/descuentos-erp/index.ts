import {
  getCorsHeaders, permisoDeModulo, requireActiveEmployeeUser,
} from "../_shared/security.ts";
import { sucursalesConCaja } from "../_shared/mapaDeSucursales.ts";
import {
  ayerSV, borrarDescuento, contextoDelFormulario, detalleDelDescuento, filaDeLaCopia,
  getPromosCreds, getSessionCookie, guardarDescuento, hayQueReleer, listarDescuentos,
  productosDelDescuento, salaDelPortal, salasDelOrigen, type DescuentoDelOrigen,
  type TipoDescuento,
} from "../_shared/descuentos.ts";
import {
  camposDeLaFoto, refrescarOfertas, retirarOfertasDe, type DescuentoParaFoto,
} from "../_shared/ofertaDeDescuento.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

// ═══════════════════════════════════════════════════════════════════════════
// DESCUENTOS POR PRODUCTO — verlos y configurarlos desde el portal.
//
// ── Por qué pasa por acá y no por el navegador ────────────────────────────
// El sistema de la caja no habla con el navegador de nadie: hay que entrar con
// credenciales propias. Y un descuento mal puesto VENDE A PÉRDIDA en las siete
// salas hasta que alguien lo note, así que el permiso, el alcance y las tres
// verificaciones se cobran del lado del servidor — no en un formulario que
// cualquiera puede saltarse cambiando el cuerpo de la petición.
//
// ── Las tres cosas que el portal sabe y el sistema de la caja no ──────────
//  1. **Cuánto queda el precio, y si cae bajo el costo.** El portal tiene
//     `product_precios` (`vineta` es el precio al público, `costo` el costo).
//     Los dos se comparan CON IVA: `vineta` ya lo trae y `costo` es el precio
//     neto de la compra, así que va × 1.13. Un 29.67 % sobre $13.50 deja $9.49
//     contra un costo de $7.02 y está bien; un 60 % dejaría $5.40 y se vende
//     perdiendo. El origen no avisa nada.
//  2. **Si otro descuento ya toma ese producto en esas fechas.** Nada lo
//     impide allá, y cuando pasa el origen aplica UNO SOLO sin decir cuál.
//  3. **Quién lo hizo.** Allá todo queda a nombre de la cuenta con la que el
//     portal entra, que es una sola. La firma real vive en `audit_logs`.
//
// Los avisos NO bloquean: devuelven `avisos` y la pantalla pregunta. Un
// candado que espera a un tercero produce el atajo — ver
// [[feedback_una_verificacion_que_traba_la_accion_no_se_hace]] —, así que acá
// la persona confirma y sigue, pero queda escrito qué confirmó.
//
// ── Alcance ───────────────────────────────────────────────────────────────
// Con alcance de una sala sólo se ven y se tocan los descuentos de la propia,
// y no se puede crear uno «para todas»: el alcance lo decide el permiso, nunca
// lo que venga en el cuerpo de la petición.
// ═══════════════════════════════════════════════════════════════════════════

const json = (b: unknown, s = 200, h: HeadersInit = {}) =>
  new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", ...h } });

const MODULO = "promociones";

/** Cuánto queda el precio con el descuento aplicado a UNA unidad. */
function precioConDescuento(precio: number, tipo: TipoDescuento, monto: number): number {
  return tipo === "%" ? precio * (1 - monto / 100) : precio - monto;
}

/** `[a1,a2]` y `[b1,b2]` se pisan, con los extremos incluidos. */
function seCruzan(a1: string, a2: string, b1: string, b2: string): boolean {
  return a1 <= b2 && b1 <= a2;
}

/** Una lectura de la base que falló y sin la cual no se puede decidir: 503. */
class LecturaFallida extends Error {}

/** De a 100: `product_precios` trae una fila por PRESENTACIÓN y corta en 1000. */
function enTandas<T>(lista: T[], n = 100): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < lista.length; i += n) out.push(lista.slice(i, i + n));
  return out;
}

/** ¿La lista dice lo que se acaba de escribir? Fechas, tipo y monto: el nombre
 *  no, porque el origen lo puede devolver con otras mayúsculas o espacios. */
function quedoComoSePidio(
  d: DescuentoDelOrigen | undefined,
  p: { tipo: TipoDescuento; monto: number; inicio: string; fin: string },
): boolean {
  return !!d && d.tipo === p.tipo && Math.abs(d.monto - p.monto) < 0.005
    && d.inicio === p.inicio && d.fin === p.fin;
}

Deno.serve(async (req) => {
  const cors = getCorsHeaders(req);
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const responder = (b: unknown, s = 200) => json(b, s, cors);

  try {
    const body = await req.json().catch(() => ({}));
    const accion = String(body.accion ?? "listar");

    const admin = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const quien = await requireActiveEmployeeUser(req, admin);
    if (!quien) return responder({ ok: false, error: "Sesión inválida o empleado inactivo." }, 401);

    const escribe = accion === "guardar" || accion === "borrar"
      || accion === "sincronizar_productos" || accion === "mover_fin";
    const permiso = await permisoDeModulo(
      admin, quien.id, MODULO, escribe ? "can_edit" : "can_view",
    );
    if (permiso.roto) return responder({ ok: false, error: permiso.roto }, 503);
    if (!permiso.puede) {
      return responder({
        ok: false,
        error: escribe
          ? "No tienes permiso para configurar descuentos."
          : "No tienes permiso para ver los descuentos.",
      }, 403);
    }

    const mapa = await sucursalesConCaja(admin);
    const miSala = mapa.find((e) => e.branchId === Number(permiso.emp?.branch_id)) ?? null;
    if (!permiso.alcanceTodo && !miSala) {
      return responder({
        ok: false,
        error: "No tienes una sucursal asignada. No se pueden ver los descuentos.",
      }, 409);
    }

    const { username, password } = getPromosCreds();
    const cookie = await getSessionCookie(username, password);
    const salas = await salasDelOrigen(cookie);

    /** Traduce la sala del origen a la del portal para que la pantalla no vea ids ajenos. */
    const conSala = (d: DescuentoDelOrigen) => ({
      ...d,
      branch_id: salaDelPortal(d.erp_sucursal_id, mapa),
    });

    /** Lo que la oferta de la app necesita de un descuento (ver `_shared/ofertaDeDescuento.ts`). */
    const paraFoto = (d: DescuentoDelOrigen, productos: number[]): DescuentoParaFoto => ({
      id: d.id, tipo: d.tipo, monto: d.monto, inicio: d.inicio, fin: d.fin,
      todas_las_salas: d.todas_las_salas, branch_id: conSala(d).branch_id, productos,
    });

    /** Los que esta persona puede ver: con alcance de una sala, los suyos y los de todas. */
    const visible = (d: DescuentoDelOrigen) =>
      permiso.alcanceTodo || d.todas_las_salas || d.erp_sucursal_id === miSala!.erpId;

    /** Los que puede TOCAR. Uno «de todas» lo ve cualquiera, pero cambiarlo
     *  cambia el precio en las siete salas: eso exige alcance de toda la red.
     *  Sin esto, editarlo desde una sala lo convertía en uno de esa sala. */
    const puedeEscribir = (d: DescuentoDelOrigen) =>
      permiso.alcanceTodo || (!d.todas_las_salas && d.erp_sucursal_id === miSala!.erpId);
    const noEsSuyo = (d: DescuentoDelOrigen) => d.todas_las_salas
      ? "Ese descuento vale en todas las sucursales: sólo lo cambia quien ve toda la red."
      : "Ese descuento no es de tu sucursal.";

    /** La copia de la caja al día con lo que se acaba de escribir. Si falla, la
     *  trae el cron (3 veces al día); no es un error del guardado. */
    const reflejar = async (filas: ReturnType<typeof filaDeLaCopia>[]) => {
      if (!filas.length) return;
      const { error } = await admin.rpc("descuentos_espejo_sync", { p: filas, completa: false });
      if (error) console.error("[descuentos-erp] copia del descuento:", error.message);
    };

    /** Quién lo hizo NO queda en la caja —allá todo va a nombre de la cuenta
     *  con la que el portal entra—, así que la firma vive acá. */
    const firmar = async (action: string, target: number, details: Record<string, unknown>, severity = "INFO") => {
      const { error } = await admin.from("audit_logs").insert({
        action, target_id: String(target), user_id: quien.id, user_name: quien.name,
        source: "ADMIN_PANEL", severity, branch_id: permiso.emp?.branch_id ?? null, details,
      });
      if (error) console.error("[descuentos-erp] audit_logs:", error.message);
    };

    /**
     * Los dos avisos —precio bajo el costo y otro descuento sobre los mismos
     * productos—. Se confirman, no bloquean. `lista` es la que quien llama ya
     * leyó: no se vuelve a pedir.
     *
     * Una lectura que falla NO se traga: sin precios desaparecía en silencio el
     * aviso de vender bajo el costo (2026-11-10). Corta con 503.
     */
    const avisosDe = async (
      p: { id: number; productos: number[]; tipo: TipoDescuento; monto: number;
           inicio: string; fin: string; todas: boolean; erpSucursal: number },
      lista: DescuentoDelOrigen[],
    ): Promise<{ tipo: string; texto: string }[]> => {
      const avisos: { tipo: string; texto: string }[] = [];

      const [tandasPrecios, prodsRes] = await Promise.all([
        Promise.all(enTandas(p.productos).map((ids) => admin
          .from("product_precios").select("product_id, vineta, costo, activo").in("product_id", ids))),
        admin.from("products").select("id, nombre").in("id", p.productos),
      ]);
      const preciosErr = tandasPrecios.find((r) => r.error)?.error;
      if (preciosErr) {
        console.error("[descuentos-erp] product_precios:", preciosErr.message);
        throw new LecturaFallida("No se pudieron leer los precios para revisar el descuento. Vuelve a intentar en un momento.");
      }
      /* Acá el nombre ES el aviso: «quedaría en $1.29 y cuesta $6.21» sólo
         sirve si dice de QUÉ producto. */
      if (prodsRes.error) {
        console.error("[descuentos-erp] products (avisos):", prodsRes.error.message);
        throw new LecturaFallida("No se pudo leer el catálogo para revisar el descuento. Vuelve a intentar en un momento.");
      }
      const nombres = new Map((prodsRes.data ?? []).map((x: { id: number; nombre: string }) => [Number(x.id), String(x.nombre)]));

      // 1 · el precio queda bajo el costo
      /* Se mira el precio MÁS BAJO de cada producto y el costo más ALTO: el
         peor caso decide. El costo va × 1.13 porque `vineta` es el precio al
         público CON IVA y `costo` el neto de la compra (misma cuenta que
         `get_precios_para_descuento`: si una cambia, cambian las dos). */
      const porProducto = new Map<number, { precio: number; costo: number }>();
      for (const fila of tandasPrecios.flatMap((r) => r.data ?? [])) {
        if (fila.activo === false) continue;
        const pid = Number(fila.product_id);
        const precio = Number(fila.vineta) || 0;
        const costo = (Number(fila.costo) || 0) * 1.13;
        const antes = porProducto.get(pid);
        porProducto.set(pid, {
          precio: antes ? Math.min(antes.precio, precio) : precio,
          costo: antes ? Math.max(antes.costo, costo) : costo,
        });
      }
      /* UNA línea, no una por producto: la pantalla ya muestra el detalle; acá
         se pide confirmación diciendo cuántos son y cuál es el peor. */
      const perdidas: { nombre: string; pierde: number }[] = [];
      for (const [pid, { precio, costo }] of porProducto) {
        if (!precio || !costo) continue;
        const queda = precioConDescuento(precio, p.tipo, p.monto);
        if (queda < costo) perdidas.push({ nombre: nombres.get(pid) ?? `Producto ${pid}`, pierde: costo - queda });
      }
      if (perdidas.length) {
        perdidas.sort((a, b) => b.pierde - a.pierde);
        const peor = perdidas[0];
        avisos.push({
          tipo: "bajo_costo",
          texto: perdidas.length === 1
            ? `${peor.nombre} queda bajo el costo: se pierden $${peor.pierde.toFixed(2)} por unidad.`
            : `${perdidas.length} productos quedan bajo el costo. El que más pierde es `
              + `${peor.nombre}, con $${peor.pierde.toFixed(2)} por unidad.`,
        });
      }

      // 2 · otro descuento ya toma ese producto en esas fechas
      /* Los productos de los que se cruzan se piden A LA VEZ (antes, en serie).
         Uno que no se pudo leer se dice: callarlo era dar por bueno un solape
         que nadie miró. */
      const otros = lista
        .filter((d) => d.id !== p.id)
        .filter((d) => seCruzan(p.inicio, p.fin, d.inicio, d.fin))
        .filter((d) => d.todas_las_salas || p.todas || d.erp_sucursal_id === p.erpSucursal);
      const suyos = await Promise.all(otros.map((o) => productosDelDescuento(cookie, o.id).catch(() => null)));
      otros.forEach((otro, i) => {
        const prods = suyos[i];
        if (prods === null) {
          avisos.push({ tipo: "solape", texto: `No se pudo revisar si «${otro.descripcion}» (${otro.inicio} a ${otro.fin}) ya descuenta estos productos.` });
          return;
        }
        const chocan = prods.filter((x) => p.productos.includes(x));
        if (!chocan.length) return;
        const nombresChocan = chocan.map((x) => nombres.get(x) ?? `Producto ${x}`).join(", ");
        avisos.push({ tipo: "solape", texto: `«${otro.descripcion}» (${otro.inicio} a ${otro.fin}) ya descuenta: ${nombresChocan}.` });
      });

      return avisos;
    };

    // ── LISTAR ─────────────────────────────────────────────────────────────
    //
    // Los productos de cada descuento: de la COPIA para los que ya terminaron y
    // la copia conoce (los de una campaña terminada no cambian), y de la caja
    // para los vigentes, futuros y nuevos. Es la misma regla del cron. Antes se
    // pedían todos, también los terminados: 17 de las 20 peticiones de abrir la
    // pestaña, y crecía con cada promoción.
    if (accion === "listar") {
      const filas = (await listarDescuentos(cookie, salas)).filter(visible);

      const copia = new Map<number, number[]>();
      if (filas.length) {
        const { data: enCopia, error: copiaErr } = await admin
          .from("descuentos_espejo").select("id, productos").in("id", filas.map((d) => d.id));
        // Sin copia se leen todos de la caja, como antes: es más lento, no peor.
        if (copiaErr) console.error("[descuentos-erp] copia (listar):", copiaErr.message);
        for (const c of enCopia ?? []) copia.set(Number(c.id), (c.productos ?? []).map(Number));
      }
      const conocidos = new Set(copia.keys());
      const ayer = ayerSV();
      const releidos = filas.map((d) => hayQueReleer(d, conocidos, ayer));

      const productos = await Promise.all(
        /* `null` = no se pudo leer. NO es lo mismo que «sin productos»: con
           una lista vacía la oferta de la app quedaría sin productos por una
           lectura que falló. */
        filas.map((d, i) => releidos[i]
          ? productosDelDescuento(cookie, d.id).catch(() => null)
          : Promise.resolve(copia.get(d.id) ?? null)),
      );

      /* Con alcance de toda la red la lista está COMPLETA: la copia se pone al
         día con ella (mismo camino que el cron, borrados y ligados incluidos).
         Con alcance de una sala es parcial y no se puede concluir nada. */
      if (permiso.alcanceTodo && filas.length) {
        const { error: syncErr } = await admin.rpc("descuentos_espejo_sync", {
          p: filas.map((d, i) => filaDeLaCopia(d, releidos[i] ? productos[i] : null, mapa)),
          completa: true,
        });
        if (syncErr) console.error("[descuentos-erp] copia completa (listar):", syncErr.message);
      }

      const todosLosIds = [...new Set(productos.flatMap((p) => p ?? []))];
      const nombres = new Map<number, string>();
      if (todosLosIds.length) {
        /* `products.id` ES el id del sistema de la caja, así que el nombre sale
           de la base del portal y no de otra petición al origen. */
        const { data, error } = await admin
          .from("products").select("id, nombre").in("id", todosLosIds);
        if (error) console.error("[descuentos-erp] products:", error.message);
        for (const p of data ?? []) nombres.set(Number(p.id), String(p.nombre));
      }

      /* De qué promoción es cada uno. Los que no tienen se muestran igual: son
         los que se crearon directamente en el sistema de ventas —13 al
         2026-09-04— y esconderlos dejaría descuentos vivos que el portal no
         nombra. */
      const dePromocion = new Map<number, string>();
      const { data: promos, error: promosErr } = await admin
        .from("promociones").select("nombre, descuentos_erp")
        .not("descuentos_erp", "eq", "{}");
      if (promosErr) console.error("[descuentos-erp] promociones:", promosErr.message);
      for (const p of promos ?? []) {
        for (const id of (p.descuentos_erp ?? [])) dePromocion.set(Number(id), String(p.nombre));
      }

      /* Las ofertas de la app que salen de estos descuentos se ponen al día
         con lo que se acaba de leer: es lo que alcanza a un cambio hecho
         directo en la caja, sin una petición más. Y con alcance de toda la
         red, la lista está COMPLETA: una oferta ligada a un descuento que ya
         no aparece es de un descuento borrado allá, y sale de la app. Con
         alcance de una sala la lista es parcial y no se puede concluir eso. */
      await refrescarOfertas(admin, filas.flatMap((d, i) => (productos[i] ? [paraFoto(d, productos[i]!)] : [])));
      const { data: enApp, error: enAppErr } = await admin.from("ofertas_clientes")
        .select("descuento_erp_id, publicada").not("descuento_erp_id", "is", null).is("descuento_borrado_at", null);
      if (enAppErr) console.error("[descuentos-erp] ofertas_clientes:", enAppErr.message);
      if (permiso.alcanceTodo && enApp) {
        const vivos = new Set(filas.map((d) => d.id));
        const huerfanas = enApp.map((o) => Number(o.descuento_erp_id)).filter((id) => !vivos.has(id));
        // Freno: una lista VACÍA o una que deja huérfanas a más de 3 a la vez
        // no se cree. Una sesión vencida en la caja devuelve una lista vacía
        // válida, y sin este freno retiraba de la app TODAS las ofertas —y no
        // vuelven solas: `refrescarOfertas` no toca las ya retiradas—. Un
        // borrado de verdad pasa por la acción `borrar`, que retira la suya.
        if (filas.length > 0 && huerfanas.length <= 3) await retirarOfertasDe(admin, huerfanas);
        else if (huerfanas.length) console.error("[descuentos-erp] no se retiran", huerfanas.length, "ofertas: lista sospechosa");
      }
      const estadoEnApp = new Map((enApp ?? []).map((o) => [Number(o.descuento_erp_id), o.publicada === true]));

      const hoy = new Date().toISOString().slice(0, 10);
      const descuentos = filas.map((d, i) => ({
        ...conSala(d),
        vigente: d.inicio <= hoy && hoy <= d.fin,
        promocion: dePromocion.get(d.id) ?? null,
        /* null = no tiene oferta en la app; false = la tiene sin publicar. */
        en_app: estadoEnApp.has(d.id) ? estadoEnApp.get(d.id) : null,
        productos: (productos[i] ?? []).map((id) => ({
          id,
          nombre: nombres.get(id) ?? `Producto ${id}`,
        })),
      }));

      return responder({ ok: true, descuentos, alcance_todo: permiso.alcanceTodo });
    }

    // ── DETALLE ────────────────────────────────────────────────────────────
    if (accion === "detalle") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || id <= 0) {
        return responder({ ok: false, error: "Falta el descuento que se quiere ver." }, 400);
      }
      const d = await detalleDelDescuento(cookie, id, salas);
      if (!d) return responder({ ok: false, error: "Ese descuento ya no existe." }, 404);
      if (!visible(d)) {
        return responder({ ok: false, error: "Ese descuento no es de tu sucursal." }, 403);
      }

      /* El error NO se descarta: sin nombres la pantalla muestra «Producto
         4792», que se lee como un producto que el portal no conoce y no como
         una consulta que falló. */
      const { data, error: prodErr } = await admin
        .from("products").select("id, nombre").in("id", d.productos.length ? d.productos : [-1]);
      if (prodErr) console.error("[descuentos-erp] products (detalle):", prodErr.message);
      const nombres = new Map((data ?? []).map((p) => [Number(p.id), String(p.nombre)]));

      return responder({
        ok: true,
        descuento: {
          ...conSala(d),
          productos: d.productos.map((id) => ({ id, nombre: nombres.get(id) ?? `Producto ${id}` })),
        },
      });
    }

    // ── FOTO PARA LA APP ───────────────────────────────────────────────────
    // Lo que la oferta de la app toma de un descuento: fechas, salas, tipo,
    // monto y los productos con precio antes y después (sin los de receta).
    // La pantalla lo usa para llenar la oferta; quien la publica sólo pone la
    // imagen y el texto.
    if (accion === "foto_para_app") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || id <= 0) {
        return responder({ ok: false, error: "Falta el descuento." }, 400);
      }
      const d = await detalleDelDescuento(cookie, id, salas);
      if (!d) return responder({ ok: false, error: "Ese descuento ya no existe." }, 404);
      if (!visible(d)) return responder({ ok: false, error: "Ese descuento no es de tu sucursal." }, 403);
      const foto = await camposDeLaFoto(admin, paraFoto(d, d.productos));
      return responder({
        ok: true,
        foto: { ...foto, descuento_erp_id: d.id, descuento_descripcion: d.descripcion, sin_receta: d.productos.length - foto.productos.length },
      });
    }

    // ── GUARDAR ────────────────────────────────────────────────────────────
    if (accion === "guardar") {
      const id = Number(body.id ?? 0) || 0;
      const descripcion = String(body.descripcion ?? "").trim();
      const tipo = String(body.tipo ?? "") as TipoDescuento;
      const monto = Number(body.monto);
      const inicio = String(body.inicio ?? "");
      const fin = String(body.fin ?? "");
      const forzar = body.forzar === true;
      /* La promoción que lo pidió, cuando el descuento nace desde ella. Se
         guarda del lado del portal para que la pantalla de descuentos pueda
         decir de quién es cada uno, y para que un informe futuro pueda cruzar
         lo descontado con lo bonificado. */
      const promocionId = Number(body.promocion_id) || 0;

      const productos = [...new Set<number>(
        (Array.isArray(body.productos) ? body.productos : [])
          .map((n: unknown) => Number(n))
          .filter((n: number) => Number.isInteger(n) && n > 0),
      )];

      /* El alcance manda sobre lo que venga en el cuerpo. Con una sola sala no
         se puede crear uno «para todas» ni ponerle la sala de otro. */
      const todas = permiso.alcanceTodo ? body.todas_las_salas === true : false;
      const branchPedido = Number(body.branch_id);
      const erpSucursal = permiso.alcanceTodo
        ? (todas
          ? (mapa.find((e) => e.branchId === branchPedido)?.erpId ?? mapa[0].erpId)
          : mapa.find((e) => e.branchId === branchPedido)?.erpId)
        : miSala!.erpId;

      // ── Lo que no se puede guardar de ninguna manera ─────────────────────
      const falta: string[] = [];
      if (!descripcion) falta.push("Ponle un nombre al descuento.");
      if (tipo !== "%" && tipo !== "$") falta.push("Elige si el descuento es por porcentaje o por monto.");
      if (!Number.isFinite(monto) || monto <= 0) falta.push("El descuento tiene que ser mayor que cero.");
      if (tipo === "%" && monto > 100) falta.push("Un porcentaje no puede pasar de 100.");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(inicio)) falta.push("Falta la fecha de inicio.");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fin)) falta.push("Falta la fecha de fin.");
      if (inicio && fin && fin < inicio) falta.push("La fecha de fin no puede ser anterior a la de inicio.");
      if (!productos.length) falta.push("Agrega al menos un producto.");
      if (!erpSucursal) falta.push("Elige la sucursal.");
      if (falta.length) return responder({ ok: false, error: falta.join(" "), campos: falta }, 400);

      /* La lista se lee UNA vez y sirve para todo: si la corrección existe y
         es suya, los solapes y los ids que había antes de crear. Antes se leía
         tres veces por guardado, más el formulario entero sólo para tirarlo. */
      const lista = await listarDescuentos(cookie, salas);

      /* Si es una corrección, tiene que existir y poder tocarla. Sin esto,
         `promocion.php?id=<inexistente>` abre un formulario vacío y un `edit`
         sobre un id ajeno pasaría sin decir nada. */
      if (id > 0) {
        const previo = lista.find((d) => d.id === id);
        if (!previo) return responder({ ok: false, error: "Ese descuento ya no existe." }, 404);
        if (!puedeEscribir(previo)) return responder({ ok: false, error: noEsSuyo(previo) }, 403);
      }

      // ── Los dos avisos: se confirman, no bloquean ────────────────────────
      if (!forzar) {
        const avisos = await avisosDe(
          { id, productos, tipo, monto, inicio, fin, todas, erpSucursal: erpSucursal! }, lista,
        );
        if (avisos.length) return responder({ ok: false, avisos });
      }

      /* Los ids que HABÍA antes de escribir, para saber cuál nació: el origen
         contesta «guardada correctamente» y no devuelve el id. */
      const idsAntes = id > 0 ? null : new Set(lista.map((d) => d.id));

      const ctx = await contextoDelFormulario(cookie);
      const r = await guardarDescuento(cookie, ctx, {
        id, descripcion, tipo, monto, inicio, fin,
        todas_las_salas: todas,
        erp_sucursal_id: erpSucursal!,
        productos,
      });
      if (!r.success) {
        return responder({ ok: false, error: r.msg || "No se pudo guardar el descuento. Vuelve a intentar." }, 502);
      }

      /* Se relee para CONFIRMAR, también al corregir: el mensaje del origen es
         genérico —contesta lo mismo al borrar—, así que lo que prueba que quedó
         es encontrarlo en la lista como se pidió. Al corregir no se miraba, y
         una corrección rechazada quedaba anotada como hecha. */
      const despues = await listarDescuentos(cookie, salas);
      let idNuevo = id;
      let ambiguo = false;
      if (idsAntes) {
        const nacidos = despues.filter((d) => !idsAntes.has(d.id));
        if (!nacidos.length) {
          return responder({ ok: false, error: "El descuento no quedó guardado. Vuelve a intentar." }, 502);
        }
        /* El propio es el que coincide con lo que se mandó —fechas, tipo,
           monto y sala—, no «el mayor»: con dos altas a la vez, las dos
           sesiones veían los dos nacidos y se quedaban con el mismo. Si aun así
           hay más de uno igual, no se adivina: no se liga (lo liga el cron, que
           sólo liga lo que encaja en una sola promoción). */
        const propios = nacidos.filter((d) => quedoComoSePidio(d, { tipo, monto, inicio, fin })
          && d.todas_las_salas === todas && (todas || d.erp_sucursal_id === erpSucursal));
        const elegibles = propios.length ? propios : nacidos;
        idNuevo = Math.max(...elegibles.map((d) => d.id));
        ambiguo = propios.length !== 1;
      } else if (!quedoComoSePidio(despues.find((d) => d.id === id), { tipo, monto, inicio, fin })) {
        return responder({
          ok: false,
          error: "La caja no tomó el cambio: el descuento sigue como estaba. Vuelve a intentar.",
        }, 502);
      }

      /* El vínculo se escribe ACÁ y no desde el navegador: si el navegador se
         cierra entre las dos llamadas, el descuento quedaría vivo en la caja
         sin que nadie sepa de qué promoción es. Se AGREGA en la base, de una
         vez (`promocion_agregar_descuento_erp`): leer la lista acá y
         reescribirla entera perdía un vínculo escrito en el medio por el cron
         o por otra ventana. Si falla, vuelve como `vinculo_pendiente` y lo
         recupera el cron de la copia (`ligar_descuentos_sin_ligar`). */
      let vinculoPendiente = false;
      if (promocionId > 0) {
        if (ambiguo) {
          vinculoPendiente = true;
        } else {
          const { data: ligado, error: ligarErr } = await admin.rpc("promocion_agregar_descuento_erp", {
            p_promocion: promocionId, p_descuento: idNuevo,
          });
          if (ligarErr || ligado !== true) {
            console.error("[descuentos-erp] ligar promoción:", ligarErr?.message ?? "la promoción no existe");
            vinculoPendiente = true;
          }
        }
      }

      const escrito = {
        id: idNuevo, descripcion, tipo, monto, inicio, fin, todas_las_salas: todas,
        erp_sucursal_id: todas ? null : erpSucursal!,
      };
      /* La copia de la caja se pone al día con ESTE descuento ya, sin esperar
         al cron: con la copia vieja la lista de promociones seguía diciendo
         «el precio no bajó» horas después de haberlo movido. */
      await reflejar([filaDeLaCopia(escrito, productos, mapa)]);

      await firmar(id > 0 ? "DESCUENTO_EDITADO" : "DESCUENTO_CREADO", idNuevo, {
        descripcion, tipo, monto, inicio, fin,
        todas_las_salas: todas,
        erp_sucursal_id: erpSucursal,
        productos,
        confirmo_avisos: forzar,
        promocion_id: promocionId || null,
      }, forzar && !permiso.alcanceTodo ? "WARNING" : "INFO");

      // La oferta de la app ligada a este descuento sigue sus fechas y productos.
      await refrescarOfertas(admin, [{
        id: idNuevo, tipo, monto, inicio, fin, todas_las_salas: todas,
        branch_id: todas ? null : salaDelPortal(erpSucursal!, mapa),
        productos,
      }]);

      return responder({ ok: true, id: idNuevo, vinculo_pendiente: vinculoPendiente });
    }

    // ── MOVER EL FIN ───────────────────────────────────────────────────────
    //
    // Lleva el fin de uno o varios descuentos hasta una fecha, sin tocar nada
    // más. Es lo que hace reactivar una promoción, o «Mover el descuento»
    // cuando la promoción sigue viva y su descuento venció.
    //
    // Antes eran dos llamadas por descuento (leerlo y guardarlo), cada una con
    // su login, y el guardado lo volvía a leer: 15–18 peticiones a la caja por
    // descuento. Acá: una lista para todos, y por cada uno su formulario y sus
    // productos (a la vez), la escritura, y una relectura al final.
    //
    // Se relee cada descuento en el momento de escribir, nunca lo que la
    // pantalla mostró: el origen guarda el descuento ENTERO —productos
    // incluidos— y entre que se abrió la ventana y se apretó alguien pudo
    // cambiarlo desde la caja. Nunca acorta: si ya llega a esa fecha, se deja.
    //
    // Responde un resultado por descuento —`ok`, `sin_cambio`, `avisos` o
    // `error`—: uno que falla no frena a los demás.
    if (accion === "mover_fin") {
      const fin = String(body.fin ?? "");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fin)) {
        return responder({ ok: false, error: "Falta la fecha hasta la que se mueve." }, 400);
      }
      const items: { id: number; forzar: boolean }[] = (Array.isArray(body.items) ? body.items : [])
        .map((x: { id?: unknown; forzar?: unknown }) => ({ id: Number(x?.id), forzar: x?.forzar === true }))
        .filter((x: { id: number }) => Number.isInteger(x.id) && x.id > 0);
      if (!items.length) return responder({ ok: false, error: "No viene ningún descuento que mover." }, 400);

      const lista = await listarDescuentos(cookie, salas);
      let ctx: { idUsuario: string; admin: string } | null = null;
      type Resultado = { id: number; ok?: true; sin_cambio?: true; avisos?: { tipo: string; texto: string }[]; error?: string };
      const resultados: Resultado[] = [];
      const escritos: { fila: DescuentoDelOrigen; productos: number[]; forzar: boolean }[] = [];

      /* EN SERIE: cada escritura relee el formulario del origen y dos a la vez
         leerían un estado a medio escribir. Son uno o dos por promoción. */
      for (const { id, forzar } of items) {
        try {
          const fila = lista.find((d) => d.id === id);
          if (!fila) { resultados.push({ id, error: "Ese descuento ya no existe." }); continue; }
          if (!puedeEscribir(fila)) { resultados.push({ id, error: noEsSuyo(fila) }); continue; }
          if (fila.fin >= fin) { resultados.push({ id, ok: true, sin_cambio: true }); continue; }

          const d = await detalleDelDescuento(cookie, id, salas, fila);
          if (!d) { resultados.push({ id, error: "Ese descuento ya no existe." }); continue; }
          const erpSucursal = d.todas_las_salas ? mapa[0].erpId : d.erp_sucursal_id;
          if (!erpSucursal) {
            resultados.push({ id, error: `No se pudo saber de qué sucursal es «${d.descripcion}» («${d.sala_rotulo}»).` });
            continue;
          }
          if (!d.productos.length) {
            resultados.push({ id, error: `«${d.descripcion}» no tiene productos en la caja.` });
            continue;
          }

          if (!forzar) {
            const avisos = await avisosDe({
              id, productos: d.productos, tipo: d.tipo, monto: d.monto,
              inicio: d.inicio, fin, todas: d.todas_las_salas, erpSucursal,
            }, lista);
            if (avisos.length) { resultados.push({ id, avisos }); continue; }
          }

          ctx ??= await contextoDelFormulario(cookie);
          const r = await guardarDescuento(cookie, ctx, {
            id, descripcion: d.descripcion, tipo: d.tipo, monto: d.monto,
            inicio: d.inicio, fin, todas_las_salas: d.todas_las_salas,
            erp_sucursal_id: erpSucursal, productos: d.productos,
          });
          if (!r.success) {
            resultados.push({ id, error: r.msg || `La caja no aceptó el cambio de «${d.descripcion}».` });
            continue;
          }
          escritos.push({ fila: { ...d, fin }, productos: d.productos, forzar });
          resultados.push({ id, ok: true });
        } catch (e) {
          if (e instanceof LecturaFallida) { resultados.push({ id, error: e.message }); continue; }
          resultados.push({ id, error: e instanceof Error ? e.message : String(e) });
        }
      }

      if (escritos.length) {
        // Lo que confirma que quedó es la lista, no el «guardado» del origen.
        const despues = await listarDescuentos(cookie, salas);
        const confirmados = escritos.filter(({ fila }) =>
          quedoComoSePidio(despues.find((x) => x.id === fila.id), fila));
        for (const { fila } of escritos) {
          if (confirmados.some((c) => c.fila.id === fila.id)) continue;
          const i = resultados.findIndex((x) => x.id === fila.id);
          resultados[i] = { id: fila.id, error: `La caja no tomó el cambio de «${fila.descripcion}». Vuelve a intentar.` };
        }

        await reflejar(confirmados.map(({ fila, productos }) => filaDeLaCopia(fila, productos, mapa)));
        for (const { fila, productos, forzar } of confirmados) {
          await firmar("DESCUENTO_EDITADO", fila.id, {
            descripcion: fila.descripcion, tipo: fila.tipo, monto: fila.monto,
            inicio: fila.inicio, fin: fila.fin, todas_las_salas: fila.todas_las_salas,
            erp_sucursal_id: fila.erp_sucursal_id, productos,
            confirmo_avisos: forzar, solo_fin: true,
            promocion_id: Number(body.promocion_id) || null,
          }, forzar && !permiso.alcanceTodo ? "WARNING" : "INFO");
        }
        await refrescarOfertas(admin, confirmados.map(({ fila, productos }) => paraFoto(fila, productos)));
      }

      return responder({ ok: true, resultados });
    }

    // ── SINCRONIZAR PRODUCTOS ──────────────────────────────────────────────
    //
    // Agrega o quita productos de los descuentos de UNA promoción, para que la
    // lista de allá siga a la de acá.
    //
    // ── Por qué existe (2026-09-05) ───────────────────────────────────────
    // Pregunta del usuario: «al agregar un producto nuevo y tiene descuento del
    // ERP, ¿se agrega ese producto también? ¿mismo caso si elimino uno?». La
    // respuesta era NO en los dos, y fallaban distinto:
    //
    //   · agregar — el producto entra a la promoción y no baja de precio. Se
    //     nota poco: nadie espera un precio que nunca vio.
    //   · quitar  — el producto sale de la promoción y **el descuento sigue
    //     vivo**, bajándole el precio a algo que ya no es de ninguna campaña.
    //     Ése cuesta dinero, y nadie tiene motivo para ir a mirarlo: el acto
    //     fue «quitar un producto» y se siente terminado.
    //
    // ── Por qué la delta y no la lista entera ─────────────────────────────
    // El llamador manda QUÉ CAMBIÓ, no cómo tiene que quedar. La lista buena
    // sale de leer el descuento en el momento de escribirlo: entre que la
    // pantalla se cargó y alguien apretó, otra persona pudo agregarle un
    // producto desde el sistema de ventas, y mandar la lista entera se lo
    // llevaría por delante sin dar error.
    //
    // ── Y NO borra un descuento que se quede sin productos ────────────────
    // Se avisa y se deja. Borrar es irreversible y sería un efecto secundario
    // de haber quitado un producto de la promoción — justo el tipo de escritura
    // a ciegas que este módulo evita en todos lados. La pantalla lo nombra para
    // que quien decida vaya a quitarlo.
    if (accion === "sincronizar_productos") {
      const promocionId = Number(body.promocion_id);
      const numeros = (v: unknown): number[] =>
        (Array.isArray(v) ? v : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
      const agregar: number[] = [...new Set(numeros(body.agregar))];
      const quitar = new Set<number>(numeros(body.quitar));

      if (!Number.isInteger(promocionId) || promocionId <= 0) {
        return responder({ ok: false, error: "Falta la promoción." }, 400);
      }
      if (!agregar.length && !quitar.size) {
        return responder({ ok: false, error: "No viene ningún producto que agregar ni que quitar." }, 400);
      }

      const { data: pr, error: prErr } = await admin
        .from("promociones").select("descuentos_erp").eq("id", promocionId).maybeSingle();
      if (prErr) {
        console.error("[descuentos-erp] leer promoción (sync):", prErr.message);
        return responder({
          ok: false,
          error: "No se pudo leer la promoción para saber qué descuentos tiene.",
        }, 503);
      }
      const ids: number[] = [...new Set(numeros(pr?.descuentos_erp))];
      if (!ids.length) return responder({ ok: true, cambiados: [], sin_cambio: 0, sin_productos: [] });

      /* Una lista para todos: existencia, sala y si puede tocarlo salen de
         ahí. El formulario de cada uno se lee igual —el origen guarda el
         descuento entero y hay que mandar lo que tiene HOY—, pero ya sin volver
         a pedir la lista por cada uno. */
      const lista = await listarDescuentos(cookie, salas);
      let ctx: { idUsuario: string; admin: string } | null = null;
      const cambiados: { id: number; descripcion: string; productos: number }[] = [];
      const sinProductos: { id: number; descripcion: string }[] = [];
      /* Los que no se pudieron leer o escribir se DICEN. Antes, una lectura que
         fallaba se trataba como «ya no existe» y la respuesta decía ok. */
      const fallidos: { id: number; descripcion: string; error: string }[] = [];
      const escritos: { fila: DescuentoDelOrigen; productos: number[]; agregados: number[]; quitados: number[] }[] = [];
      let sinCambio = 0;

      /* EN SERIE y no en paralelo: cada guardado relee el formulario del origen
         y dos escrituras a la vez leerían un estado a medio escribir. Son uno o
         dos descuentos por promoción, así que no cuesta nada. */
      for (const id of ids) {
        const fila = lista.find((d) => d.id === id);
        if (!fila) continue;                 // ya no existe allá: no hay qué sincronizar
        if (!puedeEscribir(fila)) continue;  // no es de su sala (o es de todas y no ve la red)

        let d;
        try {
          d = await detalleDelDescuento(cookie, id, salas, fila);
        } catch (e) {
          fallidos.push({ id, descripcion: fila.descripcion, error: e instanceof Error ? e.message : String(e) });
          continue;
        }
        if (!d) continue;

        const listaNueva: number[] = [...new Set([...d.productos, ...agregar])]
          .filter((x) => !quitar.has(x));
        const igual = listaNueva.length === d.productos.length
          && listaNueva.every((x) => d.productos.includes(x));
        if (igual) { sinCambio++; continue; }

        if (!listaNueva.length) {
          sinProductos.push({ id, descripcion: d.descripcion });
          continue;
        }

        /* La sala: la misma regla que «guardar». Uno de una sala cuyo rótulo no
           se pudo traducir NO se escribe —mandar 0 lo movía a otra sala—. */
        const erpSucursal = d.todas_las_salas ? mapa[0].erpId : d.erp_sucursal_id;
        if (!erpSucursal) {
          fallidos.push({ id, descripcion: d.descripcion, error: `No se pudo saber de qué sucursal es («${d.sala_rotulo}»).` });
          continue;
        }

        ctx ??= await contextoDelFormulario(cookie);
        const r = await guardarDescuento(cookie, ctx, {
          id,
          descripcion: d.descripcion,
          tipo: d.tipo,
          monto: d.monto,
          inicio: d.inicio,
          fin: d.fin,
          todas_las_salas: d.todas_las_salas,
          erp_sucursal_id: erpSucursal,
          productos: listaNueva,
        });
        if (!r.success) {
          return responder({
            ok: false,
            error: r.msg || `No se pudo aplicar el cambio en «${d.descripcion}».`,
          }, 502);
        }
        escritos.push({
          fila: d, productos: listaNueva,
          agregados: agregar.filter((x) => !d.productos.includes(x)),
          quitados: d.productos.filter((x) => quitar.has(x)),
        });
      }

      /* Lo que confirma un cambio de productos es releerlos: el «guardado» del
         origen es genérico. Una petición por descuento escrito, a la vez. */
      const releidos = await Promise.all(escritos.map(({ fila }) =>
        productosDelDescuento(cookie, fila.id).catch(() => null)));
      const confirmados = escritos.filter(({ productos }, i) => {
        const r = releidos[i];
        return r !== null && r.length === productos.length && r.every((x) => productos.includes(x));
      });
      escritos.forEach(({ fila }, i) => {
        if (confirmados.includes(escritos[i])) return;
        fallidos.push({ id: fila.id, descripcion: fila.descripcion, error: "La caja no tomó el cambio de productos." });
      });

      await reflejar(confirmados.map(({ fila, productos }) => filaDeLaCopia(fila, productos, mapa)));
      if (confirmados.length) await refrescarOfertas(admin, confirmados.map(({ fila, productos }) => paraFoto(fila, productos)));
      for (const { fila, productos, agregados, quitados } of confirmados) {
        cambiados.push({ id: fila.id, descripcion: fila.descripcion, productos: productos.length });
        await firmar("DESCUENTO_PRODUCTOS_SINCRONIZADOS", fila.id, {
          promocion_id: promocionId, descripcion: fila.descripcion, agregados, quitados, productos,
        });
      }

      return responder({ ok: true, cambiados, sin_cambio: sinCambio, sin_productos: sinProductos, fallidos });
    }

    // ── BORRAR ─────────────────────────────────────────────────────────────
    if (accion === "borrar") {
      const id = Number(body.id);
      if (!Number.isInteger(id) || id <= 0) {
        return responder({ ok: false, error: "Falta el descuento que se quiere borrar." }, 400);
      }

      /* Se mira ANTES de borrar: que existe, que puede tocarlo, y QUÉ era
         para la bitácora (después ya no hay a quién preguntárselo). Basta la
         lista; los productos salen de la copia, que la caja ya no tiene después. */
      const antes = await listarDescuentos(cookie, salas);
      const previo = antes.find((d) => d.id === id);
      if (!previo) return responder({ ok: false, error: "Ese descuento ya no existe." }, 404);
      if (!puedeEscribir(previo)) return responder({ ok: false, error: noEsSuyo(previo) }, 403);
      const { data: enCopia, error: copiaErr } = await admin
        .from("descuentos_espejo").select("productos").eq("id", id).maybeSingle();
      if (copiaErr) console.error("[descuentos-erp] copia (borrar):", copiaErr.message);

      const r = await borrarDescuento(cookie, id);
      if (!r.success) {
        return responder({ ok: false, error: r.msg || "No se pudo borrar el descuento. Vuelve a intentar." }, 502);
      }

      /* El origen contesta «Promocion guardada correctamente» también al
         borrar: su mensaje es genérico. Lo que confirma el borrado es que ya no
         esté en la lista, así que se relee — igual que el abono de un crédito
         relee el saldo en vez de creerle al «success». */
      const sigue = (await listarDescuentos(cookie, salas)).some((d) => d.id === id);
      if (sigue) {
        return responder({ ok: false, error: "El descuento no se borró. Vuelve a intentar." }, 502);
      }

      await firmar("DESCUENTO_BORRADO", id, {
        descripcion: previo.descripcion, tipo: previo.tipo, monto: previo.monto,
        inicio: previo.inicio, fin: previo.fin,
        todas_las_salas: previo.todas_las_salas,
        productos: enCopia?.productos ?? null,
      }, "WARNING");

      // Sin descuento no hay oferta que anunciar: sale de la app.
      await retirarOfertasDe(admin, [id]);

      /* La copia se entera ya: con la copia vieja, «Rebajas en ventas» seguía
         atribuyendo ventas a una campaña borrada hasta el próximo cron. */
      const { error: borrarCopiaErr } = await admin.rpc("descuentos_espejo_borrar", { p_id: id });
      if (borrarCopiaErr) console.error("[descuentos-erp] copia (borrado):", borrarCopiaErr.message);

      /* El id sale también de la promoción que lo tenía, en la base y de una
         vez (antes se leía y se reescribía el arreglo entero, y se perdía un
         vínculo escrito en el medio). Sin esto la promoción seguía marcada
         «Baja el precio» sobre un descuento que ya no existe. No se falla el
         borrado si esto falla: el descuento YA se borró; queda en log. */
      const { error: soltarErr } = await admin.rpc("promocion_soltar_descuento_erp", { p_descuento: id });
      if (soltarErr) console.error("[descuentos-erp] soltar descuento de la promoción:", soltarErr.message);

      return responder({ ok: true });
    }

    return responder({ ok: false, error: `Acción desconocida: ${accion}` }, 400);
  } catch (e) {
    if (e instanceof LecturaFallida) return responder({ ok: false, error: e.message }, 503);
    return responder({ ok: false, error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
