import { describe, expect, it } from 'vitest';
import { GEO_MH } from '@nucleo/data/geoCodigosMH';
import { EL_SALVADOR_GEO } from '@nucleo/data/elSalvadorGeo';
import { GEO_MH as COPIA } from '../../supabase/functions/_shared/geoMH.ts';
import { duiValido, validarFiscales } from '../../supabase/functions/_shared/fiscal.ts';
import { duiValido as duiDeLaCaja } from '../../supabase/functions/_shared/erp-clientes.ts';
import { faltaDelNombre, nombreDeRegistro, resumenSinDuiVisto, SIN_DUI_VISTO, traeUbicacion, ubicacionDeCodigos } from '../../supabase/functions/_shared/registroCliente.ts';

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
    it('dice cuál parte del nombre falta', () => {
        expect(faltaDelNombre('Ana', ' ')).toBe('Escribe tus apellidos.');
        expect(faltaDelNombre(undefined, 'Ruiz')).toBe('Escribe tus nombres.');
        expect(faltaDelNombre('', null)).toBe('Escribe tus nombres y tus apellidos.');
        expect(faltaDelNombre('Ana', 'Ruiz')).toBeNull();
    });
    it('un DUI de un solo dígito repetido no sirve en la app', () => {
        for (let n = 0; n < 10; n++) expect(duiValido(String(n).repeat(9))).toBe(false);
        expect(duiValido('00000000-0')).toBe(false);
        expect(duiValido('00000001-8')).toBe(true);
        expect(duiValido('00000001-7')).toBe(false);
        expect(validarFiscales({ nombre: 'Ana Ruiz', nit: '000000000', nrc: '123456', giro: 'Comercio', direccion: 'Colonia Centro 1' }).ok).toBe(false);
        // La corrida de fichas borra el DUI que no pasa: a los de siempre no los toca.
        expect(duiDeLaCaja('00000000-0')).toBe(true);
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
