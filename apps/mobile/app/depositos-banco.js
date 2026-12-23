// Los depósitos al banco, NATIVO — `DepositosAlBanco` del circuito de bolsas:
// cada cierre del efectivo con su cuenta (contado, lo que entró de afuera, al
// banco, en mano, remanente), sus días y sus bolsas. Tocar uno abre su detalle,
// donde se anexa la boleta del banco y se corrige el cierre.
//
// La sección entera va detrás de `bolsas_ver_montos`, como en el portal: un
// depósito sin sus montos no contesta ninguna de las preguntas por las que
// existe (cuadrar contra el estado de cuenta, seguir el remanente).
import usePantallaDespierta from '../componentes/usePantallaDespierta';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { Presionable as Pressable } from '../componentes/Tocable';
import Refrescar from '../componentes/Refrescar';
import { router, Stack } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { fetchDepositos } from '@nucleo/data/bolsas';
import { formatMoney } from '@nucleo/utils/formatNumber';
import { fechaTexto, hoySV, sumarDias } from '@nucleo/utils/fecha';
import { rangoDeDiasDelDeposito, totalesDeDepositos } from '@nucleo/utils/depositoDeEfectivo';
import { BARRA_FIJA } from '../componentes/PilaDePestana';
import { useMasAlFinal } from '../componentes/ListaPaginada';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, BotonGrande, Cargando, PantallaSinDato } from '../componentes/formulario/Piezas';
import Segmentos from '../componentes/Segmentos';
import FijoArriba from '../componentes/FijoArriba';
import Vidrio from '../componentes/Vidrio';
import { MARCA } from '../componentes/inicio/marca';
import { recordarDeposito } from '../componentes/caja/depositoElegido';

const RANGOS = [{ id: '30', label: '30 días' }, { id: '90', label: '90 días' }, { id: 'todo', label: 'Todo' }];
// «Todo» crece con cada cierre: se pinta de a 30.
const POR_PAGINA = 30;
const corta = (f) => (f ? fechaTexto(f, { day: 'numeric', month: 'short' }) : '');

export default function DepositosBanco() {
  usePantallaDespierta('depositos-banco'); // se cuenta efectivo: la pantalla no se apaga
  const { hasPermission } = useAuth();
  const verMontos = hasPermission('bolsas_ver_montos');
  const [rango, setRango] = useState('30');
  const [lista, setLista] = useState(null);
  const [noCargo, setNoCargo] = useState(false);
  const [recargando, setRecargando] = useState(false);
  const [cuantos, setCuantos] = useState(POR_PAGINA);
  // La página siguiente se pinta sola al acercarse al final (el botón queda de respaldo).
  const alFinal = useMasAlFinal(() => setCuantos((n) => n + POR_PAGINA));
  const totales = useMemo(() => totalesDeDepositos(lista), [lista]);

  const cargar = useCallback(async () => {
    const desde = rango === 'todo' ? null : sumarDias(hoySV(), -Number(rango));
    const filas = await Promise.resolve(fetchDepositos({ desde, hasta: null })).catch(() => null);
    setNoCargo(filas === null);
    setLista(filas || []);
  }, [rango]);
  useEffect(() => { cargar(); }, [cargar]); // eslint-disable-line react-hooks/set-state-in-effect -- carga inicial de datos

  if (!verMontos) {
    return <PantallaSinDato titulo="Depósitos" texto="Los depósitos se ven con el permiso de ver los montos de las bolsas." />;
  }

  return (
    <>
      <Stack.Screen options={{ ...BARRA_FIJA, title: 'Depósitos' }} />
      {/* Fijo arriba al desplazar (2026-11-11). */}
      <FijoArriba>
        <Segmentos opciones={RANGOS} activa={rango} onCambiar={(v) => { setLista(null); setCuantos(POR_PAGINA); setRango(v); }} />
      </FijoArriba>
      <ScrollView {...alFinal} style={{ flex: 1 }} contentContainerStyle={{ paddingVertical: 12, gap: 12, paddingBottom: 48 }}
        contentInsetAdjustmentBehavior="automatic"
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await cargar(); setRecargando(false); }} />}>
        <View style={{ marginHorizontal: 16, gap: 10 }}>
          {lista == null ? <Cargando /> : !lista.length ? (
            noCargo ? <Aviso tono="freno" texto="No se pudieron cargar los depósitos. Revisa la conexión e intenta de nuevo." />
              : <Aviso texto="Sin depósitos en estas fechas." />
          ) : (<>
            <Text style={{ color: colorSistema.texto2, fontSize: 13, marginHorizontal: 4, fontVariant: ['tabular-nums'] }}>
              {`${lista.length} ${lista.length === 1 ? 'cierre' : 'cierres'} · al banco ${formatMoney(totales.banco)}${totales.efectivo >= 0.01 ? ` · en mano ${formatMoney(totales.efectivo)}` : ''}`}
            </Text>
            {totales.sinBoleta > 0 ? (
              <Aviso tono="freno" texto={`${totales.sinBoleta === 1 ? 'Un depósito al banco no tiene su boleta' : `${totales.sinBoleta} depósitos al banco no tienen su boleta`} (${formatMoney(totales.sinBoletaMonto)}). Se anexa abriendo el cierre.`} />
            ) : null}
            {lista.slice(0, cuantos).map((d) => {
            const anulado = !!d.anulado_at;
            return (
              <Pressable key={d.id} onPress={() => { Haptics.selectionAsync().catch(() => {}); recordarDeposito(d); router.push({ pathname: '/deposito/[id]', params: { id: String(d.id) } }); }}>
                {({ pressed }) => (
                  <Vidrio radio={20} interactivo>
                    <View style={{ padding: 14, gap: 6, opacity: anulado ? 0.55 : 1, transform: [{ scale: pressed ? 0.98 : 1 }] }}>
                      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 10 }}>
                        <Text style={{ flex: 1, color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{d.folio}</Text>
                        <Text style={{ color: colorSistema.texto, fontSize: 17, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{formatMoney(d.monto_deposito)}</Text>
                      </View>
                      <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
                        {[corta(d.fecha), `días ${rangoDeDiasDelDeposito(d, corta)}`, `${d.cuantas} ${Number(d.cuantas) === 1 ? 'bolsa' : 'bolsas'}`, d.banco || d.entregado_a].filter(Boolean).join(' · ')}
                      </Text>
                      <Text style={{ color: colorSistema.texto2, fontSize: 13, fontVariant: ['tabular-nums'] }}>
                        {`Contado ${formatMoney(d.total_contado)}${Number(d.monto_efectivo) > 0 ? ` · en mano ${formatMoney(d.monto_efectivo)}` : ''} · remanente ${formatMoney(d.remanente)}`}
                      </Text>
                      {anulado ? <Text style={{ color: MARCA.ambar, fontSize: 13, fontWeight: '600' }}>Corregido</Text>
                        : Number(d.monto_deposito) > 0 && !d.comprobante_url && d.destino !== 'ANTERIOR'
                          ? <Text style={{ color: MARCA.ambar, fontSize: 13, fontWeight: '600' }}>Falta la boleta del banco</Text> : null}
                    </View>
                  </Vidrio>
                )}
              </Pressable>
            );
          })}
            {lista.length > cuantos ? <BotonGrande borde texto={`Ver ${Math.min(POR_PAGINA, lista.length - cuantos)} más · quedan ${lista.length - cuantos}`} onPress={() => setCuantos((n) => n + POR_PAGINA)} /> : null}
          </>)}
          {lista?.length ? <BotonGrande texto="Finalizar el efectivo" borde onPress={() => router.push('/finalizar-efectivo')} /> : null}
        </View>
      </ScrollView>
    </>
  );
}
