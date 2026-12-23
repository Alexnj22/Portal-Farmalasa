// ¿Esta persona marca asistencia? (2026-12-23) Por su contrato hay quien cumple
// su horario sin marcarlo. Gemelo de `marca_en_periodos` en la base: la ficha
// trae todos los cambios con su fecha y cada día vale el que regía. Sin cambios,
// marca. `2000-01-01` es «siempre».
import { fechaTexto, hoySV } from './fecha';

const periodosDe = (emp) => (Array.isArray(emp?.marca_periodos) ? emp.marca_periodos : [])
    .filter((p) => p?.desde)
    .map((p) => ({ desde: String(p.desde).slice(0, 10), marca: p.marca !== false }))
    .sort((a, b) => a.desde.localeCompare(b.desde));

export function marcaAsistenciaEl(emp, dia = hoySV()) {
    return periodosDe(emp).filter((p) => p.desde <= String(dia)).at(-1)?.marca ?? true;
}

/** Lo que queda valiendo después del último cambio: es lo que muestra el interruptor. */
export function marcaAsistenciaAlFinal(emp) {
    return periodosDe(emp).at(-1)?.marca ?? true;
}

/** Lo que se lee en la ficha debajo del interruptor. */
export function textoDeMarcaAsistencia(emp, hoy = hoySV()) {
    const ahora = marcaAsistenciaEl(emp, hoy)
        ? 'Marca su entrada y su salida.'
        : 'No marca. Cumple su horario y no se le cuentan ausencias.';
    const despues = periodosDe(emp).filter((p) => p.desde > hoy)
        .map((p) => ` Desde el ${fechaTexto(p.desde, { day: 'numeric', month: 'long' })}, ${p.marca ? 'marca' : 'no marca'}.`).join('');
    const hayNo = !marcaAsistenciaEl(emp, hoy) || periodosDe(emp).some((p) => p.desde > hoy && !p.marca);
    return `${ahora}${despues}${hayNo && emp?.marca_motivo ? ` Motivo: ${emp.marca_motivo}` : ''}`;
}
