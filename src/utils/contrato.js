/**
 * Las reglas del contrato que el portal tiene que conocer.
 *
 * Todo lo de acá sale del Código de Trabajo verificado el 2026-08-26 contra el
 * texto publicado por la Asamblea Legislativa, no de memoria. Cada función dice
 * su artículo.
 */

/** Art. 18: el tercer ejemplar va al Ministerio dentro de los OCHO días. */
export const PLAZO_MTPS_DIAS = 8;

/**
 * ¿Es un contrato CIVIL y no laboral?
 *
 * Servicios profesionales es un contrato civil. La diferencia no es de
 * vocabulario: arrastra que no haya jornada, ni ISSS ni AFP patronal, ni
 * aguinaldo, ni vacaciones, ni indemnización; que se retenga el 10% de renta; y
 * que **no se remita al Ministerio de Trabajo** — el Art. 18 es para contratos
 * DE TRABAJO.
 */
export const esContratoCivil = (tipo) => tipo === 'SERVICIOS';

/**
 * Art. 20: se PRESUME contrato de trabajo con prestar servicios más de dos días
 * consecutivos, o probando subordinación aunque sea menos tiempo.
 *
 * Por eso fijarle jornada a alguien por servicios profesionales es escribir el
 * indicio de subordinación dentro del propio contrato. La pantalla lo advierte;
 * no lo bloquea, porque quién es subordinado y quién no es una decisión de la
 * empresa y de su abogado, no del formulario.
 */
export const ART20_ADVERTENCIA =
    'Servicios profesionales es un contrato civil, no laboral. El Art. 20 presume ' +
    'contrato de trabajo con prestar servicios más de dos días seguidos o probando ' +
    'subordinación: si esta persona cumple horario en la sala y tiene jefe, la figura ' +
    'correcta es un contrato de trabajo.';

/** Fecha local a partir de 'YYYY-MM-DD'. Nunca `new Date(cadena)`: se lee como
 *  UTC y en El Salvador retrocede un día. */
function fechaLocal(iso) {
    if (!iso) return null;
    const [y, m, d] = String(iso).split('-').map(Number);
    if (!y || !m || !d) return null;
    return new Date(y, m - 1, d);
}

const DIA_MS = 24 * 60 * 60 * 1000;

/**
 * Estado de la remisión al Ministerio de Trabajo.
 *
 * `aplica` es lo primero que hay que mirar: un contrato civil no se remite, y
 * un contrato sin fecha de firma todavía no empezó a contar. Devolver
 * `diasRestantes: 8` para un contrato de servicios profesionales sería inventar
 * una obligación que no existe.
 *
 * El plazo cuenta desde la CELEBRACIÓN (Art. 18), que no es la fecha de inicio
 * de labores: se firma un día y se empieza otro.
 */
export function estadoRemisionMtps(datos, hoy = new Date()) {
    const tipo = datos?.contract_type;
    const firma = fechaLocal(datos?.contrato_fecha_celebracion);

    if (esContratoCivil(tipo)) {
        return { aplica: false, motivo: 'Un contrato de servicios profesionales es civil: no se remite al Ministerio de Trabajo.' };
    }
    if (!firma) {
        return { aplica: false, motivo: 'El plazo empieza a contar desde la fecha de la firma.' };
    }
    // ── El plazo cuenta desde el ÚLTIMO acto, no desde la firma ─────────────
    //
    // El Art. 18 dice «dentro de los ocho días siguientes al de su celebración,
    // MODIFICACIÓN O PRÓRROGA»: cada prórroga vuelve a disparar el plazo y exige
    // un tercer ejemplar nuevo. El portal contaba sólo desde la firma, así que
    // una ficha prorrogada mostraba «remitido» para siempre — la prórroga se
    // quedaba sin remitir y nada lo decía.
    //
    // Se toma la prórroga más reciente: su `firmada` (el día que se firmó,
    // desde 2026-11-20 lo guarda la acción «Prórroga de contrato») o, en las
    // de antes, su `desde`. `desde` es el fin del contrato anterior y no el
    // acto: contar desde ahí quitaba los días entre el vencimiento y la firma.
    // Y `mtps_remitido_fecha` se compara CONTRA esa fecha — una remisión
    // anterior a la última prórroga no cubre esa prórroga.
    const prorrogas = Array.isArray(datos?.contrato_prorrogas) ? datos.contrato_prorrogas : [];
    let acto = firma;
    let porProrroga = false;
    for (const p of prorrogas) {
        const d = fechaLocal(p?.firmada || p?.desde);
        if (d && d > acto) { acto = d; porProrroga = true; }
    }

    const remitido = fechaLocal(datos?.mtps_remitido_fecha);
    if (remitido && remitido >= acto) {
        return { aplica: true, remitido: true, fecha: datos.mtps_remitido_fecha, porProrroga };
    }

    const limite = new Date(acto.getTime() + PLAZO_MTPS_DIAS * DIA_MS);
    const cero = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
    const dias = Math.round((limite - cero) / DIA_MS);

    return {
        aplica: true,
        remitido: false,
        porProrroga,
        diasRestantes: dias,
        vencido: dias < 0,
        limite: `${limite.getFullYear()}-${String(limite.getMonth() + 1).padStart(2, '0')}-${String(limite.getDate()).padStart(2, '0')}`,
    };
}

/**
 * ── El horario, para el CONTRATO ────────────────────────────────────────────
 *
 * El Art. 23 nº 7 exige que el contrato diga «el horario de trabajo». Con turnos
 * que rotan cada quince días, escribir un horario fijo lo vuelve falso a los
 * quince días — y cambiarlo obligaría a modificar TODOS los contratos.
 *
 * El propio Código resuelve el problema: su **Art. 304** manda que el horario
 * viva en el reglamento interno («horas de entrada y salida», «horas y lapsos
 * destinados para las comidas»). Así que el contrato lo cumple por REMISIÓN: la
 * sala y el régimen de turnos, apuntando al reglamento donde están escritos.
 *
 * Es la misma mecánica del lugar de pago (Art. 128) — el Código pone el dato en
 * el reglamento y el contrato lo referencia.
 *
 * ⚠️ Esto NO es el catálogo de turnos. El catálogo y los horarios semanales se
 * arman en el módulo de horarios, que es donde se decide quién trabaja qué día.
 * Acá sólo se redacta la frase que va en el papel.
 */
const HORARIO_FIJO_ADMINISTRATIVO =
    'De lunes a viernes de 8:00 a.m. a 12:00 m. y de 1:00 p.m. a 5:00 p.m., con pausa '
    + 'alimenticia de 12:00 m. a 1:00 p.m. Sábado de 8:00 a.m. a 12:00 m. Domingo, día de descanso.';

/** Las áreas que NO rotan: su horario es fijo y el contrato puede decirlo entero. */
const AREAS_DE_HORARIO_FIJO = /administra|bodega|compras/i;

/**
 * @param {string} sala  el nombre del área de trabajo de la persona
 * @returns {{ fijo: boolean, texto: string }}
 */
export function horarioParaElContrato(sala) {
    if (!sala) {
        return { fijo: false, texto: 'Se define al elegir el área de trabajo.' };
    }
    if (AREAS_DE_HORARIO_FIJO.test(sala)) {
        return { fijo: true, texto: HORARIO_FIJO_ADMINISTRATIVO };
    }
    return {
        fijo: false,
        texto: `Turnos rotativos cada quince días, conforme a los horarios establecidos para ${sala} `
             + 'en el Reglamento Interno de Trabajo.',
    };
}

/**
 * ── El OTRO plazo de ocho días, y no es el del Ministerio ───────────────────
 *
 * El portal ya vigilaba uno: desde la FIRMA, ocho días para remitirle el
 * ejemplar a la Dirección General de Trabajo. Pero el reglamento interno abre un
 * segundo reloj, antes que ése, y nadie lo miraba. Su **Art. 11**:
 *
 *   «El contrato individual de trabajo se firmará en los primeros OCHO DÍAS a
 *    partir que el(la) trabajador(a) ha comenzado a laborar para la Empresa.»
 *
 * O sea que los relojes son dos y en cadena: de **inicio de labores** a firma, y
 * de **firma** a Ministerio. Vigilar sólo el segundo deja pasar el caso peor —
 * alguien trabajando hace un mes sin contrato firmado— porque mientras no haya
 * firma el aviso del Ministerio dice, con toda razón, que el plazo «todavía no
 * empezó a contar».
 *
 * @returns `aplica:false` mientras no haya fecha de inicio, o si ya se firmó:
 *   un plazo cumplido no necesita cuenta regresiva.
 */
export function estadoFirmaDelContrato(datos, hoy = new Date()) {
    const inicio = fechaLocal(datos?.hire_date);
    const firma = fechaLocal(datos?.contrato_fecha_celebracion);

    if (esContratoCivil(datos?.contract_type)) {
        return { aplica: false, motivo: 'Un contrato de servicios profesionales es civil: no lo alcanza este plazo.' };
    }
    if (!inicio) {
        return { aplica: false, motivo: 'El plazo empieza el día que la persona comienza a trabajar.' };
    }
    if (firma) return { aplica: true, firmado: true, fecha: datos.contrato_fecha_celebracion };

    const limite = new Date(inicio.getTime() + PLAZO_MTPS_DIAS * DIA_MS);
    const cero = new Date(hoy.getFullYear(), hoy.getMonth(), hoy.getDate());
    const dias = Math.round((limite - cero) / DIA_MS);

    return {
        aplica: true,
        firmado: false,
        diasRestantes: dias,
        vencido: dias < 0,
        limite: `${limite.getFullYear()}-${String(limite.getMonth() + 1).padStart(2, '0')}-${String(limite.getDate()).padStart(2, '0')}`,
    };
}

/**
 * Art. 126 — formas de estipulación del salario.
 *
 * No es una etiqueta: el Art. 130 hace depender de ella CUÁNDO el pago se
 * vuelve exigible. Por eso cada opción lleva su plazo en la descripción — es el
 * dato que la vuelve una decisión y no un desplegable más.
 */
export const FORMA_ESTIPULACION_OPTIONS = [
    { value: 'TIEMPO',   label: 'Por unidad de tiempo' },
    { value: 'OBRA',     label: 'Por unidad de obra' },
    { value: 'MIXTO',    label: 'Sistema mixto' },
    { value: 'TAREA',    label: 'Por tarea' },
    { value: 'COMISION', label: 'Por comisión' },
];

/** Cuándo se vuelve exigible el pago, según la estipulación (Art. 130). */
export const PLAZO_DE_PAGO = {
    TIEMPO:   'Al vencer el período (semana, quincena o mes), o el día hábil anterior.',
    OBRA:     'Dentro de los dos días siguientes a la entrega o el recuento.',
    MIXTO:    'Dentro de los dos días siguientes a la entrega o el recuento.',
    TAREA:    'Dentro de los dos días siguientes a la entrega o el recuento.',
    COMISION: 'Al liquidar, y la liquidación se hace por lo menos cada quince días.',
};

/**
 * Art. 120 y Art. 30 nº9. Dos opciones y ninguna es un vale: la ley exige
 * moneda de curso legal y prohíbe expresamente fichas, vales, pagarés y
 * cupones. Un catálogo que incluye lo prohibido invita a elegirlo.
 */
/**
 * ── El lugar de pago NO es texto libre ──────────────────────────────────────
 *
 * El Art. 23 nº 9 exige que el contrato escrito diga «Forma, período y **lugar**
 * de pago» — las tres, y sin excepción por el medio: también cuando se paga por
 * transferencia. Y el Art. 128 dice de dónde sale ese lugar, en este orden:
 *
 *   «El salario debe pagarse en el LUGAR CONVENIDO o en el establecido por el
 *    reglamento interno de trabajo y, a falta de estipulación, en el
 *    acostumbrado o donde el trabajador preste sus servicios.»
 *
 * ── Por qué es el banco, y no las oficinas ──────────────────────────────────
 *
 * Hasta hoy las opciones eran «en las oficinas de la empresa» o «en su lugar de
 * trabajo», copiadas del Art. 40 del reglamento interno. Pero ese mismo Art. 40
 * ya había elegido el MEDIO —«transferencia bancaria electrónica o cheque», sin
 * efectivo— y con esa decisión nadie va a una oficina a cobrar: el dinero
 * aparece en la cuenta que la persona indicó. Estipular «en las oficinas» era
 * escribir en el contrato un lugar donde el pago no ocurre.
 *
 * El lugar real es el banco que se acuerda con cada trabajador, y ése es el
 * primer supuesto del Art. 128 — el LUGAR CONVENIDO, que la ley pone antes que
 * el reglamento. Corregido por el usuario el 2026-08-28.
 *
 * Sigue siendo un catálogo y no texto libre: el lugar de pago es una cláusula
 * del contrato, no una nota, y un campo abierto invita a escribir un lugar que
 * después hay que defender.
 *
 * ── Y el lugar equivocado no es un detalle ──────────────────────────────────
 *
 * Art. 129: está prohibido pagar en centros de vicio, lugares de recreo,
 * expendios de bebidas embriagantes y **tiendas de ventas al por menor**, «a no
 * ser que se trate de los trabajadores de esos establecimientos» — que es
 * justamente el caso de una sala. La sanción es dura: «El pago efectuado en
 * contravención a lo dispuesto en el inciso anterior, SE TENDRÁ POR NO HECHO.»
 * Pagar a la cuenta del banco deja ese riesgo afuera por completo.
 */
export const LUGAR_PAGO_OPTIONS = [
    { value: 'BANCO', label: 'En el banco acordado con el trabajador' },
];

/** Lo que hay que saber al elegirlo, en términos del Código. */
export const REGLAMENTO_LUGAR_PAGO =
    'El Código admite el lugar convenido con el trabajador (Art. 128), y aquí el pago '
    + 'va por transferencia o cheque: el lugar es el banco que se acuerda con la persona.';

export const MEDIO_PAGO_OPTIONS = [
    // ── Sin «Efectivo», y no es una omisión ─────────────────────────────────
    //
    // El Código lo permitiría —lo que exige el Art. 120 es moneda de curso
    // legal—, pero el REGLAMENTO INTERNO de esta empresa ya eligió, y su Art. 40
    // está aprobado por la Dirección General de Trabajo:
    //
    //   «Los métodos de pago serán por medio de transferencia bancaria
    //    electrónica o cheque.»
    //
    // Un catálogo con «Efectivo» dejaba estipular en el contrato un medio que el
    // propio reglamento de la empresa no contempla — y el contrato y el
    // reglamento se leen juntos en una inspección. La ley pone el piso; el
    // reglamento, que la empresa escribió y le aprobaron, pone el suyo más
    // arriba. Lo que manda acá es el más alto.
    { value: 'TRANSFERENCIA', label: 'Transferencia o depósito' },
    { value: 'CHEQUE',        label: 'Cheque' },
];

/** Los tres tipos de contrato del alta — el formulario del portal y el de la app. */
export const TIPOS_DE_CONTRATO = [
    { value: 'INDEFINIDO', label: 'Indefinido (Fijo)' },
    { value: 'TEMPORAL', label: 'Temporal' },
    { value: 'SERVICIOS', label: 'Servicios profesionales' },
];

/**
 * Cómo se le paga a alguien según su contrato (2026-12-23). El ÚNICO sitio que
 * lo decide: lo leen el cálculo de la planilla, la boleta y las pantallas.
 *
 * SERVICIOS: el honorario de la quincena menos el 10 % de renta, sin ISSS ni
 * AFP (decisión del usuario). Todo lo demás, vacío y desconocido incluidos, se
 * calcula como empleado: `tipoDeContratoDesconocido` es quien lo avisa.
 */
export const REGIMEN_LABORAL = 'LABORAL';
export const REGIMEN_SERVICIOS = 'SERVICIOS';
export const RENTA_POR_SERVICIOS = 0.10;
/** Lo que dicen las pantallas donde a un contrato por servicios no le toca nada. */
export const SIN_PRESTACION = 'Contrato por servicios: no lleva esta prestación';
// Gemelo: `public.regimen_de_pago`. Los dos se cambian juntos.
export const regimenDePago = (tipo) => (esContratoCivil(tipo) ? REGIMEN_SERVICIOS : REGIMEN_LABORAL);
export const tipoDeContratoDesconocido = (tipo) => !TIPOS_DE_CONTRATO.some((t) => t.value === tipo);

/** El temporal y el de servicios tienen plazo: llevan fecha de fin. */
export const contratoConPlazo = (tipo) => tipo === 'TEMPORAL' || tipo === 'SERVICIOS';

/**
 * Por qué a esta persona no le toca una prestación, o `null` si le toca. El
 * propietario no lleva ninguna de las cuatro (usuario, 2026-12-23). Gemelo:
 * `sin_prestacion_por_servicios` y `sin_prestacion_por_propietario` en la base.
 * @param {{ contract_type?: string|null, es_propietario?: boolean|null } | null | undefined} persona
 * @param {'aguinaldo'|'Quincena 25'|'vacaciones'|'liquidación'} que
 */
export function motivoSinPrestacion(persona, que) {
    if (regimenDePago(persona?.contract_type) === REGIMEN_SERVICIOS) return SIN_PRESTACION;
    return persona?.es_propietario === true ? `Propietario: no lleva ${que}` : null;
}
