// El período de Compras: mes por mes o un rango libre desde/hasta, como el
// selector de fechas del portal. Lo comparten la lista de siempre y el
// histórico, que por eso no pierde las fechas al cambiar de uno a otro.
import { useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { mesSV, rangoDelMes } from '@nucleo/utils/fecha';
import { colorSistema } from '../Formulario';
import Fecha from '../formulario/Fecha';
import PasoDeMes from '../PasoDeMes';
import Tocable from '../Tocable';
import { MARCA } from '../inicio/marca';

export function usePeriodo() {
  const [mes, setMes] = useState(mesSV);
  // El rango arranca en el mes que se estaba mirando.
  const [libre, setLibre] = useState(null);
  const [desde, hasta] = useMemo(() => (libre ? [libre.desde, libre.hasta] : rangoDelMes(mes)), [mes, libre]);
  const ponerLibre = (cambio) => setLibre((r) => {
    const n = { ...(r || { desde, hasta }), ...cambio };
    return n.desde > n.hasta ? ('desde' in cambio ? { ...n, hasta: n.desde } : { ...n, desde: n.hasta }) : n;
  });
  return { mes, setMes, libre, setLibre, ponerLibre, desde, hasta };
}

export default function Periodo({ mes, setMes, libre, setLibre, ponerLibre, desde, hasta }) {
  return (
    <>
      {libre ? (
        <View style={{ marginHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>Desde</Text>
          <Fecha valor={libre.desde} onCambiar={(v) => ponerLibre({ desde: v })} />
          <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>hasta</Text>
          <Fecha valor={libre.hasta} onCambiar={(v) => ponerLibre({ hasta: v })} />
        </View>
      ) : <PasoDeMes mes={mes} onCambiar={setMes} />}
      <Tocable onPress={() => setLibre((r) => (r ? null : { desde, hasta }))} hitSlop={8} style={{ alignSelf: 'center', minHeight: 36, justifyContent: 'center' }}>
        <Text style={{ color: MARCA.azulClaro, fontSize: 14, fontWeight: '600' }}>{libre ? 'Volver a mes por mes' : 'Elegir un rango de fechas'}</Text>
      </Tocable>
    </>
  );
}
