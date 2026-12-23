// Una lista de días que esperan la misma decisión, uno o varios a la vez —
// gemelo de `components/asistencia/DiasPorDecidir` del portal. Se toca la
// tarjeta para elegirla y los botones de abajo valen para todas las elegidas.
// Lo propio no se decide: la base lo rechaza y aquí no se ofrece.
import { useState } from 'react';
import { Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { Presionable as Pressable } from '../Tocable';
import { colorSistema } from '../Formulario';
import { MARCA } from '../inicio/marca';
import Avatar from '../Avatar';
import Vidrio from '../Vidrio';
import { Encabezado } from './Piezas';

export default function DiasPorDecidir({ titulo, texto, dias, detalle, acciones, onDecidir, puedeEditar, usuarioId, empleados }) {
  const [elegidos, setElegidos] = useState(() => new Set());
  const [ocupado, setOcupado] = useState(false);
  if (!dias.length) return null;

  const propio = (d) => String(d.employee_id) === String(usuarioId);
  const elegibles = dias.filter((d) => !propio(d));
  const marcados = elegibles.filter((d) => elegidos.has(d.id));
  const todos = marcados.length === elegibles.length;
  const alternar = (id) => {
    Haptics.selectionAsync().catch(() => {});
    setElegidos((prev) => { const s = new Set(prev); if (!s.delete(id)) s.add(id); return s; });
  };
  const decidir = async (accion) => {
    setOcupado(true);
    const bien = await onDecidir(marcados, accion);
    setOcupado(false);
    if (bien) setElegidos(new Set());
  };
  const boton = (clave, rotulo, onPress, apagado) => (
    <Pressable key={clave} disabled={apagado} onPress={onPress} accessibilityRole="button"
      style={({ pressed }) => ({ minHeight: 44, paddingHorizontal: 18, borderRadius: 22, justifyContent: 'center', backgroundColor: `${MARCA.ambar}2E`, opacity: apagado ? 0.5 : pressed ? 0.7 : 1 })}>
      <Text style={{ color: MARCA.ambar, fontSize: 14, fontWeight: '700' }}>{rotulo}</Text>
    </Pressable>
  );

  return (
    <View style={{ gap: 8 }}>
      <Encabezado>{`${titulo} · ${dias.length}`}</Encabezado>
      <Text style={{ marginHorizontal: 20, color: colorSistema.texto2, fontSize: 13 }}>{texto}</Text>
      {dias.map((d) => {
        const emp = (empleados || []).find((x) => String(x.id) === String(d.employee_id));
        const puede = puedeEditar && !propio(d);
        const elegido = elegidos.has(d.id);
        return (
          <Pressable key={d.id} disabled={!puede || ocupado} onPress={() => alternar(d.id)} style={{ marginHorizontal: 16 }}
            accessibilityRole={puede ? 'checkbox' : undefined} accessibilityState={puede ? { checked: elegido } : undefined}>
            <Vidrio radio={20} tinte={elegido ? `${MARCA.ambar}2E` : undefined}>
              <View style={{ padding: 12, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                {emp ? <Avatar empleado={emp} tamano={36} /> : null}
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>{emp ? shortEmployeeName(emp) : 'Empleado'}</Text>
                  <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{detalle(d)}</Text>
                  {puedeEditar && propio(d) ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Es tuyo. Lo decide otra persona.</Text> : null}
                </View>
                {puede ? <Text style={{ color: elegido ? MARCA.ambar : colorSistema.texto2, fontSize: 20 }}>{elegido ? '✓' : '○'}</Text> : null}
              </View>
            </Vidrio>
          </Pressable>
        );
      })}
      {puedeEditar && elegibles.length ? (
        <View style={{ marginHorizontal: 16, flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {elegibles.length > 1 ? boton('todos', todos ? 'Quitar todos' : 'Elegir todos', () => setElegidos(todos ? new Set() : new Set(elegibles.map((d) => d.id))), ocupado) : null}
          {marcados.length ? acciones.map((a) => boton(a.id, `${a.label} (${marcados.length})`, () => decidir(a), ocupado)) : null}
        </View>
      ) : null}
    </View>
  );
}
