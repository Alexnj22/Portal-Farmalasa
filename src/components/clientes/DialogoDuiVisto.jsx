import React, { useEffect, useState } from 'react';
import { IdCard } from 'lucide-react';
import Button from '../common/Button';
import LiquidModal from '../common/LiquidModal';
import Notice from '../common/Notice';
import PortalInput from '../common/PortalInput';
import SegmentedControl from '../common/SegmentedControl';
import { useToastStore } from '@nucleo/store/toastStore';
import { confirmarDuiVisto, fetchCuentaPorConfirmar, mensajeDeDuiVisto } from '@nucleo/data/duiVisto';
import { duiLegible, duiPorConfirmar, errorDeTelefonoNuevo, porQueNoSeConfirma, resultadoDeDuiVisto, telefonoLegible } from '@nucleo/utils/duiVisto';

/**
 * «DUI visto» (2026-12-22): la sucursal compara el DUI con el que el cliente
 * escribió en la app y pregunta si el teléfono es suyo. Se abre desde su ficha,
 * al entregar una reserva y al canjear puntos; la gemela de la app es
 * `apps/mobile/app/dui-visto.js`.
 *
 * `cuenta` es opcional: quien ya la leyó la pasa y no se vuelve a pedir.
 * `onListo(r)` recibe la respuesta: si el teléfono no era suyo, `r.customer_id`
 * es el cliente que está enfrente, distinto del que se abrió.
 */
export default function DialogoDuiVisto({ customerId, nombre, en, pedido = null, cuenta: inicial = null, onClose, onListo }) {
    const showToast = useToastStore((s) => s.showToast);
    const [cuenta, setCuenta] = useState(inicial);
    const [cargando, setCargando] = useState(!inicial);
    const [error, setError] = useState('');
    const [esSuyo, setEsSuyo] = useState('');
    const [nuevo, setNuevo] = useState('');
    const [ocupado, setOcupado] = useState(false);

    useEffect(() => {
        if (inicial) return undefined;
        let vivo = true;
        fetchCuentaPorConfirmar(customerId)
            .then((c) => {
                if (!vivo) return;
                if (duiPorConfirmar(c)) setCuenta(c);
                else setError(porQueNoSeConfirma(c));
            })
            .catch((e) => { if (vivo) setError(mensajeDeDuiVisto(e)); })
            .finally(() => { if (vivo) setCargando(false); });
        return () => { vivo = false; };
    }, [customerId, inicial]);

    const problema = esSuyo === 'no' ? errorDeTelefonoNuevo(nuevo, cuenta?.telefono) : '';
    const listo = cuenta && (esSuyo === 'si' || (esSuyo === 'no' && !problema));

    const confirmar = async () => {
        setOcupado(true);
        setError('');
        try {
            const r = await confirmarDuiVisto({ customerId, en, pedido, telefonoEsSuyo: esSuyo === 'si', telefonoNuevo: nuevo });
            const m = resultadoDeDuiVisto(r, { en });
            showToast(m.titulo, m.texto, m.tipo);
            onListo?.(r);
        } catch (e) {
            console.error('DialogoDuiVisto: confirmar', e);
            setError(mensajeDeDuiVisto(e));
            setOcupado(false);
        }
    };

    return (
        <LiquidModal open onClose={ocupado ? undefined : onClose} maxWidth="max-w-md" ariaLabel="DUI visto">
            <LiquidModal.Header titulo="DUI visto" subtitulo={nombre} icono={IdCard} onClose={ocupado ? undefined : onClose} />
            <LiquidModal.Body>
                <div className="space-y-5">
                    {cargando && <p className="text-body-sm text-content-3">Cargando…</p>}
                    {cuenta && (
                        <>
                            <div>
                                <p className="text-body-sm text-content-2">Pide el DUI. El número tiene que ser este:</p>
                                <p className="mt-1 text-title font-black tabular-nums text-content">{duiLegible(cuenta.dui_declarado)}</p>
                                <p className="mt-1 text-caption text-content-3">Si no es el mismo, no confirmes.</p>
                            </div>
                            <div className="space-y-2">
                                <p className="text-body-sm text-content-2">¿Es este su teléfono?</p>
                                <p className="text-title font-black tabular-nums text-content">{telefonoLegible(cuenta.telefono)}</p>
                                <SegmentedControl label="¿Es este su teléfono?" value={esSuyo}
                                    onChange={(v) => { setEsSuyo(v); setError(''); }}
                                    options={[{ value: 'si', label: 'Sí, es suyo' }, { value: 'no', label: 'No es suyo' }]} />
                            </div>
                            {esSuyo === 'no' && (
                                <PortalInput name="telefono_nuevo" label="Su teléfono" inputMode="numeric" autoFocus
                                    value={nuevo} placeholder="7777-7777"
                                    onChange={(e) => setNuevo(e.target.value.replace(/[^\d-]/g, '').slice(0, 12))}
                                    hasError={!!nuevo && !!problema} errorMessage={nuevo ? problema : undefined} />
                            )}
                        </>
                    )}
                    {error && <Notice variant="danger">{error}</Notice>}
                </div>
            </LiquidModal.Body>
            <LiquidModal.Footer>
                <Button variant="secondary" disabled={ocupado} onClick={onClose}>Ahora no</Button>
                {cuenta && <Button loading={ocupado} disabled={!listo} onClick={confirmar}>Confirmar DUI</Button>}
            </LiquidModal.Footer>
        </LiquidModal>
    );
}
