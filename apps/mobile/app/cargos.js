// Cargos, NATIVO — `RolesView`: el organigrama como lista, de la cima hacia
// abajo y sangrado por nivel, con cuántas personas ocupa cada cargo, si es por
// sucursal o global y si es externo; tocar un cargo muestra a quién reporta y
// quiénes lo ocupan. La otra vista es el organigrama DIBUJADO (sólo lectura).
//
// Con el permiso `roles` (Gestionar): «+» crea un cargo y «Editar» en la ficha
// abre el mismo formulario (nombre, ámbito, superior y matricial, límite) con
// «Eliminar», que se frena si el cargo tiene gente o cargos que dependen de él.
//
// La jerarquía, la disposición del dibujo y las reglas de guardar/eliminar
// salen del núcleo (`jerarquiaDeCargos`), las mismas del portal.
//
// «Exportar PNG», como el portal: la imagen del organigrama dibujado (el PNG
// del propio SVG) a la hoja de compartir del sistema.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Appearance, ScrollView, Share, Text, View } from 'react-native';
import { Presionable as Pressable } from '../componentes/Tocable';
import { File, Paths } from 'expo-file-system';
import { Stack } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { esCargoExterno, nombreDelSuperior, ocupantesDelCargo, ordenarPorJerarquia, profundidadDeCargo } from '@nucleo/utils/jerarquiaDeCargos';
import { tokenMatch } from '@nucleo/utils/searchUtils';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { BARRA_FIJA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { MenuDeFiltros } from '../componentes/Filtros';
import Segmentos from '../componentes/Segmentos';
import FijoArriba from '../componentes/FijoArriba';
import { Pildora } from '../componentes/avisos/Piezas';
import Avatar from '../componentes/Avatar';
import Vidrio from '../componentes/Vidrio';
import { MARCA } from '../componentes/inicio/marca';
import EditorDeCargo from '../componentes/sistema/EditorDeCargo';
import Organigrama from '../componentes/sistema/Organigrama';
import { fallo } from '../componentes/Progreso';

import { mensajeAmigable } from '@nucleo/utils/errorMessages';
export default function Cargos() {
  const { hasPermission } = useAuth();
  const puedeEditar = hasPermission('roles', 'can_edit');
  const roles = useStaffStore((s) => s.roles);
  const empleados = useStaffStore((s) => s.employees);
  const [texto, setTexto] = useState('');
  const [vista, setVista] = useState('lista');
  const [abierto, setAbierto] = useState(null);
  const [editor, setEditor] = useState({ abierto: false, cargo: null });
  const activos = useMemo(() => (empleados || []).filter((e) => (e.status || '').toUpperCase() !== 'INACTIVO'), [empleados]);
  const lista = useMemo(() => ordenarPorJerarquia(roles || [], (roles || []).filter((r) => !texto.trim() || tokenMatch(texto.trim(), r.name))), [roles, texto]);
  const cuantos = useMemo(() => Object.fromEntries((roles || []).map((r) => [r.id, ocupantesDelCargo(activos, r.id).length])), [roles, activos]);
  const elegido = (roles || []).find((r) => r.id === abierto);
  const svg = useRef(null);
  const [exportando, setExportando] = useState(false);

  // Con el fondo ya pintado (un cuadro después de pedirlo), se saca el PNG.
  useEffect(() => {
    if (!exportando) return undefined;
    const t = setTimeout(() => {
      if (!svg.current?.toDataURL) { setExportando(false); fallo('No se pudo exportar', 'El organigrama todavía no está dibujado.'); return; }
      svg.current.toDataURL(async (b64) => {
        try {
          const f = new File(Paths.cache, `organigrama-${Date.now()}.png`);
          if (f.exists) f.delete();
          f.create();
          f.write(b64, { encoding: 'base64' });
          await Share.share({ url: f.uri, title: 'Organigrama' });
        } catch (e) {
          fallo('No se pudo exportar', mensajeAmigable(e, 'Hubo un problema al generar la imagen.'));
        } finally { setExportando(false); }
      });
    }, 80);
    return () => clearTimeout(t);
  }, [exportando]);

  const abrirEditor = (cargo) => { Haptics.selectionAsync().catch(() => {}); setEditor({ abierto: true, cargo }); };

  const ficha = (r, sangria) => {
    const gente = ocupantesDelCargo(activos, r.id);
    const abiertoEste = abierto === r.id;
    return (
      <Pressable key={r.id} onPress={() => { Haptics.selectionAsync().catch(() => {}); setAbierto(abiertoEste ? null : r.id); }}
        style={{ marginLeft: 16 + sangria, marginRight: 16 }}>
        <Vidrio radio={16} interactivo>
          <View style={{ padding: 12, gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>{r.name}</Text>
              <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`${gente.length}${r.max_limit && r.max_limit < 99 ? ` / ${r.max_limit}` : ''}`}</Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
              <Pildora texto={r.scope === 'GLOBAL' ? 'Global' : 'Por sucursal'} color={r.scope === 'GLOBAL' ? MARCA.violeta : MARCA.azulClaro} />
              {esCargoExterno(r.name) ? <Pildora texto="Externo" color={MARCA.ambar} /> : null}
            </View>
            {abiertoEste ? (
              <View style={{ gap: 6, marginTop: 4 }}>
                <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
                  {`Reporta a ${nombreDelSuperior(roles, r.parent_role_id)}${r.secondary_parent_role_id ? ` y a ${nombreDelSuperior(roles, r.secondary_parent_role_id)}` : ''}`}
                </Text>
                {gente.length ? gente.map((e) => (
                  <View key={e.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Avatar empleado={e} tamano={28} />
                    <Text style={{ color: colorSistema.texto, fontSize: 14 }}>{shortEmployeeName(e)}</Text>
                  </View>
                )) : <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>Nadie ocupa este cargo.</Text>}
                {puedeEditar ? (
                  <Pressable onPress={() => abrirEditor(r)} hitSlop={6}
                    style={({ pressed }) => ({ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', opacity: pressed ? 0.6 : 1 })}>
                    <Text style={{ color: MARCA.azulClaro, fontSize: 15, fontWeight: '600' }}>Editar el cargo</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        </Vidrio>
      </Pressable>
    );
  };

  return (
    <>
      <Stack.Screen options={{
        ...BARRA_FIJA, title: 'Cargos',
        headerSearchBarOptions: vista === 'lista' ? {
          placeholder: 'Nombre del cargo', hideWhenScrolling: false,
          onChangeText: (e) => setTexto(e.nativeEvent.text), onCancelButtonPress: () => setTexto(''),
        } : undefined,
      }} />
      <MenuDeFiltros grupos={[]} extra={puedeEditar ? { icono: 'plus', etiqueta: 'Nuevo cargo', onPress: () => abrirEditor(null) } : null} />
      {/* Fijo arriba al desplazar (2026-11-11). */}
      <FijoArriba>
        <Segmentos activa={vista} onCambiar={setVista} opciones={[{ id: 'lista', label: 'Lista' }, { id: 'organigrama', label: 'Organigrama' }]} />
      </FijoArriba>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 12, gap: 8, paddingBottom: 48 }} contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="on-drag">
        {vista === 'lista' ? (
          <>
            <Text style={{ color: colorSistema.texto2, fontSize: 13, marginHorizontal: 20 }}>{`${(roles || []).length} cargos · de la cima hacia abajo`}</Text>
            {lista.map((r) => ficha(r, Math.min(profundidadDeCargo(roles, r.id), 5) * 12))}
          </>
        ) : (
          <>
            <Text style={{ color: colorSistema.texto2, fontSize: 13, marginHorizontal: 20 }}>
              Línea continua: superior directo · punteada: matricial. Toca un cargo para ver sus datos.
            </Text>
            <Pressable disabled={exportando} onPress={() => { Haptics.selectionAsync().catch(() => {}); setExportando(true); }} accessibilityRole="button"
              style={({ pressed }) => ({ alignSelf: 'flex-start', marginHorizontal: 16, minHeight: 44, paddingHorizontal: 16, borderRadius: 22, justifyContent: 'center', backgroundColor: `${MARCA.azulClaro}2E`, opacity: exportando ? 0.5 : pressed ? 0.7 : 1 })}>
              <Text style={{ color: MARCA.azulClaro, fontSize: 14, fontWeight: '700' }}>{exportando ? 'Procesando…' : 'Exportar PNG'}</Text>
            </Pressable>
            <Organigrama roles={roles || []} ocupantes={cuantos} elegido={exportando ? null : abierto} svgRef={svg}
              fondo={exportando ? (Appearance.getColorScheme() === 'dark' ? '#131218' : '#F5F4F9') : null}
              onTocar={(id) => { Haptics.selectionAsync().catch(() => {}); setAbierto(id); }} />
            {elegido ? ficha(elegido, 0) : null}
          </>
        )}
      </ScrollView>
      <EditorDeCargo abierto={editor.abierto} cargo={editor.cargo} onCerrar={() => setEditor({ abierto: false, cargo: null })} />
    </>
  );
}
