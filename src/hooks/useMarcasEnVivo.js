import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useStaffStore } from '../store/staffStore';
import { mensajeAmigable } from '../utils/errorMessages';
import { diaSV, hoySV } from '../utils/fecha';
import { useRefrescoEnVivo } from './useRefrescoEnVivo';

const CADA = 30_000;
const COMPLETA_CADA = 5 * 60_000;
const ESPERA_MAXIMA = 5 * 60_000;
const VENCE = 10 * 60_000;
// En Android una lectura sin respuesta no se corta sola: pasado esto, es falla.
const PLAZO = 30_000;
const GRACIA = 5_000; // al volver a mirar, para no avisar lo que se está leyendo
const DIA = 24 * 60 * 60_000;
const DIAS = 2; // alcanza para el turno que cruza la noche

// UNA sola lectura para todo lo que esté abierto (Monitor, Auditoría de tiempos,
// Inicio): el estado vive acá y no en cada pantalla.
//   alDia      cuándo fue la última lectura buena
//   completaEn cuándo fue la última completa: para juzgar qué marca falta. Nunca
//              es más nueva que los datos, así no acusa por algo sin leer.
//   vencida    no se pudo leer y lo que hay ya no sirve para juzgar a nadie
const VACIO = { alDia: null, completaEn: null, fallas: 0, vencida: false };
let estado = VACIO;
let enCurso = null;
let ultimoIntento = 0;
let sesion = 0;
let relojDeEdad = null;
const oyentes = new Set();
const poner = (p) => { estado = { ...estado, ...p }; oyentes.forEach((f) => f()); };
const suscribir = (f) => { oyentes.add(f); return () => { oyentes.delete(f); }; };
const leerEstado = () => estado;

/** Como recién abierto. */
export const reiniciarMarcasEnVivo = () => { clearTimeout(relojDeEdad); estado = VACIO; enCurso = null; ultimoIntento = 0; };

const sesionActual = () => useStaffStore.getState().sesionDeMarcas || 0;
// Entró otra persona: nada de lo leído por la anterior cuenta.
function mirarSesion() {
    if (sesionActual() === sesion) return;
    sesion = sesionActual();
    reiniciarMarcasEnVivo();
}

const viejas = () => !estado.alDia || Date.now() - +estado.alDia >= VENCE || diaSV(estado.alDia) !== hoySV();
// Lo leído vence por edad, no sólo cuando una lectura falla.
function vigilarEdad() {
    clearTimeout(relojDeEdad);
    if (!estado.alDia || estado.vencida) return;
    relojDeEdad = setTimeout(() => { if (viejas()) poner({ vencida: true }); }, Math.max(GRACIA, +estado.alDia + VENCE - Date.now()));
}

function conPlazo(lectura) {
    let reloj;
    const plazo = new Promise((r) => { reloj = setTimeout(() => r(false), PLAZO); });
    return Promise.race([lectura, plazo]).finally(() => clearTimeout(reloj));
}

const cubre = (dias) => {
    const s = useStaffStore.getState();
    return s.attendanceLoaded && (s.attendanceDias || 0) >= dias;
};

async function leer(completa, dias) {
    const pedida = new Date();
    const mia = sesion;
    ultimoIntento = +pedida;
    vigilarEdad();
    const { loadAttendanceLastDays, leerMarcasNuevas } = useStaffStore.getState();
    // Si estuvo abierto días sin mirarse, la completa cubre también ese hueco.
    const hueco = estado.alDia ? Math.ceil((+pedida - +estado.alDia) / DIA) + 1 : 0;
    const ok = await conPlazo(completa ? loadAttendanceLastDays(Math.max(dias, hueco), { releer: true }) : leerMarcasNuevas(DIAS));
    if (mia !== sesionActual()) return false;
    if (ok === false) {
        // A Soporte, una vez por racha y sólo si el reintento tampoco pudo: la
        // lectura suelta que se recupera no es una falla.
        if (estado.fallas === 1) mensajeAmigable(new Error('No se pudieron leer las marcas de asistencia'));
        poner({ fallas: estado.fallas + 1, vencida: !cubre(1) || viejas() });
        vigilarEdad();
        return false;
    }
    clearTimeout(relojDeEdad);
    poner({ alDia: pedida, fallas: 0, vencida: false, ...(completa ? { completaEn: pedida } : null) });
    return true;
}

// Una a la vez: una lectura vieja que termina después no se cruza con otra.
function correr(completa, dias = DIAS) {
    const esta = { completa, dias, fin: null };
    esta.fin = leer(completa, dias).finally(() => { if (enCurso === esta) enCurso = null; });
    enCurso = esta;
    return esta.fin;
}

/** Relee ya. Con otra completa en curso que alcance, devuelve ésa. */
async function releer(dias = DIAS) {
    mirarSesion();
    while (enCurso) {
        if (enCurso.completa && enCurso.dias >= dias) return enCurso.fin;
        await enCurso.fin;
    }
    return correr(true, dias);
}

const tocaCompleta = () => !estado.completaEn || !cubre(1)
    || Date.now() - +estado.completaEn >= COMPLETA_CADA || diaSV(estado.completaEn) !== hoySV();
const espera = () => Math.min(CADA * 2 ** estado.fallas, ESPERA_MAXIMA);

function vuelta() {
    mirarSesion();
    if (enCurso || Date.now() - ultimoIntento < espera() - 1000) return; // ya la dio otra pantalla
    correr(tocaCompleta());
}

async function alEntrar(dias) {
    mirarSesion();
    while (enCurso) await enCurso.fin;
    if (!cubre(dias)) return correr(true, dias);
    if (estado.fallas || !estado.alDia || Date.now() - ultimoIntento >= CADA) return correr(tocaCompleta());
    return true;
}

/**
 * Las marcas de asistencia al día, para el portal y la app.
 *
 * Cada 30 s pide sólo las que entraron desde la última lectura; cada 5 minutos,
 * y al cambiar el día, relee las recientes, que es como se ve una marca
 * corregida o borrada. Con la pantalla oculta (o `activo: false`) no pide nada,
 * y si falla espera el doble cada vez, hasta 5 minutos.
 *
 * `dias`: cuánto necesita esta pantalla al entrar. `enVivo: false`: sólo eso.
 * `dia`: el de la última lectura buena; cambia cuando ya hay marcas del nuevo.
 * `refrescar(dias)`: relee ya.
 */
export function useMarcasEnVivo({ activo = true, dias = DIAS, enVivo = true } = {}) {
    const e = useSyncExternalStore(suscribir, leerEstado);
    const cargadas = useStaffStore((s) => s.attendanceLoaded);
    const deQuien = useStaffStore((s) => s.sesionDeMarcas);
    useEffect(() => { if (activo) alEntrar(dias); }, [activo, dias, deQuien]);
    useRefrescoEnVivo(vuelta, { ms: Math.min(CADA * 2 ** e.fallas, ESPERA_MAXIMA), activo: activo && enVivo });
    const refrescar = useCallback((d) => releer(typeof d === 'number' ? d : DIAS), []);
    const alDia = cargadas ? e.alDia : null;
    return { alDia, dia: alDia ? diaSV(alDia) : null, completaEn: cargadas ? e.completaEn : null, sinLeer: e.fallas > 0, vencida: e.vencida, refrescar };
}

export default useMarcasEnVivo;
