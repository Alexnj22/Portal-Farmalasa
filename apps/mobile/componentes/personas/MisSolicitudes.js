// Las solicitudes PROPIAS, dentro de «Mis documentos»: lo que espera la
// respuesta de uno (un cambio de turno), lo que pidió y cómo va. Pedir abre el
// formulario de siempre; tocar una abre `/solicitud/[id]`, que ya deja aceptar,
// rechazar o cancelar. La lista sale del núcleo (`misSolicitudes`), la misma
// del portal, y qué se puede leer lo decide la base.
import { useCallback, useMemo } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useAuth } from '@nucleo/context/AuthContext';
import { useStaffStore } from '@nucleo/store/staffStore';
import { REQUEST_STATUS, rotuloDeSolicitud } from '@nucleo/store/slices/requestsSlice';
import { misSolicitudes } from '@nucleo/utils/misDocumentos';
import { detalleDeSolicitud } from '@nucleo/utils/tarjetaDeSolicitud';
import { fmtFechaHora, motivoDeRechazoCorto } from '@nucleo/utils/movimientoTexto';
import { shortEmployeeName } from '@nucleo/utils/nameUtils';
import { nombreDelIconoDeTipo } from '@nucleo/constants/tipoIconos';
import { mensajeAmigable } from '@nucleo/utils/errorMessages';
import { Presionable as Pressable } from '../Tocable';
import { colorSistema } from '../Formulario';
import Vidrio from '../Vidrio';
import { Chip } from '../inicio/Widget';
import { MARCA } from '../inicio/marca';
import { Pildora } from '../avisos/Piezas';
import { Aviso, BotonGrande, Cargando, Vacio } from '../formulario/Piezas';
import { MAYUSCULAS } from '../../tema/mayusculas';

const COLOR = { PENDING: MARCA.ambar, APPROVED: MARCA.verde, REJECTED: MARCA.rojo, CANCELLED: MARCA.gris };

function Titulo({ children }) {
  return <Text style={{ color: colorSistema.texto2, fontSize: 13, fontWeight: '600', textTransform: MAYUSCULAS, letterSpacing: 0.4, marginLeft: 32 }}>{children}</Text>;
}

function Ficha({ r, deOtro, persona }) {
  const contexto = detalleDeSolicitud(r)?.contexto;
  const motivo = motivoDeRechazoCorto(r);
  return (
    <Pressable onPress={() => { Haptics.selectionAsync().catch(() => {}); router.push({ pathname: '/solicitud/[id]', params: { id: String(r.id) } }); }}
      style={({ pressed }) => ({ marginHorizontal: 16, transform: [{ scale: pressed ? 0.98 : 1 }] })}>
      <Vidrio radio={20} interactivo>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 }}>
          <Chip icono={nombreDelIconoDeTipo(r.type)} color={COLOR[r.status] ?? MARCA.gris} tamano={40} />
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={{ color: colorSistema.texto, fontSize: 16, fontWeight: '700' }}>{rotuloDeSolicitud(r.type)}</Text>
            {deOtro && persona ? <Text style={{ color: colorSistema.texto, fontSize: 14 }}>{`Te lo pide ${shortEmployeeName(persona)}`}</Text> : null}
            {contexto ? <Text style={{ color: colorSistema.texto2, fontSize: 13 }} numberOfLines={2}>{contexto}</Text> : null}
            {motivo ? <Text style={{ color: MARCA.rojo, fontSize: 13, fontWeight: '600' }}>{motivo}</Text> : null}
            <Text style={{ color: colorSistema.texto2, fontSize: 12 }}>{fmtFechaHora(r.created_at)}</Text>
          </View>
          <Pildora texto={REQUEST_STATUS[r.status]?.label ?? r.status} color={COLOR[r.status] ?? MARCA.gris} />
        </View>
      </Vidrio>
    </Pressable>
  );
}

export default function MisSolicitudes() {
  const { user } = useAuth();
  const miId = String(user?.id ?? '');
  const requests = useStaffStore((s) => s.requests);
  const cargando = useStaffStore((s) => s.isLoadingRequests);
  const error = useStaffStore((s) => s.requestsError);
  const fetchRequests = useStaffStore((s) => s.fetchRequests);
  const empleados = useStaffStore((s) => s.employees);

  const cargar = useCallback(() => { if (miId) fetchRequests({ soloMiasId: miId }); }, [fetchRequests, miId]);
  // Al volver de pedir, contestar o cancelar, la lista ya cambió.
  useFocusEffect(cargar);

  const { porContestar, mias } = useMemo(() => misSolicitudes(requests, miId), [requests, miId]);
  const quien = (r) => r.employee ?? (empleados || []).find((e) => String(e.id) === String(r.employee_id)) ?? null;
  const vacio = !porContestar.length && !mias.length;

  return (
    <View style={{ gap: 12 }}>
      <View style={{ marginHorizontal: 16 }}>
        <BotonGrande texto="Nueva solicitud" color={MARCA.violeta}
          onPress={() => router.push({ pathname: '/nueva-solicitud', params: { para: 'mi' } })} />
      </View>
      {error ? (
        <View style={{ marginHorizontal: 16, gap: 8 }}>
          <Aviso tono="freno" texto={`No se pudieron cargar tus solicitudes. ${mensajeAmigable(error)}`} />
          <BotonGrande texto="Volver a intentar" borde onPress={cargar} />
        </View>
      ) : cargando && vacio ? <Cargando /> : vacio ? (
        <Vacio titulo="Todavía no has pedido nada" detalle="Aquí pides vacaciones, permisos, constancias y cambios de turno, y ves cómo van." />
      ) : (
        <>
          {porContestar.length ? <Titulo>Esperan tu respuesta</Titulo> : null}
          {porContestar.map((r) => <Ficha key={r.id} r={r} deOtro persona={quien(r)} />)}
          {mias.length ? <Titulo>Lo que pediste</Titulo> : null}
          {mias.map((r) => <Ficha key={r.id} r={r} />)}
        </>
      )}
    </View>
  );
}

