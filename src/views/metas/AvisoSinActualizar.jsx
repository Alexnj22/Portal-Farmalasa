import React from 'react';
import { RefreshCw } from 'lucide-react';
import Button from '../../components/common/Button';
import Notice from '../../components/common/Notice';

/** La relectura falló y lo de antes sigue en pantalla: se dice, con su salida. */
export default function AvisoSinActualizar({ motivo, onReintentar, children = 'No se pudo actualizar. Lo de abajo puede estar atrasado.' }) {
    if (!motivo) return null;
    return (
        <div role="status">
            <Notice variant="warning">
                <span className="flex flex-wrap items-center justify-between gap-2">
                    <span>{children}</span>
                    <Button variant="secondary" size="sm" icon={RefreshCw} onClick={onReintentar}>Reintentar</Button>
                </span>
            </Notice>
        </div>
    );
}
