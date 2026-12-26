// Lo que contaron dos personas sin decir si era otro estante (pasa al contar sin
// internet). Quien dirige lo confirma o quita uno antes de cerrar.
import { useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { anularEnInventarioInicial } from '@nucleo/data/inventarioInicial';
import { anularCaptura } from '@nucleo/data/conteoPorZonas';
import { confirmarRepetido } from '@nucleo/data/conteoEnVivo';
import { useStaffStore } from '@nucleo/store/staffStore';
import { fechaHora12 } from '@nucleo/utils/hora';
import { formatQty } from '@nucleo/utils/formatNumber';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import Avatar from '../Avatar';
import { fallo, listo } from '../Progreso';
import { Presionable as Pressable } from '../Tocable';
import { colorSistema } from '../inventarioInicial/piel/Formulario';
import { BotonGrande, Seccion } from '../inventarioInicial/piel/Piezas';
import { MARCA } from '../inventarioInicial/piel/marca';

/** `tipo`: 'i' inventario inicial, 'n' los demás. `repetidos`: `[{ clave, producto, presentacion, lote, partes, dudosas }]`. */
export default function Repetidos({ tipo, id, repetidos, puede = true, onCambio }) {
  const personas = useStaffStore((s) => s.employees) ?? [];
  const [ocupado, setOcupado] = useState(null);
  const hacer = async (clave, fn, bien) => {
    setOcupado(clave);
    const r = await fn();
    setOcupado(null);
    if (r.error) { fallo('No se pudo guardar', r.error); return; }
    listo(bien);
    onCambio?.();
  };
  const quitar = (g, p, de) => Alert.alert('¿Quitarlo?', `${formatQty(p.cantidad)} de ${g.producto}, contado por ${de}.`, [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Quitar', style: 'destructive', onPress: () => hacer(g.clave, () => (tipo === 'i' ? anularEnInventarioInicial(p.id) : anularCaptura(p.id)), 'Quitado') },
  ]);
  if (!repetidos.length) return null;
  return (
    <Seccion titulo={`Contado por varias personas · ${repetidos.length}`} pie={puede ? 'Si son estantes distintos, confírmalo. Si es el mismo, quita los repetidos.' : 'Lo revisa quien dirige el conteo.'}>
      {repetidos.map((g, i) => (
        <View key={g.clave} style={{ gap: 8, paddingVertical: 10, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
          <View>
            <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>{g.producto}</Text>
            <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{[g.presentacion?.toLowerCase(), g.lote ? `lote ${g.lote}` : null].filter(Boolean).join(' · ')}</Text>
          </View>
          {g.partes.map((p) => {
            const e = personas.find((x) => x.id === p.quien);
            const de = e ? shortEmployeeName(e) : p.nombre ? shortEmployeeName(p.nombre) : 'Otra persona';
            return (
              <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}>
                <Avatar empleado={e ?? { id: p.quien, name: p.nombre ?? '', photo: p.photo_url }} tamano={28} pendientes={false} />
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colorSistema.texto, fontSize: 15 }}>{de}</Text>
                  <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{[p.zona, fechaHora12(p.cuando)].filter(Boolean).join(' · ')}</Text>
                </View>
                <Text style={{ color: colorSistema.texto, fontSize: 18, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{formatQty(p.cantidad)}</Text>
                {puede ? (
                  <Pressable onPress={() => quitar(g, p, de)} disabled={ocupado === g.clave} accessibilityRole="button" accessibilityLabel={`Quitar lo de ${de}`} style={{ minHeight: 44, minWidth: 60, alignItems: 'flex-end', justifyContent: 'center' }}>
                    <Text style={{ color: MARCA.rojo, fontSize: 15, fontWeight: '600' }}>Quitar</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
          {puede ? <BotonGrande borde texto={ocupado === g.clave ? 'Guardando…' : 'Son estantes distintos'} deshabilitado={!!ocupado} onPress={() => hacer(g.clave, () => confirmarRepetido(tipo, id, g.dudosas), 'Confirmado')} /> : null}
        </View>
      ))}
    </Seccion>
  );
}
