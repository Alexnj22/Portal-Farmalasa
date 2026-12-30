// A quién se le dio un carné nuevo y todavía no lo ha usado — la tarjeta de
// `CarnesSinEstrenar.jsx` del portal. Tocar a alguien abre su ficha.
import { useCallback, useMemo, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { fetchCarnesSinEstrenar } from '@nucleo/data/carnes';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { fechaTexto } from '@nucleo/utils/fecha';
import { Presionable as Pressable } from '../Tocable';
import { colorSistema } from '../Formulario';
import { MARCA } from '../inicio/marca';
import Avatar from '../Avatar';
import Vidrio from '../Vidrio';
import IconoFijo from '../IconoFijo';
import { ICONO_ABRIR, iconoDe } from '../../tema/iconos';

export default function CarnesSinEstrenar({ personas }) {
  const [lista, setLista] = useState([]);
  const [sinLeer, setSinLeer] = useState(false);
  const [abierto, setAbierto] = useState(false);
  useFocusEffect(useCallback(() => {
    let vivo = true;
    fetchCarnesSinEstrenar()
      .then((l) => { if (vivo) { setLista(l); setSinLeer(false); } })
      .catch(() => { if (vivo) setSinLeer(true); });
    return () => { vivo = false; };
  }, []));
  const filas = useMemo(() => {
    const de = new Map((personas || []).map((e) => [String(e.id), e]));
    return lista.map((c) => ({ ...c, emp: de.get(String(c.employee_id)) })).filter((c) => c.emp);
  }, [lista, personas]);
  if (sinLeer) return <Text style={{ color: colorSistema.texto2, fontSize: 13, marginHorizontal: 20 }}>No se pudo leer quién tiene un carné nuevo sin estrenar.</Text>;
  if (!filas.length) return null;
  return (
    <View style={{ marginHorizontal: 12 }}>
      <Vidrio radio={14}>
        <View style={{ padding: 12, gap: 8 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <IconoFijo name={iconoDe('IdCard')} size={16} color={MARCA.azulClaro} />
            <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15, fontWeight: '800' }}>
              {filas.length === 1 ? '1 carné nuevo sin estrenar' : `${filas.length} carnés nuevos sin estrenar`}
            </Text>
          </View>
          <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>El anterior sirve hasta que usen el nuevo.</Text>
          {(abierto ? filas : filas.slice(0, 3)).map(({ emp, desde }) => (
            <Pressable key={emp.id} accessibilityRole="button" onPress={() => router.push(`/empleado/${emp.id}`)}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, opacity: pressed ? 0.6 : 1 })}>
              <Avatar empleado={emp} tamano={32} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>{shortEmployeeName(emp)}</Text>
                <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`Desde el ${fechaTexto(desde, { day: 'numeric', month: 'short' })}`}</Text>
              </View>
              <IconoFijo name={ICONO_ABRIR} size={13} color={colorSistema.texto2} />
            </Pressable>
          ))}
          {filas.length > 3 ? (
            <Pressable accessibilityRole="button" onPress={() => setAbierto((v) => !v)} style={({ pressed }) => ({ minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
              <Text style={{ color: MARCA.azulClaro, fontSize: 14, fontWeight: '700' }}>{abierto ? 'Ver menos' : `Ver los ${filas.length}`}</Text>
            </Pressable>
          ) : null}
        </View>
      </Vidrio>
    </View>
  );
}
