// Hacer el corte, NATIVO — `DialogoCorte` de «Mi caja» en el portal, en sus
// tres momentos:
//
//   1. Si quedó un corte a medias (ni confirmado ni descartado), NO se pide un
//      número: los cortes del día se suman y el siguiente tampoco se podría
//      confirmar. Se manda a resolver aquél (regla del usuario, 6-sep). El
//      servidor lo vuelve a frenar.
//   2. Se cuenta SÓLO el cajón. Lo ya embolsado hoy lo pone el portal
//      (`declaradoDelCorte`): el sistema de la caja cuenta el día entero.
//      Mostrar lo embolsado no rompe el conteo a ciegas: es lo que la sala
//      misma guardó; lo que no se ve es cuánto DEBERÍA haber.
//   3. El resultado: la diferencia del TRAMO (`conTramoDelCorte`) y, si dice
//      otra cosa, la del día. «Firmar el corte» abre su detalle nativo
//      (confirmar con entrega, o descartar), que es donde sale el papel.
//
// El corte existe en la caja apenas se aprieta: salir sin firmar lo deja
// PENDIENTE, y mientras siga así no se puede hacer otro ni cerrar el día. Se
// dice en pantalla, como el aviso del portal.
//
// Preventas (portal, 2026-10-28): una preventa guardada y sin finalizar puede
// ser dinero que ya está en la caja y todavía no es venta, así que el corte no
// sale mientras haya alguna. Se leen al entrar (`preventasDeLaCaja`, una vez,
// no un sondeo) y se nombra cada una ANTES de contar, con el botón apagado. Si
// no se pudieron leer no se frena aquí: el freno de verdad es el del servidor.
import usePantallaDespierta from '../componentes/usePantallaDespierta';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { estadoDeCaja, hacerCorte, preventasDeLaCaja } from '@nucleo/data/bolsas';
import { fetchCortes } from '@nucleo/data/cortes';
import { acumuladoAntesDe, conLaCuentaBuena, conTramoDelCorte } from '@nucleo/utils/cortesDiagnostico';
import { avisoCambioDeBolsas, avisoSinLeerParaElCorte, AVISO_PREVENTAS_SIN_LEER, declaradoDelCorte } from '@nucleo/utils/corteDeCaja';
import useParaElCorte from '@nucleo/hooks/useParaElCorte';
import { construirComprobanteDeCorte } from '@nucleo/utils/corteTicket';
import { conSigno, formatMoney } from '@nucleo/utils/formatNumber';
import { hora12 } from '@nucleo/utils/hora';
import { hoySV } from '@nucleo/utils/fecha';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { BARRA_NATIVA } from '../componentes/PilaDePestana';
import { colorSistema } from '../componentes/Formulario';
import { Aviso, BotonGrande, Campo, Dato, Seccion, Cargando, PantallaSinDato, Vacio } from '../componentes/formulario/Piezas';
import { MARCA } from '../componentes/inicio/marca';
import { cerrarProgreso, fallo, listo, trabajando } from '../componentes/Progreso';
import { imprimirEnLaSala } from '../componentes/imprimir';

export default function HacerCorte() {
  usePantallaDespierta('hacer-corte'); // se cuenta efectivo: la pantalla no se apaga
  const { sala } = useLocalSearchParams();
  const { user, hasPermission } = useAuth();
  const puedeOperar = hasPermission('caja_vales', 'can_edit');
  const puedeVerCortes = hasPermission('cortes_caja', 'can_view');
  const sucursales = useStaffStore((s) => s.branches);
  const nombreSala = (sucursales || []).find((b) => String(b.id) === String(sala))?.name ?? '';
  const [estado, setEstado] = useState(undefined);
  const [efectivo, setEfectivo] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [preventas, setPreventas] = useState([]);
  const [preventasSinLeer, setPreventasSinLeer] = useState(false);

  const cargar = useCallback(async () => {
    const e = await estadoDeCaja(sala);
    setEstado(e?.error ? { error: mensajeAmigable(e.error) } : e);
  }, [sala]);
  useEffect(() => { cargar(); }, [cargar]); // eslint-disable-line react-hooks/set-state-in-effect -- carga inicial de datos

  // Igual que `usePreventasDeLaCaja` del portal: se leen mientras no hay resultado.
  const hayResultado = !!resultado;
  const paraCortar = useParaElCorte({
    sala, dia: estado && !estado.error ? estado.dia || hoySV() : null, conCortes: puedeVerCortes, activo: !hayResultado,
  });
  const { bolsasDeHoy, yaEmbolsado, vales } = paraCortar;
  useEffect(() => {
    if (hayResultado || !sala || !puedeOperar) return undefined;
    let vivo = true;
    preventasDeLaCaja(sala).then((r) => {
      if (!vivo) return;
      if (r?.error) console.error('preventas de la caja:', r.error?.message || r.error);
      setPreventas(r?.preventas || []); setPreventasSinLeer(!!r?.error);
    }).catch(() => { if (vivo) setPreventasSinLeer(true); });
    return () => { vivo = false; };
  }, [sala, hayResultado, puedeOperar]);

  const declarado = declaradoDelCorte(efectivo, yaEmbolsado);
  const valido = efectivo !== '' && Number(efectivo.replace(',', '.')) >= 0;
  const sinResolver = (estado?.cortes || []).filter((c) => c.tipo === 'C' && c.estado === 'PENDIENTE');

  // Dos preguntas abiertas a la vez, o dos toques en «Hacer el corte»: vale uno.
  // Con un corte ya hecho, la segunda pregunta tampoco hace otro.
  const cortando = useRef(false);
  useEffect(() => { if (!hayResultado) cortando.current = false; }, [hayResultado]);
  // Si se sale mientras revisa, el corte no se hace: la cápsula no se queda.
  const revisando = useRef(false);
  useEffect(() => () => { if (revisando.current) cerrarProgreso(); }, []);
  const cortar = () => {
    const contado = Number(efectivo.replace(',', '.')) || 0;
    const total = declaradoDelCorte(contado, yaEmbolsado);
    Alert.alert('¿Hacer el corte?',
      `${formatMoney(contado)} en la caja${yaEmbolsado > 0 ? ` + ${formatMoney(yaEmbolsado)} ya embolsado = ${formatMoney(total)} declarado` : ''}.\n\nDespués hay que confirmar o descartar el corte.`, [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Hacer el corte', onPress: async () => {
          if (cortando.current) return;
          cortando.current = true;
          setOcupado(true);
          trabajando('Revisando…');
          revisando.current = true;
          const r = await paraCortar.comprobar();
          revisando.current = false;
          if (!r.datos) {
            cortando.current = false;
            setOcupado(false);
            fallo('No se hizo el corte', r.cambio ? avisoCambioDeBolsas(r.cambio) : r.sinLeer ? 'No se pudo volver a leer lo de hoy. Vuelve a intentar.' : 'Se cerró la pantalla antes de terminar.');
            return;
          }
          trabajando('Haciendo el corte…');
          const bruto = await hacerCorte({ sala, efectivo: total }).catch((e) => ({ error: e }));
          setOcupado(false);
          if (bruto?.error) {
            cortando.current = false;
            fallo('No se pudo hacer el corte', mensajeAmigable(bruto.error));
            // Lo frena dinero sin confirmar: la lista está en Efectivo.
            if (bruto.error.ingresosSinCaja) router.dismissTo({ pathname: '/efectivo', params: { sala, pendientes: '1' } });
            return;
          }
          const base = r.datos.cortes.length ? r.datos.cortes : (estado?.cortes || []);
          setResultado(conTramoDelCorte(conLaCuentaBuena(bruto), acumuladoAntesDe(base)));
          listo('Corte hecho', 'Falta confirmarlo o descartarlo.');
        } },
      ]);
  };

  const imprimir = async () => {
    const papel = await imprimirEnLaSala(construirComprobanteDeCorte({
      resultado, sala: nombreSala, hechoPor: user?.name || '', hechoAt: new Date().toISOString(),
    }), sala, 'Corte de caja');
    if (papel.ok) listo('Comprobante enviado', papel.detalle); else fallo('No se pudo imprimir', papel.detalle);
  };

  // La fila del corte la escribe el sync medio minuto después: se busca por el
  // número que devolvió la caja y, si todavía no está, se dice.
  const firmar = async () => {
    trabajando('Buscando el corte…');
    const dia = estado?.dia || hoySV();
    for (let i = 0; i < 4; i += 1) {
      const delDia = await fetchCortes({ desde: dia, hasta: dia }).catch(() => []);
      const mio = (delDia || []).find((c) => String(c.erp_corte_id) === String(resultado?.id_corte));
      if (mio) {
        listo('Corte listo para firmar');
        router.replace({ pathname: '/corte/[id]', params: { id: String(mio.id), fecha: mio.fecha || dia } });
        return;
      }
      await new Promise((r) => setTimeout(r, 4000));
    }
    fallo('Todavía no aparece el corte', 'Ya se registró. Aparece en unos minutos. Confírmalo desde Efectivo › Cortes.');
  };

  if (!puedeOperar) {
    return <PantallaSinDato titulo={'Hacer corte'} texto="Hacer el corte es de quien opera la caja." />;
  }

  let cuerpo;
  if (estado === undefined) cuerpo = <Cargando />;
  else if (estado?.error) cuerpo = <Aviso tono="freno" texto={`No se pudo leer la caja: ${estado.error}`} />;
  else if (resultado) {
    // Sin lo que ya tiene causa (2026-11-27), como en el portal.
    const acumulada = Number(resultado.acumuladoSinCausa ?? resultado.diferencia ?? 0);
    const dif = resultado.tramo != null ? Number(resultado.tramo) : acumulada;
    const cuadro = Math.abs(dif) < 0.005;
    const conAcumulada = resultado.tramo != null && Math.abs(acumulada - dif) >= 0.005;
    cuerpo = (
      <>
        <Seccion titulo={cuadro ? 'El corte cuadró' : 'El corte tiene diferencia'}>
          <Text style={{ color: colorSistema.texto2, fontSize: 15 }}>{`Contaste ${formatMoney(resultado.contado)}`}</Text>
          <Text style={{ color: cuadro ? MARCA.verde : dif > 0 ? MARCA.ambar : MARCA.rojo, fontSize: 34, fontWeight: '800', fontVariant: ['tabular-nums'] }}>{conSigno(dif)}</Text>
          {conAcumulada ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>
            {`En el día: ${conSigno(acumulada)}${resultado.previo?.hora ? ` · el corte de las ${hora12(resultado.previo.hora)} ya había dado ${conSigno(resultado.previo.valor)}` : ''}`}
          </Text> : null}
          {resultado.nota ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`${resultado.nota.titulo}. ${resultado.nota.detalle}`}</Text> : null}
          {resultado.aviso ? <Text style={{ color: MARCA.rojo, fontSize: 13, fontWeight: '700' }}>{resultado.aviso}</Text> : null}
        </Seccion>
        {resultado.ok ? (
          <>
            <Aviso texto="¿Este conteo es el bueno? Confírmalo para que cuente como el corte del día. Si fue una prueba o contaste mal, descártalo y hazlo de nuevo. Hasta resolverlo, no puedes hacer otro corte ni cerrar el día." />
            <BotonGrande texto="Firmar el corte" color={MARCA.verde} onPress={firmar} />
            <BotonGrande texto="Imprimir el comprobante" borde onPress={imprimir} />
          </>
        ) : <BotonGrande texto="Entendido" onPress={() => router.back()} />}
      </>
    );
  } else if (sinResolver.length) {
    cuerpo = (
      <>
        <Aviso tono="cuidado" texto="Antes de hacer otro corte, hay que resolver el que quedó pendiente. Los cortes del día se suman. Si uno queda sin confirmar ni descartar, el siguiente tampoco se puede confirmar." />
        {sinResolver.map((c) => (
          <Seccion key={c.id} titulo={`Corte de las ${hora12(c.hora)}`}>
            {c.total_declarado != null ? <Dato primero rotulo="Declarado" valor={formatMoney(c.total_declarado)} /> : null}
            {puedeVerCortes
              ? <BotonGrande texto="Confirmar o descartar" onPress={() => router.push({ pathname: '/corte/[id]', params: { id: String(c.id), fecha: c.fecha || estado?.dia || hoySV() } })} />
              : <Aviso texto="Alguien con acceso a Cortes tiene que confirmarlo o descartarlo." />}
          </Seccion>
        ))}
      </>
    );
  } else if (!estado?.abierta || estado?.turno_corriendo === false) {
    cuerpo = <Vacio titulo={estado?.abierta ? 'El turno está parado' : 'La caja está cerrada'} detalle={estado?.abierta ? 'Inícialo antes de cortar.' : undefined} icono="Info" />;
  } else {
    cuerpo = (
      <>
        <Text style={{ color: colorSistema.texto2, fontSize: 15, marginHorizontal: 4 }}>Cuenta solo el efectivo que hay en la caja ahora. Lo de las bolsas de hoy lo suma el portal.</Text>
        {paraCortar.falta.length ? (
          <>
            <Aviso tono="freno" texto={avisoSinLeerParaElCorte(paraCortar.falta)} />
            <BotonGrande texto={paraCortar.releyendo ? 'Leyendo…' : 'Volver a intentar'} borde deshabilitado={paraCortar.releyendo} onPress={paraCortar.releer} />
          </>
        ) : null}
        {paraCortar.cambio ? <Aviso tono="freno" texto={avisoCambioDeBolsas(paraCortar.cambio)} /> : null}
        {preventasSinLeer ? <Aviso tono="cuidado" texto={AVISO_PREVENTAS_SIN_LEER} /> : null}
        {preventas.length ? (
          <>
            <Aviso tono="freno" texto={`${preventas.length === 1 ? 'Hay una preventa guardada sin finalizar' : `Hay ${preventas.length} preventas guardadas sin finalizar`}. Puede ser dinero que ya está en la caja y todavía no es venta. Finalízala o elimínala en la caja antes de hacer el corte.`} />
            <Seccion titulo={preventas.length === 1 ? 'Preventa sin finalizar' : 'Preventas sin finalizar'}>
              {preventas.map((p, i) => (
                <Dato key={`${p.referencia}|${p.cliente}`} primero={i === 0} rotulo={`#${p.referencia} · ${p.cliente}`} valor={formatMoney(Number(p.total) || 0)} />
              ))}
            </Seccion>
          </>
        ) : null}
        {vales > 0 ? <Aviso texto={`Antes del corte se anota un vale de caja con ${vales} salida${vales === 1 ? '' : 's'} del día.`} /> : null}
        <Seccion titulo="Efectivo en la caja">
          <Campo multiline={false} value={efectivo} editable={!ocupado} onChangeText={(v) => setEfectivo(v.replace(/[^\d.,]/g, ''))}
            keyboardType="decimal-pad" placeholder="$0.00" autoFocus style={{ fontSize: 28, fontWeight: '700', textAlign: 'center', minHeight: 60 }} />
          {yaEmbolsado > 0 ? (
            <>
              <Dato rotulo={bolsasDeHoy.length === 1 ? 'Ya en la bolsa de hoy' : `Ya en las ${bolsasDeHoy.length} bolsas de hoy`} valor={formatMoney(yaEmbolsado)} />
              <Dato rotulo="Se declara" valor={formatMoney(declarado)} fuerte />
            </>
          ) : null}
        </Seccion>
        <BotonGrande texto={paraCortar.comprobando ? 'Revisando…' : ocupado ? 'Haciendo el corte…' : 'Hacer el corte'} color={MARCA.azul} deshabilitado={ocupado || !valido || !paraCortar.listo || preventas.length > 0} onPress={cortar} />
      </>
    );
  }

  return (
    <>
      <Stack.Screen options={{ ...BARRA_NATIVA, title: 'Hacer corte' }} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? undefined : 'height'}>
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, gap: 16, paddingBottom: 48 }}
          contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
          {nombreSala ? <Text style={{ color: colorSistema.texto, fontSize: 20, fontWeight: '700', marginHorizontal: 4 }}>{nombreSala}</Text> : null}
          {cuerpo}
        </ScrollView>
      </KeyboardAvoidingView>
    </>
  );
}
