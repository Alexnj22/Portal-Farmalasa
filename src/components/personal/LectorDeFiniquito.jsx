import React, { useEffect, useMemo, useState } from 'react';
import { FileText, ScanText, Plus, Trash2, Check } from 'lucide-react';
import LiquidModal from '../common/LiquidModal';
import PieDeModal from '../common/PieDeModal';
import Button from '../common/Button';
import Notice from '../common/Notice';
import PortalInput from '../common/PortalInput';
import TituloDeSeccion from '../common/TituloDeSeccion';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { openStoredFile } from '@nucleo/utils/storageFiles';
import {
    RUBROS_FINIQUITO, borradorDeFiniquito, sumaDeFiniquito, cuadran, montoDe, problemaDeFiniquito, rubrosDeFiniquito,
} from '@nucleo/utils/finiquito';
import { leerFiniquito, confirmarFiniquito } from '@nucleo/data/finiquitos';

const soloMonto = (v) => v.replace(/[^\d.]/g, '');

/**
 * Se monta al abrirse (quien lo usa lo pinta sólo cuando hay un documento que
 * leer): por eso el estado no se reinicia al cambiar de documento.
 *
 * «Leer finiquito»: el portal lee el finiquito ya subido, muestra su desglose,
 * la persona lo corrige y lo confirma (usuario, 2026-12-18: «que lo lea,
 * siempre de ahora en adelante»). Se abre desde la baja, recién subido el
 * documento, y desde Nómina → Aguinaldo → Ya cobraron.
 *
 * La base informa si el total cuadra con el monto acordado de la baja; no
 * frena, y acá tampoco. Un documento que no es un finiquito no se confirma.
 *
 * Sin borrador a propósito (ver `scripts/draft-gate.mjs`): lo llena la
 * lectura, y volver a leer el documento lo reconstruye.
 */
export default function LectorDeFiniquito({ open, onClose, nombre, documento, onConfirmado }) {
    const showToast = useToastStore((s) => s.showToast);
    const [lectura, setLectura] = useState(null); // { leido, montoAcordado } | null mientras lee
    const [error, setError] = useState(null);
    const [b, setB] = useState(null);
    const [guardando, setGuardando] = useState(false);
    const [vuelta, setVuelta] = useState(0);

    const documentoId = documento?.id ?? null;
    useEffect(() => {
        if (!open || !documentoId) return undefined;
        let vivo = true;
        leerFiniquito({ documentoId })
            .then((r) => { if (vivo) { setLectura(r); setB(borradorDeFiniquito(r.leido)); } }, (err) => { if (vivo) setError(err); });
        return () => { vivo = false; };
    }, [open, documentoId, vuelta]);

    const suma = useMemo(() => (b ? sumaDeFiniquito(b) : null), [b]);
    const total = b ? montoDe(b.total) : null;
    const acordado = lectura?.montoAcordado ?? null;
    const cuadraSuma = b ? cuadran(suma, total) : null;
    const cuadraAcordado = b ? cuadran(total, acordado) : null;
    const problema = b ? problemaDeFiniquito(b) : null;
    const esFiniquito = b?.es_finiquito !== false;

    const setRubro = (clave, v) => setB((x) => ({ ...x, rubros: { ...x.rubros, [clave]: soloMonto(v) } }));
    const setLista = (lista, i, campo, v) => setB((x) => ({
        ...x, [lista]: x[lista].map((it, j) => (j === i ? { ...it, [campo]: campo === 'monto' ? soloMonto(v) : v } : it)),
    }));
    const agregar = (lista) => setB((x) => ({ ...x, [lista]: [...x[lista], { concepto: '', monto: '' }] }));
    const quitar = (lista, i) => setB((x) => ({ ...x, [lista]: x[lista].filter((_, j) => j !== i) }));

    const confirmar = async () => {
        if (!b || problema || !esFiniquito) return;
        setGuardando(true);
        const { data, error: err } = await confirmarFiniquito(documentoId, rubrosDeFiniquito(b), lectura.leido);
        setGuardando(false);
        if (err) { showToast('No se confirmó el finiquito', mensajeAmigable(err), 'error'); return; }
        if (data?.cuadra_con_acordado === false) {
            showToast('Finiquito confirmado', 'Quedó guardado, pero no cuadra con el monto acordado de la baja.', 'warning');
        } else {
            showToast('Finiquito confirmado', data?.aguinaldo != null ? `Aguinaldo: ${formatMoney(data.aguinaldo)}.` : 'Quedó guardado.', 'success');
        }
        onConfirmado?.(data);
        onClose();
    };

    const verDocumento = () => openStoredFile(documento.url)
        .catch((err) => showToast('No se pudo abrir el finiquito', mensajeAmigable(err), 'error'));

    const lista = (clave, titulo, vacio) => (
        <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
                <TituloDeSeccion>{titulo}</TituloDeSeccion>
                <Button variant="ghost" size="sm" icon={Plus} onClick={() => agregar(clave)}>Agregar</Button>
            </div>
            {b[clave].length === 0 ? <p className="text-caption text-content-3">{vacio}</p> : b[clave].map((it, i) => (
                <div key={i} className="flex items-end gap-2">
                    <div className="flex-1 min-w-0">
                        <PortalInput label="Concepto" name={`${clave}-concepto-${i}`} value={it.concepto}
                            onChange={(e) => setLista(clave, i, 'concepto', e.target.value)} />
                    </div>
                    <div className="w-32 shrink-0">
                        <PortalInput label="Monto" name={`${clave}-monto-${i}`} inputMode="decimal" prefix="$" value={it.monto}
                            hasError={Number.isNaN(montoDe(it.monto))}
                            onChange={(e) => setLista(clave, i, 'monto', e.target.value)} />
                    </div>
                    <Button variant="ghost" size="sm" icon={Trash2} aria-label={`Quitar ${it.concepto || 'este renglón'}`}
                        onClick={() => quitar(clave, i)} />
                </div>
            ))}
        </section>
    );

    return (
        <LiquidModal open={open} onClose={guardando ? undefined : onClose} maxWidth="max-w-2xl" ariaLabel={`Finiquito de ${nombre}`} soloConBoton>
            <LiquidModal.Header icono={ScanText} tono="brand" titulo={`Finiquito de ${nombre}`}
                subtitulo="Revisa lo que se leyó y confírmalo." onClose={guardando ? undefined : onClose}
                acciones={documento?.url ? <Button variant="ghost" size="sm" icon={FileText} onClick={verDocumento}>Ver documento</Button> : null} />
            <LiquidModal.Body className="space-y-5">
                {error ? (
                    <Notice variant="danger">
                        {mensajeAmigable(error)}{' '}
                        <Button variant="secondary" size="sm" onClick={() => { setError(null); setVuelta((n) => n + 1); }}>Leer de nuevo</Button>
                    </Notice>
                ) : !b ? (
                    <Notice variant="info">Leyendo el finiquito…</Notice>
                ) : (
                    <>
                        {!esFiniquito && <Notice variant="warning">Este documento no parece un finiquito. Revisa que sea el correcto.</Notice>}
                        {b.nombre && <p className="text-caption text-content-2">A nombre de <span className="font-semibold text-content">{b.nombre}</span></p>}
                        <section className="space-y-2">
                            <TituloDeSeccion>Lo que recibió</TituloDeSeccion>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                {RUBROS_FINIQUITO.map((r) => (
                                    <PortalInput key={r.clave} label={r.texto} name={r.clave} inputMode="decimal" prefix="$"
                                        placeholder="No aparece" value={b.rubros[r.clave]}
                                        hasError={Number.isNaN(montoDe(b.rubros[r.clave]))}
                                        onChange={(e) => setRubro(r.clave, e.target.value)} />
                                ))}
                                <PortalInput label="Fecha de pago" name="fecha-pago" type="date" value={b.fecha_pago}
                                    onChange={(e) => setB((x) => ({ ...x, fecha_pago: e.target.value }))} />
                            </div>
                        </section>
                        {lista('otros', 'Otros ingresos', 'Ninguno.')}
                        {lista('descuentos', 'Descuentos', 'Ninguno.')}
                        <section className="space-y-2">
                            <div className="sm:w-1/2">
                                <PortalInput label="Total que recibió" name="total" inputMode="decimal" prefix="$" value={b.total}
                                    hasError={Number.isNaN(total)}
                                    onChange={(e) => setB((x) => ({ ...x, total: soloMonto(e.target.value) }))} />
                            </div>
                            {cuadraSuma === false && (
                                <Notice variant="warning" compact>
                                    Lo que recibió menos los descuentos suma {formatMoney(suma)}, y el total dice {formatMoney(total)}.
                                </Notice>
                            )}
                            {cuadraAcordado === false && (
                                <Notice variant="warning" compact>
                                    No cuadra con el monto acordado de la baja ({formatMoney(acordado)}). Puedes confirmarlo igual.
                                </Notice>
                            )}
                            {cuadraAcordado === true && (
                                <Notice variant="success" compact>Cuadra con el monto acordado de la baja.</Notice>
                            )}
                        </section>
                    </>
                )}
            </LiquidModal.Body>
            <PieDeModal izquierda={problema && b && esFiniquito ? <span className="text-caption text-content-3">{problema}</span> : null}>
                <Button variant="secondary" onClick={onClose} disabled={guardando}>Cancelar</Button>
                {b && esFiniquito && (
                    <Button icon={Check} onClick={confirmar} loading={guardando} disabled={Boolean(problema)}>Confirmar</Button>
                )}
            </PieDeModal>
        </LiquidModal>
    );
}
