// El informe de un pedido de varios productos, NATIVO — `InformeGrupoExistencia`
// del portal (2026-11-30). `id` es el pedido (`consultas_existencia_grupos`).
//
// Por producto: lo que falta o sobra en el conteo de origen (p. ej. Bodega), lo
// que contó cada sucursal, qué parece haber pasado (cruce, no salió de Bodega,
// diferencia de Bodega, revisar) y los ajustes de inventario desde ese conteo.
// Lo decide la base (`consulta_existencia_grupo_informe`); aquí sólo se pinta.
import { useCallback, useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { fetchInformeDeGrupo, VEREDICTOS, explicarVeredicto } from '@nucleo/data/consultasExistencia';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { formatQty } from '@nucleo/utils/formatNumber';
import Refrescar from '../../../componentes/Refrescar';
import Segmentos from '../../../componentes/Segmentos';
import FijoArriba from '../../../componentes/FijoArriba';
import Vidrio from '../../../componentes/Vidrio';
import { BARRA_NATIVA } from '../../../componentes/PilaDePestana';
import { colorSistema } from '../../../componentes/Formulario';
import { colorDeVariante } from '../../../componentes/colorDeVariante';
import { Aviso, Cargando, Vacio, exigeParametro } from '../../../componentes/formulario/Piezas';
import { ErrorConReintento } from '../../../componentes/ListaPaginada';
import { Pildora } from '../../../componentes/avisos/Piezas';
import { MARCA } from '../../../componentes/inicio/marca';

const FILTROS = [
  { id: 'todos', label: 'Todos' },
  { id: 'explicado', label: 'Cruce' },
  { id: 'bodega', label: 'Bodega' },
  { id: 'revisar', label: 'Revisar' },
  { id: 'pendiente', label: 'Falta' },
];

const pasaFiltro = (p, f) => f === 'todos'
  || (f === 'explicado' && (p.veredicto === 'cruce' || p.veredicto === 'no_salio'))
  || p.veredicto === f;

function textoDeSala(s) {
  if (s.estado === 'PENDIENTE') return 'Por contar';
  if (s.estado === 'RECONTAR') return 'Recontando';
  if (!s.diferencia) return 'Cuadra';
  return `${s.diferencia < 0 ? 'Faltan' : 'Sobran'} ${s.texto ?? formatQty(Math.abs(s.diferencia))}`;
}

function colorDeSala(s) {
  if (s.estado === 'PENDIENTE' || s.estado === 'RECONTAR') return colorSistema.texto2;
  if (!s.diferencia) return MARCA.verde;
  return s.diferencia < 0 ? MARCA.rojo : MARCA.ambar;
}

function Producto({ p }) {
  const v = VEREDICTOS[p.veredicto] ?? VEREDICTOS.revisar;
  return (
    <Vidrio radio={20}>
      <View style={{ padding: 14, gap: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{p.nombre}</Text>
            {p.bodega_texto ? (
              <Text style={{ color: colorSistema.texto2, fontSize: 13, fontWeight: '600' }}>
                {`En Bodega ${p.bodega < 0 ? 'faltan' : 'sobran'} ${p.bodega_texto}`}
              </Text>
            ) : null}
          </View>
          <Pildora texto={v.texto} color={colorDeVariante(v.variant)} />
        </View>
        <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{explicarVeredicto(p)}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {(p.salas ?? []).map((s) => <Pildora key={s.sala} texto={`${s.sala}: ${textoDeSala(s)}`} color={colorDeSala(s)} />)}
        </View>
        {p.ajustes?.length ? (
          <View style={{ gap: 4, paddingTop: 8, borderTopWidth: 0.5, borderTopColor: colorSistema.separador }}>
            <Text style={{ color: colorSistema.texto2, fontSize: 12, fontWeight: '700' }}>AJUSTES DE INVENTARIO</Text>
            {p.ajustes.map((a, i) => (
              <View key={i} style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <Text style={{ color: colorSistema.texto, fontSize: 13, fontWeight: '600' }}>{a.tipo}</Text>
                <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
                  {`· ${a.sucursal ?? 'Sucursal'} · ${fechaNumerica(a.fecha)}${a.cantidad != null ? ` · ${formatQty(a.cantidad)} ${String(a.presentacion ?? '').toLowerCase()}` : ''}`}
                </Text>
                <Pildora color={a.aplicado ? MARCA.verde : colorSistema.texto2}
                  texto={a.aplicado ? 'Aplicado' : a.estado === 'REJECTED' ? 'Rechazado' : 'Sin aplicar'} />
              </View>
            ))}
          </View>
        ) : null}
      </View>
    </Vidrio>
  );
}

function InformeDelPedido() {
  const { id } = useLocalSearchParams();
  const [informe, setInforme] = useState(null);
  const [error, setError] = useState(null);
  const [filtro, setFiltro] = useState('todos');
  const [recargando, setRecargando] = useState(false);

  const cargar = useCallback(async () => {
    const { data, error: e } = await fetchInformeDeGrupo(id);
    if (e) setError(mensajeAmigable(e)); else { setError(null); setInforme(data); }
  }, [id]);
  useFocusEffect(useCallback(() => { cargar(); }, [cargar]));

  const productos = useMemo(() => informe?.productos ?? [], [informe]);
  const cuenta = useMemo(() => Object.fromEntries(FILTROS.map((f) => [f.id, productos.filter((p) => pasaFiltro(p, f.id)).length])), [productos]);
  const visibles = useMemo(() => productos.filter((p) => pasaFiltro(p, filtro)), [productos, filtro]);
  const g = informe?.grupo;
  const terminado = Boolean(g?.cerrado_at);

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: productos.length ? `Conteo de ${formatQty(productos.length)} productos` : 'Informe del pedido', headerLargeTitle: false }} />
      {informe ? (
        <FijoArriba>
          <Segmentos activa={filtro} onCambiar={setFiltro}
            opciones={FILTROS.map((f) => ({ id: f.id, label: `${f.label} ${formatQty(cuenta[f.id] ?? 0)}` }))} />
        </FijoArriba>
      ) : null}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 48 }}
        contentInsetAdjustmentBehavior="automatic"
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await cargar(); setRecargando(false); }} />}>
        {error && !informe ? <ErrorConReintento mensaje={error} onReintentar={cargar} />
          : !informe ? <Cargando />
            : (
              <>
                <Aviso tono={terminado ? 'nota' : 'cuidado'}
                  texto={`${g?.created_at ? `Pedido el ${fechaNumerica(g.created_at)}. ` : ''}${terminado
                    ? 'Todas las sucursales terminaron de contar.'
                    : 'Las sucursales todavía están contando. Lo que falta sale como «Por contar».'}`} />
                {visibles.length ? visibles.map((p) => <Producto key={p.erp_product_id} p={p} />)
                  : <Vacio titulo="No hay productos aquí" icono="ClipboardCheck" />}
              </>
            )}
      </ScrollView>
    </>
  );
}

export default exigeParametro(InformeDelPedido, 'id', { titulo: 'Informe del pedido', texto: 'No se encontró el pedido.' });
