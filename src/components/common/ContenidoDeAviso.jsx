import React, { Suspense, lazy, useEffect, useState } from 'react';
import { urlPublicaDe, getSignedFileUrl } from '@nucleo/utils/storageFiles';
import { nombreDeClase } from '@nucleo/utils/contenidoDeAviso';

// El documento adjunto (2026-12-19) se carga recién cuando un aviso lo trae:
// los avisos fijos se pintan al arrancar.
const DocumentoDelAviso = lazy(() => import('./DocumentoDelAviso'));

/**
 * Pinta un aviso: con `contenido` recorre sus bloques (negrita, color, títulos,
 * listas y fotos); sin él, el `message` de siempre. NUNCA HTML: el texto entra
 * como texto, así que nada de lo que escriba alguien se ejecuta.
 *
 * Los colores son los tonos del Badge, como texto (no como pastilla), para que
 * un párrafo con una palabra en rojo se siga leyendo como párrafo.
 */
const TONO = {
    success: 'text-success-text',
    warning: 'text-warning-text',
    danger: 'text-danger-text',
    info: 'text-brand-text',
    neutral: 'text-content-3',
};

// El marcador pinta sobre fondo oscuro fijo (no sigue el tema): ahí los tonos
// van en su variante clara.
const TONO_OSCURO = {
    success: 'text-success',
    warning: 'text-warning',
    danger: 'text-danger',
    info: 'text-brand',
    neutral: 'text-white/50',
};

function Partes({ partes, oscuro }) {
    const tonos = oscuro ? TONO_OSCURO : TONO;
    return (partes || []).map((p, i) => {
        const cls = [p.negrita ? (oscuro ? 'font-semibold text-white' : 'font-semibold text-content') : '', p.tono ? tonos[p.tono] ?? '' : ''].filter(Boolean).join(' ');
        return cls ? <span key={i} className={cls}>{p.texto}</span> : <React.Fragment key={i}>{p.texto}</React.Fragment>;
    });
}

/** Las fotos viven en un bucket privado: se firman al pintarlas. */
function Foto({ ruta, pie }) {
    const [url, setUrl] = useState(null);
    const [fallo, setFallo] = useState(false);
    useEffect(() => {
        let vivo = true;
        getSignedFileUrl(urlPublicaDe('avisos', ruta))
            .then((u) => { if (vivo) { if (u) setUrl(u); else setFallo(true); } })
            .catch(() => { if (vivo) setFallo(true); });
        return () => { vivo = false; };
    }, [ruta]);
    return (
        <figure className="m-0">
            {url ? (
                <img src={url} alt={pie || 'Foto del aviso'} loading="lazy"
                    className="block max-h-[60vh] w-auto max-w-full rounded-2xl border border-border-card object-contain" />
            ) : (
                <div className={`flex h-40 items-center justify-center rounded-2xl border border-border-card text-caption text-content-3 ${fallo ? '' : 'skeleton'}`}>
                    {fallo ? 'No se pudo abrir la foto' : null}
                </div>
            )}
            {pie && <figcaption className="mt-1.5 text-caption text-content-3">{pie}</figcaption>}
        </figure>
    );
}

/**
 * `sobreOscuro`: el marcador. Ahí las fotos no se firman (es 3.0): se avisa
 * que el aviso tiene foto y que se mira en la app.
 *
 * @param {{ aviso: { message?: string, contenido?: object[]|null }, className?: string, tamano?: 'normal'|'grande'|'kiosco', sobreOscuro?: boolean }} p
 */
export default function ContenidoDeAviso({ aviso, className = '', tamano = 'normal', sobreOscuro = false }) {
    const texto = tamano === 'kiosco' ? 'text-subtitle md:text-body-xl' : tamano === 'grande' ? 'text-body-lg' : 'text-body';
    const bloques = Array.isArray(aviso?.contenido) && aviso.contenido.length ? aviso.contenido : null;
    if (!bloques) {
        return <p className={`${texto} leading-relaxed whitespace-pre-wrap ${className}`}>{aviso?.message}</p>;
    }
    return (
        <div className={`flex flex-col gap-3 ${texto} leading-relaxed ${className}`}>
            {bloques.map((b, i) => {
                if (b.tipo === 'titulo') return <p key={i} className={`text-title font-semibold ${sobreOscuro ? 'text-white' : 'text-content'}`}><Partes partes={b.partes} oscuro={sobreOscuro} /></p>;
                if (b.tipo === 'lista') {
                    return (
                        <ul key={i} className="m-0 flex list-disc flex-col gap-1 pl-5">
                            {(b.items || []).map((it, j) => <li key={j}><Partes partes={it} oscuro={sobreOscuro} /></li>)}
                        </ul>
                    );
                }
                if (b.tipo === 'imagen') return sobreOscuro ? null : <Foto key={i} ruta={b.ruta} pie={b.pie} />;
                if (b.tipo === 'documento') {
                    return sobreOscuro ? null : (
                        <Suspense key={i} fallback={<div className="skeleton h-24 rounded-2xl" />}>
                            <DocumentoDelAviso doc={b} Partes={Partes} />
                        </Suspense>
                    );
                }
                return <p key={i} className="m-0 whitespace-pre-wrap"><Partes partes={b.partes} oscuro={sobreOscuro} /></p>;
            })}
            {sobreOscuro && bloques.some((b) => b.tipo === 'imagen') && (
                <p className="m-0 text-body-sm text-white/50">Tiene foto, mírala en la app.</p>
            )}
            {sobreOscuro && bloques.filter((b) => b.tipo === 'documento').map((b, i) => (
                <p key={`d${i}`} className="m-0 text-body-sm text-white/50">{nombreDeClase(b.clase)} adjunto: {b.nombre}. Míralo en la app.</p>
            ))}
        </div>
    );
}
