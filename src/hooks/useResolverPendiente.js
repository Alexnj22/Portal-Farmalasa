import { useCallback, useState } from 'react';
import { resolverPendienteDeCaja } from '../data/pendientesDeCaja';
import { abonosCompletos, numeroDeAbono, queFaltaParaResolver, textoDelRechazo } from '../utils/pendientesDeCaja';

const VACIO = [];
const FILA = { credito: '', abono: '' };

/**
 * El formulario de «Resolver», sin nada de pantalla: lo usan el portal y la app.
 *
 * El servidor puede contestar que la caja tiene otra cosa, y ahí el formulario
 * cambia de pregunta en vez de repetirse:
 *  - ABONO_ENCONTRADO: se contestó «no entró» y sí está. Pasa a «sí entró» con
 *    los números puestos; quien guarda sigue siendo la persona.
 *  - ABONO_DUDOSO: hay parecidos. Se elige cuál es, o que es otro cobro.
 */
export function useResolverPendiente(fila) {
    const clase = fila?.clase;
    const [decision, setDecisionCruda] = useState(null);
    const [motivo, setMotivo] = useState('');
    const [abonos, setAbonos] = useState([FILA]);
    const [dudosos, setDudosos] = useState(VACIO);
    const [elegidos, setElegidos] = useState({});
    const [esOtro, setEsOtro] = useState(false);
    const [enviando, setEnviando] = useState(false);
    const [rechazo, setRechazo] = useState(null);     // { codigo, texto }
    const [resultado, setResultado] = useState(null); // lo que contestó el servidor

    const falta = queFaltaParaResolver({ clase, decision, motivo, abonos, dudosos, elegidos, esOtro });

    // Cambiar la respuesta descarta lo que se dijo de la anterior.
    const setDecision = useCallback((d) => { setDecisionCruda(d); setRechazo(null); setDudosos(VACIO); setEsOtro(false); }, []);
    const cambiarAbono = useCallback((i, campo, v) =>
        setAbonos((a) => a.map((x, j) => (j === i ? { ...x, [campo]: String(v).replace(/\D/g, '') } : x))), []);
    const agregarAbono = useCallback(() => setAbonos((a) => [...a, FILA]), []);
    const quitarAbono = useCallback((i) => setAbonos((a) => (a.length > 1 ? a.filter((_, j) => j !== i) : a)), []);
    const elegir = useCallback((n, abono) => setElegidos((e) => ({ ...e, [n]: abono })), []);

    const enviar = useCallback(async () => {
        if (enviando || falta) return null;
        setEnviando(true);
        setRechazo(null);
        const r = await resolverPendienteDeCaja({
            clase, id: fila.id, decision, motivo: motivo.trim(),
            abonos: clase === 'abonos_mostrador'
                ? dudosos.map((d) => ({ n: d.n, abono: elegidos[d.n] ?? null }))
                : abonosCompletos(abonos),
            revisado: decision === 'no_entro' && esOtro,
        });
        setEnviando(false);
        if (r.ok) { setResultado(r); return r; }
        if (r.codigo === 'ABONO_ENCONTRADO' && numeroDeAbono(r.abono)) {
            setDecisionCruda('entro');
            setDudosos(VACIO);
            setEsOtro(false);
            setAbonos([{ credito: String(r.credito ?? ''), abono: numeroDeAbono(r.abono) }]);
        }
        if (r.codigo === 'ABONO_DUDOSO') {
            setDudosos(Array.isArray(r.dudosos) ? r.dudosos : VACIO);
            setElegidos({});
            setEsOtro(false);
        }
        setRechazo({ codigo: r.codigo ?? null, texto: textoDelRechazo(r) });
        return r;
    }, [enviando, falta, clase, fila, decision, motivo, dudosos, elegidos, abonos, esOtro]);

    return {
        decision, setDecision, motivo, setMotivo, abonos, cambiarAbono, agregarAbono, quitarAbono,
        dudosos, elegidos, elegir, esOtro, setEsOtro, falta, enviando, rechazo, resultado, enviar,
    };
}
