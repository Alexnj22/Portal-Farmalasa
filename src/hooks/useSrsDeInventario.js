import { useEffect, useRef, useState } from 'react';
import { buscarEnSrsParaInventario, srsBuscaSola, srsRecordado } from '../data/inventarioInicialSrs';

const PAUSA = 800;
const letras = (t) => (String(t).match(/\p{L}/gu) ?? []).length;

/**
 * La búsqueda en la SRS del inventario inicial. `sola` = el catálogo ya contestó
 * que no tiene nada con ese texto escrito: entonces sale sin tocar el botón,
 * tras una pausa. `visto` es `{ resultados, usado, error }` de ESE texto.
 */
export function useSrsDeInventario(texto, { sola = false } = {}) {
    const limpio = String(texto ?? '').trim();
    const [estado, setEstado] = useState({ texto: '', visto: null });
    const [enCurso, setEnCurso] = useState('');
    const automatica = sola && letras(limpio) >= 4 && srsBuscaSola();
    const turno = useRef(0);
    const buscar = async () => {
        const mio = ++turno.current;
        const vigente = () => turno.current === mio;
        setEnCurso(limpio);
        const visto = await buscarEnSrsParaInventario(limpio, vigente);
        if (!vigente()) return;
        setEnCurso('');
        setEstado({ texto: limpio, visto });
    };
    // Al seguir escribiendo, lo que estaba en camino ya no cuenta.
    useEffect(() => () => { turno.current += 1; }, [limpio]);
    useEffect(() => {
        if (!automatica || srsRecordado(limpio)) return undefined;
        const t = setTimeout(() => { if (srsBuscaSola()) buscar(); }, PAUSA);
        return () => clearTimeout(t);
    }, [automatica, limpio]); // eslint-disable-line react-hooks/exhaustive-deps -- `buscar` sólo depende de `limpio`
    const visto = estado.texto === limpio ? estado.visto : srsRecordado(limpio);
    return {
        visto,
        // También la pausa antes de salir sola: la tarjeta no salta.
        buscando: !visto && !!limpio && (enCurso === limpio || automatica),
        puede: letras(limpio) >= 3,
        buscar,
    };
}
