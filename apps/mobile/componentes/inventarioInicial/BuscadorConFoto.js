// Buscar el producto por nombre o código en el inventario inicial: sugiere al
// escribir, con la foto para reconocer la caja. Trae si lleva lote y si vence,
// que es lo que la hoja de conteo necesita para pedirlos.
import { useEffect, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { Presionable as Pressable } from '../Tocable';
import { filasDeResultado, useProductosDeInventarioInicial } from '@nucleo/hooks/useProductosDeInventarioInicial';
import Indicador from '../Indicador';
import IconoFijo from './piel/IconoFijo';
import { iconoDe } from '../../tema/iconos';
import { colorSistema } from './piel/Formulario';
import { Aviso, BotonGrande, Campo } from './piel/Piezas';
import FotoDeProducto from './FotoDeProducto';
import BuscarEnSrs from './BuscarEnSrs';

// `pie(texto, { sinSenal })`: lo que se ofrece cuando el producto no está en la lista (crearlo, contarlo e
// identificarlo después). Sin señal también: no se sabe cuál es, pero se puede contar.
// `onTexto(q)`: lo escrito, para que la pantalla le deje el espacio a los resultados.
// `onSrs(resultado)`: qué hacer con lo elegido en la SRS; sin eso no se busca ahí.
export default function BuscadorConFoto({ onElegir, pie, onSrs = null, inicial = '', autoFocus = true, onTexto = null }) {
  const [q, setQ] = useState(inicial);
  useEffect(() => { onTexto?.(q); }, [q, onTexto]);
  const { resultado, buscando, reintentar } = useProductosDeInventarioInicial(q);
  const filas = filasDeResultado(resultado);
  return (
    <View style={{ gap: 6, paddingTop: 6 }}>
      <View>
        <Campo multiline={false} autoFocus={autoFocus} value={q} onChangeText={setQ} placeholder="Escribe el nombre o el código" autoCorrect={false} clearButtonMode="while-editing"
          style={{ paddingLeft: 46, minHeight: 52 }} />
        {/* La lupa dice que aquí se escribe. */}
        <View pointerEvents="none" style={{ position: 'absolute', left: 16, top: 0, bottom: 0, justifyContent: 'center' }}>
          <IconoFijo name={iconoDe('Search')} size={20} color={colorSistema.texto2} />
        </View>
        {/* Android no trae la «x» de borrar. */}
        {Platform.OS === 'android' && q ? (
          <Pressable onPress={() => setQ('')} accessibilityRole="button" accessibilityLabel="Borrar lo escrito"
            style={{ position: 'absolute', right: 4, top: 0, bottom: 0, width: 48, alignItems: 'center', justifyContent: 'center' }}>
            <IconoFijo name={iconoDe('X')} size={20} color={colorSistema.texto2} />
          </Pressable>
        ) : null}
      </View>
      {resultado?.error && !buscando ? (
        <View style={{ gap: 10, paddingTop: 6 }}>
          <Aviso tono="freno" texto={resultado.error} />
          <BotonGrande texto="Buscar de nuevo" onPress={reintentar} />
        </View>
      ) : null}
      {resultado?.aproximado && filas.length ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`No hay uno exacto para «${resultado.texto}»: estos se parecen.`}</Text> : null}
      {filas.map((p, i) => (
        <Pressable key={p.id} onPress={() => onElegir(p)} accessibilityRole="button"
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingVertical: 8,
            borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador, opacity: pressed ? 0.6 : 1 })}>
          <FotoDeProducto uri={p.foto_url} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>{p.nombre}</Text>
            <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{[p.laboratorios?.nombre, p.codigo_barras, p.regulado ? 'Lleva lote' : null].filter(Boolean).join(' · ')}</Text>
          </View>
        </Pressable>
      ))}
      {buscando && !filas.length ? <Indicador /> : null}
      {onSrs && resultado && !buscando && !resultado.error && !/^\d+$/.test(q.trim()) ? (
        <View style={{ paddingTop: 10 }}><BuscarEnSrs texto={q} sola={!filas.length} onElegir={onSrs} /></View>
      ) : null}
      {resultado && !buscando && (!resultado.error || resultado.deRed) ? pie?.(resultado.texto, { sinSenal: !!resultado.deRed }) : null}
    </View>
  );
}
