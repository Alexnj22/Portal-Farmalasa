// ¿Esta persona marca asistencia? (2026-12-23) Por su contrato hay quien cumple
// su horario sin marcarlo. Gemelo de `marca_asistencia_el` en la base: vale
// desde una fecha y antes de ella rige lo contrario; sin fecha, vale siempre.
import { fechaTexto, hoySV } from './fecha';

export function marcaAsistenciaEl(emp, dia = hoySV()) {
    const marca = emp?.marca_asistencia !== false;
    const desde = emp?.marca_asistencia_desde;
    return !desde || String(dia) >= String(desde).slice(0, 10) ? marca : !marca;
}

/** Lo que se lee en la ficha debajo del interruptor. */
export function textoDeMarcaAsistencia(emp, hoy = hoySV()) {
    const marca = emp?.marca_asistencia !== false;
    const desde = String(emp?.marca_asistencia_desde || '').slice(0, 10);
    const cuando = desde > hoy ? ` desde el ${fechaTexto(desde, { day: 'numeric', month: 'long' })}` : '';
    if (marca) return `Marca su entrada y su salida${cuando}.`;
    return `No marca${cuando}. Cumple su horario y no se le cuentan ausencias.${emp?.no_marca_motivo ? ` Motivo: ${emp.no_marca_motivo}` : ''}`;
}
