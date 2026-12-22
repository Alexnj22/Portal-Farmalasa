// Precios por revisar, NATIVA — la pestaña del portal (`TabPreciosPorRevisar`,
// 2026-12-22): los que quedaron en $0, bajo el costo, con el Público sobre el
// Regular, fuera de su porcentaje o distintos entre presentaciones iguales. La
// lista se llena sola cada mañana. Aquí no se escribe ningún precio.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Text, View } from 'react-native';
import { Stack } from 'expo-router';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { agruparPreciosPorRevisar, leerPreciosPorRevisar, marcarPreciosAMano, MOTIVO_PRECIO, PRECIOS_DE_VENTA } from '@nucleo/data/precios';
import { filtrar } from '@nucleo/utils/busqueda';
import { formatMoney } from '@nucleo/utils/formatNumber';
import Refrescar from '../../componentes/Refrescar';
import Vidrio from '../../componentes/Vidrio';
import { BARRA_NATIVA } from '../../componentes/PilaDePestana';
import { colorSistema } from '../../componentes/Formulario';
import { Aviso, BotonGrande, Cargando, PantallaSinDato, Vacio } from '../../componentes/formulario/Piezas';
import { Pildora } from '../../componentes/avisos/Piezas';
import { MARCA } from '../../componentes/inicio/marca';
import { fallo, listo, trabajando } from '../../componentes/Progreso';

const GRAVE = ['bajo_costo', 'en_cero'];

function Producto({ p, puedeEditar, onAMano }) {
  return (
    <Vidrio radio={20}>
      <View style={{ padding: 14, gap: 10 }}>
        <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>{p.nombre}</Text>
        {p.presentaciones.map((x) => (
          <View key={x.id_presentacion} style={{ gap: 5 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              <Text style={{ color: colorSistema.texto2, fontSize: 13, fontWeight: '600' }}>{x.descripcion}</Text>
              {x.motivos.map((m) => <Pildora key={m} texto={MOTIVO_PRECIO[m] ?? m} color={GRAVE.includes(m) ? MARCA.rojo : MARCA.ambar} />)}
            </View>
            {PRECIOS_DE_VENTA.map(([k, rotulo]) => (
              <View key={k} style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{rotulo}</Text>
                <Text style={{ color: Number(x[k]) > 0 ? colorSistema.texto : MARCA.rojo, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{formatMoney(x[k])}</Text>
              </View>
            ))}
          </View>
        ))}
        {puedeEditar ? <BotonGrande borde texto="Precios a mano" onPress={() => onAMano(p)} /> : null}
      </View>
    </Vidrio>
  );
}

export default function PreciosPorRevisar() {
  const { hasPermission } = useAuth();
  const puedeVer = hasPermission('productos_editar_precios');
  const puedeEditar = hasPermission('productos_editar_precios', 'can_edit');
  const [filas, setFilas] = useState(null);
  const [error, setError] = useState(null);
  const [recargando, setRecargando] = useState(false);
  const [texto, setTexto] = useState('');

  const cargar = useCallback(async () => {
    const { data, error: e } = await leerPreciosPorRevisar();
    setError(e);
    setFilas(data ?? []);
  }, []);
  useEffect(() => { if (puedeVer) cargar(); }, [cargar, puedeVer]);

  const productos = useMemo(() => agruparPreciosPorRevisar(filas ?? []), [filas]);
  const visibles = useMemo(() => (texto.trim() ? filtrar(texto, productos, (p) => [p.nombre]) : productos), [productos, texto]);

  const marcar = async (p) => {
    trabajando('Guardando…');
    const { ok, error: e } = await marcarPreciosAMano(p.product_id, true);
    if (!ok) { fallo('No se pudo guardar', e); return; }
    useStaffStore.getState().appendAuditLog('PRECIOS_A_MANO', String(p.product_id), { producto: p.nombre });
    listo('Precios a mano', `${p.nombre} ya no se recalcula solo.`);
    await cargar();
  };
  const preguntar = (p) => Alert.alert('Poner sus precios a mano',
    `${p.nombre} no se recalcula cuando una compra cambia el Regular, y no se compara con su porcentaje. Un precio en $0 o bajo el costo sí se sigue avisando.`,
    [{ text: 'Cancelar', style: 'cancel' }, { text: 'Sí, a mano', onPress: () => marcar(p) }]);

  if (!puedeVer) return <PantallaSinDato titulo="Precios por revisar" texto="No tienes permiso para ver esta pantalla." />;
  return (
    <>
      <Stack.Screen options={{
        ...BARRA_NATIVA, title: 'Precios por revisar',
        headerSearchBarOptions: { placeholder: 'Buscar producto', onChangeText: (e) => setTexto(e.nativeEvent.text), onCancelButtonPress: () => setTexto('') },
      }} />
      <FlatList data={visibles} keyExtractor={(p) => String(p.product_id)} contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 48 }}
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await cargar(); setRecargando(false); }} />}
        ListHeaderComponent={error ? <Aviso tono="freno" texto={error} /> : null}
        ListEmptyComponent={filas === null ? <Cargando /> : error ? null
          : <Vacio titulo={productos.length ? 'Ningún producto coincide' : 'Ningún precio por revisar'} detalle={productos.length ? null : 'La lista se actualiza cada mañana.'} />}
        renderItem={({ item }) => <Producto p={item} puedeEditar={puedeEditar} onAMano={preguntar} />} />
    </>
  );
}
