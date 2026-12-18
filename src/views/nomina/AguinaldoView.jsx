import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Gift, Printer, Download, FileText, Save, Users, Lock } from 'lucide-react';
import GlassViewLayout from '../../components/GlassViewLayout';
import ViewTabBar from '../../components/common/ViewTabBar';
import Button from '../../components/common/Button';
import Notice from '../../components/common/Notice';
import LiquidSelect from '../../components/common/LiquidSelect';
import PortalInput from '../../components/common/PortalInput';
import FileField from '../../components/common/FileField';
import ConfirmModal from '../../components/common/ConfirmModal';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { EmptyState } from '../../components/common/StateViews';
import { DataTable, DataRow, DataCell } from '../../components/common/DataTable';
import PersonaConFoto from '../../components/caja/PersonaConFoto';
import usePestanaEnUrl from '../../plataforma/usePestanaEnUrl';
import { abrirVentanaDeImpresion, escribirEImprimir, VENTANA_BLOQUEADA } from '../../plataforma/ventanaDeImpresion';
import { useToastStore } from '@nucleo/store/toastStore';
import { useStaffStore } from '@nucleo/store/staffStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { fechaTexto } from '@nucleo/utils/fecha';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { soloPersonalEnPlanilla } from '@nucleo/utils/tipoDeFicha';
import { openStoredFile } from '@nucleo/utils/storageFiles';
import { exportCsv } from '@nucleo/utils/csvExport';
import { rotuloCampo } from '@nucleo/utils/rotuloDeCampo';
import { documentoDeAguinaldo } from '@nucleo/utils/aguinaldoDePapel';
import { registrarEgreso } from '@nucleo/data/egreso';
import {
    leerBoletaAguinaldo, subirBoletaAguinaldo, guardarBoletaAguinaldo, leerBoletasAguinaldo,
} from '@nucleo/data/aguinaldo';

/**
 * Nómina → Aguinaldo. Las boletas firmadas, una por empleado, para mostrarlas
 * en una inspección. El portal no calcula nada: lee la boleta, propone a quién
 * es y guarda lo que la persona confirma (usuario, 2026-12-18).
 */
const ANIO = 2026;
const PESTANAS = [{ key: 'con', label: 'Con boleta' }, { key: 'faltan', label: 'Faltan' }];
const VACIO_FORM = { employeeId: '', monto: '', fechaPago: '', desde: '', hasta: '' };

const activo = (e) => e.status === 'ACTIVO' || e.status === 'ACTIVE';
const fecha = (f) => (f ? fechaTexto(f, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

export default function AguinaldoView() {
    const showToast = useToastStore((s) => s.showToast);
    const employees = useStaffStore((s) => s.employees);
    const branches = useStaffStore((s) => s.branches);
    const [pestana, setPestana] = usePestanaEnUrl(PESTANAS.map((p) => p.key), 'con');

    const [lista, setLista] = useState(null); // { boletas, activos } | null mientras carga
    const [errorLista, setErrorLista] = useState(null);
    const [sinAcceso, setSinAcceso] = useState(false);
    const [vuelta, setVuelta] = useState(0);
    useEffect(() => {
        let vivo = true;
        leerBoletasAguinaldo(ANIO).then(({ data, error, sinAcceso: sin }) => {
            if (!vivo) return;
            setSinAcceso(Boolean(sin));
            setErrorLista(sin ? null : error);
            setLista(data);
        });
        return () => { vivo = false; };
    }, [vuelta]);

    const empPorId = useMemo(() => new Map((employees || []).map((e) => [String(e.id), e])), [employees]);
    const sucursal = useCallback((id) => branches?.find((b) => String(b.id) === String(id))?.name ?? '—', [branches]);

    // ── Subir y leer ────────────────────────────────────────────────────────
    const [archivo, setArchivo] = useState(null);
    const [leyendo, setLeyendo] = useState(false);
    const [leido, setLeido] = useState(null); // { leido, candidatos } | null
    const [form, setForm] = useState(VACIO_FORM);
    const [guardando, setGuardando] = useState(false);
    const [reemplazo, setReemplazo] = useState(null); // nombre de quien ya tiene boleta

    const opcionesEmpleado = useMemo(() => {
        const parecido = new Map((leido?.candidatos ?? []).map((c) => [String(c.employee_id), c.parecido]));
        return soloPersonalEnPlanilla(employees || []).filter(activo)
            .map((e) => ({ value: String(e.id), label: shortEmployeeName(e), sublabel: sucursal(e.branch_id ?? e.branchId), persona: e }))
            .sort((a, b) => (parecido.get(b.value) ?? 0) - (parecido.get(a.value) ?? 0) || a.label.localeCompare(b.label));
    }, [employees, leido, sucursal]);

    // Hay parecidos pero la base no está segura: se pregunta, no se elige solo.
    const dudosos = !leido?.claro && (leido?.candidatos ?? []).length > 1;
    // La URL ya subida de este intento: si hay que confirmar el reemplazo, no se sube dos veces.
    const [subida, setSubida] = useState(null); // { employeeId, url }

    const empezarDeNuevo = () => { setArchivo(null); setLeido(null); setForm(VACIO_FORM); setSubida(null); };

    const alElegirArchivo = async (f) => {
        setArchivo(f);
        setLeido(null);
        setForm(VACIO_FORM);
        if (!f) return;
        setLeyendo(true);
        try {
            const r = await leerBoletaAguinaldo(f);
            setLeido(r);
            const c = r.candidatos ?? [];
            setForm({
                employeeId: r.claro && c[0] ? String(c[0].employee_id) : '',
                monto: r.leido?.monto != null ? String(r.leido.monto) : '',
                fechaPago: r.leido?.fecha_pago ?? '',
                desde: r.leido?.periodo_desde ?? '',
                hasta: r.leido?.periodo_hasta ?? '',
            });
        } catch (err) {
            showToast('No se pudo leer la boleta', `${mensajeAmigable(err)} Llena los datos a mano.`, 'warning');
            setLeido({ leido: {}, claro: false, candidatos: [] });
        } finally {
            setLeyendo(false);
        }
    };

    const montoValido = Number(form.monto) > 0;
    // Se avisa ANTES de guardar; la confirmación al guardar sigue siendo la que decide.
    const yaTiene = form.employeeId ? (lista?.boletas ?? []).find((b) => String(b.employee_id) === form.employeeId) : null;
    const listo = Boolean(archivo && form.employeeId && montoValido && form.fechaPago) && !guardando && !leyendo;

    const guardar = async (reemplazar = false) => {
        if (!listo && !reemplazar) return;
        setGuardando(true);
        try {
            const url = subida?.employeeId === form.employeeId ? subida.url : await subirBoletaAguinaldo(form.employeeId, ANIO, archivo);
            setSubida({ employeeId: form.employeeId, url });
            const { data, error } = await guardarBoletaAguinaldo({
                anio: ANIO, employeeId: form.employeeId, monto: Number(form.monto), fechaPago: form.fechaPago,
                desde: form.desde, hasta: form.hasta, archivoUrl: url, reemplazar,
                leido: leido?.leido ?? null, nombreArchivo: archivo?.name ?? null,
            });
            if (error) throw error;
            if (data?.ya_tenia && !data?.ok) {
                setReemplazo(shortEmployeeName(empPorId.get(form.employeeId)) || 'Esta persona');
                return;
            }
            const quien = shortEmployeeName(empPorId.get(form.employeeId));
            useStaffStore.getState().appendAuditLog(reemplazar ? 'AGUINALDO_BOLETA_REEMPLAZADA' : 'AGUINALDO_BOLETA_GUARDADA',
                String(form.employeeId), { anio: ANIO, monto: Number(form.monto) });
            showToast('Boleta guardada', `${quien}, ${formatMoney(Number(form.monto))}.`, 'success');
            empezarDeNuevo();
            setVuelta((n) => n + 1);
        } catch (err) {
            showToast('No se pudo guardar', mensajeAmigable(err), 'error');
        } finally {
            setGuardando(false);
        }
    };

    // ── Lista ───────────────────────────────────────────────────────────────
    const filas = useMemo(() => (lista?.boletas ?? []).map((b) => {
        const e = empPorId.get(String(b.employee_id));
        return { ...b, nombre: b.nombre_corto || (e ? shortEmployeeName(e) : '—'), emp: e, sucursalNombre: b.sucursal || sucursal(b.branch_id) };
    }).sort((a, b) => a.sucursalNombre.localeCompare(b.sucursalNombre) || a.nombre.localeCompare(b.nombre)), [lista, empPorId, sucursal]);

    const faltan = useMemo(() => {
        const con = new Set(filas.map((f) => String(f.employee_id)));
        return (lista?.activos ?? []).filter((id) => !con.has(id)).map((id) => {
            const e = empPorId.get(id);
            return { id, emp: e, nombre: e ? shortEmployeeName(e) : '—', sucursalNombre: sucursal(e?.branch_id ?? e?.branchId) };
        }).sort((a, b) => a.sucursalNombre.localeCompare(b.sucursalNombre) || a.nombre.localeCompare(b.nombre));
    }, [lista, filas, empPorId, sucursal]);

    const total = lista?.activos?.length ?? 0;
    const conBoleta = total - faltan.length;

    const imprimir = () => {
        const win = abrirVentanaDeImpresion({ ancho: 900, alto: 700 });
        const doc = documentoDeAguinaldo({ anio: ANIO, conBoleta, total,
            filas: filas.map((f) => ({ nombre: f.emp?.name ?? f.nombre, sucursal: f.sucursalNombre, monto: f.monto, fecha_pago: f.fecha_pago })) });
        const r = escribirEImprimir(win, doc);
        if (r?.ok === false) { showToast('No se abrió la ventana de impresión', VENTANA_BLOQUEADA, 'warning'); return; }
        registrarEgreso('aguinaldo', { formato: 'pdf', filas: filas.length, detalle: { que: 'aguinaldo', anio: ANIO } });
    };

    const exportar = () => {
        exportCsv(['Empleado', 'Sucursal', 'Monto', 'Fecha de pago', 'Período desde', 'Período hasta'],
            filas.map((f) => [f.emp?.name ?? f.nombre, f.sucursalNombre, Number(f.monto).toFixed(2), f.fecha_pago ?? '', f.periodo_desde ?? '', f.periodo_hasta ?? '']),
            `aguinaldo-${ANIO}.csv`, 'aguinaldo');
    };

    const avance = total ? Math.round((conBoleta / total) * 100) : 0;
    // Quién sube lo decide la base (Talento Humano y Supervisor/a de Ventas);
    // los demás que pueden ver, sólo consultan.
    const puedeEditar = lista?.puedeCargar === true;
    const deSucursal = lista?.alcance === 'sucursal';

    if (sinAcceso) {
        return (
            <GlassViewLayout icon={Gift} title="Aguinaldo" transparentBody>
                <EmptyState icon={Lock} title="Sin acceso a las boletas de aguinaldo" />
            </GlassViewLayout>
        );
    }

    return (
        <>
            <ConfirmModal isOpen={!!reemplazo} onClose={() => setReemplazo(null)}
                onConfirm={() => { setReemplazo(null); guardar(true); }}
                title={`${reemplazo ?? ''} ya tiene su boleta de ${ANIO}`}
                message="Si sigues, la boleta guardada se reemplaza por esta."
                confirmText="Reemplazar" isDestructive />

            <GlassViewLayout icon={Gift} title="Aguinaldo" transparentBody>
                <div className="grid gap-4 xl:grid-cols-[minmax(22rem,26rem)_minmax(0,1fr)] items-start px-2 md:px-0">
                    {puedeEditar && (
                        <section data-surface="card" className="p-4 space-y-3">
                            <TituloDeSeccion nivel="tarjeta" as="h2">Subir boleta</TituloDeSeccion>
                            <FileField label="Boleta firmada" accept="application/pdf,image/*" maxSizeMB={15}
                                file={archivo} onChange={alElegirArchivo} busy={leyendo} busyLabel="Leyendo la boleta…"
                                tipoDeDocumento="boleta" etiquetaParaTelefono="la boleta de aguinaldo" />
                            {archivo && !leyendo && leido && (
                                <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); guardar(); }}>
                                    {leido.leido?.nombre && (
                                        <p className="text-caption text-content-3">La boleta dice: <span className="font-semibold text-content-2">{leido.leido.nombre}</span></p>
                                    )}
                                    {dudosos && !form.employeeId && (
                                        <Notice variant="warning" compact>El nombre se parece a dos personas. Elige cuál es.</Notice>
                                    )}
                                    {(leido.candidatos ?? []).length === 0 && (
                                        <Notice variant="info" compact>No encontramos a quién es. Búscalo en la lista.</Notice>
                                    )}
                                    <div>
                                        <span className={rotuloCampo()}>Empleado</span>
                                        <LiquidSelect value={form.employeeId} options={opcionesEmpleado} ariaLabel="Empleado"
                                            placeholder="Busca por nombre" searchThreshold={0}
                                            onChange={(v) => setForm((x) => ({ ...x, employeeId: v || '' }))} />
                                    </div>
                                    {yaTiene && (
                                        <Notice variant="warning" compact>
                                            {`${yaTiene.nombre_corto || "Esta persona"} ya tiene su boleta de ${ANIO} (${formatMoney(Number(yaTiene.monto))}). Si guardas, se reemplaza.`}
                                        </Notice>
                                    )}
                                    <div className="grid grid-cols-2 gap-3">
                                        <PortalInput label="Monto" name="monto" inputMode="decimal" value={form.monto} prefix="$"
                                            hasError={Boolean(form.monto) && !montoValido}
                                            onChange={(e) => setForm((x) => ({ ...x, monto: e.target.value.replace(/[^\d.]/g, '') }))} />
                                        <PortalInput label="Fecha de pago" name="fecha-pago" type="date" value={form.fechaPago}
                                            onChange={(e) => setForm((x) => ({ ...x, fechaPago: e.target.value }))} />
                                        <PortalInput label="Período desde" name="desde" type="date" value={form.desde}
                                            onChange={(e) => setForm((x) => ({ ...x, desde: e.target.value }))} />
                                        <PortalInput label="Período hasta" name="hasta" type="date" value={form.hasta}
                                            onChange={(e) => setForm((x) => ({ ...x, hasta: e.target.value }))} />
                                    </div>
                                    <div className="flex justify-end gap-2">
                                        <Button type="button" variant="ghost" onClick={empezarDeNuevo}>Descartar</Button>
                                        <Button type="submit" icon={Save} loading={guardando} disabled={!listo}>Guardar</Button>
                                    </div>
                                </form>
                            )}
                        </section>
                    )}

                    <section className="space-y-3 min-w-0">
                        <div data-surface="card" className="p-4 flex flex-wrap items-center gap-x-6 gap-y-3">
                            <div className="flex-1 min-w-[14rem]">
                                <p className="text-body font-semibold text-content">
                                    {lista ? `${conBoleta} de ${total} empleados activos${deSucursal ? ' de tu sucursal' : ''} con boleta` : 'Leyendo las boletas…'}
                                </p>
                                <div className="mt-2 h-2 rounded-full bg-surface-card-hover overflow-hidden" role="progressbar"
                                    aria-valuemin={0} aria-valuemax={100} aria-valuenow={avance} aria-label="Avance de boletas">
                                    <div className="h-full rounded-full bg-brand transition-[width] duration-500" style={{ width: `${avance}%` }} />
                                </div>
                            </div>
                            <div className="flex gap-2">
                                <Button variant="secondary" icon={Printer} onClick={imprimir} disabled={!filas.length}>Imprimir lista</Button>
                                <Button variant="secondary" icon={Download} onClick={exportar} disabled={!filas.length}>Exportar</Button>
                            </div>
                        </div>

                        <ViewTabBar tabs={PESTANAS.map((p) => ({ ...p, cuenta: p.key === 'con' ? filas.length : faltan.length }))}
                            activeTab={pestana} onTabChange={setPestana} showSearch={false} />

                        {errorLista ? (
                            <EmptyState icon={FileText} title="No se pudieron leer las boletas" subtitle={mensajeAmigable(errorLista)}
                                action={<Button variant="secondary" onClick={() => setVuelta((n) => n + 1)}>Reintentar</Button>} />
                        ) : pestana === 'con' ? (
                            <DataTable columns={[
                                { key: 'emp', label: 'Empleado' }, { key: 'suc', label: 'Sucursal', hideBelow: 'md' },
                                { key: 'monto', label: 'Monto', align: 'right' }, { key: 'fecha', label: 'Fecha de pago', hideBelow: 'sm' },
                                { key: 'boleta', label: 'Boleta', align: 'right' },
                            ]} loading={lista === null} movil={{ usarAccionDeFila: true }}
                                empty={{ icon: FileText, message: 'Sin boletas guardadas todavía' }}>
                                {filas.map((f, i) => (
                                    <DataRow key={f.employee_id} index={i} onClick={() => openStoredFile(f.archivo_url)}>
                                        <DataCell><PersonaConFoto id={f.employee_id} nombre={f.nombre} px={28} /></DataCell>
                                        <DataCell>{f.sucursalNombre}</DataCell>
                                        <DataCell align="right"><span className="tabular-nums font-semibold">{formatMoney(Number(f.monto))}</span></DataCell>
                                        <DataCell>{fecha(f.fecha_pago)}</DataCell>
                                        <DataCell align="right"><span className="text-brand-text font-semibold">Ver</span></DataCell>
                                    </DataRow>
                                ))}
                            </DataTable>
                        ) : (
                            <DataTable columns={[{ key: 'emp', label: 'Empleado' }, { key: 'suc', label: 'Sucursal' }]}
                                loading={lista === null} movil={{ usarAccionDeFila: false }}
                                empty={{ icon: Users, message: 'Todos los empleados activos tienen su boleta' }}>
                                {faltan.map((f, i) => (
                                    <DataRow key={f.id} index={i}>
                                        <DataCell><PersonaConFoto id={f.id} nombre={f.nombre} px={28} /></DataCell>
                                        <DataCell>{f.sucursalNombre}</DataCell>
                                    </DataRow>
                                ))}
                            </DataTable>
                        )}
                    </section>
                </div>
            </GlassViewLayout>
        </>
    );
}
