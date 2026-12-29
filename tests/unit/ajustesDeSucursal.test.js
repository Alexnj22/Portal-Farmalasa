import { describe, it, expect } from 'vitest';
import { accionDeSucursal, estadoDeSucursal, pendientesDeSucursal } from '@nucleo/hooks/useAjustesDeSucursal';

const BASE = { estado: 'activa', existencia_lista_at: '2026-01-01', faltan_datos: [], minmax_por_publicar: 0, diferencias: 0, bodega_aparte: 0 };

describe('los pedidos de una sucursal', () => {
    it('sin nada pendiente no dice nada, tampoco si falta un dato en la respuesta', () => {
        expect(pendientesDeSucursal(BASE)).toEqual([]);
        expect(pendientesDeSucursal({ estado: 'activa' })).toEqual([]);
        expect(estadoDeSucursal(BASE)).toEqual({ texto: 'Recibe pedidos', tono: 'success' });
    });
    it('cuenta en singular y en plural', () => {
        expect(pendientesDeSucursal({ ...BASE, diferencias: 1, minmax_por_publicar: 2, faltan_datos: ['teléfono', 'dirección'] })).toEqual([
            'Falta: teléfono, dirección.', '2 productos con Mín/Máx por publicar.', '1 producto no coincide con el conteo. Avisa a Soporte.']);
    });
    it('dice en qué va', () => {
        expect(estadoDeSucursal({ ...BASE, existencia_lista_at: null }).texto).toBe('Cargando existencia');
        expect(estadoDeSucursal({ ...BASE, estado: 'pendiente' }).texto).toBe('Pendiente');
        expect(estadoDeSucursal({ ...BASE, estado: 'apagada' }).texto).toBe('Apagada');
    });

    it('encender y reintentar no dicen lo mismo al terminar', () => {
        expect(accionDeSucursal({ estado: 'apagada' })).toEqual({ texto: 'Encender', listo: 'La sucursal quedó encendida.' });
        expect(accionDeSucursal({ estado: 'pendiente' })).toEqual({ texto: 'Reintentar', listo: 'La sucursal quedó preparada.' });
    });
});
