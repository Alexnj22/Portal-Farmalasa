import React, { useState } from 'react';
import { Printer } from 'lucide-react';
import Button from '../../components/common/Button';
import { reimprimirVenta } from '@nucleo/data/preventas';
import { imprimirTicketDeLaCaja } from '../../plataforma/impresoraDeLaCaja';
import { useToastStore } from '@nucleo/store/toastStore';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';

/**
 * Reimprimir una venta desde su detalle en Ventas.
 *
 * El papel es el MISMO que da la caja: se le pide su ticket (`preventa-caja`,
 * acción `reimprimir`) y va al programa de impresión de esta computadora, como
 * el cobro. Con sello, el fiscal; sin sello, el ticket simple del cobro. Quien
 * no opera la caja no ve el botón, y una venta anulada no se reimprime.
 */
export default function BotonReimprimir({ venta, anulada }) {
    const [enviando, setEnviando] = useState(false);
    const showToast = useToastStore((s) => s.showToast);
    if (anulada) return null;

    const reimprimir = async () => {
        setEnviando(true);
        const r = await reimprimirVenta(venta.id);
        if (!r?.ok) {
            setEnviando(false);
            showToast('No se reimprimió', r?.error ?? 'Algo falló. Intenta otra vez.', 'error');
            return;
        }
        try {
            await imprimirTicketDeLaCaja(r.ticket, r.pago ?? { efectivo: 0, cambio: 0 });
            useStaff.getState().appendAuditLog('VENTA_REIMPRESA', String(venta.id), {
                documento: r.venta?.documento ?? venta.tipo_documento, numero: r.venta?.numero ?? venta.correlativo,
                branch_id: venta.branch_id ?? null,
            });
            showToast('Reimpresa', 'Mandamos el ticket a la impresora de la caja.', 'success');
        } catch {
            showToast('No se imprimió', 'Esta computadora no tiene la impresora de la caja. Reimprime desde la computadora de la caja.', 'warning');
        } finally {
            setEnviando(false);
        }
    };

    return (
        <Button variant="secondary" size="sm" icon={Printer} loading={enviando} onClick={reimprimir}>
            Reimprimir
        </Button>
    );
}
