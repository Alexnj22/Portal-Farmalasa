import { correrMes, diasEntre, hoySV } from './fecha';
import { avisoDeLote } from './plazoDeDevolucion';

// Vencimientos por lote (paso 7 del plan de lotes, 2026-12-08). Qué hacer con
// cada lote de cada sucursal, según la política de devolución del proveedor
// (decisión del usuario: «Bodega define la política, y según proveedor /
// viñeta sabe cuándo enviar»). La política ya existe y se resuelve en la base
// (`get_product_vencimiento_policy`); las fechas, en `plazoDeDevolucion.js`.
//
//   · sucursal → mandar a Bodega antes de `limiteDeEnvioABodega` (el envío
//     tarda ~1 mes en llegar);
//   · Bodega   → devolver al proveedor antes de que falten `meses_devolucion`
//     meses para el vencimiento;
//   · no devolutivo → reportar desde los 7 meses (la regla de siempre);
//   · bloqueado → sacarlo del estante: no se vende ni se traslada.

/** Lo que falta para que Bodega lo devuelva al proveedor: `vence` menos los meses. */
export function limiteDeDevolucionAlProveedor(vence, meses) {
    if (!vence || meses == null) return null;
    return `${correrMes(vence, -Number(meses))}-${String(vence).slice(8, 10)}`;
}

/** Días antes del límite en que el lote ya entra a la lista. */
export const AVISO_DIAS = 45;

/**
 * La acción de una fila de `vencimientos_json`.
 * Devuelve `{ accion, limite, dias, urgente }`; `accion` es una de
 * bloqueado · vencido · fuera_de_plazo · enviar · reportar · por_vencer · al_dia.
 */
export function accionDeVencimiento(fila, hoy = hoySV()) {
    const dias = fila.vence ? diasEntre(hoy, fila.vence) : null;
    if (fila.bloqueado) return { accion: 'bloqueado', limite: null, dias, urgente: true };
    if (dias != null && dias < 0) return { accion: 'vencido', limite: null, dias, urgente: true };
    const pol = fila.politica;
    if (pol?.es_devolutivo && pol.meses_devolucion != null) {
        const limite = fila.es_bodega
            ? limiteDeDevolucionAlProveedor(fila.vence, pol.meses_devolucion)
            : avisoDeLote({ fecha_vencimiento: fila.vence }, pol, hoy).limite;
        const faltan = diasEntre(hoy, limite);
        if (faltan < 0) return { accion: 'fuera_de_plazo', limite, dias, urgente: dias <= 30 };
        if (faltan <= AVISO_DIAS) return { accion: 'enviar', limite, dias, urgente: faltan <= 15 };
        return { accion: 'al_dia', limite, dias, urgente: false };
    }
    if (pol && !pol.es_devolutivo) {
        return { accion: dias <= 210 ? 'reportar' : 'al_dia', limite: null, dias, urgente: dias <= 30 };
    }
    // Sin política: sólo lo que vence pronto.
    return { accion: dias != null && dias <= 90 ? 'por_vencer' : 'al_dia', limite: null, dias, urgente: dias != null && dias <= 30 };
}

export const ACCIONES = {
    bloqueado:      { rotulo: 'Bloqueado',            tono: 'danger',  orden: 0 },
    vencido:        { rotulo: 'Vencido',              tono: 'danger',  orden: 1 },
    enviar:         { rotulo: 'Enviar ya',            tono: 'warning', orden: 2 },
    fuera_de_plazo: { rotulo: 'Fuera de plazo',       tono: 'danger',  orden: 3 },
    reportar:       { rotulo: 'No devolutivo',        tono: 'chart-4', orden: 4 },
    por_vencer:     { rotulo: 'Por vencer',           tono: 'warning', orden: 5 },
    al_dia:         { rotulo: 'En plazo',             tono: 'neutral', orden: 6 },
};

/** Qué hacer, dicho para la persona: depende de si la fila es de Bodega. */
export function queHacer(fila, a) {
    switch (a.accion) {
        case 'bloqueado': return 'Sacarlo del estante. No se vende ni se traslada.';
        case 'vencido': return 'Pasarlo a vencidos.';
        case 'enviar': return fila.es_bodega ? 'Devolverlo al proveedor.' : 'Mandarlo a Bodega.';
        case 'fuera_de_plazo': return fila.es_bodega ? 'El proveedor ya no lo recibe. Venderlo antes de que venza.' : 'Bodega ya no lo puede devolver. Venderlo antes de que venza.';
        case 'reportar': return 'El proveedor no lo recibe de vuelta. Avisar al jefe de sucursal.';
        case 'por_vencer': return 'Venderlo primero.';
        default: return '';
    }
}

/**
 * Las filas con su acción, sin las que están en plazo, en el orden de la
 * lista: primero lo urgente, después por fecha.
 */
export function listaDeVencimientos(filas, hoy = hoySV()) {
    return (filas ?? [])
        .map((f) => ({ ...f, ...accionDeVencimiento(f, hoy) }))
        .filter((f) => f.accion !== 'al_dia')
        .sort((a, b) => (ACCIONES[a.accion].orden - ACCIONES[b.accion].orden)
            || String(a.limite ?? a.vence ?? '').localeCompare(String(b.limite ?? b.vence ?? ''))
            || String(a.nombre).localeCompare(String(b.nombre)));
}

/** Cuántas filas y unidades hay de cada acción. */
export function conteoDeVencimientos(lista) {
    const c = {};
    for (const f of lista ?? []) {
        const x = (c[f.accion] ??= { filas: 0, unidades: 0 });
        x.filas += 1;
        x.unidades += Number(f.existencia) || 0;
    }
    return c;
}
