import { CATEGORIAS_CLIENTE } from '@nucleo/utils/clienteValidacion';
import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useTextoRebotado } from '@nucleo/hooks/useBusqueda';
import {
    Contact, Users, IdCard, Building2, MapPin, AlertTriangle, ShieldCheck,
    FileWarning, Receipt, Store, Search, UserPlus, Repeat, UserMinus,
} from 'lucide-react';
import GlassViewLayout from '../components/GlassViewLayout';
import ViewTabBar from '../components/common/ViewTabBar';
import { usePestanaEnUrl } from '../plataforma/usePestanaEnUrl';
import TabPorRevisar from './clientes/TabPorRevisar';
import TabSeguimiento from './clientes/TabSeguimiento';
import FilterBar from '../components/common/FilterBar';
import CarrilCards from '../components/common/CarrilCards';
import StatCard from '../components/common/StatCard';
import Badge from '../components/common/Badge';
import Notice from '../components/common/Notice';
import AvisoParecidos from '../components/common/AvisoParecidos';
import LiquidSelect from '../components/common/LiquidSelect';
import TablePagination from '../components/common/TablePagination';
import { DataTable, DataRow, DataCell } from '../components/common/DataTable';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fetchCustomersPage, fetchCustomersStats, fetchNivelesDeClientes } from '@nucleo/data/customers';
import { fetchCuentasPorConfirmar } from '@nucleo/data/duiVisto';
import { marcaDeCuenta } from '@nucleo/utils/duiVisto';
import { RANGOS } from '@nucleo/data/mayoristas';
import { NIVELES } from '@nucleo/utils/chatClientes';
import { documentoAnonimizado } from '@nucleo/data/solicitudesDatos';
import { EL_SALVADOR_GEO, municipiosDe } from '@nucleo/data/elSalvadorGeo';
import { fechaNumerica } from '@nucleo/utils/fecha';
import IconoEnCaja from '../components/common/IconoEnCaja';

const CATEGORIAS = CATEGORIAS_CLIENTE;
const SIN_CATEGORIA = '__sin__';

// La ficha no es una casilla: lo que le falta depende de su categoría (a un
// Consumidor le falta el DUI, a un Contribuyente el NRC y el giro). El servidor
// resuelve cuál de los tres es — acá solo se pinta.
const FICHA = {
    completa: { variant: 'success', label: 'Completos' },
    parcial:  { variant: 'warning', label: 'Parciales' },
    vacia:    { variant: 'neutral', label: 'Sin datos' },
};

// El ancho de "Cliente" está acotado a propósito: bajo `table-layout: auto` un
// nombre largo estira su columna hasta su ancho natural y empuja el resto fuera
// del marco (le pasó a Proveedores, v2.27.4). Lo que realmente lo frena es el
// `max-w` + `truncate` de la celda, y este `w-` es la pista para el <th>.
//
// El escalonado de `hideBelow` sale de medir en un iPhone 13 (390px): con
// "Facturado" visible ahí, la columna "Ficha" quedaba cortada a la mitad de su
// badge — peor que no mostrarla. A 390 se ven las dos únicas que contestan algo
// en un teléfono: quién es y qué le falta.
const COLS = [
    { key: 'nombre',   label: 'Cliente',        align: 'left',  className: 'w-[200px] sm:w-[240px]', sortable: true },
    { key: 'fiscal',   label: 'Documento',      align: 'left',  hideBelow: 'md' },
    { key: 'ficha',    label: 'Datos',          align: 'left',  sortable: true },
    // `2xl`: a 1280 las seis columnas pedían 968px contra 886 y **Facturado se
    // salía 82px**. La ubicación es contexto; el monto es por lo que se entra.
    { key: 'ubicacion',label: 'Ubicación',      align: 'left',  hideBelow: '2xl' },
    { key: 'facturas', label: 'Facturas',       align: 'right', hideBelow: 'lg', sortable: true },
    { key: 'total',    label: 'Facturado',      align: 'right', hideBelow: 'sm', sortable: true },
    // `2xl` y no `xl`: a 1440 de viewport ya estamos EN xl, así que la columna
    // se prendía y la tabla se salía de su marco de ~1110px. Mismo tropiezo que
    // la columna "Contó" del conteo de inventario (ver HIDE_BELOW en DataTable).
    { key: 'ultima',   label: 'Última compra',  align: 'left',  hideBelow: '2xl', sortable: true },
];

const fmtDate = (d) => fechaNumerica(d, { vacio: '—' });

// ── Celdas ───────────────────────────────────────────────────────────────────

// El nivel de Puntos Salud (2026-11-15, pedido del usuario): «si es de
// mayoreo, su rango y su nivel; si no, sólo el nivel». Lo calcula la base con
// las mismas reglas que acumula el motor (`clientes_niveles`); empresas,
// mostrador y quien salió del programa no acumulan, así que no llevan nada.
function InsigniasDePuntos({ info, verMonto }) {
    if (!info || (info.programa !== 'socio' && info.programa !== 'mayorista')) return null;
    const nivel = NIVELES[info.nivel];
    // El monto sólo con `clientes_ver_montos`, como la columna Facturado.
    const compra = verMonto && info.compra_12m != null ? `Compró ${formatMoney(info.compra_12m)} en 12 meses` : null;
    // Renglón propio y con `flex-wrap`: la celda está acotada a 132px (ver
    // COLS) y «Mayoreo Diamante» + «Platino» no caben al lado del código.
    return (
        <div className="flex flex-wrap items-center gap-1 mt-0.5">
            {info.programa === 'mayorista' && (
                <Badge size="sm" variant="chart-9" title="Cliente Mayorista aprobado">
                    Mayoreo{info.rango && RANGOS[info.rango] ? ` ${RANGOS[info.rango].nombre}` : ''}
                </Badge>
            )}
            {nivel && (
                <Badge size="sm" variant={nivel.variant} title={compra ? `Nivel ${nivel.label} · ${compra}` : `Nivel ${nivel.label}`}>
                    {nivel.label}
                </Badge>
            )}
        </div>
    );
}

function ClienteCell({ row, puntos, verMonto, cuenta }) {
    const marca = marcaDeCuenta(cuenta);
    return (
        <div className="flex items-center gap-2 min-w-0">
            <IconoEnCaja tamano="sm" className="border border-divider">
                {row.mostrador
                    ? <Store size={14} className="text-content-3" strokeWidth={2} />
                    : <Contact size={14} className="text-content-3" strokeWidth={2} />}
            </IconoEnCaja>
            <div className="min-w-0 max-w-[132px] sm:max-w-[168px]">
                <p className="text-body-sm font-bold text-content-2 truncate" title={row.name}>{row.name}</p>
                <div className="flex items-center gap-1.5 min-w-0">
                    {row.mostrador && <Badge size="sm" variant="neutral">Mostrador</Badge>}
                    {row.erp_id && !row.mostrador && (
                        <span className="text-caption text-content-3 truncate">Código {row.erp_id}</span>
                    )}
                    {/* Dos formas de que el nombre no sirva, y el ojo no
                        distingue ninguna en una lista larga: la codificación
                        rota ("MUÃ±OZ" por "MUÑOZ", 15 fichas) y el nombre sin
                        una sola letra ("....", "1111111111111", 3 fichas —
                        cajero saltándose el campo). */}
                    {row.nombre_corrupto && <Badge size="sm" variant="danger">Nombre dañado</Badge>}
                    {/* `dup_con` solo viene cuando el filtro "Duplicado" está
                        puesto — calcularlo siempre cuesta 327ms sobre las
                        24,506. Va en el `title` y no en el cuerpo porque esta
                        columna está acotada a 132px a propósito (ver arriba).
                        El orden por nombre deja al par en la fila de al lado en
                        37 de los 43 grupos (comparten el primer token, porque lo
                        que se invirtió son los apellidos). Los otros 6 invierten
                        nombre y apellido enteros —"ALVARENGA ALVARENGA FRANCISCO
                        ANTONIO" contra "FRANCISCO ANTONIO ALVARENGA ALVARENGA"—
                        y caen en letras distintas: para ESOS el tooltip es la
                        única forma de saber con quién choca. */}
                    {row.dup_con && (
                        <Badge size="sm" variant="warning" title={`Choca con ${row.dup_con}`}>
                            Duplicado
                        </Badge>
                    )}
                </div>
                {marca && <Badge size="sm" variant={marca.variant} uppercase={false}>{marca.label}</Badge>}
                <InsigniasDePuntos info={puntos} verMonto={verMonto} />
            </div>
        </div>
    );
}

function DocumentoCell({ row }) {
    const doc = row.dui || row.nit || row.pasaporte;
    if (!doc) return <span className="text-content-3 text-label">—</span>;
    return (
        <div className="min-w-0">
            <p className="font-mono text-caption text-content-2 truncate">{doc}</p>
            {row.nrc && <p className="font-mono text-caption text-content-3 truncate">NRC {row.nrc}</p>}
            {row.dui_sospechoso && (
                <span className="text-caption text-danger-text font-bold">DUI inválido</span>
            )}
        </div>
    );
}

function UbicacionCell({ row }) {
    if (!row.departamento && !row.municipio) {
        return <span className="text-content-3 text-label">—</span>;
    }
    return (
        <div className="min-w-0 max-w-[160px]">
            <p className="text-caption text-content-2 truncate">{row.distrito || row.municipio}</p>
            <p className="text-caption text-content-3 truncate">{row.departamento}</p>
        </div>
    );
}

// ── Vista ────────────────────────────────────────────────────────────────────

// «Por revisar» son las fichas que la migración NO tocó y que necesitan una
// decisión de persona. Van en pestaña y no en un filtro de la lista porque la
// mayoría **no existe en `customers`**: son fichas que no se crearon para no
// duplicar un cliente que ya está, así que no hay fila que filtrar.
const TABS = [
    { key: 'lista',   label: 'Clientes',    icon: Contact     },
    { key: 'revisar', label: 'Por revisar', icon: FileWarning },
    // Las dos listas para llamar por sucursal (2026-12-09): lo que decide quién
    // ve qué sucursal está en la base (`clientes_seguimiento`).
    { key: 'recompras', label: 'Le toca recomprar', icon: Repeat },
    { key: 'dejaron', label: 'Dejaron de venir', icon: UserMinus },
];

export default function ClientesView({ openModal }) {
    const [tab, setTab] = usePestanaEnUrl(TABS, 'lista');
    // Montar al VISITAR, no al entrar. `hidden` esconde pero no desmonta: abrir
    // la lista traía además las ~150 fichas de «Por revisar»
    // (`get_clientes_por_revisar`), que son 108 kB — el payload más grande de la
    // vista, para una pestaña que no se está mirando. Se queda montada después.
    const [visitadas, setVisitadas] = useState(() => new Set([tab]));
    if (!visitadas.has(tab)) setVisitadas(new Set(visitadas).add(tab));
    const { hasPermission } = useAuth();
    // Canon 2026-08-03: la ficha fiscal se completa igual sin ver cuánto
    // factura cada cliente — el monto acá es una columna más.
    const canVerMontos = hasPermission('clientes_ver_montos');
    // Encabezado y celda con la MISMA condición — si no, "Facturado" queda
    // encima de "Última compra".
    const cols = useMemo(
        () => (canVerMontos ? COLS : COLS.filter(c => c.key !== 'total')),
        [canVerMontos]);
    const canEdit = hasPermission('clientes', 'can_edit');
    // Los clientes nacen en el portal (2026-11-15); lo tiene todo cargo que ve Clientes.
    const canCrear = hasPermission('clientes_crear');

    const [search, setSearch] = useState('');
    const [categoria, setCategoria] = useState('');
    const [departamento, setDepartamento] = useState('');
    const [municipio, setMunicipio] = useState('');
    const [ficha, setFicha] = useState('');
    const [erp, setErp] = useState('');
    // Cuatro modos, no un sí/no. Era un booleano que mandaba siempre 'dui', así
    // que los otros dos modos que el RPC ya soportaba no tenían forma de
    // pedirse: la tarjeta "A revisar" contaba 17 y el chip mostraba 2.
    const [revisar, setRevisar] = useState('');
    const [sinMostrador, setSinMostrador] = useState(false);
    // "Con actividad" no es una ranura del filtro: lo enciende la tarjeta
    // "Por completar", que es el modo en que este módulo se usa de verdad.
    const [soloPorCompletar, setSoloPorCompletar] = useState(false);

    const [sortCol, setSortCol] = useState('nombre');
    const [sortDir, setSortDir] = useState('asc');
    const [page, setPage] = useState(1);
    const [pageSize, setPageSize] = useState(25);

    const [rows, setRows] = useState([]);
    // `{ [id]: { programa, rango, nivel, … } }` de la página a la vista. Llega
    // después de la lista: si falla, la lista se ve igual, sin las insignias.
    const [niveles, setNiveles] = useState({});
    const [cuentas, setCuentas] = useState({});
    const [total, setTotal] = useState(0);
    const [sonParecidos, setSonParecidos] = useState(false);
    const [stats, setStats] = useState(null);
    const [statsNoCargo, setStatsNoCargo] = useState(false);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');

    // El buscador escribe por tecla y cada consulta cruza 24,502 fichas: sin
    // rebote se dispara una por letra y la última en volver no es la última que
    // se pidió — la lista termina mostrando el resultado de un query anterior.
    const searchAplicado = useTextoRebotado(search);

    // Descarta la respuesta de un pedido que ya quedó viejo (el usuario cambió
    // de filtro mientras viajaba). Sin esto, dos cargas que se cruzan dejan en
    // pantalla la que tardó más, no la que se pidió última.
    const pedidoRef = useRef(0);
    // Buscar un documento que no aparece puede ser de alguien que pidió
    // anonimizar sus datos (2026-10-26): su ficha ya no tiene el documento, así
    // que la búsqueda no la encuentra. Se pregunta a la huella para decirlo, en
    // vez de dejar que se le abra una ficha nueva en la caja.
    const [docAnonimizado, setDocAnonimizado] = useState(false);

    const cargar = useCallback(async () => {
        const mio = ++pedidoRef.current;
        setLoading(true);
        setError('');
        try {
            const { total: n, rows: r, aproximado } = await fetchCustomersPage({
                search: searchAplicado,
                categoria, departamento, municipio, ficha, erp,
                actividad: soloPorCompletar ? 'con' : null,
                revisar: revisar || null,
                mostrador: sinMostrador || soloPorCompletar ? 'sin' : null,
                sort: sortCol, dir: sortDir, page, pageSize,
            });
            if (mio !== pedidoRef.current) return;
            setRows(r);
            setTotal(n);
            setNiveles({});
            fetchNivelesDeClientes(r.map((x) => x.id))
                .then((m) => { if (mio === pedidoRef.current) setNiveles(m); })
                .catch((e) => console.error('ClientesView.jsx: niveles', e));
            setCuentas({});
            fetchCuentasPorConfirmar(r.map((x) => x.id))
                .then((m) => { if (mio === pedidoRef.current) setCuentas(m); })
                .catch((e) => console.error('ClientesView.jsx: DUI por confirmar', e));
            setSonParecidos(aproximado);
            setDocAnonimizado(false);
            if (n === 0 && String(searchAplicado ?? '').replace(/[^0-9]/g, '').length >= 8) {
                documentoAnonimizado(searchAplicado)
                    .then((d) => { if (mio === pedidoRef.current) setDocAnonimizado(!!d?.anonimizado); })
                    .catch(() => { /* sin la consulta, queda el vacío de siempre */ });
            }
        } catch (e) {
            if (mio !== pedidoRef.current) return;
            console.error('ClientesView.jsx: ', e);
            setError('No se pudieron cargar los clientes. Revisa la conexión e intenta de nuevo.');
            setRows([]);
            setTotal(0);
        } finally {
            if (mio === pedidoRef.current) setLoading(false);
        }
    }, [searchAplicado, categoria, departamento, municipio, ficha, erp,
        revisar, sinMostrador, soloPorCompletar, sortCol, sortDir, page, pageSize]);

    useEffect(() => { cargar(); }, [cargar]);

    const cargarStats = useCallback(() => {
        fetchCustomersStats()
            .then((s) => { setStats(s); setStatsNoCargo(false); })
            .catch(e => { console.error('ClientesView.jsx: stats', e); setStatsNoCargo(true); });
    }, []);
    useEffect(() => { cargarStats(); }, [cargarStats]);

    // Cualquier cambio de filtro vuelve a la página 1: quedarse en la 40 de un
    // filtro que ahora tiene 3 páginas muestra una lista vacía que parece un error.
    useEffect(() => { setPage(1); },
        [searchAplicado, categoria, departamento, municipio, ficha, erp, revisar, sinMostrador, soloPorCompletar]);

    // El municipio cuelga del departamento: si cambia el padre, el hijo que
    // quedó ya no pertenece a ningún sitio.
    const onDepartamentoChange = useCallback((val) => {
        setDepartamento(val || '');
        setMunicipio('');
    }, []);

    const handleSort = useCallback((col) => {
        setSortCol(prev => {
            if (prev === col) { setSortDir(d => (d === 'asc' ? 'desc' : 'asc')); return prev; }
            // Plata y fechas se miran de mayor a menor; los nombres, de la A a la Z.
            setSortDir(col === 'nombre' || col === 'ficha' ? 'asc' : 'desc');
            return col;
        });
        setPage(1);
    }, []);

    const abrirFicha = useCallback((row) => {
        openModal?.('editCliente', {
            id: row.id,
            nombre: row.name,
            canEdit: canEdit && !row.mostrador,
            onSaved: () => { cargar(); cargarStats(); },
        });
        useStaff.getState().appendAuditLog('CLIENTES_VER_FICHA', String(row.id), { nombre: row.name });
    }, [openModal, canEdit, cargar, cargarStats]);

    const nuevoCliente = useCallback(() => {
        openModal?.('editCliente', {
            nombre: 'Nuevo cliente',
            canEdit,
            onSaved: () => { cargar(); cargarStats(); },
        });
    }, [openModal, canEdit, cargar, cargarStats]);

    const limpiar = useCallback(() => {
        setCategoria(''); setDepartamento(''); setMunicipio('');
        setFicha(''); setErp(''); setRevisar(''); setSinMostrador(false);
        setSoloPorCompletar(false);
    }, []);

    const activeCount = [categoria, departamento, municipio, ficha, erp, revisar, sinMostrador]
        .filter(Boolean).length;

    const totalPages = Math.max(1, Math.ceil(total / pageSize));

    // El buscador solo existe en la lista: «Por revisar» son ~150 filas que
    // entran de una, y un buscador que no filtra nada es peor que no tenerlo.
    const filtersContent = (
        <ViewTabBar
            tabs={TABS}
            activeTab={tab}
            onTabChange={setTab}
            searchValue={search}
            onSearchChange={setSearch}
            placeholder="Buscar por nombre, DUI, NIT, NRC, teléfono…"
            showSearch={tab === 'lista'}
        />
    );

    const barraFiltros = (
        <FilterBar onClear={limpiar} activeCount={activeCount}
            acciones={canCrear ? [{
                key: 'nuevo', icon: UserPlus, label: 'Nuevo cliente',
                onClick: nuevoCliente, variant: 'primary',
            }] : undefined}>
            <FilterBar.Section active={!!departamento} onClear={() => onDepartamentoChange('')} label="departamento">
                <div style={{ width: '170px' }}>
                    <LiquidSelect value={departamento} onChange={onDepartamentoChange}
                        options={Object.keys(EL_SALVADOR_GEO).map(d => ({ value: d, label: d }))}
                        placeholder="Departamento" icon={MapPin} compact bare />
                </div>
            </FilterBar.Section>

            {/* Aparece solo con departamento elegido: un select de 44 municipios
                sin su departamento es una lista que nadie puede recorrer. */}
            {departamento && (
                <FilterBar.Section active={!!municipio} onClear={() => setMunicipio('')} label="municipio">
                    <div style={{ width: '175px' }}>
                        <LiquidSelect value={municipio} onChange={val => setMunicipio(val || '')}
                            options={municipiosDe(departamento).map(m => ({ value: m, label: m }))}
                            placeholder="Municipio" icon={Building2} compact bare />
                    </div>
                </FilterBar.Section>
            )}

            <FilterBar.Section active={!!categoria} onClear={() => setCategoria('')} label="categoría">
                <div style={{ width: '185px' }}>
                    <LiquidSelect value={categoria} onChange={val => setCategoria(val || '')}
                        options={[
                            { value: SIN_CATEGORIA, label: '(sin categoría)' },
                            ...CATEGORIAS.map(c => ({ value: c, label: c })),
                        ]}
                        placeholder="Categoría" icon={ShieldCheck} compact bare />
                </div>
            </FilterBar.Section>

            {/* `umbral={0}` fuerza el select en vez del segmentado. Con tres
                opciones el segmentado es lo natural, pero acá medía ~250px y
                empujaba el carril de tarjetas de 3 visibles a 2 en 1440px —
                el mismo caso que §17.0 documenta en MIN·MAX y en Facturación.
                Es una ranura que decide qué recorte mirar, no cinco métricas. */}
            <FilterBar.Section active={!!ficha} onClear={() => setFicha('')} label="datos">
                <FilterBar.Opciones
                    options={[
                        { value: 'completa', label: 'Completos' },
                        { value: 'parcial',  label: 'Parciales' },
                        { value: 'vacia',    label: 'Sin datos' },
                    ]}
                    value={ficha}
                    /* La tarjeta "Por completar" enciende `ficha = 'vacia'` +
                       actividad. Si desde acá se elige otra cosa, la tarjeta
                       dejaría de describir lo que la lista muestra y seguiría
                       pintada como activa: se apaga junto con el filtro. */
                    onChange={val => {
                        setFicha(val || '');
                        if (val !== 'vacia') setSoloPorCompletar(false);
                    }}
                    label="Datos"
                    icon={IdCard}
                    umbral={0}
                    ancho="150px"
                    /* Se nombra a sí misma en vez del "Todos" del default: al
                       sumarse la ranura "Revisar" quedaban DOS que decían
                       "Todos" pegadas, distinguibles solo por el ícono. */
                    placeholder="Datos"
                />
            </FilterBar.Section>

            {/* "A revisar" es una de CUATRO, no un sí/no, así que es ranura y no
                chip. Con 4 opciones `FilterBar.Opciones` cae solo en LiquidSelect
                (el umbral del canónico es 3, y subirlo acá sería justo el caso
                que el doc desaconseja).
                Las etiquetas van CORTAS y el ancho en 150px —no los 170 del
                default— por una medición: con "DUI inválido / Teléfono inválido /
                Nombre dañado / Posible duplicado" la ranura pedía 185px y la
                píldora mandaba TRES controles al desborde "Más filtros", entre
                ellos esta misma ranura. El rótulo "Revisar" ya da el contexto,
                así que repetirlo en cada opción costaba la visibilidad del
                control entero. */}
            <FilterBar.Section active={!!revisar} onClear={() => setRevisar('')} label="revisar">
                <FilterBar.Opciones
                    options={[
                        { value: 'dui',       label: 'DUI'       },
                        { value: 'telefono',  label: 'Teléfono'  },
                        { value: 'nombre',    label: 'Nombre'    },
                        { value: 'duplicado', label: 'Duplicado' },
                    ]}
                    value={revisar}
                    onChange={val => setRevisar(val || '')}
                    label="Revisar"
                    icon={FileWarning}
                    ancho="150px"
                    placeholder="Revisar"
                />
            </FilterBar.Section>

            {/* Los dos que quedan van como chip y no como ranura: son estados de
                sí/no, y una ranura de ~155px por cada uno dejaba el carril de
                tarjetas en CERO visibles a 1440px (medido). El chip además
                colapsa solo al control de desborde cuando falta ancho — la
                ranura no.
                "Portado del ERP" solo tiene sentido en un sentido: al revés son
                24,323 de 24,502 fichas, o sea la lista entera. */}
            <FilterBar.Chip active={erp === 'con'} onToggle={() => setErp(v => (v === 'con' ? '' : 'con'))} tone="brand">
                Con código
            </FilterBar.Chip>
            <FilterBar.Chip active={sinMostrador} onToggle={() => setSinMostrador(v => !v)} tone="brand">
                Sin mostrador
            </FilterBar.Chip>
        </FilterBar>
    );

    return (
        <GlassViewLayout
            icon={Contact}
            title="Clientes"
            filtersContent={filtersContent}
            transparentBody
        >
            {visitadas.has('revisar') && (
                <div className={tab === 'revisar' ? '' : 'hidden'}>
                    <TabPorRevisar openModal={openModal} />
                </div>
            )}

            {visitadas.has('recompras') && (
                <div className={tab === 'recompras' ? '' : 'hidden'}>
                    <TabSeguimiento lista="recompras" openModal={openModal} />
                </div>
            )}
            {visitadas.has('dejaron') && (
                <div className={tab === 'dejaron' ? '' : 'hidden'}>
                    <TabSeguimiento lista="perdidos" openModal={openModal} />
                </div>
            )}
            <div className={tab === 'lista' ? 'p-5 md:p-6 space-y-5' : 'hidden'}>
                {/* El carril y la píldora van en FILAS SEPARADAS, y no
                    compartiendo una como en Libros IVA.
                    Medido a 1440px: el área de contenido son ~1110px, la píldora
                    de esta vista mide 975 (tres ranuras y tres chips) y cinco
                    tarjetas necesitan 772 como mínimo. Juntas no entran, y el
                    que cedía era el carril: quedaba en CERO tarjetas visibles,
                    que es justo el "una sola cortada parece un error de
                    maquetación" que §17.0 quiere evitar. En dos filas entran las
                    dos enteras.
                    La píldora queda pegada a la tabla, que es lo que filtra. */}

                {/* CINCO tarjetas fijas (§17.0): el cupo es de la vista, no del
                    dato. "Por completar" es la única que además filtra — es la
                    cola de trabajo del módulo, no una métrica más. */}
                <div className="flex flex-col gap-3">
                    <CarrilCards fallo={statsNoCargo && !stats} ariaLabel="Resumen del catálogo de clientes">
                        <StatCard icon={Users} label="Clientes"
                            value={stats ? stats.total.toLocaleString('es-SV') : '—'}
                            sub="En el catálogo" loading={!stats && !statsNoCargo} />
                        <StatCard icon={IdCard} label="Completos"
                            value={stats ? stats.completas.toLocaleString('es-SV') : '—'}
                            iconBg="bg-success/10" iconCls="text-success"
                            sub="Según su categoría" loading={!stats && !statsNoCargo} />
                        <StatCard icon={Receipt} label="Por completar"
                            value={stats ? stats.por_completar.toLocaleString('es-SV') : '—'}
                            iconBg="bg-warning/10" iconCls="text-warning"
                            valueCls="text-warning-text"
                            sub="Compran y no tienen datos"
                            loading={!stats && !statsNoCargo}
                            active={soloPorCompletar}
                            tono="warning"
                            onClick={() => {
                                setSoloPorCompletar(v => {
                                    const siguiente = !v;
                                    setFicha(siguiente ? 'vacia' : '');
                                    return siguiente;
                                });
                            }} />
                        <StatCard icon={ShieldCheck} label="Contribuyentes"
                            value={stats ? stats.contribuyentes.toLocaleString('es-SV') : '—'}
                            sub="Se declaran al MH" loading={!stats && !statsNoCargo} />
                        <StatCard icon={FileWarning} label="A revisar"
                            value={stats ? stats.a_revisar.toLocaleString('es-SV') : '—'}
                            iconBg="bg-danger/10" iconCls="text-danger"
                            valueCls={stats?.a_revisar ? 'text-danger-text' : undefined}
                            sub="DUI, teléfono o nombre" loading={!stats && !statsNoCargo} />
                    </CarrilCards>
                    <div className="flex justify-end min-w-0">{barraFiltros}</div>
                </div>


                {error && <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>}
                {!error && sonParecidos && rows.length > 0 && <AvisoParecidos texto={searchAplicado} />}

                <DataTable error={error}
                    columns={cols}
                    /* El toque de la fila acá SÍ va a un destino: `abrirFicha`
                       abre el expediente completo del cliente, que es más de lo
                       que puede mostrar la hoja genérica. Por eso se declara —
                       el default del canónico es abrir la hoja, porque en la
                       mitad de las vistas el `onClick` sólo expande una fila
                       hermana que en el teléfono no existe. */
                    movil={{ usarAccionDeFila: true }}
                    sortKey={sortCol}
                    sortDir={sortDir}
                    onSort={handleSort}
                    loading={loading}
                    /* El default del canónico son 600px, pensado para tablas que
                       bajo ese ancho aplastan sus columnas. Acá a 390px quedan
                       DOS columnas visibles, así que esos 600 eran 268px de
                       vacío al que se podía scrollear (el marco a 390px mide 332). En escritorio
                       no cambia nada: manda el `w-full` de la tabla. */
                    minWidth="320px"
                    /* Buscar sin resultados NO es un vacío (§34.2): uno se
                       arregla borrando el filtro y el otro no tiene arreglo.
                       Confundirlos manda a alguien a buscar el botón de crear
                       un cliente que quizá ya existe con otro dato. */
                    empty={searchAplicado || activeCount
                        ? {
                            icon: Search,
                            message: 'Sin resultados',
                            subtext: docAnonimizado
                                ? 'Esta persona pidió anonimizar sus datos. Si vuelve, se reactivan con su documento en Solicitudes sobre datos → Anonimizados.'
                                : searchAplicado
                                ? `Ningún cliente coincide con "${searchAplicado}".`
                                : 'Ningún cliente coincide con los filtros aplicados.',
                        }
                        : { icon: Contact, message: 'Sin clientes' }}
                >
                    {rows.map((row, i) => {
                        const f = FICHA[row.ficha] || FICHA.vacia;
                        return (
                            <DataRow key={row.id} index={i} onClick={() => abrirFicha(row)}>
                                <DataCell><ClienteCell row={row} puntos={niveles[row.id]} verMonto={canVerMontos} cuenta={cuentas[row.id]} /></DataCell>
                                <DataCell hideBelow="md"><DocumentoCell row={row} /></DataCell>
                                <DataCell>
                                    <div className="flex flex-col items-start gap-1">
                                        <Badge size="sm" variant={f.variant}>{f.label}</Badge>
                                        {row.categoria && (
                                            <span className="text-caption text-content-3 truncate max-w-[130px]"
                                                title={row.categoria}>{row.categoria}</span>
                                        )}
                                    </div>
                                </DataCell>
                                <DataCell hideBelow="2xl"><UbicacionCell row={row} /></DataCell>
                                <DataCell align="right" hideBelow="lg">
                                    <span className="tabular-nums font-bold text-content-2">
                                        {row.facturas.toLocaleString('es-SV')}
                                    </span>
                                    {row.facturas_ccf > 0 && (
                                        <p className="text-caption text-content-3 tabular-nums">
                                            {row.facturas_ccf} CCF
                                        </p>
                                    )}
                                </DataCell>
                                {canVerMontos && (
                                    <DataCell align="right" hideBelow="sm">
                                        <span className="tabular-nums font-bold text-content-2">
                                            {formatMoney(row.total)}
                                        </span>
                                    </DataCell>
                                )}
                                <DataCell hideBelow="2xl">
                                    <span className="text-content-2 text-label tabular-nums">
                                        {fmtDate(row.ultima_fecha)}
                                    </span>
                                </DataCell>
                            </DataRow>
                        );
                    })}
                </DataTable>

                {!loading && total > 0 && (
                    <TablePagination
                        pageSize={pageSize}
                        onPageSizeChange={(n) => { setPageSize(n); setPage(1); }}
                        page={page}
                        totalPages={totalPages}
                        onPageChange={setPage}
                        total={total}
                        unit="clientes"
                    />
                )}
            </div>
        </GlassViewLayout>
    );
}
