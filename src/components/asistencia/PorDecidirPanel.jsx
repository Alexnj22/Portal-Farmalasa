/* Lo que Talento Humano tiene que decidir de la quincena (reglas de pago del
 * 2026-11-23, `utils/reglasDePago.js`):
 *
 *  · los días sin marcas en que no había equipo para marcar: trabajó o faltó;
 *  · las horas de más de cada día: a pago o al banco (CT Art. 169/170). Sin
 *    decidir, la planilla no las paga ni las banca;
 *  · las semanas en que se propone perder el pago del descanso: más de 10 min
 *    tarde en la semana o una ausencia sin justificar (RIT Arts. 25 y 26,
 *    CT Art. 171). Sin confirmar, no descuenta nada.
 *
 * Y desde el 2026-11-23, las marcaciones incompletas: no se deciden acá
 * (se corrigen en la fila de cada persona), pero también frenan el cierre de
 * la quincena (`pendientes_de_quincena` en la base), así que se listan.
 *
 * Y desde el 2026-12-23, las marcas con alerta sin revisar (se revisan acá) y
 * las correcciones de marcación sin resolver (se deciden en su solicitud).
 *
 * Vive en Auditoría de tiempos, que es donde Talento Humano ya revisa la
 * quincena: no es un módulo nuevo. */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Scale } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import Badge from '../common/Badge';
import Notice from '../common/Notice';
import Button from '../common/Button';
import AvatarConEstado from '../common/AvatarConEstado';
import PromptModal from '../common/PromptModal';
import DiasPorDecidir, { TituloDeGrupo } from './DiasPorDecidir';
import { fechaTexto } from '@nucleo/utils/fecha';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import {
    fetchTimesheetsForPeriod, fetchDecisionesDeDescanso, decidirHorasExtra, decidirDescansoSemanal,
    autorizarHorasExtra,
} from '@nucleo/data/payroll';
import {
    semanasConDescansoEnDuda, motivoDelDescanso, lunesDe, domingoDe,
    DECISION_EXTRA, DECISION_DESCANSO,
} from '@nucleo/utils/reglasDePago';
import { agruparMarcasPorDia, fetchAsistenciaPorResolver, marcarMarcajesRevisados } from '@nucleo/data/attendanceAudit';
import { DECISIONES_DEL_DIA, decidirDiasSinMarca, faltaDecidirElDia } from '@nucleo/data/recalculoDeHoras';
import { quienAutorizo, textoDeHorasDeMas } from '@nucleo/utils/textoDeHorasExtra';
import { fmtTimeCSTStr, motivoDeAlerta } from '@nucleo/utils/quincena';
import { ROTULO_MARCA } from '@nucleo/utils/auditoriaDeTiempos';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';

export default function PorDecidirPanel({ desde, hasta, empleados, canEdit, enDemo = false, onCambio = null, onCorregir = null, onRevisadas = null, revisadoPor = null, userId = null, version: versionDeAfuera = 0 }) {
    const navigate = useNavigate();
    const appendAuditLog = useStaff(s => s.appendAuditLog);
    const showToast = useToastStore(s => s.showToast);
    const [dias, setDias] = useState([]);
    const [decisiones, setDecisiones] = useState([]);
    const [porResolver, setPorResolver] = useState({ marcas: [], correcciones: [] });
    const [ocupado, setOcupado] = useState(null);
    const [porAutorizar, setPorAutorizar] = useState(null); // { lista, resolve }
    const [error, setError] = useState(null);

    // Después de cada decisión se vuelve a leer: con `onCambio` la vista sube su
    // `version` y llega por la prop; sin él, la sube el panel.
    const [version, setVersion] = useState(0);
    const cargar = useCallback(() => { if (onCambio) onCambio(); else setVersion(v => v + 1); }, [onCambio]);
    useEffect(() => {
        if (enDemo) return undefined;
        let cancelado = false;
        const lunes = lunesDe(desde);
        Promise.all([fetchTimesheetsForPeriod(lunes, hasta), fetchDecisionesDeDescanso(lunes, hasta), fetchAsistenciaPorResolver(desde, hasta)])
            .then(([ts, dec, res]) => {
                if (cancelado) return;
                const fallo = ts.error || dec.error || res.error;
                if (fallo) { mensajeAmigable(fallo); setError('No se pudo leer lo que falta decidir.'); return; } // avisa a Soporte
                setError(null);
                setDias(ts.data || []);
                setDecisiones(dec.data || []);
                setPorResolver(res.data);
            });
        return () => { cancelado = true; };
    }, [desde, hasta, enDemo, version, versionDeAfuera]);

    const porId = useMemo(() => new Map((empleados || []).map(e => [String(e.id), e])), [empleados]);

    // Sólo las personas que la vista está mostrando (filtro de sucursal).
    const extras = useMemo(() => dias
        .filter(d => String(d.work_date).slice(0, 10) >= desde && Number(d.overtime_hours) > 0 && !d.extra_decision)
        .filter(d => porId.has(String(d.employee_id))), [dias, desde, porId]);
    const incompletas = useMemo(() => dias
        .filter(d => String(d.work_date).slice(0, 10) >= desde && d.status === 'INCOMPLETE' && !faltaDecidirElDia(d))
        .filter(d => porId.has(String(d.employee_id))), [dias, desde, porId]);
    // No marcó y en su sucursal no había equipo: no se sabe si faltó.
    const sinEquipo = useMemo(() => dias
        .filter(d => String(d.work_date).slice(0, 10) >= desde && faltaDecidirElDia(d))
        .filter(d => porId.has(String(d.employee_id))), [dias, desde, porId]);
    // Se ven, pero no cuentan como pendiente: sin autorización no se pagan (RIT Art. 22).
    const sinAutorizar = useMemo(() => dias
        .filter(d => String(d.work_date).slice(0, 10) >= desde && Number(d.extra_sin_autorizar_horas) > 0 && d.status !== 'APPROVED')
        .filter(d => porId.has(String(d.employee_id))), [dias, desde, porId]);
    const semanas = useMemo(() => semanasConDescansoEnDuda(dias, decisiones, { desde, hasta })
        .filter(s => !s.decision && porId.has(String(s.employee_id))), [dias, decisiones, desde, hasta, porId]);

    const porRevisar = useMemo(() => agruparMarcasPorDia(porResolver.marcas.filter(m => porId.has(String(m.employee_id)))), [porResolver, porId]);
    const correcciones = useMemo(() => porResolver.correcciones.filter(c => porId.has(String(c.employee_id))), [porResolver, porId]);

    const revisar = async (g) => {
        setOcupado(`m-${g.clave}`);
        try {
            await marcarMarcajesRevisados(g.marcas, { employeeId: g.employee_id, date: g.dia, revisadoPor });
            showToast('Revisado', g.marcas.length === 1 ? 'La marcación queda revisada.' : `${g.marcas.length} marcaciones quedan revisadas.`, 'success');
            onRevisadas?.(g.marcas.map(m => m.id));
        } catch (e) {
            showToast('No se guardó', mensajeAmigable(e), 'error');
        } finally {
            setOcupado(null);
            cargar();
        }
    };

    const decidirExtra = async (lista, decision) => {
        const { error: e } = await decidirHorasExtra(lista.map(d => d.id), decision);
        if (e) { showToast('No se guardó', mensajeAmigable(e), 'error'); return false; }
        for (const dia of lista) {
            await appendAuditLog('DECIDIR_HORAS_EXTRA', dia.id, {
                employee_id: dia.employee_id, fecha: dia.work_date, horas: dia.overtime_hours, decision,
                regla: 'CT Art. 169/170',
            });
        }
        showToast('Listo', decision === DECISION_EXTRA.PAGO ? 'Esas horas se pagan en la planilla.' : 'Esas horas van al banco de horas.', 'success');
        cargar();
        return true;
    };

    const decidirDia = async (lista, decision) => {
        const { error: e, texto } = await decidirDiasSinMarca(lista, decision);
        if (e) { showToast('No se guardó', mensajeAmigable(e), 'error'); return false; }
        showToast('Listo', texto, 'success');
        cargar();
        return true;
    };

    // El motivo es obligatorio y la base anota quién autorizó.
    const autorizar = async (motivo) => {
        const { lista, resolve } = porAutorizar;
        setPorAutorizar(null);
        const { error: e } = await autorizarHorasExtra(lista.map(d => d.id), motivo);
        if (e) { showToast('No se guardó', mensajeAmigable(e), 'error'); resolve(false); return; }
        showToast('Listo', 'Horas autorizadas. Ahora decide si se pagan o van al banco.', 'success');
        resolve(true);
        cargar();
    };

    const decidirSemana = async (s, decision) => {
        setOcupado(`s-${s.employee_id}-${s.semana}`);
        const { error: e } = await decidirDescansoSemanal({
            employeeId: s.employee_id, semana: s.semana, decision, motivo: s.motivo, minutosTarde: s.minutosTarde,
        });
        setOcupado(null);
        if (e) { showToast('No se guardó', mensajeAmigable(e), 'error'); return; }
        await appendAuditLog('DECIDIR_DESCANSO_SEMANAL', s.employee_id, {
            semana: s.semana, decision, motivo: s.motivo, minutos_tarde: s.minutosTarde,
            regla: 'RIT Arts. 25 y 26, CT Art. 171',
        });
        showToast('Listo', decision === DECISION_DESCANSO.PIERDE ? 'Se descuenta el descanso de esa semana.' : 'La semana queda justificada.', 'success');
        cargar();
    };

    const total = extras.length + semanas.length + incompletas.length + sinEquipo.length + porRevisar.reduce((n, g) => n + g.marcas.length, 0) + correcciones.length;
    if (enDemo || (!error && total === 0 && sinAutorizar.length === 0)) return null;

    const Persona = ({ id }) => {
        const emp = porId.get(String(id));
        return (
            <div className="flex items-center gap-2 min-w-0">
                {emp && <AvatarConEstado emp={emp} px={28} marco="" />}
                <span className="text-label font-bold text-content truncate">{emp ? shortEmployeeName(emp) : '—'}</span>
            </div>
        );
    };

    return (
        <div id="por-decidir" className="bg-warning/10 border border-warning/30 rounded-2xl overflow-hidden scroll-mt-4">
            <div className="px-5 py-3 border-b border-warning/30 flex items-center gap-2">
                <Scale size={14} className="text-warning-text" strokeWidth={2.5} />
                <span className="text-label font-black text-warning-text uppercase tracking-widest">Por decidir</span>
                {total > 0 && <Badge variant="warning" tone="solid" size="sm" uppercase={false}>{total}</Badge>}
            </div>
            {error && <div className="px-5 py-3"><Notice variant="danger">{error}</Notice></div>}

            <DiasPorDecidir dias={sinEquipo} canEdit={canEdit} userId={userId} Persona={Persona}
                titulo="Sin equipo para marcar"
                texto="En su sucursal no había dónde marcar. Di si trabajó o faltó. Si trabajó, cuentan las horas de su turno."
                detalle={d => fechaTexto(d.work_date, { weekday: 'long', day: 'numeric', month: 'long' })}
                acciones={DECISIONES_DEL_DIA} onDecidir={(lista, x) => decidirDia(lista, x.id)} />

            <DiasPorDecidir dias={extras} canEdit={canEdit} userId={userId} Persona={Persona}
                titulo="Horas de más"
                texto="Decide si se pagan con su recargo o van al banco de horas."
                detalle={d => `${textoDeHorasDeMas(d, d.overtime_hours, d.nocturnal_overtime_hours)}${quienAutorizo(d) ? ` · ${quienAutorizo(d)}` : ''}`}
                acciones={[{ id: DECISION_EXTRA.PAGO, label: 'Pagar' }, { id: DECISION_EXTRA.BANCO, label: 'Al banco' }]}
                onDecidir={(lista, x) => decidirExtra(lista, x.id)} />

            <DiasPorDecidir dias={sinAutorizar} canEdit={canEdit} userId={userId} Persona={Persona}
                titulo="Horas sin autorizar"
                texto="No se pagan ni frenan el cierre. Si hicieron falta, autorízalas."
                detalle={d => textoDeHorasDeMas(d, d.extra_sin_autorizar_horas, d.extra_sin_autorizar_nocturna_horas)}
                acciones={[{ id: 'AUTORIZAR', label: 'Autorizar' }]}
                onDecidir={(lista) => new Promise(resolve => setPorAutorizar({ lista, resolve }))} />

            {semanas.length > 0 && (
                <div className="divide-y divide-warning/20 border-t border-warning/20">
                    <div className="px-5 pt-3 pb-2">
                        <TituloDeGrupo titulo="Descanso semanal en duda">
                            Si lo confirmas, se descuenta el pago del descanso de esa semana. Los minutos tarde nunca se descuentan.
                        </TituloDeGrupo>
                    </div>
                    {semanas.map(s => {
                        const busy = ocupado === `s-${s.employee_id}-${s.semana}`;
                        return (
                            <div key={`${s.employee_id}-${s.semana}`} className="px-5 py-3 flex flex-wrap items-center gap-3 justify-between">
                                <div className="flex flex-col gap-0.5 min-w-0">
                                    <Persona id={s.employee_id} />
                                    <span className="text-caption text-content-2">
                                        Semana del {fechaTexto(s.semana, { day: 'numeric', month: 'short' })} al {fechaTexto(domingoDe(s.semana), { day: 'numeric', month: 'short' })} · {motivoDelDescanso(s)}
                                    </span>
                                </div>
                                {canEdit && (
                                    <div className="flex gap-2">
                                        <Button size="sm" variant="secondary" loading={busy} onClick={() => decidirSemana(s, DECISION_DESCANSO.PIERDE)}>
                                            Pierde el descanso
                                        </Button>
                                        <Button size="sm" variant="secondary" disabled={busy} onClick={() => decidirSemana(s, DECISION_DESCANSO.JUSTIFICADO)}>
                                            Justificar
                                        </Button>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
            {porRevisar.length > 0 && (
                <div className="divide-y divide-warning/20 border-t border-warning/20">
                    <div className="px-5 pt-3 pb-2">
                        <TituloDeGrupo titulo="Marcaciones con alerta">
                            Márcalas como revisadas antes de cerrar la quincena. Si una hora está mal, corrígela primero.
                        </TituloDeGrupo>
                    </div>
                    {porRevisar.map(g => {
                        const busy = ocupado === `m-${g.clave}`;
                        return (
                            <div key={g.clave} className="px-5 py-3 flex flex-wrap items-center gap-3 justify-between">
                                <div className="flex flex-col gap-0.5 min-w-0">
                                    <Persona id={g.employee_id} />
                                    <span className="text-caption text-content-2">
                                        {fechaTexto(g.dia, { weekday: 'long', day: 'numeric', month: 'long' })}
                                    </span>
                                    {g.marcas.map(m => (
                                        <span key={m.id} className="text-caption text-content-2">
                                            {ROTULO_MARCA[m.type] || m.type} {fmtTimeCSTStr(m.timestamp)} · {motivoDeAlerta(m)}
                                        </span>
                                    ))}
                                </div>
                                {canEdit && (
                                    <div className="flex gap-2">
                                        <Button size="sm" variant="secondary" loading={busy} onClick={() => revisar(g)}>
                                            Revisado
                                        </Button>
                                        {onCorregir && (
                                            <Button size="sm" variant="secondary" disabled={busy} onClick={() => onCorregir(g.employee_id, g.dia)}>Corregir</Button>
                                        )}
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
            {correcciones.length > 0 && (
                <div className="divide-y divide-warning/20 border-t border-warning/20">
                    <div className="px-5 pt-3 pb-2">
                        <TituloDeGrupo titulo="Correcciones sin resolver">
                            Apruébalas o recházalas en su solicitud.
                        </TituloDeGrupo>
                    </div>
                    {correcciones.map(c => (
                        <div key={c.id} className="px-5 py-3 flex flex-wrap items-center gap-3 justify-between">
                            <div className="flex flex-col gap-0.5 min-w-0">
                                <Persona id={c.employee_id} />
                                <span className="text-caption text-content-2">
                                    {fechaTexto(c.dia, { weekday: 'long', day: 'numeric', month: 'long' })} · {c.marca || 'Marcación'} {[c.hora_antes, c.hora_despues].filter(Boolean).join(' → ')}
                                    {c.espera_al_jefe && ' · Espera a su jefe de sucursal'}
                                </span>
                            </div>
                            <Button size="sm" variant="secondary" onClick={() => navigate(`/solicitudes-personales?solicitud=${c.id}`)}>Ver solicitud</Button>
                        </div>
                    ))}
                </div>
            )}
            {incompletas.length > 0 && (
                <div className="divide-y divide-warning/20 border-t border-warning/20">
                    <div className="px-5 pt-3 pb-2">
                        <TituloDeGrupo titulo="Marcación incompleta">
                            Corrígela: mientras quede una, la quincena no se cierra.
                        </TituloDeGrupo>
                    </div>
                    {incompletas.map(d => (
                        <div key={d.id} className="px-5 py-3 flex flex-wrap items-center gap-3 justify-between">
                            <div className="flex flex-col gap-0.5 min-w-0">
                                <Persona id={d.employee_id} />
                                <span className="text-caption text-content-2">
                                    {fechaTexto(d.work_date, { weekday: 'long', day: 'numeric', month: 'long' })}
                                </span>
                            </div>
                            {canEdit && onCorregir && (
                                <Button size="sm" variant="secondary" onClick={() => onCorregir(d.employee_id, String(d.work_date).slice(0, 10))}>Corregir</Button>
                            )}
                        </div>
                    ))}
                </div>
            )}
            <PromptModal isOpen={!!porAutorizar} required title="Autorizar horas extra"
                message="El motivo queda guardado con tu nombre." placeholder="Motivo" confirmText="Autorizar"
                onClose={() => { porAutorizar?.resolve(false); setPorAutorizar(null); }} onConfirm={t => autorizar(t.trim())} />
        </div>
    );
}
