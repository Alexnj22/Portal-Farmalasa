import React, { useEffect, useRef, useState } from 'react';
import FileField from '../common/FileField';
import Notice from '../common/Notice';
import Button from '../common/Button';
import { leerVoucherDeVenta } from '@nucleo/data/preventas';
import { alCambiarLaFoto, avisosDelVoucher, datosDelVoucher, llenarConLectura } from '@nucleo/utils/voucherDeTarjeta';

/**
 * La foto del voucher al cobrar con tarjeta: va primero y llena los datos, que
 * se pueden corregir (`children`). Si no se lee, se escriben a mano. Nunca
 * detiene la venta. `servicios`: el número de servicios del Promerica cuando
 * falta el de tarjeta. `unico`: el POS que sale solo. `onCambiar(cambios, montoLeido)`.
 */
export default function VoucherDeTarjeta({ detalle, sala, monto, servicios, unico, onCambiar, children }) {
    const [leyendo, setLeyendo] = useState(false);
    const [fallo, setFallo] = useState(false);
    // La lectura tarda: al llegar se usa lo ÚLTIMO de la pantalla, y sólo si es de la foto que sigue puesta.
    const ultimo = useRef({});
    useEffect(() => { ultimo.current = { detalle, servicios, unico, onCambiar }; });
    const turno = useRef(0);
    useEffect(() => () => { turno.current += 1; }, []);

    const elegir = async (foto) => {
        const mio = ++turno.current;
        setFallo(false);
        onCambiar(alCambiarLaFoto(detalle, foto));
        setLeyendo(Boolean(foto));
        if (!foto) return;
        const r = await leerVoucherDeVenta(foto, sala);
        if (mio !== turno.current) return;
        setLeyendo(false);
        const { detalle: d, onCambiar: cambiar, ...del } = ultimo.current;
        if (r.error) { setFallo(true); cambiar({ manual: true }); return; }
        cambiar(llenarConLectura(d, r, del), datosDelVoucher(r.leido).monto);
    };

    const verDatos = Boolean(detalle.lectura || detalle.manual || (detalle.foto && !leyendo));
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
