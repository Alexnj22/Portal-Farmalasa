// El visor de archivos DENTRO de la app (2026-11-12, usuario: «le di en abrir
// a un archivo, pero abre un navegador, no se abre dentro de la app»). Todo lo
// que el núcleo abre con `abrirEnPestanaNueva` (expediente, documentos,
// comprobantes, folios…) llega acá por `plataforma/descargas.js`.
//
// iPhone: el WebView del sistema muestra PDF, imágenes y documentos de Office
// tal cual. Android: su WebView NO pinta PDF, así que el PDF se dibuja con
// pdf.js página por página; una imagen va directo; lo demás (un .docx) no
// tiene cómo verse dentro y se abre en el navegador, como antes.
//
// «Navegador» (arriba a la derecha) queda como salida: para guardar o
// compartir con los botones del sistema.
import { useEffect, useMemo, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { Presionable as Pressable } from '../componentes/Tocable';
import Indicador from '../componentes/Indicador';
import { Stack, useLocalSearchParams } from 'expo-router';
import { WebView } from 'react-native-webview';
import * as WebBrowser from 'expo-web-browser';
import { colorSistema } from '../componentes/Formulario';
import { Aviso } from '../componentes/formulario/Piezas';
import { paginaPdf } from '../componentes/pdfEnWebView';

const extensionDe = (url) => (String(url || '').split('?')[0].split('#')[0].match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
const IMAGENES = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif']);

export default function Visor() {
  const { url, titulo } = useLocalSearchParams();
  const [cargando, setCargando] = useState(true);
  const [fallo, setFallo] = useState(false);
  const ext = extensionDe(url);
  const pdfEnAndroid = Platform.OS === 'android' && ext === 'pdf';
  const [datos, setDatos] = useState(null);
  useEffect(() => {
    if (!pdfEnAndroid || !url) return undefined;
    let vivo = true;
    fetch(String(url))
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.blob(); })
      .then((b) => new Promise((ok, mal) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(',')[1] || ''); fr.onerror = mal; fr.readAsDataURL(b); }))
      .then((b64) => { if (vivo) setDatos(b64); })
      .catch(() => { if (vivo) { setFallo(true); setCargando(false); } });
    return () => { vivo = false; };
  }, [pdfEnAndroid, url]);
  const fuente = useMemo(() => {
    if (!url) return null;
    if (pdfEnAndroid) return datos ? { html: paginaPdf(datos), baseUrl: 'https://cdnjs.cloudflare.com' } : null;
    if (Platform.OS === 'android' && IMAGENES.has(ext)) {
      return { html: `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=5"><style>html,body{margin:0;background:#000;height:100%;display:flex;align-items:center;justify-content:center}img{max-width:100%;max-height:100%}</style></head><body><img src=${JSON.stringify(String(url))}></body></html>` };
    }
    return { uri: String(url) };
  }, [url, ext, pdfEnAndroid, datos]);
  const afuera = () => { if (url) WebBrowser.openBrowserAsync(String(url)).catch(() => {}); };

  return (
    <>
      <Stack.Screen options={{
        title: titulo ? String(titulo) : 'Documento', headerLargeTitle: false, headerTransparent: false,
        headerRight: () => (
          <Pressable onPress={afuera} hitSlop={10} accessibilityRole="button" accessibilityLabel="Abrir en el navegador para guardar o compartir">
            <Text style={{ color: colorSistema.acento, fontSize: 16, fontWeight: '600' }}>Navegador</Text>
          </Pressable>
        ),
      }} />
      {!url ? <Aviso tono="freno" texto="No hay documento que abrir." /> : !fuente ? (
        <View style={{ flex: 1, backgroundColor: '#525659', justifyContent: 'center' }}>
          {fallo ? <Aviso tono="freno" texto="No se pudo bajar el documento. Prueba con «Navegador», arriba." /> : <Indicador color="#fff" />}
        </View>
      ) : (
        <View style={{ flex: 1, backgroundColor: '#525659' }}>
          <WebView source={fuente} originWhitelist={['*']} style={{ flex: 1, backgroundColor: 'transparent' }}
            onLoadEnd={() => setCargando(false)} onError={() => { setCargando(false); setFallo(true); }}
            allowsInlineMediaPlayback mixedContentMode="always" setSupportMultipleWindows={false} />
          {cargando ? <Indicador style={{ position: 'absolute', top: '45%', alignSelf: 'center' }} color="#fff" /> : null}
          {fallo ? (
            <View style={{ position: 'absolute', top: 24, left: 16, right: 16 }}>
              <Aviso tono="freno" texto="No se pudo mostrar el documento. Prueba con «Navegador», arriba." />
            </View>
          ) : null}
        </View>
      )}
    </>
  );
}

