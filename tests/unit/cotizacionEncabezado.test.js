import { describe, it, expect } from 'vitest';
import { buildPrintHTML } from '@nucleo/utils/cotizacionPapel';

const papel = (sucursal) => buildPrintHTML({ numero: 'COT-1', fecha: '2026-12-29' }, [], sucursal);

describe('el encabezado del papel de cotización', () => {
    it('una Salud lleva la marca y su sucursal', () => {
        const h = papel('Salud 3');
        expect(h).toContain('<div class="brand">FARMACIA LA SALUD</div>');
        expect(h).toContain('<div class="brand-sub">Salud 3</div>');
    });

    it('La Popular lleva su marca, una sola vez', () => {
        const h = papel('La Popular');
        expect(h).toContain('<div class="brand">FARMACIA LA POPULAR</div>');
        expect(h).not.toContain('<div class="brand-sub">');
    });

    it('sin marca propia lleva su nombre, una sola vez', () => {
        const h = papel('Ejemplo');
        expect(h).toContain('<div class="brand">FARMACIA EJEMPLO</div>');
        expect(h).not.toContain('<div class="brand-sub">');
        expect(h).not.toContain('LA SALUD');
    });
});
