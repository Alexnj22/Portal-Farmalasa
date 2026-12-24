// ── Encuestas a clientes — la lógica que no conoce al navegador ─────────────
//
// Plan: docs/planes-cerrados/PLAN-ENCUESTAS-A-CLIENTES-2026-10-01.md. Las reglas que importan
// (quién aprueba, que lo aprobado no se edite, si una encuesta está lista para
// revisarse) viven en la base —migración `encuestas_clientes_base`—. Esto es lo
// que la pantalla necesita para construir y pintar.
//
// El cuestionario es un jsonb `{ secciones: [{ id, titulo, descripcion,
// preguntas: [...] }] }`. Cada pregunta:
//   { id, tipo, texto, ayuda?, obligatoria, dimension?, opciones?, escala?, condicion? }
// `condicion` = { pregunta, operador, valor }: la pregunta sólo se muestra si
// la respuesta a otra ANTERIOR cumple. La base rechaza una condición que mire
// hacia adelante.

import { hoySV, sumarDias } from './fecha';

/**
 * Tipos de pregunta. Deben coincidir con `v_tipos` de
 * `encuesta_cliente_problemas_de`. `numerica` = su respuesta es un número que
 * se puede promediar y comparar con `<`/`>`.
 */
export const TIPOS_PREGUNTA = [
    { value: 'nps',      label: 'Recomendación (0 a 10)', corto: 'NPS',       icono: 'Gauge',        numerica: true,
      ayuda: 'La pregunta estándar de lealtad. Mide promotores (9-10) contra detractores (0-6).' },
    { value: 'csat',     label: 'Satisfacción con caritas', corto: 'Caritas', icono: 'Smile',        numerica: true,
      ayuda: 'Cinco caritas, de muy insatisfecho a muy satisfecho.' },
    { value: 'likert',   label: 'Escala de acuerdo (1 a 5)', corto: 'Acuerdo', icono: 'SlidersHorizontal', numerica: true,
      ayuda: 'Una afirmación y qué tan de acuerdo está: de «Nada» a «Totalmente».' },
    { value: 'unica',    label: 'Opción única',          corto: 'Única',      icono: 'CircleDot',    opciones: true,
      ayuda: 'Elige una sola respuesta de la lista.' },
    { value: 'multiple', label: 'Opción múltiple',       corto: 'Múltiple',   icono: 'ListChecks',   opciones: true,
      ayuda: 'Puede marcar varias.' },
    { value: 'si_no',    label: 'Sí o no',               corto: 'Sí/No',      icono: 'ToggleRight',
      ayuda: 'Dos botones grandes.' },
    { value: 'ranking',  label: 'Ordenar por importancia', corto: 'Ordenar',  icono: 'ArrowDownUp',  opciones: true,
      ayuda: 'Ordena las opciones de la más a la menos importante.' },
    { value: 'numero',   label: 'Número',                corto: 'Número',     icono: 'Hash',         numerica: true,
      ayuda: 'Una cantidad: edad, veces que nos visita al mes…' },
    { value: 'texto',    label: 'Respuesta abierta',     corto: 'Abierta',    icono: 'MessageSquareText',
      ayuda: 'Que lo cuente con sus palabras.' },
];
export const tipoDe = (v) => TIPOS_PREGUNTA.find((t) => t.value === v) || TIPOS_PREGUNTA[TIPOS_PREGUNTA.length - 1];

/** Las caritas del CSAT y los rótulos del Likert, de 1 a 5. */
export const CARITAS = [
    { valor: 1, emoji: '😠', label: 'Muy insatisfecho' },
    { valor: 2, emoji: '🙁', label: 'Insatisfecho' },
    { valor: 3, emoji: '😐', label: 'Normal' },
    { valor: 4, emoji: '🙂', label: 'Satisfecho' },
    { valor: 5, emoji: '😄', label: 'Muy satisfecho' },
];
export const ACUERDO = ['Nada de acuerdo', 'En desacuerdo', 'Neutral', 'De acuerdo', 'Totalmente de acuerdo'];


/** El ciclo. Deben coincidir con el CHECK de `encuestas_cliente.estado`. */
export const ESTADOS = {
    borrador:    { label: 'Borrador',    variant: 'neutral', texto: 'Se está diseñando. Cuando esté lista, envíala a revisión.' },
    en_revision: { label: 'En revisión', variant: 'warning',   texto: 'Esperando la aprobación de gerencia. Mientras tanto no se edita.' },
    aprobada:    { label: 'Aprobada',    variant: 'success', texto: 'Aprobada. Ya se puede publicar para empezar a aplicarla.' },
    publicada:   { label: 'En campo',    variant: 'info',   texto: 'Publicada: se está aplicando. Se cierra sola al llegar a la fecha o a la meta.' },
    cerrada:     { label: 'Cerrada',     variant: 'neutral', texto: 'Ya no recibe respuestas. Para repetirla, duplícala.' },
    archivada:   { label: 'Archivada',   variant: 'neutral', texto: 'Guardada fuera de la lista principal.' },
};
export const estadoDe = (e) => ESTADOS[e] || ESTADOS.borrador;

/** Qué se ve en cada pestaña de la lista. */
export const GRUPOS = {
    diseno:   ['borrador', 'en_revision', 'aprobada'],
    campo:    ['publicada'],
    cerradas: ['cerrada', 'archivada'],
};

export const CANALES = [
    { value: 'qr',         label: 'QR o enlace',  icono: 'QrCode',     ayuda: 'El cliente responde desde su teléfono, sin iniciar sesión.' },
    { value: 'entrevista', label: 'Entrevista',   icono: 'Mic',        ayuda: 'Alguien del equipo la aplica desde el portal.' },
    { value: 'kiosco',     label: 'Tablet en la sucursal', icono: 'Tablet',   ayuda: 'Un dispositivo en el mostrador donde el cliente responde.' },
    { value: 'campo',      label: 'Campo (fuera de las sucursales)', icono: 'MapPin', ayuda: 'Un encuestador la aplica fuera de las sucursales, en mercados, parques o la calle. Se guarda dónde.' },
    { value: 'app',        label: 'App de clientes', icono: 'Smartphone', ayuda: 'Aparece en la app Puntos Salud; una respuesta por cliente, y los puntos se acreditan solos.' },
];
/**
 * Las respuestas de campo no tienen sucursal: en los filtros y en «por
 * sucursal» van con este id. No es 0: 0 ya significa «todas» en los resúmenes.
 */
export const CAMPO = -1;
/** ¿Esta fila de respuesta (o de «por sucursal») es de campo? */
export const esDeCampo = (branchId) => branchId == null || Number(branchId) === CAMPO;

export const canalDe = (v) => CANALES.find((c) => c.value === v) || { value: v, label: v };

export const INCENTIVOS = [
    { value: 'ninguno', label: 'Sin incentivo' },
    { value: 'puntos',  label: 'Puntos' },
    { value: 'muestra', label: 'Muestra médica' },
];

/** Operadores de una condición, según el tipo de la pregunta que se mira. */
export function operadoresPara(tipo) {
    if (tipoDe(tipo).numerica) {
        return [
            { value: '<=', label: 'es menor o igual a' },
            { value: '>=', label: 'es mayor o igual a' },
            { value: '=',  label: 'es igual a' },
        ];
    }
    if (tipo === 'si_no') return [{ value: '=', label: 'es' }];
    if (tipo === 'unica' || tipo === 'multiple') return [{ value: 'incluye', label: 'es / incluye' }];
    return [];
}
export const puedeSerCondicion = (tipo) => operadoresPara(tipo).length > 0;

// ── Construir ──────────────────────────────────────────────────────────────

/** Un id corto que no choque con los que ya hay en el cuestionario. */
export function idNuevo(usados = [], prefijo = 'p') {
    const set = new Set(usados);
    for (;;) {
        const id = `${prefijo}${Math.random().toString(36).slice(2, 8)}`;
        if (!set.has(id)) return id;
    }
}

export const idsDe = (cuestionario) => (cuestionario?.secciones || [])
    .flatMap((s) => [s.id, ...(s.preguntas || []).map((p) => p.id)]);

export function nuevaPregunta(tipo, usados) {
    const p = { id: idNuevo(usados), tipo, texto: '', obligatoria: tipo !== 'texto' };
    if (tipoDe(tipo).opciones) {
        p.opciones = [{ id: 'a', texto: '' }, { id: 'b', texto: '' }];
    }
    return p;
}

export function nuevaSeccion(usados, titulo = '') {
    return { id: idNuevo(usados, 's'), titulo, preguntas: [] };
}

/** Una opción nueva con la letra siguiente libre. */
export function nuevaOpcion(opciones = []) {
    const usadas = new Set(opciones.map((o) => o.id));
    let i = 0;
    while (usadas.has(String.fromCharCode(97 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : ''))) i += 1;
    return { id: String.fromCharCode(97 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : ''), texto: '' };
}

/** Mueve el elemento `i` a `i + delta` dentro de una copia del arreglo. */
export function mover(lista, i, delta) {
    const j = i + delta;
    if (j < 0 || j >= lista.length) return lista;
    const n = [...lista];
    [n[i], n[j]] = [n[j], n[i]];
    return n;
}

/**
 * Todas las preguntas en orden, con su número (1, 2, 3…).
 *
 * `numero` cuenta todas: es la posición en el diseño. `numeroVisible` es el
 * que ve quien contesta y no cuenta las condicionales (el «¿Cuál?» de «Otro»),
 * que quedan en null. Sin esto, la entrevista decía «Pregunta 5 de 10» sobre
 * una pregunta numerada «7.» (2026-11-19).
 */
export function preguntasEnOrden(cuestionario) {
    let n = 0;
    let v = 0;
    return (cuestionario?.secciones || []).flatMap((s) => (s.preguntas || [])
        .map((p) => ({ ...p, numero: (n += 1), numeroVisible: p.condicion ? null : (v += 1), seccionId: s.id })));
}

/**
 * Cuántas preguntas le van a hacer al cliente: sin las condicionales (el
 * «¿Cuál?» de «Otro»). La tarjeta de Aplicar decía «15 preguntas» de una
 * encuesta de 10 (2026-11-19).
 */
export function cuantasPreguntas(cuestionario) {
    return preguntasEnOrden(cuestionario).filter((p) => p.numeroVisible).length;
}

/**
 * Al cambiar el tipo de una pregunta se conserva lo que sigue teniendo sentido
 * (texto, dimensión, obligatoria) y se descarta lo que no (opciones de un
 * tipo sin opciones).
 */
export function cambiarTipo(pregunta, tipo) {
    const n = { ...pregunta, tipo };
    if (tipoDe(tipo).opciones) {
        if (!n.opciones?.length) n.opciones = [{ id: 'a', texto: '' }, { id: 'b', texto: '' }];
    } else {
        delete n.opciones;
    }
    if (tipo !== 'multiple') {
        delete n.maximo;
        if (n.opciones) n.opciones = n.opciones.map((o) => { const copia = { ...o }; delete copia.exclusiva; return copia; });
    }
    return n;
}

/**
 * Cuántas opciones se pueden marcar en una «múltiple»: un entero de 1 en
 * adelante, o `null` = todas las que quiera. Gemela de la regla de
 * `encuesta_cliente_limpiar` (migración `encuestas_clientes_maximo_multiple`).
 */
export function maximoDe(pregunta) {
    if (pregunta?.tipo !== 'multiple') return null;
    const n = Number(pregunta.maximo);
    return pregunta.maximo != null && Number.isInteger(n) && n >= 1 ? n : null;
}

/**
 * Los ids de las opciones que «excluyen a las demás» en una «múltiple»
 * («Ninguno», «No he tenido necesidad»): marcada, va sola. Gemela de la regla
 * de `encuesta_cliente_limpiar` (migración `encuestas_clientes_opcion_exclusiva`).
 */
export function exclusivasDe(pregunta) {
    if (pregunta?.tipo !== 'multiple') return [];
    return (pregunta.opciones || []).filter((o) => o.exclusiva === true).map((o) => o.id);
}

/**
 * Marcar o desmarcar una opción de una «múltiple» sin pasar del máximo.
 * Marcar una exclusiva deja sólo ésa; marcar otra quita las exclusivas.
 */
export function alternarOpcion(marcadas, id, maximo = null, exclusivas = []) {
    const m = Array.isArray(marcadas) ? marcadas : [];
    if (m.includes(id)) return m.filter((x) => x !== id);
    if (exclusivas.includes(id)) return [id];
    const sinExclusivas = m.filter((x) => !exclusivas.includes(x));
    if (maximo && sinExclusivas.length >= maximo) return m;
    return [...sinExclusivas, id];
}

/** El aviso debajo de una «múltiple» con máximo: «Puedes marcar hasta 3.» */
export function textoDeMaximo(maximo) {
    if (!maximo) return '';
    return maximo === 1 ? 'Puedes marcar sólo 1.' : `Puedes marcar hasta ${maximo}.`;
}

/** La pregunta sin su condición (se muestra siempre). */
export function sinCondicion(p) {
    const r = { ...p };
    delete r.condicion;
    return r;
}

/**
 * Quitar una pregunta deja huérfanas las condiciones que la miraban: se borran
 * también, o esas preguntas quedarían escondidas para siempre.
 */
export function quitarPregunta(cuestionario, preguntaId) {
    return {
        ...cuestionario,
        secciones: (cuestionario.secciones || []).map((s) => ({
            ...s,
            preguntas: (s.preguntas || [])
                .filter((p) => p.id !== preguntaId)
                .map((p) => (p.condicion?.pregunta === preguntaId ? sinCondicion(p) : p)),
        })),
    };
}

// ── Contestar ──────────────────────────────────────────────────────────────

/**
 * ¿Se muestra esta pregunta con lo que lleva contestado? La misma regla la
 * usan la vista previa y (fase 2) el formulario real: si divergieran, el
 * revisor aprobaría un recorrido que el cliente no hace.
 */
export function cumpleCondicion(condicion, respuestas = {}) {
    if (!condicion || !condicion.pregunta) return true;
    const r = respuestas[condicion.pregunta];
    if (r === undefined || r === null || r === '') return false;
    const v = condicion.valor;
    // Con la verdad de `encuesta_cliente_cumple`, no con la de JavaScript: una
    // comparación numérica exige que la respuesta SEA un número. `Number(true)`
    // da 1, así que un Sí/No mirado con «≤ 6» se mostraba acá y la base lo
    // descartaba en silencio.
    const esNum = typeof r === 'number';
    switch (condicion.operador) {
        case '<=': return esNum && r <= Number(v);
        case '>=': return esNum && r >= Number(v);
        case '=':  return typeof v === 'boolean' ? r === v : esNum && r === Number(v);
        case 'incluye': return Array.isArray(r) ? r.includes(v) : r === v;
        default: return true;
    }
}

/** Las opciones que se muestran: las que tienen texto (la base hace `btrim`). */
export const opcionesConTexto = (p) => (p?.opciones || []).filter((o) => String(o?.texto ?? '').trim() !== '');

/**
 * Los tres tramos de la recomendación (0–10), con el mismo corte que el NPS:
 * 0–6 detractor, 7–8 pasivo, 9–10 promotor. `tono` es el nombre del color, no
 * el color: cada pantalla lo traduce a su token.
 *
 * Existe porque una entrevista de Salud 4 (2026-11-11) guardó satisfacción 10
 * y recomendación 2 en la misma respuesta: la cuadrícula del 0 al 10 se parte
 * en dos filas en el teléfono, «Nada probable / Muy probable» quedaban debajo
 * de la segunda, y la pregunta no decía la escala. Ahora cada tramo se ve, y
 * lo marcado se repite en palabras para que el entrevistador lo confirme.
 */
export const TRAMOS_NPS = [
    { desde: 0, hasta: 6,  label: 'Poco probable', tono: 'danger' },
    { desde: 7, hasta: 8,  label: 'Probable',      tono: 'warning' },
    { desde: 9, hasta: 10, label: 'Muy probable',  tono: 'success' },
];
export const tramoNps = (n) => (typeof n === 'number' ? TRAMOS_NPS.find((t) => n >= t.desde && n <= t.hasta) || null : null);

const nombraLaEscala = (texto, min, max) =>
    new RegExp(`\\b${min}\\b`).test(texto || '') && new RegExp(`\\b${max}\\b`).test(texto || '');

/**
 * Lo que el entrevistador tiene que leerle al cliente cuando la pregunta de
 * recomendación no dice su escala (el cliente no ve la pantalla). Si el texto
 * ya nombra el 0 y el 10, no hace falta. Para cualquier otra pregunta, null.
 */
export function guionDeEscala(p) {
    if (p?.tipo === 'unica') {
        const e = escalaNumerica(p);
        if (!e || nombraLaEscala(p.texto, e.min, e.max)) return null;
        return `Léale la escala: del ${e.min} al ${e.max}${e.etiquetaMin && e.etiquetaMax ? `, donde ${e.min} es «${e.etiquetaMin}» y ${e.max} es «${e.etiquetaMax}»` : ''}.`;
    }
    return guionNps(p);
}

/**
 * Una «opción única» cuyas opciones son números seguidos (1, 2, … 10) es una
 * ESCALA escrita a mano: el constructor no tiene un tipo «del 1 al 10», así
 * que la encuesta de noviembre de 2026 armó satisfacción y confianza así, y se
 * pintaban como diez barras apiladas que llenaban el teléfono sin decir qué
 * era cada punta. Con esto la pantalla la reconoce y la pinta como escala; la
 * respuesta guardada sigue siendo el id de la opción, igual que antes.
 *
 * Las etiquetas de las puntas salen de la ayuda si la escribieron con la forma
 * «1 = nada satisfecho · 10 = muy satisfecho»; si no, quedan en null.
 * Devuelve null si no es una escala (menos de 3 opciones, o no seguidas).
 */
export function escalaNumerica(p) {
    if (p?.tipo !== 'unica') return null;
    const ops = opcionesConTexto(p);
    if (ops.length < 3 || ops.length > 11) return null;
    const nums = ops.map((o) => (/^\s*\d{1,2}\s*$/.test(o.texto) ? Number(o.texto) : NaN));
    if (nums.some((n, i) => Number.isNaN(n) || (i > 0 && n !== nums[i - 1] + 1))) return null;
    const min = nums[0];
    const max = nums[nums.length - 1];
    const etiqueta = (n) => {
        const m = String(p.ayuda || '').match(new RegExp(`(?:^|[·,;|])\\s*${n}\\s*=\\s*([^·,;|]+)`));
        return m ? m[1].trim() : null;
    };
    return { min, max, etiquetaMin: etiqueta(min), etiquetaMax: etiqueta(max), opciones: ops.map((o, i) => ({ ...o, n: nums[i] })) };
}

/**
 * La escala que pinta el formulario para CUALQUIER pregunta de puntaje: la de
 * recomendación (0–10) y las «opción única» de números seguidos (1–10).
 *
 * Una sola forma a propósito (2026-11-14). La de recomendación se pintaba
 * distinta —semáforo rojo/ámbar/verde, filas 0–6 y 7–10, leyenda de tramos—
 * y las de satisfacción y confianza en gris con filas 1–5 y 6–10. En la
 * entrevista eso hacía pensar que se puntuaban distinto: un cliente con
 * satisfacción 10 quedó anotado con recomendación 3. Ahora las tres tienen la
 * misma cuadrícula (la segunda fila empieza en el 6 en las dos), el mismo
 * color al marcar y las puntas rotuladas. Los tramos (`TRAMOS_NPS`) siguen
 * existiendo para los RESULTADOS, no para capturar.
 *
 * Devuelve la forma de `escalaNumerica`; null si la pregunta no es de puntaje.
 */
export function escalaDePregunta(p) {
    if (p?.tipo === 'nps') {
        return {
            min: 0, max: 10, etiquetaMin: 'nada probable', etiquetaMax: 'muy probable',
            opciones: Array.from({ length: 11 }, (_, n) => ({ id: n, n, texto: String(n) })),
        };
    }
    return escalaNumerica(p);
}

function guionNps(p) {
    if (p?.tipo !== 'nps') return null;
    if (/\b0\b/.test(p.texto || '') && /\b10\b/.test(p.texto || '')) return null;
    return 'Léale la escala: del 0 al 10, donde 0 es «nada probable» y 10 es «muy probable».';
}

/**
 * ¿Esta condición se puede cumplir mirando a esa pregunta? La misma regla que
 * `encuesta_cliente_problemas_de`: el operador del tipo, un valor del tipo y,
 * si mira opciones, una que exista y tenga texto.
 */
export function condicionValida(condicion, mirada, { exigeTexto = true } = {}) {
    if (!condicion?.pregunta || !mirada) return false;
    const { operador, valor } = condicion;
    if (tipoDe(mirada.tipo).numerica && mirada.tipo !== 'si_no') {
        return ['<=', '>=', '='].includes(operador) && typeof valor === 'number' && Number.isFinite(valor);
    }
    if (mirada.tipo === 'si_no') return operador === '=' && typeof valor === 'boolean';
    if (mirada.tipo === 'unica' || mirada.tipo === 'multiple') {
        const ops = exigeTexto ? opcionesConTexto(mirada) : (mirada.opciones || []);
        return operador === 'incluye' && ops.some((o) => o.id === valor);
    }
    return false;
}

/**
 * Quita las condiciones que ya no se pueden cumplir: la pregunta que miraban
 * cambió de tipo, perdió la opción elegida o quedó después. Sin esto, la
 * pregunta condicionada se esconde para siempre (o se muestra y la base la
 * descarta), y nada lo avisa. Se corre sobre todo el cuestionario después de
 * cada cambio del constructor.
 *
 * Una opción que existe pero está en blanco NO quita la condición: puede ser
 * que la estén reescribiendo. Ese caso lo marca la revisión previa de la base.
 */
export function limpiarCondiciones(cuestionario) {
    const anteriores = new Map();
    let cambio = false;
    const secciones = (cuestionario?.secciones || []).map((s) => {
        const preguntas = (s.preguntas || []).map((p) => {
            let q = p;
            if (p.condicion && !condicionValida(p.condicion, anteriores.get(p.condicion.pregunta), { exigeTexto: false })) {
                q = sinCondicion(p);
                cambio = true;
            }
            anteriores.set(q.id, q);
            return q;
        });
        return { ...s, preguntas };
    });
    return cambio ? { ...cuestionario, secciones } : cuestionario;
}

/**
 * Las preguntas que el cliente ve, en orden, y sólo las respuestas que cuentan.
 *
 * Se recorre EN ORDEN y cada condición se evalúa contra lo ya visible: una
 * respuesta que quedó escondida (porque el cliente cambió de opinión más
 * arriba) no puede abrir otra pregunta. Es exactamente lo que hace
 * `encuesta_cliente_limpiar` en la base; si divergieran, el cliente
 * contestaría un recorrido que la base rechaza.
 */
export function recorrido(cuestionario, respuestas = {}) {
    const visibles = [];
    const limpias = {};
    for (const p of preguntasEnOrden(cuestionario)) {
        if (!cumpleCondicion(p.condicion, limpias)) continue;
        visibles.push(p);
        const r = respuestas[p.id];
        const vacia = r === undefined || r === null || (typeof r === 'string' && !r.trim()) || (Array.isArray(r) && !r.length);
        if (!vacia) limpias[p.id] = typeof r === 'string' ? r.trim() : r;
    }
    return { visibles, limpias };
}

/** Las preguntas que el cliente ve, en orden, con lo que lleva contestado. */
export function preguntasVisibles(cuestionario, respuestas) {
    return recorrido(cuestionario, respuestas).visibles;
}

/** Un teléfono de El Salvador: 8 dígitos que empiezan en 2, 6 o 7. */
export function telefonoValido(texto) {
    const d = String(texto || '').replace(/\D/g, '').slice(-8);
    return /^[267]\d{7}$/.test(d);
}

/**
 * ¿Se pueden guardar los datos de contacto? Devuelve el motivo para no
 * hacerlo, o `null`. Sin consentimiento no se guarda nada; con él, hace falta
 * el teléfono o el nombre, y el teléfono, si viene, tiene que ser válido.
 */
export function motivoParaNoGuardarContacto(c) {
    if (!c?.consiente) return 'Para guardar los datos hay que aceptar el consentimiento.';
    if (!String(c.telefono || '').trim() && !String(c.nombre || '').trim()) return 'Escribe el teléfono o el nombre, o envía sin datos.';
    if (String(c.telefono || '').trim() && !telefonoValido(c.telefono)) return 'El teléfono debe tener 8 dígitos.';
    return null;
}

/** ¿Falta contestar alguna obligatoria visible? Devuelve la primera. */
export function primeraSinContestar(preguntas, respuestas = {}) {
    return preguntas.find((p) => {
        if (!p.obligatoria) return false;
        const r = respuestas[p.id];
        if (Array.isArray(r)) return r.length === 0;
        // Sólo espacios es vacío: la base hace `btrim` y la rechazaría.
        if (typeof r === 'string') return r.trim() === '';
        return r === undefined || r === null;
    }) || null;
}

/** Texto de una condición, para mostrarla en el constructor. */
export function textoDeCondicion(condicion, preguntas) {
    if (!condicion?.pregunta) return '';
    const p = preguntas.find((x) => x.id === condicion.pregunta);
    if (!p) return 'Depende de una pregunta que ya no existe';
    const op = operadoresPara(p.tipo).find((o) => o.value === condicion.operador)?.label || condicion.operador;
    let valor = condicion.valor;
    if (p.tipo === 'si_no') valor = condicion.valor ? 'Sí' : 'No';
    else if (p.opciones) valor = p.opciones.find((o) => o.id === condicion.valor)?.texto || '—';
    return `Sólo si la ${p.numero} ${op} ${valor}`;
}

// ── Muestra ────────────────────────────────────────────────────────────────

/**
 * Cuántas respuestas hacen falta para que el resultado represente a una
 * población de `N` clientes, con 95% de confianza y el margen dado. Es la
 * fórmula de proporciones con p = 0.5 (el peor caso) y corrección por
 * población finita. Una SUGERENCIA: la meta la decide marketing.
 */
export function muestraSugerida(N, margen = 0.05, z = 1.96) {
    if (!N || N <= 0) return null;
    const n0 = (z * z * 0.25) / (margen * margen);
    return Math.ceil(n0 / (1 + (n0 - 1) / N));
}

/**
 * Meta total de una encuesta: la general o la suma de las cuotas. Con zonas de
 * campo que tienen meta, éstas reemplazan a la general (la encuesta termina
 * cuando todas llegan a la suya) y se suman a las de sucursal.
 */
export function metaTotal(encuesta, sucursales = []) {
    const zonas = metaDeZonas(zonasDe(encuesta));
    if (encuesta?.alcance === 'sucursales') {
        const suma = sucursales.reduce((a, s) => a + (Number(s.meta) || 0), 0) + (zonas || 0);
        return suma || null;
    }
    return zonas || encuesta?.meta_total || null;
}


/** Resumen corto de cuándo termina: «Hasta el 15 nov · 384 respuestas». */
export function resumenDeCierre(encuesta, sucursales, fechaTexto) {
    const partes = [];
    if (encuesta.fecha_fin) partes.push(`Hasta el ${fechaTexto(encuesta.fecha_fin, { day: 'numeric', month: 'short' })}`);
    const meta = metaTotal(encuesta, sucursales);
    if (meta) partes.push(`${meta} respuestas`);
    return partes.join(' · ') || 'Sin cierre definido';
}

/** Lo más largo que acepta la base en una respuesta abierta. */
export const MAX_TEXTO = 2000;
/** El número más grande que acepta la base (`abs(n) < 1e9`). */
export const MAX_NUMERO = 999999999;

/**
 * Un texto escrito por alguien de afuera, listo para una hoja de cálculo: si
 * empieza con `=`, `+`, `-`, `@` (o tabulador / retorno), Excel lo ejecuta
 * como fórmula. Un apóstrofo delante lo deja como texto. No va en
 * `exportCsv` para todos: los libros de IVA se comparan byte a byte contra su
 * archivo de referencia.
 */
export function textoSeguroParaHoja(v) {
    const s = String(v ?? '');
    if (/^-?\d+(\.\d+)?$/.test(s)) return s; // un número negativo no es fórmula
    return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}

// ── Resultados ─────────────────────────────────────────────────────────────

/**
 * Cómo leer un NPS (de −100 a 100). Los cortes son los de uso común: sobre 50
 * es excelente, sobre 0 hay más promotores que detractores.
 */
export function lecturaNps(puntaje) {
    if (puntaje == null) return { label: 'Sin datos', variant: 'neutral' };
    if (puntaje >= 50) return { label: 'Excelente', variant: 'success' };
    if (puntaje >= 0) return { label: 'Bueno', variant: 'info' };
    return { label: 'Por mejorar', variant: 'danger' };
}

/** Lo que significa un valor guardado, en palabras: «Sí», «De acuerdo», el texto de la opción. */
export function textoDeValor(pregunta, valor) {
    if (valor === undefined || valor === null || valor === '') return '';
    switch (pregunta.tipo) {
        case 'si_no': return valor ? 'Sí' : 'No';
        case 'csat': return CARITAS.find((c) => c.valor === Number(valor))?.label || String(valor);
        case 'likert': return ACUERDO[Number(valor) - 1] || String(valor);
        case 'unica': return pregunta.opciones?.find((o) => o.id === valor)?.texto || String(valor);
        case 'multiple':
        case 'ranking':
            return (Array.isArray(valor) ? valor : [valor])
                .map((id) => pregunta.opciones?.find((o) => o.id === id)?.texto || id).join(pregunta.tipo === 'ranking' ? ' > ' : '; ');
        default: return String(valor);
    }
}

/** Las opciones de una pregunta para pintar su distribución, en orden y con su rótulo. */
export function categoriasDe(pregunta) {
    switch (pregunta.tipo) {
        case 'nps': return Array.from({ length: 11 }, (_, n) => ({ clave: String(n), label: String(n) }));
        case 'csat': return CARITAS.map((c) => ({ clave: String(c.valor), label: `${c.emoji} ${c.label}` }));
        case 'likert': return ACUERDO.map((l, i) => ({ clave: String(i + 1), label: l }));
        case 'si_no': return [{ clave: 'true', label: 'Sí' }, { clave: 'false', label: 'No' }];
        case 'unica':
        case 'multiple': return opcionesConTexto(pregunta).map((o) => ({ clave: o.id, label: o.texto }));
        default: return [];
    }
}

/** El CSV de respuestas: una columna por pregunta, con el valor en palabras. */
export function tablaDeRespuestas(cuestionario, filas, { fechaHora }) {
    const preguntas = preguntasEnOrden(cuestionario);
    const headers = ['Fecha', 'Sucursal', 'Canal', 'Zona', 'Lugar', 'Latitud', 'Longitud', 'Entrevistó', 'NPS',
        ...preguntas.map((p) => `${p.numero}. ${p.texto}`), 'Nombre', 'Teléfono', 'Duración (s)'];
    const rows = filas.map((f) => [
        fechaHora(f.fecha), f.sucursal, canalDe(f.canal).label, textoSeguroParaHoja(f.zona || ''),
        // El lugar lo escribe el encuestador: también va neutralizado.
        textoSeguroParaHoja(f.lugar || ''), f.lat ?? '', f.lng ?? '',
        f.entrevistador || '', f.nps ?? '',
        // Lo que escribió el cliente va neutralizado: el texto de `/e/:token`
        // lo escribe cualquiera, y `=HYPERLINK(…)` se ejecuta al abrir el CSV.
        ...preguntas.map((p) => textoSeguroParaHoja(textoDeValor(p, f.respuestas?.[p.id]))),
        textoSeguroParaHoja(f.contacto_nombre || ''), f.telefono || '', f.duracion_seg ?? '',
    ]);
    return { headers, rows };
}

// ── Editar el cuestionario (el `Constructor` del portal y el de la app) ─────
// Todas devuelven un cuestionario NUEVO; ninguna cambia el que recibe.

const seccionesDe = (c) => (c?.secciones || []);
const conSecciones = (c, secciones) => ({ ...(c || {}), secciones });

/** Cambia los datos de una sección (título, descripción, preguntas). */
export function cambiarSeccion(cuestionario, si, cambios) {
    return conSecciones(cuestionario, seccionesDe(cuestionario).map((s, j) => (j === si ? { ...s, ...cambios } : s)));
}

/** Reemplaza una pregunta de una sección. */
export function cambiarPregunta(cuestionario, si, pi, nueva) {
    const s = seccionesDe(cuestionario)[si];
    return cambiarSeccion(cuestionario, si, { preguntas: (s?.preguntas || []).map((p, j) => (j === pi ? nueva : p)) });
}

export function agregarSeccion(cuestionario) {
    return conSecciones(cuestionario, [...seccionesDe(cuestionario), nuevaSeccion(idsDe(cuestionario))]);
}

/** Agrega una pregunta del tipo dado al final de la sección; devuelve también su id. */
export function agregarPregunta(cuestionario, si, tipo) {
    const p = nuevaPregunta(tipo, idsDe(cuestionario));
    const s = seccionesDe(cuestionario)[si];
    return { cuestionario: cambiarSeccion(cuestionario, si, { preguntas: [...(s?.preguntas || []), p] }), id: p.id };
}

/** Duplica una pregunta justo debajo de ella; devuelve también el id de la copia. */
export function duplicarPregunta(cuestionario, si, pi) {
    const ps = [...(seccionesDe(cuestionario)[si]?.preguntas || [])];
    const copia = { ...JSON.parse(JSON.stringify(ps[pi])), id: idNuevo(idsDe(cuestionario)) };
    ps.splice(pi + 1, 0, copia);
    return { cuestionario: cambiarSeccion(cuestionario, si, { preguntas: ps }), id: copia.id };
}

/**
 * Sube (`d = -1`) o baja (`d = 1`) una pregunta. Al pasar el borde de una
 * sección entra a la vecina: al final de la de arriba o al principio de la de abajo.
 */
export function moverPregunta(cuestionario, si, pi, d) {
    const secciones = seccionesDe(cuestionario);
    const ps = secciones[si]?.preguntas || [];
    if (pi + d >= 0 && pi + d < ps.length) return cambiarSeccion(cuestionario, si, { preguntas: mover(ps, pi, d) });
    const destino = si + d;
    if (destino < 0 || destino >= secciones.length) return cuestionario;
    const p = ps[pi];
    return conSecciones(cuestionario, secciones.map((s, j) => {
        if (j === si) return { ...s, preguntas: ps.filter((_, k) => k !== pi) };
        if (j === destino) return { ...s, preguntas: d > 0 ? [p, ...(s.preguntas || [])] : [...(s.preguntas || []), p] };
        return s;
    }));
}

/** Quita una sección con sus preguntas (y las condiciones que dependían de ellas). */
export function quitarSeccion(cuestionario, si) {
    let q = cuestionario;
    for (const p of seccionesDe(cuestionario)[si]?.preguntas || []) q = quitarPregunta(q, p.id);
    return conSecciones(q, seccionesDe(q).filter((_, j) => j !== si));
}

/** Con qué valor arranca una condición que mira a esa pregunta. */
export function valorInicialDeCondicion(p) {
    if (p.tipo === 'nps') return 6;
    if (p.tipo === 'csat' || p.tipo === 'likert') return 2;
    if (p.tipo === 'si_no') return false;
    if (p.opciones?.length) return p.opciones[0].id;
    return 0;
}

/** La condición «mostrar sólo si» que mira a la pregunta `c`, con su primer operador. */
export const condicionSobre = (c) => ({ pregunta: c.id, operador: operadoresPara(c.tipo)[0].value, valor: valorInicialDeCondicion(c) });

// ── Ajustes, resumen y exportación (2026-10-09) ─────────────────────────────
// Lo que decide la pestaña Ajustes, el resumen con IA y el nombre del CSV,
// escrito UNA vez para el portal y la app del personal.

/** Un número de meta escrito a mano: vacío = sin meta; si no, un entero de 1 para arriba. */
export const numeroDeMetaEscrito = (v) => (v === '' || v == null ? null : Math.max(1, parseInt(String(v).replace(/\D/g, ''), 10) || 0) || null);

/** Prender o apagar un canal sin repetirlo. */
export const canalesCon = (canales, c, on) => (on ? [...new Set([...(canales || []), c])] : (canales || []).filter((x) => x !== c));

/** Agregar o quitar una sucursal de la encuesta (nueva sin meta). */
export const sucursalesCon = (lista, branchId, on) => (on
    ? [...(lista || []), { branch_id: branchId, meta: null }]
    : (lista || []).filter((s) => s.branch_id !== branchId));

/** La cuota de una sucursal, escrita a mano. */
export const conMetaDeSucursal = (lista, branchId, v) => (lista || []).map((s) => (s.branch_id === branchId ? { ...s, meta: numeroDeMetaEscrito(v) } : s));

/** Cada sucursal con la muestra sugerida para su población. */
export const conMetasSugeridas = (lista, poblacion) => (lista || []).map((s) => ({ ...s, meta: muestraSugerida(poblacion?.[s.branch_id] || 0) }));

/** La muestra sugerida para lo elegido: por sucursal, la suma de cada una; general, la del total de atenciones. */
export function sugeridaDeLaEncuesta(encuesta, lista, poblacion) {
    if (encuesta?.alcance === 'sucursales') return (lista || []).reduce((a, s) => a + (muestraSugerida(poblacion?.[s.branch_id] || 0) || 0), 0);
    return muestraSugerida((lista || []).reduce((a, s) => a + (poblacion?.[s.branch_id] || 0), 0));
}

/**
 * Los comentarios que viajan a la IA para resumir: los más recientes, sin
 * repetidos y recortados a 300 letras, hasta 100. La IA es cara y tiene cuota.
 */
export function loteParaResumir(comentarios, max = 100) {
    const vistos = new Set();
    const lote = [];
    for (const c of comentarios || []) {
        const clave = String(c.texto ?? '').trim().toLowerCase();
        if (!clave || vistos.has(clave)) continue;
        vistos.add(clave);
        lote.push({ sucursal: c.sucursal, nps: c.nps, pregunta: c.pregunta, texto: String(c.texto).slice(0, 300) });
        if (lote.length >= max) break;
    }
    return lote;
}

/** Si el resumen se puede (re)hacer: no hay uno, o entraron `minimo_nuevos` comentarios desde el anterior. */
export function estadoDelResumen(resumen) {
    const hay = !!resumen?.texto;
    const nuevos = resumen?.nuevos ?? 0;
    const minimo = resumen?.minimo_nuevos ?? 5;
    const puede = !hay || nuevos >= minimo;
    return {
        hay, nuevos, puede,
        boton: !hay ? 'Pedirle el resumen a Salvi' : puede ? `Actualizar resumen (${nuevos} nuevos)` : 'Resumen al día',
        ayuda: hay && !puede ? `Se actualiza cuando entren ${minimo} comentarios nuevos (van ${nuevos}).` : null,
    };
}

/** El nombre del CSV de respuestas: sin tildes ni símbolos. */
export const archivoDeEncuesta = (nombre) => `encuesta-${String(nombre || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w-]+/g, '-').toLowerCase()}`;

/** Una encuesta se puede borrar mientras es borrador (también una plantilla). */
export const encuestaBorrable = (e, puedeEditar) => !!puedeEditar && e?.estado === 'borrador';

/**
 * El enlace público de una encuesta en una sucursal. Para el QR, el ticket o
 * un mensaje va `token`; para la tablet, `token_tablet` con `tablet = true`.
 * El modo lo decide la base POR EL TOKEN: el `?modo=tablet` sólo ayuda a
 * reconocer el enlace a simple vista y no cambia nada.
 */
export const ORIGEN_DEL_PORTAL = 'https://portal.farmasalud.lat';
export const enlaceDeEncuesta = (token, tablet = false, origen = ORIGEN_DEL_PORTAL) => `${origen}/e/${token}${tablet ? '?modo=tablet' : ''}`;

// ── Zonas de campo (2026-11-19) ─────────────────────────────────────────────
// Una encuesta de campo puede repartirse en zonas con su meta («Chalatenango
// Norte · 100»). Quien encuesta ELIGE la zona de una lista: el usuario
// descartó deducirla del GPS. Viven en `encuestas_cliente.zonas_campo` como
// [{ id, nombre, meta }]; la respuesta guarda el `id`.

/** Las zonas de una encuesta (siempre un arreglo). */
export function zonasDe(encuesta) {
    return Array.isArray(encuesta?.zonas_campo) ? encuesta.zonas_campo : [];
}

/** La suma de las metas de las zonas; `null` si ninguna tiene meta. */
export function metaDeZonas(zonas) {
    const conMeta = (zonas || []).filter((z) => Number(z?.meta) > 0);
    return conMeta.length ? conMeta.reduce((a, z) => a + Number(z.meta), 0) : null;
}

/** Agregar una zona vacía al final. */
export const conZonaNueva = (zonas) => [...(zonas || []), { id: idNuevo((zonas || []).map((z) => z.id), 'z'), nombre: '', meta: null }];

/** Cambiar el nombre o la meta (escrita a mano) de una zona. */
export const conZonaCambiada = (zonas, id, cambios) => (zonas || []).map((z) => (z.id !== id ? z : {
    ...z,
    ...('nombre' in cambios ? { nombre: String(cambios.nombre ?? '').slice(0, 60) } : {}),
    ...('meta' in cambios ? { meta: numeroDeMetaEscrito(cambios.meta) } : {}),
}));

/** Quitar una zona. */
export const sinZona = (zonas, id) => (zonas || []).filter((z) => z.id !== id);

/** El nombre de una zona por su id («Sin zona» si no está). */
export const nombreDeZona = (zonas, id) => (zonas || []).find((z) => z.id === id)?.nombre || (id ? 'Zona quitada' : 'Sin zona');

/** «12 de 100» / «12» para la lista del selector y el avance. */
export const avanceDeZona = (z) => (Number(z?.meta) > 0 ? `${z.respuestas ?? 0} de ${z.meta}` : `${z?.respuestas ?? 0}`);

// ── Filtros y gráficas de Resultados (2026-11-20) ──────────────────────────
// El filtro lo aplica la base (`encuesta_cliente_filtra`); acá sólo se arma
// lo que se le manda y se cuenta lo que se ve.

/** Los filtros de Resultados como los pide la base; `null` si no hay ninguno. */
export function filtrosParaLaBase(f = {}) {
    const out = {};
    for (const k of ['desde', 'hasta', 'entrevistador', 'zona']) if (f?.[k]) out[k] = String(f[k]);
    // Varias zonas y varios lugares a la vez (2026-12-09): listas, sin repetidos.
    for (const k of ['zonas', 'lugares']) {
        const l = Array.isArray(f?.[k]) ? [...new Set(f[k].filter((x) => x != null && x !== '').map(String))] : [];
        if (l.length) out[k] = l;
    }
    if (f?.pregunta && f.valor != null && f.valor !== '') { out.pregunta = String(f.pregunta); out.valor = String(f.valor); }
    return Object.keys(out).length ? out : null;
}

/** Cuántos filtros hay puestos: el rango de fechas cuenta uno, y la respuesta también. */
export function cuantosFiltros(f = {}) {
    const b = filtrosParaLaBase(f);
    if (!b) return 0;
    return (b.desde || b.hasta ? 1 : 0) + (b.entrevistador ? 1 : 0) + (b.zona || b.zonas ? 1 : 0) + (b.lugares ? 1 : 0) + (b.pregunta ? 1 : 0);
}

/** Las preguntas por las que se puede filtrar, con sus respuestas posibles. */
export function preguntasFiltrables(cuestionario) {
    return preguntasEnOrden(cuestionario)
        .map((p) => ({ p, cats: categoriasDe(p) }))
        .filter(({ cats }) => cats.length > 0)
        .map(({ p, cats }) => ({
            value: p.id, label: `${p.numero}. ${p.texto}`,
            opciones: cats.map((c) => ({ value: c.clave, label: c.label })),
        }));
}

/**
 * La meta y las respuestas del lugar elegido, para el tablero. Cuenta todas
 * las respuestas del lugar (no sólo las del filtro de fechas o de respuesta):
 * la meta es de la encuesta, no de un recorte. `meta: null` = sin meta.
 */
export function metaDelFiltro(encuesta, avance, { branchId = null, zona = '', zonas = [], lugares = [] } = {}) {
    if (!avance) return null;
    // Un lugar no tiene meta: las metas son por zona.
    if (lugares?.length) return null;
    const elegidas = zonas?.length ? zonas : (zona ? [zona] : []);
    if (elegidas.length) {
        const zs = elegidas.map((id) => (avance.por_zona || []).find((x) => x.id === id));
        const conMeta = zs.every((z) => Number(z?.meta) > 0);
        return {
            meta: conMeta ? zs.reduce((t, z) => t + Number(z.meta), 0) : null,
            respuestas: zs.reduce((t, z) => t + (z?.respuestas ?? 0), 0),
        };
    }
    if (branchId === CAMPO) return { meta: metaDeZonas(zonasDe(encuesta)), respuestas: avance.campo ?? 0 };
    if (branchId != null) {
        const s = (avance.por_sucursal || []).find((x) => Number(x.branch_id) === branchId);
        return { meta: encuesta?.alcance === 'sucursales' && Number(s?.meta) > 0 ? Number(s.meta) : null, respuestas: s?.respuestas ?? 0 };
    }
    return { meta: metaTotal(encuesta, avance.por_sucursal || []), respuestas: avance.total ?? 0 };
}

/**
 * Cómo se dibuja una pregunta: `dona` cuando se elige UNA respuesta y son
 * pocas (las porciones suman el 100 %); `barras` en la múltiple (cada opción
 * sobre el total de personas, no suman 100) y en las de muchas opciones.
 */
export function graficaDe(p) {
    if (p.tipo === 'ranking' || p.tipo === 'numero' || p.tipo === 'texto') return p.tipo;
    if (p.tipo === 'multiple' || p.tipo === 'nps') return 'barras';
    return categoriasDe(p).length <= 7 ? 'dona' : 'barras';
}

/** Las porciones de una pregunta: cantidad y % sobre quienes la respondieron. */
export function porcionesDe(p) {
    const total = p.respuestas || 0;
    return categoriasDe(p).map((c) => {
        const n = Number(p.conteo?.[c.clave]) || 0;
        return { clave: c.clave, label: c.label, n, pct: total ? (n / total) * 100 : 0 };
    });
}

/**
 * Los períodos del filtro de fechas en la app (un menú nativo no lleva
 * calendario). `todo` = sin filtro. Los días son de El Salvador.
 */
export const PERIODOS = [
    { id: 'todo', label: 'Cualquier fecha' },
    { id: 'hoy', label: 'Hoy' },
    { id: '7d', label: 'Últimos 7 días' },
    { id: '30d', label: 'Últimos 30 días' },
    { id: 'mes', label: 'Este mes' },
];

/** `{ desde, hasta }` de un período de `PERIODOS` (vacíos = sin filtro). */
export function rangoDePeriodo(periodo, hoy = hoySV()) {
    switch (periodo) {
        case 'hoy': return { desde: hoy, hasta: hoy };
        case '7d': return { desde: sumarDias(hoy, -6), hasta: hoy };
        case '30d': return { desde: sumarDias(hoy, -29), hasta: hoy };
        case 'mes': return { desde: `${hoy.slice(0, 7)}-01`, hasta: hoy };
        default: return { desde: '', hasta: '' };
    }
}
