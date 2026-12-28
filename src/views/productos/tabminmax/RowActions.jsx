// Extracted from TabMinMax.jsx (Bloque 6.C) — máx 3 elementos visibles +
// dropdown "Más".
import { useState, useCallback, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, m as motion } from 'framer-motion';
import {
    XCircle, RotateCcw, History, Eye, EyeOff, Trash2, Upload, MoreHorizontal, MessageSquareText } from 'lucide-react';
import useCapaFlotante from '../../../plataforma/capaFlotante';
import { useEnHojaDeAcciones } from '../../../components/common/hojaDeAcciones';
import { LoadingState } from '../../../components/common/StateViews';

export default function RowActions({ row, filterHidden, hasDraft, dead, noHistory, canManage, puedeCeroEnTodas, publishing, hidingIds, onOpenMotivo,
    isBodegaRow, compacta = false,
    onUnhide, onHide, onZeroOut, onResetToCalc, onOpenHistory, onDiscardDraft, onPublish, onZeroAllBranches }) {

    // ── En la hoja del teléfono esta celda cambia de forma ───────────────
    // Acá arriba es una columna de 80px: tres botones de 13px y un «Más» que se
    // abre al pasar el mouse. En la hoja de la mantenida hay ancho de sobra y
    // no hay mouse — así que las acciones se listan TODAS, sin desplegable, con
    // el objetivo de dedo completo. Lo pregunta al contexto en vez de recibir
    // una prop: si no, la vista tendría que rendir esta celda dos veces, una
    // por forma, y mantener las dos en sincronía a ojo.
    const enHoja = useEnHojaDeAcciones();

    const [open, setOpen]   = useState(false);
    const [menuPos, setMenuPos] = useState(null);
    const closeRef = useRef(null);
    const btnRef   = useRef(null);

    // Con el menú abierto, la fila y la tarjeta de atrás se quedan quietas.
    // La regla sólo apaga `transform`/`box-shadow`, nunca `pointer-events`, así
    // que el mouseenter/mouseleave que abre y cierra este menú sigue igual.
    // Ver `src/plataforma/capaFlotante.js`.
    useCapaFlotante(open);

    const openMenu = useCallback(() => {
        clearTimeout(closeRef.current);
        if (btnRef.current) {
            const r = btnRef.current.getBoundingClientRect();
            setMenuPos({ right: window.innerWidth - r.right, bottom: window.innerHeight - r.top + 4 });
        }
        setOpen(true);
    }, []);
    const closeMenu = useCallback(() => { closeRef.current = setTimeout(() => setOpen(false), 180); }, []);
    const cancelClose = useCallback(() => clearTimeout(closeRef.current), []);

    useEffect(() => {
        if (!open) return;
        const close = () => setOpen(false);
        window.addEventListener('scroll', close, true);
        return () => window.removeEventListener('scroll', close, true);
    }, [open]);

    const hasPoner0   = !dead && !noHistory && canManage && !isBodegaRow;
    const hasRestaura = canManage && (row.calc_min != null || hasDraft || row.has_manual);
    const hasDescarta = hasDraft && canManage && !isBodegaRow;

    // `min-h-[var(--tap-min)]`: con `py-1.5` y dos líneas chicas estos botones
    // medían **37px** de alto, siete por debajo del mínimo del dedo. No es uno:
    // son los tres de cada fila, y el barrido total de las 37 vistas los contó
    // **125** en Mín·Máx — de lejos el número más alto del portal, y todos la
    // misma forma. En escritorio `--tap-min` vale 0 y no cambia nada.
    const B = 'flex flex-col items-center justify-center gap-0.5 px-1.5 py-1.5 min-h-[var(--tap-min)] rounded-lg transition-colors duration-[var(--dur-fast)]';
    const sp = {
        whileTap: { scale: 0.87, transition: { type: 'spring', stiffness: 1200, damping: 40 } },
    };

    // Ambas viven en el mismo slot: con borrador pendiente la acción de primera
    // mano es tirar el cambio que no se quiere aplicar (Descartar → vuelve al
    // publicado), no reescribirlo con el calculado (Restaurar), que baja a "Más".
    const btnDescartar = { key: 'desc', icon: <Trash2 size={13}/>, label: 'Descartar',
        cls: `${B} text-danger-text hover:text-danger-text hover:bg-danger/10`,
        dropCls: 'text-danger-text hover:text-danger-text hover:bg-danger/10',
        onClick: () => onDiscardDraft() };
    const btnRestaurar = { key: 'restaurar', icon: <RotateCcw size={13}/>, label: 'Restaurar',
        cls: `${B} text-success hover:text-success-text hover:bg-success/10`,
        dropCls: 'text-success hover:text-success-text hover:bg-success/10',
        onClick: () => onResetToCalc() };

    const pool = [
        hasPoner0   && { key: 'poner0',   icon: <XCircle size={13}/>,   label: 'Poner 0',
            cls: `${B} text-danger-text hover:text-danger-text hover:bg-danger/10`,
            dropCls: 'text-danger-text hover:text-danger-text hover:bg-danger/10',
            onClick: () => onZeroOut() },
        hasDescarta ? btnDescartar : (hasRestaura && btnRestaurar),
        { key: 'hist', icon: <History size={13}/>, label: 'Historial',
            cls: `${B} text-chart-1-text hover:text-brand-text hover:bg-chart-1/10`,
            dropCls: 'text-chart-1-text hover:text-brand-text hover:bg-chart-1/10',
            onClick: () => onOpenHistory() },
        filterHidden
            ? { key: 'show', icon: <Eye size={13}/>, label: 'Mostrar',
                cls: `${B} text-chart-3-text hover:text-chart-3-text hover:bg-chart-3/10`,
                dropCls: 'text-chart-3-text hover:text-chart-3-text hover:bg-chart-3/10',
                onClick: () => onUnhide() }
            : { key: 'hide', icon: hidingIds.has(row.erp_product_id) ? <LoadingState variant="inline" size="sm" /> : <EyeOff size={13}/>,
                label: 'Ocultar',
                cls: `${B} text-content-3 hover:text-content-2 hover:bg-surface-card-hover disabled:pointer-events-none`,
                dropCls: 'text-content-3 hover:text-content-2 hover:bg-surface-card-hover',
                onClick: () => onHide(), disabled: hidingIds.has(row.erp_product_id) },
        isBodegaRow && puedeCeroEnTodas && { key: 'zero_all', icon: <XCircle size={13}/>, label: '0 en todas las sucursales',
            cls: `${B} text-danger-text hover:text-danger-text hover:bg-danger/10`,
            dropCls: 'text-danger-text hover:text-danger-text hover:bg-danger/10',
            onClick: () => onZeroAllBranches() },
    ].filter(Boolean);

    const extraBtns = [
        // El porqué del ajuste. Va en «Más» y no en la fila: es la acción de
        // segunda mano —primero se ve el conflicto, después se explica— y sólo
        // tiene sentido donde ya hay un ajuste puesto o se está por poner uno.
        canManage && onOpenMotivo && { key: 'motivo', icon: <MessageSquareText size={12}/>,
            label: row._manual_motivo ? 'Ver motivo' : 'Poner motivo',
            cls: 'text-content-2 hover:text-content hover:bg-surface-card-hover',
            onClick: () => onOpenMotivo() },
        hasDescarta && hasRestaura && btnRestaurar,
        hasDraft && canManage && !isBodegaRow && { key: 'pub', icon: <Upload size={12}/>, label: 'Publicar',
            cls: 'text-brand-text hover:text-brand-hover hover:bg-chart-1/10',
            onClick: () => onPublish([row.erp_product_id]), disabled: publishing },
    ].filter(Boolean);
    const allBtns      = [...pool, ...extraBtns];
    // `compacta`: no caben los rótulos sin cortar la tabla; van todas en «Más».
    const aLaVista     = compacta ? 0 : allBtns.length <= 3 ? allBtns.length : 2;
    const visibleBtns  = allBtns.slice(0, aLaVista);
    const dropdownBtns = allBtns.slice(aLaVista);

    if (enHoja) {
        return (
            <div className="flex flex-col">
                {allBtns.map(btn => (
                    <button key={btn.key} type="button"
                        disabled={btn.disabled}
                        onClick={e => { e.stopPropagation(); if (!btn.disabled) btn.onClick(); }}
                        className={`flex items-center gap-3 px-2 py-3 min-h-[var(--tap-min)]
                            rounded-xl text-left border-b border-divider last:border-b-0
                            transition-colors duration-[var(--dur-fast)]
                            active:bg-surface-card-hover disabled:opacity-40
                            disabled:pointer-events-none ${btn.dropCls ?? ''}`}>
                        <span className="shrink-0 flex items-center justify-center w-5">{btn.icon}</span>
                        <span className="text-body font-bold">{btn.label}</span>
                    </button>
                ))}
            </div>
        );
    }

    return (
        /* Single group wrapper: onMouseLeave fires only when cursor exits ALL 3 buttons */
        <div
            className="flex items-center justify-center"
            onMouseEnter={cancelClose}
            onMouseLeave={closeMenu}
        >
            {visibleBtns.map(btn => (
                <motion.button key={btn.key}
                    onClick={e => { e.stopPropagation(); if (!btn.disabled) btn.onClick(); }}
                    disabled={btn.disabled}
                    title={btn.label}
                    {...sp}
                    className={btn.cls}>
                    {btn.icon}
                    <span className="text-micro font-bold leading-none">{btn.label}</span>
                </motion.button>
            ))}

            {/* Más — solo cuando hay items en el dropdown */}
            {dropdownBtns.length > 0 && (
                <div ref={btnRef} onMouseEnter={openMenu}>
                    <motion.button
                        onClick={e => { e.stopPropagation(); open ? closeMenu() : openMenu(); }}
                        {...sp}
                        className={`${B} text-content-3 hover:text-content-2 hover:bg-surface-card-hover`}>
                        <MoreHorizontal size={13}/>
                        <span className="text-micro font-bold leading-none">Más</span>
                    </motion.button>
                </div>
            )}

            {/* AnimatePresence INSIDE createPortal so it can track its children */}
            {createPortal(
                <AnimatePresence>
                {open && dropdownBtns.length > 0 && menuPos && (
                    <motion.div
                        key="more-menu"
                        initial={{ opacity: 0, y: 4, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: 2, scale: 0.97 }}
                        transition={{ duration: 0.1, ease: 'easeOut' }}
                        onMouseEnter={cancelClose}
                        onMouseLeave={closeMenu}
                        style={{
                            position: 'fixed',
                            right: menuPos.right,
                            bottom: menuPos.bottom,
                            zIndex: 9999,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '2px',
                            padding: '6px',
                            borderRadius: '14px',
                            minWidth: '108px',
                            // El fondo, el borde y el vidrio salen de
                            // `data-surface="dropdown"`: eran
                            // `rgba(252,253,255,.95)` fijo — blanco sobre los
                            // dos temas oscuros.
                        }}
                        data-surface="dropdown">
                        {dropdownBtns.map((item) => (
                            <motion.button key={item.key}
                                whileTap={{ scale: 0.93, transition: { type: 'spring', stiffness: 1200, damping: 40 } }}
                                disabled={item.disabled}
                                onClick={e => { e.stopPropagation(); if (!item.disabled) { item.onClick(); setOpen(false); } }}
                                className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-caption font-semibold whitespace-nowrap transition-colors duration-[var(--dur-fast)] disabled:opacity-40 disabled:pointer-events-none ${item.dropCls ?? item.cls}`}>
                                {item.icon}
                                {item.label}
                            </motion.button>
                        ))}
                    </motion.div>
                )}
                </AnimatePresence>,
                document.body
            )}
        </div>
    );
}
