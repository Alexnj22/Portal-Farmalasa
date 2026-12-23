// La fila «Distrito» del registro y de «Mis datos», y su hoja para buscarlo
// (2026-12-21). Son 262: se escribe el nombre y se toca. Debajo de cada uno va
// el municipio y el departamento, porque hay nombres repetidos («San Lorenzo»).
import { useState } from 'react';
import { Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import HojaBuscar, { bajarTeclado } from './HojaBuscar';
import Icono from './Icono';
import Presionable from './Presionable';
import { colorSistema } from './sistema';
import { buscarDistritos } from '../lib/distritos';

export default function SelectorDistrito({ valor, alCambiar, texto = 'Distrito donde vives', titulo = '¿En qué distrito vives?', estilo, abrirRef = null }) {
  const [abierto, setAbierto] = useState(false);
  // Quien revisa el formulario puede abrir la lista: es «llevarlo» al dato que falta.
  if (abrirRef) abrirRef.current = () => setAbierto(true);
  return (
    <>
      <Presionable onPress={() => { bajarTeclado(); Haptics.selectionAsync().catch(() => {}); setAbierto(true); }} accessibilityRole="button"
        accessibilityLabel={valor ? `Distrito, ${valor.nombre}, ${valor.donde}` : `${texto}, elige uno`}
        style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingHorizontal: 16, paddingVertical: 10, opacity: pressed ? 0.6 : 1 }, estilo]}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: estilo?.fontSize ?? 17, color: valor ? colorSistema.texto : colorSistema.placeholder }}>{valor?.nombre ?? texto}</Text>
          {valor ? <Text style={{ fontSize: 13, color: colorSistema.texto2 }}>{valor.donde}</Text> : null}
        </View>
        <Icono sf="chevron.right" respaldo="›" tam={13} color={colorSistema.texto3} />
      </Presionable>
      <HojaBuscar abierto={abierto} titulo={titulo} campo="Busca tu distrito" elegido={valor?.id} buscar={buscarDistritos}
        vacio="No encontramos ese distrito. Prueba con el nombre de tu municipio." alElegir={alCambiar} alCerrar={() => setAbierto(false)} />
    </>
  );
}
