import { expect, it } from 'vitest';
import { cambioDePaleta } from '../../apps/mobile/tema/cambioDePaleta';

const claro = { primary: '#495D92', surface: '#FAF8FF' };
const oscuro = { primary: '#B2C5FF', surface: '#121318' };

it('leer por primera vez la paleta que faltaba no es un cambio', () => {
    expect(cambioDePaleta({ light: claro }, { light: claro, dark: oscuro })).toBe(false);
    expect(cambioDePaleta({}, { light: claro, dark: oscuro })).toBe(false);
});

it('una paleta ya leída que sale distinta sí lo es', () => {
    expect(cambioDePaleta({ light: claro, dark: oscuro }, { light: claro, dark: oscuro })).toBe(false);
    expect(cambioDePaleta({ light: claro }, { light: { ...claro, primary: '#7A2E6E' }, dark: oscuro })).toBe(true);
    expect(cambioDePaleta({ light: claro, dark: oscuro }, { light: claro, dark: { ...oscuro, surface: '#000000' } })).toBe(true);
});
