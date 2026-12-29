/**
 * Contar entre varios: el canal del conteo, abierto sólo con la pantalla al
 * frente, y lo que la pantalla necesita decir de un producto.
 *
 * `useConteoEnVivo({ tipo: 'i' | 'n', id, yo, activo })` →
 * `{ otros, abrir, soltar, conto, contado, recien, visto }`. `otros` es una fila por persona
 * conectada: `[{ quien, producto }]`. `contado`: `{ producto, n }`, el último
 * que guardó otra persona, para volver a leer si es el que está abierto.
 * `recien`: `{ [producto]: quien }`, lo que otros guardaron y esta pantalla no ha
 * vuelto a leer; `visto(producto)` lo saca.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { escucharVisibilidad, soltarVisibilidad, visibilidad } from '@plataforma/cicloDeVida';
import { abrirConteoEnVivo, nombresDeProductos, repetidosDelConteo, yaContadoEnConteo, yaContadoEnInicial } from '../data/conteoEnVivo';
import { useStaffStore } from '../store/staffStore';
import { loTienenAbierto, quienCuentaQue, textoDeAbierto, textosDeYaContado } from '../utils/conteoEnVivo';
import { shortEmployeeName } from '../utils/nameUtils';

// Mirar un momento otra cosa no vale cerrar y volver a entrar.
const GRACIA = 15_000;

export function useConteoEnVivo({ tipo, id, yo, activo = true }) {
    const [gente, setGente] = useState([]);
    const [contado, setContado] = useState(null);
    const [recien, setRecien] = useState({});
    const [alFrente, setAlFrente] = useState(() => visibilidad() === 'visible');
    const canal = useRef(null);
    const abierto = useRef(null);
    useEffect(() => {
        let reloj;
        const fn = () => {
            clearTimeout(reloj);
            if (visibilidad() === 'visible') setAlFrente(true);
            else { canal.current?.soltar(); reloj = setTimeout(() => setAlFrente(false), GRACIA); }
        };
        escucharVisibilidad(fn);
        return () => { clearTimeout(reloj); soltarVisibilidad(fn); };
    }, []);
    const conectado = !!(activo && alFrente && id && yo);
    useEffect(() => {
        if (!conectado) return undefined;
        const c = abrirConteoEnVivo(`conteo:${tipo}:${id}`, yo, {
            alCambiar: setGente,
            alContar: (producto, quien) => {
                setContado((x) => ({ producto, n: (x?.n ?? 0) + 1 }));
                if (quien !== yo) setRecien((m) => ({ ...m, [producto]: quien }));
            },
        });
        canal.current = c;
        if (abierto.current) c.abrir(abierto.current);
        return () => { canal.current = null; c.cerrar(); setGente([]); };
    }, [conectado, tipo, id, yo]);

    const abrir = useCallback((p) => { abierto.current = Number(p) || null; canal.current?.abrir(p); }, []);
    const soltar = useCallback(() => { abierto.current = null; canal.current?.soltar(); }, []);
    const conto = useCallback((p) => { if (abierto.current === Number(p)) abierto.current = null; canal.current?.conto(p); }, []);
    const visto = useCallback((p) => setRecien((m) => { if (!(p in m)) return m; const n = { ...m }; delete n[p]; return n; }), []);
    const otros = useMemo(() => quienCuentaQue(gente, yo), [gente, yo]);
    return useMemo(() => ({ tipo, id, yo, gente, otros, contado, recien, abrir, soltar, conto, visto }), [tipo, id, yo, gente, otros, contado, recien, abrir, soltar, conto, visto]);
}

/** «Lo tienen abierto» y «ya lo contaron» del producto que está en la hoja. Avisa al canal mientras la hoja vive. */
export function useProductoEnVivo(vivo, productoId) {
    const [leido, setLeido] = useState({ de: null, lineas: [] });
    const empleados = useStaffStore((s) => s.employees);
    const { tipo, id, yo, contado, abrir, soltar } = vivo ?? {};
    const vuelta = contado?.producto === Number(productoId) ? contado.n : 0;
    const [otraVez, setOtraVez] = useState(0);
    const releer = useCallback(() => setOtraVez((n) => n + 1), []);
    useEffect(() => {
        if (!productoId || !abrir) return undefined;
        abrir(productoId);
        return () => soltar();
    }, [productoId, abrir, soltar]);
    useEffect(() => {
        if (!productoId || !id) return undefined;
        let vivo2 = true;
        // Una lectura al elegirlo, y otra sólo si alguien lo cuenta mientras tanto.
        (tipo === 'i' ? yaContadoEnInicial : yaContadoEnConteo)(id, productoId)
            .then((r) => { if (vivo2 && !r.error) setLeido({ de: Number(productoId), lineas: r.lineas }); }).catch(() => {});
        return () => { vivo2 = false; };
    }, [tipo, id, productoId, vuelta, otraVez]);
    return useMemo(() => {
        const nombreDe = (q) => { const e = (empleados ?? []).find((x) => x.id === q); return e ? shortEmployeeName(e) : null; };
        const lineas = (leido.de === Number(productoId) ? leido.lineas : []).map((l) => ({ ...l, nombre: l.nombre ?? nombreDe(l.quien) }));
        const ajenas = lineas.filter((l) => l.quien !== yo);
        const abiertos = vivo ? loTienenAbierto(vivo.gente, productoId, yo) : [];
        return { lineas, ajenas, abierto: textoDeAbierto(abiertos.map((q) => nombreDe(q) ?? 'Otra persona')), textos: textosDeYaContado(ajenas), releer };
    }, [leido, productoId, yo, vivo, empleados, releer]);
}

/** Lo que se dice junto a un producto en una lista: «Carlos lo está contando ahora.» o «Ana lo acaba de contar.» */
export function textoDeProductoEnVivo(vivo, productoId, empleados) {
    if (!vivo) return null;
    const p = Number(productoId);
    const nombreDe = (q) => { const e = (empleados ?? []).find((x) => x.id === q); return e ? shortEmployeeName(e) : 'Otra persona'; };
    return textoDeAbierto(loTienenAbierto(vivo.gente, p, vivo.yo).map(nombreDe)) ?? (vivo.recien[p] ? `${nombreDe(vivo.recien[p])} lo acaba de contar.` : null);
}

/** Lo que contaron dos personas por zonas: se lee al ponerse `activo` y con `releer()`. */
export function useRepetidosDelConteo(conteoId, activo) {
    const [repetidos, setRepetidos] = useState([]);
    const releer = useCallback(() => repetidosDelConteo(conteoId).then((r) => { if (!r.error) setRepetidos(r.repetidos); }), [conteoId]);
    useEffect(() => { if (activo) releer(); }, [activo, releer]);
    return { repetidos: activo ? repetidos : [], releer };
}

/** Los nombres de lo que tienen abierto los demás. `conocido(id)` evita pedir los que la pantalla ya tiene. */
export function useNombresEnVivo(otros, conocido = null) {
    const [, setVuelta] = useState(0);
    const [mapa, setMapa] = useState(() => new Map());
    const ids = otros.map((o) => o.producto).filter(Boolean).filter((p) => !conocido?.(p)).sort((a, b) => a - b).join(',');
    useEffect(() => {
        if (!ids) return undefined;
        let vivo = true;
        nombresDeProductos(ids.split(',').map(Number)).then((m) => { if (vivo) { setMapa(m); setVuelta((n) => n + 1); } }).catch(() => {});
        return () => { vivo = false; };
    }, [ids]);
    return (p) => conocido?.(p) ?? mapa.get(p) ?? null;
}
