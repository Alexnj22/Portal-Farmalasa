import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, act, fireEvent } from '@testing-library/react';

// ═══════════════════════════════════════════════════════════════════════════
// «Traslado entre sucursales» (2026-12-19): un motivo cuyo tipo de la caja trae
// reglas que sólo aplica `operar-caja` — sólo en sus sucursales, $1 fijo por
// viaje, y los traslados que paga (opcional, varios). Por eso sale SIEMPRE de
// la caja, nunca de una bolsa («salida de efectivo de caja», usuario).
// ═══════════════════════════════════════════════════════════════════════════

const TIPOS = [
    { codigo: 'GASTO', etiqueta: 'Gasto o compra urgente', prefijo: 'GAS', signo: -1,
      etiqueta_entidad: null, pide_boleta: false, foto: 'OPCIONAL',
      pide_receptor: false, entidad_la_dice_el_papel: false, activo: true, caja_tipo: 'GASTO' },
    { codigo: 'TRASLADO_SUCURSALES', etiqueta: 'Traslado entre sucursales', prefijo: 'TRA', signo: -1,
      etiqueta_entidad: null, pide_boleta: false, foto: 'NO',
      pide_receptor: true, entidad_la_dice_el_papel: false, activo: true, caja_tipo: 'TRASLADO_SUCURSALES' },
];
const TIPOS_CAJA_COMPLETO = [
    { codigo: 'GASTO' },
    { codigo: 'TRASLADO_SUCURSALES', monto_fijo: 1, sucursales: [4, 25, 27], liga_traslados: true },
];
let TIPOS_CAJA = TIPOS_CAJA_COMPLETO;
const TRASLADOS = [
    { id: 'a1', origen_id: 4, origen: 'Salud 1', destino_id: 25, destino: 'Salud 2', unidades: 12, aprobado: '2026-12-19T15:00:00Z' },
    { id: 'b2', origen_id: 27, origen: 'Salud 3', destino_id: 4, destino: 'Salud 1', unidades: 1, aprobado: '2026-12-19T16:00:00Z' },
    { id: 'c3', origen_id: 25, origen: 'Salud 2', destino_id: 27, destino: 'Salud 3', unidades: 3, aprobado: '2026-12-19T17:00:00Z' },
];

const registrarSalida = vi.fn(async () => ({ data: { folio: 'X-1' }, error: null }));
vi.mock('@nucleo/data/bolsas', () => ({
    fetchTiposDeMovimiento: vi.fn(async () => TIPOS_CAJA),
    fetchConceptosDeOtroLado: vi.fn(async () => []),
    fetchTiposDeSalida: vi.fn(async () => TIPOS),
    fetchEntidadesDeSalida: vi.fn(async () => []),
    fetchTrasladosPorPagar: vi.fn(async () => ({ data: TRASLADOS, error: null })),
    registrarSalida: (...a) => registrarSalida(...a),
    subirComprobanteOEncolar: vi.fn(async () => ({ url: null, pendiente: false })),
    leerBoleta: vi.fn(),
    guardarLecturaDeBoleta: vi.fn(async () => {}),
    boletaYaRegistrada: vi.fn(async () => []),
    mandarALaCaja: vi.fn(),
    fetchSalidasSinConfirmar: vi.fn(async () => ({ ok: true, filas: [] })),
    fetchDestinoDeSalida: vi.fn(),
    identificarPorCarne: vi.fn(),
    identificarPorUsuario: vi.fn(),
}));
// Quien retira queda identificado con un toque: acá se prueba lo que viaja.
vi.mock('../../src/components/bolsas/IdentidadDeQuienRetira', () => ({
    default: ({ onIdentificada }) => (
        <button type="button" onClick={() => onIdentificada({ persona: { id: 77, name: 'Ana' }, vale: 'V1' })}>identificar</button>
    ),
}));
vi.mock('@nucleo/context/AuthContext', () => {
    const useAuth = () => ({ user: { id: 'u1' } });
    return { useAuth, useAuthSiHay: useAuth };
});
vi.mock('@nucleo/store/toastStore', () => ({ useToastStore: () => vi.fn() }));

const SalidaDeBolsa = (await import('../../src/components/bolsas/SalidaDeBolsa')).default;

// Una bolsa con plata de sobra: si el motivo dejara usarla, la usaría.
const BOLSAS = [{ id: 1, folio: 'BOL-1', branch_id: 4, estado: 'ABIERTA', fecha: '2026-12-18', hora: '18:00:00', monto_inicial: 500 }];
const SALDOS = new Map([[1, { bolsa_id: 1, saldo: 500 }]]);

const abrir = async ({ sala = 4, conCaja = true, efectivo = 50 } = {}) => {
    const onSalidaDeCaja = vi.fn(async () => ({ ok: true }));
    render(<SalidaDeBolsa abierto bolsas={BOLSAS} saldos={SALDOS} sala={sala} efectivoEnCaja={efectivo}
        onSalidaDeCaja={conCaja ? onSalidaDeCaja : null} onClose={() => {}} onHecho={() => {}} />);
    await act(async () => {});
    return onSalidaDeCaja;
};
const abrirMotivos = async () => {
    fireEvent.click(screen.getByLabelText('Motivo de la salida'));
    await act(async () => {});
};

beforeEach(() => { registrarSalida.mockClear(); TIPOS_CAJA = TIPOS_CAJA_COMPLETO; });

describe('SalidaDeBolsa — Traslado entre sucursales', () => {
    it('sólo se ofrece en sus sucursales', async () => {
        await abrir({ sala: 3 });
        await abrirMotivos();
        expect(screen.queryByText('Traslado entre sucursales')).toBeNull();
        expect(screen.getByText('Gasto o compra urgente')).toBeTruthy();
    });

    it('si su tipo de la caja no llegó, no se ofrece como un retiro común', async () => {
        TIPOS_CAJA = [{ codigo: 'GASTO' }];
        await abrir({ sala: 4 });
        await abrirMotivos();
        expect(screen.queryByText('Traslado entre sucursales')).toBeNull();
        expect(screen.getByText('Gasto o compra urgente')).toBeTruthy();
    });

    it('si el catálogo de la caja no se pudo leer, lo dice y deja reintentar', async () => {
        TIPOS_CAJA = [];
        await abrir({ sala: 4 });
        expect(screen.getByText('No se pudieron leer los motivos. Vuelve a intentarlo.')).toBeTruthy();
        TIPOS_CAJA = TIPOS_CAJA_COMPLETO;
        fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
        await act(async () => {});
        expect(screen.queryByText('No se pudieron leer los motivos. Vuelve a intentarlo.')).toBeNull();
        await abrirMotivos();
        expect(screen.getByText('Traslado entre sucursales')).toBeTruthy();
    });

    it('sin caja en la pantalla no se ofrece (no puede salir de una bolsa)', async () => {
        await abrir({ conCaja: false });
        await abrirMotivos();
        expect(screen.queryByText('Traslado entre sucursales')).toBeNull();
    });

    it('$1 fijo, lista sólo los traslados de esta sucursal y sale de la caja con los elegidos', async () => {
        const onSalidaDeCaja = await abrir({ sala: 4 });
        await abrirMotivos();
        fireEvent.click(screen.getByText('Traslado entre sucursales'));
        await act(async () => {});

        // El monto no se escribe.
        expect(screen.queryByLabelText(/^Cuánto$/i)).toBeNull();
        expect(screen.getByText('Cuánto (fijo)')).toBeTruthy();
        // Salen de Salud 1 (4) o llegan a ella; el de Salud 2 → Salud 3, no.
        expect(screen.getByText('Salud 1 → Salud 2')).toBeTruthy();
        expect(screen.getByText('Salud 3 → Salud 1')).toBeTruthy();
        expect(screen.queryByText('Salud 2 → Salud 3')).toBeNull();

        fireEvent.click(screen.getByText('Salud 1 → Salud 2'));
        fireEvent.click(screen.getByText('Salud 3 → Salud 1'));
        await act(async () => {});

        fireEvent.click(screen.getByRole('button', { name: /Continuar/i }));
        await act(async () => {});
        fireEvent.click(screen.getByText('identificar'));
        await act(async () => {});
        fireEvent.click(screen.getByRole('button', { name: /Registrar e imprimir/i }));
        await act(async () => {});

        expect(registrarSalida).not.toHaveBeenCalled();
        expect(onSalidaDeCaja).toHaveBeenCalledTimes(1);
        const arg = onSalidaDeCaja.mock.calls[0][0];
        expect(arg.tipo).toBe('TRASLADO_SUCURSALES');
        expect(arg.monto).toBe(1);
        expect(arg.recibidoPor).toBe(77);
        expect([...arg.traslados].sort()).toEqual(['a1', 'b2']);
    });

    it('si la caja no alcanza, no lo saca de una bolsa', async () => {
        const onSalidaDeCaja = await abrir({ sala: 4, efectivo: 0.5 });
        await abrirMotivos();
        fireEvent.click(screen.getByText('Traslado entre sucursales'));
        await act(async () => {});
        expect(screen.getAllByText('Sale de la caja, y en la caja no alcanza.').length).toBeGreaterThan(0);
        const seguir = screen.queryByRole('button', { name: /Continuar/i });
        if (seguir && !seguir.disabled) {
            fireEvent.click(seguir);
            await act(async () => {});
            fireEvent.click(screen.getByText('identificar'));
            await act(async () => {});
            fireEvent.click(screen.getByRole('button', { name: /Registrar e imprimir/i }));
            await act(async () => {});
        }
        expect(registrarSalida).not.toHaveBeenCalled();
        expect(onSalidaDeCaja).not.toHaveBeenCalled();
    });

    it('sin elegir traslados también sale, y no manda la lista', async () => {
        const onSalidaDeCaja = await abrir({ sala: 4 });
        await abrirMotivos();
        fireEvent.click(screen.getByText('Traslado entre sucursales'));
        await act(async () => {});
        fireEvent.click(screen.getByRole('button', { name: /Continuar/i }));
        await act(async () => {});
        fireEvent.click(screen.getByText('identificar'));
        await act(async () => {});
        fireEvent.click(screen.getByRole('button', { name: /Registrar e imprimir/i }));
        await act(async () => {});
        expect(onSalidaDeCaja).toHaveBeenCalledTimes(1);
        expect(onSalidaDeCaja.mock.calls[0][0].traslados).toBeUndefined();
    });
});
