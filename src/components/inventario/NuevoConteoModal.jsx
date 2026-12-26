import React, { useState, useEffect, useMemo } from 'react';
import Button from '../common/Button';
import Badge from '../common/Badge';
import { ClipboardCheck, X, Check, Building2, FlaskConical, ShieldAlert, ListChecks, Search, Repeat, Layers, Hash, Printer, Radio, Wrench, Eye, ListTodo, Package } from 'lucide-react';
import LiquidModal from '../common/LiquidModal';
import PieDeModal from '../common/PieDeModal';
import AvisoDeFalta from '../common/AvisoDeFalta';
import { irAlCampo } from '../../plataforma/irAlCampo';
import LiquidSelect from '../common/LiquidSelect';
import { useStaffStore } from '@nucleo/store/staffStore';
import { useAuth } from '@nucleo/context/AuthContext';
import { useToastStore } from '@nucleo/store/toastStore';
import { fetchLaboratoriosBasic } from '@nucleo/data/laboratorios';
import { searchActiveProductsForConteo, fetchBranchIdsConInventario } from '@nucleo/data/conteoInventario';
import { TAMANOS_DE_CONTEO_CORTO, useConteoCorto } from '@nucleo/hooks/useConteoCorto';
import { formatMoney } from '@nucleo/utils/formatNumber';
import FotoMiniatura from '../common/FotoMiniatura';
import IconoEnCaja from '../common/IconoEnCaja';
import SegmentedControl from '../common/SegmentedControl';
import PortalInput from '../common/PortalInput';
import Notice from '../common/Notice';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import {
    ALCANCES_DE_CONTEO, MODOS_DE_CONTEO, FUENTES_DE_CONTEO, TAMANO_CICLICO_DEFAULT,
    SEGMENTO_DE_MUESTRA_LABEL, SEGMENTO_DE_MUESTRA_ORDEN, pedidoDeConteo,
} from '@nucleo/utils/conteoDeInventario';

import TituloDeSeccion from '../common/TituloDeSeccion';
import { LoadingState } from '../common/StateViews';
// Etiquetas de UNA línea: en `layout="block"` la píldora es de alto fijo (h-11),
// así que un label que envuelve no crece — se desborda. Van en text-caption
// uppercase con tracking-widest, que ensancha mucho: lo que en prosa parece
// corto acá ocupa el doble. El paréntesis explicativo se movió al aviso.
// Los ejes del conteo y su filtro: núcleo (`conteoDeInventario`), los mismos de la app.
const ICONO_DE_ALCANCE = { CORTO: ListTodo, CICLICO: Repeat, TOTAL: ListChecks, LABORATORIO: FlaskConical, BAJO_RECETA: ShieldAlert, MANUAL: Search };
const SCOPE_OPTIONS = ALCANCES_DE_CONTEO.map((o) => ({ ...o, icon: ICONO_DE_ALCANCE[o.value] }));

// El detalle del renglón es un eje APARTE del alcance: se puede querer un
// cíclico sencillo o un total por lote. Por eso son dos controles y no siete
// opciones de alcance — mezclarlos obligaría a inventar "Total sencillo",
// "Cíclico sencillo", etc., que es la misma decisión escrita dos veces.
const MODO_OPTIONS = MODOS_DE_CONTEO.map((o) => ({ ...o, icon: o.value === 'LOTE' ? Layers : Hash }));

// Y un tercer eje: contra QUÉ existencia se compara lo que se cuenta. Hasta
// ahora había uno solo —el de la existencia del momento— y no se decía en
// ninguna parte, así que una venta hecha entre imprimir la hoja y teclearla
// aparecía como una diferencia del estante.
const FUENTE_OPTIONS = FUENTES_DE_CONTEO.map((o) => ({ ...o, icon: o.value === 'HOJA' ? Printer : Radio }));

// Qué pasa al aprobarlo (2026-11-05). «Ajusta el inventario» aplica las diferencias
// lote por lote —incluida la existencia sin lote asignado que se cuenta con su
// lote real—, y por eso sólo existe por lote y en vivo.
const CAJA_OPTIONS = [
    { value: 'NO', label: 'Sólo medir', icon: Eye },
    { value: 'SI', label: 'Ajusta la existencia', icon: Wrench },
];

const TAMANO_DEFAULT = TAMANO_CICLICO_DEFAULT;

// El reparto lo decide el servidor; acá solo se explica, para que quien arma el
// conteo sepa qué está pidiendo antes de pedirlo.
const SEGMENTO_LABEL = SEGMENTO_DE_MUESTRA_LABEL;
// El servidor devuelve un objeto JSON y su orden de claves es arbitrario — salía
// "B, C, Bajo Receta, A". Se muestran en el orden en que se sortean.
const SEGMENTO_ORDEN = SEGMENTO_DE_MUESTRA_ORDEN;

const islandClass = "bg-surface-card rounded-3xl p-4 md:p-5 border border-border-card shadow-[var(--shadow-glass-3)]";
const fieldLabel = "text-caption font-black uppercase tracking-widest text-content-3 ml-1 mb-1.5 flex items-center justify-between";
const reqBadge = <Badge variant="danger" uppercase={false}>Requerido</Badge>;

const AREA_TYPE_LABEL = { FARMACIA: 'Farmacias', BODEGA: 'Bodega', ADMINISTRATIVA: 'Administración', EXTERNA: 'Personal Externo' };
const TYPE_ORDER = ['FARMACIA', 'BODEGA', 'ADMINISTRATIVA', 'EXTERNA'];
// `conInventario` = ids mapeados al ERP. Mientras no hayan cargado se muestran
// todas: es preferible a que la lista aparezca vacía por un instante.
const buildBranchOpts = (branches, conInventario) => TYPE_ORDER.flatMap((type) => {
    const group = (branches || []).filter((b) => (b.type || 'FARMACIA') === type
        && (!conInventario || conInventario.has(String(b.id))));
    if (!group.length) return [];
    return [
        { value: `__header_${type}`, label: AREA_TYPE_LABEL[type], isSeparator: true },
        ...group.map((b) => ({ value: String(b.id), label: b.name })),
    ];
});

export default function NuevoConteoModal({ isOpen, onClose, onCreated }) {
    const { showToast } = useToastStore();
    const { user, hasPermission, getScope } = useAuth();
    const branches = useStaffStore((s) => s.branches);
    const crearConteoInventario = useStaffStore((s) => s.crearConteoInventario);
    const previewMuestraCiclica = useStaffStore((s) => s.previewMuestraCiclica);

    const isBranchScoped = getScope('conteo_inventario') !== 'ALL';

    const [branchId, setBranchId] = useState('');
    const [scopeType, setScopeType] = useState('TOTAL');
    const [modo, setModo] = useState('LOTE');
    const [fuenteSistema, setFuenteSistema] = useState('HOJA');
    const [aplicaEnCaja, setAplicaEnCaja] = useState(false);
    // Corregir la caja fija por lote y en vivo; elegir otra cosa la apaga.
    const elegirCaja = (v) => {
        const si = v === 'SI';
        setAplicaEnCaja(si);
        if (si) { setModo('LOTE'); setFuenteSistema('VIVO'); }
    };
    const elegirModo = (v) => { setModo(v); if (v !== 'LOTE') setAplicaEnCaja(false); };
    const elegirFuente = (v) => { setFuenteSistema(v); if (v !== 'VIVO') setAplicaEnCaja(false); };
    const [laboratorioId, setLaboratorioId] = useState('');
    const [laboratorios, setLaboratorios] = useState([]);
    const [manualResults, setManualResults] = useState([]);
    const [sonParecidos, setSonParecidos] = useState(false);
    const [manualSelected, setManualSelected] = useState([]);
    const [saving, setSaving] = useState(false);
    const [tamano, setTamano] = useState(String(TAMANO_DEFAULT));
    const [preview, setPreview] = useState(null);
    const [previewLoading, setPreviewLoading] = useState(false);
    const [cuantos, setCuantos] = useState(25);
    const corto = useConteoCorto(branchId, cuantos, isOpen && scopeType === 'CORTO');
    const [branchIdsConInv, setBranchIdsConInv] = useState(null);

    useEffect(() => {
        if (!isOpen) return;
        setBranchId(isBranchScoped ? String(user?.branchId || '') : '');
        setScopeType('CICLICO');
        setModo('LOTE');
        setFuenteSistema('HOJA');
        setAplicaEnCaja(false);
        setLaboratorioId('');
        setManualResults([]);
        setManualSelected([]);
        setTamano(String(TAMANO_DEFAULT));
        setPreview(null);
    }, [isOpen, isBranchScoped, user?.branchId]);

    // La muestra se sortea en el servidor; esta llamada solo la muestra. Cada
    // sorteo es distinto (prioriza lo más viejo y desempata al azar), así que la
    // vista previa es indicativa de la COMPOSICIÓN, no de los productos exactos.
    const tamanoNum = parseInt(tamano, 10);
    useEffect(() => {
        if (!isOpen || scopeType !== 'CICLICO' || !branchId) { setPreview(null); return; }
        if (!Number.isInteger(tamanoNum) || tamanoNum < 1) { setPreview(null); return; }
        let cancelado = false;
        setPreviewLoading(true);
        previewMuestraCiclica(parseInt(branchId, 10), tamanoNum)
            .then((data) => { if (!cancelado) setPreview(data); })
            .catch((err) => { if (!cancelado) { console.error('preview muestra ciclica:', err.message); setPreview(null); } })
            .finally(() => { if (!cancelado) setPreviewLoading(false); });
        return () => { cancelado = true; };
    }, [isOpen, scopeType, branchId, tamanoNum, previewMuestraCiclica]);

    useEffect(() => {
        if (!isOpen || scopeType !== 'LABORATORIO') return;
        fetchLaboratoriosBasic().then(({ data, error }) => {
            if (error) console.error('NuevoConteoModal: fetch laboratorios failed:', error.message);
            setLaboratorios(data || []);
        });
    }, [isOpen, scopeType]);

    // Una sola vez al abrir: son 7 filas y no cambian entre aperturas.
    useEffect(() => {
        if (!isOpen || branchIdsConInv) return;
        fetchBranchIdsConInventario().then(({ data, error }) => {
            if (error) { console.error('NuevoConteoModal: erp_sucursal_map failed:', error.message); return; }
            setBranchIdsConInv(new Set((data || []).map((r) => String(r.branch_id))));
        });
    }, [isOpen, branchIdsConInv]);

    const branchOpts = useMemo(() => buildBranchOpts(branches, branchIdsConInv), [branches, branchIdsConInv]);
    const laboratorioOpts = laboratorios.map((l) => ({ value: String(l.id), label: l.nombre }));

    const handleManualSearch = async (q) => {
        if (!q || q.trim().length < 2) { setManualResults([]); setSonParecidos(false); return; }
        const { data, error, aproximado } = await searchActiveProductsForConteo(q.trim());
        if (error) console.error('NuevoConteoModal: search products failed:', error.message);
        setSonParecidos(!!aproximado);
        setManualResults((data || []).filter((p) => !manualSelected.some((s) => s.id === p.id)));
    };

    const canEdit = hasPermission('conteo_inventario', 'can_edit');
    const institucionMissing = scopeType === 'LABORATORIO' && !laboratorioId;
    const manualMissing = scopeType === 'MANUAL' && manualSelected.length === 0;
    const tamanoMissing = scopeType === 'CICLICO' && (!Number.isInteger(tamanoNum) || tamanoNum < 1);
    // Lo que falta, en orden y con su campo (2026-11-14); `isValid` es que no
    // falte nada. El permiso no es un campo: se dice igual, sin a dónde ir.
    const faltaConteo = !branchId ? { texto: 'Elige la sucursal.', campo: 'sucursalConteo' }
        : !scopeType ? { texto: 'Elige el alcance del conteo.', campo: null }
        : institucionMissing ? { texto: 'Elige el laboratorio.', campo: 'laboratorioConteo' }
        : manualMissing ? { texto: 'Agrega al menos un producto.', campo: 'productosConteo' }
        : scopeType === 'CORTO' && !corto.productos.length ? { texto: corto.cargando ? 'Espera la lista sugerida.' : 'No hay productos sugeridos para contar.', campo: null }
        : tamanoMissing ? { texto: 'Pon cuántos productos entran en la muestra.', campo: 'tamanoConteo' }
        : null;
    const isValid = faltaConteo === null;
    const porQueApagado = faltaConteo ?? (!canEdit ? { texto: 'No tienes permiso para iniciar conteos.', campo: null } : null);

    const handleCreate = async () => {
        if (!isValid) return;
        setSaving(true);
        try {
            const conteoId = await crearConteoInventario({
                branchId: parseInt(branchId, 10),
                // El filtro del alcance: núcleo (`pedidoDeConteo`).
                ...((x) => ({ scopeType: x.scopeType, scopeFilter: x.scopeFilter, erpProductIds: x.erpProductIds }))(
                    pedidoDeConteo({ scopeType, laboratorioId, tamano, productos: scopeType === 'CORTO' ? corto.productos : manualSelected })),
                modo,
                fuenteSistema,
                aplicaEnCaja,
            });
            showToast('Conteo iniciado', 'Ya se puede empezar a contar.', 'success');
            onCreated?.(conteoId);
            onClose();
        } catch (err) {
            showToast('Error', mensajeAmigable(err), 'error');
        } finally {
            setSaving(false);
        }
    };

    // Sin `if (!isOpen) return null`, y no es una limpieza estética: cortar acá
    // arrancaba el modal del árbol en el mismo tick en que se cerraba, así que
    // `LiquidModal` —o sea `ModalShell`— nunca llegaba a ver `open=false` y su
    // animación de salida no existía. Medido: desmontaba a los **23ms**, contra
    // los ~260 de una hoja que sí hace su recorrido. `ModalShell` ya devuelve
    // `null` cuando está cerrado y terminó de salir, que es exactamente el
    // trabajo que esta línea creía estar haciendo.
    // §1.5 · sin vidrio propio: es un portaícono dentro de una superficie que ya
    // es vidrio (misma constante que en PracticanteModal — están duplicadas).
    const squircleClass = "w-12 h-12 flex items-center justify-center rounded-2xl shrink-0 border border-border-card shadow-[var(--shadow-elevation-sm)] bg-surface-card";

    return (
        <LiquidModal open={isOpen} onClose={onClose} maxWidth="max-w-2xl" className="h-fit" ariaLabel="Nuevo conteo de inventario">
            <div className="flex-none bg-transparent px-6 md:px-10 py-6 border-b border-border-card flex items-center justify-between relative z-base shrink-0">
                <div className="flex items-center gap-4">
                    <div className={`${squircleClass} text-chart-9-text`}><ClipboardCheck size={22} strokeWidth={2.5} /></div>
                    <div>
                        <TituloDeSeccion nivel="modal">Nuevo conteo de inventario</TituloDeSeccion>
                        <p className="text-label font-medium text-content-3 mt-0.5">Auditoría física</p>
                    </div>
                </div>
                <Button variant="ghost" icon={X} iconOnly onClick={onClose} />
            </div>

            <div className="flex-1 overflow-y-auto overscroll-contain scrollbar-hide relative z-base w-full">
                <div className="flex flex-col min-h-full w-full px-6 md:px-10 py-6 gap-4">
                    <div className={islandClass}>
                        <label className={fieldLabel}><span>Sucursal</span>{!branchId && reqBadge}</label>
                        <div data-campo="sucursalConteo">
                            <LiquidSelect invalid={!branchId} value={branchId} onChange={setBranchId} options={branchOpts} placeholder="Seleccionar sucursal..." icon={Building2} clearable={false} disabled={isBranchScoped} />
                        </div>

                        {/* Sin wrapper de grilla: SegmentedControl en `layout="block"`
                            YA arma su propia grilla. Envolverlo en un
                            `md:grid-cols-2` lo metía en media pantalla, y adentro
                            él partía esa mitad en dos — cada píldora terminaba con
                            un cuarto del ancho del modal y el texto en tres líneas. */}
                        <label className={`${fieldLabel} mt-4`}>Alcance del conteo</label>
                        <SegmentedControl
                            layout="block" columns={2} tone="chart-9"
                            options={SCOPE_OPTIONS.map(opt => ({ value: opt.value, label: opt.label, icon: opt.icon }))}
                            value={scopeType} onChange={setScopeType} label="Alcance del conteo" />

                        {scopeType === 'CICLICO' && (
                            <div className="mt-4 flex flex-col gap-3">
                                {/* Cantidad y su unidad en una fila: el label solo
                                    ocupaba un renglón entero para acompañar a un
                                    campo de tres dígitos. */}
                                <div className="flex items-end gap-3">
                                    <div className="w-28 shrink-0">
                                        <label className={fieldLabel}><span>Cantidad</span>{tamanoMissing && reqBadge}</label>
                                        <PortalInput
                                            name="tamanoConteo"
                                            aria-label="Cantidad de productos de la muestra"
                                            type="number"
                                            min="1"
                                            step="1"
                                            value={tamano}
                                            onChange={(e) => setTamano(e.target.value)}
                                            inputClassName="text-body-xl"
                                        />
                                    </div>
                                    <p className="text-label text-content-3 pb-2.5 leading-snug">
                                        productos al mes, por sucursal
                                    </p>
                                </div>

                                {/* El aviso decía la regla, el desempate, el caso sin
                                    ABC y el porqué — cuatro renglones en negrita que
                                    nadie lee. Queda la regla; la letra chica va abajo
                                    en tono normal, que es lo que la hace legible. */}
                                <Notice variant="info" icon={Repeat}>
                                    Entran <strong>todos</strong> los Bajo Receta. El resto se sortea 60% clase A · 25% B · 15% C.
                                </Notice>
                                <p className="text-caption text-content-3 leading-snug -mt-1">
                                    Primero entra lo que lleva más tiempo sin contarse. Si la sucursal no tiene clasificación ABC, entra por antigüedad.
                                </p>

                                {/* El mismo recuadro mientras carga y ya cargado: el
                                    sorteo tarda ~5s contra prod, y una línea suelta
                                    que después se convierte en una caja hace saltar
                                    todo el modal. */}
                                {previewLoading ? (
                                    // Texto y no SkeletonText: medido en este modal, las
                                    // barras del skeleton no contrastan contra
                                    // `surface-card-hover` y la caja se lee VACÍA los ~5s
                                    // que tarda el sorteo — peor que no poner nada.
                                    <div className="rounded-2xl bg-surface-card-hover border border-border-card p-3">
                                        <p className="text-caption font-black uppercase tracking-widest text-content-3 mb-2">Vista previa de la muestra</p>
                                        <LoadingState variant="inline" label="Sorteando la muestra de esta sucursal…" />
                                    </div>
                                ) : preview?.muestra ? (
                                    // Recuadro liviano, no `islandClass`: esto vive DENTRO
                                    // de una isla y anidar dos daba doble borde y doble radio.
                                    <div className="rounded-2xl bg-surface-card-hover border border-border-card p-3">
                                        <p className="text-caption font-black uppercase tracking-widest text-content-3 mb-2">Vista previa de la muestra</p>
                                        <div className="flex flex-wrap gap-1.5">
                                            {SEGMENTO_ORDEN.filter((seg) => preview.muestra[seg] != null).map((seg) => (
                                                <Badge key={seg} variant={seg === 'BAJO_RECETA' ? 'danger' : 'chart-9'} uppercase={false}>
                                                    {SEGMENTO_LABEL[seg]}: {preview.muestra[seg]}
                                                </Badge>
                                            ))}
                                        </div>
                                        {preview.cobertura && (
                                            <p className="text-caption text-content-3 mt-2 leading-snug">
                                                Universo de la sucursal: <strong className="tabular-nums">{preview.cobertura.universo}</strong> productos ·{' '}
                                                <strong className="tabular-nums">{preview.cobertura.nunca_contados}</strong> nunca contados ·{' '}
                                                <strong className="tabular-nums">{preview.cobertura.mas_de_6_meses}</strong> sin contarse hace más de 6 meses.
                                            </p>
                                        )}
                                    </div>
                                ) : null}
                            </div>
                        )}

                        {scopeType === 'CORTO' && (
                            <div className="mt-4 space-y-3">
                                <SegmentedControl label="Cuántos productos" value={String(cuantos)} onChange={(v) => setCuantos(Number(v))}
                                    options={TAMANOS_DE_CONTEO_CORTO.map((n) => ({ value: String(n), label: `${n} productos` }))} />
                                {!branchId ? <p className="text-label text-content-3">Elige la sucursal para ver qué conviene contar.</p>
                                    : corto.cargando ? <LoadingState variant="inline" label="Buscando qué conviene contar…" />
                                        : corto.error ? <div className="space-y-2"><Notice variant="danger">{corto.error}</Notice><Button variant="secondary" size="sm" onClick={corto.intentar}>Intentar de nuevo</Button></div>
                                            : !corto.productos.length ? <p className="text-label text-content-3">No hay nada pendiente de contar.</p> : (
                                                <ul aria-label="Productos sugeridos" className="max-h-72 overflow-y-auto">
                                                    {corto.productos.map((p) => (
                                                        <li key={p.id} className="flex items-center gap-3 py-2 border-t border-divider first:border-t-0">
                                                            <IconoEnCaja className="overflow-hidden">
                                                                {p.foto ? <FotoMiniatura src={p.foto} lado={40} className="w-full h-full object-contain" /> : <Package size={18} className="text-content-3" />}
                                                            </IconoEnCaja>
                                                            <div className="flex-1 min-w-0">
                                                                <p className="text-body font-bold text-content truncate">{p.nombre}</p>
                                                                <p className="text-label text-content-3">{[p.porque, p.valor != null ? formatMoney(p.valor) : null].filter(Boolean).join(' · ')}</p>
                                                            </div>
                                                            <Button variant="ghost" icon={X} iconOnly aria-label={`Quitar ${p.nombre}`} title="Quitar" onClick={() => corto.quitar(p.id)} />
                                                        </li>
                                                    ))}
                                                </ul>
                                            )}
                            </div>
                        )}

                        {scopeType === 'LABORATORIO' && (
                            <div className="mt-4" data-campo="laboratorioConteo">
                                <label className={fieldLabel}><span>Laboratorio</span>{institucionMissing && reqBadge}</label>
                                <LiquidSelect invalid={institucionMissing} value={laboratorioId} onChange={setLaboratorioId} options={laboratorioOpts} placeholder="Seleccionar laboratorio..." icon={FlaskConical} clearable={false} />
                            </div>
                        )}

                        {scopeType === 'MANUAL' && (
                            <div className="mt-4" data-campo="productosConteo">
                                <label className={fieldLabel}><span>Productos a incluir</span>{manualMissing && reqBadge}</label>
                                <LiquidSelect value={null} onChange={(val) => {
                                    const found = manualResults.find((p) => String(p.id) === val);
                                    if (found) { setManualSelected((prev) => [...prev, found]); setManualResults((prev) => prev.filter((p) => p.id !== found.id)); }
                                }} options={manualResults.map((p) => ({ value: String(p.id), label: `${p.nombre}${p.laboratorios?.nombre ? ` · ${p.laboratorios.nombre}` : ''}` }))} placeholder="Buscar producto..." serverSearch parecidos={sonParecidos} onSearchChange={handleManualSearch} icon={Search} />
                                {manualSelected.length > 0 && (
                                    <div className="flex flex-wrap gap-1.5 mt-2">
                                        {manualSelected.map((p) => (
                                            <span key={p.id} className="flex items-center gap-1 text-caption font-semibold bg-chart-9/10 text-chart-9-text border border-chart-9/30 px-2 py-1 rounded-full">
                                                {p.nombre}
                                                <Button variant="ghost" icon={X} iconOnly onClick={() => setManualSelected((prev) => prev.filter((x) => x.id !== p.id))} />
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>

                    {/* Isla propia y no un campo más de la de arriba: el detalle
                        del renglón no depende del alcance ni lo modifica —cada
                        alcance se puede contar de las dos formas—, y metido bajo
                        "Alcance del conteo" se leía como una opción suya. */}
                    <div className={islandClass}>
                        <label className={fieldLabel}>Detalle del conteo</label>
                        <SegmentedControl
                            layout="block" columns={2} tone="chart-9"
                            options={MODO_OPTIONS}
                            value={modo} onChange={elegirModo} label="Detalle del conteo" />

                        {/* El aviso cambia con la elección en vez de describir las
                            dos: quien ya eligió no necesita leer la que descartó. */}
                        <div className="mt-3">
                            {modo === 'SIMPLE' ? (
                                <Notice variant="info" icon={Hash}>
                                    Se pide <strong>una sola cantidad</strong> por producto y presentación. No hay que anotar
                                    lote ni fecha de vencimiento.
                                </Notice>
                            ) : (
                                <Notice variant="info" icon={Layers}>
                                    Se anota <strong>cada lote</strong> con su fecha de vencimiento. Así se corrige la existencia lote por lote.
                                </Notice>
                            )}
                        </div>
                        <p className="text-caption text-content-3 leading-snug mt-2">
                            {modo === 'SIMPLE'
                                ? 'La caja de 10 y la unidad se cuentan aparte, como están en el estante. Dos nombres distintos para el mismo empaque se cuentan juntos.'
                                : 'Es la forma más detallada. Muestra lo vencido o por vencer mientras se cuenta. En una sucursal completa hay mucho más que contar.'}
                        </p>
                    </div>

                    {/* Tercera isla, y no un campo de la anterior: el detalle del
                        renglón dice CÓMO se anota y esto contra QUÉ se compara.
                        Son decisiones distintas y cualquier combinación es
                        válida. */}
                    <div className={islandClass}>
                        <label className={fieldLabel}>Tipo de conteo</label>
                        <SegmentedControl
                            layout="block" columns={2} tone="chart-9"
                            options={FUENTE_OPTIONS}
                            value={fuenteSistema} onChange={elegirFuente} label="Tipo de conteo" />

                        <div className="mt-3">
                            {fuenteSistema === 'HOJA' ? (
                                <Notice variant="info" icon={Printer}>
                                    La existencia queda <strong>como salió impresa</strong>. Lo que se cuenta en el papel
                                    y lo que califica la diferencia son el mismo número.
                                </Notice>
                            ) : (
                                <Notice variant="warning" icon={Radio}>
                                    La existencia <strong>se sigue actualizando</strong>: cada producto se compara contra la que haya al teclearlo.
                                </Notice>
                            )}
                        </div>
                        <p className="text-caption text-content-3 leading-snug mt-2">
                            {fuenteSistema === 'HOJA'
                                ? 'Lo que se venda mientras se cuenta no aparece como faltante. Elígelo si cuentas con hoja impresa.'
                                : 'Sirve para contar con la sucursal abierta, tecleando en el momento. Con hoja impresa, cada venta entre imprimir y teclear sale como diferencia.'}
                        </p>
                    </div>

                    <div className={islandClass}>
                        <label className={fieldLabel}>Al aprobarlo</label>
                        <SegmentedControl
                            layout="block" columns={2} tone="chart-9"
                            options={CAJA_OPTIONS}
                            value={aplicaEnCaja ? 'SI' : 'NO'} onChange={elegirCaja} label="Al aprobarlo" />
                        <div className="mt-3">
                            {aplicaEnCaja ? (
                                <Notice variant="warning" icon={Wrench}>
                                    Al aprobarlo, la existencia queda <strong>como se contó, lote por lote</strong>: lo que falta se resta y lo que sobra entra con su lote. Lo que no tiene lote asignado
                                    se cuenta en el lote que trae la caja.
                                </Notice>
                            ) : (
                                <Notice variant="info" icon={Eye}>
                                    El conteo <strong>sólo mide</strong>: las diferencias quedan anotadas y la existencia no cambia.
                                </Notice>
                            )}
                        </div>
                        <p className="text-caption text-content-3 leading-snug mt-2">
                            {aplicaEnCaja
                                ? 'Se cuenta por lote y en vivo. Lo que se venda mientras se cuenta no se resta dos veces. Lo que quede sin contar al finalizar no se toca.'
                                : 'Para corregir la existencia después, hay que hacerlo aparte.'}
                        </p>
                    </div>
                </div>
            </div>

            <PieDeModal izquierda={porQueApagado && !saving
                ? <AvisoDeFalta motivo={porQueApagado.texto} onIr={porQueApagado.campo ? () => irAlCampo(porQueApagado.campo) : null} />
                : null}>
                <Button variant="secondary" size="lg" disabled={saving} onClick={onClose}>Cancelar</Button>
                <Button size="lg" onClick={handleCreate} icon={Check}
                    disabled={saving || !isValid || !canEdit} loading={saving}>
                    {saving ? 'Preparando el conteo…' : 'Iniciar Conteo'}
                </Button>
            </PieDeModal>
        </LiquidModal>
    );
}
