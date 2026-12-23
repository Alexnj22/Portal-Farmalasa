import { describe, expect, it } from 'vitest';
import { GEO_MH } from '@nucleo/data/geoCodigosMH';
import { EL_SALVADOR_GEO } from '@nucleo/data/elSalvadorGeo';
import { GEO_MH as COPIA } from '../../supabase/functions/_shared/geoMH.ts';
import { nombreDeRegistro, resumenSinDuiVisto, SIN_DUI_VISTO, traeUbicacion, ubicacionDeCodigos } from '../../supabase/functions/_shared/registroCliente.ts';

describe('registro de la app de clientes', () => {
    it('la copia de los códigos es igual a la del portal', () => expect(COPIA).toEqual(GEO_MH));
    it('los tres códigos dan los nombres que guarda la ficha', () => {
        expect(ubicacionDeCodigos('06', '23', '08')).toEqual({ departamento: 'San Salvador', municipio: 'San Salvador Centro', distrito: 'Mejicanos' });
        expect(ubicacionDeCodigos('04', '23', '08')).toBeNull();
        expect(ubicacionDeCodigos('06', '23', 8)).toBeNull();
        for (const d of COPIA) for (const m of d.municipios) expect(EL_SALVADOR_GEO[d.nombre]).toContain(m.nombre);
    });
    it('nombres y apellidos, los dos y sólo letras', () => {
        expect(nombreDeRegistro('  María  José ', 'Núñez')).toBe('MARÍA JOSÉ NÚÑEZ');
        for (const [n, a] of [['Ana', ''], ['', 'Ruiz'], ['Ana1', 'Ruiz'], ['A', 'Ruiz']]) expect(nombreDeRegistro(n, a)).toBeNull();
    });
    it('una app anterior no trae ubicación', () => {
        expect(traeUbicacion({ nombre: 'Ana Ruiz' })).toBe(false);
        expect(traeUbicacion({ departamento: '06' })).toBe(true);
    });
    it('sin DUI visto se compra, y no se ven puntos, facturas ni chat', () => {
        for (const a of ['reservar', 'reservar_carrito', 'pagar_reserva', 'mis_reservas', 'cancelar_reserva', 'pedido_a_sucursal', 'prorrogar_reserva', 'pedir_prorroga', 'borrar_cuenta']) expect(SIN_DUI_VISTO.has(a)).toBe(true);
        for (const a of ['movimientos', 'prorrogar_encargo', 'encargar', 'cupon_codigo', 'premio_apartar', 'mis_facturas', 'mis_creditos', 'mis_datos_fiscales', 'chat_mensajes', 'wallet_pase', 'compras']) expect(SIN_DUI_VISTO.has(a)).toBe(false);
        const r = resumenSinDuiVisto({ ok: true, nombre: 'ANA', saldo: 500, codigo: 'ABC1234', creditos: { x: 1 }, reservas_abiertas: 1 });
        expect(r).toMatchObject({ nombre: 'ANA', saldo: 0, codigo: null, creditos: null, reservas_abiertas: 1, dui_por_confirmar: true });
        expect(resumenSinDuiVisto({ ok: false, motivo: 'x' })).toEqual({ ok: false, motivo: 'x' });
    });
});
