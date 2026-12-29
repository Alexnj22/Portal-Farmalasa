// Los pedidos de una sucursal: en qué va, qué le falta y sus dos botones.
// La base decide quién los ve; a los demás les llega vacío.
import { Alert, Text, View } from 'react-native';
import { accionDeSucursal, estadoDeSucursal, pendientesDeSucursal, useAjustesDeSucursal } from '@nucleo/hooks/useAjustesDeSucursal';
import { colorSistema } from '../Formulario';
import { Pildora } from '../avisos/Piezas';
import { pedirMotivo } from '../bitacoras/Piezas';
import { BotonGrande } from '../formulario/Piezas';
import { MARCA } from '../inicio/marca';
import Vidrio from '../Vidrio';

const colorDe = (tono) => (tono === 'success' ? MARCA.verde : tono === 'warning' ? MARCA.ambar : colorSistema.texto2);

export default function AjustesDeSucursal({ puede }) {
  const { filas, error, ocupada, cargar, reintentar, apagar } = useAjustesDeSucursal(puede);
  const avisar = (r, bien) => Alert.alert(r.error ? 'No se guardó' : 'Listo', r.error ?? r.detalle ?? bien);
  const alApagar = async (s) => {
    const motivo = await pedirMotivo({ titulo: `¿Apagar ${s.nombre || 'la sucursal'}?`,
      mensaje: 'Deja de recibir pedidos y sus productos salen del Mín/Máx de Bodega. Escribe el motivo.', confirmar: 'Apagar', destructivo: true });
    if (motivo) avisar(await apagar(s.branch_id, motivo), 'La sucursal quedó apagada.');
  };

  if (error) {
    return (
      <View style={{ marginHorizontal: 16, gap: 10 }}>
        <Text style={{ color: MARCA.rojo, fontSize: 14, fontWeight: '600' }}>{error}</Text>
        <BotonGrande texto="Reintentar" borde onPress={cargar} />
      </View>
    );
  }
  return filas.map((s) => {
    const estado = estadoDeSucursal(s);
    const accion = accionDeSucursal(s);
    return (
      <View key={s.branch_id} style={{ marginHorizontal: 16 }}>
        <Vidrio radio={20}>
          <View style={{ padding: 12, gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{s.nombre || `Sucursal ${s.branch_id}`}</Text>
              <Pildora texto={estado.texto} color={colorDe(estado.tono)} />
            </View>
            {pendientesDeSucursal(s).map((t) => <Text key={t} style={{ color: colorSistema.texto2, fontSize: 13 }}>{t}</Text>)}
            {s.puede_reintentar ? (
              <BotonGrande texto={ocupada === s.branch_id ? 'Un momento…' : accion.texto} deshabilitado={ocupada !== null}
                onPress={async () => avisar(await reintentar(s.branch_id), accion.listo)} />
            ) : null}
            {s.puede_apagar ? (
              <BotonGrande texto={ocupada === s.branch_id ? 'Un momento…' : 'Apagar'} borde color={MARCA.rojo} deshabilitado={ocupada !== null} onPress={() => alApagar(s)} />
            ) : null}
          </View>
        </Vidrio>
      </View>
    );
  });
}
