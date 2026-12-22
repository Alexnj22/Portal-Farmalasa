import { describe, it, expect } from 'vitest';
import { tarjetasDePromos } from '../../apps/clientes/lib/promosTienda.js';

const oferta = (id, extra = {}) => ({ id, titulo: `Oferta ${id}`, etiqueta: '2x1', imagen: `https://x/${id}.jpg`, imagen_clave: `${id}.jpg`, disponible: true, ...extra });
const banner = (id, extra = {}) => ({ id, titulo: `Banner ${id}`, titulo_visible: false, imagen: 'https://x/b.jpg', imagen_clave: 'b.jpg', oferta_id: null, enlace: null, ...extra });
const claves = (l) => l.map((x) => x.clave);

describe('las tarjetas de Promociones en la Tienda', () => {
    it('un solo banner no esconde las demás ofertas, y la suya no se repite', () => {
        const l = tarjetasDePromos([banner('b1', { oferta_id: 'iren' })], ['rinokem', 'iren', 'dolaco'].map((x) => oferta(x)));
        expect(claves(l)).toEqual(['banner-b1', 'oferta-rinokem', 'oferta-dolaco']);
        expect(l.filter((x) => x.destino === '/oferta/iren')).toHaveLength(1);
    });
    it('un banner sin oferta no quita ninguna y lleva a su enlace', () => {
        const l = tarjetasDePromos([banner('b1', { enlace: '/ofertas' })], [oferta('a'), oferta('b')]);
        expect(claves(l)).toEqual(['banner-b1', 'oferta-a', 'oferta-b']);
        expect(l[0].destino).toBe('/ofertas');
    });
    it('lo que el cliente no puede usar no sale', () => {
        expect(claves(tarjetasDePromos([], [oferta('a', { disponible: false }), oferta('b')]))).toEqual(['oferta-b']);
    });
    it('sin banners, o mientras no llegan, salen las ofertas; sin nada, vacío', () => {
        expect(claves(tarjetasDePromos(null, [oferta('a')]))).toEqual(['oferta-a']);
        expect(claves(tarjetasDePromos([banner('b')], undefined))).toEqual(['banner-b']);
        expect(tarjetasDePromos(null, null)).toEqual([]);
    });
    it('el título va encima sólo si la oferta no trae arte; el del banner, si lo pide', () => {
        const [b, a, c] = tarjetasDePromos([banner('b', { titulo_visible: true })], [oferta('a'), oferta('c', { imagen: null })]);
        expect([b.mostrarTitulo, a.mostrarTitulo, c.mostrarTitulo]).toEqual([true, false, true]);
    });
    it('un banner y una oferta con el mismo id no comparten clave', () => {
        expect(new Set(claves(tarjetasDePromos([banner('1')], [oferta('1')]))).size).toBe(2);
    });
});
