// Confirmar precios por lote, NATIVO — la pestaña «Precios por lote» del
// portal: los lotes de productos con dos precios, para tocar el que trae
// impreso la caja. «Otro» lo decide quien aprueba conteos, que también puede
// devolver uno ya confirmado.
import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { Stack } from 'expo-router';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { usePreciosPorConfirmar, useSucursalesConLotes } from '@nucleo/hooks/usePreciosPorConfirmar';
import { motivoDeDevolver, otroPrecio } from '@nucleo/utils/preciosPorConfirmar';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { fechaNumerica } from '@nucleo/utils/fecha';
import { formatMoney } from '@nucleo/utils/formatNumber';
import Avatar from '../../componentes/Avatar';
import { BARRA_FIJA } from '../../componentes/PilaDePestana';
import { fallo, listo, trabajando } from '../../componentes/Progreso';
import ConAurora from '../../componentes/inventarioInicial/piel/ConAurora';
import EncabezadoDeHoja from '../../componentes/inventarioInicial/piel/EncabezadoDeHoja';
import Refrescar from '../../componentes/inventarioInicial/piel/Refrescar';
import { colorSistema } from '../../componentes/inventarioInicial/piel/Formulario';
import { Aviso, BotonGrande, Campo, Cargando, Ficha, Seccion, Vacio } from '../../componentes/inventarioInicial/piel/Piezas';
import { CampoDeEleccion, ElegirDeLista, Rotulo } from '../../componentes/inventarioInicial/piel/carga';

const detalle = (x) => [`Lote ${x.lote}`, x.vence ? `Vence ${fechaNumerica(x.vence)}` : null, x.presentacion].filter(Boolean).join(' · ');

function HojaDeOtro({ x, revision, ocupado, onEnviar, onCerrar }) {
  const [f, setF] = useState({ precio: '', nota: '' });
  const [error, setError] = useState('');
  const poner = (k) => (v) => { setF((y) => ({ ...y, [k]: v })); setError(''); };
  const enviar = async () => {
    const r = otroPrecio(f);
    if (r.error || (revision && !r.precio)) { setError(r.error ?? 'Revisa el precio.'); return; }
    const e = await onEnviar(x, r.precio, r.nota);
    if (e) setError(e); else onCerrar();
  };
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={!ocupado} onRequestClose={onCerrar}>
      <ConAurora>
        <EncabezadoDeHoja titulo="Otro precio" subtitulo={`Lote ${x.lote} · ${x.producto}`} ocupado={ocupado} onCerrar={onCerrar} />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }} keyboardShouldPersistTaps="handled">
            <View style={{ gap: 6 }}><Rotulo>Precio</Rotulo><Campo multiline={false} value={f.precio} keyboardType="decimal-pad" placeholder="0.00" onChangeText={poner('precio')} /></View>
            {revision ? null : <View style={{ gap: 6 }}><Rotulo>Nota</Rotulo><Campo multiline={false} value={f.nota} maxLength={200} placeholder="La caja no trae precio" onChangeText={poner('nota')} /></View>}
            {error ? <Aviso tono="freno" texto={error} /> : null}
            <BotonGrande texto={ocupado ? 'Guardando…' : revision ? 'Confirmar' : 'Enviar a revisión'} deshabilitado={ocupado} onPress={enviar} />
          </ScrollView>
        </KeyboardAvoidingView>
      </ConAurora>
    </Modal>
  );
}

function HojaDeDevolver({ x, ocupado, onEnviar, onCerrar }) {
  const [motivo, setMotivo] = useState('');
  const [error, setError] = useState('');
  const enviar = async () => {
    const r = motivoDeDevolver(motivo);
    const e = r.error ?? await onEnviar(x, r.motivo);
    if (e) setError(e); else onCerrar();
  };
  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" allowSwipeDismissal={!ocupado} onRequestClose={onCerrar}>
      <ConAurora>
        <EncabezadoDeHoja titulo="Devolver a pendiente" subtitulo={`Lote ${x.lote} · ${x.producto}`} ocupado={ocupado} onCerrar={onCerrar} />
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }} keyboardShouldPersistTaps="handled">
            <Text style={{ color: colorSistema.texto, fontSize: 16 }}>{`${formatMoney(x.precio)} deja de valer en todas las sucursales y ${x.sucursal} lo revisa otra vez. Lo que ya se contó en un conteo no cambia.`}</Text>
            <View style={{ gap: 6 }}><Rotulo>Motivo</Rotulo><Campo multiline={false} value={motivo} maxLength={200} placeholder="Se tocó el precio equivocado" onChangeText={(v) => { setMotivo(v); setError(''); }} /></View>
            {error ? <Aviso tono="freno" texto={error} /> : null}
            <BotonGrande texto={ocupado ? 'Guardando…' : 'Devolver'} deshabilitado={ocupado} onPress={enviar} />
          </ScrollView>
        </KeyboardAvoidingView>
      </ConAurora>
    </Modal>
  );
}

function Quien({ persona, texto }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      {persona ? <Avatar empleado={{ id: persona.id, name: persona.nombre, photo: persona.photo_url }} tamano={28} /> : null}
      <Text style={{ flex: 1, color: colorSistema.texto2, fontSize: 14 }}>{[persona && shortEmployeeName({ name: persona.nombre }), texto].filter(Boolean).join(': ')}</Text>
    </View>
  );
}

function Confirmado({ x, i, bloqueado, onDevolver }) {
  return (
    <View style={{ gap: 10, paddingVertical: 12, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador, opacity: bloqueado ? 0.6 : 1 }}>
      <View style={{ gap: 2 }}>
        <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>{x.producto}</Text>
        <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{detalle(x)}</Text>
      </View>
      <Quien persona={x.contestado_por} texto={formatMoney(x.precio)} />
      <View style={{ flexDirection: 'row' }}><Ficha texto="Devolver a pendiente" onPress={() => { if (!bloqueado) onDevolver(x); }} /></View>
    </View>
  );
}

function Fila({ x, i, revision = false, bloqueado, onPrecio, onOtro, onDevolver }) {
  const precios = revision ? (x.precio ? [Number(x.precio)] : []) : x.precios;
  const tocar = (accion) => () => { if (!bloqueado) accion(); };
  return (
    <View style={{ gap: 10, paddingVertical: 12, borderTopWidth: i ? 0.5 : 0, borderTopColor: colorSistema.separador, opacity: bloqueado ? 0.6 : 1 }}>
      <View style={{ gap: 2 }}>
        <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '600' }}>{x.producto}</Text>
        <Text style={{ color: colorSistema.texto2, fontSize: 14 }}>{revision ? `${x.sucursal} · ${detalle(x)}` : detalle(x)}</Text>
      </View>
      {revision ? <Quien persona={x.contestado_por} texto={x.nota} /> : null}
      {!revision && x.devuelto_motivo ? <Quien persona={x.devuelto_por} texto={`Revísalo otra vez. ${x.devuelto_motivo}`} /> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {precios.map((p) => <Ficha key={p} texto={revision ? `Confirmar ${formatMoney(p)}` : formatMoney(p)} onPress={tocar(() => onPrecio(x, Number(p)))} />)}
        <Ficha texto={revision ? 'Otro precio' : 'Otro'} onPress={tocar(() => onOtro(x))} />
        {revision ? <Ficha texto="Que lo revisen otra vez" onPress={tocar(() => onDevolver(x))} /> : null}
      </View>
    </View>
  );
}

export default function PreciosPorLote() {
  const { user, getScope } = useAuth();
  const branches = useStaffStore((s) => s.branches);
  const soloLaSuya = getScope?.('conteo_inventario') !== 'ALL';
  const [elegida, setElegida] = useState(user?.branchId ? String(user.branchId) : '');
  const [eligiendo, setEligiendo] = useState(false);
  const [texto, setTexto] = useState('');
  const [otro, setOtro] = useState(null);   // { x, revision }
  const [devolviendo, setDevolviendo] = useState(null);
  const [verConfirmados, setVerConfirmados] = useState(false);
  const [textoConfirmados, setTextoConfirmados] = useState('');
  const [recargando, setRecargando] = useState(false);
  const salas = useSucursalesConLotes(branches, user?.branchId, soloLaSuya);
  const opciones = useMemo(() => salas.map((b) => ({ id: String(b.id), label: b.name })), [salas]);
  const sucursal = opciones.some((o) => o.id === elegida) ? elegida : '';
  const { datos, pendientes, confirmados, error, guardando, cargar, contestar, resolver, devolver } = usePreciosPorConfirmar(sucursal ? Number(sucursal) : null, texto, textoConfirmados);
  const revision = datos?.en_revision ?? [];
  const totalConfirmados = datos?.confirmados?.length ?? 0;

  // Devuelve el error, para que la hoja lo muestre sin perder lo escrito.
  const guardar = async (x, accion, dicho) => {
    trabajando('Guardando…');
    const r = await accion();
    if (r.error) { fallo('No se pudo guardar', r.error); return r.error; }
    listo(dicho(r.estado), `${x.producto}, lote ${x.lote}`);
    return null;
  };
  const responder = (x, precio, nota = null) => guardar(x, () => contestar(x.lote_id, precio, nota), (e) => (e === 'EN_REVISION' ? 'Enviado a revisión' : 'Precio confirmado'));
  const decidir = (x, precio = null) => guardar(x, () => resolver(x.lote_id, precio), () => (precio ? 'Precio confirmado' : 'Vuelve a la sucursal'));
  const devolverUno = (x, motivo) => guardar(x, () => devolver(x.lote_id, Number(x.precio), motivo), () => 'Vuelve a la sucursal');

  let cuerpo;
  if (!sucursal) cuerpo = <Vacio titulo="Elige una sucursal" detalle="Cada una revisa sus propios lotes." />;
  else if (error && !datos) cuerpo = <View style={{ gap: 12 }}><Aviso tono="freno" texto={error} /><BotonGrande borde texto="Intentar de nuevo" onPress={cargar} /></View>;
  else if (!datos) cuerpo = <Cargando />;
  else {
    cuerpo = (<>
      {revision.length ? (
        <Seccion titulo={`En revisión (${revision.length})`}>
          {datos.puede_resolver
            ? revision.map((x, i) => <Fila key={x.lote_id} x={x} i={i} revision bloqueado={guardando != null} onPrecio={decidir} onOtro={(f) => setOtro({ x: f, revision: true })} onDevolver={(f) => decidir(f)} />)
            : <Text style={{ color: colorSistema.texto2, fontSize: 15, paddingVertical: 8 }}>Administración decide el precio de estos lotes.</Text>}
        </Seccion>
      ) : null}
      {datos.pendientes.length ? (<>
        <Campo multiline={false} value={texto} placeholder="Escanea o busca" onChangeText={setTexto} />
        <Text style={{ color: colorSistema.texto2, fontSize: 14, paddingHorizontal: 4 }}>{`${datos.hechos} de ${datos.total} lotes listos`}</Text>
        {pendientes.length ? (
          <Seccion titulo="¿Qué precio trae la caja?">
            {pendientes.map((x, i) => <Fila key={x.lote_id} x={x} i={i} bloqueado={guardando != null} onPrecio={responder} onOtro={(f) => setOtro({ x: f, revision: false })} />)}
          </Seccion>
        ) : <Vacio titulo="No está en la lista" detalle="Ese producto no necesita revisión." />}
      </>) : <Vacio titulo="Todo listo" detalle="No hay lotes por confirmar en esta sucursal." />}
      {totalConfirmados ? (<>
        <View style={{ flexDirection: 'row' }}><Ficha texto={verConfirmados ? 'Ocultar confirmados' : `Ver confirmados (${totalConfirmados})`} activa={verConfirmados} onPress={() => setVerConfirmados((v) => !v)} /></View>
        {verConfirmados ? (<>
          <Campo multiline={false} value={textoConfirmados} placeholder="Escanea o busca" onChangeText={setTextoConfirmados} />
          {confirmados.length ? (
            <Seccion titulo={`Confirmados (${totalConfirmados})`}>
              {confirmados.map((x, i) => <Confirmado key={x.lote_id} x={x} i={i} bloqueado={guardando != null} onDevolver={setDevolviendo} />)}
            </Seccion>
          ) : <Vacio titulo="No está en la lista" detalle="Ese lote no está confirmado en esta sucursal." />}
        </>) : null}
      </>) : null}
    </>);
  }
  return (
    <>
      <Stack.Screen options={{ ...BARRA_FIJA, title: 'Precios por lote' }} />
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 48 }} keyboardShouldPersistTaps="handled"
        refreshControl={<Refrescar refreshing={recargando} onRefresh={async () => { setRecargando(true); await cargar(); setRecargando(false); }} />}>
        {soloLaSuya ? null : <CampoDeEleccion texto={opciones.find((o) => o.id === sucursal)?.label ?? ''} vacio="Elige la sucursal" onPress={() => setEligiendo(true)} />}
        {cuerpo}
      </ScrollView>
      <ElegirDeLista visible={eligiendo} titulo="Sucursal" valor={sucursal || null} opciones={opciones} onElegir={(v) => { setElegida(String(v)); setTexto(''); setTextoConfirmados(''); }} onCerrar={() => setEligiendo(false)} />
      {otro ? <HojaDeOtro x={otro.x} revision={otro.revision} ocupado={guardando != null} onEnviar={otro.revision ? decidir : responder} onCerrar={() => setOtro(null)} /> : null}
      {devolviendo ? <HojaDeDevolver x={devolviendo} ocupado={guardando != null} onEnviar={devolverUno} onCerrar={() => setDevolviendo(null)} /> : null}
    </>
  );
}
