/* Trazabilidad — el informe de un lote para una auditoría (2026-12-02).
 *
 * Pedido del usuario: el informe que se armaba a mano (DICLO K, Frenaler forte
 * jarabe) «quiero dejarlo ya para poder generarlo desde el portal», en vista
 * propia, para admin y Compras. Se busca el producto, se elige la recepción (o
 * el producto erróneo de proveedor) y sale el papel carta: datos, recepción,
 * movimientos, bitácora día por día y conclusión.
 *
 * Todo lo que se deduce vive en `utils/trazabilidad.js` (probado); el papel en
 * `utils/trazabilidadPapel.js`. Lo que quien emite tiene que revisar antes de
 * entregarlo (`avisos`) va en pantalla y NO en el papel. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Printer, Route } from 'lucide-react';
import GlassViewLayout from '../components/GlassViewLayout';
import ViewTabBar from '../components/common/ViewTabBar';
import { DataTable, DataRow, DataCell } from '../components/common/DataTable';
import Badge from '../components/common/Badge';
import Button from '../components/common/Button';
import Notice from '../components/common/Notice';
import LiquidSelect from '../components/common/LiquidSelect';
import { LoadingState } from '../components/common/StateViews';
import { buscarRecepciones, fetchInformeDeTrazabilidad } from '@nucleo/data/trazabilidad';
import { registrarEgreso } from '@nucleo/data/egreso';
import { armarInforme, leerRenglonDeFactura } from '@nucleo/utils/trazabilidad';
import { htmlDelInforme } from '@nucleo/utils/trazabilidadPapel';
import { fechaNumerica, horaSV } from '@nucleo/utils/fecha';
import { logoComoDataUrl, LOGO_DE_LA_EMPRESA } from '@nucleo/utils/marcaDeLaSala';
import { abrirVentanaDeImpresion, escribirEImprimir, VENTANA_BLOQUEADA } from '../plataforma/ventanaDeImpresion';

const VACIO = [];

const mensajeDe = (e) => (e?.code === '42501'
    ? 'Tu cargo no tiene permiso para ver la trazabilidad.'
    : 'No se pudo cargar. Intenta de nuevo.');

/** Los minutos del día en El Salvador, para saber si una franja de hoy ya terminó. */
const minutoDeAhora = () => {
    const [h, m] = String(horaSV()).split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
};

const TrazabilidadView = () => {
    const [texto, setTexto] = useState('');
    const [resultados, setResultados] = useState(VACIO);
    const [buscando, setBuscando] = useState(false);
    const [error, setError] = useState(null);
    const [elegido, setElegido] = useState(null);
    const [informe, setInforme] = useState(null);
    const [cargando, setCargando] = useState(false);
    const [areaId, setAreaId] = useState(null);
    const [logo, setLogo] = useState(null);
    const vuelta = useRef(0);

    useEffect(() => {
        logoComoDataUrl(LOGO_DE_LA_EMPRESA).then(setLogo).catch(() => setLogo(null));
    }, []);

    // Buscar al dejar de escribir. `vuelta` descarta la respuesta de una
    // búsqueda vieja que llega después de la nueva.
    useEffect(() => {
        const q = texto.trim();
        if (q.length < 2) { setResultados(VACIO); setBuscando(false); return undefined; } // eslint-disable-line react-hooks/set-state-in-effect -- limpiar al borrar
        setBuscando(true);
        const n = ++vuelta.current;
        const t = setTimeout(async () => {
            const { data, error: e } = await buscarRecepciones(q);
            if (n !== vuelta.current) return;
            setBuscando(false);
            setError(e ? mensajeDe(e) : null);
            setResultados(data);
        }, 350);
        return () => clearTimeout(t);
    }, [texto]);

    const abrir = useCallback(async (fila) => {
        setElegido(fila);
        setInforme(null);
        setAreaId(null);
        setCargando(true);
        const { data, error: e } = await fetchInformeDeTrazabilidad(fila.tipo, fila.ref_id);
        setCargando(false);
        if (e) { setError(mensajeDe(e)); setElegido(null); return; }
        setError(null);
        setInforme(data);
    }, []);

    const armado = useMemo(
        () => (informe ? armarInforme(informe, { areaId, minutoActual: minutoDeAhora() }) : null),
        [informe, areaId],
    );
    const html = useMemo(() => (armado ? htmlDelInforme(armado, { logo }) : ''), [armado, logo]);

    const imprimir = () => {
        const win = abrirVentanaDeImpresion({ ancho: 1000, alto: 900 });
        if (!win) { setError(VENTANA_BLOQUEADA); return; }
        const r = escribirEImprimir(win, html);
        if (!r.ok) { setError(r.motivo); return; }
        registrarEgreso('trazabilidad', {
            formato: 'pdf', filas: 1,
            detalle: { tipo: elegido?.tipo, id: elegido?.ref_id, producto: armado?.nombreProducto, lote: armado?.lote },
        });
    };

    const volver = () => { setElegido(null); setInforme(null); setError(null); };

    const filtersContent = elegido ? null : (
        <ViewTabBar tabs={[]} searchValue={texto} onSearchChange={setTexto} placeholder="Buscar producto o lote…" />
    );

    return (
        <GlassViewLayout icon={Route} title="Trazabilidad" filtersContent={filtersContent}>
            <div className="p-4 md:p-6 flex flex-col gap-4">
                {error && <Notice variant="danger">{error}</Notice>}

                {!elegido && (
                    <>
                        <p className="text-body-sm text-content-3 max-w-2xl">
                            Busca el producto y elige la compra. El informe dice de dónde vino el lote, dónde estuvo y en qué condiciones.
                        </p>
                        <DataTable error={error}
                            columns={[
                                { key: 'producto', label: 'Producto' },
                                { key: 'lote', label: 'Lote' },
                                { key: 'recibido', label: 'Recibido' },
                                { key: 'proveedor', label: 'Proveedor', hideBelow: 'md' },
                            ]}
                            movil={{ usarAccionDeFila: true }}
                            loading={buscando}
                            empty={{
                                icon: Route,
                                message: texto.trim().length < 2 ? 'Escribe el nombre del producto' : 'No hay compras de ese producto',
                            }}
                        >
                            {resultados.map((f, i) => {
                                const renglon = f.tipo === 'erroneo' ? leerRenglonDeFactura(f.renglon_factura) : null;
                                const lote = f.lote || renglon?.lotes?.[0] || null;
                                const vence = f.vence || renglon?.vences?.[0] || null;
                                return (
                                    <DataRow key={`${f.tipo}-${f.ref_id}`} index={i} onClick={() => abrir(f)}>
                                        <DataCell>
                                            <div className="text-body-sm font-black text-content">
                                                {renglon?.descripcion || f.nombre}
                                            </div>
                                            {f.tipo === 'erroneo' && (
                                                <div className="mt-0.5"><Badge variant="warning" size="sm">Producto erróneo</Badge></div>
                                            )}
                                        </DataCell>
                                        <DataCell>
                                            <div className="text-body-sm text-content">{lote || '—'}</div>
                                            {vence && <div className="text-caption text-content-3">Vence {fechaNumerica(vence)}</div>}
                                        </DataCell>
                                        <DataCell>
                                            <div className="text-body-sm text-content">{fechaNumerica(f.fecha)}</div>
                                            <div className="text-caption text-content-3">{f.sucursal || '—'}</div>
                                        </DataCell>
                                        <DataCell hideBelow="md">
                                            <span className="text-body-sm text-content-2">{f.proveedor || '—'}</span>
                                        </DataCell>
                                    </DataRow>
                                );
                            })}
                        </DataTable>
                    </>
                )}

                {elegido && (
                    <>
                        <div className="flex flex-wrap items-center gap-2">
                            <Button variant="secondary" size="sm" icon={ArrowLeft} onClick={volver}>Otra búsqueda</Button>
                            {armado?.areas.length > 1 && (
                                <div className="w-56">
                                    <LiquidSelect
                                        value={armado.area?.id ?? null}
                                        onChange={(v) => setAreaId(v ? Number(v) : null)}
                                        options={armado.areas.map((a) => ({ value: a.id, label: `Bitácora: ${a.nombre}` }))}
                                        placeholder="Área de la bitácora"
                                        clearable={false}
                                    />
                                </div>
                            )}
                            <div className="flex-1" />
                            <Button icon={Printer} onClick={imprimir} disabled={!armado}>Imprimir o guardar PDF</Button>
                        </div>

                        {cargando && <LoadingState label="Armando el informe…" />}

                        {armado && armado.avisos.length > 0 && (
                            <Notice variant="warning" bloque>
                                <div className="font-bold mb-1">Revisa antes de entregarlo</div>
                                <ul className="list-disc pl-5 space-y-0.5">
                                    {armado.avisos.map((a) => <li key={a}>{a}</li>)}
                                </ul>
                            </Notice>
                        )}

                        {armado && (
                            <div data-surface="card" className="p-2 md:p-3">
                                {/* El papel tal cual sale: lo que se ve es lo que se imprime. */}
                                <iframe
                                    title="Vista previa del informe"
                                    srcDoc={html}
                                    className="w-full h-[75vh] bg-white rounded-[var(--card-radius)]"
                                    sandbox="allow-same-origin"
                                />
                            </div>
                        )}
                    </>
                )}
            </div>
        </GlassViewLayout>
    );
};

export default TrazabilidadView;
