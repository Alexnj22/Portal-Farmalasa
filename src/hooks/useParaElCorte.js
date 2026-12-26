// Lo que hay que saber ANTES de hacer un corte, para el portal (`MiCajaView`) y
// la app (`hacer-corte`): lo embolsado hoy, las salidas sin anotar y los cortes
// del día. Se lee al abrir. Si algo no se pudo leer, no se corta: sin las
// bolsas, lo declarado sale corto y el corte da un faltante que no existe.
import { useCallback, useEffect, useState } from 'react';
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
    useEffect(() => (activo ? () => setLeido({ de: null, datos: null }) : undefined), [activo, cual]);
    const releer = useCallback(() => setVuelta((n) => n + 1), []);
    const datos = leido.de === de ? leido.datos : null;
    /* Mientras se vuelve a intentar, el aviso se queda donde está: si se quita,
     * lo de abajo sube y el segundo toque cae en el campo del efectivo. */
    const anterior = leido.de?.startsWith(`${cual}|`) ? leido.datos : null;
    const falta = datos || anterior ? faltaLeerParaElCorte(datos || anterior) : VACIO;
    return {
        listo: !!datos && falta.length === 0, falta, releer, releyendo: !datos && falta.length > 0,
        bolsasDeHoy: datos?.bolsas ?? VACIO, yaEmbolsado: embolsadoDelDia(datos?.bolsas),
        vales: datos?.vales?.length ?? 0, cortes: datos?.cortes ?? VACIO,
    };
}
