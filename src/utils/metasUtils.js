import { relojSV } from './fecha';
import { formatMoney } from './formatNumber';
// Utilidades compartidas de Metas: meses en 'YYYY-MM' contados en el DÍA DE
// NEGOCIO de El Salvador (UTC-6 fijo, la misma convención -6h del resto del
// portal) — con la fecha UTC, desde las 18:00 el portal ya estaría "mañana".

export function ymHoySV() {
    const d = relojSV();
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// Día del mes en el mismo huso que `ymHoySV`. Lo usa Confirmación para no
// mostrar el mes siguiente antes de que el portal lo proponga.
export function diaHoySV() {
    return relojSV().getUTCDate();
}

export function ymSumar(ym, meses) {
    const [y, m] = ym.split('-').map(Number);
    const idx = y * 12 + (m - 1) + meses;
    return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, '0')}`;
}

const MESES_LARGO = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const MESES_CORTO = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

export function ymLabel(ym) {
    const [y, m] = ym.split('-').map(Number);
    return `${MESES_LARGO[m - 1]} ${y}`;
}

export function ymLabelCorto(ym) {
    const [y, m] = ym.split('-').map(Number);
    return `${MESES_CORTO[m - 1]} ${y}`;
}

// El primer mes con ventas sincronizadas en el portal.
export const YM_INICIO_HISTORIA = '2025-05';

export { SALAS_VENTA } from '../constants/erp';

// El histórico agrupado por mes: un punto por mes, sumando las salas que traiga
// `rows` (si la píldora tiene una sala elegida, ya viene recortado y esto suma
// una sola — el mismo código sirve para los dos casos). Sin meta no hay
// cumplimiento, así que esas filas no cuentan.
//
// Vive acá y no dentro de `GraficasHistorico` porque es matemática pura y ese
// archivo arrastra `recharts` (95 kB gzip) del otro lado de un `import()`. Quien
// llama necesita saber CUÁNTOS meses quedan para decidir si vale la pena bajar
// el gráfico: con el cálculo escondido detrás de la librería, esa pregunta no se
// puede hacer sin bajarla, que es justo lo que se quiere evitar.
export function agruparHistoricoPorMes(rows, meses = 12) {
    const porMes = new Map();
    for (const r of rows || []) {
        if (r.monto_meta == null) continue;
        const m = porMes.get(r.year_month) || { ym: r.year_month, meta: 0, venta: 0 };
        m.meta += Number(r.monto_meta);
        m.venta += Number(r.venta_total || 0);
        porMes.set(r.year_month, m);
    }
    return [...porMes.values()]
        .sort((a, b) => a.ym.localeCompare(b.ym))
        .slice(-meses)
        .map((m) => ({
            ...m,
            mes: ymLabelCorto(m.ym),
            pct: m.meta > 0 ? Math.round((m.venta / m.meta) * 1000) / 10 : null,
        }));
}

// Config del tramo → cómo se pinta y cómo se llama. El texto habla del negocio,
// nunca de la tubería.
//
// **Dos juegos de nombres, y el que manda es si el bono está activo ESE mes**
// (regla del usuario, 2026-08-10). Con las bonificaciones apagadas la pantalla
// no puede nombrar un bono que nadie va a cobrar: los mismos tres tramos —que
// no son del bono, son de la meta— se llaman por lo único que sigue siendo
// cierto. `medio` no lo dictó el usuario; es el tramo del 95%, o sea «llegó
// cerca», y se llama así.
//
// El color y el umbral NO cambian: es el mismo semáforo con otro rótulo.
export const TRAMO_CFG = {
    completo: { label: 'Bono completo', sinBono: 'Meta completa', variante: 'success', textCls: 'text-success-text' },
    medio:    { label: 'Medio bono',    sinBono: 'Casi la meta',  variante: 'warning', textCls: 'text-warning-text' },
    nada:     { label: 'Sin bono',      sinBono: 'Sin meta',      variante: 'danger',  textCls: 'text-danger-text' },
};

/** El nombre del tramo según haya bono o no. `tramo` puede venir vacío. */
export function tramoLabel(tramo, bonoActivo) {
    const cfg = TRAMO_CFG[tramo];
    if (!cfg) return null;
    return bonoActivo ? cfg.label : cfg.sinBono;
}

/**
 * Las cifras de arriba del tablero: la meta y lo vendido SÓLO de las salas con
 * meta (sumar lo vendido de una sin meta inflaría el % de cumplimiento), la
 * proyección, cuántas van en cada tramo y cuántas no tienen meta.
 * (Vivía en `TabTablero`; se mudó el 2026-10-05 para la app.)
 */
export function resumenDeMetas(rows) {
    const conMeta = (rows || []).filter((r) => r.monto_meta != null);
    const tiers = { completo: 0, medio: 0, nada: 0 };
    conMeta.forEach((r) => { if (tiers[r.bono_tier] != null) tiers[r.bono_tier] += 1; });
    return {
        meta: conMeta.reduce((s, r) => s + Number(r.monto_meta), 0),
        vendidoConMeta: conMeta.reduce((s, r) => s + Number(r.venta_acumulada || 0), 0),
        proy: conMeta.reduce((s, r) => s + Number(r.proyeccion || 0), 0),
        tiers,
        conMeta: conMeta.length,
        sinMeta: (rows || []).length - conMeta.length,
    };
}

// ── Semestres del bono ───────────────────────────────────────────────────────
// 'AAAA-S1' = enero–junio, se paga en la 1ª quincena de julio.
// 'AAAA-S2' = julio–diciembre, se paga en la 1ª quincena de enero del año
// siguiente. Regla del usuario, 2026-09-22.
export function semestreDe(ym) {
    const [y, m] = ym.split('-').map(Number);
    return `${y}-S${m <= 6 ? 1 : 2}`;
}

export function semestreSumar(sem, n) {
    const [y, s] = [Number(sem.slice(0, 4)), Number(sem.slice(-1))];
    const idx = y * 2 + (s - 1) + n;
    return `${Math.floor(idx / 2)}-S${(idx % 2) + 1}`;
}

export function semestreLabel(sem) {
    const y = sem.slice(0, 4);
    return sem.endsWith('1') ? `Enero–junio ${y}` : `Julio–diciembre ${y}`;
}

export function semestrePagoLabel(sem) {
    const y = Number(sem.slice(0, 4));
    return sem.endsWith('1') ? `1ª quincena de julio ${y}` : `1ª quincena de enero ${y + 1}`;
}

// ── El mes en curso de una sala (`get_metas_mes_en_curso`) ───────────────────
// Lo que dibujan «Día por día» y el termómetro. Vivía en `GraficaMes`; se mudó
// el 2026-10-06 para que la app dibuje los MISMOS días, el mismo ritmo y el
// mismo tramo proyectado que el portal.
//
// Los días llegan sólo hasta hoy (los que no empezaron no tienen barra: se
// dicen como «días por venir»). Hoy va marcado porque todavía no termina, y NO
// cuenta para «días cerrados por encima del ritmo».
export function resumenDelMesEnCurso(data) {
    const diasMes = Number(data?.dias_mes || 30);
    const diaHoy = Math.min(diasMes, Math.max(1, Number(data?.dia_hoy || diasMes)));
    const porDia = new Map((data?.dias || []).map((d) => [Number(d.dia), d]));
    const dias = Array.from({ length: diaHoy }, (_, i) => {
        const n = i + 1;
        const d = porDia.get(n);
        return { dia: n, venta: d ? Number(d.venta) : null, esHoy: !!d?.es_hoy };
    });
    const ritmo = Number(data?.ritmo_diario || 0);
    const cerrados = dias.filter((d) => d.venta != null && !d.esHoy);
    const meta = Number(data?.meta || 0);
    const acum = Number(data?.acumulado || 0);
    const proy = data?.proyeccion != null ? Number(data.proyeccion) : null;
    const pctProy = meta > 0 && proy != null ? (proy / meta) * 100 : null;
    const diasRestantes = Math.max(0, Number(data?.dias_mes || 0) - Number(data?.dia_hoy || 0) + 1);
    return {
        dias,
        diasMes,
        diaHoy,
        porVenir: Math.max(0, diasMes - diaHoy),
        ritmo,
        cerrados: cerrados.length,
        sobreRitmo: cerrados.filter((d) => d.venta >= ritmo).length,
        meta,
        acum,
        proy,
        pct: meta > 0 ? (acum / meta) * 100 : null,
        pctProy,
        tramoProy: pctProy == null ? null
            : pctProy >= Number(data.umbral_total) ? 'completo'
            : pctProy >= Number(data.umbral_medio) ? 'medio' : 'nada',
        falta: meta - acum,
        diasRestantes,
        porDiaParaLlegar: meta - acum > 0 && diasRestantes > 0 ? (meta - acum) / diasRestantes : null,
        umbralMedio: Number(data?.umbral_medio ?? 95),
        umbralTotal: Number(data?.umbral_total ?? 100),
    };
}

// La línea de arriba del termómetro. Sin meta no hay nada que falte, y sin venta
// no hay días que contar.
export function lineaDelMes(data, { ocultarMontos = false } = {}) {
    const { meta, acum, falta } = resumenDelMesEnCurso(data);
    if (!(meta > 0) && !(acum > 0)) return 'Sin meta ni ventas';
    const dia = data?.dia_hoy != null && data?.dias_mes != null ? `Día ${data.dia_hoy} de ${data.dias_mes}` : null;
    const resto = !(meta > 0) ? 'sin meta' : ocultarMontos ? null : `faltan ${formatMoney(Math.max(0, falta))}`;
    return [dia, resto].filter(Boolean).join(' · ');
}

// ── El ranking de vendedores del mes ─────────────────────────────────────────
// Tres maneras de ordenar la MISMA lista. «Por hora» sólo existe cuando TODOS
// tienen horario: con uno sin horas, su venta por hora sería 0 y saldría último
// por un dato que falta, no por vender poco. (Vivía en `RankingVendedores`.)
export const ORDENES_RANKING = [
    { value: 'total', label: 'Total' },
    { value: 'dia',   label: 'Por día' },
    { value: 'hora',  label: 'Por hora' },
];
const CLAVE_RANKING    = { total: 'venta',          dia: 'venta_dia',    hora: 'venta_hora'    };
const PROMEDIO_RANKING = { total: 'promedio_venta', dia: 'promedio_dia', hora: 'promedio_hora' };
export const SUFIJO_RANKING = { total: '', dia: ' por día', hora: ' por hora' };

export function rankingDeVendedores(data, orden = 'total') {
    const horaDisponible = Number(data?.personas || 0) > 0
        && Number(data?.con_horario || 0) === Number(data?.personas);
    const ordenActivo = orden === 'hora' && !horaDisponible ? 'total' : orden;
    const clave = CLAVE_RANKING[ordenActivo];
    const base = (data?.vendedores || []).map((v) => ({
        ...v,
        venta: Number(v.venta),
        ticket: Number(v.ticket),
        dias: Number(v.dias),
        venta_dia: Number(v.venta_dia),
        horas: Number(v.horas || 0),
        dias_horario: Number(v.dias_horario || 0),
        venta_hora: Number(v.venta_hora || 0),
        dias_sin_turno: Number(v.dias_sin_turno || 0),
    }));
    const filas = [...base].sort((a, b) => b[clave] - a[clave]);
    return {
        filas,
        clave,
        ordenActivo,
        horaDisponible,
        promedio: Number(data?.[PROMEDIO_RANKING[ordenActivo]] || 0),
        maximo: filas.length ? filas[0][clave] : 0,
        total: filas.reduce((s, v) => s + v[clave], 0),
    };
}

// ── Agregar una meta a mano y confirmarla (portal y app) ────────────────────
// Vivían en `MetaModal` y `TabConfirmacion`.

/**
 * Qué pasa al guardar a mano sobre la meta que ya existe en ese mes y esa sala.
 * El servidor decide igual (`upsert_meta_manual` tiene el candado); esto es
 * para leer el motivo ANTES de apretar Guardar. `tono`: 'info' | 'warning'.
 */
export function situacionDeMetaManual(estado, ym, ymActual) {
    if (!estado) {
        return { puede: true, tono: 'info',
            texto: 'Este mes no tiene meta registrada para esta sucursal. Se guarda como meta oficial.' };
    }
    if (estado === 'confirmada_supervisor') {
        return { puede: false, tono: 'warning',
            texto: 'Esta meta ya fue confirmada y espera al gerente. Para cambiar el monto, el gerente tiene que devolverla primero.' };
    }
    if (estado === 'oficial' && ym >= ymActual) {
        return { puede: false, tono: 'warning',
            texto: 'Esta meta ya está aprobada y la sucursal está trabajando para cumplirla. Para corregirla, el gerente tiene que devolverla.' };
    }
    if (estado === 'oficial') {
        return { puede: true, tono: 'warning', pideNota: true,
            texto: 'Este mes ya cerró con su meta. Corregirla cambia el cumplimiento y el bono de ese mes. Escribe el motivo.' };
    }
    return { puede: true, tono: 'info',
        texto: 'Esta meta está en revisión. Cambia el monto y sigue igual: confirmar y aprobar.' };
}

/** Un toque = 1% sobre la base, y el recorrido se topa en ±10%. */
export const PASO_AJUSTE_META = 0.01;
export const PASOS_MAX_META = 10;

/** La base sobre la que corre el ajuste: lo propuesto, o el monto si se creó a mano. */
export const baseDeMeta = (r) => Number(r?.monto_base ?? r?.monto_propuesto ?? 0);

/** El monto con `pasos` toques de ajuste, redondeado a centavos. */
export function montoAjustadoDeMeta(r, pasos = 0) {
    const base = baseDeMeta(r);
    return base > 0 ? Math.round(base * (1 + PASO_AJUSTE_META * pasos) * 100) / 100 : 0;
}

/**
 * Los ajustes sin confirmar que siguen valiendo tras releer: los de las metas
 * que no cambiaron. La que se confirmó cambió de estado, y si otra persona le
 * movió la base, esos pasos ya no dan el monto que se veía.
 */
export function ajustesQueSiguen(ajustes, antes, ahora) {
    const previa = new Map((antes || []).map((r) => [String(r.id), r]));
    const nueva = new Map((ahora || []).map((r) => [String(r.id), r]));
    return Object.fromEntries(Object.entries(ajustes || {}).filter(([id]) => {
        const a = previa.get(id), b = nueva.get(id);
        return a && b && a.estado === b.estado && baseDeMeta(a) === baseDeMeta(b);
    }));
}

/**
 * Las metas del mes en curso que se muestran en Confirmación: las que faltan
 * por oficializar y las que se oficializaron en esta visita (`seguidas`), para
 * que la tarjeta cambie en su sitio en vez de desaparecer.
 */
export const metasDelMesEnCurso = (rows, ym, seguidas) =>
    (rows || []).filter((r) => r.year_month === ym && (r.estado !== 'oficial' || seguidas?.has(r.id)));

/** `seguidas` más las que en esta lectura faltan por oficializar. */
export const seguirPendientes = (seguidas, rows, ym) =>
    new Set([...(seguidas || []), ...metasDelMesEnCurso(rows, ym).map((r) => r.id)]);

export const ESTADO_DE_META = {
    propuesta: { label: 'Propuesta', variante: 'chart-1' },
    confirmada_supervisor: { label: 'Espera aprobación', variante: 'warning' },
    devuelta: { label: 'Devuelta', variante: 'danger' },
    oficial: { label: 'Oficial', variante: 'success' },
};

// ── Pago semestral (TabSemestral del portal y la app) ───────────────────────

/** El primer semestre con la foto del cierre (julio y agosto 2026 se tomaron
 *  el 22-sep al crear el módulo); antes de este no hay nada que mostrar. */
export const SEMESTRE_INICIO = '2026-S2';

export const ESTADO_MES_SEMESTRAL = {
    cerrado:     { variant: 'success', rotulo: 'cerrado' },
    provisional: { variant: 'warning', rotulo: 'en curso' },
    futuro:      { variant: 'neutral', rotulo: 'pendiente' },
};

export const ROTULO_DE_BAJA = {
    INACTIVO: 'Inactivo', BAJA: 'De baja', LIQUIDADO: 'Liquidado', SUSPENDIDO: 'Suspendido',
};

/**
 * Lo que la hoja del semestre dice de sí misma: si ya se aprobó, si terminó,
 * cuánto se paga y a cuántos les falta la decisión de gerencia (quienes ya no
 * trabajan no se pagan ni se niegan solos). Sin decisiones pendientes y con los
 * seis meses cerrados, se puede aprobar.
 */
export function resumenDelSemestre(hoja, ymActual) {
    const meses = Array.isArray(hoja?.meses) ? hoja.meses : [];
    const personas = Array.isArray(hoja?.personas) ? hoja.personas : [];
    const aprobado = hoja?.estado === 'aprobado';
    const terminado = meses.length === 6 && meses[5].ym < ymActual;
    const todosCerrados = meses.length === 6 && meses.every((m) => m.estado === 'cerrado');
    const porDecidir = personas.filter((p) => !p.activo && !p.decision).length;
    // Lo que se paga es lo PAGABLE: sólo los meses en que el bono estaba
    // encendido. `total` es lo que se habría ganado con el bono encendido todo
    // el semestre (los meses apagados quedan informativos). Una hoja vieja sin
    // `total_pagable` cae al total.
    const pagable = (p) => Number(p.total_pagable ?? p.total ?? 0);
    const algunMesPagable = meses.some((m) => m.estado !== 'futuro' && !m.informativo);
    return {
        meses, personas, aprobado, terminado, todosCerrados,
        informativo: meses.some((m) => m.estado !== 'futuro' && m.informativo),
        aPagar: personas.filter((p) => p.pagar).reduce((a, p) => a + pagable(p), 0),
        cuantosCobran: personas.filter((p) => p.pagar && pagable(p) > 0).length,
        algunMesPagable,
        porDecidir,
        hayInactivos: personas.some((p) => !p.activo),
        cerrados: meses.filter((m) => m.estado === 'cerrado').length,
        // Con el bono apagado los seis meses no hay nada que aprobar: la base
        // lo rechaza (BONO_APAGADO) y el botón no lo ofrece.
        sePuedeAprobar: !aprobado && terminado && todosCerrados && porDecidir === 0 && algunMesPagable,
    };
}

// ── Gastos por recuperar (TabGastos / GastoModal del portal y la app) ───────

/** En cuántos meses se puede recuperar un gasto (hasta 24). */
export const MESES_PARA_RECUPERAR = [1, 2, 3, 4, 6, 9, 12, 18, 24].map((n) => ({
    value: String(n), label: n === 1 ? 'Un solo mes' : `${n} meses`,
}));

/** Los meses en que puede arrancar un gasto: desde el siguiente, doce hacia
 *  adelante. Un gasto no entra a un mes que ya arrancó. */
export function mesesParaArrancarGasto(ymActual) {
    const desde = ymSumar(ymActual, 1);
    return Array.from({ length: 12 }, (_, i) => {
        const v = ymSumar(desde, i);
        return { value: v, label: ymLabel(v) };
    });
}

/** Las filas de sala válidas del formulario de gasto, como las pide el servidor. */
export function salasDelGasto(filas) {
    return (filas || [])
        .map((f) => ({ branch_id: Number(f.branchId), monto: parseFloat(String(f.monto).replace(/,/g, '')) }))
        .filter((f) => f.branch_id > 0 && Number.isFinite(f.monto) && f.monto > 0);
}

/** Cuáles metas ya confirmadas u oficiales vuelven a revisión con este gasto. */
export function metasQueReabreElGasto(preview, metasPorClave) {
    if (!preview?.cuotas) return [];
    const vistas = new Set();
    const out = [];
    for (const c of preview.cuotas) {
        const clave = `${c.branch_id}|${c.year_month}`;
        if (vistas.has(clave)) continue;
        vistas.add(clave);
        const estado = metasPorClave?.[clave];
        if (estado === 'confirmada_supervisor' || estado === 'oficial') {
            out.push(`${c.sala} en ${ymLabelCorto(c.year_month).toLowerCase()}`);
        }
    }
    return out;
}

/** Lo que dicen las tarjetas de gastos: por recuperar, lo que agrega a las metas y el margen. */
export function resumenDeGastos(gastos) {
    const vivos = (gastos || []).filter((g) => g.estado === 'activo');
    return {
        cuantos: vivos.length,
        porRecuperar: vivos.reduce((s, g) => s + Number(g.monto_total || 0), 0),
        agregaAMetas: vivos.reduce((s, g) => s + Number(g.venta_viva || 0), 0),
        margen: gastos?.[0]?.margen_pct ?? 25,
    };
}

/** El CSV de la hoja del pago semestral (portal y app, el mismo archivo). `r` es `resumenDelSemestre`. */
export function csvDelSemestre(r, sem) {
    const meses = r?.meses || [];
    return {
        headers: ['PERSONA', 'CODIGO', 'SALA', ...meses.map((m) => ymLabelCorto(m.ym).toUpperCase()), 'TOTAL', 'A PAGAR', 'SE PAGA'],
        rows: (r?.personas || []).map((p) => [
            p.nombre, p.code || '', (p.salas || []).join(' / '),
            ...meses.map((m) => Number(p.por_mes?.[m.ym] ?? 0)),
            Number(p.total || 0),
            Number(p.total_pagable ?? p.total ?? 0),
            p.pagar ? 'SI' : (p.decision ? 'NO' : 'POR DECIDIR'),
        ]),
        nombre: `bono_semestral_${sem}`,
    };
}

// ── El historial de cambios de una meta (Confirmación) ──────────────────────
// Lo que dice cada renglón de «quién movió la meta», escrito UNA vez para el
// portal (`TabConfirmacion`) y la app (`componentes/metas/Confirmacion`).
export const EVENTO_DE_META = {
    propuesta_generada: 'la propuso en',
    propuesta_recalculada: 'la recalculó en',
    recalculada_por_formula: 'la recalculó en',
    confirmada: 'la confirmó en',
    aprobada: 'la aprobó en',
    aprobada_con_ajuste: 'la aprobó con ajuste en',
    devuelta: 'la devolvió',
    ingreso_manual: 'la escribió a mano en',
    gasto_cargado: 'le sumó un gasto; quedó en',
    gasto_anulado: 'anuló un gasto; quedó en',
    reabierta_por_gasto: 'la reabrió por un gasto en',
};
export const EVENTO_DE_META_SIN_MONTO = new Set(['devuelta']);

/** Un cambio leído: qué hizo, en cuánto quedó y cuánto la movió (null si no aplica). */
export function cambioDeMeta(cb) {
    const antes = cb.monto_antes != null ? Number(cb.monto_antes) : null;
    const despues = cb.monto_despues != null ? Number(cb.monto_despues) : null;
    const conMonto = !EVENTO_DE_META_SIN_MONTO.has(cb.evento);
    const mov = antes > 0 && despues != null && conMonto ? Math.round((despues - antes) * 100) / 100 : null;
    return {
        texto: EVENTO_DE_META[cb.evento] || String(cb.evento || '').replace(/_/g, ' '),
        despues: conMonto ? despues : null,
        mov,
        pct: mov != null && antes > 0 ? Math.abs(mov / antes) * 100 : null,
    };
}

/** Los cambios agrupados por meta, en el orden en que llegan (más viejo primero). */
export function cambiosPorMeta(lista) {
    const porMeta = {};
    for (const c of lista || []) (porMeta[c.meta_id] ||= []).push(c);
    return porMeta;
}
