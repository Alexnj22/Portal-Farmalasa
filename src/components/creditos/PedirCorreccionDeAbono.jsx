/**
 * Pedir que se corrija o se anule un abono de crédito (2026-12-17: sale de
 * Cuentas por cobrar para usarse también desde los movimientos de la caja).
 * Pide, no cambia: lo decide quien aprueba (`pedir_correccion` en
 * `creditos-erp`). `abono.erp_id_borrable` es el id del abono en la caja; el
 * que guarda el portal (`creditos_abonos_portal.erp_abono_id`) es el mismo.
 */
import { useCallback, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import Button from '../common/Button';
import LiquidModal from '../common/LiquidModal';
import LiquidSelect from '../common/LiquidSelect';
import Notice from '../common/Notice';
import PortalInput from '../common/PortalInput';
import PortalTextarea from '../common/PortalTextarea';
import AvisoDeFalta from '../common/AvisoDeFalta';
import FileField from '../common/FileField';
import TituloDeSeccion from '../common/TituloDeSeccion';
import { LoadingState } from '../common/StateViews';
import { useToastStore } from '@nucleo/store/toastStore';
import { irAlCampo } from '../../plataforma/irAlCampo';
import { leerPagoDeCredito, pedirCorreccionDeAbono } from '@nucleo/data/creditos';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaCorta } from '@nucleo/utils/ticketCampos';
import { FORMAS_DE_COBRO as FORMAS, MOTIVO_DEL_FRENO } from '@nucleo/utils/abonoDeCredito';

/** El aviso del nombre que no se reconoce.
 *
 *  No frena —el cliente ya pagó— pero tampoco pasa derecho: el cobro se
 *  registra como SOLICITUD y el crédito conserva su saldo hasta que alguien
 *  con la cartera a la vista confirme que el dinero entró. Es lo que pidió el
 *  usuario el 2026-09-04, y es la única de las tres salidas que no obliga a
 *  elegir entre dejar sin pagar al cliente y dar por cobrado lo que nadie
 *  comprobó. */
export function AvisoDeNombre({ lectura }) {
    if (!lectura?.nombreSinReconocer) return null;
    const dice = lectura.leido?.beneficiario;
    return (
        <Notice variant="warning" icon={AlertTriangle}>
            {dice
                ? <>El comprobante está a nombre de <strong>«{dice}»</strong>, que no es la empresa.</>
                : <>El comprobante no dice a quién se le pagó.</>}
            {' '}El cobro se va a registrar <strong>esperando aprobación</strong>. El
            crédito sigue con saldo hasta que confirmen el pago.
        </Notice>
    );
}

/**
 * Pedir que se anule o se corrija un abono ya cobrado.
 *
 * Quien cobró NO lo deshace. «Si se quiere editar un abono, no permite; que sea
 * como solicitud a supervisor» (usuario, 2-sep). Y corregir se aplica BORRANDO
 * el abono y volviéndolo a hacer, que es lo único que el sistema de la caja
 * permite: su panel abona y borra, no edita.
 */
export default function PedirCorreccion({ credito, abono, onClose, onListo }) {
    const showToast = useToastStore((s) => s.showToast);
    const [que, setQue] = useState('ANULAR');
    const [montoNuevo, setMontoNuevo] = useState(String(abono.monto ?? ''));
    const [formaNueva, setFormaNueva] = useState(abono.forma || 'Efectivo');
    const [documento, setDocumento] = useState(abono.documento || '');
    const [motivo, setMotivo] = useState('');
    const [ocupado, setOcupado] = useState(false);

    // El comprobante, cuando lo que cambia es la forma de pago: es el mismo
    // modal de foto y reconocimiento del cobro, por pedido del usuario.
    const [archivo, setArchivo] = useState(null);
    const [leyendo, setLeyendo] = useState(false);
    const [lectura, setLectura] = useState(null);
    const conPapel = que === 'FORMA' && formaNueva !== 'Efectivo';

    const leer = useCallback(async (f) => {
        setArchivo(f); setLectura(null);
        if (!f) return;
        setLeyendo(true);
        const r = await leerPagoDeCredito(f, { forma: formaNueva, saldo: Number(abono.monto) || 0 });
        setLeyendo(false);
        if (r?.error) { showToast('No se pudo leer', mensajeAmigable(r.error), 'warning'); return; }
        setLectura(r);
        if (r.sugerido?.documento) setDocumento(String(r.sugerido.documento));
    }, [formaNueva, abono.monto, showToast]);

    const bloqueado = lectura && lectura.veredicto !== 'OK';
    // Qué falta para pedir, en el orden del formulario, y a qué campo lleva el
    // aviso del pie (2026-11-14). Las mismas condiciones que antes formaban
    // `valido` (un AND: el orden sólo elige el texto).
    const queFalta = que === 'MONTO' && !(Number(montoNuevo) > 0) ? { texto: 'Escribe el monto correcto.', campo: 'correccion-monto' }
        : conPapel && !archivo ? { texto: 'Sube el comprobante.', campo: 'correccion-comprobante' }
        : conPapel && !lectura ? { texto: 'Falta que se lea el comprobante.', campo: 'correccion-comprobante' }
        : bloqueado ? { texto: MOTIVO_DEL_FRENO[lectura.veredicto] || 'El comprobante no se pudo dar por bueno.', campo: conPapel ? 'correccion-comprobante' : null }
        : motivo.trim().length < 5 ? { texto: 'Escribe por qué hay que corregirlo.', campo: 'correccion-motivo' }
        : null;
    const valido = !queFalta;

    const pedir = useCallback(async () => {
        setOcupado(true);
        const r = await pedirCorreccionDeAbono({
            sala: credito.branch_id, credito: credito.credito,
            abonoErp: abono.erp_id_borrable, que, motivo: motivo.trim(),
            montoActual: Number(abono.monto), montoNuevo: Number(montoNuevo),
            formaActual: abono.forma, formaNueva,
            documentoNuevo: documento || null,
            fechaDocumento: lectura?.sugerido?.fecha || null,
            pos: lectura?.sugerido?.pos || null,
            lectura: lectura || null,
            cliente: credito.cliente,
        });
        setOcupado(false);
        if (r?.error || r?.ok === false) {
            showToast('No se pudo pedir', mensajeAmigable(r.error || r), 'error');
            return;
        }
        showToast('Solicitud enviada', 'La decide un supervisor o administrador.', 'success');
        onListo?.();
    }, [credito, abono, que, motivo, montoNuevo, formaNueva, documento, lectura, showToast, onListo]);

    return (
        <LiquidModal open onClose={onClose} maxWidth="max-w-md" ariaLabel="Pedir una corrección">
            <div className="p-5 space-y-4 max-h-[85vh] overflow-y-auto">
                <div>
                    <TituloDeSeccion nivel="tarjeta">Pedir una corrección</TituloDeSeccion>
                    <p className="text-body-sm text-content-2 mt-1">
                        {formatMoney(abono.monto)} · {abono.forma} · {fechaCorta(abono.fecha)}
                    </p>
                </div>

                {/* Se dice ANTES de elegir: corregir no es un UPDATE allá, y
                    quien pide tiene que saber qué va a pasar de verdad. */}
                <Notice variant="info">
                    Para corregir un abono, <strong>se borra y se vuelve a hacer</strong>.
                    En su historial quedan los dos abonos.
                </Notice>

                <LiquidSelect label="Qué hay que hacer" value={que} onChange={(v) => setQue(v || 'ANULAR')}
                    clearable={false}
                    options={[
                        { value: 'ANULAR', label: 'Anularlo, no debió cobrarse' },
                        { value: 'MONTO',  label: 'Corregir el monto' },
                        { value: 'FORMA',  label: 'Corregir la forma de pago' },
                    ]} />

                {que === 'MONTO' && (
                    <PortalInput name="correccion-monto" label="Monto correcto" inputMode="decimal" value={montoNuevo}
                        onChange={(e) => setMontoNuevo(e.target.value)} />
                )}

                {que === 'FORMA' && (
                    <>
                        <LiquidSelect label="Forma correcta" value={formaNueva}
                            onChange={(v) => { setFormaNueva(v || 'Efectivo'); setArchivo(null); setLectura(null); }}
                            options={FORMAS.map((f) => ({ value: f, label: f }))} clearable={false} />
                        {conPapel && (
                            <>
                                <div data-campo="correccion-comprobante">
                                    <FileField label="Comprobante" accept="image/*,application/pdf"
                                        file={archivo} hint="Una foto o el PDF del banco"
                                        onChange={leer} />
                                </div>
                                {leyendo && <LoadingState label="Leyendo el comprobante" />}
                                {bloqueado && (
                                    <Notice variant="danger" icon={AlertTriangle}>
                                        {MOTIVO_DEL_FRENO[lectura.veredicto]
                                            || 'El comprobante no se pudo dar por bueno.'}
                                    </Notice>
                                )}
                                {!bloqueado && <AvisoDeNombre lectura={lectura} />}
                                <PortalInput label="Número del comprobante" value={documento} maxLength={40}
                                    onChange={(e) => setDocumento(e.target.value)} />
                            </>
                        )}
                    </>
                )}

                <PortalTextarea name="correccion-motivo" label="Por qué" value={motivo} rows={3}
                    placeholder="Qué pasó, en una frase"
                    onChange={(e) => setMotivo(e.target.value)} />

                <div className="flex justify-end gap-2">
                    {queFalta && !ocupado && <AvisoDeFalta motivo={queFalta.texto} onIr={queFalta.campo ? () => irAlCampo(queFalta.campo) : null} />}
                    <Button variant="ghost" onClick={onClose}>Cancelar</Button>
                    <Button variant="primary" disabled={ocupado || !valido} onClick={pedir}>
                        Pedir
                    </Button>
                </div>
            </div>
        </LiquidModal>
    );
}
