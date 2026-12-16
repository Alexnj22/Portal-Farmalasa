// Quiénes cuentan el inventario inicial, en la app (gemela de
// `inventarioInicial/Equipo.jsx` del portal). Sólo la abre quien dirige.
import { useEffect, useMemo, useState } from 'react';
import { FlatList, Modal, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { useStaffStore } from '@nucleo/store/staffStore';
import { filtrar } from '@nucleo/utils/busqueda';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { equipoDeInventarioInicial, ponerEquipoDeInventarioInicial } from '@nucleo/data/inventarioInicial';
import { personasParaContar } from '@nucleo/utils/inventarioInicial';
import { Presionable as Pressable } from '../Tocable';
import Avatar from '../Avatar';
import ConAurora from './piel/ConAurora';
import EncabezadoDeHoja from './piel/EncabezadoDeHoja';
import MarcaDeEleccion from './piel/MarcaDeEleccion';
import { colorSistema } from './piel/Formulario';
import { Aviso, Campo, Cargando } from './piel/Piezas';

export default function EquipoDeConteo({ inventarioId, onCerrar, onGuardado }) {
  const empleados = useStaffStore((s) => s.employees);
  const [inicial, setInicial] = useState(null);   // los que ya estaban: van primero y no saltan al marcar
  const [elegidos, setElegidos] = useState(null);
  const [texto, setTexto] = useState('');
  const [error, setError] = useState(null);
  const [guardando, setGuardando] = useState(false);

  useEffect(() => {
    let vivo = true;
    equipoDeInventarioInicial(inventarioId).then((r) => {
      if (!vivo) return;
      // Sin el equipo leído no se puede guardar: guardar lo reemplaza entero.
      if (r.error) { setError(r.error); return; }
      setInicial(new Set(r.ids)); setElegidos(new Set(r.ids));
    });
    return () => { vivo = false; };
  }, [inventarioId]);

  const lista = useMemo(() => {
    const base = personasParaContar(empleados, inicial);
    return texto.trim() ? filtrar(texto, base, (e) => [e.name]).resultados : base;
  }, [empleados, inicial, texto]);

  const alternar = (id) => {
    Haptics.selectionAsync().catch(() => {});
    setElegidos((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  };
  const guardar = async () => {
    setGuardando(true); setError(null);
    const r = await ponerEquipoDeInventarioInicial(inventarioId, [...elegidos]);
    setGuardando(false);
    if (r.error) { setError(r.error); return; }
    onGuardado(elegidos.size);
  };

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={!guardando} onRequestClose={onCerrar}>
      <ConAurora>
        <EncabezadoDeHoja titulo="Quiénes cuentan" subtitulo={elegidos ? `${elegidos.size} en el equipo` : undefined} onCerrar={onCerrar}
          ocupado={guardando} accion={{ etiqueta: 'Guardar', onPress: guardar, deshabilitada: !elegidos }} />
        <View style={{ paddingHorizontal: 20, paddingBottom: 8, gap: 8 }}>
          <Campo multiline={false} value={texto} onChangeText={setTexto} placeholder="Buscar persona" autoCorrect={false} clearButtonMode="while-editing" />
          {error ? <Aviso tono="freno" texto={error} /> : null}
        </View>
        {!elegidos ? (error ? null : <Cargando />) : (
          <FlatList data={lista} keyExtractor={(e) => String(e.id)} extraData={elegidos} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
            contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 60 }}
            ListEmptyComponent={<Text style={{ color: colorSistema.texto2, fontSize: 15, marginTop: 12 }}>Nadie coincide con la búsqueda.</Text>}
            renderItem={({ item: e, index }) => (
              <Pressable onPress={() => alternar(e.id)} accessibilityRole="checkbox" accessibilityState={{ checked: elegidos.has(e.id) }}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 6,
                  borderTopWidth: index ? 0.5 : 0, borderTopColor: colorSistema.separador, opacity: pressed ? 0.6 : 1 })}>
                <Avatar empleado={e} tamano={40} />
                <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 16 }} numberOfLines={1}>{shortEmployeeName(e.name)}</Text>
                <MarcaDeEleccion multiple elegida={elegidos.has(e.id)} />
              </Pressable>
            )} />
        )}
      </ConAurora>
    </Modal>
  );
}
