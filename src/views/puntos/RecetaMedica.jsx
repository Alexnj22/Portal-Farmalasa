import React, { useState, useEffect, useMemo } from 'react';
import { Stethoscope, Paperclip, CheckCircle2, FileText, Coins, Receipt, Store, RotateCw, ShoppingBag } from 'lucide-react';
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
import { tokenMatch } from '@nucleo/utils/searchUtils';
import {
    fetchRecetarios, fetchVentasParaReceta, fetchRecetasMedicas,
    asignarRecetaMedica, subirFotoDeDesprendible,
} from '@nucleo/data/puntos';

/**
 * Doble punto por receta médica (2026-12-08).
 *
 * Un médico entrega recetarios con un desprendible. El cliente llega con la
 * receta y compra; aquí la caja elige esa venta de la lista de las ventas de
 * hoy de su sucursal y sube la foto de la receta con el desprendible: el
 * cliente recibe tantos puntos extra como le dio la compra (pedido del
 * usuario, 2026-12-08: lista en vez de escribir el número del ticket).
 *
 * El recetario vale en su sucursal (`branch_id`; por ahora La Popular). En
 * otra sucursal se dice dónde vale; administración (`puntos_ajustar`) puede
 * mirar la sucursal del recetario.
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

export default function RecetaMedica({ miSala, puedeVerOtras = false }) {
    const showToast = useToastStore((s) => s.showToast);
    const [medicos, setMedicos] = useState(null);
    const [salaElegida, setSalaElegida] = useState(null);
    const [ventas, setVentas] = useState(null);
    const [filtro, setFiltro] = useState('');
    const [elegida, setElegida] = useState(null);
    const [medico, setMedico] = useState('');
    const [foto, setFoto] = useState(null);
    const [guardando, setGuardando] = useState(false);
    const [versionVentas, setVersionVentas] = useState(0);

    const [periodo, setPeriodo] = useState('hoy');
    const [lista, setLista] = useState([]);
    const [cargandoLista, setCargandoLista] = useState(true);

    useEffect(() => {
        fetchRecetarios()
            .then(setMedicos)
            .catch((e) => { setMedicos([]); showToast('No se pudo cargar', mensajeAmigable(e), 'error'); });
    }, [showToast]);

    // Las sucursales donde vale algún recetario. `null` en branch_id = todas.
    const salasDelRecetario = useMemo(() => {
        const m = new Map();
        for (const r of medicos ?? []) if (r.branch_id != null) m.set(r.branch_id, r.sucursal ?? 'su sucursal');
        return [...m.entries()].map(([id, nombre]) => ({ value: String(id), label: nombre }));
    }, [medicos]);
    const valeEnTodas = (medicos ?? []).some((r) => r.branch_id == null);
    const valeEnMiSala = miSala != null && (valeEnTodas || salasDelRecetario.some((o) => Number(o.value) === Number(miSala)));
    const sala = valeEnMiSala ? Number(miSala)
        : puedeVerOtras ? Number(salaElegida ?? salasDelRecetario[0]?.value ?? NaN) || null
        : null;
    const medicosDeSala = useMemo(
        () => (medicos ?? []).filter((r) => r.branch_id == null || Number(r.branch_id) === Number(sala)),
        [medicos, sala],
    );
    const medicoElegido = medico || (medicosDeSala.length === 1 ? String(medicosDeSala[0].id) : '');

    useEffect(() => {
        if (!sala) return undefined;
        let vivo = true;
        fetchVentasParaReceta(sala)
            .then((r) => { if (vivo) setVentas(Array.isArray(r) ? r : []); })
            .catch((e) => { if (vivo) { setVentas([]); showToast('No se pudo cargar', mensajeAmigable(e), 'error'); } });
        return () => { vivo = false; };
    }, [sala, versionVentas, showToast]);
    const recargarVentas = () => { setVentas(null); setVersionVentas((v) => v + 1); };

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

    const ventasVisibles = useMemo(() => {
        const q = filtro.trim();
        return (ventas ?? []).filter((v) => !q || tokenMatch(q, v.cliente, numeroDeTicket(v.correlativo)));
    }, [ventas, filtro]);

    const asignar = async () => {
        if (!elegida || !medicoElegido || !foto) return;
        setGuardando(true);
        try {
            const fotoUrl = await subirFotoDeDesprendible(foto, elegida.branch_id ?? sala);
            const r = await asignarRecetaMedica(
                { invoiceId: elegida.invoice_id, recetarioId: Number(medicoElegido), fotoUrl },
                { ticket: elegida.correlativo, cliente: elegida.cliente },
            );
            showToast('Doble punto asignado',
                `${elegida.cliente} recibió ${pts(r?.puntos)} puntos más. Ahora tiene ${pts(r?.saldo)}.`, 'success');
            setElegida(null); setFoto(null);
            recargarVentas();
            cargarLista();
        } catch (e) {
            showToast('No se pudo asignar', mensajeAmigable(e), 'error');
        } finally {
            setGuardando(false);
        }
    };

    const opcionesMedico = medicosDeSala.map((m) => ({ value: String(m.id), label: m.nombre }));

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
    const dondeVale = salasDelRecetario.map((o) => o.label).join(' y ');

    return (
        <div className="flex flex-col gap-6 min-w-0">
            <section data-surface="card" className="p-4 flex flex-col gap-4 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <TituloDeSeccion nivel="seccion" className="flex items-center gap-2">
                        <Stethoscope size={14} /> Dar doble punto por receta
                    </TituloDeSeccion>
                    {sala && (
                        <Button variant="ghost" size="sm" icon={RotateCw} onClick={recargarVentas}>Actualizar</Button>
                    )}
                </div>
                <p className="text-body-sm text-content-2">
                    Elige la venta, toma la foto de la receta con su desprendible y confírmalo.
                    El cliente recibe los mismos puntos de su compra otra vez.
                </p>

                {sinMedicos && (
                    <Notice variant="warning">
                        Aún no hay médicos registrados para el doble punto. Pídele a Soporte que lo agregue.
                    </Notice>
                )}
                {!sinMedicos && medicos !== null && !sala && (
                    <Notice variant="info">
                        Por ahora el doble punto por receta solo está en {dondeVale || 'otra sucursal'}.
                    </Notice>
                )}

                {sala && !valeEnMiSala && salasDelRecetario.length > 1 && (
                    <div className="w-full sm:w-64">
                        <LiquidSelect value={String(sala)} onChange={(v) => { setSalaElegida(v); setElegida(null); setVentas(null); }}
                            options={salasDelRecetario} placeholder="¿Qué sucursal?" />
                    </div>
                )}

                {elegida && (
                    <div className="flex flex-col gap-3 rounded-lg border border-brand p-3">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="text-label font-bold text-content tabular-nums">Ticket {numeroDeTicket(elegida.correlativo)}</span>
                            <span className="text-body-sm text-content-2">
                                {hora12(elegida.hora)} · {formatMoney(elegida.total)} · {elegida.cliente}
                            </span>
                            <Button variant="ghost" size="sm" onClick={() => { setElegida(null); setFoto(null); }}>
                                Cambiar venta
                            </Button>
                        </div>
                        {medicosDeSala.length > 1 && (
                            <div className="w-full sm:w-80">
                                <LiquidSelect value={medicoElegido} onChange={setMedico} options={opcionesMedico}
                                    placeholder="¿De qué médico es la receta?" />
                            </div>
                        )}
                        {medicosDeSala.length === 1 && (
                            <p className="text-body-sm text-content-2">Receta de {medicosDeSala[0].nombre}</p>
                        )}
                        <FileField label="Foto de la receta con el desprendible" accept="image/*" file={foto}
                            tipoDeDocumento="receta" maxSizeMB={10}
                            onChange={(f) => setFoto(f)} />
                        <div>
                            <Button variant="primary" icon={CheckCircle2} onClick={asignar}
                                loading={guardando} disabled={!medicoElegido || !foto || guardando}>
                                Dar {pts(elegida.puntos_venta)} puntos más
                            </Button>
                        </div>
                    </div>
                )}

                {sala && !elegida && (
                    <>
                        <div className="w-full sm:w-80">
                            <PortalInput label="Buscar venta" name="receta-filtro" value={filtro}
                                placeholder="Cliente o número de ticket"
                                onChange={(e) => setFiltro(e.target.value.slice(0, 60))} />
                        </div>
                        <DataTable
                            columns={[
                                { key: 'hora',    label: 'Hora' },
                                { key: 'ticket',  label: 'Ticket' },
                                { key: 'cliente', label: 'Cliente' },
                                { key: 'total',   label: 'Total' },
                                { key: 'puntos',  label: 'Puntos' },
                            ]}
                            loading={ventas === null}
                            minWidth="640px"
                            // Tocar la venta la elige: es el destino real de la fila.
                            movil={{ identidad: 'cliente', ancla: 'puntos', usarAccionDeFila: true }}
                            empty={{ icon: ShoppingBag, message: filtro.trim() ? 'Sin coincidencias' : 'Hoy todavía no hay ventas en esta sucursal' }}
                        >
                            {ventasVisibles.map((v, i) => (
                                <DataRow key={v.invoice_id} index={i}
                                    onClick={v.no_se_puede ? undefined : () => { setElegida(v); setFoto(null); }}>
                                    <DataCell>{hora12(v.hora)}</DataCell>
                                    <DataCell><span className="tabular-nums">{numeroDeTicket(v.correlativo)}</span></DataCell>
                                    <DataCell>{v.cliente ?? '—'}</DataCell>
                                    <DataCell><span className="tabular-nums">{formatMoney(v.total)}</span></DataCell>
                                    <DataCell>
                                        {v.no_se_puede
                                            ? <Badge variant={v.ya_asignada ? 'success' : 'neutral'} tone="soft" uppercase={false}>{v.no_se_puede}</Badge>
                                            : <span className="tabular-nums">{pts(v.puntos_venta)}</span>}
                                    </DataCell>
                                </DataRow>
                            ))}
                        </DataTable>
                    </>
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
