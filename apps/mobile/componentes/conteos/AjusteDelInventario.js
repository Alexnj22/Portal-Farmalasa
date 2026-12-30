// El ajuste en la caja de un conteo ya aprobado, en la app (2026-12-23).
// Gemelo de `AjusteEnCaja` del portal: mismo store y mismas reglas
// (`utils/ajusteEnCaja`). Aprobar no cambia la caja; aquí se autoriza con los
// totales a la vista, se sigue el avance y se reintenta, se cierra o se
// revierte. Se refresca solo mientras quede algo en cola.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, Text, View } from 'react-native';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { rotuloDeAjuste } from '@nucleo/utils/conteoDeInventario';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { hora12 } from '@nucleo/utils/hora';
import { fechaNumerica, hoySV } from '@nucleo/utils/fecha';
import {
  MOTIVO_MINIMO, TIPO_DE_HISTORIA, accionesDe, avanceEnCaja, comparacionDelInicial, primeroSinPersona, cuantoTarda, dineroDe, esperaElCierre, estadoDeLinea, estadoEnCaja, grupoDe, loteYaVencido,
  loQueSeCierra, planDeReversion, primeroDelInicial, productos, textoDeDinero, textoDeDistinto, totalesDe, unidades, valorDelLote,
} from '@nucleo/utils/ajusteEnCaja';
import Avatar from '../Avatar';
import { colorSistema } from '../Formulario';
import { Aviso, BotonGrande, Cargando, Dato, Ficha, Seccion } from '../formulario/Piezas';
import { MARCA } from '../inicio/marca';
import { fallo, listo, trabajando, cerrarProgreso } from '../Progreso';

const TANDA = 8;
const nombreDe = (m) => `${m.producto ?? `Producto ${m.erp_product_id ?? m.producto_id}`}${m.is_vencidos || m.vencidos ? ' · vencidos' : ''}`;
const lineasDe = (m, conEstado) => (m.lineas ?? []).filter((l) => Number(l.unidades))
  .map((l) => `${Number(l.unidades) > 0 ? 'Entra' : 'Sale'} ${rotuloDeAjuste(l)}${conEstado ? ` · ${estadoDeLinea(l)}` : ''}${loteYaVencido(m, l, hoySV()) ? ' · Vencido' : ''}${l.valor === undefined ? '' : ` · ${l.valor === null ? 'sin valor' : valorDelLote(l.valor)}`}`);
const cortar = (lista, n = 5) => [...lista.slice(0, n), ...(lista.length > n ? [`…y ${lista.length - n} más`] : [])].join('\n');
const deQue = (t) => `Entran ${unidades(t.entran)} y salen ${unidades(t.salen)}.`;

export default function AjusteDelInventario({ conteoId }) {
  const { hasPermission } = useAuth();
  const puede = hasPermission('conteo_inventario', 'can_approve');
  const fetchConteoCaja = useStaffStore((s) => s.fetchConteoCaja);
  const fetchResumen = useStaffStore((s) => s.fetchConteoCajaResumen);
  const autorizar = useStaffStore((s) => s.autorizarConteoCaja);
  const autorizarPrimero = useStaffStore((s) => s.autorizarPrimeroDelInicial);
  const confirmarPrimero = useStaffStore((s) => s.confirmarPrimeroDelInicial);
  const comparar = useStaffStore((s) => s.compararInicialConCaja);
  const seguir = useStaffStore((s) => s.seguirInicialConCaja);
  const descartar = useStaffStore((s) => s.descartarConteoCaja);
  const reintentar = useStaffStore((s) => s.reintentarConteoCaja);
  const revertir = useStaffStore((s) => s.revertirConteoCaja);
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(null);
  const [visibles, setVisibles] = useState(TANDA);
  const [distintosVisibles, setDistintosVisibles] = useState(TANDA);
  const [ocupado, setOcupado] = useState(false);
  const vigente = useRef(0);

  const cargar = useCallback(async () => {
    const turno = ++vigente.current;
    try {
      const [caja, resumen] = await Promise.all([fetchConteoCaja(conteoId), fetchResumen(conteoId)]);
      if (turno !== vigente.current) return null;
      const nuevo = { movs: caja?.movimientos ?? [], resumen };
      setDatos(nuevo); setError(null);
      return nuevo;
    } catch (e) { if (turno === vigente.current) setError(mensajeAmigable(e)); return null; }
  }, [conteoId, fetchConteoCaja, fetchResumen]);
  useEffect(() => { cargar(); }, [cargar]);

  const movs = datos?.movs ?? [];
  const resumen = datos?.resumen;
  const a = avanceEnCaja(movs);
  const espera = esperaElCierre(resumen, movs.find((m) => m.estado === 'PENDIENTE'));
  const pausa = espera && !movs.some((m) => m.estado === 'APLICANDO') ? 60000 : 15000;
  // Comparando el primero no queda nada en cola, pero el resto está por seguir.
  const enCola = a.cola || primeroDelInicial(resumen?.inicial, movs)?.mirando;
  useEffect(() => {
    if (!enCola) return undefined;
    // Sólo con la app a la vista (2026-12-21).
    const t = setInterval(() => { if (AppState.currentState === 'active') cargar(); }, pausa);
    return () => clearInterval(t);
  }, [enCola, pausa, cargar]);

  if (!datos) {
    return error ? (
      <View style={{ gap: 10 }}>
        <Aviso tono="freno" texto={`No se pudo leer el ajuste en la caja. ${error}`} />
        <BotonGrande texto="Leer de nuevo" borde color={MARCA.azulClaro} onPress={cargar} />
      </View>
    ) : <Cargando />;
  }

  const t = resumen.por_autorizar;
  const dinero = dineroDe(movs.filter((m) => m.estado === 'POR_AUTORIZAR'));
  const medidos = resumen.medidos_despues ?? [];
  // Un inventario inicial: el resto no se autoriza hasta confirmar el primero.
  const inicial = resumen.inicial;
  const primero = primeroDelInicial(inicial, movs);
  const comparado = comparacionDelInicial(inicial);
  const conAcciones = movs.map((m) => ({ m, acc: accionesDe(m, movs, medidos) }));
  const fallidos = conAcciones.filter(({ m, acc }) => m.estado === 'ERROR' && acc.reintentar).map(({ m }) => m);
  const conFallo = movs.filter((m) => m.estado === 'ERROR' || m.estado === 'INCIERTO');
  const cuando = (n, m) => (esperaElCierre(resumen, m) ? 'La sucursal está abierta. Empieza cuando cierre.' : `Empieza en cerca de un minuto y tarda ${cuantoTarda(n, resumen.por_minuto)}.`);

  const hacer = async (haciendo, accion, titulo, detalle = 'Queda en el historial del ajuste.') => {
    setOcupado(true);
    trabajando(haciendo);
    try {
      const r = await accion();
      listo(titulo, r?.empieza_ya === false ? 'Empieza cuando cierre la sucursal.' : detalle);
      await cargar();
    } catch (e) {
      const nuevo = await cargar();
      fallo('No se hizo', mensajeAmigable(e));
      // Los números cambiaron: se pregunta otra vez, con los nuevos.
      if (e?.codigo === 'TOTAL_CAMBIO' && nuevo?.resumen?.por_autorizar?.productos) preguntarAutorizar(nuevo.resumen, true);
    } finally { setOcupado(false); }
  };

  /** Cuándo aplicar: con la sucursal abierta y pocos productos se puede elegir. */
  const botonesDeCuando = (r, n, texto, hacerlo) => (r.abierta_ahora && n <= r.maximo_abierta
    ? [{ text: 'Cancelar', style: 'cancel' }, { text: `${texto} al cerrar`, onPress: (v) => hacerlo(false, v) }, { text: `${texto} ahora`, onPress: (v) => hacerlo(true, v) }]
    : [{ text: 'Cancelar', style: 'cancel' }, { text: `${texto} ${productos(n)}`, onPress: (v) => hacerlo(false, v) }]);

  // Se confirma con los MISMOS números que se ven: con otros, la base no lo acepta.
  function preguntarAutorizar(r = resumen, cambio = false) {
    const tot = r.por_autorizar;
    Alert.alert('Autorizar el ajuste en la caja',
      `${cambio ? 'Los totales cambiaron. Estos son los nuevos.\n\n' : ''}Paso 2 de 2. Esto sí cambia la existencia.\n\n${productos(tot.productos)}\n${deQue(tot)}${dinero && !cambio ? `\n${textoDeDinero(dinero)}` : ''}\n\n${r.abierta_ahora
        ? 'La sucursal está abierta. Empieza cuando cierre.' : `Empieza en cerca de un minuto y tarda ${cuantoTarda(tot.productos, r.por_minuto)}.`}`,
      botonesDeCuando(r, tot.productos, 'Autorizar', (ahora) => hacer('Autorizando…', () => autorizar(conteoId, tot, ahora), 'Ajuste autorizado')));
  }

  const preguntarPrimero = () => Alert.alert('Cargar el primer producto',
    `${nombreDe(primero.mov)}\n${lineasDe(primero.mov).join('\n')}\n\nEsto sí cambia la existencia. Empieza en cerca de un minuto. Después míralo en la caja y confírmalo aquí.`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Cargar este producto', onPress: () => hacer('Autorizando…', () => autorizarPrimero(conteoId, primero.mov.id), 'Primer producto autorizado') },
    ]);
  const preguntarConfirmar = () => Alert.alert('¿Lo viste en la caja y está bien?',
    `${nombreDe(primero.mov)}\n${lineasDe(primero.mov).join('\n')}${primero.detalles?.length ? `\n\nAl comparar no quedó igual:\n${primero.detalles.join('\n')}` : ''}\n\nLa existencia, el lote y el vencimiento son éstos. Si algo no es igual, no confirmes: revierte ese producto y avisa a Soporte.\n\nQueda guardado quién lo confirmó.`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Lo vi y está bien', onPress: () => hacer('Confirmando…', () => confirmarPrimero(conteoId, primero.mov.id), 'Primer producto confirmado', 'Ya puedes autorizar el resto.') },
    ]);

  const preguntarReintentar = (m) => {
    const porRevisar = m.estado === 'INCIERTO';
    Alert.alert(porRevisar ? '¿Ya revisaste los movimientos?' : 'Reintentar el producto',
      `${nombreDe(m)}\n${lineasDe(m, true).join('\n')}\n\n${porRevisar
        ? 'Puede haberse aplicado una parte. Si reintentas sin revisar, puede entrar o salir dos veces.'
        : `Falta aplicar: ${deQue(totalesDe([m], { soloFalta: true }))} Lo que ya se aplicó no se repite.`}\n\n${cuando(1, m)}`, [
        { text: 'Cancelar', style: 'cancel' },
        { text: porRevisar ? 'Ya revisé y lo que falta no se aplicó' : 'Reintentar', onPress: () => hacer('Reintentando…', () => reintentar(m.id, porRevisar), 'Se reintenta') },
      ]);
  };

  // De a uno: la base pide una autorización por producto y el que no se pueda no frena al resto.
  const preguntarReintentarTodos = () => Alert.alert('Reintentar los que fallaron',
    `${productos(fallidos.length)}. ${deQue(totalesDe(fallidos, { soloFalta: true }))} Lo que ya se aplicó no se repite. Los que hay que revisar van uno por uno.\n\n${cuando(fallidos.length)}`, [
      { text: 'Cancelar', style: 'cancel' },
      {
        text: `Reintentar ${productos(fallidos.length)}`, onPress: async () => {
          setOcupado(true); trabajando('Reintentando…');
          let bien = 0; let ultimo = null;
          for (const m of fallidos) { try { await reintentar(m.id); bien += 1; } catch (e) { ultimo = e; } }
          await cargar(); setOcupado(false);
          if (ultimo) fallo(`${bien} de ${fallidos.length} se reintentan`, mensajeAmigable(ultimo)); else listo('Reintentando', productos(bien));
        },
      },
    ]);

  /** El motivo lleva 5 letras o más. Corto, se dice y no se manda. */
  const conMotivo = (seguir) => (texto) => {
    const motivo = String(texto ?? '').trim();
    if (motivo.length < MOTIVO_MINIMO) { fallo('Falta el motivo', `Escribe ${MOTIVO_MINIMO} letras o más.`); return; }
    seguir(motivo);
  };

  // En dos pasos: con el teclado abierto, el detalle quedaba tapado.
  const verYEscribir = (titulo, detalle, corto, botones) => Alert.alert(titulo, detalle, [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Escribir el motivo', onPress: () => Alert.prompt(titulo, `${corto}\n\nEscribe el motivo.`, botones, 'plain-text', '', 'default') },
  ]);

  const preguntarCerrar = (ids, titulo) => {
    const lista = loQueSeCierra(movs, ids);
    const inciertos = lista.filter((m) => m.estado === 'INCIERTO').length;
    verYEscribir(titulo, `${cortar(lista.map(nombreDe))}\n\nLo que falta no se aplica en la caja. Lo ya aplicado se queda.${inciertos
      ? `\n\n${inciertos === 1 ? 'De uno no se sabe' : `De ${inciertos} no se sabe`} si se aplicó una parte. Corrígelo a mano: después no se podrá revertir desde aquí.` : ''}`, `${productos(lista.length)} sin aplicar.`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: `Cerrar ${productos(lista.length)}`, style: 'destructive', onPress: conMotivo((motivo) => hacer('Cerrando…', () => descartar(conteoId, motivo, ids), 'Cerrado sin aplicar')) },
    ]);
  };

  // Primero se lee qué se puede y qué no; leer no cambia nada.
  const preguntarRevertir = async (producto = null) => {
    trabajando('Leyendo lo que se puede revertir…');
    let r;
    try { r = planDeReversion((await revertir(conteoId, { productos: producto ? [producto] : null }))?.lista ?? []); cerrarProgreso(); }
    catch (e) { fallo('No se pudo leer', mensajeAmigable(e)); return; }
    const noPuede = r.noPuede.length ? `\n\nNo se ${r.noPuede.length === 1 ? 'puede' : 'pueden'} revertir (${r.noPuede.length}):\n${cortar(r.noPuede.map((p) => `• ${nombreDe(p)}: ${p.porque}`), 4)}` : '';
    if (!r.marcados.length) { Alert.alert('No hay nada que se pueda revertir', noPuede.trim() || undefined); return; }
    verYEscribir(producto ? 'Revertir el producto' : 'Revertir el ajuste',
      `Se hace el movimiento contrario en la caja. Una sola vez por producto.\n\n${productos(r.marcados.length)}. ${deQue(r.totales)}\n${cortar(r.marcados.map(nombreDe))}${noPuede}\n\n${cuando(r.marcados.length)} Los precios que fijó este conteo quedan por confirmar.`,
      `${productos(r.marcados.length)}. ${deQue(r.totales)}`,
      botonesDeCuando(resumen, r.marcados.length, 'Revertir', (ahora, texto) => conMotivo((motivo) =>
        hacer('Revirtiendo…', () => revertir(conteoId, { motivo, productos: r.ids, aunqueAbierta: ahora }), 'Reversión autorizada'))(texto)));
  };

  const estado = a.fase === 'nada' ? 'No hay diferencias. La existencia ya estaba como se contó.'
    : a.cola ? (espera ? 'La sucursal está abierta. Lo que falta sigue cuando cierre.' : `Termina en ${cuantoTarda(a.cola, resumen.por_minuto)}. Sigue solo aunque cierres esta pantalla.`)
      : a.problema ? `${productos(a.problema)} ${a.problema === 1 ? 'necesita que lo revises' : 'necesitan que los revises'}.`
        : a.fase === 'listo' ? 'El ajuste terminó.' : null;
  const sinTerminar = loQueSeCierra(movs);

  return (
    <View style={{ gap: 12 }}>
      <Seccion titulo="Ajuste en la caja" pie={a.falta && !puede ? 'Lo autoriza quien aprueba los conteos.' : undefined}>
        <Dato primero rotulo="Paso 1" valor="Conteo aprobado. No cambia la caja" />
        <Dato rotulo="Paso 2" valor={a.falta ? 'Falta autorizar' : a.fase === 'nada' ? 'Nada que autorizar' : 'Autorizado'} fuerte={!!a.falta} />
        {a.falta ? (
          <>
            <Dato rotulo="Por autorizar" valor={productos(t.productos)} fuerte />
            <Dato rotulo="Entran" valor={unidades(t.entran)} />
            <Dato rotulo="Salen" valor={unidades(t.salen)} />
            {dinero ? <Aviso texto={textoDeDinero(dinero)} /> : null}
          </>
        ) : null}
        {a.mandados ? <Dato rotulo="Procesados" valor={`${a.terminados} de ${a.mandados}`} /> : null}
        {a.mandados ? (
          <View accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: a.mandados, now: a.terminados }}
            style={{ height: 6, borderRadius: 3, overflow: 'hidden', backgroundColor: colorSistema.separador }}>
            <View style={{ height: 6, borderRadius: 3, width: `${Math.round((a.terminados / a.mandados) * 100)}%`, backgroundColor: MARCA.verde }} />
          </View>
        ) : null}
        {estado ? <Aviso tono={!a.cola && a.problema ? 'cuidado' : 'nota'} texto={estado} /> : null}
        {error ? <Aviso tono="cuidado" texto="No se pudo actualizar. Esto puede estar atrasado." /> : null}
        {medidos.length ? <Aviso tono="cuidado" texto={`Otro conteo más nuevo ya midió ${productos(medidos.length)}. ${medidos.length === 1 ? 'Ciérralo' : 'Ciérralos'} sin aplicar${a.falta ? ' para poder autorizar el resto' : ''}.`} /> : null}
        {puede && medidos.length ? <BotonGrande texto={`Cerrar ${productos(medidos.length)}`} borde color={MARCA.ambar} deshabilitado={ocupado} onPress={() => preguntarCerrar(medidos, 'Cerrar los que ya se contaron de nuevo')} /> : null}
        {primero ? <Aviso tono={primero.estado === 'CON_PROBLEMA' || primero.accion === 'comparar' ? 'cuidado' : 'nota'} texto={[`${primero.mov ? `${nombreDe(primero.mov)}. ` : ''}${primero.texto}`, ...(primero.detalles ?? [])].join('\n')} /> : null}
        {puede && primero?.accion === 'comparar' && primero.mov ? (
          <>
            <BotonGrande texto="Comparar otra vez" deshabilitado={ocupado}
              onPress={() => hacer('Comparando…', () => seguir(conteoId), 'Quedó igual en la caja', 'La carga sigue con los demás.')} />
            <BotonGrande texto="Ya lo vi en la caja" borde color={MARCA.azulClaro} deshabilitado={ocupado} onPress={preguntarConfirmar} />
          </>
        ) : null}
        {puede && primero?.accion && primero.accion !== 'comparar' && primero.mov ? (
          <BotonGrande texto={primero.accion === 'autorizar' ? 'Cargar el primero' : 'Ya lo vi en la caja'} deshabilitado={ocupado}
            onPress={primero.accion === 'autorizar' ? preguntarPrimero : preguntarConfirmar} />
        ) : null}
        {puede && a.falta && !primero ? <BotonGrande texto={`Autorizar ${productos(t.productos)}`} deshabilitado={ocupado || medidos.length > 0} onPress={() => preguntarAutorizar()} /> : null}
        {puede && movs.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {fallidos.length > 1 ? <Ficha texto="Reintentar los que fallaron" deshabilitada={ocupado} onPress={preguntarReintentarTodos} /> : null}
            {sinTerminar.length ? <Ficha texto="Cerrar lo que falta" deshabilitada={ocupado} onPress={() => preguntarCerrar(null, 'Cerrar lo que falta')} /> : null}
            {conFallo.length > 1 ? <Ficha texto="Cerrar los que tienen problema" deshabilitada={ocupado} onPress={() => preguntarCerrar(conFallo.map((m) => m.erp_product_id), 'Cerrar los que tienen problema')} /> : null}
            {conAcciones.some(({ acc }) => acc.revertir) ? <Ficha texto="Revertir el ajuste" deshabilitada={ocupado} onPress={() => preguntarRevertir()} /> : null}
          </View>
        ) : null}
      </Seccion>

      {inicial?.confirmado_at ? (
        <Seccion titulo="Primer producto">
          {primeroSinPersona(inicial) ? (
            <Text style={{ color: colorSistema.texto, fontSize: 15 }}>{`${primeroSinPersona(inicial)} ${fechaNumerica(inicial.confirmado_at)} · ${hora12(inicial.confirmado_at)}`}</Text>
          ) : <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
            <Avatar empleado={{ id: inicial.confirmado_por?.id, name: inicial.confirmado_por?.nombre }} tamano={28} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>{shortEmployeeName({ nombre_corto: inicial.confirmado_por?.nombre })}</Text>
              <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`Lo confirmó · ${fechaNumerica(inicial.confirmado_at)} · ${hora12(inicial.confirmado_at)}`}</Text>
            </View>
          </View>}
        </Seccion>
      ) : null}
      {comparado ? (
        <Seccion titulo="Comparación con la caja" pie={comparado.hecha ? `${fechaNumerica(inicial.comparado_at)} · ${hora12(inicial.comparado_at)}` : undefined}>
          <Aviso tono={comparado.hecha && !comparado.lista.length ? 'nota' : 'cuidado'} texto={comparado.texto} />
          {comparado.lista.slice(0, distintosVisibles).map((d, i) => <Dato key={d.producto_id} primero={!i} rotulo={d.producto ?? `Producto ${d.producto_id}`} valor={textoDeDistinto(d)} />)}
          {comparado.lista.length > distintosVisibles ? <BotonGrande texto={`Ver más (${comparado.lista.length - distintosVisibles})`} borde color={MARCA.azulClaro} onPress={() => setDistintosVisibles((v) => v + 30)} /> : null}
          {puede ? <BotonGrande texto={comparado.hecha ? 'Comparar de nuevo' : 'Comparar ahora'} borde color={MARCA.azulClaro} deshabilitado={ocupado}
            onPress={() => hacer('Leyendo la caja…', () => comparar(conteoId), 'Se comparó con la caja', 'No se corrigió nada.')} /> : null}
        </Seccion>
      ) : null}

      {movs.length ? (
        <Seccion titulo="Productos">
          {conAcciones.slice(0, visibles).map(({ m, acc }, i) => {
            const problema = grupoDe(m) === 'problema';
            return (
              <View key={m.id} style={{ gap: 4, paddingTop: i ? 10 : 0, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
                <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '700' }}>{nombreDe(m)}</Text>
                <Text style={{ color: problema ? MARCA.ambar : colorSistema.texto2, fontSize: 13, fontWeight: '600' }}>{estadoEnCaja(m).label}</Text>
                {lineasDe(m, problema || m.estado === 'DESCARTADO').map((l, k) => <Text key={k} style={{ color: colorSistema.texto2, fontSize: 13 }}>{l}</Text>)}
                {acc.aviso ? <Aviso tono="cuidado" texto={acc.aviso} /> : null}
                {problema && m.error ? <Aviso texto={m.error} /> : null}
                {puede && (acc.reintentar || acc.cerrar || acc.revertir) ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
                    {acc.reintentar ? <Ficha texto="Reintentar" deshabilitada={ocupado} onPress={() => preguntarReintentar(m)} /> : null}
                    {acc.cerrar ? <Ficha texto="Cerrar sin aplicar" deshabilitada={ocupado} onPress={() => preguntarCerrar([m.erp_product_id], 'Cerrar el producto sin aplicar')} /> : null}
                    {acc.revertir ? <Ficha texto="Revertir" deshabilitada={ocupado} onPress={() => preguntarRevertir(m.erp_product_id)} /> : null}
                  </View>
                ) : null}
              </View>
            );
          })}
          {movs.length > visibles ? <BotonGrande texto={`Ver más (${movs.length - visibles})`} borde color={MARCA.azulClaro} onPress={() => setVisibles((v) => v + 30)} /> : null}
        </Seccion>
      ) : null}

      {resumen.historia?.length ? (
        <Seccion titulo="Historial">
          {resumen.historia.map((h, i) => (
            <View key={`${h.at}-${i}`} style={{ flexDirection: 'row', gap: 10, paddingTop: i ? 10 : 0, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador }}>
              <Avatar empleado={{ id: h.por?.id, name: h.por?.nombre }} tamano={28} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: colorSistema.texto, fontSize: 15, fontWeight: '600' }}>{shortEmployeeName({ nombre_corto: h.por?.nombre })}</Text>
                <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`${TIPO_DE_HISTORIA[h.tipo] ?? h.tipo} ${productos(h.productos)}. ${h.tipo === 'DESCARTAR' ? 'No entraron' : 'Entran'} ${h.entran}, ${h.tipo === 'DESCARTAR' ? 'no salieron' : 'salen'} ${h.salen}.`}</Text>
                <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{`${fechaNumerica(h.at)} · ${hora12(h.at)}`}</Text>
                {h.motivo ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }}>{h.motivo}</Text> : null}
              </View>
            </View>
          ))}
        </Seccion>
      ) : null}
    </View>
  );
}
