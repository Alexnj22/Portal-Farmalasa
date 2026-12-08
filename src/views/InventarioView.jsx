import React from 'react';
import { useBusqueda } from '@nucleo/hooks/useBusqueda';
import { useAuth } from '@nucleo/context/AuthContext';
import { Boxes, CalendarClock } from 'lucide-react';
import GlassViewLayout from '../components/GlassViewLayout';
import ViewTabBar      from '../components/common/ViewTabBar';
import { usePestanaEnUrl } from '@plataforma/usePestanaEnUrl';
import TabInventario   from './inventario/TabInventario';
import TabVencimientos from './inventario/TabVencimientos';

/**
 * Inventario — vista propia desde v2.521.0 (pedido del usuario).
 *
 * Era la segunda pestaña de Productos. La existencia por sucursal, sus lotes y
 * sus vencimientos no son una propiedad del catálogo: son el estado de la
 * bodega hoy, y quien los consulta no está mirando fichas de producto. Pasa al
 * grupo Inventario, junto a Gestión de Stock y el Conteo.
 *
 * Vencimientos (paso 7 del plan de lotes, 2026-12-08): qué lote mandar a
 * Bodega, devolver al proveedor o sacar del estante, según la política de
 * devolución de cada proveedor; y bloquear un lote.
 */
const PESTANAS = [
    { key: 'existencia',   label: 'Existencia',   icon: Boxes },
    { key: 'vencimientos', label: 'Vencimientos', icon: CalendarClock },
];

export default function InventarioView() {
    const [rawSearch, setRawSearch, debouncedSearch] = useBusqueda();
    const { hasPermission } = useAuth();
    const visibles = PESTANAS.filter((t) => t.key !== 'vencimientos' || hasPermission('inventario_tab_vencimientos', 'can_view'));
    const [pestana, setPestana] = usePestanaEnUrl(visibles, 'existencia');

    const filtersContent = (
        <ViewTabBar
            tabs={visibles.length > 1 ? visibles : []}
            activeTab={visibles.length > 1 ? pestana : ''}
            onTabChange={setPestana}
            searchValue={rawSearch}
            onSearchChange={setRawSearch}
            placeholder={pestana === 'vencimientos' ? 'Buscar producto o lote...' : 'Buscar en inventario...'}
            showSearch
        />
    );

    return (
        <GlassViewLayout icon={Boxes} title="Inventario" filtersContent={filtersContent}>
            {pestana === 'vencimientos'
                ? <TabVencimientos searchTerm={debouncedSearch} />
                : <TabInventario searchTerm={debouncedSearch} />}
        </GlassViewLayout>
    );
}
