import { useCallback, useEffect, useMemo, useState } from 'react';
import { SALAS_VENTA, ordenarSucursales } from '../constants/erp';
import { contarDiasDeVentaPropia, leerHistoricos, leerSalasExtraDeMinMax } from '../data/historico';
import { leerAjustesDeSucursal } from '../data/ajustesDeSucursal';
import { etapaDeSala } from '../utils/revisionDeSala';

const NINGUNA = [];

/**
 * Los históricos de sólo consulta, como opciones de un selector, y cuál está
 * elegido. Quién los ve lo decide la base: al resto le llega la lista vacía. `puede` sólo evita preguntar de más.
 */
export function useHistoricos(elegida, puede) {
    const [lista, setLista] = useState(NINGUNA);

    useEffect(() => {
        if (!puede) return undefined;
        let vivo = true;
        leerHistoricos().then(({ data, error }) => {
            if (error) console.error('No se pudo leer el histórico:', error.message);
            else if (vivo) setLista(data);
        });
        return () => { vivo = false; };
    }, [puede]);

    const historicos = puede ? lista : NINGUNA;
    const opciones = useMemo(() => historicos.map((s) => ({ value: String(s.id), label: s.nombre })), [historicos]);
    const historica = elegida ? historicos.find((s) => String(s.id) === String(elegida)) || null : null;
    return { opciones, historica };
}

/**
 * Ventas: las opciones que faltan en la lista de sucursales y qué lectura toca
 * según las fechas. Si la elegida también está en la lista, el histórico es para
 * los rangos que terminan antes de la fecha desde la que cuenta; `corte` es esa fecha cuando el
 * rango abarca las dos partes.
 */
export function historicoSegunFechas(historica, sucursales, fini, ffin) {
    const desde = historica && (sucursales || []).find((b) => String(b.id) === String(historica.id))?.opening_date;
    if (!desde || ffin < desde) return { historica, corte: null };
    return { historica: null, corte: fini < desde ? desde : null };
}

export function useHistoricosDeVentas({ elegida, puede, sucursales, fini, ffin }) {
    const { opciones: todas, historica } = useHistoricos(elegida, puede);
    const opciones = useMemo(() => {
        const enLista = new Set((sucursales || []).map((b) => String(b.id)));
        return todas.filter((o) => !enLista.has(o.value));
    }, [todas, sucursales]);
    return { opciones, ...historicoSegunFechas(historica, sucursales, fini, ffin) };
}

/** El nombre de una sucursal según la lista que recibe la pantalla. */
export const nombreDeLaLista = (sucursales, id) =>
    (sucursales || []).find((b) => String(b.id) === String(id))?.name || `Sucursal ${id}`;

/** Las sucursales de Metas, `{ value, label }`: las de venta y las que tengan histórico, sin repetir. */
export const opcionesDeMetas = (sucursales, historicos, nombre) => {
    const conNombre = new Set((sucursales || []).map((b) => String(b.id)));
    const ids = new Set([...SALAS_VENTA.filter((id) => conNombre.has(String(id))), ...historicos.map((o) => Number(o.value))]);
    return ordenarSucursales([...ids], nombre).map((id) => ({ value: String(id), label: nombre(id) }));
};

/** El nombre de cada sucursal en Metas y las opciones de su selector. */
export function useSucursalesDeMetas(sucursales, puede) {
    const { opciones: historicos } = useHistoricos(null, puede);
    const nombre = useCallback((id) => {
        const enLista = (sucursales || []).some((b) => String(b.id) === String(id) && b.name);
        return (!enLista && historicos.find((o) => o.value === String(id))?.label) || nombreDeLaLista(sucursales, id);
    }, [sucursales, historicos]);
    const opciones = useMemo(() => opcionesDeMetas(sucursales, historicos, nombre), [sucursales, historicos, nombre]);
    return { nombre, opciones };
}

// Cada una con su etapa. Si recibe pedidos, además se cuentan sus días de venta.
async function conSuEtapa(salas) {
    if (!salas?.length) return NINGUNA;
    const { data: ajustes, error } = await leerAjustesDeSucursal();
    return Promise.all(salas.map(async (s) => {
        const ajuste = ajustes.find((a) => Number(a.branch_id) === Number(s.branch_id)) ?? null;
        const dias = ajuste?.estado === 'activa' ? await contarDiasDeVentaPropia(s.branch_id) : null;
        return { ...s, etapa: etapaDeSala({ leido: !error, ajuste, dias }), con_existencia: !!ajuste?.existencia_lista_at };
    }));
}

/** Las sucursales de más que se revisan en Mín/Máx. Quién las ve lo decide la base. */
export function useSalasExtraDeMinMax(puede) {
    const [lista, setLista] = useState(NINGUNA);

    useEffect(() => {
        if (!puede) return undefined;
        let vivo = true;
        leerSalasExtraDeMinMax().then(async ({ data, error }) => {
            if (error) { console.error('No se pudieron leer las otras sucursales:', error.message); return; }
            const salas = await conSuEtapa(data);
            if (vivo) setLista(salas);
        });
        return () => { vivo = false; };
    }, [puede]);

    return puede ? lista : NINGUNA;
}
