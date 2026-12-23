// Decidir varios días de una vez (2026-12-23), con teclado y sin poder decidir lo propio.
import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import DiasPorDecidir from '../../src/components/asistencia/DiasPorDecidir';
import { quienAutorizo, textoDeHorasDeMas } from '@nucleo/utils/textoDeHorasExtra';

afterEach(cleanup);
const dias = [{ id: 'a', employee_id: 'e1' }, { id: 'b', employee_id: 'e2' }, { id: 'c', employee_id: 'yo' }];
const pintar = (onDecidir) => render(<DiasPorDecidir texto="t" dias={dias} detalle={(d) => d.id} acciones={[{ id: 'PAGO', label: 'Pagar' }]}
    onDecidir={onDecidir} canEdit userId="yo" Persona={({ id }) => <b>{id}</b>} />);

describe('DiasPorDecidir', () => {
    it('elige todos menos el propio y los decide juntos', async () => {
        const f = vi.fn(async () => true);
        pintar(f);
        expect(screen.getByText('Es tuyo. Lo decide otra persona.')).toBeTruthy();
        fireEvent.click(screen.getByLabelText('Elegir todos'));
        fireEvent.click(screen.getByText('Pagar (2)'));
        await waitFor(() => expect(f).toHaveBeenCalledTimes(1));
        expect(f.mock.calls[0][0].map((d) => d.id)).toEqual(['a', 'b']);
        await waitFor(() => expect(screen.queryByText('Pagar (2)')).toBeNull());
    });
    it('si no se guardó, la selección se queda', async () => {
        pintar(async () => false);
        fireEvent.click(screen.getAllByLabelText('Elegir este día')[0]);
        fireEvent.click(screen.getByText('Pagar (1)'));
        await waitFor(() => expect(screen.getByText('Pagar (1)').closest('button').disabled).toBe(false));
    });
});

describe('de dónde salió la autorización', () => {
    it('la del horario se ve, y la de Talento Humano lleva nombre y motivo', () => {
        expect(quienAutorizo({ extra_autorizada_por: ['HORARIO'] })).toBe('Autorizadas por su horario publicado');
        expect(quienAutorizo({ extra_autorizada_por: ['CODIGO', 'TALENTO_HUMANO'], extra_autorizacion_th: { nombre: 'Ana Prueba', motivo: 'Inventario' } }))
            .toBe('Autorizadas con código de autorización y por Ana Prueba (Inventario)');
        expect(quienAutorizo({})).toBe('');
        expect(textoDeHorasDeMas({ work_date: '2027-01-05' }, 1.5, 0.5)).toMatch(/5 de enero · 1.5 h de más \(0.5 h de noche\)$/);
    });
});
