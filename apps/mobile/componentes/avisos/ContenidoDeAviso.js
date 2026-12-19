// Pinta un aviso en la app (2026-12-18): con `contenido` recorre sus bloques
// —negrita, color, títulos, listas y fotos—; sin él, el `message` de siempre.
// Es el gemelo de `src/components/common/ContenidoDeAviso.jsx`. El texto entra
// como <Text>, nunca como HTML: nada de lo que alguien escriba se ejecuta. El
// color sale SÓLO de la lista cerrada de tonos.
import { useEffect, useState } from 'react';
import { Image, Text, View } from 'react-native';
import { getSignedFileUrl, urlPublicaDe } from '@nucleo/utils/storageFiles';
import { colorSistema } from '../Formulario';
import { MARCA } from '../inicio/marca';
import DocumentoDelAviso from './DocumentoDelAviso';

// Se lee al pintar (gate:app-colores): el azul sigue al modo del sistema.
const colorDeTono = (tono) => ({
  danger: MARCA.rojo, warning: MARCA.ambar, success: MARCA.verde, info: MARCA.azulClaro, neutral: colorSistema.texto2,
}[tono]);

function Partes({ partes }) {
  return (partes || []).map((p, i) => {
    const estilo = {};
    if (p.negrita) estilo.fontWeight = '700';
    const c = p.tono ? colorDeTono(p.tono) : null;
    if (c) estilo.color = c;
    return <Text key={i} style={estilo}>{p.texto}</Text>;
  });
}

function Foto({ ruta, pie }) {
  const [url, setUrl] = useState(null);
  const [fallo, setFallo] = useState(false);
  const [proporcion, setProporcion] = useState(4 / 3);
  useEffect(() => {
    let vivo = true;
    getSignedFileUrl(urlPublicaDe('avisos', ruta))
      .then((u) => { if (vivo) { if (u) setUrl(u); else setFallo(true); } })
      .catch(() => { if (vivo) setFallo(true); });
    return () => { vivo = false; };
  }, [ruta]);
  return (
    <View style={{ gap: 6 }}>
      {url ? (
        <Image source={{ uri: url }} resizeMode="contain" accessibilityIgnoresInvertColors accessibilityLabel={pie || 'Foto del aviso'}
          onLoad={(e) => { const s = e.nativeEvent?.source; if (s?.width && s?.height) setProporcion(s.width / s.height); }}
          style={{ width: '100%', aspectRatio: proporcion, maxHeight: 420, borderRadius: 14 }} />
      ) : (
        <View style={{ height: 160, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: colorSistema.relleno }}>
          {fallo ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>No se pudo abrir la foto</Text> : null}
        </View>
      )}
      {pie ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{pie}</Text> : null}
    </View>
  );
}

export default function ContenidoDeAviso({ aviso, tamano = 17, color }) {
  const base = { color: color || colorSistema.texto, fontSize: tamano, lineHeight: Math.round(tamano * 1.4) };
  const bloques = Array.isArray(aviso?.contenido) && aviso.contenido.length ? aviso.contenido : null;
  if (!bloques) return <Text style={base}>{aviso?.message}</Text>;
  return (
    <View style={{ gap: 10 }}>
      {bloques.map((b, i) => {
        if (b.tipo === 'titulo') {
          return <Text key={i} style={{ ...base, color: colorSistema.texto, fontSize: tamano + 3, fontWeight: '700' }}><Partes partes={b.partes} /></Text>;
        }
        if (b.tipo === 'lista') {
          return (
            <View key={i} style={{ gap: 4 }}>
              {(b.items || []).map((it, j) => (
                <View key={j} style={{ flexDirection: 'row', gap: 8 }}>
                  <Text style={base}>•</Text>
                  <Text style={{ ...base, flex: 1 }}><Partes partes={it} /></Text>
                </View>
              ))}
            </View>
          );
        }
        if (b.tipo === 'imagen') return <Foto key={i} ruta={b.ruta} pie={b.pie} />;
        if (b.tipo === 'documento') return <DocumentoDelAviso key={i} doc={b} Partes={Partes} base={base} />;
        return <Text key={i} style={base}><Partes partes={b.partes} /></Text>;
      })}
    </View>
  );
}
