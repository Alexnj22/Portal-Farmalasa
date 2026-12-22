// El dinero sin confirmar de la sucursal — `PendientesDeCaja` del portal. Es lo
// mismo que frena el corte y el cierre del día. Lo ve quien ve la caja; el botón
// «Resolver» sólo le sale a administración, y lo decide la base. No dibuja nada
// si no hay ninguno.
import { useCallback, useEffect, useRef } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { usePendientesDeCaja } from '@nucleo/hooks/usePendientesDeCaja';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaHora12 } from '@nucleo/utils/hora';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { dondeSeResuelve, seResuelveAqui } from '@nucleo/utils/pendientesDeCaja';
import { Presionable as Pressable } from '../Tocable';
import { colorSistema } from '../Formulario';
import { Aviso } from '../formulario/Piezas';
import { MARCA } from '../inicio/marca';
import { Chip } from '../inicio/Widget';
import Vidrio from '../Vidrio';

export default function PendientesDeCaja({ sala, recarga, llevar = false, onLlegado }) {
  const { filas, fallo, puede, recargar, lecturas } = usePendientesDeCaja(sala, recarga);
  // Al volver de resolver uno, la lista se relee.
  useFocusEffect(useCallback(() => { recargar(); }, [recargar]));

  // El corte o el cierre se frenaron por esto: con una lectura NUEVA, se avisa a
  // qué altura quedó la lista (`null` si no hay ninguna) y la pantalla baja.
  const caja = useRef(null);
  const desde = useRef(null);
  useEffect(() => {
    if (!llevar) { desde.current = null; return; }
    if (desde.current === null) { desde.current = lecturas; if (lecturas) recargar(); return; }
    if (lecturas <= desde.current) return;
    if (caja.current) caja.current.measureInWindow((_x, y) => onLlegado?.(y)); else onLlegado?.(null);
  }, [llevar, lecturas, recargar, onLlegado]);

  if (fallo && !filas.length) return <Aviso tono="cuidado" texto="No se pudo revisar si hay dinero sin confirmar." />;
  if (!filas.length) return null;

  return (
    <View ref={caja} collapsable={false}>
    <Vidrio radio={20}>
      <View style={{ padding: 14, gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Chip icono="AlertTriangle" color={MARCA.ambar} tamano={30} />
          <View style={{ flex: 1 }}>
            <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>
              {filas.length === 1 ? 'Un movimiento sin confirmar' : `${filas.length} movimientos sin confirmar`}
            </Text>
            <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
              {`No se sabe si ${filas.length === 1 ? 'pasó por la caja. Frena' : 'pasaron por la caja. Frenan'} el corte de su día.`}
            </Text>
          </View>
        </View>
        {filas.map((f) => {
          const nota = dondeSeResuelve(f, puede);
          return (
            <View key={`${f.clase}-${f.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 9, borderTopWidth: 0.5, borderTopColor: colorSistema.separador }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>{f.concepto}</Text>
                <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
                  {[fechaHora12(f.registrado_at), f.registrado_por?.nombre ? shortEmployeeName(f.registrado_por.nombre) : null].filter(Boolean).join(' · ')}
                </Text>
                {nota ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{nota}</Text> : null}
              </View>
              <View style={{ alignItems: 'flex-end', gap: 6 }}>
                {f.monto != null ? (
                  <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '800', fontVariant: ['tabular-nums'] }}>
                    {`${f.tipo === 'SALIDA' ? '−' : ''}${formatMoney(f.monto)}`}
                  </Text>
                ) : null}
                {puede && seResuelveAqui(f) ? (
                  <Pressable onPress={() => router.push({ pathname: '/resolver-pendiente', params: { fila: JSON.stringify(f) } })} accessibilityRole="button"
                    style={({ pressed }) => ({ minHeight: 44, paddingHorizontal: 14, borderRadius: 22, justifyContent: 'center', backgroundColor: MARCA.azul, opacity: pressed ? 0.75 : 1 })}>
                    <Text style={{ color: '#fff', fontSize: 14, fontWeight: '700' }}>Resolver</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          );
        })}
      </View>
    </Vidrio>
    </View>
  );
}
