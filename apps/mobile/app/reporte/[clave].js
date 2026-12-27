// Un reporte suelto de administración, por su enlace — `ReportePrivadoView`.
//
// Quién lo puede leer lo decide la base: a quien no le toca, el almacén le
// contesta que no existe. El reporte trae su propio código, así que va en un
// WebView que no recibe la sesión ni sale de su página; lo único que se le
// acepta es la tabla que pide guardar.
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { Stack, useLocalSearchParams } from 'expo-router';
import { WebView } from 'react-native-webview';
import { leerReportePrivado } from '@nucleo/data/reportesPrivados';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { compartirCsvArmado } from '../../componentes/sistema/csv';
import { PantallaSinDato } from '../../componentes/formulario/Piezas';
import Indicador from '../../componentes/Indicador';
import { fallo } from '../../componentes/Progreso';

const TITULO = 'Reporte';

export default function Reporte() {
  const { clave } = useLocalSearchParams();
  const [intento, setIntento] = useState(0);
  const [estado, setEstado] = useState({ fase: 'cargando' });
  const [pintado, setPintado] = useState(false);
  const compartiendo = useRef(false);

  useEffect(() => {
    let vivo = true;
    leerReportePrivado(clave)
      .then(({ html, error }) => { if (vivo) setEstado(error ? { fase: 'fallo' } : html ? { fase: 'listo', html } : { fase: 'no-esta' }); })
      .catch(() => { if (vivo) setEstado({ fase: 'fallo' }); });
    return () => { vivo = false; };
  }, [clave, intento]);

  const reintentar = () => { setPintado(false); setEstado({ fase: 'cargando' }); setIntento((n) => n + 1); };

  const recibir = useCallback(async (e) => {
    let m = null;
    try { m = JSON.parse(e.nativeEvent.data); } catch { return; }
    if (m?.tipo !== 'csv' || typeof m.texto !== 'string' || compartiendo.current) return;
    compartiendo.current = true;
    try {
      await compartirCsvArmado({ texto: m.texto, filas: Number(m.filas) || 0, nombre: String(m.nombre || TITULO), modulo: 'reportes_privados' });
    } catch (err) {
      fallo('No se pudo guardar la tabla', mensajeAmigable(err, 'Vuelve a intentar.'));
    } finally { compartiendo.current = false; }
  }, []);

  if (estado.fase === 'cargando') return <PantallaSinDato titulo={TITULO} cargando />;
  if (estado.fase === 'no-esta') return <PantallaSinDato titulo={TITULO} texto="No puedes ver este reporte" detalle="El enlace no es correcto o tu cargo no tiene acceso." />;
  if (estado.fase === 'fallo') return <PantallaSinDato titulo={TITULO} texto="No se pudo abrir el reporte" detalle="Revisa tu conexión e intenta otra vez." onReintentar={reintentar} />;

  return (
    <View style={{ flex: 1 }}>
      <Stack.Screen options={{ title: TITULO, headerLargeTitle: false, headerTransparent: false, headerShadowVisible: false }} />
      <WebView source={{ html: estado.html }} originWhitelist={['about:*']} style={{ flex: 1, backgroundColor: 'transparent', opacity: pintado ? 1 : 0 }}
        onShouldStartLoadWithRequest={(r) => r.url.startsWith('about:')} setSupportMultipleWindows={false}
        allowFileAccess={false} domStorageEnabled={false} incognito
        onLoadEnd={() => setPintado(true)} onError={() => setEstado({ fase: 'fallo' })}
        onContentProcessDidTerminate={reintentar} onRenderProcessGone={reintentar}
        onMessage={recibir} />
      {pintado ? null : <Indicador style={{ position: 'absolute', top: '45%', alignSelf: 'center' }} />}
    </View>
  );
}
