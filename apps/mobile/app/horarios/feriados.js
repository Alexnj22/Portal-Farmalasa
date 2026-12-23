// Los feriados, NATIVO — la pestaña «Feriados» de Horarios del portal: por año
// (el anterior, éste y el siguiente), agrupados por mes; agregar (nacional o
// municipal con sus sucursales, recurrente), cambiar (tocándolo) y quitar con
// las MISMAS acciones del store (`addHoliday`, `updateHoliday`, `deleteHoliday`). Un asueto cambia lo que se PAGA ese día
// (CT Art. 190 y siguientes): por eso las tres lo anotan, y quitar uno es sólo
// de Talento Humano, con motivo y sus consecuencias a la vista (`QuitarFeriado`).
import { useEffect, useMemo, useState } from 'react';
import { KeyboardAvoidingView, Modal, ScrollView, Text, TextInput, View } from 'react-native';
import { Presionable as Pressable } from '../../componentes/Tocable';
import Interruptor from '../../componentes/Interruptor';
import { Stack } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { fechaTexto, hoySV } from '@nucleo/utils/fecha';
import { asuetosDelAnio, asuetoCompleto, cambiaElPago, esAsuetoLocal, sucursalesDelAsueto } from '@nucleo/utils/asuetos';
import { tokenMatch } from '@nucleo/utils/searchUtils';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import Segmentos from '../../componentes/Segmentos';
import FijoArriba from '../../componentes/FijoArriba';
import { MenuDeFiltros } from '../../componentes/Filtros';
import { BARRA_FIJA } from '../../componentes/PilaDePestana';
import { colorSistema } from '../../componentes/Formulario';
import QuitarFeriado from '../../componentes/formulario/QuitarFeriado';
import { puedeQuitarFeriados } from '@nucleo/data/system';
import { BotonGrande, Opciones, Seccion, Vacio } from '../../componentes/formulario/Piezas';
import { Pildora } from '../../componentes/avisos/Piezas';
import Fecha from '../../componentes/formulario/Fecha';
import Vidrio from '../../componentes/Vidrio';
import ConAurora from '../../componentes/ConAurora';
import EncabezadoDeHoja from '../../componentes/EncabezadoDeHoja';
import { Encabezado } from '../../componentes/personas/Piezas';
import { MARCA, FONDO_CONTROL } from '../../componentes/inicio/marca';
import { fallo, listo } from '../../componentes/Progreso';

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

export default function Feriados() {
  const { hasPermission } = useAuth();
  const puedeEditar = !!hasPermission?.('schedules', 'can_edit');
  const feriados = useStaffStore((s) => s.holidays);
  const addHoliday = useStaffStore((s) => s.addHoliday);
  const sucursales = useStaffStore((s) => s.branches);
  const updateHoliday = useStaffStore((s) => s.updateHoliday);
  const anioActual = Number(hoySV().slice(0, 4));
  const [anio, setAnio] = useState(String(anioActual));
  const [busca, setBusca] = useState('');
  const [form, setForm] = useState(null);
  const [guardando, setGuardando] = useState(false);
  // Quitar uno es sólo de Talento Humano: sin respuesta, no se ofrece.
  const [puedeQuitar, setPuedeQuitar] = useState(false);
  const [porQuitar, setPorQuitar] = useState(null);
  const [porCambiar, setPorCambiar] = useState(null);
  useEffect(() => {
    let vigente = true;
    puedeQuitarFeriados().then((si) => vigente && setPuedeQuitar(si)).catch(() => {});
    return () => { vigente = false; };
  }, []);

  const porMes = useMemo(() => {
    const delAnio = asuetosDelAnio(feriados, anio).filter((h) => !busca.trim() || tokenMatch(busca, `${h.name} ${sucursalesDelAsueto(h, sucursales)}`));
    return MESES.map((mes, i) => ({ mes, items: delAnio.filter((h) => Number(h.fecha.slice(5, 7)) === i + 1) })).filter((m) => m.items.length);
  }, [feriados, sucursales, anio, busca]);

  const quitar = (h) => {
    if (!puedeQuitar) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
    setPorQuitar(h);
  };

  const cambiar = (h) => puedeEditar && setForm({ id: h.id, name: h.name, fecha: h.holiday_date.slice(0, 10), tipo: esAsuetoLocal(h) ? 'LOCAL' : 'NATIONAL',
    muni: h.municipality || '', sucursales: (h.branch_ids || []).map(Number), recurrente: !!h.is_recurring });

  const guardar = async () => {
    if (!form) return;
    const datos = { holiday_date: form.fecha, name: form.name, type: form.tipo, municipality: form.muni, branch_ids: form.sucursales, is_recurring: form.recurrente };
    if (!asuetoCompleto(datos)) return;
    // Cambiar algo más que el nombre pasa por el mismo aviso que quitarlo.
    const antes = form.id && (feriados || []).find((h) => h.id === form.id);
    if (antes && cambiaElPago(antes, datos)) {
      if (puedeQuitar) setPorCambiar({ feriado: antes, cambio: datos });
      else fallo('No se cambió', 'Sólo Talento Humano puede cambiar algo más que el nombre.');
      return;
    }
    setGuardando(true);
    try {
      if (form.id) await updateHoliday(form.id, datos); else await addHoliday(datos);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      listo(form.id ? 'Feriado cambiado' : 'Feriado agregado', form.name.trim());
      if (!form.id) setAnio(form.fecha.slice(0, 4));
      setForm(null);
    } catch (e) { fallo('No se guardó el feriado', mensajeAmigable(e, 'Intenta de nuevo.')); }
    finally { setGuardando(false); }
  };

  return (
    <>
      <Stack.Screen options={{
        ...BARRA_FIJA, title: 'Feriados',
        headerSearchBarOptions: { placeholder: 'Buscar feriado', hideWhenScrolling: false, onChangeText: (e) => setBusca(e.nativeEvent.text), onCancelButtonPress: () => setBusca('') },
      }} />
      <MenuDeFiltros grupos={[]} extra={puedeEditar ? { icono: 'plus', etiqueta: 'Agregar feriado', onPress: () => setForm({ name: '', fecha: hoySV(), tipo: 'NATIONAL', muni: '', sucursales: [], recurrente: false }) } : null} />
      <FijoArriba>
        <Segmentos activa={anio} onCambiar={setAnio} opciones={[anioActual - 1, anioActual, anioActual + 1].map((a) => ({ id: String(a), label: String(a) }))} />
      </FijoArriba>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 12, gap: 10, paddingBottom: 48 }} contentInsetAdjustmentBehavior="automatic">
        {porMes.map(({ mes, items }) => (
          <View key={mes} style={{ gap: 8 }}>
            <Encabezado>{mes}</Encabezado>
            {items.map((h) => (
              <Pressable key={h.id} onPress={() => cambiar(h)} onLongPress={puedeQuitar ? () => quitar(h) : undefined} delayLongPress={350} style={{ marginHorizontal: 16 }}>
                <Vidrio radio={16}>
                  <View style={{ padding: 12, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <View style={{ width: 46, alignItems: 'center' }}>
                      <Text style={{ color: MARCA.ambar, fontSize: 22, fontWeight: '800' }}>{Number(h.fecha.slice(8, 10))}</Text>
                      <Text style={{ color: colorSistema.texto2, fontSize: 11 }}>{fechaTexto(h.fecha, { weekday: 'short' })}</Text>
                    </View>
                    <View style={{ flex: 1, gap: 4 }}>
                      <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{h.name}</Text>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        <Pildora texto={esAsuetoLocal(h) ? `Municipal${h.municipality ? ` · ${h.municipality}` : ''}` : 'Nacional'} color={esAsuetoLocal(h) ? MARCA.violetaClaro : MARCA.azulClaro} />
                        {esAsuetoLocal(h) ? <Pildora texto={sucursalesDelAsueto(h, sucursales) || 'Sin sucursales'} color={MARCA.azulClaro} /> : null}
                        {h.is_recurring ? <Pildora texto="Cada año" color={MARCA.verde} /> : null}
                      </View>
                    </View>
                  </View>
                </Vidrio>
              </Pressable>
            ))}
          </View>
        ))}
        {!porMes.length ? <Vacio>{`Sin feriados en ${anio}`}</Vacio> : null}
        {(puedeEditar || puedeQuitar) && porMes.length ? <Text style={{ color: colorSistema.texto2, fontSize: 12, textAlign: 'center' }}>{[puedeEditar && 'Toca un feriado para cambiarlo.', puedeQuitar && 'Mantenlo presionado para quitarlo.'].filter(Boolean).join(' ')}</Text> : null}
      </ScrollView>

      {porQuitar ? <QuitarFeriado key={porQuitar.id} feriado={porQuitar} onCerrar={() => setPorQuitar(null)} /> : null}

      <Modal visible={!!form} animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal onRequestClose={() => setForm(null)}>
        {form ? (
          <ConAurora>
            {/* Adentro de esta hoja: iOS no abre dos hojas hermanas a la vez. */}
            {porCambiar ? <QuitarFeriado feriado={porCambiar.feriado} cambio={porCambiar.cambio} onCerrar={() => setPorCambiar(null)} onListo={() => setForm(null)} /> : null}
            <EncabezadoDeHoja titulo={form.id ? 'Cambiar feriado' : 'Nuevo feriado'} onCerrar={() => setForm(null)} />
            <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
              <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
                <Seccion titulo="Nombre">
                  <TextInput value={form.name} onChangeText={(v) => setForm((x) => ({ ...x, name: v }))} placeholder="Ej: Día del Trabajo" placeholderTextColor={colorSistema.texto2}
                    style={{ minHeight: 44, borderRadius: 12, paddingHorizontal: 12, fontSize: 16, color: colorSistema.texto, backgroundColor: FONDO_CONTROL }} />
                </Seccion>
                <Seccion titulo="Fecha">
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>Día</Text>
                    <Fecha valor={form.fecha} onCambiar={(v) => setForm((x) => ({ ...x, fecha: v }))} />
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 16 }}>Se repite cada año</Text>
                    <Interruptor value={form.recurrente} onValueChange={(v) => setForm((x) => ({ ...x, recurrente: v }))} />
                  </View>
                </Seccion>
                <Seccion titulo="Tipo">
                  <Opciones opciones={[{ id: 'NATIONAL', label: 'Nacional' }, { id: 'LOCAL', label: 'Municipal', detalle: 'Sólo en las sucursales que elijas' }]}
                    valor={form.tipo} onCambiar={(v) => setForm((x) => ({ ...x, tipo: v }))} />
                  {form.tipo === 'LOCAL' ? (
                    <TextInput value={form.muni} onChangeText={(v) => setForm((x) => ({ ...x, muni: v }))} placeholder="Municipio" placeholderTextColor={colorSistema.texto2}
                      style={{ minHeight: 44, borderRadius: 12, paddingHorizontal: 12, fontSize: 16, color: colorSistema.texto, backgroundColor: FONDO_CONTROL }} />
                  ) : null}
                </Seccion>
                {form.tipo === 'LOCAL' ? (
                  <Seccion titulo="Sucursales donde es asueto">
                    <Opciones opciones={(sucursales || []).map((b) => ({ id: Number(b.id), label: b.name }))} valor={form.sucursales}
                      onCambiar={(v) => setForm((x) => ({ ...x, sucursales: x.sucursales.includes(v) ? x.sucursales.filter((s) => s !== v) : [...x.sucursales, v] }))} />
                  </Seccion>
                ) : null}
                <BotonGrande texto={guardando ? 'Guardando…' : 'Guardar feriado'} color={MARCA.ambar} onPress={guardar} deshabilitado={guardando || !asuetoCompleto({ holiday_date: form.fecha, name: form.name, type: form.tipo, municipality: form.muni, branch_ids: form.sucursales })} />
              </ScrollView>
            </KeyboardAvoidingView>
          </ConAurora>
        ) : null}
      </Modal>
    </>
  );
}
