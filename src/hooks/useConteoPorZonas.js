/**
 * El estado de contar por zonas, el mismo en la app y en el portal: las zonas,
 * lo contado en la que está abierta, lo descargado y lo que espera internet.
 * La pantalla sólo pinta y pregunta.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { escuchar } from '@plataforma/eventos';
import {
    EVENTO_COLA_CONTEO, bajarConteo, conteoBajado, capturasDelConteo, colaDelConteo, enviarColaDelConteo, tomarZona, zonasDelConteo,
} from '../data/conteoPorZonas';
import { avanceDeConteo } from '../utils/capturaPorZonas';
import { buscarEstante, estantesDeLaZona } from '../utils/estantes';

const REINTENTO = 20000;

export function useConteoPorZonas(conteoId) {
    const [datos, setDatos] = useState(null);         // { conteo, puede_dirigir, zonas }
    const [error, setError] = useState(null);
    const [zonaId, setZonaId] = useState(null);
    const [tomando, setTomando] = useState(null);
    const [bajado, setBajado] = useState(null);       // { simple, error }
    const [leidas, setLeidas] = useState(null);       // { zonaId, capturas }
    const [cola, setCola] = useState(() => colaDelConteo(conteoId));
    const [enEstante, setEnEstante] = useState(null); // { zonaId, estante }: donde se está contando

    const cargar = useCallback(async () => {
        const r = await zonasDelConteo(conteoId);
        if (r.error) setError(r.error); else { setError(null); setDatos(r); }
    }, [conteoId]);
    const cargarCapturas = useCallback(async () => {
        if (!zonaId) return;
        const r = await capturasDelConteo(conteoId, zonaId);
        // Sin internet se queda lo que ya se veía; lo nuevo sale de la cola.
        if (!r.error) setLeidas({ zonaId, capturas: r.capturas });
        else if (r.deRed) setLeidas((x) => (x?.zonaId === zonaId ? x : { zonaId, capturas: [] }));
        else setError(r.error);
    }, [conteoId, zonaId]);
    const bajar = useCallback(async () => { setBajado(await bajarConteo(conteoId)); }, [conteoId]);
    /* eslint-disable react-hooks/set-state-in-effect -- leen de la base al abrir; el estado cambia cuando contesta */
    useEffect(() => { cargar(); bajar(); }, [cargar, bajar]);
    useEffect(() => { cargarCapturas(); }, [cargarCapturas]);
    /* eslint-enable react-hooks/set-state-in-effect */

    useEffect(() => escuchar(EVENTO_COLA_CONTEO, () => setCola(colaDelConteo(conteoId))), [conteoId]);
    const recargar = useCallback(() => Promise.all([cargar(), cargarCapturas()]), [cargar, cargarCapturas]);
    const enviar = useCallback(async () => {
        const r = await enviarColaDelConteo();
        if (r.enviadas) await recargar();
        return r;
    }, [recargar]);
    // Lo que espera sale solo, cada rato, mientras la pantalla esté abierta.
    const esperan = cola.filter((c) => !c.error).length;
    useEffect(() => {
        if (!esperan) return undefined;
        const t = setInterval(enviar, REINTENTO);
        return () => clearInterval(t);
    }, [esperan, enviar]);
    // Y al abrir: pudo quedar algo de la vez anterior.
    useEffect(() => { enviarColaDelConteo().then((r) => { if (r.enviadas) recargar(); }); }, [recargar]);

    const abrirZona = useCallback(async (z) => {
        setTomando(z.id);
        const r = await tomarZona(z.id);
        setTomando(null);
        // Sin internet se cuenta igual: la zona se toma al enviar.
        if (r.error && !r.deRed) return r;
        setZonaId(z.id);
        if (!r.error) cargar();
        return {};
    }, [cargar]);
    const salir = useCallback(() => { setZonaId(null); cargar(); }, [cargar]);

    const zona = datos?.zonas?.find((z) => z.id === zonaId) ?? null;
    // Se bajan con el conteo: sirven sin internet.
    const estantes = useMemo(() => (bajado ? conteoBajado(conteoId)?.ubicaciones ?? [] : []), [bajado, conteoId]);
    const estante = enEstante && enEstante.zonaId === zonaId ? enEstante.estante : null;
    const estantesDeAqui = useMemo(() => (zona ? estantesDeLaZona(estantes, zona, datos?.zonas) : []), [estantes, zona, datos]);
    /** `{ estante }` o `{ error }`. Sin número, se cuenta sin estante. */
    const ponerEstante = (numero) => {
        if (numero == null) { setEnEstante(null); return {}; }
        const r = buscarEstante(numero, estantes, zona, datos?.zonas);
        if (r.estante) setEnEstante({ zonaId, estante: r.estante });
        return r;
    };
    const capturas = leidas?.zonaId === zonaId ? leidas.capturas : null;
    const enEsta = useMemo(() => cola.filter((c) => c.zona_id === zonaId), [cola, zonaId]);
    // Lo del equipo primero: es lo último que se contó.
    const lista = useMemo(() => {
        // Lo que se está corrigiendo no se muestra dos veces.
        const corregidas = new Set(enEsta.flatMap((c) => (c.reemplaza ?? []).map((x) => x.id)).filter(Boolean));
        return [...enEsta.map((c) => ({ ...c, producto: c.nombre, enEspera: !c.error })), ...(capturas ?? []).filter((c) => !corregidas.has(c.id))];
    }, [enEsta, capturas]);

    return {
        datos, setDatos, error, zona, tomando, bajado, lista, cola, esperan,
        cargandoCapturas: capturas == null, enEsta: enEsta.length,
        abierto: ['BORRADOR', 'EN_PROGRESO'].includes(datos?.conteo?.estado), dirige: !!datos?.puede_dirigir,
        avance: zona ? avanceDeConteo(zona.contados, zona.esperados) : datos ? avanceDeConteo(datos.conteo?.contados, datos.conteo?.esperados) : null,
        estantes, estante, estantesDeAqui, ponerEstante,
        cargar, bajar, recargar, enviar, abrirZona, salir,
    };
}
