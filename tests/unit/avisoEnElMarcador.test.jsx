import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, cleanup } from '@testing-library/react';

// El marcador no se puede probar en vivo sin vincular un equipo: esta prueba
// cubre lo que cambió ahí —qué aviso sale al marcar y que se pinte con su
// formato, y que la foto no se pinte ahí sino que avise que se mira en la app—
// con la misma pieza que usa la pantalla.
vi.mock('@nucleo/hooks/useFotoFirmada', () => ({ useFotoFirmada: () => null }));

import FeedbackOverlay from '../../src/components/timeclock/FeedbackOverlay';
import { getApplicableAnnouncement } from '@nucleo/utils/timeClock.audit';

afterEach(cleanup);

const RUTA = '8b7ac4ff-c867-4e49-a4e2-2d3c196a34a7/ce8c0c06-6f64-40f8-bc89-e8d88bc9d3d8.jpg';
const empleado = { id: 'e1', name: 'Ana Pérez', branchId: 1, role: 'Dependiente' };
const aviso = (extra) => ({
    id: 'a', title: 'Aviso', message: 'texto plano', priority: 'NORMAL', fijo: true,
    createdBy: 'x', targetType: 'GLOBAL', readBy: [], date: '2026-12-18T10:00:00Z', ...extra,
});

describe('qué aviso sale en el marcador', () => {
    it('sólo fijos, publicados, de una persona; urgente primero', () => {
        const lista = [
            aviso({ id: 'no-fijo', fijo: false }),
            aviso({ id: 'sistema', createdBy: null }),
            aviso({ id: 'manana', scheduledFor: '2099-01-01T00:00:00Z' }),
            aviso({ id: 'viejo', date: '2026-12-01T00:00:00Z' }),
            aviso({ id: 'urgente', priority: 'URGENT', date: '2026-12-18T12:00:00Z' }),
        ];
        expect(getApplicableAnnouncement({ announcements: lista, employee: empleado })?.id).toBe('urgente');
        expect(getApplicableAnnouncement({ announcements: lista.slice(0, 4), employee: empleado })?.id).toBe('viejo');
        expect(getApplicableAnnouncement({ announcements: lista.slice(0, 3), employee: empleado })).toBeFalsy();
    });

    it('uno ya leído no vuelve a salir', () => {
        const leido = aviso({ readBy: [{ employeeId: 'e1' }] });
        expect(getApplicableAnnouncement({ announcements: [leido], employee: empleado })).toBeFalsy();
    });
});

describe('cómo se pinta en el marcador', () => {
    it('con negrita y color; la foto se mira en la app', () => {
        const announcement = aviso({
            contenido: [
                { tipo: 'parrafo', partes: [{ texto: 'Cierre ' }, { texto: 'hoy', negrita: true, tono: 'danger' }] },
                { tipo: 'imagen', ruta: RUTA },
            ],
        });
        const { container, getByText } = render(
            <FeedbackOverlay feedback={{ status: 'success', color: 'green', employee: empleado, message: 'ENTRADA', announcement }} />,
        );
        const hoy = getByText('hoy');
        expect(hoy.closest('strong, b, [class*="font-bold"], [class*="font-semibold"]')).not.toBeNull();
        expect(container.textContent).not.toContain('texto plano');
        expect(hoy.className).toContain('text-danger');
        expect(container.querySelector('img[alt="Foto del aviso"]')).toBeNull();
        expect(container.textContent).toContain('Tiene foto, mírala en la app.');
    });

    it('sin contenido, cae al mensaje de siempre', () => {
        const { container } = render(
            <FeedbackOverlay feedback={{ status: 'success', color: 'green', employee: empleado, message: 'ENTRADA', announcement: aviso() }} />,
        );
        expect(container.textContent).toContain('texto plano');
    });
});
