import React, { Suspense, lazy, useState, useEffect, useCallback } from 'react';
import { useBusqueda } from '@nucleo/hooks/useBusqueda';
import { BarChart2 } from 'lucide-react';
import GlassViewLayout    from '../components/GlassViewLayout';
import ViewTabBar         from '../components/common/ViewTabBar';
import TabMinMax          from './productos/TabMinMax';
import TabQuiebres        from './productos/TabQuiebres';
import { SkeletonText }   from '../components/common/StateViews';
import { useHistoricos, useSalasExtraDeMinMax } from '@nucleo/hooks/useHistoricos';
import { useAuth }       from '@nucleo/context/AuthContext';
import { usePestanaEnUrl } from '../plataforma/usePestanaEnUrl';
import { fetchStockConfigFull, fetchErpSucursalIdForBranchLocked } from '@nucleo/data/stockParams';

// La usan pocos cargos: baja sólo al elegir un histórico.
const MinMaxHistorico = lazy(() => import('./productos/MinMaxHistorico'));

// La pestaña «Red» se retiró el 2026-08-09 a pedido del usuario: «no se me es de
// utilidad». Se fue entera —vista, permiso `minmax_tab_red` y el RPC
// `get_network_summary_json`, que no tenía otro consumidor— en vez de quedar
// escondida detrás de un permiso apagado. Una vista que nadie abre pero que
// sigue en el registro es deuda que parece función.
const ALL_MINMAX_TABS = [
    { key: 'sucursal', label: 'Sucursal' },
    // «Agotados» (2026-09-22): lo que la sala no tiene y sí vende. Vive acá y no
    // en Inventario porque Inventario muestra lo que HAY —un producto agotado no
    // tiene fila— y porque la decisión que destapa (¿el Min/Max de esto es el
    // correcto?) se toma en esta pantalla.
    { key: 'agotados', label: 'Agotados' },
];

const DEFAULT_CONFIG = {
    cycle_days:      45,
    reorder_x_days:  7,
    reorder_y_days:  10,
    reorder_z_days:  15,
    xyz_x_percentile: 5,
    xyz_y_percentile: 35,
    abc_a_pct:       70,
    abc_b_pct:       90,
    analysis_days:   180,
    approaching_pct: 25,
    buffer_x_days:   0,
    buffer_y_days:   0,
    buffer_z_days:   0,
};

export default function MinMaxView() {
    const { user, hasPermission, getScope } = useAuth();
    // La pestaña «Solicitudes» se quitó el 2026-08-10 (decisión del usuario:
    // «quita el de min y max, lo siento innecesario»). Los ajustes pendientes
    // viven ahora en el centro de solicitudes junto al resto de lo que pide la
    // sala, que es donde se los va a buscar. Se resuelven ahí con la MISMA RPC
    // y con este mismo permiso (`minmax.can_approve`): lo que se fue es la
    // segunda puerta, no la llave.
    //
    // Lo que la pestaña tenía y el centro no: aprobar en lote. Se descartó a
    // sabiendas — con dos puertas al mismo cuarto, la que se usa menos se queda
    // vieja, que es exactamente lo que le pasó al detalle de las solicitudes
    // (dos copias, una con 10 tipos y otra con 2).
    const TABS = ALL_MINMAX_TABS.filter(t => hasPermission(`minmax_tab_${t.key}`));

    const [activeTab,       setActiveTab]       = usePestanaEnUrl(TABS, 'sucursal');
    const [rawSearch, setRawSearch, debouncedSearch] = useBusqueda();
    const [config,          setConfig]          = useState(DEFAULT_CONFIG);
    const [configLoaded,    setConfigLoaded]    = useState(false);
    // La lectura que falló (2026-11-23): antes quedaba DEFAULT_CONFIG y el panel
    // de parámetros lo ofrecía para guardar, pisando la configuración real de
    // todo el catálogo con los valores por defecto.
    const [configFalla,     setConfigFalla]     = useState(false);
    const [lockedErpId,     setLockedErpId]     = useState(null);


    const [elegido, setElegido] = useState('');
    const { opciones, historica } = useHistoricos(elegido, getScope('minmax') === 'ALL');
    const extras = useSalasExtraDeMinMax(getScope('minmax') === 'ALL');

    const loadConfig = useCallback(async () => {
        const { data, error } = await fetchStockConfigFull();
        if (error) console.error('MinMaxView: fetch stock_config failed:', error.message);
        if (data) setConfig({ ...DEFAULT_CONFIG, ...data });
        setConfigFalla(!!error || !data);
        setConfigLoaded(true);
    }, []);

    useEffect(() => { loadConfig(); }, [loadConfig]); // eslint-disable-line react-hooks/set-state-in-effect -- carga inicial de datos

    useEffect(() => {
        if (getScope('minmax') === 'ALL' || !user?.branchId) return;
        fetchErpSucursalIdForBranchLocked(user.branchId)
            .then(({ data }) => { if (data?.erp_sucursal_id) setLockedErpId(data.erp_sucursal_id); });
    }, [user?.branchId, getScope]);

    const filtersContent = (
        <ViewTabBar
            tabs={TABS}
            activeTab={activeTab}
            onTabChange={v => { setActiveTab(v); setRawSearch(''); }}
            showSearch
            searchValue={rawSearch}
            onSearchChange={setRawSearch}
            placeholder={
            activeTab === 'agotados' ? 'Buscar producto agotado…'
                                     : 'Buscar producto en Mín/Máx…'
        }
        />
    );

    return (
        <GlassViewLayout icon={BarChart2} title="Mín/Máx" filtersContent={filtersContent}>
            {historica && activeTab === 'sucursal' && (
                <Suspense fallback={<SkeletonText lines={6} />}>
                    <MinMaxHistorico historico={historica} searchTerm={debouncedSearch} elegido={elegido} setElegido={setElegido} opciones={opciones} />
                </Suspense>
            )}
            {!historica && configLoaded && activeTab === 'sucursal' && (
                <TabMinMax
                    historicos={opciones}
                    extras={extras}
                    onHistorico={setElegido}
                    searchTerm={debouncedSearch}
                    config={configFalla ? null : config}
                    onRecargarConfig={loadConfig}
                    onConfigChange={setConfig}
                    lockedErpId={lockedErpId}
                />
            )}
            {activeTab === 'agotados' && (
                <TabQuiebres searchTerm={debouncedSearch} lockedErpId={lockedErpId} />
            )}
        </GlassViewLayout>
    );
}
