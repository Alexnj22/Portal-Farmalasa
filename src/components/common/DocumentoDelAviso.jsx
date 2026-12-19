import React, { useEffect, useRef, useState } from 'react';
import { Download, FileText } from 'lucide-react';
import Button from './Button';
import { comoSeLee, nombreDeClase, pesoLegible } from '@nucleo/utils/contenidoDeAviso';
import { leerTextoDeDocumento, leerVistaDeDocumento, urlDeDocumentoDeAviso } from '@nucleo/data/system';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';

/**
 * Un documento dentro del aviso (2026-12-19, usuario: «si agrego un memorando,
 * se ve… que quede anexado como memo, y que se vea completo»). Encima, su
 * rótulo («Memorándum · nombre») y el botón para bajar el original; debajo, el
 * documento entero:
 *   · PDF: todas las páginas, con desplazamiento dentro del aviso.
 *   · Word: sus párrafos, títulos, listas y negritas (la vista guardada).
 *   · Excel o CSV: la tabla, por hoja.
 *   · Texto: tal cual.
 * NUNCA HTML: todo entra como texto. `Partes` es el mismo pintor de los
 * párrafos del aviso, y llega desde `ContenidoDeAviso`.
 */

function Pdf({ ruta }) {
    const caja = useRef(null);
    const [estado, setEstado] = useState({ paginas: 0, error: null });
    const [ancho, setAncho] = useState(0);
    const pdf = useRef(null);
    useEffect(() => {
        const el = caja.current;
        if (!el) return undefined;
        const medir = () => setAncho(Math.max(240, Math.floor(el.clientWidth - 16)));
        medir();
        const ro = new ResizeObserver(medir);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    useEffect(() => {
        let vivo = true;
        Promise.all([urlDeDocumentoDeAviso(ruta), import('../../plataforma/pdfEnPaginas')])
            .then(([url, m]) => m.abrirPdf(url))
            .then((doc) => { if (vivo) { pdf.current = doc; setEstado({ paginas: doc.paginas, error: null }); } else doc.cerrar(); })
            .catch((e) => { if (vivo) setEstado({ paginas: 0, error: mensajeAmigable(e) }); });
        return () => { vivo = false; pdf.current?.cerrar(); pdf.current = null; };
    }, [ruta]);
    return (
        <div ref={caja} className="max-h-[70vh] overflow-y-auto rounded-xl bg-surface-base p-2">
            {estado.error ? <p className="m-0 p-3 text-body-sm text-content-3">No se pudo abrir el PDF. Bájalo para verlo.</p>
                : !estado.paginas || !ancho ? <div className="skeleton h-64 rounded-lg" />
                : Array.from({ length: estado.paginas }, (_, i) => <PaginaPdf key={i} n={i + 1} pdf={pdf} ancho={ancho} />)}
        </div>
    );
}

function PaginaPdf({ n, pdf, ancho }) {
    const ref = useRef(null);
    useEffect(() => {
        if (!ref.current || !pdf.current) return undefined;
        return pdf.current.pintar(n, ref.current, ancho);
    }, [n, pdf, ancho]);
    return <canvas ref={ref} aria-label={`Página ${n}`} className="mx-auto mb-2 block rounded shadow-sm last:mb-0" />;
}

function Tabla({ hojas }) {
    const [hoja, setHoja] = useState(0);
    const h = hojas[hoja] ?? hojas[0];
    return (
        <div className="flex flex-col gap-2">
            {hojas.length > 1 && (
                <div className="flex flex-wrap gap-1" role="tablist" aria-label="Hojas">
                    {hojas.map((x, i) => (
                        <Button key={i} size="xs" variant={i === hoja ? 'secondary' : 'ghost'} role="tab" aria-selected={i === hoja} onClick={() => setHoja(i)}>{x.nombre}</Button>
                    ))}
                </div>
            )}
            <div className="max-h-[60vh] overflow-auto rounded-xl border border-border-card">
                <table className="w-full border-collapse text-body-sm">
                    <tbody>
                        {h.filas.map((f, i) => (
                            <tr key={i} className={i === 0 ? 'bg-surface-card-hover font-semibold text-content' : 'text-content-2'}>
                                {f.map((c, j) => <td key={j} className="border-b border-border-card px-2 py-1 align-top tabular-nums whitespace-pre-wrap">{c}</td>)}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {h.recortada && <p className="m-0 text-caption text-content-3">Se muestran las primeras {h.filas.length} filas de {h.recortada}. Baja el archivo para verlo entero.</p>}
        </div>
    );
}

function Cuerpo({ doc, Partes }) {
    const forma = comoSeLee(doc);
    const [datos, setDatos] = useState({ cargando: forma === 'vista' || forma === 'texto', error: null, valor: null });
    useEffect(() => {
        if (forma !== 'vista' && forma !== 'texto') return undefined;
        let vivo = true;
        (forma === 'vista' ? leerVistaDeDocumento(doc.vista) : leerTextoDeDocumento(doc.ruta))
            .then((valor) => { if (vivo) setDatos({ cargando: false, error: null, valor }); })
            .catch((e) => { if (vivo) setDatos({ cargando: false, error: mensajeAmigable(e), valor: null }); });
        return () => { vivo = false; };
    }, [forma, doc.vista, doc.ruta]);

    if (forma === 'pdf') return <Pdf ruta={doc.ruta} />;
    if (forma === 'descargar') {
        return <p className="m-0 text-body-sm text-content-3">Este archivo no se puede ver aquí. Bájalo, o guárdalo como .docx, .xlsx o PDF para que se vea completo.</p>;
    }
    if (datos.cargando) return <div className="skeleton h-32 rounded-xl" />;
    if (datos.error) return <p className="m-0 text-body-sm text-content-3">No se pudo abrir el documento. Bájalo para verlo.</p>;
    if (forma === 'texto') {
        return <div className="max-h-[70vh] overflow-y-auto rounded-xl bg-surface-base p-3 text-body-sm whitespace-pre-wrap text-content-2">{datos.valor}</div>;
    }
    const v = datos.valor;
    if (v?.tipo === 'tabla') return <Tabla hojas={v.hojas || []} />;
    return (
        <div className="flex max-h-[70vh] flex-col gap-2 overflow-y-auto rounded-xl bg-surface-base p-3 text-body-sm text-content-2">
            {(v?.bloques || []).map((b, i) => {
                if (b.tipo === 'titulo') return <p key={i} className="m-0 text-body font-semibold text-content"><Partes partes={b.partes} /></p>;
                if (b.tipo === 'lista') return <ul key={i} className="m-0 flex list-disc flex-col gap-1 pl-5">{(b.items || []).map((it, j) => <li key={j}><Partes partes={it} /></li>)}</ul>;
                return <p key={i} className="m-0 whitespace-pre-wrap"><Partes partes={b.partes} /></p>;
            })}
        </div>
    );
}

/** @param {{ doc: { ruta, nombre, mime, tamano, clase, vista? }, Partes: React.ComponentType<{ partes: object[] }> }} p */
export default function DocumentoDelAviso({ doc, Partes }) {
    const [bajando, setBajando] = useState(false);
    const bajar = async () => {
        setBajando(true);
        try { window.open(await urlDeDocumentoDeAviso(doc.ruta, doc.nombre), '_blank', 'noopener'); } catch { /* el botón queda para reintentar */ }
        setBajando(false);
    };
    return (
        <section data-surface="card" className="flex flex-col gap-2 p-3" aria-label={`${nombreDeClase(doc.clase)}: ${doc.nombre}`}>
            <div className="flex items-center gap-2">
                <FileText size={18} className="shrink-0 text-brand-text" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                    <p className="m-0 text-label font-semibold text-brand-text">{nombreDeClase(doc.clase)}</p>
                    <p className="m-0 truncate text-body-sm text-content" title={doc.nombre}>{doc.nombre}</p>
                </div>
                <span className="shrink-0 text-caption text-content-3 tabular-nums">{pesoLegible(doc.tamano)}</span>
                <Button size="sm" variant="secondary" icon={Download} loading={bajando} onClick={bajar}>Descargar</Button>
            </div>
            <Cuerpo doc={doc} Partes={Partes} />
        </section>
    );
}
