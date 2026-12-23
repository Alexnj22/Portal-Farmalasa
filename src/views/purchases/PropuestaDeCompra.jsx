// La propuesta de carga de una factura: el panel que se abre al tocar un
// documento en «Cargar compra». Vive aparte y se carga al abrirlo: era más de
// la mitad de la pantalla (~1,600 líneas) y quien sólo mira las listas no la
// necesitaba (2026-11-06, gate:bundle).

import { useState, useEffect, useCallback, useMemo, useRef, Suspense, lazy } from 'react';
import { PackagePlus, X, Plus, AlertTriangle, CheckCircle2, BookMarked, Search, HelpCircle, CalendarRange, Truck, Archive, Split, Layers } from 'lucide-react';
import Notice from '../../components/common/Notice';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import LiquidSelect from '../../components/common/LiquidSelect';
import LiquidModal from '../../components/common/LiquidModal';
import PortalInput from '../../components/common/PortalInput';
import SegmentedControl from '../../components/common/SegmentedControl';
import ConfirmModal from '../../components/common/ConfirmModal';
import Checkbox from '../../components/common/Checkbox';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { NIVELES_DE_PRECIO } from '@nucleo/utils/preciosDeProducto';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { saveDraft, loadDraft, clearDraft } from '@nucleo/utils/draftUtils';
import { fetchLotesEnExistencia, factorParaProducto, resolverDocumento, fetchPropuesta, confirmarProducto, simularCarga, simularProductoNuevo, crearProductoNuevo, enviarCarga, fetchPedidosDeVence, pedirVencesASala, cancelarPedidoDeVence, refrescarCatalogo } from '@nucleo/data/cargarCompra';
import { juzgarPresentacion } from '@nucleo/utils/presentacionDeCompra';
import CampoMesAnio from '../../components/common/CampoMesAnio';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { rotuloCampo } from '@nucleo/utils/rotuloDeCampo';
import {
    avisoDeVinetas, ajusteInicial, conBorrador, vinetaActual, presDelCatalogo, nombrePres, nombreConTamano, tamanoAprendible,
    cargarDe, cargarAyuda, conCarga, fraccionDelRenglon, nombreDelRenglon, barrasDelRenglon, textoDelRenglon, detalleDelRenglon, pctContraRegular, nivelDelAlta, problemaDelNivel, problemaDelCodigo, preciosDelAlta, problemaDelNombre, pareceElMismoProducto,
    preciosVistosDePresentacion, problemaDePresentacion, presentacionesParaEnviar, MAX_PRESENTACIONES, huellaDe, claveDe, MOTIVOS_VENCIDOS,
    decisionDeRenglon, conEleccion, entraEn, productoDelRenglon, faltaDelRenglon, costoDeLaRevision, cantidadSospechosa,
    hayVariosLotes, LOTE_VACIO, vencesDeDecision, puedeLlevarVariosLotes, loteEsCodigoDeBarras, bonificacionDeCarga,
    servicioDudoso, avisoDeServicios, textoDeBonificacion, llevaLote, BONIF_VACIA, BONIF_OPCIONES, totalDeBonificacion, unidadesRecibidas,
} from '@nucleo/utils/cargaDeCompra';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { ORIGEN, OTRA, ESTADO_CARGA, estadoDeCarga, fmtFecha } from './cargarCompraComun';
import PreciosDeLaCarga from './PreciosDeLaCarga';
import { Llegaron, BuscadorProducto, LotesDelRenglon, VencesDeLoRecibido } from './CargarCompraPiezas';
import PartirRenglon from './PartirRenglon';
import PackPorConfirmar from './PackPorConfirmar';
import NotaDeDescuento from './NotaDeDescuento';
import { venceCorto, venceTexto } from '@nucleo/utils/venceCorto';
import { notificarVenceCorto } from '@nucleo/data/venceCorto';

// El mismo visor de Facturas de compra (lleva el PDF): sólo se baja al abrir
// la pestaña «Documento».
const VisorDte = lazy(() => import('../../components/forms/FormPurchaseDteViewer'));
const VISTAS = [
    { value: 'carga',     label: 'La carga' },
    { value: 'documento', label: 'La factura' },
];

const USOS = [
    { value: 'venta',   label: 'Para vender' },
    { value: 'consumo', label: 'Para consumo' },
];

// ── Producto nuevo desde un renglón (paso 4) ──────────────────────────────
//
// Copia a un producto PARECIDO —categoría, laboratorio, proveedor, si vence,
// si es exento— y sólo pide lo que el modelo no puede saber. Por ahora revisa
// el alta sin crearla: crear de verdad se enciende después de la primera
// carga con Bodega mirando.
// Los niveles que se ven y se editan en el alta, con los rótulos de la ficha.
// Los demás (Premium y el séptimo) van como los propone el parecido.
const NIVELES_DEL_ALTA = NIVELES_DE_PRECIO.slice(0, 5);

/* El alta de un producto que la factura trae y Bodega no tiene. Pide lo
 * mismo que el formulario de productos del sistema, pero llega prellenado:
 * proveedor de la factura, y del producto parecido (si lo hay) la categoría,
 * el laboratorio, la marca, las casillas y los precios con su mismo margen.
 * La persona sólo corrige lo que no calce.
 * 2026-12-19 (usuario): varios códigos de barras, los precios y su % de
 * descuento editables, y el formulario en secciones (Datos, Códigos, Precios,
 * Control) con el resumen y el botón al final. */
const VACIO = { proveedor: null, categoria: null, laboratorio: null, marca: null, perecedero: null, exento: null, decimal: null, regulado: null };

// Un bloque del alta: título chico y una línea arriba, sin tarjeta (va dentro del modal).
function SeccionDelAlta({ titulo, nota, children }) {
    return (
        <section className="flex flex-col gap-3 pt-4 first:pt-0 border-t border-border-subtle first:border-t-0">
            <div className="flex items-baseline justify-between gap-3">
                <TituloDeSeccion nivel="seccion">{titulo}</TituloDeSeccion>
                {nota && <span className="text-micro text-content-3 truncate">{nota}</span>}
            </div>
            {children}
        </section>
    );
}

function NuevoProducto({ renglon, factor, documentId, manualId = null, onCerrar, onCreado, onUsar }) {
    const costo = Number(renglon.costo) / (Number(factor) > 0 ? Number(factor) : 1);
    const clave = `producto-nuevo:${documentId ?? `m${manualId}`}:${renglon.codigo_proveedor ?? renglon.descripcion}`;
    const borrador = useMemo(() => loadDraft(clave), [clave]);
    const [f, setF] = useState(() => {
        const base = borrador?.f ?? {
            nombre: nombreDelRenglon(renglon.descripcion), barcode: barrasDelRenglon(renglon.descripcion), precio: '', ...VACIO,
        };
        // Un borrador de antes trae un solo código: pasa a la lista.
        return { ...base, barras: base.barras ?? (base.barcode ? [base.barcode] : []) };
    });
    // {índice de nivel: { valor, por: 'precio' | 'pct' }}; null = todavía no llegó la propuesta.
    const [niveles, setNiveles] = useState(() => borrador?.niveles ?? null);
    // Otras presentaciones (blíster, caja…): { id, idPp, unidades, barcode, regular, niveles, abierto }.
    const [pres, setPres] = useState(() => borrador?.pres ?? []);
    const [codigo, setCodigo]   = useState('');
    const [errCodigo, setErrCodigo] = useState('');
    const [modelo, setModelo]   = useState(() => borrador?.modelo
        ?? (renglon.producto_id ? { id: renglon.producto_id, nombre: renglon.producto } : null));
    const [eligiendo, setElig]  = useState(false);
    const [catalogos, setCat]   = useState(null);
    const [res, setRes]         = useState(null);   // la última revisión; null = cambió algo
    const [propuesta, setProp]  = useState(null);   // los 7 precios que propuso la última revisión
    const [revisando, setRev]   = useState(false);
    const [creando, setCreando] = useState(false);
    const [error, setError]     = useState('');
    const detalle = useMemo(() => detalleDelRenglon(renglon.descripcion), [renglon.descripcion]);

    useEffect(() => { saveDraft(clave, { f, modelo, niveles, pres }); }, [clave, f, modelo, niveles, pres]);

    const regular = Number(f.precio) || 0;
    // Los 7 precios que se mandan: Regular, los editados y el resto como se propuso.
    const { precios, descuentos } = useMemo(
        () => preciosDelAlta({ regular, niveles, propuesta, descuentosModelo: propuesta?.descuentos }),
        [propuesta, niveles, regular]);

    const etiquetaDe = (lista, v) => (v == null || v === '' ? null
        : (catalogos?.[lista] ?? []).find(o => String(o.value) === String(v))?.label ?? null);
    const datos = (campos) => ({
        documentId, manualId, modeloId: modelo?.id ?? null, costo: Math.round(costo * 1e4) / 1e4,
        nombre: campos.nombre, barcode: campos.barras[0] ?? '', barcodes: campos.barras,
        precio: Number(campos.precio) || null,
        ...(precios ? { precios, descuentos } : {}),
        ...(pres.length ? { presentaciones: presentacionesParaEnviar(pres, precios) } : {}),
        // La marca ES el laboratorio (usuario, 2026-12-19: «laboratorio es "la
        // marca"»). Se manda su nombre; nunca la del parecido, que traía al proveedor.
        ...Object.fromEntries(Object.keys(VACIO).filter(k => k !== 'marca' && campos[k] != null).map(k => [k, campos[k]])),
        marca: etiquetaDe('laboratorios', campos.laboratorio) ?? '',
    });

    const revisar = useCallback(async (campos, conCatalogos) => {
        setRev(true); setError('');
        const { resultado, error: e } = await simularProductoNuevo({ ...datos(campos), catalogos: conCatalogos });
        setRev(false);
        if (e) { setError(e); return; }
        if (resultado.catalogos) setCat(resultado.catalogos);
        const r = resultado.revision;
        // Lo que la persona no tocó toma lo sugerido.
        const reg = campos.precio !== '' ? Number(campos.precio) : Number(r.precio_sugerido);
        setF(x => ({
            ...x,
            ...Object.fromEntries(Object.keys(VACIO).map(k => [k, x[k] ?? r.valores[k]])),
            precio: x.precio !== '' ? x.precio : (r.precio_sugerido != null ? String(r.precio_sugerido) : ''),
        }));
        if (Array.isArray(r.precios) && r.precios.length) {
            setProp(Object.assign([...r.precios], { descuentos: r.descuentos_modelo ?? r.descuentos ?? null }));
            // Los niveles quedan como % del Regular: si cambia el Regular, bajan con él.
            setNiveles(n => n ?? Object.fromEntries(NIVELES_DEL_ALTA.slice(1).map((_, i) => {
                const k = i + 1;
                return [k, { valor: String(pctContraRegular(r.precios[k], r.precios[0] || reg) ?? ''), por: 'pct' }];
            })));
        }
        setRes(r);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `datos` lee el estado del momento
    }, [modelo?.id, documentId, manualId, costo, precios, descuentos, pres]);

    // Al abrir y al cambiar el parecido: pedir sugerencias de nuevo, soltando
    // lo que venía del parecido anterior.
    useEffect(() => {
        revisar(f, !catalogos);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sólo al abrir y al cambiar el parecido
    }, [modelo?.id]);

    const poner = (k, v) => { setF(x => ({ ...x, [k]: v })); setRes(null); };
    const ponerNivel = (k, valor, por) => { setNiveles(n => ({ ...(n ?? {}), [k]: { valor, por } })); setRes(null); };
    const agregarCodigo = () => {
        const c = codigo.trim();
        if (!c) return false;
        const p = problemaDelCodigo(c, f.barras);
        if (p) { setErrCodigo(p); return true; }
        poner('barras', [...f.barras, c]); setCodigo(''); setErrCodigo('');
        return true;
    };
    const quitarCodigo = (c) => poner('barras', f.barras.filter(x => x !== c));
    const ponerPres = (id, cambio) => { setPres(l => l.map(p => (p.id === id ? { ...p, ...cambio } : p))); setRes(null); };
    const ponerNivelPres = (id, k, valor, por) => {
        setPres(l => l.map(p => (p.id === id ? { ...p, niveles: { ...(p.niveles ?? {}), [k]: { valor, por } } } : p))); setRes(null);
    };
    const agregarPres = () => { setPres(l => [...l, { id: Date.now(), idPp: '', unidades: '', barcode: '', regular: '', niveles: null, abierto: false }]); setRes(null); };
    const quitarPres = (id) => { setPres(l => l.filter(p => p.id !== id)); setRes(null); };
    const elegirModelo = (prod) => {
        setElig(false);
        setF(x => ({ ...x, categoria: null, laboratorio: null, marca: null, perecedero: null, exento: null, decimal: null, regulado: null, precio: '' }));
        setNiveles(null); setProp(null);
        setModelo(prod);
    };
    // Lo que la base dice que YA es este producto, o se le parece: elegirlo
    // en vez de crear un duplicado.
    const usarExistente = (x) => { clearDraft(clave); onUsar({ id: x.id, nombre: x.nombre }); };
    const crear = async () => {
        setCreando(true); setError('');
        const { resultado, error: e } = await crearProductoNuevo(datos(f));
        setCreando(false);
        if (e) { setError(e); return; }
        clearDraft(clave);
        onCreado(resultado.producto, resultado.notas ?? []);
    };

    const margen = regular > 0 ? Math.round((1 - costo / regular) * 100) : null;
    const opciones = (k) => catalogos?.[k] ?? [];
    const problemasDePrecio = niveles ? NIVELES_DEL_ALTA.slice(1).map((_, i) => problemaDelNivel(niveles[i + 1], regular)) : [];
    const preciosMal = problemasDePrecio.some(Boolean);
    const problemasDePres = pres.map(p => problemaDePresentacion(p, pres, f.barras));
    const presMal = problemasDePres.some(Boolean);
    const nombreDePres = (id) => opciones('presentaciones').find(o => String(o.value) === String(id))?.label ?? 'Presentación';
    const malNombre = problemaDelNombre(f.nombre, { laboratorio: etiquetaDe('laboratorios', f.laboratorio), proveedor: etiquetaDe('proveedores', f.proveedor) });
    const mismo = modelo && !eligiendo && pareceElMismoProducto(f.nombre, modelo.nombre);
    const margenSugerido = res?.precio_sugerido > 0 ? Math.round((1 - costo / res.precio_sugerido) * 100) : null;
    const puedeCrear = res?.listo && !preciosMal && !presMal && !malNombre && !creando;
    // Enter revisa; crear pide el botón (un Enter de más no da de alta un producto).
    const enviar = (e) => {
        e.preventDefault();
        if (!res?.listo && !revisando && f.nombre.trim() && !malNombre) revisar(f, !catalogos);
    };
    const detalleTexto = [detalle.lote && `Lote ${detalle.lote}`, detalle.cantidad && `${detalle.cantidad} unidades`, detalle.vence && `vence ${detalle.vence}`].filter(Boolean);

    const select = (k, rotulo, lista) => (
        <div className="min-w-0">
            <span id={`pn-${k}`} className={rotuloCampo('text-content-3')}>{rotulo}</span>
            <LiquidSelect value={f[k] ?? ''} onChange={v => poner(k, v || '')} options={opciones(lista)}
                placeholder={`Elige ${rotulo.toLowerCase()}`} ariaLabelledBy={`pn-${k}`} clearable={false} isLoading={!catalogos} />
        </div>
    );

    return (
        <LiquidModal open onClose={onCerrar} maxWidth="max-w-3xl" ariaLabel="Producto nuevo">
            <LiquidModal.Header titulo="Producto nuevo" subtitulo={textoDelRenglon(renglon.descripcion)} icono={PackagePlus} onClose={onCerrar} />
            <LiquidModal.Body>
                <form id="form-producto-nuevo" onSubmit={enviar} className="flex flex-col gap-4">
                    {detalleTexto.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-micro text-content-3">La factura dice:</span>
                            {detalleTexto.map(t => <Badge key={t} variant="neutral" size="sm">{t}</Badge>)}
                        </div>
                    )}
                    {error && <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>}
                    {mismo && (
                        <Notice variant="warning" icon={AlertTriangle}>
                            <div className="flex items-center gap-3 flex-wrap">
                                <span className="flex-1 min-w-0">Parece que ya existe: <b>{modelo.nombre}</b>. ¿Es este?</span>
                                <Button size="xs" variant="secondary" onClick={() => usarExistente(modelo)}>Sí, usar este</Button>
                            </div>
                        </Notice>
                    )}

                    <SeccionDelAlta titulo="Datos">
                        <div>
                            <p className={rotuloCampo('text-content-3')}>Parecido a</p>
                            {modelo && !eligiendo ? (
                                <div className="flex items-center gap-2 flex-wrap">
                                    <Badge variant="info" size="sm">{modelo.nombre}</Badge>
                                    <Button size="xs" variant="ghost" onClick={() => setElig(true)}>Cambiar</Button>
                                    <span className="text-micro text-content-3">De él salen la categoría, el laboratorio y los precios.</span>
                                </div>
                            ) : (
                                <BuscadorProducto onElegir={elegirModelo} onCancelar={() => setElig(false)} />
                            )}
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                            <div className="sm:col-span-3">
                                <PortalInput label="Nombre" value={f.nombre} onChange={e => poner('nombre', e.target.value)}
                                    hasError={!!malNombre} aria-describedby={malNombre ? 'pn-err-nombre' : undefined} />
                                {malNombre && <p id="pn-err-nombre" role="alert" className="text-caption font-bold text-danger-text mt-1">{malNombre}</p>}
                            </div>
                            {select('proveedor', 'Proveedor', 'proveedores')}
                            {select('laboratorio', 'Laboratorio', 'laboratorios')}
                            {select('categoria', 'Categoría', 'categorias')}
                        </div>
                    </SeccionDelAlta>

                    <SeccionDelAlta titulo="Códigos de barras" nota="Enter para agregar otro">
                        <div className="flex flex-wrap items-center gap-2">
                            {f.barras.map((c, i) => (
                                <span key={c} className="inline-flex items-center gap-1 rounded-full bg-surface-2 border border-border-subtle pl-3 pr-1 min-h-[var(--tap-min)]">
                                    <span className="font-mono text-body-sm text-content">{c}</span>
                                    {i === 0 && f.barras.length > 1 && <span className="text-caption text-content-3">principal</span>}
                                    <Button size="xs" variant="ghost" icon={X} aria-label={`Quitar ${c}`} onClick={() => quitarCodigo(c)} />
                                </span>
                            ))}
                            <div className="flex-1 min-w-[14rem]">
                                <PortalInput aria-label="Agregar código de barras" placeholder={f.barras.length ? 'Otro código' : 'Escanea o escribe el código'}
                                    value={codigo} inputMode="numeric" compact
                                    onChange={e => { setCodigo(e.target.value.replace(/\D/g, '')); setErrCodigo(''); }}
                                    onKeyDown={e => {
                                        if ((e.key === 'Enter' || e.key === ',') && codigo.trim()) { e.preventDefault(); agregarCodigo(); }
                                        else if (e.key === 'Backspace' && !codigo && f.barras.length) quitarCodigo(f.barras[f.barras.length - 1]);
                                    }}
                                    onBlur={() => { if (codigo.trim()) agregarCodigo(); }}
                                    hasError={!!errCodigo} aria-describedby={errCodigo ? 'pn-err-codigo' : undefined} />
                            </div>
                        </div>
                        {errCodigo && <p id="pn-err-codigo" role="alert" className="text-label font-bold text-danger-text">{errCodigo}</p>}
                    </SeccionDelAlta>

                    <SeccionDelAlta titulo="Precios" nota={`Costo ${formatMoney(costo)}${margen != null ? ` · margen ${margen} %` : ''}${res?.precio_sugerido ? ` · sugerido ${formatMoney(res.precio_sugerido)}` : ''}`}>
                        {modelo && (
                            <p className="text-micro text-content-2 -mt-1">
                                Los % salen de <b>{modelo.nombre}</b> (el parecido).
                                {margenSugerido != null && ` El Regular sugerido es el costo con su margen (${margenSugerido} %).`}
                            </p>
                        )}
                        <p className="text-micro text-content-3 -mt-1">Escribe el precio o el %: abajo va cuánto menos que el Regular. Vacío, esa lista no se usa.</p>
                        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                            {NIVELES_DEL_ALTA.map((n, k) => {
                                if (k === 0) return (
                                    <div key={n.key} className="min-w-0">
                                        <PortalInput label={n.label} inputMode="decimal" maskType="DECIMAL" prefix="$" compact
                                            value={f.precio} onChange={e => poner('precio', e.target.value)} />
                                    </div>
                                );
                                const nv = niveles?.[k];
                                const { precio, pct } = nivelDelAlta(nv, regular);
                                const mal = niveles ? problemasDePrecio[k - 1] : null;
                                return (
                                    <div key={n.key} className="min-w-0 flex flex-col gap-1">
                                        <PortalInput label={n.label} inputMode="decimal" maskType="DECIMAL" prefix="$" compact
                                            disabled={!niveles}
                                            value={nv?.por === 'precio' ? nv.valor : (precio != null ? precio.toFixed(2) : '')}
                                            onChange={e => ponerNivel(k, e.target.value, 'precio')}
                                            hasError={!!mal} aria-describedby={mal ? `pn-err-${k}` : undefined} />
                                        <PortalInput aria-label={`% de descuento de ${n.label}`} inputMode="decimal" maskType="DECIMAL" compact
                                            disabled={!niveles} placeholder="% menos"
                                            value={nv?.por === 'pct' ? nv.valor : (pct != null ? String(pct) : '')}
                                            onChange={e => ponerNivel(k, e.target.value, 'pct')} />
                                        {mal && <p id={`pn-err-${k}`} role="alert" className="text-caption font-bold text-danger-text">{mal}</p>}
                                    </div>
                                );
                            })}
                        </div>
                    </SeccionDelAlta>

                    <SeccionDelAlta titulo="Presentaciones" nota="La unidad es la de arriba">
                        {pres.length === 0 && <p className="text-micro text-content-3 -mt-1">¿Se vende también en blíster, caja u otra presentación? Agrégala con cuántas unidades trae.</p>}
                        {pres.map((p, i) => {
                            const vistos = preciosVistosDePresentacion(p, precios);
                            // Una fila recién agregada no regaña; igual frena el alta hasta llenarla.
                            const mal = (p.idPp || p.unidades || p.barcode || p.regular) ? problemasDePres[i] : null;
                            return (
                                <div key={p.id} className="flex flex-col gap-2 rounded-xl border border-border-subtle p-3">
                                    <div className="grid grid-cols-2 sm:grid-cols-[1.5fr_0.7fr_1.3fr_1fr_auto] gap-3 items-end">
                                        <div className="min-w-0 col-span-2 sm:col-span-1">
                                            <span id={`pn-pres-${p.id}`} className={rotuloCampo('text-content-3')}>Tipo</span>
                                            <LiquidSelect value={p.idPp ?? ''} onChange={v => ponerPres(p.id, { idPp: v || '' })} options={opciones('presentaciones')}
                                                placeholder="Blíster, caja…" ariaLabelledBy={`pn-pres-${p.id}`} clearable={false} isLoading={!catalogos} />
                                        </div>
                                        <PortalInput label="Factor" inputMode="numeric" compact placeholder="Unidades"
                                            value={p.unidades} onChange={e => ponerPres(p.id, { unidades: e.target.value.replace(/\D/g, '') })} />
                                        <PortalInput label="Código" inputMode="numeric" compact placeholder="Opcional"
                                            value={p.barcode} onChange={e => ponerPres(p.id, { barcode: e.target.value.replace(/\D/g, '') })} />
                                        <PortalInput label="Regular" inputMode="decimal" maskType="DECIMAL" prefix="$" compact
                                            placeholder={vistos ? vistos[0].toFixed(2) : ''}
                                            value={p.regular} onChange={e => ponerPres(p.id, { regular: e.target.value })} />
                                        <Button size="sm" variant="ghost" icon={X} aria-label={`Quitar ${nombreDePres(p.idPp)}`} onClick={() => quitarPres(p.id)} />
                                    </div>
                                    <div className="flex items-center gap-2 flex-wrap">
                                        <Button size="xs" variant="ghost" aria-expanded={!!p.abierto} onClick={() => ponerPres(p.id, { abierto: !p.abierto })}>
                                            {p.abierto ? 'Ocultar niveles' : 'Editar niveles'}
                                        </Button>
                                        {!p.abierto && vistos && (
                                            <span className="text-micro text-content-3 truncate">
                                                {NIVELES_DEL_ALTA.slice(1).map((n, j) => `${n.label} ${formatMoney(vistos[j + 1])}`).join(' · ')}
                                            </span>
                                        )}
                                    </div>
                                    {p.abierto && (
                                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                            {NIVELES_DEL_ALTA.slice(1).map((n, j) => {
                                                const k = j + 1;
                                                const reg = vistos?.[0] ?? 0;
                                                const nv = p.niveles?.[k];
                                                const precio = nv ? nivelDelAlta(nv, reg).precio : vistos?.[k] ?? null;
                                                const pct = nv ? nivelDelAlta(nv, reg).pct : pctContraRegular(vistos?.[k], reg);
                                                return (
                                                    <div key={n.key} className="min-w-0 flex flex-col gap-1">
                                                        <PortalInput label={n.label} inputMode="decimal" maskType="DECIMAL" prefix="$" compact
                                                            value={nv?.por === 'precio' ? nv.valor : (precio != null ? precio.toFixed(2) : '')}
                                                            onChange={e => ponerNivelPres(p.id, k, e.target.value, 'precio')} />
                                                        <PortalInput aria-label={`% de descuento de ${n.label}`} inputMode="decimal" maskType="DECIMAL" compact placeholder="% menos"
                                                            value={nv?.por === 'pct' ? nv.valor : (pct != null ? String(pct) : '')}
                                                            onChange={e => ponerNivelPres(p.id, k, e.target.value, 'pct')} />
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                    {mal && <p role="alert" className="text-caption font-bold text-danger-text">{mal}</p>}
                                </div>
                            );
                        })}
                        {pres.length < MAX_PRESENTACIONES && (
                            <div><Button size="sm" variant="secondary" icon={Plus} onClick={agregarPres}>Agregar presentación</Button></div>
                        )}
                    </SeccionDelAlta>

                    <SeccionDelAlta titulo="Control">
                        <div className="flex flex-wrap gap-x-5 gap-y-2">
                            {/* «Lleva lote» es la casilla regulado de la ficha (usuario,
                                2026-12-18: no estaba aquí y hubo que editarlo después). */}
                            <Checkbox size="sm" label="Lleva lote (regulado)" checked={!!f.regulado} onChange={() => poner('regulado', !f.regulado)} />
                            <Checkbox size="sm" label="Vence" checked={!!f.perecedero} onChange={() => poner('perecedero', !f.perecedero)} />
                            <Checkbox size="sm" label="Exento de IVA" checked={!!f.exento} onChange={() => poner('exento', !f.exento)} />
                            <Checkbox size="sm" label="Se vende por fracción" checked={!!f.decimal} onChange={() => poner('decimal', !f.decimal)} />
                        </div>
                    </SeccionDelAlta>

                    {[...(res?.existentes ?? []), ...(res?.parecidos ?? [])].some(x => x.activo) && (
                        <div className="flex flex-col gap-1.5">
                            <p className="text-micro text-content-3">
                                {res.existentes?.length ? '¿Es éste?' : 'Se parece a productos que ya existen. Si es uno de ellos, úsalo:'}
                            </p>
                            {[...(res.existentes ?? []), ...(res.parecidos ?? [])].filter(x => x.activo).map(x => (
                                <div key={x.id} className="flex items-center gap-2">
                                    <span className="text-label text-content flex-1 min-w-0 truncate">{x.nombre}</span>
                                    <Button size="xs" variant="secondary" onClick={() => usarExistente(x)}>Usar este</Button>
                                </div>
                            ))}
                        </div>
                    )}
                    {res && !res.listo && (
                        <Notice variant="warning" icon={AlertTriangle}>
                            <ul className="list-disc pl-5">{res.problemas.map((x, k) => <li key={k}>{x}</li>)}</ul>
                        </Notice>
                    )}
                    {res?.listo && !preciosMal && !presMal && (
                        <Notice variant="success" icon={CheckCircle2}>
                            Listo para crear <b>{res.nombre}</b>: 1 unidad a {formatMoney(regular)}
                            {f.barras.length ? `, ${f.barras.length === 1 ? '1 código' : `${f.barras.length} códigos`}` : ', sin código'}
                            {(res.presentaciones ?? []).filter(x => x.unidades > 1).map(x => `; ${nombreDePres(x.idPp)} de ${x.unidades} a ${formatMoney(x.precios?.[0])}`).join('')}.
                        </Notice>
                    )}
                    {/* Enter en cualquier campo revisa. */}
                    <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
                </form>
            </LiquidModal.Body>
            <LiquidModal.Footer>
                <div className="flex items-center gap-2 w-full flex-wrap">
                    <p className="text-micro text-content-3 flex-1 min-w-[12rem]">
                        {presMal ? 'Completa o quita la presentación que falta.' : res?.listo ? 'Se crea y queda elegido aquí.' : 'Revisa los datos antes de crearlo.'}
                    </p>
                    <Button size="sm" variant="ghost" onClick={onCerrar}>Cerrar</Button>
                    {res?.listo ? (
                        <Button size="sm" disabled={!puedeCrear} onClick={crear} icon={creando ? undefined : PackagePlus}>
                            {creando ? 'Creando…' : 'Crear producto'}
                        </Button>
                    ) : (
                        <Button size="sm" type="submit" form="form-producto-nuevo" disabled={revisando || !f.nombre.trim() || !!malNombre}>
                            {revisando ? 'Revisando…' : 'Revisar'}
                        </Button>
                    )}
                </div>
            </LiquidModal.Footer>
        </LiquidModal>
    );
}

export default function Propuesta({ doc, puedeEditar, estadoCarga, pista, onCerrar, onCorregirPapel = null, onSacada = null }) {
    const [p, setP]           = useState(null);
    const [error, setError]   = useState('');
    // Lo que la persona corrigió acá: {codigo_proveedor: {product_id, nombre}}
    const [elegidos, setEleg] = useState({});
    const [buscando, setBusc] = useState(null);
    const [guardando, setG]   = useState(null);
    // El renglón cuyo «Siempre así» pide la segunda confirmación.
    const [duda, setDuda]     = useState(null);
    // Marcar un renglón como error del proveedor lo manda a vencidos al cargar:
    // se confirma (2026-11-09, ATROLIP se marcó por error y era el correcto).
    const [confErroneo, setConfErroneo] = useState(null);   // { i, nombre }
    const [partiendo, setPartiendo] = useState(null);   // índice del renglón en «Partir renglón»
    // ── Para armar la carga ──
    const [uso, setUso]         = useState('venta');
    const [ajustes, setAjustes] = useState({});   // {índice: ajusteInicial}
    const [dias, setDias]       = useState('');
    const [revisando, setRev]   = useState(false);
    const [resultado, setRes]   = useState(null);
    // La nota de descuento que la revisión encontró NO es de esta factura.
    const [sinNota, setSinNota] = useState(false);
    const [notaProducto, setNotaProducto] = useState(null);
    // Lo que se respondió de la bonificación del pedido (ver `bonificacionDeCarga`).
    const [bonif, setBonif] = useState(BONIF_VACIA);
    // La última revisión que llegó, aunque después se haya tocado algo: sus
    // costos siguen valiendo para los renglones que NO cambiaron. Sin esto,
    // confirmar un producto borraba el costo de todos los demás.
    const [ultimaRev, setUltimaRev] = useState(null);
    const [creando, setCreando] = useState(null);   // índice del renglón
    const [confirmando, setConf] = useState(false);
    const [enviando, setEnv]     = useState(false);
    const [envio, setEnvio]      = useState(null);   // respuesta del envío
    const [vista, setVista]      = useState('carga');
    // Sacar el documento de la cola sin cargarlo: ya estaba cargado a mano, o
    // no es mercadería. `saliendo` = qué se está por decidir en el pie.
    const [saliendo, setSaliendo] = useState(false);
    const [resolviendo, setResolv] = useState(false);
    const [confProv, setConfProv] = useState(false);
    const sacarDeLaLista = async (motivo, receiptId = null) => {
        setResolv(true);
        const { error: e } = await resolverDocumento(doc.document_id, motivo, receiptId);
        setResolv(false);
        if (e) { setError(e === 'FORBIDDEN' ? 'No tienes permiso para sacarla de la lista.' : e); return; }
        useStaff.getState().appendAuditLog('COMPRA_SACADA_DE_LA_COLA', String(doc.document_id), {
            motivo, compra: receiptId, proveedor: doc.emisor_nombre, total: doc.monto_total,
        });
        onSacada?.(doc, motivo);
        onCerrar();
    };

    // Una factura en papel (`doc.manual_id`) va por el mismo camino que un DTE.
    const papel = !!doc.manual_id;
    const claveBorrador = `cargar-compra:${papel ? `m${doc.manual_id}` : doc.document_id}`;
    const cargar = useCallback(async () => {
        setP(null); setError(''); setRes(null);
        // Los productos se actualizan EN PARALELO, no antes (2026-11-05):
        // esperarlos sumaba ~4 s a cada apertura. La propuesta se muestra ya, y
        // si la actualización trajo cambios se vuelve a pedir y se reemplaza
        // conservando lo que la persona haya tocado.
        const refresco = refrescarCatalogo();
        const { propuesta, error: e } = await fetchPropuesta(doc.document_id, doc.manual_id ?? null);
        if (e) { setError(e); return; }
        setP(propuesta);
        refresco.then(async (rf) => {
            if (!rf.refrescado || !(rf.cambios > 0)) return;
            const { propuesta: nueva, error: e2 } = await fetchPropuesta(doc.document_id, doc.manual_id ?? null);
            if (e2 || huellaDe(nueva.renglones) !== huellaDe(propuesta.renglones)) return;
            setP(nueva);
            setAjustes(a => Object.fromEntries(nueva.renglones.map((r, i) => [i, conBorrador(ajusteInicial(r), a[i])])));
        });
        // Lo que la persona ya había ajustado sobre ESTE documento vuelve: la
        // sesión se cierra sola a los pocos minutos y una factura de 30
        // renglones no se vuelve a teclear.
        // Sólo si los renglones son LOS MISMOS: el borrador va por posición, y
        // una factura en papel corregida puede haber cambiado el orden.
        const guardado = loadDraft(claveBorrador);
        const b = guardado?.huella === huellaDe(propuesta.renglones) ? guardado : null;
        setAjustes(Object.fromEntries(propuesta.renglones.map((r, i) => [i, conBorrador(ajusteInicial(r), b?.ajustes?.[i])])));
        setUso(b?.uso ?? 'venta');
        setSinNota(b?.sinNota === true);
        setNotaProducto(Number.isInteger(b?.notaProducto) ? b.notaProducto : null);
        setBonif({ ...BONIF_VACIA, ...(typeof b?.bonif === 'object' ? b.bonif : null) });
        setDias(b?.dias ?? (propuesta.encabezado.dias_credito != null ? String(propuesta.encabezado.dias_credito) : ''));
    }, [doc.document_id, doc.manual_id, claveBorrador]);

    useEffect(() => {
        if (p) saveDraft(claveBorrador, { ajustes, uso, dias, sinNota, notaProducto, bonif, huella: huellaDe(p.renglones) });
    }, [p, ajustes, uso, dias, sinNota, notaProducto, bonif, claveBorrador]);

    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial de datos
    useEffect(() => { cargar(); }, [cargar]);

    // Las salas a las que se puede enviar al cargar: las seis farmacias.
    const branches = useStaff(st => st.branches);
    const salasReparto = useMemo(() => (branches ?? []).filter(b => b.type === 'FARMACIA')
        .sort((a, b) => a.name.localeCompare(b.name, 'es', { numeric: true })), [branches]);

    const avisoServicios = uso === 'venta' ? avisoDeServicios(p?.renglones, ajustes) : '';
    const ajustar = (i, campo, valor) => {
        setAjustes(a => ({ ...a, [i]: { ...a[i], [campo]: valor } }));
        setRes(null);   // lo revisado ya no es lo que se ve
    };
    // Las fechas que contestó la sala: sólo llenan los renglones VACÍOS — lo
    // que Bodega ya escribió a mano no se pisa.
    const usarFechas = useCallback((respuestas) => {
        let cambio = false;
        setAjustes(a => {
            const n = { ...a };
            for (const [i, v] of Object.entries(respuestas ?? {})) {
                if (v && !n[i]?.vence) { n[i] = { ...n[i], vence: v }; cambio = true; }
            }
            return cambio ? n : a;
        });
        if (cambio) setRes(null);
    }, []);

    // La persona escribe las UNIDADES que entran (usuario, 2026-10-29: «pon la
    // cantidad a cargar»); lo que viaja sigue siendo el factor —unidades por
    // cada una que factura el proveedor—, que es lo que elige la presentación
    // de Bodega. Se guarda lo tecleado tal cual para no pelearle a medio número.
    const ajustarCarga = (i, r, valor) => {
        setAjustes(a => ({ ...a, [i]: conCarga(a[i], r, valor) }));
        setRes(null);
    };

    // Se aprende por la llave del diccionario: el código del proveedor, o si
    // no trae (papel, algunos DTE), su nombre. La próxima factura de ese
    // proveedor con ese renglón sale ya confirmada.
    const confirmar = async (renglon, i, producto, { explicito = false } = {}) => {
        const k = claveDe(renglon, i);
        const llave = renglon.llave || renglon.codigo_proveedor;
        // El tamaño «por costo» se calculó contra el producto PROPUESTO. Si se
        // elige otro y nadie tocó la cantidad, ese número no le corresponde:
        // GARRAFÓN DE AGUA emparejado con «AGUA CRISTAL 355 ML» salía ×12 y,
        // al elegir el garrafón, se cargaba ×12 y se aprendía (2026-11-05).
        // Y si la propuesta no traía producto (GRIPE-MED de MONTREAL: «1 SOBRE
        // X 2» por una caja de 50), el tamaño nunca se había calculado: se
        // calcula ahora contra el elegido, con la misma regla del servidor.
        const intacto = ajustes[i]?.cargar == null && String(ajustes[i]?.factor) === String(renglon.factor_proveedor ?? 1);
        // Con otro producto también se traen SUS presentaciones (nombre y
        // viñeta): sin ellas «Se carga como» no aparecía y «Regular» quedaba
        // vacío (Bodega, AMLO-DENK, 2026-11-05).
        let factor = ajustes[i]?.factor;
        let vinetas = null;
        let saldo;
        let numeros;
        let costoUnidadAntes;
        let regulado;
        if (producto.id !== renglon.producto_id) {
            setG(k);
            const r = await factorParaProducto({
                productId: producto.id, costoNeto: renglon.costo_neto, descripcion: renglon.descripcion,
                cantidad: renglon.cantidad, emisor: p.documento.emisor,
            });
            setG(null);
            vinetas = r.presentaciones;
            saldo = r.saldo;
            numeros = r.numeros;
            costoUnidadAntes = r.costoUnidadAntes;
            regulado = r.regulado;
            if (intacto && !['documento', 'aprendido'].includes(renglon.factor_origen)) factor = r.factor ? String(r.factor) : '1';
        }
        if (factor !== ajustes[i]?.factor) setAjustes(a => ({ ...a, [i]: { ...a[i], factor } }));
        if (llave && p.documento.emisor_nit) {
            // Confirmar el PRODUCTO no confirma un tamaño raro: se aprende el
            // producto y el tamaño queda en 1, para que la próxima factura lo
            // vuelva a calcular. Sólo «Siempre así» —con su segunda pregunta—
            // guarda un tamaño que Bodega no vende.
            const lista = vinetas ?? (producto.id === renglon.producto_id ? (renglon.vinetas ?? []) : []);
            const aprender = explicito || tamanoAprendible(factor, lista, renglon) ? factor : '1';
            setG(k);
            const { error: e } = await confirmarProducto(
                p.documento.emisor_nit, llave, producto.id,
                { proveedor: p.documento.emisor, producto: producto.nombre },
                aprender);
            setG(null);
            if (e) { setError(e); return; }
        }
        setEleg(x => ({ ...x, [k]: { product_id: producto.id, nombre: producto.nombre, factor, ...(vinetas ? { vinetas } : {}), ...(saldo !== undefined ? { saldo } : {}), ...(numeros?.length ? { numeros } : {}), ...(costoUnidadAntes !== undefined ? { costoUnidadAntes } : {}), ...(regulado !== undefined ? { regulado } : {}) } }));
        setBusc(null);
        setRes(null);
    };

    // El producto que se mandaría: lo elegido acá, o lo que llegó por código
    // de barras o por el diccionario. Un parecido NUNCA viaja sin confirmar,
    // por alto que sea: acierta 91.5 % y un inventario mal cargado no avisa.
    // La revisión lo devuelve como «sin producto elegido», que es lo que es.
    // Las presentaciones del producto que se va a cargar: las del ELEGIDO si
    // se eligió otro, si no las del propuesto.
    const vinetasDe = (r, i) => {
        const e = elegidos[claveDe(r, i)];
        if (e?.vinetas) return e.vinetas;
        return !e || e.product_id === r.producto_id ? (r.vinetas ?? []) : [];
    };
    // Un aprendido cuya concentración o tamaño no coincide con la factura
    // (`numeros_distintos`) tampoco viaja solo: hay que confirmarlo.
    const productoDe = (r, i) => productoDelRenglon(r, elegidos[claveDe(r, i)]);

    // Lotes en existencia de los productos de la factura: para avisar cuando la
    // viñeta que se carga va a convivir con otra (2026-12-08).
    const idsConLotes = (p?.renglones ?? []).map((r, i) => productoDe(r, i)).filter(Boolean)
        .map(Number).filter((n, k, a) => a.indexOf(n) === k).sort((a, b) => a - b).join(',');
    const [lotesEx, setLotesEx] = useState({});
    useEffect(() => {
        if (!idsConLotes) return undefined;
        let vivo = true;
        fetchLotesEnExistencia(idsConLotes.split(',').map(Number)).then(({ porProducto }) => { if (vivo) setLotesEx(porProducto); });
        return () => { vivo = false; };
    }, [idsConLotes]);

    const decisiones = () => Object.fromEntries(p.renglones.map((r, i) => [i, decisionDeRenglon(ajustes[i], productoDe(r, i), r)]));

    const bonificacion = bonificacionDeCarga(uso === 'venta' ? p?.bonificacion_sugerida : null, bonif);
    const recibidasBonif = unidadesRecibidas(p?.bonificacion_sugerida, bonif);
    const ponerBonif = (campo, v) => { setBonif(b => ({ ...b, [campo]: v })); setRes(null); };
    // Lo que se revisa y lo que se manda es esta MISMA firma.
    const firmaActual = () => JSON.stringify({ uso, renglones: decisiones(), diasCredito: dias === '' ? null : Number(dias), particionFirma: p?.particion_firma ?? '', sinNotaDescuento: sinNota, notaProducto, bonificacionFaltante: bonificacion.carga });

    // Manda EXACTAMENTE lo revisado: la función lo vuelve a armar y se niega si
    // algo cambió, así que acá se le pasan las mismas decisiones.
    const enviar = async () => {
        setEnv(true); setError('');
        const rev = JSON.parse(resultado.firma);
        const { resultado: r, error: e } = await enviarCarga({
            documentId: doc.document_id ?? null, manualId: doc.manual_id ?? null, cargaId: resultado.carga_id, ...rev,
        });
        setEnv(false); setConf(false);
        if (r?.enviada) {
            for (const [i, x] of Object.entries(rev.renglones ?? {})) {
                if (!(x.venta > 0)) continue;
                const x0 = (resultado?.revision?.renglones ?? []).find(y => y.renglon === Number(i));
                const ant = x0?.venta_anterior ?? null;
                if (ant != null && Math.abs(ant - x.venta) < 0.005) continue;
                useStaff.getState().appendAuditLog('COMPRA_VINETA_CAMBIADA', String(x.product_id), {
                    documento: doc.document_id ?? null, papel: doc.manual_id ?? null, proveedor: doc.emisor_nombre,
                    producto: x0?.descripcion ?? null, antes: ant, ahora: x.venta,
                });
            }
        }
        // Entró: se cierra y lo dice un aviso (Bodega, 2026-11-05: quedarse en
        // el mismo documento después de cargarlo se leía como «volvió a
        // abrirse»). Si no se pudo confirmar o falló, el modal sigue abierto
        // con el detalle, que es donde hay que actuar.
        if (r?.enviada === true && !e) {
            // Vence en 6 meses o menos: se avisa a Bodega (usuario, 2026-11-17).
            const cortos = Object.entries(rev.renglones ?? {})
                .filter(([, x]) => !x.servicio && !x.erroneo && vencesDeDecision(x).some(v => venceCorto(v)))
                .map(([i, x]) => ({ nombre: p.renglones[Number(i)]?.descripcion ?? `Producto ${Number(i) + 1}`, vence: vencesDeDecision(x).sort()[0], cantidad: p.renglones[Number(i)]?.cantidad ?? null }));
            if (cortos.length) {
                notificarVenceCorto({
                    origen: 'compra', referencia: doc.document_id ?? `papel-${doc.manual_id}`,
                    detalle: doc.emisor_nombre, productos: cortos,
                }).then(({ error: errAviso }) => {
                    if (errAviso) useToastStore.getState().showToast('No se pudo avisar a Bodega', 'Hay productos que vencen en 6 meses o menos. Avísales tú.', 'warning');
                });
            }
            clearDraft(claveBorrador);
            useToastStore.getState().showToast('Compra cargada',
                `${doc.emisor_nombre} · ${formatMoney(doc.monto_total)} ${r.verificada ? 'entró a Bodega.' : 'se mandó a Bodega. Se confirma en unos minutos.'}`,
                'success');
            onCerrar();
            return;
        }
        setEnvio({ ...(r ?? {}), error: e });
        setRes(null);
    };

    const revisar = async (sinNotaAhora = sinNota, productoAhora = notaProducto) => {
        if (sinNotaAhora !== sinNota) setSinNota(sinNotaAhora);
        if (productoAhora !== notaProducto) setNotaProducto(productoAhora);
        setRev(true); setError(''); setRes(null); setEnvio(null);
        const firma = JSON.stringify({ ...JSON.parse(firmaActual()), sinNotaDescuento: sinNotaAhora, notaProducto: productoAhora });
        const { resultado: res, error: e } = await simularCarga({
            documentId: doc.document_id ?? null, manualId: doc.manual_id ?? null, ...JSON.parse(firma),
        });
        setRev(false);
        if (e) { setError(e); return; }
        // La firma viaja con el resultado: si mientras se revisaba la persona
        // cambió algo, la revisión que llega ya no es la de la pantalla.
        setRes({ ...res, firma });
        setUltimaRev({ ...res, firma });
    };

    // El aviso se cuenta ACÁ, con lo que la persona ya resolvió en pantalla
    // (lo confirmado y el lote/vencimiento tecleados). El `resumen` del
    // servidor es la foto de cuando se abrió: con él, dos renglones recién
    // confirmados seguían saliendo «por confirmar» junto a su sello verde.
    const estado = (p?.renglones ?? []).map((r, i) => faltaDelRenglon(r, ajustes[i], !!elegidos[claveDe(r, i)], elegidos[claveDe(r, i)]));
    const contar = (k) => estado.filter(e => e[k]).length;
    const resumen = p && {
        renglones: p.renglones.length,
        sin_producto: contar('sin_producto'), a_confirmar: contar('a_confirmar'),
        sin_lote: contar('sin_lote'), lote_codigo_barras: contar('lote_codigo_barras'),
        sin_vencimiento: contar('sin_vencimiento'),
        lotes_sin_cuadrar: contar('lotes_sin_cuadrar'),
    };
    const faltan = estado.filter(e => e.sin_producto || e.a_confirmar || e.sin_lote || e.lote_codigo_barras || e.sin_vencimiento || e.lotes_sin_cuadrar).length;
    const revision = resultado?.revision;
    // Si la nueva revisión falla o todavía no llega, se queda la nota anterior
    // (sin editar mientras revisa): el panel no se desmonta.
    const notaVisible = revision?.nota_descuento ?? (!resultado ? ultimaRev?.revision?.nota_descuento : null) ?? null;
    const revisionVigente = !!(p && resultado?.firma && resultado.firma === firmaActual());
    // Ya se mandó (o no se sabe): no se revisa ni se manda de nuevo desde acá.
    const yaMandada = envio?.enviada === true || envio?.enviada === null
        || ['enviando', 'sin_verificar', 'verificada'].includes(estadoCarga?.estado);
    const pendientesDeVence = (revision?.renglones ?? []).filter(x => x.vence_pendiente).length;
    // «Lista»: si al abrir no falta nada (todo emparejado con seguridad, lote y
    // vencimiento), se revisa sola — revisar sólo lee — y queda a un clic de
    // «Cargar en Bodega». Una vez por apertura: si la persona cambia algo,
    // vuelve a revisar ella.
    const autoRevisada = useRef(false);
    useEffect(() => {
        if (autoRevisada.current || !p || !puedeEditar || yaMandada || resultado || revisando) return;
        // Se revisa al abrir AUNQUE falten renglones por resolver (Bodega,
        // 2026-11-05): los que ya están confirmados muestran su costo y su
        // margen sin esperar a que se resuelva el resto.
        if (Object.keys(ajustes).length !== p.renglones.length) return;
        autoRevisada.current = true;
        revisar();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dispara una vez, cuando la propuesta está completa
    }, [p, faltan, ajustes, puedeEditar, yaMandada]);
    const lista = !!(p && faltan === 0 && !bonificacion.falta);
    // Lo que se muestra por renglón: la revisión vigente, o la última que llegó
    // para los renglones cuya decisión es la MISMA que se revisó.
    const decisionesAhora = p ? JSON.stringify({ uso, r: decisiones() }) : '';
    const bonifUnidades = bonificacion.carga?.unidades ?? 0;
    const entraComo = useMemo(() => {
        if (revision) return new Map((revision.renglones ?? []).map(x => [x.renglon, x]));
        if (!ultimaRev?.revision || !decisionesAhora) return new Map();
        const antes = JSON.parse(ultimaRev.firma), ahora = JSON.parse(decisionesAhora);
        if (antes.uso !== ahora.uso) return new Map();
        // La bonificación cambia el costo de TODOS: con otra cantidad, lo revisado no vale.
        if ((antes.bonificacionFaltante?.unidades ?? 0) !== bonifUnidades) return new Map();
        return new Map((ultimaRev.revision.renglones ?? [])
            .filter(x => JSON.stringify(antes.renglones?.[x.renglon]) === JSON.stringify(ahora.r?.[x.renglon]))
            .map(x => [x.renglon, x]));
    }, [revision, ultimaRev, decisionesAhora, bonifUnidades]);
    // El costo que trae ESTA factura contra el que tiene Bodega, y el margen
    // con el precio de venta actual (la misma regla del catálogo). Sale de la
    // revisión: `linea.compra` ya lleva el descuento y el reparto de regalos.
    const bonifSinResponder = !!bonificacion.falta;
    const costos = useMemo(() => {
        const m = new Map();
        if (bonifSinResponder) return m; // sin la bonificación el costo sale más alto del real
        for (const x of entraComo.values()) {
            const c = costoDeLaRevision(x);
            if (c) m.set(x.renglon, c);
        }
        return m;
    }, [entraComo, bonifSinResponder]);
    // Contestada la última pregunta se revisa sola; mientras quede otra, el
    // teclado pasa a la siguiente.
    const contesto = useRef(false);
    const elegirEntrada = (i, x) => { contesto.current = true; ajustar(i, 'presentacion', x); };
    useEffect(() => {
        if (!contesto.current || revisando) return;
        contesto.current = false;
        if ([...entraComo.values()].some(x => x.eleccion?.pregunta)) document.querySelector('[data-pregunta-de-precio]')?.focus();
        else revisar();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- sólo cuando cambia lo contestado
    }, [ajustes]);
    const subenDeCosto = [...costos.values()].filter(c => c.cambio != null && c.cambio >= 0.5).length;
    const bajanDeCosto = [...costos.values()].filter(c => c.cambio != null && c.cambio <= -0.5).length;
    const conMargenMalo = [...costos.values()].filter(c => c.alerta).length;

    return (
        <LiquidModal open onClose={() => !enviando && onCerrar()} maxWidth="max-w-6xl"
            ariaLabel={`Compra propuesta de ${doc.emisor_nombre}`}>
            <LiquidModal.Header icono={PackagePlus} tono="brand" titulo={doc.emisor_nombre} onClose={() => !enviando && onCerrar()}
                subtitulo={<>
                    {fmtFecha(doc.fecha_emision)} · {formatMoney(doc.monto_total)}
                    {resumen && ` · ${resumen.renglones} productos`}
                    {(() => {
                        // Lo que acaba de pasar en este modal manda sobre lo que trajo la lista.
                        const e = envio?.enviada === true ? (envio.verificada ? ESTADO_CARGA.verificada : ESTADO_CARGA.sin_verificar)
                            : envio?.enviada === null ? ESTADO_CARGA.sin_verificar
                            : estadoDeCarga(estadoCarga);
                        return <Badge variant={e.variant} size="sm" className="ml-2 align-middle">{e.label}</Badge>;
                    })()}
                </>} />

            <LiquidModal.Body>
                {error && <Notice variant="danger" icon={AlertTriangle}>{error}</Notice>}
                {pista?.compra && !envio?.enviada && !estadoCarga && (
                    <Notice variant="warning" icon={HelpCircle}>
                        <div className="flex items-center gap-3 flex-wrap">
                            <span className="flex-1 min-w-[16rem]">
                                <b>Parece que ya se cargó a mano</b> en {pista.compra.sucursal ?? 'otra sucursal'}:
                                compra del {fmtFecha(pista.compra.fecha)} por {formatMoney(pista.compra.total)},
                                número <span className="font-mono">{pista.compra.numero}</span>. Mismo proveedor y
                                mismo total, otro número. Si es la misma, no la cargues de nuevo.
                            </span>
                            {puedeEditar && (
                                <Button size="sm" loading={resolviendo}
                                    onClick={() => sacarDeLaLista('cargada_a_mano', pista.compra.id)}>
                                    Sí, es esa
                                </Button>
                            )}
                        </div>
                    </Notice>
                )}
                {pista?.nota_credito && !envio?.enviada && !estadoCarga && (
                    <Notice variant="warning" icon={HelpCircle}>
                        {Math.abs(Number(pista.nota_credito.total) - Number(doc.monto_total)) <= 0.02 ? (
                        <div className="flex items-center gap-3 flex-wrap">
                            <span className="flex-1 min-w-[16rem]">
                                <b>Parece anulada</b>: el proveedor emitió una nota de crédito del{' '}
                                {fmtFecha(pista.nota_credito.fecha)} por el mismo total ({formatMoney(pista.nota_credito.total)}).
                                Si la anuló, no se carga.
                            </span>
                            {puedeEditar && (
                                <Button size="sm" loading={resolviendo}
                                    onClick={() => sacarDeLaLista('anulada_nc')}>
                                    Sí, está anulada
                                </Button>
                            )}
                        </div>
                        ) : (
                            <>Esta factura tiene una <b>nota de crédito</b> del {fmtFecha(pista.nota_credito.fecha)} por{' '}
                            {formatMoney(pista.nota_credito.total)}: el proveedor devolvió o descontó una parte.</>
                        )}
                    </Notice>
                )}
                {!pista?.compra && pista?.gasto && !envio?.enviada && !estadoCarga && (
                    <Notice variant="info" icon={HelpCircle}>
                        El proveedor está clasificado como <b>{pista.gasto}</b>: parece un gasto y no
                        mercadería. Si no es para el inventario, quítala con «No es mercadería».
                    </Notice>
                )}
                {!p && !error && <p className="text-label text-content-3">Leyendo la factura…</p>}

                {p && (<>
                    {/* El encabezado: lo que iría en la parte de arriba del
                        formulario del otro sistema. */}
                    <div data-surface="card" className="p-4 mb-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <Dato titulo="Proveedor"        valor={p.encabezado.proveedor} />
                        <Dato titulo="Número"           valor={p.documento.codigo_generacion} mono />
                        <Dato titulo="Fecha de la factura" valor={fmtFecha(p.documento.fecha)} nota="con ésta entra a Bodega" />
                        <Dato titulo="Sello de MH" valor={(revision?.sello || p.documento.sello) ? 'Sí' : 'No lo trae'} />
                    </div>

                    {/* Una sola barra: qué se mira a la izquierda; cómo se carga a
                        la derecha (sólo tiene sentido mirando la carga). */}
                    <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
                        {papel ? <span /> : <SegmentedControl size="sm" label="Ver" value={vista} onChange={setVista} options={VISTAS} />}
                        {vista === 'carga' && (
                            <div className="flex flex-wrap items-end gap-3">
                                <SegmentedControl size="sm" label="La compra es" value={uso}
                                    onChange={(v) => { setUso(v); setRes(null); }} options={USOS} />
                                <div className="w-28">
                                    <PortalInput compact label="Días de crédito" type="number" min="0" value={dias}
                                        placeholder={p.encabezado.dias_credito != null ? String(p.encabezado.dias_credito) : '—'}
                                        onChange={e => { setDias(e.target.value); setRes(null); }} />
                                </div>
                            </div>
                        )}
                    </div>

                    {vista === 'documento' && !papel ? (
                        <div data-surface="card" className="h-[70vh] flex flex-col overflow-hidden">
                            <Suspense fallback={<p className="p-4 text-label text-content-3">Abriendo la factura…</p>}>
                                <VisorDte formData={{ document: {
                                    id: p.documento.id, json_path: p.documento.json_path, pdf_path: p.documento.pdf_path,
                                    fecha_emision: p.documento.fecha, codigo_generacion: p.documento.codigo_generacion,
                                    emisor_nombre: p.documento.emisor, tipo_dte: p.documento.tipo_dte,
                                } }} />
                            </Suspense>
                        </div>
                    ) : (<>
                    {/* Para qué es la compra. Consumo se registra igual en el
                        libro, pero como gasto y sin sumar existencias. */}
                    {uso === 'consumo' && (
                        <Notice variant="info" icon={HelpCircle}>
                            Se registra en el libro de compras como <b>gasto</b>. No suma existencias y cada producto
                            entra con su descripción. No se reparte a las sucursales.
                        </Notice>
                    )}

                    {envio && (envio.enviada === true ? (
                        <Notice variant={envio.verificada ? 'success' : 'warning'} icon={envio.verificada ? CheckCircle2 : AlertTriangle}>
                            <b>Cargada en Bodega{envio.erp_compra_id ? ` (compra ${envio.erp_compra_id})` : ''}.</b>{' '}
                            {envio.verificada
                                ? 'Se comprobó y cuadra producto por producto.'
                                : envio.comprobando
                                    ? 'Se está comprobando. En unos minutos queda revisada.'
                                    : <>Entró, pero al comprobarla algo no cuadró: {(envio.notas ?? []).join(' ')}</>}
                            {envio.reparto && (envio.reparto.enviando
                                ? <> Se está enviando a {envio.reparto.salas === 1 ? '1 sucursal' : `${envio.reparto.salas} sucursales`}. Lo reciben en Traslados → En camino.</>
                                : <> <b>No se envió a las sucursales.</b> La carga no se pudo comprobar. Envíalo a mano.</>)}
                            {envio.vencidos && (envio.vencidos.en_curso
                                ? <> Lo marcado como error se está pasando a Bodega de vencidos. Lo ves en la pestaña «Por error».</>
                                : <> <b>Lo marcado como error no se pasó a vencidos.</b> La carga no se pudo comprobar. Pásalo a mano.</>)}
                        </Notice>
                    ) : envio.enviada === false ? (
                        <Notice variant="danger" icon={AlertTriangle}>
                            <b>No entró.</b> {envio.error}
                        </Notice>
                    ) : (
                        <Notice variant="danger" icon={AlertTriangle}>
                            <b>No se sabe si entró.</b> {envio.error} No la mandes de nuevo. Avisa a Bodega para que la busque.
                        </Notice>
                    ))}

                    {revision && (revision.listo ? (
                        <Notice variant="success" icon={CheckCircle2}>
                            <b>Lista para cargar.</b> {revision.renglones.length} productos · total{' '}
                            {formatMoney(revision.total_armado)}, igual al de la factura.
                            {pendientesDeVence > 0 && (
                                <span className="block mt-1">
                                    {pendientesDeVence === 1 ? 'Un producto va' : `${pendientesDeVence} productos van`} sin
                                    vencimiento. Lo pone la sucursal que lo reciba.
                                </span>
                            )}
                            {(subenDeCosto > 0 || bajanDeCosto > 0 || conMargenMalo > 0) && (
                                <span className="block mt-1">
                                    {[
                                        subenDeCosto > 0 && `${subenDeCosto} ${subenDeCosto === 1 ? 'sube' : 'suben'} de costo`,
                                        bajanDeCosto > 0 && `${bajanDeCosto} ${bajanDeCosto === 1 ? 'baja' : 'bajan'} de costo`,
                                        conMargenMalo > 0 && `${conMargenMalo} con margen bajo o en pérdida: revisa el precio de venta`,
                                    ].filter(Boolean).join(' · ')}.
                                </span>
                            )}
                            {revision.regalos > 0 && (
                                <span className="block mt-1">
                                    Trae {revision.regalos === 1 ? 'un producto' : `${revision.regalos} productos`} de
                                    regalo. {revision.bonificados > 0
                                        ? 'Cada uno entra al costo de su mismo producto.'
                                        : 'Su costo se reparte entre todas las unidades.'}
                                </span>
                            )}
                            <span className="block text-micro mt-1">Todavía no se carga. Esto fue una revisión.</span>
                        </Notice>
                    ) : (
                        <Notice variant="warning" icon={AlertTriangle}>
                            <b>Antes de cargarla hay que resolver {revision.problemas.length === 1 ? 'esto' : `${revision.problemas.length} cosas`}:</b>
                            <ul className="list-disc pl-5 mt-1">
                                {revision.problemas.map((x, k) => (
                                    <li key={k}>
                                        {x.renglon != null ? `Producto ${x.renglon + 1}: ` : ''}{x.texto}
                                        {x.pistas?.length > 0 && (
                                            <>
                                                <span className="block mt-1 font-bold">Qué revisar:</span>
                                                <ul className="list-[circle] pl-5">
                                                    {x.pistas.map((t, j) => <li key={j}>{t}</li>)}
                                                </ul>
                                            </>
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </Notice>
                    ))}

                    <PreciosDeLaCarga precios={revision?.precios} />
                    {revision?.totales && <TotalesLadoALado t={revision.totales} conNota={!!revision.nota_descuento?.aplicada} />}
                    {/* Mientras se vuelve a revisar se queda la nota anterior: el panel no se
                        desmonta y no se pierden las regalías a medio escribir. */}
                    {notaVisible && (
                        <NotaDeDescuento nota={notaVisible} emisorNit={p.documento.emisor_nit}
                            puedeEditar={puedeEditar && !yaMandada && !revisando} sinNota={sinNota}
                            onSinNota={(v) => revisar(v)} onCambio={() => revisar()}
                            onProducto={(i) => revisar(sinNota, i)} />
                    )}

                    {uso === 'venta' && p.bonificacion_sugerida && (
                        <Notice variant="info" icon={PackagePlus}>
                            <div className="flex flex-col gap-2">
                                <span>{textoDeBonificacion(p.bonificacion_sugerida)}</span>
                                {puedeEditar && !yaMandada && (
                                    <SegmentedControl size="sm" label="¿Llegó completa?" value={bonif.estado}
                                        onChange={v => ponerBonif('estado', v)} options={BONIF_OPCIONES} />
                                )}
                                {['completa', 'pendiente', 'ninguna'].includes(bonif.estado) && (
                                    <div className="flex flex-wrap items-end gap-3">
                                        <PortalInput compact labelDenso label="Unidades del pedido" inputMode="numeric"
                                            value={totalDeBonificacion(p.bonificacion_sugerida, bonif)} disabled={!puedeEditar || yaMandada}
                                            onChange={e => ponerBonif('total', e.target.value.replace(/[^\d]/g, ''))} />
                                        {bonif.estado === 'pendiente' && (
                                            <PortalInput compact labelDenso label="Recibidas" inputMode="numeric" placeholder="0"
                                                value={bonif.recibidas} disabled={!puedeEditar || yaMandada}
                                                onChange={e => ponerBonif('recibidas', e.target.value.replace(/[^\d]/g, ''))} />
                                        )}
                                        {recibidasBonif > 0 && (
                                            <VencesDeLoRecibido unidades={recibidasBonif} valor={bonif} puedeEditar={puedeEditar && !yaMandada}
                                                onCambiar={v => { setBonif(v); setRes(null); }} />
                                        )}
                                    </div>
                                )}
                                {bonificacion.falta && <span className="font-bold text-warning-text">{bonificacion.falta}</span>}
                                {bonificacion.carga?.llegaron != null && (
                                    <span>Quedan por llegar <b>{bonificacion.carga.unidades - bonificacion.carga.llegaron}</b> unidades. Su vencimiento lo pones cuando lleguen.</span>
                                )}
                            </div>
                        </Notice>
                    )}

                    {/* Lo que hay que mirar antes de nada. */}
                    {!revision && uso === 'venta' && faltan > 0 && (
                        <Notice variant="warning" icon={AlertTriangle}>
                            <b>{faltan}</b> de {resumen.renglones} productos necesitan revisión:{' '}
                            {/* Sólo lo que de verdad falta. Enumerar las cuatro
                                categorías siempre —incluso en cero— hacía leer
                                «0 sin producto» como si fuera un hallazgo. */}
                            {[
                                [resumen.sin_producto,    'sin producto'],
                                [resumen.a_confirmar,     'con el producto por confirmar'],
                                [resumen.sin_lote,        'sin lote'],
                                [resumen.lote_codigo_barras, 'con el código de barras como lote'],
                                [resumen.sin_vencimiento, 'sin vencimiento'],
                                [resumen.lotes_sin_cuadrar, 'con los lotes sin cuadrar'],
                            ].filter(([n]) => n > 0).map(([n, texto], i, arr) => (
                                <span key={texto}>
                                    <b>{n}</b> {texto}{i < arr.length - 1 ? ' · ' : '.'}
                                </span>
                            ))}
                        </Notice>
                    )}
                    {uso === 'venta' && !papel && (
                        <PedirFechas documentId={doc.document_id} salas={salasReparto} puedeEditar={puedeEditar}
                            sinFecha={p.renglones.map((r, i) => ({ renglon: i, descripcion: r.descripcion, cantidad: r.cantidad }))
                                .filter(x => !ajustes[x.renglon]?.vence && !ajustes[x.renglon]?.erroneo && !ajustes[x.renglon]?.servicio)}
                            onFechas={usarFechas} />
                    )}
                    {uso === 'venta' && (() => {
                        const n = p.renglones.filter((r, i) => !ajustes[i]?.servicio && !ajustes[i]?.erroneo && vencesDeDecision(decisionDeRenglon(ajustes[i], null, r)).some(v => venceCorto(v))).length;
                        return n > 0 && (
                            <Notice variant="warning" icon={AlertTriangle}>
                                <b>{n === 1 ? 'Un producto vence' : `${n} productos vencen`} en 6 meses o menos.</b>{' '}
                                Al cargar la compra se le avisa a Bodega.
                            </Notice>
                        );
                    })()}
                    {!revision && uso === 'venta' && faltan === 0 && (
                        <Notice variant="success" icon={CheckCircle2}>
                            Los {resumen.renglones} productos están completos.
                        </Notice>
                    )}

                    <div className="flex flex-col gap-2 mt-3">
                        {p.renglones.map((r, i) => {
                            const k = claveDe(r, i);
                            const elegido = elegidos[k];
                            const o = ORIGEN[elegido ? 'aprendido' : r.match_origen] ?? null;
                            const Icono = o?.icon ?? HelpCircle;
                            const aj = ajustes[i] ?? ajusteInicial(r);
                            const conProducto = !!productoDe(r, i);
                            const factorCambio = !r.parte && conProducto && (r.llave || r.codigo_proveedor)
                                && Number(aj.factor) !== Number(elegido?.factor ?? r.factor_proveedor ?? 1);
                            const sim = entraComo.get(i);
                            const fCarga = Number(aj.factor) || 1;
                            const juicio = juzgarPresentacion({
                                tam: Number(r.tamano_factura) || null,
                                presentaciones: vinetasDe(r, i),
                                nombre: elegido?.nombre ?? r.producto,
                                factor: fCarga,
                                costoNuevoUnidad: Number(r.costo_neto) > 0 ? Number(r.costo_neto) / fCarga : null,
                                // El costo de antes lo trae la lectura de la factura (el navegador
                                // no puede leer el costo del catálogo); con otro producto elegido,
                                // el de ESE producto.
                                costoAntesUnidad: elegido && elegido.product_id !== r.producto_id
                                    ? (elegido.costoUnidadAntes ?? null)
                                    : (Number(r.costo_unidad_antes) > 0 ? Number(r.costo_unidad_antes) : null),
                            });
                            return (
                                <div key={`${r.codigo_proveedor}-${i}`} data-surface="card" className="p-4">
                                    {/* Encabezado: qué producto es y cuánto factura el proveedor. */}
                                    <div className="flex items-start gap-4">
                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-center gap-2 flex-wrap">
                                                <p className="text-body font-black text-content">
                                                    {uso === 'consumo' || aj.servicio ? textoDelRenglon(r.descripcion)
                                                        : aj.erroneo && !conProducto ? 'PRODUCTO ERRONEO DE PROVEEDOR'
                                                        : (elegido?.nombre ?? r.producto ?? 'Sin producto')}
                                                </p>
                                                {uso === 'venta' && !aj.servicio && o && (
                                                    <Badge variant={elegido ? 'success' : o.variant} size="sm">
                                                        <Icono size={11} className="mr-1 inline" />
                                                        {elegido ? 'Confirmado' : o.label}
                                                        {r.match_origen === 'parecido' && !elegido && r.match_similitud != null
                                                            && ` · ${Math.round(r.match_similitud * 100)}%`}
                                                    </Badge>
                                                )}
                                                {r.parte && <Badge variant="info" size="sm">Parte {r.parte.indice} de {r.parte.total}</Badge>}
                                            </div>
                                            {uso === 'venta' && !aj.servicio && (
                                                <p className="mt-0.5 text-caption text-content-3">En la factura: {textoDelRenglon(r.descripcion)}</p>
                                            )}
                                            {uso === 'venta' && !aj.servicio && !aj.erroneo && conProducto && (
                                                <PresentacionComparada tam={Number(r.tamano_factura) || null} juicio={juicio}
                                                    presentaciones={vinetasDe(r, i)} nombre={elegido?.nombre ?? r.producto} />
                                            )}
                                            {uso === 'venta' && !aj.servicio && !aj.erroneo && (() => {
                                                // Concentración o tamaño distinto entre la factura y el producto.
                                                const difs = elegido ? elegido.numeros : r.numeros_distintos;
                                                return difs?.length > 0 && (
                                                    <Notice variant="warning" icon={AlertTriangle} className="mt-2">
                                                        <b>¿Es el mismo producto?</b> {difs.join(' · ')}.
                                                        {!elegido && ' Confírmalo o elige el correcto.'}
                                                    </Notice>
                                                );
                                            })()}
                                            {uso === 'venta' && !aj.servicio && !aj.erroneo && (r.pack_por_confirmar || r.pack_nuevo) && (
                                                <PackPorConfirmar renglon={r} emisorNit={p.documento.emisor_nit} documentId={doc.document_id ?? null}
                                                    proveedor={doc.emisor_nombre} puedeEditar={puedeEditar && !yaMandada}
                                                    onCambio={() => setPartiendo(i)} onGuardado={cargar} />
                                            )}
                                            {uso === 'venta' && aj.servicio && (
                                                <p className="mt-0.5 text-caption text-content-2 font-bold">
                                                    Flete / servicio: suma al costo de la compra y a su total. No entra al inventario.
                                                </p>
                                            )}
                                            {uso === 'venta' && servicioDudoso(r, aj) && (
                                                <p className="mt-0.5 text-caption text-warning-text font-bold">
                                                    No parece un flete. Si es un producto, toca «Es un producto» para que sume existencia.
                                                </p>
                                            )}
                                            {uso === 'venta' && !aj.servicio && !aj.erroneo && !conProducto && !r.producto_id && (
                                                <p className="mt-1 text-caption text-warning-text font-bold">
                                                    No está en Bodega: ¿es nuevo, o es uno que ya tenemos con otro nombre? ¿O vino por error?
                                                </p>
                                            )}
                                            {uso === 'venta' && aj.erroneo && (
                                                <p className="mt-1 text-caption text-danger-text font-bold">
                                                    Error del proveedor: entra con la compra y pasa a Bodega de vencidos hasta que llegue la nota de crédito.
                                                </p>
                                            )}
                                            {uso === 'venta' && !aj.servicio && !aj.erroneo && (() => {
                                                const v = vencesDeDecision(decisionDeRenglon(aj, null, r)).sort()[0];
                                                return venceCorto(v) && (
                                                    <p className="mt-1 text-caption text-warning-text font-bold">
                                                        Vence en 6 meses o menos ({venceTexto(v)}).
                                                    </p>
                                                );
                                            })()}
                                        </div>
                                        <div className="text-right shrink-0">
                                            <p className="text-body font-black text-content tabular-nums">
                                                {r.cantidad} × {formatMoney(r.costo)}
                                            </p>
                                            <p className="text-caption text-content-3 tabular-nums">
                                                {formatMoney(Number(r.cantidad) * Number(r.costo))}
                                            </p>
                                        </div>
                                    </div>
                                    {uso === 'venta' && !aj.servicio && (
                                        <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.3fr)] gap-3 items-start">
                                            {r.parte ? <Dato titulo="Entran" valor={`${r.cantidad} unidades`} nota={`${r.parte.unidades} por cada una de la factura`} /> : <SeCargaComo r={r} aj={aj} puedeEditar={puedeEditar} juicio={juicio}
                                                presentaciones={[...new Map(vinetasDe(r, i).map(x => [x.factor, x])).values()]}
                                                onCargar={v => ajustarCarga(i, r, v)}
                                                recordar={factorCambio && puedeEditar && (Number.isInteger(Number(aj.factor)) || fraccionDelRenglon(r, aj.factor)) ? (() => {
                                                    // Guarda «cada una de este proveedor trae N» para que la
                                                    // próxima factura ya venga así. Sólo con un número parejo,
                                                    // y si Bodega no vende de a N, pregunta dos veces.
                                                    const raro = !tamanoAprendible(aj.factor, vinetasDe(r, i), r);
                                                    const guardar = () => { setDuda(null); confirmar(r, i, { id: productoDe(r, i), nombre: elegido?.nombre ?? r.producto }, { explicito: true }); };
                                                    if (duda === k) return (
                                                        <div className="flex flex-wrap items-center gap-2">
                                                            <span className="text-caption font-bold text-warning-text">
                                                                Bodega no vende de a {Number(aj.factor)}. ¿Seguro que cada una trae {Number(aj.factor)}?
                                                            </span>
                                                            <Button size="xs" variant="secondary" tone="warning" loading={guardando === k} onClick={guardar}>Sí, guardar</Button>
                                                            <Button size="xs" variant="ghost" onClick={() => setDuda(null)}>No</Button>
                                                        </div>
                                                    );
                                                    return (
                                                        <Button size="xs" variant="ghost" icon={BookMarked} loading={guardando === k}
                                                            onClick={() => (raro ? setDuda(k) : guardar())}>
                                                            Siempre así: {Number(aj.factor)} por cada una
                                                        </Button>
                                                    );
                                                })() : null} />}
                                            <PortalInput compact labelDenso label={llevaLote(r, elegido) ? 'Lote' : 'Lote (opcional)'} value={aj.lote}
                                                hasError={loteEsCodigoDeBarras(aj.lote)}
                                                errorMessage="Es el código de barras"
                                                onChange={e => ajustar(i, 'lote', e.target.value)} />
                                            <CampoMesAnio compact label="Vence" value={aj.vence} onChange={v => ajustar(i, 'vence', v)} />
                                            {(() => {
                                                const actual = vinetaActual(r, aj, sim, vinetasDe(r, i));
                                                const nueva = Number(aj.venta);
                                                const cambia = nueva > 0 && actual != null && Math.abs(nueva - actual) >= 0.005;
                                                return (
                                                    <div className="min-w-0">
                                                        <PortalInput compact labelDenso label="Regular" inputMode="decimal" prefix="$"
                                                            readOnly={!puedeEditar || aj.erroneo}
                                                            placeholder={actual != null ? actual.toFixed(2) : 'sin cambio'}
                                                            value={aj.venta ?? ''}
                                                            onChange={e => ajustar(i, 'venta', e.target.value.replace(/[^\d.]/g, ''))} />
                                                        {cambia && (
                                                            <p className={`mt-1 text-caption font-bold tabular-nums ${nueva > actual ? 'text-warning-text' : 'text-success-text'}`}>
                                                                {nueva > actual ? 'Sube' : 'Baja'} {Math.abs((nueva - actual) / actual * 100).toFixed(1)} % · antes {formatMoney(actual)}
                                                            </p>
                                                        )}
                                                        {(() => {
                                                            const av = avisoDeVinetas(lotesEx[productoDe(r, i)], { venta: aj.venta, factor: aj.factor, vence: aj.vence });
                                                            return av ? (
                                                                <div className="mt-1 text-caption text-warning-text tabular-nums" data-aviso="vinetas">
                                                                    <p className="font-bold">Van a convivir dos precios</p>
                                                                    {av.lineas.map(t => <p key={t}>{t}</p>)}
                                                                    <p className="font-bold">{av.cierre}</p>
                                                                </div>
                                                            ) : null;
                                                        })()}
                                                    </div>
                                                );
                                            })()}
                                            {!aj.erroneo && (
                                                <Llegaron puedeEditar={puedeEditar}
                                                    total={Number(aj.cargar ?? cargarDe(r, aj.factor)) || 0}
                                                    valor={aj.llegaron}
                                                    onChange={v => ajustar(i, 'llegaron', v)} />
                                            )}
                                        </div>
                                    )}
                                    {uso === 'venta' && !aj.servicio && !aj.erroneo && (
                                        <LotesDelRenglon r={r} aj={aj} puedeEditar={puedeEditar}
                                            vinetaDelRenglon={vinetaActual(r, aj, sim, vinetasDe(r, i))}
                                            onCambiar={l => ajustar(i, 'otrosLotes', l.length ? l : undefined)} />
                                    )}
                                    {uso === 'venta' && conProducto && !aj.erroneo && !aj.servicio && aj.vencidos && (
                                        <AVencidos valor={aj.vencidos} puedeEditar={puedeEditar}
                                            total={aj.llegaron !== '' && aj.llegaron != null
                                                ? Math.min(Number(aj.llegaron), Number(aj.cargar ?? cargarDe(r, aj.factor)) || 0)
                                                : Number(aj.cargar ?? cargarDe(r, aj.factor)) || 0}
                                            onChange={v => ajustar(i, 'vencidos', v)} />
                                    )}
                                    {uso === 'venta' && conProducto && !aj.erroneo && !aj.servicio && (
                                        <RepartoASalas salas={salasReparto} puedeEditar={puedeEditar}
                                            total={aj.llegaron !== '' && aj.llegaron != null
                                                ? Math.min(Number(aj.llegaron), Number(aj.cargar ?? cargarDe(r, aj.factor)) || 0)
                                                : Number(aj.cargar ?? cargarDe(r, aj.factor)) || 0}
                                            presentaciones={vinetasDe(r, i)}
                                            valor={aj.reparto} onChange={v => ajustar(i, 'reparto', v)} />
                                    )}
                                    {!aj.servicio && !aj.erroneo && <EntraEn sim={sim} puedeEditar={puedeEditar}
                                        onElegir={x => elegirEntrada(i, conEleccion(aj, productoDe(r, i), x))} />}
                                    {sim?.linea && !aj.servicio && <ComoEntra sim={sim} costo={costos.get(i)} />}
                                    {sim?.linea && puedeEditar && !aj.erroneo && !aj.servicio && costos.get(i)?.sugerida && !cantidadSospechosa(sim, costos.get(i)) && (
                                        <Notice variant="warning" icon={HelpCircle} className="mt-2">
                                            <span className="flex items-center gap-2 flex-wrap">
                                                <span className="flex-1 min-w-[14rem]">
                                                    El costo sube {costos.get(i).cambio.toFixed(1)} % y la viñeta sigue en {formatMoney(costos.get(i).ventaAntes)}.
                                                    ¿La caja trae precio nuevo? Con el mismo margen de antes ({Math.round(costos.get(i).margenAntes)} %)
                                                    sería <b>{formatMoney(costos.get(i).sugerida)}</b>.
                                                </span>
                                                <Button size="xs" onClick={() => ajustar(i, 'venta', costos.get(i).sugerida.toFixed(2))}>
                                                    Usar {formatMoney(costos.get(i).sugerida)}
                                                </Button>
                                            </span>
                                        </Notice>
                                    )}
                                    {uso === 'venta' && puedeEditar && conProducto && !aj.servicio && !aj.erroneo && (() => {
                                        // Saldo de recargas: el papel no dice cuántos dólares trae.
                                        const e = elegidos[k];
                                        const s = e && 'saldo' in e ? e.saldo : (e && e.product_id !== r.producto_id ? null : r.saldo_sugerido);
                                        if (!s || String(aj.cargar ?? '') === String(s.unidades)) return null;
                                        return (
                                            <Notice variant="info" icon={HelpCircle} className="mt-2">
                                                <span className="flex items-center gap-2 flex-wrap">
                                                    <span className="flex-1 min-w-[14rem]">
                                                        <b>Sugerencia.</b> Revisa que cuadre con la factura. El saldo se carga
                                                        en unidades de $1 y la factura no dice cuántos dólares trae.
                                                        Con lo pagado ({formatMoney(s.pagado)}) y el costo de la última compra
                                                        {s.de?.mismo_proveedor ? ' a este proveedor' : ` (${s.de?.proveedor ?? 'otro proveedor'})`}
                                                        {' '}({formatMoney(s.costo_referencia, { decimales: 4 })} por cada $1, {fmtFecha(s.de?.fecha)}),
                                                        serían <b>{s.unidades}</b>{s.exacto ? '' : ' aproximadamente'}.
                                                    </span>
                                                    <Button size="xs" onClick={() => ajustarCarga(i, r, String(s.unidades))}>
                                                        Usar {s.unidades}
                                                    </Button>
                                                </span>
                                            </Notice>
                                        );
                                    })()}
                                    {sim?.linea && puedeEditar && !aj.servicio && (() => {
                                        const sug = cantidadSospechosa(sim, costos.get(i));
                                        return sug && (
                                            <Notice variant="danger" icon={AlertTriangle} className="mt-2">
                                                <span className="flex items-center gap-2 flex-wrap">
                                                    <span className="flex-1 min-w-[14rem]">
                                                        El costo queda {sug.veces} veces {sug.sube ? 'más caro' : 'más barato'} que antes:
                                                        casi siempre es la cantidad. ¿Entran <b>{sug.unidades}</b> y no {sim.existencias}?
                                                    </span>
                                                    <Button size="xs" onClick={() => ajustarCarga(i, r, String(sug.unidades))}>
                                                        Cargar {sug.unidades}
                                                    </Button>
                                                </span>
                                            </Notice>
                                        );
                                    })()}
                                    {/* Acciones al pie, en una sola fila: antes competían con el
                                        nombre y el precio en el encabezado. */}
                                    {uso === 'venta' && puedeEditar && (
                                        <div className="mt-3 pt-3 border-t border-divider flex items-center gap-2 flex-wrap">
                                            {conProducto && !aj.erroneo && !aj.servicio && !aj.reparto && salasReparto.length > 0 && (
                                                <Button size="xs" variant="ghost" icon={Truck} onClick={() => {
                                                    // Por defecto, en la presentación en que se carga.
                                                    const f = Number(aj.factor) || 1;
                                                    ajustar(i, 'reparto', { por: presDelCatalogo(vinetasDe(r, i)).some(x => x.factor === f) ? f : 1 });
                                                }}>
                                                    Enviar a sucursales
                                                </Button>
                                            )}
                                            {!aj.erroneo && !aj.servicio && !aj.vencidos && puedeLlevarVariosLotes(r) && (aj.otrosLotes?.length ?? 0) < 11 && (
                                                <Button size="xs" variant="ghost" icon={Layers}
                                                    onClick={() => ajustar(i, 'otrosLotes', [...(aj.otrosLotes ?? []), { ...LOTE_VACIO }])}>
                                                    Otro lote
                                                </Button>
                                            )}
                                            {conProducto && !aj.erroneo && !aj.servicio && !aj.vencidos && !(hayVariosLotes(aj) && puedeLlevarVariosLotes(r)) && (
                                                <Button size="xs" variant="ghost" icon={Archive}
                                                    onClick={() => ajustar(i, 'vencidos', { modo: 'todo', unidades: '', motivo: '', detalle: '' })}>
                                                    A vencidos
                                                </Button>
                                            )}
                                            <div className="ml-auto flex items-center gap-2 flex-wrap justify-end">
                                                {!aj.servicio && r.producto_id && !elegido && (r.match_origen === 'parecido' || r.numeros_distintos?.length > 0) && (
                                                    <Button size="xs" loading={guardando === k}
                                                        onClick={() => confirmar(r, i, { id: r.producto_id, nombre: r.producto })}>
                                                        Es correcto
                                                    </Button>
                                                )}
                                                {!aj.servicio && !aj.erroneo && (r.parte?.llave || r.llave || r.codigo_proveedor) && (!r.parte || r.parte.indice === 1) && (
                                                    <Button size="xs" variant="ghost" icon={Split} onClick={() => setPartiendo(i)}>
                                                        {r.parte ? 'Cambiar separación' : 'Separar en productos'}
                                                    </Button>
                                                )}
                                                {/* También con el producto ya confirmado (2026-12-18): un renglón
                                                    confirmado MAL («Siempre así» con otro producto) no tenía cómo
                                                    decir «es nuevo», y «Es otro producto» sólo busca existentes.
                                                    Crear lo confirma con el nuevo y eso reemplaza la memoria de
                                                    ese código del proveedor (`confirmar_alias_producto` hace upsert). */}
                                                {!aj.servicio && !aj.erroneo && (
                                                    <Button size="xs" icon={PackagePlus} onClick={() => setCreando(i)}
                                                        variant={conProducto || (r.producto_id && r.match_origen === 'parecido') ? 'ghost' : 'primary'}>
                                                        Es nuevo
                                                    </Button>
                                                )}
                                                {!aj.servicio && !r.parte && (
                                                    <Button size="xs" variant="ghost" icon={Search} loading={guardando === k}
                                                        onClick={() => setBusc(buscando === k ? null : k)}>
                                                        {conProducto || r.producto_id ? 'Es otro producto' : 'Elegir producto'}
                                                    </Button>
                                                )}
                                                {!aj.servicio && (
                                                    <Button size="xs" variant={aj.erroneo ? 'secondary' : 'ghost'}
                                                        onClick={() => (aj.erroneo ? ajustar(i, 'erroneo', false)
                                                            : setConfErroneo({ i, nombre: elegido?.nombre ?? r.producto ?? r.descripcion }))}>
                                                        {aj.erroneo ? 'No es erróneo' : 'Producto erróneo'}
                                                    </Button>
                                                )}
                                                {!aj.erroneo && (
                                                    <Button size="xs" variant={aj.servicio ? 'secondary' : 'ghost'}
                                                        onClick={() => ajustar(i, 'servicio', !aj.servicio)}>
                                                        {aj.servicio ? 'Es un producto' : 'Es flete / servicio'}
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                    {buscando === k && (
                                        <BuscadorProducto
                                            onElegir={(prod) => confirmar(r, i, prod)}
                                            onCancelar={() => setBusc(null)} />
                                    )}
                                </div>
                            );
                        })}
                    </div>
                    </>)}
                </>)}
                {partiendo != null && p?.renglones[partiendo] && (() => {
                    const r = p.renglones[partiendo];
                    return (
                        <PartirRenglon renglon={r} llave={r.parte?.llave ?? r.llave ?? r.codigo_proveedor}
                            partesActuales={r.parte ? p.renglones.filter(x => x.parte?.llave === r.parte.llave) : []}
                            emisorNit={p.documento.emisor_nit} documentId={doc.document_id ?? null} proveedor={doc.emisor_nombre}
                            onCerrar={() => setPartiendo(null)}
                            onGuardado={() => { setPartiendo(null); cargar(); }} />
                    );
                })()}
                {creando != null && p && (
                    <NuevoProducto renglon={p.renglones[creando]} factor={ajustes[creando]?.factor}
                        documentId={doc.document_id ?? null} manualId={doc.manual_id ?? null}
                        onCerrar={() => setCreando(null)}
                        onUsar={async (producto) => {
                            const i = creando;
                            setCreando(null);
                            await confirmar(p.renglones[i], i, producto);
                        }}
                        onCreado={async (producto, notas) => {
                            const i = creando;
                            setCreando(null);
                            useStaff.getState().appendAuditLog('PRODUCTO_NUEVO_CREADO', String(producto.id), {
                                nombre: producto.nombre, documento: doc.document_id, notas,
                            });
                            await confirmar(p.renglones[i], i, producto);
                            if (notas.length) setError(`Se creó ${producto.nombre} (${producto.id}). Revisa sus datos: ${notas.join(' · ')}.`);
                        }} />
                )}
            </LiquidModal.Body>

            <LiquidModal.Footer>
                {saliendo ? (
                // Bodega lo confundió con «mandarla a una sucursal» (2026-11-05):
                // el rótulo viejo, «No va a Bodega», se leía como un destino.
                // Lo que hace es SACARLA de la lista sin cargar nada, y eso es
                // lo que tiene que decir antes del clic.
                <div className="flex flex-col gap-2 w-full">
                    <Notice variant="warning" icon={AlertTriangle}>
                        <b>Esta factura no entra a Bodega ni a ninguna sucursal.</b> Solo sale
                        de esta lista. Úsalo si es un gasto o servicio (luz, ferretería, papelería) o si ya se cargó.
                        <br />¿Querías mandar productos a una sucursal? Usa <b>«Enviar a sucursales»</b> en cada producto.
                    </Notice>
                    <div className="flex items-center gap-2 flex-wrap justify-end">
                        <Button size="sm" variant="primary" disabled={resolviendo} onClick={() => setSaliendo(false)}>No, volver</Button>
                        <Button size="sm" variant="secondary" loading={resolviendo}
                            onClick={() => sacarDeLaLista('no_va_a_bodega')}>Sí, quitar esta factura</Button>
                        <Button size="sm" variant="ghost" loading={resolviendo} disabled={!doc.emisor_nit}
                            onClick={() => setConfProv(true)}>Quitar todo lo de este proveedor</Button>
                    </div>
                </div>
                ) : (
                <div className="flex items-center gap-2 w-full flex-wrap">
                    {lista && revision?.listo && revisionVigente && !yaMandada ? (
                        <p className="text-label font-bold text-success-text flex-1 min-w-[12rem] flex items-center gap-1">
                            <CheckCircle2 size={14} className="shrink-0" /> Lista: todo emparejado y revisado. Sólo falta «Cargar en Bodega».
                        </p>
                    ) : (
                        <p className="text-micro text-content-3 flex-1 min-w-[12rem]">
                            «Revisar carga» compara la compra con la factura. Se registra solo con «Cargar en Bodega».
                        </p>
                    )}
                    {puedeEditar && !papel && !envio?.enviada && !estadoCarga && (
                        <Button size="sm" variant="ghost" onClick={() => setSaliendo(true)}>No es mercadería</Button>
                    )}
                    {puedeEditar && papel && !envio?.enviada && onCorregirPapel && (
                        <Button size="sm" variant="ghost" onClick={() => { clearDraft(claveBorrador); onCorregirPapel(); }}>Corregir factura</Button>
                    )}
                    <Button size="sm" variant="ghost" disabled={enviando} onClick={onCerrar}>Cerrar</Button>
                    {p && !yaMandada && (
                        <Button size="sm" variant="ghost" disabled={enviando || revisando}
                            title="Vuelve a traer los productos (costos y presentaciones) y rearma la propuesta. Lo que ya ajustaste se conserva."
                            onClick={cargar}>Actualizar productos</Button>
                    )}
                    {puedeEditar && p && !yaMandada && (
                        <Button size="sm" variant={revision?.listo && revisionVigente ? 'ghost' : 'primary'} loading={revisando}
                            disabled={enviando} onClick={() => revisar()}>Revisar carga</Button>
                    )}
                    {puedeEditar && !yaMandada && revision?.listo && revisionVigente && !bonificacion.falta && resultado?.carga_id && (
                        <Button size="sm" onClick={() => setConf(true)} disabled={revisando}>Cargar en Bodega</Button>
                    )}
                </div>
                )}
            </LiquidModal.Footer>
            <ConfirmModal isOpen={confProv} onClose={() => !resolviendo && setConfProv(false)}
                onConfirm={async () => { await sacarDeLaLista('proveedor_no_va'); setConfProv(false); }}
                isProcessing={resolviendo} isDestructive={false}
                title="¿Quitar todo lo de este proveedor?"
                message={`Las facturas de ${doc.emisor_nombre} salen de esta lista: las de hoy y todas las que lleguen después.`}
                confirmText="Sí, sacarlas" />
            <ConfirmModal isOpen={!!confErroneo} onClose={() => setConfErroneo(null)}
                onConfirm={() => { ajustar(confErroneo.i, 'erroneo', true); setConfErroneo(null); }}
                isDestructive={false}
                title="¿El proveedor lo mandó por error?"
                message={confErroneo ? `«${confErroneo.nombre}» entra con la compra y pasa a Bodega de vencidos hasta que llegue la nota de crédito. Márcalo sólo si NO es lo que pedimos.` : ''}
                confirmText="Sí, vino por error" />
            <ConfirmModal isOpen={confirmando} onClose={() => !enviando && setConf(false)} onConfirm={enviar}
                isProcessing={enviando} isDestructive={false}
                title="¿Cargar esta compra en Bodega?"
                message={`Se registra la compra de ${doc.emisor_nombre} por ${formatMoney(revision?.total_armado)} en Bodega. Solo se deshace anulando la compra.${avisoServicios ? ` ${avisoServicios}` : ''}`}
                confirmText="Sí, cargar" />
        </LiquidModal>
    );
}

/* Los totales de la factura contra los que se cargan, renglón por renglón,
   para confirmarlos a ojo aunque la revisión diga que cuadran. Una fila sin
   número en la carga (descuento, retención) es algo que la carga no lleva
   aparte: el descuento ya está dentro de cada costo. */
const FILAS_TOTALES = [
    ['gravada',    'Gravado (sin IVA)'],
    ['exenta',     'Exento / no sujeto'],
    ['descuento',  'Descuento'],
    ['iva',        'IVA 13 %'],
    ['percepcion', 'Percepción 1 %'],
    ['retencion',  'Retención'],
    ['total',      'Total'],
];
function TotalesLadoALado({ t, conNota = false }) {
    const filas = FILAS_TOTALES.filter(([k]) => Number(t.documento?.[k]) || Number(t.carga?.[k]) || k === 'total' || k === 'iva');
    // Cada fila es su propia grilla: así la raya del total cruza de lado a lado
    // en vez de cortarse por columna.
    const cols = 'grid grid-cols-[minmax(0,1fr)_6.5rem_6.5rem_1.5rem] items-center gap-x-4';
    return (
        <div data-surface="card" className="mt-3 px-4 py-3">
            <div className={`${cols} pb-1.5`}>
                <span className="text-caption font-black text-content-3 uppercase tracking-widest">Montos</span>
                <span className="text-caption font-black text-content-3 uppercase tracking-widest text-right">{conNota ? 'Factura − nota' : 'Factura'}</span>
                <span className="text-caption font-black text-content-3 uppercase tracking-widest text-right">Se carga</span>
                <span />
            </div>
            {filas.map(([k, rotulo]) => {
                const d = t.documento?.[k], c = t.carga?.[k];
                const comparable = d != null && c != null;
                const igual = comparable && Math.round(Math.abs(Number(d) - Number(c)) * 100) <= 5;
                const esTotal = k === 'total';
                return (
                    <div key={k} className={`${cols} tabular-nums ${esTotal ? 'mt-1.5 pt-2 border-t border-divider' : 'py-1'}`}>
                        <span className={`min-w-0 ${esTotal ? 'text-body font-black text-content' : 'text-label text-content-2'}`}>
                            {rotulo}
                            {k === 'descuento' && <span className="ml-2 text-micro text-content-3">ya va dentro de cada costo</span>}
                        </span>
                        <span className={`text-right ${esTotal ? 'text-body font-black text-content' : 'text-label text-content'}`}>
                            {d != null ? formatMoney(d) : '—'}
                        </span>
                        <span className={`text-right ${esTotal ? 'text-body font-black text-content' : 'text-label text-content'}`}>
                            {c != null ? formatMoney(c) : <span className="text-content-3">—</span>}
                        </span>
                        <span className="flex justify-end">
                            {comparable && (igual
                                ? <CheckCircle2 size={15} className="text-success-text" aria-label="igual" />
                                : <AlertTriangle size={15} className="text-danger-text" aria-label={`diferencia ${formatMoney(Number(c) - Number(d))}`} />)}
                        </span>
                    </div>
                );
            })}
            {filas.some(([k]) => t.documento?.[k] != null && t.carga?.[k] != null
                && Math.round(Math.abs(Number(t.documento[k]) - Number(t.carga[k])) * 100) > 5) && (
                <p className="mt-2 text-micro text-danger-text">Hay montos que no coinciden con la factura: revísalos antes de cargar.</p>
            )}
        </div>
    );
}

/* Cómo entra un renglón a Bodega, después de revisar: en qué presentación,
   cuántas unidades, el costo contra el anterior y el margen con el precio de
   hoy. Cuatro datos en fila, cada uno con su rótulo, en vez de un párrafo. */
/**
 * Facturas sin vencimiento (Sarita): la mercadería llegó a una sala y la
 * factura a Bodega. Bodega le pide las fechas a esa sala; la sala contesta en
 * Traslados y las fechas llenan los renglones vacíos solas (usuario,
 * 2026-10-30: «que bodega pueda solicitar a la sucursal, son para estos casos»).
 */
function PedirFechas({ documentId, sinFecha, salas, puedeEditar, onFechas }) {
    const [pedidos, setPedidos] = useState(null);
    const [sala, setSala] = useState('');
    const [ocupado, setOcupado] = useState(false);
    const [error, setError] = useState('');

    const cargar = useCallback(async () => {
        const { pedidos: p, error: e } = await fetchPedidosDeVence();
        if (e) setError(e);
        setPedidos(p.filter(x => x.document_id === documentId && x.estado !== 'cancelado'));
    }, [documentId]);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- carga inicial de datos
    useEffect(() => { cargar(); }, [cargar]);

    const vivo = (pedidos ?? []).find(x => x.estado === 'pendiente');
    const contestado = (pedidos ?? []).find(x => x.estado === 'respondido');
    useEffect(() => { if (contestado?.respuestas) onFechas(contestado.respuestas); }, [contestado, onFechas]);

    const pedir = async () => {
        setOcupado(true); setError('');
        const { error: e } = await pedirVencesASala(documentId, sala, sinFecha);
        setOcupado(false);
        if (e) { setError(e); return; }
        cargar();
    };
    const cancelar = async () => {
        setOcupado(true); setError('');
        const { error: e } = await cancelarPedidoDeVence(vivo.id);
        setOcupado(false);
        if (e) setError(e);
        cargar();
    };

    if (!pedidos) return null;
    if (vivo) {
        return (
            <Notice variant="info" icon={CalendarRange}>
                <b>Fechas pedidas a {vivo.sala}</b> ({(vivo.renglones ?? []).length} productos), esperando respuesta.
                Cuando conteste, se llenan solas.
                <span className="flex items-center gap-2 mt-1 text-micro">
                    <AvatarConEstado emp={{ id: vivo.pedido_por, name: vivo.pedido_nombre }} px={20} marco="" />
                    {shortEmployeeName(vivo.pedido_nombre)}
                    {puedeEditar && <Button size="xs" variant="ghost" loading={ocupado} onClick={cancelar}>Cancelar pedido</Button>}
                </span>
                {error && <Notice variant="danger">{error}</Notice>}
            </Notice>
        );
    }
    return (
        <>
            {contestado && (
                <Notice variant="success" icon={CheckCircle2}>
                    <b>{contestado.sala} contestó las fechas</b> y ya están puestas en los productos.
                    <span className="flex items-center gap-2 mt-1 text-micro">
                        <AvatarConEstado emp={{ id: contestado.respondido_por, name: contestado.respondido_nombre }} px={20} marco="" />
                        {shortEmployeeName(contestado.respondido_nombre)}
                    </span>
                </Notice>
            )}
            {sinFecha.length > 0 && puedeEditar && (
                <Notice variant="warning" icon={CalendarRange}>
                    <b>{sinFecha.length === 1 ? 'Un producto no trae' : `${sinFecha.length} productos no traen`} fecha de vencimiento.</b>{' '}
                    Si la mercadería llegó a una sucursal, pídele las fechas:
                    <span className="flex items-center gap-2 mt-2 flex-wrap">
                        <span className="w-[12rem]">
                            <LiquidSelect value={sala} onChange={v => setSala(v || '')} placeholder="¿Qué sucursal la recibió?"
                                options={salas.map(b => ({ value: String(b.id), label: b.name }))} compact />
                        </span>
                        <Button size="sm" icon={CalendarRange} disabled={!sala || ocupado} loading={ocupado} onClick={pedir}>
                            Pedir fechas
                        </Button>
                    </span>
                    {error && <Notice variant="danger" className="mt-1">{error}</Notice>}
                </Notice>
            )}
        </>
    );
}

/**
 * ¿Se envía parte de este renglón a otras salas? (usuario, 2026-10-30). Se
 * escribe en la presentación que se elija (por defecto, la que se carga: 2 cajas
 * de TRAMACET mandaban 2 unidades, 2026-11-07) y viaja en unidades; nunca más
 * de lo que entra, y si se envía menos se dice cuánto queda en Bodega.
 */
/**
 * «A vencidos» (Bodega, 2026-11-05): el producto es el correcto, entra con su
 * nombre, y todas o algunas unidades pasan al área de vencidos de Bodega al
 * cargar — se devuelve, viene corto de vencimiento, llegó dañado. El motivo es
 * obligatorio: es lo que después decide qué se hace con esas unidades.
 */
function AVencidos({ valor, total, onChange, puedeEditar }) {
    const poner = (k, v) => onChange({ ...valor, [k]: v });
    const n = Number(valor.unidades);
    const algunas = valor.modo === 'algunas';
    const aviso = algunas && valor.unidades !== '' && (!Number.isInteger(n) || n < 1 || n > total)
        ? `Tiene que ser un número entero entre 1 y ${total}.` : null;
    return (
        <div className="mt-3 pt-3 border-t border-divider">
            <div className="flex items-center justify-between gap-2 mb-2">
                <p className="text-caption font-black text-content-3 uppercase tracking-widest flex items-center gap-1">
                    <Archive size={12} /> A vencidos de Bodega
                </p>
                {puedeEditar && (
                    <Button size="xs" variant="ghost" onClick={() => onChange(null)}>Quitar</Button>
                )}
            </div>
            <div className="grid gap-3 sm:grid-cols-[auto_minmax(0,10rem)_minmax(0,1fr)] items-end">
                <SegmentedControl size="sm" label="¿Cuántas?" value={valor.modo}
                    onChange={(v) => poner('modo', v)}
                    options={[{ value: 'todo', label: `Todas (${total})` }, { value: 'algunas', label: 'Algunas' }]} />
                {algunas ? (
                    <PortalInput compact label="Unidades" type="number" min="1" max={total} value={valor.unidades}
                        placeholder={`de ${total}`} onChange={(e) => poner('unidades', e.target.value)} />
                ) : <span className="hidden sm:block" />}
                <div className="flex flex-col">
                    <span className={rotuloCampo('text-content-3', { denso: true })}>Motivo</span>
                    <LiquidSelect compact placeholder="¿Por qué va a vencidos?" value={valor.motivo || ''} clearable={false}
                        options={MOTIVOS_VENCIDOS} onChange={(v) => poner('motivo', v || '')} />
                </div>
            </div>
            {valor.motivo === 'otro' && (
                <div className="mt-2">
                    <PortalInput compact label="¿Cuál?" value={valor.detalle} maxLength={200}
                        placeholder="Escribe el motivo" onChange={(e) => poner('detalle', e.target.value)} />
                </div>
            )}
            {aviso && <Notice variant="danger" className="mt-1">{aviso}</Notice>}
            <p className="mt-2 text-caption text-content-3">
                Se carga con su nombre y, al terminar, {algunas && n > 0 ? `${n} ${n === 1 ? 'unidad pasa' : 'unidades pasan'}` : 'todas pasan'} al
                área de vencidos de Bodega. Queda en «Productos erróneos» con su motivo.
            </p>
        </div>
    );
}

function RepartoASalas({ salas, total, valor, presentaciones, onChange, puedeEditar }) {
    // El botón para abrirlo vive al pie de la tarjeta, con las demás acciones.
    if (!valor) return null;
    const pres = presDelCatalogo(presentaciones);
    const por = Number(valor.por) || 1;
    const cuantas = Object.entries(valor).filter(([b]) => b !== 'por')
        .reduce((t, [, v]) => t + (Number(v) || 0), 0);
    const suma = cuantas * por;
    const quedan = total - suma;
    const elegida = pres.find(x => x.factor === por);
    const enPres = (n) => por > 1 && elegida ? `${n} × ${nombrePres(elegida)} = ${n * por} unidades` : `${n}`;
    return (
        <div className="mt-3 pt-3 border-t border-divider">
            <div className="flex items-center justify-between gap-2 flex-wrap">
                <p className="text-caption font-black text-content-3 uppercase tracking-widest flex items-center gap-1">
                    <Truck size={12} /> Enviar a sucursales
                </p>
                <div className="flex items-center gap-2">
                    {pres.length > 1 && (
                        <div className="w-44">
                            <LiquidSelect compact clearable={false} disabled={!puedeEditar} ariaLabel="Se envía en"
                                value={String(por)}
                                options={pres.map(x => ({ value: String(x.factor), label: nombrePres(x) }))}
                                onChange={v => v && onChange({ ...valor, por: Number(v) })} />
                        </div>
                    )}
                    {puedeEditar && (
                        <Button size="xs" variant="ghost" onClick={() => onChange(null)}>No enviar</Button>
                    )}
                </div>
            </div>
            <div className="mt-1 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                {salas.map(sala => (
                    <PortalInput key={sala.id} compact labelDenso label={sala.name} inputMode="numeric"
                        readOnly={!puedeEditar} placeholder="0"
                        value={valor[sala.id] ?? ''}
                        onChange={e => onChange({ ...valor, [sala.id]: String(e.target.value).replace(/[^\d]/g, '') })} />
                ))}
            </div>
            {suma > 0 && (
                <p className={`mt-1 text-micro font-bold tabular-nums ${quedan < 0 ? 'text-danger' : quedan > 0 ? 'text-warning' : 'text-content-2'}`}>
                    {quedan < 0 ? `Se envían ${enPres(cuantas)} y entran ${total}: no se puede enviar más de lo que entra.`
                        : quedan > 0 ? `Se envían ${enPres(cuantas)} · quedan ${quedan} unidades en Bodega.`
                        : `Se envían ${enPres(cuantas)}: no queda nada en Bodega.`}
                </p>
            )}
        </div>
    );
}

function SeCargaComo({ r, aj, presentaciones, juicio, puedeEditar, onCargar, recordar }) {
    const cant = Number(r.cantidad) || 0;
    const f = Number(aj.factor) || 0;
    const unidades = aj.cargar ?? cargarDe(r, aj.factor);
    // Una presentación con factor 0 es la copia del catálogo que no pudo
    // guardar el tamaño (saldo Tigo: «UNIDAD (0.25)» en una columna entera, y
    // la de 1 pisada por tener el mismo tipo). No se ofrece ni se juzga con
    // ella: la revisión lee las presentaciones reales del sistema.
    const pres = [...presentaciones].filter(x => x.factor > 0).sort((a, b) => a.factor - b.factor);
    const coincide = pres.some(x => x.factor === f);
    const [otra, setOtra] = useState(false);
    const abierta = otra || !coincide || pres.length === 0;
    const r3 = (n) => Math.round(n * 1000) / 1000;
    const nombreDe = (x) => x.nombre ?? (x.factor > 1 ? 'CAJA' : 'UNIDAD');
    const aviso = cargarAyuda(r, aj);
    return (
        <div className="min-w-0">
            <p className={rotuloCampo('text-content-3', { denso: true })}>Se carga como</p>
            {pres.length > 0 && (
                <LiquidSelect compact clearable={false} disabled={!puedeEditar} ariaLabel="Se carga como"
                    value={abierta ? OTRA : String(f)}
                    options={[
                        ...pres.map(x => ({ value: String(x.factor), label: `${r3(cant)} × ${nombreDe(x)} (${x.factor})` })),
                        { value: OTRA, label: 'Otra cantidad de unidades…' },
                    ]}
                    onChange={v => {
                        if (!v) return;
                        if (v === OTRA) { setOtra(true); return; }
                        setOtra(false);
                        onCargar(String(cant * Number(v)));
                    }} />
            )}
            {abierta && (
                <div className={pres.length > 0 ? 'mt-2' : ''}>
                    <PortalInput compact inputMode="numeric" readOnly={!puedeEditar}
                        aria-label="Unidades que entran" placeholder="Unidades que entran"
                        value={unidades} onChange={e => onCargar(e.target.value)} />
                </div>
            )}
            {/* Con «Otra cantidad» se valida contra las presentaciones del
                sistema, igual que al cargar (Bodega, 2026-11-05): escribir un
                número no sirve de nada si el producto no tiene cómo recibirlo.
                Entra en la presentación de ese tamaño, o suelto en la de 1
                unidad; si no tiene ninguna de las dos, se dice ANTES. */}
            {(() => {
                const u = Number(unidades) || 0;
                if (!abierta || pres.length === 0) {
                    return (
                        <>
                            <p className="mt-1 text-caption text-content-2 tabular-nums">
                                Entran <b className="text-content">{u}</b> {u === 1 ? 'unidad' : 'unidades'}
                                {f > 1 && Number.isInteger(r3(f)) ? ` · ${r3(f)} por cada una` : ''}
                            </p>
                            {aviso && <p className="mt-0.5 text-caption font-bold text-warning-text">{aviso}</p>}
                        </>
                    );
                }
                if (!(u > 0)) return <p className="mt-1 text-caption text-content-3">Escribe cuántas unidades entran en total.</p>;
                // Mismo freno que el servidor (`lineaDelSobre`): cada una de la
                // factura trae un número ENTERO de unidades. Si llegó menos, eso
                // no se escribe acá —escondería el faltante en un costo inflado—:
                // va en «¿Llegó todo? → Faltó». La excepción: el proveedor
                // factura suelto lo que Bodega vende en paquete (100 tabletas =
                // 10 blísteres) y el costo lo confirma (`fraccionDelRenglon`).
                const k = fraccionDelRenglon(r, f);
                const suelta1 = pres.find(x => x.factor === 1);
                if (k && suelta1) {
                    return (
                        <p className="mt-1 text-caption text-content-2 tabular-nums">
                            Entran <b className="text-content">{u} × {nombreDe(suelta1)}</b> · cada {k} de la factura hacen 1
                        </p>
                    );
                }
                if (!Number.isInteger(r3(f))) {
                    const abajo = Math.floor(f) * cant, arriba = Math.ceil(f) * cant;
                    return (
                        <p className="mt-1 text-caption font-bold text-danger-text tabular-nums">
                            {u < cant
                                ? `La factura cobra ${r3(cant)}: se cargan las ${r3(cant)}. Si llegaron ${u}, márcalo en «¿Llegó todo? → Faltó».`
                                : `${u} no se reparte entre las ${r3(cant)} de la factura (saldrían ${Math.round(f * 100) / 100} por cada una). Tiene que ser múltiplo de ${r3(cant)}: ${abajo > 0 ? `${abajo} o ` : ''}${arriba}.`}
                        </p>
                    );
                }
                const exacta = pres.find(x => x.factor === r3(f));
                const suelta = pres.find(x => x.factor === 1);
                if (exacta) {
                    return (
                        <p className="mt-1 text-caption text-content-2 tabular-nums">
                            Entra como <b className="text-content">{r3(cant)} × {nombreDe(exacta)} ({exacta.factor})</b> · {u} unidades
                        </p>
                    );
                }
                if (suelta) {
                    return (
                        <p className="mt-1 text-caption text-content-2 tabular-nums">
                            Entran <b className="text-content">{u} × {nombreDe(suelta)}</b> · {r3(f)} por cada una de la factura
                        </p>
                    );
                }
                return (
                    <p className="mt-1 text-caption font-bold text-danger-text">
                        No se puede cargar así. Este producto solo se vende como{' '}
                        {pres.map(x => `${nombreDe(x)} (${x.factor})`).join(', ')}, y {u} unidades no caben en ninguna.
                        Elige una de la lista o pide que creen la presentación de 1 unidad.
                    </p>
                );
            })()}
            {(() => {
                // El tamaño elegido contra lo que dice la factura y lo que vende
                // Bodega: 140 por caja cuando la factura dice 100 (RINOKEM).
                const tam = Number(r.tamano_factura) || null;
                const fr = r3(f);
                if (!(fr > 1)) return null;
                // Sólo si el juicio de la presentación no lo descartó: VALPAKINE
                // va de a 4 blísteres por caja de 40 tabletas, y está bien.
                if (tam && fr !== tam && juicio?.aviso) {
                    return <p className="mt-0.5 text-caption font-bold text-warning-text">Ojo: la factura dice caja de {tam}, y aquí van {fr} por cada una.</p>;
                }
                if (!tam && pres.length > 0 && !pres.some(x => x.factor === fr)) {
                    return <p className="mt-0.5 text-caption font-bold text-warning-text">Ojo: Bodega no vende de a {fr}. Revisa que cada una de la factura traiga {fr}.</p>;
                }
                return null;
            })()}
            {recordar && <div className="mt-1">{recordar}</div>}
        </div>
    );
}

/* Lo que dice la factura de la presentación, al lado de lo que vende Bodega.
 * Si la caja cambió de tamaño, lo dice y sugiere qué crear (2026-11-06). */
function PresentacionComparada({ tam, presentaciones, nombre, juicio }) {
    const pres = presDelCatalogo(presentaciones);
    if (!pres.length) return null;
    // Quién decide si cambió: `juzgarPresentacion` (el costo, y si no hay, el
    // nombre). Las alarmas falsas de «x 40» contra «CAJA (4)» salían de acá.
    const cambio = !!juicio?.aviso;
    const confirmado = juicio?.aviso === 'confirmado';
    const nuevo = cambio ? nombreConTamano(nombre, tam) : null;
    return (
        <>
            <p className="mt-0.5 text-caption text-content-3">
                {tam ? <>La factura trae <b className="text-content-2">caja de {tam}</b> · </> : null}
                En Bodega: {pres.map(nombrePres).join(', ')}
            </p>
            {cambio && (
                <Notice variant="warning" icon={AlertTriangle} className="mt-2">
                    {confirmado ? (
                        <><b>Cambió la presentación.</b> La factura trae caja de {tam}, no de {juicio.tamanoBodega}. Cargada así, cada
                        unidad queda {Math.round(Math.abs(juicio.sube))} % más {juicio.sube > 0 ? 'cara' : 'barata'}, justo lo que da {tam} ÷ {juicio.tamanoBodega}.</>
                    ) : (
                        <><b>¿Cambió la presentación?</b> La factura trae caja de {tam} y Bodega no la tiene.</>
                    )}
                    {' '}Si es así, hay que crear la presentación de {tam}
                    {nuevo ? <> y cambiar el nombre del producto a <b>«{nuevo}»</b></> : null}.
                    {pres.some(x => x.factor === 1) ? ' Mientras tanto entra en unidades.' : ''}
                </Notice>
            )}
        </>
    );
}

/* En qué presentación entra, y por qué. Después de elegir otra se revisa de nuevo. */
function EntraEn({ sim, puedeEditar, onElegir }) {
    const e = entraEn(sim);
    if (!e) return null;
    if (e.pregunta) {
        const contestar = queda => puedeEditar && onElegir({ precio: e.pregunta.precio, queda });
        // S y N contestan; Enter solo no, para que un lector de códigos no decida.
        const tecla = ev => {
            const k = ev.key.toLowerCase();
            if (ev.ctrlKey || ev.metaKey || ev.altKey || (k !== 's' && k !== 'n')) return;
            ev.preventDefault();
            contestar(k === 's');
        };
        return (
            <div role="group" tabIndex={-1} data-pregunta-de-precio aria-label={e.motivo} onKeyDown={tecla}
                className="mt-3 pt-3 border-t border-divider flex flex-wrap items-center gap-x-4 gap-y-2 outline-none">
                <p className="min-w-[14rem] flex-1 text-body font-bold text-content">{e.motivo}</p>
                <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" disabled={!puedeEditar} title="Tecla S" onClick={() => contestar(true)}>Sí, o algunas</Button>
                    <Button size="sm" variant="secondary" disabled={!puedeEditar} title="Tecla N" onClick={() => contestar(false)}>No, ninguna</Button>
                </div>
            </div>
        );
    }
    return (
        <div className="mt-3 pt-3 border-t border-divider grid gap-x-4 gap-y-1.5 sm:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] sm:items-end">
            <div className="min-w-0">
                <p className={rotuloCampo('text-content-3', { denso: true })}>Entra en</p>
                <LiquidSelect compact clearable={false} disabled={!puedeEditar} ariaLabel="Presentación en que entra"
                    placeholder="Elige la presentación" value={e.valor} options={e.opciones}
                    onChange={v => { if (v && v !== e.valor) onElegir({ id: v }); }} />
            </div>
            <p className="text-label font-bold sm:pb-1.5 text-content-2">{e.motivo}</p>
        </div>
    );
}

function ComoEntra({ sim, costo }) {
    const cambio = costo?.cambio;
    const parejo = cambio == null || Math.abs(cambio) < 0.5;
    const notaCosto = costo?.antes == null ? 'sin costo anterior'
        : parejo ? 'igual que antes'
        : `${cambio > 0 ? 'sube' : 'baja'} ${Math.abs(cambio).toFixed(1)} % · antes ${formatMoney(costo.antes, { decimales: 4 })}`;
    // Sin «Se carga como»: ya lo dice el campo de arriba. Acá va lo que resulta
    // de cargar: cuánto entra, a qué costo y con qué margen.
    return (
        <div className="mt-3 pt-3 border-t border-divider grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-3">
            <Dato titulo="Entran al inventario" valor={`${sim.existencias} unidades`}
                nota={sim.vence_pendiente ? 'el vencimiento lo pone la sucursal' : null} />
            {costo && (
                <div className="min-w-0">
                    <p className="text-caption font-black text-content-3 uppercase tracking-widest">Costo por unidad</p>
                    <p className="text-body font-bold text-content tabular-nums">{formatMoney(costo.nuevo, { decimales: 4 })}</p>
                    <p className={`text-caption tabular-nums truncate ${parejo ? 'text-content-3' : cambio > 0 ? 'text-warning-text' : 'text-success-text'}`}>
                        {notaCosto}
                    </p>
                </div>
            )}
            {costo && (
                <div className="min-w-0">
                    <p className="text-caption font-black text-content-3 uppercase tracking-widest">Precio regular</p>
                    <p className="text-body font-bold text-content tabular-nums">
                        {formatMoney(costo.venta)}
                        {costo.ventaAntes > 0 && Math.abs(costo.venta - costo.ventaAntes) >= 0.005 && (
                            <span className="ml-1 text-caption font-bold text-warning-text">antes {formatMoney(costo.ventaAntes)}</span>
                        )}
                    </p>
                    <p className="text-caption text-content-3 tabular-nums flex items-center gap-1">
                        {costo.margen != null ? `margen ${Math.round(costo.margen)} %` : 'sin margen'}
                        {costo.alerta && <Badge variant={costo.alerta.variante} size="sm">{costo.alerta.label}</Badge>}
                    </p>
                </div>
            )}
        </div>
    );
}

function Dato({ titulo, valor, nota, mono }) {
    return (
        <div className="min-w-0">
            <p className="text-caption font-black text-content-3 uppercase tracking-widest">{titulo}</p>
            <p className={`text-content truncate ${mono ? 'font-mono text-micro' : 'text-body font-bold'}`}>
                {valor ?? '—'}
            </p>
            {nota && <p className="text-caption text-content-3 truncate">{nota}</p>}
        </div>
    );
}

/* ─── Todo lo que hay por confirmar, en una sola lista ─────────────────────── */
//
// La otra pestaña se recorre documento por documento, que es lo correcto para
// cargar una factura pero pésimo para sembrar el diccionario: la misma pregunta
// —«¿qué producto es el código 21AG de GAMMA?»— vuelve a aparecer en cada
// factura de ese proveedor. Acá la pregunta aparece **una vez**, con cuánto
// destraba, y la respuesta vale para todas.
//
// Por eso la lista se ordena por peso y no por fecha: responder las primeras
// diez resuelve muchísimos más renglones que responder diez cualesquiera.
