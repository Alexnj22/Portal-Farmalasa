import React, { useState, useEffect, useMemo } from 'react';
import { Stethoscope, Paperclip, CheckCircle2, FileText, Coins, Receipt, Store, RotateCw, ShoppingBag } from 'lucide-react';
import LiquidModal from '../../components/common/LiquidModal';
import PieDeModal from '../../components/common/PieDeModal';
import IconoEnCaja from '../../components/common/IconoEnCaja';
import Button from '../../components/common/Button';
import Badge from '../../components/common/Badge';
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
 * La venta se elige en un modal (pedido del usuario, 2026-12-08): la pantalla
 * queda con el botón y el registro, y el modal lleva la lista y la foto.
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
    const [abierto, setAbierto] = useState(false);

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
    const nombreSala = salasDelRecetario.find((o) => Number(o.value) === Number(sala))?.label ?? null;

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
            <section data-surface="card" className="p-4 flex flex-wrap items-center justify-between gap-4 min-w-0">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                    <IconoEnCaja tamano="md" tono="brand"><Stethoscope size={20} /></IconoEnCaja>
                    <div className="min-w-0">
                        <p className="text-label font-bold text-content">Doble punto por receta médica</p>
                        <p className="text-body-sm text-content-2">
                            {sinMedicos ? 'Aún no hay médicos registrados. Pídele a Soporte que lo agregue.'
                                : medicos !== null && !sala ? `Por ahora solo está en ${dondeVale || 'otra sucursal'}.`
                                : 'Elige la venta y toma la foto de la receta con su desprendible. El cliente recibe los mismos puntos otra vez.'}
                        </p>
                    </div>
                </div>
                <Button variant="primary" icon={Stethoscope} onClick={() => setAbierto(true)}
                    disabled={!sala || medicosDeSala.length === 0}>
                    Dar doble punto
                </Button>
            </section>

            <LiquidModal open={abierto} onClose={() => setAbierto(false)} maxWidth="max-w-2xl"
                ariaLabel="Dar doble punto por receta">
                {abierto && sala && (
                    <DarDoblePunto key={sala} sala={sala} nombreSala={nombreSala}
                        salas={!valeEnMiSala && salasDelRecetario.length > 1 ? salasDelRecetario : null}
                        onCambiarSala={setSalaElegida}
                        medicos={medicosDeSala}
                        onClose={() => setAbierto(false)}
                        onAsignada={() => { setAbierto(false); cargarLista(); }} />
                )}
            </LiquidModal>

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

/**
 * El modal: primero la lista de las ventas de hoy de la sucursal, después la
 * venta elegida con el médico y la foto.
 */
function DarDoblePunto({ sala, nombreSala, salas, onCambiarSala, medicos, onClose, onAsignada }) {
    const showToast = useToastStore((s) => s.showToast);
    const [ventas, setVentas] = useState(null);
    const [version, setVersion] = useState(0);
    const [filtro, setFiltro] = useState('');
    const [elegida, setElegida] = useState(null);
    const [medico, setMedico] = useState('');
    const [foto, setFoto] = useState(null);
    const [guardando, setGuardando] = useState(false);

    useEffect(() => {
        let vivo = true;
        fetchVentasParaReceta(sala)
            .then((r) => { if (vivo) setVentas(Array.isArray(r) ? r : []); })
            .catch((e) => { if (vivo) { setVentas([]); showToast('No se pudo cargar', mensajeAmigable(e), 'error'); } });
        return () => { vivo = false; };
    }, [sala, version, showToast]);
    const recargar = () => { setVentas(null); setVersion((v) => v + 1); };

    const ventasVisibles = useMemo(() => {
        const q = filtro.trim();
        return (ventas ?? []).filter((v) => !q || tokenMatch(q, v.cliente, numeroDeTicket(v.correlativo)));
    }, [ventas, filtro]);
    const disponibles = (ventas ?? []).filter((v) => !v.no_se_puede).length;

    const medicoElegido = medico || (medicos.length === 1 ? String(medicos[0].id) : '');
    const elegir = (v) => { setElegida(v); setFoto(null); };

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
            onAsignada();
        } catch (e) {
            showToast('No se pudo asignar', mensajeAmigable(e), 'error');
            setGuardando(false);
        }
    };

    if (elegida) {
        return (
            <>
                <LiquidModal.Header icono={Stethoscope} tono="brand"
                    titulo={`Ticket ${numeroDeTicket(elegida.correlativo)}`}
                    subtitulo={elegida.cliente}
                    onVolver={guardando ? undefined : () => { setElegida(null); setFoto(null); }}
                    onClose={onClose} />
                <LiquidModal.Body>
                    <div className="flex flex-col gap-5">
                        <dl className="grid grid-cols-3 gap-3">
                            {[
                                ['Hora', hora12(elegida.hora)],
                                ['Total', formatMoney(elegida.total)],
                                ['Puntos de la compra', pts(elegida.puntos_venta)],
                            ].map(([rotulo, valor]) => (
                                <div key={rotulo} className="rounded-lg p-3 min-w-0 bg-surface-card-hover">
                                    <dt className="text-caption text-content-3">{rotulo}</dt>
                                    <dd className="text-label font-bold text-content tabular-nums truncate">{valor}</dd>
                                </div>
                            ))}
                        </dl>
                        {medicos.length > 1 ? (
                            <LiquidSelect label="Médico" value={medicoElegido} onChange={setMedico}
                                options={medicos.map((m) => ({ value: String(m.id), label: m.nombre }))}
                                placeholder="¿De qué médico es la receta?" />
                        ) : (
                            <p className="text-body-sm text-content-2">
                                Receta de <span className="font-semibold text-content">{medicos[0]?.nombre}</span>
                            </p>
                        )}
                        <FileField label="Foto de la receta con el desprendible" accept="image/*" file={foto}
                            tipoDeDocumento="receta" maxSizeMB={10}
                            onChange={(f) => setFoto(f)} />
                    </div>
                </LiquidModal.Body>
                <PieDeModal izquierda={
                    <p className="text-caption text-content-3 min-w-0">
                        {!foto ? 'Falta la foto de la receta.' : `${elegida.cliente} recibe ${pts(elegida.puntos_venta)} puntos más.`}
                    </p>
                }>
                    <Button variant="ghost" onClick={onClose} disabled={guardando}>Cancelar</Button>
                    <Button variant="primary" icon={CheckCircle2} onClick={asignar}
                        loading={guardando} disabled={!medicoElegido || !foto || guardando}>
                        Dar {pts(elegida.puntos_venta)} puntos más
                    </Button>
                </PieDeModal>
            </>
        );
    }

    return (
        <>
            <LiquidModal.Header icono={Stethoscope} tono="brand" titulo="Elige la venta"
                subtitulo={`Ventas de hoy${nombreSala ? ` · ${nombreSala}` : ''}`}
                acciones={<Button variant="ghost" size="sm" iconOnly icon={RotateCw} onClick={recargar} aria-label="Actualizar" />}
                onClose={onClose} />
            <LiquidModal.Body>
                <div className="flex flex-col gap-3">
                    <div className="flex flex-wrap gap-3">
                        {salas && (
                            <div className="w-full sm:w-56">
                                <LiquidSelect value={String(sala)} onChange={onCambiarSala}
                                    options={salas} placeholder="¿Qué sucursal?" />
                            </div>
                        )}
                        <div className="flex-1 min-w-48">
                            <PortalInput name="receta-filtro" value={filtro} aria-label="Buscar venta"
                                placeholder="Buscar por cliente o ticket"
                                onChange={(e) => setFiltro(e.target.value.slice(0, 60))} />
                        </div>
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
                        minWidth="560px"
                        // Tocar la venta la elige: es el destino real de la fila.
                        movil={{ identidad: 'cliente', ancla: 'puntos', usarAccionDeFila: true }}
                        empty={{ icon: ShoppingBag, message: filtro.trim() ? 'Sin coincidencias' : 'Hoy todavía no hay ventas en esta sucursal' }}
                    >
                        {ventasVisibles.map((v, i) => (
                            <DataRow key={v.invoice_id} index={i}
                                className={v.no_se_puede ? 'opacity-60' : ''}
                                onClick={v.no_se_puede ? undefined : () => elegir(v)}>
                                <DataCell><span className="tabular-nums whitespace-nowrap">{hora12(v.hora)}</span></DataCell>
                                <DataCell><span className="tabular-nums">{numeroDeTicket(v.correlativo)}</span></DataCell>
                                <DataCell>{v.cliente ?? '—'}</DataCell>
                                <DataCell><span className="tabular-nums">{formatMoney(v.total)}</span></DataCell>
                                <DataCell>
                                    {v.no_se_puede
                                        ? <Badge variant={v.ya_asignada ? 'success' : 'neutral'} tone="soft" uppercase={false}>{v.no_se_puede}</Badge>
                                        : <span className="tabular-nums font-semibold">{pts(v.puntos_venta)}</span>}
                                </DataCell>
                            </DataRow>
                        ))}
                    </DataTable>
                </div>
            </LiquidModal.Body>
            <PieDeModal izquierda={
                <p className="text-caption text-content-3">
                    {ventas === null ? 'Cargando…' : `${pts(disponibles)} de ${pts(ventas.length)} ventas pueden recibirlo.`}
                </p>
            }>
                <Button variant="ghost" onClick={onClose}>Cancelar</Button>
            </PieDeModal>
        </>
    );
}
