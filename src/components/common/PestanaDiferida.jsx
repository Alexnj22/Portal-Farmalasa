import React from 'react';
import Button from './Button';
import Notice from './Notice';
import { LoadingState } from './StateViews';
import { usePiezaDiferida } from '../../plataforma/piezaDiferida';

/**
 * Una pestaña que se baja al abrirla, no al entrar a la vista. Si no llega se
 * puede reintentar ahí mismo, sin tumbar la vista. `traer` tiene que ser siempre
 * la misma función (fuera del componente); lo demás son las props de la pestaña.
 */
export default function PestanaDiferida({ traer, ...props }) {
    const { Pieza, fallo, reintentar } = usePiezaDiferida(traer);
    if (Pieza) return <Pieza {...props} />;
    if (fallo) {
        return (
            <div className="space-y-3 max-w-md">
                <Notice variant="warning">No se pudo abrir esta pestaña. Revisa el internet de este equipo.</Notice>
                <Button variant="secondary" onClick={reintentar}>Reintentar</Button>
            </div>
        );
    }
    return <LoadingState />;
}
