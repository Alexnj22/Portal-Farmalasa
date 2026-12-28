// Reportes de administración, NATIVO — `ReportesPrivadosView`: los que esta
// persona puede abrir. Cuáles salen lo decide la base; tocar uno lo abre en
// `reporte/[clave]`.
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router, Stack } from 'expo-router';
import { listarReportesPrivados, tituloDeReporte } from '@nucleo/data/reportesPrivados';
import { Presionable as Pressable } from '../componentes/Tocable';
import Refrescar from '../componentes/Refrescar';
import { BARRA_NATIVA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, Cargando, Vacio } from '../componentes/formulario/Piezas';
import Vidrio from '../componentes/Vidrio';

export default function Reportes() {
  const [reportes, setReportes] = useState(null);
  const [error, setError] = useState(false);
  const [recargando, setRecargando] = useState(false);

  const cargar = useCallback(async () => {
    const { data, error: e } = await listarReportesPrivados().catch((err) => ({ data: null, error: err }));
    setError(!!e);
    setReportes(data || []);
  }, []);
  useEffect(() => { cargar(); }, [cargar]); // eslint-disable-line react-hooks/set-state-in-effect -- carga inicial

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: 'Reportes' }} />
      <ScrollView style={{ flex: 1 }} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingVertical: 12, paddingBottom: 48, gap: 12 }}
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await cargar(); setRecargando(false); }} />}>
        {error ? <View style={{ marginHorizontal: 16 }}><Aviso tono="freno" texto="No se pudieron cargar los reportes. Desliza hacia abajo para intentar otra vez." /></View> : null}
        {reportes == null ? <Cargando /> : null}
        {reportes && !reportes.length && !error ? <Vacio titulo="Sin reportes" /> : null}
        {(reportes || []).map((r) => (
          <Pressable key={r.clave} style={{ marginHorizontal: 16 }} accessibilityRole="button" accessibilityLabel={tituloDeReporte(r)}
            onPress={() => router.push({ pathname: '/reporte/[clave]', params: { clave: r.clave } })}>
            {({ pressed }) => (
              <Vidrio radio={20} interactivo>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingHorizontal: 16, paddingVertical: 12, transform: [{ scale: pressed ? 0.98 : 1 }] }}>
                  <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 17 }}>{tituloDeReporte(r)}</Text>
                  <Text style={{ color: colorSistema.texto2, fontSize: 20, fontWeight: '300' }}>›</Text>
                </View>
              </Vidrio>
            )}
          </Pressable>
        ))}
      </ScrollView>
    </>
  );
}
