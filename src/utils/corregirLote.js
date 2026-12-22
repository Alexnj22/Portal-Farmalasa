// Qué se puede corregir en «Corregir lote o vencimiento», para el portal y la
// app (`CorregirLoteSala.jsx` y `apps/mobile/app/corregir-lote.js`).
//
// Dos modos:
//   · 'lote'  — producto con control de lote: se corrige el lote y su fecha.
//               Lo sin lote asignado se ofrece para ponerle uno.
//   · 'vence' — perecedero SIN control de lote (2026-11-27, NUT CLUB SUPER MIX):
//               no hay número, sólo la fecha. Se elige CUALQUIER fecha, también
//               lo sin vencimiento (2026-12-08, KISS CHOCOLATE en Bodega): el
//               servidor saca y vuelve a cargar con su fecha lo que la caja
//               descuenta antes (`_shared/erp-corregir-vence.ts`).
//   · null    — ni lote ni vencimiento: no hay nada que corregir.
import { esLoteGenerico } from './unidadesInventario';

/** 'MM/AAAA', como en el empaque (el vencimiento se guarda como día 1). */
export function venceComoEmpaque(d) {
    const m = /^(\d{4})-(\d{2})/.exec(String(d ?? ''));
    return m && m[1] !== '0000' ? `${m[2]}/${m[1]}` : null;
}

/** @param {{ regulado?: boolean, perecedero?: boolean }} [p] */
export function modoDeCorreccion({ regulado, perecedero } = {}) {
    if (regulado) return 'lote';
    if (perecedero) return 'vence';
    return null;
}

/**
 * Las filas que se ofrecen, cada una con `bloqueo` (texto) si no se puede
 * elegir. `lotes` es lo de `fetchLotesEnUnidades`. Hoy ninguna se bloquea:
 * desde el 2026-12-08 se elige cualquier fecha, también lo sin vencimiento.
 */
export function filasACorregir(lotes, modo) {
    const todas = lotes ?? [];
    if (modo === 'lote' || modo === 'vence') return todas.map(l => ({ ...l, bloqueo: null }));
    return todas.filter(l => !esLoteGenerico(l.lote)).map(l => ({ ...l, bloqueo: null }));
}
