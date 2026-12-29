import { describe, expect, it } from 'vitest';
import { avisoDeEtapa, etapaDeSala, sinAlertasDeSala, cuentaADescartar, esPorAgregar, estadoAjuste, filaPasaFiltros, mensajeDePublicacion, motivoDeSaltoDelCalculo, nombreDeSala, nombreParaGuardar } from '@nucleo/utils/revisionDeSala';

const fila = (x) => ({ erp_product_id: 1, draft_status: 'none', effective_min: 2, effective_max: 4, alert_status: 'ok', abc_class: 'A', demand_variability: 'stable', ...x });

describe('revisionDeSala', () => {
    it('filtra borradores, cambios, ABC, XYZ y alerta', () => {
        expect(filaPasaFiltros(fila({ draft_status: 'pending' }), { soloBorradores: true })).toBe(true);
        expect(filaPasaFiltros(fila(), { soloBorradores: true })).toBe(false);
        expect(filaPasaFiltros(fila({ draft_status: 'pending', draft_min: 2, draft_max: 4 }), { soloCambios: true })).toBe(false);
        expect(filaPasaFiltros(fila({ draft_status: 'pending', draft_min: 3, draft_max: 4 }), { soloCambios: true })).toBe(true);
        expect(filaPasaFiltros(fila(), { abc: 'B' })).toBe(false);
        expect(filaPasaFiltros(fila({ draft_abc_class: 'B' }), { abc: 'B' })).toBe(true);
        expect(filaPasaFiltros(fila(), { xyz: 'X' })).toBe(true);
        expect(filaPasaFiltros(fila(), { alerta: 'below_min' })).toBe(false);
    });

    it('los ocultos sólo se ven en su vista, y el catálogo sin venta sólo con «sin datos» o búsqueda', () => {
        const ocultos = new Set([1]);
        expect(filaPasaFiltros(fila(), { ocultos })).toBe(false);
        expect(filaPasaFiltros(fila(), { ocultos, soloOcultos: true })).toBe(true);
        expect(filaPasaFiltros(fila({ is_catalog_only: true }), {})).toBe(false);
        expect(filaPasaFiltros(fila({ is_catalog_only: true }), { hayBusqueda: true })).toBe(true);
    });

    it('cuenta lo que se lleva descartar, borradores y datos escasos', () => {
        const rows = [fila({ _erp_sucursal_id: 1, draft_status: 'pending' }), fila({ _erp_sucursal_id: 1, draft_status: 'sparse_data' }), fila({ _erp_sucursal_id: 2, draft_status: 'pending' })];
        expect(cuentaADescartar(rows, 1)).toEqual({ borradores: 1, sinDatos: 1, total: 2 });
    });

    it('el motivo de un cálculo negado y el texto de publicar', () => {
        expect(motivoDeSaltoDelCalculo({ rows: 3 })).toBeNull();
        expect(motivoDeSaltoDelCalculo({ skipped: true, reason: 'module_locked', locked_by: 'Ana' })).toMatch(/mantenimiento por Ana/);
        expect(mensajeDePublicacion({ published: 1 }).texto).toBe('Se publicaron 1 borrador');
        expect(mensajeDePublicacion({ published: 5, omitidas_por_ajuste_manual: 2 })).toMatchObject({ aviso: true });
    });

    it('un ajuste a mano sin motivo es «a mano»; con motivo y borrador distinto, en conflicto', () => {
        expect(estadoAjuste(fila())).toBeNull();
        expect(estadoAjuste(fila({ _manual_at: '2026-10-01' }))).toBe('a_mano');
        expect(estadoAjuste(fila({ _manual_at: '2026-10-01', _manual_motivo: 'x', draft_status: 'pending', draft_min: 9, draft_max: 9 }))).toBe('en_conflicto');
    });

    it('«Por agregar» sólo deja los agregados que siguen en borrador', () => {
        const ids = new Set([1, 2]);
        const borrador = (id, x = {}) => fila({ erp_product_id: id, draft_status: 'pending', ...x });
        expect(esPorAgregar(borrador(1), ids)).toBe(true);
        expect(esPorAgregar(borrador(1, { draft_status: 'none' }), ids)).toBe(false);
        expect([1, 2, 3].filter((id) => filaPasaFiltros(borrador(id), { porAgregar: ids, ocultos: new Set([2]) }))).toEqual([1]);
        expect(filaPasaFiltros(borrador(3), { porAgregar: null })).toBe(true);
    });

    it('una sucursal de más usa su nombre y no se recalcula', () => {
        expect(nombreDeSala(99, [{ erp: 99, nombre: 'Muestra' }])).toBe('Muestra');
        expect(nombreDeSala(99)).toBeUndefined();
        expect(nombreDeSala(6, [{ erp: 6, nombre: 'Otra' }])).toBe('Bodega');
        expect(motivoDeSaltoDelCalculo({ skipped: true, reason: 'sin_ventas_propias' })).toMatch(/suficientes días de venta/);
    });

    it('la etapa de una sucursal de más decide el aviso', () => {
        const activa = { estado: 'activa' };
        expect(etapaDeSala({ ajuste: null })).toBe('espera');
        expect(etapaDeSala({ ajuste: { estado: 'esperando' } })).toBe('espera');
        expect(etapaDeSala({ ajuste: { estado: 'apagada' } })).toBe('apagada');
        expect(etapaDeSala({ ajuste: { estado: 'pendiente' } })).toBe('apagada');
        expect(etapaDeSala({ ajuste: activa, dias: 0 })).toBe('sinCalculo');
        expect(etapaDeSala({ ajuste: activa, dias: 29 })).toBe('sinCalculo');
        expect(etapaDeSala({ ajuste: activa, dias: 30 })).toBe('normal');
        expect(avisoDeEtapa({ etapa: 'espera' })).toMatch(/Falta aprobar su inventario inicial/);
        expect(avisoDeEtapa({ etapa: 'sinCalculo' })).toMatch(/30 días de venta/);
        for (const e of [null, { etapa: 'normal' }, { etapa: 'sinLeer' }]) expect(avisoDeEtapa(e)).toBeNull();
    });

    it('si no se pudo leer, no afirma nada', () => {
        expect(etapaDeSala({ leido: false })).toBe('sinLeer');
        expect(etapaDeSala({ ajuste: { estado: 'activa' }, dias: null })).toBe('sinLeer');
    });

    it('las alertas salen cuando ya hay existencia', () => {
        expect(sinAlertasDeSala(null)).toBe(false);
        expect(sinAlertasDeSala({ con_existencia: false })).toBe(true);
        expect(sinAlertasDeSala({ con_existencia: true })).toBe(false);
    });

    it('lo que se guarda lleva el nombre conocido o el número', () => {
        expect(nombreParaGuardar(2)).toBe('Salud 2');
        expect(nombreParaGuardar(99)).toBe('Sucursal 99');
    });
});
