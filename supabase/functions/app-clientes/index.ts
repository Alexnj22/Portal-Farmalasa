// ─── La app de clientes ─────────────────────────────────────────────────────
//
// La puerta del teléfono del CLIENTE. Hermana de `mis-puntos`, con una
// diferencia que lo cambia todo: aquélla pide documento + teléfono en cada
// consulta; ésta los pide UNA vez y devuelve una sesión.
//
// ── La sesión ───────────────────────────────────────────────────────────────
// Un token opaco de 32 bytes que vive en el llavero del teléfono. En la base
// sólo queda su HUELLA (`app_cliente_sesiones.token_hash`): una copia de la
// tabla no sirve para entrar. Caduca a los 180 días sin uso, la revoca «Cerrar
// sesión» o «Borrar mi cuenta», y la sala puede revocarla al descartar un
// pre-registro. El `customer_id` sale SIEMPRE de la sesión, nunca del cuerpo:
// nadie consulta otra ficha cambiando un número.
//
// ── Las mismas tres reglas que `mis-puntos` ─────────────────────────────────
//   1. Freno por IP (`puntos_consulta_registrar`): el mismo contador, así que
//      probar en la web y en la app suma contra el mismo tope.
//   2. «No encontrado» es una sola respuesta para todo lo que no coincidió.
//   3. El documento no se archiva en el registro de intentos, sólo su huella.
//
// ── El pre-registro ─────────────────────────────────────────────────────────
// Quien no tiene ficha puede dejar sus datos. NO se crea la ficha: nace en el
// sistema de la caja cuando la sala lo registra, y la siguiente consulta de la
// app la encuentra sola con el MISMO documento y teléfono (`vincularSiSePuede`).
// Mientras tanto la app muestra «tu registro está pendiente».
//
// ── Lo que NO hace, a propósito ─────────────────────────────────────────────
// No canjea puntos, no edita la ficha, no devuelve el documento ni el teléfono.
// Todo lo que escribe es reversible o es del propio cliente: sus permisos, su
// aviso al teléfono, su sesión.
import { createClient } from "npm:@supabase/supabase-js@2";
import { TEXTOS_CONSENTIMIENTO as TEXTOS, documentosVigentes } from "../_shared/consentimientoPuntos.ts";
import { clienteDelEnlace, enlaceDePase, paseDeCliente } from "../_shared/pase.ts";
import { enlaceGoogleWallet, expirarObjetoGoogle, googleWalletListo } from "../_shared/paseGoogle.ts";
import { escaleraDeNiveles, nivelDeCliente, nivelDelEquipo, programaParaApp } from "../_shared/nivel.ts";
import { duiValido, validarFiscales } from "../_shared/fiscal.ts";
import { CODIGOS_DE_CAMBIO_AL_DIA, DATOS_NO, enmascararDoc, enmascararTel } from "../_shared/misDatos.ts";
import { consultarOrden, crearEnlace, EN_PREPARACION, pasarelaLista } from "../_shared/n1co.ts";
import { aceptoLasCondiciones, alRevisarElPago, conPublico, MINUTOS_ENLACE, MINUTOS_PARA_REVISAR, type PrecioInvitado, preciosDelCarrito, publicoDe, reservaParaLaApp, respuestaAlReservar, TERMINOS_RESERVA_INVITADO } from "../_shared/compraSinCuenta.ts";
import { huellaDeConexion } from "../_shared/origen.ts";
import { codigoNuevo, enviarCodigoWhatsapp, recibeWhatsapp, whatsappListo } from "../_shared/whatsapp.ts";
import { creditosDeLaSala, getCortesCreds, getSessionCookie } from "../_shared/creditos.ts";
import { sucursalesConCaja } from "../_shared/mapaDeSucursales.ts";
import { mensajePush } from "../_shared/avisoPrivado.ts";
import { enviarPushClientes, type MensajeExpo } from "../_shared/pushClientes.ts";
import { reconocer } from "../_shared/autoRespuesta.ts";
import { bloqueoPorVencidas, fechaCorta } from "../_shared/reservasBloqueo.ts";
import { ERP_RAIZ } from "../_shared/erpBase.ts";
import { nombreDeFarmacia } from "../../../src/utils/nombreDeFarmacia.js";
import { atiendeClientes, farmaciaParaCliente, farmaciasParaClientes } from "../_shared/farmacias.ts";
import { faltaDelNombre, nombreDeRegistro, resumenSinDuiVisto, SIN_DUI_VISTO, traeUbicacion, ubicacionDeCodigos } from "../_shared/registroCliente.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const TOPE_FALLOS = 8;
const TOPE_FALLOS_CODIGO = 5;
const ES_CODIGO = /^[ACDEFGHJKMNPQRTUVWXY34679]{7}$/;
const DIAS_SESION = 180;

// ── Lo que se puede con una sesión de CÓDIGO (2026-10-19) ──────────────────
// La lista blanca del portero (ver «La sesión de CÓDIGO es limitada»). Se
// agrega una acción aquí sólo si muestra puntos, saldo, tarjeta, nivel u
// ofertas, o es parte de tener una sesión (salir, las reglas del primer
// inicio). Reservas, facturas, chat, créditos, encargos, datos fiscales, foto
// de perfil, la bandeja de avisos y borrar la cuenta piden DUI y teléfono.
const CON_CODIGO = new Set([
  "resumen", "movimientos", "cupon_raspado", "premio_salas", "premio_elegir_sala", "premio_apartar",
  "wallet_pase", "wallet_enlace", "google_wallet_enlace",
  "ofertas", "historias", "historia_vista", "banners_mios",
  "documentos_estado", "aceptar_documentos",
  "salir",
]);
// Y del RESUMEN, sólo estos campos (también lista blanca: un campo nuevo que
// otro agregue al resumen no se filtra a la sesión de código por omisión). Lo
// que la app espera encontrar va con un valor vacío, para que el Inicio no
// pinte tarjetas de reservas, chat, créditos ni inyecciones.
const RESUMEN_CON_CODIGO = [
  "ok", "pendiente", "nombre", "cumpleanos", "wallet_serial", "google_wallet", "nivel", "empleado", "prueba",
  "cupon", "cupones_regalo", "regalo_cumpleanos", "codigo", "socio_desde", "saldo", "equivale", "acumulados", "canjeados",
  "vencimientos", "movimientos", "movimientos_total", "consentimiento", "acepta_avisos",
  // La escalera y los beneficios del programa (frente de niveles): es lo mismo
  // para todos, no dato de la persona.
  "programa",
];
// deno-lint-ignore no-explicit-any
const resumenConCodigo = (b: any) => (!b || b.ok !== true ? b : {
  ...Object.fromEntries(RESUMEN_CON_CODIGO.filter((k) => k in b).map((k) => [k, b[k]])),
  chat_sin_leer: 0, chat: { sin_leer: 0, abierta: false },
  reservas_abiertas: 0, reservas_listas: 0, reservas_productos: [],
  mayorista: null, tratamientos: [], encuesta: null, inyecciones_pendientes: 0, creditos: null,
  alcance: "codigo",
});
const POR_PAGINA_INICIAL = 10;
const POR_PAGINA = 20;
// El cupón del mes (2026-10-14): `puntos_estado_cuenta` lo trae como «compra»
// (su CASE no conoce el origen 'cupon'), pero sus puntos vencen a fin de mes y
// la app tiene que decirlo. Se reconoce por el motivo que escribe
// `puntos_dar_cupones` («Cupón <nivel> del mes»).
// deno-lint-ignore no-explicit-any
// Y el cupón de regalo (2026-11-30): un grupo `ajuste` marcado con su
// promoción, cuyo motivo escribe `puntos_canjear_codigo` («Cupón de regalo · CÓDIGO»).
const tipoDeMovimiento = (m: any) => (
  m.tipo === "compra" && /^Cup[oó]n .* del mes$/.test(String(m.motivo ?? "")) ? "cupon"
    : m.tipo === "ajuste" && Number(m.puntos) > 0 && /^Cup[oó]n de regalo/.test(String(m.motivo ?? "")) ? "regalo"
    : m.tipo);

// Las condiciones de la reserva, tal como las lee el cliente. Cambiar el texto
// exige cambiar la `version`: la app vuelve a pedir que las acepte y cada
// reserva guarda la versión que aceptó.
// El WhatsApp de contacto de la empresa (número global), con código de país.
const WHATSAPP_EMPRESA = "50323010013";

const TERMINOS_RESERVA = {
  // 2026-10-09: + quién puede retirar (el código compartido). Cambiar la versión
  // vuelve a pedir la aceptación la próxima vez que se reserve.
  // 2026-10-12: los productos bajo receta YA se reservan, con foto de la receta
  // que revisa la sucursal antes de confirmar.
  // 2026-10-19: sin tope de unidades; el tope de 3 activas es sólo para las
  // reservas sin pagar; y los plazos de la receta y de preparación, y el saldo
  // a favor de lo pagado en línea, que la base aplica desde la migración
  // 20261019230641 (decisiones del usuario, unidas en una sola versión).
  // 2026-10-21: el plazo para retirar es un DÍA entero (no una hora), el saldo
  // a favor dura 60 días (lo que la base aplica, `saldo_favor_dias()`; decía 90)
  // y ya no se limita a ofertas: el carrito reserva cualquier producto.
  // 2026-10-22 (reglamento v2): 3 días para retirar sin pagar, 7 pagada, y una
  // sola prórroga de 7 días que se pide en la sucursal (`reserva_plazos()`).
  // 2026-10-22 (reglamento v4): la sucursal responde en 24 h; la reserva se
  // cancela y la prórroga se pide también desde la app.
  // 2026-10-22.5: si la sucursal no lo tiene lo trae de otra o de Bodega, y
  // mientras viene en camino el plazo de preparación se detiene.
  version: "2026-10-22.5",
  titulo: "Así funciona tu reserva",
  puntos: [
    "Puedes reservar productos en oferta y también a precio normal.",
    "La sucursal tiene 24 horas para preparar tu reserva. Te avisamos cuando esté lista, y puedes retirarla durante los 3 días siguientes (si te avisamos un lunes, hasta el jueves).",
    "Si la sucursal no tiene el producto, lo trae de otra sucursal o de la bodega: mientras viene en camino, el plazo de preparación se detiene, y te avisamos cuando esté lista. Si no quieres esperar, cancélala desde la app.",
    "Si la sucursal no alcanza a revisar tu receta o a preparar tu reserva a tiempo, la reserva vence y no cuenta en tu contra.",
    "El precio de oferta vale si la retiras dentro de las fechas de la oferta.",
    "Puedes tener hasta 3 reservas sin pagar al mismo tiempo. Las que pagas en línea no tienen límite.",
    "Puedes reservar las unidades que necesites. Si la cantidad no es la habitual para ese producto, te preguntamos si es correcta antes de reservar.",
    "Si no la retiras a tiempo, el producto vuelve a la venta. Con 3 reservas sin retirar en 30 días, no podrás reservar por 30 días.",
    "Los productos bajo receta se reservan con una foto de tu receta: tienes 24 horas para subirla y la sucursal otras 24 horas para revisarla. Cuando la aprueba, tu reserva queda confirmada. Mientras está en revisión no se puede pagar, y si el pedido lleva algún producto bajo receta, todo el pedido espera esa revisión.",
    "Puedes pagarla en línea desde la app o al retirarla en la sucursal.",
    "Si necesitas más tiempo, pídelo desde la app o en la sucursal: el plazo se puede prorrogar una sola vez, por 7 días más.",
    "Si la pagaste en línea, tienes los 7 días siguientes al aviso de que está lista para retirarla. Si no la retiras, el producto vuelve a la venta y lo que pagaste queda como saldo a favor por 60 días, para usarlo en cualquier sucursal. Sólo la administración puede autorizar devolverlo en dinero.",
    "Puedes cancelar tu reserva desde la app mientras no la hayas retirado. Si pagaste algo, queda como saldo a favor.",
    "Si no puedes ir tú, comparte el código de tu reserva (desde Mis reservas) con alguien de confianza: quien lo presente en la sucursal puede retirarla, y pagarla si falta. Como el código basta para retirarla, no lo publiques.",
  ],
};

// Reglamento de reservas y encargos especiales v2 (rige desde
// `reglas_v2_desde()`, 2026-11-15). Las condiciones de arriba quedan para las
// reservas de antes: la app pide aceptar ESTA versión desde la fecha, y cada
// reserva guarda la que aceptó. Cuál rige lo dice la base (`reserva_reglas()`),
// nunca una fecha escrita acá.
const TERMINOS_RESERVA_V2 = {
  version: "2026-11-15",
  titulo: "Así funciona tu reserva",
  puntos: [
    "Puedes reservar productos en oferta y también a precio normal, en la cantidad que necesites.",
    "La sucursal tiene 24 horas para preparar tu reserva y te avisamos cuando está lista. Desde ese aviso tienes 7 días para retirarla si no pagaste nada, 30 días si dejaste un anticipo y 90 días si la pagaste completa.",
    "Si pagas después, el plazo pasa al que corresponde a lo pagado, contado desde ese pago.",
    "Los plazos para retirar no se prorrogan solos. Si necesitas más tiempo, pide una prórroga desde la app o en la sucursal, con los días que necesitas y el motivo: la Empresa puede autorizarla una vez, cuando las circunstancias lo justifiquen, y te avisamos lo que decida. Mientras la revisa, tu reserva sigue separada.",
    "Si la sucursal no tiene el producto, lo trae de otra sucursal o de la bodega: mientras viene en camino, el plazo de preparación se detiene, y te avisamos cuando esté lista. Si no quieres esperar, cancélala desde la app.",
    "Si la sucursal no alcanza a revisar tu receta o a preparar tu reserva a tiempo, la reserva se cierra y no cuenta en tu contra.",
    "Con un anticipo o el pago total, el precio queda fijo. Sin pago, el precio de oferta vale si la retiras dentro de las fechas de la oferta.",
    "Puedes tener hasta 3 reservas sin pagar al mismo tiempo; las que tienen un pago no tienen límite. Si en 30 días dejas vencer 3 reservas sin retirarlas, no podrás reservar sin pago durante los 30 días siguientes.",
    "Los productos bajo receta se reservan con una foto de tu receta: tienes 24 horas para subirla y la sucursal otras 24 horas para revisarla. Mientras está en revisión no se puede pagar, y si el pedido lleva algún producto bajo receta, todo el pedido espera esa revisión.",
    "Puedes pagarla en línea desde la app o en la sucursal.",
    "Si no la retiras a tiempo, el producto vuelve a la venta y lo que pagaste queda como saldo a favor por un año, para usarlo en cualquier sucursal. Te avisamos 7 días antes de que venza y el día en que vence.",
    "Puedes cancelar tu reserva desde la app mientras no la hayas retirado. Si pagaste algo, queda como saldo a favor.",
    "Si no puedes ir tú, comparte el código de tu reserva (desde Mis reservas) con alguien de confianza: quien lo presente en la sucursal puede retirarla, y pagarla si falta. Como el código basta para retirarla, no lo publiques.",
    "El reglamento completo de reservas y encargos especiales está en todas las sucursales.",
  ],
};

// Cómo se llama cada sucursal PARA EL CLIENTE (decisión del usuario,
// 2026-10-06): el barrio, no el número interno. Lo demás, `nombreDeFarmacia`.
const NOMBRE_SUCURSAL: Record<string, string> = {
  "Salud 1": "La Salud - San Antonio",
  "Salud 2": "La Salud - El Calvario",
  "Salud 3": "La Salud - Totolco",
  "Salud 4": "La Salud - El Paraíso",
  "Salud 5": "La Salud - Nueva Concepción",
};
const sucursal = (n: unknown) => (n == null ? n : NOMBRE_SUCURSAL[String(n)] ?? nombreDeFarmacia(n));
// deno-lint-ignore no-explicit-any
const conSucursal = (x: any): any =>
  Array.isArray(x) ? x.map(conSucursal)
  : x && typeof x === "object"
    ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === "sala" ? sucursal(v) : conSucursal(v)]))
    : x;

// Las MUESTRAS de una ficha (`app_cliente_muestras`, 2026-10-06): ofertas,
// inyecciones y vencimientos de muestra que sólo ve esa persona, para revisar
// el diseño con datos que producción no tiene. Nunca tumban la respuesta: si
// no se pueden leer, la app se ve con lo real y nada más.
// deno-lint-ignore no-explicit-any
async function muestrasDe(admin: any, customerId: number | null, tipo: string): Promise<any[]> {
  if (!customerId) return [];
  const { data, error } = await admin.from("app_cliente_muestras")
    .select("id, datos").eq("customer_id", customerId).eq("tipo", tipo).order("id");
  if (error) { console.error("no se pudieron leer las muestras:", error.message); return []; }
  // deno-lint-ignore no-explicit-any
  return (data ?? []).map((m: any) => ({ id: m.id, ...m.datos }));
}
// ── Archivos del cliente (2026-10-12): receta, chat y foto de perfil ───────
// Bucket PRIVADO. La app nunca elige la ruta: pide una URL de subida firmada
// (la ruta la arma el servidor con la ficha de la sesión), sube, y confirma.
// Al confirmar se vuelve a comprobar la ruta Y que el archivo exista: sin eso,
// se podría «confirmar» una receta que nunca se subió.
const BUCKET_ARCHIVOS = "app-clientes-archivos";
// El documento de EJEMPLO de las facturas de muestra (2026-10-19). Las
// muestras de la cuenta de revisión de las tiendas se copiaron de otra ficha
// (docs/APP-CLIENTES.md) y su `documento_de`
// apunta a facturas que NO son suyas: el control de pertenencia —que se queda
// como está— no las dejaba abrir, y el revisor veía «no tiene documento».
// Una muestra cuya factura prestada no es de la ficha abre ESTE par: un PDF y
// un JSON con datos ficticios, marcados «EJEMPLO», en `sales-dte` (privado).
// Nunca abre un documento real ajeno: sólo se cambia lo que se sirve cuando
// la pertenencia falla.
const DOC_EJEMPLO = { pdf: "muestras/FACTURA-DE-EJEMPLO.pdf", json: "muestras/FACTURA-DE-EJEMPLO.json" } as const;
// deno-lint-ignore no-explicit-any
//
// `upsert: false` (auditoría 2026-11-04): con `true`, la URL firmada —que vive
// dos horas— seguía sirviendo DESPUÉS de confirmar, y una receta ya revisada
// se podía reemplazar por otra foto. Toda ruta que se firma aquí es nueva por
// subida (lleva la hora), así que no hay nada legítimo que sobrescribir.
async function urlDeSubida(admin: any, ruta: string) {
  const { data, error } = await admin.storage.from(BUCKET_ARCHIVOS).createSignedUploadUrl(ruta, { upsert: false });
  if (error) throw error;
  return { ok: true, url: data.signedUrl as string, token: data.token as string, ruta };
}
// deno-lint-ignore no-explicit-any
async function archivoExiste(admin: any, ruta: string): Promise<boolean> {
  const corte = ruta.lastIndexOf("/");
  const carpeta = ruta.slice(0, corte), nombre = ruta.slice(corte + 1);
  const { data, error } = await admin.storage.from(BUCKET_ARCHIVOS).list(carpeta, { limit: 10, search: nombre });
  if (error) throw error;
  // deno-lint-ignore no-explicit-any
  return (data ?? []).some((f: any) => f.name === nombre);
}
// Lo que «borrar mi cuenta» se lleva de la ficha (2026-10-17; completado el
// 2026-10-19 tras la auditoría). Apple (5.1.1(v)) pide borrar los datos de la
// cuenta, y la ficha fiscal se conserva porque la ley obliga; pero lo que se
// subió o se guardó DESDE LA APP no tiene esa razón. La lista es la que
// promete el aviso de privacidad (cláusula 10, «Borrar su cuenta») y el
// diálogo de la app — si se cambia una, se cambian las tres:
//   · Reservas de la app abiertas y SIN pago: se cancelan
//     (`app_cancelar_reservas_abiertas_sin_pago`). Nadie las va a seguir, y
//     así su foto de receta entra en lo que se borra. Las pagadas o con
//     anticipo no se tocan: devolver dinero lo decide una persona.
//   · En la base, en UNA llamada sin techo de filas (`app_borrar_datos_de_cuenta`):
//     la foto de perfil, el contenido del chat («Mensaje borrado») y el
//     comentario de su calificación, los correos guardados para las facturas,
//     el registro de Apple Wallet (sin él la tarjeta deja de actualizarse), el
//     código para invitar y las historias vistas. Antes esto iba con selects
//     sueltos y el `.limit(5000)` de las fotos del chat lo cortaba PostgREST
//     en 1000 sin avisar.
//   · El chat conserva la conversación y sus renglones (con «Mensaje
//     borrado»): de ellos cuelgan `app_chat_incumplimientos`, la medida del
//     personal. Borrarla los borraría en cascada.
//   · Recetas: se borran las de reservas que NO se entregaron (vencida,
//     cancelada, o receta rechazada). La de una reserva RETIRADA respalda una
//     dispensación bajo receta y se conserva; la de una reserva pagada todavía
//     en curso también, porque la sala la está usando.
//   · Google Wallet: la tarjeta guardada pasa a VENCIDA en Google.
// Si un archivo no se puede borrar del almacenamiento, o Google no contesta,
// la cuenta se borra igual y queda en el registro: el cliente no puede
// quedarse sin poder irse por un archivo.
// deno-lint-ignore no-explicit-any
async function borrarLoPersonal(admin: any, customerId: number) {
  const archivos: string[] = [];
  // Una carpeta entera del bucket (las fotos del chat, las de perfil y las de
  // una receta: se suben numeradas y sólo la última queda anotada en la
  // fila). PAGINADA (2026-10-19): con un solo `list` de 500, la foto 501 en
  // adelante se quedaba.
  const PAGINA = 1000;
  const deCarpeta = async (carpeta: string) => {
    for (let offset = 0; ; offset += PAGINA) {
      const { data, error } = await admin.storage.from(BUCKET_ARCHIVOS).list(carpeta, { limit: PAGINA, offset });
      if (error) { console.error(`borrar_cuenta: no se pudo listar ${carpeta}:`, error.message); return; }
      // deno-lint-ignore no-explicit-any
      for (const f of data ?? []) if (f?.name && f.id) archivos.push(`${carpeta}/${f.name}`);
      if ((data ?? []).length < PAGINA) return;
    }
  };

  const { error: eCa } = await admin.rpc("app_cancelar_reservas_abiertas_sin_pago", { p_customer: customerId });
  if (eCa) throw eCa;

  const { error: eFa } = await admin.from("app_cliente_familiares").delete().eq("customer_id", customerId);
  if (eFa) throw eFa;
  const { error: eAv } = await admin.from("app_cliente_avisame").delete().eq("customer_id", customerId);
  if (eAv) throw eAv;
  const { error: eCo } = await admin.from("app_cliente_contribuyente").delete().eq("customer_id", customerId);
  if (eCo) throw eCo;
  const { data: hecho, error: eB } = await admin.rpc("app_borrar_datos_de_cuenta", { p_customer: customerId });
  if (eB) throw eB;
  // deno-lint-ignore no-explicit-any
  for (const r of ((hecho as any)?.archivos ?? []) as string[]) archivos.push(r);
  await deCarpeta(`chat/${customerId}`);
  await deCarpeta(`perfil/${customerId}`);

  // Una persona tiene a lo sumo unas decenas de reservas con receta: el tope
  // de 500 queda lejos del techo de 1000 de PostgREST.
  const { data: rs, error: eR } = await admin.from("app_reservas").select("id, branch_id, estado, receta_estado")
    .eq("customer_id", customerId).not("receta_ruta", "is", null).limit(500);
  if (eR) throw eR;
  // deno-lint-ignore no-explicit-any
  // Una receta APROBADA no se borra nunca (2026-10-19, decisión 8): es el
  // respaldo de lo que se despachó bajo receta y la consulta el libro
  // (`receta_app_de_dispensacion`). Sólo se borran las que nunca valieron.
  const sinEntregar = (rs ?? []).filter((r: any) => r.receta_estado !== "aprobada"
    && (r.estado === "vencida" || r.estado === "cancelada" || r.receta_estado === "rechazada"));
  for (const r of sinEntregar) await deCarpeta(`recetas/${Number(r.branch_id)}/${Number(r.id)}`);
  if (sinEntregar.length) {
    // deno-lint-ignore no-explicit-any
    const { error: eRu } = await admin.from("app_reservas").update({ receta_ruta: null }).in("id", sinEntregar.map((r: any) => r.id));
    if (eRu) throw eRu;
  }

  const unicos = [...new Set(archivos.filter(Boolean))];
  for (let i = 0; i < unicos.length; i += 500) {
    const { error } = await admin.storage.from(BUCKET_ARCHIVOS).remove(unicos.slice(i, i + 500));
    if (error) console.error(`borrar_cuenta: ${unicos.length} archivo(s) de la ficha ${customerId} sin borrar:`, error.message);
  }

  if (googleWalletListo()) {
    try { await expirarObjetoGoogle(customerId); }
    catch (e) { console.error(`borrar_cuenta: la tarjeta de Google Wallet de la ficha ${customerId} no se venció:`, (e as Error)?.message ?? e); }
  }
}
/** Firma varias rutas de un bucket privado; las que fallan quedan fuera del mapa. */
// deno-lint-ignore no-explicit-any
async function firmarRutas(admin: any, bucket: string, rutas: string[], segundos = 3600): Promise<Map<string, string>> {
  const unicas = [...new Set(rutas.filter(Boolean))];
  const firmadas = new Map<string, string>();
  if (!unicas.length) return firmadas;
  const { data, error } = await admin.storage.from(bucket).createSignedUrls(unicas, segundos);
  if (error) { console.error(`no se pudieron firmar archivos de ${bucket}:`, error.message); return firmadas; }
  for (const f of data ?? []) if (f.path && f.signedUrl && !f.error) firmadas.set(f.path, f.signedUrl);
  return firmadas;
}
// Las fotos de ofertas, historias, banners y sucursales (bucket
// `ofertas-clientes`), firmadas por 12 h y GUARDADAS en la instancia
// (2026-10-14): firmarlas en cada apertura costaba un viaje a Storage —el más
// lento de la cadena de Ofertas— y daba una URL nueva cada vez, así que el
// teléfono volvía a bajar la misma foto. Se reusa la firma mientras le queden
// más de 2 h; con eso la URL es la misma entre aperturas y la caché de
// imágenes del teléfono la reconoce.
const FIRMA_SEG = 12 * 3600;
// Una sola guarda para todos los buckets (2026-10-15): la clave es
// `bucket/ruta`, así que dos buckets con la misma ruta no se pisan. El chat la
// usa también (fotos de mensajes y del equipo): cada sondeo de 5 s volvía a
// firmar todo y la URL cambiaba en cada uno.
const firmasGuardadas = new Map<string, { url: string; vence: number }>();
/** Como `firmarRutas`, pero reusa la firma mientras le quede más de `margenSeg`. */
// deno-lint-ignore no-explicit-any
async function firmarGuardando(admin: any, bucket: string, rutas: string[], segundos: number, margenSeg: number): Promise<Map<string, string>> {
  const ahora = Date.now();
  const firmadas = new Map<string, string>();
  const faltan: string[] = [];
  for (const r of new Set(rutas.filter(Boolean))) {
    const g = firmasGuardadas.get(`${bucket}/${r}`);
    if (g && g.vence - ahora > margenSeg * 1000) firmadas.set(r, g.url); else faltan.push(r);
  }
  if (!faltan.length) return firmadas;
  const { data, error } = await admin.storage.from(bucket).createSignedUrls(faltan, segundos);
  if (error) { console.error(`no se pudieron firmar archivos de ${bucket}:`, error.message); return firmadas; }
  if (firmasGuardadas.size > 2000) firmasGuardadas.clear(); // tope de memoria
  for (const f of data ?? []) {
    if (!f.path || !f.signedUrl || f.error) continue;
    firmadas.set(f.path, f.signedUrl);
    firmasGuardadas.set(`${bucket}/${f.path}`, { url: f.signedUrl, vence: ahora + segundos * 1000 });
  }
  return firmadas;
}
// deno-lint-ignore no-explicit-any
const firmarOfertas = (admin: any, rutas: string[]) => firmarGuardando(admin, "ofertas-clientes", rutas, FIRMA_SEG, 2 * 3600);
// Las del chat (bucket privado del cliente y fotos del equipo): 6 h, reusadas
// mientras les quede más de 1 h — una conversación abierta no se queda con
// una URL vencida entre dos sondeos.
// deno-lint-ignore no-explicit-any
const firmarChat = (admin: any, bucket: string, rutas: string[]) => firmarGuardando(admin, bucket, rutas, 6 * 3600, 3600);

// Las sucursales (id, nombre, dirección, tipo, código de puntos), guardadas
// 5 min por instancia (2026-10-15), como `horarioFarmacia`: el resumen, los
// movimientos, las reservas, las ofertas y la ficha de producto las leían en
// cada llamada y cambian una vez al año. Devuelve `{ data, error }` para que
// cada lector conserve su manejo del error; un error no se guarda.
// deno-lint-ignore no-explicit-any
let salasCache: { en: number; v: any[] } | null = null;
// deno-lint-ignore no-explicit-any
async function salasDeLaRed(admin: any): Promise<{ data: any[] | null; error: any }> {
  if (salasCache && Date.now() - salasCache.en < 5 * 60_000) return { data: salasCache.v, error: null };
  const { data, error } = await admin.from("branches").select("*");
  if (error) return { data: null, error };
  salasCache = { en: Date.now(), v: data ?? [] };
  return { data: salasCache.v, error: null };
}

// Unidades DISPONIBLES por sucursal (2026-10-15, «¿dónde lo hay?»; desde el
// 2026-10-19, lo apartado ya restado). La cuenta vive en la base,
// `app_existencias_netas`: existencia en UNIDADES —una fila de `inventory` por
// presentación y lote, pasada a unidades con `v_product_factor`, sin factor
// el «x N» del detalle, y deduplicada como `inv_dedup`— menos las unidades de
// las reservas abiertas de esa sala (en revisión, pendientes y listas). Antes
// esta cuenta se hacía acá a mano y no restaba lo apartado: dos clientes podían
// reservar y pagar la última caja. Devuelve JSON (no SETOF): sin techo de 1000.
// Con `existencia` además trae la cuenta bruta y lo apartado, para el control
// de cobro (FIFO) de `pagar_reserva`.
// deno-lint-ignore no-explicit-any
async function existenciasNetas(admin: any, ids: number[]): Promise<{ product_id: number; branch_id: number; existencia: number; apartadas: number; disponibles: number }[]> {
  const unicos = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))];
  if (!unicos.length) return [];
  const { data, error } = await admin.rpc("app_existencias_netas", { p_ids: unicos });
  if (error) throw error;
  // deno-lint-ignore no-explicit-any
  return ((data ?? []) as any[]).map((x) => ({
    product_id: Number(x.product_id), branch_id: Number(x.branch_id),
    existencia: Number(x.existencia) || 0, apartadas: Number(x.apartadas) || 0, disponibles: Number(x.disponibles) || 0,
  }));
}
// deno-lint-ignore no-explicit-any
async function unidadesPorSala(admin: any, ids: number[]): Promise<Map<number, Map<number, number>>> {
  const out = new Map<number, Map<number, number>>();
  const [netas, { data: salas, error }] = await Promise.all([existenciasNetas(admin, ids), salasDeLaRed(admin)]);
  if (error) throw error;
  // Sólo lo de las sucursales que el cliente ve.
  const ocultas = new Set((salas ?? []).filter((b) => b.oculta === true).map((b) => Number(b.id)));
  for (const x of netas) {
    if (ocultas.has(x.branch_id)) continue;
    if (!out.has(x.product_id)) out.set(x.product_id, new Map());
    out.get(x.product_id)!.set(x.branch_id, x.disponibles);
  }
  return out;
}

// Bajo receta (2026-10-19): la MISMA regla del libro (`clase_de_dispensacion`),
// contestada en UN sitio de la base (`app_productos_bajo_receta`) para
// reservar, el carrito, los encargos y las existencias. Antes cada acción
// preguntaba `es_antibiotico || requiere_receta` por su cuenta, y eso no ve lo
// que la sala marcó como bajo receta en el catálogo del libro. Además el
// trigger `app_reservas_guardas` lo vuelve a decidir al insertar la reserva.
// deno-lint-ignore no-explicit-any
async function bajoReceta(admin: any, ids: number[]): Promise<Set<number>> {
  const unicos = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))];
  if (!unicos.length) return new Set();
  const { data, error } = await admin.rpc("app_productos_bajo_receta", { p_ids: unicos });
  if (error) throw error;
  return new Set(((data ?? []) as unknown[]).map(Number));
}

// Cuántas de una presentación alcanzan en una sala. La app no muestra
// existencias exactas: sólo si alcanza para lo que la persona pide o hasta
// dónde llega. Era 5 —el tope de unidades por producto— hasta el 2026-10-19,
// cuando la cantidad pasó a ser libre (decisión del usuario): ahora el tope es
// sólo una red contra números absurdos.
const TOPE_ALCANCE = 999;
// Cuántas unidades se piden «de lo normal» (2026-10-19): de la tabla que se
// rehace de noche (`refresh_producto_cantidad_habitual`); sin fila, el piso de
// 5. Arriba de eso la app le pregunta al cliente si la cantidad es correcta —
// no frena: la cantidad es libre.
const PISO_HABITUAL = 5;
// deno-lint-ignore no-explicit-any
async function cantidadHabitual(admin: any, ids: number[]): Promise<Record<number, number>> {
  const out: Record<number, number> = Object.fromEntries(ids.map((id) => [id, PISO_HABITUAL]));
  if (!ids.length) return out;
  const { data, error } = await admin.from("producto_cantidad_habitual").select("product_id, unidades").in("product_id", ids);
  // Sin el dato se usa el piso: preguntar de más es una molestia, no un error.
  if (error) { console.error("app-clientes: cantidad habitual:", error.message); return out; }
  for (const r of data ?? []) out[Number(r.product_id)] = Math.max(PISO_HABITUAL, Number(r.unidades) || PISO_HABITUAL);
  return out;
}
const alcanceDe = (unidades: number, factor: number) => Math.max(0, Math.min(TOPE_ALCANCE, Math.floor(unidades / Math.max(1, factor || 1))));
// La foto de un empleado se guarda como URL «formato público» del bucket
// privado `empleados` (regla 10 del CLAUDE.md): se saca el bucket y la ruta
// para firmarla, igual que `getSignedFileUrl` del portal.
const RUTA_STORAGE = /\/storage\/v1\/object\/(?:public|sign|authenticated)\/([^/]+)\/(.+?)(?:\?.*)?$/;
// Nombre corto (primer nombre + primer apellido), el canon de `shortEmployeeName`.
// deno-lint-ignore no-explicit-any
const nombreCortoEmpleado = (e: any) => {
  // El que la persona eligió para el portal (2026-10-30), guardado en la ficha.
  if (e?.nombre_corto) return String(e.nombre_corto);
  const primero = (s: unknown) => String(s ?? "").trim().split(/\s+/)[0] ?? "";
  const n = primero(e?.first_names), a = primero(e?.last_names);
  if (n || a) return `${n} ${a}`.trim();
  const p = String(e?.name ?? "").trim().split(/\s+/).filter(Boolean);
  return p.length <= 2 ? p.join(" ") : `${p[0]} ${p[2]}`;
};
// Horario de atención del chat (2026-10-12, decisión del usuario): el de las
// SUCURSALES, no un número fijo — `farmacia_estado()` junta los horarios de
// todas (horario especial del día > feriado con horario de domingo > semana).
// Abierta si al menos una lo está. Se guarda un minuto por instancia.
// deno-lint-ignore no-explicit-any
let estadoCache: { en: number; v: any } | null = null;
const horaBonita = (hm: string | null) => {
  if (!hm) return null;
  const [h, m] = hm.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "a. m." : "p. m."}`;
};
const DIAS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];
// deno-lint-ignore no-explicit-any
async function horarioFarmacia(admin: any) {
  if (!estadoCache || Date.now() - estadoCache.en > 60_000) {
    const { data, error } = await admin.rpc("farmacia_estado");
    if (error) {
      console.error("farmacia_estado:", error.message);
      // Sin el dato, se supone abierta de 7 a 22 (lo que era fijo antes).
      const h = new Date(Date.now() - 6 * 3600_000).getUTCHours();
      return { abierta: h >= 7 && h < 22, cierra: "10:00 p. m.", abre: "a las 7:00 a. m.", feriado: null, texto: "" };
    }
    estadoCache = { en: Date.now(), v: data };
  }
  const e = estadoCache.v ?? {};
  const cierra = horaBonita(e.cierra);
  let abre: string | null = null;
  if (e.abre) {
    const [fecha, hm] = String(e.abre).split("T");
    const hoy = hoySV();
    const manana = new Date(Date.parse(`${hoy}T12:00:00Z`) + 86400_000).toISOString().slice(0, 10);
    const dia = fecha === hoy ? "hoy" : fecha === manana ? "mañana" : `el ${DIAS[new Date(`${fecha}T12:00:00Z`).getUTCDay()]}`;
    abre = `${dia} a las ${horaBonita(hm)}`;
  }
  const texto = e.abierta
    ? `Atendemos hasta las ${cierra}${e.feriado ? ` (${e.feriado})` : ""}. Te respondemos en unos minutos.`
    : `Escríbenos igual: te responderemos a la brevedad cuando abramos${abre ? `, ${abre}` : ""}.`;
  return { abierta: !!e.abierta, cierra, abre, feriado: e.feriado ?? null, texto };
}

const VERSION_AVISO = `${TEXTOS.version} · ${TEXTOS.aviso}`;

// Las versiones VIGENTES de los dos documentos que la app pide leer y aceptar
// en el primer inicio (2026-10-14, app/guia.js). Salen de `documentosVigentes()`
// en `_shared/consentimientoPuntos.ts`, POR PETICIÓN y no al arrancar: el
// reglamento cambia solo el día que rige el nuevo, y un isolate vivo desde la
// víspera seguiría pidiendo el viejo. Subir una = la app le vuelve a pedir la
// aceptación (sólo esa página) a todo el mundo.

// «Mi familia» se abre con este secreto, después de publicar el aviso aprobado.
const FAMILIA_ABIERTA = Deno.env.get("FAMILIA_ABIERTA") === "1";

async function vigentesHoy(admin: any) {
  // La fecha del v2 sale de la base, la misma que enciende el resto del
  // reglamento. Si no se puede leer, rige la escrita en `REGLAMENTOS`.
  const { data, error } = await admin.rpc("reglas_v2_desde");
  if (error) console.error("reglas_v2_desde:", error.message);
  return documentosVigentes(new Date(), typeof data === "string" ? data.slice(0, 10) : null);
}

// Para el alta que no se puede hacer desde la app: el documento ya tiene cuenta,
// ficha o registro pendiente con otro teléfono.
//
// H9 (auditoría 2026-10-21, decisión del dueño 2026-10-22): antes era un
// callejón sin salida —el pre-registro ajeno no vence— y la persona dueña del
// DUI no sabía qué hacer. Ahora se la manda a soporte: ahí se verifica que el
// documento es suyo y, desde el portal (Ofertas para clientes → Pre-registros),
// se elimina el pre-registro ajeno; después se puede registrar normalmente.
// `motivo: "soporte"` es lo que la app usa para ofrecer el contacto.
//
// Un DUI, una cuenta (2026-12-22, decisión del usuario): se dice que el DUI ya
// está registrado y el número de la farmacia. La respuesta sale después del
// freno (8 fallos por dirección en 15 minutos). Es la MISMA que la de datos
// retirados (`DATOS_RETIRADOS` es un alias): con dos mensajes, quien probara un
// DUI ajeno sabría que esa persona pidió retirar los suyos.
const NO_SE_PUDO_REGISTRAR = {
  ok: false,
  motivo: "soporte",
  mensaje: "Ese DUI ya está registrado. Comunícate con la farmacia al 2301-0013.",
};

/** 'AAAA-MM-DD' de una fecha REAL entre 1900 y hoy; null si viene vacía; false si es inválida. */
function fechaDeNacimiento(v: unknown): string | null | false {
  const t = String(v ?? "").trim();
  if (!t) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  const real = d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
  if (!real || +m[1] < 1900 || d.getTime() > Date.now()) return false;
  return t;
}

// Anonimización a pedido del titular (derecho de cancelación, 2026-10-26).
// Su ficha quedó sin documento, así que `buscarCliente` ya no la encuentra y
// el registro abriría una ficha NUEVA — o sea, otra persona con el mismo DUI y
// sin historia. En vez de eso se la manda a reactivar la suya: eso lo hace el
// portal (Solicitudes de datos), comprobando su DUI contra la huella guardada.
// `motivo: "soporte"` es el que la app ya sabe mostrar: no hace falta compilarla.
// El aviso sólo sale DESPUÉS del freno por IP, igual que el resto de respuestas
// que dependen del documento.
// Genérico a propósito (decisión del usuario 26-oct): quien escriba un DUI ajeno
// no debe enterarse de que esa persona pidió retirar sus datos.
//
// Desde el 2026-11-04 (auditoría) es la misma respuesta que
// `NO_SE_PUDO_REGISTRAR`, y sólo sale al REGISTRARSE: al ENTRAR, un documento
// retirado contesta `NO_ENCONTRADO` como cualquier otro que no coincide (antes
// el «soporte» de entrar confirmaba que ese DUI existió). La persona que
// retiró sus datos, al no encontrarse, va a «Registrarme» y ahí recibe el
// camino a soporte.
const DATOS_RETIRADOS = NO_SE_PUDO_REGISTRAR;

// deno-lint-ignore no-explicit-any
async function documentoAnonimizado(admin: any, doc: string): Promise<boolean> {
  const { data, error } = await admin.rpc("datos_documento_anonimizado", { p_documento: doc });
  if (error) { console.error("datos_documento_anonimizado:", error.message); return false; }
  return data?.anonimizado === true;
}

const NO_ENCONTRADO = {
  ok: false,
  motivo: "no_encontrado",
  // 2026-11-20: casi todos los «no encontrado» eran clientes con otro
  // teléfono en la ficha. El texto les da la salida sin decir si el DUI existe.
  mensaje: "No te encontramos con esos datos. ¿Cambiaste de teléfono? Pide en cualquier sucursal que lo actualicen.",
};

// La misma regla que `public.venta_valida(estado)`: anulada o invalidada no cuenta.
const venta_valida_js = (estado: unknown) => !["NULA", "DTE INVALIDADO EN MH"].includes(String(estado ?? "").toUpperCase());

async function sha256(texto: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
// Misma huella que `mis-puntos`, para que el freno cuente igual en las dos.
const huellaDoc = async (doc: string) => (await sha256(`puntos:${doc}`)).slice(0, 32);

function tokenNuevo(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// Hoy en El Salvador (UTC-6, sin horario de verano).
const hoySV = () => new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);

/** Lo que el cliente ya pagó en sus reservas y todavía no entra a su crédito
 *  (2026-12-26): por id de crédito. No se le muestra ni se le cobra otra vez. */
async function pagadoSinAbonar(admin: any, customerId: number): Promise<Map<number, number>> {
  const { data, error } = await admin.rpc("creditos_pagado_sin_abonar", { p_customer: customerId });
  if (error) throw error;
  return new Map((data ?? []).map((x: any) => [Number(x.id), Number(x.pagado)]));
}
const porPagar = (c: { id: unknown; saldo: unknown }, pagado: Map<number, number>) =>
  Math.round((Number(c.saldo) - (pagado.get(Number(c.id)) ?? 0)) * 100) / 100;

// Mis créditos (2026-10-15): la política es la del portal y NO otra. El plazo
// es un mes desde la fecha del crédito (`DIAS_DE_PLAZO` de src/data/creditos.js
// y el `> 30` de `creditos_pasados_del_plazo`, que dispara el aviso), y «vence
// pronto» son los cinco días previos (`DIAS_DE_AVISO`). Vencido exige SALDO:
// un crédito pagado de hace un año no debe nada. `fecha_limite` es el último
// día dentro del plazo; desde el siguiente está vencido.
const PLAZO_CREDITO = 30, AVISO_CREDITO = 5;
const estadoDeCredito = (fecha: string, saldo: number) => {
  const base = Date.parse(`${String(fecha).slice(0, 10)}T12:00:00Z`);
  const dias = Math.round((Date.parse(`${hoySV()}T12:00:00Z`) - base) / 86400_000);
  const fecha_limite = new Date(base + PLAZO_CREDITO * 86400_000).toISOString().slice(0, 10);
  const estado = !(saldo > 0.004) ? "pagado"
    : dias > PLAZO_CREDITO ? "vencido"
    : dias >= PLAZO_CREDITO - AVISO_CREDITO ? "vence_pronto" : "al_dia";
  return { dias, fecha_limite, estado };
};

const limpiarDoc = (v: unknown) => String(v ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
// deno-lint-ignore no-explicit-any
const coordenadas = (loc: any) => {
  const lat = parseFloat(loc?.lat), lng = parseFloat(loc?.lng);
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : { lat: null, lng: null };
};
const limpiarTel = (v: unknown) => String(v ?? "").replace(/\D/g, "");
// Entrar y registrarse: SÓLO DUI y un teléfono de El Salvador (decisión del
// dueño, 2026-10-20). El NIT ya no entra — la app dejó de aceptarlo, y sin
// este freno una versión vieja o una entrada guardada con Face ID seguía
// pasando. El teléfono: 8 dígitos, fijo (2) o celular (6, 7); con el 503
// delante se le quita.
const telSV = (v: unknown) => { const d = limpiarTel(v); return d.length === 11 && d.startsWith("503") ? d.slice(3) : d; };
const telValido = (d: string) => /^[267]\d{7}$/.test(d);
// Lo que «Mis facturas» muestra: crédito fiscal y sus notas de crédito, no el
// consumidor final (2026-10-20).
const TIPOS_EN_MIS_FACTURAS = ["CCF", "NC", "NCR"];
const DUI_MALO = { ok: false, motivo: "datos", mensaje: "Revisa tu DUI." };
const DUI_POR_CONFIRMAR = { ok: false, motivo: "dui_por_confirmar", mensaje: "Muestra tu DUI en cualquiera de nuestras sucursales para usar esto." };
const CIERRES: Record<string, string> = {
  dui_confirmado: "Ya confirmamos tu DUI. Entra otra vez para ver tus puntos y compras.",
  dui_por_revisar: "Ya vimos tu DUI. Entra otra vez para seguir usando tu cuenta.",
  telefono_cambiado: "Cambiaste tu número. Entra con el nuevo. Si no fuiste tú, avísanos.",
};
const TEL_MALO = { ok: false, motivo: "datos", mensaje: "Revisa tu teléfono: son 8 números y empieza con 2, 6 o 7." };
const plataformaValida = (p: unknown) => (["ios", "android", "web"].includes(String(p)) ? String(p) : null);

// Freno por IP de `reportar_error` (ver la acción).
const topeErrores = new Map<string, { n: number; desde: number }>();

// Freno de URLs de subida por ficha (auditoría 2026-11-04): sin él, una sesión
// podía pedir firmas sin fin y llenar el bucket. Mismo mecanismo que
// `topeErrores`: vive en la memoria de la instancia, es un freno barato y no
// una cuenta exacta. Los topes están muy por encima del uso real (una foto de
// perfil se cambia de vez en cuando; un chat con fotos y notas de voz, decenas).
const topeSubidas = new Map<string, { n: number; desde: number }>();
const TOPE_SUBIDAS_PERFIL = 10;
const TOPE_SUBIDAS_CHAT = 60;
const TOPE_SUBIDAS_RECETA = 20;
const MUCHAS_SUBIDAS = { ok: false, motivo: "muchos_intentos", mensaje: "Subiste muchos archivos en poco tiempo. Intenta de nuevo en un rato." };
/** true si `clave` todavía tiene cupo en la ventana; cuenta el uso. */
function pasaElTope(mapa: Map<string, { n: number; desde: number }>, clave: string, tope: number, ventanaMs: number): boolean {
  const ahora = Date.now();
  const r = mapa.get(clave);
  if (r && ahora - r.desde < ventanaMs) {
    if (r.n >= tope) return false;
    r.n++;
    return true;
  }
  if (mapa.size > 5000) mapa.clear();
  mapa.set(clave, { n: 1, desde: ahora });
  return true;
}

// ── La traza de cada pedido (2026-10-15) ─────────────────────────────────
// Una línea JSON por pedido en los registros de la función: qué acción, cuánto
// tardó y cómo terminó. Sin esto el registro sólo decía «POST app-clientes» y
// no había forma de medir la latencia por acción (p. ej. `ofertas`). NUNCA
// lleva datos de la persona: ni documento, ni teléfono, ni token, ni el
// cuerpo — sólo el nombre de la acción, y sólo si tiene forma de nombre (lo
// manda el cliente: un texto arbitrario podría traer cualquier cosa).
// Cuesta un console.log; no escribe en la base.
type Traza = { accion: string; fallo: boolean };
const nombreDeAccion = (v: unknown) => {
  const a = String(v ?? "");
  return /^[a-z0-9_]{1,40}$/.test(a) ? a : a ? "no_valida" : "sin_accion";
};

// El enlace se entrega SÓLO si quedó guardado (2026-12-21): n1co-pagos busca la
// orden por `enlace_codigo`. Sin él, un pago hecho no se reconoce y n1co no
// vuelve a avisar.
// deno-lint-ignore no-explicit-any
async function guardarEnlace(admin: any, columna: "identificador" | "id", valor: string | number, enlace: any): Promise<boolean> {
  for (let intento = 0; intento < 2; intento++) {
    const { data, error } = await admin.from("app_reservas_pagos")
      .update({ enlace_id: enlace.idEnlace, enlace_codigo: enlace.codigo, enlace_url: enlace.url, enlace_prueba: enlace.prueba })
      .eq(columna, valor).select("id");
    if (!error && data?.length === 1) return true;
    console.error("app-clientes: no se guardó el enlace de pago:", error?.message ?? "sin fila");
  }
  return false;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const t0 = performance.now();
  const traza: Traza = { accion: "sin_accion", fallo: false };
  let estado = 500;
  try {
    const res = await atender(req, traza);
    estado = res.status;
    return res;
  } catch (e) {
    // No debería llegar aquí (el cuerpo tiene su propio catch), pero si llega
    // la traza lo anota como falla y el error sigue su curso.
    traza.fallo = true;
    throw e;
  } finally {
    console.log(JSON.stringify({
      traza: "app-clientes",
      accion: traza.accion,
      ms: Math.round(performance.now() - t0),
      estado,
      ok: !traza.fallo && estado < 400,
    }));
  }
});

async function atender(req: Request, traza: Traza): Promise<Response> {
  // `recorte` (2026-10-19): con una sesión de CÓDIGO, la respuesta de las
  // acciones permitidas pasa por aquí antes de salir (ver `CON_CODIGO`). Sólo
  // lo pone el portero de la sesión; sin sesión limitada queda en null.
  // deno-lint-ignore no-explicit-any
  let recorte: ((b: any) => any) | null = null;
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(recorte ? recorte(body) : body), { status, headers: { ...cors, "Content-Type": "application/json" } });
  // La tarjeta de Wallet: Safari abre este enlace (lo da la acción
  // `wallet_enlace`, firmado y válido 10 min) y ofrece «Agregar a Wallet».
  const enlaceWallet = req.method === "GET" ? new URL(req.url).searchParams.get("wallet") : null;
  if (req.method !== "POST" && !enlaceWallet) return json({ error: "solo POST" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

  // La tarjeta de Wallet de una ficha, firmada (ver `_shared/pase.ts`).
  // `oro+equipo`: en prueba, el nivel y además el sello de Equipo.
  const paseDe = async (id: number, nivelDePrueba?: string, equipoPrueba = false) => (await paseDeCliente(admin, id, nivelDePrueba, equipoPrueba)).pase;
  // Dos preguntas distintas desde el 2026-10-17, que antes eran una:
  //   · ¿tiene MUESTRAS? (`tieneMuestras`) — ve datos de ejemplo. Las tiene
  //     también la cuenta del revisor de las tiendas, para que la app no se
  //     vea vacía.
  //   · ¿es la cuenta de PRUEBA? (`esDePrueba`) — además puede ver la app
  //     «como» otro nivel, mandarse avisos de muestra y el panel «Modo de
  //     prueba» de Cuenta. Lo marca una fila `tipo = 'modo_prueba'`. Al
  //     revisor de Apple ese panel se le lee como una función de depuración,
  //     y es motivo de rechazo.
  const tieneMuestras = async (id: number) => {
    const { count, error } = await admin.from("app_cliente_muestras").select("id", { count: "exact", head: true }).eq("customer_id", id);
    if (error) throw error;
    return (count ?? 0) > 0;
  };
  const esDePrueba = async (id: number) => {
    const { count, error } = await admin.from("app_cliente_muestras").select("id", { count: "exact", head: true })
      .eq("customer_id", id).eq("tipo", "modo_prueba");
    if (error) throw error;
    return (count ?? 0) > 0;
  };
  // Modo de prueba: los niveles y, para ver su tarjeta, los rangos de mayorista.
  const NOMBRE_NIVEL: Record<string, string> = { vip: "Bronce", bronce: "Bronce", plata: "Plata", oro: "Oro", platino: "Platino",
    jade: "Jade", zafiro: "Zafiro", rubi: "Rubí", diamante: "Diamante", empleado: "Personal" };


  if (enlaceWallet) {
    traza.accion = "wallet";
    try {
      const id = await clienteDelEnlace(enlaceWallet);
      if (!id) return new Response("Este enlace ya venció. Vuelve a tocar «Agregar a Wallet» en la app.", { status: 410, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      // Modo de prueba: la cuenta de prueba puede pedir la tarjeta con otro nivel.
      const [nivelQ, extraQ] = (new URL(req.url).searchParams.get("nivel") ?? "").split("+");
      const nivelPrueba = NOMBRE_NIVEL[nivelQ] && await esDePrueba(id) ? NOMBRE_NIVEL[nivelQ] : undefined;
      const pkpass = await paseDe(id, nivelPrueba, !!nivelPrueba && extraQ === "equipo");
      return new Response(pkpass as Uint8Array<ArrayBuffer>, { headers: {
        "Content-Type": "application/vnd.apple.pkpass",
        "Content-Disposition": "attachment; filename=PuntosSalud.pkpass",
        "Cache-Control": "no-store",
      } });
    } catch (e) {
      console.error("[wallet]", (e as Error)?.message ?? e);
      traza.fallo = true;
      return new Response("No se pudo crear la tarjeta.", { status: 500 });
    }
  }
  // La IP para el freno: la que pone Cloudflare (`cf-connecting-ip`), que el
  // cliente no puede falsear. Si no viene, el primer valor de
  // `x-forwarded-for`, igual que `mis-puntos`. El último no: puede ser un proxy
  // interno, y entonces TODOS los clientes compartirían un mismo tope.
  const ip = (req.headers.get("cf-connecting-ip")
    ?? (req.headers.get("x-forwarded-for") ?? "").split(",")[0]
    ?? "").trim() || "desconocida";
  const body = await req.json().catch(() => ({} as any));
  const accion = String(body?.accion ?? "");
  traza.accion = nombreDeAccion(accion);

  // ── El freno, compartido con `mis-puntos` ────────────────────────────────
  // Devuelve una Response si hay que cortar; si no, null.
  async function frenar(doc: string, esCodigo: boolean): Promise<Response | null> {
    const { data: fallos, error } = await admin.rpc("puntos_consulta_registrar", {
      p_ip: ip, p_huella_dui: await huellaDoc(doc), p_acerto: false,
    });
    if (error) {
      console.error("app-clientes: el freno no respondió:", error.message);
      return json({ ok: false, mensaje: "Servicio no disponible. Intenta en un rato." }, 503);
    }
    if (Number(fallos ?? 0) >= (esCodigo ? TOPE_FALLOS_CODIGO : TOPE_FALLOS)) {
      return json({ ok: false, motivo: "muchos_intentos", mensaje: "Demasiados intentos. Espera unos minutos." }, 429);
    }
    return null;
  }
  async function anotarAcierto(doc: string) {
    const { error } = await admin.rpc("puntos_consulta_registrar", {
      p_ip: ip, p_huella_dui: await huellaDoc(doc), p_acerto: true,
    });
    if (error) console.error("no se pudo anotar el acierto:", error.message);
  }

  async function buscarCliente(doc: string, tel: string) {
    const { data, error } = await admin.rpc("puntos_cliente_por_documento", {
      p_documento: doc, p_telefono: tel || null,
    });
    if (error) throw error;
    return Array.isArray(data) ? data[0] ?? null : null;
  }

  // `alcance` (2026-10-19): 'codigo' SÓLO cuando se entró con el código de 7
  // letras del ticket; todo lo demás (DUI + teléfono, registrarse) es
  // 'completo'. Se escribe siempre: el default de la columna existe sólo para
  // la transición con la función vieja.
  async function abrirSesion(fila: { customer_id?: number | null; preregistro_id?: string | null; alcance?: "completo" | "codigo" }) {
    const token = tokenNuevo();
    const { error } = await admin.from("app_cliente_sesiones").insert({
      customer_id: fila.customer_id ?? null,
      preregistro_id: fila.preregistro_id ?? null,
      alcance: fila.alcance === "codigo" ? "codigo" : "completo",
      token_hash: await sha256(token),
      plataforma: plataformaValida(body?.plataforma),
      dispositivo: body?.dispositivo ? String(body.dispositivo).slice(0, 80) : null,
    });
    if (error) throw error;
    return token;
  }

  // ── Código por WhatsApp al entrar desde un teléfono nuevo (2026-11-11) ──
  // El interruptor es la fila `clientes_codigo_whatsapp` de security_config:
  //   observar → sólo se anotan los teléfonos de cada cliente (lo de hoy);
  //   exigir   → un teléfono que el cliente nunca usó recibe un código por
  //              WhatsApp antes de abrir la sesión, si además están las llaves
  //              de WhatsApp (`whatsappListo()`). Sin llaves, entra como siempre.
  // Sin fila o sin poder leerla, NO exige (regla de security_config).
  // El teléfono se reconoce por el id ALEATORIO que la app manda en
  // `id_dispositivo` (apps/clientes/lib/dispositivo.js). Sólo cuenta la entrada
  // COMPLETA (DUI + teléfono): el código del ticket no prueba nada del teléfono.
  const idDispositivo = (v: unknown) => (typeof v === "string" && /^[a-z0-9]{16,64}$/.test(v) ? v : null);

  // Una cuenta nacida del registro y sin «DUI visto» tiene su propio
  // interruptor, `clientes_codigo_registro` (2026-12-21): vale al registrarse y
  // también al volver a entrar, para que no se salte entrando.
  // Con `customerId` null se pregunta por un registro nuevo. `estricto`: si no se
  // puede leer, lanza en vez de seguir sin código (cambiar el número).
  async function exigeCodigoWhatsapp(customerId: number | null, estricto = false): Promise<boolean> {
    const { data, error } = await admin.from("security_config").select("key, estado")
      .in("key", ["clientes_codigo_whatsapp", "clientes_codigo_registro"]);
    if (error) { console.error("codigo-whatsapp: no se leyó el interruptor:", error.message); if (estricto) throw error; return false; }
    const exige = (k: string) => (data ?? []).some((x) => x.key === k && x.estado === "exigir");
    return exige("clientes_codigo_whatsapp") || (exige("clientes_codigo_registro") && (customerId == null || await duiPorConfirmar(customerId)));
  }

  /** ¿La ficha nació del registro y nadie de la sucursal ha visto el DUI? */
  async function duiPorConfirmar(customerId: number): Promise<boolean> {
    const { data, error } = await admin.from("app_cuentas_por_confirmar").select("customer_id")
      .eq("customer_id", customerId).neq("estado", "confirmada").maybeSingle();
    if (error) throw error;
    return !!data;
  }

  /** La cuenta que esta persona abrió en la app y sigue sin DUI en su ficha. */
  async function cuentaDeclarada(doc: string, tel: string): Promise<number | null> {
    const { data, error } = await admin.rpc("app_cuenta_declarada", { p_dui: doc, p_telefono: tel });
    if (error) throw error;
    return data == null ? null : Number(data);
  }

  async function dispositivoConocido(customerId: number, idDisp: string): Promise<boolean> {
    const { data, error } = await admin.from("app_cliente_dispositivos").select("id")
      .eq("customer_id", customerId).eq("dispositivo_id", idDisp).maybeSingle();
    // Si no se puede leer, se lo trata como NUEVO: con el interruptor en
    // «exigir» eso pide el código, nunca lo salta.
    if (error) { console.error("codigo-whatsapp: no se leyó el dispositivo:", error.message); return false; }
    return !!data;
  }

  // Nunca lanza: anotar el teléfono no puede impedir la entrada.
  async function anotarDispositivo(customerId: number, idDisp: string | null, por: "conocido" | "whatsapp") {
    if (!idDisp) return;
    const fila: Record<string, unknown> = {
      customer_id: customerId, dispositivo_id: idDisp, ultimo_uso_at: new Date().toISOString(),
      modelo: body?.dispositivo ? String(body.dispositivo).slice(0, 80) : null,
      plataforma: plataformaValida(body?.plataforma),
    };
    // Re-entrar desde un teléfono ya verificado no le borra el «whatsapp».
    if (por === "whatsapp") fila.verificado_por = "whatsapp";
    const { error } = await admin.from("app_cliente_dispositivos").upsert(fila, { onConflict: "customer_id,dispositivo_id" });
    if (error) console.error("codigo-whatsapp: no se anotó el dispositivo:", error.message);
  }

  /** Si este teléfono necesita el código, lo manda y devuelve la respuesta
   *  para la app; si no, null y se sigue entrando. `alVerificar` guarda lo que
   *  hay que hacer después del código (los permisos del registro). */
  async function pedirCodigoSiHaceFalta(customerId: number, tel: string, alVerificar: Record<string, unknown> | null = null): Promise<Response | null> {
    const idDisp = idDispositivo(body?.id_dispositivo);
    if (idDisp && await dispositivoConocido(customerId, idDisp)) return null;
    if (!whatsappListo() || !(await exigeCodigoWhatsapp(customerId))) return null;
    // La cuenta del revisor de las tiendas (y la de prueba) entra sin código
    // (2026-11-11, pedido del usuario): Apple y Google revisan desde teléfonos
    // que nunca vimos y no reciben nuestro WhatsApp; con el código exigido la
    // revisión se rechaza por «no pudimos entrar» (guía 2.1). Sólo esas dos
    // fichas tienen muestras (`app_cliente_muestras`); ningún cliente real.
    if (await tieneMuestras(customerId)) return null;
    return await mandarCodigo(customerId, tel, alVerificar);
  }

  /** Manda el código. `customerId` null = un registro que todavía no crea nada:
   *  lo escrito espera en `alVerificar.registro` (2026-12-21). */
  // deno-lint-ignore no-explicit-any
  async function mandarCodigo(customerId: number | null, tel: string, alVerificar: any, sinWhatsapp?: string): Promise<Response> {
    const idDisp = idDispositivo(body?.id_dispositivo);
    // Una app sin el paso del código no manda el id: no puede entrar desde un
    // teléfono nuevo. Mejor eso que dejarla pasar sin verificar.
    if (!idDisp) return json({ ok: false, motivo: "actualizar", mensaje: "Actualiza la app para entrar desde este teléfono." });
    if (!recibeWhatsapp(tel)) {
      return json({ ok: false, motivo: "sin_whatsapp", mensaje: sinWhatsapp ?? "Para entrar desde un teléfono nuevo te mandamos un código por WhatsApp, y ese número no lo recibe. Pide en cualquiera de nuestras sucursales que actualicen tu teléfono." });
    }
    // Retención: un código vive 10 minutos; lo de más de un día se borra aquí.
    const { error: eDel } = await admin.from("app_cliente_codigos_entrada").delete()
      .lt("created_at", new Date(Date.now() - 86400_000).toISOString());
    if (eDel) console.error("codigo-whatsapp: limpieza:", eDel.message);

    const reto = crypto.randomUUID();
    const codigo = codigoNuevo();
    // Contar y guardar es UNA operación de la base, con candado: contando aquí,
    // varios pedidos a la vez pasaban todos el tope (2026-12-23).
    const { data: puesto, error: eIns } = await admin.rpc("app_cliente_codigo_crear", {
      p_id: reto, p_customer: customerId, p_telefono: tel, p_dispositivo: idDisp,
      p_hash: await sha256(`${reto}:${codigo}`), p_al_verificar: alVerificar,
      p_tope_del_dia: alVerificar?.cambio_telefono ? CODIGOS_DE_CAMBIO_AL_DIA : null,
      p_origen: await huellaDeConexion(req.headers, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""),
    });
    if (eIns) throw eIns;
    // Los números de cada tope viven en `security_config` (`clientes_codigo_*`).
    if (puesto === "tope_origen") return json(DATOS_NO.tope_origen, 429);
    if (puesto === "tope_del_dia") return json(DATOS_NO.muchos_codigos, 429);
    if (puesto !== "ok") {
      return json({ ok: false, motivo: "muchos_intentos", mensaje: "Ya te mandamos varios códigos. Espera unos minutos." }, 429);
    }
    try {
      // Si Meta no contestó, el mensaje puede llegar igual: el código queda.
      await enviarCodigoWhatsapp(tel, codigo);
    } catch (e) {
      console.error("codigo-whatsapp: no salió el mensaje:", (e as Error).message);
      const { error: eB } = await admin.from("app_cliente_codigos_entrada").delete().eq("id", reto);
      if (eB) console.error("codigo-whatsapp: no se borró el código sin enviar:", eB.message);
      return json({ ok: false, motivo: "no_enviado", mensaje: "No pudimos mandarte el código por WhatsApp. Intenta en un rato." });
    }
    return json({ ok: true, pide_codigo: true, reto, telefono: `••••-${tel.slice(-4)}`, segundos_para_reenviar: 60 });
  }

  // «Para ver esto, entra con tu DUI y teléfono» (2026-10-19): la app completa
  // la entrada SIN cerrar antes la sesión de código y manda su token en
  // `reemplaza`. Entrando completo, esa sesión limitada se revoca — y sólo si
  // era de esta misma ficha: un token ajeno no revoca nada.
  async function revocarReemplazada(customerId: number) {
    if (typeof body?.reemplaza !== "string" || body.reemplaza.length < 30) return;
    const { error } = await admin.from("app_cliente_sesiones")
      .update({ revocada_at: new Date().toISOString(), push_token: null })
      .eq("token_hash", await sha256(body.reemplaza)).eq("customer_id", customerId).is("revocada_at", null);
    if (error) console.error("entrar: no se revocó la sesión de código:", error.message);
  }

  async function guardarPermisos(customerId: number, programa: boolean | null, promociones: boolean | null) {
    const { data, error } = await admin.rpc("puntos_guardar_consentimiento", {
      p_customer_id: customerId,
      p_programa: programa,
      p_promociones: promociones,
      p_texto_programa: TEXTOS.programa,
      p_texto_promos: TEXTOS.promociones,
      p_version_aviso: VERSION_AVISO,
      p_identificado_por: "dui_telefono",
      p_origen: "app-clientes",
    });
    if (error) throw error;
    return data as any;
  }

  // Llegó invitado: se anota quién lo invitó. El premio lo decide la base
  // (`puntos_premiar_referidos`) cuando haga su primera compra de $10.
  // Un código que no existe no frena el alta: se ignora.
  async function anotarInvitacion(preregistroId: string, referido: string) {
    const ref = referido.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (ref.length !== 6) return;
    const { data: quien, error: eR } = await admin.from("app_cliente_referido_codigo")
      .select("customer_id").eq("codigo", ref).maybeSingle();
    if (eR) console.error("no se pudo leer el código de invitación:", eR.message);
    if (!quien) return;
    const { error: eRef } = await admin.from("app_cliente_referidos")
      .insert({ referidor_id: quien.customer_id, preregistro_id: preregistroId, codigo: ref });
    if (eRef) console.error("no se pudo anotar la invitación:", eRef.message);
  }

  /** Registrarse con el DUI y el teléfono de una ficha que ya existe es ENTRAR.
   *  `probado`: ya escribió el código que llegó a ese teléfono. */
  async function entrarSiEsCliente(doc: string, tel: string, promos: boolean, probado: boolean): Promise<Response | null> {
    const cli = await buscarCliente(doc, tel);
    if (!cli) return null;
    await anotarAcierto(doc);
    // Los permisos se guardan recién al verificar.
    const pide = probado ? null : await pedirCodigoSiHaceFalta(cli.id, tel, { promociones: promos });
    if (pide) return pide;
    await guardarPermisos(cli.id, true, promos);
    const token = await abrirSesion({ customer_id: cli.id });
    await anotarDispositivo(cli.id, idDispositivo(body?.id_dispositivo), probado ? "whatsapp" : "conocido");
    return json({ ok: true, token, ya_era_cliente: true });
  }

  /** El registro completo (2026-12-21): la ficha nace aquí, con el DUI sólo
   *  declarado. Si el nombre ya es de otra ficha queda por revisar, y la
   *  respuesta es la misma. */
  // deno-lint-ignore no-explicit-any
  async function registrarCompleto(d: any, probado: boolean): Promise<Response> {
    const yaEra = await entrarSiEsCliente(d.documento, d.telefono, d.acepta_promociones, probado);
    if (yaEra) return yaEra;
    if (await documentoAnonimizado(admin, d.documento)) return json(DATOS_RETIRADOS);
    const { data, error } = await admin.rpc("app_registro_crear", { p: { ...d, version_aviso: VERSION_AVISO } });
    if (error) throw error;
    // deno-lint-ignore no-explicit-any
    const r = data as any;
    if (r.estado === "dui_ocupado") return json(NO_SE_PUDO_REGISTRAR);
    if (r.nuevo) await anotarInvitacion(r.preregistro_id, String(d.referido ?? ""));
    if (r.estado !== "creada") {
      return json({ ok: true, token: await abrirSesion({ preregistro_id: r.preregistro_id }), registrado: true });
    }
    const id = Number(r.customer_id);
    await guardarPermisos(id, true, d.acepta_promociones);
    const token = await abrirSesion({ customer_id: id });
    await anotarDispositivo(id, idDispositivo(body?.id_dispositivo), probado ? "whatsapp" : "conocido");
    return json({ ok: true, token, registrado: true });
  }

  try {
    // ════════════════════════════════════════════════════════════════════
    // Sin sesión: entrar y registrarse.
    // ════════════════════════════════════════════════════════════════════
    // ── Errores de la app (2026-10-08): la app manda aquí lo que falla, con o
    // sin sesión (también falla antes de entrar). Con freno: si en 5 minutos ya
    // llegaron 300, se descarta — un bucle no puede llenar la tabla.
    if (accion === "reportar_error") {
      const txt = (v: unknown, n: number) => (v == null ? null : String(v).slice(0, n));
      const { count, error: eC } = await admin.from("app_errores").select("id", { count: "exact", head: true })
        .gte("created_at", new Date(Date.now() - 5 * 60_000).toISOString());
      if (eC) console.error("reportar_error: conteo", eC.message);
      if ((count ?? 0) >= 300) return json({ ok: true, descartado: true });
      // (2026-10-12, auditoría) Tope por IP además del global: sin él, un solo
      // script llenaba los 300 y dejaba ciego el registro para todos los demás.
      // Vive en memoria de la instancia: es un freno barato, no una cuenta exacta.
      const ahora = Date.now();
      const r = topeErrores.get(ip);
      if (r && ahora - r.desde < 5 * 60_000) {
        if (r.n >= 20) return json({ ok: true, descartado: true });
        r.n++;
      } else {
        if (topeErrores.size > 5000) topeErrores.clear();
        topeErrores.set(ip, { n: 1, desde: ahora });
      }
      let customerId: number | null = null;
      if (typeof body?.token === "string" && body.token.length > 10) {
        const { data: ses, error: eS } = await admin.from("app_cliente_sesiones").select("customer_id, ultimo_uso_at")
          .eq("token_hash", await sha256(body.token)).is("revocada_at", null).maybeSingle();
        if (eS) console.error("reportar_error: sesión", eS.message);
        // (2026-10-19, auditoría) Vencida es igual que revocada: el mismo
        // corte de DIAS_SESION que el portero de la sesión. Un token viejo no
        // une el reporte a la ficha (el reporte se guarda igual, sin ella).
        const viva = ses && Date.now() - new Date(ses.ultimo_uso_at).getTime() <= DIAS_SESION * 86400_000;
        customerId = viva ? ses.customer_id ?? null : null;
      }
      const { error } = await admin.from("app_errores").insert({
        customer_id: customerId, fatal: body?.fatal === true, mensaje: txt(body?.mensaje, 1000) ?? "(sin mensaje)",
        pila: txt(body?.pila, 4000), pantalla: txt(body?.pantalla, 200), version: txt(body?.version, 40),
        compilacion: txt(body?.compilacion, 40), plataforma: txt(body?.plataforma, 20), dispositivo: txt(body?.dispositivo, 120),
      });
      if (error) console.error("reportar_error:", error.message);
      return json({ ok: true });
    }

    if (accion === "entrar") {
      const doc = limpiarDoc(body?.documento);
      const tel = telSV(body?.telefono);
      const esCodigo = ES_CODIGO.test(doc);
      if (doc.length < 7 || (!esCodigo && tel.length < 8)) return json(NO_ENCONTRADO);
      if (!esCodigo && !duiValido(doc)) return json(DUI_MALO);
      if (!esCodigo && !telValido(tel)) return json(TEL_MALO);

      const corte = await frenar(doc, esCodigo);
      if (corte) return corte;

      let cli = await buscarCliente(doc, tel);
      // La cuenta que abrió en la app, mientras nadie vea su DUI (2026-12-21).
      if (!cli && !esCodigo) {
        const suya = await cuentaDeclarada(doc, tel);
        if (suya) cli = { id: suya };
      }
      if (cli) {
        await anotarAcierto(doc);
        const alcance = esCodigo ? "codigo" : "completo";
        // Teléfono nuevo con el interruptor en «exigir»: primero el código.
        if (!esCodigo) {
          const pide = await pedirCodigoSiHaceFalta(cli.id, tel);
          if (pide) return pide;
        }
        const nuevo = await abrirSesion({ customer_id: cli.id, alcance });
        if (!esCodigo) {
          await anotarDispositivo(cli.id, idDispositivo(body?.id_dispositivo), "conocido");
          await revocarReemplazada(cli.id);
        }
        return json({ ok: true, token: nuevo, alcance });
      }
      // ¿Se pre-registró con ESOS dos datos? Entonces vuelve a su pre-registro.
      if (!esCodigo) {
        const { data: pre, error } = await admin.from("app_cliente_preregistros")
          .select("id").eq("documento", doc).eq("telefono", tel).eq("estado", "pendiente").maybeSingle();
        if (error) throw error;
        if (pre) {
          await anotarAcierto(doc);
          return json({ ok: true, token: await abrirSesion({ preregistro_id: pre.id }) });
        }
        // Un documento retirado contesta igual que uno que no existe (ver
        // DATOS_RETIRADOS): el camino a soporte sale al registrarse.
      }
      return json(NO_ENCONTRADO);
    }

    // El código de WhatsApp (ver `pedirCodigoSiHaceFalta`). El intento se
    // cuenta ANTES de comparar y en la base (`app_cliente_codigo_intento`):
    // cinco por código, también si llegan en paralelo.
    if (accion === "verificar_entrada") {
      const reto = String(body?.reto ?? "");
      const codigo = String(body?.codigo ?? "").replace(/\D/g, "");
      const idDisp = idDispositivo(body?.id_dispositivo);
      const VENCIDO = { ok: false, motivo: "codigo_vencido", mensaje: "Ese código ya no sirve. Pide otro." };
      if (!/^[0-9a-f-]{36}$/.test(reto) || codigo.length !== 6 || !idDisp) {
        return json({ ok: false, motivo: "codigo", mensaje: "Escribe los 6 números del mensaje." });
      }
      const { data: filas, error } = await admin.rpc("app_cliente_codigo_intento", { p_id: reto, p_dispositivo: idDisp });
      if (error) throw error;
      const fila = Array.isArray(filas) ? filas[0] : null;
      // El código para cambiar de número no abre sesiones (ver `cambiar_telefono`).
      if (!fila || fila.al_verificar?.cambio_telefono) return json(VENCIDO);
      if (await sha256(`${reto}:${codigo}`) !== fila.codigo_hash) {
        return json(fila.intentos >= 5 ? VENCIDO
          : { ok: false, motivo: "codigo", mensaje: "Ese código no es. Revisa el mensaje de WhatsApp." });
      }
      // Usarlo una sola vez: si dos llegan a la vez, entra uno.
      const { data: usado, error: eU } = await admin.from("app_cliente_codigos_entrada")
        .update({ usado_at: new Date().toISOString() }).eq("id", reto).is("usado_at", null).select("id");
      if (eU) throw eU;
      if (!usado?.length) return json(VENCIDO);
      if (fila.al_verificar?.registro) return await registrarCompleto(fila.al_verificar.registro, true);
      const customerId = Number(fila.customer_id);
      if (fila.al_verificar && typeof fila.al_verificar.promociones === "boolean") {
        await guardarPermisos(customerId, true, fila.al_verificar.promociones);
      }
      const token = await abrirSesion({ customer_id: customerId, alcance: "completo" });
      await anotarDispositivo(customerId, idDisp, "whatsapp");
      await revocarReemplazada(customerId);
      return json({ ok: true, token, alcance: "completo", ...(fila.al_verificar ? { ya_era_cliente: true } : {}) });
    }

    if (accion === "registrar") {
      const doc = limpiarDoc(body?.documento);
      const tel = telSV(body?.telefono);
      // Registro completo (2026-12-21): con distrito, la ficha nace aquí mismo.
      // Una app anterior no lo manda y sigue quedando pendiente.
      const completo = traeUbicacion(body);
      const nombre = completo ? nombreDeRegistro(body?.nombres, body?.apellidos) ?? ""
        : String(body?.nombre ?? "").replace(/\s+/g, " ").trim();
      const ubicacion = completo ? ubicacionDeCodigos(body?.departamento, body?.municipio, body?.distrito) : null;
      const email = String(body?.email ?? "").trim().toLowerCase() || null;
      const nacimiento = fechaDeNacimiento(body?.fecha_nacimiento);
      if (nacimiento === false) {
        return json({ ok: false, motivo: "datos", mensaje: "Revisa tu fecha de nacimiento." });
      }
      const aceptaPromos = body?.acepta_promociones === true;

      if (body?.acepta_programa !== true) {
        return json({ ok: false, motivo: "consentimiento", mensaje: "Para unirte hay que aceptar el programa." });
      }
      if (nombre.length < 3 || nombre.length > 120) {
        return json({ ok: false, motivo: "datos", mensaje: completo
          ? faltaDelNombre(body?.nombres, body?.apellidos) ?? "Revisa tus nombres y tus apellidos: sólo letras." : "Escribe tu nombre completo." });
      }
      // La app anterior manda un solo campo: con una palabra falta el apellido.
      if (!completo && !nombre.includes(" ")) return json({ ok: false, motivo: "datos", mensaje: "Escribe también tus apellidos." });
      if (!duiValido(doc)) return json(DUI_MALO);
      if (!telValido(tel)) return json(TEL_MALO);
      if (completo && !ubicacion) return json({ ok: false, motivo: "distrito", mensaje: "Elige tu departamento, municipio y distrito." });
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return json({ ok: false, motivo: "datos", mensaje: "Revisa tu correo." });
      }

      // El alta también pasa por el freno: sin él, la puerta se vuelve una
      // forma de llenar la tabla de basura o de probar documentos.
      const corte = await frenar(doc, false);
      if (corte) return corte;

      if (ubicacion) {
        const datos = { nombre, documento: doc, telefono: tel, email, fecha_nacimiento: nacimiento, ...ubicacion,
          acepta_promociones: aceptaPromos, referido: String(body?.referido ?? "") };
        // Con el código encendido se pide aquí, ANTES de mirar si el DUI o el
        // nombre ya existen: a todos se les contesta lo mismo.
        if (whatsappListo() && await exigeCodigoWhatsapp(null)) return await mandarCodigo(null, tel, { registro: datos });
        return await registrarCompleto(datos, false);
      }

      // ¿Ya es cliente? Entonces no hay nada que pre-registrar: entra.
      const yaEra = await entrarSiEsCliente(doc, tel, aceptaPromos, false);
      if (yaEra) return yaEra;

      if (await documentoAnonimizado(admin, doc)) return json(DATOS_RETIRADOS);

      // ¿Ya hay un pre-registro pendiente con ese documento?
      const { data: previos, error: ePrev } = await admin.from("app_cliente_preregistros")
        .select("id, telefono").eq("documento", doc).eq("estado", "pendiente")
        .order("created_at").limit(20); // tope deliberado: uno por teléfono
      if (ePrev) throw ePrev;
      const previo = (previos ?? []).find((x) => x.telefono === tel) ?? previos?.[0];
      if (previo) {
        // Mismo teléfono: es la misma persona volviendo, entra a su registro.
        if (previo.telefono !== tel) return json(NO_SE_PUDO_REGISTRAR);
        await anotarAcierto(doc);
        return json({ ok: true, token: await abrirSesion({ preregistro_id: previo.id }) });
      }
      const { data: ocupado, error: eOc } = await admin.rpc("app_dui_ocupado", { p_documento: doc });
      if (eOc) throw eOc;
      if (ocupado) return json(NO_SE_PUDO_REGISTRAR);

      const { data: nuevo, error: eIns } = await admin.from("app_cliente_preregistros").insert({
        nombre: nombre.toUpperCase(), documento: doc, telefono: tel, email, fecha_nacimiento: nacimiento,
        acepta_programa: true, acepta_promociones: aceptaPromos, version_aviso: VERSION_AVISO,
      }).select("id").single();
      // Otro envío con ese DUI entró primero.
      if (eIns?.code === "23505") return json(NO_SE_PUDO_REGISTRAR);
      if (eIns) throw eIns;
      await anotarInvitacion(nuevo.id, String(body?.referido ?? ""));
      // A propósito NO se anota como acierto: cada alta nueva cuenta contra el
      // tope de la IP (8 en 15 min). Sin esto, desde un solo teléfono se podían
      // crear pre-registros sin límite con documentos ajenos.
      return json({ ok: true, token: await abrirSesion({ preregistro_id: nuevo.id }), pendiente: true });
    }

    if (accion === "textos") {
      return json({ ok: true, textos: { programa: TEXTOS.programa, promociones: TEXTOS.promociones }, documentos: await vigentesHoy(admin) });
    }

    // ── Ofertas exclusivas por nivel (2026-10-14) ─────────────────────────
    // `ofertas_clientes.nivel_minimo`: null (todos) | plata | oro | platino |
    // mayoreo. Los niveles van en orden vip < plata < oro < platino; «mayoreo»
    // exige ser Cliente Mayorista aprobado. Con los niveles apagados todos
    // están en el de entrada (`nivelDeCliente`), así que una oferta de nivel no
    // la reserva nadie hasta encenderlos: es la regla, no un error.
    // La cuenta de PRUEBA puede mirar «como» otro nivel (`prueba_nivel`,
    // `prueba_mayorista`, los mismos del modo de prueba de la app).
    const ORDEN_NIVEL: Record<string, number> = { vip: 0, bronce: 0, plata: 1, oro: 2, platino: 3 };
    // `dias`: cuántos días antes ve las ofertas. Desde el 2026-10-24 es 0 para
    // todos: ver las ofertas antes por nivel no está en el reglamento
    // (`nivelDeCliente` y `escaleraDeNiveles` ya lo devuelven en 0).
    type Acceso = { nivel: string | null; mayorista: boolean; dias: number };
    const accesoDeNivel = async (customerId: number | null): Promise<Acceso> => {
      if (!customerId) return { nivel: null, mayorista: false, dias: 0 };
      const pn = String(body?.prueba_nivel ?? "");
      if ((pn in ORDEN_NIVEL || body?.prueba_mayorista === true) && await esDePrueba(customerId)) {
        if (!(pn in ORDEN_NIVEL)) {
          const nv = await nivelDeCliente(admin, customerId);
          return { nivel: nv.clave, mayorista: body?.prueba_mayorista === true, dias: nv.dias_anticipo_ofertas };
        }
        // El modo de prueba mira «como» ese nivel, con lo configurado para él.
        const clave = pn === "bronce" ? "vip" : pn;
        const { lista } = await escaleraDeNiveles(admin);
        const fila = lista.find((n) => n.clave === clave);
        return { nivel: clave, mayorista: body?.prueba_mayorista === true, dias: Number(fila?.dias_anticipo_ofertas ?? 0) };
      }
      const [nv, { data: m, error: eM }] = await Promise.all([
        nivelDeCliente(admin, customerId),
        admin.rpc("mayorista_de", { p_customer: customerId }),
      ]);
      if (eM) throw eM;
      // deno-lint-ignore no-explicit-any
      return { nivel: nv.clave, mayorista: (m as any)?.estado === "aprobado", dias: nv.dias_anticipo_ofertas };
    };
    const alcanzaNivel = (requerido: string | null | undefined, acc: { nivel: string | null; mayorista: boolean; dias?: number }) => {
      if (!requerido) return true;
      if (requerido === "mayoreo") return acc.mayorista;
      if (acc.nivel == null || !(requerido in ORDEN_NIVEL)) return false;
      return (ORDEN_NIVEL[acc.nivel] ?? -1) >= ORDEN_NIVEL[requerido];
    };
    const NOMBRE_EXCLUSIVA: Record<string, string> = {
      plata: "clientes Plata o más", oro: "clientes Oro o más", platino: "clientes Platino", mayoreo: "Clientes Mayoristas",
    };

    // Las ofertas vigentes. Con `customerId` null es la vitrina PÚBLICA (sin
    // cuenta, desde la bienvenida): lo exclusivo se anuncia sin detalle y no
    // hay muestras. Es el gancho para unirse (2026-10-06).
    // deno-lint-ignore no-explicit-any
    const ofertasPara = async (customerId: number | null): Promise<any> => {
      const hoy = hoySV();
      // Un nivel puede ver las ofertas unos días ANTES que nadie (2026-10-07,
      // Platino; desde el 2026-10-19 lo que diga `dias_anticipo_ofertas`),
      // marcadas «pronto». Se piden con la ventana más larga posible (14 días,
      // el tope del CHECK en la base) y se recortan acá según el nivel.
      const masAdelante = (dias: number) => new Date(Date.parse(`${hoy}T12:00:00Z`) + dias * 86400_000).toISOString().slice(0, 10);
      const ventanaMaxima = masAdelante(14);
      // Todo A LA VEZ (2026-10-14). Antes eran siete viajes en fila —nivel,
      // ofertas, ficha, salas, muestras, firma— y la pestaña tardaba ~0.75 s
      // de mediana y hasta varios segundos. Así no esperan a saber el nivel.
      const [acceso, { data: filasTodas, error }, socio, { data: salas, error: eB }, muestras] = await Promise.all([
        accesoDeNivel(customerId),
        admin.from("ofertas_clientes")
          .select("id, titulo, descripcion, etiqueta, condiciones, imagen_path, inicio, fin, exclusiva, branch_ids, descuento_tipo, descuento_monto, productos, acento, nivel_minimo")
          .eq("publicada", true).lte("inicio", ventanaMaxima).gte("fin", hoy)
          .order("orden", { ascending: true }).order("fin", { ascending: true })
          .limit(120),
        customerId
          ? admin.from("customers").select("acepta_programa_puntos, acumula_puntos").eq("id", customerId).maybeSingle()
            .then(({ data: c, error: eC }: any) => { if (eC) throw eC; return c?.acepta_programa_puntos !== false && c?.acumula_puntos !== false; })
          : Promise.resolve(false),
        salasDeLaRed(admin),
        muestrasDe(admin, customerId, "oferta"),
      ]);
      if (error) throw error;
      const tope = acceso.dias > 0 ? masAdelante(acceso.dias) : hoy;
      // deno-lint-ignore no-explicit-any
      const filas = (filasTodas ?? []).filter((o: any) => o.inicio <= tope).slice(0, 50);
      if (eB) console.error("no se pudieron leer las salas:", eB.message);
      const nombreSala = new Map((salas ?? []).map((b: any) => [b.id, sucursal(b.name)]));

      // Firmadas en UNA llamada, por 12 horas y reusadas entre aperturas
      // (`firmarOfertas`): una URL nueva cada vez hacía que el teléfono
      // volviera a bajar la misma foto.
      const firmadas = await firmarOfertas(admin, [...filas, ...muestras].map((o: any) => o.imagen_path));
      // deno-lint-ignore no-explicit-any
      const ofertas: Record<string, any>[] = (filas ?? []).map((o: any) => {
        const imagen = o.imagen_path ? firmadas.get(o.imagen_path) ?? null : null;
        const disponible = !o.exclusiva || socio;
        return {
          id: o.id, titulo: o.titulo, etiqueta: o.etiqueta, imagen, imagen_clave: o.imagen_path ?? null, inicio: o.inicio, fin: o.fin, acento: o.acento ?? "magenta",
          exclusiva: o.exclusiva, disponible, pronto: o.inicio > hoy,
          // Exclusiva por nivel: todos la VEN (es la invitación); reservarla,
          // sólo quien llega. Sin sesión, nunca.
          nivel_minimo: o.nivel_minimo ?? null,
          disponible_para_ti: !!customerId && disponible && alcanzaNivel(o.nivel_minimo, acceso),
          // Lo exclusivo se ANUNCIA a quien no es socio —es la invitación a
          // serlo— pero el detalle sólo lo ve quien puede usarlo.
          descripcion: disponible ? o.descripcion : null,
          condiciones: disponible ? o.condiciones : null,
          // La oferta de un descuento de la caja: qué rebaja y en qué productos,
          // con el precio antes y después. Lo exclusivo no lo muestra a quien no
          // es socio, igual que el texto.
          descuento: o.descuento_tipo ? { tipo: o.descuento_tipo, monto: Number(o.descuento_monto) } : null,
          productos: disponible && Array.isArray(o.productos) ? o.productos : [],
          salas: Array.isArray(o.branch_ids) && o.branch_ids.length
            ? o.branch_ids.map((id: number) => nombreSala.get(id)).filter(Boolean) : null,
        };
      });
      for (const m of muestras) {
        const disponible = !m.exclusiva || socio;
        ofertas.push({
          id: `muestra-${m.id}`, titulo: m.titulo, etiqueta: m.etiqueta ?? null,
          imagen: m.imagen_path ? firmadas.get(m.imagen_path) ?? null : null, imagen_clave: m.imagen_path ?? null,
          inicio: m.inicio, fin: m.fin, acento: m.acento ?? "magenta", exclusiva: !!m.exclusiva, disponible,
          nivel_minimo: m.nivel_minimo ?? null,
          disponible_para_ti: !!customerId && disponible && alcanzaNivel(m.nivel_minimo ?? null, acceso),
          descripcion: disponible ? m.descripcion ?? null : null,
          condiciones: disponible ? m.condiciones ?? null : null,
          descuento: m.descuento ?? null,
          productos: disponible && Array.isArray(m.productos) ? m.productos : [],
          salas: Array.isArray(m.salas) && m.salas.length ? m.salas.map(sucursal) : null,
        });
      }
      return { ok: true, ofertas, socio };
    };

    if (accion === "ofertas_publicas") return json(await ofertasPara(null));

    // Las HISTORIAS (carrusel tipo estados): vigentes y publicadas, con la foto
    // firmada. Con ficha, se suman sus muestras.
    // deno-lint-ignore no-explicit-any
    const historiasPara = async (customerId: number | null): Promise<any> => {
      // Duran 24 horas desde que se publican (`publicada_at` lo pone la base).
      const hace24h = new Date(Date.now() - 24 * 3600_000).toISOString();
      // Las historias y las muestras a la vez: no dependen una de otra.
      const [{ data: filas, error }, muestras] = await Promise.all([
        admin.from("app_historias")
          .select("id, titulo, rotulo, texto, imagen_path, enlace, boton, inicio, fin, oferta_id, publicada_at")
          .eq("publicada", true).gte("publicada_at", hace24h)
          .order("orden", { ascending: true }).order("created_at", { ascending: false }).limit(20),
        muestrasDe(admin, customerId, "historia"),
      ]);
      if (error) throw error;
      const todas = [...(filas ?? []), ...muestras.map((m) => ({ ...m, id: `muestra-${m.id}` }))];
      const firmadas = await firmarOfertas(admin, todas.map((h) => h.imagen_path));
      return {
        ok: true,
        historias: todas.filter((h) => firmadas.has(h.imagen_path)).map((h) => ({
          id: h.id, titulo: h.titulo, rotulo: h.rotulo ?? null, texto: h.texto ?? null, imagen: firmadas.get(h.imagen_path), imagen_clave: h.imagen_path,
          enlace: h.enlace ?? null, boton: h.boton ?? null, fin: h.fin,
          // «Reservar» abre esta oferta; «Más información» va al WhatsApp de la empresa.
          oferta_id: h.oferta_id ?? null,
          publicada_at: h.publicada_at ?? null,
        })),
        whatsapp: WHATSAPP_EMPRESA,
      };
    };
    if (accion === "historias_publicas") return json(await historiasPara(null));

    // Quién vio cada historia (2026-10-06): el portal cuenta las vistas y quién
    // tocó el botón. Sin cuenta, por un identificador aleatorio del teléfono.
    // Las muestras (`muestra-…`) no se anotan.
    // deno-lint-ignore no-explicit-any
    const anotarVista = async (b: any, customerId: number | null) => {
      const id = String(b?.id ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ ok: true, anotada: false });
      const disp = typeof b?.dispositivo === "string" && /^[A-Za-z0-9-]{8,64}$/.test(b.dispositivo) ? b.dispositivo : null;
      if (!customerId && !disp) return json({ ok: true, anotada: false });
      const { error } = await admin.rpc("app_historia_registrar_vista", {
        p_historia: id, p_customer: customerId, p_dispositivo: disp, p_boton: b?.boton === true,
      });
      // Una historia borrada entre que se cargó y se vio: no es un error de la app.
      if (error && error.code !== "23503") throw error;
      return json({ ok: true, anotada: !error });
    };
    if (accion === "historia_vista_publica") return await anotarVista(body, null);

    // ── Banners (2026-10-07): las imágenes horizontales de arriba del
    // catálogo, que se suben en el portal. Públicos, con su foto firmada.
    // Los BANNERS de la Tienda. Con ficha (`banners_mios`, 2026-11-05) se
    // suman sus MUESTRAS (`app_cliente_muestras`, tipo «banner»), igual que en
    // las historias: un banner de ejemplo para ver el diseño mientras el
    // portal no tenga ninguno publicado. Los demás no las ven.
    // deno-lint-ignore no-explicit-any
    const bannersPara = async (customerId: number | null): Promise<any> => {
      const hoy = hoySV();
      const [{ data: filas, error }, muestras] = await Promise.all([
        admin.from("app_banners")
          .select("id, titulo, titulo_visible, imagen_path, oferta_id, enlace")
          .eq("publicada", true).lte("inicio", hoy).gte("fin", hoy)
          .order("orden", { ascending: true }).order("created_at", { ascending: false }).limit(10),
        muestrasDe(admin, customerId, "banner"),
      ]);
      if (error) throw error;
      const todas = [...(filas ?? []), ...muestras.map((m) => ({ ...m, id: `muestra-${m.id}` }))];
      const firmadas = await firmarOfertas(admin, todas.map((b: any) => b.imagen_path));
      return {
        ok: true,
        banners: todas.filter((b: any) => firmadas.has(b.imagen_path)).map((b: any) => ({
          id: b.id, titulo: b.titulo, titulo_visible: !!b.titulo_visible, imagen: firmadas.get(b.imagen_path),
          imagen_clave: b.imagen_path, oferta_id: b.oferta_id ?? null, enlace: b.enlace ?? null,
        })),
      };
    };
    if (accion === "banners") return json(await bannersPara(null));

    // ── La frase del día (2026-11-03): la que el equipo cargó en el portal
    // para hoy, o `frase: null` y la app usa las suyas. Pública como los
    // banners (es la misma para todos). La función anota qué frase de la cola
    // salió hoy, con un candado para que no salgan dos el mismo día.
    if (accion === "frase_del_dia") {
      const { data, error } = await admin.rpc("app_frase_del_dia");
      if (error) throw error;
      return json({ ok: true, frase: data ?? null });
    }

    // ── Catálogo (2026-10-07): precio de viñeta y precio VIP, y dónde hay.
    // Público como la vitrina: no hace falta cuenta para mirar precios.
    //
    // Precio de mayoreo (2026-10-12): `app_catalogo` y `app_catalogo_producto`
    // traen `precio_mayoreo` (lista Mayoreo) y `precio_plus` (Mayoreo Plus).
    // NUNCA salen tal cual: se quitan siempre y, sólo a quien le corresponde,
    // se devuelve UN precio normalizado (`precio_tuyo` + `precio_tuyo_nombre`).
    // Le corresponde al cliente mayorista aprobado (su lista) y al personal
    // (Mayoreo Plus, por política). Lo comprado a precio de personal no
    // acumula puntos salvo que además sea mayorista aprobado
    // (`precio_tuyo_sin_puntos`). La cuenta de prueba puede pedir
    // `prueba_precio` para ver cómo se ve.
    // `conPrueba = false` al COBRAR: el precio de prueba es sólo para mirar.
    const condicionDePrecio = async (conPrueba = true): Promise<{ clave: string | null; sinPuntos: boolean }> => {
      const nada = { clave: null, sinPuntos: false };
      const tk = String(body?.token ?? "");
      if (tk.length < 30) return nada;
      const { data: s, error } = await admin.from("app_cliente_sesiones")
        .select("customer_id, ultimo_uso_at, revocada_at").eq("token_hash", await sha256(tk)).maybeSingle();
      if (error) { console.error("catálogo: sesión", error.message); return nada; }
      if (!s?.customer_id || s.revocada_at || Date.now() - new Date(s.ultimo_uso_at).getTime() > DIAS_SESION * 86400_000) return nada;
      const pp = String(body?.prueba_precio ?? "");
      if (conPrueba && (pp === "mayoreo" || pp === "mayoreo_plus") && await esDePrueba(s.customer_id)) return { clave: pp, sinPuntos: false };
      const [{ data: m, error: eM }, { data: emp, error: eE }] = await Promise.all([
        admin.rpc("mayorista_de", { p_customer: s.customer_id }),
        admin.rpc("cliente_es_empleado", { p_customer: s.customer_id }),
      ]);
      if (eM) console.error("catálogo: mayoreo", eM.message);
      if (eE) console.error("catálogo: personal", eE.message);
      const mayorista = !eM && (m as any)?.estado === "aprobado";
      if (mayorista) {
        // Personal que además es mayorista: el mejor de los dos, y acumula.
        return { clave: (m as any).precio === "mayoreo_plus" || (!eE && emp === true) ? "mayoreo_plus" : "mayoreo", sinPuntos: false };
      }
      if (!eE && emp === true) return { clave: "mayoreo_plus", sinPuntos: true };
      return nada;
    };
    // El precio de la lista del cliente, escrito UNA vez para el catálogo y el
    // cobro (2026-10-19). Los dos números vienen ya de `precio_de_lista` (la
    // regla única en la base: techo = el menor entre viñeta y VIP; el Plus es
    // el menor entre Plus y Mayoreo). Acá sólo se elige cuál le toca y con qué
    // nombre: si el «Plus» de un producto es en realidad su Mayoreo (no tiene
    // uno mejor), se nombra y se guarda como Mayoreo, que es la lista con la
    // que la sala lo tiene que facturar.
    const precioDeLista = (clave: string | null, mayoreo: unknown, plus: unknown):
      { precio: number | null; lista: "mayoreo" | "mayoreo_plus" | null; nombre: string | null } => {
      const may = mayoreo == null ? null : Number(mayoreo);
      const pl = plus == null ? null : Number(plus);
      if (clave === "mayoreo_plus" && pl != null && (may == null || pl < may)) return { precio: pl, lista: "mayoreo_plus", nombre: "Mayoreo Plus" };
      if ((clave === "mayoreo_plus" || clave === "mayoreo") && may != null) return { precio: may, lista: "mayoreo", nombre: "Mayoreo" };
      return { precio: null, lista: null, nombre: null };
    };
    // deno-lint-ignore no-explicit-any
    const conPrecioTuyo = (cond: { clave: string | null; sinPuntos: boolean }) => (x: any) => {
      const { precio_mayoreo, precio_plus, ...resto } = x ?? {};
      const { precio: tuyo, nombre } = precioDeLista(cond.clave, precio_mayoreo, precio_plus);
      return { ...resto, precio_tuyo: tuyo, precio_tuyo_nombre: nombre, precio_tuyo_sin_puntos: tuyo != null && cond.sinPuntos };
    };
    // El mayoreo es por presentación CERRADA (2026-10-12, condiciones de
    // mayoreo; usuario: «si selecciono unidades, se pone el precio
    // preferencial»): la lista Mayoreo / Mayoreo Plus vale sólo para la
    // presentación de mayor `factor` (la caja). Las menores —unidades sueltas,
    // blíster— van a precio Preferente (VIP) o, sin él, de viñeta: a esas no
    // se les pone `precio_tuyo` y la app muestra el Preferente de siempre.
    // La MISMA regla cobra `reservar_carrito`.
    // deno-lint-ignore no-explicit-any
    const factorMayor = (lista: any[]) => Math.max(1, ...lista.map((x: any) => Number(x?.factor) || 1));
    // ── El precio SIN CUENTA (2026-12-21) ─────────────────────────────────
    // `app_precios_invitado` es la misma función que cobra la compra sin
    // cuenta: lo que se muestra es lo que se cobra. Sólo se pide cuando no hay
    // sesión, para no alargarle el catálogo a quien sí la tiene.
    const sinCuenta = String(body?.token ?? "").length < 30;
    const preciosInvitado = async (ids: number[]): Promise<PrecioInvitado[]> => {
      const { data, error } = await admin.rpc("app_precios_invitado", { p_ids: ids });
      if (error) throw error;
      return Array.isArray(data) ? data : [];
    };
    // deno-lint-ignore no-explicit-any
    const conPrecioPublico = async (productos: any[]) => !sinCuenta || !productos.length ? productos
      : conPublico(productos, await preciosInvitado(productos.map((x) => Number(x.id))));
    // ¿Se puede comprar sin cuenta ahora? Con esto la app muestra u oculta el
    // botón. Que falle la lectura no tumba el catálogo: sale apagado.
    const compraSinCuentaActiva = async () => {
      if (!pasarelaLista(null)) return false;
      const { data, error } = await admin.from("app_ajustes").select("invitado_activo").limit(1).maybeSingle();
      if (error) console.error("app-clientes: ajuste de la compra sin cuenta:", error.message);
      return data?.invitado_activo === true;
    };
    // Lo que el carrito pregunta de sus productos, con cuenta y sin ella.
    const datosDelCarrito = async () => {
      const ids: number[] = (Array.isArray(body?.ids) ? body.ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, 20);
      if (!ids.length) return { ids, pedidos: [], datos: { existencias: [], salas: [] } };
      const [{ data, error }, { data: salas, error: eS }, rec, unidades] = await Promise.all([
        admin.rpc("app_carrito_existencias", { p_ids: ids }),
        farmaciasParaClientes(admin),
        // `receta_ids` (2026-10-12): los que piden foto de la receta al reservar
        // (desde el 2026-10-19, con la regla del libro).
        bajoReceta(admin, ids),
        unidadesPorSala(admin, ids),
      ]);
      if (error) throw error;
      if (eS) throw eS;
      // `alcance` (2026-10-15): si la app manda `items` ({ id, factor }), por
      // cada uno y cada sala, cuántos de esa presentación alcanzan (tope 5,
      // contado en unidades). Así el carrito distingue «tiene todo» de «tiene
      // 1 de los 3 que pides».
      const pedidos: { id: number; factor: number }[] = (Array.isArray(body?.items) ? body.items : []).slice(0, 20)
        // deno-lint-ignore no-explicit-any
        .map((x: any) => ({ id: Number(x?.id), factor: Number(x?.factor) || 1 })).filter((x: { id: number }) => ids.includes(x.id));
      const alcance = pedidos.flatMap((x) => [...(unidades.get(x.id) ?? new Map<number, number>()).entries()]
        .map(([b, u]) => ({ product_id: x.id, factor: x.factor, branch_id: b, alcance: alcanceDe(u, x.factor) })));
      return { ids, pedidos, datos: { existencias: data ?? [], alcance, receta_ids: [...rec],
        habitual: await cantidadHabitual(admin, ids),
        // deno-lint-ignore no-explicit-any
        salas: (salas ?? []).map((b: any) => ({ id: b.id, sala: sucursal(b.name), direccion: b.address })) } };
    };

    // «Hay una versión nueva» (2026-10-29): la última compilación subida de la
    // app, para que avise. Pública: también la ve quien mira sin cuenta.
    if (accion === "version_publicada") {
      const plataforma = String(body?.plataforma ?? "");
      if (plataforma !== "ios" && plataforma !== "android") return json({ ok: false, mensaje: "Plataforma no válida." });
      const { data, error } = await admin.from("app_version_publicada").select("version, build, enlace")
        .eq("app", "clientes").eq("plataforma", plataforma).maybeSingle();
      if (error) throw error;
      return json({ ok: true, version: data?.version ?? null, build: data?.build ?? null, enlace: data?.enlace ?? null });
    }
    if (accion === "catalogo") {
      const q = String(body?.q ?? "").slice(0, 60);
      const desde = Math.max(0, Math.min(1000, Number(body?.desde) || 0));
      const limite = Math.max(1, Math.min(50, Number(body?.limite) || 30));
      const [{ data, error }, cond, activa] = await Promise.all([
        admin.rpc("app_catalogo", { p_q: q, p_desde: desde, p_limite: limite }),
        condicionDePrecio(),
        sinCuenta ? compraSinCuentaActiva() : null,
      ]);
      if (error) throw error;
      const d: any = data ?? {};
      return json({ ok: true, ...d, ...(sinCuenta ? { sin_cuenta: activa } : {}), productos: await conPrecioPublico((Array.isArray(d.productos) ? d.productos : []).map(conPrecioTuyo(cond))) });
    }
    // «Ver todos» de los laboratorios en la Tienda (2026-11-09).
    if (accion === "catalogo_laboratorios") {
      const { data, error } = await admin.rpc("app_catalogo_laboratorios");
      if (error) throw error;
      return json({ ok: true, laboratorios: Array.isArray(data) ? data : [] });
    }
    // «Mismo principio activo» en la ficha (2026-11-09): el orden lo decide la
    // base, con los laboratorios marcados en el portal por delante.
    if (accion === "catalogo_mismo_principio") {
      const id = Number(body?.id);
      if (!Number.isInteger(id) || id <= 0) return json({ ok: false, mensaje: "Producto no válido." });
      const [{ data, error }, cond] = await Promise.all([
        admin.rpc("app_catalogo_mismo_principio", { p_id: id }),
        condicionDePrecio(),
      ]);
      if (error) throw error;
      return json({ ok: true, productos: await conPrecioPublico((Array.isArray(data) ? data : []).map(conPrecioTuyo(cond))) });
    }
    // Escáner de la Tienda (2026-11-09): de un código de barras al producto. Un
    // UPC puede llegar con un cero de más o de menos según el teléfono.
    if (accion === "catalogo_por_codigo") {
      const codigo = String(body?.codigo ?? "").trim();
      if (!/^\d{6,14}$/.test(codigo)) return json({ ok: true, id: null });
      const sinCeros = codigo.replace(/^0+/, "");
      // Hay fichas con «0» como código: sin esto, un código de ceros las encontraba.
      if (sinCeros.length < 6) return json({ ok: true, id: null });
      const variantes = [...new Set([codigo, sinCeros, `0${sinCeros}`])];
      const { data, error } = await admin.from("products").select("id, activo, oculto_en_ventas")
        .in("codigo_barras", variantes).limit(10);
      if (error) throw error;
      const vivos = (data ?? []).filter((p) => p.activo !== false && !p.oculto_en_ventas);
      if (!vivos.length) return json({ ok: true, id: null });
      const { data: ocultos, error: eO } = await admin.from("app_catalogo_ocultos").select("product_id").in("product_id", vivos.map((p) => p.id));
      if (eO) throw eO;
      const fuera = new Set((ocultos ?? []).map((o) => o.product_id));
      return json({ ok: true, id: vivos.find((p) => !fuera.has(p.id))?.id ?? null });
    }

    if (accion === "catalogo_producto") {
      const id = Number(body?.id);
      if (!Number.isInteger(id) || id <= 0) return json({ ok: false, mensaje: "Producto no válido." });
      const [{ data, error }, { data: salas, error: eS }, cond, unidades, publicos, activa] = await Promise.all([
        admin.rpc("app_catalogo_producto", { p_id: id }),
        salasDeLaRed(admin).then((r) => ({ ...r, data: r.data?.filter(atiendeClientes) ?? null })),
        condicionDePrecio(),
        unidadesPorSala(admin, [id]).then((m) => m.get(id) ?? new Map<number, number>()),
        sinCuenta ? preciosInvitado([id]) : Promise.resolve([]),
        sinCuenta ? compraSinCuentaActiva() : null,
      ]);
      if (error) throw error;
      if (eS) throw eS;
      if (!data) return json({ ok: false, mensaje: "Este producto ya no está en el catálogo." });
      const nombre = new Map((salas ?? []).map((b: any) => [Number(b.id), sucursal(b.name)]));
      // deno-lint-ignore no-explicit-any
      const d: any = data;
      // Dos filas iguales (misma presentación y precio) se muestran una vez.
      const vistas = new Set<string>();
      const caja = factorMayor(d.presentaciones ?? []);
      const sinLista = { clave: null, sinPuntos: false };
      return json({
        ok: true,
        ...(sinCuenta ? { sin_cuenta: activa } : {}),
        producto: {
          ...d,
          presentaciones: (d.presentaciones ?? []).filter((x: any) => {
            const k = `${x.tipo}|${x.precio}|${x.precio_vip}`;
            if (vistas.has(k)) return false;
            vistas.add(k);
            return true;
          }).map((x: any) => conPrecioTuyo((Number(x?.factor) || 1) === caja ? cond : sinLista)(x))
            .map((x: any) => sinCuenta ? { ...x, ...publicoDe(publicos.find((q) => q.factor === (Number(x?.factor) || 1))) } : x),
          // `alcance` (2026-10-15): por factor de presentación, cuántas alcanzan en
          // esa sala (tope 5), contado en UNIDADES — una caja de 100 no cabe en
          // 40 sueltas —. `nivel` también sale de las unidades: antes una caja
          // de 100 contaba como «1» y decía «Pocas unidades».
          existencias: (d.existencias ?? []).filter((e: any) => nombre.has(Number(e.branch_id)))
            .map((e: any) => {
              const u = unidades.get(Number(e.branch_id));
              if (u == null) return { ...e, sala: nombre.get(Number(e.branch_id)) };
              const alcance = Object.fromEntries([...new Set((d.presentaciones ?? []).map((x: any) => Number(x?.factor) || 1))]
                .map((f) => [f, alcanceDe(u, f as number)]));
              return { ...e, nivel: u >= 5 ? "hay" : "pocas", alcance, sala: nombre.get(Number(e.branch_id)) };
            }),
          salas: [...nombre.entries()].map(([id, n]) => ({ id, sala: n })),
        },
        whatsapp: WHATSAPP_EMPRESA,
      });
    }

    // Las salas: dirección, teléfonos y horario, y si está abierta AHORA (hora
    // de El Salvador). Pública: se ve también sin cuenta.
    if (accion === "salas") {
      // El horario lo decide la base (especial > feriado > semanal): los próximos
      // 7 días, uno por día de la semana.
      const [{ data, error }, { data: horarios, error: eH }] = await Promise.all([
        farmaciasParaClientes(admin),
        admin.rpc("horario_de_farmacias", { p_desde: new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10), p_dias: 7 }),
      ]);
      if (error || eH) throw error ?? eH;
      // La foto REAL de cada sucursal, cuando se suba: `branches.settings.foto_app`
      // (ruta en el bucket ofertas-clientes). Mientras no esté, la app pone una
      // de stock.
      const rutasFoto = (data ?? []).map((b: any) => b.settings?.foto_app).filter(Boolean);
      const fotos = await firmarOfertas(admin, rutasFoto);
      const sv = new Date(Date.now() - 6 * 3600_000);
      const dia = sv.getUTCDay();
      const ahora = sv.getUTCHours() * 60 + sv.getUTCMinutes();
      const minutos = (h: string) => { const m = String(h ?? "").match(/(\d{1,2}):(\d{2})/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
      // deno-lint-ignore no-explicit-any
      const salas = (data ?? []).map((b: any) => {
        const horario = [0, 1, 2, 3, 4, 5, 6].map((d) => {
          // deno-lint-ignore no-explicit-any
          const h = (horarios ?? []).find((x: any) => Number(x.branch_id) === Number(b.id) && x.dia === d);
          return { dia: d, abre: h?.abre ?? null, cierra: h?.cierra ?? null };
        });
        const hoy = horario[dia];
        const a = minutos(hoy.abre ?? ""), c = minutos(hoy.cierra ?? "");
        return {
          id: b.id, nombre: sucursal(b.name), direccion: b.address,
          foto: b.settings?.foto_app ? fotos.get(b.settings.foto_app) ?? null : null, foto_clave: b.settings?.foto_app ?? null, telefono: b.phone, celular: b.cell, horario,
          abierta: a != null && c != null && ahora >= a && ahora < c,
          cierra_hoy: hoy.cierra, abre_hoy: hoy.abre,
          // Dónde está (`settings.location`, la misma que usan las rutas de
          // reparto): la app ordena «más cercanas» en el TELÉFONO, así que la
          // ubicación de la persona nunca viaja al servidor (2026-10-08).
          ...coordenadas(b.settings?.location),
        };
      });
      return json({ ok: true, salas });
    }

    // ── Comprar SIN CUENTA (2026-12-21) ───────────────────────────────────
    // Todo se decide en la base (`invitado_*`), en una transacción: la clave de
    // envío se busca antes de validar, un rechazo la anula, y el pedido nace
    // recién al pagar. Contrato con la app: `rechazada` y `no_existe` sólo
    // cuando es seguro; cualquier falla sale por el catch, sin decirlo, y la
    // app la trata como duda.
    if (accion === "reserva_terminos" && sinCuenta) return json({ ok: true, ...TERMINOS_RESERVA_INVITADO });
    if (accion === "invitado_existencias") {
      const [{ ids, pedidos, datos }, activa] = await Promise.all([datosDelCarrito(), compraSinCuentaActiva()]);
      return json({ ok: true, sin_cuenta: activa, ...datos, pago_en_linea: pasarelaLista(null),
        precios: preciosDelCarrito(pedidos, ids.length ? await preciosInvitado(ids) : []) });
    }
    // deno-lint-ignore no-explicit-any
    const leerInvitado = async (por: { p_token: string } | { p_id: number }): Promise<any> => {
      const { data, error } = await admin.rpc("invitado_reserva_leer", por);
      if (error) throw error;
      return data;
    };
    // UN enlace por reserva: lo crea quien toma el candado en la base, y no se
    // entrega si no quedó guardado. Sin enlace la reserva sigue; se crea al
    // reintentar o al leerla.
    const enlaceInvitado = async (id: number): Promise<{ url: string; prueba: boolean } | null> => {
      const guardado = (r: any) => (r?.pago?.url && r.pago.minutos < MINUTOS_ENLACE ? { url: String(r.pago.url), prueba: r.pago.prueba === true } : null);
      const r = await leerInvitado({ p_id: id });
      if (!r || r.estado !== "por_pagar") return null;
      if (r.pago.url) return guardado(r);
      if (!pasarelaLista(null)) return null;
      const { data: mio, error } = await admin.rpc("invitado_enlace_tomar", { p_id: id });
      if (error) throw error;
      if (!mio) {
        // Otra petición lo está creando: se le da un momento.
        await new Promise((ok) => setTimeout(ok, 2000));
        return guardado(await leerInvitado({ p_id: id }));
      }
      try {
        const enlace = await crearEnlace({
          identificador: r.pago.identificador, monto: Number(r.total), producto: `Pedido ${r.pedido} (${r.productos.length} productos)`,
          descripcion: `Pedido ${r.pedido} · retiro en ${sucursal(r.sala) ?? "sucursal"}`,
          urlVuelta: `${Deno.env.get("SUPABASE_URL")}/functions/v1/n1co-pagos?ref=${encodeURIComponent(r.pago.identificador)}`,
          minutos: MINUTOS_ENLACE, items: r.pago.items,
        });
        return await guardarEnlace(admin, "identificador", r.pago.identificador, enlace) ? { url: enlace.url, prueba: enlace.prueba } : null;
      } catch (e) {
        console.error("app-clientes: enlace sin cuenta:", (e as Error)?.message ?? e);
        return null;
      }
    };
    // La red de donde viene, sólo como huella y sólo para el tope de intentos.
    const origenInvitado = async () => ip === "desconocida" ? null : (await sha256(`invitado:${ip}`)).slice(0, 32);
    if (accion === "invitado_envio") {
      const { data, error } = await admin.rpc("invitado_envio_consultar", { p_clave: String(body?.clave_envio ?? ""), p_origen: await origenInvitado() });
      if (error) throw error;
      return json(data?.existe ? { ok: true, existe: true, token: data.token, pedido: data.pedido } : { ok: true, existe: false });
    }
    if (accion === "invitado_reservar") {
      const falta = faltaDelNombre(body?.nombres, body?.apellidos) ?? (duiValido(limpiarDoc(body?.documento)) ? null : "Revisa tu DUI.");
      if (falta) return json(respuestaAlReservar({ estado: "rechazada", motivo: "datos", mensaje: falta }, null));
      const { data: r, error } = await admin.rpc("invitado_reserva_crear", { p: {
        clave_envio: String(body?.clave_envio ?? ""), nombres: String(body?.nombres ?? ""), apellidos: String(body?.apellidos ?? ""),
        documento: limpiarDoc(body?.documento), telefono: telSV(body?.telefono), branch_id: Math.trunc(Number(body?.branch_id)) || 0,
        items: Array.isArray(body?.items) ? body.items : null, total_esperado: Number(body?.total_esperado) || 0,
        acepta_terminos: aceptoLasCondiciones(body?.acepta_terminos), terminos_version: TERMINOS_RESERVA_INVITADO.version,
        pago_listo: pasarelaLista(null), origen: await origenInvitado(),
      } });
      if (error) throw error;
      if (r?.estado === "rechazada") return json(respuestaAlReservar(r, null));
      // La reserva YA existe: que el enlace falle no puede esconder el token.
      const pago = await enlaceInvitado(Number(r.id)).catch((e) => { console.error("app-clientes: enlace sin cuenta:", e?.message ?? e); return null; });
      return json(respuestaAlReservar(r, pago));
    }
    // Le pregunta al cobro por una reserva sin pagar cuyo enlace ya no sirve.
    // Vence SÓLO si contestó que no está pagada; si falla o no se entiende,
    // sigue «por pagar» y el cron vuelve a preguntar.
    // deno-lint-ignore no-explicit-any
    const revisarPagoInvitado = async (r: any) => {
      const orden = r.pago.codigo ? await consultarOrden(String(r.pago.codigo)) : null;
      const que = alRevisarElPago(orden);
      if (que === "confirmar") {
        // Pagada y sin confirmar: el mismo camino de la vuelta del navegador.
        await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/n1co-pagos?ref=${encodeURIComponent(r.pago.identificador)}`,
          { redirect: "manual", signal: AbortSignal.timeout(20_000) }).then((x) => x.body?.cancel());
      } else if (que === "vencer") {
        const { error } = await admin.rpc("invitado_vencer", { p_id: Number(r.id), p_no_pagada: orden != null });
        if (error) throw error;
      }
    };
    if (accion === "invitado_reserva") {
      const tk = String(body?.token ?? "");
      let r = /^[0-9a-f]{64}$/.test(tk) ? await leerInvitado({ p_token: tk }) : null;
      if (!r) return json({ ok: false, no_existe: true });
      const id = Number(r.id);
      let url: string | null = null;
      if (r.estado === "por_pagar" && r.pago.minutos >= MINUTOS_PARA_REVISAR) {
        try {
          await revisarPagoInvitado(r);
          r = await leerInvitado({ p_id: id }) ?? r;
        } catch (e) { console.error("app-clientes: revisar pago sin cuenta:", (e as Error)?.message ?? e); }
      } else if (r.estado === "por_pagar") {
        url = (await enlaceInvitado(id))?.url ?? null;
      }
      return json({ ok: true, reserva: reservaParaLaApp(r, sucursal(r.sala), url) });
    }
    // La llama `invitado_pagos_revisar()` (cron). No lleva secreto porque no
    // da ni decide nada: quien mande una referencia —que no se adivina— sólo
    // logra que se le pregunte al cobro, igual que la vuelta del navegador.
    if (accion === "invitado_revisar") {
      const refs = (Array.isArray(body?.refs) ? body.refs : [])
        .filter((x: unknown) => typeof x === "string" && /^P-[A-Z0-9]{6}-[0-9a-f]{10}$/.test(x)).slice(0, 10);
      if (!refs.length) return json({ ok: true });
      // Las que ya se preguntaron hace menos de un minuto no vuelven a salir.
      const { data: ids, error } = await admin.rpc("invitado_preguntar_tomar", { p_refs: refs });
      if (error) throw error;
      await Promise.all(((ids ?? []) as number[]).map(async (x) => {
        try {
          const r = await leerInvitado({ p_id: Number(x) });
          if (r?.estado === "por_pagar" && r.pago.minutos >= MINUTOS_PARA_REVISAR) await revisarPagoInvitado(r);
        } catch (e) { console.error("app-clientes: revisar pago sin cuenta:", (e as Error)?.message ?? e); }
      }));
      return json({ ok: true });
    }

    // ════════════════════════════════════════════════════════════════════
    // Con sesión.
    // ════════════════════════════════════════════════════════════════════
    const token = String(body?.token ?? "");
    if (token.length < 30) return json({ ok: false, motivo: "sin_sesion" }, 401);
    const hash = await sha256(token);
    const { data: ses, error: eSes } = await admin.from("app_cliente_sesiones")
      .select("id, customer_id, preregistro_id, ultimo_uso_at, revocada_at, revocada_motivo, acepta_avisos, alcance")
      .eq("token_hash", hash).maybeSingle();
    if (eSes) throw eSes;
    const vencida = ses && Date.now() - new Date(ses.ultimo_uso_at).getTime() > DIAS_SESION * 86400_000;
    // Con «DUI visto» se cierran las sesiones de esa cuenta: la app dice por qué.
    const cierre = ses?.revocada_at ? CIERRES[ses.revocada_motivo ?? ""] : undefined;
    if (cierre) return json({ ok: false, motivo: "sin_sesion", cierre: ses!.revocada_motivo, mensaje: cierre }, 401);
    if (!ses || ses.revocada_at || vencida) return json({ ok: false, motivo: "sin_sesion" }, 401);

    // El uso se anota a lo sumo una vez por hora: anotar cada consulta sería
    // una escritura por pantalla abierta, que es justo el churn que no se quiere.
    if (Date.now() - new Date(ses.ultimo_uso_at).getTime() > 3600_000) {
      const { error } = await admin.from("app_cliente_sesiones")
        .update({ ultimo_uso_at: new Date().toISOString() }).eq("id", ses.id);
      if (error) console.error("no se pudo anotar el uso:", error.message);
    }

    // Un pre-registro se vincula solo el día que la sala crea la ficha con el
    // mismo documento y teléfono. La búsqueda de la ficha recorre `customers`,
    // así que se intenta sólo al pedir el RESUMEN (al abrir la app), no en cada
    // pantalla.
    let customerId: number | null = ses.customer_id;
    if (!customerId && ses.preregistro_id) {
      const { data: pre, error } = await admin.from("app_cliente_preregistros")
        .select("id, documento, telefono, estado, customer_id, acepta_promociones")
        .eq("id", ses.preregistro_id).maybeSingle();
      if (error) throw error;
      if (!pre || pre.estado === "descartado") return json({ ok: false, motivo: "sin_sesion" }, 401);
      if (pre.estado === "vinculado" && pre.customer_id) {
        customerId = pre.customer_id;
      } else if (accion === "resumen") {
        const cli = await buscarCliente(pre.documento, pre.telefono);
        if (cli) {
          customerId = cli.id;
          const { error: eV } = await admin.from("app_cliente_preregistros")
            .update({ estado: "vinculado", customer_id: cli.id, resuelto_at: new Date().toISOString() })
            .eq("id", pre.id).eq("estado", "pendiente");
          if (eV) throw eV;
          await guardarPermisos(cli.id, true, pre.acepta_promociones);
        }
      }
      if (customerId) {
        const { error: eS } = await admin.from("app_cliente_sesiones")
          .update({ customer_id: customerId }).eq("preregistro_id", ses.preregistro_id).is("customer_id", null);
        if (eS) throw eS;
      }
    }

    // ── La sesión de CÓDIGO es limitada (2026-10-19, decisión del dueño) ───
    // El código de 7 letras viene impreso en el ticket: lo tiene cualquiera
    // que vea el papel. Con él se ven los puntos, el saldo, la tarjeta, el
    // nivel y las ofertas; nada más. ESTE es el único sitio que lo decide, y
    // es una LISTA BLANCA: una acción nueva queda cerrada para el código hasta
    // que alguien la agregue aquí a propósito. Cualquier valor que no sea
    // 'completo' cuenta como código (falla cerrada).
    // Una cuenta limitada ve sólo lo que hizo ella misma en la app: ni lo que
    // la sucursal apartó a su nombre ni saldo a favor (2026-12-21).
    let soloLoSuyo = false;
    const origenes = () => (soloLoSuyo ? ["app"] : ["app", "sucursal"]);
    if (ses.alcance !== "completo") {
      const permitida = CON_CODIGO.has(accion)
        // Avisos al teléfono: se pueden APAGAR, no encender — los avisos
        // hablan de reservas, chat y facturas, que el código no ve.
        || (accion === "avisos" && body?.acepta !== true);
      // El código del ticket tampoco abre los puntos de una cuenta sin «DUI
      // visto» (2026-12-21): valen las dos listas a la vez.
      const sinDui = !!customerId && await duiPorConfirmar(customerId);
      soloLoSuyo = sinDui;
      if (sinDui && !SIN_DUI_VISTO.has(accion)) return json(DUI_POR_CONFIRMAR, 403);
      if (!permitida) {
        return json({ ok: false, motivo: "requiere_documento", alcance: "codigo",
          mensaje: "Para ver esto, entra con tu DUI y teléfono." }, 403);
      }
      // deno-lint-ignore no-explicit-any
      if (accion === "resumen") recorte = sinDui ? (b: any) => resumenConCodigo(resumenSinDuiVisto(b)) : resumenConCodigo;
    } else if (customerId && await duiPorConfirmar(customerId)) {
      // Registrada en la app y sin «DUI visto» (2026-12-21): compra y ve sus
      // pedidos; lo demás espera a que la sucursal vea el DUI.
      soloLoSuyo = true;
      if (!SIN_DUI_VISTO.has(accion)) return json(DUI_POR_CONFIRMAR, 403);
      if (["cancelar_reserva", "pagar_reserva", "prorrogar_reserva", "pedir_prorroga", "receta_subir_url", "receta_confirmar", "quitar_receta"].includes(accion)) {
        // Los encargos no son para estas cuentas, tampoco su prórroga.
        if (accion === "pedir_prorroga" && body?.tipo === "encargo") return json(DUI_POR_CONFIRMAR, 403);
        const ids = [...new Set([...(Array.isArray(body?.ids) ? body.ids : []), body?.id ?? body?.reserva_id].map(Number).filter((n) => Number.isFinite(n) && n > 0))];
        if (ids.length > 50) return json({ ok: false, mensaje: "Son demasiadas reservas a la vez." });
        if (ids.length) {
          const { data, error } = await admin.from("app_reservas").select("id").in("id", ids).eq("customer_id", customerId).in("origen", origenes());
          if (error) throw error;
          if ((data ?? []).length !== ids.length) return json({ ok: false, mensaje: "Esa reserva ya no está disponible." });
        }
      }
      if (accion === "resumen") recorte = resumenSinDuiVisto;
    } else if (accion === "resumen") {
      // La app también aprende que la sesión es completa (para quitar el aviso).
      // deno-lint-ignore no-explicit-any
      recorte = (b: any) => (b?.ok === true ? { ...b, alcance: "completo" } : b);
    }

    // ── Cerrar sesión / borrar cuenta: valen también sin ficha ─────────────
    if (accion === "salir") {
      const { error } = await admin.from("app_cliente_sesiones")
        .update({ revocada_at: new Date().toISOString(), push_token: null }).eq("id", ses.id);
      if (error) throw error;
      return json({ ok: true });
    }

    // ── Cerrar las demás sesiones (auditoría 2026-11-04) ───────────────────
    // Para quien perdió un teléfono o sospecha que alguien entró con su
    // código: revoca TODAS las sesiones de la ficha (o del pre-registro) menos
    // ésta. Sólo con sesión completa: no está en CON_CODIGO, así que el
    // portero de arriba ya rechazó a una sesión de código.
    if (accion === "cerrar_otras_sesiones") {
      let q = admin.from("app_cliente_sesiones")
        .update({ revocada_at: new Date().toISOString(), push_token: null })
        .neq("id", ses.id).is("revocada_at", null);
      if (customerId) q = q.eq("customer_id", customerId);
      else if (ses.preregistro_id) q = q.eq("preregistro_id", ses.preregistro_id);
      else return json({ ok: true, cerradas: 0 });
      const { data: cerradas, error } = await q.select("id");
      if (error) throw error;
      return json({ ok: true, cerradas: cerradas?.length ?? 0 });
    }

    if (accion === "borrar_cuenta") {
      // La cuenta de la app es la sesión, los avisos, el pre-registro y lo
      // personal que se subió desde la app (`borrarLoPersonal`). La
      // FICHA no se borra: es un registro fiscal que la ley obliga a guardar, y
      // la sala la usa para facturar. Lo que el cliente sí decide sobre ella
      // —sus permisos— se puede retirar en el mismo gesto (`retirar_permisos`).
      const ahora = new Date().toISOString();
      if (customerId) {
        // Lo personal PRIMERO y las sesiones después (2026-10-19): si algo
        // falla a medio camino, la sesión sigue viva y el mismo botón vuelve
        // a intentarlo. Al revés, la cuenta quedaba a medio borrar y sin
        // forma de terminar desde la app.
        if (body?.retirar_permisos === true) await guardarPermisos(customerId, false, false);
        await borrarLoPersonal(admin, customerId);
        const { error } = await admin.from("app_cliente_sesiones")
          .update({ revocada_at: ahora, push_token: null, acepta_avisos: false })
          .eq("customer_id", customerId).is("revocada_at", null);
        if (error) throw error;
      }
      // El pre-registro se borra aunque ya esté VINCULADO: sus datos (nombre,
      // documento, teléfono, correo, nacimiento) ya viven en la ficha, y
      // guardarlos aparte después de «borrar mi cuenta» no tiene motivo.
      if (ses.preregistro_id) {
        const { error } = await admin.from("app_cliente_preregistros").delete().eq("id", ses.preregistro_id);
        if (error) throw error;
      }
      if (customerId) {
        const { error } = await admin.from("app_cliente_preregistros").delete().eq("customer_id", customerId);
        if (error) throw error;
        // El DUI que declaró tampoco se queda.
        const { error: eDui } = await admin.from("app_cuentas_por_confirmar").update({ dui_declarado: null })
          .eq("customer_id", customerId).neq("estado", "confirmada");
        if (eDui) throw eDui;
      }
      const { error: eYo } = await admin.from("app_cliente_sesiones")
        .update({ revocada_at: ahora, push_token: null }).eq("id", ses.id);
      if (eYo) throw eYo;
      return json({ ok: true });
    }

    if (accion === "avisos") {
      const acepta = body?.acepta === true;
      // La suscripción del navegador (`web:{endpoint, keys}`, la app en la web,
      // 2026-11-14) es más larga que un token de Expo: hasta 2000.
      const crudo = acepta && body?.push_token ? String(body.push_token) : null;
      const pushToken = crudo ? crudo.slice(0, crudo.startsWith("web:") ? 2000 : 200) : null;
      // `formato` (2026-10-20): 2 = la app ya creó el canal secreto de Android
      // (_shared/avisoPrivado.ts). Una versión vieja no lo manda: queda en 1.
      const formato = Number(body?.formato) === 2 ? 2 : 1;
      // `responde` (2026-10-20): la app registró la categoría `chat` con «Responder».
      const responde = body?.responde === true;
      const { error } = await admin.from("app_cliente_sesiones")
        .update({ acepta_avisos: acepta, push_token: pushToken, avisos_formato: formato, avisos_responde: responde }).eq("id", ses.id);
      if (error) throw error;
      return json({ ok: true, acepta });
    }

    // ── Reglas y privacidad del primer inicio (2026-10-14, app/guia.js) ────
    // `documentos_estado`: ¿esta cuenta ya aceptó las versiones vigentes? La
    // app lo pregunta una vez por sesión nueva. `aceptar_documentos`: guarda la
    // aceptación de los dos, cada uno con su versión, la plataforma y la
    // versión de la app. Valen también para el pre-registro (sin ficha): lo
    // aceptado como pre-registro sigue valiendo cuando se vincula la ficha.
    if (accion === "documentos_estado" || accion === "aceptar_documentos") {
      const DOCUMENTOS_VIGENTES = await vigentesHoy(admin);
      const filtro = [
        customerId ? `customer_id.eq.${Number(customerId)}` : null,
        ses.preregistro_id ? `preregistro_id.eq.${ses.preregistro_id}` : null,
      ].filter(Boolean).join(",");
      if (!filtro) return json({ ok: false, motivo: "sin_sesion" }, 401);
      if (accion === "documentos_estado") {
        const { data, error } = await admin.from("app_cliente_aceptaciones")
          .select("documento, version").or(filtro).in("documento", ["reglamento", "aviso"]).limit(200);
        if (error) throw error;
        const tiene = (d: string, v: string) => (data ?? []).some((f: any) => f.documento === d && f.version === v);
        // `conocida` (2026-11-16): la cuenta aceptó ALGUNA versión antes, o sea
        // que ya pasó por la bienvenida en otro teléfono o navegador. La app lo
        // usa para no repetirle la guía ni «Tu nivel» al entrar en otro equipo
        // (lo que se ve se recuerda por equipo; lo aceptado, por cuenta).
        return json({
          ok: true, documentos: DOCUMENTOS_VIGENTES,
          aceptado: tiene("reglamento", DOCUMENTOS_VIGENTES.reglamento) && tiene("aviso", DOCUMENTOS_VIGENTES.aviso),
          conocida: (data ?? []).length > 0,
        });
      }
      // Se acepta lo que la persona tenía delante: si la app trae otra versión
      // (el documento cambió mientras leía), no se anota y se le pide de nuevo.
      if (body?.reglamento_version !== DOCUMENTOS_VIGENTES.reglamento || body?.aviso_version !== DOCUMENTOS_VIGENTES.aviso) {
        return json({ ok: false, motivo: "version", documentos: DOCUMENTOS_VIGENTES,
          mensaje: "Los documentos se actualizaron. Revísalos de nuevo y vuelve a aceptar." });
      }
      const comun = {
        customer_id: customerId ?? null,
        preregistro_id: customerId ? null : ses.preregistro_id,
        sesion_id: ses.id,
        plataforma: plataformaValida(body?.plataforma),
        version_app: body?.version_app == null ? null : String(body.version_app).slice(0, 40),
      };
      const { error } = await admin.from("app_cliente_aceptaciones").insert([
        { ...comun, documento: "reglamento", version: DOCUMENTOS_VIGENTES.reglamento },
        { ...comun, documento: "aviso", version: DOCUMENTOS_VIGENTES.aviso },
      ]);
      if (error) throw error;
      return json({ ok: true, documentos: DOCUMENTOS_VIGENTES });
    }

    // ── Ofertas: las ve también quien está pendiente ──────────────────────
    if (accion === "ofertas") return json(await ofertasPara(customerId));
    if (accion === "historias") return json(await historiasPara(customerId));
    if (accion === "banners_mios") return json(await bannersPara(customerId));
    if (accion === "historia_vista") return await anotarVista(body, customerId);

    // ── Reservas de productos en oferta (2026-10-06) ──────────────────────
    // Reglas en TERMINOS_RESERVA (se muestran antes de la primera reserva y se
    // guardan con su versión). La sucursal las maneja desde el portal.
    // Desde `reglas_v2_desde()` rigen las condiciones del reglamento v2.
    // deno-lint-ignore no-explicit-any
    const reglasVigentes = async (): Promise<any> => {
      const { data, error } = await admin.rpc("reserva_reglas");
      if (error) throw error;
      return data;
    };
    const terminosVigentes = async () => ((await reglasVigentes())?.v2 ? TERMINOS_RESERVA_V2 : TERMINOS_RESERVA);
    if (accion === "reserva_terminos") {
      const reglas = await reglasVigentes();
      return json({ ok: true, ...(reglas?.v2 ? TERMINOS_RESERVA_V2 : TERMINOS_RESERVA), reglas });
    }

    if (accion === "reserva_existencias") {
      const productoId = Number(body?.producto_id);
      if (!productoId) return json({ ok: false, mensaje: "Producto inválido." }, 400);
      // `receta` (2026-10-12): bajo receta se reserva con foto, y la hoja la pide.
      // `alcance` (2026-10-15): cuántas de las que se piden alcanzan en cada
      // sala (tope 5). La oferta se reserva en su presentación MENOR —su precio
      // es el más bajo de viñeta (`productosDeLaFoto`)—, así que se cuenta con
      // ese factor y en unidades.
      const [{ data, error }, rx, { data: facs, error: eFa }, unidades] = await Promise.all([
        admin.rpc("app_cliente_existencias", { p_producto_id: productoId }),
        bajoReceta(admin, [productoId]),
        admin.from("product_precios").select("factor").eq("product_id", productoId).eq("activo", true).gt("vineta", 0),
        unidadesPorSala(admin, [productoId]).then((m) => m.get(productoId) ?? new Map<number, number>()),
      ]);
      if (error) throw error;
      if (eFa) throw eFa;
      const menor = (facs ?? []).length ? Math.max(1, Math.min(...(facs ?? []).map((x: any) => Number(x.factor) || 1))) : 1;
      const sucursales = (data ?? []).map((s: any) => ({ ...s, alcance: alcanceDe(unidades.get(Number(s.branch_id)) ?? 0, menor) }));
      // `habitual` (2026-10-19): cuántas de ESTA presentación (la menor, la de
      // la oferta) se piden de lo normal. La tabla está en unidades.
      const habitual = Math.max(1, Math.floor((await cantidadHabitual(admin, [productoId]))[productoId] / menor));
      return json({ ok: true, sucursales: conSucursal(sucursales), receta: rx.has(productoId), habitual });
    }

    // El cupón del mes ya se raspó (2026-10-09): queda en el servidor, así en
    // otro teléfono o al reinstalar no aparece sin raspar. Sólo su propio cupón.
    if (accion === "cupon_raspado") {
      if (!customerId) return json({ ok: false });
      const id = Number(body?.id);
      if (!Number.isFinite(id)) return json({ ok: false, mensaje: "Cupón inválido." });
      // Un premio que no es puntos vive en `puntos_premios` (2026-10-19).
      if (body?.clase === "premio") {
        const { error: ePr } = await admin.from("puntos_premios").update({ raspado_el: new Date().toISOString() })
          .eq("id", id).eq("customer_id", customerId).is("raspado_el", null);
        if (ePr) throw ePr;
        return json({ ok: true });
      }
      // El cupón de regalo de una promoción (2026-11-30): grupo marcado con `promocion`.
      const consulta = admin.from("puntos_lote").update({ raspado_el: new Date().toISOString() })
        .eq("id", id).eq("customer_id", customerId).is("raspado_el", null);
      const { error } = await (body?.clase === "regalo" ? consulta.not("promocion", "is", null) : consulta.eq("origen", "cupon"));
      if (error) throw error;
      return json({ ok: true });
    }

    // Canjear el código de un cupón de regalo (2026-11-30). Se reparte un solo
    // código para todos: la base decide la ventana (el miércoles 2-dic de 5 a
    // 10 p. m.), una vez por persona (también por DUI) y quién puede recibir
    // puntos (`puntos_canjear_codigo`). Pide sesión COMPLETA —no está en
    // CON_CODIGO—: con el código del ticket cualquiera canjearía por otro.
    if (accion === "cupon_codigo") {
      if (!customerId) {
        return json({ ok: false, mensaje: "Cuando la farmacia confirme tu cuenta podrás usar el cupón." });
      }
      const codigo = String(body?.codigo ?? "").slice(0, 40);
      const { data, error } = await admin.rpc("puntos_canjear_codigo", { p_customer_id: customerId, p_codigo: codigo });
      if (error) throw error;
      return json(data ?? { ok: false, mensaje: "No se pudo usar el cupón. Inténtalo otra vez." });
    }

    // Dónde retirar el premio del raspable (2026-10-19). Las salas de farmacia,
    // con «lo hay» para que el cliente elija una que lo tenga; si elige otra,
    // el premio queda esperando que se lo manden. Sólo su propio premio, y sólo
    // mientras no se haya entregado ni vencido.
    if (accion === "premio_salas" || accion === "premio_elegir_sala" || accion === "premio_apartar") {
      if (!customerId) return json({ ok: false, mensaje: "Completa tu registro en una sucursal." });
      const id = Number(body?.id);
      const { data: pr, error: ePr } = await admin.from("puntos_premios")
        .select("id, tipo, product_id, factor, cantidad, promocional_id, estado, vence_el, branch_id, reserva_branch, alternativas")
        .eq("id", id).eq("customer_id", customerId).maybeSingle();
      if (ePr) throw ePr;
      if (!pr) return json({ ok: false, mensaje: "Ese premio no es tuyo." }, 404);
      const hoy = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);
      if (pr.estado === "ENTREGADO") return json({ ok: false, mensaje: "Ese premio ya se entregó." });
      if (String(pr.vence_el) < hoy) return json({ ok: false, mensaje: "Ese premio ya venció." });

      // Apartar un REGALO en una sala que lo tiene, desde la app (2026-10-20,
      // pedido del usuario: «que desde la app se vea antes de ir»). La misma
      // función que usa la sala; aquí ya se comprobó que el premio es suyo.
      if (accion === "premio_apartar") {
        if (pr.tipo !== "promocional") return json({ ok: false, mensaje: "Un producto se retira en cualquier sucursal que lo tenga." });
        const { data: ap, error: eAp } = await admin.rpc("puntos_premio_apartar", { p_id: id, p_branch: Number(body?.branch_id) });
        if (eAp) return json({ ok: false, mensaje: eAp.message });
        return json({ ok: true, sala: sucursal(ap?.sala) });
      }

      if (accion === "premio_elegir_sala") {
        const branchId = Number(body?.branch_id);
        const { data: b, error: eB } = await farmaciaParaCliente(admin, branchId);
        if (eB) throw eB;
        if (!b) return json({ ok: false, mensaje: "Elige una sucursal." }, 400);
        // ENTREGANDO = la sala lo está entregando ahora mismo: no se mueve.
        const { data: cambio, error: eU } = await admin.from("puntos_premios").update({ branch_id: branchId })
          .eq("id", id).eq("customer_id", customerId).eq("estado", "POR_RETIRAR").select("id");
        if (eU) throw eU;
        if (!cambio?.length) return json({ ok: false, mensaje: "Ese premio se está entregando: ya no se puede cambiar la sucursal." });
        return json({ ok: true });
      }

      const { data: salas, error: eS } = await salasDeLaRed(admin);
      if (eS) throw eS;
      let hay = new Map<number, number>();
      if (pr.tipo === "producto" && Array.isArray(pr.alternativas) && pr.alternativas.length) {
        // «Según disponibilidad» (la paleta del cupón de regalo, 2026-11-30):
        // una sala lo tiene si tiene CUALQUIERA de las posibles.
        const porProducto = await unidadesPorSala(admin, pr.alternativas.map(Number));
        for (const salas of porProducto.values()) {
          for (const [b, n] of salas) hay.set(b, Math.max(hay.get(b) ?? 0, n));
        }
      } else if (pr.tipo === "producto") {
        hay = (await unidadesPorSala(admin, [Number(pr.product_id)])).get(Number(pr.product_id)) ?? new Map();
      } else {
        // Lo LIBRE de cada sala (lo que hay menos lo apartado para otros); la
        // unidad apartada para este cliente cuenta como suya.
        const { data: ex, error: eEx } = await admin.from("promocionales_existencias")
          .select("branch_id").eq("promocional_id", pr.promocional_id);
        if (eEx) throw eEx;
        const libres = await Promise.all((ex ?? []).map(async (x: any) => {
          const { data: n, error: eL } = await admin.rpc("promocional_libres",
            { p_promocional: pr.promocional_id, p_branch: Number(x.branch_id), p_salvo: id });
          if (eL) throw eL;
          return [Number(x.branch_id), Number(n) || 0] as [number, number];
        }));
        hay = new Map(libres);
      }
      const necesita = pr.tipo === "producto" ? Number(pr.cantidad) * Number(pr.factor || 1) : Number(pr.cantidad);
      const lista = ((salas ?? []) as any[]).filter(atiendeClientes).map((b) => ({
        branch_id: Number(b.id), sala: b.name, direccion: b.address ?? null,
        hay: (hay.get(Number(b.id)) ?? 0) >= necesita, elegida: Number(b.id) === Number(pr.branch_id),
        apartado: Number(b.id) === Number(pr.reserva_branch),
      }));
      return json({ ok: true, sucursales: conSucursal(lista) });
    }

    if (["familia_lista", "familia_agregar", "familia_quitar", "tratamiento_asignar", "avisame_ver", "avisame", "solicitar_mayorista", "mis_tratamientos", "tratamiento_cambiar", "tratamiento_dosis", "tratamiento_candidatos", "tratamiento_buscar", "tratamiento_agregar", "tratamiento_quitar", "mis_encuestas", "responder_encuesta", "mis_facturas", "factura_documento", "mis_reservas", "reservar", "cancelar_reserva", "prorrogar_reserva", "prorrogar_encargo", "pedir_prorroga", "pagar_reserva", "reservar_carrito", "encargar", "mis_encargos", "pagar_encargo", "cancelar_encargo", "receta_subir_url", "receta_confirmar", "quitar_receta"].includes(accion)) {
      if (!customerId) return json({ ok: false, mensaje: "Completa tu registro en una sucursal para reservar." });
    }
    // El chat y la foto de perfil (2026-10-12) cuelgan de la ficha.
    if (["chat_mensajes", "chat_enviar", "chat_leido", "chat_vaciar", "chat_subir_url", "chat_reaccionar", "chat_escribiendo", "chat_calificar", "chat_buscar", "chat_galeria", "chat_editar", "chat_borrar", "perfil", "perfil_subir_url", "perfil_confirmar", "perfil_quitar"].includes(accion)) {
      if (!customerId) return json({ ok: false, pendiente: true, mensaje: "Completa tu registro en una sucursal para usar esta opción." });
    }

    // ── Receta con foto (2026-10-12) ──────────────────────────────────────
    // Una reserva de un producto bajo receta nace «en_revision». La app pide
    // una URL de subida (`receta_subir_url`), sube la foto y la confirma
    // (`receta_confirmar`); ahí queda `receta_estado = 'pendiente'` y un
    // trigger le avisa a la sucursal, que decide en el portal
    // (`reserva_receta_decidir`). Si pide otra foto (`otra_foto`), se repite.
    // Un pedido del carrito lleva UNA receta para todos sus renglones: todo el
    // pedido espera la revisión, y la foto se anota en todos.
    const recetaDe = async (id: number) => {
      const { data, error } = await admin.from("app_reservas")
        .select("id, branch_id, estado, receta_estado, receta_fotos, pedido")
        .eq("id", id).eq("customer_id", customerId).maybeSingle();
      if (error) throw error;
      if (!data || data.estado !== "en_revision" || !(data.receta_estado == null || data.receta_estado === "otra_foto")) return null;
      return data;
    };
    // La ruta lleva la hora (auditoría 2026-11-04): con `upsert: false` una
    // ruta fija por intento dejaba sin salida al que reintenta tras una subida
    // que sí llegó pero cuya confirmación no. Al confirmar se acepta cualquier
    // ruta de ESTE intento (`/<n>-<hora>.jpg`) y se comprueba que exista.
    const prefijoDeReceta = (r: any) => `recetas/${Number(r.branch_id)}/${Number(r.id)}/${Number(r.receta_fotos ?? 0) + 1}`;
    const rutaDeReceta = (r: any) => `${prefijoDeReceta(r)}-${Date.now()}.jpg`;
    if (accion === "receta_subir_url") {
      const r = await recetaDe(Number(body?.reserva_id));
      if (!r) return json({ ok: false, mensaje: "Esta reserva ya no necesita una foto de la receta." });
      if (Number(r.receta_fotos ?? 0) >= 10) return json({ ok: false, mensaje: "Ya subiste muchas fotos para esta reserva. Pasa a la sucursal con tu receta." });
      if (!pasaElTope(topeSubidas, `receta:${customerId}`, TOPE_SUBIDAS_RECETA, 3600_000)) return json(MUCHAS_SUBIDAS);
      return json(await urlDeSubida(admin, rutaDeReceta(r)));
    }
    if (accion === "receta_confirmar") {
      const r = await recetaDe(Number(body?.reserva_id));
      if (!r) return json({ ok: false, mensaje: "Esta reserva ya no necesita una foto de la receta." });
      const ruta = String(body?.ruta ?? "");
      if (!ruta.startsWith(`${prefijoDeReceta(r)}-`) || !/^\d{13}\.jpg$/.test(ruta.slice(prefijoDeReceta(r).length + 1))) return json({ ok: false, mensaje: "La foto no corresponde a esta reserva. Vuelve a subirla." });
      if (!(await archivoExiste(admin, ruta))) return json({ ok: false, mensaje: "La foto no terminó de subirse. Intenta de nuevo." });
      const ahora = new Date().toISOString();
      let q = admin.from("app_reservas").update({
        receta_ruta: ruta, receta_estado: "pendiente", receta_subida_at: ahora, receta_fotos: Number(r.receta_fotos ?? 0) + 1,
        receta_motivo: null, updated_at: ahora,
      }).eq("customer_id", customerId).eq("estado", "en_revision").or("receta_estado.is.null,receta_estado.eq.otra_foto");
      q = r.pedido ? q.eq("pedido", r.pedido) : q.eq("id", r.id);
      const { data: hechas, error } = await q.select("id");
      if (error) throw error;
      return json(hechas?.length ? { ok: true, ruta } : { ok: false, mensaje: "Esta reserva ya no necesita una foto de la receta." });
    }
    // Quitar lo bajo receta y seguir con lo demás (2026-10-19, decisión 7):
    // mientras el pedido espera la receta (falta la foto, la sala pidió otra o
    // la está revisando), el cliente puede sacar los productos bajo receta; lo
    // demás pasa a «en preparación» y se paga o se retira como cualquier
    // pedido. Si todo el pedido era bajo receta, es cancelarlo.
    if (accion === "quitar_receta") {
      const { data, error } = await admin.rpc("app_reserva_quitar_receta", {
        p_customer_id: customerId, p_id: Number(body?.reserva_id),
      });
      if (error) throw error;
      return json(data ?? { ok: false, mensaje: "No se pudo quitar. Intenta de nuevo." });
    }

    // ── Foto de perfil (2026-10-12) ───────────────────────────────────────
    // Opcional y privada: la ve el equipo en el chat. El equipo puede quitarla
    // (`cliente_foto_quitar` marca `quitada_at`); entonces la app muestra el
    // avatar de siempre y deja subir otra. Si la quita el propio cliente, la
    // fila y el archivo se borran: es su dato.
    const fotoDePerfil = async (): Promise<{ url: string | null; quitada: boolean; ruta: string | null }> => {
      const { data, error } = await admin.from("app_cliente_fotos").select("ruta, quitada_at").eq("customer_id", customerId).maybeSingle();
      if (error) { console.error("no se pudo leer la foto de perfil:", error.message); return { url: null, quitada: false, ruta: null }; }
      if (!data) return { url: null, quitada: false, ruta: null };
      if (data.quitada_at) return { url: null, quitada: true, ruta: data.ruta };
      const firmadas = await firmarRutas(admin, BUCKET_ARCHIVOS, [data.ruta], 6 * 3600);
      return { url: firmadas.get(data.ruta) ?? null, quitada: false, ruta: data.ruta };
    };
    const borrarArchivo = async (ruta: string | null) => {
      if (!ruta) return;
      const { error } = await admin.storage.from(BUCKET_ARCHIVOS).remove([ruta]);
      if (error) console.error("no se pudo borrar el archivo:", error.message);
    };
    if (accion === "perfil") {
      const f = await fotoDePerfil();
      return json({ ok: true, foto_url: f.url, quitada: f.quitada });
    }
    if (accion === "perfil_subir_url") {
      if (!pasaElTope(topeSubidas, `perfil:${customerId}`, TOPE_SUBIDAS_PERFIL, 3600_000)) return json(MUCHAS_SUBIDAS);
      return json(await urlDeSubida(admin, `perfil/${customerId}/${Date.now()}.jpg`));
    }
    if (accion === "perfil_confirmar") {
      const ruta = String(body?.ruta ?? "");
      if (!new RegExp(`^perfil/${customerId}/\\d+\\.jpg$`).test(ruta)) return json({ ok: false, mensaje: "La foto no es válida. Vuelve a elegirla." });
      if (!(await archivoExiste(admin, ruta))) return json({ ok: false, mensaje: "La foto no terminó de subirse. Intenta de nuevo." });
      const anterior = await fotoDePerfil();
      const { error } = await admin.from("app_cliente_fotos").upsert({
        customer_id: customerId, ruta, subida_at: new Date().toISOString(), quitada_at: null, quitada_por: null,
      }, { onConflict: "customer_id" });
      if (error) throw error;
      if (anterior.ruta && anterior.ruta !== ruta) await borrarArchivo(anterior.ruta);
      const f = await fotoDePerfil();
      return json({ ok: true, foto_url: f.url });
    }
    if (accion === "perfil_quitar") {
      const anterior = await fotoDePerfil();
      const { error } = await admin.from("app_cliente_fotos").delete().eq("customer_id", customerId);
      if (error) throw error;
      await borrarArchivo(anterior.ruta);
      return json({ ok: true });
    }

    // ── Chat con la farmacia (2026-10-12) ─────────────────────────────────
    // Una conversación por ficha (`app_chat_conversaciones.customer_id` es
    // UNIQUE), creada con el primer mensaje. El equipo contesta desde el
    // portal (`chat_responder`), que además deja un aviso tipo `chat` para el
    // push (`avisos-clientes` lo manda; la bandeja no lo lista). La app
    // pregunta cada ~5 s con `desde_id` (sólo lo nuevo) mientras la pantalla
    // está a la vista, y con `antes_id` baja lo anterior, de a 30.
    const POR_PAGINA_CHAT = 30;
    const convDe = async () => {
      const { data, error } = await admin.from("app_chat_conversaciones")
        .select("id, canal, sin_leer_cliente, cliente_vacio_hasta_id, tomada_por, tomada_at, escribiendo_por, escribiendo_at, visto_equipo_at, ultimo_de, ultimo_mensaje_at, estado, resuelta_at, calificacion, calificada_at")
        .eq("customer_id", customerId).maybeSingle();
      if (error) throw error;
      return data;
    };
    // El estado para la app (2026-10-13): resuelta o abierta, y si puede
    // calificar la atención. Se califica UNA vez por cada vez que el equipo la
    // resuelve: si el cliente vuelve a escribir, el trigger la reabre, y al
    // resolverla de nuevo (`resuelta_at` posterior a `calificada_at`) se puede
    // calificar otra vez.
    //
    // Y no se pide calificar una conversación que el cliente VACIÓ (2026-10-29,
    // usuario: «borré el chat y me sigue preguntando cómo califico la
    // atención»): si no le queda ningún mensaje a la vista, no hay qué
    // calificar. Si el equipo le vuelve a escribir y la resuelve, sí.
    // deno-lint-ignore no-explicit-any
    const estadoConversacion = async (cv: any) => {
      if (!cv) return { estado: null, calificacion: null, puede_calificar: false };
      const resuelta = cv.estado === "resuelta";
      const vigente = !!cv.calificada_at && (!cv.resuelta_at || Date.parse(cv.calificada_at) >= Date.parse(cv.resuelta_at));
      let puede = resuelta && !vigente;
      if (puede && cv.cliente_vacio_hasta_id != null) {
        const { data: ult, error } = await admin.from("app_chat_mensajes").select("id")
          .eq("conversacion_id", cv.id).gt("id", cv.cliente_vacio_hasta_id).limit(1);
        if (error) throw error;
        puede = !!ult?.length;
      }
      return {
        estado: cv.estado,
        calificacion: vigente ? Number(cv.calificacion) || null : null,
        puede_calificar: puede,
      };
    };
    // Cada foto firmada viaja con su `foto_clave` (la ruta en Storage, que no
    // cambia): la app la usa como `cacheKey` de la imagen, así una firma nueva
    // no obliga a bajar otra vez la misma foto. Las firmas además se reusan
    // por instancia (`firmarChat`), y los pasos independientes —el equipo con
    // sus fotos, las fotos de los mensajes, reacciones y citas— van a la vez.
    // deno-lint-ignore no-explicit-any
    // Un documento (PDF) o una nota de voz en el adjunto (2026-10-20). Sólo
    // rutas del propio chat: del cliente (`chat/<id>/<n>.<ext>`) o del equipo
    // (`chat/<id>/equipo/<n>.<ext>`).
    // deno-lint-ignore no-explicit-any
    const archivoDe = (a: any): { tipo: "pdf" | "audio"; ruta: string; nombre: string | null; duracion: number | null } | null => {
      if (!a || typeof a !== "object" || (a.tipo !== "pdf" && a.tipo !== "audio")) return null;
      const ruta = String(a.ruta ?? "");
      if (!/^chat\/\d+\/(equipo\/)?\d+\.(pdf|m4a)$/.test(ruta)) return null;
      const d = Number(a.duracion);
      return { tipo: a.tipo, ruta, nombre: a.nombre ? String(a.nombre).slice(0, 120) : null, duracion: Number.isFinite(d) && d > 0 ? Math.round(d) : null };
    };
    // deno-lint-ignore no-explicit-any
    const armarMensajes = async (filas: any[]) => {
      const idsEq = [...new Set(filas.map((m) => m.employee_id).filter(Boolean))];
      const idsMsg = filas.map((m) => m.id);
      const idsCita = [...new Set(filas.map((m) => m.respuesta_a).filter(Boolean))];
      // El equipo y sus fotos (bucket privado, firmadas por bucket a la vez).
      const equipoConFotos = async () => {
        // deno-lint-ignore no-explicit-any
        const persona = new Map<any, { nombre: string; foto_url: string | null; foto_clave: string | null }>();
        if (!idsEq.length) return persona;
        const { data, error } = await admin.from("employees").select("id, first_names, last_names, name, nombre_corto, photo_url").limit(100).in("id", idsEq);
        if (error) console.error("chat: no se pudo leer el equipo:", error.message);
        // deno-lint-ignore no-explicit-any
        const equipo: any[] = data ?? [];
        const porBucket = new Map<string, string[]>();
        const rutaFoto = new Map<string, { bucket: string; ruta: string }>();
        for (const e of equipo) {
          const m = RUTA_STORAGE.exec(String(e.photo_url ?? ""));
          if (!m) continue;
          const ruta = decodeURIComponent(m[2]);
          rutaFoto.set(e.id, { bucket: m[1], ruta });
          porBucket.set(m[1], [...(porBucket.get(m[1]) ?? []), ruta]);
        }
        const firmadasEq = new Map<string, string>();
        const porCada = await Promise.all([...porBucket].map(async ([bucket, rutas]) => [bucket, await firmarChat(admin, bucket, rutas)] as const));
        for (const [bucket, mapa] of porCada) for (const [ruta, url] of mapa) firmadasEq.set(`${bucket}/${ruta}`, url);
        for (const e of equipo) {
          const f = rutaFoto.get(e.id);
          const url = f ? firmadasEq.get(`${f.bucket}/${f.ruta}`) ?? null : null;
          persona.set(e.id, { nombre: nombreCortoEmpleado(e), foto_url: url, foto_clave: url && f ? `${f.bucket}/${f.ruta}` : null });
        }
        return persona;
      };
      // Reacciones y citas (2026-10-12): cada mensaje trae sus reacciones
      // (emoji, de quién, y si es la mía) y, si responde a otro, un resumen
      // del citado.
      const [persona, fotos, { data: reacs, error: eR }, { data: citas, error: eCi }] = await Promise.all([
        equipoConFotos(),
        // Las fotos y, desde el 2026-10-20, los documentos y notas de voz.
        firmarChat(admin, BUCKET_ARCHIVOS, [...filas.map((m) => m.foto_ruta), ...filas.map((m) => archivoDe(m.adjunto)?.ruta)].filter(Boolean)),
        idsMsg.length ? admin.from("app_chat_reacciones").select("mensaje_id, autor, employee_id, emoji").limit(900).in("mensaje_id", idsMsg)
          : Promise.resolve({ data: [], error: null }),
        idsCita.length ? admin.from("app_chat_mensajes").select("id, autor, texto, foto_ruta, conversacion_id").limit(200).in("id", idsCita)
          : Promise.resolve({ data: [], error: null }),
      ]);
      // deno-lint-ignore no-explicit-any
      const adjunto = (a: any) => {
        if (!a || typeof a !== "object") return null;
        // La foto, sólo si es del bucket público de productos (2026-10-13).
        if (a.tipo === "producto" && a.id != null) {
          const foto = typeof a.foto === "string" && a.foto.startsWith(`${Deno.env.get("SUPABASE_URL")}/storage/v1/object/public/product-photos/`) ? a.foto : null;
          return { tipo: "producto", id: Number(a.id), nombre: String(a.nombre ?? ""), precio: a.precio == null ? null : Number(a.precio), foto };
        }
        if (a.tipo === "oferta" && a.id != null) return { tipo: "oferta", id: String(a.id), titulo: String(a.titulo ?? "") };
        // Documento o nota de voz (2026-10-20): la URL firmada, nunca la ruta.
        const ar = archivoDe(a);
        if (ar) {
          const url = fotos.get(ar.ruta) ?? null;
          return url ? { tipo: ar.tipo, url, clave: `${BUCKET_ARCHIVOS}/${ar.ruta}`, nombre: ar.nombre, duracion: ar.duracion } : null;
        }
        return null;
      };
      if (eR) console.error("chat: reacciones", eR.message);
      if (eCi) console.error("chat: citas", eCi.message);
      // deno-lint-ignore no-explicit-any
      const reacPor = new Map<number, any[]>();
      for (const r of reacs ?? []) {
        const k = Number(r.mensaje_id);
        reacPor.set(k, [...(reacPor.get(k) ?? []), { emoji: r.emoji, mia: r.autor === "cliente" }]);
      }
      // deno-lint-ignore no-explicit-any
      const citaPor = new Map<number, any>((citas ?? []).map((c: any) => [Number(c.id), {
        id: Number(c.id), autor: c.autor, texto: c.texto ? String(c.texto).slice(0, 140) : null, foto: !!c.foto_ruta,
      }]));
      return filas.map((m) => {
        // Borrado (2026-10-20): el contenido sigue en la fila para el equipo;
        // a la app sólo le llega que se borró.
        if (m.borrado_at) {
          return { id: Number(m.id), autor: m.autor, texto: null, created_at: m.created_at, foto_url: null, foto_clave: null, adjunto: null,
            equipo: m.autor === "equipo" ? persona.get(m.employee_id) ?? { nombre: "Farmacia Salud", foto_url: null, foto_clave: null } : null,
            reacciones: [], responde_a: null, borrado: true, editado: false };
        }
        const foto_url = m.foto_ruta ? fotos.get(m.foto_ruta) ?? null : null;
        return {
        editado: !!m.editado_at, borrado: false, automatica: !!m.automatica,
        id: Number(m.id), autor: m.autor, texto: m.texto ?? null, created_at: m.created_at,
        foto_url,
        foto_clave: foto_url ? `${BUCKET_ARCHIVOS}/${m.foto_ruta}` : null,
        adjunto: adjunto(m.adjunto),
        equipo: m.autor === "equipo" ? persona.get(m.employee_id) ?? { nombre: "Farmacia Salud", foto_url: null, foto_clave: null } : null,
        reacciones: reacPor.get(Number(m.id)) ?? [],
        responde_a: m.respuesta_a ? citaPor.get(Number(m.respuesta_a)) ?? null : null,
        };
      });
    };
    if (accion === "chat_mensajes") {
      // Sin `mi_foto` (2026-10-15): la app no la leía y firmarla en cada
      // sondeo de 5 s costaba una consulta y un viaje a Storage.
      const [cv, hor] = await Promise.all([convDe(), horarioFarmacia(admin)]);
      const base = { ok: true, fuera_de_horario: !hor.abierta, horario: { abierta: hor.abierta, texto: hor.texto, feriado: hor.feriado },
        conversacion: await estadoConversacion(cv) };
      if (!cv) return json({ ...base, mensajes: [], hay_mas: false, sin_leer: 0 });
      const desde = Number(body?.desde_id), antes = Number(body?.antes_id);
      const COLS_CHAT = "id, autor, employee_id, texto, foto_ruta, adjunto, respuesta_a, created_at, editado_at, borrado_at, automatica";
      // Por DÍAS (2026-10-14, «que salgan los de los últimos 3 días; si no,
      // "Cargar más" de semana en semana»): la app nueva manda `desde_fecha`
      // (primera carga) o `antes_de` (+ `antes_id`, la página anterior). Una
      // app vieja no manda ninguno y sigue por páginas de 30 ids.
      const fechaDe = (v: unknown) => {
        const ms = typeof v === "string" ? Date.parse(v) : NaN;
        return Number.isFinite(ms) && ms > Date.parse("2020-01-01") && ms < Date.now() + 86400_000 ? ms : null;
      };
      const desdeFecha = fechaDe(body?.desde_fecha);
      const antesDe = fechaDe(body?.antes_de);
      // deno-lint-ignore no-explicit-any
      let filas: any[] = [];
      let hayMas = false;
      if (!(Number.isSafeInteger(desde) && desde > 0) && (desdeFecha != null || antesDe != null)) {
        const TOPE_PRIMERA = 300;   // red de seguridad de la primera carga
        const MINIMO = 15;          // una conversación tranquila no abre vacía
        const POR_SEMANA = 50;      // tope de cada «Cargar anteriores»
        const SEMANA_MS = 7 * 86400_000;
        if (antesDe != null) {
          // La semana anterior a lo más viejo que la app tiene. Si esa semana
          // está vacía, la ventana salta a la semana del mensaje más nuevo de
          // los que quedan (sin pedir semanas vacías una por una).
          let q = admin.from("app_chat_mensajes").select(COLS_CHAT).limit(POR_SEMANA + 1).eq("conversacion_id", cv.id).gt("id", cv.cliente_vacio_hasta_id ?? 0);
          q = Number.isSafeInteger(antes) && antes > 0 ? q.lt("id", antes) : q.lt("created_at", new Date(antesDe).toISOString());
          const { data, error } = await q.order("id", { ascending: false });
          if (error) throw error;
          const viejos = data ?? [];
          if (viejos.length) {
            const masNuevo = Date.parse(viejos[0].created_at);
            const piso = masNuevo >= antesDe - SEMANA_MS ? antesDe - SEMANA_MS : masNuevo - SEMANA_MS;
            // deno-lint-ignore no-explicit-any
            const enVentana = viejos.filter((m: any) => Date.parse(m.created_at) >= piso).slice(0, POR_SEMANA);
            hayMas = enVentana.length < viejos.length;
            filas = enVentana.reverse();
          }
        } else {
          // Primera carga: los últimos 3 días (la fecha la manda la app), con
          // un mínimo de 15 y siempre desde el primer mensaje sin leer, para
          // que la franja «N mensajes nuevos» tenga dónde ir.
          const { data: rec, error: eRec } = await admin.from("app_chat_mensajes").select(COLS_CHAT).limit(TOPE_PRIMERA)
            .eq("conversacion_id", cv.id).gt("id", cv.cliente_vacio_hasta_id ?? 0).gte("created_at", new Date(desdeFecha!).toISOString()).order("id", { ascending: false });
          if (eRec) throw eRec;
          let lista = rec ?? [];
          if (lista.length < MINIMO) {
            const { data: ult, error: eUlt } = await admin.from("app_chat_mensajes").select(COLS_CHAT).limit(MINIMO)
              .eq("conversacion_id", cv.id).gt("id", cv.cliente_vacio_hasta_id ?? 0).order("id", { ascending: false });
            if (eUlt) throw eUlt;
            lista = ult ?? [];
          }
          const sinLeer = Math.min(TOPE_PRIMERA, Number(cv.sin_leer_cliente ?? 0));
          if (sinLeer > 0 && lista.length < TOPE_PRIMERA) {
            const { data: noLeidos, error: eNl } = await admin.from("app_chat_mensajes").select("id").limit(sinLeer)
              .eq("conversacion_id", cv.id).gt("id", cv.cliente_vacio_hasta_id ?? 0).eq("autor", "equipo").order("id", { ascending: false });
            if (eNl) throw eNl;
            const primero = (noLeidos ?? []).at(-1)?.id;
            const masViejo = lista.at(-1)?.id;
            if (primero != null && masViejo != null && primero < masViejo) {
              const { data: hasta, error: eH } = await admin.from("app_chat_mensajes").select(COLS_CHAT).limit(TOPE_PRIMERA)
                .eq("conversacion_id", cv.id).gt("id", cv.cliente_vacio_hasta_id ?? 0).gte("id", primero).order("id", { ascending: false });
              if (eH) throw eH;
              lista = hasta ?? lista;
            }
          }
          const masViejo = lista.at(-1)?.id;
          if (masViejo != null) {
            const { data: antesUno, error: eA } = await admin.from("app_chat_mensajes").select("id").limit(1)
              .eq("conversacion_id", cv.id).gt("id", cv.cliente_vacio_hasta_id ?? 0).lt("id", masViejo);
            if (eA) throw eA;
            hayMas = (antesUno ?? []).length > 0;
          }
          filas = [...lista].reverse();
        }
      } else if (Number.isSafeInteger(desde) && desde > 0) {
        // Lo nuevo desde el último que la app ya tiene (en orden).
        const { data, error } = await admin.from("app_chat_mensajes").select(COLS_CHAT).limit(100)
          .eq("conversacion_id", cv.id).gt("id", cv.cliente_vacio_hasta_id ?? 0).gt("id", desde).order("id", { ascending: true });
        if (error) throw error;
        filas = data ?? [];
      } else {
        let q = admin.from("app_chat_mensajes").select(COLS_CHAT).limit(POR_PAGINA_CHAT + 1)
          .eq("conversacion_id", cv.id).gt("id", cv.cliente_vacio_hasta_id ?? 0);
        if (Number.isSafeInteger(antes) && antes > 0) q = q.lt("id", antes);
        const { data, error } = await q.order("id", { ascending: false });
        if (error) throw error;
        hayMas = (data ?? []).length > POR_PAGINA_CHAT;
        filas = (data ?? []).slice(0, POR_PAGINA_CHAT).reverse();
      }
      // En vivo (2026-10-12): quién atiende, si está escribiendo y si ya vio lo
      // último del cliente. «Escribiendo» dura 6 s sin renovarse; atender, 10 min.
      const ahoraMs = Date.now();
      const escribe = cv.escribiendo_por && cv.escribiendo_at && ahoraMs - Date.parse(cv.escribiendo_at) < 6_000 ? cv.escribiendo_por : null;
      const atiende = cv.tomada_por && cv.tomada_at && ahoraMs - Date.parse(cv.tomada_at) < 10 * 60_000 ? cv.tomada_por : null;
      const ids = [...new Set([escribe, atiende].filter(Boolean))];
      // deno-lint-ignore no-explicit-any
      const quien = new Map<string, any>();
      if (ids.length) {
        const { data: eqs, error: eE } = await admin.from("employees").select("id, first_names, last_names, name, nombre_corto").limit(5).in("id", ids);
        if (eE) console.error("chat_mensajes: equipo", eE.message);
        for (const e of eqs ?? []) quien.set(e.id, nombreCortoEmpleado(e));
      }
      const vivo = {
        escribiendo: escribe ? quien.get(escribe) ?? "Farmacia Salud" : null,
        atiende: atiende ? quien.get(atiende) ?? null : null,
        visto: cv.ultimo_de === "cliente" && !!cv.visto_equipo_at && Date.parse(cv.visto_equipo_at) >= Date.parse(cv.ultimo_mensaje_at),
      };
      // Lo que CAMBIÓ desde la última vez (2026-10-20): editados, borrados.
      // La app manda `cambios_desde` (la `hora` que le dimos la vez anterior).
      const horaServidor = new Date().toISOString();
      const cambiosDesde = fechaDe(body?.cambios_desde);
      // deno-lint-ignore no-explicit-any
      let cambiados: any[] = [];
      if (cambiosDesde != null) {
        const { data: ch, error: eCh } = await admin.from("app_chat_mensajes").select(COLS_CHAT).limit(50)
          .eq("conversacion_id", cv.id).gt("id", cv.cliente_vacio_hasta_id ?? 0).gt("cambiado_at", new Date(cambiosDesde - 2000).toISOString());
        if (eCh) throw eCh;
        cambiados = ch ?? [];
      }
      const [mensajes, cambios] = await Promise.all([armarMensajes(filas), cambiados.length ? armarMensajes(cambiados) : Promise.resolve([])]);
      return json({ ...base, mensajes, cambios, hora: horaServidor, canal: cv.canal ?? null, hay_mas: hayMas, sin_leer: Number(cv.sin_leer_cliente ?? 0), vivo });
    }
    // Reaccionar a un mensaje de su conversación (`emoji` null = quitar).
    // Buscar en el chat y su galería (2026-10-20, «que sea como las apps de
    // mensajería»): en TODO el hilo, no sólo en lo que la app tiene cargado.
    // Con los mismos globos que `chat_mensajes` (fotos firmadas, equipo).
    const COLS_BUSCAR = "id, autor, employee_id, texto, foto_ruta, adjunto, respuesta_a, created_at, editado_at, borrado_at, automatica";
    if (accion === "chat_buscar") {
      const cv = await convDe();
      const q = String(body?.q ?? "").trim().slice(0, 60);
      if (!cv || q.length < 2) return json({ ok: true, mensajes: [] });
      const patron = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
      const { data, error } = await admin.from("app_chat_mensajes").select(COLS_BUSCAR)
        .eq("conversacion_id", cv.id).gt("id", cv.cliente_vacio_hasta_id ?? 0).neq("autor", "sistema").is("borrado_at", null).ilike("texto", patron)
        .order("id", { ascending: false }).limit(40);
      if (error) throw error;
      return json({ ok: true, mensajes: await armarMensajes(data ?? []) });
    }
    if (accion === "chat_galeria") {
      const cv = await convDe();
      if (!cv) return json({ ok: true, fotos: [], productos: [] });
      const [{ data: f, error: eF }, { data: p, error: eP }] = await Promise.all([
        admin.from("app_chat_mensajes").select(COLS_BUSCAR).eq("conversacion_id", cv.id).gt("id", cv.cliente_vacio_hasta_id ?? 0).not("foto_ruta", "is", null)
          .order("id", { ascending: false }).limit(60),
        admin.from("app_chat_mensajes").select(COLS_BUSCAR).eq("conversacion_id", cv.id).gt("id", cv.cliente_vacio_hasta_id ?? 0).not("adjunto", "is", null)
          .order("id", { ascending: false }).limit(40),
      ]);
      if (eF) throw eF;
      if (eP) throw eP;
      const [fotos, productos] = await Promise.all([armarMensajes(f ?? []), armarMensajes(p ?? [])]);
      // deno-lint-ignore no-explicit-any
      return json({ ok: true, fotos: fotos.filter((m: any) => m.foto_url), productos: productos.filter((m: any) => m.adjunto) });
    }

    // Editar y borrar lo PROPIO (2026-10-20), como WhatsApp: editar el texto
    // hasta 15 minutos después de mandarlo; borrarlo, hasta 1 hora. El
    // contenido borrado se queda en la fila (el equipo y la bitácora lo ven).
    if (accion === "chat_editar" || accion === "chat_borrar") {
      const cv = await convDe();
      const id = Number(body?.id);
      if (!cv || !Number.isSafeInteger(id) || id <= 0) return json({ ok: false, mensaje: "No encontramos ese mensaje." });
      const { data: m, error: eM } = await admin.from("app_chat_mensajes").select("id, autor, texto, created_at, borrado_at")
        .eq("id", id).eq("conversacion_id", cv.id).maybeSingle();
      if (eM) throw eM;
      if (!m || m.autor !== "cliente" || m.borrado_at) return json({ ok: false, mensaje: "No encontramos ese mensaje." });
      const edad = Date.now() - Date.parse(m.created_at);
      const ahora = new Date().toISOString();
      if (accion === "chat_editar") {
        const nuevo = String(body?.texto ?? "").trim();
        if (!m.texto) return json({ ok: false, mensaje: "Sólo se puede editar un mensaje de texto." });
        if (edad > 15 * 60_000) return json({ ok: false, mensaje: "Sólo se puede editar en los primeros 15 minutos." });
        if (!nuevo || nuevo.length > 2000) return json({ ok: false, mensaje: "Escribe el mensaje (máximo 2,000 letras)." });
        if (nuevo === m.texto) return json({ ok: true, sin_cambios: true });
        const { data: e, error } = await admin.from("app_chat_mensajes").update({ texto: nuevo, editado_at: ahora, cambiado_at: ahora })
          .eq("id", id).select(COLS_BUSCAR).single();
        if (error) throw error;
        return json({ ok: true, mensaje: (await armarMensajes([e]))[0] });
      }
      if (edad > 3600_000) return json({ ok: false, mensaje: "Sólo se puede eliminar en la primera hora." });
      const { data: b, error } = await admin.from("app_chat_mensajes").update({ borrado_at: ahora, cambiado_at: ahora })
        .eq("id", id).select(COLS_BUSCAR).single();
      if (error) throw error;
      return json({ ok: true, mensaje: (await armarMensajes([b]))[0] });
    }

    if (accion === "chat_reaccionar") {
      const mid = Number(body?.mensaje_id);
      const emoji = body?.emoji == null ? null : String(body.emoji);
      if (!Number.isSafeInteger(mid) || mid <= 0) return json({ ok: false, mensaje: "Mensaje no válido." });
      if (emoji && !["👍", "❤️", "😂", "😮", "🙏", "✅"].includes(emoji)) return json({ ok: false, mensaje: "Reacción no válida." });
      const cv = await convDe();
      if (!cv) return json({ ok: false, mensaje: "Mensaje no válido." });
      const { data: msg, error: eM } = await admin.from("app_chat_mensajes").select("id").eq("id", mid).eq("conversacion_id", cv.id).maybeSingle();
      if (eM) throw eM;
      if (!msg) return json({ ok: false, mensaje: "Mensaje no válido." });
      const { error: eD } = await admin.from("app_chat_reacciones").delete().eq("mensaje_id", mid).eq("autor", "cliente");
      if (eD) throw eD;
      if (emoji) {
        const { error: eI } = await admin.from("app_chat_reacciones").insert({ mensaje_id: mid, autor: "cliente", emoji });
        if (eI) throw eI;
      }
      return json({ ok: true });
    }
    // El cliente está escribiendo: el portal lo muestra en vivo (dura 6 s).
    if (accion === "chat_escribiendo") {
      const { error } = await admin.from("app_chat_conversaciones").update({ cliente_escribiendo_at: new Date().toISOString() })
        .eq("customer_id", customerId);
      if (error) throw error;
      return json({ ok: true });
    }
    // La foto (jpg) y, desde el 2026-10-20, el documento (pdf) y la nota de voz (m4a).
    if (accion === "chat_subir_url") {
      const ext = body?.tipo === "pdf" ? "pdf" : body?.tipo === "audio" ? "m4a" : "jpg";
      if (!pasaElTope(topeSubidas, `chat:${customerId}`, TOPE_SUBIDAS_CHAT, 3600_000)) return json(MUCHAS_SUBIDAS);
      return json(await urlDeSubida(admin, `chat/${customerId}/${Date.now()}.${ext}`));
    }
    // ── Respuestas automáticas (2026-10-20) ─────────────────────────────────
    // `_shared/autoRespuesta.ts` reconoce la pregunta; acá se contesta con los
    // datos REALES: horario de hoy, teléfonos y direcciones de las sucursales,
    // precio y existencias del catálogo. Si no hay certeza (ningún producto
    // encontrado), no se contesta: queda para el equipo. Son mensajes del
    // `sistema` con `automatica = true`.
    const hora12 = (h: string | null) => {
      const m = String(h ?? "").match(/(\d{1,2}):(\d{2})/);
      if (!m) return null;
      const hh = Number(m[1]);
      return `${hh % 12 || 12}:${m[2]} ${hh < 12 ? "a. m." : "p. m."}`;
    };
    const respuestasAutomaticas = async (convId: number, texto: string, abierta: boolean) => {
      const intento = reconocer(texto);
      if (!intento) return [];
      // La MISMA pregunta repetida en 2 min no se vuelve a contestar (el
      // mensaje recién guardado es uno; otro igual antes, es repetición).
      const { data: iguales, error: eRe } = await admin.from("app_chat_mensajes").select("id").eq("conversacion_id", convId)
        .eq("autor", "cliente").eq("texto", texto).gte("created_at", new Date(Date.now() - 2 * 60_000).toISOString()).limit(2);
      if (eRe) throw eRe;
      if ((iguales?.length ?? 0) > 1) return [];
      const cierre = abierta ? "Si necesitas algo más, escríbenos y te atiende una persona del equipo."
        : "Si necesitas algo más, te responde una persona del equipo cuando abramos.";
      // deno-lint-ignore no-explicit-any
      const filas: any[] = [];
      if (intento.tipo === "producto") {
        const [{ data: cat, error: eCat }, { data: salas, error: eSa }] = await Promise.all([
          admin.rpc("app_catalogo", { p_q: intento.consulta, p_desde: 0, p_limite: 3 }),
          salasDeLaRed(admin),
        ]);
        if (eCat) throw eCat;
        if (eSa) throw eSa;
        // deno-lint-ignore no-explicit-any
        const prods: any[] = (cat as any)?.productos ?? [];
        if (!prods.length) return [];
        const stock = await unidadesPorSala(admin, prods.map((p) => Number(p.id)));
        const nombreSala = new Map((salas ?? []).filter(atiendeClientes).map((b: any) => [Number(b.id), sucursal(b.name)]));
        filas.push({ texto: prods.length === 1 ? "Esto encontré:" : `Encontré ${prods.length} opciones:` });
        for (const p of prods) {
          const precio = Number(p.precio), vip = p.precio_vip != null ? Number(p.precio_vip) : null;
          const donde = [...(stock.get(Number(p.id)) ?? new Map()).entries()].filter(([b, u]) => u > 0 && nombreSala.has(b)).map(([b]) => nombreSala.get(b));
          const partes = [
            vip != null && vip < precio ? `$${precio.toFixed(2)} · $${vip.toFixed(2)} con tu tarjeta` : `$${precio.toFixed(2)}`,
            donde.length ? `Hay hoy en ${donde.join(", ")}.` : "Hoy no hay en ninguna sucursal: pregúntanos por un encargo.",
            p.bajo_receta ? "Necesita receta." : null,
          ].filter(Boolean);
          filas.push({ texto: partes.join(". ").replace(/\.\./g, "."),
            adjunto: { tipo: "producto", id: Number(p.id), nombre: String(p.nombre ?? ""), precio: vip ?? precio, foto: p.foto ?? null } });
        }
        filas[filas.length - 1].texto += `\n\n${cierre}`;
      } else {
        const [{ data: bs, error: eB }, { data: horarios, error: eH }] = await Promise.all([
          farmaciasParaClientes(admin),
          intento.tipo === "horario"
            ? admin.rpc("horario_de_farmacias", { p_desde: new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10), p_dias: 1 })
            : { data: [], error: null },
        ]);
        if (eB || eH) throw eB ?? eH;
        // deno-lint-ignore no-explicit-any
        const lineas = (bs ?? []).map((b: any) => {
          const nombre = sucursal(b.name);
          if (intento.tipo === "horario") {
            // deno-lint-ignore no-explicit-any
            const h = (horarios ?? []).find((x: any) => Number(x.branch_id) === Number(b.id));
            return h?.abre && h?.cierra ? `• ${nombre}: ${hora12(h.abre)} a ${hora12(h.cierra)}` : `• ${nombre}: cerrada hoy`;
          }
          if (intento.tipo === "telefono") {
            const tel = [b.phone, b.cell ? `cel. ${b.cell}` : null].filter(Boolean).join(" · ");
            return tel ? `• ${nombre}: ${tel}` : null;
          }
          return b.address ? `• ${nombre}: ${b.address}` : null;
        }).filter(Boolean);
        if (!lineas.length) return [];
        const titulo = intento.tipo === "horario" ? "Hoy atendemos así:" : intento.tipo === "telefono" ? "Nuestros teléfonos:" : "Nuestras sucursales:";
        const extra = intento.tipo === "direccion" ? "\n\nEn «Sucursales» de la app ves el mapa y cómo llegar." : "";
        filas.push({ texto: `${titulo}\n${lineas.join("\n")}${extra}\n\n${cierre}` });
      }
      const { data: ins, error: eIns } = await admin.from("app_chat_mensajes")
        .insert(filas.map((f) => ({ conversacion_id: convId, autor: "sistema", automatica: true, texto: f.texto, adjunto: f.adjunto ?? null })))
        .select("id, autor, employee_id, texto, foto_ruta, adjunto, respuesta_a, created_at, editado_at, borrado_at, automatica");
      if (eIns) throw eIns;
      // deno-lint-ignore no-explicit-any
      return [...(ins ?? [])].sort((a: any, b: any) => Number(a.id) - Number(b.id));
    };

    if (accion === "chat_enviar") {
      const crudo = String(body?.texto ?? "").trim();
      if (crudo.length > 2000) return json({ ok: false, mensaje: "El mensaje es muy largo (máximo 2,000 letras)." });
      let texto = crudo || null;
      const fotoRuta = body?.foto_ruta ? String(body.foto_ruta) : null;
      // Consultar un producto (2026-10-13): la app manda SÓLO el id; nombre,
      // precio y foto los arma el servidor desde el catálogo (la misma
      // función que la ficha del producto, que ya descarta lo inactivo y lo
      // oculto). Nunca se confía en lo que diga el teléfono.
      let adjuntoProducto: Record<string, unknown> | null = null;
      if (body?.producto_id != null) {
        const pid = Number(body.producto_id);
        if (!Number.isSafeInteger(pid) || pid <= 0) return json({ ok: false, mensaje: "Producto no válido." });
        const { data: prod, error: eProd } = await admin.rpc("app_catalogo_producto", { p_id: pid });
        if (eProd) throw eProd;
        if (!prod) return json({ ok: false, mensaje: "Este producto ya no está en el catálogo." });
        // deno-lint-ignore no-explicit-any
        const d: any = prod;
        const precios = (d.presentaciones ?? []).map((x: any) => Number(x?.precio)).filter((n: number) => Number.isFinite(n) && n > 0);
        adjuntoProducto = {
          tipo: "producto", id: Number(d.id), nombre: String(d.nombre ?? ""),
          precio: precios.length ? Math.min(...precios) : null,
          foto: typeof d.foto === "string" && d.foto ? d.foto : null,
        };
        // Sin texto, la pregunta por defecto: así el equipo ve en su lista
        // de qué se trata (el trigger resume `texto`, no el adjunto).
        if (!texto) texto = "Quiero consultar por este producto.";
      }
      // Un documento o una nota de voz (2026-10-20): la ruta subida, del propio cliente.
      let adjuntoArchivo: Record<string, unknown> | null = null;
      if (body?.archivo_ruta) {
        const ar = archivoDe({ tipo: body?.archivo_tipo, ruta: body.archivo_ruta, nombre: body?.archivo_nombre, duracion: body?.duracion });
        if (!ar || !ar.ruta.startsWith(`chat/${customerId}/`) || ar.ruta.includes("/equipo/")) return json({ ok: false, mensaje: "El archivo no es válido. Vuelve a elegirlo." });
        if (!(await archivoExiste(admin, ar.ruta))) return json({ ok: false, mensaje: "El archivo no terminó de subirse. Intenta de nuevo." });
        adjuntoArchivo = { tipo: ar.tipo, ruta: ar.ruta, nombre: ar.nombre, duracion: ar.duracion };
      }
      if (!texto && !fotoRuta && !adjuntoArchivo) return json({ ok: false, mensaje: "Escribe un mensaje." });
      if (fotoRuta && !new RegExp(`^chat/${customerId}/\\d+\\.jpg$`).test(fotoRuta)) return json({ ok: false, mensaje: "La foto no es válida. Vuelve a elegirla." });
      if (fotoRuta && !(await archivoExiste(admin, fotoRuta))) return json({ ok: false, mensaje: "La foto no terminó de subirse. Intenta de nuevo." });
      // deno-lint-ignore no-explicit-any
      let cv: Record<string, any> | null = await convDe();
      if (!cv) {
        const { data, error } = await admin.from("app_chat_conversaciones").insert({ customer_id: customerId }).select("id, sin_leer_cliente").single();
        // Dos mensajes a la vez: el segundo choca con la UNIQUE y lee la que ganó.
        if (error && error.code !== "23505") throw error;
        cv = data ?? await convDe();
        if (!cv) throw new Error("no se pudo abrir la conversación");
      }
      // Responder citando: sólo un mensaje de SU conversación.
      let respuestaA: number | null = null;
      const pedidaCita = Number(body?.respuesta_a);
      if (Number.isSafeInteger(pedidaCita) && pedidaCita > 0) {
        const { data: cita, error: eCt } = await admin.from("app_chat_mensajes").select("id")
          .eq("id", pedidaCita).eq("conversacion_id", cv.id).maybeSingle();
        if (eCt) throw eCt;
        respuestaA = cita ? Number(cita.id) : null;
      }
      // Freno: 30 mensajes en 10 minutos por cliente.
      const { count, error: eC } = await admin.from("app_chat_mensajes").select("id", { count: "exact", head: true })
        .eq("conversacion_id", cv.id).eq("autor", "cliente").gte("created_at", new Date(Date.now() - 10 * 60_000).toISOString());
      if (eC) throw eC;
      if ((count ?? 0) >= 30) return json({ ok: false, motivo: "muchos_mensajes", mensaje: "Enviaste muchos mensajes seguidos. Espera unos minutos." }, 429);
      const { data: m, error } = await admin.from("app_chat_mensajes")
        .insert({ conversacion_id: cv.id, autor: "cliente", texto, foto_ruta: fotoRuta, respuesta_a: respuestaA, adjunto: adjuntoProducto ?? adjuntoArchivo })
        .select("id, autor, employee_id, texto, foto_ruta, adjunto, respuesta_a, created_at, editado_at, borrado_at, automatica").single();
      if (error) throw error;
      // Respuesta automática (2026-10-12): el cliente siempre sabe que lo
      // recibimos y cuándo le contestan. Una por turno: no se repite si ya hubo
      // una en las últimas 10 horas.
      const hor = await horarioFarmacia(admin);
      const abierto = hor.abierta;
      let auto: any = null;
      // La respuesta automática (si la pregunta se puede contestar sola y está
      // encendida en el portal) va en lugar del acuse genérico.
      const { data: ajAuto, error: eAjA } = await admin.from("app_chat_ajustes").select("respuestas_automaticas").eq("id", true).maybeSingle();
      if (eAjA) console.error("chat_enviar: ajustes automáticas", eAjA.message);
      // deno-lint-ignore no-explicit-any
      let automaticas: any[] = [];
      if (texto && !fotoRuta && !adjuntoProducto && !adjuntoArchivo && ajAuto?.respuestas_automaticas !== false) {
        automaticas = await respuestasAutomaticas(cv.id, texto, abierto).catch((e) => { console.error("chat_enviar: respuesta automática", (e as Error)?.message); return []; });
      }
      const { data: previa, error: eP } = await admin.from("app_chat_mensajes").select("id")
        .eq("conversacion_id", cv.id).eq("autor", "sistema").gte("created_at", new Date(Date.now() - 10 * 3600_000).toISOString()).limit(1);
      if (eP) console.error("chat_enviar: respuesta automática", eP.message);
      if (!eP && !previa?.length && !automaticas.length) {
        // Los textos los edita el equipo en el portal (`app_chat_ajustes`),
        // con {abre} y {cierra} reemplazados por el horario real.
        const { data: aj, error: eAj } = await admin.from("app_chat_ajustes").select("mensaje_abierto, mensaje_cerrado").eq("id", true).maybeSingle();
        if (eAj) console.error("chat_enviar: ajustes", eAj.message);
        const plantilla = (abierto ? aj?.mensaje_abierto : aj?.mensaje_cerrado)
          ?? (abierto ? "¡Gracias por escribirnos! Recibimos tu mensaje y en un momento te atiende alguien de nuestro equipo."
            : "¡Gracias por escribirnos! En este momento estamos fuera de horario. Te responderemos a la brevedad cuando abramos, {abre}.");
        const texto = String(plantilla).replaceAll("{abre}", hor.abre ?? "en nuestro próximo horario")
          .replaceAll("{cierra}", hor.cierra ?? "");
        const { data: a, error: eA } = await admin.from("app_chat_mensajes").insert({
          conversacion_id: cv.id, autor: "sistema", texto,
        }).select("id, autor, employee_id, texto, foto_ruta, adjunto, respuesta_a, created_at, editado_at, borrado_at, automatica").single();
        if (eA) console.error("chat_enviar: respuesta automática", eA.message);
        else auto = a;
      }
      const armados = await armarMensajes([m, ...(auto ? [auto] : []), ...automaticas]);
      // Escribir reabre la conversación (trigger `app_chat_mensaje_nuevo`).
      // `automaticas` (2026-10-20): las respuestas automáticas, en orden; una
      // app vieja lee sólo `automatico` (el primero) y el resto le llega con el sondeo.
      return json({ ok: true, mensaje: armados[0], automatico: armados[1] ?? null, automaticas: armados.slice(1), fuera_de_horario: !abierto,
        conversacion: { estado: "abierta", calificacion: null, puede_calificar: false }, horario: { abierta: hor.abierta, texto: hor.texto, feriado: hor.feriado } });
    }
    // Calificar la atención (2026-10-13): sólo con la conversación resuelta
    // y sin calificar desde que se resolvió. El cliente sale de la sesión.
    if (accion === "chat_calificar") {
      const nota = Number(body?.calificacion);
      if (!Number.isInteger(nota) || nota < 1 || nota > 5) return json({ ok: false, mensaje: "Elige de 1 a 5 estrellas." });
      const comentario = String(body?.comentario ?? "").trim().slice(0, 500) || null;
      const cv = await convDe();
      if (!cv || !(await estadoConversacion(cv)).puede_calificar) return json({ ok: false, mensaje: "Esta conversación ya no se puede calificar." });
      const { data: hecha, error } = await admin.from("app_chat_conversaciones")
        .update({ calificacion: nota, calificacion_comentario: comentario, calificada_at: new Date().toISOString() })
        .eq("id", cv.id).eq("customer_id", customerId).eq("estado", "resuelta").select("id").limit(1);
      if (error) throw error;
      if (!hecha?.length) return json({ ok: false, mensaje: "Esta conversación ya no se puede calificar." });
      return json({ ok: true, conversacion: { estado: "resuelta", calificacion: nota, puede_calificar: false } });
    }
    // Vaciar el chat SÓLO para el cliente (PENDIENTES 29, 2026-10-29): se
    // guarda hasta qué mensaje vació y las lecturas de arriba (`chat_mensajes`,
    // `chat_buscar`, `chat_galeria`) le muestran sólo lo posterior. No borra
    // nada: la farmacia sigue viendo la conversación entera.
    if (accion === "chat_vaciar") {
      const cv = await convDe();
      if (!cv) return json({ ok: true });
      const { data: ult, error: eU } = await admin.from("app_chat_mensajes").select("id")
        .eq("conversacion_id", cv.id).order("id", { ascending: false }).limit(1);
      if (eU) throw eU;
      const hasta = ult?.[0]?.id;
      if (hasta == null) return json({ ok: true });
      const { error: eV } = await admin.from("app_chat_conversaciones")
        .update({ cliente_vacio_hasta_id: hasta, sin_leer_cliente: 0 }).eq("id", cv.id);
      if (eV) throw eV;
      return json({ ok: true });
    }
    if (accion === "chat_leido") {
      const ahora = new Date().toISOString();
      const [{ error }, { error: eA }] = await Promise.all([
        admin.from("app_chat_conversaciones").update({ sin_leer_cliente: 0 }).eq("customer_id", customerId).gt("sin_leer_cliente", 0),
        admin.from("app_cliente_avisos").update({ leido_at: ahora }).eq("customer_id", customerId).eq("tipo", "chat").is("leido_at", null),
      ]);
      if (error) throw error;
      if (eA) console.error("chat_leido: avisos", eA.message);
      return json({ ok: true });
    }

    // Mis reservas — paginada y con filtro (2026-10-09). Antes: las últimas 30
    // de los últimos 45 días, sin forma de ver más atrás.
    //
    // `estado`: «todas» (por defecto), «abiertas» (pendiente/lista),
    // «retiradas» o «cerradas» (vencidas y canceladas). El filtro va en el
    // servidor para que la paginación sea la de lo filtrado.
    //
    // Las ABIERTAS nunca se paginan: son pocas (3 activas como mucho, más los
    // renglones de los pedidos del carrito) y tienen que llegar JUNTAS — la
    // pantalla las agrupa arriba («Listas para retirar» / «En preparación») y
    // el total de un pedido suma todos sus renglones abiertos. En «todas» van
    // completas en la primera página y el cursor recorre sólo las terminadas.
    //
    // Cursor `antes` = {created_at, id} de la última fila mostrada, de a 20
    // (como `mis_facturas`): una reserva nueva mientras se baja no repite ni
    // salta ninguna.
    // El saldo a favor del cliente (2026-10-19, decisión 6): lo que pagó y no
    // se le entregó —la sala canceló, venció, o el pago llegó tarde— y el
    // anticipo de una reserva de sala vencida. Vale en cualquier sucursal hasta
    // su fecha; se usa mostrando el código en caja. Sólo lo vigente: ni usado,
    // ni devuelto en dinero, ni vencido.
    // La última solicitud de prórroga de cada reserva o encargo (2026-10-30,
    // reglamento v2, cláusula 6.4): la app muestra si está pedida, autorizada
    // o negada. Una lectura por lista, no por fila.
    // deno-lint-ignore no-explicit-any
    const prorrogasDe = async (col: "reserva_id" | "encargo_id", ids: number[]): Promise<Map<number, any>> => {
      const m = new Map<number, any>();
      if (!ids.length) return m;
      const { data, error } = await admin.from("prorrogas_retiro")
        .select("id, reserva_id, encargo_id, dias, estado, dias_autorizados, nota, origen, created_at, decidida_at")
        .in(col, ids).eq("customer_id", customerId).order("created_at", { ascending: false }).limit(500); // tope deliberado: ≤1 por fila listada
      if (error) throw error;
      for (const p of data ?? []) {
        const k = Number(p[col]);
        if (!m.has(k)) m.set(k, { id: p.id, dias: p.dias, estado: p.estado, dias_autorizados: p.dias_autorizados, nota: p.nota, origen: p.origen, pedida_at: p.created_at, decidida_at: p.decidida_at });
      }
      return m;
    };
    const saldosAFavor = async (cid: number) => {
      const { data, error } = await admin.from("app_reservas")
        .select("id, pedido, saldo_favor, saldo_favor_vence, saldo_favor_origen").limit(100) // tope deliberado: son pocos
        .eq("customer_id", cid).gt("saldo_favor", 0).is("saldo_favor_usado_at", null).is("saldo_favor_devuelto_at", null)
        .gte("saldo_favor_vence", hoySV()).order("saldo_favor_vence", { ascending: true });
      if (error) { console.error("app-clientes: no se pudo leer el saldo a favor:", error.message); return null; }
      const filas = (data ?? []) as any[];
      const total = Math.round(filas.reduce((t, r) => t + Number(r.saldo_favor ?? 0), 0) * 100) / 100;
      return {
        total, vence: filas[0]?.saldo_favor_vence ?? null,
        detalle: filas.map((r) => ({
          codigo: r.pedido ?? `R-${String(r.id).padStart(6, "0")}`, monto: Number(r.saldo_favor), vence: r.saldo_favor_vence,
          origen: r.saldo_favor_origen,
        })),
      };
    };
    if (accion === "mis_reservas") {
      const COLS = "id, estado, origen, pedido, documento, producto_nombre, cantidad, precio_unitario, precio_normal, oferta_titulo, oferta_fin, branch_id, lista_at, vence_at, created_at, cerrada_at, anticipo, pago_estado, pago_metodo, pagado_at, entrega, direccion_entrega, costo_envio, saldo_favor, saldo_favor_vence, saldo_favor_usado_at, receta_ruta, receta_estado, receta_motivo, receta_subida_at, receta_fotos, bajo_receta, pago_prueba, vencida_motivo, saldo_favor_origen, saldo_favor_devuelto_at, saldo_favor_inicial, prorrogada_at, traslado_estado, traslado_por_llegar, plazo_hasta:reserva_plazo_hasta, prorrogable:reserva_prorrogable";
      // `plazo_hasta` (2026-10-21) lo calcula la base (`reserva_plazo_hasta`):
      // hasta cuándo vale el estado actual, para no escribir «24 horas» en la app.
      // `en_revision` (2026-10-12): esperando que la sucursal revise la receta.
      const ABIERTAS = ["en_revision", "pendiente", "lista"];
      const TERMINADAS: Record<string, string[]> = {
        todas: ["retirada", "vencida", "cancelada"], retiradas: ["retirada"], cerradas: ["vencida", "cancelada"],
      };
      const filtro = ["todas", "abiertas", "retiradas", "cerradas"].includes(String(body?.estado)) ? String(body.estado) : "todas";
      const POR_PAGINA = 20;
      const antes = body?.antes && typeof body.antes === "object" ? body.antes : null;
      const cursorOk = antes && /^\d{4}-\d{2}-\d{2}T[\d:.]+([+-]\d{2}:?\d{2}|Z)?$/.test(String(antes.created_at ?? "")) && Number.isFinite(Number(antes.id));

      // Las abiertas (todas de una vez, sólo en la primera página), las
      // terminadas de esta página y las sucursales van A LA VEZ (2026-10-15):
      // ninguna depende de otra. Sólo la firma de las recetas espera a saber
      // qué filas hay.
      const [abiertas, terminadas, { data: salas, error: eS }, saldos] = await Promise.all([
        (async () => {
          if (!((filtro === "todas" || filtro === "abiertas") && !antes)) return [] as any[];
          const { data, error } = await admin.from("app_reservas").select(COLS).limit(200) // tope deliberado: son pocas
            .eq("customer_id", customerId).in("estado", ABIERTAS).in("origen", origenes())
            .order("created_at", { ascending: false }).order("id", { ascending: false });
          if (error) throw error;
          return (data ?? []) as any[];
        })(),
        // Las terminadas, por página.
        (async () => {
          if (filtro === "abiertas") return [] as any[];
          let q = admin.from("app_reservas").select(COLS).limit(20) // = POR_PAGINA
            .eq("customer_id", customerId).in("estado", TERMINADAS[filtro]).in("origen", origenes())
            .order("created_at", { ascending: false }).order("id", { ascending: false });
          if (cursorOk) {
            const C = String(antes.created_at), I = Number(antes.id);
            q = q.or(`created_at.lt."${C}",and(created_at.eq."${C}",id.lt.${I})`);
          }
          const { data, error } = await q;
          if (error) throw error;
          return (data ?? []) as any[];
        })(),
        salasDeLaRed(admin),
        soloLoSuyo ? null : saldosAFavor(customerId as number),
      ]);
      let siguiente: { created_at: string; id: number } | null = null;
      const ultima = terminadas[terminadas.length - 1];
      if (terminadas.length === POR_PAGINA && ultima) siguiente = { created_at: ultima.created_at, id: Number(ultima.id) };
      const data = [...abiertas, ...terminadas];

      if (eS) throw eS;
      const sala = new Map((salas ?? []).map((b: any) => [Number(b.id), b]));
      // Lo que se cobra de un pedido del carrito: sus renglones abiertos + el envío una vez.
      // (Completo: las abiertas llegan todas juntas, ver arriba.)
      const porPedido = new Map<string, { suma: number; envio: number }>();
      for (const r of data) {
        if (!r.pedido || !ABIERTAS.includes(r.estado)) continue;
        const t = porPedido.get(r.pedido) ?? { suma: 0, envio: 0 };
        t.suma += Number(r.precio_unitario ?? 0) * Number(r.cantidad ?? 1);
        t.envio = Math.max(t.envio, Number(r.costo_envio ?? 0));
        porPedido.set(r.pedido, t);
      }
      // La foto de la receta, para que el cliente vea la que mandó (1 h).
      const recetas = await firmarRutas(admin, BUCKET_ARCHIVOS, data.map((r: any) => r.receta_ruta).filter(Boolean));
      // Los plazos que rigen hoy (reglamento v1 o v2, por fecha): la pantalla
      // los escribe tal cual en vez de tenerlos a mano.
      const [reglas, prorrogas] = await Promise.all([
        reglasVigentes(),
        prorrogasDe("reserva_id", data.filter((r: any) => r.estado === "lista").map((r: any) => Number(r.id))),
      ]);
      return json({
        ok: true,
        reglas,
        estado: filtro,
        siguiente,
        // El saldo a favor vigente (2026-10-19), aunque sus renglones estén en
        // otra página: la pantalla lo muestra arriba, con su vigencia.
        saldo_a_favor: saldos,
        reservas: data.map(({ receta_ruta, ...r }: any) => {
          const tp = r.pedido ? porPedido.get(r.pedido) : null;
          const b: any = sala.get(Number(r.branch_id));
          return {
            ...r, codigo: `R-${String(r.id).padStart(6, "0")}`,
            receta_url: receta_ruta ? recetas.get(receta_ruta) ?? null : null,
            sala: b ? sucursal(b.name) : null, sala_direccion: b?.address ?? null,
            // Promoción (con oferta) o producto a precio normal.
            tipo: r.oferta_titulo ? "promocion" : "producto",
            total: Math.round(Number(r.precio_unitario ?? 0) * Number(r.cantidad ?? 1) * 100) / 100,
            total_pedido: tp ? Math.round((tp.suma + tp.envio) * 100) / 100 : null,
            prorroga: prorrogas.get(Number(r.id)) ?? null,
          };
        }),
      });
    }

    // El tope de «3 vencidas en 30 días» cuenta SÓLO las que el cliente dejó
    // vencer lista sin retirarlas. Lo decide el reglamento de reservas (3.7,
    // rige el 2026-11-15): «si en 30 días deja vencer tres reservas sin
    // retirarlas». Una que venció sin la foto de la receta (`sin_receta`) no
    // es «sin retirar» y ya no cuenta — antes sí. Tampoco cuentan las que
    // fueron de la sala (`receta_sin_revisar`, `sin_preparar`) ni la oferta
    // terminada. Por lista blanca a propósito: un motivo nuevo no cuenta en
    // contra del cliente hasta que alguien lo decida.
    const vencidaDelCliente = (r: any) => r.estado === "vencida" && r.vencida_motivo === "sin_retirar";
    if (accion === "reservar") {
      const ofertaId = String(body?.oferta_id ?? "");
      const productoId = Number(body?.producto_id);
      const branchId = Number(body?.branch_id);
      const cantidad = Math.trunc(Number(body?.cantidad));
      const terminos = await terminosVigentes();
      if (body?.acepta_terminos !== terminos.version) {
        return json({ ok: false, motivo: "terminos", mensaje: "Acepta las condiciones de la reserva para continuar." });
      }
      // Cantidad libre (2026-10-19): lo «no habitual» lo pregunta la app.
      if (!productoId || !branchId || !(cantidad >= 1 && cantidad <= TOPE_ALCANCE)) {
        return json({ ok: false, mensaje: "Revisa la sucursal y la cantidad." });
      }
      // La oferta: publicada, vigente, con ese producto. Una MUESTRA (sólo la
      // ficha de prueba) se reserva igual, para poder ver el circuito completo.
      const hoy = hoySV();
      let o: any = null;
      if (ofertaId.startsWith("muestra-")) {
        const m = (await muestrasDe(admin, customerId, "oferta")).find((x) => `muestra-${x.id}` === ofertaId);
        if (m && m.fin >= hoy) o = { id: null, titulo: m.titulo, fin: m.fin, productos: m.productos ?? [], branch_ids: null, nivel_minimo: m.nivel_minimo ?? null };
      } else {
        const { data, error: eO } = await admin.from("ofertas_clientes")
          .select("id, titulo, fin, exclusiva, productos, branch_ids, nivel_minimo")
          .eq("id", ofertaId).eq("publicada", true).lte("inicio", hoy).gte("fin", hoy).maybeSingle();
        if (eO) throw eO;
        o = data;
      }
      if (!o) return json({ ok: false, mensaje: "Esta oferta ya no está vigente." });
      const p = (Array.isArray(o.productos) ? o.productos : []).find((x: any) => Number(x.id) === productoId);
      if (!p) return json({ ok: false, mensaje: "Ese producto no está en la oferta." });
      if (Array.isArray(o.branch_ids) && o.branch_ids.length && !o.branch_ids.map(Number).includes(branchId)) {
        return json({ ok: false, mensaje: "La oferta no aplica en esa sucursal." });
      }
      // (2026-10-12, auditoría) Lo exclusivo es para socios: la pantalla ya lo
      // decía, pero el servidor no lo comprobaba y se podía reservar llamando
      // a la acción directo. Y la sala tiene que ser una farmacia.
      const [{ data: cs, error: eCs }, { data: salaR, error: eSalaR }] = await Promise.all([
        admin.from("customers").select("acepta_programa_puntos, acumula_puntos").eq("id", customerId).maybeSingle(),
        farmaciaParaCliente(admin, branchId),
      ]);
      if (eCs) throw eCs;
      if (eSalaR) throw eSalaR;
      if (!salaR) return json({ ok: false, mensaje: "Elige una sucursal válida." });
      if (o.exclusiva && !(cs?.acepta_programa_puntos !== false && cs?.acumula_puntos !== false)) {
        return json({ ok: false, mensaje: "Esta oferta es exclusiva para socios de Puntos Salud." });
      }
      // Exclusiva por nivel (2026-10-14): la pantalla ya no ofrece el botón,
      // pero el servidor es el que decide.
      if (o.nivel_minimo && !alcanzaNivel(o.nivel_minimo, await accesoDeNivel(customerId))) {
        return json({ ok: false, motivo: "nivel", mensaje: `Esta oferta es exclusiva para ${NOMBRE_EXCLUSIVA[o.nivel_minimo] ?? "otro nivel"}.` });
      }
      // Bajo receta (2026-10-12): se reserva igual, pero nace «en revisión» y
      // espera la foto de la receta (`receta_subir_url` / `receta_confirmar`).
      // La regla es la del libro (2026-10-19, `bajoReceta`).
      // Lo que se aparta (2026-10-19, decisión 5): la oferta se reserva en su
      // presentación MENOR (como `reserva_existencias`), y tiene que alcanzar
      // con lo DISPONIBLE de esa sala —existencia menos lo que ya apartaron
      // otras reservas—. Sin esto dos personas reservaban la última caja.
      const [rx, { data: facs, error: eFa }, disponibles] = await Promise.all([
        bajoReceta(admin, [productoId]),
        admin.from("product_precios").select("factor").eq("product_id", productoId).eq("activo", true).gt("vineta", 0),
        unidadesPorSala(admin, [productoId]).then((m) => m.get(productoId)?.get(branchId) ?? 0),
      ]);
      if (eFa) throw eFa;
      const conReceta = rx.has(productoId);
      const factorMenor = (facs ?? []).length ? Math.max(1, Math.min(...(facs ?? []).map((x: any) => Number(x.factor) || 1))) : 1;
      // La MUESTRA (ficha de prueba) se reserva igual, para ver el circuito.
      if (!ofertaId.startsWith("muestra-") && disponibles < cantidad * factorMenor) {
        const alcanza = alcanceDe(disponibles, factorMenor);
        return json({ ok: false, motivo: "sin_existencia", mensaje: alcanza > 0
          ? `En esa sucursal sólo alcanzan ${alcanza}. Pide menos o elige otra sucursal.`
          : "Esa sucursal ya no tiene para apartar. Elige otra sucursal." });
      }
      // Tope de activas y bloqueo por vencidas.
      const { data: suyas, error: eR } = await admin.from("app_reservas").select("id, estado, cerrada_at, pedido, vencida_motivo, pago_estado, anticipo")
        .eq("customer_id", customerId).or(`estado.in.(en_revision,pendiente,lista),and(estado.eq.vencida,cerrada_at.gte.${new Date(Date.now() - 60 * 86400_000).toISOString()})`);
      if (eR) throw eR;
      // Un pedido del carrito cuenta como UNA reserva (2026-10-07).
      // Sólo las SIN PAGAR cuentan para el tope de 3 (2026-10-19, decisión del
      // usuario): una pagada no aparta nada que el cliente no haya pagado.
      // Reglamento v2 (3.7): las que tienen CUALQUIER pago —también un
      // anticipo— no tienen límite; antes sólo las pagadas completas.
      const v2 = terminos === TERMINOS_RESERVA_V2;
      const conPago = (r: any) => r.pago_estado === "pagado" || (v2 && (r.pago_estado === "anticipo" || Number(r.anticipo ?? 0) > 0.004));
      const activas = new Set((suyas ?? []).filter((r: any) => ["en_revision", "pendiente", "lista"].includes(r.estado) && !conPago(r)).map((r: any) => r.pedido ?? `r${r.id}`)).size;
      const hasta = bloqueoPorVencidas((suyas ?? []).filter(vencidaDelCliente), v2);
      // v2 (3.7): el bloqueo es sólo para reservar SIN pago. Toda reserva de
      // la app nace sin pago (el cobro en línea llega después: H5), así que
      // acá sigue frenando, y el mensaje dice cómo reservar igual.
      if (hasta) return json({ ok: false, mensaje: v2
        ? `Dejaste vencer 3 reservas sin retirarlas: hasta el ${fechaCorta(hasta)} no puedes reservar sin pago. Puedes reservar en la sucursal dejando un anticipo.`
        : "Tienes 3 reservas que no se retiraron este mes. Podrás reservar de nuevo en 30 días." });
      if (activas >= 3) return json({ ok: false, mensaje: "Ya tienes 3 reservas sin pagar. Págalas, retíralas o cancela una para reservar otra." });
      const { data: nueva, error: eI } = await admin.from("app_reservas").insert({
        customer_id: customerId, branch_id: branchId, oferta_id: o.id, oferta_titulo: o.titulo, oferta_fin: o.fin,
        producto_id: productoId, producto_nombre: String(p.nombre), cantidad,
        precio_unitario: p.precio_descuento ?? null, precio_normal: p.precio ?? null, terminos_version: terminos.version,
        factor: factorMenor,
        ...(conReceta ? { estado: "en_revision" } : {}),
      }).select("id").single();
      if (eI) throw eI;
      return json({ ok: true, id: nueva.id, codigo: `R-${String(nueva.id).padStart(6, "0")}`, receta: conReceta });
    }

    // ── El carrito (2026-10-07) ─────────────────────────────────────────
    // `carrito_existencias`: dónde hay de cada producto, para elegir sala.
    // `reservar_carrito`: reserva TODO el carrito en una sala, como un pedido
    // (`P-XXXXXX`): una fila de `app_reservas` por producto. El precio lo
    // calcula el servidor —nunca el que mande la app—: el VIP de esa
    // presentación (el socio paga VIP) o el de viñeta si no tiene.
    // El envío a domicilio (2026-10-07): lo configura el portal en `app_ajustes`.
    const ajustesEnvio = async () => {
      const { data, error } = await admin.from("app_ajustes").select("envio_activo, envio_costo, envio_gratis_desde, envio_nota").maybeSingle();
      if (error) console.error("app_ajustes:", error.message);
      return data ? { activo: !!data.envio_activo, costo: Number(data.envio_costo), gratis_desde: data.envio_gratis_desde == null ? null : Number(data.envio_gratis_desde), nota: data.envio_nota }
        : { activo: false, costo: 0, gratis_desde: null, nota: "" };
    };
    const costoDeEnvio = (cfg: { costo: number; gratis_desde: number | null }, subtotal: number) =>
      cfg.gratis_desde != null && subtotal >= cfg.gratis_desde ? 0 : cfg.costo;

    // Abrir el carrito o Mis reservas pregunta si hay con qué cobrar en línea.
    if (accion === "pago_preparar") return json({ ok: pasarelaLista(customerId) });

    if (accion === "carrito_existencias") {
      const [envio, { datos }] = await Promise.all([ajustesEnvio(), datosDelCarrito()]);
      return json({ ok: true, envio, ...datos });
    }

    // (2026-10-12, auditoría) Un enlace que sigue vivo se REUSA: antes cada
    // toque en «Pagar» creaba un cobro nuevo en n1co y una fila más en
    // `app_reservas_pagos`. Vale si se creó hace menos de 25 min (n1co lo
    // deja vivo 30: el margen es para que no venza con la hoja abierta), sigue
    // sin pagar y es por el MISMO monto — si el total cambió, se crea otro.
    // (2026-10-19) Devuelve también si el enlace es de PRUEBA (`enlace_prueba`,
    // anotado al crearlo): antes el reutilizado contestaba `prueba: false` fijo
    // y la app decía «pago» de un cobro que no era dinero.
    async function enlaceVigente(columna: "reserva_id" | "pedido" | "encargo_id" | "credito_id", valor: string | number, monto: number): Promise<{ url: string; prueba: boolean } | null> {
      const { data, error } = await admin.from("app_reservas_pagos").select("enlace_url, monto, enlace_prueba")
        .eq(columna, valor).eq("estado", "creado").not("enlace_url", "is", null)
        .gte("created_at", new Date(Date.now() - 25 * 60_000).toISOString())
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (error) { console.error("app-clientes: no se pudo buscar un enlace vigente:", error.message); return null; }
      return data && Math.abs(Number(data.monto) - monto) < 0.005 ? { url: String(data.enlace_url), prueba: data.enlace_prueba === true } : null;
    }

    // Un enlace de n1co por el total de un PEDIDO (una sola transacción).
    // deno-lint-ignore no-explicit-any
    // `reservas` (2026-10-19): los renglones que este cobro cubre. Si uno se
    // cierra antes de que llegue el pago, lo suyo queda a favor; uno que no
    // estaba en la lista no entró en el monto (`app_reserva_pago_confirmar`).
    // `borrador` (2026-11-30): el pedido que TODAVÍA NO EXISTE — nace al pagar
    // o al elegir pagar en la sucursal (`app_pedido_de_borrador`).
    // `items`: cada producto en su renglón de la página de n1co.
    async function enlaceDePago({ pedido, total, branchId, descripcion, reservas, borrador, items }: { pedido: string; total: number; branchId: any; descripcion: string; reservas: number[]; borrador?: unknown[]; items?: { nombre: string; precio: number; cantidad: number }[] }) {
      // En preparación: el pedido queda reservado y se paga al retirar.
      if (!pasarelaLista(customerId)) return null;
      const vigente = borrador ? null : await enlaceVigente("pedido", pedido, total);
      if (vigente) return { url: vigente.url, total, prueba: vigente.prueba, reutilizado: true };
      const identificador = `${pedido}-${Date.now().toString(36)}`;
      // En paralelo (2026-10-08): la sala y la fila del pago.
      const [{ data: salaFila, error: eS }, { error: eP }] = await Promise.all([
        admin.from("branches").select("name").eq("id", branchId).maybeSingle(),
        admin.from("app_reservas_pagos").insert({ pedido, identificador, monto: total, reservas_ids: reservas.length ? reservas : null,
          ...(borrador ? { borrador, customer_id: customerId } : {}) }),
      ]);
      if (eS) throw eS;
      if (eP) throw eP;
      const base = `${Deno.env.get("SUPABASE_URL")}/functions/v1/n1co-pagos`;
      try {
        const enlace = await crearEnlace({
          identificador, monto: total, producto: `Pedido ${pedido} (${descripcion})`,
          descripcion: `Pedido ${pedido} · retiro en ${sucursal(salaFila?.name) ?? "sucursal"}`,
          urlVuelta: `${base}?ref=${encodeURIComponent(identificador)}`, minutos: 30, items,
        });
        const url = enlace.url;
        if (!(await guardarEnlace(admin, "identificador", identificador, enlace))) return null;
        return { url, total, prueba: enlace.prueba };
      } catch (e) {
        console.error("app-clientes: n1co no creó el enlace del pedido:", (e as Error)?.message ?? e);
        return null;
      }
    }

    // ── Encargos (2026-10-07): lo que no hay en ninguna sucursal se solicita.
    // La sala del retiro y Bodega confirman precio y fecha (trigger
    // `app_encargos_avisar`); el cliente acepta pagando el anticipo (100 %).
    // «Avísame cuando haya» (2026-11-09): una solicitud abierta por producto.
    if (accion === "avisame_ver" || accion === "avisame") {
      const productId = Number(body?.product_id);
      if (!Number.isInteger(productId) || productId <= 0) return json({ ok: false, mensaje: "Producto no válido." });
      const { data: abierta, error: eA } = await admin.from("app_cliente_avisame").select("id")
        .eq("customer_id", customerId).eq("product_id", productId).is("avisado_at", null).gt("vence_el", new Date().toISOString()).maybeSingle();
      if (eA) throw eA;
      if (accion === "avisame_ver") return json({ ok: true, activo: !!abierta });
      if (body?.activo === false) {
        const { error } = await admin.from("app_cliente_avisame").delete().eq("customer_id", customerId).eq("product_id", productId).is("avisado_at", null);
        if (error) throw error;
        return json({ ok: true, activo: false });
      }
      if (abierta) return json({ ok: true, activo: true });
      const [{ data: p, error: eP }, { data: oc, error: eO }, { count, error: eC }] = await Promise.all([
        admin.from("products").select("id, activo, oculto_en_ventas").eq("id", productId).maybeSingle(),
        admin.from("app_catalogo_ocultos").select("product_id").eq("product_id", productId).maybeSingle(),
        admin.from("app_cliente_avisame").select("id", { count: "exact", head: true }).eq("customer_id", customerId).is("avisado_at", null),
      ]);
      if (eP) throw eP; if (eO) throw eO; if (eC) throw eC;
      if (!p || p.activo === false || p.oculto_en_ventas || oc) return json({ ok: false, mensaje: "Este producto ya no está en la tienda." });
      if ((count ?? 0) >= 20) return json({ ok: false, mensaje: "Ya tienes 20 avisos activos. Quita alguno para agregar otro." });
      // Una solicitud vencida sin purgar todavía ocupa el índice: se reemplaza.
      const { error: eD } = await admin.from("app_cliente_avisame").delete().eq("customer_id", customerId).eq("product_id", productId).is("avisado_at", null);
      if (eD) throw eD;
      const { error } = await admin.from("app_cliente_avisame").insert({ customer_id: customerId, product_id: productId });
      // Dos toques a la vez: el segundo choca con el índice y ya quedó guardada.
      if (error && error.code !== "23505") throw error;
      return json({ ok: true, activo: true });
    }

    if (accion === "encargar") {
      const productId = Number(body?.product_id);
      const cantidad = Math.trunc(Number(body?.cantidad));
      const branchId = Number(body?.branch_id);
      if (!Number.isInteger(productId) || !(cantidad >= 1 && cantidad <= 20)) return json({ ok: false, mensaje: "Revisa el producto y la cantidad." });
      const [{ data: p, error: eP }, { data: sala, error: eS }, { data: oc, error: eO }] = await Promise.all([
        admin.from("products").select("id, nombre, activo, oculto_en_ventas").eq("id", productId).maybeSingle(),
        farmaciaParaCliente(admin, branchId),
        admin.from("app_catalogo_ocultos").select("product_id").eq("product_id", productId).maybeSingle(),
      ]);
      if (eP) throw eP; if (eS) throw eS; if (eO) throw eO;
      if (!p || p.activo === false || p.oculto_en_ventas || oc) return json({ ok: false, mensaje: "Este producto ya no está en la tienda." });
      // Bajo receta, con la regla del libro (2026-10-19): un encargo no lleva
      // revisión de receta en la app, así que se sigue pidiendo en la sucursal.
      if ((await bajoReceta(admin, [productId])).has(productId)) return json({ ok: false, mensaje: "Los productos bajo receta se encargan en la sucursal, con la receta." });
      if (!sala) return json({ ok: false, mensaje: "Elige la sucursal donde lo vas a retirar." });
      const { count, error: eC } = await admin.from("app_encargos").select("id", { count: "exact", head: true })
        .eq("customer_id", customerId).in("estado", ["solicitado", "confirmado", "aceptado", "pedido", "listo"]);
      if (eC) throw eC;
      if ((count ?? 0) >= 3) return json({ ok: false, mensaje: "Ya tienes 3 encargos en curso. Cuando llegue uno, podrás pedir otro." });
      const { data: pr, error: ePr } = await admin.from("product_precios").select("factor, presentaciones(tipo)").eq("product_id", productId).eq("activo", true)
        .eq("factor", Number(body?.factor) || 1).order("vineta", { ascending: false }).limit(1).maybeSingle();
      if (ePr) throw ePr;
      const nombre = `${p.nombre}${(pr as any)?.presentaciones?.tipo ? ` · ${(pr as any).presentaciones.tipo}` : ""}`.slice(0, 200);
      const { data: nuevo, error: eI } = await admin.from("app_encargos").insert({
        customer_id: customerId, branch_id: branchId, product_id: productId, producto_nombre: nombre,
        factor: Number(body?.factor) || 1, cantidad, nota_cliente: body?.nota ? String(body.nota).slice(0, 300) : null,
      }).select("id").single();
      if (eI) throw eI;
      return json({ ok: true, id: nuevo.id, codigo: `E-${String(nuevo.id).padStart(6, "0")}` });
    }

    if (accion === "mis_encargos") {
      // Un encargo ABIERTO sale siempre, sin importar cuándo se pidió (uno
      // pedido al proveedor hace 4 meses sigue siendo del cliente); los
      // cerrados, sólo los de los últimos 90 días. Topes deliberados muy por
      // debajo de las 1000 filas de PostgREST: un cliente tiene a lo sumo 3
      // abiertos (lo frena `encargar`), así que 50 sobra.
      const SEL_ENC = "id, estado, pago_estado, producto_nombre, cantidad, precio_unitario, anticipo, abonado, reserva_id, fecha_estimada, nota_sucursal, branch_id, created_at, listo_at, prorrogado_at, prorrogable:encargo_prorrogable, retirar_hasta:encargo_retirar_hasta";
      const ABIERTOS = ["solicitado", "confirmado", "aceptado", "pedido", "listo"];
      const [abiertos, cerrados] = await Promise.all([
        admin.from("app_encargos").select(SEL_ENC).eq("customer_id", customerId).in("estado", ABIERTOS)
          .order("created_at", { ascending: false }).limit(50),
        admin.from("app_encargos").select(SEL_ENC).eq("customer_id", customerId)
          .not("estado", "in", `(${ABIERTOS.join(",")})`)
          .gte("created_at", new Date(Date.now() - 90 * 86400_000).toISOString())
          .order("created_at", { ascending: false }).limit(20),
      ]);
      if (abiertos.error) throw abiertos.error;
      if (cerrados.error) throw cerrados.error;
      const data = [...(abiertos.data ?? []), ...(cerrados.data ?? [])]
        .sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at)));
      const { data: salas, error: eS } = await admin.from("branches").select("id, name");
      if (eS) throw eS;
      const nombre = new Map((salas ?? []).map((b: any) => [Number(b.id), sucursal(b.name)]));
      const prorrogasE = await prorrogasDe("encargo_id", (data ?? []).filter((e: any) => e.estado === "listo").map((e: any) => Number(e.id)));
      return json({ ok: true, encargos: (data ?? []).map((e: any) => ({ ...e, codigo: `E-${String(e.id).padStart(6, "0")}`, sala: nombre.get(Number(e.branch_id)) ?? null,
        prorroga: prorrogasE.get(Number(e.id)) ?? null })) });
    }

    if (accion === "pagar_encargo") {
      const { data: e, error } = await admin.from("app_encargos").select("id, estado, pago_estado, anticipo, producto_nombre, branch_id")
        .eq("id", Number(body?.id)).eq("customer_id", customerId).maybeSingle();
      if (error) throw error;
      if (!e || e.estado !== "confirmado") return json({ ok: false, mensaje: "Este encargo todavía no está confirmado por la sucursal." });
      if (e.pago_estado !== "pendiente") return json({ ok: false, mensaje: "Este encargo ya está pagado." });
      if (!pasarelaLista(customerId)) return json({ ok: false, mensaje: EN_PREPARACION });
      const codigo = `E-${String(e.id).padStart(6, "0")}`;
      const vigenteE = await enlaceVigente("encargo_id", e.id, Number(e.anticipo));
      if (vigenteE) return json({ ok: true, url: vigenteE.url, total: Number(e.anticipo), prueba: vigenteE.prueba, reutilizado: true });
      const identificador = `${codigo}-${Date.now().toString(36)}`;
      const { error: eP } = await admin.from("app_reservas_pagos").insert({ encargo_id: e.id, identificador, monto: Number(e.anticipo) });
      if (eP) throw eP;
      const base = `${Deno.env.get("SUPABASE_URL")}/functions/v1/n1co-pagos`;
      try {
        const enlace = await crearEnlace({
          identificador, monto: Number(e.anticipo), producto: `Encargo ${codigo}: ${e.producto_nombre}`.slice(0, 120),
          descripcion: `Anticipo del encargo ${codigo}`, urlVuelta: `${base}?ref=${encodeURIComponent(identificador)}`, minutos: 30,
        });
        const url = enlace.url;
        if (!(await guardarEnlace(admin, "identificador", identificador, enlace))) return json({ ok: false, mensaje: "El pago en línea no está disponible ahora. Intenta en un rato." });
        return json({ ok: true, url, total: Number(e.anticipo), prueba: enlace.prueba });
      } catch (err) {
        console.error("app-clientes: n1co no creó el enlace del encargo:", (err as Error)?.message ?? err);
        return json({ ok: false, mensaje: "El pago en línea no está disponible ahora. Intenta en un rato." });
      }
    }

    if (accion === "cancelar_encargo") {
      const { data, error } = await admin.from("app_encargos")
        .update({ estado: "cancelado", cerrado_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq("id", Number(body?.id)).eq("customer_id", customerId).in("estado", ["solicitado", "confirmado"]).neq("pago_estado", "pagado").select("id");
      if (error) throw error;
      return json(data?.length ? { ok: true } : { ok: false, mensaje: "Ese encargo ya no se puede cancelar desde la app. Escríbele a la sucursal." });
    }

    // ── Pedir ser Cliente Mayorista (2026-10-08): queda «en revisión» y lo
    // decide Administración en el portal (Procedimiento de Clientes §3).
    if (accion === "solicitar_mayorista") {
      const { data, error } = await admin.rpc("mayorista_solicitar_app", { p_customer: customerId, p_nota: String(body?.nota ?? "") });
      if (error) throw error;
      return json(data);
    }

    // ── Pagar un crédito con n1co (2026-10-20) ─────────────────────────
    // Decisiones del dueño: por el saldo TOTAL, y se abona solo en la caja
    // apenas n1co lo aprueba (`n1co-pagos` → `_shared/creditoEnLinea.ts`).
    // El crédito se busca en la ficha de la SESIÓN, nunca por un id suelto
    // que mande el teléfono. El saldo se relee de la caja antes de cobrar:
    // cobrarle a alguien lo que ya pagó en sala obliga a devolverle el dinero.
    if (accion === "pagar_credito") {
      if (!customerId) return json({ ok: false, mensaje: "Para pagar, entra con tu DUI y teléfono." });
      const { data: c, error } = await admin.from("creditos_de_clientes")
        .select("id, branch_id, credito_erp, numero_doc, fecha, saldo")
        .eq("id", Number(body?.id)).eq("customer_id", customerId).maybeSingle();
      if (error) throw error;
      if (!c || !(Number(c.saldo) > 0.004)) return json({ ok: false, mensaje: "Ese crédito ya no tiene saldo." });
      // ¿Ya hay un pago cobrado esperando su abono? No se cobra dos veces.
      const { data: enCurso, error: eC } = await admin.from("app_reservas_pagos").select("id")
        .eq("credito_id", c.id).eq("estado", "aprobado").in("abono_estado", ["pendiente", "aplicando", "fallo"]).limit(1);
      if (eC) throw eC;
      if (enCurso?.length) return json({ ok: false, mensaje: "Ya recibimos tu pago de este crédito; se está aplicando. En unos minutos se actualiza." });
      if ((await pagadoSinAbonar(admin, customerId)).has(Number(c.id))) return json({ ok: false, mensaje: "Ya recibimos tu pago de este crédito; se está aplicando. En unos minutos se actualiza." });

      let saldo = Number(c.saldo);
      try {
        const entrada = (await sucursalesConCaja(admin, Number(c.branch_id))).find((e) => e.branchId === Number(c.branch_id));
        if (entrada) {
          const { username, password } = getCortesCreds();
          const vivo = (await creditosDeLaSala(await getSessionCookie(username, password), entrada.erpId, String(c.fecha), String(c.fecha)))
            .find((x) => x.credito === String(c.credito_erp));
          if (vivo) saldo = vivo.saldo;
        }
      } catch (e) {
        // La caja no respondió: se cobra el saldo del espejo. Si resultara de
        // más, el abono lo detecta y se devuelve la diferencia en caja.
        console.error("pagar_credito: no se releyó el saldo:", (e as Error)?.message ?? e);
      }
      if (!(saldo > 0.004)) return json({ ok: false, mensaje: "Ese crédito ya está pagado. Tu lista se actualiza en unos minutos." });
      const total = Math.round(saldo * 100) / 100;

      const vigente = await enlaceVigente("credito_id", c.id, total);
      if (vigente) return json({ ok: true, url: vigente.url, total, prueba: vigente.prueba, reutilizado: true });
      const numero = String(c.numero_doc ?? c.credito_erp).split("_")[0].replace(/^0+(?=\d)/, "");
      if (!pasarelaLista(customerId)) return json({ ok: false, mensaje: EN_PREPARACION });
      const identificador = `CR-${c.id}-${Date.now().toString(36)}`;
      const { error: eP } = await admin.from("app_reservas_pagos").insert({
        identificador, monto: total, credito_id: c.id, credito_branch_id: c.branch_id, credito_erp: String(c.credito_erp), customer_id: customerId,
      });
      if (eP) throw eP;
      const base = `${Deno.env.get("SUPABASE_URL")}/functions/v1/n1co-pagos`;
      try {
        const enlace = await crearEnlace({
          identificador, monto: total, producto: `Pago de crédito ${numero}`,
          descripcion: `Pago total del crédito ${numero}`, urlVuelta: `${base}?ref=${encodeURIComponent(identificador)}`, minutos: 30,
        });
        const url = enlace.url;
        if (!(await guardarEnlace(admin, "identificador", identificador, enlace))) return json({ ok: false, mensaje: "El pago en línea no está disponible ahora. Intenta en un rato." });
        return json({ ok: true, url, total, prueba: enlace.prueba });
      } catch (err) {
        console.error("app-clientes: n1co no creó el enlace del crédito:", (err as Error)?.message ?? err);
        return json({ ok: false, mensaje: "El pago en línea no está disponible ahora. Intenta en un rato." });
      }
    }

    // ── Pagar VARIOS créditos con un solo cobro (2026-11-05) ────────────
    // Usuario: «que haya una opción de pagar todos o seleccionar para pagar
    // unos». Un enlace de n1co por la SUMA; en la base, una fila lote
    // (`es_lote`, identificador «CL-…») y una hija por crédito con su saldo.
    // Las hijas son las que se abonan en la caja, cada una con la maquinaria
    // de un pago suelto (ver la migración 20261105170725). Las mismas reglas
    // que `pagar_credito`: créditos de la ficha de la SESIÓN, ninguno con un
    // pago esperando abono, y el saldo releído de la caja antes de cobrar.
    if (accion === "pagar_creditos") {
      if (!customerId) return json({ ok: false, mensaje: "Para pagar, entra con tu DUI y teléfono." });
      const ids = [...new Set<number>((Array.isArray(body?.ids) ? body.ids : []).map(Number).filter((n: number) => Number.isInteger(n) && n > 0))];
      if (ids.length < 2 || ids.length > 30) return json({ ok: false, mensaje: "Elige los créditos que quieres pagar." });
      if (!pasarelaLista(customerId)) return json({ ok: false, mensaje: EN_PREPARACION });
      const { data: lista, error } = await admin.from("creditos_de_clientes")
        .select("id, branch_id, credito_erp, numero_doc, fecha, saldo")
        .in("id", ids).eq("customer_id", customerId).gt("saldo", 0.004);
      if (error) throw error;
      if ((lista ?? []).length !== ids.length) return json({ ok: false, mensaje: "Uno de esos créditos ya no tiene saldo. Tu lista se actualiza en unos minutos." });
      const { data: enCurso, error: eC } = await admin.from("app_reservas_pagos").select("id")
        .in("credito_id", ids).eq("estado", "aprobado").in("abono_estado", ["pendiente", "aplicando", "fallo"]).limit(1);
      if (eC) throw eC;
      const yaPagado = await pagadoSinAbonar(admin, customerId);
      if (enCurso?.length || ids.some((id) => yaPagado.has(id))) return json({ ok: false, mensaje: "Ya recibimos el pago de uno de esos créditos; se está aplicando. En unos minutos se actualiza." });

      // El saldo de cada uno, releído en la caja (en serie: la sala vive en la
      // sesión). Si la caja no responde, el del espejo; si resultara de más,
      // el abono lo detecta y la diferencia se devuelve en caja.
      const saldos = new Map<number, number>((lista ?? []).map((c: any) => [Number(c.id), Number(c.saldo)]));
      try {
        const { username, password } = getCortesCreds();
        const cookie = await getSessionCookie(username, password);
        for (const c of lista as any[]) {
          const entrada = (await sucursalesConCaja(admin, Number(c.branch_id))).find((e) => e.branchId === Number(c.branch_id));
          if (!entrada) continue;
          const vivo = (await creditosDeLaSala(cookie, entrada.erpId, String(c.fecha), String(c.fecha)))
            .find((x) => x.credito === String(c.credito_erp));
          if (vivo) saldos.set(Number(c.id), vivo.saldo);
        }
      } catch (e) {
        console.error("pagar_creditos: no se releyeron los saldos:", (e as Error)?.message ?? e);
      }
      if ([...saldos.values()].some((v) => !(v > 0.004))) {
        return json({ ok: false, mensaje: "Uno de esos créditos ya está pagado. Tu lista se actualiza en unos minutos." });
      }
      const partes = (lista as any[]).map((c) => ({ c, monto: Math.round(saldos.get(Number(c.id))! * 100) / 100 }))
        .sort((a, b) => Number(a.c.id) - Number(b.c.id));
      const total = Math.round(partes.reduce((s, x) => s + Math.round(x.monto * 100), 0)) / 100;

      // ¿Un enlace de hace menos de 25 minutos por estos mismos créditos y
      // este mismo total? Se reusa: dos enlaces vivos son dos cobros posibles.
      const { data: previos, error: eV } = await admin.from("app_reservas_pagos")
        .select("id, monto, enlace_url, enlace_prueba").eq("customer_id", customerId).eq("es_lote", true).eq("estado", "creado")
        .not("enlace_url", "is", null).gte("created_at", new Date(Date.now() - 25 * 60_000).toISOString())
        .order("created_at", { ascending: false }).limit(5);
      if (eV) throw eV;
      const clave = ids.slice().sort((a, b) => a - b).join(",");
      for (const v of previos ?? []) {
        if (Math.abs(Number(v.monto) - total) >= 0.005) continue;
        const { data: hijas, error: eH } = await admin.from("app_reservas_pagos").select("credito_id").eq("lote_de", v.id);
        if (eH) throw eH;
        if ((hijas ?? []).map((h: any) => Number(h.credito_id)).sort((a: number, b: number) => a - b).join(",") === clave) {
          return json({ ok: true, url: String(v.enlace_url), total, prueba: v.enlace_prueba === true, reutilizado: true });
        }
      }

      const identificador = `CL-${customerId}-${Date.now().toString(36)}`;
      const { data: lote, error: eL } = await admin.from("app_reservas_pagos")
        .insert({ identificador, monto: total, es_lote: true, customer_id: customerId }).select("id").single();
      if (eL) throw eL;
      const { error: eHi } = await admin.from("app_reservas_pagos").insert(partes.map((x, i) => ({
        identificador: `${identificador}-${i + 1}`, monto: x.monto, lote_de: lote.id, customer_id: customerId,
        credito_id: x.c.id, credito_branch_id: x.c.branch_id, credito_erp: String(x.c.credito_erp),
      })));
      if (eHi) throw eHi;
      const base = `${Deno.env.get("SUPABASE_URL")}/functions/v1/n1co-pagos`;
      try {
        const enlace = await crearEnlace({
          identificador, monto: total, producto: `Pago de ${partes.length} créditos`,
          descripcion: `Pago total de ${partes.length} créditos`, urlVuelta: `${base}?ref=${encodeURIComponent(identificador)}`, minutos: 30,
        });
        const url = enlace.url;
        if (!(await guardarEnlace(admin, "id", lote.id, enlace))) return json({ ok: false, mensaje: "El pago en línea no está disponible ahora. Intenta en un rato." });
        return json({ ok: true, url, total, prueba: enlace.prueba });
      } catch (err) {
        console.error("app-clientes: n1co no creó el enlace del lote:", (err as Error)?.message ?? err);
        return json({ ok: false, mensaje: "El pago en línea no está disponible ahora. Intenta en un rato." });
      }
    }

    // ── Mis créditos (2026-10-15): sólo LECTURA, sin pagos ──────────────
    // (Desde el 2026-10-20 cada crédito trae su pago en curso, y la lista de
    // los pagos hechos en la app con su comprobante.)
    // Los créditos con saldo de ESTA ficha (la de la sesión, nunca una que
    // mande el teléfono), del espejo `creditos_de_clientes`. El estado sale de
    // `estadoDeCredito`, la política del portal. El número es el del documento
    // tal como lo conoce el cliente (el mismo recorte que «Mis facturas»).
    if (accion === "mis_creditos") {
      if (!customerId) return json({ ok: true, creditos: [], total: 0, vencidos: 0 });
      const [{ data, error }, { data: salas, error: eSalas }, yaPagado] = await Promise.all([
        admin.from("creditos_de_clientes")
          .select("id, branch_id, numero_doc, tipo_doc, fecha, total, saldo")
          .eq("customer_id", customerId).gt("saldo", 0.004)
          .order("fecha", { ascending: true }).limit(200),
        salasDeLaRed(admin),
        pagadoSinAbonar(admin, customerId),
      ]);
      if (error) throw error;
      if (eSalas) console.error("mis_creditos: no se pudieron leer las salas:", eSalas.message);
      const nombreSala = new Map((salas ?? []).map((b: any) => [Number(b.id), sucursal(b.name)]));
      const numero = (c: unknown) => (c == null ? null : String(c).split("_")[0].replace(/^0+(?=\d)/, ""));
      const creditos = (data ?? []).map((c: any) => {
        const saldo = porPagar(c, yaPagado);
        return {
          id: c.id, numero: numero(c.numero_doc),
          tipo: String(c.tipo_doc ?? "").toUpperCase() === "CCF" ? "credito_fiscal" : "consumidor_final",
          fecha: c.fecha, total: Number(c.total), saldo,
          sala: nombreSala.get(Number(c.branch_id)) ?? null,
          ...estadoDeCredito(c.fecha, saldo),
        };
      }).filter((c: any) => c.saldo > 0.004);
      const centavos = creditos.reduce((s: number, c: any) => s + Math.round(c.saldo * 100), 0);
      // Los pagos hechos en la app (2026-10-20): el comprobante que el cliente
      // guarda, y el estado de lo que todavía se está abonando. Un crédito que
      // se terminó de pagar sale de la lista de arriba; su pago queda aquí.
      const { data: pagos, error: ePg } = await admin.from("app_reservas_pagos")
        .select("id, credito_id, credito_branch_id, credito_erp, monto, id_transaccion, codigo_autorizacion, forma_pago, pagado_at, es_real, abono_estado, devolver_monto")
        .eq("customer_id", customerId).not("credito_erp", "is", null).eq("estado", "aprobado")
        .order("pagado_at", { ascending: false }).limit(30);
      if (ePg) console.error("mis_creditos: no se leyeron los pagos:", ePg.message);
      const ESTADO_PAGO: Record<string, string> = {
        pendiente: "en_proceso", aplicando: "en_proceso", fallo: "en_proceso",
        aplicado: "aplicado", por_devolver: "por_devolver", prueba: "prueba",
      };
      const pagosApp = (pagos ?? []).map((p: any) => ({
        id: p.id, credito_id: p.credito_id, monto: Number(p.monto), fecha: p.pagado_at,
        transaccion: p.id_transaccion, autorizacion: p.codigo_autorizacion ?? null, forma: p.forma_pago ?? null,
        estado: ESTADO_PAGO[String(p.abono_estado)] ?? "en_proceso",
        devolver: p.devolver_monto == null ? null : Number(p.devolver_monto),
        sala: nombreSala.get(Number(p.credito_branch_id)) ?? null,
      }));
      const enProceso = new Set(pagosApp.filter((p: any) => p.estado === "en_proceso").map((p: any) => p.credito_id));
      for (const c of creditos as any[]) c.pago_en_proceso = enProceso.has(c.id) || yaPagado.has(Number(c.id));
      return json({
        ok: true, creditos, total: centavos / 100, pagos: pagosApp, pagar_en_linea: true,
        vencidos: creditos.filter((c: any) => c.estado === "vencido").length,
        plazo_dias: PLAZO_CREDITO,
      });
    }

    // ── Mi familia (2026-11-09) ─────────────────────────────────────────
    // Cerrada hasta publicar el aviso: docs/legal/BORRADOR-aviso-privacidad-familiares.md.
    if (["familia_lista", "familia_agregar", "familia_quitar", "tratamiento_asignar"].includes(accion)) {
      if (!FAMILIA_ABIERTA) return json({ ok: false, mensaje: "Esta opción todavía no está disponible." });
      if (accion === "familia_lista") {
        const { data, error } = await admin.from("app_cliente_familiares").select("id, nombre, parentesco").eq("customer_id", customerId).order("id");
        if (error) throw error;
        return json({ ok: true, familiares: data ?? [] });
      }
      if (accion === "familia_agregar") {
        const nombre = String(body?.nombre ?? "").trim();
        const parentesco = String(body?.parentesco ?? "");
        if (nombre.length < 1 || nombre.length > 40) return json({ ok: false, mensaje: "Escribe su nombre." });
        if (!["hijo", "padre_madre", "abuelo", "conyuge", "otro"].includes(parentesco)) return json({ ok: false, mensaje: "Elige el parentesco." });
        if (body?.autoriza !== true) return json({ ok: false, mensaje: "Confirma que puedes gestionar sus medicamentos." });
        const { count, error: eC } = await admin.from("app_cliente_familiares").select("id", { count: "exact", head: true }).eq("customer_id", customerId);
        if (eC) throw eC;
        if ((count ?? 0) >= 10) return json({ ok: false, mensaje: "Puedes agregar hasta 10 personas." });
        const { error } = await admin.from("app_cliente_familiares").insert({ customer_id: customerId, nombre, parentesco });
        if (error) throw error;
        return json({ ok: true });
      }
      if (accion === "familia_quitar") {
        const { error } = await admin.from("app_cliente_familiares").delete().eq("id", Number(body?.id)).eq("customer_id", customerId);
        if (error) throw error;
        return json({ ok: true });
      }
      const familiarId = body?.familiar_id == null ? null : Number(body.familiar_id);
      if (familiarId !== null) {
        const { data: fam, error: eF } = await admin.from("app_cliente_familiares").select("id").eq("id", familiarId).eq("customer_id", customerId).maybeSingle();
        if (eF) throw eF;
        if (!fam) return json({ ok: false, mensaje: "Esa persona ya no está en tu familia." });
      }
      const { error } = await admin.from("app_tratamientos").update({ familiar_id: familiarId }).eq("id", Number(body?.id)).eq("customer_id", customerId);
      if (error) throw error;
      return json({ ok: true });
    }

    // ── Recordatorios de tratamiento (2026-10-07) ───────────────────────
    if (accion === "mis_tratamientos") {
      const { data, error } = await admin.rpc("app_tratamientos_de", { p_customer: customerId });
      if (error) throw error;
      let familiares: unknown[] = [];
      if (FAMILIA_ABIERTA) {
        const { data: fam, error: eF } = await admin.from("app_cliente_familiares").select("id, nombre").eq("customer_id", customerId).order("id");
        if (eF) throw eF;
        familiares = fam ?? [];
      }
      return json({ ok: true, tratamientos: data ?? [], familiares, familia_abierta: FAMILIA_ABIERTA });
    }
    if (accion === "tratamiento_cambiar") {
      const { error } = await admin.rpc("app_tratamiento_cambiar", {
        p_customer: customerId, p_id: Number(body?.id), p_activo: body?.activo === true, p_motivo: String(body?.motivo ?? ""),
      });
      if (error) return json({ ok: false, mensaje: error.code === "P0001" && error.message ? error.message : "No se pudo guardar." });
      return json({ ok: true });
    }
    // Cuánto toma al día (2026-10-29): lo manda «Recordarme tomarlo» al
    // guardar (y `null` al quitarlo). Sólo la dosis: los horarios se quedan en
    // el teléfono. Con ella se calcula cuándo se le acaba lo comprado.
    if (accion === "tratamiento_dosis") {
      const dosis = body?.dosis == null ? null : Number(body.dosis);
      if (dosis !== null && !(Number.isFinite(dosis) && dosis > 0 && dosis <= 24)) return json({ ok: false, mensaje: "Esa dosis no es válida." });
      const { data, error } = await admin.rpc("app_tratamiento_dosis", {
        p_customer: customerId, p_product_id: Number(body?.product_id), p_dosis: dosis,
      });
      if (error) return json({ ok: false, mensaje: error.code === "P0001" && error.message ? error.message : "No se pudo guardar." });
      return json({ ok: true, se_acaba: (data as { se_acaba?: string } | null)?.se_acaba ?? null });
    }
    // «Agregar un medicamento que tomo» (2026-10-29): lo que la lista
    // automática no ve (lo toma día por medio, o no viene en tabletas). Sólo
    // medicamentos que compró en el último año; `pide` dice qué preguntarle.
    if (accion === "tratamiento_candidatos") {
      const { data, error } = await admin.rpc("app_tratamiento_candidatos", { p_customer: customerId });
      if (error) throw error;
      return json({ ok: true, productos: data ?? [] });
    }
    // Cualquier medicamento del catálogo (2026-11-11, «que me permita agregar
    // cualquiera, no solo los que compré»): sin compra, cuenta desde hoy.
    if (accion === "tratamiento_buscar") {
      const q = String(body?.q ?? "").trim().slice(0, 60);
      if (q.length < 2) return json({ ok: true, productos: [] });
      const { data, error } = await admin.rpc("app_tratamiento_buscar", { p_customer: customerId, p_q: q });
      if (error) throw error;
      return json({ ok: true, productos: data ?? [] });
    }
    if (accion === "tratamiento_agregar") {
      const dosis = body?.dosis == null ? null : Number(body.dosis);
      const dias = body?.dias == null ? null : Number(body.dias);
      if (dosis !== null && !(Number.isFinite(dosis) && dosis > 0 && dosis <= 24)) return json({ ok: false, mensaje: "Esa dosis no es válida." });
      if (dias !== null && !(Number.isInteger(dias) && dias >= 1 && dias <= 365)) return json({ ok: false, mensaje: "Esos días no son válidos." });
      const { data, error } = await admin.rpc("app_tratamiento_agregar", {
        p_customer: customerId, p_product_id: Number(body?.product_id), p_dosis: dosis, p_dias: dias,
      });
      if (error) return json({ ok: false, mensaje: error.code === "P0001" && error.message ? error.message : "No se pudo agregar." });
      return json({ ok: true, se_acaba: (data as { se_acaba?: string } | null)?.se_acaba ?? null });
    }
    // Quitar uno que agregó el cliente (los automáticos usan «Ya no lo tomo»).
    if (accion === "tratamiento_quitar") {
      const { error } = await admin.rpc("app_tratamiento_quitar", { p_customer: customerId, p_id: Number(body?.id) });
      if (error) return json({ ok: false, mensaje: error.code === "P0001" && error.message ? error.message : "No se pudo quitar." });
      return json({ ok: true });
    }

    // ── Encuestas en la app (2026-10-07): las publicadas con el canal «app»
    // que este cliente no ha respondido; responder acredita los puntos solo.
    if (accion === "mis_encuestas") {
      const { data, error } = await admin.rpc("encuesta_app_disponibles", { p_customer: customerId });
      if (error) throw error;
      return json({ ok: true, encuestas: data ?? [] });
    }
    if (accion === "responder_encuesta") {
      const { data, error } = await admin.rpc("encuesta_app_responder", {
        p_customer: customerId, p_id: String(body?.id ?? ""), p_respuestas: body?.respuestas ?? {},
        p_duracion: Number.isFinite(Number(body?.duracion)) ? Math.round(Number(body.duracion)) : null,
      });
      if (error) return json({ ok: false, mensaje: error.code === "P0001" && error.message ? error.message : "No se pudo enviar." });
      return json(data);
    }

    // ── Mis facturas (2026-10-07; rehecha 2026-10-09): consumidor final y
    // crédito fiscal, con el PDF y el JSON del documento (el archivo que el
    // portal guarda en `sales-dte`). Las anuladas salen marcadas y con sus
    // documentos; las notas de crédito, DEBAJO de la factura que corrigen.
    //
    // `periodo`: «reciente» (por defecto) = este mes y el anterior en El
    // Salvador; «todo» = las más recientes hasta el tope (deliberado, menor que
    // el techo de 1000 filas — y el cliente se entera si se llegó a él).
    //
    // Las notas de crédito de venta TODAVÍA NO llegan a `sales_invoices` (medido
    // el 2026-10-09: sólo hay COF y CCF). El amarre se deja escrito para el día
    // que lleguen: una nota trae `relacionada` = id de la factura que corrige;
    // sin eso sale suelta. Las muestras (cuenta de prueba) ya lo usan.
    // Documentos de factura (ver `documentoGuardado`, más abajo): la firma
    // dura UNA HORA (auditoría 2026-11-04: era un día, y un enlace firmado
    // sirve a quien lo tenga — un registro, una captura, un reenvío). La app
    // ya pide una firma nueva si la de la lista venció (`pedirUrl` en
    // facturas.js). Los enlaces del CORREO no son éstos: llevan su propia
    // firma de 7 días más abajo. Lo que este proceso ya está bajando no se pide dos veces, y
    // lo que no hace esperar al cliente sigue después de contestar. Declarados
    // ANTES de `mis_facturas`, que precarga (un `const` leído antes de su
    // línea lanza).
    const FIRMA_DOC = 3600;
    // deno-lint-ignore no-explicit-any
    const enCurso: Map<string, Promise<any>> = ((globalThis as any).__appClientesDocsEnCurso ??= new Map());
    // Lo que no hace esperar al cliente: sigue después de contestar.
    const enSegundoPlano = (p: Promise<unknown>) => {
      const q = p.catch((e) => console.error("app-clientes: precarga de documento:", (e as Error)?.message ?? e));
      try { (globalThis as any).EdgeRuntime?.waitUntil(q); } catch { /* sin waitUntil se termina igual */ }
    };
    if (accion === "mis_facturas") {
      // Sólo créditos fiscales (decisión del dueño, 2026-10-20): la factura de
      // consumidor final (COF) ya no sale. Las notas de crédito corrigen un CCF
      // y se quedan.
      const todo = body?.periodo === "todo";
      const [a0, m0] = hoySV().split("-").map(Number);
      const desde = todo ? null : `${m0 === 1 ? a0 - 1 : a0}-${String(m0 === 1 ? 12 : m0 - 1).padStart(2, "0")}-01`;
      // Paginada (2026-10-09): de a 30, por CURSOR (la última fecha·hora·id que
      // se mostró) y no por número de página — si entra una factura nueva
      // mientras se baja, no se repite ni se salta ninguna. Hay clientes con
      // decenas de miles de facturas.
      const POR_PAGINA = 30;
      const antes = body?.antes && typeof body.antes === "object" ? body.antes : null;
      const fechaOk = (v: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? ""));
      const horaOk = (v: unknown) => /^\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(String(v ?? ""));
      let q = admin.from("sales_invoices")
        .select("id, fecha, hora, tipo_documento, correlativo, total, codigo_generacion, branch_id, estado")
        .eq("customer_id", customerId).in("tipo_documento", TIPOS_EN_MIS_FACTURAS)
        .order("fecha", { ascending: false }).order("hora", { ascending: false }).order("id", { ascending: false })
        .limit(30); // = POR_PAGINA
      if (desde) q = q.gte("fecha", desde);
      if (antes && fechaOk(antes.fecha) && horaOk(antes.hora) && Number.isFinite(Number(antes.id))) {
        const F = antes.fecha, H = antes.hora, I = Number(antes.id);
        q = q.or(`fecha.lt.${F},and(fecha.eq.${F},hora.lt.${H}),and(fecha.eq.${F},hora.eq.${H},id.lt.${I})`);
      }
      const { data, error } = await q;
      if (error) throw error;
      const ultima = (data ?? [])[(data ?? []).length - 1];
      const siguiente = (data ?? []).length === POR_PAGINA && ultima ? { fecha: ultima.fecha, hora: ultima.hora, id: ultima.id } : null;
      const { data: salas, error: eS } = await admin.from("branches").select("id, name");
      if (eS) throw eS;
      const nombre = new Map((salas ?? []).map((b: any) => [Number(b.id), sucursal(b.name)]));

      // Muestras de la cuenta de prueba (`tipo = 'factura'`). Sus documentos
      // son los de una factura real de la MISMA ficha (`documento_de`).
      // Las muestras van sólo en la primera página.
      const muestras = antes ? [] : (await muestrasDe(admin, customerId, "factura"))
        .filter((m: any) => m.fecha && (!desde || String(m.fecha) >= desde))
        .filter((m: any) => TIPOS_EN_MIS_FACTURAS.includes(String(m.tipo_documento ?? "").toUpperCase()));
      const prestadas = [...new Set(muestras.map((m: any) => Number(m.documento_de)).filter((n: number) => n > 0))];
      const docDe = new Map<number, any>();
      if (prestadas.length) {
        const { data: ds, error: eD } = await admin.from("sales_invoices").select("id, fecha, codigo_generacion")
          .in("id", prestadas).eq("customer_id", customerId);
        if (eD) throw eD;
        for (const x of ds ?? []) if (x.codigo_generacion) docDe.set(Number(x.id), x);
      }

      const ruta = (f: any) => {
        if (!f?.codigo_generacion) return null;
        const [a, m] = String(f.fecha).split("-");
        return `${a}/${m}/${String(f.codigo_generacion).toUpperCase()}`;
      };
      const filas = (data ?? []).filter((f: any) => f.codigo_generacion);
      const base = [...filas.map(ruta), ...[...docDe.values()].map(ruta)].filter(Boolean) as string[];
      // Muestras sin factura propia detrás: firman el documento de EJEMPLO.
      const conEjemplo = muestras.some((m: any) => !ruta(docDe.get(Number(m.documento_de))));
      const rutas = [...[...new Set(base)].flatMap((r) => [`${r}.pdf`, `${r}.json`]), ...(conEjemplo ? [DOC_EJEMPLO.pdf, DOC_EJEMPLO.json] : [])];
      const firmadas = new Map<string, string>();
      if (rutas.length) {
        const { data: fs, error: eF } = await admin.storage.from("sales-dte").createSignedUrls(rutas, FIRMA_DOC);
        if (eF) console.error("mis_facturas: no se firmaron:", eF.message);
        for (const f of fs ?? []) if (f.path && f.signedUrl && !f.error) firmadas.set(f.path, f.signedUrl);
      }
      const numero = (c: unknown) => (c == null ? null : String(c).split("_")[0].replace(/^0+(?=\d)/, ""));
      const tipoDe = (t: unknown) => {
        const s = String(t ?? "").toUpperCase();
        return s === "CCF" ? "credito_fiscal" : s === "NC" || s === "NCR" ? "nota_credito" : "consumidor_final";
      };

      // deno-lint-ignore no-explicit-any
      const docs: any[] = [
        ...filas.map((f: any) => {
          const r = ruta(f);
          return {
            id: f.id, clave: String(f.id), fecha: f.fecha, hora: f.hora, total: Number(f.total),
            numero: numero(f.correlativo), tipo: tipoDe(f.tipo_documento), anulada: !venta_valida_js(f.estado),
            sala: nombre.get(Number(f.branch_id)) ?? null, relacionada: null,
            pdf: firmadas.get(`${r}.pdf`) ?? null, json: firmadas.get(`${r}.json`) ?? null,
          };
        }),
        ...muestras.map((m: any) => {
          const r = ruta(docDe.get(Number(m.documento_de)));
          return {
            id: `muestra-${m.id}`, clave: m.clave ? String(m.clave) : `muestra-${m.id}`, fecha: m.fecha, hora: m.hora ?? null,
            total: Number(m.total ?? 0), numero: m.numero ? String(m.numero) : null, tipo: tipoDe(m.tipo_documento),
            anulada: m.anulada === true, sala: sucursal(m.sala) ?? null,
            relacionada: m.relacionada == null ? null : String(m.relacionada),
            pdf: firmadas.get(r ? `${r}.pdf` : DOC_EJEMPLO.pdf) ?? null,
            json: firmadas.get(r ? `${r}.json` : DOC_EJEMPLO.json) ?? null,
            sin_documento: !r && !firmadas.has(DOC_EJEMPLO.pdf),
          };
        }),
      ];
      // Precarga (2026-10-14): las más recientes de la primera página cuyo PDF
      // todavía no está guardado se bajan del emisor DESPUÉS de contestar, así
      // el «Ver PDF» de lo que el cliente casi siempre abre (lo último) ya sale
      // del almacenamiento. Acotada: 3 por llamada, de los últimos 60 días, y
      // de a una para no cargarle al emisor una ráfaga.
      if (!antes) {
        const limite = new Date(Date.now() - 60 * 86400_000).toISOString().slice(0, 10);
        const faltan = filas.filter((f: any) => String(f.fecha) >= limite && !firmadas.has(`${ruta(f)}.pdf`)).slice(0, 3);
        if (faltan.length) {
          enSegundoPlano((async () => {
            for (const f of faltan) {
              await documentoGuardado(f, "pdf");
              await documentoGuardado(f, "json");
            }
          })());
        }
      }
      // Cada nota de crédito, debajo de su factura (si la factura está en la lista).
      const porClave = new Map(docs.filter((d) => d.tipo !== "nota_credito").map((d) => [d.clave, d]));
      // deno-lint-ignore no-explicit-any
      const sueltas: any[] = [];
      for (const d of docs) {
        const madre = d.tipo === "nota_credito" && d.relacionada ? porClave.get(d.relacionada) : null;
        if (madre) (madre.notas ??= []).push(d); else sueltas.push(d);
      }
      const orden = (x: any, y: any) => `${y.fecha} ${y.hora ?? ""}`.localeCompare(`${x.fecha} ${x.hora ?? ""}`);
      for (const d of sueltas) d.notas?.sort(orden);
      return json({
        ok: true, periodo: todo ? "todo" : "reciente", desde, siguiente,
        facturas: sueltas.sort(orden),
      });
    }

    // El documento (PDF o JSON) de una factura del cliente, guardado en
    // `sales-dte`: si todavía no estaba, se baja del emisor y se guarda (igual
    // que `sync-sales-dte`). Devuelve la ruta (y, si se pidió, la dirección ya
    // firmada), o el mensaje para el cliente. La usan `factura_documento`,
    // `facturas_enviar` y la precarga de `mis_facturas`.
    //
    // Por qué tardaba (medido el 2026-10-14): de 39,152 facturas con ficha de
    // los últimos 60 días, sólo 20 tenían el PDF guardado — o sea que CASI CADA
    // apertura le pedía el PDF al emisor (1.4 s a 5.6 s medidos, 10 s en el
    // registro) y después firmaba DOS veces. Ahora: la firma de la consulta es
    // la que se devuelve (una ida menos), lo que ya se está bajando en este
    // proceso no se pide dos veces, y `mis_facturas` deja guardadas de
    // antemano las más recientes que falten.
    // deno-lint-ignore no-explicit-any
    async function documentoGuardado(f: any, formato: "pdf" | "json", firmar = false): Promise<{ ruta: string; url?: string } | { mensaje: string }> {
      if (!f?.codigo_generacion) return { mensaje: "Esta factura no tiene documento electrónico." };
      const cg = String(f.codigo_generacion).toUpperCase();
      const [a, m] = String(f.fecha).split("-");
      const ruta = `${a}/${m}/${cg}.${formato}`;
      // Firmar es la consulta por llave: si el objeto no existe, no hay firma
      // (y el error es «not found», el esperado: se baja del emisor).
      const { data: ya, error: eYa } = await admin.storage.from("sales-dte").createSignedUrl(ruta, FIRMA_DOC);
      if (ya?.signedUrl) return { ruta, url: ya.signedUrl };
      if (eYa && !/not.?found/i.test(eYa.message)) console.error("documento: no se pudo consultar el guardado:", eYa.message);
      let trabajo = enCurso.get(ruta);
      if (!trabajo) {
        trabajo = (async (): Promise<{ ruta: string } | { mensaje: string }> => {
          const origen = `${ERP_RAIZ}/downloads/dteqr_${formato}.php?codigoGeneracion=${cg}`;
          let buf: Uint8Array | null = null;
          try {
            const res = await fetch(origen, { signal: AbortSignal.timeout(30_000) });
            if (res.ok) buf = new Uint8Array(await res.arrayBuffer());
          } catch (e) { console.error("documento:", (e as Error)?.message); }
          const valido = buf && buf.byteLength > 4 && (formato === "pdf"
            ? buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46
            : (() => { try { return Boolean(JSON.parse(new TextDecoder().decode(buf!))?.identificacion?.numeroControl); } catch { return false; } })());
          if (!valido) return { mensaje: "El documento todavía no está disponible. Intenta más tarde o pídelo en la sucursal." };
          const { error: eU } = await admin.storage.from("sales-dte").upload(ruta, buf!, { contentType: formato === "pdf" ? "application/pdf" : "application/json", upsert: true });
          if (eU) throw eU;
          return { ruta };
        })().finally(() => enCurso.delete(ruta));
        enCurso.set(ruta, trabajo);
      }
      const hecho = await trabajo;
      if ("mensaje" in hecho || !firmar) return hecho;
      const { data: s, error: eS } = await admin.storage.from("sales-dte").createSignedUrl(ruta, FIRMA_DOC);
      if (eS) console.error("documento: no se firmó:", eS.message);
      return { ruta, url: s?.signedUrl };
    }

    // El PDF o el JSON de una factura: si ya está guardado, sale la firma de
    // la consulta (una sola ida al almacenamiento); si no, se baja, se guarda
    // (igual que `sync-sales-dte`) y se firma. Al bajar el PDF, el JSON de la
    // misma factura se guarda detrás, sin hacer esperar. Sólo del cliente. Una
    // muestra (`muestra-N`) usa el documento de la factura real que presta.
    if (accion === "factura_documento") {
      const formato = body?.formato === "json" ? "json" : "pdf";
      let idFactura = Number(body?.id);
      const esMuestra = String(body?.id ?? "").startsWith("muestra-");
      if (esMuestra) {
        const m = (await muestrasDe(admin, customerId, "factura")).find((x: any) => `muestra-${x.id}` === String(body.id));
        if (!m) return json({ ok: false, mensaje: "Este ejemplo no tiene documento." });
        idFactura = Number(m.documento_de) || 0;
      }
      const { data: f, error } = idFactura
        ? await admin.from("sales_invoices").select("id, fecha, codigo_generacion")
          .eq("id", idFactura).eq("customer_id", customerId).maybeSingle()
        : { data: null, error: null };
      if (error) throw error;
      // Una muestra cuya factura prestada no es de esta ficha abre el EJEMPLO
      // (ver DOC_EJEMPLO). Una factura real que no es suya sigue sin abrir.
      if (esMuestra && !f) {
        const { data: e, error: eE } = await admin.storage.from("sales-dte").createSignedUrl(DOC_EJEMPLO[formato], FIRMA_DOC);
        if (eE) console.error("factura_documento: no se firmó el ejemplo:", eE.message);
        return json(e?.signedUrl ? { ok: true, url: e.signedUrl } : { ok: false, mensaje: "Este ejemplo no tiene documento." });
      }
      const doc = await documentoGuardado(f, formato, true);
      if ("mensaje" in doc) return json({ ok: false, mensaje: doc.mensaje });
      if (formato === "pdf" && f) enSegundoPlano(documentoGuardado(f, "json"));
      return json(doc.url ? { ok: true, url: doc.url } : { ok: false, mensaje: "No se pudo preparar el documento." });
    }

    // ── Facturas por correo (2026-10-09) ─────────────────────────────────
    // `facturas_enviar` {ids, correo}: manda el PDF y el JSON de varias
    // facturas a un correo. Las facturas tienen que ser de ESTA ficha (las
    // muestras `muestra-N` de la cuenta de prueba prestan el documento de una
    // factura real de la misma ficha). Topes: 30 facturas por correo y 10
    // correos enviados por día por ficha.
    //
    // Adjuntos o enlaces: van ADJUNTOS mientras el total quepa holgado en un
    // correo (8 MB sin codificar: el proveedor acepta 40 MB ya codificados y
    // muchos buzones cortan en 10-25 MB). Si no cabe, el correo lleva enlaces
    // firmados que valen 7 días — el cliente igual recibe todo, y un correo
    // que el buzón rechaza no le sirve a nadie.
    //
    // Proveedor: Resend (como `distribucion-correo`): `RESEND_API_KEY` +
    // `CORREO_REMITENTE_CLIENTES` (o `CORREO_REMITENTE`), con el dominio
    // verificado. Sin eso contesta «todavía no está disponible» y no registra.
    //
    // Los correos usados se guardan en `app_cliente_correos` (en el servidor:
    // así siguen ahí al cambiar de teléfono). `correos_lista` los devuelve con
    // el de la ficha primero; `correo_borrar` quita uno guardado.
    const CORREO_VALIDO = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    const TOPE_FACTURAS_CORREO = 30;
    const TOPE_CORREOS_DIA = 10;
    const TOPE_CORREOS_GUARDADOS = 10;
    const limpiarCorreo = (v: unknown) => String(v ?? "").trim().toLowerCase();
    const correoOk = (c: string) => c.length <= 254 && CORREO_VALIDO.test(c);

    if (accion === "correos_lista") {
      if (!customerId) return json({ ok: true, correos: [] });
      const [{ data: c, error: eC }, { data: g, error: eG }] = await Promise.all([
        admin.from("customers").select("email").eq("id", customerId).maybeSingle(),
        admin.from("app_cliente_correos").select("correo, usado_at").eq("customer_id", customerId)
          .order("usado_at", { ascending: false }).limit(TOPE_CORREOS_GUARDADOS),
      ]);
      if (eC) throw eC;
      if (eG) throw eG;
      const ficha = limpiarCorreo(c?.email);
      const correos = [
        ...(correoOk(ficha) ? [{ correo: ficha, de_ficha: true, usado_at: null }] : []),
        // deno-lint-ignore no-explicit-any
        ...(g ?? []).filter((x: any) => x.correo !== ficha).map((x: any) => ({ correo: x.correo, de_ficha: false, usado_at: x.usado_at })),
      ];
      return json({ ok: true, correos });
    }

    if (accion === "correo_borrar") {
      if (!customerId) return json({ ok: true });
      const correo = limpiarCorreo(body?.correo);
      const { error } = await admin.from("app_cliente_correos").delete().eq("customer_id", customerId).eq("correo", correo);
      if (error) throw error;
      return json({ ok: true });
    }

    if (accion === "facturas_enviar") {
      if (!customerId) return json({ ok: false, mensaje: "Completa tu registro en una sucursal para recibir tus facturas." });
      const correo = limpiarCorreo(body?.correo);
      if (!correoOk(correo)) return json({ ok: false, mensaje: "Ese correo no parece válido. Revísalo e intenta de nuevo." });
      const ids = [...new Set((Array.isArray(body?.ids) ? body.ids : []).map((x: unknown) => String(x ?? "").trim()).filter(Boolean))] as string[];
      if (!ids.length) return json({ ok: false, mensaje: "Elige al menos una factura." });
      if (ids.length > TOPE_FACTURAS_CORREO) return json({ ok: false, mensaje: `Puedes enviar hasta ${TOPE_FACTURAS_CORREO} facturas por correo.` });

      const { count: hoyEnviados, error: eCnt } = await admin.from("app_cliente_correo_envios")
        .select("id", { count: "exact", head: true }).eq("customer_id", customerId).eq("enviado", true)
        .gte("created_at", new Date(Date.now() - 86400_000).toISOString());
      if (eCnt) throw eCnt;
      if ((hoyEnviados ?? 0) >= TOPE_CORREOS_DIA) {
        return json({ ok: false, mensaje: `Ya enviaste ${TOPE_CORREOS_DIA} correos en las últimas 24 horas. Intenta más tarde o descarga tus facturas.` });
      }
      const llave = Deno.env.get("RESEND_API_KEY");
      const remitente = Deno.env.get("CORREO_REMITENTE_CLIENTES") ?? Deno.env.get("CORREO_REMITENTE");
      if (!llave || !remitente) {
        console.error("facturas_enviar: falta RESEND_API_KEY o CORREO_REMITENTE_CLIENTES");
        return json({ ok: false, mensaje: "El envío por correo todavía no está disponible. Mientras tanto, puedes descargar tus facturas." });
      }

      // Qué factura real hay detrás de cada id (las muestras prestan una).
      const tipoDoc = (t: unknown) => {
        const s = String(t ?? "").toUpperCase();
        return s === "CCF" ? "Crédito fiscal" : s === "NC" || s === "NCR" ? "Nota de crédito" : "Factura";
      };
      const numeroDe = (c: unknown) => (c == null ? null : String(c).split("_")[0].replace(/^0+(?=\d)/, ""));
      const muestras = ids.some((i) => i.startsWith("muestra-")) ? await muestrasDe(admin, customerId, "factura") : [];
      const pedidos: { id: string; real: number; muestra: any }[] = [];
      for (const id of ids) {
        if (id.startsWith("muestra-")) {
          const m = muestras.find((x: any) => `muestra-${x.id}` === id);
          if (!m) return json({ ok: false, mensaje: "Alguna de las facturas elegidas no es de tu cuenta." });
          pedidos.push({ id, real: Number(m.documento_de) || 0, muestra: m });
        } else {
          if (!/^\d+$/.test(id)) return json({ ok: false, mensaje: "Alguna de las facturas elegidas no es de tu cuenta." });
          pedidos.push({ id, real: Number(id), muestra: null });
        }
      }
      const pedidas = [...new Set(pedidos.map((p) => p.real).filter((r) => r > 0))];
      // ≤ 30 ids únicos (`id` es la llave): la respuesta no se acerca al techo de 1000.
      const { data: fs, error: eF } = pedidas.length
        ? await admin.from("sales_invoices")
          .select("id, fecha, codigo_generacion, tipo_documento, correlativo, total")
          .in("id", pedidas).eq("customer_id", customerId)
        : { data: [], error: null };
      if (eF) throw eF;
      const porId = new Map((fs ?? []).map((f: any) => [Number(f.id), f]));
      if (pedidos.some((p) => !p.muestra && !porId.has(p.real))) return json({ ok: false, mensaje: "Alguna de las facturas elegidas no es de tu cuenta." });
      // Una muestra sin factura propia detrás va con el documento de EJEMPLO
      // (`real = 0`, ver DOC_EJEMPLO).
      for (const p of pedidos) if (p.muestra && !porId.has(p.real)) p.real = 0;
      const reales = [...new Set(pedidos.map((p) => p.real).filter((r) => r > 0))];

      // Los dos documentos de cada factura, de a 5 a la vez.
      const rutas = new Map<string, string>(); // `${id}.${formato}` → ruta
      const tareas = reales.flatMap((r) => (["pdf", "json"] as const).map((fmt) => ({ r, fmt })));
      for (let i = 0; i < tareas.length; i += 5) {
        const tanda = await Promise.all(tareas.slice(i, i + 5).map(async ({ r, fmt }) => ({ r, fmt, doc: await documentoGuardado(porId.get(r), fmt) })));
        for (const { r, fmt, doc } of tanda) {
          if ("mensaje" in doc) {
            const f = porId.get(r);
            return json({ ok: false, mensaje: `${tipoDoc(f?.tipo_documento)} N.º ${numeroDe(f?.correlativo) ?? r}: ${doc.mensaje}` });
          }
          rutas.set(`${r}.${fmt}`, doc.ruta);
        }
      }

      // Lo que ve el cliente de cada documento, y el nombre de sus archivos.
      const usados = new Set<string>();
      const renglones = pedidos.map((p) => {
        const f = porId.get(p.real);
        const tipo = p.muestra ? tipoDoc(p.muestra.tipo_documento) : tipoDoc(f.tipo_documento);
        const numero = p.muestra ? (p.muestra.numero ? String(p.muestra.numero) : null) : numeroDe(f.correlativo);
        const fechaDoc = String(p.muestra?.fecha ?? f?.fecha ?? "");
        const total = Number(p.muestra ? p.muestra.total ?? 0 : f.total ?? 0);
        let base = `${tipo.replace(/[^A-Za-z]+/g, "-").replace(/-+$/, "")}-${String(numero ?? fechaDoc).replace(/[^A-Za-z0-9-]/g, "")}`;
        for (let n = 2; usados.has(base); n++) base = `${base.replace(/_\d+$/, "")}_${n}`;
        usados.add(base);
        return { p, f, tipo, numero, fechaDoc, total, base,
          pdf: p.real ? rutas.get(`${p.real}.pdf`)! : DOC_EJEMPLO.pdf, json: p.real ? rutas.get(`${p.real}.json`)! : DOC_EJEMPLO.json };
      });

      // Adjuntos si caben; si no, enlaces de 7 días.
      const MAX_ADJUNTOS = 8 * 1024 * 1024;
      const b64 = (bytes: Uint8Array) => {
        let bin = "";
        for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return btoa(bin);
      };
      const bytesDe = new Map<string, Uint8Array>();
      let peso = 0;
      let modo: "adjuntos" | "enlaces" = "adjuntos";
      const unicas = [...new Set(renglones.flatMap((r) => [r.pdf, r.json]))];
      for (let i = 0; i < unicas.length && modo === "adjuntos"; i += 6) {
        const tanda = await Promise.all(unicas.slice(i, i + 6).map(async (ruta) => {
          const { data, error } = await admin.storage.from("sales-dte").download(ruta);
          if (error) throw error;
          return [ruta, new Uint8Array(await data.arrayBuffer())] as const;
        }));
        for (const [ruta, bytes] of tanda) { bytesDe.set(ruta, bytes); peso += bytes.byteLength; }
        if (peso > MAX_ADJUNTOS) modo = "enlaces";
      }
      const enlaces = new Map<string, string>();
      if (modo === "enlaces") {
        bytesDe.clear();
        const { data: sf, error: eSf } = await admin.storage.from("sales-dte").createSignedUrls(unicas, 7 * 86400);
        if (eSf) throw eSf;
        for (const s of sf ?? []) if (s.path && s.signedUrl && !s.error) enlaces.set(s.path, s.signedUrl);
        if (unicas.some((r) => !enlaces.has(r))) return json({ ok: false, mensaje: "No se pudieron preparar los documentos. Intenta de nuevo." });
      }

      const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
      const dinero = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const fechaLarga = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
      const uno = renglones.length === 1;
      const asunto = uno
        ? `${renglones[0].tipo}${renglones[0].numero ? ` N.º ${renglones[0].numero}` : ""} — Farmacia Salud`
        : `Tus ${renglones.length} facturas — Farmacia Salud`;
      const filasHtml = renglones.map((r) => `<tr>
<td style="padding:8px 0;border-bottom:1px solid #eef1f4">${esc(r.tipo)}${r.numero ? ` N.º ${esc(r.numero)}` : ""}<br><span style="color:#5b6675;font-size:12px">${esc(fechaLarga(r.fechaDoc))}</span></td>
<td style="padding:8px 0;border-bottom:1px solid #eef1f4;text-align:right;font-family:monospace">${esc(dinero(r.total))}${modo === "enlaces"
        ? `<br><a href="${esc(enlaces.get(r.pdf))}" style="color:#0f6e7d;font-size:12px">PDF</a> · <a href="${esc(enlaces.get(r.json))}" style="color:#0f6e7d;font-size:12px">JSON</a>` : ""}</td></tr>`).join("");
      const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f6f8;font-family:Arial,Helvetica,sans-serif;color:#1c2430">
<table role="presentation" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:12px;padding:24px" width="100%"><tr><td>
<p style="margin:0 0 4px;font-size:13px;color:#5b6675">Farmacia Salud</p>
<h1 style="margin:0 0 16px;font-size:20px">${uno ? "Tu documento electrónico" : "Tus documentos electrónicos"}</h1>
<p style="margin:0 0 16px;font-size:14px">${modo === "adjuntos"
        ? `Te enviamos ${uno ? "tu documento" : "tus documentos"} desde la app Puntos Salud. Cada uno va adjunto en PDF (para ver o imprimir) y en JSON (el archivo electrónico).`
        : "Te enviamos tus documentos desde la app Puntos Salud. Como son muchos para adjuntarlos, aquí tienes los enlaces para descargarlos: valen 7 días."}</p>
<table role="presentation" width="100%" style="border-collapse:collapse;font-size:13px">${filasHtml}</table>
<p style="margin:16px 0 0;font-size:12px;color:#8a94a3">Si no pediste este correo, puedes ignorarlo.</p>
</td></tr></table></body></html>`;
      const attachments = modo === "adjuntos"
        ? renglones.flatMap((r) => [
          { filename: `${r.base}.pdf`, content: b64(bytesDe.get(r.pdf)!) },
          { filename: `${r.base}.json`, content: b64(bytesDe.get(r.json)!) },
        ])
        : undefined;

      // Se anota ANTES de mandar: si el registro falla, no sale nada.
      const { data: envio, error: eIns } = await admin.from("app_cliente_correo_envios").insert({
        customer_id: customerId, correo, facturas: ids, cantidad: ids.length, modo,
      }).select("id").single();
      if (eIns) throw eIns;

      const huella = (await sha256(`${customerId}|${correo}|${[...ids].sort().join(",")}`)).slice(0, 24);
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${llave}`, "Content-Type": "application/json", "Idempotency-Key": `facturas-${huella}-${Math.floor(Date.now() / 60_000)}` },
        body: JSON.stringify({ from: remitente, to: [correo], subject: asunto, html, attachments }),
        signal: AbortSignal.timeout(45_000),
      }).catch((e) => ({ ok: false, status: 0, text: async () => (e as Error).message }) as unknown as Response);
      const texto = await r.text();
      let proveedorId: string | null = null;
      if (r.ok) { try { proveedorId = JSON.parse(texto).id ?? null; } catch { /* sin id */ } }
      const { error: eUpd } = await admin.from("app_cliente_correo_envios")
        .update({ enviado: r.ok, proveedor_id: proveedorId, error: r.ok ? null : `${r.status}: ${texto.slice(0, 300)}` })
        .eq("id", envio.id);
      if (eUpd) console.error("facturas_enviar: no se anotó el resultado:", eUpd.message);
      if (!r.ok) {
        console.error("facturas_enviar:", r.status, texto.slice(0, 300));
        return json({ ok: false, mensaje: "No se pudo enviar el correo. Intenta de nuevo en un rato." });
      }

      // El correo queda guardado para la próxima vez (tope 10 por ficha), y el
      // registro de envíos de esta ficha se purga a los 365 días.
      const { error: eG } = await admin.from("app_cliente_correos")
        .upsert({ customer_id: customerId, correo, usado_at: new Date().toISOString() }, { onConflict: "customer_id,correo" });
      if (eG) console.error("facturas_enviar: no se guardó el correo:", eG.message);
      else {
        const { data: viejos, error: eV } = await admin.from("app_cliente_correos").select("id").eq("customer_id", customerId)
          .order("usado_at", { ascending: false }).range(TOPE_CORREOS_GUARDADOS, TOPE_CORREOS_GUARDADOS + 50);
        if (eV) console.error("facturas_enviar: no se leyeron los guardados:", eV.message);
        else if (viejos?.length) {
          const { error: eB } = await admin.from("app_cliente_correos").delete().in("id", viejos.map((v: any) => v.id));
          if (eB) console.error("facturas_enviar: no se recortaron los guardados:", eB.message);
        }
      }
      const { error: ePurga } = await admin.from("app_cliente_correo_envios").delete().eq("customer_id", customerId)
        .lt("created_at", new Date(Date.now() - 365 * 86400_000).toISOString());
      if (ePurga) console.error("facturas_enviar: no se purgó el registro:", ePurga.message);

      return json({ ok: true, enviado: true, correo, cantidad: ids.length, modo });
    }

    // ── Modo de prueba: avisos de muestra al teléfono (2026-10-07) ───────
    // Sólo la cuenta de prueba. Manda el aviso de verdad (bandeja + push) para
    // ver la notificación y la pantalla que abre.
    if (accion === "prueba_aviso") {
      // Sin ficha no hay cuenta de prueba: `esDePrueba(null)` filtraba `customer_id=eq.null`,
      // que la base rechaza, y la acción contestaba 500 en vez de este mensaje.
      if (!customerId || !(await esDePrueba(customerId))) return json({ ok: false, mensaje: "Sólo en la cuenta de prueba." });
      const TIPOS: Record<string, { tipo: string; titulo: string; cuerpo: string; url: string; cuerpoPublico?: string }> = {
        cumpleanos: { tipo: "cumpleanos", titulo: "¡Feliz cumpleaños! 🎂", cuerpo: "Te regalamos puntos para celebrar. Ábrela y míralos.", url: "/puntos?cumple=1" },
        puntos: { tipo: "ganado", titulo: "Ganaste 25 puntos", cuerpo: "Gracias por tu compra. Mira tu saldo en la app.", url: "/puntos" },
        cupon: { tipo: "ganado", titulo: "Tu cupón del mes 🎟️", cuerpo: "Ya llegó: ráspalo en la app para descubrir cuánto ganaste.", url: "/puntos" },
        nivel: { tipo: "nivel", titulo: "¡Subiste de nivel! 👑", cuerpo: "Desde ahora ganas más puntos con cada compra.", url: "/puntos?nivel=1" },
        // Mayoreo (2026-10-09): la pantalla se ve con el rango de prueba elegido en Cuenta.
        rango: { tipo: "mayoreo", titulo: "¡Subiste a Rubí! 💎", cuerpo: "Tu compra promedio de los últimos 3 meses subió tu rango de mayoreo. Mira tus beneficios.", url: "/puntos?rango=1" },
        precio: { tipo: "mayoreo", titulo: "Ahora tienes precio Mayoreo Plus 🏷️", cuerpo: "Desde hoy pagas a precio Mayoreo Plus en todas las sucursales.", url: "/puntos?precio=1" },
        mayoreo: { tipo: "mayoreo", titulo: "¡Bienvenido a precio de mayoreo! 💎", cuerpo: "Te aprobamos como cliente de mayoreo. Mira tu precio y tu rango.", url: "/puntos?mayoreo=1" },
        restado: { tipo: "restado", titulo: "Usaste 500 puntos 💳", cuerpo: "Ahorraste $5.00 en Salud 1. Te quedan 1,200 puntos.", url: "/puntos" },
        // Con un producto de muestra (2026-10-15): para comprobar que bloqueado
        // no se ve y desbloqueado sí (_shared/avisoPrivado.ts).
        tratamiento: { tipo: "tratamiento", titulo: "¿Ya te toca otra vez? 💊", cuerpo: "Se te está por acabar Losartan 50 mg. Resérvalo y lo tenemos listo.", cuerpoPublico: "Resérvalo y lo tenemos listo. Toca para ver cuál.", url: "/tratamientos" },
        reserva: { tipo: "reserva", titulo: "Tu reserva está lista en Salud 1 🛍️", cuerpo: "Ibuprofeno 400 mg te espera. Pasa a retirarlo antes de mañana a las 6:00 p. m.", cuerpoPublico: "Pasa a retirarla antes de mañana a las 6:00 p. m.", url: "/reservas" },
        // Mis créditos (2026-10-15): el mismo texto que manda avisos-clientes, sin montos.
        credito: { tipo: "credito", titulo: "Tienes un crédito vencido", cuerpo: "Toca para ver el detalle. ¿Dudas? Escríbenos por el chat de la app.", url: "/creditos" },
      };
      const a = TIPOS[String(body?.tipo ?? "")];
      if (!a) return json({ ok: false, mensaje: "Tipo de aviso desconocido." });
      const { error: eA } = await admin.from("app_cliente_avisos").insert({ customer_id: customerId, tipo: a.tipo, ref: `prueba:${Date.now()}`,
        titulo: a.titulo, cuerpo: a.cuerpo, url: a.url, enviado: true });
      if (eA) throw eA;
      const { data: sesiones, error: eS } = await admin.from("app_cliente_sesiones").select("push_token, plataforma, avisos_formato")
        .eq("customer_id", customerId).is("revocada_at", null).eq("acepta_avisos", true).not("push_token", "is", null);
      if (eS) throw eS;
      const tokens = (sesiones ?? []) as { push_token: string; plataforma: string | null; avisos_formato: number | null }[];
      if (!tokens.length) return json({ ok: false, mensaje: "Activa los avisos en Cuenta para recibirlo." });
      // Armado igual que el aviso real: lo que nombra un producto no se lee bloqueado.
      // Teléfono y navegador (_shared/pushClientes.ts).
      const res = await enviarPushClientes(tokens.map((t) => mensajePush(a, t.push_token, t.plataforma, t.avisos_formato) as MensajeExpo));
      return json({ ok: res.some((x) => x.ok), enviados: res.filter((x) => x.ok).length });
    }

    // Los datos fiscales de la ficha, para pedir un crédito fiscal: si están
    // completos la app sólo los muestra; si falta algo, los pide.
    if (accion === "mis_datos_fiscales") {
      // Si guardó los de su empresa en «Mis datos», valen ésos.
      const [{ data: c, error }, { data: k, error: eK }] = await Promise.all([
        admin.from("customers").select("name, nit, nrc, giro, direccion").eq("id", customerId).maybeSingle(),
        admin.from("app_cliente_contribuyente").select("nombre, nit, nrc, giro, direccion").eq("customer_id", customerId).maybeSingle(),
      ]);
      if (error || eK) throw error ?? eK;
      const datos = k ?? { nombre: c?.name ?? "", nit: c?.nit ?? "", nrc: c?.nrc ?? "", giro: c?.giro ?? "", direccion: c?.direccion ?? "" };
      return json({ ok: true, completos: validarFiscales(datos).ok, datos });
    }

    // ── «Mis datos» (2026-12-22) ───────────────────────────────────────────
    // Lo que el cliente cambia de su propia ficha. Salvo `giros_buscar` (un
    // catálogo), ninguna está en CON_CODIGO ni en SIN_DUI_VISTO: piden la sesión completa y el DUI visto, y la base lo
    // vuelve a comprobar (`app_datos_puerta`). La base también pone los topes,
    // escribe el historial y deja el cambio en la cola de la caja.
    if (["mis_datos", "giros_buscar", "guardar_nacimiento", "guardar_contribuyente", "cambiar_telefono"].includes(accion)) {
      if (!customerId) return json(DATOS_NO.sin_ficha);
      // deno-lint-ignore no-explicit-any
      const no = (x: any) => json({ ...(DATOS_NO[x?.motivo] ?? { ok: false, motivo: "datos", mensaje: "No se pudo guardar. Intenta de nuevo." }),
        ...(x?.desde ? { desde: x.desde } : {}) }, x?.motivo === "muchos_intentos" ? 429 : x?.motivo === "sin_sesion" ? 401 : x?.motivo === "dui_por_confirmar" ? 403 : 200);
      const leer = async () => {
        const [ficha, empresa, dTel, dNac] = await Promise.all([
          admin.from("customers").select("name, dui, nit, nrc, giro, direccion, departamento, municipio, distrito, phone, fecha_nacimiento").eq("id", customerId).single(),
          admin.from("app_cliente_contribuyente").select("nombre, nit, nrc, giro, direccion, departamento, municipio, distrito").eq("customer_id", customerId).maybeSingle(),
          admin.rpc("app_datos_desde", { p_customer: customerId, p_dato: "telefono" }),
          admin.rpc("app_datos_desde", { p_customer: customerId, p_dato: "nacimiento" }),
        ]);
        const e = ficha.error ?? empresa.error ?? dTel.error ?? dNac.error;
        if (e) throw e;
        const c = ficha.data!;
        // Con NRC en la ficha, el contribuyente es la misma persona.
        const contribuyente = empresa.data ?? (String(c.nrc ?? "").trim() ? {
          nombre: c.name, nit: c.nit, nrc: c.nrc, giro: c.giro, direccion: c.direccion,
          departamento: c.departamento, municipio: c.municipio, distrito: c.distrito } : null);
        const conDocumento = !!limpiarDoc(c.dui || c.nit);
        return { ok: true, nombre: c.name, documento: enmascararDoc(c.dui || c.nit), telefono: enmascararTel(c.phone),
          fecha_nacimiento: c.fecha_nacimiento, contribuyente,
          puede: { telefono: conDocumento && !dTel.data, telefono_desde: dTel.data ?? null,
            fecha_nacimiento: !c.fecha_nacimiento || !dNac.data, fecha_desde: c.fecha_nacimiento ? dNac.data ?? null : null } };
      };

      if (accion === "mis_datos") return json(await leer());

      if (accion === "giros_buscar") {
        const { data, error } = await admin.rpc("app_datos_giros", { p_texto: String(body?.texto ?? "").slice(0, 80) });
        if (error) throw error;
        return json({ ok: true, giros: data ?? [] });
      }

      if (accion === "guardar_nacimiento") {
        const fecha = fechaDeNacimiento(body?.fecha_nacimiento);
        if (!fecha) return json({ ok: false, motivo: "datos", mensaje: "Revisa tu fecha de nacimiento." });
        const { data, error } = await admin.rpc("app_datos_nacimiento", { p_customer: customerId, p_sesion: ses.id, p_fecha: fecha });
        if (error) throw error;
        if (!data?.ok) return no(data?.motivo === "limite" ? { ...data, motivo: "limite_nacimiento" } : data);
        return json({ ok: true, fecha_nacimiento: fecha });
      }

      if (accion === "guardar_contribuyente") {
        const v = validarFiscales(body?.datos_fiscales);
        if (!v.ok) return json({ ok: false, motivo: "datos", mensaje: v.mensaje });
        const ubicacion = traeUbicacion(body) ? ubicacionDeCodigos(body?.departamento, body?.municipio, body?.distrito) : null;
        if (traeUbicacion(body) && !ubicacion) return json(DATOS_NO.distrito);
        const { data, error } = await admin.rpc("app_datos_contribuyente", { p_customer: customerId, p_sesion: ses.id, p: { ...v.datos, ...ubicacion } });
        if (error) throw error;
        if (!data?.ok) return no(data);
        return json({ ok: true, contribuyente: (await leer()).contribuyente });
      }

      // cambiar_telefono
      const tel = telSV(body?.telefono);
      if (!telValido(tel)) return json(TEL_MALO);
      if (telSV(body?.telefono_repetido) !== tel) return json(DATOS_NO.no_coinciden);
      const idDisp = idDispositivo(body?.id_dispositivo);
      const cambiar = async (soloRevisar: boolean) => {
        const { data, error } = await admin.rpc("app_datos_telefono", { p_customer: customerId, p_sesion: ses.id, p_telefono: tel, p_dispositivo: idDisp, p_solo_revisar: soloRevisar });
        if (error) throw error;
        return data;
      };
      // Con el código en «exigir», primero se prueba que el número nuevo es suyo.
      // Las cuentas de muestra (el revisor de las tiendas) no reciben WhatsApp.
      // Al revés que al entrar: si no se puede mandar el código, no se cambia.
      let probado = false;
      if (await exigeCodigoWhatsapp(customerId, true) && !(await tieneMuestras(customerId))) {
        if (!whatsappListo()) return json(DATOS_NO.sin_codigo);
        const reto = String(body?.reto ?? "");
        if (!reto) {
          const rev = await cambiar(true);
          if (!rev?.ok) return no(rev);
          // Los códigos van a un número que puede ser de otro: pocos al día (`mandarCodigo`).
          return await mandarCodigo(customerId, tel, { cambio_telefono: tel, sesion: ses.id },
            "Ese número no recibe WhatsApp y ahí te llegan los códigos. Escribe un número de celular.");
        }
        const codigo = String(body?.codigo ?? "").replace(/\D/g, "");
        if (!/^[0-9a-f-]{36}$/.test(reto) || codigo.length !== 6 || !idDisp) return json(DATOS_NO.codigo_incompleto);
        const { data: filas, error } = await admin.rpc("app_cliente_codigo_intento", { p_id: reto, p_dispositivo: idDisp });
        if (error) throw error;
        const fila = Array.isArray(filas) ? filas[0] : null;
        // El reto tiene que ser de ESTE cambio: la misma ficha, sesión y número.
        if (!fila || Number(fila.customer_id) !== customerId || fila.al_verificar?.cambio_telefono !== tel
          || fila.al_verificar?.sesion !== ses.id) return json(DATOS_NO.codigo_vencido);
        if (await sha256(`${reto}:${codigo}`) !== fila.codigo_hash) return json(fila.intentos >= 5 ? DATOS_NO.codigo_vencido : DATOS_NO.codigo);
        const { data: usado, error: eU } = await admin.from("app_cliente_codigos_entrada")
          .update({ usado_at: new Date().toISOString() }).eq("id", reto).is("usado_at", null).select("id");
        if (eU) throw eU;
        if (!usado?.length) return json(DATOS_NO.codigo_vencido);
        probado = true;
      }
      const hecho = await cambiar(false);
      if (!hecho?.ok) return no(hecho);
      if (idDisp) await anotarDispositivo(customerId, idDisp, probado ? "whatsapp" : "conocido");
      // El aviso sale a los teléfonos que se acaban de cerrar. Si falla, el
      // cambio ya está hecho y al abrir la app lo dice igual (`CIERRES`).
      const aviso = { tipo: "cuenta", titulo: "Cambiaste tu número", cuerpo: "Si no fuiste tú, avísanos.", url: "/" };
      // deno-lint-ignore no-explicit-any
      const destinos = (hecho.avisar ?? []) as any[];
      if (destinos.length) {
        try {
          await enviarPushClientes(destinos.map((t) => mensajePush(aviso, t.push_token, t.plataforma, t.avisos_formato) as MensajeExpo));
        } catch (e) { console.error("cambiar_telefono: no salió el aviso:", (e as Error).message); }
      }
      const { error: eAv } = await admin.from("app_cliente_avisos").insert({ customer_id: customerId, tipo: "cuenta", ref: `telefono:${Date.now()}`,
        titulo: aviso.titulo, cuerpo: aviso.cuerpo, url: aviso.url, enviado: true });
      if (eAv) console.error("cambiar_telefono: no se anotó el aviso:", eAv.message);
      return json({ ok: true, telefono: enmascararTel(tel), sesiones_cerradas: hecho.cerradas ?? 0 });
    }

    if (accion === "reservar_carrito") {
      const terminos = await terminosVigentes();
      if (body?.acepta_terminos !== terminos.version) {
        return json({ ok: false, motivo: "terminos", mensaje: "Acepta las condiciones de la reserva para continuar." });
      }
      const branchId = Number(body?.branch_id);
      // deno-lint-ignore no-explicit-any
      const items = (Array.isArray(body?.items) ? body.items : []).map((x: any) => ({
        id: Number(x?.producto_id), factor: Number(x?.factor) || 1, cantidad: Math.trunc(Number(x?.cantidad)),
      })).filter((x: any) => Number.isInteger(x.id) && x.id > 0);
      if (!items.length || items.length > 10) return json({ ok: false, mensaje: "El carrito puede tener de 1 a 10 productos." });
      // Documento: consumidor final o crédito fiscal (con sus datos validados).
      const documento = body?.documento === "credito_fiscal" ? "credito_fiscal" : "consumidor_final";
      let datosFiscales = null;
      if (documento === "credito_fiscal") {
        const v = validarFiscales(body?.datos_fiscales);
        if (!v.ok) return json({ ok: false, motivo: "fiscales", mensaje: v.mensaje });
        datosFiscales = v.datos;
      }
      const pagoEnLinea = body?.pago === "en_linea";
      // A domicilio (2026-10-07): sale de la sucursal elegida, con dirección.
      const aDomicilio = body?.entrega === "domicilio";
      const direccion = aDomicilio ? String(body?.direccion ?? "").replace(/\s+/g, " ").trim().slice(0, 300) : null;
      const envioCfg = aDomicilio ? await ajustesEnvio() : null;
      if (aDomicilio && !envioCfg?.activo) return json({ ok: false, mensaje: "La entrega a domicilio no está disponible ahora." });
      if (aDomicilio && (direccion ?? "").length < 10) return json({ ok: false, motivo: "direccion", mensaje: "Escribe la dirección completa, con una referencia." });
      // Sin existencia en esa sala no se cobra (2026-10-07): se envía para que
      // la sucursal confirme, y se paga al retirar.
      // (2026-10-19) Con lo DISPONIBLE —existencia menos lo apartado por otras
      // reservas—, en unidades, y alcanzando para lo que se pide (antes bastaba
      // con que hubiera una).
      if (pagoEnLinea) {
        const idsP = [...new Set<number>(items.map((x: any) => x.id))];
        const disp = await unidadesPorSala(admin, idsP);
        const pide = new Map<number, number>();
        for (const x of items) pide.set(x.id, (pide.get(x.id) ?? 0) + Math.max(1, x.cantidad) * Math.max(1, x.factor));
        if ([...pide.entries()].some(([id, u]) => (disp.get(id)?.get(branchId) ?? 0) < u)) {
          return json({ ok: false, motivo: "sin_existencia", mensaje: "Esa sucursal no tiene todo lo que pides: envía el pedido para que lo confirmen y pagas al retirar." });
        }
      }
      if (items.some((x: any) => !(x.cantidad >= 1 && x.cantidad <= TOPE_ALCANCE))) return json({ ok: false, mensaje: "Revisa las cantidades del carrito." });
      const { data: sala, error: eSala } = await farmaciaParaCliente(admin, branchId);
      if (eSala) throw eSala;
      if (!sala) return json({ ok: false, mensaje: "Elige la sucursal donde vas a retirar." });
      const ids = [...new Set<number>(items.map((x: any) => x.id))];
      const [{ data: prods, error: eP }, { data: precios, error: ePr }, { data: ocultos, error: eO }, condPrecio, rxC] = await Promise.all([
        admin.from("products").select("id, nombre, activo, oculto_en_ventas").in("id", ids),
        // Los precios por la MISMA función que el catálogo (2026-10-19): antes
        // se leía `product_precios` y la regla se repetía acá, y no coincidía
        // con lo que la app mostraba cuando el VIP era más alto que la viñeta.
        admin.rpc("app_precios_para_cobro", { p_ids: ids }),
        admin.from("app_catalogo_ocultos").select("product_id").in("product_id", ids),
        condicionDePrecio(false),
        bajoReceta(admin, ids),
      ]);
      if (eP) throw eP;
      if (ePr) throw ePr;
      if (eO) throw eO;
      const oculto = new Set((ocultos ?? []).map((o: any) => Number(o.product_id)));
      const porId = new Map((prods ?? []).map((p: any) => [Number(p.id), p]));
      // Bajo receta (2026-10-12): si UN producto la pide, TODO el pedido nace
      // «en revisión» y no se cobra hasta que la sucursal apruebe la receta.
      // Si la rechaza (2026-10-19), sólo se cancelan los renglones bajo receta
      // y lo demás sigue (`reserva_receta_decidir`).
      const conReceta = ids.some((id: number) => rxC.has(id));
      const filas = [];
      for (const x of items) {
        const p: any = porId.get(x.id);
        if (!p || p.activo === false || p.oculto_en_ventas || oculto.has(x.id)) return json({ ok: false, mensaje: "Un producto del carrito ya no está en el catálogo. Quítalo e intenta de nuevo." });
        // La presentación de ese factor: una sola por (producto, factor), la de
        // mayor viñeta — la elige `app_precios_para_cobro` igual que el catálogo.
        const deEse = ((precios ?? []) as any[]).filter((q: any) => Number(q.product_id) === x.id);
        const pr: any = deEse.find((q: any) => (Number(q.factor) || 1) === x.factor);
        if (!pr) return json({ ok: false, mensaje: `«${p.nombre}» cambió de presentación. Quítalo y agrégalo de nuevo.` });
        // ¿Es la caja (la presentación de mayor factor)? Sólo ahí vale el mayoreo.
        const esCaja = x.factor === factorMayor(deEse);
        const vineta = Number(pr.vineta);
        const vip = pr.vip == null ? null : Number(pr.vip);
        // Mayoreo: el precio y la lista salen de `precioDeLista`, el mismo que
        // usa el catálogo. Decide el servidor, nunca el precio que mande la app.
        const lp = esCaja ? precioDeLista(condPrecio.clave, pr.precio_mayoreo, pr.precio_plus) : { precio: null, lista: null };
        filas.push({
          customer_id: customerId, branch_id: branchId, producto_id: x.id,
          producto_nombre: `${p.nombre}${pr.tipo ? ` · ${pr.tipo}` : ""}`.slice(0, 200),
          cantidad: x.cantidad, factor: Math.max(1, x.factor), precio_unitario: lp.precio ?? vip ?? vineta, precio_normal: vineta, terminos_version: terminos.version,
          // Para que la sala facture con la misma lista que se cobró (2026-10-19).
          lista_precio: lp.lista,
          documento, datos_fiscales: datosFiscales,
          entrega: aDomicilio ? "domicilio" : "retiro", direccion_entrega: direccion,
          ...(conReceta ? { estado: "en_revision" } : {}),
        });
      }
      const { data: suyas, error: eR } = await admin.from("app_reservas").select("id, estado, cerrada_at, pedido, vencida_motivo, pago_estado, anticipo")
        .eq("customer_id", customerId).or(`estado.in.(en_revision,pendiente,lista),and(estado.eq.vencida,cerrada_at.gte.${new Date(Date.now() - 60 * 86400_000).toISOString()})`);
      if (eR) throw eR;
      // Sólo las SIN PAGAR cuentan para el tope de 3 (2026-10-19, decisión del
      // usuario): una pagada no aparta nada que el cliente no haya pagado.
      // Reglamento v2 (3.7): las que tienen CUALQUIER pago —también un
      // anticipo— no tienen límite; antes sólo las pagadas completas.
      const v2 = terminos === TERMINOS_RESERVA_V2;
      const conPago = (r: any) => r.pago_estado === "pagado" || (v2 && (r.pago_estado === "anticipo" || Number(r.anticipo ?? 0) > 0.004));
      const activas = new Set((suyas ?? []).filter((r: any) => ["en_revision", "pendiente", "lista"].includes(r.estado) && !conPago(r)).map((r: any) => r.pedido ?? `r${r.id}`)).size;
      const hasta = bloqueoPorVencidas((suyas ?? []).filter(vencidaDelCliente), v2);
      // v2 (3.7): el bloqueo es sólo para reservar SIN pago. Toda reserva de
      // la app nace sin pago (el cobro en línea llega después: H5), así que
      // acá sigue frenando, y el mensaje dice cómo reservar igual.
      if (hasta) return json({ ok: false, mensaje: v2
        ? `Dejaste vencer 3 reservas sin retirarlas: hasta el ${fechaCorta(hasta)} no puedes reservar sin pago. Puedes reservar en la sucursal dejando un anticipo.`
        : "Tienes 3 reservas que no se retiraron este mes. Podrás reservar de nuevo en 30 días." });
      // H5 (auditoría 2026-10-21): el tope cuenta igual cuando el cliente PIDE
      // pagar en línea. Las filas se insertan antes del cobro y apartan
      // existencia aunque nunca se pague; «sin pagar» es el estado, no la intención.
      if (activas >= 3) return json({ ok: false, mensaje: "Ya tienes 3 reservas sin pagar. Págalas, retíralas o cancela una para reservar otra." });
      const ABC = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
      const pedido = "P-" + Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => ABC[n % ABC.length]).join("");
      const subtotal = Math.round(filas.reduce((s, f) => s + f.precio_unitario * f.cantidad, 0) * 100) / 100;
      const envio = aDomicilio && envioCfg ? costoDeEnvio(envioCfg, subtotal) : 0;
      const total = Math.round((subtotal + envio) * 100) / 100;
      // Pagar en línea (2026-11-30, decisión del usuario): el pedido NO se crea
      // antes de pagar. Viaja como borrador en la fila del cobro y nace cuando
      // n1co aprueba el pago (`n1co-pagos`) o cuando la persona, sin haber
      // pagado, elige pagar en la sucursal (`pedido_a_sucursal`). Mientras
      // tanto la sala no ve nada y no se aparta nada. Si n1co no crea el enlace,
      // `pago` va en null y la app ofrece pagar en la sucursal.
      if (pagoEnLinea && !conReceta && total > 0 && pasarelaLista(customerId)) {
        const items = filas.map((f) => ({ nombre: f.producto_nombre, precio: f.precio_unitario, cantidad: f.cantidad }));
        if (envio > 0) items.push({ nombre: "Envío a domicilio", precio: envio, cantidad: 1 });
        const pago = await enlaceDePago({
          pedido, total, branchId, descripcion: `${filas.length} productos`, reservas: [],
          borrador: filas.map((f) => ({ ...f, pedido, costo_envio: envio })), items,
        });
        return json({ ok: true, pedido, reservas: [], total, envio, pago, receta: false, por_pagar: true });
      }
      const { data: nuevas, error: eI } = await admin.from("app_reservas").insert(filas.map((f) => ({ ...f, pedido, costo_envio: envio }))).select("id");
      if (eI) throw eI;
      // Pagar en línea: UN cobro por todo el pedido. Si n1co no responde, el
      // pedido queda igual (se paga al retirar o luego desde Mis reservas).
      let pago = null;
      if (pagoEnLinea && !conReceta && total > 0) pago = await enlaceDePago({ pedido, total, branchId, descripcion: `${filas.length} productos`, reservas: (nuevas ?? []).map((n: any) => Number(n.id)) });
      // `reservas[0]` es la que se usa para subir la receta de todo el pedido.
      return json({ ok: true, pedido, reservas: (nuevas ?? []).map((n: any) => n.id), total, envio, pago, receta: conReceta });
    }

    // No pagó en línea y elige pagar en la sucursal (2026-11-30): ahí recién
    // nace el pedido, sin pagar, con lo que se validó al armarlo. Si después
    // llega el pago de ese mismo enlace, lo paga como a cualquier pedido.
    if (accion === "pedido_a_sucursal") {
      const pedidoB = String(body?.pedido ?? "").slice(0, 20);
      if (!customerId || !/^P-[A-Z0-9]{6}$/.test(pedidoB)) return json({ ok: false, mensaje: "No encontramos ese pedido." });
      const { data: cobros, error: eB } = await admin.from("app_reservas_pagos").select("id")
        .eq("pedido", pedidoB).eq("customer_id", customerId).not("borrador", "is", null)
        .order("created_at", { ascending: false }).limit(1);
      if (eB) throw eB;
      if (!cobros?.length) return json({ ok: false, mensaje: "No encontramos ese pedido. Revisa tu carrito e intenta de nuevo." });
      const { data: hecho, error: eH } = await admin.rpc("app_pedido_de_borrador", { p_pago_id: Number(cobros[0].id) });
      if (eH) throw eH;
      if (!hecho?.ok) return json({ ok: false, mensaje: "No pudimos reservar tu pedido. Intenta de nuevo." });
      return json({ ok: true, pedido: pedidoB, reservas: hecho.reservas ?? [] });
    }

    // Las compras que hizo sin cuenta, a su cuenta. Con el token de cada
    // una Y el mismo DUI: las de otra persona se quedan en el teléfono. Se
    // devuelven los tokens unidos, para que la app sepa cuáles quitar.
    if (accion === "invitado_ligar") {
      const tokens = (Array.isArray(body?.tokens) ? body.tokens : []).filter((t: unknown) => typeof t === "string" && /^[0-9a-f]{64}$/.test(t)).slice(0, 20);
      if (!customerId || !tokens.length) return json({ ok: true, ligadas: [] });
      const { data, error } = await admin.rpc("invitado_ligar", { p_customer: customerId, p_tokens: tokens });
      if (error) throw error;
      return json({ ok: true, ligadas: data ?? [] });
    }

    if (accion === "cancelar_reserva") {
      // Reglamento v4 (2026-10-22): el cliente cancela lo que ve en la app,
      // también lo apartado en la sucursal o lo pagado. Lo pagado queda a
      // favor y la sala recibe el aviso (`reserva_cancelar_por_cliente`).
      const { data, error } = await admin.rpc("reserva_cancelar_por_cliente", { p_id: Number(body?.id), p_customer: customerId });
      if (error) throw error;
      return json(data);
    }

    // ── La prórroga única, pedida desde la app (reglamento v4, 7.2) ───────
    if (accion === "prorrogar_reserva") {
      const { data, error } = await admin.rpc("reserva_prorrogar_por_cliente", { p_id: Number(body?.id), p_customer: customerId });
      if (error) throw error;
      return json(data);
    }
    if (accion === "prorrogar_encargo") {
      const { data, error } = await admin.rpc("encargo_prorrogar_por_cliente", { p_id: Number(body?.id), p_customer: customerId });
      if (error) throw error;
      return json(data);
    }
    // Reglamento v2, cláusula 6.4 (2026-10-30): la prórroga se PIDE con los
    // días y el motivo; la autoriza Talento Humano o Supervisión de ventas y
    // el cliente recibe el aviso. La base valida dueño, estado y que sea una.
    if (accion === "pedir_prorroga") {
      const tipo = body?.tipo === "encargo" ? "encargo" : "reserva";
      const dias = Number(body?.dias);
      const motivo = String(body?.motivo ?? "").trim().slice(0, 300);
      if (!Number.isInteger(dias) || dias < 1 || dias > 365) return json({ ok: false, mensaje: "Indica cuántos días necesitas (de 1 a 365)." });
      if (motivo.length < 3) return json({ ok: false, mensaje: "Cuéntanos brevemente por qué necesitas más tiempo." });
      const ids = (Array.isArray(body?.ids) ? body.ids : [body?.id]).map(Number).filter((n: number) => Number.isFinite(n) && n > 0).slice(0, 50);
      if (!ids.length) return json({ ok: false, mensaje: "No encontramos la reserva." });
      for (const id of ids) {
        const { data, error } = await admin.rpc("prorroga_pedir_por_cliente", { p_tipo: tipo, p_id: id, p_customer: customerId, p_dias: dias, p_motivo: motivo });
        if (error) throw error;
        if (!data?.ok) return json(data);
      }
      return json({ ok: true, mensaje: "Pedimos tu prórroga. Te avisamos cuando la sucursal la revise; mientras tanto, tu reserva sigue separada." });
    }

    // ── Pagar una reserva en línea, con n1co (2026-10-07) ────────────────
    // Crea un enlace de pago de UN cobro con el total de la reserva —calculado
    // acá, nunca el que mande la app— y devuelve su URL. La app la abre en una
    // hoja del navegador; el pago se confirma en `n1co-pagos`, que es la
    // única que marca «pagado». Se puede pagar apenas reservada o ya lista.
    // ¿Alcanza la existencia para cobrar estos renglones? (2026-10-19,
    // decisión 5). Lo apartado se reparte por ORDEN DE LLEGADA: una reserva
    // cuenta con lo que queda después de las abiertas más viejas de esa sala y
    // producto. Las ya «listas» no se miran: la sala ya las tiene separadas.
    // Devuelve los nombres que no alcanzan (vacío = se puede cobrar).
    // deno-lint-ignore no-explicit-any
    const sinExistenciaParaCobrar = async (mias: any[]): Promise<string[]> => {
      const porMirar = mias.filter((m) => m.estado === "pendiente" && m.pago_estado !== "pagado");
      if (!porMirar.length) return [];
      const branch = Number(porMirar[0].branch_id);
      const prods = [...new Set(porMirar.map((m) => Number(m.producto_id)))];
      const [ex, { data: cola, error: eCola }] = await Promise.all([
        existenciasNetas(admin, prods),
        admin.from("app_reservas").select("id, producto_id, cantidad, factor, created_at").limit(500) // tope deliberado: abiertas de una sala
          .eq("branch_id", branch).in("producto_id", prods).in("estado", ["en_revision", "pendiente", "lista"])
          .order("created_at", { ascending: true }).order("id", { ascending: true }),
      ]);
      if (eCola) throw eCola;
      const existencia = new Map(ex.filter((x) => x.branch_id === branch).map((x) => [x.product_id, x.existencia]));
      const acumulado = new Map<number, number>();
      const hasta = new Map<number, number>();
      for (const c of cola ?? []) {
        const pid = Number(c.producto_id);
        acumulado.set(pid, (acumulado.get(pid) ?? 0) + Number(c.cantidad) * Math.max(1, Number(c.factor) || 1));
        hasta.set(Number(c.id), acumulado.get(pid)!);
      }
      return porMirar.filter((m) => (hasta.get(Number(m.id)) ?? Infinity) > (existencia.get(Number(m.producto_id)) ?? 0))
        .map((m) => String(m.producto_nombre ?? "un producto"));
    };
    const SIN_EXISTENCIA_PAGO = (nombres: string[]) => ({
      ok: false, motivo: "sin_existencia",
      mensaje: `La sucursal todavía no confirma que tenga ${nombres.slice(0, 2).join(" y ")}. Podrás pagar cuando la aparte, o paga al retirar.`,
    });
    if (accion === "pagar_reserva") {
      const { data: r, error } = await admin.from("app_reservas")
        .select("id, estado, pago_estado, producto_id, producto_nombre, cantidad, factor, precio_unitario, branch_id, pedido")
        .eq("id", Number(body?.id)).eq("customer_id", customerId).maybeSingle();
      if (error) throw error;
      // Con la receta en revisión no se cobra (2026-10-12): todavía puede rechazarse.
      const EN_REVISION = { ok: false, motivo: "en_revision", mensaje: "Tu receta está en revisión. Podrás pagar cuando la sucursal la apruebe." };
      // Con un anticipo dejado en la sucursal NO se ofrece pagar en línea
      // (2026-10-21): lo que falta se cobra al retirar, en la misma caja que
      // recibió el anticipo. Mezclar los dos cobros era cobrar dos veces, y la
      // app ya no muestra «Pagar» si no está 'pendiente'. Lo decide la base
      // (`reserva_cuenta`), la única definición de cuánto falta.
      const CON_ANTICIPO = { ok: false, motivo: "con_anticipo", mensaje: "Dejaste un anticipo en la sucursal: lo que falta lo pagas al retirar." };
      if (r?.estado === "en_revision") return json(EN_REVISION);
      // Una reserva de un pedido del carrito se paga con TODO el pedido (2026-10-07).
      if (r?.pedido) {
        const { data: filasT, error: eFp } = await admin.from("app_reservas").select("id, estado, pago_estado, producto_id, producto_nombre, branch_id, factor, precio_unitario, cantidad, costo_envio, anticipo")
          .eq("pedido", r.pedido).eq("customer_id", customerId).in("estado", ["en_revision", "pendiente", "lista"]);
        if (eFp) throw eFp;
        if ((filasT ?? []).some((f: any) => f.estado === "en_revision")) return json(EN_REVISION);
        const filasP = filasT ?? [];
        if (!filasP.length) return json({ ok: false, mensaje: "Este pedido ya no se puede pagar." });
        if (filasP.every((f: any) => f.pago_estado === "pagado")) return json({ ok: false, mensaje: "Este pedido ya está pagado." });
        if (filasP.some((f: any) => Number(f.anticipo ?? 0) > 0.004)) return json(CON_ANTICIPO);
        const envioP = Math.max(0, ...filasP.map((f: any) => Number(f.costo_envio ?? 0)));
        const totalP = Math.round((filasP.reduce((t: number, f: any) => t + Number(f.precio_unitario ?? 0) * Number(f.cantidad), 0) + envioP) * 100) / 100;
        const faltanP = await sinExistenciaParaCobrar(filasP);
        if (faltanP.length) return json(SIN_EXISTENCIA_PAGO(faltanP));
        const itemsP = filasP.map((f: any) => ({ nombre: String(f.producto_nombre ?? "Producto"), precio: Number(f.precio_unitario ?? 0), cantidad: Number(f.cantidad) }));
        if (envioP > 0) itemsP.push({ nombre: "Envío a domicilio", precio: envioP, cantidad: 1 });
        const pagoP = await enlaceDePago({ pedido: r.pedido, total: totalP, branchId: r.branch_id, descripcion: `${filasP.length} productos`, reservas: filasP.map((f: any) => Number(f.id)), items: itemsP });
        return json(pagoP ? { ok: true, ...pagoP } : { ok: false, mensaje: "El pago en línea no está disponible ahora. Intenta en un rato o paga al retirar." });
      }
      if (!r || !["pendiente", "lista"].includes(r.estado)) return json({ ok: false, mensaje: "Esta reserva ya no se puede pagar." });
      if (r.pago_estado === "pagado") return json({ ok: false, mensaje: "Esta reserva ya está pagada." });
      const { data: cuentaR, error: eC } = await admin.rpc("reserva_cuenta", { p_id: r.id });
      if (eC) throw eC;
      const cuenta = (Array.isArray(cuentaR) ? cuentaR[0] : cuentaR) ?? null;
      if (!cuenta) return json({ ok: false, mensaje: "Esta reserva ya no se puede pagar." });
      if (Number(cuenta.pagado) > 0.004) return json(CON_ANTICIPO);
      if (!(Number(cuenta.falta_pagar) > 0.004)) return json({ ok: false, mensaje: "Esta reserva ya está pagada." });
      const total = Math.round(Number(cuenta.falta_pagar) * 100) / 100;
      if (!(total > 0)) return json({ ok: false, mensaje: "Esta reserva se paga al retirarla en la sucursal." });
      if (!pasarelaLista(customerId)) return json({ ok: false, mensaje: EN_PREPARACION });
      const codigo = `R-${String(r.id).padStart(6, "0")}`;
      const faltanR = await sinExistenciaParaCobrar([r]);
      if (faltanR.length) return json(SIN_EXISTENCIA_PAGO(faltanR));
      const vigenteR = await enlaceVigente("reserva_id", r.id, total);
      if (vigenteR) return json({ ok: true, url: vigenteR.url, total, prueba: vigenteR.prueba, reutilizado: true });
      // Un identificador por INTENTO: cada link lleva su referencia, y el cliente
      // puede cerrar la hoja y volver a tocar «Pagar».
      const identificador = `${codigo}-${Date.now().toString(36)}`;
      const [{ data: salaFila, error: eS }, { error: eP }] = await Promise.all([
        admin.from("branches").select("name").eq("id", r.branch_id).maybeSingle(),
        admin.from("app_reservas_pagos").insert({ reserva_id: r.id, identificador, monto: total, reservas_ids: [r.id] }),
      ]);
      if (eS) throw eS;
      if (eP) throw eP;
      const base = `${Deno.env.get("SUPABASE_URL")}/functions/v1/n1co-pagos`;
      let enlace;
      try {
        enlace = await crearEnlace({
          identificador, monto: total,
          producto: `${r.producto_nombre}${r.cantidad > 1 ? ` (${r.cantidad} unidades)` : ""}`,
          descripcion: `Reserva ${codigo} · retiro en ${sucursal(salaFila?.name) ?? "sucursal"}`,
          urlVuelta: `${base}?ref=${encodeURIComponent(identificador)}`,
          minutos: 30,
        });
      } catch (e) {
        console.error("app-clientes: n1co no creó el enlace:", (e as Error)?.message ?? e);
        return json({ ok: false, mensaje: "El pago en línea no está disponible ahora. Intenta en un rato o paga al retirar." });
      }
      if (!(await guardarEnlace(admin, "identificador", identificador, enlace))) return json({ ok: false, mensaje: "El pago en línea no está disponible ahora. Intenta en un rato o paga al retirar." });
      return json({ ok: true, url: enlace.url, total, prueba: enlace.prueba });
    }

    // La BANDEJA: los avisos que ya se le mandaron, para verlos en la app.
    //
    // Borrar un aviso (2026-10-09) lo OCULTA: marca `oculto_at` y la bandeja
    // ya no lo devuelve, en todos los teléfonos de la persona. La fila NO se
    // borra nunca: `app_cliente_avisos` es también la bitácora que impide
    // mandar dos veces el mismo aviso (UNIQUE customer_id, tipo, ref).
    //
    // Mientras la columna no exista en la base, la bandeja sigue como antes
    // (sin el filtro) y `bandeja_ocultar` contesta `motivo: "sin_columna"`:
    // la app conserva el ocultamiento local y lo reintenta en la próxima carga.
    const sinColumnaOculto = (e: any) => e?.code === "42703" || /oculto_at/.test(String(e?.message ?? ""));
    if (accion === "bandeja" && !customerId) return json({ ok: true, avisos: [], sin_leer: 0 });
    if (accion === "bandeja_leida" && !customerId) return json({ ok: true });
    if (accion === "bandeja_ocultar" && !customerId) return json({ ok: true, ocultos: 0 });
    if ((accion === "bandeja_no_leida" || accion === "bandeja_recuperar") && !customerId) return json({ ok: true });
    // Los ids que manda la app, siempre saneados y con tope. Nunca se confía en
    // ellos: toda escritura va además acotada a la ficha de la sesión.
    const idsDeBandeja = (v: unknown): number[] => (Array.isArray(v)
      ? [...new Set(v.map(Number).filter((n: number) => Number.isSafeInteger(n) && n > 0))].slice(0, 200)
      : []);
    // «Borradas recientemente» (2026-10-14, «la opción de recuperar»): lo
    // ocultado en los últimos 30 días se puede traer de vuelta. Más viejo ya no
    // se ofrece — la fila sigue (es la bitácora), sólo deja de listarse.
    const DIAS_RECUPERAR = 30;
    const desdeRecuperar = () => new Date(Date.now() - DIAS_RECUPERAR * 86400_000).toISOString();
    if (accion === "bandeja" && body?.ocultas === true) {
      const { data, error } = await admin.from("app_cliente_avisos")
        .select("id, tipo, titulo, cuerpo, url, created_at, leido_at, oculto_at")
        .eq("customer_id", customerId).eq("enviado", true).neq("tipo", "chat")
        .not("oculto_at", "is", null).gte("oculto_at", desdeRecuperar())
        .order("oculto_at", { ascending: false }).limit(100);
      if (error && sinColumnaOculto(error)) return json({ ok: true, avisos: [], dias: DIAS_RECUPERAR });
      if (error) throw error;
      return json({ ok: true, avisos: data ?? [], dias: DIAS_RECUPERAR });
    }
    if (accion === "bandeja") {
      const leer = (conFiltro: boolean) => {
        let q = admin.from("app_cliente_avisos")
          .select("id, tipo, titulo, cuerpo, url, created_at, leido_at")
          // Las respuestas del chat no van a la bandeja (2026-10-12): viven en el chat.
          .eq("customer_id", customerId).eq("enviado", true).neq("tipo", "chat");
        if (conFiltro) q = q.is("oculto_at", null);
        return q.order("created_at", { ascending: false }).limit(50);
      };
      let { data, error } = await leer(true);
      if (error && sinColumnaOculto(error)) ({ data, error } = await leer(false));
      if (error) throw error;
      return json({ ok: true, avisos: data ?? [], sin_leer: (data ?? []).filter((a) => !a.leido_at).length });
    }
    // `{ ids: [...] }` oculta esos; `{ todas: true }` oculta todos los que
    // siguen a la vista, y con `hasta_id` sólo hasta ese (el más nuevo que la
    // persona VIO): uno que llegó mientras tanto no se borra sin haberse visto.
    // Siempre acotado a la ficha de la sesión — nunca se confía en los ids.
    if (accion === "bandeja_ocultar") {
      const ids = Array.isArray(body?.ids)
        ? [...new Set(body.ids.map(Number).filter((n: number) => Number.isSafeInteger(n) && n > 0))].slice(0, 200)
        : [];
      const todas = body?.todas === true;
      if (!todas && !ids.length) return json({ ok: false, mensaje: "No hay avisos para borrar." });
      let q = admin.from("app_cliente_avisos").update({ oculto_at: new Date().toISOString() })
        .eq("customer_id", customerId).is("oculto_at", null);
      if (todas) {
        const hasta = Number(body?.hasta_id);
        if (Number.isSafeInteger(hasta) && hasta > 0) q = q.lte("id", hasta);
      } else {
        q = q.in("id", ids);
      }
      const { data, error } = await q.select("id");
      if (error && sinColumnaOculto(error)) return json({ ok: false, motivo: "sin_columna", mensaje: "Se borraron sólo en este teléfono." });
      if (error) throw error;
      return json({ ok: true, ocultos: data?.length ?? 0 });
    }
    // Leída / no leída (2026-10-14, «al tocar una no se borra; que se puedan
    // marcar como leídas»). `bandeja_leida` sin ids marca TODAS (el «Marcar todo
    // como leído»); con `{ ids }` sólo ésas — tocar un aviso marca ése y nada
    // más. `bandeja_no_leida { ids }` (o `leido: false`) las vuelve a encender.
    if (accion === "bandeja_leida" || accion === "bandeja_no_leida") {
      const ids = idsDeBandeja(body?.ids);
      const leido = accion === "bandeja_leida" && body?.leido !== false;
      if (!leido && !ids.length) return json({ ok: false, mensaje: "No hay avisos para marcar." });
      let q = admin.from("app_cliente_avisos").update({ leido_at: leido ? new Date().toISOString() : null })
        .eq("customer_id", customerId);
      q = leido ? q.is("leido_at", null) : q.not("leido_at", "is", null);
      if (ids.length) q = q.in("id", ids);
      else if (Array.isArray(body?.ids)) return json({ ok: true, marcados: 0 }); // vinieron ids, todos inválidos: no es «todas»
      const { data, error } = await q.select("id");
      if (error) throw error;
      return json({ ok: true, marcados: data?.length ?? 0 });
    }
    // Recuperar lo borrado: `{ ids }` o `{ todas: true }` (sólo lo de los
    // últimos 30 días, lo mismo que se lista). Siempre de la ficha de la sesión.
    if (accion === "bandeja_recuperar") {
      const ids = idsDeBandeja(body?.ids);
      const todas = body?.todas === true;
      if (!todas && !ids.length) return json({ ok: false, mensaje: "No hay avisos para recuperar." });
      let q = admin.from("app_cliente_avisos").update({ oculto_at: null })
        .eq("customer_id", customerId).not("oculto_at", "is", null).gte("oculto_at", desdeRecuperar());
      if (!todas) q = q.in("id", ids);
      const { data, error } = await q.select("id");
      if (error && sinColumnaOculto(error)) return json({ ok: false, motivo: "sin_columna", mensaje: "No se pudieron recuperar." });
      if (error) throw error;
      return json({ ok: true, recuperados: data?.length ?? 0, ids: (data ?? []).map((r) => r.id) });
    }

    // ── Lo demás necesita ficha ────────────────────────────────────────────
    if (!customerId) {
      const { data: pre, error: ePre } = await admin.from("app_cliente_preregistros")
        .select("nombre, created_at").eq("id", ses.preregistro_id).maybeSingle();
      if (ePre) throw ePre;
      return json({
        ok: true, pendiente: true, nombre: pre?.nombre ?? null, registrado_el: pre?.created_at ?? null,
        acepta_avisos: ses.acepta_avisos,
        // Mientras la sucursal lo revisa puede comprar sin cuenta. No se dice por qué espera.
        comprar_sin_cuenta: await compraSinCuentaActiva(),
      });
    }

    // ── El código del cliente para su tarjeta ─────────────────────────────
    // El mismo código de 7 letras que emite la sala (`puntos_codigo_emitir`),
    // con el mismo alfabeto sin parecidos. Si la ficha todavía no tiene, se le
    // emite UNO la primera vez que abre la app (decisión del usuario,
    // 2026-10-05) y queda en la bitácora como lo emitido en sala. Nunca se
    // REEMPLAZA uno existente: reemitir cambia la credencial con que la
    // persona entra, y eso sólo lo decide la sala.
    async function codigoDelCliente(id: number, nombre: string): Promise<string | null> {
      const { data: hay, error } = await admin.from("puntos_codigo_acceso").select("codigo").eq("customer_id", id).maybeSingle();
      if (error) throw error;
      if (hay?.codigo) return hay.codigo;
      const ALFABETO = "ACDEFGHJKMNPQRTUVWXY34679";
      for (let intento = 0; intento < 20; intento++) {
        const azar = crypto.getRandomValues(new Uint8Array(7));
        const codigo = [...azar].map((b) => ALFABETO[b % ALFABETO.length]).join("");
        const { error: eIns } = await admin.from("puntos_codigo_acceso").insert({ customer_id: id, codigo });
        if (!eIns) {
          const { error: eLog } = await admin.from("audit_logs").insert({
            action: "PUNTOS_CODIGO_EMITIDO", target_id: String(id), source: "SYSTEM", severity: "WARNING",
            details: { cliente: nombre, veces: 1, origen: "app-clientes" },
          });
          if (eLog) console.error("no se pudo anotar el código emitido:", eLog.message);
          return codigo;
        }
        if (eIns.code !== "23505") throw eIns;
        // Choque: o el código ya lo tiene otro (se vuelve a tirar) o esta ficha
        // recibió uno entretanto (otra pestaña, la sala): se usa ése.
        const { data: otro, error: eOtro } = await admin.from("puntos_codigo_acceso").select("codigo").eq("customer_id", id).maybeSingle();
        if (eOtro) throw eOtro;
        if (otro?.codigo) return otro.codigo;
      }
      return null;
    }

    if (accion === "resumen") {
      const { data: c, error: eC } = await admin.from("customers")
        .select("name, acepta_programa_puntos, acepta_promociones, fecha_nacimiento").eq("id", customerId).maybeSingle();
      if (eC) throw eC;
      if (!c) return json({ ok: false, motivo: "sin_sesion" }, 401);

      // Todo lo demás es independiente y va en UNA tanda (2026-10-15): antes
      // eran ~20 consultas EN SERIE y el Inicio esperaba la suma de todas.
      // Cada pieza conserva su manejo del error de antes: las que tumbaban el
      // resumen lo siguen tumbando; las que sólo se anotaban, igual.
      // ¿Es su cumpleaños hoy (hora de El Salvador)? La app lo celebra. La
      // muestra `cumpleanos` lo fuerza, para ver la tarjeta sin esperar al día.
      const hoyMD = new Date(Date.now() - 6 * 3600_000).toISOString().slice(5, 10);
      // El cupón del mes (Platino): puntos que vencen a fin de mes.
      const inicioMes = new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 8) + "01";
      const [
        { data: est, error: eEst },
        { data: salas, error: eSalas },
        { data: primero, error: ePri },
        codigo,
        { data: cfgP, error: eCfg },
        nivel,
        { data: cup, error: eCup },
        { data: resAb, error: eRA },
        { data: conv, error: eCv },
        horChat,
        mayorista,
        empleado,
        tratamientos,
        encuesta,
        inyeccionesReales,
        muestras,
        creditos,
        programa,
        saldoFavor,
        conCcf,
      ] = await Promise.all([
        admin.rpc("puntos_estado_cuenta", { p_customer_id: customerId }),
        salasDeLaRed(admin),
        // «Socio desde»: la primera vez que ganó puntos (la ficha puede ser más
        // nueva que su historia: se sincroniza desde la caja).
        admin.from("puntos_lote")
          .select("ganado_el").eq("customer_id", customerId).order("ganado_el", { ascending: true }).limit(1).maybeSingle(),
        codigoDelCliente(customerId, c.name)
          .catch((e) => { console.error("no se pudo obtener el código:", (e as Error)?.message); return null; }),
        admin.from("puntos_config").select("puntos_cumpleanos").limit(1).maybeSingle(),
        nivelDeCliente(admin, customerId),
        admin.from("puntos_lote").select("id, puntos, restantes, vence_el, motivo, raspado_el")
          .eq("customer_id", customerId).eq("origen", "cupon").gte("ganado_el", inicioMes).maybeSingle(),
        // Con el producto: la app avisa «ya tienes una reserva de este producto»
        // al agregarlo al carrito o reservarlo otra vez (2026-10-09). Son pocas
        // filas (tope de 3 reservas activas), así que viajan en el resumen.
        admin.from("app_reservas").select("id, estado, producto_id, producto_nombre, pago_estado, pedido")
          .eq("customer_id", customerId).in("estado", ["en_revision", "pendiente", "lista"]).in("origen", origenes()),
        // Mensajes del chat sin leer (2026-10-12): el punto de «Pregúntale a la farmacia».
        admin.from("app_chat_conversaciones").select("sin_leer_cliente")
          .eq("customer_id", customerId).maybeSingle(),
        // La burbuja del chat (2026-10-14) dice si la farmacia está en línea:
        // el mismo `horarioFarmacia` del chat, con su minuto de caché por
        // instancia (no agrega una consulta por resumen).
        horarioFarmacia(admin),
        // Cliente Mayorista (2026-10-08): estado, precio y rango (Condiciones).
        (async () => {
          const { data, error } = await admin.rpc("mayorista_de", { p_customer: customerId });
          if (error) { console.error("resumen mayorista:", error.message); return null; }
          return data ?? null;
        })(),
        // Empleado activo (por DUI): tarjeta de Equipo, precio Mayoreo Plus (2026-10-08).
        (async () => {
          const { data, error } = await admin.rpc("cliente_es_empleado", { p_customer: customerId });
          if (error) { console.error("resumen empleado:", error.message); return false; }
          return data === true;
        })(),
        // Los tratamientos activos, los que se acaban primero (Inicio, 2026-10-08).
        (async () => {
          const { data, error } = await admin.rpc("app_tratamientos_de", { p_customer: customerId });
          if (error) { console.error("resumen tratamientos:", error.message); return []; }
          return ((data ?? []) as any[]).filter((x) => x.estado === "activo").slice(0, 3);
        })(),
        // Encuestas por responder (para la tarjeta del Inicio).
        (async () => {
          const { data, error } = await admin.rpc("encuesta_app_disponibles", { p_customer: customerId });
          if (error) { console.error("resumen encuesta:", error.message); return null; }
          const e = (data ?? [])[0];
          return e ? { id: e.id, nombre: e.nombre, puntos: e.puntos } : null;
        })(),
        // Inyecciones por aplicar: el Inicio las muestra (ya no son pestaña).
        (async () => {
          const { count, error: eIn } = await admin.from("inyeccion_aplicaciones").select("id", { count: "exact", head: true })
            .eq("customer_id", customerId).eq("confirmada", true).is("aplicada_at", null).is("mezcla_de", null);
          if (eIn) throw eIn;
          return count ?? 0;
        })(),
        // Casi nadie tiene muestras (`tieneMuestras`): se pregunta una vez y,
        // si no, las lecturas ni se hacen.
        tieneMuestras(customerId).then(async (con) => {
          if (!con) return { hay: false, prueba: false, cumpleanos: [], inyeccion: [], vencimiento: [] };
          const [prueba, cumpleanos, inyeccion, vencimiento] = await Promise.all([
            esDePrueba(customerId),
            muestrasDe(admin, customerId, "cumpleanos"),
            muestrasDe(admin, customerId, "inyeccion"),
            muestrasDe(admin, customerId, "vencimiento"),
          ]);
          return { hay: true, prueba, cumpleanos, inyeccion, vencimiento };
        }),
        // Créditos con saldo (2026-10-15): sólo cuántos y cuántos vencidos, para
        // la alerta del Inicio sin otra petición. Usa el índice por ficha y son
        // pocas filas (los que deben son ~100 en toda la red). Si falla, el
        // Inicio sigue sin la alerta: no tumba el resumen.
        (async () => {
          const [{ data, error }, yaPagado] = await Promise.all([
            admin.from("creditos_de_clientes").select("id, fecha, saldo").eq("customer_id", customerId).gt("saldo", 0.004).limit(200),
            pagadoSinAbonar(admin, customerId as number).catch((e) => { console.error("resumen créditos:", (e as Error).message); return null; }),
          ]);
          if (error) console.error("resumen créditos:", error.message);
          if (error || !yaPagado) return null;
          const filas = (data ?? []).filter((f: any) => porPagar(f, yaPagado) > 0.004);
          if (!filas.length) return null;
          return {
            pendientes: filas.length,
            vencidos: filas.filter((f: any) => estadoDeCredito(f.fecha, Number(f.saldo)).estado === "vencido").length,
          };
        })(),
        // El programa como está configurado en el portal (2026-10-19): la
        // escalera, los premios del raspable y lo del mayorista por rango. Si
        // falla, el resumen sigue: la app cae a lo que trae `nivel`.
        programaParaApp(admin).catch((e) => { console.error("resumen programa:", (e as Error)?.message); return null; }),
        // El saldo a favor (2026-10-19): Cuenta lo muestra con su vigencia.
        soloLoSuyo ? null : saldosAFavor(customerId as number),
        // ¿Tiene algún crédito fiscal? (2026-10-20) «Mis facturas» muestra sólo
        // CCF, así que sin ninguno la fila no se ofrece. Si falla, se ofrece:
        // esconderle sus documentos a quien sí los tiene es el peor error.
        (async () => {
          const { data, error } = await admin.from("sales_invoices").select("id")
            .eq("customer_id", customerId).in("tipo_documento", TIPOS_EN_MIS_FACTURAS).limit(1);
          if (error) { console.error("resumen con_ccf:", error.message); return true; }
          return (data ?? []).length > 0;
        })(),
      ]);
      if (eEst) throw eEst;
      if (eSalas) console.error("no se pudieron leer las salas:", eSalas.message);
      const porCodigo = new Map((salas ?? []).map((b: any) => [String(b.codigo_puntos), sucursal(b.name)]));
      const saldo = Number(est?.saldo ?? 0);
      if (ePri) console.error("no se pudo leer el primer lote:", ePri.message);
      if (eCup) throw eCup;
      // El premio del raspable que NO es puntos (2026-10-19): un producto o un
      // regalo promocional que se retira en una sucursal. Sólo se busca si el
      // mes no trae lote de puntos — es uno u otro, nunca los dos.
      const { data: premioMes, error: ePm } = cup ? { data: null, error: null } : await admin.from("puntos_premios")
        .select("id, codigo, tipo, nombre, cantidad, presentacion_tipo, factor, nivel, vence_el, raspado_el, branch_id, estado, entregado_at, reserva_branch, espera_envio")
        .eq("customer_id", customerId).eq("mes", inicioMes).maybeSingle();
      if (ePm) throw ePm;
      // Los cupones de regalo canjeados con código (2026-11-30): se muestran
      // mientras duran, con su raspable. Son pocos por persona (uno por promoción).
      const { data: regalos, error: eReg } = await admin.from("puntos_lote")
        .select("id, puntos, restantes, vence_el, raspado_el, promocion")
        .eq("customer_id", customerId).not("promocion", "is", null).gte("vence_el", hoySV())
        .order("ganado_el", { ascending: false }).limit(5);
      if (eReg) throw eReg;
      // Los premios de producto de un cupón de regalo (2026-11-30): el blíster,
      // la paleta o el Neurobion. Se ven mientras se pueden retirar, y el día
      // que se retiraron (para ver el cupón cortado).
      const { data: premiosRegalo, error: ePR } = await admin.from("puntos_premios")
        .select("id, codigo, tipo, nombre, cantidad, presentacion_tipo, factor, vence_el, raspado_el, estado, entregado_at, alternativas, en_persona, vence_at")
        .eq("customer_id", customerId).not("promocion", "is", null).gte("vence_el", hoySV())
        // El de minutos (la rifa en persona) se quita apenas vence.
        .or(`vence_at.is.null,vence_at.gt.${new Date().toISOString()}`)
        .order("created_at", { ascending: false }).limit(5);
      if (ePR) throw ePR;
      if (eCfg) console.error("no se pudo leer la configuración:", eCfg.message);
      const cumpleanos = String(c.fecha_nacimiento ?? "").slice(5, 10) === hoyMD || muestras.cumpleanos.length > 0;
      if (eRA) console.error("no se pudieron leer las reservas:", eRA.message);
      if (eCv) console.error("no se pudo leer el chat:", eCv.message);

      return json({
        ok: true,
        pendiente: false,
        nombre: c.name,
        cumpleanos,
        chat_sin_leer: Number(conv?.sin_leer_cliente ?? 0),
        chat: { sin_leer: Number(conv?.sin_leer_cliente ?? 0), abierta: !!horChat.abierta },
        saldo_a_favor: saldoFavor && saldoFavor.total > 0 ? saldoFavor : null,
        // Las cuentas con muestras (la de prueba y la del revisor de las
        // tiendas) traen un CCF de muestra: también ven la fila.
        con_ccf: conCcf || muestras.hay,
        reservas_abiertas: (resAb ?? []).length,
        reservas_listas: (resAb ?? []).filter((r: any) => r.estado === "lista").length,
        reservas_productos: (resAb ?? []).map((r: any) => ({
          id: r.id, producto_id: r.producto_id == null ? null : Number(r.producto_id), producto_nombre: r.producto_nombre,
          estado: r.estado, pagada: r.pago_estado === "pagado", codigo: r.pedido ?? `R-${String(r.id).padStart(6, "0")}`,
        })),
        wallet_serial: `socio-${customerId}`,
        // Android: la app ofrece «Agregar a Google Wallet» sólo si el emisor está configurado.
        google_wallet: googleWalletListo(),
        // El nivel (Plata/Oro/Platino) y cuánto falta para el siguiente. El
        // personal lo ve con factor 1: es lo que gana (2026-11-10).
        nivel: empleado && nivel ? nivelDelEquipo(nivel) : nivel,
        // Inyecciones por aplicar: el Inicio las muestra (ya no son pestaña).
        // Cliente Mayorista (2026-10-08): estado, precio y rango (Condiciones).
        mayorista,
        // Empleado activo (por DUI): tarjeta de Equipo, precio Mayoreo Plus (2026-10-08).
        empleado,
        // Los tratamientos activos, los que se acaban primero (Inicio, 2026-10-08).
        familia_abierta: FAMILIA_ABIERTA,
        tratamientos,
        // Encuestas por responder (para la tarjeta del Inicio).
        encuesta,
        // Más las de muestra (cuenta de prueba): la pantalla las muestra, y el
        // Inicio decía «Al día» mientras adentro había 3 (2026-10-07).
        inyecciones_pendientes: inyeccionesReales + muestras.inyeccion.length,
        // Mis créditos (2026-10-15): null si no debe nada — entonces la app no
        // muestra nada en ningún lado.
        creditos,
        // Cuenta de prueba: la app ofrece el «modo de prueba» en Cuenta.
        prueba: muestras.prueba,
        cupones_regalo: [
          ...((premiosRegalo ?? []) as any[]).map((r) => ({
            id: r.id, clase: "premio", regalo: true, puntos: 0, restantes: 0,
            vence: r.vence_el, titulo: "Cupón de regalo", raspado: !!r.raspado_el,
            premio: {
              tipo: r.tipo, nombre: r.nombre, cantidad: Number(r.cantidad), codigo: r.codigo,
              // La paleta se entrega según lo que haya: no se dice sabor ni presentación.
              presentacion: r.tipo === "producto" && !(r.alternativas?.length) ? `${r.presentacion_tipo} (${r.factor})` : null,
              branch_id: null, sala: null, apartado: false, pedido: false,
              // El bolso y la hielera de la rifa (2026-12-02): se entregan en persona,
              // fuera de las sucursales. La app no ofrece dónde retirarlo.
              en_persona: !!r.en_persona,
              vence_at: r.vence_at ?? null,
              entregado: r.estado === "ENTREGADO", entregado_at: r.entregado_at,
            },
          })),
          ...(regalos ?? []).map((r: any) => ({
            id: r.id, clase: "regalo", puntos: Number(r.puntos), restantes: Number(r.restantes),
            vence: r.vence_el, titulo: "Cupón de regalo", raspado: !!r.raspado_el,
          })),
        ],
        cupon: cup ? { id: cup.id, puntos: Number(cup.puntos), restantes: Number(cup.restantes), vence: cup.vence_el, titulo: cup.motivo, raspado: !!cup.raspado_el }
          : premioMes ? {
            id: premioMes.id, clase: "premio", puntos: 0, restantes: 0, vence: premioMes.vence_el,
            titulo: `Cupón ${premioMes.nivel ?? ""} del mes`.replace(/\s+/g, " "), raspado: !!premioMes.raspado_el,
            premio: {
              tipo: premioMes.tipo, nombre: premioMes.nombre, cantidad: Number(premioMes.cantidad), codigo: premioMes.codigo,
              presentacion: premioMes.tipo === "producto" ? `${premioMes.presentacion_tipo} (${premioMes.factor})` : null,
              // Desde el 2026-10-20 se retira en CUALQUIER sucursal: `sala` sólo
              // dice dónde está APARTADO un regalo (o adónde se pidió).
              branch_id: premioMes.reserva_branch ?? (premioMes.espera_envio ? premioMes.branch_id : null),
              sala: (premioMes.reserva_branch || premioMes.espera_envio)
                ? sucursal(((salas ?? []) as any[]).find((b) => Number(b.id) === Number(premioMes.reserva_branch ?? premioMes.branch_id))?.name) : null,
              apartado: !!premioMes.reserva_branch, pedido: !!premioMes.espera_envio && !premioMes.reserva_branch,
              entregado: premioMes.estado === "ENTREGADO", entregado_at: premioMes.entregado_at,
            },
          } : null,
        // El regalo de cumpleaños: el del nivel (desde el 2026-10-19 el del nivel
        // de entrada y `puntos_config.puntos_cumpleanos` se guardan juntos), o el
        // del rango si es Cliente Mayorista con sus beneficios encendidos —el
        // mismo criterio que `puntos_dar_cumpleanos`—.
        regalo_cumpleanos: (() => {
          // deno-lint-ignore no-explicit-any
          const m = mayorista as any;
          if (programa?.mayoreo.activos && m?.estado === "aprobado" && m?.rango) {
            const r = programa.mayoreo.rangos.find((x: { clave: string }) => x.clave === m.rango);
            if (r) return r.cumpleanos;
          }
          return Number(nivel.cumpleanos ?? cfgP?.puntos_cumpleanos ?? 0);
        })(),
        programa,
        codigo,
        socio_desde: primero?.ganado_el ?? null,
        saldo,
        equivale: Math.round(saldo) / 100,
        acumulados: Number(est?.ganados ?? 0),
        canjeados: Number(est?.usados ?? 0),
        // Todos (con tope), ordenados: la app arma la gráfica de los próximos
        // meses y el aviso de lo que vence en 90 días. Antes iban sólo 3.
        vencimientos: [
          ...(est?.vencimientos ?? []).map((v: any) => ({ vence: v.vence_el, puntos: Number(v.puntos) })),
          ...muestras.vencimiento.map((v: any) => ({ vence: v.vence, puntos: Number(v.puntos) })),
        ].sort((a, b) => String(a.vence).localeCompare(String(b.vence))).slice(0, 36),
        // Paginados: los primeros 10 acá y el resto con `movimientos` de a 20.
        // Un cliente de años tiene cientos y la app no debe bajar ni pintar
        // una lista infinita.
        movimientos: (est?.movimientos ?? []).slice(0, POR_PAGINA_INICIAL).map((m: any) => ({
          tipo: tipoDeMovimiento(m), fecha: m.fecha, puntos: Number(m.puntos),
          sala: porCodigo.get(String(m.sucursal ?? "")) ?? null,
        })),
        movimientos_total: (est?.movimientos ?? []).length,
        consentimiento: {
          programa: c.acepta_programa_puntos ?? null,
          promociones: c.acepta_promociones ?? null,
          textos: { programa: TEXTOS.programa, promociones: TEXTOS.promociones },
        },
        acepta_avisos: ses.acepta_avisos,
      });
    }

    // Las compras del cliente con sus productos, los puntos que dio cada una y
    // lo canjeado en ella. La regla «¿cuenta como venta?» vive en la base
    // (`venta_valida`, dentro de `app_cliente_compras`), no acá.
    if (accion === "compras") {
      const { data, error } = await admin.rpc("app_cliente_compras", { p_customer_id: customerId });
      if (error) throw error;
      return json({ ok: true, compras: conSucursal(data ?? []) });
    }

    // «Volver a pedir» (2026-10-15): lo de una compra (`factura`, el id de Mis
    // compras) o un medicamento de Mis tratamientos (`productos`) vuelve al
    // carrito con su presentación y su cantidad. El servidor dice qué se puede
    // agregar HOY: lo que ya no está en el catálogo, la presentación que ya no
    // se vende y lo que no hay en ninguna sucursal vuelven en `fuera` con su
    // motivo, para que la app lo diga en vez de dejarlo afuera callada. El
    // precio es el del catálogo de hoy (mayoreo sólo en la caja, la regla de
    // `catalogo_producto`), nunca el de la factura; `reservar_carrito` lo
    // vuelve a calcular. Lo bajo receta se agrega marcado: la foto se pide al
    // reservar, como siempre.
    if (accion === "volver_a_pedir") {
      if (!customerId) return json({ ok: false, mensaje: "Completa tu registro en una sucursal para usar esta opción." });
      // factor 0 = no se sabe en qué presentación lo compró: va la mayor, como en la ficha.
      let lineas: { id: number | null; nombre: string; factor: number; cantidad: number }[] = [];
      const facturaId = Number(body?.factura);
      // deno-lint-ignore no-explicit-any
      const deRenglon = (it: any) => ({ id: it.erp_product_id == null ? null : Number(it.erp_product_id), nombre: String(it.descripcion ?? ""),
        factor: Number(it.factor_unidades) || 1, cantidad: Math.max(1, Math.round(Number(it.cantidad) || 1)) });
      if (Number.isInteger(facturaId) && facturaId > 0) {
        const { data: fac, error: eFac } = await admin.from("sales_invoices").select("id")
          .eq("id", facturaId).eq("customer_id", customerId).maybeSingle();
        if (eFac) throw eFac;
        if (!fac) return json({ ok: false, mensaje: "No encontramos esa compra." });
        const { data: its, error: eIts } = await admin.from("sales_invoice_items")
          .select("erp_product_id, descripcion, cantidad, factor_unidades, linea_num").eq("invoice_id", facturaId).order("linea_num");
        if (eIts) throw eIts;
        lineas = (its ?? []).map(deRenglon);
      } else {
        const pids = [...new Set((Array.isArray(body?.productos) ? body.productos : []).map(Number)
          .filter((n: number) => Number.isInteger(n) && n > 0))].slice(0, 10) as number[];
        if (!pids.length) return json({ ok: false, mensaje: "No hay nada que agregar." });
        // Cómo lo compró la ÚLTIMA vez, entre sus 20 compras más recientes.
        // 20 facturas × ≤10 productos × los renglones por lote: lejos de 1000.
        const { data: facs, error: eFs } = await admin.from("sales_invoices").select("id")
          .eq("customer_id", customerId).order("fecha", { ascending: false }).order("hora", { ascending: false }).limit(20);
        if (eFs) throw eFs;
        const orden = new Map((facs ?? []).map((f: any, i: number) => [Number(f.id), i]));
        // deno-lint-ignore no-explicit-any
        let its: any[] = [];
        if (orden.size) {
          const { data, error } = await admin.from("sales_invoice_items")
            .select("invoice_id, erp_product_id, descripcion, cantidad, factor_unidades")
            .in("invoice_id", [...orden.keys()]).in("erp_product_id", pids).range(0, 999);
          if (error) throw error;
          if ((data ?? []).length >= 1000) throw new Error("volver_a_pedir: renglones cortados en 1000 filas");
          its = data ?? [];
        }
        for (const pid of pids) {
          const suyos = its.filter((x) => Number(x.erp_product_id) === pid);
          const ultima = Math.min(...suyos.map((x) => orden.get(Number(x.invoice_id)) ?? 99), 99);
          const deEsa = suyos.filter((x) => (orden.get(Number(x.invoice_id)) ?? 99) === ultima);
          lineas.push(...(deEsa.length ? deEsa.map(deRenglon) : [{ id: pid, nombre: "", factor: 0, cantidad: 1 }]));
        }
      }
      // Los renglones del mismo producto y presentación (un lote por renglón) se juntan.
      const juntas = new Map<string, { id: number | null; nombre: string; factor: number; cantidad: number }>();
      for (const l of lineas) {
        const k = l.id == null ? `x${juntas.size}` : `${l.id}|${l.factor}`;
        const ya = juntas.get(k);
        if (ya) ya.cantidad += l.cantidad; else juntas.set(k, { ...l });
      }
      const ids = [...new Set([...juntas.values()].map((l) => l.id).filter((n): n is number => n != null))].slice(0, 20);
      const [cond, ...fichas] = await Promise.all([
        condicionDePrecio(),
        ...ids.map((id) => admin.rpc("app_catalogo_producto", { p_id: id })),
      ]);
      const ficha = new Map<number, any>();
      ids.forEach((id, i) => {
        const { data, error } = fichas[i] as { data: unknown; error: unknown };
        if (error) throw error;
        if (data) ficha.set(id, data);
      });
      const sinLista = { clave: null, sinPuntos: false };
      // deno-lint-ignore no-explicit-any
      const items: any[] = [], fuera: { id: number | null; nombre: string; motivo: string }[] = [];
      for (const l of juntas.values()) {
        // deno-lint-ignore no-explicit-any
        const d: any = l.id == null ? null : ficha.get(l.id);
        const nombre = String(d?.nombre ?? l.nombre ?? "");
        if (!d) { fuera.push({ id: l.id, nombre, motivo: "Ya no está a la venta en la app." }); continue; }
        const pres = Array.isArray(d.presentaciones) ? d.presentaciones : [];
        const caja = factorMayor(pres);
        // deno-lint-ignore no-explicit-any
        const x: any = pres.find((p: any) => (Number(p?.factor) || 1) === (l.factor || caja));
        if (!x) { fuera.push({ id: l.id, nombre, motivo: "Esa presentación ya no se vende. Elige otra en el producto." }); continue; }
        if (!(Array.isArray(d.existencias) && d.existencias.length)) {
          fuera.push({ id: l.id, nombre, motivo: d.bajo_receta ? "No hay en ninguna sucursal ahora." : "No hay en ninguna sucursal ahora. Puedes pedirlo por encargo desde el producto." });
          continue;
        }
        const factor = Number(x.factor) || 1;
        const conPrecio = conPrecioTuyo(factor === caja ? cond : sinLista)(x);
        items.push({
          id: l.id, nombre: d.nombre, foto: d.foto, tipo: x.tipo, factor, precio: x.precio, precio_vip: x.precio_vip,
          precio_tuyo: conPrecio.precio_tuyo, precio_tuyo_nombre: conPrecio.precio_tuyo_nombre, factor_mayor: caja,
          receta: !!d.bajo_receta, cantidad: Math.min(TOPE_ALCANCE, l.cantidad), pedida: l.cantidad,
        });
      }
      return json({ ok: true, items, fuera });
    }

    // Más movimientos, de a 20 desde `desde`.
    if (accion === "movimientos") {
      const desde = Math.max(0, Number(body?.desde) || 0);
      // `puntos_estado_cuenta` es la FUENTE de la lista (no hay otra consulta
      // que pagine los movimientos), así que cada página la necesita.
      const [{ data: est, error }, { data: salas, error: eSalas }] = await Promise.all([
        admin.rpc("puntos_estado_cuenta", { p_customer_id: customerId }),
        salasDeLaRed(admin),
      ]);
      if (error) throw error;
      if (eSalas) console.error("no se pudieron leer las salas:", eSalas.message);
      const porCodigo = new Map((salas ?? []).map((b: any) => [String(b.codigo_puntos), sucursal(b.name)]));
      const todos = est?.movimientos ?? [];
      return json({
        ok: true,
        total: todos.length,
        movimientos: todos.slice(desde, desde + POR_PAGINA).map((m: any) => ({
          tipo: tipoDeMovimiento(m), fecha: m.fecha, puntos: Number(m.puntos),
          sala: porCodigo.get(String(m.sucursal ?? "")) ?? null,
        })),
      });
    }

    // Sólo las PENDIENTES: lo que el cliente necesita saber es qué le falta
    // aplicarse y dónde puede ir. Las aplicadas son historia de la sala.
    if (accion === "inyecciones") {
      const { data, error } = await admin.rpc("app_cliente_inyecciones", { p_customer_id: customerId });
      if (error) throw error;
      const muestras = (await muestrasDe(admin, customerId, "inyeccion")).map((m: any) => ({ ...m, id: `muestra-${m.id}` }));
      // Y las ya aplicadas del último año (también las que trajo de otra farmacia,
      // si la sala eligió su ficha): el control completo de sus inyecciones.
      return json({
        ok: true,
        disponibles: conSucursal([...((data as any)?.disponibles ?? []), ...muestras]),
        aplicadas: conSucursal((data as any)?.aplicadas ?? []),
      });
    }

    // El enlace para agregar la tarjeta a Apple Wallet (ver el GET de arriba).
    // La tarjeta en base64, para la hoja nativa de Apple dentro de la app
    // (modules/wallet): sin enlaces ni Safari de por medio.
    if (accion === "wallet_pase") {
      const [pedido, extra] = String(body?.nivel_prueba ?? "").split("+");
      const nivelPrueba = NOMBRE_NIVEL[pedido] && await esDePrueba(customerId) ? NOMBRE_NIVEL[pedido] : undefined;
      const bytes = await paseDe(customerId, nivelPrueba, !!nivelPrueba && extra === "equipo");
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return json({ ok: true, pase: btoa(bin), serial: `socio-${customerId}` });
    }

    // Google Wallet (Android): el enlace «Agregar a Google Wallet», con la
    // tarjeta firmada adentro (ver `_shared/paseGoogle.ts`).
    if (accion === "google_wallet_enlace") {
      if (!googleWalletListo()) return json({ ok: false, motivo: "sin_configurar" });
      const [pedido, extra] = String(body?.nivel_prueba ?? "").split("+");
      const nivelPrueba = NOMBRE_NIVEL[pedido] && await esDePrueba(customerId) ? NOMBRE_NIVEL[pedido] : undefined;
      const url = await enlaceGoogleWallet(admin, customerId, nivelPrueba, !!nivelPrueba && extra === "equipo");
      // Desde aquí `wallet-pases /avisar` le manda sus cambios de saldo (sólo a
      // quien está en esta tabla). La tarjeta de prueba es otro objeto: no se anota.
      if (!nivelPrueba) {
        const { error: eG } = await admin.from("wallet_google_tarjetas")
          .upsert({ customer_id: customerId }, { onConflict: "customer_id", ignoreDuplicates: true });
        if (eG) console.error("app-clientes: no se anotó la tarjeta de Google:", eG.message);
      }
      return json({ ok: true, url });
    }

    if (accion === "wallet_enlace") {
      const base = Deno.env.get("SUPABASE_URL")!;
      const [pedidoE, extraE] = String(body?.nivel_prueba ?? "").split("+");
      const nivel = NOMBRE_NIVEL[pedidoE] ? `&nivel=${encodeURIComponent(pedidoE + (extraE === "equipo" ? "+equipo" : ""))}` : "";
      return json({ ok: true, url: `${base}/functions/v1/app-clientes?wallet=${await enlaceDePase(customerId)}${nivel}` });
    }

    // Invitar a un amigo: el código propio (se crea la primera vez) y cómo va.
    if (accion === "referido") {
      let { data: cod, error: eC } = await admin.from("app_cliente_referido_codigo")
        .select("codigo").eq("customer_id", customerId).maybeSingle();
      if (eC) throw eC;
      if (!cod) {
        // Sin letras que se confunden al dictarlas (O/0, I/1, L).
        const ABC = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
        for (let i = 0; i < 6 && !cod; i++) {
          const azar = crypto.getRandomValues(new Uint8Array(6));
          const codigo = Array.from(azar, (n) => ABC[n % ABC.length]).join("");
          const { data, error } = await admin.from("app_cliente_referido_codigo")
            .insert({ customer_id: customerId, codigo }).select("codigo").maybeSingle();
          if (!error) cod = data;
          else if (error.code !== "23505") throw error;
          else {
            // Choque: o el código ya era de otro, o esta persona lo creó en paralelo.
            const { data: ya, error: eYa } = await admin.from("app_cliente_referido_codigo").select("codigo").eq("customer_id", customerId).maybeSingle();
            if (eYa) throw eYa;
            if (ya) cod = ya;
          }
        }
      }
      const { data: refs, error: eRefs } = await admin.from("app_cliente_referidos")
        .select("estado, motivo").eq("referidor_id", customerId);
      if (eRefs) throw eRefs;
      // deno-lint-ignore no-explicit-any
      const premiados = (refs ?? []).filter((r: any) => r.estado === "premiado" && !r.motivo).length;
      return json({
        ok: true, codigo: cod?.codigo ?? null, puntos: 50, minimo: 10,
        // deno-lint-ignore no-explicit-any
        invitados: (refs ?? []).length, pendientes: (refs ?? []).filter((r: any) => r.estado === "pendiente").length,
        premiados, ganados: premiados * 50,
      });
    }

    if (accion === "permisos") {
      const programa = typeof body?.programa === "boolean" ? body.programa : null;
      const promociones = typeof body?.promociones === "boolean" ? body.promociones : null;
      if (programa === null && promociones === null) return json({ ok: false, mensaje: "Sin cambios." });
      const g = await guardarPermisos(customerId, programa, promociones);
      return json({ ok: true, programa: g?.acepta_programa_puntos ?? null, promociones: g?.acepta_promociones ?? null });
    }

    return json({ ok: false, mensaje: "Acción desconocida." }, 400);
  } catch (e) {
    console.error("app-clientes:", accion, (e as any)?.message ?? e);
    traza.fallo = true;
    return json({ ok: false, mensaje: "No se pudo completar. Intenta en un rato." }, 503);
  }
}
