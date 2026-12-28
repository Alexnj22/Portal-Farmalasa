// Las secciones del Inicio nativo. Cada una sabe en qué pestañas va, qué
// permiso pide y cómo se dibuja; el Inicio las ordena por uso
// (`ordenPorUso`) dentro de cada pestaña. «Hoy» va siempre primero: son los
// números del día y no compiten.
import { useState } from 'react';
import { Text, View } from 'react-native';
import { Presionable as Pressable } from '../Tocable';
import Svg, { Circle } from 'react-native-svg';
import { Host, Icon } from '@expo/ui';
import { formatMoney, formatPct } from '@nucleo/utils/formatNumber';
import { fetchMetaSala } from '@nucleo/data/metas';
import { SALAS_VENTA } from '@nucleo/utils/metasUtils';
import { useAuth } from '@nucleo/context/AuthContext';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { baldosaDePendientes, cumplenEl, empleadosActivos, presentesEl, problemasPorSala, sumarSalas } from '@nucleo/utils/inicio';
import { diaSV } from '@nucleo/utils/fecha';
import { Titulo } from './Tarjeta';
import Widget, { Chip, Cuenta, Esqueleto, Renglon, Vacio } from './Widget';
import SelectorDeSala, { salasDeVenta } from './SelectorDeSala';
import { useDato } from './useDato';
import { COLOR_VOLUMEN, RejillaDeSalas } from './MiniSala';
import * as W from './widgets/rrhh';
import * as C from './widgets/comercial';
import * as O from './widgets/operacion';
import * as G from './widgets/general';
import { VentasPorHora } from './widgets/ventasPorHora';
import { Reservas } from './widgets/reservas';
import Kpi, { Avance, Curva, FilaDeKpis } from './Kpi';
import { colorSistema } from '../Formulario';
import Avatar from '../Avatar';
import { iconoDe } from '../../tema/iconos';

import { MARCA } from './marca';
import { usePorDecidir } from '../porDecidir';

export { MARCA };

const dinero = (v) => formatMoney(v, { decimales: 0 });

// ── Hoy ─────────────────────────────────────────────────────────────────────
export function Hoy({ pestana, datos, ctx }) {
  const { empleados, sala, alcanceSala, sucursales, abrir, puede } = ctx;
  const emps = empleadosActivos(empleados).filter((e) => !alcanceSala || String(e.branchId ?? e.branch_id ?? '') === String(sala));
  const presentes = presentesEl(emps, datos.hoy);
  const deVentas = (datos.ventas || []).filter((v) => !alcanceSala || v.branchId === String(sala));
  const ventasTotal = deVentas.reduce((s, v) => s + v.total, 0);
  const porHora = sumarSalas(deVentas).porHora ?? [];
  // Los de la ficha más los operativos del día, como el portal.
  const alertas = problemasPorSala(sucursales, datos.alertasOp).size;
  const ausentes = (datos.ausencias || []).length;
  const facturado = (datos.facturas || []).reduce((s, f) => s + (Number(f.total) || 0), 0);
  // Lo que falta decidir sale de «Por decidir» (la misma lista de la pestaña
  // Notificaciones): así cuenta también los ajustes de Mín·Máx, que viven en
  // otra tabla y el conteo viejo no veía — decía «Al día» con uno esperando.
  const solicitudes = usePorDecidir((s) => s.items.filter((i) => i.tipo === 'solicitud' || i.tipo === 'minmax').length);
  const fallas = datos.fallas || {};
  const bSolicitudes = baldosaDePendientes(solicitudes, usePorDecidir((s) => s.solicitudesSinLeer), { hay: 'por decidir', nada: 'Al día' });
  const bAlertas = baldosaDePendientes(alertas, fallas.alertasOp, { hay: `alerta${alertas > 1 ? 's' : ''}`, nada: 'Sin alertas', cero: '✓' });

  const K = {
    ventas: <Kpi key="v" icono="TrendingUp" rotulo="Ventas hoy" fallo={fallas.ventas} valor={dinero(ventasTotal)} color={MARCA.verde} onPress={() => abrir('/ventas-hoy')}
      visual={<Curva valores={porHora} color={MARCA.verde} />} />,
    presentes: <Kpi key="p" icono="UserCheck" rotulo="Presentes" fallo={fallas.asistencia} valor={`${presentes}`} apoyo={emps.length ? `de ${emps.length}` : null} color={MARCA.azul} onPress={puede('monitor') ? () => abrir('/monitor') : null}
      visual={emps.length ? <Avance parte={presentes} total={emps.length} color={MARCA.azul} /> : null} />,
    solicitudes: <Kpi key="s" icono="ClipboardList" rotulo="Solicitudes" {...bSolicitudes} color={MARCA.ambar} pide={solicitudes > 0} onPress={() => abrir('/solicitudes')} />,
    alertas: <Kpi key="a" icono="Building2" rotulo="Sucursales" {...bAlertas} color={alertas ? MARCA.rojo : MARCA.verde} pide={alertas > 0} onPress={puede('branches') ? () => abrir('/sucursales') : null} />,
    activos: <Kpi key="ac" icono="Users" rotulo="Activos" valor={`${emps.length}`} color={MARCA.azul} onPress={puede('staff_list') ? () => abrir('/personal') : null} />,
    ausentes: <Kpi key="au" icono="UserX" rotulo="Ausencias" fallo={datos.ausencias === null} valor={`${ausentes}`} apoyo={ausentes ? 'hoy' : 'Nadie falta'} color={MARCA.rojo} pide={ausentes > 0} />,
    facturado: <Kpi key="f" icono="BarChart2" rotulo="Facturado hoy" fallo={fallas.facturas} valor={dinero(facturado)} color={MARCA.ambar} onPress={puede('facturacion') ? () => abrir('/facturacion') : null} />,
    documentos: <Kpi key="d" icono="FileText" rotulo="Facturas" fallo={fallas.facturas} valor={`${(datos.facturas || []).length}`} apoyo="hoy" color={MARCA.violeta} />,
    cotizaciones: <Kpi key="c" icono="Receipt" rotulo="Cotizaciones" fallo={fallas.cotizaciones} valor={`${datos.cotizaciones?.n ?? 0}`} apoyo="activas" color={MARCA.azul} onPress={puede('cotizaciones') ? () => abrir('/cotizaciones') : null} />,
    traslados: <Kpi key="t" icono="ArrowLeftRight" rotulo="Traslados" fallo={fallas.traslados} valor={`${datos.traslados ?? 0}`} apoyo="por confirmar" color={MARCA.azul} pide={(datos.traslados ?? 0) > 0} onPress={() => abrir('/traslados')} />,
    cortes: <Kpi key="co" icono="Wallet" rotulo="Cortes" fallo={fallas.cortes} valor={`${datos.cortes ?? 0}`} apoyo="por confirmar" color={MARCA.verde} pide={(datos.cortes ?? 0) > 0} onPress={() => abrir('/cortes')} />,
  };
  const PARES = {
    general: [[puede('dash_sales') ? 'ventas' : 'activos', 'presentes'], ['solicitudes', 'alertas']],
    comercial: [['ventas', 'facturado'], ['documentos', 'cotizaciones']],
    rrhh: [['activos', 'presentes'], ['ausentes', 'solicitudes']],
    operacion: [['traslados', 'cortes'], ['solicitudes', 'alertas']],
  }[pestana] ?? [];
  return (
    <View style={{ gap: 12 }}>
      {PARES.map((par, i) => <FilaDeKpis key={i}>{par.map((k) => K[k])}</FilaDeKpis>)}
    </View>
  );
}

// ── Pendiente para ti ───────────────────────────────────────────────────────
export function Pendientes({ datos, ctx }) {
  const porDecidir = usePorDecidir((s) => s.items);
  const sinLeer = usePorDecidir((s) => s.sinLeer) || !!datos.fallas?.cortes;
  const filas = [
    { id: 'solicitudes', n: porDecidir.filter((i) => i.tipo === 'solicitud' || i.tipo === 'minmax').length, icono: 'ClipboardList', texto: 'Solicitudes por decidir', ruta: '/solicitudes', color: MARCA.ambar },
    { id: 'traslados', n: porDecidir.filter((i) => i.tipo === 'traslado' || i.tipo === 'envio').length, icono: 'ArrowLeftRight', texto: 'Traslados por contestar', ruta: '/traslados', color: MARCA.azul },
    { id: 'cortes', n: datos.cortes, icono: 'Wallet', texto: 'Cortes por confirmar', ruta: '/cortes', color: MARCA.verde },
  ].filter((f) => f.n > 0);
  const total = filas.reduce((s, f) => s + f.n, 0);
  return (
    <Widget titulo="Pendiente para ti" icono="Bell" color={MARCA.ambar} cuenta={total}>
      {filas.length && sinLeer ? <Vacio texto="No se pudo cargar todo. Puede haber más." /> : null}
      {filas.length ? filas.map((f, i) => (
        <Renglon key={f.id} primero={!i} titulo={f.texto} onPress={() => ctx.abrir(f.ruta)}
          izquierda={<Chip icono={f.icono} color={f.color} tamano={30} />}
          derecha={<Cuenta n={f.n} color={f.color} />} />
      )) : sinLeer ? <Vacio texto="No se pudo cargar." /> : <Vacio texto="Todo al día" bien />}
    </Widget>
  );
}

// ── Ventas de hoy ───────────────────────────────────────────────────────────
// Las baldosas del tablero del portal: todas las salas que venden, dos por
// renglón, cada una con su total y sus horas coloreadas por carga. Van sueltas
// sobre la aurora (vidrio dentro de vidrio se enturbia) y cada una abre su sala
// en «Ventas de hoy».
export function Ventas({ datos, ctx }) {
  const salas = (datos.ventas || []).filter((v) => !ctx.alcanceSalaVentas || v.branchId === String(ctx.sala));
  const nombre = (id) => (ctx.sucursales || []).find((b) => String(b.id) === id)?.name ?? `Sala ${id}`;
  const total = salas.reduce((s, v) => s + v.total, 0);
  const abrir = (sala) => ctx.abrir(sala ? `/ventas-hoy?sala=${sala}` : '/ventas-hoy');
  return (
    <View style={{ marginHorizontal: 16, gap: 10 }}>
      <Pressable onPress={() => abrir()} style={{ paddingHorizontal: 4 }}>
        <Titulo texto="Ventas de hoy" icono="TrendingUp" color={MARCA.verde} accion="Ver todo" />
        <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginTop: -4 }}>
          <Text style={{ color: colorSistema.texto, fontSize: 28, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{datos.fallas?.ventas ? '—' : formatMoney(total)}</Text>
          <LeyendaCorta />
        </View>
      </Pressable>
      {salas.length ? <RejillaDeSalas salas={salas} nombre={nombre} onElegir={abrir} />
        : <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>{datos.fallas?.ventas ? 'No se pudo cargar.' : 'Todavía no hay ventas hoy.'}</Text>}
    </View>
  );
}

function LeyendaCorta() {
  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {['normal', 'pico', 'critica'].map((k) => (
        <View key={k} style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: COLOR_VOLUMEN[k] }} />
      ))}
    </View>
  );
}

// ── Meta del mes ────────────────────────────────────────────────────────────
function Anillo({ pct, color }) {
  const r = 34, c = 2 * Math.PI * r, p = Math.max(0, Math.min(1, pct / 100));
  return (
    <Svg width={84} height={84} viewBox="0 0 84 84">
      <Circle cx={42} cy={42} r={r} stroke={`${color}33`} strokeWidth={9} fill="none" />
      <Circle cx={42} cy={42} r={r} stroke={color} strokeWidth={9} fill="none" strokeLinecap="round"
        strokeDasharray={`${c * p} ${c}`} transform="rotate(-90 42 42)" />
    </Svg>
  );
}

// Igual que `WidgetMetaSala` del portal: con `dash_meta_sala_vista_completa`
// habla en dólares; sin ella, en porcentajes. El ritmo diario sobrevive en las
// dos porque es una instrucción, no el resultado de nadie.
//
// Con alcance TODAS (`dash_meta_sala`), como el tablero del portal, se elige
// la sala (las de venta, en el orden de la red; arranca en la propia si es una
// de ellas) y el widget lee la suya. Con alcance de sala no hay selector: la
// base devuelve la sala propia.
export function Meta({ datos, ctx }) {
  const todas = ctx.getScope?.('dash_meta_sala') === 'ALL';
  const salas = salasDeVenta(ctx.sucursales, SALAS_VENTA);
  const [elegida, setElegida] = useState(() => (SALAS_VENTA.includes(Number(ctx.sala)) ? String(ctx.sala) : String(SALAS_VENTA[0])));
  const { dato: deLaElegida, cargando, error } = useDato(todas ? `meta:${elegida}` : null, () => fetchMetaSala(elegida));
  if (todas) {
    return (
      <MetaDe m={deLaElegida} cargando={cargando} sinLeer={!!error} ctx={ctx}
        selector={<SelectorDeSala salas={salas} activa={elegida} onCambiar={setElegida} />} />
    );
  }
  return datos.meta || datos.fallas?.meta ? <MetaDe m={datos.meta} sinLeer={datos.fallas?.meta} ctx={ctx} /> : null;
}

function MetaDe({ m, ctx, selector = null, cargando = false, sinLeer = false }) {
  const vistaCompleta = useAuth().hasPermission('dash_meta_sala_vista_completa');
  if (!m) {
    return (
      <Widget titulo="Meta del mes" icono="Target" color={MARCA.azul} onAbrir={ctx.puede('metas') ? () => ctx.abrir('/metas') : null}>
        {selector}
        {cargando ? <Esqueleto lineas={2} /> : <Vacio texto={sinLeer ? 'No se pudo cargar.' : 'Esta sucursal no tiene meta este mes'} />}
      </Widget>
    );
  }
  const pct = Number(m.pct_cumplimiento) || 0;
  const color = pct >= 100 ? MARCA.verde : pct >= 70 ? MARCA.azul : MARCA.ambar;
  const dias = `${m.dias_restantes} día${m.dias_restantes !== 1 ? 's' : ''}`;
  const ritmo = m.ritmo_necesario != null ? ` · ${formatMoney(m.ritmo_necesario, { decimales: 0 })} por día` : '';
  const chico = { color: colorSistema.texto2, fontSize: 14, fontVariant: ['tabular-nums'] };
  return (
    <Widget titulo="Meta del mes" icono="Target" color={color} onAbrir={ctx.puede('metas') ? () => ctx.abrir('/metas') : null}>
      {selector}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
        <View>
          <Anillo pct={pct} color={color} />
          <Text style={{ position: 'absolute', width: 84, top: 30, textAlign: 'center', color: colorSistema.texto, fontSize: 18, fontWeight: '800' }}>{Math.round(pct)}%</Text>
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          {vistaCompleta ? (
            <Text style={{ color: colorSistema.texto, fontSize: 17, fontWeight: '700' }}>{formatMoney(m.venta_acumulada, { decimales: 0 })} <Text style={{ color: colorSistema.texto2, fontWeight: '400' }}>de {formatMoney(m.monto_meta, { decimales: 0 })}</Text></Text>
          ) : (
            <Text style={{ color: colorSistema.texto, fontSize: 17, fontWeight: '700' }}>{formatPct(pct)} <Text style={{ color: colorSistema.texto2, fontWeight: '400' }}>de la meta</Text></Text>
          )}
          {vistaCompleta ? (
            <Text style={chico}>Hoy llevas {formatMoney(m.venta_hoy, { decimales: 0 })}{m.proyeccion != null ? ` · cierra en ${formatMoney(m.proyeccion, { decimales: 0 })} → ${formatPct(m.pct_proyectado)}` : ''}</Text>
          ) : m.pct_proyectado != null ? (
            <Text style={chico}>Cierra en {formatPct(m.pct_proyectado)} de la meta</Text>
          ) : null}
          {Number(m.falta) > 0 ? (
            <Text style={chico}>{vistaCompleta ? `Faltan ${formatMoney(m.falta, { decimales: 0 })}` : `Falta ${formatPct(Math.max(0, 100 - pct))}`} en {dias}{ritmo}</Text>
          ) : (
            <Text style={{ color: MARCA.verde, fontSize: 14, fontWeight: '600' }}>Meta alcanzada · {vistaCompleta ? `${formatMoney(m.venta_acumulada - m.monto_meta, { decimales: 0 })} por encima` : `${formatPct(Math.max(0, pct - 100))} por encima`}</Text>
          )}
          {m.bono_tier ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{m.bono_tier}</Text> : null}
        </View>
      </View>
    </Widget>
  );
}

// ── Equipo ahora ────────────────────────────────────────────────────────────
export function Equipo({ datos, ctx }) {
  const emps = empleadosActivos(ctx.empleados).filter((e) => !ctx.alcanceSala || String(e.branchId ?? e.branch_id ?? '') === String(ctx.sala));
  const presentes = emps.filter((e) => (e.attendance || []).some((a) => (a.date || (a.timestamp && diaSV(a.timestamp))) === datos.hoy));
  const cumple = cumplenEl(emps, datos.hoy);
  const ausentes = (datos.ausencias || []).length;
  return (
    <Widget titulo="Equipo hoy" icono="Users" color={MARCA.azul} cuenta={datos.fallas?.asistencia ? 0 : presentes.length} onAbrir={ctx.puede('monitor') ? () => ctx.abrir('/monitor') : null}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        {(datos.fallas?.asistencia ? [] : presentes).slice(0, 6).map((e, i) => (
          <View key={e.id} style={{ marginLeft: i ? -6 : 0 }}>
            <Avatar empleado={e} tamano={36} />
          </View>
        ))}
        <Text style={{ marginLeft: presentes.length && !datos.fallas?.asistencia ? 12 : 0, color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>
          {datos.fallas?.asistencia ? 'No se pudieron leer las marcaciones' : presentes.length ? `${presentes.length} en turno` : 'Nadie ha marcado aún'}
        </Text>
      </View>
      <Text style={{ color: colorSistema.texto2, fontSize: 14, marginTop: 10 }}>
        {[ausentes ? `${ausentes} ausente${ausentes > 1 ? 's' : ''}` : datos.ausencias === null ? 'No se pudo ver quién falta' : datos.ausencias ? 'Nadie falta' : null, cumple.length ? `🎂 ${cumple.map((e) => shortEmployeeName(e).split(' ')[0]).join(', ')} cumple${cumple.length > 1 ? 'n' : ''} hoy` : null].filter(Boolean).join(' · ')}
      </Text>
    </Widget>
  );
}

// ── Avisos ──────────────────────────────────────────────────────────────────
export function Avisos({ ctx }) {
  const a = (ctx.comunicados || []).find((x) => !x.isArchived && (!x.scheduledFor || new Date(x.scheduledFor) <= new Date()));
  if (!a) return null;
  return (
    <Widget titulo="Comunicados" icono="Megaphone" color={MARCA.violeta} onAbrir={() => ctx.abrir('/mis-avisos')}>
      <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }} numberOfLines={2}>{a.title}</Text>
      {a.message || a.body ? <Text style={{ color: colorSistema.texto2, fontSize: 14, marginTop: 4 }} numberOfLines={2}>{a.message || a.body}</Text> : null}
    </Widget>
  );
}

// El registro: en qué pestañas va cada widget y con qué permiso — el mismo
// reparto y los mismos permisos del tablero del portal
// (`PESTANAS_TEMATICAS` + `WIDGET_DEFS`). General los lleva TODOS, como el
// portal (pedido del usuario del 2026-09-30: «no me salen todos los
// widgets»); el orden por uso sube los que más se abren. `permiso` puede ser
// una lista: basta con uno.
// Qué widget del portal es cada sección (`WIDGET_DEFS` de `DashboardView`):
// el encendido/apagado se comparte con el portal (`user_dashboard_prefs.widgets`).
// «Pendientes» y «Pedir un ajuste» no tienen un widget propio que apagar.
export const WIDGET_WEB = {
  ventas: 'sales', ventas_hora: 'sales', meta: 'meta_sala', equipo: 'shifts', sucursales: 'branches', datos_pedidos: 'dato_pedido',
  avisos: 'announcements', facturacion: 'facturacion', vendedores: 'vendedores', top: 'top_productos', cortes: 'cortes_sala',
  bolsas: 'bolsas_sala', cotizaciones: 'cotizaciones', reservas: 'reservas', turnos: 'shifts', tendencia: 'trend',
  ausencias: 'absences', solicitudes: 'requests', cumpleanos: 'birthdays', calendario: 'calendar', consulta: 'inv_search', precios: 'precios',
  traslados: 'traslados', bitacoras: 'bitacoras', recetas: 'recetas_pend', facturas_sala: 'facturas_sala',
};
/** Los rótulos del portal, para la pantalla de personalizar. */
export const ROTULO_WIDGET = {
  sales: 'Ventas por día y hora', meta_sala: 'Meta del mes', shifts: 'Quién está hoy', branches: 'Alertas de sucursales',
  dato_pedido: 'Datos que faltan', announcements: 'Avisos recientes', facturacion: 'Facturación hoy', vendedores: 'Venta por vendedor',
  top_productos: 'Top productos del mes', cortes_sala: 'Cortes de caja de mi sucursal', bolsas_sala: 'Bolsas de efectivo de mi sucursal', cotizaciones: 'Cotizaciones activas',
  reservas: 'Reservas de mi sucursal', trend: 'Tendencia de asistencia', absences: 'Ausencias activas', requests: 'Solicitudes pendientes',
  birthdays: 'Cumpleaños del mes', calendar: 'Calendario', inv_search: 'Consulta de inventario', precios: 'Consulta de precios', traslados: 'Traslados entre sucursales',
  bitacoras: 'Bitácoras de mi sucursal', recetas_pend: 'Recetas pendientes de mi sucursal', facturas_sala: 'Facturas de mi sucursal',
};

export const SECCIONES = [
  { id: 'pendientes', pestanas: ['general', 'operacion'], visible: (d) => ['solicitudes', 'traslados', 'cortes'].some((k) => d[k] != null || d.fallas?.[k]), Componente: Pendientes },
  { id: 'ventas', pestanas: ['general', 'comercial'], permiso: 'dash_sales', Componente: Ventas },
  { id: 'ventas_hora', pestanas: ['general', 'comercial'], permiso: 'dash_sales', Componente: VentasPorHora },
  { id: 'pedir_ajuste', pestanas: ['general', 'operacion'], permiso: O.PERMISOS_DE_AJUSTE, Componente: O.PedirAjuste },
  { id: 'meta', pestanas: ['general', 'comercial'], permiso: 'dash_meta_sala', visible: (d) => !!d.meta || d.metaTodas || d.fallas?.meta, Componente: Meta },
  { id: 'equipo', pestanas: ['general'], permiso: 'dash_shifts', Componente: Equipo },
  { id: 'sucursales', pestanas: ['general'], permiso: 'dash_branches', Componente: W.AlertasSucursales },
  { id: 'datos_pedidos', pestanas: ['general', 'comercial'], permiso: 'dash_dato_pedido', Componente: G.DatosQueFaltan },
  { id: 'avisos', pestanas: ['general', 'rrhh'], permiso: 'dash_announcements', Componente: Avisos },
  // Comercial
  { id: 'facturacion', pestanas: ['general', 'comercial'], permiso: 'dash_facturacion', Componente: C.Facturacion },
  { id: 'vendedores', pestanas: ['general', 'comercial'], permiso: 'dash_vendedores', Componente: C.Vendedores },
  { id: 'top', pestanas: ['general', 'comercial'], permiso: 'dash_top_productos', Componente: C.TopProductos },
  { id: 'cortes', pestanas: ['general', 'comercial'], permiso: 'dash_cortes_sala', Componente: C.Cortes },
  { id: 'bolsas', pestanas: ['general', 'comercial'], permiso: 'dash_bolsas_sala', Componente: C.Bolsas },
  { id: 'cotizaciones', pestanas: ['general', 'comercial'], permiso: 'dash_cotizaciones', Componente: C.Cotizaciones },
  { id: 'reservas', pestanas: ['general', 'comercial'], permiso: 'dash_reservas', Componente: Reservas },
  // RRHH
  { id: 'turnos', pestanas: ['general', 'rrhh'], permiso: 'dash_shifts', Componente: W.Turnos },
  { id: 'tendencia', pestanas: ['general', 'rrhh'], permiso: 'dash_trend', Componente: W.Tendencia },
  { id: 'ausencias', pestanas: ['general', 'rrhh'], permiso: 'dash_absences', Componente: W.Ausencias },
  { id: 'solicitudes', pestanas: ['general', 'rrhh'], permiso: 'dash_requests', Componente: W.SolicitudesPendientes },
  { id: 'cumpleanos', pestanas: ['general', 'rrhh'], permiso: 'dash_birthdays', Componente: W.Cumpleanos },
  { id: 'calendario', pestanas: ['general', 'rrhh'], permiso: 'dash_calendar', Componente: W.Calendario },
  // Operación
  { id: 'consulta', pestanas: ['general', 'operacion'], permiso: 'dash_inv_search', Componente: O.ConsultaInventario },
  { id: 'precios', pestanas: ['general', 'operacion'], permiso: 'dash_consulta_precios', Componente: O.ConsultaPrecios },
  { id: 'traslados', pestanas: ['general', 'operacion'], permiso: 'dash_traslados', Componente: O.Traslados },
  { id: 'bitacoras', pestanas: ['general', 'operacion'], permiso: 'dash_bitacoras', Componente: O.Bitacoras },
  { id: 'recetas', pestanas: ['general', 'operacion'], permiso: 'dash_recetas_pendientes', Componente: O.RecetasPendientes },
];
