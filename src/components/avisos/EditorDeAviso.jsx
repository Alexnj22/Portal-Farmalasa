import React, { useRef, useState } from 'react';
import { Bold, Heading, List, ImagePlus } from 'lucide-react';
import Button from '../common/Button';
import PortalTextarea from '../common/PortalTextarea';
import { TONOS, LIMITES } from '@nucleo/utils/contenidoDeAviso';
import { subirFotoDeAviso } from '@nucleo/data/system';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { useToastStore } from '@nucleo/store/toastStore';

/**
 * El texto del aviso con formato (2026-12-18). Se escribe con marcas cortas
 * (`contenidoDeAviso.js`) y la barra las pone por uno: seleccionar y apretar
 * Negrita o un color envuelve lo seleccionado; Título y Lista marcan los
 * renglones. Ctrl/⌘+B es negrita. Las fotos se suben al momento y quedan en el
 * texto como `[foto N]`, donde van a salir.
 */
const PUNTO = {
    danger: 'bg-danger-solid', warning: 'bg-warning-solid', success: 'bg-success-solid', info: 'bg-brand', neutral: 'bg-content-3',
};
// El ícono de cada color es su punto: `Button` lo pinta como cualquier ícono.
const ICONO_DE_TONO = Object.fromEntries(Object.entries(PUNTO).map(([k, bg]) => {
    const Punto = () => <span className={`block h-3.5 w-3.5 rounded-full ${bg}`} aria-hidden="true" />;
    Punto.displayName = `Punto_${k}`;
    return [k, Punto];
}));

export default function EditorDeAviso({ texto, onTexto, fotos, onFotos, employeeId, disabled = false }) {
    const ref = useRef(null);
    const archivoRef = useRef(null);
    const [subiendo, setSubiendo] = useState(false);

    // Cambia el texto y deja la selección donde corresponde.
    const aplicar = (nuevo, desde, hasta) => {
        onTexto(nuevo);
        requestAnimationFrame(() => {
            const el = ref.current;
            if (!el) return;
            el.focus();
            el.setSelectionRange(desde, hasta);
        });
    };

    const envolver = (antes, despues, vacio) => {
        const el = ref.current;
        const ini = el?.selectionStart ?? texto.length;
        const fin = el?.selectionEnd ?? texto.length;
        const sel = texto.slice(ini, fin) || vacio;
        const nuevo = texto.slice(0, ini) + antes + sel + despues + texto.slice(fin);
        aplicar(nuevo, ini + antes.length, ini + antes.length + sel.length);
    };

    const marcarRenglones = (marca) => {
        const el = ref.current;
        const ini = el?.selectionStart ?? texto.length;
        const fin = el?.selectionEnd ?? texto.length;
        const desde = texto.lastIndexOf('\n', ini - 1) + 1;
        const hastaNl = texto.indexOf('\n', fin);
        const hasta = hastaNl === -1 ? texto.length : hastaNl;
        const bloque = texto.slice(desde, hasta).split('\n')
            .map((l) => (l.startsWith(marca) ? l.slice(marca.length) : marca + l)).join('\n');
        aplicar(texto.slice(0, desde) + bloque + texto.slice(hasta), desde, desde + bloque.length);
    };

    const insertarRenglon = (linea) => {
        const el = ref.current;
        const pos = el?.selectionEnd ?? texto.length;
        const antes = texto.slice(0, pos);
        const despues = texto.slice(pos);
        const pre = antes && !antes.endsWith('\n\n') ? (antes.endsWith('\n') ? '\n' : '\n\n') : '';
        const post = despues && !despues.startsWith('\n') ? '\n\n' : '';
        const nuevo = antes + pre + linea + post + despues;
        const cursor = (antes + pre + linea).length;
        aplicar(nuevo, cursor, cursor);
    };

    const alTeclear = (e) => {
        if (!disabled && !subiendo && (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'b') {
            e.preventDefault();
            envolver('**', '**', 'texto');
        }
    };

    const alElegirFoto = async (e) => {
        const archivo = e.target.files?.[0];
        e.target.value = '';
        if (!archivo) return;
        if (fotos.length >= LIMITES.fotos) {
            useToastStore.getState().showToast('Ya tiene todas las fotos', `Un aviso lleva hasta ${LIMITES.fotos} fotos.`, 'warning');
            return;
        }
        if (archivo.size > 5 * 1024 * 1024) {
            useToastStore.getState().showToast('La foto es muy pesada', 'Hasta 5 MB.', 'warning');
            return;
        }
        setSubiendo(true);
        try {
            const ruta = await subirFotoDeAviso(employeeId, archivo);
            // El campo queda quieto mientras sube: lo escrito en el medio se
            // perdía al insertar con el texto del inicio (Revisión, 2026-12-18).
            const n = fotos.length + 1;
            onFotos((f) => [...f, ruta]);
            insertarRenglon(`[foto ${n}]`);
        } catch (err) {
            useToastStore.getState().showToast('No se pudo subir la foto', mensajeAmigable(err), 'error');
        } finally {
            setSubiendo(false);
        }
    };

    return (
        <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-1" role="toolbar" aria-label="Formato del aviso">
                <Button variant="ghost" iconOnly icon={Bold} title="Negrita (Ctrl+B)" aria-label="Negrita" disabled={disabled || subiendo}
                    onClick={() => envolver('**', '**', 'texto')} />
                <Button variant="ghost" iconOnly icon={Heading} aria-label="Título" disabled={disabled || subiendo}
                    onClick={() => marcarRenglones('# ')} />
                <Button variant="ghost" iconOnly icon={List} aria-label="Lista" disabled={disabled || subiendo}
                    onClick={() => marcarRenglones('- ')} />
                <span className="mx-1 h-5 w-px bg-divider" aria-hidden="true" />
                {TONOS.map((t) => (
                    <Button key={t.key} variant="ghost" iconOnly icon={ICONO_DE_TONO[t.key]} aria-label={`Texto en ${t.nombre}`} disabled={disabled || subiendo}
                        onClick={() => envolver(`{${t.nombre}:`, '}', 'texto')} />
                ))}
                <span className="mx-1 h-5 w-px bg-divider" aria-hidden="true" />
                <Button variant="ghost" icon={ImagePlus} disabled={disabled || subiendo || fotos.length >= LIMITES.fotos} loading={subiendo}
                    onClick={() => archivoRef.current?.click()}>Foto</Button>
                <input ref={archivoRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={alElegirFoto} aria-hidden="true" tabIndex={-1} />
            </div>
            <PortalTextarea ref={ref} name="aviso-contenido" value={texto} onChange={(e) => onTexto(e.target.value)} onKeyDown={alTeclear}
                readOnly={disabled || subiendo} placeholder="Escribe el aviso. Selecciona una palabra y elige negrita o un color." textareaClassName="min-h-[10rem] font-mono-none" />
            <p className="text-caption text-content-3">
                {'**negrita** · {rojo:texto} · # Título · - punto de lista. Un renglón en blanco separa párrafos.'}
            </p>
        </div>
    );
}
