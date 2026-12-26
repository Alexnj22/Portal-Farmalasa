// Lo que hay que saber ANTES de hacer un corte, para el portal (`MiCajaView`) y
// la app (`hacer-corte`): lo embolsado hoy, las salidas sin anotar y los cortes
// del día. Se lee al abrir. Si algo no se pudo leer, no se corta: sin las
// bolsas, lo declarado sale corto y el corte da un faltante que no existe.
import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchBolsas, fetchSaldos, fetchValesPendientes } from '../data/bolsas';
import { fetchCortes } from '../data/cortes';
import { bolsasDelDia, embolsadoDelDia, faltaLeerParaElCorte, valesDeLaSala } from '../utils/corteDeCaja';

const VACIO = Object.freeze([]);
const oNulo = (p) => Promise.resolve(p).catch((e) => { console.error('para el corte:', e?.message || e); return null; });

/** Las tres lecturas. Cada una es `null` si no se pudo. Nunca lanza. */
export async function leerParaElCorte({ sala, dia, conCortes }) {
    const deAqui = (filas) => (filas || []).filter((f) => String(f.branch_id) === String(sala));
    const [delDia, vales, cortes] = await Promise.all([
        // Todos los estados, en una sola lectura: cuáles cuentan lo dice `BOLSA_EN_EL_CORTE`.
        oNulo(fetchBolsas({ desde: dia, hasta: dia, estados: [] })),
        oNulo(fetchValesPendientes()),
        conCortes ? oNulo(fetchCortes({ desde: dia, hasta: dia })) : VACIO,
    ]);
    const deHoy = delDia && bolsasDelDia(deAqui(delDia), dia);
    // Sin su saldo una bolsa vale cero: es lo mismo que no haberla leído.
    const saldos = deHoy && await oNulo(fetchSaldos(deHoy.map((b) => b.id)));
    const completas = saldos && deHoy.every((b) => saldos.has(b.id));
    return {
        bolsas: completas ? deHoy.map((b) => ({ ...b, ...saldos.get(b.id) })) : null,
        vales: vales?.pude ? valesDeLaSala(vales.filas, sala) : null,
        cortes: cortes && deAqui(cortes),
    };
}

export default function useParaElCorte({ sala, dia, conCortes, activo = true }) {
    const [vuelta, setVuelta] = useState(0);
    const [leido, setLeido] = useState(/** @type {{ de: string | null, datos: any }} */ ({ de: null, datos: null }));
    const cual = `${sala}|${dia}|${conCortes}`;
    const de = `${cual}|${vuelta}`;
    useEffect(() => {
        if (!activo || !sala || !dia) return undefined;
        let vivo = true;
        leerParaElCorte({ sala, dia, conCortes }).then((datos) => { if (vivo) setLeido({ de, datos }); });
        return () => { vivo = false; };
    }, [activo, sala, dia, conCortes, de]);
    // Al cerrar se olvida: al volver a abrir se lee otra vez.
    /* Un número por apertura. Sube al abrir, al cerrar y al cambiar de sucursal o
     * de día: la respuesta de una apertura anterior no puede cortar en la nueva. */
    const apertura = useRef(0);
    const revisando = useRef(0); // la apertura que ya está comprobando
    const [cambio, setCambio] = useState(/** @type {{ antes: number, ahora: number } | null} */ (null));
    const [comprobando, setComprobando] = useState(false);
    useEffect(() => {
        if (!activo) return undefined;
        apertura.current += 1;
        return () => { apertura.current += 1; setLeido({ de: null, datos: null }); setCambio(null); setComprobando(false); };
    }, [activo, cual]);
    const releer = useCallback(() => setVuelta((n) => n + 1), []);
    const datos = leido.de === de ? leido.datos : null;
    /* Mientras se vuelve a intentar, el aviso se queda donde está: si se quita,
     * lo de abajo sube y el segundo toque cae en el campo del efectivo. */
    const anterior = leido.de?.startsWith(`${cual}|`) ? leido.datos : null;
    const falta = datos || anterior ? faltaLeerParaElCorte(datos || anterior) : VACIO;
    const yaEmbolsado = embolsadoDelDia(datos?.bolsas);
    /* Justo antes de cortar se vuelve a leer: entre que se abrió y ahora alguien
     * pudo guardar, anular o abrir una bolsa. Contesta `{ datos }` sólo si lo
     * embolsado es lo mismo que se mostró; si no, deja lo nuevo en pantalla y
     * hay que confirmar otra vez. */
    const comprobar = async () => {
        const mia = apertura.current;
        // Dos toques seguidos, antes de que el botón se apague: vale el primero.
        if (revisando.current === mia) return { repetido: true };
        revisando.current = mia;
        setComprobando(true);
        const frescos = await leerParaElCorte({ sala, dia, conCortes });
        if (revisando.current === mia) revisando.current = 0;
        if (mia !== apertura.current) return { cerrado: true };
        setComprobando(false);
        setLeido({ de, datos: frescos });
        if (faltaLeerParaElCorte(frescos).length) { setCambio(null); return { sinLeer: true }; }
        const ahora = embolsadoDelDia(frescos.bolsas);
        const otro = Math.abs(ahora - yaEmbolsado) >= 0.005 ? { antes: yaEmbolsado, ahora } : null;
        setCambio(otro);
        return otro ? { cambio: otro } : { datos: frescos };
    };
    return {
        comprobar, comprobando, cambio,
        listo: !comprobando && !!datos && falta.length === 0, falta, releer, releyendo: !datos && falta.length > 0,
        bolsasDeHoy: datos?.bolsas ?? VACIO, yaEmbolsado,
        vales: datos?.vales?.length ?? 0, cortes: datos?.cortes ?? VACIO,
    };
}
