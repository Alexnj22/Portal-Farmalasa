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
 *  - ABONO_ENCONTRADO: la caja tiene abonos de este cobro que nadie escribió. Se
 *    agregan TODOS a «sí entró»; quien guarda sigue siendo la persona.
 *  - ABONO_DUDOSO: hay parecidos. Se elige cuál es, o que es otro cobro.
 *  - ABONO_MARCADO: es de este cobro y no se puede anotar. Aquí no se sigue.
 */
export function useResolverPendiente(fila) {
    const clase = fila?.clase;
    const [decision, setDecisionCruda] = useState(null);
    const [motivo, setMotivo] = useState('');
    const [abonos, setAbonos] = useState([FILA]);
    const [dudosos, setDudosos] = useState(VACIO);
    const [elegidos, setElegidos] = useState({});
    const [esOtro, setEsOtro] = useState(false);
    const [sinDescartar, setSinDescartar] = useState(VACIO); // los que no aceptan «Ninguno es»
    const [marcado, setMarcado] = useState(false);
    const [enviando, setEnviando] = useState(false);
    const [rechazo, setRechazo] = useState(null);     // { codigo, texto }
    const [resultado, setResultado] = useState(null); // lo que contestó el servidor

    const falta = queFaltaParaResolver({ clase, decision, motivo, abonos, dudosos, elegidos, esOtro, marcado });

    // Cambiar la respuesta descarta lo que se dijo de la anterior.
    const setDecision = useCallback((d) => { setDecisionCruda(d); setRechazo(null); setDudosos(VACIO); setEsOtro(false); setMarcado(false); }, []);
    // Con otros números, lo dicho sobre los parecidos ya no vale: se vuelve a buscar.
    const cambiarAbono = useCallback((i, campo, v) => {
        setAbonos((a) => a.map((x, j) => (j === i ? { ...x, [campo]: String(v).replace(/\D/g, '') } : x)));
        setDudosos(VACIO); setEsOtro(false);
    }, []);
    const agregarAbono = useCallback(() => setAbonos((a) => [...a, FILA]), []);
    const quitarAbono = useCallback((i) => {
        setAbonos((a) => (a.length > 1 ? a.filter((_, j) => j !== i) : a));
        setDudosos(VACIO); setEsOtro(false);
    }, []);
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
            revisado: esOtro,
        });
        setEnviando(false);
        if (r.ok) { setResultado(r); return r; }
        // TODOS los que encontró, sumados a los escritos: con uno solo, los demás
        // saldrían como faltantes y se cobrarían dos veces.
        if (r.codigo === 'ABONO_ENCONTRADO' && r.encontrados?.length) {
            const nuevos = r.encontrados.map((a) => ({ credito: String(a.credito ?? ''), abono: numeroDeAbono(a) }));
            const escritos = decision === 'entro' ? abonosCompletos(abonos) : VACIO;
            setDecisionCruda('entro');
            setDudosos(VACIO);
            setEsOtro(false);
            setAbonos([...escritos.filter((a) => !nuevos.some((x) => x.abono === a.abono)), ...nuevos]);
        }
        if (r.codigo === 'ABONO_DUDOSO') {
            const vienen = Array.isArray(r.dudosos) ? r.dudosos : VACIO;
            setDudosos(vienen);
            // Dijeron «ninguno es» y volvió: lleva la marca de este cobro.
            setSinDescartar((s) => [...s, ...vienen.filter((d) => d.n != null && elegidos[d.n] === null).map((d) => d.n)]);
            setElegidos({});
            setEsOtro(false);
        }
        if (r.codigo === 'ABONO_MARCADO') {
            setDudosos(Array.isArray(r.dudosos) ? r.dudosos : VACIO);
            setMarcado(true);
        }
        setRechazo({ codigo: r.codigo ?? null, texto: textoDelRechazo(r) });
        return r;
    }, [enviando, falta, clase, fila, decision, motivo, dudosos, elegidos, abonos, esOtro]);

    return {
        decision, setDecision, motivo, setMotivo, abonos, cambiarAbono, agregarAbono, quitarAbono,
        dudosos, elegidos, elegir, esOtro, setEsOtro, sinDescartar, marcado, falta, enviando, rechazo, resultado, enviar,
    };
}
