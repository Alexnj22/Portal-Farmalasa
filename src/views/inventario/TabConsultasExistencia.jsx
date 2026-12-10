import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ClipboardCheck, ScanSearch, Plus, CheckCircle2, AlertTriangle, Clock, RotateCcw, Scale, Ban } from 'lucide-react';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import ConfirmModal from '../../components/common/ConfirmModal';
import PromptModal from '../../components/common/PromptModal';
import CampoMesAnio from '../../components/common/CampoMesAnio';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import { SkeletonText } from '../../components/common/StateViews';
import NuevaConsultaExistencia from '../../components/inventario/NuevaConsultaExistencia';
import ContarExistencia from '../../components/inventario/ContarExistencia';
import InformeGrupoExistencia from '../../components/inventario/InformeGrupoExistencia';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { fechaNumerica, venceDelMes } from '@nucleo/utils/fecha';
import { formatQty } from '@nucleo/utils/formatNumber';
import { supervisorQueResuelve } from '@nucleo/utils/aprobadorOperativo';
import { aplicarMovimientoInventarioEnErp } from '@nucleo/data/requests';
import {
    crearConsultaExistencia, fetchAjusteDeConsulta, fetchConsultasExistencia, fetchGruposDeConsultas,
    agruparPorProducto, efectoDeCorreccion, enPresentaciones, pedirAjusteDeConsulta, resolverConsulta, textoDeDiferencia, ajusteNecesitaVence,
    pedirOtroConteo, salasParaOtroConteo, ESTADOS_YA_CONTADOS,
} from '@nucleo/data/consultasExistencia';

import TituloDeSeccion from '../../components/common/TituloDeSeccion';
/**
 * Conteo de inventario → Consultas de existencia.
 *
 * Arriba lo que le toca contar a quien mira; abajo cada consulta con el
 * resultado sala por sala. Un descuadre confirmado (no cuadró dos veces) lo
 * ajusta SÓLO quien aprueba inventario: la sala que contó no se ajusta a sí
 * misma. Lo que dice el sistema no aparece hasta que la sala terminó.
 */
const ESTADO = {
    PENDIENTE:  { texto: 'Por contar',  variant: 'neutral', icon: Clock },
    RECONTAR:   { texto: 'Recontando',  variant: 'warning', icon: RotateCcw },
    CUADRA:     { texto: 'Cuadra',      variant: 'success', icon: CheckCircle2 },
    DESCUADRE:  { texto: 'Descuadre',   variant: 'danger',  icon: AlertTriangle },
    AJUSTADA:   { texto: 'Ajustada',    variant: 'success', icon: Scale },
    SIN_AJUSTE: { texto: 'Sin ajuste',  variant: 'neutral', icon: Ban },
};

export default function TabConsultasExistencia() {
    const { user, hasPermission } = useAuth();
    const employees = useStaffStore(s => s.employees);
    const puedePedir = hasPermission('conteo_inventario', 'can_edit');
    const puedeAjustar = hasPermission('requests_inventario', 'can_approve');

    const [consultas, setConsultas] = useState(null);
    const [nueva, setNueva] = useState(false);
    const [contando, setContando] = useState(null);
    const [ajuste, setAjuste] = useState(null);     // { consulta, sala, datos }
    // Mes y año de vencimiento cuando el ajuste carga un perecedero sin fecha.
    const [venceAjuste, setVenceAjuste] = useState('');
    const [sinAjuste, setSinAjuste] = useState(null); // { consulta, sala }
    // «Pedir otro conteo»: { nombre, salas } — una sucursal o todas las que ya contaron.
    const [otroConteo, setOtroConteo] = useState(null);
    const [trabajando, setTrabajando] = useState(false);

    // Los pedidos de varios productos en una sola solicitud (2026-11-30), con su informe.
    const [pedidos, setPedidos] = useState([]);
    const [informe, setInforme] = useState(null);
    const cargar = useCallback(async () => {
        const [{ data, error }, g] = await Promise.all([fetchConsultasExistencia(), fetchGruposDeConsultas()]);
        if (error) useToastStore.getState().showToast('Error', mensajeAmigable(error), 'error');
        setConsultas(data);
        if (g.error) console.error('TabConsultasExistencia: pedidos', g.error);
        setPedidos(g.data ?? []);
    }, []);
    useEffect(() => { cargar(); }, [cargar]);

    // Una tarjeta por producto con sus salas adentro: quien ve toda la red
    // tenía siete tarjetas iguales por consulta.
    // Y un reconteo pedido aparte se suma a la tarjeta de su producto en vez
    // de abrir otra: por sala vale el último conteo.
    const grupos = useMemo(() => agruparPorProducto(consultas), [consultas]);
    const porContar = useMemo(() => grupos
        .map(g => {
            const salas = g.salas.filter(s => s.puedo_contar);
            // La nota que ve quien cuenta es la del pedido que le toca.
            return { ...g, salas, motivo: salas[0]?.consulta?.motivo ?? g.primera.motivo };
        })
        .filter(g => g.salas.length > 0), [grupos]);
    const empleado = useCallback((id) => (employees ?? []).find(e => e.id === id), [employees]);

    const abrirAjuste = async (consulta, sala) => {
        setTrabajando(true);
        const { data, error } = await fetchAjusteDeConsulta(sala.id);
        setTrabajando(false);
        if (error) { useToastStore.getState().showToast('Error', mensajeAmigable(error), 'error'); return; }
        setVenceAjuste('');
        setAjuste({ consulta, sala, datos: data });
    };

    const ajustar = async () => {
        const { consulta, sala, datos } = ajuste;
        setTrabajando(true);
        try {
            const { ids, error } = await pedirAjusteDeConsulta({
                consulta, sala, ajuste: datos, usuarioId: user?.id, aprobador: supervisorQueResuelve(employees),
                vence: venceDelMes(venceAjuste),
            });
            if (error) throw error;
            const fallos = [];
            for (const id of ids) {
                const r = await aplicarMovimientoInventarioEnErp(id, 'Ajuste por consulta de existencia');
                if (!r?.ok) fallos.push(r?.error ?? 'sin respuesta');
            }
            const { error: e2 } = await resolverConsulta(sala.id, { estado: 'AJUSTADA', solicitudes: ids });
            if (e2) throw e2;
            useToastStore.getState().showToast(fallos.length ? 'Ajuste pedido' : 'Existencia ajustada',
                fallos.length
                    ? `Todavía no se aplicó: ${fallos[0]}. Queda en Solicitudes para intentar de nuevo.`
                    : `${consulta.nombre} en ${sala.sala}: ${textoDeDiferencia(sala)}, ya corregido.`,
                fallos.length ? 'warning' : 'success');
            setAjuste(null);
            cargar();
        } catch (e) {
            useToastStore.getState().showToast('Error', mensajeAmigable(e), 'error');
        } finally {
            setTrabajando(false);
        }
    };

    // La existencia cambió desde el conteo: se descarta este resultado y se
    // pide otro conteo a la misma sala.
    const recontar = async () => {
        const { consulta, sala } = ajuste;
        setTrabajando(true);
        const { error } = await resolverConsulta(sala.id, {
            estado: 'SIN_AJUSTE', nota: 'La existencia cambió después del conteo. Se pidió contar de nuevo.',
        });
        const r = error ? { error } : await crearConsultaExistencia({
            producto: consulta.erp_product_id, salas: [sala.erp_sucursal_id],
            motivo: 'La existencia cambió después del conteo anterior', origen: consulta.origen,
        });
        setTrabajando(false);
        if (r.error) { useToastStore.getState().showToast('Error', mensajeAmigable(r.error), 'error'); return; }
        useToastStore.getState().showToast('Conteo pedido', `${sala.sala} recibió el aviso para volver a contar.`, 'success');
        setAjuste(null);
        cargar();
    };

    const cerrarSinAjuste = async (nota) => {
        setTrabajando(true);
        const { error } = await resolverConsulta(sinAjuste.sala.id, { estado: 'SIN_AJUSTE', nota });
        setTrabajando(false);
        if (error) { useToastStore.getState().showToast('Error', mensajeAmigable(error), 'error'); return; }
        setSinAjuste(null);
        cargar();
    };

    const confirmarOtroConteo = async (motivo) => {
        const { nombre, salas } = otroConteo;
        setTrabajando(true);
        const { error } = await pedirOtroConteo(salas.map(s => s.id), String(motivo ?? '').trim());
        setTrabajando(false);
        if (error) { useToastStore.getState().showToast('Error', mensajeAmigable(error), 'error'); return; }
        useToastStore.getState().showToast('Conteo pedido', salas.length === 1
            ? `${salas[0].sala} recibió el aviso para contar ${nombre} otra vez.`
            : `${salas.length} sucursales recibieron el aviso para contar ${nombre} otra vez.`, 'success');
        setOtroConteo(null);
        cargar();
    };

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-body-sm text-content-2 max-w-2xl">
                    Pregunta a una o varias sucursales cuánto tienen de un producto. Cuentan sin ver el sistema. Si no cuadra, vuelven a contar una vez. Si sigue sin cuadrar, lo ajusta quien aprueba inventario.
                </p>
                {puedePedir && (
                    <Button variant="primary" icon={Plus} onClick={() => setNueva(true)}>Pedir conteo</Button>
                )}
            </div>

            {porContar.length > 0 && (
                <section className="space-y-2">
                    <TituloDeSeccion nivel="seccion">
                        Te toca contar <span className="tabular-nums">· {formatQty(porContar.length)}</span>
                    </TituloDeSeccion>
                    <ul className="grid gap-2 lg:grid-cols-2">
                        {porContar.map(({ erp_product_id, nombre, motivo, salas }) => (
                            <li key={erp_product_id} data-surface="card" className="px-3.5 py-3 space-y-2.5">
                                <div className="min-w-0">
                                    <p className="text-body-sm font-black text-content truncate" title={nombre}>{nombre}</p>
                                    {motivo && (
                                        <p className="text-label font-bold text-content-3 truncate" title={motivo}>{motivo}</p>
                                    )}
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    {salas.map(s => {
                                        const recontar = s.estado === 'RECONTAR';
                                        return (
                                            <Button key={s.id} size="sm" variant={recontar ? 'secondary' : 'primary'}
                                                icon={recontar ? RotateCcw : ClipboardCheck} onClick={() => setContando(s.id)}
                                                title={recontar ? `${s.sala}: no cuadró. Hay que volver a contar` : `Contar en ${s.sala}`}>
                                                {salas.length === 1 && !recontar ? 'Contar' : s.sala}
                                                {recontar && salas.length > 1 ? ' · recontar' : ''}
                                                {recontar && salas.length === 1 ? 'Volver a contar' : ''}
                                            </Button>
                                        );
                                    })}
                                </div>
                            </li>
                        ))}
                    </ul>
                </section>
            )}

            {pedidos.length > 0 && (
                <section className="space-y-2">
                    <TituloDeSeccion nivel="seccion">
                        Pedidos de varios productos <span className="tabular-nums">· {formatQty(pedidos.length)}</span>
                    </TituloDeSeccion>
                    <ul className="grid gap-2 lg:grid-cols-2">
                        {pedidos.map((g) => {
                            const quien = empleado(g.pedido_por);
                            const terminado = Boolean(g.cerrado_at);
                            return (
                                <li key={g.id} data-surface="card" className="px-3.5 py-3 space-y-2.5">
                                    <div className="flex items-start justify-between gap-2">
                                        <div className="min-w-0">
                                            <p className="text-body-sm font-black text-content">Conteo de {formatQty(g.productos)} productos</p>
                                            <p className="text-label font-bold text-content-3 flex items-center gap-1.5 min-w-0">
                                                {quien && <AvatarConEstado emp={quien} px={20} marco="" />}
                                                <span className="truncate">
                                                    {quien ? shortEmployeeName(quien) : 'Sistema'} · {fechaNumerica(g.created_at)}
                                                </span>
                                            </p>
                                        </div>
                                        <div className="flex flex-wrap justify-end gap-1">
                                            {g.urgente && <Badge size="sm" uppercase={false} variant="danger">Urgente</Badge>}
                                            <Badge size="sm" uppercase={false} variant={terminado ? 'success' : 'neutral'}
                                                icon={terminado ? CheckCircle2 : Clock}>
                                                {terminado ? 'Terminado' : `${formatQty(g.contados)} de ${formatQty(g.conteos)} conteos`}
                                            </Badge>
                                        </div>
                                    </div>
                                    {g.motivo && <p className="text-label font-bold text-content-2">{g.motivo}</p>}
                                    <div className="flex items-center justify-between gap-2">
                                        <p className="text-label text-content-3">
                                            {g.descuadres ? `${formatQty(g.descuadres)} con descuadre` : 'Sin descuadres por ahora'}
                                        </p>
                                        <Button size="sm" variant="secondary" icon={ClipboardCheck} onClick={() => setInforme(g)}>Ver informe</Button>
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                </section>
            )}

            <section className="space-y-2">
                <TituloDeSeccion nivel="seccion">Consultas</TituloDeSeccion>
                {consultas == null ? (
                    <div data-surface="card" className="p-4"><SkeletonText lines={4} /></div>
                ) : grupos.length === 0 ? (
                    <div data-surface="card" className="p-8 text-center">
                        <ScanSearch size={28} className="mx-auto text-content-3 mb-2" />
                        <p className="text-body-sm font-bold text-content-3">Todavía no se pidió ningún conteo</p>
                    </div>
                ) : (
                    <ul className="grid gap-2 lg:grid-cols-2">
                        {grupos.map(g => {
                            const c = g.primera;   // quién lo pidió primero
                            const quien = empleado(c.pedido_por);
                            const salas = g.salas;
                            const contestaron = salas.filter(s => !['PENDIENTE', 'RECONTAR'].includes(s.estado)).length;
                            // Un descuadre que la revisión de factor ya cubrió entero no cuenta.
                            const descuadres = salas.filter(s => s.estado === 'DESCUADRE' && efectoDeCorreccion(s)?.tipo !== 'cubierta').length;
                            const contadas = salasParaOtroConteo(salas);
                            return (
                                <li key={g.erp_product_id} data-surface="card" className="px-3.5 py-3 space-y-2.5">
                                    <div className="flex items-start justify-between gap-2">
                                        <div className="min-w-0">
                                            <p className="text-body-sm font-black text-content truncate" title={c.nombre}>{c.nombre}</p>
                                            <p className="text-label font-bold text-content-3 flex items-center gap-1.5 min-w-0">
                                                {quien && <AvatarConEstado emp={quien} px={20} marco="" />}
                                                <span className="truncate">
                                                    {quien ? shortEmployeeName(quien) : 'Sistema'}
                                                    {c.pedido_desde ? ` · ${c.pedido_desde}` : ''} · {fechaNumerica(c.created_at)}
                                                    {g.pedidos > 1 ? ` · ${g.pedidos} pedidos` : ''}
                                                </span>
                                            </p>
                                        </div>
                                        <Badge size="sm" uppercase={false}
                                            variant={descuadres ? 'danger' : contestaron === salas.length ? 'success' : 'neutral'}
                                            icon={descuadres ? AlertTriangle : contestaron === salas.length ? CheckCircle2 : Clock}>
                                            {descuadres
                                                ? `${formatQty(descuadres)} con descuadre`
                                                : `${formatQty(contestaron)} de ${formatQty(salas.length)} contaron`}
                                        </Badge>
                                    </div>
                                    {g.primera.motivo && <p className="text-label font-bold text-content-2">{g.primera.motivo}</p>}
                                    {puedeAjustar && contadas.length > 1 && (
                                        <div className="flex justify-end">
                                            <Button variant="ghost" size="sm" icon={RotateCcw} disabled={trabajando}
                                                onClick={() => setOtroConteo({ nombre: c.nombre, salas: contadas })}
                                                title="Pedir otro conteo a todas las sucursales que ya contaron">
                                                Otro conteo a todas ({formatQty(contadas.length)})
                                            </Button>
                                        </div>
                                    )}
                                    <ul className="grid gap-x-4 sm:grid-cols-2 border-t border-divider">
                                        {salas.map(s => (
                                            <FilaDeSala key={s.id} sala={s} puedeAjustar={puedeAjustar} trabajando={trabajando}
                                                onAjustar={() => abrirAjuste(s.consulta, s)}
                                                onSinAjuste={() => setSinAjuste({ consulta: s.consulta, sala: s })}
                                                onOtroConteo={() => setOtroConteo({ nombre: c.nombre, salas: [s] })} />
                                        ))}
                                    </ul>
                                </li>
                            );
                        })}
                    </ul>
                )}
            </section>

            {nueva && <NuevaConsultaExistencia onCerrar={() => setNueva(false)} onCreada={cargar} />}
            {contando && <ContarExistencia salaId={contando} onCerrar={() => setContando(null)} onContada={cargar} />}
            {informe && <InformeGrupoExistencia grupo={informe} onCerrar={() => setInforme(null)} />}

            {ajuste && (ajuste.datos?.cambio || !ajuste.datos?.exacto) ? (
                <ConfirmModal isOpen onClose={() => setAjuste(null)} isDestructive={false} isProcessing={trabajando}
                    title={ajuste.datos.cambio ? 'La existencia cambió' : 'No se puede ajustar exacto'}
                    message={ajuste.datos.cambio
                        ? `Desde que ${ajuste.sala.sala} contó, la existencia de ${ajuste.consulta.nombre} cambió por una venta o una entrada. Si se ajusta con ese conteo, se descuadra. ¿Pedimos que cuenten de nuevo?`
                        : `No se puede ajustar ${ajuste.consulta.nombre} en sus presentaciones activas. Hazlo desde Solicitudes de inventario.`}
                    confirmText={ajuste.datos.cambio ? 'Pedir otro conteo' : 'Entendido'}
                    onConfirm={ajuste.datos.cambio ? recontar : () => setAjuste(null)} />
            ) : ajuste && (
                <ConfirmModal isOpen onClose={() => setAjuste(null)} isDestructive={false} isProcessing={trabajando}
                    title={`Ajustar ${ajuste.sala.sala}`}
                    message={(
                        <span className="block space-y-3 text-left">
                            <span className="block">
                                {`${ajuste.consulta.nombre}: la sucursal contó ${formatQty(ajuste.datos.contado)} unidades `
                                    + `y el sistema dice ${formatQty(ajuste.datos.sistema)}. Se `
                                    + (ajuste.datos.lineas ?? []).map(l => `${l.sentido === 'carga' ? 'cargan' : 'descartan'} `
                                        + `${formatQty(l.cantidad)} ${String(l.tipo).toLowerCase()}${l.lote ? ` del lote ${l.lote}` : ''}`).join(' y se ')
                                    + '.'}
                            </span>
                            {ajusteNecesitaVence(ajuste.datos) && (
                                <CampoMesAnio label="Vence (mes y año)" value={venceAjuste} onChange={setVenceAjuste} />
                            )}
                        </span>
                    )}
                    confirmDisabled={ajusteNecesitaVence(ajuste.datos) && !venceDelMes(venceAjuste)}
                    confirmText="Ajustar" onConfirm={ajustar} />
            )}

            <PromptModal isOpen={!!sinAjuste} onClose={() => setSinAjuste(null)} onConfirm={cerrarSinAjuste}
                title="Cerrar sin ajustar" required isProcessing={trabajando}
                message={sinAjuste ? `${sinAjuste.consulta.nombre} en ${sinAjuste.sala.sala}: ¿por qué no se ajusta?` : ''}
                placeholder="Ej.: se encontró el producto en otro estante" confirmText="Cerrar" />

            <PromptModal isOpen={!!otroConteo} onClose={() => setOtroConteo(null)} onConfirm={confirmarOtroConteo}
                title="Pedir otro conteo" required isProcessing={trabajando}
                message={otroConteo ? (otroConteo.salas.length === 1
                    ? `${otroConteo.nombre} en ${otroConteo.salas[0].sala}: ¿por qué se cuenta otra vez?`
                    : `${otroConteo.nombre} en ${otroConteo.salas.map(s => s.sala).join(', ')}: ¿por qué se cuenta otra vez?`) : ''}
                placeholder="Ej.: se ingresó por error" confirmText="Pedir conteo" />
        </div>
    );
}

function FilaDeSala({ sala: s, puedeAjustar, trabajando, onAjustar, onSinAjuste, onOtroConteo }) {
    const corr = efectoDeCorreccion(s);
    const est = corr?.tipo === 'cubierta' ? { texto: 'Corregida', variant: 'success', icon: Scale }
        : corr?.tipo === 'parcial' ? { texto: 'Corregida en parte', variant: 'warning', icon: AlertTriangle }
        : (ESTADO[s.estado] ?? ESTADO.PENDIENTE);
    const final = s.final;
    const pendienteDeAjuste = s.estado === 'DESCUADRE' && corr?.tipo !== 'cubierta';
    const puedeOtroConteo = puedeAjustar && ESTADOS_YA_CONTADOS.includes(s.estado);
    const unidades = (n) => `${formatQty(Math.abs(n))} ${Math.abs(n) === 1 ? 'unidad' : 'unidades'}`;
    return (
        <li className={`py-2 border-b border-divider flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 ${pendienteDeAjuste ? 'sm:col-span-2' : ''}`}>
            <div className="min-w-0">
                <p className="text-body-sm font-bold text-content truncate">{s.sala}</p>
                {final && (
                    <p className="text-label text-content-3 tabular-nums">
                        Contó {enPresentaciones(s.contado_texto, final.contado)} · la existencia decía {enPresentaciones(s.sistema_texto, final.sistema)}
                        {s.diferencia ? ` · ${textoDeDiferencia(s)}` : ''}
                        {s.recontada ? ' · contado dos veces' : ''}
                    </p>
                )}
                {corr && (
                    <p className={`text-label font-bold ${corr.tipo === 'parcial' ? 'text-warning-text' : 'text-success-text'}`}>
                        {corr.tipo === 'cubierta' && `Se corrigió por el cambio de presentación el ${fechaNumerica(corr.at)}.`}
                        {corr.tipo === 'parcial' && `El cambio de presentación corrigió ${unidades(corr.unidades)}. ${corr.resto > 0 ? 'Sobran' : 'Faltan'} ${unidades(corr.resto)} por ajustar.`}
                        {corr.tipo === 'sin_conteo' && `Ya se corrigió por el cambio de presentación el ${fechaNumerica(corr.at)}. El conteo lo confirma.`}
                    </p>
                )}
                {s.nota && <p className="text-label text-content-3">{s.nota}</p>}
            </div>
            <div className="flex items-center gap-2">
                <Badge size="sm" uppercase={false} variant={est.variant} icon={est.icon}>{est.texto}</Badge>
                {pendienteDeAjuste && puedeAjustar && (
                    <>
                        <Button variant="primary" size="sm" icon={Scale} disabled={trabajando} onClick={onAjustar}>Ajustar</Button>
                        <Button variant="ghost" size="sm" disabled={trabajando} onClick={onSinAjuste}>Sin ajuste</Button>
                    </>
                )}
                {puedeOtroConteo && (
                    <Button variant="ghost" size="sm" icon={RotateCcw} disabled={trabajando} onClick={onOtroConteo}
                        title={`Pedir a ${s.sala} que cuente otra vez`}>
                        Otro conteo
                    </Button>
                )}
            </div>
        </li>
    );
}
