/* Pagos en línea — los cobros con tarjeta de la app y de los enlaces de pago,
 * y anularlos (2026-11-30, pedido del usuario: «que esté en el portal, para
 * admin, donde se enlisten las transacciones»).
 *
 * La regla de qué se puede anular NO vive acá: cada fila trae `bloqueo` desde
 * la base (`pago_en_linea_bloqueo`). La pantalla sólo la muestra. */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CreditCard, Undo2 } from 'lucide-react';
import GlassViewLayout from '../components/GlassViewLayout';
import ViewTabBar from '../components/common/ViewTabBar';
import { DataTable, DataRow, DataCell } from '../components/common/DataTable';
import Badge from '../components/common/Badge';
import Button from '../components/common/Button';
import PromptModal from '../components/common/PromptModal';
import AvatarConEstado from '../components/common/AvatarConEstado';
import { useAuth } from '@nucleo/context/AuthContext';
import { useToastStore } from '@nucleo/store/toastStore';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { fetchPagosEnLinea, anularPagoEnLinea, TIPO_DE_PAGO } from '@nucleo/data/pagosEnLinea';
import { usePestanaEnUrl } from '../plataforma/usePestanaEnUrl';
import { hoySV, sumarDias } from '@nucleo/utils/fecha';
import { fechaHora12 } from '@nucleo/utils/hora';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';

const PERIODOS = [
    { key: 'hoy', label: 'Hoy', dias: 0 },
    { key: '7', label: '7 días', dias: 6 },
    { key: '30', label: '30 días', dias: 29 },
    { key: '90', label: '90 días', dias: 89 },
];

const VACIO = [];

const PagosEnLineaView = () => {
    const { hasPermission } = useAuth();
    const puedeAnular = hasPermission('pagos_en_linea', 'can_edit');
    const showToast = useToastStore((s) => s.showToast);

    const [periodo, setPeriodo] = usePestanaEnUrl(PERIODOS, '30');
    const [filas, setFilas] = useState(VACIO);
    const [cargando, setCargando] = useState(true);
    const [error, setError] = useState(null);
    const [anulando, setAnulando] = useState(null);
    const [procesando, setProcesando] = useState(false);

    const cargar = useCallback(async () => {
        const dias = PERIODOS.find((p) => p.key === periodo)?.dias ?? 29;
        const hasta = hoySV();
        setCargando(true);
        const { data, error: e } = await fetchPagosEnLinea({ desde: sumarDias(hasta, -dias), hasta });
        // Un rechazo no es una lista vacía (CHECKLIST-VISTA-NUEVA §2-bis).
        setError(e ? (e.code === '42501' ? 'Tu cargo no tiene permiso para ver los pagos en línea.' : 'No se pudo cargar la lista. Intenta de nuevo.') : null);
        setFilas(data);
        setCargando(false);
    }, [periodo]);

    useEffect(() => { cargar(); }, [cargar]); // eslint-disable-line react-hooks/set-state-in-effect -- carga al cambiar el periodo

    const totales = useMemo(() => {
        const pagados = filas.filter((f) => f.estado === 'aprobado');
        const devueltos = filas.filter((f) => f.estado === 'devuelto');
        const suma = (xs) => xs.reduce((s, f) => s + Number(f.monto || 0), 0);
        return { pagados: pagados.length, cobrado: suma(pagados), devueltos: devueltos.length, devuelto: suma(devueltos) };
    }, [filas]);

    const confirmarAnulacion = async (motivo) => {
        const fila = anulando;
        if (!fila) return;
        setProcesando(true);
        const r = await anularPagoEnLinea(fila.id, motivo);
        setProcesando(false);
        if (!r.ok) {
            showToast('No se anuló', r.error, 'error');
            return;
        }
        useStaff.getState().appendAuditLog('PAGO_EN_LINEA_ANULADO', String(fila.id), {
            codigo: fila.codigo, cliente: fila.cliente, monto: Number(fila.monto), orden: fila.orden, motivo,
        });
        setAnulando(null);
        showToast(r.aviso ? 'Devuelto, con un aviso' : 'Pago anulado',
            r.aviso || `Se devolvieron ${formatMoney(r.monto ?? fila.monto)} a la tarjeta del cliente.`, r.aviso ? 'warning' : 'success');
        cargar();
    };

    const filtersContent = (
        <ViewTabBar tabs={PERIODOS} activeTab={periodo} onTabChange={setPeriodo} showSearch={false} />
    );

    return (
        <GlassViewLayout icon={CreditCard} title="Pagos en línea" filtersContent={filtersContent}>
            <div className="p-4 md:p-6 flex flex-col gap-4">
                <div className="grid grid-cols-2 gap-3 md:max-w-xl">
                    <div data-surface="card" className="px-4 py-3">
                        <div className="text-caption text-content-3 font-bold">Cobrado</div>
                        <div className="text-title font-black text-content">{formatMoney(totales.cobrado)}</div>
                        <div className="text-caption text-content-3">{totales.pagados} {totales.pagados === 1 ? 'pago' : 'pagos'}</div>
                    </div>
                    <div data-surface="card" className="px-4 py-3">
                        <div className="text-caption text-content-3 font-bold">Devuelto</div>
                        <div className="text-title font-black text-content">{formatMoney(totales.devuelto)}</div>
                        <div className="text-caption text-content-3">{totales.devueltos} {totales.devueltos === 1 ? 'pago' : 'pagos'}</div>
                    </div>
                </div>

                {error ? (
                    <div data-surface="card" data-tono="danger" className="px-4 py-3 text-body-sm text-danger-text font-bold">{error}</div>
                ) : (
                    <DataTable
                        columns={[
                            { key: 'cliente', label: 'Cliente' },
                            { key: 'fecha', label: 'Fecha', hideBelow: 'md' },
                            { key: 'tipo', label: 'Qué pagó' },
                            { key: 'sucursal', label: 'Sucursal', hideBelow: 'lg' },
                            { key: 'monto', label: 'Monto', align: 'right' },
                            { key: 'acciones', label: '' },
                        ]}
                        movil={{ acciones: true }}
                        loading={cargando}
                        empty={{ icon: CreditCard, message: 'Sin pagos en línea en estos días' }}
                    >
                        {filas.map((f, i) => (
                            <DataRow key={f.id} index={i}>
                                <DataCell>
                                    <div className="text-body-sm font-black text-content">{f.cliente || 'Cliente'}</div>
                                    <div className="text-caption text-content-3 mt-0.5">
                                        {f.codigo ? `${f.codigo} · ` : ''}Orden {f.orden}{f.codigo_autorizacion ? ` · Aut. ${f.codigo_autorizacion}` : ''}
                                    </div>
                                </DataCell>
                                <DataCell hideBelow="md">
                                    <span className="text-body-sm text-content-2">{fechaHora12(f.pagado_at)}</span>
                                </DataCell>
                                <DataCell>
                                    <div className="text-body-sm text-content">{TIPO_DE_PAGO[f.tipo] || f.tipo}</div>
                                    {f.tipo === 'creditos' && Number(f.creditos) > 0 && (
                                        <div className="text-caption text-content-3">{f.creditos} {Number(f.creditos) === 1 ? 'crédito' : 'créditos'}</div>
                                    )}
                                </DataCell>
                                <DataCell hideBelow="lg">
                                    <span className="text-body-sm text-content-2">{f.sucursal || '—'}</span>
                                </DataCell>
                                <DataCell align="right">
                                    <div className="text-body-sm font-black text-content">{formatMoney(f.monto)}</div>
                                    {f.estado === 'devuelto' && <Badge variant="danger" size="sm">Devuelto</Badge>}
                                </DataCell>
                                <DataCell>
                                    {f.estado === 'devuelto' ? (
                                        <div className="flex items-center gap-1.5 text-caption text-content-3 max-w-[220px]">
                                            {f.devuelto_por_id && <AvatarConEstado emp={{ id: f.devuelto_por_id, name: f.devuelto_por }} px={20} marco="" />}
                                            <span>
                                                {f.devuelto_por_id ? shortEmployeeName({ id: f.devuelto_por_id, name: f.devuelto_por }) : 'Devuelto'}
                                                {f.devuelto_at ? ` · ${fechaHora12(f.devuelto_at)}` : ''}
                                                {f.devuelto_motivo ? <span className="block">{f.devuelto_motivo}</span> : null}
                                            </span>
                                        </div>
                                    ) : puedeAnular && !f.bloqueo ? (
                                        <Button variant="destructive" size="sm" icon={Undo2} onClick={() => setAnulando(f)}>Anular</Button>
                                    ) : f.bloqueo ? (
                                        <span className="text-caption text-content-3 block max-w-[220px] leading-snug">{f.bloqueo}</span>
                                    ) : null}
                                </DataCell>
                            </DataRow>
                        ))}
                    </DataTable>
                )}
            </div>

            <PromptModal
                isOpen={Boolean(anulando)}
                onClose={() => !procesando && setAnulando(null)}
                onConfirm={confirmarAnulacion}
                title={anulando ? `Anular ${formatMoney(anulando.monto)}` : 'Anular pago'}
                message={anulando
                    ? `Se le devuelve el pago completo a la tarjeta de ${anulando.cliente || 'el cliente'} y se cancela ${anulando.codigo || 'la reserva'}. No se puede deshacer.`
                    : ''}
                placeholder="Por qué se anula"
                confirmText="Anular y devolver"
                isProcessing={procesando}
                required
            />
        </GlassViewLayout>
    );
};

export default PagosEnLineaView;
