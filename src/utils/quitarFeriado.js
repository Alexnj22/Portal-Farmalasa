// Lo que se lee antes de quitar un feriado o de cambiarle el día o las sucursales, igual en el portal y en la app.
// Fuente: Código de Trabajo, arts. 190, 192 y 627; D. L. 339 de 2016 (10 de
// mayo) y D. L. 208 de 2012 (17 de junio). De dónde sale cada feriado lo
// contesta la base (`asueto_base_legal`), no esta pantalla.
import { esAsuetoLocal, sucursalesDelAsueto } from './asuetos';
import { fechaTexto } from './fecha';
import { ordenarSucursales } from '../constants/erp';

const DIA = { day: 'numeric', month: 'long', year: 'numeric' };
const CONSECUENCIAS = [
    'Quien trabaje ese día ya no recibirá el recargo del 100 % (art. 192).',
    'A quien descanse ese día le puede salir una falta.',
    'La empresa se expone a reclamos y a una multa de hasta 12 salarios mínimos por cada prestación que no dé (art. 627).',
];

export const MOTIVO_MINIMO = 10;
export const motivoCompleto = (motivo) => String(motivo || '').trim().length >= MOTIVO_MINIMO;

function origen({ base, fecha }) {
    if (base === 'codigo') return 'Es asueto por ley (Código de Trabajo, art. 190).';
    if (base === 'decreto') return `Es asueto por ley (${String(fecha).slice(5, 7) === '05' ? 'Decreto 339 de 2016' : 'Decreto 208 de 2012'}).`;
    if (base === 'local') return 'La fiesta principal del lugar es asueto por ley (Código de Trabajo, art. 190).';
    return null;
}

/** Los textos del diálogo a partir de lo que contesta `feriado_por_quitar`. `cambio`: cómo quedaría, si no se quita. */
export function textoDeQuitarFeriado(f, cambio = null) {
    const deLey = origen(f);
    const personas = !f.hay_horario ? 'Todavía no hay horario para ese día.'
        : f.personas === 1 ? 'Afecta a 1 persona con turno ese día.'
            : `Afecta a ${f.personas} personas con turno ese día.`;
    return {
        cuando: `${fechaTexto(f.fecha, DIA)} · ${f.sucursales ? ordenarSucursales(f.sucursales).join(', ') || 'Sin sucursales' : 'Todas las sucursales'}`,
        repite: cambio ? `Quedaría: ${cambio}.` : f.se_repite ? 'Se quita de todos los años.' : null,
        personas,
        frenado: !f.usado_el ? null : f.usado_en === 'planilla'
            ? `No se puede ${cambio ? 'cambiar' : 'quitar'} porque ya se usó: hay una quincena aprobada con el ${fechaTexto(f.usado_el, DIA)}. ${cambio ? 'Cambiarlo' : 'Quitarlo'} alteraría lo que ya se pagó.`
            : `No se puede ${cambio ? 'cambiar' : 'quitar'} porque ya se usó: hay horas calculadas del ${fechaTexto(f.usado_el, DIA)}. ${cambio ? 'Cambiarlo' : 'Quitarlo'} alteraría lo que se paga.`,
        titulo: deLey ? `${deLey} ${cambio ? 'Cambiarlo en el' : 'Quitarlo del'} portal no quita la obligación de darlo.` : 'Este día no está entre los asuetos de ley.',
        // Al cambiarlo, esto le pasa al día y a las sucursales que lo pierden.
        intro: cambio ? 'Donde deje de ser asueto:' : null,
        consecuencias: deLey ? CONSECUENCIAS : [
            'Quien trabaje ese día ya no recibirá recargo de asueto.',
            'Si la empresa lo da por contrato, reglamento o costumbre, sigue obligada a darlo.',
        ],
    };
}

/** «26 de diciembre de 2026 · Salud 1, cada año»: cómo queda un feriado cambiado. */
export const resumenDelCambio = (datos, sucursales) => `${fechaTexto(datos.holiday_date, DIA)} · ${esAsuetoLocal(datos) ? sucursalesDelAsueto(datos, sucursales) : 'Todas las sucursales'}${datos.is_recurring ? ', cada año' : ', sólo ese año'}`;
