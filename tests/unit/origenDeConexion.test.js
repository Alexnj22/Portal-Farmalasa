import { describe, expect, it } from 'vitest';
import { conexionDe, huellaDeConexion } from '../../supabase/functions/_shared/origen.ts';

const h = (o) => new Headers(o);
describe('la conexión de quien pide', () => {
    it('sale sólo de lo que pone Cloudflare', () => {
        expect(conexionDe(h({ 'cf-connecting-ip': '190.1.2.3', 'x-forwarded-for': '9.9.9.9' }))).toBe('190.1.2.3');
        expect(conexionDe(h({ 'x-forwarded-for': '9.9.9.9', 'x-real-ip': '8.8.8.8' }))).toBeNull();
        for (const malo of ['', 'desconocida', '1.2.3', 'abc', '1:2:3']) expect(conexionDe(h({ 'cf-connecting-ip': malo }))).toBeNull();
    });
    it('en IPv6 dos direcciones de la misma red son la misma conexión', () => {
        const a = conexionDe(h({ 'cf-connecting-ip': '2800:0a10:1:2:aaaa::1' }));
        expect(a).toBe('2800:a10:1:2::/64');
        expect(conexionDe(h({ 'cf-connecting-ip': '2800:a10:1:2:1:2:3:4' }))).toBe(a);
        expect(conexionDe(h({ 'cf-connecting-ip': '2800:a10:1:3::1' }))).not.toBe(a);
        expect(conexionDe(h({ 'cf-connecting-ip': '::ffff:190.1.2.3' }))).toBe('190.1.2.3');
    });
    it('guarda una huella con llave, no la dirección', async () => {
        const c = h({ 'cf-connecting-ip': '190.1.2.3' });
        const x = await huellaDeConexion(c, 'k1');
        expect(x).toMatch(/^[0-9a-f]{32}$/);
        expect(await huellaDeConexion(c, 'k1')).toBe(x);
        expect(await huellaDeConexion(c, 'k2')).not.toBe(x);
        expect(await huellaDeConexion(h({}), 'k1')).toBeNull();
    });
});
