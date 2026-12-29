/**
 * La hoja de un producto en el inventario inicial: varios lotes a la vez, uno
 * abierto y los demás cerrados, y un solo «Guardar» (2026-12-29). La usan la
 * app y la página; cada una pone sus campos. Las reglas viven en
 * `src/utils/lotesDeLaHoja.js`.
 *
 * `enfocar(campo)`: 'lote', 'vence', `c:<presentación>` u 'otro' (el botón).
 * `mandar(lineas)` → `{ guardadas, rechazadas, sinSenal, avisos }`.
 * `costos(costo, renglones)` → `{ anotar, nuestro, escrito }` o null; con `escrito` y nada que contar, se
 * guarda sólo el costo con `guardarCosto(anotar, nuestro)` → `{ error }`.
 * `borrador`: la clave con que lo escrito sobrevive si se cierra sin querer.
 *
 * `pregunta`: `{ titulo, detalle, opciones: [{ id, texto }], volver }`. Se
 * contesta con `responder(id)`, o con `responder(null)` para volver a la hoja.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { anularEnInventarioInicial } from '../data/inventarioInicial';
import { nuevaClaveDeLinea } from '../data/inventarioInicialCola';
import { clearDraft, loadDraft, saveDraft } from '../utils/draftUtils';
import { estaVacio, porGuardar, prepararHoja, renglonDe, renglonNuevo, sinLasDeAqui } from '../utils/lotesDeLaHoja';

const nuevo = () => renglonNuevo(nuevaClaveDeLinea());
const conClaves = (renglones, presentaciones) => renglones.map((r) => ({ ...r, claves: Object.fromEntries(presentaciones.map((p) => [p.value, r.claves[p.value] ?? nuevaClaveDeLinea()])) }));

export function useLotesDeLaHoja({
    presentaciones, llevaLote = false, vence = false, ya = [], enCola = [], yo = null, base, editar = null, enCampo, borrador = null,
    costos: costosDe = null, guardarCosto, enfocar, mandar, releer, alGuardar, alGuardarParte, alQuitar, alSalir,
}) {
    const [guardado] = useState(() => { const b = borrador ? loadDraft(borrador) : null; return Array.isArray(b?.renglones) && b.renglones.length ? b : null; });
    // Con claves nuevas: si alcanzó a entrar, la hoja pregunta «ya contaste» en vez de perder un cambio.
    const [renglones, setRenglones] = useState(() => guardado?.renglones.map((r) => ({ ...r, claves: {}, mandadas: {} })) ?? [nuevo()]);
    const [abierto, setAbierto] = useState(() => (guardado ? guardado.abierto ?? null : renglones[0].k));
    const [costo, setCosto] = useState(guardado?.costo ?? '');
    const [error, setError] = useState(null);          // { k, texto }
    const [pregunta, setPregunta] = useState(null);
    const [guardando, setGuardando] = useState(false);
    const [quitadas, setQuitadas] = useState([]);      // ids que ya se quitaron y la lectura aún no lo sabe
    const respuestas = useRef({});
    const ocupado = useRef(false);
    const terminado = useRef(false);

    // La línea que se vino a corregir se abre sola, cuando ya hay presentaciones.
    const [abierta, setAbierta] = useState(null);
    if (editar && presentaciones?.length && abierta !== editar.id) {
        setAbierta(editar.id);
        const estaba = renglones.find((r) => r.de?.id === editar.id);
        const r = estaba ?? renglonDe(editar, presentaciones, nuevaClaveDeLinea(), enCampo);
        if (!estaba) setRenglones([...renglones.filter((x) => !estaVacio(x)), r]);
        setAbierto(r.k);
    }

    const pendientes = porGuardar(renglones);
    const costos = costosDe?.(costo, renglones) ?? null;
    const hayAlgo = pendientes.length > 0 || !!costos?.escrito;
    useEffect(() => {
        if (!borrador || terminado.current) return;
        if (hayAlgo) saveDraft(borrador, { renglones, abierto, costo }); else clearDraft(borrador);
    }, [borrador, renglones, abierto, costo, hayAlgo]);

    // Lo propio que ya está guardado, sin lo que se está corrigiendo aquí.
    const anotados = useMemo(() => {
        const aqui = new Set(renglones.map((r) => r.de?.id).filter(Boolean));
        return sinLasDeAqui(ya, renglones, enCola).filter((l) => l.quien === yo && !aqui.has(l.id) && !quitadas.includes(l.id)).sort((a, b) => a.id - b.id);
    }, [ya, yo, renglones, enCola, quitadas]);

    const luego = (campo) => setTimeout(() => enfocar?.(campo), 60);
    const tocado = () => { setError(null); setPregunta(null); respuestas.current = {}; };
    const cambiar = (k, cambio) => { tocado(); setRenglones((rs) => rs.map((r) => (r.k === k ? { ...r, ...(typeof cambio === 'function' ? cambio(r) : cambio) } : r))); };
    const cambiarPor = (k, value, cambio) => cambiar(k, (r) => ({ por: { ...r.por, [value]: { cantidad: '', vineta: '', ...r.por[value], ...cambio } } }));
    // Al pasar a otro, uno vacío o corregido sin cambios no deja rastro.
    const sinSobras = (rs, menos = null) => rs.filter((r) => r.k === menos || porGuardar([r]).length);

    const abrir = (k) => { tocado(); setRenglones((rs) => sinSobras(rs, k)); setAbierto(k); luego('lote'); };
    const abrirAnotado = (linea) => {
        tocado();
        const r = renglonDe(linea, presentaciones, nuevaClaveDeLinea(), enCampo);
        setRenglones((rs) => [...sinSobras(rs), r]); setAbierto(r.k); luego('lote');
    };
    const otroLote = () => {
        const vacio = renglones.find(estaVacio);
        if (vacio) { abrir(vacio.k); return; }
        tocado();
        const r = nuevo();
        setRenglones((rs) => [...sinSobras(rs), r]); setAbierto(r.k); luego('lote');
    };
    const sacar = (k) => {
        tocado();
        const quedan = renglones.filter((r) => r.k !== k);
        setRenglones(quedan); if (abierto === k) setAbierto(null);
        luego('otro');
    };
    const quitar = (k) => {
        const r = renglones.find((x) => x.k === k);
        if (!r) return;
        if (estaVacio(r)) { sacar(k); return; }
        setPregunta({ id: 'quitar', k, titulo: '¿Quitar este lote?', detalle: r.de ? 'Ya estaba guardado. Deja de contar y queda en el historial.' : 'Lo que escribiste se borra.', opciones: [{ id: 'quitar', texto: 'Quitar' }], volver: 'Dejarlo' });
    };
    const quitarAhora = async (k) => {
        const r = renglones.find((x) => x.k === k);
        if (r?.de) {
            if (ocupado.current) return;
            ocupado.current = true; setGuardando(true);
            const a = await anularEnInventarioInicial(r.de.id).catch(() => /** @type {any} */ ({ error: 'No se pudo quitar. Intenta de nuevo.' }));
            ocupado.current = false; setGuardando(false);
            if (a.error && !a.yaNoEsta) { setError({ k, texto: a.error }); return; }
            setQuitadas((x) => [...x, r.de.id]);
            releer?.(); alQuitar?.();
        }
        sacar(k);
    };
    const terminar = () => { terminado.current = true; if (borrador) clearDraft(borrador); };
    const salir = () => {
        if (ocupado.current) return;
        if (!hayAlgo) { terminar(); alSalir?.(); return; }
        setPregunta({ id: 'salir', titulo: 'Falta guardar', detalle: pendientes.length < 2 ? 'Lo que escribiste no se ha guardado.' : `Escribiste ${pendientes.length} lotes que no se han guardado.`, opciones: [{ id: 'salir', texto: 'Salir sin guardar' }], volver: 'Seguir aquí' });
    };
    /** Esc: primero quita el renglón vacío; sin ninguno, sale. */
    const escapar = () => {
        const r = renglones.find((x) => x.k === abierto);
        if (r && estaVacio(r) && (renglones.length > 1 || anotados.length)) sacar(r.k); else salir();
    };

    const seguir = async () => {
        if (ocupado.current) return;
        const listos = conClaves(renglones, presentaciones);
        const p = prepararHoja({ renglones: listos, presentaciones, llevaLote, vence, ya: sinLasDeAqui(ya, listos, enCola).filter((l) => !quitadas.includes(l.id)), enCola, yo, base, respuestas: respuestas.current });
        if (p.nada) {
            // Se vino sólo a corregir el costo.
            if (costos?.escrito && guardarCosto) {
                ocupado.current = true; setGuardando(true); setError(null);
                const c = await guardarCosto(costos.anotar, costos.nuestro).catch(() => ({ error: 'No se guardó el costo. Intenta de nuevo.' }));
                ocupado.current = false; setGuardando(false);
                if (c.error) { setError({ k: null, texto: c.error }); return; }
                terminar(); alSalir?.(); return;
            }
            if (anotados.length || renglones.some((r) => r.de)) { terminar(); alSalir?.(); return; }
            const k = abierto ?? renglones[0]?.k;
            if (!k) { otroLote(); return; }
            setAbierto(k); setError({ k, campo: `c:${presentaciones[0]?.value}`, texto: 'Escribe cuántos hay.' }); luego(llevaLote ? 'lote' : `c:${presentaciones[0]?.value}`);
            return;
        }
        if (p.falta) { setAbierto(p.falta.k); setError(p.falta); luego(p.falta.campo); return; }
        // Las claves quedan fijas: la respuesta se guarda con la clave de su línea.
        if (p.pregunta) { setRenglones(listos); setPregunta({ volver: 'Revisar', ...p.pregunta }); return; }
        if (p.fuera) { terminar(); alSalir?.(); return; }
        // Los costos son del producto: los lleva una sola línea.
        const lineas = p.lineas.map((l, i) => ({ ...l, costo: i ? 0 : costos?.anotar ?? 0, costoNuestro: i ? 0 : costos?.nuestro ?? 0 }));
        ocupado.current = true; setGuardando(true); setError(null); setPregunta(null); setRenglones(listos);
        if (borrador) saveDraft(borrador, { renglones: listos, abierto, costo });
        let r;
        try { r = await mandar(lineas); } catch (e) { r = { guardadas: [], rechazadas: lineas.map((l) => ({ ...l, error: e?.message ? String(e.message) : 'No se pudo guardar.' })), sinSenal: false, avisos: [] }; }
        ocupado.current = false; setGuardando(false);
        if (!r.rechazadas.length) { terminar(); alGuardar?.({ enEspera: r.sinSenal, guardadas: r.guardadas, avisos: r.avisos }); return; }
        // Se queda sólo lo que no entró: lo que entró ya no se vuelve a mandar.
        const entro = (k, v) => r.guardadas.some((l) => l.renglon === k && l.value === v);
        const quedan = listos.filter((x) => r.rechazadas.some((l) => l.renglon === x.k) || !p.lineas.some((l) => l.renglon === x.k) && !porGuardar([x]).length).map((x) => {
            const por = Object.fromEntries(Object.entries(x.por).filter(([v]) => !entro(x.k, v)));
            const claves = Object.fromEntries(Object.entries(x.claves).filter(([v]) => !entro(x.k, v)));
            const yaCorregida = r.guardadas.some((l) => l.renglon === x.k && x.de && l.reemplaza.includes(x.de.id));
            // Por presentación: al entrar una, sus claves se sueltan y vuelve a verse como guardada.
            const mandadas = Object.fromEntries(Object.entries(x.mandadas ?? {}).filter(([v]) => !entro(x.k, v)));
            for (const l of r.rechazadas) if (l.renglon === x.k && l.mandada) mandadas[l.value] = [...(mandadas[l.value] ?? []), l.mandada];
            return { ...x, por, claves, mandadas, ...(yaCorregida ? { de: null, antes: null } : null) };
        });
        const [primera] = r.rechazadas;
        setRenglones(quedan); setAbierto(primera.renglon);
        if (r.guardadas.some((l) => l.costoNuestro > 0)) setCosto('');
        respuestas.current = {};
        const motivos = [...new Set(r.rechazadas.map((l) => (r.rechazadas.length > 1 && l.lote ? `Lote ${l.lote}: ${l.error}` : l.error)))].join('\n');
        luego('lote');
        setError({ k: primera.renglon, texto: r.guardadas.length ? `Lo demás ya se guardó. Falta:\n${motivos}` : motivos });
        releer?.();
        if (r.guardadas.length) { alGuardarParte?.({ enEspera: r.sinSenal, guardadas: r.guardadas }); }
    };
    const guardar = () => { if (pregunta) return; respuestas.current = {}; seguir(); };
    const responder = (opcion) => {
        const q = pregunta;
        setPregunta(null);
        if (!q) return;
        if (!opcion) { respuestas.current = {}; if (q.k) { setAbierto(q.k); luego('lote'); } else luego('otro'); return; }
        if (q.id === 'quitar') { quitarAhora(q.k); return; }
        if (q.id === 'salir') { terminar(); alSalir?.(); return; }
        respuestas.current = { ...respuestas.current, [q.id]: opcion };
        seguir();
    };

    return {
        renglones, abierto, anotados, enCola, error, pregunta, guardando, pendientes, hayAlgo, recuperado: !!guardado, costo,
        setCosto: (v) => { tocado(); setCosto(v); }, cambiar, cambiarPor, abrir, abrirAnotado, otroLote, quitar, salir, escapar, guardar, responder,
    };
}
