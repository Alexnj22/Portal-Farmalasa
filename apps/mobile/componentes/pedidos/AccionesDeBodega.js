// Lo que Bodega hace sobre la sala de un pedido, NATIVO — los botones de la
// tarjeta del portal (`TabPedidos`) con las MISMAS reglas:
//   · apoyo en la preparación (carnés, uno tras otro)
//   · iniciar (`puedePrepararse`), pausar con motivo, reanudar
//   · FINALIZAR con sus cajas y hojas (`pedido/finalizar`)
//   · la hoja de despacho para imprimir o compartir (`pedidos_descargar`)
//   · programar la entrega y armar la ruta cuando ya está listo
//   · reenviar lo que no llegó (`pedido/reenviar`)
//   · reintentar el ingreso al inventario de lo que la sala contó y no entró
//   · anular el pedido entero (`anulacionDelPedido`), o sólo esta sala mientras
//     Bodega no la empezó y el pedido tiene otras (`puedeAnularLaSala`)
//
// Las escrituras son las del núcleo (`accionesDePedido`, `accionesDeBodega`),
// las mismas del portal.
import { useCallback, useEffect, useState } from 'react';
import { Alert, Platform, Text, View } from 'react-native';
import { router } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { anularPedidoConMotivo, anularSalaDelPedido, etapaDePedido } from '@nucleo/data/accionesDePedido';
import { reintentarIngreso } from '@nucleo/data/accionesDeBodega';
import {
  fetchActiveRutas, fetchApoyoForPedido, fetchEmployeeByKioskPin, fetchPedidoItemsAll,
  fetchIngresoEnCurso, fetchResumenIngresoPedidos, upsertPedidoApoyo,
} from '@nucleo/data/pedidos';
import { anulacionDelPedido, puedeAnularLaSala, claveParada, faltantesDeLaSala, puedeDespacharse, puedePrepararse } from '@nucleo/utils/tableroDePedidos';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { useRefrescoEnVivo } from '@nucleo/hooks/useRefrescoEnVivo';
import { ERP_NAMES } from '@nucleo/constants/erp';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { hora12 } from '@nucleo/utils/hora';
import { fechaTexto } from '@nucleo/utils/fecha';
import { BotonGrande, Aviso } from '../formulario/Piezas';
import { MARCA } from '../inicio/marca';
import { fallo, listo, trabajando, cerrarProgreso } from '../Progreso';
import { ofrecerPapelesDelPedido, papelDeLaSala } from './papelDelPedido';
import Escaner from '../Escaner';

const hoyIso = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d.toISOString(); };

export default function AccionesDeBodega({ row, etapa, etapas, onCambio }) {
  const { user, hasPermission } = useAuth();
  const [ocupado, setOcupado] = useState(false);
  const [ingreso, setIngreso] = useState(null);
  const [ingresando, setIngresando] = useState(false);
  const [enRuta, setEnRuta] = useState(false);
  const [escaneando, setEscaneando] = useState(false);
  const [apoyo, setApoyo] = useState([]);
  const [avisoApoyo, setAvisoApoyo] = useState(null);
  const anular = anulacionDelPedido(row, etapas);
  const anularSala = puedeAnularLaSala(row, etapas);
  const nombreDeLaSala = ERP_NAMES[row.erp_sucursal_id] ?? `Sucursal ${row.erp_sucursal_id}`;
  const params = { pedidoId: String(row.pedido_id), sucId: String(row.erp_sucursal_id), numero: String(row.numero ?? '') };
  const faltan = faltantesDeLaSala(row);
  const puedePapel = hasPermission('pedidos_descargar');

  // Lo que entró al inventario, y si el conductor sigue en ruta con este pedido.
  const leer = useCallback(() => {
    Promise.resolve(fetchResumenIngresoPedidos([row.pedido_id])).then(async ({ data, error }) => {
      if (error) return;
      const mio = (data ?? []).find((x) => Number(x.erp_sucursal_id) === Number(row.erp_sucursal_id)) ?? null;
      // Está entrando ahora, lo haya mandado quien lo haya mandado: no se ofrece reintentar.
      const corre = mio?.sin_ingresar > 0 && (await fetchIngresoEnCurso(row.pedido_id, row.erp_sucursal_id)).ingresando;
      setIngreso(mio); setIngresando(corre);
    }).catch(() => {});
    Promise.resolve(fetchActiveRutas(hoyIso())).then(({ data }) => {
      const clave = claveParada(row.pedido_id, row.erp_sucursal_id);
      setEnRuta((data ?? []).some((r) => r.status === 'en_ruta' && !r.vuelta_base_at
        && (r.ruta_pedidos ?? []).some((p) => claveParada(p.pedido_id, p.erp_sucursal_id) === clave)));
    }).catch(() => {});
  }, [row.pedido_id, row.erp_sucursal_id]);
  useEffect(() => { leer(); }, [leer]);
  // Mientras entra, se vuelve a leer sola (cada 12 s, como el portal).
  useRefrescoEnVivo(leer, { ms: 12_000, activo: ingresando });

  const avanzar = async (stage, titulo) => {
    setOcupado(true);
    try {
      await etapaDePedido({ pedidoId: row.pedido_id, sucId: row.erp_sucursal_id, stage, userId: user?.id ?? null });
      useStaffStore.getState().appendAuditLog?.(`PEDIDO_LIFECYCLE_${stage.toUpperCase()}`, row.pedido_id, { sucursal_id: row.erp_sucursal_id, desde: 'app' });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      listo(titulo, '');
      onCambio?.();
    } catch (e) {
      fallo('No se pudo', mensajeAmigable(e));
    } finally {
      setOcupado(false);
    }
  };

  const hacerAnular = async (motivo) => {
    setOcupado(true);
    try {
      await anularPedidoConMotivo({ pedidoId: row.pedido_id, userId: user?.id ?? null, motivo });
      useStaffStore.getState().appendAuditLog?.('PEDIDO_ANULADO', row.pedido_id, { numero: row.numero, motivo, desde: 'app' });
      listo(`Pedido #${row.numero} anulado`, motivo ? `Motivo: ${motivo}` : '');
      onCambio?.();
    } catch (e) {
      fallo('No se pudo anular', mensajeAmigable(e));
    } finally {
      setOcupado(false);
    }
  };
  // Sólo la parte de esta sala; las demás siguen. Pide motivo siempre (la base lo exige).
  const hacerAnularSala = async (motivo) => {
    setOcupado(true);
    try {
      const r = await anularSalaDelPedido({ pedidoId: row.pedido_id, sucId: row.erp_sucursal_id, motivo });
      useStaffStore.getState().appendAuditLog?.('PEDIDO_SALA_ANULADA', row.pedido_id, {
        numero: row.numero, sala: nombreDeLaSala, erp_sucursal_id: row.erp_sucursal_id, motivo,
        renglones: r.renglones, pedido_anulado: r.pedido_anulado, desde: 'app',
      });
      listo(`${nombreDeLaSala} quitada del pedido #${row.numero}`, r.pedido_anulado ? 'Era la última sucursal. El pedido quedó anulado.' : 'Las demás sucursales siguen igual.');
      onCambio?.();
    } catch (e) {
      fallo('No se pudo anular', mensajeAmigable(e));
    } finally {
      setOcupado(false);
    }
  };
  const pedirAnularSala = () => {
    Alert.prompt(`Anular ${nombreDeLaSala}`, `Se quita ${nombreDeLaSala} del pedido #${row.numero}. Las demás sucursales siguen igual. No se puede deshacer.\n\nEscribe el motivo.`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Anular', style: 'destructive', onPress: (m) => { if (String(m ?? '').trim()) hacerAnularSala(String(m).trim()); else fallo('Falta el motivo', 'Escríbelo para poder anular.'); } },
    ], 'plain-text');
  };
  const pedirAnular = () => {
    const texto = `Se anula el pedido #${row.numero} completo, en todas sus sucursales. No se puede deshacer.`;
    if (anular.pideMotivo && Platform.OS !== 'web') {
      Alert.prompt('Anular pedido', `${texto}\n\nYa se empezó a preparar. Escribe el motivo.`, [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Anular', style: 'destructive', onPress: (m) => { if (String(m ?? '').trim()) hacerAnular(String(m).trim()); else fallo('Falta el motivo', 'Escríbelo para poder anular.'); } },
      ], 'plain-text');
      return;
    }
    Alert.alert('Anular pedido', texto, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Anular', style: 'destructive', onPress: () => hacerAnular(null) },
    ]);
  };

  // La hoja de despacho: el MISMO PDF que reimprime el portal (su definición y
  // su imprenta, `papelDeLaSala`). Si la sala ya despachó, dice lo que SALIÓ.
  // Se arma y se pregunta UNA vez: imprimir, compartir o guardar.
  const elegirPapel = async () => {
    setOcupado(true);
    trabajando('Armando la hoja…');
    try {
      const items = await fetchPedidoItemsAll(row.pedido_id, row.erp_sucursal_id);
      if (!items?.length) { cerrarProgreso(); fallo('Sin productos', 'Esta sucursal no tiene productos para imprimir.'); return; }
      const archivo = await papelDeLaSala({ numero: row.numero, sucId: row.erp_sucursal_id, rows: items, codigo: row.codigo ?? null, finalizada: !!row.finalizado_at });
      cerrarProgreso();
      ofrecerPapelesDelPedido({
        archivos: [archivo], titulo: `Pedido #${row.numero} · hoja de despacho`,
        pedidoId: row.pedido_id, sucId: row.erp_sucursal_id,
        alFallar: (e) => fallo('No se pudo', mensajeAmigable(e)),
      });
    } catch (e) {
      fallo('No se pudo armar la hoja', mensajeAmigable(e));
    } finally {
      setOcupado(false);
    }
  };

  // Apoyo en la preparación: carnés uno tras otro, como el `ApoioScanModal`.
  const abrirApoyo = async () => {
    const { data } = await Promise.resolve(fetchApoyoForPedido(row.pedido_id, row.erp_sucursal_id)).catch(() => ({ data: [] }));
    setApoyo((data ?? []).filter((a) => (a.tipo ?? 'preparacion') === 'preparacion'));
    setAvisoApoyo(null);
    setEscaneando(true);
  };
  const leerCarne = async (codigo) => {
    const { data: emp, error } = await fetchEmployeeByKioskPin(String(codigo).toUpperCase().trim());
    if (error || !emp) { setAvisoApoyo(error ? mensajeAmigable(error, 'No se pudo confirmar el carné.') : 'Ese carné no es de nadie.'); return false; }
    if (apoyo.some((a) => a.employee_id === emp.id)) { setAvisoApoyo(`${shortEmployeeName(emp)} ya está anotado.`); return false; }
    const { error: e } = await upsertPedidoApoyo({ pedido_id: row.pedido_id, erp_sucursal_id: row.erp_sucursal_id, employee_id: emp.id, registered_by: user?.id ?? null, tipo: 'preparacion' });
    if (e) { setAvisoApoyo(mensajeAmigable(e, 'No se pudo registrar el apoyo.')); return false; }
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    setApoyo((xs) => [...xs, { employee_id: emp.id, tipo: 'preparacion' }]);
    setAvisoApoyo(`${shortEmployeeName(emp)} anotado. Escanea el siguiente o cierra.`);
    return false;
  };

  const hacerReintento = async () => {
    setOcupado(true);
    try {
      const r = await reintentarIngreso({ pedidoId: row.pedido_id, sucId: row.erp_sucursal_id });
      if (r.enCurso) listo('Se está ingresando', 'Los productos están entrando al inventario. No hace falta reintentar.');
      else if (r.nada) listo('Nada que ingresar', 'Todo lo confirmado ya está en el inventario.');
      else {
        useStaffStore.getState().appendAuditLog?.('REINTENTAR_INGRESO_INVENTARIO', row.pedido_id, {
          sucursal_id: row.erp_sucursal_id, items_count: r.pedidos, entraron: r.entraron, completo: r.completo, desde: 'app',
        });
        if (r.entraron === 0) fallo('Nada entró al inventario', 'Los productos siguen pendientes. Si se repite, avisa a Soporte.');
        else listo('Ingresado', `${r.entraron} producto${r.entraron === 1 ? '' : 's'} entr${r.entraron === 1 ? 'ó' : 'aron'} al inventario.${r.completo === false ? ` Quedan ${r.pedidos - r.entraron} por reintentar.` : ''}`);
      }
      leer();
      onCambio?.();
    } catch (e) {
      fallo('No se pudo ingresar', mensajeAmigable(e));
    } finally {
      setOcupado(false);
    }
  };
  const pedirReintento = () => Alert.alert('Reintentar el ingreso',
    'Vuelve a ingresar al inventario solo lo que la sucursal ya contó y no entró.',
    [{ text: 'Cancelar', style: 'cancel' }, { text: 'Reintentar', onPress: hacerReintento }]);

  const botones = [];
  if (['sin_iniciar', 'preparando', 'pausado'].includes(etapa)) botones.push(<BotonGrande key="apo" texto="Apoyo (carnés)" color={MARCA.azulClaro} borde deshabilitado={ocupado} onPress={abrirApoyo} />);
  if (puedePrepararse(row)) botones.push(<BotonGrande key="ini" texto="Iniciar preparación" color={MARCA.azul} deshabilitado={ocupado} onPress={() => avanzar('iniciar', 'Preparación iniciada')} />);
  if (etapa === 'preparando') {
    botones.push(<BotonGrande key="fin" texto="Finalizar (cajas y hojas)" color={MARCA.verde} deshabilitado={ocupado} onPress={() => router.push({ pathname: '/pedido/finalizar', params })} />);
    botones.push(<BotonGrande key="pau" texto="Pausar" color={MARCA.ambar} borde deshabilitado={ocupado} onPress={() => router.push({ pathname: '/pedido/pausa', params })} />);
  }
  if (etapa === 'pausado') botones.push(<BotonGrande key="rea" texto="Reanudar" color={MARCA.verde} deshabilitado={ocupado} onPress={() => avanzar('reanudar', 'Preparación reanudada')} />);
  if (etapa === 'preparado') {
    botones.push(<BotonGrande key="pro" texto={row.entrega_programada_at ? `Entrega: ${fechaTexto(row.entrega_programada_at, { weekday: 'short', day: 'numeric', month: 'short' })} ${hora12(row.entrega_programada_at)}` : 'Programar entrega'}
      color={MARCA.violetaClaro} borde deshabilitado={ocupado} onPress={() => router.push({ pathname: '/pedido/programar', params })} />);
  }
  if (puedeDespacharse(row)) botones.push(<BotonGrande key="ruta" texto="Armar ruta de reparto" color={MARCA.violetaClaro} deshabilitado={ocupado} onPress={() => router.push({ pathname: '/pedido/ruta/nueva', params: { con: claveParada(row.pedido_id, row.erp_sucursal_id) } })} />);
  if (puedePapel) botones.push(<BotonGrande key="pdf" texto="Hoja de despacho" borde deshabilitado={ocupado} onPress={elegirPapel} />);
  if (faltan.hay && !faltan.enCamino && !enRuta) botones.push(<BotonGrande key="ree" texto="Reenviar lo que no llegó" color={MARCA.rojo} deshabilitado={ocupado} onPress={() => router.push({ pathname: '/pedido/reenviar', params })} />);
  if (ingreso?.sin_ingresar > 0 && !ingresando) botones.push(<BotonGrande key="ing" texto={`Reintentar ingreso (${ingreso.sin_ingresar})`} color={MARCA.rojo} borde deshabilitado={ocupado} onPress={pedirReintento} />);
  if (anular.puede) botones.push(<BotonGrande key="anu" texto={anularSala ? 'Anular todo el pedido' : 'Anular pedido'} color={MARCA.rojo} borde deshabilitado={ocupado} onPress={pedirAnular} />);
  if (anularSala) botones.push(<BotonGrande key="anus" texto={`Anular ${nombreDeLaSala}`} color={MARCA.rojo} borde deshabilitado={ocupado} onPress={pedirAnularSala} />);
  if (!botones.length && !ingresando) return null;

  return (
    <View style={{ gap: 8 }}>
      {ingresando ? <Aviso texto="Se está ingresando…" />
        : ingreso?.sin_ingresar > 0 ? <Aviso tono="freno" texto={`${ingreso.sin_ingresar} producto${ingreso.sin_ingresar === 1 ? '' : 's'} contado${ingreso.sin_ingresar === 1 ? '' : 's'} y sin ingresar al inventario. La sucursal todavía no los puede facturar.`} />
        : ingreso?.ingresadas > 0 ? <Aviso texto={`${ingreso.ingresadas} en el inventario.`} /> : null}
      {faltan.hay && !faltan.enCamino && enRuta ? <Aviso texto="Esperando que el motorista regrese para reenviar." /> : null}
      {botones}
      <Escaner visible={escaneando} titulo="Quién apoyó en la preparación" ayuda="Apunta al código del carné. Puedes escanear varios seguidos."
        onCodigo={leerCarne} onCerrar={() => { setEscaneando(false); onCambio?.(); }}
        pie={avisoApoyo ? <Text style={{ color: '#fff', fontSize: 14, textAlign: 'center' }}>{avisoApoyo}</Text> : null} />
    </View>
  );
}
