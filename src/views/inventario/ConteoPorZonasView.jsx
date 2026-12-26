// Contar por zonas en el portal (2026-12-22). Un solo campo recibe el lector o
// lo que se escribe, y siempre tiene el teclado: buscar, elegir, contar y
// volver a buscar sin tocar el ratón. La zona y su avance quedan a la vista.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { CheckCircle2, ChevronLeft, ClipboardCheck, LayoutGrid, MapPin, Package, Pencil, RefreshCw, ScanBarcode, Settings2, Trash2 } from 'lucide-react';
import GlassViewLayout from '../../components/GlassViewLayout';
import AvatarConEstado from '../../components/common/AvatarConEstado';
import Badge from '../../components/common/Badge';
import Button from '../../components/common/Button';
import ConfirmModal from '../../components/common/ConfirmModal';
import FotoMiniatura from '../../components/common/FotoMiniatura';
import IconoEnCaja from '../../components/common/IconoEnCaja';
import Notice from '../../components/common/Notice';
import PortalInput from '../../components/common/PortalInput';
import { EmptyState, LoadingState } from '../../components/common/StateViews';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import LiquidSelect from '../../components/common/LiquidSelect';
import CapturaDeConteo from './CapturaDeConteo';
import ContadoDosVeces from './ContadoDosVeces';
import ContandoAhora from './ContandoAhora';
import { BarraDeAvance, EditarZonas, ListaDeZonas } from './ZonasDeConteo';
import { useAuth } from '@nucleo/context/AuthContext';
import { useConteoPorZonas } from '@nucleo/hooks/useConteoPorZonas';
import { useConteoEnVivo, useRepetidosDelConteo } from '@nucleo/hooks/useConteoEnVivo';
import { anularCaptura, buscarEnConteo, quitarDeLaColaDelConteo, reintentarDelConteo, terminarZona } from '@nucleo/data/conteoPorZonas';
import { loteDeCaptura } from '@nucleo/utils/capturaPorZonas';
import { numeroDeEstante } from '@nucleo/utils/estantes';
import { useToastStore } from '@nucleo/store/toastStore';
import { escucharConexion, soltarConexion } from '@plataforma/conexion';
import { mesAnioTexto } from '@nucleo/utils/fecha';
import { formatQty } from '@nucleo/utils/formatNumber';
import { hora12 } from '@nucleo/utils/hora';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';

const comoEmpleado = (p) => ({ id: p.id, name: p.nombre, photo: p.photo_url });
const comoPersona = (e) => ({ id: e.id, nombre: e.name, photo_url: e.photo });

function FilaContada({ c, yo, puede, estante, onReintentar, onCorregir, onQuitar }) {
    // Lo que espera en el equipo lo contó quien lo guardó.
    const quien = c.contado_por ?? (yo && (!c.quien || c.quien === yo.id) ? comoPersona(yo) : null);
    return (
        <li className="flex items-center gap-3 py-2.5 border-t border-divider first:border-t-0">
            <span className="w-9 h-9 shrink-0">{quien && <AvatarConEstado emp={comoEmpleado(quien)} px={36} mostrarChip={false} pendientes={false} />}</span>
            <div className="flex-1 min-w-0">
                <p className="text-body font-bold text-content truncate">{c.producto}</p>
                <p className="text-label text-content-3 truncate">
                    {[estante, c.presentacion, loteDeCaptura(c), c.vence ? `Vence ${mesAnioTexto(c.vence)}` : null, quien ? shortEmployeeName(quien.nombre) : null, c.contado_el ? hora12(c.contado_el) : null].filter(Boolean).join(' · ')}
                </p>
                {c.error && <Notice variant="danger">{c.error}</Notice>}
            </div>
            {c.vencidos && <Badge size="sm" variant="danger" uppercase={false}>Vencido</Badge>}
            {c.enEspera && <Badge size="sm" variant="warning" uppercase={false}>Por enviar</Badge>}
            <span className="text-body-xl font-black text-content tabular-nums">{formatQty(c.cantidad)}</span>
            {c.error && <Button variant="secondary" size="sm" onClick={() => onReintentar(c)}>Intentar de nuevo</Button>}
            {puede && (
                <span className="flex">
                    <Button variant="ghost" icon={Pencil} iconOnly aria-label={`Corregir ${c.producto}`} title="Corregir" onClick={() => onCorregir(c)} />
                    <Button variant="ghost" icon={Trash2} iconOnly aria-label={`Quitar ${c.producto}`} title="Quitar" onClick={() => onQuitar(c)} />
                </span>
            )}
        </li>
    );
}

export default function ConteoPorZonasView() {
    const { id: conteoId } = useParams();
    const navigate = useNavigate();
    const { user } = useAuth();
    const { showToast } = useToastStore();
    const {
        datos, setDatos, error, zona, tomando, bajado, lista, cola, esperan, enEsta, cargandoCapturas, abierto, dirige, avance,
        estantes, estante, estantesDeAqui, ponerEstante,
        cargar, bajar, recargar, enviar, abrirZona, salir,
    } = useConteoPorZonas(conteoId);
    const vivo = useConteoEnVivo({ tipo: 'n', id: conteoId, yo: user?.id, activo: abierto });
    // Quien dirige ve, al entrar o salir de una zona, lo que contaron dos personas.
    const { repetidos, releer: leerRepetidos } = useRepetidosDelConteo(conteoId, dirige && abierto && !zona);
    const [texto, setTexto] = useState('');
    const [marcado, setMarcado] = useState(0);
    const [aviso, setAviso] = useState('');
    const [captura, setCaptura] = useState(null);     // { producto, corregir }
    const [editando, setEditando] = useState(false);
    const [pregunta, setPregunta] = useState(null);   // { titulo, texto, boton, peligro, hacer }
    const [ocupado, setOcupado] = useState(false);
    const campoRef = useRef(null);
    const alCampo = useCallback(() => requestAnimationFrame(() => campoRef.current?.querySelector('input')?.focus()), []);

    const zonaId = zona?.id;
    const libre = !!zonaId && !captura && !editando && !pregunta;
    // El teclado vuelve solo al buscador cada vez que no hay otra cosa abierta.
    useEffect(() => { if (libre) alCampo(); }, [libre, zonaId, alCampo]);

    // En cuanto vuelve el internet, sale lo que esperaba.
    useEffect(() => { escucharConexion(enviar); return () => soltarConexion(enviar); }, [enviar]);

    const hallados = useMemo(() => {
        const q = texto.trim();
        if (q.length < 2 || !bajado) return [];
        const r = buscarEnConteo(conteoId, q, null, 8);
        return [...r.porCodigo, ...r.porNombre];
    }, [texto, conteoId, bajado]);

    const abrir = (producto) => { setTexto(''); setAviso(''); setMarcado(0); setCaptura({ producto }); };
    const alEstante = (numero) => { setTexto(''); setAviso(ponerEstante(numero).error ?? ''); alCampo(); };
    const alTeclear = (e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            if (!hallados.length) return;
            e.preventDefault();
            setMarcado((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + hallados.length) % hallados.length);
        } else if (e.key === 'Escape') { setTexto(''); setAviso(''); } else if (e.key === 'Enter') {
            e.preventDefault();
            // Se busca con lo que tiene el campo: el lector escribe y manda Enter
            // antes de que la lista se vuelva a pintar.
            const q = e.currentTarget.value.trim();
            if (!q) return;
            const numero = numeroDeEstante(q);
            if (numero != null) { alEstante(numero); return; }
            const r = buscarEnConteo(conteoId, q, null, 8);
            if (r.porCodigo.length === 1) { abrir(r.porCodigo[0]); return; }
            const todos = [...r.porCodigo, ...r.porNombre];
            if (todos.length) { abrir(todos[Math.min(marcado, todos.length - 1)]); return; }
            setAviso(/^\d{6,}$/.test(q) ? `El código ${q} no está en este conteo. Búscalo por su nombre.` : `No hay productos con «${q}» en este conteo.`);
            campoRef.current?.querySelector('input')?.select();
        }
    };

    const entrar = async (z) => {
        const r = await abrirZona(z);
        if (r.error) { showToast('No se pudo abrir', r.error, 'error'); return; }
        setCaptura(null); setTexto(''); setAviso(''); alCampo();
    };
    const pedirZona = (z) => {
        if (z.id === zonaId) { alCampo(); return; }
        if (z.estado !== 'LISTA') { entrar(z); return; }
        setPregunta({ titulo: `${z.nombre} ya está terminada`, texto: '¿Quieres seguir contando ahí?', boton: 'Seguir contando', hacer: () => entrar(z) });
    };
    const terminar = () => setPregunta({
        titulo: `¿Terminar ${zona.nombre}?`, texto: 'Revisa que no quede nada en el estante sin contar.', boton: 'Terminar',
        hacer: async () => {
            const r = await terminarZona(zona.id);
            if (r.error) { showToast('No se pudo terminar', r.error, 'error'); return; }
            showToast('Zona terminada', zona.nombre, 'success');
            salir();
        },
    });
    const quitar = (c) => setPregunta({
        titulo: '¿Quitarlo?', texto: `${c.producto}: ${formatQty(c.cantidad)} deja de estar contado en ${zona.nombre}.`, boton: 'Quitar', peligro: true,
        hacer: async () => {
            if (c.enEspera || c.error) { quitarDeLaColaDelConteo(c.clave); return; }
            const r = await anularCaptura(c.id);
            if (r.error) showToast('No se pudo quitar', r.error, 'error'); else recargar();
        },
    });
    const corregir = (c) => {
        const { porId } = buscarEnConteo(conteoId, null, c.producto_id);
        if (porId) setCaptura({ producto: porId, corregir: c });
        else showToast('No se pudo abrir', 'Actualiza la página e intenta de nuevo.', 'error');
    };
    const reintentar = async (c) => { const r = await reintentarDelConteo(c.clave); if (r.enviadas) recargar(); };
    const enviarAhora = async () => {
        const r = await enviar();
        if (r.sinSenal) showToast('Sin internet', 'Lo contado sigue en esta computadora. Sale solo cuando vuelva.', 'error');
        else if (r.deOtraPersona) showToast('Lo contó otra persona', 'Sale cuando esa persona entre en esta computadora.', 'error');
        else if (r.enviadas) showToast('Enviado', `${r.enviadas} ${r.enviadas === 1 ? 'producto' : 'productos'}`, 'success');
        alCampo();
    };
    const guardado = ({ enEspera, linea }) => {
        setCaptura(null);
        if (!enEspera) { vivo.conto(linea.producto_id); recargar(); }
        showToast(enEspera ? 'Guardado, por enviar' : 'Guardado', `${linea.nombre}: ${formatQty(linea.cantidad)}`, 'success');
    };
    const confirmar = async () => {
        setOcupado(true);
        try { await pregunta.hacer(); } catch (e) {
            console.error('[conteo por zonas]', e);
            showToast('No se pudo hacer', 'Intenta de nuevo.', 'error');
        }
        setOcupado(false);
        setPregunta(null);
    };
    const mio = (c) => abierto && (c.enEspera || !!c.error || c.contado_por?.id === user?.id || dirige);

    let centro = null;
    if (!datos) {
        // Cargando o con error: lo dice la vista entera, abajo.
    } else if (editando) {
        centro = <EditarZonas conteoId={conteoId} zonas={datos.zonas} onCerrar={() => setEditando(false)} onGuardado={(r) => { setDatos(r); setEditando(false); }} />;
    } else if (!zona) {
        centro = datos.zonas.length
            ? (<>
                {abierto && <ContadoDosVeces tipo="n" id={conteoId} repetidos={repetidos} quitar={anularCaptura} onCambio={() => { leerRepetidos(); cargar(); }} />}
                <EmptyState compact icon={MapPin} title="Elige una zona" subtitle="Es el lugar donde vas a contar." />
            </>)
            : <EmptyState compact icon={MapPin} title="Sin zonas" subtitle={dirige ? 'Agrega los lugares donde se va a contar.' : 'Quien dirige el conteo todavía no las agrega.'}
                action={dirige && abierto ? <Button onClick={() => setEditando(true)}>Agregar zonas</Button> : null} />;
    } else {
        centro = (<>
            {captura ? (
                <CapturaDeConteo key={`${captura.producto.id}-${captura.corregir?.id ?? captura.corregir?.clave ?? ''}`} conteoId={conteoId} zona={zona} producto={captura.producto} corregir={captura.corregir}
                    estante={estante} simple={!!bajado?.simple} capturas={lista} dirige={dirige} userId={user?.id} vivo={vivo} onCerrar={() => setCaptura(null)} onGuardado={guardado} />
            ) : (
                <section data-surface="card" className="p-4 md:p-5 space-y-3" aria-label="Buscar producto">
                    <div ref={campoRef}>
                        <PortalInput alto icon={ScanBarcode} aria-label="Escanea o escribe el producto" placeholder="Escanea o escribe el producto" value={texto} autoComplete="off" spellCheck={false}
                            role="combobox" aria-expanded={hallados.length > 0} aria-controls="hallados" aria-activedescendant={hallados.length ? `hallado-${marcado}` : undefined}
                            onChange={(e) => { setTexto(e.target.value); setMarcado(0); setAviso(''); }} onKeyDown={alTeclear} />
                    </div>
                    {estantesDeAqui.length > 0 && (
                        <div className="max-w-sm">
                            <LiquidSelect value={estante?.id ?? null} onChange={(v) => alEstante(v || null)} clearable icon={LayoutGrid} ariaLabel="Estante" placeholder="Estante: escanéalo o elígelo"
                                options={estantesDeAqui.map((x) => ({ value: x.id, label: `${x.zona} · ${x.nombre}` }))} />
                        </div>
                    )}
                    {bajado?.error && <div className="flex flex-wrap items-center gap-2"><Notice variant="warning">{bajado.error}</Notice><Button variant="secondary" size="sm" onClick={bajar}>Intentar de nuevo</Button></div>}
                    {!bajado && <p className="text-label text-content-3">Preparando los productos…</p>}
                    {aviso && <Notice variant="warning">{aviso}</Notice>}
                    {hallados.length > 0 && (
                        <ul id="hallados" role="listbox" aria-label="Productos encontrados">
                            {hallados.map((p, i) => (
                                <li key={p.id} id={`hallado-${i}`} role="option" aria-selected={i === marcado} onClick={() => abrir(p)} onMouseEnter={() => setMarcado(i)}
                                    className={`flex items-center gap-3 min-h-[var(--tap-min)] p-2 rounded-xl cursor-pointer ${i === marcado ? 'bg-brand/10' : ''}`}>
                                    <IconoEnCaja className="overflow-hidden">
                                        {p.foto ? <FotoMiniatura src={p.foto} lado={40} className="w-full h-full object-contain" /> : <Package size={18} className="text-content-3" />}
                                    </IconoEnCaja>
                                    <span className="min-w-0">
                                        <span className="block text-body font-bold text-content truncate">{p.nombre}</span>
                                        <span className="block text-label text-content-3 truncate">{p.laboratorio}</span>
                                    </span>
                                </li>
                            ))}
                        </ul>
                    )}
                </section>
            )}
            <section data-surface="card" className="p-4 md:p-5" aria-label="Lo contado en esta zona">
                <TituloDeSeccion nivel="seccion" className="mb-1">{`Contado en ${zona.nombre}`}</TituloDeSeccion>
                {cargandoCapturas && !lista.length ? <LoadingState size="sm" label="Cargando" />
                    : lista.length ? <ul>{lista.map((c) => <FilaContada key={c.id ?? c.clave} c={c} estante={c.ubicacion_id ? estantes.find((x) => Number(x.id) === Number(c.ubicacion_id))?.nombre : null} yo={user} puede={mio(c)} onReintentar={reintentar} onCorregir={corregir} onQuitar={quitar} />)}</ul>
                        : <p className="py-4 text-body text-content-3">Todavía no hay nada contado aquí.</p>}
            </section>
        </>);
    }

    return (
        <GlassViewLayout icon={ClipboardCheck} title="Contar por zonas">
            <div className="px-2 py-4 pb-28 md:p-6 lg:p-8 space-y-4">
                {!datos ? (
                    error ? <div className="space-y-3"><Notice variant="danger">{error}</Notice><Button variant="secondary" onClick={cargar}>Intentar de nuevo</Button></div> : <LoadingState label="Cargando el conteo" />
                ) : (<>
                    <header data-surface="card" className="sticky top-0 lg:top-24 z-tabs px-4 py-3 space-y-2">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                            <Button variant="ghost" icon={ChevronLeft} onClick={() => navigate(`/conteo-inventario/${conteoId}`)}>Volver</Button>
                            <div className="flex-1 min-w-0">
                                <h2 className="text-body-xl font-black text-content truncate">{zona ? zona.nombre : datos.conteo.sucursal}</h2>
                                <p className="text-label text-content-3 tabular-nums">{[zona ? datos.conteo.sucursal : null, avance?.texto].filter(Boolean).join(' · ')}</p>
                            </div>
                            {esperan > 0 && <Button variant="secondary" size="sm" icon={RefreshCw} onClick={enviarAhora}>{`${esperan} por enviar`}</Button>}
                            {dirige && abierto && !editando && datos.zonas.length > 0 && <Button variant="secondary" icon={Settings2} onClick={() => setEditando(true)}>Zonas</Button>}
                            {zona && abierto && <Button icon={CheckCircle2} disabled={enEsta > 0} title={enEsta > 0 ? `Falta enviar ${enEsta} para terminar` : undefined} onClick={terminar}>Terminar zona</Button>}
                        </div>
                        <BarraDeAvance avance={avance} etiqueta="Avance" />
                        <ContandoAhora vivo={vivo} conocido={(p) => buscarEnConteo(conteoId, null, p).porId?.nombre} />
                    </header>
                    {!abierto && <Notice variant="warning">Este conteo ya no está abierto.</Notice>}
                    {error && <Notice variant="danger">{error}</Notice>}
                    <div className={datos.zonas.length ? 'grid gap-4 lg:grid-cols-[240px_minmax(0,1fr)] items-start' : ''}>
                        {datos.zonas.length > 0 && (
                            <nav aria-label="Zonas" className="min-w-0">
                                <ListaDeZonas zonas={datos.zonas} activaId={zonaId} tomando={tomando} bloqueada={!abierto || !!captura} enEspera={(z) => cola.filter((c) => c.zona_id === z).length} onAbrir={pedirZona} />
                            </nav>
                        )}
                        <div className="min-w-0 space-y-4">{centro}</div>
                    </div>
                </>)}
            </div>
            <ConfirmModal isOpen={!!pregunta} title={pregunta?.titulo} message={pregunta?.texto} confirmText={pregunta?.boton} isDestructive={!!pregunta?.peligro} isProcessing={ocupado}
                onClose={() => setPregunta(null)}
                onConfirm={confirmar} />
        </GlassViewLayout>
    );
}
