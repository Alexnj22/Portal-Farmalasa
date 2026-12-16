// La foto de un producto en un renglón del inventario inicial; sin foto, el ícono.
import { useState } from 'react';
import { View } from 'react-native';
import Miniatura from '../producto/Miniatura';
import IconoFijo from './piel/IconoFijo';
import { iconoDe } from '../../tema/iconos';
import { colorSistema } from './piel/Formulario';

export default function FotoDeProducto({ uri, lado = 44 }) {
  const [rota, setRota] = useState(null);
  const forma = { width: lado, height: lado, borderRadius: 12 };
  if (uri && rota !== uri) return <Miniatura uri={uri} style={{ ...forma, backgroundColor: '#fff' }} onError={() => setRota(uri)} />;
  return (
    <View style={{ ...forma, alignItems: 'center', justifyContent: 'center', backgroundColor: colorSistema.acentoTinte }}>
      <IconoFijo name={iconoDe('Package')} size={Math.round(lado * 0.45)} color={colorSistema.texto2} />
    </View>
  );
}
