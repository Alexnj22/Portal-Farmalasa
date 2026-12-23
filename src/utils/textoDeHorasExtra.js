// Cómo se lee una hora de más y quién la autorizó, en el portal y en la app.
import { fechaTexto } from './fecha';
import { shortEmployeeName } from './nameUtils';
import { claseDeDia } from './reglasDePago';

const enHoras = (h) => `${Number(h).toFixed(2).replace(/\.?0+$/, '')} h`;
const CLASE_DE_DIA = { ASUETO: 'Asueto', DESCANSO: 'Día de descanso' };
/** «viernes, 5 de marzo · 1.5 h de más (0.5 h de noche) · Asueto». */
export function textoDeHorasDeMas(dia, total, deNoche) {
    return [
        `${fechaTexto(dia.work_date, { weekday: 'long', day: 'numeric', month: 'long' })} · ${enHoras(total)} de más${Number(deNoche) > 0 ? ` (${enHoras(deNoche)} de noche)` : ''}`,
        CLASE_DE_DIA[claseDeDia(dia)],
    ].filter(Boolean).join(' · ');
}

const AUTORIZA = {
    CODIGO: 'con código de autorización',
    TURNO_EXTRA: 'por un turno extra aprobado',
    HORARIO: 'por su horario publicado',
};
/** De dónde salió la autorización: «Autorizadas por su horario publicado». */
export function quienAutorizo(dia) {
    const de = (dia?.extra_autorizada_por || []).map((x) => (x === 'TALENTO_HUMANO'
        ? `por ${dia.extra_autorizacion_th?.nombre ? shortEmployeeName(dia.extra_autorizacion_th.nombre) : 'Talento Humano'}${dia.extra_autorizacion_th?.motivo ? ` (${dia.extra_autorizacion_th.motivo})` : ''}`
        : AUTORIZA[x])).filter(Boolean);
    return de.length ? `Autorizadas ${de.join(' y ')}` : '';
}
