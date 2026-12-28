// Los widgets de la pestaña Comercial, nativos — los del tablero del portal
// (`PESTANAS_TEMATICAS.comercial`): facturación de hoy, cotizaciones, los
// productos que más venden, quién está vendiendo y los cortes de caja.
import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { fetchBajoMinimo, fetchTodayInvoicesSummary } from '@nucleo/data/dashboard';
import { fetchTopProductosDelMes } from '@nucleo/data/ventas';
import { fetchMesEnCurso } from '@nucleo/data/metas';
import { fetchCortesResumen } from '@nucleo/data/cortes';
import { fetchBolsas, fetchCortesPorEmbolsar, fetchSaldos } from '@nucleo/data/bolsas';
import { saldoDeBolsa } from '@nucleo/utils/bolsasReparto';
import { hora12 } from '@nucleo/utils/hora';
import { conTramoPorSalaYDia, resumenDeCortes } from '@nucleo/utils/cortesDiagnostico';
import { formatMoney, formatPct } from '@nucleo/utils/formatNumber';
import { ORDENES_RANKING, SUFIJO_RANKING, rankingDeVendedores } from '@nucleo/utils/metasUtils';
import { diasDesde, diasEntre, fechaTexto, hoySV, sumarDias } from '@nucleo/utils/fecha';
import Widget, { Esqueleto, Renglon, Vacio } from '../Widget';
import { useDato, datos } from '../useDato';
import { colorSistema } from '../../Formulario';
import { MARCA } from '../marca';
import Segmentos from '../../Segmentos';
import SelectorDeSala, { salasDeVenta } from '../SelectorDeSala';
import { BRANCH_A_ERP, ERP_ORDEN } from '@nucleo/constants/erp';

const dinero0 = (v) => formatMoney(v, { decimales: 0 });

function Cifra({ valor, rotulo, color }) {
  return (
    <View style={{ flex: 1, padding: 10, borderRadius: 14, backgroundColor: 'rgba(127,127,127,0.12)', gap: 2 }}>
      <Text style={{ color: color ?? colorSistema.texto, fontSize: 20, fontWeight: '800', fontVariant: ['tabular-nums'] }} numberOfLines={1} adjustsFontSizeToFit>{valor}</Text>
      <Text style={{ color: colorSistema.texto2, fontSize: 12 }} numberOfLines={1}>{rotulo}</Text>
    </View>
  );
}

// ── Facturación de hoy ──────────────────────────────────────────────────────
export function Facturacion({ ctx }) {
  const hoy = hoySV();
  const { dato, cargando, error } = useDato(`facturacion:${hoy}`, async () => {
    const filas = await fetchTodayInvoicesSummary(hoy);
    return datos(filas) || [];
  });
  const f = dato || [];
  const total = f.reduce((s, x) => s + (Number(x.total) || 0), 0);
  const ccf = f.filter((x) => x.tipo_documento === 'CCF').length;
  return (
    <Widget titulo="Facturación de hoy" icono="FileText" color={MARCA.verde} onAbrir={ctx.puede('facturacion') ? () => ctx.abrir('/facturacion') : null}>
      {cargando && !dato ? <Esqueleto lineas={2} /> : error ? <Vacio texto="No se pudo cargar." /> : (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Cifra valor={`${f.length}`} rotulo="documentos" />
            <Cifra valor={dinero0(total)} rotulo="emitido" color={MARCA.verde} />
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Cifra valor={`${ccf}`} rotulo="crédito fiscal" color={MARCA.rojo} />
            <Cifra valor={`${f.length - ccf}`} rotulo="consumidor final y otros" />
          </View>
        </View>
      )}
    </Widget>
  );
}

// ── Cotizaciones activas ────────────────────────────────────────────────────
// Las ACTIVAS sin ventana de fechas (`fetchCotizacionesActivas`, leídas en
// `useDatosInicio`), de la más vieja a la más nueva: la que más tiempo lleva
// abierta es la que pide seguimiento. `undefined` = leyendo; `null` = falló.
export function Cotizaciones({ datos: d, ctx }) {
  const c = d?.cotizaciones;
  const lista = c?.lista || [];
  const total = lista.reduce((s, x) => s + (Number(x.total) || 0), 0);
  const vieja = diasDesde(lista[0]?.fecha);
  return (
    <Widget titulo="Cotizaciones activas" icono="Receipt" color={MARCA.azul} cuenta={c?.n ?? 0}
      onAbrir={ctx.puede('cotizaciones') ? () => ctx.abrir('/cotizaciones') : null}>
      {c === undefined ? <Esqueleto lineas={3} /> : c === null ? <Vacio texto="No se pudieron leer las cotizaciones" /> : c.n ? (
        <View>
          <Text style={{ color: colorSistema.texto2, fontSize: 13, marginBottom: 4 }}>
            <Text style={{ color: MARCA.verde, fontWeight: '800', fontSize: 17 }}>{dinero0(total)}</Text>
            {vieja > 0 ? <Text style={{ color: vieja >= 15 ? MARCA.ambar : colorSistema.texto2 }}>{`  · la más vieja, hace ${vieja} día${vieja === 1 ? '' : 's'}`}</Text> : null}
          </Text>
          {lista.slice(0, 4).map((x, i) => (
            <Renglon key={x.id} primero={!i} titulo={x.customer_name || 'Cliente'} detalle={`N.º ${x.numero} · ${fechaTexto(String(x.fecha).slice(0, 10))}`}
              derecha={formatMoney(x.total)} />
          ))}
        </View>
      ) : <Vacio texto="Ninguna activa" />}
    </Widget>
  );
}

// ── Lo que más se vende este mes ────────────────────────────────────────────
// Con la marca de los que están bajo su mínimo (`fetchBajoMinimo`, como el
// portal): en una sala, «mín. existencia/mínimo»; en la red, en cuántas salas.
// Si esa lectura falla, el top se ve igual, sin marcas.
export function TopProductos({ ctx }) {
  const hoy = hoySV();
  const sala = ctx.getScope?.('dash_top_productos') === 'ALL' ? null : (Number(ctx.sala) || null);
  const { dato, cargando, error } = useDato(`top:${hoy}:${sala ?? 'red'}`, async () => {
    const top = datos(await fetchTopProductosDelMes({ p_fini: `${hoy.slice(0, 7)}-01`, p_ffin: hoy, p_limite: 10 })) || [];
    const ids = top.map((p) => p.erp_product_id).filter((x) => x != null);
    const bajo = ids.length
      ? await Promise.resolve(fetchBajoMinimo(ids, sala)).then(({ data, error }) => {
        if (error) { console.warn('inicio', 'bajo mínimo', error.message); return {}; }
        return Object.fromEntries((data || []).map((f) => [f.erp_product_id, f]));
      }).catch(() => ({}))
      : {};
    return { top, bajo };
  });
  const lista = (dato?.top || []).slice(0, 6);
  const bajo = dato?.bajo || {};
  const bajos = (dato?.top || []).filter((p) => bajo[p.erp_product_id]).length;
  const max = Number(lista[0]?.neto) || 1;
  return (
    <Widget titulo="Lo que más se vende" icono="TrendingUp" color={MARCA.violeta} onAbrir={ctx.puede('ventas') ? () => ctx.abrir('/ventas') : null}>
      {cargando && !dato ? <Esqueleto lineas={4} /> : error ? <Vacio texto="No se pudo cargar." /> : lista.length ? (
        <View style={{ gap: 9 }}>
          {bajos ? (
            <Text style={{ color: MARCA.ambar, fontSize: 13, fontWeight: '700' }}>{`${bajos} del top bajo su mínimo`}</Text>
          ) : null}
          {lista.map((p, i) => {
            const b = bajo[p.erp_product_id];
            return (
              <View key={`${p.erp_product_id ?? p.descripcion}-${i}`} style={{ gap: 4 }}>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Text style={{ width: 16, color: colorSistema.texto2, fontSize: 13, fontWeight: '700' }}>{i + 1}</Text>
                  <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 14 }} numberOfLines={1}>{p.descripcion}</Text>
                  <Text style={{ color: colorSistema.texto2, fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{dinero0(p.neto)}</Text>
                </View>
                <View style={{ marginLeft: 24, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <View style={{ flex: 1, height: 5, borderRadius: 3, backgroundColor: 'rgba(127,127,127,0.18)' }}>
                    <View style={{ width: `${Math.max(4, (Number(p.neto) / max) * 100)}%`, height: '100%', borderRadius: 3, backgroundColor: MARCA.violeta }} />
                  </View>
                  {b ? (
                    <Text style={{ color: MARCA.ambar, fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
                      {sala ? `mín. ${b.existencia}/${b.minimo}` : `bajo mín. (${b.salas_bajo})`}
                    </Text>
                  ) : null}
                </View>
              </View>
            );
          })}
        </View>
      ) : <Vacio texto="Todavía sin ventas este mes" />}
    </Widget>
  );
}

// ── Quién está vendiendo ────────────────────────────────────────────────────
// El ranking del mes con las cuentas del núcleo (`rankingDeVendedores`, las
// mismas de `RankingVendedores` del portal): «Total» o «Por día trabajado»
// (y «Por hora» cuando el horario publicado alcanza a toda la lista), el
// PROMEDIO de la sala —la raya de cada barra— y en rojo quien va bajo él.
// Sin `dash_vendedores_vista_completa`, cada quien aparece con su parte de la
// venta de la sala y el ticket de la sala en vez del promedio en dólares.
export function Vendedores({ ctx }) {
  const todas = ctx.getScope?.('dash_vendedores') === 'ALL';
  const { dato, cargando, error } = useDato(`vendedores:${todas ? 'todas' : ctx.sala}`, () => fetchMesEnCurso(todas ? ctx.sala : null));
  const montos = ctx.puede('dash_vendedores_vista_completa');
  const [orden, setOrden] = useState('total');
  const r = useMemo(() => rankingDeVendedores(dato, orden), [dato, orden]);
  const opciones = ORDENES_RANKING.filter((o) => o.value !== 'hora' || r.horaDisponible).map((o) => ({ id: o.value, label: o.label === 'Por día' ? 'Por día trabajado' : o.label }));
  const sufijo = SUFIJO_RANKING[r.ordenActivo];
  return (
    <Widget titulo="Quién está vendiendo" icono="Users" color={MARCA.verde} onAbrir={ctx.puede('metas') ? () => ctx.abrir('/metas') : null}>
      {cargando && !dato ? <Esqueleto lineas={4} /> : error ? <Vacio texto="No se pudo cargar." /> : r.filas.length ? (
        <View style={{ gap: 9 }}>
          <Text style={{ color: colorSistema.texto2, fontSize: 13, fontVariant: ['tabular-nums'] }}>
            {montos
              ? `${r.filas.length} persona${r.filas.length === 1 ? '' : 's'} · promedio ${formatMoney(r.promedio)}${sufijo}${dato?.promedio_ticket != null ? ` · ticket ${formatMoney(dato.promedio_ticket)}` : ''}`
              : dato?.promedio_ticket != null ? `Ticket de la sucursal ${formatMoney(dato.promedio_ticket)}` : `${r.filas.length} persona${r.filas.length === 1 ? '' : 's'}`}
          </Text>
          {opciones.length > 1 ? <Segmentos margen={0} activa={r.ordenActivo} onCambiar={setOrden} opciones={opciones} /> : null}
          {r.filas.slice(0, 6).map((v, i) => {
            const valor = v[r.clave];
            const bajo = valor < r.promedio;
            const top = i < 2;
            const ancho = r.maximo > 0 ? Math.max(4, (valor / r.maximo) * 100) : 0;
            const marca = r.maximo > 0 ? Math.min(100, (r.promedio / r.maximo) * 100) : 0;
            return (
              <View key={`${v.employee_id}-${v.sala}-${i}`} style={{ gap: 4 }}>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Text style={{ width: 16, color: top ? MARCA.verde : bajo ? MARCA.rojo : colorSistema.texto2, fontSize: 13, fontWeight: '800' }}>{i + 1}</Text>
                  <Text style={{ flex: 1, color: bajo ? MARCA.rojo : colorSistema.texto, fontSize: 14 }} numberOfLines={1}>
                    {v.nombre}{todas && v.sala ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{` · ${v.sala}`}</Text> : null}
                  </Text>
                  <Text style={{ color: bajo ? MARCA.rojo : colorSistema.texto2, fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] }}>
                    {montos ? dinero0(valor) : formatPct(r.total > 0 ? (valor / r.total) * 100 : 0)}
                  </Text>
                </View>
                <Text style={{ marginLeft: 24, color: colorSistema.texto2, fontSize: 11 }}>
                  {`${v.dias} día${v.dias === 1 ? '' : 's'} · ${bajo ? 'bajo el promedio' : 'sobre el promedio'}`}
                </Text>
                <View style={{ marginLeft: 24, height: 5, borderRadius: 3, backgroundColor: 'rgba(127,127,127,0.18)' }}>
                  <View style={{ width: `${ancho}%`, height: '100%', borderRadius: 3, backgroundColor: top ? MARCA.verde : bajo ? MARCA.rojo : MARCA.azul }} />
                  <View style={{ position: 'absolute', left: `${marca}%`, top: -3, bottom: -3, width: 2, borderRadius: 1, backgroundColor: colorSistema.texto }} />
                </View>
              </View>
            );
          })}
          {r.filas.length > 6 ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{`y ${r.filas.length - 6} más · la raya de cada barra es el promedio`}</Text> : null}
        </View>
      ) : <Vacio texto="Sin ventas este mes" />}
    </Widget>
  );
}

// ── Cortes de caja del mes ──────────────────────────────────────────────────
// Cuántos cuadraron, cuántos sobraron y cuántos faltaron, con el mismo juez
// del portal (`conTramoPorSalaYDia` + `resumenDeCortes`). Con alcance TODAS,
// como el tablero del portal, se elige la sala (vacío = todas).
export function Cortes({ ctx }) {
  const hoy = hoySV();
  const todas = ctx.getScope?.('dash_cortes_sala') === 'ALL';
  const [elegida, setElegida] = useState('');
  const { dato, cargando, error } = useDato(`cortes-mes:${hoy}`, async () => datos(await fetchCortesResumen({ desde: `${hoy.slice(0, 7)}-01`, hasta: hoy })));
  const salas = salasDeVenta(ctx.sucursales, ERP_ORDEN.map((erp) => Object.keys(BRANCH_A_ERP).find((b) => BRANCH_A_ERP[b] === erp)).filter(Boolean));
  const deLaSala = (dato || []).filter((c) => (todas ? (!elegida || String(c.branch_id) === elegida) : String(c.branch_id) === String(ctx.sala)));
  const r = resumenDeCortes(conTramoPorSalaYDia(deLaSala));
  return (
    <Widget titulo="Cortes de caja del mes" icono="Wallet" color={MARCA.verde} cuenta={r.pendientes}
      onAbrir={ctx.puede('cortes_caja') ? () => ctx.abrir('/cortes') : null}>
      {todas ? <SelectorDeSala salas={salas} activa={elegida} onCambiar={setElegida} todas /> : null}
      {cargando && !dato ? <Esqueleto lineas={2} /> : error ? <Vacio texto="No se pudo cargar." /> : r.vivos ? (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Cifra valor={`${r.cuadrados}`} rotulo="cuadraron" color={MARCA.verde} />
            <Cifra valor={`${r.exceso}`} rotulo="sobró" color={MARCA.ambar} />
            <Cifra valor={`${r.faltante}`} rotulo="faltó" color={MARCA.rojo} />
          </View>
          <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{r.pendientes} sin confirmar · {r.confirmados} confirmados</Text>
        </View>
      ) : <Vacio texto="Sin cortes este mes" />}
    </Widget>
  );
}

// ── Bolsas de efectivo ──────────────────────────────────────────────────────
// El widget del portal (`WidgetBolsasSala.jsx`) con los mismos datos y reglas:
// cuánto efectivo espera el retiro en la sala (el SALDO, no lo guardado), la
// alarma de los 4 días y los cortes confirmados que quedaron sin bolsa. Sin el
// permiso `bolsas_ver_montos` cuenta bolsas, no dinero. Guardar, reimprimir
// y entregar se hacen en `app/bolsas-sala.js`, adonde lleva el widget.
const DIAS_DE_ALARMA = 4;
const rotularDia = (fecha) => {
  const hoy = hoySV();
  if (fecha === hoy) return 'Hoy';
  if (fecha === sumarDias(hoy, -1)) return 'Ayer';
  return fechaTexto(fecha, { day: 'numeric', month: 'short' });
};

export function Bolsas({ ctx }) {
  const todas = ctx.getScope?.('dash_bolsas_sala') === 'ALL';
  const verMontos = ctx.puede('bolsas_ver_montos');
  const hoy = hoySV();
  const { dato, cargando } = useDato(`bolsas:${hoy}`, async () => {
    const [abiertas, pendientes] = await Promise.all([
      fetchBolsas({ estados: ['ABIERTA'] }),
      fetchCortesPorEmbolsar({ desde: sumarDias(hoy, -1), hasta: hoy }),
    ]);
    if (!abiertas) throw new Error('No se pudieron cargar las bolsas');
    const saldos = await fetchSaldos(abiertas.map((b) => b.id));
    return { bolsas: abiertas.map((b) => ({ ...b, ...(saldos?.get(b.id) || {}) })), faltan: pendientes || [] };
  });
  const sala = todas ? null : Number(ctx.sala);
  const deLaSala = (l) => (sala == null || Number.isNaN(sala) ? l : l.filter((x) => x.branch_id === sala));
  const enSala = deLaSala(dato?.bolsas || []);
  const faltan = deLaSala(dato?.faltan || []);
  const dias = (f) => Math.max(0, diasEntre(f, hoy));
  const masVieja = enSala.reduce((m, b) => Math.max(m, dias(b.fecha)), 0);
  const vencidas = enSala.filter((b) => dias(b.fecha) >= DIAS_DE_ALARMA).length;
  const total = enSala.reduce((a, b) => a + saldoDeBolsa(b), 0);
  const nombre = (id) => (ctx.sucursales || []).find((b) => Number(b.id) === Number(id))?.name ?? '';
  const varias = new Set([...enSala, ...faltan].map((x) => x.branch_id)).size > 1;
  return (
    <Widget titulo="Bolsas de efectivo" icono="Package" color={MARCA.verde} onAbrir={() => ctx.abrir('/bolsas-sala')}>
      {cargando && !dato ? <Esqueleto lineas={2} /> : !dato ? <Vacio texto="No se pudieron cargar las bolsas." /> : (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Cifra valor={verMontos ? dinero0(total) : `${enSala.length}`} rotulo={verMontos ? 'efectivo guardado' : 'bolsas guardadas'} color={MARCA.verde} />
            <Cifra valor={enSala.length ? `${masVieja} d` : '—'} rotulo={enSala.length ? `la más vieja · ${enSala.length} bolsa${enSala.length === 1 ? '' : 's'}` : 'nada en espera'}
              color={vencidas ? MARCA.rojo : undefined} />
          </View>
          {vencidas ? (
            <Renglon primero titulo={`${vencidas === 1 ? 'Una bolsa lleva' : `${vencidas} bolsas llevan`} ${DIAS_DE_ALARMA} días o más`}
              detalle="Avisa para que pasen a recogerlas." colorDerecha={MARCA.rojo} lineas={2} />
          ) : null}
          {faltan.map((c, i) => (
            <Renglon key={c.corte_id} primero={!vencidas && !i}
              titulo={`${varias ? `${nombre(c.branch_id)} · ` : ''}Corte sin bolsa · ${rotularDia(c.fecha)} ${hora12(c.hora) || ''}`}
              detalle={c.caja || 'Sin nombre'} derecha={verMontos ? dinero0(c.sugerida) : null}
              onPress={() => ctx.abrir('/bolsas-sala')} />
          ))}
        </View>
      )}
    </Widget>
  );
}
