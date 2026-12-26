/**
 * Planilla — lo puro de la nómina: el orden por cargo, el estado de un período,
 * cómo se nombra la quincena y el monto en letras de la boleta. Vivía en
 * `PayrollView`; se mudó el 2026-10-05 para que la app diga lo mismo.
 */
import { diaDe, diasEntre, fechaNumerica, fechaTexto, sumarDias } from './fecha';
import { descuentoDeSuspension, quincenaPorDefecto } from './quincena';
import { REGIMEN_SERVICIOS } from './contrato';

export const JERARQUIA_DE_CARGOS = [2,3,11,12,13,22,19,20,8,23,24,9,14,16,17,18,15,26,30,27];
export const ordenDeCargo = (emp) => {
    const idx = JERARQUIA_DE_CARGOS.indexOf(Number(emp?.role_id ?? emp?.roleId));
    return idx === -1 ? 999 : idx;
};

/** ¿Este pago se calculó por servicios (10 % de renta, sin ISSS ni AFP)? Lo dice la fila, no la ficha de hoy. */
export const cobraPorServicios = (entry) => entry?.regimen === REGIMEN_SERVICIOS;

/** Lo que hay que revisar de una planilla recién generada, o `null`. `r` = lo que devuelve `generatePayrollEntries`. */
export function advertenciasDePlanilla(r) {
    const nombres = (l) => `${l.slice(0, 2).join(', ')}${l.length > 2 ? ' y más…' : ''}`;
    const pend = (r?.incapacidadesPendientes || 0) + (r?.suspensionesSinDecidir || 0);
    const textos = [
        r?.warnings?.length ? `Sin salario base (${r.warnings.length}): ${nombres(r.warnings)}.` : null,
        r?.sinContrato?.length ? `Sin tipo de contrato (${r.sinContrato.length}): ${nombres(r.sinContrato)}. Se calcularon como empleados.` : null,
        pend ? `${pend} incapacidad(es) o suspensión(es) esperan una decisión de Talento Humano. No se puede aprobar hasta resolverlas.` : null,
    ].filter(Boolean);
    return textos.length ? textos.join(' ') : null;
}

export const ESTADO_PLANILLA = {
    DRAFT:    { label: 'Borrador', variante: 'neutral' },
    APPROVED: { label: 'Aprobada', variante: 'success' },
    PAID:     { label: 'Pagada',   variante: 'chart-1' },
};

// ─── Number to words ──────────────────────────────────────────────────────────
/**
 * Un entero en letras, como se escribe en una boleta. Corregido el 2026-10-05
 * al pasarlo al núcleo: la versión de la pantalla escribía «uno mil» por 1,000,
 * «ciento» por 100 y «veinte y uno» por 21 — en papel que se firma.
 */
export function numeroEnLetras(n) {
    const ones = ['','uno','dos','tres','cuatro','cinco','seis','siete','ocho','nueve','diez','once','doce','trece','catorce','quince','dieciséis','diecisiete','dieciocho','diecinueve'];
    const veinti = ['veinte','veintiuno','veintidós','veintitrés','veinticuatro','veinticinco','veintiséis','veintisiete','veintiocho','veintinueve'];
    const tens = ['','','veinte','treinta','cuarenta','cincuenta','sesenta','setenta','ochenta','noventa'];
    const hunds = ['','ciento','doscientos','trescientos','cuatrocientos','quinientos','seiscientos','setecientos','ochocientos','novecientos'];
    if (n === 0) return 'cero';
    if (n < 0) return 'menos ' + numeroEnLetras(-n);
    let s = '';
    if (n >= 1000) {
        const miles = Math.floor(n / 1000);
        // «mil», no «uno mil»; «veintiún mil», no «veintiuno mil».
        s += (miles === 1 ? '' : numeroEnLetras(miles).replace(/uno$/, 'ún').replace(/^ún$/, 'un') + ' ') + 'mil ';
        n %= 1000;
    }
    if (n === 100) { s += 'cien '; n = 0; }
    if (n >= 100)  { s += hunds[Math.floor(n / 100)] + ' '; n %= 100; }
    if (n >= 30)   { s += tens[Math.floor(n / 10)] + (n % 10 ? ' y ' + ones[n % 10] : '') + ' '; n = 0; }
    else if (n >= 20) { s += veinti[n - 20] + ' '; n = 0; }
    else if (n > 0){ s += ones[n] + ' '; }
    return s.trim();
}
export function montoEnLetras(amount) {
    const total = Math.round(amount * 100);
    return `${numeroEnLetras(Math.floor(total / 100)).toUpperCase()} CON ${String(total % 100).padStart(2,'0')}/100`;
}
export function rotuloDePeriodo(start, end) {
    const cap = (str) => str.charAt(0).toUpperCase() + str.slice(1);
    const m = cap(fechaTexto(start, { month: 'long', year: 'numeric' }));
    const dia = Number(String(start).slice(8, 10));
    if (dia === 1)  return `Primera Quincena de ${m}`;
    if (dia === 16) return `Segunda Quincena de ${m}`;
    return `${fechaNumerica(start)} — ${fechaTexto(end)}`;
}


/** Los totales de la planilla: líquido, descuentos y salario ordinario. */
export function totalesDePlanilla(entries) {
    const t = { personas: 0, liquido: 0, descuentos: 0, ordinario: 0 };
    for (const e of entries || []) {
        t.personas++;
        t.liquido += Number(e.net_pay || 0);
        t.descuentos += Number(e.total_deductions || 0);
        t.ordinario += Number(e.ordinary_salary || 0);
    }
    return t;
}

/* Las partidas de una boleta, con la MISMA regla que el papel del portal.
 * La fila guarda las horas extra y nocturnas como HORAS, no como dinero: el
 * monto sale de multiplicarlas por el sueldo por hora y su recargo (sueldo
 * base / 30 / 8, los dos redondeados a centavos como en el papel). La app las
 * pintaba con `formatMoney` tal cual — tres horas extra salían como $3.00 — y
 * su subtotal era el A con las partidas del B listadas encima, o sea que la
 * suma no daba. Los subtotales A y B son los de la fila, nunca recalculados:
 * es lo que se pagó. */
const r2 = (n) => parseFloat((Number(n) || 0).toFixed(2));

/**
 * La columna «Extras»: todo lo ganado menos el salario ordinario. No es el
 * subtotal B a secas: la bonificación de un contrato por servicios y los ajustes
 * sujetos a retención van en el A, y sin ellos la fila no suma el líquido.
 */
export const extrasDeLaFila = (e) => r2(r2(e?.subtotal_a ?? e?.ordinary_salary) - r2(e?.ordinary_salary) + r2(e?.subtotal_b));
const r4 = (n) => parseFloat((Number(n) || 0).toFixed(4));
// El sueldo por hora va con CUATRO decimales, como en la boleta de la empresa
// ($675 → $22.50 diario → $2.8125 la hora; recargos $0.7031, $1.4063 y
// $5.6250). Con dos (2.81) los montos de las horas no daban lo que calcula
// `calcPayrollEntry`, que ya usaba cuatro (comparación renglón por renglón,
// 2026-11-23).
/** «Recargo por descanso trabajado · 1 día compensatorio». */
export function rotuloDescansoTrabajado(compensatorios) {
    const n = Math.max(0, Math.trunc(Number(compensatorios) || 0));
    const base = 'Recargo por descanso trabajado';
    return n ? `${base} · ${n} ${n === 1 ? 'día compensatorio' : 'días compensatorios'}` : base;
}

/**
 * Los ajustes de quincenas anteriores que este pago suma, por persona:
 * `{ sujeto, noSujeto, diurnas, nocturnas, detalle }`. Sólo los que ya no
 * esperan nada; los demás frenan la planilla en la base.
 */
export function ajustesPorPersona(ajustes) {
    const mapa = new Map();
    for (const a of ajustes || []) {
        if (a.falta) continue;
        const k = String(a.employee_id);
        const t = mapa.get(k) || { sujeto: 0, noSujeto: 0, diurnas: 0, nocturnas: 0, detalle: [] };
        t.sujeto = r2(t.sujeto + Number(a.monto_sujeto));
        t.noSujeto = r2(t.noSujeto + Number(a.monto_no_sujeto));
        t.diurnas = r2(t.diurnas + Number(a.banco_diurnas));
        t.nocturnas = r2(t.nocturnas + Number(a.banco_nocturnas));
        t.detalle.push({ id: a.id, fecha: String(a.work_date).slice(0, 10), tipo: a.tipo, motivo: a.motivo,
                         sujeto: Number(a.monto_sujeto), no_sujeto: Number(a.monto_no_sujeto),
                         banco_diurnas: Number(a.banco_diurnas), banco_nocturnas: Number(a.banco_nocturnas) });
        mapa.set(k, t);
    }
    return mapa;
}

const LO_QUE_FALTA = {
    INCOMPLETA: 'Falta completar la marcación de ese día en Auditoría de tiempos.',
    HORAS_EXTRA: 'Decide si las horas extra se pagan o van al banco.',
    PAGO_EDITADO: 'El pago de esa quincena se editó a mano. Revisa que esta diferencia no vaya ya incluida.',
    EN_CONTRA: 'Ya se le pagó de más. No se descuenta sin tu decisión.',
    AUSENCIA_CON_EVENTO: 'Ese día tiene un permiso o una incapacidad. Revisa antes de aplicarlo.',
    DESCANSO: 'Perdió el descanso por una tardanza que se corrigió.',
};

/** Qué se le puede hacer a un ajuste: `[{ que, label, nota }]` (`nota` = pide motivo). La base decide igual. */
export function accionesDeAjuste(a, { activo = true, propio = false } = {}) {
    if (propio) return [];
    const no = { que: 'NO_APLICAR', label: 'No aplicar', nota: true };
    if (!activo) return [{ que: 'LIQUIDADO', label: 'Liquidado aparte', nota: true }, no];
    if (!a.falta) return [];
    if (a.falta === 'INCOMPLETA') return [no];
    if (a.falta === 'HORAS_EXTRA') return [{ que: 'PAGO', label: 'Pagar' }, { que: 'BANCO', label: 'Al banco' }];
    if (a.falta === 'DESCANSO') return [{ que: 'APLICAR', label: 'Devolver el descanso', nota: true }, { ...no, label: 'Dejarlo perdido' }];
    return [{ que: 'APLICAR', label: a.falta === 'EN_CONTRA' ? 'Descontar' : 'Aplicar', nota: true }, no];
}

/** Lo que se lee de un ajuste en la pantalla: `{ fecha, monto, banco, estado, espera }`. */
export function lecturaDeAjuste(a, { activo = true, propio = false } = {}) {
    const banco = r2(Number(a.banco_diurnas) + Number(a.banco_nocturnas));
    const extra = Number(a.despues?.extra) || 0, noche = Number(a.despues?.extra_noc) || 0;
    return {
        fecha: fechaTexto(String(a.work_date).slice(0, 10), { weekday: 'short', day: 'numeric', month: 'short' }),
        // Sin elegir pago o banco todavía no hay un monto que mostrar.
        monto: a.falta === 'HORAS_EXTRA' ? 0 : r2(Number(a.monto_sujeto) + Number(a.monto_no_sujeto)),
        banco,
        espera: !!a.falta || !activo,
        estado: propio && a.falta ? 'Es tuyo. Lo decide otra persona.'
            : !activo ? 'Ya no trabaja aquí. Va en su liquidación.'
            : a.falta === 'HORAS_EXTRA' && extra ? `Decide si ${extra} h extra${noche ? ` (${noche} h de noche)` : ''} se pagan o van al banco.`
            : a.falta ? (LO_QUE_FALTA[a.falta] || 'Falta decidirlo.')
            : 'Entra al generar la planilla.',
    };
}

/** Un renglón de la boleta por cada ajuste: «Ajuste del 5 de noviembre · Corrección de marcación». */
export function ajustesDeBoleta(entry, cual) {
    return (Array.isArray(entry?.ajustes_detalle) ? entry.ajustes_detalle : [])
        .filter((a) => Number(a[cual]))
        .map((a) => ({
            rotulo: `${a.tipo === 'DESCANSO' ? 'Descanso semanal del' : 'Ajuste del'} ${fechaTexto(a.fecha, { day: 'numeric', month: 'long' })} · ${a.motivo}`,
            monto: r2(a[cual]),
        }));
}

export function partidasDeBoleta(entry, baseSalary) {
    const e = entry || {};
    const diario = r2((Number(baseSalary) || 0) / 30);
    const porHora = r4((Number(baseSalary) || 0) / 30 / 8);
    // Una partida con horas y sin monto (sueldo desconocido) se queda: esconderla
    // haría desaparecer horas trabajadas sin decir nada.
    const servicios = cobraPorServicios(e);
    const bonificacion = { rotulo: e.bonificaciones_detalle ? `Bonificaciones · ${e.bonificaciones_detalle}` : 'Bonificaciones', monto: r2(e.bonifications) };
    const sinCero = (lista) => lista.filter((p) => p.monto || p.horas);
    return {
        diario,
        porHora,
        sujetos: [
            { rotulo: `${cobraPorServicios(e) ? 'Honorario' : 'Salario ordinario'} · ${r2(e.days_worked)} días × ${diario.toFixed(2)}`, monto: r2(e.ordinary_salary) },
            ...ajustesDeBoleta(e, 'sujeto'),
            // Por servicios la bonificación lleva el 10 % de renta.
            ...(servicios && bonificacion.monto ? [bonificacion] : []),
        ],
        subtotalA: r2(e.subtotal_a),
        noSujetos: sinCero([
            { rotulo: 'Horas nocturnas ordinarias (25%)', horas: r2(e.night_hours_ordinary), tarifa: r4(porHora * 0.25), monto: r2(e.night_hours_ordinary * porHora * 0.25) },
            { rotulo: 'Horas nocturnas extra (50%)',      horas: r2(e.night_hours_extra),    tarifa: r4(porHora * 0.5),  monto: r2(e.night_hours_extra * porHora * 0.5) },
            { rotulo: 'Horas extra diurnas (×2)',         horas: r2(e.extra_hours_diurnal),  tarifa: r4(porHora * 2),    monto: r2(e.extra_hours_diurnal * porHora * 2) },
            // La hora extra nocturna también va en «nocturnas extra (50%)»: ×2 + ×0,5.
            { rotulo: 'Horas extra nocturnas (×2)',       horas: r2(e.extra_hours_nocturnal), tarifa: r4(porHora * 2),   monto: r2(e.extra_hours_nocturnal * porHora * 2) },
            { rotulo: 'Recargo de asuetos',     monto: r2(e.holiday_surcharge) },
            // CT Arts. 175 y 176: las horas del descanso × 1,5 y un día
            // compensatorio. Renglón propio desde el 2026-11-23 (iba en asuetos).
            { rotulo: rotuloDescansoTrabajado(e.descansos_compensatorios), monto: r2(e.recargo_descanso_trabajado) },
            ...(servicios ? [] : [bonificacion]),
            { rotulo: 'Bono vacacional (30%)',  monto: r2(e.vacation_bonus) },
            { rotulo: 'Viáticos',               monto: r2(e.viaticos) },
            ...ajustesDeBoleta(e, 'no_sujeto'),
        ]),
        subtotalB: r2(e.subtotal_b),
        retenciones: sinCero(cobraPorServicios(e) ? [
            { rotulo: `Renta · ${r2(e.subtotal_a ?? e.ordinary_salary).toFixed(2)} × 10%`,  monto: r2(e.renta_deduction) },
        ] : [
            { rotulo: `ISSS · ${r2(e.subtotal_a ?? e.ordinary_salary).toFixed(2)} × 3%`,    monto: r2(e.isss_deduction) },
            { rotulo: `AFP · ${r2(e.subtotal_a ?? e.ordinary_salary).toFixed(2)} × 7.25%`,  monto: r2(e.afp_deduction) },
            { rotulo: 'Renta',                                              monto: r2(e.renta_deduction) },
        ]),
        otrosDescuentos: sinCero([
            { rotulo: 'Orden de descuento', monto: r2(e.order_discount) },
            { rotulo: `Otros descuentos · ${rotuloDeOtrosDescuentos(e.other_discounts_concepto, e.other_discounts_detalle)}`, monto: r2(e.other_discounts) },
            { rotulo: 'Adelanto salarial',  monto: r2(e.salary_advance) },
        ]),
        totalDescuentos: r2(e.total_deductions),
        liquido: r2(e.net_pay),
    };
}

// `quincenaPorDefecto` vive en `./quincena` y se re-exporta acá (2026-10-24):
// el portal la usa al ABRIR el formulario de período nuevo, o sea en el
// arranque, y por ella el arranque cargaba este archivo entero.
export { quincenaPorDefecto };

// ─── Las quincenas: 1–15 y 16–fin de mes (decisión del dueño, 2026-10-22) ────
//
// «planilla, 15 y 16, me refiero, del 1 al 15 y del 16 al 30 o 31.» Cada
// quincena paga la MITAD del sueldo mensual aunque la segunda tenga 13, 14, 15
// o 16 días: se pagan 15 días de sueldo diario (mensual / 30, la base que ya
// usaba `calcPayrollEntry`), menos las ausencias que se descuentan. Antes se
// contaban los días con marcación: los descansos semanales (Art. 19) y los
// asuetos no trabajados no se pagaban, y sin marcaciones se pagaban los días
// de calendario —16 en octubre, 13 en febrero— (auditoría 2026-10-21, H3).

/** Los días de sueldo que paga una quincena entera. */
export const DIAS_DE_QUINCENA = 15;

/** ¿El período es una quincena bien formada? 1–15, o 16–último día del mismo mes. */
export function esQuincena(start, end) {
    if (!start || !end) return false;
    const s = String(start).slice(0, 10);
    const dia = Number(s.slice(8, 10));
    if (dia !== 1 && dia !== 16) return false;
    return quincenaPorDefecto(s).end_date === String(end).slice(0, 10);
}

/** El motivo por el que un período no es una quincena, o `null` si lo es. */
export function problemaDeQuincena(start, end) {
    if (!start || !end) return 'Elige el inicio y el fin de la quincena.';
    if (esQuincena(start, end)) return null;
    return 'Una quincena va del 1 al 15, o del 16 al último día del mes.';
}

/**
 * ¿Esta fila de asistencia se descuenta? Sólo la ausencia sin justificar. Las
 * ausencias con tipo (vacaciones, incapacidad, permiso) no. La suspensión
 * tampoco se decide acá: si lleva descuento lo decide Talento Humano en el
 * propio evento («las sanciones pueden ser o no descontadas», el dueño,
 * 2026-10-22), y eso lo lee `diasPagadosDeQuincena` por `suspensiones`.
 */
export function esAusenciaDescontable(ts) {
    if (!ts) return false;
    return !!ts.is_absent && !ts.absence_type;
}

// ── Contrato dentro de la quincena (2026-10-22) ──────────────────────────────
// «Según días trabajados»: quien entra o sale a mitad de quincena cobra sólo los
// días en que estaba contratado, a sueldo diario (mensual / 30). Quien cubre la
// quincena entera sigue cobrando 15, aunque el período tenga 13 o 16 días.

/**
 * Los días de la quincena en que la persona estaba contratada.
 * `ingreso` es su `hire_date`; `baja` es la fecha del evento TERMINATION, que
 * es el día en que se FIRMA la renuncia o el despido (regla del dueño,
 * 2026-10-22): ese día todavía cuenta y se paga. Que el cron la deje INACTIVO
 * esa madrugada no cambia la planilla.
 * Una baja anterior o igual al ingreso es de un contrato viejo (recontratación)
 * y no cuenta — salvo que caiga DENTRO de esta misma quincena: entonces el
 * contrato viejo también tuvo días acá y se pagan los dos tramos (2026-11-21:
 * un interinato terminó el 18 y el contrato nuevo empezó el 23; la quincena
 * pagaba sólo del 23 al 30 y se perdían el 16, 17 y 18). Los días entre los dos
 * contratos no se pagan y van en `huecos`, para que una ausencia ahí no se
 * descuente dos veces.
 *
 * Devuelve `{ dias, desde, hasta, huecos }`; `dias = 0` si no estuvo contratada.
 */
export function contratoEnQuincena({ start, end }, ingreso = null, baja = null) {
    const ing = diaDe(ingreso);
    const bj  = diaDe(baja);
    if (ing && bj && bj < ing && bj >= start && ing <= end) {
        const viejo = diasEntre(start, bj) + 1;
        const nuevo = diasEntre(ing, end) + 1;
        const huecos = diasEntre(bj, ing) > 1 ? [{ desde: sumarDias(bj, 1), hasta: sumarDias(ing, -1) }] : [];
        return { dias: Math.min(DIAS_DE_QUINCENA, viejo + nuevo), desde: start, hasta: end, huecos };
    }
    const desde = ing && ing > start ? ing : start;
    const ultimo = bj && (!ing || bj > ing) ? bj : null;
    const hasta = ultimo && ultimo < end ? ultimo : end;
    if (hasta < desde) return { dias: 0, desde, hasta, huecos: [] };
    if (desde === start && hasta === end) return { dias: DIAS_DE_QUINCENA, desde, hasta, huecos: [] };
    return { dias: Math.min(DIAS_DE_QUINCENA, diasEntre(desde, hasta) + 1), desde, hasta, huecos: [] };
}

const enAlgunRango = (dia, rangos) => (rangos || []).some(r => r.desde <= dia && dia <= r.hasta);
const rangoDe = (desde, hasta) => {
    const d = diaDe(desde);
    if (!d) return null;
    const h = diaDe(hasta) || d;
    return { desde: d, hasta: h < d ? d : h };
};
const metaDe = (x) => (x?.metadata && typeof x.metadata === 'object') ? x.metadata : {};
const eventoAnulado = (ev) => {
    const m = metaDe(ev);
    return m.status === 'CANCELLED' || m.status === 'SUPERSEDED' || m.applyStatus === 'SKIPPED';
};

/**
 * Los días que paga la quincena para UNA persona: los días contratados (15 si
 * cubre la quincena entera) menos los que se descuentan, nunca menos de 0. Un
 * día sin fila —el descanso, un asueto, no haber marcado nunca— se paga. Un
 * mismo día contado dos veces no descuenta dos.
 *
 * Talento Humano tiene la última palabra (decisiones del dueño, 2026-10-22):
 *
 *  · Incapacidad: un día ausente que cae en una incapacidad VALIDADA se paga;
 *    uno que cae en una todavía SIN DECISIÓN no se descuenta pero se cuenta en
 *    `pendientes`. Una rechazada no está en ninguna lista: el día se descuenta.
 *  · Suspensión: cada día de una suspensión (salga o no en la asistencia) se
 *    descuenta si Talento Humano la marcó CON descuento, se paga si la marcó
 *    SIN, y si nadie decidió va a `suspensionPendiente`.
 *
 * La planilla no se aprueba mientras haya días pendientes de cualquiera de
 * las dos: ni se pagan ni se descuentan en silencio.
 *
 * @param {Array} timesheets  filas de la persona en la quincena
 * @param {{ contratados?: number, desde?: string, hasta?: string,
 *           huecos?: Array<{desde, hasta}>,
 *           incapacidadesValidadas?: Array<{desde, hasta}>,
 *           incapacidadesPendientes?: Array<{desde, hasta}>,
 *           suspensiones?: Array<{desde, hasta, descuento: boolean|null}> }} [opciones]
 */
export function diasPagadosDeQuincena(timesheets, opciones = {}) {
    const { contratados = DIAS_DE_QUINCENA, desde = null, hasta = null, huecos = [],
            incapacidadesValidadas = [], incapacidadesPendientes = [], suspensiones = [] } = opciones;
    // Fuera del contrato: antes, después, o en los días sin contrato entre dos.
    const dentro = (dia) => !((desde && dia < desde) || (hasta && dia > hasta)) && !enAlgunRango(dia, huecos);
    const descontar = new Set();
    const pendientes = new Set();
    const suspPendientes = new Set();
    const enSuspension = new Set();
    for (const s of suspensiones || []) {
        if (!s?.desde) continue;
        const fin = s.hasta && s.hasta >= s.desde ? s.hasta : s.desde;
        for (let dia = s.desde; dia <= fin; dia = sumarDias(dia, 1)) {
            if (!dentro(dia)) continue;
            enSuspension.add(dia);
            if (s.descuento === true) descontar.add(dia);
            else if (s.descuento == null) suspPendientes.add(dia);
        }
    }
    // Un día descontado por otra suspensión ya no queda pendiente.
    for (const dia of descontar) suspPendientes.delete(dia);
    for (const ts of timesheets || []) {
        if (!esAusenciaDescontable(ts)) continue;
        const dia = ts.work_date ? String(ts.work_date).slice(0, 10) : null;
        if (dia && !dentro(dia)) continue;
        if (dia && enSuspension.has(dia)) continue;   // lo decide la suspensión
        const clave = dia || `sin-fecha-${descontar.size + pendientes.size}`;
        if (dia) {
            if (enAlgunRango(dia, incapacidadesValidadas)) continue;
            if (enAlgunRango(dia, incapacidadesPendientes)) { pendientes.add(clave); continue; }
        }
        descontar.add(clave);
    }
    const tope = Math.max(0, Math.min(DIAS_DE_QUINCENA, contratados));
    const descontados = Math.min(tope, descontar.size);
    return { dias: tope - descontados, descontados, pendientes: pendientes.size, suspensionPendiente: suspPendientes.size };
}

/**
 * Lo que un renglón espera de Talento Humano, en palabras, o `null` si nada.
 * Lo pintan la planilla web y la app junto al nombre.
 */
export function pendienteDeTH(entry) {
    const inc = Number(entry?.incapacidad_pendiente_dias) || 0;
    const sus = Number(entry?.suspension_pendiente_dias) || 0;
    const partes = [];
    if (inc) partes.push(`${inc} ${inc === 1 ? 'día' : 'días'} de incapacidad sin validar`);
    if (sus) partes.push(`${sus} ${sus === 1 ? 'día' : 'días'} de suspensión sin decidir el descuento`);
    // Reglas de pago (2026-11-23): las horas de más esperan pago o banco
    // (CT Art. 169/170) y la pérdida del descanso, que se confirme (RIT Art. 26).
    const ext = Number(entry?.extras_por_decidir_horas) || 0;
    const des = Number(entry?.descanso_por_decidir_semanas) || 0;
    if (ext) partes.push(`${ext} h de más sin decidir si se pagan o van al banco`);
    if (des) partes.push(`${des} ${des === 1 ? 'semana' : 'semanas'} con el descanso en duda`);
    return partes.length ? partes.join(' · ') : null;
}

/**
 * Por qué no se puede aprobar la planilla, o `null` si se puede. Recibe los
 * renglones con algo pendiente de Talento Humano.
 */
//
// Tiene que caber en un aviso: el toast descarta como «volcado» todo texto de
// más de 240 caracteres, y la versión anterior pasaba de ese largo con los dos
// pendientes a la vez — la pantalla decía «No se pudo actualizar el estado.»
// sin explicar nada (prueba en vivo, 2026-10-22). Las cifras cuentan PERSONAS
// (un renglón por persona), y cada parte lleva su propio sustantivo: la versión
// anterior decía «hay 1 persona 1 con suspensión…».
export function mensajeDePendientesDeTH(renglones) {
    const lista = (renglones || []).filter(r => pendienteDeTH(r));
    if (!lista.length) return null;
    const inc = lista.filter(r => Number(r.incapacidad_pendiente_dias) > 0).length;
    const sus = lista.filter(r => Number(r.suspension_pendiente_dias) > 0).length;
    const ext = lista.filter(r => Number(r.extras_por_decidir_horas) > 0).length;
    const des = lista.filter(r => Number(r.descanso_por_decidir_semanas) > 0).length;
    const personas = (n) => `${n} ${n === 1 ? 'persona' : 'personas'}`;
    const largas = [
        inc ? `${personas(inc)} con incapacidad sin validar (en Solicitudes)` : null,
        sus ? `${personas(sus)} con suspensión sin decidir el descuento (en su historial)` : null,
        ext ? `${personas(ext)} con horas de más sin decidir (en Auditoría de tiempos)` : null,
        des ? `${personas(des)} con el descanso semanal en duda (en Auditoría de tiempos)` : null,
    ].filter(Boolean);
    // Con tres o más motivos, la forma corta: el toast no pasa de 240.
    const cortas = [
        inc ? `${personas(inc)} con incapacidad sin validar` : null,
        sus ? `${personas(sus)} con suspensión sin decidir` : null,
        ext ? `${personas(ext)} con horas de más` : null,
        des ? `${personas(des)} con el descanso en duda` : null,
    ].filter(Boolean);
    const partes = largas.length > 2 ? cortas : largas;
    const que = partes.length > 1 ? `${partes.slice(0, -1).join(', ')} y ${partes[partes.length - 1]}` : partes[0];
    return `Falta que Talento Humano decida: ${que}. Después vuelve a generar la planilla.`;
}

// `descuentoDeSuspension` vive en `./quincena` y se re-exporta acá
// (2026-10-24): la ficha de la persona la pinta en su historial, y por ella
// cargaba este archivo de nómina entero.
export { descuentoDeSuspension };

/**
 * Las suspensiones de cada persona con su decisión de descuento. Una revocada
 * por el reclamo del Art. 77 no cuenta: dejó de existir. Devuelve
 * `Map(employee_id → [{ desde, hasta, descuento, eventoId }])`.
 */
export function suspensionesPorPersona(eventos) {
    const porPersona = new Map();
    for (const ev of eventos || []) {
        if (ev?.type !== 'SUSPENSION' || eventoAnulado(ev)) continue;
        const m = metaDe(ev);
        if (m.reclamo?.estado === 'REVOCADA') continue;
        const r = rangoDe(ev.date, m.endDate);
        if (!r) continue;
        const k = String(ev.employee_id);
        if (!porPersona.has(k)) porPersona.set(k, []);
        porPersona.get(k).push({ ...r, descuento: descuentoDeSuspension(ev), eventoId: ev.id });
    }
    return porPersona;
}


/**
 * Las incapacidades de cada persona, separadas por la decisión de Talento
 * Humano. VALIDADA: una novedad DISABILITY en el legajo (la registra Talento
 * Humano, o nace al aprobar la solicitud) o una solicitud DISABILITY APROBADA
 * —esas solicitudes van directo a Talento Humano—. PENDIENTE: una solicitud
 * DISABILITY todavía PENDING. Las rechazadas no figuran.
 *
 * Devuelve `Map(employee_id → { validadas: [{desde,hasta}], pendientes: [...] })`.
 */
export function incapacidadesPorPersona(eventos, solicitudes) {
    const porPersona = new Map();
    const de = (id) => {
        const k = String(id);
        if (!porPersona.has(k)) porPersona.set(k, { validadas: [], pendientes: [] });
        return porPersona.get(k);
    };
    for (const ev of eventos || []) {
        if (ev?.type !== 'DISABILITY' || eventoAnulado(ev)) continue;
        const r = rangoDe(ev.date, metaDe(ev).endDate);
        if (r) de(ev.employee_id).validadas.push(r);
    }
    for (const req of solicitudes || []) {
        if (req?.type !== 'DISABILITY') continue;
        const m = metaDe(req);
        const r = rangoDe(m.startDate || m.date, m.endDate);
        if (!r) continue;
        if (req.status === 'APPROVED') de(req.employee_id).validadas.push(r);
        else if (req.status === 'PENDING') de(req.employee_id).pendientes.push(r);
    }
    return porPersona;
}

/**
 * La fecha efectiva de baja de cada persona dentro de la quincena: el evento
 * TERMINATION no anulado con fecha DENTRO de la quincena (el día de la firma se
 * paga, así que una baja el día 1 deja ese día). Si hay varias, la
 * primera. Devuelve `Map(employee_id → 'AAAA-MM-DD')`.
 */
export function bajasEnQuincena(eventos, { start, end }) {
    const porPersona = new Map();
    for (const ev of eventos || []) {
        if (ev?.type !== 'TERMINATION' || eventoAnulado(ev)) continue;
        const dia = diaDe(ev.date);
        if (!dia || dia < start || dia > end) continue;
        const k = String(ev.employee_id);
        if (!porPersona.has(k) || dia < porPersona.get(k)) porPersona.set(k, dia);
    }
    return porPersona;
}

/**
 * El día (El Salvador) en que se aprobó una solicitud. La aprobación final deja
 * su `approvedAt` en `approvals`; si no hay (filas viejas), `metadata.decidido_at`
 * y en último caso `updated_at`, que es posterior o igual a la aprobación.
 */
export function diaDeAprobacion(req) {
    if (!req) return null;
    const ap = Array.isArray(req.approvals) && req.approvals.length
        ? req.approvals[req.approvals.length - 1]?.approvedAt
        : null;
    const meta = (req.metadata && typeof req.metadata === 'object') ? req.metadata : {};
    return diaDe(ap ?? meta.decidido_at ?? req.updated_at ?? null);
}

/** La quincena (`start_date`) en la que cae un día. */
const inicioDeQuincena = (dia) => quincenaPorDefecto(dia).start_date;

/**
 * Los anticipos que descuenta una quincena (auditoría 2026-10-21, H5), una sola
 * vez cada uno:
 *
 *  1. Los aprobados en un DÍA (El Salvador) de esta quincena. Antes se elegían
 *     por cuándo se PIDIERON: uno pedido el 14 y aprobado el 17 no caía en ninguna.
 *  2. Los REZAGADOS (decisión del dueño, 2026-10-22): aprobados en una quincena
 *     anterior cuyo período ya está cerrado (aprobado o pagado) sin haberlos
 *     descontado. Pasan a la primera quincena abierta posterior: ésta, si no
 *     hay otra abierta entre su quincena y ésta. Si su quincena sigue en
 *     borrador, se descuentan ahí al regenerarla; si nunca se abrió un período
 *     para ella, no se arrastran (serían anticipos de antes de la planilla).
 *
 * `yaDescontados` es un `Map(request_id → period_id)`: uno ligado a OTRO
 * período se salta; uno ligado a ESTE vuelve a entrar (regenerar lo recalcula).
 * `periodos` es la lista de `payroll_periods` (id, start_date, status), para
 * saber qué quincenas están cerradas.
 *
 * Devuelve `Map(employee_id → { monto, solicitudes: [{ id, monto, rezagado }] })`.
 */
export function anticiposDeLaQuincena(solicitudes, { periodId, start, end }, yaDescontados = new Map(), periodos = []) {
    const quincenas = (periodos || []).filter(p => (p.period_type || 'QUINCENA') === 'QUINCENA');
    const estadoDe = new Map(quincenas.map(p => [String(p.start_date).slice(0, 10), p.status || 'DRAFT']));
    const abiertas = quincenas.filter(p => (p.status || 'DRAFT') === 'DRAFT' && String(p.id) !== String(periodId))
        .map(p => String(p.start_date).slice(0, 10));

    const porPersona = new Map();
    for (const req of solicitudes || []) {
        if (req?.status && req.status !== 'APPROVED') continue;
        const dia = diaDeAprobacion(req);
        if (!dia || dia > end) continue;
        let rezagado = false;
        if (dia < start) {
            const suya = inicioDeQuincena(dia);
            const estado = estadoDe.get(suya);
            if (!estado || estado === 'DRAFT') continue;
            // Otra quincena abierta en el medio la recibe primero.
            if (abiertas.some(a => a > suya && a < start)) continue;
            rezagado = true;
        }
        const otro = yaDescontados.get(String(req.id));
        if (otro != null && String(otro) !== String(periodId)) continue;
        const monto = parseFloat(Number(req.metadata?.amount || 0).toFixed(2));
        if (!(monto > 0)) continue;
        const key = String(req.employee_id);
        const acc = porPersona.get(key) || { monto: 0, solicitudes: [] };
        acc.monto = parseFloat((acc.monto + monto).toFixed(2));
        acc.solicitudes.push({ id: req.id, monto, rezagado });
        porPersona.set(key, acc);
    }
    return porPersona;
}

/**
 * Por qué se puede descontar en «Otros descuentos» (2026-10-28). Antes era un
 * monto sin nombre, y por ahí podía entrar un faltante de caja, que el Código
 * de Trabajo no deja descontar del salario. La lista es la del usuario; «otro»
 * existe para lo que no está, pero exige el detalle escrito. La base tiene el
 * mismo freno (CHECK `payroll_entries_otros_descuentos_con_concepto`): si se
 * cambia uno, se cambia el otro.
 */
export const CONCEPTOS_DE_OTROS_DESCUENTOS = [
    { value: 'prestamo_banco',      label: 'Préstamo de banco' },
    { value: 'cooperativa',         label: 'Cooperativa' },
    { value: 'aseguradora',         label: 'Aseguradora' },
    { value: 'embargo_judicial',    label: 'Embargo judicial' },
    { value: 'pension_alimenticia', label: 'Pensión alimenticia' },
    { value: 'cuota_sindical',      label: 'Cuota sindical' },
    { value: 'otro',                label: 'Otro' },
];

/** El rótulo de un descuento: «Préstamo de banco», o el detalle si es «otro». */
export function rotuloDeOtrosDescuentos(concepto, detalle) {
    if (concepto === 'otro') return String(detalle || '').trim() || 'Otro';
    return CONCEPTOS_DE_OTROS_DESCUENTOS.find((c) => c.value === concepto)?.label || 'Otros descuentos';
}

/** Lo que falta para poder guardar el descuento, o `null` si está completo. */
export function problemaDeOtrosDescuentos(monto, concepto, detalle) {
    if (!(Number(monto) > 0)) return null;
    if (!CONCEPTOS_DE_OTROS_DESCUENTOS.some((c) => c.value === concepto)) {
        return 'Elige el motivo de «Otros descuentos».';
    }
    if (concepto === 'otro' && String(detalle || '').trim().length < 3) {
        return 'Escribe de qué es el descuento.';
    }
    return null;
}

/** Los campos de una fila que se editan a mano, en el orden del formulario. */
export const CAMPOS_EDITABLES_DE_PLANILLA = [
    { key: 'night_hours_ordinary',  label: 'Horas nocturnas ordinarias (25%)', grupo: 'horas' },
    { key: 'night_hours_extra',     label: 'Horas nocturnas extra (50%)',      grupo: 'horas' },
    { key: 'extra_hours_diurnal',   label: 'Horas extra diurnas',              grupo: 'horas' },
    { key: 'extra_hours_nocturnal', label: 'Horas extra nocturnas',            grupo: 'horas' },
    { key: 'holiday_surcharge',     label: 'Recargo de asuetos ($)',           grupo: 'ingresos' },
    { key: 'recargo_descanso_trabajado', label: 'Recargo por descanso trabajado ($)', grupo: 'ingresos' },
    { key: 'bonifications',         label: 'Bonificaciones ($)',               grupo: 'ingresos' },
    { key: 'vacation_bonus',        label: 'Bono vacacional ($)',              grupo: 'ingresos' },
    { key: 'viaticos',              label: 'Viáticos ($)',                     grupo: 'ingresos' },
    { key: 'order_discount',        label: 'Orden de descuento ($)',           grupo: 'descuentos' },
    { key: 'other_discounts',       label: 'Otros descuentos ($)',             grupo: 'descuentos' },
    { key: 'salary_advance',        label: 'Adelanto salarial ($)',            grupo: 'descuentos' },
];

/** Los campos que se editan en un pago: por servicios no hay horas ni recargos. */
const SOLO_CON_JORNADA = new Set(['night_hours_ordinary', 'night_hours_extra', 'extra_hours_diurnal', 'extra_hours_nocturnal',
    'holiday_surcharge', 'recargo_descanso_trabajado', 'vacation_bonus']);
export const camposEditablesDe = (entry) => (cobraPorServicios(entry)
    ? CAMPOS_EDITABLES_DE_PLANILLA.filter((c) => !SOLO_CON_JORNADA.has(c.key)) : CAMPOS_EDITABLES_DE_PLANILLA);

/**
 * Lo que queda en el banco de horas extra de una persona, por tipo. Cada fila
 * suma si se GANÓ y resta si se canjeó; nunca baja de cero.
 */
export function saldoDeBancoDeHoras(filas) {
    let diurnal = 0, nocturnal = 0;
    for (const row of filas || []) {
        const sign = row.type === 'EARNED' ? 1 : -1;
        if (row.subtype === 'NOCTURNAL') nocturnal += sign * Number(row.hours || 0);
        else diurnal += sign * Number(row.hours || 0);
    }
    const r = (n) => parseFloat(Math.max(0, n).toFixed(2));
    return { diurnal: r(diurnal), nocturnal: r(nocturnal) };
}

/** Las filas que SON de esa quincena: manda la que trae la fila, no la elegida en pantalla. */
export const filasDeLaQuincena = (filas, periodoId) =>
    (periodoId == null ? [] : (filas || []).filter((f) => String(f.period_id) === String(periodoId)));

/**
 * Un papel o un archivo con el nombre de una quincena y las filas de otra no
 * sale: paga montos que no son. Lanza en palabras.
 */
export function exigirMismaQuincena(filas, periodo) {
    if (periodo?.id == null) return;
    if ((filas || []).some((f) => f?.period_id != null && String(f.period_id) !== String(periodo.id))) {
        throw Object.assign(new Error('Estos pagos son de otra quincena. Vuelve a elegir la quincena e intenta de nuevo.'), { userFacing: true });
    }
}

/**
 * Las filas del CSV que se lleva el banco: nombre, banco, cuenta, tipo y
 * monto. Sin la llave de aprobar la planilla, la cuenta sale como `****`.
 */
export function csvDelBanco(entries, { cuentasVisibles, periodo = null }) {
    exigirMismaQuincena(entries, periodo);
    const r2 = (n) => parseFloat((Number(n) || 0).toFixed(2));
    const filas = (entries || []).map((e) => {
        const emp = e.employee || {};
        const acct = cuentasVisibles ? (emp.account_number || '') : '****';
        return `${emp.name || ''},${emp.bank_name || ''},${acct},${emp.account_type || ''},${r2(e.net_pay).toFixed(2)}`;
    });
    return `Nombre,Banco,Cuenta,Tipo,Monto\n${filas.join('\n')}`;
}
