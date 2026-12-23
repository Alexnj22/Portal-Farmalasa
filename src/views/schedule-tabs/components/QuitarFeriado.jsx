import React, { useEffect, useState } from 'react';
import ConfirmModal from '../../../components/common/ConfirmModal';
import PortalTextarea from '../../../components/common/PortalTextarea';
import { SkeletonText } from '../../../components/common/StateViews';
import { feriadoPorQuitar } from '@nucleo/data/system';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { rotuloCampo } from '@nucleo/utils/rotuloDeCampo';
import { motivoCompleto, resumenDelCambio, textoDeQuitarFeriado } from '@nucleo/utils/quitarFeriado';

// Antes de quitar un feriado, o de cambiarle el día o las sucursales (`cambio`): qué dice la ley, a cuántos afecta y por qué se
// quita. Sólo Talento Humano; la base lo vuelve a comprobar todo.
export default function QuitarFeriado({ feriado, cambio = null, onClose, onListo }) {
    const deleteHoliday = useStaffStore((s) => s.deleteHoliday);
    const updateHoliday = useStaffStore((s) => s.updateHoliday);
    const sucursales = useStaffStore((s) => s.branches);
    const showToast = useToastStore((s) => s.showToast);
    const [datos, setDatos] = useState(null);
    const [error, setError] = useState(null);
    const [motivo, setMotivo] = useState('');
    const [quitando, setQuitando] = useState(false);

    useEffect(() => {
        let vigente = true;
        feriadoPorQuitar(feriado.id)
            .then((d) => vigente && setDatos(d))
            .catch((e) => vigente && setError(mensajeAmigable(e, 'No se pudo consultar el feriado. Intenta de nuevo.')));
        return () => { vigente = false; };
    }, [feriado.id]);

    const texto = datos && textoDeQuitarFeriado(datos, cambio && resumenDelCambio(cambio, sucursales));
    const cerrado = !!(error || texto?.frenado);

    const quitar = async () => {
        setQuitando(true);
        try {
            if (cambio) await updateHoliday(feriado.id, cambio, motivo.trim());
            else await deleteHoliday(feriado.id, motivo.trim());
            showToast(cambio ? 'Feriado cambiado' : 'Feriado quitado', feriado.name, 'success');
            onClose();
            onListo?.();
        } catch (e) {
            showToast(cambio ? 'No se cambió el feriado' : 'No se quitó el feriado', mensajeAmigable(e, 'Intenta de nuevo.'), 'error');
        } finally { setQuitando(false); }
    };

    return (
        <ConfirmModal
            isOpen onClose={onClose} isProcessing={quitando}
            title={`${cambio ? 'Cambiar' : 'Quitar'} «${feriado.name}»`}
            confirmText={cerrado ? 'Entendido' : cambio ? 'Cambiar feriado' : 'Quitar feriado'}
            isDestructive={!cerrado} hideCancel={cerrado}
            confirmDisabled={!cerrado && (!texto || !motivoCompleto(motivo))}
            onConfirm={cerrado ? onClose : quitar}
            message={error ? <p role="alert">{error}</p> : !texto ? <SkeletonText lines={4} /> : (
                <div className="text-left space-y-3">
                    <div>
                        <p className="font-bold text-content">{texto.cuando}</p>
                        <p>{[texto.repite, texto.personas].filter(Boolean).join(' ')}</p>
                    </div>
                    {texto.frenado ? <p role="alert" className="font-bold text-danger-text">{texto.frenado}</p> : (
                        <>
                            <p className="font-bold text-danger-text">{texto.titulo}</p>
                            {texto.intro && <p>{texto.intro}</p>}
                            <ul className="list-disc pl-5 space-y-1">
                                {texto.consecuencias.map((c) => <li key={c}>{c}</li>)}
                            </ul>
                            <label className="block">
                                <span className={rotuloCampo('text-content-2', { denso: true })}>{cambio ? 'Por qué se cambia' : 'Por qué se quita'}</span>
                                <PortalTextarea value={motivo} onChange={(e) => setMotivo(e.target.value)} rows={2} placeholder={cambio ? 'Ej: la fecha estaba mal' : 'Ej: se registró dos veces'} />
                            </label>
                        </>
                    )}
                </div>
            )}
        />
    );
}
