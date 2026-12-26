import { expect, it } from 'vitest';
import { unaVezPorPantalla } from '../../apps/mobile/tema/unaVezPorPantalla';

it('una pantalla anidada, que copia las propiedades de la de afuera, cuenta aparte', () => {
    const esPrimeraVez = unaVezPorPantalla();
    const afuera = { setOptions: () => {} };
    expect(esPrimeraVez(afuera)).toBe(true);
    expect(esPrimeraVez(afuera)).toBe(false);
    const pestana = { ...afuera, setOptions: () => {} };
    expect(esPrimeraVez(pestana)).toBe(true);
    expect(esPrimeraVez(pestana)).toBe(false);
    expect(esPrimeraVez(undefined)).toBe(false);
});
