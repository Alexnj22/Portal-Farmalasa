import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { corregirMinMaxHistorico } from '@nucleo/data/historico';
import { sucursalDeReferencia } from '@nucleo/utils/historico';
import { formatQty } from '@nucleo/utils/formatNumber';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import Button from '../../components/common/Button';
import LiquidModal from '../../components/common/LiquidModal';
import Notice from '../../components/common/Notice';
import PortalInput from '../../components/common/PortalInput';

/** Corrige un Mín/Máx calculado. No cambia el de ninguna sucursal. */
export default function ModalMinMax({ fila: f, onCerrar, onListo }) {
    const quien = useStaffStore((s) => s.employees?.find((e) => e.id === f.corregido_por));
    const [min, setMin] = useState(String(f.min ?? ''));
    const [max, setMax] = useState(String(f.max ?? ''));
    const [guardando, setGuardando] = useState(false);
    const entero = (v) => (/^\d{1,6}$/.test(String(v).trim()) ? Number(v) : null);
    const a = entero(min), b = entero(max);
    const mal = a != null && b != null && b < a;

    const puedeVolver = f.max_corregido != null || (f.revisar && f.max_calc != null);

    const guardar = async (x, y) => {
        setGuardando(true);
        const { error } = await corregirMinMaxHistorico(f.id, x, y);
        setGuardando(false);
        const { showToast } = useToastStore.getState();
        if (error) { showToast('No se guardó', mensajeAmigable(error, 'Intenta otra vez.'), 'error'); return; }
        showToast(y == null ? 'Queda el calculado' : 'Mín/Máx guardado', f.nombre, 'success');
        onListo();
    };

    return (
        <LiquidModal open onClose={onCerrar} maxWidth="max-w-md" ariaLabel={f.nombre}>
            <LiquidModal.Header titulo={f.nombre} subtitulo={f.laboratorio || 'Mín/Máx calculado'} icono={Pencil} onClose={onCerrar} />
            <LiquidModal.Body>
                <div className="flex flex-col gap-4">
                    {f.revisar && <Notice variant="warning">Un producto que sumaba aquí ya tiene el suyo. Revisa el Mín/Máx y confírmalo.</Notice>}
                    <div className="grid grid-cols-2 gap-3">
                        <PortalInput name="min" label="Mínimo" type="number" value={min} onChange={(e) => setMin(e.target.value)} />
                        <PortalInput name="max" label="Máximo" type="number" value={max} onChange={(e) => setMax(e.target.value)}
                            hasError={mal} errorMessage="Menor que el mínimo" />
                    </div>
                    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-body-sm">
                        <dt className="text-content-3">Calculado</dt>
                        <dd className="text-content tabular-nums">{f.max_calc != null ? `${formatQty(f.min_calc)} / ${formatQty(f.max_calc)}` : 'Pocas ventas para calcularlo'}</dd>
                        {f.max_referencia != null && (<><dt className="text-content-3">En {sucursalDeReferencia(f)}</dt><dd className="text-content tabular-nums">{formatQty(f.min_referencia)} / {formatQty(f.max_referencia)}</dd></>)}
                        {f.dias != null && (<><dt className="text-content-3">Días con venta</dt><dd className="text-content tabular-nums">{formatQty(f.dias)}</dd></>)}
                        {f.product_id && f.anteriores && (<><dt className="text-content-3">{f.equivalente ? 'Suma las ventas de' : 'En el histórico'}</dt><dd className="text-content">{f.anteriores}</dd></>)}
                    </dl>
                    {quien && (
                        <p className="flex items-center gap-2 text-caption text-content-3">
                            <AvatarConEstado emp={quien} px={20} marco="" />
                            <span>Corregido por <strong className="text-content-2">{shortEmployeeName(quien)}</strong> el {fechaNumerica(f.corregido_at)}</span>
                        </p>
                    )}
                </div>
            </LiquidModal.Body>
            <LiquidModal.Footer className={puedeVolver ? '' : 'md:justify-end'}>
                {puedeVolver && <Button variant="ghost" disabled={guardando} onClick={() => guardar(null, null)}>Usar el calculado</Button>}
                <Button loading={guardando} disabled={a == null || b == null || mal || guardando} onClick={() => guardar(a, b)}>Guardar</Button>
            </LiquidModal.Footer>
        </LiquidModal>
    );
}
