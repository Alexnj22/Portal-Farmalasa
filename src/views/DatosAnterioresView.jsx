import { useState } from 'react';
import { History, Link2, PackageX, PackagePlus } from 'lucide-react';
import { useBusqueda } from '@nucleo/hooks/useBusqueda';
import { usePestanaEnUrl } from '../plataforma/usePestanaEnUrl';
import GlassViewLayout from '../components/GlassViewLayout';
import ViewTabBar from '../components/common/ViewTabBar';
import TabPorAgregar from './datosanteriores/TabPorAgregar';
import TabProductos from './datosanteriores/TabProductos';

const TABS = [
    { key: 'confirmar', label: 'Por confirmar', icon: Link2 },
    { key: 'sin',       label: 'Sin producto',  icon: PackageX },
    { key: 'agregar',   label: 'Por agregar',   icon: PackagePlus },
];

/** Liga los productos del histórico con el catálogo. Quién lo ve lo decide la base. */
export default function DatosAnterioresView() {
    const [tab, setTab] = usePestanaEnUrl(TABS, 'confirmar');
    const [texto, setTexto, buscado] = useBusqueda();
    // Al ligar un producto cambian las listas: se vuelven a leer.
    const [version, setVersion] = useState(0);
    const props = { texto: buscado, version, onCambio: () => setVersion((n) => n + 1) };

    return (
        <GlassViewLayout icon={History} title="Datos anteriores"
            filtersContent={(
                <ViewTabBar tabs={TABS} activeTab={tab} onTabChange={setTab} showSearch
                    searchValue={texto} onSearchChange={setTexto} placeholder="Buscar producto, código o laboratorio…" />
            )}>
            {tab === 'agregar' ? <TabPorAgregar {...props} /> : <TabProductos key={tab} pestana={tab} {...props} />}
        </GlassViewLayout>
    );
}
