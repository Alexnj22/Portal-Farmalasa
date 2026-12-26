import React, { useState, useEffect, useMemo } from 'react';
import ListRow from '../../components/common/ListRow';
import Button from '../../components/common/Button';
import { SkeletonText, LoadingState } from '../../components/common/StateViews';
import { ArrowLeft, CheckCircle2, Package, TrendingUp, Building2, CircleSlash, EyeOff, CalendarClock, Boxes } from 'lucide-react';
import Notice from '../../components/common/Notice';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import BuscadorDeProducto from '../../components/common/BuscadorDeProducto';
import PortalInput from '../../components/common/PortalInput';
import { HerramientasModal, PieModal } from './LanzadorSolicitud';
import { useAuth } from '@nucleo/context/AuthContext';
import {
    fetchProductPreciosForMinMax, fetchCurrentStockParams, insertMinMaxChangeRequest,
    fetchMinMaxContextoVenta,
} from '@nucleo/data/minmaxRequests';
import { ERP_NAMES } from '../productos/tabminmax/constants';
import { effectiveMinMaxPair } from '@nucleo/data/stockParams';
import { fetchMinimoDeDespacho } from '@nucleo/data/dispatchRules';
import { parMinMaxValido, motivosQueExigenExplicacion, ajusteSinCambio, AVISO_VENTAS_SIN_LEER, fmtUltimaVenta, solicitudDeMinMax, mensajeDeMinMax } from '@nucleo/utils/minmaxSolicitud';
import PortalTextarea from '../../components/common/PortalTextarea';
import { presentacionDominante, equivalenteEnCajas, presentacionesDelProducto, avisoDeEnvioMinMax } from '@nucleo/utils/minmaxSolicitud';
import FotoMiniatura from '../../components/common/FotoMiniatura';

// La presentación de referencia y su equivalente: núcleo (`minmaxSolicitud`), lo mismo de la app.
const dominantPres = presentacionDominante;
const fmtEquiv = equivalenteEnCajas;

/* ── Form: propone min/max para un producto+sucursal ── */
function RequestForm({ product, erp, user, onBack, onSuccess }) {
  const [current, setCurrent]   = useState(null);   // { min, max } actuales
  const [loadingCur, setLoadingCur] = useState(false);
  const [sinLeer, setSinLeer] = useState(false);   // no se pudo leer lo que hay hoy
  const [vuelta, setVuelta] = useState(0);
  const [mn, setMn]             = useState('');
  const [mx, setMx]             = useState('');
  const [reason, setReason]     = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr]           = useState('');
  const [pres, setPres]         = useState([]);   // presentaciones del producto (factor/tipo)
  const [ventas, setVentas]     = useState(null); // { unidadesMes, ultimaVenta } — null = todavía no llegó

  // Presentaciones del producto (para mostrar el factor y el equivalente en cajas)
  useEffect(() => {
    let cancelled = false;
    fetchProductPreciosForMinMax(product.id)
      .then(({ data }) => {
        if (cancelled) return;
        setPres(presentacionesDelProducto(data));
      });
    return () => { cancelled = true; };
  }, [product.id]);
  const domPres = dominantPres(pres);

  // Lo menos que Bodega envía de este producto. undefined = todavía no se sabe.
  const [envio, setEnvio] = useState(undefined);   // { minimo } | { fallo: true }
  useEffect(() => {
    let cancelled = false;
    setEnvio(undefined);
    fetchMinimoDeDespacho(product.id)
      .then(minimo => { if (!cancelled) setEnvio({ minimo }); })
      .catch(() => { if (!cancelled) setEnvio({ fallo: true }); });
    return () => { cancelled = true; };
  }, [product.id]);

  // Carga el min/max efectivo actual (manual ?? calculado) al elegir sucursal,
  // junto con el contexto de venta. Las dos consultas van en paralelo y el
  // formulario se destraba con la primera: el MIN·MAX de hoy es lo que decide
  // si se puede proponer algo, y las ventas son para leer, no para bloquear.
  useEffect(() => {
    if (!erp) { setCurrent(null); setVentas(null); return; }
    let cancelled = false;
    setLoadingCur(true);
    setVentas(null);
    setSinLeer(false);
    fetchCurrentStockParams(product.id, erp)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          mensajeAmigable(error); // avisa a Soporte
          setCurrent(null); setSinLeer(true); setLoadingCur(false);
          return;
        }
        const ef = effectiveMinMaxPair(data);
        setCurrent({
          min: ef.min,
          max: ef.max,
          // La reserva del borrador: mismo conteo, misma ventana de 180 días,
          // y es lo único que tienen 654 de las 759 filas sin `units_sold_6m`
          // en Salud 1. Ver el comentario de `fetchCurrentStockParams`.
          sales6m: data?.units_sold_6m ?? data?.draft_units_sold ?? null,
          oculto: data?.is_hidden === true,
        });
        setLoadingCur(false);
      });
    fetchMinMaxContextoVenta(product.id, erp)
      .then(ctx => { if (!cancelled) setVentas(ctx); });
    return () => { cancelled = true; };
  }, [erp, product.id, vuelta]);

  // Lo propuesto, ya en números. `null` = el campo está vacío.
  const nMin = mn.trim() === '' ? null : Number.parseInt(mn, 10);
  const nMax = mx.trim() === '' ? null : Number.parseInt(mx, 10);
  const esCero = nMin === 0 && nMax === 0;

  // Las razones que se MUESTRAN mientras se escribe. Se callan hasta que el
  // MIN·MAX de hoy terminó de cargar: con `current` todavía en null, la regla
  // «no tiene parámetros» se dispararía sola y diría una falsedad por medio
  // segundo. La del envío NO se calla — ver `submit`.
  const motivosVisibles = useMemo(
    () => (!erp || loadingCur || sinLeer || esCero ? [] : motivosQueExigenExplicacion(current, nMin, nMax)),
    [erp, loadingCur, sinLeer, esCero, current, nMin, nMax]);
  // El 0 · 0 exige motivo igual, pero lo explica su propio aviso —con la
  // consecuencia adentro—, no una viñeta que repita la misma frase.
  const motivoObligatorio = esCero || motivosVisibles.length > 0;

  // ── Lo que esta propuesta NO puede hacer (2026-08-14) ────────────────────
  // Dos callejones sin salida que el formulario dejaba entrar y que sólo se
  // descubrían al intentar aprobar —o ni eso—:
  //
  //  · **Oculto.** Ocultar un producto lo deja en «— · —» y
  //    `approve_minmax_request` se niega (PRODUCT_HIDDEN). La solicitud nacía
  //    muerta y se quedaba pendiente para siempre.
  //  · **Sin cambio.** Pedir el par que la sala ya tiene. El caso que lo
  //    reportó: «— · —» → 0 · 0, que se ve distinto y es lo mismo — el pedido
  //    entra por MAX > 0 y ahí «—» vale 0. Cuatro de las cinco propuestas
  //    pendientes de Salud 2 eran exactamente eso.
  //
  // Se avisa acá, con el producto ya elegido, y no al apretar Enviar: escribir
  // un motivo entero para que después te digan que no servía es peor que no
  // poder empezar.
  const productoOculto = !!current?.oculto;
  const sinCambio      = !loadingCur && !sinLeer && !productoOculto && ajusteSinCambio(current, nMin, nMax);
  const avisoEnvio     = avisoDeEnvioMinMax(envio?.minimo, nMin, nMax);
  const envioSinLeer   = envio === undefined || !!envio?.fallo;
  const bloqueado      = sinLeer || productoOculto || sinCambio || !!avisoEnvio || envioSinLeer;

  const submit = async () => {
    setErr('');
    if (!erp) { setErr('Elige una sucursal'); return; }
    if (productoOculto) { setErr(`Este producto está oculto en ${ERP_NAMES[Number(erp)] || 'la sucursal'}. Primero hay que mostrarlo de nuevo en Mín/Máx.`); return; }
    const newMin = nMin;
    const newMax = nMax;
    if (newMin === null || newMax === null || Number.isNaN(newMin) || Number.isNaN(newMax)) { setErr('Completa MIN y MAX'); return; }
    if (newMin < 0 || newMax < 0) { setErr('Los valores no pueden ser negativos'); return; }
    if (!parMinMaxValido(newMin, newMax)) {
      setErr(newMin === 0
        ? 'Con el MIN en 0, el MAX solo puede ser 0 o 1. En 0 deja de reponerse.'
        : 'MAX debe ser mayor al MIN');
      return;
    }
    if (ajusteSinCambio(current, newMin, newMax)) {
      setErr(`${ERP_NAMES[Number(erp)] || 'La sucursal'} ya está en MIN ${newMin} · MAX ${newMax}. Esta solicitud no cambia nada.`);
      return;
    }
    if (avisoEnvio) { setErr(avisoEnvio); return; }
    // Acá SÍ se evalúa con lo que haya: si el MIN·MAX de hoy no llegó, `current`
    // es null y eso ya es una razón («todavía no tiene»). Callarse cuando no se
    // sabe sería justo al revés.
    if (motivosQueExigenExplicacion(current, newMin, newMax).length && !reason.trim()) {
      setErr('Este ajuste necesita un motivo.');
      return;
    }

    setSubmitting(true);
    try {
      const { error } = await insertMinMaxChangeRequest(solicitudDeMinMax({
        producto: product, erpSucursalId: erp, actual: current, ventas,
        min: newMin, max: newMax, motivo: reason, usuario: user,
      }));
      // La entrada de la bitácora la anota `insertMinMaxChangeRequest` (D3).
      if (error) throw error;

      // El aviso al aprobador ya NO se manda desde acá: lo crea el trigger
      // `notificar_solicitud_minmax` en la misma transacción que la solicitud.
      // Antes salía de un `try/catch` no-fatal después del insert, y el
      // resultado medido fue cero notificaciones en toda la historia de la
      // tabla: la solicitud quedaba creada y nadie se enteraba.

      onSuccess();
    } catch (e) {
      // Las reglas que también vive la base tienen su propia frase: sin esto
      // llegan como «new row violates check constraint "mmcr_…"» —o con el
      // rótulo crudo del disparador—, que no le dice nada a quien está
      // proponiendo un máximo.
      const msg = e.message ?? '';
      setErr(mensajeDeMinMax(msg, ERP_NAMES[Number(erp)] || 'la sucursal'));
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 flex-1 min-h-0">
      <div className="flex items-center gap-2 shrink-0">
        <Button variant="secondary" size="xs" icon={ArrowLeft} iconOnly onClick={onBack} />
        <div className="shrink-0 w-10 h-10 rounded-lg overflow-hidden bg-surface-card-hover border border-divider flex items-center justify-center">
          {product.foto_url
            ? <FotoMiniatura src={product.foto_url} lado={40} className="w-full h-full object-contain" />
            : <Package size={16} className="text-content-3" />}
        </div>
        <div className="flex-1 min-w-0">
          <p className="text-body-sm font-black text-content truncate">{product.nombre}</p>
          {product.principio_activo && <p className="text-caption text-success-text font-semibold truncate">{product.principio_activo}</p>}
          <p className="text-caption text-content-3 truncate">
            {ERP_NAMES[Number(erp)] || 'Sucursal'}{product.laboratorio_nombre ? ` · ${product.laboratorio_nombre}` : ''}
          </p>
        </div>
      </div>

      <div className="flex flex-col gap-3 flex-1 overflow-y-auto overscroll-contain [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
        {/* Actual + contexto de ventas */}
        {erp && (
          <div className="rounded-2xl border border-divider bg-surface-card-hover/60 px-3.5 py-2.5 flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-caption font-black text-content-2 uppercase tracking-widest">En uso ahora</span>
              {loadingCur ? <LoadingState variant="inline" /> : (
                <div className="text-right">
                  <span className="text-label font-bold text-content-2">
                    MIN <span className="text-chart-4-text">{current?.min ?? '—'}</span> · MAX <span className="text-chart-1-text">{current?.max ?? '—'}</span> <span className="text-content-3 font-medium">und</span>
                  </span>
                  {(fmtEquiv(current?.min, pres) || fmtEquiv(current?.max, pres)) && (
                    <div className="text-micro text-content-3 font-semibold">
                      {fmtEquiv(current?.min, pres) || '—'} · {fmtEquiv(current?.max, pres) || '—'}
                    </div>
                  )}
                </div>
              )}
            </div>
            {/* ── Qué tan viva está la venta (2026-08-14) ────────────────────
                «Vendidas en 6 meses» sola no distingue un producto que dejó de
                venderse de uno que vende poco y constante: 26 unidades pueden
                ser 26 el mes pasado o 26 repartidas y la última hace ocho
                meses. Medido en Salud 2: NORGESIC tenía 26 en seis meses y su
                última venta era del 20 de enero — siete meses atrás. Con esa
                fecha a la vista, «bajó su venta» se lee distinto.

                Mientras la consulta viaja va el mismo girito que usa el par de
                arriba, no un «—»: un guión ya significa «no vendió» en esta
                misma tarjeta, y usarlo también para «todavía no sé» sería
                decir un hecho que no se sabe. Si la consulta falla, `unidadesMes`
                llega en null y ahí sí va el guión — nunca un 0. */}
            {!loadingCur && (
              <div className="flex items-center justify-between gap-2 border-t border-divider pt-1.5">
                <span className="text-caption font-black text-content-2 uppercase tracking-widest flex items-center gap-1 shrink-0">
                  <TrendingUp size={11} className="text-success" /> Vendidas
                </span>
                <div className="flex items-end gap-3">
                  <div className="flex flex-col items-end leading-tight">
                    <span className="text-micro text-content-3 font-semibold">este mes</span>
                    <span className="text-label font-bold text-content-2 tabular-nums">
                      {ventas === null ? <LoadingState variant="inline" size="sm" />
                        : ventas.unidadesMes != null ? Number(ventas.unidadesMes).toLocaleString('es-SV') : '—'}
                    </span>
                  </div>
                  <div className="flex flex-col items-end leading-tight">
                    <span className="text-micro text-content-3 font-semibold">6 meses</span>
                    <span className="text-label font-bold text-content-2 tabular-nums">
                      {current?.sales6m != null ? Number(current.sales6m).toLocaleString('es-SV') : '—'}
                    </span>
                  </div>
                </div>
              </div>
            )}
            {/* Lo que hay en el estante, al lado de lo que se vende: «no se
                venden» con 200 unidades paradas y «no se venden» con 2 son dos
                decisiones distintas, y hasta hoy sólo se veía la mitad.

                Se cuenta igual que en el pedido (`_inv_agg` de
                `get_pedido_preview`), así que el número de acá es el mismo que
                después decide qué se repone. Los vencidos van aparte, no
                restados: están físicamente ahí y no se pueden vender —sumarlos
                mentiría sobre lo disponible, esconderlos mentiría sobre por qué
                el estante se ve lleno—, y sólo aparecen si los hay. */}
            {!loadingCur && (
              <div className="flex items-center justify-between gap-2 border-t border-divider pt-1.5">
                <span className="text-caption font-black text-content-2 uppercase tracking-widest flex items-center gap-1 shrink-0">
                  <Boxes size={11} className="text-chart-1-text" /> Existencia
                </span>
                {ventas === null
                  ? <LoadingState variant="inline" size="sm" />
                  : (
                    <div className="text-right">
                      <span className="text-label font-bold text-content-2 tabular-nums">
                        {ventas.existencia != null ? `${Number(ventas.existencia).toLocaleString('es-SV')} und` : '—'}
                      </span>
                      {fmtEquiv(ventas.existencia, pres) && (
                        <div className="text-micro text-content-3 font-semibold">{fmtEquiv(ventas.existencia, pres)}</div>
                      )}
                      {Number(ventas.existenciaVencida) > 0 && (
                        <div className="text-micro text-danger-text font-semibold">
                          + {Number(ventas.existenciaVencida).toLocaleString('es-SV')} vencidas
                        </div>
                      )}
                    </div>
                  )}
              </div>
            )}
            {!loadingCur && (
              <div className="flex items-center justify-between gap-2 border-t border-divider pt-1.5">
                <span className="text-caption font-black text-content-2 uppercase tracking-widest flex items-center gap-1 shrink-0">
                  <CalendarClock size={11} className="text-chart-4-text" /> Última venta
                </span>
                {ventas === null
                  ? <LoadingState variant="inline" size="sm" />
                  : <span className={`text-label font-bold text-right ${ventas.ultimaVenta ? 'text-content-2' : 'text-content-3'}`}>
                      {ventas.fallo ? '—' : fmtUltimaVenta(ventas.ultimaVenta)}
                    </span>}
              </div>
            )}
          </div>
        )}

        {/* Pegado a los datos que faltan: abajo quedaba fuera de la vista. */}
        {!sinLeer && ventas?.fallo && (
          <Notice variant="danger" bloque>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <span>{AVISO_VENTAS_SIN_LEER}</span>
              <Button variant="secondary" size="sm" onClick={() => setVuelta(v => v + 1)}>Volver a intentar</Button>
            </div>
          </Notice>
        )}

        {/* Oculto: no hay ajuste posible, y decirlo acá evita escribir el resto
            del formulario para nada. El camino de vuelta se nombra —«mostrarlo
            de nuevo en Min/Max»— porque si no el aviso es una puerta cerrada
            sin llave. */}
        {productoOculto && (
          <Notice variant="danger" icon={EyeOff}>
            Este producto está <b>oculto</b> en {ERP_NAMES[Number(erp)] || 'la sucursal'}. No
            entra en sus pedidos y no hay MIN ni MAX que ajustar. Para reponerlo otra vez, hay que
            mostrarlo de nuevo desde Mín/Máx.
          </Notice>
        )}

        {/* Aviso: valores en unidades + factor de presentación */}
        <div className="flex items-start gap-2 rounded-xl bg-chart-1/10 border border-chart-1/30 px-3 py-2">
          <Package size={13} className="text-chart-1-text mt-0.5 shrink-0" />
          <div className="text-caption text-chart-1-text font-medium leading-snug">
            Escribe MIN y MAX en <b>unidades</b>.
            {domPres && <> <b>{domPres.factor} und = 1 {domPres.tipo?.trim() || 'caja'}</b>.</>}
            {domPres?.descripcion && <div className="text-micro text-chart-1-text/80 mt-0.5">Factor calculado: {domPres.descripcion}</div>}
          </div>
        </div>

        {/* Nuevos valores */}
        <div className="grid grid-cols-2 gap-2">
          <PortalInput
              label="Nuevo MIN (und) *" name="minmax-min" tono="chart-4"
              type="number" min="0" value={mn} inputClassName="text-right"
              onChange={e => { setMn(e.target.value); setErr(''); }}
          />
          <PortalInput
              label="Nuevo MAX (und) *" name="minmax-max" tono="chart-1"
              type="number" min="0" value={mx} inputClassName="text-right"
              onChange={e => { setMx(e.target.value); setErr(''); }}
          />
        </div>

        {/* Acá vivía un botón «Dejar en cero» que escribía 0 y 0 en los dos
            campos de arriba. Se quitó el 2026-08-13 por redundante: los campos
            aceptan el 0 y están a un centímetro, así que el botón era un
            segundo camino al mismo estado. Lo que sí hacía falta —decir qué
            significa el 0 · 0— no era el botón sino el aviso de abajo, que se
            queda: aparece solo, en cuanto los dos campos llegan a cero. */}
        {/* Pedir lo que ya está puesto. El caso que lo reportó: «— · —» → 0 · 0,
            que en pantalla se ven distinto y para el pedido son el mismo número
            —entra por MAX > 0, y ahí el «—» vale 0—. Se nombra el par de hoy
            para que quede claro qué es lo que ya está, en vez de un «no se
            puede» a secas. */}
        {sinCambio && (
          <Notice variant="warning" icon={CircleSlash}>
            {ERP_NAMES[Number(erp)] || 'La sucursal'} ya está en <b>MIN {nMin} · MAX {nMax}</b>
            {current?.min == null && nMin === 0 && nMax === 0
              ? '. El «—» de arriba equivale a 0. El producto ya no se repone.'
              : '.'} Esta solicitud no cambia nada.
          </Notice>
        )}

        {sinLeer && (
          <Notice variant="danger" bloque>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <span>No se pudo leer el Mín/Máx de hoy.</span>
              <Button variant="secondary" size="sm" onClick={() => setVuelta(v => v + 1)}>Volver a intentar</Button>
            </div>
          </Notice>
        )}
        {avisoEnvio && <Notice variant="danger" icon={Package}>{avisoEnvio}</Notice>}
        {envio?.fallo && <Notice variant="danger">No se pudo comprobar cómo envía Bodega este producto. Vuelve a abrirlo para reintentar.</Notice>}

        {/* El aviso del 0 · 0 se calla cuando el producto YA está apagado: ahí
            «deja de reponerse … no vuelve a entrar en los pedidos» sería falso
            —hace rato que no entra— y hacía pasar por consecuencia lo que era
            el estado de siempre. Es justo lo que se vio en la solicitud de CHIP
            DIGICEL del 2026-08-14. */}
        {esCero && !bloqueado && (
          <div className="flex items-start gap-2 rounded-xl bg-warning/10 border border-warning/30 px-3 py-2">
            <CircleSlash size={13} className="text-warning-text mt-0.5 shrink-0" />
            <div className="text-caption text-warning-text font-medium leading-snug">
              En cero, el producto <b>deja de reponerse</b>. No vuelve a entrar en los pedidos
              de {ERP_NAMES[Number(erp)] || 'la sucursal'} hasta que alguien le fije un MIN y un MAX.
              El motivo es obligatorio.
            </div>
          </div>
        )}

        {/* Motivo */}
        <div className="flex flex-col gap-1.5">
          <PortalTextarea
              label="Motivo" name="minmax-motivo"
              required={motivoObligatorio}
              value={reason}
              onChange={e => { setReason(e.target.value); setErr(''); }}
              rows={2}
              placeholder={motivoObligatorio ? 'Cuenta por qué este ajuste' : '¿Por qué este ajuste? (opcional)'}
          />
          {/* Por qué se lo estamos pidiendo. Sin esto, el badge «Requerido»
              aparece de golpe al teclear un número y parece un capricho. */}
          {motivosVisibles.map(m => (
            <p key={m} className="text-caption text-warning-text font-semibold leading-snug px-1">{m}</p>
          ))}
        </div>

        {err && <Notice variant="danger">{err}</Notice>}
      </div>

      {/* El envío va al PIE del modal, no al final del cuerpo: adentro del
          scroller había que llegar hasta abajo para encontrarlo, y con el
          teclado abierto en el teléfono quedaba fuera de la vista. */}
      <PieModal>
        <Button variant="secondary" onClick={onBack}>Volver</Button>
        <Button loading={submitting} disabled={bloqueado} onClick={submit}>
          {submitting ? 'Enviando…' : 'Enviar a aprobación'}</Button>
      </PieModal>
    </div>
  );
}

/* ── Main: busca producto → formulario ── */
export function FormularioMinMax({ selectedErp = null }) {
  const { user }       = useAuth();

  const [view, setView]   = useState('search'); // search | form | success
  const [picked, setPicked] = useState(null);

  // ── La búsqueda se resuelve en el servidor (2026-08-07) ────────────────
  // Esto bajaba el catálogo entero al navegador —los 5.205 productos activos,
  // en `count` + 5 tandas de 1.000 en paralelo— y lo filtraba con `smartFilter`
  // en memoria. Medido: 6 peticiones y 4.462 ms de mediana hasta ver el primer
  // resultado, con tandas de entre 1,0 y 4,2 s cada una. Era, por lejos, el
  // modal más lento del tablero.
  //
  // El comentario anterior decía que moverlo al servidor «cambiaría el ranking
  // y es una decisión aparte». No hace falta que lo cambie: `tokenMatch` es
  // «cada token está en nombre + principio activo + laboratorio concatenados»,
  // que se escribe igual en SQL, y así está escrito en `buscar_productos_minmax`.
  // Lo único que sí cambia es el algoritmo del APROXIMADO —el que solo entra
  // cuando la búsqueda exacta no da nada—, y queda anotado en la migración.
  //
  // El cuerpo de la búsqueda —con su debounce medido— vive desde el 2026-08-15
  // en `BuscadorDeProducto`, que es el mismo primer paso que usa «pedir a otra
  // sala». Los números están anotados allá.

  if (view === 'success') {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3">
        <CheckCircle2 size={40} className="text-success" strokeWidth={1.5} />
        <div className="text-center">
          <p className="text-body-lg font-black text-content">Solicitud enviada</p>
          <p className="text-body-sm text-content-3 mt-1">Le avisamos al supervisor para que la apruebe.</p>
        </div>
      </div>
    );
  }

  if (view === 'form' && picked) {
    return (
      <RequestForm
        product={picked} erp={selectedErp} user={user}
        onBack={() => { setView('search'); setPicked(null); }}
        /* El buscador se remonta al volver a 'search' —es otro nodo del
           árbol— así que su texto y sus resultados se van solos. Antes había
           que limpiarlos a mano porque el estado vivía acá. */
        onSuccess={() => { setView('success'); setTimeout(() => { setView('search'); setPicked(null); }, 2600); }}
      />
    );
  }

  /* El buscador se mudó a `BuscadorDeProducto` (2026-08-15), cuando pedirle
     producto a otra sala desde Solicitudes necesitó exactamente el mismo primer
     paso. Lo que se comparte no es el dibujo sino el debounce de 150 ms —que se
     midió acá, contra 250 y contra bajarse el catálogo entero— y el piso de dos
     letras. Copiado, la próxima corrección habría tocado un solo lado. */
  return (
    <BuscadorDeProducto
      accentColor="var(--warning)"
      /* Acá la barra SÍ va a la ranura del encabezado del modal: es el envase
         de `ModalConRanuras` y ahí es donde vive, abierta y sin plegar. */
      EnvoltorioBusqueda={HerramientasModal}
      placeholder="Buscar producto para ajustar Mín/Máx…"
      invitacion={{ icono: TrendingUp, texto: 'Busca un producto para proponer un ajuste de Mín/Máx' }}
      onElegir={(p) => { setPicked(p); setView('form'); }}
    />
  );
}


/* ─── La baldosa del tablero ──────────────────────────────────────────────── */
/* La BALDOSA se mudó a `baldosas/BaldosaMinMax.jsx` el 2026-08-15.
 *
 * No fue un acomodo: mientras vivía acá, importar la baldosa —que es lo que el
 * Inicio dibuja— arrastraba este archivo entero al paquete que se descarga al
 * entrar, formulario incluido. Ahora la baldosa se lo trae con `lazy()` al
 * abrirse. Se movió ella y no el formulario porque son 60 líneas contra 450.
 *
 * Lo que queda acá es `FormularioMinMax`, que abren la baldosa y «Nueva
 * solicitud» de Solicitudes — las dos por `import()`.
 */
