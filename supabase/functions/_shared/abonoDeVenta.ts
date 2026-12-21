// Abonar en el acto al crédito de una venta recién emitida (pago mixto,
// 2026-12-11).
//
// POR QUÉ. La caja acepta UNA forma de pago por venta. Decisión del usuario,
// mientras se use la caja: «enviémoslo como lo hace la caja… pasa a crédito y se
// abona automáticamente según la forma de pago establecida». Así sale ante
// Hacienda una venta al crédito (condicionOperacion 2, a 30 días: verificado con
// dos DTE reales en `sales-dte`) y cada forma con que pagó el cliente se abona a
// ESE crédito. Cuando el portal emita directo, el mixto va con sus pagos en el
// DTE y esto se retira.
//
// El abono es el MISMO camino de `creditos-erp` (`abonarEnOrigen`), con sus dos
// relecturas: antes, para no abonar más que el saldo; después, para guardar el
// saldo que el origen dice. Y la misma bitácora (`creditos_abonos_portal`), que
// es lo que suma el efectivo al corte (`cobros_portal_en_efectivo`): la venta
// al crédito no entra al esperado de nadie; el abono en efectivo, sí.
//
// ⚠️ Un abono en el origen NO se deshace. Por eso: en serie, parando en el
// primero que falla, y sin reintentar. Lo que no se abonó queda a crédito y se
// abona desde Cuentas por cobrar.

import { abonarEnOrigen, abrirSala, creditosDeLaSala, getSessionCookie } from "./creditos.ts";
import { MENSAJE_PENDIENTE, reposicionPendiente } from "./reponerAbono.ts";

// deno-lint-ignore no-explicit-any
type Db = any;

/** Cómo se llama cada forma de pago del cobro en el formulario de abono del origen. */
export const FORMA_DE_ABONO: Record<string, string> = {
  contado: "Efectivo", tarjeta: "Tarjeta", transferencia: "Transferencia", cheque: "Cheque",
};

export interface Abono { pago: string; monto: number; detalle?: Record<string, unknown> }
export interface ResultadoAbono { ok: boolean; monto: number; pago: string; saldo_despues?: number; error?: string; sin_bitacora?: boolean }

/** El documento que se anota con el abono: lo que identifica el pago (boleta, referencia, cheque). */
export function documentoDelAbono(a: Abono): string {
  const d = (k: string) => String(a.detalle?.[k] ?? "").trim();
  if (a.pago === "tarjeta") {
    return [d("boleta") && `BOL ${d("boleta")}`, d("ultimos4") && `TARJ ${d("ultimos4")}`,
            d("autorizacion") && `AUT ${d("autorizacion").toUpperCase()}`].filter(Boolean).join(" ");
  }
  if (a.pago === "transferencia") return [d("banco"), d("referencia") && `REF ${d("referencia")}`].filter(Boolean).join(" ");
  if (a.pago === "cheque") return [d("banco"), d("numero") && `NUM ${d("numero")}`].filter(Boolean).join(" ");
  return "";
}

/** Fecha de hoy en El Salvador (UTC−6, sin horario de verano). */
const hoySV = () => new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);

/**
 * Abona, en orden, cada pago al crédito de la factura `facturaErp`. Devuelve el
 * crédito (si apareció) y un resultado por abono. Nunca lanza: lo que falla se
 * dice en su renglón y los siguientes no se intentan.
 */
export async function abonarVentaACredito(admin: Db, args: {
  sala: number; erpSucursal: number; facturaErp: string; abonos: Abono[]; quien: string;
  creds: { username: string; password: string };
  // Se anota ANTES de cada abono, para que un corte a la mitad deje dicho qué se mandó.
  anotar: (progreso: Record<string, unknown>) => Promise<unknown>;
}): Promise<{ credito: { id: string; total: number } | null; abonos: ResultadoAbono[] }> {
  const pendientes = (desde: number, error: string): ResultadoAbono[] =>
    args.abonos.slice(desde).map((a, i) => ({ ok: false, monto: a.monto, pago: a.pago, error: i === 0 ? error : "No se intentó." }));

  let cookie: string;
  let delDia: Awaited<ReturnType<typeof creditosDeLaSala>>;
  try {
    cookie = await getSessionCookie(args.creds.username, args.creds.password);
    await abrirSala(cookie, args.erpSucursal);
    delDia = await creditosDeLaSala(cookie, args.erpSucursal, hoySV(), hoySV());
  } catch (e) {
    console.error(`[abonoDeVenta] leer créditos sala=${args.sala}: ${(e as Error).message}`);
    return { credito: null, abonos: pendientes(0, "No se pudieron leer los créditos: abónalo desde Cuentas por cobrar.") };
  }
  // El crédito es el de ESTA factura, y ningún otro. Sin él no se adivina.
  const vivo = delDia.find((c) => c.factura_erp === args.facturaErp);
  if (!vivo) return { credito: null, abonos: pendientes(0, "El crédito todavía no aparece: abónalo desde Cuentas por cobrar.") };
  const credito = { id: vivo.credito, total: vivo.total };
  // Un abono corregido de este crédito espera entrar: otro abono igual se confundiría con él.
  if (await reposicionPendiente(admin, args.sala, credito.id)) {
    return { credito, abonos: pendientes(0, `${MENSAJE_PENDIENTE} O abónalo desde Cuentas por cobrar.`) };
  }
  await espejo(admin, args.sala, delDia);

  const resultados: ResultadoAbono[] = [];
  let saldo = vivo.saldo;
  for (let i = 0; i < args.abonos.length; i++) {
    const a = args.abonos[i];
    const forma = FORMA_DE_ABONO[a.pago];
    const monto = Math.round(Number(a.monto) * 100) / 100;
    if (!forma || !(monto > 0)) { resultados.push(...pendientes(i, "Forma o monto inválido.")); break; }
    if (monto > saldo + 0.004) {
      resultados.push(...pendientes(i, `El crédito debe ${saldo.toFixed(2)}: no se abona más que eso.`));
      break;
    }
    await args.anotar({ abonando: i, credito: credito.id });
    let r: Awaited<ReturnType<typeof abonarEnOrigen>>;
    try {
      r = await abonarEnOrigen(cookie, credito.id, monto, forma, documentoDelAbono(a));
    } catch (e) {
      // No contestó: pudo haber abonado. No se sigue ni se reintenta.
      console.error(`[abonoDeVenta] abonar credito=${credito.id}: ${(e as Error).message}`);
      resultados.push(...pendientes(i, "No se sabe si el abono entró: revísalo en Cuentas por cobrar antes de abonar."));
      break;
    }
    if (!r.ok) { resultados.push(...pendientes(i, "La caja no aceptó el abono: abónalo desde Cuentas por cobrar.")); break; }

    // Relectura: el saldo que se guarda es el que el origen dice.
    const esperado = Math.round((saldo - monto) * 100) / 100;
    let saldoDespues = esperado;
    try {
      const post = await creditosDeLaSala(cookie, args.erpSucursal, vivo.fecha, vivo.fecha);
      const fila = post.find((c) => c.credito === credito.id);
      if (fila) saldoDespues = fila.saldo;
      await espejo(admin, args.sala, post);
    } catch (e) {
      console.error(`[abonoDeVenta] releer credito=${credito.id}: ${(e as Error).message}`);
    }
    /* Esta fila es lo que suma `cobros_portal_en_efectivo`: sin ella, el
     * efectivo del abono queda fuera del esperado del corte (Revisión,
     * 2026-12-21). Se reintenta, y si igual no entra, se anota la falla con
     * la fila entera —para escribirla a mano— y se avisa a Soporte. */
    const filaAbono = {
      branch_id: args.sala, credito_erp: credito.id, factura_erp: vivo.factura_erp, cliente: vivo.cliente,
      monto, forma, documento: documentoDelAbono(a) || null, saldo_antes: saldo, saldo_despues: saldoDespues,
      abonado_por: args.quien, erp_abono_id: r.datos.id_abono_credito ? String(r.datos.id_abono_credito) : null,
    };
    let eLog: { message: string } | null = null;
    for (let intento = 0; intento < 3; intento++) {
      if (intento) await new Promise((ok) => setTimeout(ok, 500 * intento));
      ({ error: eLog } = await admin.from("creditos_abonos_portal").insert(filaAbono));
      if (!eLog) break;
    }
    if (eLog) {
      console.error(`[abonoDeVenta] bitácora credito=${credito.id}: ${eLog.message}`);
      try {
        const { error: eFalla } = await admin.rpc("registrar_error_servidor", {
          p_funcion: "abono-de-venta", p_accion: "bitacora", p_mensaje: `El abono entró y no quedó anotado: ${eLog.message}`.slice(0, 1000),
          p_detalle: { fila: filaAbono }, p_employee: args.quien, p_branch: args.sala,
        });
        if (eFalla) console.error(`[abonoDeVenta] no se anotó la falla: ${eFalla.message}`);
      } catch (e) {
        console.error(`[abonoDeVenta] no se anotó la falla: ${(e as Error).message}`);
      }
    }
    const avisos = [
      eLog ? "El abono entró, pero no quedó anotado en el portal y no va a sumar en el corte. Avísale a Soporte." : null,
      Math.abs(saldoDespues - esperado) > 0.004 ? `El abono entró, pero el crédito quedó en ${saldoDespues.toFixed(2)} y se esperaba ${esperado.toFixed(2)}.` : null,
    ].filter(Boolean);
    resultados.push({
      ok: true, monto, pago: a.pago, saldo_despues: saldoDespues,
      ...(eLog ? { sin_bitacora: true } : {}),
      ...(avisos.length ? { error: avisos.join(" ") } : {}),
    });
    saldo = saldoDespues;
  }
  return { credito, abonos: resultados };
}

async function espejo(admin: Db, sala: number, filas: Awaited<ReturnType<typeof creditosDeLaSala>>) {
  if (!filas.length) return;
  const { error } = await admin.rpc("sync_creditos_batch", { p_filas: filas.map((c) => ({ ...c, branch_id: sala })) });
  if (error) console.error(`[abonoDeVenta] espejo: ${error.message}`);
}
