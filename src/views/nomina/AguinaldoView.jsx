import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Gift, Printer, Download, FileText, Save, Users, Lock, AlertTriangle } from 'lucide-react';
import GlassViewLayout from '../../components/GlassViewLayout';
import ViewTabBar from '../../components/common/ViewTabBar';
import Button from '../../components/common/Button';
import Notice from '../../components/common/Notice';
import Badge from '../../components/common/Badge';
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
import { filaDeInspeccion, compararConBoleta } from '@nucleo/utils/aguinaldoComparar';
import { registrarEgreso } from '@nucleo/data/egreso';
import {
    leerBoletaAguinaldo, subirBoletaAguinaldo, guardarBoletaAguinaldo, leerBoletasAguinaldo, leerAguinaldoEsperado,
} from '@nucleo/data/aguinaldo';

/**
 * Nómina → Aguinaldo. Las boletas firmadas, una por empleado, para mostrarlas
 * en una inspección. Lo que le toca a cada quien lo calcula la BASE
 * (`aguinaldo_esperado`): la pantalla lo muestra antes de abrir nada y lo
 * compara contra la boleta (usuario, 2026-12-18: «como tienes toda la info,
 * ya la debes de mostrar, y yo solo subir la foto»). El portal no recalcula.
 */
const ANIO = 2026;
const PESTANAS = [{ key: 'todos', label: 'Todos' }, { key: 'faltan', label: 'Faltan' }, { key: 'difieren', label: 'No coinciden' }, { key: 'salieron', label: 'Ya cobraron' }];
const VACIO_FORM = { employeeId: '', monto: '', fechaPago: '', desde: '', hasta: '' };

const activo = (e) => e.status === 'ACTIVO' || e.status === 'ACTIVE';
const fecha = (f) => (f ? fechaTexto(f, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const dinero = (v) => (v == null ? '—' : formatMoney(Number(v)));
const ESTADO = { falta: 'Falta', coincide: 'Coincide', difiere: 'No coincide' };

export default function AguinaldoView() {
    const showToast = useToastStore((s) => s.showToast);
    const employees = useStaffStore((s) => s.employees);
    const branches = useStaffStore((s) => s.branches);
    const [pestana, setPestana] = usePestanaEnUrl(PESTANAS.map((p) => p.key), 'todos');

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

    // Lo calculado. Si no se puede leer, la lista de boletas sigue sirviendo:
    // se avisa y las columnas calculadas quedan vacías.
    const [esperado, setEsperado] = useState(null);
    const [errorEsperado, setErrorEsperado] = useState(null);
    useEffect(() => {
        let vivo = true;
        leerAguinaldoEsperado(ANIO).then(({ data, error, sinAcceso: sin }) => {
            if (!vivo) return;
            setErrorEsperado(sin ? null : error);
            setEsperado(data ?? { filas: [], salieron: [], fuentes: {} });
        });
        return () => { vivo = false; };
    }, [vuelta]);
    const esperadoPorId = useMemo(() => new Map((esperado?.filas ?? []).map((f) => [String(f.employee_id), f])), [esperado]);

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

    // Lo leído (o escrito) contra lo calculado para esa persona, ANTES de
    // guardar. No frena: la boleta firmada es la que vale; se avisa en qué difiere.
    const choque = useMemo(() => {
        const e = form.employeeId ? esperadoPorId.get(form.employeeId) : null;
        if (!e || !montoValido) return null;
        const l = leido?.leido ?? {};
        // Con promedio de extras en la boleta, el monto con extras lo calcula la
        // base al guardar: aquí no se recalcula, se comparan días y salarios.
        const conPromedio = l.promedio_extras != null;
        return compararConBoleta(
            { monto: conPromedio ? null : e.calculo?.monto, dias: e.calculo?.dias,
                salario_mensual: e.calculo?.salario_mensual, salario_diario: e.calculo?.salario_diario },
            { monto: l.total ?? Number(form.monto), dias: l.dias, salario_mensual: l.salario_mensual, salario_diario: l.salario_diario },
        );
    }, [form.employeeId, form.monto, montoValido, leido, esperadoPorId]);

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
    // Una fila por empleado activo: lo calculado y, si subió, su boleta. Si lo
    // calculado no se pudo leer, las filas salen de las boletas y de los
    // activos, con las columnas calculadas vacías.
    const boletaPorId = useMemo(() => new Map((lista?.boletas ?? []).map((b) => [String(b.employee_id), b])), [lista]);
    const filas = useMemo(() => {
        if (!lista) return [];
        const ids = esperado?.filas?.length ? esperado.filas.map((f) => String(f.employee_id)) : lista.activos;
        return ids.map((id) => {
            const e = empPorId.get(id);
            const base = esperadoPorId.get(id) ?? { employee_id: id, nombre_corto: e ? shortEmployeeName(e) : '—',
                nombre: e?.name, sucursal: sucursal(e?.branch_id ?? e?.branchId), calculo: {} };
            return filaDeInspeccion({ ...base, nombre: base.nombre ?? e?.name }, boletaPorId.get(id) ?? null);
        }).sort((x, y) => String(x.sucursal).localeCompare(String(y.sucursal)) || String(x.nombre).localeCompare(String(y.nombre)));
    }, [lista, esperado, esperadoPorId, boletaPorId, empPorId, sucursal]);

    const faltan = filas.filter((f) => f.estado === 'falta');
    const difieren = filas.filter((f) => f.estado === 'difiere');
    const salieron = esperado?.salieron ?? [];
    const total = filas.length;
    const conBoleta = total - faltan.length;
    const visibles = pestana === 'faltan' ? faltan : pestana === 'difieren' ? difieren : filas;
    // El salario sólo lo ve quien tiene el permiso de Salario: la base lo manda
    // en null a los demás, y entonces la columna no aparece.
    const conSalario = esperado?.ve_salario ?? (esperado?.filas ?? []).some((f) => f.calculo?.salario_mensual != null);

    const imprimir = () => {
        const win = abrirVentanaDeImpresion({ ancho: 1100, alto: 760 });
        const doc = documentoDeAguinaldo({ anio: ANIO, conBoleta, total, corte: esperado?.corte, filas, conSalario });
        const r = escribirEImprimir(win, doc);
        if (r?.ok === false) { showToast('No se abrió la ventana de impresión', VENTANA_BLOQUEADA, 'warning'); return; }
        registrarEgreso('aguinaldo', { formato: 'pdf', filas: filas.length, detalle: { que: 'aguinaldo', anio: ANIO } });
    };

    const exportar = () => {
        const n = (v) => (v == null ? '' : Number(v).toFixed(2));
        exportCsv(['Empleado', 'Sucursal', 'Ingreso', 'Antigüedad', 'Rango', ...(conSalario ? ['Salario mensual', 'Salario diario'] : []), 'Calculado', 'Boleta', 'Estado', 'Diferencias'],
            filas.map((f) => [f.nombre_completo ?? f.nombre, f.sucursal ?? '', f.fecha_ingreso ?? '', f.antiguedad ?? '', f.rango ?? '',
                ...(conSalario ? [n(f.salario_mensual), n(f.salario_diario)] : []), n(f.calculado), n(f.boleta?.monto), ESTADO[f.estado],
                f.diferencias.map((d) => d.texto).join(', ')]),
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
                <div className="flex flex-col gap-4 px-2 md:px-0">
                    {puedeEditar && (
                        <section data-surface="card" className="p-4 space-y-3 max-w-3xl">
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
                                    {choque && !choque.coincide && (
                                        <Notice variant="warning" compact>
                                            {`No coincide con lo calculado: ${choque.diferencias.map((d) => `${d.texto.toLowerCase()} ${d.dinero ? formatMoney(d.boleta) : d.boleta} (calculado ${d.dinero ? formatMoney(d.esperado) : d.esperado})`).join('; ')}. Revisa la boleta antes de guardar.`}
                                        </Notice>
                                    )}
                                    {choque?.coincide && (
                                        <Notice variant="success" compact>Coincide con lo calculado.</Notice>
                                    )}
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

                        {errorEsperado && (
                            <Notice variant="warning" compact>No se pudo calcular lo que le toca a cada quien. La lista de boletas sigue al día.</Notice>
                        )}

                        <ViewTabBar tabs={PESTANAS.filter((p) => p.key !== 'salieron' || salieron.length).map((p) => ({ ...p,
                            cuenta: { todos: total, faltan: faltan.length, difieren: difieren.length, salieron: salieron.length }[p.key] }))}
                            activeTab={pestana} onTabChange={setPestana} showSearch={false} />

                        {errorLista ? (
                            <EmptyState icon={FileText} title="No se pudieron leer las boletas" subtitle={mensajeAmigable(errorLista)}
                                action={<Button variant="secondary" onClick={() => setVuelta((n) => n + 1)}>Reintentar</Button>} />
                        ) : pestana === 'salieron' ? (
                            <DataTable columns={[
                                { key: 'emp', label: 'Empleado' }, { key: 'baja', label: 'Salió' },
                                { key: 'motivo', label: 'Motivo', hideBelow: 'md' }, { key: 'monto', label: 'Aguinaldo en su liquidación', align: 'right' },
                            ]} loading={esperado === null} movil={{ usarAccionDeFila: false }}
                                empty={{ icon: Users, message: 'Nadie salió este año' }}>
                                {salieron.map((f, i) => (
                                    <DataRow key={f.employee_id} index={i}>
                                        <DataCell><PersonaConFoto id={f.employee_id} nombre={f.nombre_corto ?? f.nombre} px={28} /></DataCell>
                                        <DataCell>{fecha(f.fecha_baja)}</DataCell>
                                        <DataCell>{f.motivo_baja ?? '—'}</DataCell>
                                        <DataCell align="right"><span className="tabular-nums">{dinero(f.aguinaldo_en_liquidacion?.monto)}</span></DataCell>
                                    </DataRow>
                                ))}
                            </DataTable>
                        ) : (
                            <DataTable columns={[
                                { key: 'emp', label: 'Empleado' }, { key: 'ing', label: 'Ingreso', hideBelow: 'lg' },
                                { key: 'ant', label: 'Antigüedad', hideBelow: 'md' }, { key: 'rango', label: 'Rango' },
                                ...(conSalario ? [{ key: 'sal', label: 'Salario', align: 'right', hideBelow: 'md' }] : []),
                                { key: 'calc', label: 'Calculado', align: 'right' }, { key: 'boleta', label: 'Boleta', align: 'right' },
                            ]} loading={lista === null} movil={{ usarAccionDeFila: true, apilada: true }}
                                empty={{ icon: pestana === 'faltan' ? Users : FileText,
                                    message: pestana === 'faltan' ? 'Todos los empleados activos tienen su boleta'
                                        : pestana === 'difieren' ? 'Todas las boletas coinciden con lo calculado' : 'Sin empleados activos' }}>
                                {visibles.map((f, i) => (
                                    <DataRow key={f.employee_id} index={i} onClick={f.boleta?.url ? () => openStoredFile(f.boleta.url) : undefined}>
                                        <DataCell>
                                            <PersonaConFoto id={f.employee_id} nombre={f.nombre} px={28} />
                                            {f.sucursal && <span className="block pl-9 text-caption text-content-3">{f.sucursal}</span>}
                                        </DataCell>
                                        <DataCell>
                                            <span className="block">{fecha(f.fecha_ingreso)}</span>
                                            {f.contrato_desde && <span className="block text-caption text-content-3">{`Contrato desde ${fecha(f.contrato_desde)}`}</span>}
                                        </DataCell>
                                        <DataCell><span className="whitespace-nowrap">{f.antiguedad ?? '—'}</span></DataCell>
                                        <DataCell>
                                            <span className="block whitespace-nowrap">{f.rango ?? '—'}</span>
                                            {f.articulo && <span className="block text-caption text-content-3">{f.articulo}</span>}
                                        </DataCell>
                                        {conSalario && (
                                        <DataCell align="right">
                                                <span className="block tabular-nums">{dinero(f.salario_mensual)}</span>
                                                {f.salario_diario != null && <span className="block whitespace-nowrap text-caption text-content-3 tabular-nums">{`${formatMoney(Number(f.salario_diario))} al día`}</span>}
                                            </DataCell>
                                        )}
                                        <DataCell align="right">
                                            <span className="block tabular-nums font-semibold">{dinero(f.calculado)}</span>
                                            {f.motivo && (
                                                <span className="ml-auto flex max-w-[15rem] items-start justify-end gap-1 text-left text-caption text-warning-text">
                                                    <AlertTriangle size={12} aria-hidden="true" className="mt-0.5 shrink-0" /><span>{f.motivo}</span>
                                                </span>
                                            )}
                                        </DataCell>
                                        <DataCell align="right">
                                            {f.boleta ? (
                                                <>
                                                    <span className="block tabular-nums font-semibold">{dinero(f.boleta.monto)}</span>
                                                    {f.estado === 'difiere'
                                                        ? <Badge variant="danger" size="sm" title={f.diferencias.map((d) => (d.sinCifras ? `${d.texto}: no coincide` : `${d.texto}: boleta ${d.dinero ? formatMoney(d.boleta) : d.boleta}, calculado ${d.dinero ? formatMoney(d.esperado) : d.esperado}`)).join(' · ')}>
                                                            {`No coincide: ${f.diferencias.map((d) => d.texto.toLowerCase()).join(', ')}`}
                                                        </Badge>
                                                        : <Badge variant="success" size="sm">Coincide</Badge>}
                                                </>
                                            ) : <Badge variant="warning" size="sm">Falta</Badge>}
                                        </DataCell>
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
