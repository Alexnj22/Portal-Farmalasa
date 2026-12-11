// El copago del asegurado de Mapfre, anotado solo al cobrar desde el portal
// (2026-12-11, usuario: «al confirmar la venta, el ingreso a caja se hace
// solo, según la forma en que pagó el asegurado»). Es el MISMO ingreso que
// hace a mano el pago de Mapfre de Mi caja (`operar-caja`, tipo MAPFRE): el
// servidor pone el monto desde el renglón de copago de la factura y el
// concepto con la gestión. Aquí sólo se espera a que la factura llegue —tarda
// hasta un minuto en aparecer— y se la busca por su preventa, no por el monto.
import { anotarIngreso, fetchFacturasMapfre, subirComprobanteOEncolar } from '@nucleo/data/bolsas';
import { datosDeFormaDePago } from '@nucleo/utils/formaDePago';

const ESPERA_MS = 10_000;
const VUELTAS = 18; // tres minutos

const dormir = (ms) => new Promise((ok) => { setTimeout(ok, ms); });

/**
 * `{ ok: true, movimiento }`, `{ ok: true, yaEstaba: true }` o
 * `{ ok: false, pendiente: true }` (la factura no llegó: queda en el pago de
 * Mapfre de Mi caja, con todo ya elegido) o `{ ok: false, error }`. Nunca lanza.
 */
export async function anotarCopagoMapfre({ sala, userId, preventaId, aseguradoId, pago, clave }) {
    try {
        let fotoUrl = null;
        if (pago?.forma && pago.forma !== 'EFECTIVO' && pago.foto) {
            ({ url: fotoUrl } = await subirComprobanteOEncolar(pago.foto, { salaId: sala, userId }));
        }
        for (let i = 0; i < VUELTAS; i += 1) {
            const f = (await fetchFacturasMapfre(sala).catch(() => []))
                .find((x) => Number(x.preventa_id) === Number(preventaId));
            if (f?.estado === 'COBRADA') return { ok: true, yaEstaba: true };
            if (f?.estado === 'POR_COBRAR') {
                const r = await anotarIngreso({
                    sala, monto: Number(f.asegurado), clave, tipo: 'MAPFRE', concepto: 'Pago de asegurado Mapfre',
                    mapfre: { invoice_id: f.id, customer_id: Number(aseguradoId) }, fotoUrl,
                    ...datosDeFormaDePago(pago, fotoUrl),
                });
                if (r?.error) return { ok: false, error: r.error };
                return { ok: true, movimiento: r?.movimiento ?? null };
            }
            await dormir(ESPERA_MS);
        }
        return { ok: false, pendiente: true };
    } catch (error) {
        return { ok: false, error };
    }
}
