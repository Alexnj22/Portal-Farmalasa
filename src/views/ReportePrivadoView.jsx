import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { FileX2, WifiOff } from 'lucide-react';
import Button from '../components/common/Button';
import { EmptyState, LoadingState } from '../components/common/StateViews';
import { leerReportePrivado } from '@nucleo/data/reportesPrivados';

/**
 * Un reporte suelto, a pantalla completa y por su enlace.
 *
 * Va dentro de un marco AISLADO (`sandbox` sin `allow-same-origin`): el reporte
 * trae su propio código y así no alcanza la sesión ni los datos del portal.
 */
export default function ReportePrivadoView() {
    const { clave } = useParams();
    const [intento, setIntento] = useState(0);
    const [estado, setEstado] = useState({ fase: 'cargando', url: null });

    useEffect(() => {
        let vivo = true;
        let url = null;
        leerReportePrivado(clave)
            .then(({ html, error }) => {
                if (!vivo) return;
                if (error) { setEstado({ fase: 'fallo', url: null }); return; }
                if (!html) { setEstado({ fase: 'no-esta', url: null }); return; }
                url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
                setEstado({ fase: 'listo', url });
            })
            .catch(() => { if (vivo) setEstado({ fase: 'fallo', url: null }); });
        return () => { vivo = false; if (url) URL.revokeObjectURL(url); };
    }, [clave, intento]);

    if (estado.fase === 'listo') {
        return (
            <iframe
                title="Reporte"
                src={estado.url}
                sandbox="allow-scripts allow-downloads"
                className="fixed inset-0 w-full h-[100dvh] border-0 bg-surface-page"
            />
        );
    }

    return (
        <div className="fixed inset-0 flex items-center justify-center bg-surface-page">
            {estado.fase === 'cargando' && <LoadingState label="Abriendo el reporte" />}
            {estado.fase === 'no-esta' && (
                <EmptyState
                    icon={FileX2}
                    title="No puedes ver este reporte"
                    subtitle="El enlace no es correcto o tu cargo no tiene acceso."
                />
            )}
            {estado.fase === 'fallo' && (
                <EmptyState
                    icon={WifiOff}
                    title="No se pudo abrir el reporte"
                    subtitle="Revisa tu conexión e intenta otra vez."
                    action={(
                        <Button onClick={() => { setEstado({ fase: 'cargando', url: null }); setIntento((n) => n + 1); }}>
                            Reintentar
                        </Button>
                    )}
                />
            )}
        </div>
    );
}
