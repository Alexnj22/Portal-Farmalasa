/**
 * Los lotes de un producto en la hoja del inventario inicial (2026-12-29).
 *
 * Un RENGLÓN es un lote con su vencimiento; adentro, cada presentación lleva su
 * cantidad y su viñeta. `{ k, lote, vence, por: { [value]: { cantidad, vineta } },
 * claves, de, antes }`. `de`: la línea ya guardada que corrige; `antes`: cómo
 * estaba. `claves`: una por presentación, fija hasta que entra, para que
 * reintentar no cuente dos veces. Todo se guarda junto, con un solo botón.
 */
import { normalizar } from './busqueda';
import { cantidadDePresentacion, nombreDePresentacion } from './conteoPorPresentacion';
import { repetidoAlGuardar } from './conteoEnVivo';
import { formatQty } from './formatNumber';
import { avisoDeVence, costoAlContar, venceDeCaja, venceEnCaja } from './inventarioInicial';

const plano = (t) => normalizar(String(t ?? '').trim());
export const aNumero = (t) => Number(String(t ?? '').replace(',', '.')) || 0;
const mes = (iso) => String(iso ?? '').slice(0, 7);

export const renglonNuevo = (k) => ({ k, lote: '', vence: '', por: {}, claves: {}, de: null, antes: null });

const huella = (r) => JSON.stringify([plano(r.lote), mes(venceDeCaja(r.vence)) || r.vence,
    Object.entries(r.por).filter(([, v]) => aNumero(v.cantidad) > 0 || aNumero(v.vineta) > 0).map(([p, v]) => [p, aNumero(v.cantidad), aNumero(v.vineta)]).sort()]);

/**
 * El renglón que corrige una línea ya guardada. `enCampo`: cómo se escribe el
 * vencimiento en esa pantalla. Si esa presentación ya no está (mismo nombre y
 * unidades), la cantidad queda vacía: ponerla en otra cambiaría las unidades.
 */
export function renglonDe(linea, presentaciones, k, enCampo = venceEnCaja) {
    const p = (presentaciones ?? []).find((x) => plano(x.label) === plano(linea.presentacion) && Number(x.factor) === Number(linea.factor ?? x.factor));
    const r = {
        ...renglonNuevo(k), de: linea, lote: linea.lote ?? '', vence: linea.vence ? enCampo(linea.vence) : '',
        por: p ? { [p.value]: { cantidad: String(linea.cantidad ?? ''), vineta: aNumero(linea.vineta) > 0 ? String(linea.vineta) : '' } } : {},
    };
    return { ...r, antes: huella(r) };
}

/** Sin nada escrito: no cuenta, no frena y se quita sin preguntar. */
export const estaVacio = (r) => !r.de && !String(r.lote).trim() && !String(r.vence).trim()
    && !Object.values(r.por).some((v) => String(v.cantidad ?? '').trim() || String(v.vineta ?? '').trim());
/**
 * Lo contado sin lo que ya está en esta hoja o en la cola: una línea que entró
 * sin que llegara la respuesta es la misma, no otra más.
 */
export function sinLasDeAqui(ya, renglones, enCola = []) {
    const aqui = new Set([...enCola.map((l) => l.clave), ...renglones.flatMap((r) => [...Object.values(r.claves), ...Object.values(r.mandadas ?? {}).flat()])].filter(Boolean));
    return ya.filter((l) => !l.clave || !aqui.has(l.clave));
}
/** Lo que hay que guardar: lo nuevo con algo escrito y lo corregido. */
export const porGuardar = (renglones) => renglones.filter((r) => (r.de ? huella(r) !== r.antes : !estaVacio(r)));

/**
 * Los botones de una pregunta en el diálogo del teléfono. El preferido es el que
 * no cambia nada: un lector Bluetooth manda Enter y aprieta ése.
 */
export function botonesDePregunta(pregunta) {
    const borra = ['quitar', 'salir'].includes(pregunta.id);
    return [
        ...pregunta.opciones.map((o) => ({ id: o.id, text: o.texto, style: borra ? 'destructive' : 'default', isPreferred: false })),
        { id: null, text: pregunta.volver, style: 'cancel', isPreferred: true },
    ];
}

const conCantidad = (r, presentaciones) => (presentaciones ?? []).filter((p) => aNumero(r.por[p.value]?.cantidad) > 0);
export const unidadesDe = (r, presentaciones) => conCantidad(r, presentaciones).reduce((s, p) => s + aNumero(r.por[p.value].cantidad) * Number(p.factor || 1), 0);

/** Qué le falta: `{ campo, texto, corto }` o null. `campo`: 'lote', 'vence' o `c:<presentación>`. */
export function faltaEn(r, { presentaciones, llevaLote, vence }) {
    if (llevaLote && !String(r.lote).trim()) return { campo: 'lote', corto: 'Falta el lote', texto: 'Este producto lleva lote: escribe el que trae la caja.' };
    if (String(r.vence).trim() && !venceDeCaja(r.vence)) return { campo: 'vence', corto: 'Revisa el vencimiento', texto: 'Revisa el vencimiento: escríbelo como mes y año, 08/27.' };
    if (vence && !String(r.vence).trim()) return { campo: 'vence', corto: 'Falta el vencimiento', texto: 'Este producto vence: escribe la fecha.' };
    const sola = (presentaciones ?? []).find((p) => aNumero(r.por[p.value]?.vineta) > 0 && !(aNumero(r.por[p.value]?.cantidad) > 0));
    if (sola) return { campo: `c:${sola.value}`, corto: 'Falta la cantidad', texto: `Escribiste la viñeta de ${nombreDePresentacion(sola)}. Falta cuántas hay.` };
    if (!conCantidad(r, presentaciones).length) return { campo: `c:${presentaciones?.[0]?.value}`, corto: 'Falta la cantidad', texto: 'Escribe cuántos hay.' };
    return null;
}

/** Cómo se lee un renglón cerrado: `{ titulo, partes: [{ texto, vineta }], vencido }`. */
export function resumenDeRenglon(r, presentaciones, hoy) {
    const iso = venceDeCaja(r.vence);
    return {
        titulo: String(r.lote).trim() ? `Lote ${String(r.lote).trim().toUpperCase()}` : 'Sin lote', vence: iso, vencido: !!avisoDeVence(iso, hoy)?.vencido,
        partes: conCantidad(r, presentaciones).map((p) => ({ texto: cantidadDePresentacion(aNumero(r.por[p.value].cantidad), p), vineta: aNumero(r.por[p.value].vineta) || null })),
    };
}

/** «Guardar 2 lotes · 35 unidades»; con uno solo, el texto de siempre. */
export function textoDeGuardar(renglones, presentaciones, deUno) {
    const van = porGuardar(renglones);
    if (van.length < 2) return deUno;
    const u = van.reduce((s, r) => s + unidadesDe(r, presentaciones), 0);
    return `Guardar ${van.length} lotes${u > 0 ? ` · ${formatQty(u)} ${u === 1 ? 'unidad' : 'unidades'}` : ''}`;
}

const enTitulo = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const mismaLinea = (a, b) => plano(a.presentacion) === plano(b.presentacion) && Number(a.factor ?? b.factor ?? 1) === Number(b.factor ?? 1)
    && plano(a.lote) === plano(b.lote) && mes(a.vence) === mes(b.vence) && Math.round(aNumero(a.vineta) * 100) === Math.round(aNumero(b.vineta) * 100);

/**
 * Lo que sigue al tocar «Guardar»: `{ nada }`, `{ falta: { k, campo, texto } }`,
 * `{ pregunta }` o `{ lineas }`. Se vuelve a llamar con cada respuesta en
 * `respuestas` (`{ [pregunta.id]: opción }`).
 *
 * `ya`: lo contado del producto en la base (`id`, `quien`, `cantidad`…).
 * `enCola`: lo propio que espera señal; no tiene id y sólo se puede sumar.
 * `lineas`: cada una con `clave`, `renglon` y `reemplaza` (ids que se anulan).
 */
export function prepararHoja({ renglones, presentaciones, llevaLote = false, vence = false, ya = [], enCola = [], yo = null, base = /** @type {any} */ ({}), respuestas = {}, ahora = Date.now() }) {
    const van = porGuardar(renglones);
    if (!van.length) return { nada: true };
    for (const r of van) {
        const falta = faltaEn(r, { presentaciones, llevaLote, vence });
        if (falta) return { falta: { k: r.k, ...falta } };
    }
    let lineas = [];
    for (const r of van) {
        conCantidad(r, presentaciones).forEach((p, i) => lineas.push({
            ...base, clave: r.claves[p.value], renglon: r.k, value: p.value, presentacion: p.label ?? null, factor: Number(p.factor || 1),
            lote: String(r.lote).trim().toUpperCase() || null, vence: venceDeCaja(r.vence), cantidad: aNumero(r.por[p.value].cantidad),
            vineta: aNumero(r.por[p.value].vineta) || null, reemplaza: r.de && !i ? [r.de.id] : [], de: r.de,
        }));
    }
    // Un producto por identificar no se compara: sin producto no se sabe si es el mismo.
    if (base.productId) {
        const corrigiendo = new Set(renglones.map((r) => r.de?.id).filter(Boolean));
        const mias = [...ya.filter((x) => x.quien === yo && !corrigiendo.has(x.id)), ...enCola];
        const quedan = [];
        for (const l of lineas) {
            const enHoja = quedan.filter((x) => mismaLinea(x, l));
            const antes = [...enHoja, ...mias.filter((x) => mismaLinea(x, l))];
            const id = `mia:${l.clave}`;
            if (antes.length && !respuestas[id]) {
                const total = antes.reduce((s, x) => s + aNumero(x.cantidad), 0);
                const de = l.lote ? 'de este lote' : 'de este producto';
                return { pregunta: {
                    id, k: l.renglon, titulo: enHoja.length && enHoja.length === antes.length ? `Pusiste dos veces este ${l.lote ? 'lote' : 'producto'}` : `Ya contaste ${formatQty(total)} ${de}`,
                    detalle: `${enTitulo(nombreDePresentacion(l))}. Antes: ${formatQty(total)}. Ahora: ${formatQty(l.cantidad)}.`,
                    opciones: [
                        { id: 'sumar', texto: `Sumar: quedan ${formatQty(total + l.cantidad)}` },
                        // Lo que espera señal todavía no se puede reemplazar.
                        ...(antes.every((x) => x.id || x.renglon) ? [{ id: 'corregir', texto: `Corregir: quedan ${formatQty(l.cantidad)}` }] : []),
                    ],
                } };
            }
            if (antes.length && respuestas[id] === 'corregir') {
                for (const x of enHoja) { quedan.splice(quedan.indexOf(x), 1); l.reemplaza = [...l.reemplaza, ...x.reemplaza]; }
                l.reemplaza = [...new Set([...l.reemplaza, ...antes.map((x) => x.id).filter(Boolean)])];
            }
            quedan.push(l);
        }
        lineas = quedan;
        const deOtras = [];
        for (const l of lineas) {
            const { confirmado, pregunta } = repetidoAlGuardar({ lineas: ya, linea: l, yo, corregir: l.de, ahora });
            l.confirmado = confirmado;
            if (pregunta) deOtras.push({ l, pregunta });
        }
        const id = `otras:${deOtras.map((x) => x.l.clave).join()}`;
        if (deOtras.length && !respuestas[id]) {
            const una = lineas.length === 1;
            const resto = lineas.length - deOtras.length;
            return { pregunta: {
                id, k: deOtras[0].l.renglon, titulo: una ? deOtras[0].pregunta.titulo : 'Otra persona ya contó esto',
                detalle: una ? deOtras[0].pregunta.detalle : deOtras.map((x) => `${x.l.lote ? `Lote ${x.l.lote}, ` : ''}${nombreDePresentacion(x.l)}: ${x.pregunta.titulo}. ${x.pregunta.detalle}`).join('\n'),
                opciones: [{ id: 'sumar', texto: 'Es otro estante, sumar' }, { id: 'no', texto: resto ? 'Guardar sólo lo demás' : 'No contarlo' }],
            } };
        }
        if (deOtras.length && respuestas[id] === 'no') lineas = lineas.filter((l) => !deOtras.some((x) => x.l === l));
    }
    return lineas.length ? { lineas: lineas.map((l) => ({ ...l, de: undefined })) } : { lineas: [], fuera: true };
}

/**
 * El costo en la hoja: es del producto, uno solo. Se escribe por la presentación
 * que se tiene en la mano (`costo`: `{ valor, de }`) y va por unidad.
 * `{ pres, sabido, pide, van }`; `van`: `{ anotar, nuestro, escrito }`, lo que se manda.
 */
export function costoDeLaHoja({ conocido, presentaciones, costo, renglones, guarda = true, cambiando = false }) {
    const pres = presentaciones.find((p) => p.value === costo?.de)
        ?? presentaciones.find((p) => renglones.some((r) => aNumero(r.por[p.value]?.cantidad) > 0)) ?? presentaciones[0];
    const sabido = costoAlContar(conocido, pres);
    const pide = guarda && (sabido.pide || (sabido.cambiar && cambiando));
    const nuestro = pide ? aNumero(costo?.valor) / Number(pres?.factor || 1) : 0;
    return { pres, sabido, pide, van: { anotar: sabido.anotar, nuestro: nuestro || sabido.anotarNuestro, escrito: nuestro > 0 } };
}
