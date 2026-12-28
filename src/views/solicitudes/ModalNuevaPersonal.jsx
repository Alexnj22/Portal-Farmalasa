import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import useBorrador from '@nucleo/hooks/useBorrador';
import {
    Palmtree, FileText, RefreshCw, DollarSign, FileCheck, Stethoscope, Coffee,
    ClipboardList, Send, X, AlertCircle, AlertTriangle, Info, Clock, CalendarDays,
    XCircle, User,
} from 'lucide-react';
import LiquidModal from '../../components/common/LiquidModal';
import Button from '../../components/common/Button';
import AvisoDeFalta from '../../components/common/AvisoDeFalta';
import { irAlCampo } from '../../plataforma/irAlCampo';
import Badge from '../../components/common/Badge';
import Notice from '../../components/common/Notice';
import LiquidSelect from '../../components/common/LiquidSelect';
import LiquidDatePicker from '../../components/common/LiquidDatePicker';
import RangeDatePicker from '../../components/common/RangeDatePicker';
import PortalInput from '../../components/common/PortalInput';
import PortalTextarea from '../../components/common/PortalTextarea';
import SegmentedControl from '../../components/common/SegmentedControl';
import FileField from '../../components/common/FileField';
import { useStaffStore } from '@nucleo/store/staffStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { useToastStore } from '@nucleo/store/toastStore';
import {
    CERT_TYPES, TIPOS_PERSONALES, antiguedadDe, choqueEnDia as choqueEnDiaDe, choqueEnRango as choqueEnRangoDe,
    companeroNoDisponible, diasDe, faltaParaEnviar, finDeIncapacidad, incapacidadesVigentes, periodoDe,
} from '@nucleo/utils/solicitudPersonal';
import { REQUEST_TYPES } from '@nucleo/store/slices/requestsSlice';
import { fetchEmployeeEventsByTypes } from '@nucleo/data/employeeSelfService';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { rotuloCampo } from '@nucleo/utils/rotuloDeCampo';
import { useAuth } from '@nucleo/context/AuthContext';
import { motivoDelDia, textoDelDia } from '@nucleo/utils/cambioDeTurno';
import { useTurnosDelCambio } from '@nucleo/hooks/useCambioDeTurno';
import { asuetosDeSucursal } from '@nucleo/utils/asuetos';
import { diaSV, fechaTexto, hoySV } from '@nucleo/utils/fecha';
import { formatMoney } from '@nucleo/utils/formatNumber';

/**
 * El formulario de una solicitud personal, en un modal.
 *
 * ── De dónde sale ─────────────────────────────────────────────────────────
 * Era el panel izquierdo de «Mis Solicitudes», fijo a media pantalla, y al
 * fusionarse las dos rutas no podía seguir siéndolo: en la vista unificada el
 * espacio es de la LISTA, y un formulario que ocupa 450px permanentes se los
 * quita aunque no se esté escribiendo nada.
 *
 * Lo que se mudó tal cual —y es lo que hay que cuidar al tocarlo, porque cada
 * una nació de un caso real y ninguna da error cuando falta:
 *
 *   · la antigüedad («faltan 43 días para cumplir 1 año»), que decide si se
 *     puede pedir vacaciones;
 *   · el choque con una incapacidad aprobada, que bloquea permiso, cambio de
 *     turno y otra incapacidad — con comparación ESTRICTA en el rango, para que
 *     una incapacidad pueda empezar el día que termina la anterior;
 *   · la boleta del ISSS obligatoria desde el día 4;
 *   · el turno de cada uno en la fecha del cambio, y si el compañero está
 *     incapacitado, de permiso o de vacaciones ese día.
 *
 * ── Y lo que se agregó ────────────────────────────────────────────────────
 *   · **A nombre de quién.** Antes eran dos formularios: éste sólo sabía
 *     mandar las propias, y Talento Humano tenía otro —cuatro campos— para
 *     mandar la de un empleado. El de RRHH no tenía NINGUNA de las guardas de
 *     arriba: se podían aprobar vacaciones a alguien con nueve meses de
 *     antigüedad. Ahora es el mismo formulario y el empleado es un campo.
 *   · **El resumen vive en el encabezado** y se arma solo. Es la única línea
 *     que no se va con el scroll, y dice exactamente lo que se va a mandar.
 *   · **Horas Extra** tenía tipo pero no formulario: se mandaba con una fecha
 *     suelta y sin cuántas horas eran. Ahora pide las dos cosas.
 *   · **Ya tenés una pendiente de este tipo**, para cualquier tipo. Antes sólo
 *     lo miraba vacaciones.
 */

// Los siete tipos que hablan de una PERSONA. Los operativos —descartes,
// cargas, traslados, facturación— no entran acá: son de la sala y tienen su
// propia pantalla, que es todo el sentido de que sean dos ámbitos.
const TIPOS = [
    { key: 'VACATION',     icon: Palmtree,    label: 'Vacaciones'   },
    { key: 'PERMIT',       icon: FileText,    label: 'Permiso'      },
    { key: 'DISABILITY',   icon: Stethoscope, label: 'Incapacidad'  },
    { key: 'SHIFT_CHANGE', icon: RefreshCw,   label: 'Cambio Turno' },
    { key: 'ADVANCE',      icon: DollarSign,  label: 'Anticipo'     },
    { key: 'CERTIFICATE',  icon: FileCheck,   label: 'Constancia'   },
    { key: 'OVERTIME',     icon: Coffee,      label: 'Horas extra'  },
];


const fmtCorto = (d) => d
    ? fechaTexto(d, { day: '2-digit', month: 'short' })
    : '';
const fmtLargo = (d) => d
    ? fechaTexto(d, { day: '2-digit', month: 'short', year: 'numeric' })
    : '';

/** Días de un rango, contando los dos extremos. */

/** El rótulo de un período de incapacidad, para los avisos. */
const periodo = periodoDe;

export default function ModalNuevaPersonal({
    open = true,
    onClose,
    // A nombre de quién nace la solicitud. Con `puedeElegirEmpleado` el campo
    // se ofrece; sin él, es de quien la manda y no hay nada que elegir.
    sujetoId,
    puedeElegirEmpleado = false,
    // Qué se puede pedir desde esta pantalla (claves de `TIPOS`).
    tipos = TIPOS_PERSONALES,
    // Todo lo que ya tiene la vista — se pasa en vez de volver a pedirlo: son
    // las mismas filas que la lista de atrás está mostrando.
    empleados = [],
    solicitudes = [],
    holidays: todosLosAsuetos = [],
    onEnviado,
}) {
    const createRequest        = useStaffStore(s => s.createRequest);
    const uploadFileToStorage  = useStaffStore(s => s.uploadFileToStorage);

    const [empleadoId, setEmpleadoId] = useState(String(sujetoId ?? ''));
    const [tipo,       setTipo]       = useState('VACATION');
    const [payload,    setPayload]    = useState({});
    const [nota,       setNota]       = useState('');
    const [archivo,    setArchivo]    = useState(null);
    const [error,      setError]      = useState('');
    const [enviando,   setEnviando]   = useState(false);
    // El picker de días de permiso se remonta para volver a quedar vacío: es un
    // campo de "agregar", no de "elegir", así que conservar el último valor
    // impediría agregar dos veces el mismo día por error… y también volver a
    // agregarlo después de quitarlo.
    const [permPickerKey, setPermPickerKey] = useState(0);
    const [tipoAbierto,   setTipoAbierto]   = useState(true);

    /* ── La solicitud se guarda sola mientras se escribe ────────────────────
     *
     * Una solicitud de vacaciones o de permiso lleva fechas, un motivo escrito
     * y a veces un archivo. La sesión de los cargos de sala se cierra sola a
     * los 5 minutos, y hasta ahora todo eso se perdía sin dejar rastro.
     *
     * **El archivo NO entra**: un `File` no se puede serializar, y guardar su
     * nombre sin el contenido sería prometer algo que al recuperar no está.
     * Vuelve a adjuntarse, que es un clic. */
    const { recuperado, descartar } = useBorrador(
        'solicitud_personal', { empleadoId, tipo, payload, nota }, { activo: open },
    );

    // Se repone al ABRIR: el modal nace vacío, así que no hay nada que pisar.
    //
    // El pestillo es un `ref` y no estado: no se pinta, y como estado dispararía
    // un render de más por apertura además de caer bajo
    // `react-hooks/set-state-in-effect`.
    const repuesto = useRef(false);
    useEffect(() => {
        if (!open) { repuesto.current = false; return; }
        if (repuesto.current || !recuperado) return;
        repuesto.current = true;
        // El sujeto lo puede fijar quien abre el modal (`sujetoId`): en ese caso
        // manda él, no el borrador — si no, abrir la solicitud de una persona
        // podría repoblarla con OTRA.
        // Repone el formulario UNA vez al abrir. No hay cascada: el pestillo
        // `repuesto` ya se cerró arriba, así que la segunda pasada sale antes.
        /* eslint-disable react-hooks/set-state-in-effect */
        if (!sujetoId && recuperado.empleadoId) setEmpleadoId(recuperado.empleadoId);
        // Un borrador de otra persona, o de un tipo que aquí no se pide, no se repone.
        if (!puedeElegirEmpleado && recuperado.empleadoId && String(recuperado.empleadoId) !== String(sujetoId)) return;
        if (recuperado.tipo && !tipos.includes(recuperado.tipo)) return;
        if (recuperado.tipo) setTipo(recuperado.tipo);
        if (recuperado.payload) setPayload(recuperado.payload);
        if (recuperado.nota) setNota(recuperado.nota);
        /* eslint-enable react-hooks/set-state-in-effect */
    }, [open, recuperado, sujetoId, tipos, puedeElegirEmpleado]);

    const sujeto = useMemo(
        () => (empleados || []).find(e => String(e.id) === String(empleadoId)) ?? null,
        [empleados, empleadoId]);
    // Una fiesta patronal sólo cuenta para la gente de su sucursal.
    const holidays = useMemo(
        () => asuetosDeSucursal(todosLosAsuetos, sujeto?.branch_id ?? sujeto?.branchId),
        [todosLosAsuetos, sujeto]);

    const opcionesEmpleado = useMemo(() =>
        (empleados || [])
            .filter(e => e.status !== 'INACTIVO')
            .map(e => ({ value: String(e.id), label: e.name }))
    , [empleados]);

    // Las del sujeto, que son las que deciden sus guardas. Con el formulario
    // viejo de RRHH esto no existía: se mandaba la solicitud sin mirar si la
    // persona ya tenía vacaciones aprobadas o una incapacidad encima.
    const suyas = useMemo(
        () => (solicitudes || []).filter(r => String(r.employee_id) === String(empleadoId)),
        [solicitudes, empleadoId]);

    // ── Antigüedad y ventana de vacaciones ───────────────────────────────────
    const antiguedad = useMemo(() => antiguedadDe(sujeto?.hireDate), [sujeto]);

    const vacacionExistente = useMemo(() => ({
        aprobada:  suyas.find(r => r.type === 'VACATION' && r.status === 'APPROVED'),
        pendiente: suyas.find(r => r.type === 'VACATION' && r.status === 'PENDING'),
    }), [suyas]);

    /* Una pendiente del mismo tipo. No bloquea —puede haber dos permisos en
     * curso— pero se dice: mandar la misma solicitud dos veces por no acordarse
     * es el error más barato de evitar de todos los que hay acá. */
    const pendienteDelTipo = useMemo(
        () => suyas.find(r => r.type === tipo && r.status === 'PENDING') ?? null,
        [suyas, tipo]);

    // Incapacidades aprobadas todavía vigentes (no se bloquean días ya pasados).
    const incapacidades = useMemo(() => incapacidadesVigentes(suyas, hoySV()), [suyas]);

    const choqueEnDia = useCallback((fecha) => choqueEnDiaDe(incapacidades, fecha), [incapacidades]);

    /* Estricta (`<`, `>`) a propósito: una incapacidad puede empezar el mismo
     * día que termina la anterior — es una extensión médica, no un solape. */
    const choqueEnRango = useCallback((desde, hasta) => choqueEnRangoDe(incapacidades, desde, hasta), [incapacidades]);

    // ── Cambio de turno ──────────────────────────────────────────────────────
    const companeros = useMemo(() =>
        (empleados || []).filter(e =>
            String(e.branch_id ?? e.branchId) === String(sujeto?.branch_id ?? sujeto?.branchId) &&
            String(e.id) !== String(empleadoId) &&
            e.status === 'ACTIVO')
    , [empleados, sujeto, empleadoId]);

    const companero = useMemo(
        () => empleados?.find(e => String(e.id) === String(payload.targetEmployeeId)) ?? null,
        [empleados, payload.targetEmployeeId]);

    // Del horario publicado de la semana elegida, no de la de hoy.
    const turnos = useStaffStore(s => s.shifts);
    const delCambio = useTurnosDelCambio({ empleadoId, companeroId: tipo === 'SHIFT_CHANGE' ? payload.targetEmployeeId : null, fecha: payload.date, turnos });
    const { user } = useAuth();
    const diaSinCambio = motivoDelDia(delCambio.data, {
        nombrePropio: shortEmployeeName(sujeto), nombreCompanero: shortEmployeeName(companero),
        esPropia: String(user?.id ?? '') === String(empleadoId),
    });

    // Si el compañero está incapacitado / de permiso / de vacaciones ese día.
    const [companeroOcupado, setCompaneroOcupado] = useState(null);
    const [companeroSinLeer, setCompaneroSinLeer] = useState(false);
    useEffect(() => {
        if (!payload.targetEmployeeId || !payload.date) { setCompaneroOcupado(null); setCompaneroSinLeer(false); return; } // eslint-disable-line react-hooks/set-state-in-effect -- limpia antes de volver a preguntar por otro compañero/fecha
        let cancelado = false;
        fetchEmployeeEventsByTypes(payload.targetEmployeeId).then(({ data, error }) => {
            if (cancelado) return;
            if (error) mensajeAmigable(error); // avisa a Soporte
            setCompaneroSinLeer(!!error);
            if (!data?.length) { setCompaneroOcupado(null); return; }
            setCompaneroOcupado(companeroNoDisponible(data, payload.date));
        });
        return () => { cancelado = true; };
    }, [payload.targetEmployeeId, payload.date]);

    // ── Guardas que apagan el botón ──────────────────────────────────────────
    const diasIncapacidad = Number(payload.days) || 0;
    const finIncapacidad = useMemo(() => finDeIncapacidad(payload.startDate, diasIncapacidad), [payload.startDate, diasIncapacidad]);

    const necesitaISSS = tipo === 'DISABILITY' && diasIncapacidad > 3;
    const solapeISSS   = tipo === 'DISABILITY' && finIncapacidad
        ? choqueEnRango(payload.startDate, finIncapacidad) : null;

    const bloqueadoPorIncapacidad = useMemo(() => {
        if (tipo === 'PERMIT')       return (payload.permissionDates || []).some(d => choqueEnDia(d));
        if (tipo === 'SHIFT_CHANGE') return payload.date ? !!choqueEnDia(payload.date) : false;
        if (tipo === 'DISABILITY')   return !!solapeISSS;
        return false;
    }, [tipo, payload, choqueEnDia, solapeISSS]);

    // ── Lo que falta, ANTES de tocar Enviar (2026-11-14) ─────────────────────
    // Las reglas viven en el núcleo (`faltaParaEnviar`, la misma de la app).
    // Antes el motivo salía recién después de un envío fallido, en un aviso
    // arriba del cuerpo; ahora va al lado del botón y lleva al campo. Los
    // campos `monto`/`horas`/`dias` ya tenían su `name` propio.
    const queFalta = useMemo(() => {
        const f = faltaParaEnviar({
            empleadoId, tipo, payload, nota, antiguedad,
            vacacionAprobada: !!vacacionExistente.aprobada,
            incapacidades, companeroOcupado, diaSinCambio,
        });
        if (!f) return null;
        const enPantalla = { monto: 'sol-monto', horas: 'sol-horas', dias: 'sol-dias' }[f.campo] ?? f.campo;
        // Un campo que no está dibujado no es a donde llevar.
        const sinCampo = (f.campo === 'empleado' && !puedeElegirEmpleado)
            || (f.campo === 'periodo' && (!antiguedad?.habilitado || vacacionExistente.aprobada));
        return { texto: f.texto, campo: sinCampo ? null : enPantalla };
    }, [empleadoId, tipo, payload, nota, antiguedad, vacacionExistente, incapacidades, companeroOcupado, diaSinCambio, puedeElegirEmpleado]);

    // ── El resumen del encabezado ────────────────────────────────────────────
    // Lo que se va a mandar, en una línea, siempre a la vista. No es adorno: el
    // cuerpo scrollea y las fechas quedan arriba, así que al llegar al botón de
    // enviar ya no se ven.
    const resumen = useMemo(() => {
        const nombre = REQUEST_TYPES[tipo]?.label ?? tipo;
        if (tipo === 'VACATION' && payload.startDate && payload.endDate) {
            const n = diasDe(payload.startDate, payload.endDate);
            return `${nombre} · ${fmtCorto(payload.startDate)} — ${fmtCorto(payload.endDate)} · ${n} día${n === 1 ? '' : 's'}`;
        }
        if (tipo === 'PERMIT') {
            const n = (payload.permissionDates || []).length;
            return n ? `${nombre} · ${n} día${n === 1 ? '' : 's'}` : nombre;
        }
        if (tipo === 'DISABILITY' && payload.startDate && diasIncapacidad >= 1) {
            return `${nombre} · ${fmtCorto(payload.startDate)} — ${fmtCorto(finIncapacidad)} · ${diasIncapacidad} día${diasIncapacidad === 1 ? '' : 's'}`;
        }
        if (tipo === 'SHIFT_CHANGE' && payload.date && companero) {
            return `${nombre} · ${fmtCorto(payload.date)} · con ${shortEmployeeName(companero)}`;
        }
        if (tipo === 'ADVANCE' && payload.amount) {
            return `${nombre} · ${formatMoney(payload.amount)}`;
        }
        if (tipo === 'CERTIFICATE' && payload.certificateType) {
            return CERT_TYPES.find(c => c.key === payload.certificateType)?.label ?? nombre;
        }
        if (tipo === 'OVERTIME' && payload.date) {
            return payload.hours
                ? `${nombre} · ${fmtCorto(payload.date)} · ${payload.hours} h`
                : `${nombre} · ${fmtCorto(payload.date)}`;
        }
        return nombre;
    }, [tipo, payload, diasIncapacidad, finIncapacidad, companero]);

    const cambiarTipo = (k) => {
        setTipo(k);
        setPayload({});
        setError('');
        setArchivo(null);
        setPermPickerKey(0);
        setTipoAbierto(false);
    };

    const agregarDiaPermiso = (fecha) => {
        if (!fecha) return;
        const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
        if (new Date(fecha + 'T12:00:00') < hoy) return;
        const choque = choqueEnDia(fecha);
        if (choque) {
            setError(`Hay una incapacidad del ${periodo(choque)} . Esos días no se puede pedir permiso.`);
            return;
        }
        setPayload(prev => {
            const ya = prev.permissionDates || [];
            return ya.includes(fecha) ? prev : { ...prev, permissionDates: [...ya, fecha].sort() };
        });
        setPermPickerKey(k => k + 1);
    };

    const quitarDiaPermiso = (fecha) => setPayload(prev => ({
        ...prev,
        permissionDates: (prev.permissionDates || []).filter(d => d !== fecha),
    }));

    const enviar = async (e) => {
        e?.preventDefault();
        setError('');

        // Las reglas viven en el núcleo (`utils/solicitudPersonal`): la app
        // pregunta lo mismo y no puede dejar pedir lo que acá se frena. El
        // motivo ya está escrito al lado del botón: tocarlo lleva al campo.
        if (queFalta) {
            if (queFalta.campo) irAlCampo(queFalta.campo);
            else setError(queFalta.texto);
            return;
        }

        setEnviando(true);

        const final = { ...payload };
        if (tipo === 'DISABILITY') {
            final.endDate = finIncapacidad;
            if (archivo) {
                // `solicitudes/<id>/` y ya no `disability/` a secas. La ruta
                // vieja no llevaba el id de nadie, así que desde que las
                // policies del bucket miran la ruta (2026-09-03) ese adjunto
                // sólo lo podía abrir quien administra solicitudes — nunca la
                // persona que lo subió, que es de quien es la incapacidad.
                let url;
                try {
                    url = await uploadFileToStorage(archivo, 'documents', `solicitudes/${empleadoId}`);
                } catch (err) {
                    setEnviando(false);
                    useToastStore.getState().showToast('No se subió el documento', mensajeAmigable(err, 'Intenta de nuevo.'), 'error');
                    return;
                }
                if (url) final.docUrl = url;
                final.docName = archivo.name;
            }
        }

        const ok = await createRequest(empleadoId, tipo, final, nota.trim());
        setEnviando(false);
        if (ok) {
            useToastStore.getState().showToast(
                'Enviada', `Solicitud de ${REQUEST_TYPES[tipo]?.label} registrada.`, 'success');
            descartar();   // se envió de verdad: el borrador ya no sirve
            onEnviado?.();
            onClose?.();
        } else {
            setError('No se pudo crear la solicitud. Intenta de nuevo.');
        }
    };

    // ── El detalle de cada tipo ──────────────────────────────────────────────
    const detalle = () => {
        if (tipo === 'VACATION') {
            const hayRango = payload.startDate && payload.endDate;
            return (
                <div className="space-y-3">
                    {antiguedad && (
                        <div className={`flex items-center gap-2 px-3 py-2.5 rounded-2xl border text-label font-bold ${
                            antiguedad.habilitado
                                ? 'bg-success/10 border-success/30 text-success-text'
                                : 'bg-warning/10 border-warning/30 text-warning-text'}`}>
                            <Clock size={13} className="flex-shrink-0" strokeWidth={2.5} />
                            {antiguedad.habilitado
                                ? <span>En la empresa hace <strong>{antiguedad.anios} año{antiguedad.anios !== 1 ? 's' : ''}{antiguedad.meses > 0 ? ` y ${antiguedad.meses} mes${antiguedad.meses !== 1 ? 'es' : ''}` : ''}</strong></span>
                                : <span>Faltan <strong>{antiguedad.faltan} día{antiguedad.faltan !== 1 ? 's' : ''}</strong> para cumplir 1 año · Ingreso: {fmtLargo(antiguedad.ingreso)}</span>}
                        </div>
                    )}

                    {!sujeto?.hireDate && empleadoId && (
                        <Notice variant="warning" icon={AlertTriangle}>
                            No tiene fecha de ingreso en el expediente, así que no se puede saber su antigüedad.
                        </Notice>
                    )}

                    {vacacionExistente.aprobada && (() => {
                        const m = typeof vacacionExistente.aprobada.metadata === 'object' ? vacacionExistente.aprobada.metadata : {};
                        return (
                            <div className="flex items-start gap-2 px-3 py-2.5 rounded-2xl bg-warning/10 border border-warning/30 text-label font-bold text-warning-text">
                                <AlertTriangle size={13} className="flex-shrink-0 mt-0.5" strokeWidth={2.5} />
                                <span>Ya hay vacaciones aprobadas{m.startDate ? ` del ${fmtLargo(m.startDate)} al ${fmtLargo(m.endDate)}` : ''}. No se puede pedir otra.</span>
                            </div>
                        );
                    })()}

                    {!vacacionExistente.aprobada && vacacionExistente.pendiente && (() => {
                        const m = typeof vacacionExistente.pendiente.metadata === 'object' ? vacacionExistente.pendiente.metadata : {};
                        return (
                            <div className="flex items-start gap-2 px-3 py-2.5 rounded-2xl bg-brand/8 border border-brand/20 text-label font-bold text-brand-text">
                                <Info size={13} className="flex-shrink-0 mt-0.5" strokeWidth={2.5} />
                                <span>Hay vacaciones en revisión{m.startDate ? ` — ${fmtLargo(m.startDate)} al ${fmtLargo(m.endDate)}` : ''}.</span>
                            </div>
                        );
                    })()}

                    {!vacacionExistente.aprobada && antiguedad?.habilitado && (
                        <>
                            <div data-campo="periodo">
                                <div className="flex items-center justify-between mb-1.5">
                                    <label className={rotuloCampo('text-content-3')}>
                                        Período de Vacaciones
                                    </label>
                                    {hayRango && (
                                        <Button variant="ghost" icon={X}
                                            onClick={() => setPayload(p => ({ ...p, startDate: '', endDate: '' }))}>Limpiar</Button>
                                    )}
                                </div>
                                <RangeDatePicker
                                    startDate={payload.startDate || ''} endDate={payload.endDate || ''}
                                    onRangeChange={(s, e) => setPayload(p => ({ ...p, startDate: s, endDate: e }))}
                                    holidays={holidays} defaultDays={15} label="vacaciones"
                                />
                            </div>
                            <div className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-surface-card-hover border border-divider text-caption font-bold text-content-3">
                                <CalendarDays size={11} strokeWidth={2} />
                                {antiguedad.enVentana
                                    ? <>Ventana disponible: {fmtLargo(antiguedad.inicioVentana)} — {fmtLargo(antiguedad.finVentana)}</>
                                    : <>Próximo período disponible desde {fmtLargo(antiguedad.proxAniv)}</>}
                            </div>
                        </>
                    )}
                </div>
            );
        }

        if (tipo === 'PERMIT') {
            const dias = payload.permissionDates || [];
            return (
                <div className="space-y-3">
                    {incapacidades.length > 0 && (
                        <div className="flex items-start gap-2 px-3 py-2.5 rounded-2xl bg-warning/10 border border-warning/30">
                            <AlertTriangle size={13} className="text-warning flex-shrink-0 mt-0.5" strokeWidth={2.5} />
                            <div>
                                <p className="text-caption font-black text-warning-text uppercase tracking-widest">Incapacidad activa</p>
                                <p className="text-label font-medium text-warning-text leading-snug">
                                    {incapacidades.map(periodo).join(', ')} — los días cubiertos no están disponibles.
                                </p>
                            </div>
                        </div>
                    )}
                    <div data-campo="permiso">
                        <label className={rotuloCampo('text-content-3')}><span className="flex items-center gap-1.5"><CalendarDays size={11} strokeWidth={2.5} className="text-chart-3-text" />
                            Días de Permiso
                            {dias.length > 0 && <span className="text-content-3 normal-case tracking-normal font-bold">· {dias.length}</span>}</span></label>
                        <LiquidDatePicker key={permPickerKey} value="" onChange={agregarDiaPermiso} holidays={holidays} />
                    </div>
                    {dias.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                            {dias.map(d => (
                                <Badge key={d} variant="chart-3" uppercase={false}>
                                    {fechaTexto(d, { day: '2-digit', month: 'short' })}
                                    <Button variant="ghost" icon={XCircle} iconOnly
                                        aria-label={`Quitar ${fmtCorto(d)}`}
                                        onClick={() => quitarDiaPermiso(d)} />
                                </Badge>
                            ))}
                        </div>
                    )}
                </div>
            );
        }

        if (tipo === 'SHIFT_CHANGE') {
            const hayTurnos = payload.targetEmployeeId && payload.date;
            return (
                <div className="space-y-3">
                    <div data-campo="companero">
                        <label className={rotuloCampo('text-content-3')}>
                            Compañero de intercambio
                        </label>
                        <LiquidSelect
                            value={payload.targetEmployeeId || ''}
                            onChange={v => setPayload(p => ({ ...p, targetEmployeeId: v }))}
                            placeholder="Seleccionar compañero..."
                            options={companeros.map(e => ({ value: String(e.id), label: `${e.name} — ${e.role || 'Empleado'}` }))}
                        />
                        {companeros.length === 0 && (
                            <p className="text-label text-content-3 mt-1.5 ml-1">
                                No hay otros compañeros activos en la misma sucursal.
                            </p>
                        )}
                    </div>
                    <div data-campo="fecha">
                        <label className={rotuloCampo('text-content-3')}><span className="flex items-center gap-1.5"><CalendarDays size={11} strokeWidth={2.5} className="text-chart-9" />
                            Fecha del cambio</span></label>
                        <LiquidDatePicker value={payload.date || ''}
                            onChange={v => setPayload(p => ({ ...p, date: v }))} holidays={holidays} />
                    </div>

                    {payload.date && choqueEnDia(payload.date) && (
                        <div className="flex items-center gap-2 px-3 py-2.5 rounded-2xl bg-danger/10 border border-danger/30 text-label font-bold text-danger-text">
                            <AlertTriangle size={13} className="flex-shrink-0" strokeWidth={2.5} />
                            Hay una incapacidad ese día ({periodo(choqueEnDia(payload.date))}). No se puede cambiar el turno.
                        </div>
                    )}
                    {companeroSinLeer && (
                        <Notice variant="warning">No se pudo revisar si esa persona está libre ese día. Confírmalo antes de enviar.</Notice>
                    )}
                    {companeroOcupado && (
                        <div className="flex items-center gap-2 px-3 py-2.5 rounded-2xl bg-danger/10 border border-danger/30 text-label font-bold text-danger-text">
                            <AlertTriangle size={13} className="flex-shrink-0" strokeWidth={2.5} />
                            {companero ? shortEmployeeName(companero) : 'El compañero'} está {companeroOcupado.motivo} ese día. No puede hacer el cambio.
                        </div>
                    )}

                    {hayTurnos && !companeroOcupado && delCambio.sinLeer && (
                        <Notice variant="warning" action={<Button variant="secondary" size="sm" onClick={delCambio.reintentar}>Volver a intentar</Button>}>
                            No se pudieron ver los turnos de ese día.
                        </Notice>
                    )}
                    {hayTurnos && !companeroOcupado && delCambio.data && (
                        <div className="grid grid-cols-2 gap-2">
                            <div data-surface="card" className="p-3">
                                <p className="text-micro font-black text-content-2 uppercase tracking-widest mb-1">Turno ese día</p>
                                <p className="text-body-sm font-black text-content-2">{textoDelDia(delCambio.data.propio)}</p>
                            </div>
                            <div className="bg-chart-9/10 border border-chart-9/20 rounded-2xl p-3">
                                <p className="text-micro font-black text-chart-9-text uppercase tracking-widest mb-1">
                                    Turno de {companero ? shortEmployeeName(companero) : 'compañero'}
                                </p>
                                <p className="text-body-sm font-black text-chart-9-text">{textoDelDia(delCambio.data.companero)}</p>
                            </div>
                        </div>
                    )}
                </div>
            );
        }

        if (tipo === 'ADVANCE') {
            return (
                <PortalInput
                    label="Monto solicitado" name="sol-monto" prefix="$"
                    inputMode="decimal" maskType="DECIMAL"
                    value={payload.amount || ''}
                    onChange={e => setPayload(p => ({ ...p, amount: e.target.value }))}
                    placeholder="0.00"
                />
            );
        }

        if (tipo === 'CERTIFICATE') {
            return (
                <div data-campo="constancia">
                    <label className={rotuloCampo('text-content-3')}>
                        Tipo de Constancia
                    </label>
                    <LiquidSelect
                        value={payload.certificateType || ''}
                        onChange={v => setPayload(p => ({ ...p, certificateType: v }))}
                        placeholder="Seleccionar tipo de constancia..."
                        options={CERT_TYPES.map(c => ({ value: c.key, label: c.label }))}
                    />
                    {payload.certificateType && (
                        <p className="text-label text-content-3 mt-1.5 ml-1">
                            {CERT_TYPES.find(c => c.key === payload.certificateType)?.desc}
                        </p>
                    )}
                </div>
            );
        }

        /* Horas Extra no tenía formulario: el tipo existía y se mandaba con una
         * fecha suelta, sin cuántas horas eran — o sea que quien la aprobaba no
         * tenía el dato que define la solicitud. */
        if (tipo === 'OVERTIME') {
            return (
                <div className="grid grid-cols-2 gap-3">
                    <div data-campo="fecha">
                        <label className={rotuloCampo('text-content-3')}>
                            Fecha
                        </label>
                        <LiquidDatePicker value={payload.date || ''}
                            onChange={v => setPayload(p => ({ ...p, date: v }))} holidays={holidays} />
                    </div>
                    <PortalInput
                        label="Cantidad de horas" name="sol-horas"
                        type="number" min="1" max="12" step="1"
                        value={payload.hours || ''}
                        onChange={e => setPayload(p => ({ ...p, hours: e.target.value }))}
                        placeholder="Ej. 3"
                    />
                </div>
            );
        }

        if (tipo === 'DISABILITY') {
            return (
                <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-3">
                        <div data-campo="inicio">
                            <label className={rotuloCampo('text-content-3')}>
                                Primer día
                            </label>
                            <LiquidDatePicker value={payload.startDate || ''}
                                onChange={v => setPayload(p => ({ ...p, startDate: v }))}
                                holidays={holidays} />
                        </div>
                        <PortalInput
                            label="Cantidad de días" name="sol-dias"
                            type="number" min="1" max="365"
                            value={payload.days || ''}
                            onChange={e => setPayload(p => ({ ...p, days: e.target.value }))}
                            placeholder="Ej. 3"
                        />
                    </div>

                    {finIncapacidad && (
                        <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-full border bg-danger/10 border-danger/30 text-danger-text w-fit text-caption font-black uppercase tracking-widest">
                            <Stethoscope size={11} className="text-danger flex-shrink-0" strokeWidth={2.5} />
                            <span>Hasta {fechaTexto(finIncapacidad, { weekday: 'short', day: '2-digit', month: 'short' })}</span>
                        </div>
                    )}

                    {solapeISSS && (
                        <Notice variant="danger" icon={AlertTriangle}>
                            Ya hay una incapacidad aprobada del {periodo(solapeISSS)} — las fechas elegidas se solapan.
                        </Notice>
                    )}

                    <div>
                        <label className={rotuloCampo('text-content-3')}>
                            {necesitaISSS
                                ? <span>Boleta ISSS <span className="text-danger">*</span><span className="text-content-3 ml-1 normal-case font-medium">(obligatoria para cobertura ISSS)</span></span>
                                : <span>Certificado Médico <span className="text-content-3 ml-1 normal-case font-medium">(opcional)</span></span>}
                        </label>
                        <FileField accept=".pdf,.jpg,.jpeg,.png" file={archivo} onChange={setArchivo}
                            hint="PDF, JPG o PNG. También lo puedes adjuntar después." />
                    </div>

                    {necesitaISSS && (
                        <Notice variant="warning" icon={Info}>
                            Desde el día 4 el ISSS cubre el 75% del salario. Entrega la boleta del ISSS
                            en los próximos 3 días hábiles para poder cobrar el reembolso.
                        </Notice>
                    )}

                    <div className="px-4 py-2.5 rounded-2xl bg-danger/10 border border-danger/30">
                        <p className="text-label font-bold text-danger-text leading-relaxed">
                            Le llega a Talento Humano como urgente. Cuando la aprueben, los días se marcan en el horario.
                        </p>
                    </div>
                </div>
            );
        }

        return null;
    };

    const tipoElegido = TIPOS.find(t => t.key === tipo);
    const IconoTipo   = tipoElegido?.icon ?? FileText;

    return (
        <LiquidModal open={open} onClose={() => !enviando && onClose?.()} maxWidth="max-w-2xl" ariaLabel="Nueva solicitud" zClass="z-toast">
            {/* El resumen ES el subtítulo: se arma solo y es lo único que no se
                va con el scroll del cuerpo. */}
            <LiquidModal.Header titulo="Nueva solicitud" subtitulo={resumen}
                icono={ClipboardList} tono="neutral" compacto
                onClose={() => !enviando && onClose?.()}>
                {puedeElegirEmpleado && (
                    <div data-campo="empleado">
                        <LiquidSelect
                            value={empleadoId}
                            onChange={v => { setEmpleadoId(v ?? ''); setPayload({}); setError(''); }}
                            options={opcionesEmpleado}
                            placeholder="A nombre de..."
                            icon={User}
                            compact
                            clearable={false}
                        />
                    </div>
                )}
            </LiquidModal.Header>

            <LiquidModal.Body className="space-y-5">
                {error && (
                    <Notice variant="warning" icon={AlertCircle} className="animate-in fade-in slide-in-from-top-2">
                        {error}
                    </Notice>
                )}

                {pendienteDelTipo && (
                    <Notice variant="info" icon={Info}>
                        Ya hay una solicitud de {REQUEST_TYPES[tipo]?.label} en revisión desde el{' '}
                        {fmtLargo(diaSV(pendienteDelTipo.created_at))}.
                    </Notice>
                )}

                <div>
                    <label className={rotuloCampo('text-content-3')}>
                        Tipo de Solicitud
                    </label>
                    {tipoAbierto ? (
                        /* Sin `<div className="grid">` alrededor: `SegmentedControl`
                           en bloque YA ES una grilla, y envolverlo lo mete en una
                           sola celda con las etiquetas encimadas. */
                        <SegmentedControl
                            layout="block" columns={3} stacked
                            label="Tipo de solicitud"
                            value={tipo}
                            onChange={cambiarTipo}
                            options={TIPOS.filter(t => tipos.includes(t.key)).map(({ key, icon, label }) => ({
                                value: key, label, icon,
                                tone: REQUEST_TYPES[key]?.variante ?? 'brand',
                            }))}
                        />
                    ) : (
                        <Button
                            variant="secondary"
                            tone={REQUEST_TYPES[tipo]?.variante ?? 'brand'}
                            soft size="lg" className="w-full justify-start"
                            icon={IconoTipo}
                            aria-expanded={false}
                            aria-label={`Tipo de solicitud: ${tipoElegido?.label}. Cambiar`}
                            onClick={() => setTipoAbierto(true)}
                        >
                            <span className="flex-1 text-left uppercase tracking-widest">{tipoElegido?.label}</span>
                            <Badge size="sm" className="ml-2">Cambiar</Badge>
                        </Button>
                    )}
                </div>

                {detalle()}

                <div data-campo="nota">
                    <label className={rotuloCampo('text-content-3')}>
                        Motivo / Descripción <span className="text-danger">*</span>
                    </label>
                    <PortalTextarea
                        value={nota}
                        onChange={e => { setNota(e.target.value); if (error) setError(''); }}
                        rows={4}
                        placeholder="Describe la solicitud..."
                        readOnly={enviando}
                    />
                </div>
            </LiquidModal.Body>

            <LiquidModal.Footer>
                {queFalta && !enviando && (
                    <AvisoDeFalta motivo={queFalta.texto} onIr={queFalta.campo ? () => irAlCampo(queFalta.campo) : null} />
                )}
                <Button variant="secondary" disabled={enviando} onClick={() => onClose?.()}>Cancelar</Button>
                <Button icon={Send} loading={enviando}
                    disabled={enviando || bloqueadoPorIncapacidad || !empleadoId}
                    onClick={enviar}>
                    {enviando ? 'Enviando…' : 'Enviar solicitud'}
                </Button>
            </LiquidModal.Footer>
        </LiquidModal>
    );
}
