import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EntraEn from '../../src/views/purchases/EntraEn';

const sim = (precio) => ({ linea: { id_presentacion: '1', venta: '9.75' }, eleccion: { como: 'pregunta', motivo: `¿Son del precio de $${precio}?`, pregunta: { precio, unidades: 14 }, opciones: [] } });
describe('la pregunta de precio con el teclado', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    const teclear = (teclas, cada) => { for (const key of teclas) { fireEvent.keyDown(screen.getByRole('group'), { key }); act(() => { vi.advanceTimersByTime(cada); }); } act(() => { vi.advanceTimersByTime(500); }); };

    it('S, N y los botones contestan; Enter y un lector no', () => {
        const onElegir = vi.fn();
        const { rerender } = render(<EntraEn sim={sim(7.51)} puedeEditar onElegir={onElegir} />);
        teclear(['Enter'], 0); teclear([...'SN12N', 'Enter'], 10);
        expect(onElegir).not.toHaveBeenCalled();
        teclear(['s'], 0);
        expect(onElegir).toHaveBeenLastCalledWith({ precio: 7.51, queda: true });
        rerender(<EntraEn sim={sim(10)} puedeEditar onElegir={onElegir} />);
        teclear(['n'], 0);
        expect(onElegir).toHaveBeenLastCalledWith({ precio: 10, queda: false });
        fireEvent.click(screen.getByText('Sí, o algunas'));
        expect(onElegir).toHaveBeenCalledTimes(3);
    });
    it('sin permiso no contesta', () => {
        const onElegir = vi.fn();
        render(<EntraEn sim={sim(7.51)} puedeEditar={false} onElegir={onElegir} />);
        teclear(['s'], 0);
        expect(onElegir).not.toHaveBeenCalled();
    });
});
