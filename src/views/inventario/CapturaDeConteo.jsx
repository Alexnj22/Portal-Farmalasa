// Lo que se cuenta de UN producto en una zona, en el portal. Todo con el
// teclado: el lote se elige con las flechas y Enter (nunca viene elegido: hay
// que mirar la caja), Enter pasa al campo que sigue y en la cantidad guarda.
// Esc cancela. Gemela de `HojaDeCaptura` de la app.
//
// A ciegas: aquí nunca se dice cuánto espera el sistema.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Package, X } from 'lucide-react';
import Button from '../../components/common/Button';
import FotoMiniatura from '../../components/common/FotoMiniatura';
import Notice from '../../components/common/Notice';
import PortalInput from '../../components/common/PortalInput';
import SegmentedControl from '../../components/common/SegmentedControl';
import TituloDeSeccion from '../../components/common/TituloDeSeccion';
import { anotarEnConteo } from '@nucleo/data/conteoPorZonas';
import { armarCaptura, capturaInicial, claveDeLote, conBarra, conPrecioDelLote, faltaEnCaptura, lotesParaCapturar, preciosDelLote, preguntaDeLote, rotuloDeOpcion, sumaDeCapturas, comoContado, yaContado } from '@nucleo/utils/capturaPorZonas';
import { avisoDeVence, venceDeCaja, venceEnCaja } from '@nucleo/utils/inventarioInicial';
import { repetidoAlGuardar } from '@nucleo/utils/conteoEnVivo';
import { useProductoEnVivo } from '@nucleo/hooks/useConteoEnVivo';
import useRafagaDelLector from '@plataforma/useRafagaDelLector';
import { hoySV } from '@nucleo/utils/fecha';
import { formatMoney, formatQty } from '@nucleo/utils/formatNumber';

export default function CapturaDeConteo({ conteoId, zona, estante = null, producto, simple, capturas, corregir = null, dirige, userId, vivo = null, onCerrar, onGuardado }) {
    const presentaciones = producto.presentaciones ?? [];
    const [f, setF] = useState(() => capturaInicial(producto, corregir, corregir?.vence ? venceEnCaja(corregir.vence) : ''));
    const [marcado, setMarcado] = useState(0);        // el lote bajo las flechas
    const [error, setError] = useState('');
    const [guardando, setGuardando] = useState(false);
    const [pregunta, setPregunta] = useState(null);   // { f, linea, antes, titulo, detalle, sumar, puede, ajena }
    const repetida = pregunta?.f === f ? pregunta : null;    // cambiar algo la quita
    const enVivo = useProductoEnVivo(vivo, producto.id);
    const listaRef = useRef(null);
    const cajaRef = useRef(null);
    const campo = (k) => cajaRef.current?.querySelector(`[data-campo="${k}"]`);
    const enfocar = (k) => { if (k === 'elegir') listaRef.current?.focus(); else { const c = campo(k); c?.focus(); c?.select?.(); } };

    const lotes = useMemo(() => [...lotesParaCapturar(producto, f.presentacion), 'otro'], [producto, f.presentacion]);
    const elegido = f.elegido && f.elegido !== 'otro' ? lotes.find((l) => l !== 'otro' && claveDeLote(l) === f.elegido) ?? null : null;
    const otro = f.elegido === 'otro';
    const preguntas = preguntaDeLote(producto);
    const primero = producto.regulado ? 'lote' : 'vence';
    const venceIso = f.vence.trim() ? venceDeCaja(f.vence) : null;
    const fecha = elegido ? elegido.vence : venceIso;
    const aviso = simple ? null : avisoDeVence(fecha, hoySV());
    const precios = simple ? [] : preciosDelLote(producto, elegido ? elegido.lote : otro ? f.lote : null, f.presentacion);
    const sinFecha = !simple && f.elegido && !fecha && (producto.regulado || producto.perecedero);

    // Otra caja escaneada con ésta abierta: lo escrito queda como estaba.
    const antesDelLector = useRef(null);
    useRafagaDelLector(true, {
        alEmpezar: () => { antesDelLector.current = f; },
        alLeer: () => { if (antesDelLector.current) setF(antesDelLector.current); setError('Escaneaste otra caja. Primero guarda o cancela este producto.'); },
    });

    // Al abrir, el teclado queda en lo primero que hay que contestar.
    useEffect(() => { enfocar(simple || corregir ? 'cantidad' : 'elegir'); }, []); // eslint-disable-line react-hooks/exhaustive-deps
    // «Otro lote» recién pintó sus campos.
    useEffect(() => { if (otro && !corregir) enfocar(primero); }, [otro]); // eslint-disable-line react-hooks/exhaustive-deps

    const poner = (k, v) => { setF((x) => ({ ...x, [k]: v })); setError(''); };
    const elegirLote = (l) => {
        setF((x) => conPrecioDelLote({ ...x, elegido: l === 'otro' ? 'otro' : claveDeLote(l) }, producto, l === 'otro' ? x.lote : l.lote));
        setError('');
        setMarcado(lotes.indexOf(l));
        if (l === 'otro') { if (otro) enfocar(primero); } else enfocar('precio');
    };
    const enLotes = (e) => {
        const paso = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (paso) { e.preventDefault(); setMarcado((i) => (i + paso + lotes.length) % lotes.length); } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); elegirLote(lotes[Math.min(marcado, lotes.length - 1)]); }
    };

    const enviar = async (linea) => {
        setPregunta(null);
        setGuardando(true);
        const r = await anotarEnConteo(conteoId, linea);
        setGuardando(false);
        if (r.error) { setError(r.error); enfocar('cantidad'); return; }
        onGuardado({ enEspera: !!r.enEspera, linea });
    };
    const guardar = () => {
        if (guardando) return;
        const falta = faltaEnCaptura({ ...f, elegido: elegido ? 'conocido' : otro ? 'otro' : null, venceIso }, { producto, simple });
        if (falta) { setError(falta.texto); enfocar(falta.campo === 'lote' && !otro ? 'elegir' : falta.campo); return; }
        const linea = armarCaptura(f, { producto, zona, elegido, simple, venceIso, vencido: aviso?.vencido, corregir, estante });
        const antes = yaContado(capturas, linea).filter((c) => c !== corregir);
        const { confirmado, pregunta: ya } = repetidoAlGuardar({ lineas: enVivo.lineas, aqui: comoContado(antes), linea, yo: userId, corregir, dirige, donde: zona.nombre });
        linea.confirmado = confirmado;
        if (ya) { setPregunta({ f, linea, ...ya, sumar: 'Es otro estante, sumar', puede: ya.puedeCorregir, ajena: true }); return; }
        if (!antes.length) { enviar(linea); return; }
        const total = sumaDeCapturas(antes);
        setPregunta({ f, linea, antes, titulo: `Ya contaste ${formatQty(total)}`, detalle: `Es el mismo producto y lote en ${zona.nombre}.`, sumar: `Sumar: quedan ${formatQty(total + linea.cantidad)}`, puede: true });
    };
    const orden = ['lote', 'vence', 'precio', 'cantidad'];
    const enter = (k) => (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const sigue = orden[orden.indexOf(k) + 1];
        if (sigue) enfocar(sigue); else guardar();
    };
    const escape = (e) => { if (e.key === 'Escape' && !guardando) { e.stopPropagation(); if (repetida) { setPregunta(null); enfocar('cantidad'); } else onCerrar(); } };

    return (
        <section ref={cajaRef} data-surface="card" aria-label={`Contar ${producto.nombre}`} onKeyDown={escape} className="p-4 md:p-5 space-y-4">
            <div className="flex items-start gap-3">
                <div className="w-16 h-16 shrink-0 rounded-xl overflow-hidden bg-surface-input flex items-center justify-center">
                    {producto.foto ? <FotoMiniatura src={producto.foto} lado={64} className="w-full h-full object-contain" /> : <Package size={24} className="text-content-3" />}
                </div>
                <div className="flex-1 min-w-0">
                    <TituloDeSeccion nivel="tarjeta">{producto.nombre}</TituloDeSeccion>
                    <p className="text-label text-content-3">{[estante && !corregir ? estante.nombre : null, producto.laboratorio, presentaciones.length === 1 ? `Se cuenta por ${presentaciones[0].nombre.toLowerCase()}` : null, corregir ? 'Corrigiendo lo contado' : null].filter(Boolean).join(' · ')}</p>
                </div>
                <Button variant="ghost" icon={X} iconOnly aria-label="Cancelar" disabled={guardando} onClick={onCerrar} />
            </div>
            {enVivo.abierto && <Notice variant="warning">{enVivo.abierto}</Notice>}
            {!repetida && enVivo.textos.length > 0 && <Notice variant="info">{enVivo.textos.slice(0, 4).map((t) => <span key={t} className="block">{t}</span>)}</Notice>}
            {presentaciones.length > 1 && (
                <SegmentedControl label="Se cuenta por" value={f.presentacion} onChange={(v) => { setF((x) => conPrecioDelLote({ ...x, presentacion: v, elegido: otro ? 'otro' : null }, producto, otro ? x.lote : null)); setError(''); }}
                    options={presentaciones.map((p) => ({ value: p.nombre, label: p.nombre }))} />
            )}
            {!presentaciones.length && <Notice variant="danger">Este producto no tiene presentaciones activas.</Notice>}
            {!simple && (
                <div>
                    <p id="pregunta-lote" className="text-label font-bold text-content-2 mb-2">{preguntas.pregunta}</p>
                    <div ref={listaRef} role="radiogroup" aria-labelledby="pregunta-lote" aria-activedescendant={`lote-${marcado}`} tabIndex={0} onKeyDown={enLotes}
                        style={{ outline: 'none' }} className="group flex flex-wrap gap-2">
                        {lotes.map((l, i) => {
                            const activo = l === 'otro' ? otro : claveDeLote(l) === f.elegido;
                            return (
                                <button key={l === 'otro' ? 'otro' : claveDeLote(l)} id={`lote-${i}`} type="button" role="radio" aria-checked={activo} tabIndex={-1} onClick={() => elegirLote(l)}
                                    className={`min-h-[var(--tap-min)] px-4 py-2 rounded-xl border text-left transition-colors active:scale-[0.97]
                                        ${activo ? 'bg-brand/15 border-brand text-brand-text' : 'bg-surface-input border-border-input text-content hover:border-brand/40'}
                                        ${i === marcado ? 'group-focus:outline group-focus:outline-2 group-focus:outline-brand' : ''}`}>
                                    <span className="block text-body font-bold">{l === 'otro' ? preguntas.otro : rotuloDeOpcion(l, producto).titulo}</span>
                                    <span className={`block text-caption ${l.vencidos ? 'text-danger-text' : 'text-content-3'}`}>
                                        {l === 'otro' ? 'Escribirlo' : rotuloDeOpcion(l, producto).detalle}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 items-end">
                {otro && !simple && (<>
                    {producto.regulado && <PortalInput name="conteo-lote" data-campo="lote" label="Lote" value={f.lote} autoComplete="off" onChange={(e) => { const lote = e.target.value.toUpperCase().slice(0, 40); setF((x) => conPrecioDelLote({ ...x, lote }, producto, lote)); setError(''); }} onKeyDown={enter('lote')} />}
                    <PortalInput name="conteo-vence" data-campo="vence" label="Vence (mes/año)" placeholder="mm/aa" inputMode="numeric" value={f.vence} autoComplete="off" onChange={(e) => poner('vence', conBarra(e.target.value))} onKeyDown={enter('vence')} />
                </>)}
                <PortalInput name="conteo-precio" data-campo="precio" label="Precio impreso" prefix="$" inputMode="decimal" value={f.precio} autoComplete="off" onChange={(e) => poner('precio', e.target.value.replace(/[^\d.,]/g, ''))} onKeyDown={enter('precio')} />
                <PortalInput name="conteo-cantidad" data-campo="cantidad" label="Cuántos hay" inputMode="numeric" maxLength={20} value={f.cantidad} autoComplete="off" onChange={(e) => poner('cantidad', e.target.value.replace(/\D/g, ''))} onKeyDown={enter('cantidad')} />
            </div>
            {precios.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-caption text-content-2">{precios.length === 1 ? 'Precio que ya tiene este lote. Revisa que sea el de la caja:' : 'Este lote tiene varios precios. Elige el de la caja:'}</span>
                    {precios.map((p) => <Button key={p} variant="secondary" size="sm" onClick={() => { poner('precio', p.toFixed(2)); enfocar('cantidad'); }}>{formatMoney(p)}</Button>)}
                </div>
            )}
            {aviso && <Notice variant={aviso.vencido ? 'danger' : 'warning'}>{`${aviso.texto}${aviso.vencido ? ' Se guarda aparte, en vencidos.' : ''}`}</Notice>}
            {sinFecha && <Notice variant="warning">Está sin fecha de vencimiento. Queda por completar.</Notice>}
            {error && <Notice variant="danger">{error}</Notice>}
            {repetida ? (
                <div role="alertdialog" aria-label="Ya estaba contado" className="space-y-3">
                    <Notice variant="warning"><strong>{repetida.titulo}.</strong> {repetida.detalle}</Notice>
                    <div className="flex flex-wrap gap-2">
                        <Button autoFocus onClick={() => enviar(repetida.linea)}>{repetida.sumar}</Button>
                        {repetida.puede && <Button variant="secondary" onClick={() => enviar({ ...repetida.linea, reemplaza: [...repetida.linea.reemplaza, ...repetida.antes] })}>{`Corregir: quedan ${formatQty(repetida.linea.cantidad)}`}</Button>}
                        {repetida.ajena
                            ? <Button variant="ghost" onClick={onCerrar}>No contarlo</Button>
                            : <Button variant="ghost" onClick={() => { setPregunta(null); enfocar('cantidad'); }}>Cancelar</Button>}
                    </div>
                </div>
            ) : (
                <div className="flex items-center gap-3">
                    <Button loading={guardando} disabled={guardando || !presentaciones.length} onClick={guardar}>{corregir ? 'Guardar' : 'Guardar y seguir'}</Button>
                    <span className="text-caption text-content-3">Enter pasa al siguiente. Esc cancela.</span>
                </div>
            )}
        </section>
    );
}
