// Un documento dentro del aviso, en la app (2026-12-19). Gemelo de
// `src/components/common/DocumentoDelAviso.jsx`: el rótulo («Memorándum» y el
// nombre), un botón para abrirlo entero o guardarlo, y el documento completo:
//   · PDF: todas las páginas en un WebView (iPhone lo pinta solo; Android con
//     pdf.js, como el visor).
//   · Word: sus párrafos, títulos, listas y negritas (la vista guardada).
//   · Excel o CSV: la tabla, por hoja, con desplazamiento lateral.
//   · Texto: tal cual.
// Todo entra como <Text>: nunca HTML de quien lo escribió.
import { useEffect, useMemo, useState } from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router';
import { WebView } from 'react-native-webview';
import { Presionable as Pressable } from '../Tocable';
import Indicador from '../Indicador';
import { colorSistema } from '../Formulario';
import { MARCA } from '../inicio/marca';
import { paginaPdf } from '../pdfEnWebView';
import { comoSeLee, nombreDeClase, pesoLegible } from '@nucleo/utils/contenidoDeAviso';
import { leerTextoDeDocumento, leerVistaDeDocumento, urlDeDocumentoDeAviso } from '@nucleo/data/system';

function Pdf({ url }) {
  const [datos, setDatos] = useState(null);
  const [fallo, setFallo] = useState(false);
  const enAndroid = Platform.OS === 'android';
  useEffect(() => {
    if (!enAndroid) return undefined;
    let vivo = true;
    fetch(url)
      .then((r) => { if (!r.ok) throw new Error(String(r.status)); return r.blob(); })
      .then((b) => new Promise((ok, mal) => { const fr = new FileReader(); fr.onload = () => ok(String(fr.result).split(',')[1] || ''); fr.onerror = mal; fr.readAsDataURL(b); }))
      .then((b64) => { if (vivo) setDatos(b64); })
      .catch(() => { if (vivo) setFallo(true); });
    return () => { vivo = false; };
  }, [enAndroid, url]);
  const fuente = useMemo(() => (enAndroid ? (datos ? { html: paginaPdf(datos), baseUrl: 'https://cdnjs.cloudflare.com' } : null) : { uri: url }), [enAndroid, datos, url]);
  if (fallo) return <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>No se pudo mostrar el PDF. Ábrelo con el botón de arriba.</Text>;
  return (
    <View style={{ height: 480, borderRadius: 12, overflow: 'hidden', backgroundColor: '#525659' }}>
      {fuente ? (
        <WebView source={fuente} originWhitelist={['*']} nestedScrollEnabled style={{ flex: 1, backgroundColor: 'transparent' }}
          setSupportMultipleWindows={false} onError={() => setFallo(true)} />
      ) : <Indicador color="#fff" style={{ marginTop: 200 }} />}
    </View>
  );
}

function Tabla({ hojas }) {
  const [hoja, setHoja] = useState(0);
  const h = hojas[hoja] ?? hojas[0];
  if (!h) return null;
  return (
    <View style={{ gap: 8 }}>
      {hojas.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
          {hojas.map((x, i) => (
            <Pressable key={i} onPress={() => setHoja(i)} accessibilityRole="tab" accessibilityState={{ selected: i === hoja }}
              style={{ minHeight: 36, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 18, backgroundColor: i === hoja ? colorSistema.relleno : 'transparent' }}>
              <Text style={{ color: i === hoja ? colorSistema.texto : colorSistema.texto2, fontSize: 14, fontWeight: '600' }}>{x.nombre}</Text>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      <ScrollView horizontal nestedScrollEnabled>
        <View style={{ borderRadius: 10, borderWidth: 1, borderColor: colorSistema.separador }}>
          {h.filas.map((f, i) => (
            <View key={i} style={{ flexDirection: 'row', backgroundColor: i === 0 ? colorSistema.relleno : 'transparent' }}>
              {f.map((c, j) => (
                <Text key={j} style={{ width: 140, paddingHorizontal: 8, paddingVertical: 6, fontSize: 14, color: i === 0 ? colorSistema.texto : colorSistema.texto2, fontWeight: i === 0 ? '600' : '400', fontVariant: ['tabular-nums'] }}>{c}</Text>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
      {h.recortada ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Se muestran las primeras {h.filas.length} filas de {h.recortada}. Ábrelo para verlo entero.</Text> : null}
    </View>
  );
}

function Cuerpo({ doc, Partes, base }) {
  const forma = comoSeLee(doc);
  const [url, setUrl] = useState(null);
  const [datos, setDatos] = useState({ cargando: forma !== 'descargar', error: false, valor: null });
  useEffect(() => {
    let vivo = true;
    const pedir = forma === 'pdf' ? urlDeDocumentoDeAviso(doc.ruta).then((u) => { if (vivo) setUrl(u); return null; })
      : forma === 'vista' ? leerVistaDeDocumento(doc.vista)
        : forma === 'texto' ? leerTextoDeDocumento(doc.ruta) : Promise.resolve(null);
    pedir.then((valor) => { if (vivo) setDatos({ cargando: false, error: false, valor }); })
      .catch(() => { if (vivo) setDatos({ cargando: false, error: true, valor: null }); });
    return () => { vivo = false; };
  }, [forma, doc.ruta, doc.vista]);

  const nota = (t) => <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{t}</Text>;
  if (forma === 'descargar') return nota('Este archivo no se puede ver aquí. Ábrelo, o pide que lo suban como PDF, .docx o .xlsx.');
  if (datos.cargando) return <Indicador />;
  if (datos.error) return nota('No se pudo abrir el documento. Ábrelo con el botón de arriba.');
  if (forma === 'pdf') return url ? <Pdf url={url} /> : null;
  if (forma === 'texto') return <Text style={{ ...base, fontSize: 15 }} selectable>{datos.valor}</Text>;
  const v = datos.valor;
  if (v?.tipo === 'tabla') return <Tabla hojas={v.hojas || []} />;
  return (
    <View style={{ gap: 8 }}>
      {(v?.bloques || []).map((b, i) => {
        if (b.tipo === 'titulo') return <Text key={i} style={{ ...base, fontWeight: '700' }}><Partes partes={b.partes} /></Text>;
        if (b.tipo === 'lista') {
          return (
            <View key={i} style={{ gap: 4 }}>
              {(b.items || []).map((it, j) => (
                <View key={j} style={{ flexDirection: 'row', gap: 8 }}><Text style={base}>•</Text><Text style={{ ...base, flex: 1 }}><Partes partes={it} /></Text></View>
              ))}
            </View>
          );
        }
        return <Text key={i} style={base}><Partes partes={b.partes} /></Text>;
      })}
    </View>
  );
}

export default function DocumentoDelAviso({ doc, Partes, base }) {
  const [abriendo, setAbriendo] = useState(false);
  const abrir = async () => {
    setAbriendo(true);
    try {
      const url = await urlDeDocumentoDeAviso(doc.ruta);
      router.push({ pathname: '/visor', params: { url, titulo: doc.nombre } });
    } catch { /* queda el botón para reintentar */ }
    setAbriendo(false);
  };
  return (
    <View style={{ gap: 10, padding: 12, borderRadius: 14, backgroundColor: colorSistema.relleno }}
      accessibilityLabel={`${nombreDeClase(doc.clase)}: ${doc.nombre}`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ color: MARCA.azulClaro, fontSize: 13, fontWeight: '600' }}>{nombreDeClase(doc.clase)}</Text>
          <Text style={{ color: colorSistema.texto, fontSize: 15 }} numberOfLines={1}>{doc.nombre}</Text>
          <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{pesoLegible(doc.tamano)}</Text>
        </View>
        <Pressable onPress={abrir} disabled={abriendo} accessibilityRole="button" accessibilityLabel={`Abrir ${doc.nombre}`}
          style={({ pressed }) => ({ minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', borderRadius: 12, opacity: abriendo ? 0.5 : 1, transform: [{ scale: pressed ? 0.97 : 1 }] })}>
          <Text style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '600' }}>{abriendo ? 'Abriendo…' : 'Abrir'}</Text>
        </Pressable>
      </View>
      <Cuerpo doc={doc} Partes={Partes} base={base} />
    </View>
  );
}
