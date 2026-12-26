import { formatMoney } from './formatNumber';
import { hora12 } from './hora';

/* Los textos y las reglas de «Resolver» (2026-12-21), en un solo sitio para el
 * portal y la app. Qué hay pendiente y quién puede resolverlo lo dice la base. */

export const MOTIVO_MINIMO = 10;

const limpio = (v) => String(v ?? '').trim();

const DONDE = {
    mi_caja: 'Se revisa en los movimientos de la caja.',
    bonos: 'Se resuelve en Bonos de promoción por pagar.',
    solicitudes: 'Se resuelve en Solicitudes.',
    cuentas_por_cobrar: 'Se resuelve en Cuentas por cobrar.',
    cobro: 'Falta terminar el cobro.',
    automatico: 'Se está confirmando.',
    ventas: 'Se resuelve en Ventas.',
    pago_mapfre: 'Anótalo en Mi caja, en Pago de Mapfre.',
};

export const seResuelveAqui = (fila) => fila?.donde === 'resolver';

/** Qué se le dice a esta persona sobre esta fila. */
export function dondeSeResuelve(fila, puede) {
    if (seResuelveAqui(fila)) {
        return puede ? null : puede === false ? 'Lo resuelve administración.' : 'No se pudo revisar si puedes resolverlo. Actualiza la pantalla.';
    }
    // El copago dice él mismo qué falta; el texto viene de la base.
    if (fila?.clase === 'copago_mapfre' && limpio(fila.aviso)) return limpio(fila.aviso);
    return DONDE[fila?.donde] ?? 'Lo resuelve administración.';
}

/** Las respuestas posibles. Vacía: no se pregunta qué pasó, se busca en la caja. */
export function opcionesDe(clase) {
    if (clase === 'cobro_credito') {
        return [{ value: 'entro', label: 'Sí entró el abono' }, { value: 'no_entro', label: 'No entró' }];
    }
    if (clase === 'copago_mapfre') {
        return [{ value: 'cobrada', label: 'Ya está anotado' }, { value: 'no_cobrada', label: 'No pagó' }];
    }
    if (clase === 'abonos_mostrador') return [];
    return [{ value: 'cobrada', label: 'Sí se cobró' }, { value: 'no_cobrada', label: 'No se cobró' }];
}

/** Lo que conviene saber antes de elegir. `null` = nada. */
export const ayudaDe = (clase) => (clase === 'copago_mapfre'
    ? 'Esto no anota dinero. Si el asegurado pagó y falta anotarlo, usa Pago de Mapfre en Mi caja.' : null);

export const abonosCompletos = (filas) => (filas || [])
    .map((a) => ({ credito: limpio(a.credito), abono: limpio(a.abono) }))
    .filter((a) => a.credito && a.abono);

/** Qué falta para guardar, y a qué campo ir. `null` = se puede. */
export function queFaltaParaResolver({ clase, decision, motivo, abonos, dudosos, elegidos, esOtro, marcado }) {
    if (marcado) return { texto: 'Esto lo revisa Soporte.', campo: 'dudosos' };
    if (opcionesDe(clase).length && !decision) return { texto: 'Elige qué pasó.', campo: 'decision' };
    if (clase === 'cobro_credito' && decision === 'entro') {
        const llenos = abonosCompletos(abonos);
        const aMedias = (abonos || []).some((a) => !!limpio(a.credito) !== !!limpio(a.abono));
        if (!llenos.length || aMedias) return { texto: 'Escribe el número del crédito y el del abono.', campo: 'abonos' };
        if (new Set(llenos.map((a) => a.abono)).size !== llenos.length) return { texto: 'Hay un abono repetido.', campo: 'abonos' };
    }
    if (clase === 'cobro_credito' && dudosos?.length && !esOtro) {
        return { texto: 'Revisa los parecidos.', campo: 'dudosos' };
    }
    if (clase === 'abonos_mostrador' && dudosos?.length) {
        if (dudosos.some((d) => elegidos?.[d.n] === undefined)) return { texto: 'Elige cuál es cada abono.', campo: 'dudosos' };
        const usados = dudosos.map((d) => elegidos[d.n]).filter((x) => x != null);
        if (new Set(usados).size !== usados.length) return { texto: 'Un mismo abono no puede ser dos.', campo: 'dudosos' };
    }
    if (limpio(motivo).length < MOTIVO_MINIMO) return { texto: 'Explica qué revisaste en la caja.', campo: 'motivo' };
    return null;
}

const ERRORES = {
    MOTIVO_CORTO: 'Explica qué revisaste en la caja.',
    PERMISSION_DENIED: 'Esto lo resuelve administración.',
    NO_PENDIENTE: 'Ya se resolvió.',
    YA_RESUELTO: 'Ya se resolvió con la otra respuesta.',
    NO_SE_GUARDO: 'No se guardó nada. Vuelve a intentarlo.',
    ABONO_MARCADO: 'La caja tiene un abono de este cobro que no se puede anotar. No lo cobres otra vez y avisa a Soporte.',
    TODAVIA_NO: 'Todavía se está intentando. Espera media hora.',
    NO_SE_SABE: 'No hubo respuesta. Guarda otra vez: no se repite.',
    ABONO_ENCONTRADO: 'La caja sí tiene este abono. Revisa los números y guarda.',
    ABONO_DUDOSO: 'La caja tiene abonos parecidos. Revisa si son de este cobro.',
    NO_CALZA: 'Esos abonos no suman lo que se cobró. Revisa los números.',
    SIN_PLAN: 'No se sabe cuánto se cobró, así que no se puede anotar desde aquí. Avisa a Soporte.',
};

/** El texto del rechazo. El del servidor gana: ya viene escrito para la persona. */
export function textoDelRechazo(r) {
    const delServidor = limpio(r?.error);
    if (delServidor && !/^[A-Z_]+$/.test(delServidor) && r.codigo !== 'PERMISSION_DENIED' && delServidor.length <= 240
        && !/function|schema|violates|syntax|fetch/i.test(delServidor)) return delServidor;
    return ERRORES[r?.codigo] ?? 'No se pudo guardar. Vuelve a intentarlo.';
}

const QUEDA = {
    finalizada: 'Quedó como cobrado.',
    guardada: 'Queda por terminar el cobro.',
    sin_cobro: 'Ya se puede cobrar de nuevo.',
    en_caja: 'Quedó sin cobrar.',
    hecho: 'El abono quedó anotado.',
    anotado: 'Quedó como anotado.',
    soltado: 'Ya se puede cobrar de nuevo.',
    faltan_abonos: 'Falta aplicar los abonos. En un rato salen aquí para resolverlos.',
};
export const textoDeLoResuelto = (r) => (r?.clase === 'copago_mapfre' && r.queda === 'sin_cobro'
    ? 'Quedó sin copago.' : QUEDA[r?.queda] ?? 'Quedó resuelto.');

/** El dinero que entró y no se aplicó a ningún crédito: hay que decirlo entero. */
export const textoDeLoQueFalta = (f) =>
    `${formatMoney(Number(f?.monto) || 0)}${f?.credito ? ` del crédito ${f.credito}` : ''}${f?.forma ?? f?.pago ? ` · ${String(f.forma ?? f.pago).toLowerCase()}` : ''}`;

/** Lo que hay que decir del dinero sin aplicar. El aviso del servidor ya trae la lista. */
export const avisoDeLoQueFalta = (r) => (r?.aviso ? { texto: r.aviso, filas: [] }
    : r?.faltan?.length ? { texto: 'Este dinero entró y no se aplicó a ningún crédito.', filas: r.faltan.map(textoDeLoQueFalta) } : null);

/** El número de un abono de la caja. Vacío si la caja no lo mostró. */
export const numeroDeAbono = (c) => limpio(c && typeof c === 'object' ? c.abono ?? c.erp_id : c);

/** Los de la caja que se pueden elegir, y los que no muestran su número. */
export const candidatosDe = (d) => ({
    elegibles: (d?.candidatos || []).filter((c) => numeroDeAbono(c)),
    sinNumero: (d?.candidatos || []).filter((c) => !numeroDeAbono(c)),
});

/** Un abono de la caja en un renglón, con lo que ayuda a reconocerlo. */
export function rotuloDeAbono(c) {
    const numero = numeroDeAbono(c);
    const [, mes, dia] = limpio(c?.fecha).split('-');
    return [
        numero ? `Abono ${numero}` : 'Abono sin número',
        c?.credito ? `crédito ${c.credito}` : null,
        c?.monto != null ? formatMoney(Number(c.monto)) : null,
        c?.forma ? limpio(c.forma).toLowerCase() : null,
        dia ? `${dia}/${mes}` : null,
        c?.hora ? hora12(c.hora) || null : null,
        c?.documento ? `documento ${c.documento}` : null,
    ].filter(Boolean).join(' · ');
}
