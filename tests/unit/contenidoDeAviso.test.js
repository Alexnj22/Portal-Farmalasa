import { describe, it, expect } from 'vitest';
import { bloquesDe, textoDe, partesDe, textoPlanoDe, problemaDe } from '@nucleo/utils/contenidoDeAviso';

describe('partesDe', () => {
    it('negrita, color y las dos', () => {
        expect(partesDe('Hola **todos**, {rojo:mañana} y {verde:**ya**}.')).toEqual([
            { texto: 'Hola ' }, { texto: 'todos', negrita: true }, { texto: ', ' },
            { texto: 'mañana', tono: 'danger' }, { texto: ' y ' }, { texto: 'ya', negrita: true, tono: 'success' }, { texto: '.' },
        ]);
    });
    it('un color que no existe queda como texto', () => {
        expect(partesDe('{morado:x}')).toEqual([{ texto: '{morado:x}' }]);
    });
});

describe('bloquesDe', () => {
    it('título, párrafos, lista y foto', () => {
        const b = bloquesDe('# Inventario\n\nEl **lunes** cerramos.\nTodo el día.\n\n- Caja\n- {amarillo:Bodega}\n\n[foto 1 | El mapa]', ['e1/a.jpg']);
        expect(b).toEqual([
            { tipo: 'titulo', partes: [{ texto: 'Inventario' }] },
            { tipo: 'parrafo', partes: [{ texto: 'El ' }, { texto: 'lunes', negrita: true }, { texto: ' cerramos.\nTodo el día.' }] },
            { tipo: 'lista', items: [[{ texto: 'Caja' }], [{ texto: 'Bodega', tono: 'warning' }]] },
            { tipo: 'imagen', ruta: 'e1/a.jpg', pie: 'El mapa' },
        ]);
    });
    it('una foto que no existe no se inventa', () => {
        expect(bloquesDe('[foto 3]', ['e1/a.jpg'])).toBe(null);
    });
    it('vacío es null', () => { expect(bloquesDe('  \n\n ')).toBe(null); });
});

describe('ida y vuelta', () => {
    it('textoDe deshace bloquesDe', () => {
        const texto = '# Título\n\nUn **dato** en {azul:azul}.\n\n- uno\n- dos\n\n[foto 1 | pie]';
        const { texto: t, fotos } = textoDe(bloquesDe(texto, ['x/y.png']));
        expect(t).toBe(texto);
        expect(fotos).toEqual(['x/y.png']);
    });
});

describe('texto plano y topes', () => {
    it('texto plano', () => {
        expect(textoPlanoDe(bloquesDe('Hola **ya**\n\n- a', []))).toBe('Hola ya\n\n• a');
    });
    it('topes', () => {
        expect(problemaDe(bloquesDe(Array.from({ length: 7 }, (_, i) => `[foto ${i + 1}]`).join('\n'), Array.from({ length: 7 }, (_, i) => `e/${i}.jpg`)))).toMatch(/6 fotos/);
        expect(problemaDe(bloquesDe('hola'))).toBe(null);
    });
});

describe('negrita alrededor de un color', () => {
    it('`**{verde:x}**` es negrita y verde, sin asteriscos sueltos', () => {
        expect(partesDe('Prueba **{verde:texto}**')).toEqual([
            { texto: 'Prueba ' },
            { texto: 'texto', negrita: true, tono: 'success' },
        ]);
    });
});
