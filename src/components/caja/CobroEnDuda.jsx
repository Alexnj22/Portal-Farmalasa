import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw, Wallet } from 'lucide-react';
import Button from '../common/Button';
import IconoEnCaja from '../common/IconoEnCaja';
import Notice from '../common/Notice';
import PortalInput from '../common/PortalInput';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { hora12 } from '@nucleo/utils/hora';
import { copagoEnTexto, llevaTarjeta, nombreDeForma, queHacer, renglonesDeLoGuardado, TITULO_DEL_CASO } from '@nucleo/utils/enQueQuedoElCobro';

/**
 * En lugar de la venta cuando no se sabe si se cobró, o falta terminarla
 * (2026-12-24). No tiene cómo cobrarla otra vez: sólo revisar, o terminar lo que
 * la caja ya guardó con la forma de pago con que quedó.
 */
export default function CobroEnDuda({ referencia, cliente, duda, revisando, terminando, onRevisar, onTerminar, onOtra }) {
    const [recibido, setRecibido] = useState('');
    const { caso, guardada } = duda;
    const porTerminar = caso === 'guardada' && Boolean(guardada);
    const total = Number(guardada?.total ?? duda.total) || 0;
    const enEfectivo = porTerminar && guardada.pago === 'contado';
    const recibidoNum = Number(recibido) || 0;
    const falta = enEfectivo && recibidoNum < total;
    // Si no se sabe con qué se pagó (se abrió así), se avisa como si fuera tarjeta.
    const tarjeta = duda.tarjeta || llevaTarjeta(guardada?.pago, guardada?.mixto) || guardada?.copago?.forma_pago === 'TARJETA' || (!guardada && !duda.pago);

    // El foco al primer paso, y otra vez si el aviso cambia de «revisar» a
    // «terminar». Un botón que carga se apaga y lo pierde: al volver, se le devuelve.
    const caja = useRef(null);
    const antes = useRef(null);
    useEffect(() => {
        const paso = `${caso}|${porTerminar}`;
        if (revisando || terminando) return;
        if (antes.current === paso && document.activeElement && document.activeElement !== document.body) return;
        antes.current = paso;
        (caja.current?.querySelector('input[name="recibido"]') ?? caja.current?.querySelector('[data-primero]'))?.focus();
    }, [caso, porTerminar, revisando, terminando]);
    const salir = useRef(null);
    useEffect(() => { salir.current = terminando ? null : onOtra; });
    useEffect(() => {
        const alTeclado = (e) => {
            if (e.key !== 'Escape' || document.querySelector('[role="dialog"]')) return;
            e.preventDefault();
            salir.current?.();
        };
        window.addEventListener('keydown', alTeclado);
        return () => window.removeEventListener('keydown', alTeclado);
    }, []);

    const terminar = () => { if (!falta && !terminando) onTerminar(enEfectivo ? recibidoNum : total); };
    return (
        <section ref={caja} data-surface="card" aria-labelledby="cobro-en-duda" className="p-5 md:p-6 max-w-lg mx-auto flex flex-col gap-4">
            <div className="flex items-start gap-3">
                <IconoEnCaja tamano="lg" forma="circulo" tono="warning"><AlertTriangle size={26} strokeWidth={1.5} aria-hidden="true" /></IconoEnCaja>
                <div className="min-w-0" role="alert">
                    <h2 id="cobro-en-duda" className="text-title font-black text-content">{TITULO_DEL_CASO[caso] ?? TITULO_DEL_CASO.no_se_sabe}</h2>
                    <p className="text-body text-content-2">
                        {[referencia ? `#${referencia}` : null, cliente ?? 'Cliente frecuente', total > 0 ? formatMoney(total) : null].filter(Boolean).join(' · ')}
                    </p>
                </div>
            </div>
            <ul className="flex flex-col gap-1.5 text-body text-content">
                {queHacer({ caso, tarjeta, otraForma: duda.otraForma, pago: duda.pago !== guardada?.pago ? duda.pago : null })
                    .map((t, i) => <li key={t} className={i === 0 ? 'font-bold' : ''}>{t}</li>)}
            </ul>
            {porTerminar && (
                <div className="rounded-xl bg-brand/10 p-3">
                    <p className="text-label font-bold text-content-2">Quedó guardada con</p>
                    {renglonesDeLoGuardado(guardada).map((t) => <p key={t} className="text-body font-bold text-content tabular-nums break-words">{t}</p>)}
                    {copagoEnTexto(guardada.copago) && (
                        <p className="mt-1 text-body text-content tabular-nums break-words">Copago del asegurado: <span className="font-bold">{copagoEnTexto(guardada.copago)}</span></p>
                    )}
                </div>
            )}
            {duda.error && <Notice variant="warning" compact>{duda.error}</Notice>}
            {enEfectivo && (
                <div className="flex items-end gap-4">
                    <div className="flex-1 min-w-0">
                        <PortalInput label="Recibido" name="recibido" prefix="$" inputMode="decimal" value={recibido} placeholder="0.00" readOnly={terminando}
                            onChange={(e) => setRecibido(e.target.value.replace(/[^\d.]/g, '').slice(0, 8))}
                            onKeyDown={(e) => { if (e.key === 'Enter') terminar(); }} />
                    </div>
                    <p className="shrink-0 pb-1 text-right">
                        <span className="block text-label font-semibold text-content-2">Vuelto</span>
                        <span className="text-title-lg font-black tabular-nums text-content">{recibidoNum && !falta ? formatMoney(recibidoNum - total) : '—'}</span>
                    </p>
                </div>
            )}
            <div className="flex flex-col gap-2">
                {porTerminar ? (
                    <Button size="lg" icon={Wallet} loading={terminando} disabled={falta} onClick={terminar} data-primero>
                        {falta ? 'Escribe lo recibido' : guardada.pago === 'mixto' ? 'Terminar el cobro' : `Terminar con ${nombreDeForma(guardada.pago)}`}
                    </Button>
                ) : (
                    <Button size="lg" icon={RefreshCw} loading={revisando} onClick={() => onRevisar()} data-primero>Revisar si se cobró</Button>
                )}
                <Button variant="secondary" disabled={terminando} onClick={onOtra}>Atender otra venta</Button>
            </div>
            <p role="status" className="text-body-sm text-content-2 text-center">
                {duda.sinLeer ? 'No se pudo revisar. Intenta otra vez.'
                    : duda.revisadoAt && !porTerminar ? `Se vuelve a revisar solo. Última vez: ${hora12(duda.revisadoAt)}` : ''}
            </p>
        </section>
    );
}
