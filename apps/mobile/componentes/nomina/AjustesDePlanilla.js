// Los días que cambiaron después de pagada su quincena — gemelo de
// `components/nomina/AjustesDePlanilla` del portal: mismos textos y acciones
// del núcleo (`utils/planilla`). La base decide y anota.
import { useCallback, useEffect, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { decidirAjustes, fetchAjustesPendientes } from '@nucleo/data/payroll';
import { accionesDeAjuste, lecturaDeAjuste } from '@nucleo/utils/planilla';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { Presionable as Pressable } from '../Tocable';
import { colorSistema } from '../Formulario';
import Avatar from '../Avatar';
import Vidrio from '../Vidrio';
import { MARCA } from '../inicio/marca';
import { fallo, listo, trabajando } from '../Progreso';

export default function AjustesDePlanilla({ empleados, puedeEditar, usuarioId, version }) {
  const [ajustes, setAjustes] = useState([]);
  const [error, setError] = useState(false);

  const cargar = useCallback(async () => {
    const { data, error: e } = await fetchAjustesPendientes();
    setError(!!e);
    if (!e) setAjustes(data || []);
  }, []);
  useEffect(() => { cargar(); }, [cargar, version]);

  const decidir = async (a, accion, nota = null) => {
    if (accion.nota && !nota) { fallo('Falta el motivo', 'Escribe el motivo.'); return; }
    trabajando('Guardando…');
    const { error: e } = await decidirAjustes([a.id], accion.que, nota);
    if (e) { fallo('No se guardó', mensajeAmigable(e)); return; }
    listo('Listo', 'Genera la planilla otra vez para que entre.');
    cargar();
  };
  const tocar = (a, accion) => {
    if (!accion.nota) { decidir(a, accion); return; }
    Alert.prompt(accion.label, 'El motivo queda guardado con tu nombre.', [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Guardar', onPress: (t) => decidir(a, accion, t?.trim()) },
    ]);
  };

  if (error) {
    return (
      <Pressable onPress={cargar} style={{ marginHorizontal: 20, minHeight: 44, justifyContent: 'center' }}>
        <Text style={{ color: MARCA.rojo, fontSize: 14 }}>No se pudieron leer los ajustes de quincenas anteriores. Toca para reintentar.</Text>
      </Pressable>
    );
  }
  if (!ajustes.length) return null;

  return (
    <View style={{ gap: 8 }}>
      <Text style={{ marginHorizontal: 20, color: colorSistema.texto2, fontSize: 13, fontWeight: '700' }}>{`Ajustes de quincenas anteriores · ${ajustes.length}`}</Text>
      {ajustes.map((a) => {
        const emp = (empleados || []).find((e) => String(e.id) === String(a.employee_id));
        const de = { activo: (emp?.status || 'ACTIVO').toUpperCase() === 'ACTIVO', propio: String(a.employee_id) === String(usuarioId) };
        const l = lecturaDeAjuste(a, de);
        return (
          <View key={a.id} style={{ marginHorizontal: 16 }}>
            <Vidrio radio={20}>
              <View style={{ padding: 12, gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  {emp ? <Avatar empleado={emp} tamano={36} /> : null}
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>{emp ? shortEmployeeName(emp) : 'Empleado'}</Text>
                    <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`${l.fecha} · ${a.motivo}`}</Text>
                    {l.banco ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`${l.banco} h al banco`}</Text> : null}
                    <Text style={{ color: l.espera ? MARCA.ambar : colorSistema.texto2, fontSize: 13 }}>{l.estado}</Text>
                  </View>
                  {l.monto ? <Text style={{ color: l.monto < 0 ? MARCA.rojo : MARCA.verde, fontSize: 15, fontWeight: '700' }}>{formatMoney(l.monto)}</Text> : null}
                </View>
                {puedeEditar ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {accionesDeAjuste(a, de).map((x) => (
                      <Pressable key={x.que} onPress={() => tocar(a, x)} accessibilityRole="button"
                        style={({ pressed }) => ({ minHeight: 44, paddingHorizontal: 18, borderRadius: 22, justifyContent: 'center', backgroundColor: `${MARCA.ambar}2E`, opacity: pressed ? 0.7 : 1 })}>
                        <Text style={{ color: MARCA.ambar, fontSize: 14, fontWeight: '700' }}>{x.label}</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
              </View>
            </Vidrio>
          </View>
        );
      })}
    </View>
  );
}
