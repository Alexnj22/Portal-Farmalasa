import React, { useCallback, useEffect, useRef, useState } from 'react';
import { IdCard, PowerOff, Printer } from 'lucide-react';
import Button from '../common/Button';
import ConfirmModal from '../common/ConfirmModal';
import { carneNuevo, apagarCarneAnterior, fetchCarnesSinEstrenar } from '@nucleo/data/carnes';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { fechaTexto } from '@nucleo/utils/fecha';
import { nuevoUuid } from '@nucleo/utils/distribucionComercial';

/**
 * El carné de plástico en el perfil: reimprimirlo, dar uno nuevo y apagar el
 * anterior.
 *
 * Al dar uno nuevo el anterior SIGUE sirviendo hasta que la persona pase el
 * nuevo por primera vez: se imprimen antes y se entregan después, y nadie se
 * queda sin marcar en el medio. «Apagar el anterior» es para uno perdido.
 *
 * `imprimir(valor)` arma la hoja; sin valor, la del carné que tenga.
 */
export default function CarneDePlastico({ employeeId, nombre, puedeCambiar, imprimir }) {
    // undefined = leyendo · null = no hay nuevo · false = no se pudo leer
    const [espera, setEspera] = useState(undefined);
    const [preguntando, setPreguntando] = useState(null);   // 'nuevo' | 'apagar'
    const [ocupado, setOcupado] = useState(false);
    // La misma clave para todos los intentos de UN carné nuevo.
    const clave = useRef(null);

    const releer = useCallback(async () => {
        if (!puedeCambiar || !employeeId) return;
        try {
            const lista = await fetchCarnesSinEstrenar();
            setEspera(lista.find(c => String(c.employee_id) === String(employeeId)) || null);
        } catch { setEspera(false); }
    }, [puedeCambiar, employeeId]);
    useEffect(() => { clave.current = null; setEspera(undefined); releer(); }, [releer]);

    const { showToast } = useToastStore.getState();

    const darNuevo = async () => {
        if (ocupado) return;
        setOcupado(true);
        try {
            clave.current ||= nuevoUuid();
            const r = await carneNuevo(employeeId, clave.current);
            clave.current = null;
            setPreguntando(null);
            await imprimir(r.valor);
        } catch (err) {
            showToast('No se dio el carné nuevo', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
        } finally {
            setOcupado(false);
            releer();
        }
    };

    const apagar = async () => {
        if (ocupado) return;
        setOcupado(true);
        try {
            const r = await apagarCarneAnterior(employeeId);
            showToast(r?.apagado ? 'Carné anterior apagado' : 'No había nada que apagar',
                r?.apagado ? 'Ya sólo sirve el nuevo.' : 'Esta persona ya usa su carné nuevo.', 'success');
            setPreguntando(null);
        } catch (err) {
            showToast('No se apagó el carné anterior', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
        } finally {
            setOcupado(false);
            releer();
        }
    };

    return (
        <div className="mt-2 flex flex-col items-center gap-2">
            <div className="flex flex-wrap justify-center gap-2">
                <Button variant="secondary" size="sm" icon={Printer} onClick={() => imprimir()}>
                    {espera ? 'Reimprimir el carné nuevo' : 'Reimprimir el carné de plástico'}
                </Button>
                {puedeCambiar && (
                    <Button variant="secondary" size="sm" icon={IdCard} onClick={() => setPreguntando('nuevo')}>Nuevo carné</Button>
                )}
                {espera && (
                    <Button variant="destructive" size="sm" icon={PowerOff} onClick={() => setPreguntando('apagar')}>Apagar el anterior</Button>
                )}
            </div>
            {puedeCambiar && (espera || espera === false) && (
                <p className="text-micro font-bold text-content-3 text-center" data-carne-en-espera={espera ? '' : undefined}>
                    {espera
                        ? `Tiene un carné nuevo sin estrenar desde el ${fechaTexto(espera.desde, { day: 'numeric', month: 'long' })}. El anterior sirve hasta que use el nuevo.`
                        : 'No se pudo leer si tiene un carné nuevo sin estrenar.'}
                </p>
            )}

            <ConfirmModal
                isOpen={preguntando === 'nuevo'}
                onClose={() => setPreguntando(null)}
                onConfirm={darNuevo}
                title="Nuevo carné"
                confirmText="Dar carné nuevo"
                isDestructive={false}
                isProcessing={ocupado}
                message={`Se descarga el carné nuevo de ${nombre || 'esta persona'} para imprimirlo. El que tiene sigue sirviendo hasta que use el nuevo por primera vez. En ese momento se cierra lo que tenga abierto con el anterior.${espera ? ' El nuevo que todavía no estrenó deja de servir.' : ''}`}
            />
            <ConfirmModal
                isOpen={preguntando === 'apagar'}
                onClose={() => setPreguntando(null)}
                onConfirm={apagar}
                title="Apagar el carné anterior"
                confirmText="Apagar"
                isProcessing={ocupado}
                message={`El carné anterior de ${nombre || 'esta persona'} deja de servir ahora y se cierra lo que tenga abierto con él. Sólo servirá el nuevo. Úsalo si lo perdió o se lo robaron.`}
            />
        </div>
    );
}
