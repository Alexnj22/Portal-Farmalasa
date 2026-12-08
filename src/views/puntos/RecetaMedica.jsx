import React, { useState, useEffect, useMemo } from 'react';
import { Search, Stethoscope, Paperclip, CheckCircle2, FileText, Coins, Receipt, Store } from 'lucide-react';
import Button from '../../components/common/Button';
import Badge from '../../components/common/Badge';
import Notice from '../../components/common/Notice';
import PortalInput from '../../components/common/PortalInput';
import LiquidSelect from '../../components/common/LiquidSelect';
import FileField from '../../components/common/FileField';
import StatCard from '../../components/common/StatCard';
import CarrilCards from '../../components/common/CarrilCards';
import SegmentedControl from '../../components/common/SegmentedControl';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { hora12, fechaHora12 } from '@nucleo/utils/hora';
import { hoySV, mesSV } from '@nucleo/utils/fecha';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { openStoredFile } from '@nucleo/utils/storageFiles';
import {
    fetchRecetarios, buscarVentaParaReceta, fetchRecetasMedicas,
    asignarRecetaMedica, subirFotoDeDesprendible,
} from '@nucleo/data/puntos';

/**
 * Doble punto por receta médica (2026-12-08).
 *
 * Un médico entrega recetarios con un desprendible. El cliente llega con la
 * receta, compra, y la caja le quita el desprendible y le anota el número del
 * ticket. Aquí se busca esa venta, se elige el médico y se sube la foto del
 * desprendible: el cliente recibe tantos puntos extra como le dio la compra.
 *
 * Decisiones del usuario: los recetarios no tienen folio (el control es la
 * foto y que cada venta lo recibe una sola vez), lo asigna cualquiera que
 * atienda, y se hace en el momento — sólo ventas de hoy. La base vuelve a
 * comprobar todo en `puntos_receta_asignar`; si la venta se anula, el extra se
 * quita solo.
 *
 * La foto se puede tomar con el teléfono desde el QR del adjunto: la caja no
 * suele tener cámara.
 */
const pts = (n) => formatQty(Number(n) || 0);
// El ticket dice «97637», no «0000097637_COF».
const numeroDeTicket = (correlativo) =>
    String(correlativo ?? '').split('_')[0].replace(/^0+/, '') || String(correlativo ?? '');

export default function RecetaMedica({ miSala }) {
    const showToast = useToastStore((s) => s.showToast);
    const [medicos, setMedicos] = useState(null);
    const [numero, setNumero] = useState('');
    const [buscando, setBuscando] = useState(false);
    const [ventas, setVentas] = useState(null);
    const [elegida, setElegida] = useState(null);
    const [medico, setMedico] = useState('');
    const [foto, setFoto] = useState(null);
    const [guardando, setGuardando] = useState(false);

    const [periodo, setPeriodo] = useState('hoy');
    const [lista, setLista] = useState([]);
    const [cargandoLista, setCargandoLista] = useState(true);

    useEffect(() => {
        fetchRecetarios()
            .then((m) => {
                setMedicos(m);
                if (m.length === 1) setMedico(String(m[0].id));
            })
            .catch((e) => { setMedicos([]); showToast('No se pudo cargar', mensajeAmigable(e), 'error'); });
    }, [showToast]);

    // `version` sube para recargar después de asignar. «Cargando» se prende
    // desde el evento (cambiar el periodo, asignar), nunca dentro del efecto.
    const [version, setVersion] = useState(0);
    useEffect(() => {
        let vivo = true;
        const hasta = hoySV();
        const desde = periodo === 'hoy' ? hasta : `${mesSV()}-01`;
        fetchRecetasMedicas(desde, hasta)
            .then((r) => { if (vivo) setLista(Array.isArray(r) ? r : []); })
            .catch((e) => { if (vivo) showToast('No se pudo cargar', mensajeAmigable(e), 'error'); })
            .finally(() => { if (vivo) setCargandoLista(false); });
        return () => { vivo = false; };
    }, [periodo, version, showToast]);
    const cargarLista = () => { setCargandoLista(true); setVersion((v) => v + 1); };
    const cambiarPeriodo = (p) => { setCargandoLista(true); setPeriodo(p); };

    const buscar = async () => {
        if (!numero.trim()) return;
        setBuscando(true); setElegida(null); setFoto(null);
        try {
            const r = await buscarVentaParaReceta(numero.trim());
            const filas = Array.isArray(r) ? r : [];
            setVentas(filas);
            // Una sola venta que se puede: queda elegida.
            const posibles = filas.filter((v) => !v.no_se_puede);
            if (filas.length === 1 && posibles.length === 1) setElegida(posibles[0]);
        } catch (e) {
            showToast('No se pudo buscar', mensajeAmigable(e), 'error');
        } finally {
            setBuscando(false);
        }
    };

    const asignar = async () => {
        if (!elegida || !medico || !foto) return;
        setGuardando(true);
        try {
            const fotoUrl = await subirFotoDeDesprendible(foto, elegida.branch_id ?? miSala);
            const r = await asignarRecetaMedica(
                { invoiceId: elegida.invoice_id, recetarioId: Number(medico), fotoUrl },
                { ticket: elegida.correlativo, cliente: elegida.cliente },
            );
            showToast('Doble punto asignado',
                `${elegida.cliente} recibió ${pts(r?.puntos)} puntos más. Ahora tiene ${pts(r?.saldo)}.`, 'success');
            setNumero(''); setVentas(null); setElegida(null); setFoto(null);
            cargarLista();
        } catch (e) {
            showToast('No se pudo asignar', mensajeAmigable(e), 'error');
        } finally {
            setGuardando(false);
        }
    };

    const opcionesMedico = useMemo(
        () => (medicos ?? []).map((m) => ({ value: String(m.id), label: m.nombre })),
        [medicos],
    );

    const vigentes = lista.filter((r) => !r.revertida_el);
    const porMedico = useMemo(() => {
        const m = new Map();
        for (const r of vigentes) {
            const x = m.get(r.medico) ?? { medico: r.medico, recetas: 0, puntos: 0, vendido: 0 };
            x.recetas += 1; x.puntos += Number(r.puntos) || 0; x.vendido += Number(r.total) || 0;
            m.set(r.medico, x);
        }
        return [...m.values()].sort((a, b) => b.recetas - a.recetas);
    }, [vigentes]);

    const sinMedicos = medicos !== null && medicos.length === 0;

    return (
        <div className="flex flex-col gap-6 min-w-0">
            <section data-surface="card" className="p-4 flex flex-col gap-4 min-w-0">
                <TituloDeSeccion nivel="seccion" className="flex items-center gap-2">
                    <Stethoscope size={14} /> Dar doble punto por receta
                </TituloDeSeccion>
                <p className="text-body-sm text-content-2">
                    Quita el desprendible de la receta y anótale el número del ticket. Busca aquí la venta de hoy,
                    elige el médico y sube la foto del desprendible. El cliente recibe los mismos puntos de su compra otra vez.
                </p>

                {sinMedicos && (
                    <Notice variant="warning">
                        Aún no hay médicos registrados para el doble punto. Pídele a Soporte que lo agregue.
                    </Notice>
                )}

                <form className="flex flex-wrap items-end gap-2"
                    onSubmit={(e) => { e.preventDefault(); buscar(); }}>
                    <div className="w-full sm:w-64">
                        <PortalInput label="Número de ticket" name="receta-ticket" value={numero}
                            inputMode="numeric" placeholder="Ej.: 97637"
                            onChange={(e) => setNumero(e.target.value.slice(0, 30))} />
                    </div>
                    <Button type="submit" variant="secondary" icon={Search}
                        loading={buscando} disabled={!numero.trim() || buscando}>
                        Buscar
                    </Button>
                </form>

                {ventas && ventas.length === 0 && (
                    <Notice variant="info">
                        No hay una venta de hoy con ese número. Revisa el número o espera un minuto si acabas de cobrarla.
                    </Notice>
                )}

                {ventas && ventas.length > 0 && (
                    <div className="flex flex-col gap-2">
                        {ventas.map((v) => {
                            const esta = elegida?.invoice_id === v.invoice_id;
                            return (
                                <div key={v.invoice_id}
                                    className={`flex flex-col gap-1 rounded-lg border p-3 ${esta ? 'border-brand' : 'border-border-card'}`}>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="text-label font-bold text-content tabular-nums">
                                            Ticket {numeroDeTicket(v.correlativo)}
                                        </span>
                                        <Badge variant="neutral" tone="soft" uppercase={false} icon={Store}>{v.sucursal ?? '—'}</Badge>
                                        <span className="text-body-sm text-content-2">{hora12(v.hora)} · {formatMoney(v.total)}</span>
                                    </div>
                                    <p className="text-body-sm text-content">
                                        {v.cliente ?? 'Sin cliente'}
                                        {v.puntos_venta != null && ` · ganó ${pts(v.puntos_venta)} puntos`}
                                    </p>
                                    {v.no_se_puede ? (
                                        <p className="text-caption text-warning-text">{v.no_se_puede}</p>
                                    ) : !esta && (
                                        <div>
                                            <Button variant="ghost" size="sm" onClick={() => { setElegida(v); setFoto(null); }}>
                                                Elegir esta venta
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                )}

                {elegida && (
                    <div className="flex flex-col gap-3 border-t border-border-card pt-4">
                        <div className="w-full sm:w-80">
                            <LiquidSelect value={medico} onChange={setMedico} options={opcionesMedico}
                                placeholder="¿De qué médico es la receta?" disabled={sinMedicos} />
                        </div>
                        <FileField label="Foto del desprendible" accept="image/*" file={foto}
                            tipoDeDocumento="receta" maxSizeMB={10}
                            hint="Con el número del ticket escrito"
                            onChange={(f) => setFoto(f)} />
                        <div>
                            <Button variant="primary" icon={CheckCircle2} onClick={asignar}
                                loading={guardando} disabled={!medico || !foto || guardando}>
                                Dar {pts(elegida.puntos_venta)} puntos más
                            </Button>
                        </div>
                    </div>
                )}
            </section>

            <section className="flex flex-col gap-3 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <TituloDeSeccion nivel="seccion" className="flex items-center gap-2">
                        <FileText size={14} /> Recetas con doble punto
                    </TituloDeSeccion>
                    <SegmentedControl size="sm" value={periodo} onChange={cambiarPeriodo} label="Ver"
                        options={[{ value: 'hoy', label: 'Hoy' }, { value: 'mes', label: 'Este mes' }]} />
                </div>

                <CarrilCards ariaLabel="Resumen de recetas con doble punto">
                    <StatCard icon={Receipt} iconBg="bg-brand/10" iconCls="text-brand-text"
                        label="Recetas" value={pts(vigentes.length)} sub={periodo === 'hoy' ? 'Hoy' : 'Este mes'}
                        loading={cargandoLista} />
                    <StatCard icon={Coins} iconBg="bg-success/10" iconCls="text-success-text"
                        label="Puntos dados" value={pts(vigentes.reduce((s, r) => s + (Number(r.puntos) || 0), 0))}
                        sub="Por receta médica" loading={cargandoLista} />
                    <StatCard icon={Store} iconBg="bg-brand/10" iconCls="text-brand-text"
                        label="Vendido" value={formatMoney(vigentes.reduce((s, r) => s + (Number(r.total) || 0), 0))}
                        sub="En esas compras" loading={cargandoLista} />
                </CarrilCards>

                {porMedico.length > 1 && (
                    <div className="flex flex-wrap gap-2">
                        {porMedico.map((m) => (
                            <Badge key={m.medico} variant="neutral" tone="soft" uppercase={false}>
                                {m.medico}: {pts(m.recetas)} recetas · {formatMoney(m.vendido)}
                            </Badge>
                        ))}
                    </div>
                )}

                <DataTable
                    columns={[
                        { key: 'cuando',   label: 'Cuándo' },
                        { key: 'ticket',   label: 'Ticket' },
                        { key: 'sucursal', label: 'Sucursal' },
                        { key: 'cliente',  label: 'Cliente' },
                        { key: 'medico',   label: 'Médico' },
                        { key: 'puntos',   label: 'Puntos' },
                        { key: 'quien',    label: 'Lo asignó' },
                        { key: 'foto',     label: 'Foto' },
                    ]}
                    loading={cargandoLista}
                    minWidth="960px"
                    // La fila abre la foto del desprendible: es el destino real.
                    movil={{ identidad: 'cliente', ancla: 'puntos', usarAccionDeFila: true }}
                    empty={{ icon: FileText, message: periodo === 'hoy' ? 'Hoy no se ha asignado ninguna' : 'Este mes no se ha asignado ninguna' }}
                >
                    {lista.map((r, i) => (
                        <DataRow key={r.id} index={i} onClick={() => openStoredFile(r.foto_url)}>
                            <DataCell>{fechaHora12(r.created_at)}</DataCell>
                            <DataCell><span className="tabular-nums">{numeroDeTicket(r.correlativo)}</span></DataCell>
                            <DataCell>{r.sucursal ?? '—'}</DataCell>
                            <DataCell>{r.cliente ?? '—'}</DataCell>
                            <DataCell>{r.medico}</DataCell>
                            <DataCell>
                                {r.revertida_el
                                    ? <Badge variant="danger" tone="soft" uppercase={false}>Venta anulada</Badge>
                                    : <span className="tabular-nums">+{pts(r.puntos)}</span>}
                            </DataCell>
                            <DataCell>
                                {r.asignado_por ? (
                                    <span className="flex items-center gap-1.5 min-w-0">
                                        <AvatarConEstado emp={{ id: r.creado_por, name: r.asignado_por }} px={20} marco="" />
                                        <span className="truncate">{shortEmployeeName({ name: r.asignado_por })}</span>
                                    </span>
                                ) : '—'}
                            </DataCell>
                            <DataCell>
                                <Button variant="ghost" size="sm" icon={Paperclip}
                                    onClick={(e) => { e.stopPropagation(); openStoredFile(r.foto_url); }}>
                                    Ver
                                </Button>
                            </DataCell>
                        </DataRow>
                    ))}
                </DataTable>
            </section>
        </div>
    );
}
