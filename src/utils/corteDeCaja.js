// Lo que necesita «Hacer corte» y qué acción ofrece la caja, para el portal
// (`MiCajaView`) y la app (`hacer-corte`, `efectivo`). Vivía dentro de la vista.
import { saldoDeBolsa } from './bolsasReparto';
import { formatMoney } from './formatNumber';

/**
 * Qué hace el corte con una bolsa de hoy, estado por estado. Su dinero salió de
 * esta caja, esté donde esté la bolsa; sólo la anulada volvió al cajón. Es la
 * regla de `caja_efectivo_piezas` en la base (`estado <> 'ANULADA'`).
 */
export const BOLSA_EN_EL_CORTE = Object.freeze({
    ABIERTA:   true,   // en la sucursal
    ENTREGADA: true,   // va en camino
    RECIBIDA:  true,   // administración la tiene y no la ha contado
    CONTADA:   true,   // administración ya la contó
    ANULADA:   false,  // nunca salió del cajón
});

/** Las bolsas de la sala que nacieron el día de caja abierto y cuentan para el
 *  corte, cada una una sola vez. */
export function bolsasDelDia(bolsas, dia) {
    const porId = new Map();
    (bolsas || []).forEach((b, i) => {
        if (b.fecha && dia && b.fecha === dia && BOLSA_EN_EL_CORTE[b.estado] !== false) porId.set(b.id ?? `sin-id-${i}`, b);
    });
    return [...porId.values()];
}

/**
 * Lo que ya está embolsado de hoy. El sistema de la caja acumula el día entero,
 * así que el corte de la tarde espera también lo que se embolsó en la mañana.
 * Es el SALDO (a una bolsa se le pudo sacar una remesa), y las entregadas
 * cuentan: entregar no es un vale. Ver el porqué completo en `MiCajaView`.
 */
export const embolsadoDelDia = (bolsasDeHoy) => (bolsasDeHoy || []).reduce((t, b) => t + saldoDeBolsa(b), 0);

/** La sala cuenta SÓLO el cajón; lo declarado suma lo ya embolsado. */
export const declaradoDelCorte = (efectivoEnCajon, embolsado) => (Number(efectivoEnCajon) || 0) + (Number(embolsado) || 0);

/** Los vales de salida que se anotan antes del corte, sólo los de esta sala. */
export const valesDeLaSala = (filas, sala) => (filas || []).filter((p) => String(p.branch_id) === String(sala));

/** Qué no se pudo leer, con su nombre. Vacío: ya se puede cortar. */
export const faltaLeerParaElCorte = ({ bolsas, vales, cortes }) => [
    bolsas ? null : 'las bolsas de hoy',
    vales ? null : 'las salidas sin anotar',
    cortes ? null : 'los cortes de hoy',
].filter(Boolean);

/** Si no se leyeron las preventas: no frena aquí, el servidor las relee antes de cortar. */
export const AVISO_PREVENTAS_SIN_LEER = 'No se pudo revisar si hay preventas sin finalizar. Se revisa otra vez al hacer el corte.';

/** Lo embolsado cambió mientras la pantalla estaba abierta: no se corta con lo viejo. */
export const avisoCambioDeBolsas = ({ antes, ahora }) =>
    `Lo embolsado hoy cambió de ${formatMoney(antes)} a ${formatMoney(ahora)}. No se hizo el corte. Revisa el total y confirma otra vez.`;

/** El aviso de lo que falta: el mismo texto en el portal y en la app. */
export const avisoSinLeerParaElCorte = (falta) =>
    `No se pudo leer: ${falta.join(', ').replace(/, ([^,]*)$/, ' y $1')}. Sin eso no se puede hacer el corte.`;

/**
 * Qué se puede hacer con la caja ahora, en el orden del portal:
 *   null            — sin permiso, sin sala, o no se pudo leer (no se ofrece NADA:
 *                      abrir una caja que ya está abierta la deja partida en dos)
 *   'cerrada-dia'   — ya salió el Z
 *   'abrir'         — cerrada
 *   'iniciar-turno' — abierta con el turno parado (`=== false`: sin observar,
 *                      el estado contesta `true`)
 *   'operar'        — corte, entrada, salida y cerrar el día
 */
export function accionDeLaCaja({ puedeOperar, sala, noSePudo, estado }) {
    if (!puedeOperar || !sala || noSePudo || !estado) return null;
    const diaCerrado = (estado.cortes || []).some((c) => c.tipo === 'Z');
    if (!estado.abierta) return diaCerrado ? 'cerrada-dia' : 'abrir';
    if (estado.turno_corriendo === false) return 'iniciar-turno';
    return 'operar';
}
