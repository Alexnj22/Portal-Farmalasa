// Reglas puras del inventario inicial de una sucursal (2026-12-15).
import { normalizar } from './busqueda';
import { empleadosActivos } from './inicio';
import { formatMoney, formatQty } from './formatNumber';
import { esFichaQueNoEsEmpleado } from './tipoDeFicha';

/**
 * El vencimiento como se lee en la caja: «08/27», «8/2027», «0827», «08-27».
 * Devuelve el último día de ese mes en ISO (`2027-08-31`), o null si no se
 * entiende. Un vencimiento de caja es de mes: vale hasta el último día.
 */
export function venceDeCaja(texto) {
    const t = String(texto ?? '').trim();
    if (!t) return null;
    let m;
    let a;
    // Del calendario de mes y año: «2027-08».
    const delCalendario = t.match(/^(\d{4})-(\d{2})$/);
    const conSeparador = t.match(/^(\d{1,2})\s*[/.\-\s]\s*(\d{2}|\d{4})$/);
    const pegado = t.match(/^(\d{2})(\d{2}|\d{4})$/);
    if (delCalendario) [, a, m] = delCalendario;
    else if (conSeparador) [, m, a] = conSeparador;
    else if (pegado) [, m, a] = pegado;
    else return null;
    const mes = Number(m);
    let anio = Number(a);
    if (a.length === 2) anio += 2000;
    if (mes < 1 || mes > 12 || anio < 2015 || anio > 2045) return null;
    const ultimo = new Date(Date.UTC(anio, mes, 0)).getUTCDate();
    return `${anio}-${String(mes).padStart(2, '0')}-${String(ultimo).padStart(2, '0')}`;
}

/** «2027-08-31» → «08/27», para mostrarlo como en la caja. */
export function venceEnCaja(iso) {
    const m = String(iso ?? '').match(/^(\d{4})-(\d{2})/);
    return m ? `${m[2]}/${m[1].slice(2)}` : '';
}

/** ¿Tiene un lote de verdad? «GENÉRICO» es lo que se escribe cuando no hay. */
const llevaLote = (l) => !['', 'GENERICO', 'GENÉRICO'].includes(String(l.lote ?? '').trim().toUpperCase());

/** Qué le falta a lo contado para poder cerrar. */
export function faltanteDeLinea(l) {
    if (!l.product_id) return 'sin_producto';
    const p = l.products ?? {};
    // Igual que la base al cerrar: «GENERICO» no es un lote.
    if (p.regulado && !llevaLote(l)) return 'sin_lote';
    if ((p.regulado || p.perecedero) && !l.vence) return 'sin_vence';
    return null;
}

export const TEXTO_DE_FALTANTE = {
    sin_producto: 'Producto por identificar',
    sin_lote: 'Falta el lote',
    sin_vence: 'Falta el vencimiento',
};

/** Qué le falta a la sucursal para poder aprobar, en palabras; null si nada. `sucursales` null: todavía no se sabe. */
export function faltaEnSucursalInicial(inventario, sucursales) {
    if (!inventario?.branch_id) {
        return sucursales && !sucursales.length
            ? 'Todas las sucursales ya tienen su inventario. Si falta una, avisa a Soporte.'
            : 'Para aprobarlo falta decir de qué sucursal es.';
    }
    const suya = (sucursales ?? []).find((x) => Number(x.id) === Number(inventario.branch_id));
    return suya && !suya.lista ? 'La sucursal todavía no está lista para recibir existencia. Avisa a Soporte.' : null;
}

/** ¿La base ya agrega códigos sola y da los totales? Llegó junto con la carga que sigue sola. */
export const conCodigosYTotales = (permisos) => !!permisos?.carga_sola;

/** Lo que pasó con el código escaneado, en palabras; null si no hay nada que decir. */
export function avisoDelCodigo(codigo, r) {
    if (r.codigoId) return { tono: 'nota', texto: `El código ${codigo} quedó en este producto.`, deshacer: r.codigoId };
    if (r.ya) return null;
    if (r.motivo === 'CODIGO_DE_OTRO') return { tono: 'cuidado', texto: `El código ${codigo} ya es de ${r.de ?? 'otro producto'}. No se cambió.` };
    if (r.motivo === 'CODIGO_NO_VALIDO') return { tono: 'cuidado', texto: `${codigo} no parece un código de barras. No se agregó.` };
    return r.error ? { tono: 'cuidado', texto: `El código ${codigo} no se agregó. ${r.error}` } : null;
}

// El último dígito de un código de barras se calcula con los demás.
const cuadraElFinal = (t) => {
    const suma = [...t.slice(0, -1)].reverse().reduce((s, d, i) => s + Number(d) * (i % 2 ? 1 : 3), 0);
    return (10 - (suma % 10)) % 10 === Number(t.at(-1));
};
// Un código corto de 8 (UPC-E) se comprueba con sus 12 números.
const deUpcE = (t) => {
    const [s, a, b, c, d, e, f, x] = t;
    if (s !== '0' && s !== '1') return null;
    const medio = f < '3' ? `${a}${b}${f}0000${c}${d}${e}` : f === '3' ? `${a}${b}${c}00000${d}${e}` : f === '4' ? `${a}${b}${c}${d}00000${e}` : `${a}${b}${c}${d}${e}0000${f}`;
    return s + medio + x;
};

/**
 * Un código que quizá quedó cortado o mal leído, en palabras; null si no hay
 * nada que decir. Sólo avisa: hay productos con un código propio. Con letras no
 * se juzga, porque puede ser un nombre o un código de la casa.
 */
export function avisoDeCodigoCortado(codigo) {
    const t = String(codigo ?? '').trim();
    if (!/^\d+$/.test(t) || t.length > 14) return null;
    const entero = [8, 12, 13, 14].includes(t.length);
    if (entero && (cuadraElFinal(t) || (t.length === 8 && deUpcE(t) && cuadraElFinal(deUpcE(t))))) return null;
    return `El código ${t} parece ${entero ? 'mal leído' : 'incompleto'}. Compáralo con el del producto.`;
}

/**
 * Cuántas unidades trae lo que ya se sabía de un código, según el producto que
 * se creó: su costo se propuso en la primera presentación. Si la persona escribió
 * otro costo no se sabe, y va null: queda por confirmar.
 */
export const factorDeLoConocido = (presentaciones) => {
    const [una] = presentaciones ?? [];
    const n = Number(una?.unidades);
    const propuesto = una?.costo_puesto === true || (una?.costo_antes != null && !una.costo_escrito);
    return propuesto && Number(una.costo) > 0 && n > 0 ? n : null;
};

/** «Además, 12 sin lote y 30 sin vencimiento. En esos productos no es obligatorio.», o vacío. */
export function textoDeOpcionales(o) {
    const partes = [o?.sin_lote && `${formatQty(o.sin_lote)} sin lote`, o?.sin_vence && `${formatQty(o.sin_vence)} sin vencimiento`].filter(Boolean);
    return partes.length ? `Además, ${partes.join(' y ')}. En esos productos no es obligatorio.` : '';
}

/** Lo que hace el costo que se escribe aquí: la existencia entra con el que ya tiene la caja. */
export const SOLO_COMPLETA_EL_TOTAL = 'Esto sólo completa el costo total. No cambia el costo en la caja.';

/** «$1,234.50 · 3 sin costo». */
export const textoDeCostoTotal = ({ costo, sinCosto }) => [formatMoney(costo), sinCosto ? `${formatQty(sinCosto)} sin costo` : null].filter(Boolean).join(' · ');

const CARGOS_QUE_APRUEBAN = 'Gerente General, Administrador, Talento Humano o Supervisor/a de Ventas.';
/**
 * Quién aprueba, para decirlo antes de cerrar. La base lo exige
 * (`inventario_inicial_aprobar`) y dice en los permisos si puede ser quien contó
 * o cerró (`aprueba_quien_conto`). Si no lo dice, aprueba otra persona.
 */
export const quienApruebaInicial = (permisos) => (permisos?.aprueba_quien_conto === true ? `Lo aprueba un cargo de administración: ${CARGOS_QUE_APRUEBAN}`
    : `Lo aprueba otra persona que no haya contado ni cerrado: ${CARGOS_QUE_APRUEBAN}`);

/** Qué sigue después de aprobar: carga sola (`carga_sola`) o se autoriza en Conteo de inventario. */
export const despuesDeAprobar = (permisos) => (permisos?.carga_sola === true
    ? { pregunta: 'Al aprobar, la existencia se carga sola.', aviso: 'La existencia se está cargando.', estado: 'La existencia se carga sola. El avance está en Conteo de inventario.' }
    : { pregunta: 'Después se autoriza en Conteo de inventario para que entre la existencia.', aviso: 'Falta autorizarlo en Conteo de inventario.', estado: 'La existencia entra cuando se autoriza en Conteo de inventario.' });

/**
 * En qué va la carga de un inventario aprobado, desde el resumen de su conteo:
 * `{ texto, tono: 'nota'|'cuidado'|'bien', hechos, total, sigue }`, o null si no
 * hay nada que decir. `sigue`: vale la pena volver a leerlo.
 */
export function avanceDeLaCarga(r) {
    const n = { total: 0, hechos: 0, cola: 0, problemas: 0, falta: 0 };
    for (const [clave, cuantos] of Object.entries(r?.por_estado ?? {})) {
        const [sentido, estado] = clave.split(':'), c = Number(cuantos) || 0;
        if (sentido === 'REVERSO' || estado === 'DESCARTADO') continue;
        n.total += c;
        if (estado === 'HECHO') n.hechos += c;
        else if (estado === 'PENDIENTE' || estado === 'APLICANDO') n.cola += c;
        else if (estado === 'POR_AUTORIZAR') n.falta += c;
        else n.problemas += c;
    }
    if (!n.total) return null;
    const van = `${formatQty(n.hechos)} de ${formatQty(n.total)}`, i = r.inicial ?? {};
    const seCargaron = n.total === 1 ? 'Se cargó 1 producto' : `Se cargaron ${formatQty(n.total)} productos`;
    const di = (texto, tono, sigue) => ({ texto, tono, sigue, hechos: n.hechos, total: n.total });
    if (i.detenido) return di(`La carga se detuvo: van ${van}. Revísala en Conteo de inventario.`, 'cuidado', true);
    // Con el primero ya comparado, lo que quede por autorizar no sigue solo: la caja dejó de contestar.
    if (i.automatico && i.confirmado_at && n.falta && !n.cola) return di(`La carga se detuvo: van ${van}. Autoriza el resto en Conteo de inventario.`, 'cuidado', true);
    if (n.cola || (i.automatico && n.falta)) {
        return di(i.espera_cierre ? `Van ${van}. Sigue cuando cierre la sucursal.` : n.hechos ? `Cargando la existencia: van ${van}.` : n.total === 1 ? 'Cargando el producto.' : `Cargando el primer producto de ${formatQty(n.total)}.`, 'nota', true);
    }
    if (n.falta) return di(`Falta autorizar ${formatQty(n.falta)} en Conteo de inventario.`, 'cuidado', false);
    if (n.problemas) return di(`Van ${van}. ${n.problemas === 1 ? 'Uno no se cargó' : `${formatQty(n.problemas)} no se cargaron`}. Revísalo en Conteo de inventario.`, 'cuidado', false);
    if (i.distintos?.length) return di(`${seCargaron}. ${n.total === 1 ? 'Quedó distinto' : i.distintos.length === 1 ? 'Uno quedó distinto' : `${formatQty(i.distintos.length)} quedaron distintos`} a lo contado. Revísalo en Conteo de inventario.`, 'cuidado', false);
    if (i.comparado_at) return di(`La existencia está cargada: ${formatQty(n.total)} ${n.total === 1 ? 'producto' : 'productos'}, igual a lo contado.`, 'bien', false);
    return di(`${seCargaron}. Falta comparar con lo contado.`, 'nota', !!i.por_comparar);
}

/** Por qué no lo puede aprobar esta persona, en palabras; null si puede. */
export function porQueNoAprueba({ permisos, conteYo = false, cerreYo = false }) {
    const quien = quienApruebaInicial(permisos);
    if (!permisos?.puede_aprobar) return quien;
    if (permisos.aprueba_quien_conto === true || (!conteYo && !cerreYo)) return null;
    return `${conteYo ? 'Contaste en este inventario' : 'Lo cerraste tú'}. ${quien}`;
}

/** Las cuentas del inventario: productos distintos, unidades y faltantes. */
export function resumenDeInventarioInicial(lineas) {
    const productos = new Set();
    let unidades = 0;
    const faltan = { sin_producto: 0, sin_lote: 0, sin_vence: 0 };
    // Lo que se puede dejar así: el producto no pide lote o vencimiento.
    const opcionales = { sin_lote: 0, sin_vence: 0 };
    for (const l of lineas ?? []) {
        if (l.product_id) productos.add(l.product_id);
        unidades += (Number(l.cantidad) || 0) * (Number(l.factor) || 1);
        const f = faltanteDeLinea(l);
        if (f) { faltan[f] += 1; continue; }
        if (!llevaLote(l)) opcionales.sin_lote += 1;
        if (!l.vence) opcionales.sin_vence += 1;
    }
    return { lineas: (lineas ?? []).length, productos: productos.size, unidades, faltan, opcionales, pendientes: faltan.sin_producto + faltan.sin_lote + faltan.sin_vence };
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/**
 * Lo que hay que saber de un vencimiento: `{ vencido, texto }`, o null si está
 * lejos. Vale hasta el último día de su mes. `hoy` en ISO.
 */
export function avisoDeVence(iso, hoy) {
    const m = String(iso ?? '').match(/^(\d{4})-(\d{2})/);
    if (!m || !hoy) return null;
    const [ah, mh] = hoy.split('-').map(Number);
    const faltan = (Number(m[1]) - ah) * 12 + (Number(m[2]) - mh);
    const mes = `${MESES[Number(m[2]) - 1]} de ${m[1]}`;
    if (faltan < 0) return { vencido: true, texto: `Está vencido: venció en ${mes}.` };
    if (faltan === 0) return { vencido: false, texto: 'Vence este mes.' };
    if (faltan <= 3) return { vencido: false, texto: `Vence pronto: ${mes}.` };
    return null;
}

/** Lo contado ya venció (a la fecha `hoy`). */
export const lineaVencida = (l, hoy) => !!avisoDeVence(l?.vence, hoy)?.vencido;

/**
 * Quiénes se pueden poner a contar: personas en planilla, por nombre, y
 * primero las que ya estaban en el equipo (`primero`, un Set de ids).
 */
export function personasParaContar(empleados, primero = null) {
    const va = (e) => Number(!!primero?.has(e.id));
    return empleadosActivos(empleados ?? [])
        .filter((e) => !esFichaQueNoEsEmpleado(e) || va(e))
        .sort((a, b) => va(b) - va(a) || String(a.name ?? '').localeCompare(String(b.name ?? ''), 'es'));
}

/** El lote como lo escribe la caja, para comparar. */
const normal = (t) => String(t ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/**
 * Los lotes que ya conocemos de un producto, uno por número y mes: los que no
 * han vencido primero. `texto` (lo que se va escribiendo) los filtra.
 */
export function lotesParaElegir(lotes, { texto = '', hoy = '', maximo = 6 } = {}) {
    const t = normal(texto);
    const mes = (hoy || '').slice(0, 7);
    const vistos = new Map();
    for (const l of lotes ?? []) {
        const n = normal(l.lote);
        if (!n || n === 'GENERICO' || n === 'INICIAL' || (t && !n.startsWith(t))) continue;
        const k = `${n}|${String(l.vence ?? '').slice(0, 7)}`;
        const antes = vistos.get(k);
        if (!antes || (antes.vineta == null && l.vineta != null)) vistos.set(k, l);
    }
    const vencido = (l) => !!l.vence && String(l.vence).slice(0, 7) < mes;
    return [...vistos.values()]
        .sort((a, b) => Number(vencido(a)) - Number(vencido(b)) || String(a.vence ?? '9').localeCompare(String(b.vence ?? '9')))
        .slice(0, maximo);
}

/** El lote conocido que es exactamente lo escrito (o null); con varios vencimientos, ninguno. */
export function loteEscrito(lotes, texto) {
    const t = normal(texto);
    if (!t) return null;
    const iguales = lotesParaElegir(lotes, { texto, maximo: 50 }).filter((l) => normal(l.lote) === t);
    return iguales.length === 1 ? iguales[0] : null;
}

/**
 * Las presentaciones para elegir al contar. El catálogo repite la misma —tres
 * «UNIDAD» de 1— y en la caja no hay cómo distinguirlas: con el mismo nombre y
 * la misma cantidad es UNA. `ids` guarda todas, para no perder sus viñetas.
 */
export function presentacionesParaContar(filas) {
    const porClave = new Map();
    for (const p of filas ?? []) {
        const factor = Number(p.factor);
        if (!(factor > 0)) continue;
        const id = String(p.id_presentacion);
        const label = p.presentaciones?.tipo || `Presentación ${id}`;
        const clave = `${normal(label)}|${factor}`;
        const ya = porClave.get(clave);
        if (!ya) porClave.set(clave, { value: id, label, factor, ids: [id] });
        else if (!ya.ids.includes(id)) ya.ids.push(id);
    }
    return [...porClave.values()].sort((a, b) => a.factor - b.factor);
}

/** Las viñetas que ya tenemos para esa presentación: la de hoy primero y las de sus lotes. */
export function vinetasConocidas(conocido, presentacion) {
    if (!conocido || !presentacion) return [];
    const out = [];
    const sumar = (v) => { const n = Math.round(Number(v) * 100) / 100; if (n > 0 && !out.includes(n)) out.push(n); };
    for (const id of presentacion.ids ?? [presentacion.value]) sumar(conocido.precios.find((p) => String(p.id_presentacion) === String(id))?.vineta);
    for (const l of conocido.lotes) if (Number(l.vineta_unidades) === Number(presentacion.factor)) sumar(l.vineta);
    return out.slice(0, 5);
}

/** Nuestro costo de esa presentación, o null si no lo tenemos. */
export function nuestroCosto(conocido, presentacion) {
    if (!conocido || !presentacion) return null;
    const directo = Number(conocido.precios.find((p) => String(p.id_presentacion) === String(presentacion.value))?.costo);
    if (directo > 0) return directo;
    const otro = conocido.precios.find((p) => Number(p.costo) > 0 && Number(p.factor) > 0);
    return otro ? (Number(otro.costo) / Number(otro.factor)) * Number(presentacion.factor || 1) : null;
}

/**
 * El costo de esa presentación al contar (2026-12-29). Sólo se pide si no hay
 * ninguno: ni el del producto, ni uno ya guardado, ni uno ya
 * escrito en este inventario. Si no se pudo leer, tampoco se pide.
 * `cambiar`: se escribió en este inventario, así que se puede corregir.
 * `{ costo, pide, cambiar, anotar, anotarNuestro }`: `anotar` es el costo ya guardado, por
 * unidad, que va solo con lo contado. `anotarNuestro` es ese mismo si el producto
 * no tiene costo: es el que se lee al aprobar, y sin él entraría sin costo.
 */
export function costoAlContar(conocido, presentacion) {
    const nada = { costo: null, pide: false, cambiar: false, anotar: 0, anotarNuestro: 0 };
    if (!conocido?.costosLeidos || !presentacion) return nada;
    const propio = nuestroCosto(conocido, presentacion);
    const suyo = Number(conocido.suCosto) > 0 ? Number(conocido.suCosto) : 0;
    const anotar = suyo && !conocido.suCostoAnotado ? suyo : 0;
    if (propio) return { ...nada, costo: propio, anotar };
    const escrito = Number(conocido.costoEscrito) > 0 ? Number(conocido.costoEscrito) : 0;
    const unidad = escrito || suyo;
    return unidad ? { costo: unidad * Number(presentacion.factor || 1), pide: false, cambiar: escrito > 0, anotar, anotarNuestro: escrito ? 0 : suyo } : { ...nada, pide: true };
}

/** El código para comparar: sólo números, sin ceros adelante, de 8 o más. */
export function codigoParaComparar(codigo) {
    const c = String(codigo ?? '').replace(/\D/g, '').replace(/^0+/, '');
    return c.length >= 8 ? c : null;
}

/** Lo que dice la caja, a partir de un resultado de la SRS. */
export const textoDeSrs = (r) => [r.nombre, r.lab, r.noregistro && `Reg. ${r.noregistro}`].filter(Boolean).join(' · ');
/** El nombre de lo contado por identificar, para buscarlo o crearlo (sin laboratorio ni registro). */
export const nombreDeDescripcion = (d) => String(d ?? '').split(' · ')[0].trim();
const palabrasDeSrs = (t) => [...new Set(normalizar(t).split(/[^a-z0-9]+/i).map((p) => p.toLowerCase())
    .filter((p) => p && !['x', 'de', 'con', 'mg', 'ml', 'mcg', 'ui', 'tab', 'tabs', 'caps', 'comp'].includes(p)))];
/** ¿Esa palabra de lo escrito es ésta del resultado? Los números, iguales; el resto, por el comienzo. */
const casaConSrs = (escrita, del) => (/^\d+$/.test(escrita) ? del.match(/^\d+/)?.[0] === escrita : del.startsWith(escrita));

/**
 * Los resultados de la SRS por parecido con lo escrito, sin consultar de nuevo:
 * `{ exactos, otros }`. Exacto = trae todo (nombre, concentración y laboratorio).
 */
export function ordenarSrs(resultados, texto) {
    const escritas = palabrasDeSrs(texto);
    const con = (resultados ?? []).map((r) => {
        const suyas = [r.nombre, r.lab, r.principio, r.conc, r.noregistro].flatMap((t) => normalizar(t ?? '').toLowerCase().split(/[^a-z0-9]+/)).filter(Boolean);
        return { r, n: escritas.filter((e) => suyas.some((s) => casaConSrs(e, s))).length };
    }).sort((a, b) => b.n - a.n || Number(b.r.activo) - Number(a.r.activo));
    return { exactos: con.filter((x) => escritas.length && x.n === escritas.length).map((x) => x.r), otros: con.filter((x) => !escritas.length || x.n < escritas.length).map((x) => x.r) };
}

/** El nombre partido en trozos `{ t, si }`: `si` = coincide con lo escrito. */
export function trozosDeSrs(nombre, texto) {
    const escritas = palabrasDeSrs(texto);
    return String(nombre ?? '').split(/([\p{L}\p{N}]+)/u).filter(Boolean)
        .map((t) => ({ t, si: /[\p{L}\p{N}]/u.test(t) && escritas.some((e) => casaConSrs(e, normalizar(t).toLowerCase())) }));
}

/** Qué decir bajo el título cuando salió con el nombre solo, o null. Nunca «no tiene registro». */
export const avisoDeSrs = (visto, texto) => (visto.error ? visto.error
    : !visto.resultados.length ? 'No aparece en la SRS con ese nombre. Prueba con el número de registro de la caja.'
        : visto.usado !== String(texto).trim().replace(/\s+/g, ' ').toLowerCase() ? `Con «${String(texto).trim()}» no salió nada. Estos son parecidos.` : null);

/** Cuántos salieron y cómo está su registro, en palabras. */
export function cuentaDeSrs(resultados) {
    const n = resultados.length, inactivos = resultados.filter((r) => !r.activo).length;
    const cuantos = `${n} ${n === 1 ? 'producto' : 'productos'}`;
    if (!inactivos) return `${cuantos}, ${n === 1 ? 'con registro activo' : 'todos con registro activo'}`;
    return `${cuantos}, ${inactivos} con registro inactivo`;
}

/** Lo que se guarda de lo elegido en la SRS, o null si no trae registro (la base lo rechazaría). */
export const srsParaGuardar = (r) => (r?.noregistro
    ? { resultado: r.activo ? 'activo' : 'inactivo', registro: r.noregistro, nombre: r.nombre || null, consultado_at: r.consultado_at ?? new Date().toISOString() } : null);
/** Lo que ya tiene guardado una línea, para que viaje al corregirla. */
export const srsDeLinea = (l) => (l?.srs_resultado
    ? { resultado: l.srs_resultado, registro: l.srs_registro ?? null, nombre: l.srs_nombre ?? null, consultado_at: l.srs_consultado_at ?? undefined } : null);
/** La misma regla de la base: con registro si está, sin registro si no aparece. Lo demás no se manda. */
export const srsValido = (s) => (s && ['activo', 'inactivo', 'no_aparece'].includes(s.resultado) && !!String(s.registro ?? '').trim() === (s.resultado !== 'no_aparece') ? s : null);
/** Lo guardado de la SRS, en palabras. */
export const textoDeSrsGuardado = (s) => (!s ? '' : s.resultado === 'no_aparece' ? 'No aparece en la SRS' : `Reg. ${s.registro}${s.resultado === 'inactivo' ? ' inactivo' : ''}`);

// ── Los filtros de «Revisar» ────────────────────────────────────────────────
export const MARCAS_DE_REVISAR = [
    { k: 'sin_producto', t: 'Por identificar' },
    { k: 'sin_lote', t: 'Sin lote' },
    { k: 'sin_vence', t: 'Sin vencimiento' },
    { k: 'vencido', t: 'Vencidos' },
    { k: 'nuevo', t: 'Productos nuevos' },
    { k: 'no_srs', t: 'No aparece en la SRS' },
];
const FALTANTES = ['sin_producto', 'sin_lote', 'sin_vence'];
export const SIN_LABORATORIO = 'Sin laboratorio';
export const SIN_FILTROS = { laboratorio: '', quien: '', marcas: [] };
const laboratorioDe = (l) => l.products?.laboratorios?.nombre || (l.product_id ? SIN_LABORATORIO : null);

/**
 * Lo contado con los filtros puestos, y cuántos tiene cada filtro CON los demás
 * puestos: `{ filas, cuentas, laboratorios, personas }`. Se combinan; entre «por
 * identificar», «sin lote» y «sin vencimiento» suman, porque a una línea sólo
 * le toca uno. `nuevos` = los ids de los productos creados desde este inventario.
 */
export function revisarContado(lineas, filtros, { hoy = undefined, nuevos = new Set() } = {}) {
    const { laboratorio, quien, marcas } = { ...SIN_FILTROS, ...filtros };
    const faltan = marcas.filter((m) => FALTANTES.includes(m));
    const datos = (lineas ?? []).map((l) => {
        const marcasDeLinea = new Set([faltanteDeLinea(l), lineaVencida(l, hoy) && 'vencido', nuevos.has(l.product_id) && 'nuevo', l.srs_resultado === 'no_aparece' && 'no_srs'].filter(Boolean));
        return { l, lab: laboratorioDe(l), m: marcasDeLinea };
    });
    const pasa = (d, menos) => (menos === 'lab' || !laboratorio || d.lab === laboratorio)
        && (menos === 'quien' || !quien || String(d.l.contado_por) === String(quien))
        && (menos === 'faltan' || !faltan.length || faltan.some((m) => d.m.has(m)))
        && marcas.every((m) => FALTANTES.includes(m) || m === menos || d.m.has(m));
    const contar = (menos, de) => {
        const c = new Map();
        for (const d of datos) if (pasa(d, menos)) { const k = de(d); if (k != null) c.set(k, (c.get(k) ?? 0) + 1); }
        return c;
    };
    const cuentas = Object.fromEntries(MARCAS_DE_REVISAR.map(({ k }) => {
        const menos = FALTANTES.includes(k) ? 'faltan' : k;
        const de = datos.filter((d) => d.m.has(k) && pasa(d, menos));
        // Los nuevos se cuentan por producto, que es como se listan.
        return [k, k === 'nuevo' ? new Set(de.map((d) => d.l.product_id)).size : de.length];
    }));
    return {
        filas: datos.filter((d) => pasa(d)).map((d) => d.l), cuentas,
        laboratorios: [...contar('lab', (d) => d.lab)].sort((a, b) => a[0].localeCompare(b[0], 'es')),
        personas: [...contar('quien', (d) => d.l.contado_por)].sort((a, b) => b[1] - a[1]),
    };
}

/**
 * Los productos de esas líneas, uno por fila: lo contado en total (en unidades)
 * y lo que dijo la SRS. Para saber qué productos nuevos hay que conseguir.
 */
export function porProducto(lineas) {
    const m = new Map();
    for (const l of lineas ?? []) {
        if (!l.product_id) continue;
        const p = m.get(l.product_id) ?? { id: l.product_id, nombre: l.products?.nombre ?? '', foto: l.products?.foto_url ?? null, laboratorio: l.products?.laboratorios?.nombre ?? '', unidades: 0, srs: null };
        p.unidades += (Number(l.cantidad) || 0) * (Number(l.factor) || 1);
        p.srs ??= srsDeLinea(l);
        m.set(l.product_id, p);
    }
    return [...m.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

/** Lo último que conté y lo último de todos, sin repetir lo que ya sale arriba. */
export function ultimasSinRepetir(mias, todas, cuantas = 10) {
    const ya = new Set((mias ?? []).map((l) => l.id));
    return (todas ?? []).filter((l) => !ya.has(l.id)).slice(0, cuantas);
}

/** Una línea ya contada, completa, para volver a anotarla al corregirle un dato: nada de lo demás se pierde. */
export const lineaParaAnotar = (l) => ({
    codigo: l.codigo ?? null, productId: l.product_id ?? null, descripcion: l.descripcion ?? null,
    presentacion: l.presentacion ?? null, factor: l.factor ?? 1, lote: l.lote ?? null, vence: l.vence ?? null,
    cantidad: l.cantidad, vineta: l.vineta ?? null, srs: srsDeLinea(l),
});

// ── Antes de cerrar (2026-12-25) ────────────────────────────────────────────

const LISTAS_CON_DESCUENTO = ['descuento_1', 'vip', 'clinica', 'mayoreo'];

/**
 * Lo contado que quedó sin costo o sin descuentos. Es un aviso: no frena el cierre.
 * - Sin costo: al aprobar entraría sin costo (`costo_nuestro`, el que se lee ahí).
 * - Sin descuentos: en ninguna presentación hay una lista por debajo del Regular
 *   (una lista vacía se vende al Regular). `sin_precio`: tampoco tiene Regular.
 * `filas`: las de `inventario_inicial_comparar`; `precios`: las presentaciones activas.
 */
export function productosPorCompletar(filas, precios) {
    const de = new Map();
    for (const p of precios ?? []) {
        const id = Number(p.product_id), regular = Number(p.vineta) || 0;
        const x = de.get(id) ?? { regular: false, descuento: false, nombres: {} };
        x.nombres[p.id_presentacion] = nombreDePresentacion(p.presentaciones?.tipo, p.descripcion, p.factor);
        x.regular ||= regular > 0;
        x.descuento ||= LISTAS_CON_DESCUENTO.some((k) => Number(p[k]) > 0 && Number(p[k]) < regular);
        de.set(id, x);
    }
    return (filas ?? []).map((f) => {
        const p = de.get(Number(f.product_id));
        return {
            id: Number(f.product_id), nombre: f.nombre, unidades: Number(f.unidades) || 0,
            // La base lo dice cuando ya cuenta también el costo guardado.
            sin_costo: f.sin_costo ?? !(Number(f.costo_nuestro) > 0),
            sin_precio: !p?.regular, sin_descuentos: !p?.descuento, presentaciones: p?.nombres ?? {},
        };
    }).filter((x) => x.sin_costo || x.sin_descuentos);
}

/** Lo que le falta a uno, en palabras. */
export const textoDeLoQueFalta = (x) => [x.sin_costo && 'Sin costo', x.sin_precio ? 'Sin precio' : x.sin_descuentos && 'Sin descuentos'].filter(Boolean);

/** «3 sin costo y 5 sin descuentos». */
export function cuentaPorCompletar(lista) {
    const c = lista.filter((x) => x.sin_costo).length, p = lista.filter((x) => x.sin_precio).length;
    const d = lista.filter((x) => x.sin_descuentos && !x.sin_precio).length;
    const partes = [c && `${c} sin costo`, d && `${d} sin descuentos`, p && `${p} sin precio`].filter(Boolean);
    return partes.length > 1 ? `${partes.slice(0, -1).join(', ')} y ${partes.at(-1)}` : partes.join('');
}

/**
 * Una presentación, en palabras: «Caja», «Caja 1x30», «Blíster × 10». La
 * descripción sola no alcanza: casi siempre dice «1x1».
 */
export function nombreDePresentacion(tipo, descripcion, factor) {
    const t = String(tipo ?? '').trim(), d = String(descripcion ?? '').trim();
    const frase = (x) => (x.charAt(0) + x.slice(1).toLowerCase()).replace(/^Blister/, 'Blíster');
    if (!t) return d || 'Presentación';
    const conMedida = t.match(/^([A-ZÁÉÍÓÚÑ]{2,})X(\d.*)$/i);
    if (conMedida) return `${frase(conMedida[1])} × ${conMedida[2].toLowerCase()}`;
    if (d && !/^1\s*x\s*1$/i.test(d)) return `${frase(t)} ${d}`;
    return Number(factor) > 1 ? `${frase(t)} × ${Number(factor)}` : frase(t);
}

/** El aviso del servidor, con el nombre de la presentación en vez de «1x1». */
export function textoDeHallazgo(h, presentaciones, nombreDe) {
    const p = (presentaciones ?? []).find((x) => x.id_presentacion === h?.id_presentacion);
    const m = String(h?.mensaje ?? '');
    return p && m.startsWith(p.descripcion) ? `${nombreDe(p)}${m.slice(p.descripcion.length)}` : m;
}

/** Qué pasa con una lista que se deja sin %. `enCero`: hoy no tiene precio. */
export const textoSinPorcentaje = (enCero) =>
    `Vacío: el % del laboratorio o, si no tiene, ${enCero ? 'igual al Regular' : 'el precio de hoy'}.`;

/**
 * Los cambios para `guardarPrecios` al completar un producto. Una lista sin %
 * (ni del producto ni del laboratorio) que está en cero queda igual al Regular:
 * el servidor no la adivina y frena el precio en cero.
 * `regulares`: `{ id_presentacion: número }`, sólo los que se escribieron.
 */
export function cambiosAlCompletar(presentaciones, regulares, regla, delLaboratorio = {}) {
    const libres = LISTAS_CON_DESCUENTO.filter((k) => !String(regla?.[k] ?? '').trim() && delLaboratorio?.[k] == null);
    return (presentaciones ?? []).flatMap((p) => {
        const escrito = Number(regulares?.[p.id_presentacion]) || 0;
        const regular = escrito || Number(p.precios?.vineta) || 0;
        const enCero = libres.filter((k) => !(Number(p.precios?.[k]) > 0));
        if (!(regular > 0) || (!escrito && !enCero.length)) return [];
        return [{ id_presentacion: p.id_presentacion, regular, ...(enCero.length ? { manuales: Object.fromEntries(enCero.map((k) => [k, regular])) } : {}) }];
    });
}
