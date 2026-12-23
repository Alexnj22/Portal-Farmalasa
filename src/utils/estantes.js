/**
 * Los estantes de una sucursal (2026-12-23): lo que comparten la app y el
 * portal. El código impreso es «EST-» y su número. La ticketera quita el guion
 * de las barras, así que el lector entrega «EST12»: valen las dos formas.
 */
const plano = (t) => String(t ?? '').replace(/\s+/g, ' ').trim();
const igual = (a, b) => plano(a).toLowerCase() === plano(b).toLowerCase();

/** El número del estante si lo leído es uno; si no, null. */
export function numeroDeEstante(texto) {
    // Un teclado en español puede cambiar el guion por otro signo.
    const m = /^\s*EST[^A-Z0-9]?(\d{1,9})\s*$/i.exec(String(texto ?? ''));
    return m ? Number(m[1]) : null;
}

/** Los que se pueden usar en una zona: los suyos y los que no son de otra zona del conteo. */
export function estantesDeLaZona(estantes, zona, zonas) {
    const ajenas = (zonas ?? []).filter((z) => z.id !== zona?.id).map((z) => z.nombre);
    return (estantes ?? []).filter((e) => igual(e.zona, zona?.nombre) || !ajenas.some((n) => igual(n, e.zona)));
}

/** El estante leído: `{ estante }`, o `{ error }` con lo que hay que decirle a la persona. */
export function buscarEstante(numero, estantes, zona, zonas) {
    const e = (estantes ?? []).find((x) => Number(x.id) === Number(numero));
    if (!e) return { error: 'Ese estante no es de esta sucursal o ya no se usa. Si lo acaban de agregar, sal del conteo y vuelve a entrar.' };
    if (!estantesDeLaZona([e], zona, zonas).length) return { error: `Ese estante es de ${e.zona}. Estás contando ${zona.nombre}.` };
    return { estante: e };
}

/** Agrupados por zona, en el orden en que llegan. */
export function estantesPorZona(estantes) {
    const zonas = [];
    for (const e of estantes ?? []) {
        let z = zonas.find((x) => igual(x.zona, e.zona));
        if (!z) zonas.push(z = { zona: e.zona, estantes: [] });
        z.estantes.push(e);
    }
    return zonas;
}

/** Qué le falta a un estante para guardarlo: `{ campo, texto }`, o null. */
export function faltaEnEstante(f, estantes = [], id = null) {
    if (!plano(f.zona)) return { campo: 'zona', texto: 'Escribe la zona.' };
    if (!plano(f.nombre)) return { campo: 'nombre', texto: 'Escribe el nombre del estante.' };
    const otro = estantes.find((e) => e.id !== id && igual(e.zona, f.zona) && igual(e.nombre, f.nombre));
    if (otro) return { campo: 'nombre', texto: `Ya hay un estante «${otro.nombre}» en ${otro.zona}${otro.activa === false ? ', sin usar. Actívalo.' : '.'}` };
    return null;
}

/** Lo que se manda a guardar. `orden` y `activa` van siempre: si faltan, la base los cambia. */
export const estanteParaGuardar = (e, cambio = {}) => {
    const x = { ...e, ...cambio };
    return { ...(e.id ? { id: e.id } : {}), zona: plano(x.zona), nombre: plano(x.nombre), orden: Number(x.orden) || 0, activa: x.activa !== false };
};
/** El que sigue en su zona queda al final. */
export const ordenSiguiente = (estantes, zona) => (estantes ?? []).filter((e) => igual(e.zona, zona)).reduce((m, e) => Math.max(m, Number(e.orden) || 0), 0) + 1;

/** «Estante 3» → «Estante 4», para seguir agregando sin volver a escribir. */
export function nombreSiguiente(nombre) {
    const m = /^(.*?)(\d+)$/.exec(plano(nombre));
    return m ? `${m[1]}${String(Number(m[2]) + 1).padStart(m[2].length, '0')}` : '';
}

/** La etiqueta que se pega en el estante. El código no se escribe: lo dicen la zona y el nombre. */
export const etiquetaDeEstante = (e, sucursal = '') => ({
    titulo: '',
    bloques: [{ titulo: plano(e.zona), texto: plano(e.nombre), destacado: true }],
    codigos: [{ valor: e.codigo, simbologia: 'CODE128', alto: 120, modulo: 3 }],
    pie: sucursal ? [sucursal] : [],
});

/** La caja recibe 50 papeles a la vez, y pueden estar esperando otros. */
export const ETIQUETAS_POR_TANDA = 30;

/** Lo que falta imprimir de una zona; si ya salió todo, se vuelve a ofrecer completa. */
export function porImprimir(estantes, impresos) {
    const faltan = estantes.filter((e) => !impresos.includes(e.id));
    return faltan.length ? faltan : estantes;
}

/** Lo ya impreso después de mandar `lista`, de la que salieron `ids`. Lo que se mandó y no salió deja de contar: así una segunda vuelta también avanza. */
export function anotarImpresos(impresos, lista, ids) {
    return [...impresos.filter((i) => !lista.some((e) => e.id === i)), ...ids];
}

/** Manda las etiquetas una por una y se detiene en la primera que falla: `{ enviadas, ids, faltan, error }`. */
export async function imprimirEtiquetas(estantes, sucursal, mandar) {
    const ids = [];
    for (const e of estantes.slice(0, ETIQUETAS_POR_TANDA)) {
        const r = await mandar(etiquetaDeEstante(e, sucursal), `Estante ${plano(e.zona)} ${plano(e.nombre)}`);
        if (!r?.ok) return { enviadas: ids.length, ids, faltan: estantes.length - ids.length, error: r?.detalle || 'No se pudo mandar a la caja.' };
        ids.push(e.id);
    }
    return { enviadas: ids.length, ids, faltan: estantes.length - ids.length, error: null };
}
