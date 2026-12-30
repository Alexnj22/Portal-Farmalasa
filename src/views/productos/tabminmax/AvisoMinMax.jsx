import React, { useEffect } from 'react';
import { Info, X } from 'lucide-react';
import AvatarConEstado from '../../../components/common/AvatarConEstado';
import Button from '../../../components/common/Button';

/**
 * El aviso de Mín/Máx. Cuando trae una acción es la cuenta atrás de publicar, y
 * cerrarlo la cancela: la ✕ sólo lo quitaba de la vista y a los 5 segundos se
 * publicaba igual. Esc hace lo mismo, salvo que haya un diálogo abierto.
 */
export default function AvisoMinMax({ toast, persona = null, onCerrar }) {
    const cancelar = toast.action?.onClick;
    const cerrar = cancelar ?? onCerrar;
    useEffect(() => {
        if (!cancelar) return undefined;
        const alTeclear = (e) => {
            if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[role="dialog"]')) return;
            cancelar();
        };
        document.addEventListener('keydown', alTeclear);
        return () => document.removeEventListener('keydown', alTeclear);
    }, [cancelar]);
    return (
        <div role="status" className={`fixed bottom-6 right-6 z-toast flex items-center gap-3 px-4 py-3 rounded-xl text-white shadow-2xl text-body font-semibold animate-in slide-in-from-bottom-2 ${toast.type === 'error' ? 'bg-danger-solid' : 'bg-brand'}`}>
            {/* La condición es la PERSONA, no su foto: sin foto el avatar pinta su inicial. */}
            {persona ? <AvatarConEstado emp={persona} px={20} marco="" /> : <Info size={15} className="shrink-0" />}
            <span>{toast.message}</span>
            {cancelar && <Button variant="secondary" onClick={cancelar}>{toast.action.label}</Button>}
            <Button variant="ghost" icon={X} iconOnly onClick={cerrar} aria-label={cancelar ? 'Cancelar y cerrar el aviso' : 'Cerrar el aviso'} />
        </div>
    );
}
