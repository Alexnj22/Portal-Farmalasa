import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { AlertTriangle, Barcode, CalendarClock, CheckCircle2, Circle, Eye, EyeOff, FileText, Layers, Package, PackagePlus, Pencil, PieChart, Plus, Power, ReceiptText, ScanLine, Wand2, X } from 'lucide-react';
import LiquidModal from '../../components/common/LiquidModal';
import PieDeModal from '../../components/common/PieDeModal';
import Button from '../../components/common/Button';
import PortalInput from '../../components/common/PortalInput';
import PortalTextarea from '../../components/common/PortalTextarea';
import LiquidSelect from '../../components/common/LiquidSelect';
import Switch from '../../components/common/Switch';
import IconoEnCaja from '../../components/common/IconoEnCaja';
import SalyDice from '../../components/common/SalyDice';
import Notice from '../../components/common/Notice';
import Badge from '../../components/common/Badge';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import LectorDeCodigo from '../../components/common/LectorDeCodigo';
import { LoadingState } from '../../components/common/StateViews';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { rotuloCampo } from '@nucleo/utils/rotuloDeCampo';
import { saveDraft, loadDraft, clearDraft } from '@nucleo/utils/draftUtils';
import { useStaffStore as useStaff } from '@nucleo/store/staffStore';
import { useToastStore } from '@nucleo/store/toastStore';
import { aplicarPrincipiosDeSrs } from '@nucleo/data/srs';
import BuscarEnSrs from './BuscarEnSrs';

// Los nombres se muestran como están guardados (en producción no hay `NombreDeCosa`).
const textoDeCosa = (t) => t ?? '';
// Los cuatro ánimos de Saly que hay en producción.
const animoSegunEstado = (e) => ({ bien: 'alegria', logro: 'alegria', vacio: 'alegria', problema: 'preocupacion', error: 'preocupacion', cargando: 'pensando' })[e] ?? 'atencion';
import {
    opcionesDeFicha, verFicha, revisarFicha, guardarFicha, crearProducto,
    agregarPresentacion, ocultarPresentacion, agregarCodigo, quitarCodigo,
} from '@nucleo/data/fichaProducto';
import {
    BANDERAS_DE_PRODUCTO, CLAVE_BORRADOR_PRODUCTO, LISTAS_PCT, PRESENTACION_VACIA,
    cambiarPresentacion, datosDeProductoNuevo, empezarProducto, formDeFicha, gananciaDe, numeroDeFicha, precioDeLista, productoDesdeSrs, salviEnProductoNuevo,
} from '@nucleo/utils/fichaDeProducto';

// Los datos completos de un producto, para crearlo o cambiarlo (2026-12-07).
// Plan: docs/PLAN-FICHA-DE-PRODUCTO-2026-12-07.md. Decisiones del usuario:
//   - Lo usan los mismos que cambian precios (`productos_editar_datos`).
//   - Varios códigos de barra por producto: el principal y los de más.
//   - La categoría es la del portal.
// Todo lo escribe la función `ficha-producto`, que relee y compara: la
// pantalla sólo arma lo que se pidió y muestra lo que el servidor contestó.

const BANDERAS = BANDERAS_DE_PRODUCTO;
const ICONO_DE_BANDERA = { antibiotico: FileText, regulado: Layers, perecedero: CalendarClock, exento: ReceiptText, decimal: PieChart, activo: Power };
const PRES_VACIA = PRESENTACION_VACIA;
const CLAVE_BORRADOR = CLAVE_BORRADOR_PRODUCTO;

const auditar = (accion, id, detalle) => useStaff.getState().appendAuditLog(accion, String(id ?? ''), detalle);
const num = numeroDeFicha;

function Seccion({ titulo, children, accion }) {
    return (
        <section className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
                <TituloDeSeccion nivel="seccion" className="flex-1">{titulo}</TituloDeSeccion>
                {accion}
            </div>
            {children}
        </section>
    );
}

function Rotulo({ children }) {
    return <span className={rotuloCampo()}>{children}</span>;
}

/**
 * `productId` null = producto nuevo. `onGuardado(ficha)` al terminar.
 * `inicial` (sólo al crear): `{ barcode, nombre, srs }` ya puestos, p. ej. el código
 * que se escaneó en el inventario inicial y no se reconoció.
 */
export default function FichaDeProducto({ productId = null, onCerrar, onGuardado, inicial = null }) {
    const nuevo = !productId;
    const [opciones, setOpciones] = useState(null);
    const [ficha, setFicha] = useState(null);
    const [codigos, setCodigos] = useState([]);
    const [f, setF] = useState(() => {
        if (!nuevo) return null;
        return empezarProducto(loadDraft(CLAVE_BORRADOR), inicial);
    });
    const [error, setError] = useState('');
    const [revision, setRevision] = useState(null);
    const [ocupado, setOcupado] = useState('');
    const [lector, setLector] = useState(null);   // a qué campo va lo escaneado
    const [codigoNuevo, setCodigoNuevo] = useState('');
    const [presNueva, setPresNueva] = useState(null);

    useEffect(() => {
        let vivo = true;
        (async () => {
            const [o, v] = await Promise.all([opcionesDeFicha(), nuevo ? Promise.resolve(null) : verFicha(productId)]);
            if (!vivo) return;
            if (o.error) { setError(o.error); return; }
            setOpciones(o.data);
            if (nuevo && inicial?.srs) setF((x) => ({ ...x, ...productoDesdeSrs(inicial.srs, o.data.laboratorios) }));
            if (v) {
                if (v.error) { setError(v.error); return; }
                setFicha(v.data.ficha); setCodigos(v.data.codigos ?? []); setF(formDeFicha(v.data.ficha));
            }
        })();
        return () => { vivo = false; };
    }, [productId, nuevo]); // eslint-disable-line react-hooks/exhaustive-deps -- `inicial` sólo cuenta al abrir

    useEffect(() => { if (nuevo && f) saveDraft(CLAVE_BORRADOR, f); }, [nuevo, f]);

    const poner = (k, v) => { setF((x) => ({ ...x, [k]: v })); setRevision(null); };
    const ponerPrincipio = (i, k, v) => poner('principios', f.principios.map((p, j) => (j === i ? { ...p, [k]: v } : p)));
    const ponerPres = (lista, i, k, v) => {
        setF((x) => ({ ...x, [lista]: x[lista].map((p, j) => (j !== i ? p : lista === 'presentaciones_nuevas' ? cambiarPresentacion(p, k, v) : { ...p, [k]: v })) }));
        setRevision(null);
    };

    const ops = useMemo(() => ({
        laboratorios: (opciones?.laboratorios ?? []).map((o) => ({ value: o.value, label: o.label })),
        proveedores: (opciones?.proveedores ?? []).map((o) => ({ value: o.value, label: o.label })),
        presentaciones: (opciones?.presentaciones ?? []).map((o) => ({ value: o.value, label: o.label })),
        categorias: (opciones?.categorias ?? []).map((c) => ({ value: c.nombre, label: c.nombre })),
    }), [opciones]);

    const datos = useCallback(() => (nuevo ? datosDeProductoNuevo(f) : f), [f, nuevo]);

    // Lo que cambia, para el resumen antes de guardar.
    const cambios = useMemo(() => {
        if (nuevo || !ficha || !f) return [];
        const a = formDeFicha(ficha), out = [];
        const rot = { nombre: 'Nombre', barcode: 'Código principal', marca: 'Marca', composicion: 'Uso', laboratorio: 'Laboratorio', proveedor: 'Proveedor' };
        for (const k of Object.keys(rot)) if (String(a[k] ?? '') !== String(f[k] ?? '')) out.push(rot[k]);
        for (const b of BANDERAS) if (a[b.k] !== f[b.k]) out.push(b.titulo);
        f.presentaciones.forEach((p, i) => {
            const q = a.presentaciones[i];
            if (q && (q.descripcion !== p.descripcion || num(q.costo) !== num(p.costo) || q.barcode !== p.barcode))
                out.push(`Presentación ${ficha.presentaciones[i]?.descripcion ?? ''}`.trim());
        });
        return out;
    }, [f, ficha, nuevo]);

    const revisar = async () => {
        setOcupado('revisar'); setError('');
        const { data, error: e } = await revisarFicha(productId, { ...datos(), presentaciones: f.presentaciones });
        setOcupado('');
        if (e) { setError(e); return; }
        setRevision(data);
    };

    const guardar = async () => {
        setOcupado('guardar'); setError('');
        const { data, error: e } = nuevo ? await crearProducto(datos()) : await guardarFicha(productId, datos());
        setOcupado('');
        if (e) { setError(e); return; }
        auditar(nuevo ? 'PRODUCTO_CREADO' : 'PRODUCTO_DATOS_CAMBIADOS', data.ficha?.id, {
            nombre: data.ficha?.nombre, ...(nuevo ? {} : { campos: cambios }),
        });
        if (nuevo) clearDraft(CLAVE_BORRADOR);
        const principios = nuevo ? (f.principios ?? []).filter((p) => p.nombre.trim()) : [];
        if (principios.length && data.ficha?.id) {
            try { await aplicarPrincipiosDeSrs(data.ficha.id, principios, { desde: 'producto nuevo' }); }
            catch (x) {
                console.error('[producto nuevo] principio activo', x);
                useToastStore.getState().showToast('Se creó, pero el principio activo no se guardó', 'Agrégalo en los datos del producto.', 'warning');
            }
        }
        onGuardado?.(data.ficha, { srs: nuevo ? f.srs ?? null : null });
        onCerrar();
    };

    // Crear en un solo toque: primero busca iguales y parecidos; sólo frena si hay algo que decidir.
    const crear = async () => {
        if (!revision) {
            setOcupado('revisar'); setError('');
            const { data, error: e } = await revisarFicha(null, { ...datos(), presentaciones: f.presentaciones_nuevas });
            setOcupado('');
            if (e) { setError(e); return; }
            if (data.problemas?.length || data.iguales?.length || data.parecidos?.length) { setRevision(data); return; }
        }
        await guardar();
    };

    // ── Acciones inmediatas de un producto que ya existe ──────────────────
    const conRespuesta = async (fn, ok) => {
        setError('');
        const { data, error: e } = await fn();
        if (e) { setError(e); return false; }
        ok(data);
        return true;
    };
    const sumarCodigo = async (codigo) => {
        const c = String(codigo ?? '').trim();
        if (!c) return;
        if (nuevo) {
            if (!f.codigos_extra.includes(c)) poner('codigos_extra', [...f.codigos_extra, c]);
            setCodigoNuevo('');
            return;
        }
        setOcupado('codigo');
        const listo = await conRespuesta(() => agregarCodigo(productId, c), (d) => setCodigos(d.codigos ?? []));
        setOcupado('');
        if (listo) { setCodigoNuevo(''); auditar('PRODUCTO_CODIGO_AGREGADO', productId, { codigo: c }); }
    };
    const sacarCodigo = async (c) => {
        if (nuevo) { poner('codigos_extra', f.codigos_extra.filter((x) => x !== c)); return; }
        setOcupado('codigo');
        await conRespuesta(() => quitarCodigo(productId, c.id), (d) => setCodigos(d.codigos ?? []));
        setOcupado('');
        auditar('PRODUCTO_CODIGO_QUITADO', productId, { codigo: c.codigo });
    };
    const alternarPresentacion = async (p) => {
        setOcupado(`pres-${p.id_prp}`);
        await conRespuesta(() => ocultarPresentacion(productId, p.id_prp, !p.oculta), (d) => { setFicha(d.ficha); setF(formDeFicha(d.ficha)); });
        setOcupado('');
        auditar(p.oculta ? 'PRESENTACION_MOSTRADA' : 'PRESENTACION_OCULTADA', productId, { presentacion: p.descripcion });
    };
    const sumarPresentacion = async () => {
        setOcupado('pres-nueva');
        const listo = await conRespuesta(() => agregarPresentacion(productId, {
            ...presNueva, id_presentacion: Number(presNueva.id_presentacion), unidades: num(presNueva.unidades),
            costo: num(presNueva.costo) || 0, regular: num(presNueva.regular),
        }), (d) => { setFicha(d.ficha); setF(formDeFicha(d.ficha)); });
        setOcupado('');
        if (listo) {
            auditar('PRESENTACION_AGREGADA', productId, { presentacion: presNueva.descripcion });
            setPresNueva(null);
            onGuardado?.(null);
        }
    };

    const leyoCodigo = (codigo) => {
        const destino = lector; setLector(null);
        if (destino === 'principal') poner('barcode', codigo);
        else if (destino === 'extra') sumarCodigo(codigo);
        else if (destino?.lista) ponerPres(destino.lista, destino.i, 'barcode', codigo);
        else if (destino === 'pres-nueva') setPresNueva((x) => ({ ...x, barcode: codigo }));
    };

    const titulo = nuevo ? 'Producto nuevo' : 'Datos del producto';
    const cargando = !opciones || !f;
    const sinCambios = !nuevo && cambios.length === 0;
    const listo = revision && !revision.problemas?.length && !revision.iguales?.length;

    return (
        <LiquidModal open onClose={onCerrar} maxWidth={nuevo ? 'max-w-5xl' : 'max-w-4xl'} ariaLabel={titulo}>
            <LiquidModal.Header titulo={titulo} subtitulo={nuevo ? 'Se crea con sus presentaciones y precios' : textoDeCosa(ficha?.nombre ?? '')}
                icono={nuevo ? PackagePlus : Pencil} onClose={onCerrar} />
            <LiquidModal.Body>
                {error && <div className="mb-4"><Notice variant="danger" icon={AlertTriangle}>{error}</Notice></div>}
                {cargando ? (!error && <LoadingState variant="inline" label="Cargando datos…" />) : (
                    <div className={nuevo ? 'grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_18rem] gap-6' : undefined}>
                    <div className="flex flex-col gap-7 min-w-0">
                        <Seccion titulo="Qué producto es">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                <div className="md:col-span-2">
                                    <PortalInput label="Nombre" name="ficha-nombre" value={f.nombre} maxLength={120}
                                        placeholder="ACETAMINOFEN 500 MG X 100 TABLETAS"
                                        onChange={(e) => poner('nombre', e.target.value.toUpperCase())}
                                        helperText="Nombre, concentración y cuánto trae." />
                                    {nuevo && <div className="pt-2"><BuscarEnSrs texto={f.nombre} onElegir={(r) => { setF((x) => ({ ...x, ...productoDesdeSrs(r, opciones.laboratorios) })); setRevision(null); }} /></div>}
                                </div>
                                <div>
                                    <Rotulo>Laboratorio</Rotulo>
                                    <LiquidSelect value={f.laboratorio} onChange={(v) => poner('laboratorio', v || '')} options={ops.laboratorios}
                                        placeholder="Elige el laboratorio" ariaLabel="Laboratorio" clearable={false} />
                                    {nuevo && f.lab_srs && !f.laboratorio && <p className="pt-1 text-micro text-content-3">En la SRS: {f.lab_srs}. Elige el nuestro.</p>}
                                </div>
                                {nuevo && (
                                    <div>
                                        <Rotulo>Categoría (opcional)</Rotulo>
                                        <LiquidSelect value={f.categoria} onChange={(v) => poner('categoria', v || '')} options={ops.categorias}
                                            placeholder="Elige la categoría" ariaLabel="Categoría" clearable />
                                    </div>
                                )}
                                {nuevo && !!f.principios?.length && (
                                    <div className="md:col-span-2">
                                        <Rotulo>Principio activo (confírmalo con la caja)</Rotulo>
                                        <div className="flex flex-col gap-2">
                                            {f.principios.map((p, i) => (
                                                <div key={i} className="flex items-center gap-2">
                                                    <PortalInput aria-label={`Principio activo ${i + 1}`} value={p.nombre} className="flex-[2]" onChange={(e) => ponerPrincipio(i, 'nombre', e.target.value)} />
                                                    <PortalInput aria-label={`Concentración ${i + 1}`} placeholder="Concentración" value={p.concentracion} className="flex-1" onChange={(e) => ponerPrincipio(i, 'concentracion', e.target.value)} />
                                                    <Button variant="ghost" iconOnly icon={X} aria-label="Quitar este principio activo" onClick={() => poner('principios', f.principios.filter((_, j) => j !== i))} />
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                <div className={nuevo ? 'md:col-span-2' : undefined}>
                                    <Rotulo>Proveedor (opcional)</Rotulo>
                                    <LiquidSelect value={f.proveedor} onChange={(v) => poner('proveedor', v || '')} options={ops.proveedores}
                                        placeholder="Elige el proveedor" ariaLabel="Proveedor" clearable />
                                </div>
                                {/* «Marca» viene de antes y nada la usa: sólo se ve si ya trae algo. */}
                                {!nuevo && ficha.marca && (
                                    <PortalInput label="Marca" name="ficha-marca" value={f.marca} maxLength={60} onChange={(e) => poner('marca', e.target.value.toUpperCase())} />
                                )}
                            </div>
                        </Seccion>

                        <Seccion titulo="Códigos de barra">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-3 gap-y-2">
                                <div className="flex flex-col gap-1">
                                    <CampoDeCodigo label="Código principal" value={f.barcode} onChange={(v) => poner('barcode', v)} onLector={() => setLector('principal')} />
                                    <p className="px-1 text-micro text-content-3">El que trae el empaque.</p>
                                </div>
                                <div className="flex flex-col gap-1">
                                    <CampoDeCodigo label="Otro código (opcional)" value={codigoNuevo} onChange={setCodigoNuevo}
                                        onLector={() => setLector('extra')} onEnter={() => sumarCodigo(codigoNuevo)}>
                                        {codigoNuevo
                                            ? <Button iconOnly icon={Plus} title="Agregar este código" disabled={ocupado === 'codigo'} onClick={() => sumarCodigo(codigoNuevo)} />
                                            : undefined}
                                    </CampoDeCodigo>
                                    <p className="px-1 text-micro text-content-3">De otro proveedor o de un empaque anterior.</p>
                                </div>
                            </div>
                            {(nuevo ? f.codigos_extra.length : codigos.length) > 0 && (
                                <div className="flex flex-wrap gap-2">
                                    {(nuevo ? f.codigos_extra.map((c) => ({ id: c, codigo: c })) : codigos).map((c) => (
                                        <span key={c.id} data-bloque="" className="inline-flex items-center gap-2 pl-3 pr-1 py-1 text-body-sm text-content">
                                            <Barcode size={14} className="text-content-3" />{c.codigo}
                                            <Button size="xs" variant="ghost" iconOnly icon={X} aria-label={`Quitar ${c.codigo}`}
                                                disabled={ocupado === 'codigo'} onClick={() => sacarCodigo(nuevo ? c.codigo : c)} />
                                        </span>
                                    ))}
                                </div>
                            )}
                        </Seccion>

                        <Seccion titulo="Cómo se maneja">
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                {BANDERAS.filter((b) => !(nuevo && b.k === 'activo')).map((b) => {
                                    const Icono = ICONO_DE_BANDERA[b.k];
                                    const si = !!f[b.k];
                                    return (
                                        <button key={b.k} type="button" aria-pressed={si} onClick={() => poner(b.k, !si)} data-interactive=""
                                            className={`flex items-center gap-3 rounded-xl border p-3 text-left transition-colors ${si ? 'border-brand/40 bg-brand/5' : 'border-border-card hover:bg-surface-hover'}`}>
                                            <IconoEnCaja tono={si ? 'brand' : 'neutral'}><Icono size={18} aria-hidden="true" /></IconoEnCaja>
                                            <span className="min-w-0 flex-1">
                                                <span className="block text-body-sm font-semibold text-content">{b.titulo}</span>
                                                <span className="block text-micro text-content-3">{b.detalle}</span>
                                            </span>
                                            <Switch checked={si} size="sm" />
                                        </button>
                                    );
                                })}
                            </div>
                        </Seccion>

                        <Seccion titulo="Presentaciones" accion={!nuevo && !presNueva && (
                            <Button size="sm" variant="secondary" icon={Plus} onClick={() => setPresNueva({ ...PRES_VACIA, descripcion: '' })}>Agregar presentación</Button>
                        )}>
                            {nuevo ? (
                                <>
                                    {f.presentaciones_nuevas.map((p, i) => (
                                        <FilaPresentacion key={i} p={p} ops={ops}
                                            onCambio={(k, v) => ponerPres('presentaciones_nuevas', i, k, v)}
                                            onLector={() => setLector({ lista: 'presentaciones_nuevas', i })}
                                            onQuitar={f.presentaciones_nuevas.length > 1 ? () => poner('presentaciones_nuevas', f.presentaciones_nuevas.filter((_, j) => j !== i)) : null} />
                                    ))}
                                    <div>
                                        <Button size="sm" variant="ghost" icon={Plus}
                                            onClick={() => poner('presentaciones_nuevas', [...f.presentaciones_nuevas, { ...PRES_VACIA, descripcion: '', unidades: '' }])}>
                                            Otra presentación
                                        </Button>
                                    </div>
                                </>
                            ) : (
                                <>
                                    {ficha.presentaciones.map((p, i) => (
                                        <div key={p.id_prp} data-bloque="" className={`flex flex-col gap-3 p-4 ${p.oculta ? 'opacity-60' : ''}`}>
                                            <div className="flex items-center gap-2">
                                                <p className="text-body font-semibold text-content flex-1">
                                                    {ops.presentaciones.find((o) => o.value === String(p.id_presentacion))?.label ?? 'Presentación'}
                                                    <span className="text-content-3 font-normal"> · {p.unidades} {p.unidades === 1 ? 'unidad' : 'unidades'} · Regular {formatMoney(p.precios?.[0] ?? 0)}</span>
                                                </p>
                                                {p.oculta && <Badge variant="neutral" size="sm">Oculta</Badge>}
                                                <Button size="xs" variant="ghost" icon={p.oculta ? Eye : EyeOff} disabled={ocupado === `pres-${p.id_prp}`}
                                                    onClick={() => alternarPresentacion(p)}>{p.oculta ? 'Mostrar' : 'Ocultar'}</Button>
                                            </div>
                                            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                                                <PortalInput label="Descripción" name={`ficha-pres-${i}-descripcion`} value={f.presentaciones[i]?.descripcion ?? ''} maxLength={40}
                                                    onChange={(e) => ponerPres('presentaciones', i, 'descripcion', e.target.value.toUpperCase())} />
                                                <PortalInput label="Costo" name={`ficha-pres-${i}-costo`} inputMode="decimal" maskType="DECIMAL" prefix="$" value={f.presentaciones[i]?.costo ?? ''}
                                                    onChange={(e) => ponerPres('presentaciones', i, 'costo', e.target.value)} />
                                                <CampoDeCodigo label="Código" value={f.presentaciones[i]?.barcode ?? ''}
                                                    onChange={(v) => ponerPres('presentaciones', i, 'barcode', v)} onLector={() => setLector({ lista: 'presentaciones', i })} />
                                            </div>
                                        </div>
                                    ))}
                                    {presNueva && (
                                        <div data-bloque="" className="flex flex-col gap-3 p-4">
                                            <FilaPresentacion p={presNueva} ops={ops} sinMarco
                                                onCambio={(k, v) => setPresNueva((x) => cambiarPresentacion(x, k, v))}
                                                onLector={() => setLector('pres-nueva')} />
                                            <p className="text-body-sm text-content-3">Los demás precios salen de los % de descuento del producto. Para cambiarlos, usa Precios.</p>
                                            <div className="flex justify-end gap-2">
                                                <Button size="sm" variant="ghost" onClick={() => setPresNueva(null)}>Cancelar</Button>
                                                <Button size="sm" icon={Plus} disabled={ocupado === 'pres-nueva' || !presNueva.id_presentacion || !(num(presNueva.regular) > 0) || !(num(presNueva.unidades) > 0)}
                                                    onClick={sumarPresentacion}>{ocupado === 'pres-nueva' ? 'Agregando…' : 'Agregar'}</Button>
                                            </div>
                                        </div>
                                    )}
                                </>
                            )}
                        </Seccion>

                        {nuevo && (
                            <Seccion titulo="Precios">
                                <p className="text-body-sm text-content-3">El descuento de cada lista sobre el Regular. Vacío queda igual al Regular.</p>
                                <PreciosPorLista presentaciones={f.presentaciones_nuevas} regla={f.regla} onCambio={(regla) => poner('regla', regla)} />
                            </Seccion>
                        )}

                        <Seccion titulo="Para qué sirve (opcional)">
                            <PortalTextarea aria-label="Para qué sirve y cómo se usa" placeholder="Para qué sirve y cómo se usa, en pocas líneas" value={f.composicion} rows={3} maxLength={600} compact
                                onChange={(e) => poner('composicion', e.target.value)} />
                        </Seccion>

                        {!nuevo && revision && (
                            <div className="flex flex-col gap-2">
                                {revision.problemas?.length > 0 && (
                                    <Notice variant="warning" icon={AlertTriangle}>
                                        <ul className="list-disc pl-5">{revision.problemas.map((x, k) => <li key={k}>{x}</li>)}</ul>
                                    </Notice>
                                )}
                                {revision.iguales?.length > 0 && (
                                    <Notice variant="danger" icon={AlertTriangle}>
                                        Ya existe: {revision.iguales.map((x) => `${textoDeCosa(x.nombre)} (${x.por})`).join(', ')}.
                                    </Notice>
                                )}
                                {listo && (
                                    <Notice variant="success" icon={CheckCircle2}>
                                        Cambia: {cambios.join(', ')}.
                                    </Notice>
                                )}
                            </div>
                        )}
                    </div>
                    {nuevo && <PanelDeSalvi f={f} ops={ops} revision={revision} revisando={ocupado === 'revisar'} onRegla={(regla) => poner('regla', regla)} />}
                    </div>
                )}
            </LiquidModal.Body>
            <PieDeModal izquierda={(
                <p className="text-micro text-content-3 flex-1 min-w-[12rem]">
                    {nuevo ? 'Lo escrito se guarda solo.' : sinCambios ? 'Sin cambios en los datos.' : listo ? 'Se guarda al momento.' : 'Revisa antes de guardar.'}
                </p>
            )}>
                <Button size="sm" variant="ghost" onClick={onCerrar}>Cerrar</Button>
                {nuevo ? (
                    <Button size="sm" icon={PackagePlus} loading={!!ocupado && ocupado !== 'codigo'} onClick={crear}
                        disabled={cargando || !!ocupado || salviEnProductoNuevo(f).frena || !!revision?.problemas?.length || !!revision?.iguales?.length}>
                        {revision?.parecidos?.length ? 'Crear de todos modos' : 'Crear producto'}
                    </Button>
                ) : listo ? (
                    <Button size="sm" disabled={!!ocupado} onClick={guardar} icon={CheckCircle2}>{ocupado === 'guardar' ? 'Guardando…' : 'Guardar'}</Button>
                ) : (
                    <Button size="sm" disabled={cargando || !!ocupado || sinCambios || !f?.nombre?.trim()} onClick={revisar}>
                        {ocupado === 'revisar' ? 'Revisando…' : 'Revisar'}
                    </Button>
                )}
            </PieDeModal>
            {lector && <LectorDeCodigo abierto onCerrar={() => setLector(null)} onLeer={leyoCodigo} />}
        </LiquidModal>
    );
}

function FilaPresentacion({ p, ops, onCambio, onLector, onQuitar, sinMarco }) {
    const uid = useId();
    const cuerpo = (
        <div className="flex flex-col gap-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 items-end">
                <div className="col-span-2">
                    <Rotulo>Tipo</Rotulo>
                    <LiquidSelect value={p.id_presentacion} onChange={(v) => onCambio('id_presentacion', v || '')} options={ops.presentaciones}
                        placeholder="Elige el tipo" ariaLabel="Tipo de presentación" clearable={false} />
                </div>
                <PortalInput label="Unidades" name={`${uid}-unidades`} inputMode="numeric" value={p.unidades} onChange={(e) => onCambio('unidades', e.target.value.replace(/\D/g, ''))} />
                <PortalInput label="Descripción" name={`${uid}-descripcion`} value={p.descripcion} maxLength={40} onChange={(e) => onCambio('descripcion', e.target.value.toUpperCase())} />
                <PortalInput label="Costo" name={`${uid}-costo`} inputMode="decimal" maskType="DECIMAL" prefix="$" value={p.costo} onChange={(e) => onCambio('costo', e.target.value)} />
                <PortalInput label="Regular" name={`${uid}-regular`} inputMode="decimal" maskType="DECIMAL" prefix="$" value={p.regular} onChange={(e) => onCambio('regular', e.target.value)} />
                <div className="col-span-2">
                    <CampoDeCodigo label="Su código (opcional)" value={p.barcode} onChange={(v) => onCambio('barcode', v)} onLector={onLector} />
                </div>
            </div>
            {onQuitar && (
                <div className="flex justify-end">
                    <Button size="sm" variant="ghost" icon={X} onClick={onQuitar}>Quitar esta presentación</Button>
                </div>
            )}
        </div>
    );
    return sinMarco ? cuerpo : <div data-bloque="" className="p-4">{cuerpo}</div>;
}

/** Un código de barras: se escribe o se escanea, con el botón a la altura del campo. */
function CampoDeCodigo({ label, value, onChange, onLector, onEnter, children }) {
    const uid = useId();
    return (
        <div className="flex items-end gap-2">
            <div className="flex-1 min-w-0">
                <PortalInput label={label} name={uid} icon={Barcode} value={value} inputMode="numeric" maxLength={30} autoComplete="off"
                    onChange={(e) => onChange(e.target.value.trim())}
                    onKeyDown={onEnter ? (e) => { if (e.key === 'Enter') { e.preventDefault(); onEnter(); } } : undefined} />
            </div>
            {children ?? <Button variant="secondary" iconOnly icon={ScanLine} title="Escanear código" onClick={onLector} />}
        </div>
    );
}

/** Cada lista con su % y, debajo, en cuánto queda y cuánto deja. */
function PreciosPorLista({ presentaciones, regla, onCambio }) {
    const filas = presentaciones.filter((p) => num(p.regular) > 0);
    return (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {LISTAS_PCT.map((l) => {
                const salidas = filas.map((p) => ({ p, precio: precioDeLista(num(p.regular), regla[l.k]) })).map((x) => ({ ...x, deja: gananciaDe(x.precio, x.p.costo) }));
                const mal = salidas.some((x) => x.deja && x.deja.gana <= 0);
                return (
                    <div key={l.k} data-bloque="" data-tono={mal ? 'danger' : undefined} className="p-3 flex flex-col gap-2">
                        <PortalInput label={`${l.t} %`} name={`ficha-lista-${l.k}`} inputMode="decimal" maskType="DECIMAL" placeholder="0" value={regla[l.k]}
                            aria-label={`Descuento de ${l.t}, en %`} onChange={(e) => onCambio({ ...regla, [l.k]: e.target.value })} />
                        {salidas.length ? salidas.map((x, i) => (
                            <div key={i} className="px-1 tabular-nums">
                                {salidas.length > 1 && <p className="text-micro text-content-3">{x.p.descripcion || 'Presentación'}</p>}
                                <p className={`text-title font-semibold ${x.deja && x.deja.gana <= 0 ? 'text-danger-text' : 'text-content'}`}>{formatMoney(x.precio)}</p>
                                {x.deja && (
                                    <p className={`text-micro ${x.deja.gana <= 0 ? 'text-danger-text' : 'text-content-3'}`}>
                                        {x.deja.gana <= 0 ? 'No deja ganancia' : `Deja ${formatMoney(x.deja.gana)} · ${x.deja.margen}%`}
                                    </p>
                                )}
                            </div>
                        )) : <p className="px-1 text-micro text-content-3">Escribe el Regular</p>}
                    </div>
                );
            })}
        </div>
    );
}

/** A la derecha y siempre a la vista: cómo va quedando, y Salvi con lo que falta o lo que conviene. */
function PanelDeSalvi({ f, ops, revision, revisando, onRegla }) {
    const dice = salviEnProductoNuevo(f);
    const pres = f.presentaciones_nuevas[0];
    const regular = num(pres?.regular);
    const deja = gananciaDe(regular, pres?.costo);
    const lab = ops.laboratorios.find((o) => String(o.value) === String(f.laboratorio))?.label;
    const iguales = revision?.iguales ?? [], problemas = revision?.problemas ?? [], parecidos = revision?.parecidos ?? [];
    let contenido;
    if (revisando) contenido = <SalyDice animo="pensando">Reviso que no exista ya…</SalyDice>;
    else if (iguales.length) {
        contenido = <SalyDice animo={animoSegunEstado('problema')}>Ya existe: {iguales.map((x) => `${textoDeCosa(x.nombre)} (${x.por})`).join(', ')}.</SalyDice>;
    } else if (problemas.length) contenido = <SalyDice animo={animoSegunEstado('aviso')}>{problemas.join(' ')}</SalyDice>;
    else if (parecidos.length) {
        contenido = (
            <SalyDice animo={animoSegunEstado('aviso')}>
                Se parece a {parecidos.map((x) => textoDeCosa(x.nombre)).join(', ')}. Si no es ninguno, créalo.
            </SalyDice>
        );
    } else {
        contenido = (
            <SalyDice animo={animoSegunEstado(dice.estado)}>
                {dice.texto}
                {dice.arreglo && <div className="pt-2"><Button size="sm" variant="secondary" icon={Wand2} onClick={() => onRegla(dice.arreglo.regla)}>{dice.arreglo.texto}</Button></div>}
            </SalyDice>
        );
    }
    return (
        <aside className="flex flex-col gap-4 lg:sticky lg:top-0 lg:self-start" aria-live="polite">
            <div data-bloque="" className="p-4 flex flex-col gap-3">
                <div className="flex items-start gap-3">
                    <IconoEnCaja tono="brand" tamano="lg"><Package size={22} aria-hidden="true" /></IconoEnCaja>
                    <div className="min-w-0 flex-1">
                        <p className={`text-body font-semibold break-words ${f.nombre.trim() ? 'text-content' : 'text-content-3'}`}>{f.nombre.trim() ? textoDeCosa(f.nombre) : 'Nombre del producto'}</p>
                        <p className="text-micro text-content-3">{[lab, f.categoria].filter(Boolean).join(' · ') || 'Laboratorio'}</p>
                    </div>
                </div>
                {regular > 0 && (
                    <p className="tabular-nums">
                        <span className="text-title font-semibold text-content">{formatMoney(regular)}</span>
                        <span className="text-micro text-content-3"> Regular{deja ? ` · deja ${formatMoney(deja.gana)}` : ''}</span>
                    </p>
                )}
                {BANDERAS.some((b) => b.k !== 'activo' && f[b.k]) && (
                    <div className="flex flex-wrap gap-1.5">
                        {BANDERAS.filter((b) => b.k !== 'activo' && f[b.k]).map((b) => <Badge key={b.k} size="sm" variant="neutral" uppercase={false}>{b.titulo}</Badge>)}
                    </div>
                )}
            </div>
            {contenido}
        </aside>
    );
}
