import React from 'react';
import { Loader2 } from 'lucide-react';
import Button from './Button';
import Notice from './Notice';
import { usePiezaDiferida } from '../../plataforma/piezaDiferida';

const traer = () => import('./CargadorDeFoto');

/**
 * `CargadorDeFoto` para las listas donde casi nadie pone una foto (Productos y
 * Laboratorios): se baja al abrir la fila, no al entrar. Mismas props. Mientras
 * llega guarda el mismo lugar; si no llega, se puede reintentar ahí mismo.
 */
export default function CargadorDeFotoDiferido(props) {
    const { Pieza, fallo, reintentar } = usePiezaDiferida(traer);
    if (Pieza) return <Pieza {...props} />;
    if (fallo) {
        return (
            <div className="space-y-2 max-w-[240px]">
                <Notice variant="warning" compact>No se pudo abrir la foto. Revisa tu conexión.</Notice>
                <Button variant="secondary" size="sm" onClick={reintentar}>Reintentar</Button>
            </div>
        );
    }
    return (
        <div role="status" aria-label="Cargando la foto"
            className={`w-full aspect-square flex items-center justify-center border-2 border-dashed border-divider bg-surface-card text-content-3 ${props.horizontal ? 'max-w-[176px]' : 'max-w-[240px]'} ${props.redondo ? 'rounded-full' : 'rounded-2xl'}`}>
            <Loader2 size={24} className="animate-spin" aria-hidden="true" />
        </div>
    );
}
