// Un encargo que vuelve a «listo» por una corrección no le avisa otra vez al cliente.
import { expect, it } from 'vitest';
import { encargoPorAvisar } from '../../supabase/functions/_shared/encargoPorAvisar.ts';

const AHORA = Date.parse('2026-12-26T18:00:00Z');
const hace = (h) => new Date(AHORA - h * 3600_000).toISOString();

it('avisa que llegó sólo cuando acaba de llegar', () => {
    expect(encargoPorAvisar({ estado: 'listo', listo_at: hace(1) }, AHORA)).toBe(true);
    expect(encargoPorAvisar({ estado: 'listo', listo_at: hace(72) }, AHORA)).toBe(false);
    expect(encargoPorAvisar({ estado: 'listo', listo_at: null }, AHORA)).toBe(false);
});

it('la respuesta de la sucursal se avisa como siempre', () => {
    for (const estado of ['confirmado', 'rechazado']) expect(encargoPorAvisar({ estado, listo_at: null }, AHORA)).toBe(true);
});
