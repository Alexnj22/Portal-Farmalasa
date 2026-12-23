// Los POS de tarjeta por sucursal, en Mantenimiento (portal:
// `components/mantenimiento/PosDeTarjeta`): verlos, agregar uno y quitarlo.
import { useCallback, useEffect, useState } from 'react';
import { Alert, Text, View } from 'react-native';
import { agregarPosDeTarjeta, fetchPosDeTarjeta, quitarPosDeTarjeta } from '@nucleo/data/posDeTarjeta';
import { BANCOS_DE_POS, motivoDePos, rotuloDePos } from '@nucleo/utils/posDeTarjeta';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { colorSistema } from '../Formulario';
import { BotonGrande, Campo, Opciones, Seccion } from '../formulario/Piezas';
import { MARCA } from '../inicio/marca';
import { fallo, listo, trabajando } from '../Progreso';
import { Presionable } from '../Tocable';

const BANCOS = BANCOS_DE_POS.map((b) => ({ id: b.value, label: b.label }));

export default function PosDeTarjeta({ sucursales, puedeEditar, alCambiar }) {
  const [pos, setPos] = useState([]);
  const [nuevo, setNuevo] = useState(null); // { branch_id, terminal, entidad }
  const [ocupado, setOcupado] = useState(false);

  const recargar = useCallback(() => fetchPosDeTarjeta().then(({ pos: p, error }) => {
    if (error) fallo('POS de tarjeta', mensajeAmigable(error)); else setPos(p);
  }), []);
  useEffect(() => { recargar(); }, [recargar]);

  const guardar = async (accion, texto) => {
    setOcupado(true); trabajando('Guardando…');
    const { error } = await accion();
    if (error) fallo('POS de tarjeta', mensajeAmigable(error));
    else { listo('POS de tarjeta', texto); setNuevo(null); await recargar(); alCambiar?.(); }
    setOcupado(false);
  };
  const quitar = (p, sucursal) => Alert.alert('¿Quitar este POS?', `${sucursal} ya no podrá cobrar con ${rotuloDePos(p)}.`, [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Quitar', style: 'destructive', onPress: () => guardar(() => quitarPosDeTarjeta(p.id), 'POS quitado.') },
  ]);
  const accion = (texto, color, onPress, etiqueta) => (
    <Presionable onPress={onPress} disabled={ocupado} accessibilityRole="button" accessibilityLabel={etiqueta}
      style={{ minHeight: 44, justifyContent: 'center', paddingLeft: 12 }}>
      <Text style={{ color, fontSize: 14, fontWeight: '600' }}>{texto}</Text>
    </Presionable>
  );

  return (
    <Seccion titulo="POS de tarjeta">
      {sucursales.map((s, i) => {
        const suyos = pos.filter((p) => Number(p.branch_id) === Number(s.branch_id));
        const abierto = nuevo?.branch_id === s.branch_id;
        const motivo = abierto ? motivoDePos(nuevo.terminal, nuevo.entidad) : null;
        return (
          <View key={s.branch_id} style={{ paddingTop: i ? 6 : 0, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>{s.sucursal}</Text>
              {puedeEditar && !abierto ? accion('Agregar', colorSistema.acento, () => setNuevo({ branch_id: s.branch_id, terminal: '', entidad: '' }), `Agregar un POS en ${s.sucursal}`) : null}
            </View>
            {suyos.map((p) => (
              <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 14, fontVariant: ['tabular-nums'] }}>{rotuloDePos(p)}</Text>
                {puedeEditar ? accion('Quitar', MARCA.rojo, () => quitar(p, s.sucursal), `Quitar el POS ${rotuloDePos(p)}`) : null}
              </View>
            ))}
            {!suyos.length && !abierto ? <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>Sin POS registrado</Text> : null}
            {abierto ? (
              <View style={{ gap: 10, paddingVertical: 8 }}>
                <Campo multiline={false} keyboardType="number-pad" maxLength={8} placeholder="Los 8 dígitos que dice el voucher"
                  accessibilityLabel="Número del POS" value={nuevo.terminal}
                  onChangeText={(t) => setNuevo({ ...nuevo, terminal: t.replace(/\D/g, '').slice(0, 8) })} />
                <Opciones opciones={BANCOS} valor={nuevo.entidad} onCambiar={(v) => setNuevo({ ...nuevo, entidad: v })} />
                <BotonGrande texto="Guardar POS" deshabilitado={ocupado || Boolean(motivo)}
                  onPress={() => guardar(() => agregarPosDeTarjeta(s.branch_id, nuevo.terminal, nuevo.entidad), 'POS agregado.')} />
                <BotonGrande texto="Cancelar" borde deshabilitado={ocupado} onPress={() => setNuevo(null)} />
              </View>
            ) : null}
          </View>
        );
      })}
    </Seccion>
  );
}
