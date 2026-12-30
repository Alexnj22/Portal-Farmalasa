// Las reglas de la ficha de un producto, sin pantalla (2026-12-15): las usa la
// ficha del portal (`views/productos/FichaDeProducto`) y la de la app. Qué se
// guarda lo decide la función `ficha-producto`; esto sólo arma lo que se manda
// y la vista previa de precios.

import { formatMoney } from './formatNumber';
import { srsParaGuardar } from './inventarioInicial';
import { principiosDeSrs } from './enriquecerSrs';

export const BANDERAS_DE_PRODUCTO = [
    { k: 'antibiotico', titulo: 'Bajo receta', detalle: 'Pide receta y va al libro.' },
    { k: 'regulado', titulo: 'Lleva lote', detalle: 'Pide lote y vencimiento.' },
    { k: 'perecedero', titulo: 'Vence', detalle: 'Tiene fecha de vencimiento.' },
    { k: 'exento', titulo: 'Exento de IVA', detalle: 'No cobra IVA.' },
    { k: 'decimal', titulo: 'Se vende por fracción', detalle: 'Se vende una parte de la unidad.' },
    { k: 'activo', titulo: 'Activo', detalle: 'Se puede vender y pedir.' },
];

// Las que hay que contestar al crear: nacen sin respuesta (`null`).
export const PREGUNTAS_AL_CREAR = [
    { k: 'regulado', titulo: '¿Lleva lote?', detalle: 'Pide lote y vencimiento.', falta: 'decir si lleva lote' },
    { k: 'antibiotico', titulo: '¿Es bajo receta?', detalle: 'Pide receta y va al libro.', falta: 'decir si es bajo receta' },
];
/** Las demás, que sí nacen con un valor. */
export const BANDERAS_AL_CREAR = BANDERAS_DE_PRODUCTO.filter((b) => b.k !== 'activo' && !PREGUNTAS_AL_CREAR.some((q) => q.k === b.k));

// Las listas con % sobre el Regular. Premium no se usa (usuario, 2026-12-07).
export const LISTAS_PCT = [
    { k: 'descuento_1', t: 'Público' },
    { k: 'vip', t: 'Preferente' },
    { k: 'clinica', t: 'Mayoreo' },
    { k: 'mayoreo', t: 'Mayoreo Plus' },
];

export const PRESENTACION_VACIA = { id_presentacion: '', descripcion: '1X1', unidades: '1', costo: '', barcode: '', regular: '' };
export const PRODUCTO_NUEVO = {
    nombre: '', barcode: '', marca: '', composicion: '', laboratorio: '', proveedor: '', categoria: '',
    antibiotico: null, regulado: null, perecedero: true, exento: false, decimal: false, activo: true,
    regla: { descuento_1: '', vip: '', clinica: '', mayoreo: '' },
    presentaciones_nuevas: [{ ...PRESENTACION_VACIA, id_presentacion: '1' }],
    codigos_extra: [], principios: [], lab_srs: '', srs: null,
};
export const CLAVE_BORRADOR_PRODUCTO = 'ficha-producto-nuevo-2';

/** Un número escrito a mano («1,5» o «1.5»); vacío = NaN. */
export const numeroDeFicha = (v) => (v === '' || v == null ? NaN : Number(String(v).replace(',', '.')));

/** El formulario a partir de la ficha leída. */
export function formDeFicha(f) {
    return {
        nombre: f.nombre, barcode: f.barcode, marca: f.marca, composicion: f.composicion,
        laboratorio: f.laboratorio?.value ?? '', proveedor: f.proveedor?.value ?? '',
        antibiotico: f.antibiotico, regulado: f.regulado, perecedero: f.perecedero,
        exento: f.exento, decimal: f.decimal, activo: f.activo,
        presentaciones: f.presentaciones.map((p) => ({
            id_prp: p.id_prp, descripcion: p.descripcion, costo: String(p.costo ?? ''), barcode: p.barcode ?? '',
        })),
    };
}

const sinMarcaDeCosto = (p) => { const n = { ...p }; delete n.costo_puesto; delete n.costo_antes; delete n.costo_escrito; return n; };

/**
 * Lo que muestra el campo del costo: `{ valor, antes }`. Tras «Cambiar» abre
 * VACÍO: con el de antes adentro, lo escrito se le pegaba (3.50 y 4.5 daban
 * 3.54). Mientras siga vacío, el costo es el de antes.
 */
export const campoDeCosto = (p) => ({ valor: p.costo_antes != null && !p.costo_escrito ? '' : p.costo, antes: p.costo_antes ?? null });
/** ¿El costo de esa presentación ya vino puesto? No se pide: se muestra. */
export const costoYaPuesto = (p) => !!p?.costo_puesto && numeroDeFicha(p.costo) > 0;

/**
 * Las demás presentaciones siguen al costo de la primera, por sus unidades, también
 * si se corrige. La que alguien escribió a mano (`costo_puesto: false`) no se toca.
 */
export function repartirCosto(presentaciones) {
    const [una] = presentaciones;
    if (una?.costo_puesto === undefined) return presentaciones;
    const unidad = (numeroDeFicha(una.costo) || 0) / (numeroDeFicha(una.unidades) || 1);
    return presentaciones.map((p, i) => (!i || !p.costo_puesto ? p
        : { ...p, costo: unidad > 0 && numeroDeFicha(p.unidades) > 0 ? String(Math.round(unidad * numeroDeFicha(p.unidades) * 10000) / 10000) : '' }));
}

/** Lo que ya se sabe del producto (`{ nombre, costo }`), en lo que siga vacío. */
export function conLoQueYaSeSabe(f, sabido) {
    if (!sabido) return f;
    const [una, ...otras] = f.presentaciones_nuevas;
    const pone = Number(sabido.costo) > 0 && !(numeroDeFicha(una.costo) > 0);
    return {
        ...f, nombre: f.nombre.trim() ? f.nombre : String(sabido.nombre ?? '').toUpperCase().slice(0, 120),
        presentaciones_nuevas: pone ? repartirCosto([{ ...una, costo: String(sabido.costo), costo_puesto: true }, ...otras]) : f.presentaciones_nuevas,
    };
}

/** Lo que se manda al crear: números de verdad y los % vacíos como null. */
export function datosDeProductoNuevo(f) {
    const datos = { ...f };
    // El principio activo es del portal: se guarda aparte, con el producto ya creado.
    delete datos.principios; delete datos.lab_srs; delete datos.srs;
    return {
        ...datos,
        presentaciones_nuevas: f.presentaciones_nuevas.map((p) => ({
            ...sinMarcaDeCosto(p), unidades: numeroDeFicha(p.unidades), costo: numeroDeFicha(p.costo) || 0, regular: numeroDeFicha(p.regular),
        })),
        regla: Object.fromEntries(LISTAS_PCT.map((l) => [l.k, f.regla[l.k] === '' ? null : numeroDeFicha(f.regla[l.k])])),
    };
}

/** El precio de una lista con su % sobre el Regular (al centavo y arriba a 5). */
export function precioDeLista(regular, pct) {
    if (pct === '' || pct == null || Number.isNaN(numeroDeFicha(pct))) return regular;
    const c = Math.round(Math.round(regular * (1 - numeroDeFicha(pct) / 100) * 100) / 100 * 100);
    return Math.ceil(c / 5) * 5 / 100;
}

/**
 * Cambiar un dato de una presentación. La descripción sigue a las unidades
 * («1X10») mientras nadie la haya escrito a su manera.
 */
export function cambiarPresentacion(p, k, v) {
    const n = { ...p, [k]: v };
    if (k === 'costo' && p.costo_puesto) n.costo_puesto = false;
    if (k === 'costo_puesto' && v === false) Object.assign(n, { costo_antes: String(p.costo ?? ''), costo_escrito: false });
    if (k === 'costo' && p.costo_antes != null) {
        n.costo_escrito = !!String(v ?? '').trim();
        if (!n.costo_escrito) n.costo = p.costo_antes;
    }
    if (k === 'unidades' && /^(1X\d*)?$/.test(String(p.descripcion ?? '').trim())) n.descripcion = v ? `1X${v}` : '';
    return n;
}

/** Lo que deja vender a ese precio: `{ gana, margen }` (margen sobre el precio), o null sin costo. */
export function gananciaDe(precio, costo) {
    const c = numeroDeFicha(costo);
    if (!(precio > 0) || !(c > 0)) return null;
    return { gana: precio - c, margen: Math.round(((precio - c) / precio) * 100) };
}

/** Las listas que quedan al costo o por debajo, con el % más alto que todavía deja ganancia. */
export function listasBajoCosto(f) {
    const pres = (f.presentaciones_nuevas ?? [])
        .map((p) => ({ p, regular: numeroDeFicha(p.regular), costo: numeroDeFicha(p.costo) }))
        .filter((x) => x.regular > 0 && x.costo > 0 && x.regular > x.costo);
    const out = [];
    for (const l of LISTAS_PCT) {
        const pct = numeroDeFicha(f.regla?.[l.k]);
        if (!(pct > 0)) continue;
        const mal = pres.find((x) => precioDeLista(x.regular, pct) <= x.costo);
        if (!mal) continue;
        let tope = Math.min(99, Math.floor(pct));
        while (tope > 0 && pres.some((x) => precioDeLista(x.regular, tope) <= x.costo)) tope -= 1;
        out.push({ k: l.k, t: l.t, presentacion: mal.p.descripcion, precio: precioDeLista(mal.regular, pct), costo: mal.costo, tope });
    }
    return out;
}

/** Lo que falta para poder crear el producto, en el orden de la pantalla. */
export function faltaEnProductoNuevo(f) {
    const falta = [];
    if (String(f.nombre ?? '').trim().length < 4) falta.push('el nombre');
    if (!f.laboratorio) falta.push('el laboratorio');
    const pres = f.presentaciones_nuevas ?? [];
    if (pres.some((p) => !p.id_presentacion)) falta.push('el tipo de presentación');
    if (pres.some((p) => !(numeroDeFicha(p.unidades) > 0))) falta.push('las unidades');
    if (pres.some((p) => !String(p.descripcion ?? '').trim())) falta.push('la descripción');
    if (pres.some((p) => !(numeroDeFicha(p.regular) > 0))) falta.push('el precio Regular');
    for (const q of PREGUNTAS_AL_CREAR) if (typeof f[q.k] !== 'boolean') falta.push(q.falta);
    return falta;
}

const enLista = (l) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} y ${l[l.length - 1]}`);

/**
 * Lo que Salvi dice mientras se crea un producto (2026-12-15, usuario: «¿y
 * salvi?»): una sola cosa a la vez, la más cara primero. `arreglo` es lo que
 * puede poner con un toque: `{ texto, regla }`. `frena` = no se puede crear.
 */
export function salviEnProductoNuevo(f) {
    const falta = faltaEnProductoNuevo(f);
    const pendiente = falta.length ? ` Falta ${enLista(falta)}.` : '';
    const bajoCosto = (f.presentaciones_nuevas ?? []).find((p) => numeroDeFicha(p.regular) > 0 && numeroDeFicha(p.costo) > 0
        && numeroDeFicha(p.regular) <= numeroDeFicha(p.costo));
    if (bajoCosto) {
        return { estado: 'aviso', texto: `El Regular de ${bajoCosto.descripcion || 'esa presentación'} es ${formatMoney(numeroDeFicha(bajoCosto.regular))} y cuesta ${formatMoney(numeroDeFicha(bajoCosto.costo))}. Así no deja ganancia.${pendiente}`, frena: !!pendiente };
    }
    const listas = listasBajoCosto(f);
    if (listas.length) {
        const [l] = listas;
        const mas = listas.length > 1 ? ` También ${enLista(listas.slice(1).map((x) => x.t))}.` : '';
        return {
            estado: 'aviso', frena: !!pendiente,
            texto: `${l.t} queda en ${formatMoney(l.precio)} y cuesta ${formatMoney(l.costo)}: se vende sin ganar.${mas}${pendiente}`,
            arreglo: {
                texto: listas.length > 1 ? 'Bajar esos descuentos' : l.tope > 0 ? `Dejarlo en ${l.tope}%` : 'Quitar el descuento',
                regla: { ...f.regla, ...Object.fromEntries(listas.map((x) => [x.k, x.tope > 0 ? String(x.tope) : ''])) },
            },
        };
    }
    if (f.barcode && !/^\d{8,14}$/.test(f.barcode)) {
        return { estado: 'aviso', texto: 'El código principal va de 8 a 14 números. Revísalo o escanéalo.', frena: true };
    }
    if (pendiente) return { estado: 'atencion', texto: pendiente.trim(), frena: true };
    if (!(f.presentaciones_nuevas ?? []).every((p) => numeroDeFicha(p.costo) > 0)) {
        return { estado: 'atencion', texto: 'Ya lo puedes crear. Si pones el costo, te digo cuánto deja cada precio.', frena: false };
    }
    if (!f.barcode) return { estado: 'atencion', texto: 'Ya lo puedes crear. Con el código de barras sale al escanearlo.', frena: false };
    return { estado: 'bien', texto: 'Está completo. Ya lo puedes crear.', frena: false };
}

const plano = (t) => String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
    .replace(/\b(LABORATORIOS?|S\.?A\.?|DE C\.?V\.?|LTDA|INC)\b\.?/g, ' ').replace(/[^A-Z0-9]+/g, ' ').trim();

/** El laboratorio de nuestra lista que es el de la SRS, o null si no hay uno solo claro. */
export function laboratorioDeSrs(lab, laboratorios = []) {
    const q = plano(lab);
    if (!q) return null;
    const iguales = laboratorios.filter((o) => plano(o.label) === q);
    const l = iguales.length ? iguales : laboratorios.filter((o) => { const p = plano(o.label); return p.length >= 4 && (q.startsWith(`${p} `) || p.startsWith(`${q} `)); });
    return l.length === 1 ? l[0] : null;
}

/** Lo que un resultado de la SRS deja puesto al crear; la persona lo confirma. */
export function productoDesdeSrs(r, laboratorios = []) {
    const lab = laboratorioDeSrs(r.lab, laboratorios);
    return {
        srs: srsParaGuardar(r),
        nombre: String(r.nombre ?? '').toUpperCase().slice(0, 120),
        laboratorio: lab?.value ?? '', lab_srs: lab ? '' : (r.lab ?? ''),
        principios: principiosDeSrs({ principio_activo: r.principio, concentracion: r.conc }),
    };
}

/**
 * Con qué empieza «Producto nuevo»: el borrador, salvo que lo que se tiene en la
 * mano sea otro producto; mezclarlos le pondría el laboratorio o el principio
 * activo de uno al otro.
 */
export function empezarProducto(borrador, inicial) {
    const b = borrador ?? {};
    const otro = inicial && ((inicial.barcode && inicial.barcode !== b.barcode) || (!inicial.barcode && inicial.nombre && inicial.nombre !== b.nombre));
    return {
        ...PRODUCTO_NUEVO, ...(otro ? {} : b),
        ...(inicial?.barcode ? { barcode: inicial.barcode } : {}), ...(inicial?.nombre ? { nombre: inicial.nombre } : {}),
    };
}
