// Lo que decide el registro de la app de clientes (2026-12-21).
import { GEO_MH } from "./geoMH.ts";

const limpio = (v: unknown) => String(v ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
const NOMBRE = /^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ'’. -]{2,60}$/;

/** Nombre completo en mayúsculas, o null si falta una parte o trae otra cosa. */
export function nombreDeRegistro(nombres: unknown, apellidos: unknown): string | null {
  const n = limpio(nombres), a = limpio(apellidos);
  return NOMBRE.test(n) && NOMBRE.test(a) ? `${n} ${a}`.toUpperCase() : null;
}

/** Qué parte del nombre falta, en palabras; null si están las dos. */
export function faltaDelNombre(nombres: unknown, apellidos: unknown): string | null {
  const n = limpio(nombres).length < 2, a = limpio(apellidos).length < 2;
  if (n && a) return "Escribe tus nombres y tus apellidos.";
  if (n) return "Escribe tus nombres.";
  return a ? "Escribe tus apellidos." : null;
}

/** ¿La app manda el registro completo? La versión anterior no manda nada de ubicación. */
// deno-lint-ignore no-explicit-any
export const traeUbicacion = (b: any) => [b?.departamento, b?.municipio, b?.distrito].some((x) => x != null);

/** Los tres códigos de Hacienda → los nombres que guarda la ficha. Null si no cuadran. */
export function ubicacionDeCodigos(dep: unknown, mun: unknown, dis: unknown) {
  const d = GEO_MH.find((x) => x.codigo === dep);
  const m = d?.municipios.find((x) => x.codigo === mun);
  const t = m?.distritos.find(([c]) => c === dis);
  return d && m && t ? { departamento: d.nombre, municipio: m.nombre, distrito: t[1] } : null;
}

// ── La cuenta sin «DUI visto» ──────────────────────────────────────────────
// Lista BLANCA: comprar y ver sus pedidos. Una acción nueva queda cerrada hasta
// que alguien la agregue aquí. Puntos, facturas, créditos, chat y datos
// fiscales esperan a que la sucursal vea el DUI.
export const SIN_DUI_VISTO = new Set([
  "resumen", "salir", "cerrar_otras_sesiones", "borrar_cuenta", "avisos", "permisos",
  "documentos_estado", "aceptar_documentos",
  "ofertas", "historias", "historia_vista", "banners_mios",
  "reserva_terminos", "reserva_existencias", "carrito_existencias", "pago_preparar",
  "reservar", "reservar_carrito", "pagar_reserva", "mis_reservas", "cancelar_reserva",
  "pedido_a_sucursal", "prorrogar_reserva", "pedir_prorroga",
  "receta_subir_url", "receta_confirmar", "quitar_receta",
  "bandeja", "bandeja_leida", "bandeja_no_leida", "bandeja_ocultar", "bandeja_recuperar",
  "invitado_ligar",
  "giros_buscar", // catálogo público: el carrito lo pide para el crédito fiscal
]);
const RESUMEN = [
  "ok", "pendiente", "nombre", "cumpleanos", "empleado", "prueba", "programa", "consentimiento", "acepta_avisos",
  "reservas_abiertas", "reservas_listas", "reservas_productos",
];
/** El resumen sin puntos ni código. Lo demás va vacío, como lo espera la app. */
// deno-lint-ignore no-explicit-any
export const resumenSinDuiVisto = (b: any) => (!b || b.ok !== true ? b : {
  ...Object.fromEntries(RESUMEN.filter((k) => k in b).map((k) => [k, b[k]])),
  codigo: null, wallet_serial: null, google_wallet: false, nivel: null, cupon: null, cupones_regalo: [],
  saldo: 0, equivale: 0, acumulados: 0, canjeados: 0, vencimientos: [], movimientos: [], movimientos_total: 0,
  chat_sin_leer: 0, chat: { sin_leer: 0, abierta: false },
  mayorista: null, tratamientos: [], encuesta: null, inyecciones_pendientes: 0, creditos: null, saldo_a_favor: null,
  alcance: "completo", dui_por_confirmar: true,
});
