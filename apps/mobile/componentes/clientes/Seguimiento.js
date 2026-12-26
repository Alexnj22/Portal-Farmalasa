// «Le toca recomprar» y «Dejaron de venir», NATIVO — `clientes/TabSeguimiento`
// del portal (2026-12-09). Las dos listas para llamar a los clientes de una
// sucursal. Lo decide la base (`clientes_seguimiento`): con alcance de una
// sucursal sólo sale la propia y los montos sólo con `clientes_ver_montos`.
// Tocar la tarjeta abre los datos del cliente; «Llamar» abre el teléfono.
import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { Linking, Text, View } from 'react-native';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { anotar } from '@nucleo/data/audit';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaNumerica } from '@nucleo/utils/fecha';
import {
  fetchSeguimientoDeClientes, cuandoLeToca, cadaCuanto, FILTROS_RECOMPRA, pasaFiltroRecompra,
} from '@nucleo/data/clientesSeguimiento';
import { Presionable as Pressable } from '../Tocable';
import Subfiltro from '../Subfiltro';
import Vidrio from '../Vidrio';
import { colorSistema } from '../Formulario';
import { colorDeVariante } from '../colorDeVariante';
import { Aviso, Cargando, Vacio } from '../formulario/Piezas';
import { Pildora } from '../avisos/Piezas';
import Kpi, { FilaDeKpis } from '../inicio/Kpi';
import { MARCA } from '../inicio/marca';

import { mensajeAmigable } from '@nucleo/utils/errorMessages';
function Llamar({ numero }) {
  if (!numero) return <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Sin teléfono</Text>;
  const limpio = String(numero).replace(/[^\d+]/g, '');
  return (
    <Pressable hitSlop={6} onPress={() => { Haptics.selectionAsync().catch(() => {}); Linking.openURL(`tel:${limpio}`).catch(() => {}); }}
      style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
      <Text style={{ color: colorSistema.acento, fontSize: 15, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{`Llamar · ${numero}`}</Text>
    </Pressable>
  );
}

export default function Seguimiento({ lista }) {
  const esRecompra = lista === 'recompras';
  const [sala, setSala] = useState(null);
  const [filtro, setFiltro] = useState('toca');
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(null);

  const vuelta = useRef(0);   // la respuesta de la sucursal anterior no pisa a la nueva
  const cargar = useCallback(async () => {
    const mia = ++vuelta.current;
    const { data, error: e } = await fetchSeguimientoDeClientes(lista, sala);
    if (mia !== vuelta.current) return;
    if (e) setError(mensajeAmigable(e)); else { setError(null); setDatos(data); }
  }, [lista, sala]);
  useEffect(() => { cargar(); }, [cargar]);

  const filas = useMemo(() => datos?.filas ?? [], [datos]);
  const hoy = datos?.hoy;
  const visibles = useMemo(() => (esRecompra ? filas.filter((f) => pasaFiltroRecompra(f, filtro, hoy)) : filas), [filas, filtro, hoy, esRecompra]);
  const cuenta = useMemo(() => {
    const c = { toca: 0, semana: 0, atrasado: 0, todos: filas.length };
    if (esRecompra) filas.forEach((f) => { const k = cuandoLeToca(f, hoy).clave; if (k in c) c[k] += 1; });
    return c;
  }, [filas, hoy, esRecompra]);
  const ventaMes = useMemo(() => filas.reduce((s, f) => s + (Number(f.monto_mes) || 0), 0), [filas]);
  const enOtra = useMemo(() => filas.filter((f) => f.ahora_en?.length).length, [filas]);

  if (!datos && !error) return <Cargando />;
  const abrir = (f) => {
    Haptics.selectionAsync().catch(() => {});
    anotar('CLIENTES_VER_FICHA', f.customer_id, { nombre: f.nombre, desde: lista });
    router.push({ pathname: '/cliente/[id]', params: { id: String(f.customer_id) } });
  };

  return (
    <>
      {(datos?.salas?.length ?? 0) > 1 ? (
        <Subfiltro activa={String(datos.sala)} onCambiar={(v) => setSala(Number(v))}
          opciones={datos.salas.map((s) => ({ id: String(s.id), label: s.name }))} />
      ) : null}
      <FilaDeKpis fallo={error && !datos}>
        <Kpi icono={esRecompra ? 'RefreshCw' : 'UserMinus'} rotulo={esRecompra ? 'Recompran' : 'Dejaron de venir'}
          valor={filas.length.toLocaleString('es-SV')} color={MARCA.azul}
          apoyo={(datos?.salas ?? []).find((s) => s.id === datos?.sala)?.name ?? ''} />
        {esRecompra
          ? <Kpi icono="CalendarClock" rotulo="Le toca ya" valor={cuenta.toca.toLocaleString('es-SV')} color={MARCA.ambar} apoyo={`${cuenta.semana} esta semana`} />
          : <Kpi icono="Building2" rotulo="En otra sucursal" valor={enOtra.toLocaleString('es-SV')} color={MARCA.azulClaro} apoyo="siguen siendo clientes" />}
      </FilaDeKpis>
      {datos?.montos ? (
        <FilaDeKpis fallo={error && !datos}>
          <Kpi icono="DollarSign" rotulo={esRecompra ? 'Compran al mes' : 'Compraban al mes'} valor={formatMoney(ventaMes)} color={MARCA.verde} />
        </FilaDeKpis>
      ) : null}
      {esRecompra ? (
        <Subfiltro activa={filtro} onCambiar={setFiltro}
          opciones={FILTROS_RECOMPRA.map((f) => ({ id: f.value, label: `${f.label} ${cuenta[f.value] ?? 0}` }))} />
      ) : null}
      <View style={{ marginHorizontal: 16 }}>
        <Aviso texto={esRecompra
          ? 'Clientes que compran el mismo producto cada mes. Llámalos antes de que se les acabe y apártales lo que llevan. Si no aceptan mensajes, pídeles permiso antes de escribirles.'
          : 'Clientes que venían seguido y no compran aquí desde hace 3 meses. Llámalos para saber por qué y ofréceles volver. Si no aceptan mensajes, pídeles permiso antes de escribirles.'} />
      </View>
      {error ? <View style={{ marginHorizontal: 16 }}><Aviso tono="freno" texto={error} /></View> : null}
      {visibles.map((f) => {
        const c = esRecompra ? cuandoLeToca(f, hoy) : null;
        return (
          <Pressable key={f.customer_id} onPress={() => abrir(f)}
            style={({ pressed }) => ({ marginHorizontal: 16, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
            <Vidrio radio={20} interactivo>
              <View style={{ padding: 14, gap: 6 }}>
                <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
                  <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{f.nombre}</Text>
                  {c ? <Pildora texto={c.texto} color={colorDeVariante(c.variant)} /> : null}
                  {!esRecompra && f.ahora_en?.length ? <Pildora texto={f.ahora_en.join(', ')} color={colorDeVariante('info')} /> : null}
                </View>
                {(f.productos ?? []).slice(0, 3).map((p, k) => (
                  <Text key={k} style={{ color: colorSistema.texto2, fontSize: 13 }}>
                    {`${p.nombre} · ${esRecompra ? cadaCuanto(p.intervalo_dias) : `${p.veces} ${p.veces === 1 ? 'vez' : 'veces'}`}`}
                  </Text>
                ))}
                <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>
                  {`Última compra: ${fechaNumerica(f.ultima)}${!esRecompra ? ` · ${f.compras} compras` : ''}${f.monto_mes != null ? ` · ${formatMoney(f.monto_mes)} al mes` : ''}${f.acepta_mensajes ? ' · acepta mensajes' : ''}`}
                </Text>
                <Llamar numero={f.telefono} />
              </View>
            </Vidrio>
          </Pressable>
        );
      })}
      {datos && !visibles.length ? (
        <Vacio titulo={esRecompra ? 'No hay clientes en este grupo' : 'Nadie dejó de venir'} tono="bien" />
      ) : null}
    </>
  );
}
