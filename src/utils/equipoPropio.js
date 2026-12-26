import * as almacen from '@plataforma/almacen';

// El número de este equipo, para avisar cuando una cuenta de administración
// entra desde uno nuevo (2026-12-25). Se crea la primera vez y sobrevive al
// cierre de sesión: es del equipo, no de la persona. No da acceso a nada.
const CLAVE = 'sb_equipo';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function nuevo() {
    const c = globalThis.crypto;
    if (c?.randomUUID) return c.randomUUID();
    const b = new Uint8Array(16);
    if (c?.getRandomValues) c.getRandomValues(b);   // la app no trae `randomUUID`
    else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** El número guardado, o uno nuevo. Null si este equipo no puede guardarlo. */
export function equipoPropio() {
    try {
        const ya = almacen.leer(CLAVE);
        if (UUID.test(ya || '')) return ya;
        const n = nuevo();
        almacen.guardar(CLAVE, n);
        return almacen.leer(CLAVE) === n ? n : null;
    } catch { return null; }
}
