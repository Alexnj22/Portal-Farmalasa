import React, { useEffect, useRef, useState } from 'react';
import FileField from '../common/FileField';
import Notice from '../common/Notice';
import Button from '../common/Button';
import { leerVoucherDeVenta } from '@nucleo/data/preventas';
import { avisosDelVoucher, datosDelVoucher, voucherLegible } from '@nucleo/utils/voucherDeTarjeta';

const SIN_LEER = { terminal: '', escrito: false, boleta: '', ultimos4: '', autorizacion: '' };

/**
 * La foto del voucher al cobrar con tarjeta: va primero y llena los datos, que
 * se pueden corregir (`children`). Si no se lee, se escriben a mano. Nunca
 * detiene la venta. `servicios`: el número de servicios del Promerica cuando
 * falta el de tarjeta. `onCambiar(cambios, montoLeido)`.
 */
export default function VoucherDeTarjeta({ detalle, sala, monto, servicios, onCambiar, children }) {
    const [leyendo, setLeyendo] = useState(false);
    const [fallo, setFallo] = useState(false);
    // La lectura tarda: al llegar se usa lo ÚLTIMO de la pantalla, y sólo si es de la foto que sigue puesta.
    const ultimo = useRef({});
    useEffect(() => { ultimo.current = { onCambiar, servicios }; });
    const turno = useRef(0);
    useEffect(() => () => { turno.current += 1; }, []);

    const elegir = async (foto) => {
        const mio = ++turno.current;
        setFallo(false);
        onCambiar({ foto: foto ?? null, lectura: null, ...(detalle.lectura ? SIN_LEER : {}) });
        setLeyendo(Boolean(foto));
        if (!foto) return;
        const r = await leerVoucherDeVenta(foto, sala);
        if (mio !== turno.current) return;
        setLeyendo(false);
        if (r.error) { setFallo(true); return; }
        if (!voucherLegible(r)) { ultimo.current.onCambiar({ lectura: r }); return; }
        const { monto: leido, ...datos } = datosDelVoucher(r.leido);
        const llenos = Object.fromEntries(Object.entries(datos).filter(([, v]) => v));
        ultimo.current.onCambiar({
            lectura: r, ...llenos,
            ...(r.pos ? { terminal: r.pos.terminal, escrito: r.pos.registrado ? false : ultimo.current.servicios ?? false } : {}),
        }, leido);
    };

    const verDatos = Boolean(detalle.lectura) || fallo || detalle.manual;
    const avisos = fallo ? ['No se pudo leer la foto. Escribe los datos.']
        : avisosDelVoucher({ lectura: detalle.lectura, total: monto, branchId: sala });
    return (
        <div className="space-y-2" data-campo="voucher">
            <FileField label="Foto del voucher" accept="image/*" file={detalle.foto ?? null} onChange={elegir}
                conEditor={false} density="sm" busy={leyendo} busyLabel="Leyendo el voucher…" />
            {avisos.length > 0 && (
                <Notice variant="warning" compact>
                    <span className="flex flex-col gap-1" role="status">{avisos.map((t) => <span key={t}>{t}</span>)}</span>
                </Notice>
            )}
            {verDatos ? children : (
                <Button size="sm" variant="ghost" onClick={() => onCambiar({ manual: true })}>Escribir los datos a mano</Button>
            )}
        </div>
    );
}
