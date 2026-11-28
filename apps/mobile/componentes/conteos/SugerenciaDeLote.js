// Debajo del campo de lote (2026-11-28), gemelo de `SugerenciaDeLote` del
// portal (`src/views/inventario/camposDeConteo.jsx`): los lotes que el sistema
// ya tiene de este producto, para tocar en vez de escribir, y «¿Es el lote X?»
// cuando lo escrito difiere de uno en una letra. La regla es `loteParecido`.
import { Text, View } from 'react-native';
import { loteParecido } from '@nucleo/utils/conteoDeInventario';
import Tocable from '../Tocable';
import { colorSistema } from '../Formulario';
import { MARCA } from '../inicio/marca';

export default function SugerenciaDeLote({ valor, conocidos, onUsar }) {
  const escrito = String(valor ?? '').trim().toUpperCase();
  const parecido = loteParecido(valor, conocidos);
  const otros = (conocidos ?? []).filter((c) => String(c).toUpperCase() !== escrito);
  if (!parecido && (!otros.length || escrito)) return null;
  if (parecido) {
    return (
      <Tocable onPress={() => onUsar(parecido)} style={{ minHeight: 44, justifyContent: 'center' }}>
        <Text style={{ color: MARCA.ambar, fontSize: 15, fontWeight: '700' }}>{`¿Es el lote ${parecido}? Toca para usarlo.`}</Text>
      </Tocable>
    );
  }
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
      <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Lotes de este producto:</Text>
      {otros.slice(0, 6).map((c) => (
        <Tocable key={c} onPress={() => onUsar(c)}
          style={{ minHeight: 36, paddingHorizontal: 12, borderRadius: 18, justifyContent: 'center', backgroundColor: colorSistema.relleno }}>
          <Text style={{ color: colorSistema.texto, fontSize: 14, fontWeight: '700' }}>{c}</Text>
        </Tocable>
      ))}
    </View>
  );
}
