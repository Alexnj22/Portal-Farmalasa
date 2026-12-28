import { useState } from 'react';
import { Link2, Search } from 'lucide-react';
import { leerProductoHistorico, ligarProductoHistorico } from '@nucleo/data/historico';
import { factorDeUnidad, unidadDeFactor } from '@nucleo/utils/historico';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';
import { etiquetaMes, fechaNumerica } from '@nucleo/utils/fecha';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { useLectura } from '@nucleo/hooks/useLectura';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import BuscadorDeProducto from '../../components/common/BuscadorDeProducto';
import Button from '../../components/common/Button';
import LiquidModal from '../../components/common/LiquidModal';
import PortalInput from '../../components/common/PortalInput';
import LecturaFallida from '../../components/common/LecturaFallida';
import SegmentedControl from '../../components/common/SegmentedControl';
import { SkeletonText } from '../../components/common/StateViews';

const MODOS = [
    { value: 'igual', label: 'Es la misma' },
    { value: 'varias', label: 'Trae varias' },
    { value: 'parte', label: 'Es una parte' },
];
const QUE_ES = [
    { value: 'mismo', label: 'Es el mismo' },
    { value: 'equivalente', label: 'Vale igual para el Mín/Máx' },
];
const titulo = 'text-caption font-bold text-content-3';

/** Un producto del histórico: con cuál del catálogo va, sus ventas y sus compras. */
export default function ModalLiga({ producto: p, onCerrar, onListo }) {
    const quien = useStaffStore((s) => s.employees?.find((e) => e.id === p.corregido_por));
    const [elegido, setElegido] = useState(p.product_id && p.estado !== 'sin_producto' ? { id: p.product_id, nombre: p.producto } : null);
    const [unidad, setUnidad] = useState(() => unidadDeFactor(p.factor));
    const [queEs, setQueEs] = useState(p.estado === 'equivalente' ? 'equivalente' : 'mismo');
    const [buscando, setBuscando] = useState(false);
    const [guardando, setGuardando] = useState(false);
    const lectura = useLectura(() => leerProductoHistorico(p.id), [p.id]);
    const detalle = lectura.data;

    const factor = factorDeUnidad(unidad);
    // Otro producto, otra unidad: la del anterior no se arrastra.
    const elegir = (x) => {
        if (x.id !== elegido?.id) setUnidad(unidadDeFactor(x.id === p.product_id ? p.factor : null));
        setElegido({ id: x.id, nombre: x.nombre });
        setBuscando(false);
    };
    const guardar = async (productId) => {
        setGuardando(true);
        const { error } = await ligarProductoHistorico(p.id, productId, factor, queEs === 'equivalente');
        setGuardando(false);
        const { showToast } = useToastStore.getState();
        if (error) { showToast('No se guardó', mensajeAmigable(error, 'Intenta otra vez.'), 'error'); return; }
        showToast(productId ? 'Producto ligado' : 'Quedó sin producto', p.nombre, 'success');
        onListo();
    };

    return (
        <LiquidModal open onClose={onCerrar} maxWidth="max-w-2xl" ariaLabel={p.nombre}>
            <LiquidModal.Header titulo={p.nombre} subtitulo={p.codigo || 'Sin código de barras'} icono={Link2} onClose={onCerrar} />
            <LiquidModal.Body>
                {buscando ? (
                    <div className="h-[55vh] flex flex-col gap-3">
                        <Button variant="ghost" size="sm" className="self-start" onClick={() => setBuscando(false)}>Volver</Button>
                        <BuscadorDeProducto placeholder="Buscar en el catálogo…"
                            invitacion={{ icono: Search, texto: 'Busca con qué producto va' }}
                            onElegir={elegir} />
                    </div>
                ) : (
                    <div className="flex flex-col gap-5">
                        <section className="flex flex-col gap-2">
                            <h3 className={titulo}>Producto del catálogo</h3>
                            <div className="flex items-center justify-between gap-3">
                                <span className={elegido ? 'text-body font-semibold text-content' : 'text-body-sm text-content-3'}>{elegido?.nombre || 'Ninguno todavía'}</span>
                                <Button variant="secondary" size="sm" icon={Search} onClick={() => setBuscando(true)}>{elegido ? 'Cambiar' : 'Buscar'}</Button>
                            </div>
                        </section>

                        {elegido && (
                            <section className="flex flex-col gap-2">
                                <h3 className={titulo}>¿Qué relación tienen?</h3>
                                <SegmentedControl className="self-start" label="Relación" options={QUE_ES} value={queEs} onChange={setQueEs} />
                                {queEs === 'equivalente' && <p className="text-caption text-content-3">No es el mismo producto. Sólo suma sus ventas para el Mín/Máx.</p>}
                            </section>
                        )}

                        {elegido && (
                            <section className="flex flex-col gap-2">
                                <h3 className={titulo}>¿Es la misma unidad que la más pequeña del catálogo?</h3>
                                <SegmentedControl className="self-start" label="Unidad" options={MODOS} value={unidad.modo} onChange={(modo) => setUnidad((u) => ({ ...u, modo }))} />
                                {unidad.modo && unidad.modo !== 'igual' && (
                                    <PortalInput name="cuantas" type="number" value={unidad.cuantas} onChange={(e) => setUnidad((u) => ({ ...u, cuantas: e.target.value }))}
                                        label={unidad.modo === 'varias' ? '¿Cuántas unidades del catálogo trae?' : '¿Cuántas de éstas trae una del catálogo?'}
                                        hasError={!factor && unidad.cuantas !== ''} errorMessage="Escribe un número mayor que 1" />
                                )}
                            </section>
                        )}

                        {quien && (
                            <p className="flex items-center gap-2 text-caption text-content-3">
                                <AvatarConEstado emp={quien} px={20} marco="" />
                                <span>Ligado por <strong className="text-content-2">{shortEmployeeName(quien)}</strong> el {fechaNumerica(p.corregido_at)}</span>
                            </p>
                        )}

                        <section className="grid gap-4 sm:grid-cols-2">
                            <div className="flex flex-col gap-1">
                                <h3 className={titulo}>Costo y precio</h3>
                                <p className="text-body-sm text-content tabular-nums">{formatMoney(p.costo)} · {formatMoney(p.precio)}</p>
                            </div>
                            <div className="flex flex-col gap-1">
                                <h3 className={titulo}>Últimos seis meses</h3>
                                <p className="text-body-sm text-content tabular-nums">{formatQty(p.unidades_mes, { decimalesMax: 1 })} al mes · {formatMoney(p.venta_mes)}</p>
                            </div>
                        </section>

                        {lectura.cargando && <SkeletonText lines={4} />}
                        {lectura.error && !lectura.cargando && <LecturaFallida lectura={lectura}>No se pudieron cargar sus ventas y compras.</LecturaFallida>}
                        {detalle && (
                            <section className="grid gap-4 sm:grid-cols-2">
                                <Lista titulo="Ventas por mes" vacio="Sin ventas" filas={[...detalle.meses].reverse().slice(0, 6).map((m) => ({
                                    clave: m.mes, que: etiquetaMes(m.mes), cuanto: `${formatQty(m.unidades, { decimalesMax: 1 })} · ${formatMoney(m.total)}` }))} />
                                <Lista titulo="Últimas compras" vacio="Sin compras" filas={detalle.compras.slice(0, 6).map((c, i) => ({
                                    clave: i, que: fechaNumerica(c.fecha), cuanto: `${formatQty(c.cantidad, { decimalesMax: 2 })} × ${formatMoney(c.costo)}`, nota: c.proveedor }))} />
                            </section>
                        )}
                    </div>
                )}
            </LiquidModal.Body>
            {!buscando && (
                <LiquidModal.Footer>
                    <Button variant="ghost" disabled={guardando} onClick={() => guardar(null)}>Sin producto</Button>
                    <Button loading={guardando} disabled={!elegido || !factor || guardando} onClick={() => guardar(elegido.id)}>
                        {p.estado === 'segura' ? 'Guardar' : 'Confirmar'}
                    </Button>
                </LiquidModal.Footer>
            )}
        </LiquidModal>
    );
}

function Lista({ titulo: t, filas, vacio }) {
    return (
        <div className="flex flex-col gap-1.5">
            <h3 className={titulo}>{t}</h3>
            {!filas.length && <p className="text-body-sm text-content-3">{vacio}</p>}
            {filas.map((f) => (
                <div key={f.clave} className="text-body-sm">
                    <div className="flex justify-between gap-3">
                        <span className="text-content-2">{f.que}</span>
                        <span className="text-content tabular-nums">{f.cuanto}</span>
                    </div>
                    {f.nota && <p className="text-caption text-content-3">{f.nota}</p>}
                </div>
            ))}
        </div>
    );
}
